/**
 * Which constraint a selection makes, and what it still needs: every kind lists the picks it takes,
 * so the menu can start a constraint before anything is selected and the picks can follow. The
 * selection may include the sketch's origin and axes (ADR-017), which relate to the user's
 * geometry but take nothing among themselves.
 */

import type { GeometricConstraintDraft, Id, SketchEntity } from '@wren-cad/contracts';
import type { SketchRelation } from '@wren-cad/ui';
import type { SketchData } from './draw';
import { isSketchReference, SKETCH_ORIGIN } from './references';

/** What an entity is to a constraint. */
type What = 'point' | 'origin' | 'line' | 'axis' | 'round' | 'ellipse' | 'spline';

const POINT: readonly What[] = ['point', 'origin'];
const LINE: readonly What[] = ['line', 'axis'];
const OWN_LINE: readonly What[] = ['line'];
const CENTRED: readonly What[] = ['round', 'ellipse'];
const BENT: readonly What[] = ['round', 'ellipse', 'spline'];
const CURVE: readonly What[] = ['line', 'axis', 'round', 'ellipse', 'spline'];

type Make = (ids: readonly Id[], sketch: SketchData) => GeometricConstraintDraft[];

interface Form {
  takes: readonly (readonly What[])[];
  make: Make;
}

const one =
  (f: (a: Id, b: Id, c: Id) => GeometricConstraintDraft): Make =>
  ([a = '', b = '', c = '']) => [f(a, b, c)];

/** Two picks in the order they were made. */
const pair = (
  kind: 'parallel' | 'perpendicular' | 'tangent' | 'curvature' | 'equal' | 'concentric',
) => one((a, b) => ({ kind, a, b }));

const forms: Record<SketchRelation, readonly Form[]> = {
  coincident: [
    { takes: [POINT, POINT], make: one((a, b) => ({ kind: 'coincident', a, b })) },
    { takes: [POINT, CURVE], make: one((point, on) => ({ kind: 'pointOn', point, on })) },
  ],
  pointOn: [{ takes: [POINT, CURVE], make: one((point, on) => ({ kind: 'pointOn', point, on })) }],
  horizontal: [
    { takes: [OWN_LINE], make: one((line) => ({ kind: 'horizontal', line })) },
    { takes: [POINT, POINT], make: one((a, b) => ({ kind: 'horizontalPoints', a, b })) },
  ],
  vertical: [
    { takes: [OWN_LINE], make: one((line) => ({ kind: 'vertical', line })) },
    { takes: [POINT, POINT], make: one((a, b) => ({ kind: 'verticalPoints', a, b })) },
  ],
  horizontalPoints: [
    { takes: [POINT, POINT], make: one((a, b) => ({ kind: 'horizontalPoints', a, b })) },
  ],
  verticalPoints: [
    { takes: [POINT, POINT], make: one((a, b) => ({ kind: 'verticalPoints', a, b })) },
  ],
  parallel: [{ takes: [LINE, LINE], make: pair('parallel') }],
  perpendicular: [{ takes: [LINE, LINE], make: pair('perpendicular') }],
  collinear: [{ takes: [LINE, LINE], make: collinear }],
  tangent: [{ takes: [BENT, CURVE], make: pair('tangent') }],
  curvature: [{ takes: [['spline'], ['line', 'round', 'ellipse', 'spline']], make: joined }],
  equal: [
    { takes: [OWN_LINE, OWN_LINE], make: pair('equal') },
    { takes: [['round'], ['round']], make: pair('equal') },
    { takes: [['ellipse'], ['ellipse']], make: pair('equal') },
  ],
  midpoint: [
    { takes: [POINT, OWN_LINE], make: one((point, line) => ({ kind: 'midpoint', point, line })) },
  ],
  concentric: [
    { takes: [CENTRED, CENTRED], make: pair('concentric') },
    { takes: [POINT, CENTRED], make: pair('concentric') },
  ],
  symmetric: [
    {
      takes: [POINT, POINT, LINE],
      make: one((a, b, about) => ({ kind: 'symmetric', a, b, about })),
    },
  ],
  fix: [
    {
      takes: [['point', 'line', 'round', 'ellipse', 'spline']],
      make: one((entity) => ({ kind: 'fix', entity })),
    },
  ],
};

/** Points that are one place: the same point, or held together by coincident constraints. */
function samePoint(sketch: SketchData, a: Id, b: Id): boolean {
  const seen = new Set([a]);
  for (const p of seen) {
    if (p === b) return true;
    for (const c of sketch.constraints) {
      if (c.kind !== 'coincident') continue;
      if (c.a === p) seen.add(c.b);
      if (c.b === p) seen.add(c.a);
    }
  }
  return false;
}

const endsOf = (sketch: SketchData, id: Id): Id[] => {
  const e = sketch.entities.find((x) => x.id === id);
  if (e?.kind === 'bspline')
    return e.poles.length ? [e.poles[0] as Id, e.poles[e.poles.length - 1] as Id] : [];
  return e && 'start' in e ? [e.start, e.end] : [];
};

/** A line on another: its ends are held on the first, except one they share. */
function collinear(ids: readonly Id[], sketch: SketchData): GeometricConstraintDraft[] {
  const [a = '', b = ''] = ids;
  const [on, line] = isSketchReference(b) ? [b, a] : [a, b];
  const there = isSketchReference(on) ? [] : endsOf(sketch, on);
  return endsOf(sketch, line)
    .filter(
      (p) =>
        !there.some((q) => samePoint(sketch, p, q)) &&
        !sketch.constraints.some((c) => c.kind === 'pointOn' && c.point === p && c.on === on),
    )
    .map((point) => ({ kind: 'pointOn', point, on }));
}

/** Curvature runs on over the end two curves share: without one there is nothing to hold. */
function joined(ids: readonly Id[], sketch: SketchData): GeometricConstraintDraft[] {
  const [a = '', b = ''] = ids;
  const meet = endsOf(sketch, a).some((p) =>
    endsOf(sketch, b).some((q) => samePoint(sketch, p, q)),
  );
  return meet ? [{ kind: 'curvature', a, b }] : [];
}

function whatIs(entities: readonly SketchEntity[], id: Id): What | null {
  if (id === SKETCH_ORIGIN) return 'origin';
  if (isSketchReference(id)) return 'axis';
  switch (entities.find((e) => e.id === id)?.kind) {
    case 'point':
      return 'point';
    case 'line':
      return 'line';
    case 'circle':
    case 'arc':
      return 'round';
    case 'ellipse':
    case 'ellipticArc':
      return 'ellipse';
    case 'bspline':
      return 'spline';
    default:
      return null;
  }
}

/** The place in `takes` for each pick, every place used once; null when they do not all fit. */
function places(takes: Form['takes'], picks: readonly What[]): number[] | null {
  const [first, ...rest] = picks;
  if (first === undefined) return [];
  for (const [i, slot] of takes.entries()) {
    if (!slot.includes(first)) continue;
    const others = places(
      takes.map((s, k) => (k === i ? [] : s)),
      rest,
    );
    if (others) return [i, ...others];
  }
  return null;
}

/** What a selection is to one constraint: enough for it, on the way to it, or no part of it. */
export type RelationFit =
  | { state: 'ready'; constraints: GeometricConstraintDraft[] }
  | { state: 'partial' }
  | { state: 'none' };

const NONE: RelationFit = { state: 'none' };

/** How `selected` fits a constraint of `kind`. */
export function fitRelation(
  kind: SketchRelation,
  sketch: SketchData,
  selected: readonly Id[],
): RelationFit {
  const what = selected.map((id) => whatIs(sketch.entities, id));
  if (what.includes(null)) return NONE;
  const picks = what as What[];
  const own = selected.some((id) => !isSketchReference(id));
  let partial = false;
  for (const form of forms[kind]) {
    const at = places(form.takes, picks);
    if (!at) continue;
    if (picks.length < form.takes.length) {
      partial = true;
      continue;
    }
    if (!own) continue;
    const ids = form.takes.map((_, i) => selected[at.indexOf(i)] as Id);
    const constraints = form.make(ids, sketch);
    if (constraints.length) return { state: 'ready', constraints };
  }
  if (partial) return { state: 'partial' };
  return severalOf(kind, sketch, selected) ?? NONE;
}

/** Kinds that several picks can share: every line horizontal, each one equal to the first. */
const EACH: ReadonlySet<SketchRelation> = new Set(['horizontal', 'vertical', 'fix']);
const TO_FIRST: ReadonlySet<SketchRelation> = new Set([
  'coincident',
  'parallel',
  'collinear',
  'equal',
  'concentric',
]);

function severalOf(
  kind: SketchRelation,
  sketch: SketchData,
  selected: readonly Id[],
): RelationFit | null {
  const [first, ...rest] = selected;
  if (first === undefined || rest.length === 0) return null;
  const groups = EACH.has(kind)
    ? selected.map((id) => [id])
    : TO_FIRST.has(kind) && rest.length > 1
      ? rest.map((id) => [first, id])
      : [];
  if (groups.length === 0) return null;
  const constraints: GeometricConstraintDraft[] = [];
  for (const g of groups) {
    const fit = fitRelation(kind, sketch, g);
    if (fit.state !== 'ready') return null;
    constraints.push(...fit.constraints);
  }
  return { state: 'ready', constraints };
}

const MENU = Object.keys(forms) as SketchRelation[];

/** The constraints the selection makes as it is. */
export function readyRelations(sketch: SketchData, selected: readonly Id[]): SketchRelation[] {
  if (selected.length === 0) return [];
  return MENU.filter((k) => fitRelation(k, sketch, selected).state === 'ready');
}
