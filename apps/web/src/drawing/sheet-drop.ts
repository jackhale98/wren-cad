/**
 * Dragging a view onto a sheet tab moves it to that sheet (ADR-094). This wraps whatever drag a
 * press on the sheet started without changing it: while a view is being moved, the
 * pointer is checked against the sheet tabs (they sit outside the viewer, which keeps the
 * pointer captured); released over another sheet's tab, the move is cancelled (the view goes back
 * where it was, nothing in history) and `moveViewToSheet` moves it there in one undo step.
 */

import type { SheetDrag } from '@wren-cad/ui/drawing';
import type { DrawingController } from './controller';
import { viewMovedBy } from './interact';
import { moveViewToSheet } from './ops-sheets';

/** The sheet tab under a viewer-relative point, if any (and not the current sheet's). */
function tabAt(c: DrawingController, px: { x: number; y: number }): string | null {
  const viewer = document.querySelector<HTMLElement>('[data-testid="sheet-viewer"]');
  if (!viewer || typeof document.elementFromPoint !== 'function') return null;
  const r = viewer.getBoundingClientRect();
  const el = document.elementFromPoint(r.left + px.x, r.top + px.y);
  const tab = el?.closest<HTMLElement>('[data-sheet-tab]');
  const id = tab?.dataset.sheetTab ?? null;
  return id && id !== c.sheet()?.id ? id : null;
}

/** `drag` (what `beginInteraction` returned), able to drop a moved view on a tab. */
export function withSheetDrop(c: DrawingController, drag: SheetDrag | null): SheetDrag | null {
  const viewId = drag ? viewMovedBy(drag) : undefined;
  if (!drag || !viewId) return drag;
  const setDrop = (id: string | null) => {
    if (c.ui.get().dropSheet !== id) c.patch({ dropSheet: id });
  };
  return {
    move(q) {
      setDrop(tabAt(c, q.px));
      drag.move?.(q);
    },
    up(q, moved) {
      const target = moved ? tabAt(c, q.px) : null;
      setDrop(null);
      if (!target) {
        drag.up?.(q, moved);
        return;
      }
      drag.cancel?.();
      moveViewToSheet(c, viewId, target);
    },
    cancel() {
      setDrop(null);
      drag.cancel?.();
    },
  };
}
