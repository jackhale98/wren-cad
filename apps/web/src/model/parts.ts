/**
 * Finding parts and features in a project of several parts (M6 6.1b). Feature ids are unique across
 * the project, so whatever starts from one needs no notion of the open part: it asks for the part
 * that holds the feature. What the user sees and edits as a whole is `Workbench.part`, the open part.
 */

import type { Assembly, Feature, Id, Instance, Part, WrenDoc } from '@wren-cad/contracts';
import { findAssembly } from '@wren-cad/document';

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
 * part as well (a part was deleted with what used it: the part is what the step is about). Where
 * components are goes along with any step that moved them (`SolvedPlacements`): on its own it says
 * nothing when something else changed too.
 */
export function assemblyChanged(before: WrenDoc, after: WrenDoc, open: Id | null): Id | null {
  const was = new Set<unknown>([...before.assemblies, ...before.parts]);
  const changed = after.assemblies.filter((a) => !was.has(a));
  if (changed.length === 0 || changed.some((a) => a.id === open)) return null;
  if (after.parts.some((p) => !was.has(p))) return null;
  const old = (a: Assembly) => before.assemblies.find((x) => x.id === a.id);
  const edited = changed.filter((a) => !onlyPlaced(old(a), a));
  if (edited[0]) return edited[0].id;
  const elsewhere =
    before.params !== after.params ||
    before.drawings !== after.drawings ||
    before.units !== after.units ||
    before.meta.name !== after.meta.name;
  return elsewhere ? null : (changed[0]?.id ?? null);
}

/** Two versions of an assembly that differ in where its components are, and in nothing else. */
function onlyPlaced(a: Assembly | undefined, b: Assembly): boolean {
  if (a?.instances.length !== b.instances.length) return false;
  const same = <T extends object>(x: T, y: T, but: keyof T) =>
    [...new Set([...Object.keys(x), ...Object.keys(y)])].every(
      (k) => k === but || x[k as keyof T] === y[k as keyof T],
    );
  return (
    same(a, b, 'instances') &&
    a.instances.every((i, k) => same(i, b.instances[k] as Instance, 'placement'))
  );
}

/** What the app shows: a drawing in front, else an assembly, else a part. */
export interface Shown {
  part: Id | null;
  assembly: Id | null;
  drawing: Id | null;
}

/**
 * What an undo or redo changed when none of it was on screen: `where` is the name of the part,
 * assembly or drawing, `null` when the step is about all of that or about a parameter, so that its
 * own label says it. `null`: something on screen changed.
 */
export function changedElsewhere(
  before: WrenDoc,
  after: WrenDoc,
  shown: Shown,
): { where: string | null } | null {
  const list = (doc: WrenDoc) => [...doc.parts, ...doc.assemblies, ...doc.drawings];
  const [was, is] = [new Set<unknown>(list(before)), new Set<unknown>(list(after))];
  const changed = [
    ...list(after).filter((x) => !was.has(x)),
    ...list(before).filter((x) => !is.has(x)),
  ];
  if (changed.length === 0) return before.params === after.params ? null : { where: null };
  const seen = new Set([...onScreen(before, shown), ...onScreen(after, shown)]);
  if (changed.some((x) => seen.has(x.id))) return null;
  // Components that only went along with a part say nothing; the part does.
  const about = changed.find(
    (x) => !('instances' in x) || !onlyPlaced(findAssembly(before, x.id), x),
  );
  const { id, name } = about ?? (changed[0] as { id: Id; name: string });
  const stays = [before, after].every((doc) => list(doc).some((x) => x.id === id));
  return { where: stays ? name : null };
}

/** The ids of everything that is visible, down to the parts inside of an assembly. */
function onScreen(doc: WrenDoc, shown: Shown): Set<Id> {
  const seen = new Set<Id>();
  const add = (id: Id | null | undefined) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    for (const { of } of findAssembly(doc, id)?.instances ?? [])
      add(of.kind === 'part' ? of.partId : of.assemblyId);
  };
  const drawing = doc.drawings.find((d) => d.id === shown.drawing);
  if (drawing) {
    add(drawing.id);
    add(drawing.subject.kind === 'part' ? drawing.subject.partId : drawing.subject.assemblyId);
  } else add(shown.assembly ?? shown.part);
  return seen;
}
