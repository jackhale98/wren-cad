import { Box, Boxes, Eye, EyeOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../components/primitives';
import { EmptyState } from '../shells/shared';

export interface PartListItem {
  id: string;
  name: string;
  /** Shown in the view; absent for a part that is not open (nothing of it is on screen to hide). */
  visible?: boolean;
  /** CSS colour of the part's material swatch. */
  color?: string;
}

export interface PartsPanelProps {
  parts: readonly PartListItem[];
  selectedId?: string | null;
  onSelect?(id: string): void;
  onToggleVisible?(id: string, visible: boolean): void;
  /** The project's assemblies (M6), after its parts. */
  assemblies?: readonly { id: string; name: string }[];
  onSelectAssembly?(id: string): void;
  /** Below the list (the phone's drawings section). */
  footer?: ReactNode;
  className?: string;
}

/** Parts list (phone sheet): tap a part to open it (the open one: zoom to it); the eye hides it. */
export function PartsPanel({
  parts,
  selectedId,
  onSelect,
  onToggleVisible,
  assemblies = [],
  onSelectAssembly,
  footer,
  className,
}: PartsPanelProps) {
  if (parts.length + assemblies.length === 0) {
    return (
      <EmptyState icon={Box} title="No parts yet">
        Parts in this document will be listed here. Tap one to focus it.
      </EmptyState>
    );
  }
  return (
    <>
      <ul
        aria-label="Parts"
        data-testid="parts-list"
        className={cn('m-0 flex list-none flex-col gap-1 px-3 pb-4', className)}
      >
        {parts.map((p) => {
          const on = selectedId === p.id;
          return (
            <li
              key={p.id}
              data-part-id={p.id}
              className={cn(
                'flex min-h-14 items-center rounded-control transition-colors duration-fast',
                on ? 'bg-accent-soft' : 'bg-surface-2',
              )}
            >
              <button
                type="button"
                aria-pressed={on}
                onClick={() => onSelect?.(p.id)}
                className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-control pl-3 text-left"
              >
                <span
                  aria-hidden
                  className="size-7 shrink-0 rounded-lg shadow-[inset_0_0_0_1px_rgb(15_23_42/0.14)]"
                  style={{ background: p.color ?? 'var(--color-surface-3)' }}
                />
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate text-sm font-medium',
                    p.visible === false ? 'text-fg-muted line-through' : 'text-fg',
                  )}
                >
                  {p.name}
                </span>
              </button>
              {p.visible === undefined ? null : (
                <button
                  type="button"
                  aria-label={`${p.visible ? 'Hide' : 'Show'} ${p.name}`}
                  aria-pressed={!p.visible}
                  onClick={() => onToggleVisible?.(p.id, !p.visible)}
                  className="flex size-14 shrink-0 items-center justify-center rounded-control text-fg-muted active:bg-surface-3"
                >
                  {p.visible ? (
                    <Eye className="size-5" aria-hidden />
                  ) : (
                    <EyeOff className="size-5" aria-hidden />
                  )}
                </button>
              )}
            </li>
          );
        })}
        {assemblies.map((a) => (
          <li
            key={a.id}
            data-assembly-id={a.id}
            className={cn(
              'flex min-h-14 items-center rounded-control transition-colors duration-fast',
              selectedId === a.id ? 'bg-accent-soft' : 'bg-surface-2',
            )}
          >
            <button
              type="button"
              aria-label={`${a.name}, assembly`}
              aria-pressed={selectedId === a.id}
              onClick={() => onSelectAssembly?.(a.id)}
              className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-control pl-3 text-left"
            >
              <span className="flex size-7 shrink-0 items-center justify-center text-fg-muted">
                <Boxes className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{a.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {footer ? <div className="px-3 pb-4">{footer}</div> : null}
    </>
  );
}
