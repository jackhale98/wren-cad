/**
 * The real pipeline (`runPipeline`), from features to the texts on the sheet (audit 2.1, 2.3 and
 * 2.8): hole callouts with radians, overrides and depths, and views of other configurations.
 */

import type { AnnotationResolution, HoleFeature, WrenDoc } from '@wren-cad/contracts';
import { newDoc } from '@wren-cad/document';
import { beforeAll, describe, expect, it } from 'vitest';
import { ensureDrawingSupport } from '../doc/drawing-support';
import type { ConfigData, ConfigDataSource } from './config-data';
import type { DrawingKernel } from './kernel';
import { newDrawing } from './model';
import { runPipeline, viewData } from './pipeline';

beforeAll(() => ensureDrawingSupport());

const hole = (over: Partial<HoleFeature> = {}) =>
  ({
    id: 'H',
    type: 'hole',
    name: 'Hole',
    points: [],
    face: { name: 'x', kind: 'face' },
    standard: 'ISO',
    kind: 'simple',
    size: 'M6',
    fit: 'normal',
    end: { kind: 'throughAll' },
    ...over,
  }) as HoleFeature;

/** A document with one hole, its callout in two top views; the second shows configuration C1. */
function makeDoc(f: object, views = 1): WrenDoc {
  const drawing = newDrawing({
    id: 'D',
    sheetId: 'S1',
    name: 'd',
    subject: { kind: 'part', partId: 'P' },
    defaults: {
      standard: { family: 'iso', gps: 'ISO 1101:2017', surfaceFinish: 'ISO 21920-1:2021' },
      projection: 'first',
    },
    scale: 1,
  } as Parameters<typeof newDrawing>[0]);
  drawing.views = Array.from({ length: views }, (_, i) => ({
    id: `V${i}`,
    sheetId: 'S1',
    kind: 'base' as const,
    orientation: { kind: 'named' as const, name: 'top' as const },
    layout: { kind: 'free' as const, position: [150, 150] as [number, number] },
    ...(i === 1 ? { configurationId: 'C1' } : {}),
  }));
  drawing.placements = drawing.views.map((v) => ({
    id: `p${v.id}`,
    viewId: v.id,
    annotationId: 'A',
    layout: { kind: 'leader', attach: { kind: 'ref', index: 0 }, text: [10, 8] },
  }));
  return {
    ...newDoc(),
    parts: [
      {
        id: 'P',
        name: 'Part',
        features: [f],
        configurations: [{ id: 'C1', name: 'Large' }],
        annotations: [
          {
            id: 'A',
            kind: 'holeCallout',
            origin: { kind: 'model' },
            refs: [],
            source: { kind: 'feature', featureId: 'H' },
          },
        ],
      },
    ],
    drawings: [drawing],
  } as unknown as WrenDoc;
}

const dataOf = (doc: WrenDoc, length: number, key: string): ConfigData =>
  ({
    configId: null,
    doc,
    result: { bodies: [], sketches: [] },
    resolutions: new Map<string, AnnotationResolution>([
      [
        'A',
        {
          annotationId: 'A',
          state: 'ok',
          value: 6.6,
          instances: [{ name: 'x', kind: 'face' }],
          anchors: [{ kind: 'circle', center: [10, 10, 5], normal: [0, 0, 1], radius: 3.3 }],
        } as AnnotationResolution,
      ],
    ]),
    shape: { key, bounds: { min: [0, 0, 0], max: [length, 40, 5] } },
    construction: [],
  }) as unknown as ConfigData;

const projected: string[] = [];
const kernel = {
  project: async (_s: unknown, r: { shapeKey: string }) => {
    projected.push(r.shapeKey);
    return {
      ok: true,
      value: { key: 'k', curves: [], bounds: { min: [0, 0], max: [1, 1] }, ms: 1 },
    };
  },
} as unknown as DrawingKernel;

async function build(doc: WrenDoc, other?: Awaited<ReturnType<ConfigDataSource['get']>>) {
  projected.length = 0;
  const source = {
    get: async (id: string | null) =>
      id === 'C1' ? other : { ok: true, data: dataOf(doc, 60, 'main') },
  } as unknown as ConfigDataSource;
  return runPipeline(doc, 'D', source, kernel);
}
async function callout(f: object) {
  const r = await build(makeDoc(f));
  if (r.kind !== 'ok') throw new Error(r.kind);
  const p = r.built.build.placed[0];
  return {
    texts: (p?.items ?? []).flatMap((i) => (i.kind === 'text' ? [i.text] : [])).join('|'),
    attention: p?.attention,
    list: r.built.build.attention.map((e) => e.message),
  };
}

describe('hole callouts through the pipeline', () => {
  it('a countersink prints its angle in degrees (radians in the data)', async () => {
    const r = await callout(hole({ kind: 'countersink' }));
    expect(r.texts).toMatch(/× 90°/);
    expect(r.attention).toBe(false);
  });
  it('prints the feature’s own counterbore and countersink, not the table’s', async () => {
    const cs = await callout(
      hole({ kind: 'countersink', countersink: { diameter: '14 mm', angle: '82 deg' } }),
    );
    expect(cs.texts).toContain('Ø14 × 82°');
    const cb = await callout(
      hole({ kind: 'counterbore', counterbore: { diameter: '14.5 mm', depth: '9.5 mm' } }),
    );
    expect(cb.texts).toContain('Ø14.5');
    expect(cb.texts).toContain('9.5');
  });
  it('an override that does not evaluate is flagged, never the table’s number', async () => {
    const r = await callout(hole({ kind: 'counterbore', counterbore: { diameter: 'gone' } }));
    expect(r.texts).not.toContain('Ø');
    expect(r.attention).toBe(true);
    expect(r.list.join()).toContain('the hole’s size');
  });
  it('the drill depth and the thread depth are separate numbers', async () => {
    const r = await callout(
      hole({ kind: 'tapped', end: { kind: 'blind', depth: '20 mm' }, thread: { depth: '12 mm' } }),
    );
    const [thread, drill] = [r.texts.indexOf('12'), r.texts.indexOf('20')];
    expect(r.texts.startsWith('M6')).toBe(true);
    expect(thread).toBeGreaterThan(0);
    expect(drill).toBeGreaterThan(r.texts.indexOf('Ø'));
    expect(thread).toBeLessThan(r.texts.indexOf('Ø'));
  });
  it('a hole up to a face prints ? and is flagged, never THRU', async () => {
    const r = await callout(hole({ end: { kind: 'upTo', target: { name: 'f', kind: 'face' } } }));
    expect(r.texts).not.toContain('THRU');
    expect(r.texts).toContain('?');
    expect(r.attention).toBe(true);
    expect((await callout(hole())).texts).toContain('THRU');
  });
  it('a cosmetic thread prints its size and length', async () => {
    const r = await callout({
      id: 'H',
      type: 'thread',
      name: 'Thread',
      face: { name: 'x', kind: 'face' },
      standard: 'ISO',
      size: 'M8',
      length: '15 mm',
    });
    expect(r.texts).toMatch(/^M8.*15/);
    expect(r.attention).toBe(false);
  });
});

describe('a view of another configuration', () => {
  it('has that configuration’s numbers and box', async () => {
    const doc = makeDoc(hole(), 2);
    const large = structuredClone(doc);
    (large.parts[0] as { features: unknown[] }).features = [hole({ size: 'M8' })];
    const r = await build(doc, { ok: true, data: dataOf(large, 200, 'large') });
    if (r.kind !== 'ok') throw new Error(r.kind);
    const text = (id: string) =>
      r.built.build.placed
        .find((p) => p.viewId === id)
        ?.items.flatMap((i) => (i.kind === 'text' ? [i.text] : []))
        .join('');
    expect(text('V0')).toContain('Ø6.6');
    expect(text('V1')).toContain('Ø9');
    const box = (id: string) => {
      const v = r.built.build.views.get(id);
      return v?.ok ? v.bounds.max[0] - v.bounds.min[0] : 0;
    };
    expect(box('V0')).toBeCloseTo(60, 9);
    expect(box('V1')).toBeCloseTo(200, 9);
    expect(viewData(r.built, 'V1')?.shape.key).toBe('large');
  });
  it('that cannot be built is never drawn from the drawing’s own', async () => {
    const doc = makeDoc(hole(), 2);
    const r = await build(doc, { ok: false, reason: 'error', message: 'It failed' });
    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(projected).toEqual(['main']);
    expect(r.built.problems).toEqual([{ viewId: 'V1', message: 'It failed' }]);
    // Not exact, so export says why instead of writing it.
    expect(r.built.quality).toBe('draft');
    expect((await build(doc, { ok: false, reason: 'pending' })).kind).toBe('pending');
  });
});
