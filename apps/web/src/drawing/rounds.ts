/**
 * The round faces of a built part, for what the drawing kernel does not project: centre lines need
 * to know which faces are cylinders (read from the mesh, whose normals are exact), and cosmetic
 * threads where a tapped hole or a threaded shaft starts (read from the model's anchors, so pattern
 * and mirror copies are right too).
 */

import type {
  AnchorAnswer,
  AnchorQuery,
  EntityRef,
  Expr,
  HoleFeature,
  Id,
  MeshBuffers,
  ModelingApi,
  RegenSlot,
  ThreadFeature,
  Vec3,
  WrenDoc,
} from '@wren-cad/contracts';
import { holeRow } from '@wren-cad/document';
import type { CosmeticThread, RoundFaces } from '@wren-cad/drawing';
import { drawingDocument } from '../doc/drawing-support';
import { host } from './host';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** The radius of a mesh face when it is a cylinder: its normals lie in one plane, about one line. */
export function cylinderRadius(mesh: MeshBuffers, index: number): number | null {
  const first = mesh.faceRanges[index * 2];
  const count = mesh.faceRanges[index * 2 + 1];
  if (first === undefined || !count) return null;
  const at = (a: Float32Array, i: number): Vec3 => [
    a[i * 3] as number,
    a[i * 3 + 1] as number,
    a[i * 3 + 2] as number,
  ];
  const ids = [...new Set(mesh.indices.subarray(first * 3, (first + count) * 3))];
  const n0 = at(mesh.normals, ids[0] as number);
  let axis: Vec3 | null = null;
  let best = 0.05;
  for (const i of ids) {
    const c = cross(n0, at(mesh.normals, i));
    const l = Math.hypot(...c);
    if (l > best) {
      best = l;
      axis = [c[0] / l, c[1] / l, c[2] / l];
    }
  }
  if (!axis) return null;
  const p0 = at(mesh.positions, ids[0] as number);
  let radius: number | null = null;
  for (const i of ids) {
    const n = at(mesh.normals, i);
    if (Math.abs(dot(n, axis)) > 2e-3) return null;
    const p = at(mesh.positions, i);
    const dn: Vec3 = [n[0] - n0[0], n[1] - n0[1], n[2] - n0[2]];
    const turned = dot(dn, dn);
    if (turned < 0.01) continue;
    const r = Math.abs(dot([p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]], dn)) / turned;
    if (radius !== null && Math.abs(r - radius) > 5e-3 * radius + 1e-3) return null;
    radius ??= r;
  }
  return radius;
}

/** Which faces of these meshes are cylinders, asked by name. */
export function cylinderTest(meshes: readonly MeshBuffers[]): (face: string) => boolean {
  const known = new Map<string, boolean>();
  return (face) => {
    let is = known.get(face);
    if (is === undefined) {
      is = meshes.some((m) => {
        const i = m.faceNames.indexOf(face);
        return i >= 0 && cylinderRadius(m, i) !== null;
      });
      known.set(face, is);
    }
    return is;
  };
}

const evaluator = (doc: WrenDoc) => (e: Expr | undefined, kind: 'length' | 'angle') => {
  if (e === undefined) return undefined;
  const r = host.evaluate(e, kind, doc);
  return r.ok && Number.isFinite(r.value) ? r.value : null;
};

/**
 * A hole's diameters and depths as the kernel drills them: the table, with the feature's own values
 * over it. Undefined when one of those has no value: the table's number never stands in for it.
 */
export function holeSizeOf(doc: WrenDoc, hole: HoleFeature) {
  const ev = evaluator(doc);
  let failed = false;
  const stated = <K extends string>(key: K, e: Expr | undefined, kind: 'length' | 'angle') => {
    const v = ev(e, kind);
    if (v === null) failed = true;
    return (v === undefined || v === null ? {} : { [key]: v }) as { [k in K]?: number };
  };
  const r = drawingDocument().resolveHoleSize({
    standard: hole.standard,
    kind: hole.kind,
    size: hole.size,
    fit: hole.fit,
    ...stated('diameter', hole.diameter, 'length'),
    counterbore: {
      ...stated('diameter', hole.counterbore?.diameter, 'length'),
      ...stated('depth', hole.counterbore?.depth, 'length'),
    },
    countersink: {
      ...stated('diameter', hole.countersink?.diameter, 'length'),
      ...stated('angle', hole.countersink?.angle, 'angle'),
    },
  });
  return failed || !r.ok ? undefined : r.value;
}

/** A thread as a feature states it. `limits`: its diameters, major first. */
interface Stated {
  feature: HoleFeature | ThreadFeature;
  /** The faces it is on. Pieces of one split wall are one entry. */
  faces: string[];
  limits: [number, number];
  /** Undefined: all along its face. */
  length: number | undefined;
}

const COPY = /^F[0-9A-Za-z]+:(?:inst\d+|mirror)\((.*)\)(?:#\d+)?$/;

/** The hole feature a face is a wall of, its own or that of a pattern or mirror copy. */
export function holeOfWall(face: string): Id | null {
  let inner = face;
  for (let m = COPY.exec(inner); m; m = COPY.exec(inner)) inner = m[1] as string;
  return /^F([0-9A-Za-z]+):hole\(.*\):wall(?:#\d+)?$/.exec(inner)?.[1] ?? null;
}

function statedThreads(doc: WrenDoc, partId: Id, names: readonly string[]): Stated[] {
  const ev = evaluator(doc);
  const out: Stated[] = [];
  const walls = new Map<Id, Map<string, string[]>>();
  for (const n of names) {
    const id = holeOfWall(n);
    if (!id) continue;
    const own = walls.get(id) ?? new Map<string, string[]>();
    walls.set(id, own);
    const whole = n.replace(/#\d+$/, '');
    own.set(whole, [...(own.get(whole) ?? []), n]);
  }
  for (const f of doc.parts.find((p) => p.id === partId)?.features ?? []) {
    if (f.type === 'hole' && f.kind === 'tapped') {
      const size = holeSizeOf(doc, f);
      const length = ev(f.thread?.depth, 'length');
      if (!size?.thread || length === null) continue;
      for (const faces of walls.get(f.id)?.values() ?? [])
        out.push({ feature: f, faces, limits: [size.thread.nominal, size.diameter], length });
    } else if (f.type === 'thread' && names.includes(f.face.name)) {
      const row = holeRow(f.standard, f.size);
      const length = ev(f.length, 'length');
      if (!row || length === null) continue;
      out.push({
        feature: f,
        faces: [f.face.name],
        limits: [row.nominal, row.tap.drill],
        length,
      });
    }
  }
  return out;
}

/** The threads of a built part; asked while its slot is open. Nothing is drawn that is not known. */
export async function threadsOf(
  port: Partial<Pick<ModelingApi, 'annotationAnchors'>>,
  doc: WrenDoc,
  partId: Id,
  slot: RegenSlot,
  meshes: readonly MeshBuffers[],
): Promise<CosmeticThread[]> {
  const stated = statedThreads(
    doc,
    partId,
    meshes.flatMap((m) => m.faceNames),
  );
  if (stated.length === 0 || !port.annotationAnchors) return [];
  const faces = stated.flatMap((s) => s.faces);
  const queries = faces.flatMap((name): AnchorQuery[] => {
    const ref: EntityRef = { name, kind: 'face' };
    return [{ ref }, { ref, annotationKind: 'diameter' }];
  });
  const r = await port.annotationAnchors(partId, queries, slot);
  if (!r.ok) return [];
  const answers = new Map(faces.map((n, i) => [n, [r.value[2 * i], r.value[2 * i + 1]] as const]));
  return stated.flatMap((s) => placed(s, answers, meshes));
}

type Answers = ReadonlyMap<string, readonly [AnchorAnswer | undefined, AnchorAnswer | undefined]>;

function placed(s: Stated, answers: Answers, meshes: readonly MeshBuffers[]): CosmeticThread[] {
  const pieces = s.faces.flatMap((face) => {
    const [a, c] = answers.get(face) ?? [];
    const axis = a?.anchor;
    const rim = c?.anchor;
    return axis?.kind === 'axis' && rim?.kind === 'circle' ? [{ face, axis, rim }] : [];
  });
  const one = pieces[0];
  if (!one) return [];
  const { origin, direction } = one.axis;
  const station = (p: Vec3) =>
    dot([p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]], direction);
  const ends = pieces.flatMap(({ axis }) =>
    axis.extent.map((t) =>
      station([
        axis.origin[0] + axis.direction[0] * t,
        axis.origin[1] + axis.direction[1] * t,
        axis.origin[2] + axis.direction[2] * t,
      ]),
    ),
  );
  const [lo, hi] = [Math.min(...ends), Math.max(...ends)];
  // A hole's rim is at its entry, facing out. A shaft's thread starts at its free end: the one
  // with less of the part beyond it.
  let fromHi = dot(one.rim.normal, direction) > 0;
  if (s.feature.type === 'thread') {
    const body = meshes.find((m) => m.faceNames.includes(one.face)) as MeshBuffers;
    let [least, most] = [lo, hi];
    for (let i = 0; i + 2 < body.positions.length; i += 3) {
      const t = station([
        body.positions[i] as number,
        body.positions[i + 1] as number,
        body.positions[i + 2] as number,
      ]);
      least = Math.min(least, t);
      most = Math.max(most, t);
    }
    if (Math.abs(most - hi - (lo - least)) > 1e-3) fromHi = most - hi < lo - least;
  }
  const at = fromHi ? hi : lo;
  const into = direction.map((v) => (fromHi ? 0 - v : v)) as Vec3;
  const start = origin.map((v, k) => v + (direction[k] as number) * at) as Vec3;
  const length = Math.min(s.length ?? hi - lo, hi - lo);
  const radius = one.rim.radius;
  // The face is one limit of the thread; the line drawn is the other.
  const [major, minor] = [s.limits[0] / 2, s.limits[1] / 2];
  const limit = Math.abs(radius - major) < Math.abs(radius - minor) ? minor : major;
  if (Math.abs(limit - radius) < 1e-6) return [];
  return pieces.map(({ face }) => ({
    face,
    start,
    into,
    length,
    ends: length < hi - lo - 1e-3,
    radius,
    limit,
  }));
}

export const roundsOf = (
  meshes: readonly MeshBuffers[],
  threads: readonly CosmeticThread[],
): RoundFaces => ({ isCylinder: cylinderTest(meshes), threads });
