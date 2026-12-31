import { expect, type Page, test } from '@playwright/test';
import { fid } from './fixtures';
import { app, boot, cameraStill, palette, pressMod, tool, toolButton, toPage } from './helpers';
import {
  assemblyPartsDoc,
  INSTANCE,
  PIN,
  PLATE,
  screwDoc,
  standDoc,
} from './support/assembly-parts';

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
async function start(page: Page, doc = assemblyPartsDoc()) {
  await page.addInitScript(() => localStorage.setItem('wren.previewAssemblies', '1'));
  await boot(page);
  await app(page).load(doc);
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

/** The assembly of `standDoc`, with the pin at the left of the plate: nothing is in front of the hole. */
async function openStand(page: Page, doc = standDoc()) {
  for (const i of doc.assemblies[0]?.instances ?? [])
    if (i.id === INSTANCE.pin) i.placement = { ...i.placement, origin: [-40, 20, 0] };
  await start(page, doc);
  await page.getByTestId('part-switcher').click();
  await page.getByTestId('part-list').getByRole('button', { name: 'Stand', exact: true }).click();
  await app(page).idle();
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
  await expect(page.getByText(/^Pick a face, edge or vertex/)).toBeVisible();
  await pinInHole(page);
}

async function pinInHole(page: Page) {
  const pin = await onPin(page);
  await page.mouse.click(pin.x, pin.y);
  await expect(page.getByText(/^Pick (where it goes|the hole or shaft it)/)).toBeVisible();
  const rim = await toPage(page, [20, 15, 10]);
  await page.mouse.click(rim.x, rim.y);
  await expect(page.getByTestId('mate-inspector')).toBeVisible();
}

/** The mate that was just made stays; its panel is open again as that of any mate. */
async function keep(page: Page, name = 'Fasten 1') {
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('mate-inspector')).toBeHidden();
  await row(page, name).click();
}

test('a first assembly is found by its name, and switches the preview on', async ({ page }) => {
  await boot(page);
  await app(page).load(assemblyPartsDoc());
  await app(page).idle();
  const preview = async () => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const on = page.getByRole('switch', { name: 'Preview: assemblies' });
    await expect(on).toBeVisible();
    const state = await on.getAttribute('aria-checked');
    await page.keyboard.press('Escape');
    return state;
  };
  expect(await preview()).toBe('false');
  await page.getByTestId('part-switcher').click();
  await expect(page.getByTestId('part-list')).not.toContainText('Assemblies');
  await expect(page.getByTestId('assembly-new')).toContainText('Preview');
  await page.keyboard.press('Escape');

  await pressMod(page, 'k');
  await page.getByRole('combobox', { name: 'Search commands' }).fill('assembly');
  await expect(page.getByRole('option')).toHaveText([/^New assembly/]);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('insert-panel')).toBeVisible();
  await toast(page, 'Assemblies are a preview');
  expect(await preview()).toBe('true');
  await page.getByTestId('part-switcher').click();
  await expect(page.getByTestId('part-list')).toContainText('Assemblies');
  await expect(page.getByTestId('assembly-new')).toHaveText('New assembly');
});

test('undo names its step and says what it changed elsewhere; a used part stays', async ({
  page,
}) => {
  const standard = {
    family: 'iso',
    gps: 'ISO 1101:2017',
    surfaceFinish: 'ISO 21920-1:2021',
  } as const;
  await openStand(page, { ...standDoc(), drawingDefaults: { standard, projection: 'first' } });
  const a = app(page);
  // The switcher is there on both tabs.
  await page.getByRole('tab', { name: 'Params' }).click();
  await expect(page.getByTestId('part-switcher')).toContainText('Stand');
  await page.getByTestId('part-switcher').click();
  const list = page.getByTestId('part-list');
  await list.getByRole('button', { name: 'Delete Pin' }).click();
  await expect(list.getByRole('alert')).toHaveText(
    '‘Pin’ is used by ‘Stand’. Before you delete it, remove it there.',
  );
  await expect(page.getByTestId('part-delete-confirm')).toHaveCount(0);

  // A drawing of the plate is made and changed, then the assembly is open again.
  await list.getByRole('button', { name: 'Plate', exact: true }).click();
  await a.idle();
  await palette(page, 'New drawing');
  await expect.poll(async () => (await a.doc()).drawings.length).toBe(1);
  await page.getByRole('button', { name: 'Back to the model' }).click();
  const drawing = (await a.doc()).drawings[0];
  const changes = { name: 'Milling' };
  await a.apply({ kind: 'updateDrawing', drawingId: drawing?.id, changes }, 'Edit view');
  await palette(page, 'Open Stand');
  await a.idle();

  const undo = page.getByTestId('app-shell').getByRole('button', { name: 'Undo', exact: true });
  await undo.hover();
  await expect(page.getByRole('tooltip')).toContainText('Undo: Edit view');
  await undo.click();
  await toast(page, 'Undid: Edit view in Plate drawing');
  await expect(page.getByTestId('assembly-tree')).toBeHidden(); // still on the Params tab
  await expect(page.getByTestId('part-switcher')).toContainText('Stand');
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

  // A distance is an expression with units, and one step once the mate is done.
  await keep(page);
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

test('a hole’s edge is taken by its centre all the way round, and a corner is still a corner', async ({
  page,
}) => {
  await openStand(page);
  const a = app(page);
  const second = async () => (await assembly(page)).mates.at(-1)?.b.ref;
  // The circle of the hole starts at +X, where the seam of its wall ends: nothing can be seen there.
  for (const turn of [0, 0.02, 0.25, 0.5, 0.98]) {
    await tool(page, 'fasten');
    const pin = await onPin(page);
    await page.mouse.click(pin.x, pin.y);
    await expect(page.getByText(/^Pick where it goes/)).toBeVisible();
    const [u, v] = [Math.cos(2 * Math.PI * turn), Math.sin(2 * Math.PI * turn)];
    const rim = await toPage(page, [20 + 5 * u, 20 + 5 * v, 10]);
    await page.mouse.move(rim.x, rim.y);
    await page.mouse.click(rim.x, rim.y);
    await expect(page.getByTestId('mate-inspector')).toBeVisible();
    expect((await second())?.kind, `at ${turn} of a turn`).toBe('edge');
    expect((await at(page, 'Pin 1'))?.slice(0, 2)).toEqual([20, 20]);
    await page.keyboard.press('Escape');
    await pressMod(page, 'z');
    await expect.poll(async () => (await assembly(page)).mates.length).toBe(0);
    await cameraStill(page);
  }
  // What can be seen can be picked: the front corner of the plate.
  await tool(page, 'fasten');
  const pin = await onPin(page);
  await page.mouse.click(pin.x, pin.y);
  const corner = await toPage(page, [0, 0, 10]);
  await page.mouse.click(corner.x, corner.y);
  await page.getByRole('option', { name: 'Vertex of Plate 1' }).click();
  await expect(page.getByTestId('mate-inspector')).toBeVisible();
  expect((await second())?.kind).toBe('vertex');
  expect((await a.assembly())?.mates.map((m) => m.state)).toEqual(['ok']);
});

test('a screw goes into the hole at once, can be adjusted, and is one step', async ({ page }) => {
  // The pin with a head on it, upright, beside the plate that stands on edge with its hole in front.
  const doc = screwDoc();
  for (const i of doc.assemblies[0]?.instances ?? []) {
    i.placement =
      i.id === INSTANCE.pin
        ? { origin: [-30, 0, 0], z: [0, 0, 1], x: [1, 0, 0] }
        : { origin: [0, 0, 0], z: [0, -1, 0], x: [1, 0, 0] };
  }
  await start(page, doc);
  await page.getByTestId('part-switcher').click();
  await page.getByTestId('part-list').getByRole('button', { name: 'Stand', exact: true }).click();
  const a = app(page);
  await a.idle();
  await cameraStill(page);
  const steps = (await a.history()).past.length;

  await tool(page, 'fasten');
  // The lower edge of the head, seen from the front and above.
  const under = await toPage(page, [-30, -8, 30]);
  await page.mouse.click(under.x, under.y);
  await expect(page.getByText('Pick where it goes')).toBeVisible();
  const rim = await toPage(page, [20, -10, 25]);
  await page.mouse.click(rim.x, rim.y);

  // Its own axis goes to the back, into the hole: the head is in front of the plate.
  const inspector = page.getByTestId('mate-inspector');
  await expect(inspector).toBeVisible();
  await expect(inspector.getByText('Edge of Pin 1')).toBeVisible();
  await expect.poll(() => at(page, 'Pin 1')).toEqual([20, 20, 20]);
  await expect(page.getByTestId('prompt-chip')).toContainText('Fasten 1: flip or adjust it');
  await inspector.getByRole('button', { name: 'Flip' }).click();
  await expect.poll(() => at(page, 'Pin 1')).toEqual([20, -40, 20]);
  await inspector.getByRole('button', { name: 'Flip' }).click();
  expect((await a.history()).past).toHaveLength(steps + 1);

  // Esc takes it back as a whole; Done keeps it.
  await page.keyboard.press('Escape');
  await expect.poll(() => at(page, 'Pin 1')).toEqual([-30, 0, 0]);
  expect((await assembly(page)).mates).toEqual([]);
  expect((await a.history()).past).toHaveLength(steps);
  await tool(page, 'fasten');
  await page.mouse.click(under.x, under.y);
  await page.mouse.click(rim.x, rim.y);
  await page.getByTestId('prompt-done').click();
  await expect(inspector).toBeHidden();
  expect(await at(page, 'Pin 1')).toEqual([20, 20, 20]);
  expect((await a.history()).past).toHaveLength(steps + 1);
});

test('a screw is repeated on the other holes of its plate, and duplicated', async ({ page }) => {
  // A longer plate with a step on it: two holes from the top, one from the step, one that is wider.
  const doc = screwDoc();
  const plate = doc.parts.find((p) => p.id === PLATE);
  const [slab, hole] = plate?.features ?? [];
  if (!plate || slab?.type !== 'primitive' || slab.shape !== 'box') throw new Error('no slab');
  if (hole?.type !== 'primitive' || hole.shape !== 'cylinder') throw new Error('no hole');
  const cut = (id: string, x: number, radius = '5 mm') => ({
    ...hole,
    id: fid(id),
    name: id,
    radius,
    frame: { origin: [x, 20, -10], z: [0, 0, 1], x: [1, 0, 0] } as typeof hole.frame,
  });
  slab.dx = '120 mm';
  const step = { ...slab, id: fid('STEP'), name: 'Step', op: 'add' as const, dx: '30 mm' };
  step.frame = { origin: [70, 0, 6], z: [0, 0, 1], x: [1, 0, 0] };
  plate.features = [slab, step, hole, cut('HB', 50), cut('HC', 85), cut('HD', 110, '4 mm')];
  plate.rollbackIndex = plate.features.length;
  for (const i of doc.assemblies[0]?.instances ?? [])
    if (i.id === INSTANCE.pin) i.placement = { ...i.placement, origin: [-40, 20, 0] };
  await start(page, doc);
  await page.getByTestId('part-switcher').click();
  await page.getByTestId('part-list').getByRole('button', { name: 'Stand', exact: true }).click();
  const a = app(page);
  await a.idle();
  await cameraStill(page);

  const click = async (point: [number, number, number]) => {
    const p = await toPage(page, point);
    await page.mouse.click(p.x, p.y);
  };
  await tool(page, 'fasten');
  await click([-40, 12, 30]); // the lower edge of the head
  await expect(page.getByText('Pick where it goes')).toBeVisible();
  await click([20, 15, 10]);
  await expect.poll(() => at(page, 'Pin 1')).toEqual([20, 20, -20]);
  await page.keyboard.press('Enter');
  const steps = (await a.history()).past.length;

  await row(page, 'Pin 1').click();
  await page.getByTestId('instance-repeat').click();
  const panel = page.getByTestId('repeat-panel');
  await expect(panel).toContainText('On the other holes in Plate 1 like the one it is in');
  // The one from the top is chosen, the one from the step is offered, the wider one is not.
  const box = (name: string) => panel.getByRole('checkbox', { name });
  await expect(panel.getByRole('checkbox')).toHaveCount(2);
  await expect(box('Hole 1')).toBeChecked();
  await expect(box('Hole 2')).not.toBeChecked();
  await cameraStill(page);
  await click([85, 20, 16]);
  await expect(box('Hole 2')).toBeChecked();
  await click([50, 20, 16]); // on the head of the copy that is drawn there
  await expect(box('Hole 1')).not.toBeChecked();
  await click([50, 20, 10]);
  await expect(box('Hole 1')).toBeChecked();
  expect((await assembly(page)).instances).toHaveLength(2);

  await panel.getByRole('button', { name: 'Place 2 copies' }).click();
  await expect(panel).toBeHidden();
  expect(await at(page, 'Pin 2')).toEqual([50, 20, -20]);
  expect(await at(page, 'Pin 3')).toEqual([85, 20, -14]);
  expect((await assembly(page)).mates).toHaveLength(3);
  await expect(page.getByTestId('instances-inspector')).toContainText('2 components');
  expect((await a.history()).past).toHaveLength(steps + 1);
  await pressMod(page, 'z');
  await expect(row(page, 'Pin 2')).toHaveCount(0);

  // A plain copy goes beside everything, and is held by nothing.
  await row(page, 'Pin 1').click();
  await pressMod(page, 'd');
  await expect(row(page, 'Pin 2')).toBeVisible();
  expect((await at(page, 'Pin 2'))?.[0]).toBeGreaterThan(120);
  expect((await assembly(page)).mates).toHaveLength(1);
});

test('a cylindrical mate: the pin slides and turns in the hole, by hand and by value', async ({
  page,
}) => {
  await start(page);
  await insertBoth(page);
  const a = app(page);
  const inspector = page.getByTestId('mate-inspector');
  const along = inspector.getByLabel('Along the axis');

  await page.locator('[data-tool-group="motion"]').click();
  await page.locator('[data-flyout-item][data-tool="cylindrical"]').click();
  await pinInHole(page);
  expect((await at(page, 'Pin 1'))?.slice(0, 2)).toEqual([20, 20]);
  await expect(row(page, 'Cylindrical 1')).toBeVisible();
  await expect(inspector.getByLabel('Distance', { exact: true })).toHaveCount(0); // it holds none
  await expect(inspector.getByLabel('About the axis')).toHaveValue('0');

  // Drag up and to the side: it goes up as far as the pointer does, and stays on the axis.
  await page.keyboard.press('Enter');
  await cameraStill(page);
  const before = await at(page, 'Pin 1');
  const from = await onPin(page);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 25, from.y - 60, { steps: 6 });
  await page.mouse.up();
  const up = await at(page, 'Pin 1');
  expect(up?.slice(0, 2)).toEqual([20, 20]);
  expect(up?.[2]).toBeGreaterThan(before?.[2] ?? 0);
  expect(Math.abs((await onPin(page)).y - from.y + 60)).toBeLessThan(4); // still under the pointer
  expect((await a.assembly())?.mates.map((m) => m.state)).toEqual(['ok']);

  // A value puts it there once; what the mate does not allow is refused.
  await row(page, 'Cylindrical 1').click();
  await along.fill('1 cm');
  await along.press('Enter');
  await expect(along).toHaveValue('10');
  const typed = await at(page, 'Pin 1');
  expect(typed).not.toEqual(up);
  await row(page, 'Pin 1').click();
  const instance = page.getByTestId('instance-inspector');
  await expect(instance.getByTestId('instance-freedom')).toHaveText(
    'Can turn about 1 axis and slide in 1 direction',
  );
  await instance.getByLabel('Position X').fill('30');
  await instance.getByLabel('Position X').press('Enter');
  await toast(page, 'The mates don’t let it go there');
  expect(await at(page, 'Pin 1')).toEqual(typed);

  // Another type between the same two faces: nothing is left to move.
  await row(page, 'Cylindrical 1').click();
  await inspector.getByRole('combobox', { name: 'Type' }).selectOption('Fasten');
  await expect(row(page, 'Fasten 1')).toBeVisible();
  await expect(inspector.getByText('Moves freely')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('assembly-freedom')).toHaveText('Nothing can move');
  await pressMod(page, 'z');
  await expect(page.getByTestId('assembly-freedom')).toHaveText('2 degrees of freedom');
  expect(await at(page, 'Pin 1')).toEqual(typed);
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

  // The place its mate gives it now is part of that change of the pin, not a step of its own.
  const lower = [20, 20, stored - 10];
  expect(await at(page, 'Pin 1')).toEqual(lower);
  const placed = async () =>
    (await assembly(page)).instances.find((i) => i.name === 'Pin 1')?.placement.origin;
  expect(await placed()).toEqual(lower);
  expect((await a.history()).past.at(-1)?.label).toBe('Edit Shaft');

  // Without the hole there is no edge: the mate says so, and the pin stays where it was seen.
  const hole = (await a.doc()).parts.find((p) => p.id === PLATE)?.features[1];
  await a.apply({ kind: 'removeFeature', partId: PLATE, featureId: hole?.id });
  await a.idle();
  const attention = page.getByTestId('assembly-tree').locator('li[data-state="attention"]');
  await expect(attention).toHaveCount(1);
  await expect(attention).toContainText(
    '‘Plate 1’ no longer has the edge it uses: the feature that made it was deleted from Plate',
  );
  expect(await at(page, 'Pin 1')).toEqual(lower);
  await pressMod(page, 'z');
  await a.idle();
  await expect.poll(async () => (await a.assembly())?.mates.map((m) => m.state)).toEqual(['ok']);
  await pressMod(page, 'z');
  await a.idle();
  await expect.poll(placed).toEqual([20, 20, stored]);

  // A hole that fails: the plate says so as well, the mass is marked, and a link leads there.
  const feature = { ...hole, radius: '-5 mm' };
  await a.apply({ kind: 'updateFeature', partId: PLATE, featureId: hole?.id, feature });
  await a.idle();
  await expect(attention).toHaveCount(2);
  await expect(attention.first()).toContainText('Hole in Plate failed');
  await expect(page.getByTestId('mass-missing')).toContainText('Incomplete: Plate has errors.');
  await attention
    .nth(1)
    .getByRole('button', { name: /^Fasten 1/ })
    .first()
    .click();
  const inspector = page.getByTestId('mate-inspector');
  await expect(inspector.getByRole('alert')).toHaveText(
    '‘Plate 1’ no longer has the edge it uses: Hole in Plate failed',
  );
  await inspector.getByRole('button', { name: 'Open Hole' }).click();
  await a.idle();
  expect(await a.assembly()).toBeNull();
  await expect(page.getByTestId('feature-inspector')).toBeVisible();
  expect((await a.ui()).featureId).toBe(hole?.id);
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

test('an exploded view: dragged apart, opened and closed, and nothing has moved', async ({
  page,
}) => {
  await start(page);
  await insertBoth(page);
  const a = app(page);
  await fasten(page);
  await page.keyboard.press('Enter');
  const home = await at(page, 'Pin 1');
  const mates = (await a.assembly())?.mates;
  const shown = async () => {
    const { instances, open } = await assembly(page);
    return open.shown[instances.find((i) => i.name === 'Pin 1')?.id ?? ''] ?? [];
  };

  await tool(page, 'explode');
  await expect(page.getByText('Drag a component out of its place').first()).toBeVisible();
  await cameraStill(page);
  const from = await onPin(page);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 4, from.y - 90, { steps: 8 });
  await expect(page.getByText(/^Pin 1: \d+(\.\d)? mm along Z$/)).toBeVisible();
  await page.mouse.up();
  const [x, y, z = 0] = await shown();
  expect([x, y].map((v) => Math.round((v ?? 0) * 1e4) / 1e4)).toEqual([20, 20]);
  expect(z).toBeGreaterThan((home?.[2] ?? 0) + 10);
  // It went as far as the pointer did, and only in this view.
  const there = await toPage(page, [20, 15, z + 25]);
  expect(Math.abs(there.y - from.y + 90)).toBeLessThan(4);
  expect(await at(page, 'Pin 1')).toEqual(home);
  expect((await a.assembly())?.mates).toEqual(mates);

  // A value of its own, in any unit; the slider goes between together and apart.
  const explode = page.getByTestId('explode-panel');
  const distance = explode.getByLabel('Distance of Pin 1', { exact: true });
  await distance.fill('4 cm');
  await distance.press('Enter');
  await expect.poll(async () => (await shown())[2]).toBeCloseTo((home?.[2] ?? 0) + 40, 6);
  // Home brings everything on the screen where it is now, not where it is when it is together.
  await distance.fill('400 mm');
  await distance.press('Enter');
  await expect.poll(async () => (await shown())[2]).toBeCloseTo((home?.[2] ?? 0) + 400, 6);
  const top = async () => {
    const p = await toPage(page, [20, 20, (home?.[2] ?? 0) + 430]);
    const box = await page.locator('canvas').first().boundingBox();
    return box !== null && p.x > box.x && p.x < box.x + box.width && p.y > box.y;
  };
  expect(await top()).toBe(false);
  await distance.blur();
  await page.keyboard.press('Home');
  await cameraStill(page);
  expect(await top()).toBe(true);
  await distance.fill('4 cm');
  await distance.press('Enter');
  const slider = explode.getByRole('slider', { name: 'Apart' });
  await slider.fill('0.5');
  await expect.poll(async () => (await shown())[2]).toBeCloseTo((home?.[2] ?? 0) + 20, 6);
  await explode.getByTestId('explode-done').click();
  await expect(explode).toBeHidden();
  expect((await shown())[2]).toBeCloseTo(home?.[2] ?? 0, 6);

  // It is there again from the overview, also after a reload.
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
  await page.getByRole('button', { name: 'Exploded 1' }).click();
  await expect.poll(async () => (await shown())[2]).toBeCloseTo((home?.[2] ?? 0) + 40, 6);
});

test('the parts list: counted, weighed, found in the view, and saved as CSV', async ({ page }) => {
  const doc = assemblyPartsDoc();
  const steel = { name: 'Steel', density: '7.85 g/cm^3' };
  await start(page, {
    ...doc,
    parts: doc.parts.map((p) =>
      p.id === PIN ? { ...p, material: steel, properties: { partNumber: 'P-5' } } : p,
    ),
  });
  await insertBoth(page);
  await tool(page, 'insert');
  await page.getByTestId('insert-panel').getByRole('button', { name: 'Pin' }).click();
  await app(page).idle();
  await page.getByTestId('insert-done').click();

  await tool(page, 'partsList');
  const list = page.getByTestId('parts-list');
  const [plate, pin] = [list.locator('[data-item="1"]'), list.locator('[data-item="2"]')];
  await expect(plate).toContainText('Plate');
  await expect(pin).toContainText('P-5 · Steel');
  await expect(pin).toContainText(/×\s*2/);
  await expect(pin).toContainText('36.992 g in all'); // 2 × π·5²·30 mm³ of steel
  await expect(list.getByTestId('mass-missing')).toContainText('Plate');

  // A component in the view finds its row.
  await cameraStill(page);
  const on = await onPin(page);
  await page.mouse.click(on.x, on.y);
  await expect(pin).toHaveAttribute('aria-pressed', 'true');

  const saved = page.waitForEvent('download');
  await list.getByRole('button', { name: 'Save as CSV' }).click();
  const file = await saved;
  // WebKit suggests underscores where the app wrote spaces.
  expect(file.suggestedFilename()).toMatch(/^Assembly[ _]1[ _]parts[ _]list\.csv$/);
  const stream = await file.createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  const lines = Buffer.concat(chunks).toString('utf8').split('\r\n');
  expect(lines[1]).toMatch(/^1,1,/);
  expect(lines[2]).toMatch(/^2,2,P-5,Pin,.*Steel/);

  await page.keyboard.press('Escape');
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
});
