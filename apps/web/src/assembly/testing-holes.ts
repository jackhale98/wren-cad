/** A plate with holes and pins as the kernel would give it, for the tests of what goes on them. */

import {
  type ConnectorGeometry,
  type MeshBuffers,
  packConnectors,
  type Vec3,
} from '@wren-cad/contracts';
import type { PartRecord } from '../doc/part-record';

const SEGMENTS = 16;

export interface HoleSpec {
  at: [number, number];
  radius?: number;
  /** Where it starts and ends: a hole from the top face down, or a pin that stands on it. */
  z?: [number, number];
  /** Radians; less than a full turn is the end of a slot. */
  sweep?: number;
  /** The kernel gave its circles and its axis the other direction. */
  against?: boolean;
  /** In two halves, as other CAD programs export them. */
  halves?: boolean;
  /** Which way the flat faces at its two ends run from the rim: outwards, or inwards (a cap). */
  ends?: ['out' | 'in', 'out' | 'in'];
  /** The wall looks away from the axis. */
  solid?: boolean;
}

/** A plate with its top at z = 10 and its bottom at 0; `H0.top`, `H0.wall` and so on by index. */
export function plate(specs: readonly HoleSpec[]): PartRecord {
  const positions: number[] = [];
  const faces: { name: string; triangles: number[]; geometry: ConnectorGeometry }[] = [];
  const edges: { name: string; geometry: ConnectorGeometry }[] = [];
  const flat = (name: string, z: number, up: 1 | -1) => {
    const known = faces.find((f) => f.name === name);
    if (known) return known;
    faces.push({
      name,
      triangles: [],
      geometry: { kind: 'plane', origin: [0, 0, z], normal: [0, 0, up] },
    });
    return faces[faces.length - 1] as (typeof faces)[number];
  };
  const point = (x: number, y: number, z: number) => positions.push(x, y, z) / 3 - 1;
  flat('top', 10, 1);
  flat('bottom', 0, -1);
  specs.forEach((s, h) => {
    const { at, radius = 3, z = [10, 0], sweep = 2 * Math.PI, ends = ['out', 'out'] } = s;
    const name = (z0: number, end: number) =>
      z0 === 10 ? 'top' : z0 === 0 ? 'bottom' : `H${h}.end${end}`;
    const ring = (r: number, height: number, from: number, to: number) =>
      Array.from({ length: SEGMENTS + 1 }, (_, k) => {
        const angle = from + ((to - from) * k) / SEGMENTS;
        return point(at[0] + r * Math.cos(angle), at[1] + r * Math.sin(angle), height);
      });
    const turned = (s.solid === true) !== z[1] > z[0];
    const strip = (into: number[], a: number[], b: number[]) => {
      for (let k = 0; k < SEGMENTS; k++) {
        const [p, q, r, t] = [a[k], a[k + 1], b[k + 1], b[k]] as [number, number, number, number];
        into.push(...(turned ? [p, r, q, p, t, r] : [p, q, r, p, r, t]));
      }
    };
    const halves = s.halves ? [0, sweep / 2] : [0];
    const direction: Vec3 = [0, 0, s.against ? -1 : 1];
    halves.forEach((from, half) => {
      const to = from + sweep / halves.length;
      const part = s.halves ? `.${half}` : '';
      const wall: number[] = [];
      strip(wall, ring(radius, z[0], from, to), ring(radius, z[1], from, to));
      const extent: [number, number] = s.against ? [-z[0], -z[1]] : [z[1], z[0]];
      extent.sort((a, b) => a - b);
      faces.push({
        name: `H${h}.wall${part}`,
        triangles: wall,
        geometry: { kind: 'axis', origin: [...at, 0], direction, extent, radius },
      });
      z.forEach((height, end) => {
        const to2 = ends[end] === 'out' ? radius + 2 : radius / 2;
        const on = flat(name(height, end), height, height === 0 ? -1 : 1);
        strip(on.triangles, ring(radius, height, from, to), ring(to2, height, from, to));
        edges.push({
          name: `H${h}.${end === 0 ? 'rim' : 'far'}${part}`,
          geometry: { kind: 'circle', center: [...at, height], normal: direction, radius },
        });
      });
    });
  });
  let first = 0;
  const mesh = {
    positions: new Float32Array(positions),
    normals: new Float32Array(positions.length),
    indices: new Uint32Array(faces.flatMap((f) => f.triangles)),
    faceRanges: new Uint32Array(
      faces.flatMap((f) => {
        const range = [first, f.triangles.length / 3];
        first += f.triangles.length / 3;
        return range;
      }),
    ),
    edgePositions: new Float32Array(),
    edgeRanges: new Uint32Array(),
    faceNames: faces.map((f) => f.name),
    edgeNames: edges.map((e) => e.name),
    bbox: { min: [0, 0, 0], max: [100, 100, 10] },
  } as MeshBuffers;
  const connectors = {
    bodyId: 'plate',
    faces: packConnectors(faces.map((f) => f.geometry)),
    edges: packConnectors(edges.map((e) => e.geometry)),
    vertexNames: [],
    vertices: new Float64Array(),
  };
  return {
    key: '',
    bodies: [{ id: 'plate', mesh }],
    sketches: [],
    references: [],
    connectors: [connectors],
  };
}
