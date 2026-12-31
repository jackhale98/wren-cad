/**
 * Placement layout (ADR-090 §3.6): turns placements (intent, sheet mm, relative to the measured
 * geometry) plus the regen's annotation resolutions into display items. Lanes sit at
 * `firstLane + n · laneSpacing` outside the view outline; offsets are signed distances from the
 * measured geometry; radial, arc and leader layouts as stored. After a model change every
 * placement keeps its lane or offset, and every style size stays in sheet mm (trap T8).
 *
 * Trust rules: a value is drawn only when the resolution is `ok` (trap T1); otherwise the
 * geometry that did resolve is drawn in the needs-attention role with `?`, and nothing is
 * re-attached to a guessed entity. A layout that does not fit the annotation, or geometry seen
 * end-on in the view, is flagged, never laid out differently behind the user's back.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type {
  Annotation,
  AnnotationAnchor,
  AnnotationPlacement,
  AnnotationResolution,
  DatumRef,
  DimensionAnnotation,
  DrawingStyle,
  Expr,
  GpsStandard,
  HoleCalloutAnnotation,
  Id,
  LeaderAttach,
  Tolerance,
  Vec2,
  Vec3,
  ViewProjection,
} from '@wren-cad/contracts';
import {
  chamferText,
  type HoleCalloutData,
  holeCalloutLines,
  layoutDatumBox,
  layoutSurfaceFinish,
  noteLines,
} from '../annotation/callouts';
import {
  angularLayout,
  type DimensionGeometry,
  leaderLayout,
  linearLayout,
  radialLayout,
} from '../annotation/dimension-layout';
import type { DisplayItem, Primitive } from '../annotation/display';
import { layoutFrame } from '../annotation/gdt';
import {
  add2,
  angle2,
  type Box2,
  dist2,
  dot2,
  lerp2,
  norm2,
  perp2,
  scale2,
  sub2,
} from '../annotation/geom';
import { layoutDimensionLabel, layoutLines, type TextBlock } from '../annotation/label-layout';
import { placeSymbol } from '../annotation/symbols';
import {
  dimensionLabel,
  evaluateTolerance,
  type FitDeviationLookup,
  labelText,
  type SizeSymbol,
  type TextRun,
  type ToleranceValue,
} from '../annotation/tolerance';
import { partToSheet, type SolvedView, viewOutline } from '../view/solve';
import {
  attachPoint,
  extremePoint,
  isSurfaceFaceOn,
  projectCircle,
  projectedSegment,
  sheetPoints,
  torusMeridian,
  viewDirection,
} from './anchors';
import { angleLegs, angleSector } from './angle';
import {
  datumTriangleFilled,
  datumTriangleSize,
  dimensionLineEnd,
  flipDimensionLineEnd,
  freeDimensionLineEnd,
  leaderCorners,
  outwardOffset,
} from './leader-forms';
import { arcSpans, faceProfile, freeSide, onArc, profileToward } from './profile';

/** Placement-level problems (the drawing's needs-attention panel lists them). */
export type PlacementIssue =
  | { kind: 'notMeasurableInView'; viewId: Id }
  | {
      kind: 'layoutDoesNotFit';
      layout: AnnotationPlacement['layout']['kind'];
      annotation: Annotation['kind'];
    }
  | { kind: 'anchorsMissing' }
  | { kind: 'attachTargetMissing'; placementId: Id }
  | { kind: 'directionMissing' }
  /** Something the annotation states could not be worked out: `?` is drawn for it. */
  | { kind: 'valueUnknown'; what: string }
  /** The stated or driving value is not what the model measures (mm or rad). */
  | { kind: 'valueMismatch'; shown: number; measured: number; quantity: 'length' | 'angle' }
  /** A fit's deviations are not in the table, so only its symbol is drawn (a warning). */
  | { kind: 'fitDeviationsUnknown'; fit: string };

export interface PlacedAnnotation {
  placementId: Id;
  annotationId: Id;
  viewId: Id;
  items: DisplayItem[];
  /** Label outline on the sheet (overlap checks, picking, the panel's grid zone). */
  textBox: Vec2[];
  /** Dimension line between the arrow tips (attach `dimensionLine`). */
  line?: [Vec2, Vec2];
  /** Leader layouts: where the leader is attached and runs, sheet mm (drag handles, ADR-094). */
  leader?: LeaderGeometry;
  /** Needs attention: drawn in the attention role, no value. */
  attention: boolean;
  /** Not in this configuration: nothing drawn (listed quietly). */
  suppressed: boolean;
  issues: PlacementIssue[];
}

/** A leader as laid out (sheet mm): what the route's handles drag. */
export interface LeaderGeometry {
  attach: LeaderAttach['kind'];
  /** The attach point: the triangle's base centre or the arrow's tip. */
  at: Vec2;
  /** The line the attach point sits on (the surface's line, the dimension line), when it has one. */
  on?: [Vec2, Vec2];
  bends: Vec2[];
  /** The text point (`attach + layout.text`). */
  text: Vec2;
  /**
   * The direction the leader's first leg leaves along (unit): across a surface's line, out of the
   * material, or in line with a dimension line. Absent when the leader is free.
   */
  axis?: Vec2;
  /** The leader as drawn: from the triangle's apex (or the arrow's tip) to the text point. */
  path?: Vec2[];
  /**
   * The layout as drawn, when it differs from the stored one: a datum stored at the end of a
   * dimension line its text sits beyond is drawn at the other end (`freeDimensionLineEnd`).
   * Drags and the inspector start from this one, so they edit what is on the sheet.
   */
  layout?: Extract<AnnotationPlacement['layout'], { kind: 'leader' }>;
}

/** Model data for callouts whose numbers come from a feature (hole, thread, chamfer). */
export interface FeatureCalloutData {
  hole?: (a: HoleCalloutAnnotation) => HoleCalloutData | undefined;
  chamfer?: (
    a: Extract<Annotation, { kind: 'chamfer' }>,
  ) => { distance?: number; angle?: number; distance2?: number } | undefined;
}

export interface PlacementContext {
  view: SolvedView;
  style: DrawingStyle;
  /** The displaying drawing's GPS standard (frame presentation). */
  standard: GpsStandard;
  /** Evaluates annotation `Expr`s: lengths in mm, angles in rad. */
  evaluate: (expr: Expr, kind: 'length' | 'angle') => number | undefined;
  fitDeviations?: FitDeviationLookup;
  /** Every annotation of the part by id (datum letters, `appliesTo`). */
  annotations: ReadonlyMap<Id, Annotation>;
  resolutions: ReadonlyMap<Id, AnnotationResolution>;
  features?: FeatureCalloutData;
  /** What the view draws: a chamfer's leader goes to the chamfer where it is seen in profile. */
  projection?: ViewProjection;
  /** Placements already laid out (leader attach to another placement). */
  placed: ReadonlyMap<Id, PlacedAnnotation>;
}

/** Complete over the kinds: a new kind fails typecheck here (drawing cannot import document's table). */
const IS_DIMENSION: Record<Annotation['kind'], boolean> = {
  linear: true,
  aligned: true,
  ordinate: true,
  radius: true,
  diameter: true,
  angle: true,
  chamfer: true,
  datumFeature: false,
  geometricTolerance: false,
  note: false,
  surfaceFinish: false,
  holeCallout: false,
};

function isDimension(a: Annotation): a is DimensionAnnotation {
  return IS_DIMENSION[a.kind];
}

/** Layout kinds each annotation kind accepts (anything else is flagged). */
export function layoutFits(a: Annotation, layout: AnnotationPlacement['layout']['kind']): boolean {
  switch (a.kind) {
    case 'linear':
    case 'aligned':
    case 'ordinate':
      return layout === 'lane' || layout === 'offset';
    case 'radius':
      return layout === 'radial';
    case 'diameter':
      return layout === 'radial' || layout === 'offset' || layout === 'lane';
    case 'angle':
      return layout === 'arc';
    case 'chamfer':
      return layout === 'leader' || layout === 'offset';
    case 'datumFeature':
    case 'geometricTolerance':
    case 'note':
    case 'surfaceFinish':
    case 'holeCallout':
      return layout === 'leader';
  }
}

interface Builder {
  items: DisplayItem[];
  issues: PlacementIssue[];
  attention: boolean;
  leader?: LeaderGeometry;
}

function datumLabelFor(annotations: ReadonlyMap<Id, Annotation>) {
  return (r: DatumRef): string | undefined => {
    if ('label' in r) return r.label;
    const d = annotations.get(r.datum);
    return d?.kind === 'datumFeature' ? d.label : undefined;
  };
}

/** Lays out one placement. */
export function layoutPlacement(
  placement: AnnotationPlacement,
  annotation: Annotation,
  ctx: PlacementContext,
): PlacedAnnotation {
  const res = ctx.resolutions.get(annotation.id);
  const base: PlacedAnnotation = {
    placementId: placement.id,
    annotationId: annotation.id,
    viewId: placement.viewId,
    items: [],
    textBox: [],
    attention: false,
    suppressed: false,
    issues: [],
  };
  if (res?.state === 'suppressed' || annotation.suppressed) return { ...base, suppressed: true };
  const b: Builder = { items: [], issues: [], attention: res?.state !== 'ok' };
  if (!layoutFits(annotation, placement.layout.kind)) {
    b.issues.push({
      kind: 'layoutDoesNotFit',
      layout: placement.layout.kind,
      annotation: annotation.kind,
    });
    b.attention = true;
  }
  const mismatch = valueMismatch(annotation, res);
  if (mismatch) {
    b.issues.push(mismatch);
    b.attention = true;
  }
  const out =
    isDimension(annotation) && placement.layout.kind !== 'leader'
      ? dimensionGeometry(placement, annotation, res, ctx, b)
      : leaderGeometry(placement, annotation, res, ctx, b);
  const meta = {
    role: 'dimension' as const,
    source: {
      kind: 'placement' as const,
      placementId: placement.id,
      annotationId: annotation.id,
      viewId: placement.viewId,
    },
    ...(b.attention ? { attention: true } : {}),
  };
  const items = (out?.prims ?? []).map(
    (p): DisplayItem => ({ ...p, ...meta, role: p.kind === 'text' ? 'text' : 'dimension' }),
  );
  if (!out) items.push(...attentionMarker(placement, ctx, meta.source));
  return {
    ...base,
    items,
    textBox: out?.textBox ?? [],
    ...(out?.line ? { line: out.line } : {}),
    ...(b.leader ? { leader: b.leader } : {}),
    attention: b.attention,
    issues: b.issues,
  };
}

/** A `?` in a circle where the annotation would be: drawn when no geometry can be drawn. */
function attentionMarker(
  placement: AnnotationPlacement,
  ctx: PlacementContext,
  source: DisplayItem['source'],
): DisplayItem[] {
  const o = viewOutline(ctx.view);
  const h = ctx.style.text.dimension;
  const l = placement.layout;
  const d = ctx.style.dimension;
  let at: Vec2 = [(o.min[0] + o.max[0]) / 2, (o.min[1] + o.max[1]) / 2];
  if (l.kind === 'lane') {
    const off = d.firstLane + l.lane * d.laneSpacing;
    at =
      l.side === 'top'
        ? [at[0], o.max[1] + off]
        : l.side === 'bottom'
          ? [at[0], o.min[1] - off]
          : l.side === 'left'
            ? [o.min[0] - off, at[1]]
            : [o.max[0] + off, at[1]];
  }
  const meta = { role: 'dimension' as const, attention: true, ...(source ? { source } : {}) };
  return [
    { kind: 'arc', center: at, radius: h, start: 0, end: 2 * Math.PI, ...meta },
    {
      kind: 'text',
      at,
      text: '?',
      height: h,
      angle: 0,
      align: 'center',
      baseline: 'middle',
      ...meta,
      role: 'text',
    },
  ];
}

function anchorsOf(res: AnnotationResolution | undefined): (AnnotationAnchor | null)[] {
  return res?.anchors ?? [];
}

/** mm and rad: below what any drawing prints, above what solving a sketch leaves. */
const MISMATCH = { length: 1e-4, angle: 1e-5 } as const;

/**
 * A stated or driving value that is not what the model measures. A hole callout and a chamfer are
 * their feature's own numbers (a tapped hole's M6 on a Ø5 bore), so they are not compared.
 */
function valueMismatch(
  a: Annotation,
  res: AnnotationResolution | undefined,
): Extract<PlacementIssue, { kind: 'valueMismatch' }> | undefined {
  if (!isDimension(a) || a.kind === 'chamfer' || res?.state !== 'ok') return undefined;
  const { value, measured } = res;
  if (value === undefined || measured === undefined) return undefined;
  const quantity = a.kind === 'angle' ? 'angle' : 'length';
  // An angle's value picks its sector, so the neighbouring one and the reflex ones agree too.
  const same =
    quantity === 'angle'
      ? [measured, Math.PI - measured, Math.PI + measured, 2 * Math.PI - measured]
      : [Math.abs(measured)];
  const shown = quantity === 'angle' ? value : Math.abs(value);
  const tol = Math.max(MISMATCH[quantity], 1e-6 * Math.abs(shown));
  if (same.some((m) => Math.abs(m - shown) <= tol)) return undefined;
  return { kind: 'valueMismatch', shown: value, measured, quantity };
}

/** Raises "could not be worked out" once per thing. */
function unknownValue(b: Builder, what: string): void {
  b.attention = true;
  if (!b.issues.some((i) => i.kind === 'valueUnknown' && i.what === what))
    b.issues.push({ kind: 'valueUnknown', what });
}

/** An annotation's tolerance, evaluated; one that does not evaluate is flagged, never dropped. */
function toleranceOf(
  a: { tolerance?: Tolerance },
  quantity: 'length' | 'angle',
  ctx: PlacementContext,
  b: Builder,
): { tolerance?: ToleranceValue; toleranceUnknown?: Tolerance['kind'] } {
  if (!a.tolerance) return {};
  const tolerance = evaluateTolerance(a.tolerance, (e) => ctx.evaluate(e, quantity));
  if (tolerance) return { tolerance };
  unknownValue(b, 'its tolerance');
  return { toleranceUnknown: a.tolerance.kind };
}

/** The label of a dimension (value only when the resolution is ok). */
function labelFor(
  a: DimensionAnnotation,
  res: AnnotationResolution | undefined,
  ctx: PlacementContext,
  b: Builder,
  size?: SizeSymbol,
): TextBlock {
  const quantity = a.kind === 'angle' ? 'angle' : 'length';
  const ok = res?.state === 'ok';
  const value = ok ? res.value : undefined;
  const label = dimensionLabel({
    ...(value !== undefined ? { value } : {}),
    quantity,
    ...(size ? { size } : {}),
    // A chamfer's tolerance is part of its value text.
    ...(a.kind === 'chamfer'
      ? { valueText: chamferCallout(a, res, ctx, b) }
      : toleranceOf(a, quantity, ctx, b)),
    ...(a.text ? { text: a.text } : {}),
    ...(a.inspection ? { inspection: true } : {}),
    ...(ok && res.count !== undefined ? { count: res.count } : {}),
    numbers: ctx.style.numbers,
    ...(ctx.fitDeviations ? { fitDeviations: ctx.fitDeviations } : {}),
  });
  if (label.warnings.length > 0 && a.tolerance?.kind === 'fit')
    b.issues.push({
      kind: 'fitDeviationsUnknown',
      fit: [a.tolerance.hole, a.tolerance.shaft].filter(Boolean).join('/'),
    });
  return layoutDimensionLabel(label, ctx.style.text.dimension);
}

/** Readable measuring direction: +x first, then +y. */
function canonical(u: Vec2): Vec2 {
  return u[0] > 1e-9 || (Math.abs(u[0]) <= 1e-9 && u[1] > 0) ? u : [-u[0], -u[1]];
}

/** Where a linear dimension's line goes: lane outside the outline or offset from the geometry. */
function dimensionLineAcross(
  placement: AnnotationPlacement,
  u: Vec2,
  pts: Vec2[],
  ctx: PlacementContext,
  b: Builder,
): number | undefined {
  const n = perp2(u);
  const l = placement.layout;
  const d = ctx.style.dimension;
  if (l.kind === 'offset') {
    const ts = pts.map((p) => dot2(p, n));
    return (l.distance >= 0 ? Math.max(...ts) : Math.min(...ts)) + l.distance;
  }
  if (l.kind === 'lane') {
    const o = viewOutline(ctx.view);
    const off = d.firstLane + l.lane * d.laneSpacing;
    const horizontal = Math.abs(u[1]) < 1e-6;
    const vertical = Math.abs(u[0]) < 1e-6;
    if ((l.side === 'top' || l.side === 'bottom') && horizontal)
      return l.side === 'top' ? o.max[1] + off : o.min[1] - off;
    // u = (0, 1): n = (−1, 0), so "across" is −x.
    if ((l.side === 'left' || l.side === 'right') && vertical)
      return l.side === 'left' ? -(o.min[0] - off) : -(o.max[0] + off);
    b.issues.push({ kind: 'layoutDoesNotFit', layout: 'lane', annotation: 'linear' });
    b.attention = true;
    return undefined;
  }
  return undefined;
}

/** For each ref: its sheet points (by `at`) and the point the extension starts from. */
function measuredPoints(
  anchors: (AnnotationAnchor | null)[],
  a: Annotation,
  ctx: PlacementContext,
): Vec2[][] | null {
  const out: Vec2[][] = [];
  const direction = 'direction' in a ? a.direction : undefined;
  for (let i = 0; i < 2; i++) {
    const an = anchors[i];
    if (!an) return null;
    const at = a.at?.[i];
    // An extreme (M4.1): the extension foot is the entity's tangent point or end along the
    // dimension's direction. Without a direction the validator flags it; measure as `self`.
    if ((at === 'min' || at === 'max') && direction)
      out.push([partToSheet(ctx.view, extremePoint(an, at, direction))]);
    else out.push(sheetPoints(ctx.view, an, at));
  }
  return out;
}

function dimensionGeometry(
  placement: AnnotationPlacement,
  a: DimensionAnnotation,
  res: AnnotationResolution | undefined,
  ctx: PlacementContext,
  b: Builder,
): DimensionGeometry | null {
  const anchors = anchorsOf(res);
  const v = ctx.view;
  const style = ctx.style.dimension;
  const h = ctx.style.text.dimension;
  const common = {
    style,
    h,
    ...(placement.text?.shift !== undefined ? { shift: placement.text.shift } : {}),
    ...(placement.text?.side !== undefined ? { side: placement.text.side } : {}),
    ...(placement.witness ? { witness: placement.witness } : {}),
    ...(placement.arrows ? { arrows: placement.arrows } : {}),
  };
  const notMeasurable = () => {
    b.issues.push({ kind: 'notMeasurableInView', viewId: v.view.id });
    b.attention = true;
    return null;
  };

  if (a.kind === 'linear' || a.kind === 'aligned' || a.kind === 'ordinate') {
    const pts = measuredPoints(anchors, a, ctx);
    if (!pts) {
      b.issues.push({ kind: 'anchorsMissing' });
      return null;
    }
    let u: Vec2 | null;
    if (a.kind === 'aligned') {
      const c0 = centroid(pts[0] as Vec2[]);
      const c1 = centroid(pts[1] as Vec2[]);
      u = dist2(c0, c1) < 1e-9 ? null : norm2(sub2(c1, c0));
    } else if (a.direction) {
      u = viewDirection(v, a.direction);
    } else {
      // Natural separation: the normal of a plane (or the perpendicular between lines).
      const an = anchors[0] as AnnotationAnchor;
      const n3 = an.kind === 'plane' ? an.normal : null;
      if (n3) u = viewDirection(v, n3);
      else {
        const seg0 = projectedSegment(v, an);
        const seg1 = anchors[1] ? projectedSegment(v, anchors[1]) : null;
        if (seg0 && seg1) u = perp2(norm2(sub2(seg0[1], seg0[0])));
        else {
          b.issues.push({ kind: 'directionMissing' });
          b.attention = true;
          return null;
        }
      }
    }
    if (!u) return notMeasurable();
    u = canonical(u);
    const all = [...(pts[0] as Vec2[]), ...(pts[1] as Vec2[])];
    const across = dimensionLineAcross(placement, u, all, ctx, b);
    if (across === undefined) return null;
    const n = perp2(u);
    // Each side: measured coordinate (mean along u), extension from the point nearest the line.
    const pick = (ps: Vec2[]): Vec2 => {
      const s = ps.reduce((acc, p) => acc + dot2(p, u as Vec2), 0) / ps.length;
      let best = ps[0] as Vec2;
      for (const p of ps)
        if (Math.abs(dot2(p, n) - across) < Math.abs(dot2(best, n) - across)) best = p;
      return add2(scale2(u as Vec2, s), scale2(n, dot2(best, n)));
    };
    const p1 = pick(pts[0] as Vec2[]);
    const p2 = pick(pts[1] as Vec2[]);
    if (Math.abs(dot2(sub2(p2, p1), u)) < 1e-9 && a.kind !== 'ordinate') return notMeasurable();
    if (a.kind === 'ordinate')
      return ordinateGeometry(p2, u, across, labelFor(a, res, ctx, b), ctx);
    return linearLayout({ p1, p2, dir: u, across, label: labelFor(a, res, ctx, b), ...common });
  }

  if (a.kind === 'radius' || a.kind === 'diameter') {
    const an = anchors[0];
    if (!an) {
      b.issues.push({ kind: 'anchorsMissing' });
      return null;
    }
    // A torus (a fillet at a shaft step, M4.1): its radius on the meridian circle on the side the
    // stored leader angle points to (deterministic from the placement).
    if (an.kind === 'torus') {
      if (a.kind !== 'radius' || placement.layout.kind !== 'radial') return notMeasurable();
      const m = torusMeridian(v, an, placement.layout.angle);
      if (!m) return notMeasurable();
      return radialLayout({
        center: m.center,
        radius: m.radius,
        angle: placement.layout.angle,
        distance: placement.layout.distance,
        kind: 'radius',
        label: labelFor(a, res, ctx, b, 'radius'),
        style,
        h,
      });
    }
    // A sphere is anchored by its centre (kernel-client): it is seen as a circle of its own radius
    // in every view, so it is laid out like a circle seen face-on, with S before the symbol.
    const sphere = an.kind === 'point' && res?.state === 'ok' && res.value !== undefined;
    if (an.kind !== 'circle' && !sphere) return notMeasurable();
    const pc: ReturnType<typeof projectCircle> =
      an.kind === 'circle'
        ? projectCircle(v, an)
        : {
            kind: 'faceOn',
            center: partToSheet(v, (an as { at: Vec3 }).at),
            radius: (a.kind === 'diameter' ? 0.5 : 1) * (res?.value as number) * v.scale,
          };
    const size: SizeSymbol =
      a.kind === 'radius'
        ? sphere
          ? 'sphericalRadius'
          : 'radius'
        : sphere
          ? 'sphericalDiameter'
          : 'diameter';
    if (placement.layout.kind === 'radial') {
      if (pc.kind !== 'faceOn') return notMeasurable();
      // Beside the end of an arc there is nothing for the arrow to touch: it stays on the arc.
      const asked = (placement.layout.angle * Math.PI) / 180;
      const spans = a.kind === 'radius' ? arcSpans(v, ctx.projection, pc.center, pc.radius) : [];
      const on = onArc(asked, spans);
      return radialLayout({
        center: pc.center,
        radius: pc.radius,
        angle: on === asked ? placement.layout.angle : (on * 180) / Math.PI,
        distance: placement.layout.distance,
        kind: a.kind,
        label: labelFor(a, res, ctx, b, size),
        style,
        h,
      });
    }
    // A diameter seen side-on is dimensioned across its silhouettes.
    if (pc.kind !== 'sideOn' || a.kind !== 'diameter') return notMeasurable();
    const u = canonical(pc.across);
    const p1 = add2(pc.center, scale2(u, -pc.radius));
    const p2 = add2(pc.center, scale2(u, pc.radius));
    const across = dimensionLineAcross(placement, u, [p1, p2], ctx, b);
    if (across === undefined) return null;
    return linearLayout({
      p1,
      p2,
      dir: u,
      across,
      label: labelFor(a, res, ctx, b, size),
      ...common,
    });
  }

  if (a.kind === 'angle') {
    if (placement.layout.kind !== 'arc') return null;
    const [a0, a1] = anchors;
    if (!a0 || !a1) {
      b.issues.push({ kind: 'anchorsMissing' });
      return null;
    }
    const found = angleLegs(v, [a0, a1], a.at);
    if (!found) return notMeasurable();
    // The sector whose opening is the printed value, so the arc never contradicts the number.
    const value = res?.state === 'ok' ? res.value : undefined;
    const sector = angleSector(found.legs, value, a.measure, placement.layout.opposite);
    const [r0, r1] = sector.legs;
    return angularLayout({
      vertex: found.vertex,
      a: r0.dir,
      b: r1.dir,
      extentA: r0.ext,
      extentB: r1.ext,
      radius: placement.layout.radius,
      ...(sector.reflex ? { reflex: true } : {}),
      label: labelFor(a, res, ctx, b),
      style,
      h,
      ...(placement.text?.shift !== undefined ? { shift: placement.text.shift } : {}),
    });
  }

  // Chamfer in its linear form (offset): along the chamfer face's projected segment.
  if (a.kind === 'chamfer') {
    const an = anchors[0];
    const seg = an ? projectedSegment(v, an) : null;
    if (!seg) return an ? notMeasurable() : null;
    const u = canonical(norm2(sub2(seg[1], seg[0])));
    const across = dimensionLineAcross(placement, u, seg, ctx, b);
    if (across === undefined) return null;
    const label = labelFor(a, res, ctx, b);
    return linearLayout({ p1: seg[0], p2: seg[1], dir: u, across, label, ...common });
  }
  return null;
}

function centroid(ps: Vec2[]): Vec2 {
  const s = ps.reduce((acc, p) => add2(acc, p), [0, 0] as Vec2);
  return scale2(s, 1 / Math.max(1, ps.length));
}

/** Ordinate: an extension line from the feature to the lane, the value at its end (no arrows). */
function ordinateGeometry(
  target: Vec2,
  u: Vec2,
  across: number,
  label: TextBlock,
  ctx: PlacementContext,
): DimensionGeometry {
  const n = perp2(u);
  const d = ctx.style.dimension;
  const h = ctx.style.text.dimension;
  const t = dot2(target, n);
  const sgn = Math.sign(across - t) || 1;
  const s = dot2(target, u);
  const at = (tt: number): Vec2 => add2(scale2(u, s), scale2(n, tt));
  const end = at(across);
  const prims: Primitive[] = [{ kind: 'line', a: at(t + sgn * d.extensionGap), b: end }];
  // The value reads along the extension line, beyond its end.
  const dir = scale2(n, sgn);
  const ang = (angle2(dir) * 180) / Math.PI;
  const readable = ang > 90 + 1e-9 || ang <= -90 + 1e-9 ? ang - 180 * Math.sign(ang) : ang;
  const flip = Math.abs(readable - ang) > 1e-9;
  const a = (readable * Math.PI) / 180;
  const startAlong = flip ? -(0.5 * h + label.width) : 0.5 * h;
  const origin = add2(end, scale2(dir, flip ? -startAlong - label.width : startAlong));
  const c = Math.cos(a);
  const sn = Math.sin(a);
  const y0 = -(label.box.min[1] + label.box.max[1]) / 2;
  const pt = (p: Vec2): Vec2 => [
    origin[0] + p[0] * c - (p[1] + y0) * sn,
    origin[1] + p[0] * sn + (p[1] + y0) * c,
  ];
  for (const p of label.prims) prims.push(movePrimLocal(p, pt, readable));
  const { min, max } = label.box;
  return {
    prims,
    textBox: [pt(min), pt([max[0], min[1]]), pt(max), pt([min[0], max[1]])],
    line: [target, end],
    arrowsOutside: false,
  };
}

function movePrimLocal(p: Primitive, pt: (q: Vec2) => Vec2, angleDeg: number): Primitive {
  switch (p.kind) {
    case 'text':
      return { ...p, at: pt(p.at), angle: p.angle + angleDeg };
    case 'line':
      return { ...p, a: pt(p.a), b: pt(p.b) };
    case 'polyline':
      return { ...p, points: p.points.map(pt) };
    case 'fill':
      return { ...p, loops: p.loops.map((l) => l.map(pt)) };
    case 'arc':
      return {
        ...p,
        center: pt(p.center),
        start: p.start + (angleDeg * Math.PI) / 180,
        end: p.end + (angleDeg * Math.PI) / 180,
      };
    default:
      return p;
  }
}

/** A chamfer's value text, `2 × 45°` or `2 ±0.1 × 45°`; the texts around it are the label's. */
function chamferCallout(
  a: Extract<Annotation, { kind: 'chamfer' }>,
  res: AnnotationResolution | undefined,
  ctx: PlacementContext,
  b: Builder,
): string {
  if (res?.state !== 'ok') return '?';
  const { numbers } = ctx.style;
  const data = ctx.features?.chamfer?.(a) ?? { distance: res.value };
  const second =
    a.form === 'distanceAngle'
      ? 'angle' in data
        ? data.angle
        : undefined
      : 'distance2' in data
        ? data.distance2
        : undefined;
  if (data.distance === undefined || second === undefined) unknownValue(b, 'its size');
  const tol = toleranceOf(a, 'length', ctx, b);
  const text = { ...(a.text?.precision !== undefined ? { precision: a.text.precision } : {}) };
  const first = labelText(
    dimensionLabel({
      ...(data.distance !== undefined ? { value: data.distance } : {}),
      quantity: 'length',
      ...tol,
      text,
      numbers,
    }),
  );
  return chamferText(a.form, data, numbers, first);
}

/** Leader-based annotations: notes, frames, datums, surface finish, hole and chamfer callouts. */
function leaderGeometry(
  placement: AnnotationPlacement,
  a: Annotation,
  res: AnnotationResolution | undefined,
  ctx: PlacementContext,
  b: Builder,
): DimensionGeometry | null {
  const stored = placement.layout;
  if (stored.kind !== 'leader') return null;
  let l = stored;
  const v = ctx.view;
  const h = a.kind === 'note' ? ctx.style.text.note : ctx.style.text.dimension;
  const style = ctx.style.dimension;

  // Attach point, and the line it sits on (a surface seen edge-on, an edge, a dimension line).
  let attach: Vec2 | undefined;
  let anchor: AnnotationAnchor | null | undefined;
  let on: [Vec2, Vec2] | undefined;
  let below = false;
  let drawn: typeof l | undefined;
  if (l.attach.kind === 'ref') {
    let anchors = anchorsOf(res);
    if (
      (a.kind === 'geometricTolerance' || a.kind === 'datumFeature') &&
      a.refs.length === 0 &&
      a.appliesTo
    )
      anchors = anchorsOf(ctx.resolutions.get(a.appliesTo));
    anchor = anchors[l.attach.index];
    if (anchor) {
      attach = attachPoint(v, anchor, l.attach.t);
      const seg = projectedSegment(v, anchor);
      if (seg && dist2(seg[0], seg[1]) > 1e-9) on = seg;
      const target =
        a.kind === 'chamfer' || a.kind === 'surfaceFinish' || a.kind === 'note' ? a.refs : [];
      const pointed = target[l.attach.index];
      const face = pointed?.kind === 'face' ? pointed.name : undefined;
      const profile = face ? faceProfile(v, ctx.projection, face, anchor, pointed?.path) : [];
      const to = profileToward(profile, l.text);
      if (to) {
        on = to;
        attach = lerp2(to[0], to[1], l.attach.t ?? 0.5);
      }
    }
  } else {
    const other = ctx.placed.get(l.attach.placementId);
    if (!other || other.textBox.length === 0) {
      b.issues.push({ kind: 'attachTargetMissing', placementId: l.attach.placementId });
      b.attention = true;
    } else if (l.attach.kind === 'placement') {
      const xs = other.textBox.map((p) => p[0]);
      const ys = other.textBox.map((p) => p[1]);
      attach = [Math.min(...xs), Math.min(...ys)];
      below = true;
    } else if (other.line && dist2(other.line[0], other.line[1]) > 1e-9) {
      on = other.line;
      // Never at the end the dimension's own text is beyond (its leader and value are there):
      // drawn at the other end, mirrored, so the datum still points out of the dimension.
      const end = dimensionLineEnd(l.attach.t);
      if (freeDimensionLineEnd(end, other.line, other.textBox) !== end) {
        l = flipDimensionLineEnd(l, other.line);
        drawn = l;
      }
      attach = lerp2(
        other.line[0],
        other.line[1],
        l.attach.kind === 'dimensionLine' ? l.attach.t : 0,
      );
    } else {
      // Not a dimension (a leader's own `line` is one point): nothing to sit in line with.
      b.issues.push({ kind: 'attachTargetMissing', placementId: l.attach.placementId });
      b.attention = true;
    }
  }
  if (!attach) {
    if (l.attach.kind === 'ref') b.issues.push({ kind: 'anchorsMissing' });
    return null;
  }
  const at0 = attach;
  const bendPts = (l.bends ?? []).map((p) => add2(at0, p));

  // Content block in a local frame.
  const content = leaderContent(a, res, ctx, h, b);
  const textAt = add2(attach, l.text);
  const prims: Primitive[] = [];
  let placeAt: Vec2;
  let side: 'left' | 'right' = 'right';
  const geometry: LeaderGeometry = {
    attach: l.attach.kind,
    at: attach,
    ...(on ? { on } : {}),
    bends: bendPts,
    text: textAt,
    ...(drawn ? { layout: drawn } : {}),
  };
  b.leader = geometry;

  if (below) {
    // A frame (or note) with another placement's text (under or beside it): no leader.
    placeAt = add2(attach, [l.text[0], l.text[1] - 0.5 * h - content.box.max[1]]);
    // A tolerance frame that was moved away from the text keeps saying which feature it is for: a
    // leader in line with the dimension line, to its free end (ISO 1101: the axis or the median).
    const other = l.attach.kind === 'placement' ? ctx.placed.get(l.attach.placementId) : undefined;
    if (a.kind === 'geometricTolerance' && other && Math.hypot(l.text[0], l.text[1]) > 2 * h) {
      const min = add2(content.box.min, placeAt);
      const max = add2(content.box.max, placeAt);
      const line = other.line && dist2(other.line[0], other.line[1]) > 1e-9 ? other.line : null;
      const middle: Vec2 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
      let end = attach;
      let turn: Vec2[] = [];
      if (line) {
        const wanted = dist2(middle, line[0]) < dist2(middle, line[1]) ? 0 : 1;
        const e = freeDimensionLineEnd(wanted, line, other.textBox);
        end = line[e];
        const out = norm2(sub2(end, line[1 - e] as Vec2));
        turn = [add2(end, scale2(out, Math.max(h, 2 * style.arrow.length)))];
      }
      const from = turn[0] ?? end;
      const to: Vec2 = [from[0] < middle[0] ? min[0] : max[0], middle[1]];
      const lg = leaderLayout({
        attach: end,
        bends: turn,
        text: to,
        contentWidth: 0,
        terminator: line ? 'arrow' : 'none',
        style,
        h,
      });
      prims.push(...lg.prims);
    }
    prims.push(...shift(content.prims, placeAt));
    return finish(prims, content.box, placeAt);
  }

  // A ref attach off the ends of its line sits on the line's extension (a thin line out to it).
  const t = l.attach.kind === 'ref' ? l.attach.t : undefined;
  const extension = (reach: number) => {
    if (!on || t === undefined || (t >= 0 && t <= 1)) return;
    const end = t < 0 ? on[0] : on[1];
    if (dist2(end, at0) <= style.extensionGap) return;
    const out = norm2(sub2(at0, end));
    prims.push({
      kind: 'line',
      a: add2(end, scale2(out, style.extensionGap)),
      b: add2(at0, scale2(out, reach + style.extensionOvershoot)),
    });
  };
  // Across a surface's line, out of the material (the face's outward normal as seen in the view);
  // null when the anchor is not a plane seen edge-on.
  const across = (): Vec2 | null => {
    if (!on || l.attach.kind !== 'ref') return null;
    const out = outwardOffset(v, anchor, 1);
    if (!out) return null;
    const n = perp2(norm2(sub2(on[1], on[0])));
    return dot2(out, n) < 0 ? scale2(n, -1) : n;
  };
  const toward = bendPts[0] ?? textAt;

  if (a.kind === 'datumFeature') {
    const tri = datumTriangleSize(h);
    const glyph = datumTriangleFilled(ctx.standard) ? 'datumTriangle' : 'datumTriangleOpen';
    // The triangle's axis (ISO 5459, ASME Y14.5 §6.3): on a surface, across its line and out of
    // the material, whichever side the letter box is dragged to; on another line (an edge, an
    // axis), across it to the leader's side; in line with a dimension line, pointing out of its
    // end; else along the leader. The leader leaves the apex along that axis (`leaderCorners`).
    let axis: Vec2;
    let held = true;
    if (on && l.attach.kind === 'dimensionLine') {
      const u = norm2(sub2(on[1], on[0]));
      axis = l.attach.t < 0.5 ? scale2(u, -1) : u;
    } else if (on) {
      const n = perp2(norm2(sub2(on[1], on[0])));
      axis = across() ?? (dot2(sub2(toward, attach), n) < 0 ? scale2(n, -1) : n);
      extension(tri.base / 2);
    } else {
      held = false;
      const d = sub2(toward, attach);
      axis = Math.hypot(d[0], d[1]) < 1e-9 ? [0, 1] : norm2(d);
    }
    prims.push(...placeSymbol(glyph, attach, tri.base, angle2(axis) - Math.PI / 2));
    const apex = add2(attach, scale2(axis, tri.height));
    const corners = held ? leaderCorners(apex, axis, toward, h) : [];
    const pts = [apex, ...corners, ...bendPts, textAt];
    if (held) geometry.axis = axis;
    geometry.path = pts;
    if (dist2(apex, textAt) > 1e-9 || pts.length > 2) prims.push({ kind: 'polyline', points: pts });
    const prev = pts[pts.length - 2] ?? apex;
    const d = sub2(textAt, prev);
    const box = content.box;
    if (Math.abs(d[1]) >= Math.abs(d[0])) {
      placeAt = d[1] >= 0 ? textAt : add2(textAt, [0, -(box.max[1] - box.min[1])]);
    } else {
      const w = box.max[0] - box.min[0];
      placeAt = add2(textAt, [d[0] >= 0 ? w / 2 : -w / 2, -(box.max[1] - box.min[1]) / 2]);
    }
    prims.push(...shift(content.prims, placeAt));
    return finish(prims, content.box, placeAt);
  }

  if (a.kind === 'surfaceFinish') {
    // On the surface itself, on its free side, turned so that it reads from the bottom or the
    // right (ISO 21920-1, ASME Y14.36); a surface facing another way takes a leader.
    const normal = on
      ? (across() ?? freeSide(v, ctx.projection, attach, perp2(norm2(sub2(on[1], on[0])))))
      : null;
    let end = textAt;
    extension(0);
    if (dist2(textAt, attach) < 1e-9 && bendPts.length === 0) {
      const facing = normal ? (angle2(normal) * 180) / Math.PI : 90;
      if (facing >= 30 || facing <= -180 + 1e-6) {
        const turn = (facing < 0 ? facing + 360 : facing) - 90;
        prims.push(...content.prims.map((p) => movePrimLocal(p, turned(attach, turn), turn)));
        const { min, max } = content.box;
        const corners: Vec2[] = [min, [max[0], min[1]], max, [min[0], max[1]]];
        return {
          prims,
          textBox: corners.map(turned(attach, turn)),
          line: [attach, attach],
          arrowsOutside: false,
        };
      }
      const out = scale2(normal as Vec2, 4 * h);
      end = add2(attach, [out[0] + (Math.abs(out[0]) < h ? 2 * h : 0), out[1]]);
      geometry.text = end;
    }
    // At the end of a leader the symbol stands on the landing, beside the line and never on it.
    const prev = bendPts[bendPts.length - 1] ?? attach;
    const right = end[0] >= prev[0];
    const width = content.box.max[0] - content.box.min[0] + 0.4 * h;
    const path: Vec2[] = [attach, ...bendPts, end];
    geometry.path = path;
    const lg = leaderLayout({
      attach,
      bends: bendPts,
      text: end,
      contentWidth: 0,
      terminator: 'arrow',
      style,
      h,
    });
    prims.push(...lg.prims);
    prims.push({ kind: 'line', a: end, b: add2(end, [right ? width : -width, 0]) });
    placeAt = add2(end, [
      right ? 0.2 * h - content.box.min[0] : -0.2 * h - content.box.max[0],
      -Math.min(0, content.box.min[1]),
    ]);
    prims.push(...shift(content.prims, placeAt));
    return finish(prims, content.box, placeAt);
  }

  const terminator = anchor && isSurfaceFaceOn(v, anchor) ? 'dot' : 'arrow';
  extension(0);
  // A frame's arrow meets a surface seen edge-on square to it, from outside the material
  // (ISO 1101: the arrow gives the zone's width direction); the leader turns after that leg.
  const normal = a.kind === 'geometricTolerance' ? across() : null;
  const corners = normal
    ? leaderCorners(attach, normal, toward, Math.max(h, 2 * style.arrow.length))
    : [];
  if (normal) geometry.axis = normal;
  geometry.path = [attach, ...corners, ...bendPts, textAt];
  const lg = leaderLayout({
    attach,
    bends: [...corners, ...bendPts],
    text: textAt,
    ...(l.landing ? { landing: l.landing } : {}),
    contentWidth: content.width,
    terminator,
    style,
    h,
    ...(a.kind === 'geometricTolerance' && a.allAround ? { allAround: true } : {}),
  });
  prims.push(...lg.prims);
  side = lg.side;
  const mid = (content.box.min[1] + content.box.max[1]) / 2;
  const gap = a.kind === 'geometricTolerance' ? 0 : 0.4 * h;
  placeAt =
    side === 'right'
      ? add2(lg.contentAt, [gap - content.box.min[0], -mid])
      : add2(lg.contentAt, [-gap - content.box.max[0], -mid]);
  // Text lines sit on the landing (their first baseline just above it), frames centre on it.
  if (a.kind !== 'geometricTolerance')
    placeAt = add2(placeAt, [0, mid - content.firstBaseline + 0.4 * h]);
  prims.push(...shift(content.prims, placeAt));
  return finish(prims, content.box, placeAt);
}

function finish(prims: Primitive[], box: Box2, at: Vec2): DimensionGeometry {
  const min = add2(box.min, at);
  const max = add2(box.max, at);
  return {
    prims,
    textBox: [min, [max[0], min[1]], max, [min[0], max[1]]],
    line: [at, at],
    arrowsOutside: false,
  };
}

/** Turns local points by an angle (degrees) and moves them to `at`. */
function turned(at: Vec2, degrees: number): (q: Vec2) => Vec2 {
  const a = (degrees * Math.PI) / 180;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return (q) => [at[0] + q[0] * c - q[1] * s, at[1] + q[0] * s + q[1] * c];
}

function shift(prims: Primitive[], at: Vec2): Primitive[] {
  return prims.map((p) => movePrimLocal(p, (q) => add2(q, at), 0));
}

interface Content extends TextBlock {
  /** Baseline of the first text line, local y. */
  firstBaseline: number;
}

function linesBlock(lines: TextRun[][], h: number): Content {
  const blk = layoutLines(lines, [0, 0], h);
  return { ...blk, firstBaseline: 0 };
}

function leaderContent(
  a: Annotation,
  res: AnnotationResolution | undefined,
  ctx: PlacementContext,
  h: number,
  b: Builder,
): Content {
  const numbers = ctx.style.numbers;
  const ev = (e: Expr) => ctx.evaluate(e, 'length');
  switch (a.kind) {
    case 'geometricTolerance': {
      const z = a.zone;
      const pu = z.perUnit
        ? (() => {
            const value = ev(z.perUnit.value);
            const length = ev(z.perUnit.length);
            const width = z.perUnit.width !== undefined ? ev(z.perUnit.width) : undefined;
            return value !== undefined && length !== undefined
              ? { value, length, ...(width !== undefined ? { width } : {}) }
              : undefined;
          })()
        : undefined;
      const value = ev(z.value);
      const projected = z.projected !== undefined ? ev(z.projected) : undefined;
      const unequal = z.unequal !== undefined ? ev(z.unequal) : undefined;
      const f = layoutFrame({
        annotation: a,
        zone: {
          ...(value !== undefined ? { value } : {}),
          ...(projected !== undefined ? { projected } : {}),
          ...(unequal !== undefined ? { unequal } : {}),
          ...(pu ? { perUnit: pu } : {}),
        },
        datumLabel: datumLabelFor(ctx.annotations),
        standard: ctx.standard,
        numbers,
        h,
      });
      if (f.incomplete) b.attention = true;
      const zoneKnown =
        value !== undefined &&
        (z.perUnit === undefined || pu !== undefined) &&
        (z.projected === undefined || projected !== undefined) &&
        (z.unequal === undefined || unequal !== undefined);
      if (!zoneKnown) unknownValue(b, 'its tolerance zone');
      return { ...f, firstBaseline: (f.height - h) / 2 };
    }
    case 'datumFeature': {
      const d = layoutDatumBox(a.label, h);
      if (d.attention) b.attention = true;
      // Origin at the box's bottom-middle; shift so the local box starts at x = 0.
      return { ...d, firstBaseline: h / 2 };
    }
    case 'surfaceFinish': {
      const values = {
        requirements: a.requirements.map((r) => ev(r.value)),
        ...(a.allowance !== undefined
          ? (() => {
              const x = ev(a.allowance);
              return x !== undefined ? { allowance: x } : {};
            })()
          : {}),
      };
      const s = layoutSurfaceFinish(a, values, numbers, h);
      if (s.attention) unknownValue(b, 'one of its values');
      return { ...s, firstBaseline: 0 };
    }
    case 'note':
      return linesBlock(noteLines(a.text), h);
    case 'holeCallout': {
      const data = res?.state === 'ok' ? ctx.features?.hole?.(a) : undefined;
      if (!data) {
        if (res?.state === 'ok') unknownValue(b, 'the hole’s size');
        b.attention = true;
        return linesBlock([[{ kind: 'text', text: '?' }]], h);
      }
      const withCount = { ...data, count: res?.instances?.length ?? data.count };
      const show = a.show ?? {};
      const tol = toleranceOf(a, 'length', ctx, b);
      if (show.depth !== false) {
        if (data.depth === 'unknown') unknownValue(b, 'the hole’s depth');
        if (data.thread?.depth === 'unknown' && show.thread !== false)
          unknownValue(b, 'the thread’s depth');
      }
      const lines = holeCalloutLines({ ...withCount, ...tol }, numbers, show);
      return linesBlock(lines, h);
    }
    case 'chamfer':
      return { ...labelFor(a, res, ctx, b), firstBaseline: 0 };
    default: {
      // A dimension placed with a leader (flagged by layoutFits): show its label.
      if (isDimension(a)) {
        const lab = labelFor(a, res, ctx, b);
        return { ...lab, firstBaseline: 0 };
      }
      return linesBlock([[{ kind: 'text', text: '?' }]], h);
    }
  }
}

/**
 * Lays out every placement of one view, targets before the placements that attach to them.
 * Placement order otherwise follows ids (deterministic output).
 */
export function layoutView(
  placements: readonly AnnotationPlacement[],
  ctx: Omit<PlacementContext, 'placed'>,
): PlacedAnnotation[] {
  const placed = new Map<Id, PlacedAnnotation>();
  const byId = new Map(placements.map((p) => [p.id, p]));
  const order: AnnotationPlacement[] = [];
  const state = new Map<Id, 'visiting' | 'done'>();
  const visit = (p: AnnotationPlacement) => {
    const s = state.get(p.id);
    if (s === 'done' || s === 'visiting') return;
    state.set(p.id, 'visiting');
    if (p.layout.kind === 'leader' && p.layout.attach.kind !== 'ref') {
      const t = byId.get(p.layout.attach.placementId);
      if (t) visit(t);
    }
    state.set(p.id, 'done');
    order.push(p);
  };
  for (const p of [...placements].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)))
    visit(p);
  const out: PlacedAnnotation[] = [];
  for (const p of order) {
    const a = ctx.annotations.get(p.annotationId);
    if (!a) continue;
    const r = layoutPlacement(p, a, { ...ctx, placed });
    placed.set(p.id, r);
    out.push(r);
  }
  return out;
}
