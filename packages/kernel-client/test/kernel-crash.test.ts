/**
 * What `createKernelApi` does when the Wasm instance dies, on a scripted module (no Wasm): which
 * exceptions count, what callers get meanwhile, the restart, and the dead build's threads.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { KernelStatus, KernelVariant } from '@wren-cad/contracts';
import type { KernelInitModule } from '@wren-cad/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKernelApi, isTrap } from '../src/kernel-api';

const names = [
  'execFeature',
  'mesh',
  'massProperties',
  'exportShapes',
  'importFile',
  'measure',
  'projectEdges',
  'projectFaceOutline',
  'release',
  'liveHandleCount',
  'MeshData',
];

function setup(variant: KernelVariant = 'single') {
  const statuses: KernelStatus['state'][] = [];
  let loads = 0;
  const box: { thrown: unknown; online: boolean } = { thrown: null, online: true };
  const load = async (): Promise<KernelInitModule> => ({
    async createInstance() {
      if (!box.online) throw new TypeError('Failed to fetch');
      loads++;
      if (variant === 'threaded') for (let i = 0; i < 2; i++) new Worker('pthread.js');
      const ok = (value: unknown) => () => JSON.stringify({ ok: true, value });
      return {
        ...Object.fromEntries(names.map((n) => [n, () => {}])),
        kernelInfo: ok({ occtVersion: 'x', buildId: 'x', threads: variant === 'threaded' }),
        configureThreads: ok({ threads: 1, max: 1 }),
        fingerprints() {
          if (box.thrown) throw box.thrown;
          return JSON.stringify({ ok: true, value: { faces: [], edges: [], vertices: [] } });
        },
      };
    },
  });
  const api = createKernelApi({
    variants: { single: { load }, threaded: { load } },
    canUseThreads: () => variant === 'threaded',
    onStatus: (s) => statuses.push(s.state),
  });
  return { api, box, statuses, loads: () => loads };
}

afterEach(() => vi.unstubAllGlobals());

describe('a browser that refuses the threads', () => {
  const made: { stopped: boolean }[] = [];
  class RefusedWorker extends EventTarget {
    stopped = false;
    constructor() {
      super();
      made.push(this);
      queueMicrotask(() => this.dispatchEvent(new Event('error')));
    }
    terminate() {
      this.stopped = true;
    }
  }
  /** Like Emscripten's: the threaded build waits for its thread workers without listening. */
  function refusing() {
    const statuses: KernelStatus[] = [];
    const wasmUrls: unknown[] = [];
    const module = (threads: boolean) => {
      const ok = (value: unknown) => () => JSON.stringify({ ok: true, value });
      return {
        ...Object.fromEntries(names.map((n) => [n, () => {}])),
        fingerprints: () => {
          throw new WebAssembly.RuntimeError('unreachable');
        },
        kernelInfo: ok({ occtVersion: 'x', buildId: 'x', threads }),
        configureThreads: ok({ threads: 1, max: 1 }),
      };
    };
    const api = createKernelApi({
      variants: {
        single: {
          load: async () => ({
            createInstance: async (o) => {
              wasmUrls.push(o?.locateFile?.('x.wasm', ''));
              return module(false);
            },
          }),
        },
        threaded: {
          load: async () => ({
            createInstance: () => {
              for (let i = 0; i < 2; i++) new Worker('pthread.js');
              return new Promise<never>(() => {});
            },
          }),
        },
      },
      canUseThreads: () => true,
      onStatus: (s) => statuses.push(s),
    });
    return { api, statuses, wasmUrls };
  }
  beforeEach(() => {
    made.length = 0;
    vi.stubGlobal('Worker', RefusedWorker);
  });

  it('models with the single-threaded kernel, and never shows an error', async () => {
    const { api, statuses } = refusing();
    expect(await api.init({ threads: 2 })).toMatchObject({
      ok: true,
      value: { variant: 'single' },
    });
    expect(statuses.map((s) => s.state)).not.toContain('error');
    expect(statuses.at(-1)).toMatchObject({ state: 'ready', info: { variant: 'single' } });
    expect(made.map((w) => w.stopped)).toEqual([true, true]);
  });

  it("does not load the single-threaded kernel from the threaded one's file", async () => {
    vi.stubGlobal('fetch', undefined);
    const { api, wasmUrls } = refusing();
    await api.init({ wasmUrl: 'threaded.wasm' });
    expect(wasmUrls).toEqual([undefined]);
  });

  it('comes back after a crash too', async () => {
    const { api } = refusing();
    await api.init();
    await api.fingerprints(1);
    expect(api.crashed()).not.toBeNull();
    expect(await api.restart()).toMatchObject({ ok: true, value: { variant: 'single' } });
  });

  it('is an error when the threaded kernel was asked for by name', async () => {
    const { api, statuses } = refusing();
    expect((await api.init({ variant: 'threaded' })).ok).toBe(false);
    expect(statuses.at(-1)?.state).toBe('error');
  });
});

describe('a kernel that crashes', () => {
  it.each([
    ['a Wasm trap', new WebAssembly.RuntimeError('unreachable')],
    ['a stack overflow', new RangeError('Maximum call stack size exceeded')],
  ])('%s: the instance is gone until restart() has loaded another', async (_name, thrown) => {
    const { api, box, statuses, loads } = setup();
    await api.init();
    box.thrown = thrown;
    expect(await api.fingerprints(1)).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
    expect(api.crashed()?.detail).toContain(thrown.message);
    box.thrown = null;
    // Not the dead instance: every call fails until the restart.
    expect((await api.fingerprints(1)).ok).toBe(false);
    expect((await api.restart()).ok).toBe(true);
    expect(api.crashed()).toBeNull();
    expect((await api.fingerprints(1)).ok).toBe(true);
    expect(loads()).toBe(2);
    expect(statuses).toEqual(['compiling', 'ready', 'compiling', 'ready']);
  });

  it('any other exception fails that call only', async () => {
    const { api, box, loads } = setup();
    await api.init();
    box.thrown = new Error('odd');
    expect((await api.fingerprints(1)).ok).toBe(false);
    box.thrown = null;
    expect(api.crashed()).toBeNull();
    expect((await api.fingerprints(1)).ok).toBe(true);
    expect((await api.restart()).ok).toBe(true); // nothing to do
    expect(loads()).toBe(1);
  });

  it('a restart that fails says so and can be repeated', async () => {
    const { api, box, statuses } = setup();
    await api.init();
    box.thrown = new RangeError('x');
    await api.fingerprints(1);
    box.online = false;
    expect((await api.restart()).ok).toBe(false);
    expect(statuses.at(-1)).toBe('error');
    expect(api.crashed()).not.toBeNull();
    box.online = true;
    expect((await api.restart()).ok).toBe(true);
  });

  it('stops the threads of the dead instance, not those of the new one', async () => {
    const started: { stopped: boolean }[] = [];
    class FakeWorker extends EventTarget {
      stopped = false;
      constructor() {
        super();
        started.push(this);
      }
      terminate() {
        this.stopped = true;
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    const { api, box } = setup('threaded');
    await api.init();
    expect(globalThis.Worker).toBe(FakeWorker);
    box.thrown = new WebAssembly.RuntimeError('unreachable');
    await api.fingerprints(1);
    await api.restart();
    expect(started.map((w) => w.stopped)).toEqual([true, true, false, false]);
  });

  it('knows a trap from another realm by its name', () => {
    expect(isTrap({ name: 'RuntimeError' })).toBe(true);
    expect(isTrap({ name: 'InternalError' })).toBe(true); // Firefox: too much recursion
    expect(isTrap(new TypeError('x'))).toBe(false);
    expect(isTrap(null)).toBe(false);
  });
});
