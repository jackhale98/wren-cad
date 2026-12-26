// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What each type of mate holds (M6 6.4, ADR-115), as conditions between two frames: `a`'s, and the
 * target, which is `b`'s with flip and offsets applied. Everything the solver and the panels know
 * about a type comes from the tables here.
 */

import type { Frame, MateType, Vec3 } from '@wren-cad/contracts';
import { composeFrames, invertFrame } from '../frames';

/** The conditions of a joint. All zero: nothing is held. */
export interface Holds {
  /** The origins coincide along these axes of the target (x, y, z). */
  along: readonly [boolean, boolean, boolean];
  /** `axis`: the z axes point the same way; `all`: the x axes too. */
  turn: 'free' | 'axis' | 'all';
}

export const HOLDS: Record<MateType, Holds> = {
  fasten: { along: [true, true, true], turn: 'all' },
  revolute: { along: [true, true, true], turn: 'axis' },
  slider: { along: [true, true, false], turn: 'all' },
  cylindrical: { along: [true, true, false], turn: 'axis' },
  planar: { along: [false, false, true], turn: 'axis' },
  ball: { along: [true, true, true], turn: 'free' },
};

const TURNS = { free: 0, axis: 2, all: 3 } as const;
/** How many of the six freedoms it takes. */
export const conditions = (h: Holds): number => h.along.filter(Boolean).length + TURNS[h.turn];

/** Which values of a mate mean something for its type; the rest are not stored. */
export const mateUses = (type: MateType): { flip: boolean; distance: boolean; angle: boolean } => ({
  flip: HOLDS[type].turn !== 'free',
  distance: HOLDS[type].along[2] && HOLDS[type].turn !== 'free',
  angle: HOLDS[type].turn === 'all',
});

/** What a mate of this type leaves free that a value describes: how far along z, how far about it. */
export const mateLeaves = (type: MateType): { distance: boolean; angle: boolean } => ({
  distance: !HOLDS[type].along[2],
  angle: HOLDS[type].turn === 'axis',
});

export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const plus = (a: Vec3, b: Vec3, k = 1): Vec3 => [
  a[0] + k * b[0],
  a[1] + k * b[1],
  a[2] + k * b[2],
];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const axesOf = (f: Frame): [Vec3, Vec3, Vec3] => [f.x, cross(f.z, f.x), f.z];

/** `v` turned about the unit vector `k`. */
function turned(v: Vec3, k: Vec3, cos: number, sin: number): Vec3 {
  const c = cross(k, v);
  const d = dot(k, v) * (1 - cos);
  return [0, 1, 2].map((i) => v[i]! * cos + c[i]! * sin + k[i]! * d) as Vec3;
}

/**
 * The rigid motion that brings `a` onto the target with the least: it turns no further than the
 * joint asks, and goes straight there. Everything on `a`'s side moves with it.
 */
export function snap(holds: Holds, a: Frame, target: Frame): Frame {
  let { x, z } = a;
  if (holds.turn === 'all') ({ x, z } = target);
  else if (holds.turn === 'axis') {
    const axis = cross(a.z, target.z);
    const sin = length(axis);
    const cos = dot(a.z, target.z);
    if (sin > 1e-9) {
      x = turned(a.x, axis.map((n) => n / sin) as Vec3, cos, sin);
    } else if (cos < 0) {
      x = a.x; // straight over, about its own x axis
    }
    z = target.z;
    // Exactly square again, whatever rounding did.
    x = plus(x, z, -dot(x, z));
    const l = length(x);
    x = x.map((n) => n / l) as Vec3;
  }
  const off = minus(a.origin, target.origin);
  let { origin } = target;
  axesOf(target).forEach((u, i) => {
    if (!holds.along[i]) origin = plus(origin, u, dot(off, u));
  });
  return composeFrames({ origin, z, x }, invertFrame(a));
}

/** How far off a joint is: mm along what it holds, and the angle (rad) of what it turns. */
export function apart(holds: Holds, a: Frame, target: Frame): { distance: number; angle: number } {
  const off = minus(a.origin, target.origin);
  const distance = Math.hypot(...axesOf(target).map((u, i) => (holds.along[i] ? dot(off, u) : 0)));
  const between = (u: Vec3, v: Vec3): number => 2 * Math.asin(Math.min(1, length(minus(u, v)) / 2));
  const angle =
    holds.turn === 'free'
      ? 0
      : Math.max(between(a.z, target.z), holds.turn === 'all' ? between(a.x, target.x) : 0);
  return { distance, angle };
}
