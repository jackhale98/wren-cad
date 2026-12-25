// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A copy of a part under new ids (M6 6.1b). Ids are unique across the project and reference names
 * carry the id of the feature that made the entity (`F<id>:end`), so every id the part owns is
 * replaced in the values, the keys (overrides are keyed by feature) and inside the names. The copy
 * then refers only to itself, and its references resolve exactly as the original's do.
 */

import type { Id, Part, WrenDoc } from '@wren-cad/contracts';

/** Text a person wrote is never searched for ids. A `name` beside a `kind` is a reference's. */
const isText = (key: string, holder: object): boolean =>
  key === 'name' ? !('kind' in holder) : key === 'description' || key === 'text';

/** The ids this part adds to the project's id space (`usedIds`). */
function ownedIds(part: Part): Id[] {
  return [
    part.id,
    ...part.features.map((f) => f.id),
    ...(part.folders ?? []).map((f) => f.id),
    ...(part.configurations ?? []).map((c) => c.id),
    ...(part.annotations ?? []).map((a) => a.id),
  ];
}

/**
 * `part` with new ids and `name`. Parameters are the project's, so the copy uses the same ones; an
 * import keeps pointing at the same source file (`source`, whose path has the first feature's id).
 */
export function duplicatePart(part: Part, name: string, newId: () => Id): Part {
  // The parts of an edge or vertex name are sorted by their text (contracts naming.ts), so the new
  // ids sort as the old ones do: otherwise the copy's names would differ from the engine's.
  const order = (a: string, b: string) => (`${a}:` < `${b}:` ? -1 : 1);
  const old = ownedIds(part).sort(order);
  const made = old.map(newId).sort(order);
  const map = new Map(old.map((id, i) => [id, made[i] as Id]));
  // In a reference name an id follows its one-letter prefix (`F<id>`, `S<id>`; contracts naming.ts).
  const text = (s: string) =>
    map.get(s) ??
    s.replace(/[0-9A-Za-z]+/g, (word) => {
      const after = map.get(word.slice(1));
      return map.get(word) ?? (after ? `${word[0]}${after}` : word);
    });
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v === null || typeof v !== 'object') return v;
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => {
        const file = k === 'source' && x !== null && typeof x === 'object' && 'sha256' in x;
        const asIs = file || (typeof x === 'string' && isText(k, v));
        return [text(k), asIs ? structuredClone(x) : walk(x)];
      }),
    );
  };
  return { ...(walk(part) as Part), name };
}

/** “Part 2”: the first free number, so a new part is never named like an existing one. */
export function nextPartName(doc: WrenDoc): string {
  const names = new Set(doc.parts.map((p) => p.name));
  for (let n = doc.parts.length + 1; ; n++) if (!names.has(`Part ${n}`)) return `Part ${n}`;
}

/** “Plate copy”, “Plate copy 2”… */
export function copyPartName(doc: WrenDoc, name: string): string {
  const names = new Set(doc.parts.map((p) => p.name));
  const base = `${name.replace(/ copy( \d+)?$/, '')} copy`;
  if (!names.has(base)) return base;
  for (let n = 2; ; n++) if (!names.has(`${base} ${n}`)) return `${base} ${n}`;
}
