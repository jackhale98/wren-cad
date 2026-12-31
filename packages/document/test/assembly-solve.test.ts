// SPDX-License-Identifier: GPL-3.0-or-later
import type { Id, Mate, WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  AssemblySolver,
  composeFrames,
  easiestFit,
  effectiveAssembly,
  type GeometryOf,
  IDENTITY_FRAME,
  mateTarget,
  nextInstanceName,
  nextMateName,
} from '../src';
import { assembly, at, CUBE, cubes, expectFrame, fasten, on, type Put } from './cubes';
import { ASM, req, sampleDoc } from './fixtures';

const solved = (doc: WrenDoc, geometry = cubes) => new AssemblySolver(doc, geometry).solve('A');
const states = (doc: WrenDoc, geometry = cubes) =>
  Object.fromEntries([...solved(doc, geometry).mates].map(([id, r]) => [id, r.state]));

describe('fastened instances', () => {
  it('stay where they are stored without mates', () => {
    const far = at([7, 8, 9], [1, 0, 0], [0, 1, 0]);
    const s = solved(
      assembly([
        ['a', far],
        ['b', at([50, 0, 0])],
      ]),
    );
    expect(s.frames.get('a')).toBe(far);
    expect([...s.groupOf('a').members]).toEqual(['a']);
    expect(s.groupOf('a').fixed).toBe(false);
  });

  it('touch: the face of one lies on the face of the other', () => {
    const doc = assembly(
      [
        ['base', IDENTITY_FRAME, { fixed: true }],
        ['lid', at([50, 0, 0])],
      ],
      [fasten('m', on('bottom', 'lid'), on('top', 'base'))],
    );
    const s = solved(doc);
    expectFrame(s.frames.get('lid'), at([0, 0, 10]));
    expect(s.mates.get('m')).toEqual({ state: 'ok' });
    expect([...s.groupOf('lid').members].sort()).toEqual(['base', 'lid']);
    expect(s.groupOf('lid').fixed).toBe(true);
  });

  it('take an offset along and about the axis, with parameters', () => {
    const doc = assembly(
      [
        ['base', IDENTITY_FRAME, { fixed: true }],
        ['lid', at([50, 0, 0])],
      ],
      [
        fasten('m', on('bottom', 'lid'), on('top', 'base'), {
          offset: { distance: 'gap * 2', angle: '90 deg' },
        }),
      ],
    );
    doc.params.push({ id: 'p', name: 'gap', expr: '1.5 mm' });
    // A quarter turn about the axis through the middle of the faces, and 3 mm of air.
    expectFrame(solved(doc).frames.get('lid'), at([10, 0, 13], [0, 0, 1], [0, 1, 0]));
  });

  it('move as a chain, and the first in the tree stays when nothing is fixed', () => {
    const doc = assembly(
      [
        ['c', at([1, 2, 3])],
        ['a', at([90, 0, 0])],
        ['b', at([0, 90, 0], [0, 1, 0], [0, 0, 1])],
      ],
      [
        fasten('1', on('bottom', 'b'), on('top', 'a')),
        fasten('2', on('bottom', 'a'), on('top', 'c')),
      ],
    );
    const s = solved(doc);
    expect(s.frames.get('c')).toEqual(at([1, 2, 3]));
    expectFrame(s.frames.get('a'), at([1, 2, 13]));
    expectFrame(s.frames.get('b'), at([1, 2, 23]));
    expect(s.groupOf('b').members.size).toBe(3);
  });

  it('follow the geometry: a taller base lifts what stands on it', () => {
    const doc = assembly(
      [
        ['base', IDENTITY_FRAME, { fixed: true }],
        ['lid', at([0, 0, 10])],
      ],
      [fasten('m', on('bottom', 'lid'), on('top', 'base'))],
    );
    const taller: GeometryOf = () => (r) =>
      r.name === 'top'
        ? { kind: 'plane', origin: [5, 5, 25], normal: [0, 0, 1] }
        : (CUBE[r.name] ?? null);
    expectFrame(solved(doc, taller).frames.get('lid'), at([0, 0, 25]));
  });

  it('can be fastened to the origin of the assembly', () => {
    const doc = assembly([['a', at([3, 3, 3])]], [fasten('m', on('bottom', 'a'), on('origin:XY'))]);
    const s = solved(doc);
    expectFrame(s.frames.get('a'), at([-5, -5, 0]));
    expect(s.groupOf('a').fixed).toBe(true);
  });
});

describe('mates that hold nothing say why', () => {
  const pair: Put[] = [
    ['a', IDENTITY_FRAME, { fixed: true }],
    ['b', at([50, 0, 0])],
  ];

  it('the newer of two that disagree is the conflict, and one that agrees is not', () => {
    const doc = assembly(pair, [
      fasten('1', on('bottom', 'b'), on('top', 'a')),
      fasten('2', on('left', 'b'), on('right', 'a')),
      fasten('3', on('bottom', 'b'), on('top', 'a')),
    ]);
    expect(states(doc)).toEqual({ '1': 'ok', '2': 'conflict', '3': 'ok' });
    expectFrame(solved(doc).frames.get('b'), at([0, 0, 10]));
  });

  it.each<[string, Mate, string, RegExp]>([
    [
      'a face that is gone',
      fasten('m', on('gone', 'b'), on('top', 'a')),
      'unresolved',
      /no longer has the face/,
    ],
    [
      'an instance that is gone',
      fasten('m', on('top', 'x'), on('top', 'a')),
      'unresolved',
      /no longer there/,
    ],
    [
      'one component',
      fasten('m', on('top', 'a'), on('bottom', 'a')),
      'unresolved',
      /same component/,
    ],
    [
      'a value that does not evaluate',
      fasten('m', on('bottom', 'b'), on('top', 'a'), { offset: { distance: 'nope' } }),
      'unresolved',
      /distance does not evaluate/,
    ],
    [
      'a suppressed one',
      fasten('m', on('bottom', 'b'), on('top', 'a'), { suppressed: true }),
      'inactive',
      /Suppressed/,
    ],
  ])('%s', (_, mate, state, reason) => {
    const s = solved(assembly(pair, [mate]));
    expect(s.mates.get('m')?.state).toBe(state);
    expect(s.mates.get('m')?.reason).toMatch(reason);
    expect(s.frames.get('b')).toEqual(at([50, 0, 0]));
  });

  it('waits for a part that is not built, and leaves out what is suppressed', () => {
    const doc = assembly(pair, [fasten('m', on('bottom', 'b'), on('top', 'a'))]);
    expect(states(doc, () => undefined)).toEqual({ m: 'pending' });
    req(doc.assemblies[0]?.instances[1]).suppressed = true;
    expect(states(doc)).toEqual({ m: 'inactive' });
    expect(solved(doc).frames.has('b')).toBe(false);
  });
});

describe('placing a new mate', () => {
  const doc = (more: Partial<Record<'a' | 'b' | 'c', { fixed: true }>> = {}, mates: Mate[] = []) =>
    assembly(
      [
        ['a', at([50, 0, 0]), more.a],
        ['b', at([0, 50, 0], [1, 0, 0], [0, 1, 0]), more.b],
        ['c', at([50, 0, 10]), more.c],
      ],
      mates,
    );
  const pose = (d: WrenDoc, mate: Mate) => new AssemblySolver(d, cubes).poseMate('A', mate);
  const mate = fasten('9', on('bottom', 'a'), on('top', 'b'));

  it('brings the first side, with what is fastened to it, to the second', () => {
    const joined = [fasten('1', on('bottom', 'c'), on('top', 'a'))];
    const r = pose(doc({}, joined), mate);
    if (!r.ok) throw new Error(r.why.reason);
    expect(Object.keys(r.value).sort()).toEqual(['a', 'c']);
    // With those placements stored the mate holds, wherever the first in the tree is.
    const d = doc({}, [...joined, mate]);
    for (const i of req(d.assemblies[0]).instances) i.placement = r.value[i.id] ?? i.placement;
    const s = solved(d);
    expect([...s.mates.values()].map((m) => m.state)).toEqual(['ok', 'ok']);
    for (const i of req(d.assemblies[0]).instances) expectFrame(s.frames.get(i.id), i.placement);
  });

  it('moves the second side when the first is fixed', () => {
    const r = pose(doc({ a: { fixed: true } }), mate);
    expect(r.ok && Object.keys(r.value)).toEqual(['b']);
  });

  it('refuses what cannot hold, and moves nothing that already does', () => {
    const both = pose(doc({ a: { fixed: true }, b: { fixed: true } }), mate);
    expect(both).toMatchObject({ ok: false, why: { state: 'conflict' } });
    const again = fasten('9', on('bottom', 'c'), on('top', 'a'));
    expect(pose(doc({ a: { fixed: true }, c: { fixed: true } }), again)).toEqual({
      ok: true,
      value: {},
    });
  });

  it('forgets the old version of a mate that is edited', () => {
    const old = fasten('9', on('bottom', 'a'), on('top', 'b'));
    const r = pose(doc({ b: { fixed: true } }, [old]), { ...old, flip: false });
    expect(r.ok && Object.keys(r.value)).toEqual(['a']);
  });
});

describe('easiestFit', () => {
  it('turns the part as little as it can, on the side that is given', () => {
    const lid = at([0, 0, 0], [0, 0, -1], [1, 0, 0]);
    expect(easiestFit(lid, at([5, 5, 5]), 'fasten', true)).toEqual({ flip: true, turns: 0 });
    const turned = mateTarget(at([0, 0, 0]), { distance: 0, angle: 1.7, flip: true });
    expect(easiestFit(turned, at([5, 5, 5]), 'fasten', true)).toEqual({ flip: true, turns: 1 });
    expect(easiestFit(turned, at([5, 5, 5]), 'fasten', false).flip).toBe(false);
  });
  it('turns nothing where the type leaves the turn free, and a ball has no side', () => {
    const turned = mateTarget(at([0, 0, 0]), { distance: 0, angle: 1.7, flip: true });
    expect(easiestFit(turned, at([5, 5, 5]), 'revolute', true)).toEqual({ flip: true, turns: 0 });
    expect(easiestFit(turned, at([5, 5, 5]), 'slider')).toEqual({ flip: true, turns: 1 });
    expect(easiestFit(turned, at([5, 5, 5]), 'ball', true)).toEqual({ flip: false, turns: 0 });
  });
  it('keeps the side an axis is on', () => {
    const f = at([0, 0, 0]);
    expect(easiestFit(f, f)).toEqual({ flip: false, turns: 0 });
    expect(easiestFit(at([0, 0, 0], [0, 0, -1]), f)).toEqual({ flip: true, turns: 0 });
  });
});

describe('sub-assemblies', () => {
  /** ‘A’ holds a cube and ‘S’, which holds two fastened cubes. */
  function nested(): WrenDoc {
    const doc = assembly([['a', IDENTITY_FRAME, { fixed: true }]]);
    const inner = assembly(
      [
        ['s1', at([1, 0, 0])],
        ['s2', at([99, 0, 0]), { color: '#112233' }],
      ],
      [fasten('i', on('bottom', 's2'), on('top', 's1'))],
    ).assemblies[0];
    doc.assemblies.push({ ...req(inner), id: 'S', name: 'S' });
    req(doc.assemblies[0]).instances.push({
      id: 'sub',
      name: 'sub',
      of: { kind: 'assembly', assemblyId: 'S' },
      placement: at([100, 0, 0], [1, 0, 0], [0, 1, 0]),
    });
    return doc;
  }

  it('are rigid: their own mates place what is inside', () => {
    const doc = nested();
    const leaves = new AssemblySolver(doc, cubes).leaves('A');
    expect(leaves.map((l) => l.path)).toEqual([['a'], ['sub', 's1'], ['sub', 's2']]);
    const sub = req(doc.assemblies[0]?.instances[1]).placement;
    expectFrame(leaves[2]?.frame, composeFrames(sub, at([1, 0, 10])));
    expect(leaves[2]?.color).toBe('#112233');
  });

  it('move when a mate names a part inside', () => {
    const doc = nested();
    req(doc.assemblies[0]).mates = [fasten('m', on('bottom', 'sub', 's1'), on('top', 'a'))];
    const solver = new AssemblySolver(doc, cubes);
    expect(solver.solve('A').mates.get('m')).toEqual({ state: 'ok' });
    expectFrame(solver.leaves('A')[1]?.frame, at([0, 0, 10]));
    expectFrame(solver.leaves('A')[2]?.frame, at([0, 0, 20]));
  });

  it('pass on what the outer instance says, and end on a cycle', () => {
    const doc = nested();
    Object.assign(req(doc.assemblies[0]?.instances[1]), { hidden: true, color: '#abcdef' });
    const leaves = new AssemblySolver(doc, cubes).leaves('A');
    expect(leaves.map((l) => [l.visible, l.color])).toEqual([
      [true, undefined],
      [false, '#abcdef'],
      [false, '#abcdef'],
    ]);
    req(doc.assemblies[1]).instances.push({
      id: 'loop',
      name: 'loop',
      of: { kind: 'assembly', assemblyId: 'A' },
      placement: IDENTITY_FRAME,
    });
    expect(new AssemblySolver(doc, cubes).leaves('A').map((l) => l.path)).toEqual([['a']]);
  });
});

describe('effectiveAssembly', () => {
  const a = req(sampleDoc().assemblies.find((x) => x.id === ASM.asm));
  const of = (l: { instances: { id: Id }[] }, i: Id) => req(l.instances.find((x) => x.id === i));
  it('applies the active configuration, or the one asked for', () => {
    expect(of(effectiveAssembly(a), ASM.block)).toMatchObject({ suppressed: true });
    expect(effectiveAssembly(a).mates.find((m) => m.id === ASM.mate)?.offset).toEqual({
      distance: '5mm',
      angle: '15deg',
    });
    expect(effectiveAssembly(a, null)).toBe(a);
  });
  it('reads `null` as the Default of the part', () => {
    const b = structuredClone(a);
    req(b.instances.find((i) => i.id === ASM.block)).configurationId = 'c1';
    expect(of(effectiveAssembly(b, null), ASM.block)).toMatchObject({ configurationId: 'c1' });
    expect(of(effectiveAssembly(b), ASM.block)).not.toHaveProperty('configurationId');
  });
});

it('names new instances and mates with the first free number', () => {
  const a = req(sampleDoc().assemblies.find((x) => x.id === ASM.asm));
  expect(nextInstanceName(a, 'Block')).toBe('Block 2');
  expect(nextInstanceName(a, 'Plate')).toBe('Plate 1');
  expect(nextMateName(a, 'fasten')).toBe('Fasten 2');
});

describe('what is stored elsewhere than it is solved', () => {
  const two = (...mates: Mate[]) =>
    assembly(
      [
        ['base', IDENTITY_FRAME, { fixed: true }],
        ['lid', at([50, 0, 0])],
        ['free', at([90, 0, 0])],
      ],
      mates,
    );

  it('names only what the mates moved, rounded as it is stored', () => {
    const doc = two(fasten('m', on('bottom', 'lid'), on('top', 'base')));
    const solver = new AssemblySolver(doc, cubes);
    expect(Object.keys(solver.unstored('A').get('A') ?? {})).toEqual(['lid']);
    expectFrame(solver.unstored('A').get('A')?.lid, at([0, 0, 10]));
    expect(new AssemblySolver(two(), cubes).unstored('A')).toEqual(new Map([['A', {}]]));
  });

  it('says nothing while the geometry of a part is not known', () => {
    const doc = two(fasten('m', on('bottom', 'lid'), on('top', 'base')));
    expect(new AssemblySolver(doc, () => undefined).unstored('A')).toEqual(new Map());
  });

  it('a mate without its reference moves nothing, and says what it was', () => {
    const lost = two(fasten('m', on('gone', 'lid'), on('top', 'base')));
    expect(solved(lost).mates.get('m')).toMatchObject({
      reason: '‘lid’ no longer has the face it uses',
      lost: { partId: 'cube', configurationId: null, ref: { name: 'gone', path: ['lid'] } },
    });
    expect(new AssemblySolver(lost, cubes).unstored('A')).toEqual(new Map([['A', {}]]));
  });

  it('looks into sub-assemblies, in the configuration they are in themselves', () => {
    const inner = two(fasten('m', on('bottom', 'lid'), on('top', 'base')));
    const outer = {
      ...(inner.assemblies[0] as (typeof inner.assemblies)[number]),
      id: 'OUT',
      name: 'Out',
      mates: [],
      instances: [
        {
          id: 'sub',
          name: 'sub',
          of: { kind: 'assembly' as const, assemblyId: 'A' },
          placement: IDENTITY_FRAME,
        },
      ],
    };
    const doc = { ...inner, assemblies: [...inner.assemblies, outer] };
    const found = new AssemblySolver(doc, cubes).unstored('OUT');
    expect(found.get('OUT')).toEqual({});
    expect(Object.keys(found.get('A') ?? {})).toEqual(['lid']);
    // Shown as another configuration has it, it is not how the assembly itself is.
    const tall = {
      ...doc,
      assemblies: doc.assemblies.map((a) =>
        a.id === 'A' ? { ...a, configurations: [{ id: 'c', name: 'c' }] } : a,
      ),
    };
    (tall.assemblies[1] as typeof outer & { instances: { configurationId?: string }[] }).instances =
      [{ ...(outer.instances[0] as object), configurationId: 'c' } as never];
    expect(new AssemblySolver(tall, cubes).unstored('OUT').has('A')).toBe(false);
  });
});
