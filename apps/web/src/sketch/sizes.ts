/**
 * Typed sizes while drawing: which sizes the next click of a shape decides (a rectangle's width and
 * height, a circle's diameter, a line's length and angle), where that click lands once some of them
 * are typed, and the driving dimensions a typed size becomes. What is not typed stays under the
 * pointer. Pure, like the drawing state machine it serves (draw.ts).
 */

import type {
  DimensionConstraint,
  Expr,
  Id,
  SketchConstraint,
  SketchEntity,
  Vec2,
} from '@wren-cad/contracts';
import { SKETCH_X_AXIS } from '@wren-cad/sketch';
import type { DrawState, SketchEdit } from './draw';

export type SizeKey = 'length' | 'angle' | 'width' | 'height' | 'diameter' | 'radius';

export interface DrawSize {
  key: SizeKey;
  /** What it is, for the field's name. */
  label: string;
  /** The mark in front of the field. */
  mark: string;
  kind: 'length' | 'angle';
  /** As the shape is now: mm or rad. */
  value: number;
}

/** What was typed for a size and its value (mm or rad). */
export type TypedSizes = Partial<Record<SizeKey, { expr: Expr; value: number }>>;

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
const times = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const len = (a: Vec2) => Math.hypot(a[0], a[1]);
const left = (a: Vec2): Vec2 => [-a[1], a[0]];
/** The direction of `d`; along x when it has none (nothing but the first click is known yet). */
const unit = (d: Vec2): Vec2 => (len(d) > 1e-9 ? times(d, 1 / len(d)) : [1, 0]);
const sign = (v: number) => (v < 0 ? -1 : 1);

const SIZES: Record<SizeKey, Omit<DrawSize, 'key' | 'value'>> = {
  length: { label: 'Length', mark: 'L', kind: 'length' },
  angle: { label: 'Angle', mark: '∠', kind: 'angle' },
  width: { label: 'Width', mark: 'W', kind: 'length' },
  height: { label: 'Height', mark: 'H', kind: 'length' },
  diameter: { label: 'Diameter', mark: 'Ø', kind: 'length' },
  radius: { label: 'Radius', mark: 'R', kind: 'length' },
};

/** Which click of which shape the state is at: what is typed belongs to that one alone. */
export const drawStep = (s: DrawState): string =>
  JSON.stringify([s.tool, s.variant, s.anchors.map((a) => a.at), s.chainFrom?.at]);

/** The click the next one is measured from. */
export function sizedFrom(s: DrawState): Vec2 | null {
  return (s.chainFrom ?? s.anchors[0])?.at ?? null;
}

/** The sizes the next click decides, none when it decides no size. */
function keysOf(s: DrawState): SizeKey[] {
  const placed = s.anchors.length;
  if (s.tool === 'line') return s.chainFrom || placed > 0 ? ['length', 'angle'] : [];
  if (placed === 0) return [];
  switch (s.tool) {
    case 'rectangle':
      if (s.variant !== 'threePoint') return ['width', 'height'];
      return placed === 1 ? ['width'] : ['height'];
    case 'circle':
      return s.variant === 'center' ? ['diameter'] : [];
    case 'arc':
      return s.variant === 'center' && placed === 1 ? ['radius'] : [];
    case 'slot':
      return placed === 1 ? ['length'] : ['width'];
    case 'polygon':
      return ['diameter'];
    default:
      return [];
  }
}

/** A corner rectangle runs from one corner to the other, a centre one twice as far. */
const spread = (s: DrawState) => (s.variant === 'center' ? 2 : 1);

/** Distance of `p` from the shape's first edge or centre line, and its side of it. */
function across(s: DrawState, p: Vec2): { from: Vec2; n: Vec2; d: number } {
  const a = s.anchors[0]?.at ?? [0, 0];
  const n = left(unit(sub(s.anchors[1]?.at ?? a, a)));
  return { from: a, n, d: dot(sub(p, a), n) };
}

function measured(s: DrawState, key: SizeKey, p: Vec2): number {
  const from = sizedFrom(s) ?? p;
  const d = sub(p, from);
  const second = s.anchors.length > 1;
  switch (key) {
    case 'angle':
      return Math.atan2(d[1], d[0]);
    case 'width':
      if (s.tool === 'slot') return 2 * Math.abs(across(s, p).d);
      return s.variant === 'threePoint' ? len(d) : spread(s) * Math.abs(d[0]);
    case 'height':
      return second ? Math.abs(across(s, p).d) : spread(s) * Math.abs(d[1]);
    case 'diameter':
      return 2 * len(d);
    default:
      return len(d);
  }
}

/** The sizes the next click decides, as the shape is now. */
export function sizesOf(s: DrawState): DrawSize[] {
  const at = s.cursor;
  if (!at) return [];
  return keysOf(s).map((key) => ({ key, ...SIZES[key], value: measured(s, key, at) }));
}

/** Whether a size that the next click decides has been typed. */
export const isSized = (s: DrawState): boolean => keysOf(s).some((k) => s.typed?.[k]);

/**
 * Where the next click lands with the typed sizes in force: `towards` (the pointer, snapped) gives
 * the side and direction, and every size that is not typed.
 */
export function sizedPoint(s: DrawState, towards: Vec2): Vec2 {
  const from = sizedFrom(s);
  if (!from) return towards;
  const typed = (k: SizeKey) => s.typed?.[k]?.value;
  const d = sub(towards, from);
  switch (s.tool) {
    case 'line': {
      const turned = typed('angle');
      const u: Vec2 = turned === undefined ? unit(d) : [Math.cos(turned), Math.sin(turned)];
      return add(from, times(u, typed('length') ?? Math.max(len(d), 1e-6)));
    }
    case 'rectangle': {
      if (s.variant !== 'threePoint') {
        const k = spread(s);
        const [w, h] = [typed('width'), typed('height')];
        return [
          w === undefined ? towards[0] : from[0] + (sign(d[0]) * w) / k,
          h === undefined ? towards[1] : from[1] + (sign(d[1]) * h) / k,
        ];
      }
      if (s.anchors.length === 1) return add(from, times(unit(d), typed('width') ?? len(d)));
      const side = across(s, towards);
      return add(side.from, times(side.n, sign(side.d) * (typed('height') ?? Math.abs(side.d))));
    }
    case 'slot': {
      if (s.anchors.length === 1) return add(from, times(unit(d), typed('length') ?? len(d)));
      const side = across(s, towards);
      const half = typed('width');
      return add(
        side.from,
        times(side.n, sign(side.d) * (half === undefined ? Math.abs(side.d) : half / 2)),
      );
    }
    case 'arc':
      return add(from, times(unit(d), typed('radius') ?? len(d)));
    default: {
      const across = typed('diameter');
      return add(from, times(unit(d), across === undefined ? len(d) : across / 2));
    }
  }
}

/** A typed angle along an axis: the line is horizontal or vertical, not "at 90°". */
export function squareAngle(rad: number): 'horizontal' | 'vertical' | null {
  const quarters = rad / (Math.PI / 2);
  if (Math.abs(quarters - Math.round(quarters)) > 1e-9) return null;
  return Math.round(quarters) % 2 === 0 ? 'horizontal' : 'vertical';
}

/**
 * The driving dimensions of the typed sizes of a finished shape, each with its label beside what it
 * measures (`gap` mm away).
 */
export function sizeDimensions(
  s: DrawState,
  edit: SketchEdit,
  gap: number,
  id: () => Id,
): SketchConstraint[] {
  const typed = s.typed ?? {};
  const out: SketchConstraint[] = [];
  const put = (
    key: SizeKey,
    c: Pick<DimensionConstraint, 'kind'> & Record<string, unknown>,
    label: Vec2,
  ) => {
    const t = typed[key];
    if (!t) return;
    out.push({ ...c, id: id(), value: t.expr, driving: true, label } as SketchConstraint);
  };
  const points = new Map<Id, Vec2>(
    [...(edit.known ?? []), ...edit.entities].flatMap((e) =>
      e.kind === 'point' ? [[e.id, [e.x, e.y] as Vec2]] : [],
    ),
  );
  const of = <K extends SketchEntity['kind']>(kind: K) =>
    edit.entities.filter((e): e is Extract<SketchEntity, { kind: K }> => e.kind === kind);
  const lines = of('line');
  const at = (p: Id): Vec2 => points.get(p) ?? [0, 0];
  /** Beside the middle of a line, away from `inside`. */
  const beside = (l: { start: Id; end: Id }, inside: Vec2 | null): Vec2 => {
    const [a, b] = [at(l.start), at(l.end)];
    const m = times(add(a, b), 0.5);
    const n = left(unit(sub(b, a)));
    const away = inside === null ? sign(-n[1] || -n[0]) : sign(dot(sub(m, inside), n));
    return add(m, times(n, away * gap));
  };
  switch (s.tool) {
    case 'line': {
      const l = lines[0];
      if (!l) break;
      put('length', { kind: 'length', line: l.id }, beside(l, null));
      const turned = typed.angle?.value;
      if (turned !== undefined && squareAngle(turned) === null) {
        const [a, b] = [at(l.start), at(l.end)];
        // In the middle of the sector from the x direction to the line, counter-clockwise.
        const half = (((turned % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / 2;
        const r = Math.max(len(sub(b, a)) / 2, gap);
        put(
          'angle',
          { kind: 'angle', a: SKETCH_X_AXIS, b: l.id },
          add(a, [r * Math.cos(half), r * Math.sin(half)]),
        );
      }
      break;
    }
    case 'rectangle': {
      const [w, h] = lines;
      if (!w || !h) break;
      const corners = lines.slice(0, 4).map((l) => at(l.start));
      const centre = times(corners.reduce(add, [0, 0] as Vec2), 1 / Math.max(corners.length, 1));
      put('width', { kind: 'length', line: w.id }, beside(w, centre));
      put('height', { kind: 'length', line: h.id }, beside(h, centre));
      break;
    }
    case 'slot': {
      const [top, bottom] = lines;
      const [c2, c1] = of('arc');
      if (!top || !bottom || !c1 || !c2) break;
      const a = at(c1.center);
      const b = at(c2.center);
      const u = unit(sub(b, a));
      const m = times(add(a, b), 0.5);
      const half = len(sub(at(top.start), a));
      put(
        'length',
        { kind: 'distance', a: c1.center, b: c2.center },
        add(m, times(left(u), -sign(left(u)[1]) * (half + gap))),
      );
      put('width', { kind: 'distance', a: top.id, b: bottom.id }, add(b, times(u, half + gap)));
      break;
    }
    case 'arc': {
      const arc = of('arc')[0];
      if (!arc) break;
      const c = at(arc.center);
      const d = sub(at(arc.start), c);
      put('radius', { kind: 'radius', curve: arc.id }, add(c, times(unit(d), len(d) + gap)));
      break;
    }
    default: {
      const circle = of('circle')[0];
      if (!circle) break;
      const r = circle.radius + gap;
      put(
        'diameter',
        { kind: 'diameter', curve: circle.id },
        add(at(circle.center), [r * Math.SQRT1_2, r * Math.SQRT1_2]),
      );
    }
  }
  return out;
}
