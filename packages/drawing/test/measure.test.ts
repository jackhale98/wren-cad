// SPDX-License-Identifier: GPL-3.0-or-later
import type { Annotation, AnnotationAnchor, Frame, RefPoint, Vec3 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { anchorIn, measureAnchors } from '../src';

const line = (a: Vec3, b: Vec3): AnnotationAnchor => ({ kind: 'line', a, b });
const point = (...at: Vec3): AnnotationAnchor => ({ kind: 'point', at });
const plane = (origin: Vec3, normal: Vec3): AnnotationAnchor => ({
  kind: 'plane',
  origin,
  normal,
  outline: [],
});
const circle = (center: Vec3, radius: number): AnnotationAnchor => ({
  kind: 'circle',
  center,
  normal: [0, 0, 1],
  radius,
});
const of = (kind: string, more: object = {}, at?: RefPoint[]) =>
  ({
    id: 'A',
    kind,
    origin: { kind: 'model' },
    refs: [],
    ...(at ? { at } : {}),
    ...more,
  }) as unknown as Annotation;
const X = { direction: [1, 0, 0] };

describe('measureAnchors', () => {
  it('a linear dimension along a direction: middles, centres and extremes', () => {
    const a = line([0, 0, 0], [0, 10, 0]);
    expect(measureAnchors(of('linear', X), [a, line([25, 3, 9], [25, 5, 9])])).toBe(25);
    const two = [circle([0, 0, 0], 5), circle([40, 7, 0], 3)];
    expect(measureAnchors(of('linear', X, ['center', 'center']), two)).toBe(40);
    expect(measureAnchors(of('linear', X, ['min', 'max']), two)).toBe(48);
    expect(measureAnchors(of('linear', X, ['min', 'max']), [point(0, 0, 0), a])).toMatchObject({
      reason: expect.stringContaining('extreme'),
    });
  });

  it('without a direction only what is parallel', () => {
    const p = plane([0, 0, 0], [0, 0, 1]);
    expect(measureAnchors(of('linear'), [p, plane([5, 5, 12], [0, 0, -1])])).toBe(12);
    expect(measureAnchors(of('linear'), [p, plane([0, 0, 9], [0, 1, 0])])).toHaveProperty('reason');
    expect(measureAnchors(of('linear'), [point(1, 1, 4), p])).toBe(4);
    const l = line([0, 0, 0], [1, 0, 0]);
    expect(measureAnchors(of('linear'), [l, line([4, 3, 4], [9, 3, 4])])).toBe(5);
    expect(measureAnchors(of('linear'), [point(0, 0, 0), point(3, 4, 0)])).toHaveProperty('reason');
  });

  it('what mates hold parallel is parallel, a tenth of a milliradian is not', () => {
    const at = (angle: number, length = 1): Frame => ({
      origin: [0, 0, 40],
      z: [0, Math.sin(angle) * length, Math.cos(angle) * length],
      x: [length, 0, 0],
    });
    const p = plane([0, 0, 0], [0, 0, 1]);
    const l = line([0, -5, 0], [0, 5, 0]);
    const axis: AnnotationAnchor = {
      kind: 'axis',
      origin: [0, 0, 0],
      direction: [0, 1, 0],
      extent: [-5, 5],
    };
    for (const [a, b] of [
      [p, p],
      [p, l],
      [l, p],
      [l, l],
      [l, axis],
      [axis, p],
    ] as const) {
      for (const f of [at(1e-6), at(-1e-6, 1 + 1e-6)])
        expect(measureAnchors(of('linear'), [a, anchorIn(f, b)])).toBeCloseTo(40, 4);
      expect(measureAnchors(of('linear'), [a, anchorIn(at(1e-4), b)])).toMatchObject({
        reason: 'The two references are not parallel',
      });
    }
  });

  it('aligned: from point to point', () => {
    expect(measureAnchors(of('aligned'), [point(0, 0, 0), point(3, 4, 0)])).toBe(5);
    expect(measureAnchors(of('aligned'), [line([0, 0, 0], [1, 0, 0]), point(3, 4, 0)])).toEqual({
      reason: 'The distance between these references could not be measured',
    });
  });

  it('angles: corners, crossing lines, faces, and the supplement', () => {
    const deg = (v: unknown) => Math.round(((v as number) * 180) / Math.PI);
    const a = line([0, 0, 0], [1, 0, 0]);
    const out = line([0, 0, 0], [-1, 1, 0]);
    expect(deg(measureAnchors(of('angle'), [a, out]))).toBe(135);
    expect(deg(measureAnchors(of('angle'), [a, line([5, 5, 0], [4, 6, 0])]))).toBe(45);
    // Edges of two components that touch are no corner: the angle between the lines.
    const refs = [{ path: ['A'] }, { path: ['B'] }];
    expect(deg(measureAnchors(of('angle', { refs }), [a, out]))).toBe(45);
    expect(deg(measureAnchors(of('angle', { measure: 'supplement' }), [a, out]))).toBe(45);
    const [up, side] = [plane([0, 0, 0], [0, 0, 1]), plane([0, 0, 0], [0, 1, -1])];
    expect(deg(measureAnchors(of('angle'), [up, side]))).toBe(135);
    expect(deg(measureAnchors(of('angle', {}, ['self', 'axis']), [up, side]))).toBe(45);
  });
});

it('anchorIn puts an anchor of a part where the part is', () => {
  const frame: Frame = { origin: [10, 0, 0], z: [1, 0, 0], x: [0, 1, 0] };
  expect(anchorIn(frame, point(1, 2, 3))).toEqual(point(13, 1, 2));
  expect(anchorIn(frame, circle([0, 0, 5], 4))).toMatchObject({
    center: [15, 0, 0],
    normal: [1, 0, 0],
    radius: 4,
  });
});
