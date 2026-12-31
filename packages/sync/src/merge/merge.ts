// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Three-way structural merge of Wren documents, keyed by stable id (PLAN §8A.3, ADR-020 item
 * 5). This replaces Mycelium's line-based text merge: Wren merges the parsed document.
 *
 * Rules:
 *  - Arrays of identified items (`tree.ts` COLLECTIONS) merge as id-keyed maps plus an order.
 *    Every other array is a leaf.
 *  - A value only one side changed takes that side. Both sides changing the same leaf
 *    differently is `bothModified`; a change against a delete is `modifiedDeleted`; the same id
 *    added differently is `bothAdded`. The merged document holds "ours" at every conflict.
 *  - Order: the relative order of items present in all three versions is taken from the side
 *    that reordered them; two different reorders are an `order` conflict. Items only some
 *    versions have are woven in after the nearest preceding common item of the version that has
 *    them; two runs inserted at the same place are ordered by their first id (ULIDs: oldest
 *    first), so the result doesn't depend on which side is "ours".
 *  - Objects whose union variant (`type`, `kind`, `shape`, a material's `libraryId`) differs
 *    between versions, and entity references, merge whole, so the result stays schema-valid.
 *  - `meta.modified` takes the later time and `meta.created` the earlier; `meta.app` follows the
 *    later edit. They never conflict.
 *  - `Part.rollbackIndex` merges as "the bar sits before feature X" (an id), not as a number, so
 *    features added on both sides stay rolled forward.
 *  - Two parameters can't share a name: a name only "theirs" introduced that clashes with one in
 *    the merge is a conflict on theirs' parameter.
 *  - Feature tree folders (`Part.folders`, M3.6, ADR-066) merge by id after the features, so they
 *    see the merged feature order: a name merges as a field (`bothModified` when both renamed);
 *    the member ids merge as a set (`mergeMembers`) and never conflict; the folders' array order
 *    carries no meaning and never conflicts. A folder deleted on one side and renamed or given
 *    new members on the other is `modifiedDeleted`; one the other side only lost members from
 *    (features moved out or deleted) goes quietly, since that is part of what deleting it did. The
 *    merged folders are then normalised (`NormalizeFolders`, injected) and every membership change
 *    that made is reported in plain language in `notes` (`mergeNotes`).
 *  - A sketch's absent `visibility` is the same as `'auto'`, so setting `'auto'` on one side
 *    doesn't conflict with the other side's `'shown'`.
 *  - Part configurations (`Part.configurations`, M3.7, ADR-074) merge by id like any collection;
 *    each override is a cell (`configurations.ts`). Edits to different cells merge cleanly (also
 *    in one configuration, and a rename merges with a cell edit); the same cell set differently
 *    is `bothModified`, a cell set on one side and reset on the other is `modifiedDeleted`, and a
 *    configuration deleted against edited is `modifiedDeleted`. `activeConfigurationId` and
 *    `Part.properties` merge as plain fields. Afterwards `reconcileConfigurations` drops the
 *    overrides of features and parameters the merge deleted, falls back to Default from an active
 *    configuration that no longer exists, and flags configurations that now share a name, each
 *    with a note.
 *  - M4 (ADR-090, proposal §5): part annotations and the drawing collections other than `sheets`
 *    are sets: merged by id, written sorted by id, never an `order` conflict. The dependent-edit
 *    rule (`drawing-merge.ts`): deleting an annotation, view or sheet against new or changed
 *    dependents on the other side is one `modifiedDeleted` conflict on the owner, listing them
 *    (`dependents`), and the dependents follow its resolution; unchanged dependents go with it,
 *    with a note. Markup is an append-mostly set. Afterwards `normalizeDrawings` restores the
 *    drawing invariants, overrides of removed annotations are dropped, and the report notes what
 *    went, duplicate placements, datum letters and promotions.
 *  - M6 (ADR-108): an assembly's instances, mates, folders, configurations and exploded views merge
 *    by id; a placement and a side of a mate merge whole. What one side needs and the other deleted
 *    (an instance's part, a mate's instance) stays, needs attention, and is in the notes.
 */

import type {
  DiffSubject,
  DocMerger,
  FeatureFolder,
  Id,
  MergeConflict,
  MergeConflictKind,
  MergeResolution,
  MergeResult,
  Param,
  Part,
  WrenDoc,
} from '@wren-cad/contracts';
import { normalizeAssemblies, normalizeFolders, validateDoc } from '@wren-cad/document';
import { normalizeDrawings, registerDrawingSupport } from '@wren-cad/document/drawing';
import {
  type AssemblyMergeNote,
  assemblyValueText,
  finishAssemblies,
  settlePlacements,
} from './assembly-merge';
import {
  type ConfigurationNote,
  configurationValueText,
  isActiveConfigurationPath,
  isConfigCellPath,
  isConfigRecordPath,
  isConfigurationValuePath,
  reconcileConfigurations,
  reconcileResolved,
} from './configurations';
import {
  type ConflictDependent,
  conflictDependents,
  type DependentConflict,
  type DrawingMergeNote,
  dependentPlan,
  drawingMergeNotes,
  isMarkupItemPath,
  keepLastSheets,
  keptText,
  markupDeletedAgainstResolved,
  type NormalizeNote,
} from './drawing-merge';
import {
  type FolderChange,
  isFolderMembersPath,
  isVisibilityPath,
  mergeMembers,
  type NormalizeFolders,
  visibilityOf,
} from './folders';
import { folderChangeSummary, subjectAt } from './labels';
import {
  barIdOf,
  barIndex,
  byId,
  equal,
  fromPointer,
  type Identified,
  idsOf,
  isAssemblyRecordPath,
  isAtomicObject,
  isCollectionPath,
  isObj,
  isUnorderedCollectionPath,
  type Obj,
  type Segs,
  sortById,
  toPointer,
} from './tree';

type Choice = { take: 'ours' | 'theirs' | 'base' } | { value: unknown };

/** A folder kept whole: "Fillet 3 left folder Mounting to keep the folder in one piece". */
export interface FolderMergeNote {
  kind: 'folderMembership';
  partId: Id;
  /** The folder (`kind: 'part'` with the part's id until contracts gain a folder subject). */
  subject: DiffSubject;
  change: FolderChange;
  summary: string;
}

/**
 * Something the merge did on its own that the user should hear about (the merge report): a
 * folder kept whole (M3.6), or a configuration rule (M3.7): "Overrides of Fillet 3 in Long were
 * removed with the feature".
 */
export type MergeNote = FolderMergeNote | ConfigurationNote | DrawingMergeNote | AssemblyMergeNote;

/**
 * A conflict from `StructuralMerger`. `text` (configuration values, M3.7) holds each side's value
 * as words read in the version that has it ("45 mm", "default (40 mm)", "Long"), since an id or
 * an absent override says nothing on its own. Plain data: it survives a structured clone.
 */
export interface StructuralMergeConflict extends MergeConflict {
  text?: { base?: string; ours?: string; theirs?: string };
  /**
   * M4, the dependent-edit rule: an annotation, view or sheet one side deleted while the other
   * changed it or what hangs on it. These items follow the conflict's resolution: kept, they are
   * restored as `value` (the keeping side's version); deleted, they go.
   */
  dependents?: ConflictDependent[];
}

/** A `MergeResult` from `StructuralMerger`: `notes` is present when there is something to say. */
export interface StructuralMergeResult extends MergeResult {
  conflicts: StructuralMergeConflict[];
  notes?: MergeNote[];
}

/** The merge report's notes of any `MergeResult` (none for results from other mergers). */
export function mergeNotes(result: MergeResult): MergeNote[] {
  const notes = (result as StructuralMergeResult).notes;
  return Array.isArray(notes) ? notes : [];
}

/** Restores the drawing invariants (`normalizeDrawings`, ADR-090) and says what it repaired. */
export type NormalizeDrawings = (doc: WrenDoc) => {
  doc: WrenDoc;
  notes: readonly NormalizeNote[];
};

export interface StructuralMergerOptions {
  /**
   * Restores the folder invariant after a merge. Default: `normalizeFolders` from
   * `@wren-cad/document` (ADR-066).
   */
  normalizeFolders?: NormalizeFolders;
  /** Default: `normalizeDrawings` from `@wren-cad/document/drawing`. */
  normalizeDrawings?: NormalizeDrawings;
}

interface Sides {
  base: WrenDoc;
  ours: WrenDoc;
  theirs: WrenDoc;
}

/** The inputs of each result, so `resolve` can re-run the merge with the user's choices. */
const CONTEXT = new WeakMap<MergeResult, Sides>();

export class MergeResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MergeResolutionError';
  }
}

export function conflictId(kind: MergeConflictKind, segs: Segs): string {
  return `${kind}:${toPointer(segs)}`;
}

const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));
const sameOrder = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

class MergeRun {
  conflicts: StructuralMergeConflict[] = [];
  readonly notes: MergeNote[] = [];
  autoMerged = 0;
  /** Values decided before the walk (dependent-edit rule), by pointer; `undefined` = absent. */
  private readonly forced = new Map<string, unknown>();
  /** Pointers above a forced value: the walk descends into them even where sides agree. */
  private readonly above = new Set<string>();

  constructor(
    private readonly sides: Sides,
    private readonly choices: ReadonlyMap<string, Choice>,
    private readonly normalize: NormalizeFolders,
    private readonly normalizeDrawings: NormalizeDrawings,
  ) {}

  run(): WrenDoc {
    const { base, ours, theirs } = this.sides;
    this.dependents();
    // A copy: the walk returns the inputs' own objects where nothing changed.
    let doc = clone(this.node([], base, ours, theirs)) as WrenDoc;
    this.paramNames(doc);
    sortAnnotations(doc);
    this.notes.push(...reconcileConfigurations(doc, this.sides));
    const sheetNotes = keepLastSheets(doc, this.sides);
    const normalized = this.normalizeDrawings(doc);
    doc = normalized.doc;
    this.notes.push(...sheetNotes, ...drawingMergeNotes(doc, this.sides, normalized.notes));
    const finished = finishAssemblies(doc, this.sides);
    this.notes.push(...finished.notes);
    this.conflicts = settlePlacements(finished.doc, this.sides, this.conflicts);
    return finished.doc;
  }

  /**
   * The dependent-edit rule (`drawing-merge.ts`): one conflict per owner deleted against changes,
   * decided now so the owner's dependents can follow it wherever the walk meets them.
   */
  private dependents(): void {
    const { base, ours, theirs } = this.sides;
    const plan = dependentPlan(this.sides);
    const owners = plan.conflicts;
    for (const segs of plan.quiet) this.force(segs, undefined);
    const decided = new Map<string, boolean[]>();
    for (const owner of owners) {
      const b = getAt(base, owner.segs);
      const o = getAt(ours, owner.segs);
      const t = getAt(theirs, owner.segs);
      const keeper = owner.deletedBy === 'ours' ? theirs : ours;
      const choice = this.choose(
        'modifiedDeleted',
        owner.segs,
        { base: b, ours: o, theirs: t },
        owner,
        [keeper, base],
      );
      const value = this.pick(choice, b, o, t);
      this.force(owner.segs, value);
      for (const item of owner.closure) {
        const key = toPointer(item.segs);
        decided.set(key, [...(decided.get(key) ?? []), value !== undefined]);
      }
    }
    // A dependent of several owners stays only when all of them stay.
    for (const owner of owners) {
      for (const item of owner.closure) {
        const keep = (decided.get(toPointer(item.segs)) ?? []).every(Boolean);
        this.force(item.segs, keep ? item.value : undefined);
      }
    }
  }

  private force(segs: Segs, value: unknown): void {
    this.forced.set(toPointer(segs), value);
    for (let i = 0; i < segs.length; i++) this.above.add(toPointer(segs.slice(0, i)));
  }

  /** Records a conflict and returns the user's choice for it, if `resolve` is re-running. */
  private choose(
    kind: MergeConflictKind,
    segs: Segs,
    values: { base?: unknown; ours?: unknown; theirs?: unknown },
    owner?: DependentConflict,
    names?: WrenDoc[],
  ): Choice | undefined {
    const id = conflictId(kind, segs);
    const { base, ours, theirs } = this.sides;
    const docs = [ours, theirs, base];
    const c: StructuralMergeConflict = {
      id,
      kind,
      path: toPointer(segs),
      subject: subjectAt(segs, docs),
    };
    if (values.base !== undefined) c.base = clone(values.base);
    if (values.ours !== undefined) c.ours = clone(values.ours);
    if (values.theirs !== undefined) c.theirs = clone(values.theirs);
    if (isConfigurationValuePath(segs)) {
      const text: NonNullable<StructuralMergeConflict['text']> = {};
      for (const side of ['base', 'ours', 'theirs'] as const) {
        if (side === 'base' && values.base === undefined && kind === 'bothAdded') continue;
        const t = configurationValueText(segs, values[side], docs);
        if (t !== undefined) text[side] = t;
      }
      if (Object.keys(text).length > 0) c.text = text;
    }
    if (segs[0] === 'assemblies') {
      const text: NonNullable<StructuralMergeConflict['text']> = {};
      for (const side of ['base', 'ours', 'theirs'] as const) {
        const t = assemblyValueText(segs, values[side], docs);
        if (t !== undefined) text[side] = t;
      }
      if (Object.keys(text).length > 0) c.text = text;
    }
    if (owner !== undefined) {
      const kept = owner.deletedBy === 'ours' ? 'theirs' : 'ours';
      c.text = { [kept]: keptText(owner), [owner.deletedBy]: 'deleted' };
      if (owner.closure.length > 0) c.dependents = conflictDependents(owner, names ?? docs);
    }
    this.conflicts.push(c);
    return this.choices.get(id);
  }

  private pick(choice: Choice | undefined, b: unknown, o: unknown, t: unknown): unknown {
    if (choice === undefined) return o;
    if ('value' in choice) return clone(choice.value);
    return choice.take === 'theirs' ? t : choice.take === 'base' ? b : o;
  }

  private node(segs: Segs, b: unknown, o: unknown, t: unknown): unknown {
    if (this.forced.size > 0) {
      const key = toPointer(segs);
      if (this.forced.has(key)) return this.forced.get(key);
      if (this.above.has(key)) {
        const forcedList = (v: unknown) => v === undefined || Array.isArray(v);
        if (isCollectionPath(segs) && forcedList(b) && forcedList(o) && forcedList(t)) {
          return this.collection(
            segs,
            (b ?? []) as unknown[],
            (o ?? []) as unknown[],
            (t ?? []) as unknown[],
          );
        }
        const objOrNone = (v: unknown) => v === undefined || isObj(v);
        if (objOrNone(b) && objOrNone(o) && objOrNone(t) && (o !== undefined || t !== undefined)) {
          return this.object(segs, (b ?? {}) as Obj, (o ?? {}) as Obj, (t ?? {}) as Obj);
        }
      }
    }
    if (isMarkupItemPath(segs)) {
      const closed = markupDeletedAgainstResolved(b, o, t);
      if (closed !== null) {
        if (closed.theirs) this.autoMerged++;
        return closed.value;
      }
    }
    if (isVisibilityPath(segs)) return this.visibility(segs, b, o, t);
    const objOrNone = (v: unknown) => v === undefined || isObj(v);
    const record = isConfigRecordPath(segs) || isAssemblyRecordPath(segs);
    if (record && objOrNone(b) && objOrNone(o) && objOrNone(t)) {
      return this.record(segs, b as Obj | undefined, o as Obj | undefined, t as Obj | undefined);
    }
    if (equal(o, t)) return o;
    if (equal(b, o)) {
      this.autoMerged++;
      return t;
    }
    if (equal(b, t)) return o;
    // Both sides changed this value, differently.
    const ids = (v: unknown) =>
      v === undefined || (Array.isArray(v) && v.every((x) => typeof x === 'string'));
    if (isFolderMembersPath(segs) && ids(b) && ids(o) && ids(t)) {
      return mergeMembers(b as Id[] | undefined, o as Id[] | undefined, t as Id[] | undefined);
    }
    if (segs.length === 3 && segs[0] === 'drawings' && segs[2] === 'uncut')
      return mergePaths(b as Id[][] | undefined, o as Id[][] | undefined, t as Id[][] | undefined);
    if (segs.length === 2 && segs[0] === 'meta') {
      const special = this.meta(segs[1] as string, o, t);
      if (special !== undefined) return special;
    }
    const listy = (v: unknown) => v === undefined || Array.isArray(v);
    if (isCollectionPath(segs) && listy(b) && listy(o) && listy(t)) {
      const list = this.collection(
        segs,
        (b ?? []) as unknown[],
        (o ?? []) as unknown[],
        (t ?? []) as unknown[],
      );
      if (list.length > 0) return list;
      const [pb, po, pt] = [b !== undefined, o !== undefined, t !== undefined];
      const present = po === pt ? po : pb === po ? pt : po;
      return present ? [] : undefined;
    }
    const cell = isConfigCellPath(segs);
    if (isObj(b) && isObj(o) && isObj(t) && !cell && !isAtomicObject(segs, b, o, t)) {
      return this.object(segs, b, o, t);
    }
    let kind: MergeConflictKind =
      b === undefined
        ? 'bothAdded'
        : o === undefined || t === undefined
          ? 'modifiedDeleted'
          : 'bothModified';
    // An absent override inherits Default: two sides setting a cell both modified it. Absent
    // active configuration = Default, a choice like any other.
    if ((cell && kind === 'bothAdded') || isActiveConfigurationPath(segs)) kind = 'bothModified';
    return this.pick(this.choose(kind, segs, { base: b, ours: o, theirs: t }), b, o, t);
  }

  /**
   * A sketch's visibility, where absent = `'auto'`: compared by meaning, each side's own value
   * kept. A conflict shows the meanings (`'auto'`, not "not there").
   */
  private visibility(segs: Segs, b: unknown, o: unknown, t: unknown): unknown {
    const [vb, vo, vt] = [visibilityOf(b), visibilityOf(o), visibilityOf(t)];
    if (equal(vo, vt)) return o;
    if (equal(vb, vo)) {
      this.autoMerged++;
      return t;
    }
    if (equal(vb, vt)) return o;
    const choice = this.choose('bothModified', segs, { base: vb, ours: vo, theirs: vt });
    return this.pick(choice, b, o, t);
  }

  /**
   * A configuration record where absent = empty (`isConfigRecordPath`): compared by meaning and
   * merged key by key, so cells added on two sides combine. An emptied record is dropped.
   */
  private record(segs: Segs, b?: Obj, o?: Obj, t?: Obj): unknown {
    const [rb, ro, rt] = [b ?? {}, o ?? {}, t ?? {}];
    if (equal(ro, rt)) return o;
    if (equal(rb, ro)) {
      this.autoMerged++;
      return t;
    }
    if (equal(rb, rt)) return o;
    const out = this.object(segs, rb, ro, rt);
    return Object.keys(out).length === 0 ? undefined : out;
  }

  /** Bookkeeping fields that never conflict. */
  private meta(key: string, o: unknown, t: unknown): unknown {
    if (typeof o !== 'string' || typeof t !== 'string') return undefined;
    if (key === 'modified' || key === 'created') {
      const later = t > o;
      const takeTheirs = key === 'modified' ? later : !later;
      if (takeTheirs) this.autoMerged++;
      return takeTheirs ? t : o;
    }
    if (key === 'app') {
      const om = this.sides.ours.meta.modified;
      const tm = this.sides.theirs.meta.modified;
      const takeTheirs = tm > om || (tm === om && t > o);
      return takeTheirs ? t : o;
    }
    return undefined;
  }

  private object(segs: Segs, b: Obj, o: Obj, t: Obj): Obj {
    const isPart = segs.length === 2 && segs[0] === 'parts';
    const keys = new Set([...Object.keys(b), ...Object.keys(o), ...Object.keys(t)]);
    const out: Obj = {};
    for (const k of [...keys].sort()) {
      if (isPart && (k === 'rollbackIndex' || k === 'folders')) continue;
      const v = this.node([...segs, k], b[k], o[k], t[k]);
      if (v !== undefined) out[k] = v;
    }
    if (isPart) {
      const features = (out.features ?? []) as Identified[];
      const folders = this.folders(segs, b, o, t, out as unknown as Part);
      if (folders !== undefined) out.folders = folders;
      out.rollbackIndex = this.rollback(segs, b, o, t, features);
    }
    return out;
  }

  /**
   * A part's folders, merged by id against the merged `part.features`, then normalised. Only
   * reached when both sides changed the part, so each side's own folders are already valid.
   */
  private folders(segs: Segs, b: Obj, o: Obj, t: Obj, part: Part): FeatureFolder[] | undefined {
    const fsegs = [...segs, 'folders'];
    const [bl, ol, tl] = [b.folders, o.folders, t.folders] as (FeatureFolder[] | undefined)[];
    let raw: FeatureFolder[] | undefined;
    let both = false;
    if (equal(ol, tl)) raw = ol;
    else if (equal(bl, ol)) {
      this.autoMerged++;
      raw = tl;
    } else if (equal(bl, tl)) raw = ol;
    else {
      both = true;
      raw = this.folderList(fsegs, bl ?? [], ol ?? [], tl ?? [], part);
    }
    if (raw === undefined) return undefined;
    const normalized = this.normalize({ ...part, folders: raw });
    const folders = normalized.part.folders?.slice() ?? [];
    this.report(part, raw, folders, normalized.changes);
    if (folders.length === 0) return raw.length === 0 ? raw : undefined;
    if (!both) return folders;
    // Both sides changed the list: order by place in the tree, so the result is symmetric.
    const at = new Map(part.features.map((f, i) => [f.id, i]));
    const first = (f: FeatureFolder) => at.get(f.features[0] as Id) ?? 0;
    return folders.sort((x, y) => first(x) - first(y));
  }

  private folderList(
    segs: Segs,
    bl: FeatureFolder[],
    ol: FeatureFolder[],
    tl: FeatureFolder[],
    part: Part,
  ): FeatureFolder[] {
    const [bm, om, tm] = [byId(bl), byId(ol), byId(tl)];
    const live = new Set(part.features.map((f) => f.id));
    const out: FeatureFolder[] = [];
    for (const fid of new Set([...idsOf(ol), ...idsOf(tl), ...idsOf(bl)])) {
      const v = this.folder(
        [...segs, fid],
        bm.get(fid) as FeatureFolder | undefined,
        om.get(fid) as FeatureFolder | undefined,
        tm.get(fid) as FeatureFolder | undefined,
        live,
      );
      if (v !== undefined) out.push(v as FeatureFolder);
    }
    return out;
  }

  private folder(
    segs: Segs,
    b: FeatureFolder | undefined,
    o: FeatureFolder | undefined,
    t: FeatureFolder | undefined,
    live: ReadonlySet<string>,
  ): unknown {
    if (b !== undefined && (o === undefined) !== (t === undefined)) {
      const kept = (o ?? t) as FeatureFolder;
      if (!equal(kept, b)) {
        // Deleted against changed. Losing members (moved out, deleted) is part of what deleting
        // the folder did; so is a folder whose features are all gone. Anything else conflicts.
        const before = new Set(b.features);
        const shrunk = kept.name === b.name && kept.features.every((x) => before.has(x));
        const empty = !kept.features.some((x) => live.has(x));
        if (shrunk || empty) {
          if (t === undefined) this.autoMerged++;
          return undefined;
        }
      }
    }
    return this.node(segs, b, o, t);
  }

  /** Merge notes for the membership changes normalisation made (a deleted member needs none). */
  private report(
    part: Part,
    raw: readonly FeatureFolder[],
    folders: readonly FeatureFolder[],
    changes: readonly FolderChange[],
  ): void {
    const names = new Map<string, string>();
    for (const side of [this.sides.base, this.sides.theirs, this.sides.ours]) {
      const p = side.parts.find((x) => x.id === part.id);
      for (const f of p?.features ?? []) names.set(f.id, f.name);
      for (const f of p?.folders ?? []) names.set(f.id, f.name);
    }
    for (const f of part.features) names.set(f.id, f.name);
    for (const f of raw) names.set(f.id, f.name);
    const name = (id: string) => names.get(id) ?? id;
    const holder = new Map<string, string>();
    for (const f of folders) for (const x of f.features) holder.set(x, f.id);
    for (const change of changes) {
      const summary = folderChangeSummary(change, name, (x) => holder.get(x));
      if (summary === null) continue;
      this.notes.push({
        kind: 'folderMembership',
        partId: part.id,
        subject: { kind: 'part', id: part.id, label: `Folder ${name(change.folderId)}` },
        change,
        summary,
      });
    }
  }

  /** The rollback bar as "before feature X", mapped back to an index in the merged features. */
  private rollback(segs: Segs, b: Obj, o: Obj, t: Obj, features: Identified[]): number {
    const [bb, ob, tb] = [barIdOf(b), barIdOf(o), barIdOf(t)];
    const order = (side: Obj) => idsOf(side.features);
    const at = (bar: string | null, first: Obj) =>
      barIndex(features, bar, [order(first), order(b), order(o), order(t)]);
    if (ob === tb) return at(ob, o);
    if (bb === ob) {
      this.autoMerged++;
      return at(tb, t);
    }
    if (bb === tb) return at(ob, o);
    const choice = this.choose('bothModified', [...segs, 'rollbackIndex'], {
      base: b.rollbackIndex,
      ours: o.rollbackIndex,
      theirs: t.rollbackIndex,
    });
    if (choice !== undefined && 'value' in choice) {
      const n = Number(choice.value);
      return Number.isInteger(n) ? Math.max(0, Math.min(features.length, n)) : at(ob, o);
    }
    const take = choice?.take ?? 'ours';
    return take === 'theirs' ? at(tb, t) : take === 'base' ? at(bb, b) : at(ob, o);
  }

  private collection(segs: Segs, bl: unknown[], ol: unknown[], tl: unknown[]): unknown[] {
    const [bm, om, tm] = [byId(bl), byId(ol), byId(tl)];
    const [bIds, oIds, tIds] = [idsOf(bl), idsOf(ol), idsOf(tl)];
    const merged = new Map<string, unknown>();
    for (const id of new Set([...oIds, ...tIds, ...bIds])) {
      const v = this.node([...segs, id], bm.get(id), om.get(id), tm.get(id));
      if (v !== undefined) merged.set(id, v);
    }
    // Sets (annotations, drawing content): sorted by id, no order to conflict about.
    if (isUnorderedCollectionPath(segs)) return sortById([...merged.values()]);
    const common = (ids: string[]) => ids.filter((id) => bm.has(id) && om.has(id) && tm.has(id));
    const [bo, oo, to] = [common(bIds), common(oIds), common(tIds)];
    const values = { base: bIds, ours: oIds, theirs: tIds };
    let skeleton: string[];
    let choice: Choice | undefined;
    let conflicted = false;
    if (sameOrder(oo, to)) skeleton = oo;
    else if (sameOrder(bo, oo)) {
      this.autoMerged++;
      skeleton = to;
    } else if (sameOrder(bo, to)) skeleton = oo;
    else {
      choice = this.choose('order', segs, values);
      conflicted = true;
      skeleton = normaliseOrder(this.pick(choice, bo, oo, to), oo);
    }
    // Items both sides added (same id) are placed by ours first, then by theirs first: if that
    // differs, the two sides put the same new item in different places, which is an order
    // conflict too (one conflict per list).
    const present = [...merged.keys()];
    const byOurs = weave(skeleton, present, [oIds, tIds, bIds]);
    const byTheirs = weave(skeleton, present, [tIds, oIds, bIds]);
    let order = byOurs;
    if (!sameOrder(byOurs, byTheirs)) {
      if (!conflicted) choice = this.choose('order', segs, values);
      if (choice !== undefined && 'value' in choice) {
        const typed = Array.isArray(choice.value) ? (choice.value as string[]) : [];
        order = weave(skeleton, present, [typed, oIds, tIds, bIds]);
      } else if (choice?.take === 'theirs') order = byTheirs;
    }
    return order.map((id) => merged.get(id));
  }

  /** Parameter names are unique: theirs' new or renamed name that clashes is a conflict. */
  private paramNames(doc: WrenDoc): void {
    const { base, ours, theirs } = this.sides;
    const [bm, om, tm] = [byId(base.params), byId(ours.params), byId(theirs.params)];
    const count = new Map<string, number>();
    for (const p of doc.params) count.set(p.name, (count.get(p.name) ?? 0) + 1);
    const drop = new Set<string>();
    for (const p of doc.params) {
      if ((count.get(p.name) ?? 0) < 2) continue;
      const o = om.get(p.id) as Param | undefined;
      const t = tm.get(p.id) as Param | undefined;
      if (t?.name !== p.name || o?.name === p.name) continue; // not theirs' name
      const b = bm.get(p.id) as Param | undefined;
      if (o !== undefined) {
        const choice = this.choose('bothModified', ['params', p.id, 'name'], {
          base: b?.name,
          ours: o.name,
          theirs: t.name,
        });
        const name = this.pick(choice, b?.name ?? o.name, o.name, t.name);
        if (typeof name === 'string' && name !== p.name) {
          count.set(p.name, (count.get(p.name) ?? 1) - 1);
          p.name = name;
        }
      } else {
        const choice = this.choose('bothAdded', ['params', p.id], { base: b, theirs: t });
        const keep = this.pick(choice, b, undefined, t);
        if (keep === undefined) {
          count.set(p.name, (count.get(p.name) ?? 1) - 1);
          drop.add(p.id);
        } else if (isObj(keep)) Object.assign(p, keep);
      }
    }
    if (drop.size > 0) doc.params = doc.params.filter((p) => !drop.has(p.id));
  }
}

/** An order the user picked, restricted to `known` ids, with any missing ones appended. */
function normaliseOrder(picked: unknown, known: readonly string[]): string[] {
  const set = new Set(known);
  const ids = Array.isArray(picked) ? picked.filter((x): x is string => set.has(x as string)) : [];
  const seen = new Set(ids);
  return [...new Set(ids), ...known.filter((id) => !seen.has(id))];
}

/**
 * The final order: `skeleton`, with every other id of `present` inserted after the nearest
 * preceding skeleton id in the first of `sources` that has it. Runs from different sources at the
 * same place are ordered by their first id, so the result is symmetric in the sources.
 */
export function weave(
  skeleton: readonly string[],
  present: readonly string[],
  sources: readonly (readonly string[])[],
): string[] {
  const skel = new Set(skeleton);
  const extras = present.filter((id) => !skel.has(id));
  const sourceOf = new Map<string, number>();
  for (const id of extras) {
    const s = sources.findIndex((order) => order.includes(id));
    sourceOf.set(id, s);
  }
  const runs = new Map<string, string[][]>();
  sources.forEach((order, s) => {
    let anchor = '';
    let run: string[] | null = null;
    for (const id of order) {
      if (skel.has(id)) {
        anchor = id;
        run = null;
      } else if (sourceOf.get(id) === s) {
        if (run === null) {
          run = [];
          const group = runs.get(anchor) ?? [];
          group.push(run);
          runs.set(anchor, group);
        }
        run.push(id);
      }
    }
  });
  const placed = new Set<string>();
  const out: string[] = [];
  const emit = (anchor: string) => {
    const group = (runs.get(anchor) ?? []).slice().sort((a, b) => {
      const x = a[0] as string;
      const y = b[0] as string;
      return x < y ? -1 : x > y ? 1 : 0;
    });
    for (const run of group) {
      for (const id of run) {
        if (placed.has(id)) continue;
        placed.add(id);
        out.push(id);
      }
    }
  };
  emit('');
  for (const id of skeleton) {
    out.push(id);
    placed.add(id);
    emit(id);
  }
  // Ids no source orders (a hand-entered item): keep them, at the end.
  for (const id of extras) if (!placed.has(id)) out.push(id);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Resolving without the merge inputs (a result that crossed a worker boundary)
// ---------------------------------------------------------------------------------------------

function sideValue(c: MergeConflict, choice: Choice): unknown {
  if ('value' in choice) return clone(choice.value);
  return clone(choice.take === 'theirs' ? c.theirs : choice.take === 'base' ? c.base : c.ours);
}

function setAt(doc: Obj, segs: Segs, value: unknown): void {
  let node: unknown = doc;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i] as string;
    const parent = node;
    node = Array.isArray(node)
      ? node.find((x) => (x as Identified).id === seg)
      : isObj(node)
        ? node[seg]
        : undefined;
    // An optional collection the merge left out (a part's folders) or an override record it left
    // empty (a configuration's params): restoring an item creates it.
    if (node === undefined && isObj(parent) && value !== undefined) {
      const at = segs.slice(0, i + 1);
      if (isCollectionPath(at)) parent[seg] = node = [];
      else if (isConfigRecordPath(at) || isAssemblyRecordPath(at)) parent[seg] = node = {};
    }
    if (node === undefined) return; // the parent is gone: nothing to set
  }
  const last = segs[segs.length - 1] as string;
  if (Array.isArray(node)) {
    const i = node.findIndex((x) => (x as Identified).id === last);
    if (value === undefined) {
      if (i >= 0) node.splice(i, 1);
    } else if (i >= 0) node[i] = value;
    else node.push(value);
  } else if (isObj(node)) {
    if (value === undefined) delete node[last];
    else node[last] = value;
  }
}

function resolveByPath(
  result: MergeResult,
  choices: ReadonlyMap<string, Choice>,
  normalize: NormalizeFolders,
  normalizeDrawings: NormalizeDrawings,
): WrenDoc {
  const doc = clone(result.doc) as unknown as Obj;
  const counts = new Map<Obj, number>();
  for (const part of (doc.parts ?? []) as Obj[]) {
    counts.set(part, ((part.features ?? []) as unknown[]).length);
  }
  for (const c of result.conflicts) {
    const choice = choices.get(c.id);
    if (choice === undefined) continue;
    const segs = fromPointer(c.path);
    const value = sideValue(c, choice);
    if (c.kind === 'order') {
      const list = segs.reduce<unknown>(
        (n, s) =>
          Array.isArray(n)
            ? n.find((x) => (x as Identified).id === s)
            : isObj(n)
              ? n[s]
              : undefined,
        doc,
      );
      if (!Array.isArray(list)) continue;
      const ids = idsOf(list);
      const items = byId(list);
      const order = weave(normaliseOrder(value, ids), ids, [ids]);
      list.splice(0, list.length, ...order.map((id) => items.get(id)));
    } else {
      setAt(doc, segs, value);
      // The dependent-edit rule: the owner's dependents follow it.
      const dependents = (c as StructuralMergeConflict).dependents;
      for (const d of Array.isArray(dependents) ? dependents : []) {
        setAt(doc, fromPointer(d.path), value === undefined ? undefined : clone(d.value));
      }
    }
  }
  // Sets stay sorted by id (`setAt` appends what it restores; drawings: `normalizeDrawings`).
  for (const part of (doc.parts ?? []) as Obj[]) {
    if (Array.isArray(part.annotations)) part.annotations = sortById(part.annotations);
  }
  // A drawing needs a sheet: one the choices emptied keeps the merged sheets (`keepLastSheets`).
  for (const d of (doc.drawings ?? []) as Obj[]) {
    if (!Array.isArray(d.sheets) || d.sheets.length > 0) continue;
    const before = result.doc.drawings.find((x) => x.id === d.id);
    if (before && before.sheets.length > 0) d.sheets = clone(before.sheets);
  }
  // Configurations: no override of what the resolution removed, no active one that is gone.
  reconcileResolved(doc as unknown as WrenDoc, result.doc);
  // Keep every part's rollback bar meaningful after items came and went.
  for (const part of (doc.parts ?? []) as Obj[]) {
    const n = ((part.features ?? []) as unknown[]).length;
    const before = counts.get(part);
    let r = typeof part.rollbackIndex === 'number' ? part.rollbackIndex : n;
    if (before !== undefined && r === before) r = n; // was fully rolled forward: stays so
    part.rollbackIndex = Math.max(0, Math.min(n, r));
    // And its folders whole: a restored feature or folder may have broken a run.
    if (Array.isArray(part.folders)) {
      const folders = normalize(part as unknown as Part).part.folders;
      if (folders !== undefined) part.folders = folders.slice();
      else if (part.folders.length > 0) delete part.folders;
    }
  }
  return normalizeAssemblies(normalizeDrawings(doc as unknown as WrenDoc).doc);
}

/** Annotations are a set kept sorted by id (ADR-090 decision 1). */
function sortAnnotations(doc: WrenDoc): void {
  for (const part of [...doc.parts, ...doc.assemblies]) {
    if (Array.isArray(part.annotations)) part.annotations = sortById(part.annotations);
  }
}

/** Component paths (`Drawing.uncut`) as a set: what either side added or took away. */
function mergePaths(b: Id[][] = [], o: Id[][] = [], t: Id[][] = []): Id[][] | undefined {
  const key = (p: Id[]) => p.join('\u0000');
  const [bk, ok, tk] = [b, o, t].map((l) => new Set(l.map(key))) as [
    Set<string>,
    Set<string>,
    Set<string>,
  ];
  const all = new Map([...b, ...o, ...t].map((p) => [key(p), p]));
  const kept = [...all].filter(([k]) => (bk.has(k) ? ok.has(k) && tk.has(k) : true));
  if (kept.length === 0) return undefined;
  return kept.sort(([x], [y]) => (x < y ? -1 : 1)).map(([, p]) => p);
}

/** The value at an id path in one side. */
function getAt(root: unknown, segs: Segs): unknown {
  let node: unknown = root;
  for (const seg of segs) {
    if (Array.isArray(node)) node = node.find((x) => (x as Identified).id === seg);
    else if (isObj(node)) node = node[seg];
    else return undefined;
    if (node === undefined) return undefined;
  }
  return node;
}

// ---------------------------------------------------------------------------------------------
// DocMerger
// ---------------------------------------------------------------------------------------------

export class StructuralMerger implements DocMerger {
  private readonly normalize: NormalizeFolders;
  private readonly normalizeDrawings: NormalizeDrawings;

  constructor(options: StructuralMergerOptions = {}) {
    this.normalize = options.normalizeFolders ?? normalizeFolders;
    this.normalizeDrawings = options.normalizeDrawings ?? normalizeDrawings;
  }

  merge(base: WrenDoc, ours: WrenDoc, theirs: WrenDoc): StructuralMergeResult {
    // The merged document is validated and loaded next; drawings need the support registered.
    registerDrawingSupport();
    const sides = { base: clone(base), ours: clone(ours), theirs: clone(theirs) };
    const run = new MergeRun(sides, new Map(), this.normalize, this.normalizeDrawings);
    const doc = run.run();
    const result: StructuralMergeResult = {
      doc,
      conflicts: run.conflicts,
      autoMerged: run.autoMerged,
    };
    if (run.notes.length > 0) result.notes = run.notes;
    CONTEXT.set(result, sides);
    return result;
  }

  /**
   * Applies resolutions; conflicts not mentioned keep "ours". With the result `merge` returned,
   * the merge re-runs with the choices (items come back in their own place). A result that lost
   * its inputs (structured-cloned) is patched by path instead. Throws `MergeResolutionError` for
   * an unknown conflict id or when the choices would make an invalid document (e.g. two
   * parameters with one name).
   */
  resolve(result: MergeResult, resolutions: readonly MergeResolution[]): WrenDoc {
    const known = new Set(result.conflicts.map((c) => c.id));
    const choices = new Map<string, Choice>();
    for (const r of resolutions) {
      if (!known.has(r.conflictId)) {
        throw new MergeResolutionError(`There is no conflict ‘${r.conflictId}’ in this merge`);
      }
      choices.set(r.conflictId, 'take' in r ? { take: r.take } : { value: r.value });
    }
    const sides = CONTEXT.get(result);
    const doc =
      choices.size === 0
        ? clone(result.doc)
        : sides
          ? new MergeRun(sides, choices, this.normalize, this.normalizeDrawings).run()
          : resolveByPath(result, choices, this.normalize, this.normalizeDrawings);
    registerDrawingSupport();
    const errors = validateDoc(doc);
    if (errors.length > 0) {
      throw new MergeResolutionError(
        `These choices would make an invalid document: ${errors.slice(0, 3).join('; ')}`,
      );
    }
    return doc;
  }
}

export const docMerger: DocMerger = new StructuralMerger();
