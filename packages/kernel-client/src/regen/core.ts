/**
 * Services shared by the engine and the feature executors: the kernel, the lazily loaded
 * sketch solver, linked-entity re-projection and the per-handle caches (fingerprints, mass
 * properties, meshes, probed geometry), which are dropped when a handle is released, and what is
 * known about inputs that crash the kernel.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type {
  Feature,
  FeatureInputs,
  FeatureResult,
  KernelError,
  MassProperties,
  MeshBuffers,
  MeshQuality,
  Result,
  ShapeFingerprints,
  ShapeHandle,
} from '@wren-cad/contracts';
import type { ShapeBounds, SubShapeGeometry } from '../kernel-api';
import { CrashBook } from './crashes';
import { edgeCircle, edgeEndpoints, edgeLine, faceAxis, type GeoQuery } from './datums';
import { isVolatile } from './helpers';
import { type ReprojectLinked, reprojectLinkedFallback } from './linked';
import type { CacheEntry, RawImport } from './state';
import {
  MESH_QUALITY,
  type RegenEngineDeps,
  type RegenMemoryStats,
  type SketchSolve,
} from './types';

export class EngineCore {
  readonly kernel: RegenEngineDeps['kernel'];
  readonly solverLoader: RegenEngineDeps['sketchSolver'];
  private solver: SketchSolve | null = null;
  readonly reproject: ReprojectLinked;
  /** Per-handle memo of probed geometry (lines, circles, axes, end points); dropped on release. */
  private readonly geoMemo = new Map<string, unknown>();
  readonly quality: Record<MeshQuality, { linearDeflection: number; angularDeflection: number }>;
  /** Per-handle caches; dropped when the handle is released. */
  private readonly fps = new Map<ShapeHandle, ShapeFingerprints | null>();
  private readonly mass = new Map<string, MassProperties | null>();
  private readonly bounds = new Map<ShapeHandle, ShapeBounds | null>();
  private readonly meshes = new Map<string, MeshBuffers>();
  /** Every handle owned by a cache entry (the UI must never release these). */
  readonly ownedHandles = new Set<ShapeHandle>();
  /** False once the kernel reported it has no `subShapeGeometry` entry (a build before M4). */
  private exactAvailable = true;
  /**
   * Kernel calls that failed for a reason outside their inputs (`isVolatile`), counted. A memo or
   * cache entry computed while this moved is not kept.
   */
  volatileFailures = 0;
  /** Imported files that cannot be read, `<format>:<sha256>` → why. */
  readonly unreadable = new Map<string, KernelError>();
  /** Inputs that crashed the kernel. */
  readonly crashes = new CrashBook();

  constructor(deps: RegenEngineDeps) {
    this.kernel = deps.kernel;
    this.solverLoader = deps.sketchSolver;
    this.reproject = deps.reprojectLinked ?? reprojectLinkedFallback;
    this.quality = { ...MESH_QUALITY, ...deps.options?.meshQuality };
  }

  /** The kernel instance is gone (crash); nothing it returned can be used any more. */
  crashed(): KernelError | null {
    return this.kernel.crashed?.() ?? null;
  }

  /** Forgets everything that belongs to a kernel instance that is gone. Releases nothing. */
  reset(): void {
    this.fps.clear();
    this.mass.clear();
    this.bounds.clear();
    this.meshes.clear();
    this.geoMemo.clear();
    this.ownedHandles.clear();
    this.unreadable.clear();
    this.exactAvailable = true;
  }

  /**
   * The sketch solver, loaded on first use. A load that fails is an error of this call only: the
   * next sketch that needs the solver loads it again.
   */
  async loadSolver(): Promise<Result<SketchSolve>> {
    try {
      this.solver ??= await this.solverLoader();
      return { ok: true, value: this.solver };
    } catch (e) {
      this.volatileFailures++;
      return {
        ok: false,
        error: {
          code: 'NOT_INITIALISED',
          message: 'The sketch solver could not be loaded',
          hint: 'It is loaded again with your next edit. If this stays, check your connection and reload Wren.',
          detail: String(e),
        },
      };
    }
  }

  /** The solver threw: its Wasm instance cannot be trusted, the next sketch loads a fresh one. */
  dropSolver(): void {
    this.solver = null;
    this.volatileFailures++;
  }

  /** Counts a failure that says nothing about the inputs; true when `r` may be remembered. */
  private settled(r: Result<unknown>): boolean {
    if (r.ok || !isVolatile(r.error)) return true;
    this.volatileFailures++;
    return false;
  }

  async fingerprints(shape: ShapeHandle): Promise<ShapeFingerprints | null> {
    if (this.fps.has(shape)) return this.fps.get(shape) ?? null;
    const r = await this.kernel.fingerprints(shape);
    const v = r.ok ? r.value : null;
    if (this.settled(r)) this.fps.set(shape, v);
    return v;
  }

  async massOf(shape: ShapeHandle, density?: number): Promise<MassProperties | null> {
    const k = `${shape}|${density ?? 0}`;
    if (this.mass.has(k)) return this.mass.get(k) ?? null;
    const r = await this.kernel.massProperties(shape, density);
    const v = r.ok ? r.value : null;
    if (this.settled(r)) this.mass.set(k, v);
    return v;
  }

  /**
   * Bounding box and topology counts (ADR-084): the same values as `massOf`'s, without its
   * volume / area integration (which dominated large-part regens). Served from `massOf`'s cache
   * when that already has the handle.
   */
  async boundsOf(shape: ShapeHandle): Promise<ShapeBounds | null> {
    const cached = this.bounds.get(shape);
    if (cached !== undefined) return cached;
    const known = this.mass.get(`${shape}|0`);
    let v: ShapeBounds | null;
    const before = this.volatileFailures;
    if (known) v = known;
    else if (this.kernel.bounds) {
      const r = await this.kernel.bounds(shape);
      this.settled(r);
      v = r.ok ? r.value : null;
    } else {
      v = await this.massOf(shape);
    }
    if (before === this.volatileFailures) this.bounds.set(shape, v);
    return v;
  }

  /**
   * The display mesh of a shape, memoised per handle and quality. The deflection is relative to
   * the shape's own size, or to `extent` (mm) when given: a scratch solid shown beside a body is
   * meshed as finely as that body, not finer. (Triangulations live in the kernel's shared
   * sub-shapes: a much finer mesh of a solid that shares faces or edges with a body makes the
   * next mesh of that body start from nothing.) A mesh already made for the handle is returned as it is.
   */
  async meshOf(
    shape: ShapeHandle,
    quality: MeshQuality,
    extent?: number,
  ): Promise<MeshBuffers | null> {
    const k = `${shape}|${quality}`;
    const cached = this.meshes.get(k);
    if (cached) return cached;
    const q = this.quality[quality];
    const r = await this.kernel.mesh(
      shape,
      extent !== undefined && extent > 0
        ? { ...q, linearDeflection: q.linearDeflection * extent, relative: false }
        : { ...q, relative: true },
    );
    if (!r.ok) {
      this.settled(r);
      return null;
    }
    this.meshes.set(k, r.value);
    return r.value;
  }

  /** A mesh of `shape` already computed at either quality (no meshing), or null. */
  cachedMesh(shape: ShapeHandle): MeshBuffers | null {
    return this.meshes.get(`${shape}|coarse`) ?? this.meshes.get(`${shape}|fine`) ?? null;
  }

  async releaseHandle(shape: ShapeHandle): Promise<void> {
    this.ownedHandles.delete(shape);
    this.fps.delete(shape);
    this.bounds.delete(shape);
    for (const k of [...this.mass.keys()]) if (k.startsWith(`${shape}|`)) this.mass.delete(k);
    this.meshes.delete(`${shape}|coarse`);
    this.meshes.delete(`${shape}|fine`);
    for (const k of [...this.geoMemo.keys()]) if (k.startsWith(`${shape}|`)) this.geoMemo.delete(k);
    await this.kernel.release(shape);
  }

  async releaseEntry(e: CacheEntry): Promise<void> {
    for (const h of e.owned) await this.releaseHandle(h);
    e.owned = [];
  }

  async releaseRaw(raw: RawImport): Promise<void> {
    for (const h of raw.shapes) await this.releaseHandle(h);
    raw.shapes = [];
  }

  /**
   * `execFeature`. Every kernel feature call of the engine goes through here. (Kernel names are
   * document names: the M1 translation of imported names, `F<id>:face:unnamed` → `F<id>:face`,
   * went with the kernel `import` feature, which names imported faces `F<id>:face#k` itself.)
   */
  async exec(feature: Feature, inputs: FeatureInputs): Promise<Result<FeatureResult>> {
    const r = await this.kernel.execFeature(feature, inputs);
    this.settled(r);
    return r;
  }

  geo(): GeoQuery {
    return {
      fingerprints: (shape) => this.fingerprints(shape),
      measure: async (a, b) => {
        const r = await this.kernel.measureShapes(a, b);
        this.settled(r);
        return r;
      },
    };
  }

  /** Memoised per handle (engine-owned handles keep their geometry; dropped on release). */
  async memo<T>(shape: ShapeHandle, what: string, fn: () => Promise<T>): Promise<T> {
    const k = `${shape}|${what}`;
    if (this.geoMemo.has(k)) return this.geoMemo.get(k) as T;
    const before = this.volatileFailures;
    const v = await fn();
    if (before === this.volatileFailures) this.geoMemo.set(k, v);
    return v;
  }

  /**
   * Exact geometry of a sub-shape (`subShapeGeometry`, M4), memoised per handle. Null when the
   * kernel has no such entry (engine fakes, builds before M4: callers probe instead) or the call
   * failed. One kernel call per sub-shape and handle.
   */
  async exactOf(t: {
    shape: ShapeHandle;
    kind: 'face' | 'edge' | 'vertex';
    index: number;
  }): Promise<SubShapeGeometry | null> {
    const call = this.kernel.subShapeGeometry;
    if (!call || !this.exactAvailable) return null;
    return this.memo(t.shape, `exact:${t.kind}:${t.index}`, async () => {
      const r = await call.call(this.kernel, t.shape, t.kind, t.index);
      this.settled(r);
      if (r.ok) return r.value;
      if (r.error.code === 'UNSUPPORTED_FEATURE' && r.error.detail === 'subShapeGeometry') {
        this.exactAvailable = false;
      }
      return null;
    });
  }

  lineOfEdge(t: { shape: ShapeHandle; index: number }) {
    return this.memo(t.shape, `line:${t.index}`, () => edgeLine(this.geo(), t.shape, t.index));
  }

  circleOfEdge(t: { shape: ShapeHandle; index: number }) {
    return this.memo(t.shape, `circle:${t.index}`, () => edgeCircle(this.geo(), t.shape, t.index));
  }

  axisOfFace(t: { shape: ShapeHandle; index: number }) {
    return this.memo(t.shape, `axis:${t.index}`, () => faceAxis(this.geo(), t.shape, t.index));
  }

  endpointsOf(t: { shape: ShapeHandle; index: number }, tol: number) {
    return this.memo(t.shape, `ends:${t.index}:${tol}`, () =>
      edgeEndpoints(this.geo(), t.shape, t.index, tol),
    );
  }

  /** Memory guard: sizes of the per-handle caches (`RegenMemoryStats.shapeCaches`). */
  shapeCacheStats(): RegenMemoryStats['shapeCaches'] {
    let meshBytes = 0;
    for (const m of this.meshes.values()) {
      for (const v of Object.values(m)) if (ArrayBuffer.isView(v)) meshBytes += v.byteLength;
    }
    return {
      fingerprints: this.fps.size,
      massProperties: this.mass.size,
      meshes: this.meshes.size,
      meshBytes,
      // Bounds (ADR-084) are probed geometry too; the contract has no field of their own.
      geometry: this.geoMemo.size + this.bounds.size,
    };
  }
}
