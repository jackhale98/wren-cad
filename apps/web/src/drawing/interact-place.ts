/**
 * A new dimension follows the pointer until a click places it (mouse and Pencil hover); a tap has no
 * pointer to follow, so on touch it is placed at once and dragged like any other. The dimension is
 * in the drawing from the start, as one uncommitted edit: the click that places it completes that
 * one undo step, and Escape takes it back.
 */

import type { Id } from '@wren-cad/contracts';
import type { SheetDrag, SheetPointer } from '@wren-cad/ui/drawing';
import type { DrawingController } from './controller';
import { movePlacement } from './interact';

const drags = new WeakMap<DrawingController, { id: Id; drag: SheetDrag }>();

/** The edit group of a placement being made or dragged: one undo step. */
export const placingKey = (id: Id) => `drag:placement:${id}`;

const PLACE = 'Click where the dimension goes; Esc drops it';

/** Starts following: `id` was just added under `placingKey(id)`. */
export function startPlacing(c: DrawingController, id: Id): void {
  c.patch({ placing: id, hover: null, hint: { text: PLACE, picks: [] } });
}

function dragOf(c: DrawingController, id: Id, p: SheetPointer): SheetDrag | null {
  const now = drags.get(c);
  if (now?.id === id) return now.drag;
  const box = c.built()?.build.placed.find((x) => x.placementId === id)?.textBox ?? [];
  if (box.length === 0) return null; // the build with it is on its way
  // Held by the middle of its text, so the text goes where the pointer is.
  const at = [0, 1].map((k) => box.reduce((s, v) => s + (v[k] as number), 0) / box.length);
  const drag = movePlacement(c, id, { ...p, at: [at[0] as number, at[1] as number] }, false);
  drags.set(c, { id, drag });
  return drag;
}

/** The pointer moved with a dimension on it. `false` when there is none. */
export function followPointer(c: DrawingController, p: SheetPointer | null): boolean {
  const id = c.ui.get().placing;
  if (!id) return false;
  if (p) dragOf(c, id, p)?.move?.(p);
  return true;
}

/** Lets go of it where it is (another tool, or the click that places it). */
export function endPlacing(c: DrawingController, at?: SheetPointer): void {
  const id = c.ui.get().placing;
  if (!id) return;
  const drag = at ? dragOf(c, id, at) : drags.get(c)?.drag;
  drags.delete(c);
  if (at) drag?.up?.(at, true);
  else drag?.cancel?.();
  c.commit();
  c.patch({ placing: null, hint: null });
}

/** Escape: the dimension was never made. */
export function dropPlacing(c: DrawingController): boolean {
  const id = c.ui.get().placing;
  if (!id) return false;
  drags.get(c)?.drag.cancel?.();
  drags.delete(c);
  c.cancelEdit(placingKey(id));
  c.patch({ placing: null, hint: null, selected: null });
  return true;
}
