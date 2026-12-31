/**
 * The other holes of a part that are like a picked one: where a component that is fastened to one of
 * them can be repeated. Like means the same radius, a parallel axis, and the material on the same
 * side: the far end of a hole through a plate is another place, and so is a pin of that radius.
 *
 * An edge does not say which side its material is on, but the faces that meet in it do, so this
 * looks at the triangles along the rim. Read from the stored shape: no kernel is needed.
 */

import {
  type ConnectorGeometry,
  type ConnectorTable,
  connectorAt,
  type EntityRef,
  type MeshBuffers,
  type Vec3,
} from '@wren-cad/contracts';
import type { PartRecord } from '../doc/part-record';

export interface Hole {
  /** The edge or face to fasten to, by its persistent name. */
  name: string;
  /** Where a mate on it is, in the part: the middle of the circle or of the cylinder. */
  center: Vec3;
  /** Its own direction is against that of the picked one, which means nothing but turns a mate. */
  reversed: boolean;
  /** It starts in a flat face that the picked one starts in too. */
  near: boolean;
}

type Round = { center: Vec3; axis: Vec3; radius: number; from: number; to: number };

/** mm. Meshes are in single precision. */
const TOUCH = 2e-3;
/** A gap in the turn larger than this: an arc, such as the end of a slot or a fillet. */
const OPEN = (100 * Math.PI) / 180;
/** The faces along two rims lie the same way within this. */
const ALIKE = (10 * Math.PI) / 180;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const along = (a: Vec3, d: Vec3, by: number): Vec3 => [
  a[0] + d[0] * by,
  a[1] + d[1] * by,
  a[2] + d[2] * by,
];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** A circle, or a cylinder by its middle; null for anything else. */
function roundOf(g: ConnectorGeometry | null): Round | null {
  if (g?.kind === 'circle') {
    return { center: g.center, axis: g.normal, radius: g.radius, from: 0, to: 0 };
  }
  if (g?.kind !== 'axis' || g.radius === undefined) return null;
  const half = (g.extent[1] - g.extent[0]) / 2;
  const center = along(g.origin, g.direction, g.extent[0] + half);
  return { center, axis: g.direction, radius: g.radius, from: -half, to: half };
}

/** How far `p` is along the axis of `r` and from it. */
function polar(r: Round, axis: Vec3, p: Vec3): { up: number; out: number } {
  const v = minus(p, r.center);
  const up = dot(v, axis);
  return { up, out: Math.hypot(...along(v, axis, -up)) };
}

/** A face along a rim: which way it leaves it, as an angle from straight out towards the axis. */
interface Leaf {
  face: number;
  way: number;
}

interface Site {
  round: Round;
  body: number;
  /** The edges or faces that make it up: a circle can be in two halves. */
  parts: number[];
  leaves: Leaf[];
  /** Angles about the axis at which the mesh touches it. */
  turns: number[];
}

/** Goes over the triangles of a body once and notes what they say about each place. */
function look(mesh: MeshBuffers, sites: readonly Site[], axis: Vec3, walls: boolean): void {
  const { positions: p, indices, faceRanges } = mesh;
  const x: Vec3 = cross(axis, Math.abs(axis[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]);
  const l = Math.hypot(...x);
  const ex: Vec3 = [x[0] / l, x[1] / l, x[2] / l];
  const ey = cross(axis, ex);
  // Where every vertex is along the axis and across it: all places share the axis' direction.
  const n = p.length / 3;
  const at = new Float64Array(p.length);
  for (let i = 0; i < n; i++) {
    const v: Vec3 = [p[3 * i] as number, p[3 * i + 1] as number, p[3 * i + 2] as number];
    at.set([dot(v, ex), dot(v, ey), dot(v, axis)], 3 * i);
  }
  for (const s of sites) {
    const { round, parts, turns, leaves } = s;
    const [cx, cy, cz] = [ex, ey, axis].map((d) => dot(round.center, d)) as Vec3;
    const on = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const up = (at[3 * i + 2] as number) - cz;
      if (up < round.from - TOUCH || up > round.to + TOUCH) continue;
      const out = Math.hypot((at[3 * i] as number) - cx, (at[3 * i + 1] as number) - cy);
      if (Math.abs(out - round.radius) <= TOUCH) on[i] = 1;
    }
    const rel = (i: number): Vec3 => [
      (at[3 * i] as number) - cx,
      (at[3 * i + 1] as number) - cy,
      (at[3 * i + 2] as number) - cz,
    ];
    for (let face = 0; 2 * face + 1 < faceRanges.length; face++) {
      const first = 3 * (faceRanges[2 * face] as number);
      const end = first + 3 * (faceRanges[2 * face + 1] as number);
      const wall = walls && parts.includes(face);
      let [sumOut, sumUp, touches] = [0, 0, false];
      for (let t = first; t < end; t += 3) {
        const abc = [indices[t], indices[t + 1], indices[t + 2]] as [number, number, number];
        const hits = abc.map((i) => on[i] as number) as [number, number, number];
        const count = hits[0] + hits[1] + hits[2];
        if (count < 2) continue;
        if (wall || !walls) {
          for (const i of abc) {
            if (on[i]) turns.push(Math.atan2(rel(i)[1], rel(i)[0]));
          }
        }
        if (wall) continue;
        // The rim's piece in this triangle, and the corner across it. With all three on the rim the
        // triangle is inside it.
        const across = count === 3 ? 2 : hits.indexOf(0);
        const [a, b] = abc.filter((_, k) => k !== across).map(rel) as [Vec3, Vec3];
        const middle = along(a, minus(b, a), 0.5);
        const run = minus(b, a);
        const v = minus(rel(abc[across] as number), middle);
        const side = along(v, run, -dot(v, run) / Math.max(dot(run, run), 1e-12));
        const r = Math.hypot(middle[0], middle[1]) || 1;
        const out = count === 3 ? -1 : (side[0] * middle[0] + side[1] * middle[1]) / r;
        const up = count === 3 ? 0 : side[2];
        const size = Math.hypot(out, up) || 1;
        sumOut += out / size;
        sumUp += up / size;
        touches = true;
      }
      if (touches) leaves.push({ face, way: Math.atan2(sumUp, sumOut) });
    }
  }
}

/** The mesh goes all the way round. */
function closed({ turns }: Site): boolean {
  if (turns.length === 0) return false;
  const sorted = [...turns].sort((a, b) => a - b);
  const last = (sorted[0] as number) + 2 * Math.PI - (sorted[sorted.length - 1] as number);
  return sorted.every((t, i) => i === 0 || t - (sorted[i - 1] as number) < OPEN) && last < OPEN;
}

const apart = (a: number, b: number): number =>
  Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/** The faces leave both the same way: same kind of hole, same side. In how many pieces is no matter. */
function alike(a: Site, b: Site): boolean {
  const within = (x: Site, y: Site) =>
    x.leaves.every(({ way }) => y.leaves.some((l) => apart(l.way, way) < ALIKE));
  return a.leaves.length > 0 && within(a, b) && within(b, a);
}

/** The triangles of a cylinder look at its axis: a hole and not a shaft. */
function hollow(mesh: MeshBuffers, s: Site): boolean {
  const first = 3 * (mesh.faceRanges[2 * (s.parts[0] as number)] as number);
  const [a, b, c] = [0, 1, 2].map((k) => {
    const i = 3 * (mesh.indices[first + k] as number);
    return [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]] as Vec3;
  }) as [Vec3, Vec3, Vec3];
  const middle = along(along(a, b, 1), c, 1).map((v) => v / 3) as Vec3;
  return dot(cross(minus(b, a), minus(c, a)), minus(middle, s.round.center)) < 0;
}

const known = new WeakMap<PartRecord, Map<string, Hole[]>>();

/** All of them, those that start in the same flat face first, each lot from the nearest on. */
export function holesLike(record: PartRecord, ref: Pick<EntityRef, 'kind' | 'name'>): Hole[] {
  if (!record.connectors) return []; // not read yet
  const of = known.get(record) ?? new Map<string, Hole[]>();
  known.set(record, of);
  const key = `${ref.kind}|${ref.name}`;
  const found = of.get(key) ?? find(record, ref);
  of.set(key, found);
  return found;
}

/** Something has the same radius and a parallel axis: worth a closer look. Cheap. */
export function mayHaveMore(record: PartRecord, ref: Pick<EntityRef, 'kind' | 'name'>): boolean {
  return candidates(record, ref) !== null;
}

function candidates(record: PartRecord, { kind, name }: Pick<EntityRef, 'kind' | 'name'>) {
  if (kind !== 'edge' && kind !== 'face') return null;
  const lists = record.bodies.map(({ id, mesh }) => {
    const c = record.connectors?.find((x) => x.bodyId === id);
    const table: ConnectorTable | undefined = kind === 'edge' ? c?.edges : c?.faces;
    return { names: kind === 'edge' ? mesh.edgeNames : mesh.faceNames, table };
  });
  const count = new Map<string, number>();
  for (const { names } of lists) for (const n of names) count.set(n, (count.get(n) ?? 0) + 1);
  if (count.get(name) !== 1) return null;
  const read = (body: number, i: number) => {
    const { table } = lists[body] as (typeof lists)[number];
    return table ? roundOf(connectorAt(table, i)) : null;
  };
  const home = lists.findIndex(({ names }) => names.includes(name));
  const picked = read(home, lists[home]?.names.indexOf(name) ?? -1);
  if (!picked) return null;
  const sites: Site[] = [];
  let mine: Site | null = null;
  lists.forEach(({ names }, body) => {
    names.forEach((n, i) => {
      const round = read(body, i);
      if (!round || Math.abs(round.radius - picked.radius) > TOUCH / 2) return;
      if (Math.abs(dot(round.axis, picked.axis)) < 1 - 1e-6) return;
      const same = sites.find((s) => {
        if (s.body !== body) return false;
        const { up, out } = polar(s.round, picked.axis, round.center);
        return out <= TOUCH && Math.abs(up) <= TOUCH + (s.round.to + round.to) / 2;
      });
      if (same) same.parts.push(i);
      else sites.push({ round, body, parts: [i], leaves: [], turns: [] });
      if (n === name) mine = same ?? (sites[sites.length - 1] as Site);
    });
  });
  if (!mine) return null;
  const own: Site = mine;
  const others = sites.filter(
    (s) => s !== own && polar(own.round, picked.axis, s.round.center).out > TOUCH,
  );
  return others.length === 0 ? null : { picked, own, others, lists, count };
}

function find(record: PartRecord, ref: Pick<EntityRef, 'kind' | 'name'>): Hole[] {
  const c = candidates(record, ref);
  if (!c) return [];
  const { picked, own, others, lists, count } = c;
  const walls = ref.kind === 'face';
  record.bodies.forEach(({ mesh }, body) => {
    const here = [own, ...others].filter((s) => s.body === body);
    if (here.length > 0) look(mesh, here, picked.axis, walls);
  });
  if (!closed(own)) return [];
  const meshOf = (s: Site) => (record.bodies[s.body] as PartRecord['bodies'][number]).mesh;
  const like = walls
    ? (s: Site) => hollow(meshOf(s), s) === hollow(meshOf(own), own)
    : (s: Site) => alike(own, s);
  const flat = ({ body, leaves }: Site): string[] => {
    const table = record.connectors?.find((x) => x.bodyId === record.bodies[body]?.id)?.faces;
    return leaves.flatMap(({ face }) =>
      table && connectorAt(table, face)?.kind === 'plane' ? [`${body}|${face}`] : [],
    );
  };
  const ground = new Set(flat(own));
  const holes = others.flatMap((s): (Hole & { far: number })[] => {
    const names = lists[s.body]?.names ?? [];
    // A name that two of them have is no name.
    const i = s.parts.find((k) => count.get(names[k] as string) === 1);
    if (i === undefined || !closed(s) || !like(s)) return [];
    const round = roundOf(connectorAt(lists[s.body]?.table as ConnectorTable, i)) ?? s.round;
    return [
      {
        name: names[i] as string,
        center: round.center,
        reversed: dot(round.axis, picked.axis) < 0,
        near: flat(s).some((f) => ground.has(f)),
        far: Math.hypot(...minus(round.center, picked.center)),
      },
    ];
  });
  return holes
    .sort((a, b) => Number(b.near) - Number(a.near) || a.far - b.far)
    .map(({ far: _far, ...h }) => h);
}
