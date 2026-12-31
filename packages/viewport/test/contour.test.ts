import type { Vec3 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { cutMesh, enterCut, insideContour } from '../src/contour';

/** A box from 0 to `size`, twelve triangles, corners shared by position only. */
function box(size: Vec3, at: Vec3 = [0, 0, 0]) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let axis = 0; axis < 3; axis++)
    for (const side of [0, 1]) {
      const [u, v] = [(axis + 1) % 3, (axis + 2) % 3] as [number, number];
      const base = positions.length / 3;
      for (const [i, j] of [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ] as const) {
        const p: Vec3 = [...at];
        p[axis] = (p[axis] as number) + side * (size[axis] as number);
        p[u] = (p[u] as number) + i * (size[u] as number);
        p[v] = (p[v] as number) + j * (size[v] as number);
        positions.push(...p);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  return { positions, indices };
}
const x20 = { n: [1, 0, 0] as Vec3, offset: 20 };

describe('the outline of a cut', () => {
  it('is closed: every end meets exactly one other', () => {
    const m = box([40, 30, 20]);
    const slanted = { n: [0.8, 0, 0.6] as Vec3, offset: 17 };
    for (const eq of [x20, slanted]) {
      const { segments, triangles } = cutMesh(m.positions, m.indices, eq);
      expect(triangles.length).toBe(segments.length / 6);
      const ends = new Map<string, number>();
      for (let i = 0; i < segments.length; i += 3) {
        const key = Array.from(segments.subarray(i, i + 3)).join();
        ends.set(key, (ends.get(key) ?? 0) + 1);
        const p = segments.subarray(i, i + 3) as unknown as Vec3;
        expect(eq.n[0] * p[0] + eq.n[1] * p[1] + eq.n[2] * p[2]).toBeCloseTo(eq.offset, 4);
      }
      expect([...ends.values()].every((n) => n === 2)).toBe(true);
    }
  });

  it('says which triangle, and so which face, each line runs in', () => {
    const m = box([40, 30, 20]);
    const { triangles } = cutMesh(m.positions, m.indices, x20);
    // The two faces across x (triangles 0 to 3) are not cut; the other four are, each twice.
    expect([...triangles].sort((a, b) => a - b)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('is empty beside the shape, and has one line per triangle where the plane meets a corner', () => {
    const m = box([40, 30, 20]);
    expect(cutMesh(m.positions, m.indices, { n: [1, 0, 0], offset: 41 }).triangles).toHaveLength(0);
    const flush = cutMesh(m.positions, m.indices, { n: [1, 0, 0], offset: 40 });
    expect(insideContour(flush.segments, { n: [1, 0, 0], offset: 40 }, [40, 15, 10])).toBe(true);
  });

  it('knows the material from the hole in it', () => {
    const outer = box([40, 30, 20]);
    const hole = box([40, 10, 10], [0, 10, 5]);
    const at = (p: Vec3) =>
      [outer, hole].reduce(
        (odd, m) => odd !== insideContour(cutMesh(m.positions, m.indices, x20).segments, x20, p),
        false,
      );
    const both = new Float32Array([
      ...cutMesh(outer.positions, outer.indices, x20).segments,
      ...cutMesh(hole.positions, hole.indices, x20).segments,
    ]);
    for (const [p, inside] of [
      [[20, 3, 3], true],
      [[20, 15, 10], false],
      [[20, 25, 10], true],
      [[20, 35, 10], false],
    ] as [Vec3, boolean][]) {
      expect(insideContour(both, x20, p)).toBe(inside);
      expect(at(p)).toBe(inside);
    }
  });

  it('is entered only from the side that was cut away', () => {
    expect(enterCut(x20, [50, 1, 2], [-1, 0, 0])).toEqual({ t: 30, at: [20, 1, 2] });
    expect(enterCut(x20, [0, 1, 2], [1, 0, 0])).toBeNull();
    expect(enterCut(x20, [50, 1, 2], [1, 0, 0])).toBeNull();
    expect(enterCut(x20, [50, 1, 2], [0, 1, 0])).toBeNull();
  });
});
