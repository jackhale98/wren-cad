// SPDX-License-Identifier: GPL-3.0-or-later
// A damaged STEP file crashes the geometry kernel (a Wasm trap). The kernel restarts by itself, the
// file is reported on its feature, and everything else goes on working without a reload.
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { docWith, fid } from './fixtures';
import { app, boot } from './helpers';

/** A box exported by Wren without one of its corner points (entity #196). */
const DAMAGED = fileURLToPath(new URL('./fixtures/damaged-box.step', import.meta.url));

test('a file that crashes the kernel is reported; the rest of the model stays usable', async ({
  page,
}) => {
  // The <input type=file> fallback, as in import-iges.spec.ts.
  await page.addInitScript(() => {
    (window as unknown as { showOpenFilePicker?: unknown }).showOpenFilePicker = undefined;
  });
  await boot(page);
  const a = app(page);
  await page.getByRole('button', { name: 'Close welcome' }).click();
  await a.load(
    docWith('Crash', { size: '10 mm' }, [
      {
        id: fid('BOX'),
        type: 'primitive',
        name: 'Box',
        suppressed: false,
        shape: 'box',
        dx: 'size',
        dy: '10 mm',
        dz: '10 mm',
        op: 'new',
      },
    ]),
  );
  await a.idle();

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open or import…' }).click();
  await (await chooser).setFiles(DAMAGED);
  await expect(page.getByTestId('feature-tree')).toContainText('damaged-box');
  await expect
    .poll(async () => (await a.regen())?.features.map((f) => f.state), { timeout: 30_000 })
    .toEqual(['ok', 'error']);
  await a.idle();
  const r = await a.regen();
  expect(r?.features[1]?.error).toContain('it crashed the geometry engine');
  expect(r?.bodies.map((b) => b.id)).toEqual([`B${fid('BOX')}`]);
  expect((await a.ui()).kernel.ready).toBe(true);

  // Still a working model, and the file is not read (and does not crash the kernel) again.
  const calls = await a.regenCalls();
  const id = (await a.doc()).params[0]?.id;
  expect(await a.apply({ kind: 'updateParam', paramId: id, expr: '25 mm' })).toBe(true);
  await a.idle();
  await expect.poll(async () => (await a.regen())?.bodies[0]?.volume).toBeCloseTo(2500, 6);
  expect((await a.regen())?.features.map((f) => f.state)).toEqual(['ok', 'error']);
  // A coarse and a fine pass, nothing that asks again by itself.
  expect((await a.regenCalls()) - calls).toBeLessThanOrEqual(2);
});
