import { Trash2, X } from 'lucide-react';
import { Field, fieldClass, Section } from '../components/controls';
import { ExpressionInput } from '../components/ExpressionInput';
import { Button, cn } from '../components/primitives';
import { PropertyInput } from '../inspector/PartInspector';
import { type Evaluate, Header, type Size } from './parts';

/** Along an axis of the assembly, or `other`: along one of the component's own. */
export type ExplodeDirection = 'x' | '-x' | 'y' | '-y' | 'z' | '-z' | 'other';

export interface ExplodePanelProps {
  name: string;
  /** 0 = together, 1 = apart. */
  amount: number;
  onAmount(amount: number): void;
  steps: readonly {
    id: string;
    /** What it moves: "Pin 1", "Pin 1, Pin 2 and 3 more". */
    label: string;
    direction: ExplodeDirection;
    distance: string;
    /** Why the distance is of no use. */
    error?: string;
    /** Its components are the ones selected. */
    selected: boolean;
  }[];
  /** Selects what the step moves. */
  onSelect(stepId: string): void;
  onDone(): void;
  evaluate: Evaluate;
  edit?: {
    onRename(name: string): void;
    onDirection(stepId: string, direction: ExplodeDirection): void;
    onDistance(stepId: string, expr: string): void;
    onRemove(stepId: string): void;
    onDelete(): void;
  };
  size?: Size;
}

const DIRECTIONS: readonly { value: ExplodeDirection; label: string }[] = [
  { value: 'x', label: 'X' },
  { value: '-x', label: '−X' },
  { value: 'y', label: 'Y' },
  { value: '-y', label: '−Y' },
  { value: 'z', label: 'Z' },
  { value: '-z', label: '−Z' },
];
const OTHER = { value: 'other', label: 'Its own' } as const;

/** An exploded view: how far it is open, and its steps. Dragging a component in the view adds one. */
export function ExplodePanel(props: ExplodePanelProps) {
  const { amount, steps, edit, size = 'md' } = props;
  const touch = size === 'touch';
  const percent = Math.round(amount * 100);
  return (
    <div data-testid="explode-panel">
      <Header title={props.name}>
        <p className="text-2xs text-fg-muted">
          {steps.length === 0
            ? touch
              ? 'Tap a component, then drag it out.'
              : 'Drag a component out of its place.'
            : `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}. The parts stay where they are; this is only a view.`}
        </p>
      </Header>
      {steps.length > 0 ? (
        <Section title="Apart">
          <div className={cn('flex items-center gap-3', touch && 'min-h-11')}>
            <input
              type="range"
              aria-label="Apart"
              aria-valuetext={`${percent}%`}
              min={0}
              max={1}
              step={0.005}
              value={amount}
              onChange={(e) => props.onAmount(Number(e.target.value))}
              className="w-range min-w-16 flex-1"
              data-testid="explode-amount"
            />
            <span className="tnum w-10 text-right text-ui text-fg-muted" aria-hidden>
              {percent}%
            </span>
          </div>
        </Section>
      ) : null}
      {steps.length > 0 ? (
        <Section title="Steps">
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {steps.map((s) => (
              <li key={s.id} data-step={s.id} className="flex flex-col gap-1.5">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={s.selected}
                    onClick={() => props.onSelect(s.id)}
                    className={cn(
                      'min-w-0 flex-1 truncate rounded-control px-2 text-left text-ui font-medium hover:bg-surface-2 aria-pressed:bg-accent-soft',
                      touch ? 'min-h-11' : 'min-h-7',
                    )}
                  >
                    {s.label}
                  </button>
                  {edit ? (
                    <Button
                      variant="ghost"
                      size={size}
                      aria-label={`Remove the step of ${s.label}`}
                      icon={<X className="size-4" />}
                      onClick={() => edit.onRemove(s.id)}
                    />
                  ) : null}
                </div>
                {edit ? (
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Along">
                      <select
                        aria-label={`Direction of ${s.label}`}
                        value={s.direction}
                        onChange={(e) => edit.onDirection(s.id, e.target.value as ExplodeDirection)}
                        className={cn(fieldClass, touch && 'h-11')}
                      >
                        {[...DIRECTIONS, ...(s.direction === 'other' ? [OTHER] : [])].map((d) => (
                          <option key={d.value} value={d.value}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Distance">
                      <ExpressionInput
                        label={`Distance of ${s.label}`}
                        value={s.distance}
                        // Said once: what a drag stores has its unit with it.
                        {...(/^[\d.\s-]+$/.test(s.distance) ? { unitHint: 'mm' } : {})}
                        evaluate={(e) => props.evaluate(e, 'length')}
                        onCommit={(v) => edit.onDistance(s.id, v)}
                        size={size}
                        testId="explode-distance"
                      />
                    </Field>
                  </div>
                ) : (
                  <p className="tnum px-2 text-2xs text-fg-muted">{s.distance}</p>
                )}
                {s.error ? (
                  <p role="alert" className="px-2 text-2xs leading-4 text-warning-text">
                    {s.error}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        </Section>
      ) : null}
      {edit && steps.length > 0 ? (
        <Section title="View">
          <PropertyInput
            label="Name"
            value={props.name}
            touch={touch}
            testId="explode-name"
            onCommit={edit.onRename}
          />
        </Section>
      ) : null}
      <div className="flex flex-wrap gap-2 px-4 py-3">
        <Button variant="secondary" size={size} onClick={props.onDone} data-testid="explode-done">
          Done
        </Button>
        {edit && steps.length > 0 ? (
          <Button
            variant="ghost"
            size={size}
            icon={<Trash2 className="size-4" />}
            onClick={edit.onDelete}
          >
            Delete view
          </Button>
        ) : null}
      </div>
    </div>
  );
}
