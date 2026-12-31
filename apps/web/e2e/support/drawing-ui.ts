/**
 * Helpers for the drawing route (M4): the route's test hooks, sheet-to-page coordinates, and the
 * first steps every drawing test shares (open the demo bracket, make a drawing).
 */

import { expect, type Page } from '@playwright/test';
import { app, boot, palette } from '../helpers';

export interface DrawingState {
  phase: string;
  drawingId: string | null;
  sheetId: string | null;
  tool: string;
  selected: { kind: string; id?: string; slot?: string } | null;
  pending: boolean;
  error: string | null;
  /** `draft` (shown first), `exact` (idle, and always for export) or `none` (not built). */
  quality: string;
  refining: boolean;
  projectionProblems: string[];
  /** Hatch lines on the composed sheet. */
  hatchLines: number;
  projection: string | null;
  panel: string;
  hint: string | null;
  /** Builds delivered so far. */
  builds: number;
  views: {
    id: string;
    kind: string;
    from?: string;
    layout: string;
    position: [number, number] | null;
    scale: number | null;
    outline: { min: [number, number]; max: [number, number] } | null;
    curves: number;
    cut?: ([number, number] | null)[];
    problems: string[];
    clip: { center: [number, number]; radius: number } | null;
  }[];
  placements: number;
  attention: { key: string; severity: string; message: string }[];
  texts: string[];
  /** M4.1: construction refs drawn on the sheet because a placement uses them. */
  construction: string[];
  resolutions: {
    id: string;
    state: string;
    value: number | null;
    measured: number | null;
    count: number | null;
  }[];
}

export interface Edge {
  /** The model edge's name; empty for an outline, which has `face` instead. */
  name: string;
  /** The face an outline (or a seam on a silhouette) outlines. */
  face?: string;
  /** M4.1: a section cut edge's model face. */
  cut?: string;
  /** In a view of an assembly: the component. */
  path?: string[];
  /** M4.1: a construction candidate's exact ref name (`edges(id, { construction: true })`). */
  construction?: string;
  /** M4.1: `visible`, `tangent`, `hidden` (as drawn) or `construction`. */
  role?: string;
  /** The kernel's edge kind (`sharp`, `smooth`, `outline`...). */
  edge?: string;
  kind: string;
  at: [number, number];
  a?: [number, number];
  b?: [number, number];
  radius?: number;
  /** Arcs: start and end angle on the sheet (radians, counter-clockwise). */
  start?: number;
  end?: number;
}

/** The kernel's own output for a view (part mm), not the sheet's. */
export interface Projection {
  quality: string;
  curves: {
    role: string;
    edge: string;
    name?: string;
    face?: string;
    /** M4.1: a section cut edge's model face (absent with an older drawing kernel). */
    cutFace?: string;
    kind: string;
    radius?: number;
    center?: [number, number];
    sweep?: number;
    a?: [number, number];
    b?: [number, number];
  }[];
  sectionFaces: { face: string; loops: number }[];
  ms: number;
}

export interface PlacementInfo {
  id: string;
  annotationId: string;
  viewId: string;
  layout: {
    kind: string;
    side?: string;
    lane?: number;
    distance?: number;
    /** Leaders: the text offset, the attach and the bends. */
    text?: [number, number];
    attach?: { kind: string; index?: number; t?: number; placementId?: string };
    bends?: [number, number][];
  };
  text: [number, number] | null;
  /** The label's bounds on the sheet. */
  box: { min: [number, number]; max: [number, number] } | null;
  attention: boolean;
  /** Leader layouts as drawn: attach point, the line it is held on, bends, text point. */
  leader: {
    attach: string;
    at: [number, number];
    on: [[number, number], [number, number]] | null;
    bends: [number, number][];
    text: [number, number];
    /** The direction the first leg leaves along (across a surface, in line with a dimension). */
    axis: [number, number] | null;
    /** The leader as drawn, from the triangle's apex (or arrow tip) to the text point. */
    path: [number, number][] | null;
    /** The layout as drawn, when the layout moved it (a datum off a dimension's text end). */
    layout: PlacementInfo['layout'] | null;
  } | null;
  /** Its filled shapes (a datum triangle, arrowheads): each one's first loop, sheet mm. */
  fills: [number, number][][];
  /** A dimension's line between its arrow tips. */
  line: [[number, number], [number, number]] | null;
  /** The kinds of display items drawn (a datum triangle or an arrowhead is a `fill`). */
  items: string[];
  /** The stored text placement. */
  textPlacement: { shift?: number; side?: string } | null;
}

/** A placed annotation's real extent from the display list (sheet mm). */
export interface Extent {
  placementId: string;
  annotationId: string;
  viewId: string;
  text: string;
  texts: { min: [number, number]; max: [number, number] }[];
  segments: [[number, number], [number, number]][];
  bounds: { min: [number, number]; max: [number, number] } | null;
}

/** A balloon as drawn (sheet mm). */
export interface BalloonInfo {
  id: string;
  viewId: string;
  path: string[];
  number: string;
  center: [number, number];
  radius: number;
  tip: [number, number] | null;
  issues: number;
}

/** One candidate of the open import plan. */
export interface ImportRow {
  key: string;
  kind: string;
  annotationKind: string;
  checked: boolean;
  viewId: string | null;
  reason: string | null;
  duplicateOf: string | null;
  count: boolean;
}

type W = {
  __wrenDrawing: {
    balloons(): BalloonInfo[];
    component(viewId: string, path: string[]): [number, number][];
    extents(): Extent[];
    hit(at: [number, number], tol: number): { source: unknown; pick: unknown };
    importPlan(): ImportRow[] | null;
    settled(): Promise<void>;
    exact(): Promise<void>;
    failKernel(): void;
    projection(viewId: string): Projection | null;
    state(): DrawingState;
    edges(viewId: string, opts?: { construction?: boolean }): Edge[];
    placements(): PlacementInfo[];
  };
};

export const drawing = (page: Page) => ({
  state: (): Promise<DrawingState> =>
    page.evaluate(() => (window as unknown as W).__wrenDrawing.state()),
  settled: (): Promise<void> =>
    page.evaluate(() => (window as unknown as W).__wrenDrawing.settled()),
  failKernel: (): Promise<void> =>
    page.evaluate(() => (window as unknown as W).__wrenDrawing.failKernel()),
  /** Waits until the shown edges are the exact ones. */
  exact: (): Promise<void> => page.evaluate(() => (window as unknown as W).__wrenDrawing.exact()),
  projection: (viewId: string): Promise<Projection | null> =>
    page.evaluate((id) => (window as unknown as W).__wrenDrawing.projection(id), viewId),
  edges: (viewId: string, opts?: { construction?: boolean }): Promise<Edge[]> =>
    page.evaluate(
      ([id, o]) => (window as unknown as W).__wrenDrawing.edges(id as string, o ?? undefined),
      [viewId, opts ?? null] as const,
    ),
  placements: (): Promise<PlacementInfo[]> =>
    page.evaluate(() => (window as unknown as W).__wrenDrawing.placements()),
  hit: (at: [number, number], tol = 1): Promise<{ source: unknown; pick: unknown }> =>
    page.evaluate(
      ([p, t]) => (window as unknown as W).__wrenDrawing.hit(p as [number, number], t as number),
      [at, tol] as const,
    ),
  balloons: (): Promise<BalloonInfo[]> =>
    page.evaluate(() => (window as unknown as W).__wrenDrawing.balloons()),
  /** Where a click picks a component in a view: points on its outline, clear of the others. */
  component: (viewId: string, path: string[]): Promise<[number, number][]> =>
    page.evaluate(
      ([v, p]) => (window as unknown as W).__wrenDrawing.component(v as string, p as string[]),
      [viewId, path] as const,
    ),
  extents: (): Promise<Extent[]> =>
    page.evaluate(() => (window as unknown as W).__wrenDrawing.extents()),
  importPlan: (): Promise<ImportRow[] | null> =>
    page.evaluate(() => (window as unknown as W).__wrenDrawing.importPlan()),
});

/** Waits until the route's build is current (no pending regen, nothing queued). */
export async function built(page: Page): Promise<DrawingState> {
  const ready = async () => {
    const { pending, builds, error } = await drawing(page).state();
    // Opened while the part still regenerates, the route has nothing to wait for and no build yet.
    return !pending && (builds > 0 || error !== null);
  };
  await drawing(page).settled();
  await expect.poll(ready).toBe(true);
  await drawing(page).settled();
  return drawing(page).state();
}

export async function openDemo(page: Page): Promise<void> {
  await boot(page);
  await page.getByTestId('open-demo').click();
  await expect.poll(async () => (await app(page).doc()).parts[0]?.features.length ?? 0).toBe(9);
  await app(page).idle();
}

/**
 * Opens the drawing route for a new drawing. The first one asks for the standard and projection
 * (D10); `choice` answers it.
 */
export async function newDrawing(
  page: Page,
  choice: { family?: 'ISO' | 'ASME / ANSI'; projection: 'First angle' | 'Third angle' } = {
    projection: 'First angle',
  },
): Promise<DrawingState> {
  await palette(page, 'New drawing');
  const card = page.getByTestId('standard-choice');
  const sheet = page.getByTestId('sheet-viewer');
  await expect(card.or(sheet)).toBeVisible();
  if (await card.isVisible()) {
    if (choice.family) await card.getByRole('radio', { name: choice.family }).click();
    await card
      .getByRole('radio', { name: new RegExp(`^${choice.projection}`) })
      .check({ force: true });
    await page.getByTestId('standard-confirm').click();
  }
  await expect(sheet).toBeVisible();
  const state = await built(page);
  await sheetStill(page);
  return state;
}

/**
 * Waits until the sheet stays where it is: it is fitted again when the sheet tabs and the inspector
 * take their room, and a place on it read before that is somewhere else when the mouse gets there.
 */
export async function sheetStill(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const where = () => {
          const g = document.querySelector('[data-testid="drawing-sheet-content"]');
          const r = document.querySelector('[data-testid="sheet-viewer"]')?.getBoundingClientRect();
          return g && r
            ? `${g.getAttribute('transform')} ${r.x} ${r.y} ${r.width} ${r.height}`
            : null;
        };
        const t0 = performance.now();
        let last: string | null = null;
        let since = t0;
        const tick = () => {
          const now = performance.now();
          const at = where();
          if (at === null || at !== last) {
            last = at;
            since = now;
          } else if (now - since > 150) return resolve();
          if (now - t0 > 20_000) return reject(new Error('the sheet never came to rest'));
          requestAnimationFrame(tick);
        };
        tick();
      }),
  );
}

/** Page coordinates of a point on the sheet (mm, y up), through the viewer's own transform. */
export async function sheetToPage(
  page: Page,
  p: [number, number],
): Promise<{ x: number; y: number }> {
  return page.evaluate(([x, y]) => {
    const g = document.querySelector('[data-testid="drawing-sheet-content"]');
    const svg = document.querySelector('[data-testid="sheet-svg"]');
    const paper = g?.querySelector('rect');
    if (!g || !svg || !paper) throw new Error('no sheet');
    const m = /translate\(([-\d.e]+) ([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec(
      g.getAttribute('transform') ?? '',
    );
    if (!m) throw new Error('no transform');
    const [tx, ty, k] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const H = Number(paper.getAttribute('height'));
    const r = svg.getBoundingClientRect();
    return { x: r.left + tx + (x as number) * k, y: r.top + ty + (H - (y as number)) * k };
  }, p);
}

/** A mouse drag between two points, in steps (the viewer's pointer-captured drag). */
export async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 10,
  button: 'left' | 'middle' = 'left',
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  for (let i = 1; i <= steps; i++)
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps,
    );
  await page.mouse.up({ button });
}

/** Puts down the dimension that is on the pointer, where the pointer is. */
export async function placeHere(page: Page): Promise<void> {
  const chip = page.getByTestId('prompt-chip');
  await expect(chip).toContainText('Click where the dimension goes');
  await built(page);
  await page.mouse.down();
  await page.mouse.up();
  await expect(chip).not.toContainText('Click where the dimension goes');
}

export const panelTab = (page: Page, name: string) => page.getByRole('tab', { name });

/** The first view of a kind. */
export const viewOf = (s: DrawingState, kind: string, from?: string) =>
  s.views.find((v) => v.kind === kind && (from === undefined || v.from === from));

/** Two straight edges of a view that meet at a corner and are not parallel (sheet mm). */
export async function cornerEdges(page: Page, viewId: string) {
  const lines = (await drawing(page).edges(viewId)).filter((e) => e.kind === 'line' && e.a && e.b);
  type P = [number, number];
  const near = (p: P, q: P) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01;
  for (const e of lines)
    for (const f of lines) {
      if (e === f || !e.a || !e.b || !f.a || !f.b) continue;
      const shared = [e.a, e.b].some((p) => [f.a as P, f.b as P].some((q) => near(p, q)));
      const d1: P = [e.b[0] - e.a[0], e.b[1] - e.a[1]];
      const d2: P = [f.b[0] - f.a[0], f.b[1] - f.a[1]];
      const l1 = Math.hypot(...d1);
      const l2 = Math.hypot(...d2);
      const cross = Math.abs(d1[0] * d2[1] - d1[1] * d2[0]) / (l1 * l2);
      if (shared && cross > 0.9 && l1 > 20 && l2 > 20) return [e, f] as const;
    }
  throw new Error('no two edges meet at a corner');
}

/** One drawn element: its tag, every number in its coordinates (sheet mm), and its text. */
export interface DrawnShape {
  tag: string;
  nums: number[];
  text: string;
}

/**
 * What is drawn under `selector` (sheet mm), element by element, in a stable order: a drag's
 * preview (`[data-transient="model"]`) is compared with what its release committed
 * (`[data-sheet-model] [data-source="placement:<id>"]`) by `sameShapes`.
 */
export function drawnShapes(page: Page, selector: string): Promise<DrawnShape[]> {
  return page.evaluate((sel) => {
    const keys = ['x1', 'y1', 'x2', 'y2', 'points', 'd', 'cx', 'cy', 'r', 'x', 'y', 'transform'];
    const out: { tag: string; nums: number[]; text: string; key: string }[] = [];
    for (const root of document.querySelectorAll(sel))
      for (const el of root.querySelectorAll('*')) {
        if (el.tagName === 'g') continue;
        const nums = keys.flatMap(
          (k) => (el.getAttribute(k) ?? '').match(/-?\d+(\.\d+)?(e-?\d+)?/g)?.map(Number) ?? [],
        );
        const text = el.tagName === 'text' ? (el.textContent ?? '') : '';
        out.push({
          tag: el.tagName,
          nums,
          text,
          key: `${el.tagName} ${text} ${nums.map((x) => Math.round(x)).join(',')}`,
        });
      }
    return out
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(({ tag, nums, text }) => ({ tag, nums, text }));
  }, selector);
}

/** Whether two drawings are the same shapes (in any order), within `tol` sheet mm. */
export function sameShapes(a: DrawnShape[], b: DrawnShape[], tol = 0.01): boolean {
  if (a.length !== b.length) return false;
  const used = new Set<number>();
  const same = (s: DrawnShape, t: DrawnShape) =>
    s.tag === t.tag &&
    s.text === t.text &&
    s.nums.length === t.nums.length &&
    s.nums.every((x, k) => Math.abs(x - (t.nums[k] ?? Number.NaN)) <= tol);
  return a.every((s) => {
    const j = b.findIndex((t, k) => !used.has(k) && same(s, t));
    if (j < 0) return false;
    used.add(j);
    return true;
  });
}
