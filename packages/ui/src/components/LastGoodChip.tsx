import { TriangleAlert } from 'lucide-react';
import { cn } from './primitives';

export interface LastGoodChipProps {
  /** Name of the feature that has to be put right. */
  feature: string;
  /** Opens that feature; left out when it is open already. */
  onOpen?(): void;
  /** `touch`: 44 px targets on phone and tablet. */
  size?: 'md' | 'touch';
}

/**
 * Says what a faded shape in the view is (ADR-120): a body that can't be built now, drawn as it last
 * worked. Without the words an old shape could be taken for the model.
 */
export function LastGoodChip({ feature, onOpen, size = 'md' }: LastGoodChipProps) {
  const touch = size === 'touch';
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="last-good-chip"
      className={cn(
        'w-panel pointer-events-auto inline-flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-[1.5rem] py-0.5 pl-3.5 text-ui font-medium',
        touch ? 'min-h-12' : 'min-h-10',
        onOpen ? (touch ? 'pr-0.5' : 'pr-1.5') : 'pr-4',
      )}
    >
      <TriangleAlert className="size-4 shrink-0 text-danger-text" aria-hidden />
      <span className="min-w-0 py-1 leading-snug">
        {feature} failed. The faded shape is how it last worked.
      </span>
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          data-testid="last-good-open"
          aria-label={`Open ${feature}`}
          className={cn(
            'shrink-0 rounded-full bg-surface-2 px-3.5 text-fg hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-accent active:bg-surface-3',
            touch ? 'min-h-11' : 'h-7',
          )}
        >
          Open
        </button>
      ) : null}
    </div>
  );
}
