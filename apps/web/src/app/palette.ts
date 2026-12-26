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
  'new-assembly': 'editFeatures',
};

/** Commands about the open part: an assembly leaves them out. */
const OF_A_PART: ReadonlySet<string> = new Set([
  'box',
  'cylinder',
  'plane',
  'boolean',
  'flat-history',
  'new-drawing',
  'duplicate-part',
  'origin-planes',
  'view-normal', // nothing in an assembly selects a face; its ring and the 8 key do it
]);

export function allowedCommands(
  commands: readonly PaletteCommand[],
  caps: DeviceCapabilities,
  inAssembly = false,
): PaletteCommand[] {
  return commands.filter((c) => {
    if (inAssembly && OF_A_PART.has(c.id)) return false;
    const need = NEEDS[c.id];
    return need === undefined || caps[need] === true;
  });
}
