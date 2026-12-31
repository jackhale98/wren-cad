import { CircleAlert, CircleCheck, CircleDashed } from 'lucide-react';
import { cn } from '../components/primitives';

export interface SketchStatusChipProps {
  status: 'solved' | 'conflicting' | 'failed';
  /** Remaining degrees of freedom (`SketchSolveResult.dof`). */
  dof: number;
  /** Nothing is drawn yet: no degrees of freedom, but nothing is constrained either. */
  empty?: boolean;
  /** Count of redundant (consistent, unnecessary) constraints. */
  redundant?: number;
  /** Opens the list of redundant constraints; the count is a button then. */
  onRedundant?(): void;
  /** When provided and the sketch is conflicting, the chip is a button that opens the conflict list. */
  onClick?(): void;
  className?: string;
}

export function describeSketchStatus(
  status: SketchStatusChipProps['status'],
  dof: number,
  empty = false,
): { label: string; tone: 'under' | 'full' | 'over' | 'failed' } {
  if (status === 'conflicting') return { label: 'Over-constrained', tone: 'over' };
  if (status === 'failed') return { label: 'Solver failed', tone: 'failed' };
  if (empty) return { label: 'Empty sketch', tone: 'under' };
  if (dof <= 0) return { label: 'Fully constrained', tone: 'full' };
  return { label: `${dof} ${dof === 1 ? 'degree' : 'degrees'} of freedom`, tone: 'under' };
}

const toneClass = {
  under: 'text-under-constrained',
  full: 'text-fully-constrained',
  over: 'text-danger',
  failed: 'text-warning',
} as const;

/** Sketch solve state: blue = free, near-black = fixed, red = over-constrained (PLAN 9.5). */
export function SketchStatusChip({
  status,
  dof,
  empty = false,
  redundant = 0,
  onRedundant,
  onClick,
  className,
}: SketchStatusChipProps) {
  const { label, tone } = describeSketchStatus(status, dof, empty);
  const Icon = tone === 'full' ? CircleCheck : tone === 'under' ? CircleDashed : CircleAlert;
  const body = (
    <>
      <Icon className={cn('size-4 shrink-0', toneClass[tone])} aria-hidden />
      <span className="tnum font-medium">{label}</span>
      {redundant > 0 ? (
        <>
          {' '}
          {onRedundant && !(onClick && tone === 'over') ? (
            <button
              type="button"
              onClick={onRedundant}
              title="Show which constraints"
              className="tnum -mr-1.5 rounded-full px-1.5 py-1 text-fg-muted underline decoration-dotted underline-offset-2 hover:bg-surface-2 hover:text-fg"
            >
              {redundant} redundant
            </button>
          ) : (
            <span className="tnum text-fg-muted">· {redundant} redundant</span>
          )}
        </>
      ) : null}
    </>
  );
  const cls = cn(
    'w-panel pointer-events-auto inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs text-fg',
    className,
  );
  if (onClick && tone === 'over') {
    return (
      <button
        type="button"
        onClick={onClick}
        data-state={tone}
        className={cn(cls, 'hover:brightness-95')}
      >
        {body}
      </button>
    );
  }
  return (
    <div role="status" data-state={tone} data-testid="sketch-status" className={cls}>
      {body}
    </div>
  );
}
