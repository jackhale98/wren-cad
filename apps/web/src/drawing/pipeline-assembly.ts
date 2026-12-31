/**
 * One build of a drawing of an assembly (M6 6.6, ADR-118): as `pipeline.ts` for a part, with the
 * parts where the assembly or its exploded view has them. Lazy, with `assembly-source.ts`.
 */

import type {
  Drawing,
  DrawingPartsList,
  DrawingTable,
  DrawingView,
  Expr,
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
import type { AssemblyData, AssemblySource } from './assembly-source';
import type { DrawingKernel } from './kernel';
import { evalWith, type PipelineResult, projectViews, propertiesTable } from './pipeline';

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
  const lookup = await source.get(doc, assemblyId, [...wanted].filter(exists));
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
  const build = buildDrawing({
    drawing,
    annotations: [],
    bounds: whole,
    boundsOf,
    configurationIds: new Set(known.map((c) => c.id)),
    evaluate,
    evaluateAnnotation: () => undefined,
    annotationIssues: () => [],
    projections,
    rounds: (v) => poseOf(v)?.rounds,
    resolutions: () => undefined,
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
    },
  };
}
