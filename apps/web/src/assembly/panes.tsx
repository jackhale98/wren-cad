/**
 * An open assembly's panels (M6 6.3): its tree, the inspector's content and what floats over the
 * view. One lazy chunk with `@wren-cad/ui/assembly`; the session itself is `wb.assembly`.
 */

import type { DeviceCapabilities, Id, MateType, NamedDimension } from '@wren-cad/contracts';
import { instanceSource } from '@wren-cad/document';
import { Button, cn, PromptChip, type SectionPanelProps } from '@wren-cad/ui';
import {
  AssemblyOverview,
  AssemblyTree,
  type FreeValue,
  InsertPanel,
  InstanceInspector,
  InstancesInspector,
  MateInspector,
} from '@wren-cad/ui/assembly';
import { lazy, Suspense } from 'react';
import { useObservable } from '../app/observable';
import type { Workbench } from '../app/workbench';
import { DocumentSection, DrawingsSection, useDoc } from '../ui/Inspector';
import { ASSEMBLY_ORIGIN, type AssemblySession } from './session';
import {
  attentionCount,
  freedomText,
  insertSources,
  lengthText,
  mateNote,
  mateState,
  matesOf,
  mateValues,
  treeInstances,
  treeMates,
} from './view-model';

const SectionView = lazy(() =>
  import('../ui/InspectPanels').then((m) => ({ default: m.SectionView })),
);

export interface PaneProps {
  wb: Workbench;
  session: AssemblySession;
  caps: DeviceCapabilities;
}

const evaluator =
  (wb: Workbench) => (expr: string, dimension: Extract<NamedDimension, 'length' | 'angle'>) =>
    wb.evaluate(expr, dimension);

export function TreePane({ wb, session, caps }: PaneProps) {
  const doc = useDoc(wb);
  const view = useObservable(session.view);
  const s = session;
  return (
    <AssemblyTree
      instances={treeInstances(s, doc)}
      mates={treeMates(s)}
      selected={view.selected}
      mateId={view.mateId}
      hover={view.hover}
      size={caps.density === 'touch' ? 'touch' : 'md'}
      onSelect={(ids) => s.select(ids)}
      onSelectMate={(id) => s.selectMate(id)}
      onHover={(id) => s.setHover(id)}
      onOpen={(id) => s.openSource(id)}
      {...(caps.editFeatures
        ? {
            edit: {
              onRename: (id: Id, name: string) => s.rename(id, name),
              onFixed: (ids: readonly Id[], fixed: boolean) => s.updateInstance(ids, { fixed }),
              onHidden: (ids: readonly Id[], hidden: boolean) => s.updateInstance(ids, { hidden }),
              onSuppressed: (ids: readonly Id[], suppressed: boolean) =>
                s.updateInstance(ids, { suppressed }),
              onDelete: (ids: readonly Id[]) => s.remove(ids),
              onRenameMate: (id: Id, name: string) => s.renameMate(id, name),
              onFlipMate: (id: Id) => s.flipMate(id),
              onSuppressMate: (id: Id, on: boolean) => s.suppressMate(id, on),
              onDeleteMate: (id: Id) => s.removeMates([id]),
            },
          }
        : {})}
    />
  );
}

/** Right panel: the tool in progress, then the selection, then the assembly itself. */
export function InspectorPane({
  wb,
  session: s,
  caps,
  section,
}: PaneProps & { section?: SectionPanelProps }) {
  const doc = useDoc(wb);
  const ui = useObservable(wb.ui);
  const { tool, selected, mateId } = useObservable(s.view);
  const { assembly } = s;
  if (!assembly) return null;
  const size = caps.density === 'touch' ? 'touch' : 'md';
  const can = caps.editFeatures;
  const evaluate = evaluator(wb);

  if (ui.section.open && section) {
    return (
      <Suspense fallback={null}>
        <SectionView section={section} onDone={() => wb.closeSection()} touch={size === 'touch'} />
      </Suspense>
    );
  }
  if (tool?.kind === 'insert') {
    return (
      <InsertPanel
        sources={insertSources(doc, assembly)}
        onInsert={({ kind, id }) =>
          void s.insert(kind === 'part' ? { kind, partId: id } : { kind, assemblyId: id })
        }
        onDone={() => s.cancel()}
        size={size}
      />
    );
  }
  const mate = s.mate(mateId);
  if (mate) {
    const { state, message } = mateState(s, mate);
    const note = state === 'ok' ? mateNote(s, mate) : null;
    return (
      <MateInspector
        key={mate.id}
        name={mate.name}
        type={mate.type}
        suppressed={mate.suppressed === true}
        state={state}
        {...(message ? { message } : {})}
        a={s.labelOf(mate.a)}
        b={s.labelOf(mate.b)}
        {...mateValues(s, mate)}
        {...(note ? { note } : {})}
        unit={doc.units.length}
        picking={tool?.kind === 'repick' && tool.mateId === mate.id ? tool.side : null}
        evaluate={evaluate}
        size={size}
        {...(can
          ? {
              edit: {
                onType: (type: MateType) => s.setMateType(mate.id, type),
                onDrive: (key: FreeValue, expr: string) => {
                  const r = wb.evaluate(expr, key === 'angle' ? 'angle' : 'length');
                  if (r.ok) s.drive(mate.id, key, r.value);
                },
                onFlip: () => s.flipMate(mate.id),
                onDistance: (v: string) => s.setOffset(mate.id, 'distance', v),
                onAngle: (v: string) => s.setOffset(mate.id, 'angle', v),
                onRepick: (side: 'a' | 'b') =>
                  tool?.kind === 'repick' && tool.side === side
                    ? s.endTool()
                    : s.repick(mate.id, side),
                onSuppressed: (on: boolean) => s.suppressMate(mate.id, on),
                onDelete: () => s.removeMates([mate.id]),
              },
            }
          : {})}
      />
    );
  }
  if (selected.length > 1) {
    return (
      <InstancesInspector
        count={selected.length}
        allFixed={selected.every((id) => s.instance(id)?.fixed === true)}
        size={size}
        {...(can
          ? {
              edit: {
                onFixed: (fixed: boolean) => s.updateInstance(selected, { fixed }),
                onHide: () => s.updateInstance(selected, { hidden: true }),
                onDelete: () => s.remove(selected),
              },
            }
          : {})}
      />
    );
  }
  const one = s.instance(selected[0]);
  if (one) {
    const source = instanceSource(doc, one.of);
    const { state, message } = s.status(one.id);
    const at = s.solved.frames.get(one.id) ?? one.placement;
    const unit = doc.units.length;
    const [x, y, z] = at.origin.map((mm) => lengthText(mm, unit)) as [string, string, string];
    const part = one.of.kind === 'part' && source && 'features' in source ? source : null;
    const configs = part?.configurations ?? [];
    const held = s.heldBy(one.id);
    const free = one.fixed ? null : s.solved.freedomOf(one.id);
    const freedom = free && freedomText(free);
    return (
      <InstanceInspector
        key={one.id}
        name={one.name}
        kind={one.of.kind}
        source={source?.name ?? 'Not in this project'}
        state={state}
        {...(message ? { message } : {})}
        position={[x, y, z]}
        unit={unit}
        fixed={one.fixed === true}
        {...(freedom ? { freedom } : {})}
        {...(configs.length > 0
          ? { configurations: { options: configs, value: one.configurationId ?? null } }
          : {})}
        mates={matesOf(s, one.id)}
        onOpen={() => s.openSource(one.id)}
        onSelectMate={(id) => s.selectMate(id)}
        evaluate={evaluate}
        size={size}
        {...(can
          ? {
              edit: {
                onFixed: (fixed: boolean) => s.updateInstance([one.id], { fixed }),
                onMove: (axis: 0 | 1 | 2, expr: string) => {
                  const r = wb.evaluate(expr, 'length');
                  if (r.ok) s.moveTo(one.id, axis, r.value);
                },
                onTurn: (axis: 0 | 1 | 2, expr: string) => {
                  const r = wb.evaluate(expr, 'angle');
                  if (r.ok) s.turn(one.id, axis, r.value);
                },
                onConfiguration: (id: Id | null) =>
                  s.updateInstance([one.id], { configurationId: id ?? undefined }),
                onDelete: () => s.remove([one.id]),
                ...(held === null ? {} : { held }),
              },
            }
          : {})}
      />
    );
  }
  return (
    <>
      <AssemblyOverview
        name={assembly.name}
        components={assembly.instances.length}
        mates={assembly.mates.length}
        {...(s.solved.freedom === null ? {} : { freedom: s.solved.freedom })}
        attention={attentionCount(s, doc)}
        building={s.building()}
        size={size}
        {...(s.shapes.all().some((x) => x.state === 'failed')
          ? { onRetry: () => s.shapes.retry() }
          : {})}
        {...(can
          ? { onInsert: () => s.startTool('insert'), onFasten: () => s.startTool('fasten') }
          : {})}
      />
      {doc.drawings.length > 0 ? (
        <Suspense fallback={null}>
          <DrawingsSection wb={wb} touch={size === 'touch'} reviewOnly={!caps.editDrawings} />
        </Suspense>
      ) : null}
      <DocumentSection wb={wb} />
    </>
  );
}

/** Over the view: what the tool wants next, and which part is being built. */
export function OverlayPane({ wb, session, touch }: Omit<PaneProps, 'caps'> & { touch: boolean }) {
  const { tool } = useObservable(session.view);
  const prompt = session.prompt();
  const building = session.building();
  // A second side can be the assembly itself, which nothing in the view stands for.
  const origin = tool?.kind === 'repick' || (tool?.kind === 'mate' && tool.first !== null);
  return (
    <>
      {prompt ? (
        <div className="flex w-max max-w-full flex-col items-center gap-2" data-testid="prompt">
          {origin ? (
            <Button
              variant="secondary"
              size={touch ? 'touch' : 'md'}
              className="w-panel pointer-events-auto"
              data-testid="pick-origin"
              onClick={() => session.takeSide(ASSEMBLY_ORIGIN)}
            >
              The assembly’s origin
            </Button>
          ) : null}
          <PromptChip size={touch ? 'touch' : 'md'} onCancel={() => wb.cancel()}>
            {prompt}
          </PromptChip>
        </div>
      ) : null}
      {building ? (
        <output
          data-testid="assembly-building"
          className={cn(
            'w-panel inline-flex items-center rounded-full px-3.5 text-ui text-fg-muted',
            touch ? 'min-h-11' : 'min-h-9',
          )}
        >
          Building {building}…
        </output>
      ) : null}
    </>
  );
}
