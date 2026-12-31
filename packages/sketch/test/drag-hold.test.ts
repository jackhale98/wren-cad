/**
 * Owner report 2026-12-30 (video): dragging one corner of an under-constrained sketch made all its
 * lines move. A drag moves what was grabbed and only what a constraint forces beyond that; every
 * other point stays bit for bit where it was.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Id, SketchSolveResult, Vec2 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import type { SketchSolverCore } from '../src/solver';
import { core, pos, rectangle, SketchBuilder } from './helpers';

const near = (a: Vec2, b: Vec2, digits = 6) => {
  expect(a[0]).toBeCloseTo(b[0], digits);
  expect(a[1]).toBeCloseTo(b[1], digits);
};

/** Drags along a wavy path and back; returns the entities whose numbers ever changed. */
function wander(
  solver: SketchSolverCore,
  b: SketchBuilder,
  grab: Id,
  at: Vec2,
  opts: { reach?: number; follows?: (res: SketchSolveResult, to: Vec2) => void } = {},
): { moved: Set<Id>; end: SketchSolveResult } {
  const base = solver.solve(b.input());
  expect(base.status).toBe('solved');
  const before = new Map(base.entities.map((e) => [e.id, JSON.stringify(e)]));
  const moved = new Set<Id>();
  const { session } = solver.beginDrag({ ...b.input(), entities: base.entities }, grab, at);
  const note = (res: SketchSolveResult) => {
    for (const e of res.entities) if (JSON.stringify(e) !== before.get(e.id)) moved.add(e.id);
  };
  const reach = opts.reach ?? 12;
  for (let i = 1; i <= 48; i++) {
    const t = (i / 48) * 2 * Math.PI;
    const to: Vec2 = [at[0] + reach * Math.sin(t), at[1] + (reach / 2) * Math.sin(2 * t)];
    const res = solver.drag(session, to);
    expect(res.status, `step ${i}`).toBe('solved');
    opts.follows?.(res, to);
    note(res);
  }
  const end = solver.endDrag(session);
  expect(end.status).toBe('solved');
  note(end);
  return { moved, end };
}

/** Mulberry32: a small seeded PRNG. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The sketch of the video: a hexagon with a level top and bottom, and a circle level with its tip. */
function hexagon(opts: { square?: boolean } = {}) {
  const b = new SketchBuilder();
  const at: Vec2[] = [
    [0, 30],
    [16, 0],
    [96, 0],
    [122, 12],
    [96, 41],
    [16, 41],
  ];
  const p = at.map((q) => b.point(q[0], q[1]));
  const l = p.map((id, i) => b.line(id, p[(i + 1) % 6] as Id));
  const c = b.point(62, 30);
  const k = b.circle(c, 10);
  b.geo({ kind: 'horizontal', line: l[1] as Id });
  b.geo({ kind: 'horizontal', line: l[4] as Id });
  b.geo({ kind: 'horizontalPoints', a: p[0] as Id, b: c });
  if (opts.square) b.geo({ kind: 'perpendicular', a: l[0] as Id, b: l[5] as Id });
  return { b, at, p: p as [Id, Id, Id, Id, Id, Id], l, c, k };
}

describe('a drag moves only what the constraints force', () => {
  it('the video: the tip of a hexagon takes the level circle along, no other corner moves', async () => {
    const solver = await core();
    const h = hexagon();
    const { moved } = wander(solver, h.b, h.p[0], [0, 30], {
      follows: (res, to) => {
        near(pos(res, h.p[0]), to);
        near(pos(res, h.c), [62, to[1]]);
      },
    });
    expect([...moved].sort()).toEqual([h.p[0], h.c].sort());
  });

  it('a corner of a level line takes the other end up and down only, in both directions', async () => {
    const solver = await core();
    const h = hexagon();
    const { moved } = wander(solver, h.b, h.p[1], [16, 0], {
      follows: (res, to) => {
        near(pos(res, h.p[1]), to);
        near(pos(res, h.p[2]), [96, to[1]]);
      },
    });
    expect([...moved].sort()).toEqual([h.p[1], h.p[2]].sort());
  });

  it('a free corner moves alone, and the circle moves only the tip it is level with', async () => {
    const solver = await core();
    const h = hexagon();
    expect([...wander(solver, h.b, h.p[3], [122, 12]).moved]).toEqual([h.p[3]]);
    const circle = wander(solver, h.b, h.c, [62, 30], {
      follows: (res, to) => near(pos(res, h.p[0]), [0, to[1]]),
    });
    expect([...circle.moved].sort()).toEqual([h.p[0], h.c].sort());
  });

  it('a right angle at the dragged tip needs one neighbour, not both and not the rest', async () => {
    const solver = await core();
    const h = hexagon({ square: true });
    const base = solver.solve(h.b.input());
    const { moved } = wander(solver, h.b, h.p[0], pos(base, h.p[0]), { reach: 5 });
    expect(moved.has(h.p[0])).toBe(true);
    expect(moved.has(h.c)).toBe(true);
    expect(moved.size).toBe(3);
    expect(moved.has(h.p[1]) || moved.has(h.p[5])).toBe(true);
  });

  it('upright sides as in the video: every corner takes along its two neighbours at most', async () => {
    const solver = await core();
    const make = () => {
      const h = hexagon();
      h.b.geo({ kind: 'verticalPoints', a: h.p[1], b: h.p[5] });
      h.b.geo({ kind: 'verticalPoints', a: h.p[2], b: h.p[4] });
      h.b.geo({ kind: 'equal', a: h.l[2] as Id, b: h.l[3] as Id });
      return h;
    };
    const base = solver.solve(make().b.input());
    expect(base.dof).toBe(9);
    // Grabbed corner → what has to come along: the level neighbour, the upright one, and for the
    // equal sides on the right one more. The left tip and the circle never do.
    const tip = make();
    const left = wander(solver, tip.b, tip.p[0], pos(base, tip.p[0]));
    expect([...left.moved].sort()).toEqual([tip.p[0], tip.c].sort());
    for (const i of [1, 5, 2, 4] as const) {
      const h = make();
      const { moved } = wander(solver, h.b, h.p[i], pos(base, h.p[i]), { reach: 5 });
      expect(moved.has(h.p[0]), `corner ${i}: left tip`).toBe(false);
      expect(moved.has(h.c), `corner ${i}: circle`).toBe(false);
      expect(moved.size, `corner ${i}: ${[...moved]}`).toBeLessThanOrEqual(4);
    }
  });

  it('the rim of a circle changes its radius only; a fixed radius moves the centre instead', async () => {
    const solver = await core();
    const h = hexagon();
    expect([...wander(solver, h.b, h.k, [72, 30], { reach: 6 }).moved]).toEqual([h.k]);
    h.b.dim({ kind: 'radius', curve: h.k }, 10);
    const { moved } = wander(solver, h.b, h.k, [72, 30], { reach: 6 });
    expect(moved.has(h.k)).toBe(false);
    expect(moved.has(h.c)).toBe(true);
    for (const p of h.p.slice(1)) expect(moved.has(p)).toBe(false);
  });

  it('an arc bends between its ends, a loose rectangle keeps the far corner', async () => {
    const solver = await core();
    const b = new SketchBuilder();
    const c = b.point(0, 0);
    const s = b.point(20, 0);
    const e = b.point(0, 20);
    const a = b.arc(c, s, e);
    const { moved } = wander(solver, b, a, [14.142, 14.142], { reach: 3 });
    expect([...moved]).toEqual([c]);

    const q = new SketchBuilder();
    const r = rectangle(q, 40, 20, [5, 5], 0);
    const corner = wander(solver, q, r.p2, [45, 25]);
    expect(corner.moved.has(r.p0)).toBe(false);
    const side = wander(solver, q, r.top, [25, 25]);
    // The top follows sideways too, so the uprights do; the bottom keeps its height.
    expect(pos(side.end, r.p0)[1]).toBe(5);
  });

  it('a stretched-out link asks others to give way instead of getting stuck', async () => {
    const solver = await core();
    const b = new SketchBuilder();
    const p = [0, 1, 2, 3].map((i) => b.point(i * 10, i % 2));
    for (let i = 0; i < 3; i++) {
      const line = b.line(p[i] as Id, p[i + 1] as Id);
      b.dim({ kind: 'length', line }, 10);
    }
    const base = solver.solve(b.input());
    const at = pos(base, p[3] as Id);
    const { session } = solver.beginDrag({ ...b.input(), entities: base.entities }, p[3] as Id, at);
    for (let i = 1; i <= 60; i++) {
      const to: Vec2 = [at[0] + i, at[1] + i / 3];
      const res = solver.drag(session, to);
      expect(res.status).toBe('solved');
      near(pos(res, p[3] as Id), to, 4);
    }
    solver.endDrag(session);
  });

  it('what cannot follow the cursor slides as far as it can and moves nothing else', async () => {
    const solver = await core();
    const h = hexagon();
    h.b.dim({ kind: 'vDistance', a: h.p[2], b: h.p[4] }, 41);
    h.b.geo({ kind: 'fix', entity: h.p[4] });
    // The top is held at its height: its corner only slides along it.
    const { moved } = wander(solver, h.b, h.p[2], [96, 0], {
      follows: (res, to) => near(pos(res, h.p[2]), [to[0], 0], 4),
    });
    expect([...moved]).toEqual([h.p[2]]);
  });
});

/**
 * Property: in random closed outlines with random relations, no point moves needlessly. A point
 * that moved is needed when fixing it as well makes the same drag impossible.
 */
describe('no point moves needlessly (property)', () => {
  it('60 random outlines of 5 to 9 corners', async () => {
    const solver = await core();
    let drags = 0;
    let bystanders = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      const b = new SketchBuilder();
      const n = 5 + Math.floor(r() * 5);
      const p = Array.from({ length: n }, (_, i) => {
        const t = (i / n) * 2 * Math.PI;
        const d = 30 + 20 * r();
        return b.point(d * Math.cos(t), d * Math.sin(t));
      });
      const l = p.map((id, i) => b.line(id, p[(i + 1) % n] as Id));
      const any = <T>(list: readonly T[]) => list[Math.floor(r() * list.length)] as T;
      for (let k = 0; k < 4; k++) {
        const i = Math.floor(r() * n);
        const line = l[i] as Id;
        const next = l[(i + 1) % n] as Id;
        const [a, c] = [any(p), any(p)];
        const kind = Math.floor(r() * 5);
        if (kind === 0) b.geo({ kind: 'horizontal', line });
        else if (kind === 1) b.geo({ kind: 'vertical', line });
        else if (kind === 2) b.geo({ kind: 'perpendicular', a: line, b: next });
        else if (kind === 3 && a !== c) b.geo({ kind: 'horizontalPoints', a, b: c });
        else b.geo({ kind: 'equal', a: line, b: next });
      }
      const base = solver.solve(b.input());
      const grab = any(p);
      if (base.status !== 'solved' || base.entityDof[grab] !== 'free') continue;
      drags++;
      const at = pos(base, grab);
      const input = { ...b.input(), entities: base.entities };
      const to: Vec2 = [at[0] + 0.4, at[1] - 0.3];
      const step = (fixed: Id | null) => {
        const { session } = solver.beginDrag(
          fixed
            ? {
                ...input,
                constraints: [...input.constraints, { id: 'held', kind: 'fix', entity: fixed }],
              }
            : input,
          grab,
          at,
        );
        const res = solver.drag(session, to);
        solver.endDrag(session);
        return res;
      };
      const res = step(null);
      expect(res.status, `seed ${seed}`).toBe('solved');
      near(pos(res, grab), to);
      const moved = p.filter((id) => {
        const [q0, q1] = [pos(base, id), pos(res, id)];
        return id !== grab && (q0[0] !== q1[0] || q0[1] !== q1[1]);
      });
      bystanders += n - 1 - moved.length;
      // Each point that moved is needed, as long as the others that stayed stay.
      const stayed = p.filter((id) => id !== grab && !moved.includes(id));
      for (const id of moved) {
        const constraints = [
          ...input.constraints,
          ...[...stayed, id].map((entity, k) => ({ id: `h${k}`, kind: 'fix' as const, entity })),
        ];
        const { session } = solver.beginDrag({ ...input, constraints }, grab, at);
        const held = solver.drag(session, to);
        const got = pos(held, grab);
        solver.endDrag(session);
        const missed =
          held.status !== 'solved' || Math.hypot(got[0] - to[0], got[1] - to[1]) > 1e-3;
        // Or it could stay only if a neighbour leapt for it (the plan avoids such dead points).
        const leap = Math.max(
          ...p.map((q) => {
            const [u, v] = [pos(base, q), pos(held, q)];
            return Math.hypot(u[0] - v[0], u[1] - v[1]);
          }),
        );
        expect(missed || leap > 1.5, `seed ${seed}: ${id} moved needlessly`).toBe(true);
      }
    }
    expect(drags).toBeGreaterThan(30);
    // Most corners have no reason to move at all.
    expect(bystanders / drags).toBeGreaterThan(2);
  });
});
