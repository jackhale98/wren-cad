// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Where the instances of an assembly are (M6, ADR-108, ADR-112 and ADR-115): the stored placements,
 * brought together from the geometry the mates name. Pure and synchronous: the geometry comes from
 * the part cache, so no kernel is involved.
 *
 * What is fastened together is one body; the other mates are joints between those bodies
 * (`mates/system.ts`). Mates are taken in the order they were made, so when they disagree the
 * newest one is the one that needs attention.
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
  MateType,
  Vec3,
  WrenDoc,
} from '@wren-cad/contracts';
import { assemblyContains, findAssembly, instanceSource } from './assemblies';
import { connectorFrame } from './connector-frames';
import { scopeOf } from './evaluate';
import { expressionEngine } from './expressions';
import { composeFrames, IDENTITY_FRAME, invertFrame, tidyFrame } from './frames';
import { apart, conditions, cross, dot, HOLDS, mateLeaves, mateUses } from './mates/joint';
import { drive, holdsAt, join, measure, moveAlong, type Placed, turnAbout } from './mates/move';
import { type Joint, JointSystem } from './mates/system';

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
  | 'inactive';

export interface MateResult {
  state: MateState;
  /** Why it is not `ok`, for the user. */
  reason?: string;
  /** Of a conflict: the mates that hold its sides elsewhere. */
  with?: readonly Id[];
  /** Of a conflict: how far its sides are from meeting, mm and rad. */
  apart?: { distance: number; angle: number };
  /** The geometry that a part no longer has. */
  lost?: LostGeometry;
}

/** What a mate uses, in the part (and its configuration, `null` = Default) that had it. */
export interface LostGeometry {
  partId: Id;
  configurationId: Id | null;
  ref: EntityRef;
}

/** What a component can still do, each mate taken together with all others. */
export interface InstanceFreedom {
  /** Independent axes it can turn about, and directions it can slide in. */
  turns: number;
  slides: number;
  /** Nothing it is mated to, at any remove, is fixed: it all moves about together. */
  floating: boolean;
}

/** A component being dragged, from the press to the release. */
export interface AssemblyMotion {
  /** What may move with it, itself included. */
  readonly moves: ReadonlySet<Id>;
  /**
   * Where all of that is when the point that is held goes to `target`, as far as the mates let it.
   * With `sight`, the direction someone looks along, anywhere on that line through `target` will do:
   * what slides towards the eye stays under the pointer.
   */
  to(target: Vec3, sight?: Vec3): InstancePoses;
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
  /** What is fastened together with this instance, itself included. */
  groupOf(instanceId: Id): RigidGroup;
  /** Independent ways to move of the whole assembly; null while a mate waits for geometry. */
  readonly freedom: number | null;
  /** Null for an instance that takes no part, and while a mate waits for geometry. */
  freedomOf(instanceId: Id): InstanceFreedom | null;
  /** The mates that already hold everything this one does; empty when it adds something. */
  impliedBy(mateId: Id): readonly Id[];
  /** Where a mate is on what its type leaves free: mm along its z axis, rad about it. */
  measure(mateId: Id): { distance?: number; angle?: number };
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
 * How a new mate lies: the way that turns `a` least, by quarter turns about the axis where the type
 * holds that. `flip` when the side is known already (two flat faces touch). Both frames are in the
 * assembly's.
 */
export function easiestFit(
  a: Frame,
  b: Frame,
  type: MateType = 'fasten',
  flip?: boolean,
): { flip: boolean; turns: number } {
  const uses = mateUses(type);
  if (!uses.flip) return { flip: false, turns: 0 };
  let best = { flip: true, turns: 0 };
  let most = Number.NEGATIVE_INFINITY;
  for (const side of flip === undefined ? [false, true] : [flip]) {
    for (const turns of uses.angle ? [0, 1, 2, 3] : [0]) {
      const t = mateTarget(b, { distance: 0, angle: (turns * Math.PI) / 2, flip: side });
      const turn = uses.angle ? dot(a.x, t.x) + dot(cross(a.z, a.x), cross(t.z, t.x)) : 0;
      const same = dot(a.z, t.z) + turn;
      if (same <= most + 1e-9) continue;
      most = same;
      best = { flip: side, turns };
    }
  }
  return best;
}

/** This close to where it is stored an instance is exactly there: solving again moves nothing. */
const STORED = { distance: 1e-6, angle: 1e-8 };

interface Group {
  /** Each member in the group's own frame; for the fixed group that is the assembly's. */
  members: Map<Id, Frame>;
  fixed: boolean;
  /** Its position in the solver's list. */
  body: number;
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

  /**
   * Where the mates have put components that are stored elsewhere, because a part has changed since:
   * by assembly, this one and those in it. One that waits for the geometry of a part is not listed,
   * nor one that is shown in another configuration than its own.
   */
  unstored(assemblyId: Id): Map<Id, InstancePoses> {
    const out = new Map<Id, InstancePoses>();
    const add = (id: Id) => {
      if (out.has(id)) return;
      const s = this.solution(id);
      if (!s.waiting) out.set(id, s.unstored());
      for (const { id: instance, of, configurationId } of s.instances) {
        if (of.kind !== 'assembly' || !s.frames.has(instance)) continue;
        const own = findAssembly(this.doc, of.assemblyId)?.activeConfigurationId;
        if (configurationId === own) add(of.assemblyId);
      }
    };
    add(assemblyId);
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
   * The placements a new or changed mate gives: `a`'s side goes to `b`, with everything that hangs
   * on it; `b`'s side comes instead when only `a`'s is held. Empty when both are where the mate
   * wants them; not ok when the other mates do not let them meet.
   */
  poseMate(assemblyId: Id, mate: Mate): Found<InstancePoses> {
    const s = this.solution(assemblyId).without(mate);
    const r = s.fit(mate);
    if (!r.ok) return r;
    const joint = s.jointOf(mate, r.value);
    const at = join(s.system, joint);
    if (at) return { ok: true, value: s.poses(at) };
    return { ok: false, why: { ...s.refused(joint), with: s.between(r.value) } };
  }

  /** The placements that put an instance's own origin at `value` on one of the assembly's axes. */
  moveTo(assemblyId: Id, instanceId: Id, axis: 0 | 1 | 2, value: number): Found<InstancePoses> {
    const s = this.solution(assemblyId);
    return s.moved(instanceId, (body, at) =>
      moveAlong(s.system, body, at, axis, value - at.origin[axis]),
    );
  }

  /** The placements that turn an instance about an axis of the assembly through its own origin. */
  turn(assemblyId: Id, instanceId: Id, axis: 0 | 1 | 2, angle: number): Found<InstancePoses> {
    const s = this.solution(assemblyId);
    const u: Vec3 = [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0];
    return s.moved(instanceId, (body, at) => turnAbout(s.system, body, at, u, angle));
  }

  /** The placements that bring what a mate leaves free to a value (`measure`). */
  drive(
    assemblyId: Id,
    mateId: Id,
    key: 'distance' | 'angle',
    value: number,
  ): Found<InstancePoses> {
    const s = this.solution(assemblyId);
    const joint = s.jointFor(mateId);
    const at = joint && drive(s.system, joint, key, value);
    return at ? { ok: true, value: s.poses(at) } : failed('conflict', OUT_OF_REACH);
  }

  /** Starts a drag of an instance by a point of the assembly's frame; null when it is held. */
  motion(assemblyId: Id, instanceId: Id, grab: Vec3): AssemblyMotion | null {
    return this.solution(assemblyId).motion(instanceId, grab);
  }
}

const OUT_OF_REACH = 'The mates don’t let it go there';
const HELD = 'Both sides are already held in place, and not where this mate would put them';
const FASTENED = 'Both sides are already fastened together another way';
const NO_MEETING = 'The other mates don’t let its two sides meet';

interface Fit {
  a: Side;
  /** Where `a`'s frame has to lie. */
  b: Side;
}

/** One way to divide an assembly into bodies and joints, solved. */
interface Arrangement {
  /** Body 0 is what does not move; the others are in tree order. */
  bodies: Group[];
  groups: ReadonlyMap<Id, Group>;
  results: Map<Id, MateResult>;
  /** The mates of the solver's joints. */
  joints: Mate[];
  system: JointSystem;
}

/** One assembly in one configuration, solved. */
class Solution implements SolvedAssembly {
  readonly frames = new Map<Id, Frame>();
  readonly mates: ReadonlyMap<Id, MateResult>;
  readonly system: JointSystem;
  private readonly fits: ReadonlyMap<Id, Found<Fit>>;
  private readonly by: Arrangement;

  constructor(
    private readonly solver: AssemblySolver,
    private readonly assemblyId: Id,
    readonly instances: readonly Instance[],
    private readonly list: readonly Mate[],
  ) {
    const { doc } = solver;
    for (const i of instances) {
      const inside = i.of.kind === 'assembly' && assemblyContains(doc, i.of.assemblyId, assemblyId);
      if (!i.suppressed && !inside && instanceSource(doc, i.of)) this.frames.set(i.id, i.placement);
    }
    this.fits = new Map(
      list.map((m) => [m.id, m.suppressed ? failed('inactive', 'Suppressed') : this.fit(m)]),
    );
    this.by = this.arrange();
    this.mates = this.by.results;
    this.system = this.by.system;
    for (const [id, f] of this.framesAt(this.system.bodies.map((b) => b.frame))) {
      this.frames.set(id, f);
    }
  }

  /** The same assembly as it would be without this mate. */
  without(mate: Mate): Solution {
    const rest = this.list.filter((m) => m.id !== mate.id);
    return new Solution(this.solver, this.assemblyId, this.instances, rest);
  }

  // ------------------------------------------------------------------ solving

  /**
   * What is fastened is one body. Where a joint cannot hold because of a fasten that is newer, that
   * one becomes a joint as well: it is then set aside in its turn.
   */
  private arrange(): Arrangement {
    const loose = new Set<Id>();
    const asked = new Set<Id>();
    let now = this.divide(loose);
    for (let round = 0; round < 8; round++) {
      const suspect = now.joints.flatMap((m, j) => {
        if (!now.system.aside.has(j)) return [];
        const newer = this.path(now, m).filter(
          (id) =>
            this.orderOf(id) > this.orderOf(m.id) &&
            !asked.has(id) &&
            !loose.has(id) &&
            this.typeOf(id) === 'fasten',
        );
        return newer.length > 0 ? [{ id: m.id, fasten: newer.at(-1) as Id }] : [];
      })[0];
      if (!suspect) break;
      asked.add(suspect.fasten);
      const next = this.divide(new Set([...loose, suspect.fasten]));
      const j = next.joints.findIndex((m) => m.id === suspect.id);
      if (next.system.aside.has(j)) continue;
      loose.add(suspect.fasten);
      now = next;
    }
    for (const [j, m] of now.joints.entries()) {
      if (!now.system.aside.has(j)) continue;
      const joint = now.system.joints[j] as Joint;
      now.results.set(m.id, { ...this.refused(joint, now.system), with: this.path(now, m) });
    }
    return now;
  }

  private orderOf(mateId: Id): number {
    return this.list.findIndex((m) => m.id === mateId);
  }

  private typeOf(mateId: Id) {
    return this.list.find((m) => m.id === mateId)?.type;
  }

  private divide(loose: ReadonlySet<Id>): Arrangement {
    const ground: Group = { members: new Map(), fixed: true, body: 0 };
    const groups = new Map<Id, Group>();
    const results = new Map<Id, MateResult>();
    const joints: Mate[] = [];
    for (const { id, fixed, placement } of this.instances) {
      if (!this.frames.has(id)) continue;
      if (fixed) ground.members.set(id, placement);
      const own = { members: new Map([[id, IDENTITY_FRAME]]), fixed: false, body: 0 };
      groups.set(id, fixed ? ground : own);
    }
    const of = (s: Side): Group =>
      (s.instance === null ? undefined : groups.get(s.instance)) ?? ground;
    for (const m of this.list) {
      const fit = this.fits.get(m.id) as Found<Fit>;
      results.set(m.id, fit.ok ? { state: 'ok' } : fit.why);
      if (!fit.ok) continue;
      if (m.type !== 'fasten' || loose.has(m.id)) {
        joints.push(m);
        continue;
      }
      const { a, b } = fit.value;
      const [ga, gb] = [of(a), of(b)];
      const [fa, fb] = [inGroup(ga, a), inGroup(gb, b)];
      if (ga === gb) {
        const off = apart(HOLDS.fasten, fa, fb);
        if (holdsAt(off)) continue;
        const reason = ga.fixed ? HELD : FASTENED;
        results.set(m.id, { state: 'conflict', reason, apart: off });
        continue;
      }
      // The fixed group keeps its frame, else the larger one does.
      const keepA = ga.fixed || (!gb.fixed && ga.members.size > gb.members.size);
      const by = keepA ? composeFrames(fa, invertFrame(fb)) : composeFrames(fb, invertFrame(fa));
      const [into, from] = keepA ? [ga, gb] : [gb, ga];
      for (const [id, frame] of from.members) {
        into.members.set(id, composeFrames(by, frame));
        groups.set(id, into);
      }
    }
    // Every group is where its first instance in the tree is stored.
    const bodies = [ground];
    const frames = [IDENTITY_FRAME];
    for (const { id, placement } of this.instances) {
      const g = groups.get(id);
      if (!g || g.fixed || g.body > 0) continue;
      g.body = bodies.length;
      bodies.push(g);
      frames.push(composeFrames(placement, invertFrame(g.members.get(id) as Frame)));
    }
    const system = new JointSystem(
      frames.map((frame, i) => ({ frame, fixed: i === 0 })),
      joints.map((m) => {
        const { a, b } = (this.fits.get(m.id) as { value: Fit }).value;
        const [ga, gb] = [of(a), of(b)];
        const [fa, fb] = [inGroup(ga, a), inGroup(gb, b)];
        return { a: ga.body, b: gb.body, holds: HOLDS[m.type], fa, fb };
      }),
    ).solve();
    const now = { bodies, groups, results, joints, system };
    for (const [id, r] of results) {
      const m = r.state === 'conflict' && this.list.find((x) => x.id === id);
      if (m) results.set(id, { ...r, with: this.path(now, m) });
    }
    return now;
  }

  /** Why a joint cannot hold, and how far off it is. */
  refused(j: Joint, system = this.system): Failure {
    const off = apart(
      j.holds,
      composeFrames(system.frame(j.a), j.fa),
      composeFrames(system.frame(j.b), j.fb),
    );
    const stiff = (i: number) => system.baseOf(i) < 0 && !system.freedom().loose[i];
    const reason = stiff(j.a) && stiff(j.b) ? HELD : j.a === j.b ? FASTENED : NO_MEETING;
    return { state: 'conflict', reason, apart: off };
  }

  /** The mates, of these, that hold two sides to each other the shortest way; what is fixed is one. */
  between(fit: Fit, by = this.by, use: (m: Mate) => boolean = () => true): Id[] {
    const at = (s: Side): Id | null => {
      const i = this.instances.find((x) => x.id === s.instance);
      return i && !i.fixed ? i.id : null;
    };
    const edges = this.list.flatMap((m) => {
      const f = this.fits.get(m.id);
      const aside = by.joints.findIndex((x) => x.id === m.id);
      const holds =
        by.results.get(m.id)?.state === 'ok' && !(aside >= 0 && by.system.aside.has(aside));
      return holds && f?.ok && use(m)
        ? [{ id: m.id, ends: [at(f.value.a), at(f.value.b)] as const }]
        : [];
    });
    const [from, to] = [at(fit.a), at(fit.b)];
    const before = new Map<Id | null, Id | null>([[from, from]]);
    for (const x of before.keys()) {
      for (const { ends } of edges) {
        const next = ends[0] === x ? ends[1] : ends[1] === x ? ends[0] : undefined;
        if (next !== undefined && !before.has(next)) before.set(next, x);
      }
      if (before.has(to)) break;
    }
    const out: Id[] = [];
    let x = to;
    while (x !== from && before.has(x)) {
      const next = before.get(x) as Id | null;
      for (const { id, ends } of edges) {
        if (ends.includes(x) && ends.includes(next)) out.push(id);
      }
      x = next;
    }
    return out.sort((x, y) => this.orderOf(x) - this.orderOf(y));
  }

  /** What holds the two sides of a mate without it; of one body, what fastens them. */
  private path(by: Arrangement, m: Mate): Id[] {
    const f = this.fits.get(m.id);
    if (!f?.ok) return [];
    const at = ({ instance }: Side) =>
      (instance === null ? undefined : by.groups.get(instance)) ?? by.bodies[0];
    const one = at(f.value.a) === at(f.value.b);
    return this.between(f.value, by, (x) => x.id !== m.id && (!one || x.type === 'fasten'));
  }

  // ------------------------------------------------------------------ what it is

  groupOf(instanceId: Id): RigidGroup {
    const g = this.by.groups.get(instanceId);
    return { members: new Set(g?.members.keys() ?? [instanceId]), fixed: g?.fixed ?? false };
  }

  /** A mate waits for the geometry of a part. */
  get waiting(): boolean {
    return [...this.mates.values()].some((r) => r.state === 'pending');
  }

  /** The components that are not where they are stored. */
  unstored(): InstancePoses {
    const poses: InstancePoses = {};
    for (const { id, placement } of this.instances) {
      const f = this.frames.get(id);
      if (f && f !== placement) poses[id] = tidyFrame(f) ?? f;
    }
    return poses;
  }

  get freedom(): number | null {
    return this.waiting ? null : this.system.freedom().total;
  }

  freedomOf(instanceId: Id): InstanceFreedom | null {
    const g = this.by.groups.get(instanceId);
    if (!g || this.waiting) return null;
    const own = this.system.freedom().bodies[g.body];
    return own ? { ...own, floating: this.system.baseOf(g.body) >= 0 } : null;
  }

  impliedBy(mateId: Id): readonly Id[] {
    const j = this.by.joints.findIndex((m) => m.id === mateId);
    const joint = this.system.joints[j];
    const m = this.by.joints[j];
    if (!joint || !m || this.system.aside.has(j)) return this.impliedFasten(mateId);
    if (joint.a === joint.b) return this.path(this.by, m);
    const said = this.system.freedom().implied.get(j);
    if (!said || said.conditions < conditions(joint.holds)) return [];
    return said.by.map((k) => (this.by.joints[k] as Mate).id);
  }

  /** A fasten between two that were already one body. */
  private impliedFasten(mateId: Id): readonly Id[] {
    const at = this.list.findIndex((m) => m.id === mateId);
    const m = this.list[at];
    const f = m && this.fits.get(m.id);
    if (m?.type !== 'fasten' || !f?.ok || this.mates.get(mateId)?.state !== 'ok') return [];
    return this.between(f.value, this.by, (x) => x.type === 'fasten' && this.orderOf(x.id) < at);
  }

  measure(mateId: Id): { distance?: number; angle?: number } {
    const j = this.jointFor(mateId);
    const type = this.typeOf(mateId);
    if (!j || !type) return {};
    const leaves = mateLeaves(type);
    const now = measure(
      composeFrames(this.system.frame(j.a), j.fa),
      composeFrames(this.system.frame(j.b), j.fb),
    );
    return {
      ...(leaves.distance ? { distance: now.distance } : {}),
      ...(leaves.angle ? { angle: now.angle } : {}),
    };
  }

  // ------------------------------------------------------------------ moving it

  /** The solver's joint of a mate that holds and is one. */
  jointFor(mateId: Id): Joint | null {
    const j = this.by.joints.findIndex((m) => m.id === mateId);
    return j < 0 || this.system.aside.has(j) ? null : (this.system.joints[j] ?? null);
  }

  /** The joint a mate that is not in this solution would be. */
  jointOf(m: Mate, { a, b }: Fit): Joint {
    const [ga, gb] = [this.groupFor(a), this.groupFor(b)];
    const [fa, fb] = [inGroup(ga, a), inGroup(gb, b)];
    return { a: ga.body, b: gb.body, holds: HOLDS[m.type], fa, fb };
  }

  private groupFor({ instance }: Side): Group {
    const own = instance === null ? undefined : this.by.groups.get(instance);
    return own ?? (this.by.bodies[0] as Group);
  }

  /** Every instance when the bodies are at these places; one that has not moved keeps its frame. */
  private framesAt(at: Placed): Map<Id, Frame> {
    const out = new Map<Id, Frame>();
    for (const { id, placement } of this.instances) {
      const g = this.by.groups.get(id);
      const own = g?.members.get(id);
      const body = g && at[g.body];
      if (!own || !body) continue;
      const f = composeFrames(body, own);
      const off = apart(HOLDS.fasten, f, placement);
      const same = off.distance <= STORED.distance && off.angle <= STORED.angle;
      out.set(id, same ? placement : f);
    }
    return out;
  }

  /** The placements to store for the bodies that go somewhere, and all that hangs with them. */
  poses(at: Placed): InstancePoses {
    const moved = new Set<number>();
    this.system.bodies.forEach(({ frame }, i) => {
      const off = apart(HOLDS.fasten, at[i] as Frame, frame);
      const base = this.system.baseOf(i);
      if (off.distance > 1e-9 || off.angle > 1e-11) moved.add(base < 0 ? -1 : base);
    });
    const poses: InstancePoses = {};
    for (const [id, f] of this.framesAt(at)) {
      const { body } = this.by.groups.get(id) as Group;
      const placement = this.instances.find((i) => i.id === id)?.placement;
      if (moved.has(this.system.baseOf(body)) && f !== placement) poses[id] = tidyFrame(f) ?? f;
    }
    return poses;
  }

  moved(instanceId: Id, how: (body: number, at: Frame) => Placed | null): Found<InstancePoses> {
    const g = this.by.groups.get(instanceId);
    const at = this.frames.get(instanceId);
    const to = g && at && how(g.body, at);
    return to ? { ok: true, value: this.poses(to) } : failed('conflict', OUT_OF_REACH);
  }

  motion(instanceId: Id, grab: Vec3): AssemblyMotion | null {
    const g = this.by.groups.get(instanceId);
    if (!g || g.fixed) return null;
    const { joints, aside, bodies } = this.system;
    const system = new JointSystem(
      bodies,
      joints.filter((_, j) => !aside.has(j)),
    );
    const reach = new Set(system.reach(g.body).bodies);
    if (reach.size === 0) return null;
    const held = composeFrames(invertFrame(system.frame(g.body)), {
      ...IDENTITY_FRAME,
      origin: grab,
    }).origin;
    const moves = new Set(
      [...reach].flatMap((b) => [...(this.by.bodies[b] as Group).members.keys()]),
    );
    return {
      moves,
      to: (target, sight) => {
        system.drag(g.body, held, target, sight);
        const poses: InstancePoses = {};
        for (const [id, f] of this.framesAt(system.bodies.map((b) => b.frame))) {
          if (moves.has(id)) poses[id] = f;
        }
        return poses;
      },
    };
  }

  /** Both sides of a mate; `b`'s frame is where `a`'s has to lie. */
  fit(m: Mate): Found<Fit> {
    const a = this.find(m.a);
    if (!a.ok) return a;
    const b = this.find(m.b);
    if (!b.ok) return b;
    if (a.value.instance === b.value.instance) {
      return failed('unresolved', 'Both sides are on the same component');
    }
    const scope = scopeOf(this.solver.doc);
    const uses = mateUses(m.type);
    const at = { distance: 0, angle: 0, flip: uses.flip && m.flip === true };
    for (const [key, dimension] of [
      ['distance', 'length'],
      ['angle', 'angle'],
    ] as const) {
      const expr = m.offset?.[key];
      if (expr === undefined || !uses[key]) continue;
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
      if (!geometry) {
        const { why } = failed('unresolved', `‘${i.name}’ no longer has the ${kind} it uses`);
        const lost = { partId: i.of.partId, configurationId, ref: k.ref };
        return { ok: false, why: { ...why, lost } };
      }
      return at(instance, inner, geometry);
    }
    return failed('unresolved', 'The component it was on is no longer there');
  }
}

/** A side in the frame of its group. */
function inGroup(g: Group, { instance, frame }: Side): Frame {
  const at = instance === null ? undefined : g.members.get(instance);
  return at ? composeFrames(at, frame) : frame;
}
