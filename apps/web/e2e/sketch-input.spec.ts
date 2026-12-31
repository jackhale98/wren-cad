import { expect, type Page, test } from '@playwright/test';
import type { DimensionConstraint, SketchFeature } from '@wren-cad/contracts';
import { app, boot, clickAt, sketchOn, toPage } from './helpers';

/**
 * Drawing to size and saying what holds (ADR-122): sizes typed at the pointer, a constraint chosen
 * before its picks, a dimension that lands where it is put, Esc that stays in the sketch, and the
 * piece a trim takes shown before it goes.
 */

test.use({ viewport: { width: 1280, height: 720 } });

async function sketchOf(page: Page): Promise<SketchFeature> {
  const f = (await app(page).doc()).parts[0]?.features[0];
  if (f?.type !== 'sketch') throw new Error('no sketch');
  return f;
}
const dims = async (page: Page) =>
  (await sketchOf(page)).constraints.filter((c): c is DimensionConstraint => 'value' in c);
const kinds = async (page: Page) => (await sketchOf(page)).constraints.map((c) => c.kind);
const box = async (page: Page) => {
  const pts = (await sketchOf(page)).entities.flatMap((e) =>
    e.kind === 'point' ? [[e.x, e.y] as const] : [],
  );
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(
    (v) => Math.round(v * 1e4) / 1e4,
  );
};
const hover = async (page: Page, x: number, y: number) => {
  const s = await toPage(page, [x, y, 0]);
  await page.mouse.move(s.x - 6, s.y);
  await page.mouse.move(s.x, s.y);
};

async function start(page: Page) {
  await boot(page);
  await page.keyboard.press('s');
  await sketchOn(page, 'Top');
}

test('a rectangle and a circle drawn to typed sizes @smoke', async ({ page }) => {
  test.slow();
  await start(page);
  const a = app(page);
  const sizes = page.getByTestId('draw-sizes');
  await page.getByRole('button', { name: 'Rectangle' }).click();
  await clickAt(page, 10, 8);
  await hover(page, 40, 25);
  // The sizes as they are, at the pointer.
  await expect(sizes.getByRole('textbox', { name: 'Width' })).toHaveValue(
    /^(29|30|31)(\.\d+)? mm$/,
  );
  await page.keyboard.type('60');
  await page.keyboard.press('Tab');
  await page.keyboard.type('14 mm');
  await expect(sizes.locator('[data-typed]')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/draw-sizes.png' });
  await page.keyboard.press('Enter');
  await a.settled();
  expect(await box(page)).toEqual([10, 8, 70, 22]);
  expect((await dims(page)).map((d) => [d.kind, d.value, d.driving])).toEqual([
    ['length', '60', true],
    ['length', '14 mm', true],
  ]);
  await expect(sizes).toHaveCount(0);

  // A size greater than zero, or it is not placed.
  await page.keyboard.press('Shift+C');
  await clickAt(page, -30, 10);
  await hover(page, -22, 10);
  await page.keyboard.type('0');
  await page.keyboard.press('Enter');
  await expect(sizes).toContainText('greater than zero');
  await page.keyboard.type('20');
  await page.keyboard.press('Enter');
  await a.settled();
  expect((await dims(page)).at(-1)).toMatchObject({ kind: 'diameter' });
  const circle = (await sketchOf(page)).entities.find((e) => e.kind === 'circle');
  expect(circle).toMatchObject({ radius: 10 });
});

test('a line chain by length and angle; Esc gives the pointer back its say', async ({ page }) => {
  test.slow();
  await start(page);
  const a = app(page);
  const sizes = page.getByTestId('draw-sizes');
  await clickAt(page, 10, 10);
  await hover(page, 30, 10);
  await page.keyboard.type('35');
  await page.keyboard.press('Enter');
  await a.settled();
  await hover(page, 45, 40);
  await page.keyboard.type('20');
  await page.keyboard.press('Tab');
  await page.keyboard.type('60');
  await page.keyboard.press('Enter');
  await a.settled();
  const pts = (await sketchOf(page)).entities.flatMap((e) =>
    e.kind === 'point' ? [[Math.round(e.x * 100) / 100, Math.round(e.y * 100) / 100]] : [],
  );
  expect(pts).toEqual([
    [10, 10],
    [45, 10],
    [55, 27.32],
  ]);
  expect((await dims(page)).map((d) => d.kind)).toEqual(['length', 'length', 'angle']);
  // Typed, then thought better of: the first Esc drops the size, the line goes on.
  await page.keyboard.type('99');
  await expect(sizes.locator('[data-typed]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(sizes.locator('[data-typed]')).toHaveCount(0);
  await expect(sizes).toBeVisible();
});

test('a constraint chosen first asks for its picks, and stays for the next', async ({ page }) => {
  test.slow();
  await start(page);
  const a = app(page);
  await clickAt(page, 10, 10);
  await clickAt(page, 40, 14);
  await page.keyboard.press('Escape');
  await clickAt(page, 10, 25);
  await clickAt(page, 40, 34);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await a.settled();
  await page.getByRole('button', { name: 'Constraints' }).click();
  const menu = page.getByRole('menu', { name: 'Constraints' });
  await expect(menu.getByRole('menuitem', { name: /^Parallel/ })).toContainText('Pick two lines');
  await page.screenshot({ path: 'test-results/constraints-menu.png' });
  await menu.getByRole('menuitem', { name: /^Parallel/ }).click();
  const chip = page.getByTestId('prompt-chip');
  await expect(chip).toContainText('Parallel: pick two lines');
  await clickAt(page, 25, 12);
  await expect(chip).toContainText('1');
  await clickAt(page, 25, 29.5);
  await a.settled();
  expect(await kinds(page)).toContain('parallel');
  await expect(chip).toBeVisible();
  // Esc puts the constraint down, and stays in the sketch however often it is pressed.
  await page.keyboard.press('Escape');
  await expect(chip).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByText('Still in the sketch')).toBeVisible();
  expect((await a.ui()).sketch).toBeTruthy();

  // A point and a line: coincident puts the one on the other.
  const p = (await sketchOf(page)).entities.filter((e) => e.kind === 'point');
  const end = p[2] as { x: number; y: number };
  await clickAt(page, end.x, end.y);
  await page.getByRole('button', { name: 'Constraints' }).click();
  await menu.getByRole('menuitem', { name: /^Coincident/ }).click();
  await clickAt(page, 25, 12);
  await a.settled();
  expect(await kinds(page)).toContain('pointOn');
});

test('a dimension goes where it is put, over other geometry too', async ({ page }) => {
  test.slow();
  await start(page);
  const a = app(page);
  await page.getByRole('button', { name: 'Rectangle' }).click();
  await clickAt(page, -20, 0);
  await clickAt(page, 60, 30);
  await page.keyboard.press('Shift+C');
  await clickAt(page, 30, -12);
  await clickAt(page, 36, -12);
  await page.keyboard.press('Escape');
  await a.settled();
  await page.keyboard.press('d');
  // The two vertical sides, the label on the circle below.
  await clickAt(page, -20, 15);
  await clickAt(page, 60, 15);
  await hover(page, 30, -18);
  await expect(page.getByTestId('dimension-preview')).toContainText('80');
  await page.screenshot({ path: 'test-results/dimension-preview.png' });
  await clickAt(page, 30, -18);
  const editor = page.getByTestId('dimension-editor').getByRole('textbox');
  await expect(editor).toBeFocused();
  await editor.fill('84');
  await editor.press('Enter');
  await a.settled();
  expect(await dims(page)).toMatchObject([{ kind: 'distance', value: '84' }]);
  // The origin, though a side of the rectangle runs through it: to the circle's centre.
  await clickAt(page, 0, 0);
  await clickAt(page, 30, -12);
  await clickAt(page, 15, -25);
  await expect(editor).toBeFocused();
  await editor.press('Escape');
  await a.settled();
  expect((await dims(page)).at(-1)).toMatchObject({ kind: 'hDistance', a: '@origin' });
});

test('trim shows the piece it takes; the message goes with the undo', async ({ page }) => {
  test.slow();
  await start(page);
  const a = app(page);
  await clickAt(page, 0, 10);
  await clickAt(page, 60, 10);
  await page.keyboard.press('Escape');
  await clickAt(page, 20, 0);
  await clickAt(page, 20, 25);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await a.settled();
  await page.keyboard.press('d');
  await clickAt(page, 40, 10);
  await clickAt(page, 40, 20);
  const editor = page.getByTestId('dimension-editor').getByRole('textbox');
  await editor.press('Enter');
  await a.settled();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /Trim/ }).click();
  await hover(page, 45, 10);
  await expect
    .poll(async () => {
      await hover(page, 45.2, 10);
      return (await a.ui()).sketch?.cut ?? 0;
    })
    .toBeGreaterThan(1);
  await page.screenshot({ path: 'test-results/trim-piece.png' });
  await clickAt(page, 45, 10);
  await a.settled();
  const line = (await box(page))[2];
  expect(line).toBe(20);
});
