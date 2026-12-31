import { resolveKeymap } from '@wren-cad/ui';
import { describe, expect, it, vi } from 'vitest';
import { APP_COMMANDS } from './input';
import { onKey } from './keyboard';
import type { Workbench } from './workbench';

/** As much of the app as a view key needs. */
function bench(ui: Record<string, unknown> = {}, assembly: object | null = null) {
  const viewport = { fitAll: vi.fn(), setView: vi.fn() };
  const wb = {
    ui: { get: () => ({ sketch: null, drawing: null, picking: null, radial: null, ...ui }) },
    input: { get: () => ({ resolved: resolveKeymap(APP_COMMANDS, {}) }) },
    assembly,
    viewport,
    sketch: null,
  } as unknown as Workbench;
  const press = (code: string, tagName = 'BODY') => {
    const e = { code, key: code, target: { tagName }, preventDefault: vi.fn() };
    onKey(wb, e as unknown as KeyboardEvent);
    return e.preventDefault.mock.calls.length > 0;
  };
  return { viewport, press };
}

describe('Home fits the view', () => {
  it.each([
    ['a part', bench()],
    ['an assembly', bench({}, {})],
    ['a sketch', bench({ sketch: {} })],
  ])('in %s', (_, b) => {
    expect(b.press('Home')).toBe(true); // and does not scroll the page
    expect(b.viewport.fitAll).toHaveBeenCalledExactlyOnceWith(true);
    expect(b.viewport.setView).not.toHaveBeenCalled();
  });

  it('but belongs to a field that has the focus, and to a drawing', () => {
    const typing = bench();
    typing.press('Home', 'INPUT');
    const drawing = bench({ drawing: {} });
    drawing.press('Home');
    for (const b of [typing, drawing]) expect(b.viewport.fitAll).not.toHaveBeenCalled();
  });
});
