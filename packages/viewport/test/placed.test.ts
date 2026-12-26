import type { Frame, Vec3 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  boundsNearRect,
  frameMatrix,
  hitOn,
  isWithin,
  type Placed,
  pathKey,
  rayHitsBounds,
  transformBounds,
  transformDirection,
  transformPoint,
  writeSegments,
} from '../src/placed';

/** 10 along x, turned so the part's z points along the assembly's x and its x along y. */
const TURNED: Frame = { origin: [10, 0, 0], z: [1, 0, 0], x: [0, 1, 0] };

const near = (a: readonly number[], b: readonly number[]) =>
  a.forEach((n, i) => {
    expect(n).toBeCloseTo(b[i] as number, 9);
  });

describe('placements', () => {
  it('a frame maps the part axes to x, z × x and z', () => {
    const m = frameMatrix(TURNED);
    near(transformPoint(m, [0, 0, 0]), [10, 0, 0]);
    near(transformPoint(m, [1, 0, 0]), [10, 1, 0]);
    near(transformPoint(m, [0, 1, 0]), [10, 0, 1]); // y = z × x
    near(transformPoint(m, [0, 0, 1]), [11, 0, 0]);
    near(transformDirection(m, [0, 0, 1]), [1, 0, 0]); // no translation
    expect(m.determinant()).toBeCloseTo(1, 12);
    near(transformPoint(m.clone().invert(), [11, 1, 0]), [1, 0, 1]);
  });

  it('no matrix means the same coordinates', () => {
    const p: Vec3 = [1, 2, 3];
    expect(transformPoint(null, p)).toEqual(p);
    expect(transformDirection(null, p)).toEqual(p);
  });

  it('a moved box still holds every corner, exactly for a quarter turn', () => {
    const b = { min: [0, 0, 0] as Vec3, max: [2, 4, 6] as Vec3 };
    const q = transformBounds(frameMatrix(TURNED), b);
    near(q.min, [10, 0, 0]);
    near(q.max, [16, 2, 4]);
    const s = Math.SQRT1_2;
    const m = frameMatrix({ origin: [1, 2, 3], z: [0, 0, 1], x: [s, s, 0] });
    const t = transformBounds(m, b);
    for (let i = 0; i < 8; i++) {
      const c = transformPoint(m, [i & 1 ? 2 : 0, i & 2 ? 4 : 0, i & 4 ? 6 : 0]);
      c.forEach((n, k) => {
        expect(n).toBeGreaterThanOrEqual((t.min[k] as number) - 1e-9);
        expect(n).toBeLessThanOrEqual((t.max[k] as number) + 1e-9);
      });
    }
  });

  it('moves line segments into their part of a shared buffer', () => {
    const out = new Float32Array(12).fill(-1);
    writeSegments(frameMatrix(TURNED), new Float32Array([0, 0, 0, 1, 2, 3]), out, 6);
    expect([...out]).toEqual([-1, -1, -1, -1, -1, -1, 10, 0, 0, 13, 1, 2]);
  });
});

describe('what a ray or the pointer can meet', () => {
  const box = { min: [0, 0, 0] as Vec3, max: [10, 10, 10] as Vec3 };

  it('ray against box, with a range', () => {
    expect(rayHitsBounds([5, 5, 50], [0, 0, -1], box)).toBe(true);
    expect(rayHitsBounds([5, 5, 50], [0, 0, 1], box)).toBe(false); // behind
    expect(rayHitsBounds([15, 5, 50], [0, 0, -1], box)).toBe(false); // beside
    expect(rayHitsBounds([5, 5, 5], [0, 0, 1], box)).toBe(true); // from inside
    expect(rayHitsBounds([5, 5, 50], [0, 0, -1], box, 0, 39)).toBe(false); // stops before it
    expect(rayHitsBounds([5, 5, 50], [0, 0, -1], box, 51)).toBe(false); // starts after it
    const d = 1 / Math.sqrt(3);
    expect(rayHitsBounds([-5, -5, -5], [d, d, d], box)).toBe(true);
    // A flat part has a box without thickness.
    expect(rayHitsBounds([5, 5, 9], [0, 0, -1], { min: [0, 0, 0], max: [9, 9, 0] })).toBe(true);
  });

  it('a box is skipped only when all of it is away from the rectangle', () => {
    const flat = (x: number, y: number, _z: number, out: { x: number; y: number }) => {
      out.x = x;
      out.y = y;
      return true;
    };
    const at = (x: number, y: number) => ({ x0: x, y0: y, x1: x, y1: y });
    expect(boundsNearRect(flat, box, at(5, 5), 0)).toBe(true);
    expect(boundsNearRect(flat, box, at(13, 5), 2)).toBe(false);
    expect(boundsNearRect(flat, box, at(13, 5), 3)).toBe(true);
    expect(boundsNearRect(flat, box, { x0: -5, y0: -5, x1: 50, y1: 50 }, 0)).toBe(true);
    // Partly behind the camera: its outline is unknown, so it is kept.
    const behind = (x: number, y: number, z: number, out: { x: number; y: number }) =>
      z < 5 && flat(x, y, z, out);
    expect(boundsNearRect(behind, box, at(500, 500), 0)).toBe(true);
  });
});

describe('hits and paths', () => {
  const placed = (path: string[] | null): Placed => ({
    bodyId: 'B1',
    path,
    shape: {} as Placed['shape'],
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    toWorld: path ? frameMatrix(TURNED) : null,
    toLocal: path ? frameMatrix(TURNED).invert() : null,
  });

  it('a hit on an instance is in the scene and says which one', () => {
    const path = ['I1', 'I7'];
    const h = hitOn(placed(path), 'face', 3, [0, 0, 1], 0, [0, 0, 1]);
    expect(h).toMatchObject({ bodyId: 'B1', path: ['I1', 'I7'], kind: 'face', index: 3 });
    near(h.point, [11, 0, 0]);
    near(h.normal as Vec3, [1, 0, 0]);
    expect(h.path).not.toBe(path); // the caller may keep it
  });

  it('a hit on a body has no path', () => {
    const h = hitOn(placed(null), 'edge', 2, [1, 2, 3], 4);
    expect(h).toEqual({ bodyId: 'B1', kind: 'edge', index: 2, point: [1, 2, 3], distancePx: 4 });
  });

  it('path keys do not run together, and a path covers what is below it', () => {
    expect(pathKey(['a', 'b'])).not.toBe(pathKey(['a,b']));
    expect(pathKey(['a","b'])).not.toBe(pathKey(['a', 'b']));
    expect(pathKey(null)).toBe('');
    expect(isWithin(['a', 'b'], ['a'])).toBe(true);
    expect(isWithin(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(isWithin(['a', 'b'], ['b'])).toBe(false);
    expect(isWithin(['a'], ['a', 'b'])).toBe(false);
    expect(isWithin(['a'], [])).toBe(false);
  });
});
