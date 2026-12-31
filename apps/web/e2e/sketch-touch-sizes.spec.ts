import { devices, expect, type Page, test } from '@playwright/test';
import { app, boot, cameraStill, toPage, touch } from './helpers';

/**
 * Sizes typed while drawing with a finger (ADR-122): the fields are out of the way of the next tap,
 * wherever that is, and Place puts the shape down at the typed size.
 */

for (const [name, viewport, device] of [
  ['tablet', { width: 1180, height: 820 }, 'iPad Pro 11'],
  ['narrow tablet', { width: 744, height: 1133 }, 'iPad Mini'],
] as const) {
  test.describe(name, () => {
    test.use({
      viewport,
      userAgent: devices[device].userAgent,
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });

    const lines = async (page: Page) => {
      await app(page).settled();
      const f = (await app(page).doc()).parts[0]?.features[0];
      return f?.type === 'sketch' ? f : null;
    };

    test('a rectangle by two taps, any way round, and one by typed sizes', async ({ page }) => {
      test.slow();
      await boot(page);
      await page.getByRole('button', { name: 'Close welcome' }).tap();
      const t = await touch(page);
      await page.getByRole('button', { name: 'Sketch', exact: true }).tap();
      await page.getByTestId('plane-chooser').getByRole('button', { name: /Top/ }).tap();
      const tools = page.getByRole('toolbar', { name: 'Sketch tools' });
      await expect(tools).toBeVisible();
      await cameraStill(page);
      await tools.getByRole('button', { name: 'Rectangle', exact: true }).tap();
      const sizes = page.getByTestId('draw-sizes');
      const tapAt = async (x: number, y: number) => {
        const p = await toPage(page, [x, y, 0]);
        const over = await page.evaluate(
          (q) => document.elementFromPoint(q.x, q.y)?.getAttribute('data-testid') ?? null,
          p,
        );
        expect(over, `(${x}, ${y}) is free to tap`).toBe('viewport-canvas');
        await t.tap([p]);
        await page.waitForTimeout(450); // two quick taps are a double-tap
      };
      let n = 0;
      for (const [dx, dy] of [
        [22, -14],
        [-34, -14],
        [22, 14],
      ] as const) {
        await tapAt(20, 24); // clear of the axes, which a finger snaps to
        await expect(sizes.getByRole('textbox', { name: 'Width' })).toBeVisible();
        await tapAt(20 + dx, 24 + dy);
        n += 4;
        await expect
          .poll(async () => (await lines(page))?.entities.filter((e) => e.kind === 'line').length)
          .toBe(n);
        await expect(sizes).toHaveCount(0);
      }

      await tapAt(-30, -25);
      await page.screenshot({ path: `test-results/touch-sizes-${name.replace(' ', '-')}.png` });
      await sizes.getByRole('textbox', { name: 'Width' }).fill('21 mm');
      await sizes.getByRole('textbox', { name: 'Height' }).fill('6 mm');
      await sizes.getByRole('button', { name: 'Place' }).tap();
      await expect
        .poll(async () =>
          (await lines(page))?.constraints.flatMap((c) => ('value' in c ? [c.value] : [])),
        )
        .toEqual(['21 mm', '6 mm']);
    });
  });
}
