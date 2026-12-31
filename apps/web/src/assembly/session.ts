/**
 * An open assembly (M6 6.3, ADR-112): what the app shows and edits instead of a part. The document
 * holds the components and mates; this keeps the shapes, the solved placements, the selection and
 * the tool in progress, and draws them. Lazy chunk: a project without assemblies never loads it.
 */

import type {
  Assembly,
  AssemblyProblem,
  AssemblyViewport,
  Command,
  EntityRef,
  Expr,
  Frame,
  Id,
  Instance,
  InstancePoses,
  InstanceSource,
  Marker,
  Mate,
  MateConnector,
  MateType,
  PartProperties,
  PickHit,
  PickKind,
  Vec3,
  WrenDoc,
} from '@wren-cad/contracts';
import {
  type AssemblyLeaf,
  type AssemblyMotion,
  AssemblySolver,
  assemblyProblems,
  composeFrames,
  easiestFit,
  findAssembly,
  framePoint,
  IDENTITY_FRAME,
  instanceSource,
  invertFrame,
  type MateResult,
  mateUses,
  nextInstanceName,
  nextMateName,
  type PartsListLevel,
  type PartsListRow,
  partsList,
  partsListCsv,
  partsListRowOf,
  type SolvedAssembly,
  safeFileName,
  ulid,
} from '@wren-cad/document';
import type { AssemblyToolId, AttentionSentence } from '@wren-cad/ui';
import { downloadFile } from '../app/download';
import { type Observable, observable } from '../app/observable';
import type { Workbench } from '../app/workbench';
import type { PartRecord } from '../doc/part-record';
import { type Bounds, type FaceInfo, faceInfo, unionBounds } from '../model/faces';
import { partWithFeature } from '../model/parts';
import { type ResolvedPick, resolvePick, toleranceFor } from '../selection/pick';
import { Exploded, type PointerRay } from './explode';
import { freeSide, inFrameOf } from './fit';
import { corners, dragPlane, hitOfRef, placedBounds, refOfHit } from './geometry';
import { type AssemblyWeight, weigh } from './mass';
import { mateLabel, names, PICKS } from './mate-words';
import { baseName, Repeat, type RepeatTool } from './repeat';
import { AssemblyShapes, brokenOf, meshIn, type PartShape, shapeId } from './shapes';
import { partTrouble, whyLost } from './why';

export type MateSide = 'a' | 'b';

/** What `startTool` starts: a mate by its type. */
export type AssemblyStart = AssemblyToolId;

export type AssemblyTool =
  | { kind: 'insert' }
  /** Two picks: what moves, then where it goes. */
  | { kind: 'mate'; type: MateType; first: MateConnector | null }
  /** Another entity for one side of a mate. */
  | { kind: 'repick'; mateId: Id; side: MateSide }
  /**
   * An exploded view is shown. `viewId`: the document has it from its first step on. `amount`:
   * 0 = together, 1 = apart.
   */
  | { kind: 'explode'; viewId: Id; amount: number }
  /** Holes are chosen that get a copy of a component. */
  | RepeatTool
  /** The parts list is open. `row`, `over`: whose components are marked in the view. */
  | { kind: 'partsList'; level: PartsListLevel; row: string | null; over: string | null };

export interface AssemblyView {
  /** Selected components, in the order they were picked. */
  selected: readonly Id[];
  /** The mate being looked at or edited; never together with components. */
  mateId: Id | null;
  /**
   * `mateId` was just made, until Done or Esc or something else is done. Changes of it belong to the
   * step with this key, the one that made it, and Esc takes all of that back.
   */
  making: string | null;
  tool: AssemblyTool | null;
  hover: Id | null;
  dragging: boolean;
  /** Counts up whenever shapes arrive or the assembly is solved again. */
  revision: number;
}

/** `undefined` takes a value away: the part's own colour, its Default configuration. */
type InstancePatch = { [K in keyof Omit<Instance, 'id'>]?: Instance[K] | undefined };

/** What a component's row says about it. */
export interface InstanceStatus {
  state: 'ok' | 'building' | 'attention';
  message?: string;
  /** `message` as a sentence that names the feature to look at. */
  cause?: AttentionSentence;
}

const IDLE: AssemblyView = {
  selected: [],
  mateId: null,
  making: null,
  tool: null,
  hover: null,
  dragging: false,
  revision: 0,
};

const MARKERS = 'assembly:connector';
const TRAILS = 'assembly:explode';
/** Past this many px a press on a component is a drag, not a click. */
const DRAG_PX = 5;

const plus = (a: Vec3, b: Vec3, k: number): Vec3 => [
  a[0] + b[0] * k,
  a[1] + b[1] * k,
  a[2] + b[2] * k,
];

interface Drag {
  pointerId: number;
  /** Client px of the press, and the point of the component under it. */
  x: number;
  y: number;
  plane: ReturnType<typeof dragPlane>;
  from: readonly [number, number];
  grab: Vec3;
  /** The component that was pressed. */
  id: Id;
  /** Set once the press has become a drag. */
  motion: AssemblyMotion | null;
  /** Where what moves is now; null before the first move. */
  poses: InstancePoses | null;
}

const HELD = 'It is held in place';

const NOUN: Partial<Record<EntityRef['kind'], string>> = {
  face: 'Face',
  edge: 'Edge',
  vertex: 'Vertex',
};

const ORIGIN_LABEL: Record<string, string> = {
  'origin:O': 'Origin',
  'origin:X': 'X axis',
  'origin:Y': 'Y axis',
  'origin:Z': 'Z axis',
  'origin:XY': 'Top plane',
  'origin:XZ': 'Front plane',
  'origin:YZ': 'Right plane',
};

/** Where a fastened component goes when nothing on another one is picked. */
export const ASSEMBLY_ORIGIN: MateConnector = { ref: { name: 'origin:O', kind: 'vertex' } };

export class AssemblySession {
  readonly view: Observable<AssemblyView> = observable(IDLE);
  readonly shapes: AssemblyShapes;
  private solver: AssemblySolver;
  /** The parts where they are solved, and where they are shown: elsewhere in an exploded view. */
  private placed: readonly AssemblyLeaf[] = [];
  private leaves: readonly AssemblyLeaf[] = [];
  readonly exploded = new Exploded(this);
  readonly repeater = new Repeat(this);
  private problems: readonly AssemblyProblem[] = [];
  /** Shapes the viewport has, by id: what they were made of. */
  private readonly drawn = new Map<string, { record: PartRecord; color: string | undefined }>();
  private drag: Drag | null = null;
  private inserting: Promise<unknown> = Promise.resolve();
  /** The view is framed when the first shape arrives. */
  private fitPending = true;
  /** The tool a repeat starts again. */
  private lastTool: AssemblyStart = 'insert';

  constructor(
    private readonly wb: Workbench,
    readonly id: Id,
  ) {
    this.shapes = new AssemblyShapes(wb, () => this.sync());
    this.solver = new AssemblySolver(wb.doc, this.shapes.geometryOf);
  }

  // ------------------------------------------------------------------ what it is

  get assembly(): Assembly | null {
    return findAssembly(this.wb.doc, this.id) ?? null;
  }

  get doc(): WrenDoc {
    return this.wb.doc;
  }

  /** What a bare length means in this document. */
  get units(): WrenDoc['units']['length'] {
    return this.wb.doc.units.length;
  }

  get solved(): SolvedAssembly {
    return this.solver.solve(this.id);
  }

  instance(id: Id | null | undefined): Instance | null {
    return this.assembly?.instances.find((i) => i.id === id) ?? null;
  }

  mate(id: Id | null | undefined): Mate | null {
    return this.assembly?.mates.find((m) => m.id === id) ?? null;
  }

  mateResult(id: Id): MateResult {
    const problem = this.problems.find((p) => p.mateId === id);
    if (problem) return { state: 'unresolved', reason: problem.message };
    return this.solved.mates.get(id) ?? { state: 'pending' };
  }

  status(id: Id): InstanceStatus {
    const problem = this.problems.find((p) => p.instanceId === id && p.mateId === undefined);
    if (problem) return { state: 'attention', message: problem.message };
    const shapes = this.leaves.filter((l) => l.path[0] === id).map((l) => this.shapes.get(l));
    const failed = shapes.find((s) => s?.state === 'failed');
    const cause = shapes.map((s) => s && partTrouble(this.wb.doc, s)).find((c) => c);
    if (cause && (!failed || brokenOf(failed).length > 0)) {
      return { state: 'attention', message: cause.text, cause };
    }
    if (failed) {
      const part = this.wb.doc.parts.find((p) => p.id === failed.partId)?.name ?? 'A part';
      return { state: 'attention', message: `${part}: ${failed.message}` };
    }
    return { state: shapes.some((s) => s?.state === 'building') ? 'building' : 'ok' };
  }

  /** Why the geometry of a mate is gone, as far as it is known. */
  whyLost(r: MateResult): AttentionSentence | null {
    if (!r.lost || !r.reason) return null;
    return whyLost(this.wb.doc, r.lost, r.reason, this.shapes.get(r.lost));
  }

  /** Opens the part that has a feature, with the feature. */
  openFeature(featureId: Id): void {
    const part = partWithFeature(this.wb.doc, featureId);
    if (part && this.wb.openPart(part.id)) this.wb.selectFeature(featureId);
  }

  /** What it weighs, where its parts are solved; of these components only when given. */
  weight(of?: readonly Id[]): AssemblyWeight {
    const leaves = of ? this.placed.filter((l) => of.includes(l.path[0] as Id)) : this.placed;
    return weigh(this.wb.doc, leaves, (l) => this.shapes.get(l));
  }

  /** "Pin 1", "Pin 1 and Pin 2", "Pin 1, Pin 2 and 3 more". */
  namesOf(ids: readonly Id[]): string {
    return names(ids.map((id) => this.instance(id)?.name ?? 'a deleted component'));
  }

  /** The part being built now, for the status line. */
  building(): string | null {
    const s = this.shapes.all().find((x) => x.state === 'building');
    return s ? (this.wb.doc.parts.find((p) => p.id === s.partId)?.name ?? null) : null;
  }

  /** "Face of Bracket 1", "Origin". */
  labelOf(k: MateConnector): string {
    const { path, name, kind } = k.ref;
    if (!path) return ORIGIN_LABEL[name] ?? 'Origin';
    const names: string[] = [];
    let level = this.assembly;
    for (const id of path) {
      const i = level?.instances.find((x) => x.id === id);
      if (!i) return `${NOUN[kind] ?? 'Geometry'} of a deleted component`;
      names.push(i.name);
      level =
        i.of.kind === 'assembly' ? (findAssembly(this.wb.doc, i.of.assemblyId) ?? null) : null;
    }
    return `${ORIGIN_LABEL[name] ?? NOUN[kind] ?? 'Geometry'} of ${names.join(' › ')}`;
  }

  /** The label of a pick ("Which one?", the section's face). */
  labelOfHit(hit: PickHit): string {
    const kind = hit.kind === 'edge' || hit.kind === 'vertex' ? hit.kind : 'face';
    return this.labelOf({ ref: { name: '', kind, ...(hit.path ? { path: hit.path } : {}) } });
  }

  // ------------------------------------------------------------------ life

  enter(): void {
    this.sync();
  }

  onDocChange(): void {
    // Whatever changed, a drag started from something else.
    if (this.drag) this.endDrag(false);
    this.exploded.release(false);
    const has = (id: Id) => this.instance(id) !== null;
    const { selected, mateId, making, tool, hover } = this.view.get();
    this.patch({
      selected: selected.filter(has),
      mateId: this.mate(mateId) ? mateId : null,
      making: making !== null && this.wb.store.isLast(making) ? making : null,
      hover: hover !== null && has(hover) ? hover : null,
      tool: this.stillValid(tool),
    });
    this.sync();
  }

  private stillValid(tool: AssemblyTool | null): AssemblyTool | null {
    if (tool?.kind === 'repick') return this.mate(tool.mateId) ? tool : null;
    if (tool?.kind === 'repeat')
      return this.instance(tool.instanceId) && this.mate(tool.mateId) ? tool : null;
    const path = tool?.kind === 'mate' ? tool.first?.ref.path : undefined;
    if (tool?.kind === 'mate' && path && !this.instance(path[0])) return { ...tool, first: null };
    return tool;
  }

  attachViewport(): void {
    this.drawn.clear();
    this.fitPending = true;
    this.sync();
  }

  dispose(): void {
    this.drag = null;
    this.shapes.dispose();
    const v = this.viewport;
    if (!v) return;
    v.setInstances([]);
    for (const id of this.drawn.keys()) v.setShape(id, null);
    v.setInstanceHighlights({ selected: [], preselected: [] });
    v.setHighlights({ selected: [], preselected: [] });
    v.setMarkers(MARKERS, null);
    v.setMarkers(TRAILS, null);
  }

  private get viewport(): AssemblyViewport | null {
    return this.wb.viewport as AssemblyViewport | null;
  }

  private patch(patch: Partial<AssemblyView>): void {
    const before = this.exploded.open;
    const copies = this.repeater.open;
    this.view.set((v) => {
      const stays = patch.mateId === undefined || patch.mateId === v.mateId;
      return { ...v, making: stays ? v.making : null, ...patch };
    });
    if (this.exploded.open !== before) this.refreshShown();
    if (this.repeater.open !== copies) {
      this.draw();
      this.pushHighlights();
    }
  }

  /** @internal */
  setTool(tool: AssemblyTool): void {
    this.patch({ tool });
    this.wb.syncSection();
  }

  /** Starts a tool that has its own panel. @internal */
  openTool(tool: AssemblyTool): void {
    this.patch({ tool, selected: [], mateId: null, hover: null });
    this.pushHighlights();
    this.reveal();
  }

  /** @internal */
  say(text: string): void {
    this.wb.toast(text, 'info');
  }

  /** Puts the parts where the exploded view has them now, with no rebuild. */
  refreshShown(): void {
    this.leaves = this.exploded.place(this.placed);
    const v = this.viewport;
    v?.placeInstances(this.leaves.map((l) => ({ path: l.path, placement: l.frame })));
    this.markTrails();
  }

  /** Of each component where it is solved, for as long as `placed` holds. */
  private middles = new Map<Id, Vec3 | null>();

  private middleOf(id: Id): Vec3 | null {
    const known = this.middles.get(id);
    if (known !== undefined) return known;
    const b = this.bounds(new Set([id]), this.placed);
    const middle = b && (b.min.map((n, k) => (n + (b.max[k] as number)) / 2) as Vec3);
    this.middles.set(id, middle);
    return middle;
  }

  private markTrails(): void {
    const lines = this.exploded.trails((id) => this.middleOf(id));
    this.viewport?.setMarkers(TRAILS, lines.length > 0 ? lines : null);
  }

  /** The document or the known shapes changed: solves again and shows it. */
  private sync(): void {
    const { doc } = this.wb;
    this.solver = new AssemblySolver(doc, this.shapes.geometryOf);
    this.placed = this.solver.leaves(this.id);
    this.problems = assemblyProblems(doc, this.id);
    if (this.shapes.follow(doc, this.placed)) {
      // Solved with the shape of a part as it was before this change: again, without it.
      this.solver = new AssemblySolver(doc, this.shapes.geometryOf);
      this.placed = this.solver.leaves(this.id);
    }
    this.leaves = this.exploded.place(this.placed);
    this.middles.clear();
    this.draw();
    this.markTrails();
    this.patch({ revision: this.view.get().revision + 1 });
    this.pushHighlights();
    this.wb.syncSection();
    // Last: it can change the document, which comes back here.
    if (!this.dragging) this.wb.placements.found(this.solver.unstored(this.id));
  }

  private draw(): void {
    const v = this.viewport;
    if (!v) return;
    const used = new Set<string>();
    for (const s of this.shapes.all()) {
      const id = shapeId(s);
      if (s.state === 'failed') continue;
      used.add(id);
      const { record } = s;
      if (!record) continue; // its part was edited: the last shape stays until the new one is here
      const part = this.wb.doc.parts.find((p) => p.id === s.partId);
      const color = part?.color ?? part?.material?.appearance;
      const had = this.drawn.get(id);
      if (had?.record === record && had.color === color) continue;
      this.drawn.set(id, { record, color });
      const look = color ? { color } : {};
      v.setShape(id, {
        bodies: record.bodies.map(({ id: bodyId, mesh }) => ({ bodyId, mesh, ...look })),
      });
    }
    v.setInstances(
      [...this.leaves, ...this.repeater.copies(this.placed)].map((l) => ({
        path: l.path,
        shape: shapeId(l),
        placement: l.frame,
        visible: l.visible,
        ...(l.color ? { color: l.color } : {}),
      })),
    );
    for (const id of [...this.drawn.keys()]) {
      if (used.has(id)) continue;
      this.drawn.delete(id);
      v.setShape(id, null);
    }
    this.frame(v);
    this.wb.syncGridStep();
  }

  /** Frames the assembly once, and again if what arrived later does not fit on the screen. */
  private frame(v: AssemblyViewport): void {
    const b = this.bounds();
    if (!b) return;
    if (this.fitPending) v.fitAll(false);
    else if (this.arriving && corners(b).some((p) => !v.worldToScreen(p).visible)) v.fitAll(true);
    this.fitPending = false;
    this.arriving = !this.shapes.settled;
  }
  private arriving = false;

  // ------------------------------------------------------------------ where things are

  shapeAt(path: readonly Id[] | undefined): PartShape | undefined {
    const leaf = this.leafAt(path);
    return leaf && this.shapes.get(leaf);
  }

  /** A part where it is solved, also while an exploded view shows it elsewhere. */
  placedAt(path: readonly Id[] | undefined): AssemblyLeaf | undefined {
    const key = path?.join('/');
    return this.placed.find((l) => l.path.join('/') === key);
  }

  onScreen(p: Vec3): { x: number; y: number; visible: boolean } | null {
    return this.viewport?.worldToScreen(p) ?? null;
  }

  private leafAt(path: readonly Id[] | undefined): AssemblyLeaf | undefined {
    const key = path?.join('/');
    return this.leaves.find((l) => l.path.join('/') === key);
  }

  /** The box of what is shown; of these components only when given. */
  bounds(of?: ReadonlySet<Id>, leaves = this.leaves): Bounds | null {
    const boxes: Bounds[] = [];
    for (const l of leaves) {
      if (!l.visible || (of && !of.has(l.path[0] as Id))) continue;
      const shape = this.shapes.get(l);
      if (shape?.state === 'failed') continue;
      for (const b of shape?.record?.bodies ?? []) boxes.push(placedBounds(b.mesh.bbox, l.frame));
    }
    return unionBounds(boxes);
  }

  /** The face of a pick, in the assembly's coordinates. */
  face(hit: PickHit): FaceInfo | null {
    const leaf = this.leafAt(hit.path);
    const mesh = leaf && meshIn(this.shapes.get(leaf), hit.bodyId);
    const f = mesh && faceInfo(mesh, hit.index);
    if (!f) return null;
    const centroid = framePoint(leaf.frame, f.centroid);
    const tip = framePoint(leaf.frame, [
      f.centroid[0] + f.normal[0],
      f.centroid[1] + f.normal[1],
      f.centroid[2] + f.normal[2],
    ]);
    const normal = tip.map((n, k) => n - (centroid[k] as number)) as Vec3;
    return { ...f, centroid, normal };
  }

  /** Double tap or double click: centres the component that was hit. */
  zoomTo(hit: PickHit): void {
    const b = hit.path && this.bounds(new Set([hit.path[0] as Id]));
    if (!b) return;
    const middle = b.min.map((n, k) => (n + (b.max[k] as number)) / 2) as Vec3;
    const size = Math.hypot(...b.max.map((n, k) => n - (b.min[k] as number)));
    this.viewport?.zoomTo(middle, Math.max(size / 4, 0.5), true);
  }

  /** The parts where they are drawn (tests). */
  shownLeaves(): readonly AssemblyLeaf[] {
    return this.leaves;
  }

  /** Something is on screen (the library's picture of the project). */
  get shown(): boolean {
    return this.bounds() !== null;
  }

  // ------------------------------------------------------------------ selection

  select(ids: readonly Id[]): void {
    const { tool } = this.view.get();
    const list =
      tool?.kind === 'partsList'
        ? { tool: { ...tool, row: null } }
        : tool?.kind === 'repeat'
          ? { tool: null }
          : {};
    this.patch({ selected: [...new Set(ids)], mateId: null, ...list });
    this.pushHighlights();
  }

  selectMate(id: Id | null): void {
    // Its panel would be behind that of an exploded view or the parts list.
    const { tool } = this.view.get();
    const panels: readonly unknown[] = ['explode', 'partsList', 'repeat'];
    const ends = id !== null && panels.includes(tool?.kind);
    this.patch({ mateId: id, selected: [], ...(ends ? { tool: null } : {}) });
    this.pushHighlights();
    if (id !== null) this.wb.revealInspector(true);
  }

  setHover(id: Id | null): void {
    this.hoverHit = null;
    if (this.view.get().hover !== id) this.patch({ hover: id });
    this.pushHighlights();
  }
  /** While a side of a mate is picked: the face, edge or vertex under the pointer. */
  private hoverHit: PickHit | null = null;

  /** From the viewport; `null`: the pointer is over nothing. */
  hoverPick(hit: PickHit | null): void {
    const over = hit?.path?.[0] ?? null;
    const usable = hit && this.picksGeometry && this.connectorOf(hit) ? hit : null;
    this.hoverHit = usable;
    const next = this.picksGeometry || this.repeater.open ? null : over;
    if (this.view.get().hover !== next) this.patch({ hover: next });
    this.pushHighlights();
  }

  pushHighlights(): void {
    const v = this.viewport;
    if (!v) return;
    const { selected, hover, mateId, tool } = this.view.get();
    const list = tool?.kind === 'partsList' ? tool : null;
    const pathsOf = (row: string | null | undefined) =>
      row ? (this.partsRows().find((r) => r.id === row)?.paths ?? []) : [];
    v.setInstanceHighlights({
      selected: [
        ...selected.map((id) => [id]),
        ...pathsOf(list?.row),
        ...this.repeater.copies(this.placed).map((l) => l.path),
      ],
      preselected: [
        ...(hover === null || selected.includes(hover) ? [] : [[hover]]),
        ...(list?.over === list?.row ? [] : pathsOf(list?.over)),
      ],
    });
    const mate = this.mate(tool?.kind === 'repick' ? tool.mateId : mateId);
    const picked: MateConnector[] = [];
    if (tool?.kind === 'mate' && tool.first) picked.push(tool.first);
    if (mate && tool?.kind !== 'mate') {
      if (!(tool?.kind === 'repick' && tool.side === 'a')) picked.push(mate.a);
      if (!(tool?.kind === 'repick' && tool.side === 'b')) picked.push(mate.b);
    }
    const h = this.hoverHit;
    const over = h ? this.connectorOf(h) : null;
    v.setHighlights({
      selected: picked.flatMap((k) => {
        const { path } = k.ref;
        const at = path && hitOfRef(this.shapeAt(path), k.ref);
        return at ? [{ ...at, path }] : [];
      }),
      preselected: h?.path
        ? [{ bodyId: h.bodyId, path: h.path, kind: h.kind, index: h.index }]
        : [],
    });
    const markers = [
      ...[...picked, ...(over ? [over] : [])].flatMap((k) => this.axisMarker(k)),
      ...this.repeater.markers(),
    ];
    v.setMarkers(MARKERS, markers.length > 0 ? markers : null);
  }

  /** Where a side of a mate is and which way it points. */
  private axisMarker(k: MateConnector): Marker[] {
    const r = this.solver.connector(this.id, k);
    if (!r.ok) return [];
    const b = this.bounds();
    const size = b ? Math.hypot(...b.max.map((n, i) => n - (b.min[i] as number))) * 0.08 : 10;
    const f = r.value;
    const line = (to: Vec3): Marker => ({
      kind: 'line',
      points: [f.origin, framePoint(f, to)],
      tone: 'accent',
    });
    const origin: Marker = { kind: 'point', points: [f.origin], tone: 'accent' };
    return [origin, line([0, 0, size]), line([size / 2, 0, 0])];
  }

  // ------------------------------------------------------------------ picking

  /** Picks are faces, edges and vertices for a mate, not components. */
  get picksGeometry(): boolean {
    const kind = this.view.get().tool?.kind;
    return kind === 'mate' || kind === 'repick';
  }

  pickKinds(): PickKind[] {
    return this.picksGeometry ? ['face', 'edge', 'vertex'] : ['face'];
  }

  /** What a mate would take from a pick; null when it cannot use it. */
  private connectorOf(hit: PickHit): MateConnector | null {
    const ref = refOfHit(this.shapeAt(hit.path), hit);
    if (!ref || !this.solver.geometry(this.id, { ref })) return null;
    return ref.path?.[0] === this.otherSide()?.ref.path?.[0] ? null : { ref };
  }

  /** The side of the mate being made that is already there. */
  private otherSide(): MateConnector | null {
    const { tool } = this.view.get();
    if (tool?.kind === 'mate') return tool.first;
    if (tool?.kind !== 'repick') return null;
    return this.mate(tool.mateId)?.[tool.side === 'a' ? 'b' : 'a'] ?? null;
  }

  /**
   * What the pointer is on, for the hover and the click alike. While a side of a mate is picked,
   * what the mate can use wins over what it cannot: an edge of the component that moves, say, where
   * it lies against the edge it goes to.
   */
  resolve(hits: readonly PickHit[], pointerType: string): ResolvedPick {
    const able = this.picksGeometry ? hits.filter((h) => this.connectorOf(h)) : [];
    return resolvePick(able.length > 0 ? able : hits, { pointerType });
  }

  tap(x: number, y: number, pointerType: string, additive: boolean): void {
    const { wb } = this;
    const kinds = wb.pickKinds();
    if (this.repeater.open && !wb.ui.get().section.picking) {
      const { best } = resolvePick(wb.pickAt(x, y, pointerType, kinds), { pointerType });
      const spot = this.repeater.at(x, y, pointerType, best?.path);
      return void (spot && this.repeater.toggle(spot.name));
    }
    const { best, ties } = this.resolve(wb.pickAt(x, y, pointerType, kinds), pointerType);
    // Several faces of one component are no question when a component is wanted.
    const usable = this.picksGeometry ? ties.filter((h) => this.connectorOf(h)) : ties.slice(0, 1);
    if (usable.length > 1 && !wb.ui.get().section.picking) {
      const r = wb.canvas?.getBoundingClientRect();
      const at = { x: x + (r?.left ?? 0), y: y + (r?.top ?? 0) };
      wb.patchUi({ chooser: { ...at, hits: usable, additive } });
      return;
    }
    this.choose(usable[0] ?? best, additive);
  }

  choose(hit: PickHit | null, additive: boolean): void {
    if (this.wb.ui.get().section.picking) {
      if (hit?.kind === 'face') this.wb.sectionFromFace(hit);
      return;
    }
    if (this.picksGeometry) return void (hit && this.pickSide(hit));
    const id = hit?.path?.[0];
    const { selected, tool } = this.view.get();
    if (tool?.kind === 'partsList') return void this.pickRow(this.rowAt(hit?.path));
    if (id === undefined) {
      if (!additive) this.select([]);
      return;
    }
    if (!additive) return void this.select(selected.length === 1 && selected[0] === id ? [] : [id]);
    this.select(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  }

  /** A right click or long press: the menu is about what is under it. */
  selectForMenu(hit: PickHit): void {
    const id = hit.path?.[0];
    if (id === undefined || this.picksGeometry || this.view.get().selected.includes(id)) return;
    this.select([id]);
  }

  /** `window` takes what lies entirely inside, `crossing` what the box touches. */
  box(
    rect: { x0: number; y0: number; x1: number; y1: number; mode: 'window' | 'crossing' },
    mods: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ): void {
    const v = this.viewport;
    if (!v || this.repeater.open) return;
    const { mode, x0, y0, x1, y1 } = rect;
    let found: Id[];
    if (mode === 'crossing') {
      const hits = v.pickRect({ x0, y0, x1, y1 }, { mode, kinds: ['face'] });
      found = hits.flatMap((h) => h.path?.slice(0, 1) ?? []);
    } else {
      const inside = (p: Vec3) => {
        const s = v.worldToScreen(p);
        const within = (n: number, a: number, b: number) =>
          n >= Math.min(a, b) && n <= Math.max(a, b);
        return s.visible && within(s.x, x0, x1) && within(s.y, y0, y1);
      };
      found = (this.assembly?.instances ?? []).flatMap(({ id }) => {
        const b = this.bounds(new Set([id]));
        return b && corners(b).every(inside) ? [id] : [];
      });
    }
    const { selected } = this.view.get();
    if (mods.ctrlKey || mods.metaKey) {
      const flipped = found.filter((id) => !selected.includes(id));
      return void this.select([...selected.filter((id) => !found.includes(id)), ...flipped]);
    }
    this.select(mods.shiftKey ? [...selected, ...found] : found);
  }

  // ------------------------------------------------------------------ dragging

  get dragging(): boolean {
    return this.drag?.motion != null || this.exploded.dragging;
  }

  private get editable(): boolean {
    return this.wb.capabilities.get().editFeatures;
  }

  /**
   * A press on a component may become a drag of it. A finger drags only what is selected: it orbits
   * otherwise. True: the press is not the start of a box, nor the camera's.
   */
  press(e: PointerEvent): boolean {
    if (this.drag || e.button !== 0 || !this.editable) return false;
    if (this.picksGeometry || this.repeater.open || this.wb.ui.get().section.picking) return false;
    const v = this.viewport;
    const { x, y } = this.wb.local(e);
    const tolerancePx = toleranceFor(e.pointerType);
    const hit = v?.pick(x, y, { kinds: ['face'], tolerancePx, all: false })[0];
    const id = hit?.path?.[0];
    if (!v || !hit || id === undefined) return false;
    const touch = e.pointerType === 'touch';
    if (touch && !this.view.get().selected.includes(id)) return false;
    const camera = (
      v as { getCameraState?: () => { position: Vec3; target: Vec3 } }
    ).getCameraState?.();
    if (!camera) return false;
    const plane = dragPlane(hit.point, camera.position, camera.target);
    const from = v.screenToPlane(x, y, plane);
    if (!from) return false;
    if (this.view.get().tool?.kind === 'explode') {
      const ray = this.rayOf(e, plane);
      if (!ray) return false;
      this.exploded.press(id, hit.point, ray);
    }
    this.drag = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      plane,
      from,
      grab: hit.point,
      id,
      motion: null,
      poses: null,
    };
    if (touch) e.stopPropagation(); // the camera would orbit with it
    (e.target as Element | null)?.setPointerCapture?.(e.pointerId);
    return true;
  }

  /** True while a component is being dragged. */
  move(e: PointerEvent): boolean {
    const d = this.drag;
    if (!d || d.pointerId !== e.pointerId) return false;
    if (this.view.get().tool?.kind === 'explode') return this.pull(d, e);
    if (!d.motion) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) <= DRAG_PX) return true;
      this.wb.endPenHold();
      d.motion = this.solver.motion(this.id, d.id, d.grab);
      if (!d.motion) {
        this.drag = null;
        this.wb.toast(this.heldBy(d.id) ?? HELD, 'info');
        return true;
      }
      this.hoverPick(null);
      this.patch({ dragging: true });
    }
    const ray = this.rayOf(e, d.plane);
    if (!ray) return true;
    // The point that was pressed goes with the pointer, also where they were not quite the same.
    const [u, w] = d.from;
    const { origin, x: ax, y: ay } = d.plane;
    const pressed = plus(plus(origin, ax, u), ay, w);
    d.poses = d.motion.to(plus(d.grab, plus(ray.at, pressed, -1), 1), ray.to);
    this.show(d.poses);
    return true;
  }

  /** What the pointer is on in a plane, and the way it looks from there. */
  private rayOf(e: PointerEvent, plane: Drag['plane']): PointerRay | null {
    const v = this.viewport;
    const { x, y } = this.wb.local(e);
    const at = v?.screenToPlane(x, y, plane);
    // The same pointer on a plane nearer to the eye: the two give the line it points along.
    const near = v?.screenToPlane(x, y, { ...plane, origin: plus(plane.origin, plane.z, 1) });
    if (!at || !near) return null;
    const on = (p: Vec3, u: number, w: number) => plus(plus(p, plane.x, u), plane.y, w);
    const line = on(plane.z, near[0] - at[0], near[1] - at[1]);
    const l = Math.hypot(...line);
    return { at: on(plane.origin, at[0], at[1]), to: [line[0] / l, line[1] / l, line[2] / l] };
  }

  /** A drag in an exploded view: takes the component out along an axis. */
  private pull(d: Drag, e: PointerEvent): true {
    const went = { x: e.clientX - d.x, y: e.clientY - d.y };
    if (!this.exploded.dragging && Math.hypot(went.x, went.y) <= DRAG_PX) return true;
    const v = this.viewport;
    const ray = this.rayOf(e, d.plane);
    if (!v || !ray) return true;
    if (!this.exploded.dragging) {
      this.wb.endPenHold();
      this.hoverPick(null);
    }
    const onScreen = (from: Vec3, to: Vec3) => {
      const [p, q] = [v.worldToScreen(from), v.worldToScreen(to)];
      return { x: q.x - p.x, y: q.y - p.y };
    };
    const b = this.bounds();
    const size = b ? Math.hypot(...plus(b.max, b.min, -1)) : 100;
    this.exploded.move(ray, went, onScreen, size);
    if (this.exploded.dragging !== this.view.get().dragging) this.patch({ dragging: true });
    return true;
  }

  /** Draws components somewhere else than where they are solved, for as long as a drag lasts. */
  private show(poses: InstancePoses): void {
    const { frames } = this.solved;
    const moved = this.leaves.flatMap(({ path, frame }) => {
      const [id, ...inner] = path;
      const to = id === undefined ? undefined : poses[id];
      const from = id === undefined ? undefined : frames.get(id);
      if (!to || !from) return [];
      const placement =
        inner.length === 0 ? to : composeFrames(to, composeFrames(invertFrame(from), frame));
      return [{ path, placement }];
    });
    this.viewport?.placeInstances(moved);
  }

  /** Why a component cannot move; null when it can. */
  heldBy(id: Id): string | null {
    const { solved } = this;
    const free = solved.freedomOf(id);
    const held = free ? !free.floating && free.turns + free.slides === 0 : solved.groupOf(id).fixed; // while a part is being built
    if (!held) return null;
    // The nearest thing that holds it, along the mates.
    const seen = [id];
    for (const at of seen) {
      const i = this.instance(at);
      if (i?.fixed && at === id) return `${i.name} is fixed in place`;
      if (i?.fixed) return `It is held by ${i.name}, which is fixed in place`;
      for (const m of this.assembly?.mates ?? []) {
        const sides = [m.a.ref.path?.[0], m.b.ref.path?.[0]];
        if (!sides.includes(at) || this.mateResult(m.id).state !== 'ok') continue;
        const other = sides[0] === at ? sides[1] : sides[0];
        if (other === undefined) {
          return m.type === 'fasten'
            ? 'It is fastened to the assembly’s origin'
            : 'Its mates to the assembly’s origin hold it';
        }
        if (!seen.includes(other)) seen.push(other);
      }
    }
    return HELD;
  }

  /** True when it ended a drag; a press that never moved is a click. */
  release(e: PointerEvent): boolean {
    if (this.drag?.pointerId !== e.pointerId) return false;
    return this.endDrag(true);
  }

  /** A second finger or a lost pointer: the component goes back. */
  dropDrag(pointerId?: number): void {
    if (pointerId === undefined || this.drag?.pointerId === pointerId) this.endDrag(false);
  }

  private endDrag(keep: boolean): boolean {
    const d = this.drag;
    this.drag = null;
    if (this.exploded.release(keep)) {
      this.patch({ dragging: false });
      this.wb.syncSection();
      return true;
    }
    if (!d?.motion) return false;
    this.patch({ dragging: false });
    const { poses } = d;
    if (!poses) return true;
    if (keep && this.edit([{ kind: 'placeInstances', assemblyId: this.id, poses }])) return true;
    const { frames } = this.solved;
    this.show(Object.fromEntries([...frames].filter(([id]) => id in poses)));
    return true;
  }

  // ------------------------------------------------------------------ edits

  /** One undo step. */
  edit(commands: readonly Command[], label?: string): boolean {
    const { wb } = this;
    const key = `assembly:${ulid()}`;
    wb.commit();
    for (const c of commands) {
      if (wb.apply(c, label, key)) continue;
      wb.cancelEdit(key);
      return false;
    }
    wb.commit();
    return true;
  }

  /**
   * The placements to store before something that holds components goes away, so that they stay
   * where they are seen: a stored one is only as new as the last drag or mate edit.
   */
  private settled(): Command[] {
    const poses: InstancePoses = {};
    for (const i of this.assembly?.instances ?? []) {
      const at = this.solved.frames.get(i.id);
      if (at && JSON.stringify(at) !== JSON.stringify(i.placement)) poses[i.id] = at;
    }
    const some = Object.keys(poses).length > 0;
    return some ? [{ kind: 'placeInstances', assemblyId: this.id, poses }] : [];
  }

  updateInstance(ids: readonly Id[], patch: InstancePatch, label?: string): void {
    const instances = (this.assembly?.instances ?? []).filter((i) => ids.includes(i.id));
    if (instances.length === 0) return;
    const next = instances.map((i) => {
      const { color, fixed, hidden, suppressed, configurationId, ...rest } = { ...i, ...patch };
      // Off is absent, as the document stores it.
      return {
        ...rest,
        ...(configurationId ? { configurationId } : {}),
        ...(color ? { color } : {}),
        ...(fixed ? { fixed } : {}),
        ...(hidden ? { hidden } : {}),
        ...(suppressed ? { suppressed } : {}),
      } as Instance;
    });
    const holds = patch.fixed !== undefined || patch.suppressed !== undefined;
    const before = holds ? this.settled() : [];
    // A pose stored in the same step counts: `next` must not put the old one back.
    const poses = before.flatMap((c) => (c.kind === 'placeInstances' ? [c.poses] : []))[0] ?? {};
    const placed = next.map((i) => ({ ...i, placement: poses[i.id] ?? i.placement }));
    this.edit(
      [...before, { kind: 'updateInstances', assemblyId: this.id, instances: placed }],
      label,
    );
  }

  rename(id: Id, name: string): void {
    const text = name.trim();
    if (text === '' || text === this.instance(id)?.name) return;
    this.updateInstance([id], { name: text }, `Rename ${this.instance(id)?.name}`);
  }

  remove(ids: readonly Id[]): void {
    if (ids.length === 0 || !this.editable) return;
    this.edit([
      ...this.settled(),
      { kind: 'removeInstances', assemblyId: this.id, instanceIds: [...ids] },
    ]);
  }

  /**
   * Copies of components, beside everything. What mates them to each other is copied with them; what
   * holds them to the rest is not, as it would put the copy where the original is.
   */
  duplicate(ids: readonly Id[]): void {
    const { assembly } = this;
    const originals = (assembly?.instances ?? []).filter((i) => ids.includes(i.id));
    if (!assembly || originals.length === 0 || !this.editable) return;
    const by = this.beside(this.bounds(new Set(ids), this.placed));
    const next = { instances: [...assembly.instances], mates: [...assembly.mates] };
    const copyOf = new Map<Id, Id>();
    for (const { fixed: _fixed, hidden: _hidden, ...i } of originals) {
      const { origin, ...way } = this.solved.frames.get(i.id) ?? i.placement;
      const id = ulid();
      copyOf.set(i.id, id);
      const name = nextInstanceName(next, baseName(i.name));
      next.instances.push({ ...i, id, name, placement: { ...way, origin: plus(origin, by, 1) } });
    }
    const other = (k: MateConnector): MateConnector | null => {
      const [first, ...inner] = k.ref.path ?? [];
      const copy = first === undefined ? undefined : copyOf.get(first);
      return copy ? { ...k, ref: { ...k.ref, path: [copy, ...inner] } } : null;
    };
    for (const m of assembly.mates) {
      const [a, b] = [other(m.a), other(m.b)];
      if (a && b) next.mates.push({ ...m, id: ulid(), name: nextMateName(next, m.type), a, b });
    }
    const instances = next.instances.slice(assembly.instances.length);
    const mates = next.mates.slice(assembly.mates.length);
    const what = originals.length === 1 ? originals[0]?.name : `${originals.length} components`;
    this.arriving = true;
    const done = this.edit(
      [
        { kind: 'addInstances', assemblyId: this.id, instances },
        ...mates.map((mate) => ({ kind: 'addMate', assemblyId: this.id, mate }) as const),
      ],
      `Duplicate ${what}`,
    );
    if (done) this.select([...copyOf.values()]);
  }

  /** Opens the part or sub-assembly a component shows. */
  openSource(id: Id): void {
    const of = this.instance(id)?.of;
    if (of?.kind === 'part') this.wb.openPart(of.partId);
    else if (of) void this.wb.openAssembly(of.assemblyId);
  }

  /** Moves a component to this place along one axis, with what has to go along. */
  moveTo(id: Id, axis: 0 | 1 | 2, value: number): void {
    this.place(this.solver.moveTo(this.id, id, axis, value), id);
  }

  /** Turns a component about an axis through its own origin, with what has to go along. */
  turn(id: Id, axis: 0 | 1 | 2, angle: number): void {
    this.place(this.solver.turn(this.id, id, axis, angle), id);
  }

  /** Moves what a mate leaves free to a value, once: nothing holds it there. */
  drive(mateId: Id, key: 'distance' | 'angle', value: number): void {
    const r = this.solver.drive(this.id, mateId, key, value);
    if (r.ok && this.isMaking(mateId)) {
      this.editMate(mateId, [{ kind: 'placeInstances', assemblyId: this.id, poses: r.value }]);
    } else this.place(r);
  }

  /** Stores where a typed value puts things, or says why it cannot be. */
  private place(r: ReturnType<AssemblySolver['moveTo']>, id?: Id): void {
    if (!r.ok) {
      const held = id === undefined ? null : this.heldBy(id);
      return void this.wb.toast(held ?? r.why.reason, 'info');
    }
    if (Object.keys(r.value).length === 0) return;
    this.edit([{ kind: 'placeInstances', assemblyId: this.id, poses: r.value }]);
  }

  // ------------------------------------------------------------------ insert

  /** Adds an instance, beside what is there; the first one is fixed at the origin. */
  insert(of: InstanceSource): Promise<void> {
    const run = async () => {
      const box = await this.boxOf(of);
      const { wb } = this;
      const a = this.assembly;
      const source = instanceSource(wb.doc, of);
      if (!a || !source || wb.assembly !== this) return;
      const first = a.instances.length === 0;
      const id = ulid();
      const instance: Instance = {
        id,
        name: nextInstanceName(a, source.name),
        of,
        placement: first ? IDENTITY_FRAME : { ...IDENTITY_FRAME, origin: this.beside(box) },
        ...(first ? { fixed: true } : {}),
      };
      if (first) this.fitPending = true;
      this.arriving = true;
      if (this.edit([{ kind: 'addInstances', assemblyId: a.id, instances: [instance] }]))
        this.select([id]);
    };
    this.inserting = this.inserting.then(run, run);
    return this.wb.track(this.inserting) as Promise<void>;
  }

  /** What is inserted, in its own coordinates; null while its shape is not known. */
  private async boxOf(of: InstanceSource): Promise<Bounds | null> {
    const { doc, records } = this.wb;
    const leaves: Pick<AssemblyLeaf, 'partId' | 'configurationId' | 'frame'>[] =
      of.kind === 'part'
        ? [{ partId: of.partId, configurationId: null, frame: IDENTITY_FRAME }]
        : this.solver.leaves(of.assemblyId, null);
    const boxes = await Promise.all(
      leaves.map(async ({ partId, configurationId, frame }) => {
        const r = await records.read(doc, partId, configurationId);
        return (r?.bodies ?? []).map((b) => placedBounds(b.mesh.bbox, frame));
      }),
    );
    return unionBounds(boxes.flat());
  }

  /** The origin that puts `box` to the right of everything, with some room between. */
  private beside(box: Bounds | null): Vec3 {
    const all = this.bounds();
    if (!all) return [0, 0, 0];
    const size = box ? Math.max(...box.max.map((n, k) => n - (box.min[k] as number))) : 0;
    const x = all.max[0] + Math.max(size * 0.25, 5) - (box?.min[0] ?? 0);
    return [Math.ceil(x), 0, 0];
  }

  // ------------------------------------------------------------------ mates

  startTool(kind: AssemblyStart): void {
    const looks = kind === 'explode' || kind === 'partsList';
    if (!this.editable && !looks) return;
    if (kind !== 'insert' && (this.assembly?.instances.length ?? 0) === 0) {
      this.wb.toast('Insert a component first', 'info');
      return;
    }
    this.lastTool = kind;
    if (kind === 'explode') {
      const first = this.assembly?.explodedViews?.[0];
      if (first || this.editable) this.openView(first?.id);
      else this.wb.toast('This assembly has no exploded view', 'info');
      return;
    }
    const tool: AssemblyTool =
      kind === 'insert'
        ? { kind }
        : kind === 'partsList'
          ? { kind, level: this.partsLevel, row: null, over: null }
          : { kind: 'mate', type: kind, first: null };
    this.patch({ tool, selected: [], mateId: null, hover: null });
    this.pushHighlights();
    if (kind === 'insert' || kind === 'partsList') this.reveal();
  }

  /** Shows the panel of a tool: the inspector, or the Assembly tab of a phone. */
  private reveal(): void {
    if (this.wb.review) this.wb.openSheet('history', true);
    else this.wb.revealInspector(true);
  }

  /** Shows an exploded view, all the way open; without an id a new one, which starts together. */
  openView(viewId: Id = ulid()): void {
    this.patch({
      tool: { kind: 'explode', viewId, amount: 1 },
      selected: [],
      mateId: null,
      hover: null,
    });
    this.pushHighlights();
    this.wb.syncSection();
    this.reveal();
    const [b, v] = [this.bounds(), this.viewport];
    if (b && v && corners(b).some((p) => !v.worldToScreen(p).visible)) v.fitAll(true);
  }

  repick(mateId: Id, side: MateSide): void {
    this.patch({ tool: { kind: 'repick', mateId, side }, selected: [], mateId, hover: null });
    this.pushHighlights();
  }

  repeat(): void {
    this.startTool(this.lastTool);
  }

  lastToolLabel(): string {
    const label = { insert: 'Insert', explode: 'Explode', partsList: 'Parts list' };
    const { lastTool } = this;
    return lastTool in label
      ? label[lastTool as keyof typeof label]
      : mateLabel({ type: lastTool as MateType });
  }

  endTool(): void {
    this.hoverHit = null;
    const was = this.exploded.open;
    this.patch({ tool: null });
    this.pushHighlights();
    if (was) this.wb.syncSection();
  }

  /** The Done button of a tool's panel. */
  leaveTool(): void {
    this.endTool();
    this.wb.restoreSheet();
  }

  // ------------------------------------------------------------------ parts list

  /** The level that was chosen last; it stays for as long as the assembly is open. */
  private partsLevel: PartsListLevel = 'top';

  partsRows(): PartsListRow[] {
    const { tool } = this.view.get();
    const level = tool?.kind === 'partsList' ? tool.level : this.partsLevel;
    return partsList(this.wb.doc, this.id, { level });
  }

  /** kg of one of a row; undefined while it is not known, or when some of it has no mass. */
  massOfRow(row: PartsListRow): number | undefined {
    const one = row.paths[0] ?? [];
    const leaves = this.placed.filter((l) => one.every((id, k) => l.path[k] === id));
    const w = weigh(this.wb.doc, leaves, (l) => this.shapes.get(l));
    const whole = !w.pending && w.noMaterial.length + w.unknown.length === 0;
    return whole ? w.mass?.mass : undefined;
  }

  setPartsLevel(level: PartsListLevel): void {
    this.partsLevel = level;
    this.setTool({ kind: 'partsList', level, row: null, over: null });
    this.pushHighlights();
  }

  /** The row a component is in. */
  private rowAt(path: readonly Id[] | undefined): string | null {
    return (path && partsListRowOf(this.partsRows(), path)?.row.id) ?? null;
  }

  /** Marks the components of a row in the view. */
  pickRow(row: string | null): void {
    const { tool } = this.view.get();
    if (tool?.kind !== 'partsList') return;
    this.patch({ tool: { ...tool, row, over: null }, selected: [], mateId: null });
    this.pushHighlights();
  }

  hoverRow(over: string | null): void {
    const { tool } = this.view.get();
    if (tool?.kind !== 'partsList' || tool.over === over) return;
    this.patch({ tool: { ...tool, over } });
    this.pushHighlights();
  }

  savePartsList(): void {
    const name = `${this.assembly?.name ?? 'Assembly'} parts list`;
    downloadFile({
      name: `${safeFileName(name)}.csv`,
      mime: 'text/csv',
      bytes: partsListCsv(this.partsRows(), (r) => this.massOfRow(r)),
    });
  }

  /** What a parts list says about this assembly when it is in another one. */
  setProperties(patch: PartProperties): void {
    const { assembly } = this;
    if (!assembly) return;
    const properties = { ...assembly.properties, ...patch };
    this.edit([{ kind: 'setAssemblyProperties', assemblyId: assembly.id, properties }]);
  }

  /** What the tool wants next. */
  prompt(): string | null {
    const { tool, making, mateId } = this.view.get();
    if (tool?.kind === 'explode') {
      if (!this.editable || this.exploded.view?.steps.length) return null;
      const touch = this.wb.capabilities.get().density === 'touch';
      return touch ? 'Tap a component, then drag it out' : 'Drag a component out of its place';
    }
    if (tool?.kind === 'repeat') {
      const touch = this.wb.capabilities.get().density === 'touch';
      return `${touch ? 'Tap' : 'Click'} a hole to add it or leave it out`;
    }
    if (tool?.kind === 'mate') return PICKS[tool.type][tool.first ? 1 : 0];
    if (!tool && making !== null) {
      const touch = this.wb.capabilities.get().density === 'touch';
      return `${this.mate(mateId)?.name}: flip or adjust it${touch ? '' : '. Esc takes it back'}`;
    }
    if (tool?.kind !== 'repick') return null;
    return `Pick a face, edge or vertex for ${this.mate(tool.mateId)?.name ?? 'the mate'}`;
  }

  private pickSide(hit: PickHit): void {
    const k = this.connectorOf(hit);
    if (k) return void this.takeSide(k);
    const own = hit.path?.[0] === this.otherSide()?.ref.path?.[0];
    const busy = this.shapeAt(hit.path)?.state !== 'ready';
    this.wb.toast(
      own
        ? 'Pick something on another component'
        : busy
          ? 'That part is still being built'
          : 'A mate can’t use that. Pick a flat or round face, a straight or round edge, or a vertex',
      'info',
    );
  }

  /** One side of the mate: a pick in the view, or the assembly's own origin. */
  takeSide(k: MateConnector): void {
    const { tool } = this.view.get();
    this.hoverHit = null;
    if (tool?.kind === 'repick') {
      const mate = this.mate(tool.mateId);
      if (mate && this.storeMate({ ...mate, [tool.side]: k })) this.endTool();
      return;
    }
    if (tool?.kind !== 'mate') return;
    if (!tool.first) {
      this.patch({ tool: { ...tool, first: k } });
      this.pushHighlights();
      return;
    }
    this.addMate(tool.type, tool.first, k);
  }

  /**
   * `a` goes to `b` at once, on the side its material allows and else the way that turns it least.
   * It can still be changed or taken back as a whole: `making`.
   */
  private addMate(type: MateType, a: MateConnector, b: MateConnector): void {
    const assembly = this.assembly;
    const [fa, fb] = [this.solver.connector(this.id, a), this.solver.connector(this.id, b)];
    if (!assembly || !fa.ok || !fb.ok) {
      const why = !fa.ok ? fa.why : !fb.ok ? fb.why : null;
      if (why) this.wb.toast(why.reason, 'info');
      return;
    }
    const side = mateUses(type).flip ? this.sideOf(type, [a, fa.value], [b, fb.value]) : undefined;
    const { flip, turns } = easiestFit(fa.value, fb.value, type, side);
    const mate: Mate = {
      id: ulid(),
      name: nextMateName(assembly, type),
      type,
      a,
      b,
      ...(flip ? { flip } : {}),
      ...(turns > 0 ? { offset: { angle: `${turns * 90} deg` } } : {}),
    };
    const r = this.solver.poseMate(this.id, mate);
    if (!r.ok) return void this.wb.toast(r.why.reason, 'info');
    const key = `mate:${mate.id}`;
    this.wb.commit();
    const command = { kind: 'addMate', assemblyId: this.id, mate, ...posesOf(r.value) } as const;
    if (!this.wb.apply(command, undefined, key)) return;
    this.wb.commit();
    this.patch({ tool: null });
    this.selectMate(mate.id);
    this.patch({ making: key });
  }

  /** `flip` when what was picked says it: two flat faces touch, and a screw goes into its hole. */
  private sideOf(
    type: MateType,
    ...sides: [[MateConnector, Frame], [MateConnector, Frame]]
  ): boolean | undefined {
    const [a, b] = sides.map(([k, place]) => {
      const geometry = this.solver.geometry(this.id, k);
      const bodies = this.placed
        .filter((l) => l.path[0] === k.ref.path?.[0])
        .flatMap((l) =>
          (this.shapes.get(l)?.record?.bodies ?? []).map((x) => inFrameOf(place, x.mesh, l.frame)),
        );
      return geometry && { geometry, bodies };
    });
    if (!a || !b) return undefined;
    if (a.geometry.kind === 'plane' && b.geometry.kind === 'plane') return true;
    const turns = (flip: boolean) => easiestFit(sides[0][1], sides[1][1], type, flip).turns;
    return freeSide(a, b, { flipped: turns(true), straight: turns(false) });
  }

  /** The mate that was just made and is still being looked at. */
  isMaking(id: Id): boolean {
    const { making, mateId } = this.view.get();
    return making !== null && mateId === id;
  }

  /** Enter: what is being made is made. False when nothing is. */
  confirm(): boolean {
    if (!this.repeater.open) return this.keepNew();
    this.repeater.place();
    return true;
  }

  /** Done: the new mate stays as it is. False when none is being made. */
  keepNew(): boolean {
    if (this.view.get().making === null) return false;
    this.select([]);
    this.wb.restoreSheet();
    return true;
  }

  /** Esc: the new mate goes, and the component is back where it was. */
  private takeBackMate(key: string): void {
    this.patch({ mateId: null });
    this.wb.store.takeBack(key);
    this.wb.restoreSheet();
  }

  /** A change of a mate, as one step; while the mate is being made it belongs to that. */
  private editMate(id: Id, commands: readonly Command[], label?: string): boolean {
    if (!this.isMaking(id)) return this.edit(commands, label);
    const name = commands.flatMap((c) => (c.kind === 'updateMate' ? [c.mate.name] : []))[0];
    for (const c of commands) this.wb.store.amend(c, name && `Add ${name}`);
    return true;
  }

  /** Stores a changed mate, and where that puts things; one that cannot hold says so itself. */
  private storeMate(mate: Mate, label?: string): boolean {
    const r = this.solver.poseMate(this.id, mate);
    const poses = r.ok ? posesOf(r.value) : {};
    const command = { kind: 'updateMate', assemblyId: this.id, mate, ...poses } as const;
    return this.editMate(mate.id, [command], label);
  }

  renameMate(id: Id, name: string): void {
    const mate = this.mate(id);
    const text = name.trim();
    if (!mate || text === '' || text === mate.name) return;
    const next = { ...mate, name: text };
    this.editMate(id, [{ kind: 'updateMate', assemblyId: this.id, mate: next }]);
  }

  /**
   * Another type between the same two sides. A value the new type does not hold goes away; a turn it
   * does hold starts at the quarter turn that is nearest to where the components are.
   */
  setMateType(id: Id, type: MateType): void {
    const { assembly } = this;
    const mate = this.mate(id);
    if (!assembly || !mate || mate.type === type) return;
    const uses = mateUses(type);
    const { flip, offset, ...rest } = mate;
    const { angle: about } = this.solved.measure(id);
    const turns = Math.round((about ?? 0) / (Math.PI / 2)) & 3;
    const angle = offset?.angle ?? (turns > 0 ? `${turns * 90} deg` : undefined);
    const held = {
      ...(uses.distance && offset?.distance ? { distance: offset.distance } : {}),
      ...(uses.angle && angle ? { angle } : {}),
    };
    // "Fasten 1" would be a lie; a name someone gave it stays.
    const own = new RegExp(`^${mateLabel(mate)} \\d+$`).test(mate.name);
    const next: Mate = {
      ...rest,
      type,
      name: own ? nextMateName(assembly, type) : mate.name,
      ...(uses.flip && flip ? { flip } : {}),
      ...(Object.keys(held).length > 0 ? { offset: held } : {}),
    };
    this.storeMate(next, `Change ${mate.name} to ${mateLabel(next)}`);
  }

  flipMate(id: Id): void {
    const mate = this.mate(id);
    if (!mate || !mateUses(mate.type).flip) return;
    const { flip, ...rest } = mate;
    this.storeMate(flip ? rest : { ...rest, flip: true }, `Flip ${mate.name}`);
  }

  /** `''` = none. */
  setOffset(id: Id, key: 'distance' | 'angle', expr: Expr): void {
    const mate = this.mate(id);
    if (!mate) return;
    const { offset, ...rest } = mate;
    const { [key]: _old, ...other } = offset ?? {};
    const next = expr.trim() === '' ? other : { ...other, [key]: expr };
    this.storeMate({ ...rest, ...(Object.keys(next).length > 0 ? { offset: next } : {}) });
  }

  suppressMate(id: Id, on: boolean): void {
    const mate = this.mate(id);
    if (!mate) return;
    const { suppressed: _was, ...rest } = mate;
    const label = `${on ? 'Suppress' : 'Unsuppress'} ${mate.name}`;
    if (!on) return void this.storeMate(rest, label);
    const next = { ...rest, suppressed: true };
    this.edit([...this.settled(), { kind: 'updateMate', assemblyId: this.id, mate: next }], label);
  }

  removeMates(ids: readonly Id[]): void {
    if (ids.length === 0 || !this.editable) return;
    this.edit([...this.settled(), { kind: 'removeMates', assemblyId: this.id, mateIds: [...ids] }]);
  }

  // ------------------------------------------------------------------ keys

  /** Delete or Backspace. In an exploded view it is about the view: the components go back. */
  deleteSelected(): void {
    const { selected, mateId } = this.view.get();
    if (this.exploded.open) return void (this.editable && this.exploded.putBack(selected));
    if (mateId !== null) this.removeMates([mateId]);
    else this.remove(selected);
  }

  /** Of the radial menu (`radial.ts`): about the selection, or a tool. */
  runAction(id: string): void {
    const { selected, mateId } = this.view.get();
    const one = this.instance(selected[0]);
    if (id === 'insert' || id === 'fasten' || id === 'revolute') this.startTool(id);
    else if (id === 'delete') mateId ? this.removeMates([mateId]) : this.remove(selected);
    else if (id === 'flip' && mateId) this.flipMate(mateId);
    else if (id === 'fix' && one) this.updateInstance(selected, { fixed: !one.fixed });
    else if (id === 'hide') this.updateInstance(selected, { hidden: true });
    else if (id === 'open' && one) this.openSource(one.id);
  }

  /** Esc: the innermost thing in progress; false when there is none. */
  cancel(): boolean {
    const { tool, selected, mateId, making } = this.view.get();
    const marked = selected.length > 0 || (tool?.kind === 'partsList' && tool.row !== null);
    if (this.dragging) this.endDrag(false);
    else if (making !== null && !tool) this.takeBackMate(making);
    else if (tool?.kind === 'mate' && tool.first) this.startTool(tool.type);
    else if (marked && (tool?.kind === 'explode' || tool?.kind === 'partsList')) this.select([]);
    else if (tool?.kind === 'repeat') {
      this.leaveTool();
      this.select([tool.instanceId]);
    } else if (tool) {
      if (tool.kind === 'mate' || tool.kind === 'repick') this.endTool();
      else this.leaveTool();
    } else if (selected.length > 0 || mateId !== null) {
      this.select([]);
      this.wb.restoreSheet();
    } else return false;
    return true;
  }

  /** Nothing is being read, built, weighed or inserted (tests). */
  async whenSettled(): Promise<void> {
    await this.inserting.catch(() => undefined);
    const busy = () =>
      !this.shapes.settled || this.shapes.all().some((s) => this.shapes.lacksMass(s));
    while (busy()) await new Promise((r) => setTimeout(r, 20));
  }
}

const posesOf = (poses: InstancePoses): { poses?: InstancePoses } =>
  Object.keys(poses).length > 0 ? { poses } : {};
