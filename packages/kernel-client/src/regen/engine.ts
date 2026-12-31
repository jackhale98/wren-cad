/**
 * The regeneration engine (PLAN §4, §7.3): walks a part's feature list inside the kernel worker,
 * resolves persistent references, drives the kernel one feature at a time and serves unchanged
 * features from a per-part, content-addressed result cache.
 *
 * Model state while walking: an ordered body table (`B<featureId>` → shape), the solved sketches
 * and the construction planes produced so far. Every feature result is a *delta* on that state
 * (bodies set / removed, a sketch, a plane) stored in a cache entry that owns the shape handles it
 * created; deltas never reference handles owned by other entries, so evicting an entry that the
 * latest regen did not use can never invalidate a live state.
 *
 * Cache key of a feature = hash(feature definition without name/suppressed, evaluated values,
 * resolved references as (input content key, kind, index), frames, and the content keys of the
 * bodies it may act on). Content keys chain, so editing feature k changes the keys of k and of
 * every feature that consumes its output, and nothing upstream. Annotations (M4) are part-level
 * and resolved after the walk (annotations.ts): they never enter a feature's key.
 *
 * Failure semantics (ADR-120): a failing (`error` / `needsAttention`) feature is skipped, the state
 * keeps its pre-feature geometry and later features go on from there. Its id joins the failed set
 * and the bodies it would have acted on are tainted (they lack what it does). A later feature is
 * `blocked`, and fails in the same way for the ones after it, only when it needs what is missing:
 * it references the failed feature by name tag, one of its references is not found on a tainted
 * body or only under another name, or the only body it could act on was never made.
 *
 * Module map (H1): this file keeps orchestration only, i.e. the public API, the regen walk
 * (`regen`), one feature (`runFeature`) and the per-type dispatch (`planFeature`). Shared services
 * (kernel, sketch solver, per-handle caches) are in core.ts (`EngineCore`, the explicit context the
 * executors take), the feature-result cache in result-cache.ts, internal state in state.ts, public
 * types in types.ts (re-exported here), reference resolution in refs.ts, `AttentionCause`
 * attribution in attribution.ts, body / sketch outputs in outputs.ts, small helpers (errors, the
 * open-surface guard) in helpers.ts and the feature executors in exec-sketch.ts, exec-solids.ts,
 * exec-modify.ts, exec-copies.ts, exec-holes.ts, exec-datums.ts and exec-import.ts.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type {
  AnchorAnswer,
  AnchorQuery,
  AttentionCause,
  BodyResult,
  EntityQuery,
  EntityRef,
  ExportFormat,
  ExportOptions,
  Feature,
  Id,
  KernelError,
  MassProperties,
  Measurement,
  MeasureTarget,
  MeshBuffers,
  MeshQuality,
  PartConnectors,
  PmiImportResult,
  RegenRequest,
  RegenSlot,
  Result,
  ShapeForDrawing,
  ShapeHandle,
  SketchResult,
  Vec3,
} from '@wren-cad/contracts';
import { copiedFeatures, evaluateFeatureValues, featureReferences } from '@wren-cad/document';
import { zipSync } from 'fflate';
import type { MeasureSubject } from '../kernel-api';
import { queryAnchors, resolveAnnotations } from './annotations';
import { attachCauses, fieldLabel, lostTo, walkDelta, walkEntry } from './attribution';
import { nameTags, newWalk, pushWalk, type WalkEntry } from './cause';
import { type CompareOutput, type DiffSide, geometricDiff } from './compare';
import { ConnectorReader, Unreadable } from './connectors';
import { EngineCore } from './core';
import { planCopy } from './exec-copies';
import { planAxis, planPlane, planPoint } from './exec-datums';
import { planHole, planThread } from './exec-holes';
import { planImport } from './exec-import';
import { planBoolean, planDraft, planEdgeOp, planPushPull, planShell } from './exec-modify';
import { planSketch } from './exec-sketch';
import { planSolid, planSweepLoft } from './exec-solids';
import { type SketchGenerated, sketchEntityGenerated } from './generated';
import { hashKey } from './hash';
import { allBodiesFor, definition, isVolatile, kerr, meshOnlyError } from './helpers';
import { sha256Hex } from './imports';
import { bodyResult, densityOf, referenceResults, sketchResult } from './outputs';
import type { ImportedPmi } from './pmi';
import { facesPreview, featurePreview, notePreview, previewWalk } from './preview';
import { absorbedInto, fingerprintOf, rememberAbsorbed } from './refs';
import {
  capitalise,
  DEFAULT_VERSION_SLOTS,
  isSlot,
  ResultCache,
  slotLabel,
  validSlots,
  validSpare,
} from './result-cache';
import {
  type BodyState,
  type EntryResult,
  ModelState,
  type PartCache,
  type Planned,
  primaryNaming,
  type WalkContext,
} from './state';
import type {
  ExportResult,
  ImportResult,
  RegenEngineDeps,
  RegenEngineOptions,
  RegenFeatureStatus,
  RegenMemoryStats,
  RegenOutput,
} from './types';

export {
  type ExportResult,
  type ImportResult,
  MESH_QUALITY,
  type ReboundRef,
  type RegenEngineDeps,
  type RegenEngineOptions,
  type RegenFeatureStatus,
  type RegenMemoryStats,
  type RegenOutput,
  type RegenSlotStats,
  type RegenUnresolvedRef,
  type SketchSolve,
} from './types';

// ---------------------------------------------------------------------------------------------
// Crashes
// ---------------------------------------------------------------------------------------------

/** Ends an attempt at a regeneration: the kernel instance is gone, `regen` starts again. */
class KernelCrash extends Error {
  /** The walk before the attempt, which must not leave its own behind. */
  readonly prevWalk: PartCache['walk'];
  constructor(prevWalk: PartCache['walk']) {
    super('The geometry engine crashed');
    this.prevWalk = prevWalk;
  }
}

/** Mass properties, as `massProperties` and a regeneration both call them in crash keys. */
const MASS = 'Calculating the mass';

/** Attempts a regeneration gets beyond two per feature: bodies, sketches and the other outputs. */
const MAX_OUTPUT_CRASHES = 16;

const leftOut = (what: string, crash: KernelError): KernelError =>
  kerr('OPERATION_FAILED', `${what} crashed the geometry engine and is left out`, {
    hint: 'The rest of the model is not affected.',
    ...(crash.detail === undefined ? {} : { detail: crash.detail }),
  });

// ---------------------------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------------------------

export class RegenEngine {
  /** The kernel, the sketch solver and the per-handle caches the feature executors share. */
  private readonly core: EngineCore;
  /** Per-part, per-slot feature-result caches. */
  private readonly cache: ResultCache;
  private readonly now: () => number;
  /** Serialises engine calls (Comlink may interleave async calls). */
  private queue: Promise<unknown> = Promise.resolve();

  /** M5a: the drawing font's TTF bytes, for stroked text in presentation PMI. */
  private readonly pmiFont: () => Promise<Uint8Array>;

  constructor(deps: RegenEngineDeps) {
    this.core = new EngineCore(deps);
    this.pmiFont =
      deps.pmiFont ?? (() => import('@wren-cad/drawing/font').then((m) => m.loadDrawingFont()));
    this.cache = new ResultCache(
      this.core,
      validSpare(deps.options?.maxSpareResults),
      validSlots(deps.options?.maxVersionSlots) ?? DEFAULT_VERSION_SLOTS,
    );
    this.now = deps.options?.now ?? (() => performance.now());
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    // A crash in a call that does not go through the engine is dealt with before the next one.
    const next = async () => {
      await this.recover();
      return fn();
    };
    const run = this.queue.then(next, next);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * After a crash (Wasm trap): every result and handle of the dead instance is forgotten and a
   * fresh instance is loaded. Does nothing while the kernel is fine. The slots are empty
   * afterwards: a caller regenerates (with all its attachments: the imported shapes are gone too).
   */
  private async recover(): Promise<void> {
    if (!this.core.crashed()) return;
    this.core.reset();
    this.cache.reset();
    const r = await this.core.kernel.restart?.();
    if (r && !r.ok) {
      throw new Error(`The geometry engine crashed and could not be restarted: ${r.error.message}`);
    }
  }

  /** Restarts the kernel if a call outside the engine crashed it. Never rejects. */
  settle(): Promise<void> {
    return this.serial(async () => undefined).catch(() => undefined);
  }

  /**
   * `serial` for a call that answers with a `Result`: a crash in it restarts the kernel and becomes
   * an error of this call. `key` identifies the inputs by content, so the same call is refused
   * after its second crash: the app repeats some calls after every regen, and each restart asks
   * for one.
   */
  private guarded<R extends { ok: boolean }>(
    what: string,
    key: () => unknown,
    fn: () => Promise<R>,
  ): Promise<R | { ok: false; error: KernelError }> {
    const failed = (crash: KernelError) => ({
      ok: false as const,
      error: kerr('OPERATION_FAILED', `${what} crashed the geometry engine`, {
        hint: 'The engine has restarted and your document is safe.',
        ...(crash.detail === undefined ? {} : { detail: crash.detail }),
      }),
    });
    return this.serial(async () => {
      const refused = this.core.crashes.empty
        ? undefined
        : this.core.crashes.refused(hashKey({ t: 'call', what, key: key() }));
      if (refused) return failed(refused);
      const id = { t: 'call', what, key: key() };
      let r: R;
      try {
        r = await fn();
      } catch (e) {
        if (!this.core.crashed()) throw e;
        r = { ok: false } as R; // replaced below
      }
      const crash = this.core.crashed();
      if (!crash) return r;
      this.core.crashes.note(hashKey(id), crash);
      await this.recover();
      return failed(crash);
    });
  }

  /** Content of a slot's latest state, for crash keys. */
  private contentOf(partId: Id, slot: RegenSlot): unknown {
    return this.cache.slotCache(partId, slot)?.latest?.bodies.map((b) => [b.id, b.key]) ?? null;
  }

  // -------------------------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------------------------

  /**
   * Regenerates a part in `request.slot` (default `'main'`). Each slot keeps its own cache,
   * latest state and revision counter, so a version slot never disturbs the live model.
   * Rejects with a `TypeError` for a malformed slot (a programming error, not a model error).
   */
  regenerate(request: RegenRequest): Promise<RegenOutput> {
    const slot: unknown = request.slot ?? 'main';
    if (!isSlot(slot)) {
      return Promise.reject(new TypeError(`Invalid regen slot ${JSON.stringify(slot)}`));
    }
    return this.serial(() => this.regen(request, slot));
  }

  /**
   * Changes the cache budget at runtime (e.g. the tablet/phone tier). `maxSpareResults` takes
   * effect at the next regen of each slot, which evicts down to the new bound; a lower
   * `maxVersionSlots` releases the least recently used version slots at once.
   */
  configure(
    options: Pick<RegenEngineOptions, 'maxSpareResults' | 'maxVersionSlots'>,
  ): Promise<void> {
    return this.serial(async () => {
      const spare = validSpare(options.maxSpareResults);
      if (spare !== undefined) {
        this.cache.maxSpare = spare;
        this.cache.auto = false;
      }
      const slots = validSlots(options.maxVersionSlots);
      if (slots !== undefined) {
        this.cache.maxSlots = slots;
        for (const partId of [...this.cache.parts.keys()]) await this.cache.evictSlots(partId);
      }
    });
  }

  /** Live model only (`'main'`): selection never refers to a version slot. */
  refFor(partId: Id, query: EntityQuery): Promise<EntityRef | null> {
    return this.serial(async () => {
      const latest = this.cache.slotCache(partId, 'main')?.latest;
      const body = latest?.bodies.find((b) => b.id === query.bodyId);
      if (!body) return null;
      const entry = body.naming.find((n) => n.kind === query.kind && n.index === query.index);
      if (!entry) return null;
      const fp = await this.core.fingerprints(body.shape);
      const ref: EntityRef = { name: entry.name, kind: query.kind };
      const fingerprint = fp ? fingerprintOf(fp, query.kind, query.index) : undefined;
      if (fingerprint) ref.fingerprint = fingerprint;
      // What the picked face/edge has absorbed now: later `grown` checks only count names
      // absorbed after the pick (ADR-084 amendment).
      if (fingerprint && query.kind !== 'vertex' && latest?.merged) {
        const pc = this.cache.slotCache(partId, 'main');
        if (pc) {
          rememberAbsorbed(pc, ref, absorbedInto(latest.merged, query.kind, entry.name));
        }
      }
      return ref;
    });
  }

  /**
   * Exact measurement on the latest regen of a part (M2). Body targets resolve exactly as
   * `refFor` does: the body by its `BodyResult` id, `index` = the mesh face/edge (TopExp) ordinal
   * of that body's shape; vertices by TopExp vertex index.
   */
  measure(partId: Id, a: MeasureTarget, b?: MeasureTarget): Promise<Result<Measurement>> {
    const key = () => [this.contentOf(partId, 'main'), a, b ?? null];
    return this.guarded('Measuring this', key, async (): Promise<Result<Measurement>> => {
      const latest = this.cache.slotCache(partId, 'main')?.latest;
      if (!latest) {
        return {
          ok: false,
          error: kerr('INVALID_INPUT', 'This part has not been regenerated yet', {
            hint: 'Regenerate the part before measuring.',
          }),
        };
      }
      const sa = await this.measureSubject(latest.bodies, a);
      if ('code' in sa) return { ok: false, error: sa };
      if (b === undefined) return this.core.kernel.measureShapes(sa);
      const sb = await this.measureSubject(latest.bodies, b);
      if ('code' in sb) return { ok: false, error: sb };
      return this.core.kernel.measureShapes(sa, sb);
    });
  }

  private async measureSubject(
    bodies: BodyState[],
    t: MeasureTarget,
  ): Promise<MeasureSubject | KernelError> {
    if ('point' in t) {
      if (!t.point.every((v) => Number.isFinite(v))) {
        return kerr('INVALID_INPUT', 'A measure point needs finite coordinates');
      }
      return { point: t.point };
    }
    const body = bodies.find((x) => x.id === t.bodyId);
    if (!body) {
      return kerr('UNRESOLVED_REFERENCE', 'The picked body is no longer in the model', {
        hint: 'Pick it again.',
        entityRefs: [t.bodyId],
      });
    }
    if (body.meshOnly) return meshOnlyError('measured exactly', body.id);
    const fp = await this.core.fingerprints(body.shape);
    const count =
      t.kind === 'face'
        ? fp?.faces.length
        : t.kind === 'edge'
          ? fp?.edges.length
          : fp?.vertices.length;
    if (!Number.isInteger(t.index) || t.index < 0 || (count !== undefined && t.index >= count)) {
      return kerr('UNRESOLVED_REFERENCE', `The picked ${t.kind} is no longer on the body`, {
        hint: 'Pick it again.',
        entityRefs: [t.bodyId],
      });
    }
    return { shape: body.shape, kind: t.kind, index: t.index };
  }

  /** `ModelingApi.bodyMeshes`: not cached, so an export never changes what the viewport shows. */
  bodyMeshes(
    partId: Id,
    options: Pick<ExportOptions, 'bodies' | 'linearDeflection' | 'angularDeflection'> = {},
  ): Promise<Result<{ id: string; mesh: MeshBuffers }[]>> {
    const key = () => [this.contentOf(partId, 'main'), options];
    return this.guarded('Exporting the part', key, async () => {
      const wanted = options.bodies;
      const bodies = (this.cache.slotCache(partId, 'main')?.latest?.bodies ?? []).filter(
        (b) => wanted === undefined || wanted.includes(b.id),
      );
      if (bodies.length === 0) {
        return { ok: false, error: kerr('INVALID_INPUT', 'There are no bodies to export') };
      }
      const out: { id: string; mesh: MeshBuffers }[] = [];
      for (const b of bodies) {
        const m = await this.core.kernel.mesh(b.shape, {
          linearDeflection: options.linearDeflection ?? 0.02,
          angularDeflection: options.angularDeflection ?? 0.25,
          relative: false,
        });
        if (!m.ok) return m;
        out.push({ id: b.id, mesh: m.value });
      }
      return { ok: true, value: out };
    });
  }

  exportPart(partId: Id, format: ExportFormat, options: ExportOptions = {}): Promise<ExportResult> {
    const key = () => [this.contentOf(partId, 'main'), format, options];
    return this.guarded('Exporting the part', key, async (): Promise<ExportResult> => {
      const latest = this.cache.slotCache(partId, 'main')?.latest;
      if (!latest) {
        return {
          ok: false,
          error: kerr('INVALID_INPUT', 'This part has not been regenerated yet', {
            hint: 'Regenerate the part before exporting.',
          }),
        };
      }
      const wanted = options.bodies;
      const bodies = latest.bodies.filter((b) => wanted === undefined || wanted.includes(b.id));
      if (bodies.length === 0) {
        return { ok: false, error: kerr('INVALID_INPUT', 'There are no bodies to export') };
      }
      const base = latest.partName.trim() || 'Part';
      const shapes = bodies.map((b, i) => ({
        shape: b.shape,
        name: bodies.length === 1 ? base : `${base} ${i + 1}`,
      }));
      const opts: ExportOptions = { ...options };
      delete opts.bodies;
      if (format === 'step' && options.pmi) {
        // M5a (ADR-100): AP242 with semantic (and presentation) PMI, one file.
        if (options.stepSchema !== undefined && options.stepSchema !== 'AP242') {
          return {
            ok: false,
            error: kerr('INVALID_INPUT', 'PMI is written in STEP AP242 only', {
              hint: 'Choose AP242, or export without PMI.',
            }),
          };
        }
        const exportPmi = this.core.kernel.exportStepPmi;
        if (!exportPmi) {
          return {
            ok: false,
            error: kerr(
              'UNSUPPORTED_FEATURE',
              'This kernel build cannot write model dimensions and tolerances (PMI) yet',
              { hint: 'Export without PMI, or update Wren.', detail: 'exportStepPmi' },
            ),
          };
        }
        const { planStepPmi } = await import('./pmi');
        const plan = await planStepPmi(this.core, latest, bodies, options, this.pmiFont);
        if (!plan.ok) return plan;
        const w = await exportPmi.call(this.core.kernel, shapes, plan.value.items, {
          ...opts,
          stepSchema: 'AP242',
        });
        if (!w.ok) return w;
        const file = w.value.files[0];
        if (!file)
          return { ok: false, error: kerr('OPERATION_FAILED', 'Writing the STEP file failed') };
        // One report: what the worker left out, then what the façade left out or noted.
        const k = w.value.report;
        const notes = [...plan.value.notes, ...k.notes];
        return {
          ok: true,
          bytes: file.bytes,
          pmi: {
            exported: k.exported,
            skipped: [...plan.value.report.skipped, ...k.skipped],
            ...(notes.length > 0 ? { notes } : {}),
          },
        };
      }
      if (format === 'step') opts.stepSchema = options.stepSchema ?? 'AP214';
      const r = await this.core.kernel.exportShapes(shapes, format, opts);
      if (!r.ok) return r;
      const files = r.value;
      if (files.length === 1) return { ok: true, bytes: (files[0] as { bytes: Uint8Array }).bytes };
      const entries: Record<string, Uint8Array> = {};
      files.forEach((f, i) => {
        let name = f.name || `body-${i + 1}.${format}`;
        if (!name.toLowerCase().endsWith(`.${format}`)) name = `${name}.${format}`;
        while (name in entries) name = `${i + 1}-${name}`;
        entries[name] = f.bytes;
      });
      return { ok: true, bytes: zipSync(entries, { level: 6 }) };
    });
  }

  /**
   * M4 (ADR-090 decision 14): the final shape of the latest regen of a part in `slot`, for the
   * drawing worker's HLR. One BREP of the solid and sheet bodies (a compound when there are
   * several, in body order; mesh-only reference bodies have no B-rep and are left out), and the
   * persistent name of every face and edge in `TopExp::MapShapes` order of that BREP: the bodies'
   * own maps concatenated (bodies share no sub-shapes, and the BREP format keeps sub-shape order).
   * Alias entries (ADR-078) are not names here: each sub-shape gets its primary name.
   *
   * `key` hashes the bodies' content keys (equal keys = equal shapes and names; it moves only
   * when the geometry or naming may have, not for annotation or configuration-only edits).
   * `bounds` is the union of the bodies' cheap boxes (ADR-084). The bytes are a fresh buffer the
   * caller transfers.
   */
  shapeForDrawing(partId: Id, slot: RegenSlot = 'main'): Promise<Result<ShapeForDrawing>> {
    const key = () => this.contentOf(partId, slot);
    const what = 'Preparing the part for the drawing';
    return this.guarded(what, key, async (): Promise<Result<ShapeForDrawing>> => {
      if (!isSlot(slot)) {
        return {
          ok: false,
          error: kerr('INVALID_INPUT', `${JSON.stringify(slot)} is not a regen slot`, {
            hint: "Use 'main', 'version:<id>' or 'config:<id>'.",
          }),
        };
      }
      const latest = this.cache.slotCache(partId, slot)?.latest;
      if (!latest) {
        return {
          ok: false,
          error: kerr('INVALID_INPUT', `${capitalise(slotLabel(slot))} has not been regenerated`, {
            hint: 'Regenerate the part before drawing it.',
          }),
        };
      }
      const bodies = latest.bodies.filter((b) => !b.meshOnly);
      if (bodies.length === 0) {
        return {
          ok: false,
          error: kerr('INVALID_INPUT', 'The part has no solid bodies to draw', {
            hint: 'Mesh reference bodies (STL, OBJ, 3MF, GLB) cannot be drawn.',
          }),
        };
      }
      const faceNames: string[] = [];
      const edgeNames: string[] = [];
      const min: Vec3 = [Infinity, Infinity, Infinity];
      const max: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const b of bodies) {
        const bb = await this.core.boundsOf(b.shape);
        if (!bb) {
          return {
            ok: false,
            error: kerr('OPERATION_FAILED', 'The part could not be prepared for the drawing', {
              entityRefs: [b.id],
            }),
          };
        }
        const faces: string[] = Array(bb.faceCount).fill('');
        const edges: string[] = Array(bb.edgeCount).fill('');
        for (const n of primaryNaming(b.naming)) {
          if (n.kind === 'face' && n.index < faces.length) faces[n.index] = n.name;
          else if (n.kind === 'edge' && n.index < edges.length) edges[n.index] = n.name;
        }
        faceNames.push(...faces);
        edgeNames.push(...edges);
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k] as number, bb.bbox.min[k] as number);
          max[k] = Math.max(max[k] as number, bb.bbox.max[k] as number);
        }
      }
      const r = await this.core.kernel.exportShapes(
        bodies.map((b) => ({ shape: b.shape, name: b.id })),
        'brep',
      );
      if (!r.ok) return r;
      const file = r.value[0];
      if (!file) return { ok: false, error: kerr('OPERATION_FAILED', 'Writing the BREP failed') };
      return {
        ok: true,
        value: {
          key: hashKey({ t: 'shapeForDrawing', bodies: bodies.map((b) => [b.id, b.key]) }),
          brep: file.bytes,
          edgeNames,
          faceNames,
          bounds: { min, max },
        },
      };
    });
  }

  /**
   * M6 (ADR-110): what a mate can use of every body of the latest regen (connectors.ts). Reads the
   * slot, never changes it. Mesh-only reference bodies have no exact geometry and are left out.
   * Long reads are done in slices with other calls in between; a regen that comes in between makes
   * the answer worthless, and the call says so.
   */
  async connectors(partId: Id, slot: RegenSlot = 'main'): Promise<Result<PartConnectors>> {
    const key = () => this.contentOf(partId, slot);
    const invalid = (message: string, hint: string) => ({
      ok: false as const,
      error: kerr('INVALID_INPUT', message, { hint }),
    });
    let reader: ConnectorReader | null = null;
    let revision = 0;
    for (;;) {
      const r = await this.guarded(
        'Reading the mate geometry',
        key,
        async (): Promise<Result<boolean>> => {
          const pc = isSlot(slot) ? this.cache.slotCache(partId, slot) : null;
          if (!pc?.latest) {
            return invalid(
              'This part has not been regenerated yet',
              'Regenerate the part before reading its mate geometry.',
            );
          }
          if (reader && pc.revision !== revision) {
            return invalid('The part changed while its mate geometry was read', 'Read it again.');
          }
          revision = pc.revision;
          reader ??= new ConnectorReader(
            this.core,
            pc.latest.bodies.filter((b) => !b.meshOnly),
          );
          try {
            return { ok: true, value: await reader.slice() };
          } catch (e) {
            if (!(e instanceof Unreadable)) throw e;
            return {
              ok: false,
              error: kerr('OPERATION_FAILED', 'The mate geometry of the part could not be read', {
                entityRefs: [e.bodyId],
              }),
            };
          }
        },
      );
      if (!r.ok) return r;
      // `reader` is only assigned in the callback, which control flow analysis does not see.
      const bodies = (reader as ConnectorReader | null)?.out ?? [];
      if (r.value) return { ok: true, value: { revision, bodies } };
    }
  }

  /**
   * M4 (ADR-092 proposal 2): anchors of arbitrary refs in the latest regen of a part in `slot`,
   * resolved with the annotation rules (`queryAnchors`), one answer per query in order. For
   * dimensions that are not annotations yet (the drawing import's promoted fillet, chamfer and
   * revolve values). Reads the slot, never changes it.
   */
  annotationAnchors(
    partId: Id,
    queries: readonly AnchorQuery[],
    slot: RegenSlot = 'main',
  ): Promise<Result<AnchorAnswer[]>> {
    const key = () => [this.contentOf(partId, slot), queries];
    const what = 'Finding the dimensioned geometry';
    return this.guarded(what, key, async (): Promise<Result<AnchorAnswer[]>> => {
      if (!isSlot(slot)) {
        return {
          ok: false,
          error: kerr('INVALID_INPUT', `${JSON.stringify(slot)} is not a regen slot`, {
            hint: "Use 'main', 'version:<id>' or 'config:<id>'.",
          }),
        };
      }
      const context = this.cache.slotCache(partId, slot)?.latest?.context;
      if (!context) {
        return {
          ok: false,
          error: kerr('INVALID_INPUT', `${capitalise(slotLabel(slot))} has not been regenerated`, {
            hint: 'Regenerate the part first.',
          }),
        };
      }
      return { ok: true, value: await queryAnchors(this.core, context, queries) };
    });
  }

  /**
   * M5a (ADR-100, proposed for the contract): the PMI of STEP import feature `featureId` in the
   * latest regen of `slot`, its targets mapped to the feature's persistent names (with
   * fingerprints), for the app to turn into part annotations. Reads the slot, never changes it.
   */
  importedPmi(partId: Id, featureId: Id, slot: RegenSlot = 'main'): Promise<Result<ImportedPmi>> {
    const key = () => [this.contentOf(partId, slot), featureId];
    const what = 'Reading the file’s dimensions';
    return this.guarded(what, key, async (): Promise<Result<ImportedPmi>> => {
      const context = isSlot(slot)
        ? this.cache.slotCache(partId, slot)?.latest?.context
        : undefined;
      if (!context) {
        return {
          ok: false,
          error: kerr('INVALID_INPUT', 'This part has not been regenerated yet', {
            hint: 'Regenerate the part first.',
          }),
        };
      }
      const { importedPmi } = await import('./pmi');
      return importedPmi(this.core, context, featureId);
    });
  }

  /**
   * ADR-101 (proposed for the contract): what entity `entityId` of sketch `sketchId` generated in
   * the latest regen of `slot`: per consuming feature the faces, edges or vertices it made from
   * the entity, by persistent name, each followed to the final state (present, merged, split,
   * removed), and one `outcome` that is `unique` only when that is exactly one sub-shape
   * (generated.ts). Deterministic; reads the slot, never changes it.
   */
  sketchGenerated(
    partId: Id,
    sketchId: Id,
    entityId: Id,
    slot: RegenSlot = 'main',
  ): Promise<Result<SketchGenerated>> {
    return this.serial(async (): Promise<Result<SketchGenerated>> => {
      const context = isSlot(slot)
        ? this.cache.slotCache(partId, slot)?.latest?.context
        : undefined;
      if (!context) {
        return {
          ok: false,
          error: kerr('INVALID_INPUT', 'This part has not been regenerated yet', {
            hint: 'Regenerate the part first.',
          }),
        };
      }
      return { ok: true, value: sketchEntityGenerated(context, sketchId, entityId) };
    });
  }

  async importFile(bytes: Uint8Array, format: ExportFormat): Promise<ImportResult> {
    const sha = await sha256Hex(bytes);
    return this.guarded(
      'Reading this file',
      () => sha,
      async (): Promise<ImportResult> => {
        const withPmi = format === 'step' ? this.core.kernel.importShapesWithPmi : undefined;
        const r: Result<{
          bodies: { shape: ShapeHandle; name?: string }[];
          pmi?: PmiImportResult;
        }> = withPmi
          ? await withPmi.call(this.core.kernel, bytes, format)
          : await this.core.kernel
              .importShapes(bytes, format)
              .then((x) => (x.ok ? { ok: true as const, value: { bodies: x.value } } : x));
        if (!r.ok) return r;
        const out: { shape: ShapeHandle; mesh: MeshBuffers; name?: string }[] = [];
        for (const b of r.value.bodies) {
          const m = await this.core.kernel.mesh(b.shape, {
            ...this.core.quality.fine,
            relative: true,
          });
          if (!m.ok) {
            for (const x of r.value.bodies) await this.core.kernel.release(x.shape);
            return m;
          }
          out.push(
            b.name === undefined
              ? { shape: b.shape, mesh: m.value }
              : { shape: b.shape, name: b.name, mesh: m.value },
          );
        }
        // M5a: a STEP file's PMI on the returned bodies' indices (contract `importFile`).
        return r.value.pmi
          ? { ok: true, bodies: out, pmi: r.value.pmi }
          : { ok: true, bodies: out };
      },
    );
  }

  /** Releases a part's cached results and shapes: every slot, or only `slot`. */
  closePart(partId: Id, slot?: RegenSlot): Promise<void> {
    return this.serial(async () => {
      const slots = this.cache.parts.get(partId);
      if (!slots) return;
      for (const pc of [...slots.values()]) {
        if (slot === undefined || pc.slot === slot) await this.cache.releaseSlot(partId, pc);
      }
    });
  }

  /**
   * Geometric compare (PLAN §8A.3) of the latest regens of a part in slots `a` and `b`: B − A
   * (added) and A − B (removed) meshed at `quality`, their volumes, and each side's mass
   * properties and bounding box. Mesh-only reference bodies and sheets are left out with a
   * warning. Missing slots and failed booleans are `KernelError`s; this never throws.
   */
  compare(
    partId: Id,
    a: RegenSlot,
    b: RegenSlot,
    quality: MeshQuality,
  ): Promise<Result<CompareOutput>> {
    const key = () => [this.contentOf(partId, a), this.contentOf(partId, b), quality];
    return this.guarded('Comparing', key, async (): Promise<Result<CompareOutput>> => {
      for (const s of [a, b] as unknown[]) {
        if (!isSlot(s)) {
          return {
            ok: false,
            error: kerr('INVALID_INPUT', `${JSON.stringify(s)} is not a version to compare`, {
              hint: "Use 'main' or 'version:<id>'.",
            }),
          };
        }
      }
      if (quality !== 'coarse' && quality !== 'fine') {
        return { ok: false, error: kerr('INVALID_INPUT', 'Mesh quality must be coarse or fine') };
      }
      const warnings: KernelError[] = [];
      const sides: DiffSide[] = [];
      for (const s of [a, b]) {
        const pc = this.cache.slotCache(partId, s);
        if (!pc?.latest) {
          return {
            ok: false,
            error: kerr('INVALID_INPUT', `${capitalise(slotLabel(s))} has not been regenerated`, {
              hint:
                s === 'main'
                  ? 'Regenerate the part before comparing.'
                  : `Regenerate the part in slot "${s}" before comparing; older version slots are released to save memory.`,
            }),
          };
        }
        pc.used = ++this.cache.slotTick;
        sides.push(await this.diffSide(pc, warnings));
      }
      const kernel = this.core.kernel;
      const r = await geometricDiff(
        {
          exec: (f, i) => this.core.exec(f, i),
          mesh: (shape, options) => kernel.mesh(shape, options),
          massProperties: (shape, density) => kernel.massProperties(shape, density),
          release: (shape) => kernel.release(shape),
        },
        sides[0] as DiffSide,
        sides[1] as DiffSide,
        { ...this.core.quality[quality], relative: true },
      );
      if (r.ok && warnings.length > 0) r.value.warnings = warnings;
      return r;
    });
  }

  /** The solid bodies of a slot's latest regen; mesh-only bodies and sheets become warnings. */
  private async diffSide(pc: PartCache, warnings: KernelError[]): Promise<DiffSide> {
    const latest = pc.latest as NonNullable<PartCache['latest']>;
    const label = slotLabel(pc.slot);
    const side: DiffSide = { label, bodies: [], keys: [] };
    if (latest.density !== undefined) side.density = latest.density;
    for (const body of latest.bodies) {
      if (body.meshOnly) {
        warnings.push(
          kerr('UNSUPPORTED_FEATURE', `A mesh reference body in ${label} is not compared`, {
            entityRefs: [body.id],
          }),
        );
        continue;
      }
      const mp = await this.core.massOf(body.shape);
      if (!mp || !(Math.abs(mp.volume) > 0)) {
        warnings.push(
          kerr('UNSUPPORTED_FEATURE', `A body without volume in ${label} is not compared`, {
            entityRefs: [body.id],
          }),
        );
        continue;
      }
      side.bodies.push({ shape: body.shape, naming: body.naming });
      side.keys.push(body.key);
    }
    return side;
  }

  /**
   * `KernelApi.massProperties` through the engine (ADR-084): serialised with regens, and for
   * shapes the regen cache owns, memoised per handle and density with the mass properties regens
   * compute, so the app's deferred fetch after a regen never integrates a body twice.
   */
  massProperties(shape: ShapeHandle, density?: number): Promise<Result<MassProperties>> {
    const key = () => this.contentOfShape(shape);
    return this.guarded(MASS, key, async (): Promise<Result<MassProperties>> => {
      const valid = density === undefined || (Number.isFinite(density) && density > 0);
      if (valid && this.core.ownedHandles.has(shape)) {
        const mp = await this.core.massOf(shape, density);
        if (mp) return { ok: true, value: mp };
      }
      return this.core.kernel.massProperties(shape, density);
    });
  }

  /** Content key of a body of a latest state; the handle itself for any other shape. */
  private contentOfShape(shape: ShapeHandle): string | ShapeHandle {
    for (const slots of this.cache.parts.values()) {
      for (const pc of slots.values()) {
        const b = pc.latest?.bodies.find((x) => x.shape === shape);
        if (b) return b.key;
      }
    }
    return shape;
  }

  /** Is `shape` owned by the regen cache (released by the engine, never by callers)? */
  ownsHandle(shape: ShapeHandle): boolean {
    return this.core.ownedHandles.has(shape);
  }

  /** Diagnostics: cache entries and owned handles of one slot of a part (default `'main'`). */
  stats(partId: Id, slot: RegenSlot = 'main'): { entries: number; handles: number } | null {
    const pc = this.cache.slotCache(partId, slot);
    if (!pc) return null;
    let handles = 0;
    for (const e of pc.entries.values()) handles += e.owned.length;
    return { entries: pc.entries.size, handles };
  }

  /**
   * Memory guard (PLAN H1): cache entries and owned shape handles of every part and slot, the
   * per-handle caches and the configured bounds. Stable diagnostics surface: `ownedHandles` must
   * equal `handles` plus every slot's `importHandles`, and all of them drop to 0 once every part
   * is closed (`closePart`). Engine-side only; the façade's live handles and Wasm heap are added by
   * `ModelingApiInternals.memoryStats`.
   */
  memoryStats(): RegenMemoryStats {
    return { ...this.cache.memoryStats(), shapeCaches: this.core.shapeCacheStats() };
  }

  /** Diagnostics: the slots a part holds, `'main'` first, then version slots by recency. */
  slots(partId: Id): RegenSlot[] {
    return [...(this.cache.parts.get(partId)?.values() ?? [])]
      .sort((x, y) => (x.slot === 'main' ? -1 : y.slot === 'main' ? 1 : y.used - x.used))
      .map((pc) => pc.slot);
  }

  // -------------------------------------------------------------------------------------------
  // Regeneration
  // -------------------------------------------------------------------------------------------

  /**
   * Regenerates, restarting the kernel and beginning again when something crashes it. What
   * crashed is noted (`CrashBook`) and left out once it is known to be the cause, so this ends:
   * a second crash within one regeneration is always the cause.
   */
  private async regen(request: RegenRequest, slot: RegenSlot): Promise<RegenOutput> {
    const t0 = this.now();
    const most = 2 * (request.doc.parts.find((p) => p.id === request.partId)?.features.length ?? 0);
    for (let restarts = 0; ; restarts++) {
      try {
        return await this.regenOnce(request, slot, t0, restarts > 0);
      } catch (e) {
        if (!this.core.crashed() || restarts > most + MAX_OUTPUT_CRASHES) throw e;
        const pc = this.cache.slotCache(request.partId, slot);
        if (pc && e instanceof KernelCrash) pc.walk = e.prevWalk;
        await this.recover();
      }
    }
  }

  private async regenOnce(
    request: RegenRequest,
    slot: RegenSlot,
    t0: number,
    again: boolean,
  ): Promise<RegenOutput> {
    const { doc, partId } = request;
    const part = doc.parts.find((p) => p.id === partId);
    const pc = this.cache.partCache(partId, slot);
    // A new version slot may push the least recently used one out: free it before allocating.
    if (slot !== 'main') await this.cache.evictSlots(partId);
    pc.revision += 1;
    pc.tick += 1;
    if (!part) {
      return {
        partId,
        revision: pc.revision,
        features: [],
        bodies: [],
        sketches: [],
        totalMs: this.now() - t0,
        cache: { hits: 0, misses: 0 },
      };
    }
    const ctx: WalkContext = {
      doc,
      part,
      pc,
      state: new ModelState(),
      failed: new Set(),
      tainted: new Map(),
      used: new Set(),
      hits: 0,
      misses: 0,
      diag: null,
      attachments: request.attachments ?? {},
      importIds: new Set(part.features.filter((f) => f.type === 'import').map((f) => f.id)),
      usedImports: new Set(),
      threads: new Map(),
      current: { featureId: '', rebound: [], merged: [], grown: [] },
      walk: newWalk(),
      rec: null,
      index: new Map(part.features.map((f, i) => [f.id, i])),
      bodyOwner: new Map(),
      preview: previewWalk(request),
    };
    const prevWalk = pc.walk;
    /** Ends this attempt when the kernel is gone: `key` was running (feature `featureId`'s work). */
    const check = (key: () => string, featureId?: Id) => {
      const crash = this.core.crashed();
      if (!crash) return;
      this.core.crashes.note(key(), crash, {
        final: again,
        ...(featureId === undefined ? {} : { featureId }),
      });
      throw new KernelCrash(prevWalk);
    };
    const rollback = Math.max(0, Math.min(part.rollbackIndex, part.features.length));
    const features: RegenFeatureStatus[] = [];
    for (let i = 0; i < part.features.length; i++) {
      const f = part.features[i] as Feature;
      if (i >= rollback || f.suppressed) {
        const state = i >= rollback ? 'rolledBack' : 'suppressed';
        features.push({ featureId: f.id, state, cached: false, ms: 0 });
        pushWalk(ctx.walk, { id: f.id, state, planned: false, deps: [] });
      } else {
        const ft = this.now();
        delete ctx.crashKey;
        const status = await this.runFeature(ctx, f);
        check(() => ctx.crashKey ?? `feature:${f.id}`, f.id);
        const rec = ctx.rec as WalkEntry;
        rec.state = status.state;
        attachCauses(ctx, f, status, rec);
        if (status.unresolved) {
          rec.unresolved = status.unresolved.map((u) =>
            u.cause ? { path: u.path, cause: u.cause } : { path: u.path },
          );
        }
        if (status.cause) rec.cause = status.cause;
        pushWalk(ctx.walk, rec);
        ctx.rec = null;
        status.ms = this.now() - ft;
        features.push(status);
      }
    }
    pc.walk = ctx.walk;

    // Outputs. One that crashes the kernel is left out, and said to be, in the next attempt; a
    // body or sketch that cannot be meshed is the failure of the feature that made it.
    const density = densityOf(part, doc);
    const warnings: KernelError[] = density.warning ? [density.warning] : [];
    // Contract (ADR-084): omitted = the part has a material; `false` skips them even then.
    const wantMass = request.massProperties ?? part.material !== undefined;
    const finalBodies = [...ctx.state.bodies.values()];
    const state = () => finalBodies.map((b) => [b.id, b.key]);
    const keyOfFeature = (id: Id | undefined) =>
      (id === undefined ? undefined : ctx.walk.byId.get(id)?.key) ?? `feature:${id}`;
    const output = async <T>(what: string, inputs: unknown, none: T, fn: () => Promise<T>) => {
      const key = () => hashKey({ t: 'output', what, state: state(), inputs });
      const crash = this.core.crashes.empty ? undefined : this.core.crashes.refused(key());
      if (crash) {
        warnings.push(leftOut(what, crash));
        return none;
      }
      try {
        return await fn();
      } finally {
        check(key);
      }
    };
    const bodies: BodyResult[] = [];
    for (const b of finalBodies) {
      const massKey = () => hashKey({ t: 'call', what: MASS, key: b.key });
      const noMass =
        wantMass && !this.core.crashes.empty ? this.core.crashes.refused(massKey()) : undefined;
      if (noMass) warnings.push(leftOut(MASS, noMass));
      const out = await bodyResult(
        this.core,
        b,
        request.quality,
        wantMass && !noMass,
        density.value,
      );
      const owner = ctx.bodyOwner.get(b.id);
      if (out) check(massKey);
      else check(() => keyOfFeature(owner), owner);
      if (out) bodies.push(out);
    }
    const references = await output('The reference geometry', null, [], () =>
      referenceResults(this.core, part, ctx.state, finalBodies),
    );
    const sketches: SketchResult[] = [];
    for (const s of ctx.state.sketches.values()) {
      const out = await sketchResult(this.core, s, request.quality);
      check(() => keyOfFeature(s.id), s.id);
      sketches.push(out);
    }
    // M4 (ADR-090): annotations after the last feature, against the final state, only when asked
    // (the contract's default: the part has annotations). Before eviction, so the previous
    // regen's shapes are still live for `lastKnown`.
    const wantAnnotations = request.annotations ?? (part.annotations?.length ?? 0) > 0;
    const annotations = wantAnnotations
      ? await output<Awaited<ReturnType<typeof resolveAnnotations>> | undefined>(
          'The dimensions and notes on the model',
          part.annotations,
          undefined,
          () => resolveAnnotations(this.core, ctx, prevWalk),
        )
      : undefined;

    const allOk = features.every(
      (s) => s.state === 'ok' || s.state === 'suppressed' || s.state === 'rolledBack',
    );
    let ghosts: BodyResult[] | undefined;
    if (allOk) {
      pc.lastGood = { bodies: finalBodies, keys: new Set(ctx.used) };
    } else if (pc.lastGood) {
      ghosts = [];
      for (const g of pc.lastGood.bodies) {
        // A body that is still there is shown as it is now, without the failed feature (ADR-120):
        // its old shape over it would hide what is true. Only one whose own feature didn't come
        // about would leave nothing to see. One that was deleted or joined to another isn't failed.
        if (ctx.state.bodies.has(g.id)) continue;
        if (!nameTags(g.id, 'body').outer.some((id) => ctx.failed.has(id))) continue;
        const out = await bodyResult(this.core, g, request.quality, false, undefined);
        // Not tried again: a restart forgets the last good geometry.
        check(() => hashKey({ t: 'ghost', key: g.key }));
        if (out) ghosts.push(out);
      }
    }
    pc.latest = {
      bodies: finalBodies,
      keys: new Set(ctx.used),
      partName: part.name,
      merged: ctx.state.merged,
      // For anchor queries against this final state (ADR-092 proposal 2); no attachment bytes.
      context: { ...ctx, attachments: {}, rec: null, preview: null },
    };
    if (annotations) pc.latest.annotations = annotations;
    if (density.value !== undefined) pc.latest.density = density.value;
    // Change preview (ADR-103): the edited feature's scratch solid, after everything real. Its
    // entry stays with this regen, so asking again with the same inputs computes nothing.
    // A preview that fails is no preview: it must never fail the regen it rides on.
    // A feature whose references are being picked stands right after the bar: it is tried on a fork
    // of the state, so nothing of it is in the result but its status and its preview (ADR-121).
    let shownOf = ctx;
    let trial: RegenFeatureStatus | undefined;
    const tried = ctx.preview ? part.features[rollback] : undefined;
    if (tried && tried.id === ctx.preview?.featureId && !tried.suppressed) {
      shownOf = {
        ...ctx,
        state: ctx.state.fork(),
        failed: new Set(ctx.failed),
        tainted: new Map(ctx.tainted),
        bodyOwner: new Map(ctx.bodyOwner),
        used: new Set(),
        threads: new Map(ctx.threads),
        rec: null,
        preview: { featureId: tried.id },
      };
      delete shownOf.crashKey;
      const tt = this.now();
      trial = await this.runFeature(shownOf, tried);
      check(() => shownOf.crashKey ?? `feature:${tried.id}`, tried.id);
      trial.ms = this.now() - tt;
      // Kept with this regen: taking the feature in next computes nothing.
      for (const k of shownOf.used) pc.latest.keys.add(k);
    }
    const previewCrash = () =>
      hashKey({ t: 'preview', of: shownOf.preview?.source?.key ?? shownOf.rec?.key ?? null });
    let shown: Awaited<ReturnType<typeof featurePreview>> = {};
    if (this.core.crashes.empty || !this.core.crashes.refused(previewCrash())) {
      try {
        shown = await featurePreview(this.core, shownOf, request.quality);
        if (trial && !shownOf.preview?.source) {
          const faces = await facesPreview(this.core, shownOf, request.quality);
          if (faces) shown = { preview: faces };
        }
      } catch {
        shown = {};
      }
      check(previewCrash);
    }
    if (shown.key !== undefined) pc.latest.keys.add(shown.key);
    await this.cache.evict(pc);
    await this.cache.evictImports(pc, ctx.usedImports);
    check(() => 'release');

    const result: RegenOutput = {
      partId,
      revision: pc.revision,
      features,
      bodies,
      sketches,
      totalMs: this.now() - t0,
      cache: { hits: ctx.hits, misses: ctx.misses },
    };
    if (ghosts && ghosts.length > 0) result.ghosts = ghosts;
    if (references.length > 0) result.references = references;
    if (annotations) result.annotations = annotations;
    if (shown.preview) result.preview = shown.preview;
    if (trial) result.trial = trial;
    if (warnings.length > 0) result.warnings = warnings;
    return result;
  }

  // -------------------------------------------------------------------------------------------
  // One feature
  // -------------------------------------------------------------------------------------------

  private async runFeature(ctx: WalkContext, f: Feature): Promise<RegenFeatureStatus> {
    ctx.current = { featureId: f.id, rebound: [], merged: [], grown: [] };
    const status = (
      state: RegenFeatureStatus['state'],
      extra: Partial<RegenFeatureStatus> = {},
    ) => {
      const s = { featureId: f.id, state, cached: false, ms: 0, ...extra } as RegenFeatureStatus;
      if (ctx.current.rebound.length > 0) s.rebound = ctx.current.rebound;
      if (ctx.current.merged.length > 0) s.merged = ctx.current.merged;
      if (ctx.current.grown.length > 0) s.grown = ctx.current.grown;
      return s;
    };
    const fail = (taint: string[]) => {
      ctx.failed.add(f.id);
      for (const b of taint) if (!ctx.tainted.has(b)) ctx.tainted.set(b, f.id);
    };
    const allBodies = () => [...ctx.state.bodies.keys()];
    const evaluated = evaluateFeatureValues(f, ctx.doc);
    const exprErrors = Object.entries(evaluated.errors);
    const copied = copiedFeatures(f);
    const rec = walkEntry(ctx, f, evaluated.values, exprErrors, copied);
    ctx.rec = rec;
    /** Blocked: it needs something the failed feature `id` would have made. */
    const waitFor = (id: Id, extra: Partial<RegenFeatureStatus> = {}) =>
      status('blocked', {
        ...extra,
        error: kerr('UNRESOLVED_REFERENCE', 'An upstream feature this one depends on failed', {
          hint: 'Fix the features marked above first.',
        }),
        cause: { featureId: id, kind: 'failed' },
      });

    // 1. References into failed features (a copied feature counts) → blocked.
    const waitsOn = [...ctx.failed].filter((id) => featureReferences(f, id));
    if (waitsOn.length > 0) {
      // The cause: a referenced feature that failed itself (not merely blocked), else the first.
      const root =
        waitsOn.find((id) => {
          const st = ctx.walk.byId.get(id)?.state;
          return st === 'error' || st === 'needsAttention';
        }) ?? (waitsOn[0] as Id);
      fail(allBodiesFor(f, allBodies()));
      return waitFor(root);
    }

    /** Known to crash the kernel, planned or run: left out, the rest of the model stays usable. */
    const refuse = (crash: KernelError, taint: string[]) => {
      fail(taint);
      return status('error', {
        error: kerr('OPERATION_FAILED', `‘${f.name}’ crashed the geometry engine and is left out`, {
          hint: 'Change its values or what it is applied to, or suppress it. The rest of the model is not affected.',
          ...(crash.detail === undefined ? {} : { detail: crash.detail }),
        }),
      });
    };

    // 2. Values and references.
    let planned: Planned;
    const planningKey = () =>
      hashKey({
        t: 'planning',
        feature: definition(f),
        values: evaluated.values,
        bodies: [...ctx.state.bodies.values()].map((b) => b.key),
        sketches: [...ctx.state.sketches.values()].map((x) => x.key),
        planes: [...ctx.state.planes.values()].map((x) => x.key),
      });
    if (!this.core.crashes.empty) {
      const crash = this.core.crashes.refused(planningKey());
      if (crash) return refuse(crash, allBodiesFor(f, allBodies()));
    }
    try {
      planned = await this.planFeature(ctx, f, evaluated.values);
      if (planned.plan) {
        rec.key = planned.plan.key;
        rec.planned = planned.unresolved.length === 0 && !planned.error;
        for (const b of [...planned.plan.involved, ...(planned.plan.reads ?? [])]) {
          const owner = ctx.bodyOwner.get(b);
          if (owner !== undefined && owner !== f.id && !rec.deps.includes(owner))
            rec.deps.push(owner);
        }
      }
    } catch (e) {
      fail(allBodies());
      return status('error', {
        error: kerr('INTERNAL', 'The feature could not be prepared', { detail: String(e) }),
      });
    } finally {
      if (this.core.crashed()) ctx.crashKey ??= planningKey();
    }
    // Nothing read from a kernel that is gone can be trusted; the caller starts again.
    if (this.core.crashed()) return status('error');

    // 3. What it needs is missing because an earlier feature failed → blocked. Bodies that were
    // never made count when nothing else is left to act on (`unmade`, also after running).
    const unmade = planned.plan?.involved.find((b) => !ctx.state.bodies.has(b));
    const unmadeBy = unmade === undefined ? undefined : ctx.tainted.get(unmade);
    const waits =
      ctx.current.waits ??
      lostTo(ctx, planned.unresolved) ??
      (planned.plan?.reads?.length === 0 ? unmadeBy : undefined);
    if (waits !== undefined) {
      fail(planned.taint);
      return waitFor(waits);
    }

    // 4. Expression errors.
    if (exprErrors.length > 0) {
      fail(planned.taint);
      const [pointer, e] = exprErrors[0] as [string, { message: string }];
      const extra: Partial<RegenFeatureStatus> = {
        error: kerr('INVALID_INPUT', `${fieldLabel(f, pointer)}: ${e.message}`, {
          detail: exprErrors.map(([p, x]) => `${p}: ${x.message}`).join('\n'),
        }),
      };
      if (planned.unresolved.length > 0) extra.unresolved = planned.unresolved;
      return status('error', extra);
    }
    if (planned.error) {
      fail(planned.taint);
      return status('error', { error: planned.error });
    }

    // 5. Unresolved references → needs attention (never guessed).
    if (planned.unresolved.length > 0 || !planned.plan) {
      fail(planned.taint);
      const first = planned.unresolved[0];
      const linked = planned.attention ?? [];
      return status('needsAttention', {
        unresolved: planned.unresolved,
        error: kerr(
          'UNRESOLVED_REFERENCE',
          linked.length > 0
            ? `${linked.length === 1 ? 'A linked sketch entity has' : `${linked.length} linked sketch entities have`} lost ${linked.length === 1 ? 'its' : 'their'} source`
            : first?.reason === 'ambiguous'
              ? 'A selection now matches several entities'
              : 'A selection no longer exists',
          {
            hint:
              linked.length > 0
                ? 'Re-pick the source of the highlighted entities, or unlink them.'
                : 'Re-pick the highlighted selection.',
            entityRefs: [...new Set([...planned.unresolved.map((u) => u.ref.name), ...linked])],
          },
        ),
      });
    }

    // 6. Cache or kernel.
    const plan = planned.plan;
    const crash = this.core.crashes.refused(plan.key);
    if (crash) return refuse(crash, planned.taint);
    let entry = ctx.pc.entries.get(plan.key);
    let cached = true;
    if (entry) {
      ctx.hits++;
    } else {
      cached = false;
      ctx.misses++;
      let ran: { result: EntryResult; owned: ShapeHandle[]; transient?: boolean };
      try {
        ran = await plan.run();
      } catch (e) {
        ran = {
          result: {
            ok: false,
            error: kerr('INTERNAL', 'The feature failed unexpectedly', { detail: String(e) }),
          },
          owned: [],
        };
      }
      if (this.core.crashed()) {
        ctx.crashKey ??= plan.key;
        return status('error');
      }
      entry = { key: plan.key, owned: ran.owned, result: ran.result, lastUsed: ctx.pc.tick };
      for (const h of ran.owned) this.core.ownedHandles.add(h);
      // Only the kernel's answer for these inputs is kept. An outcome that depends on anything
      // else (a missing file, a solver that did not load, a failure that never should happen) is
      // computed again by the next regen, or it would stay after its cause has gone.
      const keep = !ran.transient && (ran.result.ok || !isVolatile(ran.result.error));
      if (keep) ctx.pc.entries.set(plan.key, entry);
    }
    entry.lastUsed = ctx.pc.tick;
    if (ctx.pc.entries.get(plan.key) === entry) ctx.used.add(plan.key);
    const r = entry.result;
    if (!r.ok) {
      fail(planned.taint);
      return status('error', { error: r.error, cached });
    }
    if (unmadeBy !== undefined && r.touched.length === 0) {
      fail(planned.taint);
      return waitFor(unmadeBy, { cached });
    }
    // What is made from a body that lacks a failed feature lacks it too.
    const lacking = r.touched.map((b) => ctx.tainted.get(b)).find((id) => id !== undefined);
    if (lacking !== undefined)
      for (const b of r.set) if (!ctx.tainted.has(b.id)) ctx.tainted.set(b.id, lacking);
    notePreview(ctx, f.id, plan, r);
    ctx.state.apply(r);
    rec.delta = walkDelta(r);
    for (const b of r.set) ctx.bodyOwner.set(b.id, f.id);
    if (plan.tool) {
      ctx.state.tools.set(f.id, { ...plan.tool, bodies: r.set.map((b) => b.id) });
    }
    const out = status('ok', { cached });
    const warnings = [...(planned.warnings ?? []), ...r.warnings];
    if (warnings.length > 0) out.warnings = warnings;
    return out;
  }

  // -------------------------------------------------------------------------------------------
  // Planning per feature type
  // -------------------------------------------------------------------------------------------

  private planFeature(
    ctx: WalkContext,
    f: Feature,
    values: Record<string, number>,
  ): Promise<Planned> {
    switch (f.type) {
      case 'sketch':
        return planSketch(this.core, ctx, f, values);
      case 'extrude':
      case 'revolve':
      case 'primitive':
        return planSolid(this.core, ctx, f, values);
      case 'fillet':
      case 'chamfer':
        return planEdgeOp(this.core, ctx, f, values);
      case 'boolean':
        return planBoolean(this.core, ctx, f, values);
      case 'plane':
        return planPlane(this.core, ctx, f, values);
      case 'pushPull':
        return planPushPull(this.core, ctx, f, values);
      case 'import':
        return planImport(this.core, ctx, f);
      case 'axis':
        return planAxis(this.core, ctx, f, values);
      case 'point':
        return planPoint(this.core, ctx, f, values);
      case 'shell':
        return planShell(this.core, ctx, f, values);
      case 'draft':
        return planDraft(this.core, ctx, f, values);
      case 'sweep':
      case 'loft':
        return planSweepLoft(this.core, ctx, f, values);
      case 'mirror':
      case 'linearPattern':
      case 'circularPattern':
        return planCopy(this.core, ctx, f, values);
      case 'hole':
        return planHole(this.core, ctx, f, values);
      case 'thread':
        return planThread(this.core, ctx, f, values);
      default: {
        // Compile-time: a feature kind without a case above fails typecheck here. At run time a
        // document from a newer build can still carry an unknown type.
        const exhaustive: never = f;
        const unknown = exhaustive as { type: string };
        return Promise.resolve({
          unresolved: [],
          taint: [],
          error: kerr('UNSUPPORTED_FEATURE', `Unknown feature type ‘${unknown.type}’`),
        });
      }
    }
  }
}
