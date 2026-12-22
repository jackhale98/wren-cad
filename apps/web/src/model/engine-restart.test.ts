// SPDX-License-Identifier: GPL-3.0-or-later
import type { KernelStatus, RegenRequest, RegenResult, WrenDoc } from '@wren-cad/contracts';
import { newDoc } from '@wren-cad/document';
import type { RegenOutput } from '@wren-cad/kernel-client';
import { describe, expect, it } from 'vitest';
import { watchRestarts } from './engine';
import { createRegenLoop, engineRestarted, type ModelingPort, type RegenOutcome } from './modeling';

/** A port whose regenerate calls are answered by hand; the kernel can restart in between. */
function setup(file = true) {
  const doc: WrenDoc = newDoc({ firstPart: 'P' });
  const calls: { request: RegenRequest; resolve(r: RegenResult): void }[] = [];
  const massOf: number[] = [];
  const port: ModelingPort = {
    regenerate: (request) => new Promise((resolve) => calls.push({ request, resolve })),
    refFor: async () => null,
    exportPart: async () => ({ ok: true, bytes: new Uint8Array() }),
    bodyMeshes: async () => ({ ok: true, value: [] }),
    importFile: async () => ({ ok: true, bodies: [] }),
    closePart: async () => {},
    massProperties: async (shape) => {
      massOf.push(shape);
      return { ok: false, error: { code: 'INTERNAL', message: 'x' } };
    },
  };
  const got: RegenOutcome[] = [];
  const errors: string[] = [];
  const loop = createRegenLoop({
    port,
    getDoc: () => doc,
    onResult: (o) => got.push(o),
    onMass: () => {},
    onError: (e) => errors.push(e.message),
    fine: false,
    attachments: () => (file ? [{ path: 'imports/a.step', sha256: 'aa', bytes: PAYLOAD }] : []),
  });
  const answer = async (i: number, extra: Partial<RegenOutput> = {}) => {
    calls[i]?.resolve({
      partId: calls[i]?.request.partId ?? '',
      revision: i + 1,
      features: [],
      bodies: [],
      sketches: [],
      totalMs: 1,
      cache: { hits: 0, misses: 0 },
      ...extra,
    });
    await new Promise((r) => setTimeout(r, 0));
  };
  return { port, loop, calls, got, errors, massOf, answer };
}
const PAYLOAD = new Uint8Array([1]);
const body = (shape: number) =>
  ({ id: 'B', shape, mesh: { faceNames: [] } }) as unknown as RegenResult['bodies'][number];

describe('regen loop: the kernel restarted after a crash', () => {
  it('regenerates the current document once, with every attachment again', async () => {
    const t = setup();
    t.loop.request();
    expect(t.calls[0]?.request.attachments).toBeDefined();
    await t.answer(0);
    t.loop.request();
    expect(t.calls[1]?.request.attachments).toBeUndefined(); // already sent
    await t.answer(1);

    engineRestarted(t.port);
    expect(t.calls).toHaveLength(3);
    expect(t.calls[2]?.request.attachments).toEqual({ 'imports/a.step': PAYLOAD });
    await t.answer(2);
    await t.loop.whenIdle();
    expect(t.calls).toHaveLength(3);
    expect(t.got).toHaveLength(3);
  });

  it('during a regen: its result may miss imports, so it is dropped and asked for again', async () => {
    const t = setup();
    t.loop.request();
    await t.answer(0);
    t.loop.request();
    engineRestarted(t.port);
    engineRestarted(t.port); // tried once more, then left out
    await t.answer(1);
    expect(t.got).toHaveLength(1);
    expect(t.calls).toHaveLength(3);
    expect(t.calls[2]?.request.attachments).toEqual({ 'imports/a.step': PAYLOAD });
    await t.answer(2);
    await t.loop.whenIdle();
    expect(t.got).toHaveLength(2);
    expect(t.calls).toHaveLength(3);
  });

  it('forgets mass properties of the dead instance, whose handles are used again', async () => {
    const t = setup(false);
    const mass = { volume: 1 } as NonNullable<RegenResult['bodies'][number]['massProperties']>;
    t.loop.request();
    await t.answer(0, { bodies: [{ ...body(1), massProperties: mass }] });
    engineRestarted(t.port);
    await t.answer(1, { bodies: [body(1)] });
    expect(t.got.at(-1)?.result.bodies[0]?.massProperties).toBeUndefined();
    await t.loop.whenIdle();
    expect(t.massOf).toEqual([1]);
  });

  it('a disposed loop no longer listens', async () => {
    const t = setup();
    t.loop.dispose();
    engineRestarted(t.port);
    expect(t.calls).toHaveLength(0);
  });
});

describe('regen loop: problems of the part itself', () => {
  it('tells each one once, until it changes', async () => {
    const t = setup(false);
    const warn = (message: string) => ({
      warnings: [{ code: 'INVALID_INPUT' as const, message }],
    });
    const regen = async (extra: Partial<RegenOutput>) => {
      t.loop.request();
      await t.answer(t.calls.length - 1, extra);
    };
    await regen(warn('no density'));
    await regen(warn('no density'));
    expect(t.errors).toEqual(['no density']);
    await regen({});
    await regen(warn('no density'));
    await regen(warn('other'));
    expect(t.errors).toEqual(['no density', 'no density', 'other']);
  });
});

describe('watchRestarts', () => {
  it('reports every `ready` after the first', () => {
    let listener: (s: KernelStatus) => void = () => {};
    const ready: KernelStatus = {
      state: 'ready',
      info: { variant: 'single', occtVersion: 'x', buildId: 'x', initMs: 1 },
    };
    let restarts = 0;
    watchRestarts(
      {
        current: ready,
        subscribe(l) {
          listener = l;
          l(ready);
          return () => {};
        },
      },
      () => restarts++,
    );
    expect(restarts).toBe(0);
    listener({ state: 'compiling' });
    listener(ready);
    expect(restarts).toBe(1);
  });
});
