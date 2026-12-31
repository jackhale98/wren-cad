/**
 * Regeneration to viewport: applying a regen result, the cached first frame, selection remapping, viewport attach and highlights.
 */

import type {
  CameraChange,
  EntityRef,
  Feature,
  HighlightItem,
  Id,
  MeshBuffers,
  RegenResult,
  TouchViewport,
  Vec3,
} from '@wren-cad/contracts';
import { entityRefs } from '@wren-cad/document';
import { REFERENCE_ENTITY } from '@wren-cad/viewport/ids';
import type { PartRecord } from '../doc/part-record';
import { attentionItems, attentionMarkers, partDiagonal } from '../model/attention';
import { explainStatus, followBlockedCauses } from '../model/explain';
import { type FaceInfo, faceInfo } from '../model/faces';
import { healsFrom } from '../model/heal';
import { isDrawnReference, isReferenceName } from '../model/reference-names';
import { hitKey, isReferenceHit, pickVertices, toHighlight, vertexAt } from '../selection/pick';
import { mergeIssueStatuses } from './config-model';
import type { RegenView, SelectionItem } from './state';
import { failBoot, mark, markOnce } from './timing';
import { rolledBackDocs } from './view-doc';
import type { Workbench } from './workbench';

export function onRegen(wb: Workbench, raw: RegenView): void {
  // A rolled-back view (Before, pick fields) that ended while it was regenerating: its result
  // belongs to a superseded request and must not replace the real statuses, result or selection.
  if (rolledBackDocs.has(raw.doc) && raw.doc !== wb.viewDoc()) return;
  // Errors the app can explain better (propagate: false naming its tangent edges, ADR-040).
  const current = wb.config.isCurrent(raw.doc);
  const explained = followBlockedCauses(raw.result.features.map((s) => explainStatus(raw.doc, s)));
  // M3.7: an override that no longer applies makes that feature "needs attention" here.
  const features = current
    ? mergeIssueStatuses(explained, wb.config.resolved().issues, wb.config.activeName)
    : explained;
  const outcome = features.some((s, i) => s !== raw.result.features[i])
    ? { ...raw, result: { ...raw.result, features } }
    : raw;
  // A rolled-back view (pick fields, Before) never replaces the real statuses.
  const rolledBack = wb.ui.get().picking !== null || wb.ui.get().before;
  if (current || !rolledBack) wb.publishStatuses(outcome.result.features);
  else if (outcome.result.trial) {
    // The feature being picked was tried on the model before it (ADR-121): its news is current.
    const tried = explainStatus(raw.doc, outcome.result.trial);
    wb.publishStatuses(
      wb.statuses.map((s) => (s.featureId === tried.featureId ? tried : s)),
      tried,
    );
  }
  if (current) {
    wb.heals = healsFrom(outcome.result.features);
    wb.healsFor = outcome.doc;
  }
  if (outcome.source === 'live') wb.partBuilt(outcome.result.partId);
  wb.regen.set(outcome);
  // Before shows other geometry: the selection waits for the real result.
  if (!wb.ui.get().before) wb.remapSelection(outcome.result);
  wb.syncViewport();
  wb.sketch?.onRegen(outcome.result);
  wb.keepInView(outcome);
  if (!wb.firstRendered && wb.viewport && outcome.source === 'live') {
    wb.firstRendered = true;
    void wb.viewport.nextFrame().then(() => mark('firstBodyMs'));
  }
  // The cache holds the tier's settled quality (phones: coarse; the fine pass never runs there).
  if (
    current &&
    outcome.source === 'live' &&
    (outcome.quality === 'fine' || outcome.quality === wb.policy.meshQuality)
  )
    wb.records.keep(outcome);
  wb.pushPull.onRegen();
  wb.measure.onRegen();
  wb.syncSection();
  if (current && outcome.source === 'live') {
    wb.config.onRegenResult(outcome.result.totalMs, outcome.result.cache.misses === 0);
    if (outcome.quality === wb.policy.meshQuality || outcome.quality === 'fine')
      wb.config.onSettled();
  }
}

/**
 * Mass properties fetched after the geometry (ADR-084, `RegenLoopOptions.onMass`): added to the
 * displayed live result when it still shows those shapes. Nothing else changes (no viewport sync:
 * the meshes are the same), so only the readouts that use them re-render.
 */
export function onMass(wb: Workbench, result: RegenResult): void {
  const view = wb.regen.get();
  if (view?.source !== 'live' || view.result.partId !== result.partId) return;
  // Settled even if some fetch failed: those bodies show no mass rather than "Calculating…".
  wb.massSettledRevision = result.revision;
  const byShape = new Map(result.bodies.map((b) => [b.shape, b.massProperties] as const));
  let changed = false;
  const bodies = view.result.bodies.map((b) => {
    const mp = b.massProperties ? undefined : byShape.get(b.shape);
    if (!mp) return b;
    changed = true;
    return { ...b, massProperties: mp };
  });
  wb.regen.set({ ...view, result: { ...view.result, ...(changed ? { bodies } : {}) } });
}

export function keepInView(wb: Workbench, view: RegenView): void {
  const v = wb.viewport;
  if (!v || !wb.fitPending || wb.ui.get().sketch) return;
  const bodies = view.result.bodies;
  if (bodies.length === 0) return;
  wb.fitPending = false;
  // A new part keeps the view its sketch was drawn in, unless none of the body shows in it.
  const shows = bodies.some((b) => {
    const { min, max } = b.mesh.bbox;
    const mid = min.map((lo, i) => (lo + (max[i] as number)) / 2) as [number, number, number];
    if (v.worldToScreen(mid).visible) return true;
    for (const x of [min[0], max[0]])
      for (const y of [min[1], max[1]])
        for (const z of [min[2], max[2]]) if (v.worldToScreen([x, y, z]).visible) return true;
    return false;
  });
  if (wb.fitOnFirstGeometry || !shows) v.fitAll(false);
}

/**
 * Shows the open part from its cached shape until the live regen replaces it (PLAN §4), at once
 * when the shape is in memory. A part with nothing cached needs the kernel, which phones have not
 * started yet.
 */
export async function showCached(wb: Workbench): Promise<void> {
  const doc = wb.doc;
  const part = wb.part;
  if (part) {
    let record = wb.records.recall(doc, part.id);
    if (!record) {
      record = await wb.records.read(doc, part.id);
      if (wb.part?.id !== part.id) return; // another part was opened, which looks after itself
      // Edited meanwhile: what was read is not what the part is now.
      if (record && wb.doc !== doc && wb.records.recall(wb.doc, part.id) !== record) record = null;
    }
    if (record) drawCached(wb, part.id, record);
  }
  wb.kernelIfNothingCached();
}

function drawCached(wb: Workbench, partId: Id, record: PartRecord): void {
  const current = wb.regen.get();
  // Never replace live geometry of this very part (only a previous document's, or nothing).
  if (current?.source === 'live' && current.result.partId === partId) return;
  const view: RegenView = {
    source: 'cache',
    quality: 'fine',
    doc: wb.doc,
    result: {
      partId,
      revision: -1,
      features: [],
      bodies: record.bodies.map((b) => ({ ...b, shape: 0 })),
      sketches: record.sketches,
      totalMs: 0,
      cache: { hits: 0, misses: 0 },
    },
  };
  wb.regen.set(view);
  wb.syncViewport();
  wb.keepInView(view);
  wb.markCachedFrame();
}

export function markCachedFrame(wb: Workbench): void {
  const v = wb.viewport;
  if (!v || wb.regen.get()?.source !== 'cache' || !wb.regen.get()?.result.bodies.length) return;
  void v.nextFrame().then(() => {
    if (wb.regen.get()?.source === 'cache') markOnce('cachedBodyMs');
  });
}

export function remapSelection(wb: Workbench, result: RegenResult): void {
  const u = wb.ui.get();
  const selection = u.selection.flatMap((s): SelectionItem[] => {
    const k = s.hit.kind;
    // Reference geometry (ADR-093) has no mesh index: it stays while it is still drawn.
    if (isReferenceHit(s.hit)) {
      return isDrawnReference(s.hit.bodyId, result.references, wb.originApplied) ? [s] : [];
    }
    if ((k !== 'face' && k !== 'edge' && k !== 'vertex') || !s.ref) return [s];
    const body = result.bodies.find((b) => b.id === s.hit.bodyId);
    const names =
      k === 'face' ? body?.mesh.faceNames : k === 'edge' ? body?.mesh.edgeNames : undefined;
    // Vertices have no names in the mesh: re-find them by position (dropped if they moved).
    const i =
      k === 'vertex'
        ? vertexAt(pickVertices(body?.mesh), s.hit.point)
        : s.ref && names
          ? names.indexOf(s.ref.name)
          : -1;
    if (i < 0) return [];
    const hit = { ...s.hit, index: i };
    return [{ ...s, hit, key: hitKey(hit) }];
  });
  wb.patchUi({ selection, hover: null });
}

/** 3D mouse device layer: loaded after the first paint, only where WebHID exists (route budget). */
function startMotionDevice(wb: Workbench): void {
  if ('hid' in navigator) {
    setTimeout(() => void import('./motion-device').then((m) => m.startMotionDevice(wb)), 1500);
  }
}

export function attachViewport(
  wb: Workbench,
  viewport: TouchViewport,
  canvas: HTMLCanvasElement,
): void {
  markOnce('viewportReadyMs');
  wb.viewport = viewport;
  wb.canvas = canvas;
  const host = canvas.parentElement ?? canvas;
  wb.cleanup.push(
    wb.listen(host, 'pointermove', (e) => wb.onPointerMove(e as PointerEvent)),
    wb.listen(host, 'pointerdown', (e) => wb.onPointerDown(e as PointerEvent), true),
    // Pencil presses anywhere (tool buttons too) mark the Pencil as in use; never handled here.
    wb.listen(
      host.ownerDocument,
      'pointerdown',
      (e) => {
        if ((e as PointerEvent).pointerType === 'pen') wb.lastPenAt = performance.now();
      },
      true,
    ),
    wb.listen(host, 'pointerup', (e) => wb.onPointerUp(e as PointerEvent), true),
    wb.listen(host, 'pointercancel', (e) => wb.onPointerCancel(e as PointerEvent), true),
    wb.listen(host, 'pointerleave', () => {
      wb.forgetPick();
      wb.setHover(null);
    }),
    wb.listen(host, 'dblclick', (e) => wb.sketch?.onDoubleClick(e as MouseEvent), true),
    wb.listen(host, 'dragover', (e) => wb.onDragOver(e as DragEvent)),
    wb.listen(host, 'drop', (e) => void wb.onDrop(e as DragEvent)),
    // The app decides what discrete gestures mean (PLAN §9.3); the viewport keeps navigation.
    viewport.onGesture((g) => wb.onGesture(g)),
    viewport.onCamera((c) => wb.onCamera(c)),
  );
  viewport.setNavigation(wb.input.get().navigation);
  startMotionDevice(wb); // 3D mouse: loads when idle, only where WebHID exists
  // Touch hardware (policy): the Pencil draws or selects and never orbits; fingers keep navigating, and
  // touch taps right after a pen contact are palm rejected.
  if (wb.policy.penDraws) viewport.setInputPolicy({ penDraws: true });
  wb.syncViewport();
  wb.assembly?.attachViewport();
  wb.syncSection();
  const view = wb.regen.get();
  if (view) wb.keepInView(view);
  if (view?.source === 'live' && !wb.firstRendered) {
    wb.firstRendered = true;
    void viewport.nextFrame().then(() => mark('firstBodyMs'));
  }
  wb.markCachedFrame();
  wb.markViewerShown();
}

export function onCamera(wb: Workbench, c: CameraChange): void {
  wb.cameraTick.set((n) => n + 1);
  wb.sectionTool.onCamera();
  const cur = wb.camera.get();
  if (c.moving !== cur.moving)
    wb.camera.set({ moving: c.moving, rest: c.moving ? cur.rest : cur.rest + 1 });
}

export function project(wb: Workbench, p: Vec3): { x: number; y: number } | null {
  const s = wb.viewport?.worldToScreen(p);
  return s?.visible ? { x: s.x, y: s.y } : null;
}

export function face(wb: Workbench, bodyId: string, index: number): FaceInfo | null {
  const mesh = wb.regen.get()?.result.bodies.find((b) => b.id === bodyId)?.mesh;
  if (!mesh) return null;
  let m = wb.faceCache.get(mesh);
  if (!m) {
    m = new Map();
    wb.faceCache.set(mesh, m);
  }
  if (!m.has(index)) m.set(index, faceInfo(mesh, index));
  return m.get(index) ?? null;
}

export function onDragOver(_wb: Workbench, e: DragEvent): void {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault(); // allow the drop
  e.dataTransfer.dropEffect = 'copy';
}

export async function onDrop(wb: Workbench, e: DragEvent): Promise<void> {
  const list = [...(e.dataTransfer?.files ?? [])];
  if (list.length === 0) return;
  e.preventDefault();
  const files = await Promise.all(
    list.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
  );
  const project = files.find((f) => /\.(wrencad|whittle)$/i.test(f.name));
  if (project) await wb.openBytes(project.name, project.bytes);
  else await wb.importFiles(files, 'current');
}

export function viewportFailed(_wb: Workbench, message: string): void {
  failBoot(`viewport: ${message}`);
}

export function bodyColor(wb: Workbench): string | undefined {
  const part = wb.part;
  return part?.color ?? part?.material?.appearance ?? undefined;
}

export function syncViewport(wb: Workbench): void {
  const v = wb.viewport;
  const view = wb.regen.get();
  if (!v || !view) return;
  const { result } = view;
  const color = wb.bodyColor();
  const visible = wb.partVisible(result.partId);
  const next = new Set<string>();
  for (const b of result.bodies) {
    v.setBody(b.id, b.mesh, { ...(color ? { color } : {}), visible });
    next.add(b.id);
  }
  for (const id of wb.shownBodies) if (!next.has(id)) v.removeBody(id);
  wb.shownBodies = next;

  // Ghosts: the last good shape of a body that is missing because its feature fails (ADR-120),
  // named by the chip in ViewportOverlays.
  const ghosts = new Map<string, MeshBuffers>();
  if (visible) for (const g of result.ghosts ?? []) ghosts.set(g.id, g.mesh);
  for (const id of wb.ghosts) if (!ghosts.has(id)) v.setGhost(id, null);
  for (const [id, mesh] of ghosts) v.setGhost(id, mesh);
  wb.ghosts = new Set(ghosts.keys());
  wb.syncGridStep();
  wb.syncAttentionMarkers();
  wb.refreshSketchVisibility();
  wb.pushHighlights();
  // After the bodies are in: the tint follows this very result (same frame).
  wb.changePreview.sync();
}

export function syncAttentionMarkers(wb: Workbench): void {
  const v = wb.viewport;
  if (!v) return;
  const items = attentionItems(wb.treeStatuses.get());
  const size = Math.max(partDiagonal(wb.regen.get()?.result) * 0.05, 0.5);
  const next = new Map<string, ReturnType<typeof attentionMarkers>>();
  for (const it of items) {
    // The stored fingerprint, else the engine's last known location of the reference.
    const { ref, lastKnown } = it.unresolved;
    const markers = attentionMarkers(
      ref.fingerprint || !lastKnown ? ref : { ...ref, fingerprint: lastKnown },
      size,
    );
    if (markers) next.set(`attention:${it.featureId}:${it.unresolved.path}`, markers);
  }
  for (const id of wb.markers) if (!next.has(id)) v.setMarkers(id, null);
  for (const [id, markers] of next) v.setMarkers(id, markers);
  wb.markers = new Set(next.keys());
}

export function pushHighlights(wb: Workbench): void {
  const v = wb.viewport;
  if (!v) return;
  if (wb.assembly) return void wb.assembly.pushHighlights();
  const u = wb.ui.get();
  if (u.sketch) {
    wb.sketch?.pushHighlights();
    return;
  }
  // Before shows other geometry: the picks' indices would land on the wrong faces.
  if (u.before) {
    v.setHighlights({ selected: [], preselected: [] });
    return;
  }
  const view = wb.regen.get();
  const fix = (h: HighlightItem): HighlightItem => {
    if (h.kind !== 'region' || !view) return h;
    const s = view.result.sketches.find((x) => x.featureId === h.bodyId);
    const i = s?.regions.findIndex((r) => r.name === h.entity) ?? -1;
    return i >= 0 ? { ...h, index: i } : h;
  };
  const selected = u.selection.map((s) => fix(toHighlight(s.hit)));
  // Measure picks are highlighted like a selection.
  for (const p of u.measure?.picks ?? [])
    if ('bodyId' in p.target)
      selected.push({ bodyId: p.target.bodyId, kind: p.target.kind, index: p.target.index });
  // Refs of the feature being edited show as selected too.
  const editing = u.featureId ? wb.part?.features.find((f) => f.id === u.featureId) : null;
  if (editing && view) selected.push(...wb.highlightsForRefs(editing, view.result));
  const pointed =
    editing && view && u.pointedRef ? highlightsOf([u.pointedRef], view.result, editing.id) : [];
  v.setHighlights({
    selected,
    preselected: [...pointed, ...(u.hover ? [fix(toHighlight(u.hover))] : [])],
  });
}

export function highlightsForRefs(
  _wb: Workbench,
  f: Feature,
  result: RegenResult,
): HighlightItem[] {
  // Every reference of the feature (M3 features too), except its sketch plane.
  return f.type === 'sketch' ? [] : highlightsOf(entityRefs(f), result);
}

/**
 * Where references are in the view. An edge that `madeInto` rounded or cut away is not there any
 * more: the faces that feature made of it are.
 */
function highlightsOf(
  refs: readonly EntityRef[],
  result: RegenResult,
  madeInto?: Id,
): HighlightItem[] {
  const out: HighlightItem[] = [];
  for (const ref of refs) {
    // Reference geometry (ADR-093): plane / axis / point features and, while shown, the origin ones.
    if (isReferenceName(ref.name)) {
      if (isDrawnReference(ref.name, result.references, true)) {
        out.push({
          bodyId: ref.name,
          kind: ref.kind as 'face',
          index: 0,
          entity: REFERENCE_ENTITY,
        });
      }
      continue;
    }
    if (ref.kind === 'region') {
      for (const s of result.sketches) {
        const i = s.regions.findIndex((r) => r.name === ref.name);
        if (i >= 0) out.push({ bodyId: s.featureId, kind: 'region', index: i, entity: ref.name });
      }
    } else if (ref.kind === 'edge') {
      for (const b of result.bodies) {
        const i = b.mesh.edgeNames.indexOf(ref.name);
        if (i >= 0) out.push({ bodyId: b.id, kind: 'edge', index: i });
        else if (madeInto !== undefined)
          b.mesh.faceNames.forEach((name, index) => {
            if (name.startsWith(`F${madeInto}:`) && name.includes(ref.name))
              out.push({ bodyId: b.id, kind: 'face', index });
          });
      }
    } else if (ref.kind === 'face') {
      for (const b of result.bodies) {
        const i = b.mesh.faceNames.indexOf(ref.name);
        if (i >= 0) out.push({ bodyId: b.id, kind: 'face', index: i });
      }
    }
  }
  return out;
}
