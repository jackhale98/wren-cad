/**
 * Free notes on a sheet: general notes, a tightening torque, an instruction. They belong to the
 * drawing, not to the model, and stand where they were put, in drawings of parts and assemblies.
 */

import type { Id, SheetNote, Vec2 } from '@wren-cad/contracts';
import type { SheetDrag } from '@wren-cad/ui/drawing';
import type { DrawingController } from './controller';
import { host } from './host';
import { previewDrag } from './preview-drag';

const NEW_TEXT = 'NOTE';

/** A new note with its top left corner at `at`, selected, to be typed in the inspector. */
export function addSheetNote(c: DrawingController, at: Vec2): boolean {
  const d = c.drawing();
  const sheet = c.sheet();
  if (!d || !sheet) return false;
  const position: Vec2 = [Math.round(at[0] * 10) / 10, Math.round(at[1] * 10) / 10];
  const note: SheetNote = { id: host.ulid(), sheetId: sheet.id, position, text: NEW_TEXT };
  if (!c.apply({ kind: 'addSheetNote', drawingId: d.id, note }, 'Add note')) return false;
  c.setTool('select');
  c.select({ kind: 'note', id: note.id });
  return true;
}

export function updateSheetNote(
  c: DrawingController,
  note: SheetNote,
  label: string,
  key?: string,
): boolean {
  const d = c.drawing();
  return !!d && c.apply({ kind: 'updateSheetNote', drawingId: d.id, note }, label, key);
}

export function removeSheetNote(c: DrawingController, noteId: Id): void {
  const d = c.drawing();
  if (d && c.apply({ kind: 'removeSheetNote', drawingId: d.id, noteId }, 'Delete note'))
    c.select(null);
}

export function moveSheetNote(c: DrawingController, id: Id, start: Vec2): SheetDrag {
  return previewDrag(c, { move: { sources: [`note:${id}`] } }, (p) => {
    const d: Vec2 = [p.at[0] - start[0], p.at[1] - start[1]];
    return {
      frame: { dx: d[0], dy: d[1] },
      commit: () => {
        const cur = c.drawing()?.notes.find((n) => n.id === id);
        if (!cur) return;
        const position: Vec2 = [cur.position[0] + d[0], cur.position[1] + d[1]];
        updateSheetNote(c, { ...cur, position }, 'Move note', `drag:note:${id}`);
      },
    };
  });
}
