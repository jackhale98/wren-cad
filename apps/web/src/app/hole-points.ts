/**
 * Holes placed by clicking on the face (ADR-123): the click becomes a point of a small sketch on
 * that face, "Hole 1 positions", which the hole then uses like any other point. There the positions
 * can be dimensioned. Each click is one step for Undo, whatever it had to make.
 */

import type { EntityRef, HoleFeature, Id, PickHit, SketchFeature, Vec2 } from '@wren-cad/contracts';
import { ulid } from '@wren-cad/document';
import { consumedSketchRefs, newSketch } from '../features/factories';
import { dot3, type PlaneFrame, sub3 } from '../model/frames';
import { applyPick } from '../selection/pick';
import type { Workbench } from './workbench';

/** A new sketch has its frame with the next regeneration; a kernel that is still loading is slow. */
const FRAME_MS = 15_000;

const holeIn = (wb: Workbench, id: Id): HoleFeature | null => {
  const f = wb.part?.features.find((x) => x.id === id);
  return f?.type === 'hole' ? f : null;
};

/** The sketch earlier clicks went into: on the hole's face, and used by this hole alone. */
export function positionsOf(
  features: readonly { id: Id; type: string }[],
  hole: HoleFeature,
): SketchFeature | null {
  const uses = (f: unknown, sketch: Id) =>
    consumedSketchRefs(f as HoleFeature).some((r) => r.name.startsWith(`S${sketch}:`));
  return (
    (features as readonly (SketchFeature | HoleFeature)[]).findLast(
      (f): f is SketchFeature =>
        f.type === 'sketch' &&
        f.on.name === hole.face.name &&
        uses(hole, f.id) &&
        !features.some((o) => o.id !== hole.id && o.type !== 'sketch' && uses(o, f.id)),
    ) ?? null
  );
}

/** Where a click on the face is in its sketch, on a tenth of the grid: 23 mm, not 23.0482 mm. */
export function positionAt(point: PickHit['point'], frame: PlaneFrame, grid: number): Vec2 {
  const d = sub3(point, frame.origin);
  const step = grid / 10;
  const on = (v: number) => Number((Math.round(v / step) * step).toFixed(6)) || 0;
  return [on(dot3(d, frame.x)), on(dot3(d, frame.y))];
}

/** The frame of a sketch as soon as a regeneration has it; null when none comes. */
function frameOf(wb: Workbench, id: Id): Promise<PlaneFrame | null> {
  const now = () => {
    const f = wb.part?.features.find((x) => x.id === id);
    return f?.type === 'sketch' ? wb.sketchFrame(f) : null;
  };
  return new Promise((resolve) => {
    const first = now();
    if (first) return resolve(first);
    let off = () => {};
    const done = (v: PlaneFrame | null) => {
      off();
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => done(null), FRAME_MS);
    off = wb.regen.subscribe(() => {
      const v = now();
      if (v) done(v);
    });
  });
}

/** Adds the point of a click on the face to the hole's `path` (the list, or one place in it). */
export async function placeHole(
  wb: Workbench,
  holeId: Id,
  path: string,
  hit: PickHit,
): Promise<void> {
  const part = wb.part;
  const hole = holeIn(wb, holeId);
  if (!part || !hole) return;
  const name = wb.regen.get()?.result.bodies.find((b) => b.id === hit.bodyId)?.mesh.faceNames[
    hit.index
  ];
  if (name !== hole.face.name)
    return wb.toast('That is not the face that is drilled. Pick another one under Face.', 'info');
  const mark = wb.store.mark();
  let sketch = positionsOf(part.features, hole);
  if (!sketch) {
    sketch = { ...newSketch(part, hole.face), name: `${hole.name} positions` };
    wb.making.helps(sketch.id);
    const index = part.features.findIndex((f) => f.id === hole.id);
    if (!wb.apply({ kind: 'addFeature', partId: part.id, feature: sketch, index })) return;
  }
  const id = sketch.id;
  const frame = await frameOf(wb, id);
  // Meanwhile anything may have happened: another part, an undo.
  const at = wb.part?.features.find((f) => f.id === id);
  const cur = holeIn(wb, holeId);
  if (wb.part?.id !== part.id || at?.type !== 'sketch' || !cur) return;
  if (!frame) return wb.toast('The hole could not be placed there. Try again in a moment.', 'info');
  const [x, y] = positionAt(hit.point, frame, wb.gridStep.get());
  const there = at.entities.find((e) => e.kind === 'point' && e.x === x && e.y === y);
  const pid = there?.id ?? ulid();
  if (!there)
    wb.apply({
      kind: 'updateFeature',
      partId: part.id,
      featureId: id,
      feature: {
        ...at,
        entities: [...at.entities, { id: pid, kind: 'point', construction: false, x, y }],
      },
    });
  const ref: EntityRef = { name: `S${id}:p(${pid})`, kind: 'vertex' };
  const next = applyPick(cur, path, ref, false);
  wb.apply({ kind: 'updateFeature', partId: part.id, featureId: cur.id, feature: next });
  wb.store.squash(mark, `Place ${hole.name}`);
  wb.commit();
  if (path !== '/points') wb.advancePicking(next, '/points');
}
