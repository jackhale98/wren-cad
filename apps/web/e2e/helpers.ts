import { expect, type Page, test } from '@playwright/test';
import type { Frame, Measurement, Vec3, WrenDoc, WrenTestHooks } from '@wren-cad/contracts';

/** App-level E2E hooks (`window.__wrenApp`, see src/app/workbench.ts `testHooks`). */
export interface AppHooks {
  doc(): WrenDoc;
  /** The section manipulator's grips (canvas CSS px); null when it is not shown. */
  sectionGrips(): Record<string, { x: number; y: number; dx: number; dy: number }> | null;
  regen(): {
    revision: number;
    source: 'live' | 'cache';
    quality: 'coarse' | 'fine';
    /** The rollback position the result was computed at. */
    rollback: number | null;
    bodies: {
      id: string;
      volume: number | null;
      faces: number;
      bbox: { min: number[]; max: number[] };
    }[];
    features: {
      id: string;
      state: string;
      unresolved?: { path: string; reason: string; candidates?: string[] }[];
      rebound?: { path: string; name: string }[];
      /** As the kernel reported them (acknowledged notes are not filtered out here). */
      merged?: { path: string; name: string; into: string }[];
      grown?: { path: string; name: string; was: number; now: number }[];
      error?: string;
    }[];
    sketches: { id: string; regions: string[] }[];
  } | null;
  idle(): Promise<void>;
  /** Ids of the sketches currently drawn in the viewport. */
  shownSketches(): string[];
  /** Ids of the bodies the viewport holds. */
  shownBodies(): string[];
  /** Folders the user has collapsed in the open document. */
  collapsedFolders(): string[];
  editFeature(id: string): void;
  flushSave(): Promise<void>;
  sketch(): {
    status: string;
    dof: number;
    busy: boolean;
    redundant?: string[];
    conflicts?: unknown[];
  } | null;
  sketchSettled(): Promise<void>;
  /** What a sketch settle waits on (queued tasks, the running one and for how long, a drag). */
  sketchSettleState(): {
    pending: number;
    running: string | null;
    runningMs: number;
    drag: { inFlight: boolean; moved: boolean } | null;
  } | null;
  marks(): Record<string, number>;
  ui(): {
    featureId: string | null;
    picking: { featureId: string; path: string } | null;
    candidates: string[] | null;
    toast: string | null;
    sketch: {
      featureId: string;
      /** The sketch plane frame (null until known). */
      plane: { origin: number[]; x: number[]; y: number[]; z: number[] } | null;
      edit: { tool: string; picks: number; model: number; busy: boolean } | null;
      tool: string | null;
      dimPicks: string[];
      /** The constraint whose picks are being made. */
      constraining: string | null;
      /** Points of the piece a trim would take at the pointer (0: none). */
      cut: number;
      editDimension: string | null;
      /** Radius of the first circle of the display-only solved sketch (null: the stored one is drawn). */
      shownRadius: number | null;
      selected: string[];
      /** The entity under the pointer (preselect). */
      hover: string | null;
      highlight: readonly string[] | null;
      highlightEntities: readonly string[] | null;
      stroke: { shape: string | null; points: number } | null;
      lastStroke: { shape: string; confidence: number } | null;
    } | null;
    selection: string[];
    /** `bodyId|kind|index|entity` per selected item. */
    selectionKeys: string[];
    hover: string | null;
    choices: number;
    prompt: string | null;
    pushPull: { faces: number; distance: number; expr: string; dragging: boolean } | null;
    measure: {
      active: boolean;
      picks: string[];
      results: Measurement[];
      busy: boolean;
      error: string | null;
    } | null;
    section: {
      enabled: boolean;
      axis: string;
      offset: number;
      flipped: boolean;
      picking: boolean;
      open: boolean;
      tiltU: number;
      tiltV: number;
    };
    bubble: boolean;
    chooser: string[] | null;
    /** M3.5: the radial menu request, the box-select band, the settings tab, Tab's order. */
    radial: { source: string; held: boolean; x: number; y: number } | null;
    box: { mode: 'window' | 'crossing' } | null;
    settings: string | null;
    hoverKey: string | null;
    tabOrder: string[];
    lastTool: string | null;
    sheet: { snap: string; tab: string | null };
    kernel: { started: boolean; ready: boolean };
    camera: { moving: boolean; rest: number };
  };
  /** Undo (`past`, oldest first) and redo (`future`) steps with their labels. */
  history(): { past: { label: string }[]; future: { label: string }[] };
  /** Change preview (ADR-103): the tinted faces, the extrude volume shown, and Before. */
  changePreview(): {
    tint: { featureId: string; effect: 'add' | 'cut' | 'modify'; faces: number } | null;
    prism: { featureId: string; effect: 'add' | 'cut'; distance: number } | null;
    /** Slice 2e.2: the exact solid the edited feature adds or removes (volume in mm³). */
    solid: {
      featureId: string;
      effect: 'add' | 'cut';
      shows: 'tool' | 'removed' | 'faces';
      volume: number;
      meshes: number;
    } | null;
    before: boolean;
  };
  /** What the viewport itself draws for it (null on a viewport without the feature). */
  changePreviewDrawn(): {
    effect: 'add' | 'cut' | 'modify' | null;
    faces: number;
    prism: { effect: 'add' | 'cut'; distance: number; builds: number } | null;
    solid: {
      effect: 'add' | 'cut' | 'modify';
      meshes: number;
      triangles: number;
      builds: number;
      clipped: boolean;
    } | null;
  } | null;
  /** Applies a command as one undo step (not through the UI path). */
  apply(command: unknown, label?: string): boolean;
  load(doc: WrenDoc): void;
  projectFiles(): { extra: string[] };
  /** The known shape of a part (the open one) as the document has it now, or null. */
  partRecord(partId?: string): Promise<{
    key: string;
    bodies: { id: string; volume: number | null }[];
    connectors: string[] | null;
  } | null>;
  /** M6 6.3: the open assembly as it is solved and shown; null while a part is open. */
  assembly(): {
    id: string;
    selected: string[];
    mateId: string | null;
    tool: { kind: string } | null;
    dragging: boolean;
    bounds: { min: Vec3; max: Vec3 } | null;
    /** By component. */
    frames: Record<string, Frame>;
    /** Where each part is drawn, by path: elsewhere in an exploded view. */
    shown: Record<string, Vec3>;
    mates: { id: string; state: string; reason?: string }[];
    shapes: { partId: string; state: string }[];
  } | null;
  sentAttachments(): string[];
  attentionMarkers(): string[];
  pendingHeals(): Record<string, { path: string; name: string }[]>;
  library(): Promise<{ id: string; name: string }[]>;
  /** Extra file paths stored with a library entry. */
  libraryFiles(id: string): Promise<string[]>;
  cacheSaved(): Promise<boolean>;
  /** M3.7: the active configuration and each configuration's status, mass (kg) and build time. */
  configurations(): {
    active: string | null;
    missing: boolean;
    builds: Record<
      string,
      { status: string; mass: number | null; ms: number | null; message?: string }
    >;
    building: string | null;
    lastSwitch: { toId: string | null; regenMs: number; renderMs: number; cached: boolean } | null;
  };
  /** Waits for the live regen and the background builds of the other configurations. */
  configurationsBuilt(): Promise<boolean>;
  regenCalls(): number;
  holdExport(on: boolean): void;
  slowExport(ms: number): void;
  kernelSlots(): Promise<string[]>;
  /** M3.8: reports merged / grown refs for a feature as the kernel would; null removes them. */
  stubRefNotes(
    featureId: string,
    notes: {
      merged?: { path: string; name: string; into: string }[];
      grown?: { path: string; name: string; was: number; now: number }[];
    } | null,
  ): void;
}

type W = { __wren: WrenTestHooks; __wrenApp: AppHooks };

const safariLike = new WeakSet<Page>();
/**
 * `WREN_E2E_LIKE_SAFARI=1`: Chromium behaves like Playwright's WebKit in the two ways most specs
 * depend on, so such failures show up locally: the user agent says it is a Mac (while
 * `navigator.platform` still names the host), and the mouse lands on whole pixels, cut off rather
 * than rounded.
 */
async function likeSafari(page: Page): Promise<void> {
  if (safariLike.has(page)) return;
  safariLike.add(page);
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      get: () =>
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Safari/605.1.15',
    }),
  );
  const { move, click } = page.mouse;
  page.mouse.move = (x, y, o) => move.call(page.mouse, Math.floor(x), Math.floor(y), o);
  page.mouse.click = (x, y, o) => click.call(page.mouse, Math.floor(x), Math.floor(y), o);
}

/**
 * How far (mm) sketch geometry drawn with the mouse may be from where a test aimed, at the zoom a
 * new sketch opens with: Firefox and WebKit cut the mouse position off to whole pixels, so a point is
 * up to one pixel (0.2 mm) away on each axis.
 */
export const PIXEL_MM = 0.3;

/** PLAN §10 budgets are for a GPU; on CI only Chromium's software GL is fast enough to hold them. */
export const budget = (ms: number): number =>
  test.info().project.name.startsWith('chromium') ? ms : ms * 4;

/**
 * Right-clicks at `p` and flicks by (`dx`, `dy`) as soon as the radial menu is up. The moves come
 * from the page itself: the menu takes a flick for 250 ms, which a slow runner spends on the round
 * trips of `page.mouse.move`.
 */
export async function flick(page: Page, p: { x: number; y: number }, dx: number, dy: number) {
  const flicked = page.evaluate(
    ({ p, dx, dy }) =>
      new Promise<void>((resolve, reject) => {
        const menu = () => document.querySelector('[data-testid="radial-menu"]');
        const t0 = performance.now();
        let k = 0;
        const tick = () => {
          if (k > 0 && !menu()) return resolve();
          if (performance.now() - t0 > 10_000) return reject(new Error('the flick did nothing'));
          if (menu()) {
            k++;
            document.body.dispatchEvent(
              new PointerEvent('pointermove', {
                bubbles: true,
                pointerId: 1,
                pointerType: 'mouse',
                clientX: p.x + dx * Math.min(1, k / 4),
                clientY: p.y + dy * Math.min(1, k / 4),
              }),
            );
          }
          setTimeout(tick, 4);
        };
        tick();
      }),
    { p, dx, dy },
  );
  await page.mouse.click(p.x, p.y, { button: 'right' });
  await flicked;
}

/** Opens the app (real regen engine unless `query` says `engine=fake`) and waits for the first regen to render. */
export async function boot(page: Page, query = ''): Promise<void> {
  if (process.env.WREN_E2E_LIKE_SAFARI) await likeSafari(page);
  await page.goto(`./?${query}`);
  // The first visit reloads once for isolation: wait for the isolated document's own hooks.
  await page.waitForFunction(
    () => window.crossOriginIsolated === true && !!(window as unknown as Partial<W>).__wren,
  );
  await page.evaluate(() => (window as unknown as W).__wren.firstBodyRendered());
}

export const app = (page: Page) => ({
  doc: () => page.evaluate(() => (window as unknown as W).__wrenApp.doc()),
  sectionGrips: () => page.evaluate(() => (window as unknown as W).__wrenApp.sectionGrips()),
  regen: () => page.evaluate(() => (window as unknown as W).__wrenApp.regen()),
  idle: () => page.evaluate(() => (window as unknown as W).__wrenApp.idle()),
  shownSketches: () => page.evaluate(() => (window as unknown as W).__wrenApp.shownSketches()),
  shownBodies: () => page.evaluate(() => (window as unknown as W).__wrenApp.shownBodies()),
  collapsedFolders: () =>
    page.evaluate(() => (window as unknown as W).__wrenApp.collapsedFolders()),
  editFeature: (id: string) =>
    page.evaluate((x) => (window as unknown as W).__wrenApp.editFeature(x), id),
  flushSave: () => page.evaluate(() => (window as unknown as W).__wrenApp.flushSave()),
  sketch: () => page.evaluate(() => (window as unknown as W).__wrenApp.sketch()),
  /**
   * Waits for the sketch's edit queue. A settle stalled for 45 s fails with what it waits on (the
   * solver answers within its 20 s deadline, so a stall this long is a bug, not a slow runner).
   */
  settled: async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<'stalled'>((r) => {
      timer = setTimeout(() => r('stalled'), 45_000);
    });
    const done = page.evaluate(() => (window as unknown as W).__wrenApp.sketchSettled());
    const r = await Promise.race([done.then(() => 'done' as const), stalled]);
    clearTimeout(timer);
    if (r === 'stalled') {
      const st = await page.evaluate(() => (window as unknown as W).__wrenApp.sketchSettleState());
      throw new Error(`sketch settle stalled: ${JSON.stringify(st)}`);
    }
  },
  ui: () => page.evaluate(() => (window as unknown as W).__wrenApp.ui()),
  marks: () => page.evaluate(() => (window as unknown as W).__wrenApp.marks()),
  history: () => page.evaluate(() => (window as unknown as W).__wrenApp.history()),
  changePreview: () => page.evaluate(() => (window as unknown as W).__wrenApp.changePreview()),
  changePreviewDrawn: () =>
    page.evaluate(() => (window as unknown as W).__wrenApp.changePreviewDrawn()),
  apply: (command: unknown, label?: string) =>
    page.evaluate(
      ([c, l]) => (window as unknown as W).__wrenApp.apply(c, l as string | undefined),
      [command, label] as const,
    ),
  load: (doc: WrenDoc) => page.evaluate((d) => (window as unknown as W).__wrenApp.load(d), doc),
  projectFiles: () => page.evaluate(() => (window as unknown as W).__wrenApp.projectFiles()),
  partRecord: (partId?: string) =>
    page.evaluate((id) => (window as unknown as W).__wrenApp.partRecord(id), partId),
  assembly: () => page.evaluate(() => (window as unknown as W).__wrenApp.assembly()),
  sentAttachments: () => page.evaluate(() => (window as unknown as W).__wrenApp.sentAttachments()),
  attentionMarkers: () =>
    page.evaluate(() => (window as unknown as W).__wrenApp.attentionMarkers()),
  pendingHeals: () => page.evaluate(() => (window as unknown as W).__wrenApp.pendingHeals()),
  library: () => page.evaluate(() => (window as unknown as W).__wrenApp.library()),
  cacheSaved: () => page.evaluate(() => (window as unknown as W).__wrenApp.cacheSaved()),
  configurations: () => page.evaluate(() => (window as unknown as W).__wrenApp.configurations()),
  configurationsBuilt: () =>
    page.evaluate(() => (window as unknown as W).__wrenApp.configurationsBuilt()),
  regenCalls: () => page.evaluate(() => (window as unknown as W).__wrenApp.regenCalls()),
  slowExport: (ms: number) =>
    page.evaluate((v) => (window as unknown as W).__wrenApp.slowExport(v), ms),
  kernelSlots: () => page.evaluate(() => (window as unknown as W).__wrenApp.kernelSlots()),
  stubRefNotes: (featureId: string, notes: Parameters<AppHooks['stubRefNotes']>[1]) =>
    page.evaluate(
      ([f, n]) => (window as unknown as W).__wrenApp.stubRefNotes(f as string, n as never),
      [featureId, notes] as const,
    ),
  holdExport: (on: boolean) =>
    page.evaluate((v) => (window as unknown as W).__wrenApp.holdExport(v), on),
  libraryFiles: (id: string) =>
    page.evaluate((x) => (window as unknown as W).__wrenApp.libraryFiles(x), id),
});

/** The viewport's test surface (`window.__wrenViewport`, packages/viewport ViewportEngine). */
export interface ViewportProbe {
  getCameraState(): { position: number[]; target: number[]; distance: number };
  isCameraMoving(): boolean;
  getTouchStats(): {
    prismBuilds: number;
    lastPreviewPresentedAt: number;
    sectionActive: boolean;
    sectionNormal: [number, number, number] | null;
    sectionOffset: number | null;
    capsDrawn: number;
    capColor: string | null;
    cutSegments: number;
    handleHover: string | null;
  };
  getRenderCount(): number;
  getHandleScreenLength(id: string): number | null;
  worldToScreen(p: [number, number, number]): { x: number; y: number; visible: boolean };
}

type V = { __wrenViewport: ViewportProbe };

export const touchStats = (page: Page) =>
  page.evaluate(() => (window as unknown as V).__wrenViewport.getTouchStats());
export const cameraState = (page: Page) =>
  page.evaluate(() => (window as unknown as V).__wrenViewport.getCameraState());

/** Raw touch input through CDP (Playwright's touchscreen only taps with one finger). */
export async function touch(page: Page) {
  // CDP (Input.dispatchTouchEvent) exists only in Chromium; Firefox and WebKit skip these tests
  // instead of failing on the session (their real touch paths are covered on devices, PLAN M2).
  test.skip(
    page.context().browser()?.browserType().name() !== 'chromium',
    'multi-touch input needs Chromium (CDP)',
  );
  const cdp = await page.context().newCDPSession(page);
  type TouchType = 'touchStart' | 'touchEnd' | 'touchMove';
  const send = (type: TouchType, pts: Array<{ x: number; y: number }>, timestamp?: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: i + 1 })),
      ...(timestamp !== undefined ? { timestamp } : {}),
    });
  return {
    /**
     * A double-tap with event times 40 / 120 / 160 ms after the first touch. The gesture
     * recognizer reads event timestamps, so a renderer busy with the first tap (software GL on
     * CI) doesn't turn it into two single taps.
     */
    doubleTap: async (p: { x: number; y: number }) => {
      const t0 = Date.now() / 1000;
      await Promise.all([
        send('touchStart', [p], t0),
        send('touchEnd', [], t0 + 0.04),
        send('touchStart', [p], t0 + 0.12),
        send('touchEnd', [], t0 + 0.16),
      ]);
    },
    down: (pts: Array<{ x: number; y: number }>) => send('touchStart', pts),
    move: (pts: Array<{ x: number; y: number }>) => send('touchMove', pts),
    up: () => send('touchEnd', []),
    /** A tap with `pts.length` fingers (lifted 50 ms later in event time). */
    tap: async (pts: Array<{ x: number; y: number }>) => {
      const t0 = Date.now() / 1000;
      // Both commands are queued at once, in order. Awaiting the start's ack before sending the
      // end let a starved renderer (software GL, a busy machine) sit on a held finger for longer
      // than the 500 ms long-press timer, which then turned the tap into a long press: the radial
      // menu or a plain select instead of the tool's pick (the Measure tap flaked about a third
      // of the time under 4 workers).
      await Promise.all([send('touchStart', pts, t0), send('touchEnd', [], t0 + 0.05)]);
    },
    /** A one-finger drag in `steps` moves. */
    drag: async (from: { x: number; y: number }, to: { x: number; y: number }, steps = 12) => {
      const at = (k: number) => ({
        x: from.x + ((to.x - from.x) * k) / steps,
        y: from.y + ((to.y - from.y) * k) / steps,
      });
      // The first move is queued with the touch, as in `tap`: a renderer that takes 465 ms for the
      // frame of the touch (seen on CI) would otherwise see a finger held still for a long press.
      await Promise.all([send('touchStart', [from]), send('touchMove', [at(1)])]);
      for (let k = 2; k <= steps; k++) await send('touchMove', [at(k)]);
      await send('touchEnd', []);
    },
    /** Apple Pencil: pen pointer events (CDP mouse events with pointerType `pen`). */
    pen: {
      hover: (p: { x: number; y: number }) =>
        cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p, pointerType: 'pen' }),
      down: (p: { x: number; y: number }) =>
        cdp.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          ...p,
          button: 'left',
          buttons: 1,
          clickCount: 1,
          pointerType: 'pen',
          force: 0.5,
        }),
      move: (p: { x: number; y: number }) =>
        cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          ...p,
          button: 'left',
          buttons: 1,
          pointerType: 'pen',
          force: 0.5,
        }),
      up: (p: { x: number; y: number }) =>
        cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          ...p,
          button: 'left',
          buttons: 0,
          clickCount: 1,
          pointerType: 'pen',
        }),
    },
  };
}

/** Page point of the middle of the bounding box's top face (+Z) of the first body. */
export async function topCenter(page: Page): Promise<{ x: number; y: number }> {
  const b = (await app(page).regen())?.bodies[0]?.bbox;
  if (!b) throw new Error('no body');
  return toPage(page, [
    ((b.min[0] ?? 0) + (b.max[0] ?? 0)) / 2,
    ((b.min[1] ?? 0) + (b.max[1] ?? 0)) / 2,
    b.max[2] ?? 0,
  ]);
}

/**
 * The category each flyout tool lives in (packages/ui `toolGroups`). Sketch and Hole are direct
 * buttons. The command bar (desktop and tablet) renders this layout.
 */
const TOOL_GROUP: Record<string, string> = {
  extrude: 'solid',
  extrudeCut: 'solid',
  revolve: 'solid',
  revolveCut: 'solid',
  pushPull: 'solid',
  sweep: 'solid',
  loft: 'solid',
  fillet: 'modify',
  chamfer: 'modify',
  shell: 'modify',
  draft: 'modify',
  thread: 'modify',
  mirror: 'pattern',
  linearPattern: 'pattern',
  circularPattern: 'pattern',
  plane: 'reference',
  axis: 'reference',
  point: 'reference',
  measure: 'inspect',
  section: 'inspect',
};

/** A tool's button (`[data-tool]`), whether it is a direct button or inside an open flyout. */
export const toolButton = (page: Page, id: string) => page.locator(`[data-tool="${id}"]`);

/** A category button of the command bar / rail (`solid`, `modify`, `inspect`, ...). */
export const toolGroup = (page: Page, group: string) =>
  page.locator(`[data-tool-group="${group}"]`);

/**
 * Picks a tool from the command bar: opens its category first when the
 * tool lives in a flyout, then presses the tool. `how` is `tap` for touch projects.
 */
export async function tool(page: Page, id: string, how: 'click' | 'tap' = 'click'): Promise<void> {
  const group = TOOL_GROUP[id];
  if (group) {
    const g = toolGroup(page, group);
    if ((await g.getAttribute('aria-expanded')) !== 'true') await g[how]();
    await expect(page.getByTestId('tool-flyout')).toBeVisible();
  }
  await toolButton(page, id)[how]();
}

/**
 * The tablet's side panels (ADR-099): `left` = feature tree and params, `right` = the context
 * inspector. Docked beside the view when it is wide, overlaid on it when narrow (one at a time).
 */
export const panel = (page: Page, side: 'left' | 'right') => page.getByTestId(`${side}-panel`);

/** Opens a side panel from its top-bar button (no-op when it is open); the view stays put. */
export async function openPanel(
  page: Page,
  side: 'left' | 'right',
  how: 'click' | 'tap' = 'tap',
): Promise<void> {
  const toggle = page.getByTestId(`${side}-toggle`);
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle[how]();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(panel(page, side)).not.toHaveAttribute('inert', '');
  await panelsStill(page);
}

/**
 * Waits until both side panels are where they belong: an open one inside the shell, a closed one
 * out of it. Their slide starts some frames after the state changes, so a camera at rest does not
 * mean the panels are.
 */
export async function panelsStill(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const body = document.querySelector('[data-testid="shell-body"]')?.getBoundingClientRect();
    if (!body) return true;
    return (['left', 'right'] as const).every((side) => {
      const el = document.querySelector(`[data-testid="${side}-panel"]`);
      if (!el) return true;
      const r = el.getBoundingClientRect();
      if (el.hasAttribute('inert'))
        return (
          r.width < 1 || (side === 'left' ? r.right <= body.left + 1 : r.left >= body.right - 1)
        );
      return r.width > 1 && r.left >= body.left - 1 && r.right <= body.right + 1;
    });
  });
}

/**
 * The key the app takes as the platform's modifier: Cmd where the page says it is a Mac, else Ctrl.
 * The same test as `detectPlatform` in packages/ui: Playwright's WebKit names a Mac only in its user
 * agent, on any host. Playwright's own `ControlOrMeta` follows the host instead.
 */
export async function modKey(page: Page): Promise<'Meta' | 'Control'> {
  const mac = await page.evaluate(() =>
    /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform} ${navigator.userAgent}`),
  );
  return mac ? 'Meta' : 'Control';
}

/** A shortcut with the platform's modifier. */
export async function pressMod(page: Page, key: string): Promise<void> {
  await page.keyboard.press(`${await modKey(page)}+${key}`);
}

/** Runs a ⌘K palette command by its label. */
export async function palette(page: Page, label: string): Promise<void> {
  await pressMod(page, 'k');
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await page.keyboard.type(label);
  await page
    .getByRole('option', { name: new RegExp(`^${label}`) })
    .first()
    .click();
  await dialog.waitFor({ state: 'hidden' });
}

/** Adds a 40 × 30 × 20 box through the palette and waits for it to render. */
export async function addBox(page: Page): Promise<void> {
  await palette(page, 'Box');
  await app(page).idle();
}

/** Closes the open feature and keeps it (Esc drops one that is still being made, ADR-121). */
export async function done(page: Page): Promise<void> {
  await page.getByTestId('feature-inspector').getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('feature-inspector')).toHaveCount(0);
}

/** Page coordinates of a world point (mm). */
export async function toPage(
  page: Page,
  p: [number, number, number],
): Promise<{ x: number; y: number }> {
  const box = await page.getByTestId('viewport-canvas').boundingBox();
  if (!box) throw new Error('no canvas');
  const s = await page.evaluate(
    (q) =>
      (
        window as unknown as {
          __wrenViewport: {
            worldToScreen(p: [number, number, number]): { x: number; y: number };
          };
        }
      ).__wrenViewport.worldToScreen(q),
    p,
  );
  return { x: box.x + s.x, y: box.y + s.y };
}

/** Waits until the camera stops moving (animated transitions). */
export async function cameraStill(page: Page): Promise<void> {
  // At rest = camera-controls reports no transition/damping/pointer AND the pose is unchanged
  // across two samples (a pose comparison alone passes mid-animation when no frame ran between
  // samples on a busy runner).
  let last = '';
  // Polled every 50 ms (was 100): the same two-equal-samples-at-rest condition, up to 50 ms less
  // idle time per call (51 call sites); the 10 s limit is unchanged.
  for (let i = 0; i < 200; i++) {
    const s = await page.evaluate(() => {
      const v = (
        window as unknown as {
          __wrenViewport: { getCameraState(): unknown; isCameraMoving(): boolean };
        }
      ).__wrenViewport;
      return v.isCameraMoving() ? null : JSON.stringify(v.getCameraState());
    });
    if (s !== null && s === last) return;
    last = s ?? '';
    await page.waitForTimeout(50);
  }
  throw new Error('camera never came to rest');
}

/** Starts a sketch on a standard plane and waits until the view has turned to it. */
export async function sketchOn(page: Page, plane: 'Top' | 'Front' | 'Right'): Promise<void> {
  await page
    .getByTestId('plane-chooser')
    .getByRole('button', { name: new RegExp(plane) })
    .click();
  // The toolbar appears in the same step that starts the camera's turn to the plane.
  await expect(page.getByRole('toolbar', { name: 'Sketch tools' })).toBeVisible();
  await cameraStill(page);
}

/** Clicks a point on the sketch plane z = 0. */
export async function clickAt(page: Page, x: number, y: number, z = 0): Promise<void> {
  const p = await toPage(page, [x, y, z]);
  await page.mouse.move(p.x, p.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
}
