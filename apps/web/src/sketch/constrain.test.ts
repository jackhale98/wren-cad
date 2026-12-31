import type { SketchConstraint, SketchEntity } from '@wren-cad/contracts';
import { sketchRelations } from '@wren-cad/ui';
import { describe, expect, it } from 'vitest';
import { fitRelation, readyRelations } from './constrain';
import type { SketchData } from './draw';
import { SKETCH_ORIGIN as O, SKETCH_X_AXIS as X, SKETCH_Y_AXIS as Y } from './references';

const base = { construction: false };
const pt = (id: string, x: number, y: number): SketchEntity => ({
  ...base,
  id,
  kind: 'point',
  x,
  y,
});
const ln = (id: string, start: string, end: string): SketchEntity => ({
  ...base,
  id,
  kind: 'line',
  start,
  end,
});
const sketch = (constraints: SketchConstraint[] = []): SketchData => ({
  entities: [
    pt('p1', 0, 5),
    pt('p2', 20, 5),
    pt('p3', 20, 15),
    pt('p4', 40, 15),
    pt('p5', 60, 16),
    ln('l1', 'p1', 'p2'),
    ln('l2', 'p2', 'p3'),
    ln('l3', 'p4', 'p5'),
    { ...base, id: 'c1', kind: 'circle', center: 'p3', radius: 3 },
    { ...base, id: 'c2', kind: 'circle', center: 'p4', radius: 4 },
    {
      ...base,
      id: 'e1',
      kind: 'ellipse',
      center: 'p5',
      majorRadius: 4,
      minorRadius: 2,
      rotation: 0,
    },
    { ...base, id: 's1', kind: 'bspline', degree: 2, poles: ['p2', 'p3', 'p4'] } as SketchEntity,
  ],
  constraints,
});
const s = sketch();
const fit = (kind: Parameters<typeof fitRelation>[0], ids: string[], on = s) => {
  const f = fitRelation(kind, on, ids);
  return f.state === 'ready' ? f.constraints : f.state;
};

describe('what a selection makes', () => {
  it('nothing is ready without a selection, and everything can be started', () => {
    expect(readyRelations(s, [])).toEqual([]);
    for (const [kind] of sketchRelations) expect(fit(kind, [])).toBe('partial');
  });

  it('coincident takes a curve as well: the point is held on it', () => {
    expect(fit('coincident', ['p1', 'p3'])).toEqual([{ kind: 'coincident', a: 'p1', b: 'p3' }]);
    expect(fit('coincident', ['l1', 'p4'])).toEqual([{ kind: 'pointOn', point: 'p4', on: 'l1' }]);
    expect(fit('coincident', ['s1', 'p5'])).toEqual([{ kind: 'pointOn', point: 'p5', on: 's1' }]);
    expect(fit('coincident', ['l1'])).toBe('partial');
    expect(fit('coincident', ['l1', 'l2'])).toBe('none');
  });

  it('horizontal takes a line, several lines, or two points', () => {
    expect(fit('horizontal', ['l1'])).toEqual([{ kind: 'horizontal', line: 'l1' }]);
    expect(fit('horizontal', ['l1', 'l3'])).toEqual([
      { kind: 'horizontal', line: 'l1' },
      { kind: 'horizontal', line: 'l3' },
    ]);
    expect(fit('horizontal', ['p1', 'p4'])).toEqual([
      { kind: 'horizontalPoints', a: 'p1', b: 'p4' },
    ]);
    expect(fit('vertical', ['p1'])).toBe('partial');
    expect(fit('horizontal', ['c1'])).toBe('none');
  });

  it('several are made equal or parallel to the first', () => {
    expect(fit('equal', ['c2', 'c1'])).toEqual([{ kind: 'equal', a: 'c2', b: 'c1' }]);
    expect(fit('equal', ['l1', 'l2', 'l3'])).toEqual([
      { kind: 'equal', a: 'l1', b: 'l2' },
      { kind: 'equal', a: 'l1', b: 'l3' },
    ]);
    expect(fit('equal', ['l1', 'c1'])).toBe('none');
    expect(fit('equal', ['e1'])).toBe('partial');
    expect(fit('parallel', ['l1', 'l2', 'l3'])).toHaveLength(2);
    expect(fit('parallel', ['l1', 'l2', 'p5'])).toBe('none');
  });

  it('tangent needs something bent; curvature an end in common', () => {
    expect(fit('tangent', ['l1', 'c1'])).toEqual([{ kind: 'tangent', a: 'c1', b: 'l1' }]);
    expect(fit('tangent', ['c1', 'e1'])).toEqual([{ kind: 'tangent', a: 'c1', b: 'e1' }]);
    expect(fit('tangent', ['l1', 'l2'])).toBe('none');
    expect(fit('curvature', ['l1', 's1'])).toEqual([{ kind: 'curvature', a: 's1', b: 'l1' }]);
    expect(fit('curvature', ['s1', 'c1'])).toBe('none');
  });

  it('midpoint, concentric and symmetric in any order', () => {
    expect(fit('midpoint', ['l1', 'p4'])).toEqual([{ kind: 'midpoint', point: 'p4', line: 'l1' }]);
    expect(fit('concentric', ['c1', 'e1'])).toEqual([{ kind: 'concentric', a: 'c1', b: 'e1' }]);
    expect(fit('symmetric', ['l2', 'p1', 'p4'])).toEqual([
      { kind: 'symmetric', a: 'p1', b: 'p4', about: 'l2' },
    ]);
    expect(fit('symmetric', ['p1', 'l2'])).toBe('partial');
    expect(fit('fix', ['p1', 'c1'])).toEqual([
      { kind: 'fix', entity: 'p1' },
      { kind: 'fix', entity: 'c1' },
    ]);
  });

  it('collinear holds the ends of a line on the other', () => {
    expect(fit('collinear', ['l1', 'l3'])).toEqual([
      { kind: 'pointOn', point: 'p4', on: 'l1' },
      { kind: 'pointOn', point: 'p5', on: 'l1' },
    ]);
    // An end in common is on it already, also by a constraint.
    expect(fit('collinear', ['l1', 'l2'])).toEqual([{ kind: 'pointOn', point: 'p3', on: 'l1' }]);
    const tied = sketch([{ id: 'k', kind: 'coincident', a: 'p2', b: 'p4' }]);
    expect(fit('collinear', ['l1', 'l3'], tied)).toEqual([
      { kind: 'pointOn', point: 'p5', on: 'l1' },
    ]);
    expect(fit('collinear', [X, 'l2'])).toEqual([
      { kind: 'pointOn', point: 'p2', on: X },
      { kind: 'pointOn', point: 'p3', on: X },
    ]);
  });

  it('the origin and axes relate to the user’s geometry only', () => {
    expect(fit('coincident', ['p1', O])).toEqual([{ kind: 'coincident', a: 'p1', b: O }]);
    expect(fit('coincident', [X, 'p1'])).toEqual([{ kind: 'pointOn', point: 'p1', on: X }]);
    expect(fit('symmetric', ['p1', 'p3', Y])).toEqual([
      { kind: 'symmetric', a: 'p1', b: 'p3', about: Y },
    ]);
    expect(fit('parallel', ['l3', X])).toEqual([{ kind: 'parallel', a: 'l3', b: X }]);
    expect(fit('parallel', [X])).toBe('partial');
    expect(fit('midpoint', [O, 'l1'])).toEqual([{ kind: 'midpoint', point: O, line: 'l1' }]);
    expect(readyRelations(s, [X])).toEqual([]);
    expect(readyRelations(s, [O])).toEqual([]);
    expect(readyRelations(s, [X, Y])).toEqual([]);
    expect(readyRelations(s, [O, X])).toEqual([]);
    for (const k of ['midpoint', 'equal'] as const) expect(fit(k, ['p1', X])).toBe('none');
    expect(fit('fix', [O])).toBe('none');
  });
});
