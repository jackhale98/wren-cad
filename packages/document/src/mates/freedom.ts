// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What may still move (M6 6.4, ADR-115). The joints span a tree from what is held, whose motions are
 * independent by construction; only the joints that close a loop are conditions on them. So the
 * cost follows the loops and not the number of bodies, and each loop has its own scale.
 *
 * A motion is a twist: the angular velocity, then the velocity of a reference point over a length.
 */

import type { Frame, Vec3 } from '@wren-cad/contracts';
import { axesOf, cross, type Holds, length, minus } from './joint';

/** Below this a condition says nothing new, and a motion is none (scaled: rad, or per length). */
const SMALL = 1e-5;

export interface FreedomJoint {
  /** Positions in `bodies`; −1 for what is held. */
  a: number;
  b: number;
  holds: Holds;
  /** Where the joint is: the target's frame, in the assembly's. */
  frame: Frame;
}

export interface BodyFreedom {
  /** Independent motions that turn the body, and those that only slide it. */
  turns: number;
  slides: number;
}

export interface Freedom {
  /** Independent motions of all bodies together. */
  total: number;
  bodies: BodyFreedom[];
  /** Joints that others hold partly or entirely: how many conditions, and which joints. */
  implied: Map<number, { conditions: number; by: number[] }>;
}

type Twist = number[];
interface Reference {
  at: Vec3;
  size: number;
}

/** The joints in order, split: the first to reach a body, and those that close a loop. */
export function spanningTree(
  count: number,
  joints: readonly { a: number; b: number }[],
): { tree: number[]; loops: number[] } {
  const set = Int32Array.from({ length: count + 1 }, (_, i) => i);
  const find = (x: number): number => {
    let i = x;
    while (set[i] !== i) {
      set[i] = set[set[i]!]!;
      i = set[i]!;
    }
    return i;
  };
  const tree: number[] = [];
  const loops: number[] = [];
  joints.forEach(({ a, b }, j) => {
    const [ra, rb] = [find(a + 1), find(b + 1)];
    if (ra === rb) loops.push(j);
    else {
      set[ra] = rb;
      tree.push(j);
    }
  });
  return { tree, loops };
}

/** The bodies from what is held outwards, each with the joint it hangs on and the body before it. */
export function walk(
  count: number,
  joints: readonly { a: number; b: number }[],
  tree: readonly number[],
): { order: number[]; joint: Int32Array; parent: Int32Array } {
  const near = Array.from({ length: count + 1 }, () => [] as { j: number; to: number }[]);
  for (const j of tree) {
    const { a, b } = joints[j]!;
    near[a + 1]!.push({ j, to: b });
    near[b + 1]!.push({ j, to: a });
  }
  const joint = new Int32Array(count).fill(-1);
  const parent = new Int32Array(count).fill(-1);
  const order: number[] = [];
  const queue = [-1];
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i]!;
    for (const { j, to } of near[from + 1]!) {
      if (to < 0 || joint[to]! >= 0) continue;
      joint[to] = j;
      parent[to] = from;
      order.push(to);
      queue.push(to);
    }
  }
  return { order, joint, parent };
}

/** What a joint lets one side do against the other. */
function motions({ holds, frame }: FreedomJoint, ref: Reference): Twist[] {
  const axes = axesOf(frame);
  const out: Twist[] = [];
  const back = minus(ref.at, frame.origin).map((v) => v / ref.size) as Vec3;
  const turns = holds.turn === 'free' ? axes : holds.turn === 'axis' ? [frame.z] : [];
  for (const u of turns) out.push([...u, ...cross(u, back)]);
  axes.forEach((u, i) => {
    if (!holds.along[i]) out.push([0, 0, 0, ...u]);
  });
  return out;
}

/** The conditions of a joint on the motion of one side against the other. */
function wrenches({ holds, frame }: FreedomJoint, ref: Reference): Twist[] {
  const axes = axesOf(frame);
  const arm = minus(frame.origin, ref.at).map((v) => v / ref.size) as Vec3;
  const out: Twist[] = [];
  axes.forEach((u, i) => {
    if (holds.along[i]) out.push([...cross(arm, u), ...u]);
  });
  if (holds.turn !== 'free') out.push([...axes[0], 0, 0, 0], [...axes[1], 0, 0, 0]);
  if (holds.turn === 'all') out.push([...axes[2], 0, 0, 0]);
  return out;
}

const dot6 = (a: Twist, b: Twist): number => {
  let s = 0;
  for (let i = 0; i < 6; i++) s += a[i]! * b[i]!;
  return s;
};

/** A twist seen from another reference. */
function moved(t: Twist, from: Reference, to: Reference): Twist {
  const by = minus(to.at, from.at);
  const w: Vec3 = [t[0]!, t[1]!, t[2]!];
  const v = cross(w, by);
  return [...w, ...[0, 1, 2].map((i) => (t[3 + i]! * from.size + v[i]!) / to.size)];
}

/** Orthonormal basis of what these vectors span; one shorter than `least` is nothing. */
function basis(vectors: readonly number[][], least: number): number[][] {
  const out: number[][] = [];
  for (const given of vectors) {
    const l = Math.hypot(...given);
    if (l < least) continue;
    const v = given.map((n) => n / l);
    for (let pass = 0; pass < 2; pass++) {
      for (const u of out) {
        let s = 0;
        for (let i = 0; i < v.length; i++) s += v[i]! * u[i]!;
        for (let i = 0; i < v.length; i++) v[i]! -= s * u[i]!;
      }
    }
    const rest = Math.hypot(...v);
    if (rest > SMALL) out.push(v.map((n) => n / rest));
  }
  return out;
}

/** Directions in which a symmetric 6 × 6 matrix is larger than `least` (Jacobi rotations). */
function large(m: Float64Array, least: number): Twist[] {
  const a = Float64Array.from(m);
  const v = new Float64Array(36);
  for (let i = 0; i < 6; i++) v[i * 7] = 1;
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (let p = 0; p < 6; p++) for (let q = p + 1; q < 6; q++) off += a[p * 6 + q]! ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < 6; p++) {
      for (let q = p + 1; q < 6; q++) {
        const apq = a[p * 6 + q]!;
        if (apq === 0) continue;
        const th = (a[q * 7]! - a[p * 7]!) / (2 * apq);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 6; k++) {
          const [x, y] = [a[k * 6 + p]!, a[k * 6 + q]!];
          a[k * 6 + p] = c * x - s * y;
          a[k * 6 + q] = s * x + c * y;
        }
        for (let k = 0; k < 6; k++) {
          const [x, y] = [a[p * 6 + k]!, a[q * 6 + k]!];
          a[p * 6 + k] = c * x - s * y;
          a[q * 6 + k] = s * x + c * y;
        }
        for (let k = 0; k < 6; k++) {
          const [x, y] = [v[k * 6 + p]!, v[k * 6 + q]!];
          v[k * 6 + p] = c * x - s * y;
          v[k * 6 + q] = s * x + c * y;
        }
      }
    }
  }
  const out: Twist[] = [];
  for (let i = 0; i < 6; i++) {
    if (a[i * 7]! > least) out.push([0, 1, 2, 3, 4, 5].map((k) => v[k * 6 + i]!));
  }
  return out;
}

/** Rows that depend on earlier ones, as their combination, and an orthonormal basis of the rest. */
function independent(rows: readonly Float64Array[], n: number) {
  const q: Float64Array[] = [];
  /** `q[k]` as a combination of the kept rows. */
  const made: Float64Array[] = [];
  const kept: number[] = [];
  const dependent: { row: number; of: { row: number; by: number }[] }[] = [];
  rows.forEach((given, i) => {
    let size = 0;
    for (let k = 0; k < n; k++) size += given[k]! ** 2;
    size = Math.sqrt(size);
    const w = Float64Array.from(given);
    const c = new Float64Array(q.length);
    for (let pass = 0; pass < 2; pass++) {
      q.forEach((u, b) => {
        let s = 0;
        for (let k = 0; k < n; k++) s += w[k]! * u[k]!;
        c[b]! += s;
        for (let k = 0; k < n; k++) w[k]! -= s * u[k]!;
      });
    }
    let rest = 0;
    for (let k = 0; k < n; k++) rest += w[k]! ** 2;
    rest = Math.sqrt(rest);
    const combined = new Float64Array(kept.length + 1);
    q.forEach((_, b) => {
      for (let l = 0; l < made[b]!.length; l++) combined[l]! += c[b]! * made[b]![l]!;
    });
    if (rest <= SMALL * Math.max(1, size)) {
      const of = kept.flatMap((row, l) =>
        Math.abs(combined[l]!) > SMALL ? [{ row, by: combined[l]! }] : [],
      );
      dependent.push({ row: i, of });
      return;
    }
    q.push(w.map((x) => x / rest));
    combined.forEach((x, l) => {
      combined[l] = -x / rest;
    });
    combined[kept.length] = 1 / rest;
    made.push(combined);
    kept.push(i);
  });
  return { q, dependent };
}

/** `at`: a point on each body, near its joints. */
export function freedomOf(at: readonly Vec3[], joints: readonly FreedomJoint[]): Freedom {
  const count = at.length;
  const { tree, loops } = spanningTree(count, joints);
  const { order, joint, parent } = walk(count, joints, tree);
  const implied: Freedom['implied'] = new Map();

  // Which joints of the tree share a loop: each such block is a system of its own.
  const depth = new Int32Array(count);
  for (const b of order) depth[b] = parent[b]! < 0 ? 1 : depth[parent[b]!]! + 1;
  const set = Int32Array.from({ length: count }, (_, i) => i);
  const find = (x: number): number => {
    let i = x;
    while (set[i] !== i) {
      set[i] = set[set[i]!]!;
      i = set[i]!;
    }
    return i;
  };
  /** The joints of the tree around a loop, by the body each one leads to, with the side it is on. */
  const around = loops.map((j) => {
    let [a, b] = [joints[j]!.a, joints[j]!.b];
    const edges: { body: number; side: 1 | -1 }[] = [];
    const level = (x: number) => (x < 0 ? 0 : depth[x]!);
    while (a !== b) {
      if (level(a) >= level(b)) {
        edges.push({ body: a, side: 1 });
        a = parent[a]!;
      } else {
        edges.push({ body: b, side: -1 });
        b = parent[b]!;
      }
    }
    for (const e of edges) set[find(e.body)] = find(edges[0]!.body);
    return edges;
  });
  interface Block {
    bodies: number[];
    loops: number[];
    ref: Reference;
    /** Where the motions of each body's joint are in the unknowns. */
    column: Map<number, number>;
    motions: Map<number, Twist[]>;
    q: Float64Array[];
  }
  const blocks = new Map<number, Block>();
  loops.forEach((_, l) => {
    const root = find(around[l]![0]!.body);
    const block: Block = blocks.get(root) ?? {
      bodies: [],
      loops: [],
      ref: { at: [0, 0, 0], size: 1 },
      column: new Map(),
      motions: new Map(),
      q: [],
    };
    block.loops.push(l);
    blocks.set(root, block);
  });
  for (const b of order) blocks.get(find(b))?.bodies.push(b);

  let total = 0;
  const free = order.map((b) => {
    const { holds } = joints[joint[b]!]!;
    return holds.along.filter((x) => !x).length + { free: 3, axis: 1, all: 0 }[holds.turn];
  });
  for (const f of free) total += f;

  for (const block of blocks.values()) {
    const points = [
      ...block.bodies.map((b) => joints[joint[b]!]!.frame.origin),
      ...block.loops.map((l) => joints[loops[l]!]!.frame.origin),
    ];
    block.ref = reference(points);
    let n = 0;
    for (const b of block.bodies) {
      const m = motions(joints[joint[b]!]!, block.ref);
      block.motions.set(b, m);
      block.column.set(b, n);
      n += m.length;
    }
    const rows: Float64Array[] = [];
    const from: { loop: number; wrench: Twist }[] = [];
    for (const l of block.loops) {
      for (const wrench of wrenches(joints[loops[l]!]!, block.ref)) {
        const row = new Float64Array(n);
        for (const { body, side } of around[l]!) {
          block.motions.get(body)!.forEach((m, k) => {
            row[block.column.get(body)! + k] = side * dot6(wrench, m);
          });
        }
        rows.push(row);
        from.push({ loop: l, wrench });
      }
    }
    const { q, dependent } = independent(rows, n);
    block.q = q;
    total -= q.length;
    for (const { row, of } of dependent) {
      const own = from[row]!.loop;
      const by = new Set<number>(implied.get(loops[own]!)?.by);
      // What the combination passes on around the loops: a joint that carries none of it has no part.
      const carried = new Map<number, Twist>();
      for (const { row: r, by: k } of [{ row, by: -1 }, ...of]) {
        const { loop, wrench } = from[r]!;
        if (loop !== own) by.add(loops[loop]!);
        for (const { body, side } of around[loop]!) {
          const sum = carried.get(body) ?? [0, 0, 0, 0, 0, 0];
          carried.set(
            body,
            sum.map((x, i) => x + side * k * wrench[i]!),
          );
        }
      }
      for (const [body, t] of carried) if (Math.hypot(...t) > SMALL) by.add(joint[body]!);
      const before = implied.get(loops[own]!)?.conditions ?? 0;
      implied.set(loops[own]!, {
        conditions: before + 1,
        by: [...by].sort((x, y) => x - y),
      });
    }
  }

  // Outwards from what is held: a body does what the one before it does, and what its joint adds.
  const { size } = reference([...at, ...joints.map((j) => j.frame.origin)]);
  const own: Twist[][] = Array.from({ length: count }, () => []);
  const within = new Map<number, { sum: Float64Array; lost: Float64Array; full: number }>();
  const bodies: BodyFreedom[] = Array.from({ length: count }, () => ({ turns: 0, slides: 0 }));
  const top = new Map<Block, number>();
  for (const b of order) {
    const here = { at: at[b]!, size };
    const p = parent[b]!;
    const block = blocks.get(find(b));
    let start = p;
    let more: Twist[];
    if (!block) more = motions(joints[joint[b]!]!, here);
    else {
      if (!top.has(block)) top.set(block, p);
      start = top.get(block)!;
      const r = block.q.length;
      const before = p === start ? undefined : within.get(p);
      const sum = before ? Float64Array.from(before.sum) : new Float64Array(36);
      const lost = before ? Float64Array.from(before.lost) : new Float64Array(6 * r);
      block.motions.get(b)!.forEach((m, k) => {
        const c = block.column.get(b)! + k;
        for (let i = 0; i < 6; i++) {
          for (let l = 0; l < 6; l++) sum[i * 6 + l]! += m[i]! * m[l]!;
          for (let l = 0; l < r; l++) lost[i * r + l]! += m[i]! * block.q[l]![c]!;
        }
      });
      let full = 0;
      for (let i = 0; i < 6; i++) full += sum[i * 7]!;
      within.set(b, { sum, lost, full });
      const left = Float64Array.from(sum);
      for (let i = 0; i < 6; i++) {
        for (let k = 0; k < 6; k++) {
          for (let l = 0; l < r; l++) left[i * 6 + k]! -= lost[i * r + l]! * lost[k * r + l]!;
        }
      }
      more = large(left, SMALL * SMALL * Math.max(1, full)).map((t) => moved(t, block.ref, here));
    }
    const inherited =
      start < 0 ? [] : own[start]!.map((t) => moved(t, { at: at[start]!, size }, here));
    own[b] = basis([...inherited, ...more], 1e-12);
    const turns = basis(
      own[b]!.map((t) => t.slice(0, 3)),
      SMALL,
    ).length;
    bodies[b] = { turns, slides: own[b]!.length - turns };
  }
  return { total, bodies, implied };
}

/** The middle of these points, and how far around it they are (at least 1 mm). */
function reference(points: readonly Vec3[]): Reference {
  const n = Math.max(1, points.length);
  const at: Vec3 = [0, 0, 0];
  for (const p of points) for (let i = 0; i < 3; i++) at[i as 0 | 1 | 2] += p[i]! / n;
  let sum = 0;
  for (const p of points) {
    const d = length(minus(p, at));
    sum += (d * d) / n;
  }
  return { at, size: Math.max(1, Math.sqrt(sum)) };
}
