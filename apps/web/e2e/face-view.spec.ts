import { devices, expect, type Page, test } from '@playwright/test';
import {
  addBox,
  app,
  boot,
  cameraStill,
  done,
  palette,
  sketchOn,
  tool,
  toPage,
  touch,
} from './helpers';
import { standDoc } from './support/assembly-parts';

/**
 * "Normal to" (owner, 2026-12-26: "a way to make the screen normal to a face when in a mode for
 * creating parts like when right clicking a face"): from the right-click ring, the 8 key and the
 * palette, also while a tool is picking and in a sketch.
 */

type V3 = [number, number, number];

/** Where the eye is, seen from what the view turns around (unit vector), and how far. */
const eye = (page: Page) =>
  page.evaluate(() => {
    const c = (
      window as unknown as {
        __wrenViewport: {
          getCameraState(): { position: number[]; target: number[]; distance: number };
        };
      }
    ).__wrenViewport.getCameraState();
    return {
      from: c.position.map((p, k) => (p - (c.target[k] as number)) / c.distance) as V3,
      distance: c.distance,
    };
  });

async function facing(page: Page, normal: V3) {
  await cameraStill(page);
  const { from } = await eye(page);
  for (const k of [0, 1, 2] as const) expect(from[k]).toBeCloseTo(normal[k], 2);
}

const menu = (page: Page) => page.getByTestId('radial-menu');
const items = async (page: Page) =>
  menu(page)
    .locator('[data-item]')
    .evaluateAll((all) => all.map((e) => e.getAttribute('data-item')));

/** Moving onto an item soon after the ring opens is a flick, which chooses it as well. */
async function choose(page: Page, id: string) {
  await menu(page)
    .locator(`[data-item="${id}"]`)
    .click({ timeout: 3000 })
    .catch(() => {});
  await expect(menu(page)).toHaveCount(0);
}

async function rightClick(page: Page, p: V3) {
  const at = await toPage(page, p);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(menu(page)).toBeVisible();
}

// The box is 40 × 30 × 20 with a corner on the origin.
const FRONT: V3 = [20, 0, 10];
const TOP: V3 = [20, 15, 20];

async function start(page: Page) {
  await boot(page);
  await addBox(page);
  await app(page).idle();
  await done(page);
  await page.keyboard.press('0');
  await cameraStill(page);
}

test.describe('mouse and keyboard', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('right click a face: the view turns to it and centres it, at the same scale', async ({
    page,
  }) => {
    await start(page);
    const { distance } = await eye(page);
    await rightClick(page, FRONT);
    expect(await items(page)).toContain('normal');
    await choose(page, 'normal');
    await facing(page, [0, -1, 0]);
    expect((await eye(page)).distance).toBeCloseTo(distance, 1);

    // World up is up, the face is not mirrored, and it sits in the free part of the view.
    const mid = await toPage(page, FRONT);
    const up = await toPage(page, [20, 0, 20]);
    const right = await toPage(page, [40, 0, 10]);
    expect(up.y).toBeLessThan(mid.y - 20);
    expect(up.x).toBeCloseTo(mid.x, 0);
    expect(right.x).toBeGreaterThan(mid.x + 40);
    const left = (await page.getByTestId('left-panel').boundingBox()) as {
      x: number;
      width: number;
    };
    expect(mid.x).toBeGreaterThan(left.x + left.width);

    // The 8 key: the selected face.
    await page.keyboard.press('0');
    await cameraStill(page);
    const top = await toPage(page, TOP);
    await page.mouse.click(top.x, top.y);
    await expect.poll(async () => (await app(page).ui()).selection).toEqual(['face']);
    await page.keyboard.press('8');
    await facing(page, [0, 0, 1]);
    const c = await toPage(page, TOP);
    expect((await toPage(page, [20, 30, 20])).y).toBeLessThan(c.y - 20); // +Y is up on a top face
  });

  test('without a face it says what to do, and the pointer is enough', async ({ page }) => {
    await start(page);
    await page.mouse.move(640, 5);
    await palette(page, 'Normal to the selected face');
    await expect(page.getByText('Select a flat face first, or point at one.')).toBeVisible();
    const at = await toPage(page, [40, 15, 10]);
    await page.mouse.move(at.x - 3, at.y);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    await page.keyboard.press('8');
    await facing(page, [1, 0, 0]);
  });

  test('while a tool picks: the ring only changes the view, the pick goes on', async ({ page }) => {
    await start(page);
    const a = app(page);
    await tool(page, 'fillet');
    const edge = await toPage(page, [20, 0, 20]);
    await page.mouse.click(edge.x, edge.y);
    await a.idle();
    const { featureId, picking } = await a.ui();
    expect(picking).not.toBeNull();

    await rightClick(page, FRONT);
    expect((await items(page)).filter((i) => i !== 'repeat')).toEqual([
      'normal',
      'fit',
      'iso',
      'undo',
      'redo',
    ]);
    await choose(page, 'normal');
    await facing(page, [0, -1, 0]);
    const now = await a.ui();
    expect(now.picking).toEqual(picking);
    expect(now.featureId).toBe(featureId);
    expect(now.selection).toEqual([]);

    // Seen from the front, its left edge is easy to add.
    const side = await toPage(page, [0, 0, 10]);
    await page.mouse.click(side.x, side.y);
    await a.idle();
    const f = (await a.doc()).parts[0]?.features.at(-1);
    expect(f?.type === 'fillet' && f.edges.length).toBe(2);
  });

  test('in a sketch it goes back to the sketch plane', async ({ page }) => {
    await start(page);
    await page.keyboard.press('s');
    await sketchOn(page, 'Front');
    await facing(page, [0, -1, 0]);
    await page.mouse.move(700, 400);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(820, 330, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    await cameraStill(page);
    expect(Math.abs((await eye(page)).from[1])).toBeLessThan(0.98);
    await page.keyboard.press('8');
    await facing(page, [0, -1, 0]);
    await palette(page, 'Normal to the sketch');
    await facing(page, [0, -1, 0]);
    expect((await app(page).ui()).sketch).not.toBeNull();
  });

  test('in an assembly the ring turns to the flat face it was opened on', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('wren.previewAssemblies', '1'));
    await boot(page);
    const a = app(page);
    await a.load(standDoc());
    await a.idle();
    const close = page.getByRole('button', { name: 'Close welcome' });
    if (await close.isVisible()) await close.click();
    await page.getByTestId('part-switcher').click();
    await page.getByRole('button', { name: /^Stand/ }).click();
    await a.idle();
    await cameraStill(page);
    await rightClick(page, [8, 0, 5]); // the front of the plate
    expect(await items(page)).toContain('normal');
    await choose(page, 'normal');
    await facing(page, [0, -1, 0]);
  });
});

test.describe('phone, full editor', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    userAgent: devices['iPhone 13'].userAgent,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });

  test('a long press on a face offers it, also while a tool picks', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('wren.fullEditor', '1'));
    await boot(page);
    const close = page.getByRole('button', { name: 'Close welcome' });
    if (await close.isVisible()) await close.tap();
    await addBox(page);
    await app(page).idle();
    const panel = page.getByTestId('right-panel');
    await panel.getByRole('button', { name: 'Done', exact: true }).tap();
    await cameraStill(page);
    await tool(page, 'fillet', 'tap');
    await expect(page.getByTestId('prompt-chip')).toContainText('Select edges');

    const t = await touch(page);
    await t.down([await toPage(page, FRONT)]);
    await expect(menu(page)).toBeVisible();
    await t.up();
    const item = menu(page).locator('[data-item="normal"]');
    await item.tap();
    await facing(page, [0, -1, 0]);
    await expect(page.getByTestId('prompt-chip')).toContainText('Select edges');
    const edge = await toPage(page, [0, 0, 10]);
    await t.tap([edge]);
    await expect(page.getByTestId('prompt-done')).toHaveText('Done');
  });
});
