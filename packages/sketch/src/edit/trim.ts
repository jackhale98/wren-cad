/**
 * Trim and extend (PLAN §2.1, M3).
 *
 *  - `trimEntity` removes the picked piece of a line, arc or circle between its nearest
 *    intersections with other sketch geometry (construction and linked geometry included). With
 *    no intersection the entity is deleted; a circle needs two and becomes an arc (same id).
 *    Trimming the middle splits the entity: the original keeps the first piece, a new entity the
 *    other, tied to the original (collinear, or same centre and radius).
 *  - `extendEntity` moves the free end of a line or arc nearest the pick to the next intersection.
 *  - M3.5: ellipses, elliptic arcs and splines trim and extend as described in curve-ops.ts, and
 *    every curve stops at them too.
 *
 * Rewiring: every new end is attached where it was cut, with `coincident` when it lands on another
 * entity's end point and `pointOn` otherwise. What is said about the curve stays with what is left
 * of it: a line's length becomes the distance between the points it measured, and when the last
 * piece of one half of a split curve goes, its dimensions and relations go over to the other half.
 * Constraints that no longer apply are dropped and reported in `notes`: those on end points that
 * were trimmed away, `equal` length and `midpoint` of a shortened line, and an offset pair whose
 * target was trimmed (it would pull the end back).
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Id, SketchEntity, Vec2 } from '@wren-cad/contracts';
import { dist, type ParamCurve, TAU } from '../geometry';
import { aboutLength, deleteCurve, extendCurve, hitsOn, trimCurve } from './curve-ops';
import {
  arcEnd,
  arcStart,
  type Curve,
  carrierIntersections,
  onExtent,
  paramOf,
  paramRange,
  paramTol,
} from './curves';
import {
  coincidenceRoots,
  type EditOptions,
  refuse,
  type SketchData,
  SketchDraft,
  type SketchEditResult,
} from './draft';

interface Hit {
  t: number;
  p: Vec2;
  other: Id;
  /** An end point of `other` (or a sketch point) at the hit, for a coincident attachment. */
  point?: Id;
}

type Curved = Extract<SketchEntity, { kind: 'line' | 'arc' | 'circle' }>;

function editable(k: SketchDraft, id: Id, verb: 'trim' | 'extend'): SketchEntity | string {
  const e = k.get(id);
  if (!e) return 'That entity is not in the sketch';
  if (e.kind === 'point') return `A point can't be ${verb === 'trim' ? 'trimmed' : 'extended'}`;
  if (e.source) return `${k.name(id)} is linked to the model; unlink it to ${verb} it`;
  return e;
}

const isNewCurve = (e: SketchEntity) =>
  e.kind === 'ellipse' || e.kind === 'ellipticArc' || e.kind === 'bspline';

/** Points where other curves cross `id`'s carrier, on their own extents (sorted by parameter). */
function crossings(k: SketchDraft, id: Id, carrier: Curve, own: Curve): Hit[] {
  const tol = 1e-9 * k.scale;
  const ptol = 1e-7 * k.scale;
  const hits: Hit[] = [];
  const self = k.get(id) as Curved;
  const ownPoints = new Set<Id>(
    self.kind === 'circle'
      ? [self.center]
      : self.kind === 'arc'
        ? [self.start, self.end, self.center]
        : [self.start, self.end],
  );
  for (const o of k.entities) {
    if (o.id === id || (o.kind !== 'line' && o.kind !== 'arc' && o.kind !== 'circle')) continue;
    const oc = k.curve(o.id) as Curve;
    for (const p of carrierIntersections(carrier, oc)) {
      if (!onExtent(oc, p, tol)) continue;
      const ends = o.kind === 'line' ? [o.start, o.end] : o.kind === 'arc' ? [o.start, o.end] : [];
      const point = ends.find((pid) => dist(k.pos(pid), p) <= ptol);
      // The other curve ends on one of our own points: a connection, not a cut.
      if (point && ownPoints.has(point)) continue;
      hits.push({ t: paramOf(own, p), p, other: o.id, ...(point ? { point } : {}) });
    }
  }
  // Ellipses, elliptic arcs and splines cut it too (sampled + refined intersections).
  const span = k.scale * 4;
  const pc: ParamCurve =
    carrier.kind === 'line'
      ? (() => {
          const d: Vec2 = [carrier.b[0] - carrier.a[0], carrier.b[1] - carrier.a[1]];
          const l = Math.hypot(d[0], d[1]) || 1;
          const ext = span / l;
          return {
            t0: -ext,
            t1: 1 + ext,
            closed: false,
            at: (t: number): Vec2 => [carrier.a[0] + d[0] * t, carrier.a[1] + d[1] * t],
            d1: (): Vec2 => d,
            d2: (): Vec2 => [0, 0],
          };
        })()
      : {
          t0: 0,
          t1: TAU,
          closed: true,
          at: (t: number): Vec2 => [
            carrier.c[0] + carrier.r * Math.cos(t),
            carrier.c[1] + carrier.r * Math.sin(t),
          ],
          d1: (t: number): Vec2 => [-carrier.r * Math.sin(t), carrier.r * Math.cos(t)],
          d2: (t: number): Vec2 => [-carrier.r * Math.cos(t), -carrier.r * Math.sin(t)],
        };
  const extra = hitsOn(
    k,
    self,
    pc,
    carrier.kind === 'line' ? 64 : 128,
    (p) => paramOf(own, p),
    isNewCurve,
  );
  for (const h of extra) if (!ownPoints.has(h.point ?? '')) hits.push(h);
  hits.sort((a, b) => a.t - b.t);
  return hits;
}

function attach(k: SketchDraft, pid: Id, hit: Hit) {
  if (hit.point) k.constrain({ kind: 'coincident', a: pid, b: hit.point });
  else k.constrain({ kind: 'pointOn', point: pid, on: hit.other });
}

/**
 * Constraints that measure a line's length, after it changed. A dimension stays where it was if the
 * two points it measured are still there (`from`, `to`): it is the distance between them now.
 */
function settleLength(
  k: SketchDraft,
  lineId: Id,
  why: string,
  from: Id | null = null,
  to: Id | null = null,
) {
  for (const c of k.constraintsOn(lineId)) {
    if (k.addedConstraints.includes(c.id) || !aboutLength(k, c, lineId)) continue;
    if (from !== null && to !== null && c.kind === 'length') {
      const { line: _, ...rest } = c;
      k.updateConstraint({ ...rest, kind: 'distance', a: from, b: to });
    } else if (from !== null && to !== null && (c.kind === 'hDistance' || c.kind === 'vDistance'))
      k.updateConstraint({ ...c, a: from, b: to });
    else k.dropConstraint(c.id, why);
  }
}

/** Removes `id` from offsets that keep it as a target (its end no longer follows the source). */
export function releaseOffsetTarget(k: SketchDraft, id: Id, why: string) {
  for (const c of k.constraintsOn(id)) {
    if (c.kind !== 'offset' || !c.targets.includes(id)) continue;
    const keep = c.targets
      .map((t, i) => [c.sources[i] as Id, t] as const)
      .filter(([, t]) => t !== id);
    if (keep.length === 0) {
      k.dropConstraint(c.id, why);
      continue;
    }
    k.updateConstraint({ ...c, sources: keep.map(([s]) => s), targets: keep.map(([, t]) => t) });
    k.notes.push(`${k.name(id)} no longer follows ‘${k.label(c)}’: ${why}`);
  }
}

const pointsOf = (e: Curved): Id[] =>
  e.kind === 'circle'
    ? [e.center]
    : e.kind === 'arc'
      ? [e.center, e.start, e.end]
      : [e.start, e.end];

/**
 * Moves one end of a line or arc to a cut point (a new point; the old one goes if unused).
 * Returns the point that is left where the end was, if there is one.
 */
function moveEnd(k: SketchDraft, id: Id, which: 'start' | 'end', hit: Hit): Id | null {
  const e = k.get(id) as Extract<SketchEntity, { kind: 'line' | 'arc' }>;
  const old = e[which];
  const p = k.point(hit.p, e.construction);
  k.replace({ ...e, [which]: p });
  attach(k, p, hit);
  return k.dropIfOrphan(old, 'its end was trimmed away');
}

/** Moves tangency to `piece` where the tangent curve meets the piece rather than the original. */
function retargetTangents(k: SketchDraft, original: Id, piece: Id, movedEnd: Id) {
  const root = coincidenceRoots(k.constraints);
  for (const c of k.constraintsOn(original)) {
    if (c.kind !== 'tangent') continue;
    const other = c.a === original ? c.b : c.a;
    const o = k.get(other);
    if (!o || (o.kind !== 'line' && o.kind !== 'arc')) continue;
    if ([o.start, o.end].some((p) => root(p) === root(movedEnd))) {
      k.updateConstraint({
        ...c,
        a: c.a === original ? piece : c.a,
        b: c.b === original ? piece : c.b,
      });
    }
  }
}

/** Nearest cut parameters below and above `tp` among `ts` (strictly inside the extent). */
function bracket(hits: Hit[], tp: number, lo: number, hi: number, eps: number) {
  const inner = hits.filter((h) => h.t > lo + eps && h.t < hi - eps);
  let below: Hit | null = null;
  let above: Hit | null = null;
  for (const h of inner) {
    if (h.t < tp && (!below || h.t > below.t)) below = h;
    if (h.t > tp && (!above || h.t < above.t)) above = h;
  }
  return { below, above, inner };
}

export function trimEntity(
  sketch: SketchData,
  id: Id,
  pick: Vec2,
  options: EditOptions = {},
): SketchEditResult {
  const k = new SketchDraft(sketch, options);
  const any = editable(k, id, 'trim');
  if (typeof any === 'string') return refuse(any);
  if (isNewCurve(any)) return trimCurve(k, any, pick);
  const e = any as Curved;
  const name = k.name(id);
  const own = k.curve(id) as Curve;
  const carrier: Curve = own.kind === 'arc' ? { kind: 'circle', c: own.c, r: own.r } : own;
  const hits = crossings(k, id, carrier, own);
  const eps = paramTol(own, 1e-7 * k.scale);

  if (e.kind === 'circle' && own.kind === 'circle') {
    const angles: Hit[] = [];
    for (const h of hits)
      if (!angles.some((a) => Math.abs(a.t - h.t) < eps || Math.abs(a.t - h.t) > TAU - eps))
        angles.push(h);
    if (angles.length === 0) {
      deleteCurve(k, e, pointsOf(e));
      return k.finish(`Delete ${name}`);
    }
    if (angles.length === 1)
      return refuse(`${name} crosses only one curve; trimming a circle needs two`);
    const tp = paramOf(own, pick);
    // The cut just before the pick (going counter-clockwise) and just after it.
    let before = angles[angles.length - 1] as Hit;
    let after = angles[0] as Hit;
    for (const h of angles) {
      if (h.t < tp) before = h;
    }
    for (const h of [...angles].reverse()) {
      if (h.t > tp) after = h;
    }
    k.cutOut(id, before.p, after.p);
    const s = k.point(after.p, e.construction);
    const t = k.point(before.p, e.construction);
    k.replace({
      id,
      kind: 'arc',
      construction: e.construction,
      center: e.center,
      start: s,
      end: t,
    });
    attach(k, s, after);
    attach(k, t, before);
    releaseOffsetTarget(k, id, `${name} is now an arc`);
    dropOffsetSource(k, id, `${name} is now an arc`);
    return k.finish(`Trim ${name}`);
  }

  if (e.kind === 'circle' || own.kind === 'circle') return refuse(`${name} can't be trimmed`);
  const range = paramRange(own);
  let tp = paramOf(own, pick);
  if (own.kind === 'arc' && tp > range)
    tp = dist(pick, arcStart(own)) < dist(pick, arcEnd(own)) ? 0 : range;
  tp = Math.min(range, Math.max(0, tp));
  const { below, above, inner } = bracket(hits, tp, 0, range, eps);
  if (inner.length === 0) {
    deleteCurve(k, e, pointsOf(e));
    return k.finish(`Delete ${name}`);
  }
  k.cutOut(id, below?.p ?? null, above?.p ?? null);
  let from: Id | null = e.start;
  let to: Id | null = e.end;
  if (!below && above) {
    from = moveEnd(k, id, 'start', above);
  } else if (below && !above) {
    to = moveEnd(k, id, 'end', below);
  } else if (below && above) {
    // Split: the original keeps [start, below], a new entity takes [above, end].
    const farEnd = e.end;
    const a = k.point(below.p, e.construction);
    const b = k.point(above.p, e.construction);
    k.replace({ ...e, end: a });
    const piece =
      e.kind === 'line'
        ? k.line(b, farEnd, e.construction)
        : k.arc(e.center, b, farEnd, e.construction);
    attach(k, a, below);
    attach(k, b, above);
    if (e.kind === 'line') {
      k.constrain({ kind: 'pointOn', point: b, on: id });
      k.constrain({ kind: 'pointOn', point: farEnd, on: id });
    } else {
      k.constrain({ kind: 'equal', a: id, b: piece });
    }
    retargetTangents(k, id, piece, farEnd);
  }
  if (e.kind === 'line') settleLength(k, id, `${name} was trimmed`, from, to);
  releaseOffsetTarget(k, id, `${name} was trimmed`);
  return k.finish(`Trim ${name}`);
}

/** Offsets whose pair (circle → circle) no longer matches after a circle became an arc. */
function dropOffsetSource(k: SketchDraft, id: Id, why: string) {
  for (const c of k.constraintsOn(id)) {
    if (c.kind !== 'offset') continue;
    const keep = c.targets
      .map((t, i) => [c.sources[i] as Id, t] as const)
      .filter(([s]) => s !== id);
    if (keep.length === c.targets.length) continue;
    if (keep.length === 0) k.dropConstraint(c.id, why);
    else {
      k.updateConstraint({ ...c, sources: keep.map(([s]) => s), targets: keep.map(([, t]) => t) });
      k.notes.push(`‘${k.label(c)}’ no longer offsets ${k.name(id)}: ${why}`);
    }
  }
}

export function extendEntity(
  sketch: SketchData,
  id: Id,
  pick: Vec2,
  options: EditOptions = {},
): SketchEditResult {
  const k = new SketchDraft(sketch, options);
  const any = editable(k, id, 'extend');
  if (typeof any === 'string') return refuse(any);
  if (isNewCurve(any)) return extendCurve(k, any, pick);
  const e = any as Curved;
  if (e.kind === 'circle') return refuse('A circle has no ends to extend');
  const name = k.name(id);
  const own = k.curve(id) as Exclude<Curve, { kind: 'circle' }>;
  const startPos = own.kind === 'line' ? own.a : arcStart(own);
  const endPos = own.kind === 'line' ? own.b : arcEnd(own);
  const which: 'start' | 'end' = dist(pick, startPos) <= dist(pick, endPos) ? 'start' : 'end';
  const pid = e[which];
  const others = k.pointUsers(pid, id);
  if (others.length > 0) {
    return refuse(
      `That end of ${name} is connected to ${k.name(others[0]?.id as Id)}; extend a free end`,
    );
  }
  const carrier: Curve = own.kind === 'arc' ? { kind: 'circle', c: own.c, r: own.r } : own;
  const hits = crossings(k, id, carrier, own);
  const eps = paramTol(own, 1e-7 * k.scale);
  let best: Hit | null = null;
  for (const h of hits) {
    if (own.kind === 'line') {
      if (which === 'end' && h.t > 1 + eps && (!best || h.t < best.t)) best = h;
      if (which === 'start' && h.t < -eps && (!best || h.t > best.t)) best = h;
    } else {
      // Arc parameters: (sweep, 2π) lies beyond both ends; the end grows CCW, the start CW.
      if (!(h.t > own.sweep + eps && h.t < TAU - eps)) continue;
      if (which === 'end' && (!best || h.t < best.t)) best = h;
      if (which === 'start' && (!best || h.t > best.t)) best = h;
    }
  }
  if (!best) return refuse(`Nothing to extend ${name} to`);
  for (const c of k.constraintsOn(pid)) k.dropConstraint(c.id, `the end of ${name} moved`);
  k.setPos(pid, best.p);
  attach(k, pid, best);
  if (e.kind === 'line') settleLength(k, id, `${name} was extended`);
  releaseOffsetTarget(k, id, `${name} was extended`);
  return k.finish(`Extend ${name}`);
}
