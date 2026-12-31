/**
 * Repeats a component on the other holes like the one it is fastened to: the same part with the same
 * mate, in one step. While the holes are chosen the copies are drawn in place, but the document has
 * none of them yet.
 */

import type { Expr, Frame, Id, Instance, Marker, Mate, Vec3 } from '@wren-cad/contracts';
import {
  type AssemblyLeaf,
  composeFrames,
  connectorFrame,
  framePoint,
  nextInstanceName,
  nextMateName,
  ulid,
} from '@wren-cad/document';
import { type Hole, holesLike, mayHaveMore } from './holes';
import type { AssemblySession, MateSide } from './session';

export interface RepeatTool {
  kind: 'repeat';
  instanceId: Id;
  mateId: Id;
  /** Names of the holes that get a copy. */
  on: readonly string[];
}

/** A hole a copy can go on. */
export interface Spot extends Hole {
  label: string;
  /** Where the copy is, in the assembly. */
  pose: Frame;
  /** The circle, in the assembly. */
  rim: Vec3[];
}

/** First in the path of a copy that is only drawn. */
const COPY = 'copy:';
const RIM = 48;
/** px around a hole that still count as the hole. */
const NEAR = { mouse: 10, touch: 22 };

/** `-(x)`, or the number itself with the other sign. */
export function negated(expr: Expr): Expr {
  const number = /^\s*(-?)\s*(\d+(?:\.\d+)?\s*[a-z]*)\s*$/i.exec(expr);
  if (!number) return `-(${expr})`;
  return number[1] || Number.parseFloat(number[2] as string) === 0
    ? (number[2] as string)
    : `-${number[2]}`;
}

/** `half` turn, plus or minus `angle`; undefined for none. */
function turned(angle: Expr | undefined, half: boolean, sign: 1 | -1): Expr | undefined {
  if (angle === undefined) return half ? '180 deg' : undefined;
  const number = /^\s*(-?\d+(?:\.\d+)?)\s*(?:deg)?\s*$/.exec(angle)?.[1];
  if (number !== undefined) {
    const sum = ((((half ? 180 : 0) + sign * Number(number)) % 360) + 360) % 360;
    return sum === 0 ? undefined : `${sum} deg`;
  }
  if (half) return `180 deg ${sign < 0 ? '-' : '+'} (${angle})`;
  return sign < 0 ? negated(angle) : angle;
}

/**
 * The offsets that hold a component as `mate` does, on a hole whose axis runs the other way.
 * `level`: the x axis of the hole's own frame did not turn with it (`frameAlong`).
 */
export function mirroredMate(mate: Mate, side: MateSide, level: boolean): Mate {
  const { flip, offset, ...rest } = mate;
  const onHole = side === 'b';
  // The offsets are along and about the frame of side b: that is the hole's, or the component's.
  const distance = offset?.distance && onHole ? negated(offset.distance) : offset?.distance;
  const angle = turned(offset?.angle, !level, onHole ? -1 : 1);
  const held = { ...(distance ? { distance } : {}), ...(angle ? { angle } : {}) };
  return {
    ...rest,
    ...(flip ? {} : { flip: true }),
    ...(Object.keys(held).length > 0 ? { offset: held } : {}),
  };
}

export class Repeat {
  constructor(private readonly s: AssemblySession) {}

  get open(): RepeatTool | null {
    const { tool } = this.s.view.get();
    return tool?.kind === 'repeat' ? tool : null;
  }

  /** The mate that holds a component on a hole, when there may be others like that hole. */
  mateOf(id: Id): { mate: Mate; side: MateSide } | null {
    const { s } = this;
    for (const mate of s.assembly?.mates ?? []) {
      if (mate.type !== 'fasten' || mate.suppressed || s.mateResult(mate.id).state !== 'ok')
        continue;
      for (const [own, side] of [
        ['a', 'b'],
        ['b', 'a'],
      ] as const) {
        const { ref, at } = mate[side];
        if (mate[own].ref.path?.[0] !== id || !ref.path || ref.path[0] === id || at) continue;
        const record = s.shapeAt(ref.path)?.record;
        if (record && mayHaveMore(record, ref)) return { mate, side };
      }
    }
    return null;
  }

  /** Starts to choose the holes, with those that are next to its own. */
  start(id: Id): void {
    const found = this.mateOf(id);
    const spots = found ? this.find(id, found) : [];
    const name = this.s.instance(id)?.name ?? '';
    if (!found || spots.length === 0) {
      const text = found
        ? `There is no other free hole like the one ${name} is in`
        : `Fasten ${name} to a hole first. It can then be repeated on the others like it`;
      return void this.s.say(text);
    }
    const on = spots.filter((h) => h.near).map((h) => h.name);
    this.s.openTool({ kind: 'repeat', instanceId: id, mateId: found.mate.id, on });
  }

  /** The name of the component the holes are in. */
  get target(): string {
    const { open } = this;
    const mate = this.s.mate(open?.mateId);
    if (!open || !mate) return '';
    const other = mate.a.ref.path?.[0] === open.instanceId ? mate.b : mate.a;
    return this.s.instance(other.ref.path?.[0])?.name ?? '';
  }

  private last: { key: unknown; spots: Spot[] } | null = null;

  spots(): readonly Spot[] {
    const { open, s } = this;
    const mate = s.mate(open?.mateId);
    if (!open || !mate) return [];
    const key = s.solved;
    if (this.last?.key !== key) {
      const side = mate.a.ref.path?.[0] === open.instanceId ? 'b' : 'a';
      this.last = { key, spots: this.find(open.instanceId, { mate, side }) };
    }
    return this.last.spots;
  }

  private find(id: Id, { mate, side }: { mate: Mate; side: MateSide }): Spot[] {
    const { s } = this;
    const { ref } = mate[side];
    const leaf = s.placedAt(ref.path);
    const record = leaf && s.shapes.get(leaf)?.record;
    const own = leaf && s.shapes.geometryOf(leaf.partId, leaf.configurationId)?.(ref);
    const from = own && connectorFrame(own);
    const me = s.instance(id);
    const pose = s.solved.frames.get(id);
    const radius = own && 'radius' in own ? own.radius : undefined;
    if (!leaf || !record || !own || !from || !me || !pose || radius === undefined) return [];
    // Another of the same is there already.
    const taken = (s.assembly?.instances ?? []).flatMap((i) => {
      const same = i.id !== id && JSON.stringify(i.of) === JSON.stringify(me.of) && !i.suppressed;
      const there = same && s.solved.frames.get(i.id);
      return there ? [there.origin] : [];
    });
    return holesLike(record, ref)
      .flatMap((h): Omit<Spot, 'label'>[] => {
        const [a, b] = [from.origin, h.center].map((p) => framePoint(leaf.frame, p)) as [
          Vec3,
          Vec3,
        ];
        const origin = pose.origin.map((v, k) => v + (b[k] as number) - (a[k] as number)) as Vec3;
        if (taken.some((t) => Math.hypot(...t.map((v, k) => v - (origin[k] as number))) < 0.01))
          return [];
        const round = composeFrames(leaf.frame, { ...from, origin: h.center });
        const rim = Array.from({ length: RIM + 1 }, (_, k): Vec3 => {
          const angle = (2 * Math.PI * k) / RIM;
          return framePoint(round, [radius * Math.cos(angle), radius * Math.sin(angle), 0]);
        });
        return [{ ...h, pose: { ...pose, origin }, rim }];
      })
      .map((h, k) => ({ ...h, label: `Hole ${k + 1}` }));
  }

  chosen(): Spot[] {
    const on = this.open?.on ?? [];
    return this.spots().filter((h) => on.includes(h.name));
  }

  toggle(name: string): void {
    const { open } = this;
    if (!open) return;
    const on = open.on.includes(name) ? open.on.filter((n) => n !== name) : [...open.on, name];
    this.s.setTool({ ...open, on });
  }

  setAll(on: boolean): void {
    const { open } = this;
    if (open) this.s.setTool({ ...open, on: on ? this.spots().map((h) => h.name) : [] });
  }

  /** The copies, as they would be drawn. */
  copies(placed: readonly AssemblyLeaf[]): AssemblyLeaf[] {
    const { open } = this;
    if (!open) return [];
    const own = placed.filter((l) => l.path[0] === open.instanceId);
    const home = this.s.solved.frames.get(open.instanceId)?.origin;
    return this.chosen().flatMap(({ name, pose }) =>
      own.map((l) => ({
        ...l,
        path: [`${COPY}${name}`, ...l.path.slice(1)],
        frame: {
          ...l.frame,
          origin: l.frame.origin.map(
            (v, k) => v + (pose.origin[k] as number) - (home?.[k] as number),
          ) as Vec3,
        },
      })),
    );
  }

  markers(): Marker[] {
    const on = this.open?.on ?? [];
    return this.spots().map(
      ({ name, rim }): Marker => ({
        kind: 'polyline',
        points: rim,
        tone: on.includes(name) ? 'accent' : 'muted',
      }),
    );
  }

  /** The hole at a point of the view, or the one whose copy was hit (`path`). */
  at(x: number, y: number, pointerType: string, path?: readonly Id[]): Spot | null {
    const near = pointerType === 'touch' ? NEAR.touch : NEAR.mouse;
    let best: { spot: Spot; far: number } | null = null;
    for (const spot of this.spots()) {
      const middle = this.s.onScreen(framePointOf(spot.rim));
      if (!middle?.visible) continue;
      const wide = Math.max(
        ...spot.rim.map((p) => {
          const q = this.s.onScreen(p);
          return q ? Math.hypot(q.x - middle.x, q.y - middle.y) : 0;
        }),
      );
      const far = Math.hypot(x - middle.x, y - middle.y);
      if (far <= wide + near && far < (best?.far ?? Number.POSITIVE_INFINITY)) best = { spot, far };
    }
    if (best) return best.spot;
    const copy = path?.[0]?.startsWith(COPY) ? path[0].slice(COPY.length) : null;
    return this.spots().find((h) => h.name === copy) ?? null;
  }

  /** Makes the copies with their mates, as one step. */
  place(): void {
    const { s, open } = this;
    const { assembly } = s;
    const [me, mate] = [s.instance(open?.instanceId), s.mate(open?.mateId)];
    const chosen = this.chosen();
    if (!open || !assembly || !me || !mate || chosen.length === 0) return void s.leaveTool();
    const own: MateSide = mate.a.ref.path?.[0] === me.id ? 'a' : 'b';
    const side: MateSide = own === 'a' ? 'b' : 'a';
    const { ref } = mate[side];
    const leaf = s.placedAt(ref.path);
    const geometry = leaf && s.shapes.geometryOf(leaf.partId, leaf.configurationId);
    const x = (name: string) => {
      const g = geometry?.({ ...ref, name });
      return g && connectorFrame(g)?.x;
    };
    const home = x(ref.name);
    const { fingerprint: _of, ...there } = ref; // it describes the hole of the original
    const next = { instances: [...assembly.instances], mates: [...assembly.mates] };
    const instances: Instance[] = [];
    const mates: Mate[] = [];
    for (const { name, pose, reversed } of chosen) {
      const { fixed: _fixed, id: _id, ...like } = me;
      const copy: Instance = {
        ...like,
        id: ulid(),
        name: nextInstanceName(next, baseName(me.name)),
        placement: pose,
      };
      const its = x(name);
      const level = !!home && !!its && home.every((v, k) => Math.abs(v - (its[k] ?? 0)) < 1e-6);
      const made: Mate = {
        ...(reversed ? mirroredMate(mate, side, level) : mate),
        id: ulid(),
        name: nextMateName(next, mate.type),
        [own]: {
          ...mate[own],
          ref: { ...mate[own].ref, path: [copy.id, ...(mate[own].ref.path ?? []).slice(1)] },
        },
        [side]: { ref: { ...there, name } },
      };
      next.instances.push(copy);
      next.mates.push(made);
      instances.push(copy);
      mates.push(made);
    }
    const n = instances.length;
    const done = s.edit(
      [
        { kind: 'addInstances', assemblyId: s.id, instances },
        ...mates.map((m) => ({ kind: 'addMate', assemblyId: s.id, mate: m }) as const),
      ],
      `Repeat ${me.name} on ${n === 1 ? 'another hole' : `${n} holes`}`,
    );
    if (!done) return;
    s.leaveTool();
    s.select(instances.map((i) => i.id));
  }
}

/** "Screw M5" of "Screw M5 2": what a copy of it is counted by. */
export const baseName = (name: string): string => name.replace(/\s+\d+$/, '') || name;

/** The middle of a circle given by its points; the last one is the first again. */
const framePointOf = (rim: readonly Vec3[]): Vec3 =>
  [0, 1, 2].map(
    (k) => rim.slice(1).reduce((sum, p) => sum + (p[k] as number), 0) / (rim.length - 1),
  ) as Vec3;
