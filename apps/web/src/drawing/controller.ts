/**
 * The drawing route's controller: opens a drawing, keeps its build current as the model, the
 * drawing and the regen change, and runs commands. It owns no document state: every edit is a
 * document command (one undo step), and everything shown is rebuilt from the document.
 */

import type {
  Command,
  Drawing,
  DrawingDefaults,
  DrawingSubject,
  DrawingView,
  Id,
  Sheet,
  WrenDoc,
} from '@wren-cad/contracts';
import type { SheetTransient, SheetTransientSpec } from '@wren-cad/ui/drawing';
import { type Observable, observable } from '../app/observable';
import type { Workbench } from '../app/workbench';
import { ensureDrawingSupport } from '../doc/drawing-support';
import type { Bounds } from '../model/faces';
import { withLastValues } from './adapters';
import type { AssemblySource } from './assembly-source';
import { ConfigDataSource, modelKey } from './config-data';
import { host } from './host';
import { endPlacing, placingKey } from './interact-place';
import { createDrawingKernel, type DrawingKernel } from './kernel';
import { drawingName, newDrawing, ratioExpr, suggestScale, usableArea } from './model';
import { removePlacement } from './ops-annot';
import { removeBalloon } from './ops-balloons';
import { removeMark } from './ops-marks';
import { removeSheetNote } from './ops-notes';
import { recallSheet } from './ops-sheets';
import { removeTable } from './ops-tables';
import { removeView } from './ops-views';
import {
  type AssemblyBuilt,
  type Built,
  type PartBuilt,
  type PipelineResult,
  runPipeline,
} from './pipeline';
import { type DrawingTool, type DrawingUiState, initialDrawingUi, type Selected } from './state';

/** How long the sheet must be left alone before the exact edges are computed. */
const REFINE_DELAY_MS = 400;

const NO_TRANSIENT: SheetTransient = { update() {}, end() {} };

/**
 * What a drawing reads from a regen view: where it came from, the model it is of (drawings
 * aside), whether it failed, and the part's mass (the title block shows it). Two views with the
 * same key build the same drawing. Exported for tests.
 */
export function regenInputKey(
  view: Workbench['regen'] extends Observable<infer V> ? V : never,
): string {
  if (!view) return 'none';
  const mass = host.summarizeMass(view.result.bodies)?.mass;
  return [
    view.source,
    modelKey(view.doc),
    view.result.partId,
    view.result.bodies.length,
    view.result.features.filter((f) => f.state !== 'ok').length,
    mass === undefined ? '' : String(mass),
  ].join('|');
}

export class DrawingController {
  readonly ui: Observable<DrawingUiState> = observable(initialDrawingUi);
  kernel: DrawingKernel;
  readonly source: ConfigDataSource;
  private assemblies: AssemblySource | null = null;
  private token = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private unsub: Array<() => void> = [];
  private toastSeq = 0;
  /** Resolves when the build for the current document has been delivered (tests). */
  private waiters: Array<() => void> = [];
  private building = false;
  private again = false;
  /** Quality of the next build: a model or drawing edit starts at draft. */
  private quality: 'draft' | 'exact' = 'draft';
  /** An export (or a test) is waiting for exact edges: the next builds are exact. */
  private exactRequested = false;
  private refineTimer: ReturnType<typeof setTimeout> | undefined;
  /** Builds delivered so far (tests and the drag perf probe: a drag must not rebuild). */
  builds = 0;
  /** The sheet viewer's drag previews (ADR-094); absent until the viewer mounts (and in tests). */
  viewer: { transient(spec: SheetTransientSpec): SheetTransient } | null = null;
  /** A drag is on: builds wait until it ends, so the sheet under the preview does not change. */
  private held = false;
  private deferred = false;
  /** What the drawing last read from the regen (`regenInputKey`). */
  private regenKey: string | undefined;

  constructor(
    readonly wb: Workbench,
    kernel: DrawingKernel = createDrawingKernel(),
  ) {
    this.kernel = kernel;
    this.source = new ConfigDataSource(wb, async (partId, slot) => {
      const port = wb.modeling?.port;
      if (!port?.shapeForDrawing) {
        return {
          ok: false,
          error: { code: 'INTERNAL', message: 'The geometry kernel is still loading.' },
        };
      }
      return port.shapeForDrawing(partId, slot);
    });
  }

  // ------------------------------------------------------------------ lifecycle

  start(): void {
    this.unsub.push(
      this.wb.subscribeDoc(() => {
        this.markStale();
        this.schedule();
      }),
    );
    // Only a regen that changes what the drawing reads rebuilds it. The regen view is set again
    // for every pass of the same model (coarse, fine, the deferred mass fetch, a drawing-only edit
    // regenerated with all cache hits); rebuilding on each one delivered a needless draft, and on
    // a slow machine one landed between a test's count and its press (CI, ADR-094 amendment
    // 2026-11-18).
    this.unsub.push(
      this.wb.regen.subscribe(() => {
        const key = regenInputKey(this.wb.regen.get());
        if (key === this.regenKey) return;
        this.regenKey = key;
        this.schedule();
      }),
    );
  }

  dispose(): void {
    for (const u of this.unsub) u();
    this.unsub = [];
    clearTimeout(this.timer);
    clearTimeout(this.refineTimer);
    this.held = false;
    this.token++;
    this.kernel.dispose();
  }

  /** Starts a drag preview on the sheet: nothing is written and nothing is rebuilt until release. */
  transient(spec: SheetTransientSpec): SheetTransient {
    return this.viewer?.transient(spec) ?? NO_TRANSIENT;
  }

  /** A drag begins: builds wait for it. */
  hold(): void {
    this.held = true;
  }

  /** A drag ended (committed or cancelled): a build that was waiting runs now. */
  resume(): void {
    this.held = false;
    if (this.deferred) {
      this.deferred = false;
      // The build the drag held back is made again at the quality it was asked for: a refinement
      // to exact edges must not fall back to the draft because a press came in meanwhile.
      this.schedule(0, this.quality === 'exact');
    }
  }

  patch(p: Partial<DrawingUiState>): void {
    this.ui.set((s) => ({ ...s, ...p }));
  }

  // ------------------------------------------------------------------ reading

  get doc() {
    return this.wb.doc;
  }

  drawing(): Drawing | undefined {
    const id = this.ui.get().drawingId;
    return id ? this.doc.drawings.find((d) => d.id === id) : undefined;
  }

  sheet(): Sheet | undefined {
    const d = this.drawing();
    const id = this.ui.get().sheetId;
    return d?.sheets.find((s) => s.id === id) ?? d?.sheets[0];
  }

  built(): Built | null {
    return this.ui.get().built;
  }

  /** Null for a drawing of an assembly: dimensions and annotations belong to a part. */
  partBuilt(): PartBuilt | null {
    const b = this.built();
    return b?.kind === 'part' ? b : null;
  }

  assemblyBuilt(): AssemblyBuilt | null {
    const b = this.built();
    return b?.kind === 'assembly' ? b : null;
  }

  /** What a new drawing shows: the open part as it is configured, or the open assembly. */
  subject(): { name: string; subject: DrawingSubject; configurationId?: Id } | null {
    const { part, doc } = this.wb;
    if (part) {
      const configurationId = part.activeConfigurationId;
      const subject = { kind: 'part' as const, partId: part.id };
      return { name: part.name, subject, ...(configurationId ? { configurationId } : {}) };
    }
    const open = this.wb.openAssemblyId.get();
    const a = doc.assemblies?.find((x) => x.id === open);
    return a ? { name: a.name, subject: { kind: 'assembly', assemblyId: a.id } } : null;
  }

  view(id: Id): DrawingView | undefined {
    return this.drawing()?.views.find((v) => v.id === id);
  }

  // ------------------------------------------------------------------ opening

  /** Opens a drawing of the document, or the first-drawing choice when there is none yet. */
  async open(drawingId: Id | null): Promise<void> {
    await ensureDrawingSupport();
    const doc = this.doc;
    const d = drawingId ? doc.drawings.find((x) => x.id === drawingId) : undefined;
    if (!d) {
      this.patch({
        phase: 'missing',
        error: 'This drawing is not in the document.',
        drawingId: null,
        sheetId: null,
        built: null,
        selected: null,
      });
      return;
    }
    this.patch({
      phase: 'drawing',
      drawingId: d.id,
      sheetId: recallSheet(d) ?? d.sheets[0]?.id ?? null,
      selected: null,
      tool: 'select',
      built: null,
      error: null,
      hint: null,
      importPlan: null,
      panel: 'inspector',
    });
    this.schedule(0);
  }

  /** A new drawing of what is open: straight away with the project's standard, else the choice first. */
  async openNew(): Promise<void> {
    await ensureDrawingSupport();
    if (this.doc.drawingDefaults) {
      await this.create();
      return;
    }
    this.patch({ phase: 'choose', drawingId: null, sheetId: null, built: null, selected: null });
  }

  /** Deletes the selection: a view (with what derives from it) or a placement (the annotation stays). */
  deleteSelected(): void {
    const sel = this.ui.get().selected;
    if (sel?.kind === 'view') removeView(this, sel.id);
    else if (sel?.kind === 'placement') removePlacement(this, sel.id);
    else if (sel?.kind === 'table') removeTable(this, sel.id);
    else if (sel?.kind === 'balloon') removeBalloon(this, sel.id);
    else if (sel?.kind === 'mark') removeMark(this, sel.id);
    else if (sel?.kind === 'note') removeSheetNote(this, sel.id);
  }

  /**
   * Creates a drawing of the open part or assembly with the project's standard and projection (D10: the
   * choice is explicit and remembered), a template and sheet from the standard, and a front view.
   */
  async create(defaults: DrawingDefaults | null = null): Promise<Id | null> {
    await ensureDrawingSupport();
    const wb = this.wb;
    const { doc } = wb;
    const shown = this.subject();
    if (!shown) {
      this.toast('There is no part to draw yet.', 'error');
      return null;
    }
    const chosen = defaults ?? doc.drawingDefaults;
    if (!chosen) {
      this.patch({ phase: 'choose' });
      return null;
    }
    const bounds = await this.boundsOfNew(shown.subject);
    if (!bounds) return null;
    const key = `drawing:new:${host.ulid()}`;
    if (!doc.drawingDefaults || defaults) {
      if (!wb.apply({ kind: 'setDrawingDefaults', defaults: chosen }, 'Set drawing standard', key))
        return null;
    }
    const id = host.ulid();
    const draft = newDrawing({
      id,
      sheetId: host.ulid(),
      name: drawingName(
        shown.name,
        doc.drawings.map((d) => d.name),
      ),
      subject: shown.subject,
      defaults: chosen,
      scale: 1,
      ...(shown.configurationId ? { configurationId: shown.configurationId } : {}),
    });
    const area = usableArea((draft.sheets[0] as Sheet).format, draft.template);
    const scale = suggestScale(bounds, area);
    // A front view to start from, placed so its top and side views fit under the projection.
    const w = (bounds.max[0] - bounds.min[0]) * scale;
    const h = (bounds.max[2] - bounds.min[2]) * scale;
    const x = area.min[0] + w / 2 + 8;
    const y = chosen.projection === 'first' ? area.max[1] - h / 2 - 8 : area.min[1] + h / 2 + 8;
    const sheet = { ...(draft.sheets[0] as Sheet), scale: ratioExpr(scale) };
    const drawing: Drawing = {
      ...draft,
      sheets: [sheet],
      views: [
        {
          id: host.ulid(),
          sheetId: sheet.id,
          kind: 'base',
          orientation: { kind: 'named', name: 'front' },
          layout: { kind: 'free', position: [x, y] },
        },
      ],
    };
    if (!wb.apply({ kind: 'addDrawing', drawing }, 'New drawing', key)) return null;
    wb.commit();
    await this.open(id);
    return id;
  }

  /**
   * The box of what a new drawing shows: its scale follows from it. An assembly's parts are made
   * ready for the drawing first, so this can take a while. Null: say nothing more, it cannot be.
   */
  private async boundsOfNew(subject: DrawingSubject): Promise<Bounds | null> {
    if (subject.kind === 'part') return this.regenBounds();
    const my = this.token;
    // The sheet's own screen, still empty, says what is being prepared.
    this.patch({ phase: 'drawing', drawingId: null, built: null, error: null });
    let message = 'The assembly kept changing while it was read. Try again.';
    try {
      const { source } = await this.assembly();
      for (let i = 0; i < 5; i++) {
        const r = await source.get(this.doc, subject.assemblyId, [null]);
        if (my !== this.token) return null; // the drawing was closed meanwhile
        if (r.ok) {
          const pose = r.data.pose(null);
          if (pose?.composition) return pose.bounds;
          message = 'No component of this assembly has anything to draw yet.';
          break;
        }
        if (r.reason !== 'pending') {
          message = r.message ?? message;
          break;
        }
      }
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    if (my === this.token) this.patch({ phase: 'missing', error: message });
    return null;
  }

  regenBounds(): Bounds {
    const r = this.wb.regen.get()?.result;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const b of r?.bodies ?? []) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k] as number, b.mesh.bbox.min[k] as number);
        max[k] = Math.max(max[k] as number, b.mesh.bbox.max[k] as number);
      }
    }
    return Number.isFinite(min[0]) ? { min, max } : { min: [0, 0, 0], max: [100, 100, 100] };
  }

  // ------------------------------------------------------------------ building

  /** What drawings of assemblies need, loaded with the first one. */
  private async assembly() {
    const m = await import('./pipeline-assembly').catch(() => null);
    if (!m) throw new Error('It could not be loaded. Check the connection and try again.');
    this.assemblies ??= new m.AssemblySource(this.wb, (progress) => this.patch({ progress }));
    return { run: m.runAssemblyPipeline, source: this.assemblies };
  }

  private async build(doc: WrenDoc, id: Id, quality: 'draft' | 'exact'): Promise<PipelineResult> {
    const d = doc.drawings.find((x) => x.id === id);
    if (d?.subject.kind !== 'assembly')
      return runPipeline(doc, id, this.source, this.kernel, quality);
    const { run, source } = await this.assembly();
    return run(doc, d, d.subject.assemblyId, source, this.kernel, quality);
  }

  /** Rebuilds soon (coalesced). */
  schedule(delay = 16, exact = false): void {
    if (!this.ui.get().drawingId) return;
    clearTimeout(this.timer);
    clearTimeout(this.refineTimer);
    this.quality = exact || this.exactRequested ? 'exact' : 'draft';
    this.timer = setTimeout(() => void this.refresh(), delay);
  }

  /**
   * Resolves when the edges on screen are the exact ones for the model as it is now (HLRBRep_Algo).
   * Export awaits this: a drawing is never exported from the draft.
   */
  async ensureExact(): Promise<void> {
    const have = () => {
      const b = this.ui.get().built;
      // Exact, of the model as it is and of the drawing as it is (an undo of a drawing edit
      // leaves the model's key alone but needs a build of its own).
      // Nothing queued either: a build already scheduled would replace it with a draft.
      return (
        b?.quality === 'exact' &&
        this.isCurrent() &&
        b.drawing === this.drawing() &&
        !this.timer &&
        !this.building &&
        !this.again &&
        !this.deferred
      );
    };
    if (have()) return;
    this.exactRequested = true;
    try {
      this.schedule(0, true);
      await this.settled();
    } finally {
      this.exactRequested = false;
    }
  }

  /** Resolves once the build for the document as it is now has been delivered (or failed). */
  settled(): Promise<void> {
    if (!this.building && !this.timer && !this.again && !this.deferred && !this.ui.get().pending) {
      return Promise.resolve();
    }
    return new Promise((r) => this.waiters.push(r));
  }

  private release(): void {
    if (this.building || this.again) return;
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  async refresh(): Promise<void> {
    this.timer = undefined;
    if (this.held) {
      this.deferred = true;
      return;
    }
    if (this.building) {
      this.again = true;
      return;
    }
    const id = this.ui.get().drawingId;
    if (!id) return;
    this.building = true;
    const my = ++this.token;
    const asked = this.quality;
    try {
      await ensureDrawingSupport();
      const doc = this.doc;
      const r = await this.build(doc, id, asked);
      if (my !== this.token) return;
      if (this.held) {
        // A drag began while this was being built: the sheet under its preview must not change.
        // The build is made again from the document as it is when the drag ends.
        this.deferred = true;
        return;
      }
      if (r.kind === 'ok') {
        // The doc may have changed while projections ran: build again from that.
        const stale = doc !== this.doc;
        this.builds++;
        this.ui.set((s) => ({
          ...s,
          built: withLastValues(r.built, s.built),
          pending: false,
          error: null,
          phase: 'drawing',
          // Kept while the document still has it: a build that started before a sheet was added
          // (or the route switched to it) must not send the route back to the first sheet.
          sheetId:
            s.sheetId &&
            (r.built.drawing.sheets.some((x) => x.id === s.sheetId) ||
              this.drawing()?.sheets.some((x) => x.id === s.sheetId))
              ? s.sheetId
              : (r.built.drawing.sheets[0]?.id ?? null),
        }));
        if (stale) this.again = true;
        if (asked === 'exact') this.patch({ refining: false });
        else if (r.built.quality === 'draft') {
          // Exact output follows when idle (any edit before then starts over at draft).
          this.patch({ refining: true });
          if (!stale) {
            this.refineTimer = setTimeout(() => this.schedule(0, true), REFINE_DELAY_MS);
          }
        }
      } else if (r.kind === 'pending') {
        // Keep showing the last build, marked as not current, and try again when the regen lands.
        this.ui.set((s) => ({ ...s, pending: s.built !== null }));
        // No regen follows for an assembly: its parts are built for the drawing.
        if (this.drawing()?.subject.kind === 'assembly') this.again = true;
      } else if (r.kind === 'missing') {
        this.ui.set((s) => ({ ...s, phase: 'missing', error: r.message, built: null }));
      } else {
        this.ui.set((s) => ({ ...s, error: r.message }));
      }
    } catch (e) {
      this.ui.set((s) => ({ ...s, error: e instanceof Error ? e.message : String(e) }));
    } finally {
      this.building = false;
      if (this.again) {
        this.again = false;
        this.schedule(0);
      } else this.release();
    }
  }

  // ------------------------------------------------------------------ commands

  /** Applies a document command as one undo step (or coalesced with `key`). */
  apply(command: Command, label: string, key?: string): boolean {
    // Another edit (the inspector's, say) leaves a dimension that is on the pointer where it is.
    const { placing } = this.ui.get();
    const joins = placing !== null && key === placingKey(placing);
    if (placing && !joins) endPlacing(this);
    // Placing a new dimension is part of making it: the step keeps its name.
    return this.wb.apply(command, joins ? undefined : label, key);
  }

  /** Reverts an uncommitted drag group: the state from before the drag, nothing in history. */
  cancelEdit(key: string): boolean {
    return this.wb.cancelEdit(key);
  }

  commit(): void {
    this.wb.commit();
  }

  select(selected: Selected): void {
    this.ui.set((s) => ({
      ...s,
      selected,
      panel: selected && s.panel !== 'attention' && s.panel !== 'import' ? 'inspector' : s.panel,
    }));
  }

  setTool(tool: DrawingTool): void {
    if (this.ui.get().placing) endPlacing(this);
    this.ui.set((s) => ({
      ...s,
      tool,
      hint: null,
      reattach: tool === 'reattach' ? s.reattach : null,
    }));
  }

  toast(text: string, tone: 'info' | 'error' = 'info'): void {
    const id = ++this.toastSeq;
    this.patch({ toast: { id, text, tone } });
    setTimeout(() => {
      if (this.ui.get().toast?.id === id) this.patch({ toast: null });
    }, 4500);
  }

  /**
   * A model edit has just been made: until its regen lands, what is on screen is not current and
   * is shown dimmed (a stale value is never shown as the model's, trap T1).
   */
  private markStale(): void {
    const b = this.ui.get().built;
    if (!b || this.ui.get().pending) return;
    if (b.kind === 'part') {
      const cfg = b.drawing.configurationId ?? null;
      if (cfg !== (this.wb.part?.activeConfigurationId ?? null)) return;
    }
    if (!this.isOfModel(b)) this.patch({ pending: true });
  }

  /** Whether `b` was made from the model as it is now. */
  private isOfModel(b: Built): boolean {
    const now = b.kind === 'part' ? this.wb.viewDoc() : this.wb.doc;
    return modelKey(b.doc) === modelKey(now);
  }

  /** Whether the model behind the last build is the model as it is now. */
  isCurrent(): boolean {
    const b = this.ui.get().built;
    return b !== null && !this.ui.get().pending && this.isOfModel(b);
  }
}
