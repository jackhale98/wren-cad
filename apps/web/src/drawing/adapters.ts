/**
 * From the build to what the panels show: rows, texts and inspector inputs. Pure functions over
 * `Built`, so the wording is tested without a browser.
 */

import type {
  Annotation,
  AnnotationResolution,
  DrawingView,
  GeometricCharacteristic,
  Id,
  Part,
} from '@wren-cad/contracts';
import type { AttentionEntry, ImportPlan, TitleBlockCell } from '@wren-cad/drawing';
import { annotationName, sourceExpr } from '@wren-cad/drawing';
import {
  chamferText,
  dimensionLabel,
  evaluateTolerance,
  labelText,
} from '@wren-cad/drawing/annotation';
import type {
  AttentionRow,
  CharacteristicChoice,
  FitSupport,
  ImportRow,
  TitleBlockRow,
  ViewRow,
} from '@wren-cad/ui/drawing';
import { drawingDocument } from '../doc/drawing-support';
import { host } from './host';
import { scaleLabel, viewName } from './model';
import { directionChoice } from './ops-forms';
import { calloutText } from './ops-holes';
import {
  annotationsOf,
  type Built,
  chamferCalloutData,
  configurationsOf,
  type PartBuilt,
} from './pipeline';

const nameOfConfig = (b: Built, id: Id | null): string =>
  id === null
    ? 'Default'
    : (configurationsOf(b).find((c) => c.id === id)?.name ?? 'Missing configuration');

const configMissing = (b: Built, id: Id | null): boolean =>
  id !== null && !configurationsOf(b).some((c) => c.id === id);

/** The sheet's views, parents first, each followed by the views derived from it. */
export function viewRows(b: Built, sheetId: Id): ViewRow[] {
  const views = b.drawing.views.filter((v) => v.sheetId === sheetId);
  const byParent = new Map<Id | null, DrawingView[]>();
  for (const v of views) {
    const k = 'parentId' in v && views.some((x) => x.id === v.parentId) ? v.parentId : null;
    byParent.set(k, [...(byParent.get(k) ?? []), v]);
  }
  const out: ViewRow[] = [];
  const walk = (parent: Id | null, depth: number) => {
    for (const v of byParent.get(parent) ?? []) {
      const s = b.build.views.get(v.id);
      const problem =
        s && !s.ok
          ? (b.build.attention.find((e) => e.subject.kind === 'view' && e.subject.viewId === v.id)
              ?.message ?? 'This view cannot be drawn')
          : undefined;
      out.push({
        id: v.id,
        name: viewName(v),
        depth,
        kind: v.kind,
        scale: s?.ok ? scaleLabel(s.scale) : '',
        ...(v.configurationId !== undefined
          ? {
              configuration: {
                name: nameOfConfig(b, v.configurationId),
                ...(configMissing(b, v.configurationId) ? { missing: true } : {}),
              },
            }
          : {}),
        ...(problem ? { problem } : {}),
      });
      walk(v.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function annotationTitle(a: Annotation | undefined): string {
  return a ? host.describeAnnotation(a) : 'annotation';
}

/** What a dimension without a direction can measure along. */
function directionsFor(b: Built, e: AttentionEntry): AttentionRow['choices'] {
  if (e.subject.kind !== 'annotation') return undefined;
  const { annotationId, placementId } = e.subject;
  const a = annotationsOf(b).find((x) => x.id === annotationId);
  const pl = b.drawing.placements.find((p) => p.id === placementId);
  return a && pl ? directionChoice(b, a, pl)?.options : undefined;
}

/** The build with what every annotation last said, from the build before it. */
export function withLastValues(b: Built, before: Built | null): Built {
  const same = before?.drawing.id === b.drawing.id;
  const last = new Map(same ? before.lastValues : []);
  for (const a of annotationsOf(b)) {
    const now = valueText(a, b.resolutionsIn()?.get(a.id));
    if (now) last.set(a.id, now);
  }
  return { ...b, lastValues: last };
}

/** `Fillet 1 in Pillow block failed`: why what an annotation refers to is not there. */
function causeText(b: Built, e: AttentionEntry): string | undefined {
  if (!e.unresolved?.length) return undefined;
  if (b.kind === 'assembly')
    return e.subject.kind === 'annotation' ? b.causes.get(e.subject.annotationId) : undefined;
  const part = b.main.doc.parts.find((p) => p.id === b.part.id) ?? b.part;
  const nameOf = (id: Id) => part.features.find((f) => f.id === id)?.name;
  const states = b.main.result.features;
  const failed = states.find((s) => s.state === 'error');
  const id = e.cause?.featureId ?? failed?.featureId;
  const name = id && nameOf(id);
  if (!id || !name)
    return e.cause?.kind === 'deleted' ? `A feature of ${part.name} was deleted` : undefined;
  const what = `${name} in ${part.name}`;
  switch (e.cause?.kind) {
    case 'changed':
      return `${what} changed${e.cause.detail ? ` (${e.cause.detail})` : ''}`;
    case 'suppressed':
      return `${what} is suppressed`;
    case 'reordered':
      return `${what} was moved below what uses it`;
    case 'deleted':
      return `${what} was deleted`;
    default:
      return `${what} failed`;
  }
}

/** What an entry says, without the annotation's name in front: the row's title says that. */
function entryText(e: AttentionEntry, a: Annotation | undefined): string {
  const name = `${annotationName(a)}: `;
  if (!a || !e.message.startsWith(name)) return e.message;
  const rest = e.message.slice(name.length);
  return `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
}

/** The value of an annotation that has none now: what it said last, or what drives it. */
function lastValue(b: Built, a: Annotation): string | undefined {
  if (valueText(a, b.resolutionsIn()?.get(a.id))) return undefined;
  const seen = b.lastValues?.get(a.id);
  if (seen) return seen;
  const part = b.modelAt(a.refs[0]?.path)?.part;
  const expr = part && sourceExpr(part, a);
  const value = expr && b.evaluateAnnotation(expr, a.kind === 'angle' ? 'angle' : 'length');
  return typeof value === 'number'
    ? valueText(a, { annotationId: a.id, state: 'ok', value: Math.abs(value) })
    : undefined;
}

/** One row per annotation or view: its entries (several can describe one problem) merge. */
export function attentionRows(b: Built): AttentionRow[] {
  const annotations = new Map(annotationsOf(b).map((a) => [a.id, a]));
  const sheets = new Map(b.drawing.sheets.map((s) => [s.id, s.name]));
  const order = { attention: 0, warning: 1, info: 2 } as const;
  const rows = new Map<string, AttentionRow & { reattach: boolean; lost: boolean }>();
  for (const e of b.build.attention as AttentionEntry[]) {
    const subject =
      e.subject.kind === 'annotation'
        ? `a:${e.subject.annotationId}:${e.subject.placementId ?? ''}`
        : e.subject.kind === 'view'
          ? `v:${e.subject.viewId}`
          : e.key;
    const have = rows.get(subject);
    const choices = e.issue?.kind === 'directionMissing' ? directionsFor(b, e) : undefined;
    const reattach = e.subject.kind === 'annotation' && (e.unresolved?.length ?? 0) > 0;
    const a = e.subject.kind === 'annotation' ? annotations.get(e.subject.annotationId) : undefined;
    const why = causeText(b, e);
    const text = entryText(e, a) + (why ? `. ${why}` : '');
    if (have) {
      // That its geometry could not be found says already that a reference is gone: only why is new.
      const more = have.lost && e.unresolved?.length ? why : text;
      if (more && !have.message.includes(more)) have.message = `${have.message}. ${more}`;
      if (order[e.severity] < order[have.severity]) have.severity = e.severity;
      have.reattach ||= reattach;
      if (choices) have.choices = choices;
      continue;
    }
    const was = a ? lastValue(b, a) : undefined;
    const v =
      e.subject.kind === 'view'
        ? b.drawing.views.find((x) => x.id === (e.subject as { viewId: Id }).viewId)
        : undefined;
    rows.set(subject, {
      key: e.key,
      severity: e.severity,
      message: text,
      lost: e.issue?.kind === 'anchorsMissing',
      ...(choices ? { choices } : {}),
      ...(e.zone ? { zone: e.zone } : {}),
      ...(e.sheetId && b.drawing.sheets.length > 1 ? { sheet: sheets.get(e.sheetId) ?? '' } : {}),
      title: a
        ? `${host.describeAnnotation(a)}${was ? `, was ${was}` : ''}`
        : v
          ? viewName(v)
          : e.subject.kind === 'balloon'
            ? 'balloon'
            : e.subject.kind === 'table'
              ? 'parts list'
              : b.kind === 'assembly'
                ? b.assembly.name
                : 'drawing',
      reattach,
    });
  }
  return [...rows.values()].map(({ reattach, lost: _, ...r }) =>
    reattach ? { ...r, reattachable: true } : r,
  );
}

/** What the badge, the list's heading and the export's warning say: the list's own rows. */
export const attentionCount = (b: Built): number =>
  attentionRows(b).filter((r) => r.severity === 'attention').length;

const REASON: Record<string, string> = {
  needsAttention: 'Needs attention in the model first',
  suppressed: 'Not in this configuration',
  noSuitableView: 'No view shows it true-length: add a view that does',
  notVisible: 'Hidden or not in profile in every view: add a section or a view that shows it',
  noGeometry: 'No geometry to place it on',
  duplicate: 'Measures the same as another annotation',
  layoutDoesNotFit: 'No room for it on a view, even after moving views apart',
  zeroLength: 'Measures nothing: the two are at the same place along it',
  differsFromModel: 'The model no longer has this value (a later feature changed it)',
};

/** A driving value in words: what kind of dimension it is, of what. */
const WORDS: Record<string, string> = {
  hDistance: 'horizontal distance',
  vDistance: 'vertical distance',
  distance: 'distance',
  length: 'length',
  radius: 'radius',
  diameter: 'diameter',
  angle: 'angle',
  offset: 'offset',
  '/end/depth': 'depth',
  '/radius': 'radius',
  '/angle': 'angle',
};

function sourceName(part: Part, a: Annotation): string {
  const s = 'source' in a ? a.source : undefined;
  if (!s) return 'Annotation of the part';
  const f = part.features.find((x) => x.id === s.featureId);
  if (!f) return 'The model';
  if (s.kind === 'feature') return f.name;
  if (s.kind === 'featureField') return `${f.name}: ${WORDS[s.path] ?? 'size'}`;
  const c = f.type === 'sketch' ? f.constraints.find((k) => k.id === s.constraintId) : undefined;
  const named = c && 'name' in c && c.name;
  return `${f.name}: ${named ? c.name : (WORDS[c?.kind ?? ''] ?? 'dimension')}`;
}

/** What a candidate will say on the sheet, `Ø40 H7`; undefined when that is not known. */
function importText(b: PartBuilt, c: ImportPlan['candidates'][number]): string | undefined {
  const a = c.annotation;
  const { numbers } = b.drawing.style;
  if (a.kind === 'note') return a.text.split('\n')[0];
  if (a.kind === 'holeCallout') {
    const f = b.main.doc.parts
      .find((p) => p.id === b.part.id)
      ?.features.find((x) => x.id === a.source.featureId);
    return f?.type === 'hole' ? calloutText(b, f) : undefined;
  }
  if (a.kind === 'chamfer') {
    const data = chamferCalloutData(b.main.doc, a);
    return data?.distance === undefined ? undefined : chamferText(a.form, data, numbers);
  }
  if (c.value === undefined || !('tolerance' in a || host.ANNOTATION_DEFS[a.kind].valueForm))
    return undefined;
  const quantity = a.kind === 'angle' ? 'angle' : 'length';
  const tolerance =
    'tolerance' in a && a.tolerance
      ? evaluateTolerance(a.tolerance, (e) => b.evaluateAnnotation(e, quantity))
      : null;
  const count = 'text' in a && typeof a.text === 'object' ? a.text : undefined;
  return labelText(
    dimensionLabel({
      value: c.value,
      quantity,
      ...(a.kind === 'diameter' || a.kind === 'radius' ? { size: a.kind } : {}),
      ...(tolerance ? { tolerance } : {}),
      ...(count ? { text: count } : {}),
      numbers,
      fitDeviations: drawingDocument().fitToleranceDeviations,
    }),
  );
}

/** Why a candidate is not placed; a duplicate names what it repeats. */
function reasonText(plan: ImportPlan, b: PartBuilt, c: ImportPlan['candidates'][number]): string {
  if (c.reason !== 'duplicate') return REASON[c.reason ?? ''] ?? c.reason ?? '';
  const of = c.duplicateOf;
  const other = plan.candidates.find((x) => x.key === of);
  const repeated = of?.startsWith('annotation:')
    ? annotationsOf(b).find((a) => a.id === of.slice('annotation:'.length))
    : other?.annotation;
  if (other)
    return `Measures the same as ${importText(b, other) ?? annotationTitle(repeated)}, ${sourceName(b.part, other.annotation)}`;
  const placed = of?.startsWith('annotation:') ? ' (already on the drawing)' : '';
  return repeated
    ? `Measures the same as ${annotationTitle(repeated)}${placed}`
    : 'Measures the same as another annotation';
}

const sentence = (t: string) => `${t.charAt(0).toUpperCase()}${t.slice(1)}`;

export function importRows(plan: ImportPlan, b: PartBuilt): ImportRow[] {
  return plan.candidates.map((c) => {
    const view = c.viewId ? b.drawing.views.find((v) => v.id === c.viewId) : undefined;
    return {
      key: c.key,
      title: importText(b, c) ?? sentence(annotationTitle(c.annotation)),
      detail: sourceName(b.part, c.annotation),
      kind: c.kind,
      ...(c.reason ? { reason: reasonText(plan, b, c) } : {}),
      ...(view ? { viewName: viewName(view) } : {}),
      ...(view && (c.views?.length ?? 0) > 1
        ? {
            viewId: view.id,
            views: b.drawing.views
              .filter((v) => c.views?.includes(v.id))
              .map((v) => ({ id: v.id, name: viewName(v) })),
          }
        : {}),
    };
  });
}

export function notPromotable(plan: ImportPlan): string[] {
  return plan.notPromotable.map((n) => n.message);
}

export function titleRows(
  b: Built,
  sheetId: Id,
): { rows: TitleBlockRow[]; unused: { slot: string; text: string }[] } {
  const composed = b.build.sheets.find((s) => s.sheetId === sheetId);
  if (!composed) return { rows: [], unused: [] };
  const rows: TitleBlockRow[] = [];
  for (const cell of composed.template.titleBlock.cells as TitleBlockCell[]) {
    const r = composed.titleBlock.slots.get(cell.slot);
    if (!r) continue;
    rows.push({
      slot: cell.slot,
      caption: cell.caption,
      text: r.text,
      source: r.source,
      ...(r.bound !== undefined ? { bound: r.bound } : {}),
      ...(r.warnings ? { warnings: r.warnings } : {}),
    });
  }
  return { rows, unused: composed.titleBlock.unused };
}

/** The value a resolution carries, as text. Absent when it needs attention: nothing stale is shown. */
export function valueText(
  a: Annotation,
  res: AnnotationResolution | undefined,
): string | undefined {
  if (res?.state !== 'ok' || res.value === undefined) return undefined;
  const v = res.value;
  const n = (x: number, d = 3) => String(Number(x.toFixed(d)));
  switch (host.ANNOTATION_DEFS[a.kind].valueForm) {
    case 'angle':
      return `${n((v * 180) / Math.PI, 2)}°`;
    case 'diameter':
      return `Ø${n(v)} mm`;
    case 'radius':
      return `R${n(v)} mm`;
    case 'length':
      return `${n(v)} mm`;
    case undefined:
      return undefined;
  }
}

export function sourceText(part: Part, a: Annotation): string | undefined {
  const s = 'source' in a ? a.source : undefined;
  if (!s) return undefined;
  return `Driven by ${sourceName(part, a)}. Change it there: a dimension on a drawing never drives the model.`;
}

export const CHARACTERISTICS: readonly GeometricCharacteristic[] = [
  'straightness',
  'flatness',
  'circularity',
  'cylindricity',
  'lineProfile',
  'surfaceProfile',
  'parallelism',
  'perpendicularity',
  'angularity',
  'position',
  'concentricity',
  'coaxiality',
  'symmetry',
  'circularRunout',
  'totalRunout',
];

export function characteristicChoices(b: Built): CharacteristicChoice[] {
  return CHARACTERISTICS.map((value) => {
    const refusal = drawingDocument().characteristicRefusal(b.drawing.standard.gps, value);
    return { value, ...(refusal ? { refusal } : {}) };
  });
}

export function datumChoices(b: Built): { id: Id; label: string }[] {
  return annotationsOf(b).flatMap((a) =>
    a.kind === 'datumFeature' ? [{ id: a.id, label: a.label }] : [],
  );
}

export function labelProblem(b: Built, label: string, own: Id): string | undefined {
  const base = drawingDocument().datumLabelProblem(label);
  if (base) return base;
  const dup = annotationsOf(b).some(
    (a) => a.kind === 'datumFeature' && a.id !== own && a.label === label,
  );
  return dup ? `Datum ${label} is already used` : undefined;
}

/** Messages of the build's needs-attention entries for one annotation. */
export function problemsOf(b: Built, annotationId: Id): string[] {
  // Placed in two views it may have the same problem in both: said once.
  return [
    ...new Set(
      b.build.attention
        .filter((e) => e.subject.kind === 'annotation' && e.subject.annotationId === annotationId)
        .map((e) => e.message),
    ),
  ];
}

/** ISO 286 for the tolerance editor's fit pickers (the table lives in the document chunk). */
export function fitSupport(): FitSupport {
  const doc = drawingDocument();
  return {
    deviations: (cls, size) => doc.fitDeviations(cls, size),
    choices: (side, size) => doc.fitClassChoices(side, size),
    maxSize: doc.ISO286_MAX_SIZE,
  };
}

/** Why a fit cannot go on this annotation (`annotationIssues`' rule), when it cannot. */
export const fitRefusalOf = (a: Annotation): string | undefined => drawingDocument().fitRefusal(a);
