/**
 * Which geometry has to move for a drag, so everything else can be held exactly where it is.
 *
 * An under-constrained sketch has many solutions for every cursor position. Left to itself the
 * solver spreads the change over everything it may move, so dragging one corner makes the whole
 * sketch swim (owner report 2026-12-30). A drag should move what was grabbed, and beyond that only
 * what a constraint forces, as near to the grab as possible.
 *
 * Method: linearise the active rows at the current state and add one row per pulled coordinate
 * ("this follows the cursor"). Reduce them to row-echelon form choosing pivots near the grab first.
 * With every non-pivot held, the pivots' motion is unique; the ones that don't move are not needed
 * either. Points are then freed whole (x and y), so a point that must give way can do it along the
 * shortest path, and points that are no longer needed because of that are held too. What is left is
 * a smallest set in the sense that holding any one of them as well would make the drag impossible.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Vec2 } from '@wren-cad/contracts';
import { gradient } from './analysis';
import type { Row, SketchModel } from './model';

/** One equation tying the grabbed geometry to the cursor: `f(x, cursor) = 0`. */
export interface Pull {
  /** Parameters `f` depends on, with their rank: lower ones give way first (0 = the nearest). */
  params: { index: number; rank: number }[];
  f: (x: Float64Array, cursor: Vec2) => number;
}

export interface Hold {
  /** 1 where a parameter stays put (grounded ones included). */
  held: Uint8Array;
  /**
   * The constraints don't let the grab follow the cursor in every direction (it slides on a line,
   * say), so not reaching the cursor is expected.
   */
  partial: boolean;
}

/** A reduced row whose largest entry is below this depends on earlier rows (rows start at norm 1). */
const RANK_TOL = 1e-7;
const DROP_TOL = 1e-11;
/** A nearer parameter is only preferred when it doesn't have to move more than 1/this as much. */
const PIVOT_RATIO = 0.1;
/** Parameters moving less than this per mm of cursor travel stay put. */
const MOVES = 1e-6;

/** Beyond this many moving points, which of them could be spared is no longer looked at (time). */
const MAX_HANDOVER = 24;

/** Right-hand side columns (cursor x and y) live beside the parameters under these keys. */
const CX = -1;
const CY = -2;

type Sparse = Map<number, number>;

/** `a − k·b`, in place, dropping noise. */
function subtract(a: Sparse, k: number, b: Sparse): void {
  for (const [c, v] of b) {
    const nv = (a.get(c) ?? 0) - k * v;
    if (Math.abs(nv) < DROP_TOL) a.delete(c);
    else a.set(c, nv);
  }
}

/**
 * The parameters to hold while `pulls` follow the cursor from the state `x`. Null when nothing
 * can follow it at all (to first order): the caller then solves with everything free.
 */
export function planHold(
  model: SketchModel,
  x: Float64Array,
  pulls: readonly Pull[],
  cursor: Vec2,
  /** Parameters that are never held: the grabbed curve's own, spline curve parameters. */
  loose: readonly number[] = [],
): Hold | null {
  const { grounded } = model;
  const n = x.length;

  // 1. Distance from the grab: rows link the parameters they use.
  const byParam = new Map<number, Row[]>();
  for (const r of model.rows)
    for (const p of r.params) {
      if (grounded[p]) continue;
      const list = byParam.get(p);
      if (list) list.push(r);
      else byParam.set(p, [r]);
    }
  const curveParams = new Set(model.gcsParams.flatMap((g) => (g.idx >= 0 ? [g.idx] : [])));
  const layer = new Map<number, number>();
  let front: number[] = [];
  for (const p of pulls)
    for (const { index, rank } of p.params) {
      if (grounded[index]) continue;
      if (!layer.has(index)) front.push(index);
      layer.set(index, Math.min(layer.get(index) ?? Number.POSITIVE_INFINITY, rank));
    }
  if (front.length === 0) return null;
  const rows = new Set<Row>();
  for (let d = 2; front.length > 0; d++) {
    const next: number[] = [];
    for (const p of front)
      for (const r of byParam.get(p) ?? []) {
        if (rows.has(r)) continue;
        rows.add(r);
        for (const q of r.params) {
          if (grounded[q] || layer.has(q)) continue;
          // Where a point sits on a spline is nobody's geometry: it gives way before anything else.
          layer.set(q, curveParams.has(q) ? -1 : d);
          next.push(q);
        }
      }
    front = next;
  }

  // 2. Reduced row-echelon form, near parameters as pivots.
  const pivotRow = new Map<number, Sparse>();
  const users = new Map<number, Set<Sparse>>();
  const use = (c: number, r: Sparse) => {
    const set = users.get(c);
    if (set) set.add(r);
    else users.set(c, new Set([r]));
  };
  const rankOf = (c: number) => layer.get(c) ?? Number.POSITIVE_INFINITY;
  /** Makes `c` the pivot of `r` and clears it from every other row. */
  const pivotOn = (r: Sparse, c: number) => {
    const pv = r.get(c) as number;
    for (const [k, v] of r) r.set(k, v / pv);
    r.set(c, 1);
    for (const other of [...(users.get(c) ?? [])]) {
      if (other === r) continue;
      const a = other.get(c) ?? 0;
      if (a === 0) continue;
      subtract(other, a, r);
      other.delete(c);
      for (const k of r.keys()) if (k !== c) use(k, other);
    }
    users.set(c, new Set([r]));
    pivotRow.set(c, r);
    for (const k of r.keys()) use(k, r);
  };
  /** Whether the row restricts anything new (false: it depends on the ones before it). */
  const insert = (r: Sparse): boolean => {
    for (const c of [...r.keys()]) {
      const pr = pivotRow.get(c);
      const a = pr ? (r.get(c) ?? 0) : 0;
      if (!pr || a === 0) continue;
      subtract(r, a, pr);
      r.delete(c);
    }
    let most = 0;
    for (const [c, v] of r) if (c >= 0) most = Math.max(most, Math.abs(v));
    if (most < RANK_TOL) return false;
    let pivot = -1;
    let size = 0;
    for (const [c, v] of r) {
      const a = Math.abs(v);
      if (c < 0 || a < PIVOT_RATIO * most) continue;
      if (pivot < 0 || rankOf(c) < rankOf(pivot) || (rankOf(c) === rankOf(pivot) && a > size)) {
        pivot = c;
        size = a;
      }
    }
    pivotOn(r, pivot);
    return true;
  };
  const scratch = Float64Array.from(x);
  for (const row of [...rows].sort((a, b) => a.priority - b.priority)) {
    const g = gradient(row, scratch, grounded);
    const norm = Math.hypot(...g.vals);
    if (!(norm > 0) || !Number.isFinite(norm)) continue;
    insert(new Map(g.cols.map((c, k) => [c, (g.vals[k] as number) / norm])));
  }
  let partial = false;
  let follows = false;
  for (const p of pulls) {
    const r: Sparse = new Map();
    const indices = p.params.map((q) => q.index);
    const g = gradient({ params: indices, f: (y) => p.f(y, cursor) } as Row, scratch, grounded);
    g.cols.forEach((c, k) => {
      r.set(c, g.vals[k] as number);
    });
    const h = 1e-6 * Math.max(1, Math.abs(cursor[0]), Math.abs(cursor[1]));
    const f0 = (dx: number, dy: number) => p.f(scratch, [cursor[0] + dx, cursor[1] + dy]);
    r.set(CX, -(f0(h, 0) - f0(-h, 0)) / (2 * h));
    r.set(CY, -(f0(0, h) - f0(0, -h)) / (2 * h));
    const norm = Math.hypot(...r.values());
    if (!(norm > 0) || !Number.isFinite(norm)) continue;
    for (const [c, v] of r) r.set(c, v / norm);
    if (insert(r)) follows = true;
    else if (Math.abs(r.get(CX) ?? 0) + Math.abs(r.get(CY) ?? 0) > MOVES) partial = true;
  }
  if (!follows) return null;

  // 3. A pivot can end up farther out than a held parameter that could do its job: swap them.
  let budget = 4 * pivotRow.size;
  for (let again = true; again && budget > 0; ) {
    again = false;
    for (const [c, r] of [...pivotRow]) {
      if (pivotRow.get(c) !== r) continue;
      if (Math.abs(r.get(CX) ?? 0) + Math.abs(r.get(CY) ?? 0) < MOVES) continue;
      let to = c;
      for (const [k, v] of r)
        if (k >= 0 && Math.abs(v) >= PIVOT_RATIO && rankOf(k) < rankOf(to)) to = k;
      if (to === c || budget-- <= 0) continue;
      pivotRow.delete(c);
      pivotOn(r, to);
      again = true;
    }
  }

  // 4. Points give way whole (x and y), which can make another one unnecessary: hand its share to
  //    the points that move anyway, farthest first, as long as that leaves fewer of them.
  const group = groups(model);
  const groupOf = (c: number): number => group.get(c)?.[0] ?? c;
  const shift = (r: Sparse) => Math.hypot(r.get(CX) ?? 0, r.get(CY) ?? 0);
  const moving = () => {
    const out = new Map<number, number>();
    for (const [c, r] of pivotRow)
      if (shift(r) >= MOVES)
        out.set(groupOf(c), Math.min(rankOf(c), out.get(groupOf(c)) ?? Number.POSITIVE_INFINITY));
    return out;
  };
  let best = moving();
  for (const [g] of [...best].sort((a, b) => b[1] - a[1])) {
    if (!best.has(g) || best.size > MAX_HANDOVER) continue;
    const undo: [Sparse, number][] = [];
    for (const [c, r] of [...pivotRow]) {
      if (pivotRow.get(c) !== r || groupOf(c) !== g || shift(r) < MOVES) continue;
      let to = -1;
      for (const [k, v] of r) {
        if (k < 0 || k === c || groupOf(k) === g || !best.has(groupOf(k))) continue;
        if (Math.abs(v) >= PIVOT_RATIO && (to < 0 || Math.abs(v) > Math.abs(r.get(to) as number)))
          to = k;
      }
      if (to < 0) break;
      pivotRow.delete(c);
      pivotOn(r, to);
      undo.push([r, c]);
    }
    const now = moving();
    if (now.size < best.size && !now.has(g)) best = now;
    else
      for (const [r, c] of undo.reverse()) {
        for (const [k, q] of pivotRow) if (q === r) pivotRow.delete(k);
        pivotOn(r, c);
      }
  }

  // 5. Hold everything else.
  const held = new Uint8Array(n).fill(1);
  const free = (i: number) => {
    if (!grounded[i]) held[i] = 0;
  };
  for (const g of best.keys()) for (const i of group.get(g) ?? [g]) free(i);
  for (const i of loose) free(i);
  for (const i of curveParams) free(i);
  return { held, partial };
}

/** Parameters that belong together: a point's x and y, an ellipse's focus and minor radius. */
function groups(model: SketchModel): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const add = (g: number[]) => {
    for (const i of g) out.set(i, g);
  };
  for (const i of model.pointIdx.values()) add([i, i + 1]);
  for (const el of model.ellipseIdx.values()) add([el.focus, el.focus + 1, el.radmin]);
  return out;
}

export function sameHold(a: Hold | null, b: Hold | null): boolean {
  if (!a || !b) return a === b;
  return a.held.every((v, i) => v === b.held[i]);
}
