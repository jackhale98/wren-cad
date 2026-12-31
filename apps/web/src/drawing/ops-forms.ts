/**
 * M4.1 (ADR-095) annotation forms and the one-pick radius on a face:
 *  - a diameter and the same circle's size in linear form (refs [c, c] at ['min', 'max'] along
 *    the view's x or y), switched in the inspector: the annotation and its placement in one undo
 *    step;
 *  - an angle measured from its second face's normal (a draft angle, at ['self', 'axis']);
 *  - a radius on a face whose outline is not an arc (a fillet at a shaft step is a torus, its
 *    outline a B-spline): stored only when the face is round, refused with the reason otherwise.
 */

import type {
  Annotation,
  AnnotationAnchor,
  AnnotationPlacement,
  AnnotationResolution,
  Id,
  PlacementLayout,
  Vec3,
} from '@wren-cad/contracts';
import { partToSheet, projectCircle, type SolvedView } from '@wren-cad/drawing';
import type { DrawingController } from './controller';
import { host } from './host';
import { laneBeside, refAnchors, refOf, updateAnnotation, updatePlacement } from './ops-annot';
import type { Built } from './pipeline';
import { type EdgePick, sameOwner } from './state';

/**
 * The annotations of the drawing's part or assembly as they are now. Those of the build may be a
 * moment older, and an edit made from them would write the old values back.
 */
export const ownAnnotations = (c: DrawingController): readonly Annotation[] => {
  const of = c.built()?.owner;
  if (!of) return [];
  const { parts, assemblies } = c.wb.doc;
  const owner =
    'partId' in of
      ? parts.find((p) => p.id === of.partId)
      : assemblies.find((a) => a.id === of.assemblyId);
  return owner?.annotations ?? [];
};

export type DiameterForm = 'diameter' | 'x' | 'y';

const parallel = (a: Vec3, b: Vec3) => {
  const la = Math.hypot(...a) || 1;
  const lb = Math.hypot(...b) || 1;
  return Math.abs(Math.abs((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb)) - 1) < 1e-6;
};

function viewOf(b: Built, placement: AnnotationPlacement): SolvedView | undefined {
  const sv = b.build.views.get(placement.viewId);
  return sv?.ok ? sv : undefined;
}

/**
 * The form of a diameter-like annotation on this placement's view: a diameter (`diameter`), or a
 * linear across one circle (refs [c, c] at ['min', 'max']) along the view's `x` or `y`. Undefined
 * for anything else (no form to offer).
 */
export function diameterFormOf(
  b: Built,
  a: Annotation,
  placement: AnnotationPlacement,
): DiameterForm | undefined {
  if (a.kind === 'diameter') return a.refs.length === 1 ? 'diameter' : undefined;
  if (a.kind !== 'linear' || a.refs.length !== 2 || !a.direction) return undefined;
  if (
    a.refs[0]?.name !== a.refs[1]?.name ||
    !sameOwner(a.refs[0], a.refs[1]) ||
    a.at?.[0] !== 'min' ||
    a.at?.[1] !== 'max'
  )
    return undefined;
  const sv = viewOf(b, placement);
  if (!sv) return undefined;
  if (parallel(a.direction, sv.frame.x)) return 'x';
  if (parallel(a.direction, sv.frame.y)) return 'y';
  return undefined;
}

/**
 * Rewrites a diameter to the chosen form (or back): the same annotation id, its tolerance, stated
 * value and text kept, and its placement's layout (radial for a circle seen face-on, a lane beside
 * the view for linear). One coalescing key: one undo step.
 */
export function setDiameterForm(
  c: DrawingController,
  placementId: Id,
  form: DiameterForm,
): boolean {
  const b = c.built();
  const pl = b?.drawing.placements.find((p) => p.id === placementId);
  const a = pl ? ownAnnotations(c).find((x) => x.id === pl.annotationId) : undefined;
  if (!b || !pl || !a) return false;
  const sv = viewOf(b, pl);
  const now = diameterFormOf(b, a, pl);
  if (!sv || now === undefined || now === form) return false;
  const ref = a.refs[0];
  if (!ref) return false;
  const anchor = b.resolutionsIn(pl.viewId)?.get(a.id)?.anchors?.[0] ?? null;
  const centre = anchorSheetCentre(sv, anchor) ?? sv.position;
  let next: Annotation;
  let layout: PlacementLayout;
  if (form === 'diameter') {
    const {
      kind: _k,
      refs: _r,
      at: _a,
      direction: _d,
      ...rest
    } = a as Extract<Annotation, { kind: 'linear' }>;
    next = { ...rest, kind: 'diameter', refs: [ref] } as Annotation;
    const faceOn = anchor?.kind === 'circle' && projectCircle(sv, anchor).kind === 'faceOn';
    // Seen face-on a diameter is radial; otherwise it stays across, in the lane it had.
    layout = faceOn ? { kind: 'radial', angle: 45, distance: 6 } : pl.layout;
  } else {
    const { kind: _k, refs: _r, at: _a, ...rest } = a as Extract<Annotation, { kind: 'diameter' }>;
    next = {
      ...rest,
      kind: 'linear',
      refs: [ref, ref],
      at: ['min', 'max'],
      direction: form === 'x' ? sv.frame.x : sv.frame.y,
    } as Annotation;
    layout =
      pl.layout.kind === 'lane' && sideAxis(pl) === form
        ? pl.layout
        : laneBeside(b, sv, [{ at: centre }], form);
  }
  const key = `form:${a.id}:${host.ulid()}`;
  const label = form === 'diameter' ? 'Show as a diameter' : 'Show as linear across';
  const ok =
    updateAnnotation(c, next, label, key) &&
    updatePlacement(c, { ...pl, layout } as AnnotationPlacement, label, key);
  c.commit();
  return ok;
}

/** The view axis a lane placement measures along (top/bottom: x; left/right: y). */
function sideAxis(pl: AnnotationPlacement): 'x' | 'y' | null {
  if (pl.layout.kind !== 'lane') return null;
  return pl.layout.side === 'top' || pl.layout.side === 'bottom' ? 'x' : 'y';
}

function anchorSheetCentre(sv: SolvedView, a: AnnotationAnchor | null) {
  if (!a) return undefined;
  if (a.kind === 'circle' || a.kind === 'torus') return partToSheet(sv, a.center);
  if (a.kind === 'point') return partToSheet(sv, a.at);
  return undefined;
}

/** Whether the inspector offers "from the normal of the second face" for this annotation. */
export function fromNormalOf(a: Annotation): boolean | undefined {
  if (a.kind !== 'angle' || a.refs.length !== 2 || a.refs[1]?.kind !== 'face') return undefined;
  return a.at?.[1] === 'axis';
}

/** Measures an angle from its second face's normal (a draft angle), or between the faces. */
export function setAngleFromNormal(c: DrawingController, annotationId: Id, on: boolean): boolean {
  const a = ownAnnotations(c).find((x) => x.id === annotationId);
  if (!a || fromNormalOf(a) === undefined || fromNormalOf(a) === on) return false;
  return updateAnnotation(
    c,
    { ...a, at: [a.at?.[0] ?? 'self', on ? 'axis' : 'self'] } as Annotation,
    on ? 'Measure from the face normal' : 'Measure between the faces',
  );
}

/**
 * The two sectors a measured angle can state, φ and 180° − φ (audit 2.4). Undefined for anything
 * else, for a value that is stated or driven (it says its own angle), and for a right angle.
 */
export function angleSectorOf(
  a: Annotation,
  res: AnnotationResolution | undefined,
): { measure: 'between' | 'supplement'; between: number; supplement: number } | undefined {
  if (a.kind !== 'angle' || a.source || a.nominal !== undefined) return undefined;
  if (res?.state !== 'ok' || res.value === undefined) return undefined;
  const other = Math.PI - res.value;
  if (Math.abs(other - res.value) < 1e-6) return undefined;
  return a.measure === 'supplement'
    ? { measure: 'supplement', between: other, supplement: res.value }
    : { measure: 'between', between: res.value, supplement: other };
}

/** States the other sector: the arc moves with the number. */
export function setAngleSector(
  c: DrawingController,
  annotationId: Id,
  measure: 'between' | 'supplement',
): boolean {
  const a = ownAnnotations(c).find((x) => x.id === annotationId);
  if (a?.kind !== 'angle' || (a.measure ?? 'between') === measure) return false;
  const { measure: _m, ...rest } = a;
  return updateAnnotation(
    c,
    measure === 'supplement' ? { ...rest, measure } : rest,
    'Measure the other angle',
  );
}

const SHAPE_WORDS: Partial<Record<AnnotationAnchor['kind'], string>> = {
  plane: 'flat',
  axis: 'a cylinder or a cone seen along its side',
  line: 'straight',
  curve: 'a free-form curve',
};

/**
 * A radius (or, asked for, a diameter) on the face a curved outline outlines (M4.1): the outline
 * picked twice, as a circle is. The face's radius anchor from the modelling worker decides: a torus
 * (a fillet at a shaft step; always a radius), a circle or a sphere gets the dimension on that
 * face; anything else is refused with the reason, never guessed.
 */
export async function addRadiusOnFace(
  c: DrawingController,
  pick: EdgePick,
  opts: { diameter?: boolean } = {},
): Promise<boolean> {
  const b = c.built();
  const face = pick.ref === 'face' ? pick.name : pick.face;
  if (!b || !face) {
    c.toast('That edge is curved: pick a straight edge or a circle.', 'error');
    return false;
  }
  const ref = await refOf(c, face, 'face', pick.path);
  const anchors = await refAnchors(c, [{ ref, annotationKind: 'radius' }], pick.viewId);
  if (!anchors) {
    c.toast('The model is still loading. Try again in a moment.', 'error');
    return false;
  }
  const anchor = anchors[0] ?? null;
  if (!anchor) {
    c.toast(
      'That outline’s face did not resolve in the model, so it has no radius to show.',
      'error',
    );
    return false;
  }
  if (anchor.kind !== 'torus' && anchor.kind !== 'circle' && anchor.kind !== 'point') {
    const what = SHAPE_WORDS[anchor.kind] ?? 'not round';
    c.toast(
      `That outline’s face is ${what}, so it has no radius. Pick an arc or a circle.`,
      'error',
    );
    return false;
  }
  const now = c.built() ?? b;
  const sv = now.build.views.get(pick.viewId);
  // A torus: the meridian on the side that was picked (the leader angle points there).
  let angle = 45;
  if (anchor.kind === 'torus' && sv?.ok) {
    const cs = partToSheet(sv, anchor.center);
    angle = Math.round((Math.atan2(pick.at[1] - cs[1], pick.at[0] - cs[0]) * 180) / Math.PI);
  }
  const id = host.ulid();
  const annotation: Annotation = {
    id,
    // A torus is sized by its radius (a fillet); a round face's diameter when asked for.
    kind: opts.diameter && anchor.kind !== 'torus' ? 'diameter' : 'radius',
    origin: { kind: 'drawing', drawingId: now.drawing.id },
    refs: [ref],
  };
  const placement: AnnotationPlacement = {
    id: host.ulid(),
    viewId: pick.viewId,
    annotationId: id,
    layout: { kind: 'radial', angle, distance: 6 },
  };
  const ok = c.apply(
    {
      kind: 'addAnnotation',
      ...now.owner,
      annotation,
      place: { drawingId: now.drawing.id, placement },
    },
    annotation.kind === 'diameter' ? 'Add diameter dimension' : 'Add radius dimension',
  );
  if (ok) {
    c.select({ kind: 'placement', id: placement.id });
    c.patch({ hint: null });
  }
  return ok;
}

// ---------------------------------------------------------------------------------------------
// The direction a linear dimension measures along
// ---------------------------------------------------------------------------------------------

export type DirectionId = 'x' | 'y' | 'line';

export interface DirectionChoice {
  /** Null: it has none yet, or one that is none of these. */
  value: DirectionId | null;
  options: { id: DirectionId; label: string; direction: Vec3 }[];
}

/** What a linear dimension can measure along on its view; undefined when it has no such choice. */
export function directionChoice(
  b: Built,
  a: Annotation,
  placement: AnnotationPlacement,
): DirectionChoice | undefined {
  const sv = viewOf(b, placement);
  if (a.kind !== 'linear' || a.refs.length !== 2 || !sv || diameterFormOf(b, a, placement))
    return undefined;
  const { x, y } = sv.frame;
  const options: DirectionChoice['options'] = [
    { id: 'x', label: 'Horizontal', direction: x },
    { id: 'y', label: 'Vertical', direction: y },
  ];
  const anchors = b.resolutionsIn(placement.viewId)?.get(a.id)?.anchors ?? [];
  // Of a line, square to it as it lies on the view; between two points, from one to the other.
  const inView = (d: Vec3, square: boolean): Vec3 | undefined => {
    const u = d[0] * x[0] + d[1] * x[1] + d[2] * x[2];
    const v = d[0] * y[0] + d[1] * y[1] + d[2] * y[2];
    const l = Math.hypot(u, v);
    // Along the view's axes it is one of the two above.
    if (l < 1e-6 || Math.min(Math.abs(u), Math.abs(v)) < 1e-6 * l) return undefined;
    const [p, q] = square ? [(0 - v) / l, u / l] : [u / l, v / l];
    return x.map((e, k) => e * p + (y[k] as number) * q) as Vec3;
  };
  const line = anchors.find((k) => k?.kind === 'line');
  const points = anchors.map((k) =>
    k?.kind === 'point' ? k.at : k?.kind === 'circle' ? k.center : undefined,
  );
  const [p, q] = points;
  const between = (from: Vec3, to: Vec3) => to.map((v, k) => v - (from[k] as number)) as Vec3;
  const direction =
    line?.kind === 'line'
      ? inView(between(line.a, line.b), true)
      : p && q
        ? inView(between(p, q), false)
        : undefined;
  if (direction)
    options.push({ id: 'line', label: line ? 'Square to the line' : 'Along the line', direction });
  const own = a.direction;
  const value = own ? (options.find((o) => parallel(o.direction, own))?.id ?? null) : null;
  return { value, options };
}

export function setDirection(
  c: DrawingController,
  annotationId: Id,
  placementId: Id,
  id: DirectionId,
): boolean {
  const b = c.built();
  const a = ownAnnotations(c).find((x) => x.id === annotationId);
  const pl = b?.drawing.placements.find((p) => p.id === placementId);
  const to = b && a && pl && directionChoice(b, a, pl)?.options.find((o) => o.id === id);
  const sv = b && pl && viewOf(b, pl);
  if (!b || a?.kind !== 'linear' || !pl || !to || !sv) return false;
  const label = 'Choose a direction';
  const key = `direction:${a.id}:${host.ulid()}`;
  const layout: PlacementLayout =
    id === 'line'
      ? { kind: 'offset', distance: 10 }
      : pl.layout.kind === 'lane' && sideAxis(pl) === id
        ? pl.layout
        : laneBeside(b, sv, [{ at: sv.position }], id);
  const ok =
    updateAnnotation(c, { ...a, direction: to.direction }, label, key) &&
    updatePlacement(c, { ...pl, layout }, label, key);
  c.commit();
  return ok;
}
