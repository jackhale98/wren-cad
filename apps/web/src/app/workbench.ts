/**
 * The workbench: the app's controller between the document store (single source of truth), the
 * regen engine, the viewport and the React chrome. React renders state from here
 * (`useObservable`) and calls its intention-revealing methods; nothing in React talks to the
 * engine or the viewport directly.
 */

import type {
  CameraChange,
  Command,
  DeviceCapabilities,
  DeviceTier,
  EntityRef,
  EvalResult,
  Expr,
  Feature,
  FeatureStatus,
  HighlightItem,
  Id,
  JsonPatchOp,
  Material,
  MeshBuffers,
  NamedDimension,
  Part,
  PickHit,
  PickKind,
  ProjectFiles,
  RegenResult,
  SketchFeature,
  SketchVisibility,
  SyncStatus,
  TouchViewport,
  Vec3,
  ViewportGesture,
  WrenDoc,
} from '@wren-cad/contracts';
import {
  compileCommand,
  createDocumentStore,
  type DocumentStoreImpl,
  expressionEngine,
  scopeOf,
  tryResolveDensity,
  UNITS,
  ulid,
  validateParamName,
} from '@wren-cad/document';
import {
  canDockBoth,
  type ExportRequest,
  eventBindingId,
  type KeymapOverrides,
  type MotionInputLike,
  type SheetSnap,
  type SheetTabId,
  type ToolId,
} from '@wren-cad/ui';
import type { AssemblySession } from '../assembly/session';
import { type Autosaver, createAutosaver } from '../doc/autosave';
import { ensureDrawingSupport } from '../doc/drawing-support';
import type { DocLibrary, OpenedFile, ProjectBundle, StoredBundle } from '../doc/library';
import {
  contextFeatureTools,
  contextTools,
  type FeatureTool,
  type ModelTool,
  newSketch,
} from '../features/factories';
import { bootEngine, type EngineBoot } from '../model/engine';
import type { FaceInfo, SectionSettings } from '../model/faces';
import { isOriginPlane, ORIGIN_FRAMES, type PlaneFrame, toPlaneFrame } from '../model/frames';
import { foldHeals, type Heal } from '../model/heal';
import { type Attachment, createRegenLoop, type Modeling, type RegenLoop } from '../model/modeling';
import { openPartOf } from '../model/parts';
import { readOriginToggle, writeOriginToggle } from '../model/reference-names';
import { getDiagnostics } from '../platform/diagnostics';
import { capabilitiesFor, policyFor, type TierPolicy } from '../platform/tier-policy';
import type { Accepts } from '../selection/pick';
import type { RemoteResult, SyncController, SyncHost } from '../sync/controller';
import * as attention from './attention-actions';
import { ChangePreview } from './change-preview';
import { ConfigController } from './config-controller';
import { activeIdOf, type MassSummaryView } from './config-model';
import * as editLayout from './edit-layout';
import * as fileOps from './files';
import type { BubbleActionId } from './gestures';
import {
  commandFor,
  type InputSettings,
  loadInput,
  readFullEditor,
  readPreviewAssemblies,
  writePreviewAssemblies,
} from './input';
import * as keys from './keyboard';
import * as librarySave from './library-save';
import { Making, shownStatuses } from './making';
import { MeasureTool } from './measure-tool';
import type { MotionPrefs } from './motion';
import { type Observable, observable } from './observable';
import * as assemblies from './open-assembly';
import * as parts from './open-part';
import { PartRecords } from './part-records';
import * as pointer from './pointer';
import { PointerDowns } from './pointers';
import * as sync from './project-sync';
import { PushPullTool } from './push-pull';
import * as regenView from './regen-view';
import { SectionTool } from './section-tool';
import type { SketchSession } from './sketch-session';
import * as sketchVis from './sketch-visibility-sync';
import { SolvedPlacements } from './solved-placements';
import {
  type EngineState,
  initialUi,
  type RegenView,
  type SectionUi,
  type SettingsTab,
  type Toast,
  type UiState,
} from './state';
import * as hooks from './test-hooks';
import { failBoot, mark, markOnce } from './timing';
import * as tools from './tools';
import * as tree from './tree-actions';
import { Turns } from './turns';
import * as view from './view-actions';
import * as docView from './view-doc';
import { freshDocument, readLastDoc, writeLastDoc } from './workbench-util';

export type { MassSummaryView };
export { freshDocument };

export class Workbench {
  readonly store: DocumentStoreImpl;
  readonly ui: Observable<UiState> = observable(initialUi);
  readonly regen: Observable<RegenView | null> = observable<RegenView | null>(null);
  readonly engine: Observable<EngineState> = observable<EngineState>({
    status: { state: 'idle' },
    ready: false,
    error: null,
  });
  /** Library contents for the library panel (refreshed on demand). */
  readonly libraryEntries = observable<import('@wren-cad/contracts').LibraryEntry[] | null>(null);

  viewport: TouchViewport | null = null;
  canvas: HTMLCanvasElement | null = null;
  modeling: Modeling | null = null;
  /** Device tier and what it means (PLAN §8.4): regen budget, mesh quality, kernel boot. */
  readonly tier: DeviceTier;
  readonly policy: TierPolicy;
  /** The persisted "Use full editor" setting (phone only; ADR-101). */
  readonly fullEditor = observable(readFullEditor());
  /** What this device may do now: the tier plus the settings (ADR-101). Ask this, not the tier. */
  readonly capabilities: Observable<DeviceCapabilities>;
  /** The camera moved / came to rest (`onCamera`): `rest` counts the stops. */
  readonly camera = observable({ moving: false, rest: 0 });
  /** Every camera change (one per frame while moving), for HTML labels that follow geometry. */
  readonly cameraTick = observable(0);
  /** Millimetres between two grid lines, as the viewport draws them (status bar). */
  readonly gridStep = observable(10);
  /** Successful exports (the tutorial's last step). */
  readonly exports = observable(0);
  /** Why the last "Save as project folder" wrote nothing (shown inline in the export form). */
  readonly folderError = observable<{ message: string; replaceable: boolean } | null>(null);
  /** "Take the tour" requests (welcome card, ⌘K); the app runs the tutorial on a new part. */
  readonly tourRequests = observable(0);
  readonly pushPull: PushPullTool;
  /** The feature being made, from its tool to Done or Cancel (ADR-121). */
  readonly making: Making;
  /** Change preview (ADR-103): feature tint, extrude volume, Before. */
  readonly changePreview: ChangePreview;
  /** Part configurations (M3.7): what is regenerated, edit scope, the table, background builds. */
  readonly config: ConfigController = new ConfigController(this);
  readonly sectionTool: SectionTool;
  readonly measure: MeasureTool;
  loop: RegenLoop | null = null;
  boot: EngineBoot | null = null;
  private libraryPromise: Promise<DocLibrary | null> | null = null;
  autosaver: Autosaver;
  shownBodies = new Set<string>();
  shownSketches = new Set<string>();
  ghosts = new Set<string>();
  markers = new Set<string>();
  /** Faces looked at for bubbles, push/pull and sections, per mesh (meshes are immutable). */
  faceCache = new WeakMap<MeshBuffers, Map<number, FaceInfo | null>>();
  /** Project files outside the document model (attachments, previews/, releases/). */
  extra: ProjectFiles = new Map();
  /** The cached shapes of the parts, kept beside the library (ADR-110). */
  readonly records: PartRecords = new PartRecords(this);
  /** The open document has a library entry (saved or opened from it). */
  inLibrary = false;
  /** Rebound reference names waiting to be folded into the next user edit (ADR-008). */
  heals = new Map<Id, Heal[]>();
  /** The document the pending heals were computed for: only that exact version may take them. */
  healsFor: WrenDoc | null = null;
  /** Auto-fit once per opened document, then leave the camera to the user. */
  fitPending = true;
  private initialBundle: Promise<StoredBundle | null> | null = null;
  firstRendered = false;
  /** Revision of the last live result whose deferred mass fetch finished (ADR-084). */
  massSettledRevision = -1;
  lastThumbAt = 0;
  private toastSeq = 0;
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup: Array<() => void> = [];
  /** Presses by pointer id (a pen and a finger, or two fingers, can be down at once). */
  readonly downs = new PointerDowns();
  sketch: SketchSession | null = null;
  /** A sketch that was closed while edits were still solving: resolves once they have landed. */
  sketchLanding: Promise<void> | null = null;
  private sketchModule: Promise<typeof import('./sketch-session')> | null = null;
  /** Top bar: sync status and branch of the open project (M2.5; `local` until linked). */
  readonly projectBar = observable<{ status: SyncStatus; branch: string | null; kind?: string }>({
    status: { state: 'local' },
    branch: null,
  });
  /** Connections, sync and versions (lazy chunk with `@wren-cad/sync` and isomorphic-git). */
  syncCtl: SyncController | null = null;
  syncLoad: Promise<SyncController> | null = null;
  /** Library writes run one at a time (saves and sync's compare-and-swap writes). */
  libChain: Promise<unknown> = Promise.resolve();
  /** The document object last written to the library (sync may replace only that one). */
  persistedDoc: WrenDoc | null = null;
  /** History files written in memory and not yet saved. */
  extraDirty = false;
  /** A merged result from sync waits for the current sketch or drag to finish. */
  syncDeferred = false;
  /** The store change being applied came from another device: don't autosave it back. */
  applyingRemote = false;

  constructor() {
    this.tier = getDiagnostics().tier;
    this.policy = policyFor(this.tier);
    this.capabilities = observable(
      capabilitiesFor(this.tier, { fullEditor: this.fullEditor.get() }),
    );
    // The inspector panel starts open beside the view on desktop, closed on a tablet, or where it
    // would cover the view, until editing opens it.
    const { density } = this.capabilities.get();
    const inspectorOpen =
      density === 'compact' && canDockBoth(window.innerWidth || 1280, undefined, density);
    this.ui.set((u) => ({ ...u, inspectorOpen }));
    this.pushPull = new PushPullTool(this);
    this.changePreview = new ChangePreview(this);
    this.sectionTool = new SectionTool(this);
    this.measure = new MeasureTool(this);
    // Coalescing groups are closed explicitly (pointer up, Enter, blur); the idle window only
    // guards against a forgotten commit, so it is long enough that a drag or a typed value on a
    // busy main thread (software GL, long regens) never splits into several undo steps.
    this.store = createDocumentStore(freshDocument(), { coalesceWindowMs: 10_000 });
    this.making = new Making(this);
    this.placements = new SolvedPlacements(this.store);
    this.autosaver = createAutosaver({
      save: (doc) => this.saveToLibrary(doc),
      // Failures show as the lasting "Not being saved" notice (library-save.ts), not a toast.
    });
  }

  /** True in the review layout (bottom-sheet shell), whatever the tier. */
  get review(): boolean {
    return this.capabilities.get().layout === 'review';
  }

  /** Phone: switch between the review shell and the full editor. Remounts the chrome only. */
  setFullEditor(on: boolean): void {
    editLayout.setFullEditor(this, on);
  }

  // ------------------------------------------------------------------ lifecycle

  start(): void {
    mark('shellInteractiveMs');
    this.cleanup.push(
      this.store.subscribe((doc, change) => this.onDocChange(doc, change.patches[0]?.path === '')),
      this.ui.subscribe(() => this.onUiChange()),
      this.listen(window, 'keydown', (e) => this.onKey(e as KeyboardEvent)),
      // Hold-to-see "Before" ends with its key, or when the window loses focus.
      this.listen(window, 'keyup', (e) => keys.onKeyUp(this, e as KeyboardEvent)),
      this.listen(window, 'blur', () => this.changePreview.setBefore(false)),
      this.listen(document, 'visibilitychange', () => {
        if (document.visibilityState === 'hidden') void this.flushSave();
        else void librarySave.refreshFromLibrary(this);
      }),
      this.listen(window, 'focus', () => void librarySave.refreshFromLibrary(this)),
      () => {
        clearTimeout(this.retryTimer);
        clearTimeout(this.adoptTimer);
      },
      this.listen(window, 'pagehide', () => void this.flushSave()),
    );
    this.bootKernelIfEager();
    void this.resolveInitialDocument();
  }

  /**
   * Boots the kernel now unless the tier loads it lazily (phone: a viewer of cached meshes until
   * the first edit or measurement, or a document that has no cached meshes).
   */
  bootKernelIfEager(): void {
    if (this.policy.kernelBoot === 'eager') this.bootKernel();
  }

  /** The kernel is needed now (an edit, a measurement, a document with nothing cached). */
  ensureKernel(): void {
    this.bootKernel();
  }

  /** Whether the kernel worker has been started (phone: lazily). */
  get kernelStarted(): boolean {
    return this.boot !== null;
  }

  /**
   * Starts reading the last document (and the shape of its first part) from the library before React renders,
   * so a cached document is on screen before the kernel is ready (PLAN §10: ≤ 500 ms).
   */
  prefetchInitialDocument(): void {
    if (this.initialBundle) return;
    const lastId = readLastDoc();
    if (lastId) void this.records.open();
    this.initialBundle = lastId
      ? this.library().then(async (lib) => {
          if (!lib) return null;
          try {
            const bundle = await lib.open(lastId);
            // The shape of the part it opens with, so that the first frame can show it.
            const first = bundle.doc.parts[0];
            if (first) await this.records.read(bundle.doc, first.id);
            markOnce('libraryOpenMs');
            return bundle;
          } catch (e) {
            console.warn('Could not reopen the last document:', String(e));
            writeLastDoc(undefined);
            return null;
          }
        })
      : Promise.resolve(null);
  }

  /**
   * Starts the kernel worker and the regen engine (idempotent). `main.tsx` calls this before the
   * first render so Wasm streaming/compilation overlaps the shell's paint (PLAN §4, §10).
   */
  bootKernel(): void {
    if (this.boot) return;
    // Download progress arrives hundreds of times a second; re-rendering the shell for each one
    // competes with the kernel boot. Show it at ≤ 8 Hz; every other state change immediately.
    let lastProgress = 0;
    const boot = bootEngine((status) => {
      if (this.boot !== boot) return;
      if (status.state === 'downloading') {
        const now = performance.now();
        if (now - lastProgress < 125) return;
        lastProgress = now;
      }
      this.engine.set((s) => ({ ...s, status }));
    });
    this.boot = boot;
    boot.modeling.then(
      (modeling) => {
        if (this.boot === boot) this.onEngineReady(modeling);
      },
      (err: unknown) => {
        if (this.boot !== boot || (err instanceof Error && err.message === 'disposed')) return;
        const message = err instanceof Error ? err.message : 'The geometry kernel failed to start.';
        failBoot(`kernel: ${message}`);
        this.engine.set((s) => ({
          ...s,
          error: message,
          status: { state: 'error', error: { code: 'INTERNAL', message } },
        }));
      },
    );
  }

  dispose(): void {
    this.deviceDispose?.();
    for (const fn of this.cleanup) fn();
    this.cleanup = [];
    this.loop?.dispose();
    this.loop = null;
    this.boot?.dispose();
    this.boot = null;
    this.sketch?.dispose();
    this.leaveAssembly();
    this.records.dispose();
  }

  listen(target: EventTarget, type: string, fn: (e: Event) => void, capture = false) {
    target.addEventListener(type, fn, capture);
    return () => target.removeEventListener(type, fn, capture);
  }

  /**
   * The library (lazy). Null when storage is unavailable, which also shows "Not being saved"; the
   * next call tries again.
   */
  library(): Promise<DocLibrary | null> {
    this.libraryPromise ??= import('../doc/library')
      .then((m) => m.createDocLibrary())
      .catch((e: unknown) => {
        console.warn('Could not open the library:', String(e));
        this.libraryPromise = null;
        librarySave.storageUnavailable(this);
        return null;
      });
    return this.libraryPromise;
  }

  /** Why recent edits are not reaching the library (shown until they do); null when they are. */
  readonly saveProblem = observable<string | null>(null);
  retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** What this tab last read from or saved to the library (null: never saved). */
  base: librarySave.SavedBase | null = null;
  /** The library is ahead of the screen: taken in when the current edit is over. */
  adoptTimer: ReturnType<typeof setTimeout> | undefined;
  /** The library thumbnail being taken after the last save. */
  thumbTask: Promise<void> = Promise.resolve();

  /** Tries again to save everything that has not reached the library. */
  retrySave(): Promise<void> {
    return librarySave.retrySave(this);
  }

  /**
   * Settles once the last document has been read from the library (or at most `timeoutMs`): the
   * viewport waits for it before compiling its shaders, which would otherwise hold up the read.
   */
  initialDocumentRead(timeoutMs = 400): Promise<void> {
    this.prefetchInitialDocument();
    const read = (this.initialBundle ?? Promise.resolve(null)).then(
      () => undefined,
      () => undefined,
    );
    return Promise.race([read, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
  }

  private async resolveInitialDocument(): Promise<void> {
    if (!readLastDoc()) this.patchUi({ welcome: true }); // first launch
    this.prefetchInitialDocument();
    const bundle = await this.initialBundle;
    if (bundle && !this.ui.get().ready) {
      if (this.store.load(bundle.doc).ok) {
        this.setProjectFiles(bundle, true);
        void this.showCached();
      }
    }
    this.ui.set((u) => ({ ...u, ready: true }));
    // Annotations and drawings are a separate chunk; fetch it once the screen is up (a stored
    // document that needs it already waited for it in the library).
    void ensureDrawingSupport().catch(() => undefined);
    if (bundle) {
      this.persistedDoc = this.doc;
      this.base = {
        revision: bundle.revision,
        doc: this.doc,
        extra: new Map(bundle.extra),
      };
    }
    this.projectOpened();
    this.loop?.request();
    this.kernelIfNothingCached();
    this.markViewerShown();
    void import('../doc/library').then(({ onLaunchFiles }) =>
      onLaunchFiles((files) => {
        const f = files[0];
        // Opened from the OS (double-click, "Open with"): a CAD file starts its own document
        // rather than landing in whatever was open last.
        if (f) void this.openBytes(f.name, f.bytes, 'new');
      }),
    );
  }

  /** A document with features but no cached meshes can only be shown by the kernel: boot it. */
  kernelIfNothingCached(): void {
    if (this.boot || (this.part?.features.length ?? 0) === 0) return;
    const view = this.regen.get();
    if (view?.source === 'cache' && view.result.partId === this.part?.id) return;
    this.ensureKernel();
  }

  /**
   * Lazy tiers show the document without the kernel (cached meshes, or nothing to show): that
   * first frame is the "first body" for the boot timing marks.
   */
  markViewerShown(): void {
    const v = this.viewport;
    if (this.boot || this.firstRendered || !v || !this.ui.get().ready) return;
    this.firstRendered = true;
    void v.nextFrame().then(() => mark('firstBodyMs'));
  }

  /**
   * Resolves once the kernel is up and the latest live regen is of the current document (booting
   * the kernel on lazy tiers). False when the kernel failed to start.
   */
  async whenLive(): Promise<boolean> {
    this.ensureKernel();
    const modeling = await this.boot?.modeling.catch(() => null);
    if (!modeling) return false;
    for (let i = 0; i < 400; i++) {
      await this.loop?.whenIdle();
      const r = this.regen.get();
      if (r?.source === 'live' && r.doc === this.viewDoc()) return true;
      if (!this.loop) return false;
      this.loop.request();
      await new Promise((res) => setTimeout(res, 25));
    }
    return false;
  }

  private onEngineReady(modeling: Modeling): void {
    this.modeling = modeling;
    this.engine.set((s) => ({ ...s, ready: true }));
    // The tier's regen cache budget (also sent before init by createKernelClient).
    const spare = this.policy.regenMaxSpareResults;
    if (spare !== undefined) void modeling.port.configureRegen?.({ maxSpareResults: spare });
    this.loop = createRegenLoop({
      port: modeling.port,
      // Phones settle at coarse meshes (viewer-first, memory); others refine on idle.
      fine: this.policy.meshQuality === 'fine',
      getDoc: () => this.viewDoc(),
      partOf: (doc) => this.partIn(doc)?.id ?? null,
      onResult: (o) => this.onRegen({ ...o, source: 'live' }),
      onMass: (o) => regenView.onMass(this, o.result),
      // As the engine resolves it (outputs.ts `densityOf`), for the deferred mass fetch (ADR-084).
      density: (doc, partId) => {
        const m = doc.parts.find((p) => p.id === partId)?.material;
        const d = m ? tryResolveDensity(m, undefined, scopeOf(doc)) : undefined;
        return d?.ok ? d.value : undefined;
      },
      onError: (e) => this.toast(e.message, 'error'),
      attachments: (doc) => this.attachmentsFor(doc),
      // Change preview: the solid of the feature being edited, when this is the displayed document.
      preview: (doc) => (doc === this.viewDoc() ? this.changePreview.requestId() : null),
    });
    if (this.ui.get().ready) this.loop.request();
  }

  /**
   * The document as regenerated for display. While an inspector pick field takes edges or faces,
   * the model is rolled back to just before that feature (as Onshape does), so picks name the
   * feature's *input* geometry, never its own output.
   */
  viewDoc(): WrenDoc {
    return docView.viewDoc(this);
  }

  viewMemo: { doc: WrenDoc; partId: Id; index: number; out: WrenDoc } | null = null;
  private lastPickKey = '';
  /** Feature statuses of the last regen of the real (not rolled-back-for-picking) document. */
  readonly treeStatuses = observable<RegenResult['features'] | undefined>(undefined);
  /** The same as the kernel reported them, before what the app leaves out (making.ts). */
  statuses: RegenResult['features'] = [];

  /** Statuses for the tree and the inspector; without `next` the last ones are looked at again. */
  publishStatuses(next?: RegenResult['features'], tried?: FeatureStatus): void {
    if (next) {
      const has = !tried || next.some((s) => s.featureId === tried.featureId);
      this.statuses = has ? next : [...next, tried];
    } else if (this.treeStatuses.get() === undefined) return;
    this.treeStatuses.set([...shownStatuses(this, this.statuses)]);
  }

  private onUiChange(): void {
    this.sectionTool.onUiChange();
    if (this.syncDeferred && !this.midEdit()) {
      // The sketch or drag that held back a synced change is over: merge it in now.
      this.syncDeferred = false;
      void this.syncCtl?.syncNow();
    }
    const p = this.ui.get().picking;
    const key = p ? `${p.featureId}|${p.path}` : '';
    // Before ends with the feature it was showing the model without (closed, deleted, another one).
    if (this.ui.get().before && !this.changePreview.canShowBefore())
      this.patchUi({ before: false });
    const viewKey = this.ui.get().before ? `${key}|before|${this.ui.get().featureId}` : key;
    // A feature opened for editing has no preview solid in the result on screen: ask for it.
    const previewId = this.changePreview.requestId();
    const wantSolid =
      previewId !== null &&
      previewId !== this.lastPreviewId &&
      !this.changePreview.carries(previewId);
    this.lastPreviewId = previewId;
    if (viewKey !== this.lastPickKey || wantSolid) {
      this.lastPickKey = viewKey;
      this.loop?.request();
    }
    this.changePreview.sync(); // tint, prism and solid follow the edited feature
    // Which sketches show depends on what is being edited or picked: re-evaluate whenever that
    // changes, on every path (Done, clear selection, Esc, tree clicks), not only on some of them.
    const u = this.ui.get();
    const visKey = `${u.featureId ?? ''}|${key}|${u.prompt?.tool ?? ''}|${u.sketch?.featureId ?? ''}`;
    if (visKey !== this.lastVisKey) {
      this.lastVisKey = visKey;
      this.refreshSketchVisibility();
    }
  }
  private lastVisKey = '';
  private lastPreviewId: Id | null = null;

  /** Stable subscribe/snapshot pair for `useSyncExternalStore`. */
  readonly subscribeDoc = (listener: () => void): (() => void) =>
    this.store.subscribe(() => listener());
  readonly getDoc = (): WrenDoc => this.store.getDoc();

  get doc(): WrenDoc {
    return this.store.getDoc();
  }

  // ------------------------------------------------------------------ parts (M6 6.1b)

  /** The open part's id (`null`: the first). Set by `openPart` and document loads only. */
  readonly openPartId = observable<Id | null>(null);
  /** The part that was open before, to go back to when the open one is deleted. */
  partBefore: Id | null = null;
  /** Parts the engine holds shapes of, least recently built first. */
  readonly builtParts = new Set<Id>();
  /** What builds a part for an assembly, reads it and closes it again: one part at a time. */
  readonly partTurns = new Turns();

  /** The part being shown and edited; null while an assembly is. */
  get part(): Part | null {
    if (this.openAssemblyId.get() !== null) return null;
    return openPartOf(this.doc, this.openPartId.get());
  }

  /** The open part as another document has it: a configuration's, a version's. */
  partIn(doc: WrenDoc): Part | null {
    const id = this.part?.id;
    return doc.parts.find((p) => p.id === id) ?? null;
  }

  openPart(id: Id): boolean {
    return parts.openPart(this, id);
  }

  openPartWith(featureId: Id): boolean {
    return parts.openPartWith(this, featureId);
  }

  partBuilt(id: Id): void {
    parts.partBuilt(this, id);
  }

  addPart(name?: string): boolean {
    return parts.addPart(this, name);
  }

  duplicatePart(id: Id): boolean {
    return parts.copyPart(this, id);
  }

  renamePart(id: Id, name: string): void {
    parts.renamePart(this, id, name);
  }

  removePart(id: Id): boolean {
    return parts.removePart(this, id);
  }

  // ------------------------------------------------------------------ assemblies (M6 6.3)

  /** The assembly on screen instead of a part. Set by `openAssembly` and `leaveAssembly` only. */
  readonly openAssemblyId = observable<Id | null>(null);
  /** Its controller, once its chunk has loaded; `assemblyReady` counts up then. */
  assembly: AssemblySession | null = null;
  readonly assemblyReady = observable(0);
  /** Stores where the mates put components after a part changed, with the step that changed it. */
  readonly placements: SolvedPlacements;
  /** "Preview: assemblies" (per device): offers them in projects that have none yet. */
  readonly previewAssemblies = observable(readPreviewAssemblies());

  setPreviewAssemblies(on: boolean): void {
    writePreviewAssemblies(on);
    this.previewAssemblies.set(on);
  }

  openAssembly(id: Id): Promise<boolean> {
    return this.track(assemblies.openAssembly(this, id));
  }

  leaveAssembly(): void {
    assemblies.leaveAssembly(this);
  }

  addAssembly(): Promise<boolean> {
    return this.track(assemblies.addAssembly(this));
  }

  renameAssembly(id: Id, name: string): void {
    assemblies.renameAssembly(this, id, name);
  }

  removeAssembly(id: Id): boolean {
    return assemblies.removeAssembly(this, id);
  }

  // ------------------------------------------------------------------ document changes

  /** Names of features seen in this session, so "<name> was deleted" can still name a deleted cause. */
  private readonly names = new Map<Id, string>();
  rememberedName(id: Id): string | undefined {
    return this.names.get(id);
  }

  /** `loaded`: the document was replaced (open/new), not edited: nothing to autosave yet. */
  private onDocChange(doc: WrenDoc, loaded: boolean): void {
    if (this.placements.follow(loaded)) return; // it has been here again, with the newer document
    this.syncCollapsed();
    parts.followDocument(this, doc);
    if (loaded) this.config.reset();
    else this.config.builds.cancel();
    if (!this.ui.get().ready) return;
    this.loop?.request();
    if (!loaded && !this.applyingRemote) this.autosaver.schedule(doc);
    if (!loaded && this.ui.get().welcome) this.patchUi({ welcome: false });
    const part = this.part;
    const ids = new Set(part?.features.map((f) => f.id));
    for (const f of part?.features ?? []) this.names.set(f.id, f.name);
    const u = this.ui.get();
    if (u.featureId && !ids.has(u.featureId)) this.patchUi({ featureId: null, picking: null });
    if (u.sketch && !ids.has(u.sketch.featureId)) this.sketch?.exit(false);
    this.sketch?.onDocChange();
    this.assembly?.onDocChange();
    this.refreshSketchVisibility();
  }

  apply(command: Command, label?: string, coalesceKey?: string): boolean {
    this.ensureKernel(); // phones boot the kernel on the first edit
    if (this.making.id !== null && !this.making.covers(command)) this.making.finish();
    // Stale reference names the engine rebound ride along with this edit (ADR-008).
    // Heals from a regen of another version (before an undo/redo/load) would rename references
    // that version had: drop them; the next regen of this version computes its own.
    const heals = this.healsFor === this.config.resolved().doc ? this.heals : new Map<Id, Heal[]>();
    const folded = foldHeals(command, this.part ?? undefined, heals, (c) =>
      compileCommand(this.store.getDoc(), c),
    );
    this.heals = new Map();
    this.healsFor = null;
    // A joined edit (Make parameter) merges into the step that opened it and keeps its label.
    const lbl = this.joinKey !== null ? undefined : (label ?? folded.label);
    const key = this.joinKey ?? coalesceKey;
    const r = this.store.apply(folded.command, {
      ...(lbl ? { label: lbl } : {}),
      ...(key ? { coalesceKey: key } : {}),
    });
    if (!r.ok) {
      this.toast(r.error, 'error');
      return false;
    }
    return true;
  }

  /** Abandons the open edit group `key` (Esc or a pointer cancel mid-drag): nothing stays in history. */
  cancelEdit(key: string): boolean {
    return this.store.cancelGroup(key);
  }

  commit(): void {
    if (this.joinKey !== null) return; // closed by `endMakeParameter`
    this.store.commit();
  }

  /** Set by `makeParameter`: every `apply` until `endMakeParameter` joins its undo step (ADR-080). */
  private joinKey: string | null = null;

  /** Make parameter: adds `name = expr`; the field's next edit (it commits the name) joins the step. */
  makeParameter(name: string, expr: Expr): string | undefined {
    const bad = validateParamName(name);
    if (bad) return bad;
    if (UNITS.has(name)) return `‘${name}’ is a unit; pick another name`;
    if (this.doc.params.some((p) => p.name === name)) return `“${name}” is already used`;
    const key = `make-param:${ulid()}`;
    const param = { id: ulid(), name, expr };
    if (!this.apply({ kind: 'addParam', param }, `Make parameter ${name}`, key)) return 'Failed';
    this.joinKey = key;
    return undefined;
  }

  /**
   * A parameter edit (Default or a configuration override). With a sketch open, the sketch
   * re-solves and redraws at once, and its new geometry joins this edit's undo step (ADR-080).
   */
  applyRefit(command: Command): void {
    const sketch = this.sketch;
    if (!sketch) {
      this.apply(command);
      this.commit();
      return;
    }
    // One edit at a time: a second commit while the first refit is still solving waits for it, so
    // each parameter edit keeps its own undo step together with its own geometry.
    const run = async () => {
      const s = this.sketch;
      if (!s) {
        this.apply(command);
        this.commit();
        return;
      }
      const key = `param-edit:${ulid()}`;
      s.refitPending = true;
      if (!this.apply(command, undefined, key)) {
        s.refitPending = false;
        return;
      }
      this.joinKey = key;
      await s.refit().catch(() => undefined);
      this.joinKey = null;
      this.store.commit();
    };
    this.refitChain = this.refitChain.then(run, run);
    void this.track(this.refitChain);
  }
  private refitChain: Promise<void> = Promise.resolve();

  /** Closes the step, once a sketch's queued dimension edit has landed. */
  endMakeParameter(): void {
    const end = () => {
      this.joinKey = null;
      this.store.commit();
    };
    if (this.sketch?.busy) void this.track(this.sketch.whenSettled().then(end));
    else end();
  }

  /** Undo/redo wait for sketch edits still being solved (they land first, then are undone). */
  undo(): void {
    const run = () => {
      this.changePreview.clear();
      this.dismissToast(); // it told of the step that is now undone
      parts.step(this, 'undo');
    };
    // Tracked, so `idle()` waits for the deferred undo/redo too.
    if (this.sketch?.busy) void this.track(this.sketch.whenSettled().then(run));
    else run();
  }

  redo(): void {
    const run = () => {
      this.changePreview.clear();
      this.dismissToast();
      parts.step(this, 'redo');
    };
    // Tracked, so `idle()` waits for the deferred undo/redo too.
    if (this.sketch?.busy) void this.track(this.sketch.whenSettled().then(run));
    else run();
  }

  // ------------------------------------------------------------------ regeneration → viewport

  private onRegen(raw: RegenView): void {
    regenView.onRegen(this, raw);
  }

  /**
   * Fits the view once per opened document — when its first geometry arrives, and, for a document
   * that started empty, when its first body would not be fully visible — then leaves the camera to
   * the user.
   */
  keepInView(view: RegenView): void {
    regenView.keepInView(this, view);
  }

  /** Set by document loads (the first geometry always fits); a fresh empty document fits only if needed. */
  fitOnFirstGeometry = false;

  /** Shows the open part's cached shape until the live regen replaces it, else boots the kernel. */
  showCached(): Promise<void> {
    return this.track(regenView.showCached(this));
  }

  markCachedFrame(): void {
    regenView.markCachedFrame(this);
  }

  /** Body pick indices change between regens: re-find selected faces/edges by name. */
  remapSelection(result: RegenResult): void {
    regenView.remapSelection(this, result);
  }

  attachViewport(viewport: TouchViewport, canvas: HTMLCanvasElement): void {
    regenView.attachViewport(this, viewport, canvas);
  }

  onCamera(c: CameraChange): void {
    regenView.onCamera(this, c);
  }

  /** Projects a world point to stage px (canvas-relative), or null when off screen. */
  project(p: Vec3): { x: number; y: number } | null {
    return regenView.project(this, p);
  }

  /** Face geometry (centroid, normal, planar) of a body face in the current regen; cached. */
  face(bodyId: string, index: number): FaceInfo | null {
    return regenView.face(this, bodyId, index);
  }

  onDragOver(e: DragEvent): void {
    regenView.onDragOver(this, e);
  }

  /** Files dropped on the viewport: a `.wrencad` opens, CAD/mesh files import into the part. */
  onDrop(e: DragEvent): Promise<void> {
    return regenView.onDrop(this, e);
  }

  viewportFailed(message: string): void {
    regenView.viewportFailed(this, message);
  }

  bodyColor(): string | undefined {
    return regenView.bodyColor(this);
  }

  syncGridStep(): void {
    const step = this.viewport?.gridStep?.();
    if (step) this.gridStep.set(step);
  }

  syncViewport(): void {
    regenView.syncViewport(this);
  }

  /**
   * The old location of every unresolved reference (PLAN §7.3 rule 4): dashed warning markers at
   * the stored fingerprint, until the user re-picks it.
   */
  syncAttentionMarkers(): void {
    regenView.syncAttentionMarkers(this);
  }

  /** The ids of the sketches the viewport shows (what the tree's eye draws). */
  readonly shownSketchIds = observable<ReadonlySet<Id>>(new Set());

  /** ADR-093: the plane, axis and point features the viewport draws (the tree's eye reads it). */
  readonly shownReferenceIds = observable<ReadonlySet<Id>>(new Set());
  /** The last reference set handed to the viewport (skips identical pushes). */
  referenceKey = '';
  /** "Show origin planes": a per-device view toggle (localStorage), hidden by default. */
  readonly originPlanes = observable<boolean>(readOriginToggle());
  originApplied = false;

  setOriginPlanes(show: boolean): void {
    if (show === this.originPlanes.get()) return;
    writeOriginToggle(show);
    this.originPlanes.set(show);
    this.refreshSketchVisibility();
  }

  /**
   * Which sketches are shown (`sketchShown`, ADR-060 / ADR-066): the document's per-sketch
   * visibility, the consumed-sketch default, and picking / editing. The tree's eye reads the same
   * set (`shownSketchIds`), so it matches the viewport exactly.
   */
  refreshSketchVisibility(): void {
    sketchVis.refreshSketchVisibility(this);
  }

  /** Selection + preselection highlights (sketch mode adds its own). */
  pushHighlights(): void {
    regenView.pushHighlights(this);
  }

  highlightsForRefs(f: Feature, result: RegenResult): HighlightItem[] {
    return regenView.highlightsForRefs(this, f, result);
  }

  // ------------------------------------------------------------------ pointer input

  /** Canvas-relative CSS px of a pointer event. */
  local(e: { clientX: number; clientY: number }): { x: number; y: number } {
    return pointer.local(this, e);
  }

  /** Kinds selectable right now (model mode). */
  pickKinds(): PickKind[] {
    return pointer.pickKinds(this);
  }

  /** What the inspector field being picked accepts (null when nothing is being picked). */
  pickAccepts(): Accepts | null {
    return pointer.pickAccepts(this);
  }

  /** The prompt chip text while an inspector field is picked (the tool's own wording first). */
  pickPrompt(): string | null {
    return pointer.pickPrompt(this);
  }

  /** What the list field being picked holds, and whether another pick follows it. */
  pickProgress(): { count: number; more: boolean } | null {
    return pointer.pickProgress(this);
  }

  pick(e: PointerEvent | MouseEvent, kinds: PickKind[], all = true): PickHit[] {
    return pointer.pick(this, e, kinds, all);
  }

  /** Viewport pick at canvas px with the pointer type's tolerance. */
  pickAt(x: number, y: number, pointerType: string, kinds: PickKind[], all = true): PickHit[] {
    return pointer.pickAt(this, x, y, pointerType, kinds, all);
  }

  regionAreas = new WeakMap<MeshBuffers, number>();

  /** Area (mm²) of a picked sketch region's mesh (cached per immutable mesh). */
  regionArea(h: PickHit): number {
    return pointer.regionArea(this, h);
  }

  /** Only presses on the canvas itself count (not the view cube or other host children). */
  onCanvas(e: Event): boolean {
    return pointer.onCanvas(this, e);
  }

  /** Time of the last pen contact (sketch mode: fingers never draw while the Pencil is in use). */
  lastPenAt = Number.NEGATIVE_INFINITY;

  /** The Apple Pencil was used anywhere in the app in the last 10 minutes. */
  penRecentlyUsed(): boolean {
    return pointer.penRecentlyUsed(this);
  }

  onPointerMove(e: PointerEvent): void {
    pointer.onPointerMove(this, e);
  }

  // ------------------------------------------------------------------ box selection

  /** A left press in model mode that may turn into a box selection (mouse and Pencil only). */
  boxDown: { id: number; x: number; y: number; on: boolean } | null = null;
  penHold: {
    id: number;
    x: number;
    y: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  boxAllowed(): boolean {
    return pointer.boxAllowed(this);
  }

  /** Left-drag in model mode: the rubber band. Returns true while a box is being dragged. */
  boxMove(e: PointerEvent): boolean {
    return pointer.boxMove(this, e);
  }

  /** Release of a box drag: pick the rectangle and fold it into the selection. */
  boxEnd(e: PointerEvent): boolean {
    return pointer.boxEnd(this, e);
  }

  /**
   * A box selection: left to right selects what lies entirely inside (window), right to left what
   * the box touches (crossing). Shift adds, Ctrl / Cmd toggles, a plain drag replaces.
   */
  applyBox(
    box: NonNullable<UiState['box']>,
    mods: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ): Promise<void> {
    return pointer.applyBox(this, box, mods);
  }

  /** The Pencil whose long press opened the radial menu: its lift must not also be a click. */
  penOpened: number | null = null;

  endPenHold(): void {
    pointer.endPenHold(this);
  }

  /** A Pencil press held still opens the radial menu (touch uses the viewport's long-press). */
  startPenHold(e: PointerEvent): void {
    pointer.startPenHold(this, e);
  }

  setHover(hit: PickHit | null): void {
    pointer.setHover(this, hit);
  }

  onPointerDown(e: PointerEvent): void {
    pointer.onPointerDown(this, e);
  }

  onPointerUp(e: PointerEvent): void {
    pointer.onPointerUp(this, e);
  }

  onPointerCancel(e: PointerEvent): void {
    pointer.onPointerCancel(this, e);
  }

  onClick(e: PointerEvent): void {
    pointer.onClick(this, e);
  }

  /** A tap or click at canvas px: the best hit, or the "Which one?" chooser for near-ties. */
  tapAt(x: number, y: number, pointerType: string, additive: boolean): void {
    pointer.tapAt(this, x, y, pointerType, additive);
  }

  /** Discrete viewport gestures (PLAN §9.3): see `gestureAction` for the mapping. */
  onGesture(g: ViewportGesture): void {
    pointer.onGesture(this, g);
  }

  /** Double-tap on geometry: centre it and fill about half the view with it. */
  zoomToHit(hit: PickHit): void {
    pointer.zoomToHit(this, hit);
  }

  /** The chip of a reference in the inspector is pointed at: light that up (null: no more). */
  pointAt(ref: EntityRef | null): void {
    if (this.ui.get().pointedRef === ref) return;
    this.patchUi({ pointedRef: ref });
    this.pushHighlights();
  }

  /** Hover or Tab in the "Which one?" list preselects that candidate in the view. */
  previewChooser(index: number | null): void {
    pointer.previewChooser(this, index);
  }

  /** A hit was chosen (click or "Which one?"). */
  /** Applies a pick (a click or the overlap chooser); tracked so `idle()` waits for it. */
  choose(hit: PickHit | null, additive = false): Promise<void> {
    return pointer.choose(this, hit, additive);
  }

  /** Picks applied (tests: one tap = one pick, whichever input path delivered it). */
  choices = 0;

  applyChoice(hit: PickHit | null, additive: boolean): Promise<void> {
    return pointer.applyChoice(this, hit, additive);
  }

  private placing: Promise<void> = Promise.resolve();

  /** A click on the face that is drilled: one after the other, each needs the sketch of the last. */
  placeHole(hole: Id, path: string, hit: PickHit): Promise<void> {
    this.placing = this.placing
      .then(() => import('./hole-points'))
      .then((m) => m.placeHole(this, hole, path, hit))
      .catch((e: unknown) => this.toast(`The hole could not be placed: ${String(e)}`, 'error'));
    return this.placing;
  }

  refFor(hit: PickHit, as?: EntityRef['kind']): Promise<EntityRef | null> {
    return pointer.refFor(this, hit, as);
  }

  /**
   * Puts a reference into the inspector field being picked: a viewport pick, or a reference chip
   * (origin plane or axis, a plane / axis / point feature). Filling a single field, or the one
   * pick a profile takes, moves on to the tool's next empty field; list fields stay open until
   * Enter, Done or another field.
   */
  pickRef(ref: EntityRef): void {
    pointer.pickRef(this, ref);
  }

  /** Picking moves to the tool's next empty reference field after `from`, or ends. */
  advancePicking(f?: Feature, from?: string): void {
    pointer.advancePicking(this, f, from);
  }

  /** The feature whose output a model hit belongs to (latest named), before `before`. */
  ownerFeature(hit: PickHit, before: Id): Id | null {
    return pointer.ownerFeature(this, hit, before);
  }

  /** Adds a feature to the mirror / pattern source being picked (no duplicates, earlier only). */
  addSourceFeature(id: Id): void {
    pointer.addSourceFeature(this, id);
  }

  selectHit(hit: PickHit, additive: boolean, toggle = true): Promise<void> {
    return pointer.selectHit(this, hit, additive, toggle);
  }

  clearSelection(): void {
    pointer.clearSelection(this);
  }

  // ------------------------------------------------------------------ tools

  /** Command bar / shortcut / context action. */
  runTool(tool: ToolId): Promise<void> {
    return tools.runTool(this, tool);
  }

  /**
   * An M3 tool: creates its feature with defaults at once (inspector open), then collects its
   * references field by field (`FEATURE_PICKS`). Select first, act second: a selection that fits
   * the first field fills it; a feature selected in the tree becomes a mirror / pattern source.
   */
  startFeatureTool(tool: FeatureTool): Promise<void> {
    return tools.startFeatureTool(this, tool);
  }

  /** Bubble "Cut": the selected regions cut through everything (holes); more can be tapped. */
  cutSelection(): Promise<void> {
    return tools.cutSelection(this);
  }

  /** A context bubble action (tablet / phone, select first, act second). */
  bubbleAction(id: BubbleActionId): void {
    tools.bubbleAction(this, id);
  }

  // ------------------------------------------------------------------ sheet (phone) and inspector panel (desktop, tablet)

  setSheet(patch: { snap?: SheetSnap; tab?: SheetTabId }): void {
    view.setSheet(this, patch);
  }

  /** Shows a phone sheet section at least half open. */
  openSheet(tab: SheetTabId, auto = false): void {
    view.openSheet(this, tab, auto);
  }

  sheetOpenedForUser = false;

  /** Collapses a sheet the app opened by itself (Done in the inspector, Measure off). */
  restoreSheet(): void {
    view.restoreSheet(this);
    view.restoreInspector(this);
  }

  inspectorOpenedForUser = false;

  /**
   * Shows the inspector panel (desktop and tablet; the phone's sheet tabs open through `openSheet`).
   * `auto`: the app opened it for an edit, so `restoreSheet` closes it again when that is done.
   */
  revealInspector(auto = false): void {
    view.revealInspector(this, auto);
  }

  /** The user opened or closed the inspector panel: it is theirs now. */
  setInspectorOpen(open: boolean): void {
    view.setInspectorOpen(this, open);
  }

  // ------------------------------------------------------------------ section view

  /** The plane last sent to the viewport (a new view starts without one: nothing to send). */
  lastSection = 'null';

  /** Section settings → the viewport plane (caps on); a new axis or face starts mid-part. */
  setSection(patch: Partial<SectionUi>): void {
    view.setSection(this, patch);
  }

  /** ⌘K "Section view": the section panel (inspector on desktop/tablet, sheet tab on phones). */
  openSection(): void {
    view.openSection(this);
  }

  closeSection(): void {
    view.closeSection(this);
  }

  /** Exit section: the cut, the chip, the panel and the plane manipulator all go. */
  exitSection(): void {
    view.exitSection(this);
  }

  flipSection(): void {
    view.flipSection(this);
  }

  /** The slider range for the current section axis (the part's extent). */
  sectionRange(): { min: number; max: number } {
    return view.sectionRange(this);
  }

  sectionSettings(): SectionSettings {
    return view.sectionSettings(this);
  }

  bounds() {
    return view.bounds(this);
  }

  syncSection(): void {
    view.syncSection(this);
  }

  /** Section along a picked face's plane. */
  sectionFromFace(hit: PickHit): void {
    view.sectionFromFace(this, hit);
  }

  /** "Face of Extrude 1": the hit's kind and the feature its mesh name comes from. */
  selectionLabel(hit: PickHit): string | null {
    return view.selectionLabel(this, hit);
  }

  /** Adds a feature and opens its inspector, keeping its main pick field live. */
  addFeature(feature: Feature, pickPath?: string): void {
    view.addFeature(this, feature, pickPath);
  }

  addPrimitive(shape: 'box' | 'cylinder'): void {
    view.addPrimitive(this, shape);
  }

  addBoolean(): void {
    view.addBoolean(this);
  }

  /** Esc: closes the innermost transient state. Returns whether anything was cancelled. */
  cancel(): boolean {
    return view.cancel(this);
  }

  // ------------------------------------------------------------------ feature tree / inspector

  selectFeature(id: Id | null): void {
    tree.selectFeature(this, id);
  }

  // ------------------------------------------------------------------ tree: folders, visibility

  /** The features picked in the tree (several: Ctrl/Shift-click). The radial menu reads it. */
  readonly treeSelection = observable<readonly Id[]>([]);
  setTreeSelection(ids: readonly Id[]): void {
    tree.setTreeSelection(this, ids);
  }

  /** Folders the user has collapsed: UI state, remembered per document (never in the document). */
  readonly collapsedFolders = observable<readonly Id[]>([]);
  collapsedFor = '';
  private syncCollapsed(): void {
    tree.syncCollapsed(this);
  }
  setCollapsedFolders(ids: readonly Id[]): void {
    tree.setCollapsedFolders(this, ids);
  }

  /**
   * "Add to new folder": `ids` (a contiguous run, nested sketches included) become a folder named
   * "Folder N". One undo entry. Returns false (and says why) when the run cannot be a folder.
   */
  addFolder(ids: readonly Id[]): boolean {
    return tree.addFolder(this, ids);
  }

  /** The tree's multi-selection plus the sketches nested under each pick, in history order. */
  folderRunOf(ids: readonly Id[]): Id[] {
    return tree.folderRunOf(this, ids);
  }

  renameFolder(folderId: Id, name: string): void {
    tree.renameFolder(this, folderId, name);
  }

  removeFolder(folderId: Id): void {
    tree.removeFolder(this, folderId);
  }

  /** Drags a folder's run. A refusal comes back as a reason (nothing changes). */
  moveFolder(folderId: Id, toIndex: number): { ok: true } | { ok: false; reason: string } {
    return tree.moveFolder(this, folderId, toIndex);
  }

  /** A folder's "Suppress all" / "Unsuppress all": one undo entry, one regeneration. */
  suppressMany(featureIds: readonly Id[], suppressed: boolean): void {
    tree.suppressMany(this, featureIds, suppressed);
  }

  /** The eye, a folder's Show / Hide sketches, Show all / Hide all, Reset: one undo entry. */
  setSketchVisibility(featureIds: readonly Id[], visibility: SketchVisibility): void {
    tree.setSketchVisibility(this, featureIds, visibility);
  }

  editFeature(id: Id): void {
    tree.editFeature(this, id);
  }

  /** `chip`: the one-shot "This configuration only" choice for this edit (M3.7). */
  updateFeature(feature: Feature, mode: 'commit' | 'preview', chip = false): void {
    if (activeIdOf(this.part) !== null) this.config.updateFeature(feature, mode, chip);
    else tree.updateFeature(this, feature, mode);
    this.changePreview.onFeature(feature); // the swept volume, before the kernel answers
  }

  /** The feature edit that always writes the stored (Default) feature. */
  updateFeatureRaw(feature: Feature, mode: 'commit' | 'preview'): void {
    tree.updateFeature(this, feature, mode);
  }

  startPicking(featureId: Id, path: string): void {
    tree.startPicking(this, featureId, path);
  }

  evaluate = (expr: Expr, expected?: NamedDimension): EvalResult => {
    // Values as the active configuration sees them: previews match the model (M3.7).
    const scope = scopeOf(this.config.resolved().doc);
    if (expected) return expressionEngine.evaluate(expr, expected, scope);
    const r = expressionEngine.evaluateAny(expr, scope);
    return r.ok ? { ok: true, value: r.value, dimension: r.dimension, dependsOn: r.dependsOn } : r;
  };

  setMaterial(material: Material | null): void {
    tree.setMaterial(this, material);
  }

  renameDocument(name: string): void {
    tree.renameDocument(this, name);
  }

  massPending(): boolean {
    return tree.massPending(this);
  }

  massSummary(): MassSummaryView | undefined {
    return tree.massSummary(this);
  }

  // ------------------------------------------------------------------ sketch mode

  private loadSketch(): Promise<typeof import('./sketch-session')> {
    this.sketchModule ??= import('./sketch-session');
    return this.sketchModule;
  }

  /** Sketch tool: plane chooser prompt (or straight in with a selected planar face). */
  sketchTool(): void {
    void this.track(this.runTool('sketch')); // tracked: `idle()` waits for it (bubble, rail, ⌘K)
    void this.loadSketch(); // warm the chunk while the user picks a plane
  }

  async startSketch(on: EntityRef): Promise<void> {
    const part = this.part;
    if (!part) return;
    const f = newSketch(part, on);
    if (!this.apply({ kind: 'addFeature', partId: part.id, feature: f })) return;
    this.commit();
    await this.enterSketch(f.id, true);
  }

  async enterSketch(featureId: Id, isNew: boolean): Promise<void> {
    const mod = await this.loadSketch();
    // Opening another sketch finishes the open one (a new one that stayed empty goes).
    if (this.sketch && this.sketch.featureId !== featureId) this.sketch.exit(true);
    else this.sketch?.dispose();
    this.patchUi({
      prompt: null,
      picking: null,
      selection: [],
      featureId: null,
      hover: null,
      chooser: null,
    });
    this.sketch = new mod.SketchSession(this, featureId, isNew);
    this.sketch.enter();
  }

  /** Frame of a sketch: origin planes locally, otherwise from the latest regen. */
  sketchFrame(f: SketchFeature): PlaneFrame | null {
    if (isOriginPlane(f.on.name)) return toPlaneFrame(ORIGIN_FRAMES[f.on.name]);
    const s = this.regen.get()?.result.sketches.find((x) => x.featureId === f.id);
    return s ? s.frame : null;
  }

  sketchClosed(): void {
    this.sketch = null;
    this.refreshSketchVisibility();
    this.pushHighlights();
  }

  // ------------------------------------------------------------------ keyboard

  /**
   * Shortcuts bind the physical key (`KeyboardEvent.code`) through the keymap (PLAN 9.4, ADR-049):
   * `matchCommand` with the contexts `['model','global']` or `['sketch','global']`, the user's
   * overrides from `wren.keymap`. The sketch toolbar matches its own tool keys with the same
   * keymap (`sketchShortcut`); here are the global, model and view commands.
   */
  private onKey(e: KeyboardEvent): void {
    keys.onKey(this, e);
  }

  /** The sketch toolbar's tool keys from the keymap: a tool id, `construction`, or null. */
  sketchShortcut = (e: KeyboardEvent): string | null => {
    const id = eventBindingId(e);
    const cmd = id ? commandFor(this.input.get(), id, 'sketch') : undefined;
    if (!cmd?.id.startsWith('sketch:')) return null;
    return cmd.id.slice('sketch:'.length);
  };

  // ------------------------------------------------------------------ input settings

  /** Navigation preset and keymap (persisted per device: `wren.navigation`, `wren.keymap`). */
  readonly input: Observable<InputSettings> = observable(loadInput());

  setNavigationSettings(navigation: InputSettings['navigation']): void {
    keys.setNavigationSettings(this, navigation);
  }

  /** Orthographic or perspective 3D view (ADR-098); persists with the other navigation settings. */
  setProjection(projection: InputSettings['navigation']['projection']): void {
    keys.setNavigationSettings(this, { ...this.input.get().navigation, projection });
  }

  setKeymapOverrides(overrides: KeymapOverrides): void {
    keys.setKeymapOverrides(this, overrides);
  }

  // ------------------------------------------------------------------ 3D mouse (M4.5, ADR-096)

  /**
   * Per-device 3D mouse settings and button mapping (`wren.motion`, `wren.motionButtons`). Null
   * until the 3D mouse code loads (it is a lazy chunk: the initial route stays within budget).
   */
  readonly motionPrefs: Observable<MotionPrefs | null> = observable<MotionPrefs | null>(null);
  /** The device layer, once the viewport side hands it in (`setMotionInput`). */
  readonly motionInput: Observable<MotionInputLike | null> = observable<MotionInputLike | null>(
    null,
  );
  motionUnwatch: (() => void) | null = null;
  /** Disposes the WebHID device layer started by `motion-device.ts` (lazy). */
  deviceDispose: (() => void) | null = null;

  /**
   * Plug the device layer in (the integration point for the viewport's MotionInput). Loads the
   * 3D mouse chunk, pushes the stored settings to the device and starts listening to its buttons.
   */
  setMotionInput(input: MotionInputLike | null): void {
    void import('./motion').then((m) => m.setMotionInput(this, input));
  }

  openSettings(tab: SettingsTab = 'navigation'): void {
    keys.openSettings(this, tab);
  }

  closeSettings(): void {
    keys.closeSettings(this);
  }

  /** Last pointer position over the page (client px): where a held key opens the radial menu. */
  lastPointer: { x: number; y: number } | null = null;

  canvasCentre(): { x: number; y: number } {
    return keys.canvasCentre(this);
  }

  // ------------------------------------------------------------------ repeat, radial, Tab cycling

  /** Space, a quick right click under `rightOrbitRepeat`, the radial's Repeat slot. */
  repeatLast(): void {
    keys.repeatLast(this);
  }

  /** The label of what Repeat would run now, for the radial menu's fixed slot. */
  lastCommandLabel(): string | null {
    return keys.lastCommandLabel(this);
  }

  /** A radial item was chosen (see `radial.ts` for the ids). */
  radialAction(id: string): void {
    keys.radialAction(this, id);
  }

  /**
   * Opens the radial menu at a gesture. In model mode the geometry under the cursor is selected
   * first (right-click on an unselected face selects it), so the menu's contents match what the
   * user pointed at; on empty space the current selection (or the general set) decides.
   */
  openRadial(
    g: { x: number; y: number; pointerType: 'mouse' | 'pen' | 'touch'; pointerId?: number },
    hit: PickHit | null,
    held: boolean,
  ): Promise<void> {
    return keys.openRadial(this, g, hit, held);
  }

  /** The candidates under the pointer at its last move, in the chooser's stable order. */
  lastPick: Array<{
    id: string;
    kind: 'face' | 'edge' | 'vertex' | 'body';
    depth?: number;
    hit: PickHit;
  }> = [];
  /** Tab's current preselection (a hit of `lastPick`), valid while the pointer stays put. */
  tabHit: PickHit | null = null;

  forgetPick(): void {
    keys.forgetPick(this);
  }

  rememberPick(hits: readonly PickHit[]): void {
    keys.rememberPick(this, hits);
  }

  /** Tab / Shift+Tab with a still pointer over overlapping geometry; false when it does not apply. */
  tabCycle(e: KeyboardEvent): boolean {
    return keys.tabCycle(this, e);
  }

  // ------------------------------------------------------------------ library & files

  /** The open project's extra files (open/new/import replace them). */
  setProjectFiles(bundle: { extra?: ProjectFiles }, inLibrary: boolean): void {
    fileOps.setProjectFiles(this, bundle, inLibrary);
  }

  /** Attachment bytes of the document's import features (ImportFeature.source.path). */
  attachmentsFor(doc: WrenDoc, partId?: Id): Attachment[] {
    return fileOps.attachmentsFor(this, doc, partId);
  }

  saveToLibrary(doc: WrenDoc): Promise<void> {
    return librarySave.saveToLibrary(this, doc);
  }

  /** Files of documents that were replaced while a save of them may still be pending. */
  retired = new Map<string, librarySave.RetiredProject>();

  /** Saves pending changes now (page hidden, switching documents, tests), with a thumbnail. */
  flushSave(): Promise<void> {
    return fileOps.flushSave(this);
  }

  thumbWanted = false;
  thumbDocs = new Set<string>();

  thumbnail(): Promise<Uint8Array | undefined> {
    return fileOps.thumbnail(this);
  }

  refreshLibrary(query = ''): Promise<void> {
    return fileOps.refreshLibrary(this, query);
  }

  toggleLibrary(open = !this.ui.get().library): void {
    fileOps.toggleLibrary(this, open);
  }

  /** Replaces the open document (history cleared). */
  loadDocument(
    bundle: { doc: WrenDoc; extra?: ProjectFiles; cache?: ProjectFiles; revision?: string },
    inLibrary: boolean,
  ): boolean {
    return fileOps.loadDocument(this, bundle, inLibrary);
  }

  /** Starts the bracket tutorial on a fresh part (App owns the tutorial state). */
  requestTour(): void {
    fileOps.requestTour(this);
  }

  // ------------------------------------------------------------------ parts (phone sheet)

  hiddenParts = new Set<Id>();

  partVisible(id: Id): boolean {
    return fileOps.partVisible(this, id);
  }

  setPartVisible(id: Id, visible: boolean): void {
    fileOps.setPartVisible(this, id, visible);
  }

  /** Frames a part (Parts tab tap). */
  focusPart(id: Id): void {
    fileOps.focusPart(this, id);
  }

  newDocument(): Promise<void> {
    return fileOps.newDocument(this);
  }

  /** Opens the drawing route (M4) and what it draws; `null` starts a new one of what is open. */
  openDrawing(id: Id | null = null): void {
    const show = () => this.patchUi({ drawing: { id }, radial: null, bubble: null });
    const subject = this.doc.drawings.find((d) => d.id === id)?.subject;
    const { parts, assemblies } = this.doc;
    // A part or an assembly that is gone still opens its drawing, which says so.
    if (subject?.kind === 'part') {
      if (!parts.some((p) => p.id === subject.partId) || this.openPart(subject.partId)) show();
    } else if (subject && assemblies?.some((a) => a.id === subject.assemblyId)) {
      void this.openAssembly(subject.assemblyId).then((ok) => ok && show());
    } else if (id === null && this.assembly?.assembly?.instances.length === 0) {
      this.toast('Insert a component first: this assembly is still empty', 'info');
    } else show();
  }

  closeDrawing(): void {
    this.patchUi({ drawing: null });
  }

  /** Opens an editable copy of the demo bracket (saved to the library right away). */
  openDemo(): Promise<void> {
    return fileOps.openDemo(this);
  }

  openFromLibrary(id: string): Promise<void> {
    return fileOps.openFromLibrary(this, id);
  }

  renameInLibrary(id: string, name: string): Promise<void> {
    return fileOps.renameInLibrary(this, id, name);
  }

  deleteFromLibrary(id: string): Promise<void> {
    return fileOps.deleteFromLibrary(this, id);
  }

  /**
   * Open… : a `.wrencad` project replaces the document; a CAD/mesh file is imported. `into`:
   * `current` adds the import to the open part (the inspector's Open…, ⌘O, drag and drop), `new`
   * starts a new document for it (library and welcome, where no part is being worked on).
   */
  openFromDisk(into: 'current' | 'new' = 'current'): Promise<void> {
    return fileOps.openFromDisk(this, into);
  }

  openBytes(name: string, bytes: Uint8Array, into: 'current' | 'new' = 'current'): Promise<void> {
    return fileOps.openBytes(this, name, bytes, into);
  }

  /**
   * Opens a project from a file without ever overwriting a different library entry: the same
   * library id with different content (the entry was edited after this file was saved, or the
   * file comes from elsewhere) opens as a new entry — new id, " (copy)" when the name is taken —
   * and says so; only the identical project reuses its entry.
   */
  openProject(bundle: ProjectBundle): Promise<void> {
    return fileOps.openProject(this, bundle);
  }

  /** Imports CAD/mesh files as ImportFeatures (attachments `imports/<featureId>.<ext>`). */
  importFiles(files: readonly OpenedFile[], into: 'current' | 'new'): Promise<void> {
    return fileOps.importFiles(this, files, into);
  }

  /** Drops orphaned attachments that no undo or redo can restore any more. */
  pruneAttachments(): void {
    fileOps.pruneAttachments(this);
  }

  exportWren(): Promise<void> {
    return fileOps.exportWren(this);
  }

  export(request: ExportRequest): Promise<void> {
    return fileOps.exportDoc(this, request);
  }

  // ------------------------------------------------------------------ needs attention

  /**
   * One-click re-pick of an unresolved reference: picking starts on that entry (the model rolls
   * back to the feature's input) and, when the engine found several candidates, the "Which one?"
   * chooser lists them at the reference's old location.
   */
  repick(featureId: Id, path?: string): void {
    attention.repick(this, featureId, path);
  }

  /** UI actions still in flight (they await the engine before editing the document). */
  actions = new Set<Promise<unknown>>();

  /** Registers an in-flight UI action so `idle()` waits for it. */
  track<T>(p: Promise<T>): Promise<T> {
    return attention.track(this, p);
  }

  /** A candidate from the "Which one?" list for an ambiguous reference. */
  chooseCandidate(name: string | null): Promise<void> {
    return attention.chooseCandidate(this, name);
  }

  applyCandidate(name: string | null): Promise<void> {
    return attention.applyCandidate(this, name);
  }

  /** Rough centre (mm) of a named face/edge in the current regen, for labels. */
  locate(name: string, kind: EntityRef['kind']): [number, number, number] | null {
    return attention.locate(this, name, kind);
  }

  /** Preselect a candidate while hovering it in the chooser. */
  previewCandidate(name: string | null): void {
    attention.previewCandidate(this, name);
  }

  // ------------------------------------------------------------------ connections, sync, versions (M2.5)

  /** Library writes, one at a time (autosave and sync's compare-and-swap never interleave). */
  libLocked<T>(fn: () => Promise<T>): Promise<T> {
    return sync.libLocked(this, fn);
  }

  /** A sketch session, a push/pull drag or a pointer press on the model is in progress. */
  midEdit(): boolean {
    return sync.midEdit(this);
  }

  /** The sync chunk, loaded on first use (Connections, Versions, a linked project, OAuth). */
  syncController(): Promise<SyncController> {
    return sync.syncController(this);
  }

  /** A document was opened or replaced: its sync engine and history follow it. */
  projectOpened(): void {
    sync.projectOpened(this);
  }

  /** Opens (or with `null` closes) the project panel: versions, connections. */
  openProjectPanel(tab: 'versions' | 'connections' | null): void {
    sync.openProjectPanel(this, tab);
  }

  /** Sync merged another device's edits into the library entry: show them as one undo step. */
  adoptRemote(stored: RemoteResult, since: WrenDoc): void {
    sync.adoptRemote(this, stored, since);
  }

  /** Restore, branch switch, merge: the project's files as one undoable edit (then saved). */
  applyProject(extra: ProjectFiles, label: string, ops: JsonPatchOp[]): boolean {
    return sync.applyProject(this, extra, label, ops);
  }

  syncHost(): SyncHost {
    return sync.syncHost(this);
  }

  // ------------------------------------------------------------------ misc

  patchUi(patch: Partial<UiState>): void {
    this.ui.set((u) => ({ ...u, ...patch }));
  }

  toast(text: string, tone: 'info' | 'error' = 'info', action?: Toast['action']): void {
    clearTimeout(this.toastTimer);
    this.patchUi({ toast: { id: ++this.toastSeq, text, tone, ...(action ? { action } : {}) } });
    // A toast with an action stays long enough to reach it.
    this.toastTimer = setTimeout(
      () => this.patchUi({ toast: null }),
      tone === 'error' || action ? 6000 : 3500,
    );
  }

  /** Closes the toast now (its action ran). */
  dismissToast(): void {
    clearTimeout(this.toastTimer);
    this.patchUi({ toast: null });
  }

  /** Context tools for the current selection (select first, act second). */
  selectionTools(): Array<ModelTool | FeatureTool> {
    const kinds = this.ui.get().selection.map((s) => s.hit.kind);
    return [...new Set([...contextTools(kinds), ...contextFeatureTools(kinds)])];
  }

  /**
   * Reference geometry the field being picked can take but the view has no shape for: the origin
   * planes and axes, and plane / axis / point features before the feature being edited (PLAN
   * 9.2). Shown as chips beside the prompt; tapping one is the pick.
   */
  referenceChoices(): { label: string; ref: EntityRef }[] {
    const accepts = this.pickAccepts();
    const p = this.ui.get().picking;
    const part = this.part;
    if (!accepts?.refs || !p || !part) return [];
    const end = part.features.findIndex((f) => f.id === p.featureId);
    const earlier = part.features.slice(0, end < 0 ? undefined : end).filter((f) => !f.suppressed);
    const out: { label: string; ref: EntityRef }[] = [];
    if (accepts.refs.includes('plane')) {
      out.push(
        { label: 'Top (XY)', ref: { name: 'origin:XY', kind: 'face' } },
        { label: 'Front (XZ)', ref: { name: 'origin:XZ', kind: 'face' } },
        { label: 'Right (YZ)', ref: { name: 'origin:YZ', kind: 'face' } },
      );
      for (const f of earlier)
        if (f.type === 'plane')
          out.push({ label: f.name, ref: { name: `F${f.id}:plane`, kind: 'face' } });
    }
    if (accepts.refs.includes('axis')) {
      out.push(
        { label: 'X axis', ref: { name: 'origin:X', kind: 'edge' } },
        { label: 'Y axis', ref: { name: 'origin:Y', kind: 'edge' } },
        { label: 'Z axis', ref: { name: 'origin:Z', kind: 'edge' } },
      );
      for (const f of earlier)
        if (f.type === 'axis')
          out.push({ label: f.name, ref: { name: `F${f.id}:axis`, kind: 'edge' } });
    }
    if (accepts.refs.includes('point')) {
      for (const f of earlier)
        if (f.type === 'point')
          out.push({ label: f.name, ref: { name: `F${f.id}:point`, kind: 'vertex' } });
    }
    return out;
  }

  /** Test hooks: document, regen summary, idle. */
  testHooks() {
    return hooks.testHooks(this);
  }
}
