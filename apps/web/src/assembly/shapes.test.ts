import type { Id, MassProperties, PartConnectors, RegenResult, Result } from '@wren-cad/contracts';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Bench, installBrowserGlobals } from '../app/testing/bench';
import { AssemblyShapes, geometryIn, type PartUse } from './shapes';
import { assemblyBench, CUBE, cubeMass, cubeRecord, LID } from './testing';

beforeAll(installBrowserGlobals);
beforeAll(async () => {
  await import('../app/workbench');
}, 60_000);

let wb: Bench;
let shapes: AssemblyShapes;
let changes: number;
beforeEach(async () => {
  const b = await assemblyBench();
  wb = b.wb;
  wb.leaveAssembly();
  // Another size than the shapes that are known: both have to be built.
  for (const [i, partId] of [CUBE, LID].entries()) resize(partId, `${20 + i} mm`);
  changes = 0;
  shapes = new AssemblyShapes(wb, () => changes++);
});
afterEach(() => {
  vi.restoreAllMocks();
  shapes.dispose();
  wb.autosaver.cancel();
  wb.dispose();
});

function resize(partId: Id, dx: string) {
  const old = wb.doc.parts.find((p) => p.id === partId)?.features[0];
  if (!old) throw new Error('no such part');
  const feature = { ...old, dx } as never;
  expect(wb.apply({ kind: 'updateFeature', partId, featureId: old.id, feature })).toBe(true);
  wb.commit();
}

const use = (partId: Id, configurationId: Id | null = null): PartUse => ({
  partId,
  configurationId,
});
const settled = () => vi.waitFor(() => expect(shapes.settled).toBe(true));
const weighed = () =>
  vi.waitFor(() =>
    expect(shapes.settled && !shapes.all().some((s) => shapes.lacksMass(s))).toBe(true),
  );
const states = () => shapes.all().map((s) => [s.partId, s.state]);

/** An engine that answers with a cube; `during` runs while it builds. */
function engine(during?: (partId: Id) => void | Promise<void>) {
  let revision = 0;
  let running = 0;
  const port = {
    regenerate: vi.fn(async ({ partId }: { partId: Id; slot?: string }) => {
      expect(++running, 'one part at a time').toBe(1);
      await during?.(partId);
      running--;
      const { bodies } = cubeRecord(wb.doc, partId);
      return { revision: ++revision, features: [], bodies, sketches: [] } as unknown as RegenResult;
    }),
    connectors: vi.fn(
      async (partId: Id): Promise<{ ok: true; value: PartConnectors } | { ok: false }> => ({
        ok: true,
        value: { revision, bodies: cubeRecord(wb.doc, partId).connectors ?? [] },
      }),
    ),
    closePart: vi.fn(async () => undefined),
    massProperties: vi.fn(
      async (_shape: number, density?: number): Promise<Result<MassProperties>> => ({
        ok: true,
        value: cubeMass(density && density * 1000),
      }),
    ),
  };
  wb.boot = { modeling: Promise.resolve({ port }), dispose() {} } as never;
  return port;
}

describe('the shapes of an assembly', () => {
  it('that are not known are built, one part at a time, and kept', async () => {
    const port = engine();
    const built = vi.spyOn(wb, 'partBuilt');
    shapes.follow(wb.doc, [use(CUBE), use(LID), use(CUBE)]);
    expect(shapes.settled).toBe(false);
    expect(shapes.geometryOf(CUBE, null)).toBeUndefined();
    await settled();
    expect(port.regenerate.mock.calls.map(([r]) => [r.partId, r.slot])).toEqual([
      [CUBE, undefined],
      [LID, undefined],
    ]);
    expect(built.mock.calls).toEqual([[CUBE], [LID]]); // the engine still has them if opened
    expect(shapes.geometryOf(CUBE, null)?.({ kind: 'face', name: 'top' })).toMatchObject({
      kind: 'plane',
      normal: [0, 0, 1],
    });
    expect(changes).toBeGreaterThan(1);
    // The next one who asks (another assembly, the part itself) does not build it again.
    expect((await wb.records.read(wb.doc, CUBE, null))?.connectors).toHaveLength(1);
  });

  it('are weighed after they are shown, with the density of the part', async () => {
    const port = engine();
    const steel = { name: 'Steel', density: '8 g/cm^3' };
    wb.apply({ kind: 'setMaterial', partId: CUBE, material: steel });
    wb.commit();
    const seen: unknown[] = [];
    port.massProperties.mockImplementation(async (_shape, density) => {
      seen.push([shapes.all().map((s) => s.state), density]);
      expect(shapes.lacksMass(use(CUBE))).toBe(true);
      return { ok: true, value: cubeMass(density && density * 1000) };
    });
    shapes.follow(wb.doc, [use(CUBE)]);
    await weighed();
    expect(seen).toEqual([[['ready'], expect.closeTo(8e-6, 12)]]);
    expect(port.regenerate).toHaveBeenCalledTimes(1);
    const record = await wb.records.read(wb.doc, CUBE, null);
    expect(record?.bodies[0]?.massProperties?.mass).toBeCloseTo(8e-3);
    // Who asks next knows it too.
    const again = new AssemblyShapes(wb, () => {});
    again.follow(wb.doc, [use(CUBE)]);
    await vi.waitFor(() => expect(again.settled).toBe(true));
    expect(again.lacksMass(use(CUBE))).toBe(false);
    again.dispose();
    expect(port.regenerate).toHaveBeenCalledTimes(1);
  });

  it('a known shape without a mass is weighed too, and stays the one on screen', async () => {
    const port = engine();
    const known = cubeRecord(wb.doc, LID);
    delete known.bodies[0]?.massProperties;
    wb.records.add(wb.doc, LID, null, known);
    shapes.follow(wb.doc, [use(LID), use(CUBE)]);
    await weighed();
    // What has no shape yet goes first.
    expect(port.regenerate.mock.calls.map(([r]) => r.partId)).toEqual([CUBE, LID]);
    expect(shapes.get(use(LID))?.record).toBe(known);
    expect(known.bodies.map((b) => b.massProperties?.volume)).toEqual([1000]);
    expect(port.connectors).toHaveBeenCalledTimes(1);
  });

  it('one that cannot be weighed is shown all the same, and not asked for again', async () => {
    const port = engine();
    port.massProperties.mockResolvedValue({ ok: false, error: { code: 'INVALID_INPUT' } } as never);
    shapes.follow(wb.doc, [use(CUBE)]);
    await weighed();
    expect(states()).toEqual([[CUBE, 'ready']]);
    expect(shapes.get(use(CUBE))?.record?.weighed).toBe(true);
    // An engine that stopped answers nothing: that is not known for good.
    port.massProperties.mockRejectedValue(new Error('gone'));
    shapes.follow(wb.doc, [use(CUBE), use(LID)]);
    await weighed();
    expect(states()[1]).toEqual([LID, 'ready']);
    expect(shapes.get(use(LID))?.record?.weighed).toBeUndefined();
  });

  it('another configuration has a slot of its own, given back at once', async () => {
    const port = engine();
    wb.apply({ kind: 'addConfiguration', partId: LID, configuration: { id: 'T', name: 'Tall' } });
    shapes.follow(wb.doc, [use(LID, 'T')]);
    await settled();
    expect(port.regenerate.mock.lastCall?.[0]).toMatchObject({ partId: LID, slot: 'config:T' });
    expect(port.closePart).toHaveBeenCalledWith(LID, 'config:T');
  });

  it('a part that is edited while it is built is built again', async () => {
    let edits = 0;
    const port = engine((partId) => {
      if (partId === LID && edits++ === 0) {
        resize(LID, '33 mm');
        expect(shapes.follow(wb.doc, [use(LID)])).toBe(true);
      }
    });
    shapes.follow(wb.doc, [use(LID)]);
    await settled();
    expect(port.regenerate).toHaveBeenCalledTimes(2);
    expect(shapes.get(use(LID))?.record?.key).toBe(cubeRecord(wb.doc, LID).key);
  });

  it('one that fails says why, does not hold up the others, and can be tried again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const port = engine();
    port.regenerate.mockResolvedValueOnce({
      revision: 9,
      bodies: [],
      sketches: [],
      features: [{ featureId: 'X', state: 'error', error: { message: 'No walls left' } }],
    } as unknown as RegenResult);
    port.connectors.mockResolvedValueOnce({ ok: true, value: { revision: 9, bodies: [] } });
    shapes.follow(wb.doc, [use(CUBE), use(LID)]);
    await settled();
    expect(states()).toEqual([
      [CUBE, 'failed'],
      [LID, 'ready'],
    ]);
    expect(shapes.get(use(CUBE))?.message).toBe('No walls left');
    shapes.retry();
    await settled();
    expect(states()[0]).toEqual([CUBE, 'ready']);
  });

  it('an empty part needs no kernel; one that is not used any more is dropped', async () => {
    const port = engine();
    const part = wb.doc.parts[0];
    wb.apply({ kind: 'removeFeature', partId: CUBE, featureId: part?.features[0]?.id ?? '' });
    shapes.follow(wb.doc, [use(CUBE)]);
    expect(states()).toEqual([[CUBE, 'ready']]);
    expect(port.regenerate).not.toHaveBeenCalled();
    shapes.follow(wb.doc, []);
    expect(shapes.all()).toEqual([]);
  });

  it('a configuration the part does not have fails, and is never built as another one', async () => {
    const port = engine();
    shapes.follow(wb.doc, [use(LID, 'gone')]);
    expect(states()).toEqual([[LID, 'failed']]);
    expect(shapes.follow(wb.doc, [use(LID, 'gone')])).toBe(false);
    shapes.retry();
    expect(states()).toEqual([[LID, 'failed']]);
    expect(port.regenerate).not.toHaveBeenCalled();
  });
});

it('two faces of one name are neither, as a mate must not guess', () => {
  const record = cubeRecord(wb.doc, CUBE);
  const body = record.bodies[0];
  if (!body) throw new Error('no body');
  body.mesh = { ...body.mesh, faceNames: ['top', 'top', 'left', 'right', 'front', 'back'] };
  const read = geometryIn(record);
  expect(read({ kind: 'face', name: 'top' })).toBeNull();
  expect(read({ kind: 'face', name: 'left' })).toMatchObject({ kind: 'plane' });
  expect(read({ kind: 'edge', name: 'edge' })).toMatchObject({ kind: 'line' });
  expect(read({ kind: 'edge', name: 'left' })).toBeNull();
});
