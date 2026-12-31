import { Section } from '../components/controls';
import { Button, cn } from '../components/primitives';
import { Header, type Size } from './parts';

export interface RepeatPanelProps {
  /** The component that is repeated. */
  name: string;
  /** The component the holes are in. */
  target: string;
  /** `near`: it starts in the same flat face as the hole the component is in. */
  holes: readonly { id: string; label: string; near: boolean; on: boolean }[];
  onToggle(id: string): void;
  onAll(on: boolean): void;
  onPlace(): void;
  onCancel(): void;
  size?: Size;
}

/** Which holes get a copy of a component. A click on a hole in the view does the same as a row. */
export function RepeatPanel(props: RepeatPanelProps) {
  const { name, target, holes, size = 'md' } = props;
  const touch = size === 'touch';
  const n = holes.filter((h) => h.on).length;
  const near = holes.filter((h) => h.near);
  const far = holes.filter((h) => !h.near);
  const list = (title: string, of: typeof holes) =>
    of.length === 0 ? null : (
      <Section title={title}>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {of.map((h) => (
            <li key={h.id}>
              <label
                className={cn(
                  'flex items-center gap-2.5 rounded-control px-2 text-ui hover:bg-surface-2',
                  touch ? 'min-h-11' : 'min-h-8',
                )}
              >
                <input
                  type="checkbox"
                  checked={h.on}
                  onChange={() => props.onToggle(h.id)}
                  className="size-4 shrink-0 accent-[var(--color-accent)]"
                />
                {h.label}
              </label>
            </li>
          ))}
        </ul>
      </Section>
    );
  return (
    <div data-testid="repeat-panel">
      <Header title={`Repeat ${name}`}>
        <p className="text-2xs text-fg-muted">
          On the other holes in {target} like the one it is in. Each copy gets the same mate.
        </p>
      </Header>
      {holes.length > 1 ? (
        <div className="px-4 pb-3">
          <Button variant="secondary" size={size} onClick={() => props.onAll(n < holes.length)}>
            {n < holes.length ? 'Select all' : 'Select none'}
          </Button>
        </div>
      ) : null}
      {list('On the same face', near)}
      {list(near.length > 0 ? 'On other faces' : 'Holes', far)}
      <div className="flex flex-wrap gap-2 px-4 py-3">
        <Button
          variant="primary"
          size={size}
          disabled={n === 0}
          onClick={props.onPlace}
          data-testid="repeat-place"
        >
          {n === 0 ? 'Place copies' : `Place ${n} ${n === 1 ? 'copy' : 'copies'}`}
        </Button>
        <Button variant="ghost" size={size} onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
