import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { keyHandled, Tooltip } from '../src';

it('Esc closes an open tooltip and still counts for the tool under it', async () => {
  const handled: boolean[] = [];
  const onKey = (e: KeyboardEvent) => handled.push(keyHandled(e));
  window.addEventListener('keydown', onKey);
  render(
    <Tooltip content="Round edges">
      <button type="button">Fillet</button>
    </Tooltip>,
  );
  const user = userEvent.setup();
  await user.tab(); // focus opens it
  expect(await screen.findByRole('tooltip')).toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(handled.at(-1)).toBe(false);
  // A press someone really used stays used.
  const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  e.preventDefault();
  expect(keyHandled(e)).toBe(true);
  window.removeEventListener('keydown', onKey);
});
