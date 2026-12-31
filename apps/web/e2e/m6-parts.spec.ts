import { devices, expect, type Page, test } from '@playwright/test';
import type { WrenDoc } from '@wren-cad/contracts';
import { app, boot, palette, pressMod } from './helpers';
import { configPartDoc } from './support/config-part';

/**
 * M6 6.1b acceptance: several parts in one project. The open part is the only one on screen and
 * the only one edited; a duplicate regenerates to the same solid on its own ids; undo goes to the
 * part it changes; a reload opens the first part.
 */

test.use({ viewport: { width: 1280, height: 800 } });

const switcher = (page: Page) => page.getByTestId('part-switcher');
const list = (page: Page) => page.getByTestId('part-list');
const parts = async (page: Page) => (await app(page).doc()).parts;

const volume = async (page: Page) =>
  ((await app(page).regen())?.bodies ?? []).reduce((v, b) => v + (b.volume ?? 0), 0);

async function openPart(page: Page, name: string): Promise<void> {
  await switcher(page).click();
  await list(page).getByRole('button', { name, exact: true }).click();
  await app(page).idle();
  await expect(switcher(page)).toContainText(name);
}

async function closeWelcome(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: 'Close welcome' });
  if (await close.isVisible()) await close.click();
}

test('duplicate a part: the copy builds the same solid from its own features', async ({ page }) => {
  await boot(page);
  await palette(page, 'Open the demo bracket');
  const a = app(page);
  await expect.poll(async () => (await parts(page))[0]?.features.length ?? 0).toBeGreaterThan(2);
  await a.idle();
  const [original] = await parts(page);
  const before = await volume(page);
  const bodies = await a.shownBodies();
  expect(before).toBeGreaterThan(0);

  await switcher(page).click();
  await list(page)
    .getByRole('button', { name: `Duplicate ${original?.name}` })
    .click();
  await a.idle();
  await expect(switcher(page)).toContainText(`${original?.name} copy`);
  await expect(switcher(page)).toContainText('2 parts');
  const copy = (await parts(page))[1];
  const regen = await a.regen();
  // Every reference of the copy resolves on the copy itself: nothing needs attention.
  expect(regen?.features.map((f) => f.state)).toEqual(copy?.features.map(() => 'ok'));
  expect(regen?.features.map((f) => f.id)).toEqual(copy?.features.map((f) => f.id));
  expect(await volume(page)).toBeCloseTo(before, 6);
  // Only the copy's bodies are in the view.
  const shown = await a.shownBodies();
  expect(shown).toHaveLength(bodies.length);
  expect(shown.filter((id) => bodies.includes(id))).toEqual([]);

  // Face of the copy: what is picked belongs to the copy.
  const canvas = await page.getByTestId('viewport-canvas').boundingBox();
  if (!canvas) throw new Error('no viewport');
  await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  await expect.poll(async () => (await a.ui()).selectionKeys.length).toBe(1);
  const [key] = (await a.ui()).selectionKeys; // `bodyId|kind|index|entity`
  expect(shown).toContain(key?.split('|')[0]);
});

test('each part is edited alone, and undo opens the part it changes', async ({ page }) => {
  await boot(page);
  const a = app(page);
  await a.load(configPartDoc(false));
  await a.idle();
  await closeWelcome(page);
  const [first] = await parts(page);
  const plate = await volume(page);

  await switcher(page).click();
  await page.getByTestId('part-new').click();
  await expect(switcher(page)).toContainText('Part 2');
  await a.idle();
  expect(await a.shownBodies()).toEqual([]);
  await palette(page, 'Box');
  await a.idle();
  const box = await volume(page);
  expect(box).toBeGreaterThan(0);
  expect((await parts(page)).map((p) => p.features.length)).toEqual([first?.features.length, 1]);

  await openPart(page, first?.name ?? '');
  expect(await volume(page)).toBeCloseTo(plate, 6);
  expect((await a.regen())?.features).toHaveLength(first?.features.length ?? 0);

  // The last step added the box to the other part: undo shows it going.
  await page.getByRole('button', { name: 'Undo' }).click();
  await a.idle();
  await expect(switcher(page)).toContainText('Part 2');
  expect(await a.shownBodies()).toEqual([]);
  await page.getByRole('button', { name: 'Redo' }).click();
  await a.idle();
  expect(await volume(page)).toBeCloseTo(box, 6);

  // Rename and delete in the list; undo brings the part back, open.
  await switcher(page).click();
  await list(page).getByRole('button', { name: 'Rename Part 2' }).click();
  await page.getByLabel('Part name').fill('Pin');
  await page.keyboard.press('Enter');
  await list(page).getByRole('button', { name: 'Delete Pin' }).click();
  await page.getByTestId('part-delete-confirm').click();
  await page.keyboard.press('Escape');
  await expect(switcher(page)).toContainText(first?.name ?? '');
  expect(await parts(page)).toHaveLength(1);
  await a.idle();
  expect(await volume(page)).toBeCloseTo(plate, 6);
  await pressMod(page, 'z');
  await expect(switcher(page)).toContainText('Pin');
  await a.idle();
  expect(await volume(page)).toBeCloseTo(box, 6);
});

test('a reload shows each part from its stored shape; both parts are saved', async ({ page }) => {
  await boot(page);
  const a = app(page);
  await a.load(configPartDoc(false));
  await a.idle();
  await closeWelcome(page);
  const plate = await volume(page);
  await palette(page, 'New part');
  await expect(switcher(page)).toContainText('Part 2');
  await a.idle();
  await palette(page, 'Box');
  await a.idle();
  await a.flushSave();
  await expect.poll(() => a.cacheSaved()).toBe(true);
  const [first, second] = await parts(page);
  const known = [await a.partRecord(first?.id), await a.partRecord(second?.id)];
  expect(known.map((r) => r?.bodies.length)).toEqual([1, 1]);
  expect(known[0]?.bodies[0]?.volume).toBeCloseTo(plate, 6);

  await page.reload();
  await page.waitForFunction(() => '__wren' in window);
  await a.idle();
  expect((await parts(page)).map((p) => p.features.length)).toEqual([3, 1]);
  await expect(switcher(page)).toContainText('2 parts');
  await expect.poll(() => volume(page)).toBeCloseTo(plate, 6);
  // The shape of the first part was still valid after the second part was edited.
  expect((await a.marks()).cachedBodyMs).toBeGreaterThan(0);
  // The second one is there too, though the engine has not built it since the reload.
  expect(await a.partRecord(second?.id)).toEqual(known[1]);
});

test('a drawing opens the part it shows, and keeps that part from being deleted', async ({
  page,
}) => {
  test.slow();
  await boot(page);
  const a = app(page);
  const doc: WrenDoc = {
    ...configPartDoc(false),
    drawingDefaults: {
      standard: { family: 'iso', gps: 'ISO 1101:2017', surfaceFinish: 'ISO 21920-1:2021' },
      projection: 'first',
    },
  } as WrenDoc;
  await a.load(doc);
  await a.idle();
  await closeWelcome(page);
  const name = doc.parts[0]?.name ?? '';
  await palette(page, 'New drawing');
  await expect.poll(async () => (await a.doc()).drawings.length).toBe(1);
  await page.getByRole('button', { name: 'Back to the model' }).click();
  await palette(page, 'New part');
  await expect(switcher(page)).toContainText('Part 2');
  await a.idle();

  await switcher(page).click();
  await list(page)
    .getByRole('button', { name: `Delete ${name}` })
    .click();
  // Said at once, without the question.
  await expect(list(page).getByRole('alert')).toContainText(`‘${name}’ is used by`);
  await expect(page.getByTestId('part-delete-confirm')).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(await parts(page)).toHaveLength(2);

  if (!(await page.getByTestId('drawings-section').isVisible()))
    await page.getByTestId('right-toggle').click();
  await expect(page.getByTestId('drawing-open')).toContainText(`${name} ·`);
  await page.getByTestId('drawing-open').click();
  await page.getByRole('button', { name: 'Back to the model' }).click();
  await expect(switcher(page)).toContainText(name);
});

test.describe('phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    userAgent: devices['iPhone 13'].userAgent,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });

  test('the Parts tab opens the other part', async ({ page }) => {
    await boot(page);
    const a = app(page);
    const doc = configPartDoc(false);
    const [first] = doc.parts;
    if (!first) throw new Error('no part');
    const pin = { ...first, id: `${first.id.slice(0, -1)}Z`, name: 'Pin', features: [] };
    await a.load({ ...doc, parts: [first, { ...pin, rollbackIndex: 0 }] });
    await a.idle();
    await closeWelcome(page);
    await page
      .getByRole('group', { name: 'Viewer tools' })
      .getByRole('button', { name: 'Parts' })
      .tap();
    const rows = page.getByTestId('parts-list');
    await expect(rows.getByRole('button', { name: first.name, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await rows.getByRole('button', { name: 'Pin', exact: true }).tap();
    await a.idle();
    expect(await a.shownBodies()).toEqual([]);
    await rows.getByRole('button', { name: first.name, exact: true }).tap();
    await a.idle();
    expect(await a.shownBodies()).toHaveLength(1);
  });
});
