/**
 * View operations of the drawing route: each is one document command (one undo step) built from
 * the current build's solved views. Placement follows the sheet's free space and the drawing's
 * projection; nothing here guesses a reference.
 */

import type {
  AnchoredPoint,
  BaseView,
  DetailView,
  DrawingView,
  Id,
  IsoCorner,
  IsoView,
  ProjectedView,
  SectionView,
  Sheet,
  Vec2,
} from '@wren-cad/contracts';
import {
  alignedDirection,
  isoFrame,
  orientationFrame,
  primitiveBox,
  projectBounds,
  projectToView,
  SIDE_VECTORS,
  type SolvedView,
  sideFrame,
  type ViewSide,
  viewOutline,
} from '@wren-cad/drawing';
import type { DrawingController } from './controller';
import { host } from './host';
import {
  alignedDistance,
  detailScale,
  findSpot,
  frameRects,
  freeSpot,
  lettersInUse,
  nextLetter,
  overlaps,
  type Rect,
  ratioExpr,
  rectOf,
  sideForDirection,
  usableArea,
  within,
} from './model';
import type { Built } from './pipeline';

type NamedBase = Extract<BaseView['orientation'], { kind: 'named' }>['name'];

function solved(c: DrawingController, id: Id): SolvedView | undefined {
  const s = c.built()?.build.views.get(id);
  return s?.ok ? s : undefined;
}

/**
 * What is on the sheet already (sheet mm): the views with their labels, the annotations, balloons,
 * tables, notes and cut lines. `except`: views whose own outline does not count.
 */
function takenRects(c: DrawingController, sheetId: Id, except: ReadonlySet<Id> = NONE): Rect[] {
  const b = c.built();
  if (!b) return [];
  const out: Rect[] = [];
  for (const v of b.drawing.views) {
    if (v.sheetId !== sheetId || except.has(v.id)) continue;
    const s = b.build.views.get(v.id);
    if (s?.ok) out.push(viewOutline(s));
  }
  const groups = new Map<string, Rect>();
  const items = b.build.sheets.find((s) => s.sheetId === sheetId)?.list.items ?? [];
  for (const item of items) {
    const s = item.source;
    const key =
      s?.kind === 'placement'
        ? s.placementId
        : s?.kind === 'balloon'
          ? s.balloonId
          : s?.kind === 'table'
            ? s.tableId
            : s?.kind === 'note'
              ? s.noteId
              : s?.kind === 'view' && !except.has(s.viewId) && (item.kind === 'text' || s.on)
                ? `${s.viewId}:${s.on ?? 'label'}:${item.kind === 'text' ? item.at.join() : ''}`
                : undefined;
    const box = key === undefined ? null : primitiveBox(item);
    if (key === undefined || !box) continue;
    const g = groups.get(key);
    groups.set(
      key,
      g
        ? {
            min: [Math.min(g.min[0], box.min[0]), Math.min(g.min[1], box.min[1])],
            max: [Math.max(g.max[0], box.max[0]), Math.max(g.max[1], box.max[1])],
          }
        : box,
    );
  }
  return [...out, ...groups.values()];
}

const NONE: ReadonlySet<Id> = new Set();

function areaOf(c: DrawingController, sheet: Sheet): Rect {
  const b = c.built() as Built;
  return usableArea(sheet.format, b.drawing.template);
}

const frameArea = (sheet: Sheet, b: Built): Rect =>
  frameRects(sheet.format, b.drawing.template).area;
const titleBlockRect = (sheet: Sheet, b: Built): Rect =>
  frameRects(sheet.format, b.drawing.template).titleBlock;

/**
 * A free place for something `w × h`: one of `prefer`, else above the title block, else anywhere in
 * the frame.
 */
function spotFor(
  c: DrawingController,
  sheet: Sheet,
  w: number,
  h: number,
  prefer: Vec2[] = [],
): Vec2 {
  const b = c.built() as Built;
  const taken = takenRects(c, sheet.id);
  const above = findSpot(taken, w, h, areaOf(c, sheet), prefer);
  if (above) return above;
  const { area, titleBlock } = frameRects(sheet.format, b.drawing.template);
  return findSpot([...taken, titleBlock], w, h, area) ?? freeSpot([titleBlock], w, h, area, prefer);
}

/** Size (sheet mm) of a new view seen along `frame` at `scale`. */
function sizeOf(
  b: Built,
  view: DrawingView,
  frame: SolvedView['frame'],
  scale: number,
): { w: number; h: number } {
  const p = projectBounds(frame, b.boundsOf(view));
  return { w: (p.max[0] - p.min[0]) * scale, h: (p.max[1] - p.min[1]) * scale };
}

export function sheetScale(c: DrawingController, sheet: Sheet): number {
  const b = c.built();
  const v = b?.evalLength(sheet.scale);
  return v !== undefined && v > 0 ? v : 1;
}

/** Adds a base view of one of the six standard orientations on the current sheet. */
export function addBaseView(c: DrawingController, name: NamedBase): Id | null {
  const b = c.built();
  const sheet = c.sheet();
  if (!b || !sheet) return null;
  const frame = orientationFrame({ kind: 'named', name });
  const scale = sheetScale(c, sheet);
  const area = areaOf(c, sheet);
  const centre: Vec2 = [(area.min[0] + area.max[0]) / 2, (area.min[1] + area.max[1]) / 2];
  const id = host.ulid();
  const view: BaseView = {
    id,
    sheetId: sheet.id,
    kind: 'base',
    orientation: { kind: 'named', name },
    layout: { kind: 'free', position: centre },
  };
  const { w, h } = sizeOf(b, view, frame, scale);
  view.layout.position = spotFor(c, sheet, w, h, [centre]);
  if (!c.apply({ kind: 'addView', drawingId: b.drawing.id, view }, `Add ${name} view`)) return null;
  c.select({ kind: 'view', id });
  return id;
}

/** Adds a view of `parent` seen from `from`, aligned on the projection axis. */
export function addProjectedView(
  c: DrawingController,
  parentId: Id,
  from: ViewSide,
  dragged: number | null = null,
): Id | null {
  const b = c.built();
  const parent = solved(c, parentId);
  if (!b || !parent) return null;
  const view = projectedView(b, parent, from, dragged);
  if (!c.apply({ kind: 'addView', drawingId: b.drawing.id, view }, `Add ${from} view`)) return null;
  c.select({ kind: 'view', id: view.id });
  return view.id;
}

function projectedView(
  b: Built,
  parent: SolvedView,
  from: ViewSide,
  dragged: number | null,
): ProjectedView {
  const view: ProjectedView = {
    id: host.ulid(),
    sheetId: parent.view.sheetId,
    kind: 'projected',
    parentId: parent.view.id,
    from,
    layout: { kind: 'aligned', distance: 0 },
  };
  const distance = alignedDistance(parent, from, b.boundsOf(view), b.drawing.projection, dragged);
  return { ...view, layout: { kind: 'aligned', distance } };
}

/** The standard top and side views of a base view, aligned to it. */
export function addStandardViews(c: DrawingController, parentId: Id): void {
  const b = c.built();
  const parent = solved(c, parentId);
  if (!b || !parent) return;
  const existing = new Set(
    b.drawing.views.flatMap((v) =>
      v.kind === 'projected' && v.parentId === parentId ? [v.from] : [],
    ),
  );
  const key = `views:std:${host.ulid()}`;
  // The top view goes where the projection puts it (below in first angle, above in third); the
  // side view is the one that lands to the right of the base.
  const side = sideForDirection([1, 0], b.drawing.projection);
  const list = (['top', side] as ViewSide[]).filter((s) => !existing.has(s));
  for (const from of list) {
    const view = projectedView(b, parent, from, null);
    c.apply({ kind: 'addView', drawingId: b.drawing.id, view }, 'Add standard views', key);
  }
  c.commit();
}

/** An isometric view of the sheet's first base view (or `parentId`), in free space. */
export function addIsoView(
  c: DrawingController,
  parentId?: Id,
  corner: IsoCorner = 'topRight',
): Id | null {
  const b = c.built();
  const sheet = c.sheet();
  if (!b || !sheet) return null;
  const parent =
    (parentId && solved(c, parentId)) ||
    b.drawing.views
      .filter((v) => v.sheetId === sheet.id && v.kind === 'base')
      .map((v) => solved(c, v.id))
      .find(Boolean);
  if (!parent) {
    c.toast('Add a base view first: an isometric view is derived from one.', 'error');
    return null;
  }
  const id = host.ulid();
  const view: IsoView = {
    id,
    sheetId: sheet.id,
    kind: 'iso',
    parentId: parent.view.id,
    corner,
    layout: { kind: 'free', position: [0, 0] },
  };
  // Size it from the same frames the solver will use: probe with a trial placement.
  const area = areaOf(c, sheet);
  const scale = sheetScale(c, sheet);
  const trial = sizeOf(b, view, isoFrame(parent.frame, corner), scale);
  const at = spotFor(c, sheet, trial.w, trial.h, [
    [area.max[0] - trial.w / 2 - 5, area.max[1] - trial.h / 2 - 5],
  ]);
  view.layout = { kind: 'free', position: at };
  if (!c.apply({ kind: 'addView', drawingId: b.drawing.id, view }, 'Add isometric view'))
    return null;
  c.select({ kind: 'view', id });
  return id;
}

/**
 * Where a section's vertices are in its parent's view plane (part mm); `null` for one that follows
 * something that is gone.
 */
export function cutPositionsOf(b: Built, view: SectionView): (Vec2 | null)[] {
  const s = b.build.views.get(view.id);
  const parent = b.build.views.get(view.parentId);
  return view.cut.map((p, i) => {
    if (p.kind === 'free') return p.at;
    const at = s?.ok && parent?.ok ? s.section?.cut[i] : undefined;
    return at && parent?.ok ? projectToView(parent.frame, at) : null;
  });
}

/** Room between a view and one in line with it, and the step it is moved out by, sheet mm. */
const GAP = 25;
const STEP = 5;

/** The distance at which `view`, seen from `side` of its parent, is in line with it and in the clear. */
function clearDistance(
  c: DrawingController,
  parent: SolvedView,
  view: DrawingView,
  side: Vec2,
): { distance: number; fits: boolean } {
  const b = c.built() as Built;
  const sheet = b.drawing.sheets.find((s) => s.id === parent.view.sheetId) as Sheet;
  const dir = alignedDirection(side, b.drawing.projection);
  const { w, h } = sizeOf(b, view, sideFrame(parent.frame, side), parent.scale);
  const o = viewOutline(parent);
  const reach = (x: number, y: number) => (Math.abs(dir[0]) * x + Math.abs(dir[1]) * y) / 2;
  const least = reach(o.max[0] - o.min[0], o.max[1] - o.min[1]) + reach(w, h) + GAP;
  const area = frameArea(sheet, b);
  const taken = [...takenRects(c, sheet.id, new Set([view.id])), titleBlockRect(sheet, b)];
  // The view's own label stands above or below it.
  const label = 2.5 * b.drawing.style.text.viewLabel;
  const size = Math.hypot(area.max[0] - area.min[0], area.max[1] - area.min[1]);
  for (let d = least; d < size; d += STEP) {
    const at: Vec2 = [parent.position[0] + dir[0] * d, parent.position[1] + dir[1] * d];
    const r = rectOf(at, w, h + 2 * label);
    if (!within(r, area)) break;
    if (!taken.some((t) => overlaps(r, t, 4))) return { distance: d, fits: true };
  }
  return { distance: least, fits: false };
}

/**
 * A section of `parentId` along a cut line in the parent's view plane. It is put in line with its
 * parent, on the side the projection method gives it. Without room there, it looks the other way if
 * that side has room, and else it stands in a free spot. `look`: the side of the line's direction.
 */
export function addSection(
  c: DrawingController,
  parentId: Id,
  cut: AnchoredPoint[],
  look: 'left' | 'right' = 'left',
): Id | null {
  const b = c.built();
  const parent = solved(c, parentId);
  if (!b || !parent || cut.length < 2) return null;
  const id = host.ulid();
  const view: SectionView = {
    id,
    sheetId: parent.view.sheetId,
    kind: 'section',
    parentId,
    letter: nextLetter(lettersInUse(b)),
    cut,
    look,
    layout: { kind: 'aligned', distance: 0 },
  };
  const centres = b.projections.get(parentId)?.curves ?? [];
  const [p0, p1] = cut.map((p): Vec2 => {
    if (p.kind === 'free') return p.at;
    const on = centres.find((k) => k.name === p.ref.name && k.curve.kind === 'arc')?.curve;
    const at: Vec2 = on?.kind === 'arc' ? on.center : [0, 0];
    return [at[0] + (p.offset?.[0] ?? 0), at[1] + (p.offset?.[1] ?? 0)];
  }) as [Vec2, Vec2];
  const l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
  const left: Vec2 = [-(p1[1] - p0[1]) / l, (p1[0] - p0[0]) / l];
  // The viewer stands on the side away from where the section looks.
  const sideOf = (k: 'left' | 'right'): Vec2 =>
    k === 'left' ? [0 - left[0], 0 - left[1]] : [left[0], left[1]];
  let room = clearDistance(c, parent, view, sideOf(look));
  if (!room.fits) {
    const other = look === 'left' ? 'right' : 'left';
    const there = clearDistance(c, parent, view, sideOf(other));
    if (there.fits) {
      view.look = other;
      room = there;
    }
  }
  view.layout = { kind: 'aligned', distance: room.distance };
  if (!room.fits) {
    const sheet = b.drawing.sheets.find((s) => s.id === parent.view.sheetId) as Sheet;
    const { w, h } = sizeOf(b, view, sideFrame(parent.frame, sideOf(look)), parent.scale);
    view.layout = { kind: 'free', position: spotFor(c, sheet, w, h) };
  }
  if (!c.apply({ kind: 'addView', drawingId: b.drawing.id, view }, 'Add section view')) return null;
  if (!room.fits)
    c.toast('There is no room in line with the view it is cut from, so it stands in a free spot.');
  c.select({ kind: 'view', id });
  return id;
}

/** Whether a view can be put in line with its parent. */
export const canAlign = (view: DrawingView): view is ProjectedView | SectionView =>
  view.kind === 'projected' || view.kind === 'section';

/** Takes a view out of line with its parent, where it is; or puts it back in line. */
export function setAligned(c: DrawingController, id: Id, aligned: boolean): boolean {
  const b = c.built();
  const view = c.view(id);
  const s = solved(c, id);
  if (!b || !view || !canAlign(view) || !s?.side) return false;
  if (!aligned) {
    const next = { ...view, layout: { kind: 'free' as const, position: s.position } };
    return updateView(c, next, 'Break alignment');
  }
  const parent = solved(c, view.parentId);
  if (!parent) return false;
  const dir = alignedDirection(s.side, b.drawing.projection);
  const along =
    (s.position[0] - parent.position[0]) * dir[0] + (s.position[1] - parent.position[1]) * dir[1];
  const { distance } = clearDistance(c, parent, view, s.side);
  const next = {
    ...view,
    layout: { kind: 'aligned' as const, distance: Math.max(along, distance) },
  };
  return updateView(c, next, 'Align view');
}

/** The section looks the other way; in line with its parent, it moves to the other side of it. */
export function flipSection(c: DrawingController, id: Id): boolean {
  const view = c.view(id);
  const s = solved(c, id);
  const parent = view?.kind === 'section' ? solved(c, view.parentId) : undefined;
  if (view?.kind !== 'section') return false;
  const next: SectionView = { ...view, look: view.look === 'left' ? 'right' : 'left' };
  if (view.layout.kind === 'aligned' && s?.side && parent) {
    const { distance } = clearDistance(c, parent, next, [0 - s.side[0], 0 - s.side[1]]);
    next.layout = { kind: 'aligned', distance };
  }
  return updateView(c, next, 'Flip section');
}

/** A detail of a circle (view-plane centre and radius, part mm) of `parentId`. */
export function addDetail(
  c: DrawingController,
  parentId: Id,
  centre: Vec2,
  radius: number,
): Id | null {
  const b = c.built();
  const parent = solved(c, parentId);
  if (!b || !parent || !(radius > 0)) return null;
  const scale = detailScale(radius, parent.scale);
  const d = 2 * radius * scale;
  const sheet = b.drawing.sheets.find((s) => s.id === parent.view.sheetId) as Sheet;
  const o = viewOutline(parent);
  const at = spotFor(c, sheet, d, d, [
    [o.max[0] + d / 2 + 20, parent.position[1]],
    [parent.position[0], o.min[1] - d / 2 - 20],
  ]);
  const id = host.ulid();
  const view: DetailView = {
    id,
    sheetId: parent.view.sheetId,
    kind: 'detail',
    parentId,
    letter: nextLetter(lettersInUse(b)),
    center: { kind: 'free', at: centre },
    radius,
    scale: ratioExpr(scale),
    layout: { kind: 'free', position: at },
  };
  if (!c.apply({ kind: 'addView', drawingId: b.drawing.id, view }, 'Add detail view')) return null;
  c.select({ kind: 'view', id });
  return id;
}

/** Replaces a view (move, scale, display …); drags share `key` and are committed on release. */
export function updateView(
  c: DrawingController,
  view: DrawingView,
  label: string,
  key?: string,
): boolean {
  const b = c.built();
  if (!b) return false;
  return c.apply({ kind: 'updateView', drawingId: b.drawing.id, view }, label, key);
}

/** Deletes a view; views derived from it go too, unless `detach` keeps them as base views. */
export function removeView(
  c: DrawingController,
  id: Id,
  dependents: 'remove' | 'detach' = 'remove',
): boolean {
  const b = c.built();
  if (!b) return false;
  const ok = c.apply(
    { kind: 'removeViews', drawingId: b.drawing.id, viewIds: [id], dependents },
    'Delete view',
  );
  if (ok) c.select(null);
  return ok;
}

/** The views directly derived from `id`. */
export function childrenOf(b: Built, id: Id): DrawingView[] {
  return b.drawing.views.filter((v) => 'parentId' in v && v.parentId === id);
}

export { SIDE_VECTORS, sideFrame };

/** Leaves a component whole in the drawing's sections, or cuts it again. */
export function setWhole(c: DrawingController, path: readonly Id[], whole: boolean): void {
  const d = c.drawing();
  if (d?.subject.kind !== 'assembly') return;
  const others = (d.uncut ?? []).filter((p) => p.join('/') !== path.join('/'));
  const uncut = whole ? [...others, [...path]] : others;
  const label = whole ? 'Do not section a component' : 'Section a component';
  c.apply({ kind: 'updateDrawing', drawingId: d.id, changes: { uncut } }, label);
}
