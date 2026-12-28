/**
 * The drawing kernel as the route uses it: a thin client over `DrawingKernelApi` that loads each
 * shape once and caches projections by request. The implementation is the HLR drawing worker
 * (`@wren-cad/kernel/drawing`, ADR-090 amendment) with its own trimmed Wasm build; the main thread
 * never touches Wasm. The worker picks the threaded variant itself when cross-origin isolated,
 * as the modelling worker does.
 *
 * Shapes come from `ModelingApi.shapeForDrawing` (see `ConfigDataSource`, `AssemblySource`). The BREP's bytes are
 * transferred to the worker. The route keeps its own copy (a transferred copy is sent), because a
 * shape the worker has evicted from its LRU must be loadable again, and the modelling slot it came
 * from may be closed by then (other configurations are regenerated in a slot that is closed at
 * once).
 */

import type {
  ComposedShape,
  DrawingKernelApi,
  KernelError,
  ShapeForDrawing,
  ViewProjection,
  ViewProjectionRequest,
} from '@wren-cad/contracts';
import { type Remote, transfer, wrap } from 'comlink';

/** Placed parts drawn as one (ADR-118), with the shapes to load for it. */
export interface Composition {
  shape: ComposedShape;
  parts: readonly ShapeForDrawing[];
}

export interface DrawingKernel {
  project(
    shape: ShapeForDrawing | Composition,
    request: ViewProjectionRequest,
  ): Promise<{ ok: true; value: ViewProjection } | { ok: false; error: KernelError }>;
  dispose(): void;
}

const MAX_CACHE = 240;

/** Wraps any `DrawingKernelApi` with load-once and a projection cache. */
export function drawingKernelOver(
  api: Pick<DrawingKernelApi, 'loadShape' | 'composeShape' | 'project'>,
  options: {
    dispose(): void;
    /** Hand a copy of the BREP's buffer to the worker instead of cloning it through the channel. */
    transfer?: boolean;
    /** Called once with what to call when the worker is gone: a lost worker never answers. */
    onLost?(lose: (error: KernelError) => void): void;
  },
): DrawingKernel {
  let lost: KernelError | null = null;
  const waiting = new Set<(error: KernelError) => void>();
  options.onLost?.((error) => {
    lost ??= error;
    for (const f of [...waiting]) f(error);
    waiting.clear();
  });
  /** The worker's answer, or the reason there will be none. */
  const answer = <T extends { ok: boolean }>(
    ask: () => Promise<T>,
  ): Promise<T | { ok: false; error: KernelError }> =>
    new Promise((resolve, reject) => {
      if (lost) return resolve({ ok: false, error: lost });
      const none = (error: KernelError) => resolve({ ok: false, error });
      waiting.add(none);
      ask()
        .then(resolve, reject)
        .finally(() => waiting.delete(none));
    });
  const loaded = new Set<string>();
  type Loaded = { ok: true } | { ok: false; error: KernelError };
  const loading = new Map<string, Promise<Loaded>>();
  const cache = new Map<string, ViewProjection>();
  /** Runs `job` once per key for as long as it is on its way, and never when the worker has it. */
  const once = (key: string, job: () => Promise<Loaded>): Promise<Loaded> => {
    if (loaded.has(key)) return Promise.resolve({ ok: true });
    let p = loading.get(key);
    if (!p) {
      p = job().then((r) => {
        if (r.ok) loaded.add(key);
        return r;
      });
      loading.set(key, p);
      const done = () => void loading.delete(key);
      p.then(done, done);
    }
    return p;
  };
  const loadPart = (shape: ShapeForDrawing) =>
    once(shape.key, () => {
      let arg: ShapeForDrawing = shape;
      if (options.transfer) {
        const copy = { ...shape, brep: shape.brep.slice() };
        arg = transfer(copy, [copy.brep.buffer as ArrayBuffer]);
      }
      return answer(() => api.loadShape(arg));
    });
  const loadAll = async (parts: readonly ShapeForDrawing[]): Promise<Loaded> =>
    (await Promise.all(parts.map(loadPart))).find((r) => !r.ok) ?? { ok: true };
  const load = (shape: ShapeForDrawing | Composition): Promise<Loaded> => {
    if (!('parts' in shape)) return loadPart(shape);
    const { shape: composed, parts } = shape;
    return once(composed.key, async () => {
      const ready = await loadAll(parts);
      if (!ready.ok) return ready;
      const r = await answer<Awaited<ReturnType<typeof api.composeShape>>>(() =>
        api.composeShape(composed),
      );
      const gone = !r.ok && 'missing' in r ? (r.missing ?? []) : [];
      if (r.ok || gone.length === 0) return r;
      // The worker evicted some of the parts: load those again, once.
      for (const key of gone) loaded.delete(key);
      const again = await loadAll(parts.filter((p) => gone.includes(p.key)));
      return again.ok ? answer(() => api.composeShape(composed)) : again;
    });
  };
  return {
    async project(shape, request) {
      const key = JSON.stringify(request);
      // A draft asked for after the exact edges of the same view were made (an edit that moved
      // an annotation, not the model) gets those: the sheet keeps its arcs and centre marks on
      // release instead of dropping to polylines until the refinement lands.
      const hit =
        (request.quality === 'draft'
          ? cache.get(JSON.stringify({ ...request, quality: 'exact' }))
          : undefined) ?? cache.get(key);
      if (hit) return { ok: true, value: hit };
      const l = await load(shape);
      if (!l.ok) return l;
      let r = await answer(() => api.project(request));
      if (!r.ok && r.error.code === 'INVALID_HANDLE') {
        // The worker evicted the shape (its LRU is bounded): load it again, once.
        loaded.delete('parts' in shape ? shape.shape.key : shape.key);
        const again = await load(shape);
        if (!again.ok) return again;
        r = await answer(() => api.project(request));
      }
      if (r.ok) {
        cache.set(key, r.value);
        if (cache.size > MAX_CACHE) {
          const first = cache.keys().next().value;
          if (first !== undefined) cache.delete(first);
        }
      }
      return r;
    },
    dispose: options.dispose,
  };
}

const spawnDrawingWorker = (): Worker =>
  new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'wren-drawing' });

/**
 * The drawing worker. Its Wasm loads on the first call, not when it is created. When the worker is
 * lost (its script does not load, it crashes) the requests in flight fail with a message, and the
 * next one starts a new worker.
 */
export function createDrawingKernel(spawn: () => Worker = spawnDrawingWorker): DrawingKernel {
  let disposed = false;
  let current: DrawingKernel | null = null;
  const open = (): DrawingKernel => {
    const worker = spawn();
    const api = wrap<DrawingKernelApi>(worker) as Remote<DrawingKernelApi>;
    let lose: (error: KernelError) => void = () => {};
    const stop = (message: string, detail?: string) => {
      worker.terminate();
      if (current === kernel) current = null;
      lose({ code: 'INTERNAL', message, ...(detail ? { detail } : {}) });
    };
    const kernel = drawingKernelOver(api, {
      transfer: true,
      onLost: (f) => {
        lose = f;
      },
      dispose: () => stop('The drawing was closed.'),
    });
    worker.addEventListener('error', (e) => stop('The drawing kernel stopped.', e.message));
    worker.addEventListener('messageerror', () =>
      stop('The drawing kernel sent an unreadable answer.'),
    );
    return kernel;
  };
  current = open();
  return {
    project(shape, request) {
      if (disposed) {
        const error: KernelError = { code: 'INTERNAL', message: 'The drawing was closed.' };
        return Promise.resolve({ ok: false, error });
      }
      current ??= open();
      return current.project(shape, request);
    },
    dispose() {
      disposed = true;
      current?.dispose();
    },
  };
}
