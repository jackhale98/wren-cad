/**
 * A browser that will not start the kernel's threads (ADR-116). WebKit now and then takes a kernel
 * worker's own requests past the service worker; the thread worker's script then arrives without
 * `Cross-Origin-Embedder-Policy` and is refused, though the page is isolated. Both kernels must fall
 * back to their single-threaded build; they used to wait for ever.
 *
 * The same thing in Chromium: a server that sends the isolation headers itself (so no service worker
 * is needed), except with a kernel script asked for *as a worker*.
 */

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { expect, test } from '@playwright/test';
import { app } from './helpers';
import { drawing, newDrawing } from './support/drawing-ui';

const BASE_PATH = process.env.WREN_BASE ?? '/wren-cad/';
const DIST = join(import.meta.dirname, '..', 'dist');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

let server: Server;
let base = '';
const refused = new Set<string>();

test.use({ serviceWorkers: 'block' });

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    const file = normalize(join(DIST, path.slice(BASE_PATH.length) || 'index.html'));
    if (!path.startsWith(BASE_PATH) || !file.startsWith(DIST) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    const kernelThread =
      req.headers['sec-fetch-dest'] === 'worker' &&
      /\/(whittle-kernel|wren-drawing)[^/]*\.js$/.test(path);
    if (kernelThread) refused.add(path.replace(/^.*\/|-[^-]*\.js$/g, ''));
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'content-length': statSync(file).size,
      'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin',
      ...(kernelThread ? {} : { 'cross-origin-embedder-policy': 'require-corp' }),
    });
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((up) => server.listen(0, '127.0.0.1', up));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${BASE_PATH}`;
});

test.afterAll(() => {
  server.closeAllConnections();
  server.close();
});

test('refused threads: the part and its drawing are still built, single-threaded', async ({
  page,
}) => {
  test.slow();
  await page.goto(base);
  await page.waitForFunction(() => window.crossOriginIsolated && '__wren' in window);
  await page.getByTestId('open-demo').click();
  await expect.poll(async () => (await app(page).doc()).parts[0]?.features.length ?? 0).toBe(9);
  await app(page).idle();
  expect((await app(page).regen())?.bodies).toHaveLength(1);

  const { error } = await newDrawing(page);
  expect(error).toBeNull();
  await drawing(page).exact();
  // Both kernels did ask for a thread, and were refused it.
  expect([...refused].sort()).toEqual(['whittle-kernel', 'wren-drawing']);
});
