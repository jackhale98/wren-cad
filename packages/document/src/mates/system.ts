// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The mate solver (M6 6.4, ADR-115; from spike S1): rigid bodies held together by joints, brought
 * together from where they are with as little movement as possible. Pure and synchronous.
 *
 * What is not joined to anything fixed hangs on its first body, which stays. The rest falls apart
 * into islands that do not affect each other. Each is solved by damped least squares; a joint that
 * cannot hold with the ones before it is set aside, so the newest one is the one to look at.
 *
 * A body is a unit quaternion and the position of its pivot, the middle of its joints. Lengths are
 * divided by the island's lever, so that a turn and a slide weigh about the same.
 */

import type { Frame, Vec3 } from '@wren-cad/contracts';
import { composeFrames, framePoint, invertFrame } from '../frames';
import { BlockCholesky } from './cholesky';
import { type Freedom, freedomOf, spanningTree, walk } from './freedom';
import { apart, axesOf, cross, dot, type Holds, length, minus, plus, snap } from './joint';

export interface Body {
  /** In the assembly's frame. */
  frame: Frame;
  /** It does not move. */
  fixed: boolean;
}

export interface Joint {
  /** Positions in the list of bodies. */
  a: number;
  b: number;
  holds: Holds;
  /** `a`'s frame and the target it has to lie on, each in the frame of its body. */
  fa: Frame;
  fb: Frame;
}

/** This close a joint holds: mm, and radians. Imported geometry is not more exact than this. */
export const HOLDS_WITHIN = { distance: 1e-4, angle: 1e-6 };
/** This close nothing is solved: a stored placement is rounded. */
const AT_REST = { distance: 1e-6, angle: 1e-8 };
/** Every scaled residual is below this when a solve is done. */
const DONE = 1e-11;
/** Bodies × steps that looking for a conflict may take (well under a second). */
const WORK = 100_000;

interface Rows {
  value: Float64Array;
  /** Twelve entries per row: turn and slide of `a`, then of `b`. */
  jac: Float64Array;
  a: Int32Array;
  b: Int32Array;
  /** Where the two meet in the matrix. */
  pair: Int32Array;
  count: number;
  cost: number;
  worst: number;
}

interface Island {
  bodies: number[];
  /** In the order they were given. */
  joints: number[];
  lever: number;
  matrix: BlockCholesky;
  rows: [Rows, Rows];
  step: Float64Array;
  saved: Float64Array;
}

/** Soft conditions of a drag: a point of a body goes to a target, and the body rather not turns. */
interface Pull {
  body: number;
  grab: Vec3;
  target: Vec3;
  /** Which way the hand looks (unit): how deep the point lies along that counts for little. */
  sight: Vec3 | null;
  from: [number, number, number, number];
}
/** How much it counts: enough that what slides towards the eye does not race away. */
const DEPTH = 0.1;
/** So little next to the joints that a target out of reach does not bend them. */
const PULL = 1e-2;
const UPRIGHT = 1e-3;

export interface SystemFreedom extends Freedom {
  /** Which bodies can move against the first body of what they hang on. */
  loose: boolean[];
}

export class JointSystem {
  /** Joints that cannot hold with the ones before them. */
  readonly aside = new Set<number>();
  private readonly n: number;
  private readonly q: Float64Array;
  private readonly w: Float64Array;
  private readonly r: Float64Array;
  private readonly pivot: Vec3[];
  /** Per joint: the origin from the pivot and the three axes, for `a` and then for `b`. */
  private readonly local: Float64Array;
  /** The body each floating group hangs on; −1 where it hangs on something fixed. */
  private readonly base: Int32Array;
  private readonly islands: Island[] = [];
  private readonly islandOf: Int32Array;
  /** Position in its island; −1 for what does not move. */
  private readonly slot: Int32Array;
  private readonly pairs: Int32Array;
  private readonly idle: number[] = [];
  private work = WORK;
  private known: SystemFreedom | null = null;

  constructor(
    private readonly given: readonly Body[],
    readonly joints: readonly Joint[],
  ) {
    const n = given.length;
    this.n = n;
    this.q = new Float64Array(n * 4);
    this.w = new Float64Array(n * 3);
    this.r = new Float64Array(n * 9);
    this.local = new Float64Array(joints.length * 24);
    this.pairs = new Int32Array(joints.length);
    this.base = new Int32Array(n).fill(-1);
    this.slot = new Int32Array(n).fill(-1);
    this.islandOf = new Int32Array(n).fill(-1);

    const sums = given.map(() => ({ at: [0, 0, 0] as Vec3, n: 0 }));
    for (const { a, b, fa, fb } of joints) {
      for (const [i, f] of [
        [a, fa],
        [b, fb],
      ] as const) {
        const s = sums[i]!;
        s.at = [s.at[0] + f.origin[0], s.at[1] + f.origin[1], s.at[2] + f.origin[2]];
        s.n++;
      }
    }
    this.pivot = sums.map((s) => s.at.map((v) => v / Math.max(1, s.n)) as Vec3);
    joints.forEach(({ a, b, fa, fb }, j) => {
      this.local.set([...minus(fa.origin, this.pivot[a]!), ...axesOf(fa).flat()], j * 24);
      this.local.set([...minus(fb.origin, this.pivot[b]!), ...axesOf(fb).flat()], j * 24 + 12);
    });
    given.forEach((b, i) => {
      this.put(i, b.frame);
    });
    this.divide();
  }

  /** Finds what hangs on what, and the islands. */
  private divide(): void {
    const { given, joints, n } = this;
    const groups = () => {
      const set = Int32Array.from({ length: n }, (_, i) => i);
      const find = (x: number): number => {
        let i = x;
        while (set[i] !== i) {
          set[i] = set[set[i]!]!;
          i = set[i]!;
        }
        return i;
      };
      // The lowest body stands for its group.
      const join = (a: number, b: number) => {
        const [x, y] = [find(a), find(b)];
        if (x !== y) set[Math.max(x, y)] = Math.min(x, y);
      };
      return { find, join };
    };
    const fixed = (i: number) => given[i]!.fixed;
    const all = groups();
    for (const { a, b } of joints) if (!fixed(a) && !fixed(b)) all.join(a, b);
    const attached = new Set<number>();
    for (const { a, b } of joints) {
      if (fixed(a) && !fixed(b)) attached.add(all.find(b));
      if (fixed(b) && !fixed(a)) attached.add(all.find(a));
    }
    for (let i = 0; i < n; i++) {
      if (!fixed(i) && !attached.has(all.find(i))) this.base[i] = all.find(i);
    }
    const stays = (i: number) => fixed(i) || this.base[i] === i;
    const apiece = groups();
    for (const { a, b } of joints) if (!stays(a) && !stays(b)) apiece.join(a, b);
    const members = new Map<number, { bodies: number[]; joints: number[] }>();
    for (let i = 0; i < n; i++) {
      if (stays(i)) continue;
      const root = apiece.find(i);
      const m = members.get(root) ?? { bodies: [], joints: [] };
      members.set(root, m);
      this.slot[i] = m.bodies.length;
      m.bodies.push(i);
    }
    joints.forEach(({ a, b }, j) => {
      const free = stays(a) ? b : a;
      if (a === b || stays(free)) this.idle.push(j);
      else members.get(apiece.find(free))!.joints.push(j);
    });
    for (const m of members.values()) {
      for (const b of m.bodies) this.islandOf[b] = this.islands.length;
      this.islands.push(this.island(m.bodies, m.joints));
    }
  }

  private island(bodies: number[], joints: number[]): Island {
    let sum = 0;
    let ends = 0;
    const edges: [number, number][] = [];
    let count = 6;
    for (const j of joints) {
      const { a, b, holds } = this.joints[j]!;
      count += rowsOf(holds);
      if (this.slot[a]! >= 0 && this.slot[b]! >= 0) edges.push([this.slot[a]!, this.slot[b]!]);
      for (const [i, o] of [
        [a, j * 24],
        [b, j * 24 + 12],
      ] as const) {
        if (this.slot[i]! < 0) continue;
        for (let k = 0; k < 3; k++) sum += this.local[o + k]! ** 2;
        ends++;
      }
    }
    const rows = (): Rows => ({
      value: new Float64Array(count),
      jac: new Float64Array(count * 12),
      a: new Int32Array(count),
      b: new Int32Array(count),
      pair: new Int32Array(count),
      count: 0,
      cost: 0,
      worst: 0,
    });
    const matrix = new BlockCholesky(bodies.length, edges);
    for (const j of joints) {
      const { a, b } = this.joints[j]!;
      this.pairs[j] = matrix.pair(this.slot[a]!, this.slot[b]!);
    }
    return {
      bodies,
      joints,
      lever: Math.max(1, Math.sqrt(sum / Math.max(1, ends))),
      matrix,
      rows: [rows(), rows()],
      step: new Float64Array(bodies.length * 6),
      saved: new Float64Array(bodies.length * 7),
    };
  }

  // ------------------------------------------------------------------ where the bodies are

  private put(i: number, f: Frame): void {
    this.q.set(quaternionOf(f), i * 4);
    this.w.set(framePoint(f, this.pivot[i]!), i * 3);
    rotation(this.q, i * 4, this.r, i * 9);
  }

  /** Where everything is now. */
  get bodies(): Body[] {
    return this.given.map(({ fixed }, i) => ({ frame: this.frame(i), fixed }));
  }

  /** The body a floating group hangs on; −1 for what hangs on something fixed. */
  baseOf(i: number): number {
    return this.base[i]!;
  }

  frame(i: number): Frame {
    const { r } = this;
    const o = i * 9;
    const f: Frame = {
      origin: [this.w[i * 3]!, this.w[i * 3 + 1]!, this.w[i * 3 + 2]!],
      x: [r[o]!, r[o + 3]!, r[o + 6]!],
      z: [r[o + 2]!, r[o + 5]!, r[o + 8]!],
    };
    const p = this.pivot[i]!;
    return { ...f, origin: framePoint(f, [-p[0], -p[1], -p[2]]) };
  }

  /** The two frames of a joint in the assembly's: `a`'s, and its target. */
  private ends(j: number): [Frame, Frame] {
    const { a, b, fa, fb } = this.joints[j]!;
    return [composeFrames(this.frame(a), fa), composeFrames(this.frame(b), fb)];
  }

  /** How far a joint is from holding. */
  apart(j: number): { distance: number; angle: number } {
    return apart(this.joints[j]!.holds, ...this.ends(j));
  }

  private within(joints: readonly number[], limit: { distance: number; angle: number }): boolean {
    return joints.every((j) => {
      const e = this.apart(j);
      return e.distance <= limit.distance && e.angle <= limit.angle;
    });
  }

  private save(s: Island, into = s.saved): Float64Array {
    s.bodies.forEach((b, i) => {
      for (let k = 0; k < 4; k++) into[i * 7 + k] = this.q[b * 4 + k]!;
      for (let k = 0; k < 3; k++) into[i * 7 + 4 + k] = this.w[b * 3 + k]!;
    });
    return into;
  }

  private restore(s: Island, from = s.saved): void {
    s.bodies.forEach((b, i) => {
      for (let k = 0; k < 4; k++) this.q[b * 4 + k] = from[i * 7 + k]!;
      for (let k = 0; k < 3; k++) this.w[b * 3 + k] = from[i * 7 + 4 + k]!;
      rotation(this.q, b * 4, this.r, b * 9);
    });
  }

  // ------------------------------------------------------------------ least squares

  private readonly ea = new Float64Array(12);
  private readonly eb = new Float64Array(12);

  /** Residuals and their derivatives where the bodies are now. */
  private evaluate(s: Island, joints: readonly number[], out: Rows, pull?: Pull): void {
    const { value, jac, a: ia, b: ib, pair } = out;
    const { ea, eb, w } = this;
    const scale = 1 / s.lever;
    let n = 0;
    let cost = 0;
    let worst = 0;
    const add = (v: number) => {
      value[n++] = v;
      cost += v * v;
      if (v > worst) worst = v;
      else if (-v > worst) worst = -v;
    };
    for (const j of joints) {
      const { a, b, holds } = this.joints[j]!;
      turn(this.r, a * 9, this.local, j * 24, ea);
      turn(this.r, b * 9, this.local, j * 24 + 12, eb);
      const la = this.slot[a]!;
      const lb = this.slot[b]!;
      const dx = w[a * 3]! + ea[0]! - w[b * 3]! - eb[0]!;
      const dy = w[a * 3 + 1]! + ea[1]! - w[b * 3 + 1]! - eb[1]!;
      const dz = w[a * 3 + 2]! + ea[2]! - w[b * 3 + 2]! - eb[2]!;
      const point = holds.along[0] && holds.along[1] && holds.along[2];
      for (let u = 0; u < 3; u++) {
        if (!holds.along[u as 0 | 1 | 2]) continue;
        // All three: along the assembly's axes, which do not turn with `b`.
        const ux = point ? (u === 0 ? 1 : 0) : eb[3 + u * 3]!;
        const uy = point ? (u === 1 ? 1 : 0) : eb[4 + u * 3]!;
        const uz = point ? (u === 2 ? 1 : 0) : eb[5 + u * 3]!;
        const o = n * 12;
        jac[o] = (ea[1]! * uz - ea[2]! * uy) * scale;
        jac[o + 1] = (ea[2]! * ux - ea[0]! * uz) * scale;
        jac[o + 2] = (ea[0]! * uy - ea[1]! * ux) * scale;
        jac[o + 3] = ux;
        jac[o + 4] = uy;
        jac[o + 5] = uz;
        const bx = point ? eb[0]! : eb[0]! + dx;
        const by = point ? eb[1]! : eb[1]! + dy;
        const bz = point ? eb[2]! : eb[2]! + dz;
        jac[o + 6] = (uy * bz - uz * by) * scale;
        jac[o + 7] = (uz * bx - ux * bz) * scale;
        jac[o + 8] = (ux * by - uy * bx) * scale;
        jac[o + 9] = -ux;
        jac[o + 10] = -uy;
        jac[o + 11] = -uz;
        ia[n] = la;
        ib[n] = lb;
        pair[n] = this.pairs[j]!;
        add((dx * ux + dy * uy + dz * uz) * scale);
      }
      if (holds.turn === 'free') continue;
      // z against z, then x against x, as whole vectors: the minimal conditions stall at 90°.
      for (let axis = 9; axis >= (holds.turn === 'all' ? 3 : 9); axis -= 6) {
        const [px, py, pz] = [ea[axis]!, ea[axis + 1]!, ea[axis + 2]!];
        const [tx, ty, tz] = [eb[axis]!, eb[axis + 1]!, eb[axis + 2]!];
        jac.fill(0, n * 12, (n + 3) * 12);
        let o = n * 12;
        jac[o + 1] = pz;
        jac[o + 2] = -py;
        jac[o + 7] = -tz;
        jac[o + 8] = ty;
        o += 12;
        jac[o] = -pz;
        jac[o + 2] = px;
        jac[o + 6] = tz;
        jac[o + 8] = -tx;
        o += 12;
        jac[o] = py;
        jac[o + 1] = -px;
        jac[o + 6] = -ty;
        jac[o + 7] = tx;
        for (let k = 0; k < 3; k++) {
          ia[n + k] = la;
          ib[n + k] = lb;
          pair[n + k] = this.pairs[j]!;
        }
        add(px - tx);
        add(py - ty);
        add(pz - tz);
      }
    }
    out.worst = worst;
    if (pull) {
      const { body, grab, target, sight, from } = pull;
      const at = this.worldPoint(body, grab);
      const arm = minus(at, [w[body * 3]!, w[body * 3 + 1]!, w[body * 3 + 2]!]);
      const turned = between(this.q, body * 4, from);
      jac.fill(0, n * 12, (n + 6) * 12);
      const off = seen(minus(at, target), sight);
      for (let k = 0; k < 3; k++) {
        const e = seen([k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0], sight);
        const c = cross(arm, e);
        for (let i = 0; i < 3; i++) {
          jac[n * 12 + i] = c[i]! * scale * PULL;
          jac[n * 12 + 3 + i] = e[i]! * PULL;
        }
        ia[n] = this.slot[body]!;
        ib[n] = -1;
        add(off[k]! * scale * PULL);
      }
      for (let k = 0; k < 3; k++) {
        jac[n * 12 + k] = UPRIGHT;
        ia[n] = this.slot[body]!;
        ib[n] = -1;
        add(turned[k]! * UPRIGHT);
      }
    }
    out.count = n;
    out.cost = cost;
  }

  /** The step from where `now` was evaluated, in `s.step`: false when it cannot be worked out. */
  private direction(s: Island, now: Rows, damping: number): boolean {
    const { matrix, step } = s;
    this.work -= s.bodies.length;
    matrix.reset(damping);
    step.fill(0);
    const { jac, value } = now;
    for (let i = 0; i < now.count; i++) {
      const a = now.a[i]!;
      const b = now.b[i]!;
      const o = i * 12;
      matrix.addRow(a, b, now.pair[i]!, jac, o);
      if (a >= 0) for (let e = 0; e < 6; e++) step[a * 6 + e]! -= jac[o + e]! * value[i]!;
      if (b >= 0) for (let e = 0; e < 6; e++) step[b * 6 + e]! -= jac[o + 6 + e]! * value[i]!;
    }
    if (!matrix.factor()) return false;
    matrix.solve(step);
    return true;
  }

  /** Takes the step, or as much of it as `stride` allows (rad, or per `reach` of a slide). */
  private advance(s: Island, stride: number, reach: number): void {
    const { step, lever } = s;
    const { q, w } = this;
    let most = 0;
    for (let i = 0; i < step.length; i++) {
      most = Math.max(most, Math.abs(step[i]!) * (i % 6 < 3 ? 1 : lever / reach));
    }
    const cut = most > stride ? stride / most : 1;
    s.bodies.forEach((b, i) => {
      const o = i * 6;
      turnBy(q, b * 4, step[o]! * cut, step[o + 1]! * cut, step[o + 2]! * cut);
      for (let k = 0; k < 3; k++) w[b * 3 + k]! += step[o + 3 + k]! * cut * lever;
      rotation(q, b * 4, this.r, b * 9);
    });
  }

  /** From where the bodies are, to the nearest place the joints hold; true when all of them do. */
  private descend(s: Island, joints: readonly number[], steps: number, stride: number): boolean {
    let [now, next] = s.rows;
    this.evaluate(s, joints, now);
    if (now.worst < DONE) return true;
    const reach = this.extent(s, joints);
    let damping = 1e-4;
    let still = 0;
    for (let k = 0; k < steps && now.worst >= DONE && damping < 1e8; k++) {
      if (!this.direction(s, now, damping)) {
        damping *= 10;
        continue;
      }
      this.save(s);
      this.advance(s, stride, reach);
      this.evaluate(s, joints, next);
      if (next.cost < now.cost) {
        // A joint that cannot hold: it creeps towards the least error it can have.
        still = now.cost - next.cost < 1e-4 * now.cost ? still + 1 : 0;
        [now, next] = [next, now];
        damping = Math.max(damping * 0.2, 1e-13);
        if (still > 3) break;
      } else {
        this.restore(s);
        damping *= 10;
      }
    }
    return now.worst < DONE || this.within(joints, HOLDS_WITHIN);
  }

  /** The size of the region an island's joints take up now: what a step is measured by. */
  private extent(s: Island, joints: readonly number[]): number {
    const { ea, w } = this;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const j of joints) {
      const { a, b } = this.joints[j]!;
      for (const [i, o] of [
        [a, j * 24],
        [b, j * 24 + 12],
      ] as const) {
        turn(this.r, i * 9, this.local, o, ea);
        for (let k = 0; k < 3; k++) {
          const v = w[i * 3 + k]! + ea[k]!;
          if (v < lo[k]!) lo[k] = v;
          if (v > hi[k]!) hi[k] = v;
        }
      }
    }
    return Math.max(s.lever, Math.hypot(...hi.map((v, k) => v - lo[k]!)) || 0);
  }

  // ------------------------------------------------------------------ solving

  /**
   * The nearest place where everything holds, without looking for what is in the way; false, and
   * nothing has moved, when there is none near.
   */
  bring(): boolean {
    this.known = null;
    if (!this.within(this.idle, HOLDS_WITHIN)) return false;
    const start = this.islands.map((s) => this.save(s, new Float64Array(s.saved.length)));
    const all = this.islands.every(
      (s) => this.within(s.joints, AT_REST) || this.descend(s, s.joints, 60, 0.5),
    );
    if (!all) {
      this.islands.forEach((s, i) => {
        this.restore(s, start[i]!);
      });
    }
    return all;
  }

  /** Brings everything together from where it is; `aside` has what cannot hold. */
  solve(): this {
    this.known = null;
    this.aside.clear();
    for (const j of this.idle) if (!this.within([j], HOLDS_WITHIN)) this.aside.add(j);
    for (const s of this.islands) this.settle(s);
    return this;
  }

  private settle(s: Island): void {
    if (this.within(s.joints, AT_REST)) return;
    const start = this.save(s, new Float64Array(s.saved.length));
    const { tree, loops } = spanningTree(s.bodies.length, this.ofIsland(s.joints));
    const attempt = (joints: number[]): boolean => {
      this.restore(s, start);
      if (this.descend(s, joints, 60, 0.5)) return true;
      // A false minimum, or a start straight over: once more with everything put on its joint first.
      this.restore(s, start);
      this.lay(s, tree);
      return this.descend(s, joints, 60, 0.5);
    };
    const of = (list: readonly number[]) => list.map((k) => s.joints[k]!).sort((x, y) => x - y);
    if (attempt(of([...tree, ...loops]))) return;
    // Joints that close no loop always hold. Of the others, the first that does not goes aside.
    this.work = WORK;
    let good: number[] = [];
    let rest = loops;
    while (rest.length > 0) {
      let [holds, fails] = [0, rest.length];
      while (fails - holds > 1 && this.work > 0) {
        const mid = (holds + fails) >> 1;
        if (attempt(of([...tree, ...good, ...rest.slice(0, mid)]))) holds = mid;
        else fails = mid;
      }
      this.aside.add(s.joints[rest[fails - 1]!]!);
      good = [...good, ...rest.slice(0, fails - 1)];
      rest = rest.slice(fails);
      if (attempt(of([...tree, ...good, ...rest]))) return;
      if (this.work <= 0) {
        // Too many at once to tell them apart: what is known to hold stays, the others wait.
        for (const k of rest) this.aside.add(s.joints[k]!);
        rest = [];
        attempt(of([...tree, ...good]));
      }
    }
  }

  /** Joints of an island between places in it; −1 for what does not move. */
  private ofIsland(joints: readonly number[]): { a: number; b: number }[] {
    return joints.map((j) => {
      const { a, b } = this.joints[j]!;
      return { a: this.slot[a]!, b: this.slot[b]! };
    });
  }

  /** Puts every body onto the joint it hangs on, from what does not move outwards. */
  private lay(s: Island, tree: readonly number[]): void {
    const { order, joint } = walk(s.bodies.length, this.ofIsland(s.joints), tree);
    for (const at of order) {
      const j = s.joints[joint[at]!]!;
      const body = s.bodies[at]!;
      const { a, holds } = this.joints[j]!;
      const by = snap(holds, ...this.ends(j));
      this.put(body, composeFrames(a === body ? by : invertFrame(by), this.frame(body)));
    }
  }

  // ------------------------------------------------------------------ what may still move

  freedom(): SystemFreedom {
    if (this.known) return this.known;
    const out: SystemFreedom = {
      total: 0,
      bodies: this.given.map(() => ({ turns: 0, slides: 0 })),
      implied: new Map(),
      loose: this.given.map(() => false),
    };
    for (const s of this.islands) {
      const joints = s.joints.filter((j) => !this.aside.has(j));
      let f = this.analyse(s, joints);
      if (f.implied.size > 0) {
        // Straight or flat, a linkage is not as free as it is a hair further on, or seems freer.
        const start = this.save(s, new Float64Array(s.saved.length));
        if (this.nudge(s, joints)) {
          const near = this.analyse(s, joints);
          if (near.total <= f.total) f = near;
        }
        this.restore(s, start);
      }
      out.total += f.total;
      f.bodies.forEach((b, i) => {
        out.bodies[s.bodies[i]!] = b;
        out.loose[s.bodies[i]!] = b.turns + b.slides > 0;
      });
      for (const [k, { conditions, by }] of f.implied) {
        out.implied.set(joints[k]!, { conditions, by: by.map((i) => joints[i]!) });
      }
    }
    this.base.forEach((base, i) => {
      if (base < 0) return;
      out.bodies[i] = { turns: 3, slides: 3 };
      if (base === i) out.total += 6;
    });
    this.known = out;
    return out;
  }

  /** A small step anywhere the joints allow; false when they do not come together again. */
  private nudge(s: Island, joints: readonly number[]): boolean {
    for (let i = 0; i < s.step.length; i++) s.step[i] = 0.02 * Math.sin(7.3 * i + 1.7);
    this.advance(s, 1, s.lever);
    return this.descend(s, joints, 30, 0.2);
  }

  private analyse(s: Island, joints: readonly number[]): Freedom {
    return freedomOf(
      s.bodies.map((b) => [this.w[b * 3]!, this.w[b * 3 + 1]!, this.w[b * 3 + 2]!]),
      joints.map((j) => {
        const { a, b, holds } = this.joints[j]!;
        return { a: this.slot[a]!, b: this.slot[b]!, holds, frame: this.ends(j)[1] };
      }),
    );
  }

  // ------------------------------------------------------------------ dragging

  worldPoint(i: number, p: Vec3): Vec3 {
    return framePoint(this.frame(i), p);
  }

  /** What moves with a body: the whole group it hangs on, only its island, or nothing. */
  reach(i: number): { bodies: number[]; whole: boolean } {
    const base = this.base[i]!;
    const { loose } = this.freedom();
    if (base >= 0 && (base === i || !loose[i])) {
      const bodies = this.given.flatMap((_, k) => (this.base[k] === base ? [k] : []));
      return { bodies, whole: true };
    }
    return { bodies: loose[i] ? this.islands[this.islandOf[i]!]!.bodies : [], whole: false };
  }

  /**
   * One frame of a drag: `grab`, a point of body `i` in its own frame, goes to `target` as far as
   * the joints allow, and they hold when it is done. Turns the body only when sliding is not enough.
   */
  drag(i: number, grab: Vec3, target: Vec3, sight: Vec3 | null = null): void {
    const { bodies, whole } = this.reach(i);
    if (whole) {
      const by = minus(target, this.worldPoint(i, grab));
      for (const b of bodies) for (let k = 0; k < 3; k++) this.w[b * 3 + k]! += by[k]!;
      return;
    }
    const s = this.islands[this.islandOf[i]!];
    if (!s || bodies.length === 0) return;
    const joints = s.joints.filter((j) => !this.aside.has(j));
    const { lever } = s;
    // The arm of the hand counts too: a part on one hinge has no other lever.
    s.lever = Math.max(lever, length(minus(grab, this.pivot[i]!)));
    const start = this.save(s, new Float64Array(s.saved.length));
    const miss = () => length(seen(minus(this.worldPoint(i, grab), target), sight));
    const before = miss();
    this.pull(s, joints, i, grab, target, sight);
    const stuck = before > 1e-3 * s.lever && before - miss() < 1e-6 * s.lever;
    if (stuck && s.bodies.length < 50) {
      // A dead centre: from there no pull moves a linkage that a small step to a side does.
      const least = miss();
      this.save(s, start);
      const goes = this.nudge(s, joints);
      if (goes) this.pull(s, joints, i, grab, target, sight);
      if (!goes || least - miss() < 1e-3 * s.lever) this.restore(s, start);
    }
    s.lever = lever;
  }

  /** Steps towards the target, with the joints made to hold again after each. */
  private pull(
    s: Island,
    joints: readonly number[],
    i: number,
    grab: Vec3,
    target: Vec3,
    sight: Vec3 | null,
  ): void {
    const before = new Float64Array(s.saved.length);
    const miss = () => length(seen(minus(this.worldPoint(i, grab), target), sight));
    let left = miss();
    let stride = 0.2;
    this.work = WORK;
    for (let round = 0; round < 24 && stride > 1e-3; round++) {
      this.save(s, before);
      const from = [0, 1, 2, 3].map((k) => this.q[i * 4 + k]!) as Pull['from'];
      const [now] = s.rows;
      this.evaluate(s, joints, now, { body: i, grab, target, sight, from });
      if (!this.direction(s, now, 1e-12)) return;
      this.advance(s, stride, Math.max(left, this.extent(s, joints)));
      const holds = this.descend(s, joints, 12, 0.2);
      const rest = miss();
      const least = 1e-7 * s.lever;
      if (!holds || rest > left) {
        this.restore(s, before);
        if (holds && rest < left + least) return;
        stride /= 4;
        continue;
      }
      // A large mechanism takes the rest of the way with the next frame.
      if (left - rest < least || WORK - this.work > 1200) return;
      left = rest;
    }
  }
}

/** A distance as it counts in a drag: the part of it along the line of sight for little. */
const seen = (v: Vec3, sight: Vec3 | null): Vec3 =>
  sight ? plus(v, sight, (DEPTH - 1) * dot(v, sight)) : v;

const rowsOf = (h: Holds): number =>
  h.along.filter(Boolean).length + { free: 0, axis: 3, all: 6 }[h.turn];

/** A joint's end turned with its body: the arm from the pivot and the three axes. */
function turn(r: Float64Array, ro: number, from: Float64Array, at: number, out: Float64Array) {
  for (let v = 0; v < 12; v += 3) {
    const [x, y, z] = [from[at + v]!, from[at + v + 1]!, from[at + v + 2]!];
    out[v] = r[ro]! * x + r[ro + 1]! * y + r[ro + 2]! * z;
    out[v + 1] = r[ro + 3]! * x + r[ro + 4]! * y + r[ro + 5]! * z;
    out[v + 2] = r[ro + 6]! * x + r[ro + 7]! * y + r[ro + 8]! * z;
  }
}

/** Row-major rotation matrix of the unit quaternion (w, x, y, z) at `at`. */
function rotation(q: Float64Array, at: number, out: Float64Array, o: number): void {
  const [w, x, y, z] = [q[at]!, q[at + 1]!, q[at + 2]!, q[at + 3]!];
  out[o] = 1 - 2 * (y * y + z * z);
  out[o + 1] = 2 * (x * y - w * z);
  out[o + 2] = 2 * (x * z + w * y);
  out[o + 3] = 2 * (x * y + w * z);
  out[o + 4] = 1 - 2 * (x * x + z * z);
  out[o + 5] = 2 * (y * z - w * x);
  out[o + 6] = 2 * (x * z - w * y);
  out[o + 7] = 2 * (y * z + w * x);
  out[o + 8] = 1 - 2 * (x * x + y * y);
}

/** Turns the quaternion at `at` by a rotation vector. */
function turnBy(q: Float64Array, at: number, x: number, y: number, z: number): void {
  const angle = Math.sqrt(x * x + y * y + z * z);
  const s = angle < 1e-9 ? 0.5 : Math.sin(angle / 2) / angle;
  const [aw, ax, ay, az] = [Math.cos(angle / 2), x * s, y * s, z * s];
  const [bw, bx, by, bz] = [q[at]!, q[at + 1]!, q[at + 2]!, q[at + 3]!];
  const cw = aw * bw - ax * bx - ay * by - az * bz;
  const cx = aw * bx + ax * bw + ay * bz - az * by;
  const cy = aw * by - ax * bz + ay * bw + az * bx;
  const cz = aw * bz + ax * by - ay * bx + az * bw;
  const n = (cw < 0 ? -1 : 1) / Math.sqrt(cw * cw + cx * cx + cy * cy + cz * cz);
  q[at] = cw * n;
  q[at + 1] = cx * n;
  q[at + 2] = cy * n;
  q[at + 3] = cz * n;
}

/** The rotation vector from `from` to the quaternion at `at`, for small turns. */
function between(q: Float64Array, at: number, [fw, fx, fy, fz]: Pull['from']): Vec3 {
  const [w, x, y, z] = [q[at]!, q[at + 1]!, q[at + 2]!, q[at + 3]!];
  const s = w * fw + x * fx + y * fy + z * fz < 0 ? -2 : 2;
  return [
    s * (-w * fx + x * fw - y * fz + z * fy),
    s * (-w * fy + x * fz + y * fw - z * fx),
    s * (-w * fz - x * fy + y * fx + z * fw),
  ];
}

function quaternionOf(f: Frame): [number, number, number, number] {
  const [x, y, z] = axesOf(f);
  const [a, b, c] = [x[0], y[1], z[2]];
  let q: [number, number, number, number];
  if (a + b + c > 0) q = [1 + a + b + c, y[2] - z[1], z[0] - x[2], x[1] - y[0]];
  else if (a > b && a > c) q = [y[2] - z[1], 1 + a - b - c, y[0] + x[1], z[0] + x[2]];
  else if (b > c) q = [z[0] - x[2], y[0] + x[1], 1 + b - a - c, z[1] + y[2]];
  else q = [x[1] - y[0], z[0] + x[2], z[1] + y[2], 1 + c - a - b];
  const n = (q[0] < 0 ? -1 : 1) / Math.hypot(...q);
  return q.map((v) => v * n) as [number, number, number, number];
}
