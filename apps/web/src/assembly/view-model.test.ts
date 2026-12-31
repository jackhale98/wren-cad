import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installBrowserGlobals } from '../app/testing/bench';
import { hitOfRef, placedBounds, refOfHit } from './geometry';
import { type AssemblyBench, assemblyBench, CUBE, LID } from './testing';
import {
  angleText,
  attentionCount,
  freedomText,
  insertSources,
  lengthText,
  mateNote,
  mateState,
  matesOf,
  mateValues,
  treeInstances,
  treeMates,
} from './view-model';

beforeAll(installBrowserGlobals);
beforeAll(async () => {
  await import('../app/workbench');
}, 60_000);

let b: AssemblyBench;
beforeEach(async () => {
  b = await assemblyBench();
  for (const partId of [CUBE, LID]) await b.s.insert({ kind: 'part', partId });
  await b.s.whenSettled();
  b.s.startTool('fasten');
  b.s.choose(b.hit('Lid 1', 'bottom'), false);
  b.s.choose(b.hit('Cube 1', 'top'), false);
});
afterEach(() => {
  b.wb.autosaver.cancel();
  b.wb.dispose();
});

describe('the tree of an assembly', () => {
  it('says what a component shows only when its name does not', () => {
    b.s.updateInstance([b.id('Lid 1')], { name: 'Cover', hidden: true });
    const { wb, s } = b;
    expect(treeInstances(s, wb.doc)).toEqual([
      { id: b.id('Cube 1'), name: 'Cube 1', kind: 'part', state: 'ok', fixed: true },
      {
        id: b.id('Cover'),
        name: 'Cover',
        kind: 'part',
        state: 'ok',
        source: 'Lid',
        hidden: true,
      },
    ]);
    expect(treeMates(s)).toMatchObject([
      { name: 'Fasten 1', between: 'Cover · Cube 1', state: 'ok' },
    ]);
    expect(matesOf(s, b.id('Cover'))).toHaveLength(1);
  });

  it('counts what needs attention, and a suppressed mate asks for nothing', () => {
    const { wb, s } = b;
    expect(attentionCount(s, wb.doc)).toBe(0);
    const mate = s.assembly?.mates[0];
    if (!mate) throw new Error('no mate');
    // The face the mate is on is gone from the part.
    const lost = { ...mate, b: { ref: { ...mate.b.ref, name: 'gone' } } };
    expect(wb.apply({ kind: 'updateMate', assemblyId: s.id, mate: lost })).toBe(true);
    wb.commit();
    expect(treeMates(s)[0]).toMatchObject({ state: 'attention', message: expect.any(String) });
    expect(matesOf(s, b.id('Lid 1'))[0]).toMatchObject({ attention: true });
    expect(attentionCount(s, wb.doc)).toBe(1);
    s.suppressMate(mate.id, true);
    expect(attentionCount(s, wb.doc)).toBe(0);
    expect(mateState(s, s.assembly?.mates[0] ?? lost)).toEqual({ state: 'ok' });
  });
});

describe('what a mate and a component can still do', () => {
  const first = () => {
    const mate = b.s.assembly?.mates[0];
    if (!mate) throw new Error('no mate');
    return mate;
  };
  const add = (type: 'planar' | 'cylindrical', on: 'top' | 'left') => {
    b.s.startTool(type);
    b.s.choose(b.hit('Lid 1', on === 'top' ? 'bottom' : 'left'), false);
    b.s.choose(b.hit('Cube 1', on), false);
  };

  it('says it in words, for the row, the panel and the assembly', () => {
    const words = (turns: number, slides: number, floating = false) =>
      freedomText({ turns, slides, floating });
    expect(words(0, 0)).toBeNull();
    expect(words(1, 0)).toBe('Can turn about 1 axis');
    expect(words(0, 1)).toBe('Can slide in 1 direction');
    expect(words(1, 2)).toBe('Can turn about 1 axis and slide in 2 directions');
    expect(words(3, 0)).toBe('Can turn any way');
    expect(words(3, 3, true)).toBe('Free to move');
    b.s.setMateType(first().id, 'planar');
    const [cube, lid] = treeInstances(b.s, b.wb.doc);
    expect(cube).not.toHaveProperty('loose'); // it is fixed: that says enough
    expect(lid?.loose).toBe('Can turn about 1 axis and slide in 2 directions');
    expect(b.s.solved.freedom).toBe(3);
  });

  it('a mate has the values of its type, and where it is on what that leaves free', () => {
    expect(mateValues(b.s, first())).toEqual({ flip: true, distance: '', angle: '', free: {} });
    b.s.setMateType(first().id, 'cylindrical');
    expect(mateValues(b.s, first())).toEqual({ flip: true, free: { distance: '0', angle: '0' } });
    b.s.drive(first().id, 'angle', Math.PI / 6);
    b.s.drive(first().id, 'distance', 2.5);
    expect(mateValues(b.s, first()).free).toEqual({ distance: '2.5', angle: '30' });
    b.s.setMateType(first().id, 'ball');
    expect(mateValues(b.s, first())).toEqual({ free: {} });
    expect(angleText(-Math.PI)).toBe('180');
    expect(angleText(-3.0997)).toBe('-177.6');
    expect(angleText((-177.6592 * Math.PI) / 180)).toBe('-177.66');
    expect(angleText(-1e-7)).toBe('0');
  });

  it('one that adds nothing says which mate already does it', () => {
    b.s.setMateType(first().id, 'planar');
    add('planar', 'top');
    const second = b.s.assembly?.mates[1];
    expect(mateNote(b.s, first())).toBeNull();
    expect(second && mateNote(b.s, second)).toBe(
      'It adds nothing: Planar 1 already holds all of this.',
    );
    expect(second && mateState(b.s, second)).toEqual({ state: 'ok' });
  });

  it('a conflict says how far off it is, and with what it disagrees', () => {
    b.s.setMateType(first().id, 'planar');
    add('planar', 'top');
    const second = b.s.assembly?.mates[1];
    b.s.setOffset(second?.id ?? '', 'distance', '4 mm');
    expect(treeMates(b.s)[1]).toMatchObject({
      state: 'attention',
      message:
        'The other mates don’t let its two sides meet (4 mm off). It disagrees with Planar 1',
    });
  });
});

describe('what can be inserted', () => {
  it('the parts and other assemblies with how many are here; never one that contains this', async () => {
    const { wb, s } = b;
    const inner = s.id;
    expect(insertSources(wb.doc, s.assembly as never).map((x) => [x.name, x.count])).toEqual([
      ['Cube', 1],
      ['Lid', 1],
    ]);
    await wb.addAssembly();
    await wb.assembly?.insert({ kind: 'assembly', assemblyId: inner });
    const outer = wb.assembly?.assembly;
    if (!outer) throw new Error('no assembly');
    expect(insertSources(wb.doc, outer).at(-1)).toEqual({
      id: inner,
      kind: 'assembly',
      name: 'Assembly 1',
      count: 1,
    });
    const back = wb.doc.assemblies.find((a) => a.id === inner);
    expect(insertSources(wb.doc, back as never).at(-1)).toMatchObject({
      name: 'Assembly 2',
      unavailable: 'It contains Assembly 1',
    });
  });
});

it('a position is a bare number in the unit of the document', () => {
  expect(lengthText(12.500000001, 'mm')).toBe('12.5');
  expect(lengthText(-1e-9, 'mm')).toBe('0');
  expect(lengthText(25.4, 'in')).toBe('1');
});

describe('names and picks', () => {
  it('go both ways, for the instance that was hit', () => {
    const shape = b.s.shapes.get({ partId: LID, configurationId: null });
    const ref = refOfHit(shape, b.hit('Lid 1', 'left'));
    expect(ref).toEqual({ name: 'left', kind: 'face', path: [b.id('Lid 1')] });
    expect(hitOfRef(shape, ref as never)).toEqual({ bodyId: 'cube', kind: 'face', index: 2 });
    expect(hitOfRef(shape, { name: 'gone', kind: 'face' })).toBeNull();
    const { path: _path, ...noInstance } = b.hit('Lid 1', 'left');
    expect(refOfHit(shape, noInstance)).toBeNull();
  });

  it('a box that is turned is the box around its corners', () => {
    const turned = placedBounds(
      { min: [0, 0, 0], max: [10, 20, 30] },
      { origin: [1, 0, 0], z: [0, 0, 1], x: [0, 1, 0] },
    );
    expect(turned.min.map((v) => v + 0)).toEqual([-19, 0, 0]);
    expect(turned.max).toEqual([1, 10, 30]);
  });
});
