/**
 * Values measured from anchors alone (M6, dimensions in drawings of assemblies): the refs of such a
 * dimension are on different parts, which no regen has together. The rules are the regen's
 * (`annotation-geometry.ts` in kernel-client); what an anchor does not say (where a sphere's or a
 * curve's extreme is) is refused with the reason, never approximated.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Annotation, AnnotationAnchor, Frame, RefPoint, Vec3 } from '@wren-cad/contracts';

export type Unmeasurable = { reason: string; hint?: string };

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Vec3) => Math.hypot(...a);
const unit = (a: Vec3): Vec3 => scale(a, 1 / (norm(a) || 1));
const middle = (a: Vec3, b: Vec3): Vec3 => scale(add(a, b), 0.5);

/** A direction of a part, where the part is. */
export function turned(f: Frame, d: Vec3): Vec3 {
  const y = cross(f.z, f.x);
  return add(add(scale(f.x, d[0]), scale(y, d[1])), scale(f.z, d[2]));
}

/** An anchor of a part, where the part is. */
export function anchorIn(f: Frame, a: AnnotationAnchor): AnnotationAnchor {
  const p = (v: Vec3) => add(f.origin, turned(f, v));
  const d = (v: Vec3) => turned(f, v);
  switch (a.kind) {
    case 'point':
      return { ...a, at: p(a.at) };
    case 'line':
      return { ...a, a: p(a.a), b: p(a.b) };
    case 'circle':
      return {
        ...a,
        center: p(a.center),
        normal: d(a.normal),
        ...(a.start ? { start: p(a.start) } : {}),
        ...(a.end ? { end: p(a.end) } : {}),
      };
    case 'axis':
      return { ...a, origin: p(a.origin), direction: d(a.direction) };
    case 'plane':
      return { ...a, origin: p(a.origin), normal: d(a.normal), outline: a.outline.map(p) };
    case 'curve':
      return { ...a, points: a.points.map(p) };
    case 'torus':
      return { ...a, center: p(a.center), axis: d(a.axis) };
  }
}

const isExtreme = (at: RefPoint): at is 'min' | 'max' => at === 'min' || at === 'max';

const NO_EXTREME: Unmeasurable = {
  reason: 'Only a circle or a straight edge has an extreme point here',
  hint: 'Measure this reference itself, or pick a circle or a straight edge.',
};

/** The extreme point along `direction`: `max` the farthest along it, `min` the farthest against it. */
export function extremeOf(
  a: AnnotationAnchor,
  at: 'min' | 'max',
  direction: Vec3,
): Vec3 | Unmeasurable {
  const d = scale(unit(direction), at === 'max' ? 1 : -1);
  if (a.kind === 'line') {
    const s = dot(sub(a.b, a.a), d);
    return Math.abs(s) <= 1e-9 * (1 + norm(sub(a.b, a.a))) ? middle(a.a, a.b) : s > 0 ? a.b : a.a;
  }
  if (a.kind === 'circle') {
    const across = sub(d, scale(a.normal, dot(d, a.normal)));
    return norm(across) < 1e-9 ? a.center : add(a.center, scale(unit(across), a.radius));
  }
  return NO_EXTREME;
}

/** The point a linear dimension along a direction measures a ref from. */
function measuringPoint(a: AnnotationAnchor): Vec3 | null {
  switch (a.kind) {
    case 'point':
      return a.at;
    case 'line':
      return middle(a.a, a.b);
    case 'circle':
      return a.center;
    case 'axis':
      return add(a.origin, scale(a.direction, (a.extent[0] + a.extent[1]) / 2));
    case 'plane':
      return a.origin;
    case 'curve':
    case 'torus':
      return null;
  }
}

const pointOf = (a: AnnotationAnchor): Vec3 | null =>
  a.kind === 'point' ? a.at : a.kind === 'circle' ? a.center : null;

/** Through its middle, where being off parallel by what mates allow says least. */
const lineOf = (a: AnnotationAnchor): { o: Vec3; d: Vec3 } | null =>
  a.kind === 'line'
    ? { o: middle(a.a, a.b), d: unit(sub(a.b, a.a)) }
    : a.kind === 'axis'
      ? { o: measuringPoint(a) as Vec3, d: unit(a.direction) }
      : null;

/**
 * The sine of the angle up to which two directions are parallel. The places of components come from
 * mates, which hold within 1e-6 rad, or from a file, whose frames are square within 1e-6.
 */
const PARALLEL = 2e-6;
const sine = (a: Vec3, b: Vec3) => norm(cross(unit(a), unit(b)));
const NOT_PARALLEL: Unmeasurable = {
  reason: 'The two references are not parallel',
  hint: 'Choose a direction, or pick parallel faces or edges.',
};
const NO_VALUE: Unmeasurable = {
  reason: 'The distance between these references could not be measured',
};

/** The separation of parallel planes or lines, or of one of them and a point. */
function separation(a: AnnotationAnchor, b: AnnotationAnchor): number | Unmeasurable {
  const [plane, other] = a.kind === 'plane' ? [a, b] : b.kind === 'plane' ? [b, a] : [null, b];
  if (plane) {
    const normal = unit(plane.normal);
    if (other.kind === 'plane')
      return sine(plane.normal, other.normal) > PARALLEL
        ? NOT_PARALLEL
        : Math.abs(dot(sub(other.origin, plane.origin), normal));
    const line = lineOf(other);
    // The sine of the angle between a line and a plane is the cosine of that to its normal.
    if (line && Math.abs(dot(line.d, normal)) > PARALLEL) return NOT_PARALLEL;
    const p = line?.o ?? pointOf(other);
    return p ? Math.abs(dot(sub(p, plane.origin), normal)) : NOT_PARALLEL;
  }
  const [la, lb] = [lineOf(a), lineOf(b)];
  if (la && lb) {
    if (sine(la.d, lb.d) > PARALLEL) return NOT_PARALLEL;
    return norm(cross(sub(lb.o, la.o), la.d));
  }
  const line = la ?? lb;
  const p = pointOf(la ? b : a);
  if (line && p) return norm(cross(sub(p, line.o), line.d));
  return {
    reason: 'A distance between two points needs a direction',
    hint: 'Choose a horizontal or vertical direction, or use an aligned dimension.',
  };
}

/**
 * Two straight edges of one component that meet have the angle of their corner, others the one
 * between the lines: edges of two components that happen to touch are no corner of anything.
 */
function cornerOf(a: AnnotationAnchor, b: AnnotationAnchor): number | null {
  if (a.kind !== 'line' || b.kind !== 'line') return null;
  const tol = 1e-6 * (1 + norm(sub(a.b, a.a)));
  for (const [p, q] of [
    [a.a, a.b],
    [a.b, a.a],
  ] as const)
    for (const [r, s] of [
      [b.a, b.b],
      [b.b, b.a],
    ] as const)
      if (norm(sub(p, r)) <= tol) return Math.acos(clamp(dot(unit(sub(q, p)), unit(sub(s, r)))));
  return null;
}

const sameComponent = (a: Annotation): boolean =>
  a.refs[0]?.path?.join('/') === a.refs[1]?.path?.join('/');

const clamp = (x: number) => Math.max(-1, Math.min(1, x));

/**
 * What a linear, aligned or ordinate dimension or an angle measures. The anchors are the refs' for
 * their `at` (one at `min` or `max` is the ref itself). Undefined for a kind that has no value of
 * its own; a radius and a diameter are read by the regen, from their one part.
 */
export function measureAnchors(
  a: Annotation,
  anchors: readonly AnnotationAnchor[],
): number | Unmeasurable | undefined {
  const [p, q] = anchors;
  const at = (i: number): RefPoint => a.at?.[i] ?? 'self';
  switch (a.kind) {
    case 'linear':
    case 'ordinate': {
      if (!p || !q) return { reason: 'A dimension needs two references' };
      if (!a.direction)
        return isExtreme(at(0)) || isExtreme(at(1))
          ? { reason: 'An extreme point needs a direction' }
          : separation(p, q);
      const d = unit(a.direction);
      const ends: Vec3[] = [];
      for (const [i, x] of [p, q].entries()) {
        const of = at(i);
        const end = isExtreme(of) ? extremeOf(x, of, d) : (measuringPoint(x) ?? NO_VALUE);
        if (!Array.isArray(end)) return end;
        ends.push(end);
      }
      return Math.abs(dot(sub(ends[1] as Vec3, ends[0] as Vec3), d));
    }
    case 'aligned': {
      const [x, y] = [p && pointOf(p), q && pointOf(q)];
      return x && y ? norm(sub(y, x)) : NO_VALUE;
    }
    case 'angle': {
      const dir = (x: AnnotationAnchor | undefined, i: number) =>
        x?.kind === 'plane'
          ? { d: x.normal, plane: at(i) !== 'axis' }
          : x && lineOf(x)
            ? { d: (lineOf(x) as { d: Vec3 }).d, plane: false }
            : null;
      const [x, y] = [dir(p, 0), dir(q, 1)];
      if (!p || !q || !x || !y)
        return {
          reason: 'An angle is measured between straight edges, flat faces or axes',
          hint: 'Pick two straight edges, flat faces or axes.',
        };
      const c = clamp(dot(unit(x.d), unit(y.d)));
      const between =
        x.plane && y.plane
          ? Math.acos(c)
          : x.plane !== y.plane
            ? Math.asin(Math.abs(c))
            : ((sameComponent(a) ? cornerOf(p, q) : null) ?? Math.acos(Math.abs(c)));
      return a.measure === 'supplement' ? Math.PI - between : between;
    }
    default:
      return undefined;
  }
}
