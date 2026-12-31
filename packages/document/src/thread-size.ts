// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Which thread fits a cylindrical face. A shank carries the thread's major diameter; a bore is made
 * with the tap drill. So the side the material is on decides: Ø5 is an M5 shank, but an M6 bore.
 */

import type { HoleSizeRow, HoleStandard, MeshBuffers } from '@wren-cad/contracts';
import { HOLE_TABLES } from './hole-tables';

export interface Cylinder {
  diameter: number;
  /** The material is inside it (a shank), not around it (a bore). */
  external: boolean;
}

/**
 * Size and side of a cylindrical face, from its mesh: between two of its points the offset along
 * the change of normal is `radius × change`, with a sign that says which way the normals spread.
 * Exact at any mesh quality. Null for a face that is not a cylinder.
 */
export function cylinderOf(
  mesh: Pick<MeshBuffers, 'positions' | 'normals' | 'indices' | 'faceRanges'>,
  face: number,
): Cylinder | null {
  const { positions: p, normals: n, indices } = mesh;
  const first = mesh.faceRanges[2 * face];
  const count = mesh.faceRanges[2 * face + 1];
  if (first === undefined || !count) return null;
  const at = (k: number) => 3 * (indices[k] as number);
  const from = 3 * first;
  const a = at(from);
  const pairs: { along: number; turn: number }[] = [];
  for (let k = from + 1; k < from + 3 * count; k++) {
    const b = at(k);
    let along = 0;
    let turn = 0;
    for (let i = 0; i < 3; i++) {
      const dn = (n[b + i] as number) - (n[a + i] as number);
      along += ((p[b + i] as number) - (p[a + i] as number)) * dn;
      turn += dn * dn;
    }
    if (turn > 1e-3) pairs.push({ along, turn });
  }
  const turn = pairs.reduce((s, x) => s + x.turn, 0);
  if (turn === 0) return null; // flat
  const r = pairs.reduce((s, x) => s + x.along, 0) / turn;
  const off = Math.max(...pairs.map((x) => Math.abs(x.along - r * x.turn) / x.turn));
  if (off > 0.01 * Math.abs(r) || Math.abs(r) < 1e-6) return null; // a cone, a torus
  return { diameter: Math.round(2e4 * Math.abs(r)) / 1e4, external: r > 0 };
}

/** The diameter a thread of this size needs on that side: the major diameter, or the tap drill. */
export function threadBlank(row: HoleSizeRow, external: boolean): number {
  return external ? row.nominal : row.tap.drill;
}

/** Whether the cylinder is the right blank for the size (5 % off at most). */
export function threadFits(row: HoleSizeRow, c: Cylinder): boolean {
  const want = threadBlank(row, c.external);
  return Math.abs(c.diameter - want) <= 0.05 * want;
}

/** The size of the standard that fits the cylinder best, or undefined when none does. */
export function threadFor(standard: HoleStandard, c: Cylinder): HoleSizeRow | undefined {
  const off = (r: HoleSizeRow) => Math.abs(c.diameter - threadBlank(r, c.external));
  const best = [...HOLE_TABLES[standard].rows].sort((a, b) => off(a) - off(b))[0];
  return best && threadFits(best, c) ? best : undefined;
}
