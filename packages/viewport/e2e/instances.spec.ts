import { expect, type Page, test } from '@playwright/test';
import type { Frame, PickHit, Vec3, ViewportInstance } from '@wren-cad/contracts';
import { dist, frame, open, type RGB, samplePoints } from './helpers';
import { PERF_FACTOR } from './perf-budget';

/** M6 slice 6.2 (ADR-111): parts drawn many times, and picks that say which one. */

const QUERY = '?backend=webgl2&reducedMotion=1&hover=0';
const BACKGROUND: RGB = [236, 239, 243];

const at = (x: number, y = 0, z = 0): Frame => ({ origin: [x, y, z], z: [0, 0, 1], x: [1, 0, 0] });
/** The part's z along the assembly's x, its x along y, its y along z. */
const turned = (x: number, y = 0, z = 0): Frame => ({
  origin: [x, y, z],
  z: [1, 0, 0],
  x: [0, 1, 0],
});

const setInstances = (page: Page, list: ViewportInstance[]) =>
  page.evaluate((l) => window.__viewport!.viewport.setInstances(l), list);
const place = (page: Page, path: string[], placement: Frame) =>
  page.evaluate(
    ([p, f]) =>
      window.__viewport!.viewport.placeInstances([{ path: p as string[], placement: f as Frame }]),
    [path, placement] as const,
  );
const ready = async (page: Page) => {
  await frame(page);
  await page.evaluate(() => window.__viewport!.viewport.whenPickReady());
};
const stats = (page: Page) => page.evaluate(() => window.__viewport!.viewport.getInstanceStats());
const screen = (page: Page, p: Vec3) =>
  page.evaluate((q) => window.__viewport!.viewport.worldToScreen(q as Vec3), p);

async function pickAt(page: Page, p: Vec3, kinds: string[] = ['face']): Promise<PickHit[]> {
  const s = await screen(page, p);
  return page.evaluate(
    ([x, y, k]) =>
      window.__viewport!.viewport.pick(x as number, y as number, { kinds: k as never }),
    [s.x, s.y, kinds] as const,
  );
}

/** How near a cut face comes to its colour within the 13 px from one hatch line to the next. */
async function offCap(page: Page, p: Vec3, cap: RGB): Promise<number> {
  const c = await page.evaluate((q) => window.__viewport!.viewport.worldToScreen(q), p);
  const row = Array.from({ length: 13 }, (_, i): [number, number] => [c.x + i, c.y]);
  return Math.min(...(await samplePoints(page, row)).map((s) => dist(s, cap)));
}

async function colorAt(page: Page, p: Vec3): Promise<RGB> {
  const s = await screen(page, p);
  return (await samplePoints(page, [[s.x, s.y]]))[0] as RGB;
}

/**
 * Is an upright edge drawn here? A line is under two pixels wide, so one of three pixels across it is
 * well darker (R + G + B) than the part's top (about 640) and than the floor in shadow (about 560),
 * even where the line falls between two pixels.
 */
async function edgeAt(page: Page, p: Vec3): Promise<boolean> {
  const s = await screen(page, p);
  const across = [-1, 0, 1].map((d) => [s.x + d, s.y] as [number, number]);
  return (await samplePoints(page, across)).some(([r, g, b]) => r + g + b < 460);
}

/** `box` is 20 x 10 x 6: B is it moved, C is it turned (6 along x, 20 along y, 10 along z). */
async function twoBoxes(page: Page) {
  await open(page, QUERY);
  await page.evaluate(() => {
    const v = window.__viewport!;
    v.removeBodies();
    v.shapeBox('box', [20, 10, 6]);
  });
  await setInstances(page, [
    { path: ['B'], shape: 'box', placement: at(0) },
    { path: ['S', 'C'], shape: 'box', placement: turned(40) },
  ]);
  await page.evaluate(() => window.__viewport!.viewport.setView('top', false));
  await ready(page);
}

test.describe('instances', () => {
  test('a pick names the instance, in the part’s own faces and the scene’s coordinates', async ({
    page,
  }) => {
    await twoBoxes(page);
    expect(await stats(page)).toMatchObject({ instances: 2, shown: 2, shapes: 1, batches: 1 });

    const [b] = await pickAt(page, [10, 5, 6]);
    expect(b).toMatchObject({ bodyId: 'B1', path: ['B'], kind: 'face', index: 5 }); // zmax
    expect(dist(b!.point, [10, 5, 6])).toBeLessThan(0.1);

    // Turned: what is on top is the part's +y face.
    const [c] = await pickAt(page, [43, 10, 10]);
    expect(c).toMatchObject({ bodyId: 'B1', path: ['S', 'C'], kind: 'face', index: 3 }); // ymax
    expect(dist(c!.point, [43, 10, 10])).toBeLessThan(0.1);
    expect(dist(c!.normal!, [0, 0, 1])).toBeLessThan(1e-6);

    expect(await pickAt(page, [30, 5, 0])).toEqual([]); // between them
  });

  test('ID buffer and ray casting agree, turned and overlapping on screen', async ({ page }) => {
    await twoBoxes(page);
    await setInstances(page, [
      { path: ['B'], shape: 'box', placement: at(0) },
      { path: ['C'], shape: 'box', placement: turned(12, -4, 3) },
      {
        path: ['D'],
        shape: 'box',
        placement: { origin: [8, 14, -5], z: [0, 0.6, 0.8], x: [1, 0, 0] },
      },
    ]);
    await page.evaluate(() => window.__viewport!.viewport.setView('iso', false));
    await ready(page);
    const grid = () =>
      page.evaluate(() => {
        const v = window.__viewport!.viewport;
        const w = v.canvas.clientWidth;
        const h = v.canvas.clientHeight;
        const out: string[] = [];
        for (let i = 1; i < 24; i++) {
          for (let j = 1; j < 24; j++) {
            const [p] = v.pick((i * w) / 24, (j * h) / 24, { kinds: ['face'] });
            out.push(p ? `${p.path}/${p.index}/${p.point.map((n) => n.toFixed(2))}` : '-');
          }
        }
        return { out, stats: v.getPickStats() };
      });
    const byId = await grid();
    expect(byId.stats.idBufferPicks).toBeGreaterThan(400);
    // Any change to the scene makes the image stale until the view rests: the picks use rays.
    await place(page, ['D'], { origin: [8, 14, -5], z: [0, 0.6, 0.8], x: [1, 0, 0] });
    await page.evaluate(() => {
      const v = window.__viewport!.viewport;
      v.setDisplay('none', {});
      (v as unknown as { viewVersion: number }).viewVersion++;
    });
    const byRay = await grid();
    expect(byRay.stats.fallbackPicks).toBeGreaterThan(400);
    const differ = byId.out.filter((s, i) => s !== byRay.out[i]);
    // The image is half the canvas' size: only points beside an outline may differ.
    expect(differ.length, differ.join(' ')).toBeLessThan(8);
    expect(new Set(byId.out.map((s) => s.split('/')[0]))).toEqual(new Set(['-', 'B', 'C', 'D']));
  });

  test('more faces than the ID image can hold: picks are slower but still right', async ({
    page,
  }) => {
    await twoBoxes(page);
    await page.evaluate(() => {
      const v = window.__viewport!.viewport as unknown as {
        maxFaceIds: number;
        viewVersion: number;
      };
      v.maxFaceIds = 8; // two boxes have 12
      v.viewVersion++;
    });
    await ready(page);
    const before = await page.evaluate(() => window.__viewport!.viewport.getPickStats());
    expect((await pickAt(page, [10, 5, 6]))[0]).toMatchObject({ path: ['B'], index: 5 });
    expect((await pickAt(page, [43, 10, 10]))[0]).toMatchObject({ path: ['S', 'C'], index: 3 });
    expect(await pickAt(page, [30, 5, 0])).toEqual([]);
    const after = await page.evaluate(() => window.__viewport!.viewport.getPickStats());
    expect(after.idBufferPicks).toBe(before.idBufferPicks);
    expect(after.fallbackPicks).toBe(before.fallbackPicks + 3);
  });

  test('edges and vertices of a turned instance; hidden ones are not offered', async ({ page }) => {
    await twoBoxes(page);
    const [edge] = await pickAt(page, [46, 10, 10], ['edge']);
    expect(edge).toMatchObject({ path: ['S', 'C'], kind: 'edge' });
    expect(edge!.point[0]).toBeCloseTo(46, 3);
    const [corner] = await pickAt(page, [46, 20, 10], ['vertex']);
    expect(corner).toMatchObject({ path: ['S', 'C'], kind: 'vertex' });
    expect(dist(corner!.point, [46, 20, 10])).toBeLessThan(1e-3);

    // A part standing over it covers the edge.
    await setInstances(page, [
      { path: ['S', 'C'], shape: 'box', placement: turned(40) },
      { path: ['lid'], shape: 'box', placement: at(36, 5, 20) },
    ]);
    await ready(page);
    expect(await pickAt(page, [46, 10, 10], ['edge'])).toEqual([]);
  });

  test('a rectangle picks per instance', async ({ page }) => {
    await twoBoxes(page);
    const a = await screen(page, [-2, 12, 0]);
    const b = await screen(page, [22, -2, 0]);
    const all = await screen(page, [50, -2, 0]);
    const rect = (x1: number, y1: number, mode: 'window' | 'crossing', kinds: string[]) =>
      page.evaluate(
        ([r, m, k]) =>
          window
            .__viewport!.viewport.pickRect(r as never, { mode: m as never, kinds: k as never })
            .map((h) => `${h.path}:${h.kind}:${h.index}`)
            .sort(),
        [{ x0: a.x, y0: a.y, x1, y1 }, mode, kinds] as const,
      );
    expect(await rect(b.x, b.y, 'window', ['face'])).toEqual(['B:face:5']);
    const corners = await rect(b.x, b.y, 'window', ['vertex']);
    expect(corners.length).toBeGreaterThanOrEqual(4);
    expect(corners.every((c) => c.startsWith('B:'))).toBe(true);
    // The turned box is 20 deep and the rectangle 12: it touches it but does not hold it.
    expect(await rect(all.x, all.y, 'crossing', ['face'])).toEqual(['B:face:5', 'S,C:face:3']);
    expect(await rect(all.x, all.y, 'window', ['face'])).toEqual(['B:face:5']);
  });

  test('looks exactly like a body in the same place, edges included', async ({ page }) => {
    await open(page, QUERY);
    const shot = () => page.locator('canvas').screenshot();
    await page.evaluate(() => {
      const v = window.__viewport!;
      v.removeBodies();
      v.addBox('body', [20, 10, 6], [3, 4, 5]);
      v.viewport.setView('iso', false);
    });
    await page.waitForFunction(() => window.__viewport!.viewport.getTouchStats().environmentReady);
    await frame(page);
    const body = await shot();
    await page.evaluate(() => {
      const v = window.__viewport!;
      v.shapeBox('box', [20, 10, 6]);
      v.viewport.setInstances([
        { path: ['A'], shape: 'box', placement: { origin: [3, 4, 5], z: [0, 0, 1], x: [1, 0, 0] } },
      ]);
      v.viewport.removeBody('body');
    });
    await frame(page);
    const instance = await shot();
    const differing = await page.evaluate(
      async ([a, b]) => {
        const read = async (data: string) => {
          const img = new Image();
          img.src = `data:image/png;base64,${data}`;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const ctx = c.getContext('2d')!;
          ctx.drawImage(img, 0, 0);
          return ctx.getImageData(0, 0, c.width, c.height).data;
        };
        const [p, q] = [await read(a!), await read(b!)];
        let n = 0;
        for (let i = 0; i < p.length; i += 4) {
          if (Math.max(...[0, 1, 2].map((k) => Math.abs(p[i + k]! - q[i + k]!))) > 3) n++;
        }
        return n;
      },
      [body.toString('base64'), instance.toString('base64')],
    );
    expect(differing).toBeLessThan(20);
  });

  test('moving is drawn and picked at once, without building anything', async ({ page }) => {
    await twoBoxes(page);
    const before = await stats(page);
    expect(await edgeAt(page, [20, 5, 6])).toBe(true);
    expect(await edgeAt(page, [10, 5, 6])).toBe(false);
    const topBefore = await colorAt(page, [10, 5, 6]);
    await place(page, ['B'], at(0, 22));
    await frame(page);
    // (The floor under the parts is in shadow, so it is compared with the part and not with bare floor.)
    expect(dist(await colorAt(page, [10, 27, 6]), topBefore)).toBeLessThan(15);
    expect(dist(await colorAt(page, [10, 5, 6]), topBefore)).toBeGreaterThan(25);
    // Its edges came along: on the moved outline, and no longer on the old one.
    expect(await edgeAt(page, [20, 27, 6])).toBe(true);
    expect(await edgeAt(page, [20, 5, 6])).toBe(false);
    expect((await pickAt(page, [10, 27, 6]))[0]).toMatchObject({ path: ['B'], index: 5 });
    expect(await pickAt(page, [10, 5, 6])).toEqual([]);
    // Still right once the ID image is current again, and for one that did not move.
    await ready(page);
    expect((await pickAt(page, [10, 27, 6]))[0]).toMatchObject({ path: ['B'], index: 5 });
    expect((await pickAt(page, [43, 10, 10]))[0]).toMatchObject({ path: ['S', 'C'] });
    // Several moves before a frame: every one of them arrives.
    await page.evaluate(() => {
      const v = window.__viewport!.viewport;
      const f = (x: number, y: number) => ({
        origin: [x, y, 0] as [number, number, number],
        z: [0, 0, 1] as [number, number, number],
        x: [1, 0, 0] as [number, number, number],
      });
      v.placeInstances([{ path: ['S', 'C'], placement: f(60, 0) }]);
      v.placeInstances([{ path: ['B'], placement: f(0, 0) }]);
      v.placeInstances([{ path: ['nobody'], placement: f(0, 0) }]);
    });
    await frame(page);
    expect(await edgeAt(page, [20, 5, 6])).toBe(true);
    expect(await edgeAt(page, [60, 5, 6])).toBe(true);
    expect((await stats(page)).batchBuilds).toBe(before.batchBuilds);
  });

  test('hide, recolour and an unknown shape touch only what changed', async ({ page }) => {
    await twoBoxes(page);
    await page.evaluate(() => window.__viewport!.shapeBox('pin', [4, 4, 4], '#2f6fed'));
    const list: ViewportInstance[] = [
      { path: ['B'], shape: 'box', placement: at(0) },
      { path: ['C'], shape: 'box', placement: at(30) },
      { path: ['P'], shape: 'pin', placement: at(60) },
      { path: ['late'], shape: 'later', placement: at(70) },
    ];
    await setInstances(page, list);
    await ready(page);
    const s0 = await stats(page);
    expect(s0).toMatchObject({ instances: 4, shown: 3, batches: 2 });
    const [r, , b] = await colorAt(page, [62, 2, 4]);
    expect(b - r).toBeGreaterThan(60); // the part's own blue
    const top = await colorAt(page, [40, 5, 6]);

    // The same list again costs nothing: no batch is built and the pick image stays valid.
    const refreshes = () =>
      page.evaluate(() => window.__viewport!.viewport.getPickStats().idRefreshes);
    const images = await refreshes();
    await setInstances(page, list);
    await ready(page);
    expect((await stats(page)).batchBuilds).toBe(s0.batchBuilds);
    expect(await refreshes()).toBe(images);
    // Hiding one rebuilds only its shape's batch.
    await setInstances(page, [list[0]!, { ...list[1]!, visible: false }, list[2]!, list[3]!]);
    await ready(page);
    expect(await stats(page)).toMatchObject({ shown: 2, batchBuilds: s0.batchBuilds + 1 });
    expect(await pickAt(page, [40, 5, 6])).toEqual([]);
    expect(dist(await colorAt(page, [40, 5, 6]), top)).toBeGreaterThan(25);

    // Hiding everything and showing it again leaves the view alone.
    const camera = () => page.evaluate(() => window.__viewport!.viewport.getCameraState());
    const view = await camera();
    await setInstances(
      page,
      list.map((i) => ({ ...i, visible: false })),
    );
    await ready(page);
    expect((await stats(page)).shown).toBe(0);
    await setInstances(page, list);
    await ready(page);
    expect(await camera()).toEqual(view);

    // One in its own colour is drawn apart from the others of its shape.
    await setInstances(page, [list[0]!, { ...list[1]!, color: '#d23b3b' }, list[2]!, list[3]!]);
    await ready(page);
    expect(await stats(page)).toMatchObject({ shown: 3, batches: 3 });
    const red = await colorAt(page, [40, 5, 6]);
    expect(red[0] - red[2]).toBeGreaterThan(60);
    expect((await pickAt(page, [40, 5, 6]))[0]).toMatchObject({ path: ['C'], index: 5 });

    // The missing shape arrives, and one in use goes.
    await page.evaluate(() => window.__viewport!.shapeBox('later', [5, 5, 5]));
    await ready(page);
    expect((await pickAt(page, [72, 2, 5]))[0]).toMatchObject({ path: ['late'], index: 5 });
    await page.evaluate(() => window.__viewport!.shapeBox('box', null));
    await ready(page);
    expect(await stats(page)).toMatchObject({ instances: 4, shown: 2 });
    expect(await pickAt(page, [10, 5, 6])).toEqual([]);
    // Replaced by another size under the same id.
    await page.evaluate(() => window.__viewport!.shapeBox('pin', [4, 4, 9], '#2f6fed'));
    await ready(page);
    expect((await pickAt(page, [62, 2, 9]))[0]!.point[2]).toBeCloseTo(9, 3);
  });

  test('a section cuts and caps every instance, and picks ignore what it removed', async ({
    page,
  }) => {
    await twoBoxes(page);
    await setInstances(page, [
      { path: ['B'], shape: 'box', placement: at(0) },
      { path: ['C'], shape: 'box', placement: at(0, 20) },
      { path: ['D'], shape: 'box', placement: at(0, 40), color: '#d23b3b' },
    ]);
    await page.evaluate(() => {
      const v = window.__viewport!.viewport;
      v.setView('right', false); // from +x
      v.setSection({ origin: [10, 0, 0], normal: [1, 0, 0], caps: true });
    });
    await frame(page);
    const cap: RGB = [144, 151, 161]; // the default colour, 20 % darker, unlit
    expect(await offCap(page, [10, 5, 3], cap)).toBeLessThan(14);
    expect(await offCap(page, [10, 25, 3], cap)).toBeLessThan(14);
    expect(await offCap(page, [10, 45, 3], [168, 47, 47])).toBeLessThan(14);
    expect(dist(await colorAt(page, [10, 15, 3]), BACKGROUND)).toBeLessThan(40); // not between
    expect((await page.evaluate(() => window.__viewport!.viewport.getTouchStats())).capsDrawn).toBe(
      2,
    );
    // The cut stays where it is while a part is dragged through it: wholly removed, then whole.
    await place(page, ['C'], at(11, 20));
    await frame(page);
    expect(dist(await colorAt(page, [10, 25, 3]), BACKGROUND)).toBeLessThan(40);
    await place(page, ['C'], at(-15, 20));
    await ready(page);
    const [far] = await pickAt(page, [5, 25, 3]);
    expect(far).toMatchObject({ path: ['C'], index: 1 }); // its own +x end, at x = 5
    expect(await pickAt(page, [10, 5, 3])).toEqual([]); // cut open: only back faces are left
    await page.evaluate(() => window.__viewport!.viewport.setSection(null));
    await ready(page);
    expect((await pickAt(page, [20, 5, 3]))[0]).toMatchObject({ path: ['B'], index: 1 });
  });

  test('highlights: one face, or a whole sub-assembly, and they follow a drag', async ({
    page,
  }) => {
    await twoBoxes(page);
    const plainB = await colorAt(page, [10, 5, 6]);
    const plainC = await colorAt(page, [43, 10, 10]);
    const highlight = (selected: unknown[], instances: string[][]) =>
      page.evaluate(
        ([s, i]) => {
          const v = window.__viewport!.viewport;
          v.setHighlights({ selected: s as never, preselected: [] });
          v.setInstanceHighlights({ selected: i as string[][], preselected: [] });
        },
        [selected, instances] as const,
      );
    await highlight([{ bodyId: 'B1', path: ['B'], kind: 'face', index: 5 }], []);
    await frame(page);
    expect(dist(await colorAt(page, [10, 5, 6]), plainB)).toBeGreaterThan(25);
    expect(dist(await colorAt(page, [43, 10, 10]), plainC)).toBeLessThan(6);

    await highlight([], [['S']]); // C is inside S
    await frame(page);
    expect(dist(await colorAt(page, [10, 5, 6]), plainB)).toBeLessThan(6);
    const tinted = await colorAt(page, [43, 10, 10]);
    expect(dist(tinted, plainC)).toBeGreaterThan(20);
    await place(page, ['S', 'C'], turned(40, 30));
    await frame(page);
    expect(dist(await colorAt(page, [43, 40, 10]), tinted)).toBeLessThan(12);
    expect(dist(await colorAt(page, [43, 10, 10]), tinted)).toBeGreaterThan(20);

    await highlight([{ bodyId: 'B1', path: ['gone'], kind: 'face', index: 5 }], [['gone']]);
    await frame(page); // nothing to draw, nothing thrown
  });

  test('perf probe: 500 instances, 1M triangles', async ({ page }) => {
    test.skip(!process.env.WREN_PERF, 'perf probe: set WREN_PERF=1');
    test.setTimeout(240_000);
    await open(page, `${QUERY}&empty=1`);
    const r = await page.evaluate(async () => {
      const h = window.__viewport!;
      const v = h.viewport;
      const t0 = performance.now();
      const paths = h.loadInstances(500, 25, 1_000_000);
      const build = performance.now() - t0;
      await v.nextFrame();
      const first = performance.now() - t0;
      await v.whenPickReady();
      const step = async (each: (i: number) => void) => {
        const ms: number[] = [];
        for (let i = 0; i < 20; i++) {
          const t = performance.now();
          each(i);
          ms.push(performance.now() - t);
          await v.nextFrame();
        }
        ms.sort((a, b) => a - b);
        // These frames only: `stats()` averages the last 60, the first one with its shaders included.
        const frames = (v as unknown as { frameTimes: number[] }).frameTimes.slice(-20);
        return { call: ms[17] as number, frame: frames.reduce((a, b) => a + b, 0) / 20 };
      };
      const orbit = await step((i) =>
        v.setViewDirection([Math.cos(i / 20), Math.sin(i / 20), 0.6], false),
      );
      const drag = await step((i) =>
        v.placeInstances(
          paths.map((path, k) => ({
            path,
            placement: {
              origin: [(k % 23) * 14, Math.floor(k / 23) * 14, i],
              z: [0, 0, 1],
              x: [1, 0, 0],
            },
          })),
        ),
      );
      const pick = await step((i) => {
        v.pick(200 + i * 5, 200 + i * 3);
      });
      const { drawCalls, triangles } = v.stats();
      return {
        build,
        first,
        orbit,
        drag,
        pick,
        drawCalls,
        triangles,
        batches: v.getInstanceStats(),
      };
    });
    const f = (n: number) => n.toFixed(1);
    console.log(
      `[perf] 500 instances, ${r.triangles} triangles, ${r.drawCalls} draw calls: build ${f(r.build)} ms, ` +
        `first frame ${f(r.first)} ms, orbit frame ${f(r.orbit.frame)} ms, moving all of them ` +
        `${f(r.drag.call)} ms + frame ${f(r.drag.frame)} ms, pick p90 ${f(r.pick.call)} ms`,
    );
    expect(r.batches).toMatchObject({ shown: 500, batches: 25, batchBuilds: 25 });
    expect(r.drawCalls).toBeLessThan(80);
    if (process.env.WREN_PERF_ASSERT) {
      expect(r.orbit.frame).toBeLessThan(8 * PERF_FACTOR);
      expect(r.drag.call + r.drag.frame).toBeLessThan(16 * PERF_FACTOR);
      expect(r.pick.call).toBeLessThan(16 * PERF_FACTOR);
    }
  });
});
