import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ExtrudeFeature, Feature, FilletFeature, Param } from '@wren-cad/contracts';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  extrudeSample,
  filletSample,
  sampleLibrary,
  sampleParams,
  sampleStatuses,
} from '../harness/fixtures';
import {
  FeatureInspector,
  ParamsTable,
  PartInspector,
  PromptChip,
  SelectionInspector,
  WhichOneChooser,
} from '../src';
import { makeEvaluator, renderUI } from './helpers';

const evaluate = makeEvaluator(sampleParams);
const lastArg = <T,>(fn: unknown): T =>
  (fn as { mock: { lastCall?: unknown[] } }).mock.lastCall?.[0] as T;

function GrowingTable() {
  const [params, setParams] = useState(sampleParams.slice(0, 1));
  const add = () =>
    setParams((ps) => [...ps, { id: 'NEW', name: 'param1', expr: '10 mm' } as Param]);
  return <ParamsTable params={params} evaluate={(e) => evaluate(e)} onAdd={add} />;
}

describe('ParamsTable', () => {
  function setup(extra: Partial<React.ComponentProps<typeof ParamsTable>> = {}) {
    const props = {
      params: sampleParams,
      evaluate: (e: string) => evaluate(e),
      onAdd: vi.fn(),
      onUpdate: vi.fn(),
      onRemove: vi.fn(),
      onMove: vi.fn(() => ({ ok: true as const })),
      ...extra,
    };
    renderUI(<ParamsTable {...props} />);
    return props;
  }

  it("mode 'values': expressions edit; names, add, delete and reorder are not offered", async () => {
    const p = setup({ mode: 'values' });
    expect(screen.queryByRole('textbox', { name: /Name of parameter/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add parameter' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add description' })).toBeNull();
    expect(document.querySelector('[data-grip]')).toBeNull();
    const field = screen.getByRole('textbox', { name: 'Expression for height' });
    await userEvent.click(field);
    await userEvent.keyboard('{Control>}a{/Control}width / 2{Enter}');
    expect(p.onUpdate).toHaveBeenCalledWith('P2', { expr: 'width / 2' });
  });

  it("mode 'view': expressions are disabled", () => {
    setup({ mode: 'view' });
    expect(screen.getByRole('textbox', { name: 'Expression for height' })).toBeDisabled();
  });

  it('shows live evaluated values with units', () => {
    setup();
    const vals = screen.getAllByTestId('param-value').map((n) => n.textContent);
    expect(vals).toEqual(['60 mm', '40 mm', '5 mm', '8.175 mm', '15°', '—']);
  });

  it('shows the value beside the name only when it says more than the expression', () => {
    setup();
    const hidden = screen
      .getAllByTestId('param-value')
      .map((n) => [n.textContent, n.classList.contains('sr-only')]);
    expect(hidden).toContainEqual(['60 mm', true]); // typed as "60 mm"
    expect(hidden).toContainEqual(['8.175 mm', false]);
    expect(hidden).toContainEqual(['—', false]);
  });

  it('shows expression errors inline with the offending span underlined', () => {
    setup();
    const field = screen.getByRole('textbox', { name: 'Expression for bad' });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain('Unexpected “*”');
    expect(document.querySelector('.decoration-wavy')?.textContent).toBe('*');
  });

  it('commits expression edits via onUpdate', async () => {
    const p = setup();
    const field = screen.getByRole('textbox', { name: 'Expression for height' });
    await userEvent.click(field);
    await userEvent.keyboard('{Control>}a{/Control}width / 2{Enter}');
    expect(p.onUpdate).toHaveBeenCalledWith('P2', { expr: 'width / 2' });
  });

  it('is filled in from the keyboard: Enter goes from name to value to the next one, then to Add', async () => {
    setup({ params: sampleParams.slice(0, 2) });
    await userEvent.click(screen.getByRole('textbox', { name: 'Name of parameter width' }));
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('textbox', { name: 'Expression for width' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('textbox', { name: 'Expression for height' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Add parameter' })).toHaveFocus();
  });

  it('Tab goes from the name to its value, and only then to what can be done with it', async () => {
    setup({ params: sampleParams.slice(0, 1) });
    await userEvent.click(screen.getByRole('textbox', { name: 'Name of parameter width' }));
    const order: (string | null)[] = [];
    for (let i = 0; i < 3; i++) {
      await userEvent.tab();
      order.push(document.activeElement?.getAttribute('aria-label') ?? null);
    }
    expect(order).toEqual(['Expression for width', 'Use width', 'Delete width']);
  });

  it('a parameter just added is named first', async () => {
    renderUI(<GrowingTable />);
    await userEvent.click(screen.getByRole('button', { name: 'Add parameter' }));
    const name = screen.getByRole('textbox', { name: 'Name of parameter param1' });
    expect(name).toHaveFocus();
    expect((name as HTMLInputElement).selectionEnd).toBe('param1'.length);
  });

  it('says of a plain number that it has no unit', () => {
    setup({
      params: [
        { id: 'A', name: 'holes', expr: '42' },
        { id: 'B', name: 'len', expr: '50 mm' },
      ],
    });
    expect(screen.getAllByTestId('param-plain')).toHaveLength(1);
    expect(screen.getByRole('listitem', { name: 'Parameter holes' })).toHaveTextContent('no unit');
  });

  it('rejects invalid and duplicate names before onUpdate', async () => {
    const p = setup();
    const name = screen.getByRole('textbox', { name: 'Name of parameter height' });
    await userEvent.clear(name);
    await userEvent.type(name, 'width{Enter}');
    expect(screen.getByText('“width” is already used')).toBeInTheDocument();
    await userEvent.clear(name);
    await userEvent.type(name, '2bad{Enter}');
    expect(screen.getByText(/Use letters, digits and _/)).toBeInTheDocument();
    expect(p.onUpdate).not.toHaveBeenCalled();
    await userEvent.clear(name);
    await userEvent.type(name, 'depth{Enter}');
    expect(p.onUpdate).toHaveBeenCalledWith('P2', { name: 'depth' });
  });

  it('refuses unit names and built-in words inline (`7.5 m` is always metres)', async () => {
    const p = setup();
    const name = screen.getByRole('textbox', { name: 'Name of parameter height' });
    for (const [word, why] of [
      ['m', '“m” is a unit; pick another name'],
      ['in', '“in” is a unit; pick another name'],
      ['pi', '“pi” is a built-in function or constant'],
      ['sqrt', '“sqrt” is a built-in function or constant'],
    ] as const) {
      await userEvent.clear(name);
      await userEvent.type(name, `${word}{Enter}`);
      expect(screen.getByText(why)).toBeInTheDocument();
    }
    expect(p.onUpdate).not.toHaveBeenCalled();
  });

  it('keeps a unit name an older document already has, until it is changed', async () => {
    const p = setup({ params: [{ id: 'P1', name: 'm', expr: '60mm' }] });
    const name = screen.getByRole('textbox', { name: 'Name of parameter m' });
    await userEvent.click(name);
    await userEvent.keyboard('x{Backspace}{Enter}');
    expect(screen.queryByText(/is a unit/)).toBeNull();
    expect(p.onUpdate).not.toHaveBeenCalled();
    await userEvent.clear(name);
    await userEvent.type(name, 'wall{Enter}');
    expect(p.onUpdate).toHaveBeenCalledWith('P1', { name: 'wall' });
  });

  it('edits and adds descriptions', async () => {
    const p = setup();
    await userEvent.click(
      screen.getAllByRole('button', { name: 'Add description' })[0] as HTMLElement,
    );
    await userEvent.keyboard('Stock height{Enter}');
    expect(p.onUpdate).toHaveBeenCalledWith('P2', { description: 'Stock height' });
  });

  it('adds and removes; deleting a used parameter asks first', async () => {
    const p = setup({ usage: { P1: 3 } });
    await userEvent.click(screen.getByRole('button', { name: 'Add parameter' }));
    expect(p.onAdd).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Delete height' }));
    expect(p.onRemove).toHaveBeenCalledWith('P2');
    await userEvent.click(screen.getByRole('button', { name: 'Delete width' }));
    expect(p.onRemove).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Used by 3 expressions/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete anyway' }));
    expect(p.onRemove).toHaveBeenLastCalledWith('P1');
  });

  it('Alt+Arrow reorders; a refusal is explained', async () => {
    const onMove = vi.fn(async () => ({ ok: false as const, reason: 'wall depends on width.' }));
    setup({ onMove });
    screen.getByRole('textbox', { name: 'Name of parameter wall' }).focus();
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(onMove).toHaveBeenCalledWith('P3', 1);
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('wall depends on width.'),
    );
  });

  it('has an empty state with an expression hint', () => {
    renderUI(
      <ParamsTable
        params={[]}
        evaluate={() => ({ ok: false, error: { message: '' } })}
        onAdd={() => {}}
      />,
    );
    expect(screen.getByText('No parameters')).toBeInTheDocument();
    expect(screen.getByText('25mm + 1/8in')).toBeInTheDocument();
  });
});

describe('PartInspector / MaterialPicker', () => {
  function setup(material?: React.ComponentProps<typeof PartInspector>['part']['material']) {
    const onSetMaterial = vi.fn();
    renderUI(
      <PartInspector
        part={{ name: 'Bracket', material }}
        library={sampleLibrary}
        evaluate={(e) => evaluate(e, 'density')}
        mass={{
          volume: 31250,
          area: 8420.5,
          mass: material ? 0.0843 : undefined,
          centroid: [30.125, 20, 6.5],
        }}
        onSetMaterial={onSetMaterial}
      />,
    );
    return onSetMaterial;
  }

  it('prompts to assign a material and reads out geometry without mass', () => {
    setup();
    expect(screen.getByText('No material assigned.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Assign material' })).toBeInTheDocument();
    const mass = screen.getByTestId('mass-readout');
    expect(within(mass).getByText('31.25 cm³')).toBeInTheDocument();
    expect(mass.querySelector('[data-prop="mass"]')).toHaveTextContent('—');
    expect(screen.getByText('Assign a material to see mass.')).toBeInTheDocument();
  });

  it('formats mass, surface area and centre of mass', () => {
    setup({ libraryId: 'whittle:al-6061', name: 'Aluminium 6061-T6', density: '2.70 g/cm^3' });
    const mass = screen.getByTestId('mass-readout');
    expect(mass.querySelector('[data-prop="mass"]')).toHaveTextContent('84.3 g');
    expect(mass.querySelector('[data-prop="area"]')).toHaveTextContent('84.205 cm²');
    const centre = mass.querySelector('[data-prop="com"]');
    expect(centre).toHaveTextContent('X 30.125 mmY 20 mmZ 6.5 mm');
    expect(centre?.children).toHaveLength(3); // a line each, so none is cut off
    expect(screen.getByText('Aluminium 6061-T6')).toBeInTheDocument();
    expect(screen.queryByText('Assign a material to see mass.')).toBeNull();
  });

  it('shows a pending state while mass properties are computed, never a stale readout (ADR-084)', () => {
    renderUI(
      <PartInspector
        part={{ name: 'P', material: { name: 'ABS', density: '1.04 g/cm^3' } }}
        library={[]}
        evaluate={(e) => evaluate(e, 'density')}
        onSetMaterial={() => {}}
        massPending
      />,
    );
    expect(screen.getByTestId('mass-pending')).toHaveTextContent('Calculating mass properties…');
    expect(screen.getByTestId('mass-pending')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('mass-readout')).toBeNull();
    expect(screen.queryByText('Mass properties appear once the part has a solid.')).toBeNull();
  });

  it('uses a custom format prop', () => {
    renderUI(
      <PartInspector
        part={{ name: 'P' }}
        library={[]}
        evaluate={(e) => evaluate(e, 'density')}
        onSetMaterial={() => {}}
        mass={{ volume: 16387.064, mass: 0.1, centroid: [0, 0, 0] }}
        format={{
          volume: (v) => `${(v / 16387.064).toFixed(2)} in³`,
          area: String,
          mass: (k) => `${(k * 2.2046).toFixed(2)} lb`,
          length: String,
        }}
      />,
    );
    expect(screen.getByText('1.00 in³')).toBeInTheDocument();
    expect(screen.getByText('0.22 lb')).toBeInTheDocument();
  });

  it('searches the library by name and category and selects', async () => {
    const onSet = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Assign material' }));
    const search = await screen.findByRole('searchbox');
    expect(
      screen
        .getAllByRole('button', { pressed: false })
        .filter((b) => b.hasAttribute('data-material')),
    ).toHaveLength(sampleLibrary.length);
    await userEvent.type(search, 'plast');
    const names = () =>
      Array.from(document.querySelectorAll('[data-material]')).map(
        (b) => b.querySelector('span:nth-of-type(2)')?.textContent,
      );
    expect(names()).toEqual(['ABS', 'PLA', 'PETG', 'Nylon 6/6']);
    await userEvent.clear(search);
    await userEvent.type(search, '6061');
    expect(names()).toEqual(['Aluminium 6061-T6']);
    await userEvent.click(document.querySelector('[data-material]') as HTMLElement);
    expect(onSet).toHaveBeenCalledWith({
      libraryId: 'whittle:al-6061',
      name: 'Aluminium 6061-T6',
      density: '2.70 g/cm^3',
      appearance: '#c9ced6',
    });
  });

  it('keyboard: ArrowDown from the search moves into the list', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Assign material' }));
    const search = await screen.findByRole('searchbox');
    search.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement?.hasAttribute('data-material')).toBe(true);
    await userEvent.keyboard('{ArrowUp}');
    expect(search).toHaveFocus();
  });

  it('no results offers a custom material seeded with the query', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Assign material' }));
    await userEvent.type(await screen.findByRole('searchbox'), 'unobtainium');
    expect(screen.getByRole('status')).toHaveTextContent('No materials match');
    await userEvent.click(screen.getByRole('button', { name: 'Create a custom material' }));
    expect(screen.getByDisplayValue('unobtainium')).toBeInTheDocument();
  });

  it('custom material: needs a name and a valid density with units', async () => {
    const onSet = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Assign material' }));
    await userEvent.click(await screen.findByRole('radio', { name: 'Custom' }));
    const apply = screen.getByRole('button', { name: 'Apply material' });
    expect(apply).toBeDisabled();
    await userEvent.type(screen.getByPlaceholderText('e.g. Cast iron'), 'Cast iron');
    const density = screen.getByRole('textbox', { name: 'Density' });
    await userEvent.click(density);
    await userEvent.keyboard('7 mm');
    expect(apply).toBeDisabled(); // a length is not a density
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Expected another kind of value, got a length/,
    );
    await userEvent.keyboard('{Control>}a{/Control}7.2 g/cm^3');
    expect(apply).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Colour #b08d57' }));
    await userEvent.click(apply);
    expect(onSet).toHaveBeenCalledWith({
      name: 'Cast iron',
      density: '7.2 g/cm^3',
      appearance: '#b08d57',
    });
  });

  it('can remove the material', async () => {
    const onSet = setup({ name: 'Steel', density: '7.85 g/cm^3' });
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onSet).toHaveBeenCalledWith(null);
  });
});

describe('FeatureInspector', () => {
  function setup(
    feature: Feature,
    over: Partial<React.ComponentProps<typeof FeatureInspector>> = {},
  ) {
    const props = {
      feature,
      evaluate,
      onChange: vi.fn(),
      onPick: vi.fn(),
      onPreview: vi.fn(),
      ...over,
    };
    renderUI(<FeatureInspector {...props} />);
    return props;
  }

  it('extrude: segmented controls change direction, end condition and operation', async () => {
    const p = setup(extrudeSample);
    await userEvent.click(screen.getByRole('radio', { name: 'Symmetric' }));
    expect(p.onChange).toHaveBeenLastCalledWith({ ...extrudeSample, direction: 'symmetric' });
    await userEvent.click(screen.getByRole('radio', { name: 'Through all' }));
    expect(lastArg<ExtrudeFeature>(p.onChange).end).toEqual({ kind: 'throughAll' });
    await userEvent.click(screen.getByRole('radio', { name: 'Cut' }));
    expect(lastArg<ExtrudeFeature>(p.onChange).op).toBe('cut');
  });

  it('extrude: depth is an expression field that commits and previews', async () => {
    const p = setup(extrudeSample);
    const depth = screen.getByRole('textbox', { name: 'Depth' });
    await userEvent.click(depth);
    await userEvent.keyboard('{Control>}a{/Control}25mm');
    expect(p.onPreview).toHaveBeenLastCalledWith({
      ...extrudeSample,
      end: { kind: 'blind', depth: '25mm' },
    });
    await userEvent.keyboard('{Enter}');
    expect(p.onChange).toHaveBeenLastCalledWith({
      ...extrudeSample,
      end: { kind: 'blind', depth: '25mm' },
    });
  });

  it('extrude: scope controls appear for add/cut/intersect only', async () => {
    const { unmount } = renderUI(<span />);
    unmount();
    setup({ ...extrudeSample, op: 'cut' } as Feature);
    expect(screen.getByRole('radio', { name: 'Choose bodies' })).toBeInTheDocument();
  });

  it('extrude: pick chips show refs, remove, and start picking', async () => {
    const p = setup(extrudeSample, { pickingPath: null });
    const chips = screen.getByRole('list', { name: 'Profile' });
    expect(within(chips).getByText('Region F1:region(0)')).toBeInTheDocument();
    await userEvent.click(within(chips).getByRole('button', { name: 'Add' }));
    expect(p.onPick).toHaveBeenCalledWith('/profile');
    await userEvent.click(within(chips).getByRole('button', { name: /Remove Region/ }));
    expect(lastArg<ExtrudeFeature>(p.onChange).profile).toEqual([]);
  });

  it('shows the picking prompt on the active field', () => {
    setup({ ...extrudeSample, profile: [] }, { pickingPath: '/profile' });
    expect(screen.getByRole('button', { name: 'Select a sketch region' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('fillet: error banner with hint, needs-attention chip with re-pick', async () => {
    const status = {
      featureId: 'F3',
      state: 'needsAttention' as const,
      cached: false,
      ms: 0,
      unresolved: [
        {
          path: '/edges/1',
          ref: filletSample.edges[1] as FilletFeature['edges'][number],
          reason: 'missing' as const,
        },
      ],
    };
    const onRepick = vi.fn();
    const p = setup(filletSample, { status, onRepick });
    expect(screen.getByRole('alert')).toHaveTextContent('A reference needs your attention.');
    await userEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Re-pick' }),
    );
    expect(onRepick).toHaveBeenCalledOnce();
    const chips = screen.getByRole('list', { name: 'Edges' });
    const bad = chips.querySelector('[data-state="needs-attention"]');
    expect(bad).toHaveTextContent('Edge F2:side(e7)');
    await userEvent.click(
      within(chips).getByRole('button', { name: /Re-pick Edge F2:side\(e7\) \(missing\)/ }),
    );
    expect(p.onPick).toHaveBeenCalledWith('/edges/1');
  });

  it('pick fields use the right article ("Select an edge")', async () => {
    setup(filletSample, { pickingPath: '/edges' });
    expect(screen.getByRole('button', { name: 'Select an edge' })).toBeInTheDocument();
  });

  it('fillet: error status shows message and hint', () => {
    setup(filletSample, { status: sampleStatuses[2] });
    expect(screen.getByRole('alert')).toHaveTextContent('Reduce the radius below 2.4 mm.');
  });

  it('chamfer: mode switch adds an angle field', async () => {
    const chamfer = {
      ...extrudeSample,
      id: 'C',
      type: 'chamfer',
      name: 'Chamfer 1',
      edges: [],
      mode: { kind: 'distance', distance: '2mm' },
    } as unknown as Feature;
    const p = setup(chamfer);
    await userEvent.click(screen.getByRole('radio', { name: 'Distance + angle' }));
    expect(p.onChange).toHaveBeenCalledWith({
      ...chamfer,
      mode: { kind: 'distanceAngle', distance: '2mm', angle: '45deg' },
    });
  });

  it('renders every other M1 type without crashing', () => {
    const types: Feature[] = [
      {
        id: 'r',
        type: 'revolve',
        name: 'Revolve',
        suppressed: false,
        profile: [],
        axis: { name: '', kind: 'edge' },
        angle: '360deg',
        direction: 'normal',
        op: 'new',
      },
      {
        id: 'b',
        type: 'boolean',
        name: 'Boolean',
        suppressed: false,
        op: 'cut',
        target: { name: 'B1', kind: 'body' },
        tools: [],
        keepTools: false,
      },
      {
        id: 'p',
        type: 'plane',
        name: 'Plane',
        suppressed: false,
        definition: { kind: 'offset', from: { name: 'origin:XY', kind: 'face' }, distance: '10mm' },
      },
      {
        id: 'x',
        type: 'primitive',
        name: 'Box',
        suppressed: false,
        op: 'new',
        shape: 'box',
        dx: '10mm',
        dy: '20mm',
        dz: '5mm',
      },
      {
        id: 's',
        type: 'sketch',
        name: 'Sketch',
        suppressed: false,
        on: { name: 'origin:XY', kind: 'face' },
        entities: [],
        constraints: [],
      },
      { id: 'u', type: 'pushPull', name: 'Push', suppressed: false, faces: [], distance: '3mm' },
    ];
    for (const f of types) {
      const { unmount } = renderUI(
        <FeatureInspector
          feature={f}
          evaluate={evaluate}
          onChange={() => {}}
          onEditSketch={() => {}}
        />,
      );
      expect(screen.getByTestId('feature-inspector')).toHaveTextContent(f.name);
      unmount();
    }
  });
});

describe('SelectionInspector, PromptChip, WhichOneChooser', () => {
  it('empty and hint states', () => {
    renderUI(<SelectionInspector selection={{ kind: 'none' }} />);
    expect(screen.getByText('Nothing selected')).toBeInTheDocument();
  });

  it('selection facts and actions', async () => {
    const onAction = vi.fn();
    renderUI(
      <SelectionInspector
        selection={{ kind: 'edge', count: 3, details: [['Length', '60 mm']] }}
        actions={[{ id: 'fillet', label: 'Fillet', shortcut: 'F' }]}
        onAction={onAction}
      />,
    );
    expect(screen.getByText('3 edges')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Fillet/ }));
    expect(onAction).toHaveBeenCalledWith('fillet');
  });

  it('prompt chip is a polite status and cancels', async () => {
    const onCancel = vi.fn();
    renderUI(<PromptChip onCancel={onCancel}>Select a face or sketch region</PromptChip>);
    expect(screen.getByRole('status')).toHaveTextContent('Select a face or sketch region');
    await userEvent.click(screen.getByRole('button', { name: /cancel selection/ }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('prompt chip with picks: a button takes them, in place of the cross', async () => {
    const onCancel = vi.fn();
    const onDone = vi.fn();
    const { rerender } = renderUI(
      <PromptChip size="touch" count={2} onCancel={onCancel} onDone={onDone}>
        Select edges
      </PromptChip>,
    );
    expect(screen.queryByRole('button', { name: /cancel selection/i })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    rerender(
      <PromptChip size="touch" count={1} onDone={onDone} doneLabel="Next">
        Select the faces to taper
      </PromptChip>,
    );
    expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();
  });

  it('chooser lists candidates, previews on focus, picks and dismisses with Esc', async () => {
    const onPick = vi.fn();
    const onHover = vi.fn();
    const onDismiss = vi.fn();
    renderUI(
      <WhichOneChooser
        at={{ x: 100, y: 100 }}
        onPick={onPick}
        onHover={onHover}
        onDismiss={onDismiss}
        candidates={[
          { id: 'f', kind: 'face', label: 'Top face' },
          { id: 'e', kind: 'edge', label: 'Edge', detail: '60 mm' },
          { id: 'v', kind: 'vertex', label: 'Corner' },
        ]}
      />,
    );
    const opts = await screen.findAllByRole('option');
    // Stable order (ADR-046): kind priority vertex, edge, face, then depth, then id.
    expect(opts.map((o) => o.getAttribute('data-kind'))).toEqual(['vertex', 'edge', 'face']);
    expect(opts[0]).toHaveFocus();
    expect(onHover).toHaveBeenLastCalledWith('v');
    await userEvent.keyboard('{ArrowDown}');
    expect(opts[1]).toHaveFocus();
    expect(onHover).toHaveBeenLastCalledWith('e');
    await userEvent.keyboard('{Enter}');
    expect(onPick).toHaveBeenCalledWith('e');
    await userEvent.keyboard('{Escape}');
    expect(onDismiss).toHaveBeenCalled();
  });
});
