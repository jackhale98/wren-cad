/**
 * Room for an annotation: of the places it could stand, the one where it is easiest to read. Each
 * place is laid out as it would be drawn and compared with what is on the sheet: its text keeps
 * clear of other text, lines, tables, the title block and the frame, and its leader of text and of
 * lines it has nothing to do with. Import and the drawing tools share it.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type {
  AnnotationPlacement,
  Drawing,
  DrawingTable,
  Id,
  Vec2,
  ViewProjection,
} from '@wren-cad/contracts';
import type { DisplayItem } from '../annotation/display';
import { flattenPrimitive } from '../annotation/flatten';
import { type Box2, boxOf } from '../annotation/geom';
import { type TableData, viewItems } from '../sheet/compose';
import { boxesOverlap, segmentHitsBox, sheetObstacles, textBox } from '../sheet/obstacles';
import type { TemplateLayout } from '../template';
import type { ViewSolution } from '../view/solve';
import type { PlacedAnnotation } from './layout';

type Layout = AnnotationPlacement['layout'];
type Segment = readonly [Vec2, Vec2];

/** What is on a sheet, for telling what an annotation would cover. */
export interface Ink {
  /** Text, tables, the title block. */
  boxes: Box2[];
  /** Outlines, dimension and leader lines, cut lines. */
  lines: Segment[];
  /** Centre lines and hatching: text over them is still text, but better beside them. */
  faint: Segment[];
  /** The outlines of the views. */
  views: Box2[];
  frame: Box2;
}

const FAINT = new Set(['hatch', 'center', 'thin', 'tangent']);

/** Adds display items to what is on the sheet; `skip`: those of the annotation being placed. */
export function addInk(
  ink: Ink,
  items: readonly DisplayItem[],
  skip: (item: DisplayItem) => boolean = () => false,
): void {
  for (const item of items) {
    // The template (frame, zones) and the title block are given as boxes.
    const from = item.source?.kind;
    if (from === 'template' || from === 'titleBlock' || from === 'scaleBar' || skip(item)) continue;
    if (item.kind === 'text') {
      ink.boxes.push(textBox(item));
      continue;
    }
    if (item.kind === 'fill') continue; // arrowheads are at the ends of lines
    const into = FAINT.has(item.role) ? ink.faint : ink.lines;
    for (const run of flattenPrimitive(item, 0.2))
      for (let i = 0; i + 1 < run.length; i++) into.push([run[i] as Vec2, run[i + 1] as Vec2]);
  }
}

/** What one sheet has on it before any annotation. */
export function sheetInk(input: {
  drawing: Drawing;
  sheetId: Id;
  views: ReadonlyMap<Id, ViewSolution>;
  projections?: ReadonlyMap<Id, ViewProjection>;
  tables?: (table: DrawingTable) => TableData | undefined;
}): Ink {
  const { drawing, sheetId, views } = input;
  const on = sheetObstacles({
    drawing,
    sheetId,
    views,
    ...(input.tables ? { tables: input.tables } : {}),
  });
  const ink: Ink = { boxes: [], lines: [], faint: [], views: [], frame: on.frame };
  for (const { kind, shape } of on.obstacles) {
    if (shape.kind === 'segment') ink.lines.push([shape.a, shape.b]);
    else if (kind === 'view') ink.views.push(shape.box);
    else if (kind !== 'detailCircle') ink.boxes.push(shape.box);
  }
  for (const v of drawing.views) {
    const s = views.get(v.id);
    if (v.sheetId !== sheetId || !s?.ok) continue;
    addInk(ink, viewItems(s, input.projections?.get(v.id), drawing));
  }
  return ink;
}

/** What a composed sheet has on it. `skip`: the items of the annotation being placed. */
export function inkOfSheet(
  items: readonly DisplayItem[],
  template: TemplateLayout,
  views: readonly Box2[],
  skip: (item: DisplayItem) => boolean,
): Ink {
  const ink: Ink = {
    boxes: [template.titleBlock.box],
    lines: [],
    faint: [],
    views: [...views],
    frame: template.frame,
  };
  addInk(ink, items, skip);
  return ink;
}

/** Room kept around text, sheet mm. */
const CLEAR = 1;

const grow = (b: Box2, by: number): Box2 => ({
  min: [b.min[0] - by, b.min[1] - by],
  max: [b.max[0] + by, b.max[1] + by],
});

function crosses([a, b]: Segment, [c, d]: Segment): boolean {
  const side = (p: Vec2, q: Vec2, r: Vec2) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return side(a, b, c) * side(a, b, d) < -1e-9 && side(c, d, a) * side(c, d, b) < -1e-9;
}

/** From here on a place is not one: the text is on other text, off the sheet, or on a table. */
export const BLOCKED = 1000;

/** How badly a laid-out annotation sits: 0 is clear, `BLOCKED` and more cannot be read. */
export function crowding(laid: PlacedAnnotation, ink: Ink): number {
  const own = boxOf(laid.textBox);
  if (!own) return BLOCKED;
  const box = grow(own, CLEAR);
  let cost = 0;
  const { frame } = ink;
  if (
    box.min[0] < frame.min[0] ||
    box.min[1] < frame.min[1] ||
    box.max[0] > frame.max[0] ||
    box.max[1] > frame.max[1]
  )
    cost += 5 * BLOCKED;
  for (const b of ink.boxes) if (boxesOverlap(b, box)) cost += BLOCKED;
  let hits = 0;
  for (const [a, b] of ink.lines) if (hits < 6 && segmentHitsBox(a, b, box)) hits++;
  cost += 60 * hits;
  if (ink.faint.some(([a, b]) => segmentHitsBox(a, b, box))) cost += 25;
  if (ink.views.some((v) => boxesOverlap(v, own))) cost += 12;
  for (const item of laid.items) {
    if (item.kind !== 'line' && item.kind !== 'polyline') continue;
    const run = item.kind === 'line' ? [item.a, item.b] : item.points;
    for (let i = 0; i + 1 < run.length; i++) {
      const s: Segment = [run[i] as Vec2, run[i + 1] as Vec2];
      for (const b of ink.boxes) if (segmentHitsBox(s[0], s[1], b)) cost += 120;
      for (const l of ink.lines) if (crosses(s, l)) cost += 6;
    }
  }
  return cost;
}

/** Places a radial dimension could stand: around its arc, near it first. */
export function radialPlaces(layout: Extract<Layout, { kind: 'radial' }>, h: number): Layout[] {
  const out: Layout[] = [];
  for (const distance of [Math.max(layout.distance, 2 * h), 4 * h, 7 * h, 11 * h, 16 * h])
    for (const turn of [0, 15, -15, 30, -30, 45, -45, 60, -60, 90, -90, 120, -120, 150, -150, 180])
      out.push({ ...layout, distance, angle: ((layout.angle + turn + 540) % 360) - 180 });
  return out;
}

/** Places the text of a leader could stand: around what it points at, near it first. */
export function leaderPlaces(layout: Extract<Layout, { kind: 'leader' }>, h: number): Layout[] {
  const out: Layout[] = [];
  const { bends: _bends, ...rest } = layout;
  for (const reach of [4, 6, 9, 13, 18, 24, 32])
    for (const deg of [
      45, 135, -45, -135, 60, 120, 30, 150, -60, -120, -30, -150, 80, 100, -80, -100,
    ]) {
      const a = (deg * Math.PI) / 180;
      const text: Vec2 = [
        Math.round(reach * h * Math.cos(a) * 100) / 100,
        Math.round(reach * h * Math.sin(a) * 100) / 100,
      ];
      out.push({ ...rest, text });
    }
  return out;
}

/**
 * The best of `places` for `placement`: the clearest, and of equally clear ones the first. Null when
 * none can be read.
 */
export function clearestPlace(
  placement: AnnotationPlacement,
  places: readonly Layout[],
  lay: (p: AnnotationPlacement) => PlacedAnnotation | undefined,
  ink: Ink,
): { layout: Layout; placed: PlacedAnnotation } | null {
  let best: { layout: Layout; placed: PlacedAnnotation; cost: number } | null = null;
  for (const [i, layout] of places.entries()) {
    // Far away is worse, but only between places that are as clear.
    const far = i * 0.05;
    if (best && best.cost <= far) break;
    const placed = lay({ ...placement, layout });
    if (!placed) continue;
    const cost = crowding(placed, ink) + far;
    if (!best || cost < best.cost) best = { layout, placed, cost };
  }
  return best && best.cost < BLOCKED ? best : null;
}
