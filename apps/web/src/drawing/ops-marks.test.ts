import { describe, expect, it } from 'vitest';
import { circularPatternOf, patternCircles, pitchNameOf } from './ops-marks';
import type { PartBuilt } from './pipeline';
import type { EdgePick } from './state';

/** A tapped hole and three copies of it by a circular pattern, and a hole of its own (57). */
const features = [
  { id: 'tap', type: 'hole' },
  { id: 'foot', type: 'hole' },
  { id: 'ring', type: 'circularPattern', source: { kind: 'features', features: ['tap'] } },
];
const part = { id: 'P', features };
const seed = 'edge(Ftap:hole(0:wall))';
const copy = (i: number) => `edge(Fring:inst${i}(Ftap:hole(0:wall)))`;
const foot = 'edge(Ffoot:hole(0:wall))';
const circle = (name: string, center: [number, number], radius = 2.1, role = 'visible') => ({
  name,
  role,
  curve: { kind: 'arc', center, radius, a0: 0, a1: 2 * Math.PI },
});
const built = (suppressed = false) =>
  ({
    part,
    main: {
      doc: { parts: [{ ...part, features: features.map((f) => ({ ...f, suppressed })) }] },
    },
    projections: new Map([
      [
        'V',
        {
          curves: [
            circle(seed, [10, 0]),
            circle(copy(1), [0, 10]),
            circle(copy(2), [-10, 0]),
            circle(copy(3), [0, -10]),
            circle(copy(3), [0, -10], 2.5),
            circle(copy(3), [5, 5], 2.1, 'hidden'),
            circle(foot, [30, 0]),
          ],
        },
      ],
    ]),
  }) as unknown as PartBuilt;

describe('the holes of a circular pattern', () => {
  it('are found from the hole itself and from a copy', () => {
    expect(circularPatternOf(built(), seed)).toBe('ring');
    expect(circularPatternOf(built(), copy(2))).toBe('ring');
    expect(circularPatternOf(built(), foot)).toBeNull();
    expect(circularPatternOf(built(true), seed)).toBeNull();
  });
  it('give one visible circle each, of the picked size', () => {
    const pick = (name: string) =>
      ({ name, viewId: 'V', geom: { radius: 2.1 } }) as unknown as EdgePick;
    expect(patternCircles(built(), pick(copy(1)))).toEqual([seed, copy(1), copy(2), copy(3)]);
    expect(patternCircles(built(), pick(foot))).toEqual([]);
  });
  it('have one pitch circle, drawn where one of them is dimensioned', () => {
    expect(pitchNameOf(built(), [seed, copy(1)])).toEqual(['Fring:pitch']);
    expect(pitchNameOf(built(), [foot, 'F1:side'])).toEqual([]);
  });
});
