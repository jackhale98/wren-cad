import type { ProjectedCurve, Vec2, ViewProjection } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import type { DisplayItem } from '../src/annotation/display';
import { type CosmeticThread, centerLinesOf, threadItems } from '../src/sheet/rounds';
import type { SolvedView } from '../src/view/solve';

/** Seen along −y: x to the right, z up. Sheet = view plane. */
const front = {
  view: { id: 'v' },
  ok: true,
  frame: { x: [1, 0, 0], y: [0, 0, 1] },
  scale: 1,
  position: [0, 0],
  center: [0, 0],
  display: {},
} as unknown as SolvedView;
const plan = { ...front, frame: { x: [1, 0, 0], y: [0, 1, 0] } } as unknown as SolvedView;
const role = (c: ProjectedCurve) => (c.role === 'visible' ? ('visible' as const) : null);
const proj = (curves: ProjectedCurve[]) => ({ curves }) as unknown as ViewProjection;
const wall = (
  a: Vec2,
  b: Vec2,
  face = 'w',
  more: Partial<ProjectedCurve> = {},
): ProjectedCurve => ({
  role: 'visible',
  edge: 'outline',
  face,
  curve: { kind: 'line', a, b },
  ...more,
});
const iso = { standard: { family: 'iso' } } as never;
const asme = { standard: { family: 'asme' } } as never;

describe('centre lines of cylinders', () => {
  it('run midway between the two sides, 2.5 mm past them', () => {
    const p = proj([wall([10, 0], [10, 20]), wall([14, 20], [14, 0])]);
    const [line, ...rest] = centerLinesOf(front, p, role, () => true);
    expect(rest).toEqual([]);
    expect(line?.map((q) => q.map((n) => Math.round(n * 1e6) / 1e6))).toEqual([
      [12, -2.5],
      [12, 22.5],
    ]);
  });

  it('are one for a counterbore and its hole, and none for flat, single or unseen faces', () => {
    const both = proj([
      wall([10, 0], [10, 20]),
      wall([14, 0], [14, 20]),
      wall([8, 20], [8, 26], 'cbore'),
      wall([16, 20], [16, 26], 'cbore'),
    ]);
    expect(centerLinesOf(front, both, role, () => true)).toHaveLength(1);
    expect(centerLinesOf(front, both, role, () => false)).toHaveLength(0);
    expect(centerLinesOf(front, proj([wall([10, 0], [10, 20])]), role, () => true)).toEqual([]);
    const hidden = both.curves.map((c) => ({ ...c, role: 'hidden' as const }));
    expect(centerLinesOf(front, proj(hidden), role, () => true)).toEqual([]);
  });
});

describe('cosmetic threads', () => {
  // M5 × 14 in a Ø4.2 hole 17 deep, from the top (z = 0) down.
  const m5: CosmeticThread = {
    face: 'w',
    start: [0, 0, 0],
    into: [0, 0, -1],
    length: 14,
    ends: true,
    radius: 2.1,
    limit: 2.5,
  };
  const side = proj([wall([-2.1, 0], [-2.1, -17]), wall([2.1, 0], [2.1, -17])]);
  const rim: ProjectedCurve = {
    role: 'visible',
    edge: 'sharp',
    curve: { kind: 'arc', center: [0, 0], radius: 2.1, start: 0, end: 2 * Math.PI },
  };
  const lines = (items: DisplayItem[], r: string) =>
    items.flatMap((i) => (i.kind === 'line' && i.role === r ? [[i.a, i.b]] : []));

  it('are thin lines at the major diameter over the thread’s depth, ended by a thick one', () => {
    const items = threadItems(front, side, iso, role, [m5]);
    const thin = lines(items, 'thin');
    expect(thin).toHaveLength(2);
    for (const [a, b] of thin) {
      expect(Math.abs(a?.[0] ?? 0)).toBeCloseTo(2.5);
      expect([a?.[1], b?.[1]].map((y) => Math.round(y ?? 1) + 0)).toEqual([0, -14]);
    }
    const [end] = lines(items, 'visible');
    expect(end?.map((q) => Math.abs(q[0]))).toEqual([2.5, 2.5]);
    expect(end?.[0]?.[1]).toBeCloseTo(-14);
    expect(threadItems(front, side, iso, role, [{ ...m5, path: ['other'] }])).toEqual([]);
  });

  it('are three quarters of a thin circle from the entry, and nothing from behind', () => {
    const [arc] = threadItems(plan, proj([rim]), iso, role, [m5]);
    if (arc?.kind !== 'arc') throw new Error('no arc');
    expect(arc).toMatchObject({ radius: 2.5, role: 'thin' });
    expect((arc.end - arc.start) / (2 * Math.PI)).toBeCloseTo(0.72, 1);
    const below = { ...plan, frame: { x: [-1, 0, 0], y: [0, 1, 0] } } as unknown as SolvedView;
    expect(threadItems(below, proj([rim]), iso, role, [m5])).toEqual([]);
    expect(threadItems(below, proj([rim]), iso, role, [{ ...m5, ends: false }])).toHaveLength(1);
    // The rim is not seen: neither is the thread.
    expect(threadItems(plan, proj([]), iso, role, [m5])).toEqual([]);
  });

  it('are dashed and a full circle in ASME', () => {
    expect(threadItems(plan, proj([rim]), asme, role, [m5])).toMatchObject([
      { kind: 'arc', role: 'hidden', start: 0 },
    ]);
    expect(lines(threadItems(front, side, asme, role, [m5]), 'hidden')).toHaveLength(2);
  });
});
