/**
 * Saving the open project to the local library: compare-and-swap against what this tab last read
 * or saved, a three-way merge when another tab saved the same project meanwhile, a lasting
 * "not being saved" state with retry, and the thumbnail (after the save, never before it).
 */

import type { ProjectFiles, WrenDoc } from '@wren-cad/contracts';
import { ulid } from '@wren-cad/document';
import type { DocLibrary, StoredBundle } from '../doc/library';
import { savedExtra } from '../model/attachments';
import type { TabVersion } from '../sync/tab-merge';
import { patchTo } from '../sync/working-copy';
import type { Workbench } from './workbench';
import { writeLastDoc } from './workbench-util';

/** What this tab last read from or saved to the library: the base of any merge. */
export interface SavedBase {
  /**
   * The library revision that holds exactly `doc` and `extra`. `STALE`: the entry has moved on
   * and this tab has yet to take that in. Undefined: replace whatever is stored (test fixtures).
   */
  revision: string | undefined;
  doc: WrenDoc;
  extra: ProjectFiles;
  /** Where this tab's clashing edits are kept until it can switch to them. */
  copy?: { id: string; name: string; revision: string };
}

/** Never equal to a real revision, so the next save compares and merges. */
export const STALE = 'stale';

/** Files of a document that was replaced on screen while a save of it may still be pending. */
export interface RetiredProject {
  extra: ProjectFiles;
  cache: ProjectFiles;
  key: string | null;
  base: SavedBase | null;
  /** Its save failed: kept in memory and retried. */
  unsaved?: WrenDoc;
}

const RETRY_MS = 10_000;
export const NO_STORAGE = 'Wren can’t open this browser’s storage.';

const isConflict = (e: unknown) => (e as { code?: unknown } | null)?.code === 'conflict';

const sameExtra = (a: ProjectFiles, b: ProjectFiles): boolean => {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const w = b.get(k);
    if (w === v) continue;
    if (!w || w.byteLength !== v.byteLength || w.some((x, i) => x !== v[i])) return false;
  }
  return true;
};

// ------------------------------------------------------------------ saving

/** Saves `doc` (and its files). Rejects, and shows "Not being saved", when it could not. */
export async function saveToLibrary(wb: Workbench, doc: WrenDoc): Promise<void> {
  try {
    const lib = await wb.library();
    if (!lib) throw new Error(NO_STORAGE);
    await saveNow(wb, lib, doc);
  } catch (e) {
    const old = doc.meta.id !== wb.doc.meta.id ? wb.retired.get(doc.meta.id ?? '') : undefined;
    if (old) old.unsaved = doc;
    saveFailed(wb, e);
    throw e;
  }
  settleProblem(wb);
}

interface Outcome {
  /** What the library holds now; null when nothing was written and nothing changed. */
  stored: TabVersion | null;
  /** The document on screen is what the library holds. */
  shown: boolean;
  note?: string;
}

async function saveNow(wb: Workbench, lib: DocLibrary, doc: WrenDoc): Promise<void> {
  const id = doc.meta.id;
  // A save can run after another document was loaded (it was scheduled or queued before the
  // switch): it must write *its* document's files, never the newly open one's.
  const live = () => id === wb.doc.meta.id;
  const rec = live() ? null : wb.retired.get(id ?? '');
  if (rec === undefined) return; // nothing known about that document's files: never guess them
  // Orphaned import attachments are never written; in memory they live on while the history
  // could bring their feature back (model/attachments.ts, ADR-016).
  if (live()) wb.pruneAttachments();
  const files = rec ?? { extra: wb.extra, cache: wb.cache, key: wb.cacheKey };
  let extra: ProjectFiles = new Map(savedExtra(files.extra, doc));
  let out: Outcome;
  try {
    out = await wb.libLocked(async () => {
      if (live()) {
        // As of now: history files written while this save waited go along with it.
        extra = new Map(savedExtra(files.extra, doc));
        wb.extraDirty = false;
      }
      return write(wb, lib, doc, extra, files.cache, rec, live);
    });
  } catch (e) {
    if (live()) wb.extraDirty = true;
    throw e;
  }
  if (rec) delete rec.unsaved;
  if (out.stored && id) wb.syncCtl?.onSaved(id, out.stored.doc, out.stored.extra);
  if (out.note) wb.toast(out.note, 'error');
  if (live() && out.shown) {
    const first = !wb.inLibrary;
    wb.inLibrary = true;
    if (first) void wb.syncCtl?.openProject(id);
    wb.savedCacheKey = files.key;
    writeLastDoc(id);
    // Finer meshes that arrived while this save ran (e.g. the first save of a new document,
    // when updateMeshCache could not schedule one yet) still need to reach the library.
    if (wb.cacheKey !== files.key && !wb.autosaver.pending) wb.scheduleCacheSave();
    takeThumbnail(wb, lib);
  }
  if (wb.ui.get().library) void wb.refreshLibrary();
}

/** The compare-and-swap, inside the library lock. */
async function write(
  wb: Workbench,
  lib: DocLibrary,
  doc: WrenDoc,
  extra: ProjectFiles,
  cache: ProjectFiles,
  rec: RetiredProject | null,
  live: () => boolean,
): Promise<Outcome> {
  const getBase = () => (rec ? rec.base : wb.base);
  const setBase = (b: SavedBase) => {
    if (rec) rec.base = b;
    else if (live()) wb.base = b;
  };
  const ours: TabVersion = { doc, extra };
  const id = doc.meta.id;
  if (!id) {
    // No id of its own: the library matches it by name, as it always has.
    await lib.save(doc, { extra, cache });
    if (live()) wb.persistedDoc = doc;
    return { stored: ours, shown: true };
  }
  const saved = (revision: string): Outcome => {
    setBase({ revision, doc, extra });
    if (live()) wb.persistedDoc = doc;
    return { stored: ours, shown: true };
  };

  for (let attempt = 0; ; attempt++) {
    const base = getBase();
    try {
      const expected = base ? base.revision : null;
      const e = await lib.save(doc, {
        extra,
        cache,
        ...(expected !== undefined ? { expected } : {}),
      });
      return saved(e.revision);
    } catch (e) {
      if (!isConflict(e)) throw e;
    }
    // Another tab saved (or deleted) this project since this tab last read or saved it.
    try {
      const unsaved = !base || base.doc !== doc || !sameExtra(base.extra, extra);
      const theirs = await lib.find(id);
      if (!theirs) {
        if (!unsaved) return { stored: null, shown: false };
        const e = await lib.save(doc, { extra, cache, expected: null });
        return {
          ...saved(e.revision),
          note: `“${doc.meta.name}” was deleted in another tab. Your edits here were not saved yet, so it is back in the library.`,
        };
      }
      const { sameProject } = await import('../doc/library');
      if (sameProject(theirs, ours) || (base && sameProject(theirs, base))) {
        // Same content (only meshes or a thumbnail differ): ours goes on top of it.
        const e = await lib.save(doc, { extra, cache, expected: theirs.revision });
        return saved(e.revision);
      }
      if (!unsaved) return take(wb, theirs, theirs.revision, ours, rec, live, setBase);
      const merged = base ? await merge(base, ours, theirs) : null;
      if (merged) {
        const e = await lib.save(merged.doc, {
          extra: merged.extra,
          cache,
          expected: theirs.revision,
        });
        const out = take(wb, merged, e.revision, ours, rec, live, setBase);
        return {
          ...out,
          note: `“${doc.meta.name}” was also edited in another tab. Both tabs’ changes are kept.`,
        };
      }
      return await keepAsCopy(wb, lib, ours, cache, rec, live);
    } catch (e) {
      // Yet another save got in between (only possible without the cross-tab lock): start over.
      if (!isConflict(e) || attempt >= 4) throw e;
    }
  }
}

async function merge(
  base: TabVersion,
  ours: TabVersion,
  theirs: StoredBundle,
): Promise<TabVersion | null> {
  const { mergeTabs } = await import('../sync/tab-merge');
  try {
    return await mergeTabs(base, ours, theirs);
  } catch (e) {
    console.warn('The two tabs’ versions could not be merged:', String(e));
    return null;
  }
}

/** The library now holds `next`: bring it on screen, or leave that to the next save. */
function take(
  wb: Workbench,
  next: TabVersion,
  revision: string,
  ours: TabVersion,
  rec: RetiredProject | null,
  live: () => boolean,
  setBase: (b: SavedBase) => void,
): Outcome {
  if (!live()) {
    setBase({ revision, doc: next.doc, extra: next.extra });
    return { stored: next, shown: false };
  }
  if (rec || !adoptStored(wb, next, revision, ours.doc, 'Changes from another tab')) {
    // The screen still shows `ours` (plus newer edits): that stays the base, and the next save
    // merges against what the library holds.
    setBase({ revision: STALE, doc: ours.doc, extra: ours.extra });
    adoptLater(wb);
    return { stored: next, shown: false };
  }
  return { stored: next, shown: true };
}

/**
 * Shows what the library holds now as one undo step. False (and nothing changes) when the user is
 * mid-edit or the screen has moved past `since`, the document it was computed from.
 */
export function adoptStored(
  wb: Workbench,
  next: TabVersion,
  revision: string,
  since: WrenDoc,
  label: string,
): boolean {
  if (wb.doc !== since || wb.extraDirty || wb.midEdit()) return false;
  // Attachments only the undo history still needs stay in memory.
  const kept = savedExtra(wb.extra, wb.doc);
  const orphans = [...wb.extra].filter(([k]) => !kept.has(k));
  wb.extra = new Map([...orphans, ...next.extra]);
  const ops = patchTo(wb.doc, next.doc, true);
  if (ops.length) {
    wb.applyingRemote = true;
    try {
      const r = wb.store.apply({ kind: 'patch', ops }, { label });
      wb.store.commit();
      if (!r.ok) wb.store.load(next.doc); // never leave the screen behind the library
    } finally {
      wb.applyingRemote = false;
    }
  }
  wb.persistedDoc = wb.doc;
  wb.base = { revision, doc: wb.doc, extra: new Map(next.extra) };
  wb.loop?.request();
  return true;
}

/** The library moved on but the screen can't follow yet: save (and so merge) after the edit. */
export function adoptLater(wb: Workbench): void {
  wb.persistedDoc = null;
  const id = wb.doc.meta.id;
  clearTimeout(wb.adoptTimer);
  const check = () => {
    if (wb.doc.meta.id !== id || wb.base?.revision !== STALE) return;
    if (wb.midEdit()) wb.adoptTimer = setTimeout(check, 300);
    else
      void wb.autosaver
        .flush()
        .then(() => (wb.base?.revision === STALE ? wb.saveToLibrary(wb.doc) : undefined))
        .catch(() => undefined);
  };
  wb.adoptTimer = setTimeout(check, 300);
}

/** Both tabs changed the same thing: this tab's version becomes its own library entry. */
async function keepAsCopy(
  wb: Workbench,
  lib: DocLibrary,
  ours: TabVersion,
  cache: ProjectFiles,
  rec: RetiredProject | null,
  live: () => boolean,
): Promise<Outcome> {
  const { copyName } = await import('../doc/library');
  const base = rec ? rec.base : wb.base;
  const known = base?.copy;
  const id = known?.id ?? ulid();
  const original = ours.doc.meta.name;
  const name =
    known?.name ??
    copyName(`${original} (conflicting edits)`, new Set((await lib.list()).map((e) => e.name)));
  const asCopy = (d: WrenDoc): WrenDoc => ({ ...d, meta: { ...d.meta, id, name } });
  const doc = asCopy(ours.doc);
  const e = await lib
    .save(doc, { extra: ours.extra, cache, expected: known?.revision ?? null })
    .catch((err: unknown) => {
      if (base) delete base.copy; // that copy was edited elsewhere: the next attempt makes another
      throw err;
    });
  const copy = { id, name, revision: e.revision };
  const note = `“${original}” was changed differently in another tab. That version is unchanged; this tab’s version is saved as “${name}”.`;
  if (!live()) return { stored: null, shown: false, note };
  if (wb.midEdit()) {
    // Safe in the library; switch to it once the sketch or drag is over.
    wb.base = {
      revision: STALE,
      doc: base?.doc ?? ours.doc,
      extra: base?.extra ?? ours.extra,
      copy,
    };
    adoptLater(wb);
    return { stored: null, shown: false, ...(known ? {} : { note }) };
  }
  const newer = wb.doc !== ours.doc || wb.extraDirty;
  const screen = { doc: asCopy(wb.doc), extra: new Map(wb.extra), cache: wb.cache };
  wb.autosaver.cancel(); // the pending edit goes to the copy, below
  wb.loadDocument({ ...screen, revision: e.revision }, true);
  if (newer) {
    wb.base = { revision: e.revision, doc, extra: ours.extra };
    wb.persistedDoc = null;
    wb.autosaver.schedule(wb.doc);
  }
  return { stored: null, shown: false, note };
}

/** Focus: if another tab saved this project and nothing here is unsaved, show its version. */
export async function refreshFromLibrary(wb: Workbench): Promise<void> {
  const base = wb.base;
  const id = wb.doc.meta.id;
  if (!base || !id || !wb.inLibrary || wb.autosaver.pending || wb.midEdit()) return;
  const lib = await wb.library();
  const revision = await lib?.revision(id).catch(() => null);
  if (!revision || wb.base !== base || revision === base.revision) return;
  if (wb.doc.meta.id === id) await wb.saveToLibrary(wb.doc).catch(() => undefined);
}

// ------------------------------------------------------------------ "not being saved"

function saveFailed(wb: Workbench, e: unknown): void {
  wb.saveProblem.set(e instanceof Error && e.message ? e.message : 'Saving failed.');
  clearTimeout(wb.retryTimer);
  wb.retryTimer = setTimeout(() => void retrySave(wb), RETRY_MS);
}

/** The library can't be opened at all: say so now, not only at the first edit. */
export function storageUnavailable(wb: Workbench): void {
  saveFailed(wb, new Error(NO_STORAGE));
}

function settleProblem(wb: Workbench): void {
  if ([...wb.retired.values()].some((r) => r.unsaved)) return;
  clearTimeout(wb.retryTimer);
  wb.saveProblem.set(null);
}

/** Tries again everything that has not reached the library (the notice's Retry, and a timer). */
export async function retrySave(wb: Workbench): Promise<void> {
  clearTimeout(wb.retryTimer);
  const lib = await wb.library(); // reports the problem again (and re-arms) when it still fails
  if (!lib) return;
  try {
    for (const [id, old] of [...wb.retired]) {
      if (!old.unsaved) continue;
      await wb.saveToLibrary(old.unsaved);
      wb.retired.delete(id);
    }
    await wb.autosaver.flush();
    if (wb.autosaver.pending) return; // failed again: reported by the save
    if ((wb.inLibrary && wb.persistedDoc !== wb.doc) || wb.extraDirty)
      await wb.saveToLibrary(wb.doc);
    settleProblem(wb);
  } catch {
    // Reported (and re-armed) by saveToLibrary.
  }
}

// ------------------------------------------------------------------ thumbnail

/** After the save, on its own: a frame that never comes (hidden page) must not hold a save. */
function takeThumbnail(wb: Workbench, lib: DocLibrary): void {
  const id = wb.doc.meta.id;
  if (!id) return;
  const task = (async () => {
    const png = await wb.thumbnail();
    // Twice: the entry may be saved again while the picture is taken.
    for (let i = 0; png && i < 2 && wb.doc.meta.id === id; i++) {
      const revision = wb.base?.revision;
      if (revision && (await lib.setThumbnail(id, revision, png))) break;
    }
    if (png && wb.ui.get().library) await wb.refreshLibrary();
  })().catch(() => undefined);
  wb.thumbTask = task;
}
