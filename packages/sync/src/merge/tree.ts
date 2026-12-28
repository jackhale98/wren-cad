// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The shape of the document as the structural merge and the feature diff see it (PLAN §8A.3,
 * ADR-020 item 5): which arrays are id-keyed collections, which values are atomic leaves, and
 * how paths are written. Shared by `DocMerger` and `DocDiffer` so both walk the same tree.
 *
 * Paths are arrays of unescaped segments; array items in collections are selected by their `id`,
 * never by index (`['parts', <partId>, 'features', <featureId>, 'radius']`).
 */

import type { EntityKind, JsonPointer } from '@wren-cad/contracts';

export type Segs = readonly string[];
export type Obj = Record<string, unknown>;

/** The drawing collections that are sets kept sorted by id (ADR-090 decision 8). */
export const DRAWING_SETS = [
  'views',
  'placements',
  'centerMarks',
  'tables',
  'notes',
  'balloons',
  'markup',
] as const;
export type DrawingSet = (typeof DRAWING_SETS)[number];

/** The assembly collections that are sets kept sorted by id (ADR-108). */
export const ASSEMBLY_SETS = ['mates', 'folders', 'annotations'] as const;

/**
 * Every array in document.ts / sketch.ts whose items carry a stable `id`. `*` matches one item id.
 * Everything else that is an array (EntityRef lists, Vec3, frames, `skip`, `CopySource.features`)
 * is a leaf and merges as a whole, except a folder's member ids (`FeatureFolder.features`), which
 * merge as a set.
 */
export const COLLECTIONS: readonly Segs[] = [
  ['params'],
  ['parts'],
  ['drawings'],
  ['assemblies'],
  ['parts', '*', 'features'],
  // Feature tree folders (M3.6). The merge handles them at the part level (`merge.ts` folders()):
  // their order carries no meaning and their member lists merge as sets.
  ['parts', '*', 'folders'],
  // Part configurations (M3.7, ADR-074): id-keyed records of override cells (`configurations.ts`).
  ['parts', '*', 'configurations'],
  ['parts', '*', 'features', '*', 'entities'],
  ['parts', '*', 'features', '*', 'constraints'],
  // M4 (ADR-090): part annotations and the drawing's flat collections. Only `sheets` is ordered.
  ['parts', '*', 'annotations'],
  ['drawings', '*', 'sheets'],
  ...DRAWING_SETS.map((k) => ['drawings', '*', k]),
  // M6 (ADR-108).
  ['assemblies', '*', 'instances'],
  ['assemblies', '*', 'configurations'],
  ['assemblies', '*', 'explodedViews'],
  ['assemblies', '*', 'explodedViews', '*', 'steps'],
  ...ASSEMBLY_SETS.map((k) => ['assemblies', '*', k]),
];

/**
 * Collections whose order carries no meaning: the merge writes them sorted by id and never
 * reports an `order` conflict for them (M4 proposal §5).
 */
export const UNORDERED_COLLECTIONS: readonly Segs[] = [
  ['parts', '*', 'annotations'],
  ...DRAWING_SETS.map((k) => ['drawings', '*', k]),
  ...ASSEMBLY_SETS.map((k) => ['assemblies', '*', k]),
];

const matches = (pat: Segs, segs: Segs): boolean =>
  pat.length === segs.length && pat.every((p, i) => p === '*' || p === segs[i]);

export function isCollectionPath(segs: Segs): boolean {
  return COLLECTIONS.some((pat) => matches(pat, segs));
}

export function isUnorderedCollectionPath(segs: Segs): boolean {
  return UNORDERED_COLLECTIONS.some((pat) => matches(pat, segs));
}

/** A copy of `list` sorted by `id` (code-unit order, as the document package sorts). */
export function sortById<T>(list: readonly T[]): T[] {
  return list.slice().sort((a, b) => {
    const x = (a as Identified).id;
    const y = (b as Identified).id;
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

export const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep JSON equality where a property holding `undefined` is the same as a missing one. */
export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!equal(a[i], b[i])) return false;
    return true;
  }
  const ao = a as Obj;
  const bo = b as Obj;
  const ak = Object.keys(ao).filter((k) => ao[k] !== undefined);
  const bk = Object.keys(bo).filter((k) => bo[k] !== undefined);
  if (ak.length !== bk.length) return false;
  for (const k of ak) if (!equal(ao[k], bo[k])) return false;
  return true;
}

const ENTITY_KINDS: readonly EntityKind[] = ['face', 'edge', 'vertex', 'region', 'body'];
const REF_KEYS = new Set(['name', 'kind', 'fingerprint', 'path']);

/** A persistent topological reference: always merged whole (its name and fingerprint belong together). */
export function isEntityRef(v: unknown): boolean {
  return (
    isObj(v) &&
    typeof v.name === 'string' &&
    ENTITY_KINDS.includes(v.kind as EntityKind) &&
    Object.keys(v).every((k) => REF_KEYS.has(k))
  );
}

/** A placement (`Frame`): one side's origin with the other's directions is neither placement. */
const isFrame = (v: unknown): boolean =>
  isObj(v) &&
  Object.keys(v).length === 3 &&
  Array.isArray(v.origin) &&
  Array.isArray(v.z) &&
  Array.isArray(v.x);

/** A side of a mate: its point belongs to its reference. */
const isConnectorPath = (segs: Segs): boolean =>
  matches(['assemblies', '*', 'mates', '*', 'a'], segs) ||
  matches(['assemblies', '*', 'mates', '*', 'b'], segs);

/**
 * A record of an assembly whose absence means "empty", as a part's configuration records: values
 * two sides add to it merge one by one, and one left empty is dropped.
 */
export function isAssemblyRecordPath(segs: Segs): boolean {
  if (segs[0] !== 'assemblies') return false;
  if (segs.length === 3) return segs[2] === 'properties';
  if (segs[2] === 'mates') return segs.length === 5 && segs[4] === 'offset';
  if (segs[2] !== 'configurations') return false;
  const items = segs[4] === 'instances' || segs[4] === 'mates';
  if (segs.length === 5) return items || segs[4] === 'properties';
  return (segs.length === 6 && items) || (segs.length === 7 && segs[6] === 'offset');
}

/** Keys that select a variant of a discriminated union; a variant change replaces the object whole. */
const DISCRIMINANTS = ['type', 'kind', 'shape'] as const;

function discriminantsOf(segs: Segs): readonly string[] {
  // A material switched to another library entry is a different material, not a field edit.
  if (segs.length === 3 && segs[0] === 'parts' && segs[2] === 'material') {
    return [...DISCRIMINANTS, 'libraryId'];
  }
  // Every type of mate has the same fields, so changing it is one field's edit.
  if (matches(['assemblies', '*', 'mates', '*'], segs)) return [];
  return DISCRIMINANTS;
}

/**
 * Whether three versions of an object at `segs` must merge as one leaf: entity references,
 * placements, a mate's connectors, and objects whose union variant differs between any two
 * versions (merging the fields of two variants could produce an object that is neither, which the
 * schema rejects).
 */
export function isAtomicObject(segs: Segs, ...versions: unknown[]): boolean {
  const present = versions.filter((v) => v !== undefined);
  if (present.some(isEntityRef) || present.some(isFrame) || isConnectorPath(segs)) return true;
  for (const k of discriminantsOf(segs)) {
    const first = (present[0] as Obj | undefined)?.[k];
    if (present.some((v) => (v as Obj)[k] !== first)) return true;
  }
  return false;
}

export function escapeSeg(s: string): string {
  return s.replace(/~/g, '~0').replace(/\//g, '~1');
}

export function unescapeSeg(s: string): string {
  return s.replace(/~1/g, '/').replace(/~0/g, '~');
}

export function toPointer(segs: Segs): JsonPointer {
  return segs.length === 0 ? '' : `/${segs.map(escapeSeg).join('/')}`;
}

export function fromPointer(p: JsonPointer): string[] {
  if (p === '') return [];
  if (!p.startsWith('/')) throw new Error(`Invalid JSON pointer ‘${p}’`);
  return p.slice(1).split('/').map(unescapeSeg);
}

/** The value at a JSON pointer inside a feature or annotation, or `undefined`. */
export function atPointer(root: unknown, pointer: string): unknown {
  let segs: string[];
  try {
    segs = fromPointer(pointer);
  } catch {
    return undefined;
  }
  let node = root;
  for (const s of segs) {
    if (isObj(node)) node = node[s];
    else if (Array.isArray(node) && /^\d+$/.test(s)) node = node[Number(s)];
    else return undefined;
  }
  return node;
}

export interface Identified {
  id: string;
}

export function idsOf(list: unknown): string[] {
  return Array.isArray(list) ? list.map((x) => (x as Identified).id) : [];
}

export function byId(list: unknown): Map<string, unknown> {
  const m = new Map<string, unknown>();
  if (Array.isArray(list)) for (const x of list) m.set((x as Identified).id, x);
  return m;
}

/**
 * The value at an id path (`['parts', id, 'features', id, 'radius']`), or `undefined`.
 * Collection segments look items up by id.
 */
export function getAtSegs(root: unknown, segs: Segs): unknown {
  let node: unknown = root;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i] as string;
    if (Array.isArray(node)) {
      if (!isCollectionPath(segs.slice(0, i))) return undefined;
      node = node.find((x) => (x as Identified).id === seg);
    } else if (isObj(node)) {
      node = node[seg];
    } else return undefined;
    if (node === undefined) return undefined;
  }
  return node;
}

/** The id of the first rolled-back feature of a part, or `null` when it is fully rolled forward. */
export function barIdOf(part: unknown): string | null {
  if (!isObj(part) || !Array.isArray(part.features)) return null;
  const i = typeof part.rollbackIndex === 'number' ? part.rollbackIndex : part.features.length;
  return (part.features[i] as Identified | undefined)?.id ?? null;
}

/**
 * Index of the rollback bar in `features` for a bar that sat before `barId`. If that feature is
 * gone, the bar sits before the first later survivor in `order` (the version the bar came from).
 */
export function barIndex(
  features: readonly Identified[],
  barId: string | null,
  orders: readonly (readonly string[])[],
): number {
  if (barId === null) return features.length;
  const at = new Map(features.map((f, i) => [f.id, i]));
  const direct = at.get(barId);
  if (direct !== undefined) return direct;
  for (const order of orders) {
    const k = order.indexOf(barId);
    if (k < 0) continue;
    for (let j = k + 1; j < order.length; j++) {
      const i = at.get(order[j] as string);
      if (i !== undefined) return i;
    }
    return features.length;
  }
  return features.length;
}
