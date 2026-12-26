/**
 * What mates read from a part (M6 6.1c, ADR-110). Lead-owned.
 *
 * The exact geometry of every face, edge and vertex a mate connector can use, by persistent name,
 * in part coordinates (mm). It is computed once per version of a part and cached with its meshes,
 * so an assembly can place parts and solve its mates with no B-rep loaded.
 */

import type { Vec3 } from './document';

export type ConnectorGeometry =
  /** A planar face: its centroid and outward normal. */
  | { kind: 'plane'; origin: Vec3; normal: Vec3 }
  /**
   * A cylindrical, conical or toroidal face: a point on its axis, the axis, and where the face runs
   * along it from that point (`[0, 0]` for a torus). `radius` only for a cylinder.
   */
  | {
      kind: 'axis';
      origin: Vec3;
      direction: Vec3;
      extent: [number, number];
      radius?: number;
    }
  /** A circular edge, arcs included. */
  | { kind: 'circle'; center: Vec3; normal: Vec3; radius: number }
  | { kind: 'line'; a: Vec3; b: Vec3 }
  | { kind: 'sphere'; center: Vec3; radius: number }
  | { kind: 'point'; at: Vec3 };

/**
 * `ConnectorGeometry | null` for a list of faces or edges, packed: a part has thousands, and they
 * are stored and sent between threads far more often than read. `null` = no mate can use it (a
 * freeform face).
 */
export interface ConnectorTable {
  /** One per entry: an index into `CONNECTOR_KINDS`, 0 = null. */
  kinds: Uint8Array;
  /** `CONNECTOR_STRIDE` numbers per entry, in the order `packConnectors` writes them. */
  values: Float64Array;
}

export interface BodyConnectors {
  /** `BodyResult.id`. */
  bodyId: string;
  /** Parallel to `MeshBuffers.faceNames` and `edgeNames`: the names are not repeated here. */
  faces: ConnectorTable;
  edges: ConnectorTable;
  /** Meshes carry no vertex names, so these do. xyz per name. */
  vertexNames: string[];
  vertices: Float64Array;
}

export interface PartConnectors {
  /** `RegenResult.revision` they were read from: another regen may have run in the meantime. */
  revision: number;
  bodies: BodyConnectors[];
}

const KINDS = [null, 'plane', 'axis', 'circle', 'line', 'sphere'] as const;
export const CONNECTOR_KINDS: readonly (ConnectorGeometry['kind'] | null)[] = KINDS;
/** The longest entry: an axis (point, direction, extent, radius). */
export const CONNECTOR_STRIDE = 9;

function numbersOf(g: ConnectorGeometry): readonly number[] {
  switch (g.kind) {
    case 'plane':
      return [...g.origin, ...g.normal];
    case 'axis':
      return [...g.origin, ...g.direction, ...g.extent, g.radius ?? Number.NaN];
    case 'circle':
      return [...g.center, ...g.normal, g.radius];
    case 'line':
      return [...g.a, ...g.b];
    case 'sphere':
      return [...g.center, g.radius];
    case 'point':
      return g.at;
  }
}

/** Points are vertices, which have a table of their own: here they are packed as null. */
export function packConnectors(list: readonly (ConnectorGeometry | null)[]): ConnectorTable {
  const kinds = new Uint8Array(list.length);
  const values = new Float64Array(list.length * CONNECTOR_STRIDE);
  list.forEach((g, i) => {
    const kind = g ? KINDS.indexOf(g.kind as never) : 0;
    if (!g || kind <= 0) return;
    kinds[i] = kind;
    values.set(numbersOf(g), i * CONNECTOR_STRIDE);
  });
  return { kinds, values };
}

/** Entry `i` of a packed table; null when there is none or no mate can use it. */
export function connectorAt(table: ConnectorTable, i: number): ConnectorGeometry | null {
  const kind = KINDS[table.kinds[i] ?? 0];
  if (!kind) return null;
  const at = i * CONNECTOR_STRIDE;
  const n = (k: number) => table.values[at + k] as number;
  const v = (k: number): Vec3 => [n(k), n(k + 1), n(k + 2)];
  switch (kind) {
    case 'plane':
      return { kind, origin: v(0), normal: v(3) };
    case 'axis': {
      const radius = n(8);
      return {
        kind,
        origin: v(0),
        direction: v(3),
        extent: [n(6), n(7)],
        ...(Number.isNaN(radius) ? {} : { radius }),
      };
    }
    case 'circle':
      return { kind, center: v(0), normal: v(3), radius: n(6) };
    case 'line':
      return { kind, a: v(0), b: v(3) };
    case 'sphere':
      return { kind, center: v(0), radius: n(3) };
  }
}
