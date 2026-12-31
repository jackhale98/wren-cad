/**
 * What a drawing of an assembly reads from the model (M6 6.6, ADR-118): the exact shape, the mate
 * geometry and the mass of every part it uses, once per part and configuration, and where the
 * parts are. Lazy: a drawing of a part never loads it.
 *
 * The parts are built one at a time, in turn with what the open assembly builds for the screen: both
 * close what they opened. A part is prepared again only when something it is made from changes.
 */

import type {
  Annotation,
  AnnotationResolution,
  Assembly,
  ComposedShape,
  Frame,
  Id,
  RegenSlot,
  ShapeForDrawing,
  Vec3,
  WrenDoc,
} from '@wren-cad/contracts';
import {
  type AssemblyLeaf,
  AssemblySolver,
  assemblyProblems,
  effectiveAssembly,
  explodeOffsets,
  findAssembly,
  framePoint,
  type PartGeometry,
  resolveConfiguration,
} from '@wren-cad/document';
import type { CosmeticThread, DrawnComponent, RoundFaces } from '@wren-cad/drawing';
import { slotOf, summarizeMass } from '../app/config-model';
import type { Workbench } from '../app/workbench';
import { placedBounds } from '../assembly/geometry';
import { geometryIn, PartKeys, type PartUse, shapeId } from '../assembly/shapes';
import { hash64 } from '../doc/content-key';
import { recordOf } from '../doc/part-record';
import { type Bounds, unionBounds } from '../model/faces';
import { type Probe, probesOf } from './assembly-annotations';
import type { Composition } from './kernel';
import { roundsOf, threadsOf } from './rounds';

/** One part in one configuration, ready to be drawn. */
export interface DrawnPart {
  /** Null when there is nothing to draw: an empty part, or one with a `problem`. */
  shape: ShapeForDrawing | null;
  geometry: PartGeometry;
  /** Points of its mesh, for the box of a part that is turned. */
  points: readonly Float32Array[];
  /** Its cylinders and threads, in its own frame. */
  rounds?: RoundFaces;
  /** What annotations of the assembly asked it, by `Probe.key`. */
  found: Map<string, AnnotationResolution>;
  /** kg; undefined without a material, or when it is not known. */
  mass?: number;
  problem?: { kind: 'failed' | 'mesh' | 'gone'; message: string };
  /** The engine itself failed, which says nothing about the part: it is tried again next time. */
  retry?: true;
}

/** What a view shows: the parts where it has them. */
export interface Pose {
  /** Null when no part has anything to draw. */
  composition: Composition | null;
  bounds: Bounds;
  components: DrawnComponent[];
  rounds: RoundFaces;
  /** How far the exploded view moves each component of the assembly itself. */
  offsets: ReadonlyMap<Id, Vec3>;
}

export type AssemblyLookup =
  | { ok: true; data: AssemblyData }
  | { ok: false; reason: 'pending' | 'missing' | 'error'; message?: string };

/** Parts that are kept besides those of the drawing that is open. */
const SPARE = 8;
const NOTHING: Bounds = { min: [0, 0, 0], max: [0, 0, 0] };

export class AssemblySource {
  /** By `partKey`; last = most recently used. */
  private readonly parts = new Map<string, DrawnPart>();
  private readonly keys = new PartKeys();
  private last: AssemblyData | null = null;

  /** `onProgress`: what is being prepared now, for the user; null when nothing is. */
  constructor(
    private readonly wb: Workbench,
    private readonly onProgress: (text: string | null) => void = () => undefined,
  ) {}

  /**
   * `configurations`: of the assembly, those that views show (`null` = Default). `annotations`: what
   * the parts have to resolve.
   */
  async get(
    doc: WrenDoc,
    assemblyId: Id,
    configurations: readonly (Id | null)[],
    annotations: readonly Annotation[] = [],
  ): Promise<AssemblyLookup> {
    const assembly = findAssembly(doc, assemblyId);
    if (!assembly) {
      const message = 'The assembly this drawing shows no longer exists';
      return { ok: false, reason: 'missing', message };
    }
    // Moving a view or a balloon changes nothing here.
    const last = this.last?.isOf(doc, assembly, configurations) ? this.last : null;
    if (last?.knows(annotations)) return { ok: true, data: last };

    const uses = new Map<string, PartUse>();
    const stored = new AssemblySolver(doc, () => undefined);
    for (const c of configurations)
      for (const leaf of stored.leaves(assemblyId, c)) uses.set(shapeId(leaf), leaf);
    const asked = questions(annotations, (c) => stored.leaves(assemblyId, c), configurations);

    const parts = new Map<string, DrawnPart>();
    let retry = false;
    let n = 0;
    try {
      for (const [id, use] of uses) {
        n++;
        const name = doc.parts.find((p) => p.id === use.partId)?.name ?? 'A deleted part';
        const key = this.keys.of(doc, use);
        if (key === null) {
          const message = 'the configuration it uses was deleted';
          parts.set(id, { ...nothing(), problem: { kind: 'gone', message } });
          continue;
        }
        let part = this.parts.get(key);
        const probes = (asked.get(id) ?? []).filter((p) => !part?.found.has(p.key));
        if (!part || (probes.length > 0 && !part.problem)) {
          this.onProgress(`Preparing ${name} (${n} of ${uses.size})…`);
          const had = part;
          const r = await this.wb.partTurns.run(() => this.prepare(doc, use, key, probes, had));
          // The document changed meanwhile: what is ready is kept, the rest is asked for again.
          if (r === null) return { ok: false, reason: 'pending' };
          if (typeof r === 'string') return { ok: false, reason: 'error', message: r };
          part = r;
        }
        parts.set(id, part);
        this.parts.delete(key);
        if (part.retry) retry = true;
        else this.parts.set(key, part);
      }
    } finally {
      this.onProgress(null);
    }
    for (const key of this.parts.keys()) {
      if (this.parts.size <= uses.size + SPARE) break;
      this.parts.delete(key);
    }
    const data = new AssemblyData(doc, assembly, configurations, parts);
    this.last = retry ? null : data;
    return { ok: true, data };
  }

  /** Null: ask again. A text: the kernel is not there. */
  private async prepare(
    doc: WrenDoc,
    u: PartUse,
    key: string,
    probes: readonly Probe[],
    /** Prepared before: only the probes are new. */
    had: DrawnPart | undefined,
  ): Promise<DrawnPart | string | null> {
    const { wb } = this;
    wb.ensureKernel();
    const modeling = await wb.boot?.modeling.catch(() => null);
    if (!modeling) return 'The geometry kernel did not start';
    await wb.loop?.whenIdle();
    await wb.config.builds.whenSettled();
    if (this.keys.of(wb.doc, u) !== key) return null;
    const { partId, configurationId } = u;
    const part = doc.parts.find((p) => p.id === partId);
    if (!part || part.features.length === 0) return nothing();
    const { port } = modeling;
    if (!port.shapeForDrawing) return 'The geometry kernel is still loading';
    const shown = resolveConfiguration(doc, partId, configurationId).doc;
    // As the part shows itself: the engine may still have it, or can keep it for when it is opened.
    const own = configurationId === (part.activeConfigurationId ?? null);
    const slot: RegenSlot = own ? 'main' : slotOf(configurationId);
    const files = wb.attachmentsFor(shown, partId).map((a) => [a.path, a.bytes] as const);
    const failed = (message: string): DrawnPart => ({
      ...nothing(),
      problem: { kind: 'failed', message },
    });
    try {
      const result = await port.regenerate({
        doc: probes.length > 0 ? withProbes(shown, partId, probes) : shown,
        partId,
        quality: 'coarse',
        massProperties: true,
        ...(probes.length > 0 ? { annotations: true } : {}),
        slot,
        ...(files.length > 0 ? { attachments: Object.fromEntries(files) } : {}),
      });
      const found = new Map(had?.found);
      const answers = new Map((result.annotations ?? []).map((r) => [r.annotationId, r]));
      for (const [i, p] of probes.entries()) {
        const answer = answers.get(probeId(i));
        // Asked once: no answer is an answer too.
        found.set(p.key, answer ?? { annotationId: '', state: 'needsAttention' });
      }
      if (had) return { ...had, found };
      if (result.bodies.length === 0) {
        const broken = result.features.find((f) => f.state === 'error');
        return broken ? failed(broken.error?.message ?? 'it has errors') : nothing();
      }
      const read = await port.connectors?.(partId, slot);
      if (read && !read.ok) return failed(read.error.message);
      if (read && read.value.revision !== result.revision) return null;
      const connectors = read?.value.bodies ?? [];
      const geometry = geometryIn({ ...recordOf(key, result, false), connectors });
      if (read && connectors.length === 0) {
        const problem = { kind: 'mesh' as const, message: 'it is a mesh' };
        return { ...nothing(), geometry, problem };
      }
      const shape = await port.shapeForDrawing(partId, slot);
      if (!shape.ok) return failed(shape.error.message);
      const mass = summarizeMass(result.bodies)?.mass;
      const meshes = result.bodies.map((b) => b.mesh);
      const threads = await threadsOf(port, shown, partId, slot, meshes);
      return {
        shape: shape.value,
        geometry,
        found,
        points: meshes.map((m) => m.positions),
        rounds: roundsOf(meshes, threads),
        ...(mass === undefined ? {} : { mass }),
      };
    } catch (e) {
      return { ...failed(e instanceof Error ? e.message : String(e)), retry: true };
    } finally {
      if (own) wb.partBuilt(partId);
      else void port.closePart(partId, slot).catch(() => undefined);
    }
  }
}

const nothing = (): DrawnPart => ({
  shape: null,
  geometry: () => null,
  points: [],
  found: new Map(),
});

const probeId = (i: number): Id => `PROBE${i}`;

/** The part with the probes in place of its own annotations, which nothing here reads. */
const withProbes = (doc: WrenDoc, partId: Id, probes: readonly Probe[]): WrenDoc => ({
  ...doc,
  parts: doc.parts.map((p) =>
    p.id === partId
      ? { ...p, annotations: probes.map((x, i) => ({ ...x.annotation, id: probeId(i) })) }
      : p,
  ),
});

/** What each part is asked, by `shapeId`: the component may be another one per configuration. */
function questions(
  annotations: readonly Annotation[],
  leavesOf: (configurationId: Id | null) => readonly AssemblyLeaf[],
  configurations: readonly (Id | null)[],
): Map<string, Probe[]> {
  const out = new Map<string, Probe[]>();
  const all = annotations.flatMap(probesOf);
  if (all.length === 0) return out;
  for (const c of configurations) {
    const byPath = new Map(leavesOf(c).map((l) => [l.path.join('/'), shapeId(l)]));
    for (const { path, probe } of all) {
      const id = byPath.get(path.join('/'));
      if (id === undefined) continue;
      const list = out.get(id) ?? [];
      if (!list.some((p) => p.key === probe.key)) list.push(probe);
      out.set(id, list);
    }
  }
  return out;
}

/** An assembly in the configurations a drawing shows, with its parts prepared. */
export class AssemblyData {
  private readonly solver: AssemblySolver;
  private readonly poses = new Map<string, Pose>();
  /** Exploded views with a step that moves nothing, as its distance has no value. */
  readonly brokenSteps = new Set<Id>();

  constructor(
    readonly doc: WrenDoc,
    readonly assembly: Assembly,
    private readonly configurations: readonly (Id | null)[],
    private readonly parts: ReadonlyMap<string, DrawnPart>,
  ) {
    this.solver = new AssemblySolver(
      doc,
      (partId, configurationId) => this.parts.get(shapeId({ partId, configurationId }))?.geometry,
    );
  }

  /** Whether nothing that it was made from differs in `doc`: the store keeps what does not change. */
  isOf(doc: WrenDoc, assembly: Assembly, configurations: readonly (Id | null)[]): boolean {
    return (
      this.assembly === assembly &&
      this.doc.parts === doc.parts &&
      this.doc.params === doc.params &&
      this.doc.assemblies === doc.assemblies &&
      this.doc.units === doc.units &&
      configurations.every((c) => this.configurations.includes(c))
    );
  }

  /** Whether every part has answered what these annotations ask it. */
  knows(annotations: readonly Annotation[]): boolean {
    const asked = questions(annotations, (c) => this.leaves(c), this.configurations);
    return [...asked].every(([id, probes]) => {
      const part = this.parts.get(id);
      return !part || part.problem || probes.every((p) => part.found.has(p.key));
    });
  }

  /** The parts of the assembly put together. Hidden ones too: hiding is only about the 3D view. */
  leaves(configurationId: Id | null): AssemblyLeaf[] {
    return this.solver.leaves(this.assembly.id, configurationId);
  }

  partOf(leaf: PartUse): DrawnPart | undefined {
    return this.parts.get(shapeId(leaf));
  }

  /** Undefined when the configuration or the exploded view is not there. */
  pose(configurationId: Id | null, explodedViewId?: Id): Pose | undefined {
    if (!this.configurations.includes(configurationId)) return undefined;
    const key = `${configurationId ?? ''}|${explodedViewId ?? ''}`;
    const known = this.poses.get(key);
    if (known) return known;
    const view = this.assembly.explodedViews?.find((v) => v.id === explodedViewId);
    if (explodedViewId !== undefined && !view) return undefined;
    const { offsets, failed } = explodeOffsets(this.doc, view?.steps ?? []);
    if (view && failed.size > 0) this.brokenSteps.add(view.id);

    const placed: ComposedShape['parts'] = [];
    const shapes = new Map<string, ShapeForDrawing>();
    const components: DrawnComponent[] = [];
    const threads: CosmeticThread[] = [];
    const round = new Map<string, RoundFaces>();
    for (const leaf of this.leaves(configurationId)) {
      const part = this.partOf(leaf);
      if (!part?.shape) continue;
      const by = offsets.get(leaf.path[0] as Id) ?? [0, 0, 0];
      const origin = leaf.frame.origin.map((v, k) => v + (by[k] as number)) as Vec3;
      const placement: Frame = { ...leaf.frame, origin };
      shapes.set(part.shape.key, part.shape);
      placed.push({ shapeKey: part.shape.key, path: leaf.path, placement });
      components.push({ path: leaf.path, bounds: boxAt(part, placement) });
      if (!part.rounds) continue;
      round.set(leaf.path.join('/'), part.rounds);
      for (const t of part.rounds.threads) {
        const start = framePoint(placement, t.start);
        const tip = framePoint(placement, t.start.map((v, k) => v + (t.into[k] as number)) as Vec3);
        const into = tip.map((v, k) => v - (start[k] as number)) as Vec3;
        threads.push({ ...t, path: leaf.path, start, into });
      }
    }
    const bounds = unionBounds(components.map((c) => c.bounds)) ?? NOTHING;
    const shape = { key: `assembly:${hash64(JSON.stringify(placed))}`, parts: placed, bounds };
    const pose: Pose = {
      composition: placed.length > 0 ? { shape, parts: [...shapes.values()] } : null,
      bounds,
      components,
      offsets,
      rounds: {
        isCylinder: (face, path) => round.get(path?.join('/') ?? '')?.isCylinder(face) ?? false,
        threads,
      },
    };
    this.poses.set(key, pose);
    return pose;
  }

  /** kg of these parts together; undefined when one of them has no mass, or there are none. */
  massOf(leaves: readonly AssemblyLeaf[]): number | undefined {
    let sum: number | undefined;
    for (const leaf of leaves) {
      const part = this.partOf(leaf);
      if (!part?.shape && !part?.problem) continue; // an empty part weighs nothing
      if (part.mass === undefined) return undefined;
      sum = (sum ?? 0) + part.mass;
    }
    return sum;
  }

  /** The parts of which nothing is drawn although they are not empty, by name, and why. */
  missing(): { partId: Id; name: string; problem: NonNullable<DrawnPart['problem']> }[] {
    const out = new Map<string, ReturnType<AssemblyData['missing']>[number]>();
    for (const c of this.configurations)
      for (const leaf of this.leaves(c)) {
        const problem = this.partOf(leaf)?.problem;
        const id = shapeId(leaf);
        if (!problem || out.has(id)) continue;
        const name = this.doc.parts.find((p) => p.id === leaf.partId)?.name ?? 'A deleted part';
        out.set(id, { partId: leaf.partId, name, problem });
      }
    return [...out.values()];
  }

  /** What is wrong with the assembly or one inside it: components are missing, or misplaced. */
  troubles(configurationId: Id | null): string[] {
    const { doc } = this;
    const out: string[] = [];
    const broken: string[] = [];
    const seen = new Set<string>();
    const look = (a: Assembly, c: Id | null) => {
      const key = `${a.id}|${c ?? ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      const problems = assemblyProblems(doc, a.id);
      out.push(...problems.flatMap((p) => (p.mateId === undefined ? [p.message] : [])));
      const { mates } = this.solver.solve(a.id, c);
      for (const m of a.mates) {
        const state = mates.get(m.id)?.state;
        const holds = state === 'ok' || state === 'inactive' || state === undefined;
        if (!holds || problems.some((p) => p.mateId === m.id)) broken.push(m.name);
      }
      for (const i of effectiveAssembly(a, c).instances) {
        const inner =
          i.of.kind === 'assembly' && !i.suppressed && findAssembly(doc, i.of.assemblyId);
        if (inner) look(inner, i.configurationId ?? null);
      }
    };
    look(this.assembly, configurationId);
    if (broken.length > 0) {
      const what =
        broken.length === 1 ? `The mate ‘${broken[0]}’ does` : `${broken.length} mates do`;
      out.push(`${what} not hold, so components may not be where they belong`);
    }
    return out;
  }
}

/** The box of a part where it is: exact when it is not turned, else around its mesh. */
function boxAt(part: DrawnPart, frame: Frame): Bounds {
  const { shape, points } = part;
  if (!shape) return NOTHING;
  const square = [...frame.x, ...frame.z].every((v) => v === 0 || Math.abs(v) === 1);
  if (square || points.length === 0) return placedBounds(shape.bounds, frame);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const xyz of points)
    for (let i = 0; i + 2 < xyz.length; i += 3) {
      const p = framePoint(frame, [xyz[i] as number, xyz[i + 1] as number, xyz[i + 2] as number]);
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k] as number, p[k] as number);
        max[k] = Math.max(max[k] as number, p[k] as number);
      }
    }
  return { min, max };
}
