// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Assemblies to try the mate solver on (from spike S1). Each is drawn where it fits; the joints
 * take their frames from that, and the bodies then start from a rough placement.
 */

import type { Frame, MateType, Vec3 } from '@wren-cad/contracts';
import { composeFrames, frameDirection, IDENTITY_FRAME, invertFrame } from '../src';
import { cross, HOLDS, type Holds, minus, plus } from '../src/mates/joint';
import { type Body, type Joint, JointSystem } from '../src/mates/system';
import { req } from './fixtures';

const unit = (v: Vec3): Vec3 => v.map((n) => n / Math.hypot(...v)) as Vec3;
const Z: Vec3 = [0, 0, 1];
export const at = (origin: Vec3, z: Vec3 = Z, x: Vec3 = [1, 0, 0]): Frame => ({ origin, z, x });

/** A frame here with this z; x is any direction square to it. */
export function along(origin: Vec3, direction: Vec3, x?: Vec3): Frame {
  const z = unit(direction);
  const t: Vec3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return { origin, z, x: x ? unit(x) : unit(cross(cross(z, t), z)) };
}

/** A turn by `angle` about `axis` through the origin. */
export function spin(axis: Vec3, angle: number): Frame {
  const k = unit(axis);
  const turn = (v: Vec3): Vec3 => {
    const c = cross(k, v);
    const d = (k[0] * v[0] + k[1] * v[1] + k[2] * v[2]) * (1 - Math.cos(angle));
    return v.map(
      (n, i) => n * Math.cos(angle) + req(c[i]) * Math.sin(angle) + req(k[i]) * d,
    ) as Vec3;
  };
  return { origin: [0, 0, 0], z: turn(Z), x: turn([1, 0, 0]) };
}

/** Always the same numbers between −1 and 1 (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  };
}

export class Model {
  readonly names: string[] = [];
  readonly mates: string[] = [];
  readonly truth: Frame[] = [];
  readonly joints: Joint[] = [];
  private readonly fixed: boolean[] = [];

  part(name: string, frame: Frame = IDENTITY_FRAME, fixed = false): this {
    this.names.push(name);
    this.truth.push(frame);
    this.fixed.push(fixed);
    return this;
  }

  joint(name: string, type: MateType | Holds, a: string, b: string, where: Frame): this {
    const [ia, ib] = [this.id(a), this.id(b)];
    this.mates.push(name);
    this.joints.push({
      a: ia,
      b: ib,
      holds: typeof type === 'string' ? HOLDS[type] : type,
      fa: composeFrames(invertFrame(req(this.truth[ia])), where),
      fb: composeFrames(invertFrame(req(this.truth[ib])), where),
    });
    return this;
  }

  id(name: string): number {
    const i = this.names.indexOf(name);
    if (i < 0) throw new Error(`No part ${name}`);
    return i;
  }

  /** Moves the frame a joint has on one side by `d` along that frame's x or y axis. */
  shift(joint: string, side: 'fa' | 'fb', d: number, axis: 'x' | 'y' = 'y'): this {
    const j = req(this.joints[this.mates.indexOf(joint)]);
    const f = j[side];
    const by = axis === 'x' ? f.x : cross(f.z, f.x);
    j[side] = { ...f, origin: plus(f.origin, by, d) };
    return this;
  }

  /** The bodies up to `mm` and `degrees` from where they fit; fixed ones where they are. */
  bodies(mm = 0, degrees = 0, seed = 1): Body[] {
    const rand = rng(seed);
    return this.truth.map((frame, i) => {
      if (this.fixed[i] || (mm === 0 && degrees === 0)) return { frame, fixed: req(this.fixed[i]) };
      const turn = spin([rand(), rand(), rand()], (degrees * rand() * Math.PI) / 180);
      const turned = { z: frameDirection(turn, frame.z), x: frameDirection(turn, frame.x) };
      const off: Vec3 = [mm * rand(), mm * rand(), mm * rand()];
      return { frame: { ...turned, origin: plus(frame.origin, off) }, fixed: false };
    });
  }

  system(mm = 0, degrees = 0, seed = 1): JointSystem {
    return new JointSystem(this.bodies(mm, degrees, seed), this.joints);
  }

  /** The names of the joints that were set aside. */
  aside(s: JointSystem): string[] {
    return [...s.aside].map((j) => req(this.mates[j]));
  }
}

/** A link from `p` to `q`: x runs along it, in the plane square to `n`. */
export function link(p: Vec3, q: Vec3, n: Vec3 = Z): Frame {
  const x = unit(minus(q, p));
  const d = x[0] * n[0] + x[1] * n[1] + x[2] * n[2];
  return { origin: p, x, z: unit(plus(n, x, -d)) };
}

export const P0: Vec3 = [0, 0, 0];
export const P1: Vec3 = [20, 20 * Math.sqrt(3), 0];
export const P2: Vec3 = [90, 60, 0];
export const P3: Vec3 = [100, 0, 0];

/** One part on the ground by one joint, on a skew frame. */
export const single = (type: MateType): Model =>
  new Model()
    .part('ground', IDENTITY_FRAME, true)
    .part('part', { ...spin([1, 1, 0], 0.4), origin: [5, 15, 25] })
    .joint('m', type, 'part', 'ground', along([10, 20, 30], [1, 2, 3], [-2, 1, 0]));

/** Four links and four hinges in a plane: one freedom, three conditions too many. */
export function fourBar(o: Vec3 = [0, 0, 0]): Model {
  const [p0, p1, p2, p3] = [P0, P1, P2, P3].map((p) => plus(p, o)) as [Vec3, Vec3, Vec3, Vec3];
  return new Model()
    .part('ground', at(o), true)
    .part('crank', link(p0, p1))
    .part('coupler', link(p1, p2))
    .part('rocker', link(p2, p3))
    .joint('1', 'revolute', 'crank', 'ground', along(p0, Z))
    .joint('2', 'revolute', 'coupler', 'crank', along(p1, Z))
    .joint('3', 'revolute', 'rocker', 'coupler', along(p2, Z))
    .joint('4', 'revolute', 'rocker', 'ground', along(p3, Z));
}

/** Crank 30, rod 80, slider on the x axis. */
export function sliderCrank(degrees = 50): Model {
  const t = (degrees * Math.PI) / 180;
  const c: Vec3 = [30 * Math.cos(t), 30 * Math.sin(t), 0];
  const s: Vec3 = [c[0] + Math.sqrt(80 ** 2 - c[1] ** 2), 0, 0];
  return new Model()
    .part('ground', IDENTITY_FRAME, true)
    .part('crank', link(P0, c))
    .part('rod', link(c, s))
    .part('slider', at(s))
    .joint('pivot', 'revolute', 'crank', 'ground', along(P0, Z))
    .joint('pin', 'revolute', 'rod', 'crank', along(c, Z))
    .joint('wrist', 'revolute', 'slider', 'rod', along(s, Z))
    .joint('slide', 'slider', 'slider', 'ground', along(s, [1, 0, 0], Z));
}

/** A carriage on two parallel rails: the second one adds nothing. */
export const twoRails = (): Model =>
  new Model()
    .part('base', IDENTITY_FRAME, true)
    .part('carriage', at([10, 25, 5]))
    .joint('rail 1', 'slider', 'carriage', 'base', along([10, 0, 5], [1, 0, 0], Z))
    .joint('rail 2', 'slider', 'carriage', 'base', along([10, 50, 5], [1, 0, 0], Z));

/**
 * 17 bodies in 7 groups: a six-bar, a slider-crank, a piston, a puck with a ball joint, a spatial
 * loop with two ball joints, a slide with a hinge and a block that is fixed: 14 freedoms, 4 loops.
 */
export function mixed(): Model {
  const m = new Model().part('base', IDENTITY_FRAME, true);
  const [q1, q2, q3]: Vec3[] = [
    [130, 50, 0],
    [170, 70, 0],
    [180, 0, 0],
  ] as [Vec3, Vec3, Vec3];
  m.part('a1', link(P0, P1)).part('a2', link(P1, P2)).part('a3', link(P2, P3));
  m.part('d1', link(req(q1), req(q2))).part('d2', link(req(q2), req(q3)));
  m.joint('A1', 'revolute', 'a1', 'base', along(P0, Z))
    .joint('A2', 'revolute', 'a2', 'a1', along(P1, Z))
    .joint('A3', 'revolute', 'a3', 'a2', along(P2, Z))
    .joint('A4', 'revolute', 'a3', 'base', along(P3, Z))
    .joint('D1', 'revolute', 'd1', 'a3', along(req(q1), Z))
    .joint('D2', 'revolute', 'd2', 'd1', along(req(q2), Z))
    .joint('D3', 'revolute', 'd2', 'base', along(req(q3), Z));
  const t = (50 * Math.PI) / 180;
  const b0: Vec3 = [0, 200, 0];
  const bc: Vec3 = [30 * Math.cos(t), 200 + 30 * Math.sin(t), 0];
  const bs: Vec3 = [bc[0] + Math.sqrt(80 ** 2 - (bc[1] - 200) ** 2), 200, 0];
  m.part('b1', link(b0, bc)).part('b2', link(bc, bs)).part('b3', at(bs));
  m.joint('B1', 'revolute', 'b1', 'base', along(b0, Z))
    .joint('B2', 'revolute', 'b2', 'b1', along(bc, Z))
    .joint('B3', 'revolute', 'b3', 'b2', along(bs, Z))
    .joint('B4', 'slider', 'b3', 'base', along(bs, [1, 0, 0], Z));
  m.part('e', at([300, 200, 10]));
  m.joint('E', 'cylindrical', 'e', 'base', along([300, 200, 0], Z));
  m.part('f1', at([0, 400, 0])).part('f2', at([0, 400, 20]));
  m.joint('F1', 'planar', 'f1', 'base', along([0, 400, 0], Z)).joint(
    'F2',
    'ball',
    'f2',
    'f1',
    along([0, 400, 20], Z),
  );
  const g: Vec3[] = [
    [400, 0, 0],
    [420, 15, 10],
    [500, 20, 40],
    [500, 0, 0],
  ];
  m.part('g1', link(req(g[0]), req(g[1])))
    .part('g2', link(req(g[1]), req(g[2])))
    .part('g3', link(req(g[3]), req(g[2]), [0, 1, 0]));
  m.joint('G1', 'revolute', 'g1', 'base', along(req(g[0]), Z))
    .joint('G2', 'ball', 'g2', 'g1', along(req(g[1]), Z))
    .joint('G3', 'ball', 'g2', 'g3', along(req(g[2]), Z))
    .joint('G4', 'revolute', 'g3', 'base', along(req(g[3]), [0, 1, 0]));
  m.part('h1', at([400, 200, 0])).part('h2', at([400, 200, 20]));
  m.joint('H1', 'slider', 'h1', 'base', along([400, 200, 0], [0, 1, 0], Z)).joint(
    'H2',
    'revolute',
    'h2',
    'h1',
    along([400, 200, 20], [1, 0, 0]),
  );
  m.part('block', at([600, 0, 0]), true);
  return m;
}

/**
 * One large group: links in a row on hinges, in a plane, and every `closed` links a ball joint to the ground
 * (each takes two freedoms and is one condition too many).
 */
export function chain(n: number, closed = 50): Model {
  const m = new Model().part('ground', IDENTITY_FRAME, true);
  const p = (k: number): Vec3 => [20 * k, 8 * Math.sin(k * 0.7), 0];
  for (let k = 0; k < n; k++) m.part(`l${k}`, link(p(k), p(k + 1)));
  for (let k = 0; k < n; k++) {
    m.joint(`r${k}`, 'revolute', `l${k}`, k === 0 ? 'ground' : `l${k - 1}`, along(p(k), Z));
  }
  for (let k = closed - 1; k < n; k += closed) {
    m.joint(`s${k}`, 'ball', `l${k}`, 'ground', along(p(k + 1), Z));
  }
  return m;
}

/** `n` levers, each on its own hinge. */
export function levers(n: number): Model {
  const m = new Model().part('plate', IDENTITY_FRAME, true);
  for (let k = 0; k < n; k++) {
    const o: Vec3 = [100 * (k % 10), 100 * Math.floor(k / 10), 30];
    m.part(`lever ${k}`, link(o, plus(o, [0, 40, 0]), [1, 0, 0]));
    m.joint(`hinge ${k}`, 'revolute', `lever ${k}`, 'plate', along(o, [1, 0, 0]));
  }
  return m;
}
