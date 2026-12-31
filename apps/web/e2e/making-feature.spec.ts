import { expect, type Page, test } from '@playwright/test';
import type { WrenDoc } from '@wren-cad/contracts';
import { docWith, extrude, fid, pocketDoc, region, Sk } from './fixtures';
import { app, boot, cameraStill, pressMod, tool, toPage } from './helpers';

/**
 * A feature being made (ADR-121; engineer's review 2026-12-28, findings 12, 15, 16, 32, 41, 42):
 * nothing is red before it can be, what is picked is tried at once, Done makes it one undo step and
 * Esc or Cancel drops it.
 */

test.use({ viewport: { width: 1280, height: 720 } });

const tree = (page: Page) => page.getByTestId('feature-tree');
const inspector = (page: Page) => page.getByTestId('feature-inspector');
const names = async (page: Page) =>
  (await app(page).doc()).parts[0]?.features.map((f) => f.name) ?? [];

async function start(page: Page, doc: WrenDoc = pocketDoc()) {
  await boot(page);
  await page.getByRole('button', { name: 'Close welcome' }).click();
  await app(page).load(doc);
  await app(page).idle();
  await page.keyboard.press('0');
  await cameraStill(page);
}

async function click(page: Page, p: [number, number, number]) {
  await page.evaluate(() =>
    (
      window as unknown as { __wrenViewport: { whenPickReady(): Promise<void> } }
    ).__wrenViewport.whenPickReady(),
  );
  const s = await toPage(page, p);
  await page.mouse.click(s.x, s.y);
  await app(page).idle();
}

const solid = async (page: Page) => (await app(page).changePreview()).solid;

test('a fillet is tried with every pick and value, and is one undo step once done', async ({
  page,
}) => {
  test.slow();
  await start(page);
  const before = await names(page);
  await click(page, [40, 0, 10]);
  await tool(page, 'fillet');
  await app(page).idle();
  await expect(inspector(page).getByRole('alert')).toHaveCount(0);
  // The plate's top front edge is picked: its rounding is shown on the model as it was.
  await expect.poll(async () => (await solid(page))?.shows).toBe('faces');
  const one = (await solid(page))?.volume ?? 0;
  // Another edge while picking goes on: the preview grows with it.
  await click(page, [80, 25, 10]);
  await expect.poll(async () => (await solid(page))?.volume ?? 0).toBeGreaterThan(one * 1.3);
  await page.screenshot({ path: 'test-results/making-fillet.png' });
  // A radius that does not fit says so at once, before Done.
  const radius = inspector(page).getByRole('textbox', { name: /Radius/ });
  await radius.fill('60');
  await radius.press('Enter');
  await app(page).idle();
  await expect(inspector(page).getByRole('alert')).toContainText('too large');
  await radius.fill('2');
  await radius.press('Enter');
  await app(page).idle();
  await expect(inspector(page).getByRole('alert')).toHaveCount(0);

  await inspector(page).getByRole('button', { name: 'Done' }).click();
  await app(page).idle();
  expect((await app(page).regen())?.features.every((f) => f.state === 'ok')).toBe(true);
  expect(await names(page)).toEqual([...before, 'Fillet 1']);
  await pressMod(page, 'z');
  await app(page).idle();
  expect(await names(page)).toEqual(before);
  await expect(tree(page)).not.toContainText(/needs|Pick/);
  await pressMod(page, 'Shift+z');
  await app(page).idle();
  expect(await names(page)).toEqual([...before, 'Fillet 1']);
  expect((await app(page).regen())?.features.every((f) => f.state === 'ok')).toBe(true);
});

test('undo while it is being made takes back one pick', async ({ page }) => {
  test.slow();
  await start(page);
  await click(page, [40, 0, 10]);
  await tool(page, 'fillet');
  await click(page, [80, 25, 10]);
  const edges = async () => {
    const f = (await app(page).doc()).parts[0]?.features.at(-1);
    return f?.type === 'fillet' ? f.edges.length : -1;
  };
  expect(await edges()).toBe(2);
  await pressMod(page, 'z');
  await app(page).idle();
  expect(await edges()).toBe(1);
  await expect(inspector(page).getByRole('heading', { name: 'Fillet 1' })).toBeVisible();
});

test('nothing is red before it can be; Done without an axis says what to pick', async ({
  page,
}) => {
  test.slow();
  await start(page);
  await tree(page)
    .getByRole('treeitem', { name: /^Pocket fillet/ })
    .click();
  await tool(page, 'circularPattern');
  await app(page).idle();
  await expect(inspector(page).getByRole('heading', { name: 'Circular pattern 1' })).toBeVisible();
  await expect(inspector(page).getByRole('alert')).toHaveCount(0);
  const row = tree(page).getByRole('treeitem', { name: /^Circular pattern 1/ });
  await expect(row).not.toContainText(/Pick|needs|error/i);
  await expect(page.getByTestId('prompt-chip')).toContainText('Select the pattern axis');
  await page.screenshot({ path: 'test-results/making-pattern.png' });
  await inspector(page).getByRole('button', { name: 'Done' }).click();
  await app(page).idle();
  await expect(row).toContainText('Pick the axis to repeat around.');
  await expect(tree(page)).not.toContainText('gone');
});

test('Esc or Cancel drops a new feature; the message brings it back', async ({ page }) => {
  test.slow();
  await start(page);
  const before = await names(page);
  await click(page, [40, 0, 10]);
  await tool(page, 'fillet');
  await app(page).idle();
  await page.keyboard.press('Escape');
  await app(page).idle();
  expect(await names(page)).toEqual(before);
  expect(await solid(page)).toBeNull();
  const toast = page.getByTestId('toast');
  await expect(toast).toContainText('Fillet 1 was not made.');
  await toast.getByTestId('toast-action').click();
  await app(page).idle();
  expect(await names(page)).toEqual([...before, 'Fillet 1']);

  await tool(page, 'hole');
  await app(page).idle();
  await inspector(page).getByTestId('feature-cancel').click();
  await app(page).idle();
  expect(await names(page)).toEqual([...before, 'Fillet 1']);
  // An older feature that is opened again has nothing to cancel: Esc only closes it.
  await tree(page)
    .getByRole('treeitem', { name: /^Fillet 1/ })
    .click();
  await expect(inspector(page).getByTestId('feature-cancel')).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(await names(page)).toEqual([...before, 'Fillet 1']);
});

/** A 60 × 40 × 10 plate, a Ø5 pin 20 high on it, and a point sketched on the plate's back. */
function pinDoc(): WrenDoc {
  const [P1, E1, P2, E2, P3] = ['P1', 'E1', 'P2', 'E2', 'P3'].map(fid) as [
    string,
    string,
    string,
    string,
    string,
  ];
  const plate = new Sk();
  const r = plate.rect('p', 'L', 0, 0, 60, 40, '60', '40');
  plate.geo({ kind: 'fix', entity: r.a });
  const pin = new Sk();
  pin.circle('c', 15, 20, 2.5);
  const back = new Sk();
  back.point('h', 45, 20);
  return docWith('Pin plate', {}, [
    plate.feature(P1, 'Plate sketch'),
    extrude(E1, 'Plate', [region(P1, 'L1,L2,L3,L4')], '10'),
    pin.feature(P2, 'Pin sketch', { name: `F${E1}:end`, kind: 'face' }),
    extrude(E2, 'Pin', [region(P2, 'c')], '20', 'add'),
    back.feature(P3, 'Back points'),
  ]);
}

test('a thread takes its size from the pin, and says when a size does not fit', async ({
  page,
}) => {
  test.slow();
  await start(page, pinDoc());
  await tool(page, 'thread');
  await app(page).idle();
  // The pin's side that faces the home view.
  await click(page, [15 + 2.5 * Math.SQRT1_2, 20 - 2.5 * Math.SQRT1_2, 20]);
  const last = async () => (await app(page).doc()).parts[0]?.features.at(-1);
  await expect.poll(async () => await last()).toMatchObject({ type: 'thread', size: 'M5' });
  await expect(inspector(page).getByTestId('feature-warnings')).toHaveCount(0);
  await inspector(page).getByRole('combobox', { name: 'Size' }).selectOption('M6');
  await app(page).idle();
  await expect(inspector(page).getByTestId('feature-warnings')).toContainText('M5 fits.');
  await page.screenshot({ path: 'test-results/making-thread.png' });
  await inspector(page).getByRole('button', { name: 'Done' }).click();
  await expect(tree(page)).toContainText('The shaft is 5 mm across; M6 needs 6 mm');
});

test('a hole goes where a point on the back of the plate says', async ({ page }) => {
  test.slow();
  await start(page, pinDoc());
  await tool(page, 'hole');
  await app(page).idle();
  await click(page, [45, 30, 10]); // the top face
  // The point is hidden behind the plate: pick it from below.
  await page.keyboard.press('6');
  await cameraStill(page);
  await click(page, [45, 20, 0]);
  await app(page).idle();
  const hole = (await app(page).doc()).parts[0]?.features.at(-1);
  expect(hole?.type === 'hole' && hole.points).toHaveLength(1);
  await expect.poll(async () => (await solid(page))?.shows).toBe('faces');
  await inspector(page).getByRole('button', { name: 'Done' }).click();
  await app(page).idle();
  expect((await app(page).regen())?.features.at(-1)).toMatchObject({ state: 'ok' });
});

test('holes are placed by clicking on the face; their sketch holds the positions', async ({
  page,
}) => {
  test.slow();
  await start(page, pinDoc());
  const before = await names(page);
  const features = async () => (await app(page).doc()).parts[0]?.features ?? [];
  await tool(page, 'hole');
  await app(page).idle();
  await click(page, [45, 30, 10]); // the face that is drilled
  await expect(page.getByTestId('prompt-chip')).toContainText('Click where the holes go');
  await click(page, [40.2, 9.8, 10]);
  await click(page, [50, 30, 10]);
  await expect.poll(async () => (await solid(page))?.shows).toBe('faces');
  await page.screenshot({ path: 'test-results/making-hole-clicks.png' });
  const [sketch, hole] = (await features()).slice(-2);
  expect(sketch).toMatchObject({ type: 'sketch', name: 'Hole 1 positions' });
  const at = sketch?.type === 'sketch' ? sketch.entities : [];
  expect(at.map((e) => (e.kind === 'point' ? [e.x, e.y] : null))).toHaveLength(2);
  expect(hole?.type === 'hole' && hole.points).toHaveLength(2);
  await expect(inspector(page).getByText('Point 2 of Hole 1 positions')).toBeVisible();
  // Another face is not the one that is drilled: nothing is placed, and the reason is said.
  await click(page, [30, 0, 5]);
  await expect(page.getByTestId('toast')).toContainText('not the face that is drilled');
  // Undo takes back one click.
  await pressMod(page, 'z');
  await app(page).idle();
  expect((await features()).at(-1)).toMatchObject({ points: [{ kind: 'vertex' }] });
  await inspector(page).getByRole('button', { name: 'Done' }).click();
  await app(page).idle();
  expect((await app(page).regen())?.features.every((f) => f.state === 'ok')).toBe(true);
  // Done made it one step, the sketch included.
  await pressMod(page, 'z');
  await app(page).idle();
  expect(await names(page)).toEqual(before);
});

test('an axis is not asked about when everything under the pointer gives the same one', async ({
  page,
}) => {
  test.slow();
  await start(page, pinDoc());
  // Where the pin meets the plate lie its edge and the circle it was drawn as.
  const foot: [number, number, number] = [15 + 2.5 * Math.SQRT1_2, 20 - 2.5 * Math.SQRT1_2, 10];
  const last = async () => (await app(page).doc()).parts[0]?.features.at(-1);
  await tree(page)
    .getByRole('treeitem', { name: /^Pin(,|$| )/ })
    .first()
    .click();
  await tool(page, 'circularPattern');
  await app(page).idle();
  await expect(page.getByTestId('prompt-chip')).toContainText('axis');
  await click(page, foot);
  await expect(page.getByRole('listbox', { name: 'Candidates under the pointer' })).toHaveCount(0);
  expect(await last()).toMatchObject({ type: 'circularPattern', axis: { kind: 'edge' } });
});
