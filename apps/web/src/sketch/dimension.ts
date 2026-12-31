/**
 * Dimension tool (PLAN §2.1, §9.4 `D`): which driving dimension a set of picked sketch entities
 * makes, its current measured value, where its label sits, and its display text. Picks may include
 * the sketch's origin and axes (`@origin`, `@x`, `@y`, ADR-017).
 */

import {
  type DimensionConstraint,
  type Id,
  isDimension,
  type SketchConstraint,
  type SketchEntity,
  type Vec2,
} from '@wren-cad/contracts';
import {
  entityPoints,
  indexEntities,
  isSketchReference,
  newId,
  SKETCH_ORIGIN,
} from '@wren-cad/sketch';
import type { SketchData } from './draw';
import { entitiesWithReferences } from './references';

type Index = ReadonlyMap<Id, SketchEntity>;

/** Entities by id, the origin and axes included. */
const refIndex = (sketch: SketchData): Index =>
  indexEntities(entitiesWithReferences(sketch.entities));

const pos = (index: Index, id: Id): Vec2 | null => {
  const e = index.get(id);
  return e?.kind === 'point' ? [e.x, e.y] : null;
};
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const len = (a: Vec2) => Math.hypot(a[0], a[1]);
const mid = (a: Vec2, b: Vec2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

function lineEnds(index: Index, id: Id): [Vec2, Vec2] | null {
  const l = index.get(id);
  if (l?.kind !== 'line') return null;
  const a = pos(index, l.start);
  const b = pos(index, l.end);
  return a && b ? [a, b] : null;
}

function radiusOf(index: Index, id: Id): number | null {
  const e = index.get(id);
  if (e?.kind === 'circle') return e.radius;
  if (e?.kind === 'arc') {
    const c = pos(index, e.center);
    const s = pos(index, e.start);
    return c && s ? len(sub(s, c)) : null;
  }
  return null;
}

/** Distance from p to the infinite line through a, b. */
function pointLine(p: Vec2, [a, b]: [Vec2, Vec2]): number {
  const d = sub(b, a);
  const l = len(d);
  if (l < 1e-12) return len(sub(p, a));
  return Math.abs((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]) / l;
}

/** A dimension without id/value/driving/label (distributes over the union). */
export type DimensionDraft = DimensionConstraint extends infer C
  ? C extends DimensionConstraint
    ? Omit<C, 'id' | 'value' | 'driving' | 'label'>
    : never
  : never;

/**
 * A direction from `corner` into the sector between two lines as they are drawn. An axis runs both
 * ways: the way that makes the smaller angle.
 */
function between(a: Id, la: [Vec2, Vec2], b: Id, lb: [Vec2, Vec2], corner: Vec2): Vec2 {
  const towards = (l: [Vec2, Vec2]): Vec2 => {
    const far = len(sub(l[1], corner)) >= len(sub(l[0], corner)) ? l[1] : l[0];
    const d = sub(far, corner);
    return [d[0] / len(d), d[1] / len(d)];
  };
  const p = towards(la);
  const q = towards(lb);
  const other = p[0] * q[0] + p[1] * q[1] < 0 && (isSketchReference(a) || isSketchReference(b));
  return other ? [p[0] - q[0], p[1] - q[1]] : [p[0] + q[0], p[1] + q[1]];
}

/**
 * The angle between two lines in the sector where `at` is: the one its label is put into, as in
 * other CAD programs. Four sectors, two values: `reversed` tells them apart. Always below 180°.
 */
function angleIn(index: Index, a: Id, b: Id, at: Vec2 | null): DimensionDraft | null {
  const la = lineEnds(index, a);
  const lb = lineEnds(index, b);
  if (!la || !lb) return null;
  const u = sub(la[1], la[0]);
  const v = sub(lb[1], lb[0]);
  const cross = (p: Vec2, q: Vec2) => p[0] * q[1] - p[1] * q[0];
  const det = cross(u, v);
  if (det === 0) return null;
  // `at` seen from where the lines meet, in parts of u and v: the signs say which sector it is in.
  const s = cross(sub(lb[0], la[0]), v) / det;
  const corner: Vec2 = [la[0][0] + s * u[0], la[0][1] + s * u[1]];
  const w = at ? sub(at, corner) : between(a, la, b, lb, corner);
  const reversed = cross(w, v) / det < 0 !== cross(u, w) / det < 0;
  // Counter-clockwise from the first to the second.
  const [first, second] = det > 0 !== reversed ? [a, b] : [b, a];
  return { kind: 'angle', a: first, b: second, ...(reversed ? { reversed } : {}) };
}

/** A circle or arc as its centre point; everything else as it is. */
function centred(index: Index, e: SketchEntity): SketchEntity {
  return e.kind === 'circle' || e.kind === 'arc' ? (index.get(e.center) ?? e) : e;
}

/**
 * The dimension for picked entities: line → length; circle → diameter; arc → radius; two points
 * → distance; point + line → distance; two lines → distance when parallel, else angle. With a
 * second pick, a circle or arc counts as its centre.
 * Reference geometry: origin ↔ point as two points; axis ↔ point the perpendicular distance;
 * axis ↔ line an angle (distance when parallel). A reference alone, or two references, make no dimension.
 */
export function dimensionFor(
  sketch: SketchData,
  picks: readonly Id[],
  at: Vec2 | null = null,
): DimensionDraft | null {
  const index = refIndex(sketch);
  let [a, b] = picks.map((id) => index.get(id));
  if (!a) return null;
  if (isSketchReference(a.id) && (!b || isSketchReference(b.id))) return null;
  if (b && isSketchReference(b.id) && !isSketchReference(a.id)) [a, b] = [b, a];
  if (!b) {
    if (a.kind === 'line') return { kind: 'length', line: a.id };
    if (a.kind === 'circle') return { kind: 'diameter', curve: a.id };
    if (a.kind === 'arc') return { kind: 'radius', curve: a.id };
    return null;
  }
  // Where a hole or a round corner is: its centre, whichever part of it was picked.
  [a, b] = [centred(index, a), centred(index, b)];
  if (a.id === b.id) return null;
  if (a.kind === 'point' && b.kind === 'point') return { kind: 'distance', a: a.id, b: b.id };
  if (a.kind === 'point' && b.kind !== 'point') return { kind: 'distance', a: a.id, b: b.id };
  if (b.kind === 'point' && a.kind !== 'point') return { kind: 'distance', a: b.id, b: a.id };
  if (a.kind === 'line' && b.kind === 'line') {
    const la = lineEnds(index, a.id);
    const lb = lineEnds(index, b.id);
    if (!la || !lb) return null;
    const u = sub(la[1], la[0]);
    const v = sub(lb[1], lb[0]);
    const sin = Math.abs(u[0] * v[1] - u[1] * v[0]) / (len(u) * len(v) || 1);
    return sin < Math.sin((1 * Math.PI) / 180)
      ? { kind: 'distance', a: a.id, b: b.id }
      : angleIn(index, a.id, b.id, at);
  }
  return null;
}

/**
 * Horizontal or vertical distance by where the label is placed (PLAN §2.1, as in most CAD): for
 * two points — or an oblique line — a label above/below their span measures horizontally, a label
 * left/right of it vertically, anywhere else (or `aligned`, e.g. Shift held) stays aligned. The
 * points are ordered so the value is positive. Axis-aligned lines keep their length.
 */
export function dimensionAt(
  sketch: SketchData,
  picks: readonly Id[],
  at: Vec2 | null,
  options: { aligned?: boolean } = {},
): DimensionDraft | null {
  const base = dimensionFor(sketch, picks, at);
  if (!base || !at || options.aligned) return base;
  const index = refIndex(sketch);
  const across = acrossCentreLine(index, base, at);
  if (across) return across;
  let ends: [Id, Id] | null = null;
  if (base.kind === 'distance') {
    const ea = index.get(base.a);
    const eb = index.get(base.b);
    if (ea?.kind === 'point' && eb?.kind === 'point') ends = [ea.id, eb.id];
  } else if (base.kind === 'length') {
    const l = index.get(base.line);
    if (l?.kind === 'line') ends = [l.start, l.end];
    const le = lineEnds(index, base.line);
    // Horizontal/vertical lines: their length already is the h/v distance.
    if (le && (Math.abs(le[0][0] - le[1][0]) < 1e-6 || Math.abs(le[0][1] - le[1][1]) < 1e-6))
      ends = null;
  }
  if (!ends) return base;
  const pa = pos(index, ends[0]);
  const pb = pos(index, ends[1]);
  if (!pa || !pb) return base;
  const [x0, x1] = [Math.min(pa[0], pb[0]), Math.max(pa[0], pb[0])];
  const [y0, y1] = [Math.min(pa[1], pb[1]), Math.max(pa[1], pb[1])];
  const m = 0.02 * Math.max(x1 - x0, y1 - y0, 1e-6);
  const outX = at[0] < x0 - m || at[0] > x1 + m;
  const outY = at[1] < y0 - m || at[1] > y1 + m;
  let kind: 'hDistance' | 'vDistance' | null = null;
  if (outY && !outX && x1 - x0 > 1e-9) kind = 'hDistance';
  else if (outX && !outY && y1 - y0 > 1e-9) kind = 'vDistance';
  if (!kind) return base;
  const axis = kind === 'hDistance' ? 0 : 1;
  const [a, b] = (pb[axis] as number) >= (pa[axis] as number) ? ends : [ends[1], ends[0]];
  return { kind, a, b };
}

/** A line that other geometry can be symmetric about: construction, or an axis of the sketch. */
export function isCentreLine(sketch: SketchData, id: Id): boolean {
  const e = refIndex(sketch).get(id);
  return e?.kind === 'line' && (e.construction || isSketchReference(e.id));
}

/**
 * A distance to a centre line whose label is put beyond that line: the diameter about it, as in
 * other CAD programs. It is how the profile of a turned part gets its diameters.
 */
function acrossCentreLine(index: Index, d: DimensionDraft, at: Vec2): DimensionDraft | null {
  if (d.kind !== 'distance') return null;
  const centre = (id: Id) => {
    const e = index.get(id);
    return e?.kind === 'line' && (e.construction || isSketchReference(e.id));
  };
  if (centre(d.a) === centre(d.b)) return null;
  const [a, b] = centre(d.b) ? [d.a, d.b] : [d.b, d.a];
  const axis = lineEnds(index, b);
  const from = pos(index, a) ?? lineEnds(index, a)?.[0];
  if (!axis || !from) return null;
  const side = (p: Vec2) => {
    const u = sub(axis[1], axis[0]);
    const v = sub(p, axis[0]);
    return u[0] * v[1] - u[1] * v[0];
  };
  return side(at) * side(from) < 0 ? { kind: 'distance', a, b, across: true } : null;
}

/** Current value of a dimension (mm or rad), or null if its entities are missing. */
export function measure(sketch: SketchData, d: DimensionDraft): number | null {
  if (d.kind === 'distance' && d.across) {
    const half = measure(sketch, { kind: 'distance', a: d.a, b: d.b });
    return half === null ? null : 2 * half;
  }
  const index = refIndex(sketch);
  switch (d.kind) {
    case 'length': {
      const l = lineEnds(index, d.line);
      return l ? len(sub(l[1], l[0])) : null;
    }
    case 'radius':
      return radiusOf(index, d.curve);
    case 'diameter': {
      const r = radiusOf(index, d.curve);
      return r === null ? null : 2 * r;
    }
    case 'angle': {
      const la = lineEnds(index, d.a);
      const lb = lineEnds(index, d.b);
      if (!la || !lb) return null;
      const u = sub(la[1], la[0]);
      const v = d.reversed ? sub(lb[0], lb[1]) : sub(lb[1], lb[0]);
      let t = Math.atan2(v[1], v[0]) - Math.atan2(u[1], u[0]);
      t = ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      return t;
    }
    case 'distance':
    case 'hDistance':
    case 'vDistance': {
      const pa = pos(index, d.a);
      const eb = index.get(d.b);
      if (d.kind !== 'distance') {
        if (d.a === d.b) {
          // A line: end − start (contract convention).
          const l = lineEnds(index, d.a);
          if (!l) return null;
          return d.kind === 'hDistance' ? l[1][0] - l[0][0] : l[1][1] - l[0][1];
        }
        const pb = pos(index, d.b);
        if (!pa || !pb) return null;
        return d.kind === 'hDistance' ? pb[0] - pa[0] : pb[1] - pa[1];
      }
      if (pa && eb?.kind === 'point') return len(sub([eb.x, eb.y], pa));
      if (pa && eb?.kind === 'line') {
        const l = lineEnds(index, eb.id);
        return l ? pointLine(pa, l) : null;
      }
      if (pa && (eb?.kind === 'circle' || eb?.kind === 'arc')) {
        const c = pos(index, eb.center);
        const r = radiusOf(index, eb.id);
        return c && r !== null ? Math.abs(len(sub(pa, c)) - r) : null;
      }
      const la = lineEnds(index, d.a);
      const lb = lineEnds(index, d.b);
      if (la && lb) return pointLine(la[0], lb);
      return null;
    }
    case 'offset':
      // M3: measured by the sketch package once offset geometry lands.
      return null;
  }
}

/** Sketch-space anchor of a dimension's label (stored `label`, else next to its geometry). */
export function labelAnchor(sketch: SketchData, c: DimensionConstraint): Vec2 | null {
  if (c.label) return c.label;
  return geometryAnchor(refIndex(sketch), c, false);
}

/**
 * Where a dimension's geometry is: the default label spot (`follow` false: beside a circle), or the
 * point its label moves with (`follow` true: a circle's centre, so a resize doesn't shift it).
 */
function geometryAnchor(index: Index, c: DimensionConstraint, follow: boolean): Vec2 | null {
  const center = (id: Id): Vec2 | null => {
    const e = index.get(id);
    if (!e) return null;
    if (e.kind === 'point') return [e.x, e.y];
    if (e.kind === 'line') {
      const l = lineEnds(index, id);
      return l ? mid(l[0], l[1]) : null;
    }
    if (e.kind === 'circle' || e.kind === 'arc') {
      const p = pos(index, e.center);
      if (follow) return p;
      const r = radiusOf(index, id) ?? 0;
      return p ? [p[0] + r * Math.SQRT1_2, p[1] + r * Math.SQRT1_2] : null;
    }
    if (follow && (e.kind === 'ellipse' || e.kind === 'ellipticArc')) return pos(index, e.center);
    return null;
  };
  switch (c.kind) {
    case 'length':
      return center(c.line);
    case 'radius':
    case 'diameter':
      return center(c.curve);
    case 'offset':
      return c.sources[0] === undefined ? null : center(c.sources[0]);
    default: {
      const a = center(c.a);
      const b = center(c.b);
      return a && b ? mid(a, b) : (a ?? b);
    }
  }
}

/**
 * Placed dimension labels follow their geometry (as in other CAD sketchers): when a solve or drag
 * moves what a dimension measures, its stored `label` moves by the same amount. Returns
 * `after.constraints` itself when nothing moved.
 */
export function carryLabels(before: SketchData, after: SketchData): SketchData['constraints'] {
  const was = refIndex(before);
  const now = refIndex(after);
  let changed = false;
  const out = after.constraints.map((c) => {
    if (!isDimension(c) || !c.label) return c;
    const a = geometryAnchor(was, c, true);
    const b = geometryAnchor(now, c, true);
    if (!a || !b) return c;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return c;
    changed = true;
    return { ...c, label: [c.label[0] + dx, c.label[1] + dy] as Vec2 };
  });
  return changed ? out : after.constraints;
}

/**
 * The expression of a radius dimension shown as a diameter (`toDiameter`) or back: literals are
 * converted (`3 mm` ↔ `6 mm`), parametric expressions wrapped (`hole_d/2` ↔ `hole_d`).
 */
export function convertRadiusDiameter(expr: string, toDiameter: boolean): string {
  const t = expr.trim();
  const lit = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-zA-Zµ]*)$/.exec(t);
  if (lit) {
    const n = Number.parseFloat((Number(lit[1]) * (toDiameter ? 2 : 0.5)).toPrecision(12));
    return lit[2] ? `${n} ${lit[2]}` : String(n);
  }
  const ident = /^[A-Za-z_]\w*$/;
  // One parenthesised group spanning the whole text: "(a + b)" yes, "(a) * (b)" no.
  const wrapped = (x: string) => {
    if (!x.startsWith('(')) return false;
    let depth = 0;
    for (let i = 0; i < x.length; i++) {
      if (x[i] === '(') depth++;
      else if (x[i] === ')' && --depth === 0) return i === x.length - 1;
    }
    return false;
  };
  const atom = (x: string) => ident.test(x) || wrapped(x);
  const m = toDiameter ? /^(.*\S)\s*\/\s*2$/.exec(t) : /^2\s*\*\s*(.+)$/.exec(t);
  const inner = m?.[1]?.trim();
  if (inner && atom(inner)) return wrapped(inner) ? inner.slice(1, -1).trim() : inner;
  if (toDiameter) return ident.test(t) ? `2 * ${t}` : `2 * (${t})`;
  return ident.test(t) ? `${t}/2` : `(${t})/2`;
}

/** A radius shown as a diameter or back; the same for a distance to a centre line. */
export function otherWay(c: SketchConstraint): SketchConstraint {
  if (c.kind === 'radius' || c.kind === 'diameter')
    return {
      ...c,
      kind: c.kind === 'radius' ? 'diameter' : 'radius',
      value: convertRadiusDiameter(c.value, c.kind === 'radius'),
    };
  if (c.kind !== 'distance') return c;
  const { across, ...plain } = c;
  const value = convertRadiusDiameter(c.value, !across);
  return across ? { ...plain, value } : { ...plain, value, across: true };
}

/** Expression text for a freshly placed dimension: the measured value, rounded. */
export function initialExpr(kind: DimensionDraft['kind'], value: number): string {
  if (kind === 'angle') return `${Math.round(((value * 180) / Math.PI) * 100) / 100} deg`;
  return `${Math.round(value * 100) / 100} mm`;
}

/**
 * As `initialExpr`, but never moving the geometry: rounded only when the value is that round number,
 * otherwise in full. For values the solver must agree with (a conflict fix, a reference that starts
 * driving), where two decimals would leave the conflict in place.
 */
export function exactExpr(kind: DimensionDraft['kind'], value: number): string {
  const v = kind === 'angle' ? (value * 180) / Math.PI : value;
  const round = Math.round(v * 100) / 100;
  const n = Math.abs(v - round) < 1e-9 ? round : Number(v.toPrecision(12));
  return `${n} ${kind === 'angle' ? 'deg' : 'mm'}`;
}

/** Sizes that must stay above zero: at zero the geometry collapses and cannot be sized again. */
export function needsPositive(c: DimensionConstraint): boolean {
  return (
    c.kind === 'length' || c.kind === 'distance' || c.kind === 'radius' || c.kind === 'diameter'
  );
}

/**
 * A reference dimension that starts driving: its measured value, so nothing moves. Horizontal and
 * vertical distances are signed (b − a) and usually read positive, so a crossed one swaps its ends;
 * a line's own (a = b) keeps its sign.
 */
export function drivingFromMeasured(c: DimensionConstraint, measured: number): DimensionConstraint {
  if ((c.kind === 'hDistance' || c.kind === 'vDistance') && measured < 0 && c.a !== c.b)
    return { ...c, a: c.b, b: c.a, driving: true, value: exactExpr(c.kind, -measured) };
  return {
    ...c,
    driving: true,
    value: exactExpr(c.kind, needsPositive(c) ? Math.abs(measured) : measured),
  };
}

export function makeDimension(
  draft: DimensionDraft,
  value: string,
  label?: Vec2,
): DimensionConstraint {
  return {
    ...draft,
    id: newId(),
    value,
    driving: true,
    ...(label ? { label } : {}),
  } as DimensionConstraint;
}

/** Entities a constraint refers to (for highlighting and deletion cascades). */
export function constraintEntities(c: SketchConstraint): Id[] {
  const out: Id[] = [];
  for (const [k, v] of Object.entries(c)) {
    if (k === 'id' || k === 'kind' || k === 'value' || k === 'driving' || k === 'label') continue;
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) out.push(...v.filter((x): x is Id => typeof x === 'string'));
  }
  return out;
}

/** Points a curve cannot exist without (a spline's through points only steer it). */
function neededPoints(e: SketchEntity): readonly Id[] {
  return e.kind === 'bspline' ? e.poles : entityPoints(e);
}

/** +1 when the target lies to the right of the source line, or outside the source arc; else −1. */
function offsetSide(index: Index, source: Id, target: Id): number {
  const s = lineEnds(index, source);
  const t = lineEnds(index, target);
  if (s && t) {
    const d = sub(s[1], s[0]);
    const v = sub(mid(t[0], t[1]), s[0]);
    return d[0] * v[1] - d[1] * v[0] > 0 ? -1 : 1;
  }
  return (radiusOf(index, target) ?? 0) < (radiusOf(index, source) ?? 0) ? -1 : 1;
}

function negateExpr(expr: string): string {
  const e = expr.trim();
  const plain = /^-\s*([\d.]+\s*[a-z]*)$/i.exec(e);
  if (plain) return plain[1] as string;
  return /^[\d.]+\s*[a-z]*$/i.test(e) ? `-${e}` : `-(${e})`;
}

/**
 * An offset dimension after some of its geometry went: the pairs that are left. Its sign reads on
 * the first pair whose source is a curve (contracts/sketch.ts), so if that pair went and the next
 * one runs the other way, the value is negated and every side stays where it is.
 */
function trimOffset(
  c: Extract<DimensionConstraint, { kind: 'offset' }>,
  gone: ReadonlySet<Id>,
  index: Index,
): DimensionConstraint | null {
  const keep = c.sources.flatMap((s, i) => {
    const t = c.targets[i];
    return t === undefined || gone.has(s) || gone.has(t) ? [] : [i];
  });
  if (keep.length === c.sources.length) return c;
  const isCurve = (i: number) => index.get(c.sources[i] as Id)?.kind !== 'point';
  const next = keep.find(isCurve);
  if (next === undefined) return null;
  const first = c.sources.findIndex((_, i) => isCurve(i));
  const side = (i: number) => offsetSide(index, c.sources[i] as Id, c.targets[i] as Id);
  return {
    ...c,
    sources: keep.map((i) => c.sources[i] as Id),
    targets: keep.map((i) => c.targets[i] as Id),
    ...(side(first) !== side(next) ? { value: negateExpr(c.value) } : {}),
  };
}

/**
 * Deleting entities also deletes what depends on them: curves whose points are gone and
 * constraints that mention any removed entity (an offset keeps the pairs that are left). Points
 * still used by others are kept. A spline that loses a point it was drawn through keeps its shape
 * and is held by its control points from then on.
 */
export function removeEntities(sketch: SketchData, ids: readonly Id[]): SketchData {
  const gone = new Set(ids);
  const index = indexEntities(sketch.entities);
  for (const id of ids) {
    const e = index.get(id);
    if (!e) continue;
    // Removing a curve removes its now-unused points.
    for (const p of entityPoints(e)) {
      const usedElsewhere = sketch.entities.some(
        (o) => !gone.has(o.id) && o.id !== e.id && entityPoints(o).includes(p),
      );
      if (!usedElsewhere) gone.add(p);
    }
  }
  // Curves that lost a point go too.
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of sketch.entities) {
      if (gone.has(e.id) || e.kind === 'point') continue;
      if (neededPoints(e).some((p) => gone.has(p))) {
        gone.add(e.id);
        changed = true;
      }
    }
  }
  return {
    entities: sketch.entities
      .filter((e) => !gone.has(e.id))
      .map((e) => {
        if (e.kind !== 'bspline' || !e.through?.some((p) => gone.has(p))) return e;
        const { through: _, ...rest } = e;
        return rest;
      }),
    constraints: sketch.constraints.flatMap((c): SketchConstraint[] => {
      if (c.kind === 'offset') {
        const kept = trimOffset(c, gone, index);
        return kept ? [kept] : [];
      }
      return constraintEntities(c).some((id) => gone.has(id)) ? [] : [c];
    }),
  };
}
