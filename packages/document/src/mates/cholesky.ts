// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Block-sparse Cholesky for the damped normal equations of the mate solver: one 6 × 6 block per
 * body. The order and the fill are worked out once per set of joints, the factor every step.
 */

const B = 6;
const BB = 36;

export class BlockCholesky {
  /** Position of each body in the elimination order, and the body at each position. */
  private readonly pos: Int32Array;
  private readonly order: Int32Array;
  /** Blocks below the diagonal: for column `k`, `start[k]`..`start[k + 1]` with their rows. */
  private readonly start: Int32Array;
  private readonly row: Int32Array;
  /** For the pairs of blocks of each column, the block their product goes to (−1: the diagonal). */
  private readonly into: Int32Array;
  private readonly block = new Map<number, number>();
  private readonly diag: Float64Array;
  private readonly off: Float64Array;
  private readonly y: Float64Array;

  constructor(
    readonly n: number,
    edges: ReadonlyArray<readonly [number, number]>,
  ) {
    const near = Array.from({ length: n }, () => new Set<number>());
    for (const [a, b] of edges) {
      if (a === b) continue;
      near[a]!.add(b);
      near[b]!.add(a);
    }
    this.pos = new Int32Array(n).fill(-1);
    this.order = new Int32Array(n);
    const later: number[][] = [];
    // Fewest neighbours first, by degree, so that finding the next one does not cost a pass.
    const byDegree: Set<number>[] = [];
    const put = (v: number) => {
      const d = near[v]!.size;
      byDegree[d] ??= new Set();
      byDegree[d]!.add(v);
    };
    for (let v = 0; v < n; v++) put(v);
    for (let k = 0; k < n; k++) {
      const v = byDegree
        .find((s) => s && s.size > 0)!
        .values()
        .next().value as number;
      byDegree[near[v]!.size]!.delete(v);
      this.order[k] = v;
      this.pos[v] = k;
      const nb = [...near[v]!];
      later.push(nb);
      for (const u of nb) byDegree[near[u]!.size]!.delete(u);
      for (const u of nb) {
        near[u]!.delete(v);
        for (const w of nb) if (w !== u) near[u]!.add(w);
      }
      for (const u of nb) put(u);
    }
    this.start = new Int32Array(n + 1);
    const rows: number[] = [];
    for (let k = 0; k < n; k++) {
      for (const i of later[k]!.map((v) => this.pos[v]!).sort((a, b) => a - b)) {
        this.block.set(i * n + k, rows.length);
        rows.push(i);
      }
      this.start[k + 1] = rows.length;
    }
    this.row = Int32Array.from(rows);
    const into: number[] = [];
    for (let k = 0; k < n; k++) {
      for (let t = this.start[k]!; t < this.start[k + 1]!; t++) {
        for (let u = this.start[k]!; u <= t; u++) {
          into.push(u === t ? -1 : this.block.get(rows[t]! * n + rows[u]!)!);
        }
      }
    }
    this.into = Int32Array.from(into);
    this.diag = new Float64Array(n * BB);
    this.off = new Float64Array(rows.length * BB);
    this.y = new Float64Array(n * B);
  }

  /** The matrix is zero but for `lambda` on its diagonal. */
  reset(lambda: number): void {
    this.diag.fill(0);
    this.off.fill(0);
    for (let i = 0; i < this.n; i++) {
      for (let k = 0; k < B; k++) this.diag[i * BB + k * 7] = lambda;
    }
  }

  /** Where the products of `a` with `b` go: a block, or `~block` when `b` comes later. */
  pair(a: number, b: number): number {
    if (a < 0 || b < 0) return 0;
    const [pa, pb] = [this.pos[a]!, this.pos[b]!];
    return pa > pb ? this.block.get(pa * this.n + pb)! : ~this.block.get(pb * this.n + pa)!;
  }

  /**
   * Adds the outer product of one row, whose entries for bodies `a` and `b` (−1: none) are at `o`;
   * `pair` is where the two meet.
   */
  addRow(a: number, b: number, pair: number, j: Float64Array, o: number): void {
    if (a >= 0) outer(this.diag, this.pos[a]! * BB, j, o, j, o);
    if (b >= 0) outer(this.diag, this.pos[b]! * BB, j, o + B, j, o + B);
    if (a < 0 || b < 0) return;
    if (pair >= 0) outer(this.off, pair * BB, j, o, j, o + B);
    else outer(this.off, ~pair * BB, j, o + B, j, o);
  }

  /** In place; false when the matrix is not positive definite. */
  factor(): boolean {
    const { diag, off, start, row, into } = this;
    let pair = 0;
    for (let k = 0; k < this.n; k++) {
      const d = k * BB;
      if (!factor6(diag, d)) return false;
      const from = start[k]!;
      const to = start[k + 1]!;
      for (let t = from; t < to; t++) {
        const o = t * BB;
        for (let r = 0; r < B; r++) {
          for (let c = 0; c < B; c++) {
            let s = off[o + r * B + c]!;
            for (let m = 0; m < c; m++) s -= off[o + r * B + m]! * diag[d + c * B + m]!;
            off[o + r * B + c] = s / diag[d + c * B + c]!;
          }
        }
      }
      for (let t = from; t < to; t++) {
        for (let u = from; u <= t; u++) {
          const at = into[pair++]!;
          if (at < 0) take(diag, row[t]! * BB, off, t * BB, t * BB);
          else take(off, at * BB, off, t * BB, u * BB);
        }
      }
    }
    return true;
  }

  /** Solves in place; six entries per body. */
  solve(x: Float64Array): void {
    const { diag, off, start, row, order, y, n } = this;
    for (let k = 0; k < n; k++) for (let i = 0; i < B; i++) y[k * B + i] = x[order[k]! * B + i]!;
    for (let k = 0; k < n; k++) {
      const d = k * BB;
      for (let r = 0; r < B; r++) {
        let s = y[k * B + r]!;
        for (let m = 0; m < r; m++) s -= diag[d + r * B + m]! * y[k * B + m]!;
        y[k * B + r] = s / diag[d + r * B + r]!;
      }
      for (let t = start[k]!; t < start[k + 1]!; t++) {
        for (let r = 0; r < B; r++) {
          let s = 0;
          for (let m = 0; m < B; m++) s += off[t * BB + r * B + m]! * y[k * B + m]!;
          y[row[t]! * B + r]! -= s;
        }
      }
    }
    for (let k = n - 1; k >= 0; k--) {
      for (let t = start[k]!; t < start[k + 1]!; t++) {
        for (let c = 0; c < B; c++) {
          let s = 0;
          for (let m = 0; m < B; m++) s += off[t * BB + m * B + c]! * y[row[t]! * B + m]!;
          y[k * B + c]! -= s;
        }
      }
      const d = k * BB;
      for (let r = B - 1; r >= 0; r--) {
        let s = y[k * B + r]!;
        for (let m = r + 1; m < B; m++) s -= diag[d + m * B + r]! * y[k * B + m]!;
        y[k * B + r] = s / diag[d + r * B + r]!;
      }
    }
    for (let k = 0; k < n; k++) for (let i = 0; i < B; i++) x[order[k]! * B + i] = y[k * B + i]!;
  }
}

/** dst += u vᵀ. */
function outer(
  dst: Float64Array,
  at: number,
  u: Float64Array,
  uo: number,
  v: Float64Array,
  vo: number,
): void {
  for (let i = 0; i < B; i++) {
    const s = u[uo + i]!;
    if (s === 0) continue;
    for (let j = 0; j < B; j++) dst[at + i * B + j]! += s * v[vo + j]!;
  }
}

/** dst −= P Qᵀ, with both blocks in `m`. */
function take(dst: Float64Array, at: number, m: Float64Array, p: number, q: number): void {
  for (let r = 0; r < B; r++) {
    for (let c = 0; c < B; c++) {
      let s = 0;
      for (let k = 0; k < B; k++) s += m[p + r * B + k]! * m[q + c * B + k]!;
      dst[at + r * B + c]! -= s;
    }
  }
}

/** Dense 6 × 6 Cholesky; the lower triangle keeps the factor. */
function factor6(a: Float64Array, o: number): boolean {
  for (let j = 0; j < B; j++) {
    let s = a[o + j * B + j]!;
    for (let m = 0; m < j; m++) s -= a[o + j * B + m]! ** 2;
    if (!(s > 0)) return false;
    const l = Math.sqrt(s);
    a[o + j * B + j] = l;
    for (let i = j + 1; i < B; i++) {
      let t = a[o + i * B + j]!;
      for (let m = 0; m < j; m++) t -= a[o + i * B + m]! * a[o + j * B + m]!;
      a[o + i * B + j] = t / l;
    }
  }
  return true;
}
