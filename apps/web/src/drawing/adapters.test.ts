import type {
  Annotation,
  AnnotationResolution,
  ComposedShape,
  Frame,
  ShapeForDrawing,
  ViewProjection,
  ViewProjectionRequest,
} from '@wren-cad/contracts';
import { describe, expect, it, vi } from 'vitest';
import { attentionRows, valueText, withLastValues } from './adapters';
import { createDrawingKernel, drawingKernelOver } from './kernel';
import { type Built, partAccess } from './pipeline';

const dim = (kind: Annotation['kind'], extra: object = {}) =>
  ({ id: 'A', kind, origin: { kind: 'model' }, refs: [], ...extra }) as Annotation;
const res = (over: Partial<AnnotationResolution>): AnnotationResolution => ({
  annotationId: 'A',
  state: 'ok',
  ...over,
});

describe('the value a resolution shows (trap T1)', () => {
  it('formats lengths, diameters, radii and angles', () => {
    expect(valueText(dim('linear'), res({ value: 80 }))).toBe('80 mm');
    expect(valueText(dim('diameter'), res({ value: 6 }))).toBe('Ø6 mm');
    expect(valueText(dim('radius'), res({ value: 2.5 }))).toBe('R2.5 mm');
    expect(valueText(dim('angle'), res({ value: Math.PI / 2 }))).toBe('90°');
    expect(valueText(dim('linear'), res({ value: 12.3456789 }))).toBe('12.346 mm');
  });

  it('is nothing for anything that needs attention or is suppressed, even if a value is present', () => {
    expect(valueText(dim('linear'), res({ state: 'needsAttention', value: 80 }))).toBeUndefined();
    expect(valueText(dim('linear'), res({ state: 'suppressed', value: 80 }))).toBeUndefined();
    expect(valueText(dim('linear'), undefined)).toBeUndefined();
    expect(valueText(dim('linear'), res({}))).toBeUndefined();
    // Frames, datums and notes carry no number.
    expect(valueText(dim('datumFeature'), res({ value: 1 }))).toBeUndefined();
  });
});

describe('needs attention rows', () => {
  it('merge the entries of one annotation into one row, the worst severity first, and flag reattach', () => {
    const part = {
      id: 'P',
      name: 'Pillow block',
      annotations: [dim('linear')],
      configurations: [],
      features: [{ id: 'F', name: 'Fillet 1' }],
    };
    const main = {
      doc: { parts: [part] },
      result: { features: [{ featureId: 'F', state: 'error' }] },
      resolutions: new Map([['A', res({ state: 'needsAttention' })]]),
    };
    const b = {
      kind: 'part',
      part,
      main,
      ...partAccess({ views: [] } as never, part as never, main as never, new Map()),
      lastValues: new Map([['A', '120 mm']]),
      drawing: { sheets: [{ id: 'S', name: 'Sheet 1' }], views: [] },
      build: {
        attention: [
          {
            key: 'placement:P:issue:0',
            severity: 'warning',
            subject: { kind: 'annotation', annotationId: 'A', placementId: 'P' },
            sheetId: 'S',
            zone: 'B2',
            message: 'Linear dimension: its geometry could not be found',
            issue: { kind: 'anchorsMissing' },
          },
          {
            key: 'placement:P:resolution',
            severity: 'attention',
            subject: { kind: 'annotation', annotationId: 'A', placementId: 'P' },
            sheetId: 'S',
            zone: 'B2',
            message: 'Linear dimension: a reference no longer resolves',
            unresolved: [{ path: '/refs/0', reason: 'gone' }],
          },
          {
            key: 'drawing:subject',
            severity: 'info',
            subject: { kind: 'drawing' },
            message: 'Note',
          },
        ],
      },
    } as unknown as Built;
    const rows = attentionRows(b);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      severity: 'attention',
      zone: 'B2',
      reattachable: true,
      title: 'linear dimension, was 120 mm',
    });
    // The dimension's name is the title's, once; and why it is lost, from the part's features.
    expect(rows[0]?.message).toBe(
      'Its geometry could not be found. Fillet 1 in Pillow block failed',
    );
    expect(rows[1]).not.toHaveProperty('reattachable');
  });
});

describe('what a dimension last said', () => {
  const built = (value?: number, id = 'D') =>
    ({
      kind: 'part',
      drawing: { id },
      part: { annotations: [dim('diameter')] },
      resolutionsIn: () =>
        new Map([['A', value === undefined ? res({ state: 'needsAttention' }) : res({ value })]]),
      modelAt: () => undefined,
    }) as unknown as Built;
  const said = (b: Built) => (b.kind === 'part' ? b.lastValues?.get('A') : undefined);

  it('is kept while the dimension has no value, in the same drawing only', () => {
    const first = withLastValues(built(40), null);
    expect(said(first)).toBe('Ø40 mm');
    const lost = withLastValues(built(), first);
    expect(said(lost)).toBe('Ø40 mm');
    expect(said(withLastValues(built(42), lost))).toBe('Ø42 mm');
    expect(said(withLastValues(built(undefined, 'other'), first))).toBeUndefined();
  });
});

describe('the drawing kernel wrapper', () => {
  const shape: ShapeForDrawing = {
    key: 'k1',
    brep: new Uint8Array(),
    edgeNames: [],
    faceNames: [],
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  };
  const request = (extra: Partial<ViewProjectionRequest> = {}): ViewProjectionRequest => ({
    shapeKey: 'k1',
    frame: { x: [1, 0, 0], y: [0, 0, 1] },
    quality: 'draft',
    hidden: false,
    smooth: false,
    ...extra,
  });
  const projection: ViewProjection = {
    key: 'p',
    curves: [],
    bounds: { min: [0, 0], max: [1, 1] },
    ms: 1,
  };

  type Api = Parameters<typeof drawingKernelOver>[0];
  const kernelOver = (
    api: Omit<Api, 'composeShape'> & Partial<Api>,
    options: Parameters<typeof drawingKernelOver>[1] = { dispose: () => {} },
  ) =>
    drawingKernelOver(
      { composeShape: vi.fn(async () => ({ ok: true as const })), ...api },
      options,
    );

  it('loads a shape once and caches projections by request', async () => {
    const api = {
      loadShape: vi.fn(async () => ({ ok: true as const })),
      project: vi.fn(async () => ({ ok: true as const, value: projection })),
    };
    const k = kernelOver(api, { dispose: () => {} });
    await Promise.all([k.project(shape, request()), k.project(shape, request({ hidden: true }))]);
    await k.project(shape, request());
    expect(api.loadShape).toHaveBeenCalledTimes(1);
    expect(api.project).toHaveBeenCalledTimes(2); // the repeated request came from the cache
  });

  it('a draft of a view whose exact edges are cached gets the exact ones (no polylines on release)', async () => {
    const exact = { ...projection, key: 'exact' };
    const api = {
      loadShape: vi.fn(async () => ({ ok: true as const })),
      project: vi.fn(async (r: ViewProjectionRequest) => ({
        ok: true as const,
        value: r.quality === 'exact' ? exact : projection,
      })),
    };
    const k = kernelOver(api, { dispose: () => {} });
    // Before the exact edges exist, a draft is a draft.
    expect(await k.project(shape, request())).toEqual({ ok: true, value: projection });
    await k.project(shape, request({ quality: 'exact' }));
    expect(await k.project(shape, request())).toEqual({ ok: true, value: exact });
    // Another view (here: with hidden lines) is still drawn as asked.
    expect(await k.project(shape, request({ hidden: true }))).toEqual({
      ok: true,
      value: projection,
    });
    expect(api.project).toHaveBeenCalledTimes(3);
  });

  it('sends a transferred copy of the BREP and keeps its own, so an evicted shape can load again', async () => {
    const sent: Uint8Array[] = [];
    const api = {
      loadShape: vi.fn(async (s: ShapeForDrawing) => {
        sent.push(s.brep);
        return { ok: true as const };
      }),
      project: vi.fn(async () => ({ ok: true as const, value: projection })),
    };
    const own = { ...shape, brep: new Uint8Array([1, 2, 3, 4]) };
    const k = kernelOver(api, { transfer: true, dispose: () => {} });
    await k.project(own, request());
    expect(sent[0]).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(sent[0]?.buffer).not.toBe(own.brep.buffer);
    expect(own.brep.byteLength).toBe(4);
  });

  it('a lost worker answers what is in flight, and the next request gets a new one', async () => {
    // A worker that never answers, as one that is gone or whose script did not load.
    const workers: (EventTarget & { terminate(): void })[] = [];
    const spawn = () => {
      const w = Object.assign(new EventTarget(), { postMessage: vi.fn(), terminate: vi.fn() });
      workers.push(w);
      return w as unknown as Worker;
    };
    const k = createDrawingKernel(spawn);
    const a = k.project(shape, request());
    const b = k.project(shape, request({ hidden: true }));
    workers[0]?.dispatchEvent(new Event('error'));
    for (const r of [await a, await b])
      expect(r).toMatchObject({ ok: false, error: { message: 'The drawing kernel stopped.' } });
    expect(workers[0]?.terminate).toHaveBeenCalled();

    const c = k.project(shape, request());
    expect(workers).toHaveLength(2);
    k.dispose();
    expect(await c).toMatchObject({ ok: false });
    expect(workers[1]?.terminate).toHaveBeenCalled();
    expect(await k.project(shape, request())).toMatchObject({ ok: false });
    expect(workers).toHaveLength(2);
  });

  it('loads the shape again when the worker has dropped it, and gives up on a refused load', async () => {
    let evicted = true;
    const api = {
      loadShape: vi.fn(async () => ({ ok: true as const })),
      project: vi.fn(async () => {
        if (evicted) {
          evicted = false;
          return {
            ok: false as const,
            error: { code: 'INVALID_HANDLE' as const, message: 'gone' },
          };
        }
        return { ok: true as const, value: projection };
      }),
    };
    const k = kernelOver(api, { dispose: () => {} });
    const r = await k.project(shape, request());
    expect(r.ok).toBe(true);
    expect(api.loadShape).toHaveBeenCalledTimes(2);
    const refused = kernelOver(
      {
        loadShape: async () => ({
          ok: false as const,
          error: { code: 'UNSUPPORTED_FEATURE' as const, message: 'no' },
        }),
        project: vi.fn(),
      },
      { dispose: () => {} },
    );
    expect(await refused.project(shape, request())).toMatchObject({
      ok: false,
      error: { code: 'UNSUPPORTED_FEATURE' },
    });
  });

  describe('several placed parts drawn as one', () => {
    const at = (x: number): Frame => ({ origin: [x, 0, 0], z: [0, 0, 1], x: [1, 0, 0] });
    const lid = { ...shape, key: 'k2' };
    const composition = {
      shape: {
        key: 'both',
        parts: [
          { shapeKey: 'k1', path: ['i1'], placement: at(0) },
          { shapeKey: 'k2', path: ['i2'], placement: at(20) },
        ],
        bounds: shape.bounds,
      },
      parts: [shape, lid],
    };
    /** A worker that drops what `evict` names. */
    const worker = () => {
      const has = new Set<string>();
      const log: string[] = [];
      const gone = { ok: false as const, error: { code: 'INVALID_HANDLE' as const, message: 'x' } };
      return {
        log,
        evict: (...keys: string[]) => keys.forEach((k) => void has.delete(k)),
        api: {
          loadShape: async (s: ShapeForDrawing) => {
            log.push(`load ${s.key}`);
            has.add(s.key);
            return { ok: true as const };
          },
          composeShape: async (s: ComposedShape) => {
            const missing = s.parts.map((p) => p.shapeKey).filter((k) => !has.has(k));
            log.push(`compose${missing.length > 0 ? ` without ${missing}` : ''}`);
            if (missing.length > 0) return { ...gone, missing };
            has.add(s.key);
            return { ok: true as const };
          },
          project: async (r: ViewProjectionRequest) => {
            if (!has.has(r.shapeKey)) return gone;
            return { ok: true as const, value: projection };
          },
        },
      };
    };
    const both = (extra: Partial<ViewProjectionRequest> = {}) =>
      request({ shapeKey: 'both', ...extra });

    it('loads each part once and composes them once', async () => {
      const w = worker();
      const k = kernelOver(w.api);
      const views = [both(), both({ hidden: true }), both({ smooth: true })];
      const r = await Promise.all(views.map((v) => k.project(composition, v)));
      expect(r.every((x) => x.ok)).toBe(true);
      expect(w.log).toEqual(['load k1', 'load k2', 'compose']);
    });

    it('loads again what the worker has dropped, and only that', async () => {
      const w = worker();
      const k = kernelOver(w.api);
      await k.project(composition, both());
      w.evict('both', 'k2');
      w.log.length = 0;
      expect((await k.project(composition, both({ hidden: true }))).ok).toBe(true);
      expect(w.log).toEqual(['compose without k2', 'load k2', 'compose']);
    });

    it('gives up when a part cannot be loaded', async () => {
      const w = worker();
      const error = { code: 'UNSUPPORTED_FEATURE' as const, message: 'no' };
      const loadShape = async (s: ShapeForDrawing) =>
        s.key === 'k2' ? { ok: false as const, error } : { ok: true as const };
      const k = kernelOver({ ...w.api, loadShape });
      expect(await k.project(composition, both())).toEqual({ ok: false, error });
      expect(w.log).toEqual([]);
    });
  });
});
