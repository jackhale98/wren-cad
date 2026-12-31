/**
 * The edges of the face a sketch lies on, as geometry to snap, constrain and dimension to (review
 * finding 35). They are not in the sketch: they are drawn faintly under it with ids of their own,
 * and the first constraint, dimension or curve that uses one brings that edge in, as linked
 * construction geometry like Convert makes. So what is measured to stays visible and follows the
 * model, and an edge nobody uses leaves no trace in the document.
 */

import type { EntityRef, Id, SketchConstraint, SketchEntity } from '@wren-cad/contracts';
import type { SketchData } from './draw';

const PREFIX = 'model:';

/** True for an edge (or end point) of the face that is not in the sketch yet. */
export const isModelEdge = (id: Id): boolean => id.startsWith(PREFIX);

/** Ids for model edges, one after the other from `from`. */
export function modelIds(from = 0): () => Id {
  let n = from;
  return () => `${PREFIX}${n++}`;
}

/** `o` with every model edge in it, however deep, replaced by `to`; `o` itself when it has none. */
function renamed<T>(o: T, to: (id: Id) => Id): T {
  if (typeof o === 'string') return (isModelEdge(o) ? to(o) : o) as T;
  if (Array.isArray(o)) {
    const next = o.map((v) => renamed(v, to));
    return (next.some((v, i) => v !== o[i]) ? next : o) as T;
  }
  if (o === null || typeof o !== 'object') return o;
  const next = Object.entries(o).map(([k, v]) => [k, renamed(v, to)] as const);
  return next.some(([k, v]) => v !== o[k as keyof T]) ? (Object.fromEntries(next) as T) : o;
}

/** What is in hand (a line chain, a selection) with the ids its model edges got in the sketch. */
export const withAdopted = <T>(held: T, ids: ReadonlyMap<Id, Id>): T =>
  renamed(held, (id) => ids.get(id) ?? id);

/** Model edges that these entities and constraints point at. */
function used(sketch: SketchData): Set<Id> {
  const out = new Set<Id>();
  const see = (id: Id): Id => {
    out.add(id);
    return id;
  };
  for (const e of sketch.entities) renamed(e, see);
  for (const c of sketch.constraints) renamed(c, see);
  return out;
}

/** The model edges the sketch does not have yet: an edge that was brought in is its own geometry. */
export function freeModelEdges(
  model: readonly SketchEntity[],
  entities: readonly SketchEntity[],
): readonly SketchEntity[] {
  if (model.length === 0) return model;
  const linked = new Set(entities.flatMap((e) => (e.source ? [e.source.ref.name] : [])));
  if (linked.size === 0) return model;
  return model.filter((e) => !linked.has(e.source?.ref.name ?? ''));
}

/**
 * Brings the model edges that `sketch` uses into it: each whole edge (a curve with its ends, all
 * linked to the same source) under ids of its own, and everything that pointed at the model edge
 * points at those. `ids` remembers which id a model edge got, for edits made before this one
 * landed. `refOf` completes the stored reference; an edge without one cannot be followed, so it
 * is refused and `null` says so.
 */
export async function adoptModelEdges(
  sketch: SketchData,
  model: readonly SketchEntity[],
  ids: Map<Id, Id>,
  newId: () => Id,
  refOf: (ref: EntityRef) => Promise<EntityRef | null>,
): Promise<SketchData | null> {
  const wanted = used(sketch);
  if (wanted.size === 0) return sketch;
  const have = new Set(sketch.entities.map((e) => e.id));
  const sources = new Map<string, EntityRef>();
  for (const id of wanted) {
    if (have.has(ids.get(id) ?? '')) continue;
    const ref = model.find((e) => e.id === id)?.source?.ref;
    if (!ref) return null;
    sources.set(ref.name, ref);
  }
  const idFor = (id: Id): Id => {
    const known = ids.get(id);
    if (known) return known;
    const next = newId();
    ids.set(id, next);
    return next;
  };
  const added: SketchEntity[] = [];
  for (const [name, short] of sources) {
    const ref = await refOf(short);
    if (!ref) return null;
    for (const e of model) {
      if (e.source?.ref.name !== name) continue;
      const own = renamed(e, idFor);
      if (!have.has(own.id)) added.push({ ...own, source: { ...e.source, ref } });
    }
  }
  return {
    entities: [...added, ...sketch.entities.map((e) => renamed(e, idFor))],
    constraints: sketch.constraints.map((c): SketchConstraint => renamed(c, idFor)),
  };
}
