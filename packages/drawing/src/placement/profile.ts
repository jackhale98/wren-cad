/**
 * Where a view shows what an annotation points at, from the lines the view draws: a face in profile
 * (seen edge-on, as an outline, or cut), a circle or arc face-on, a cylinder from the side. Import
 * places a callout only where one of these is there to point at, and a chamfer's leader goes to it.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type {
  AnnotationAnchor,
  Curve2,
  Id,
  ProjectedCurve,
  Vec2,
  ViewProjection,
} from '@wren-cad/contracts';
import { dist2, dot2, norm2, perp2, sub2 } from '../annotation/geom';
import { type SolvedView, viewToSheet } from '../view/solve';
import { projectCircle, projectedSegment } from './anchors';

export type Segment = [Vec2, Vec2];

/** Sheet mm: how near a line must be to where the model says it is. */
const NEAR = 0.05;

/** The ends of a straight curve. */
export function straight(c: Curve2): Segment | null {
  if (c.kind === 'line') return [c.a, c.b];
  if (c.kind !== 'polyline' || c.points.length !== 2) return null;
  return [c.points[0] as Vec2, c.points[1] as Vec2];
}

const whole = (name: string | undefined) => name?.replace(/#\d+$/, '');

/** Whether the view draws a line, rather than leaving it out as hidden or smooth. */
const drawn = (c: ProjectedCurve, v: SolvedView) =>
  c.role === 'visible' && !(c.edge === 'smooth' && v.display.tangentEdges === 'off');

const toSheet = (v: SolvedView, s: Segment): Segment => [
  viewToSheet(v, s[0]),
  viewToSheet(v, s[1]),
];

/** Distance of `p` from the endless line through `s`. */
const offLine = (p: Vec2, s: Segment) =>
  Math.abs(dot2(sub2(p, s[0]), perp2(norm2(sub2(s[1], s[0])))));

/**
 * The visible lines (sheet mm) that are a face in profile: its cut edges, its outline, or, of a flat
 * face seen edge-on, the edges of it that lie on that line.
 */
export function faceProfile(
  v: SolvedView,
  proj: ViewProjection | undefined,
  face: string,
  anchor?: AnnotationAnchor | null,
  /** Of an assembly: the component the face is on. */
  path?: readonly Id[],
): Segment[] {
  const own: Segment[] = [];
  const edges: Segment[] = [];
  const is = whole(face);
  for (const c of proj?.curves ?? []) {
    if (c.path?.join('/') !== path?.join('/')) continue;
    const line = drawn(c, v) ? straight(c.curve) : null;
    if (!line || dist2(line[0], line[1]) < 1e-6) continue;
    if (whole(c.cutFace) === is || whole(c.face) === is) own.push(toSheet(v, line));
    else if (is && c.name?.includes(is)) edges.push(toSheet(v, line));
  }
  if (own.length > 0) return own;
  const edgeOn = anchor?.kind === 'plane' ? projectedSegment(v, anchor) : null;
  if (!edgeOn || dist2(edgeOn[0], edgeOn[1]) < 1e-6) return [];
  return edges.filter((s) => offLine(s[0], edgeOn) < NEAR && offLine(s[1], edgeOn) < NEAR);
}

/** The profile a leader with its text in direction `to` goes to: the one farthest that way. */
export function profileToward(segments: readonly Segment[], to: Vec2): Segment | undefined {
  const reach = (s: Segment) => dot2([(s[0][0] + s[1][0]) / 2, (s[0][1] + s[1][1]) / 2], to);
  let best: Segment | undefined;
  for (const s of segments) if (!best || reach(s) > reach(best) + 1e-6) best = s;
  return best;
}

/** Whether a view draws the circle or arc of `anchor`: as one face-on, or as two sides. */
export function circleSeen(
  v: SolvedView,
  proj: ViewProjection,
  anchor: Extract<AnnotationAnchor, { kind: 'circle' }>,
): 'faceOn' | 'sideOn' | null {
  const pc = projectCircle(v, anchor);
  const lines = proj.curves.filter((c) => drawn(c, v));
  if (pc.kind === 'faceOn') {
    const round = (p: Vec2) => Math.abs(dist2(viewToSheet(v, p), pc.center) - pc.radius) < NEAR;
    const seen = lines.some(({ curve: c }) => {
      if (c.kind === 'arc')
        return (
          dist2(viewToSheet(v, c.center), pc.center) < NEAR &&
          Math.abs(c.radius * v.scale - pc.radius) < NEAR
        );
      // A draft's arc is a run of short lines.
      return c.kind === 'polyline' && c.points.length > 2 && c.points.every(round);
    });
    return seen ? 'faceOn' : null;
  }
  if (pc.kind !== 'sideOn') return null;
  const sides = [-1, 1].map(
    (k): Vec2 => [
      pc.center[0] + pc.across[0] * pc.radius * k,
      pc.center[1] + pc.across[1] * pc.radius * k,
    ],
  );
  const has = sides.every((p) =>
    lines.some((c) => {
      const line = straight(c.curve);
      if (!line) return false;
      const s = toSheet(v, line);
      if (dist2(s[0], s[1]) < NEAR) return false;
      const along = Math.abs(dot2(norm2(sub2(s[1], s[0])), norm2(pc.across))) < 1e-3;
      return along && offLine(p, s) < NEAR && Math.min(dist2(p, s[0]), dist2(p, s[1])) < 5;
    }),
  );
  return has ? 'sideOn' : null;
}

/** Whether a view draws an arc about the centre of `anchor`, seen face-on. */
export function concentricSeen(
  v: SolvedView,
  proj: ViewProjection,
  anchor: Extract<AnnotationAnchor, { kind: 'circle' }>,
): boolean {
  const pc = projectCircle(v, anchor);
  if (pc.kind !== 'faceOn') return false;
  return proj.curves.some(
    (c) =>
      drawn(c, v) &&
      c.curve.kind === 'arc' &&
      dist2(viewToSheet(v, c.curve.center), pc.center) < NEAR,
  );
}

/**
 * The spans of a circle that a view draws, as sheet angles (radians, counter-clockwise from the
 * first to the second); empty when it draws none of it, or does not say.
 */
export function arcSpans(
  v: SolvedView,
  proj: ViewProjection | undefined,
  center: Vec2,
  radius: number,
): [number, number][] {
  const out: [number, number][] = [];
  for (const { curve: c } of proj?.curves.filter((k) => drawn(k, v)) ?? []) {
    if (c.kind === 'arc') {
      if (
        dist2(viewToSheet(v, c.center), center) < NEAR &&
        Math.abs(c.radius * v.scale - radius) < NEAR
      )
        out.push([c.start, c.end]);
    } else if (c.kind === 'polyline' && c.points.length > 2) {
      const at = c.points.map((p) => sub2(viewToSheet(v, p), center));
      if (at.some((p) => Math.abs(Math.hypot(p[0], p[1]) - radius) > NEAR)) continue;
      let turn = 0;
      for (let i = 0; i + 1 < at.length; i++) {
        const [p, q] = [at[i] as Vec2, at[i + 1] as Vec2];
        turn += Math.atan2(p[0] * q[1] - p[1] * q[0], dot2(p, q));
      }
      const first = at[turn >= 0 ? 0 : at.length - 1] as Vec2;
      const a = Math.atan2(first[1], first[0]);
      out.push([a, a + Math.abs(turn)]);
    }
  }
  return out;
}

/** `angle` (radians), or the nearest one at which the arc is there for an arrow to touch. */
export function onArc(angle: number, spans: readonly [number, number][]): number {
  const turn = 2 * Math.PI;
  let best = angle;
  let off = Number.POSITIVE_INFINITY;
  for (const [a, b] of spans) {
    const span = b - a;
    if (span >= turn - 1e-6) return angle;
    const inset = Math.min((5 * Math.PI) / 180, span / 4);
    const t = (((angle - a) % turn) + turn) % turn;
    if (t >= inset && t <= span - inset) return angle;
    for (const end of [a + inset, b - inset]) {
      const d = Math.abs(((((angle - end) % turn) + turn + Math.PI) % turn) - Math.PI);
      if (d < off) {
        off = d;
        best = end;
      }
    }
  }
  return best;
}

/** A curve of the projection as points, view plane. */
function run(c: Curve2): Vec2[] {
  const s = straight(c);
  if (s) return s;
  if (c.kind === 'polyline') return c.points;
  if (c.kind !== 'arc') return [];
  const n = 24;
  return Array.from({ length: n + 1 }, (_, i): Vec2 => {
    const t = c.start + ((c.end - c.start) * i) / n;
    return [c.center[0] + c.radius * Math.cos(t), c.center[1] + c.radius * Math.sin(t)];
  });
}

/**
 * Which side of a line the view leaves free: not the material a section cuts there, else the one
 * with fewer lines on the way out of the view. `n`, or its opposite.
 */
export function freeSide(v: SolvedView, proj: ViewProjection | undefined, at: Vec2, n: Vec2): Vec2 {
  const count = (d: Vec2, curves: readonly Curve2[]) => {
    const from: Vec2 = [at[0] + d[0] * NEAR, at[1] + d[1] * NEAR];
    // Slightly off to one side, so that it does not run along a line or through a corner.
    const side = perp2(d);
    let hits = 0;
    for (const c of curves) {
      const pts = run(c).map((p) => sub2(viewToSheet(v, p), from));
      for (let i = 0; i + 1 < pts.length; i++) {
        const [p, q] = [pts[i] as Vec2, pts[i + 1] as Vec2];
        const [sp, sq] = [dot2(p, side) - 1e-3, dot2(q, side) - 1e-3];
        if (sp >= 0 === sq >= 0) continue;
        if (dot2(p, d) + ((dot2(q, d) - dot2(p, d)) * sp) / (sp - sq) > 0) hits++;
      }
    }
    return hits;
  };
  const back: Vec2 = [-n[0], -n[1]];
  const cut = (proj?.sectionFaces ?? []).map((f) => f.loops.flat());
  const solid = (d: Vec2) => cut.some((loops) => count(d, loops) % 2 === 1);
  if (solid(n) !== solid(back)) return solid(n) ? back : n;
  const lines = (proj?.curves ?? []).filter((k) => drawn(k, v)).map((k) => k.curve);
  const [x, y] = [count(n, lines), count(back, lines)];
  if (x !== y) return x < y ? n : back;
  return dot2(sub2(v.position, at), n) > 0 ? back : n;
}
