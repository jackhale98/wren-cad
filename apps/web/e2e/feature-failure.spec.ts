import { expect, test } from '@playwright/test';
import { pocketDoc } from './fixtures';
import { app, boot, cameraStill, toolButton, touchStats } from './helpers';
import { assemblyPartsDoc } from './support/assembly-parts';

/**
 * Engineer's review 2026-12-28, findings 1, 2 and 8: a feature that fails stops only what needs it,
 * the view shows the model as it is now, and Section works in an assembly.
 */

test.use({ viewport: { width: 1280, height: 720 } });

test('a failed fillet leaves the rest of the part alone, and nothing old over it', async ({
  page,
}) => {
  test.slow();
  await boot(page);
  const a = app(page);
  await page.getByRole('button', { name: 'Close welcome' }).click();
  const doc = pocketDoc();
  const part = doc.parts[0];
  const last = part?.features[4];
  if (!part || last?.type !== 'fillet') throw new Error('no fillet');
  // A chamfer after the fillet that has nothing to do with it.
  part.features.push({
    id: '01CHAMFER00000000000000000',
    type: 'chamfer',
    name: 'Bottom chamfer',
    suppressed: false,
    edges: [{ name: '', kind: 'edge' }],
    mode: { kind: 'distance', distance: '1 mm' },
  });
  part.rollbackIndex = part.features.length;
  const plate = part.features[1];
  if (plate?.type !== 'extrude') throw new Error('no plate');
  const side = /F[0-9A-Z]+:side\(S[0-9A-Z]+:e\([^)]+\)\)/;
  const sketch = part.features[0];
  if (sketch?.type !== 'sketch') throw new Error('no sketch');
  const line = sketch.entities.find((e) => e.kind === 'line');
  const wall = `F${plate.id}:side(S${sketch.id}:e(${line?.id}))`;
  expect(wall).toMatch(side);
  const chamfer = part.features[5];
  if (chamfer?.type !== 'chamfer') throw new Error('no chamfer');
  chamfer.edges = [
    { name: `edge(${[wall, `F${plate.id}:start`].sort().join('|')})`, kind: 'edge' },
  ];
  await a.load(doc);
  await a.idle();
  expect((await a.regen())?.features.map((f) => f.state)).toEqual(Array(6).fill('ok'));

  await page
    .getByTestId('feature-tree')
    .getByRole('treeitem', { name: /Pocket fillet/ })
    .click();
  const radius = page.getByTestId('feature-inspector').getByRole('textbox', { name: /Radius/ });
  await radius.fill('300');
  await radius.press('Enter');
  await a.idle();
  const r = await a.regen();
  expect(r?.features.map((f) => f.state)).toEqual(['ok', 'ok', 'ok', 'ok', 'error', 'ok']);
  await expect(page.getByTestId('last-good-chip')).toHaveCount(0);
  await cameraStill(page);
  await page.screenshot({ path: 'test-results/feature-failure.png' });
});

test('Section in an assembly: the button opens it and closes it', async ({ page }) => {
  test.slow();
  await page.addInitScript(() => localStorage.setItem('wren.previewAssemblies', '1'));
  await boot(page);
  await app(page).load(assemblyPartsDoc());
  await app(page).idle();
  const close = page.getByRole('button', { name: 'Close welcome' });
  if (await close.isVisible()) await close.click();
  await page.getByTestId('part-switcher').click();
  await page.getByTestId('assembly-new').click();
  const insert = page.getByTestId('insert-panel');
  await insert.getByRole('button', { name: 'Plate' }).click();
  await app(page).idle();
  await insert.getByTestId('insert-done').click();
  await expect(insert).toBeHidden();

  await toolButton(page, 'section').click();
  const panel = page.getByTestId('section-panel');
  await expect(panel).toBeVisible();
  await panel.getByRole('switch', { name: 'Section view' }).click();
  await expect.poll(async () => (await touchStats(page)).sectionActive).toBe(true);
  await expect.poll(async () => (await touchStats(page)).capsDrawn).toBeGreaterThan(0);
  await cameraStill(page);
  await page.screenshot({ path: 'test-results/assembly-section.png' });
  await toolButton(page, 'section').click();
  await expect(panel).toBeHidden();
});
