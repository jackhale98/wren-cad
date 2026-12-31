import * as RToolbar from '@radix-ui/react-toolbar';
import { ChevronUp, Ellipsis } from 'lucide-react';
import {
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { readJson, writeJson } from '../logic/persist';
import { cn, Tooltip } from './primitives';
import {
  type ToolGroupDef,
  type ToolGroupId,
  type ToolId,
  type ToolSetId,
  toolHint,
  toolSets,
} from './tools';

export interface CommandBarProps {
  /** What is open: a part's tools (default) or an assembly's. */
  toolSet?: ToolSetId;
  /** Highlights a tool. */
  activeTool?: ToolId | null;
  /** Tools that are wired up; every other tool stays disabled with its own hint. */
  enabledTools?: readonly ToolId[];
  onTool?(tool: ToolId): void;
  /** "More" opens the command palette. */
  onMore?: () => void;
  /** `touch`: 44 px targets in the flyout (the tablet, ADR-099). The bar's own buttons are 52 px at both. */
  density?: 'compact' | 'touch';
  className?: string;
}

type LastTools = Partial<Record<ToolGroupId, ToolId>>;

const byId = new Map(Object.values(toolSets).flatMap((s) => s.tools.map((t) => [t.id, t])));

export const LAST_TOOLS_KEY = 'whittle.lastTools';

/** A long press (touch or pen) opens a flyout; so does an upward drag of this many pixels. */
const HOLD_MS = 420;
const DRAG_UP_PX = 14;

const item =
  'relative flex snap-start h-[52px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-control text-fg-muted transition-colors duration-fast select-none hover:bg-surface-2 hover:text-fg active:bg-surface-3 aria-disabled:opacity-60';

/** Button widths: with the label, and icon only (still a 44 px target) when the labels don't fit. */
const LABELLED_PX = 58;
const ICON_PX = 44;

/** Width of the whole bar with labels: the tools and More, the separator (9), gaps (2), padding. */
const labelledWidth = (groups: number) => (groups + 1) * (LABELLED_PX + 2) + 9 + 12;

/** The faded edges that show there is more to scroll to. */
function edgeFade(left: boolean, right: boolean): string | undefined {
  if (!left && !right) return undefined;
  const from = left ? 'transparent, black 32px' : 'black';
  const to = right ? 'black calc(100% - 32px), transparent' : 'black';
  return `linear-gradient(to right, ${from}, ${to})`;
}

function readLast(): LastTools {
  const v = readJson<unknown>(LAST_TOOLS_KEY, {});
  return v && typeof v === 'object' ? (v as LastTools) : {};
}

/** Where the keyboard starts in a category: the active tool, else the last used, else the first. */
function startOf(g: ToolGroupDef, active: ToolId | null, last: LastTools): ToolId {
  const inGroup = (id: ToolId | null | undefined): id is ToolId => !!id && g.tools.includes(id);
  if (inGroup(active)) return active;
  const l = last[g.id];
  if (inGroup(l)) return l;
  return g.tools[0] as ToolId;
}

/**
 * Floating command bar (PLAN 9.1): category buttons that open flyouts, rendered from `toolGroups`
 * (the tablet rail uses the same definition). A category button always shows the category, with a
 * chevron, so a tool is found where it was the last time; single-tool groups are direct buttons, and
 * the bar keeps its width as tools are added. The tool used last in a category (kept per user in
 * localStorage) is where the keyboard starts in its flyout.
 *
 * Mouse: click opens the flyout. Touch and pen: a long press or an upward drag opens it, and
 * releasing over a tool picks it. Keyboard: Left/Right roves across the categories (one tab stop),
 * ArrowUp/Enter/Space opens a flyout, Up/Down/Home/End move inside it, Enter picks, Escape closes
 * and returns to the category. Tools stay focusable while disabled (`aria-disabled`) so their hint
 * can be read. Keyboard shortcuts run tools directly (the app owns them).
 */
export function CommandBar({
  toolSet = 'part',
  activeTool = null,
  enabledTools,
  onTool,
  onMore,
  density = 'compact',
  className,
}: CommandBarProps) {
  const { groups: toolGroups, label: barLabel } = toolSets[toolSet];
  const [open, setOpen] = useState<ToolGroupId | null>(null);
  const [left, setLeft] = useState(0);
  const [last, setLast] = useState(readLast);
  const wrap = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const flyout = useRef<HTMLDivElement>(null);
  const hold = useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    y: number;
  } | null>(null);
  const opened = useRef<'press' | 'drag' | null>(null);
  const enabled = (id: ToolId) => !!enabledTools?.includes(id);

  const remember = useCallback(
    (id: ToolId) => {
      const g = toolGroups.find((x) => x.tools.includes(id));
      if (!g || g.tools.length < 2) return;
      setLast((prev) => {
        if (prev[g.id] === id) return prev;
        const next = { ...prev, [g.id]: id };
        writeJson(LAST_TOOLS_KEY, next);
        return next;
      });
    },
    [toolGroups],
  );

  // Shortcuts and the palette change the active tool without the flyout: remember those too.
  useEffect(() => {
    if (activeTool) remember(activeTool);
  }, [activeTool, remember]);

  const groupButton = useCallback(
    (id: ToolGroupId) =>
      wrap.current?.querySelector<HTMLElement>(`[data-tool-group="${id}"]`) ?? null,
    [],
  );

  function close(refocus: boolean) {
    const o = open;
    setOpen(null);
    if (o && refocus) groupButton(o)?.focus();
  }

  // An outside press closes the flyout.
  useEffect(() => {
    if (!open) return;
    const down = (e: globalThis.PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [open]);

  /** Focus the tool used last if enabled, else the first enabled one, in the open flyout. */
  function focusInto(g: ToolGroupDef) {
    const items = [...(flyout.current?.querySelectorAll<HTMLElement>('button') ?? [])];
    const start = startOf(g, activeTool, last);
    (
      items.find((b) => b.dataset.tool === start && !b.hasAttribute('aria-disabled')) ??
      items.find((b) => !b.hasAttribute('aria-disabled')) ??
      items[0]
    )?.focus();
  }

  // Focus moves in a layout effect, right after the flyout mounts and before the next event is
  // handled, so fast keyboard input (Enter, then arrows) never lands on the category button.
  const focusOnOpen = useRef<ToolGroupDef | null>(null);
  useLayoutEffect(() => {
    const g = focusOnOpen.current;
    if (!g || open !== g.id) return;
    focusOnOpen.current = null;
    focusInto(g);
  });

  function openGroup(g: ToolGroupDef, focus: boolean) {
    const btn = groupButton(g.id);
    const box = wrap.current?.getBoundingClientRect();
    if (btn && box) setLeft(btn.getBoundingClientRect().left - box.left);
    if (focus && open === g.id) focusInto(g);
    else if (focus) focusOnOpen.current = g;
    setOpen(g.id);
  }

  function pick(id: ToolId) {
    if (!enabled(id)) return;
    remember(id);
    onTool?.(id);
    close(true);
  }

  /* ----------------------------------------------------- touch: long press and drag up */
  const clearHold = useCallback(() => {
    if (hold.current?.timer) clearTimeout(hold.current.timer);
    hold.current = null;
  }, []);
  function pressDown(e: PointerEvent<HTMLElement>, g: ToolGroupDef) {
    if (e.pointerType === 'mouse') return;
    clearHold();
    opened.current = null;
    hold.current = {
      y: e.clientY,
      timer: setTimeout(() => {
        if (hold.current) hold.current.timer = null;
        opened.current = 'press';
        openGroup(g, false);
      }, HOLD_MS),
    };
  }
  function pressMove(e: PointerEvent<HTMLElement>, g: ToolGroupDef) {
    const h = hold.current;
    if (!h || opened.current === 'drag') return;
    if (h.y - e.clientY > DRAG_UP_PX) {
      clearHold();
      opened.current = 'drag';
      openGroup(g, false);
    }
  }
  // A drag up ends over a tool: releasing picks it, like a flyout menu.
  useEffect(() => {
    if (!open) return;
    const up = (e: globalThis.PointerEvent) => {
      clearHold();
      if (opened.current !== 'drag') return;
      opened.current = null;
      const el = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLElement>('[data-flyout-item]');
      const id = el?.dataset.tool as ToolId | undefined;
      if (id && flyout.current?.contains(el ?? null)) pick(id);
    };
    document.addEventListener('pointerup', up);
    return () => document.removeEventListener('pointerup', up);
  });
  useEffect(() => clearHold, [clearHold]);

  /* ----------------------------------------------------- keyboard inside the flyout */
  function flyoutKey(e: KeyboardEvent<HTMLDivElement>) {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (j: number) => {
      e.preventDefault();
      items[(j + items.length) % items.length]?.focus();
    };
    if (e.key === 'ArrowUp') go(i <= 0 ? items.length - 1 : i - 1);
    else if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Tab') close(false);
  }

  const openDef = toolGroups.find((g) => g.id === open);
  // What the tool in use asks for is said right above the bar, and that is where a flyout opens.
  const quiet = activeTool !== null || open !== null;

  // The bar never outgrows the room it is given: it scrolls inside it (buttons keep their size),
  // and the group in use is scrolled into view, by hand so the page itself never scrolls.
  const activeGroup = toolGroups.find((g) => activeTool && g.tools.includes(activeTool))?.id;
  useLayoutEffect(() => {
    const bar = strip.current;
    const btn = activeGroup ? groupButton(activeGroup) : null;
    if (!bar || !btn) return;
    const b = bar.getBoundingClientRect();
    const r = btn.getBoundingClientRect();
    if (r.left < b.left) bar.scrollLeft += r.left - b.left - 6;
    else if (r.right > b.right) bar.scrollLeft += r.right - b.right + 6;
  }, [activeGroup, groupButton]);

  // Not enough room for the labels: icons only. Still not enough: it scrolls, and the edges that
  // hide something fade.
  const [icons, setIcons] = useState(false);
  const [more, setMore] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const bar = strip.current;
    const room = wrap.current?.parentElement?.clientWidth ?? 0;
    if (!bar || room === 0) return;
    setIcons(room < labelledWidth(toolGroups.length));
    const left = bar.scrollLeft > 4;
    const right = bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 4;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  }, [toolGroups]);
  useLayoutEffect(() => {
    const parent = wrap.current?.parentElement;
    measure();
    if (!parent || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(parent);
    if (strip.current) ro.observe(strip.current);
    return () => ro.disconnect();
  }, [measure]);
  const fade = edgeFade(more.left, more.right);
  const width = icons ? ICON_PX : LABELLED_PX;

  // A flyout opens above its button but stays inside the viewport (and the bar's own width).
  useLayoutEffect(() => {
    const f = flyout.current;
    const box = wrap.current?.getBoundingClientRect();
    if (!open || !f || !box) return;
    const w = f.getBoundingClientRect().width;
    const room = document.documentElement.clientWidth - 8;
    const want = Math.max(8 - box.left, Math.min(left, room - w - box.left));
    if (Math.abs(want - left) > 0.5) setLeft(want);
  }, [open, left]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape and focus-out are delegated from the buttons inside
    <div
      ref={wrap}
      className="relative min-w-0 max-w-full"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          close(true);
        }
      }}
      onBlur={(e) => {
        // Focus left the bar and its flyout.
        if (open && e.relatedTarget && !wrap.current?.contains(e.relatedTarget as Node))
          setOpen(null);
      }}
    >
      <RToolbar.Root
        ref={strip}
        aria-label={barLabel}
        data-labels={icons ? 'hidden' : undefined}
        onScroll={measure}
        style={fade ? { maskImage: fade, WebkitMaskImage: fade } : undefined}
        orientation="horizontal"
        className={cn(
          'w-panel pointer-events-auto flex max-w-full snap-x snap-proximity items-stretch gap-0.5 overflow-x-auto overscroll-x-contain rounded-panel p-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
          className,
        )}
      >
        {toolGroups.map((g) => {
          const single = g.tools.length === 1;
          const onlyId = g.tools[0] as ToolId;
          const only = single ? byId.get(onlyId) : undefined;
          const on = g.tools.some(enabled);
          const active = activeTool !== null && g.tools.includes(activeTool);
          const Icon = only?.Icon ?? g.Icon;
          // The accessible name contains the visible label (WCAG 2.5.3).
          const label = only?.label ?? g.label;
          const name = single ? label : `${label} tools`;
          const tip = single && !on ? `${label} — ${toolHint(onlyId)}` : name;
          return (
            <Tooltip key={g.id} content={tip} shortcut={only?.shortcut} side="top" off={quiet}>
              <RToolbar.Button
                aria-label={name}
                aria-disabled={single && !on ? 'true' : undefined}
                aria-pressed={single && on ? active : undefined}
                aria-expanded={single ? undefined : open === g.id}
                aria-haspopup={single ? undefined : 'true'}
                data-tool={single ? onlyId : undefined}
                data-tool-group={g.id}
                data-active={active || undefined}
                onClick={(e) => {
                  if (single) {
                    if (on) pick(onlyId);
                    else e.preventDefault();
                    return;
                  }
                  if (opened.current) {
                    opened.current = null; // the press that opened it also clicks: keep it open
                    return;
                  }
                  if (open === g.id) close(false);
                  else openGroup(g, false);
                }}
                onKeyDown={(e) => {
                  if (single) return;
                  if (e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (open === g.id) close(false);
                    else openGroup(g, true);
                  }
                }}
                onPointerDown={single ? undefined : (e) => pressDown(e, g)}
                onPointerMove={single ? undefined : (e) => pressMove(e, g)}
                onPointerUp={single ? undefined : clearHold}
                onPointerCancel={clearHold}
                style={{ width }}
                className={cn(
                  item,
                  on && 'aria-disabled:opacity-100',
                  !single && open === g.id && 'bg-surface-3 text-fg',
                  active && 'bg-accent-soft text-accent-text',
                )}
              >
                <Icon className="size-[19px]" strokeWidth={1.75} aria-hidden />
                {icons ? null : (
                  <span
                    aria-hidden
                    className="max-w-full truncate text-2xs leading-none font-medium"
                  >
                    {label}
                  </span>
                )}
                {single ? null : (
                  <ChevronUp
                    aria-hidden
                    data-testid="flyout-indicator"
                    strokeWidth={2.5}
                    className={cn(
                      'absolute size-3 transition-transform duration-fast',
                      icons ? 'top-0.5 left-1/2 -ml-1.5' : 'top-3 right-1',
                      open === g.id && 'rotate-180',
                    )}
                  />
                )}
              </RToolbar.Button>
            </Tooltip>
          );
        })}
        <RToolbar.Separator className="mx-1 my-2 w-px shrink-0 bg-border" />
        <Tooltip content="More tools and commands" shortcut="⌘K" side="top" off={quiet}>
          <RToolbar.Button aria-label="More" onClick={onMore} className={item} style={{ width }}>
            <Ellipsis className="size-[19px]" strokeWidth={1.75} aria-hidden />
            {icons ? null : (
              <span aria-hidden className="text-2xs leading-none font-medium">
                More…
              </span>
            )}
          </RToolbar.Button>
        </Tooltip>
      </RToolbar.Root>

      {openDef ? (
        // biome-ignore lint/a11y/useSemanticElements: a labelled group of buttons, not a fieldset
        <div
          ref={flyout}
          role="group"
          aria-label={`${openDef.label} tools`}
          data-testid="tool-flyout"
          onKeyDown={flyoutKey}
          style={{ left }}
          className="w-panel pointer-events-auto absolute bottom-[calc(100%+8px)] flex w-max max-w-[min(22rem,calc(100vw-2rem))] min-w-56 flex-col gap-0.5 p-1.5"
        >
          {openDef.tools.map((id) => {
            const t = byId.get(id);
            if (!t) return null;
            const on = enabled(id);
            return (
              <button
                key={id}
                type="button"
                data-tool={id}
                data-flyout-item
                aria-disabled={on ? undefined : 'true'}
                aria-pressed={on ? activeTool === id : undefined}
                onClick={() => pick(id)}
                className={cn(
                  `flex ${density === 'touch' ? 'h-12' : 'h-10'} items-center gap-3 rounded-control px-3 text-left text-sm font-medium text-fg transition-colors duration-fast select-none active:bg-surface-3 aria-disabled:text-fg-muted aria-disabled:opacity-70`,
                  activeTool === id ? 'bg-accent-soft text-accent-text' : 'hover:bg-surface-2',
                )}
              >
                <t.Icon className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden />
                <span className="min-w-0 flex-1 leading-tight">{t.label}</span>
                {on ? (
                  t.shortcut ? (
                    <span aria-hidden className="text-2xs text-fg-subtle">
                      {t.shortcut}
                    </span>
                  ) : null
                ) : (
                  <span className="text-2xs text-fg-subtle">{toolHint(id)}</span>
                )}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
