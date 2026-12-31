import { devices, expect, type Locator, type Page, test } from '@playwright/test';
import {
  addBox,
  app,
  boot,
  cameraStill,
  done,
  palette,
  toPage,
  topCenter,
  touch,
  touchStats,
} from './helpers';
import { expectTouchTarget } from './targets';

/**
 * Section view fixes (owner, 2026-11-10): the persistent Exit / Flip / Edit chip, Esc, and the
 * rotatable cut plane (tilt fields that take angles with units, and the in-viewport manipulator:
 * an offset arrow and two rotation arcs). The plane is checked through the viewport probe
 * (`sectionNormal`, `sectionOffset`, `capsDrawn`), not by pixels. Desktop (mouse + keyboard),
 * tablet and phone (touch).
 */

const D = Math.PI / 180;

type V3 = [number, number, number];

/** The tilted base-Z normal: (sin b, -cos b sin a, cos b cos a), a about X, b about Y. */
const normalZ = (a: number, b: number): V3 => [
  Math.sin(b),
  -Math.cos(b) * Math.sin(a),
  Math.cos(b) * Math.cos(a),
];

const chip = (page: Page) => page.getByTestId('section-chip');
const panel = (page: Page) => page.getByTestId('section-panel');

const probe = (page: Page) => touchStats(page);

async function expectPlane(page: Page, tiltU: number, tiltV: number) {
  const n = normalZ(tiltU, tiltV);
  await expect
    .poll(async () => {
      const p = (await probe(page)).sectionNormal;
      return p ? Math.hypot(p[0] - n[0], p[1] - n[1], p[2] - n[2]) : 9;
    })
    .toBeLessThan(1e-6);
  expect((await probe(page)).capsDrawn).toBeGreaterThan(0); // the cut is capped
}

/**
 * Canvas pixels (device px) within `tol` of the cap colour the probe reports: the cut face is
 * really filled, not just flagged as drawn.
 */
async function capPixels(page: Page, tol = 14): Promise<number> {
  const color = (await probe(page)).capColor;
  if (!color) return 0;
  const png = await page.getByTestId('viewport-canvas').screenshot();
  return page.evaluate(
    async ({ data, hex, t }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d') as CanvasRenderingContext2D;
      ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, c.width, c.height).data;
      const target = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
      let n = 0;
      for (let i = 0; i < px.length; i += 4) {
        const d = Math.hypot(
          (px[i] as number) - (target[0] as number),
          (px[i + 1] as number) - (target[1] as number),
          (px[i + 2] as number) - (target[2] as number),
        );
        if (d <= t) n++;
      }
      return n;
    },
    { data: png.toString('base64'), hex: color, t: tol },
  );
}

/** Types an angle expression into a tilt field of the panel. */
async function typeTilt(page: Page, which: 'u' | 'v', text: string) {
  const field = panel(page).getByTestId(`section-tilt-${which}`).getByRole('textbox');
  await field.fill(text);
  await field.press('Enter');
}

/** No overlap between two boxes. */
async function apart(a: Locator, b: Locator, what: string) {
  if ((await b.count()) === 0) return; // not in this shell
  // Polled: the sheet slides to its place, and the chip follows it.
  await expect
    .poll(
      async () => {
        const [x, y] = [await a.boundingBox(), await b.boundingBox()];
        if (!(x && y)) return false;
        return (
          x.x < y.x + y.width && x.x + x.width > y.x && x.y < y.y + y.height && x.y + x.height > y.y
        );
      },
      { message: `chip overlaps ${what}` },
    )
    .toBe(false);
}

/** The chip clears the view cube, the top bar and the sheet (when there is one). */
async function chipIsClear(page: Page) {
  const c = chip(page);
  await expect(c).toBeVisible();
  await apart(c, page.locator('[aria-label="View cube"]'), 'the view cube');
  await apart(c, page.getByTestId('top-bar'), 'the top bar');
  await apart(c, page.getByTestId('tools-sheet'), 'the sheet');
  await apart(c, page.getByTestId('library-button'), 'the Library button');
  const box = await c.boundingBox();
  const vp = page.viewportSize();
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(vp?.width ?? 0);
  for (const name of ['Flip', 'Edit', 'Exit section']) {
    // Full labels, nothing truncated.
    const b = c.getByRole('button', { name });
    const clipped = await b.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(clipped, `${name} is clipped`).toBe(false);
  }
}

async function boxScene(page: Page, tap = false) {
  await boot(page);
  const close = page.getByRole('button', { name: 'Close welcome' });
  await (tap ? close.tap() : close.click());
  await addBox(page);
  await app(page).idle();
  if (tap) await page.getByTestId('feature-inspector').getByRole('button', { name: 'Done' }).tap();
  else await done(page);
  await cameraStill(page);
}

/** Canvas-relative to page coordinates. */
async function pagePoint(page: Page, p: { x: number; y: number }) {
  const b = await page.getByTestId('viewport-canvas').boundingBox();
  if (!b) throw new Error('no canvas');
  return { x: b.x + p.x, y: b.y + p.y };
}

test('desktop: chip, Edit, typed angles, arc and arrow drags, Shift snap, Esc and Exit', async ({
  page,
}) => {
  test.slow();
  await boxScene(page);
  const a = app(page);
  await expect(chip(page)).toHaveCount(0);

  await palette(page, 'Section');
  await expect.poll(async () => (await probe(page)).sectionActive).toBe(true); // on as it opens
  await expect(chip(page)).toBeVisible();
  await chipIsClear(page);
  await expectPlane(page, 0, 0);
  const bb = (await a.regen())?.bodies[0]?.bbox;
  const centre: V3 = [
    ((bb?.min[0] ?? 0) + (bb?.max[0] ?? 0)) / 2,
    ((bb?.min[1] ?? 0) + (bb?.max[1] ?? 0)) / 2,
    ((bb?.min[2] ?? 0) + (bb?.max[2] ?? 0)) / 2,
  ];
  // Mid-part at zero tilt: z = centre z, so n . p = centre z.
  expect((await probe(page)).sectionOffset ?? 0).toBeCloseTo(centre[2], 5);

  // Closing the panel (Edit toggles it) leaves the cut and the chip.
  await chip(page).getByRole('button', { name: 'Edit' }).click();
  await expect(panel(page)).toHaveCount(0);
  expect((await a.ui()).section.open).toBe(false);
  await expect(chip(page)).toBeVisible();
  expect((await probe(page)).sectionActive).toBe(true);
  await chip(page).getByRole('button', { name: 'Edit' }).click();
  await expect(panel(page)).toBeVisible();

  // Flip from the chip reverses the normal.
  await chip(page).getByRole('button', { name: 'Flip' }).click();
  await expect.poll(async () => (await probe(page)).sectionNormal?.[2]).toBeCloseTo(-1, 6);
  await chip(page).getByRole('button', { name: 'Flip' }).click();
  await expectPlane(page, 0, 0);

  // Typed angles (units accepted): the plane normal and the offset follow.
  await typeTilt(page, 'u', '30deg');
  await expect.poll(async () => (await a.ui()).section.tiltU).toBeCloseTo(30 * D, 9);
  await expectPlane(page, 30 * D, 0);
  const n30 = normalZ(30 * D, 0);
  const dot = (p: V3, q: V3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  // Offset (centre z) along the tilted normal through the centre: n . p = n . centre.
  expect((await probe(page)).sectionOffset ?? 0).toBeCloseTo(dot(n30, centre), 5);
  await typeTilt(page, 'v', '0.2rad');
  await expect.poll(async () => (await a.ui()).section.tiltV).toBeCloseTo(0.2, 9);
  await expectPlane(page, 30 * D, 0.2);
  await typeTilt(page, 'v', '0');
  await typeTilt(page, 'u', '0');
  await expectPlane(page, 0, 0);

  // The manipulator: drag the arc about X along its screen tangent; the plane tilts with it.
  const grips = await a.sectionGrips();
  const arc = grips?.['sec:arc-u'];
  if (!arc) throw new Error('no manipulator');
  const from = await pagePoint(page, arc);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + arc.dx * 20, from.y + arc.dy * 20, { steps: 4 });
  await page.mouse.move(from.x + arc.dx * 60, from.y + arc.dy * 60, { steps: 6 });
  await page.mouse.up();
  await a.idle();
  const u1 = (await a.ui()).section.tiltU;
  expect(u1).toBeGreaterThan(0.2);
  expect((await a.ui()).section.tiltV).toBeCloseTo(0, 9);
  await expectPlane(page, u1, 0);
  await expect(panel(page).getByTestId('section-tilt-u').getByRole('textbox')).not.toHaveValue(
    '0 deg',
  );

  // Shift snaps both angles to 15 degree steps.
  const grips2 = await a.sectionGrips();
  const arc2 = grips2?.['sec:arc-u'];
  if (!arc2) throw new Error('no manipulator');
  const f2 = await pagePoint(page, arc2);
  await page.keyboard.down('Shift');
  await page.mouse.move(f2.x, f2.y);
  await page.mouse.down();
  await page.mouse.move(f2.x + arc2.dx * 17, f2.y + arc2.dy * 17, { steps: 4 });
  await page.mouse.move(f2.x + arc2.dx * 31, f2.y + arc2.dy * 31, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await a.idle();
  const u2 = (await a.ui()).section.tiltU / D;
  expect(Math.abs(u2 / 15 - Math.round(u2 / 15))).toBeLessThan(1e-6);
  await expectPlane(page, (await a.ui()).section.tiltU, (await a.ui()).section.tiltV);

  // The second arc tilts about the other in-plane axis.
  const arcV = (await a.sectionGrips())?.['sec:arc-v'];
  if (!arcV) throw new Error('no second arc');
  const fv = await pagePoint(page, arcV);
  await page.mouse.move(fv.x, fv.y);
  await page.mouse.down();
  await page.mouse.move(fv.x + arcV.dx * 20, fv.y + arcV.dy * 20, { steps: 4 });
  await page.mouse.move(fv.x + arcV.dx * 50, fv.y + arcV.dy * 50, { steps: 5 });
  await page.mouse.up();
  await a.idle();
  const s2 = (await a.ui()).section;
  expect(Math.abs(s2.tiltV)).toBeGreaterThan(0.1);
  await expectPlane(page, s2.tiltU, s2.tiltV);

  // The offset arrow moves the plane along its (tilted) normal.
  const before = (await a.ui()).section.offset;
  const arrow = (await a.sectionGrips())?.['sec:offset'];
  if (!arrow) throw new Error('no offset arrow');
  const fo = await pagePoint(page, arrow);
  await page.mouse.move(fo.x, fo.y);
  await page.mouse.down();
  await page.mouse.move(fo.x + arrow.dx * 15, fo.y + arrow.dy * 15, { steps: 4 });
  await page.mouse.move(fo.x + arrow.dx * 30, fo.y + arrow.dy * 30, { steps: 4 });
  await page.mouse.up();
  await a.idle();
  expect(Math.abs((await a.ui()).section.offset - before)).toBeGreaterThan(0.5);
  await expectPlane(page, s2.tiltU, s2.tiltV);

  // Esc: the panel first, then the section itself.
  await page.keyboard.press('Escape');
  expect((await a.ui()).section.open).toBe(false);
  await expect(chip(page)).toBeVisible();
  expect((await probe(page)).sectionActive).toBe(true);
  await page.keyboard.press('Escape');
  await expect(chip(page)).toHaveCount(0);
  await expect.poll(async () => (await probe(page)).sectionActive).toBe(false);
  expect((await a.ui()).section.enabled).toBe(false);
  // Exit leaves the plane level, not tilted behind the scenes (ADR-073).
  expect((await a.ui()).section.tiltU).toBe(0);
  expect((await a.ui()).section.tiltV).toBe(0);
  expect(await a.sectionGrips()).toBeNull();
  expect((await probe(page)).capsDrawn).toBe(0);

  // Again, and out through the chip's button.
  const top = await topCenter(page);
  await page.mouse.click(top.x, top.y); // a face to push/pull, picked before the cut hides it
  await a.idle();
  expect((await a.ui()).selection).toEqual(['face']);
  await palette(page, 'Section');
  await expect(chip(page)).toBeVisible();
  expect((await a.ui()).section.tiltU).toBe(0); // a new section starts level
  await expect.poll(async () => Object.keys((await a.sectionGrips()) ?? {})).toHaveLength(3);

  // Push/pull and sketch mode own the viewport: the section handles go away and come back.
  await palette(page, 'Push/pull');
  await expect.poll(async () => (await a.ui()).pushPull?.faces).toBe(1);
  await expect.poll(async () => await a.sectionGrips()).toBeNull();
  expect((await probe(page)).sectionActive).toBe(true); // the cut itself stays
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await a.ui()).pushPull).toBeNull();
  await expect.poll(async () => Object.keys((await a.sectionGrips()) ?? {})).toHaveLength(3);
  await chip(page).getByRole('button', { name: 'Exit section' }).click();
  await expect(chip(page)).toHaveCount(0);
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(async () => (await probe(page)).sectionActive).toBe(false);
});

test('a wall is measured between its two cut edges, without the plane getting in the way', async ({
  page,
}) => {
  test.slow();
  await boxScene(page);
  const a = app(page);
  const b = (await a.regen())?.bodies[0]?.bbox;
  if (!b) throw new Error('no body');
  await palette(page, 'Section');
  await expect.poll(async () => (await probe(page)).cutSegments).toBeGreaterThanOrEqual(4);
  await page.screenshot({ path: 'test-results/section-hatch.png' });
  const [min, max] = [b.min as V3, b.max as V3];
  const z = (min[2] + max[2]) / 2;
  const y = (min[1] + max[1]) / 2;

  await page.keyboard.press('m');
  await expect(page.getByTestId('measure-inspector')).toBeVisible();
  // The arrow and the arcs of the plane leave the view: a click there is for the measurement.
  await expect.poll(async () => await a.sectionGrips()).toBeNull();
  await a.idle();
  for (const x of [min[0], max[0]]) {
    const p = await toPage(page, [x, y, z]);
    await page.mouse.click(p.x, p.y);
    await a.idle();
  }
  const m = (await a.ui()).measure;
  expect(m?.picks).toEqual(['face', 'face']);
  expect(m?.results.at(-1)?.distance?.value).toBeCloseTo(max[0] - min[0], 6);
  await page.screenshot({ path: 'test-results/section-measure.png' });
  await page.keyboard.press('Escape');
  await expect.poll(async () => Object.keys((await a.sectionGrips()) ?? {})).toHaveLength(3);
});

test.describe('tablet', () => {
  test.use({
    viewport: { width: 1180, height: 820 },
    userAgent: devices['iPad Pro 11'].userAgent,
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });

  test('tablet: chip with 44 px targets, typed angle, finger drag of an arc, Exit', async ({
    page,
  }) => {
    test.slow();
    await boxScene(page, true);
    const a = app(page);
    await palette(page, 'Section');
    await expect.poll(async () => (await probe(page)).sectionActive).toBe(true);
    await chipIsClear(page);
    for (const name of ['Flip', 'Edit', 'Exit section'])
      await expectTouchTarget(chip(page).getByRole('button', { name }), name);

    await typeTilt(page, 'u', '20deg');
    await expectPlane(page, 20 * D, 0);

    // Edit closes the panel; the chip stays.
    await chip(page).getByRole('button', { name: 'Edit' }).tap();
    await expect(panel(page)).toHaveCount(0);
    await expect(chip(page)).toBeVisible();

    // A finger on the arc rotates the plane. Closing the panel resizes the view (docked): wait
    // for the manipulator to stop moving first.
    await expect
      .poll(async () => {
        const g = JSON.stringify(await a.sectionGrips());
        await page.waitForTimeout(200);
        return g === JSON.stringify(await a.sectionGrips());
      })
      .toBe(true);
    const arc = (await a.sectionGrips())?.['sec:arc-v'];
    if (!arc) throw new Error('no manipulator');
    const from = await pagePoint(page, arc);
    const t = await touch(page);
    await t.drag(from, { x: from.x + arc.dx * 50, y: from.y + arc.dy * 50 }, 10);
    await a.idle();
    const s = (await a.ui()).section;
    expect(s.tiltU).toBeCloseTo(20 * D, 6);
    expect(Math.abs(s.tiltV)).toBeGreaterThan(0.1);
    await expectPlane(page, s.tiltU, s.tiltV);

    await chip(page).getByRole('button', { name: 'Exit section' }).tap();
    await expect(chip(page)).toHaveCount(0);
    await expect.poll(async () => (await probe(page)).sectionActive).toBe(false);
  });
});

test.describe('phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    userAgent: devices['iPhone 13'].userAgent,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });

  test('phone: chip above the sheet, typed angle, cap filled, finger drag of arc and arrow, Exit', async ({
    page,
  }) => {
    test.slow();
    await boot(page);
    const a = app(page);
    await page.getByTestId('open-demo').tap();
    await expect.poll(async () => (await a.doc()).parts[0]?.features.length).toBeGreaterThan(0);
    await a.idle();
    await page
      .getByRole('group', { name: 'Viewer tools' })
      .getByRole('button', { name: 'Section' })
      .tap();
    await expect.poll(async () => (await probe(page)).sectionActive).toBe(true);
    // M3.8: while the sheet shows the Section tab, the tab is the one home of the controls.
    await expect(chip(page)).toHaveCount(0);

    await typeTilt(page, 'v', '15deg');
    await expect.poll(async () => (await a.ui()).section.tiltV).toBeCloseTo(15 * D, 9);
    await expectPlane(page, 0, 15 * D);
    // Collapsed, the chip is back above the sheet.
    await page.getByTestId('tools-sheet-grip').getByRole('button').first().tap();
    await expect(page.getByTestId('tools-sheet')).toHaveAttribute('data-snap', 'peek');
    await chipIsClear(page);
    for (const name of ['Flip', 'Edit', 'Exit section'])
      await expectTouchTarget(chip(page).getByRole('button', { name }), name);
    await cameraStill(page);
    // The cut face is filled with the cap colour over a real area (not just "a cap is drawn").
    // CI (software GL, phone emulation) renders ~1,990 cap pixels where local runs render more; an
    // unfilled cut gives ~0, so 1,000 still proves a filled face without depending on the renderer.
    await expect.poll(() => capPixels(page), { timeout: 10_000 }).toBeGreaterThan(1000);

    // A finger on the manipulator (the part of the view above the sheet): an arc rotates the
    // plane, the offset arrow slides it.
    await a.idle();
    const t = await touch(page);
    // M3.8: the model is framed above the chip, so no pan is needed to reach the manipulator.
    await cameraStill(page);
    await a.idle();
    const n0 = (await probe(page)).sectionNormal;
    const arc = (await a.sectionGrips())?.['sec:arc-u'];
    if (!arc) throw new Error('no manipulator on the phone');
    const chipBox = await chip(page).boundingBox();
    expect(arc.y, 'the arc is clear of the chip').toBeLessThan((chipBox?.y ?? 0) - 10);
    const from = await pagePoint(page, arc);
    await t.drag(from, { x: from.x + arc.dx * 50, y: from.y + arc.dy * 50 }, 10);
    await a.idle();
    const s1 = (await a.ui()).section;
    expect(Math.abs(s1.tiltU), 'the arc drag rotated the plane').toBeGreaterThan(0.1);
    expect(s1.tiltV).toBeCloseTo(15 * D, 6);
    await expectPlane(page, s1.tiltU, s1.tiltV);
    const n1 = (await probe(page)).sectionNormal;
    expect(Math.hypot(...(n1 ?? [0, 0, 0]).map((v, i) => v - (n0?.[i] ?? 0)))).toBeGreaterThan(
      0.05,
    );

    const off0 = (await probe(page)).sectionOffset;
    const arrow = (await a.sectionGrips())?.['sec:offset'];
    if (!arrow) throw new Error('no offset arrow on the phone');
    const fo = await pagePoint(page, arrow);
    await t.drag(fo, { x: fo.x + arrow.dx * 30, y: fo.y + arrow.dy * 30 }, 8);
    await a.idle();
    const off1 = (await probe(page)).sectionOffset;
    expect(Math.abs((off1 ?? 0) - (off0 ?? 0)), 'the arrow slid the plane').toBeGreaterThan(0.5);
    await expectPlane(page, s1.tiltU, s1.tiltV);
    await expect.poll(() => capPixels(page), { timeout: 10_000 }).toBeGreaterThan(500);
    await chipIsClear(page);

    await chip(page).getByRole('button', { name: 'Flip' }).tap();
    await expect.poll(async () => (await a.ui()).section.flipped).toBe(true);
    await chip(page).getByRole('button', { name: 'Exit section' }).tap();
    await expect(chip(page)).toHaveCount(0);
    await expect.poll(async () => (await probe(page)).sectionActive).toBe(false);
    expect((await a.ui()).section.open).toBe(false);
  });
});
