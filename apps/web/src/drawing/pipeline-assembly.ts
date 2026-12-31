/**
 * One build of a drawing of an assembly (M6 6.6, ADR-118): as `pipeline.ts` for a part, with the
 * parts where the assembly or its exploded view has them. Lazy, with `assembly-source.ts`.
 */

import type {
  Annotation,
  Drawing,
  DrawingPartsList,
  DrawingTable,
  DrawingView,
  Expr,
  GpsStandard,
  HoleCalloutAnnotation,
  Id,
  PartsListColumn,
  Sheet,
  ViewProjection,
  WrenDoc,
} from '@wren-cad/contracts';
import {
  assemblyDetails,
  type PartsListRow,
  partsList,
  partsListRowOf,
  resolveConfiguration,
  resolveInstancePath,
} from '@wren-cad/document';
import {
  type AttentionEntry,
  buildDrawing,
  solveViews,
  type TableData,
  type TitleBlockData,
  viewConfiguration,
} from '@wren-cad/drawing';
import { drawingDocument } from '../doc/drawing-support';
import { AnnotationResolver, askOf, type Resolved } from './assembly-annotations';
import type { AssemblyData, AssemblySource } from './assembly-source';
import type { DrawingKernel } from './kernel';
import {
  evalWith,
  holeCalloutData,
  type PipelineResult,
  projectViews,
  propertiesTable,
} from './pipeline';

export { AssemblySource } from './assembly-source';

const NO_LINES: ViewProjection = {
  key: '',
  curves: [],
  bounds: { min: [0, 0], max: [0, 0] },
  ms: 0,
};

const HEADINGS: Record<PartsListColumn, string> = {
  item: 'ITEM',
  quantity: 'QTY',
  partNumber: 'PART NO.',
  name: 'NAME',
  configuration: 'CONFIGURATION',
  description: 'DESCRIPTION',
  material: 'MATERIAL',
  massEach: 'MASS EACH',
  mass: 'TOTAL MASS',
};
const CENTRED: ReadonlySet<PartsListColumn> = new Set(['item', 'quantity']);
const NUMBERS: ReadonlySet<PartsListColumn> = new Set(['massEach', 'mass']);
/** A longer name or description goes on in a second line, sheet mm. */
const WRAP = 60;

/** The parts list as the sheet shows it. `kgOf`: of one of a row; undefined when it is not known. */
export function partsListTable(
  t: DrawingPartsList,
  rows: readonly PartsListRow[],
  kgOf: (row: PartsListRow) => number | undefined,
): TableData {
  const unit = t.massUnit ?? 'g';
  const mass = (kg: number | undefined) =>
    kg === undefined ? '' : String(Number((unit === 'kg' ? kg : kg * 1000).toPrecision(4)));
  const cell = (r: PartsListRow, c: PartsListColumn): string => {
    switch (c) {
      case 'item':
      case 'quantity':
        return String(r[c]);
      case 'massEach':
        return mass(kgOf(r));
      case 'mass': {
        const each = kgOf(r);
        return mass(each === undefined ? undefined : each * r.quantity);
      }
      default:
        return r[c] ?? '';
    }
  };
  return {
    header: t.columns.map((c) => (NUMBERS.has(c) ? `${HEADINGS[c]} (${unit})` : HEADINGS[c])),
    rows: rows.map((r) => t.columns.map((c) => cell(r, c))),
    align: t.columns.map((c) => (CENTRED.has(c) ? 'center' : NUMBERS.has(c) ? 'right' : 'left')),
    wrap: WRAP,
  };
}

/** What is wrong with what the drawing shows, before anything is placed on it. */
function attentionOf(drawing: Drawing, data: AssemblyData): AttentionEntry[] {
  const out: AttentionEntry[] = [];
  const subject = { kind: 'drawing' as const };
  for (const { partId, name, problem } of data.missing()) {
    const mesh = problem.kind === 'mesh';
    const why = problem.message.replace(/\.$/, '');
    out.push({
      key: `part:${partId}:${problem.kind}`,
      // A mesh has no edges to draw, and that is nobody's mistake.
      severity: mesh ? 'warning' : 'attention',
      subject,
      message: mesh
        ? `${name} is not drawn: ${why}`
        : `${name} is not drawn, as it was not built: ${why}`,
    });
  }
  for (const [k, message] of data.troubles(drawing.configurationId ?? null).entries())
    out.push({ key: `assembly:${k}`, severity: 'attention', subject, message });
  const { explodedViewOf } = drawingDocument();
  for (const v of drawing.views) {
    const id = explodedViewOf(drawing.views, v.id);
    if (id === undefined || !data.brokenSteps.has(id)) continue;
    out.push({
      key: `view:${v.id}:exploded`,
      severity: 'attention',
      subject: { kind: 'view', viewId: v.id },
      sheetId: v.sheetId,
      message:
        'A step of the exploded view it shows has no distance, so components are not taken apart',
    });
  }
  return out;
}

/** Whether a placed frame or datum needs this one: its datum, or the dimension it applies to. */
const isBound = (a: Annotation, placed: ReadonlySet<Id>, all: readonly Annotation[]): boolean =>
  all.some(
    (x) =>
      placed.has(x.id) &&
      (('appliesTo' in x && x.appliesTo === a.id) ||
        (x.kind === 'geometricTolerance' &&
          (x.datums ?? []).some((c) => c.datums.some((d) => 'datum' in d && d.datum === a.id)))),
  );

export async function runAssemblyPipeline(
  doc: WrenDoc,
  drawing: Drawing,
  assemblyId: Id,
  source: AssemblySource,
  kernel: DrawingKernel,
  quality: 'draft' | 'exact' = 'draft',
): Promise<PipelineResult> {
  const mainId = drawing.configurationId ?? null;
  const known = doc.assemblies.find((a) => a.id === assemblyId)?.configurations ?? [];
  const exists = (c: Id | null) => c === null || known.some((x) => x.id === c);
  if (!exists(mainId))
    return { kind: 'missing', message: 'The configuration this drawing shows no longer exists' };
  const wanted = new Set([mainId, ...drawing.views.map((v) => viewConfiguration(drawing, v))]);
  const placed = new Set(drawing.placements.map((p) => p.annotationId));
  const annotations = doc.assemblies.find((a) => a.id === assemblyId)?.annotations ?? [];
  const configurations = [...wanted].filter(exists);
  const asked = annotations.filter((a) => placed.has(a.id) || isBound(a, placed, annotations));
  const lookup = await source.get(doc, assemblyId, configurations, asked);
  if (!lookup.ok) {
    if (lookup.reason === 'pending') return { kind: 'pending' };
    return { kind: lookup.reason, message: lookup.message ?? 'The drawing could not be built' };
  }
  const { data } = lookup;
  const { assembly } = data;

  const ev = evalWith(doc);
  const evaluate = (expr: Expr, kind: 'ratio' | 'angle') =>
    ev(expr, kind === 'ratio' ? 'scalar' : 'angle');
  const { explodedViewOf } = drawingDocument();
  /** Also of a view that is about to be added. */
  const poseOf = (v: DrawingView) => {
    const views = drawing.views.some((x) => x.id === v.id) ? drawing.views : [...drawing.views, v];
    return data.pose(viewConfiguration(drawing, v), explodedViewOf(views, v.id));
  };
  const whole = data.pose(mainId)?.bounds ?? { min: [0, 0, 0], max: [0, 0, 0] };
  const boundsOf = (v: DrawingView) => poseOf(v)?.bounds ?? whole;
  const explodedViewIds = new Set((assembly.explodedViews ?? []).map((v) => v.id));

  const solved = [
    ...solveViews({ drawing, bounds: whole, boundsOf, evaluate, explodedViewIds }).values(),
  ];
  const isEmpty = (v: DrawingView) => poseOf(v)?.composition === null;
  const { projections, problems, degraded } = await projectViews(
    solved.filter((s) => s.ok && !isEmpty(s.view)),
    (v) => {
      const c = poseOf(v)?.composition;
      return c
        ? { key: c.shape.key, shape: c }
        : 'The configuration this view shows no longer exists';
    },
    kernel,
    quality,
    // One that is gone meanwhile is left out: the next edit of the drawing drops it.
    (drawing.uncut ?? []).filter((p) => resolveInstancePath(doc, assemblyId, p).ok),
  );
  for (const s of solved) if (s.ok && isEmpty(s.view)) projections.set(s.view.id, NO_LINES);

  const rows = partsList(doc, assemblyId, {
    level: drawing.partsList?.level ?? 'top',
    configurationId: mainId,
  });
  const leaves = data.leaves(mainId);
  const kgOf = (row: PartsListRow) => {
    const one = row.paths[0] ?? [];
    return data.massOf(leaves.filter((l) => one.every((id, k) => l.path[k] === id)));
  };
  const mass = data.massOf(leaves);
  const details = assemblyDetails(doc, assemblyId, mainId);
  const configuration = known.find((c) => c.id === mainId)?.name;
  const titleBlock = (sheet: Sheet, index: number, count: number): TitleBlockData => {
    const scale = ev(sheet.scale, 'scalar');
    return {
      title: assembly.name,
      partNumber: details.partNumber,
      ...(details.description ? { description: details.description } : {}),
      ...(mass === undefined ? {} : { mass: mass * 1000, massUnit: mass < 1 ? 'g' : 'kg' }),
      ...(configuration ? { configuration } : {}),
      ...(scale === undefined ? {} : { scale }),
      projection: drawing.projection,
      units: 'mm',
      standard: drawing.standard,
      sheet: { index, count },
    };
  };
  const tableData = (t: DrawingTable): TableData | undefined => {
    if (t.kind === 'partsList') return partsListTable(t, rows, kgOf);
    if (t.kind === 'holeTable') return undefined;
    return propertiesTable(t, titleBlock(drawing.sheets[0] as Sheet, 1, 1), mass);
  };
  const evaluateAnnotation = (e: Expr, kind: 'length' | 'angle') => ev(e, kind);
  const resolvers = new Map<string, Resolved>();
  /** Per configuration and exploded view: those have the components in other places. */
  const resolvedFor = (c: Id | null, exploded?: Id): Resolved => {
    const key = `${c ?? ''}|${exploded ?? ''}`;
    let r = resolvers.get(key);
    if (!r) {
      const offsets = data.pose(c, exploded)?.offsets ?? new Map();
      r = new AnnotationResolver(data, c, offsets, evaluateAnnotation).all(asked);
      resolvers.set(key, r);
    }
    return r;
  };
  const resolvedIn = (v: DrawingView | undefined): Resolved =>
    v
      ? resolvedFor(viewConfiguration(drawing, v), explodedViewOf(drawing.views, v.id))
      : resolvedFor(mainId);
  const causes = new Map(drawing.views.flatMap((v) => [...resolvedIn(v).causes]));
  const modelIn = (c: Id | null, path?: readonly Id[]) => {
    const leaf = (c === mainId ? leaves : data.leaves(c)).find(
      (l) => l.path.join('/') === path?.join('/'),
    );
    if (!leaf) return undefined;
    const own = resolveConfiguration(doc, leaf.partId, leaf.configurationId).doc;
    const part = own.parts.find((p) => p.id === leaf.partId);
    return part && { doc: own, part, faceNames: () => data.partOf(leaf)?.shape?.faceNames ?? [] };
  };
  const hole = (c: Id | null, a: HoleCalloutAnnotation) => {
    const model = modelIn(c, a.refs[0]?.path);
    const n = resolvedFor(c).resolutions.get(a.id)?.instances?.length ?? 1;
    return model && holeCalloutData(model.doc, a, n);
  };
  /** The numbers of a callout are of the part as the view's configuration has it. */
  const modelOf = (c: Id | null) => ({
    annotations,
    bounds: whole,
    evaluateAnnotation,
    annotationIssues: (a: Annotation, standard: GpsStandard) =>
      drawingDocument().annotationIssues(doc, assemblyId, a, standard),
    features: { hole: (a: HoleCalloutAnnotation) => hole(c, a) },
  });
  const build = buildDrawing({
    drawing,
    ...modelOf(mainId),
    configuration: modelOf,
    boundsOf,
    configurationIds: new Set(known.map((c) => c.id)),
    evaluate,
    fitDeviations: drawingDocument().fitToleranceDeviations,
    projections,
    rounds: (v) => poseOf(v)?.rounds,
    resolutions: (_c, v) => resolvedIn(v).resolutions,
    titleBlock,
    ...(doc.drawingDefaults?.fields ? { projectFields: doc.drawingDefaults.fields } : {}),
    tables: tableData,
    assembly: {
      components: (v) => poseOf(v)?.components,
      itemOf: (path) => partsListRowOf(rows, path)?.row.item.toString(),
      items: rows.map((r) => String(r.item)),
      exists: (path) => resolveInstancePath(doc, assemblyId, path).ok,
      explodedViewIds,
    },
  });
  const [lost] = data.missing().filter((m) => m.problem.kind !== 'mesh');
  return {
    kind: 'ok',
    built: {
      kind: 'assembly',
      drawing,
      doc,
      assembly,
      rows,
      build: { ...build, attention: [...attentionOf(drawing, data), ...build.attention] },
      projections,
      quality: degraded ? 'draft' : quality,
      problems,
      ...(lost ? { incomplete: `${lost.name} could not be built` } : {}),
      boundsOf,
      evalLength: (e) => ev(e, 'length'),
      tableData,
      evaluateAnnotation,
      owner: { assemblyId },
      causes,
      resolutionsIn: (viewId) => resolvedIn(drawing.views.find((v) => v.id === viewId)).resolutions,
      modelAt: (path) => modelIn(mainId, path),
      anchorsIn: async (viewId, asks) => {
        const known = await source.get(doc, assemblyId, configurations, [
          ...asked,
          ...asks.map(askOf),
        ]);
        if (!known.ok) return null;
        const v = drawing.views.find((x) => x.id === viewId);
        const c = v ? viewConfiguration(drawing, v) : mainId;
        const offsets = (v && poseOf(v)?.offsets) ?? new Map();
        const of = new AnnotationResolver(known.data, c, offsets, evaluateAnnotation);
        return asks.map((ask) => of.anchor(ask));
      },
      apart: (viewId, paths) => {
        const v = drawing.views.find((x) => x.id === viewId);
        const offsets = v && poseOf(v)?.offsets;
        const moves = paths.map((p) => (offsets?.get(p[0] ?? '') ?? [0, 0, 0]).join());
        return new Set(moves).size > 1;
      },
    },
  };
}
