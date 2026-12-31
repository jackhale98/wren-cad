import type { SketchConstraint, SketchEntity, Vec2 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  cancel,
  click,
  type DrawState,
  type DrawToolId,
  move,
  type SketchData,
  startDraw,
} from './draw';
import { sizesOf, type TypedSizes } from './sizes';

const empty: SketchData = { entities: [], constraints: [] };
const T = 0.5;
const mm = (value: number) => ({ expr: `${value} mm`, value });
const deg = (value: number) => ({ expr: `${value} deg`, value: (value * Math.PI) / 180 });

/** Clicks at the points in turn; `typed` is typed after the click with that number. */
function draw(
  tool: DrawToolId,
  variant: string | undefined,
  clicks: readonly Vec2[],
  typed: Record<number, TypedSizes>,
  sketch: SketchData = empty,
): { state: DrawState; data: SketchData } {
  let state = startDraw(tool, variant);
  let data = sketch;
  clicks.forEach((p, i) => {
    const sizes = typed[i];
    if (sizes) state = { ...state, typed: { ...state.typed, ...sizes } };
    state = move(state, data, p, T);
    const r = click(state, data);
    state = r.state;
    if (r.edit)
      data = {
        entities: [...data.entities, ...r.edit.entities],
        constraints: [...data.constraints, ...r.edit.constraints],
      };
  });
  return { state, data };
}

const points = (d: SketchData) =>
  d.entities.flatMap((e) => (e.kind === 'point' && !e.construction ? [[e.x, e.y]] : []));
const dims = (d: SketchData) =>
  d.constraints.filter((c): c is Extract<SketchConstraint, { value: string }> => 'value' in c);
const box = (d: SketchData) => {
  const p = points(d) as Vec2[];
  const xs = p.map((q) => q[0]);
  const ys = p.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const one = <K extends SketchEntity['kind']>(d: SketchData, kind: K) => {
  const all = d.entities.filter((e): e is Extract<SketchEntity, { kind: K }> => e.kind === kind);
  expect(all).toHaveLength(1);
  return all[0] as Extract<SketchEntity, { kind: K }>;
};

describe('typed sizes while drawing', () => {
  it('shows what the next click decides, as the shape is now', () => {
    let s = startDraw('rectangle');
    s = move(s, empty, [10, 10], T);
    expect(sizesOf(s)).toEqual([]);
    s = click(s, empty).state;
    s = move(s, empty, [40, -5], T);
    expect(sizesOf(s).map((x) => [x.key, x.value])).toEqual([
      ['width', 30],
      ['height', 15],
    ]);
    s = click(move(startDraw('line'), empty, [0, 0], T), empty).state;
    s = move(s, empty, [30, 40], T);
    const [l, a] = sizesOf(s);
    expect(l).toMatchObject({ key: 'length', value: 50 });
    expect(a?.value).toBeCloseTo(Math.atan2(40, 30), 12);
    s = click(move(startDraw('circle'), empty, [0, 0], T), empty).state;
    expect(sizesOf(move(s, empty, [3, 4], T))).toMatchObject([{ key: 'diameter', value: 10 }]);
    expect(sizesOf(move(startDraw('splineThrough'), empty, [3, 4], T))).toEqual([]);
  });

  it('a rectangle takes its typed sizes towards the pointer, as driving dimensions', () => {
    const { state, data } = draw(
      'rectangle',
      undefined,
      [
        [10, 10],
        [3, 30],
      ],
      {
        1: { width: mm(120), height: { expr: 'width/2', value: 14 } },
      },
    );
    expect(box(data)).toEqual([-110, 10, 10, 24]);
    expect(state.typed).toBeUndefined();
    expect(dims(data).map((c) => [c.kind, c.value, c.driving])).toEqual([
      ['length', '120 mm', true],
      ['length', 'width/2', true],
    ]);
    // The width is that of a horizontal line, its label below the shape; the height's beside it.
    const [w, h] = dims(data);
    expect(w?.label?.[1]).toBeLessThan(10);
    expect(h?.label?.[0]).toBeGreaterThan(10);
  });

  it('what is not typed stays under the pointer', () => {
    const { data } = draw(
      'rectangle',
      undefined,
      [
        [0, 5],
        [33.3, 21.7],
      ],
      { 1: { width: mm(50) } },
    );
    const [x0, y0, x1, y1] = box(data) as [number, number, number, number];
    expect([x0, y0, x1]).toEqual([0, 5, 50]);
    expect(y1).toBeCloseTo(21.7, 9);
    expect(dims(data)).toHaveLength(1);
  });

  it('a centre rectangle and one from three points', () => {
    expect(
      box(
        draw(
          'rectangle',
          'center',
          [
            [10, 10],
            [12, 12],
          ],
          { 1: { width: mm(40), height: mm(20) } },
        ).data,
      ),
    ).toEqual([-10, 0, 30, 20]);
    const { data } = draw(
      'rectangle',
      'threePoint',
      [
        [0, 0],
        [3, 4],
        [-10, 0],
      ],
      { 1: { width: mm(50) }, 2: { height: mm(10) } },
    );
    expect(points(data).map((p) => p.map((v) => Math.round(v * 1e6) / 1e6))).toEqual([
      [0, 0],
      [30, 40],
      [22, 46],
      [-8, 6],
    ]);
    expect(dims(data).map((c) => c.value)).toEqual(['50 mm', '10 mm']);
  });

  it('a circle, a polygon and a centre arc', () => {
    const c = draw(
      'circle',
      undefined,
      [
        [5, 5],
        [6, 5],
      ],
      { 1: { diameter: mm(64) } },
    ).data;
    expect(one(c, 'circle').radius).toBeCloseTo(32, 12);
    expect(dims(c)).toMatchObject([{ kind: 'diameter', value: '64 mm' }]);
    const p = draw(
      'polygon',
      undefined,
      [
        [5, 5],
        [6, 5],
      ],
      { 1: { diameter: mm(20) } },
    ).data;
    expect(one(p, 'circle').radius).toBeCloseTo(10, 12);
    const a = draw(
      'arc',
      'center',
      [
        [0, 0],
        [1, 0],
        [0, 9],
      ],
      { 1: { radius: mm(12) } },
    ).data;
    expect(dims(a)).toMatchObject([{ kind: 'radius', value: '12 mm', curve: one(a, 'arc').id }]);
    expect(points(a)).toContainEqual([12, 0]);
  });

  it('a slot: length between centres, then width', () => {
    const { data } = draw(
      'slot',
      undefined,
      [
        [0, 0],
        [9, 0.1],
        [4, 1],
      ],
      {
        1: { length: mm(30) },
        2: { width: mm(8) },
      },
    );
    expect(dims(data).map((c) => [c.kind, c.value])).toEqual([
      ['distance', '30 mm'],
      ['distance', '8 mm'],
    ]);
    const arcs = data.entities.filter((e) => e.kind === 'arc');
    const at = (id: string) => data.entities.find((e) => e.id === id) as { x: number; y: number };
    const [a, b] = arcs.map((e) => at(e.center)) as [
      { x: number; y: number },
      { x: number; y: number },
    ];
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeCloseTo(30, 9);
  });

  it('a line keeps its direction snap; a typed angle turns it, square ones as constraints', () => {
    const flat = draw(
      'line',
      undefined,
      [
        [0, 7],
        [20, 7.1],
      ],
      { 1: { length: mm(35) } },
    ).data;
    expect(points(flat)).toEqual([
      [0, 7],
      [35, 7],
    ]);
    expect(flat.constraints.map((c) => c.kind).sort()).toContain('horizontal');
    const sloped = draw(
      'line',
      undefined,
      [
        [0, 7],
        [20, 9],
      ],
      {
        1: { length: mm(10), angle: deg(30) },
      },
    ).data;
    const end = points(sloped)[1] as Vec2;
    expect(end[0]).toBeCloseTo(10 * Math.cos(Math.PI / 6), 9);
    expect(end[1]).toBeCloseTo(12, 9);
    expect(dims(sloped)).toMatchObject([
      { kind: 'length', value: '10 mm' },
      { kind: 'angle', a: '@x', b: one(sloped, 'line').id, value: '30 deg' },
    ]);
    const up = draw(
      'line',
      undefined,
      [
        [3, 7],
        [20, 9],
      ],
      {
        1: { length: mm(10), angle: deg(90) },
      },
    ).data;
    expect((points(up)[1] as Vec2)[1]).toBeCloseTo(17, 9);
    expect(up.constraints.map((c) => c.kind)).toContain('vertical');
    expect(dims(up)).toHaveLength(1);
  });

  it('each segment of a chain has its own sizes, and Esc forgets them', () => {
    const { state, data } = draw(
      'line',
      undefined,
      [
        [0, 7],
        [20, 7],
        [20, 60],
      ],
      {
        1: { length: mm(35) },
        2: { length: mm(5), angle: deg(90) },
      },
    );
    expect(points(data).map((p) => p.map((v) => Math.round(v * 1e9) / 1e9))).toEqual([
      [0, 7],
      [35, 7],
      [35, 12],
    ]);
    expect(dims(data).map((c) => c.value)).toEqual(['35 mm', '5 mm']);
    expect(cancel({ ...state, typed: { length: mm(3) } })?.typed).toBeUndefined();
  });

  it('typed before the pointer moved: towards x', () => {
    let s = click(move(startDraw('line'), empty, [4, 7], T), empty).state;
    s = move({ ...s, typed: { length: mm(10) } }, empty, s.raw ?? [0, 0], T);
    expect(s.cursor).toEqual([14, 7]);
  });
});
