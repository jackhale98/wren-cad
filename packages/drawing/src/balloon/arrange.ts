/**
 * Where new balloons go: on a rectangle around what the view shows, each beside its component, in
 * the order the components have around the middle (so that leaders do not cross), clear of each
 * other, of balloons that are there already and of the rest of the sheet where there is room.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Id, Vec2 } from '@wren-cad/contracts';
import { add2, type Box2, boxOf, dist2, sub2 } from '../annotation/geom';
import { type SheetObstacle, shapeHitsBox } from '../sheet/obstacles';
import { type BalloonContext, componentBox, middleOf } from './place';

export interface NewBalloon {
  path: Id[];
  offset: Vec2;
}

export interface ArrangeInput {
  ctx: BalloonContext;
  /**
   * One entry per balloon: the components it could point at (all those of a row of the parts list).
   * The one that shows best gets it.
   */
  wanted: readonly (readonly Id[][])[];
  /** Circles that are there already, on this sheet. */
  taken: readonly { center: Vec2; radius: number }[];
  obstacles?: readonly SheetObstacle[];
  /** The sheet's drawing frame. */
  frame?: Box2;
}

export interface Arranged {
  balloons: NewBalloon[];
  /** Indexes into `wanted` of which the view shows nothing. */
  notVisible: number[];
}

/** From what the view shows to the circles, sheet mm. */
const GAP = 12;
const BETWEEN = 2;
/** The least of it, where the edge of the sheet is in the way: a leader has to be seen. */
const LEAST_GAP = 4;

export function arrangeBalloons(input: ArrangeInput): Arranged {
  const { ctx, wanted } = input;
  const { outlines, radius: r } = ctx;
  const notVisible: number[] = [];
  const shown: { path: Id[]; at: Vec2; from: Vec2 }[] = [];
  const all = outlines?.box();
  if (!outlines || !all) return { balloons: [], notVisible: wanted.map((_, i) => i) };

  wanted.forEach((paths, i) => {
    let best: { path: Id[]; at: Vec2; from: Vec2; score: number } | undefined;
    for (const path of paths) {
      const box = componentBox(path, ctx);
      const points = box ? outlines.pointsOf(path) : [];
      if (!box || points.length === 0) continue;
      const clear = points.filter((p) => outlines.isClear(p, path));
      // How much of it shows; a component with lines of its own beats one with none.
      const score = clear.length * 1000 + points.length;
      if (best && score <= best.score) continue;
      const at = middleOf(boxOf(clear.length > 0 ? clear : points) as Box2);
      best = { path, at, from: middleOf(box), score };
    }
    if (best) shown.push(best);
    else notVisible.push(i);
  });
  if (shown.length === 0) return { balloons: [], notVisible };

  const spacing = 2 * r + BETWEEN;
  // Neighbours round a corner are nearer to each other than along the line.
  const need = (shown.length * 1.15 + 4) * spacing;
  const ring = ringAround(all, GAP + r, need, input.frame, r);
  const middle = middleOf(ring.box);
  const at = shown.map((s) => ({ ...s, t: ring.towards(sub2(s.at, middle)) }));
  at.sort((a, b) => a.t - b.t);
  spread(at, spacing, ring.length);

  const done: { center: Vec2; radius: number }[] = [...input.taken];
  const blocked = (c: Vec2, strict: boolean) =>
    done.some((o) => dist2(o.center, c) < o.radius + r + BETWEEN - 1e-6) ||
    (strict &&
      (outside(all, c) < LEAST_GAP + r ||
        isOccupied(c, r, ctx.view.view.id, input.obstacles ?? [])));
  const balloons = at.map((s) => {
    let center = nearestFree(ring, s.t, blocked);
    // No room left around the view (the sheet's edge is in the way): further out.
    for (let k = 1; !center && k <= 5; k++) {
      const outer = ringAround(ring.box, k * spacing, 0, undefined, r);
      center = nearestFree(outer, outer.towards(sub2(ring.at(s.t), middle)), blocked);
    }
    center ??= ring.at(s.t);
    done.push({ center, radius: r });
    return { path: s.path, offset: sub2(center, s.from) };
  });
  return { balloons, notVisible };
}

/** How far a point is outside a box; 0 inside it. */
function outside(box: Box2, p: Vec2): number {
  const d = (i: 0 | 1) => Math.max(box.min[i] - p[i], p[i] - box.max[i], 0);
  return Math.hypot(d(0), d(1));
}

/** A circle over another view, a label, the title block or a table (the view's own box is not one). */
function isOccupied(c: Vec2, r: number, viewId: Id, obstacles: readonly SheetObstacle[]): boolean {
  const box: Box2 = { min: [c[0] - r, c[1] - r], max: [c[0] + r, c[1] + r] };
  return obstacles.some(
    (o) => !(o.kind === 'view' && o.viewId === viewId) && shapeHitsBox(o.shape, box),
  );
}

/** Along the ring from `t`, both ways: the nearest place that is free. */
function nearestFree(
  ring: Ring,
  t: number,
  blocked: (c: Vec2, strict: boolean) => boolean,
): Vec2 | undefined {
  for (const strict of [true, false])
    for (let d = 0; d <= ring.length / 2; d += 1)
      for (const c of d === 0 ? [ring.at(t)] : [ring.at(t + d), ring.at(t - d)])
        if (!blocked(c, strict)) return c;
  return undefined;
}

/** Pushes neighbours on a closed line of `length` apart until they are `spacing` from each other. */
function spread(at: { t: number }[], spacing: number, length: number): void {
  const n = at.length;
  if (n < 2) return;
  const need = Math.min(spacing, length / n);
  for (let round = 0; round < 500; round++) {
    let moved = 0;
    for (let i = 0; i < n; i++) {
      const a = at[i] as { t: number };
      const b = at[(i + 1) % n] as { t: number };
      const gap = b.t - a.t + (i === n - 1 ? length : 0);
      const short = need - gap;
      if (short <= 1e-6) continue;
      a.t -= short / 2;
      b.t += short / 2;
      moved = Math.max(moved, short);
    }
    if (moved < 1e-3) return;
  }
}

interface Ring {
  box: Box2;
  length: number;
  /** The point at `t` mm along it, counter-clockwise from the lower right corner. */
  at(t: number): Vec2;
  /** Where a ray from its middle meets it. */
  towards(d: Vec2): number;
}

function ringAround(
  shown: Box2,
  gap: number,
  need: number,
  frame: Box2 | undefined,
  r: number,
): Ring {
  const w0 = shown.max[0] - shown.min[0];
  const h0 = shown.max[1] - shown.min[1];
  // Too many for the line around the view: further out.
  const g = Math.max(gap, (need / 2 - w0 - h0) / 4);
  let min: Vec2 = [shown.min[0] - g, shown.min[1] - g];
  let max: Vec2 = [shown.max[0] + g, shown.max[1] + g];
  if (frame) {
    const edge = r + 1;
    min = [Math.max(min[0], frame.min[0] + edge), Math.max(min[1], frame.min[1] + edge)];
    max = [Math.min(max[0], frame.max[0] - edge), Math.min(max[1], frame.max[1] - edge)];
    // A view that is off the sheet: around it all the same.
    if (max[0] - min[0] < 2 * r || max[1] - min[1] < 2 * r) {
      min = [shown.min[0] - g, shown.min[1] - g];
      max = [shown.max[0] + g, shown.max[1] + g];
    }
  }
  const w = max[0] - min[0];
  const h = max[1] - min[1];
  const length = 2 * (w + h);
  const at = (t: number): Vec2 => {
    const s = ((t % length) + length) % length;
    if (s < h) return [max[0], min[1] + s];
    if (s < h + w) return [max[0] - (s - h), max[1]];
    if (s < 2 * h + w) return [min[0], max[1] - (s - h - w)];
    return [min[0] + (s - 2 * h - w), min[1]];
  };
  const towards = (d: Vec2): number => {
    // The middle of the view itself: up.
    const v: Vec2 = Math.hypot(d[0], d[1]) < 1e-6 ? [0, 1] : d;
    const k = Math.min(
      Math.abs(v[0]) > 1e-9 ? w / 2 / Math.abs(v[0]) : Number.POSITIVE_INFINITY,
      Math.abs(v[1]) > 1e-9 ? h / 2 / Math.abs(v[1]) : Number.POSITIVE_INFINITY,
    );
    const p = add2([(min[0] + max[0]) / 2, (min[1] + max[1]) / 2], [v[0] * k, v[1] * k]);
    if (Math.abs(p[0] - max[0]) < 1e-6) return p[1] - min[1];
    if (Math.abs(p[1] - max[1]) < 1e-6) return h + (max[0] - p[0]);
    if (Math.abs(p[0] - min[0]) < 1e-6) return h + w + (max[1] - p[1]);
    return 2 * h + w + (p[0] - min[0]);
  };
  return { box: { min, max }, length, at, towards };
}
