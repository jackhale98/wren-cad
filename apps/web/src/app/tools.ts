/**
 * Tool and prompt state: running a tool, feature tools and their pick sequences, cutting and the bubble actions.
 */

import type { EntityRef, Feature, Part, PickHit, SketchFeature } from '@wren-cad/contracts';
import type { ToolId } from '@wren-cad/ui';
import {
  consumedSketchRefs,
  FEATURE_PICKS,
  type FeatureTool,
  isFeatureTool,
  isModelTool,
  newChamfer,
  newCut,
  newExtrude,
  newExtrudeCut,
  newFeatureFor,
  newFillet,
  newRevolve,
  newRevolveCut,
  TOOL_NEEDS,
  unsetRef,
} from '../features/factories';
import { onlyRegion, revolveAxis } from '../features/revolve-axis';
import { acceptsFor, applyPick } from '../selection/pick';
import type { BubbleActionId } from './gestures';
import type { SelectionItem } from './state';
import type { Workbench } from './workbench';
import { emptyField } from './workbench-util';

export async function runTool(wb: Workbench, tool: ToolId): Promise<void> {
  if (wb.ui.get().sketch) return;
  // Before the part: an assembly is cut the same way.
  if (tool === 'section') {
    if (wb.ui.get().section.open) wb.closeSection();
    else wb.openSection();
    return;
  }
  const part = wb.part;
  if (!part) return;
  if (tool === 'measure') {
    if (wb.ui.get().measure?.active) wb.measure.stop();
    else await wb.measure.start(wb.ui.get().selection.map((s) => s.hit));
    return;
  }
  if (isFeatureTool(tool)) return wb.startFeatureTool(tool);
  if (!isModelTool(tool)) return;
  const u = wb.ui.get();
  if (u.welcome) wb.patchUi({ welcome: false });
  if (u.measure?.active) wb.measure.stop();
  const need = TOOL_NEEDS[tool];
  let picked: readonly Pick<SelectionItem, 'hit' | 'ref'>[] = u.selection.filter((s) =>
    need.kinds.includes(s.hit.kind),
  );
  const turns = tool === 'revolve' || tool === 'revolveCut';
  const only = turns && u.selection.length === 0 ? freeRegion(wb, part) : null;
  if (only) picked = [{ hit: only, ref: null }];
  if (tool === 'pushPull' && picked.length > 0 && picked.length === u.selection.length) {
    // Select first: the arrow appears on the selected face(s).
    if (wb.pushPull.start(picked.map((s) => s.hit))) {
      wb.patchUi({ prompt: null, lastTool: tool, featureId: null, picking: null });
      return;
    }
  }
  if (
    picked.length === 0 ||
    (!only && picked.length !== u.selection.length) ||
    tool === 'pushPull'
  ) {
    // Act first, select second.
    wb.pushPull.cancel();
    wb.patchUi({
      prompt: { tool, text: need.prompt },
      selection: [],
      featureId: null,
      picking: null,
      lastTool: tool,
    });
    wb.refreshSketchVisibility();
    wb.pushHighlights();
    return;
  }
  const refs: EntityRef[] = [];
  let missing = 0;
  for (const s of picked) {
    // A pick held back by "Export all" is asked again once the hold is over.
    let ref = s.ref ?? (await wb.refFor(s.hit));
    if (!ref && wb.config.exportingAll) {
      await wb.config.whenReleased();
      ref = await wb.refFor(s.hit);
    }
    if (ref) refs.push(ref);
    else missing++;
  }
  // Never drop part of a selection silently: either every item is referenced or nothing is made.
  if (missing > 0) {
    return wb.toast(
      refs.length === 0
        ? 'That selection can’t be referenced yet.'
        : `${missing} of ${picked.length} selected items can’t be referenced yet, so nothing was created. Select again.`,
      'info',
    );
  }
  wb.patchUi({ prompt: null, selection: [], lastTool: tool });
  const bodies = wb.regen.get()?.result.bodies.length ?? 0;
  let feature: Feature;
  let pick: string | undefined = need.path;
  switch (tool) {
    case 'sketch':
      return wb.startSketch(refs[0] as EntityRef);
    case 'extrude':
      feature = newExtrude(part, refs, bodies);
      break;
    case 'extrudeCut':
      feature = newExtrudeCut(part, refs);
      break;
    case 'revolve':
    case 'revolveCut': {
      const sk = part.features.find(
        (f): f is SketchFeature =>
          f.type === 'sketch' && (refs[0]?.name ?? '').startsWith(`S${f.id}:`),
      );
      const axis = (sk && (await axisOf(wb, sk, refs))) ?? unsetRef('edge');
      feature =
        tool === 'revolve' ? newRevolve(part, refs, axis, bodies) : newRevolveCut(part, refs, axis);
      // A click on the region that was taken by itself would only take it out again.
      if (axis.name === '') pick = '/axis';
      else if (only) pick = undefined;
      break;
    }
    case 'fillet':
      feature = newFillet(part, refs);
      break;
    case 'chamfer':
      feature = newChamfer(part, refs);
      break;
  }
  wb.addFeature(feature, pick);
}

/** The only region there is to turn, as if it had been clicked. */
function freeRegion(wb: Workbench, part: Part): PickHit | null {
  const result = wb.regen.get()?.result;
  const used = part.features.flatMap(consumedSketchRefs);
  const r = result
    ? onlyRegion(result.sketches, (id) => used.some((x) => x.name.startsWith(`S${id}:`)))
    : null;
  if (!r) return null;
  const at = { index: r.index, entity: r.name, point: [0, 0, 0] as [number, number, number] };
  return { bodyId: r.sketch, kind: 'region', ...at, distancePx: 0 };
}

/** What a new revolve turns around, when its sketch says so (features/revolve-axis.ts). */
async function axisOf(
  wb: Workbench,
  sketch: SketchFeature,
  profile: readonly EntityRef[],
): Promise<EntityRef | null> {
  const axis = revolveAxis(
    sketch,
    profile.map((r) => r.name),
  );
  if (!axis || 'origin' in axis) return axis?.origin ?? null;
  const at = { index: 0, entity: axis.line, point: [0, 0, 0] as [number, number, number] };
  return wb.refFor({ bodyId: sketch.id, kind: 'sketchCurve', ...at, distancePx: 0 }, 'edge');
}

export async function startFeatureTool(wb: Workbench, tool: FeatureTool): Promise<void> {
  const part = wb.part;
  if (!part) return;
  const u = wb.ui.get();
  if (u.welcome) wb.patchUi({ welcome: false });
  if (u.measure?.active) wb.measure.stop();
  wb.pushPull.cancel();
  const copies = tool === 'mirror' || tool === 'linearPattern' || tool === 'circularPattern';
  const selected = u.featureId ? part.features.find((f) => f.id === u.featureId) : undefined;
  const sources = copies && selected && selected.type !== 'sketch' ? [selected.id] : [];
  let feature = newFeatureFor(tool, part, {
    bodyCount: wb.regen.get()?.result.bodies.length ?? 0,
    sources,
  });
  const steps = FEATURE_PICKS[tool];
  const first = steps[0];
  if (first && u.selection.length > 0) {
    const accepts = acceptsFor(first.path, feature);
    if (!accepts.features && u.selection.every((s) => accepts.kinds.includes(s.hit.kind))) {
      for (const s of u.selection) {
        const ref = s.ref ?? (await wb.refFor(s.hit, accepts.as));
        if (ref) feature = applyPick(feature, first.path, ref);
      }
    }
  }
  // The first field still empty (a pre-filled list field moves on to the next one).
  const filledFirst = first && !emptyField(feature, first.path);
  const next = steps.find((s, i) => (i > 0 || !filledFirst) && emptyField(feature, s.path));
  wb.patchUi({ lastTool: tool });
  wb.addFeature(feature, next?.path);
  if (tool === 'thread' && filledFirst) await wb.making.sizeThread();
}

export function cutSelection(wb: Workbench): Promise<void> {
  return wb.track(
    (async () => {
      const part = wb.part;
      const regions = wb.ui.get().selection.filter((s) => s.hit.kind === 'region');
      if (!part || regions.length === 0) return;
      const refs: EntityRef[] = [];
      for (const s of regions) {
        const ref = s.ref ?? (await wb.refFor(s.hit));
        if (ref) refs.push(ref);
      }
      if (refs.length) wb.addFeature(newCut(part, refs), '/profile');
    })(),
  );
}

export function bubbleAction(wb: Workbench, id: BubbleActionId): void {
  const hits = wb.ui.get().selection.map((s) => s.hit);
  // The bubble closes once an action is chosen; it may return on the next selection, not on its own.
  wb.patchUi({
    bubble: null,
    bubbleDismissed: wb.ui
      .get()
      .selection.map((s) => s.key)
      .join(','),
  });
  switch (id) {
    case 'sketch':
      wb.sketchTool();
      break;
    case 'cut':
      void wb.cutSelection();
      break;
    case 'measure':
      void wb.track(wb.measure.start(hits));
      break;
    case 'section': {
      const face = hits.find((h) => h.kind === 'face');
      if (face) wb.sectionFromFace(face);
      if (wb.review) wb.openSheet('section');
      else wb.revealInspector();
      break;
    }
    case 'fit':
      wb.viewport?.fitAll(true);
      break;
    case 'undo':
      wb.undo();
      break;
    case 'redo':
      wb.redo();
      break;
    default:
      void wb.track(wb.runTool(id));
  }
}
