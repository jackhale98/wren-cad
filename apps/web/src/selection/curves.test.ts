import type { MeshBuffers, PickHit, RegenResult, Vec3 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  type CurveShape,
  curveShape,
  describeCurve,
  describePoint,
  sameAxis,
  sameForField,
} from './curves';

const arc = (centre: Vec3, r: number, z = 0, turn = 1, n = 24): Vec3[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * turn * 2 * Math.PI;
    return [
      Math.fround(centre[0] + r * Math.cos(t)),
      Math.fround(centre[1] + r * Math.sin(t)),
      Math.fround(centre[2] + z),
    ];
  });

describe('what a drawn curve is', () => {
  it('a line, a circle and an arc, by their points', () => {
    const line = curveShape([
      [10, 0, 0],
      [25, 0, 0],
      [50, 0, 0],
    ]);
    expect(line).toEqual({ kind: 'line', at: [10, 0, 0], dir: [1, 0, 0], length: 40 });
    const circle = curveShape(arc([20, 30, 6], 4.5));
    expect(circle?.kind).toBe('circle');
    circle?.at.forEach((v, i) => {
      expect(v).toBeCloseTo([20, 30, 6][i] as number, 4);
    });
    expect(circle?.kind === 'circle' && circle.radius).toBeCloseTo(4.5, 4);
    expect(Math.abs(circle?.dir[2] ?? 0)).toBeCloseTo(1, 6);
    const quarter = curveShape(arc([0, 0, 0], 100, 0, 0.25, 6));
    expect(quarter?.kind).toBe('arc');
    expect(quarter?.kind === 'arc' && quarter.radius).toBeCloseTo(100, 2);
  });

  it('nothing for any other curve', () => {
    const ellipse = arc([0, 0, 0], 10).map(([x, y, z]): Vec3 => [x, y / 2, z]);
    expect(curveShape(ellipse)).toBeNull();
    expect(curveShape([[0, 0, 0]])).toBeNull();
  });

  it('says its size and where it is', () => {
    const shape = curveShape(arc([20, 0, 6], 10));
    expect(shape && describeCurve(shape)).toBe('Ø 20 mm, at 20, 0, 6 mm');
    const line = curveShape([
      [0, 0, 5],
      [40, 0, 5],
    ]);
    expect(line && describeCurve(line)).toBe('40 mm long, at 20, 0, 5 mm');
    expect(describePoint([1.23456, -2, 0])).toBe('at 1.23, −2, 0 mm');
  });
});

describe('whether the "Which one?" chooser has anything to ask', () => {
  const edges = (curves: readonly Vec3[][]): MeshBuffers => {
    const ranges: number[] = [];
    let first = 0;
    for (const c of curves) {
      ranges.push(first, c.length);
      first += c.length;
    }
    return {
      edgePositions: new Float32Array(curves.flat(2)),
      edgeRanges: new Uint32Array(ranges),
    } as unknown as MeshBuffers;
  };
  const result = {
    bodies: [
      { id: 'B', mesh: edges([arc([5, 5, 0], 4), arc([5, 5, 0], 4, 8), arc([6, 5, 0], 4)]) },
    ],
    sketches: [
      {
        featureId: 'S',
        curves: [{ entity: 'c', points: new Float32Array(arc([5, 5, 8], 4).flat()) }],
      },
    ],
  } as unknown as RegenResult;
  const edge = (index: number): PickHit => ({
    bodyId: 'B',
    kind: 'edge',
    index,
    point: [9, 5, 0],
    distancePx: 0.8,
  });
  const curve: PickHit = { ...edge(0), bodyId: 'S', kind: 'sketchCurve', entity: 'c' };

  it('two circles about one axis are the same axis, a body edge and the sketch it came from too', () => {
    expect(sameForField('/axis', [edge(0), edge(1)], result)).toBe(true);
    expect(sameForField('/definition/axis', [edge(1), curve], result)).toBe(true);
  });

  it('two axes beside each other are a real choice; for a direction they are not', () => {
    expect(sameForField('/axis', [edge(0), edge(2)], result)).toBe(false);
    expect(sameForField('/direction', [edge(0), edge(2)], result)).toBe(true);
    const x: CurveShape = { kind: 'line', at: [0, 0, 0], dir: [1, 0, 0], length: 1 };
    expect(sameAxis(x, { ...x, at: [7, 0, 0], dir: [-1, 0, 0] })).toBe(true);
    expect(sameAxis(x, { ...x, dir: [0, 1, 0] }, true)).toBe(false);
  });

  it('other fields, a plain selection and curves it cannot read are always asked', () => {
    expect(sameForField('/edges', [edge(0), edge(1)], result)).toBe(false);
    expect(sameForField(undefined, [edge(0), edge(1)], result)).toBe(false);
    expect(sameForField('/axis', [edge(0), edge(9)], result)).toBe(false);
  });
});
