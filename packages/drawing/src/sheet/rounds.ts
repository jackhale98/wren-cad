/**
 * What the drawing kernel does not project of round faces: the centre lines of cylinders seen from
 * the side or cut along their axis, and cosmetic threads. Both start from the lines the view does
 * show, so nothing is drawn for a hole that is behind material or cut away.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Drawing, Id, ProjectedCurve, Vec2, Vec3, ViewProjection } from '@wren-cad/contracts';
import type { DisplayItem, ItemSource, StrokeRole } from '../annotation/display';
import { TAU } from '../annotation/geom';
import { straight } from '../placement/profile';
import { projectToView } from '../view/frame';
import { type SolvedView, viewToSheet } from '../view/solve';

/** A thread on a cylindrical face, in the frame the view projects from. */
export interface CosmeticThread {
  /** The face it is on, as the view's curves name it. */
  face: string;
  path?: readonly Id[];
  /** Where the thread starts on the axis, and the unit direction it runs in. */
  start: Vec3;
  into: Vec3;
  length: number;
  /** Whether it ends before the face does: only then is its end drawn. */
  ends: boolean;
  /** Radius of the face (tap drill, or the bolt's outside), and of the thread's other limit. */
  radius: number;
  limit: number;
}

/** The round faces a view is drawn from. */
export interface RoundFaces {
  isCylinder(face: string, path?: readonly Id[]): boolean;
  threads: readonly CosmeticThread[];
}

type Role = (c: ProjectedCurve) => StrokeRole | null;

/** Lines are parallel within this (sine of the angle). */
const PARALLEL = 1e-3;
/** How far a centre line stands out of its cylinder, sheet mm. */
const OVERRUN = 2.5;
/** A cylinder narrower than this on the sheet has no room for a centre line, sheet mm. */
const NARROWEST = 1;

const pathKey = (p: readonly Id[] | undefined) => p?.join('/') ?? '';
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

interface Side {
  /** Along the shared direction, and across it. */
  from: number;
  to: number;
  off: number;
  dir: Vec2;
}

/** A line by direction (made unique), extent and offset from the origin. */
function sideOf([a, b]: [Vec2, Vec2]): Side | null {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (l < 1e-6) return null;
  let d: Vec2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  if (d[0] < -PARALLEL || (Math.abs(d[0]) <= PARALLEL && d[1] < 0)) d = [0 - d[0], 0 - d[1]];
  const s = a[0] * d[0] + a[1] * d[1];
  const t = b[0] * d[0] + b[1] * d[1];
  return { from: Math.min(s, t), to: Math.max(s, t), off: a[1] * d[0] - a[0] * d[1], dir: d };
}

const parallel = (a: Vec2, b: Vec2) => Math.abs(a[0] * b[1] - a[1] * b[0]) <= PARALLEL;

/**
 * Centre lines (view plane, part mm). A cylinder shows as two lines at equal distance from its axis:
 * its outline from the side, or the edges of the cut along it. Those of holes in line (a counterbore
 * and its hole) make one line.
 */
export function centerLinesOf(
  v: SolvedView,
  proj: ViewProjection,
  role: Role,
  isCylinder: RoundFaces['isCylinder'],
): [Vec2, Vec2][] {
  const groups = new Map<string, Side[]>();
  for (const c of proj.curves) {
    const face = c.face ?? c.cutFace;
    const line = face === undefined || !role(c) ? null : straight(c.curve);
    const side = line && sideOf(line);
    if (!side || !isCylinder(face as string, c.path)) continue;
    const key = `${pathKey(c.path)}|${face}`;
    groups.set(key, [...(groups.get(key) ?? []), side]);
  }
  const lines: Side[] = [];
  for (const sides of groups.values()) {
    const dir = (sides[0] as Side).dir;
    const along = sides.filter((s) => parallel(s.dir, dir));
    const lo = Math.min(...along.map((s) => s.off));
    const hi = Math.max(...along.map((s) => s.off));
    if ((hi - lo) * v.scale < NARROWEST) continue;
    lines.push({
      from: Math.min(...along.map((s) => s.from)),
      to: Math.max(...along.map((s) => s.to)),
      off: (lo + hi) / 2,
      dir,
    });
  }
  const over = OVERRUN / v.scale;
  const out: Side[] = [];
  for (const l of lines.sort((a, b) => a.from - b.from)) {
    const same = out.find(
      (o) =>
        parallel(o.dir, l.dir) &&
        Math.abs(o.off - l.off) < 1e-3 &&
        l.from - o.to <= 2 * over + 1e-6,
    );
    if (same) same.to = Math.max(same.to, l.to);
    else out.push({ ...l });
  }
  return out.map(({ dir: d, off, from, to }) => {
    const at = (s: number): Vec2 => [d[0] * s - d[1] * off, d[1] * s + d[0] * off];
    return [at(from - over), at(to + over)];
  });
}

export function centerLineItems(
  v: SolvedView,
  proj: ViewProjection,
  role: Role,
  rounds: RoundFaces,
): DisplayItem[] {
  const source: ItemSource = { kind: 'centerMark', viewId: v.view.id };
  return centerLinesOf(v, proj, role, rounds.isCylinder).map(([a, b]) => ({
    kind: 'line',
    a: viewToSheet(v, a),
    b: viewToSheet(v, b),
    role: 'center',
    source,
  }));
}

/**
 * Cosmetic threads. ISO 6410-1: the thread's other limit as a thin line, from the end as three
 * quarters of a circle; its end as a thick line. ASME Y14.6 (simplified): dashed instead of thin,
 * and a full circle.
 */
export function threadItems(
  v: SolvedView,
  proj: ViewProjection,
  drawing: Drawing,
  role: Role,
  threads: readonly CosmeticThread[],
): DisplayItem[] {
  const items: DisplayItem[] = [];
  const asme = drawing.standard.family === 'asme';
  const source: ItemSource = { kind: 'view', viewId: v.view.id };
  const thin = (r: StrokeRole): StrokeRole => (asme || r === 'hidden' ? 'hidden' : 'thin');
  const line = (a: Vec2, b: Vec2, r: StrokeRole) =>
    items.push({ kind: 'line', a: viewToSheet(v, a), b: viewToSheet(v, b), role: r, source });
  for (const t of threads) {
    const s = projectToView(v.frame, t.start);
    const tip = projectToView(v.frame, [
      t.start[0] + t.into[0],
      t.start[1] + t.into[1],
      t.start[2] + t.into[2],
    ]);
    const d: Vec2 = [tip[0] - s[0], tip[1] - s[1]];
    const flat = Math.hypot(d[0], d[1]);
    const own = pathKey(t.path);
    if (flat < PARALLEL) {
      // From the end: as visible as the circle of the face itself.
      const rim = proj.curves.find(
        (c) =>
          pathKey(c.path) === own &&
          c.curve.kind === 'arc' &&
          Math.hypot(c.curve.center[0] - s[0], c.curve.center[1] - s[1]) < 1e-3 &&
          Math.abs(c.curve.radius - t.radius) < 1e-3 &&
          role(c) !== null,
      );
      const r = rim && role(rim);
      if (!r || !threadSeen(v, t)) continue;
      items.push({
        kind: 'arc',
        center: viewToSheet(v, s),
        radius: t.limit * v.scale,
        start: asme ? 0 : Math.PI / 2 + 0.1,
        end: asme ? TAU : TAU - 0.1,
        role: thin(r),
        source,
      });
      continue;
    }
    if (flat < 1 - PARALLEL) continue; // askew: not a view a thread is read from
    let end: { lo: number; hi: number; role: StrokeRole } | undefined;
    for (const c of proj.curves) {
      if ((c.face ?? c.cutFace) !== t.face || pathKey(c.path) !== own) continue;
      const r = role(c);
      const l = r && straight(c.curve);
      if (!r || !l) continue;
      const on = (p: Vec2) => (p[0] - s[0]) * d[0] + (p[1] - s[1]) * d[1];
      const across = (p: Vec2) => (p[1] - s[1]) * d[0] - (p[0] - s[0]) * d[1];
      const off = across(l[0]);
      if (Math.abs(off - across(l[1])) > 1e-3) continue;
      const from = Math.max(0, Math.min(on(l[0]), on(l[1])));
      const to = Math.min(t.length, Math.max(on(l[0]), on(l[1])));
      if (to - from < 1e-3) continue;
      // A cut beside the axis meets both limits nearer to it.
      const beside = Math.max(0, t.radius ** 2 - off ** 2);
      const far = Math.sign(off) * Math.sqrt(Math.max(0, t.limit ** 2 - beside));
      const at = (x: number, y: number): Vec2 => [
        s[0] + d[0] * x - d[1] * y,
        s[1] + d[1] * x + d[0] * y,
      ];
      line(at(from, far), at(to, far), thin(r));
      if (!t.ends || to < t.length - 1e-3) continue;
      const wide = Math.abs(far) > Math.abs(off) ? far : off;
      end = {
        lo: Math.min(end?.lo ?? wide, wide),
        hi: Math.max(end?.hi ?? wide, wide),
        role: r,
      };
    }
    if (end && end.hi > end.lo) {
      const x = t.length;
      const at = (y: number): Vec2 => [s[0] + d[0] * x - d[1] * y, s[1] + d[1] * x + d[0] * y];
      line(at(end.lo), at(end.hi), end.role === 'tangent' ? 'visible' : end.role);
    }
  }
  return items;
}

/** Whether the thread itself, not only its hole, is seen in a view along its axis. */
function threadSeen(v: SolvedView, t: CosmeticThread): boolean {
  const { x, y } = v.frame;
  const toViewer: Vec3 = [
    x[1] * y[2] - x[2] * y[1],
    x[2] * y[0] - x[0] * y[2],
    x[0] * y[1] - x[1] * y[0],
  ];
  const fromStart = dot3(t.into, toViewer) < 0;
  // From behind, a thread that stops short is hidden by the rest of its hole.
  if (!v.section) return fromStart || !t.ends;
  // A cut across the axis takes away what is on the viewer's side of it.
  const cut = v.section.cut;
  const s = projectToView(v.frame, t.start);
  let at = 0;
  for (let i = 0; i + 1 < cut.length; i++) {
    const [a, b] = [cut[i] as Vec3, cut[i + 1] as Vec3];
    const [p, q] = [projectToView(v.frame, a), projectToView(v.frame, b)];
    const span = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
    if (span < 1e-9) continue;
    const k = ((s[0] - p[0]) * (q[0] - p[0]) + (s[1] - p[1]) * (q[1] - p[1])) / span;
    if (k < 0 && i > 0) continue;
    at = dot3([a[0] - t.start[0], a[1] - t.start[1], a[2] - t.start[2]], t.into);
    if (k <= 1) break;
  }
  return fromStart ? at < t.length : at > 0;
}
