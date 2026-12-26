/**
 * Sign in with the site's GitHub App (ADR-114) against a fake GitHub with a real git server:
 * no token to make, the user picks a repository, and the project is in it.
 */

import { type Browser, expect as baseExpect, devices, type Page, test } from '@playwright/test';
import type { Command } from '@wren-cad/contracts';
import { fid, pocketDoc } from './fixtures';
import { app, boot } from './helpers';
import { APP, type FakeGitHub, startFakeGitHub } from './support/fake-github';

const expect = baseExpect.configure({ timeout: 15_000 });
test.describe.configure({ timeout: 180_000 });

type Hooks = {
  __wrenApp: {
    apply(c: Command): boolean;
    sync(): Promise<{
      kind: string;
      status: string;
      link: { connectionId: string; path: string } | null;
      connections: { id: string; kind: string }[];
      versions: { message: string }[];
    }>;
  };
};
const sync = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__wrenApp.sync());
const panel = (page: Page) => page.getByTestId('project-panel');

let hub: FakeGitHub;
test.beforeEach(async () => {
  hub = await startFakeGitHub();
});
test.afterEach(() => hub.close());

async function device(browser: Browser, baseURL: string | undefined, phone = false) {
  const ctx = await browser.newContext({
    ...(phone ? devices['iPhone 14'] : devices['Desktop Chrome']),
    ...(phone ? { defaultBrowserType: undefined } : {}),
    baseURL: baseURL ?? '',
  });
  await ctx.addInitScript((o) => {
    (window as unknown as { __wrenSyncOverrides: unknown }).__wrenSyncOverrides = o;
  }, hub.overrides);
  return ctx;
}

async function openConnections(page: Page) {
  if (!(await panel(page).isVisible())) await page.getByTestId('versions-button').click();
  await panel(page).getByRole('radio', { name: 'Connections' }).click();
}

/** What the user does on GitHub's page. */
const onGitHub = (page: Page, answer: 'Authorize' | 'Cancel') =>
  page.getByRole('link', { name: answer }).click({ timeout: 30_000 });

async function signIn(page: Page, answer: 'Authorize' | 'Cancel' = 'Authorize') {
  await openConnections(page);
  await panel(page).getByRole('button', { name: 'Add connection' }).click();
  await panel(page)
    .getByRole('button', { name: /^GitHub/ })
    .click();
  await expect(panel(page).getByText(/Wren never sees your password/)).toBeVisible();
  await panel(page).getByRole('button', { name: 'Sign in to GitHub' }).click();
  await onGitHub(page, answer);
}

const chooser = (page: Page) => panel(page).getByRole('heading', { name: 'Choose a repository' });
const pick = (page: Page, name: string) =>
  panel(page).getByRole('list', { name: 'Repositories' }).getByRole('button', { name }).click();

async function load(page: Page, name: string) {
  const d = pocketDoc();
  await app(page).load({ ...d, meta: { ...d.meta, id: '01JGHSIGN00000000000000000', name } });
  await app(page).idle();
  await app(page).flushSave();
}

test('sign in, allow a repository, put the project beside its files, open it on another device', async ({
  browser,
  baseURL,
}) => {
  const ctxA = await device(browser, baseURL);
  const ctxB = await device(browser, baseURL);
  try {
    const A = await ctxA.newPage();
    await boot(A);
    await load(A, 'Shelf bracket');
    await signIn(A);
    await expect(chooser(A)).toBeVisible({ timeout: 60_000 });
    // The same document is open, and the one-time code is gone from the address.
    expect((await app(A).doc()).meta.name).toBe('Shelf bracket');
    expect(new URL(A.url()).search).toBe('');

    // Nothing is allowed yet: GitHub's page for it opens in a new tab.
    await expect(panel(A).getByText(/can’t use any repository of ann yet/)).toBeVisible();
    const access = panel(A).getByRole('link', { name: 'Choose repositories on GitHub' });
    await expect(access).toHaveAttribute(
      'href',
      `https://github.com/apps/${APP.slug}/installations/new`,
    );
    await expect(access).toHaveAttribute('target', '_blank');
    await expect(panel(A).getByRole('link', { name: 'New repository' })).toHaveAttribute(
      'href',
      'https://github.com/new?visibility=private&name=shelf-bracket',
    );

    // Back in this tab afterwards: the list fills by itself.
    hub.git.empty('ann/bracket');
    hub.allow('ann/workshop', 'ann/bracket');
    await A.evaluate(() => window.dispatchEvent(new Event('focus')));
    await pick(A, 'ann/bracket');
    await expect(panel(A).getByText(/This repository is empty/)).toBeVisible();
    await panel(A).getByRole('button', { name: 'Other repository' }).click();
    await pick(A, 'ann/workshop');
    await expect(panel(A).getByText(/files that are there stay as they are/)).toBeVisible();
    await panel(A).getByRole('button', { name: 'Put ‘Shelf bracket’ here' }).click();
    await expect
      .poll(() => hub.git.git('ann/workshop.git', 'log', '--format=%s'), { timeout: 60_000 })
      .toBe('First version from Wren\nseed');
    const files = hub.git.git('ann/workshop.git', 'ls-tree', '-r', '--name-only', 'HEAD');
    expect(files.split('\n')).toEqual(
      expect.arrayContaining(['README.md', 'notes/todo.txt', 'wren.project.json']),
    );
    expect(hub.git.git('ann/workshop.git', 'show', 'HEAD:README.md')).toBe('# Workshop');
    expect((await sync(A)).kind).toBe('git');

    // No token is readable in the browser's storage.
    const stored = await A.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    );
    for (const t of hub.issued) expect(stored).not.toContain(t);

    // Another device: the repository says that it holds a project.
    const B = await ctxB.newPage();
    await boot(B);
    await signIn(B);
    await expect(chooser(B)).toBeVisible({ timeout: 60_000 });
    await pick(B, 'ann/workshop');
    await panel(B).getByRole('button', { name: 'Open project' }).click();
    await expect
      .poll(async () => (await app(B).doc()).meta.name, { timeout: 60_000 })
      .toBe('Shelf bracket');
    const b = await sync(B);
    expect(b.kind).toBe('git');
    expect(b.versions.map((v) => v.message)).toContain('First version from Wren');
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

test('an expired sign-in renews by itself; access withdrawn on GitHub asks to sign in again', async ({
  browser,
  baseURL,
}) => {
  const ctx = await device(browser, baseURL);
  try {
    // Shorter than the minute before the end at which a token is renewed: every use renews it.
    hub.lifetime = 30;
    hub.git.empty('ann/bracket');
    hub.allow('ann/bracket');
    const page = await ctx.newPage();
    await boot(page);
    await load(page, 'Bracket');
    await signIn(page);
    await expect(chooser(page)).toBeVisible({ timeout: 60_000 });
    await pick(page, 'ann/bracket');
    await panel(page).getByRole('button', { name: 'Put ‘Bracket’ here' }).click();
    const log = () => {
      try {
        return hub.git.git('ann/bracket.git', 'log', '--format=%s');
      } catch {
        return ''; // no commit yet
      }
    };
    await expect.poll(log, { timeout: 60_000 }).toBe('First version from Wren');
    expect(hub.renewed).toBeGreaterThan(1);
    expect(hub.refused).toBe(0);

    // The account's repositories can be opened again from its card.
    await openConnections(page);
    await panel(page).getByRole('button', { name: 'Repositories of ann' }).click();
    await expect(chooser(page)).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'ann/bracket' })).toBeVisible();
    await panel(page).getByRole('button', { name: 'Cancel' }).click();

    hub.revoke();
    hub.lifetime = 28_800;
    await page.evaluate((c) => (window as unknown as Hooks).__wrenApp.apply(c), {
      kind: 'addParam',
      param: { id: fid('PGH'), name: 'later', expr: '3 mm' },
    } as Command);
    await app(page).idle();
    await app(page).flushSave();
    await panel(page).getByRole('radio', { name: 'Versions' }).click();
    await panel(page).getByLabel('Save version').fill('After');
    await panel(page)
      .getByRole('button', { name: /Save version/ })
      .click();
    const versions = async () => (await sync(page)).versions.map((v) => v.message);
    await expect.poll(versions).toContain('After');
    await panel(page).getByTestId('git-push').click();
    await openConnections(page);
    await expect(panel(page).getByText('Signed out')).toBeVisible();
    const before = (await sync(page)).link;
    await panel(page).getByRole('button', { name: 'Sign in again' }).click();
    await onGitHub(page, 'Authorize');
    await expect(panel(page).getByText('Connected', { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    // The same connection and the same project go on.
    const now = await sync(page);
    expect(now.connections).toHaveLength(1);
    expect(now.link).toEqual(before);
    await panel(page).getByRole('radio', { name: 'Versions' }).click();
    await panel(page).getByTestId('git-push').click();
    await expect.poll(log, { timeout: 30_000 }).toBe('After\nFirst version from Wren');
  } finally {
    await ctx.close();
  }
});

test('phone: declining on GitHub is said, and an access token stays the other way', async ({
  browser,
  baseURL,
}) => {
  const ctx = await device(browser, baseURL, true);
  try {
    const page = await ctx.newPage();
    await boot(page);
    await signIn(page, 'Cancel');
    await expect(panel(page).getByRole('alert')).toContainText(/denied|cancel/i, {
      timeout: 60_000,
    });
    await panel(page).getByRole('button', { name: 'Add connection' }).click();
    await panel(page)
      .getByRole('button', { name: /^GitHub/ })
      .click();
    const button = panel(page).getByRole('button', { name: 'Sign in to GitHub' });
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await panel(page).getByRole('button', { name: 'Use an access token instead' }).click();
    await expect(panel(page).getByLabel('Fine-grained token')).toBeVisible();
    await panel(page).getByRole('button', { name: 'Back' }).click();
    await expect(button).toBeVisible();
    // Offered once more and accepted.
    hub.git.empty('ann/bracket');
    hub.allow('ann/bracket');
    await button.click();
    await onGitHub(page, 'Authorize');
    await expect(chooser(page)).toBeVisible({ timeout: 60_000 });
    await expect(panel(page).getByRole('button', { name: 'ann/bracket' })).toBeVisible();
    // The new part nothing was done to was never saved: coming back does not miss it.
    await expect(page.getByText('no longer in the library')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});
