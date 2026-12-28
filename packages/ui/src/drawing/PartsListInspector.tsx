import type { DrawingPartsList, EvalResult, Expr, PartsListColumn } from '@wren-cad/contracts';
import { Section, Segmented, Switch } from '../components/controls';
import { TablePlace } from './TableInspector';

const COLUMNS: readonly (readonly [PartsListColumn, string])[] = [
  ['item', 'Item'],
  ['quantity', 'Quantity'],
  ['partNumber', 'Part number'],
  ['name', 'Name'],
  ['configuration', 'Configuration'],
  ['description', 'Description'],
  ['material', 'Material'],
  ['massEach', 'Mass of one'],
  ['mass', 'Mass of all'],
];

export interface PartsListInspectorProps {
  table: DrawingPartsList;
  /** What it counts; one setting for the drawing, as the balloons show the same numbers. */
  level: 'top' | 'parts';
  onLevel(level: 'top' | 'parts'): void;
  /** Whether the assembly has sub-assemblies: without one the level makes no difference. */
  hasSubAssemblies: boolean;
  evaluate(expr: Expr): EvalResult;
  onChange(next: DrawingPartsList, label: string): void;
  onDelete(): void;
  size?: 'md' | 'touch';
}

/** Inspector of the parts list on a sheet: what it counts, its columns, and where it sits. */
export function PartsListInspector({
  table,
  level,
  onLevel,
  hasSubAssemblies,
  evaluate,
  onChange,
  onDelete,
  size = 'md',
}: PartsListInspectorProps) {
  const has = (c: PartsListColumn) => table.columns.includes(c);
  const toggle = (c: PartsListColumn, on: boolean) => {
    const columns = COLUMNS.map(([k]) => k).filter((k) => (k === c ? on : has(k)));
    // A table with no column draws nothing: the last one stays.
    if (columns.length > 0) onChange({ ...table, columns }, 'Edit parts list');
  };
  return (
    <div data-testid="parts-list-inspector" className="flex flex-col">
      <Section title="Parts list">
        <p className="text-2xs text-fg-muted">
          Its rows follow the assembly. Part numbers, descriptions and materials are those of the
          parts, so edit them there.
        </p>
        {hasSubAssemblies || level === 'parts' ? (
          <div className="mt-2 flex flex-col gap-1">
            <Segmented
              label="Sub-assemblies"
              size={size}
              value={level}
              onChange={onLevel}
              options={[
                { value: 'top', label: 'Top level' },
                { value: 'parts', label: 'Parts only' },
              ]}
            />
            <p className="text-2xs text-fg-subtle">The balloons of this drawing count the same.</p>
          </div>
        ) : null}
        <fieldset className="m-0 mt-2 flex flex-col gap-2 border-0 p-0">
          <legend className="sr-only">Columns</legend>
          {COLUMNS.map(([k, label]) => (
            <Switch key={k} checked={has(k)} onChange={(on) => toggle(k, on)} label={label} />
          ))}
        </fieldset>
        {has('mass') || has('massEach') ? (
          <div className="mt-2">
            <Segmented
              label="Mass unit"
              size={size}
              value={table.massUnit ?? 'g'}
              onChange={(massUnit) => onChange({ ...table, massUnit }, 'Edit parts list')}
              options={[
                { value: 'g', label: 'g' },
                { value: 'kg', label: 'kg' },
              ]}
            />
          </div>
        ) : null}
      </Section>
      <TablePlace
        table={table}
        evaluate={evaluate}
        onChange={(place) => onChange({ ...table, ...place }, 'Move table')}
        onDelete={onDelete}
        size={size}
      />
    </div>
  );
}
