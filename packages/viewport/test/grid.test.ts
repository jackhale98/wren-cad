import { describe, expect, it } from 'vitest';
import { gridOffset, gridPlaneFor } from '../src/ground';
import type { Bounds } from '../src/views';

const box: Bounds = { min: [-10, -20, -30], max: [40, 50, 60] };

describe('the grid follows the view (review finding 72)', () => {
  it('lies on the ground from above, below and at an angle', () => {
    expect(gridPlaneFor([0, 0, 1]).axis).toBe('z');
    expect(gridPlaneFor([0, 0, -1]).axis).toBe('z');
    expect(gridPlaneFor([0.57, -0.57, 0.57]).axis).toBe('z');
    // Level but turned off the axis: no plane to stand on.
    expect(gridPlaneFor([0.7071, -0.7071, 0]).axis).toBe('z');
  });

  it('stands up in a front, back, left or right view, also with the nudge of lookAtPlane', () => {
    expect(gridPlaneFor([0, -1, 0]).axis).toBe('y');
    expect(gridPlaneFor([0, 1, 0]).axis).toBe('y');
    expect(gridPlaneFor([1, 0, 0]).axis).toBe('x');
    expect(gridPlaneFor([-1, 0, 0]).axis).toBe('x');
    expect(gridPlaneFor([0, -0.9999995, 0.001]).axis).toBe('y');
  });

  it('stands behind the model, whichever side is looked at', () => {
    const at = (back: [number, number, number]) => gridOffset(gridPlaneFor(back), box, back, 1);
    expect(at([0, 0, 1])).toBe(-31);
    expect(at([0, 0, -1])).toBe(-31); // the floor stays the floor
    expect(at([0, -1, 0])).toBe(51);
    expect(at([0, 1, 0])).toBe(-21);
    expect(at([1, 0, 0])).toBe(-11);
    expect(at([-1, 0, 0])).toBe(41);
  });
});
