import { expect, type Page, test } from '@playwright/test';
import type { Drawing, SectionView } from '@wren-cad/contracts';
import { app, boot } from './helpers';
import {
  built,
  type DrawingState,
  drag,
  drawing,
  newDrawing,
  panelTab,
  sheetToPage,
  viewOf,
} from './support/drawing-ui';
import { pillowBlockDoc } from './support/pillow-block';

/**
 * The engineer's review of 2026-12-28 on the part it was made on: a pillow block, drawn by mouse in
 * the real app. The numbers are those of the findings in docs/ux-research/reports.
 */

test.use({ viewport: { width: 1440, height: 900 } });
test.slow();

type Point = [number, number];

const sheet = async (page: Page) => (await app(page).doc()).drawings[0] as Drawing;
const part = async (page: Page) => (await app(page).doc()).parts[0];
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const pan = (page: Page) => sheetToPage(page, [0, 0]);

/** The block's drawing with its front view, exact. */
async function blockDrawing(page: Page) {
  await boot(page);
  await app(page).load(pillowBlockDoc());
  await app(page).idle();
  const close = page.getByRole('button', { name: 'Close welcome' });
  if (await close.isVisible()) await close.click();
  await newDrawing(page);
  await drawing(page).exact();
  const s = await built(page);
  const front = viewOf(s, 'base');
  if (!front?.outline) throw new Error('no front view');
  return { id: front.id, o: front.outline };
}

const tool = (page: Page, name: string) => page.locator(`[data-tool="${name}"]`).click();
const dragSheet = async (page: Page, a: Point, b: Point) =>
  drag(page, await sheetToPage(page, a), await sheetToPage(page, b));

const section = async (page: Page) =>
  (await sheet(page)).views.find((v) => v.kind === 'section') as SectionView | undefined;

/** The middle of the bore on the sheet: the 120 × 77 block's bore is 45 above its bottom. */
const boreOf = (o: { min: Point; max: Point }): Point => [
  (o.min[0] + o.max[0]) / 2,
  o.min[1] + (45 * (o.max[1] - o.min[1])) / 77,
];

const outlineOf = (s: DrawingState, id: string) =>
  s.views.find((v) => v.id === id)?.outline as { min: Point; max: Point };

test.describe('a section drawn by mouse', () => {
  test('is vertical through the bore, may start above the part, and follows it (3, 21, 22, 63)', async ({
    page,
  }) => {
    const { id, o } = await blockDrawing(page);
    const [x] = boreOf(o);
    const still = await pan(page);
    await tool(page, 'section');
    // By hand: from above the part, 1.4 mm off and leaning.
    const a = await sheetToPage(page, [x + 1.4, o.max[1] + 9]);
    const b = await sheetToPage(page, [x - 1.2, o.min[1] - 8]);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await expect(page.getByTestId('prompt-chip')).toContainText(
      'Vertical, through the centre of Ø40',
    );
    await expect(page.getByTestId('cut-snap')).toHaveCount(1);
    await shot(page, 'section-drag');
    await page.mouse.up();
    await expect.poll(async () => (await section(page))?.cut.length).toBe(2);
    expect(await pan(page)).toEqual(still);

    const v = (await section(page)) as SectionView;
    for (const p of v.cut) {
      expect(p).toMatchObject({ kind: 'ref', point: 'center' });
      expect(p.kind === 'ref' && p.offset?.[0]).toBe(0);
    }
    expect(v.layout.kind).toBe('aligned');
    await drawing(page).exact();
    let s = await built(page);
    const sec = viewOf(s, 'section');
    expect(sec?.problems).toEqual([]);
    expect(sec?.position?.[1]).toBeCloseTo((o.min[1] + o.max[1]) / 2, 6);
    // The words say what the arrows show; the first angle view is on the side they point to.
    const right = (sec?.position?.[0] ?? 0) > x;
    await expect(page.getByTestId('section-looking')).toHaveText(
      `Looking to the ${right ? 'right' : 'left'}, as the arrows show.`,
    );
    await shot(page, 'section');

    // The bore goes up by 5: the cut stays through it, and the section stays in line.
    await app(page).apply({
      kind: 'updateParam',
      paramId: (await app(page).doc()).params[0]?.id,
      expr: '50 mm',
    });
    await app(page).idle();
    s = await built(page);
    expect(viewOf(s, 'section')?.problems).toEqual([]);
    const front = outlineOf(s, id);
    expect(viewOf(s, 'section')?.position?.[1]).toBeCloseTo((front.min[1] + front.max[1]) / 2, 6);
  });

  test('keeps its angle with Alt, and says so when there is nothing to cut', async ({ page }) => {
    const { o } = await blockDrawing(page);
    const [x] = boreOf(o);
    await tool(page, 'section');
    const still = await pan(page);
    await dragSheet(page, [380, 60], [380, 120]);
    await expect(page.getByTestId('prompt-chip')).toContainText('Drag a line across a view');
    expect(await pan(page)).toEqual(still);
    expect(await section(page)).toBeUndefined();

    await page.keyboard.down('Alt');
    await dragSheet(page, [x + 1.4, o.max[1] + 9], [x - 1.2, o.min[1] - 8]);
    await page.keyboard.up('Alt');
    await expect.poll(async () => (await section(page))?.cut.length).toBe(2);
    const cut = (await section(page))?.cut ?? [];
    expect(cut.map((p) => p.kind)).toEqual(['free', 'free']);
    const [p, q] = cut.map((c) => (c.kind === 'free' ? c.at[0] : 0));
    expect(Math.abs((p ?? 0) - (q ?? 0))).toBeGreaterThan(2);
  });

  test('moves with its parent until the alignment is broken (22)', async ({ page }) => {
    const { o } = await blockDrawing(page);
    const [x] = boreOf(o);
    await tool(page, 'section');
    await dragSheet(page, [x, o.max[1] + 9], [x, o.min[1] - 8]);
    await expect.poll(async () => (await section(page))?.layout.kind).toBe('aligned');
    await built(page);
    const yOf = async () => viewOf(await built(page), 'section')?.position?.[1] ?? 0;
    const y0 = await yOf();
    const grab: Point = [o.min[0] + 10, o.min[1]];
    await dragSheet(page, grab, [grab[0], grab[1] - 20]);
    await expect.poll(yOf).toBeCloseTo(y0 - 20, 0);

    const s = await built(page);
    await panelTab(page, 'Views').click();
    await page.locator(`[data-view-row="${viewOf(s, 'section')?.id}"]`).click();
    await page.getByRole('button', { name: 'Break alignment' }).click();
    await expect.poll(async () => (await section(page))?.layout.kind).toBe('free');
    expect(await yOf()).toBeCloseTo(y0 - 20, 0);
    await page.getByRole('button', { name: 'Align with Front view' }).click();
    await expect.poll(async () => (await section(page))?.layout.kind).toBe('aligned');
    expect((await part(page))?.name).toBe('Pillow block');
  });
});

/** The new dimension is on the pointer: moves it to a sheet point and clicks it into place. */
async function place(page: Page, at: Point) {
  const chip = page.getByTestId('prompt-chip');
  await expect(chip).toContainText('Click where the dimension goes');
  const p = await sheetToPage(page, at);
  await page.mouse.move(p.x - 6, p.y - 6);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.mouse.click(p.x, p.y);
  await expect(chip).not.toContainText('Click where the dimension goes');
}

const clickSheet = async (page: Page, at: Point) => {
  const p = await sheetToPage(page, at);
  await page.mouse.click(p.x, p.y);
};

test('a new dimension follows the pointer; rounded corners offer both sizes (56)', async ({
  page,
}) => {
  const { o } = await blockDrawing(page);
  await panelTab(page, 'Views').click();
  await page.getByTestId('add-standard-views').click();
  await expect.poll(async () => (await sheet(page)).views.length).toBe(3);
  await drawing(page).exact();
  const s = await built(page);
  const top = viewOf(s, 'projected', 'top')?.outline as { min: Point; max: Point };
  const placements = async () => (await sheet(page)).placements;
  const chip = page.getByTestId('prompt-chip');

  // A click on nothing says so.
  await tool(page, 'dimension');
  await clickSheet(page, [o.max[0] + 6, o.max[1] - 4]);
  await expect(page.getByText('There is nothing to dimension there.')).toBeVisible();

  // The base's rear side runs between two R6 corners, in three pieces: the housing stands on it.
  const edge: Point = [top.min[0] + 17, top.max[1]];
  await clickSheet(page, edge);
  await expect(chip.getByRole('button', { name: 'Edge only 22' })).toBeVisible();
  await shot(page, 'overall-chip');
  await chip.getByRole('button', { name: 'Overall 120' }).click();
  await expect.poll(async () => (await placements()).length).toBe(1);
  // Escape while it is on the pointer: it was never made, and there is nothing to redo.
  await expect(chip).toContainText('Click where');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await placements()).length).toBe(0);
  expect((await part(page))?.annotations ?? []).toEqual([]);

  await clickSheet(page, edge);
  await chip.getByRole('button', { name: 'Overall 120' }).click();
  await expect.poll(async () => (await placements()).length).toBe(1);
  await built(page);
  await place(page, [(top.min[0] + top.max[0]) / 2, top.min[1] - 26]);
  const placed = (await placements())[0];
  expect(placed?.layout).toMatchObject({ kind: 'lane', side: 'bottom' });
  expect(placed?.layout.kind === 'lane' && placed.layout.lane).toBeGreaterThan(0);
  await shot(page, 'overall-placed');
  const texts = (await drawing(page).extents()).map((x) => x.text);
  expect(texts).toEqual(['120']);
  // One undo step for making and placing it.
  await page.getByTestId('drawing-undo').click();
  await expect.poll(async () => (await placements()).length).toBe(0);

  // The centre mark stands for its circle.
  await clickSheet(page, boreOf(o));
  await clickSheet(page, boreOf(o));
  await expect.poll(async () => (await part(page))?.annotations?.[0]?.kind).toBe('diameter');
});

test('surface symbols and tolerance frames keep their meaning (24)', async ({ page }) => {
  const { o } = await blockDrawing(page);
  const boxes = async () => (await drawing(page).placements()).map((p) => p.box);
  // The base's underside: the symbol hangs below it on a leader, clear of the part.
  await tool(page, 'finish');
  await clickSheet(page, [o.min[0] + 40, o.min[1]]);
  await expect.poll(async () => (await sheet(page)).placements.length).toBe(1);
  await built(page);
  const [under] = await boxes();
  expect(under?.max[1]).toBeLessThan(o.min[1]);
  // Its left end: turned to read from the right, outside the part.
  await clickSheet(page, [o.min[0], o.min[1] + 7]);
  await expect.poll(async () => (await sheet(page)).placements.length).toBe(2);
  await built(page);
  const left = (await boxes())[1];
  expect(left?.max[0]).toBeLessThanOrEqual(o.min[0] + 0.01);
  await shot(page, 'finish');
});

test('the Centre line tool: a bolt circle, a line between two edges, Delete (57)', async ({
  page,
}) => {
  const { o } = await blockDrawing(page);
  const marks = async () => (await sheet(page)).centerMarks;
  const chip = page.getByTestId('prompt-chip');
  const [hx, hy] = boreOf(o).map((v) => v + 26 * Math.SQRT1_2) as Point;
  await tool(page, 'centerLine');
  await clickSheet(page, [hx + 2.1, hy]);
  await chip.getByRole('button', { name: 'Bolt circle through 4 holes' }).click();
  await expect.poll(async () => (await marks()).map((m) => m.kind)).toEqual(['boltCircle']);
  expect((await marks())[0]?.refs).toHaveLength(4);
  await built(page);
  // Between the two sides of the housing.
  await clickSheet(page, [o.min[0] + 28, o.min[1] + 25]);
  await clickSheet(page, [o.max[0] - 28, o.min[1] + 25]);
  await expect.poll(async () => (await marks()).length).toBe(2);
  await built(page);
  await shot(page, 'marks');
  await expect(page.getByTestId('mark-panel')).toContainText('midway');
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await marks()).map((m) => m.kind)).toEqual(['boltCircle']);
  // Selected again by a click on it.
  await tool(page, 'select');
  const [bx, by] = boreOf(o);
  await clickSheet(page, [bx + 26, by]);
  await expect(page.getByTestId('mark-panel')).toContainText('Bolt circle');
});

test('tapped holes: thread, centre lines and the callout first (4, 57)', async ({ page }) => {
  const { id, o } = await blockDrawing(page);
  await shot(page, 'threads-front');
  const drills = (await drawing(page).projection(id))?.curves.filter(
    (c) => c.role === 'visible' && Math.abs((c.radius ?? 0) - 2.1) < 1e-6,
  );
  expect(drills).toHaveLength(4);

  // The first pick offers what the hole is, and its plain diameter by name.
  // On the Ø52 bolt circle, at 45°, 1:1.
  const [hx, hy] = boreOf(o).map((v) => v + 26 * Math.SQRT1_2) as Point;
  await tool(page, 'dimension');
  const at = await sheetToPage(page, [hx + 2.1, hy]);
  await page.mouse.click(at.x, at.y);
  const chip = page.getByTestId('prompt-chip');
  await expect(chip.getByRole('button', { name: '4× M5 ↧14' })).toBeVisible();
  await expect(chip.getByRole('button', { name: 'Ø4.2 tap drill' })).toBeVisible();
  await shot(page, 'hole-pick');
  await page.mouse.click(at.x, at.y);
  const annotations = async () => (await part(page))?.annotations ?? [];
  await expect.poll(async () => (await annotations()).map((a) => a.kind)).toEqual(['holeCallout']);
  let s = await built(page);
  expect(s.texts.some((t) => t.includes('4× M5'))).toBe(true);
  await place(page, [o.max[0] + 20, o.max[1]]);

  // Taken off the sheet it is placed again, not made twice (23).
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await sheet(page)).placements.length).toBe(0);
  await page.mouse.click(at.x, at.y);
  await chip.getByRole('button', { name: '4× M5 ↧14' }).click();
  await expect.poll(async () => (await sheet(page)).placements.length).toBe(1);
  expect(await annotations()).toHaveLength(1);
  await place(page, [o.max[0] + 20, o.max[1]]);

  // The section through two of the holes shows them along their axes.
  await tool(page, 'section');
  await dragSheet(page, [hx, o.max[1] + 9], [hx, o.min[1] - 8]);
  await expect.poll(async () => (await section(page))?.cut.length).toBe(2);
  await drawing(page).exact();
  s = await built(page);
  expect(viewOf(s, 'section')?.problems).toEqual([]);
  await shot(page, 'threads-section');
});

test('import: values, where it goes and why not, the chamfer in profile, the axis height (5, 11, 23, 58)', async ({
  page,
}) => {
  const { o } = await blockDrawing(page);
  const importTab = async () => {
    await panelTab(page, 'Import').click();
    await page.getByTestId('import-open').click();
    await expect(page.getByTestId('import-panel')).toBeVisible();
  };
  await importTab();
  const row = (name: string) => page.getByRole('listitem').filter({ hasText: name });
  // From the front alone the bore's chamfer cannot be seen in profile.
  await expect(row('1 × 45°')).toContainText('Hidden or not in profile in every view');
  await expect(row('4× M5 ↧14')).toBeVisible();
  await expect(row('Ø40').first()).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();

  const [x] = boreOf(o);
  await tool(page, 'section');
  await dragSheet(page, [x, o.max[1] + 9], [x, o.min[1] - 8]);
  await expect.poll(async () => (await section(page))?.cut.length).toBe(2);
  await drawing(page).exact();
  await built(page);
  await importTab();
  await expect(row('1 × 45°')).toContainText('Section A–A');
  await shot(page, 'import-list');
  await page.getByRole('button', { name: 'Check all', exact: true }).click();
  await page.getByTestId('import-place').click();
  await drawing(page).exact();
  const s = await built(page);
  const d = await sheet(page);
  const all = (await part(page))?.annotations ?? [];
  const chamfer = all.find((a) => a.kind === 'chamfer');
  const on = d.placements.find((p) => p.annotationId === chamfer?.id)?.viewId;
  expect(d.views.find((v) => v.id === on)?.kind).toBe('section');
  // The axis height is a distance to a line: it needs nobody to choose its direction.
  expect(s.attention.filter((a) => a.severity === 'attention')).toEqual([]);
  expect(s.texts).toContain('45');
  await shot(page, 'imported');
});

test('a free note on the sheet: typed, moved, deleted (7)', async ({ page }) => {
  const { o } = await blockDrawing(page);
  const notes = async () => (await sheet(page)).notes;
  await tool(page, 'note');
  const at: Point = [o.max[0] + 30, o.max[1]];
  await clickSheet(page, at);
  await expect.poll(async () => (await notes()).length).toBe(1);
  const text = page.getByRole('textbox', { name: 'Note text' });
  await text.fill('Break sharp edges 0.3');
  await text.press('Enter');
  await expect.poll(async () => (await notes())[0]?.text).toBe('Break sharp edges 0.3');
  await built(page);
  await dragSheet(page, [at[0] + 4, at[1] - 2], [at[0] + 24, at[1] - 22]);
  await expect.poll(async () => (await notes())[0]?.position[0]).toBeCloseTo(at[0] + 20, 0);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await notes()).length).toBe(0);
});

test('a dimension that is lost keeps its name, its last value and says why (10)', async ({
  page,
}) => {
  await blockDrawing(page);
  await panelTab(page, 'Views').click();
  await page.getByTestId('add-standard-views').click();
  await expect.poll(async () => (await sheet(page)).views.length).toBe(3);
  await drawing(page).exact();
  const top = viewOf(await built(page), 'projected', 'top')?.outline as { min: Point; max: Point };
  // A corner of the base, R6.
  const inset = 6 * (1 - Math.SQRT1_2);
  const corner: Point = [top.min[0] + inset, top.min[1] + inset];
  await tool(page, 'dimension');
  await clickSheet(page, corner);
  await clickSheet(page, corner);
  await expect.poll(async () => (await part(page))?.annotations?.[0]?.kind).toBe('radius');
  await place(page, [top.min[0] - 14, top.min[1] - 10]);
  await built(page);
  const p = (await part(page)) as NonNullable<Awaited<ReturnType<typeof part>>>;
  // Too big for the base: the fillet fails, and with it the corner that is dimensioned.
  const fillet = p.features.find((f) => f.type === 'fillet');
  await app(page).apply({
    kind: 'updateFeature',
    partId: p.id,
    featureId: fillet?.id,
    feature: { ...fillet, radius: '60' },
  });
  await app(page).idle();
  await panelTab(page, 'Attention').click();
  const panel = page.getByTestId('attention-panel');
  const row = panel.getByRole('listitem').first();
  await expect(row).toContainText('was R6', { timeout: 20_000 });
  await expect(row).toContainText('Fillet in Pillow block failed');
  await shot(page, 'attention');
  // Without any body the list does not claim that all is well.
  await app(page).apply({
    kind: 'setSuppressed',
    partId: p.id,
    featureId: p.features.find((f) => f.type === 'extrude')?.id,
    suppressed: true,
  });
  await expect(panel).toContainText('The part has no solid bodies to draw', { timeout: 20_000 });
});
