/**
 * The route's panels: each reads the build and the controller and renders one component of
 * `@wren-cad/ui/drawing`. All edits go through the ops modules (document commands).
 */

import type {
  Annotation,
  Drawing,
  DrawingView,
  EvalResult,
  Expr,
  Id,
  SectionView,
  SheetFormat,
} from '@wren-cad/contracts';
import { partsListRowOf, resolveInstancePath } from '@wren-cad/document';
import { type AttentionEntry, derivedViewLabel, LATEST_TEMPLATE_VERSION } from '@wren-cad/drawing';
import { missingCharacters } from '@wren-cad/drawing/annotation';
import { Button } from '@wren-cad/ui';
import {
  AnnotationInspector,
  AttentionPanel,
  BalloonInspector,
  DrawingExportPanel,
  ImportPanel,
  type LeaderInfo,
  NoteInspector,
  PartsListInspector,
  SheetSettings,
  TableInspector,
  TitleBlockEditor,
  ViewInspector,
  type ViewInspectorProps,
  ViewsPanel,
} from '@wren-cad/ui/drawing';
import { Ruler } from 'lucide-react';
import { drawingDocument } from '../doc/drawing-support';
import {
  attentionCount,
  attentionRows,
  characteristicChoices,
  datumChoices,
  fitRefusalOf,
  fitSupport,
  importRows,
  labelProblem,
  notPromotable,
  problemsOf,
  sourceText,
  titleRows,
  valueText,
  viewRows,
} from './adapters';
import type { DrawingController } from './controller';
import { lookWords } from './cut-snap';
import {
  addVertex,
  cutKind,
  moveVertex,
  removeVertex,
  toHalfSection,
  toOffsetSection,
} from './cutline';
import { exportDrawing } from './exports';
import { host } from './host';
import { drawnLeaderLayout, inspectorLeaderEdit } from './interact-leader';
import { ratioExpr, scaleFromInput, scaleLabel, scaleText, viewName } from './model';
import {
  commitImport,
  deleteAnnotation,
  openImport,
  removePlacement,
  startReattach,
  updateAnnotation,
  updatePlacement,
} from './ops-annot';
import {
  arrangeViewBalloons,
  removeBalloon,
  setPartsListLevel,
  updateBalloon,
} from './ops-balloons';
import {
  angleSectorOf,
  type DiameterForm,
  type DirectionId,
  diameterFormOf,
  directionChoice,
  fromNormalOf,
  ownAnnotations,
  setAngleFromNormal,
  setAngleSector,
  setDiameterForm,
  setDirection,
} from './ops-forms';
import { removeSheetNote, updateSheetNote } from './ops-notes';
import { addSheet, deleteSheet, moveViewToSheet, planViewMove, sheetContents } from './ops-sheets';
import { removeTable, updateTable } from './ops-tables';
import {
  addBaseView,
  addIsoView,
  addStandardViews,
  canAlign,
  childrenOf,
  cutPositionsOf,
  flipSection,
  removeView,
  setAligned,
  setWhole,
  updateView,
} from './ops-views';
import {
  type AssemblyBuilt,
  annotationsOf,
  type Built,
  configurationsOf,
  type PartBuilt,
} from './pipeline';
import { printDrawing } from './print';
import { type DrawingUiState, pathKey, type Selected } from './state';

type Touch = 'md' | 'touch';

/** Evaluates a scale as typed (`1:2`, `2`, `1/4`) against the drawing's configuration. */
export function evalRatio(b: Built, text: string): EvalResult {
  const t = scaleFromInput(text) ?? text;
  const r = host.evaluate(t, 'scalar', b.doc);
  if (r.ok && !(r.value > 0))
    return { ok: false, error: { message: 'A scale must be above zero' } };
  return r;
}

const evalLen = (c: DrawingController, e: Expr): EvalResult => c.wb.evaluate(e, 'length');

/** Which exploded view of the assembly a view shows, and what it could show. */
function explodedChoice(
  c: DrawingController,
  b: AssemblyBuilt,
  view: DrawingView,
): NonNullable<ViewInspectorProps['exploded']> {
  const options = (b.assembly.explodedViews ?? []).map((v) => ({ id: v.id, name: v.name }));
  const nameOf = (id: Id | undefined): string | null =>
    id === undefined ? null : (options.find((o) => o.id === id)?.name ?? 'missing');
  const parent = 'parentId' in view ? view.parentId : undefined;
  const from =
    parent === undefined
      ? undefined
      : nameOf(drawingDocument().explodedViewOf(b.drawing.views, parent));
  if (view.kind !== 'base' && view.kind !== 'iso')
    return { value: undefined, options, inherited: from ?? null };
  const value = view.kind === 'base' ? (view.explodedViewId ?? null) : view.explodedViewId;
  return {
    value,
    options,
    ...(view.kind === 'iso' ? { inherited: from ?? null } : {}),
    ...(value && !options.some((o) => o.id === value) ? { missing: true } : {}),
    onChange: (v) => {
      const next = { ...view } as { explodedViewId?: Id | null };
      if (v === undefined || (v === null && view.kind === 'base')) delete next.explodedViewId;
      else next.explodedViewId = v;
      updateView(c, next as DrawingView, 'Change exploded view');
    },
  };
}

export function ViewPanelBody({ c, b, size }: { c: DrawingController; b: Built; size: Touch }) {
  const sel = c.ui.get().selected;
  const view = sel?.kind === 'view' ? b.drawing.views.find((v) => v.id === sel.id) : undefined;
  if (!view) return null;
  const sv = b.build.views.get(view.id);
  const parent =
    'parentId' in view ? b.drawing.views.find((v) => v.id === view.parentId) : undefined;
  const put = (next: DrawingView, label: string) => updateView(c, next, label);
  const configs = [
    { id: null as Id | null, name: 'Default' },
    ...configurationsOf(b).map((k) => ({ id: k.id as Id | null, name: k.name })),
  ];
  const drawingCfg = b.drawing.configurationId ?? null;
  const cfgName = (id: Id | null) =>
    configs.find((k) => k.id === id)?.name ?? 'Missing configuration';
  const own = view.configurationId;
  const missing = typeof own === 'string' && !configs.some((k) => k.id === own);
  const sectionView = view.kind === 'section' ? (view as SectionView) : null;
  const children = childrenOf(b, view.id).length;
  const cutAt = sectionView ? cutPositionsOf(b, sectionView) : [];
  const half = sectionView ? toHalfSection(sectionView.cut, sectionView.look, cutAt) : null;
  const move = planViewMove(b.drawing, view.id);
  const offset = sectionView ? toOffsetSection(sectionView.cut, sectionView.look, cutAt) : null;
  return (
    <ViewInspector
      kind={view.kind}
      title={viewName(view)}
      {...(parent ? { parentName: viewName(parent) } : {})}
      sheet={{
        value: view.sheetId,
        options: b.drawing.sheets.map((s) => ({ id: s.id, name: s.name })),
        onChange: (id: Id) => void moveViewToSheet(c, view.id, id),
        ...(move.ok ? (move.note ? { note: move.note } : {}) : { blocked: move.message }),
      }}
      scale={scaleText(view.scale ?? '')}
      inheritedScale={sv?.ok ? scaleLabel(sv.scale) : '1:1'}
      evaluateScale={(t) => evalRatio(b, t)}
      onScale={(t) => {
        const next = { ...view } as { scale?: Expr };
        if (t === null) delete next.scale;
        else next.scale = scaleFromInput(t) ?? t;
        put(next as DrawingView, 'Change view scale');
      }}
      label={view.label ?? ''}
      derivedLabel={sv?.ok ? derivedViewLabel(sv, b.drawing) : ''}
      showLabel={
        view.showLabel !== false &&
        (view.showLabel === true || view.kind === 'section' || view.kind === 'detail')
      }
      onLabel={(t) => {
        const next = { ...view } as { label?: string };
        if (t === null) delete next.label;
        else next.label = t;
        put(next as DrawingView, 'Change view label');
      }}
      onShowLabel={(show) => put({ ...view, showLabel: show }, 'Show or hide view label')}
      display={
        sv?.ok
          ? sv.display
          : {
              lines: 'visible',
              tangentEdges: 'off',
              centerMarks: true,
              centerLines: true,
              threads: true,
            }
      }
      onDisplay={(patch) =>
        put({ ...view, display: { ...(view.display ?? {}), ...patch } }, 'Change view display')
      }
      configuration={{
        value: own,
        options: configs,
        drawingName: cfgName(drawingCfg),
        ...(missing ? { missing: true } : {}),
      }}
      onConfiguration={(v) => {
        const next = { ...view } as { configurationId?: Id | null };
        if (v === undefined) delete next.configurationId;
        else next.configurationId = v;
        put(next as DrawingView, 'Change view configuration');
      }}
      {...(view.layout.kind === 'free'
        ? {
            position: { x: view.layout.position[0], y: view.layout.position[1] },
            onPosition: (x: number, y: number) =>
              put(
                { ...view, layout: { kind: 'free', position: [x, y] } } as DrawingView,
                'Move view',
              ),
          }
        : {
            distance: view.layout.distance,
            onDistance: (distance: number) =>
              put({ ...view, layout: { kind: 'aligned', distance } } as DrawingView, 'Move view'),
          })}
      {...(canAlign(view)
        ? {
            alignment: {
              aligned: view.layout.kind === 'aligned',
              parent: parent ? viewName(parent) : 'its parent',
              onChange: (on: boolean) => void setAligned(c, view.id, on),
            },
          }
        : {})}
      {...(sectionView
        ? {
            section: {
              letter: sectionView.letter,
              ...(sv?.ok && sv.side ? { looking: lookWords([-sv.side[0], -sv.side[1]]) } : {}),
              depth: sectionView.depth ?? 'full',
              onLetter: (letter: string) =>
                put({ ...sectionView, letter }, 'Change section letter'),
              onFlip: () => void flipSection(c, sectionView.id),
              onDepth: (depth: 'full' | 'slice') =>
                put({ ...sectionView, depth }, 'Change section depth'),
              cut: {
                kind: cutKind(sectionView.cut, cutAt),
                points: sectionView.cut.map((p, i) => ({
                  at: cutAt[i] ?? null,
                  follows: p.kind === 'ref',
                })),
                // Edits read the cut where they land: two fields committed in a row must not
                // overwrite each other with a build that has not caught up yet.
                onMove: (i: number, axis: 'x' | 'y', value: number) => {
                  const cur = c.view(sectionView.id);
                  if (cur?.kind !== 'section') return;
                  const p = cur.cut[i];
                  const now = p?.kind === 'free' ? p.at : (cutPositionsOf(b, cur)[i] ?? null);
                  const from = now ?? [0, 0];
                  const to: [number, number] = axis === 'x' ? [value, from[1]] : [from[0], value];
                  put({ ...cur, cut: moveVertex(cur.cut, i, to, now) }, 'Edit cut line');
                },
                onAdd: () => {
                  const cur = c.view(sectionView.id);
                  if (cur?.kind === 'section')
                    put(
                      { ...cur, cut: addVertex(cur.cut, cutPositionsOf(b, cur)) },
                      'Add cut vertex',
                    );
                },
                onRemove: (i: number) => {
                  const cur = c.view(sectionView.id);
                  if (cur?.kind === 'section')
                    put({ ...cur, cut: removeVertex(cur.cut, i) }, 'Remove cut vertex');
                },
                ...(half
                  ? {
                      onHalf: () => put({ ...sectionView, cut: half }, 'Make half section'),
                    }
                  : {}),
                ...(offset
                  ? {
                      onOffset: () => put({ ...sectionView, cut: offset }, 'Make offset section'),
                    }
                  : {}),
              },
            },
          }
        : {})}
      {...(view.kind === 'base'
        ? {
            rotation: {
              value: view.rotation ?? '',
              evaluate: (e: Expr) => c.wb.evaluate(e, 'angle'),
              onChange: (t: Expr | null) => {
                const next = { ...view } as { rotation?: Expr };
                if (t === null) delete next.rotation;
                else next.rotation = t;
                put(next as DrawingView, 'Rotate view');
              },
            },
          }
        : {})}
      {...(view.kind === 'detail'
        ? {
            detail: {
              letter: view.letter,
              radius: view.radius,
              onRadius: (radius: number) => put({ ...view, radius }, 'Change detail size'),
              ...(view.center.kind === 'free'
                ? {
                    center: { x: view.center.at[0], y: view.center.at[1] },
                    onCenter: (x: number, y: number) =>
                      put({ ...view, center: { kind: 'free', at: [x, y] } }, 'Move detail circle'),
                  }
                : {}),
              onLetter: (letter: string) => put({ ...view, letter }, 'Change detail letter'),
            },
          }
        : {})}
      {...(b.kind === 'assembly'
        ? {
            exploded: explodedChoice(c, b, view),
            ...(view.kind === 'section'
              ? { whole: wholeChoice(c, b, sel?.kind === 'view' ? sel.path : undefined) }
              : {}),
            balloons: {
              count: (b.drawing.balloons ?? []).filter((x) => x.viewId === view.id).length,
              onArrange: () => arrangeViewBalloons(c, view.id),
            },
          }
        : {})}
      dependents={children}
      onDelete={() => removeView(c, view.id, 'remove')}
      onDetachAndDelete={() => removeView(c, view.id, 'detach')}
      evaluate={(e) => evalLen(c, e)}
      size={size}
    />
  );
}

/** Which components the sections leave whole, and the one that was clicked. */
function wholeChoice(
  c: DrawingController,
  b: AssemblyBuilt,
  picked: readonly Id[] | undefined,
): NonNullable<ViewInspectorProps['whole']> {
  const nameOf = (path: readonly Id[]) => {
    const names = path.map((_, i) => {
      const at = resolveInstancePath(b.doc, b.assembly.id, path.slice(0, i + 1));
      return at.ok ? at.value.instance.name : undefined;
    });
    return names.includes(undefined) ? undefined : names.join(' › ');
  };
  const uncut = b.drawing.uncut ?? [];
  const keys = new Set(uncut.map(pathKey));
  // What is left whole covers the parts in it.
  const holder = picked && uncut.find((p) => p.every((id, i) => picked[i] === id));
  const of = holder ?? picked;
  const name = of && nameOf(of);
  const all = b.assembly.instances.map((i) => ({ key: i.id, name: i.name }));
  return {
    ...(of && name
      ? { picked: { name, whole: !!holder, onChange: (on: boolean) => setWhole(c, of, on) } }
      : {}),
    list: uncut.flatMap((p) => {
      const n = nameOf(p);
      return n ? [{ key: pathKey(p), name: n }] : [];
    }),
    options: all.filter((x) => !keys.has(x.key)),
    onAdd: (key) => setWhole(c, key.split('/'), true),
    onRemove: (key) => setWhole(c, key.split('/'), false),
  };
}

export function AnnotationPanelBody({
  c,
  b,
  size,
}: {
  c: DrawingController;
  b: Built;
  size: Touch;
}) {
  const sel = c.ui.get().selected;
  // From the document, not from the last build: an edit made while the sheet is still being built
  // starts from the one before it, instead of writing the old values back.
  const placement =
    sel?.kind === 'placement' ? c.drawing()?.placements.find((p) => p.id === sel.id) : undefined;
  if (!placement) return null;
  const a = ownAnnotations(c).find((x) => x.id === placement.annotationId);
  if (!a) return null;
  const res = b.resolutionsIn(placement.viewId)?.get(a.id);
  const state = res?.state ?? 'needsAttention';
  const problems = problemsOf(b, a.id);
  // The size the tolerance editor works from is the value the sheet draws (`res.value`: the
  // source's, the stated nominal's, else the measurement), never the raw measurement: typed
  // limits become deviations from it, and a fit's table is read at it. With a stated 25 on
  // geometry measuring 24.6, limits 25.1/24.9 must store +0.1/−0.1, not +0.5/+0.3.
  // T1: a number only while the annotation resolved; needing attention shows none.
  const drawn = state === 'ok' ? sheetValue(res) : undefined;
  const measured =
    drawn !== undefined ? (a.kind === 'angle' ? (drawn * 180) / Math.PI : drawn) : undefined;
  const text = valueText(a, res);
  const part = b.modelAt(a.refs[0]?.path)?.part;
  const src = part && sourceText(part, a);
  const leader = leaderInfo(b, placement.id);
  // A leader is edited as drawn (a datum the layout moved off a dimension's text end).
  const placed = b.build.placed.find((p) => p.placementId === placement.id);
  const shown = { ...placement, layout: drawnLeaderLayout(placement.layout, placed) };
  const applies = appliesToInfo(b, a, placement.viewId);
  // M4.1: a diameter's linear form, and an angle from its second face's normal.
  const form = 'source' in a && a.source ? undefined : diameterFormOf(b, a, placement);
  const direction = directionChoice(b, a, placement);
  const fromNormal = fromNormalOf(a);
  const sector = angleSectorOf(a, res);
  return (
    <AnnotationInspector
      owner={b.kind}
      {...(form !== undefined
        ? {
            diameterForm: {
              value: form,
              onChange: (f: DiameterForm) => setDiameterForm(c, placement.id, f),
            },
          }
        : {})}
      {...(direction
        ? {
            direction: {
              ...direction,
              onChange: (id: string) => void setDirection(c, a.id, placement.id, id as DirectionId),
            },
          }
        : {})}
      {...(fromNormal !== undefined
        ? {
            fromNormal: {
              checked: fromNormal,
              onChange: (on: boolean) => setAngleFromNormal(c, a.id, on),
            },
          }
        : {})}
      {...(sector
        ? {
            angleSector: {
              value: sector.measure,
              between: degreesText(sector.between),
              supplement: degreesText(sector.supplement),
              onChange: (m: 'between' | 'supplement') => setAngleSector(c, a.id, m),
            },
          }
        : {})}
      annotation={a}
      placement={shown}
      valueText={text}
      state={state}
      problems={problems}
      {...(src ? { sourceText: src } : {})}
      {...('source' in a && a.source
        ? { readOnlyReason: 'The value is read from the model.' }
        : {})}
      evaluate={(e) => c.wb.evaluate(e)}
      datums={datumChoices(b)}
      characteristics={characteristicChoices(b)}
      datumLabelProblem={(l, own) => labelProblem(b, l, own)}
      {...(measured !== undefined ? { measured } : {})}
      fits={fitSupport()}
      {...(fitRefusalOf(a) ? { fitDisabled: fitRefusalOf(a) as string } : {})}
      labelStyle={{ numbers: b.drawing.style.numbers, textHeight: b.drawing.style.text.dimension }}
      onChange={(next) => updateAnnotation(c, next, 'Edit annotation')}
      onPlacement={(p) => {
        const next = inspectorLeaderEdit(b, shown, p);
        if (next) updatePlacement(c, next, 'Move annotation');
        else c.toast('The dimension’s value is at that end: the datum stays at the other end.');
      }}
      onRemoveFromView={() => removePlacement(c, placement.id)}
      onDelete={() => deleteAnnotation(c, a.id)}
      onReattach={() => startReattach(c, a.id)}
      {...(leader ? { leader } : {})}
      {...(applies ? { appliesTo: applies } : {})}
      size={size}
    />
  );
}

const degreesText = (rad: number) => `${Number(((rad * 180) / Math.PI).toFixed(2))}°`;

/** The size dimension a datum or a frame applies to, in words (ADR-094). */
function appliesToInfo(
  b: Built,
  a: Annotation,
  viewId: Id,
): { dimension: string; feature?: string; missing?: boolean } | undefined {
  if ((a.kind !== 'datumFeature' && a.kind !== 'geometricTolerance') || !a.appliesTo)
    return undefined;
  const dim = annotationsOf(b).find((x) => x.id === a.appliesTo);
  if (!dim) return { dimension: '', missing: true };
  const res = b.resolutionsIn(viewId)?.get(dim.id);
  const value = res?.state === 'ok' ? res.value : undefined;
  const n = value !== undefined ? `${Math.round(value * 1000) / 1000} ` : '';
  const what = dim.kind === 'diameter' ? `the Ø${n}diameter` : `the ${n}width`;
  return {
    dimension: what.replace(/ $/, ''),
    ...(a.kind === 'datumFeature'
      ? { feature: dim.kind === 'diameter' ? 'axis' : 'median plane' }
      : {}),
  };
}

/** What a leader placement is attached to, in words, and the length of its line (ADR-094). */
function leaderInfo(b: Built, placementId: Id): LeaderInfo | undefined {
  const pl = b.drawing.placements.find((p) => p.id === placementId);
  const g = b.build.placed.find((p) => p.placementId === placementId)?.leader;
  if (pl?.layout.kind !== 'leader' || !g) return undefined;
  const at = pl.layout.attach;
  const lineLength = g.on
    ? Math.hypot(g.on[1][0] - g.on[0][0], g.on[1][1] - g.on[0][1])
    : undefined;
  const len = lineLength !== undefined ? { lineLength } : {};
  if (at.kind === 'ref') {
    const off = at.t !== undefined && (at.t < 0 || at.t > 1);
    return g.on
      ? { target: off ? 'an extension of its line' : 'its line on this view', ...len }
      : len;
  }
  const other = b.drawing.placements.find((p) => p.id === at.placementId);
  const dim = annotationsOf(b).find((a) => a.id === other?.annotationId);
  const what = dim ? `the ${dim.kind} dimension` : 'a dimension';
  return at.kind === 'dimensionLine'
    ? { target: `${what}’s line (feature of size)`, ...len }
    : { target: `${what}’s text (feature of size)` };
}

export function TablePanelBody({ c, b, size }: { c: DrawingController; b: Built; size: Touch }) {
  const sel = c.ui.get().selected;
  const table = sel?.kind === 'table' ? b.drawing.tables.find((t) => t.id === sel.id) : undefined;
  if (table?.kind === 'partsList' && b.kind === 'assembly')
    return (
      <PartsListInspector
        table={table}
        level={b.drawing.partsList?.level ?? 'top'}
        onLevel={(level) => setPartsListLevel(c, level)}
        hasSubAssemblies={b.assembly.instances.some((i) => i.of.kind === 'assembly')}
        evaluate={(e) => c.wb.evaluate(e)}
        onChange={(next, label) => updateTable(c, next, label)}
        onDelete={() => removeTable(c, table.id)}
        size={size}
      />
    );
  if (table?.kind !== 'partProperties') return null;
  return (
    <TableInspector
      table={table}
      evaluate={(e) => c.wb.evaluate(e)}
      onChange={(next, label) => updateTable(c, next, label)}
      onDelete={() => removeTable(c, table.id)}
      size={size}
    />
  );
}

export function NotePanelBody({ c, b, size }: { c: DrawingController; b: Built; size: Touch }) {
  const sel = c.ui.get().selected;
  const note = sel?.kind === 'note' ? b.drawing.notes.find((n) => n.id === sel.id) : undefined;
  if (!note) return null;
  return (
    <NoteInspector
      note={note}
      onText={(text) => updateSheetNote(c, { ...note, text }, 'Edit note')}
      onDelete={() => removeSheetNote(c, note.id)}
      size={size}
    />
  );
}

export function BalloonPanelBody({
  c,
  b,
  size,
}: {
  c: DrawingController;
  b: AssemblyBuilt;
  size: Touch;
}) {
  const sel = c.ui.get().selected;
  const own = sel?.kind === 'balloon' && b.drawing.balloons?.find((x) => x.id === sel.id);
  if (!own) return null;
  const row = partsListRowOf(b.rows, own.path)?.row;
  const component = resolveInstancePath(b.doc, b.assembly.id, own.path);
  const problem = b.build.attention.find(
    (e) => e.subject.kind === 'balloon' && e.subject.balloonId === own.id,
  )?.message;
  return (
    <BalloonInspector
      {...(row ? { item: String(row.item) } : {})}
      {...(component.ok ? { component: component.value.instance.name } : {})}
      {...(problem ? { problem } : {})}
      offset={own.offset}
      evaluate={(e) => evalLen(c, e)}
      onOffset={(offset) => updateBalloon(c, { ...own, offset }, 'Move balloon')}
      onDelete={() => removeBalloon(c, own.id)}
      size={size}
    />
  );
}

export function ViewsPanelBody({
  c,
  b,
  size,
  reviewOnly,
}: {
  c: DrawingController;
  b: Built;
  size: Touch;
  reviewOnly: boolean;
}) {
  const sheetId = c.sheet()?.id ?? '';
  const sel = c.ui.get().selected;
  const baseIds = b.drawing.views.filter((v) => v.sheetId === sheetId && v.kind === 'base');
  const parentId = sel?.kind === 'view' && b.build.views.get(sel.id)?.ok ? sel.id : baseIds[0]?.id;
  return (
    <ViewsPanel
      views={viewRows(b, sheetId)}
      selectedId={sel?.kind === 'view' ? sel.id : null}
      onSelect={(id) => c.select({ kind: 'view', id })}
      onAddBase={(n) => {
        addBaseView(c, n);
        c.patch({ panel: 'views' });
      }}
      onAddIso={() => {
        addIsoView(c, parentId);
        c.patch({ panel: 'views' });
      }}
      onAddStandard={() => {
        if (parentId) addStandardViews(c, parentId);
        c.patch({ panel: 'views' });
      }}
      canAddDerived={baseIds.length > 0}
      reviewOnly={reviewOnly}
      size={size}
    />
  );
}

export function ImportPanelBody({
  c,
  b,
  ui,
  size,
}: {
  c: DrawingController;
  b: PartBuilt;
  ui: DrawingUiState;
  size: Touch;
}) {
  const plan = ui.importPlan;
  if (!plan) {
    return (
      <div className="flex flex-col gap-3 px-4 pb-4">
        <p className="text-xs text-fg-muted">
          Place the model’s dimensions and annotations on the views that show them, in one step.
        </p>
        <Button
          variant="primary"
          size={size}
          icon={<Ruler className="size-4" />}
          onClick={() => void openImport(c)}
          data-testid="import-open"
        >
          Import model annotations
        </Button>
      </div>
    );
  }
  return (
    <ImportPanel
      rows={importRows(plan, b)}
      checked={ui.importChecked}
      onToggle={(key, on) =>
        c.ui.set((s) => {
          const next = new Set(s.importChecked);
          if (on) next.add(key);
          else next.delete(key);
          return { ...s, importChecked: next };
        })
      }
      onAll={(on) =>
        c.ui.set((s) => ({
          ...s,
          importChecked: new Set(
            on ? plan.candidates.filter((x) => x.placement).map((x) => x.key) : [],
          ),
        }))
      }
      onView={(key, viewId) => void openImport(c, new Map(ui.importViews).set(key, viewId))}
      alreadyPlaced={plan.alreadyPlaced.length}
      notPromotable={notPromotable(plan)}
      onPlace={() => commitImport(c)}
      onCancel={() => c.patch({ importPlan: null })}
      size={size}
    />
  );
}

/** What on the sheet a needs-attention entry is about; null for the drawing as a whole. */
function selectionOf(of: AttentionEntry['subject']): Selected {
  switch (of.kind) {
    case 'annotation':
      return of.placementId ? { kind: 'placement', id: of.placementId } : null;
    case 'view':
      return { kind: 'view', id: of.viewId };
    case 'balloon':
      return { kind: 'balloon', id: of.balloonId };
    case 'table':
      return { kind: 'table', id: of.tableId };
    default:
      return null;
  }
}

export function AttentionPanelBody({
  c,
  b,
  size,
  selectedKey,
  reviewOnly = false,
}: {
  c: DrawingController;
  b: Built;
  size: Touch;
  selectedKey: string | null;
  /** Phone: review only, so no "Reattach…". */
  reviewOnly?: boolean;
}) {
  const entries = b.build.attention;
  return (
    <AttentionPanel
      rows={attentionRows(b).map((r) => (reviewOnly ? { ...r, reattachable: false } : r))}
      selectedKey={selectedKey}
      {...(c.ui.get().error ? { notBuilt: c.ui.get().error ?? '' } : {})}
      size={size}
      onSelect={(key) => {
        const e = entries.find((x) => x.key === key);
        if (!e) return;
        if (e.sheetId && e.sheetId !== c.sheet()?.id) c.patch({ sheetId: e.sheetId });
        const selected = selectionOf(e.subject);
        if (selected) c.ui.set((s) => ({ ...s, selected, panel: 'attention' }));
      }}
      onReattach={(key) => {
        const e = entries.find((x) => x.key === key);
        if (e?.subject.kind === 'annotation') startReattach(c, e.subject.annotationId);
      }}
      onChoose={(key, id) => {
        const of = entries.find((x) => x.key === key)?.subject;
        if (of?.kind === 'annotation' && of.placementId)
          setDirection(c, of.annotationId, of.placementId, id as DirectionId);
      }}
    />
  );
}

export function TitlePanelBody({
  c,
  b,
  size,
  focusSlot,
}: {
  c: DrawingController;
  b: Built;
  size: Touch;
  focusSlot: string | null;
}) {
  const sheet = c.sheet();
  if (!sheet) return null;
  const { rows, unused } = titleRows(b, sheet.id);
  return (
    <TitleBlockEditor
      rows={rows}
      unused={unused}
      focusSlot={focusSlot}
      size={size}
      onEdit={(slot, text) => setTitleField(c, b.drawing, sheet.id, slot, text)}
    />
  );
}

/** Title block text is stored where it already is (the sheet's, else the drawing's). */
export function setTitleField(
  c: DrawingController,
  drawing: Drawing,
  sheetId: Id,
  slot: string,
  text: string | null,
): void {
  const sheet = drawing.sheets.find((s) => s.id === sheetId);
  const onSheet = (sheet?.fields as Record<string, string> | undefined)?.[slot] !== undefined;
  c.apply(
    {
      kind: 'setTitleBlockFields',
      drawingId: drawing.id,
      ...(onSheet ? { sheetId } : {}),
      fields: { [slot]: text },
    },
    'Edit title block',
  );
}

export function SheetPanelBody({ c, b, size }: { c: DrawingController; b: Built; size: Touch }) {
  const sheet = c.sheet();
  if (!sheet) return null;
  const d = b.drawing;
  const configs = [
    { id: null as Id | null, name: 'Default' },
    ...configurationsOf(b).map((k) => ({ id: k.id as Id | null, name: k.name })),
  ];
  const cfg = d.configurationId ?? null;
  const missing = cfg !== null && !configs.some((k) => k.id === cfg);
  const tpl = d.template;
  return (
    <SheetSettings
      drawingName={d.name}
      onRename={(name) =>
        c.apply({ kind: 'updateDrawing', drawingId: d.id, changes: { name } }, 'Rename drawing')
      }
      family={d.standard.family}
      gps={d.standard.gps}
      surfaceFinish={d.standard.surfaceFinish}
      generalTolerance={d.standard.generalTolerance ?? ''}
      onGeneralTolerance={(t) => {
        const standard = { ...d.standard };
        if (t.trim() === '') delete standard.generalTolerance;
        else standard.generalTolerance = t.trim();
        c.apply(
          { kind: 'updateDrawing', drawingId: d.id, changes: { standard } },
          'Edit general tolerance',
        );
      }}
      projection={d.projection}
      onProjection={(projection) =>
        c.apply(
          { kind: 'updateDrawing', drawingId: d.id, changes: { projection } },
          'Change projection method',
        )
      }
      sheet={{
        id: sheet.id,
        name: sheet.name,
        format: sheet.format,
        scale: scaleText(sheet.scale),
      }}
      sheets={d.sheets.map((s) => ({ id: s.id, name: s.name }))}
      onFormat={(format: SheetFormat) =>
        c.apply(
          { kind: 'updateSheet', drawingId: d.id, sheet: { ...sheet, format } },
          'Change sheet size',
        )
      }
      onSheetScale={(t) =>
        c.apply(
          {
            kind: 'updateSheet',
            drawingId: d.id,
            sheet: { ...sheet, scale: scaleFromInput(t) ?? t },
          },
          'Change sheet scale',
        )
      }
      evaluateScale={(t) => evalRatio(b, t)}
      onAddSheet={() => void addSheet(c)}
      sheetContents={(id) => sheetContents(d, id)}
      onRemoveSheet={(id) => void deleteSheet(c, id)}
      template={{ id: tpl.id, version: tpl.version, latest: LATEST_TEMPLATE_VERSION[tpl.id] }}
      onReapplyTemplate={() =>
        c.apply(
          {
            kind: 'applyTemplate',
            drawingId: d.id,
            template: { id: tpl.id, version: LATEST_TEMPLATE_VERSION[tpl.id] },
          },
          'Re-apply template',
        )
      }
      configuration={{ value: cfg, options: configs, ...(missing ? { missing: true } : {}) }}
      onConfiguration={(v) =>
        c.apply(
          { kind: 'updateDrawing', drawingId: d.id, changes: { configurationId: v } },
          'Change drawing configuration',
        )
      }
      size={size}
    />
  );
}

export function ExportPanelBody({
  c,
  b,
  ui,
  size,
}: {
  c: DrawingController;
  b: Built;
  ui: DrawingUiState;
  size: Touch;
}) {
  const sheet = c.sheet();
  return (
    <DrawingExportPanel
      sheetName={sheet?.name ?? 'Sheet'}
      sheetCount={b.drawing.sheets.length}
      busy={(ui.exporting as never) ?? null}
      {...(ui.pending
        ? { unavailable: 'The model is updating. Export is available in a moment.' }
        : {})}
      attentionCount={attentionCount(b)}
      missingCharacters={b.build.sheets.flatMap((s) => {
        const characters = missingCharacters(
          s.list.items.flatMap((i) => (i.kind === 'text' ? [i.text] : [])),
        );
        const name = b.drawing.sheets.find((x) => x.id === s.sheetId)?.name ?? 'Sheet';
        return characters.length > 0 ? [{ sheet: name, characters }] : [];
      })}
      onExport={(format, scope) => void exportDrawing(c, format, scope)}
      onPrint={(scope) => void printDrawing(c, scope)}
      size={size}
    />
  );
}

export { ratioExpr };

/** The value a dimension shows on the sheet (mm or rad), falling back to the measurement. */
export function sheetValue(
  res: { value?: number; measured?: number } | undefined,
): number | undefined {
  return res?.value ?? res?.measured;
}
