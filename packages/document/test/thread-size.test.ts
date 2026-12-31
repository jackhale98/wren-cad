import { describe, expect, it } from 'vitest';
import { cylinderOf, holeRow, threadFits, threadFor } from '../src';

/** A strip mesh of a surface of revolution; `slope` is dr/dz, `out` the side the normals point to. */
function strip(r: number, out: 1 | -1, slope = 0, from = 0, to = 2 * Math.PI) {
  const n = 16;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const len = Math.hypot(1, slope);
  for (let i = 0; i <= n; i++) {
    const a = from + ((to - from) * i) / n;
    for (const z of [0, 7]) {
      const rr = r + slope * z;
      positions.push(3 + rr * Math.cos(a), -2 + rr * Math.sin(a), z);
      normals.push((out * Math.cos(a)) / len, (out * Math.sin(a)) / len, (-out * slope) / len);
    }
    if (i < n) {
      const k = 2 * i;
      indices.push(k, k + 2, k + 3, k, k + 3, k + 1);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    faceRanges: new Uint32Array([0, indices.length / 3]),
  };
}

describe('cylinderOf', () => {
  it('reads the diameter and the side of the material from the mesh', () => {
    expect(cylinderOf(strip(2.5, 1), 0)).toEqual({
      diameter: 5,
      external: true,
      whole: true,
    });
    expect(cylinderOf(strip(2.5, -1), 0)).toEqual({
      diameter: 5,
      external: false,
      whole: true,
    });
    // A quarter of one is still the same cylinder.
    expect(cylinderOf(strip(8, 1, 0, 0.3, 1.8), 0)?.diameter).toBeCloseTo(16, 3);
  });

  it('tells a bore from a rounded corner and a slot end', () => {
    const whole = (from: number, to: number) => cylinderOf(strip(8, -1, 0, from, to), 0)?.whole;
    expect(whole(0, Math.PI / 2)).toBe(false);
    expect(whole(1, 1 + Math.PI)).toBe(false);
    expect(whole(0, 2 * Math.PI)).toBe(true);
    expect(whole(0.4, 0.4 + 1.5 * Math.PI)).toBe(true); // a bore cut open by a slot
  });

  it('is null for a plane, a cone and a face that is not there', () => {
    expect(cylinderOf(strip(5, 1, 0.5), 0)).toBeNull();
    const flat = strip(5, 1);
    for (let i = 0; i < flat.normals.length; i += 3) flat.normals.set([0, 0, 1], i);
    expect(cylinderOf(flat, 0)).toBeNull();
    expect(cylinderOf(strip(5, 1), 3)).toBeNull();
  });
});

describe('threadFor', () => {
  const size = (d: number, external: boolean, standard: 'ISO' | 'ANSI' = 'ISO') =>
    threadFor(standard, { diameter: d, external, whole: true })?.size;
  it('takes the major diameter on a shaft and the tap drill in a bore', () => {
    expect(size(5, true)).toBe('M5');
    expect(size(5, false)).toBe('M6');
    expect(size(6.8, false)).toBe('M8');
    expect(size(6.35, true, 'ANSI')).toBe('1/4');
    expect(size(5.1, false, 'ANSI')).toBe('1/4');
  });
  it('offers nothing where no size comes close', () => {
    expect(size(200, true)).toBeUndefined();
    expect(size(0.1, false)).toBeUndefined();
  });
  it('a Ø5 shaft is no M6', () => {
    const m6 = holeRow('ISO', 'M6');
    if (!m6) throw new Error('no M6');
    expect(threadFits(m6, { diameter: 5, external: true, whole: true })).toBe(false);
    expect(threadFits(m6, { diameter: 5, external: false, whole: true })).toBe(true);
  });
});
