/**
 * Keyboard and command dispatch: key handling, input settings, repeat-last, the radial menu and Tab cycling.
 */

import type { PickHit, TouchViewport } from '@wren-cad/contracts';
import {
  cyclePreselection,
  eventBindingId,
  type KeymapOverrides,
  keyHandled,
  type SketchToolId,
  sortCandidates,
} from '@wren-cad/ui';
import type { AssemblyStart } from '../assembly/session';
import type { FeatureTool, ModelTool } from '../features/factories';
import { hitKey } from '../selection/pick';
import { selectedFaceOwner } from './face-owner';
import { faceAt, faceUnderPointer, lookNormal, selectedFace } from './face-view';
import type { BubbleActionId } from './gestures';
import { commandFor, type InputSettings, withKeymap, withNavigation } from './input';
import { RADIAL_EDIT_FEATURE, RADIAL_EDIT_SKETCH, RADIAL_NORMAL } from './radial';
import type { SettingsTab } from './state';
import type { Workbench } from './workbench';

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

const SPACE_ACTIVATES =
  'button, a[href], summary, [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="treeitem"]';

/** Space belongs to a focused control that Space activates; elsewhere it repeats the last command. */
function activatesOnSpace(t: EventTarget | null): boolean {
  return t instanceof Element && t.closest(SPACE_ACTIVATES) !== null;
}

/** The "Which one?" kind of a pick: sketch points and curves count as vertices and edges. */
function candidateKind(h: PickHit): 'face' | 'edge' | 'vertex' | 'body' {
  if (h.kind === 'sketchPoint') return 'vertex';
  if (h.kind === 'sketchCurve') return 'edge';
  return h.kind === 'region' || h.kind === 'handle' ? 'face' : h.kind;
}

export function onKey(wb: Workbench, e: KeyboardEvent): void {
  if (keyHandled(e)) return;
  const id = eventBindingId(e);
  if (!id) return;
  const u = wb.ui.get();
  const sketching = u.sketch !== null;
  const { assembly } = wb;
  const mode = sketching ? 'sketch' : assembly ? 'assembly' : 'model';
  const cmd = commandFor(wb.input.get(), id, mode);
  const typing = isTyping(e.target);
  if (!cmd) {
    // Tab: cycle the preselection under a still pointer (focus is on the page, not a control).
    if (e.code === 'Tab' && !sketching && wb.tabCycle(e)) return;
    // Enter ends a spline being drawn (open); closing is a tap on its first point.
    if (sketching && e.key === 'Enter' && !typing && wb.sketch?.finishShape()) {
      e.preventDefault();
      return;
    }
    // Enter while a list field is being picked: done with it, on to the tool's next field.
    if (e.key === 'Enter' && !sketching && !typing && wb.ui.get().picking && !wb.tabHit) {
      e.preventDefault();
      wb.advancePicking();
      return;
    }
    // Enter keeps the mate that was just made, or makes the copies; on a button it presses that.
    if (e.key === 'Enter' && !typing && !activatesOnSpace(e.target) && assembly?.confirm()) {
      e.preventDefault();
      return;
    }
    // Everything is picked: Enter is Done for the feature being made.
    if (
      e.key === 'Enter' &&
      wb.making.id !== null &&
      !typing &&
      !wb.tabHit &&
      !activatesOnSpace(e.target)
    ) {
      e.preventDefault();
      wb.selectFeature(null);
      return;
    }
    // Enter takes Tab's preselection (the highlighted candidate) as the pick.
    if (e.key === 'Enter' && !sketching && !typing && wb.tabHit) {
      e.preventDefault();
      const hit = wb.tabHit;
      wb.tabHit = null;
      void wb.choose(hit, e.shiftKey);
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && !u.drawing) {
      if (!sketching && !assembly) return;
      e.preventDefault();
      if (sketching) wb.sketch?.deleteSelected();
      else assembly?.deleteSelected();
    }
    return;
  }
  // Chords with the platform modifier run even in a text field when they are the file commands;
  // undo / redo belong to the field there.
  const chord = id.startsWith('Mod+');
  switch (cmd.id) {
    case 'undo':
    case 'redo':
      if (typing) return;
      e.preventDefault();
      if (cmd.id === 'redo') wb.redo();
      else wb.undo();
      return;
    case 'save':
      e.preventDefault();
      void wb.exportWren();
      return;
    case 'open':
      e.preventDefault();
      void wb.openFromDisk();
      return;
    case 'assembly:duplicate':
      if (typing) return;
      e.preventDefault(); // the browser would bookmark the page
      assembly?.duplicate(assembly.view.get().selected);
      return;
    case 'palette':
      return; // the shell's command palette handles its own key
  }
  if (typing || chord || e.altKey) return;
  // The drawing route has its own keys; model tools must not fire under it.
  if (u.drawing) return;
  switch (cmd.id) {
    case 'cancel':
      if (!sketching && wb.cancel()) e.preventDefault();
      return;
    case 'repeat':
      // Space on a focused control activates that control (buttons, tree rows, menu items).
      if (activatesOnSpace(e.target)) return;
      e.preventDefault();
      wb.repeatLast();
      return;
    case 'before':
      // Hold to see the model before the edited feature; the key's release ends it.
      e.preventDefault();
      if (!e.repeat) {
        wb.changePreview.holdCode = e.code;
        wb.changePreview.setBefore(true);
      }
      return;
    case 'radial':
      e.preventDefault();
      if (!e.repeat && !u.radial) {
        const p = wb.lastPointer ?? wb.canvasCentre();
        wb.patchUi({ radial: { x: p.x, y: p.y, source: 'keyboard', holdCode: e.code } });
      }
      return;
  }
  if (cmd.id === 'view:fit') {
    e.preventDefault();
    wb.viewport?.fitAll(true);
    return;
  }
  if (cmd.id === 'view:normal') {
    e.preventDefault();
    lookNormal(wb, selectedFace(wb) ?? faceUnderPointer(wb));
    return;
  }
  if (sketching) return; // the sketch toolbar owns the sketch tool keys
  if (cmd.id.startsWith('assembly:')) {
    e.preventDefault();
    wb.assembly?.startTool(cmd.id.slice('assembly:'.length) as AssemblyStart);
  } else if (cmd.id.startsWith('tool:')) {
    e.preventDefault();
    const tool = cmd.id.slice('tool:'.length) as ModelTool | FeatureTool;
    if (tool === 'sketch') wb.sketchTool();
    else void wb.runTool(tool);
  } else if (cmd.id.startsWith('view:')) {
    const name = cmd.id.slice('view:'.length) as Parameters<TouchViewport['setView']>[0];
    wb.viewport?.setView(name, true);
  }
}

/** Releasing the key held for Before shows the model with the feature again (any modifier state). */
export function onKeyUp(wb: Workbench, e: KeyboardEvent): void {
  const cp = wb.changePreview;
  if (cp.holdCode !== null && e.code === cp.holdCode) {
    cp.holdCode = null;
    cp.setBefore(false);
  }
}

export function setNavigationSettings(
  wb: Workbench,
  navigation: InputSettings['navigation'],
): void {
  wb.input.set((s) => withNavigation(s, navigation));
  wb.viewport?.setNavigation(navigation);
}

export function setKeymapOverrides(wb: Workbench, overrides: KeymapOverrides): void {
  wb.input.set((s) => withKeymap(s, overrides));
}

export function openSettings(wb: Workbench, tab: SettingsTab = 'navigation'): void {
  wb.patchUi({ settings: tab, radial: null, chooser: null });
}

export function closeSettings(wb: Workbench): void {
  wb.patchUi({ settings: null });
}

export function canvasCentre(wb: Workbench): { x: number; y: number } {
  const r = wb.canvas?.getBoundingClientRect();
  return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 0, y: 0 };
}

export function repeatLast(wb: Workbench): void {
  if (wb.ui.get().sketch) {
    wb.sketch?.repeatTool();
    return;
  }
  if (wb.assembly) return void wb.assembly.repeat();
  const last = wb.ui.get().lastTool;
  if (!last) return;
  if (last === 'sketch') wb.sketchTool();
  else void wb.runTool(last);
}

export function lastCommandLabel(wb: Workbench): string | null {
  if (wb.ui.get().sketch) return wb.sketch?.lastToolLabel() ?? null;
  if (wb.assembly) return wb.assembly.lastToolLabel();
  return wb.ui.get().lastTool;
}

export function radialAction(wb: Workbench, id: string): void {
  const at = wb.ui.get().radial?.hit;
  wb.patchUi({ radial: null });
  if (id === 'repeat') wb.repeatLast();
  else if (id === 'sketch:finish') wb.sketch?.finish();
  else if (id.startsWith('assembly:')) wb.assembly?.runAction(id.slice('assembly:'.length));
  else if (id.startsWith('sketch:')) wb.sketch?.setTool(id.slice(7) as SketchToolId);
  else if (id === 'iso') wb.viewport?.setView('iso', true);
  else if (id === RADIAL_NORMAL) lookNormal(wb, at ?? selectedFace(wb));
  else if (id === 'folder:add') void wb.addFolder(wb.folderRunOf(wb.treeSelection.get()));
  else if (id === RADIAL_EDIT_FEATURE || id === RADIAL_EDIT_SKETCH) {
    const made = selectedFaceOwner(wb);
    const target = id === RADIAL_EDIT_FEATURE ? made?.featureId : made?.sketchId;
    const caps = wb.capabilities.get();
    const allowed = id === RADIAL_EDIT_FEATURE ? caps.editFeatures : caps.editSketches;
    if (target && allowed) wb.editFeature(target);
  } else wb.bubbleAction(id as BubbleActionId);
}

/** A tool waits for a pick in the model: right-click then only offers ways to look at it. */
export function awaitsPick(wb: Workbench): boolean {
  if (wb.assembly) return wb.assembly.picksGeometry;
  const u = wb.ui.get();
  return u.sketch === null && (u.prompt !== null || u.picking !== null || u.section.picking);
}

export async function openRadial(
  wb: Workbench,
  g: { x: number; y: number; pointerType: 'mouse' | 'pen' | 'touch'; pointerId?: number },
  hit: PickHit | null,
  held: boolean,
): Promise<void> {
  const u = wb.ui.get();
  const picking = awaitsPick(wb);
  // What the ring was opened on: a tool that picks edges does not keep a face from being meant.
  const on = picking ? faceAt(wb, g) : hit;
  // The selection is set synchronously (the menu's items follow it); its persistent reference
  // resolves in the kernel afterwards. The menu never waits for that round trip (ADR-076).
  if (picking) {
    // The tool's own pick goes on: opening the menu neither picks nor selects.
  } else if (wb.assembly) {
    if (hit) wb.assembly.selectForMenu(hit);
  } else if (!u.sketch && hit && !u.selection.some((s) => s.key === hitKey(hit)))
    void wb.track(wb.selectHit(hit, false));
  const r = wb.canvas?.getBoundingClientRect();
  wb.patchUi({
    bubble: null,
    chooser: null,
    radial: {
      x: g.x + (r?.left ?? 0),
      y: g.y + (r?.top ?? 0),
      source: g.pointerType,
      ...(held ? { held: true } : {}),
      ...(g.pointerId !== undefined ? { pointerId: g.pointerId } : {}),
      ...(on ? { hit: on } : {}),
    },
  });
}

export function forgetPick(wb: Workbench): void {
  wb.lastPick = [];
  wb.tabHit = null;
}

export function rememberPick(wb: Workbench, hits: readonly PickHit[]): void {
  wb.lastPick = sortCandidates(
    hits.map((h) => ({
      id: hitKey(h),
      kind: candidateKind(h),
      ...(h.depth !== undefined ? { depth: h.depth } : {}),
      hit: h,
    })),
  );
  wb.tabHit = null;
}

export function tabCycle(wb: Workbench, e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  const onPage = !t || t === document.body || t === wb.canvas || t === wb.canvas?.parentElement;
  if (!onPage || wb.lastPick.length === 0 || wb.ui.get().chooser) return false;
  const ids = wb.lastPick.map((c) => c.id);
  const cur = wb.tabHit ? hitKey(wb.tabHit) : null;
  const next = cyclePreselection(ids, cur, e.shiftKey ? -1 : 1);
  const hit = wb.lastPick.find((c) => c.id === next)?.hit ?? null;
  if (!hit) return false;
  e.preventDefault();
  wb.tabHit = hit;
  wb.setHover(hit);
  return true;
}
