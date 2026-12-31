/**
 * File, library and export actions: project files, saving, thumbnails, open/new/import and export.
 */

import type { Id, ProjectFiles, Vec3, WrenDoc } from '@wren-cad/contracts';
import { ulid } from '@wren-cad/document';
import type { ExportRequest } from '@wren-cad/ui';
import { ensureDrawingSupport } from '../doc/drawing-support';
import type { OpenedFile, ProjectBundle } from '../doc/library';
import { folderFiles, saveProjectFolder } from '../doc/project-folder';
import { pruneAttachments as pruneAttachmentFiles, savedExtra } from '../model/attachments';
import { describeSpot } from '../model/explain';
import { IMPORT_EXTENSIONS, importFeature, importFormat } from '../model/import';
import type { Attachment } from '../model/modeling';
import { setLink } from '../sync/store';
import { refreshFromLibrary, STALE } from './library-save';
import { initialSection } from './state';
import type { Workbench } from './workbench';
import { fileBase, freshDocument, THUMB_EVERY_MS, writeLastDoc } from './workbench-util';

export function setProjectFiles(
  wb: Workbench,
  bundle: { extra?: ProjectFiles },
  inLibrary: boolean,
): void {
  wb.extra = new Map(bundle.extra ?? []);
  wb.inLibrary = inLibrary;
  wb.heals = new Map();
  wb.fitPending = true;
  wb.fitOnFirstGeometry = true;
}

/** The files the imports of a part read (the open part unless another is named). */
export function attachmentsFor(wb: Workbench, doc: WrenDoc, partId?: Id): Attachment[] {
  const out: Attachment[] = [];
  const part = partId === undefined ? wb.partIn(doc) : doc.parts.find((p) => p.id === partId);
  for (const f of part?.features ?? []) {
    if (f.type !== 'import') continue;
    const bytes = wb.extra.get(f.source.path);
    if (bytes) out.push({ path: f.source.path, sha256: f.source.sha256, bytes });
  }
  return out;
}

export function flushSave(wb: Workbench): Promise<void> {
  wb.thumbWanted = true;
  void wb.records.flush(); // on its own: nothing waits for a shape to be stored
  return wb.autosaver
    .flush()
    .then(async () => {
      // A sketch edit still being solved (just clicked or typed) is saved too, before whatever
      // comes next (another project, a closed tab).
      const landing =
        wb.sketchLanding ?? (wb.sketch?.settleState().pending && wb.sketch.whenIdle());
      if (!landing) return;
      await landing;
      await wb.autosaver.flush();
    })
    .then(() => wb.thumbTask) // taken after the save; bounded, and skipped on a hidden page
    .finally(() => {
      wb.thumbWanted = false;
    });
}

export async function thumbnail(wb: Workbench): Promise<Uint8Array | undefined> {
  const canvas = wb.canvas;
  const v = wb.viewport;
  const shown = wb.shownBodies.size > 0 || wb.assembly?.shown === true;
  if (!canvas || !v || !shown || wb.ui.get().sketch) return undefined;
  // The thumbnail is the plain model: no tint, swept volume or Before view. Nothing is marked as
  // taken here, so the next save without a preview takes it (and a first one is still due).
  if (wb.changePreview.showing()) return undefined;
  // A hidden page draws no frames: skipped, and still due at the next save.
  if (globalThis.document?.visibilityState === 'hidden') return undefined;
  const now = performance.now();
  const id = wb.doc.meta.id ?? '';
  const first = !wb.thumbDocs.has(id);
  if (!first && !wb.thumbWanted && now - wb.lastThumbAt < THUMB_EVERY_MS) return undefined;
  wb.lastThumbAt = now;
  wb.thumbDocs.add(id);
  try {
    const { canvasToThumbnail } = await import('../doc/library');
    // Read pixels in the same task as a fresh frame (the drawing buffer is not preserved).
    if (!(await frameSoon(v.nextFrame()))) {
      wb.thumbDocs.delete(id);
      return undefined;
    }
    return await canvasToThumbnail(canvas, { width: 256, height: 192 });
  } catch {
    return undefined;
  }
}

/** Waits for the frame, but not when the page gets hidden meanwhile or none comes (2 s). */
function frameSoon(frame: Promise<unknown>): Promise<boolean> {
  const page = globalThis.document as Document | undefined;
  return new Promise((resolve, reject) => {
    const done = (drawn: boolean) => {
      clearTimeout(timer);
      page?.removeEventListener('visibilitychange', onHide);
      resolve(drawn);
    };
    const onHide = () => {
      if (page?.visibilityState === 'hidden') done(false);
    };
    const timer = setTimeout(() => done(false), 2000);
    page?.addEventListener('visibilitychange', onHide);
    frame.then(() => done(true), reject);
  });
}

export async function refreshLibrary(wb: Workbench, query = ''): Promise<void> {
  const lib = await wb.library();
  wb.libraryEntries.set(lib ? await lib.list(query) : []);
}

export function toggleLibrary(wb: Workbench, open = !wb.ui.get().library): void {
  wb.patchUi({ library: open });
  if (open) void wb.flushSave().then(() => wb.refreshLibrary());
}

export function loadDocument(
  wb: Workbench,
  bundle: { doc: WrenDoc; extra?: ProjectFiles; cache?: ProjectFiles; revision?: string },
  inLibrary: boolean,
): boolean {
  wb.sketch?.exit(false);
  wb.patchUi({
    selection: [],
    featureId: null,
    picking: null,
    prompt: null,
    hover: null,
    chooser: null,
    candidates: null,
  });
  // Edits made while a switch was in flight are still pending for the outgoing document: save
  // them with that document's own files (snapshotted here), then let the new one load.
  const outgoing = wb.doc.meta.id;
  if (outgoing && wb.autosaver.pending) {
    wb.retired.set(outgoing, { extra: wb.extra, base: wb.base });
    const flushed = wb.autosaver.flush();
    void flushed.finally(() => {
      // Not saved (storage failed): stays in memory and is retried (library-save.ts).
      if (outgoing !== wb.doc.meta.id && !wb.retired.get(outgoing)?.unsaved)
        wb.retired.delete(outgoing);
    });
  }
  // The new project opens at its first part (a copy of a project has the same part ids).
  const assembly = wb.openAssemblyId.get();
  wb.leaveAssembly();
  const openPart = wb.openPartId.get();
  wb.openPartId.set(null);
  const r = wb.store.load(bundle.doc);
  if (!r.ok) {
    wb.openPartId.set(openPart);
    if (assembly !== null) void wb.openAssembly(assembly);
    wb.toast(r.error, 'error');
    return false;
  }
  wb.setProjectFiles(bundle, inLibrary);
  writeLastDoc(bundle.doc.meta.id);
  if (bundle.cache) wb.records.adopt(wb.doc, bundle.cache);
  void wb.showCached();
  wb.pushPull.cancel();
  wb.measure.stop();
  wb.setSection(initialSection);
  wb.persistedDoc = inLibrary ? wb.doc : null;
  // Without a known revision the next save compares with the entry and merges.
  wb.base = inLibrary
    ? { revision: bundle.revision ?? STALE, doc: wb.doc, extra: new Map(bundle.extra ?? []) }
    : null;
  wb.extraDirty = false;
  wb.syncDeferred = false;
  wb.projectOpened();
  return true;
}

export function requestTour(wb: Workbench): void {
  // The tour draws a sketch: on a phone in the review layout, switch to the full editor first.
  if (!wb.capabilities.get().editSketches && wb.policy.fullEditorOptional) wb.setFullEditor(true);
  wb.tourRequests.set((n) => n + 1);
}

export function partVisible(wb: Workbench, id: Id): boolean {
  return !wb.hiddenParts.has(id);
}

export function setPartVisible(wb: Workbench, id: Id, visible: boolean): void {
  if (visible) wb.hiddenParts.delete(id);
  else wb.hiddenParts.add(id);
  wb.syncViewport();
  wb.ui.set((u) => ({ ...u })); // re-render the parts list
}

export function focusPart(wb: Workbench, id: Id): void {
  const view = wb.regen.get();
  if (wb.part?.id !== id) return void wb.openPart(id);
  if (view?.result.partId !== id) return;
  const b = wb.bounds();
  if (!b) return;
  const c: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const r = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2;
  wb.viewport?.zoomTo(c, Math.max(r, 1), true);
}

export async function newDocument(wb: Workbench): Promise<void> {
  await wb.flushSave();
  wb.loadDocument({ doc: freshDocument() }, false);
  wb.patchUi({ library: false, welcome: false });
}

export async function openDemo(wb: Workbench): Promise<void> {
  await wb.flushSave();
  const { demoBracket } = await import('../samples/bracket');
  const doc = demoBracket();
  wb.loadDocument({ doc }, false);
  wb.autosaver.schedule(doc);
  wb.patchUi({ library: false, welcome: false });
}

export async function openFromLibrary(wb: Workbench, id: string): Promise<void> {
  await wb.flushSave();
  const lib = await wb.library();
  if (!lib) return wb.toast('Wren can’t open this browser’s storage.', 'error');
  try {
    if (id === wb.doc.meta.id && wb.base) {
      // Already open: only take in what another tab saved, never drop an edit made just now.
      await refreshFromLibrary(wb);
    } else wb.loadDocument(await lib.open(id), true);
    wb.patchUi({ library: false });
  } catch (e) {
    wb.toast(e instanceof Error ? e.message : 'Could not open that document', 'error');
  }
}

export async function renameInLibrary(wb: Workbench, id: string, name: string): Promise<void> {
  if (id === wb.doc.meta.id) {
    wb.renameDocument(name);
    await wb.flushSave();
  } else {
    const lib = await wb.library();
    await lib?.rename(id, name);
  }
  await wb.refreshLibrary();
}

export async function deleteFromLibrary(wb: Workbench, id: string): Promise<void> {
  const lib = await wb.library();
  if (!lib) return;
  // A linked project's files in the connected folder stay: the link goes with the local copy, so
  // nothing here can push to it any more.
  const remove = async () => {
    await wb.libLocked(() => lib.remove(id));
    setLink(id, null);
    await wb.records.forget(id);
  };
  if (id === wb.doc.meta.id) {
    wb.autosaver.cancel();
    await wb.autosaver.flush(); // one already running would bring the entry back
    await remove();
    wb.loadDocument({ doc: freshDocument() }, false);
    wb.patchUi({ library: true });
  } else await remove();
  await wb.refreshLibrary();
}

export async function openFromDisk(
  wb: Workbench,
  into: 'current' | 'new' = 'current',
): Promise<void> {
  const { openFile } = await import('../doc/library');
  // `.whittle`: files saved before the rename (ADR-032) still open.
  const f = await openFile(['.wrencad', '.whittle', ...IMPORT_EXTENSIONS]);
  if (f) await wb.openBytes(f.name, f.bytes, into);
}

export async function openBytes(
  wb: Workbench,
  name: string,
  bytes: Uint8Array,
  into: 'current' | 'new' = 'current',
): Promise<void> {
  if (/\.(wrencad|whittle)$/i.test(name)) {
    try {
      const { fromWrenBytes } = await import('../doc/library');
      await ensureDrawingSupport();
      await wb.openProject(fromWrenBytes(bytes));
    } catch (e) {
      wb.toast(e instanceof Error ? e.message : 'That file could not be read', 'error');
    }
    return;
  }
  await wb.importFiles([{ name, bytes }], into);
}

export async function openProject(wb: Workbench, bundle: ProjectBundle): Promise<void> {
  await wb.flushSave();
  const lib = await wb.library();
  let { doc } = bundle;
  let note: string | null = null;
  let inLibrary = false;
  let revision: string | undefined;
  if (lib && doc.meta.id) {
    const { sameProject, copyName } = await import('../doc/library');
    // A lookup that fails is not "absent": treat it like a different version (open as a copy)
    // rather than letting autosave overwrite whatever is stored under that id.
    const existing = await lib.find(doc.meta.id).catch(() => 'unknown' as const);
    if (existing && existing !== 'unknown' && sameProject(existing, bundle)) {
      inLibrary = true;
      revision = existing.revision;
    } else if (existing) {
      const names = new Set((await lib.list()).map((e) => e.name));
      const name = copyName(doc.meta.name, names);
      doc = { ...doc, meta: { ...doc.meta, id: ulid(), name } };
      note = `Opened as “${name}”: your library already has a different version of this document, and it is unchanged.`;
    }
  }
  if (!wb.loadDocument({ ...bundle, doc, ...(revision ? { revision } : {}) }, inLibrary)) return;
  wb.autosaver.schedule(wb.doc); // opened from disk: keep a copy in the library
  wb.patchUi({ library: false, welcome: false });
  if (note) wb.toast(note, 'info');
}

export async function importFiles(
  wb: Workbench,
  files: readonly OpenedFile[],
  into: 'current' | 'new',
): Promise<void> {
  const usable = files.filter((f) => importFormat(f.name));
  if (usable.length === 0) {
    const names = files.map((f) => f.name).join(', ');
    wb.toast(
      `Wren can open .wrencad projects and import STEP, IGES, BREP, STL, OBJ, 3MF and GLB files${names ? ` (not ${names})` : ''}.`,
      'info',
    );
    return;
  }
  const stem = (usable[0]?.name ?? 'Import').replace(/\.[^.]+$/, '');
  if (into === 'current' && wb.openAssemblyId.get() !== null) {
    if (!wb.addPart(stem)) return; // a file dropped on an assembly becomes a part of the project
  } else if (into === 'new' || !wb.part) {
    await wb.flushSave();
    const doc = freshDocument();
    wb.loadDocument({ doc: { ...doc, meta: { ...doc.meta, name: stem } } }, false);
  }
  if (wb.ui.get().sketch) wb.sketch?.exit(true);
  for (const f of usable) {
    const part = wb.part;
    if (!part) return;
    const made = await importFeature(part, f.name, f.bytes);
    if (!made) continue;
    wb.extra.set(made.path, f.bytes);
    if (
      !wb.apply({ kind: 'addFeature', partId: part.id, feature: made.feature }, `Import ${f.name}`)
    ) {
      wb.extra.delete(made.path);
      wb.commit();
      continue;
    }
    wb.commit();
    // M5a: a STEP file's PMI becomes part annotations once the regen has the feature (lazy).
    if (made.feature.source.format === 'step') {
      const { feature } = made;
      const pending = import('./pmi').then((m) => m.importStepPmi(wb, part.id, feature, f.bytes));
      wb.actions.add(pending);
      void pending.finally(() => wb.actions.delete(pending));
    }
  }
  wb.fitPending = true;
  wb.fitOnFirstGeometry = true;
  wb.patchUi({ library: false, welcome: false, selection: [], featureId: null });
}

export function pruneAttachments(wb: Workbench): void {
  pruneAttachmentFiles(wb.extra, wb.doc, (paths) => wb.store.historyMentions(paths));
}

export async function exportWren(wb: Workbench): Promise<void> {
  const { toWrenBytes, saveFile, MIME } = await import('../doc/library');
  wb.pruneAttachments();
  const { doc } = wb;
  await saveFile(
    toWrenBytes(doc, savedExtra(wb.extra, doc), await wb.records.files(doc)),
    `${fileBase(doc.meta.name)}.wrencad`,
    MIME.wrencad,
  );
}

/**
 * Save as project folder: the canonical files into a folder the user picks. A refusal (another
 * project there, a folder it cannot write) is shown inline in the export form, never a dialog.
 */
export async function exportFolder(
  wb: Workbench,
  options: { replace?: boolean } = {},
): Promise<void> {
  // Nothing is awaited before the picker: a click's user activation does not survive a chunk load.
  wb.pruneAttachments();
  wb.folderError.set(null);
  const r = await saveProjectFolder(folderFiles(wb.doc, savedExtra(wb.extra, wb.doc)), options);
  if (r.kind === 'refused') {
    wb.folderError.set({ message: r.message, replaceable: r.replaceable === true });
  } else if (r.kind === 'saved') {
    const n = r.written + r.unchanged;
    const gone = r.removed ? `, ${r.removed} stale removed` : '';
    wb.toast(`Saved ${n} project ${n === 1 ? 'file' : 'files'} to “${r.folder}”${gone}.`, 'info');
  }
}

export async function exportDoc(wb: Workbench, request: ExportRequest): Promise<void> {
  const part = wb.part;
  const view = wb.regen.get();
  wb.patchUi({ exporting: true });
  try {
    if (request.target === 'folder') return await exportFolder(wb);
    const lib = await import('../doc/library');
    if (request.target === 'wren') return await wb.exportWren();
    if (!part) return;
    const { exportAll, exportBase, refuseIssues, refuseMissing } = await import('./config-export');
    // M3.7: files are named by part number; a missing configuration is never exported as Default.
    if (refuseMissing(wb) || (request.configurations !== 'all' && refuseIssues(wb))) return;
    if (request.configurations === 'all') return await exportAll(wb, request);
    const base = exportBase(wb);
    // Every format needs the kernel (phones boot it now): the meshes on screen are only as fine as
    // the view needs, not what the chosen quality promises.
    const live = view?.source === 'live' || (await wb.whenLive());
    const modeling = wb.modeling;
    if (!modeling || !live) return wb.toast('The geometry kernel is still loading.', 'info');
    if (request.target === '3mf' || request.target === 'glb') {
      const { exportMeshes } = await import('./config-export');
      const m = await exportMeshes(modeling, part.id, request, wb.bodyColor());
      if (!m.ok) return wb.toast(m.error.message, 'error');
      const file = `${base}.${request.target}`;
      const saved = await lib.saveFile(m.value, file, lib.MIME[request.target]);
      wb.exports.set((n) => n + 1);
      if (saved === 'saved') wb.toast(`Saved ${file}.`, 'info');
      return;
    }
    const r = await modeling.exportPart(part.id, request.target, request.options);
    if (!r.ok) return wb.toast(r.error.message, 'error');
    const ext = request.target === 'step' ? 'step' : request.target;
    const file = `${base}.${ext}`;
    const saved = await lib.saveFile(r.bytes, file, lib.MIME[request.target]);
    wb.exports.set((n) => n + 1);
    // Where a download goes to is the browser's to know; that it worked is not left to be guessed.
    if (saved === 'saved' && !r.pmi) wb.toast(`Saved ${file}.`, 'info');
    // M5a: the PMI summary (exported n, each one left out with its reason), non-modal.
    if (r.pmi) {
      const pmi = await import('./pmi');
      wb.patchUi({
        pmiReport: pmi.exportReportUi(
          part.annotations ?? [],
          r.pmi,
          r.pmi.notes ?? [],
          pmi.resolutionValues(view?.result),
          request.options.pmi?.presentation !== false,
          (ref) => describeSpot(wb.doc, ref),
        ),
      });
    }
  } finally {
    wb.patchUi({ exporting: false });
  }
}
