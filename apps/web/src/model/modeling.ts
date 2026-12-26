/**
 * The app's single doorway to parametric regeneration (`ModelingApi`, packages/contracts
 * modeling.ts). Everything that talks to the regen engine goes through `createModeling()`:
 * the regen loop (coarse now, fine on idle, stale results dropped), selection → `refFor`, and
 * `exportPart`. The engine is any `Remote<ModelingApi>`-shaped object: the real kernel worker
 * once the regen engine lands, or the fake (`fake-modeling.ts`) until then. See `engine.ts`.
 */

import type {
  EntityQuery,
  EntityRef,
  ExportFormat,
  ExportOptions,
  Id,
  KernelError,
  MassProperties,
  Measurement,
  MeasureTarget,
  MeshQuality,
  ModelingApi,
  RegenResult,
  Result,
  ShapeHandle,
  WrenDoc,
} from '@wren-cad/contracts';
import type { ExportResult, ImportedPmi, RegenOutput } from '@wren-cad/kernel-client';

/** The calls the app needs. `Remote<ModelingApi>` (Comlink) and the fake both satisfy it. */
export type ModelingPort = Pick<
  ModelingApi,
  'regenerate' | 'refFor' | 'exportPart' | 'bodyMeshes' | 'importFile' | 'closePart'
> &
  Partial<
    Pick<
      ModelingApi,
      | 'configureRegen'
      | 'measure'
      | 'compare'
      | 'memoryStats'
      | 'massProperties'
      | 'shapeForDrawing'
      | 'annotationAnchors'
      | 'connectors'
    >
  > & {
    /**
     * M5a (ADR-100, proposed for the contract): a STEP import feature's PMI on its face and edge
     * names (`ModelingWorkerApi.importedPmi`). Absent on the main-thread fake.
     */
    importedPmi?(partId: Id, featureId: Id): Promise<Result<ImportedPmi>>;
    /** E2E only: stand in for the façade's PMI writer (`KernelLowLevelApi.debugPmiFacade`). */
    debugPmiFacade?(mode: 'off' | 'geometryOnly'): Promise<void>;
  };

/**
 * The kernel behind a port restarted after a crash: every shape handle and every attachment the
 * engine had is gone. `engine.ts` says so (`engineRestarted`); regen loops on the port listen. Kept
 * beside the port, not on it: the real port is a Comlink proxy that answers for any property.
 */
const restartListeners = new WeakMap<ModelingPort, Set<() => void>>();

export function onEngineRestart(port: ModelingPort, listener: () => void): () => void {
  const set = restartListeners.get(port) ?? new Set();
  restartListeners.set(port, set);
  set.add(listener);
  return () => set.delete(listener);
}

export function engineRestarted(port: ModelingPort): void {
  for (const fn of [...(restartListeners.get(port) ?? [])]) fn();
}

export interface RegenOutcome {
  result: RegenResult;
  quality: MeshQuality;
  /** The document the result was computed for (identity; the store keeps docs immutable). */
  doc: WrenDoc;
}

/** Schedules `run` when the main thread is idle; returns a cancel function. */
export type IdleScheduler = (run: () => void) => () => void;

export const defaultIdle: IdleScheduler = (run) => {
  const g = globalThis as {
    requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
    cancelIdleCallback?: (h: number) => void;
  };
  if (g.requestIdleCallback && g.cancelIdleCallback) {
    const cancelIdle = g.cancelIdleCallback;
    // A short delay first so a burst of edits (typing, drags) never pays for a fine mesh.
    let h = 0;
    const t = setTimeout(() => {
      h = g.requestIdleCallback?.(run, { timeout: 1000 }) ?? 0;
    }, 150);
    return () => {
      clearTimeout(t);
      if (h) cancelIdle(h);
    };
  }
  const t = setTimeout(run, 250);
  return () => clearTimeout(t);
};

export interface RegenLoopOptions {
  port: ModelingPort;
  getDoc(): WrenDoc;
  /** Part to regenerate (M1: the document's first part). */
  partOf?(doc: WrenDoc): Id | null;
  onResult(outcome: RegenOutcome): void;
  /**
   * The engine threw (worker crashed, bad input), or the part has a problem that no feature can
   * show (`RegenOutput.warnings`, e.g. a density that does not evaluate; told once, until it
   * changes). Regeneration continues on the next edit.
   */
  onError?(error: KernelError): void;
  /**
   * Mass properties for the latest delivered result (ADR-084): the same outcome, with
   * `massProperties` on each body that came without them. Mass properties are a full volume
   * integration of every body (seconds on a large part), so the loop only asks for them in the
   * regen request while they are known to be cheap for this part (the last separate fetch took
   * at most `INLINE_MASS_MS` and the last inline regen stayed within the edit budget). Otherwise
   * it regenerates with `massProperties: false` (contract: none, even with a material) and
   * fetches them with `massProperties(shape, density)` once nothing else is queued, so they never
   * delay the geometry.
   */
  onMass?(outcome: RegenOutcome): void;
  /**
   * The density (kg/mm³) of the part's material in `doc`, as the engine would resolve it, for the
   * deferred fetch; `undefined` without a material (or an unresolvable one). Without this option a
   * part with a material always gets its mass properties inline.
   */
  density?(doc: WrenDoc, partId: Id): number | undefined;
  idle?: IdleScheduler;
  /** Skip the fine pass (tests, low-power). */
  fine?: boolean;
  /**
   * Attachment files the document's import features reference (`ImportFeature.source`). Each is
   * sent to the engine once per part and loop (= worker) lifetime, keyed by sha256, then omitted:
   * the engine caches imported shapes per part by sha256 (contracts `RegenRequest.attachments`).
   * `forget(partId)` (the part was closed in the engine) sends them again next time.
   */
  attachments?(doc: WrenDoc): readonly Attachment[];
  /**
   * Change preview (ADR-103, slice 2e.2): the feature being edited in `doc`, whose exact added
   * or removed solid the regen should carry (`RegenRequest.preview`), or null. Asked per regen;
   * nothing is requested, and nothing extra computed, without it.
   */
  preview?(doc: WrenDoc): Id | null;
}

export interface Attachment {
  path: string;
  sha256: string;
  bytes: Uint8Array;
}

export interface RegenLoop {
  /** The document changed: regenerate it (coarse now, fine when idle). */
  request(): void;
  /**
   * Resolves when nothing is running or queued and the latest result has been delivered, with
   * its mass properties when `onMass` is set.
   */
  whenIdle(): Promise<void>;
  /**
   * Runs `fn` with the engine to itself: waits for the loop to go idle, holds back every regen
   * meanwhile, then regenerates the current document again (the live model may have been
   * re-regenerated in `fn`, e.g. to export another configuration).
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
  /** Number of regenerate calls made (diagnostics/tests). */
  readonly calls: number;
  /** `<partId>:<sha256>` of every attachment already sent to this engine. */
  readonly sentAttachments: ReadonlySet<string>;
  /** The part was closed in the engine (`closePart`): its revisions start again. */
  forget(partId: Id): void;
  dispose(): void;
}

const firstPart = (doc: WrenDoc): Id | null => doc.parts[0]?.id ?? null;

/** Mass memo key: a shape at a density (a material or parameter edit keeps the shapes). */
const massKey = (shape: ShapeHandle, density: number | undefined) => `${shape}|${density ?? ''}`;

/** `result` with the mass properties already fetched for its (unchanged) shapes filled in. */
function withKnownMass(
  result: RegenResult,
  memo: ReadonlyMap<string, MassProperties>,
  density: number | undefined,
) {
  const known = (b: RegenResult['bodies'][number]) =>
    lacksMass(b) ? memo.get(massKey(b.shape, density)) : undefined;
  if (memo.size === 0 || !result.bodies.some(known)) return result;
  const bodies = result.bodies.map((b) => {
    const mp = known(b);
    return mp ? { ...b, massProperties: mp } : b;
  });
  return { ...result, bodies };
}

/** A separate mass fetch at most this long (ms) puts mass properties back into the regen request. */
export const INLINE_MASS_MS = 40;
/** An inline-mass regen longer than this (ms, the PLAN §10 edit budget) defers them again. */
const INLINE_MASS_REGEN_MS = 300;

/** A live body without mass properties (cached-mesh bodies have no shape: `0`). */
const lacksMass = (b: RegenResult['bodies'][number]) => !b.massProperties && b.shape !== 0;

function asKernelError(err: unknown): KernelError {
  return {
    code: 'INTERNAL',
    message: 'The geometry engine stopped responding. Your document is safe.',
    detail: err instanceof Error ? err.message : String(err),
  };
}

/**
 * Regeneration loop. At most one `regenerate` call is in flight (the worker is serial anyway);
 * edits made meanwhile coalesce into one follow-up call with the latest document. Results are
 * delivered in order and dropped when stale: by `revision` (contract), by request order, and
 * fine results whose document is no longer current.
 */
export function createRegenLoop(options: RegenLoopOptions): RegenLoop {
  const { port, getDoc, onResult, onError } = options;
  const partOf = options.partOf ?? firstPart;
  const idle = options.idle ?? defaultIdle;
  const wantFine = options.fine ?? true;

  let busy = false;
  let dirty = false;
  let disposed = false;
  let calls = 0;
  let seq = 0;
  let lastDelivered = 0;
  const lastRevision = new Map<Id, number>();
  const sent = new Set<string>();
  let cancelFine: (() => void) | null = null;
  let finePendingFor: WrenDoc | null = null;
  let waiters: Array<() => void> = [];
  /** The latest delivered outcome while its bodies still lack mass properties. */
  let massFor: RegenOutcome | null = null;
  /** Engine restarts seen (`onEngineRestart`): whatever was asked before one is out of date. */
  let restarts = 0;
  /** Part-level warnings of the latest result, already told. */
  let told = '';
  /** Mass properties by shape handle (reused only after a restart) and density, latest bodies. */
  let massMemo = new Map<string, MassProperties>();
  const wantMass = options.onMass !== undefined && port.massProperties !== undefined;
  /** The caller's density, `undefined` when it cannot say (a throwing resolver never breaks a regen). */
  const densityOf = (doc: WrenDoc, partId: Id): number | undefined => {
    try {
      return options.density?.(doc, partId);
    } catch {
      return undefined;
    }
  };
  /** Ask for mass properties in the regen request (cheap for this part, see `onMass`). */
  let inlineMass = !wantMass;

  const settle = () => {
    if (busy || dirty || finePendingFor || massFor) return;
    const w = waiters;
    waiters = [];
    for (const fn of w) fn();
  };

  function tell(result: RegenOutput): void {
    const warnings = result.warnings ?? [];
    const now = warnings.map((w) => w.message).join('\n');
    if (now === told) return;
    const before = told.split('\n');
    told = now;
    for (const w of warnings) if (!before.includes(w.message)) onError?.(w);
  }

  async function run(quality: MeshQuality, doc: WrenDoc): Promise<void> {
    const partId = partOf(doc);
    if (!partId) return;
    busy = true;
    calls++;
    const mySeq = ++seq;
    const era = restarts;
    try {
      const fresh = (options.attachments?.(doc) ?? []).filter(
        (a) => !sent.has(`${partId}:${a.sha256}`),
      );
      const attachments: Record<string, Uint8Array> = {};
      for (const a of fresh) attachments[a.path] = a.bytes;
      const material = doc.parts.find((p) => p.id === partId)?.material !== undefined;
      // Deferred needs the density for the separate fetch; without it, with a material, inline.
      const inline = inlineMass || (material && !options.density);
      const editing = options.preview?.(doc) ?? null;
      const result = await port.regenerate({
        doc,
        partId,
        quality,
        massProperties: inline,
        ...(fresh.length ? { attachments } : {}),
        ...(editing ? { preview: { featureId: editing } } : {}),
      });
      if (inline && wantMass && result.totalMs > INLINE_MASS_REGEN_MS) inlineMass = false;
      if (disposed) return;
      // The engine restarted meanwhile: it may have lacked files sent before, so this result may
      // miss imports. The restart asked for another one (from the engine's cache where it can).
      if (era !== restarts) return;
      for (const a of fresh) sent.add(`${partId}:${a.sha256}`);
      const stale =
        mySeq < lastDelivered ||
        result.revision <= (lastRevision.get(result.partId) ?? Number.NEGATIVE_INFINITY) ||
        partId !== partOf(getDoc()) || // another part was opened meanwhile
        (quality === 'fine' && doc !== getDoc());
      if (!stale) {
        lastDelivered = mySeq;
        lastRevision.set(result.partId, result.revision);
        const density = densityOf(doc, result.partId);
        const outcome = { result: withKnownMass(result, massMemo, density), quality, doc };
        // The memo follows the latest bodies (inline mass properties included).
        const memo = new Map<string, MassProperties>();
        for (const b of outcome.result.bodies) {
          if (b.massProperties) memo.set(massKey(b.shape, density), b.massProperties);
        }
        massMemo = memo;
        onResult(outcome);
        tell(result);
        massFor = wantMass && outcome.result.bodies.some(lacksMass) ? outcome : null;
      }
    } catch (err) {
      if (!disposed) onError?.(asKernelError(err));
    } finally {
      busy = false;
    }
  }

  /** Fetches the missing mass properties of `o` (one body at a time; yields to a new edit). */
  async function runMass(o: RegenOutcome): Promise<void> {
    if (!port.massProperties) return;
    busy = true;
    const era = restarts;
    try {
      const density = densityOf(o.doc, o.result.partId);
      const memo = new Map<string, MassProperties>();
      let spent = 0;
      let fetched = 0;
      for (const b of o.result.bodies) {
        const key = massKey(b.shape, density);
        if (b.massProperties) memo.set(key, b.massProperties);
        if (!lacksMass(b)) continue;
        const known = massMemo.get(key);
        if (known) {
          memo.set(key, known);
          continue;
        }
        // A new edit goes first; the rest waits for the next idle moment.
        if (dirty || disposed || era !== restarts) break;
        const t0 = performance.now();
        // A rejected call (worker gone) counts as a failed fetch: the result still settles.
        const r = await port.massProperties?.(b.shape, density).catch(() => null);
        spent += performance.now() - t0;
        fetched++;
        if (r?.ok) memo.set(key, r.value);
      }
      // Handles of before the restart mean nothing now; the next result brings its own.
      if (era !== restarts) return;
      massMemo = memo;
      if (fetched > 0) inlineMass = spent <= INLINE_MASS_MS;
      if (disposed || dirty || fetched === 0) return;
      const bodies = o.result.bodies.map((b) => {
        const mp = lacksMass(b) ? memo.get(massKey(b.shape, density)) : undefined;
        return mp ? { ...b, massProperties: mp } : b;
      });
      options.onMass?.({ ...o, result: { ...o.result, bodies } });
    } catch {
      // Informational only. Still settle this result (no mass shown), so no readout stays
      // "Calculating…" for ever.
      if (!disposed && !dirty) options.onMass?.(o);
    } finally {
      busy = false;
    }
  }

  function scheduleFine(doc: WrenDoc) {
    cancelFine?.();
    if (!wantFine) return;
    finePendingFor = doc;
    cancelFine = idle(() => {
      cancelFine = null;
      const target = finePendingFor;
      finePendingFor = null;
      if (disposed || !target || target !== getDoc() || dirty) {
        settle();
        return;
      }
      void run('fine', target).then(pump);
    });
  }

  function pump(): void {
    if (disposed || busy) return;
    if (!dirty && !finePendingFor && massFor) {
      const o = massFor;
      massFor = null;
      void runMass(o).then(pump);
      return;
    }
    if (dirty) {
      dirty = false;
      cancelFine?.();
      cancelFine = null;
      finePendingFor = null;
      const doc = getDoc();
      void run('coarse', doc).then(() => {
        if (!dirty) scheduleFine(doc);
        pump();
      });
      return;
    }
    settle();
  }

  const request = () => {
    if (disposed) return;
    dirty = true;
    pump();
  };
  const unlisten = onEngineRestart(port, () => {
    restarts++;
    sent.clear();
    massMemo = new Map();
    massFor = null;
    request();
  });

  return {
    request,
    whenIdle() {
      if (!busy && !dirty && !finePendingFor && !massFor) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
    async exclusive(fn) {
      while (busy || dirty || finePendingFor || massFor) {
        await new Promise<void>((resolve) => waiters.push(resolve));
        if (disposed) break;
      }
      busy = true;
      try {
        return await fn();
      } finally {
        busy = false;
        dirty = true;
        pump();
      }
    },
    get calls() {
      return calls;
    },
    get sentAttachments() {
      return sent;
    },
    forget(partId) {
      lastRevision.delete(partId);
      for (const k of [...sent]) if (k.startsWith(`${partId}:`)) sent.delete(k);
    },
    dispose() {
      disposed = true;
      unlisten();
      cancelFine?.();
      const w = waiters;
      waiters = [];
      for (const fn of w) fn();
    },
  };
}

/** Selection → persistent reference, exports and imports, all against the latest regen. */
export interface Modeling {
  readonly port: ModelingPort;
  refFor(partId: Id, query: EntityQuery): Promise<EntityRef | null>;
  /** With `options.pmi`: the PMI report too (M5a). */
  exportPart(partId: Id, format: ExportFormat, options?: ExportOptions): Promise<ExportResult>;
  bodyMeshes: ModelingApi['bodyMeshes'];
  closePart(partId: Id): Promise<void>;
  /** Exact measurement on the latest regen (M2). */
  measure(partId: Id, a: MeasureTarget, b?: MeasureTarget): Promise<Result<Measurement>>;
}

export function createModeling(port: ModelingPort): Modeling {
  return {
    port,
    async measure(partId, a, b) {
      if (!port.measure)
        return {
          ok: false,
          error: { code: 'INTERNAL', message: 'This geometry engine cannot measure.' },
        };
      try {
        return await port.measure(partId, a, b);
      } catch (err) {
        return { ok: false, error: asKernelError(err) };
      }
    },
    async refFor(partId, query) {
      try {
        return await port.refFor(partId, query);
      } catch {
        return null;
      }
    },
    async exportPart(partId, format, options) {
      try {
        return await port.exportPart(partId, format, options);
      } catch (err) {
        return { ok: false, error: asKernelError(err) };
      }
    },
    async bodyMeshes(partId, options) {
      try {
        return await port.bodyMeshes(partId, options);
      } catch (err) {
        return { ok: false, error: asKernelError(err) };
      }
    },
    async closePart(partId) {
      try {
        await port.closePart(partId);
      } catch {
        // Closing is best-effort.
      }
    },
  };
}
