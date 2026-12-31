/**
 * Holes of the Hole feature under the Dimension tool: what such a hole is called out as (its thread,
 * depths, counterbore and number) comes before the plain diameter of the circle that was picked. A
 * tapped hole's circle is its tap drill, which is not the size anybody asks for.
 */

import type { Annotation, HoleCalloutAnnotation, HoleFeature, Id } from '@wren-cad/contracts';
import { formatLength, holeCalloutLines, type TextRun } from '@wren-cad/drawing/annotation';
import type { DrawingController } from './controller';
import { host } from './host';
import { viewName } from './model';
import { createDimension, LEADER, refOf } from './ops-annot';
import { holeCalloutData, type PartBuilt } from './pipeline';
import { holeOfWall, holeSizeOf } from './rounds';
import type { EdgePick, HintAction } from './state';

const SIGNS: Record<string, string> = { depth: ' ↧', counterbore: '⌴ ', countersink: '⌵ ' };
const plain = (runs: readonly TextRun[]) =>
  runs.map((r) => (r.kind === 'text' ? r.text : (SIGNS[r.id] ?? ''))).join('');

/** The Hole feature whose faces a picked edge or outline is on. */
export function holeOfPick(b: PartBuilt, pick: EdgePick): HoleFeature | null {
  const part = b.main.doc.parts.find((p) => p.id === b.part.id);
  for (const name of [pick.face, pick.name])
    for (const m of (name ?? '').matchAll(/F([0-9A-Za-z]+):hole\(/g)) {
      const f = part?.features.find((x) => x.id === m[1]);
      if (f?.type === 'hole') return f;
    }
  return null;
}

/** How many there are of a hole, pattern and mirror copies included. */
export function holeCount(b: PartBuilt, holeId: Id): number {
  const walls = new Set<string>();
  for (const body of b.main.result.bodies)
    for (const n of body.mesh.faceNames)
      if (holeOfWall(n) === holeId) walls.add(n.replace(/#\d+$/, ''));
  return Math.max(1, walls.size);
}

/** `4× M5 ↧14`: the first line of a hole's callout. */
export function calloutText(b: PartBuilt, hole: HoleFeature): string {
  const a = { source: { kind: 'feature', featureId: hole.id } } as HoleCalloutAnnotation;
  const data = holeCalloutData(b.main.doc, a, holeCount(b, hole.id));
  const [first] = data ? holeCalloutLines(data, b.drawing.style.numbers) : [];
  return first ? plain(first) : 'hole callout';
}

/** What the prompt offers when a hole's circle or side was picked first. */
export function holeActions(b: PartBuilt, pick: EdgePick, hole: HoleFeature): HintAction[] {
  const size = holeSizeOf(b.main.doc, hole);
  const out: HintAction[] = [{ id: 'callout', label: calloutText(b, hole) }];
  if (pick.shape !== 'circle' || !pick.geom || !('radius' in pick.geom)) return out;
  const d = 2 * pick.geom.radius;
  const drill = size?.thread && Math.abs(d - size.diameter) < 1e-3;
  const text = `Ø${formatLength(d, b.drawing.style.numbers)}`;
  out.push({ id: 'plain', label: drill ? `${text} tap drill` : text });
  return out;
}

/** Runs what the prompt offered for the first pick. */
export async function runHintAction(c: DrawingController, id: HintAction['id']): Promise<void> {
  const pick = c.ui.get().hint?.picks[0];
  const b = c.partBuilt();
  const hole = b && pick ? holeOfPick(b, pick) : null;
  if (!pick || !hole) return;
  c.patch({ hint: null });
  if (id === 'callout') await addHoleCallout(c, hole, pick);
  else await createDimension(c, [pick]);
}

/**
 * Puts an annotation the part already has on the view, or shows where it is: on the sheet, it is not
 * added twice. `false` when there is none like it.
 */
export function placeOwn(
  c: DrawingController,
  is: (a: Annotation) => boolean,
  viewId: Id,
  what: string,
): boolean {
  const b = c.partBuilt();
  const own = (b?.part.annotations ?? []).filter(is);
  if (!b || own.length === 0) return false;
  const placed = b.drawing.placements.find((p) => own.some((a) => a.id === p.annotationId));
  if (placed) {
    const view = b.drawing.views.find((v) => v.id === placed.viewId);
    if (view && view.sheetId !== c.sheet()?.id) c.patch({ sheetId: view.sheetId });
    c.select({ kind: 'placement', id: placed.id });
    c.toast(`${what} is already on ${view ? viewName(view) : 'this drawing'}.`);
    return true;
  }
  const placement = {
    id: host.ulid(),
    viewId,
    annotationId: (own[0] as Annotation).id,
    layout: LEADER,
  };
  const items = [{ placement }];
  if (c.apply({ kind: 'placeAnnotations', drawingId: b.drawing.id, items }, 'Place annotation'))
    c.select({ kind: 'placement', id: placement.id });
  return true;
}

export async function addHoleCallout(
  c: DrawingController,
  hole: HoleFeature,
  pick: EdgePick,
): Promise<void> {
  const b = c.partBuilt();
  if (!b) return;
  const same = (a: Annotation) => a.kind === 'holeCallout' && a.source.featureId === hole.id;
  if (placeOwn(c, same, pick.viewId, 'This hole’s callout')) return;
  // The leader goes to the hole that was picked, not to the first of its copies.
  const wall = [pick.face, ...pick.name.replace(/^edge\(|\)$/g, '').split('|')].find(
    (n) => n !== undefined && holeOfWall(n) === hole.id,
  );
  const annotation: HoleCalloutAnnotation = {
    id: host.ulid(),
    kind: 'holeCallout',
    origin: { kind: 'drawing', drawingId: b.drawing.id },
    refs: wall ? [await refOf(c, wall, 'face')] : [],
    source: { kind: 'feature', featureId: hole.id },
  };
  const placement = {
    id: host.ulid(),
    viewId: pick.viewId,
    annotationId: annotation.id,
    layout: LEADER,
  };
  const place = { drawingId: b.drawing.id, placement };
  if (c.apply({ kind: 'addAnnotation', partId: b.part.id, annotation, place }, 'Add hole callout'))
    c.select({ kind: 'placement', id: placement.id });
}
