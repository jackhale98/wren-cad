/**
 * One call from data to sheets: solve views, lay out every placement in its view's
 * configuration, compose each sheet and aggregate needs attention. Everything model-side is
 * injected (expression evaluation, resolutions, projections, issues, title block data), so this
 * runs in any worker or in tests against mocks.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type {
  Annotation,
  AnnotationIssue,
  AnnotationPlacement,
  AnnotationResolution,
  Balloon,
  Drawing,
  DrawingTable,
  DrawingView,
  Expr,
  GpsStandard,
  Id,
  Sheet,
  TitleBlockFields,
  Vec3,
  ViewProjection,
} from '@wren-cad/contracts';
import type { DisplayItem } from '../annotation/display';
import type { FitDeviationLookup } from '../annotation/tolerance';
import { type AttentionEntry, aggregateAttention, viewConfiguration } from '../attention/aggregate';
import { componentHatching, hatchOf } from '../balloon/hatching';
import {
  type AssemblyModel,
  type BalloonContext,
  balloonRadius,
  type DrawnComponent,
  Outlines,
  type PlacedBalloon,
  placeBalloon,
} from '../balloon/place';
import { clearestPlace, inkOfSheet, leaderPlaces, radialPlaces } from '../placement/clear';
import {
  type FeatureCalloutData,
  layoutPlacement,
  layoutView,
  type PlacedAnnotation,
  type PlacementContext,
} from '../placement/layout';
import type { TitleBlockData } from '../template/title-block';
import type { TemplateLayout } from '../template/types';
import {
  type ExprEvaluator,
  type RefResolver,
  solveViews,
  type ViewSolution,
  viewOutline,
} from '../view/solve';
import {
  type ComposedSheet,
  composeSheet,
  type SheetInput,
  type TableData,
  tableItems,
} from './compose';
import {
  type ConstructionCandidate,
  constructionItems,
  constructionShapes,
  usedConstruction,
} from './construction';
import { primitiveBox } from './obstacles';

/** What the views of one configuration are drawn from (audit 2.8). */
export interface ConfigurationModel {
  annotations: readonly Annotation[];
  bounds: { min: Vec3; max: Vec3 };
  evaluateAnnotation: (expr: Expr, kind: 'length' | 'angle') => number | undefined;
  annotationIssues: (annotation: Annotation, standard: GpsStandard) => AnnotationIssue[];
  features?: FeatureCalloutData;
  isConstruction?: (name: string) => boolean;
  /** Construction that is drawn with an annotation it does not itself refer to. */
  alsoDrawn?: (
    annotation: Annotation,
    resolution: AnnotationResolution,
  ) => readonly ConstructionCandidate[];
}

export interface DrawingBuildInput {
  drawing: Drawing;
  /** Annotations of the part or the assembly; undefined = the subject is missing. */
  annotations: readonly Annotation[] | undefined;
  configurationIds: ReadonlySet<Id>;
  /** Part bounds (`ShapeForDrawing.bounds`). */
  bounds: { min: Vec3; max: Vec3 };
  /** The box of what one view shows, where that is not all of its configuration as it stands. */
  boundsOf?: (view: DrawingView) => { min: Vec3; max: Vec3 };
  /** Drawing expressions: scales (`ratio`) and rotations (`angle`). */
  evaluate: ExprEvaluator;
  /** Annotation expressions: lengths in mm, angles in rad. */
  evaluateAnnotation: (expr: Expr, kind: 'length' | 'angle') => number | undefined;
  resolveRef?: RefResolver;
  projections: ReadonlyMap<Id, ViewProjection>;
  /** `view`: the one they are for; an exploded view has the components elsewhere. */
  resolutions: (
    configurationId: Id | null,
    view: DrawingView,
  ) => ReadonlyMap<Id, AnnotationResolution> | undefined;
  /**
   * The model of a configuration a view shows, when it is not the drawing's own: its values,
   * callout numbers and box. Absent (or undefined): what this input says for the drawing.
   */
  configuration?: (configurationId: Id | null) => ConfigurationModel | undefined;
  annotationIssues: (annotation: Annotation, standard: GpsStandard) => AnnotationIssue[];
  /** Title block data for a sheet (1-based index and count included). */
  titleBlock: (sheet: Sheet, index: number, count: number) => TitleBlockData;
  projectFields?: TitleBlockFields;
  fitDeviations?: FitDeviationLookup;
  features?: FeatureCalloutData;
  tables?: (table: DrawingTable) => TableData | undefined;
  centerMarkAnchors?: SheetInput['centerMarkAnchors'];
  /** The cylinders and threads of what a view shows; without them neither is drawn. */
  rounds?: SheetInput['rounds'];
  /**
   * Which ref names are construction geometry drawn when a placement uses them (ADR-095). Default
   * `defaultIsConstruction`: every construction name except a non-origin sketch point (the app
   * passes the part's standalone points too: `constructionNames`).
   */
  isConstruction?: (name: string) => boolean;
  /** Drawings of assemblies: what balloons, hatching and exploded views need to know. */
  assembly?: AssemblyModel;
}

export interface DrawingBuild {
  views: Map<Id, ViewSolution>;
  placed: PlacedAnnotation[];
  balloons: PlacedBalloon[];
  sheets: ComposedSheet[];
  attention: AttentionEntry[];
  /**
   * Lays out one placement as the build did, with `placement` in place of its stored one (a drag's
   * preview: ADR-094). Cheap (one placement); touches nothing in the build. `undefined` when the
   * placement's view or annotation is not in it. `moved`: placements already laid out again (by
   * id), so a leader attached to a dragged placement follows it.
   */
  relayout(
    placement: AnnotationPlacement,
    moved?: ReadonlyMap<Id, PlacedAnnotation>,
  ): PlacedAnnotation | undefined;
  /**
   * An annotation that is not in the drawing yet, laid out as it would be: what a tool shows while
   * it is being placed. `resolution`: what is known of it (anchors and value).
   */
  layoutNew(
    placement: AnnotationPlacement,
    annotation: Annotation,
    resolution: AnnotationResolution,
  ): PlacedAnnotation | undefined;
  /**
   * Where a radial dimension or a callout is clearest of what is on its sheet, near where it was
   * asked for. Its own layout when it cannot be moved or when no place is any better.
   */
  clearLayout(
    placement: AnnotationPlacement,
    fresh?: { annotation: Annotation; resolution: AnnotationResolution },
  ): AnnotationPlacement['layout'];
  /** As `relayout`, for a balloon. */
  relayoutBalloon(balloon: Balloon): PlacedBalloon | undefined;
  /** What the balloons of a view are placed from; `undefined` when the view is not drawn. */
  balloonContext(viewId: Id): BalloonContext | undefined;
}

export function buildDrawing(input: DrawingBuildInput): DrawingBuild {
  const { drawing } = input;
  const modelOf = (
    v: DrawingView,
  ): Omit<ConfigurationModel, 'annotations'> & {
    annotations: readonly Annotation[];
  } =>
    input.configuration?.(viewConfiguration(drawing, v)) ?? {
      ...input,
      annotations: input.annotations ?? [],
    };
  const byId = (list: readonly Annotation[]) => new Map(list.map((a) => [a.id, a]));
  const views = solveViews({
    drawing,
    bounds: input.bounds,
    boundsOf: (v) => input.boundsOf?.(v) ?? modelOf(v).bounds,
    evaluate: input.evaluate,
    ...(input.resolveRef ? { resolveRef: input.resolveRef } : {}),
    ...(input.assembly ? { explodedViewIds: input.assembly.explodedViewIds } : {}),
  });
  const placed: PlacedAnnotation[] = [];
  const contexts = new Map<Id, Omit<PlacementContext, 'placed'>>();
  const construction = new Map<Id, DisplayItem[]>();
  for (const v of drawing.views) {
    const sol = views.get(v.id);
    if (!sol?.ok || !input.annotations) continue;
    const res = input.resolutions(viewConfiguration(drawing, v), v) ?? new Map();
    const model = modelOf(v);
    const annotations = byId(model.annotations);
    const projection = input.projections.get(v.id);
    const ctx: Omit<PlacementContext, 'placed'> = {
      view: sol,
      style: drawing.style,
      standard: drawing.standard.gps,
      evaluate: model.evaluateAnnotation,
      annotations,
      resolutions: res,
      ...(input.fitDeviations ? { fitDeviations: input.fitDeviations } : {}),
      ...(model.features ? { features: model.features } : {}),
      ...(projection ? { projection } : {}),
    };
    contexts.set(v.id, ctx);
    const own = drawing.placements.filter((p) => p.viewId === v.id);
    placed.push(...layoutView(own, ctx));
    const used = usedConstruction(own, annotations, res, model.isConstruction, model.alsoDrawn);
    if (used.length > 0)
      construction.set(v.id, constructionItems(sol, constructionShapes(sol, used)));
  }
  const { assembly } = input;
  const own = drawing.balloons ?? [];
  const radius = balloonRadius(drawing.style, assembly?.items ?? []);
  const balloonContexts = new Map<Id, BalloonContext>();
  const balloonContext = (viewId: Id): BalloonContext | undefined => {
    const known = balloonContexts.get(viewId);
    if (known) return known;
    const view = views.get(viewId);
    const components = assembly && view?.ok ? assembly.components(view.view) : undefined;
    if (!assembly || !view?.ok || !components) return undefined;
    const projection = input.projections.get(viewId);
    const ctx: BalloonContext = {
      view,
      style: drawing.style,
      radius,
      model: assembly,
      components,
      outlines: projection ? new Outlines(view, projection) : undefined,
    };
    balloonContexts.set(viewId, ctx);
    return ctx;
  };
  const relayoutBalloon = (b: Balloon): PlacedBalloon | undefined => {
    const ctx = balloonContext(b.viewId);
    return ctx ? placeBalloon(b, ctx) : undefined;
  };
  const balloons = own.flatMap((b) => relayoutBalloon(b) ?? []);

  let hatching: Map<string, number> | undefined;
  const variantOf = (path: readonly Id[]): number => {
    if (!hatching) {
      const lists = drawing.views.flatMap((v): (readonly DrawnComponent[])[] => {
        const list = assembly?.components(v);
        return list ? [list] : [];
      });
      hatching = componentHatching(lists);
    }
    return hatchOf(hatching, path);
  };

  const count = drawing.sheets.length;
  const sheets = drawing.sheets.map((s, i) =>
    composeSheet({
      drawing,
      sheetId: s.id,
      views,
      projections: input.projections,
      placed,
      titleBlock: input.titleBlock(s, i + 1, count),
      ...(input.projectFields ? { projectFields: input.projectFields } : {}),
      ...(input.tables ? { tables: input.tables } : {}),
      ...(input.centerMarkAnchors ? { centerMarkAnchors: input.centerMarkAnchors } : {}),
      ...(input.rounds ? { rounds: input.rounds } : {}),
      construction,
      balloons,
      ...(assembly ? { hatchOf: variantOf } : {}),
    }),
  );
  const templates = new Map<Id, TemplateLayout>(sheets.map((s) => [s.sheetId, s.template]));
  const tablesOutside = drawing.tables.flatMap((t) => {
    const frame = templates.get(t.sheetId)?.frame;
    const data = t.kind === 'partsList' && frame ? input.tables?.(t) : undefined;
    if (!frame || !data) return [];
    const over = tableItems(t, data, drawing).some((i) => {
      const b = primitiveBox(i);
      return b
        ? b.min[0] < frame.min[0] - 0.01 ||
            b.min[1] < frame.min[1] - 0.01 ||
            b.max[0] > frame.max[0] + 0.01 ||
            b.max[1] > frame.max[1] + 0.01
        : false;
    });
    return over ? [{ tableId: t.id, sheetId: t.sheetId }] : [];
  });
  const attention = aggregateAttention({
    drawing,
    annotations: input.annotations,
    configurationIds: input.configurationIds,
    views,
    resolutions: input.resolutions,
    annotationIssues: input.annotationIssues,
    ...(input.configuration ? { configuration: input.configuration } : {}),
    placed,
    balloons,
    tablesOutside,
    templates,
  });
  let placedById: Map<Id, PlacedAnnotation> | undefined;
  const placedMap = () => {
    if (!placedById) placedById = new Map(placed.map((x) => [x.placementId, x]));
    return placedById;
  };
  const relayout = (
    placement: AnnotationPlacement,
    moved?: ReadonlyMap<Id, PlacedAnnotation>,
  ): PlacedAnnotation | undefined => {
    const ctx = contexts.get(placement.viewId);
    const a = ctx?.annotations.get(placement.annotationId);
    if (!ctx || !a) return undefined;
    const base = placedMap();
    return layoutPlacement(placement, a, {
      ...ctx,
      placed: moved && moved.size > 0 ? new Map([...base, ...moved]) : base,
    });
  };
  const layoutNew = (
    placement: AnnotationPlacement,
    annotation: Annotation,
    resolution: AnnotationResolution,
  ): PlacedAnnotation | undefined => {
    const ctx = contexts.get(placement.viewId);
    if (!ctx) return undefined;
    return layoutPlacement(placement, annotation, {
      ...ctx,
      annotations: new Map([...ctx.annotations, [annotation.id, annotation]]),
      resolutions: new Map([...ctx.resolutions, [annotation.id, resolution]]),
      placed: placedMap(),
    });
  };
  const clearLayout: DrawingBuild['clearLayout'] = (placement, fresh) => {
    const l = placement.layout;
    const sheetId = drawing.views.find((v) => v.id === placement.viewId)?.sheetId;
    const sheet = sheets.find((s) => s.sheetId === sheetId);
    const h = drawing.style.text.dimension;
    const places =
      l.kind === 'radial'
        ? radialPlaces(l, h)
        : l.kind === 'leader' && l.attach.kind === 'ref'
          ? [l, ...leaderPlaces(l, h)]
          : [];
    if (!sheet || places.length === 0) return l;
    const ink = inkOfSheet(
      sheet.list.items,
      sheet.template,
      drawing.views.flatMap((v) => {
        const s = v.sheetId === sheetId ? views.get(v.id) : undefined;
        return s?.ok ? [viewOutline(s)] : [];
      }),
      (item) => item.source?.kind === 'placement' && item.source.placementId === placement.id,
    );
    const lay = (p: AnnotationPlacement) =>
      fresh ? layoutNew(p, fresh.annotation, fresh.resolution) : relayout(p);
    return clearestPlace(placement, places, lay, ink)?.layout ?? l;
  };
  return {
    views,
    placed,
    layoutNew,
    clearLayout,
    balloons,
    sheets,
    attention,
    relayout,
    relayoutBalloon,
    balloonContext,
  };
}
