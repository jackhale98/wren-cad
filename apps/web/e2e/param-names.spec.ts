// SPDX-License-Identifier: GPL-3.0-or-later
// A parameter called `m` made `7.5 thickness` read as 7.5 metres after a rename. Unit names and
// built-in words are refused in the Params tab, inline, and the model stays as it was.
import { expect, test } from '@playwright/test';
import { docWith, fid } from './fixtures';
import { app, boot } from './helpers';

test('renaming a parameter to a unit is refused inline, and changes nothing @smoke', async ({
  page,
}) => {
  await boot(page);
  const a = app(page);
  await page.getByRole('button', { name: 'Close welcome' }).click();
  await a.load(
    docWith('Names', { thickness: '2' }, [
      {
        id: fid('PLATE'),
        type: 'primitive',
        name: 'Plate',
        suppressed: false,
        shape: 'box',
        dx: '100 mm',
        dy: '100 mm',
        dz: '7.5 thickness',
        op: 'new',
      },
    ]),
  );
  await a.idle();
  await page.getByRole('tab', { name: 'Params' }).click();
  const before = JSON.stringify((await a.doc()).parts);

  const field = page.getByRole('textbox', { name: 'Name of parameter thickness' });
  for (const [name, why] of [
    ['m', '“m” is a unit; pick another name'],
    ['sqrt', '“sqrt” is a built-in function or constant'],
  ] as const) {
    await field.fill(name);
    await field.press('Enter');
    await expect(page.getByText(why)).toBeVisible();
    expect((await a.doc()).params[0]?.name).toBe('thickness');
  }
  expect(JSON.stringify((await a.doc()).parts)).toBe(before);

  // A free name is accepted, and the plate follows it.
  await field.fill('wall');
  await field.press('Enter');
  await expect(page.getByRole('listitem', { name: 'Parameter wall' })).toBeVisible();
  const plate = (await a.doc()).parts[0]?.features[0];
  expect(plate?.type === 'primitive' && plate.shape === 'box' && plate.dz).toBe('7.5 wall');
  await a.idle();
  expect((await a.regen())?.bodies[0]?.volume).toBeCloseTo(100 * 100 * 15, 3);
});
