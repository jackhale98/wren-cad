import type { MeshBuffers, Vec3 } from '@wren-cad/contracts';
import { boxMesh } from '@wren-cad/test-fixtures';
import { describe, expect, it } from 'vitest';
import { hiddenVertices } from '../src/hidden-vertices';
import { deriveVertices } from '../src/ids';

const R = 5;
/** On a circle of radius 5 at height `z`, `t` in turns. */
const on = (t: number, z = 0): Vec3 => [
  R * Math.cos(2 * Math.PI * t),
  R * Math.sin(2 * Math.PI * t),
  z,
];
const arc = (from: number, to: number, z = 0, n = 24): Vec3[] =>
  Array.from({ length: n + 1 }, (_, i) => on(from + ((to - from) * i) / n, z));

/** A mesh of these edges, by name; `triangles` as corner points. */
function mesh(edges: [string, Vec3[]][], triangles: Vec3[][] = []): MeshBuffers {
  const points = edges.flatMap(([, p]) => p);
  let at = 0;
  return {
    positions: new Float32Array(triangles.flat(2)),
    normals: new Float32Array(triangles.flat(2).length),
    indices: new Uint32Array(triangles.flat().map((_, i) => i)),
    faceRanges: new Uint32Array(),
    faceNames: [],
    edgePositions: new Float32Array(points.flat()),
    edgeRanges: new Uint32Array(
      edges.flatMap(([, p]) => {
        at += p.length;
        return [at - p.length, p.length];
      }),
    ),
    edgeNames: edges.map(([name]) => name),
    bbox: { min: [-R, -R, 0], max: [R, R, 10] },
  };
}
/** The places of the vertices that can be picked, rounded. */
function shown(m: MeshBuffers): number[][] {
  const v = deriveVertices(m.edgePositions, m.edgeRanges, m.bbox);
  const hidden = hiddenVertices(m);
  return Array.from({ length: v.length / 3 }, (_, i) => i)
    .filter((i) => !hidden.has(i))
    .map((i) => [0, 1, 2].map((k) => Math.round((v[3 * i + k] as number) * 100) / 100 + 0));
}

const [SIDE, TOP, NOTCH] = ['F1:face.side', 'F1:face.zmax', 'F2:face.xmax'];
const SEAM = `edge(${SIDE}|${SIDE})`;
const RIM = `edge(${SIDE}|${TOP})`;

describe('vertices nobody can see', () => {
  it('leaves the corners of a box alone', () => {
    expect(hiddenVertices(boxMesh(40, 30, 20)).size).toBe(0);
  });

  it('the point where a circle starts, with a seam or without', () => {
    expect(shown(mesh([[RIM, arc(0, 1)]]))).toEqual([]);
    const cylinder = mesh([
      [`edge(${SIDE}|F1:face.zmin)`, arc(0, 1)],
      [RIM, arc(0, 1, 10)],
      [SEAM, [on(0), on(0, 10)]],
    ]);
    expect(shown(cylinder)).toEqual([]);
    // Its own name for the rim makes no difference: what counts is how the lines run.
    expect(shown({ ...cylinder, edgeNames: ['F9:unnamed#0', 'F9:unnamed#1', SEAM] })).toEqual([]);
  });

  it('the seam’s end on a rim that is cut open, but not the corners of the cut', () => {
    const m = mesh([
      [`${RIM}#0`, arc(0.25, 1, 10)],
      [`${RIM}#1`, arc(0, 0.125, 10)],
      [`edge(${SIDE}|${NOTCH})`, [on(0.125, 10), on(0.125, 5)]],
      [SEAM, [on(0), on(0, 10)]],
      [`edge(${TOP}|${NOTCH})`, [on(0.125, 10), on(0.25, 10)]],
    ]);
    expect(shown(m)).not.toContainEqual([5, 0, 10]);
    expect(shown(m)).toContainEqual([0, 5, 10]);
    expect(shown(m)).toContainEqual([3.54, 3.54, 10]);
  });

  it('a corner stays, on a closed line and at the end of a seam', () => {
    const drop: Vec3[] = [[10, 0, 0], ...arc(0.2, 0.8), [10, 0, 0]];
    expect(shown(mesh([[RIM, drop]]))).toEqual([[10, 0, 0]]);
    const bent = mesh([
      [`${RIM}#0`, arc(0, 0.5)],
      [`${RIM}#1`, [on(0.5), on(0)]],
      [SEAM, [on(0), on(0, 10)]],
    ]);
    expect(shown(bent)).toContainEqual([5, 0, 0]);
  });

  it('two lines that go on into each other keep the point between them', () => {
    const m = mesh([
      [`${RIM}#0`, arc(0, 0.5)],
      [`${RIM}#1`, arc(0.5, 1)],
    ]);
    expect(shown(m)).toHaveLength(2);
  });

  it('a cone’s tip is a point, a ball’s pole is not', () => {
    const seam: [string, Vec3[]] = [SEAM, [on(0), [0, 0, 10]]];
    const fan = (tip: Vec3, z: number, r: number) =>
      Array.from({ length: 12 }, (_, i) => {
        const at = (k: number): Vec3 => {
          const [x, y] = on(k / 12);
          return [(x * r) / R, (y * r) / R, z];
        };
        return [tip, at(i), at(i + 1)];
      });
    const base: [string, Vec3[]] = [RIM, arc(0, 1)];
    expect(shown(mesh([base, seam], fan([0, 0, 10], 0, R)))).toEqual([[0, 0, 10]]);
    // The ring of a ball of radius 10 that is 10° from its pole.
    expect(shown(mesh([base, seam], fan([0, 0, 10], 9.85, 1.74)))).toEqual([]);
  });
});
