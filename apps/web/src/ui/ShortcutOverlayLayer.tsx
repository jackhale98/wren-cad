/**
 * Holding Ctrl, Cmd or Alt for 600 ms shows the shortcuts available now (PLAN 9.4, ADR-049).
 * Lazy: the hook and the overlay load right after the app is ready, never on the initial route.
 */

import {
  type KeymapContext,
  type LayoutMap,
  readLayoutMap,
  ShortcutOverlay,
  useModifierHold,
} from '@wren-cad/ui';
import { useEffect, useState } from 'react';
import { APP_COMMANDS } from '../app/input';
import { useObservable } from '../app/observable';
import type { Workbench } from '../app/workbench';

export default function ShortcutOverlayLayer({ wb }: { wb: Workbench }) {
  const input = useObservable(wb.input);
  const ui = useObservable(wb.ui);
  const hold = useModifierHold({ enabled: ui.settings === null });
  const [layout, setLayout] = useState<LayoutMap | null>(null);
  useEffect(() => {
    let live = true;
    void readLayoutMap().then((m) => live && setLayout(m ?? null));
    return () => {
      live = false;
    };
  }, []);
  const inAssembly = useObservable(wb.openAssemblyId) !== null;
  const mode: KeymapContext = ui.sketch ? 'sketch' : inAssembly ? 'assembly' : 'model';
  const contexts: KeymapContext[] = [mode, 'global'];
  // M3.8: how to finish a line chain or spline without Esc (not keymap commands).
  const extras = ui.sketch
    ? [
        {
          id: 'sketch:finish',
          label: 'Finish the line chain or spline',
          group: 'Sketch',
          keys: input.rightClickFinishes !== false ? ['Right click', 'Enter'] : ['Enter'],
        },
      ]
    : [];
  return (
    <ShortcutOverlay
      commands={APP_COMMANDS}
      resolved={input.resolved}
      contexts={contexts}
      visible={hold.visible}
      held={hold.held}
      layout={layout}
      extras={extras}
    />
  );
}
