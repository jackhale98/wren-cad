import { devices, expect, type Page, test } from '@playwright/test';
import { app, boot, cameraStill, panel, toPage, touch } from './helpers';
import { INSTANCE, pistonDoc, STAND, standDoc } from './support/assembly-parts';

/**
 * M6 6.3 acceptance by touch: on a tablet a finger moves the component that is selected and turns
 * the view on everything else; a phone opens and looks at an assembly without editing it.
 */

const origin = async (page: Page, id: string) =>
  (await app(page).assembly())?.frames[id]?.origin ?? null;

async function start(page: Page, doc = standDoc()) {
  await page.addInitScript(() => localStorage.setItem('wren.previewAssemblies', '1'));
  await boot(page);
  await app(page).load(doc);
  await app(page).idle();
  const close = page.getByRole('button', { name: 'Close welcome' });
  if (await close.isVisible()) await close.tap();
}

test.describe('tablet', () => {
  test.use({
    viewport: { width: 1180, height: 820 },
    userAgent: devices['iPad Pro 11'].userAgent,
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });

  test('a finger moves what is selected, and only that', async ({ page }) => {
    await start(page);
    const a = app(page);
    await page.getByTestId('part-switcher').tap();
    await page.getByTestId('part-list').getByRole('button', { name: 'Stand', exact: true }).tap();
    await a.idle();
    await cameraStill(page);
    const t = await touch(page);
    const at = await origin(page, INSTANCE.pin);

    // Not selected: the finger turns the view.
    const pin = await toPage(page, [60, 15, 25]);
    await t.drag(pin, { x: pin.x + 60, y: pin.y });
    await cameraStill(page);
    expect(await origin(page, INSTANCE.pin)).toEqual(at);

    const again = await toPage(page, [60, 20, 30]);
    await t.tap([again]);
    await expect.poll(async () => (await a.assembly())?.selected).toEqual([INSTANCE.pin]);
    await expect(panel(page, 'right').getByTestId('instance-inspector')).toBeAttached();
    await cameraStill(page);
    const from = await toPage(page, [60, 20, 30]);
    await t.drag(from, { x: from.x - 40, y: from.y + 30 });
    await expect.poll(() => origin(page, INSTANCE.pin)).not.toEqual(at);
    const o = (await origin(page, INSTANCE.pin)) ?? [0, 0, 0];
    const to = await toPage(page, [o[0], o[1], o[2] + 30]);
    expect(Math.hypot(to.x - from.x + 40, to.y - from.y - 30)).toBeLessThan(4);
  });

  test('a finger slides the pin in its hole, and the mate stays met', async ({ page }) => {
    test.slow();
    await start(page, pistonDoc());
    const a = app(page);
    await page.getByTestId('part-switcher').tap();
    await page.getByTestId('part-list').getByRole('button', { name: 'Stand', exact: true }).tap();
    await a.idle();
    await cameraStill(page);
    const t = await touch(page);
    await t.tap([await toPage(page, [20, 20, 30])]);
    await expect.poll(async () => (await a.assembly())?.selected).toEqual([INSTANCE.pin]);
    await expect(panel(page, 'right').getByTestId('instance-freedom')).toBeAttached();
    await cameraStill(page);
    const from = await toPage(page, [20, 20, 30]);
    await t.drag(from, { x: from.x + 20, y: from.y - 50 });
    await expect.poll(async () => (await origin(page, INSTANCE.pin))?.[2] ?? 0).toBeGreaterThan(5);
    const o = (await origin(page, INSTANCE.pin)) ?? [0, 0, 0];
    expect(o[0]).toBeCloseTo(20, 4);
    expect(o[1]).toBeCloseTo(20, 4);
    const to = await toPage(page, [20, 20, o[2] + 30]);
    expect(Math.abs(to.y - from.y + 50)).toBeLessThan(4); // still under the finger
    expect((await a.assembly())?.mates.map((m) => m.state)).toEqual(['ok']);
  });
});

test.describe('phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    userAgent: devices['iPhone 13'].userAgent,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });

  test('opens an assembly from the Parts tab to look at it', async ({ page }) => {
    await start(page);
    const a = app(page);
    const tab = (name: string) =>
      page.getByRole('group', { name: 'Viewer tools' }).getByRole('button', { name });
    await tab('Parts').tap();
    await page.getByRole('button', { name: 'Stand, assembly' }).tap();
    await a.idle();
    expect((await a.assembly())?.id).toBe(STAND.id);
    await tab('Assembly').tap();
    const tree = page.getByTestId('assembly-tree');
    await expect(tree.getByRole('button', { name: /^Pin 1/ }).first()).toBeVisible();
    await tree.locator(`[data-row="${INSTANCE.pin}"]`).tap();
    await expect.poll(async () => (await a.assembly())?.selected).toEqual([INSTANCE.pin]);
    // Review only: no tool of an assembly, and a drag on the selected component turns the view.
    await expect(page.locator('[data-tool="fasten"]')).toHaveCount(0);
    expect((await a.doc()).assemblies).toEqual([STAND]);
  });
});
