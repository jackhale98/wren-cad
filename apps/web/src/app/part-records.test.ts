/** The cached shapes of parts: when they are kept, shown, stored and deleted (ADR-110). */
import type { Id, MeshBuffers, PartConnectors, PrimitiveFeature } from '@wren-cad/contracts';
import type { RecordCache } from '@wren-cad/io/browser';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Modeling, RegenLoop } from '../model/modeling';
import type { RegenView } from './state';
import { type Bench, edit, installBrowserGlobals, openTab, project } from './testing/bench';

beforeAll(installBrowserGlobals);
beforeAll(async () => {
  await import('./workbench');
}, 60_000);

const tabs: Bench[] = [];
const tab = async (id?: string) => {
  const wb = await openTab(id);
  tabs.push(wb);
  return wb;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const t of tabs.splice(0)) {
    clearTimeout(t.retryTimer);
    clearTimeout(t.adoptTimer);
    t.autosaver.cancel();
    t.dispose();
  }
});

const mesh = (size: number): MeshBuffers => ({
  positions: new Float32Array([0, 0, 0, size, 0, 0, 0, size, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  faceRanges: new Uint32Array([0, 1]),
  edgePositions: new Float32Array([0, 0, 0, size, 0, 0]),
  edgeRanges: new Uint32Array([0, 2]),
  faceNames: ['F1:face.top'],
  edgeNames: ['F1:edge'],
  bbox: { min: [0, 0, 0], max: [size, size, 0] },
});
const mass = { volume: 8, area: 24, centroid: [1, 1, 1] } as never;

let revision = 0;
/** What the engine answers for the open part of a tab, put on screen as `onRegen` does. */
function built(wb: Bench, size = 10, state: 'ok' | 'error' = 'ok'): RegenView {
  const view: RegenView = {
    source: 'live',
    quality: 'fine',
    doc: wb.config.resolved().doc,
    result: {
      partId: wb.part?.id ?? '',
      revision: ++revision,
      features: [{ featureId: 'X', state, durationMs: 1 } as never],
      bodies: [{ id: 'B1', shape: 7, mesh: mesh(size), massProperties: mass }],
      sketches: [],
      totalMs: 1,
      cache: { hits: 0, misses: 1 },
    },
  };
  wb.regen.set(view);
  wb.records.keep(view);
  return view;
}
/** An engine that reads mate geometry of whatever it built last. */
const engine = (wb: Bench) => {
  const connectors = vi.fn(async () => ({
    ok: true as const,
    value: { revision, bodies: [] } satisfies PartConnectors,
  }));
  wb.modeling = { port: { connectors } } as unknown as Modeling;
  return connectors;
};
const box = (id: Id, dx: string): PrimitiveFeature =>
  ({
    id,
    type: 'primitive',
    name: id,
    suppressed: false,
    shape: 'box',
    op: 'new',
    dx,
    dy: '10 mm',
    dz: '10 mm',
  }) as PrimitiveFeature;
/** A stored project whose part A reads `width` and Lid reads nothing, open in a tab. */
async function setup() {
  const { lib, id } = await project();
  const wb = await tab(id);
  const [a, lid] = wb.doc.parts.map((p) => p.id) as [Id, Id];
  wb.apply({ kind: 'addFeature', partId: a, feature: box('XA', 'width') });
  wb.apply({ kind: 'addFeature', partId: lid, feature: box('XL', '5 mm') });
  wb.commit();
  await wb.flushSave();
  return { lib, id, wb, a, lid };
}
const volume = (r: { bodies: { massProperties?: { volume: number } }[] } | null) =>
  r?.bodies[0]?.massProperties?.volume;

describe('the shape of a part', () => {
  it('is known at once, and in another session once stored', async () => {
    const { wb, id, a } = await setup();
    const connectors = engine(wb);
    built(wb);
    expect(wb.records.recall(wb.doc, a)?.bodies[0]?.mesh).toEqual(mesh(10));
    await wb.records.flush();
    expect(connectors).toHaveBeenCalledOnce();
    expect(wb.records.isStored(wb.doc, a)).toBe(true);

    const next = await tab(id);
    const record = await next.records.read(next.doc, a);
    expect(record?.bodies[0]?.mesh).toEqual(mesh(10));
    expect(record?.connectors).toEqual([]);
    expect(volume(record)).toBe(8);
  });

  it('is on screen when the project opens, until the engine has built the part', async () => {
    const { wb, id, a } = await setup();
    built(wb);
    await wb.records.flush();
    const next = await tab(id);
    const boot = vi.spyOn(next, 'ensureKernel');
    await vi.waitFor(() => expect(next.regen.get()?.source).toBe('cache'));
    expect(next.regen.get()?.result).toMatchObject({ partId: a, bodies: [{ id: 'B1', shape: 0 }] });
    expect(boot).not.toHaveBeenCalled(); // a phone stays a viewer
    const live = built(next);
    await next.showCached();
    expect(next.regen.get()).toBe(live);
  });

  it('is never shown for a part that is something else by now', async () => {
    const { wb, a, lid } = await setup();
    built(wb);
    await wb.records.flush();
    edit(wb, 'height', '99 mm'); // the part does not read it
    expect(await wb.records.read(wb.doc, a)).not.toBeNull();
    edit(wb, 'width', '41 mm');
    expect(await wb.records.read(wb.doc, a)).toBeNull();
    expect(await wb.records.read(wb.doc, lid)).toBeNull();
    wb.undo();
    wb.undo();
    expect(await wb.records.read(wb.doc, a)).not.toBeNull();
  });

  it('a part without one needs the kernel, and says so only after storage was asked', async () => {
    const { wb, a, lid } = await setup();
    built(wb);
    const boot = vi.spyOn(wb, 'ensureKernel');
    wb.openPart(lid);
    expect(boot).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce());
    wb.openPart(a); // in memory: shown in the same step
    expect(wb.regen.get()).toMatchObject({ source: 'cache', result: { partId: a } });
  });

  it('is stored again after an undo, and once when nothing changed', async () => {
    const { wb, a } = await setup();
    const connectors = engine(wb);
    built(wb, 10);
    await wb.records.flush();
    built(wb, 10); // the same part built again
    await wb.records.flush();
    expect(connectors).toHaveBeenCalledOnce();
    edit(wb, 'width', '41 mm');
    built(wb, 11);
    await wb.records.flush();
    wb.undo();
    expect(wb.records.isStored(wb.doc, a)).toBe(false);
    built(wb, 10);
    await wb.records.flush();
    expect(wb.records.isStored(wb.doc, a)).toBe(true);
    expect(connectors).toHaveBeenCalledTimes(3);
  });

  it('with a failed feature, or mate geometry of another revision, is replaced next time', async () => {
    const { wb, a } = await setup();
    const connectors = engine(wb);
    built(wb, 10, 'error');
    await wb.records.flush();
    expect(wb.records.isStored(wb.doc, a)).toBe(false);
    connectors.mockResolvedValueOnce({ ok: true, value: { revision: -5, bodies: [] } });
    built(wb);
    await wb.records.flush();
    expect(wb.records.recall(wb.doc, a)).not.toHaveProperty('connectors');
    expect(wb.records.isStored(wb.doc, a)).toBe(false);
    built(wb);
    await wb.records.flush();
    expect(wb.records.recall(wb.doc, a)).toHaveProperty('connectors');
    expect(wb.records.isStored(wb.doc, a)).toBe(true);
  });
});

describe('where shapes are kept', () => {
  it('not in the project: saving it writes the document alone', async () => {
    const { wb, lib, id } = await setup();
    built(wb);
    await wb.records.flush();
    edit(wb, 'height', '21 mm');
    await wb.flushSave();
    expect([...(await lib.open(id)).cache.keys()]).toEqual([]);
  });

  it('a project that is not in the library yet: after its first save', async () => {
    const wb = await tab();
    const id = wb.doc.meta.id ?? '';
    const partId = wb.part?.id ?? '';
    wb.apply({ kind: 'addFeature', partId, feature: box('XA', '1 mm') });
    wb.commit();
    wb.autosaver.cancel();
    built(wb);
    await wb.records.flush();
    expect(wb.records.isStored(wb.doc, partId)).toBe(false);
    const schedule = vi.spyOn(wb.records, 'schedule');
    await wb.saveToLibrary(wb.doc);
    expect(schedule).toHaveBeenCalled();
    await wb.records.flush();
    const next = await tab(id);
    expect(await next.records.read(next.doc, partId)).not.toBeNull();
  });

  it('goes with the project: deleted here, or in a tab that could not follow', async () => {
    const one = await setup();
    const two = await setup();
    for (const { wb } of [one, two]) {
      built(wb);
      await wb.records.flush();
    }
    const [docOne, docTwo] = [one.wb.doc, two.wb.doc];
    await one.wb.deleteFromLibrary(one.id);
    await two.lib.remove(two.id); // storage lost its entry without the app
    const fresh = await tab();
    expect(await fresh.records.read(docOne, one.a)).toBeNull();
    expect(await fresh.records.read(docTwo, two.a)).not.toBeNull();
    const three = await setup();
    built(three.wb);
    await three.wb.records.flush();
    const later = await tab();
    expect(await later.records.read(docTwo, two.a)).toBeNull();
    expect(await later.records.read(three.wb.doc, three.a)).not.toBeNull();
  });

  it('makes room when a project cannot be saved for lack of space', async () => {
    const { wb, a, id } = await setup();
    built(wb);
    await wb.records.flush();
    const lib = await wb.library();
    if (!lib) throw new Error('no library');
    const full = Object.assign(new Error('full'), { code: 'quota' });
    vi.spyOn(lib, 'save').mockRejectedValueOnce(full);
    edit(wb, 'height', '22 mm');
    await wb.flushSave();
    expect(wb.saveProblem.get()).toBeNull();
    expect((await lib.open(id)).doc.params[1]?.expr).toBe('22 mm');
    const next = await tab(id);
    expect(await next.records.read(next.doc, a)).toBeNull();
    // Nothing left to give up: the problem is shown.
    vi.spyOn(lib, 'save').mockRejectedValue(full);
    edit(wb, 'height', '23 mm');
    await wb.flushSave().catch(() => undefined);
    expect(wb.saveProblem.get()).toBe('full');
  });

  it('neither a delete nor a save waits for a part that is still being built', async () => {
    const { wb, id, a } = await setup();
    const { doc } = wb;
    built(wb);
    const busy = { whenIdle: () => new Promise<void>(() => {}), request() {}, forget() {} };
    wb.loop = { ...busy, dispose() {} } as unknown as RegenLoop;
    void wb.records.flush(); // stays with the engine for ever
    await new Promise((r) => setTimeout(r, 20));
    expect(await wb.records.makeRoom()).toBe(false);
    await wb.deleteFromLibrary(id);
    expect(await wb.records.read(doc, a)).toBeNull();
  });

  it('storage that fails is no reason not to open a project', async () => {
    const { wb, id } = await setup();
    built(wb);
    await wb.records.flush();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const next = await tab();
    const get = () => Promise.reject(new Error('broken'));
    vi.spyOn(next.records, 'open').mockResolvedValue({ get } as unknown as RecordCache);
    const boot = vi.spyOn(next, 'ensureKernel');
    await next.openFromLibrary(id);
    expect(next.doc.meta.id).toBe(id);
    await vi.waitFor(() => expect(boot).toHaveBeenCalled());
  });

  it('travels in a .wrencad file, for every part and also into a copy', async () => {
    const { wb, a, lid } = await setup();
    built(wb);
    wb.openPart(lid);
    built(wb, 5);
    const files = await wb.records.files(wb.doc);
    expect([...files.keys()].sort()).toEqual([`parts/${a}.bin`, `parts/${lid}.bin`].sort());

    const { fromWrenBytes, toWrenBytes } = await import('../doc/library');
    const other = await tab();
    const doc = { ...wb.doc, params: wb.doc.params.map((p) => ({ ...p })) };
    doc.params[1] = { ...(doc.params[1] as (typeof doc.params)[0]), expr: '1 mm' };
    await other.openProject(fromWrenBytes(toWrenBytes(doc, undefined, files)));
    expect(other.doc.meta.id).not.toBe(wb.doc.meta.id); // another version: opened as a copy
    expect(other.records.recall(other.doc, a)?.bodies[0]?.mesh).toEqual(mesh(10));
    expect(other.records.recall(other.doc, lid)?.bodies[0]?.mesh).toEqual(mesh(5));
    expect(other.regen.get()).toMatchObject({ source: 'cache', result: { partId: a } });
  });
});
