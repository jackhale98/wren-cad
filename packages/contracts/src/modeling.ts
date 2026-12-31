/**
 * Parametric regeneration API (PLAN §4, §7.3). Lead-owned contract, implemented by
 * packages/kernel-client (regen engine runs **inside the kernel worker**, next to the shapes).
 *
 * Regeneration is incremental: each feature's result is cached by hash(feature definition,
 * resolved values, input result hashes). Editing feature k re-runs k…n only.
 */

import type { Annotation, RefPoint } from './annotation';
import type { PartConnectors } from './connectors';
import type { EntityRef, Fingerprint, Id, Vec3, WrenDoc } from './document';
import type {
  KernelApi,
  KernelError,
  MassProperties,
  Measurement,
  MeasureTarget,
  MeshBuffers,
  Result,
  ShapeFingerprints,
  ShapeHandle,
} from './kernel';
import type { PmiExportReport, PmiImportResult } from './pmi';
import type { SketchEntity } from './sketch';
import type { GeometricDiff, RegenSlot } from './sync';

export type MeshQuality = 'coarse' | 'fine';

export type FeatureState =
  /** Evaluated successfully. */
  | 'ok'
  /** Evaluation failed; last good geometry stays visible as a ghost (PLAN §9.2). */
  | 'error'
  /** A reference could not be resolved unambiguously; never silently guessed (PLAN §7.3). */
  | 'needsAttention'
  | 'suppressed'
  /** After the rollback bar. */
  | 'rolledBack'
  /** Not evaluated because an upstream feature it depends on failed. */
  | 'blocked';

export interface UnresolvedRef {
  /** JSON pointer into the feature, e.g. `/edges/2`. */
  path: string;
  ref: EntityRef;
  reason: 'missing' | 'ambiguous';
  /** Candidate names when ambiguous (for the "Which one?" chooser). */
  candidates?: string[];
  /** Previous resolved location when the stored ref had no fingerprint (ghost the old spot). */
  lastKnown?: Fingerprint;
  /** M3.5. The upstream change that made this ref missing or ambiguous, when it can be named. */
  cause?: AttentionCause;
}

/**
 * M3.5 (PLAN §7.3, research report "errors far from their cause"): which upstream feature's change
 * broke a reference or a feature, so the UI can name and select it ("Fillet 2 lost its edge because
 * Extrude 1 changed"). Only reported when the engine can tell; never a guess.
 */
export interface AttentionCause {
  /** The upstream feature whose output no longer contains the entity, or that failed or vanished. */
  featureId: Id;
  /**
   * `changed`: it changed since the reference last resolved (edited, or added, unsuppressed or moved
   * above the consumer; `detail` says which) and the entity is gone from its output;
   * `suppressed` / `deleted` / `reordered`: the feature that produced the entity is suppressed,
   * deleted or now after the consumer; `failed`: it errored, so its output is missing.
   */
  kind: 'changed' | 'suppressed' | 'deleted' | 'reordered' | 'failed';
  /** Optional human detail, e.g. which parameter changed ("depth 10 → 4 mm"). */
  detail?: string;
  /**
   * The feature that produced the entity, when the cause is further up its chain ("the pocket's
   * floor is gone because the plate changed": `featureId` = plate, `via` = pocket).
   */
  via?: Id;
}

export interface FeatureStatus {
  featureId: Id;
  state: FeatureState;
  error?: KernelError;
  unresolved?: UnresolvedRef[];
  /** Served from the result cache. */
  cached: boolean;
  /** Non-fatal warnings (e.g. "The cut does not touch any body"). */
  warnings?: KernelError[];
  /** M3.5. For `error`/`blocked`/`needsAttention`: the upstream cause when it can be named. */
  cause?: AttentionCause;
  /** Refs resolved by fingerprint/disambiguation, with their current name, so the UI can heal stored refs. */
  rebound?: { path: string; name: string; fingerprint?: Fingerprint }[];
  /** ADR-078. Refs whose stored name a boolean merged into another sub-shape (resolved by alias). */
  merged?: MergedRef[];
  /**
   * M3.8. Refs resolved by exact name whose entity is now much larger than when the ref was made
   * (area for faces, length for edges, against the stored fingerprint): "check this reference".
   */
  grown?: GrownRef[];
  ms: number;
}

/**
 * A reference whose stored name a boolean merged into another face, edge or vertex (ADR-078): the
 * kernel listed `name` as an alias of the surviving sub-shape `into`, so the ref resolved to it by
 * construction history, not by a guess. The stored name is kept; an upstream un-merge restores it.
 */
export interface MergedRef {
  path: string;
  /** The stored (absorbed) name. */
  name: string;
  /** The current name of the sub-shape that absorbed it. */
  into: string;
}

/** M3.8. A ref whose entity grew past the app's threshold; `was`/`now` in mm² (faces) or mm (edges). */
export interface GrownRef {
  path: string;
  name: string;
  was: number;
  now: number;
}

/** A solid (or sheet) body in the part's final state. Its `shape` is owned by the regen engine: never `release()` it. */
export interface BodyResult {
  /** Stable body id: `B{featureId}` of the feature that created it (persistent across regens). */
  id: string;
  shape: ShapeHandle;
  mesh: MeshBuffers;
  /** Present when requested (`RegenRequest.massProperties`, which defaults to "the part has a material"). */
  massProperties?: MassProperties;
}

/** Sketch output for display/picking: polylines per sketch entity and the detected regions. */
export interface SketchResult {
  featureId: Id;
  /** World-space polylines, one per sketch entity id. */
  curves: { entity: Id; points: Float32Array; construction: boolean }[];
  /** Sketch points (world space), drawn as dots and picked as `sketchPoint`. */
  points?: { entity: Id; at: Vec3; construction: boolean }[];
  /** Closed regions usable as profiles: persistent name + triangulated fill for picking. */
  regions: { name: string; mesh: MeshBuffers }[];
  /** Solved entities (sketch-local), so the UI can write positions back as the next initial guess. */
  entities?: SketchEntity[];
  /** Sketch plane frame (mm). */
  frame: { origin: Vec3; x: Vec3; y: Vec3; z: Vec3 };
}

export interface RegenRequest {
  doc: WrenDoc;
  partId: Id;
  /**
   * Attachment bytes referenced by features (ImportFeature.source.path → bytes). Only needed the
   * first time a path/sha is seen; the engine caches imported shapes by sha256.
   */
  attachments?: Record<string, Uint8Array>;
  quality: MeshQuality;
  /**
   * Mass properties for every body (ADR-084). Omitted: computed when the part has a material.
   * `true`: always. `false`: never, even with a material; the caller fetches them separately with
   * `ModelingApi.massProperties(shape, density)` (the app defers this until the queue is idle, so a
   * large part's last-feature edit is not held up by integrating the whole body).
   */
  massProperties?: boolean;
  /**
   * M2.5: which regeneration this is. `'main'` (default) is the live model; `version:<id>` holds
   * another version beside it (compare, merge preview) with its own cache and latest state.
   */
  slot?: RegenSlot;
  /**
   * M4: resolve the part's annotations after the walk (`RegenResult.annotations`). Default: only
   * when the part has annotations and a drawing or (M5) the 3D annotation display is open; the app
   * passes `true` for those consumers. Measurement costs about one exact distance per annotation.
   */
  annotations?: boolean;
  /**
   * Change preview (ADR-103, slice 2e.2): the one feature being created or edited. The engine also
   * evaluates what that feature adds or removes, as a scratch solid beside the walk, and returns
   * it as `RegenResult.preview`. Omitted: nothing extra is computed. The request never changes the
   * rest of the result (names, statuses, bodies): the scratch solid is not part of the model.
   *
   * When the feature is the first one after the rollback bar (its references are being picked on
   * the model before it, ADR-121), it is tried on that model: `RegenResult.trial` says how it went
   * and `preview` shows what it would change. The bodies stay the ones before it.
   */
  preview?: { featureId: Id };
}

/**
 * Change preview (ADR-103, slice 2e.2): the exact solid the edited feature adds to or removes from
 * the model, for the current values, meshed at the request's quality. Display only: the solid has
 * no persistent names (`faceNames` / `edgeNames` are empty) and nothing may reference it.
 */
export interface FeaturePreview {
  featureId: Id;
  /** `add`: material that appears with the feature. `cut`: material that disappears with it. */
  effect: 'add' | 'cut';
  /**
   * What the solid is. `tool`: the feature's own tool solid, before its boolean (what the same
   * operation makes as a new body). `removed`: the part of the bodies the feature takes away
   * (a cut: tool ∩ body before; an intersect: body before − tool), so its volume is exactly
   * volume(before) − volume(after). `faces` (a trial of a feature without a tool solid: a fillet, a
   * hole, a pattern): the faces it would make; `volume` is how much the bodies would change.
   */
  shows: 'tool' | 'removed' | 'faces';
  /** One mesh per solid (a cut through two bodies has two). Transferred, like body meshes. */
  meshes: MeshBuffers[];
  /** Exact volume of the solids together, mm³. */
  volume: number;
}

export interface RegenResult {
  partId: Id;
  /** Monotonic per part; lets the UI drop stale results. */
  revision: number;
  features: FeatureStatus[];
  bodies: BodyResult[];
  sketches: SketchResult[];
  totalMs: number;
  cache: { hits: number; misses: number };
  /** Last all-ok geometry of bodies that are missing now because their feature fails (ADR-120). */
  ghosts?: BodyResult[];
  /** ADR-093: evaluated reference planes, axes and points (suppressed and failed ones omitted). */
  references?: ReferenceResult[];
  /** M4: one resolution per annotation of the part, in this slot (see `RegenRequest.annotations`). */
  annotations?: AnnotationResolution[];
  /**
   * Change preview (see `RegenRequest.preview`). Absent when none was asked for, the feature is
   * not `ok` in this regen (error, needs attention, blocked, suppressed, rolled back), or its kind
   * has no preview: a result never carries the preview of other values.
   */
  preview?: FeaturePreview;
  /** How the previewed feature would go, when it stands right after the rollback bar (ADR-121). */
  trial?: FeatureStatus;
  /**
   * Problems of the part as a whole that no feature status can carry: a material density that does
   * not evaluate, or an output (mass, reference geometry, annotations) that crashed the kernel and
   * was left out. The model itself is complete.
   */
  warnings?: KernelError[];
}

/**
 * Resolved geometry of one annotation ref in part coordinates, for projection into views (M4)
 * and annotation planes (M5).
 */
export type AnnotationAnchor =
  | { kind: 'point'; at: Vec3 }
  | { kind: 'line'; a: Vec3; b: Vec3 }
  | { kind: 'circle'; center: Vec3; normal: Vec3; radius: number; start?: Vec3; end?: Vec3 }
  | { kind: 'axis'; origin: Vec3; direction: Vec3; extent: [number, number] }
  | { kind: 'plane'; origin: Vec3; normal: Vec3; outline: Vec3[] }
  | { kind: 'curve'; points: Vec3[] }
  /**
   * M4.1: a torus face (a fillet at a shaft step), for radius dimensions. The layout uses the
   * meridian circle (radius `minor`) seen face-on, on the side the stored leader angle points to.
   */
  | { kind: 'torus'; center: Vec3; axis: Vec3; major: number; minor: number };

/**
 * Regen engine output per annotation (kernel-client, in the worker, after the last feature):
 * reference resolution with the feature rules (exact name, merge alias, family with containment,
 * fingerprint for weak names; ADR-078), the measured value and the anchors. One per annotation of
 * the regenerated part, in the regenerated configuration (slot).
 */
export interface AnnotationResolution {
  annotationId: Id;
  state: 'ok' | 'needsAttention' | 'suppressed';
  /** Paths inside the annotation: `/refs/1`, `/source`, `/appliesTo`, `/datums/0/datums/0`. */
  unresolved?: UnresolvedRef[];
  cause?: AttentionCause;
  merged?: MergedRef[];
  grown?: GrownRef[];
  rebound?: { path: string; name: string; fingerprint?: Fingerprint }[];
  /**
   * The value to display, mm or rad: the source's, the nominal's or the measurement. **Absent
   * whenever `state` is not `ok`** (trap T1: no stale number to show).
   */
  value?: number;
  /** Measured from the geometry, when it can be (cross-check for sourced and stated values). */
  measured?: number;
  /**
   * Parallel to `refs` (null for refs that did not resolve). A hole callout without refs has one
   * entry: the first instance's entry rim.
   */
  anchors?: (AnnotationAnchor | null)[];
  /** Hole callouts: resolved hole faces of every instance (count and leader targets). */
  instances?: EntityRef[];
  /** Instances of the feature that made `refs[0]`, pattern and mirror copies included (`DimensionText.count`). */
  count?: number;
  error?: KernelError;
}

/** One anchor request: a ref, its point qualifier and the kind of annotation it is for. */
export interface AnchorQuery {
  ref: EntityRef;
  /** As `Annotation.at[i]`; default `'self'`. */
  at?: RefPoint;
  /**
   * The annotation kind the anchor is for, as in a resolution: `radius` / `diameter` anchor a
   * cylindrical face by its rim circle, `holeCallout` a hole wall by the callout's entry rim.
   * `radius` on a torus face gives a `torus` anchor (M4.1).
   * Omitted: the plain anchor (a cylindrical face is its axis).
   */
  annotationKind?: Annotation['kind'];
}

/** The answer to one `AnchorQuery`; `path` fields are `/<index in the query list>`. */
export interface AnchorAnswer {
  /** Null when the ref did not resolve (`unresolved` says why): never a guessed entity. */
  anchor: AnnotationAnchor | null;
  unresolved?: UnresolvedRef;
  merged?: MergedRef;
  grown?: GrownRef;
  rebound?: { path: string; name: string; fingerprint?: Fingerprint };
}

/**
 * The final shape of a part in one slot, handed from the kernel worker to the drawing worker
 * (PLAN §3: HLR runs in a separate worker). Bytes are transferred. `edgeNames[i]` / `faceNames[i]`
 * are the persistent names of the i-th edge / face in `TopExp::MapShapes` order of the BREP, so
 * the drawing worker can name projected curves without the regen engine. New
 * `ModelingApi.shapeForDrawing(partId, slot): Promise<Result<ShapeForDrawing>>`.
 */
export interface ShapeForDrawing {
  /** Value key of the resolved part (ADR-079 `valueKey`): equal keys = equal shapes. */
  key: string;
  brep: Uint8Array;
  edgeNames: string[];
  faceNames: string[];
  /** Part 3D bounding box (ADR-084 cheap bounds), for view centring. */
  bounds: { min: Vec3; max: Vec3 };
}

/**
 * Reference geometry for display and picking (ADR-093): one per evaluated plane, axis or point
 * feature, in its final position. Planes: `frame.z` is the normal, `extent` the half-size of the
 * square drawn (mm, sized to the part); axes: `frame.origin` + `frame.z`, drawn over
 * `[-extent, extent]`; points: `frame.origin`. Persistent names: `F<id>:plane` / `:axis` / `:point`.
 */
export interface ReferenceResult {
  featureId: Id;
  kind: 'plane' | 'axis' | 'point';
  frame: { origin: Vec3; x: Vec3; y: Vec3; z: Vec3 };
  extent: number;
}

/** Answers "what is under the cursor" in persistent terms for selection → EntityRef. */
export interface EntityQuery {
  bodyId: string;
  kind: 'face' | 'edge' | 'vertex';
  /** Ordinal within the body's mesh face/edge ranges (from picking). */
  index: number;
}

export type ExportFormat = 'step' | 'stl' | 'brep';

export interface ExportOptions {
  /** STEP schema; AP214 in M1, AP242 + PMI in M5. */
  stepSchema?: 'AP203' | 'AP214' | 'AP242';
  /**
   * M5 (ADR-100), AP242 only: write the part's annotations as semantic PMI, and presentation PMI
   * too unless `presentation` is false. Default: no PMI. `annotations` limits it to those ids.
   */
  pmi?: { presentation?: boolean; annotations?: Id[] };
  /** Export only these bodies (BodyResult ids); default all visible bodies of the part. */
  bodies?: string[];
  /** STL: binary (default) or ASCII. Units are always millimetres. */
  stlBinary?: boolean;
  /** STL: one file per body (zip) instead of one merged file. */
  stlPerBody?: boolean;
  /**
   * Tessellation quality of STL (and of `bodyMeshes`, for 3MF and GLB). UI presets: coarse (0.1 mm, 0.5 rad), standard (0.02 mm, 0.25 rad),
   * fine (0.005 mm, 0.1 rad) — chord deviation in mm and angle in radians, independent of the
   * viewport meshing.
   */
  linearDeflection?: number;
  angularDeflection?: number;
}

/** Feature-result cache of one slot of a part (`RegenMemoryStats.slots`). H1 memory guard. */
export interface RegenSlotStats {
  partId: Id;
  slot: RegenSlot;
  /** Cache entries (feature results and copied tool solids). */
  entries: number;
  /** Shape handles those entries own. */
  handles: number;
  /** Imported attachments cached by sha256, and the B-rep handles they own. */
  imports: number;
  importHandles: number;
}

/**
 * Memory guard (PLAN H1, ADR-070): what the regen engine holds and the bounds it holds it to. A
 * snapshot taken between engine calls (it does not wait for a running regen). Structured-clonable.
 */
export interface RegenMemoryStats {
  /** The configured bounds (`configureRegen`). */
  limits: {
    /** Spare cache entries kept per slot beyond those the latest and last all-ok regens use. */
    maxSpareResults: number;
    /** Version slots kept per part beside `'main'`. */
    maxVersionSlots: number;
    /** Spare imported attachments kept per slot beyond those the latest regen uses. */
    importSpare: number;
  };
  /** One row per part and slot: parts in first-regen order, `'main'` first, then by recency. */
  slots: RegenSlotStats[];
  /** Totals over every slot. */
  entries: number;
  handles: number;
  /** Every shape handle the engine owns (cache entries and cached imports). */
  ownedHandles: number;
  /** Per-handle caches, dropped with their handle: counts, and the cached meshes' bytes. */
  shapeCaches: {
    fingerprints: number;
    massProperties: number;
    meshes: number;
    meshBytes: number;
    geometry: number;
  };
}

/** The kernel worker's memory: live handles, Wasm heap and the regen engine's holdings. */
export interface KernelMemoryStats {
  /** Live façade shape handles of every owner (regen cache, imports, callers); `-1` before init. */
  liveHandles: number;
  /** Bytes of the kernel's Wasm linear memory (grows on demand, never shrinks); `-1` if unknown. */
  wasmHeapBytes: number;
  regen: RegenMemoryStats;
}

/** The kernel worker's full Comlink surface from M1 on. */
export interface ModelingApi extends KernelApi {
  /** Per-part cache bound (device tiers pass smaller values). */
  configureRegen(options: {
    maxSpareResults?: number;
    /** M2.5: version slots kept per part besides `'main'` (LRU; default 2). */
    maxVersionSlots?: number;
  }): Promise<void>;
  fingerprints(shape: ShapeHandle): Promise<Result<ShapeFingerprints>>;
  /** H1 memory guard snapshot: diagnostics and the soak test read it. */
  memoryStats(): Promise<KernelMemoryStats>;
  regenerate(request: RegenRequest): Promise<RegenResult>;
  /** Persistent reference (with fingerprint) for a picked sub-shape of the latest regen. */
  refFor(partId: Id, query: EntityQuery): Promise<EntityRef | null>;
  /** Exports bodies of the latest regen of a part. Bytes are transferred. */
  exportPart(
    partId: Id,
    format: ExportFormat,
    options?: ExportOptions,
  ): Promise<
    { ok: true; bytes: Uint8Array; pmi?: PmiExportReport } | { ok: false; error: KernelError }
  >;
  /**
   * Meshes of the latest regen's bodies at an export quality, for the mesh formats written outside
   * the kernel (3MF, GLB): chord deviation in mm and angle in radians, as `ExportOptions` (default:
   * standard). A mesh-only body returns its own triangles. Buffers are transferred.
   */
  bodyMeshes(
    partId: Id,
    options?: Pick<ExportOptions, 'bodies' | 'linearDeflection' | 'angularDeflection'>,
  ): Promise<Result<{ id: string; mesh: MeshBuffers }[]>>;
  /**
   * Imports a STEP/BREP/STL file as reference bodies (M1: STEP → solids). M5: a STEP file's
   * semantic and presentation PMI come back in `pmi`, on the returned bodies' sub-shape indices.
   */
  importFile(
    bytes: Uint8Array,
    format: ExportFormat,
  ): Promise<
    | {
        ok: true;
        bodies: { shape: ShapeHandle; mesh: MeshBuffers; name?: string }[];
        pmi?: PmiImportResult;
      }
    | { ok: false; error: KernelError }
  >;
  /** Drops cached results and shapes for a part (document closed); one slot, or all of them. */
  closePart(partId: Id, slot?: RegenSlot): Promise<void>;
  /** M2: exact measurement on the latest regen of a part (bodies by BodyResult id). */
  measure(partId: Id, a: MeasureTarget, b?: MeasureTarget): Promise<Result<Measurement>>;
  /**
   * M2.5: geometric compare of the latest regens of a part in two slots (PLAN §8A.3): boolean
   * differences B − A and A − B, meshed at `quality`, plus mass and bounding box of each side.
   */
  compare(
    partId: Id,
    a: RegenSlot,
    b: RegenSlot,
    quality: MeshQuality,
  ): Promise<Result<GeometricDiff>>;
  /** M4: the final shape of the latest regen of a part in a slot, for the drawing worker. */
  shapeForDrawing(partId: Id, slot?: RegenSlot): Promise<Result<ShapeForDrawing>>;
  /**
   * M6 (ADR-110): the exact geometry of every face, edge and vertex of the latest regen that a mate
   * can use, for the part cache. Read-only. `INVALID_INPUT` when the slot has not been regenerated.
   */
  connectors(partId: Id, slot?: RegenSlot): Promise<Result<PartConnectors>>;
  /**
   * M4: anchors of arbitrary refs in the latest regen of a part in `slot` (default `'main'`),
   * resolved with the annotation rules; one answer per query, in order (ADR-092 proposal 2). The
   * drawing import places promoted fillet, chamfer and revolve values with it. Read-only.
   */
  annotationAnchors(
    partId: Id,
    queries: AnchorQuery[],
    slot?: RegenSlot,
  ): Promise<Result<AnchorAnswer[]>>;
}
