// SPDX-License-Identifier: GPL-3.0-or-later
import type { Frame, Vec3 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  composeFrames,
  framePoint,
  IDENTITY_FRAME,
  invertFrame,
  isRigidFrame,
  tidyFrame,
} from '../src';
import { req } from './fixtures';

const close = (a: Vec3, b: Vec3) => {
  for (const i of [0, 1, 2] as const) expect(a[i]).toBeCloseTo(b[i], 9);
};
const closeFrame = (a: Frame, b: Frame) => {
  close(a.origin, b.origin);
  close(a.z, b.z);
  close(a.x, b.x);
};
/** Turned a quarter about x (so z points along −y), then moved. */
const turned: Frame = { origin: [10, 20, 30], z: [0, -1, 0], x: [1, 0, 0] };
const skew = req(tidyFrame({ origin: [1, 2, 3], z: [1, 2, 3], x: [3, -1, 0.5] }));

describe('frames', () => {
  it('places a point: x and z go where the frame says, y is z × x', () => {
    close(framePoint(turned, [1, 0, 0]), [11, 20, 30]);
    close(framePoint(turned, [0, 0, 1]), [10, 19, 30]);
    close(framePoint(turned, [0, 1, 0]), [10, 20, 31]);
  });

  it('composes so that inner points land where doing both steps puts them', () => {
    const p: Vec3 = [4, -5, 6];
    close(framePoint(composeFrames(turned, skew), p), framePoint(turned, framePoint(skew, p)));
    closeFrame(composeFrames(IDENTITY_FRAME, skew), skew);
    closeFrame(composeFrames(skew, IDENTITY_FRAME), skew);
  });

  it('inverts', () => {
    closeFrame(composeFrames(skew, invertFrame(skew)), IDENTITY_FRAME);
    closeFrame(composeFrames(invertFrame(turned), turned), IDENTITY_FRAME);
  });

  it('tidies to unit, square directions and refuses what is no placement', () => {
    expect(isRigidFrame(skew)).toBe(true);
    expect(tidyFrame({ origin: [-0, 0.1 + 0.2, 0], z: [0, 0, 5], x: [2, 0, 3] })).toEqual({
      origin: [0, 0.3, 0],
      z: [0, 0, 1],
      x: [1, 0, 0],
    });
    expect(tidyFrame({ origin: [0, 0, 0], z: [0, 0, 1], x: [0, 0, 1] })).toBeNull();
    expect(tidyFrame({ origin: [0, 0, 0], z: [0, 0, 0], x: [1, 0, 0] })).toBeNull();
    expect(tidyFrame({ origin: [Number.NaN, 0, 0], z: [0, 0, 1], x: [1, 0, 0] })).toBeNull();
  });

  it('tidying is stable, so saving a pose twice changes nothing', () => {
    expect(tidyFrame(skew)).toEqual(skew);
  });
});
