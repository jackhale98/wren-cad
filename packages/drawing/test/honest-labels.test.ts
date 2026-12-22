/**
 * What a drawing prints is what the model says, or it is flagged (audit 2.2 to 2.9): tolerances
 * that do not evaluate, values that differ from the geometry, unknown depths, chamfer texts.
 */

import type {
  Annotation,
  AnnotationAnchor,
  AnnotationPlacement,
  AnnotationResolution,
  Expr,
} from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import type { HoleCalloutData } from '../src/annotation';
import type { FeatureCalloutData } from '../src/placement';
import { buildDrawing } from '../src/sheet';
import { drawing, evalLength, evaluate, PART_BOUNDS } from './fixtures';

const wall = (x: number, n: number): AnnotationAnchor => ({
  kind: 'plane',
  origin: [x, 0, 0],
  normal: [n, 0, 0],
  outline: [
    [x, 0, 0],
    [x, 60, 0],
    [x, 60, 40],
    [x, 0, 40],
  ],
});
const evaluateAnnotation = (e: Expr, k: 'length' | 'angle') =>
  e === 'gone' ? undefined : k === 'angle' ? evaluate(e, 'angle') : evalLength(e);

function show(
  annotation: Annotation,
  layout: AnnotationPlacement['layout'],
  res: Partial<AnnotationResolution>,
  features?: FeatureCalloutData,
) {
  const d = drawing({
    placements: [{ id: 'p', viewId: 'V1', annotationId: annotation.id, layout }],
  });
  const b = buildDrawing({
    drawing: d,
    annotations: [annotation],
    configurationIds: new Set(),
    bounds: PART_BOUNDS,
    evaluate,
    evaluateAnnotation,
    projections: new Map(),
    resolutions: () =>
      new Map([[annotation.id, { annotationId: annotation.id, state: 'ok' as const, ...res }]]),
    annotationIssues: () => [],
    titleBlock: (_s, index, count) => ({
      title: 't',
      partNumber: 'p',
      projection: 'first',
      units: 'mm',
      standard: d.standard,
      sheet: { index, count },
    }),
    ...(features ? { features } : {}),
  });
  const placed = b.placed[0];
  return {
    text: (placed?.items ?? []).flatMap((i) => (i.kind === 'text' ? [i.text] : [])).join(' '),
    attention: placed?.attention,
    list: b.attention.map((e) => `${e.severity}: ${e.message}`),
  };
}

const lane: AnnotationPlacement['layout'] = { kind: 'lane', side: 'bottom', lane: 0 };
const leader: AnnotationPlacement['layout'] = {
  kind: 'leader',
  attach: { kind: 'ref', index: 0 },
  text: [20, 20],
};
const width = (over: object = {}): Annotation =>
  ({
    id: 'A',
    kind: 'linear',
    origin: { kind: 'model' },
    refs: [
      { name: 'a', kind: 'face' },
      { name: 'b', kind: 'face' },
    ],
    direction: [1, 0, 0],
    ...over,
  }) as Annotation;
const at = (x: number) => ({ anchors: [wall(0, -1), wall(x, 1)] });

describe('tolerances', () => {
  it('one that does not evaluate prints ? and is listed, never dropped', () => {
    const r = show(width({ tolerance: { kind: 'symmetric', value: 'gone' } }), lane, {
      value: 20,
      measured: 20,
      ...at(20),
    });
    expect(r.text).toBe('20 ±?');
    expect(r.attention).toBe(true);
    expect(r.list).toEqual([
      'attention: Linear dimension: its tolerance can’t be worked out, so ? is shown',
    ]);
  });

  it('a zone keeps its micrometres; one that does not evaluate is listed', () => {
    const frame = (value: string) =>
      ({
        id: 'G',
        kind: 'geometricTolerance',
        origin: { kind: 'model' },
        refs: [{ name: 'a', kind: 'face' }],
        characteristic: 'flatness',
        zone: { value },
      }) as Annotation;
    expect(show(frame('0.005 mm'), leader, at(20)).text).toBe('0.005');
    expect(show(frame('0.004 mm'), leader, at(20)).text).toBe('0.004');
    const bad = show(frame('gone'), leader, at(20));
    expect(bad.attention).toBe(true);
    expect(bad.list[0]).toContain('its tolerance zone can’t be worked out');
  });
});

describe('values that differ from the model', () => {
  it('a stated 25 on 24.6 is listed with both numbers; float noise is not', () => {
    const r = show(width({ nominal: '25 mm' }), lane, { value: 25, measured: 24.6, ...at(24.6) });
    expect(r.text).toBe('25');
    expect(r.attention).toBe(true);
    expect(r.list).toEqual([
      'attention: Linear dimension: it says 25 mm, but the model measures 24.6 mm',
    ]);
    const noise = show(width({ nominal: '25 mm' }), lane, {
      value: 25,
      measured: 25 + 1e-7,
      ...at(25),
    });
    expect(noise.attention).toBe(false);
    expect(noise.list).toEqual([]);
  });
});

describe('chamfers', () => {
  const chamfer = (over: object = {}) =>
    ({
      id: 'C',
      kind: 'chamfer',
      origin: { kind: 'model' },
      form: 'distanceAngle',
      refs: [{ name: 'c', kind: 'face' }],
      ...over,
    }) as Annotation;
  const features: FeatureCalloutData = {
    hole: () => undefined,
    chamfer: () => ({ distance: 2, angle: Math.PI / 4 }),
  };
  it('print the count, the text before and after, and the tolerance', () => {
    const r = show(
      chamfer({
        text: { count: true, prefix: 'P ', suffix: 'TYP' },
        tolerance: { kind: 'symmetric', value: '0.1 mm' },
      }),
      leader,
      { value: 2, count: 4, ...at(20) },
      features,
    );
    expect(r.text).toBe('4× P 2 ±0.1 × 45° TYP');
    expect(r.attention).toBe(false);
  });
  it('without its angle it is listed', () => {
    const r = show(chamfer(), leader, { value: 2, ...at(20) });
    expect(r.text).toBe('2 × ?');
    expect(r.attention).toBe(true);
    expect(r.list[0]).toContain('its size can’t be worked out');
    const two = show(chamfer({ form: 'twoDistances' }), leader, { value: 2, ...at(20) });
    expect(two.text).toBe('2 × ?');
    expect(two.attention).toBe(true);
  });
});

describe('hole callouts', () => {
  const callout = (over: object = {}) =>
    ({
      id: 'H',
      kind: 'holeCallout',
      origin: { kind: 'model' },
      refs: [{ name: 'h', kind: 'face' }],
      source: { kind: 'feature', featureId: 'F' },
      ...over,
    }) as Annotation;
  const with_ = (data: HoleCalloutData | undefined): FeatureCalloutData => ({ hole: () => data });
  const res = { value: 6.6, measured: 6.6, ...at(20) };

  it('an unknown depth prints ? and is listed, never THRU', () => {
    const data: HoleCalloutData = { count: 1, kind: 'simple', diameter: 6.6, depth: 'unknown' };
    const r = show(callout(), leader, res, with_(data));
    expect(r.text).toContain('?');
    expect(r.text).not.toContain('THRU');
    expect(r.attention).toBe(true);
    expect(r.list[0]).toContain('the hole’s depth can’t be worked out');
    // Not shown, so nothing is unknown on the sheet.
    const off = show(callout({ show: { depth: false } }), leader, res, with_(data));
    expect(off.text).toBe('Ø6.6');
    expect(off.attention).toBe(false);
  });
  it('a size or a tolerance that does not evaluate is listed', () => {
    expect(show(callout(), leader, res, with_(undefined)).list[0]).toContain('the hole’s size');
    const r = show(
      callout({ tolerance: { kind: 'symmetric', value: 'gone' } }),
      leader,
      res,
      with_({ count: 1, kind: 'simple', diameter: 6.6, depth: 'thru' }),
    );
    expect(r.text).toBe('Ø6.6 ±? THRU');
    expect(r.attention).toBe(true);
  });
});
