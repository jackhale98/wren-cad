// SPDX-License-Identifier: GPL-3.0-or-later
import type { ConnectorGeometry, RefPoint, Vec3 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { connectorFrame, frameAlong, isRigidFrame } from '../src/index';

const axis: ConnectorGeometry = {
  kind: 'axis',
  origin: [10, 5, 0],
  direction: [0, 0, 1],
  extent: [-4, 10],
  radius: 3,
};
const line: ConnectorGeometry = { kind: 'line', a: [0, 0, 0], b: [0, 8, 0] };
const plane: ConnectorGeometry = { kind: 'plane', origin: [1, 2, 3], normal: [1, 0, 0] };
const circle: ConnectorGeometry = {
  kind: 'circle',
  center: [1, 1, 1],
  normal: [0, -1, 0],
  radius: 2,
};
const origin = (g: ConnectorGeometry, at?: RefPoint) => connectorFrame(g, at)?.origin;

describe('connectorFrame', () => {
  it('without a point: the documented one for each kind of geometry', () => {
    expect(connectorFrame(plane)).toEqual({ origin: [1, 2, 3], z: [1, 0, 0], x: [0, 1, 0] });
    expect(connectorFrame(axis)).toEqual({ origin: [10, 5, 3], z: [0, 0, 1], x: [1, 0, 0] });
    expect(connectorFrame(circle)).toEqual({ origin: [1, 1, 1], z: [0, -1, 0], x: [1, 0, 0] });
    expect(connectorFrame(line)).toMatchObject({ origin: [0, 4, 0], z: [0, 1, 0] });
    expect(origin({ kind: 'sphere', center: [7, 0, 0], radius: 1 })).toEqual([7, 0, 0]);
    expect(origin({ kind: 'point', at: [7, 8, 9] })).toEqual([7, 8, 9]);
  });

  it('takes the ends of axes and edges', () => {
    expect(origin(axis, 'start')).toEqual([10, 5, -4]);
    expect(origin(axis, 'end')).toEqual([10, 5, 10]);
    expect(origin(line, 'start')).toEqual([0, 0, 0]);
    expect(origin(line, 'end')).toEqual([0, 8, 0]);
    expect(origin(line, 'mid')).toEqual([0, 4, 0]);
  });

  it('is null for a point the geometry does not have, never another point', () => {
    for (const at of ['start', 'end', 'mid', 'min', 'max'] as const) {
      expect(connectorFrame(plane, at)).toBeNull();
      expect(connectorFrame(circle, at)).toBeNull();
    }
    expect(connectorFrame(axis, 'max')).toBeNull();
    expect(connectorFrame({ kind: 'point', at: [0, 0, 0] }, 'center')).toBeNull();
    expect(connectorFrame({ kind: 'line', a: [1, 1, 1], b: [1, 1, 1] })).toBeNull();
  });

  it('is a right-angled frame in every direction, and x depends on z alone', () => {
    const steps = [-1, -0.3, 0, 0.004, 0.7, 1];
    for (const a of steps)
      for (const b of steps)
        for (const c of steps) {
          const z: Vec3 = [a, b, c];
          const f = frameAlong([0, 0, 0], z);
          if (Math.hypot(...z) === 0) expect(f).toBeNull();
          else expect(f && isRigidFrame(f), String(z)).toBe(true);
          expect(frameAlong([5, 6, 7], z.map((n) => n * 3) as Vec3)?.x).toEqual(
            f?.x.map((n) => expect.closeTo(n, 12)),
          );
        }
  });
});
