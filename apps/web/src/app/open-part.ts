/**
 * The open part (M6 6.1b): a project has several parts and the app shows and edits one of them,
 * `Workbench.part`. Everything on screen (the bodies, the selection, the tree, the inspector) is
 * that part's, so opening another one ends what was going on and starts from an empty view.
 */

import type { Command, Id, Part, WrenDoc } from '@wren-cad/contracts';
import {
  compileCommand,
  copyPartName,
  duplicatePart,
  findAssembly,
  newPart,
  nextPartName,
  ulid,
} from '@wren-cad/document';
import {
  assemblyChanged,
  changedElsewhere,
  openPartOf,
  partChanged,
  partWithFeature,
} from '../model/parts';
import { finishOpenEdits } from './edit-layout';
import { initialSection } from './state';
import type { Workbench } from './workbench';

/** Parts the engine keeps ready to come back to, besides the open one (each holds its shapes). */
export const SPARE_PARTS = 2;

/** Everything on screen that belongs to the part shown so far: the bodies, picks and tools. */
export function clearView(wb: Workbench): void {
  wb.pushPull.cancel();
  wb.measure.stop();
  wb.setSection(initialSection);
  wb.syncCtl?.closeMode(); // a comparison overlays the part it was made of
  wb.setTreeSelection([]);
  wb.patchUi({
    selection: [],
    hover: null,
    featureId: null,
    picking: null,
    prompt: null,
    chooser: null,
    candidates: null,
    bubble: null,
    radial: null,
    before: false,
  });
  wb.heals = new Map();
  wb.healsFor = null;
  // No body of the other part stays pickable while this one regenerates.
  wb.lastGood = new Map();
  wb.treeStatuses.set(undefined);
  wb.regen.set(null);
  wb.changePreview.clear();
  const v = wb.viewport;
  if (v) {
    for (const id of wb.shownBodies) v.removeBody(id);
    for (const id of wb.ghosts) v.setGhost(id, null);
    for (const id of wb.shownSketches) v.setSketch(id, null);
  }
  wb.shownBodies = new Set();
  wb.ghosts = new Set();
  wb.shownSketches = new Set();
  wb.syncAttentionMarkers();
}

/** Shows and edits another part of the project. False (and says why) when it cannot now. */
export function openPart(wb: Workbench, id: Id): boolean {
  const part = wb.doc.parts.find((p) => p.id === id);
  if (!part) return false;
  if (wb.part?.id === id) return true;
  if (wb.config.exportingAll) {
    wb.config.holdHint();
    return false;
  }
  finishOpenEdits(wb);
  wb.commit();
  show(wb, part);
  return true;
}

/** Makes `part` the open one; what was being edited has already ended. */
function show(wb: Workbench, part: Part): void {
  wb.leaveAssembly();
  const drawing = wb.ui.get().drawing;
  const drawn = wb.doc.drawings.find((d) => d.id === drawing?.id)?.subject;
  if (drawing && !(drawn?.kind === 'part' && drawn.partId === part.id)) wb.closeDrawing();
  wb.partBefore = wb.openPartId.get() ?? wb.partBefore;
  wb.openPartId.set(part.id);
  wb.config.reset();
  clearView(wb);
  wb.fitPending = true;
  wb.fitOnFirstGeometry = true;
  wb.refreshSketchVisibility();
  void wb.showCached();
  wb.loop?.request();
}

/**
 * After every document change. The open part can go (undoing "New part", a merge that deleted
 * it): the one before it opens, else the first. The part that was open opens when an assembly goes.
 */
export function followDocument(wb: Workbench, doc: WrenDoc): void {
  const id = wb.openPartId.get();
  const assembly = wb.openAssemblyId.get();
  const lost = assembly !== null && !findAssembly(doc, assembly);
  if (id !== null && !doc.parts.some((p) => p.id === id)) {
    const next = doc.parts.find((p) => p.id === wb.partBefore) ?? doc.parts[0];
    wb.sketch?.exit(false);
    if (next && (assembly === null || lost)) show(wb, next);
    else wb.openPartId.set(next?.id ?? null);
  } else if (id === null && doc.parts[0]) wb.openPartId.set(doc.parts[0].id);
  const back = openPartOf(doc, wb.openPartId.get());
  if (lost && back && wb.openAssemblyId.get() !== null) show(wb, back);
  closeParts(wb, (p) => !doc.parts.some((x) => x.id === p));
}

/**
 * One step back or forward. A step in another part or assembly opens that one, or nothing would
 * seem to happen, and an open assembly shows what happens in its parts. What was not on screen is
 * said, with where it is.
 */
export function step(wb: Workbench, way: 'undo' | 'redo'): void {
  const before = wb.doc;
  const { past, future } = wb.store.history();
  const label = (way === 'undo' ? past.at(-1) : future[0])?.label;
  const shown = {
    part: wb.part?.id ?? null,
    assembly: wb.openAssemblyId.get(),
    drawing: wb.ui.get().drawing?.id ?? null,
  };
  if (label === undefined || !wb.store[way]()) return void wb.toast(`Nothing to ${way}`, 'info');
  followStep(wb, before);
  const other = changedElsewhere(before, wb.doc, shown);
  if (!other) return;
  const where = other.where !== null && !label.includes(other.where) ? ` in ${other.where}` : '';
  wb.toast(`${way === 'undo' ? 'Undid' : 'Redid'}: ${label}${where}`, 'info');
}

function followStep(wb: Workbench, before: WrenDoc): void {
  const open = wb.openAssemblyId.get();
  const assembly = assemblyChanged(before, wb.doc, open);
  if (assembly) return void wb.openAssembly(assembly);
  if (open !== null) return;
  const id = partChanged(before, wb.doc, wb.part?.id);
  if (id) openPart(wb, id);
}

/** Opens the part that has this feature (a parameter's "Used by" reaches into any part). */
export function openPartWith(wb: Workbench, featureId: Id): boolean {
  const part = partWithFeature(wb.doc, featureId);
  return part !== undefined && openPart(wb, part.id);
}

// ---------------------------------------------------------------------------- the engine's parts

/** The engine built `id`: it holds its shapes until the part is closed (memory, PLAN §10). */
export function partBuilt(wb: Workbench, id: Id): void {
  wb.builtParts.delete(id);
  wb.builtParts.add(id); // last = most recent
  const others = [...wb.builtParts].filter((p) => p !== wb.part?.id);
  const old = others.slice(0, Math.max(0, others.length - SPARE_PARTS));
  closeParts(wb, (p) => old.includes(p));
}

/** Releases what the engine holds for the parts `gone` says yes to. */
export function closeParts(wb: Workbench, gone: (id: Id) => boolean): void {
  for (const id of [...wb.builtParts]) {
    if (!gone(id)) continue;
    wb.builtParts.delete(id);
    wb.loop?.forget(id);
    void wb.modeling?.closePart(id);
  }
}

// ------------------------------------------------------------------------------- the parts list

function add(wb: Workbench, part: Part, label: string): boolean {
  if (wb.config.exportingAll) {
    wb.config.holdHint();
    return false;
  }
  finishOpenEdits(wb);
  wb.commit();
  const ok = wb.apply({ kind: 'addPart', part }, label);
  wb.commit();
  return ok && openPart(wb, part.id);
}

/** "New part": an empty part, opened. */
export function addPart(wb: Workbench, name = nextPartName(wb.doc)): boolean {
  return add(wb, newPart(name), `New part ${name}`);
}

/** "Duplicate": a copy under new ids, opened. It uses the project's parameters, as the original. */
export function copyPart(wb: Workbench, id: Id): boolean {
  const part = wb.doc.parts.find((p) => p.id === id);
  if (!part) return false;
  const copy = duplicatePart(part, copyPartName(wb.doc, part.name), ulid);
  return add(wb, copy, `Duplicate ${part.name}`);
}

export function renamePart(wb: Workbench, id: Id, name: string): void {
  const part = wb.doc.parts.find((p) => p.id === id);
  const text = name.trim();
  if (!part || text === '' || text === part.name) return;
  wb.apply({ kind: 'renamePart', partId: id, name: text });
  wb.commit();
}

/** Why a part or an assembly cannot be deleted now: what uses it. `null` when it can. */
export function keptBecause(
  doc: WrenDoc,
  command: Extract<Command, { kind: 'removePart' | 'removeAssembly' }>,
): string | null {
  const r = compileCommand(doc, command);
  return r.ok ? null : `${r.error}. Before you delete it, remove it there.`;
}

/** Deletes a part. The store refuses one that a drawing or an assembly uses, and says which. */
export function removePart(wb: Workbench, id: Id): boolean {
  if (wb.config.exportingAll) {
    wb.config.holdHint();
    return false;
  }
  if (wb.part?.id === id) finishOpenEdits(wb);
  wb.commit();
  const ok = wb.apply({ kind: 'removePart', partId: id });
  wb.commit();
  return ok;
}
