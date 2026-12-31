/**
 * HTML overlays over the 3D view: act-first prompt chip and plane chooser, the "Which one?"
 * chooser, the inline extrude depth, and in sketch mode the sketch toolbar, status chip, conflict
 * panel, constraint glyphs, inference glyphs and dimension labels (positioned with
 * `worldToScreen`). Non-modal throughout (PLAN §1, §9.2).
 */

import type { EntityRef, ExtrudeFeature, PickHit, RegenResult, WrenDoc } from '@wren-cad/contracts';
import { constraintLabel, Namer } from '@wren-cad/sketch';
import {
  ConflictPanel,
  cn,
  LastGoodChip,
  type PickCandidate,
  PromptChip,
  prefetchWhichOneChooser,
  SectionChip,
  SketchStatusChip,
  WhichOneChooserLazy,
  WrenLoader,
} from '@wren-cad/ui';
import { Library } from 'lucide-react';
import { lazy, Suspense, useEffect } from 'react';
import { useObservable } from '../app/observable';
import type { SketchSession } from '../app/sketch-session';
import type { SketchUi, UiState } from '../app/state';
import type { Workbench } from '../app/workbench';
import { lastGoodFeature } from '../model/explain';
import { ORIGIN_FRAMES, type OriginPlane } from '../model/frames';
import { measureLabel } from '../model/measure';
import { featureNamed } from '../model/parts';
import { curvePoints, curveShape, describeCurve, describePoint } from '../selection/curves';
import { describeRef, useDoc } from './Inspector';
import { MotionReconnectChip } from './MotionReconnectChip';

const LibraryPanel = lazy(() => import('./LibraryPanel'));
const AssemblyOverlay = lazy(() =>
  import('../assembly/panes').then((m) => ({ default: m.OverlayPane })),
);
// The inline extrude depth loads when an extrude is first edited.
const ExtrudeDepth = lazy(() => import('./ExtrudeDepth'));
// Sketch Edit-menu panels: only in sketch mode, so not on the initial route.
const SketchEditPanels = lazy(() =>
  import('./SketchEditPanels').then((m) => ({ default: m.SketchEditPanels })),
);
// Versions, connections, compare and merge (with @wren-cad/sync): fetched when first opened.
const ProjectPanel = lazy(() => import('../sync/ProjectPanel'));

/*
 * Placement against the shells' floating chrome: tablet and phone stages expose `--chrome-top` /
 * `--chrome-left` (top bar, tool rail) and `--chrome-bottom` (the sheet's visible height); the
 * desktop stage has none, so the fallbacks keep the desktop layout (above the command bar).
 */
const TOP_LEFT = { top: 'var(--chrome-top, 3.5rem)', left: 'var(--chrome-left, 0.75rem)' };
const ABOVE_BOTTOM = { bottom: 'calc(var(--chrome-bottom, 80px) + 12px)' };
const Welcome = lazy(() => import('./Welcome'));
// M3.5: the radial menu, the settings panel and the shortcut overlay load on first use.
const loadRadial = () => import('./RadialLayer');
const RadialLayer = lazy(loadRadial);
const SettingsPanel = lazy(() => import('./SettingsPanel'));
const SketchLayer = lazy(() => import('./SketchLayer'));
const SketchToolbarPane = lazy(() => import('./SketchToolbarPane'));
const ShortcutOverlayLayer = lazy(() => import('./ShortcutOverlayLayer'));

const PLANES: { id: OriginPlane; label: string; hint: string }[] = [
  { id: 'origin:XY', label: 'Top', hint: 'XY' },
  { id: 'origin:XZ', label: 'Front', hint: 'XZ' },
  { id: 'origin:YZ', label: 'Right', hint: 'YZ' },
];

function PlaneChooser({ wb, doc }: { wb: Workbench; doc: WrenDoc }) {
  const planes = wb.partIn(doc)?.features.filter((f) => f.type === 'plane') ?? [];
  return (
    <fieldset
      className="w-panel pointer-events-auto m-0 mt-2 flex items-center gap-1 rounded-[14px] border-0 p-1"
      data-testid="plane-chooser"
      aria-label="Sketch plane"
    >
      {PLANES.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => void wb.startSketch({ name: p.id, kind: 'face' })}
          className="flex h-9 items-center gap-2 rounded-[10px] px-3 text-ui font-medium text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
        >
          <PlaneIcon id={p.id} />
          {p.label}
          <span className="tnum text-2xs text-fg-muted">{p.hint}</span>
        </button>
      ))}
      {planes.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => void wb.startSketch({ name: `F${p.id}:plane`, kind: 'face' })}
          className="flex h-9 items-center rounded-[10px] px-3 text-ui font-medium text-fg hover:bg-surface-2"
        >
          {p.name}
        </button>
      ))}
    </fieldset>
  );
}

/**
 * Reference geometry for the field being picked that has no shape in the view: the origin planes
 * and axes and earlier plane / axis / point features (PLAN 9.2). A chip press is the pick.
 */
function ReferenceChooser({
  choices,
  touch,
  onPick,
}: {
  choices: { label: string; ref: EntityRef }[];
  touch: boolean;
  onPick(ref: EntityRef): void;
}) {
  return (
    <fieldset
      className="w-panel pointer-events-auto m-0 flex max-w-[min(720px,calc(100vw-32px))] flex-wrap items-center justify-center gap-1 rounded-[14px] border-0 p-1"
      data-testid="reference-chooser"
      aria-label="Reference geometry"
    >
      {choices.map((c) => (
        <button
          key={c.ref.name}
          type="button"
          data-ref={c.ref.name}
          onClick={() => onPick(c.ref)}
          className={cn(
            'flex items-center rounded-[10px] px-3 text-ui font-medium text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent',
            touch ? 'h-11' : 'h-9',
          )}
        >
          {c.label}
        </button>
      ))}
    </fieldset>
  );
}

function PlaneIcon({ id }: { id: OriginPlane }) {
  const f = ORIGIN_FRAMES[id];
  const tilt =
    f.z[2] === 1
      ? 'skewX(-30deg) scaleY(0.6)'
      : f.z[0] === 1
        ? 'skewY(-25deg) scaleX(0.6)'
        : 'none';
  return (
    <span aria-hidden className="flex size-4 items-center justify-center">
      <span
        className="block size-3 rounded-[2px] border border-accent bg-accent-soft"
        style={{ transform: tilt }}
      />
    </span>
  );
}

/** What tells a candidate from the others: its size and place, not how far the pointer is off. */
function candidateDetail(result: RegenResult | undefined, h: PickHit): string {
  const points = curvePoints(result, h);
  const shape = points && curveShape(points);
  return shape ? describeCurve(shape) : describePoint(h.point);
}

function candidateFor(
  doc: WrenDoc,
  result: RegenResult | undefined,
  h: PickHit,
  i: number,
): PickCandidate {
  const kind =
    h.kind === 'sketchPoint'
      ? 'vertex'
      : h.kind === 'sketchCurve'
        ? 'edge'
        : h.kind === 'region' || h.kind === 'handle'
          ? 'face'
          : h.kind;
  const owner = featureNamed(doc, h.bodyId);
  const noun = { face: 'Face', edge: 'Edge', vertex: 'Vertex', body: 'Body' }[kind];
  return {
    id: String(i),
    kind,
    ...(h.depth !== undefined ? { depth: h.depth } : {}),
    label: `${noun}${owner ? ` of ${owner.name}` : ''}`,
    detail: candidateDetail(result, h),
  };
}

/** A candidate of an ambiguous reference: "Edge of Plate" + where it is (they share a name family). */
function candidateForName(wb: Workbench, doc: WrenDoc, name: string): PickCandidate {
  const kind = wb.ui.get().candidates?.kind ?? 'edge';
  const label = describeRef(doc, { name, kind });
  const at = wb.locate(name, kind);
  const fmt = (v: number) => (Math.round(v * 10) / 10).toString();
  return {
    id: name,
    kind: kind === 'face' ? 'face' : kind === 'vertex' ? 'vertex' : 'edge',
    label,
    ...(at ? { detail: `at ${at.map(fmt).join(', ')} mm` } : {}),
  };
}

/**
 * The whittling loader in the middle of the view while the kernel streams in and the document has
 * geometry that isn't on screen yet (no cached meshes). Gone with the first body.
 */
function KernelLoading({ wb, hasGeometry }: { wb: Workbench; hasGeometry: boolean }) {
  const engine = useObservable(wb.engine);
  const regen = useObservable(wb.regen);
  const s = engine.status;
  // Only while actually waiting: a phone that has not started the kernel is not waiting for it.
  if (
    engine.ready ||
    engine.error ||
    s.state === 'idle' ||
    !hasGeometry ||
    (regen?.result.bodies.length ?? 0) > 0
  )
    return null;
  const pct = s.state === 'downloading' && s.total ? Math.round((100 * s.loaded) / s.total) : null;
  return (
    <div
      className="absolute inset-0 flex flex-col items-center justify-center gap-3"
      role="status"
      aria-live="polite"
      data-testid="kernel-loading"
    >
      <WrenLoader className="size-24" label="Loading the modeling kernel" />
      <p className="tnum text-ui text-fg-muted">
        {s.state === 'compiling'
          ? 'Preparing the modeling kernel…'
          : `Loading the modeling kernel${pct !== null ? ` · ${pct}%` : '…'}`}
      </p>
    </div>
  );
}

/** What the faded shape in the view is, while a body can't be built (ADR-120). */
function LastGood({ wb, touch }: { wb: Workbench; touch: boolean }) {
  const regen = useObservable(wb.regen);
  const ui = useObservable(wb.ui);
  const id = regen ? lastGoodFeature(regen.result) : null;
  const feature = id === null ? undefined : wb.part?.features.find((f) => f.id === id);
  if (!feature || !regen || !wb.partVisible(regen.result.partId)) return null;
  return (
    <LastGoodChip
      feature={feature.name}
      size={touch ? 'touch' : 'md'}
      {...(ui.featureId === feature.id ? {} : { onOpen: () => wb.selectFeature(feature.id) })}
    />
  );
}

/** The measure result's label in the view, following the camera every frame. */
function MeasureLabel({ wb }: { wb: Workbench }) {
  const ui = useObservable(wb.ui);
  useObservable(wb.cameraTick);
  const m = ui.measure;
  const label = m ? measureLabel(m.picks, m.current) : null;
  const p = label ? wb.project(label.at) : null;
  if (!label || !p) return null;
  return (
    <output
      data-testid="measure-label"
      className="w-panel tnum pointer-events-none absolute -translate-x-1/2 -translate-y-[calc(100%+10px)] rounded-full px-3 py-1 text-ui font-semibold whitespace-nowrap text-accent-text"
      style={{ left: p.x, top: p.y }}
    >
      {label.text}
    </output>
  );
}

const SHAPE_NAMES: Record<string, string> = {
  line: 'Line',
  polyline: 'Polyline',
  rectangle: 'Rectangle',
  circle: 'Circle',
  arc: 'Arc',
  scribble: 'Erase',
};

/** Live Pencil feedback: what the stroke is recognised as, next to the pen. */
function StrokeChip({ wb, session, ui }: { wb: Workbench; session: SketchSession; ui: SketchUi }) {
  const st = ui.stroke;
  const last = st?.points[st.points.length - 1];
  const w = last ? session.world(last) : null;
  const p = w ? wb.project(w) : null;
  if (!st || !p) return null;
  return (
    <output
      data-testid="stroke-shape"
      data-shape={st.shape ?? ''}
      className="w-panel pointer-events-none absolute rounded-full px-2.5 py-0.5 text-2xs font-semibold text-fg"
      style={{ left: p.x + 16, top: p.y - 30 }}
    >
      {st.shape ? (SHAPE_NAMES[st.shape] ?? st.shape) : 'Drawing…'}
    </output>
  );
}

/** The rubber band of a box selection: solid for window (L to R), dashed for crossing (R to L). */
function BoxBand({ box }: { box: NonNullable<UiState['box']> }) {
  return (
    <div
      data-testid="box-select"
      data-mode={box.mode}
      aria-hidden
      className={cn(
        'pointer-events-none absolute border border-accent bg-accent-soft',
        box.mode === 'crossing' && 'border-dashed',
      )}
      style={{
        left: Math.min(box.x0, box.x1),
        top: Math.min(box.y0, box.y1),
        width: Math.abs(box.x1 - box.x0),
        height: Math.abs(box.y1 - box.y0),
      }}
    />
  );
}

export function ViewportOverlays({ wb, touch }: { wb: Workbench; touch: boolean }) {
  const ui = useObservable(wb.ui);
  const doc = useDoc(wb);
  useObservable(wb.assemblyReady);
  const { part, assembly } = wb;
  const session = wb.sketch;
  // Edit-only overlays (sketch layer, toolbar, feature handles) follow the capability, so a layout
  // that cannot edit never shows them even if an edit were left open (ADR-101).
  const caps = useObservable(wb.capabilities);
  const sk = caps.editSketches ? ui.sketch : null;
  // Fetch the radial menu's chunk once the app is idle so a first flick is not lost to a download.
  useEffect(() => {
    if (!ui.ready) return;
    const t = setTimeout(() => {
      void loadRadial();
      prefetchWhichOneChooser();
    }, 1500);
    return () => clearTimeout(t);
  }, [ui.ready]);

  const editing =
    caps.editFeatures && ui.featureId
      ? part?.features.find((f) => f.id === ui.featureId)
      : undefined;
  const sketchFeature = sk ? part?.features.find((f) => f.id === sk.featureId) : undefined;
  const verb = touch ? 'Tap' : 'Click';
  const promptText = ui.section.picking
    ? `${verb} a flat face for the section plane`
    : ui.pushPull
      ? `Drag the arrow, or ${verb.toLowerCase()} the value to type it`
      : ui.measure?.active && !ui.measure.picks.length
        ? `${verb} faces, edges or points to measure`
        : (ui.prompt?.text ?? (ui.picking ? wb.pickPrompt() : null));
  // Phone: while the sheet shows a tool's tab, the tab is that tool's one home (Exit, Flip, the
  // instruction), so its floating chip stays hidden; with the sheet collapsed the chip shows.
  const phoneTab = wb.review && ui.sheetSnap !== 'peek' ? ui.sheetTab : null;
  const hideSectionChip = phoneTab === 'section';
  const hideMeasurePrompt =
    phoneTab === 'measure' && ui.measure?.active === true && !ui.section.picking && !ui.prompt;
  const shownPrompt = hideMeasurePrompt ? null : promptText;
  const refChoices = ui.picking ? wb.referenceChoices() : [];
  const progress = editing ? wb.pickProgress() : null;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-[1] select-none"
      data-testid="viewport-overlays"
    >
      {sk && session ? (
        <>
          <Suspense fallback={null}>
            <SketchLayer wb={wb} session={session} ui={sk} doc={doc} touch={touch} />
          </Suspense>
          <StrokeChip wb={wb} session={session} ui={sk} />
          {/* In the corner and over the dimensions: in the middle it lay on what it was cutting. */}
          <div className="absolute z-[3] flex flex-col items-start gap-2" style={TOP_LEFT}>
            {sk.solve ? (
              <SketchStatusChip
                status={sk.solve.status}
                dof={sk.solve.dof}
                empty={sketchFeature?.type === 'sketch' && sketchFeature.entities.length === 0}
                redundant={sk.solve.redundant.length}
                onRedundant={() => session.showRedundant(!sk.showRedundant)}
                className="pointer-events-auto"
                {...(sk.solve.conflicts.length && sk.conflictsDismissed
                  ? {
                      onClick: () =>
                        wb.ui.set((u) =>
                          u.sketch
                            ? { ...u, sketch: { ...u.sketch, conflictsDismissed: false } }
                            : u,
                        ),
                    }
                  : {})}
              />
            ) : null}
            <Suspense fallback={null}>
              <SketchEditPanels wb={wb} session={session} ui={sk} doc={doc} touch={touch} />
            </Suspense>
          </div>
          {sk.solve?.conflicts.length && !sk.conflictsDismissed ? (
            <div className="absolute top-20 right-3 z-[3]">
              <ConflictPanel
                conflicts={sk.solve.conflicts}
                constraintName={(id) => {
                  const f = part?.features.find((x) => x.id === sk.featureId);
                  const c =
                    f?.type === 'sketch' ? f.constraints.find((x) => x.id === id) : undefined;
                  return c && f?.type === 'sketch'
                    ? constraintLabel(c, new Namer(f.entities), sk.solve?.driven ?? {})
                    : id;
                }}
                onFix={(fix) => session.applyFix(fix)}
                entityName={(id) => {
                  const f = part?.features.find((x) => x.id === sk.featureId);
                  return f?.type === 'sketch' ? new Namer(f.entities).entity(id) : undefined;
                }}
                onHighlight={(ids) => session.highlight(ids)}
                onHighlightEntities={(ids) => {
                  wb.ui.set((u) =>
                    u.sketch ? { ...u, sketch: { ...u.sketch, highlightEntities: ids } } : u,
                  );
                  session.pushHighlights();
                }}
                onDismiss={() =>
                  wb.ui.set((u) =>
                    u.sketch ? { ...u, sketch: { ...u.sketch, conflictsDismissed: true } } : u,
                  )
                }
              />
            </div>
          ) : null}
        </>
      ) : null}

      {!sk && editing?.type === 'extrude' ? (
        <Suspense fallback={null}>
          <ExtrudeDepth
            wb={wb}
            f={(wb.config.effectiveFeature(editing.id) as ExtrudeFeature | undefined) ?? editing}
          />
        </Suspense>
      ) : null}
      {!sk && ui.measure ? <MeasureLabel wb={wb} /> : null}

      {ui.chooser ? (
        <WhichOneChooserLazy
          candidates={ui.chooser.hits.map((h, i) => {
            const c = candidateFor(doc, wb.regen.get()?.result, h, i);
            return assembly ? { ...c, label: assembly.labelOfHit(h) } : c;
          })}
          at={{ x: ui.chooser.x, y: ui.chooser.y }}
          size={touch ? 'touch' : 'md'}
          onHover={(id) => wb.previewChooser(id === null ? null : Number(id))}
          onPick={(id) =>
            void wb.choose(ui.chooser?.hits[Number(id)] ?? null, ui.chooser?.additive)
          }
          onDismiss={() => wb.patchUi({ chooser: null })}
        />
      ) : null}

      {ui.candidates ? (
        <WhichOneChooserLazy
          candidates={ui.candidates.names.map((name) => candidateForName(wb, doc, name))}
          at={{ x: ui.candidates.x, y: ui.candidates.y }}
          size={touch ? 'touch' : 'md'}
          onPick={(name) => void wb.chooseCandidate(name)}
          onHover={(name) => wb.previewCandidate(name)}
          onDismiss={() => void wb.chooseCandidate(null)}
        />
      ) : null}

      {/* Hidden while the library is open: the panel has its own close button and would cover it. */}
      {!sk && !ui.library ? (
        <div className="absolute" style={TOP_LEFT}>
          <button
            type="button"
            onClick={() => wb.toggleLibrary()}
            aria-pressed={ui.library}
            data-testid="library-button"
            className={cn(
              'w-panel pointer-events-auto inline-flex items-center gap-2 rounded-full px-3.5 text-ui font-medium text-fg hover:text-accent-text',
              touch ? 'h-11 px-4' : 'h-9',
            )}
          >
            <Library className="size-3.5" aria-hidden />
            Library
          </button>
        </div>
      ) : null}

      {ui.library ? (
        <Suspense fallback={null}>
          <LibraryPanel wb={wb} />
        </Suspense>
      ) : ui.welcome && !sk ? (
        <Suspense fallback={null}>
          <Welcome wb={wb} />
        </Suspense>
      ) : (
        <KernelLoading wb={wb} hasGeometry={(part?.features.length ?? 0) > 0} />
      )}

      {ui.project && !sk ? (
        <Suspense fallback={null}>
          <ProjectPanel wb={wb} />
        </Suspense>
      ) : null}

      {ui.box ? <BoxBand box={ui.box} /> : null}
      {ui.settings ? (
        <Suspense fallback={null}>
          <SettingsPanel wb={wb} touch={touch} />
        </Suspense>
      ) : null}
      {ui.radial ? (
        <Suspense fallback={null}>
          <RadialLayer wb={wb} />
        </Suspense>
      ) : null}
      {ui.ready ? (
        <Suspense fallback={null}>
          <ShortcutOverlayLayer wb={wb} />
        </Suspense>
      ) : null}

      {/*
        One column for everything that floats at the bottom centre, nearest the sheet first: the
        sketch toolbar or the prompt, then the section chip, then a toast. They stack, so they can
        never intersect; `--chrome-bottom` keeps the column above the sheet or the command bar.
      */}
      <div
        data-testid="overlay-stack"
        // The free part of the view: between the panels that lie over it, never under them.
        className="absolute right-[calc(var(--cover-right,0px)+0.75rem)] left-[calc(var(--cover-left,0px)+0.75rem)] flex flex-col-reverse items-center gap-2"
        style={ABOVE_BOTTOM}
      >
        {sk && session ? (
          // The toolbar wraps at half the window, or at the free part of the view if that is less.
          <div className="@container flex w-full max-w-[min(100%,max(50vw,40rem))] justify-center">
            <Suspense fallback={null}>
              <SketchToolbarPane wb={wb} session={session} sk={sk} touch={touch} />
            </Suspense>
          </div>
        ) : null}
        {!sk && shownPrompt ? (
          <div className="flex w-max max-w-full flex-col items-center gap-2" data-testid="prompt">
            {ui.prompt?.tool === 'sketch' ? <PlaneChooser wb={wb} doc={doc} /> : null}
            {refChoices.length ? (
              <ReferenceChooser choices={refChoices} touch={touch} onPick={(r) => wb.pickRef(r)} />
            ) : null}
            <PromptChip
              {...(progress?.count
                ? {
                    count: progress.count,
                    // A keyboard has Enter for it, and the inspector beside the view its own Done.
                    ...(touch
                      ? {
                          onDone: () => wb.advancePicking(),
                          doneLabel: progress.more ? 'Next' : 'Done',
                        }
                      : {}),
                  }
                : {})}
              size={touch ? 'touch' : 'md'}
              onCancel={() => wb.cancel()}
            >
              {shownPrompt}
            </PromptChip>
          </div>
        ) : null}
        {assembly && !ui.section.picking ? (
          <Suspense fallback={null}>
            <AssemblyOverlay wb={wb} session={assembly} touch={touch} />
          </Suspense>
        ) : null}
        {ui.section.enabled && !ui.section.picking && !hideSectionChip ? (
          <div data-testid="section-chip-slot">
            <SectionChip
              size={touch ? 'touch' : 'md'}
              editing={ui.section.open}
              flipped={ui.section.flipped}
              onExit={() => wb.exitSection()}
              onFlip={() => wb.flipSection()}
              onEdit={() => (ui.section.open ? wb.closeSection() : wb.openSection())}
            />
          </div>
        ) : null}
        {sk || assembly ? null : <LastGood wb={wb} touch={touch} />}
        <MotionReconnectChip wb={wb} touch={touch} />
        {ui.toast ? (
          <output
            key={ui.toast.id}
            data-testid="toast"
            data-tone={ui.toast.tone}
            className={cn(
              'w-panel block max-w-[min(560px,100%)] rounded-[14px] px-4 py-2 text-center text-ui font-medium',
              ui.toast.tone === 'error' ? 'text-danger-text' : 'text-fg',
            )}
          >
            {ui.toast.text}
            {ui.toast.action ? (
              <button
                type="button"
                data-testid="toast-action"
                onClick={() => {
                  ui.toast?.action?.run();
                  wb.dismissToast();
                }}
                className={cn(
                  'pointer-events-auto ml-3 rounded-control bg-surface-2 px-2.5 font-medium text-accent-text shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-accent',
                  touch ? 'min-h-11' : 'h-7',
                )}
              >
                {ui.toast.action.label}
              </button>
            ) : null}
          </output>
        ) : null}
      </div>
      <span className="sr-only" aria-live="polite">
        {editing ? `Editing ${editing.name}` : ''}
        {sk ? ' Sketch mode' : ''}
      </span>
    </div>
  );
}
