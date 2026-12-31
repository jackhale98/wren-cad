/** Where a section plane cuts a triangle mesh: the outline of the cut face (pure). */

import type { Vec3 } from '@wren-cad/contracts';
import { type SectionEq, sectionDistance } from './section';

export interface Contour {
  /** One segment per cut triangle: x0 y0 z0 x1 y1 z1, in the mesh's coordinates. */
  segments: Float32Array;
  /** The triangle each segment lies in. */
  triangles: Uint32Array;
}

/**
 * The segments in which the plane cuts the triangles. A point on the plane counts as above it, so a
 * triangle gives one segment or none, and neighbours meet: each edge is always cut from its lower
 * end, which gives both of its triangles the same point to the last bit.
 */
export function cutMesh(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  eq: SectionEq,
): Contour {
  const [nx, ny, nz] = eq.n;
  const above = new Float32Array(positions.length / 3);
  for (let i = 0; i < above.length; i++) {
    above[i] =
      nx * (positions[3 * i] as number) +
      ny * (positions[3 * i + 1] as number) +
      nz * (positions[3 * i + 2] as number) -
      eq.offset;
  }
  const segments: number[] = [];
  const triangles: number[] = [];
  const crossing = (a: number, b: number) => {
    const [lo, hi] = (above[a] as number) < 0 ? [a, b] : [b, a];
    const dl = above[lo] as number;
    const t = dl / (dl - (above[hi] as number));
    for (let k = 0; k < 3; k++) {
      const p = positions[3 * lo + k] as number;
      segments.push(p + ((positions[3 * hi + k] as number) - p) * t);
    }
  };
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i] as number;
    const b = indices[i + 1] as number;
    const c = indices[i + 2] as number;
    const ua = (above[a] as number) >= 0;
    const ub = (above[b] as number) >= 0;
    const uc = (above[c] as number) >= 0;
    if (ua === ub && ub === uc) continue;
    if (ua !== ub) crossing(a, b);
    if (ub !== uc) crossing(b, c);
    if (uc !== ua) crossing(c, a);
    triangles.push(i / 3);
  }
  return { segments: new Float32Array(segments), triangles: new Uint32Array(triangles) };
}

/** Whether a point of the plane is in the material: a line from it crosses the outline oddly often. */
export function insideContour(segments: ArrayLike<number>, eq: SectionEq, p: Vec3): boolean {
  // Two directions of the plane; which ones does not matter.
  const [nx, ny, nz] = eq.n;
  const flat = Math.abs(nx) < 0.6 ? [1, 0, 0] : [0, 1, 0];
  const [fx, fy, fz] = flat as [number, number, number];
  const u: Vec3 = [ny * fz - nz * fy, nz * fx - nx * fz, nx * fy - ny * fx];
  const v: Vec3 = [ny * u[2] - nz * u[1], nz * u[0] - nx * u[2], nx * u[1] - ny * u[0]];
  const on = (d: Vec3, i: number) =>
    ((segments[i] as number) - p[0]) * d[0] +
    ((segments[i + 1] as number) - p[1]) * d[1] +
    ((segments[i + 2] as number) - p[2]) * d[2];
  let inside = false;
  for (let i = 0; i + 5 < segments.length; i += 6) {
    const va = on(v, i);
    const vb = on(v, i + 3);
    if (va >= 0 === vb >= 0) continue;
    const ua = on(u, i);
    const at = ua + ((on(u, i + 3) - ua) * va) / (va - vb);
    if (at > 0) inside = !inside;
  }
  return inside;
}

/** Where a ray that starts on the side that was cut away meets the plane; null when it does not. */
export function enterCut(eq: SectionEq, origin: Vec3, dir: Vec3): { t: number; at: Vec3 } | null {
  const above = sectionDistance(eq, origin);
  const fall = -(eq.n[0] * dir[0] + eq.n[1] * dir[1] + eq.n[2] * dir[2]);
  if (above <= 0 || fall < 1e-9) return null;
  const t = above / fall;
  return { t, at: [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t] };
}
