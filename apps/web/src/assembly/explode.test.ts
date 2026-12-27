import type { Id, Vec3 } from '@wren-cad/contracts';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowserGlobals } from '../app/testing/bench';
import {
  directionOf,
  distanceAlong,
  lineFor,
  linesOf,
  trails,
  vectorOf,
  withStep,
} from './explode';
import { type AssemblyBench, assemblyBench, CUBE, LID } from './testing';
import { explodeSteps, partsListItems } from './view-model';

describe('the line a component is taken out along', () => {
  const place = (x: Vec3, z: Vec3) => ({ origin: [0, 0, 0] as Vec3, x, z });
  // An isometric view, 20 px to a unit: x to the lower right, y to the upper right, z up.
  const iso = ([x, y, z]: Vec3) => ({ x: (x + y) * 17.4, y: (x - y) * 10 - z * 20 });

  it('is the axis whose picture goes the way of the pointer', () => {
    const lines = linesOf(place([1, 0, 0], [0, 0, 1]));
    expect(lines).toHaveLength(3); // its own axes are those of the assembly
    expect(lineFor(lines, { x: 1, y: -20 }, iso)).toEqual([0, 0, 1]);
    expect(lineFor(lines, { x: -0, y: 20 }, iso)).toEqual([0, 0, 1]);
    expect(lineFor(lines, { x: 17, y: 11 }, iso)).toEqual([1, 0, 0]);
    expect(lineFor(lines, { x: -17, y: 9 }, iso)).toEqual([0, 1, 0]);
  });

  it('may be one of its own axes, when it is turned', () => {
    const tilted: Vec3 = [0, -0.5, Math.sqrt(0.75)];
    const lines = linesOf(place([1, 0, 0], tilted));
    expect(lines).toHaveLength(5);
    expect(lineFor(lines, iso(tilted), iso)).toEqual(tilted);
    expect(lineFor(lines, { x: 0, y: -20 }, iso)).toEqual([0, 0, 1]);
  });

  it('is that of the assembly where both look the same', () => {
    // Turned by 45° about x, its own z is drawn on the line of the x axis.
    const own: Vec3 = [0, -Math.SQRT1_2, Math.SQRT1_2];
    const lines = linesOf(place([1, 0, 0], own));
    expect(lineFor(lines, iso(own), iso)).toEqual([1, 0, 0]);
  });

  it('is never the one that points at the eye', () => {
    const above = ([x, y]: Vec3) => ({ x: x * 20, y: y * -20 });
    const lines = linesOf(place([1, 0, 0], [0, 0, 1]));
    expect(lineFor(lines, { x: 3, y: 9 }, above)).toEqual([0, 1, 0]);
    expect(lineFor([[0, 0, 1]], { x: 3, y: 9 }, above)).toBeNull();
  });

  it('the pointer says how far, also from the side', () => {
    const r = Math.SQRT1_2;
    // Looking down at 45°: the ray meets the z axis at 30.
    const ray = { at: [30, 0, 60] as Vec3, to: [r, 0, r] as Vec3 };
    expect(distanceAlong([0, 0, 0], [0, 0, 1], ray)).toBeCloseTo(30, 9);
    expect(distanceAlong([0, 0, 10], [0, 0, 1], ray)).toBeCloseTo(20, 9);
    expect(distanceAlong([0, 0, 0], [0, 0, 1], { at: [0, 0, 5], to: [0, 0, 1] })).toBeNull();
  });

  it('has a name in the panel, and back', () => {
    expect(directionOf([0, 0, -1])).toBe('-z');
    expect(directionOf([0, 1, 0])).toBe('y');
    expect(directionOf([0, 0.6, 0.8])).toBe('other');
    expect(vectorOf('-y')).toEqual([0, -1, 0]);
    expect(vectorOf('other')).toBeNull();
  });
});

describe('the steps after a drag', () => {
  const one = withStep([], ['a', 'b'], [0, 0, 1], 12);

  it('the same components along the same line are one step', () => {
    expect(one).toMatchObject([{ instances: ['a', 'b'], direction: [0, 0, 1], distance: '12 mm' }]);
    const on = withStep(one, ['b', 'a'], [0, 0, 1], -5);
    expect(on).toMatchObject([{ id: one[0]?.id, direction: [0, 0, -1], distance: '5 mm' }]);
    expect(withStep(on, ['a'], [0, 0, 1], 5)).toHaveLength(2);
    expect(withStep(on, ['a', 'b'], [1, 0, 0], 5)).toHaveLength(2);
  });

  it('dragged back home it is gone', () => {
    expect(withStep(one, ['a', 'b'], [0, 0, 1], 0.04)).toEqual([]);
    expect(withStep([], ['a'], [0, 0, 1], 0)).toEqual([]);
  });
});

it('the trail of a component goes round the corners of its steps', () => {
  const step = (id: Id, instances: Id[], direction: Vec3) => ({
    id,
    instances,
    direction,
    distance: '1 mm',
  });
  const steps = [step('1', ['a', 'b'], [0, 0, 1]), step('2', ['a'], [1, 0, 0])];
  const middleOf = vi.fn((id: Id): Vec3 | null => (id === 'a' ? [1, 2, 3] : null));
  const lines = trails(
    steps,
    [
      [0, 0, 10],
      [5, 0, 0],
    ],
    middleOf,
  );
  // Nothing is known of b yet: its shape is still being built.
  expect(lines).toMatchObject([
    {
      dashed: true,
      points: [
        [1, 2, 3],
        [1, 2, 13],
        [6, 2, 13],
      ],
    },
  ]);
  expect(middleOf).toHaveBeenCalledTimes(2);
});

describe('an exploded view on screen', () => {
  let b: AssemblyBench;
  beforeAll(installBrowserGlobals);
  beforeAll(async () => {
    await import('../app/workbench');
  }, 60_000);
  /** Cube 1 at the origin, Lid 1 at x = 15, Lid 2 at x = 30; seen from above, 1 px = 1 mm. */
  beforeEach(async () => {
    b = await assemblyBench();
    for (const partId of [CUBE, LID, LID]) await b.s.insert({ kind: 'part', partId });
    await b.s.whenSettled();
    b.s.endTool();
    b.s.select([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    b.wb.autosaver.cancel();
    b.wb.dispose();
  });

  const pointer = (x: number, y: number, more: Partial<PointerEvent> = {}) =>
    ({
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      clientX: x,
      clientY: y,
      target: null,
      stopPropagation: vi.fn(),
      ...more,
    }) as unknown as PointerEvent;
  const drag = (name: string, to: [number, number], end = true) => {
    b.view.pick.mockReturnValue([b.hit(name, 'top')]);
    b.s.press(pointer(0, 0));
    b.s.move(pointer(...to));
    if (end) b.s.release(pointer(...to));
  };
  const shown = (name: string) =>
    b.s.shownLeaves().find((l) => l.path[0] === b.id(name))?.frame.origin;
  const views = () => b.s.assembly?.explodedViews ?? [];
  const tool = () => b.s.view.get().tool;

  it('comes into being with the first drag, one undo step each, and moves nothing', () => {
    b.s.startTool('explode');
    expect(views()).toEqual([]);
    expect(b.s.prompt()).toMatch(/^Drag a component/);
    const steps = b.labels().length;
    drag('Lid 1', [2, -20], false);
    expect(b.s.dragging).toBe(true);
    expect(b.s.exploded.pulling.get()).toBe('Lid 1: 20 mm along Y');
    expect(shown('Lid 1')).toEqual([15, 20, 0]);
    expect(b.view.placeInstances.mock.lastCall?.[0]).toHaveLength(3);
    expect(b.labels()).toHaveLength(steps);
    b.s.release(pointer(2, -20));
    expect(b.labels().slice(steps)).toEqual(['Explode Lid 1']);
    expect(views()).toMatchObject([
      { name: 'Exploded 1', steps: [{ direction: [0, 1, 0], distance: '20 mm' }] },
    ]);
    expect(b.at('Lid 1')).toEqual([15, 0, 0]);
    expect(b.s.view.get().selected).toEqual([b.id('Lid 1')]);
    expect(b.s.prompt()).toBeNull();
    expect(b.s.weight().mass?.centroid).toEqual([20, 5, 5]); // weighed where the parts are

    // Undone the view is gone, and the tool waits for a first step again; redone it is back.
    b.wb.undo();
    expect(views()).toEqual([]);
    expect(shown('Lid 1')).toEqual([15, 0, 0]);
    expect(tool()?.kind).toBe('explode');
    b.wb.redo();
    expect(shown('Lid 1')).toEqual([15, 20, 0]);
  });

  it('a second drag goes on from there; the selected ones go together', () => {
    b.s.startTool('explode');
    drag('Lid 1', [0, -20]);
    drag('Lid 1', [1, -10]);
    expect(views()[0]?.steps).toMatchObject([{ distance: '30 mm' }]);
    drag('Lid 1', [12, 0]);
    expect(shown('Lid 1')).toEqual([27, 30, 0]);
    b.s.select([b.id('Lid 1'), b.id('Lid 2')]);
    drag('Lid 2', [0, 8]);
    expect(views()[0]?.steps).toHaveLength(3);
    expect(shown('Lid 1')).toEqual([27, 22, 0]);
    expect(shown('Lid 2')).toEqual([30, -8, 0]);
    expect(explodeSteps(b.s).map((s) => [s.label, s.direction, s.selected])).toEqual([
      ['Lid 1', 'y', false],
      ['Lid 1', 'x', false],
      ['Lid 1 and Lid 2', '-y', true],
    ]);
  });

  it('a drag that is cancelled leaves no trace; a click selects', () => {
    b.s.startTool('explode');
    const steps = b.labels().length;
    drag('Lid 1', [0, -20], false);
    b.wb.cancel();
    expect(b.s.dragging).toBe(false);
    expect(shown('Lid 1')).toEqual([15, 0, 0]);
    expect(b.labels()).toHaveLength(steps);
    b.s.press(pointer(0, 0));
    expect(b.s.release(pointer(1, 1))).toBe(false);
  });

  it('the slider brings it together one step after the other; leaving puts it back', () => {
    b.s.startTool('explode');
    drag('Lid 1', [0, -20]);
    drag('Lid 2', [40, 0]);
    b.s.exploded.setAmount(0.75);
    expect(shown('Lid 1')).toEqual([15, 20, 0]);
    expect(shown('Lid 2')).toEqual([50, 0, 0]);
    b.s.exploded.setAmount(0);
    expect(shown('Lid 1')).toEqual([15, 0, 0]);
    // A drag needs the end of a step.
    drag('Lid 2', [8, 0]);
    expect(tool()).toMatchObject({ amount: 1 });
    expect(shown('Lid 2')).toEqual([78, 0, 0]);
    b.wb.cancel(); // the selection
    expect(tool()?.kind).toBe('explode');
    b.wb.cancel();
    expect(tool()).toBeNull();
    expect(shown('Lid 2')).toEqual([30, 0, 0]);
    expect(b.view.placeInstances.mock.lastCall?.[0][2].placement.origin).toEqual([30, 0, 0]);
  });

  it('typed values, another direction, a step taken away, and why a value is of no use', () => {
    b.s.startTool('explode');
    drag('Lid 1', [0, -20]);
    const id = views()[0]?.steps[0]?.id ?? '';
    b.s.exploded.setDistance(id, '2 in');
    b.s.exploded.setDirection(id, '-z');
    expect(shown('Lid 1')).toEqual([15, 0, -50.8]);
    b.s.exploded.setDistance(id, 'gone + 1 mm');
    expect(explodeSteps(b.s)[0]?.error).toMatch(/gone/);
    expect(shown('Lid 1')).toEqual([15, 0, 0]);
    b.s.exploded.removeStep(id);
    expect(b.labels().at(-1)).toBe('Put Lid 1 back');
    expect(views()[0]?.steps).toEqual([]);
  });

  it('Delete puts components back and deletes none of them', () => {
    b.s.startTool('explode');
    b.s.select([b.id('Lid 1'), b.id('Lid 2')]);
    drag('Lid 1', [0, -20]);
    b.s.select([b.id('Lid 2')]);
    b.s.deleteSelected();
    expect(b.s.assembly?.instances).toHaveLength(3);
    expect(views()[0]?.steps[0]?.instances).toEqual([b.id('Lid 1')]);
    const steps = b.labels().length;
    b.s.deleteSelected(); // it is not in the view any more
    expect(b.labels()).toHaveLength(steps);
  });

  it('opens the first view, or the one that is asked for; renames and deletes it', () => {
    b.s.openView();
    drag('Lid 1', [0, -20]);
    b.s.openView();
    drag('Lid 2', [0, -9]);
    expect(views().map((v) => v.name)).toEqual(['Exploded 1', 'Exploded 2']);
    b.s.startTool('explode');
    expect(shown('Lid 1')).toEqual([15, 20, 0]);
    expect(shown('Lid 2')).toEqual([30, 0, 0]);
    b.s.exploded.rename(' Lids off ');
    expect(views()[0]?.name).toBe('Lids off');
    b.s.exploded.remove();
    expect(views().map((v) => v.name)).toEqual(['Exploded 2']);
    expect(tool()).toBeNull();
    expect(shown('Lid 1')).toEqual([15, 0, 0]);
  });

  it('a mate, or a tool that changes the assembly, ends it', () => {
    b.s.startTool('explode');
    drag('Lid 1', [0, -20]);
    b.s.startTool('fasten');
    expect(shown('Lid 1')).toEqual([15, 0, 0]);
    b.s.choose(b.hit('Lid 1', 'bottom'), false);
    b.s.choose(b.hit('Cube 1', 'top'), false);
    b.s.startTool('explode');
    b.s.selectMate(b.s.assembly?.mates[0]?.id ?? '');
    expect(tool()).toBeNull();
  });

  describe('the parts list', () => {
    const rowOf = (name: string) => partsListItems(b.s).find((r) => r.name === name)?.id ?? '';
    const marked = () =>
      b.view.setInstanceHighlights.mock.lastCall?.[0] as {
        selected: Id[][];
        preselected: Id[][];
      };

    it('counts, and shows in the view what a row is about', () => {
      b.s.startTool('partsList');
      expect(partsListItems(b.s).map((r) => [r.item, r.quantity, r.name])).toEqual([
        [1, 1, 'Cube'],
        [2, 2, 'Lid'],
      ]);
      b.s.pickRow(rowOf('Lid'));
      expect(marked().selected).toEqual([[b.id('Lid 1')], [b.id('Lid 2')]]);
      b.s.hoverRow(rowOf('Cube'));
      expect(marked().preselected).toEqual([[b.id('Cube 1')]]);
    });

    it('a component in the view finds its row; Esc lets go, then closes', () => {
      b.s.startTool('partsList');
      b.s.choose(b.hit('Lid 2', 'top'), false);
      expect(tool()).toMatchObject({ row: rowOf('Lid') });
      expect(b.s.view.get().selected).toEqual([]);
      b.wb.cancel();
      expect(tool()).toMatchObject({ kind: 'partsList', row: null });
      b.wb.cancel();
      expect(tool()).toBeNull();
    });

    it('has the mass of a row only when all of it is known', () => {
      const [cube] = b.s.partsRows();
      if (!cube) throw new Error('no row');
      expect(b.s.massOfRow(cube)).toBeUndefined(); // no material
      const record = b.s.shapes.get({ partId: CUBE, configurationId: null })?.record;
      const mass = record?.bodies[0]?.massProperties;
      if (mass) mass.mass = 0.02;
      expect(b.s.massOfRow(cube)).toBe(0.02);
    });

    it('is saved under the name of the assembly', async () => {
      const files: Blob[] = [];
      const names: string[] = [];
      vi.stubGlobal('URL', { createObjectURL: (f: Blob) => files.push(f), revokeObjectURL() {} });
      const a = { style: {}, click: () => names.push(a.download), remove() {}, download: '' };
      vi.stubGlobal('document', { createElement: () => a, body: { append() {} } });
      try {
        b.s.savePartsList();
      } finally {
        vi.unstubAllGlobals();
        installBrowserGlobals();
      }
      expect(names).toEqual(['Assembly 1 parts list.csv']);
      expect((await files[0]?.text())?.split('\r\n')[2]).toMatch(/^2,2,.*,Lid,,,,,$/);
    });

    it('part number and description of the assembly are one step each', () => {
      b.s.setProperties({ partNumber: 'A-7' });
      b.s.setProperties({ description: 'Box' });
      expect(b.s.assembly?.properties).toEqual({ partNumber: 'A-7', description: 'Box' });
      b.s.setProperties({ partNumber: '' });
      expect(b.s.assembly?.properties).toEqual({ description: 'Box' });
      expect(b.labels().slice(-2)).toEqual(['Set description', 'Set part number']);
    });
  });
});
