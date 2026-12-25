/**
 * What the command palette offers on this device (ADR-101): the review layout can look, measure,
 * change values and open files, so commands that add or arrange features or drawings are left out
 * there. The tools follow the same rule through `enabledTools`.
 */

import type { DeviceCapabilities } from '@wren-cad/contracts';
import { type PaletteCommand, type ToolId, TREE_COMMAND_IDS } from '@wren-cad/ui';

/** Tools that only look at the model. */
export const VIEW_TOOLS: readonly ToolId[] = ['measure', 'section'];

const NEEDS: Readonly<Record<string, keyof DeviceCapabilities>> = {
  box: 'editFeatures',
  cylinder: 'editFeatures',
  plane: 'editFeatures',
  boolean: 'editFeatures',
  [TREE_COMMAND_IDS.addToFolder]: 'editFeatures',
  'new-drawing': 'editDrawings',
  'new-part': 'editFeatures',
  'duplicate-part': 'editFeatures',
};

export function allowedCommands(
  commands: readonly PaletteCommand[],
  caps: DeviceCapabilities,
): PaletteCommand[] {
  return commands.filter((c) => {
    const need = NEEDS[c.id];
    return need === undefined || caps[need] === true;
  });
}
