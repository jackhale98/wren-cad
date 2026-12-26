// SPDX-License-Identifier: GPL-3.0-or-later
/** Assemblies of cubes, with the geometry their mates name given by hand: no kernel. */

import type {
  Assembly,
  ConnectorGeometry,
  Frame,
  Id,
  Mate,
  MateType,
  Vec3,
  WrenDoc,
} from '@wren-cad/contracts';
import { expect } from 'vitest';
import { type GeometryOf, newDoc, newPart } from '../src';
import { ref } from './fixtures';

/** A 10 mm cube with a corner at the origin; `top` is the face at z = 10. */
export const CUBE: Record<string, ConnectorGeometry> = {
  top: { kind: 'plane', origin: [5, 5, 10], normal: [0, 0, 1] },
  bottom: { kind: 'plane', origin: [5, 5, 0], normal: [0, 0, -1] },
  right: { kind: 'plane', origin: [10, 5, 5], normal: [1, 0, 0] },
  left: { kind: 'plane', origin: [0, 5, 5], normal: [-1, 0, 0] },
  rim: { kind: 'circle', center: [5, 5, 10], normal: [0, 0, 1], radius: 2 },
  /** Holes along z, x and y, through the middle. */
  bore: { kind: 'axis', origin: [5, 5, 0], direction: [0, 0, 1], radius: 2, extent: [0, 10] },
  across: { kind: 'axis', origin: [0, 5, 5], direction: [1, 0, 0], radius: 2, extent: [0, 10] },
  /** The vertical edges at the corners (0, 0) and (10, 0). */
  hinge: { kind: 'line', a: [0, 0, 0], b: [0, 0, 10] },
  hinge2: { kind: 'line', a: [10, 0, 0], b: [10, 0, 10] },
  corner: { kind: 'point', at: [0, 0, 0] },
};
export const cubes: GeometryOf = () => (r) => CUBE[r.name] ?? null;

export const at = (origin: Vec3, z: Vec3 = [0, 0, 1], x: Vec3 = [1, 0, 0]): Frame => ({
  origin,
  z,
  x,
});
export const on = (name: string, ...path: Id[]): Mate['a'] => ({
  ref: { ...ref(name), ...(path.length ? { path } : {}) },
});
export const fasten = (id: Id, a: Mate['a'], b: Mate['b'], more: Partial<Mate> = {}): Mate => ({
  id,
  name: id,
  type: 'fasten',
  a,
  b,
  flip: true,
  ...more,
});

export type Put = [id: Id, placement: Frame, more?: Partial<Assembly['instances'][number]>];

/** An assembly ‘A’ of cubes. */
export function assembly(instances: Put[], mates: Mate[] = []): WrenDoc {
  const doc = newDoc({ name: 'Doc', now: '2026-01-02T03:04:05.000Z', app: 'wren/test' });
  const part = { ...newPart('Cube'), id: 'cube' };
  return {
    ...doc,
    parts: [part],
    assemblies: [
      {
        id: 'A',
        name: 'A',
        instances: instances.map(([id, placement, more]) => ({
          id,
          name: id,
          of: { kind: 'part', partId: 'cube' },
          placement,
          ...more,
        })),
        mates,
      },
    ],
  };
}

/** Any other type of mate. */
export const mate = (
  id: Id,
  type: MateType,
  a: Mate['a'],
  b: Mate['b'],
  more: Partial<Mate> = {},
): Mate => ({ id, name: id, type, a, b, ...more });

export function expectFrame(f: Frame | undefined, want: Frame) {
  for (const k of ['origin', 'z', 'x'] as const) {
    want[k].forEach((v, i) => {
      expect(f?.[k][i], `${k}[${i}]`).toBeCloseTo(v, 6);
    });
  }
}
