import type { ProjectedCurve, Vec2 } from '@wren-cad/contracts';
import { stylePreset } from '@wren-cad/drawing';
import { describe, expect, it } from 'vitest';
import { cornerActions, cornersOf } from './ops-overall';
import type { PartBuilt } from './pipeline';
import type { EdgePick } from './state';

/** Review finding 56: the size over rounded corners is offered beside the edge's own length. */

const line = (name: string, a: Vec2, b: Vec2): ProjectedCurve => ({
  role: 'visible',
  edge: 'sharp',
  name,
  curve: { kind: 'line', a, b },
});
const arc = (name: string, center: Vec2, start: number): ProjectedCurve => ({
  role: 'visible',
  edge: 'sharp',
  name,
  curve: { kind: 'arc', center, radius: 6, start, end: start + Math.PI / 2 },
});
const built = (curves: ProjectedCurve[]) =>
  ({
    projections: new Map([['V', { key: '', curves, bounds: { min: [0, 0], max: [1, 1] }, ms: 0 }]]),
    drawing: { style: { numbers: stylePreset('iso').numbers } },
  }) as unknown as PartBuilt;
const pick = (a: Vec2, b: Vec2): EdgePick => ({
  viewId: 'V',
  name: 'e',
  shape: 'line',
  at: [0, 0],
  geom: { a, b },
});

// A 60 × 40 plate with R6 corners along its bottom, the bottom in two pieces.
const plate = [
  line('e', [6, 0], [30, 0]),
  line('f', [30, 0], [54, 0]),
  arc('left', [6, 6], Math.PI),
  arc('right', [54, 6], -Math.PI / 2),
  line('up', [60, 6], [60, 40]),
];

describe('an edge between two rounded corners', () => {
  it('knows both corners, across the pieces of one side and whichever way it runs', () => {
    expect(cornersOf(built(plate), pick([6, 0], [30, 0]))).toMatchObject({
      arcs: ['left', 'right'],
      axis: 'x',
      length: 24,
      overall: 60,
    });
    expect(cornersOf(built(plate), pick([30, 0], [6, 0]))?.arcs).toEqual(['left', 'right']);
  });
  it('offers both by name', () => {
    expect(cornerActions(built(plate), pick([6, 0], [30, 0]))).toEqual([
      { id: 'overall', label: 'Overall 60' },
      { id: 'length', label: 'Edge only 24' },
    ]);
  });
  it('offers nothing for a side with a sharp corner', () => {
    expect(cornerActions(built(plate), pick([60, 6], [60, 40]))).toEqual([]);
  });
});
