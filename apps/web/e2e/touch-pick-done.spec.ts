import { devices, expect, type Page, test } from '@playwright/test';
import type { FilletFeature } from '@wren-cad/contracts';
import { addBox, app, boot, cameraStill, tool, toPage } from './helpers';
import { expectTouchTarget } from './targets';

/**
 * Accepting picks without a keyboard (user report, 2026-12-26: "on mobile there's no way to accept
 * after selecting edges for a feature like filleting"). Enter ends a list of picks on a desktop; a
 * finger has the prompt's Done (or Next, when another pick follows). An inspector that would lie
 * over the model steps aside while a pick is due and comes back with the values.
 */

const S = process.env.WREN_SHOTS;
const shot = (page: Page, name: string) =>
  S ? page.screenshot({ path: `${S}/${name}.png` }) : Promise.resolve();

async function start(page: Page) {
  await page.addInitScript(() => localStorage.setItem('wren.fullEditor', '1'));
  await boot(page);
  const close = page.getByRole('button', { name: 'Close welcome' });
  if (await close.isVisible()) await close.tap();
  await addBox(page);
  await app(page).idle();
  await inspector(page).getByRole('button', { name: 'Done', exact: true }).tap();
  await cameraStill(page);
}

const inspector = (page: Page) => page.getByTestId('right-panel');
const accept = (page: Page) => page.getByTestId('prompt-done');

async function tapAt(page: Page, p: [number, number, number]) {
  const at = await toPage(page, p);
  await page.touchscreen.tap(at.x, at.y);
  await app(page).idle();
}

const last = async (page: Page) => (await app(page).doc()).parts[0]?.features.at(-1);

for (const [name, viewport, userAgent] of [
  ['phone', { width: 390, height: 844 }, devices['iPhone 13'].userAgent],
  ['tablet, upright', { width: 744, height: 1133 }, devices['iPad Mini'].userAgent],
] as const) {
  test.describe(name, () => {
    test.use({ viewport, userAgent, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

    test('fillet: pick two edges, Done, then the radius', async ({ page }) => {
      test.slow();
      await start(page);
      const a = app(page);
      const before = (await a.regen())?.bodies[0]?.volume ?? 0;
      await tool(page, 'fillet', 'tap');
      await expect(page.getByTestId('prompt-chip')).toContainText('Select edges');
      await expect(accept(page)).toHaveCount(0); // nothing to accept yet

      // The box is 40 × 30 × 20 on the origin: the front and the right edge of its top.
      await tapAt(page, [20, 0, 20]);
      await expect(accept(page)).toHaveText('Done');
      await expectTouchTarget(accept(page), 'Done');
      // The view stays free for the second edge, although the new feature is open for editing.
      await expect(inspector(page)).toHaveAttribute('inert');
      await shot(page, `done-${viewport.width}-1`);
      await tapAt(page, [40, 15, 20]);
      await expect(page.getByTestId('prompt-chip')).toContainText('2');
      expect(((await last(page)) as FilletFeature).edges).toHaveLength(2);

      // A look at the list on the way does not end the pick.
      await page.getByTestId('right-toggle').tap();
      await expect(inspector(page)).not.toHaveAttribute('inert');
      await page.getByTestId('right-toggle').tap();
      await expect(inspector(page)).toHaveAttribute('inert');
      expect((await a.ui()).picking).not.toBeNull();

      // Accept: the prompt goes, the values come, the model shows the fillet.
      await accept(page).tap();
      await expect(page.getByTestId('prompt-chip')).toHaveCount(0);
      await expect(inspector(page)).not.toHaveAttribute('inert');
      await expect(inspector(page).getByLabel('Radius').first()).toBeVisible();
      await a.idle();
      expect((await a.regen())?.bodies[0]?.volume ?? before).toBeLessThan(before);
      await shot(page, `done-${viewport.width}-2`);

      // Finished: the panel leaves again and the feature is there.
      await inspector(page).getByRole('button', { name: 'Done', exact: true }).tap();
      await expect(inspector(page)).toHaveAttribute('inert');
      expect((await a.ui()).featureId).toBeNull();
      expect((await last(page))?.type).toBe('fillet');
      await shot(page, `done-${viewport.width}-3`);
    });

    test('draft: Next leads to the second pick, and a face can be added later', async ({
      page,
    }) => {
      test.slow();
      await start(page);
      const a = app(page);
      await tool(page, 'draft', 'tap');
      await tapAt(page, [20, 0, 8]); // the front face
      await expect(accept(page)).toHaveText('Next');
      await accept(page).tap();
      await expect(page.getByTestId('prompt-chip')).toContainText('neutral');
      await expect(accept(page)).toHaveCount(0);
      await tapAt(page, [20, 15, 20]); // the top face: a single pick moves on by itself
      await expect(page.getByTestId('prompt-chip')).toHaveCount(0);
      await expect(inspector(page)).not.toHaveAttribute('inert');
      expect(await last(page)).toMatchObject({ type: 'draft', faces: [{ kind: 'face' }] });

      // Picking from the panel's own field: it steps aside, and Done brings it back.
      const add = inspector(page).getByRole('button', { name: 'Add', exact: true });
      await expectTouchTarget(add, 'Add');
      await expectTouchTarget(inspector(page).getByRole('button', { name: /^Remove/ }), 'Remove');
      await add.tap();
      await expect(inspector(page)).toHaveAttribute('inert');
      await expect(accept(page)).toHaveText('Done');
      await accept(page).tap();
      await expect(inspector(page)).not.toHaveAttribute('inert');
      expect((await a.ui()).picking).toBeNull();
    });
  });
}
