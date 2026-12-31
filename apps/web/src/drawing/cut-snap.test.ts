import type { ProjectedCurve, Vec2 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { cutHint, cutTargets, lookWords, snapCut } from './cut-snap';

const circle = (center: Vec2, radius: number, name?: string, end = 2 * Math.PI) =>
  ({
    role: 'visible',
    edge: 'sharp',
    ...(name ? { name } : {}),
    curve: { kind: 'arc', center, radius, start: 0, end },
  }) as ProjectedCurve;

const bore = circle([0, 45], 20, 'bore');
const targets = cutTargets(
  [circle([0, 45], 21, 'chamfer'), bore, circle([54, 8], 6, 'corner', Math.PI / 2)],
  [0, 38.5],
);

describe('drawing a cut line', () => {
  it('is vertical and through the bore, as the review drew it by hand (finding 3)', () => {
    const s = snapCut([0.28, 74.94], [-0.14, 4.4], targets, 3);
    expect(s.axis).toBe('y');
    expect(s.ends.map((e) => e.at)).toEqual([
      [0, 74.94],
      [0, 4.4],
    ]);
    // It follows the hole: both ends are at an offset from its centre.
    expect(s.ends.map((e) => e.edge)).toEqual(['bore', 'bore']);
    expect(s.ends[0].offset?.[0]).toBe(0);
    expect(s.ends[0].offset?.[1]).toBeCloseTo(29.94, 9);
    expect(cutHint(s)).toBe('Vertical, through the centre of Ø40. Alt: no snapping');
  });

  it('is horizontal through the middle of the view when no circle is near', () => {
    const s = snapCut([-70, 38], [70, 39.5], targets, 3);
    expect(s.axis).toBe('x');
    expect(s.ends.map((e) => e.at)).toEqual([
      [-70, 38.5],
      [70, 38.5],
    ]);
    expect(s.ends[0].edge).toBeUndefined();
  });

  it('stays straight where nothing is near, at the coordinate it began at', () => {
    const s = snapCut([30, 80], [31, 0], targets, 3);
    expect(s.ends.map((e) => e.at[0])).toEqual([30, 30]);
    expect(s.through).toEqual([]);
  });

  it('keeps a clear angle, through one centre or two', () => {
    const one = snapCut([-30, 14.5], [30, 74.5], targets, 3);
    expect(one.axis).toBeNull();
    for (const e of one.ends) expect(e.at[1] - 45).toBeCloseTo(e.at[0], 9);
    const two = snapCut([-1, 44], [50, 95], [...targets, { at: [40, 86], edge: 'far' }], 3);
    expect(two.ends).toEqual([
      { at: [0, 45], edge: 'bore', offset: [0, 0] },
      { at: [40, 86], edge: 'far', offset: [0, 0] },
    ]);
  });

  it('does not offer the centres of rounded corners', () => {
    expect(targets.map((t) => t.edge ?? 'middle')).toEqual(['bore', 'chamfer', 'middle']);
  });

  it('says where the arrows point (finding 63)', () => {
    expect(lookWords([1, 0])).toBe('to the right');
    expect(lookWords([-1, 1e-12])).toBe('to the left');
    expect(lookWords([0, 1])).toBe('up');
    expect(lookWords([0.7, -0.7])).toBe('down and to the right');
  });
});
