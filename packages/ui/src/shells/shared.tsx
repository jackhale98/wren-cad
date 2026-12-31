import type { DeviceTier, RuntimeDiagnostics } from '@wren-cad/contracts';
import { Download, Grid3x3, Moon, Redo2, Sun, Undo2 } from 'lucide-react';
import { LazyMotion } from 'motion/react';
import {
  type ComponentType,
  type CSSProperties,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { BirdMark } from '../brand/Bird';
import type { PaletteCommand } from '../components/CommandPalette';
import { type ParamLinks, ParamLinksContext, ParamNamesContext } from '../components/paramNames';
import { Button, cn, IconButton, TooltipProvider } from '../components/primitives';
import { toolHint, toolSets } from '../components/tools';
import { ExportMenu } from '../export/ExportMenu';
import type { FeatureTreeProps } from '../features/FeatureTree';
import { defaultFormatValue } from '../format';
import { detectPlatform } from '../input/keymap';
import type { ParamInfo } from '../logic/paramLinks';
import type { SheetSnap } from '../logic/sheet';
import type { ParamsTableProps } from '../params/ParamsTable';
import { type ThemeControl, useTheme } from '../theme';
import { TutorialCoach } from '../tutorial/TutorialLazy';
import type { KernelMemory, ShellProps } from './types';

// The palette (Dialog + focus scope + scroll lock) is only fetched the first time it is opened.
const CommandPalette = lazy(() =>
  import('../components/CommandPalette').then((mod) => ({ default: mod.CommandPalette })),
);

// The params table (and the expression field it carries) is only fetched when a Params tab opens.
const ParamsTableLazy = lazy(() =>
  import('../params/ParamsTable').then((mod) => ({ default: mod.ParamsTable })),
);

/** Code-split `ParamsTable` for the shells' Params tabs and sheets. */
export function ParamsPanel(props: ParamsTableProps) {
  return (
    <Suspense
      fallback={<p className="p-6 text-center text-ui text-fg-muted">Loading parameters…</p>}
    >
      <ParamsTableLazy {...props} />
    </Suspense>
  );
}

// The feature tree (folders, drag, prompts, menus) is a chunk of its own: it is fetched as the
// shell mounts, not counted in the initial route (PLAN §10).
const FeatureTreeLazy = lazy(() =>
  import('../features/FeatureTree').then((mod) => ({ default: mod.FeatureTree })),
);

/** Code-split `FeatureTree` for the desktop panel and the tablet sheet. */
export function TreePanel(props: FeatureTreeProps) {
  return (
    <Suspense fallback={<p className="p-6 text-center text-ui text-fg-muted">Loading features…</p>}>
      <FeatureTreeLazy {...props} />
    </Suspense>
  );
}

const loadMotionFeatures = () => import('../motionFeatures').then((mod) => mod.default);

export interface ShellCore {
  theme: ThemeControl;
  openPalette(): void;
}

export const modKey = () => (detectPlatform() === 'mac' ? '⌘' : 'Ctrl');

/**
 * Common root for all shells: root test-id/tier attributes, tooltip + motion providers, theme
 * state, the global ⌘K / Ctrl+K command palette.
 */
export function ShellRoot({
  tier,
  props,
  className,
  extraCommands,
  viewer = false,
  children,
}: {
  tier: DeviceTier;
  props: ShellProps;
  className?: string;
  extraCommands?: readonly PaletteCommand[];
  /** A viewing layout: the palette leaves out the tools it cannot run, rather than greying them. */
  viewer?: boolean;
  children: (core: ShellCore) => ReactNode;
}) {
  const theme = useTheme({ value: props.theme, onChange: props.onThemeChange });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteWanted, setPaletteWanted] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteWanted(true);
        setPaletteOpen((o) => !o);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const { tools } = toolSets[props.toolSet ?? 'part'];
  const commands = useMemo<PaletteCommand[]>(() => {
    const all: PaletteCommand[] = [
      ...tools.flatMap(({ id, label, keywords, shortcut, Icon }) => {
        const enabled = !!props.enabledTools?.includes(id);
        if (viewer && !enabled) return [];
        return {
          id,
          label,
          ...(keywords ? { keywords } : {}),
          shortcut,
          disabled: !enabled,
          hint: enabled ? undefined : toolHint(id),
          run: enabled ? () => props.onTool?.(id) : undefined,
          icon: <Icon className="size-4" strokeWidth={1.75} />,
        };
      }),
      {
        id: 'toggle-theme',
        label: theme.resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
        icon: theme.resolved === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />,
        run: theme.toggle,
      },
      ...(extraCommands ?? []),
      ...(props.commands ?? []),
    ];
    // One row per id: two of the same would also leave dead rows behind when the search changes.
    const seen = new Set<string>();
    return all.filter((c) => !seen.has(c.id) && seen.add(c.id));
  }, [
    theme.resolved,
    theme.toggle,
    extraCommands,
    viewer,
    props.commands,
    props.enabledTools,
    props.onTool,
    tools,
  ]);

  const paramNames = useMemo(
    () => (props.paramsTable?.params ?? []).map((p) => p.name),
    [props.paramsTable?.params],
  );

  // What every value field below knows about the parameters (ADR-080). The values come from the
  // host's `evaluate`; the memo key is their text so fields re-render only when one changes.
  const pt = props.paramsTable;
  const ptRef = useRef(pt);
  ptRef.current = pt;
  const hasMake = !!pt?.onMake;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `params` and `version` are the triggers; the body reads the latest props through the ref
  const links = useMemo<ParamLinks>(
    () => ({
      params: (ptRef.current?.params ?? []).map((p): ParamInfo => {
        const t = ptRef.current;
        const r = p.expr.trim() ? t?.evaluate(p.expr) : undefined;
        const value = r?.ok
          ? (t?.formatValue ?? defaultFormatValue)(r.value, r.dimension)
          : undefined;
        return {
          name: p.name,
          ...(value !== undefined ? { value } : {}),
          ...(p.description ? { description: p.description } : {}),
        };
      }),
      // Stable callbacks: the host's closures change every render.
      ...(hasMake
        ? {
            make: (name: string, expr: string) => ptRef.current?.onMake?.(name, expr),
            makeDone: () => ptRef.current?.onMakeDone?.(),
          }
        : {}),
    }),
    // Re-evaluated only when the parameters or the host's `version` change, not on every render.
    [pt?.params, pt?.version, hasMake],
  );

  const openPalette = useCallback(() => {
    setPaletteWanted(true);
    setPaletteOpen(true);
  }, []);

  return (
    <LazyMotion features={loadMotionFeatures} strict>
      <TooltipProvider>
        <ParamNamesContext.Provider value={paramNames}>
          <ParamLinksContext.Provider value={links}>
            <div
              data-testid="app-shell"
              data-tier={tier}
              className={cn(
                'relative h-dvh w-full overflow-clip bg-bg text-fg select-none',
                className,
              )}
            >
              {children({ theme, openPalette })}
            </div>
            {props.tutorial ? <TutorialCoach {...props.tutorial} /> : null}
            {paletteWanted ? (
              <Suspense fallback={null}>
                <CommandPalette
                  open={paletteOpen}
                  onOpenChange={setPaletteOpen}
                  commands={commands}
                />
              </Suspense>
            ) : null}
          </ParamLinksContext.Provider>
        </ParamNamesContext.Provider>
      </TooltipProvider>
    </LazyMotion>
  );
}

/* ------------------------------------------------------------------------- viewport */

/**
 * Holds the app's viewport. `viewport-slot` is positioned and fills this stage, so a
 * `<canvas style="width:100%;height:100%">` inside it always matches the visible area. Overlays are
 * siblings above it and never resize it.
 */
export function ViewportStage({
  viewport,
  overlay,
  className,
  style,
}: {
  viewport: ReactNode;
  overlay?: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      style={style}
      className={cn(
        // `overflow-clip`, not hidden: a hidden box can still be scrolled by focus / scrollIntoView, which
        // would drag a translated sheet's offscreen part into view and shift the whole stage.
        'relative isolate min-h-0 min-w-0 overflow-clip bg-gradient-to-b from-viewport-top to-viewport-bottom',
        className,
      )}
    >
      <div data-testid="viewport-slot" className="absolute inset-0 z-[var(--z-viewport)]">
        {viewport}
      </div>
      <div className="pointer-events-none absolute inset-0 z-[var(--z-overlay)]">{overlay}</div>
    </div>
  );
}

const ContextBubbleLazy = lazy(() =>
  import('../components/ContextBubble').then((mod) => ({ default: mod.ContextBubble })),
);
const ValueChipLazy = lazy(() =>
  import('../components/ValueChip').then((mod) => ({ default: mod.ValueChip })),
);

/** Context bubble and push/pull value chip: positioned inside the viewport stage's overlay. */
export function ViewportOverlays({ props }: { props: ShellProps }) {
  return (
    <Suspense fallback={null}>
      {props.contextBubble ? <ContextBubbleLazy {...props.contextBubble} /> : null}
      {props.valueChip ? <ValueChipLazy {...props.valueChip} /> : null}
      {props.configurationPanel ? (
        <div
          data-testid="configuration-panel-slot"
          style={{
            top: 'calc(var(--safe-top, 0px) + var(--chrome-top, 3.5rem))',
            bottom: 'calc(var(--chrome-bottom, 5.75rem) + 12px)',
          }}
          className="pointer-events-none absolute right-3 left-[max(var(--safe-left,0px),var(--chrome-left,0.75rem))] flex items-start"
        >
          {props.configurationPanel}
        </div>
      ) : null}
    </Suspense>
  );
}

/** Sheet snap state: controlled via `sheetSnap` / `onSheetSnapChange`, otherwise local. */
export function useSheetSnap(
  props: Pick<ShellProps, 'sheetSnap' | 'onSheetSnapChange'>,
  initial: SheetSnap = 'peek',
): [SheetSnap, (s: SheetSnap) => void] {
  const [local, setLocal] = useState<SheetSnap>(initial);
  const snap = props.sheetSnap ?? local;
  const set = useCallback(
    (s: SheetSnap) => {
      setLocal(s);
      props.onSheetSnapChange?.(s);
    },
    [props.onSheetSnapChange],
  );
  return [snap, set];
}

/** Sheet section: controlled via `sheetTab` / `onSheetTabChange` when it is one of `tabs`. */
export function useSheetTab<T extends string>(
  props: Pick<ShellProps, 'sheetTab' | 'onSheetTabChange'>,
  tabs: readonly T[],
  initial: T,
): [T, (t: T) => void] {
  const [local, setLocal] = useState<T>(initial);
  const controlled = (tabs as readonly string[]).includes(props.sheetTab ?? '')
    ? (props.sheetTab as T)
    : undefined;
  const tab = controlled ?? local;
  const set = useCallback(
    (t: T) => {
      setLocal(t);
      props.onSheetTabChange?.(t as never);
    },
    [props.onSheetTabChange],
  );
  return [tab, set];
}

/* ------------------------------------------------------------------------- small pieces */

export function ThemeToggle({
  theme,
  size,
  tooltipSide,
}: {
  theme: ThemeControl;
  size?: 'md' | 'touch';
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
}) {
  const dark = theme.resolved === 'dark';
  return (
    <IconButton
      label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
      icon={dark ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
      onClick={theme.toggle}
      size={size}
      tooltipSide={tooltipSide}
    />
  );
}

export function UndoRedo({
  onUndo,
  onRedo,
  undoStep,
  redoStep,
  size,
  tooltipSide,
}: Pick<ShellProps, 'onUndo' | 'onRedo' | 'undoStep' | 'redoStep'> & {
  size?: 'md' | 'touch';
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
}) {
  return (
    <>
      <IconButton
        label="Undo"
        tip={onUndo && undoStep ? `Undo: ${undoStep}` : undefined}
        shortcut={`${modKey()}Z`}
        icon={<Undo2 className="size-[18px]" />}
        disabled={!onUndo}
        onClick={onUndo}
        size={size}
        tooltipSide={tooltipSide}
      />
      <IconButton
        label="Redo"
        tip={onRedo && redoStep ? `Redo: ${redoStep}` : undefined}
        shortcut={`⇧${modKey()}Z`}
        icon={<Redo2 className="size-[18px]" />}
        disabled={!onRedo}
        onClick={onRedo}
        size={size}
        tooltipSide={tooltipSide}
      />
    </>
  );
}

/** Wren mark: the perched bird (brand kit), on a soft tile so it reads at chip size. */
export function Mark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-surface-2',
        className,
      )}
      aria-hidden="true"
    >
      <BirdMark className="size-[118%] -translate-x-[4%] -translate-y-[2%]" />
    </span>
  );
}

export function UnitsChip({ grid, className }: { grid?: number; className?: string }) {
  return (
    <div
      className={cn(
        'w-panel tnum pointer-events-auto inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs whitespace-nowrap font-medium text-fg-muted',
        className,
      )}
      data-testid="units-chip"
    >
      <Grid3x3 className="size-3.5" aria-hidden />
      <span>mm</span>
      {grid ? (
        <>
          <span aria-hidden className="text-fg-subtle">
            ·
          </span>
          <span>Grid {Number(grid.toPrecision(3))}</span>
        </>
      ) : null}
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  children,
  className,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  title: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center px-6 py-10 text-center', className)}>
      <div className="mb-3 flex size-11 items-center justify-center rounded-panel bg-surface-2 text-fg-muted">
        <Icon className="size-5" strokeWidth={1.5} />
      </div>
      <p className="text-sm font-semibold text-fg">{title}</p>
      {children ? <div className="mt-1 text-ui text-fg-muted">{children}</div> : null}
    </div>
  );
}

/** How often the open Runtime panel re-reads the kernel's memory figures. */
export const KERNEL_MEMORY_POLL_MS = 2000;

const formatMiB = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`;

/** Polls `read` while `active`; stops (and keeps the last value) otherwise. */
function useKernelMemory(
  read: (() => Promise<KernelMemory | null>) | undefined,
  active: boolean,
): KernelMemory | null {
  const [memory, setMemory] = useState<KernelMemory | null>(null);
  useEffect(() => {
    if (!read || !active) return;
    let stopped = false;
    const tick = () => {
      read().then(
        (m) => {
          if (!stopped) setMemory(m);
        },
        () => {
          if (!stopped) setMemory(null);
        },
      );
    };
    tick();
    const id = setInterval(tick, KERNEL_MEMORY_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [read, active]);
  return memory;
}

export function DiagnosticsList({
  d,
  kernelMemory,
  active = true,
}: {
  d: RuntimeDiagnostics;
  /** Reads the kernel's live handle count and Wasm heap; the two rows appear when it is given. */
  kernelMemory?: () => Promise<KernelMemory | null>;
  /** Poll only while the panel is visible. */
  active?: boolean;
}) {
  const memory = useKernelMemory(kernelMemory, active);
  const rows: Array<[string, string]> = [
    ['Tier', d.tier],
    ['Isolated', d.crossOriginIsolated ? 'yes' : 'no'],
    ['Kernel', d.kernelVariant ?? '—'],
    ['Renderer', d.renderBackend ?? '—'],
    ['Threads', String(d.hardwareConcurrency)],
    ['Pointer', d.primaryPointer],
    ['Version', d.appVersion],
  ];
  if (kernelMemory) {
    rows.splice(
      4,
      0,
      ['Shape handles', memory && memory.handles >= 0 ? String(memory.handles) : '—'],
      ['Wasm heap', memory && memory.heapBytes >= 0 ? formatMiB(memory.heapBytes) : '—'],
      [
        'Regen cache',
        memory ? `${memory.cacheEntries} entries · ${memory.cacheHandles} handles` : '—',
      ],
    );
  }
  return (
    <dl
      className="tnum grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs"
      data-testid="diagnostics"
    >
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-fg-muted">{k}</dt>
          <dd className="truncate text-right font-medium text-fg">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ------------------------------------------------------------------------- export */

/**
 * The top-bar Export control: the options popover when the host handles `onExportRequest`,
 * otherwise the plain button that calls `onExport`.
 */
export function ExportControl({
  props,
  variant = 'secondary',
  size = 'md',
  className,
}: {
  props: ShellProps;
  variant?: 'primary' | 'secondary';
  size?: 'md' | 'touch';
  className?: string;
}) {
  if (props.onExportRequest) {
    return (
      <ExportMenu
        variant={variant}
        size={size}
        className={className}
        onExport={props.onExportRequest}
        bodies={props.exportBodies}
        configurations={props.exportConfigurations}
        pmi={props.exportPmi}
        unavailable={props.exportUnavailable}
        notes={props.exportNotes}
        onTargetChange={props.onExportTargetChange}
        folder={props.exportFolder}
        busy={props.exportBusy}
      />
    );
  }
  return (
    <Button
      variant={variant}
      size={size}
      data-testid="export-trigger"
      onClick={props.onExport}
      icon={<Download className={size === 'touch' ? 'size-[18px]' : 'size-4'} />}
      className={className}
    >
      Export
    </Button>
  );
}
