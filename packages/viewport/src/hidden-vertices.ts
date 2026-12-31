/**
 * Vertices of the B-rep that are no points of the part: where a circle starts and ends, where the
 * seam of a cylinder meets its rim, the poles of a ball. The kernel needs them, but nothing is drawn
 * there, so nothing is picked there either (as with the seams themselves, `isSeamEdge`).
 *
 * Decided by the lines that are drawn, not by names: a seam, or a closed line, has such a vertex
 * unless the lines through it have a corner or an end there. No three.js dependency.
 */

import type { MeshBuffers, Vec3 } from '@wren-cad/contracts';
import { isSeamEdge } from './geometry';
import { edgeEnds, vertexEps } from './ids';

/** A drawn line leaving a vertex: its first point there, the way on, and how many points it has. */
interface End {
  at: number;
  step: 1 | -1;
  count: number;
}

/** By the numbers `deriveVertices` gives them. */
export function hiddenVertices(mesh: MeshBuffers): ReadonlySet<number> {
  const { edgePositions, edgeRanges, edgeNames, bbox } = mesh;
  const { vertices, ends } = edgeEnds(edgePositions, edgeRanges, bbox);
  const drawn = new Map<number, End[]>();
  const suspects = new Set<number>();
  for (let e = 0; 2 * e < ends.length; e++) {
    const [a, b] = [ends[2 * e] as number, ends[2 * e + 1] as number];
    if (a < 0) continue;
    if (isSeamEdge(edgeNames[e])) {
      suspects.add(a).add(b);
      continue;
    }
    if (a === b) suspects.add(a);
    const first = edgeRanges[2 * e] as number;
    const count = Math.min(edgeRanges[2 * e + 1] as number, edgePositions.length / 3 - first);
    if (count < 2) continue;
    const put = (v: number, end: End) => drawn.set(v, [...(drawn.get(v) ?? []), end]);
    put(a, { at: first, step: 1, count });
    put(b, { at: first + count - 1, step: -1, count });
  }
  const hidden = new Set<number>();
  for (const v of suspects) {
    const [one, two, ...more] = drawn.get(v) ?? [];
    const there = one
      ? !two || more.length > 0 || isCorner(edgePositions, one, two)
      : isTip(mesh, [0, 1, 2].map((k) => vertices[3 * v + k]) as Vec3);
    if (!there) hidden.add(v);
  }
  return hidden;
}

const DEG = Math.PI / 180;

/** Two lines meet at an angle: by more than each of them, drawn in straight pieces, turns anyway. */
function isCorner(p: Float32Array, one: End, two: End): boolean {
  const way = ({ at, step }: End, k: number): Vec3 =>
    [0, 1, 2].map(
      (c) => (p[3 * (at + step * (k + 1)) + c] as number) - (p[3 * (at + step * k) + c] as number),
    ) as Vec3;
  const own = (e: End) => (e.count > 2 ? angle(way(e, 0), way(e, 1)) : 0);
  const back = way(two, 0).map((n) => -n) as Vec3;
  return angle(way(one, 0), back) > 2 * Math.max(own(one), own(two)) + DEG;
}

/** The surface comes to a point here (a cone's tip), where a ball's pole is as round as the rest. */
function isTip({ positions, indices, bbox }: MeshBuffers, at: Vec3): boolean {
  const eps = vertexEps(bbox);
  const here = new Set<number>();
  for (let i = 0; 3 * i < positions.length; i++) {
    if (at.every((n, c) => Math.abs((positions[3 * i + c] as number) - n) <= eps)) here.add(i);
  }
  const normals: Vec3[] = [];
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]] as [number, number, number];
    if (!here.has(a) && !here.has(b) && !here.has(c)) continue;
    const to = (from: number, i: number) =>
      [0, 1, 2].map(
        (k) => (positions[3 * i + k] as number) - (positions[3 * from + k] as number),
      ) as Vec3;
    const n = cross(to(a, b), to(a, c));
    const l = Math.hypot(...n);
    if (l > 0) normals.push(n.map((v) => v / l) as Vec3);
  }
  const mean = [0, 1, 2].map((k) => normals.reduce((s, n) => s + n[k as 0], 0)) as Vec3;
  return normals.some((n) => angle(n, mean) > 25 * DEG);
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const angle = (a: Vec3, b: Vec3): number =>
  Math.atan2(Math.hypot(...cross(a, b)), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
