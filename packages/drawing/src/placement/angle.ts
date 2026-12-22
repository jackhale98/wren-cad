/**
 * Angle dimensions: which of the sectors around the vertex the arc is drawn in. Two lines that
 * meet make four sectors (φ, π − φ, and each again opposite), and the printed value belongs to
 * two of them. The arc follows the value: `measure` and the anchors say which sector is the usual
 * one, and when its opening is not the value the neighbouring sector, or a reflex arc, is drawn
 * instead. So the arc and the number always describe the same angle, in every view (audit 2.4).
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { AngleDimension, AnnotationAnchor, RefPoint, Vec2 } from '@wren-cad/contracts';
import { dist2, dot2, dot3, norm2, norm3, scale2, sub2 } from '../annotation/geom';
import type { SolvedView } from '../view/solve';
import { anchorDirection, projectedSegment, spanNormal, viewDirection } from './anchors';

export interface AngleLeg {
  /** Unit direction from the vertex, on the sheet. */
  dir: Vec2;
  /** How far the geometry runs along it (extension lines start beyond it). */
  ext: number;
}

export interface AngleLegs {
  vertex: Vec2;
  legs: [AngleLeg, AngleLeg];
}

export interface AngleSector {
  legs: [AngleLeg, AngleLeg];
  /** The arc goes the long way round (a revolve of more than 180°). */
  reflex: boolean;
}

const flipped = (l: AngleLeg): AngleLeg => ({ dir: scale2(l.dir, -1), ext: 0 });
const opening = (a: AngleLeg, b: AngleLeg): number =>
  Math.acos(Math.max(-1, Math.min(1, dot2(a.dir, b.dir))));

/**
 * Where the two refs meet on the view and the legs that run from there along the geometry. A
 * planar face at `axis` (M4.1, a draft angle from the neutral face) is its normal, on the side of
 * the other leg. Null when the angle is not seen true in this view.
 */
export function angleLegs(
  v: SolvedView,
  anchors: readonly [AnnotationAnchor, AnnotationAnchor],
  at: readonly RefPoint[] | undefined,
): AngleLegs | null {
  const s0 = projectedSegment(v, anchors[0]);
  const s1 = projectedSegment(v, anchors[1]);
  if (!s0 || !s1) return null;
  // The angle must lie in the view plane to be seen true.
  const d0 = anchorDirection(anchors[0]);
  const d1 = anchorDirection(anchors[1]);
  if (d0 && d1) {
    const sn = spanNormal(d0, d1);
    if (sn && Math.abs(Math.abs(dot3(sn, v.frame.n)) - 1) > 1e-6) return null;
  }
  const vertex = intersect(s0, s1);
  if (!vertex) return null;
  const ray = (s: [Vec2, Vec2]): AngleLeg => {
    const far = dist2(s[0], vertex) > dist2(s[1], vertex) ? s[0] : s[1];
    return { dir: norm2(sub2(far, vertex)), ext: dist2(far, vertex) };
  };
  const legs: [AngleLeg, AngleLeg] = [ray(s0), ray(s1)];
  for (const i of [0, 1] as const) {
    const an = anchors[i];
    if (at?.[i] !== 'axis' || an.kind !== 'plane') continue;
    const n = viewDirection(v, an.normal);
    if (!n) return null;
    legs[i] = { dir: dot2(n, legs[i === 0 ? 1 : 0].dir) < 0 ? scale2(n, -1) : n, ext: 0 };
  }
  return { vertex, legs };
}

/**
 * The sector to draw for `value` (rad; absent while the dimension needs attention: the usual
 * sector). The usual one is between the legs, or for `supplement` the one beside it; it stays
 * when two sectors fit equally well (90°).
 */
export function angleSector(
  legs: readonly [AngleLeg, AngleLeg],
  value: number | undefined,
  measure: AngleDimension['measure'],
  opposite: boolean | undefined,
): AngleSector {
  const beside: [AngleLeg, AngleLeg] = [legs[0], flipped(legs[1])];
  const between: [AngleLeg, AngleLeg] = [legs[0], legs[1]];
  const usual = measure === 'supplement' ? beside : between;
  const other = measure === 'supplement' ? between : beside;
  let best: AngleSector = { legs: usual, reflex: false };
  if (value !== undefined) {
    let err = Math.abs(opening(...usual) - value);
    for (const [pair, reflex] of [
      [other, false],
      [usual, true],
      [other, true],
    ] as const) {
      const open = opening(...pair);
      const e = Math.abs((reflex ? 2 * Math.PI - open : open) - value);
      if (e < err - 1e-9) {
        err = e;
        best = { legs: pair, reflex };
      }
    }
  }
  return opposite ? { ...best, legs: [flipped(best.legs[0]), flipped(best.legs[1])] } : best;
}

/** What the regen measures for `measure: 'between'` (kernel-client), from the anchors alone. */
function betweenAngle(
  anchors: readonly [AnnotationAnchor, AnnotationAnchor],
  at: readonly RefPoint[] | undefined,
): number | null {
  const [a, b] = anchors;
  const acos = (c: number) => Math.acos(Math.max(-1, Math.min(1, c)));
  const isPlane = (i: 0 | 1) => anchors[i].kind === 'plane' && at?.[i] !== 'axis';
  const dirOf = (x: AnnotationAnchor) =>
    x.kind === 'plane' ? norm3(x.normal) : anchorDirection(x);
  const da = dirOf(a);
  const db = dirOf(b);
  if (!da || !db) return null;
  const c = dot3(da, db);
  if (isPlane(0) && isPlane(1)) return acos(c);
  if (isPlane(0) !== isPlane(1)) return Math.PI / 2 - acos(Math.abs(c));
  if (a.kind === 'line' && b.kind === 'line') {
    // Edges that share a vertex: the corner's own angle.
    for (const [p, sp] of [
      [a.a, 1],
      [a.b, -1],
    ] as const)
      for (const [q, sq] of [
        [b.a, 1],
        [b.b, -1],
      ] as const)
        if (Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-6) return acos(c * sp * sq);
  }
  return acos(Math.abs(c));
}

/**
 * How to store a new angle so that its arc is in the sector the user pointed at: the one between
 * the two picked points, seen from the vertex. Null when the angle is not seen true in the view.
 */
export function angleChoiceAt(
  v: SolvedView,
  anchors: readonly [AnnotationAnchor, AnnotationAnchor],
  at: readonly RefPoint[] | undefined,
  picks: readonly [Vec2, Vec2],
): { measure?: 'supplement'; opposite?: true } | null {
  const found = angleLegs(v, anchors, at);
  const between = betweenAngle(anchors, at);
  if (!found || between === null) return null;
  // The picked side of each line; a leg that is a face's normal is not a line that was picked.
  const side = (i: 0 | 1): number => {
    const an = anchors[i];
    if (an.kind === 'plane' && at?.[i] === 'axis') return 1;
    return dot2(sub2(picks[i], found.vertex), found.legs[i].dir) < -1e-9 ? -1 : 1;
  };
  const want = [side(0), side(1)] as const;
  for (const opposite of [false, true])
    for (const measure of ['between', 'supplement'] as const) {
      const value = measure === 'between' ? between : Math.PI - between;
      const s = angleSector(found.legs, value, measure, opposite);
      const same = ([0, 1] as const).every(
        (i) => dot2(s.legs[i].dir, found.legs[i].dir) * want[i] > 0,
      );
      if (same && !s.reflex)
        return {
          ...(measure === 'supplement' ? { measure } : {}),
          ...(opposite ? { opposite } : {}),
        };
    }
  return null;
}

function intersect(a: [Vec2, Vec2], b: [Vec2, Vec2]): Vec2 | null {
  const d1 = sub2(a[1], a[0]);
  const d2 = sub2(b[1], b[0]);
  const den = d1[0] * d2[1] - d1[1] * d2[0];
  if (Math.abs(den) < 1e-12 * Math.max(1, Math.hypot(...d1) * Math.hypot(...d2))) return null;
  const w = sub2(b[0], a[0]);
  const t = (w[0] * d2[1] - w[1] * d2[0]) / den;
  return [a[0][0] + d1[0] * t, a[0][1] + d1[1] * t];
}
