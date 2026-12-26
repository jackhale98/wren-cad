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
  type SolvedAssembly,
  ulid,
} from '@wren-cad/document';
import { type Observable, observable } from '../app/observable';
import type { Workbench } from '../app/workbench';
import type { PartRecord } from '../doc/part-record';
import { type Bounds, type FaceInfo, faceInfo, unionBounds } from '../model/faces';
import { resolvePick, toleranceFor } from '../selection/pick';
import { corners, dragPlane, hitOfRef, placedBounds, refOfHit } from './geometry';
import { mateLabel, PICKS } from './mate-words';
import { AssemblyShapes, meshIn, type PartShape, shapeId } from './shapes';

export type MateSide = 'a' | 'b';

/** What `startTool` starts: a mate by its type. */
export type AssemblyStart = 'insert' | MateType;

export type AssemblyTool =
  | { kind: 'insert' }
  /** Two picks: what moves, then where it goes. */
  | { kind: 'mate'; type: MateType; first: MateConnector | null }
  /** Another entity for one side of a mate. */
  | { kind: 'repick'; mateId: Id; side: MateSide };

export interface AssemblyView {
  /** Selected components, in the order they were picked. */
  selected: readonly Id[];
  /** The mate being looked at or edited; never together with components. */
  mateId: Id | null;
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
}

const IDLE: AssemblyView = {
  selected: [],
  mateId: null,
  tool: null,
  hover: null,
  dragging: false,
  revision: 0,
};

const MARKERS = 'assembly:connector';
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
  private leaves: readonly AssemblyLeaf[] = [];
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
    if (failed) {
      const part = this.wb.doc.parts.find((p) => p.id === failed.partId)?.name ?? 'A part';
      return { state: 'attention', message: `${part}: ${failed.message}` };
    }
    return { state: shapes.some((s) => s?.state === 'building') ? 'building' : 'ok' };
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
    if (this.drag) this.endDrag(false); // whatever changed, the drag started from something else
    const has = (id: Id) => this.instance(id) !== null;
    const { selected, mateId, tool, hover } = this.view.get();
    this.patch({
      selected: selected.filter(has),
      mateId: this.mate(mateId) ? mateId : null,
      hover: hover !== null && has(hover) ? hover : null,
      tool: this.stillValid(tool),
    });
    this.sync();
  }

  private stillValid(tool: AssemblyTool | null): AssemblyTool | null {
    if (tool?.kind === 'repick') return this.mate(tool.mateId) ? tool : null;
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
  }

  private get viewport(): AssemblyViewport | null {
    return this.wb.viewport as AssemblyViewport | null;
  }

  private patch(patch: Partial<AssemblyView>): void {
    this.view.set((v) => ({ ...v, ...patch }));
  }

  /** The document or the known shapes changed: solves again and shows it. */
  private sync(): void {
    const { doc } = this.wb;
    this.solver = new AssemblySolver(doc, this.shapes.geometryOf);
    this.leaves = this.solver.leaves(this.id);
    this.problems = assemblyProblems(doc, this.id);
    if (this.shapes.follow(doc, this.leaves)) {
      // Solved with the shape of a part as it was before this change: again, without it.
      this.solver = new AssemblySolver(doc, this.shapes.geometryOf);
      this.leaves = this.solver.leaves(this.id);
    }
    this.draw();
    this.patch({ revision: this.view.get().revision + 1 });
    this.pushHighlights();
    this.wb.syncSection();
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
      this.leaves.map((l) => ({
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

  private shapeAt(path: readonly Id[] | undefined): PartShape | undefined {
    const leaf = this.leafAt(path);
    return leaf && this.shapes.get(leaf);
  }

  private leafAt(path: readonly Id[] | undefined): AssemblyLeaf | undefined {
    const key = path?.join('/');
    return this.leaves.find((l) => l.path.join('/') === key);
  }

  /** The box of what is shown; of these components only when given. */
  bounds(of?: ReadonlySet<Id>): Bounds | null {
    const boxes: Bounds[] = [];
    for (const l of this.leaves) {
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

  /** Something is on screen (the library's picture of the project). */
  get shown(): boolean {
    return this.bounds() !== null;
  }

  // ------------------------------------------------------------------ selection

  select(ids: readonly Id[]): void {
    this.patch({ selected: [...new Set(ids)], mateId: null });
    this.pushHighlights();
  }

  selectMate(id: Id | null): void {
    this.patch({ mateId: id, selected: [] });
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
    const next = this.picksGeometry ? null : over;
    if (this.view.get().hover !== next) this.patch({ hover: next });
    this.pushHighlights();
  }

  pushHighlights(): void {
    const v = this.viewport;
    if (!v) return;
    const { selected, hover, mateId, tool } = this.view.get();
    v.setInstanceHighlights({
      selected: selected.map((id) => [id]),
      preselected: hover === null || selected.includes(hover) ? [] : [[hover]],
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
    const markers = [...picked, ...(over ? [over] : [])].flatMap((k) => this.axisMarker(k));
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
    return [line([0, 0, size]), line([size / 2, 0, 0])];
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

  tap(x: number, y: number, pointerType: string, additive: boolean): void {
    const { wb } = this;
    const kinds = wb.pickKinds();
    const { best, ties } = resolvePick(wb.pickAt(x, y, pointerType, kinds), { pointerType });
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
    const { selected } = this.view.get();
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
    if (!v) return;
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
    return this.drag?.motion != null;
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
    if (this.picksGeometry || this.wb.ui.get().section.picking) return false;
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
    const v = this.viewport;
    const { x, y } = this.wb.local(e);
    const { origin, x: ax, y: ay, z } = d.plane;
    const at = v?.screenToPlane(x, y, d.plane);
    // The same pointer on a plane nearer to the eye: the two give the line it points along.
    const near = v?.screenToPlane(x, y, { ...d.plane, origin: plus(origin, z, 1) });
    if (!at || !near) return true;
    const on = (p: Vec3, u: number, w: number) => plus(plus(p, ax, u), ay, w);
    const to = on(d.grab, at[0] - d.from[0], at[1] - d.from[1]);
    const line = on(z, near[0] - at[0], near[1] - at[1]);
    const l = Math.hypot(...line);
    d.poses = d.motion.to(to, [line[0] / l, line[1] / l, line[2] / l]);
    this.show(d.poses);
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
  private edit(commands: readonly Command[], label?: string): boolean {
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
    this.place(this.solver.drive(this.id, mateId, key, value));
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
    if (!this.editable) return;
    if (kind !== 'insert' && (this.assembly?.instances.length ?? 0) === 0) {
      this.wb.toast('Insert a component first', 'info');
      return;
    }
    this.lastTool = kind;
    const tool: AssemblyTool =
      kind === 'insert' ? { kind } : { kind: 'mate', type: kind, first: null };
    this.patch({ tool, selected: [], mateId: null, hover: null });
    this.pushHighlights();
    if (kind === 'insert') this.wb.revealInspector(true);
  }

  repick(mateId: Id, side: MateSide): void {
    this.patch({ tool: { kind: 'repick', mateId, side }, selected: [], mateId, hover: null });
    this.pushHighlights();
  }

  repeat(): void {
    this.startTool(this.lastTool);
  }

  lastToolLabel(): string {
    return this.lastTool === 'insert' ? 'Insert' : mateLabel({ type: this.lastTool });
  }

  endTool(): void {
    this.hoverHit = null;
    this.patch({ tool: null });
    this.pushHighlights();
  }

  /** What the tool wants next. */
  prompt(): string | null {
    const { tool } = this.view.get();
    if (tool?.kind === 'mate') return PICKS[tool.type][tool.first ? 1 : 0];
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

  /** `a` goes to `b`, the way that turns it least; the mate's own values change that later. */
  private addMate(type: MateType, a: MateConnector, b: MateConnector): void {
    const assembly = this.assembly;
    const [fa, fb] = [this.solver.connector(this.id, a), this.solver.connector(this.id, b)];
    if (!assembly || !fa.ok || !fb.ok) {
      const why = !fa.ok ? fa.why : !fb.ok ? fb.why : null;
      if (why) this.wb.toast(why.reason, 'info');
      return;
    }
    const flat = (k: MateConnector) => this.solver.geometry(this.id, k)?.kind === 'plane';
    const { flip, turns } = easiestFit(fa.value, fb.value, flat(a) && flat(b), type);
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
    const ok = this.edit([{ kind: 'addMate', assemblyId: this.id, mate, ...posesOf(r.value) }]);
    if (!ok) return;
    this.patch({ tool: null });
    this.selectMate(mate.id);
  }

  /** Stores a changed mate, and where that puts things; one that cannot hold says so itself. */
  private storeMate(mate: Mate, label?: string): boolean {
    const r = this.solver.poseMate(this.id, mate);
    const poses = r.ok ? posesOf(r.value) : {};
    return this.edit([{ kind: 'updateMate', assemblyId: this.id, mate, ...poses }], label);
  }

  renameMate(id: Id, name: string): void {
    const mate = this.mate(id);
    const text = name.trim();
    if (!mate || text === '' || text === mate.name) return;
    this.edit([{ kind: 'updateMate', assemblyId: this.id, mate: { ...mate, name: text } }]);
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

  /** Delete or Backspace. */
  deleteSelected(): void {
    const { selected, mateId } = this.view.get();
    if (mateId !== null) this.removeMates([mateId]);
    else this.remove(selected);
  }

  /** Of the radial menu (`radial.ts`): about the selection, or a tool. */
  runAction(id: string): void {
    const { selected, mateId } = this.view.get();
    const one = this.instance(selected[0]);
    if (id === 'insert' || id === 'fasten' || id === 'revolute') this.startTool(id);
    else if (id === 'delete') this.deleteSelected();
    else if (id === 'flip' && mateId) this.flipMate(mateId);
    else if (id === 'fix' && one) this.updateInstance(selected, { fixed: !one.fixed });
    else if (id === 'hide') this.updateInstance(selected, { hidden: true });
    else if (id === 'open' && one) this.openSource(one.id);
  }

  /** Esc: the innermost thing in progress; false when there is none. */
  cancel(): boolean {
    const { tool, selected, mateId } = this.view.get();
    if (this.dragging) this.endDrag(false);
    else if (tool?.kind === 'mate' && tool.first) this.startTool(tool.type);
    else if (tool) {
      this.endTool();
      if (tool.kind === 'insert') this.wb.restoreSheet();
    } else if (selected.length > 0 || mateId !== null) {
      this.select([]);
      this.wb.restoreSheet();
    } else return false;
    return true;
  }

  /** Nothing is being read, built or inserted (tests). */
  async whenSettled(): Promise<void> {
    await this.inserting.catch(() => undefined);
    while (!this.shapes.settled) await new Promise((r) => setTimeout(r, 20));
  }
}

const posesOf = (poses: InstancePoses): { poses?: InstancePoses } =>
  Object.keys(poses).length > 0 ? { poses } : {};
