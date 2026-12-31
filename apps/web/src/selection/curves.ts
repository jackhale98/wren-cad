/**
 * What a picked curve is (a straight line, a circle or an arc), measured on its drawn points: to
 * tell the candidates of the "Which one?" chooser apart, and not to ask when all of them would give
 * the same axis (review finding 45).
 */

import type { PickHit, RegenResult, Vec3 } from '@wren-cad/contracts';
import { fmtNumber } from '@wren-cad/ui';

export type CurveShape =
  | { kind: 'line'; at: Vec3; dir: Vec3; length: number }
  | { kind: 'circle' | 'arc'; at: Vec3; dir: Vec3; radius: number };

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: Vec3) => Math.hypot(...a);
const times = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

/** Meshes hold 32-bit numbers: 1e-3 mm is above their noise, and below what anybody draws. */
const NEAR = 1e-3;

/** The points a curve is drawn through (model space), or null when the hit is no curve. */
export function curvePoints(result: RegenResult | undefined, hit: PickHit): Vec3[] | null {
  if (hit.path) return null; // of a component: drawn where it is placed, not as in its part
  let flat: ArrayLike<number> | undefined;
  if (hit.kind === 'edge') {
    const mesh = result?.bodies.find((b) => b.id === hit.bodyId)?.mesh;
    const from = mesh?.edgeRanges[2 * hit.index];
    const count = mesh?.edgeRanges[2 * hit.index + 1];
    if (mesh && from !== undefined && count !== undefined)
      flat = mesh.edgePositions.subarray(from * 3, (from + count) * 3);
  } else if (hit.kind === 'sketchCurve') {
    const s = result?.sketches.find((x) => x.featureId === hit.bodyId);
    flat = s?.curves.find((c) => c.entity === hit.entity)?.points;
  }
  if (!flat || flat.length < 6) return null;
  const out: Vec3[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3)
    out.push([flat[i] as number, flat[i + 1] as number, flat[i + 2] as number]);
  return out;
}

/** The line or circle through all of the points; null for any other curve. */
export function curveShape(points: readonly Vec3[]): CurveShape | null {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;
  const closed = len(sub(last, first)) < NEAR;
  const span = sub(last, first);
  const length = len(span);
  if (!closed) {
    const dir = times(span, 1 / length);
    if (points.every((p) => len(cross(sub(p, first), dir)) < NEAR))
      return { kind: 'line', at: first, dir, length };
  }
  // The circle through three points well apart; the others have to lie on it.
  const n = closed ? points.length - 1 : points.length;
  const b = points[closed ? Math.floor(n / 3) : Math.floor(n / 2)];
  const c = closed ? points[Math.floor((2 * n) / 3)] : last;
  if (n < 3 || !b || !c) return null;
  const [u, v] = [sub(b, first), sub(c, first)];
  const w = cross(u, v);
  const ww = dot(w, w);
  if (ww < 1e-12) return null;
  const at = times(cross(sub(times(v, dot(u, u)), times(u, dot(v, v))), w), 1 / (2 * ww));
  const centre: Vec3 = [first[0] + at[0], first[1] + at[1], first[2] + at[2]];
  const radius = len(at);
  const dir = times(w, 1 / Math.sqrt(ww));
  const on = points.every((p) => {
    const d = sub(p, centre);
    return Math.abs(len(d) - radius) < NEAR && Math.abs(dot(d, dir)) < NEAR;
  });
  return on ? { kind: closed ? 'circle' : 'arc', at: centre, dir, radius } : null;
}

/** Whether both stand for the same axis (`parallel`: for the same direction, wherever they are). */
export function sameAxis(a: CurveShape, b: CurveShape, parallel = false): boolean {
  if (len(cross(a.dir, b.dir)) > 1e-4) return false;
  return parallel || len(cross(sub(b.at, a.at), a.dir)) < NEAR;
}

/** Fields that take the axis of what is picked, or only its direction. */
const AXIS = /^\/(definition\/)?axis$/;
const DIRECTION = /^\/(second\/)?direction$/;

/** Whether it makes no difference to the field at `path` which of the candidates it gets. */
export function sameForField(
  path: string | undefined,
  hits: readonly PickHit[],
  result: RegenResult | undefined,
): boolean {
  if (!path || !(AXIS.test(path) || DIRECTION.test(path))) return false;
  const shapes = hits.map((h) => {
    const p = curvePoints(result, h);
    return p && curveShape(p);
  });
  const [a, ...rest] = shapes;
  return !!a && rest.every((b) => !!b && sameAxis(a, b, DIRECTION.test(path)));
}

const round = (v: number) => fmtNumber(Math.round(v * 100) / 100);

/** "at 20, 0, 6 mm". */
export const describePoint = (p: Vec3): string => `at ${p.map(round).join(', ')} mm`;

/** "Ø 20 mm at 0, 0, 6 mm" or "40 mm long at …": tells two edges of one body apart. */
export function describeCurve(shape: CurveShape): string {
  if (shape.kind === 'line')
    return `${round(shape.length)} mm long, ${describePoint(
      [0, 1, 2].map(
        (i) => (shape.at[i] as number) + ((shape.dir[i] as number) * shape.length) / 2,
      ) as Vec3,
    )}`;
  const size =
    shape.kind === 'circle' ? `Ø ${round(2 * shape.radius)}` : `R ${round(shape.radius)}`;
  return `${size} mm, ${describePoint(shape.at)}`;
}
