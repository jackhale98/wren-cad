// SPDX-License-Identifier: GPL-3.0-or-later
/** What a cylindrical face of a mesh is: its diameter, the side the material is on, how far round. */

import type { MeshBuffers } from '@wren-cad/contracts';

export interface Cylinder {
  diameter: number;
  /** The material is inside it (a shank), not around it (a bore). */
  external: boolean;
  /** It goes round for more than half a turn: a bore or a shaft, not a rounded corner or a slot end. */
  whole: boolean;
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
  const normalAt = (b: number): [number, number, number] => [
    n[b] as number,
    n[b + 1] as number,
    n[b + 2] as number,
  ];
  const normals = [normalAt(a)];
  for (let k = from + 1; k < from + 3 * count; k++) {
    const b = at(k);
    let along = 0;
    let turn = 0;
    for (let i = 0; i < 3; i++) {
      const dn = (n[b + i] as number) - (n[a + i] as number);
      along += ((p[b + i] as number) - (p[a + i] as number)) * dn;
      turn += dn * dn;
    }
    if (turn > 1e-3) {
      pairs.push({ along, turn });
      normals.push(normalAt(b));
    }
  }
  const turn = pairs.reduce((s, x) => s + x.turn, 0);
  if (turn === 0) return null; // flat
  const r = pairs.reduce((s, x) => s + x.along, 0) / turn;
  const off = Math.max(...pairs.map((x) => Math.abs(x.along - r * x.turn) / x.turn));
  if (off > 0.01 * Math.abs(r) || Math.abs(r) < 1e-6) return null; // a cone, a torus
  return { diameter: Math.round(2e4 * Math.abs(r)) / 1e4, external: r > 0, whole: spread(normals) };
}

/** Whether directions around an axis leave less than half a turn free between them. */
function spread(around: readonly (readonly [number, number, number])[]): boolean {
  const u = around[0];
  if (!u) return false;
  // The other direction of the plane they lie in: what is left of the one furthest from ±u.
  let v: [number, number, number] | null = null;
  let most = 1e-3;
  for (const n of around) {
    const d = n[0] * u[0] + n[1] * u[1] + n[2] * u[2];
    const rest: [number, number, number] = [n[0] - d * u[0], n[1] - d * u[1], n[2] - d * u[2]];
    const l = Math.hypot(...rest);
    if (l > most) {
      most = l;
      v = [rest[0] / l, rest[1] / l, rest[2] / l];
    }
  }
  if (!v) return false;
  const [x, y, z] = v;
  const angles = around
    .map((n) => Math.atan2(n[0] * x + n[1] * y + n[2] * z, n[0] * u[0] + n[1] * u[1] + n[2] * u[2]))
    .sort((a, b) => a - b);
  const gaps = angles.map((a, i) => (angles[i + 1] ?? (angles[0] as number) + 2 * Math.PI) - a);
  return Math.max(...gaps) < 0.95 * Math.PI;
}
