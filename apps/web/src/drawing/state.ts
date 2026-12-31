/** UI state of the drawing route (kept outside the document: none of it is saved or undoable). */

import type { Id, Vec2 } from '@wren-cad/contracts';
import type { ImportPlan } from '@wren-cad/drawing';
import type { Built } from './pipeline';

export type DrawingTool =
  | 'select'
  | 'section'
  | 'detail'
  | 'dimension'
  | 'angle'
  | 'ordinate'
  | 'chamfer'
  | 'datum'
  | 'gdt'
  | 'finish'
  | 'note'
  | 'centerLine'
  | 'balloon'
  | 'reattach';

export type DrawingPanel = 'inspector' | 'views' | 'import' | 'attention' | 'sheet' | 'export';

export type Selected =
  /** `path`: of an assembly, the component whose line or cut face was clicked. */
  | { kind: 'view'; id: Id; path?: Id[] }
  | { kind: 'placement'; id: Id }
  | { kind: 'note'; id: Id }
  | { kind: 'table'; id: Id }
  | { kind: 'balloon'; id: Id }
  | { kind: 'mark'; id: Id }
  | { kind: 'cell'; slot: string }
  | null;

/** The first-drawing choice (D10) is made inline on the route, before any drawing exists. */
export type RoutePhase = 'choose' | 'drawing' | 'missing';

/** A dimension tool pick: an edge on a view, with what the kernel's curve says it is. */
export interface EdgePick {
  viewId: Id;
  /**
   * The model edge's name; the outlined face's when `ref` is `face`; the model face a section's
   * cut edge lies on (`cut`); or the exact construction name (`construction`).
   */
  name: string;
  /**
   * What `name` names: a model edge (default), a face (an outline, or a cut edge's face), or a
   * vertex (a construction point).
   */
  ref?: 'edge' | 'face' | 'vertex';
  /** The face the picked curve outlines (`ProjectedCurve.face`): outlines and silhouette seams. */
  face?: string;
  /** M4.1: a section's cut-face edge (`ProjectedCurve.cutFace`): `name` is that model face. */
  cut?: true;
  /** M4.1: construction geometry (ADR-095), `name` is its construction ref name. */
  construction?: true;
  /** In a view of an assembly: the component it is on. */
  path?: Id[];
  /** How the picked run is drawn: visible, a tangent (smooth) edge or a hidden one (M4.1). */
  role?: 'visible' | 'tangent' | 'hidden';
  /** `point`: a construction point (M4.1). `other`: a curve that is neither a line nor an arc. */
  shape: 'line' | 'circle' | 'point' | 'other';
  /** Sheet position of the pick. */
  at: Vec2;
  /** Arcs: the angle they span (radians). */
  sweep?: number;
  /**
   * The curve in the view plane (part mm): a line's ends, a circle's centre and radius, or a
   * point (`centre`, radius 0).
   */
  geom?: { a: Vec2; b: Vec2 } | { centre: Vec2; radius: number; full: boolean };
}

/** Why a dimension between components is not drawn where the view takes them apart. */
export const APART =
  'This view takes the two components apart. Put the dimension in a view that is not exploded';

/** A component's path as a key; '' in a drawing of a part. */
export const pathKey = (path: readonly Id[] | undefined): string => path?.join('/') ?? '';

/** Whether both are on one component: two of the same part have the same names. */
export const sameOwner = (
  a: { path?: readonly Id[] } | undefined,
  b: { path?: readonly Id[] } | undefined,
): boolean => pathKey(a?.path) === pathKey(b?.path);

export interface ToolHint {
  /** The prompt chip text. */
  text: string;
  /** Picks so far, drawn as accents. */
  picks: EdgePick[];
  /** What can be made of the pick right away, as buttons; the first is what is suggested. */
  actions?: HintAction[];
}

export interface HintAction {
  id: 'callout' | 'plain' | 'length' | 'overall' | 'mark' | 'boltCircle';
  label: string;
}

/** A tool's rubber band while it is dragged, in sheet mm. */
export type Ghost =
  /** `marks`: the centres it goes through. */
  | { kind: 'line'; a: Vec2; b: Vec2; marks?: Vec2[] }
  | { kind: 'circle'; at: Vec2; r: number }
  | { kind: 'rect'; min: Vec2; max: Vec2 }
  | null;

export interface ReattachState {
  annotationId: Id;
  /** The new refs picked so far; completes at `needed`. */
  picked: EdgePick[];
  needed: number;
}

export interface DrawingUiState {
  phase: RoutePhase;
  drawingId: Id | null;
  sheetId: Id | null;
  tool: DrawingTool;
  selected: Selected;
  panel: DrawingPanel;
  /** The last successful build (kept while a newer one is pending). */
  built: Built | null;
  /** The model changed and its regen has not arrived: values are shown dimmed, never as current. */
  pending: boolean;
  error: string | null;
  /** What a build waits for, when that can take a while: the parts of an assembly. */
  progress: string | null;
  hint: ToolHint | null;
  ghost: Ghost;
  hover: string | null;
  /** A placement just made that follows the pointer until a click places it. */
  placing: Id | null;
  importPlan: ImportPlan | null;
  importChecked: ReadonlySet<string>;
  /** Views the user chose in the import list, by candidate key. */
  importViews: ReadonlyMap<string, Id>;
  reattach: ReattachState | null;
  /** Placement ids to flash after an import. */
  fresh: readonly Id[];
  toast: { id: number; text: string; tone: 'info' | 'error' } | null;
  exporting: string | null;
  /** Title block slot being edited inline. */
  editingCell: string | null;
  /** The shown edges are the draft; the exact ones are on their way (idle). */
  refining: boolean;
  /** A view is being dragged over this sheet's tab: releasing moves it there (ADR-094). */
  dropSheet: Id | null;
}

export const initialDrawingUi: DrawingUiState = {
  phase: 'drawing',
  drawingId: null,
  sheetId: null,
  tool: 'select',
  selected: null,
  panel: 'inspector',
  built: null,
  pending: false,
  error: null,
  progress: null,
  hint: null,
  ghost: null,
  hover: null,
  placing: null,
  importPlan: null,
  importChecked: new Set(),
  importViews: new Map(),
  reattach: null,
  fresh: [],
  toast: null,
  exporting: null,
  editingCell: null,
  refining: false,
  dropSheet: null,
};
