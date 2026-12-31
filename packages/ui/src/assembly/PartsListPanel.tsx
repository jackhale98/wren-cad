import { FileDown, TriangleAlert } from 'lucide-react';
import { Segmented } from '../components/controls';
import { Button, cn } from '../components/primitives';
import { formatMass } from '../format';
import { type AssemblyMassProps, Header, massLine, missingMass, type Size } from './parts';

/** One row: a part or a sub-assembly, in one configuration. */
export interface PartsListItem {
  id: string;
  item: number;
  quantity: number;
  name: string;
  /** Part number, description, material: what there is of them. */
  details: readonly string[];
  /** kg of one; absent when it is not known. */
  mass?: number;
  /** What it shows is no longer in the project. */
  missing?: boolean;
}

export interface PartsListPanelProps {
  rows: readonly PartsListItem[];
  /** The row whose components are shown in the view. */
  selected: string | null;
  onSelect(id: string | null): void;
  onHover?(id: string | null): void;
  /** Absent without sub-assemblies: both levels are the same then. */
  level?: { value: 'top' | 'parts'; onChange(level: 'top' | 'parts'): void };
  /** Of the whole assembly. */
  mass?: AssemblyMassProps;
  /** Saves the list as a CSV file. */
  onExport(): void;
  onDone(): void;
  size?: Size;
}

/**
 * What the assembly is made of. A press on a row shows its components in the view; a press on a
 * component in the view finds its row.
 */
export function PartsListPanel(props: PartsListPanelProps) {
  const { rows, selected, level, mass, size = 'md' } = props;
  const touch = size === 'touch';
  const count = rows.reduce((n, r) => n + r.quantity, 0);
  const missing = mass && !mass.pending ? missingMass(mass) : null;
  const total = massLine(mass && { ...mass, noMaterial: [], unknown: [], broken: [] });
  return (
    <div data-testid="parts-list">
      <Header title="Parts list">
        <p className="tnum text-2xs text-fg-muted">
          {rows.length} {rows.length === 1 ? 'item' : 'items'} · {count} in all
        </p>
      </Header>
      {level ? (
        <div className="px-4 pb-3">
          <Segmented
            label="Sub-assemblies"
            size={size}
            value={level.value}
            onChange={level.onChange}
            options={[
              { value: 'top', label: 'Top level' },
              { value: 'parts', label: 'Parts only' },
            ]}
          />
        </div>
      ) : null}
      {rows.length === 0 ? (
        <p className="px-4 pb-3 text-ui text-fg-muted">Nothing is in this assembly yet.</p>
      ) : (
        <ol className="m-0 flex list-none flex-col border-t border-border p-0">
          {rows.map((r) => (
            <li key={r.id} className="border-b border-border">
              <button
                type="button"
                data-item={r.item}
                aria-pressed={r.id === selected}
                onClick={() => props.onSelect(r.id === selected ? null : r.id)}
                onPointerEnter={(e) => {
                  if (e.pointerType === 'mouse') props.onHover?.(r.id);
                }}
                onPointerLeave={() => props.onHover?.(null)}
                className={cn(
                  'flex w-full items-start gap-2.5 px-4 py-2 text-left text-ui transition-colors duration-fast hover:bg-surface-2 aria-pressed:bg-accent-soft',
                  touch ? 'min-h-12' : 'min-h-9',
                )}
              >
                <span className="tnum w-5 shrink-0 text-right leading-5 text-fg-muted">
                  {r.item}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 leading-5 font-medium">
                    {r.missing ? (
                      <TriangleAlert className="size-4 shrink-0 text-warning-text" aria-hidden />
                    ) : null}
                    <span className="truncate" title={r.name}>
                      {r.name}
                    </span>
                  </span>
                  {r.missing || r.details.length > 0 ? (
                    <span className="block text-2xs leading-4 text-fg-muted">
                      {r.missing ? 'Not in this project any more' : r.details.join(' · ')}
                    </span>
                  ) : null}
                </span>
                <span className="tnum shrink-0 text-right">
                  <span className="block leading-5 font-medium">
                    <span className="sr-only">Quantity </span>
                    <span aria-hidden>× </span>
                    {r.quantity}
                  </span>
                  {r.mass === undefined ? null : (
                    <span className="block text-2xs leading-4 text-fg-muted">
                      {formatMass(r.mass * r.quantity)}
                      {r.quantity > 1 ? ' in all' : ''}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {total && mass?.total?.mass !== undefined ? (
        <p className="tnum flex justify-between px-4 pt-2.5 text-ui font-medium">
          <span>Total mass</span>
          <span data-testid="parts-list-mass">{total}</span>
        </p>
      ) : null}
      {missing ? (
        <p className="px-4 pt-1 text-2xs leading-4 text-fg-muted" data-testid="mass-missing">
          {missing}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2 px-4 py-3">
        <Button
          variant="secondary"
          size={size}
          onClick={props.onDone}
          data-testid="parts-list-done"
        >
          Done
        </Button>
        {rows.length > 0 ? (
          <Button
            variant="secondary"
            size={size}
            icon={<FileDown className="size-4" />}
            onClick={props.onExport}
          >
            Save as CSV
          </Button>
        ) : null}
      </div>
    </div>
  );
}
