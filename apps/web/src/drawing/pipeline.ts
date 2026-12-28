/**
 * One build of a drawing: model data per configuration → solved views → projections → the
 * drawing package's `buildDrawing` (layout, display lists, needs attention). Async because the
 * projections come from the drawing kernel (a worker); everything else is synchronous data.
 */

import type {
  Annotation,
  Drawing,
  DrawingTable,
  DrawingView,
  EvalResult,
  Expr,
  HoleCalloutAnnotation,
  HoleFeature,
  Id,
  Part,
  Sheet,
  ViewProjection,
  WrenDoc,
} from '@wren-cad/contracts';
import {
  buildDrawing,
  type ConfigurationModel,
  constructionNames,
  type DrawingBuild,
  defaultIsConstruction,
  projectionRequest,
  solveViews,
  type TableData,
  type TitleBlockData,
  viewConfiguration,
} from '@wren-cad/drawing';
import type { HoleCalloutData, HoleDepth } from '@wren-cad/drawing/annotation';
import { drawingDocument } from '../doc/drawing-support';
import { featureIn } from '../model/parts';
import type { ConfigData, ConfigDataSource, ConfigLookup } from './config-data';
import { host } from './host';
import type { DrawingKernel } from './kernel';

const COLUMN_TITLES: Record<string, string> = {
  partNumber: 'PART NO.',
  description: 'DESCRIPTION',
  material: 'MATERIAL',
  mass: 'MASS',
  configuration: 'CONFIGURATION',
};

export interface Built {
  drawing: Drawing;
  part: Part;
  /** The drawing's own configuration. */
  main: ConfigData;
  data: ReadonlyMap<string, ConfigData>;
  build: DrawingBuild;
  projections: ReadonlyMap<Id, ViewProjection>;
  /** `draft` (PolyAlgo, shown first) or `exact` (HLRBRep_Algo: idle, and always for export). */
  quality: 'draft' | 'exact';
  /** Problems of the pipeline itself (a view's projection failed, with the kernel's message). */
  problems: { viewId: Id; message: string }[];
  /** Evaluates an expression as the drawing's configuration sees it. */
  evalLength(expr: Expr): number | undefined;
  /** Table rows as the sheet shows them (import keeps lanes clear of tables). */
  tableData(table: DrawingTable): TableData | undefined;
  /** Annotation expressions: lengths in mm, angles in rad. */
  evaluateAnnotation(expr: Expr, kind: 'length' | 'angle'): number | undefined;
}

export type PipelineResult =
  | { kind: 'ok'; built: Built }
  | { kind: 'pending' }
  | { kind: 'missing'; message: string }
  | { kind: 'error'; message: string };

const evalWith = (doc: WrenDoc) => {
  return (expr: Expr, expected: 'scalar' | 'length' | 'angle'): number | undefined => {
    const r: EvalResult = host.evaluate(expr, expected, doc);
    return r.ok && Number.isFinite(r.value) ? r.value : undefined;
  };
};

/**
 * A chamfer feature's callout numbers (mm, radians): one distance is a 45° chamfer, a distance and
 * an angle are as stated. Absent when the feature is not a chamfer or a value does not evaluate.
 */
export function chamferCalloutData(
  doc: WrenDoc,
  a: Extract<Annotation, { kind: 'chamfer' }>,
): { distance?: number; angle?: number } | undefined {
  if (a.source?.kind !== 'feature') return undefined;
  const featureId = a.source.featureId;
  const f = featureIn(doc, featureId);
  if (f?.type !== 'chamfer') return undefined;
  const ev = evalWith(doc);
  const distance = ev(f.mode.distance, 'length');
  if (distance === undefined) return undefined;
  if (f.mode.kind === 'distance') return { distance, angle: Math.PI / 4 };
  const angle = ev(f.mode.angle, 'angle');
  return angle === undefined ? { distance } : { distance, angle };
}

/**
 * A hole or thread feature's callout numbers (mm, radians), sized as the hole itself is: the table,
 * with the feature's own values over it. Undefined when any of them does not evaluate: a callout
 * never falls back to the table's number for a value the feature states. A depth that is not known
 * (a hole up to a face) is `unknown`, which prints `?`.
 */
export function holeCalloutData(
  doc: WrenDoc,
  a: HoleCalloutAnnotation,
  count: number,
): HoleCalloutData | undefined {
  const f = featureIn(doc, a.source.featureId);
  const ev = evalWith(doc);
  const depthOf = (e: Expr): HoleDepth => ev(e, 'length') ?? 'unknown';
  // Without a length the thread runs along its whole face: nothing to state.
  if (f?.type === 'thread')
    return {
      count,
      kind: 'thread',
      thread: { designation: f.size, ...(f.length ? { depth: depthOf(f.length) } : {}) },
    };
  if (f?.type !== 'hole') return undefined;
  const hole = f as HoleFeature;
  let failed = false;
  const stated = <K extends string>(key: K, e: Expr | undefined, kind: 'length' | 'angle') => {
    if (e === undefined) return {};
    const v = ev(e, kind);
    if (v === undefined) failed = true;
    return { [key]: v } as { [k in K]?: number };
  };
  const r = drawingDocument().resolveHoleSize({
    standard: hole.standard,
    kind: hole.kind,
    size: hole.size,
    fit: hole.fit,
    ...stated('diameter', hole.diameter, 'length'),
    counterbore: {
      ...stated('diameter', hole.counterbore?.diameter, 'length'),
      ...stated('depth', hole.counterbore?.depth, 'length'),
    },
    countersink: {
      ...stated('diameter', hole.countersink?.diameter, 'length'),
      ...stated('angle', hole.countersink?.angle, 'angle'),
    },
  });
  if (failed || !r.ok) return undefined;
  const depth: HoleDepth =
    hole.end.kind === 'blind'
      ? depthOf(hole.end.depth)
      : hole.end.kind === 'throughAll'
        ? 'thru'
        : 'unknown';
  const { diameter, thread, counterbore, countersink } = r.value;
  return {
    count,
    kind: hole.kind,
    diameter,
    depth,
    // A thread without its own depth runs the whole hole.
    ...(thread
      ? {
          thread: {
            designation: hole.size,
            depth: hole.thread?.depth ? depthOf(hole.thread.depth) : depth,
          },
        }
      : {}),
    ...(counterbore ? { counterbore } : {}),
    ...(countersink ? { countersink } : {}),
  };
}

/** The model data a view is drawn from: its own configuration's (audit 2.8). */
export function viewData(b: Built, viewId: Id): ConfigData | undefined {
  const v = b.drawing.views.find((x) => x.id === viewId);
  const id = v ? viewConfiguration(b.drawing, v) : null;
  return !v || id === (b.drawing.configurationId ?? null) ? b.main : b.data.get(host.keyOf(id));
}

export async function runPipeline(
  wbDoc: WrenDoc,
  drawingId: Id,
  source: ConfigDataSource,
  kernel: DrawingKernel,
  quality: 'draft' | 'exact' = 'draft',
): Promise<PipelineResult> {
  const drawing = wbDoc.drawings.find((d) => d.id === drawingId);
  if (!drawing) return { kind: 'missing', message: 'This drawing no longer exists' };
  const { subject } = drawing;
  if (subject.kind === 'assembly')
    return { kind: 'missing', message: 'Drawings of assemblies cannot be shown yet' };
  const part = wbDoc.parts.find((p) => p.id === subject.partId);
  if (!part) return { kind: 'missing', message: 'The part this drawing shows no longer exists' };

  const mainId = drawing.configurationId ?? null;
  const wanted = new Map<string, Id | null>([[host.keyOf(mainId), mainId]]);
  for (const v of drawing.views) {
    const c = viewConfiguration(drawing, v);
    wanted.set(host.keyOf(c), c);
  }
  const lookups = new Map<string, ConfigLookup>();
  await Promise.all(
    [...wanted].map(async ([k, id]) => {
      lookups.set(k, await source.get(id));
    }),
  );
  const mainLookup = lookups.get(host.keyOf(mainId));
  if (!mainLookup?.ok) {
    if (mainLookup?.reason === 'pending') return { kind: 'pending' };
    return {
      kind: mainLookup?.reason === 'missing' ? 'missing' : 'error',
      message: mainLookup?.message ?? 'The drawing could not be built',
    };
  }
  const main = mainLookup.data;
  const data = new Map<string, ConfigData>();
  for (const [k, l] of lookups) {
    if (l.ok) data.set(k, l.data);
    // A view's configuration is still regenerating: nothing is drawn from another one meanwhile.
    else if (l.reason === 'pending') return { kind: 'pending' };
  }

  const ev = evalWith(main.doc);
  const evaluate = (expr: Expr, kind: 'ratio' | 'angle') =>
    ev(expr, kind === 'ratio' ? 'scalar' : 'angle');
  const evaluateAnnotation = (expr: Expr, kind: 'length' | 'angle') => ev(expr, kind);
  const bounds = main.shape.bounds;

  // Frames first (they decide what to project), then one projection per view.
  const dataFor = (v: DrawingView) => data.get(host.keyOf(viewConfiguration(drawing, v)));
  const boundsOf = (v: DrawingView) => dataFor(v)?.shape.bounds;
  const solved = solveViews({ drawing, bounds, boundsOf, evaluate });
  const projections = new Map<Id, ViewProjection>();
  const problems: Built['problems'] = [];
  let degraded = false;
  await Promise.all(
    [...solved.values()].map(async (s) => {
      if (!s.ok) return;
      const cfg = dataFor(s.view);
      if (!cfg) {
        // Never another configuration's geometry in its place; the build is not exact without it.
        const l = lookups.get(host.keyOf(viewConfiguration(drawing, s.view)));
        const message = l && !l.ok ? l.message : undefined;
        problems.push({
          viewId: s.view.id,
          message: message ?? 'The configuration this view shows could not be built',
        });
        degraded = true;
        return;
      }
      const r = await kernel.project(cfg.shape, projectionRequest(s, cfg.shape.key, quality));
      if (r.ok) {
        projections.set(s.view.id, r.value);
        return;
      }
      problems.push({ viewId: s.view.id, message: r.error.message });
      if (quality === 'exact') {
        // Show the draft rather than nothing; the build is then not exact (export refuses it).
        const d = await kernel.project(cfg.shape, projectionRequest(s, cfg.shape.key, 'draft'));
        if (d.ok) {
          projections.set(s.view.id, d.value);
          degraded = true;
        }
      }
    }),
  );

  /** What the views of one configuration are drawn from: values, callouts, checks and box. */
  const modelOf = (d: ConfigData): ConfigurationModel => {
    const own = d.doc.parts.find((p) => p.id === part.id);
    const evalOwn = evalWith(d.doc);
    // Construction refs a placement uses are drawn (ADR-095): the origin, sketch origins and axes,
    // reference features and pitch circles by name, and the sketch points the views offer.
    const standalone = own ? constructionNames(own) : new Set<string>();
    return {
      annotations: own?.annotations ?? [],
      bounds: d.shape.bounds,
      evaluateAnnotation: (expr, kind) => evalOwn(expr, kind),
      annotationIssues: (a, standard) =>
        drawingDocument().annotationIssues(d.doc, part.id, a, standard),
      features: {
        hole: (a) => holeCalloutData(d.doc, a, d.resolutions.get(a.id)?.instances?.length ?? 1),
        chamfer: (a) => chamferCalloutData(d.doc, a),
      },
      isConstruction: (n) => defaultIsConstruction(n) || standalone.has(n),
    };
  };
  const models = new Map([...data].map(([k, d]) => [k, modelOf(d)] as const));
  const resolutionsFor = (c: Id | null) => data.get(host.keyOf(c))?.resolutions;
  const titleBlock = (sheet: Sheet, index: number, count: number): TitleBlockData => {
    const cfgName =
      mainId === null ? undefined : part.configurations?.find((c) => c.id === mainId)?.name;
    const mass = main.mass;
    return {
      title: wbDoc.meta.name,
      partNumber: host.partNumberFor(wbDoc, part.id, mainId),
      ...(part.properties?.description ? { description: part.properties.description } : {}),
      ...(part.material?.name ? { material: part.material.name } : {}),
      ...(mass === 'building' ? { mass } : mass !== undefined ? { mass: mass * 1000 } : {}),
      massUnit: 'g',
      ...(cfgName ? { configuration: cfgName } : {}),
      ...(ev(sheet.scale, 'scalar') !== undefined
        ? { scale: ev(sheet.scale, 'scalar') as number }
        : {}),
      projection: drawing.projection,
      units: 'mm',
      standard: drawing.standard,
      sheet: { index, count },
    };
  };
  const tableData = (t: DrawingTable): TableData | undefined => {
    if (t.kind !== 'partProperties') return undefined;
    const tb = titleBlock(drawing.sheets[0] as Sheet, 1, drawing.sheets.length);
    const kg = t.massUnit === 'kg';
    const cells: Record<string, string> = {
      partNumber: tb.partNumber,
      description: tb.description ?? '',
      material: tb.material ?? '',
      mass:
        typeof tb.mass === 'number'
          ? kg
            ? `${Number((tb.mass / 1000).toPrecision(4))} kg`
            : `${Number(tb.mass.toPrecision(4))} g`
          : '',
      configuration: tb.configuration ?? 'Default',
    };
    return {
      header: t.columns.map((c) => COLUMN_TITLES[c] ?? c),
      rows: [t.columns.map((c) => cells[c] ?? '')],
    };
  };
  const build = buildDrawing({
    drawing,
    ...modelOf(main),
    configuration: (c) => models.get(host.keyOf(c)),
    configurationIds: new Set((part.configurations ?? []).map((c) => c.id)),
    evaluate,
    projections,
    resolutions: resolutionsFor,
    titleBlock,
    ...(wbDoc.drawingDefaults?.fields ? { projectFields: wbDoc.drawingDefaults.fields } : {}),
    fitDeviations: drawingDocument().fitToleranceDeviations,
    tables: tableData,
  });
  return {
    kind: 'ok',
    built: {
      drawing,
      part,
      main,
      data,
      build,
      projections,
      quality: degraded ? 'draft' : quality,
      problems,
      evalLength: (e) => ev(e, 'length'),
      tableData,
      evaluateAnnotation,
    },
  };
}
