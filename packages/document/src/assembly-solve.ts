// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Where the instances of an assembly are (M6, ADR-108 and ADR-112): the stored placements, with
 * fastened instances brought together from the geometry their mates name. Pure and synchronous: the
 * geometry comes from the part cache, so no kernel is involved.
 *
 * Only `fasten` holds anything yet. Mates are taken in the order they were made, so when two
 * disagree the newer one is the one that needs attention.
 */

import type {
  Assembly,
  ConnectorGeometry,
  EntityRef,
  Frame,
  Id,
  Instance,
  InstancePoses,
  Mate,
  MateConnector,
  Vec3,
  WrenDoc,
} from '@wren-cad/contracts';
import { assemblyContains, findAssembly, instanceSource } from './assemblies';
import { connectorFrame } from './connector-frames';
import { scopeOf } from './evaluate';
import { expressionEngine } from './expressions';
import { composeFrames, IDENTITY_FRAME, invertFrame } from './frames';

/** What a mate can read from a part: null when the part has no such entity, or none a mate can use. */
export type PartGeometry = (ref: EntityRef) => ConnectorGeometry | null;

/** The geometry of a part in a configuration (`null`: Default); undefined while it is not known. */
export type GeometryOf = (partId: Id, configurationId: Id | null) => PartGeometry | undefined;

export type MateState =
  | 'ok'
  /** The mates before it hold both sides somewhere else. */
  | 'conflict'
  /** Something it names is gone, or a value does not evaluate. */
  | 'unresolved'
  /** The geometry of a part is not known yet. */
  | 'pending'
  /** Suppressed, or on a component that is. */
  | 'inactive'
  /** A type this version does not solve. */
  | 'unsupported';

export interface MateResult {
  state: MateState;
  /** Why it is not `ok`, for the user. */
  reason?: string;
}

/** Instances that hold each other in place. */
export interface RigidGroup {
  members: ReadonlySet<Id>;
  /** One of them is fixed, or fastened to the assembly's origin. */
  fixed: boolean;
}

export interface SolvedAssembly {
  /**
   * In the assembly's frame. Without what takes no part: suppressed instances and those whose part
   * is gone or that would contain the assembly itself.
   */
  frames: ReadonlyMap<Id, Frame>;
  mates: ReadonlyMap<Id, MateResult>;
  /** What moves together with this instance, itself included. */
  groupOf(instanceId: Id): RigidGroup;
}

/** A part to show: an instance of a part at any depth, with what the instances above it say. */
export interface AssemblyLeaf {
  /** As in `EntityRef.path`. */
  path: Id[];
  partId: Id;
  configurationId: Id | null;
  /** In the outermost assembly's frame. */
  frame: Frame;
  visible: boolean;
  color?: string;
}

/** How far two frames of one mate may be apart, mm and per unit vector. */
const LINEAR = 1e-4;
const ANGULAR = 1e-6;

const ORIGIN: Record<string, ConnectorGeometry> = {
  'origin:O': { kind: 'point', at: [0, 0, 0] },
  'origin:X': { kind: 'line', a: [-1, 0, 0], b: [1, 0, 0] },
  'origin:Y': { kind: 'line', a: [0, -1, 0], b: [0, 1, 0] },
  'origin:Z': { kind: 'line', a: [0, 0, -1], b: [0, 0, 1] },
  'origin:XY': { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] },
  'origin:XZ': { kind: 'plane', origin: [0, 0, 0], normal: [0, -1, 0] },
  'origin:YZ': { kind: 'plane', origin: [0, 0, 0], normal: [1, 0, 0] },
};

/**
 * The instances and mates as a configuration has them. `configurationId`: omitted = the assembly's
 * active configuration, `null` = Default.
 */
export function effectiveAssembly(
  a: Assembly,
  configurationId?: Id | null,
): Pick<Assembly, 'instances' | 'mates'> {
  const id = configurationId === undefined ? a.activeConfigurationId : configurationId;
  const c = a.configurations?.find((x) => x.id === id);
  if (!c) return a;
  const instances = a.instances.map((i): Instance => {
    const o = c.instances?.[i.id];
    if (!o) return i;
    const { configurationId: own, ...rest } = i;
    const used = o.configurationId === undefined ? own : (o.configurationId ?? undefined);
    return {
      ...rest,
      ...(used === undefined ? {} : { configurationId: used }),
      ...(o.suppressed === undefined ? {} : { suppressed: o.suppressed }),
    };
  });
  const mates = a.mates.map((m): Mate => {
    const o = c.mates?.[m.id];
    if (!o) return m;
    return {
      ...m,
      ...(o.offset ? { offset: { ...m.offset, ...o.offset } } : {}),
      ...(o.suppressed === undefined ? {} : { suppressed: o.suppressed }),
    };
  });
  return { instances, mates };
}

/** `b`'s frame as `a`'s has to lie: turned and moved by the offsets, and turned over by `flip`. */
export function mateTarget(b: Frame, at: { distance: number; angle: number; flip: boolean }) {
  const [c, s] = [Math.cos(at.angle), Math.sin(at.angle)];
  return composeFrames(b, {
    origin: [0, 0, at.distance],
    z: [0, 0, at.flip ? -1 : 1],
    x: [c, s, 0],
  });
}

/**
 * How a new mate lies: two flat faces touch, anything else keeps the side it is on; about the axis
 * it takes the quarter turn that turns `a` least. Both frames are in the assembly's.
 */
export function easiestFit(
  a: Frame,
  b: Frame,
  touching: boolean,
): { flip: boolean; turns: number } {
  let best = { flip: true, turns: 0 };
  let most = Number.NEGATIVE_INFINITY;
  for (const flip of touching ? [true] : [false, true]) {
    for (const turns of [0, 1, 2, 3]) {
      const t = mateTarget(b, { distance: 0, angle: (turns * Math.PI) / 2, flip });
      const same = dot(a.z, t.z) + dot(a.x, t.x) + dot(cross(a.z, a.x), cross(t.z, t.x));
      if (same <= most + 1e-9) continue;
      most = same;
      best = { flip, turns };
    }
  }
  return best;
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const apart = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const sameFrame = (a: Frame, b: Frame): boolean =>
  apart(a.origin, b.origin) <= LINEAR && apart(a.z, b.z) <= ANGULAR && apart(a.x, b.x) <= ANGULAR;

interface Group {
  /** Each member in the group's own frame; for the fixed group that is the assembly's. */
  members: Map<Id, Frame>;
  fixed: boolean;
}

/** One side of a mate: the instance of this assembly that carries it (null: its origin), and where. */
interface Side {
  instance: Id | null;
  /** In the frame of that instance. */
  frame: Frame;
}
type Failure = MateResult & { reason: string };
type Found<T> = { ok: true; value: T } | { ok: false; why: Failure };

const failed = (state: MateState, reason: string): { ok: false; why: Failure } => ({
  ok: false,
  why: { state, reason },
});

/** Solves the assemblies of one version of a document; each is solved once. */
export class AssemblySolver {
  private readonly done = new Map<string, Solution>();

  constructor(
    readonly doc: WrenDoc,
    readonly geometryOf: GeometryOf,
  ) {}

  /** As the configuration has it: omitted = the active one, `null` = Default. */
  solve(assemblyId: Id, configurationId?: Id | null): SolvedAssembly {
    return this.solution(assemblyId, configurationId);
  }

  /** @internal */
  solution(assemblyId: Id, configurationId?: Id | null): Solution {
    const a = findAssembly(this.doc, assemblyId);
    const id = configurationId === undefined ? a?.activeConfigurationId : configurationId;
    const key = `${assemblyId}|${id ?? ''}`;
    let s = this.done.get(key);
    if (!s) {
      const { instances, mates } = a ? effectiveAssembly(a, id) : { instances: [], mates: [] };
      s = new Solution(this, assemblyId, instances, mates);
      this.done.set(key, s);
    }
    return s;
  }

  /** Every part to show, in tree order. */
  leaves(assemblyId: Id, configurationId?: Id | null): AssemblyLeaf[] {
    const out: AssemblyLeaf[] = [];
    const s = this.solution(assemblyId, configurationId);
    for (const i of s.instances) {
      const frame = s.frames.get(i.id);
      if (!frame) continue;
      const own = { path: [i.id], visible: i.hidden !== true, ...(i.color && { color: i.color }) };
      if (i.of.kind === 'part') {
        const { partId } = i.of;
        out.push({ ...own, partId, configurationId: i.configurationId ?? null, frame });
        continue;
      }
      for (const inner of this.leaves(i.of.assemblyId, i.configurationId ?? null)) {
        out.push({
          ...inner,
          path: [i.id, ...inner.path],
          frame: composeFrames(frame, inner.frame),
          visible: own.visible && inner.visible,
          ...(i.color && { color: i.color }),
        });
      }
    }
    return out;
  }

  /** The exact geometry a connector names, in the coordinates of the part it is on. */
  geometry(assemblyId: Id, k: MateConnector): ConnectorGeometry | null {
    const r = this.solution(assemblyId).find(k);
    return r.ok ? r.value.geometry : null;
  }

  /** The frame of a connector in the assembly's frame, where its instance is now. */
  connector(assemblyId: Id, k: MateConnector): Found<Frame> {
    const s = this.solution(assemblyId);
    const r = s.find(k);
    if (!r.ok) return r;
    const { instance, frame } = r.value;
    const at = instance === null ? IDENTITY_FRAME : (s.frames.get(instance) ?? IDENTITY_FRAME);
    return { ok: true, value: composeFrames(at, frame) };
  }

  /**
   * The placements a new or changed fasten gives: `a`'s side goes to `b`, with everything that is
   * fastened to it; `b`'s side comes instead when only `a`'s is fixed. Empty when both are where
   * the mate wants them.
   */
  poseMate(assemblyId: Id, mate: Mate): Found<InstancePoses> {
    const s = this.solution(assemblyId).without(mate);
    const r = s.fit(mate);
    if (!r.ok) return r;
    const { a, b } = r.value;
    const [ga, gb] = [s.groupFor(a.instance), s.groupFor(b.instance)];
    if (ga === gb) return s.holds(a, b) ? { ok: true, value: {} } : { ok: false, why: s.clash(ga) };
    const move = ga.fixed ? gb : ga;
    const [wa, wb] = [s.world(a), s.world(b)];
    const by = ga.fixed ? composeFrames(wa, invertFrame(wb)) : composeFrames(wb, invertFrame(wa));
    const poses: InstancePoses = {};
    for (const id of move.members.keys()) {
      poses[id] = composeFrames(by, s.frames.get(id) as Frame);
    }
    return { ok: true, value: poses };
  }
}

/** One assembly in one configuration, solved. */
class Solution implements SolvedAssembly {
  readonly frames = new Map<Id, Frame>();
  readonly mates = new Map<Id, MateResult>();
  private readonly groups = new Map<Id, Group>();
  private readonly ground: Group = { members: new Map(), fixed: true };

  constructor(
    private readonly solver: AssemblySolver,
    private readonly assemblyId: Id,
    readonly instances: readonly Instance[],
    private readonly list: readonly Mate[],
  ) {
    const { doc } = solver;
    for (const i of instances) {
      const inside = i.of.kind === 'assembly' && assemblyContains(doc, i.of.assemblyId, assemblyId);
      if (i.suppressed || inside || !instanceSource(doc, i.of)) continue;
      if (i.fixed) this.ground.members.set(i.id, i.placement);
      const own = { members: new Map([[i.id, IDENTITY_FRAME]]), fixed: false };
      this.groups.set(i.id, i.fixed ? this.ground : own);
      this.frames.set(i.id, i.placement);
    }
    for (const m of list) this.mates.set(m.id, this.hold(m));
    this.place();
  }

  /** The same assembly as it would be without this mate. */
  without(mate: Mate): Solution {
    const rest = this.list.filter((m) => m.id !== mate.id);
    return new Solution(this.solver, this.assemblyId, this.instances, rest);
  }

  groupOf(instanceId: Id): RigidGroup {
    const g = this.groups.get(instanceId);
    return { members: new Set(g?.members.keys() ?? [instanceId]), fixed: g?.fixed ?? false };
  }

  groupFor(instance: Id | null): Group {
    return (instance === null ? undefined : this.groups.get(instance)) ?? this.ground;
  }

  /** A side in the assembly's frame. */
  world({ instance, frame }: Side): Frame {
    const at = instance === null ? undefined : this.frames.get(instance);
    return at ? composeFrames(at, frame) : frame;
  }

  /** A side in the frame of its group. */
  private inGroup({ instance, frame }: Side): Frame {
    const at = instance === null ? undefined : this.groupFor(instance).members.get(instance);
    return at ? composeFrames(at, frame) : frame;
  }

  /** Of two sides of one group: are they where the mate wants them? */
  holds(a: Side, b: Side): boolean {
    return sameFrame(this.inGroup(a), this.inGroup(b));
  }

  clash(group: Group): Failure {
    const reason = group.fixed
      ? 'Both sides are already held in place, and not where this mate would put them'
      : 'Both sides are already fastened together another way';
    return { state: 'conflict', reason };
  }

  /** Joins what the mate holds together; what became of it. */
  private hold(m: Mate): MateResult {
    if (m.suppressed) return { state: 'inactive', reason: 'Suppressed' };
    if (m.type !== 'fasten') {
      return { state: 'unsupported', reason: 'This version does not solve this type of mate' };
    }
    const r = this.fit(m);
    if (!r.ok) return r.why;
    const { a, b } = r.value;
    const [ga, gb] = [this.groupFor(a.instance), this.groupFor(b.instance)];
    if (ga === gb) return this.holds(a, b) ? { state: 'ok' } : this.clash(ga);
    // The fixed group keeps its frame, else the larger one does.
    const keepA = ga.fixed || (!gb.fixed && ga.members.size > gb.members.size);
    const [fa, fb] = [this.inGroup(a), this.inGroup(b)];
    const by = keepA ? composeFrames(fa, invertFrame(fb)) : composeFrames(fb, invertFrame(fa));
    const [into, from] = keepA ? [ga, gb] : [gb, ga];
    for (const [id, frame] of from.members) {
      into.members.set(id, composeFrames(by, frame));
      this.groups.set(id, into);
    }
    return { state: 'ok' };
  }

  /** Puts every group where its first instance in the tree is stored. */
  private place(): void {
    const seen = new Set<Group>();
    for (const i of this.instances) {
      const g = this.groups.get(i.id);
      if (!g || seen.has(g)) continue;
      seen.add(g);
      if (g.members.size === 1 && !g.fixed) continue;
      const own = g.members.get(i.id) as Frame;
      const at = g.fixed ? null : composeFrames(i.placement, invertFrame(own));
      for (const [id, frame] of g.members) {
        // The one that decides stays exactly where it is stored, free of rounding.
        if (at && id !== i.id) this.frames.set(id, composeFrames(at, frame));
        else if (!at) this.frames.set(id, frame);
      }
    }
  }

  /** Both sides of a mate; `b`'s frame is where `a`'s has to lie. */
  fit(m: Mate): Found<{ a: Side; b: Side }> {
    const a = this.find(m.a);
    if (!a.ok) return a;
    const b = this.find(m.b);
    if (!b.ok) return b;
    if (a.value.instance === b.value.instance) {
      return failed('unresolved', 'Both sides are on the same component');
    }
    const scope = scopeOf(this.solver.doc);
    const at = { distance: 0, angle: 0, flip: m.flip === true };
    for (const [key, dimension] of [
      ['distance', 'length'],
      ['angle', 'angle'],
    ] as const) {
      const expr = m.offset?.[key];
      if (expr === undefined) continue;
      const v = expressionEngine.evaluate(expr, dimension, scope);
      if (!v.ok) return failed('unresolved', `The ${key} does not evaluate: ${v.error.message}`);
      at[key] = v.value;
    }
    return {
      ok: true,
      value: { a: a.value, b: { ...b.value, frame: mateTarget(b.value.frame, at) } },
    };
  }

  /** What a connector names: which instance of this assembly has it, and where on that. */
  find(k: MateConnector): Found<Side & { geometry: ConnectorGeometry }> {
    const { path, name, kind } = k.ref;
    const at = (instance: Id | null, inner: Frame, geometry: ConnectorGeometry) => {
      const frame = connectorFrame(geometry, k.at);
      return frame
        ? { ok: true as const, value: { instance, frame: composeFrames(inner, frame), geometry } }
        : failed('unresolved', `The ${kind} it uses no longer has that point`);
    };
    const origin = ORIGIN[name];
    if (path === undefined) {
      return origin
        ? at(null, IDENTITY_FRAME, origin)
        : failed('unresolved', 'It names no component');
    }
    let level: Solution = this;
    let inner = IDENTITY_FRAME;
    for (const [depth, id] of path.entries()) {
      const i = level.instances.find((x) => x.id === id);
      if (!i) return failed('unresolved', 'The component it was on is no longer there');
      if (i.suppressed) return failed('inactive', `‘${i.name}’ is suppressed`);
      const placed = level.frames.get(id);
      if (!placed) return failed('unresolved', `What ‘${i.name}’ shows cannot be shown here`);
      if (depth > 0) inner = composeFrames(inner, placed);
      const configurationId = i.configurationId ?? null;
      if (depth < path.length - 1) {
        if (i.of.kind === 'part') break;
        level = this.solver.solution(i.of.assemblyId, configurationId);
        continue;
      }
      const instance = path[0] as Id;
      if (origin) return at(instance, inner, origin);
      if (i.of.kind === 'assembly') break;
      const part = this.solver.geometryOf(i.of.partId, configurationId);
      if (!part) return failed('pending', `‘${i.name}’ is still being built`);
      const geometry = part(k.ref);
      if (!geometry) return failed('unresolved', `‘${i.name}’ no longer has the ${kind} it uses`);
      return at(instance, inner, geometry);
    }
    return failed('unresolved', 'The component it was on is no longer there');
  }
}
