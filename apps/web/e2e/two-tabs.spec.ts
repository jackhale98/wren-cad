import { expect, type Page, test } from '@playwright/test';
import type { WrenDoc } from '@wren-cad/contracts';
import { app, boot } from './helpers';

/**
 * Two tabs on one project (audit 1.2): each edits a different parameter through the Params tab;
 * both edits survive in both the library and, after a reload, in either tab. Also the lasting
 * "Not being saved" notice when the browser's storage can't be opened (audit 1.5).
 */

test.use({ viewport: { width: 1280, height: 800 } });

const exprOf = (doc: WrenDoc, name: string) => doc.params.find((p) => p.name === name)?.expr;

async function setParam(page: Page, name: string, expr: string): Promise<void> {
  const doc = await app(page).doc();
  const i = doc.params.findIndex((p) => p.name === name);
  expect(i).toBeGreaterThanOrEqual(0);
  const command = {
    kind: 'patch',
    ops: [{ op: 'replace', path: `/params/${i}/expr`, value: expr }],
  };
  expect(await app(page).apply(command as never)).toBe(true);
  await app(page).idle();
}

test('two tabs on one project: a different parameter edited in each, both survive', async ({
  page,
  context,
}) => {
  test.slow();
  await boot(page);
  await page.getByTestId('open-demo').click();
  await app(page).idle();
  await app(page).flushSave();
  const id = (await app(page).doc()).meta.id;

  // A new tab reopens the last document.
  const second = await context.newPage();
  await boot(second);
  await app(second).idle();
  expect((await app(second).doc()).meta.id).toBe(id);

  const names = (await app(page).doc()).params.map((p) => p.name);
  const [one, two] = names as [string, string];
  await setParam(page, one, '95 mm');
  await app(page).flushSave();
  await setParam(second, two, '65 mm');
  await app(second).flushSave();

  // The second tab says that it took in the other tab's change, and shows it.
  await expect(second.getByText('Both tabs’ changes are kept')).toBeVisible();
  const merged = await app(second).doc();
  expect([exprOf(merged, one), exprOf(merged, two)]).toEqual(['95 mm', '65 mm']);

  // Another edit in the first tab does not undo the second tab's.
  await setParam(page, one, '96 mm');
  await app(page).flushSave();

  for (const p of [page, second]) {
    await p.reload();
    await boot(p);
    const doc = await app(p).doc();
    expect(doc.meta.id).toBe(id);
    expect([exprOf(doc, one), exprOf(doc, two)]).toEqual(['96 mm', '65 mm']);
  }
  expect(await app(page).library()).toHaveLength(1); // merged, not duplicated
});

test('storage that can’t be opened: a lasting notice, and Retry saves the work', async ({
  page,
}) => {
  test.slow();
  await page.addInitScript(() => {
    const w = window as unknown as { __blockStorage: boolean };
    w.__blockStorage = true;
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...a) {
      if (w.__blockStorage) throw new DOMException('blocked', 'SecurityError');
      return open.apply(this, a);
    };
  });
  await boot(page);
  await page.getByTestId('open-demo').click();
  await app(page).idle();
  const notice = page.getByTestId('save-problem');
  await expect(notice).toContainText('Not being saved.');
  await expect(notice.getByRole('button', { name: 'Save a file' })).toBeVisible();
  await page.waitForTimeout(7000); // outlives any toast
  await expect(notice).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as { __blockStorage: boolean }).__blockStorage = false;
  });
  await notice.getByRole('button', { name: 'Retry' }).click();
  await expect(notice).toHaveCount(0);
  const { id } = (await app(page).doc()).meta;
  expect((await app(page).library()).map((e) => e.id)).toContain(id);
});
