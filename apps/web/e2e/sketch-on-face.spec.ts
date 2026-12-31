import { expect, type Page, test } from '@playwright/test';
import type { DimensionConstraint, SketchFeature, WrenDoc } from '@wren-cad/contracts';
import { docWith, extrude, fid, region, Sk } from './fixtures';
import { app, boot, cameraState, cameraStill, clickAt, sketchOn, toPage } from './helpers';

/**
 * A sketch on a face of the part (ADR-122): the edges of the face can be snapped and dimensioned
 * to without converting them first, and what was used stays linked. Opening a feature by
 * double-click, the redundant list, and the diameter of a turned part across its centre line.
 */

test.use({ viewport: { width: 1280, height: 720 } });

const [S1, E1, S2] = [fid('S1'), fid('E1'), fid('S2')];

/** Plate 80 × 50 × 10 (`w` wide) with an empty sketch on its top face. */
function plateDoc(): WrenDoc {
  const plate = new Sk();
  const r = plate.rect('p', 'L', 0, 0, 80, 50, 'w', '50');
  plate.geo({ kind: 'fix', entity: r.a });
  return docWith('Plate', { w: '80 mm' }, [
    plate.feature(S1, 'Plate sketch'),
    extrude(E1, 'Plate', [region(S1, 'L1,L2,L3,L4')], '10'),
    new Sk().feature(S2, 'Holes', { name: `F${E1}:end`, kind: 'face' }),
  ]);
}

async function load(page: Page) {
  await boot(page);
  await page.getByRole('button', { name: 'Close welcome' }).click();
  await app(page).load(plateDoc());
  await app(page).idle();
}
const sketchOf = async (page: Page, id: string): Promise<SketchFeature> => {
  const f = (await app(page).doc()).parts[0]?.features.find((x) => x.id === id);
  if (f?.type !== 'sketch') throw new Error('no sketch');
  return f;
};
const dims = (f: SketchFeature) =>
  f.constraints.filter((c): c is DimensionConstraint => 'value' in c);
const row = (page: Page, name: RegExp) =>
  page.getByTestId('feature-tree').getByRole('treeitem', { name });
/** Unit vector from what the camera looks at to the camera. */
async function looking(page: Page): Promise<number[]> {
  const c = await cameraState(page);
  return c.position.map((v, i) => (v - (c.target[i] as number)) / c.distance);
}

test('a hole is placed from the edges of the face it is drawn on and keeps to them @smoke', async ({
  page,
}) => {
  test.slow();
  await load(page);
  const a = app(page);
  // A double-click on the row opens the sketch, and the view turns to its face.
  await row(page, /^Holes/).dblclick();
  await expect(page.getByRole('toolbar', { name: 'Sketch tools' })).toBeVisible();
  await cameraStill(page);
  expect((await looking(page))[2]).toBeCloseTo(1, 3);

  await page.keyboard.press('Shift+C');
  await clickAt(page, 55, 20, 10);
  await clickAt(page, 60, 24, 10);
  await a.settled();
  await page.keyboard.press('Escape');

  // 25 mm from the right edge, by picking the hole and the edge.
  await page.keyboard.press('d');
  const circle = (await sketchOf(page, S2)).entities.find((e) => e.kind === 'circle');
  const r = circle?.kind === 'circle' ? circle.radius : 0;
  await clickAt(page, 55 - r, 20, 10);
  await clickAt(page, 80, 33, 10);
  await clickAt(page, 68, 40, 10);
  const input = page.getByTestId('dimension-editor').getByRole('textbox');
  await expect(input).toBeFocused();
  await page.keyboard.type('30');
  await page.keyboard.press('Enter');
  await a.settled();
  let f = await sketchOf(page, S2);
  const linked = f.entities.filter((e) => e.source);
  expect(linked.map((e) => e.kind).sort()).toEqual(['line', 'point', 'point']);
  expect(linked.every((e) => e.construction)).toBe(true);
  const line = linked.find((e) => e.kind === 'line');
  expect(dims(f)).toEqual([
    expect.objectContaining({ kind: 'distance', b: line?.id, value: '30' }),
  ]);
  const centre = (g: SketchFeature) => {
    const c = g.entities.find((e) => e.kind === 'circle');
    const p = g.entities.find((e) => c?.kind === 'circle' && e.id === c.center);
    return p?.kind === 'point' ? [p.x, p.y] : [];
  };
  expect(centre(f)[0]).toBeCloseTo(50, 4);

  // A line drawn from the corner of the face starts on it.
  await page.keyboard.press('l');
  const corner = await toPage(page, [0, 50, 10]);
  await page.mouse.move(corner.x + 12, corner.y + 12);
  await page.mouse.move(corner.x + 4, corner.y + 3, { steps: 3 });
  await page.screenshot({ path: 'test-results/sketch-on-face.png' });
  await page.mouse.down();
  await page.mouse.up();
  await clickAt(page, 17, 31, 10);
  await a.settled();
  await page.keyboard.press('Escape');
  f = await sketchOf(page, S2);
  const drawn = f.entities.find((e) => e.kind === 'line' && !e.source);
  const from = f.entities.find((e) => drawn?.kind === 'line' && e.id === drawn.start);
  expect(from).toMatchObject({ kind: 'point', source: expect.anything() });
  expect(from?.kind === 'point' && [from.x, from.y]).toEqual([
    expect.closeTo(0, 6),
    expect.closeTo(50, 6),
  ]);
  expect(JSON.stringify(f)).not.toContain('model:');

  // The plate gets wider: a pin on the hole's circle keeps its distance from the edge.
  const doc = await a.doc();
  const [part, w] = [doc.parts[0], doc.params[0]];
  if (!part || !w || circle?.kind !== 'circle') throw new Error('nothing to extrude');
  const pin = extrude(fid('PIN'), 'Pin', [region(S2, circle.id)], '5');
  await a.apply({ kind: 'addFeature', partId: part.id, feature: pin }, 'Pin');
  const middle = async () => {
    await a.idle();
    const box = (await a.regen())?.bodies.find((b) => b.id.includes(pin.id))?.bbox;
    return box ? Math.round((((box.min[0] ?? 0) + (box.max[0] ?? 0)) / 2) * 100) / 100 : null;
  };
  await expect.poll(middle).toBe(50);
  await a.apply({ kind: 'updateParam', paramId: w.id, expr: '100 mm' }, 'Wider');
  await expect.poll(middle).toBe(70);
});

test('a double-click on a line of a sketch in the 3D view opens it', async ({ page }) => {
  test.slow();
  await load(page);
  const a = app(page);
  // The plate's own sketch is folded under it and hidden; show it.
  const shown = await a.shownSketches();
  if (!shown.includes(S1)) {
    await a.apply(
      {
        kind: 'setSketchVisibility',
        partId: (await a.doc()).parts[0]?.id ?? '',
        featureIds: [S1],
        visibility: 'shown',
      },
      'Show sketch',
    );
  }
  await expect.poll(() => a.shownSketches()).toContain(S1);
  await cameraStill(page);
  const p = await toPage(page, [40, 0, 0]);
  await page.mouse.dblclick(p.x, p.y);
  await expect.poll(async () => (await a.ui()).sketch?.featureId ?? null).toBe(S1);
});

test('half a turned part is dimensioned by its diameters', async ({ page }) => {
  test.slow();
  await boot(page);
  await page.keyboard.press('s');
  await sketchOn(page, 'Top');
  const a = app(page);
  await clickAt(page, 10, 14);
  await clickAt(page, 45, 14);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await a.settled();
  const only = async () => sketchOf(page, (await a.doc()).parts[0]?.features[0]?.id ?? '');
  await page.keyboard.press('d');
  await clickAt(page, 25, 14);
  await clickAt(page, 25, 0); // the horizontal axis
  await clickAt(page, 52, -8); // beyond it: the diameter
  const input = page.getByTestId('dimension-editor').getByRole('textbox');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('28 mm');
  await page.keyboard.type('36');
  await page.keyboard.press('Enter');
  await a.settled();
  expect(dims(await only())).toEqual([
    expect.objectContaining({ kind: 'distance', b: '@x', across: true, value: '36' }),
  ]);
  const ys = (await only()).entities.flatMap((e) => (e.kind === 'point' ? [e.y] : []));
  expect(ys).toEqual([expect.closeTo(18, 5), expect.closeTo(18, 5)]);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('viewport-overlays')).toContainText('Ø36');
  await page.screenshot({ path: 'test-results/diameter-across.png' });
});
