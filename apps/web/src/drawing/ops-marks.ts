/**
 * The Centre line tool: a centre mark for a circle or an arc, a centre line midway between two
 * edges, and the circle through the centres of a set of holes. What the views draw by themselves
 * (the marks of full circles, the axes of holes and cylinders) is not made a second time.
 */

import type { CenterMark, EntityRef, Id } from '@wren-cad/contracts';
import type { DrawingController } from './controller';
import { host } from './host';
import { refOf } from './ops-annot';
import type { PartBuilt } from './pipeline';
import type { EdgePick, HintAction } from './state';

const HOLE = /F([0-9A-Za-z]+):hole\(/;
const COPY = /F([0-9A-Za-z]+):inst\d+\(/;

/** The circular pattern a picked hole is one of: its own copy's, or the one that copies it. */
export function circularPatternOf(b: PartBuilt, name: string): Id | null {
  const part = b.main.doc.parts.find((p) => p.id === b.part.id);
  const circular = (id: string | undefined) =>
    part?.features.find((f) => f.id === id && f.type === 'circularPattern' && !f.suppressed)?.id;
  const copy = circular(COPY.exec(name)?.[1]);
  if (copy) return copy;
  const hole = HOLE.exec(name)?.[1];
  const by = part?.features.find(
    (f) =>
      f.type === 'circularPattern' &&
      !f.suppressed &&
      f.source.kind === 'features' &&
      f.source.features.includes(hole ?? ''),
  );
  return hole && by ? by.id : null;
}

/** Circles of one size the view shows face-on for the holes of one pattern: one per hole. */
export function patternCircles(b: PartBuilt, pick: EdgePick): string[] {
  const pattern = circularPatternOf(b, pick.name);
  const radius = pick.geom && 'radius' in pick.geom ? pick.geom.radius : null;
  if (!pattern || radius === null) return [];
  const hole = HOLE.exec(pick.name)?.[1];
  const seen = new Map<string, string>();
  for (const { curve: c, name, role } of b.projections.get(pick.viewId)?.curves ?? []) {
    if (!name || role !== 'visible' || c.kind !== 'arc' || Math.abs(c.radius - radius) > 1e-6)
      continue;
    if (HOLE.exec(name)?.[1] !== hole || circularPatternOf(b, name) !== pattern) continue;
    seen.set(c.center.map((v) => v.toFixed(4)).join(), name);
  }
  return [...seen.values()];
}

async function add(
  c: DrawingController,
  viewId: Id,
  kind: CenterMark['kind'],
  names: readonly string[],
): Promise<void> {
  const refs: EntityRef[] = await Promise.all(names.map((n) => refOf(c, n)));
  const b = c.partBuilt();
  if (!b) return;
  const mark: CenterMark = { id: host.ulid(), viewId, kind, refs };
  c.patch({ hint: null });
  if (c.apply({ kind: 'addCenterMark', drawingId: b.drawing.id, mark }, 'Add centre line'))
    c.select({ kind: 'mark', id: mark.id });
}

const BOLT = 3;

/** One pick of the Centre line tool. */
export async function pickMark(c: DrawingController, pick: EdgePick): Promise<void> {
  const b = c.partBuilt();
  if (!b) return;
  const picks = c.ui.get().hint?.picks ?? [];
  const first = picks[0];
  if (pick.ref === 'face' || (pick.shape !== 'line' && pick.shape !== 'circle')) {
    c.toast(
      'Pick a circle, an arc or a straight edge. Holes and cylinders seen from the side have their centre line already.',
      'error',
    );
    return;
  }
  if (first && (first.viewId !== pick.viewId || first.shape !== pick.shape)) {
    c.toast(
      first.shape === 'line'
        ? 'Pick a second straight edge on the same view.'
        : 'Pick another circle on the same view.',
      'error',
    );
    return;
  }
  if (pick.shape === 'line') {
    if (!first) {
      const text = 'Pick the second edge: the centre line goes midway between the two';
      c.patch({ hint: { text, picks: [pick] } });
    } else if (first.name === pick.name)
      c.toast('That is the same edge. Pick the one on the other side.', 'error');
    else await add(c, pick.viewId, 'centerLine', [first.name, pick.name]);
    return;
  }
  if (first && picks.some((p) => p.name === pick.name)) {
    await markOne(c, b, pick);
    return;
  }
  const all = [...picks, pick];
  const actions: HintAction[] = [];
  const ring = all.length === 1 ? patternCircles(b, pick) : [];
  if (all.length >= BOLT || ring.length >= BOLT)
    actions.push({
      id: 'boltCircle',
      label: `Bolt circle through ${Math.max(all.length, ring.length)} holes`,
    });
  if (all.length === 1) actions.push({ id: 'mark', label: 'Centre mark' });
  const text =
    all.length === 1
      ? 'Pick more circles for a bolt circle'
      : `${all.length} circles picked. A bolt circle needs at least ${BOLT}`;
  c.patch({
    hint: { text: all.length >= BOLT ? 'Pick more circles, or' : text, picks: all, actions },
  });
}

async function markOne(c: DrawingController, b: PartBuilt, pick: EdgePick): Promise<void> {
  const full = pick.geom && 'full' in pick.geom && pick.geom.full;
  const v = b.build.views.get(pick.viewId);
  if (full && v?.ok && v.display.centerMarks) {
    c.toast('This circle has its centre mark already.');
    return;
  }
  await add(c, pick.viewId, 'centerMark', [pick.name]);
}

/** Runs what the prompt offered. */
export async function runMarkAction(c: DrawingController, id: HintAction['id']): Promise<void> {
  const b = c.partBuilt();
  const picks = c.ui.get().hint?.picks ?? [];
  const first = picks[0];
  if (!b || !first) return;
  if (id === 'mark') return markOne(c, b, first);
  const names = picks.length >= BOLT ? picks.map((p) => p.name) : patternCircles(b, first);
  await add(c, first.viewId, 'boltCircle', names);
}

export function removeMark(c: DrawingController, id: Id): void {
  const d = c.drawing();
  if (!d) return;
  if (c.apply({ kind: 'removeCenterMarks', drawingId: d.id, markIds: [id] }, 'Delete centre line'))
    c.select(null);
}

/** The pitch circle of the circular pattern a dimensioned hole belongs to, by its construction name. */
export function pitchNameOf(
  b: Pick<PartBuilt, 'main' | 'part'>,
  names: readonly string[],
): string[] {
  const out = new Set<string>();
  for (const n of names) {
    if (!HOLE.test(n)) continue;
    const id = circularPatternOf(b as PartBuilt, n);
    if (id) out.add(`F${id}:pitch`);
  }
  return [...out];
}
