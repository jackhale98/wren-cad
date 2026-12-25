import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PartSwitcher, type PartSwitcherProps, PartsPanel } from '../src';
import { renderUI } from './helpers';

const parts = [
  { id: 'a', name: 'Plate' },
  { id: 'b', name: 'Pin' },
];

function setup(over: Partial<PartSwitcherProps> = {}) {
  const edit = { onAdd: vi.fn(), onRename: vi.fn(), onDuplicate: vi.fn(), onDelete: vi.fn() };
  const onOpen = vi.fn();
  renderUI(<PartSwitcher parts={parts} openId="a" onOpen={onOpen} edit={edit} {...over} />);
  return { edit, onOpen, user: userEvent.setup() };
}
const trigger = () => screen.getByTestId('part-switcher');
const list = () => screen.getByTestId('part-list');

describe('PartSwitcher', () => {
  it('names the open part, and counts them only when there are several', async () => {
    setup();
    expect(trigger()).toHaveTextContent('Plate');
    expect(trigger()).toHaveTextContent('2 parts');
    expect(trigger()).toHaveAccessibleName('Part: Plate, 2 in this project. Parts list');
  });

  it('opens another part and closes; the open one only closes', async () => {
    const { onOpen, user } = setup();
    await user.click(trigger());
    expect(within(list()).getByRole('button', { name: 'Plate' })).toHaveAttribute('aria-current');
    await user.click(within(list()).getByRole('button', { name: 'Pin' }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('b');
    expect(screen.queryByTestId('part-list')).toBeNull();
    await user.click(trigger());
    await user.click(within(list()).getByRole('button', { name: 'Plate' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('moves between the parts with the arrow keys', async () => {
    const { onOpen, user } = setup();
    await user.click(trigger());
    within(list()).getByRole('button', { name: 'Plate' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(within(list()).getByRole('button', { name: 'Pin' })).toHaveFocus();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('b');
  });

  it('renames in the row: Enter or leaving the field keeps it, Escape does not', async () => {
    const { edit, user } = setup();
    const rename = async (text: string) => {
      await user.click(within(list()).getByRole('button', { name: 'Rename Pin' }));
      await user.keyboard(text); // the old name is selected
    };
    await user.click(trigger());
    await rename('Dowel{Enter}');
    expect(edit.onRename).toHaveBeenLastCalledWith('b', 'Dowel');
    await rename('Rod');
    fireEvent.pointerDown(document.body); // a press outside also closes the list
    expect(edit.onRename).toHaveBeenLastCalledWith('b', 'Rod');
    expect(screen.queryByTestId('part-list')).toBeNull();
    await user.click(trigger());
    await rename('Nope{Escape}');
    expect(edit.onRename).toHaveBeenCalledTimes(2);
  });

  it('refuses the name of another part, in place', async () => {
    const { edit, user } = setup();
    await user.click(trigger());
    await user.click(within(list()).getByRole('button', { name: 'Rename Pin' }));
    await user.keyboard('plate{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('Another part has this name');
    expect(screen.getByLabelText('Part name')).toHaveFocus();
    expect(edit.onRename).not.toHaveBeenCalled();
  });

  it('asks before deleting, in the row', async () => {
    const { edit, user } = setup();
    await user.click(trigger());
    await user.click(within(list()).getByRole('button', { name: 'Delete Pin' }));
    await user.click(within(list()).getByRole('button', { name: 'Keep' }));
    expect(edit.onDelete).not.toHaveBeenCalled();
    await user.click(within(list()).getByRole('button', { name: 'Delete Pin' }));
    await user.click(screen.getByTestId('part-delete-confirm'));
    expect(edit.onDelete).toHaveBeenCalledExactlyOnceWith('b');
  });

  it('adds and duplicates; the only part cannot be deleted', async () => {
    const { edit, user } = setup({ parts: parts.slice(0, 1) });
    expect(trigger()).not.toHaveTextContent('parts');
    await user.click(trigger());
    expect(within(list()).queryByRole('button', { name: /Delete/ })).toBeNull();
    await user.click(within(list()).getByRole('button', { name: 'Duplicate Plate' }));
    expect(edit.onDuplicate).toHaveBeenCalledWith('a');
    await user.click(trigger());
    await user.click(screen.getByTestId('part-new'));
    expect(edit.onAdd).toHaveBeenCalledOnce();
  });

  it('only switches where parts cannot be edited', async () => {
    const { user } = setup({ edit: undefined });
    await user.click(trigger());
    expect(within(list()).getAllByRole('button')).toHaveLength(2);
  });
});

describe('PartsPanel with several parts', () => {
  it('marks the open part and offers the eye for it alone', () => {
    const onSelect = vi.fn();
    renderUI(
      <PartsPanel
        parts={[
          { id: 'a', name: 'Plate', visible: true },
          { id: 'b', name: 'Pin' },
        ]}
        selectedId="a"
        onSelect={onSelect}
        onToggleVisible={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Plate' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Hide Plate' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /(Hide|Show) Pin/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
    expect(onSelect).toHaveBeenCalledWith('b');
  });
});
