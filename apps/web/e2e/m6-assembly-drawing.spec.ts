import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import type { WrenDoc } from '@wren-cad/contracts';
import { fid } from './fixtures';
import { app, boot, pressMod } from './helpers';
import { assemblyPartsDoc, STAND } from './support/assembly-parts';
import {
  built,
  drag,
  drawing,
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
  await expect(tool(page, /^Dimension/)).toHaveCount(0);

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
