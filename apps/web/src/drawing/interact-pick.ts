/**
 * The picking tools on the sheet (Dimension, Angle, Ordinate, Chamfer, datums, frames, finishes,
 * notes, reattach): what a click picks, and what each tool makes of its picks.
 *
 * M4.1 (ADR-095): a section's cut edges pick the model face the cut runs through; tangent and
 * hidden lines pick when the view draws them; construction geometry is offered by the measuring
 * tools; a circle waits for a second pick (another circle: centre to centre; the same circle:
 * its diameter, Alt a radius, Shift its size in linear form); a curved outline that is not an arc
 * (a fillet's or a sphere's B-spline outline) waits the same way, and picked again on the same face
 * gives that face's diameter, Alt its radius (a torus: always its radius), when the face is round;
 * an arc and a spline piece of one face's outline are the same round entity. The Angle tool
 * measures from the second face's normal with Shift.
 */

import type { Id } from '@wren-cad/contracts';
import { viewToSheet } from '@wren-cad/drawing';
import type { SheetDrag, SheetPointer } from '@wren-cad/ui/drawing';
import { hitTest } from '@wren-cad/ui/drawing';
import { CONSTRUCTION_TOOLS, constructionTargets, pickConstruction } from './construction';
import type { DrawingController } from './controller';
import { startPlacing } from './interact-place';
import {
  acrossAxis,
  addChamfer,
  addNote,
  createDimension,
  createOrdinate,
  fromNormalProblem,
  pickEdge,
  reattachPick,
} from './ops-annot';
import { newBalloon } from './ops-balloons';
import { addRadiusOnFace } from './ops-forms';
import {
  addDatumOnSize,
  addDatumOnSurface,
  addFinish,
  addFrameOnSize,
  addFrameOnSurface,
  dimensionAt,
} from './ops-gdt';
import { addHoleCallout, holeActions, holeOfPick } from './ops-holes';
import { pickMark } from './ops-marks';
import { addSheetNote } from './ops-notes';
import { cornerActions } from './ops-overall';
import { type DrawingTool, type EdgePick, type Selected, sameOwner } from './state';

/** How far from a component's line a press still means it, screen px. */
const BALLOON_REACH = 14;

/** After a first circle: what the Dimension tool waits for. */
export const CIRCLE_WAIT =
  'Pick a second edge or circle, or the same circle again for its diameter (Alt: radius)';

/** The same for a hole of the Hole feature. */
export const HOLE_WAIT = 'Pick a second edge or circle, or the same circle again for its callout';

/**
 * What a picking tool picks at `p`: model geometry only (edges, outlines, cut edges), and with
 * `construction` the construction candidates too (ranked below every model edge). Those tools
 * pick geometry, never an annotation, so a dimension drawn over an edge (an extension line along
 * a fillet, say) does not hide that edge from them.
 */
export function viewHit(
  c: DrawingController,
  p: Pick<SheetPointer, 'at' | 'tol'>,
  construction = false,
) {
  const b = c.built();
  const sheetId = c.sheet()?.id;
  const composed = b && sheetId ? b.build.sheets.find((s) => s.sheetId === sheetId) : undefined;
  if (!b || !sheetId || !composed) return null;
  const items = composed.list.items.filter((i) => {
    const s = i.source;
    if (s?.kind !== 'view') return false;
    if (s.construction !== undefined) return construction;
    return s.edge !== undefined || s.face !== undefined || s.cut !== undefined;
  });
  if (construction) items.push(...constructionTargets(b, sheetId));
  return hitTest({ ...composed.list, items }, p.at, p.tol);
}

/** The pick under `p`: a cut edge's face, an edge, an outline's face, or a construction ref. */
export function edgeAt(
  c: DrawingController,
  p: Pick<SheetPointer, 'at' | 'tol'>,
  construction = false,
): EdgePick | null {
  const s = viewHit(c, p, construction)?.source;
  if (s?.kind !== 'view') return null;
  if (s.cut) return pickEdge(c, s.viewId, s.cut, p.at, 'cut', s.path);
  if (s.edge) return pickEdge(c, s.viewId, s.edge, p.at, 'edge', s.path);
  // An outline has no edge name: with its face (`ProjectedCurve.face`) it picks that face.
  if (s.face) return pickEdge(c, s.viewId, s.face, p.at, 'face', s.path);
  const b = c.built();
  if (s.construction && b) return pickConstruction(b, s.viewId, s.construction, p.at);
  return null;
}

const NOTHING: Partial<Record<DrawingTool, string>> = {
  dimension: 'There is nothing to dimension there. Click an edge, a circle or a centre mark.',
  angle: 'There is no straight edge there. Click one of the two edges of the angle.',
  chamfer: 'There is no edge there. Click an edge of the chamfer.',
  centerLine: 'There is no edge there. Click a circle, an arc or a straight edge.',
};

/** The circle whose centre mark is under the pointer: the mark stands for its circle. */
export function circleOfMark(
  c: DrawingController,
  p: Pick<SheetPointer, 'at' | 'tol'>,
  /** Only at the middle of the mark, not along its arms. */
  middle: boolean,
): EdgePick | null {
  const b = c.built();
  const sheetId = c.sheet()?.id;
  const list = b?.build.sheets.find((s) => s.sheetId === sheetId)?.list;
  if (!b || !list) return null;
  const items = list.items.filter((i) => i.source?.kind === 'centerMark');
  const hit = hitTest({ ...list, items }, p.at, p.tol)?.source;
  if (hit?.kind !== 'centerMark') return null;
  const sv = b.build.views.get(hit.viewId);
  if (!sv?.ok) return null;
  let best: { name: string; near: number; radius: number; path?: Id[] } | null = null;
  for (const { curve, name, role, path } of b.projections.get(hit.viewId)?.curves ?? []) {
    if (curve.kind !== 'arc' || !name || role !== 'visible') continue;
    const at = viewToSheet(sv, curve.center);
    const near = Math.hypot(at[0] - p.at[0], at[1] - p.at[1]);
    // Of circles round one centre, the smallest: the hole, not its chamfer or counterbore.
    const closer = !best || near < best.near - 1e-3;
    if (closer || (best && near < best.near + 1e-3 && curve.radius < best.radius))
      best = { name, near, radius: curve.radius, ...(path ? { path } : {}) };
  }
  if (!best || (middle && best.near > p.tol)) return null;
  return pickEdge(c, hit.viewId, best.name, p.at, 'edge', best.path);
}

/** Tools whose annotation follows the pointer until it is placed. */
const FOLLOWS: ReadonlySet<DrawingTool> = new Set(['dimension', 'angle', 'chamfer']);

/** A placement the pick has just made: it follows the pointer, or stays put when there is none. */
export function afterPick(
  c: DrawingController,
  tool: DrawingTool,
  before: Selected,
  pointerType: string,
): void {
  const now = c.ui.get().selected;
  if (now?.kind !== 'placement' || now === before) return;
  if (before?.kind === 'placement' && before.id === now.id) return;
  if (pointerType === 'mouse' && FOLLOWS.has(tool) && c.ui.get().fresh.includes(now.id))
    startPlacing(c, now.id);
  else c.commit();
}

export function pickTool(c: DrawingController, _p: SheetPointer): SheetDrag {
  const tool = c.ui.get().tool;
  return {
    up(q, moved) {
      if (moved) return;
      // Datums and frames: a size dimension under the pointer means its feature of size.
      if (tool === 'datum' || tool === 'gdt') {
        const size = dimensionAt(c, q);
        if (size) {
          if (tool === 'datum') void addDatumOnSize(c, size);
          else addFrameOnSize(c, size);
          return;
        }
      }
      // A note off every line stands on the sheet by itself.
      if (tool === 'note' && !edgeAt(c, q)) {
        addSheetNote(c, q.at);
        return;
      }
      // The middle of a centre mark means its circle, before the axes that cross there.
      const measures = CONSTRUCTION_TOOLS.has(tool);
      const pick =
        edgeAt(c, q) ??
        (measures
          ? (circleOfMark(c, q, true) ?? edgeAt(c, q, true) ?? circleOfMark(c, q, false))
          : null);
      if (!pick) {
        c.toast(NOTHING[tool] ?? 'There is no edge there. Click a line of a view.', 'error');
        return;
      }
      const before = c.ui.get().selected;
      void onPick(c, tool, pick, { alt: q.alt, shift: q.shift }).then(() =>
        afterPick(c, tool, before, q.pointerType),
      );
    },
  };
}

/** One entity picked twice (same name, view and kind of ref). */
const sameEntity = (a: EdgePick, b: EdgePick) =>
  a.name === b.name &&
  sameOwner(a, b) &&
  a.viewId === b.viewId &&
  (a.ref ?? 'edge') === (b.ref ?? 'edge');

/** The face a picked outline belongs to (an outline, or a seam on a silhouette), if any. */
const outlineFace = (p: EdgePick) => p.face ?? (p.ref === 'face' && !p.cut ? p.name : undefined);

const outlineFaceOrCut = (p: EdgePick) => (p.cut ? p.name : outlineFace(p));

/** Two picks of one round thing: the same circle, or pieces (arc or spline) of one face's outline. */
const sameRound = (a: EdgePick, b: EdgePick) => {
  const round = (p: EdgePick) => p.shape === 'circle' || p.shape === 'other';
  if (!round(a) || !round(b) || a.viewId !== b.viewId) return false;
  if (sameEntity(a, b)) return true;
  const fa = outlineFace(a);
  return fa !== undefined && fa === outlineFace(b) && sameOwner(a, b);
};

export async function onPick(
  c: DrawingController,
  tool: DrawingTool,
  pick: EdgePick,
  mods: { alt: boolean; shift: boolean },
): Promise<void> {
  switch (tool) {
    case 'dimension': {
      const prev = c.ui.get().hint?.picks ?? [];
      const first = prev[0];
      if (!first) {
        if (pick.shape === 'other' && outlineFace(pick) === undefined) {
          c.toast('That edge is curved: pick a straight edge or a circle.', 'error');
          return;
        }
        const own = c.built();
        const hole = own && pick.shape !== 'point' ? holeOfPick(own, pick) : null;
        c.patch({
          hint: {
            ...(own
              ? { actions: hole ? holeActions(own, pick, hole) : cornerActions(own, pick) }
              : {}),
            text:
              hole && pick.shape === 'circle'
                ? HOLE_WAIT
                : pick.shape === 'circle' || pick.shape === 'other'
                  ? CIRCLE_WAIT
                  : pick.shape === 'point'
                    ? 'Pick a second edge, circle or point'
                    : 'Pick a second edge, or the same edge again for its length',
            picks: [pick],
          },
        });
        return;
      }
      c.patch({ hint: null });
      // A hole of the Hole feature: its callout first (Alt or the prompt's button: plain).
      const own = c.built();
      const hole = own ? holeOfPick(own, first) : null;
      const sides =
        first.shape === 'line' &&
        pick.shape === 'line' &&
        first.viewId === pick.viewId &&
        sameOwner(first, pick) &&
        outlineFaceOrCut(first) !== undefined &&
        outlineFaceOrCut(first) === outlineFaceOrCut(pick);
      if (hole && !mods.alt && !mods.shift && (sides || sameRound(first, pick))) {
        await addHoleCallout(c, hole, first);
        return;
      }
      // The same circle again: its diameter (Alt: radius; Shift: across it, in linear form). A
      // piece of the same face's outline counts as the same circle.
      if (sameRound(first, pick)) {
        const circle = first.shape === 'circle' ? first : pick.shape === 'circle' ? pick : null;
        const sv = c.built()?.build.views.get(pick.viewId);
        if (circle) {
          if (mods.shift && sv?.ok)
            await createDimension(c, [circle], { across: acrossAxis(pick, sv) });
          else await createDimension(c, [circle], mods.alt);
        } else {
          // Only spline pieces (a fillet's torus, a sphere drawn as a B-spline): on the face.
          await addRadiusOnFace(c, first, { diameter: !mods.alt });
        }
        return;
      }
      if (first.shape === 'other') {
        c.toast(
          'A curved outline is measured by itself: pick it again for its size (Alt: radius).',
          'error',
        );
        return;
      }
      // Two picks of one face's outline are its two sides (a diameter), not one edge's length.
      const same =
        first.shape === 'line' && sameEntity(first, pick) && first.ref !== 'face' && !first.cut;
      await createDimension(c, same ? [first] : [first, pick]);
      return;
    }
    case 'angle': {
      const prev = c.ui.get().hint?.picks ?? [];
      const first = prev[0];
      if (pick.shape !== 'line') {
        c.toast('An angle is between two straight edges: pick a straight edge.', 'error');
        return;
      }
      if (!first) {
        c.patch({
          hint: {
            text: 'Pick the second edge (Shift: from the normal of its face, for a draft angle)',
            picks: [pick],
          },
        });
        return;
      }
      if (mods.shift) {
        const why = fromNormalProblem(pick);
        if (why) {
          c.toast(why, 'error');
          return;
        }
      }
      c.patch({ hint: null });
      await createDimension(c, [first, pick], mods.shift ? { fromNormal: true } : false);
      return;
    }
    case 'ordinate': {
      const origin = c.ui.get().hint?.picks[0];
      if (!origin) {
        if (pick.shape === 'other') {
          c.toast('Pick a straight edge or a circle for the origin.', 'error');
          return;
        }
        c.patch({
          hint: { text: 'Pick a feature to read from this origin; Esc finishes', picks: [pick] },
        });
        return;
      }
      if (pick.viewId !== origin.viewId) {
        c.toast('The features must be on the same view as the origin.', 'error');
        return;
      }
      if (pick.name === origin.name && sameOwner(pick, origin)) {
        c.toast('That is the origin: pick a feature to measure from it.', 'error');
        return;
      }
      if (pick.shape === 'other') {
        c.toast('Pick a straight edge or a circle.', 'error');
        return;
      }
      // The origin stays picked: each further pick adds another coordinate to the group.
      await createOrdinate(c, [origin, pick]);
      c.patch({
        hint: { text: 'Pick the next feature, or Esc to finish', picks: [origin] },
      });
      return;
    }
    case 'chamfer':
      await addChamfer(c, pick);
      return;
    case 'datum':
      await addDatumOnSurface(c, pick);
      return;
    case 'gdt':
      await addFrameOnSurface(c, pick);
      return;
    case 'finish':
      await addFinish(c, pick);
      return;
    case 'note':
      await addNote(c, pick);
      return;
    case 'centerLine':
      await pickMark(c, pick);
      return;
    case 'reattach':
      await reattachPick(c, pick);
      return;
    default:
      return;
  }
}

/** The Balloon tool: a press on a line of a component. */
export function balloonTool(c: DrawingController, p: SheetPointer): SheetDrag {
  const s = viewHit(c, { at: p.at, tol: Math.max(p.tol, BALLOON_REACH * p.mm) })?.source;
  if (s?.kind === 'view' && s.path) return newBalloon(c, s.viewId, s.path, p);
  return {
    up(_q, moved) {
      if (!moved) c.patch({ hint: { text: 'Pick a line of a component on a view', picks: [] } });
    },
  };
}
