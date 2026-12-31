import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  AssemblyOverview,
  ExplodePanel,
  type ExplodePanelProps,
  PartsListPanel,
  type PartsListPanelProps,
} from '../src/assembly';
import { makeEvaluator, renderUI } from './helpers';

describe('PartsListPanel', () => {
  const rows: PartsListPanelProps['rows'] = [
    { id: 'a', item: 1, quantity: 4, name: 'Bolt (Long)', details: ['B-50', 'Steel'], mass: 0.01 },
    { id: 'b', item: 2, quantity: 1, name: 'Plate', details: [] },
    { id: 'c', item: 3, quantity: 1, name: 'Old 1', details: [], missing: true },
  ];
  const list = (over: Partial<PartsListPanelProps> = {}) => {
    const on = { onSelect: vi.fn(), onExport: vi.fn(), onDone: vi.fn() };
    renderUI(<PartsListPanel rows={rows} selected={null} {...on} {...over} />);
    return on;
  };

  it('shows item, quantity, what is known of each, and the mass of all of a row', async () => {
    const on = list();
    expect(screen.getByText('3 items · 6 in all')).toBeInTheDocument();
    const [bolt, plate, old] = screen.getAllByRole('listitem') as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(bolt).toHaveTextContent('B-50 · Steel');
    expect(bolt).toHaveTextContent('40 g in all');
    expect(plate).not.toHaveTextContent('g');
    expect(old).toHaveTextContent('Not in this project any more');
    const press = within(bolt).getByRole('button', { name: /Quantity\s*4/ });
    await userEvent.click(press);
    expect(on.onSelect).toHaveBeenCalledWith('a');
    await userEvent.click(screen.getByRole('button', { name: 'Save as CSV' }));
    expect(on.onExport).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(on.onDone).toHaveBeenCalled();
  });

  it('a second press on the marked row lets go of it', async () => {
    const on = list({ selected: 'b' });
    await userEvent.click(screen.getByRole('button', { name: /Plate/, pressed: true }));
    expect(on.onSelect).toHaveBeenCalledWith(null);
  });

  it('offers the level only where there is one; says what the total is without', async () => {
    const onChange = vi.fn();
    const total = {
      volume: 1,
      area: 1,
      mass: 0.05,
      centroid: [0, 0, 0] as [number, number, number],
    };
    list({
      level: { value: 'top', onChange },
      mass: { total, pending: false, noMaterial: ['Plate'], unknown: [] },
    });
    await userEvent.click(screen.getByRole('radio', { name: 'Parts only' }));
    expect(onChange).toHaveBeenCalledWith('parts');
    expect(screen.getByTestId('parts-list-mass')).toHaveTextContent('50 g');
    expect(screen.getByTestId('mass-missing')).toHaveTextContent('Plate has no material');
  });

  it('an empty assembly has nothing to save', () => {
    list({ rows: [] });
    expect(screen.queryByRole('button', { name: 'Save as CSV' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });
});

describe('ExplodePanel', () => {
  const step = {
    id: 's',
    label: 'Pin 1',
    direction: 'z',
    distance: '40 mm',
    selected: false,
  } as const;
  const panel = (over: Partial<ExplodePanelProps> = {}, editable = true) => {
    const on = { onAmount: vi.fn(), onSelect: vi.fn(), onDone: vi.fn() };
    const edit = {
      onRename: vi.fn(),
      onDirection: vi.fn(),
      onDistance: vi.fn(),
      onRemove: vi.fn(),
      onDelete: vi.fn(),
    };
    renderUI(
      <ExplodePanel
        name="Exploded 1"
        amount={1}
        steps={[step]}
        evaluate={makeEvaluator([])}
        {...on}
        {...(editable ? { edit } : {})}
        {...over}
      />,
    );
    return { ...on, ...edit };
  };

  it('starts with what to do, and nothing to set', () => {
    panel({ steps: [], name: 'New exploded view' });
    expect(screen.getByText('Drag a component out of its place.')).toBeInTheDocument();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete view' })).toBeNull();
  });

  it('opens and closes with the slider; a step has a direction and a distance', async () => {
    const on = panel();
    fireEvent.change(screen.getByRole('slider', { name: 'Apart' }), { target: { value: '0.5' } });
    expect(on.onAmount).toHaveBeenCalledWith(0.5);
    const along = screen.getByRole('combobox', { name: 'Direction of Pin 1' });
    expect(within(along).getAllByRole('option')).toHaveLength(6);
    await userEvent.selectOptions(along, '-x');
    expect(on.onDirection).toHaveBeenCalledWith('s', '-x');
    const distance = screen.getByTestId('explode-distance');
    const input = distance.matches('input') ? distance : within(distance).getByRole('textbox');
    await userEvent.clear(input);
    await userEvent.type(input, '2 in{Enter}');
    expect(on.onDistance).toHaveBeenCalledWith('s', '2 in');
    await userEvent.click(screen.getByRole('button', { name: 'Pin 1' }));
    expect(on.onSelect).toHaveBeenCalledWith('s');
    await userEvent.click(screen.getByRole('button', { name: 'Remove the step of Pin 1' }));
    expect(on.onRemove).toHaveBeenCalledWith('s');
  });

  it('a direction of the component itself stays offered; a bad distance says why', () => {
    panel({ steps: [{ ...step, direction: 'other', error: 'Unknown name “gap”' }] });
    expect(screen.getByRole('combobox', { name: 'Direction of Pin 1' })).toHaveDisplayValue(
      'Its own',
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Unknown name “gap”');
  });

  it('who may only look has the slider and the steps', () => {
    panel({}, false);
    expect(screen.getByRole('slider', { name: 'Apart' })).toBeInTheDocument();
    expect(screen.getByText('40 mm')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete view' })).toBeNull();
  });
});

describe('the overview of an assembly', () => {
  it('leads to its parts list and exploded views, and has a part number of its own', async () => {
    const on = { onPartsList: vi.fn(), onOpenView: vi.fn(), onNewView: vi.fn(), onChange: vi.fn() };
    const { onChange, ...open } = on;
    renderUI(
      <AssemblyOverview
        name="Hinge"
        components={2}
        mates={0}
        attention={0}
        explodedViews={[{ id: 'v', name: 'Exploded 1' }]}
        properties={{
          partNumber: '',
          description: 'Left',
          generatedPartNumber: 'Gate-Hinge',
          onChange,
        }}
        {...open}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Show parts list' }));
    expect(on.onPartsList).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Exploded 1' }));
    expect(on.onOpenView).toHaveBeenCalledWith('v');
    await userEvent.click(screen.getByRole('button', { name: 'New exploded view' }));
    expect(on.onNewView).toHaveBeenCalled();
    const number = screen.getByRole('textbox', { name: 'Part number' });
    expect(number).toHaveAttribute('placeholder', 'Gate-Hinge');
    await userEvent.type(number, 'H-1{Enter}');
    expect(onChange).toHaveBeenCalledWith({ partNumber: 'H-1' });
  });

  it('one component has nothing to take apart', () => {
    renderUI(
      <AssemblyOverview name="A" components={1} mates={0} attention={0} onNewView={vi.fn()} />,
    );
    expect(screen.queryByRole('button', { name: 'New exploded view' })).toBeNull();
  });
});
