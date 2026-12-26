import { expect, type Page, test } from '@playwright/test';
import { app, boot, cameraStill, pressMod, tool, toolButton, toPage } from './helpers';
import { assemblyPartsDoc, PIN, PLATE } from './support/assembly-parts';

/**
 * M6 6.3 acceptance, desktop: a plate and a pin become an assembly. Insert, drag, fasten the pin to
 * the edge of the hole with the real kernel and the real mouse; every change is one undo step, and
 * what does not work says why.
 */

test.use({ viewport: { width: 1280, height: 800 } });

const row = (page: Page, name: string) =>
  page
    .getByTestId('assembly-tree')
    .getByRole('button', { name: new RegExp(`^${name}(?! actions)`) });
const toast = (page: Page, text: string | RegExp) =>
  expect(page.getByTestId('toast')).toContainText(text);

const assembly = async (page: Page) => {
  const doc = await app(page).doc();
  const open = await app(page).assembly();
  const a = doc.assemblies.find((x) => x.id === open?.id);
  if (!a || !open) throw new Error('no assembly is open');
  return { ...a, open };
};
/** Where a component is, by its name. */
const at = async (page: Page, name: string) => {
  const { instances, open } = await assembly(page);
  const id = instances.find((i) => i.name === name)?.id ?? '';
  return open.frames[id]?.origin.map((v) => Math.round(v * 1e4) / 1e4 + 0) ?? null;
};

/** The project with both parts, assemblies switched on in Settings. */
async function start(page: Page) {
  await page.addInitScript(() => localStorage.setItem('wren.previewAssemblies', '1'));
  await boot(page);
  await app(page).load(assemblyPartsDoc());
  await app(page).idle();
  const close = page.getByRole('button', { name: 'Close welcome' });
  if (await close.isVisible()) await close.click();
}

/** Plate 1 fixed at the origin and Pin 1 beside it, at rest on screen. */
async function insertBoth(page: Page) {
  await page.getByTestId('part-switcher').click();
  await page.getByTestId('assembly-new').click();
  const panel = page.getByTestId('insert-panel');
  await panel.getByRole('button', { name: 'Plate' }).click();
  await panel.getByRole('button', { name: 'Pin' }).click();
  await app(page).idle();
  await panel.getByTestId('insert-done').click();
  await expect(panel).toBeHidden();
  await cameraStill(page);
}

/** On the side of the pin that faces the default view, 25 mm up. */
async function onPin(page: Page, name = 'Pin 1') {
  const [x = 0, y = 0, z = 0] = (await at(page, name)) ?? [];
  return toPage(page, [x, y - 5, z + 25]);
}

/** Pin 1's side to the edge of the hole in the plate's top. */
async function fasten(page: Page) {
  await tool(page, 'fasten');
  const pin = await onPin(page);
  await page.mouse.click(pin.x, pin.y);
  await expect(page.getByText(/^Pick where it goes/)).toBeVisible();
  const rim = await toPage(page, [20, 15, 10]);
  await page.mouse.click(rim.x, rim.y);
  await expect(page.getByTestId('mate-inspector')).toBeVisible();
}

test('assemblies are a preview: a switch in Settings offers them', async ({ page }) => {
  await boot(page);
  await app(page).load(assemblyPartsDoc());
  await app(page).idle();
  await page.getByTestId('part-switcher').click();
  await expect(page.getByTestId('assembly-new')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('switch', { name: 'Preview: assemblies' }).click();
  await page.keyboard.press('Escape');
  await page.getByTestId('part-switcher').click();
  await expect(page.getByTestId('assembly-new')).toBeVisible();
});

test('insert, drag, fasten: the pin sits in the hole, each step undone alone', async ({ page }) => {
  await start(page);
  await insertBoth(page);
  const a = app(page);

  // The pin's part was never opened: its shape was built for the assembly.
  const { open } = await assembly(page);
  expect(open.shapes).toEqual([
    { partId: PLATE, state: 'ready' },
    { partId: PIN, state: 'ready' },
  ]);
  expect(await at(page, 'Plate 1')).toEqual([0, 0, 0]);
  expect(open.bounds?.min).toEqual([0, -5, 0]); // the pin stands beside the plate, on y = 0
  await expect(page.getByTestId('part-switcher')).toContainText('Assembly 1');
  await expect(row(page, 'Plate 1')).toBeVisible();
  await expect(toolButton(page, 'extrude')).toHaveCount(0); // a part's tools have no place here

  // Drag: a free component goes with the pointer, as one step.
  const before = await at(page, 'Pin 1');
  const from = await onPin(page);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y - 40, { steps: 6 });
  expect((await a.assembly())?.dragging).toBe(true);
  await page.mouse.up();
  const moved = await at(page, 'Pin 1');
  expect(moved).not.toEqual(before);
  const there = await onPin(page);
  expect(Math.hypot(there.x - from.x - 60, there.y - from.y + 40)).toBeLessThan(3);
  await pressMod(page, 'z');
  await expect.poll(() => at(page, 'Pin 1')).toEqual(before);

  // The plate is fixed: it stays, and says so.
  const plate = await toPage(page, [6, 20, 10]);
  await page.mouse.move(plate.x, plate.y);
  await page.mouse.down();
  await page.mouse.move(plate.x + 40, plate.y, { steps: 4 });
  await page.mouse.up();
  await toast(page, 'Plate 1 is fixed in place');
  expect(await at(page, 'Plate 1')).toEqual([0, 0, 0]);

  // Fasten: the axis of the pin on the centre of the hole's edge, their middles together.
  await fasten(page);
  const mated = await at(page, 'Pin 1');
  expect(mated?.slice(0, 2)).toEqual([20, 20]);
  expect((await a.assembly())?.mates.map((m) => m.state)).toEqual(['ok']);
  await expect(row(page, 'Fasten 1')).toBeVisible();

  // A distance is an expression with units, and one step.
  const distance = page.getByTestId('mate-inspector').getByLabel('Distance', { exact: true });
  await distance.fill('0.5 cm');
  await distance.press('Enter');
  await expect
    .poll(async () => Math.abs(((await at(page, 'Pin 1'))?.[2] ?? 0) - (mated?.[2] ?? 0)))
    .toBeCloseTo(5, 6);
  const undo = page.getByRole('button', { name: 'Undo' }); // the field has the keyboard
  await undo.click();
  await expect.poll(() => at(page, 'Pin 1')).toEqual(mated);
  await undo.click();
  await expect.poll(() => at(page, 'Pin 1')).toEqual(before);
  expect((await assembly(page)).mates).toEqual([]);
});

test('an edited part shows in the assembly, and a lost edge needs attention', async ({ page }) => {
  await start(page);
  await insertBoth(page);
  await fasten(page);
  const a = app(page);
  const height = async () => (await a.assembly())?.bounds?.max[2] ?? 0;
  const pinTop = await height();
  const stored = (await at(page, 'Pin 1'))?.[2] ?? 0;

  // Open the pin from its row, make it longer, and go back.
  await row(page, 'Pin 1').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open part' }).click();
  await a.idle();
  expect(await a.assembly()).toBeNull();
  const pin = (await a.doc()).parts.find((p) => p.id === PIN);
  const [shaft] = pin?.features ?? [];
  if (!shaft) throw new Error('no shaft');
  await a.apply({
    kind: 'updateFeature',
    partId: PIN,
    featureId: shaft.id,
    feature: { ...shaft, height: '50 mm' },
  });
  await a.idle();
  await page.getByTestId('part-switcher').click();
  await page
    .getByTestId('part-list')
    .getByRole('button', { name: 'Assembly 1', exact: true })
    .click();
  await a.idle();
  // The mate holds the pin by the middle of its side: it grows by 10 mm at each end.
  await expect.poll(height).toBeCloseTo(pinTop + 10, 6);
  expect((await a.assembly())?.mates.map((m) => m.state)).toEqual(['ok']);

  // Without the hole there is no edge: the mate says so, and the pin is where the assembly was
  // last edited, not at a place only this session knows.
  expect((await at(page, 'Pin 1'))?.[2]).toBe(stored - 10);
  const hole = (await a.doc()).parts.find((p) => p.id === PLATE)?.features[1];
  await a.apply({ kind: 'removeFeature', partId: PLATE, featureId: hole?.id });
  await a.idle();
  await expect(page.getByTestId('assembly-tree').locator('li[data-state="attention"]')).toHaveCount(
    1,
  );
  expect(await at(page, 'Pin 1')).toEqual([20, 20, stored]);
  await pressMod(page, 'z');
  await a.idle();
  await expect.poll(async () => (await a.assembly())?.mates.map((m) => m.state)).toEqual(['ok']);
});

test('is there again after a reload, shown from the stored shapes', async ({ page }) => {
  await start(page);
  await insertBoth(page);
  await fasten(page);
  const where = await at(page, 'Pin 1');
  const a = app(page);
  await a.flushSave();
  await expect.poll(async () => (await a.library()).length).toBeGreaterThan(0);
  await page.reload();
  await page.waitForFunction(() => '__wrenApp' in window && '__wren' in window);
  await expect(page.getByTestId('part-switcher')).toContainText('Plate');
  await a.idle();
  await page.getByTestId('part-switcher').click();
  await page
    .getByTestId('part-list')
    .getByRole('button', { name: 'Assembly 1', exact: true })
    .click();
  await a.idle();
  expect(await at(page, 'Pin 1')).toEqual(where);
  // Delete with the keyboard: the mate goes with its component, and comes back with it.
  await row(page, 'Pin 1').click();
  await page.keyboard.press('Delete');
  await expect(row(page, 'Pin 1')).toHaveCount(0);
  expect((await assembly(page)).mates).toEqual([]);
  await pressMod(page, 'z');
  await expect(row(page, 'Fasten 1')).toBeVisible();
  expect(await at(page, 'Pin 1')).toEqual(where);
});
