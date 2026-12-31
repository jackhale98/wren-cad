import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  type AssemblyMassProps,
  AssemblyOverview,
  AssemblyTree,
  type AssemblyTreeEdit,
  type AssemblyTreeProps,
  InsertPanel,
  InstanceInspector,
  type InstanceInspectorProps,
  InstancesInspector,
  MateInspector,
  type MateInspectorProps,
  RepeatPanel,
} from '../src/assembly';
import { makeEvaluator, renderUI } from './helpers';

const evaluate = makeEvaluator([{ name: 'gap', expr: '3 mm' }]);

/* ------------------------------------------------------------------------- the tree */

const instances: AssemblyTreeProps['instances'] = [
  { id: 'i1', name: 'Plate 1', kind: 'part', state: 'ok', fixed: true },
  { id: 'i2', name: 'Pin 1', kind: 'part', state: 'building', loose: 'Can turn about 1 axis' },
  { id: 'i3', name: 'Hinge', kind: 'assembly', state: 'attention', message: 'Door has errors' },
];
const mates: AssemblyTreeProps['mates'] = [
  { id: 'm1', name: 'Fasten 1', type: 'fasten', between: 'Pin 1 · Plate 1', state: 'ok' },
  {
    id: 'm2',
    name: 'Ball 1',
    type: 'ball',
    between: 'Hinge · Plate 1',
    state: 'ok',
    suppressed: true,
  },
];

function tree(over: Partial<AssemblyTreeProps> = {}) {
  const edit: AssemblyTreeEdit = {
    onRename: vi.fn(),
    onFixed: vi.fn(),
    onHidden: vi.fn(),
    onSuppressed: vi.fn(),
    onDuplicate: vi.fn(),
    canRepeat: vi.fn((id: string) => id === 'i2'),
    onRepeat: vi.fn(),
    onDelete: vi.fn(),
    onRenameMate: vi.fn(),
    onFlipMate: vi.fn(),
    onSuppressMate: vi.fn(),
    onDeleteMate: vi.fn(),
  };
  const on = { onSelect: vi.fn(), onSelectMate: vi.fn(), onOpen: vi.fn(), onHover: vi.fn() };
  const props = { instances, mates, selected: [], mateId: null, ...on, edit, ...over };
  renderUI(<AssemblyTree {...props} />);
  return { edit, ...on, user: userEvent.setup() };
}
const list = (name: string) => screen.getByRole('list', { name });
/** The row (or the entry of the insert panel) of `id`. jsdom has no layout: its names lack spaces. */
const row = (id: string) => {
  const el = document.querySelector<HTMLElement>(`[data-row="${id}"], [data-insert="${id}"]`);
  if (!el) throw new Error(`no row ${id}`);
  return el;
};
const menuOf = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole('button', { name: `${name} actions` }));
  return within(await screen.findByRole('menu'));
};

describe('AssemblyTree', () => {
  it('lists the components and the mates, and says why one needs attention', () => {
    tree();
    expect(within(list('Components')).getAllByRole('listitem')).toHaveLength(3);
    expect(row('i1')).toHaveAccessibleName(/Plate 1.*Fixed in place/);
    expect(row('i2')).toHaveAccessibleName(/Pin 1.*Building.*Can turn about 1 axis/);
    expect(row('i3')).toHaveAccessibleName(/Hinge.*Door has errors/);
    expect(within(list('Mates')).getByText('Pin 1 · Plate 1')).toBeInTheDocument();
    expect(row('m2')).toHaveAccessibleName(/Ball 1.*Hinge · Plate 1.*Suppressed/);
  });

  it('selects one, adds with Ctrl, a run with Shift, and nothing with a second press', async () => {
    const { onSelect, onSelectMate, user } = tree({ selected: ['i1'] });
    await user.click(row('i1'));
    expect(onSelect).toHaveBeenLastCalledWith([]);
    fireEvent.click(row('i2'), { ctrlKey: true });
    expect(onSelect).toHaveBeenLastCalledWith(['i1', 'i2']);
    fireEvent.click(row('i1'), { metaKey: true });
    expect(onSelect).toHaveBeenLastCalledWith([]);
    await user.click(row('i3'));
    expect(onSelect).toHaveBeenLastCalledWith(['i3']);
    fireEvent.click(row('i1'), { shiftKey: true });
    expect(onSelect).toHaveBeenLastCalledWith(['i1', 'i2', 'i3']);
    await user.click(row('m1'));
    expect(onSelectMate).toHaveBeenCalledWith('m1');
  });

  it('is one tab stop per list; the arrows move, F2 renames, Delete removes the selection', async () => {
    const { edit, user } = tree({ selected: ['i2', 'i3'] });
    await user.tab();
    expect(row('i2')).toHaveFocus(); // the selected one, not the first
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(row('i3')).toHaveFocus();
    await user.keyboard('{Home}');
    expect(row('i1')).toHaveFocus();
    await user.keyboard('{Delete}');
    expect(edit.onDelete).toHaveBeenLastCalledWith(['i1']); // not part of the selection
    await user.keyboard('{End}{Delete}');
    expect(edit.onDelete).toHaveBeenLastCalledWith(['i2', 'i3']);
    await user.keyboard('{F2}');
    const field = screen.getByRole('textbox', { name: 'Rename Hinge' });
    expect(field).toHaveFocus();
    await user.keyboard('Door{Enter}');
    expect(edit.onRename).toHaveBeenCalledExactlyOnceWith('i3', 'Door');
    await waitFor(() => expect(row('i3')).toHaveFocus());
    await user.keyboard('{F2}Nope{Escape}');
    expect(edit.onRename).toHaveBeenCalledTimes(1);
  });

  it('the menu acts on the whole selection when the row is part of it', async () => {
    const { edit, onSelect, user } = tree({ selected: ['i1', 'i2'] });
    let menu = await menuOf(user, 'Pin 1');
    expect(menu.queryByText('Rename')).toBeNull();
    await user.click(menu.getByText('Delete 2 components'));
    expect(edit.onDelete).toHaveBeenLastCalledWith(['i1', 'i2']);
    menu = await menuOf(user, 'Plate 1');
    await user.click(menu.getByText('Fixed in place'));
    expect(edit.onFixed).toHaveBeenLastCalledWith(['i1', 'i2'], false);
    menu = await menuOf(user, 'Hinge');
    expect(onSelect).toHaveBeenLastCalledWith(['i3']);
    expect(menu.getByText('Open assembly')).toBeInTheDocument();
    await user.click(menu.getByText('Hide'));
    expect(edit.onHidden).toHaveBeenLastCalledWith(['i3'], true);
  });

  it('the menu of a mate flips, suppresses and deletes it', async () => {
    const { edit, user } = tree();
    await user.click((await menuOf(user, 'Fasten 1')).getByText('Flip'));
    expect(edit.onFlipMate).toHaveBeenCalledWith('m1');
    const ball = await menuOf(user, 'Ball 1');
    expect(ball.queryByText('Flip')).toBeNull(); // it has no side
    await user.click(ball.getByText('Unsuppress'));
    expect(edit.onSuppressMate).toHaveBeenCalledWith('m2', false);
    await user.click((await menuOf(user, 'Fasten 1')).getByText('Delete'));
    expect(edit.onDeleteMate).toHaveBeenCalledWith('m1');
  });

  it('where nothing can be edited it selects and opens, and no more', async () => {
    const { onOpen, user } = tree({ edit: undefined });
    row('i1').focus();
    await user.keyboard('{F2}{Delete}');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Fasten 1 actions' })).toBeNull();
    const menu = await menuOf(user, 'Plate 1');
    expect(menu.getAllByRole('menuitem')).toHaveLength(1);
    await user.click(menu.getByText('Open part'));
    expect(onOpen).toHaveBeenCalledWith('i1');
  });

  it('an empty assembly says how to begin', () => {
    tree({ instances: [], mates: [] });
    expect(screen.getByText('Nothing here yet. Insert a part to begin.')).toBeInTheDocument();
    expect(screen.queryByText('Mates')).toBeNull();
  });
});

/* ------------------------------------------------------------------------- the panels */

describe('InsertPanel', () => {
  it('inserts with a press and stays; what cannot go in says why', async () => {
    const [onInsert, onDone] = [vi.fn(), vi.fn()];
    const user = userEvent.setup();
    renderUI(
      <InsertPanel
        sources={[
          { id: 'p', kind: 'part', name: 'Pin', count: 2 },
          { id: 'a', kind: 'assembly', name: 'Door', count: 0, unavailable: 'It contains Hinge' },
        ]}
        onInsert={onInsert}
        onDone={onDone}
      />,
    );
    await user.click(row('p'));
    await user.click(row('p'));
    expect(onInsert).toHaveBeenCalledTimes(2);
    expect(onInsert).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'p', kind: 'part' }));
    const door = row('a');
    expect(door).toHaveTextContent('It contains Hinge');
    expect(door).toHaveAttribute('aria-disabled', 'true');
    await user.click(door);
    expect(onInsert).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledOnce();
  });
});

const total = {
  volume: 2000,
  area: 1200,
  mass: 0.25,
  centroid: [1, 2, 3] as [number, number, number],
};
const weight = { total, pending: false, noMaterial: [], unknown: [] };

describe('the mass of an assembly', () => {
  const overview = (mass?: AssemblyMassProps) => (
    <AssemblyOverview
      name="Hinge"
      components={2}
      mates={0}
      attention={0}
      {...(mass ? { mass } : {})}
    />
  );
  it('is there with its centre, and says what it is without', () => {
    const { rerender } = renderUI(overview(weight));
    expect(screen.getByTestId('mass-readout')).toHaveTextContent('250 g');
    expect(screen.getByTestId('mass-readout')).toHaveTextContent('X 1 mmY 2 mmZ 3 mm');
    expect(screen.queryByTestId('mass-missing')).toBeNull();
    rerender(overview({ ...weight, noMaterial: ['Lid'], unknown: ['A', 'B', 'C'] }));
    expect(screen.getByTestId('mass-missing')).toHaveTextContent(
      'Not in the mass: Lid has no material; A, B and 1 more could not be weighed.',
    );
    rerender(overview({ ...weight, noMaterial: ['Lid'], broken: ['Base'] }));
    expect(screen.getByTestId('mass-missing')).toHaveTextContent(
      'Incomplete: Base has errors. Not in the mass: Lid has no material.',
    );
    const { mass: _none, ...volume } = total;
    rerender(overview({ ...weight, total: volume, noMaterial: ['Lid', 'Base'] }));
    expect(screen.getByTestId('mass-missing')).toHaveTextContent(
      'No mass: Lid and Base have no material.',
    );
  });

  it('shows no number while parts are weighed, and nothing without a solid', () => {
    const { rerender } = renderUI(overview({ ...weight, pending: true, noMaterial: ['Lid'] }));
    expect(screen.getByTestId('mass-pending')).toBeInTheDocument();
    expect(screen.queryByText(/250 g|no material/)).toBeNull();
    rerender(overview());
    expect(screen.queryByText('Mass')).toBeNull();
  });

  it('of one component, or of several together, is a line under the name', () => {
    const { rerender } = renderUI(<InstancesInspector count={2} allFixed={false} mass={weight} />);
    expect(screen.getByTestId('instance-mass')).toHaveTextContent('250 g');
    rerender(
      <InstancesInspector count={2} allFixed={false} mass={{ ...weight, noMaterial: ['Lid'] }} />,
    );
    expect(screen.getByTestId('instance-mass')).toHaveTextContent('250 g, without Lid');
    const { mass: _none, ...volume } = total;
    rerender(<InstancesInspector count={2} allFixed={false} mass={{ ...weight, total: volume }} />);
    expect(screen.getByTestId('instance-mass')).toHaveTextContent('2 cm³, no material');
  });
});

describe('a mate that was just made', () => {
  it('is kept with Done or taken back, instead of suppressed or deleted', async () => {
    const making = { onDone: vi.fn(), onCancel: vi.fn() };
    const edit = {} as NonNullable<MateInspectorProps['edit']>;
    renderUI(
      <MateInspector
        {...{ name: 'Fasten 1', type: 'fasten', state: 'ok', suppressed: false, flip: true }}
        {...{ a: 'A', b: 'B', unit: 'mm', picking: null, evaluate, edit, making }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Flip' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete mate' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(making.onDone).toHaveBeenCalledOnce();
    expect(making.onCancel).toHaveBeenCalledOnce();
  });
});

describe('why something needs attention', () => {
  const cause = {
    before: '‘Block 1’ no longer has the edge it uses: ',
    cause: { featureId: 'f1', name: 'Fillet 1', selectable: true },
    after: ' in Block failed',
    text: '‘Block 1’ no longer has the edge it uses: Fillet 1 in Block failed',
  };
  it('names the feature as a link that opens it', async () => {
    const onOpenFeature = vi.fn();
    const more = { state: 'attention', message: cause.text, cause, onOpenFeature } as const;
    const { rerender } = renderUI(
      <MateInspector
        {...{ name: 'Fasten 1', type: 'fasten', suppressed: false, a: 'A', b: 'B', unit: 'mm' }}
        {...{ picking: null, evaluate, ...more }}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(cause.text);
    await userEvent.click(screen.getByRole('button', { name: 'Open Fillet 1' }));
    expect(onOpenFeature).toHaveBeenCalledWith('f1');
    rerender(
      <InstanceInspector
        {...{ name: 'Block 1', kind: 'part', source: 'Block', unit: 'mm', fixed: false }}
        {...{ position: ['0', '0', '0'], mates: [], evaluate, ...more }}
        onOpen={vi.fn()}
        onSelectMate={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Open Fillet 1' })).toBeInTheDocument();
  });
});

describe('AssemblyOverview', () => {
  it('counts, offers what is possible, and says what is wrong', () => {
    const props = { name: 'Hinge', mates: 1, onInsert: vi.fn(), onFasten: vi.fn() };
    const { rerender } = renderUI(<AssemblyOverview {...props} components={1} attention={0} />);
    expect(screen.getByText('1 component · 1 mate')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Fasten' })).toBeNull();
    expect(screen.queryByTestId('assembly-freedom')).toBeNull();
    rerender(<AssemblyOverview {...props} components={2} attention={0} freedom={1} />);
    expect(screen.getByTestId('assembly-freedom')).toHaveTextContent('1 degree of freedom');
    rerender(<AssemblyOverview {...props} components={2} attention={0} freedom={0} />);
    expect(screen.getByTestId('assembly-freedom')).toHaveTextContent('Nothing can move');
    rerender(
      <AssemblyOverview {...props} components={3} attention={2} building="Pin" onRetry={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: 'Fasten' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('2 rows in the tree need attention.');
    expect(screen.getByRole('status')).toHaveTextContent('Building Pin…');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

function instance(over: Partial<InstanceInspectorProps> = {}, held?: string) {
  const edit = {
    onFixed: vi.fn(),
    onMove: vi.fn(),
    onTurn: vi.fn(),
    onConfiguration: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    ...(held ? { held } : {}),
  };
  const on = { onOpen: vi.fn(), onSelectMate: vi.fn() };
  renderUI(
    <InstanceInspector
      name="Pin 1"
      kind="part"
      source="Pin"
      state="ok"
      position={['12.5', '0', '-3']}
      unit="mm"
      fixed={false}
      mates={[{ id: 'm1', name: 'Fasten 1', type: 'fasten', between: 'Pin 1 · Plate 1' }]}
      evaluate={evaluate}
      edit={edit}
      {...on}
      {...over}
    />,
  );
  return { edit, ...on, user: userEvent.setup() };
}

describe('InstanceInspector', () => {
  it('moves along one axis by an expression, and turns by an angle', async () => {
    const { edit, user } = instance();
    const x = screen.getByLabelText('Position X');
    expect(x).toHaveValue('12.5');
    await user.clear(x);
    await user.type(x, 'gap * 2{Enter}');
    expect(edit.onMove).toHaveBeenCalledExactlyOnceWith(0, 'gap * 2');
    await user.click(screen.getByRole('button', { name: 'Turn about Z' }));
    expect(edit.onTurn).toHaveBeenLastCalledWith(2, '90 deg');
    const by = screen.getByLabelText('Turn by');
    await user.clear(by);
    await user.type(by, '45 deg{Enter}');
    await user.click(screen.getByRole('button', { name: 'Turn about X' }));
    expect(edit.onTurn).toHaveBeenLastCalledWith(0, '45 deg');
  });

  it('says what its mates leave it', () => {
    instance({ freedom: 'Can turn about 1 axis' });
    expect(screen.getByTestId('instance-freedom')).toHaveTextContent('Can turn about 1 axis');
    expect(screen.getByLabelText('Position X')).toBeEnabled();
  });

  it('says why it cannot move, and offers nothing that would', () => {
    instance({}, 'It is held by Plate 1, which is fixed in place');
    expect(screen.getByLabelText('Position X')).toBeDisabled();
    expect(screen.getByRole('group', { name: 'Position' })).toHaveAccessibleDescription(
      'It is held by Plate 1, which is fixed in place',
    );
    expect(screen.queryByRole('button', { name: /Turn about/ })).toBeNull();
  });

  it('chooses a configuration, opens the part and leads to its mates', async () => {
    const { edit, onOpen, onSelectMate, user } = instance({
      configurations: { options: [{ id: 'c1', name: 'Long' }], value: 'c1' },
    });
    const select = screen.getByRole('combobox', { name: 'Configuration' });
    expect(select).toHaveValue('c1');
    await user.selectOptions(select, 'Default');
    expect(edit.onConfiguration).toHaveBeenLastCalledWith(null);
    await user.click(screen.getByRole('button', { name: 'Open part' }));
    expect(onOpen).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: /^Fasten 1/ }));
    expect(onSelectMate).toHaveBeenCalledWith('m1');
  });

  it('shows the same without fields where it cannot be edited', () => {
    instance({ edit: undefined, fixed: true });
    expect(screen.getByText('12.5')).toBeInTheDocument();
    expect(screen.getByText('Fixed in place')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete component' })).toBeNull();
  });
});

it('several components are fixed, hidden and deleted together', async () => {
  const edit = { onFixed: vi.fn(), onDuplicate: vi.fn(), onHide: vi.fn(), onDelete: vi.fn() };
  const user = userEvent.setup();
  renderUI(<InstancesInspector count={3} allFixed={false} edit={edit} />);
  await user.click(screen.getByRole('switch', { name: 'Fixed in place' }));
  expect(edit.onFixed).toHaveBeenCalledWith(true);
  for (const name of ['Duplicate', 'Hide', 'Delete'])
    await user.click(screen.getByRole('button', { name }));
  const calls = [edit.onDuplicate, edit.onHide, edit.onDelete].map((f) => f.mock.calls.length);
  expect(calls).toEqual([1, 1, 1]);
});

describe('copies of a component', () => {
  it('from the menu: the whole selection is duplicated, one component is repeated', async () => {
    const { edit, user } = tree({ selected: ['i1', 'i2'] });
    let menu = await menuOf(user, 'Pin 1');
    expect(menu.queryByText('Repeat on other holes')).toBeNull();
    await user.click(menu.getByText('Duplicate 2 components'));
    expect(edit.onDuplicate).toHaveBeenLastCalledWith(['i1', 'i2']);
    cleanup();
    const one = tree();
    menu = await menuOf(one.user, 'Hinge');
    expect(menu.queryByText('Repeat on other holes')).toBeNull(); // it is on no hole
    await one.user.keyboard('{Escape}');
    menu = await menuOf(one.user, 'Pin 1');
    await one.user.click(menu.getByText('Repeat on other holes'));
    expect(one.edit.onRepeat).toHaveBeenCalledExactlyOnceWith('i2');
  });

  it('the inspector offers to repeat it only where there are other holes', async () => {
    const { edit, user } = instance();
    await user.click(screen.getByRole('button', { name: 'Duplicate' }));
    expect(edit.onDuplicate).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('instance-repeat')).toBeNull();
    cleanup();
    const onRepeat = vi.fn();
    instance({ edit: { ...edit, onRepeat } });
    await user.click(screen.getByTestId('instance-repeat'));
    expect(onRepeat).toHaveBeenCalledTimes(1);
  });

  it('the holes are ticked in a list, and the button says how many copies there will be', async () => {
    const on = { onToggle: vi.fn(), onAll: vi.fn(), onPlace: vi.fn(), onCancel: vi.fn() };
    const user = userEvent.setup();
    const hole = (id: string, near: boolean, ticked: boolean) => ({
      id,
      label: `Hole ${id}`,
      near,
      on: ticked,
    });
    const props = { name: 'Screw 1', target: 'Cap 1', ...on };
    const { rerender } = renderUI(
      <RepeatPanel
        {...props}
        holes={[hole('1', true, true), hole('2', true, true), hole('3', false, false)]}
      />,
    );
    expect(screen.getByText('On the same face')).toBeInTheDocument();
    expect(screen.getByText('On other faces')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Hole 1' })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'Hole 3' }));
    expect(on.onToggle).toHaveBeenCalledExactlyOnceWith('3');
    await user.click(screen.getByRole('button', { name: 'Select all' }));
    expect(on.onAll).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByRole('button', { name: 'Place 2 copies' }));
    expect(on.onPlace).toHaveBeenCalledTimes(1);
    rerender(<RepeatPanel {...props} holes={[hole('1', false, false)]} />);
    expect(screen.getByText('Holes')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Select/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Place copies' })).toBeDisabled();
  });
});

type Over<T> = { [K in keyof T]?: T[K] | undefined };
function mate(over: Over<MateInspectorProps> = {}) {
  const edit = {
    onType: vi.fn(),
    onDrive: vi.fn(),
    onFlip: vi.fn(),
    onDistance: vi.fn(),
    onAngle: vi.fn(),
    onRepick: vi.fn(),
    onSuppressed: vi.fn(),
    onDelete: vi.fn(),
  };
  renderUI(
    <MateInspector
      name="Fasten 1"
      type="fasten"
      unit="mm"
      suppressed={false}
      state="ok"
      a="Face of Pin 1"
      b="Edge of Plate 1"
      flip
      distance="5 mm"
      angle=""
      picking={null}
      evaluate={evaluate}
      edit={edit}
      {...(over as Partial<MateInspectorProps>)}
    />,
  );
  return { edit, user: userEvent.setup() };
}

describe('MateInspector', () => {
  it('sets a distance and an angle, and takes them away again', async () => {
    const { edit, user } = mate();
    const distance = screen.getByLabelText('Distance');
    await user.clear(distance);
    await user.type(distance, '{Enter}');
    expect(edit.onDistance).toHaveBeenLastCalledWith('');
    await user.type(screen.getByLabelText('Angle'), '30 deg{Enter}');
    expect(edit.onAngle).toHaveBeenLastCalledWith('30 deg');
    const flip = screen.getByRole('button', { name: 'Flip' });
    expect(flip).toHaveAttribute('aria-pressed', 'true');
    await user.click(flip);
    expect(edit.onFlip).toHaveBeenCalledOnce();
  });

  it('has only what its type holds, and moves what that leaves free', async () => {
    const { edit, user } = mate({
      type: 'cylindrical',
      distance: undefined,
      angle: undefined,
      free: { distance: '12.5', angle: '30' },
      note: 'Slider 1 already holds all of this.',
    });
    expect(screen.queryByLabelText('Distance')).toBeNull();
    expect(screen.queryByLabelText('Angle')).toBeNull();
    expect(screen.getByRole('button', { name: 'Flip' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Slider 1 already holds all of this.');
    const along = screen.getByLabelText('Along the axis');
    expect(along).toHaveValue('12.5');
    await user.clear(along);
    await user.type(along, 'gap * 2{Enter}');
    expect(edit.onDrive).toHaveBeenLastCalledWith('distance', 'gap * 2');
    const about = screen.getByLabelText('About the axis');
    await user.clear(about);
    await user.type(about, '90 deg{Enter}');
    expect(edit.onDrive).toHaveBeenLastCalledWith('angle', '90 deg');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'Slider');
    expect(edit.onType).toHaveBeenCalledExactlyOnceWith('slider');
  });

  it('shows the same without fields where it cannot be edited', () => {
    mate({ edit: undefined, type: 'ball', flip: undefined, distance: undefined, angle: undefined });
    expect(screen.getByText('Ball')).toBeInTheDocument();
    expect(screen.queryByText('Placement')).toBeNull();
    expect(screen.queryByText('Moves freely')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says what is wrong and lets either side be picked again', async () => {
    const { edit, user } = mate({
      state: 'attention',
      message: 'The edge on Plate 1 is gone',
      picking: 'b',
    });
    expect(screen.getByRole('alert')).toHaveTextContent('The edge on Plate 1 is gone');
    expect(screen.getByRole('button', { name: 'Pick the second side again' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'Pick the first side again' }));
    expect(edit.onRepick).toHaveBeenCalledWith('a');
  });
});
