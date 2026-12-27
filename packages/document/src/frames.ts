// SPDX-License-Identifier: GPL-3.0-or-later
/** Placement frames (`Frame`: origin, z, x; y = z × x) as rigid transforms. Pure math, mm. */

import type { Frame, Vec3 } from '@wren-cad/contracts';

export const IDENTITY_FRAME: Frame = { origin: [0, 0, 0], z: [0, 0, 1], x: [1, 0, 0] };

/** How far from unit length and square a stored frame may be. */
const TOLERANCE = 1e-6;

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

/** Are `z` and `x` unit vectors at right angles, within what rounding explains? */
export function isRigidFrame(f: Frame): boolean {
  return (
    Math.abs(length(f.z) - 1) < TOLERANCE &&
    Math.abs(length(f.x) - 1) < TOLERANCE &&
    Math.abs(dot(f.z, f.x)) < TOLERANCE
  );
}

/** Rounds to `digits` decimals, without −0, so equal placements are stored equally. */
const round = (v: Vec3, digits: number): Vec3 => {
  const k = 10 ** digits;
  return v.map((n) => Math.round(n * k) / k + 0) as Vec3;
};

/**
 * The same placement with exact unit, square directions, rounded for storage (1e-9 mm, 1e-12).
 * Null when `z` and `x` do not span a plane or a number is not finite.
 */
export function tidyFrame(f: Frame): Frame | null {
  const lz = length(f.z);
  if (![...f.origin, ...f.z, ...f.x].every(Number.isFinite) || lz < TOLERANCE) return null;
  const z = f.z.map((n) => n / lz) as Vec3;
  const k = dot(f.x, z);
  const x = f.x.map((n, i) => n - k * (z[i] as number)) as Vec3;
  const lx = length(x);
  if (lx < TOLERANCE) return null;
  return {
    origin: round(f.origin, 9),
    z: round(z, 12),
    x: round(x.map((n) => n / lx) as Vec3, 12),
  };
}

/** The same direction as a unit vector, rounded for storage; null when it has none. */
export function tidyDirection(v: Vec3): Vec3 | null {
  const l = length(v);
  if (!v.every(Number.isFinite) || l < TOLERANCE) return null;
  return round(v.map((n) => n / l) as Vec3, 12);
}

/** A direction given in `f`, in the coordinates `f` is given in. */
export function frameDirection(f: Frame, v: Vec3): Vec3 {
  const y = cross(f.z, f.x);
  return [0, 1, 2].map(
    (i) => (f.x[i] as number) * v[0] + (y[i] as number) * v[1] + (f.z[i] as number) * v[2],
  ) as Vec3;
}

/** A point given in `f`, in the coordinates `f` is given in. */
export function framePoint(f: Frame, p: Vec3): Vec3 {
  const d = frameDirection(f, p);
  return [d[0] + f.origin[0], d[1] + f.origin[1], d[2] + f.origin[2]];
}

/** `inner`, which is given in `outer`, in the coordinates `outer` is given in. */
export function composeFrames(outer: Frame, inner: Frame): Frame {
  return {
    origin: framePoint(outer, inner.origin),
    z: frameDirection(outer, inner.z),
    x: frameDirection(outer, inner.x),
  };
}

/** The frame that undoes `f`: `composeFrames(f, invertFrame(f))` is the identity. */
export function invertFrame(f: Frame): Frame {
  const y = cross(f.z, f.x);
  const back = (v: Vec3): Vec3 => [dot(f.x, v), dot(y, v), dot(f.z, v)];
  const o = back(f.origin);
  return { origin: [-o[0], -o[1], -o[2]], z: back([0, 0, 1]), x: back([1, 0, 0]) };
}
