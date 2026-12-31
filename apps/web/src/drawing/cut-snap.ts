/**
 * Where a cut line goes while it is drawn: exactly vertical or horizontal when it is nearly so, and
 * exactly through a centre (a circle's, an arc's, the middle of the view) when it passes near one.
 * A line that is clearly at an angle stays at that angle, and goes through one or two centres. Pure,
 * in the parent's view plane (part mm).
 */

import type { ProjectedCurve, Vec2 } from '@wren-cad/contracts';

/** Within this of an axis the line is meant to be on it. */
const AXIS_ANGLE = (12 * Math.PI) / 180;
/** Arcs of a quarter turn or less are rounded corners: their centres are not offered. */
const SMALLEST_ARC = (100 * Math.PI) / 180;
const SAME = 1e-4;

export interface CutTarget {
  at: Vec2;
  /** The circular edge it is the centre of; without one it is the middle of the view. */
  edge?: string;
  radius?: number;
  full?: boolean;
}

/** One end of the line: free, or at an offset from the centre of an edge it then follows. */
export interface CutEnd {
  at: Vec2;
  edge?: string;
  offset?: Vec2;
}

export interface SnappedCut {
  ends: [CutEnd, CutEnd];
  /** Along the view's x or y, exactly. */
  axis: 'x' | 'y' | null;
  /** What it goes through. */
  through: CutTarget[];
}

/** The centres a cut line on a view may go through. `middle`: the middle of its outline. */
export function cutTargets(curves: readonly ProjectedCurve[], middle: Vec2 | null): CutTarget[] {
  const out: CutTarget[] = [];
  for (const { curve, role, name } of curves) {
    if (role !== 'visible' || curve.kind !== 'arc') continue;
    const sweep = curve.end - curve.start;
    if (sweep < SMALLEST_ARC) continue;
    out.push({
      at: curve.center,
      radius: curve.radius,
      full: Math.abs(sweep - 2 * Math.PI) < 1e-6,
      ...(name ? { edge: name } : {}),
    });
  }
  // Of circles round one centre: one the cut can follow, whole before part, the smallest.
  out.sort(
    (a, b) =>
      Number(!a.edge) - Number(!b.edge) ||
      Number(!a.full) - Number(!b.full) ||
      (a.radius ?? 0) - (b.radius ?? 0),
  );
  if (middle) out.push({ at: middle });
  return out;
}

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const round = (n: number) => Math.round(n * 1000) / 1000;

const endAt = (at: Vec2, t: CutTarget | undefined): CutEnd =>
  t?.edge ? { at, edge: t.edge, offset: [at[0] - t.at[0], at[1] - t.at[1]] } : { at };

/** The line from `a` to `b` as drawn by hand, put where it is meant. `tol`: how near is near;
 * without `straighten` it keeps the angle it was drawn at. */
export function snapCut(
  a: Vec2,
  b: Vec2,
  targets: readonly CutTarget[],
  tol: number,
  straighten = true,
): SnappedCut {
  const d = sub(b, a);
  const l = Math.hypot(d[0], d[1]);
  if (l < 1e-9) return { ends: [{ at: a }, { at: b }], axis: null, through: [] };
  const lean = Math.atan2(Math.min(Math.abs(d[0]), Math.abs(d[1])), Math.max(...d.map(Math.abs)));
  if (straighten && lean <= AXIS_ANGLE) {
    const axis = Math.abs(d[0]) > Math.abs(d[1]) ? 'x' : 'y';
    // The coordinate the whole line has: a vertical line's x.
    const k = axis === 'x' ? 1 : 0;
    let hit: CutTarget | undefined;
    let best = tol;
    for (const t of targets) {
      const off = Math.min(Math.abs(t.at[k] - a[k]), Math.abs(t.at[k] - b[k]));
      if (off < best - SAME || (!hit && off <= best)) {
        hit = t;
        best = off;
      }
    }
    const c = hit ? hit.at[k] : round(a[k]);
    const at = (p: Vec2): Vec2 => (k === 0 ? [c, round(p[1])] : [round(p[0]), c]);
    return { ends: [endAt(at(a), hit), endAt(at(b), hit)], axis, through: hit ? [hit] : [] };
  }
  const u: Vec2 = [d[0] / l, d[1] / l];
  const near = targets
    .map((t) => {
      const v = sub(t.at, a);
      return { t, along: dot(v, u), off: Math.abs(v[0] * u[1] - v[1] * u[0]) };
    })
    .filter((x) => x.off <= tol && x.along > -tol && x.along < l + tol)
    .sort((x, y) => x.off - y.off);
  const first = near[0];
  const free: SnappedCut = {
    ends: [{ at: [round(a[0]), round(a[1])] }, { at: [round(b[0]), round(b[1])] }],
    axis: null,
    through: [],
  };
  if (!first) return free;
  const second = near.find((x) => Math.abs(x.along - first.along) > 4 * tol);
  if (second) {
    // Through both centres: the ends are on them, so the line follows both. Cut and drawing go on
    // past the ends.
    const [p, q] = first.along < second.along ? [first.t, second.t] : [second.t, first.t];
    return { ends: [endAt(p.at, p), endAt(q.at, q)], axis: null, through: [p, q] };
  }
  const { t } = first;
  const on = (p: Vec2): Vec2 => {
    const s = dot(sub(p, t.at), u);
    return [t.at[0] + u[0] * s, t.at[1] + u[1] * s];
  };
  return { ends: [endAt(on(a), t), endAt(on(b), t)], axis: null, through: [t] };
}

/** What the line does, in words, for the prompt. */
export function cutHint(s: SnappedCut): string {
  const [t, second] = s.through;
  const lie = s.axis === 'x' ? 'Horizontal' : s.axis === 'y' ? 'Vertical' : 'At an angle';
  const size = (c: CutTarget) => Number((2 * (c.radius ?? 0)).toFixed(2));
  const name = (c: CutTarget) =>
    c.radius === undefined
      ? 'the middle of the view'
      : c.full
        ? `the centre of Ø${size(c)}`
        : `the centre of R${size(c) / 2}`;
  const through = second && t ? `${name(t)} and ${name(second)}` : t ? name(t) : null;
  return `${lie}${through ? `, through ${through}` : ''}. Alt: no snapping`;
}

/** Which way a section looks on its parent, as the arrows there point: "to the right". */
export function lookWords(look: Vec2): string {
  const [x, y] = look;
  const h = Math.abs(x) < 0.17 * Math.hypot(x, y) ? '' : x > 0 ? 'right' : 'left';
  const v = Math.abs(y) < 0.17 * Math.hypot(x, y) ? '' : y > 0 ? 'up' : 'down';
  if (h && v) return `${v} and to the ${h}`;
  return h ? `to the ${h}` : v;
}
