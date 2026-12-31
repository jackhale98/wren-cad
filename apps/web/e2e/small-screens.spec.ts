import { type Browser, devices, expect, type Page, test } from '@playwright/test';
import { app, boot } from './helpers';
import { standDoc } from './support/assembly-parts';

/**
 * Chrome at the sizes where it runs out of room: a small laptop with both panels docked, and
 * phones. Nothing may cover a control, and the phone's review layout offers no editing command.
 */

const phone = {
  userAgent: devices['iPhone 13'].userAgent,
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};

type Box = { x: number; y: number; width: number; height: number };
const box = async (page: Page, sel: string): Promise<Box> => {
  const b = await page.locator(sel).first().boundingBox();
  if (!b) throw new Error(`${sel} is not on screen`);
  return b;
};
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Buttons inside `sel` whose centre belongs to something else, or is off screen. */
const covered = (page: Page, sel: string) =>
  page.evaluate(
    (s) =>
      [...document.querySelectorAll(`${s} button`)]
        .filter((e) => {
          const r = e.getBoundingClientRect();
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return !top || !e.contains(top);
        })
        .map((e) => e.getAttribute('aria-label') ?? e.textContent),
    sel,
  );

test.describe('a desktop window at phone width', () => {
  // No touch and a desktop browser: the full editor, in the room there is.
  test.use({ viewport: { width: 390, height: 844 } });

  test('shows the model first; both panels, their buttons and Export are in reach', async ({
    page,
  }) => {
    await boot(page);
    await app(page).load(standDoc());
    await app(page).idle();
    const close = page.getByRole('button', { name: 'Close welcome' });
    if (await close.isVisible()) await close.click();
    const toggle = (side: 'left' | 'right') => page.getByTestId(`${side}-toggle`);
    for (const side of ['left', 'right'] as const) {
      await expect(toggle(side)).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId(`${side}-panel`)).toHaveCSS('opacity', '0');
    }
    expect((await box(page, '[data-testid="viewport-slot"]')).width).toBeGreaterThan(360);
    const bar = '[data-testid="top-bar"]';
    expect(await covered(page, bar)).toEqual([]);

    // One panel at a time, over the view; the button that opened it closes it.
    await toggle('left').click();
    await expect(page.getByTestId('assembly-tree').or(page.getByTestId('part-bar'))).toBeVisible();
    await expect(page.getByTestId('left-panel')).toHaveCSS('opacity', '1');
    expect(await covered(page, bar)).toEqual([]);
    await toggle('right').click();
    await expect(toggle('left')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('right-panel')).toHaveCSS('opacity', '1');
    expect((await box(page, '[data-testid="inspector-slot"]')).x).toBeGreaterThanOrEqual(0);
    await toggle('right').click();
    await expect(page.getByTestId('right-panel')).toHaveCSS('opacity', '0');

    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const form = page.getByRole('dialog', { name: /Export/ });
    await expect(form).toBeVisible();
    await expect(form).not.toContainText('Loading');
    const f = await form.boundingBox();
    expect(f?.x).toBeGreaterThanOrEqual(0);
    expect((f?.x ?? 0) + (f?.width ?? 999)).toBeLessThanOrEqual(390);
  });
});

test.describe('1280 px with both panels open', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('the sketch tools stay on one row and leave the canvas free', async ({ page }) => {
    await boot(page);
    await page.keyboard.press('s');
    await page.getByTestId('plane-chooser').getByRole('button', { name: /Top/ }).click();
    const bar = '[aria-label="Sketch tools"]';
    await expect(page.locator(bar)).toBeVisible();
    await expect.poll(() => covered(page, bar)).toEqual([]);
    expect((await box(page, bar)).height).toBeLessThan(60);
  });

  test('a panel opened over the welcome card covers all of it', async ({ browser }) => {
    const ctx = await browser.newContext({
      ...phone,
      userAgent: devices['iPad Pro 11'].userAgent,
      viewport: devices['iPad Pro 11'].viewport,
    });
    const page = await ctx.newPage();
    await boot(page);
    await expect(page.getByTestId('welcome')).toBeVisible();
    await page.getByTestId('versions-button').tap();
    await page.getByTestId('project-panel').getByRole('radio', { name: 'Connections' }).tap();
    await expect.poll(() => covered(page, '[data-testid="project-panel"]')).toEqual([]);
    await ctx.close();
  });
});

test.describe('1024 px with both panels open', () => {
  test.use({ viewport: { width: 1024, height: 700 } });

  test('tools, status and settings stay clear of each other', async ({ page }) => {
    await boot(page);
    const a = app(page);
    await page.getByTestId('open-demo').click();
    await expect.poll(async () => (await a.doc()).parts[0]?.features.length).toBeGreaterThan(0);
    await a.idle();
    const bar = '[aria-label="Modeling tools"]';
    const cube = '[data-testid="view-cube"]';

    expect(overlap(await box(page, '[data-testid="kernel-status"]'), await box(page, cube))).toBe(
      false,
    );
    expect(await covered(page, bar)).toEqual([]);

    // The configuration pill's outline is even: a thick left side drew a crescent (audit 4.6).
    const outline = await page.getByTestId('configuration-pill').evaluate((e) => {
      const s = getComputedStyle(e);
      return [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth];
    });
    expect(new Set(outline).size).toBe(1);

    // Named regions differ, and a button's name contains the text it shows (audit 4.15).
    const names = await page.evaluate(() => {
      const named = [...document.querySelectorAll('[aria-label]')];
      const shown = (sel: string) => named.filter((e) => e.matches(sel) && e.checkVisibility());
      const regions = shown('section, nav, aside, [role="region"], [role="navigation"]');
      const versions = document.querySelector('[data-testid="versions-button"]');
      return {
        regions: regions.map((e) => e.getAttribute('aria-label')),
        versions: [versions?.getAttribute('aria-label'), versions?.textContent?.trim()],
      };
    });
    expect(names.regions).toContain('Drawings');
    expect(names.regions).toEqual([...new Set(names.regions)]);
    expect(names.versions[1]).toBeTruthy();
    expect(names.versions[0]).toContain(names.versions[1]);

    await page.getByTestId('settings-button').click();
    const settings = '[data-testid="settings-panel"]';
    await expect(page.locator(settings)).toBeVisible();
    expect(overlap(await box(page, settings), await box(page, bar))).toBe(false);
    await page.getByTestId('settings-close').click();

    await page.keyboard.press('s');
    await page.getByTestId('plane-chooser').getByRole('button', { name: /Top/ }).click();
    await expect(page.getByRole('toolbar', { name: 'Sketch tools' })).toBeVisible();
    await expect.poll(() => covered(page, '[aria-label="Sketch tools"]')).toEqual([]);
    await expect(page.getByTestId('sketch-status').first()).toHaveText('Empty sketch');
  });
});

const phonePage = async (browser: Browser, width: number, height: number) => {
  const context = await browser.newContext({ ...phone, viewport: { width, height } });
  const page = await context.newPage();
  await boot(page);
  return page;
};

test('phone review: More offers viewing commands and none that edit the model', async ({
  browser,
}) => {
  const page = await phonePage(browser, 390, 844);
  await page.getByTestId('sheet-more').tap();
  const list = page.getByRole('dialog');
  await expect(list.getByRole('option', { name: /^Measure/ })).toBeVisible();
  await expect(list.getByRole('option', { name: /^Use full editor/ })).toHaveCount(1);
  for (const name of [/^Sketch/, /^Extrude/, /^Hole/, /^Shell/, /^Box/, /^Boolean/, /^New drawing/])
    await expect(list.getByRole('option', { name })).toHaveCount(0);
  await page.context().close();
});

test('phone review: the tour switches to the full editor, where it can be done', async ({
  browser,
}) => {
  const page = await phonePage(browser, 390, 844);
  await page.getByTestId('take-tour').tap();
  await expect(page.getByTestId('tutorial-card')).toHaveAttribute('data-step', 'sketch');
  await expect(
    page.getByLabel('Modeling tools').getByRole('button', { name: 'Sketch', exact: true }),
  ).toBeVisible();
  await page.context().close();
});

test('a 320 px phone: the welcome card fits between the top bar and the sheet', async ({
  browser,
}) => {
  const page = await phonePage(browser, 320, 568);
  const card = await box(page, '[data-testid="welcome"]');
  expect(overlap(card, await box(page, '[data-testid="top-bar"]'))).toBe(false);
  expect(overlap(card, await box(page, '[data-testid="tools-sheet"]'))).toBe(false);
  // What does not fit scrolls inside the card.
  await page.getByRole('link', { name: /licence/ }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('link', { name: /licence/ })).toBeInViewport();
  await page.context().close();
});

// Owner report 2026-12-27: "Assembly" filled its tab from edge to edge.
for (const [width, least] of [
  [390, 6],
  [360, 4],
  [320, 2.5],
] as const)
  test(`phone review, ${width} px: the label of a tab has room on both sides`, async ({
    browser,
  }) => {
    const context = await browser.newContext({ ...phone, viewport: { width, height: 700 } });
    const page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem('wren.previewAssemblies', '1'));
    await boot(page);
    await app(page).load(standDoc());
    await app(page).idle();
    const bar = page.getByRole('group', { name: 'Viewer tools' });
    await bar.getByRole('button', { name: 'Parts' }).tap();
    await page.getByRole('button', { name: 'Stand, assembly' }).tap();
    await expect(bar.getByRole('button', { name: 'Assembly' })).toBeVisible();
    const tight = await bar.evaluate(
      (el, px) =>
        [...el.querySelectorAll('button')].flatMap((b) => {
          const text = document.createRange();
          text.selectNodeContents(b.lastChild as Node);
          const [t, o] = [text.getBoundingClientRect(), b.getBoundingClientRect()];
          const room = Math.min(t.left - o.left, o.right - t.right);
          const onScreen = o.left >= 0 && o.right <= innerWidth;
          return room >= px && onScreen ? [] : [`${b.innerText}: ${room.toFixed(1)}`];
        }),
      least,
    );
    expect(tight).toEqual([]);
    await context.close();
  });
