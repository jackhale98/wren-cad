import type { EntityRef, UnresolvedRef } from '@wren-cad/contracts';
import { Crosshair, Plus, RefreshCw, X } from 'lucide-react';
import { cn } from '../components/primitives';

/** "a face", "an edge", "an axis or edge". */
export function withArticle(noun: string): string {
  return `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
}

export const defaultDescribeRef = (r: EntityRef): string =>
  `${r.kind[0]?.toUpperCase()}${r.kind.slice(1)} ${r.name}`;

export type PickSize = 'md' | 'touch';

/** The chip of one picked thing, the buttons inside it, and "Add": 44 px high for a finger. */
export const pickChip = (size: PickSize = 'md') =>
  size === 'touch' ? 'h-11 pr-1 pl-3.5' : 'h-7 pr-1 pl-2.5';
export const pickChipRemove = (size: PickSize = 'md') =>
  cn(
    'flex shrink-0 items-center justify-center rounded-full hover:bg-black/10 dark:hover:bg-white/10',
    size === 'touch' ? 'size-11' : 'size-5',
  );
export const pickChipIcon = (size: PickSize = 'md') => (size === 'touch' ? 'size-4' : 'size-3');
const pickChipAction = (size: PickSize = 'md') => (size === 'touch' ? 'h-11 px-3' : 'h-5 px-1.5');
export const pickAdd = (picking: boolean, size: PickSize = 'md') =>
  cn(
    'inline-flex items-center gap-1.5 rounded-full text-xs font-medium transition-colors duration-fast',
    size === 'touch' ? 'h-11 px-4' : 'h-7 px-2.5',
    picking
      ? 'bg-accent text-accent-fg'
      : 'text-fg-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)] hover:bg-surface-2 hover:text-fg',
  );

export interface PickFieldProps {
  /** JSON pointer of the ref (or ref array) inside the feature, e.g. `/edges`. */
  path: string;
  refs: readonly EntityRef[];
  /** Several refs allowed; shows an "add" chip even when filled. */
  multi?: boolean;
  /** Noun used in prompts: "face or sketch region". */
  accepts: string;
  /** This field is the one currently being picked in the viewport. */
  picking: boolean;
  unresolved?: readonly UnresolvedRef[];
  describeRef?(ref: EntityRef): string;
  /** `path` is `/edges` to add, or `/edges/2` to replace that entry. */
  onPick?(path: string): void;
  onRemove?(index: number): void;
  label: string;
  /** `touch`: 44 px targets (ADR-012 item 6). */
  size?: PickSize;
}

/**
 * Selected-geometry chips with a "pick" affordance. Unresolved references are never guessed:
 * they show an amber "needs attention" chip with a re-pick button (PLAN 7.3).
 */
export function PickField({
  path,
  refs,
  multi,
  accepts,
  picking,
  unresolved,
  describeRef = defaultDescribeRef,
  onPick,
  onRemove,
  label,
  size = 'md',
}: PickFieldProps) {
  const showAdd = multi || refs.length === 0;
  return (
    <ul
      aria-label={label}
      className="m-0 flex list-none flex-wrap gap-1.5 p-0"
      data-testid={`pick-${path.slice(1).replace(/\//g, '-')}`}
    >
      {refs.map((r, i) => {
        const bad = unresolved?.find(
          (u) => u.path === `${path}/${i}` || (!multi && u.path === path),
        );
        const text = describeRef(r);
        return (
          <li key={`${r.kind}:${r.name}`} className="list-none">
            <span
              data-state={bad ? 'needs-attention' : 'ok'}
              className={cn(
                'inline-flex max-w-full items-center gap-1 rounded-full text-xs font-medium',
                pickChip(size),
                bad
                  ? 'bg-warning-soft text-warning-text shadow-[inset_0_0_0_1px_var(--color-warning)]'
                  : 'bg-accent-soft text-accent-text',
              )}
            >
              <span className="max-w-[16ch] truncate" title={text}>
                {text}
              </span>
              {bad ? (
                <button
                  type="button"
                  onClick={() => onPick?.(`${path}${multi ? `/${i}` : ''}`)}
                  aria-label={`Re-pick ${text} (${bad.reason === 'ambiguous' ? 'ambiguous' : 'missing'})`}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full bg-warning/20 text-2xs font-semibold hover:bg-warning/30',
                    pickChipAction(size),
                  )}
                >
                  <RefreshCw className="size-3" aria-hidden />
                  Re-pick
                </button>
              ) : null}
              {!multi && !bad ? (
                <button
                  type="button"
                  aria-pressed={picking}
                  onClick={() => onPick?.(path)}
                  aria-label={`Change ${text}`}
                  className={cn(
                    'inline-flex items-center rounded-full text-2xs font-semibold hover:bg-black/10 dark:hover:bg-white/10',
                    pickChipAction(size),
                    picking && 'bg-accent text-accent-fg hover:bg-accent',
                  )}
                >
                  {picking ? `Select ${withArticle(accepts)}` : 'Change'}
                </button>
              ) : null}
              {onRemove ? (
                <button
                  type="button"
                  onClick={() => onRemove(i)}
                  aria-label={`Remove ${text}`}
                  className={pickChipRemove(size)}
                >
                  <X className={pickChipIcon(size)} aria-hidden />
                </button>
              ) : null}
            </span>
          </li>
        );
      })}
      {showAdd ? (
        <li className="list-none">
          <button
            type="button"
            aria-pressed={picking}
            onClick={() => onPick?.(path)}
            className={pickAdd(picking, size)}
          >
            {picking ? (
              <Crosshair className="w-pulse size-3.5" aria-hidden />
            ) : (
              <Plus className="size-3.5" aria-hidden />
            )}
            {picking
              ? `Select ${withArticle(accepts)}`
              : refs.length
                ? 'Add'
                : `Pick ${withArticle(accepts)}`}
          </button>
        </li>
      ) : null}
    </ul>
  );
}
