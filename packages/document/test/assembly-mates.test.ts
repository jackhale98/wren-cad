// SPDX-License-Identifier: GPL-3.0-or-later
/** The mates that leave something free (M6 6.4), as the document has them. */

import type { Id, InstancePoses, Mate, MateType, Vec3, WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { AssemblySolver, framePoint, IDENTITY_FRAME } from '../src';
import { assembly, at, CUBE, cubes, expectFrame, fasten, mate, on, type Put } from './cubes';
import { req } from './fixtures';

const base: Put = ['base', IDENTITY_FRAME, { fixed: true }];
const solver = (doc: WrenDoc, geometry = cubes) => new AssemblySolver(doc, geometry);
const solved = (doc: WrenDoc, geometry = cubes) => solver(doc, geometry).solve('A');
const states = (doc: WrenDoc) =>
  Object.fromEntries([...solved(doc).mates].map(([id, r]) => [id, r.state]));
/** The document with these placements stored. */
function placed(doc: WrenDoc, poses: InstancePoses): WrenDoc {
  const next = structuredClone(doc);
  for (const i of req(next.assemblies[0]).instances) i.placement = poses[i.id] ?? i.placement;
  return next;
}
function value<T>(r: { ok: true; value: T } | { ok: false; why: { reason: string } }): T {
  if (!r.ok) throw new Error(r.why.reason);
  return r.value;
}

/** Bars of 10 mm on their vertical edges: a parallelogram with the base as its fourth side. */
const bars = (more: Mate[] = []): WrenDoc =>
  assembly(
    [
      base,
      ['l', at([0, 0, 0], [0, 0, 1], [0.6, 0.8, 0])],
      ['r', at([10, 0, 0], [0, 0, 1], [0.6, 0.8, 0])],
      ['top', at([6, 8, 0])],
    ],
    [
      mate('1', 'revolute', on('hinge', 'l'), on('hinge', 'base')),
      mate('2', 'revolute', on('hinge', 'r'), on('hinge2', 'base')),
      mate('3', 'revolute', on('hinge', 'top'), on('hinge2', 'l')),
      mate('4', 'revolute', on('hinge2', 'top'), on('hinge2', 'r')),
      ...more,
    ],
  );

describe('what a mate leaves free', () => {
  it.each<[MateType, string, string, number, number]>([
    ['revolute', 'bore', 'bore', 1, 0],
    ['slider', 'bore', 'bore', 0, 1],
    ['cylindrical', 'bore', 'bore', 1, 1],
    ['planar', 'bottom', 'top', 1, 2],
    ['ball', 'corner', 'corner', 3, 0],
  ])('%s', (type, a, b, turns, slides) => {
    const s = solved(
      assembly([base, ['p', at([3, 4, 12])]], [mate('m', type, on(a, 'p'), on(b, 'base'))]),
    );
    expect(s.mates.get('m')).toEqual({ state: 'ok' });
    expect(s.freedomOf('p')).toEqual({ turns, slides, floating: false });
    expect(s.freedomOf('base')).toEqual({ turns: 0, slides: 0, floating: false });
    expect(s.freedom).toBe(turns + slides);
    // It is still its own group: what is fastened together is something else.
    expect(s.groupOf('p')).toEqual({ members: new Set(['p']), fixed: false });
  });

  it('moves only what does not fit: height on a face, place on an axis', () => {
    const planar = mate('m', 'planar', on('bottom', 'p'), on('top', 'base'), { flip: true });
    expectFrame(
      solved(assembly([base, ['p', at([30, 40, 50])]], [planar])).frames.get('p'),
      at([30, 40, 10]),
    );
    const pin = mate('m', 'cylindrical', on('bore', 'p'), on('bore', 'base'));
    expectFrame(
      solved(assembly([base, ['p', at([30, 40, 50])]], [pin])).frames.get('p'),
      at([0, 0, 50]),
    );
  });

  it('leaves what already fits exactly where it is stored', () => {
    const doc = bars();
    const s = solved(doc);
    expect(states(doc)).toEqual({ '1': 'ok', '2': 'ok', '3': 'ok', '4': 'ok' });
    for (const i of req(doc.assemblies[0]).instances) expect(s.frames.get(i.id)).toBe(i.placement);
    expect(s.freedom).toBe(1);
  });

  it('counts the freedoms of all that floats, and none while a part is being built', () => {
    const doc = assembly(
      [
        ['a', at([1, 2, 3])],
        ['b', at([0, 0, 40])],
        ['c', at([90, 0, 0])],
      ],
      [mate('m', 'slider', on('bore', 'b'), on('bore', 'a'))],
    );
    const s = solved(doc);
    expect(s.freedom).toBe(13);
    expect(s.freedomOf('b')).toEqual({ turns: 3, slides: 3, floating: true });
    const waiting = solved(doc, () => undefined);
    expect([waiting.freedom, waiting.freedomOf('b')]).toEqual([null, null]);
    expect(waiting.mates.get('m')?.state).toBe('pending');
  });

  it('uses only the values that mean something for the type', () => {
    const more = { flip: true, offset: { distance: '4', angle: '90 deg' } };
    const doc = (type: MateType) =>
      assembly(
        [base, ['p', at([0, 0, 30])]],
        [mate('m', type, on('bottom', 'p'), on('top', 'base'), more)],
      );
    expectFrame(solved(doc('revolute')).frames.get('p'), at([0, 0, 14]));
    expectFrame(solved(doc('planar')).frames.get('p'), at([0, 0, 14]));
    // The slide stays; the turn is held.
    expectFrame(solved(doc('slider')).frames.get('p'), at([10, 0, 30], [0, 0, 1], [0, 1, 0]));
    expectFrame(solved(doc('ball')).frames.get('p'), at([0, 0, 10]));
  });

  it('what is fastened moves as one with the part that has the mate', () => {
    const doc = assembly(
      [base, ['p', at([0, 0, 10])], ['q', at([0, 0, 20])]],
      [
        mate('1', 'revolute', on('bottom', 'p'), on('top', 'base'), { flip: true }),
        fasten('2', on('bottom', 'q'), on('top', 'p')),
      ],
    );
    const s = solved(doc);
    expect(s.freedom).toBe(1);
    expect(s.freedomOf('q')).toEqual({ turns: 1, slides: 0, floating: false });
    expect([...s.groupOf('q').members].sort()).toEqual(['p', 'q']);
  });
});

describe('mates that say the same, and that disagree', () => {
  it('one that adds nothing names those that say it; the end of a linkage does not', () => {
    const s = solved(
      assembly(
        [base, ['p', at([0, 0, 10])]],
        [
          mate('1', 'slider', on('bore', 'p'), on('bore', 'base')),
          mate('2', 'cylindrical', on('bore', 'p'), on('bore', 'base')),
        ],
      ),
    );
    expect(s.impliedBy('2')).toEqual(['1']);
    expect(s.impliedBy('1')).toEqual([]);
    expect(solved(bars()).impliedBy('4')).toEqual([]);
  });

  it('also between parts that are fastened', () => {
    const s = solved(
      assembly(
        [base, ['p', at([0, 0, 10])]],
        [
          mate('1', 'planar', on('bottom', 'p'), on('top', 'base'), { flip: true }),
          fasten('2', on('bottom', 'p'), on('top', 'base')),
          fasten('3', on('bottom', 'p'), on('top', 'base')),
        ],
      ),
    );
    expect([...s.mates.values()].map((m) => m.state)).toEqual(['ok', 'ok', 'ok']);
    expect(s.impliedBy('3')).toEqual(['2']);
    expect(s.freedom).toBe(0);
  });

  it('the newest is the conflict; it says with which, and how far off it is', () => {
    const s = solved(
      assembly(
        [base, ['p', at([0, 0, 10])]],
        [
          mate('1', 'slider', on('bore', 'p'), on('bore', 'base')),
          mate('2', 'cylindrical', on('bore', 'p'), on('hinge', 'base')),
        ],
      ),
    );
    expect(s.mates.get('1')).toEqual({ state: 'ok' });
    const two = req(s.mates.get('2'));
    expect(two).toMatchObject({ state: 'conflict', with: ['1'] });
    expect(two.apart?.distance).toBeCloseTo(Math.hypot(5, 5), 6);
    expect(s.freedom).toBe(1);
  });

  it('a fasten that is newer than what it contradicts is the one that gives way', () => {
    const doc = assembly(
      [base, ['p', at([0, 0, 10])], ['q', at([0, 0, 20])]],
      [
        mate('1', 'cylindrical', on('bore', 'p'), on('bore', 'base')),
        fasten('2', on('left', 'p'), on('right', 'base')),
        fasten('3', on('bottom', 'q'), on('top', 'p')),
      ],
    );
    const s = solved(doc);
    expect(states(doc)).toEqual({ '1': 'ok', '2': 'conflict', '3': 'ok' });
    expect(s.mates.get('2')?.with).toEqual(['1']);
    expect(s.freedom).toBe(2);
    // The older way round it is the hinge.
    const mates = req(doc.assemblies[0]).mates;
    mates[0] = { ...req(mates[0]), id: '9' };
    mates.sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(states(doc)).toEqual({ '2': 'ok', '3': 'ok', '9': 'conflict' });
  });
});

describe('placing a new mate', () => {
  it('brings a loose part to its axis with as little movement as that takes', () => {
    const doc = assembly([base, ['p', at([30, 5, 7])]]);
    const m = mate('m', 'cylindrical', on('bore', 'p'), on('bore', 'base'));
    const poses = value(solver(doc).poseMate('A', m));
    expect(Object.keys(poses)).toEqual(['p']);
    expectFrame(poses['p'], at([0, 0, 7]));
    expect(value(solver(placed(doc, poses)).poseMate('A', m))).toEqual({});
  });

  it('closes a linkage: the parts swing round until the ends meet', () => {
    const open = bars();
    const a = req(open.assemblies[0]);
    const last = req(a.mates.pop());
    req(a.instances[2]).placement = at([10, 0, 0], [0, 0, 1], [0.8, -0.6, 0]);
    const poses = value(solver(open).poseMate('A', last));
    expect(Object.keys(poses)).not.toContain('base');
    const closed = placed(open, poses);
    req(closed.assemblies[0]).mates.push(last);
    expect(states(closed)).toEqual({ '1': 'ok', '2': 'ok', '3': 'ok', '4': 'ok' });
    const s = solved(closed);
    for (const i of req(closed.assemblies[0]).instances) {
      expect(s.frames.get(i.id)).toBe(i.placement);
    }
  });

  it('refuses one that cannot meet, with the mates that are in the way', () => {
    const r = solver(bars()).poseMate(
      'A',
      mate('9', 'ball', on('corner', 'top'), on('top', 'base')),
    );
    expect(r).toMatchObject({ ok: false, why: { state: 'conflict', with: ['1', '3'] } });
    if (r.ok) throw new Error('It was placed');
    expect(r.why.reason).toMatch(/don’t let its two sides meet/);
  });
});

describe('moving by a value', () => {
  const free = (type: MateType) =>
    assembly(
      [base, ['p', at([20, 3, 10])]],
      [mate('m', type, on('bottom', 'p'), on('top', 'base'), { flip: true })],
    );

  it('puts a part on a face exactly there, without turning it', () => {
    const doc = free('planar');
    const poses = value(solver(doc).moveTo('A', 'p', 0, -7.25));
    expectFrame(poses['p'], at([-7.25, 3, 10]));
    expect(solver(doc).moveTo('A', 'p', 2, 11)).toMatchObject({ ok: false });
  });

  it('turns a hinge past half a turn, and refuses another axis', () => {
    const doc = free('revolute');
    const start = value(solver(doc).turn('A', 'p', 2, 0));
    expect(start).toEqual({});
    const one = value(solver(doc).turn('A', 'p', 2, (170 * Math.PI) / 180));
    expect(req(one['p']).x[0]).toBeCloseTo(Math.cos((170 * Math.PI) / 180), 9);
    expect(solver(doc).turn('A', 'p', 0, 0.1)).toMatchObject({ ok: false });
  });

  it('drives what a mate leaves free, and reads the same value back', () => {
    const pin = mate('m', 'cylindrical', on('bore', 'p'), on('bore', 'base'));
    const doc = assembly([base, ['p', at([0, 0, 4])]], [pin]);
    expect(solved(doc).measure('m')).toEqual({ distance: 4, angle: 0 });
    const slid = placed(doc, value(solver(doc).drive('A', 'm', 'distance', 12.5)));
    const turned = placed(slid, value(solver(slid).drive('A', 'm', 'angle', 3)));
    const now = solved(turned).measure('m');
    expect(now.distance).toBeCloseTo(12.5, 9);
    expect(now.angle).toBeCloseTo(3, 9);
    // The short way: from 3 rad on to −3.
    const over = placed(turned, value(solver(turned).drive('A', 'm', 'angle', -3)));
    expect(solved(over).measure('m').angle).toBeCloseTo(-3, 9);
  });

  it('takes the rest of a linkage along, which stays folded the way it is', () => {
    const doc = bars();
    const from = req(solved(doc).measure('1').angle);
    const to = placed(doc, value(solver(doc).drive('A', '1', 'angle', from + 0.9)));
    const s = solved(to);
    expect([...s.mates.values()].every((m) => m.state === 'ok')).toBe(true);
    // Still a parallelogram: the top has not turned.
    expect(req(s.frames.get('top')).x[0]).toBeCloseTo(1, 9);
    expect(req(s.frames.get('l')).x).toEqual(req(s.frames.get('r')).x);
  });

  it('moves a floating group as one by its first part, and any other against that', () => {
    const doc = assembly(
      [
        ['a', at([0, 0, 0])],
        ['b', at([0, 0, 40])],
      ],
      [mate('m', 'slider', on('bore', 'b'), on('bore', 'a'))],
    );
    expect(value(solver(doc).moveTo('A', 'a', 0, 5))).toEqual({
      a: at([5, 0, 0]),
      b: at([5, 0, 40]),
    });
    expect(value(solver(doc).moveTo('A', 'b', 2, 15))).toEqual({ b: at([0, 0, 15]) });
    // Sideways it cannot leave the first part, so both go.
    expect(value(solver(doc).moveTo('A', 'b', 0, 5))).toEqual({
      a: at([5, 0, 0]),
      b: at([5, 0, 40]),
    });
  });
});

describe('dragging', () => {
  const drag = (doc: WrenDoc, id: Id, grab: Vec3) => solver(doc).motion('A', id, grab);

  it('takes what hangs together, and what is fastened to it', () => {
    const doc = bars([fasten('5', on('bottom', 'hat'), on('top', 'top'))]);
    req(doc.assemblies[0]).instances.push({
      ...req(doc.assemblies[0]?.instances[3]),
      id: 'hat',
      placement: at([6, 8, 10]),
    });
    const m = req(drag(doc, 'l', [6, 8, 5]));
    expect([...m.moves].sort()).toEqual(['hat', 'l', 'r', 'top']);
    const poses = m.to([0, 10, 5]);
    expectFrame(poses['l'], at([0, 0, 0], [0, 0, 1], [0, 1, 0]));
    expectFrame(poses['hat'], at([0, 10, 10]));
    // Where it goes is stored, and nothing moves after that.
    const s = solved(placed(doc, poses));
    for (const [id, f] of Object.entries(poses)) expect(s.frames.get(id)).toBe(f);
  });

  it('is refused for what is held, by itself or by its mates', () => {
    const doc = assembly(
      [base, ['p', at([0, 0, 10])], ['q', at([0, 0, 20])]],
      [
        mate('1', 'planar', on('bottom', 'p'), on('top', 'base'), { flip: true }),
        mate('2', 'cylindrical', on('bore', 'p'), on('bore', 'base')),
        mate('3', 'planar', on('left', 'p'), on('left', 'base')),
        fasten('4', on('bottom', 'q'), on('top', 'p')),
      ],
    );
    expect(drag(doc, 'base', [0, 0, 0])).toBeNull();
    expect(drag(doc, 'q', [0, 0, 20])).toBeNull();
    expect(solved(doc).freedomOf('q')).toEqual({ turns: 0, slides: 0, floating: false });
  });

  it('carries a loose part with the pointer, exactly', () => {
    const doc = assembly([base, ['p', at([20, 0, 0], [1, 0, 0], [0, 1, 0])]]);
    const m = req(drag(doc, 'p', [21, 2, 3]));
    expect(m.to([31, -2, 3])).toEqual({ p: at([30, -4, 0], [1, 0, 0], [0, 1, 0]) });
  });
});

it('a part that changed takes its neighbours along when the assembly is solved again', () => {
  const doc = assembly(
    [base, ['p', at([3, 4, 10])]],
    [mate('m', 'planar', on('bottom', 'p'), on('top', 'base'), { flip: true })],
  );
  const taller = () => (r: { name: string }) =>
    r.name === 'top'
      ? { kind: 'plane' as const, origin: [5, 5, 25] as Vec3, normal: [0, 0, 1] as Vec3 }
      : (CUBE[r.name] ?? null);
  const f = req(solved(doc, taller).frames.get('p'));
  expectFrame(f, at([3, 4, 25]));
  expect(framePoint(f, [0, 0, 0])[2]).toBe(25);
});
