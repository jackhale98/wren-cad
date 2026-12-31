/**
 * Balloons and the parts list on a drawing of an assembly (M6 6.6, ADR-118). A balloon names a
 * component and a place; its number is that of the component's row in the parts list, found with
 * every build. Each action here is one undo step.
 */

import type { Balloon, DrawingPartsList, Id, PartsListColumn, Vec2 } from '@wren-cad/contracts';
import { type PartsListRow, partsListRowOf } from '@wren-cad/document';
import {
  arrangeBalloons,
  type BalloonContext,
  componentBox,
  freeTablePlace,
  middleOf,
  type SheetObstacle,
  sheetObstacles,
} from '@wren-cad/drawing';
import { svgItems } from '@wren-cad/drawing/svg';
import type { SheetDrag, SheetPointer } from '@wren-cad/ui/drawing';
import { drawingDocument } from '../doc/drawing-support';
import type { DrawingController } from './controller';
import { host } from './host';
import { viewName } from './model';
import type { AssemblyBuilt } from './pipeline';
import { PREVIEW_NODE, previewDrag } from './preview-drag';

const DEFAULT_COLUMNS: readonly PartsListColumn[] = [
  'item',
  'quantity',
  'partNumber',
  'name',
  'material',
];

const same = (a: readonly Id[], b: readonly Id[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

const round = (v: Vec2): Vec2 => [Math.round(v[0] * 100) / 100, Math.round(v[1] * 100) / 100];

/** What is on the sheet besides the balloons `not` names: circles and obstacles to keep clear of. */
function around(b: AssemblyBuilt, sheetId: Id, not: ReadonlySet<Id> = new Set()) {
  const here = new Set(b.drawing.views.filter((v) => v.sheetId === sheetId).map((v) => v.id));
  const { frame, obstacles } = sheetObstacles({
    drawing: b.drawing,
    sheetId,
    views: b.build.views,
    tables: b.tableData,
  });
  const taken = b.build.balloons
    .filter((x) => here.has(x.viewId) && !x.suppressed && !not.has(x.balloonId))
    .map((x) => x.circle);
  return { frame, obstacles: obstacles as readonly SheetObstacle[], taken };
}

function add(c: DrawingController, balloons: Balloon[], label: string): boolean {
  const b = c.assemblyBuilt();
  if (!b || balloons.length === 0) return false;
  const ok = c.apply({ kind: 'addBalloons', drawingId: b.drawing.id, balloons }, label);
  c.commit();
  return ok;
}

export function updateBalloon(
  c: DrawingController,
  balloon: Balloon,
  label: string,
  key?: string,
): boolean {
  const d = c.drawing();
  if (!d) return false;
  return c.apply({ kind: 'updateBalloons', drawingId: d.id, balloons: [balloon] }, label, key);
}

export function removeBalloon(c: DrawingController, id: Id): boolean {
  const d = c.drawing();
  if (!d) return false;
  const ok = c.apply(
    { kind: 'removeBalloons', drawingId: d.id, balloonIds: [id] },
    'Delete balloon',
  );
  if (ok) c.select(null);
  return ok;
}

// ---------------------------------------------------------------------------------------------
// All at once
// ---------------------------------------------------------------------------------------------

const LIST = 3;
const itemsText = (rows: readonly PartsListRow[]): string => {
  const some = rows.slice(0, LIST).map((r) => `${r.item} (${r.name})`);
  const more = rows.length - some.length;
  return `${some.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

/** The view that "Balloon all" works on: the selected one, else the one that shows the most. */
function viewForAll(c: DrawingController, b: AssemblyBuilt): BalloonContext | undefined {
  const sheetId = c.sheet()?.id;
  const views = b.drawing.views.filter((v) => v.sheetId === sheetId);
  const selected = c.ui.get().selected;
  const { explodedViewOf } = drawingDocument();
  const order = [
    ...views.filter((v) => selected?.kind === 'view' && v.id === selected.id),
    ...views.filter((v) => explodedViewOf(b.drawing.views, v.id) !== undefined),
    ...views.filter((v) => v.kind === 'iso'),
    ...views.filter((v) => v.kind === 'base'),
    ...views,
  ];
  for (const v of order) {
    const ctx = b.build.balloonContext(v.id);
    if (ctx?.outlines) return ctx;
  }
  return undefined;
}

/** A balloon for every item of the parts list that has none on this sheet yet. */
export function balloonAll(c: DrawingController): void {
  const b = c.assemblyBuilt();
  const sheetId = c.sheet()?.id;
  if (!b || !sheetId) return;
  const ctx = viewForAll(c, b);
  if (!ctx) {
    c.toast('Add a view of the assembly first.');
    return;
  }
  const sheetOf = new Map(b.drawing.views.map((v) => [v.id, v.sheetId]));
  const has = new Set(
    (b.drawing.balloons ?? [])
      .filter((x) => sheetOf.get(x.viewId) === sheetId)
      .map((x) => partsListRowOf(b.rows, x.path)?.row.id),
  );
  const rows = b.rows.filter((r) => !has.has(r.id));
  if (rows.length === 0) {
    c.toast('Every item in the parts list has a balloon on this sheet.');
    return;
  }
  const viewId = ctx.view.view.id;
  const { balloons, notVisible } = arrangeBalloons({
    ctx,
    wanted: rows.map((r) => r.paths),
    ...around(b, sheetId),
  });
  const made = balloons.map((x) => ({
    id: host.ulid(),
    viewId,
    path: x.path,
    offset: round(x.offset),
  }));
  if (made.length > 0 && !add(c, made, 'Balloon all')) return;
  const hidden = notVisible.map((i) => rows[i] as PartsListRow);
  if (hidden.length > 0)
    c.toast(
      `Not visible in ${viewName(ctx.view.view)}, so without a balloon: ${itemsText(hidden)}`,
    );
}

/** Lays the balloons of a view out again around it. */
export function arrangeViewBalloons(c: DrawingController, viewId: Id): void {
  const b = c.assemblyBuilt();
  const ctx = b?.build.balloonContext(viewId);
  const own = (b?.drawing.balloons ?? []).filter((x) => x.viewId === viewId);
  if (!b || !ctx || own.length === 0) return;
  const { balloons } = arrangeBalloons({
    ctx,
    wanted: own.map((x) => [x.path]),
    ...around(b, ctx.view.view.sheetId, new Set(own.map((x) => x.id))),
  });
  const left = [...own];
  const next = balloons.flatMap((x) => {
    const i = left.findIndex((o) => same(o.path, x.path));
    const [mine] = i < 0 ? [] : left.splice(i, 1);
    return mine ? [{ ...mine, offset: round(x.offset) }] : [];
  });
  if (next.length === 0) return;
  c.apply({ kind: 'updateBalloons', drawingId: b.drawing.id, balloons: next }, 'Arrange balloons');
  c.commit();
}

// ---------------------------------------------------------------------------------------------
// One at a time
// ---------------------------------------------------------------------------------------------

/**
 * The Balloon tool on a line of `path` in a view: a click puts the circle where there is room, a
 * drag puts it where it ends. A component that has a balloon in this view already selects it.
 */
export function newBalloon(
  c: DrawingController,
  viewId: Id,
  path: readonly Id[],
  start: SheetPointer,
): SheetDrag {
  const b = c.assemblyBuilt();
  const ctx = b?.build.balloonContext(viewId);
  if (!b || !ctx) return {};
  const counted = partsListRowOf(b.rows, path)?.path;
  const box = counted && componentBox(counted, ctx);
  if (!counted || !box) {
    c.toast('That component is not in the parts list.');
    return {};
  }
  const there = c.drawing()?.balloons?.find((x) => x.viewId === viewId && same(x.path, counted));
  if (there) {
    c.select({ kind: 'balloon', id: there.id });
    c.toast('That component has a balloon in this view already.');
    return {};
  }
  const id = host.ulid();
  const middle = middleOf(box);
  const at = (p: Vec2): Balloon => ({
    id,
    viewId,
    path: counted,
    offset: round([p[0] - middle[0], p[1] - middle[1]]),
  });
  const put = (balloon: Balloon) => {
    if (add(c, [balloon], 'Add balloon')) c.select({ kind: 'balloon', id });
  };
  const drag = previewDrag(c, {}, (p) => preview(b, at(p.at), () => put(at(p.at))));
  return {
    ...drag,
    up(p, moved) {
      if (moved && Math.hypot(p.at[0] - start.at[0], p.at[1] - start.at[1]) > ctx.radius) {
        drag.up?.(p, true);
        return;
      }
      drag.cancel?.();
      const placed = arrangeBalloons({
        ctx,
        wanted: [[counted]],
        ...around(b, ctx.view.view.sheetId),
      }).balloons[0];
      put(placed ? { ...at(p.at), offset: round(placed.offset) } : at(p.at));
    },
  };
}

function preview(b: AssemblyBuilt, balloon: Balloon, commit: () => void) {
  const placed = b.build.relayoutBalloon(balloon);
  if (!placed) return null;
  const nodes = [PREVIEW_NODE(svgItems(placed.items, b.drawing.style))];
  return { frame: { nodes }, commit };
}

export function moveBalloon(c: DrawingController, id: Id, start: Vec2): SheetDrag {
  const b = c.assemblyBuilt();
  const own = b?.drawing.balloons?.find((x) => x.id === id);
  if (!b || !own) return {};
  const key = `drag:balloon:${id}`;
  return previewDrag(c, { hide: [`balloon:${id}`] }, (p) => {
    const offset = round([own.offset[0] + p.at[0] - start[0], own.offset[1] + p.at[1] - start[1]]);
    return preview(b, { ...own, offset }, () => {
      const cur = c.drawing()?.balloons?.find((x) => x.id === id);
      if (cur) updateBalloon(c, { ...cur, offset }, 'Move balloon', key);
    });
  });
}

/** One step with an arrow key; presses within a few seconds are one undo step. */
export function nudgeBalloon(c: DrawingController, id: Id, arrow: Vec2, big: boolean): boolean {
  const cur = c.drawing()?.balloons?.find((x) => x.id === id);
  if (!cur) return false;
  const step = big ? 5 : 1;
  const offset = round([cur.offset[0] + arrow[0] * step, cur.offset[1] + arrow[1] * step]);
  return updateBalloon(c, { ...cur, offset }, 'Move balloon', `nudge:balloon:${id}`);
}

// ---------------------------------------------------------------------------------------------
// Parts list
// ---------------------------------------------------------------------------------------------

/** Adds the parts list on top of the title block, or selects the one the sheet already has. */
export function addPartsList(c: DrawingController): boolean {
  const b = c.assemblyBuilt();
  const sheet = c.sheet();
  if (!b || !sheet) return false;
  const existing = c
    .drawing()
    ?.tables.find((t) => t.kind === 'partsList' && t.sheetId === sheet.id);
  if (existing) {
    c.select({ kind: 'table', id: existing.id });
    c.patch({ panel: 'inspector' });
    c.toast('This sheet already has the parts list.');
    return true;
  }
  const on = sheetObstacles({
    drawing: b.drawing,
    sheetId: sheet.id,
    views: b.build.views,
    tables: b.tableData,
  });
  const { titleBlock } = on;
  const table: DrawingPartsList = {
    id: host.ulid(),
    sheetId: sheet.id,
    kind: 'partsList',
    position: [titleBlock.max[0], titleBlock.max[1]],
    anchor: 'bottomRight',
    columns: [...DEFAULT_COLUMNS],
  };
  const data = b.tableData(table);
  const place = data
    ? freeTablePlace({
        drawing: b.drawing,
        table,
        data,
        sheet: on,
        circles: around(b, sheet.id).taken,
      })
    : table;
  if (place) Object.assign(table, { position: place.position, anchor: place.anchor });
  const ok = c.apply({ kind: 'addTable', drawingId: b.drawing.id, table }, 'Add parts list');
  if (ok && !place)
    c.toast('There is no free corner for the parts list: it covers something. Move it or a view.');
  if (ok) {
    c.select({ kind: 'table', id: table.id });
    c.patch({ panel: 'inspector' });
  }
  return ok;
}

/** What the parts list and the balloons count: one setting, so that they show the same numbers. */
export function setPartsListLevel(c: DrawingController, level: 'top' | 'parts'): void {
  const d = c.drawing();
  if (!d) return;
  c.apply(
    { kind: 'updateDrawing', drawingId: d.id, changes: { partsList: { level } } },
    'Change what the parts list counts',
  );
}
