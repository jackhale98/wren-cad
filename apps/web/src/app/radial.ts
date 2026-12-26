/**
 * What the radial menu offers (PLAN 9.4, ADR-049): at most seven items by selection type, plus the
 * fixed Repeat slot the menu draws itself. Pure: the lazy layer adds labels and icons.
 *
 * Ids are the app's: a model tool id (`pushPull`), a bubble action (`cut`, `section`), a view
 * action (`fit`, `iso`, `undo`, `redo`) or, in a sketch, `sketch:<tool>` and `sketch:finish`.
 */

import type { PickKind } from '@wren-cad/contracts';

export interface RadialSelection {
  kind: PickKind;
  /** Faces: flat. */
  planar?: boolean;
}

export const MAX_RADIAL_ITEMS = 7;

/**
 * One face is selected (a right click selects the face under it): edit the feature that made
 * the face, and the sketch that feature was made from (owner, 2026-11-23).
 */
export const RADIAL_EDIT_FEATURE = 'edit:feature';
export const RADIAL_EDIT_SKETCH = 'edit:sketch';

/** What the selected face came from, as far as the menu needs to know. */
export interface RadialOwner {
  /** A feature made the face (false for nothing known, e.g. no persistent name yet). */
  feature: boolean;
  /** That feature consumed a sketch. */
  sketch: boolean;
}

/** Turns the view until the face lies straight in front (owner, 2026-12-26; `face-view.ts`). */
export const RADIAL_NORMAL = 'normal';

/** Dropped first, in this order, when a ring is too full. */
const YIELDS = ['section', 'draft', 'shell'] as const;

function withEdit(base: string[], owner: RadialOwner | undefined): string[] {
  const extra = [
    ...(owner?.feature ? [RADIAL_EDIT_FEATURE] : []),
    ...(owner?.sketch ? [RADIAL_EDIT_SKETCH] : []),
  ];
  const out = [...base];
  for (const y of YIELDS) {
    if (out.length + extra.length <= MAX_RADIAL_ITEMS) break;
    const i = out.indexOf(y);
    if (i >= 0) out.splice(i, 1);
  }
  return [...out, ...extra].slice(0, MAX_RADIAL_ITEMS);
}

/**
 * A tool is waiting for a pick (a prompt, a pick field): the ring only changes the view, so that
 * opening it never disturbs the pick. `flat`: it was opened on a flat face.
 */
export function pickingRadialIds(flat: boolean): string[] {
  return [...(flat ? [RADIAL_NORMAL] : []), 'fit', 'iso', 'undo', 'redo'];
}

/** The radial item that groups the features picked in the tree into a new folder (M3.6). */
export const RADIAL_ADD_FOLDER = 'folder:add';

/**
 * Model mode, by what is selected. `folderable`: several features are picked in the feature tree
 * and they can become one folder. Nothing in the viewport is selected then, so the menu leads with
 * "Add to new folder". The radial has no room for a reason, so when the picks cannot be grouped
 * (not a contiguous run, already in a folder) the item is left out; the tree's menu and the
 * palette name the reason.
 */
export function modelRadialIds(
  sel: readonly RadialSelection[],
  opts: { folderable?: boolean; owner?: RadialOwner } = {},
): string[] {
  if (sel.length === 0 && opts.folderable)
    return [RADIAL_ADD_FOLDER, 'measure', 'section', 'fit', 'iso', 'undo', 'redo'];
  if (sel.length === 0) return ['sketch', 'measure', 'section', 'fit', 'iso', 'undo', 'redo'];
  const all = (k: PickKind) => sel.every((s) => s.kind === k);
  const planar = sel.every((s) => s.planar === true);
  if (all('region')) return ['extrude', 'cut', 'revolve', 'sweep'];
  if (all('edge')) return ['fillet', 'chamfer', 'measure'];
  if (all('vertex')) return ['measure', 'plane', 'axis', 'point'];
  if (all('face')) {
    if (sel.length === 1)
      return withEdit(
        planar
          ? ['sketch', 'pushPull', 'hole', RADIAL_NORMAL, 'shell', 'draft', 'measure', 'section']
          : ['thread', 'shell', 'draft', 'measure'],
        opts.owner,
      );
    return planar ? ['pushPull', 'shell', 'draft', 'measure'] : ['shell', 'draft', 'measure'];
  }
  return ['measure', 'fit', 'undo', 'redo'];
}

/**
 * An open assembly (M6 6.3), by what is selected in it. `assembly:*` go to its session. `flat`: the
 * ring was opened on a flat face. The other mates are in the bar, the palette and on their keys.
 */
export function assemblyRadialIds(
  sel: 'nothing' | 'mate' | 'component' | 'components',
  flat = false,
): string[] {
  if (sel === 'nothing')
    return [
      'assembly:insert',
      'assembly:fasten',
      'assembly:revolute',
      'section',
      'fit',
      'undo',
      'redo',
    ];
  if (sel === 'mate') return ['assembly:flip', 'assembly:delete', 'fit', 'undo'];
  return [
    'assembly:fasten',
    'assembly:fix',
    'assembly:hide',
    ...(sel === 'component' ? ['assembly:open'] : []),
    'assembly:delete',
    'fit',
    ...(flat ? [RADIAL_NORMAL] : []),
  ];
}

/** Sketch mode: the drawing tools, then Dimension and Finish. */
export function sketchRadialIds(): string[] {
  return [
    'sketch:line',
    'sketch:circle',
    'sketch:arc',
    'sketch:rectangle',
    'sketch:dimension',
    'sketch:splineThrough',
    'sketch:finish',
  ];
}

/** The tool a sketch radial id starts (null for Finish). */
export function sketchToolOf(id: string): string | null {
  return id.startsWith('sketch:') && id !== 'sketch:finish' ? id.slice('sketch:'.length) : null;
}
