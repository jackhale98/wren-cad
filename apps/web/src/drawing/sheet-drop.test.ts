/** Which drags can drop a view on a sheet tab: those that move the view, and no other. */

import type { SheetDrag, SheetPointer } from '@wren-cad/ui/drawing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrawingController } from './controller';

const moved = vi.hoisted(() => ({
  drag: null as unknown,
  toSheet: vi.fn(),
}));
vi.mock('./interact', () => ({
  viewMovedBy: (d: unknown) => (d === moved.drag ? 'V' : undefined),
}));
vi.mock('./ops-sheets', () => ({ moveViewToSheet: moved.toSheet }));
const { withSheetDrop } = await import('./sheet-drop');

function controller() {
  const ui = { dropSheet: null as string | null };
  return {
    ui: { get: () => ui },
    patch: (p: object) => Object.assign(ui, p),
    sheet: () => ({ id: 'S1' }),
  } as unknown as DrawingController;
}

const at = { px: { x: 5, y: 5 }, at: [0, 0] } as unknown as SheetPointer;

function overTab(id: string) {
  const tab = { dataset: { sheetTab: id } };
  vi.stubGlobal('document', {
    querySelector: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0 }) }),
    elementFromPoint: () => ({ closest: () => tab }),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  moved.toSheet.mockReset();
});

const spyDrag = () => ({ move: vi.fn(), up: vi.fn(), cancel: vi.fn() }) satisfies SheetDrag;

describe('withSheetDrop', () => {
  it('drops a moved view on another sheet: the move is cancelled and the view goes there', () => {
    overTab('S2');
    const c = controller();
    const drag = spyDrag();
    moved.drag = drag;
    const d = withSheetDrop(c, drag);
    d?.move?.(at);
    expect(c.ui.get().dropSheet).toBe('S2');
    d?.up?.(at, true);
    expect(drag.up).not.toHaveBeenCalled();
    expect(drag.cancel).toHaveBeenCalledTimes(1);
    expect(moved.toSheet).toHaveBeenCalledWith(c, 'V', 'S2');
    expect(c.ui.get().dropSheet).toBeNull();
  });

  it('is an ordinary move over the tab of the current sheet', () => {
    overTab('S1');
    const c = controller();
    const drag = spyDrag();
    moved.drag = drag;
    withSheetDrop(c, drag)?.up?.(at, true);
    expect(drag.up).toHaveBeenCalledTimes(1);
    expect(moved.toSheet).not.toHaveBeenCalled();
  });

  it('leaves every other drag alone: a projection handle, a grip, a dimension', () => {
    const drag = spyDrag();
    moved.drag = null;
    expect(withSheetDrop(controller(), drag)).toBe(drag);
    expect(withSheetDrop(controller(), null)).toBeNull();
  });
});
