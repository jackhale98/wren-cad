import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { CommandPalette } from '../src/components/CommandPalette';
import { renderUI } from './helpers';

it('Enter runs the first match, not the command that turned up under a resting pointer', async () => {
  const run = vi.fn();
  const commands = ['Fillet', 'File tree', 'Fine grid'].map((label) => ({
    id: label,
    label,
    run: () => run(label),
  }));
  renderUI(<CommandPalette open onOpenChange={() => {}} commands={commands} />);
  const rows = () => screen.getAllByRole('option');
  await userEvent.keyboard('fi');
  fireEvent.mouseMove(rows()[2] as HTMLElement, { clientX: 50, clientY: 200 });
  await userEvent.keyboard('l');
  fireEvent.mouseMove(rows()[1] as HTMLElement, { clientX: 50, clientY: 200 });
  expect(rows()[0]).toHaveAttribute('aria-selected', 'true');
  await userEvent.keyboard('{Enter}');
  expect(run).toHaveBeenLastCalledWith('Fillet');
  // A pointer that moves picks as before.
  fireEvent.mouseMove(rows()[1] as HTMLElement, { clientX: 50, clientY: 203 });
  await userEvent.keyboard('{Enter}');
  expect(run).toHaveBeenLastCalledWith('File tree');
});

it('finds a command by its other words', async () => {
  const commands = [
    { id: 'section', label: 'Section', keywords: 'section view, cut, slice', run: () => {} },
    { id: 'shell', label: 'Shell', run: () => {} },
  ];
  renderUI(<CommandPalette open onOpenChange={() => {}} commands={commands} />);
  await userEvent.keyboard('slice');
  expect(screen.getAllByRole('option').map((r) => r.textContent)).toEqual(['Section']);
});
