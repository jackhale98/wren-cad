import type { SketchEntity, SketchFeature, Vec2 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { onlyRegion, revolveAxis } from './revolve-axis';

/** A closed profile through `pts` (lines `l0`, `l1`, …) and centre lines, on an origin plane. */
function sketch(on: string, pts: readonly Vec2[], centre: readonly [Vec2, Vec2][] = []) {
  const entities: SketchEntity[] = [];
  const point = (id: string, [x, y]: Vec2, construction = false) =>
    entities.push({ id, kind: 'point', construction, x, y });
  pts.forEach((p, i) => {
    point(`p${i}`, p);
  });
  pts.forEach((_, i) => {
    const end = `p${(i + 1) % pts.length}`;
    entities.push({ id: `l${i}`, kind: 'line', construction: false, start: `p${i}`, end });
  });
  centre.forEach(([a, b], i) => {
    point(`a${i}`, a, true);
    point(`b${i}`, b, true);
    entities.push({ id: `c${i}`, kind: 'line', construction: true, start: `a${i}`, end: `b${i}` });
  });
  const f: SketchFeature = {
    id: 'S',
    type: 'sketch',
    name: 'Sketch 1',
    suppressed: false,
    on: { name: on, kind: 'face' },
    entities,
    constraints: [],
  };
  return revolveAxis(f, [`SS:region(${pts.map((_, i) => `l${i}`).join(',')})`]);
}

const shaft: Vec2[] = [
  [0, 0],
  [108, 0],
  [108, 15],
  [60, 15],
  [60, 20],
  [0, 20],
];

describe('the axis a new revolve starts with (review finding 44)', () => {
  it('a shaft drawn along X turns around X, whichever plane it is on', () => {
    expect(sketch('origin:XZ', shaft)).toEqual({ origin: { name: 'origin:X', kind: 'edge' } });
    expect(sketch('origin:XY', shaft)).toEqual({ origin: { name: 'origin:X', kind: 'edge' } });
    expect(sketch('origin:YZ', shaft)).toEqual({ origin: { name: 'origin:Y', kind: 'edge' } });
  });

  it('a centre line in the sketch comes first, unless the profile crosses it', () => {
    const line: [Vec2, Vec2] = [
      [-10, 30],
      [120, 30],
    ];
    expect(sketch('origin:XZ', shaft, [line])).toEqual({ line: 'c0' });
    const through: [Vec2, Vec2] = [
      [-10, 10],
      [120, 10],
    ];
    expect(sketch('origin:XZ', shaft, [through])).toEqual({
      origin: { name: 'origin:X', kind: 'edge' },
    });
    expect(sketch('origin:XZ', shaft, [through, line])).toEqual({ line: 'c1' });
  });

  it('asks where the drawing does not say', () => {
    const ring: Vec2[] = [
      [20, 5],
      [30, 5],
      [30, 15],
      [20, 15],
    ];
    expect(sketch('origin:XZ', ring)).toBeNull();
    const square: Vec2[] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    expect(sketch('origin:XZ', square)).toBeNull();
    expect(sketch('F1:end', shaft)).toBeNull();
    const two: [Vec2, Vec2][] = [
      [
        [0, 30],
        [9, 30],
      ],
      [
        [0, 40],
        [9, 40],
      ],
    ];
    expect(sketch('origin:XZ', ring, two)).toBeNull();
  });

  it('takes a region only when it is the only free one', () => {
    const s = (featureId: string, n: number) => ({
      featureId,
      regions: Array.from({ length: n }, (_, i) => ({ name: `S${featureId}:r${i}` })),
    });
    const all = (...x: ReturnType<typeof s>[]) => x as never;
    expect(onlyRegion(all(s('a', 1), s('b', 1)), (id) => id === 'a')).toEqual({
      sketch: 'b',
      index: 0,
      name: 'Sb:r0',
    });
    expect(onlyRegion(all(s('a', 1), s('b', 1)), () => false)).toBeNull();
    expect(onlyRegion(all(s('b', 2)), () => false)).toBeNull();
    expect(onlyRegion(all(), () => false)).toBeNull();
  });
});
