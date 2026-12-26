// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Moves of an assembly that are asked for by a value or by a new mate (M6 6.4, ADR-115). They are
 * joints that hold only while the move is worked out. What was asked for comes out exactly, or
 * nothing moves: null. Body 0 is what does not move.
 */

import type { Frame, Vec3 } from '@wren-cad/contracts';
import { composeFrames, IDENTITY_FRAME, invertFrame } from '../frames';
import { axesOf, dot, type Holds, minus, plus, snap } from './joint';
import { HOLDS_WITHIN, type Joint, JointSystem } from './system';

/** Where every body goes. */
export type Placed = Frame[];

const FULL: Holds = { along: [true, true, true], turn: 'all' };
const TURN: Holds = { along: [false, false, false], turn: 'all' };
const ALONG: readonly Holds[] = [0, 1, 2].map((k) => ({
  along: [k === 0, k === 1, k === 2],
  turn: 'free',
}));

/** The joints of `s` that hold. */
const held = (s: JointSystem): Joint[] => s.joints.filter((_, j) => !s.aside.has(j));
const placed = (s: JointSystem): Placed => s.bodies.map((b) => b.frame);

/** From where the bodies of `s` are to where these joints hold too. */
function bring(s: JointSystem, more: readonly Joint[], still = -1): JointSystem | null {
  const bodies = s.bodies.map((b, i) => (i === still ? { ...b, fixed: true } : b));
  const next = new JointSystem(bodies, [...held(s), ...more]);
  return next.bring() ? next : null;
}

/** Everything that hangs on `base`, moved as it is. */
function carry(s: JointSystem, base: number, by: Frame): Placed {
  return s.bodies.map(({ frame }, i) => (s.baseOf(i) === base ? composeFrames(by, frame) : frame));
}

/**
 * Where a new joint puts things: `a` goes to `b` with all that hangs on it, or `b` to `a` when only
 * `a` hangs on something fixed. Where the two hang together already, `b` stays if it can.
 */
export function join(s: JointSystem, j: Joint): Placed | null {
  const { a, b, holds } = j;
  const [ba, bb] = [s.baseOf(a), s.baseOf(b)];
  if (a !== b && ba !== bb) {
    const by = snap(holds, composeFrames(s.frame(a), j.fa), composeFrames(s.frame(b), j.fb));
    return ba >= 0 ? carry(s, ba, by) : carry(s, bb, invertFrame(by));
  }
  const next = bring(s, [j], b) ?? bring(s, [j]);
  return next && placed(next);
}

/** Goes there in steps, so that a linkage stays folded the way it is; each step from the last. */
function go(s: JointSystem, steps: number, pins: (part: number) => Joint[]): Placed | null {
  let at: JointSystem | null = s;
  for (let k = 1; k <= steps && at; k++) {
    const next: JointSystem | null = bring(s === at ? s : without(at, s), pins(k / steps));
    at = next;
  }
  return at && placed(at);
}

/** The bodies as `at` has them, with the joints of `s` alone. */
const without = (at: JointSystem, s: JointSystem): JointSystem =>
  new JointSystem(at.bodies, held(s));

/** The first of these that works; the last one also straight there. */
function first(
  s: JointSystem,
  steps: number,
  tries: readonly ((part: number) => Joint[])[],
): Placed | null {
  for (const pins of tries) {
    const r = go(s, steps, pins);
    if (r) return r;
  }
  const last = tries[tries.length - 1];
  return last && steps > 1 ? go(s, 1, last) : null;
}

/** Holds a frame that is on `body` at a target; both in the assembly's frame. */
function pin(s: JointSystem, body: number, holds: Holds, at: Frame, target: Frame): Joint {
  const to = Math.max(0, s.baseOf(body));
  const local = (i: number, f: Frame) => composeFrames(invertFrame(s.frame(i)), f);
  return { a: body, b: to, holds, fa: local(body, at), fb: local(to, target) };
}

const MOST_STEPS = 24;
const stepsFor = (angle: number): number =>
  Math.min(MOST_STEPS, Math.max(1, Math.ceil(Math.abs(angle) / (Math.PI / 12))));

/** Moves what is at `at` on `body` along one of the assembly's axes, and nothing else if it can. */
export function moveAlong(
  s: JointSystem,
  body: number,
  at: Frame,
  axis: 0 | 1 | 2,
  by: number,
): Placed | null {
  const u: Vec3 = [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0];
  const base = s.baseOf(body);
  const whole = (): Placed => carry(s, base, { ...IDENTITY_FRAME, origin: plus([0, 0, 0], u, by) });
  if (!s.freedom().loose[body]) return base < 0 ? null : whole();
  const to = (part: number): Vec3 => plus(at.origin, u, by * part);
  const coordinate = (part: number) =>
    pin(s, body, ALONG[axis]!, at, { ...IDENTITY_FRAME, origin: to(part) });
  const r = first(s, 4, [
    (part) => [pin(s, body, FULL, at, { ...at, origin: to(part) })],
    (part) => [coordinate(part), pin(s, body, TURN, at, at)],
    (part) => [coordinate(part)],
  ]);
  return r ?? (base < 0 ? null : whole());
}

/** Turns `body` by `angle` about a unit axis through `at`, whose origin stays where it is if it can. */
export function turnAbout(
  s: JointSystem,
  body: number,
  at: Frame,
  axis: Vec3,
  angle: number,
): Placed | null {
  const turn = (part: number): Frame => {
    const t = { ...at, origin: [0, 0, 0] as Vec3 };
    return { ...composeFrames(spin(axis, angle * part), t), origin: at.origin };
  };
  const base = s.baseOf(body);
  const whole = (): Placed => carry(s, base, composeFrames(turn(1), invertFrame(at)));
  if (!s.freedom().loose[body]) return base < 0 ? null : whole();
  const r = first(s, stepsFor(angle), [
    (part) => [pin(s, body, FULL, at, turn(part))],
    (part) => [pin(s, body, TURN, at, turn(part))],
  ]);
  return r ?? (base < 0 ? null : whole());
}

/** The rotation by `angle` about a unit axis through the origin. */
function spin(k: Vec3, angle: number): Frame {
  const [c, n] = [Math.cos(angle), Math.sin(angle)];
  const t = 1 - c;
  return {
    origin: [0, 0, 0],
    x: [c + t * k[0] * k[0], t * k[0] * k[1] + n * k[2], t * k[0] * k[2] - n * k[1]],
    z: [t * k[0] * k[2] + n * k[1], t * k[1] * k[2] - n * k[0], c + t * k[2] * k[2]],
  };
}

/** Where `a`'s frame is on its target: along z, and the turn about it in (−π, π]. */
export function measure(a: Frame, target: Frame): { distance: number; angle: number } {
  const [x, y, z] = axesOf(target);
  return {
    distance: dot(minus(a.origin, target.origin), z),
    angle: Math.atan2(dot(a.x, y), dot(a.x, x)),
  };
}

/** Moves what a joint leaves free to a value: mm along its z axis, or rad about it. */
export function drive(
  s: JointSystem,
  j: Joint,
  key: 'distance' | 'angle',
  value: number,
): Placed | null {
  const a = composeFrames(s.frame(j.a), j.fa);
  const b = composeFrames(s.frame(j.b), j.fb);
  const now = measure(a, b);
  const back = composeFrames(invertFrame(b), a).origin;
  let by = value - now[key];
  if (key === 'angle') by -= 2 * Math.PI * Math.round(by / (2 * Math.PI)); // the short way round
  const target = (part: number): Frame => {
    const angle = now.angle + (key === 'angle' ? by * part : 0);
    const z = back[2] + (key === 'distance' ? by * part : 0);
    return composeFrames(j.fb, {
      origin: [back[0], back[1], z],
      x: [Math.cos(angle), Math.sin(angle), 0],
      z: [0, 0, 1],
    });
  };
  const only = key === 'angle' ? TURN : ALONG[2]!;
  return first(s, key === 'angle' ? stepsFor(by) : 4, [
    (part) => [{ ...j, holds: FULL, fb: target(part) }],
    (part) => [{ ...j, holds: only, fb: target(part) }],
  ]);
}

/** Of a joint between two frames: do they lie as it wants? */
export const holdsAt = (off: { distance: number; angle: number }): boolean =>
  off.distance <= HOLDS_WITHIN.distance && off.angle <= HOLDS_WITHIN.angle;
