import type { Frame, Id, Mate, Vec3, WrenDoc } from '@wren-cad/contracts';
import { newPart } from '@wren-cad/document';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installBrowserGlobals } from '../app/testing/bench';
import { partKey } from '../doc/part-record';
import { negated } from './repeat';
import { type AssemblyBench, assemblyBench, box, CUBE } from './testing';
import { type HoleSpec, plate } from './testing-holes';

const [PLATE, SCREW] = ['PLATE', 'SCREW'];
/** Its rim is at z = 10, its head above; it goes down into the hole. */
const PIN: HoleSpec = { at: [0, 0], z: [10, 0], solid: true, ends: ['out', 'in'] };

beforeAll(installBrowserGlobals);
beforeAll(async () => {
  await import('../app/workbench');
}, 60_000);

let b: AssemblyBench;
beforeEach(async () => {
  b = await assemblyBench();
});
afterEach(() => {
  b.wb.autosaver.cancel();
  b.wb.dispose();
});

/** A plate with these holes and a screw in the first one, by its rim. */
async function screwed(holes: readonly HoleSpec[], change: Partial<Mate> = {}, turned = false) {
  const { wb, s } = b;
  const parts = [
    ...wb.doc.parts,
    { ...newPart('Plate'), id: PLATE, features: [box('XP')], rollbackIndex: 1 },
    { ...newPart('Screw'), id: SCREW, features: [box('XS')], rollbackIndex: 1 },
  ];
  wb.store.load({ ...wb.doc, parts } as WrenDoc);
  const add = (id: Id, holes: readonly HoleSpec[]) =>
    wb.records.add(wb.doc, id, null, { ...plate(holes), key: partKey(wb.doc, id) ?? '' });
  add(PLATE, holes);
  add(SCREW, [PIN]);
  await wb.openAssembly(wb.doc.assemblies[0]?.id as Id);
  const session = wb.assembly ?? s;
  await session.insert({ kind: 'part', partId: PLATE });
  await session.insert({ kind: 'part', partId: SCREW });
  await session.whenSettled();
  const id = (name: string) => session.assembly?.instances.find((i) => i.name === name)?.id as Id;
  const side = (name: string) => ({
    ref: { kind: 'edge' as const, name: 'H0.rim', path: [id(name)] },
  });
  const mate: Mate = {
    id: '00MATE', // mates are kept in the order of their ids
    name: 'Fasten 1',
    type: 'fasten',
    a: side(turned ? 'Plate 1' : 'Screw 1'),
    b: side(turned ? 'Screw 1' : 'Plate 1'),
    ...change,
  };
  session.edit([{ kind: 'addMate', assemblyId: session.id, mate }]);
  const frame = (name: string) => session.solved.frames.get(id(name)) as Frame;
  const names = () => session.assembly?.instances.map((i) => i.name) ?? [];
  const steps = () => wb.store.history().past.length;
  return { s: session, id, frame, names, steps };
}

const near = (v: readonly number[] | undefined) =>
  (v ?? []).map((n) => Math.round(n * 1e6) / 1e6 + 0);

describe('repeat a component on the other holes', () => {
  const HOLES: HoleSpec[] = [
    { at: [0, 0] },
    { at: [20, 0] },
    { at: [40, 0], z: [7, 0] }, // its own flat face, lower down
    { at: [0, 30] },
    { at: [60, 0], radius: 4 },
  ];

  it('those on the same face are chosen; a click toggles one, and it is one step', async () => {
    const { s, id, frame, names, steps } = await screwed(HOLES);
    expect(s.repeater.mateOf(id('Screw 1'))?.mate.name).toBe('Fasten 1');
    expect(s.repeater.mateOf(id('Plate 1'))).toBeNull(); // the screw has one rim
    const before = steps();
    s.select([id('Screw 1')]);
    s.repeater.start(id('Screw 1'));
    expect(s.repeater.target).toBe('Plate 1');
    const holes = () => s.repeater.spots().map((h) => [h.label, h.near]);
    expect(holes()).toEqual([
      ['Hole 1', true],
      ['Hole 2', true],
      ['Hole 3', false],
    ]);
    expect(s.repeater.chosen().map((h) => h.name)).toEqual(['H1.rim', 'H3.rim']);
    expect(s.prompt()).toBe('Click a hole to add it or leave it out');
    // Drawn, and nothing of them in the document.
    const drawn = () =>
      b.view.setInstances.mock.lastCall?.[0].map((i: { path: Id[] }) => i.path[0]);
    expect(drawn()?.slice(2)).toEqual(['copy:H1.rim', 'copy:H3.rim']);
    expect(steps()).toBe(before);

    // Seen from above: 1 mm is 1 px, and y goes down.
    s.tap(1, -31, 'mouse', false);
    s.tap(41, 1, 'mouse', false);
    s.tap(200, 200, 'mouse', false);
    expect(drawn()?.slice(2)).toEqual(['copy:H1.rim', 'copy:H2.rim']);

    expect(s.confirm()).toBe(true);
    expect(names()).toEqual(['Plate 1', 'Screw 1', 'Screw 2', 'Screw 3']);
    expect(s.assembly?.mates.map((m) => [m.name, s.mateResult(m.id).state])).toEqual([
      ['Fasten 1', 'ok'],
      ['Fasten 2', 'ok'],
      ['Fasten 3', 'ok'],
    ]);
    const home = frame('Screw 1');
    expect(near(frame('Screw 2').origin)).toEqual(near([20, 0, home.origin[2]]));
    expect(near(frame('Screw 3').origin)).toEqual(near([40, 0, home.origin[2] - 3]));
    expect(s.view.get().selected).toEqual([id('Screw 2'), id('Screw 3')]);
    expect(steps()).toBe(before + 1);
    expect(b.labels().at(-1)).toBe('Repeat Screw 1 on 2 holes');
    expect(drawn()).toHaveLength(4);
    b.wb.undo();
    expect(names()).toEqual(['Plate 1', 'Screw 1']);
  });

  it('offers a hole only while it is free, and says so when none is', async () => {
    const { s, id } = await screwed(HOLES.slice(0, 2));
    s.repeater.start(id('Screw 1'));
    s.repeater.place();
    expect(b.labels().at(-1)).toBe('Repeat Screw 1 on another hole');
    s.repeater.start(id('Screw 2'));
    expect(s.view.get().tool).toBeNull();
    expect(b.wb.ui.get().toast?.text).toBe(
      'There is no other free hole like the one Screw 2 is in',
    );
  });

  it('a copy does not take over the description of the hole of the original', async () => {
    const { s, id } = await screwed(HOLES.slice(0, 2));
    const [mate] = s.assembly?.mates ?? [];
    if (!mate) throw new Error('no mate');
    const ref = { ...mate.b.ref, fingerprint: { centroid: [0, 0, 10] as Vec3 } };
    s.edit([{ kind: 'updateMate', assemblyId: s.id, mate: { ...mate, b: { ref } } }]);
    s.repeater.start(id('Screw 1'));
    s.repeater.place();
    expect(s.assembly?.mates.map((m) => m.b.ref.fingerprint)).toEqual([ref.fingerprint, undefined]);
  });

  it('Esc leaves everything as it was', async () => {
    const { s, id, names, steps } = await screwed(HOLES);
    const before = steps();
    s.repeater.start(id('Screw 1'));
    expect(s.cancel()).toBe(true);
    expect(s.view.get()).toMatchObject({ tool: null, selected: [id('Screw 1')] });
    expect(b.view.setInstances.mock.lastCall?.[0]).toHaveLength(2);
    expect([names().length, steps()]).toEqual([2, before]);
  });

  it('all, none, and Done with none', async () => {
    const { s, id, names } = await screwed(HOLES);
    s.repeater.start(id('Screw 1'));
    s.repeater.setAll(true);
    expect(s.repeater.chosen()).toHaveLength(3);
    s.repeater.setAll(false);
    s.confirm();
    expect(s.view.get().tool).toBeNull();
    expect(names()).toHaveLength(2);
  });

  // The kernel may turn the circle of one hole over: a copy still goes in like the first one.
  const offset = { distance: '2 mm', angle: '30 deg' };
  const cases: [string, Partial<Mate>, boolean][] = [
    ['as it is', {}, false],
    ['flipped', { flip: true }, false],
    ['with a distance and an angle', { offset }, false],
    [
      'with expressions',
      { flip: true, offset: { distance: '1 mm + 1 mm', angle: '15 deg * 2' } },
      false,
    ],
    ['with the hole picked first', { offset }, true],
    ['with the hole picked first, flipped', { flip: true, offset }, true],
  ];
  it.each(cases)(
    'on a hole that the kernel has the other way round: %s',
    async (_, change, turned) => {
      const { s, id, frame } = await screwed(
        [{ at: [0, 0] }, { at: [20, 0], against: true }],
        change,
        turned,
      );
      s.repeater.start(id('Screw 1'));
      s.repeater.place();
      const [one, two] = [frame('Screw 1'), frame('Screw 2')];
      expect(
        s.assembly?.mates.map((m) => s.mateResult(m.id).reason ?? s.mateResult(m.id).state),
      ).toEqual(['ok', 'ok']);
      expect(near(two.origin)).toEqual(near([one.origin[0] + 20, one.origin[1], one.origin[2]]));
      expect([near(two.z), near(two.x)]).toEqual([near(one.z), near(one.x)]);
      // Where the mate puts it, and not only where it was drawn.
      const mate = s.assembly?.mates[1] as Mate;
      b.wb.apply({
        kind: 'placeInstances',
        assemblyId: s.id,
        poses: { [id('Screw 2')]: { origin: [99, 99, 99], z: [1, 0, 0], x: [0, 1, 0] } },
      });
      expect(s.mateResult(mate.id).state).toBe('ok');
      expect(near(frame('Screw 2').origin)).toEqual(near(two.origin));
      expect([near(frame('Screw 2').z), near(frame('Screw 2').x)]).toEqual([
        near(two.z),
        near(two.x),
      ]);
    },
  );

  it('changes the sign of a value and leaves an expression in one piece', () => {
    expect(['2 mm', '-2.5', '0', 'a + 1', '-a'].map(negated)).toEqual([
      '-2 mm',
      '2.5',
      '0',
      '-(a + 1)',
      '-(-a)',
    ]);
  });
});

describe('duplicate', () => {
  it('puts copies beside everything, with the mates between them, in one step', async () => {
    const { s } = b;
    for (let i = 0; i < 3; i++) await s.insert({ kind: 'part', partId: CUBE });
    await s.whenSettled();
    const place = (name: string, face: 'top' | 'bottom') => s.takeSide(refOf(name, face));
    const refOf = (name: string, face: string) => ({
      ref: { kind: 'face' as const, name: face, path: [b.id(name)] },
    });
    const fasten = (from: string, to: string) => {
      s.startTool('fasten');
      place(from, 'bottom');
      place(to, 'top');
      s.keepNew();
    };
    fasten('Cube 2', 'Cube 1');
    fasten('Cube 3', 'Cube 2');
    const steps = b.labels().length;
    s.duplicate([b.id('Cube 2'), b.id('Cube 3')]);
    expect(b.labels().slice(steps)).toEqual(['Duplicate 2 components']);
    expect(s.assembly?.instances.map((i) => i.name)).toEqual([
      'Cube 1',
      'Cube 2',
      'Cube 3',
      'Cube 4',
      'Cube 5',
    ]);
    // Only the mate between the two; the copies are free to be put somewhere.
    expect(s.assembly?.mates.map((m) => m.name)).toEqual(['Fasten 1', 'Fasten 2', 'Fasten 3']);
    const by = (b.at('Cube 4')?.[0] ?? 0) - (b.at('Cube 2')?.[0] ?? 0);
    expect(by).toBeGreaterThan(10);
    expect(b.at('Cube 5')?.map((v, k) => v - (b.at('Cube 3')?.[k] ?? 0))).toEqual([by, 0, 0]);
    expect(s.view.get().selected).toEqual([b.id('Cube 4'), b.id('Cube 5')]);
  });

  it('a copy of a fixed or hidden component is neither', async () => {
    const { s } = b;
    await s.insert({ kind: 'part', partId: CUBE });
    await s.whenSettled();
    s.updateInstance([b.id('Cube 1')], { hidden: true, color: '#ff0000' });
    s.duplicate([b.id('Cube 1')]);
    const copy = s.instance(b.id('Cube 2'));
    expect(copy).toMatchObject({ color: '#ff0000' });
    expect([copy?.fixed, copy?.hidden]).toEqual([undefined, undefined]);
    expect(b.labels().at(-1)).toBe('Duplicate Cube 1');
  });
});
