import type { Id } from '@wren-cad/contracts';
import { Trash2, X } from 'lucide-react';
import { cn, IconButton } from '../components/primitives';

export interface RedundantPanelProps {
  /** Constraints that say nothing the others do not already say, with their explain labels. */
  constraints: ReadonlyArray<{ id: Id; name: string }>;
  onRemove(id: Id): void;
  /** Hover / focus on a row: highlight that constraint in the sketch (null = clear). */
  onHighlight?(ids: readonly Id[] | null): void;
  onDismiss(): void;
  className?: string;
}

/**
 * Which constraints "2 redundant" means. They do no harm, so nothing here is red and nothing asks
 * to be fixed: each row points at its constraint in the sketch and can remove it.
 */
export function RedundantPanel({
  constraints,
  onRemove,
  onHighlight,
  onDismiss,
  className,
}: RedundantPanelProps) {
  return (
    <section
      aria-label="Redundant constraints"
      data-testid="redundant-panel"
      className={cn('w-panel pointer-events-auto flex w-64 flex-col overflow-hidden', className)}
    >
      <header className="flex items-center gap-2 border-b border-border py-1.5 pr-1.5 pl-3.5">
        <h2 className="flex-1 text-ui font-semibold">Redundant</h2>
        <IconButton label="Close" icon={<X className="size-4" />} onClick={onDismiss} />
      </header>
      <p className="px-3.5 pt-2 text-xs leading-4 text-fg-muted">
        The other constraints already say this. Keep them or remove them; the shape stays the same.
      </p>
      <ul className="m-0 flex max-h-[min(40vh,280px)] list-none flex-col overflow-y-auto p-1.5">
        {constraints.map((c) => (
          <li
            key={c.id}
            data-constraint={c.id}
            onMouseEnter={() => onHighlight?.([c.id])}
            onMouseLeave={() => onHighlight?.(null)}
            onFocus={() => onHighlight?.([c.id])}
            onBlur={() => onHighlight?.(null)}
            className="flex list-none items-center gap-2 rounded-control pl-2 hover:bg-surface-2"
          >
            <span className="min-w-0 flex-1 truncate text-ui">{c.name}</span>
            <IconButton
              label={`Remove ${c.name}`}
              icon={<Trash2 className="size-4" />}
              onClick={() => {
                onHighlight?.(null); // the row goes, so it never sees the pointer leave
                onRemove(c.id);
              }}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
