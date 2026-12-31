/**
 * Sketch mode (PLAN §2.1, §9.2): one editing session of a SketchFeature. Drawing tools with live
 * inference, the Dimension tool, selection and constraints, point/curve dragging through the
 * sketch worker (one undo step per drag), DOF colouring and conflict fixes. Every edit is solved
 * in the sketch worker first and lands in the document as one `updateFeature`.
 *
 * Loaded lazily (with the sketch worker) the first time the user sketches.
 */

import type {
  GeometricConstraint,
  GeometricConstraintDraft,
  HighlightItem,
  Id,
  Part,
  PickHit,
  RegenResult,
  SketchConstraint,
  SketchEntity,
  SketchFeature,
  SketchSolveResult,
  StrokeSample,
  SuggestedFix,
  Vec2,
} from '@wren-cad/contracts';
import { isDimension } from '@wren-cad/contracts';
import { evaluateFeatureValues, sketchSolveValues } from '@wren-cad/document';
import {
  createSketchSolverClient,
  dragDimensionLabel,
  entityPoints,
  newId,
  type SketchSolverClient,
} from '@wren-cad/sketch';
import { recognizeStroke, strokeFragment } from '@wren-cad/sketch/recognize';
import {
  constraintLabels,
  relationNeeds,
  type SketchRelation,
  type SketchToolId,
} from '@wren-cad/ui';
import { toWorld } from '../model/frames';
import { partWithFeature } from '../model/parts';
import { toleranceFor } from '../selection/pick';
import { ToggleGuard } from '../selection/toggle-guard';
import { fitRelation, readyRelations } from '../sketch/constrain';
import {
  carryLabels,
  dimensionAt,
  dimensionFor,
  drivingFromMeasured,
  exactExpr,
  initialExpr,
  makeDimension,
  measure,
  needsPositive,
  otherWay,
  removeEntities,
} from '../sketch/dimension';
import {
  cancel as cancelDraw,
  type DrawState,
  type DrawToolId,
  click as drawClick,
  finishShape as drawFinish,
  finishTool as drawFinishTool,
  move as drawMove,
  dropStale,
  isSplineTool,
  preview,
  type SketchData,
  type SketchEdit,
  startDraw,
  withPending,
} from '../sketch/draw';
import { glyphNear } from '../sketch/glyph-hit';
import { adoptModelEdges, freeModelEdges, isModelEdge, withAdopted } from '../sketch/model-edges';
import { sketchCurves } from '../sketch/overlay';
import {
  axisSpan,
  type Box2,
  boxOf,
  isSketchReference,
  pickedEntity,
  rankSketchHits,
  referenceOverlay,
  SKETCH_ORIGIN,
  spanCovers,
} from '../sketch/references';
import { additiveSelect, nextSelection } from '../sketch/select';
import { displayFeature, type ShownSketch } from '../sketch/shown';
import { drawStep, type SizeKey, type TypedSizes } from '../sketch/sizes';
import { MIN_CONFIDENCE, strokeEdit } from '../sketch/stroke';
import { DragSteps } from './drag-steps';
import { observable } from './observable';
import { replayedPointerDowns } from './pointers';
import { isEditTool, SketchEditTools, startEdit } from './sketch-edit';
import { FaceEdges } from './sketch-face-edges';
import { announceLinks, DragCarriers } from './sketch-links';
import type { SketchUi } from './state';
import type { Workbench } from './workbench';

let solverClient: SketchSolverClient | null = null;
function solver(): SketchSolverClient {
  solverClient ??= createSketchSolverClient();
  return solverClient;
}

const DRAW_TOOLS = new Set<string>([
  'line',
  'rectangle',
  'circle',
  'arc',
  'slot',
  'polygon',
  'point',
  'ellipse',
  'ellipticArc',
  'splineControl',
  'splineThrough',
]);

/** Two taps this close in time and place end a spline (the double-tap / double-click). */
const DOUBLE_TAP_MS = 450;
const DOUBLE_TAP_PX = 14;

/** A Pencil press held still this long on sketch geometry grabs it (a solver drag). */
const GRAB_HOLD_MS = 300;

/** A pen press that moves less than this (CSS px) is a tap (a click for the tool), not a stroke. */
const STROKE_SLOP_PX = 6;
/** A finger drag longer than this starts a shape at the press (touch drag-to-draw). */
const TOUCH_DRAG_PX = 10;

interface Stroke {
  pointerId: number;
  start: { x: number; y: number };
  samples: StrokeSample[];
  /** Recognition tolerance (mm): about twice the pen pick radius at the current zoom. */
  tolerance: number;
  moved: boolean;
  /** Pen down on grabbable geometry: held still for `GRAB_HOLD_MS` it grabs it instead. */
  grab?: { entity: Id; timer: ReturnType<typeof setTimeout> };
}

interface DragState {
  session: Promise<number>;
  entity: Id;
  key: string;
  /** The solver steps, one at a time, latest position wins (flushed on release). */
  steps: DragSteps<Vec2>;
  moved: boolean;
  start: { x: number; y: number };
  carriers: DragCarriers;
}

export class SketchSession {
  /** Bumped when the camera moves, so HTML overlays (glyphs, labels) re-project. */
  readonly camera = observable(0);
  private raf = 0;
  private lastCam = '';
  private overlayQueued = false;
  /** The sketch geometry the viewport overlay was last built from (picking is served from it). */
  private pushedFor: SketchFeature['entities'] | null = null;
  private drag: DragState | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private solvedFor: SketchFeature | null = null;
  private disposed = false;
  private readonly cleanup: Array<() => void> = [];

  /** The Edit-menu tools (offset, convert, trim/extend, corner, mirror, unlink / re-pick). */
  readonly edits: SketchEditTools;

  constructor(
    private readonly wb: Workbench,
    readonly featureId: Id,
    private readonly isNew: boolean,
  ) {
    this.face = new FaceEdges(wb, () => {
      if (!this.disposed) this.scheduleOverlay();
    });
    this.edits = new SketchEditTools({
      wb,
      feature: () => this.feature(),
      sketchUi: () => this.ui(),
      setEdit: (edit) => {
        this.patch({ edit, tool: edit ? edit.tool : null, draw: null });
        this.pushHighlights();
      },
      commitEdit: (edit, label) => this.commitEdit(edit, label),
      selected: () => this.ui()?.selected ?? [],
    });
  }

  // ------------------------------------------------------------------ lifecycle

  /** The sketch's own part: edits still being solved land there, whichever part is open by then. */
  private part(): Part | undefined {
    return partWithFeature(this.wb.doc, this.featureId);
  }

  feature(): SketchFeature | null {
    const f = this.part()?.features.find((x) => x.id === this.featureId);
    return f?.type === 'sketch' ? f : null;
  }

  /** The outline of the face the sketch lies on. */
  private readonly face: FaceEdges;

  /**
   * The sketch and what it can reach: the edges of its face that are not in it yet. For picking,
   * measuring and fitting constraints; what is stored is `feature()`.
   */
  reach(): SketchFeature | null {
    const f = this.feature();
    const model = f ? freeModelEdges(this.face.entities, f.entities) : [];
    return f && model.length ? { ...f, entities: [...f.entities, ...model] } : f;
  }

  private ui(): SketchUi | null {
    return this.wb.ui.get().sketch;
  }

  patch(p: Partial<SketchUi>): void {
    // Edits still solving when the sketch closed land in the document, not in the next sketch's UI.
    if (this.disposed) return;
    this.wb.ui.set((u) => (u.sketch ? { ...u, sketch: { ...u.sketch, ...p } } : u));
  }

  enter(): void {
    const f = this.feature();
    if (!f) return;
    const frame = this.wb.sketchFrame(f);
    // A new sketch starts with the line tool, except for a Pencil user: no tool, so the Pencil
    // draws freehand shapes that are recognised (pick a tool to draw with it instead).
    const startTool = this.isNew && !this.wb.penRecentlyUsed() ? ('line' as const) : null;
    const sketch: SketchUi = {
      featureId: f.id,
      frame,
      tool: startTool,
      variants: {},
      construction: false,
      draw: startTool ? startDraw(startTool) : null,
      dimPicks: [],
      dimPreview: null,
      constraining: null,
      cut: null,
      cursor: null,
      selected: [],
      selectedConstraint: null,
      hoverEntity: null,
      solve: null,
      shown: null,
      editDimension: null,
      highlightConstraints: null,
      highlightEntities: null,
      dimDrag: null,
      conflictsDismissed: false,
      showRedundant: false,
      isNew: this.isNew,
      stroke: null,
      lastStroke: null,
      edit: null,
    };
    this.wb.patchUi({ sketch });
    this.tickCamera();
    if (frame) this.wb.viewport?.lookAtPlane(frame, true);
    if (frame) void this.face.sync(f, frame);
    this.wb.refreshSketchVisibility();
    this.scheduleOverlay();
    // Solve for the values in force; a configuration that moves the geometry is drawn, not stored.
    this.valuesKey = this.currentValuesKey();
    void this.redraw();
  }

  /**
   * Leaves sketch mode at once. Edits still being solved (the last click, a typed value, a drag's
   * release) land in the document as soon as their solve is done. `finish`: then remove a new
   * sketch that stayed empty.
   */
  exit(finish = true): void {
    this.endDrag(() => {});
    if (this.pending === 0) this.discardIfEmpty(finish);
    else {
      const landing = this.whenIdle()
        .then(() => this.discardIfEmpty(finish))
        .finally(() => {
          if (this.wb.sketchLanding === landing) this.wb.sketchLanding = null;
        });
      this.wb.sketchLanding = landing;
      void this.wb.track(landing);
    }
    this.wb.commit();
    this.wb.viewport?.setSketch(this.featureId, null);
    this.wb.patchUi({ sketch: null, hover: null });
    this.dispose();
    this.wb.sketchClosed();
  }

  /** Resolves when every edit made so far has been solved and is in the document. */
  async whenIdle(): Promise<void> {
    while (this.pending > 0) await this.queue;
  }

  private discardIfEmpty(finish: boolean): void {
    const f = this.feature();
    const part = this.part();
    if (!finish || !f || !part || !this.isNew || f.entities.length > 0) return;
    this.wb.apply(
      { kind: 'removeFeature', partId: part.id, featureId: f.id },
      'Discard empty sketch',
    );
    this.wb.commit();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    for (const fn of this.cleanup) fn();
  }

  /**
   * Re-projects the HTML overlays when the camera moves. Every frame while the camera is moving
   * (or a pointer is down / the wheel turned), otherwise a cheap check every 200 ms: a perpetual
   * requestAnimationFrame loop keeps the compositor producing frames for nothing, which on
   * software GL starves the page.
   */
  private tickCamera(): void {
    let hot = 0; // frames left at full rate
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = (): boolean => {
      const v = this.wb.viewport as unknown as { getCameraState?: () => unknown } | null;
      const key = v?.getCameraState ? JSON.stringify(v.getCameraState()) : '';
      if (key === this.lastCam) return false;
      this.lastCam = key;
      this.camera.set((n) => n + 1);
      this.trackReferences();
      return true;
    };
    const frame = () => {
      this.raf = 0;
      if (this.disposed) return;
      if (check()) hot = 30;
      if (--hot > 0) this.raf = requestAnimationFrame(frame);
      else timer = setTimeout(slow, 200);
    };
    const slow = () => {
      timer = undefined;
      if (this.disposed) return;
      if (check()) wake();
      else timer = setTimeout(slow, 200);
    };
    const wake = () => {
      hot = 30;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (!this.raf && !this.disposed) this.raf = requestAnimationFrame(frame);
    };
    this.wakeCamera = wake;
    const host = this.wb.canvas?.parentElement;
    for (const type of ['pointerdown', 'pointermove', 'wheel'] as const) {
      const on = (e: Event) => {
        if (type !== 'pointermove' || (e as PointerEvent).buttons !== 0) wake();
      };
      host?.addEventListener(type, on, { passive: true });
      this.cleanup.push(() => host?.removeEventListener(type, on));
    }
    // View keys (1–7, 0) animate the camera too.
    window.addEventListener('keydown', wake);
    this.cleanup.push(() => {
      window.removeEventListener('keydown', wake);
      if (timer !== undefined) clearTimeout(timer);
    });
    wake();
  }

  /** Full-rate overlay tracking for a moment (camera animations: enter sketch, frame changes). */
  private wakeCamera: () => void = () => {};

  /** Sketch-space box the axes were last drawn across. */
  private refSpan: Box2 | null = null;

  /** The visible part of the sketch plane (sketch mm), or null when the plane is edge-on. */
  private viewBox(): Box2 | null {
    const v = this.wb.viewport;
    const frame = this.ui()?.frame;
    const c = this.wb.canvas;
    if (!v || !frame || !c) return null;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (!(w > 0 && h > 0)) return null;
    return boxOf(
      [
        [0, 0],
        [w, 0],
        [0, h],
        [w, h],
      ].map(([x, y]) => v.screenToPlane(x as number, y as number, frame)),
    );
  }

  private sketchExtent(entities: readonly SketchEntity[]): number {
    let r = 0;
    for (const e of entities) {
      if (e.kind === 'point') r = Math.max(r, Math.abs(e.x), Math.abs(e.y));
      else if (e.kind === 'circle') r = Math.max(r, e.radius);
    }
    return r;
  }

  /** The camera moved: redraw the axes once the view leaves (or shrinks well inside) their span. */
  private trackReferences(): void {
    if (!this.refSpan || spanCovers(this.refSpan, this.viewBox())) return;
    this.scheduleOverlay();
  }

  onDocChange(): void {
    const f = this.feature();
    if (!f) return;
    // Undo can remove the point a line chain or a first corner sits on.
    const u = this.ui();
    if (u?.draw) {
      const draw = dropStale(u.draw, this.drawData());
      if (draw !== u.draw) this.patch({ draw });
    }
    this.scheduleOverlay();
    // The values in force changed (a parameter, an override, a configuration switch, undo/redo of
    // those): redraw from the solve, display only. A refit in flight does it itself.
    if (!this.drag) {
      const key = this.currentValuesKey();
      if (key !== this.valuesKey) {
        this.valuesKey = key;
        if (!this.refitPending) void this.redraw();
      }
    }
    // Undo/redo (or an edit from the inspector) changed the sketch: re-solve for DOF colours.
    if (
      this.solvedFor &&
      (this.solvedFor.entities !== f.entities || this.solvedFor.constraints !== f.constraints)
    )
      // Not while dragging (the drag solves itself); otherwise the display state is recomputed too,
      // so an undo/redo of a move, add or delete in a configuration draws what it should.
      void (this.drag ? this.resolve() : this.redraw());
  }

  onRegen(result: RegenResult): void {
    const s = result.sketches.find((x) => x.featureId === this.featureId);
    const u = this.ui();
    if (s && u && !u.frame) {
      this.patch({ frame: s.frame });
      this.wb.viewport?.lookAtPlane(s.frame, true);
      this.wakeCamera();
    }
    const f = this.feature();
    if (s && f) void this.face.sync(f, s.frame);
    this.scheduleOverlay();
  }

  // ------------------------------------------------------------------ solving

  /** Drawing clicks whose edit is queued behind a solve (not yet in the document). */
  private unsettled: SketchData[] = [];

  /** What drawing infers against: the document sketch plus clicks still being solved. */
  private drawData(): SketchData {
    return withPending(this.data(), this.unsettled);
  }

  /** The sketch as drawn (a configuration may resize it): snaps and inference must land on it. */
  private data(): SketchData {
    const stored = this.feature();
    const f = stored ? displayFeature(stored, this.ui()?.shown) : stored;
    return f
      ? {
          entities: [...f.entities, ...freeModelEdges(this.face.entities, f.entities)],
          constraints: f.constraints,
        }
      : { entities: [], constraints: [] };
  }

  private async solveData(next: SketchData, base = false): Promise<SketchSolveResult> {
    const f = this.feature();
    // Solve with the active configuration's parameter values, as the model regenerates (M3.7);
    // `base`: with Default's own values (what the stored geometry is solved for).
    const doc = base ? this.wb.doc : this.wb.config.resolved().doc;
    const cand: SketchFeature = {
      ...(f as SketchFeature),
      entities: [...next.entities],
      constraints: [...next.constraints],
    };
    const { values } = sketchSolveValues(cand, evaluateFeatureValues(cand, doc));
    return solver().api.solve({ entities: cand.entities, constraints: cand.constraints, values });
  }

  /** Re-solves the current sketch for DOF/conflict display (no document change). */
  private resolve(): Promise<void> {
    return this.serial('resolve', async () => {
      const f = this.feature();
      if (!f || this.disposed) return;
      const res = await this.solveData(f).catch(() => null);
      if (!res) return;
      this.solvedFor = f;
      this.patch({ solve: res, conflictsDismissed: false });
      this.scheduleOverlay();
    });
  }

  /** Set by `Workbench.applyRefit` until `refit` runs, so the doc change it makes does not also redraw. */
  refitPending = false;

  /**
   * A Default-scoped parameter changed while the sketch is open: re-solve with Default's values and
   * write the moved geometry (and the labels that follow it) into the document, so the sketch
   * redraws at once. It adds no undo step of its own: the caller joins it to the parameter edit
   * (`Workbench.applyRefit`). A drag in flight is left alone; its next step solves with the new
   * values anyway. A configuration-scoped edit never comes here (it redraws, display only).
   */
  refit(): Promise<void> {
    return this.serial('refit', async () => {
      this.refitPending = false;
      const f = this.feature();
      const part = this.part();
      if (!f || !part || this.disposed || this.drag) return;
      const res = await this.solveData(f, true);
      if (res.status === 'solved' && JSON.stringify(res.entities) !== JSON.stringify(f.entities)) {
        const constraints = carryLabels(f, { entities: res.entities, constraints: f.constraints });
        const feature: SketchFeature = {
          ...f,
          entities: [...res.entities],
          constraints: [...constraints],
        };
        this.wb.apply({ kind: 'updateFeature', partId: part.id, featureId: f.id, feature });
      }
      this.valuesKey = this.currentValuesKey();
      await this.redrawNow();
    });
  }

  /** The values the active configuration puts on this sketch's dimensions, as a comparable key. */
  private valuesKey = '';
  private currentValuesKey(): string {
    const f = this.feature();
    return f ? JSON.stringify(this.values(f)) : '';
  }

  /**
   * Solves with the values in force (the active configuration's) and keeps the result as display
   * state when it differs from the stored geometry: no document write, no undo entry.
   */
  private async redrawNow(): Promise<void> {
    const f = this.feature();
    if (!f || this.disposed) return;
    const res = await this.solveData(f);
    const shown: ShownSketch | null =
      res.status === 'solved' && JSON.stringify(res.entities) !== JSON.stringify(f.entities)
        ? {
            for: f.entities,
            entities: res.entities,
            constraints: carryLabels(f, { entities: res.entities, constraints: f.constraints }),
          }
        : null;
    this.solvedFor = this.feature();
    this.patch({ solve: res, shown, conflictsDismissed: false });
    this.scheduleOverlay();
  }

  /** A parameter or configuration change moved the dimension values: redraw (display only). */
  private redraw(): Promise<void> {
    // Display only: a solver failure leaves the last drawing (never an unhandled rejection).
    return this.serial('redraw', () => this.redrawNow()).catch(() => undefined);
  }

  private serial<T>(label: string, fn: () => Promise<T>): Promise<T> {
    this.pending++;
    const run = () => {
      this.running = { label, since: performance.now() };
      return fn();
    };
    const next = this.queue.then(run, run).finally(() => {
      this.pending--;
      this.running = null;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** The queued task running now (diagnostics: what a settle that hangs is waiting on). */
  private running: { label: string; since: number } | null = null;

  /** What `whenSettled` waits on: queued tasks, the one running and for how long, a drag. */
  settleState(): {
    pending: number;
    running: string | null;
    runningMs: number;
    drag: { inFlight: boolean; moved: boolean } | null;
  } {
    const r = this.running;
    return {
      pending: this.pending,
      running: r?.label ?? null,
      runningMs: r ? Math.round(performance.now() - r.since) : 0,
      drag: this.drag ? { inFlight: this.drag.steps.inFlight, moved: this.drag.moved } : null,
    };
  }

  /** Solves/edits queued or running (an edit lands in the document only after its solve). */
  private pending = 0;

  get busy(): boolean {
    return this.pending > 0 || this.drag !== null;
  }

  /**
   * Resolves once every queued edit has been solved and written to the document and the overlay
   * shows it (tests and anything that reads geometry after an edit).
   */
  async whenSettled(): Promise<void> {
    while (this.pending > 0) await this.queue;
    while (this.drag?.steps.inFlight && this.drag.steps.steps) await this.drag.steps.steps;
    if (this.overlayQueued || this.pushedFor !== this.feature()?.entities) this.pushOverlay();
  }

  /**
   * Solves an edit and writes it to the document (one undo entry unless `key` coalesces). The
   * edit is a function of the sketch as it is when the edit runs, so quick successive edits (fast
   * clicks while a solve is in flight) build on each other instead of overwriting.
   */
  commitEdit(
    edit: (cur: SketchFeature) => SketchData,
    label: string | (() => string),
    key?: string,
  ): Promise<void> {
    return this.serial('commit', async () => {
      const f = this.feature();
      const part = this.part();
      if (!f || !part) return;
      const edited = edit(f);
      // An edit that changed nothing (a refused operation) is not an undo step.
      if (edited.entities === f.entities && edited.constraints === f.constraints) return;
      const { ids } = this.face;
      const next = await adoptModelEdges(edited, this.face.entities, ids, newId, (r) =>
        this.face.refOf(r),
      );
      if (!next) {
        this.wb.toast('That edge can’t be followed, so nothing was linked to it.', 'info');
        return;
      }
      // A solver that failed or never answered (it is restarted) still lands the edit, unsolved:
      // the click is not lost and the queue moves on.
      const res = await this.solveData(next).catch(() => null);
      const entities = res?.status === 'solved' ? res.entities : [...next.entities];
      // Placed labels follow the geometry the solve moved.
      const constraints = carryLabels(next, { entities, constraints: next.constraints });
      const feature: SketchFeature = { ...f, entities, constraints: [...constraints] };
      const u = next === edited ? null : this.ui();
      // A line chain that ends on a corner of the model goes on from the point it became.
      if (u) this.patch({ draw: withAdopted(u.draw, ids), selected: withAdopted(u.selected, ids) });
      this.wb.apply(
        { kind: 'updateFeature', partId: part.id, featureId: f.id, feature },
        typeof label === 'function' ? label() : label,
        key,
      );
      if (!key) this.wb.commit();
      this.solvedFor = this.feature();
      if (res) this.patch({ solve: res, conflictsDismissed: false });
      this.scheduleOverlay();
    });
  }

  // ------------------------------------------------------------------ toolbar

  /** The last tool chosen (Space and the radial menu's Repeat slot bring it back after Esc). */
  private lastTool: { tool: SketchToolId; variant: string | undefined } | null = null;

  repeatTool(): void {
    const u = this.ui();
    if (!u || !this.lastTool) return;
    if (u.tool === this.lastTool.tool && u.draw) return; // still in it
    this.setTool(this.lastTool.tool, this.lastTool.variant);
  }

  lastToolLabel(): string | null {
    return this.lastTool?.tool ?? null;
  }

  setTool(tool: SketchToolId | null, variant?: string): void {
    const u = this.ui();
    if (!u) return;
    if (tool) this.lastTool = { tool, variant: variant ?? u.variants[tool] };
    const variants = variant && tool ? { ...u.variants, [tool]: variant } : u.variants;
    const draw =
      tool && DRAW_TOOLS.has(tool)
        ? startDraw(tool as DrawToolId, variant ?? variants[tool], u.construction)
        : null;
    // Edit-menu tools start from the current selection (select first, act second).
    const f = this.feature();
    const edit = isEditTool(tool) && f ? startEdit(tool, f.entities, u.selected) : null;
    this.patch({
      tool,
      variants,
      draw,
      edit,
      dimPicks: [],
      dimPreview: null,
      constraining: null,
      cut: null,
      selected: [],
      selectedConstraint: null,
    });
    this.scheduleOverlay();
    this.pushHighlights();
  }

  toggleConstruction(): void {
    const u = this.ui();
    const f = this.feature();
    if (!u || !f) return;
    const picked = u.selected.filter((id) => f.entities.some((e) => e.id === id));
    if (picked.length > 0 && !u.draw) {
      const set = new Set(picked);
      const on = !f.entities.some((e) => set.has(e.id) && e.construction);
      void this.commitEdit(
        (cur) => ({
          entities: cur.entities.map((e) =>
            set.has(e.id) && e.kind !== 'point' ? { ...e, construction: on } : e,
          ),
          constraints: cur.constraints,
        }),
        on ? 'Make construction' : 'Make regular',
      );
      return;
    }
    const construction = !u.construction;
    this.patch({ construction, draw: u.draw ? { ...u.draw, construction } : null });
  }

  /**
   * A constraint from the menu: put on the selection when that is what it takes; otherwise its
   * picks are made next, starting from what is selected when that is part of it.
   */
  constrain(kind: SketchRelation): void {
    const u = this.ui();
    const f = this.reach();
    if (!u || !f) return;
    const fit = fitRelation(kind, f, u.selected);
    if (fit.state === 'ready') {
      this.addConstraints(kind, fit.constraints);
      return;
    }
    const start = fit.state === 'partial' ? u.selected : [];
    this.setTool(null);
    this.patch({ constraining: kind, selected: start });
    this.pushHighlights();
  }

  private addConstraints(kind: SketchRelation, drafts: readonly GeometricConstraintDraft[]): void {
    const same = (a: object, b: object) => {
      const keys = (o: object) => Object.entries(o).filter(([k]) => k !== 'id');
      return JSON.stringify(keys(a).sort()) === JSON.stringify(keys(b).sort());
    };
    const has = this.feature()?.constraints ?? [];
    const added = drafts
      .filter((d) => !has.some((c) => same(c, d)))
      .map((d) => ({ ...d, id: newId() }) as GeometricConstraint);
    if (added.length === 0) {
      this.wb.toast(`Already there: ${constraintLabels[kind].toLowerCase()}.`, 'info');
      return;
    }
    void this.commitEdit(
      (cur) => ({ entities: cur.entities, constraints: [...cur.constraints, ...added] }),
      `Add ${constraintLabels[kind].toLowerCase()}`,
    );
  }

  /** A click while a constraint's picks are made; the constraint stays in hand for the next. */
  private pickForConstraint(kind: SketchRelation, e: PointerEvent): void {
    const u = this.ui();
    const f = this.reach();
    if (!u || !f) return;
    const id = this.pickSketch(e, this.fitsConstraint(kind))?.entity;
    if (!id) {
      if (this.pickSketch(e))
        this.wb.toast(`${constraintLabels[kind]} takes ${relationNeeds(kind)}.`, 'info');
      return;
    }
    const picks = u.selected.includes(id)
      ? u.selected.filter((x) => x !== id)
      : [...u.selected, id];
    const fit = fitRelation(kind, f, picks);
    if (fit.state === 'ready') this.addConstraints(kind, fit.constraints);
    this.patch({ selected: fit.state === 'ready' ? [] : picks });
    this.pushHighlights();
  }

  /** What the constraint in hand can take next (or give back). */
  private fitsConstraint(kind: SketchRelation): (id: Id) => boolean {
    const picks = this.ui()?.selected ?? [];
    const f = this.reach();
    return (id) =>
      picks.includes(id) || (!!f && fitRelation(kind, f, [...picks, id]).state !== 'none');
  }

  /** The constraints the selection makes as it is. */
  readyConstraints(): SketchRelation[] {
    const u = this.ui();
    const f = this.reach();
    return u && f ? readyRelations(f, u.selected) : [];
  }

  /**
   * Esc with no tool: drops the constraint in hand, then the selection. It never leaves the sketch:
   * Esc-Esc is how a tool is put down everywhere, and the sketch would be gone with it.
   */
  escape(): void {
    const u = this.ui();
    if (!u) return;
    if (u.constraining) {
      this.patch(u.selected.length ? { selected: [] } : { constraining: null });
    } else if (u.selected.length || u.selectedConstraint) {
      this.patch({ selected: [], selectedConstraint: null });
    } else this.wb.toast('Still in the sketch. Finish leaves it.', 'info');
    this.pushHighlights();
  }

  /** Finish: leave the sketch. */
  finish(): void {
    this.exit(true);
  }

  deleteSelected(): void {
    const u = this.ui();
    const f = this.feature();
    if (!u || !f) return;
    if (u.selectedConstraint) {
      this.deleteConstraint(u.selectedConstraint);
      return;
    }
    // The origin and axes can be selected but never deleted.
    const ids = u.selected.filter((id) => !isSketchReference(id) && !isModelEdge(id));
    if (ids.length === 0) return;
    this.patch({ selected: [] });
    void this.commitEdit((cur) => removeEntities(cur, ids), 'Delete sketch geometry');
  }

  /** Removes one constraint or dimension (one undo step). */
  deleteConstraint(id: Id): void {
    const u = this.ui();
    if (!u) return;
    if (u.selectedConstraint === id || u.editDimension === id)
      this.patch({ selectedConstraint: null, editDimension: null });
    void this.commitEdit(
      // Already gone (a second Delete): unchanged, so no empty undo step.
      (cur) =>
        cur.constraints.some((c) => c.id === id)
          ? { entities: cur.entities, constraints: cur.constraints.filter((c) => c.id !== id) }
          : cur,
      'Delete constraint',
    );
  }

  selectConstraint(id: Id | null): void {
    this.patch({ selectedConstraint: id, selected: [] });
    this.pushHighlights();
  }

  // ------------------------------------------------------------------ dimensions

  updateDimension(id: Id, expr: string, mode: 'commit' | 'preview'): void {
    if (mode === 'commit') this.patch({ editDimension: null });
    // Zero or less would collapse the geometry, and typing the old value again would not bring it
    // back: the last good value stays. (While typing, "0.5" passes through "0": say nothing.)
    const c = this.feature()?.constraints.find((k) => k.id === id);
    if (c && isDimension(c) && needsPositive(c)) {
      const r = this.wb.evaluate(expr, 'length');
      if (r.ok && typeof r.value === 'number' && r.value <= 0) {
        if (mode === 'commit') this.wb.toast('Type a value greater than zero.', 'info');
        return;
      }
    }
    void this.commitEdit(
      (cur) => ({
        entities: cur.entities,
        constraints: cur.constraints.map((c) =>
          c.id === id && 'value' in c ? { ...c, value: expr } : c,
        ),
      }),
      'Edit dimension',
      mode === 'preview' ? `dim:${id}` : undefined,
    );
  }

  /** Where a dragged label (screen px in the overlay) lands in the sketch, or null. */
  private labelTo(id: Id, x: number, y: number): Vec2 | null {
    const v = this.wb.viewport;
    const f = this.feature();
    const frame = this.ui()?.frame;
    const c = f?.constraints.find((k) => k.id === id);
    if (!v || !f || !frame || !c || !isDimension(c)) return null;
    const at = v.screenToPlane(x, y, frame);
    return at ? dragDimensionLabel(f.entities, c, at) : null;
  }

  /** Live: the label follows the pointer. Nothing is stored and the value never changes. */
  moveDimensionLabel(id: Id, x: number, y: number): void {
    const at = this.labelTo(id, x, y);
    if (at) this.patch({ dimDrag: { id, at } });
  }

  /** The drag ended: the label position is stored (`label`) as one undo step. */
  endMoveDimensionLabel(id: Id, x: number, y: number): void {
    const at = this.labelTo(id, x, y);
    this.patch({ dimDrag: null });
    if (!at) return;
    void this.commitEdit(
      (cur) => ({
        entities: cur.entities,
        constraints: cur.constraints.map((c) =>
          c.id === id && isDimension(c) ? { ...c, label: at } : c,
        ),
      }),
      'Move dimension',
    );
  }

  doneEditingDimension(): void {
    this.patch({ editDimension: null });
    this.wb.commit();
  }

  /** Shows or hides which constraints "2 redundant" means. */
  showRedundant(open: boolean): void {
    this.patch({ showRedundant: open });
    if (!open) this.highlight(null);
  }

  /** Lights these constraints up in the sketch (a list row under the pointer); null clears. */
  highlight(constraints: readonly Id[] | null): void {
    this.patch({ highlightConstraints: constraints });
    this.pushHighlights();
  }

  applyFix(fix: SuggestedFix): void {
    const a = fix.action;
    const fixConstraints = (cs: readonly SketchConstraint[]): SketchConstraint[] => {
      if (a.kind === 'removeConstraint') return cs.filter((c) => c.id !== a.constraint);
      if (a.kind === 'makeReference')
        return cs.map((c) =>
          c.id === a.constraint && 'value' in c ? { ...c, driving: false } : c,
        );
      return cs.map((c) =>
        c.id === a.constraint && 'value' in c ? { ...c, value: exactExpr(c.kind, a.value) } : c,
      );
    };
    // The conflict card under the pointer unmounts with the fix, so it never sees mouseleave:
    // drop its highlight here or the sketch keeps the stale conflict colours.
    this.patch({ highlightConstraints: null, highlightEntities: null });
    this.pushHighlights();
    void this.commitEdit(
      (cur) => ({ entities: cur.entities, constraints: fixConstraints(cur.constraints) }),
      fix.label,
    );
  }

  /** Driving ↔ reference. A reference becoming driving keeps its measured value (no jump). */
  toggleDriving(id: Id): void {
    const u = this.ui();
    void this.commitEdit(
      (cur) => ({
        entities: cur.entities,
        constraints: cur.constraints.map((c) => {
          if (c.id !== id || !('value' in c)) return c;
          if (c.driving) return { ...c, driving: false };
          const measured = u?.solve?.driven[id] ?? measure(cur, c);
          return measured === null ? { ...c, driving: true } : drivingFromMeasured(c, measured);
        }),
      }),
      'Toggle reference dimension',
    );
    this.patch({ editDimension: null });
  }

  /** Radius ↔ diameter on a circle/arc dimension (the expression is converted). */
  toggleRadiusDiameter(id: Id): void {
    void this.commitEdit(
      (cur) => ({
        entities: cur.entities,
        constraints: cur.constraints.map((c) => (c.id === id ? otherWay(c) : c)),
      }),
      'Toggle radius / diameter',
    );
  }

  /** `aligned`: Shift held — no automatic horizontal/vertical distance. */
  private placeDimension(picks: Id[], at: Vec2, aligned = false): void {
    const f = this.reach();
    if (!f) return;
    const draft = dimensionAt(f, picks, at, { aligned });
    if (!draft) {
      this.wb.toast('Those can’t be dimensioned together.', 'info');
      return;
    }
    const value = measure(f, draft);
    if (value === null) return;
    const c = makeDimension(draft, initialExpr(draft.kind, value), at);
    this.patch({ dimPicks: [], dimPreview: null, editDimension: c.id });
    void this.commitEdit(
      (cur) => ({ entities: cur.entities, constraints: [...cur.constraints, c] }),
      'Add dimension',
      `dim:${c.id}`,
    );
  }

  /**
   * What a click with the dimension tool does here: takes a second thing to measure to, or puts the
   * label down. With two picks it is always the label, whatever is under it; with one, a second
   * pick has to make a dimension with the first. Null: nothing yet to measure.
   */
  private dimensionStep(e: PointerEvent): { picks: Id[]; place: boolean } | null {
    const f = this.reach();
    const picks = this.ui()?.dimPicks ?? [];
    const first = picks[0];
    if (!f) return null;
    if (picks.length > 1) return { picks, place: true };
    const hit = this.pickSketch(e)?.entity;
    if (!first) return hit ? { picks: [hit], place: false } : null;
    if (hit && hit !== first) {
      const own = f.entities.find((x) => x.id === first);
      const draft = own && entityPoints(own).includes(hit) ? null : dimensionFor(f, [first, hit]);
      if (draft && (measure(f, draft) ?? 0) > 1e-9) return { picks: [first, hit], place: false };
    }
    return dimensionFor(f, [first]) ? { picks, place: true } : null;
  }

  private dimensionClick(e: PointerEvent): void {
    const step = this.dimensionStep(e);
    if (!step) {
      const { x, y } = this.wb.local(e);
      if (this.wb.pickAt(x, y, e.pointerType, ['edge']).length)
        this.wb.toast('That edge belongs to the model. Convert brings it into the sketch.', 'info');
      else if (this.ui()?.dimPicks.length) this.wb.toast('Pick what to measure to.', 'info');
      return;
    }
    if (step.place) this.placeDimension(step.picks, this.toSketch(e) ?? [0, 0], e.shiftKey);
    else this.patch({ dimPicks: step.picks });
    this.pushHighlights();
  }

  /** The dimension that a click here would lead to, drawn at the pointer. */
  private previewDimension(e: PointerEvent, at: Vec2 | null): void {
    const f = this.reach();
    const step = this.dimensionStep(e);
    const draft = f && at && step ? dimensionAt(f, step.picks, at, { aligned: e.shiftKey }) : null;
    const value = f && draft ? measure(f, draft) : null;
    const next =
      draft && at && value !== null
        ? { ...makeDimension(draft, initialExpr(draft.kind, value), at), id: 'preview:dimension' }
        : null;
    if (next || this.ui()?.dimPreview) this.patch({ dimPreview: next });
    this.setHover(step && !step.place ? (step.picks.at(-1) ?? null) : null);
  }

  // ------------------------------------------------------------------ typed sizes

  /** A size of the shape in progress was typed (null: given back to the pointer). */
  typeSize(step: string, key: SizeKey, size: TypedSizes[SizeKey] | null): void {
    const draw = this.ui()?.draw;
    // A field that goes with the shape before still reports its text: not the next shape's.
    if (!draw || drawStep(draw) !== step) return;
    const { [key]: _, ...rest } = draw.typed ?? {};
    const typed: TypedSizes = size ? { ...rest, [key]: size } : rest;
    this.redrawShape({ ...draw, typed });
  }

  /** Puts the next point of the shape where the typed sizes and the pointer say (Enter). */
  placeSized(): void {
    const u = this.ui();
    if (!u?.draw?.cursor) return;
    this.applyClick(u.draw, u.tool);
    const next = this.ui()?.draw;
    if (next) this.redrawShape(next);
  }

  /** The shape in progress as it is with the pointer where it was. */
  private redrawShape(draw: DrawState): void {
    const at = draw.raw ?? draw.cursor;
    const next = at ? drawMove(draw, this.drawData(), at, draw.tolerance ?? 1) : draw;
    this.patch({ draw: next, cursor: next.cursor });
    this.scheduleOverlay();
  }

  // ------------------------------------------------------------------ pointer

  /** Sketch-space position of a pointer event on the sketch plane. */
  private toSketch(e: { clientX: number; clientY: number }): Vec2 | null {
    const v = this.wb.viewport;
    const frame = this.ui()?.frame;
    if (!v || !frame) return null;
    const { x, y } = this.wb.local(e);
    return v.screenToPlane(x, y, frame);
  }

  /** Pick tolerance converted to sketch millimetres at the cursor. */
  private toleranceMm(
    e: { clientX: number; clientY: number; pointerType?: string },
    at: Vec2,
  ): number {
    const v = this.wb.viewport;
    const frame = this.ui()?.frame;
    const px = toleranceFor(e.pointerType ?? 'mouse') + 2;
    if (!v || !frame) return 1;
    const { x, y } = this.wb.local(e);
    const q = v.screenToPlane(x + px, y, frame);
    return q ? Math.max(Math.hypot(q[0] - at[0], q[1] - at[1]), 1e-6) : 1;
  }

  /** The sketch geometry under the pointer; `want` leaves out what the tool has no use for. */
  private pickSketch(
    e: PointerEvent | MouseEvent,
    want: (id: Id) => boolean = () => true,
  ): PickHit | null {
    const v = this.wb.viewport;
    if (!v) return null;
    // Sketch picks are answered from the overlay's polylines. After a solve moved the geometry the
    // overlay is only rebuilt on the next animation frame, so a click arriving first (fast input,
    // busy main thread) would hit the *old* positions: rebuild it now from the document.
    if (this.overlayQueued || this.pushedFor !== this.feature()?.entities) this.pushOverlay();
    const { x, y } = this.wb.local(e);
    const tol = toleranceFor('pointerType' in e ? e.pointerType : 'mouse') + 2;
    const hits = v
      .pick(x, y, { kinds: ['sketchPoint', 'sketchCurve'], tolerancePx: tol, all: true })
      .filter(
        (h) =>
          h.bodyId === this.featureId &&
          h.entity &&
          !h.entity.startsWith('preview:') &&
          want(pickedEntity(h.entity)),
      );
    return rankSketchHits(hits);
  }

  /** The same for the edit tool in hand: it works on the sketch, not on the model under it. */
  private pickToEdit(e: PointerEvent): PickHit | null {
    const takes = this.edits.takes();
    return this.pickSketch(e, (id) => !isModelEdge(id) && takes(id));
  }

  setHover(entity: Id | null): void {
    if (this.ui()?.hoverEntity === entity) return;
    this.patch({ hoverEntity: entity });
    this.pushHighlights();
  }

  // ------------------------------------------------------------------ Pencil and touch

  private stroke: Stroke | null = null;
  /** The Pencil has been used in this session: from then on fingers only navigate (PLAN §9.3). */
  private penUsed = false;
  /**
   * Touch drag-to-draw: where the finger went down with a drawing tool and nothing placed.
   * `before`: the drawing state from before the drag placed its first click (restored when a
   * second finger turns the gesture into navigation).
   */
  private touchStart: {
    id: number;
    x: number;
    y: number;
    placed: boolean;
    before?: SketchUi['draw'];
  } | null = null;
  /**
   * Fingers down (before the Pencil is used), with their latest position. `withheld`: its press
   * was kept from camera navigation (a drawing/dimension tool owned it).
   */
  private readonly fingers = new Map<number, { x: number; y: number; withheld: boolean }>();
  /** Two or more fingers went down together: until all are up they only navigate (D1). */
  private navigating = false;

  /**
   * A second finger landed: the one-finger action in progress is cancelled (no point, anchor,
   * line or drag), and the fingers the session withheld are handed to camera navigation, so the
   * pair pinches, pans and twists, and two/three-finger taps reach the gesture path.
   */
  private startNavigating(): void {
    this.navigating = true;
    const ts = this.touchStart;
    if (ts?.placed) {
      // A finger drag already placed its first click: take it back.
      this.patch({ draw: ts.before ?? null, cursor: null });
      this.scheduleOverlay();
    }
    this.touchStart = null;
    // Any drag ends here, moved or not: otherwise it outlives the pinch and the next one-finger
    // orbit drags the point. What was already dragged is kept, as on a release.
    this.endDrag();
    const canvas = this.wb.canvas;
    for (const [id, f] of this.fingers) {
      if (!f.withheld || !canvas) continue;
      f.withheld = false;
      const replay = new PointerEvent('pointerdown', {
        pointerId: id,
        pointerType: 'touch',
        isPrimary: false,
        clientX: f.x,
        clientY: f.y,
        button: 0,
        buttons: 1,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      replayedPointerDowns.add(replay);
      canvas.dispatchEvent(replay);
    }
  }

  /** A finger went up or was cancelled. */
  private fingerGone(id: number): void {
    this.fingers.delete(id);
    if (this.fingers.size === 0) this.navigating = false;
  }

  private armGrab(st: Stroke, entity: Id, e: PointerEvent): void {
    const pointerId = e.pointerId;
    const start = { x: e.clientX, y: e.clientY };
    const at = this.toSketch(e);
    st.grab = {
      entity,
      timer: setTimeout(() => {
        if (this.stroke !== st || st.moved || !at) return;
        // Held still: the stroke becomes a grab. The target pulses and follows the Pencil as a
        // normal solver drag (one undo step); the release ends it.
        this.stroke = null;
        st.grab = undefined;
        this.patch({ stroke: null, highlightEntities: [entity] });
        this.pushHighlights();
        this.scheduleOverlay();
        this.startDrag(entity, at, start, pointerId);
      }, GRAB_HOLD_MS),
    };
  }

  private disarmGrab(st: Stroke | null): void {
    if (st?.grab) clearTimeout(st.grab.timer);
    if (st) st.grab = undefined;
  }

  /** Begins a solver drag of `entity` from `at` (mouse, finger, or a Pencil grab). */
  private startDrag(entity: Id, at: Vec2, start: { x: number; y: number }, _pointerId: number) {
    const f = this.feature();
    if (!f) return;
    const input = {
      entities: [...f.entities],
      constraints: [...f.constraints],
      values: this.values(f),
    };
    const session = solver()
      .api.beginDrag(input, entity, at)
      .then((r) => r.session);
    const key = `drag:${newId()}`;
    this.drag = {
      session,
      entity,
      key,
      steps: new DragSteps(async (to) => {
        const res = await solver().api.drag(await session, to);
        this.applyDragResult(res, key);
      }),
      moved: false,
      start,
      carriers: new DragCarriers(f, entity),
    };
  }

  private beginStroke(e: PointerEvent): void {
    const at = this.toSketch(e);
    if (!at) return;
    (e.target as Element | null)?.setPointerCapture?.(e.pointerId);
    this.stroke = {
      pointerId: e.pointerId,
      start: { x: e.clientX, y: e.clientY },
      samples: [{ x: at[0], y: at[1], t: e.timeStamp, pressure: e.pressure }],
      tolerance: 2 * this.pxToMm(e, at, toleranceFor('pen')),
      moved: false,
    };
  }

  private strokeMove(e: PointerEvent): void {
    const st = this.stroke;
    if (!st) return;
    const events = e.getCoalescedEvents?.() ?? [];
    for (const ev of events.length ? events : [e]) {
      const at = this.toSketch(ev);
      if (at) st.samples.push({ x: at[0], y: at[1], t: ev.timeStamp, pressure: ev.pressure });
    }
    if (!st.moved && Math.hypot(e.clientX - st.start.x, e.clientY - st.start.y) < STROKE_SLOP_PX)
      return;
    st.moved = true;
    this.disarmGrab(st);
    // Live feedback: the ink plus what it is recognised as so far (pure, ≈ 0.2 ms).
    const rec = recognizeStroke(st.samples, { tolerance: st.tolerance });
    this.patch({
      stroke: {
        points: st.samples.map((p) => [p.x, p.y] as Vec2),
        shape: rec && rec.confidence >= MIN_CONFIDENCE ? rec.shape.kind : null,
        confidence: rec?.confidence ?? 0,
      },
    });
    this.scheduleOverlay();
  }

  /** Pen up after a stroke: recognise it and commit it through the edit queue. */
  private finishStroke(st: Stroke): void {
    const u = this.ui();
    const rec = recognizeStroke(st.samples, { tolerance: st.tolerance });
    const points = st.samples.map((p) => [p.x, p.y] as Vec2);
    const base = this.drawData();
    const result = strokeEdit(rec, points, base, st.tolerance, u?.construction ?? false);
    this.patch({
      stroke: null,
      lastStroke: rec ? { shape: rec.shape.kind, confidence: rec.confidence } : null,
    });
    this.scheduleOverlay();
    if (!result) return;
    if (result.kind === 'erase') {
      const ids = result.ids;
      this.patch({ selected: [] });
      void this.commitEdit((cur) => removeEntities(cur, ids), 'Erase sketch geometry');
      return;
    }
    this.commitDrawEdit(result.edit, result.shape);
  }

  /**
   * Ends the drag in progress (if any) through the edit queue, like a release: a drag that moved
   * keeps its result as one undo step, one that didn't move just closes its solver session.
   */
  /**
   * Ends the drag. A release (`onStill` given) first applies the last move that was still waiting
   * for the solver; a cancel or a pinch drops it.
   */
  private endDrag(onStill?: (entity: Id) => void): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (this.ui()?.highlightEntities?.includes(d.entity)) {
      this.patch({ highlightEntities: null });
      this.pushHighlights();
    }
    void this.serial('endDrag', async () => {
      try {
        // Let the step in flight land, then the release's position if it was still pending.
        await d.steps.finish(onStill !== undefined);
        const session = await d.session;
        const res = await solver().api.endDrag(session);
        if (d.moved) this.applyDragResult(res, d.key);
        else onStill?.(d.entity);
      } catch {
        // The solver lost the session (restarted): what the drag steps applied is kept.
        this.patch({ carrying: [] });
      }
      if (d.moved) this.wb.commit();
    });
  }

  onPointerCancel(e: PointerEvent): void {
    // The system took the pointer (e.g. a gesture): never leave a drag running behind it.
    this.endDrag();
    if (this.stroke?.pointerId === e.pointerId) {
      this.disarmGrab(this.stroke);
      this.stroke = null;
      this.patch({ stroke: null });
      this.scheduleOverlay();
    }
    if (this.touchStart?.id === e.pointerId) this.touchStart = null;
    if (e.pointerType === 'touch') this.fingerGone(e.pointerId);
  }

  /** `px` CSS pixels at the pointer, in sketch millimetres. */
  private pxToMm(e: PointerEvent | MouseEvent, at: Vec2, px: number): number {
    const v = this.wb.viewport;
    const frame = this.ui()?.frame;
    if (!v || !frame) return 1;
    const { x, y } = this.wb.local(e);
    const q = v.screenToPlane(x + px, y, frame);
    return q ? Math.max(Math.hypot(q[0] - at[0], q[1] - at[1]), 1e-6) : 1;
  }

  onPointerMove(e: PointerEvent): void {
    const u = this.ui();
    if (!u) return;
    if (this.stroke?.pointerId === e.pointerId) {
      this.strokeMove(e);
      return;
    }
    if (e.pointerType === 'touch' && this.penUsed) return; // fingers navigate
    if (e.pointerType === 'touch') {
      const f = this.fingers.get(e.pointerId);
      if (f) {
        f.x = e.clientX;
        f.y = e.clientY;
      }
      if (this.navigating) return; // a pinch / pan: the camera's
    }
    const ts = this.touchStart;
    if (ts && ts.id === e.pointerId && !ts.placed && u.draw) {
      if (Math.hypot(e.clientX - ts.x, e.clientY - ts.y) > TOUCH_DRAG_PX) {
        // A finger drag draws: the shape starts where the finger went down.
        ts.placed = true;
        ts.before = u.draw;
        this.drawClickAt({ clientX: ts.x, clientY: ts.y, pointerType: 'touch' }, u);
        return; // the next move rubber-bands from the placed corner
      }
    }
    const at = this.toSketch(e);
    if (this.drag && at) {
      this.dragTo(at, e);
      return;
    }
    if (e.buttons !== 0 && !u.draw) return; // orbiting
    if (u.draw && at) {
      const base = this.drawData();
      const draw = drawMove(dropStale(u.draw, base), base, at, this.toleranceMm(e, at));
      this.patch({ draw, cursor: draw.cursor });
      this.scheduleOverlay();
      return;
    }
    if (at) this.patch({ cursor: at });
    if (u.tool === 'dimension') {
      this.previewDimension(e, at);
      return;
    }
    if (u.edit) {
      const id = this.pickToEdit(e)?.entity ?? null;
      const cut = id && at ? this.edits.cutAt(id, at) : null;
      if (cut !== u.cut) {
        this.patch({ cut });
        this.scheduleOverlay();
      }
      this.setHover(cut ? null : id);
      return;
    }
    const want = u.constraining ? this.fitsConstraint(u.constraining) : undefined;
    this.setHover(this.pickSketch(e, want)?.entity ?? null);
  }

  onPointerDown(e: PointerEvent): void {
    const u = this.ui();
    if (!u || e.button !== 0) return;
    if (e.pointerType === 'pen') {
      this.penUsed = true;
      // With a tool selected the Pencil uses it, like a finger (drag to draw, tap to place,
      // dimension picks). With no tool it draws freehand strokes that are recognised (a stroke
      // may start on a corner and snap to it); a tap selects, and a press on *selected* geometry
      // drags it.
      if (!u.draw && u.tool !== 'dimension' && !u.constraining) {
        const picked = this.pickSketch(e)?.entity;
        const grabbable =
          picked && !isSketchReference(picked) && !isModelEdge(picked) ? picked : null;
        const onSelected = grabbable !== null && u.selected.includes(grabbable);
        if (!onSelected) {
          e.stopPropagation();
          e.preventDefault();
          this.beginStroke(e);
          // Held still on geometry: grab it. Moving first is a stroke (snapping to a node).
          if (grabbable && this.stroke) this.armGrab(this.stroke, grabbable, e);
          return;
        }
      }
    } else if (e.pointerType === 'touch' && this.penUsed) {
      return; // fingers never draw while the Pencil is in use: they only navigate
    } else if (e.pointerType === 'touch') {
      // Only a lone finger draws (or drags, or picks). A second one makes it navigation.
      this.fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, withheld: false });
      if (this.navigating || this.fingers.size > 1) {
        if (!this.navigating) this.startNavigating();
        return; // this finger goes to the camera as it is
      }
    }
    const withhold = () => {
      e.stopPropagation();
      e.preventDefault();
      const f = this.fingers.get(e.pointerId);
      if (f && e.pointerType === 'touch') f.withheld = true;
    };
    if (u.edit) {
      // Edit tools pick on release. Convert picks the model, so a drag there still orbits.
      if (u.edit.tool !== 'convert') withhold();
      return;
    }
    if (u.constraining) {
      if (this.pickSketch(e)) withhold();
      return;
    }
    if (u.draw || u.tool === 'dimension') {
      // Drawing owns the left button: no orbit.
      withhold();
      if (
        (e.pointerType === 'touch' || e.pointerType === 'pen') &&
        u.draw &&
        u.draw.anchors.length === 0 &&
        !u.draw.chainFrom
      )
        this.touchStart = { id: e.pointerId, x: e.clientX, y: e.clientY, placed: false };
      return;
    }
    const hit = this.pickSketch(e);
    const at = this.toSketch(e);
    if (!hit?.entity || !at) return; // empty space: the viewport navigates (touch) or nothing (left mouse)
    // The origin, the axes and the model are selectable (on release) but never dragged.
    if (isSketchReference(hit.entity) || isModelEdge(hit.entity)) return;
    withhold();
    if (!this.feature()) return;
    (e.target as Element | null)?.setPointerCapture?.(e.pointerId);
    this.startDrag(hit.entity, at, { x: e.clientX, y: e.clientY }, e.pointerId);
  }

  private values(f: SketchFeature): Record<Id, number> {
    return sketchSolveValues(f, evaluateFeatureValues(f, this.wb.config.resolved().doc)).values;
  }

  private dragTo(at: Vec2, e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.start.x, e.clientY - d.start.y) < 3) return;
    d.moved = true;
    d.steps.push(at);
  }

  private applyDragResult(res: SketchSolveResult, key: string): void {
    const f = this.feature();
    const part = this.part();
    if (!f || !part || res.status === 'failed') {
      // No result to show: the links it was carrying are not highlighted any more.
      this.patch({ carrying: [] });
      return;
    }
    // The drag solves the sketch as it was when it began. Something deleted or added since (an undo,
    // a Delete still being solved) stays so: only the positions of what is there are taken.
    const dragged = new Map(res.entities.map((e) => [e.id, e]));
    const entities = f.entities.map((e) => dragged.get(e.id) ?? e);
    this.wb.apply(
      {
        kind: 'updateFeature',
        partId: part.id,
        featureId: f.id,
        feature: {
          ...f,
          entities,
          // Placed labels follow the dragged geometry.
          constraints: [...carryLabels(f, { entities, constraints: f.constraints })],
        },
      },
      'Drag sketch geometry',
      key,
    );
    this.solvedFor = this.feature();
    this.patch({
      solve: res,
      carrying: this.drag?.key === key ? this.drag.carriers.update(res.entities) : [],
    });
  }

  onPointerUp(
    e: PointerEvent,
    down: { x: number; y: number; id: number; type: string } | null,
  ): void {
    const u = this.ui();
    if (!u) return;
    const st = this.stroke;
    if (st && st.pointerId === e.pointerId) {
      this.disarmGrab(st);
      this.stroke = null;
      e.stopPropagation();
      if (st.moved) {
        this.finishStroke(st);
        return;
      }
      // A Pencil tap: a click for the tool (or a selection), as with the mouse.
      this.patch({ stroke: null });
    } else if (e.pointerType === 'touch' && this.penUsed) return;
    if (this.touchStart?.id === e.pointerId) this.touchStart = null;
    if (e.pointerType === 'touch') {
      const navigated = this.navigating;
      this.fingerGone(e.pointerId);
      // Part of a pinch / pan / multi-finger tap: no click for the tool, and camera navigation
      // must see the release (no stopPropagation).
      if (navigated) {
        this.endDrag();
        return;
      }
    }
    if (this.drag) {
      e.stopPropagation();
      // Queued like any edit, so the final drag result lands before anything after the release
      // (an immediate undo, a dimension, `whenSettled`) — never after it as a separate step.
      this.endDrag((entity) => this.selectEntity(entity, additiveSelect(e)));
      return;
    }
    // Only this pointer's own press counts (never another finger's or the pen's).
    if (e.button !== 0 || !down || down.id !== e.pointerId) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
    if (u.edit) {
      e.stopPropagation();
      if (moved) return;
      const { x, y } = this.wb.local(e);
      const hit = u.edit.tool === 'convert' ? null : this.pickToEdit(e);
      void this.wb.track(
        this.edits.click(hit, this.toSketch(e), { x, y, pointerType: e.pointerType }),
      );
      return;
    }
    if (u.draw) {
      e.stopPropagation();
      if (moved && down.type === 'mouse') return;
      this.drawClickAt(e, this.ui() ?? u);
      return;
    }
    if (u.tool === 'dimension') {
      e.stopPropagation();
      this.dimensionClick(e);
      return;
    }
    if (moved) return;
    if (u.constraining) {
      e.stopPropagation();
      this.pickForConstraint(u.constraining, e);
      return;
    }
    const hit = this.pickSketch(e);
    // A touch near a constraint glyph picks it, but never at the cost of a selection: with
    // entities selected, a tap that misses geometry clears them, as a tap on empty space does.
    const glyph = hit?.entity || (this.ui()?.selected.length ?? 0) > 0 ? null : glyphNear(e);
    if (hit?.entity) this.selectEntity(hit.entity, additiveSelect(e));
    else if (glyph) this.selectConstraint(glyph);
    else this.patch({ selected: [], selectedConstraint: null });
    this.pushHighlights();
  }

  /** A drawing click at a client point (tap, click, Pencil tap, or a finger drag's ends). */
  private drawClickAt(
    e: { clientX: number; clientY: number; pointerType: string },
    u: SketchUi,
  ): void {
    if (!u.draw) return;
    const at = this.toSketch(e);
    if (!at) return;
    const base = this.drawData();
    const state = drawMove(dropStale(u.draw, base), base, at, this.toleranceMm(e, at));
    // A spline ends on a double-tap or double-click (open); its second tap adds no point.
    const prev = this.lastTap;
    this.lastTap = { t: performance.now(), x: e.clientX, y: e.clientY };
    if (
      isSplineTool(u.draw.tool) &&
      u.draw.anchors.length > 0 &&
      prev &&
      performance.now() - prev.t < DOUBLE_TAP_MS &&
      Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < DOUBLE_TAP_PX
    ) {
      this.lastTap = null;
      this.finishShape();
      return;
    }
    this.applyClick(state, u.tool);
  }

  /** A click of the drawing tool where its (snapped, sized) cursor is. */
  private applyClick(state: DrawState, tool: SketchToolId | null): void {
    const r = drawClick(state, this.drawData());
    this.patch({ draw: r.state, cursor: r.state.cursor });
    this.commitDrawEdit(r.edit, tool);
    if (r.select) this.selectEntity(r.select, false, false); // the Point tool on an existing point
    this.scheduleOverlay();
  }

  private lastTap: { t: number; x: number; y: number } | null = null;

  /**
   * Enter or a double-tap: ends the spline being drawn, or the line chain (M3.8). Returns
   * whether there was one.
   */
  finishShape(): boolean {
    const u = this.ui();
    if (!u?.draw) return false;
    const r = drawFinish(u.draw) ?? (u.draw.tool === 'line' ? drawFinishTool(u.draw) : null);
    if (!r) return false;
    this.patch({ draw: r.state, cursor: r.state.cursor });
    this.commitDrawEdit(r.edit, u.tool);
    this.scheduleOverlay();
    return true;
  }

  /**
   * A right click or the touch Finish button (PLAN M3.8): ends the chain or spline in progress
   * and stays in the tool; a partly placed shape is dropped. False when nothing is in progress.
   */
  finishTool(): boolean {
    const u = this.ui();
    if (!u?.draw) return false;
    const r = drawFinishTool(u.draw);
    if (!r) return false;
    this.lastTap = null;
    this.patch({ draw: r.state, cursor: r.state.cursor });
    this.commitDrawEdit(r.edit, u.tool);
    this.scheduleOverlay();
    return true;
  }

  /** Commits a drawn shape (click or Pencil); a link to another shape is announced (ADR-087). */
  private commitDrawEdit(edit: SketchEdit | null, what: string | null): void {
    if (!edit) return;
    const pending: SketchData = { entities: edit.entities, constraints: edit.constraints };
    this.unsettled.push(pending);
    void this.commitEdit(
      (cur) => ({
        entities: [...cur.entities, ...edit.entities],
        constraints: [...cur.constraints, ...edit.constraints],
      }),
      `Draw ${what ?? 'geometry'}`,
    )
      .then(() => announceLinks(this, this.wb, edit))
      .finally(() => {
        this.unsettled = this.unsettled.filter((x) => x !== pending);
      });
  }

  onDoubleClick(e: MouseEvent): void {
    const u = this.ui();
    if (!u?.draw) return;
    e.stopPropagation();
    if (this.finishShape()) return;
    const next = cancelDraw(u.draw);
    if (next) this.patch({ draw: next });
    this.scheduleOverlay();
  }

  private readonly toggleGuard = new ToggleGuard();

  private selectEntity(id: Id, additive: boolean, toggle = true): void {
    const u = this.ui();
    if (!u) return;
    // The second click or tap of a double click is not a deselect (as in the model view).
    if (toggle && this.toggleGuard.click(id, u.selected.includes(id)) === 'keep') return;
    this.patch({
      selected: nextSelection(u.selected, id, additive, toggle),
      selectedConstraint: null,
    });
    this.pushHighlights();
  }

  /** Esc inside a drawing tool: drop the shape in progress, else leave the tool. */
  escapeTool(): boolean {
    const u = this.ui();
    if (!u) return false;
    // An edit tool: first Esc drops its picks, the next leaves the tool.
    if (u.edit && (u.edit.picks.length || u.edit.model.length || u.edit.axis)) {
      this.patch({ edit: { ...u.edit, picks: [], model: [], axis: null, phase: 'entities' } });
      this.pushHighlights();
      return true;
    }
    if (u.draw) {
      const next = cancelDraw(u.draw);
      if (next) {
        this.patch({ draw: next });
        this.scheduleOverlay();
        return true;
      }
    }
    if (u.dimPicks.length) {
      this.patch({ dimPicks: [], dimPreview: null });
      this.pushHighlights();
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ display

  scheduleOverlay(): void {
    if (this.overlayQueued) return;
    this.overlayQueued = true;
    requestAnimationFrame(() => {
      this.overlayQueued = false;
      if (!this.disposed) this.pushOverlay();
    });
  }

  private pushOverlay(): void {
    const v = this.wb.viewport;
    const u = this.ui();
    const stored = this.feature();
    if (!v || !u || !stored || !u.frame) return;
    // What is drawn is the solve for the values in force (display only), else the stored sketch.
    const f = displayFeature(stored, u.shown);
    const model = freeModelEdges(this.face.entities, stored.entities);
    const reach = model.length ? { ...f, entities: [...f.entities, ...model] } : f;
    const prev = u.draw ? preview(u.draw, reach) : null;
    const ink = u.stroke ? this.strokePreview(u.stroke) : [];
    const cut = u.cut ? this.polyline(u.cut, 'preview:cut') : [];
    // The model first: everything else draws over it.
    const entities = [...model, ...f.entities, ...(prev?.entities ?? []), ...ink, ...cut];
    const regen = this.wb.regen.get()?.result.sketches.find((s) => s.featureId === f.id);
    const dof: Record<string, 'free' | 'partial' | 'fixed'> = { ...(u.solve?.entityDof ?? {}) };
    for (const e of prev?.entities ?? []) dof[e.id] = 'free';
    for (const e of ink) dof[e.id] = 'free';
    // What a trim takes away shows in the colour of what goes.
    const conflicting = new Set<string>(cut.map((e) => e.id));
    for (const c of u.solve?.conflicts ?? [])
      for (const id of c.constraints) {
        const k = f.constraints.find((x) => x.id === id);
        if (k)
          for (const [key, val] of Object.entries(k))
            if (key !== 'id' && typeof val === 'string' && f.entities.some((e) => e.id === val))
              conflicting.add(val);
      }
    this.pushedFor = stored.entities;
    // Reference geometry (ADR-017): the axes across the visible view, the origin glyph and dot.
    const own = sketchCurves(entities, u.frame);
    const view = this.viewBox();
    const span = axisSpan(view, this.sketchExtent(f.entities));
    this.refSpan = span;
    const size = Math.max(span.max[0] - span.min[0], span.max[1] - span.min[1]);
    const refs = referenceOverlay(u.frame, span, size / 80);
    for (const c of refs.curves) dof[c.entity] = 'fixed';
    for (const p of refs.points ?? []) dof[p.entity] = 'fixed';
    v.setSketch(f.id, {
      sketch: {
        featureId: f.id,
        // References first: the user's geometry draws over them.
        curves: [...refs.curves, ...own.curves],
        points: [...(refs.points ?? []), ...(own.points ?? [])],
        regions: regen?.regions.length ? regen.regions : [],
        frame: u.frame,
      },
      dof,
      conflicting: [...conflicting],
      ...(model.length ? { faint: model.map((e) => e.id) } : {}),
      active: true,
    });
    this.pushHighlights();
  }

  /**
   * Live Pencil feedback: the ink as a construction polyline and, once recognised, the cleaned-up
   * shape on top of it (preview ids, never picked or saved).
   */
  private strokePreview(stroke: NonNullable<SketchUi['stroke']>): SketchEntity[] {
    const pts = stroke.points;
    const step = Math.max(1, Math.ceil(pts.length / 200));
    const out = this.polyline(
      pts.filter((_, i) => i % step === 0),
      'preview:ink',
      true,
    );
    if (stroke.shape && this.stroke) {
      const rec = recognizeStroke(this.stroke.samples, { tolerance: this.stroke.tolerance });
      let n = 0;
      const frag = rec ? strokeFragment(rec, { id: () => `preview:shape:${n++}` }) : null;
      if (frag) out.push(...frag.entities);
    }
    return out;
  }

  /** A polyline as preview lines (never picked or saved); its points are not drawn as dots. */
  private polyline(pts: readonly Vec2[], name: string, construction = false): SketchEntity[] {
    return pts.flatMap((p, i): SketchEntity[] => {
      const id = `${name}:${i}`;
      const point: SketchEntity = { id, kind: 'point', construction: true, x: p[0], y: p[1] };
      if (i === 0) return [point];
      return [
        point,
        { id: `${id}:l`, kind: 'line', construction, start: `${name}:${i - 1}`, end: id },
      ];
    });
  }

  pushHighlights(): void {
    const v = this.wb.viewport;
    const u = this.ui();
    const f = this.reach();
    if (!v || !u || !f) return;
    const item = (id: Id): HighlightItem | null => {
      if (isSketchReference(id))
        return {
          bodyId: f.id,
          kind: id === SKETCH_ORIGIN ? 'sketchPoint' : 'sketchCurve',
          index: 0,
          entity: id,
        };
      const e = f.entities.find((x) => x.id === id);
      if (!e) return null;
      return {
        bodyId: f.id,
        kind: e.kind === 'point' ? 'sketchPoint' : 'sketchCurve',
        index: 0,
        entity: id,
      };
    };
    const selectedIds = [
      ...u.selected,
      ...u.dimPicks,
      ...(u.edit?.picks ?? []),
      ...(u.edit?.axis ? [u.edit.axis] : []),
    ];
    const c = u.selectedConstraint
      ? f.constraints.find((x) => x.id === u.selectedConstraint)
      : null;
    if (c)
      for (const [k, val] of Object.entries(c))
        if (
          k !== 'id' &&
          typeof val === 'string' &&
          (isSketchReference(val) || f.entities.some((e) => e.id === val))
        )
          selectedIds.push(val);
    for (const id of u.highlightEntities ?? []) selectedIds.push(id);
    for (const id of u.highlightConstraints ?? []) {
      const k = f.constraints.find((x) => x.id === id);
      if (k)
        for (const [key, val] of Object.entries(k))
          if (key !== 'id' && typeof val === 'string') selectedIds.push(val);
    }
    const selected = selectedIds.map(item).filter((x): x is HighlightItem => !!x);
    // Model edges / a face picked for Convert entities.
    for (const p of u.edit?.model ?? [])
      selected.push({ bodyId: p.bodyId, kind: p.kind, index: p.index });
    const hover = u.hoverEntity ? item(u.hoverEntity) : null;
    v.setHighlights({ selected, preselected: hover ? [hover] : [] });
  }

  /** World position of a sketch point (for HTML overlays). */
  world(p: Vec2) {
    const frame = this.ui()?.frame;
    return frame ? toWorld(frame, p) : null;
  }
}
