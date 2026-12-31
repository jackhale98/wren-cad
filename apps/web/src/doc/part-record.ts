/**
 * The cached shape of one part (M6 6.1c, ADR-110): what the app needs to show it, pick on it, weigh
 * it and mate it with no kernel. Regenerable: it is kept beside the project, never in it, except in
 * a `.wrencad` file, where `.wren/parts/` makes the first open on another device instant.
 *
 * File: "WPR1" · u32 headerBytes · UTF-8 JSON (padded so that data starts at a multiple of 8) · the
 * typed arrays back to back, each padded to 8. In the JSON a typed array is `{ "$": n }`, the n-th
 * of `arrays`. Little endian.
 */

import type {
  BodyConnectors,
  Id,
  MassProperties,
  MeshBuffers,
  ReferenceResult,
  RegenResult,
  SketchResult,
  WrenDoc,
} from '@wren-cad/contracts';
import { canonicalJson, partInputs } from '@wren-cad/document';
import { followBlockedCauses } from '../model/explain';
import { hash64 } from './content-key';

/** Raise it when the record changes, or the engine gives another result for the same inputs. */
const VERSION = 2;
const MAGIC = 0x31525057; // "WPR1" little endian

export interface BrokenFeature {
  featureId: Id;
  /** `blocked`: not built because of another one, `by`. */
  state: 'error' | 'needsAttention' | 'blocked';
  by?: Id;
}

export interface PartRecord {
  /** `partKey` of the document the shape was made from. Another key: out of date, never shown. */
  key: string;
  bodies: { id: string; mesh: MeshBuffers; massProperties?: MassProperties }[];
  /** What a sketch draws; its regions need the kernel anyway. */
  sketches: SketchResult[];
  references: ReferenceResult[];
  /** Absent until the engine had time to read them. */
  connectors?: BodyConnectors[];
  /** The engine was asked for every mass: a body without one has none (an open shell, a mesh). */
  weighed?: true;
  /** Features that did not work, in history order: something of the part is missing. */
  broken?: BrokenFeature[];
}

/** The features that did not work in a result. */
export function brokenIn({ features }: Pick<RegenResult, 'features'>): BrokenFeature[] {
  return followBlockedCauses(features).flatMap(({ featureId, state, cause }): BrokenFeature[] => {
    if (state === 'error' || state === 'needsAttention') return [{ featureId, state }];
    if (state !== 'blocked') return [];
    return [{ featureId, state, ...(cause ? { by: cause.featureId } : {}) }];
  });
}

/** Nothing about the mass of the part is still to come. */
export const isWeighed = (r: PartRecord): boolean =>
  r.weighed === true || r.bodies.every((b) => b.massProperties);

/**
 * Key of the shape of a part: everything its regen reads (`partInputs`). `doc` has the
 * configuration already applied. Null when it has no such part.
 */
export function partKey(doc: WrenDoc, partId: Id): string | null {
  const inputs = partInputs(doc, partId);
  return inputs && hash64(canonicalJson({ version: VERSION, ...inputs }));
}

/** `mass`: every body that has mass properties has them by now; else none is kept (no partial sums). */
export function recordOf(key: string, result: RegenResult, mass: boolean): PartRecord {
  const broken = brokenIn(result);
  return {
    key,
    bodies: result.bodies.map(({ id, mesh, massProperties }) => ({
      id,
      mesh,
      ...(mass && massProperties ? { massProperties } : {}),
    })),
    sketches: result.sketches.map(({ featureId, curves, points, frame }) => ({
      featureId,
      curves,
      ...(points ? { points } : {}),
      regions: [],
      frame,
    })),
    references: result.references ?? [],
    ...(mass ? { weighed: true as const } : {}),
    ...(broken.length > 0 ? { broken } : {}),
  };
}

const TYPES = { f32: Float32Array, f64: Float64Array, u32: Uint32Array, u8: Uint8Array } as const;
type TypeName = keyof typeof TYPES;
type Stored = InstanceType<(typeof TYPES)[TypeName]>;
const typeOf = (a: ArrayBufferView): TypeName => {
  for (const [name, type] of Object.entries(TYPES)) if (a instanceof type) return name as TypeName;
  throw new Error('a part record holds no such array');
};
const padded = (n: number) => Math.ceil(n / 8) * 8;

/** Every typed array of a record, in the order they are written. */
function arraysOf(record: PartRecord): { json: string; arrays: Stored[] } {
  const arrays: Stored[] = [];
  const json = JSON.stringify(record, (_key, value: unknown) =>
    ArrayBuffer.isView(value) ? { $: arrays.push(value as Stored) - 1 } : value,
  );
  return { json, arrays };
}

/** Roughly what a record takes in memory and in storage. */
export function recordBytes(record: PartRecord): number {
  const { json, arrays } = arraysOf(record);
  return arrays.reduce((n, a) => n + a.byteLength, json.length);
}

export function encodeRecord(record: PartRecord): Uint8Array {
  const { json, arrays } = arraysOf(record);
  const list = arrays.map((a) => [typeOf(a), a.length]);
  const header = new TextEncoder().encode(`{"arrays":${JSON.stringify(list)},"record":${json}}`);
  const start = padded(8 + header.byteLength);
  const out = new Uint8Array(arrays.reduce((n, a) => n + padded(a.byteLength), start));
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, start - 8, true);
  out.set(header, 8);
  out.fill(0x20, 8 + header.byteLength, start); // spaces: still JSON
  let at = start;
  for (const a of arrays) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
    at += padded(a.byteLength);
  }
  return out;
}

/** The record in `bytes`, or null for anything else: a file can come from anywhere. */
export function decodeRecord(bytes: Uint8Array): PartRecord | null {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== MAGIC) return null;
    const start = 8 + view.getUint32(4, true);
    const { arrays, record } = JSON.parse(new TextDecoder().decode(bytes.subarray(8, start))) as {
      arrays: [TypeName, number][];
      record: unknown;
    };
    const data = bytes.slice(start).buffer; // a copy: zip entries are not aligned
    let at = 0;
    const read = arrays.map(([type, length]) => {
      const a = new TYPES[type](data, at, length); // throws when it is not all there
      at += padded(a.byteLength);
      return a;
    });
    const restored: unknown = restore(record, read);
    return isRecord(restored) ? restored : null;
  } catch {
    return null;
  }
}

function restore(value: unknown, arrays: readonly Stored[]): unknown {
  if (Array.isArray(value)) return value.map((v) => restore(v, arrays));
  if (typeof value !== 'object' || value === null) return value;
  const { $: index } = value as { $?: unknown };
  if (typeof index === 'number') return arrays[index];
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, restore(v, arrays)]));
}

/** Has everything the viewport reads without asking, of the right type. */
export function isRecord(v: unknown): v is PartRecord {
  const r = v as Partial<PartRecord> | null | undefined;
  return (
    typeof r?.key === 'string' &&
    [r.bodies, r.sketches, r.references].every(Array.isArray) &&
    (r.bodies ?? []).every((b) => typeof b?.id === 'string' && isMesh(b.mesh)) &&
    (r.sketches ?? []).every(
      (s) =>
        Array.isArray(s?.regions) &&
        Array.isArray(s.frame?.origin) &&
        Array.isArray(s.curves) &&
        s.curves.every((c) => c?.points instanceof Float32Array),
    ) &&
    (r.connectors === undefined ||
      (Array.isArray(r.connectors) && r.connectors.every(isConnectors))) &&
    (r.broken === undefined ||
      (Array.isArray(r.broken) && r.broken.every((b) => typeof b?.featureId === 'string')))
  );
}

function isConnectors(c: BodyConnectors | undefined): boolean {
  return (
    typeof c?.bodyId === 'string' &&
    Array.isArray(c.vertexNames) &&
    c.vertices instanceof Float64Array &&
    [c.faces, c.edges].every(
      (t) => t?.kinds instanceof Uint8Array && t.values instanceof Float64Array,
    )
  );
}

function isMesh(m: MeshBuffers | undefined): boolean {
  return (
    !!m &&
    [m.positions, m.normals, m.edgePositions].every((a) => a instanceof Float32Array) &&
    [m.indices, m.faceRanges, m.edgeRanges].every((a) => a instanceof Uint32Array) &&
    [m.faceNames, m.edgeNames, m.bbox?.min, m.bbox?.max].every(Array.isArray)
  );
}

/** Where a part's record is in a project's `.wren/` files. */
export const recordPath = (partId: Id, configurationId?: Id): string =>
  `parts/${[partId, configurationId]
    .filter((id) => id !== undefined)
    .map((id) => id.replace(/[^A-Za-z0-9_-]/g, '_'))
    .join('.')}.bin`;
