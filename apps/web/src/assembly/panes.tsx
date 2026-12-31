/**
 * An open assembly's panels (M6 6.3): its tree, the inspector's content and what floats over the
 * view. One lazy chunk with `@wren-cad/ui/assembly`; the session itself is `wb.assembly`.
 */

import type { DeviceCapabilities, Id, MateType, NamedDimension } from '@wren-cad/contracts';
import { generatedAssemblyNumber, instanceSource } from '@wren-cad/document';
import { Button, cn, PromptChip, type SectionPanelProps } from '@wren-cad/ui';
import {
  AssemblyOverview,
  AssemblyTree,
  type ExplodeDirection,
  ExplodePanel,
  type FreeValue,
  InsertPanel,
  InstanceInspector,
  InstancesInspector,
  MateInspector,
  PartsListPanel,
  RepeatPanel,
} from '@wren-cad/ui/assembly';
import { lazy, type ReactNode, Suspense } from 'react';
import { useObservable } from '../app/observable';
import type { Workbench } from '../app/workbench';
import { DocumentSection, DrawingsSection, useDoc } from '../ui/Inspector';
import { ASSEMBLY_ORIGIN, type AssemblySession } from './session';
import {
  attentionCount,
  explodeSteps,
  freedomText,
  insertSources,
  lengthText,
  massProps,
  mateNote,
  mateState,
  matesOf,
  mateValues,
  partsListItems,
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

/**
 * The components and mates. A phone has no inspector: what it would say about the assembly comes
 * below them, about what is selected above them, and a list or a view that is open instead of them.
 */
export function TreePane(props: PaneProps) {
  const { tool, selected, mateId } = useObservable(props.session.view);
  if (props.caps.layout !== 'review') return <Tree {...props} />;
  if (tool?.kind === 'partsList' || tool?.kind === 'explode') return <Details {...props} />;
  const picked = selected.length > 0 || mateId !== null;
  return (
    <>
      {picked ? <Details {...props} /> : null}
      <Tree {...props} />
      {picked ? null : <Details {...props} />}
    </>
  );
}

function Tree({ wb, session, caps }: PaneProps) {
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
              onDuplicate: (ids: readonly Id[]) => s.duplicate(ids),
              canRepeat: (id: Id) => s.repeater.mateOf(id) !== null,
              onRepeat: (id: Id) => s.repeater.start(id),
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

/** Right panel: the section view, or else the assembly with the drawings and the document. */
export function InspectorPane({ section, ...props }: PaneProps & { section?: SectionPanelProps }) {
  const { wb, caps } = props;
  const ui = useObservable(wb.ui);
  const touch = caps.density === 'touch';
  if (ui.section.open && section) {
    return (
      <Suspense fallback={null}>
        <SectionView section={section} onDone={() => wb.closeSection()} touch={touch} />
      </Suspense>
    );
  }
  return (
    <Details {...props}>
      <Suspense fallback={null}>
        <DrawingsSection wb={wb} touch={touch} reviewOnly={!caps.editDrawings} />
      </Suspense>
      <DocumentSection wb={wb} />
    </Details>
  );
}

/**
 * The tool in progress, or else what is selected, or else the assembly itself with `children`
 * after it.
 */
function Details({ wb, session: s, caps, children }: PaneProps & { children?: ReactNode }) {
  const doc = useDoc(wb);
  const { tool, selected, mateId } = useObservable(s.view);
  const { assembly } = s;
  if (!assembly) return null;
  const size = caps.density === 'touch' ? 'touch' : 'md';
  const can = caps.editFeatures;
  const evaluate = evaluator(wb);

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
  if (tool?.kind === 'partsList') {
    const nested = assembly.instances.some((i) => i.of.kind === 'assembly');
    return (
      <PartsListPanel
        rows={partsListItems(s)}
        selected={tool.row}
        onSelect={(row) => s.pickRow(row)}
        onHover={(row) => s.hoverRow(row)}
        {...(nested
          ? { level: { value: tool.level, onChange: (level) => s.setPartsLevel(level) } }
          : {})}
        {...massProps(s.weight())}
        onExport={() => s.savePartsList()}
        onDone={() => s.leaveTool()}
        size={size}
      />
    );
  }
  if (tool?.kind === 'explode') {
    const { exploded } = s;
    return (
      <ExplodePanel
        key={tool.viewId}
        name={exploded.view?.name ?? 'New exploded view'}
        amount={tool.amount}
        onAmount={(amount) => exploded.setAmount(amount)}
        steps={explodeSteps(s)}
        onSelect={(id) => {
          const step = exploded.view?.steps.find((x) => x.id === id);
          if (step) s.select(step.instances);
        }}
        onDone={() => s.leaveTool()}
        evaluate={evaluate}
        size={size}
        {...(can
          ? {
              edit: {
                onRename: (name: string) => exploded.rename(name),
                onDirection: (id: Id, d: ExplodeDirection) => exploded.setDirection(id, d),
                onDistance: (id: Id, expr: string) => exploded.setDistance(id, expr),
                onRemove: (id: Id) => exploded.removeStep(id),
                onDelete: () => exploded.remove(),
              },
            }
          : {})}
      />
    );
  }
  if (tool?.kind === 'repeat') {
    const { repeater } = s;
    return (
      <RepeatPanel
        name={s.instance(tool.instanceId)?.name ?? ''}
        target={repeater.target}
        holes={repeater.spots().map(({ name, label, near }) => ({
          id: name,
          label,
          near,
          on: tool.on.includes(name),
        }))}
        onToggle={(name) => repeater.toggle(name)}
        onAll={(on) => repeater.setAll(on)}
        onPlace={() => repeater.place()}
        onCancel={() => s.cancel()}
        size={size}
      />
    );
  }
  const mate = s.mate(mateId);
  if (mate) {
    const { state, message, cause } = mateState(s, mate);
    const note = state === 'ok' ? mateNote(s, mate) : null;
    return (
      <MateInspector
        key={mate.id}
        name={mate.name}
        type={mate.type}
        suppressed={mate.suppressed === true}
        state={state}
        {...(message ? { message } : {})}
        {...(cause ? { cause } : {})}
        onOpenFeature={(id) => s.openFeature(id)}
        a={s.labelOf(mate.a)}
        b={s.labelOf(mate.b)}
        {...mateValues(s, mate)}
        {...(note ? { note } : {})}
        unit={doc.units.length}
        picking={tool?.kind === 'repick' && tool.mateId === mate.id ? tool.side : null}
        {...(s.isMaking(mate.id)
          ? { making: { onDone: () => s.keepNew(), onCancel: () => s.cancel() } }
          : {})}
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
        {...massProps(s.weight(selected))}
        size={size}
        {...(can
          ? {
              edit: {
                onFixed: (fixed: boolean) => s.updateInstance(selected, { fixed }),
                onDuplicate: () => s.duplicate(selected),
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
    const { state, message, cause } = s.status(one.id);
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
        {...(cause ? { cause } : {})}
        onOpenFeature={(id) => s.openFeature(id)}
        position={[x, y, z]}
        unit={unit}
        fixed={one.fixed === true}
        {...(freedom ? { freedom } : {})}
        {...(configs.length > 0
          ? { configurations: { options: configs, value: one.configurationId ?? null } }
          : {})}
        mates={matesOf(s, one.id)}
        {...massProps(s.weight([one.id]))}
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
                onDuplicate: () => s.duplicate([one.id]),
                ...(s.repeater.mateOf(one.id) ? { onRepeat: () => s.repeater.start(one.id) } : {}),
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
        {...massProps(s.weight())}
        {...(assembly.instances.length > 0
          ? {
              properties: {
                partNumber: assembly.properties?.partNumber ?? '',
                description: assembly.properties?.description ?? '',
                generatedPartNumber: generatedAssemblyNumber(doc, assembly.id),
                ...(can
                  ? {
                      onChange: (p: { partNumber?: string; description?: string }) =>
                        s.setProperties(p),
                    }
                  : {}),
              },
            }
          : {})}
        onPartsList={() => s.startTool('partsList')}
        explodedViews={assembly.explodedViews ?? []}
        onOpenView={(id) => s.openView(id)}
        {...(can ? { onNewView: () => s.openView() } : {})}
        size={size}
        {...(s.shapes.all().some((x) => x.state === 'failed')
          ? { onRetry: () => s.shapes.retry() }
          : {})}
        {...(can
          ? { onInsert: () => s.startTool('insert'), onFasten: () => s.startTool('fasten') }
          : {})}
      />
      {children}
    </>
  );
}

/** Over the view: what the tool wants next, and which part is being built. */
export function OverlayPane({ wb, session, touch }: Omit<PaneProps, 'caps'> & { touch: boolean }) {
  const { tool, making } = useObservable(session.view);
  const pulling = useObservable(session.exploded.pulling);
  const prompt = pulling ?? session.prompt();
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
          <PromptChip
            size={touch ? 'touch' : 'md'}
            {...(making && !tool ? { onDone: () => session.keepNew() } : {})}
            onCancel={() => wb.cancel()}
          >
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
