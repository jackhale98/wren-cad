/**
 * Balloons (item references, ISO 6433, ADR-118): the number of a component's row in the parts list,
 * in a circle with a leader to the component. The leader's end is found each time: a point of the
 * component's visible outline near the circle, clear of other components' lines where there is one,
 * so that it says which of two touching parts it means. Nothing here is stored.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type {
  Balloon,
  DrawingStyle,
  DrawingView,
  Id,
  ProjectedCurve,
  Vec2,
  Vec3,
  ViewProjection,
} from '@wren-cad/contracts';
import { arrowhead } from '../annotation/dimension-layout';
import type { DisplayItem, ItemSource } from '../annotation/display';
import { flattenPrimitive } from '../annotation/flatten';
import { add2, type Box2, boxOf, dist2, norm2, scale2, sub2, TAU } from '../annotation/geom';
import { textWidth } from '../annotation/text';
import { curveToSheet } from '../view/curve';
import { projectBounds } from '../view/frame';
import { type SolvedView, viewToSheet } from '../view/solve';

/** A part as a view shows it: where in the assembly it is, and its box there (exploded or not). */
export interface DrawnComponent {
  path: Id[];
  bounds: { min: Vec3; max: Vec3 };
}

/** What a drawing of an assembly needs to know about it (injected: the app has the document). */
export interface AssemblyModel {
  /** The parts a view shows; undefined = its configuration could not be built. */
  components(view: DrawingView): readonly DrawnComponent[] | undefined;
  /** The number of a component's row in the parts list; undefined = it has none. */
  itemOf(path: readonly Id[]): string | undefined;
  /** Every number in the parts list. */
  items: readonly string[];
  /** Whether the assembly has such a component, suppressed or not. */
  exists(path: readonly Id[]): boolean;
  explodedViewIds: ReadonlySet<Id>;
}

export type BalloonIssue =
  /** The component is no longer in the assembly. */
  | { kind: 'componentMissing' }
  /** It is in the view, but behind other parts or outside a detail's circle. */
  | { kind: 'componentNotVisible' }
  /** It has no row in the parts list, so there is no number to show. */
  | { kind: 'notInPartsList' };

export interface PlacedBalloon {
  balloonId: Id;
  viewId: Id;
  items: DisplayItem[];
  /** Sheet mm. */
  circle: { center: Vec2; radius: number };
  /** Where the leader ends. */
  tip?: Vec2;
  /** The component is suppressed in the view's configuration: not drawn, and not an error. */
  suppressed?: boolean;
  issues: BalloonIssue[];
}

/** True when `path` is `of` or inside it (a part of a sub-assembly). */
export const isWithin = (path: readonly Id[], of: readonly Id[]): boolean =>
  of.length <= path.length && of.every((id, i) => path[i] === id);

/** The circles of one drawing all have the size the longest number in the parts list needs. */
export function balloonRadius(style: DrawingStyle, numbers: readonly string[]): number {
  const h = style.text.dimension;
  let w = 0;
  for (const n of numbers) w = Math.max(w, textWidth(n, h));
  return Math.max(1.3 * h, Math.hypot(w / 2, h / 2) + 0.25 * h);
}

/** Distance between the points a component's outline is looked at, and what counts as clear. */
const STEP = 1;
const CLEAR = 1.5;

interface Sample {
  at: Vec2;
  /** Index into `Outlines.paths`. */
  of: number;
}

/** The components' lines in one view as points on the sheet. */
export class Outlines {
  private readonly paths: (readonly Id[])[] = [];
  private readonly visible: Sample[] = [];
  private readonly hidden: Sample[] = [];
  private readonly grid = new Map<string, Sample[]>();

  constructor(v: SolvedView, projection: ViewProjection) {
    const index = new Map<string, number>();
    for (const c of projection.curves) {
      if (!c.path || c.edge === 'smooth') continue;
      if (c.role === 'hidden' && v.display.lines !== 'visibleAndHidden') continue;
      const key = c.path.join('/');
      let of = index.get(key);
      if (of === undefined) {
        of = this.paths.length;
        index.set(key, of);
        this.paths.push(c.path);
      }
      this.add(c, of, v);
    }
  }

  private add(c: ProjectedCurve, of: number, v: SolvedView): void {
    for (const line of flattenPrimitive(curveToSheet(c.curve, v), 0.05)) {
      for (let i = 0; i + 1 < line.length; i++) {
        const a = line[i] as Vec2;
        const b = line[i + 1] as Vec2;
        const n = Math.max(1, Math.ceil(dist2(a, b) / STEP));
        for (let k = i === 0 ? 0 : 1; k <= n; k++) {
          const s = { at: add2(a, scale2(sub2(b, a), k / n)), of };
          if (c.role === 'hidden') {
            this.hidden.push(s);
            continue;
          }
          this.visible.push(s);
          const cell = cellOf(s.at[0], s.at[1]);
          const there = this.grid.get(cell);
          if (there) there.push(s);
          else this.grid.set(cell, [s]);
        }
      }
    }
  }

  /** The component's points: its visible ones, else the hidden ones the view shows. */
  pointsOf(path: readonly Id[]): Vec2[] {
    const mine = this.paths.map((p) => isWithin(p, path));
    const points = (from: Sample[]) => from.filter((s) => mine[s.of]).map((s) => s.at);
    const visible = points(this.visible);
    return visible.length > 0 ? visible : points(this.hidden);
  }

  /** Whether no other component's line is near `at`. */
  isClear(at: Vec2, path: readonly Id[]): boolean {
    const [i, j] = [Math.floor(at[0] / CLEAR), Math.floor(at[1] / CLEAR)];
    for (let x = i - 1; x <= i + 1; x++)
      for (let y = j - 1; y <= j + 1; y++)
        for (const s of this.grid.get(`${x},${y}`) ?? [])
          if (dist2(s.at, at) < CLEAR && !isWithin(this.paths[s.of] as readonly Id[], path))
            return false;
    return true;
  }

  /** Where a leader from `from` ends on the component; undefined = the view does not show it. */
  tipOf(path: readonly Id[], from: Vec2): Vec2 | undefined {
    let near: Vec2 | undefined;
    let clear: Vec2 | undefined;
    let [dNear, dClear] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
    for (const p of this.pointsOf(path)) {
      const d = dist2(p, from);
      if (d < dNear) [near, dNear] = [p, d];
      if (d < dClear && this.isClear(p, path)) [clear, dClear] = [p, d];
    }
    return clear ?? near;
  }

  /** Box of everything the view shows of the assembly. */
  box(): Box2 | null {
    return boxOf([...this.visible, ...this.hidden].map((s) => s.at));
  }
}

const cellOf = (x: number, y: number) => `${Math.floor(x / CLEAR)},${Math.floor(y / CLEAR)}`;

/** Everything one view's balloons are placed from. */
export interface BalloonContext {
  view: SolvedView;
  style: DrawingStyle;
  radius: number;
  model: AssemblyModel;
  components: readonly DrawnComponent[];
  /** Undefined while there is no projection of the view. */
  outlines: Outlines | undefined;
}

/** Box of a component in the view, sheet mm: what a balloon's offset is measured from. */
export function componentBox(
  path: readonly Id[],
  ctx: Pick<BalloonContext, 'view' | 'components'>,
): Box2 | null {
  const corners: Vec2[] = [];
  for (const c of ctx.components) {
    if (!isWithin(c.path, path)) continue;
    const b = projectBounds(ctx.view.frame, c.bounds);
    corners.push(viewToSheet(ctx.view, b.min), viewToSheet(ctx.view, b.max));
  }
  return boxOf(corners);
}

export const middleOf = (b: Box2): Vec2 => scale2(add2(b.min, b.max), 0.5);

export function placeBalloon(balloon: Balloon, ctx: BalloonContext): PlacedBalloon {
  const { view, style, radius, model } = ctx;
  const { id: balloonId, viewId, path } = balloon;
  const box = componentBox(path, ctx);
  const from = box ? middleOf(box) : view.position;
  const center = add2(from, balloon.offset);
  const circle = { center, radius };
  if (!box && model.exists(path))
    return { balloonId, viewId, items: [], circle, suppressed: true, issues: [] };

  const issues: BalloonIssue[] = [];
  const number = box ? model.itemOf(path) : undefined;
  const found = box && ctx.outlines ? ctx.outlines.tipOf(path, center) : undefined;
  if (!box) issues.push({ kind: 'componentMissing' });
  else {
    if (number === undefined) issues.push({ kind: 'notInPartsList' });
    if (ctx.outlines && !found) issues.push({ kind: 'componentNotVisible' });
  }
  const tip = found ?? (box ? from : undefined);

  const source: ItemSource = { kind: 'balloon', balloonId, viewId };
  const meta = {
    role: 'dimension' as const,
    source,
    ...(issues.length > 0 ? { attention: true } : {}),
  };
  const items: DisplayItem[] = [{ kind: 'arc', center, radius, start: 0, end: TAU, ...meta }];
  if (tip && dist2(tip, center) > radius + 1e-6) {
    const away = norm2(sub2(tip, center));
    const start = add2(center, scale2(away, radius));
    items.push({ kind: 'line', a: start, b: tip, ...meta });
    // A leader shorter than its arrowhead has none: it would lie over the circle.
    if (dist2(start, tip) >= style.dimension.arrow.length)
      for (const p of arrowhead(tip, away, style.dimension.arrow)) items.push({ ...p, ...meta });
  }
  items.push({
    kind: 'text',
    at: center,
    text: number ?? '?',
    height: style.text.dimension,
    angle: 0,
    align: 'center',
    baseline: 'middle',
    ...meta,
    role: 'text',
  });
  return { balloonId, viewId, items, circle, ...(tip ? { tip } : {}), issues };
}
