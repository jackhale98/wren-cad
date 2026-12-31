/**
 * One build of a drawing: model data per configuration → solved views → projections → the
 * drawing package's `buildDrawing` (layout, display lists, needs attention). Async because the
 * projections come from the drawing kernel (a worker); everything else is synchronous data. Here
 * for a drawing of a part; `pipeline-assembly.ts` has what differs for one of an assembly.
 */

import type {
  Annotation,
  AnnotationAnchor,
  AnnotationOwner,
  AnnotationResolution,
  Assembly,
  Drawing,
  DrawingTable,
  DrawingView,
  EntityRef,
  EvalResult,
  Expr,
  HoleCalloutAnnotation,
  HoleFeature,
  Id,
  Part,
  PartPropertiesTable,
  ShapeForDrawing,
  Sheet,
  Vec3,
  ViewProjection,
  WrenDoc,
} from '@wren-cad/contracts';
import type { PartsListRow } from '@wren-cad/document';
import {
  anchoredRefs,
  anchorPoints,
  buildDrawing,
  type ConfigurationModel,
  constructionNames,
  type DrawingBuild,
  defaultIsConstruction,
  projectionRequest,
  type RefResolver,
  solveViews,
  type TableData,
  type TitleBlockData,
  type ViewSolution,
  viewConfiguration,
} from '@wren-cad/drawing';
import type { HoleCalloutData, HoleDepth } from '@wren-cad/drawing/annotation';
import { drawingDocument } from '../doc/drawing-support';
import { featureIn } from '../model/parts';
import type { AnchorAsk } from './assembly-annotations';
import type { ConfigData, ConfigDataSource, ConfigLookup } from './config-data';
import { host } from './host';
import type { Composition, DrawingKernel } from './kernel';
import { pitchNameOf } from './ops-marks';
import { holeSizeOf } from './rounds';

const COLUMN_TITLES: Record<PartPropertiesTable['columns'][number], string> = {
  partNumber: 'PART NO.',
  description: 'DESCRIPTION',
  material: 'MATERIAL',
  mass: 'MASS',
  configuration: 'CONFIGURATION',
};

export interface PartModel {
  doc: WrenDoc;
  part: Part;
  faceNames(): readonly string[];
}

interface BuiltBase {
  drawing: Drawing;
  /** What its expressions are evaluated in, and what it was made from. */
  doc: WrenDoc;
  build: DrawingBuild;
  projections: ReadonlyMap<Id, ViewProjection>;
  /** `draft` (PolyAlgo, shown first) or `exact` (HLRBRep_Algo: idle, and always for export). */
  quality: 'draft' | 'exact';
  /** Problems of the pipeline itself (a view's projection failed, with the kernel's message). */
  problems: { viewId: Id; message: string }[];
  /** 3D box of what a view shows, or would show were it added. */
  boundsOf(view: DrawingView): { min: Vec3; max: Vec3 };
  /** Whose annotations the drawing places: the part or the assembly it shows. */
  owner: AnnotationOwner;
  /** Annotation expressions: lengths in mm, angles in rad. */
  evaluateAnnotation(expr: Expr, kind: 'length' | 'angle'): number | undefined;
  /** What the annotations say in a view; without one, in the drawing's configuration. */
  resolutionsIn(viewId?: Id): ReadonlyMap<Id, AnnotationResolution> | undefined;
  /** The part a pick is on (`path`: which component), as the drawing's configuration has it. */
  modelAt(path?: readonly Id[]): PartModel | undefined;
  /** What each annotation said when it last had a value (this session). */
  lastValues?: ReadonlyMap<Id, string>;
  /** Evaluates an expression as the drawing's configuration sees it. */
  evalLength(expr: Expr): number | undefined;
  /** Table rows as the sheet shows them (import keeps lanes clear of tables). */
  tableData(table: DrawingTable): TableData | undefined;
}

export interface PartBuilt extends BuiltBase {
  kind: 'part';
  part: Part;
  /** The drawing's own configuration. */
  main: ConfigData;
  data: ReadonlyMap<string, ConfigData>;
}

export interface AssemblyBuilt extends BuiltBase {
  kind: 'assembly';
  assembly: Assembly;
  /** The parts list in the drawing's configuration, at its level. */
  rows: readonly PartsListRow[];
  /** Why what an annotation refers to is not there. */
  causes: ReadonlyMap<Id, string>;
  /** Where refs are in a view: asks their parts when it is not known yet. */
  anchorsIn(viewId: Id, asks: readonly AnchorAsk[]): Promise<(AnnotationAnchor | null)[] | null>;
  /** Whether the view takes the components of these paths apart. */
  apart(viewId: Id, paths: readonly (readonly Id[])[]): boolean;
  /** Why the drawing does not show all of the assembly: it is not exported then. */
  incomplete?: string;
}

export type Built = PartBuilt | AssemblyBuilt;

/** The annotations of the part or the assembly. */
export const annotationsOf = (b: Built): readonly Annotation[] =>
  (b.kind === 'part' ? b.part : b.assembly).annotations ?? [];

function dataOfView(
  b: Pick<PartBuilt, 'drawing' | 'main' | 'data'>,
  viewId: Id,
): ConfigData | undefined {
  const v = b.drawing.views.find((x) => x.id === viewId);
  const id = v ? viewConfiguration(b.drawing, v) : null;
  return !v || id === (b.drawing.configurationId ?? null) ? b.main : b.data.get(host.keyOf(id));
}

/** The model data a view of a part is drawn from: its own configuration's (audit 2.8). */
export const viewData = (b: Built, viewId: Id): ConfigData | undefined =>
  b.kind === 'part' ? dataOfView(b, viewId) : undefined;

/** What a drawing of a part says of whose it is, what its annotations are, and its model. */
export function partAccess(
  drawing: Drawing,
  part: Part,
  main: ConfigData,
  data: ReadonlyMap<string, ConfigData>,
): Pick<PartBuilt, 'owner' | 'resolutionsIn' | 'modelAt'> {
  return {
    owner: { partId: part.id },
    resolutionsIn: (viewId) => {
      const of = viewId === undefined ? main : dataOfView({ drawing, main, data }, viewId);
      return of?.resolutions;
    },
    modelAt: () => ({
      doc: main.doc,
      part: main.doc.parts.find((p) => p.id === part.id) ?? part,
      faceNames: () => main.result.bodies.flatMap((x) => x.mesh.faceNames),
    }),
  };
}

/** The configurations of the part or the assembly. */
export const configurationsOf = (b: Built): readonly { id: Id; name: string }[] =>
  (b.kind === 'part' ? b.part : b.assembly).configurations ?? [];

export type PipelineResult =
  | { kind: 'ok'; built: Built }
  | { kind: 'pending' }
  | { kind: 'missing'; message: string }
  | { kind: 'error'; message: string };

export const evalWith = (doc: WrenDoc) => {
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
  const size = holeSizeOf(doc, hole);
  if (!size) return undefined;
  const depth: HoleDepth =
    hole.end.kind === 'blind'
      ? depthOf(hole.end.depth)
      : hole.end.kind === 'throughAll'
        ? 'thru'
        : 'unknown';
  const { diameter, thread, counterbore, countersink } = size;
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

/**
 * One projection per view that has a frame. `shapeOf`: what to project, or why that is not there:
 * never another configuration's geometry in its place. `degraded`: the build is not exact.
 */
export async function projectViews(
  solved: Iterable<ViewSolution>,
  shapeOf: (view: DrawingView) => { key: string; shape: ShapeForDrawing | Composition } | string,
  kernel: DrawingKernel,
  quality: 'draft' | 'exact',
  /** Components that sections leave whole. */
  uncut: readonly Id[][] = [],
): Promise<{
  projections: Map<Id, ViewProjection>;
  problems: BuiltBase['problems'];
  degraded: boolean;
}> {
  const projections = new Map<Id, ViewProjection>();
  const problems: BuiltBase['problems'] = [];
  let degraded = false;
  await Promise.all(
    [...solved].map(async (s) => {
      if (!s.ok) return;
      const viewId = s.view.id;
      const from = shapeOf(s.view);
      if (typeof from === 'string') {
        problems.push({ viewId, message: from });
        degraded = true;
        return;
      }
      const { key, shape } = from;
      const r = await kernel.project(shape, projectionRequest(s, key, quality, uncut));
      if (r.ok) {
        projections.set(viewId, r.value);
        return;
      }
      problems.push({ viewId, message: r.error.message });
      if (quality === 'exact') {
        // Show the draft rather than nothing; the build is then not exact (export refuses it).
        const d = await kernel.project(shape, projectionRequest(s, key, 'draft', uncut));
        if (d.ok) {
          projections.set(viewId, d.value);
          degraded = true;
        }
      }
    }),
  );
  return { projections, problems, degraded };
}

/** kg as a title block or a table has it. */
export const massText = (kg: number, unit: 'g' | 'kg'): string =>
  `${Number((unit === 'kg' ? kg : kg * 1000).toPrecision(4))} ${unit}`;

/** The one row of a part properties table; it says what the title block says. */
export function propertiesTable(
  t: PartPropertiesTable,
  tb: TitleBlockData,
  kg?: number,
): TableData {
  const cells: Record<PartPropertiesTable['columns'][number], string> = {
    partNumber: tb.partNumber,
    description: tb.description ?? '',
    material: tb.material ?? '',
    mass: kg === undefined ? '' : massText(kg, t.massUnit ?? 'g'),
    configuration: tb.configuration ?? 'Default',
  };
  return { header: t.columns.map((c) => COLUMN_TITLES[c]), rows: [t.columns.map((c) => cells[c])] };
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
  const part = subject.kind === 'part' && wbDoc.parts.find((p) => p.id === subject.partId);
  if (!part) return { kind: 'missing', message: 'The part this drawing shows no longer exists' };

  const mainId = drawing.configurationId ?? null;
  const wanted = new Map<string, Id | null>([[host.keyOf(mainId), mainId]]);
  for (const v of drawing.views) {
    const c = viewConfiguration(drawing, v);
    wanted.set(host.keyOf(c), c);
  }
  const followed = new Map<string, EntityRef[]>();
  const follow = (view: DrawingView, refs: readonly EntityRef[]) => {
    const k = host.keyOf(viewConfiguration(drawing, view));
    followed.set(k, [...(followed.get(k) ?? []), ...refs]);
  };
  for (const { view, ref } of anchoredRefs(drawing.views)) follow(view, [ref]);
  for (const m of drawing.centerMarks) {
    const view = drawing.views.find((v) => v.id === m.viewId);
    if (view) follow(view, m.refs);
  }
  const lookups = new Map<string, ConfigLookup>();
  await Promise.all(
    [...wanted].map(async ([k, id]) => {
      lookups.set(k, await source.get(id, followed.get(k)));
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
  const resolveRef: RefResolver = (ref, point, view) => {
    const anchor = dataFor(view)?.anchors.get(ref.name);
    return anchor && anchorPoints(anchor, point)[0];
  };
  const solved = solveViews({ drawing, bounds, boundsOf, evaluate, resolveRef });
  const { projections, problems, degraded } = await projectViews(
    solved.values(),
    (v) => {
      const cfg = dataFor(v);
      if (cfg) return { key: cfg.shape.key, shape: cfg.shape };
      const l = lookups.get(host.keyOf(viewConfiguration(drawing, v)));
      const message = l && !l.ok ? l.message : undefined;
      return message ?? 'The configuration this view shows could not be built';
    },
    kernel,
    quality,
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
      alsoDrawn: (a, r) => {
        const sized = a.kind === 'holeCallout' || a.kind === 'diameter' || a.kind === 'radius';
        if (!sized) return [];
        const names = [...a.refs, ...(r.instances ?? [])].map((x) => x.name);
        const own = new Set(pitchNameOf({ main: d, part }, names));
        return d.construction.filter((x) => own.has(x.name));
      },
    };
  };
  const models = new Map([...data].map(([k, d]) => [k, modelOf(d)] as const));
  const resolutionsFor = (c: Id | null) => data.get(host.keyOf(c))?.resolutions;
  const titleBlock = (sheet: Sheet, index: number, count: number): TitleBlockData => {
    const cfgName =
      mainId === null ? undefined : part.configurations?.find((c) => c.id === mainId)?.name;
    const mass = main.mass;
    return {
      title: part.name,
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
    return propertiesTable(t, tb, typeof main.mass === 'number' ? main.mass : undefined);
  };
  const build = buildDrawing({
    drawing,
    ...modelOf(main),
    configuration: (c) => models.get(host.keyOf(c)),
    configurationIds: new Set((part.configurations ?? []).map((c) => c.id)),
    evaluate,
    resolveRef,
    projections,
    rounds: (v) => dataFor(v)?.rounds,
    centerMarkAnchors: (m) => {
      const view = drawing.views.find((v) => v.id === m.viewId);
      const anchors = view && dataFor(view)?.anchors;
      return m.refs.map((r) => anchors?.get(r.name) ?? null);
    },
    resolutions: resolutionsFor,
    titleBlock,
    ...(wbDoc.drawingDefaults?.fields ? { projectFields: wbDoc.drawingDefaults.fields } : {}),
    fitDeviations: drawingDocument().fitToleranceDeviations,
    tables: tableData,
  });
  return {
    kind: 'ok',
    built: {
      kind: 'part',
      drawing,
      doc: main.doc,
      part,
      main,
      data,
      boundsOf: (v) => boundsOf(v) ?? bounds,
      build,
      projections,
      quality: degraded ? 'draft' : quality,
      problems,
      evalLength: (e) => ev(e, 'length'),
      tableData,
      evaluateAnnotation,
      ...partAccess(drawing, part, main, data),
    },
  };
}
