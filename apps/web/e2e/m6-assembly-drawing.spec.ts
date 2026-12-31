import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import type { WrenDoc } from '@wren-cad/contracts';
import { fid } from './fixtures';
import { app, boot, pressMod } from './helpers';
import { assemblyPartsDoc, INSTANCE, STAND } from './support/assembly-parts';
import {
  built,
  drag,
  drawing,
  type Edge,
  newDrawing,
  panelTab,
  sheetStill,
  sheetToPage,
} from './support/drawing-ui';

/**
 * M6 6.6 acceptance, desktop: a drawing of a plate with two pins, on the real drawing kernel. Views
 * put together and taken apart, a parts list, balloons with its numbers, a PDF, and the assembly
 * changed afterwards.
 */

test.use({ viewport: { width: 1440, height: 900 } });
test.slow();

const PIN2 = fid('IPIN2');
const APART = fid('APART');
/** A pin in the hole of the plate, another beside it, and an exploded view that lifts the first. */
function gateDoc(): WrenDoc {
  const [plate, pin] = STAND.instances;
  if (!plate || !pin) throw new Error('no fixture');
  const at = (origin: [number, number, number]) => ({
    origin,
    z: [0, 0, 1] as [number, number, number],
    x: [1, 0, 0] as [number, number, number],
  });
  const step = { id: fid('STEP'), instances: [pin.id], direction: [0, 0, 1], distance: '40 mm' };
  return {
    ...assemblyPartsDoc(),
    assemblies: [
      {
        ...STAND,
        properties: { partNumber: 'ST-100' },
        instances: [
          plate,
          { ...pin, placement: at([20, 20, 0]) },
          { ...pin, id: PIN2, name: 'Pin 2', placement: at([60, 20, 0]) },
        ],
        explodedViews: [{ id: APART, name: 'Apart', steps: [step] }],
      } as WrenDoc['assemblies'][number],
    ],
  };
}

async function start(page: Page, doc = gateDoc()) {
  await page.addInitScript(() => localStorage.setItem('wren.previewAssemblies', '1'));
  await boot(page);
  await app(page).load(doc);
  await app(page).idle();
  const close = page.getByRole('button', { name: 'Close welcome' });
  if (await close.isVisible()) await close.click();
  await page.getByTestId('part-switcher').click();
  await page
    .getByRole('button', { name: /^Stand/ })
    .first()
    .click();
  await expect(page.getByTestId('assembly-tree')).toBeVisible();
  await app(page).idle();
}

const doc = (page: Page) => app(page).doc();
const width = (o: { min: [number, number]; max: [number, number] } | null | undefined) =>
  o ? o.max[0] - o.min[0] : 0;
const height = (o: { min: [number, number]; max: [number, number] } | null | undefined) =>
  o ? o.max[1] - o.min[1] : 0;
const tool = (page: Page, name: RegExp | string) =>
  page.getByRole('toolbar', { name: 'Drawing tools' }).getByRole('button', { name });
const numbers = async (page: Page) => (await drawing(page).balloons()).map((b) => b.number).sort();

test('a drawing of an assembly: exploded view, parts list, balloons, PDF', async ({ page }) => {
  await start(page);
  await newDrawing(page);
  await drawing(page).exact();
  const s = await drawing(page).state();
  const front = s.views[0];
  if (!front?.scale) throw new Error('no view');
  // Plate and pins, from x = 0 to the outside of the second pin at 65, 30 high.
  expect(width(front.outline) / front.scale).toBeCloseTo(65, 1);
  expect(height(front.outline) / front.scale).toBeCloseTo(30, 1);
  expect(s.attention).toEqual([]);
  expect(s.texts).toContain('ST-100');
  // Dimensions are for assemblies too; the model's own ones are imported into drawings of parts.
  await expect(tool(page, /^Dimension/)).toHaveCount(1);
  await expect(tool(page, /^Import/)).toHaveCount(0);

  // An isometric view, taken apart: the pin above the plate, and the front view as it was.
  await panelTab(page, 'Views').click();
  await page.getByTestId('add-iso-view').click();
  await expect.poll(async () => (await drawing(page).state()).views.length).toBe(2);
  await built(page);
  const iso = async () => (await drawing(page).state()).views[1];
  const together = await iso();
  await page.getByRole('button', { name: /^Isometric view/ }).click();
  await page.getByTestId('view-exploded').selectOption({ label: 'Apart' });
  await built(page);
  const apart = await iso();
  if (!together?.scale || !apart?.scale) throw new Error('no isometric view');
  // 40 mm along z is 40·√(2/3) up the sheet of an isometric view.
  expect(
    height(apart.outline) / apart.scale - height(together.outline) / together.scale,
  ).toBeCloseTo(40 * Math.sqrt(2 / 3), 1);
  expect(width((await drawing(page).state()).views[0]?.outline) / front.scale).toBeCloseTo(65, 1);

  // The parts list, on the title block, and a balloon for each of its rows.
  await tool(page, /^Parts list/).click();
  await built(page);
  const texts = (await drawing(page).state()).texts;
  for (const t of ['ITEM', 'QTY', 'Plate', 'Pin']) expect(texts).toContain(t);
  await tool(page, /^Balloon all/).click();
  await built(page);
  expect(await numbers(page)).toEqual(['1', '2']);
  const all = await drawing(page).balloons();
  expect(all.every((b) => b.tip && b.issues === 0)).toBe(true);

  // One more by hand on the second pin: it has the number of the first.
  await tool(page, /^Balloon(?! all)/).click();
  const edges = await drawing(page).component(front.id, [PIN2]);
  const edge = edges.sort((p, q) => q[0] - p[0] || q[1] - p[1])[0];
  if (!edge) throw new Error('the pin is not drawn');
  await sheetStill(page);
  const from = await sheetToPage(page, edge);
  const to = await sheetToPage(page, [edge[0] + 12, edge[1] + 6]);
  await drag(page, from, to);
  await built(page);
  const placed = (await drawing(page).balloons()).find(
    (b) => b.viewId === front.id && b.path[0] === PIN2,
  );
  expect(placed?.number).toBe('2');
  expect(placed?.center[0]).toBeCloseTo(edge[0] + 12, 0);
  expect(placed?.center[1]).toBeCloseTo(edge[1] + 6, 0);
  await expect(page.getByTestId('balloon-inspector')).toContainText('Pin 2');
  const axe = await new AxeBuilder({ page }).include('[data-testid="drawing-route"]').analyze();
  expect(
    axe.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => v.id),
  ).toEqual([]);

  expect((await drawing(page).state()).attention).toEqual([]);
  await panelTab(page, 'Export').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-export="pdf"]').click(),
  ]);
  expect(readFileSync(await download.path()).toString('latin1')).toMatch(/^%PDF-/);
});

test('a parts list leaves the balloons free, and a note stands on the sheet (7, 55)', async ({
  page,
}) => {
  await start(page);
  await newDrawing(page);
  await drawing(page).exact();
  await built(page);
  await tool(page, /^Balloon all/).click();
  await built(page);
  const b = (await drawing(page).balloons())[0];
  if (!b) throw new Error('no balloon');
  // Where the parts list goes by itself: just above the title block, at the right of the frame.
  await tool(page, /^Parts list/).click();
  await built(page);
  const table = async () => (await doc(page)).drawings[0]?.tables[0];
  const first = await table();
  expect(first?.anchor).toBe('bottomRight');
  const corner = first?.position as [number, number];
  await page.getByTestId('drawing-undo').click();
  await expect.poll(table).toBeUndefined();
  await built(page);
  await tool(page, /^Select/).click();
  await sheetStill(page);
  await drag(
    page,
    await sheetToPage(page, b.center),
    await sheetToPage(page, [corner[0] - 20, corner[1] + 10]),
  );
  await built(page);
  await tool(page, /^Parts list/).click();
  await expect.poll(async () => (await table())?.anchor).toBe('topRight');

  await tool(page, /^Note/).click();
  const free = await sheetToPage(page, [corner[0] - 160, corner[1] + 40]);
  await page.mouse.click(free.x, free.y);
  const text = page.getByRole('textbox', { name: 'Note text' });
  await text.fill('Tighten to 20 Nm');
  await text.press('Enter');
  await built(page);
  expect((await drawing(page).state()).texts).toContain('Tighten to 20 Nm');
});

test('the drawing follows the assembly, and opens it again', async ({ page }) => {
  await start(page);
  await newDrawing(page);
  await tool(page, /^Parts list/).click();
  await tool(page, /^Balloon all/).click();
  await built(page);
  const wide = (await drawing(page).state()).views[0];
  await page.getByTestId('drawing-back').click();
  await expect(page.getByTestId('assembly-tree')).toBeVisible();

  // The second pin goes: one pin in the list, and the view is as wide as the plate.
  const tree = page.getByTestId('assembly-tree');
  await tree.getByRole('button', { name: /^Pin 2(?! actions)/ }).click();
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await doc(page)).assemblies[0]?.instances.length).toBe(2);
  // From the part too: the drawing opens on its assembly.
  await page.getByTestId('part-switcher').click();
  await page
    .getByTestId('part-list')
    .getByRole('button', { name: /^Plate/ })
    .first()
    .click();
  await expect(tree).toHaveCount(0);
  const section = page.getByTestId('drawings-section');
  await section.getByTestId('drawing-open').click();
  await expect(page.getByTestId('sheet-viewer')).toBeVisible();
  const now = await built(page);
  const view = now.views[0];
  expect(width(view?.outline) / (view?.scale ?? 1)).toBeCloseTo(40, 1);
  expect(width(view?.outline)).toBeLessThan(width(wide?.outline));
  // The balloon that pointed at it says so, rather than point at the other pin.
  expect(await numbers(page)).toEqual(['1', '?']);
  expect(now.attention.map((a) => a.severity)).toEqual(['attention']);
  await tool(page, /^Balloon all/).click();
  await built(page);
  expect(await numbers(page)).toEqual(['1', '2', '?']);
  await pressMod(page, 'z');
  await built(page);
  await page.getByTestId('drawing-back').click();
  await expect(tree).toBeVisible();
  await pressMod(page, 'z');
  await expect.poll(async () => (await doc(page)).assemblies[0]?.instances.length).toBe(3);
  await page.getByTestId('drawings-section').getByTestId('drawing-open').click();
  await expect(page.getByTestId('sheet-viewer')).toBeVisible();
  expect((await built(page)).attention).toEqual([]);
  expect(await numbers(page)).toEqual(['1', '2']);
});

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const upright = (e: Edge) => e.a && e.b && Math.abs(e.a[0] - e.b[0]) < 0.01;
const level = (e: Edge) => e.a && e.b && Math.abs(e.a[1] - e.b[1]) < 0.01;

/** The visible lines of one component in a view. */
async function linesOf(page: Page, viewId: string, component: string): Promise<Edge[]> {
  const all = await drawing(page).edges(viewId);
  return all.filter((e) => e.path?.[0] === component && e.role === 'visible' && e.kind === 'line');
}
const click = async (page: Page, at: [number, number]) => {
  const p = await sheetToPage(page, at);
  await page.mouse.click(p.x, p.y);
};
const value = async (page: Page) =>
  (await drawing(page).state()).resolutions.find((r) => r.value !== null)?.value;

test('dimensions between components follow the assembly; a datum, a frame, a finish and a note (7)', async ({
  page,
}) => {
  await start(page);
  await newDrawing(page);
  await drawing(page).exact();
  const front = (await drawing(page).state()).views[0];
  if (!front) throw new Error('no view');
  const plate = await linesOf(page, front.id, INSTANCE.plate);
  const right = plate.filter(upright).sort((p, q) => q.at[0] - p.at[0])[0];
  const base = plate.filter(level).sort((p, q) => p.at[1] - q.at[1])[0];
  const pin = (await linesOf(page, front.id, PIN2)).filter(upright)[0];
  if (!right || !base || !pin) throw new Error('the components are not drawn');

  await tool(page, /^Dimension/).click();
  await sheetStill(page);
  await click(page, right.at);
  await expect(page.getByTestId('prompt-chip')).toContainText('second edge');
  await click(page, pin.at);
  await expect.poll(async () => (await drawing(page).state()).placements).toBe(1);
  await built(page);
  await click(page, [(right.at[0] + pin.at[0]) / 2, base.at[1] - 16]);
  await built(page);
  // From the plate's side at 40 to the axis of the pin at 60.
  expect(await value(page)).toBeCloseTo(20, 6);
  const refs = (await doc(page)).assemblies[0]?.annotations?.[0]?.refs;
  expect(refs?.map((r) => r.path)).toEqual([[INSTANCE.plate], [PIN2]]);

  await tool(page, /^Datum/).click();
  await click(page, [base.at[0] - 8, base.at[1]]);
  await expect.poll(async () => (await drawing(page).state()).placements).toBe(2);
  await built(page);
  await tool(page, /^Tolerance frame/).click();
  await click(page, [right.at[0], right.at[1]]);
  await expect.poll(async () => (await drawing(page).state()).placements).toBe(3);
  await built(page);
  await tool(page, /^Surface finish/).click();
  await click(page, [base.at[0] + 6, base.at[1]]);
  await expect.poll(async () => (await drawing(page).state()).placements).toBe(4);
  await built(page);
  await tool(page, /^Note/).click();
  await click(page, [pin.at[0], pin.at[1] + 3]);
  await expect.poll(async () => (await drawing(page).state()).placements).toBe(5);
  await tool(page, /^Select/).click();
  const s = await built(page);
  expect(s.attention).toEqual([]);
  expect(s.texts).toEqual(expect.arrayContaining(['20', 'A', 'NOTE']));
  await expect(page.getByTestId('delete-annotation')).toHaveText(
    'Delete annotation from the assembly',
  );
  await drawing(page).exact();
  // The note's arrow is on an outline of the pin, not on its axis.
  const sides = (await linesOf(page, front.id, PIN2)).filter(upright).map((e) => e.at[0]);
  const note = (await drawing(page).placements()).at(-1)?.leader?.at[0] ?? Number.NaN;
  expect(Math.min(...sides.map((x) => Math.abs(x - note)))).toBeLessThan(0.01);
  // The frame of the plate's side is not across the pin beside it.
  const placed = await drawing(page).placements();
  const frame = placed[2]?.box;
  if (!frame) throw new Error('no tolerance frame');
  for (const e of (await linesOf(page, front.id, PIN2)).filter(upright)) {
    const [low, high] = [e.a?.[1] ?? 0, e.b?.[1] ?? 0].sort((m, n) => m - n) as [number, number];
    const across = frame.min[0] < e.at[0] && e.at[0] < frame.max[0];
    expect(across && frame.min[1] < high && low < frame.max[1]).toBe(false);
  }
  await shot(page, 'assembly-dimensions');

  // The pin moves: so does the dimension.
  const place = (x: number) =>
    app(page).apply({
      kind: 'placeInstances',
      assemblyId: STAND.id,
      poses: { [PIN2]: { origin: [x, 20, 0], z: [0, 0, 1], x: [1, 0, 0] } },
    });
  await place(75);
  await built(page);
  await expect.poll(() => value(page)).toBeCloseTo(35, 6);
  expect((await drawing(page).state()).texts).toContain('35');

  // Without the pin it needs attention, and is not put on the other pin.
  await app(page).apply({
    kind: 'removeInstances',
    assemblyId: STAND.id,
    instanceIds: [PIN2],
  });
  await built(page);
  await expect.poll(() => value(page)).toBeUndefined();
  await panelTab(page, 'Attention').click();
  await expect(page.getByTestId('attention-panel')).toContainText(
    'The component it was on is no longer there',
  );
  await shot(page, 'assembly-dimension-lost');
});

test('a component that is not sectioned (59)', async ({ page }) => {
  await start(page);
  await newDrawing(page);
  await drawing(page).exact();
  const front = (await drawing(page).state()).views[0];
  const plate = await linesOf(page, front?.id ?? '', INSTANCE.plate);
  const base = plate.filter(level).sort((p, q) => p.at[1] - q.at[1])[0];
  if (!front?.outline || !base?.a || !base.b) throw new Error('no view');
  // Down through the middle of the plate and the pin in it.
  const x = (base.a[0] + base.b[0]) / 2;
  await tool(page, /^Section view/).click();
  await sheetStill(page);
  await drag(
    page,
    await sheetToPage(page, [x, front.outline.max[1] + 6]),
    await sheetToPage(page, [x, front.outline.min[1] - 6]),
  );
  const section = async () =>
    (await drawing(page).state()).views.find((v) => v.kind === 'section')?.id ?? '';
  await expect.poll(section).not.toBe('');
  await drawing(page).exact();
  const faces = async () => (await drawing(page).projection(await section()))?.sectionFaces.length;
  const cut = await drawing(page).state();
  const both = (await faces()) ?? 0;
  await shot(page, 'section-all-cut');

  // The pin is clicked on the section: its switch is in the inspector.
  const pin = (await linesOf(page, await section(), INSTANCE.pin)).sort(
    (p, q) => q.at[1] - p.at[1],
  )[0];
  if (!pin) throw new Error('the pin is not in the section');
  await tool(page, /^Select/).click();
  await sheetStill(page);
  await click(page, pin.at);
  await page.getByRole('switch', { name: 'Do not section Pin 1' }).click();
  await built(page);
  await drawing(page).exact();
  expect((await doc(page)).drawings[0]?.uncut).toEqual([[INSTANCE.pin]]);
  expect(await faces()).toBeLessThan(both);
  expect((await drawing(page).state()).hatchLines).toBeLessThan(cut.hatchLines);
  await expect(page.getByTestId('view-whole')).toContainText('Pin 1');
  await shot(page, 'section-pin-whole');

  await page.getByRole('button', { name: 'Section Pin 1 again' }).click();
  await built(page);
  await drawing(page).exact();
  expect(await faces()).toBe(both);
});
