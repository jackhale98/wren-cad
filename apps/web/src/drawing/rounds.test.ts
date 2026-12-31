import type { MeshBuffers } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { cylinderRadius, cylinderTest } from './rounds';

/** A strip of a surface of revolution about z: `r(z)` and the slope of its normal. */
function mesh(name: string, r: (z: number) => number, nz: number, turn = 2 * Math.PI): MeshBuffers {
  const n = 24;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const c = Math.sqrt(1 - nz * nz);
  for (let i = 0; i <= n; i++) {
    const a = (turn * i) / n;
    for (const z of [0, 10]) {
      positions.push(r(z) * Math.cos(a), r(z) * Math.sin(a), z);
      normals.push(c * Math.cos(a), c * Math.sin(a), nz);
    }
    if (i < n) indices.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    faceRanges: new Uint32Array([0, indices.length / 3]),
    faceNames: [name],
  } as unknown as MeshBuffers;
}

describe('cylinders read from the mesh', () => {
  it('has a radius for a bore and for a quarter of one, none for a cone or a flat', () => {
    expect(
      cylinderRadius(
        mesh('b', () => 20, 0),
        0,
      ),
    ).toBeCloseTo(20, 3);
    expect(
      cylinderRadius(
        mesh('q', () => 6, 0, Math.PI / 2),
        0,
      ),
    ).toBeCloseTo(6, 3);
    expect(
      cylinderRadius(
        mesh('c', (z) => 20 - z, Math.SQRT1_2),
        0,
      ),
    ).toBeNull();
    expect(
      cylinderRadius(
        mesh('f', () => 20, 1),
        0,
      ),
    ).toBeNull();
  });
  it('answers by face name', () => {
    const is = cylinderTest([mesh('bore', () => 20, 0), mesh('cone', (z) => 20 - z, Math.SQRT1_2)]);
    expect([is('bore'), is('cone'), is('gone')]).toEqual([true, false, false]);
  });
});
