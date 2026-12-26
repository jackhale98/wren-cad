// SPDX-License-Identifier: GPL-3.0-or-later
import type { MateType, Vec3 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { composeFrames, framePoint, IDENTITY_FRAME } from '../src';
import { conditions, cross, HOLDS, minus } from '../src/mates/joint';
import { JointSystem } from '../src/mates/system';
import { req } from './fixtures';
import {
  along,
  at,
  chain,
  fourBar,
  levers,
  link,
  Model,
  mixed,
  P1,
  P2,
  P3,
  rng,
  single,
  sliderCrank,
  spin,
  twoRails,
} from './mate-models';

const Z: Vec3 = [0, 0, 1];

function holds(s: JointSystem, mm = 1e-7) {
  for (let j = 0; j < s.joints.length; j++) {
    if (s.aside.has(j)) continue;
    const e = s.apart(j);
    expect(e.distance, `joint ${j}`).toBeLessThan(mm);
    expect(e.angle, `joint ${j}`).toBeLessThan(1e-8);
  }
}
const impliedOf = (m: Model, s: JointSystem) =>
  Object.fromEntries(
    [...s.freedom().implied].map(([j, i]) => [
      req(m.mates[j]),
      [i.conditions, i.by.map((k) => req(m.mates[k]))],
    ]),
  );

describe('each type alone', () => {
  it.each<[MateType, number, number]>([
    ['fasten', 0, 0],
    ['revolute', 1, 0],
    ['slider', 0, 1],
    ['cylindrical', 1, 1],
    ['planar', 1, 2],
    ['ball', 3, 0],
  ])('%s leaves %i turns and %i slides', (type, turns, slides) => {
    const s = single(type).system(4, 15, 3).solve();
    holds(s);
    expect(s.freedom()).toMatchObject({
      total: turns + slides,
      loose: [false, turns + slides > 0],
    });
    expect(s.freedom().bodies[1]).toEqual({ turns, slides });
    expect(6 - conditions(HOLDS[type])).toBe(turns + slides);
  });

  it('comes round from straight over, which is no better in any direction', () => {
    const m = single('revolute');
    const bodies = m.bodies();
    const { fa } = req(m.joints[0]);
    const over = { origin: [0, 0, 0] as Vec3, z: [0, 0, -1] as Vec3, x: [1, 0, 0] as Vec3 };
    const hinge = composeFrames(req(m.truth[1]), fa);
    // The part turned by 180° about the x axis of its own side of the hinge.
    const back = composeFrames(composeFrames(hinge, over), {
      origin: [0, 0, 0],
      z: [0, 0, 1],
      x: [1, 0, 0],
    });
    const inner = composeFrames(back, invert(fa));
    const s = new JointSystem([req(bodies[0]), { frame: inner, fixed: false }], m.joints).solve();
    expect(s.aside.size).toBe(0);
    holds(s);
  });
});

const invert = (f: ReturnType<typeof at>) => {
  const y = cross(f.z, f.x);
  const b = (v: Vec3): Vec3 => [
    f.x[0] * v[0] + f.x[1] * v[1] + f.x[2] * v[2],
    y[0] * v[0] + y[1] * v[1] + y[2] * v[2],
    f.z[0] * v[0] + f.z[1] * v[1] + f.z[2] * v[2],
  ];
  const o = b(f.origin);
  return { origin: [-o[0], -o[1], -o[2]] as Vec3, z: b([0, 0, 1]), x: b([1, 0, 0]) };
};

describe('a four-bar linkage', () => {
  it('has one freedom; that its last hinge says three things twice is no conflict', () => {
    const m = fourBar();
    const s = m.system(5, 5).solve();
    holds(s);
    expect(s.aside.size).toBe(0);
    expect(s.freedom().total).toBe(1);
    expect(s.freedom().bodies.slice(1)).toEqual(Array(3).fill({ turns: 1, slides: 0 }));
    expect(impliedOf(m, s)).toEqual({ '4': [3, ['1', '2', '3']] });
  });

  it('is dragged through it: every joint holds in every frame and it never folds over', () => {
    const m = fourBar();
    const s = m.system(2, 2, 2).solve();
    const reach = Math.hypot(...minus(P2, P1));
    const side = () => {
      const a = framePoint(s.frame(1), [40, 0, 0]);
      const b = framePoint(s.frame(2), [reach, 0, 0]);
      return Math.sign(cross(minus(b, a), minus(P3, b))[2]);
    };
    const before = side();
    for (let deg = 60; deg >= 20; deg--) {
      const t = (deg * Math.PI) / 180;
      const target: Vec3 = [40 * Math.cos(t), 40 * Math.sin(t), 0];
      s.drag(1, [40, 0, 0], target);
      holds(s);
      expect(Math.hypot(...minus(framePoint(s.frame(1), [40, 0, 0]), target))).toBeLessThan(1e-3);
      expect(side()).toBe(before);
    }
  });

  it('is as exact a kilometre away', () => {
    const s = fourBar([1e6, -2e6, 5e5]).system(5, 5, 4).solve();
    holds(s, 1e-6);
    expect(s.freedom().total).toBe(1);
  });

  it('cannot close with a coupler that is too long: the newest hinge is the one that stays open', () => {
    const m = fourBar().shift('3', 'fb', 200, 'x');
    const s = m.system(2, 2, 5).solve();
    expect(m.aside(s)).toEqual(['4']);
    holds(s);
    expect(s.apart(3).distance).toBeGreaterThan(50);
    expect(s.freedom().total).toBe(3);
  });
});

describe('a slider-crank', () => {
  it('stops at the end of its stroke, and comes back', () => {
    const m = sliderCrank();
    const s = m.system(3, 3, 6).solve();
    expect(s.freedom().total).toBe(1);
    for (let i = 0; i < 40; i++) s.drag(3, [0, 0, 0], [200, 0, 0]);
    holds(s);
    expect(s.frame(3).origin[0]).toBeLessThanOrEqual(110 + 1e-6);
    expect(s.frame(3).origin[0]).toBeGreaterThan(109);
    for (let i = 0; i < 20; i++) s.drag(3, [0, 0, 0], [70, 0, 0]);
    holds(s);
    expect(s.frame(3).origin[0]).toBeCloseTo(70, 3);
  });

  it('has one freedom at its dead centre too, where it seems to have two', () => {
    const s = sliderCrank(0).system().solve();
    expect(s.freedom().total).toBe(1);
    expect(s.freedom().bodies[3]).toEqual({ turns: 0, slides: 1 });
    // Looking further on did not move anything.
    expect(s.frame(3).origin).toEqual([110, 0, 0]);
    // Nor is it stuck there: pulled outwards it stays, pulled back it folds.
    s.drag(3, [0, 0, 0], [150, 0, 0]);
    expect(s.frame(3).origin[0]).toBeCloseTo(110, 9);
    for (let i = 0; i < 5; i++) s.drag(3, [0, 0, 0], [80, 0, 0]);
    expect(s.frame(3).origin[0]).toBeCloseTo(80, 3);
    holds(s);
  });
});

describe('joints that say the same', () => {
  it('a second rail adds nothing, and names the first', () => {
    const m = twoRails();
    const s = m.system(3, 4, 10).solve();
    holds(s);
    expect(s.freedom().total).toBe(1);
    expect(impliedOf(m, s)).toEqual({ 'rail 2': [5, ['rail 1']] });
  });

  it('a rail out of line does not fit; the first one still holds', () => {
    const m = twoRails().shift('rail 2', 'fa', 5);
    const s = m.system(3, 4, 10).solve();
    expect(m.aside(s)).toEqual(['rail 2']);
    expect(s.apart(1).distance).toBeCloseTo(5, 6);
    holds(s);
    expect(s.freedom().total).toBe(1);
  });

  it('three faces hold a box in a corner, two leave it one way to go', () => {
    const corner = (n: number) => {
      const m = new Model().part('room', IDENTITY_FRAME, true).part('box', at([1, 2, 3]));
      const walls: [string, Vec3][] = [
        ['floor', [0, 0, 1]],
        ['left', [1, 0, 0]],
        ['back', [0, 1, 0]],
      ];
      for (const [name, z] of walls.slice(0, n))
        m.joint(name, 'planar', 'box', 'room', along([1, 2, 3], z));
      return m;
    };
    const two = corner(2);
    const s = two.system(3, 10, 2).solve();
    holds(s);
    expect(s.freedom().bodies[1]).toEqual({ turns: 0, slides: 1 });
    expect(impliedOf(two, s)).toEqual({ left: [1, ['floor']] });
    const all = corner(3).system(3, 10, 2).solve();
    holds(all);
    expect(all.freedom().total).toBe(0);
    expect(all.reach(1)).toEqual({ bodies: [], whole: false });
  });

  it('blames the newest of several, and only as many as it takes', () => {
    const m = twoRails();
    m.joint('rail 3', 'slider', 'carriage', 'base', along([10, 25, 5], [1, 0, 0], Z));
    m.joint('stop', 'planar', 'carriage', 'base', along([10, 0, 5], [1, 0, 0]));
    m.joint('stop 2', 'planar', 'carriage', 'base', along([10, 9, 5], [1, 0, 0]));
    m.shift('rail 2', 'fa', 2).shift('stop 2', 'fa', 3, 'x');
    const f = req(m.joints[4]);
    f.fa = { ...f.fa, origin: [f.fa.origin[0] + 4, f.fa.origin[1], f.fa.origin[2]] };
    const s = m.system(1, 2, 3).solve();
    expect(m.aside(s)).toEqual(['rail 2', 'stop 2']);
    holds(s);
    expect(s.freedom().total).toBe(0);
  });

  it('takes geometry as exact as an imported file has it', () => {
    // Two holes, 80 mm apart in one part and 80.00002 mm in the other, axes 3e-7 rad out.
    const m = new Model()
      .part('plate', IDENTITY_FRAME, true)
      .part('cover', at([0, 0, 10]))
      .joint('hole 1', 'cylindrical', 'cover', 'plate', along([0, 0, 0], Z))
      .joint('hole 2', 'cylindrical', 'cover', 'plate', along([80, 0, 0], Z))
      .joint('face', 'planar', 'cover', 'plate', along([40, 0, 10], Z));
    const two = req(m.joints[1]);
    two.fa = along([80.00002, 0, 0], [3e-7, 0, 1], [1, 0, 0]);
    const s = m.system(5, 10, 7).solve();
    expect(s.aside.size).toBe(0);
    expect(s.freedom().total).toBe(0);
  });
});

describe('groups that nothing fixed holds', () => {
  const pair = () =>
    new Model()
      .part('box')
      .part('lid', at([0, 0, 10]))
      .part('knob', at([5, 5, 20]))
      .part('alone', at([500, 0, 0]))
      .joint('hinge', 'revolute', 'lid', 'box', along([0, 0, 10], [1, 0, 0]))
      .joint('knob', 'cylindrical', 'knob', 'lid', along([5, 5, 10], Z));

  it('hang on their first body, which stays', () => {
    const s = pair().system(4, 10, 8);
    const box = s.frame(0);
    s.solve();
    holds(s);
    s.frame(0).origin.forEach((v, i) => {
      expect(v).toBeCloseTo(req(box.origin[i]), 9);
    });
    expect(s.freedom().total).toBe(6 + 1 + 2 + 6);
    expect(s.freedom().bodies).toEqual(Array(4).fill({ turns: 3, slides: 3 }));
    expect(s.freedom().loose).toEqual([false, true, true, false]);
  });

  it('go along with that body as they are; another one moves against it', () => {
    const s = pair().system().solve();
    expect(s.reach(0)).toEqual({ bodies: [0, 1, 2], whole: true });
    s.drag(0, [0, 0, 0], [7, 8, 9]);
    expect([0, 1, 2, 3].map((i) => s.frame(i).origin)).toEqual([
      [7, 8, 9],
      [7, 8, 19],
      [12, 13, 29],
      [500, 0, 0],
    ]);
    expect(s.reach(1)).toEqual({ bodies: [1, 2], whole: false });
    // The lid's edge goes up: it turns on its hinge and takes the knob along.
    s.drag(1, [0, 40, 0], [7, 8, 59]);
    holds(s);
    expect(s.frame(0).origin).toEqual([7, 8, 9]);
    const edge = framePoint(s.frame(1), [0, 40, 0]);
    [7, 8, 59].forEach((v, i) => {
      expect(edge[i]).toBeCloseTo(v, 3);
    });
  });
});

describe('dragging', () => {
  it('with a line of sight, a part slides until it is under the pointer', () => {
    const rail = () =>
      new Model()
        .part('rail', IDENTITY_FRAME, true)
        .part('cart', at([0, 0, 0]))
        .joint('on', 'slider', 'cart', 'rail', along([0, 0, 0], Z))
        .system()
        .solve();
    const z = (by: Vec3, sight?: Vec3) => {
      const s = rail();
      s.drag(1, [5, 0, 0], [5 + by[0], by[1], by[2]], sight);
      holds(s);
      return s.frame(1).origin[2];
    };
    // Seen from 30° above, 10 mm up in the plane of the screen.
    const [c, h] = [Math.sqrt(0.75), 0.5];
    const up: Vec3 = [-10 * h, 0, 10 * c];
    expect(z(up)).toBeCloseTo(10 * c, 4); // the nearest point falls short on the screen
    expect(z(up, [-c, 0, -h])).toBeCloseTo(10 / c, 1);
    // Seen from its end, nothing on the screen moves it: it does not race away either.
    expect(z([10, 0, 0], [0, 0, -1])).toBeCloseTo(0, 4);
    const steep: Vec3 = [-0.05, 0, -Math.sqrt(1 - 0.05 ** 2)];
    expect(Math.abs(z([-10, 0, 0.5], steep))).toBeLessThan(60);
  });

  it('slides a part on a face without turning it, wherever it is held', () => {
    const m = new Model()
      .part('table', IDENTITY_FRAME, true)
      .part('cup', at([10, 10, 0]))
      .joint('on', 'planar', 'cup', 'table', along([10, 10, 0], Z));
    const s = m.system().solve();
    s.drag(1, [30, 0, 5], [100, -40, 90]);
    const f = s.frame(1);
    expect(f.origin[0]).toBeCloseTo(70, 2);
    expect(f.origin[1]).toBeCloseTo(-40, 2);
    expect(f.origin[2]).toBeCloseTo(0, 9);
    expect(f.x[1]).toBeCloseTo(0, 5);
  });

  it('keeps rotations exact over thousands of frames, and is always the same', () => {
    const run = () => {
      const s = sliderCrank().system(3, 3, 6).solve();
      for (let i = 0; i < 2000; i++) {
        s.drag(1, [30, 0, 0], [30 * Math.cos(i * 0.01), 30 * Math.sin(i * 0.01), 0]);
      }
      return s;
    };
    const a = run();
    holds(a);
    for (const i of [1, 2, 3]) {
      expect(Math.abs(Math.hypot(...a.frame(i).z) - 1)).toBeLessThan(1e-12);
      expect(a.frame(i)).toEqual(run().frame(i));
    }
  }, 20_000);
});

describe('larger ones', () => {
  it('17 bodies, four loops and every type: 14 freedoms, each body its own', () => {
    const m = mixed();
    const s = m.system(5, 5, 11).solve();
    holds(s);
    expect(s.aside.size).toBe(0);
    const f = s.freedom();
    expect(f.total).toBe(14);
    const of = (name: string) => {
      const { turns, slides } = req(f.bodies[m.id(name)]);
      return `${name} ${turns}+${slides}`;
    };
    expect(['a1', 'd2', 'b3', 'e', 'f1', 'f2', 'g2', 'g3', 'h1', 'h2', 'block'].map(of)).toEqual([
      'a1 1+0',
      'd2 1+0',
      'b3 0+1',
      'e 1+1',
      'f1 1+2',
      'f2 3+2',
      'g2 2+0',
      'g3 1+0',
      'h1 0+1',
      'h2 1+1',
      'block 0+0',
    ]);
    // Only hinges in a plane say things twice: three at the end of each of the three loops.
    expect(Object.values(impliedOf(m, s)).map(([n]) => n)).toEqual([3, 3, 3]);
  });

  it('comes together from a rough placement, the way it was folded', () => {
    let wrong = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const s = mixed().system(50, 45, seed).solve();
      if (s.aside.size > 0 || s.freedom().total !== 14) wrong++;
    }
    expect(wrong).toBe(0);
  }, 60_000);

  it('a chain of 100 links in one loop system: 92 freedoms', () => {
    const s = chain(100, 25).system(1, 1, 13).solve();
    holds(s);
    expect(s.freedom().total).toBe(92);
  });

  it('a hundred levers do not know of each other', () => {
    const s = levers(100).system(2, 3, 12).solve();
    holds(s);
    expect(s.freedom().total).toBe(100);
    const before = s.frame(7);
    s.drag(8, [40, 0, 0], [700, 40, 90]);
    expect(s.frame(7)).toEqual(before);
    expect(s.reach(8)).toEqual({ bodies: [8], whole: false });
  });

  it('counts the same as trying small moves does', () => {
    // Random trees and loops of all types; the count against the rank of numeric derivatives.
    const types: MateType[] = ['revolute', 'slider', 'cylindrical', 'planar', 'ball'];
    for (let seed = 1; seed <= 25; seed++) {
      const r = rng(seed);
      const some = (n: number) => Math.min(n - 1, Math.floor(((r() + 1) / 2) * n));
      const point = (): Vec3 => [60 * r(), 60 * r(), 60 * r()];
      const m = new Model().part('0', IDENTITY_FRAME, true);
      const n = 3 + some(4);
      for (let i = 1; i <= n; i++) m.part(`${i}`, { ...spin(point(), r() * 3), origin: point() });
      const add = (a: number, b: number) => {
        const type = req(types[some(5)]);
        m.joint(`${m.mates.length}`, type, `${a}`, `${b}`, along(point(), point()));
      };
      for (let i = 1; i <= n; i++) add(i, some(i));
      for (let i = 0; i < 2; i++) {
        const [a, b] = [1 + some(n), some(n + 1)];
        if (a !== b) add(a, b);
      }
      const s = m.system().solve();
      expect(s.aside.size).toBe(0);
      expect(s.freedom().total, `seed ${seed}`).toBe(byRank(m));
    }
  });
});

/** Freedoms by brute force: 6 per body, less the rank of all conditions at once. */
function byRank(m: Model): number {
  const n = (m.truth.length - 1) * 6;
  const value = (step: number, by: number): number[] => {
    const frames = m.truth.map((f, i) => {
      if (step < 0 || i !== Math.floor(step / 6) + 1) return f;
      const axis: Vec3 = [0, 1, 2].map((k) => (k === step % 6 ? 1 : 0)) as Vec3;
      if (step % 6 < 3) {
        const t = composeFrames(spin(axis, by), f);
        return t;
      }
      const slide: Vec3 = [3, 4, 5].map((k) => (k === step % 6 ? 50 * by : 0)) as Vec3;
      return { ...f, origin: f.origin.map((v, k) => v + req(slide[k])) as Vec3 };
    });
    return m.joints.flatMap(({ a, b, holds: h, fa, fb }) => {
      const p = composeFrames(req(frames[a]), fa);
      const q = composeFrames(req(frames[b]), fb);
      const d = minus(p.origin, q.origin);
      const axes = [q.x, cross(q.z, q.x), q.z];
      const inner = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
      return [
        ...axes.flatMap((u, i) => (h.along[i] ? [inner(d, u) / 50] : [])),
        ...(h.turn === 'free' ? [] : [inner(p.z, req(axes[0])), inner(p.z, req(axes[1]))]),
        ...(h.turn === 'all' ? [inner(p.x, req(axes[1]))] : []),
      ];
    });
  };
  const e = 1e-4;
  const columns = Array.from({ length: n }, (_, s) => {
    const [up, down] = [value(s, e), value(s, -e)];
    return up.map((v, i) => (v - req(down[i])) / (2 * e));
  });
  let rank = 0;
  const kept: number[][] = [];
  for (const c of columns) {
    const v = [...c];
    for (let pass = 0; pass < 2; pass++) {
      for (const u of kept) {
        const d = u.reduce((sum, x, i) => sum + x * req(v[i]), 0);
        for (let i = 0; i < v.length; i++) v[i] = req(v[i]) - d * req(u[i]);
      }
    }
    const l = Math.hypot(...v);
    if (l < 1e-5) continue;
    kept.push(v.map((x) => x / l));
    rank++;
  }
  return n - rank;
}

it('a link lies along what it joins', () => {
  expect(link([0, 0, 0], [0, 5, 0])).toEqual({ origin: [0, 0, 0], x: [0, 1, 0], z: [0, 0, 1] });
});
