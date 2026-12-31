import type {
  BodyDisplay,
  Frame,
  Id,
  InstanceShape,
  MeshBuffers,
  ViewportInstance,
} from '@wren-cad/contracts';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { attribute, floor, varying, vec3 } from 'three/tsl';
import {
  BufferAttribute,
  BufferGeometry,
  FrontSide,
  Group,
  InstancedBufferAttribute,
  InstancedInterleavedBuffer,
  InstancedMesh,
  InterleavedBufferAttribute,
  Matrix4,
  MeshBasicNodeMaterial,
  type MeshStandardNodeMaterial,
  type Object3D,
} from 'three/webgpu';
import { rebuildHighlights } from './adornments';
import {
  applyDisplay,
  createBodyMaterial,
  resolveBodyColor,
  sceneIsEmpty,
  sceneMoved,
  scheduleEnvironment,
  updateSceneBounds,
} from './bodies';
import { fitFirst } from './camera';
import { edgesToSegments, meshBuffersToGeometry } from './geometry';
import { NO_FACE } from './ids';
import { type CapSet, DEFAULT_BODY_COLOR_KEY, DEFAULT_DISPLAY, type IdSlot } from './internal';
import { makeFill, makeLines } from './overlays';
import { idAttributes } from './picking';
import {
  emptyPickData,
  frameMatrix,
  isWithin,
  type PickShape,
  type Placed,
  pathKey,
  transformBounds,
  writeSegments,
} from './placed';
import { requestRender } from './renderLoop';
import { disposeCap, ensureCap } from './sectionView';
import type { InstanceStats } from './types';
import type { ViewportImpl } from './viewport';

/** A body of a shape: the buffers every instance of it is drawn from. */
interface ShapeBody extends PickShape {
  bodyId: string;
  color: string | undefined;
  /** Edges as independent segments, in the part's coordinates. */
  segments: Float32Array;
}

interface Item {
  spec: ViewportInstance;
  toWorld: Matrix4;
  toLocal: Matrix4;
  /** One per body of the shape; empty while the shape is unknown. */
  placed: Placed[];
  /** Where it is drawn; empty while hidden. */
  slots: Array<{ batch: InstanceBatch; index: number }>;
}

interface Member {
  item: Item;
  placed: Placed;
}

/**
 * One body of a shape in one colour and opacity: a single draw call for the faces of all its members
 * and one for their edges. Has what a `BodyEntry` has as far as colours and section caps go.
 */
export interface InstanceBatch {
  group: Group;
  object: InstancedMesh;
  material: MeshStandardNodeMaterial;
  geometry: BufferGeometry;
  display: Required<BodyDisplay>;
  cap: CapSet | null;
  body: ShapeBody;
  members: Member[];
  /** The edges of all members in the scene's coordinates, so the bodies' line material draws them. */
  lines: LineSegments2 | null;
  edges: InstancedInterleavedBuffer | null;
  idMesh: InstancedMesh | null;
}

const sameFrame = (a: Frame, b: Frame): boolean =>
  (['origin', 'z', 'x'] as const).every((k) => a[k].every((n, i) => n === b[k][i]));

const sameMembers = (a: readonly Member[], b: readonly Member[]): boolean =>
  a.length === b.length && a.every((m, i) => m.placed === (b[i] as Member).placed);

const colorOf = (spec: ViewportInstance, body: ShapeBody): string =>
  spec.color ?? body.color ?? DEFAULT_BODY_COLOR_KEY;

/** Lines that draw `buffer` (6 floats per segment). Bounds are not computed: nothing culls them. */
function segmentGeometry(buffer: InstancedInterleavedBuffer): LineSegmentsGeometry {
  const g = new LineSegmentsGeometry();
  g.setAttribute('instanceStart', new InterleavedBufferAttribute(buffer, 3, 0));
  g.setAttribute('instanceEnd', new InterleavedBufferAttribute(buffer, 3, 3));
  g.instanceCount = buffer.count;
  return g;
}

/** Marks a part of the buffer for upload, in one range with what is already waiting. */
function widenUpdate(buffer: InstancedInterleavedBuffer, start: number, count: number): void {
  const waiting = buffer.updateRanges[0];
  const from = waiting ? Math.min(waiting.start, start) : start;
  const to = waiting ? Math.max(waiting.start + waiting.count, start + count) : start + count;
  buffer.clearUpdateRanges();
  buffer.addUpdateRange(from, to - from);
  buffer.needsUpdate = true;
}

let idMaterial: MeshBasicNodeMaterial | null = null;

/** Draws `idBase` (per instance) + `faceId` (per vertex) as the colour `decodeId` reads. */
function instanceIdMaterial(): MeshBasicNodeMaterial {
  if (!idMaterial) {
    // 24-bit whole numbers are exact in a 32-bit float, and so is dividing them by a power of two.
    const id = attribute<'float'>('idBase', 'float').add(attribute<'float'>('faceId', 'float'));
    const r = floor(id.div(65536));
    const g = floor(id.sub(r.mul(65536)).div(256));
    const b = id.sub(r.mul(65536)).sub(g.mul(256));
    idMaterial = new MeshBasicNodeMaterial({ side: FrontSide });
    idMaterial.colorNode = varying(vec3(r, g, b).div(255));
  }
  return idMaterial;
}

/** The parts of an assembly (M6, ADR-111): shapes, where they are, and how they are drawn. */
export class InstanceLayer {
  private readonly shapes = new Map<string, ShapeBody[]>();
  private items = new Map<string, Item>();
  private readonly batches = new Map<string, InstanceBatch>();
  private highlights: { selected: Id[][]; preselected: Id[][] } = { selected: [], preselected: [] };
  private batchBuilds = 0;
  /** Something moved since the floor was last put under the assembly. */
  private floorStale = false;

  constructor(private readonly vp: ViewportImpl) {}

  /** Nothing here has a shape. Hidden instances count, so showing one again does not fit the view. */
  get isEmpty(): boolean {
    for (const item of this.items.values()) if (item.placed.length > 0) return false;
    return true;
  }

  drawn(): Iterable<InstanceBatch> {
    return this.batches.values();
  }

  /** What is shown, one entry per body of each instance. */
  *placed(): Generator<Placed> {
    for (const item of this.items.values()) if (item.slots.length > 0) yield* item.placed;
  }

  find(path: readonly Id[], bodyId: string): Placed | null {
    const item = this.items.get(pathKey(path));
    if (!item || item.slots.length === 0) return null;
    return item.placed.find((p) => p.bodyId === bodyId) ?? null;
  }

  setShape(id: string, shape: InstanceShape | null): void {
    if (this.vp.disposed) return;
    const old = this.shapes.get(id);
    if (!shape && !old) return;
    const same = (b: ShapeBody, i: number) => {
      const next = shape?.bodies[i];
      return next?.mesh === b.buffers && next.bodyId === b.bodyId && next.color === b.color;
    };
    if (old && shape?.bodies.length === old.length && old.every(same)) return;
    if (shape) this.shapes.set(id, shape.bodies.map(shapeBody));
    else this.shapes.delete(id);
    const wasEmpty = sceneIsEmpty(this.vp);
    let used = false;
    for (const item of this.items.values()) {
      if (item.spec.shape !== id) continue;
      this.fill(item);
      used = true;
    }
    if (used) {
      this.regroup(new Set());
      this.changed(wasEmpty);
    }
    for (const b of old ?? []) b.geometry.dispose();
  }

  set(specs: readonly ViewportInstance[]): void {
    if (this.vp.disposed) return;
    const wasEmpty = sceneIsEmpty(this.vp);
    const before = this.items;
    const moved = new Set<Item>();
    this.items = new Map();
    for (const spec of specs) {
      const key = pathKey(spec.path);
      const old = before.get(key);
      const item: Item = old ?? {
        spec,
        toWorld: new Matrix4(),
        toLocal: new Matrix4(),
        placed: [],
        slots: [],
      };
      const reshaped = !old || old.spec.shape !== spec.shape;
      const shifted = !old || !sameFrame(old.spec.placement, spec.placement);
      item.spec = { ...spec, path: [...spec.path] };
      if (shifted) this.pose(item);
      if (reshaped) this.fill(item);
      else if (shifted) moved.add(item);
      this.items.set(key, item);
    }
    const same = this.regroup(moved) && moved.size === 0;
    if (!same || this.floorStale) this.changed(wasEmpty);
  }

  place(moved: ReadonlyArray<Pick<ViewportInstance, 'path' | 'placement'>>): void {
    if (this.vp.disposed) return;
    const items: Item[] = [];
    for (const { path, placement } of moved) {
      const item = this.items.get(pathKey(path));
      if (!item || sameFrame(item.spec.placement, placement)) continue;
      item.spec = { ...item.spec, placement };
      this.pose(item);
      items.push(item);
    }
    if (items.length === 0) return;
    this.write(items);
    this.floorStale = true;
    sceneMoved(this.vp);
    this.vp.viewVersion++;
    followHighlights(this.vp);
    requestRender(this.vp);
  }

  setHighlights(h: {
    selected: ReadonlyArray<readonly Id[]>;
    preselected: ReadonlyArray<readonly Id[]>;
  }): void {
    const copy = (list: ReadonlyArray<readonly Id[]>) => list.map((p) => [...p]);
    this.highlights = { selected: copy(h.selected), preselected: copy(h.preselected) };
    rebuildHighlights(this.vp);
    requestRender(this.vp);
  }

  /** Part of `rebuildHighlights`: whole instances, under the faces and edges highlighted alone. */
  addHighlights(
    which: 'selected' | 'preselected',
    fill: number,
    edge: string,
    order: number,
  ): void {
    const paths = this.highlights[which];
    if (paths.length === 0) return;
    for (const p of this.placed()) {
      if (!paths.some((above) => isWithin(p.path ?? [], above))) continue;
      const g = new BufferGeometry();
      g.setAttribute('position', p.shape.geometry.getAttribute('position'));
      g.setIndex(p.shape.geometry.index);
      addFollowing(this.vp, p, makeFill(g, this.vp.ui.accent, fill, false, order));
      const { segments } = p.shape as ShapeBody;
      if (segments.length === 0) continue;
      const style = { color: edge, width: 2, onTop: false, renderOrder: order };
      addFollowing(this.vp, p, makeLines(segments, style));
    }
  }

  /** The faces of every instance as consecutive ids from `base`; returns the next free id. */
  layOutIds(base: number, max: number, slots: IdSlot[]): number {
    let next = base;
    for (const batch of this.batches.values()) {
      const faces = batch.body.buffers.faceRanges.length / 2;
      const { members } = batch;
      const total = faces * members.length;
      if (batch.idMesh) batch.idMesh.visible = false;
      if (faces === 0) continue;
      if (next + total <= max) {
        const mesh = this.idMeshOf(batch);
        const bases = mesh.geometry.getAttribute('idBase') as InstancedBufferAttribute;
        // 0 is the background, so a face's id is one more than its place in the list.
        if (bases.getX(0) !== next + 1) {
          for (let i = 0; i < members.length; i++) bases.setX(i, next + 1 + i * faces);
          bases.needsUpdate = true;
        }
        mesh.visible = true;
        slots.push({
          base: next,
          faces,
          count: members.length,
          at: (i) => (members[i] as Member).placed,
        });
      }
      next += total;
    }
    return next;
  }

  stats(): InstanceStats {
    let triangles = 0;
    let shown = 0;
    for (const b of this.batches.values()) triangles += b.body.triangles * b.members.length;
    for (const item of this.items.values()) if (item.slots.length > 0) shown++;
    return {
      instances: this.items.size,
      shown,
      shapes: this.shapes.size,
      batches: this.batches.size,
      batchBuilds: this.batchBuilds,
      triangles,
    };
  }

  dispose(): void {
    for (const b of this.batches.values()) this.disposeBatch(b);
    this.batches.clear();
    this.items.clear();
    for (const bodies of this.shapes.values()) for (const b of bodies) b.geometry.dispose();
    this.shapes.clear();
  }

  private changed(wasEmpty: boolean): void {
    const vp = this.vp;
    this.floorStale = false;
    updateSceneBounds(vp);
    vp.viewVersion++;
    if (wasEmpty && !this.isEmpty) {
      queueMicrotask(() => scheduleEnvironment(vp));
      fitFirst(vp);
    }
    rebuildHighlights(vp);
    requestRender(vp);
  }

  private pose(item: Item): void {
    frameMatrix(item.spec.placement, item.toWorld);
    item.toLocal.copy(item.toWorld).invert();
    for (const p of item.placed) p.bounds = transformBounds(item.toWorld, p.shape.buffers.bbox);
  }

  private fill(item: Item): void {
    item.placed = (this.shapes.get(item.spec.shape) ?? []).map((shape) => ({
      bodyId: shape.bodyId,
      path: item.spec.path,
      shape,
      bounds: transformBounds(item.toWorld, shape.buffers.bbox),
      toWorld: item.toWorld,
      toLocal: item.toLocal,
    }));
  }

  /**
   * Sorts what is visible into batches; only batches whose members changed are built again. Returns
   * whether the batches are the ones there were.
   */
  private regroup(moved: ReadonlySet<Item>): boolean {
    let same = true;
    const want = new Map<
      string,
      { body: ShapeBody; display: typeof DEFAULT_DISPLAY; members: Member[] }
    >();
    for (const item of this.items.values()) {
      item.slots = [];
      if (item.spec.visible === false) continue;
      item.placed.forEach((placed, i) => {
        const body = placed.shape as ShapeBody;
        const color = colorOf(item.spec, body);
        const opacity = item.spec.opacity ?? 1;
        const key = JSON.stringify([item.spec.shape, i, color, opacity]);
        const group = want.get(key);
        if (group) group.members.push({ item, placed });
        else {
          const display = { ...DEFAULT_DISPLAY, color, opacity };
          want.set(key, { body, display, members: [{ item, placed }] });
        }
      });
    }
    for (const [key, batch] of this.batches) {
      const next = want.get(key);
      if (next && next.body === batch.body && sameMembers(next.members, batch.members)) continue;
      this.disposeBatch(batch);
      this.batches.delete(key);
      same = false;
    }
    for (const [key, { body, display, members }] of want) {
      let batch = this.batches.get(key);
      if (!batch) {
        batch = this.build(body, display, members);
        this.batches.set(key, batch);
        same = false;
      }
      for (let i = 0; i < members.length; i++) {
        (members[i] as Member).item.slots.push({ batch, index: i });
      }
    }
    this.write(moved);
    return same;
  }

  private build(
    body: ShapeBody,
    display: typeof DEFAULT_DISPLAY,
    members: Member[],
  ): InstanceBatch {
    const vp = this.vp;
    const n = members.length;
    const material = createBodyMaterial(vp, resolveBodyColor(vp, display.color));
    const object = new InstancedMesh(body.geometry, material, n);
    object.frustumCulled = false;
    const group = new Group();
    group.add(object);
    const { segments } = body;
    const all = new Float32Array(segments.length * n);
    members.forEach(({ item }, i) => {
      object.setMatrixAt(i, item.toWorld);
      writeSegments(item.toWorld, segments, all, i * segments.length);
    });
    let lines: LineSegments2 | null = null;
    let edges: InstancedInterleavedBuffer | null = null;
    if (all.length > 0) {
      edges = new InstancedInterleavedBuffer(all, 6, 1);
      lines = new LineSegments2(segmentGeometry(edges), vp.edgeMaterial);
      lines.frustumCulled = false;
      group.add(lines);
    }
    vp.bodyRoot.add(group);
    this.batchBuilds++;
    const batch: InstanceBatch = {
      group,
      object,
      material,
      geometry: body.geometry,
      display,
      cap: null,
      body,
      members,
      lines,
      edges,
      idMesh: null,
    };
    if (vp.section?.caps) ensureCap(vp, batch);
    applyDisplay(vp, batch);
    return batch;
  }

  /** Writes the poses of `items` into the batches that draw them. */
  private write(items: Iterable<Item>): void {
    for (const item of items) {
      for (const { batch, index } of item.slots) {
        batch.object.setMatrixAt(index, item.toWorld);
        batch.object.instanceMatrix.needsUpdate = true;
        if (!batch.edges) continue;
        const { segments } = batch.body;
        const at = index * segments.length;
        writeSegments(item.toWorld, segments, batch.edges.array as Float32Array, at);
        widenUpdate(batch.edges, at, segments.length);
      }
    }
  }

  private idMeshOf(batch: InstanceBatch): InstancedMesh {
    if (batch.idMesh) return batch.idMesh;
    const n = batch.members.length;
    const { position, index, faceOfVertex } = idAttributes(batch.body);
    const g = new BufferGeometry();
    g.setAttribute('position', position);
    g.setIndex(index);
    const faces = Float32Array.from(faceOfVertex, (f) => (f === NO_FACE ? 0 : f));
    g.setAttribute('faceId', new BufferAttribute(faces, 1));
    g.setAttribute('idBase', new InstancedBufferAttribute(new Float32Array(n), 1));
    const mesh = new InstancedMesh(g, instanceIdMaterial(), n);
    mesh.instanceMatrix = batch.object.instanceMatrix;
    mesh.frustumCulled = false;
    this.vp.idRoot.add(mesh);
    batch.idMesh = mesh;
    return mesh;
  }

  private disposeBatch(batch: InstanceBatch): void {
    const vp = this.vp;
    vp.bodyRoot.remove(batch.group);
    disposeCap(vp, batch);
    if (batch.idMesh) {
      vp.idRoot.remove(batch.idMesh);
      // Its buffers are the shape's and the batch's; only the geometry object goes.
      for (const name of Object.keys(batch.idMesh.geometry.attributes)) {
        batch.idMesh.geometry.deleteAttribute(name);
      }
      batch.idMesh.geometry.setIndex(null);
      batch.idMesh.geometry.dispose();
    }
    batch.lines?.geometry.dispose();
    batch.material.dispose();
    batch.object.dispose();
  }
}

function shapeBody(b: { bodyId: string; mesh: MeshBuffers; color?: string }): ShapeBody {
  return {
    bodyId: b.bodyId,
    color: b.color,
    geometry: meshBuffersToGeometry(b.mesh),
    buffers: b.mesh,
    triangles: b.mesh.indices.length / 3,
    segments: edgesToSegments(b.mesh.edgePositions, b.mesh.edgeRanges, b.mesh.edgeNames),
    ...emptyPickData(),
  };
}

/** Adds a highlight made in the shape's coordinates, drawn where the shape is placed. */
export function addFollowing(vp: ViewportImpl, p: Placed, obj: Object3D): void {
  if (p.toWorld) {
    obj.matrixAutoUpdate = false;
    obj.matrix.copy(p.toWorld);
    obj.matrixWorldNeedsUpdate = true;
    obj.userData.follows = p;
  }
  vp.highlightGroup.add(obj);
}

/** Moves the highlights of instances that moved. */
function followHighlights(vp: ViewportImpl): void {
  for (const obj of vp.highlightGroup.children) {
    const p = obj.userData.follows as Placed | undefined;
    if (!p?.toWorld) continue;
    obj.matrix.copy(p.toWorld);
    obj.matrixWorldNeedsUpdate = true;
  }
}
