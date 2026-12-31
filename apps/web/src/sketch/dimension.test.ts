import type { DimensionConstraint, SketchEntity } from '@wren-cad/contracts';
import { circleCenterTool, rectangleCornerTool } from '@wren-cad/sketch';
import { describe, expect, it } from 'vitest';
import {
  carryLabels,
  convertRadiusDiameter,
  dimensionAt,
  dimensionFor,
  initialExpr,
  labelAnchor,
  makeDimension,
  measure,
  otherWay,
  removeEntities,
} from './dimension';

const rect = rectangleCornerTool([0, 0], [40, 30], {
  id: (() => {
    let n = 0;
    return () => `e${++n}`;
  })(),
});
// ids: points e1..e4, lines e5 (bottom) e6 (right) e7 (top) e8 (left), constraints e9..e12

describe('dimension tool', () => {
  it('maps picks to dimensions and measures them', () => {
    const len = dimensionFor(rect, ['e5']);
    expect(len).toEqual({ kind: 'length', line: 'e5' });
    expect(len && measure(rect, len)).toBeCloseTo(40);
    const d = dimensionFor(rect, ['e1', 'e3']);
    expect(d?.kind).toBe('distance');
    expect(d && measure(rect, d)).toBeCloseTo(50);
    const pl = dimensionFor(rect, ['e6', 'e1']);
    expect(pl).toEqual({ kind: 'distance', a: 'e1', b: 'e6' });
    expect(pl && measure(rect, pl)).toBeCloseTo(40);
    const par = dimensionFor(rect, ['e5', 'e7']);
    expect(par?.kind).toBe('distance');
    expect(par && measure(rect, par)).toBeCloseTo(30);
    const ang = dimensionFor(rect, ['e5', 'e6']);
    expect(ang?.kind).toBe('angle');
    expect(ang && measure(rect, ang)).toBeCloseTo(Math.PI / 2);
    expect(initialExpr('length', 39.996)).toBe('40 mm');
    expect(initialExpr('angle', Math.PI / 2)).toBe('90 deg');
  });

  it('an angle is that of the sector its label is in, and never more than 180°', () => {
    // Two lines through (0, 0): one along x, one at 60°, each drawn in either direction.
    const p = (id: string, x: number, y: number): SketchEntity => ({
      id,
      kind: 'point',
      construction: false,
      x,
      y,
    });
    const h = Math.sqrt(3) * 10;
    const points = [p('w', -20, 0), p('e', 20, 0), p('sw', -10, -h), p('ne', 10, h)];
    for (const [a0, a1] of [
      ['w', 'e'],
      ['e', 'w'],
    ] as const) {
      for (const [b0, b1] of [
        ['sw', 'ne'],
        ['ne', 'sw'],
      ] as const) {
        const line = (id: string, start: string, end: string): SketchEntity => ({
          id,
          kind: 'line',
          construction: false,
          start,
          end,
        });
        const sketch = {
          entities: [...points, line('a', a0, a1), line('b', b0, b1)],
          constraints: [],
        };
        for (const picks of [
          ['a', 'b'],
          ['b', 'a'],
        ]) {
          const deg = (at: [number, number]) => {
            const d = dimensionAt(sketch, picks, at);
            return d?.kind === 'angle' ? ((measure(sketch, d) ?? 0) * 180) / Math.PI : Number.NaN;
          };
          expect(deg([8, 3])).toBeCloseTo(60, 9);
          expect(deg([-8, 3])).toBeCloseTo(120, 9);
          expect(deg([-8, -3])).toBeCloseTo(60, 9);
          expect(deg([8, -3])).toBeCloseTo(120, 9);
        }
      }
    }
  });

  it('labels sit next to their geometry unless placed', () => {
    const c = makeDimension({ kind: 'length', line: 'e5' }, '40 mm');
    expect(labelAnchor(rect, c)).toEqual([20, 0]);
    expect(labelAnchor(rect, { ...c, label: [1, 2] })).toEqual([1, 2]);
  });

  it('deleting a line removes its unused points and dependent constraints', () => {
    const next = removeEntities(rect, ['e5']);
    expect(next.entities.map((e) => e.id)).toEqual(['e1', 'e2', 'e3', 'e4', 'e6', 'e7', 'e8']);
    expect(next.constraints.some((c) => 'line' in c && c.line === 'e5')).toBe(false);
    const pt = removeEntities(rect, ['e1']);
    expect(pt.entities.map((e) => e.id)).toEqual(['e2', 'e3', 'e4', 'e6', 'e7']);
  });

  it('places horizontal / vertical distances by where the label goes', () => {
    // e1 (0,0) and e3 (40,30): above/below the span → horizontal, left/right → vertical.
    expect(dimensionAt(rect, ['e1', 'e3'], [20, 40])).toEqual({
      kind: 'hDistance',
      a: 'e1',
      b: 'e3',
    });
    expect(dimensionAt(rect, ['e3', 'e1'], [20, -10])).toEqual({
      kind: 'hDistance',
      a: 'e1',
      b: 'e3',
    });
    expect(dimensionAt(rect, ['e1', 'e3'], [50, 15])).toEqual({
      kind: 'vDistance',
      a: 'e1',
      b: 'e3',
    });
    // Inside the span or diagonal off it: aligned. Shift (aligned) forces it.
    expect(dimensionAt(rect, ['e1', 'e3'], [20, 15])?.kind).toBe('distance');
    expect(dimensionAt(rect, ['e1', 'e3'], [60, 50])?.kind).toBe('distance');
    expect(dimensionAt(rect, ['e1', 'e3'], [20, 40], { aligned: true })?.kind).toBe('distance');
    // Axis-aligned lines keep their length.
    expect(dimensionAt(rect, ['e5'], [20, -8])).toEqual({ kind: 'length', line: 'e5' });
    const h = dimensionAt(rect, ['e1', 'e3'], [20, 40]);
    expect(h && measure(rect, h)).toBeCloseTo(40);
    const v = dimensionAt(rect, ['e1', 'e3'], [50, 15]);
    expect(v && measure(rect, v)).toBeCloseTo(30);
  });

  it('oblique lines: h/v distance between their end points', () => {
    const sk = {
      entities: [
        { id: 'p', kind: 'point' as const, x: 10, y: 0, construction: false },
        { id: 'q', kind: 'point' as const, x: 0, y: 20, construction: false },
        { id: 'l', kind: 'line' as const, start: 'p', end: 'q', construction: false },
      ],
      constraints: [],
    };
    expect(dimensionAt(sk, ['l'], [5, 30])).toEqual({ kind: 'hDistance', a: 'q', b: 'p' });
    expect(dimensionAt(sk, ['l'], [-5, 10])).toEqual({ kind: 'vDistance', a: 'p', b: 'q' });
    expect(dimensionAt(sk, ['l'], [5, 10])).toEqual({ kind: 'length', line: 'l' });
    // A line as both ends (contract: end − start).
    expect(measure(sk, { kind: 'hDistance', a: 'l', b: 'l' })).toBeCloseTo(-10);
    expect(measure(sk, { kind: 'vDistance', a: 'l', b: 'l' })).toBeCloseTo(20);
  });

  it('a second pick measures a circle to its centre: to an edge, a point or another circle', () => {
    const at = (id: string, x: number, y: number) =>
      [
        { id, kind: 'point' as const, x, y, construction: false },
        { id: `${id}o`, kind: 'circle' as const, center: id, radius: 4, construction: false },
      ] as const;
    const sk = {
      entities: [...rect.entities, ...at('m', 12, 9), ...at('n', 30, 9)],
      constraints: [],
    };
    expect(dimensionFor(sk, ['mo', 'e5'])).toEqual({ kind: 'distance', a: 'm', b: 'e5' });
    expect(dimensionFor(sk, ['e5', 'mo'])).toEqual({ kind: 'distance', a: 'm', b: 'e5' });
    expect(dimensionFor(sk, ['e1', 'mo'])).toEqual({ kind: 'distance', a: 'e1', b: 'm' });
    expect(dimensionAt(sk, ['mo', 'no'], [20, 25])).toEqual({ kind: 'hDistance', a: 'm', b: 'n' });
    expect(measure(sk, { kind: 'distance', a: 'm', b: 'n' })).toBeCloseTo(18, 12);
    expect(dimensionFor(sk, ['mo', 'm'])).toBeNull();
    expect(dimensionFor(sk, ['mo'])).toEqual({ kind: 'diameter', curve: 'mo' });
  });

  it('a label beyond the centre line makes a distance to it the diameter about it', () => {
    const line = (id: string, a: [number, number], b: [number, number], construction = false) => [
      { id: `${id}1`, kind: 'point' as const, x: a[0], y: a[1], construction },
      { id: `${id}2`, kind: 'point' as const, x: b[0], y: b[1], construction },
      { id, kind: 'line' as const, start: `${id}1`, end: `${id}2`, construction },
    ];
    const sk = {
      entities: [
        ...line('edge', [10, 12], [30, 12]),
        ...line('axis', [0, 2], [50, 2], true),
        ...line('other', [0, 4], [50, 4]),
      ],
      constraints: [],
    };
    const across = { kind: 'distance', a: 'edge', b: 'axis', across: true } as const;
    // Picked either way round, or by its end point.
    expect(dimensionAt(sk, ['edge', 'axis'], [20, -5])).toEqual(across);
    expect(dimensionAt(sk, ['axis', 'edge'], [20, -5])).toEqual(across);
    expect(dimensionAt(sk, ['axis', 'edge1'], [5, -5])).toEqual({ ...across, a: 'edge1' });
    expect(measure(sk, across)).toBeCloseTo(20, 12);
    // On the same side it is the distance; Shift keeps it that; another solid line is no centre line.
    expect(dimensionAt(sk, ['edge', 'axis'], [20, 8])).toEqual({ ...across, across: undefined });
    expect(dimensionAt(sk, ['edge', 'axis'], [20, -5], { aligned: true })).not.toHaveProperty(
      'across',
    );
    expect(dimensionAt(sk, ['edge', 'other'], [20, -5])).not.toHaveProperty('across');
    // The axes of the sketch are centre lines too.
    expect(dimensionAt(sk, ['edge', '@x'], [20, -5])).toEqual({ ...across, b: '@x' });

    const made = makeDimension(across, 'bore_d');
    const back = otherWay(made);
    expect(back).toMatchObject({ kind: 'distance', value: 'bore_d/2' });
    expect(back).not.toHaveProperty('across');
    expect(otherWay(back)).toEqual(made);
  });

  it('converts radius ↔ diameter expressions', () => {
    expect(convertRadiusDiameter('3 mm', true)).toBe('6 mm');
    expect(convertRadiusDiameter('6 mm', false)).toBe('3 mm');
    expect(convertRadiusDiameter('hole_d/2', true)).toBe('hole_d');
    expect(convertRadiusDiameter('hole_d', false)).toBe('hole_d/2');
    expect(convertRadiusDiameter('(a + b)/2', true)).toBe('a + b');
    expect(convertRadiusDiameter('a + b', false)).toBe('(a + b)/2');
    expect(convertRadiusDiameter('r1', true)).toBe('2 * r1');
    expect(convertRadiusDiameter('2 * r1', false)).toBe('r1');
    // Several groups: never strip a parenthesis that doesn't wrap the whole operand.
    expect(convertRadiusDiameter('(a) * (b)/2', true)).toBe('2 * ((a) * (b)/2)');
    expect(convertRadiusDiameter('2 * (r) + (gap)', false)).toBe('(2 * (r) + (gap))/2');
    expect(convertRadiusDiameter('((a + b))/2', true)).toBe('(a + b)');
    expect(convertRadiusDiameter('2 * (a * (b + c))', false)).toBe('a * (b + c)');
  });
});

describe('placed labels follow their geometry (owner bug: the leader swung round a fixed label)', () => {
  const circle = circleCenterTool([10, 10], 15, {
    id: (() => {
      let n = 0;
      return () => `c${++n}`;
    })(),
  });
  // ids: c1 the centre point, c2 the circle
  const dia: DimensionConstraint = {
    id: 'd1',
    kind: 'diameter',
    curve: 'c2',
    value: '30',
    driving: true,
    label: [35, 20],
  };
  const before = { entities: circle.entities, constraints: [dia] };
  const moveTo = (x: number, y: number, r = 15) => ({
    entities: circle.entities.map(
      (e): SketchEntity =>
        e.kind === 'point' ? { ...e, x, y } : e.kind === 'circle' ? { ...e, radius: r } : e,
    ),
    constraints: [dia],
  });

  it('a moved circle carries its diameter label by the same amount', () => {
    const out = carryLabels(before, moveTo(30, 5));
    expect(out[0]).toMatchObject({ id: 'd1', label: [55, 15] });
  });

  it('a resize alone does not move the label; nothing moved returns the same array', () => {
    const same = moveTo(10, 10, 20);
    expect(carryLabels(before, same)).toBe(same.constraints);
  });

  it('labels never placed (auto position) and non-dimension constraints are left alone', () => {
    const auto: DimensionConstraint = { ...dia, label: undefined } as DimensionConstraint;
    const after = { ...moveTo(30, 5), constraints: [auto] };
    expect(carryLabels({ ...before, constraints: [auto] }, after)).toBe(after.constraints);
  });

  it('a length label moves with its line midpoint', () => {
    const len: DimensionConstraint = {
      id: 'd2',
      kind: 'length',
      line: 'e5',
      value: '40',
      driving: true,
      label: [20, -8],
    };
    const shifted = {
      entities: rect.entities.map(
        (e): SketchEntity => (e.kind === 'point' ? { ...e, x: e.x + 5, y: e.y + 2 } : e),
      ),
      constraints: [len],
    };
    expect(carryLabels({ entities: rect.entities, constraints: [len] }, shifted)[0]).toMatchObject({
      label: [25, -6],
    });
  });
});

describe('deleting splines and offsets (audit 3.7)', () => {
  const p = (id: string, x: number, y: number): SketchEntity => ({
    id,
    kind: 'point',
    construction: false,
    x,
    y,
  });
  const l = (id: string, start: string, end: string): SketchEntity => ({
    id,
    kind: 'line',
    construction: false,
    start,
    end,
  });
  const spline = (through?: string[]): SketchEntity => ({
    id: 'sp',
    kind: 'bspline',
    construction: false,
    poles: ['b', 'p1', 'p2', 'p3'],
    degree: 3,
    periodic: false,
    ...(through ? { through } : {}),
  });
  const poles = [p('b', 10, 0), p('p1', 15, 10), p('p2', 20, 5), p('p3', 30, 0)];
  const ids = (s: { entities: readonly SketchEntity[] }) => s.entities.map((e) => e.id);

  it('a line ending on a spline goes without taking the shared pole', () => {
    const s = {
      entities: [p('a', 0, 0), ...poles, l('ab', 'a', 'b'), spline()],
      constraints: [],
    };
    expect(ids(removeEntities(s, ['ab']))).toEqual(['b', 'p1', 'p2', 'p3', 'sp']);
  });
  it('a spline takes its own points with it, and goes with a pole', () => {
    const s = { entities: [...poles, spline()], constraints: [] };
    expect(ids(removeEntities(s, ['sp']))).toEqual([]);
    expect(ids(removeEntities(s, ['p1']))).not.toContain('sp');
  });
  it('a spline outlives a point it was drawn through', () => {
    const s = {
      entities: [...poles, p('t', 17, 8), spline(['t'])],
      constraints: [{ id: 'on', kind: 'pointOn', point: 't', on: 'sp' } as const],
    };
    const r = removeEntities(s, ['t']);
    expect(r.entities.find((e) => e.id === 'sp')).toEqual(spline());
    expect(r.constraints).toEqual([]);
  });
  it('an offset keeps its other pairs; the sign follows the pair it is now read on', () => {
    // Sources run opposite ways; both targets lie inside, between the two.
    const s = {
      entities: [
        p('a', 0, 0),
        p('b', 10, 0),
        p('c', 0, 20),
        p('d', 10, 20),
        p('a1', 0, 5),
        p('b1', 10, 5),
        p('c1', 0, 15),
        p('d1', 10, 15),
        l('s1', 'a', 'b'),
        l('s2', 'c', 'd'),
        l('t1', 'a1', 'b1'),
        l('t2', 'c1', 'd1'),
      ],
      constraints: [
        {
          id: 'o',
          kind: 'offset',
          sources: ['s1', 's2'],
          targets: ['t1', 't2'],
          value: '-5 mm',
          driving: true,
        } as const,
      ],
    };
    expect(
      removeEntities({ ...s, constraints: [...s.constraints] as never }, ['t1']).constraints,
    ).toEqual([{ ...s.constraints[0], sources: ['s2'], targets: ['t2'], value: '5 mm' }]);
    expect(
      removeEntities({ ...s, constraints: [...s.constraints] as never }, ['t2']).constraints,
    ).toEqual([{ ...s.constraints[0], sources: ['s1'], targets: ['t1'] }]);
    expect(
      removeEntities({ ...s, constraints: [...s.constraints] as never }, ['t1', 's2']).constraints,
    ).toEqual([]);
  });
});
