import type { EntityRef, Feature, HoleFeature, SketchFeature } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { newHole, newSketch } from '../features/factories';
import { positionAt, positionsOf } from './hole-points';

const none = { features: [] };
const face = (name: string): EntityRef => ({ name, kind: 'face' });
const point = (s: SketchFeature): EntityRef => ({ name: `S${s.id}:p(a)`, kind: 'vertex' });

describe('holes placed by a click (ADR-123)', () => {
  it('a click is a round position in the sketch, a tenth of the grid at a time', () => {
    const top = { origin: [10, 0, 6], x: [0, 1, 0], y: [-1, 0, 0], z: [0, 0, 1] } as const;
    const frame = { origin: [...top.origin], x: [...top.x], y: [...top.y], z: [...top.z] } as {
      origin: [number, number, number];
      x: [number, number, number];
      y: [number, number, number];
      z: [number, number, number];
    };
    expect(positionAt([-13.0482, 22.61, 6], frame, 10)).toEqual([23, 23]);
    expect(positionAt([-13.0482, 22.61, 6], frame, 1)).toEqual([22.6, 23]);
    expect(Object.is(positionAt([10, -0.01, 6], frame, 10)[0], 0)).toBe(true); // never −0
  });

  it('further clicks go into the sketch of the first one', () => {
    const own = newSketch(none, face('Ftop'));
    const hole: HoleFeature = { ...newHole(none), face: face('Ftop'), points: [point(own)] };
    expect(positionsOf([own, hole], hole)?.id).toBe(own.id);
    expect(positionsOf([own, hole], { ...hole, points: [] })).toBeNull();
  });

  it('a sketch elsewhere, or one another feature uses too, is left alone', () => {
    const own = newSketch(none, face('Ftop'));
    const hole: HoleFeature = { ...newHole(none), face: face('Ftop'), points: [point(own)] };
    const back = { ...own, on: face('origin:XY') };
    expect(positionsOf([back, hole], hole)).toBeNull();
    const other: Feature = { ...newHole(none), face: face('Ftop'), points: [point(own)] };
    expect(positionsOf([own, hole, other], hole)).toBeNull();
  });
});
