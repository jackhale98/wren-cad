import { cleanup, fireEvent, screen, within } from '@testing-library/react';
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

  it('says at once why a part that is used stays, instead of asking', async () => {
    const onDelete = vi.fn();
    const kept = '‘Pin’ is used by ‘Hinge’. Before you delete it, remove it there.';
    const { edit, user } = setup();
    cleanup();
    setup({ edit: { ...edit, onDelete, keptBecause: (id) => (id === 'b' ? kept : null) } });
    await user.click(trigger());
    await user.click(within(list()).getByRole('button', { name: 'Delete Pin' }));
    expect(screen.getByRole('alert')).toHaveTextContent(kept);
    expect(screen.queryByTestId('part-delete-confirm')).toBeNull();
    // Another row asks as before, and the reason goes.
    await user.click(within(list()).getByRole('button', { name: 'Delete Plate' }));
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(screen.getByTestId('part-delete-confirm'));
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('a');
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

describe('PartSwitcher with assemblies', () => {
  const setupBoth = (openId: string | null) => {
    const assemblies = {
      items: [{ id: 'x', name: 'Hinge' }],
      openId,
      onOpen: vi.fn(),
      edit: { onAdd: vi.fn(), onRename: vi.fn(), onDelete: vi.fn() },
    };
    return { assemblies, ...setup({ assemblies }) };
  };

  it('names the open assembly, and going back to the part is a press', async () => {
    const { onOpen, user } = setupBoth('x');
    expect(trigger()).toHaveAccessibleName('Assembly: Hinge. Parts and assemblies list');
    expect(trigger()).not.toHaveTextContent('2 parts');
    await user.click(trigger());
    expect(within(list()).getByRole('button', { name: 'Hinge' })).toHaveAttribute('aria-current');
    const plate = within(list()).getByRole('button', { name: 'Plate' });
    expect(plate).not.toHaveAttribute('aria-current');
    await user.click(plate);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('opens, adds, renames and deletes them; a part may have the same name', async () => {
    const { assemblies, edit, user } = setupBoth(null);
    await user.click(trigger());
    await user.click(within(list()).getByRole('button', { name: 'Rename Hinge' }));
    await user.keyboard('Plate{Enter}');
    expect(assemblies.edit.onRename).toHaveBeenCalledExactlyOnceWith('x', 'Plate');
    expect(within(list()).queryByRole('button', { name: 'Duplicate Hinge' })).toBeNull();
    await user.click(within(list()).getByRole('button', { name: 'Delete Hinge' }));
    await user.click(screen.getByTestId('part-delete-confirm'));
    expect(assemblies.edit.onDelete).toHaveBeenCalledExactlyOnceWith('x');
    expect(edit.onDelete).not.toHaveBeenCalled();
    await user.click(within(list()).getByRole('button', { name: 'Hinge' }));
    expect(assemblies.onOpen).toHaveBeenCalledExactlyOnceWith('x');
    await user.click(trigger());
    await user.click(screen.getByTestId('assembly-new'));
    expect(assemblies.edit.onAdd).toHaveBeenCalledOnce();
  });

  it('offers a first one before they are switched on, marked as a preview', async () => {
    const onAdd = vi.fn();
    const edit = { onAdd, onRename: vi.fn(), onDelete: vi.fn() };
    const { user } = setup({
      assemblies: { items: [], preview: true, openId: null, onOpen: vi.fn(), edit },
    });
    await user.click(trigger());
    expect(within(list()).queryByText('Assemblies')).toBeNull();
    expect(screen.getByTestId('assembly-new')).toHaveTextContent('New assemblyPreview');
    expect(screen.getByTestId('part-new')).toHaveTextContent(/^New part$/);
    await user.click(screen.getByTestId('assembly-new'));
    expect(onAdd).toHaveBeenCalledOnce();
  });

  it('moves with the arrow keys from the last part to the first assembly', async () => {
    const { user } = setupBoth(null);
    await user.click(trigger());
    within(list()).getByRole('button', { name: 'Pin' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(within(list()).getByRole('button', { name: 'Hinge' })).toHaveFocus();
  });
});

describe('PartsPanel with several parts', () => {
  it('lists the assemblies after them, without an eye', () => {
    const onSelectAssembly = vi.fn();
    renderUI(
      <PartsPanel
        parts={[{ id: 'a', name: 'Plate' }]}
        assemblies={[{ id: 'x', name: 'Hinge' }]}
        selectedId="x"
        onSelect={vi.fn()}
        onSelectAssembly={onSelectAssembly}
        onToggleVisible={vi.fn()}
      />,
    );
    const hinge = screen.getByRole('button', { name: 'Hinge, assembly' });
    expect(hinge).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: /(Hide|Show) Hinge/ })).toBeNull();
    fireEvent.click(hinge);
    expect(onSelectAssembly).toHaveBeenCalledWith('x');
  });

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
