/**
 * Kernel crashes and passing failures, engine unit tests on the scripted fake kernel (no Wasm):
 * a Wasm trap takes every shape with it, so the engine restarts the kernel, forgets the dead
 * instance's results and computes the model again; what keeps crashing is refused and reported on
 * its feature, and nothing loops. Failures that say nothing about the inputs are never cached.
 * The real kernel's crash (a damaged STEP file) is in crash.golden.test.ts.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type {
  Feature,
  FeatureInputs,
  Id,
  KernelError,
  PrimitiveFeature,
} from '@wren-cad/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { RegenEngine, type RegenEngineDeps, type SketchSolve } from '../../src/regen/engine';
import { sha256Hex } from '../../src/regen/imports';
import { FakeKernel, identitySolver } from './fake-kernel';
import { fid, fillet, makeDoc, Sk } from './helpers';

const PART = fid('PART');
const A = fid('BOXA');
const B = fid('BOXB');
const FIL = fid('FIL');
const SK = fid('SKT');

type Box = Extract<PrimitiveFeature, { shape: 'box' }>;
const box = (id: Id, x: number, extra: Partial<Box> = {}): Box => ({
  id,
  type: 'primitive',
  name: id === A ? 'Base' : 'Block',
  suppressed: false,
  op: 'new',
  shape: 'box',
  dx: '10 mm',
  dy: '10 mm',
  dz: '10 mm',
  frame: { origin: [x, 0, 0], z: [0, 0, 1], x: [1, 0, 0] },
  ...extra,
});
const edgeOfA = { name: `F${A}:edge(face.ymin|face.zmin)`, kind: 'edge' as const };
const round = (radius = '1 mm'): Feature => ({ ...fillet(FIL, [edgeOfA], radius), name: 'Round' });

type Op = 'execFeature' | 'mesh' | 'massProperties' | 'fingerprints' | 'measureShapes';

/** A fake kernel whose calls can crash it, as a Wasm trap does: all shapes gone, handles reused. */
class CrashingKernel extends FakeKernel {
  restarts = 0;
  dead: KernelError | null = null;
  /** Called before every kernel call; true crashes the instance. */
  trap: (op: Op, args: unknown[]) => boolean = () => false;

  override api(): RegenEngineDeps['kernel'] {
    const k = super.api();
    const wrap = <F extends (...a: never[]) => Promise<unknown>>(op: Op, fn: F): F =>
      (async (...args: never[]) => {
        if (!this.dead && this.trap(op, args)) {
          this.dead = { code: 'INTERNAL', message: 'crashed', detail: `${op}: RuntimeError` };
          this.shapes.clear();
        }
        return this.dead ? { ok: false, error: this.dead } : fn(...args);
      }) as F;
    k.execFeature = wrap('execFeature', k.execFeature);
    k.mesh = wrap('mesh', k.mesh);
    k.massProperties = wrap('massProperties', k.massProperties);
    k.fingerprints = wrap('fingerprints', k.fingerprints);
    k.measureShapes = wrap('measureShapes', k.measureShapes);
    k.crashed = () => this.dead;
    k.restart = async () => {
      this.restarts++;
      this.dead = null;
      this.next = 1;
      return k.init();
    };
    return k;
  }
}

function setup(sketchSolver: () => Promise<SketchSolve> = async () => identitySolver) {
  const kernel = new CrashingKernel();
  const engine = new RegenEngine({ kernel: kernel.api(), sketchSolver });
  const regen = (features: Feature[], edit: (d: ReturnType<typeof makeDoc>) => void = () => {}) => {
    const doc = makeDoc({}, features, PART);
    edit(doc);
    return engine.regenerate({ doc, partId: PART, quality: 'coarse' });
  };
  return { kernel, engine, regen };
}
const execOf = (id: Id) => (op: Op, args: unknown[]) =>
  op === 'execFeature' && (args[0] as Feature).id === id;
const summary = (r: { features: { state: string }[] }) => r.features.map((f) => f.state);

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

describe('regen: a feature that crashes the kernel', () => {
  it('is tried once more, then left out and reported; the rest of the model is fine', async () => {
    t.kernel.trap = execOf(FIL);
    const features = [box(A, 0), round(), box(B, 50)];
    const r = await t.regen(features);
    expect(summary(r)).toEqual(['ok', 'error', 'ok']);
    expect(r.features[1]?.error).toMatchObject({
      code: 'OPERATION_FAILED',
      message: '‘Round’ crashed the geometry engine and is left out',
      detail: 'execFeature: RuntimeError',
    });
    expect(r.bodies.map((b) => b.id)).toEqual([`B${A}`, `B${B}`]);
    expect(t.kernel.restarts).toBe(2);
    // Every handle in the result is a shape of the running instance.
    for (const b of r.bodies) expect(t.kernel.shapes.has(b.shape)).toBe(true);
    expect(t.engine.memoryStats().ownedHandles).toBe(t.kernel.shapes.size);

    // The same model again: from the cache, and the crash is not repeated.
    const again = await t.regen(features);
    expect(summary(again)).toEqual(['ok', 'error', 'ok']);
    expect(again.cache.misses).toBe(0);
    expect(again.revision).toBeGreaterThan(r.revision);
    expect(t.kernel.restarts).toBe(2);
  });

  it('is tried again when it changes; one that still crashes costs one restart', async () => {
    t.kernel.trap = execOf(FIL);
    await t.regen([box(A, 0), round()]);
    expect(t.kernel.restarts).toBe(2);
    expect(summary(await t.regen([box(A, 0), round('2 mm')]))).toEqual(['ok', 'error']);
    expect(t.kernel.restarts).toBe(3);
    t.kernel.trap = () => false;
    expect(summary(await t.regen([box(A, 0), round('3 mm')]))).toEqual(['ok', 'ok']);
    expect(t.kernel.restarts).toBe(3);
  });

  it('is not blamed for a crash that does not come back', async () => {
    let runs = 0;
    t.kernel.trap = (op, args) => execOf(FIL)(op, args) && ++runs === 1;
    expect(summary(await t.regen([box(A, 0), round()]))).toEqual(['ok', 'ok']);
    expect(t.kernel.restarts).toBe(1);
  });

  it('ends when everything crashes', async () => {
    t.kernel.trap = (op) => op === 'execFeature';
    const r = await t.regen([box(A, 0), box(B, 50)]);
    expect(summary(r)).toEqual(['error', 'error']);
    expect(t.kernel.restarts).toBe(3);
    await t.regen([box(A, 0), box(B, 50)]);
    expect(t.kernel.restarts).toBe(3);
  });

  it('while its references are being resolved', async () => {
    t.kernel.trap = (op) => op === 'fingerprints';
    // A stale name with a fingerprint makes the resolver look at the body's geometry.
    const stale = {
      ...fillet(
        FIL,
        [{ name: `F${A}:gone`, kind: 'edge', fingerprint: { centroid: [5, 0, 0], length: 10 } }],
        '1 mm',
      ),
      name: 'Round',
    };
    const r = await t.regen([box(A, 0), stale]);
    expect(summary(r)).toEqual(['ok', 'error']);
    expect(r.features[1]?.error?.message).toContain('crashed the geometry engine');
    expect(t.kernel.restarts).toBe(2);
  });
});

describe('regen: a crash outside the features', () => {
  it('meshing a body: the feature that made it is left out', async () => {
    // Box B is the only shape here with a face at x = 60.
    t.kernel.trap = (op, args) =>
      op === 'mesh' &&
      (t.kernel.shapes.get(args[0] as number)?.faces.some((f) => f.centroid[0] === 60) ?? false);
    const r = await t.regen([box(A, 0), box(B, 50)]);
    expect(summary(r)).toEqual(['ok', 'error']);
    expect(r.bodies.map((b) => b.id)).toEqual([`B${A}`]);
  });

  it('the mass of a body: no mass, said so; asking for it separately does not crash again', async () => {
    t.kernel.trap = (op) => op === 'massProperties';
    const alu = (d: ReturnType<typeof makeDoc>) => {
      if (d.parts[0]) d.parts[0].material = { name: 'Al', density: '2.7' };
    };
    const r = await t.regen([box(A, 0)], alu);
    expect(summary(r)).toEqual(['ok']);
    expect(r.bodies[0]?.massProperties).toBeUndefined();
    expect(r.warnings?.map((w) => w.message)).toEqual([
      'Calculating the mass crashed the geometry engine and is left out',
    ]);
    const before = t.kernel.restarts;
    expect((await t.engine.massProperties(r.bodies[0]?.shape ?? 0)).ok).toBe(false);
    expect(t.kernel.restarts).toBe(before);
  });

  it('a call the app repeats after every regen is refused after its second crash', async () => {
    t.kernel.trap = (op) => op === 'measureShapes';
    for (let i = 0; i < 4; i++) {
      await t.regen([box(A, 0)]);
      const m = await t.engine.measure(PART, { bodyId: `B${A}`, kind: 'face', index: 0 });
      expect(m).toMatchObject({
        ok: false,
        error: { message: 'Measuring this crashed the geometry engine' },
      });
    }
    expect(t.kernel.restarts).toBe(2);
    expect(summary(await t.regen([box(A, 0)]))).toEqual(['ok']);
  });

  it('forgets results of the dead instance: other calls ask for a regen, not for dead shapes', async () => {
    await t.regen([box(A, 0)]);
    t.kernel.trap = (op) => op === 'measureShapes';
    await t.engine.measure(PART, { bodyId: `B${A}`, kind: 'face', index: 0 });
    expect(await t.engine.refFor(PART, { bodyId: `B${A}`, kind: 'face', index: 0 })).toBeNull();
    expect(t.engine.memoryStats()).toMatchObject({ handles: 0, ownedHandles: 0 });
  });

  it('a kernel that cannot be restarted rejects, and is tried again by the next call', async () => {
    const kernel = new CrashingKernel();
    const api = kernel.api();
    const restart = api.restart;
    api.restart = async () => ({ ok: false, error: { code: 'INTERNAL', message: 'offline' } });
    const engine = new RegenEngine({ kernel: api, sketchSolver: async () => identitySolver });
    const request = {
      doc: makeDoc({}, [box(A, 0)], PART),
      partId: PART,
      quality: 'coarse' as const,
    };
    kernel.trap = execOf(A);
    await expect(engine.regenerate(request)).rejects.toThrow(/could not be restarted: offline/);
    if (restart) api.restart = restart;
    kernel.trap = () => false;
    expect(summary(await engine.regenerate(request))).toEqual(['ok']);
  });
});

describe('regen: passing failures are not cached', () => {
  const sketchOf = () => {
    const s = new Sk();
    s.rect('p', 'L', 0, 0, 10, 10);
    return s.feature(SK);
  };

  it('a sketch solver that failed to load is loaded again by the next regen', async () => {
    let loads = 0;
    t = setup(async () => {
      if (++loads === 1) throw new TypeError('Failed to fetch');
      return identitySolver;
    });
    const r = await t.regen([sketchOf()]);
    expect(r.features[0]).toMatchObject({
      state: 'error',
      error: { code: 'NOT_INITIALISED', message: 'The sketch solver could not be loaded' },
    });
    expect(summary(await t.regen([sketchOf()]))).toEqual(['ok']);
    expect(loads).toBe(2);
  });

  it('a solver that throws is replaced', async () => {
    let loads = 0;
    t = setup(async () => {
      loads++;
      return loads === 1
        ? {
            solve: () => {
              throw new WebAssembly.RuntimeError('unreachable');
            },
          }
        : identitySolver;
    });
    expect(summary(await t.regen([sketchOf()]))).toEqual(['error']);
    expect(summary(await t.regen([sketchOf()]))).toEqual(['ok']);
    expect(loads).toBe(2);
  });

  it.each([
    ['INTERNAL', 'ok'],
    ['NOT_INITIALISED', 'ok'],
    // The kernel's answer for these inputs is kept: asking again would give the same.
    ['OPERATION_FAILED', 'error'],
  ] as const)('%s from the kernel: the next regen is %s', async (code, next) => {
    const api = t.kernel.api();
    const exec = api.execFeature;
    let failing = true;
    api.execFeature = async (f: Feature, i: FeatureInputs) =>
      failing ? { ok: false, error: { code, message: 'x' } } : exec(f, i);
    const engine = new RegenEngine({ kernel: api, sketchSolver: async () => identitySolver });
    const run = () =>
      engine.regenerate({
        doc: makeDoc({}, [box(A, 0)], PART),
        partId: PART,
        quality: 'coarse',
      });
    expect(summary(await run())).toEqual(['error']);
    failing = false;
    expect(summary(await run())).toEqual([next]);
  });

  it('a thrown call, and a failed probe of a body, are asked again too', async () => {
    const api = t.kernel.api();
    const exec = api.execFeature;
    const mass = api.massProperties;
    let failing = true;
    api.execFeature = async (f: Feature, i: FeatureInputs) => {
      if (failing) throw new Error('boom');
      return exec(f, i);
    };
    api.massProperties = async (s, d) =>
      failing ? { ok: false, error: { code: 'INTERNAL', message: 'x' } } : mass(s, d);
    const engine = new RegenEngine({ kernel: api, sketchSolver: async () => identitySolver });
    const run = () =>
      engine.regenerate({
        doc: makeDoc({}, [box(A, 0)], PART),
        partId: PART,
        quality: 'coarse',
        massProperties: true,
      });
    expect(summary(await run())).toEqual(['error']);
    api.execFeature = exec;
    expect((await run()).bodies[0]?.massProperties).toBeUndefined();
    failing = false;
    expect((await run()).bodies[0]?.massProperties).toBeDefined();
  });
});

describe('regen: intersect with several bodies', () => {
  const tool = fid('TOOL');
  const EMPTY = 'The intersection is empty';
  /** Intersecting all bodies at once fails; body by body, box B answers `forB`. */
  const run = async (forB: string) => {
    const api = t.kernel.api();
    const exec = api.execFeature;
    api.execFeature = async (f: Feature, i: FeatureInputs) => {
      if (f.id !== tool) return exec(f, i);
      const isB = t.kernel.shapes.get(i.target ?? 0)?.faces.some((x) => x.name.includes(B));
      if (Object.keys(i.shapes ?? {}).some((k) => k.startsWith('scope:')) || isB) {
        return { ok: false, error: { code: 'OPERATION_FAILED', message: isB ? forB : EMPTY } };
      }
      return exec(f, i);
    };
    const engine = new RegenEngine({ kernel: api, sketchSolver: async () => identitySolver });
    const wide = box(tool, 0, { op: 'intersect', dx: '100 mm' });
    const doc = makeDoc({}, [box(A, 0), box(B, 50), wide], PART);
    return engine.regenerate({ doc, partId: PART, quality: 'coarse' });
  };

  it('skips a body it has nothing in common with', async () => {
    expect(summary(await run(EMPTY))).toEqual(['ok', 'ok', 'ok']);
  });

  it('fails when a body could not be intersected, and leaves nothing behind', async () => {
    const r = await run('The boolean operation failed');
    expect(summary(r)).toEqual(['ok', 'ok', 'error']);
    expect(r.features[2]?.error?.message).toBe('The boolean operation failed');
    expect(t.kernel.shapes.size).toBe(2);
  });
});

describe('regen: an imported shape intersected with several bodies', () => {
  const run = async (forB: string) => {
    const api = t.kernel.api();
    const exec = api.execFeature;
    const bytes = new Uint8Array([1, 2, 3]);
    api.importShapes = async () => ({
      ok: true,
      value: [{ shape: t.kernel.add({ faces: [], edges: [], vertices: [], volume: 1 }) }],
    });
    api.execFeature = async (f: Feature, i: FeatureInputs) => {
      const target = i.refs?.['/target']?.shape ?? 0;
      const isB = t.kernel.shapes.get(target)?.faces.some((x) => x.name.includes(B));
      if (f.type === 'boolean' && isB)
        return { ok: false, error: { code: 'OPERATION_FAILED', message: forB } };
      return exec(f, { ...i, ...(target ? { target } : {}) });
    };
    const engine = new RegenEngine({ kernel: api, sketchSolver: async () => identitySolver });
    const path = 'imports/a.step';
    const source = { path, format: 'step', sha256: await sha256Hex(bytes), fileName: 'a.step' };
    const imported = {
      id: fid('IMP'),
      type: 'import',
      name: 'a',
      suppressed: false,
      source,
      op: 'intersect',
    } as Feature;
    return engine.regenerate({
      doc: makeDoc({}, [box(A, 0), box(B, 0), imported], PART),
      partId: PART,
      quality: 'coarse',
      attachments: { [path]: bytes },
    });
  };

  it('skips a body only when they have nothing in common', async () => {
    const skipped = await run('The intersection is empty');
    expect(summary(skipped), JSON.stringify(skipped.features[2])).toEqual(['ok', 'ok', 'ok']);
    const failed = await run('The boolean operation failed');
    expect(failed.features[2]).toMatchObject({
      state: 'error',
      error: { message: 'The boolean operation failed' },
    });
  });
});

describe('regen: a file that cannot be read', () => {
  it('says why on every regen, though the app sends the file only once', async () => {
    const api = t.kernel.api();
    let reads = 0;
    api.importShapes = async () => {
      reads++;
      return { ok: false, error: { code: 'OPERATION_FAILED', message: 'Not a STEP file' } };
    };
    const engine = new RegenEngine({ kernel: api, sketchSolver: async () => identitySolver });
    const bytes = new Uint8Array([1, 2, 3]);
    const path = 'imports/a.step';
    const source = { path, format: 'step', sha256: await sha256Hex(bytes), fileName: 'a.step' };
    const f = { id: fid('IMP'), type: 'import', name: 'a', suppressed: false, source, op: 'new' };
    const request = {
      doc: makeDoc({}, [f as Feature], PART),
      partId: PART,
      quality: 'coarse' as const,
    };
    const first = await engine.regenerate({ ...request, attachments: { [path]: bytes } });
    const second = await engine.regenerate(request);
    for (const r of [first, second]) {
      expect(r.features[0]?.error?.message).toBe('Not a STEP file');
    }
    expect(reads).toBe(1);
  });
});

describe('regen: the material density', () => {
  it('that does not evaluate is reported on the part, and follows a parameter that does', async () => {
    const withDensity = (density: string) => (d: ReturnType<typeof makeDoc>) => {
      d.params = [{ id: fid('RHO'), name: 'rho', expr: '2.7 g/cm^3' }];
      if (d.parts[0]) d.parts[0].material = { name: 'Alloy', density };
    };
    const bad = await t.regen([box(A, 0)], withDensity('rhoo'));
    expect(summary(bad)).toEqual(['ok']);
    expect(bad.warnings).toHaveLength(1);
    expect(bad.warnings?.[0]?.message).toMatch(/^The density of Alloy cannot be used: .*rhoo/);
    expect((await t.regen([box(A, 0)], withDensity('rho'))).warnings).toBeUndefined();
  });
});
