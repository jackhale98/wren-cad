/**
 * Connections, sync and versions (M2.5): the lazy sync controller, adopting remote edits and the SyncHost the controller drives.
 */

import type { JsonPatchOp, ProjectFiles, WrenDoc } from '@wren-cad/contracts';
import type { RemoteResult, SyncController, SyncHost } from '../sync/controller';
import { adoptLater, adoptStored, STALE } from './library-save';
import type { Workbench } from './workbench';

const LINKS_KEY = 'whittle:links';
export const HISTORY_DIR = '.wren-history/';
const LOCK_WAIT_MS = 3000;

/** The page is an OAuth callback (`state` plus `code` or `error`). */
export const isOAuthCallback = () => {
  const q = new URLSearchParams(globalThis.location?.search ?? '');
  if (!(q.has('state') && (q.has('code') || q.has('error')))) return false;
  // Only a sign-in this tab started (its PKCE record, packages/sync auth/oauth.ts): a stray or
  // bookmarked `?code=` is left alone and doesn't load the sync chunk.
  try {
    return sessionStorage.getItem('whittle:oauth-pending') !== null;
  } catch {
    return false;
  }
};

/** A library project linked to a connection (sync/store.ts); read without loading the sync chunk. */
export function isLinked(id: string | undefined): boolean {
  if (!id) return false;
  try {
    const links = JSON.parse(localStorage.getItem(LINKS_KEY) ?? '{}') as Record<string, unknown>;
    return !!links[id];
  } catch {
    return false;
  }
}

/**
 * Runs `fn` while no other tab writes the library. The lock only spares retries: every write is
 * also a compare-and-swap in one database transaction, so without Web Locks, or when a frozen tab
 * sits on the lock, going ahead is still safe.
 */
async function crossTab<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks?.request) return fn();
  let started = false;
  try {
    return await locks.request(
      'wren:library',
      { signal: AbortSignal.timeout(LOCK_WAIT_MS) },
      () => {
        started = true;
        return fn();
      },
    );
  } catch (e) {
    if (started) throw e;
    return fn();
  }
}

export function libLocked<T>(wb: Workbench, fn: () => Promise<T>): Promise<T> {
  const locked = () => crossTab(fn);
  const run = wb.libChain.then(locked, locked);
  wb.libChain = run.catch(() => undefined);
  return run;
}

export function midEdit(wb: Workbench): boolean {
  const u = wb.ui.get();
  const dragging = u.pushPull?.dragging === true || wb.assembly?.dragging === true;
  return !!u.sketch || !!wb.sketchLanding || dragging || wb.downs.size > 0;
}

export function syncController(wb: Workbench): Promise<SyncController> {
  wb.syncLoad ??= import('../sync/controller').then(async (m) => {
    const ctl = m.createSyncController(wb.syncHost());
    wb.syncCtl = ctl;
    const place = isOAuthCallback() ? ctl.restorePlace() : null;
    if (place?.doc && place.doc !== wb.doc.meta.id) await wb.openFromLibrary(place.doc);
    await ctl.openProject(wb.doc.meta.id);
    if (isOAuthCallback()) await ctl.completeSignIn();
    return ctl;
  });
  return wb.syncLoad;
}

export function projectOpened(wb: Workbench): void {
  if (wb.syncCtl) {
    void wb.syncCtl.openProject(wb.doc.meta.id);
    return;
  }
  wb.projectBar.set({ status: { state: 'local' }, branch: null });
  const hasHistory = [...wb.extra.keys()].some((k) => k.startsWith(HISTORY_DIR));
  if (isLinked(wb.doc.meta.id) || hasHistory || isOAuthCallback()) void wb.syncController();
}

export function openProjectPanel(wb: Workbench, tab: 'versions' | 'connections' | null): void {
  if (tab === null) wb.syncCtl?.closeMode();
  wb.patchUi({ project: tab, ...(tab ? { library: false } : {}) });
  if (tab) void wb.flushSave().then(() => wb.syncController());
}

export function adoptRemote(wb: Workbench, stored: RemoteResult, since: WrenDoc): void {
  if (wb.doc.meta.id !== stored.doc.meta.id) return; // another document was opened meanwhile
  if (adoptStored(wb, stored, stored.revision, since, 'Changes from another device')) return;
  // Edited while sync was writing: the library is ahead of the base this tab still has, so the
  // save of that edit merges with it instead of replacing it.
  if (wb.base) wb.base = { ...wb.base, revision: STALE };
  adoptLater(wb);
}

export function applyProject(
  wb: Workbench,
  extra: ProjectFiles,
  label: string,
  ops: JsonPatchOp[],
): boolean {
  wb.extra = new Map(extra);
  wb.extraDirty = true;
  if (ops.length === 0) {
    void wb.saveToLibrary(wb.doc).catch(() => undefined); // shown as "not being saved"
    return true;
  }
  const ok = wb.apply({ kind: 'patch', ops }, label);
  wb.commit();
  return ok;
}

export function syncHost(wb: Workbench): SyncHost {
  return {
    currentId: () => wb.doc.meta.id,
    doc: () => wb.doc,
    part: () => wb.part,
    extra: () => wb.extra,
    lockLibrary: async (fn) => {
      const lib = await wb.library();
      return lib ? wb.libLocked(() => fn(lib)) : null;
    },
    canAdoptRemote: () => {
      if (wb.midEdit()) {
        wb.syncDeferred = true;
        return false;
      }
      if (wb.autosaver.pending || wb.extraDirty || wb.store.getDoc() !== wb.persistedDoc) {
        // Save what is on screen first; the engine then merges against it.
        void wb.autosaver
          .flush()
          .then(() => {
            if (wb.store.getDoc() !== wb.persistedDoc || wb.extraDirty)
              return wb.saveToLibrary(wb.doc);
          })
          .catch(() => undefined);
        return false;
      }
      return true;
    },
    adoptRemote: (stored, since) => wb.adoptRemote(stored, since),
    applyFiles: (extra, label, ops) => wb.applyProject(extra, label, ops),
    setExtraFiles: (changes) => {
      for (const [p, b] of changes) {
        if (b) wb.extra.set(p, b);
        else wb.extra.delete(p);
      }
      wb.extraDirty = true;
    },
    persist: async () => {
      await wb.autosaver.flush();
      await wb.saveToLibrary(wb.doc);
    },
    flush: () => wb.flushSave(),
    openNewProject: async (doc, extra) => {
      const lib = await wb.library();
      if (!lib) return false;
      await wb.flushSave();
      const { revision } = await wb.libLocked(() => lib.save(doc, { extra, expected: null }));
      if (!wb.loadDocument({ doc, extra, revision }, true)) return false;
      wb.patchUi({ library: false, welcome: false });
      return true;
    },
    modeling: async () => ((await wb.whenLive()) ? wb.modeling : null),
    viewport: () => wb.viewport,
    attachments: (doc, partId) =>
      Object.fromEntries(wb.attachmentsFor(doc, partId).map((a) => [a.path, a.bytes])),
    partBuilt: (id) => wb.partBuilt(id),
    evaluate: (e) => wb.evaluate(e),
    toast: (t, tone) => wb.toast(t, tone),
    setBar: (bar) => wb.projectBar.set(bar),
    openPanel: (tab) => wb.patchUi({ project: tab, library: false }),
  };
}
