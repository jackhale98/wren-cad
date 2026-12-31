/**
 * Viewport engine API (PLAN §4, §9). Lead-owned.
 *
 * The viewport is imperative three.js, created once per canvas and driven by the app; React only
 * renders chrome around it. Meshes arrive as `MeshBuffers` transferred from the kernel worker.
 */

import type { Frame, Id, Vec2, Vec3 } from './document';
import type { MeshBuffers } from './kernel';
import type { SketchResult } from './modeling';
import type { DofState } from './sketch';

export type RenderBackend = 'webgpu' | 'webgl2';

export interface ViewportOptions {
  /** Force a backend (CI forces `webgl2` for deterministic screenshots). Default: try WebGPU. */
  backend?: RenderBackend | 'auto';
  /** Device pixel ratio cap (tablets/phones cap lower). */
  maxPixelRatio?: number;
  /** Light/dark theme drives background and edge colours. */
  theme?: 'light' | 'dark';
  /** Disable camera animation/damping when true; when omitted the engine follows the system
   *  `prefers-reduced-motion` setting (and reacts to changes). */
  reducedMotion?: boolean;
  /** Show the view cube (top-right). Default true. */
  viewCube?: boolean;
}

export type StandardView = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'iso';

export interface ViewportStats {
  backend: RenderBackend;
  /** Rolling average CPU frame time, ms. */
  frameMs: number;
  triangles: number;
  drawCalls: number;
}

export interface BodyDisplay {
  /** CSS hex colour. */
  color?: string;
  visible?: boolean;
  /** 0–1. */
  opacity?: number;
}

// ---- M1: picking, selection, sketch overlays -----------------------------------------------

export type PickKind =
  | 'face'
  | 'edge'
  | 'vertex'
  | 'sketchCurve'
  | 'sketchPoint'
  | 'region'
  /** M2: a draggable handle (`entity` = handle id). */
  | 'handle';

/** What is under a screen point. `index` is the ordinal in the body's MeshBuffers face/edge ranges. */
export interface PickHit {
  bodyId: string;
  /**
   * M6: the instance hit, as in `EntityRef.path`: outermost first, down to the part `bodyId` and
   * `index` belong to. Absent for geometry that is not an instance's.
   */
  path?: Id[];
  kind: PickKind;
  /** Face/edge ordinal (MeshBuffers), vertex ordinal, or region ordinal for sketches. */
  index: number;
  /** Sketch entity id for sketch picks. */
  entity?: string;
  /** World point (mm) and surface normal at the hit. */
  point: Vec3;
  normal?: Vec3;
  /** Screen distance in CSS px from the query point (edges/vertices are picked within a tolerance). */
  distancePx: number;
  /** M3.5: distance from the camera along the pick ray, mm (stable "Which one?" ordering). */
  depth?: number;
}

export interface PickOptions {
  kinds?: PickKind[];
  /** Pick radius in CSS px for edges/vertices/sketch curves. Touch ≈ 22, pen ≈ 10, mouse ≈ 6. */
  tolerancePx?: number;
  /** Return all candidates within tolerance sorted by distance (for the "Which one?" chooser). */
  all?: boolean;
}

export interface HighlightItem {
  bodyId: string;
  /** M6: the instance whose body this is (`PickHit.path`). */
  path?: readonly Id[];
  kind: PickKind;
  index: number;
  entity?: string;
}

export interface SketchOverlay {
  sketch: SketchResult;
  /** DOF colouring per entity (PLAN §9.5). */
  dof?: Record<string, DofState>;
  /** Entities to draw as conflicting (red). */
  conflicting?: string[];
  /**
   * Model edges the sketch can be drawn to but does not have (the face it lies on): a thin faint
   * line and no dots. They are picked like the rest.
   */
  faint?: string[];
  /** True while editing this sketch: camera looks at the plane, other geometry dims. */
  active?: boolean;
}

export interface Viewport {
  readonly backend: RenderBackend;
  /** Add or replace a body's render buffers. `id` is an app-level body id (e.g. part id). */
  setBody(id: string, mesh: MeshBuffers, display?: BodyDisplay): void;
  removeBody(id: string): void;
  setDisplay(id: string, display: BodyDisplay): void;
  /** Frame all visible geometry. `animate` is ignored when reducedMotion is on. */
  /** Fits the bodies; `includeOverlay` also fits the M2.5 compare overlay's bounds. */
  fitAll(animate?: boolean, options?: { includeOverlay?: boolean }): void;
  setView(view: StandardView, animate?: boolean): void;
  setTheme(theme: 'light' | 'dark'): void;
  /** Must be called when the canvas' CSS size changes (the engine also observes it). */
  resize(): void;
  /** Resolves after the next frame has been presented (used by tests and perf probes). */
  nextFrame(): Promise<void>;
  stats(): ViewportStats;
  dispose(): void;
}

export type CreateViewport = (
  canvas: HTMLCanvasElement,
  options?: ViewportOptions,
) => Promise<Viewport>;

/**
 * M1 surface (picking, selection, sketch overlays). Implemented by packages/viewport in M1;
 * `createViewport` will return this type once it lands, then this folds into `Viewport`.
 */
/**
 * Screen coordinates in this API are canvas-relative CSS pixels. For sketch picks/highlights,
 * `bodyId` is the sketch feature id and `entity` the sketch entity id or region name.
 */
export interface InteractiveViewport extends Viewport {
  /** Resolves once the face ID buffer is current (tests; picking is always correct regardless). */
  whenPickReady(): Promise<void>;
  /** Looks along `dir` (from the camera toward the target), animated unless reduced motion. */
  setViewDirection(dir: Vec3, animate?: boolean): void;
  /** Rendering context lost/restored (WebGL context or WebGPU device). The app decides to recreate. */
  on(event: 'contextlost' | 'contextrestored', listener: () => void): () => void;
  /** Synchronous CPU/GPU pick (ID buffer + BVH). Returns null/[] when nothing is within tolerance. */
  pick(x: number, y: number, options?: PickOptions): PickHit[];
  /** Selected (accent) and preselected (hover/press) highlights; replaces previous sets. */
  setHighlights(highlights: { selected: HighlightItem[]; preselected: HighlightItem[] }): void;
  /** Adds/replaces a sketch overlay by feature id; `null` removes it. */
  setSketch(featureId: string, overlay: SketchOverlay | null): void;
  /** Last-good geometry shown translucent while a feature is in error (PLAN §9.2); `null` clears. */
  setGhost(bodyId: string, mesh: MeshBuffers | null): void;
  /** Unprojects a screen point onto a plane (sketching); null if parallel to the view ray. */
  screenToPlane(
    x: number,
    y: number,
    plane: { origin: Vec3; x: Vec3; y: Vec3; z: Vec3 },
  ): Vec2 | null;
  /** Projects a world point to CSS px (HTML overlays: dimension labels, context bubble). */
  worldToScreen(point: Vec3): { x: number; y: number; visible: boolean };
  /**
   * Aligns the camera normal to a plane (enter sketch) with an animated transition. What the camera
   * turns around stays centred; with `focus` (a flat face) its centre does instead, at the present
   * scale, or as far back as it takes to show all of `radius`.
   */
  lookAtPlane(
    plane: { origin: Vec3; x: Vec3; y: Vec3; z: Vec3 },
    animate?: boolean,
    focus?: { center: Vec3; radius: number },
  ): void;
}

// ---- M2: touch & tablet (PLAN §9.2, §9.3, §12 M2) ------------------------------------------

/**
 * Discrete gestures the viewport recognises; continuous ones (orbit, pan, pinch-zoom, twist-roll)
 * it applies to the camera itself. The app decides what a gesture means (double-tap on geometry =
 * zoom to it, two-finger tap = undo…). Coordinates are canvas-relative CSS px.
 */
/*
 * Semantics: a double-tap emits `tap` on the first lift, then `doubleTap` instead of a second
 * `tap`. Mouse primary-button taps are reported too. With `InputPolicy.penDraws`, pen pointers
 * emit no gestures (the app handles them via its own canvas pointer listeners). Until the app
 * subscribes with `onGesture`, a double-tap still fits the view; after that the viewport never
 * acts on gestures itself.
 */
export interface ViewportGesture {
  /**
   * M3.5: `contextMenu` = a secondary-button press released within the drag threshold (the app
   * opens its radial menu there; a drag past the threshold navigates instead). `setPivot` = a
   * middle-button click on geometry under the `middleClickSetsPivot` preset (the viewport has
   * already moved its pivot; the app may confirm it).
   */
  kind:
    | 'tap'
    | 'doubleTap'
    | 'longPress'
    | 'twoFingerTap'
    | 'threeFingerTap'
    | 'contextMenu'
    | 'setPivot';
  x: number;
  y: number;
  pointerType: 'mouse' | 'pen' | 'touch';
  /** `contextMenu` under `rightOrbitRepeat`: a quick click that means "repeat the last command". */
  repeat?: boolean;
  /**
   * The pointer that made the gesture, for `longPress` / `contextMenu` raised while it is still
   * down (touch long-press): the radial menu tracks it until it lifts.
   */
  pointerId?: number;
}

/**
 * Input policy (PLAN §9.3). With `penDraws`, pen pointers never orbit: the app receives them for
 * drawing/selecting, fingers keep navigating, and touch taps/long-presses are suppressed while a
 * pen is in contact and for `palmRejectMs` after (palm rejection). Default: pen behaves like mouse.
 */
export interface InputPolicy {
  penDraws: boolean;
  palmRejectMs?: number;
}

/** A section plane through the model (PLAN §9.1 phone: section). Caps are filled solid. */
export interface SectionPlane {
  origin: Vec3;
  /** Unit normal; geometry on the +normal side is clipped away. */
  normal: Vec3;
  caps?: boolean;
}

/**
 * Same-frame preview geometry (PLAN §9.2 live previews, §10 ≤ 16 ms). `prism` is built by the
 * viewport from the faces it already holds (no kernel round trip): the faces translated by
 * `direction · distance`, joined to their originals by side walls; negative distance previews a
 * cut. Updating `distance` must not allocate per frame beyond the first build.
 */
export type PreviewSpec =
  | {
      kind: 'prism';
      bodyId: string;
      /** Face ordinals in that body's MeshBuffers. */
      faces: number[];
      /** Unit vector (usually the face normal). */
      direction: Vec3;
      /** mm; sign gives add (+) / cut (−) styling. */
      distance: number;
    }
  | { kind: 'mesh'; mesh: MeshBuffers; opacity?: number };

/** Change preview (ADR-103): what a feature does to the body. `modify` reshapes faces that stay. */
export type FeatureEffect = 'add' | 'cut' | 'modify';

/** Change preview (ADR-103): the faces the edited feature made, tinted by effect. */
export interface FeatureTint {
  effect: FeatureEffect;
  /** Face ordinals per body (the app derives them from the faces' persistent names). */
  faces: ReadonlyArray<{ bodyId: string; faces: readonly number[] }>;
}

/** Change preview (ADR-103): the volume a profile sweeps, drawn before the kernel answers. */
export interface RegionPrismSpec {
  /** Sketch region meshes (world space, on the sketch plane). */
  regions: readonly MeshBuffers[];
  /** Unit vector the profile is swept along (already flipped for "reverse"). */
  direction: Vec3;
  /** Sweep length, mm (> 0). */
  distance: number;
  /** Start of the sweep along `direction`, mm (-distance / 2 for a symmetric extrude). */
  offset?: number;
  effect: 'add' | 'cut';
}

/**
 * A draggable handle drawn on top of geometry (push/pull arrow, later gizmos). Handles are picked
 * before anything else as `{ kind: 'handle', bodyId: <id>, entity: <id>, index: 0 }`; a press
 * that starts on a handle never moves the camera.
 */
export type HandleSpec = {
  kind: 'arrow';
  origin: Vec3;
  direction: Vec3;
  /** On-screen length in CSS px (default 84), constant while zooming. */
  length?: number;
};

/** Simple world-space annotation geometry (measure results, attention markers). Labels are app HTML. */
export interface Marker {
  kind: 'point' | 'line' | 'polyline';
  points: Vec3[];
  tone?: 'accent' | 'muted' | 'warning' | 'error';
  dashed?: boolean;
}

export interface CameraChange {
  position: Vec3;
  target: Vec3;
  /** True while transitioning/damping or under a pointer. */
  moving: boolean;
}

// ---- M3.5: navigation and box selection (research report "CAD UI feedback and lessons") -----

/**
 * Mouse navigation presets, named by behaviour, never by product (ADR-046). Left drag is never
 * navigation: the app owns it (pick, box select, sketch tools). Wheel zooms toward the cursor.
 * - `rightOrbit` (default): right drag orbits, middle drag pans, right click = `contextMenu`.
 * - `middleOrbit`: middle drag orbits, Ctrl+middle pans, middle click on geometry sets the pivot,
 *   right click = `contextMenu` (users of most desktop MCAD tools).
 * - `middlePan`: middle drag pans, Shift+middle orbits, right click = `contextMenu`.
 * - `rightOrbitRepeat`: as `rightOrbit`, but a right click emits `contextMenu` only after a hold;
 *   a quick right click is reported as `contextMenu` with `repeat: true` (repeat last command).
 */
export type NavigationPreset = 'rightOrbit' | 'middleOrbit' | 'middlePan' | 'rightOrbitRepeat';

export interface NavigationOptions {
  preset: NavigationPreset;
  /**
   * `turntable` (default): the model's up axis (+Z) stays vertical on screen. `trackball`: free
   * rotation about the screen axes, no up axis, no pole stop.
   */
  orbit: 'turntable' | 'trackball';
  /**
   * Where orbit turns: `cursor` (default) = the surface point under the pointer when the drag
   * starts, falling back to the centre of the visible bodies' bounds (never a stale or off-screen
   * point); `center` = always the visible bodies' centre. Touch orbit uses the first finger.
   */
  pivot: 'cursor' | 'center';
  /** Show the pivot marker while orbiting. Default true. */
  showPivot: boolean;
  /** Reverse the wheel / pinch zoom direction. Default false. */
  invertZoom: boolean;
  /** Orbit gain multiplier, 0.25–4. Default 1. */
  rotateSpeed: number;
  /**
   * ADR-098 (owner, 2026-11-12): `orthographic` (default) keeps parallel edges parallel, so a
   * hole seen straight on shows no wall and sizes do not change with depth, as MCAD users
   * expect. `perspective` is the 35° camera Wren used before, for presentation. Every navigation
   * input (wheel and pinch zoom toward the cursor, cursor-pivot orbit, pan, fit, 3D mouse) behaves
   * the same in both; switching keeps what is on screen (same target, same apparent size).
   */
  projection: 'orthographic' | 'perspective';
}

export const DEFAULT_NAVIGATION: NavigationOptions = {
  preset: 'rightOrbit',
  orbit: 'turntable',
  pivot: 'cursor',
  showPivot: true,
  invertZoom: false,
  rotateSpeed: 1,
  projection: 'orthographic',
};

/** A screen rectangle in canvas CSS px (any corner order). */
export interface ScreenRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RectPickOptions {
  /**
   * `window`: only what lies entirely inside (drag left → right); `crossing`: anything the
   * rectangle touches (drag right → left). The app picks the mode from the drag direction.
   */
  mode: 'window' | 'crossing';
  kinds?: PickKind[];
  /** Ignore geometry hidden behind other faces (default true). */
  visibleOnly?: boolean;
}

/** M2 surface; folds into `InteractiveViewport` once implemented. */
/** Canvas px covered on each side by floating chrome (ADR-086). */
export interface FrameInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface TouchViewport extends InteractiveViewport {
  setInputPolicy(policy: InputPolicy): void;
  /** Discrete gestures; returns an unsubscribe function. */
  onGesture(listener: (g: ViewportGesture) => void): () => void;
  /** Camera moved (throttled to one call per frame), for HTML overlays such as the context bubble. */
  onCamera(listener: (c: CameraChange) => void): () => void;
  /** True while the camera is transitioning, damping or under a pointer. */
  isCameraMoving(): boolean;
  /** Animated zoom so `point` is centred and `radius` mm fills about half the view. */
  zoomTo(point: Vec3, radius: number, animate?: boolean): void;
  setSection(section: SectionPlane | null): void;
  /**
   * M3.8 (ADR-086): canvas px covered by floating chrome (top bar, bottom sheet, overlay stack).
   * Fits and the view cube use the uncovered area, so the model is framed where it can be seen.
   */
  setFrameInsets?(insets: Partial<FrameInsets>): void;
  /** Millimetres between two lines of the grid (it follows the size of the model). */
  gridStep?(): number;
  /** Adds/replaces a preview by id; `null` removes it. */
  setPreview(id: string, preview: PreviewSpec | null): void;
  setHandle(id: string, handle: HandleSpec | null): void;
  setMarkers(id: string, markers: Marker[] | null): void;
  /** M3.5: navigation mapping and orbit behaviour; partial updates merge into the current set. */
  setNavigation(options: Partial<NavigationOptions>): void;
  getNavigation(): NavigationOptions;
  /** M3.5: everything in a screen rectangle (box selection). Deduplicated, nearest-first order. */
  pickRect(rect: ScreenRect, options: RectPickOptions): PickHit[];
  /**
   * M4.5 (ADR-096): one 6-DoF motion sample from a 3D mouse, through the same navigation code as
   * mouse, touch and Pencil. Rates are integrated over the time since the previous sample (capped,
   * so a stalled tab does not jump). Rotation turns about the same pivot rules as a mouse orbit
   * (`NavigationOptions.pivot`: the surface point under the last known cursor, else the visible
   * bodies' centre), honouring `orbit` (turntable keeps +Z up); translation pans in the view plane;
   * the z translation zooms toward the surface under the cursor like the wheel. While a pointer
   * gesture is in flight, motion is ignored (never fights a drag). A zero sample ends the motion.
   */
  motion?(sample: MotionSample): void;
  /**
   * Change preview (ADR-103): translucent fills over the faces the edited feature made, beneath
   * selection and hover. `null` removes them. Optional: a viewport without it draws nothing.
   */
  setFeatureTint?(tint: FeatureTint | null): void;
  /** Change preview (ADR-103): the swept volume of a profile; a distance-only update allocates nothing. */
  setRegionPrism?(spec: RegionPrismSpec | null): void;
}

// ---- M4.5: 3D mice (6-DoF controllers) -------------------------------------------------------

/**
 * One device-independent 6-DoF sample, in screen axes: x right, y up, z toward the viewer.
 * Each component is a rate in [-1, 1] after the adapter's dead zone, sensitivity, inversion and
 * dominant-axis filter (`MotionSettings`), so the viewport only scales it by its own speeds.
 * `t`: translation (push the cap right = +x pans the model right; pull up = +y; pull toward you
 * = +z zooms out). `r`: rotation about the screen axes (right-handed; tilt the cap forward = +x).
 */
export interface MotionSample {
  t: Vec3;
  r: Vec3;
  /** `performance.now()` of the device report. */
  time: number;
}

/** Per-device user settings for a 3D mouse (stored per device, like other navigation settings). */
export interface MotionSettings {
  /** Overall gain, 0.25–4. Default 1. */
  sensitivity: number;
  /** Per-axis inversion. Default all false. */
  invert: { tx: boolean; ty: boolean; tz: boolean; rx: boolean; ry: boolean; rz: boolean };
  /** Only the strongest axis passes (precise moves). Default false. */
  dominant: boolean;
  /** Turn rotation or translation off entirely. Default both true. */
  rotate: boolean;
  translate: boolean;
  /** Raw counts below this fraction of full scale are zero. Default 0.04. */
  deadZone: number;
}

export const DEFAULT_MOTION_SETTINGS: MotionSettings = {
  sensitivity: 1,
  invert: { tx: false, ty: false, tz: false, rx: false, ry: false, rz: false },
  dominant: false,
  rotate: true,
  translate: true,
  deadZone: 0.04,
};

/**
 * Commands a 3D mouse button can run (bound in the keymap editor; device buttons are numbered
 * from 1 in report order). Default: button 1 = `radialMenu`, button 2 = `fit`.
 */
export type MotionButtonCommand =
  | 'fit'
  | 'radialMenu'
  | 'repeatLast'
  | 'viewFront'
  | 'viewTop'
  | 'viewRight'
  | 'viewIso'
  | 'toggleRotate'
  | 'toggleDominant'
  | 'none';

/**
 * What the diagnostics panel shows (ADR-096): which input path is live and why not, never silent.
 * - `unsupported`: the browser has no WebHID (Safari, Firefox, iPad).
 * - `notPaired`: WebHID exists, no 3D mouse has been granted yet (Settings → Pair a 3D mouse).
 * - `disconnected`: a granted device is not plugged in.
 * - `noReports`: opened, but no input for a while after the user moved it: a vendor driver may be
 *   holding the device (the panel links the fix).
 * - `live`: reports are arriving.
 */
export type MotionInputState =
  | { path: 'none'; state: 'unsupported' | 'notPaired' | 'disconnected' }
  | {
      path: 'webhid';
      state: 'noReports' | 'live';
      device: { name: string; vendorId: number; productId: number };
      /** The latest filtered sample and pressed buttons (1-based), for live axis bars. */
      last?: MotionSample;
      buttons: number[];
    };

/**
 * M2.5 geometric compare overlay (PLAN §8A.3, ADR-020): material version B adds (green) and
 * removes (red), drawn over the live bodies, which fade to a ghost while the overlay is shown.
 * Colours come from theme tokens (`compare.added`, `compare.removed`), legible in light and dark.
 */
export interface CompareOverlay {
  added: MeshBuffers[];
  removed: MeshBuffers[];
  /** Live bodies' opacity while comparing (default 0.15). */
  ghostOpacity?: number;
  /** Show only one side. Default both. */
  show?: 'both' | 'added' | 'removed';
}

/** M2.5 surface. */
export interface CompareViewport extends TouchViewport {
  /** `null` removes the overlay and restores the bodies. Mesh buffers are transferred in. */
  setCompare(overlay: CompareOverlay | null): void;
}

// ---- M6: assemblies (ADR-111) ---------------------------------------------------------------

/** What every instance of one part draws: the part's bodies, in the part's own coordinates. */
export interface InstanceShape {
  bodies: ReadonlyArray<{ bodyId: string; mesh: MeshBuffers; color?: string }>;
}

/** One part placed in the assembly on screen. A sub-assembly is given as the parts inside it. */
export interface ViewportInstance {
  /** From the assembly on screen down to this part, outermost first (`EntityRef.path`). Unique. */
  path: readonly Id[];
  /** The id given to `setShape`. Nothing is drawn while that shape is unknown. */
  shape: string;
  /** Where the part's coordinates are, in the assembly on screen. */
  placement: Frame;
  /** Replaces the colour of every body of the part. */
  color?: string;
  visible?: boolean;
  opacity?: number;
}

/**
 * M6 surface. Instances of the same shape share one set of buffers and are drawn together. They are
 * picked like bodies (`PickHit.path` says which one), and may be shown beside bodies.
 */
export interface AssemblyViewport extends CompareViewport {
  /** Adds or replaces what a shape id draws; `null` drops it. Mesh buffers are kept, not copied. */
  setShape(id: string, shape: InstanceShape | null): void;
  /** Everything the assembly shows, replacing the previous set. Unchanged instances cost nothing. */
  setInstances(instances: readonly ViewportInstance[]): void;
  /**
   * Moves instances already shown, for a drag: every frame, with no rebuild. The floor grid stays
   * where it is until the next `setInstances`. Unknown paths are ignored.
   */
  placeInstances(moved: ReadonlyArray<Pick<ViewportInstance, 'path' | 'placement'>>): void;
  /** Whole instances to highlight. A path also covers everything below it (a sub-assembly). */
  setInstanceHighlights(highlights: {
    selected: ReadonlyArray<readonly Id[]>;
    preselected: ReadonlyArray<readonly Id[]>;
  }): void;
}
