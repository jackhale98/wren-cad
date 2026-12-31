/**
 * Pickable geometry where it is in the scene (M6, ADR-111): a body as the kernel made it, or a body
 * of a part drawn by an instance. Picking works on these and does not ask which one it has. An
 * instance's geometry stays in the part's coordinates; rays go in and hits come out.
 */

import type { Frame, Id, MeshBuffers, PickHit, PickKind, Vec3 } from '@wren-cad/contracts';
import { type BufferGeometry, Matrix4 } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import type { FaceIdLayout } from './ids';
import type { ProjectFn } from './pick';
import type { Bounds } from './views';

/** One mesh and what picking derives from it when first needed. Shared by every instance of it. */
export interface PickShape {
  geometry: BufferGeometry;
  buffers: MeshBuffers;
  triangles: number;
  bvh: MeshBVH | null;
  triFace: Uint32Array | null;
  vertices: Float32Array | null;
  /** Those of `vertices` that nobody can see. */
  hiddenVertices: ReadonlySet<number> | null;
  faceLayout: FaceIdLayout | null;
}

export interface Placed {
  bodyId: string;
  /** The instance it belongs to; null for a body. */
  path: readonly Id[] | null;
  shape: PickShape;
  /** In the scene. */
  bounds: Bounds;
  /** From the shape's coordinates to the scene and back; null where they are the same. */
  toWorld: Matrix4 | null;
  toLocal: Matrix4 | null;
}

export const emptyPickData = (): Pick<
  PickShape,
  'bvh' | 'triFace' | 'vertices' | 'hiddenVertices' | 'faceLayout'
> => ({
  bvh: null,
  triFace: null,
  vertices: null,
  hiddenVertices: null,
  faceLayout: null,
});

/** The rigid transform of a placement (y = z × x). */
export function frameMatrix(f: Frame, out = new Matrix4()): Matrix4 {
  const [zx, zy, zz] = f.z;
  const [xx, xy, xz] = f.x;
  const [ox, oy, oz] = f.origin;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  return out.set(xx, yx, zx, ox, xy, yy, zy, oy, xz, yz, zz, oz, 0, 0, 0, 1);
}

export function transformPoint(m: Matrix4 | null, p: Readonly<Vec3>): Vec3 {
  if (!m) return [p[0], p[1], p[2]];
  const e = m.elements;
  return [0, 1, 2].map(
    (k) =>
      (e[k] as number) * p[0] +
      (e[k + 4] as number) * p[1] +
      (e[k + 8] as number) * p[2] +
      (e[k + 12] as number),
  ) as Vec3;
}

export function transformDirection(m: Matrix4 | null, d: Readonly<Vec3>): Vec3 {
  if (!m) return [d[0], d[1], d[2]];
  const e = m.elements;
  return [0, 1, 2].map(
    (k) => (e[k] as number) * d[0] + (e[k + 4] as number) * d[1] + (e[k + 8] as number) * d[2],
  ) as Vec3;
}

/** The box around a box that was moved. */
export function transformBounds(m: Matrix4, b: Bounds): Bounds {
  const e = m.elements;
  const min: Vec3 = [0, 0, 0];
  const max: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let lo = e[k + 12] as number;
    let hi = lo;
    for (let a = 0; a < 3; a++) {
      const s = e[k + 4 * a] as number;
      const p = s * (b.min[a] as number);
      const q = s * (b.max[a] as number);
      lo += Math.min(p, q);
      hi += Math.max(p, q);
    }
    min[k] = lo;
    max[k] = hi;
  }
  return { min, max };
}

/** Does the ray pass through the box between `near` and `far`? */
export function rayHitsBounds(
  origin: Readonly<Vec3>,
  dir: Readonly<Vec3>,
  b: Bounds,
  near = 0,
  far = Number.POSITIVE_INFINITY,
): boolean {
  let t0 = near;
  let t1 = far;
  for (let k = 0; k < 3; k++) {
    const o = origin[k] as number;
    const d = dir[k] as number;
    const lo = b.min[k] as number;
    const hi = b.max[k] as number;
    if (Math.abs(d) < 1e-12) {
      if (o < lo || o > hi) return false;
      continue;
    }
    const a = (lo - o) / d;
    const c = (hi - o) / d;
    t0 = Math.max(t0, Math.min(a, c));
    t1 = Math.min(t1, Math.max(a, c));
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * Can anything of the box be drawn within `margin` px of the rectangle? Yes when part of the box is
 * behind the camera, where its outline on screen is not known.
 */
export function boundsNearRect(
  project: ProjectFn,
  b: Bounds,
  r: { x0: number; y0: number; x1: number; y1: number },
  margin: number,
): boolean {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  const s = { x: 0, y: 0 };
  for (let i = 0; i < 8; i++) {
    const x = (i & 1 ? b.max : b.min)[0];
    const y = (i & 2 ? b.max : b.min)[1];
    const z = (i & 4 ? b.max : b.min)[2];
    if (!project(x, y, z, s)) return true;
    x0 = Math.min(x0, s.x);
    x1 = Math.max(x1, s.x);
    y0 = Math.min(y0, s.y);
    y1 = Math.max(y1, s.y);
  }
  return x1 >= r.x0 - margin && x0 <= r.x1 + margin && y1 >= r.y0 - margin && y0 <= r.y1 + margin;
}

/** Line segments (x0 y0 z0 x1 y1 z1 …) moved by `m`, written at `offset`. */
export function writeSegments(
  m: Matrix4,
  segments: Float32Array,
  out: Float32Array,
  offset: number,
): void {
  const e = m.elements;
  const [m0, m1, m2, , m4, m5, m6, , m8, m9, m10, , m12, m13, m14] = e as unknown as number[];
  for (let i = 0; i < segments.length; i += 3) {
    const x = segments[i] as number;
    const y = segments[i + 1] as number;
    const z = segments[i + 2] as number;
    const o = offset + i;
    out[o] = (m0 as number) * x + (m4 as number) * y + (m8 as number) * z + (m12 as number);
    out[o + 1] = (m1 as number) * x + (m5 as number) * y + (m9 as number) * z + (m13 as number);
    out[o + 2] = (m2 as number) * x + (m6 as number) * y + (m10 as number) * z + (m14 as number);
  }
}

/** A hit on placed geometry; `at` and `normal` are in the shape's coordinates. */
export function hitOn(
  p: Placed,
  kind: PickKind,
  index: number,
  at: Readonly<Vec3>,
  distancePx: number,
  normal?: Readonly<Vec3>,
): PickHit {
  return {
    bodyId: p.bodyId,
    ...(p.path ? { path: [...p.path] } : {}),
    kind,
    index,
    point: transformPoint(p.toWorld, at),
    ...(normal ? { normal: transformDirection(p.toWorld, normal) } : {}),
    distancePx,
  };
}

/** Tells apart the hits and highlights of different instances. */
export const pathKey = (path: readonly Id[] | null | undefined): string =>
  path ? JSON.stringify(path) : '';

/** Is `path` the instance `above`, or inside it? */
export const isWithin = (path: readonly Id[], above: readonly Id[]): boolean =>
  above.length > 0 && above.length <= path.length && above.every((id, i) => id === path[i]);
