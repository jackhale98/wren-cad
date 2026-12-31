import type { Id, Mate } from '@wren-cad/contracts';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowserGlobals } from '../app/testing/bench';
import { ASSEMBLY_ORIGIN } from './session';
import { type AssemblyBench, assemblyBench, CUBE, cubeRecord, LID } from './testing';
import { attentionCount, mateState, treeInstances } from './view-model';

beforeAll(installBrowserGlobals);
beforeAll(async () => {
  await import('../app/workbench');
}, 60_000);

let b: AssemblyBench;
beforeEach(async () => {
  b = await assemblyBench();
});
afterEach(() => {
  vi.restoreAllMocks();
  b.wb.autosaver.cancel();
  b.wb.dispose();
});

const part = (partId: Id) => ({ kind: 'part' as const, partId });
/** Cube 1 fixed at the origin, Lid 1 and Lid 2 beside it. */
async function three() {
  await b.s.insert(part(CUBE));
  await b.s.insert(part(LID));
  await b.s.insert(part(LID));
  await b.s.whenSettled();
  b.s.endTool();
}
/** Lid 1's edge, which is along x, on the one of Cube 1: a hinge. */
function hinge() {
  b.s.startTool('revolute');
  b.s.choose(b.edge('Lid 1'), false);
  b.s.choose(b.edge('Cube 1'), false);
  return mates()[0]?.id ?? '';
}
/** Lid 1's bottom on Cube 1's top. */
function fasten() {
  b.s.startTool('fasten');
  b.s.choose(b.hit('Lid 1', 'bottom'), false);
  b.s.choose(b.hit('Cube 1', 'top'), false);
}
const mates = () => b.s.assembly?.mates ?? [];
const toast = () => b.wb.ui.get().toast?.text;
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

describe('an open assembly', () => {
  it('takes the place of the part, and gives it back', async () => {
    const { wb } = b;
    expect(wb.part).toBeNull();
    expect(b.s.view.get().tool).toEqual({ kind: 'insert' });
    expect(wb.openPart(LID)).toBe(true);
    expect(wb.assembly).toBeNull();
    expect(wb.openAssemblyId.get()).toBeNull();
    expect(wb.part?.id).toBe(LID);
    await wb.openAssembly(b.s.id);
    expect(wb.assembly?.id).toBe(b.s.id);
    expect(wb.assembly).not.toBe(b.s);
    // Undo of "New assembly": the part that was open is on screen again.
    wb.undo();
    expect(wb.doc.assemblies).toEqual([]);
    expect(wb.assembly).toBeNull();
    expect(wb.part?.id).toBe(LID);
  });

  it('undo and redo of a step in another assembly open that one', async () => {
    const { wb } = b;
    await three();
    wb.openPart(CUBE);
    wb.undo();
    await vi.waitFor(() => expect(wb.assembly?.id).toBe(b.s.id));
    expect(wb.assembly?.assembly?.instances).toHaveLength(2);
  });
});

describe('inserting', () => {
  it('fixes the first at the origin and puts the next ones beside it, one step each', async () => {
    await three();
    const names = b.s.assembly?.instances.map((i) => [i.name, i.fixed ?? false]);
    expect(names).toEqual([
      ['Cube 1', true],
      ['Lid 1', false],
      ['Lid 2', false],
    ]);
    expect(b.at('Cube 1')).toEqual([0, 0, 0]);
    expect(b.at('Lid 1')).toEqual([15, 0, 0]);
    expect(b.at('Lid 2')).toEqual([30, 0, 0]);
    expect(b.s.view.get().selected).toEqual([b.id('Lid 2')]);
    expect(b.labels().slice(1)).toEqual(['Insert Cube 1', 'Insert Lid 1', 'Insert Lid 2']);
  });

  it('draws one shape per part, however many there are of it', async () => {
    await three();
    const shapes = b.view.setShape.mock.calls.filter(([, body]) => body !== null);
    expect(shapes.map(([id]) => id)).toEqual([`${CUBE}|`, `${LID}|`]);
    const last = b.view.setInstances.mock.lastCall?.[0];
    expect(last.map((i: { shape: string }) => i.shape)).toEqual([`${CUBE}|`, `${LID}|`, `${LID}|`]);
    expect(b.view.fitAll).toHaveBeenCalled();
  });

  it('a sub-assembly moves as one, and an assembly never goes into itself', async () => {
    const { wb } = b;
    await three();
    const inner = b.s.id;
    await wb.addAssembly();
    const outer = wb.assembly;
    await outer?.insert({ kind: 'assembly', assemblyId: inner });
    await outer?.whenSettled();
    expect(outer?.assembly?.instances.map((i) => i.name)).toEqual(['Assembly 1 1']);
    expect(outer?.bounds()).toEqual({ min: [0, 0, 0], max: [40, 10, 10] });
    await wb.openAssembly(inner);
    await wb.assembly?.insert({ kind: 'assembly', assemblyId: outer?.id ?? '' });
    expect(wb.assembly?.assembly?.instances).toHaveLength(3);
    expect(toast()).toBeTruthy();
  });
});

describe('fastening', () => {
  it('what the mate can use wins over what it cannot, for the hover as for the click', async () => {
    await three();
    b.s.startTool('fasten');
    b.s.choose(b.hit('Lid 1', 'bottom'), false);
    // An edge of the lid itself is nearer to the pointer than the cube's.
    const own = { ...b.edge('Lid 1'), distancePx: 0 };
    const other = { ...b.edge('Cube 1'), distancePx: 3 };
    expect(b.s.resolve([own, other], 'mouse').best).toBe(other);
    // Nothing of use: what is there is taken, and the click says why not.
    expect(b.s.resolve([own], 'mouse').best).toBe(own);
    b.view.pick.mockReturnValueOnce([own, other]);
    b.s.tap(0, 0, 'mouse', false);
    expect(mates()[0]?.b.ref).toMatchObject({ kind: 'edge', path: [b.id('Cube 1')] });
  });

  it('brings what was picked first to what was picked second', async () => {
    await three();
    fasten();
    expect(mates()).toMatchObject([
      { name: 'Fasten 1', type: 'fasten', flip: true, a: { ref: { name: 'bottom' } } },
    ]);
    expect(b.at('Lid 1')).toEqual([0, 0, 10]);
    expect(b.s.mateResult(mates()[0]?.id ?? '')).toEqual({ state: 'ok' });
    expect(b.s.view.get()).toMatchObject({ tool: null, selected: [], mateId: mates()[0]?.id });
    expect(b.s.labelOf(mates()[0]?.a as never)).toBe('Face of Lid 1');
    // What is stored is where it is, so that an older version of the app shows the same.
    expect(b.s.instance(b.id('Lid 1'))?.placement.origin).toEqual([0, 0, 10]);
    b.wb.undo();
    expect(mates()).toEqual([]);
    expect(b.at('Lid 1')).toEqual([15, 0, 0]);
    expect(b.s.view.get().mateId).toBeNull();
  });

  it('refuses both sides on one component and says so', async () => {
    await three();
    b.s.startTool('fasten');
    b.s.choose(b.hit('Lid 1', 'bottom'), false);
    b.s.choose(b.hit('Lid 1', 'top'), false);
    expect(mates()).toEqual([]);
    expect(toast()).toBe('Pick something on another component');
    expect(b.s.view.get().tool).toMatchObject({ first: { ref: { name: 'bottom' } } });
    expect(b.wb.cancel()).toBe(true); // Esc: the first pick, then the tool
    expect(b.s.view.get().tool).toEqual({ kind: 'mate', type: 'fasten', first: null });
    b.wb.cancel();
    expect(b.s.view.get().tool).toBeNull();
  });

  it('is one step with what is changed on it, until it is done', async () => {
    await three();
    const steps = b.labels();
    fasten();
    const id = mates()[0]?.id ?? '';
    expect(b.at('Lid 1')).toEqual([0, 0, 10]); // it is there at once
    expect(b.s.isMaking(id)).toBe(true);
    expect(b.s.prompt()).toBe('Fasten 1: flip or adjust it. Esc takes it back');
    b.s.setOffset(id, 'distance', '5 mm');
    b.s.flipMate(id);
    b.s.setMateType(id, 'revolute');
    b.s.drive(id, 'angle', 1);
    expect(b.labels()).toEqual([...steps, 'Add Revolute 1']);
    // Esc takes all of it back, and nothing of it can be redone.
    expect(b.wb.cancel()).toBe(true);
    expect(mates()).toEqual([]);
    expect(b.at('Lid 1')).toEqual([15, 0, 0]);
    expect(b.labels()).toEqual(steps);
    expect(b.wb.store.canRedo()).toBe(false);
    expect(b.s.view.get()).toMatchObject({ mateId: null, making: null, tool: null });
    expect(b.s.prompt()).toBeNull();
  });

  it('is kept by Done, by another selection and by the next edit', async () => {
    await three();
    const made = () => b.s.view.get().making !== null;
    fasten();
    expect(b.s.keepNew()).toBe(true);
    expect(b.s.view.get()).toMatchObject({ mateId: null, making: null });
    expect(b.s.keepNew()).toBe(false);
    expect(mates()).toHaveLength(1);
    // Looked at again it is a mate like any other: Esc only lets go of it.
    b.s.selectMate(mates()[0]?.id ?? '');
    expect(made()).toBe(false);
    b.wb.cancel();
    expect(mates()).toHaveLength(1);

    b.wb.undo();
    fasten();
    b.s.select([b.id('Cube 1')]);
    expect(made()).toBe(false);
    b.wb.undo();
    fasten();
    const steps = b.labels().length;
    b.s.rename(b.id('Lid 2'), 'Other');
    expect(made()).toBe(false);
    expect(b.labels()).toHaveLength(steps + 1);
    b.wb.cancel();
    expect(mates()).toHaveLength(1);
    b.wb.undo();
    b.wb.undo();
    fasten();
    b.wb.undo();
    expect(b.s.view.get()).toMatchObject({ mateId: null, making: null });
    b.wb.redo();
    expect(mates()).toHaveLength(1);
    expect(made()).toBe(false);
  });

  it('picking a side again while it is made: Esc ends the pick first', async () => {
    await three();
    fasten();
    const id = mates()[0]?.id ?? '';
    b.s.repick(id, 'b');
    b.wb.cancel();
    expect(mates()).toHaveLength(1);
    expect(b.s.isMaking(id)).toBe(true);
    b.wb.cancel();
    expect(mates()).toEqual([]);
  });

  it('distance, angle and flip change where it is, one step each', async () => {
    await three();
    fasten();
    const id = mates()[0]?.id ?? '';
    b.s.keepNew();
    b.s.setOffset(id, 'distance', '5 mm');
    expect(b.at('Lid 1')?.[2]).toBeCloseTo(15, 9);
    b.s.setOffset(id, 'distance', '');
    expect(mates()[0]).not.toHaveProperty('offset');
    expect(b.at('Lid 1')?.[2]).toBeCloseTo(10, 9);
    b.s.flipMate(id);
    expect(mates()[0]).not.toHaveProperty('flip');
    expect(b.at('Lid 1')?.[2]).toBeCloseTo(10, 9);
    expect(b.s.bounds(new Set([b.id('Lid 1')]))?.min[2]).toBeCloseTo(0, 9); // upside down, inside
    expect(b.labels().at(-1)).toBe('Flip Fasten 1');
  });

  it('a side can be picked again, or be the assembly itself', async () => {
    await three();
    fasten();
    const id = mates()[0]?.id ?? '';
    b.s.repick(id, 'b');
    b.s.choose(b.hit('Lid 2', 'top'), false);
    expect(mates()[0]?.b.ref.path).toEqual([b.id('Lid 2')]);
    expect(b.at('Lid 1')).toEqual([30, 0, 10]);
    expect(b.s.heldBy(b.id('Lid 1'))).toBeNull();
    b.s.updateInstance([b.id('Lid 2')], { fixed: true });
    expect(b.s.heldBy(b.id('Lid 1'))).toBe('It is held by Lid 2, which is fixed in place');
    b.s.repick(id, 'b');
    b.s.takeSide(ASSEMBLY_ORIGIN);
    expect(b.s.labelOf(mates()[0]?.b as never)).toBe('Origin');
    expect(b.s.heldBy(b.id('Lid 1'))).toBe('It is fastened to the assembly’s origin');
  });

  it('a component stays where it is seen when its mate is suppressed or deleted', async () => {
    await three();
    fasten();
    const id = mates()[0]?.id ?? '';
    b.s.suppressMate(id, true);
    expect(b.at('Lid 1')).toEqual([0, 0, 10]);
    b.s.moveTo(b.id('Lid 1'), 0, 50);
    expect(b.at('Lid 1')).toEqual([50, 0, 10]);
    b.s.suppressMate(id, false);
    expect(b.at('Lid 1')).toEqual([0, 0, 10]);
    b.s.deleteSelected();
    expect(mates()).toEqual([]);
    expect(b.at('Lid 1')).toEqual([0, 0, 10]);
  });
});

describe('mates that leave a motion', () => {
  it('a hinge: what was picked first goes there, and can still turn', async () => {
    await three();
    const id = hinge();
    b.s.keepNew();
    expect(mates()).toMatchObject([{ name: 'Revolute 1', type: 'revolute' }]);
    expect(b.at('Lid 1')).toEqual([0, 0, 0]);
    const lid = b.id('Lid 1');
    expect(b.s.solved.freedomOf(lid)).toEqual({ turns: 1, slides: 0, floating: false });
    expect(b.s.heldBy(lid)).toBeNull();
    // A value moves it there, as one step, and is not something the mate holds.
    b.s.drive(id, 'angle', Math.PI / 2);
    expect(b.s.instance(lid)?.placement.z[1]).toBeCloseTo(-1, 9);
    expect(mates()[0]).not.toHaveProperty('offset');
    expect(b.s.solved.measure(id).angle).toBeCloseTo(Math.PI / 2, 9);
    b.wb.undo();
    expect(b.s.solved.measure(id).angle).toBeCloseTo(0, 9);
  });

  it('a drag turns it, and leaves it where it was let go', async () => {
    await three();
    const id = hinge();
    const lid = b.id('Lid 1');
    // Held at (5, 10, 0), seen from the end of the x axis: up on the screen is z.
    b.view.pick.mockReturnValue([{ ...b.hit('Lid 1', 'back'), point: [5, 10, 0] }]);
    b.view.getCameraState.mockReturnValue({ position: [100, 0, 0], target: [0, 0, 0] });
    const steps = b.labels().length;
    b.s.press(pointer(0, 0));
    b.s.move(pointer(-10, -10));
    expect(b.s.dragging).toBe(true);
    expect(b.view.placeInstances.mock.lastCall?.[0]).toHaveLength(1);
    b.s.release(pointer(-10, -10));
    expect(b.labels()).toHaveLength(steps + 1);
    expect(b.s.solved.measure(id).angle).toBeCloseTo(Math.PI / 2, 3);
    expect(b.s.solved.frames.get(lid)).toBe(b.s.instance(lid)?.placement);
  });

  it('what the mates do not allow is refused with a reason, and nothing moves', async () => {
    await three();
    hinge();
    const steps = b.labels().length;
    b.s.moveTo(b.id('Lid 1'), 0, 5);
    expect(toast()).toBe('The mates don’t let it go there');
    expect(b.labels()).toHaveLength(steps);
    b.s.startTool('planar');
    b.s.choose(b.hit('Lid 1', 'left'), false);
    b.s.choose(b.hit('Cube 1', 'right'), false);
    expect(mates()).toHaveLength(1);
    expect(toast()).toBe('The other mates don’t let its two sides meet');
  });

  it('changing the type keeps the place, the picks and what the new type can hold', async () => {
    await three();
    fasten();
    const id = mates()[0]?.id ?? '';
    b.s.keepNew();
    b.s.setOffset(id, 'distance', '5 mm');
    b.s.setMateType(id, 'planar');
    expect(mates()[0]).toMatchObject({
      name: 'Planar 1',
      type: 'planar',
      flip: true,
      offset: { distance: '5 mm' },
    });
    expect(b.labels().at(-1)).toBe('Change Fasten 1 to Planar');
    expect(b.at('Lid 1')).toEqual([0, 0, 15]);
    b.s.drive(id, 'angle', (100 * Math.PI) / 180);
    b.s.renameMate(id, 'Table');
    b.s.setMateType(id, 'ball');
    expect(mates()[0]).not.toHaveProperty('flip');
    expect(mates()[0]).not.toHaveProperty('offset');
    b.s.flipMate(id);
    expect(mates()[0]).not.toHaveProperty('flip');
    expect(mates()[0]?.name).toBe('Table');
  });

  it('back to one that holds the turn, it takes the nearest quarter', async () => {
    await three();
    const id = hinge();
    b.s.drive(id, 'angle', (100 * Math.PI) / 180);
    b.s.setMateType(id, 'fasten');
    expect(mates()[0]).toMatchObject({ name: 'Fasten 1', offset: { angle: '90 deg' } });
    expect(b.s.instance(b.id('Lid 1'))?.placement.z[1]).toBeCloseTo(-1, 9);
  });

  it('R starts it again, Esc takes back the first pick and then the tool', async () => {
    await three();
    b.s.startTool('ball');
    expect(b.s.prompt()).toBe(
      'Pick the ball, round edge or vertex that the component swivels about',
    );
    expect(b.s.lastToolLabel()).toBe('Ball');
    b.s.choose(b.edge('Lid 1'), false);
    expect(b.s.prompt()).toBe('Pick the point it swivels on');
    b.wb.cancel();
    expect(b.s.view.get().tool).toEqual({ kind: 'mate', type: 'ball', first: null });
    b.wb.cancel();
    b.s.repeat();
    expect(b.s.view.get().tool).toMatchObject({ type: 'ball' });
  });
});

describe('moving', () => {
  const drag = (from: [number, number], to: [number, number], more = {}) => {
    b.s.press(pointer(...from, more));
    b.s.move(pointer(...to, more));
  };

  it('a drag moves the component and what is fastened to it, as one step', async () => {
    await three();
    b.s.updateInstance([b.id('Cube 1')], { fixed: false });
    fasten();
    b.view.pick.mockReturnValue([b.hit('Lid 1', 'top')]);
    const steps = b.labels().length;
    drag([0, 0], [20, -7]);
    expect(b.s.dragging).toBe(true);
    expect(b.view.placeInstances.mock.lastCall?.[0]).toMatchObject([
      { path: [b.id('Cube 1')], placement: { origin: [20, 7, 0] } },
      { path: [b.id('Lid 1')], placement: { origin: [20, 7, 10] } },
    ]);
    expect(b.labels()).toHaveLength(steps); // nothing is stored while it moves
    expect(b.s.release(pointer(20, -7))).toBe(true);
    expect(b.at('Lid 1')).toEqual([20, 7, 10]);
    expect(b.at('Cube 1')).toEqual([20, 7, 0]);
    expect(b.labels()).toHaveLength(steps + 1);
    b.wb.undo();
    expect(b.at('Cube 1')).toEqual([0, 0, 0]);
  });

  it('a press that stays is a click, Esc puts it back, a fixed one says why it stays', async () => {
    await three();
    b.view.pick.mockReturnValue([b.hit('Lid 1', 'top')]);
    drag([0, 0], [3, 0]);
    expect(b.s.release(pointer(3, 0))).toBe(false);
    drag([0, 0], [30, 0]);
    b.wb.cancel();
    expect(b.s.dragging).toBe(false);
    expect(b.at('Lid 1')).toEqual([15, 0, 0]);
    expect(b.view.placeInstances.mock.lastCall?.[0][0].placement.origin).toEqual([15, 0, 0]);
    b.view.pick.mockReturnValue([b.hit('Cube 1', 'top')]);
    drag([0, 0], [30, 0]);
    expect(b.s.dragging).toBe(false);
    expect(toast()).toBe('Cube 1 is fixed in place');
  });

  it('a finger drags only what is selected; another one is the camera’s', async () => {
    await three();
    b.s.select([]);
    b.view.pick.mockReturnValue([b.hit('Lid 1', 'top')]);
    const touch = { pointerType: 'touch' };
    expect(b.s.press(pointer(0, 0, touch))).toBe(false);
    b.s.select([b.id('Lid 1')]);
    drag([0, 0], [30, 0], touch);
    expect(b.s.dragging).toBe(true);
    b.s.dropDrag();
    expect(b.s.dragging).toBe(false);
    expect(b.at('Lid 1')).toEqual([15, 0, 0]);
  });

  it('typed positions and turns; the group goes along', async () => {
    await three();
    b.s.moveTo(b.id('Lid 1'), 2, 12.5);
    expect(b.at('Lid 1')).toEqual([15, 0, 12.5]);
    b.s.turn(b.id('Lid 1'), 2, Math.PI / 2);
    expect(b.at('Lid 1')).toEqual([15, 0, 12.5]);
    const box = b.s.bounds(new Set([b.id('Lid 1')]));
    expect(box?.min[0]).toBeCloseTo(5, 9);
    expect(box?.max[1]).toBeCloseTo(10, 9);
    b.s.moveTo(b.id('Cube 1'), 0, 4);
    expect(b.at('Cube 1')).toEqual([0, 0, 0]);
    expect(toast()).toBe('Cube 1 is fixed in place');
  });
});

describe('selecting', () => {
  it('a component by its face; Ctrl adds, the same again takes away', async () => {
    await three();
    b.s.select([]);
    b.s.choose(b.hit('Lid 1', 'top'), false);
    b.s.choose(b.hit('Cube 1', 'left'), true);
    expect(b.s.view.get().selected).toEqual([b.id('Lid 1'), b.id('Cube 1')]);
    b.s.choose(b.hit('Lid 1', 'left'), true);
    expect(b.s.view.get().selected).toEqual([b.id('Cube 1')]);
    b.s.choose(null, false);
    expect(b.s.view.get().selected).toEqual([]);
  });

  it('a window box takes what is inside it, a crossing one what it touches', async () => {
    await three();
    const none = { shiftKey: false, ctrlKey: false, metaKey: false };
    b.s.box({ x0: -1, y0: -11, x1: 26, y1: 1, mode: 'window' }, none);
    expect(b.s.view.get().selected).toEqual([b.id('Cube 1'), b.id('Lid 1')]);
    b.view.pickRect.mockReturnValue([b.hit('Lid 1', 'top'), b.hit('Lid 2', 'top')]);
    b.s.box({ x0: 0, y0: 0, x1: 1, y1: 1, mode: 'crossing' }, { ...none, ctrlKey: true });
    expect(b.s.view.get().selected).toEqual([b.id('Cube 1'), b.id('Lid 2')]);
  });

  it('deleting takes the mates along, and undo brings all of it back', async () => {
    await three();
    fasten();
    b.s.select([b.id('Cube 1')]);
    b.s.deleteSelected();
    expect(b.s.assembly?.instances.map((i) => i.name)).toEqual(['Lid 1', 'Lid 2']);
    expect(mates()).toEqual([]);
    expect(b.at('Lid 1')).toEqual([0, 0, 10]);
    expect(b.s.view.get().selected).toEqual([]);
    b.wb.undo();
    expect(mates()).toHaveLength(1);
    expect(b.s.assembly?.instances).toHaveLength(3);
  });
});

describe('what needs attention', () => {
  it('a part that changed keeps its last shape and place until the new one is built', async () => {
    const { wb } = b;
    await three();
    fasten();
    const boot = vi.spyOn(wb, 'ensureKernel');
    const cleared = () => b.view.setShape.mock.calls.filter(([, body]) => body === null);
    const feature = { ...wb.doc.parts[1]?.features[0], dx: '12 mm' } as never;
    expect(wb.apply({ kind: 'updateFeature', partId: LID, featureId: 'XL', feature })).toBe(true);
    wb.commit();
    expect(b.s.status(b.id('Lid 1')).state).not.toBe('attention');
    expect(b.s.mateResult(mates()[0]?.id ?? '').state).toBe('pending');
    expect(b.at('Lid 1')).toEqual([0, 0, 10]);
    expect(cleared()).toEqual([]);
    await vi.waitFor(() => expect(boot).toHaveBeenCalled());
    // This bench has no kernel: the part says that it could not be built.
    await b.s.whenSettled();
    expect(b.s.status(b.id('Lid 1'))).toMatchObject({ state: 'attention' });
    expect(cleared()).toHaveLength(1);
    // Built elsewhere meanwhile (the part was opened): there again after "Try again".
    wb.undo();
    await b.s.whenSettled();
    expect(b.s.status(b.id('Lid 1'))).toEqual({ state: 'ok' });
    expect(b.s.mateResult(mates()[0]?.id ?? '')).toEqual({ state: 'ok' });
  });

  it('a configuration that was deleted is not replaced by another one', async () => {
    const { wb } = b;
    await three();
    const configuration = { id: 'TALL', name: 'Tall' };
    wb.apply({ kind: 'addConfiguration', partId: LID, configuration });
    const tall = { ...cubeRecord(wb.doc, LID) };
    wb.records.add(wb.doc, LID, 'TALL', tall);
    b.s.updateInstance([b.id('Lid 1')], { configurationId: 'TALL' });
    await b.s.whenSettled();
    expect(b.s.status(b.id('Lid 1'))).toEqual({ state: 'ok' });
    wb.apply({ kind: 'removeConfiguration', partId: LID, configurationId: 'TALL' });
    wb.commit();
    expect(b.s.status(b.id('Lid 1'))).toMatchObject({ state: 'attention' });
    b.s.updateInstance([b.id('Lid 1')], { configurationId: undefined });
    await b.s.whenSettled();
    expect(b.s.status(b.id('Lid 1'))).toEqual({ state: 'ok' });
    expect(b.s.instance(b.id('Lid 1'))).not.toHaveProperty('configurationId');
  });
});

describe('a part that changes', () => {
  const stored = (name: string) => b.wb.doc.assemblies[0]?.instances.find((i) => i.name === name);

  it('moves what is mated to it, and the new place is part of that change', async () => {
    await three();
    fasten();
    const steps = b.labels();
    await b.reshape(CUBE, { height: 20 });
    expect(b.at('Lid 1')).toEqual([0, 0, 20]);
    expect(stored('Lid 1')?.placement.origin).toEqual([0, 0, 20]);
    expect(b.labels()).toEqual([...steps, 'Edit XC']);
    b.wb.undo();
    await b.s.whenSettled();
    expect(stored('Lid 1')?.placement.origin).toEqual([0, 0, 10]);
    b.wb.redo();
    await b.s.whenSettled();
    expect(stored('Lid 1')?.placement.origin).toEqual([0, 0, 20]);
    expect(b.labels()).toEqual([...steps, 'Edit XC']);
  });

  it('leaves everything where it is when a mate loses its face', async () => {
    await three();
    fasten();
    await b.reshape(CUBE, { height: 20 });
    await b.reshape(CUBE, { height: 20, lost: 'top' });
    expect(b.s.mateResult(mates()[0]?.id ?? '').state).toBe('unresolved');
    expect(b.at('Lid 1')).toEqual([0, 0, 20]);
    expect(b.s.instance(b.id('Lid 2'))?.placement.origin).toEqual([30, 0, 0]);
  });

  it('also when the project was only just opened: that is no change until there is one', async () => {
    const { wb } = b;
    await three();
    fasten();
    await b.reshape(CUBE, { height: 20 });
    // As an older version left it: the part has changed, the lid is stored where it was before.
    const old = structuredClone(wb.doc);
    const lid = old.assemblies[0]?.instances.find((i) => i.name === 'Lid 1');
    if (lid) lid.placement = { ...lid.placement, origin: [0, 0, 10] };
    expect(wb.store.load(old).ok).toBe(true);
    wb.autosaver.cancel();
    await wb.openAssembly(old.assemblies[0]?.id ?? '');
    b.s = wb.assembly ?? b.s;
    await b.s.whenSettled();
    const { doc } = wb;
    expect(b.at('Lid 1')).toEqual([0, 0, 20]);
    expect(stored('Lid 1')?.placement.origin).toEqual([0, 0, 10]);
    expect(b.labels()).toEqual([]);
    expect(wb.autosaver.pending).toBe(false);
    // The first change takes it along, wherever it is made from.
    expect(wb.openPart(CUBE)).toBe(true);
    await b.reshape(CUBE, { height: 20, lost: 'top' });
    expect(stored('Lid 1')?.placement.origin).toEqual([0, 0, 20]);
    expect(b.labels()).toEqual(['Edit XC']);
    wb.undo();
    expect(wb.doc.assemblies).toEqual(doc.assemblies);
    expect(wb.assembly).toBeNull(); // the step was about the part, which is open
  });

  it('writes nothing while a part it needs cannot be built', async () => {
    const { wb } = b;
    await three();
    fasten();
    const { assemblies } = wb.doc;
    const feature = { ...wb.doc.parts[0]?.features[0], dz: '20 mm' } as never;
    wb.apply({ kind: 'updateFeature', partId: CUBE, featureId: 'XC', feature });
    await b.s.whenSettled(); // this bench has no kernel
    expect(b.s.status(b.id('Cube 1')).state).toBe('attention');
    expect(wb.doc.assemblies).toBe(assemblies);
    expect(b.at('Lid 1')).toEqual([0, 0, 10]);
  });
});

describe('a part with errors', () => {
  it('is said on the component, on the mate that lost its face, and at the mass', async () => {
    await three();
    fasten();
    const broken = [{ featureId: 'XC', state: 'error' as const }];
    await b.reshape(CUBE, { lost: 'top', broken });
    const { doc } = b.wb;
    const [cube, lid] = treeInstances(b.s, doc);
    expect(cube).toMatchObject({ state: 'attention', message: 'XC in Cube failed' });
    expect(lid).toMatchObject({ state: 'ok' });
    const mate = mates()[0] as Mate;
    expect(mateState(b.s, mate)).toMatchObject({
      state: 'attention',
      message: '‘Cube 1’ no longer has the face it uses. XC in Cube failed',
    });
    expect(attentionCount(b.s, doc)).toBe(2);
    expect(b.s.weight()).toMatchObject({ broken: ['Cube'], unknown: [] });
    b.s.openFeature('XC');
    expect(b.wb.assembly).toBeNull();
    expect(b.wb.part?.id).toBe(CUBE);
    expect(b.wb.ui.get().featureId).toBe('XC');
  });
});
