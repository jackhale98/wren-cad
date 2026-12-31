import * as RTabs from '@radix-ui/react-tabs';
import type { DeviceCapabilities, DeviceTier } from '@wren-cad/contracts';
import { ArrowLeft, ChevronDown, ChevronUp, PanelRight, Redo2, Undo2 } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { cn, IconButton } from '../components/primitives';
import { DRAWING_DOCK_MIN_WIDTH } from '../logic/dock';
import { SheetTabs, type SheetTabsProps } from './SheetTabs';

export interface DrawingPanelDef {
  id: string;
  label: string;
  /** A count or short text on the tab (attention items). */
  badge?: string | number;
  /** `danger` colours the badge. */
  tone?: 'danger';
  content: ReactNode;
}

export interface DrawingShellProps {
  /** Reporting only (`data-tier`). */
  tier: DeviceTier;
  /** `review`: the sheet to review with a bottom panel and no editing tools. */
  layout: DeviceCapabilities['layout'];
  density: DeviceCapabilities['density'];
  title: string;
  /** Return to the model. */
  onBack(): void;
  backLabel?: string;
  sheets: readonly { id: string; name: string }[];
  sheetId: string | null;
  onSheet(id: string): void;
  /** Sheet editing on the tabs (desktop, tablet); absent on the phone, which only switches. */
  sheetEdit?: SheetTabsProps['edit'];
  /** The tab a dragged view would move to. */
  dropSheet?: string | null;
  /** Undo and redo: both always there, so neither takes the other's place. */
  history?: {
    canUndo: boolean;
    canRedo: boolean;
    undo(): void;
    redo(): void;
    /** The step each would take ("Move view"), for its tooltip. */
    undoStep?: string | undefined;
    redoStep?: string | undefined;
  };
  /** Right of the title: configuration badge, kernel notice, export. */
  actions?: ReactNode;
  /** The drawing tools (absent on the phone, which reviews). */
  tools?: ReactNode;
  canvas: ReactNode;
  /** Over the canvas, bottom centre: the prompt chip, the toast. */
  overlay?: ReactNode;
  panels: readonly DrawingPanelDef[];
  panel: string;
  onPanel(id: string): void;
  /** A line under the top bar. */
  notice?: ReactNode;
}

const trigger =
  'relative flex h-9 shrink-0 items-center gap-1.5 rounded-control px-3 text-ui font-medium text-fg-muted outline-none transition-colors duration-fast hover:text-fg focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent)] data-[state=active]:bg-surface data-[state=active]:text-fg data-[state=active]:shadow-[0_1px_2px_rgb(15_23_42/0.14)]';

function Tabs({
  panels,
  panel,
  onPanel,
  touch,
}: Pick<DrawingShellProps, 'panels' | 'panel' | 'onPanel'> & { touch?: boolean }) {
  const active = panels.find((p) => p.id === panel) ?? panels[0];
  return (
    <RTabs.Root value={active?.id} onValueChange={onPanel} className="flex min-h-0 flex-1 flex-col">
      <RTabs.List
        aria-label="Drawing panels"
        className="m-2 flex shrink-0 flex-wrap gap-0.5 rounded-[10px] bg-surface-2 p-0.5"
      >
        {panels.map((p) => (
          <RTabs.Trigger
            key={p.id}
            value={p.id}
            data-panel={p.id}
            className={cn(trigger, touch && 'h-11')}
          >
            {p.label}
            {p.badge !== undefined && p.badge !== 0 ? (
              <span
                className={cn(
                  'tnum rounded-full px-1.5 text-2xs',
                  p.tone === 'danger' ? 'bg-danger text-white' : 'bg-surface-3 text-fg-muted',
                )}
              >
                {p.badge}
              </span>
            ) : null}
          </RTabs.Trigger>
        ))}
      </RTabs.List>
      {panels.map((p) => (
        <RTabs.Content
          key={p.id}
          value={p.id}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none"
        >
          {p.id === active?.id ? p.content : null}
        </RTabs.Content>
      ))}
    </RTabs.Root>
  );
}

/** True while the window is too narrow to dock the drawing's side panel beside the sheet. */
function useNarrow(active: boolean): boolean {
  const [narrow, setNarrow] = useState(() => globalThis.innerWidth < DRAWING_DOCK_MIN_WIDTH);
  useEffect(() => {
    if (!active) return;
    const on = () => setNarrow(window.innerWidth < DRAWING_DOCK_MIN_WIDTH);
    on();
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [active]);
  return active && narrow;
}

/**
 * The drawing route's chrome. Desktop and tablet (touch density, ADR-099): tool rail, sheet, side
 * panel; on a narrow tablet the side panel overlays the sheet, one tap away. Phone: the sheet to
 * review, with a bottom panel and no editing tools. Nothing here is modal.
 */
export function DrawingShell(p: DrawingShellProps) {
  const [open, setOpen] = useState(false);
  const touch = p.density === 'touch';
  const sideOverlay = useNarrow(p.layout === 'full');
  const [sideOpen, setSideOpen] = useState(false);
  const topBar = (
    <header
      data-testid="drawing-top-bar"
      className="flex h-14 shrink-0 items-center gap-1.5 border-b border-border bg-surface px-2"
    >
      <IconButton
        label={p.backLabel ?? 'Back to the model'}
        icon={<ArrowLeft className="size-5" />}
        size={touch ? 'touch' : 'md'}
        onClick={p.onBack}
        data-testid="drawing-back"
      />
      <h1
        className="min-w-0 max-w-[26ch] truncate text-[15px] font-semibold tracking-tight"
        data-testid="drawing-title"
      >
        {p.title}
      </h1>
      <div className="flex-1" />
      {p.history ? (
        <>
          <IconButton
            label="Undo"
            tip={p.history.undoStep ? `Undo: ${p.history.undoStep}` : undefined}
            icon={<Undo2 className="size-5" />}
            size={touch ? 'touch' : 'md'}
            disabled={!p.history.canUndo}
            onClick={p.history.undo}
            data-testid="drawing-undo"
          />
          <IconButton
            label="Redo"
            tip={p.history.redoStep ? `Redo: ${p.history.redoStep}` : undefined}
            icon={<Redo2 className="size-5" />}
            size={touch ? 'touch' : 'md'}
            disabled={!p.history.canRedo}
            onClick={p.history.redo}
            data-testid="drawing-redo"
          />
        </>
      ) : null}
      {p.actions}
      {sideOverlay ? (
        <IconButton
          label="Drawing panels"
          icon={<PanelRight className="size-5" />}
          size={touch ? 'touch' : 'md'}
          pressed={sideOpen}
          onClick={() => setSideOpen((o) => !o)}
          data-testid="drawing-side-toggle"
        />
      ) : null}
    </header>
  );

  // The sheet tabs run along the sheet's bottom edge on every tier (ADR-094).
  const tabs =
    p.sheets.length > 0 ? (
      <SheetTabs
        sheets={p.sheets}
        current={p.sheetId}
        onSelect={p.onSheet}
        {...(p.sheetEdit ? { edit: p.sheetEdit } : {})}
        {...(p.dropSheet !== undefined ? { dropTarget: p.dropSheet } : {})}
        size={touch ? 'touch' : 'md'}
      />
    ) : null;

  if (p.layout === 'full') {
    return (
      <div
        className="flex h-full min-h-0 flex-col bg-bg text-fg"
        data-testid="drawing-shell"
        data-tier={p.tier}
      >
        {topBar}
        {p.notice}
        <div className="relative flex min-h-0 flex-1">
          {p.tools ? (
            <div className="w-14 shrink-0 border-r border-border bg-surface">{p.tools}</div>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col">
            <main className="relative min-h-0 min-w-0 flex-1" data-testid="drawing-canvas">
              {p.canvas}
              {p.overlay}
            </main>
            {tabs}
          </div>
          {sideOverlay && sideOpen ? (
            <div
              data-testid="drawing-side-scrim"
              aria-hidden="true"
              onPointerDown={(e) => {
                e.preventDefault();
                setSideOpen(false);
              }}
              className="absolute inset-0 z-[calc(var(--z-panel)-1)]"
            />
          ) : null}
          <aside
            aria-label="Drawing panels"
            inert={sideOverlay && !sideOpen}
            className={cn(
              'flex w-[22rem] shrink-0 flex-col border-l border-border bg-surface',
              sideOverlay &&
                'absolute top-0 right-0 bottom-0 z-[var(--z-panel)] max-w-[calc(100%-1rem)] shadow-float',
              sideOverlay && !sideOpen && 'hidden',
            )}
            data-testid="drawing-side"
            data-overlay={sideOverlay || undefined}
          >
            <Tabs panels={p.panels} panel={p.panel} onPanel={p.onPanel} touch={touch} />
          </aside>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-bg text-fg"
      data-testid="drawing-shell"
      data-tier={p.tier}
    >
      {topBar}
      {p.notice}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <main className="relative min-h-0 flex-1" data-testid="drawing-canvas">
          {p.canvas}
          {p.tools ? (
            <div className="absolute top-3 left-3 max-w-[calc(100%-1.5rem)] overflow-x-auto rounded-panel bg-surface/95 shadow-pop backdrop-blur">
              {p.tools}
            </div>
          ) : null}
          {p.overlay}
        </main>
        {tabs}
        <section
          aria-label="Drawing panels"
          data-testid="drawing-sheet-panel"
          data-open={open}
          className={cn(
            'flex shrink-0 flex-col border-t border-border bg-surface transition-[height] duration-fast',
            open ? 'h-[55%]' : 'h-12',
          )}
        >
          <button
            type="button"
            aria-expanded={open}
            aria-controls="drawing-panel-body"
            onClick={() => setOpen((o) => !o)}
            data-testid="drawing-panel-toggle"
            className="flex h-12 shrink-0 items-center justify-center gap-2 text-ui font-medium text-fg-muted"
          >
            {open ? <ChevronDown className="size-5" /> : <ChevronUp className="size-5" />}
            {open ? 'Hide panels' : (p.panels.find((x) => x.id === p.panel)?.label ?? 'Panels')}
          </button>
          <div id="drawing-panel-body" hidden={!open} className="flex min-h-0 flex-1 flex-col">
            {open ? <Tabs panels={p.panels} panel={p.panel} onPanel={p.onPanel} touch /> : null}
          </div>
        </section>
      </div>
    </div>
  );
}
