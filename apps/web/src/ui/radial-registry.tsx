/**
 * Labels and icons for the radial menu's commands (the registry the editor and the layer share).
 * Lazy with the layer and the settings panel.
 */

import {
  type RadialEditorCommand,
  type RadialItem,
  RevoluteIcon,
  sketchCurveTools,
  sketchTools,
  tools,
} from '@wren-cad/ui';
import {
  Anchor,
  CircleMinus,
  EyeOff,
  FlipVertical2,
  FolderInput,
  Link2,
  Maximize,
  PackageOpen,
  PackagePlus,
  PenLine,
  Redo2,
  ScanEye,
  Scissors,
  SlidersHorizontal,
  Trash2,
  Undo2,
  Box as ViewIcon,
  X as XIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import {
  RADIAL_ADD_FOLDER,
  RADIAL_EDIT_FEATURE,
  RADIAL_EDIT_SKETCH,
  RADIAL_NORMAL,
} from '../app/radial';
import { registryIds } from '../app/radial-config';

const ic = 'size-[18px]';

const EXTRA: Record<string, { label: string; icon: ReactNode }> = {
  [RADIAL_ADD_FOLDER]: {
    label: 'Add to new folder',
    icon: <FolderInput className={ic} aria-hidden />,
  },
  [RADIAL_EDIT_FEATURE]: {
    label: 'Edit feature',
    icon: <SlidersHorizontal className={ic} aria-hidden />,
  },
  [RADIAL_EDIT_SKETCH]: { label: 'Edit sketch', icon: <PenLine className={ic} aria-hidden /> },
  cut: { label: 'Cut', icon: <CircleMinus className={ic} aria-hidden /> },
  section: { label: 'Section', icon: <Scissors className={ic} aria-hidden /> },
  fit: { label: 'Fit view', icon: <Maximize className={ic} aria-hidden /> },
  iso: { label: 'Isometric', icon: <ViewIcon className={ic} aria-hidden /> },
  [RADIAL_NORMAL]: { label: 'Normal to', icon: <ScanEye className={ic} aria-hidden /> },
  undo: { label: 'Undo', icon: <Undo2 className={ic} aria-hidden /> },
  redo: { label: 'Redo', icon: <Redo2 className={ic} aria-hidden /> },
  'assembly:insert': {
    label: 'Insert',
    icon: <PackagePlus className={ic} aria-hidden />,
  },
  'assembly:fasten': { label: 'Fasten', icon: <Link2 className={ic} aria-hidden /> },
  'assembly:revolute': { label: 'Revolute', icon: <RevoluteIcon className={ic} aria-hidden /> },
  'assembly:fix': { label: 'Fix or free', icon: <Anchor className={ic} aria-hidden /> },
  'assembly:hide': { label: 'Hide', icon: <EyeOff className={ic} aria-hidden /> },
  'assembly:open': { label: 'Open', icon: <PackageOpen className={ic} aria-hidden /> },
  'assembly:flip': { label: 'Flip', icon: <FlipVertical2 className={ic} aria-hidden /> },
  'assembly:delete': { label: 'Delete', icon: <Trash2 className={ic} aria-hidden /> },
  'sketch:finish': { label: 'Finish sketch', icon: <XIcon className={ic} aria-hidden /> },
};

export function itemFor(id: string): RadialItem {
  const extra = EXTRA[id];
  if (extra) return { id, ...extra };
  if (id.startsWith('sketch:')) {
    const tool = id.slice(7);
    const spec = [...sketchTools, ...sketchCurveTools].find((t) => t.id === tool);
    if (spec) return { id, label: spec.label, icon: spec.icon };
  }
  const t = tools.find((x) => x.id === id);
  if (t) return { id, label: t.label, icon: <t.Icon className={ic} aria-hidden /> };
  return { id, label: id };
}

const GROUP_VIEW = new Set(['fit', 'iso', RADIAL_NORMAL, 'undo', 'redo']);

/** Everything a ring may hold in a mode, for the editor's list. */
export function registryCommands(sketch: boolean): RadialEditorCommand[] {
  return registryIds(sketch).map((id) => {
    const it = itemFor(id);
    const group = GROUP_VIEW.has(id) ? 'View and history' : sketch ? 'Sketch' : 'Modeling';
    return { id, label: it.label, group, ...(it.icon ? { icon: it.icon } : {}) };
  });
}
