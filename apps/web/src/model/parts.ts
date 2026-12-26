/**
 * Finding parts and features in a project of several parts (M6 6.1b). Feature ids are unique across
 * the project, so whatever starts from one needs no notion of the open part: it asks for the part
 * that holds the feature. What the user sees and edits as a whole is `Workbench.part`, the open part.
 */

import type { Feature, Id, Part, WrenDoc } from '@wren-cad/contracts';

/** The part with this id, else the first (`null`: nothing chosen yet). `null` only without parts. */
export function openPartOf(doc: WrenDoc, id: Id | null): Part | null {
  return doc.parts.find((p) => p.id === id) ?? doc.parts[0] ?? null;
}

/** The part whose history has this feature. */
export function partWithFeature(doc: WrenDoc, featureId: Id): Part | undefined {
  return doc.parts.find((p) => p.features.some((f) => f.id === featureId));
}

/** A feature of any part. */
export function featureIn(doc: WrenDoc, featureId: Id | null | undefined): Feature | undefined {
  if (!featureId) return undefined;
  for (const p of doc.parts) {
    const f = p.features.find((x) => x.id === featureId);
    if (f) return f;
  }
  return undefined;
}

/** The last feature a persistent name mentions (an extrude's edge also names its sketch). */
export function featureNamed(doc: WrenDoc, name: string): Feature | undefined {
  return doc.parts.flatMap((p) => p.features).findLast((f) => name.includes(f.id));
}

/**
 * The part an undo or redo changed, when that is not the open one: the app shows it, or the step
 * would do nothing visible. Untouched parts are the same objects before and after.
 */
export function partChanged(before: WrenDoc, after: WrenDoc, open: Id | undefined): Id | null {
  const was = new Set(before.parts);
  const changed = after.parts.filter((p) => !was.has(p));
  if (changed.length === 0 || changed.some((p) => p.id === open)) return null;
  return changed[0]?.id ?? null;
}

/**
 * The assembly an undo or redo changed, unless it is the open one (`open`) or the step changed a
 * part as well (a part was deleted with what used it: the part is what the step is about).
 */
export function assemblyChanged(before: WrenDoc, after: WrenDoc, open: Id | null): Id | null {
  const was = new Set<unknown>([...before.assemblies, ...before.parts]);
  const changed = after.assemblies.filter((a) => !was.has(a));
  if (changed.length === 0 || changed.some((a) => a.id === open)) return null;
  if (after.parts.some((p) => !was.has(p))) return null;
  return changed[0]?.id ?? null;
}
