/**
 * The Section tool: a drag across a view draws the cut line. It may start and end beside the view,
 * as a cut line is drawn on paper; it goes straight and through centres unless Alt is held
 * (`cut-snap.ts`). Dragging a vertex of an existing cut line snaps the same way.
 */

import type { AnchoredPoint, Vec2 } from '@wren-cad/contracts';
import {
  cutPastOutline,
  type SolvedView,
  segmentHitsBox,
  sheetToView,
  viewOutline,
  viewToSheet,
} from '@wren-cad/drawing';
import type { SheetDrag, SheetPointer } from '@wren-cad/ui/drawing';
import type { DrawingController } from './controller';
import { type CutEnd, type CutTarget, cutHint, cutTargets, snapCut } from './cut-snap';
import { refOf } from './ops-annot';
import { addSection } from './ops-views';
import type { Built } from './pipeline';

/** How far beside a view a cut line may start, sheet mm. */
const NEAR = 30;
/** A cut line shorter than this is a slip of the hand, sheet mm. */
const SHORTEST = 6;
const DRAW = 'Drag a line across a view to cut it there';

const snapReach = (p: Pick<SheetPointer, 'pointerType' | 'mm'>) =>
  (p.pointerType === 'mouse' ? 12 : 22) * p.mm;

/** The centres a cut line on `view` may go through. */
export function targetsOf(b: Built, view: SolvedView): CutTarget[] {
  const { min, max } = view.bounds;
  const middle: Vec2 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
  return cutTargets(b.projections.get(view.view.id)?.curves ?? [], middle);
}

/** The view a line from `a` to `q` cuts, or else the nearest one it starts beside. */
export function viewForCut(c: DrawingController, a: Vec2, q: Vec2): SolvedView | null {
  const b = c.built();
  const sheetId = c.sheet()?.id;
  if (!b) return null;
  let best: { v: SolvedView; crossed: boolean; away: number } | null = null;
  for (const { id } of b.drawing.views) {
    const v = b.build.views.get(id);
    if (!v?.ok || v.view.sheetId !== sheetId || v.view.kind === 'detail') continue;
    const o = viewOutline(v);
    const crossed = segmentHitsBox(a, q, o);
    const away = Math.hypot(
      Math.max(o.min[0] - a[0], 0, a[0] - o.max[0]),
      Math.max(o.min[1] - a[1], 0, a[1] - o.max[1]),
    );
    if (!crossed && away > NEAR) continue;
    if (!best || (crossed && !best.crossed) || (crossed === best.crossed && away < best.away))
      best = { v, crossed, away };
  }
  return best?.v ?? null;
}

export function sectionTool(c: DrawingController, p: SheetPointer): SheetDrag {
  const a = p.at;
  const ask = () => c.patch({ ghost: null, hint: { text: DRAW, picks: [] } });
  if (!viewForCut(c, a, a)) {
    // Nothing to cut here: say so, and leave the sheet where it is.
    ask();
    return {};
  }
  const lineTo = (q: SheetPointer) => {
    const b = c.built();
    const parent = b && viewForCut(c, a, q.at);
    if (!b || !parent) return null;
    const s = snapCut(
      sheetToView(parent, a),
      sheetToView(parent, q.at),
      q.alt ? [] : targetsOf(b, parent),
      q.alt ? 0 : snapReach(q) / parent.scale,
      !q.alt,
    );
    const ends = s.ends.map((e) => viewToSheet(parent, e.at)) as [Vec2, Vec2];
    return { parent, s, ends };
  };
  return {
    move(q) {
      const line = lineTo(q);
      if (!line) return;
      const { parent, s, ends } = line;
      c.patch({
        ghost: {
          kind: 'line',
          a: ends[0],
          b: ends[1],
          marks: s.through.map((t) => viewToSheet(parent, t.at)),
        },
        hint: { text: cutHint(s), picks: [] },
      });
    },
    up(q) {
      const line = lineTo(q);
      const drawn = Math.hypot(q.at[0] - a[0], q.at[1] - a[1]);
      if (!line || drawn < SHORTEST || !segmentHitsBox(a, q.at, viewOutline(line.parent))) {
        ask();
        return;
      }
      const { parent, s } = line;
      // The ends stand clear of the view, so its arrows and letters do.
      const out = cutPastOutline(line.ends, parent).map((e) => sheetToView(parent, e));
      const ends = s.ends.map((e, i) => movedTo(e, out[i] as Vec2));
      c.patch({ ghost: null, hint: null });
      c.setTool('select');
      void cutPoints(c, ends).then((cut) => addSection(c, parent.view.id, cut, 'left'));
    },
    cancel() {
      c.patch({ ghost: null, hint: null });
    },
  };
}

const movedTo = (e: CutEnd, at: Vec2): CutEnd => ({
  ...e,
  at,
  ...(e.offset
    ? { offset: [e.offset[0] + at[0] - e.at[0], e.offset[1] + at[1] - e.at[1]] as Vec2 }
    : {}),
});

/** Ends as they are stored: one on a hole's centre line follows that hole. */
async function cutPoints(c: DrawingController, ends: readonly CutEnd[]): Promise<AnchoredPoint[]> {
  // Edges of an assembly's components have no reference a drawing can keep yet.
  const follow = c.partBuilt() !== null;
  return Promise.all(
    ends.map(async (e): Promise<AnchoredPoint> => {
      if (!follow || !e.edge) return { kind: 'free', at: e.at };
      const offset = (e.offset ?? [0, 0]).map((v) => Math.round(v * 1e6) / 1e6) as Vec2;
      return { kind: 'ref', ref: await refOf(c, e.edge), point: 'center', offset };
    }),
  );
}

/** A dragged vertex on the lines of its neighbours and of the centres, where it is near one. */
export function snapVertex(
  to: Vec2,
  neighbours: readonly Vec2[],
  targets: readonly CutTarget[],
  tol: number,
): Vec2 {
  const on = (k: 0 | 1): number => {
    const near = (list: readonly number[]) =>
      list
        .map((v) => ({ v, off: Math.abs(v - to[k]) }))
        .filter((x) => x.off <= tol)
        .sort((x, y) => x.off - y.off)[0]?.v;
    return near(neighbours.map((n) => n[k])) ?? near(targets.map((t) => t.at[k])) ?? to[k];
  };
  return [on(0), on(1)];
}
