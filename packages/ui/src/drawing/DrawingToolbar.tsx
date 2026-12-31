import * as RToolbar from '@radix-ui/react-toolbar';
import {
  Angle,
  Flag,
  Frame,
  Layers,
  ListOrdered,
  ListPlus,
  MousePointer2,
  Ruler,
  ScanSearch,
  Scissors,
  Slice,
  StickyNote,
  Table2,
  Waves,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { cn, Tooltip } from '../components/primitives';

export type DrawingToolId =
  | 'select'
  | 'views'
  | 'section'
  | 'detail'
  | 'dimension'
  | 'angle'
  | 'ordinate'
  | 'chamfer'
  | 'datum'
  | 'gdt'
  | 'finish'
  | 'note'
  | 'centerLine'
  | 'table'
  | 'import'
  | 'balloon'
  | 'balloonAll'
  | 'partsList';

interface ToolDef {
  id: DrawingToolId;
  label: string;
  hint: string;
  icon: ReactNode;
  shortcut?: string;
  group: 'select' | 'views' | 'annotate';
  /** A mode that stays active (pressed) until another is chosen; others are one-shot actions. */
  mode: boolean;
  /** Only on a drawing of one of these; absent: on both. */
  of?: DrawingSubjectKind;
}

export type DrawingSubjectKind = 'part' | 'assembly';

const ic = 'size-5';

/** A number in a circle with a leader; `both`: two of them. In the style of the other icons. */
function BalloonIcon({ both }: { both?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={ic}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {both ? (
        <>
          <circle cx="7" cy="6.5" r="4" />
          <circle cx="17" cy="6.5" r="4" />
          <path d="M8 10.5 10.5 20" />
          <path d="M16 10.5 13.5 20" />
        </>
      ) : (
        <>
          <circle cx="15" cy="9" r="6" />
          <path d="M10.8 13.2 4 20" />
          <path d="M14 7.8 15.5 7v4.5" />
        </>
      )}
    </svg>
  );
}

/** A circle with its two chain lines. */
function CenterLineIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className={ic}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden
    >
      <circle cx="12" cy="12" r="6" />
      <path d="M12 2v3M12 9.5v5M12 19v3M2 12h3M9.5 12h5M19 12h3" />
    </svg>
  );
}

export const drawingTools: readonly ToolDef[] = [
  {
    id: 'select',
    label: 'Select and move',
    hint: 'Pick views and annotations, drag to move',
    icon: <MousePointer2 className={ic} />,
    shortcut: 'V',
    group: 'select',
    mode: true,
  },
  {
    id: 'views',
    label: 'Add view',
    hint: 'Base views, isometric, standard views',
    icon: <Layers className={ic} />,
    shortcut: 'W',
    group: 'views',
    mode: false,
  },
  {
    id: 'section',
    label: 'Section view',
    hint: 'Drag a cut line across a view',
    icon: <Scissors className={ic} />,
    shortcut: 'S',
    group: 'views',
    mode: true,
  },
  {
    id: 'detail',
    label: 'Detail view',
    hint: 'Drag a circle on a view',
    icon: <ScanSearch className={ic} />,
    shortcut: 'E',
    group: 'views',
    mode: true,
  },
  {
    id: 'dimension',
    label: 'Dimension',
    hint: 'Pick edges: circle, two edges, or one edge twice',
    icon: <Ruler className={ic} />,
    shortcut: 'D',
    group: 'annotate',
    mode: true,
    of: 'part',
  },
  {
    id: 'angle',
    label: 'Angular dimension',
    hint: 'Pick two edges that meet',
    icon: <Angle className={ic} />,
    group: 'annotate',
    mode: true,
    of: 'part',
  },
  {
    id: 'ordinate',
    label: 'Ordinate dimension',
    hint: 'Pick an origin, then the features to read from it',
    icon: <ListOrdered className={ic} />,
    group: 'annotate',
    mode: true,
    of: 'part',
  },
  {
    id: 'chamfer',
    label: 'Chamfer callout',
    hint: 'Pick an edge of a chamfer',
    icon: <Slice className={ic} />,
    group: 'annotate',
    mode: true,
    of: 'part',
  },
  {
    id: 'datum',
    label: 'Datum',
    hint: 'Pick an edge',
    icon: <Flag className={ic} />,
    group: 'annotate',
    mode: true,
    of: 'part',
  },
  {
    id: 'gdt',
    label: 'Tolerance frame',
    hint: 'Pick an edge',
    icon: <Frame className={ic} />,
    group: 'annotate',
    mode: true,
    of: 'part',
  },
  {
    id: 'finish',
    label: 'Surface finish',
    hint: 'Pick an edge',
    icon: <Waves className={ic} />,
    group: 'annotate',
    mode: true,
    of: 'part',
  },
  {
    id: 'note',
    label: 'Note',
    hint: 'Click an edge for a leader, or a free place on the sheet',
    icon: <StickyNote className={ic} />,
    group: 'annotate',
    mode: true,
  },
  {
    id: 'centerLine',
    label: 'Centre line',
    hint: 'Pick a circle, holes on a circle, or two edges',
    icon: <CenterLineIcon />,
    group: 'annotate',
    mode: true,
    of: 'part',
  },
  {
    id: 'table',
    label: 'Part properties table',
    hint: 'Add the part number, material and mass table',
    icon: <Table2 className={ic} />,
    group: 'annotate',
    mode: false,
    of: 'part',
  },
  {
    id: 'import',
    label: 'Import model annotations',
    hint: 'Place the model’s dimensions on the views',
    icon: <ListPlus className={ic} />,
    shortcut: 'I',
    group: 'annotate',
    mode: false,
    of: 'part',
  },
  {
    id: 'balloon',
    label: 'Balloon',
    hint: 'Pick a line of a component',
    icon: <BalloonIcon />,
    shortcut: 'B',
    group: 'annotate',
    mode: true,
    of: 'assembly',
  },
  {
    id: 'balloonAll',
    label: 'Balloon all items',
    hint: 'A balloon for every item in the parts list',
    icon: <BalloonIcon both />,
    group: 'annotate',
    mode: false,
    of: 'assembly',
  },
  {
    id: 'partsList',
    label: 'Parts list',
    hint: 'Add the parts list above the title block',
    icon: <Table2 className={ic} />,
    group: 'annotate',
    mode: false,
    of: 'assembly',
  },
];

export interface DrawingToolbarProps {
  active: DrawingToolId | null;
  /** What the drawing shows: dimensions are for parts, balloons for assemblies. */
  subject?: DrawingSubjectKind;
  /** Tools that cannot be used right now, with the reason (shown on focus and hover). */
  disabled?: Partial<Record<DrawingToolId, string>>;
  onTool(id: DrawingToolId): void;
  orientation?: 'vertical' | 'horizontal';
  size?: 'md' | 'touch';
  className?: string;
}

/** The drawing's tools. One tab stop; arrows move between tools (Radix toolbar). */
export function DrawingToolbar({
  active,
  subject = 'part',
  disabled,
  onTool,
  orientation = 'vertical',
  size = 'md',
  className,
}: DrawingToolbarProps) {
  const groups: ToolDef['group'][] = ['select', 'views', 'annotate'];
  return (
    <RToolbar.Root
      orientation={orientation}
      aria-label="Drawing tools"
      data-testid="drawing-toolbar"
      className={cn(
        'flex gap-0.5 rounded-panel p-1',
        orientation === 'vertical' ? 'flex-col' : 'flex-row',
        className,
      )}
    >
      {groups.map((g, gi) => (
        <div
          key={g}
          role="presentation"
          className={cn(
            'flex gap-0.5',
            orientation === 'vertical' ? 'flex-col' : 'flex-row',
            gi > 0 &&
              (orientation === 'vertical'
                ? 'mt-1 border-t border-border pt-1'
                : 'ml-1 border-l border-border pl-1'),
          )}
        >
          {drawingTools
            .filter((t) => t.group === g && (t.of === undefined || t.of === subject))
            .map((t) => {
              const why = disabled?.[t.id];
              const on = active === t.id;
              return (
                <Tooltip
                  key={t.id}
                  content={why ? `${t.label} — ${why}` : t.label}
                  shortcut={t.shortcut}
                  side={orientation === 'vertical' ? 'right' : 'bottom'}
                >
                  <RToolbar.Button
                    aria-label={t.label}
                    aria-pressed={t.mode ? on : undefined}
                    aria-disabled={why !== undefined || undefined}
                    data-tool={t.id}
                    onClick={(e) => {
                      if (why !== undefined) {
                        e.preventDefault();
                        return;
                      }
                      onTool(t.id);
                    }}
                    className={cn(
                      'inline-flex items-center justify-center rounded-control transition-colors duration-fast select-none aria-disabled:opacity-40',
                      size === 'touch' ? 'size-12' : 'size-9',
                      on
                        ? 'bg-accent text-accent-fg'
                        : 'text-fg-muted hover:bg-surface-2 hover:text-fg active:bg-surface-3',
                    )}
                  >
                    {t.icon}
                  </RToolbar.Button>
                </Tooltip>
              );
            })}
        </div>
      ))}
    </RToolbar.Root>
  );
}
