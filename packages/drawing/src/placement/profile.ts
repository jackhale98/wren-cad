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
): Segment[] {
  const own: Segment[] = [];
  const edges: Segment[] = [];
  const is = whole(face);
  for (const c of proj?.curves ?? []) {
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
