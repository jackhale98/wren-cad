import type { MateType } from '@wren-cad/contracts';
import {
  Anchor,
  Copy,
  CopyPlus,
  Expand,
  FlipVertical2,
  Link2,
  ListOrdered,
  PackageOpen,
  Plus,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { useId, useState } from 'react';
import { Field, fieldClass, Section, Switch } from '../components/controls';
import { ExpressionInput } from '../components/ExpressionInput';
import { Button, cn } from '../components/primitives';
import { mateTools } from '../components/tools';
import { MassReadout, PropertyInput } from '../inspector/PartInspector';
import { mateLook } from './mateLook';
import {
  type AssemblyMassProps,
  Attention,
  type AttentionProps,
  type Evaluate,
  Header,
  massLine,
  missingMass,
  Note,
  type Size,
} from './parts';

export type Axis = 0 | 1 | 2;
const AXES = ['X', 'Y', 'Z'] as const;

/* ------------------------------------------------------------------------- mass */

function AssemblyMass({ mass }: { mass: AssemblyMassProps }) {
  const missing = mass.pending ? null : missingMass(mass);
  return (
    <Section title="Mass">
      {mass.total || mass.pending ? (
        <MassReadout
          {...(mass.total ? { mass: mass.total } : {})}
          hasMaterial
          pending={mass.pending}
        />
      ) : null}
      {missing ? (
        <p
          className={cn(
            'text-2xs leading-4',
            mass.broken?.length ? 'text-warning-text' : 'text-fg-muted',
          )}
          data-testid="mass-missing"
        >
          {missing}
        </p>
      ) : null}
    </Section>
  );
}

function MassLine({ mass }: { mass: AssemblyMassProps | undefined }) {
  const text = massLine(mass);
  return text === null ? null : (
    <p className="tnum text-2xs text-fg-muted" data-testid="instance-mass">
      {text}
    </p>
  );
}

/* ------------------------------------------------------------------------- nothing selected */

export interface AssemblyOverviewProps {
  name: string;
  components: number;
  mates: number;
  /** Independent ways it can still move; absent while that is not known. */
  freedom?: number;
  /** Rows of the tree that need attention. */
  attention: number;
  /** The part being built now. */
  building?: string | null;
  onInsert?(): void;
  onFasten?(): void;
  /** Builds the parts that failed again. */
  onRetry?(): void;
  /** Absent while the assembly is empty. */
  mass?: AssemblyMassProps;
  /** What a parts list says about it as a sub-assembly. `onChange` absent: read only. */
  properties?: {
    partNumber: string;
    description: string;
    generatedPartNumber: string;
    onChange?(patch: { partNumber?: string; description?: string }): void;
  };
  onPartsList?(): void;
  explodedViews?: readonly { id: string; name: string }[];
  onOpenView?(id: string): void;
  onNewView?(): void;
  size?: Size;
}

export function AssemblyOverview(props: AssemblyOverviewProps) {
  const { name, components, mates, attention, building, size = 'md' } = props;
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  return (
    <div data-testid="assembly-overview">
      <Header title={name}>
        <p className="tnum text-2xs text-fg-muted">
          {count(components, 'component')} · {count(mates, 'mate')}
        </p>
        {props.freedom !== undefined && components > 0 ? (
          <p className="tnum text-2xs text-fg-muted" data-testid="assembly-freedom">
            {props.freedom === 0
              ? 'Nothing can move'
              : `${props.freedom} ${props.freedom === 1 ? 'degree' : 'degrees'} of freedom`}
          </p>
        ) : null}
      </Header>
      {building ? <Note tone="muted">Building {building}…</Note> : null}
      {attention > 0 ? (
        <Note tone="warning">
          {attention === 1
            ? 'One row in the tree needs attention.'
            : `${attention} rows in the tree need attention.`}
        </Note>
      ) : null}
      {props.onInsert || props.onRetry ? (
        <div className="flex flex-wrap gap-2 px-4 pb-4">
          {props.onInsert ? (
            <Button
              variant={components === 0 ? 'primary' : 'secondary'}
              size={size}
              icon={<Plus className="size-4" />}
              onClick={props.onInsert}
            >
              Insert
            </Button>
          ) : null}
          {props.onFasten && components > 1 ? (
            <Button
              variant="secondary"
              size={size}
              icon={<Link2 className="size-4" />}
              onClick={props.onFasten}
            >
              Fasten
            </Button>
          ) : null}
          {props.onRetry ? (
            <Button variant="secondary" size={size} onClick={props.onRetry}>
              Try again
            </Button>
          ) : null}
        </div>
      ) : null}
      {props.properties ? <Properties {...props.properties} size={size} /> : null}
      {props.mass ? <AssemblyMass mass={props.mass} /> : null}
      {components > 0 && props.onPartsList ? (
        <Section title="Parts list">
          <div>
            <Button
              variant="secondary"
              size={size}
              icon={<ListOrdered className="size-4" />}
              onClick={props.onPartsList}
            >
              Show parts list
            </Button>
          </div>
        </Section>
      ) : null}
      <ExplodedViews {...props} />
    </div>
  );
}

function Properties({
  partNumber,
  description,
  generatedPartNumber,
  onChange,
  size,
}: NonNullable<AssemblyOverviewProps['properties']> & { size: Size }) {
  const touch = size === 'touch';
  if (!onChange && partNumber === '' && description === '') return null;
  return (
    <Section title="Properties">
      {onChange ? (
        <>
          <PropertyInput
            label="Part number"
            value={partNumber}
            placeholder={generatedPartNumber}
            touch={touch}
            testId="prop-part-number"
            onCommit={(v) => onChange({ partNumber: v })}
          />
          <PropertyInput
            label="Description"
            value={description}
            touch={touch}
            testId="prop-description"
            onCommit={(v) => onChange({ description: v })}
          />
        </>
      ) : (
        <p className="text-ui">{[partNumber, description].filter(Boolean).join(' · ')}</p>
      )}
    </Section>
  );
}

function ExplodedViews(props: AssemblyOverviewProps) {
  const { explodedViews = [], onOpenView, onNewView, size = 'md' } = props;
  if (props.components < 2 || (explodedViews.length === 0 && !onNewView)) return null;
  return (
    <Section title="Exploded views">
      {explodedViews.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {explodedViews.map((v) => (
            <li key={v.id}>
              <button
                type="button"
                onClick={() => onOpenView?.(v.id)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-control bg-surface-2 px-2.5 text-left text-ui hover:bg-surface-3',
                  size === 'touch' ? 'min-h-11' : 'min-h-8',
                )}
              >
                <Expand className="size-4 shrink-0 text-fg-muted" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{v.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {onNewView ? (
        <div>
          <Button
            variant="secondary"
            size={size}
            icon={<Plus className="size-4" />}
            onClick={onNewView}
          >
            New exploded view
          </Button>
        </div>
      ) : null}
    </Section>
  );
}

/* ------------------------------------------------------------------------- a component */

export interface MateLink {
  id: string;
  name: string;
  type: MateType;
  between: string;
  attention?: boolean;
}

export interface InstanceInspectorProps extends AttentionProps {
  name: string;
  kind: 'part' | 'assembly';
  source: string;
  state: 'ok' | 'building' | 'attention';
  /** Where its origin is, as numbers in `unit` (what a bare number means in this document). */
  position: readonly [string, string, string];
  unit: string;
  fixed: boolean;
  /** What its mates leave it: "Can turn about 1 axis". */
  freedom?: string;
  /** The configurations of what it shows; absent when it has none. */
  configurations?: { options: readonly { id: string; name: string }[]; value: string | null };
  mates: readonly MateLink[];
  mass?: AssemblyMassProps;
  onOpen(): void;
  onSelectMate(id: string): void;
  evaluate: Evaluate;
  edit?: {
    onFixed(on: boolean): void;
    onMove(axis: Axis, expr: string): void;
    /** By this angle, about an axis through its origin. */
    onTurn(axis: Axis, expr: string): void;
    onConfiguration(id: string | null): void;
    onDuplicate(): void;
    /** Absent when it is not fastened to a hole that has others like it. */
    onRepeat?(): void;
    onDelete(): void;
    /** Why it cannot move ("Bracket 1 is fixed in place"); absent when it can. */
    held?: string;
  };
  size?: Size;
}

export function InstanceInspector(props: InstanceInspectorProps) {
  const { edit, size = 'md', position, configurations } = props;
  const held = useId();
  const noun = props.kind === 'part' ? 'part' : 'assembly';
  return (
    <div data-testid="instance-inspector">
      <Header title={props.name}>
        <p className="truncate text-2xs text-fg-muted">
          {props.kind === 'part' ? 'Part' : 'Assembly'}: {props.source}
        </p>
        <MassLine mass={props.mass} />
      </Header>
      {props.state === 'attention' && props.message ? (
        <Attention of={props} />
      ) : props.state === 'building' ? (
        <Note tone="muted">Building {props.source}…</Note>
      ) : null}
      <div className="flex flex-wrap gap-2 px-4 pb-3">
        <Button
          variant="secondary"
          size={size}
          icon={<PackageOpen className="size-4" />}
          onClick={props.onOpen}
        >
          Open {noun}
        </Button>
        {edit ? (
          <Button
            variant="secondary"
            size={size}
            icon={<Copy className="size-4" />}
            onClick={edit.onDuplicate}
          >
            Duplicate
          </Button>
        ) : null}
        {edit?.onRepeat ? (
          <Button
            variant="secondary"
            size={size}
            icon={<CopyPlus className="size-4" />}
            onClick={edit.onRepeat}
            data-testid="instance-repeat"
          >
            Repeat on other holes
          </Button>
        ) : null}
      </div>
      {configurations && edit ? (
        <Section title="Configuration">
          <select
            aria-label="Configuration"
            value={configurations.value ?? ''}
            onChange={(e) => edit.onConfiguration(e.target.value === '' ? null : e.target.value)}
            className={cn(fieldClass, size === 'touch' && 'h-11')}
          >
            <option value="">Default</option>
            {configurations.options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Section>
      ) : null}
      <Section title="Position">
        {edit ? (
          <Switch
            label="Fixed in place"
            checked={props.fixed}
            onChange={edit.onFixed}
            className={size === 'touch' ? 'min-h-11' : 'min-h-8'}
          />
        ) : props.fixed ? (
          <p className="flex items-center gap-1.5 text-ui text-fg-muted">
            <Anchor className="size-4" aria-hidden /> Fixed in place
          </p>
        ) : null}
        {props.freedom ? (
          <p className="text-ui leading-5 text-fg-muted" data-testid="instance-freedom">
            {props.freedom}
          </p>
        ) : null}
        <fieldset
          className="m-0 grid min-w-0 grid-cols-3 gap-2 border-0 p-0"
          aria-describedby={edit?.held ? held : undefined}
        >
          <legend className="sr-only">Position</legend>
          {AXES.map((axis, k) => (
            <Field key={axis} label={`${axis} (${props.unit})`}>
              {edit ? (
                <ExpressionInput
                  label={`Position ${axis}`}
                  value={position[k] as string}
                  evaluate={(e) => props.evaluate(e, 'length')}
                  onCommit={(v) => edit.onMove(k as Axis, v)}
                  disabled={edit.held !== undefined}
                  showValue={false}
                  paramLinks="off"
                  size={size}
                  testId={`position-${axis}`}
                />
              ) : (
                <span className="tnum text-ui">{position[k]}</span>
              )}
            </Field>
          ))}
        </fieldset>
        {edit?.held ? (
          <p id={held} className="text-2xs leading-4 text-fg-muted">
            {edit.held}
          </p>
        ) : null}
        {edit && !edit.held ? (
          <Turn evaluate={props.evaluate} onTurn={edit.onTurn} size={size} />
        ) : null}
      </Section>
      {props.mates.length > 0 ? (
        <Section title="Mates">
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {props.mates.map((m) => {
              const { Icon } = mateLook(m.type);
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => props.onSelectMate(m.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-control bg-surface-2 px-2.5 py-1 text-left hover:bg-surface-3',
                      size === 'touch' ? 'min-h-11' : 'min-h-9',
                    )}
                  >
                    {m.attention ? (
                      <TriangleAlert className="size-4 shrink-0 text-warning-text" aria-hidden />
                    ) : (
                      <Icon className="size-4 shrink-0 text-fg-muted" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui leading-5">{m.name}</span>
                      <span className="block truncate text-2xs leading-4 text-fg-muted">
                        {m.between}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      ) : null}
      {edit ? (
        <div className="px-4 py-3">
          <Button
            variant="ghost"
            size={size}
            icon={<Trash2 className="size-4" />}
            onClick={edit.onDelete}
          >
            Delete component
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Turns by an angle: a step of its own, not a value the component keeps. */
function Turn({
  evaluate,
  onTurn,
  size,
}: {
  evaluate: Evaluate;
  onTurn(axis: Axis, expr: string): void;
  size: Size;
}) {
  const [by, setBy] = useState('90 deg');
  return (
    <Field label="Turn by">
      <div className="flex items-center gap-2">
        <ExpressionInput
          label="Turn by"
          value={by}
          evaluate={(e) => evaluate(e, 'angle')}
          onCommit={setBy}
          showValue={false}
          paramLinks="off"
          size={size}
          className="min-w-0 flex-1"
          testId="turn-by"
        />
        {AXES.map((axis, k) => (
          <Button
            key={axis}
            variant="secondary"
            size={size}
            aria-label={`Turn about ${axis}`}
            onClick={() => onTurn(k as Axis, by)}
          >
            {axis}
          </Button>
        ))}
      </div>
    </Field>
  );
}

/** Several components at once: what can be done to all of them. */
export function InstancesInspector({
  count,
  allFixed,
  mass,
  edit,
  size = 'md',
}: {
  count: number;
  allFixed: boolean;
  /** Of all of them together. */
  mass?: AssemblyMassProps;
  edit?: { onFixed(on: boolean): void; onDuplicate(): void; onHide(): void; onDelete(): void };
  size?: Size;
}) {
  return (
    <div data-testid="instances-inspector">
      <Header title={`${count} components`}>
        <MassLine mass={mass} />
      </Header>
      {edit ? (
        <div className="flex flex-col items-start gap-2 px-4 pb-4">
          <Switch
            label="Fixed in place"
            checked={allFixed}
            onChange={edit.onFixed}
            className={size === 'touch' ? 'min-h-11' : 'min-h-8'}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size={size}
              icon={<Copy className="size-4" />}
              onClick={edit.onDuplicate}
            >
              Duplicate
            </Button>
            <Button variant="secondary" size={size} onClick={edit.onHide}>
              Hide
            </Button>
            <Button
              variant="ghost"
              size={size}
              icon={<Trash2 className="size-4" />}
              onClick={edit.onDelete}
            >
              Delete
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------------- a mate */

/** A value a mate leaves free, as text in the document's unit. */
export type FreeValue = 'distance' | 'angle';

export interface MateInspectorProps extends AttentionProps {
  name: string;
  type: MateType;
  suppressed: boolean;
  state: 'ok' | 'attention' | 'pending';
  /** Something worth knowing about a mate that holds: "Fasten 1 already holds all of this." */
  note?: string;
  a: string;
  b: string;
  /** What the type holds; a value it does not use is absent. */
  flip?: boolean;
  distance?: string;
  angle?: string;
  /** Where it is now on what the type leaves free. */
  free?: Partial<Record<FreeValue, string>>;
  /** What a bare length means in this document. */
  unit: string;
  /** The side being picked again. */
  picking: 'a' | 'b' | null;
  /** It was just made: it can be kept as it is now, or taken back as a whole. */
  making?: { onDone(): void; onCancel(): void };
  evaluate: Evaluate;
  edit?: {
    onType(type: MateType): void;
    onFlip(): void;
    onDistance(expr: string): void;
    onAngle(expr: string): void;
    /** Moves the components there, once: nothing holds them there. */
    onDrive(key: FreeValue, expr: string): void;
    onRepick(side: 'a' | 'b'): void;
    onSuppressed(on: boolean): void;
    onDelete(): void;
  };
  size?: Size;
}

const VALUES = [
  { key: 'distance', label: 'Distance', free: 'Along the axis', unit: 'mm' },
  { key: 'angle', label: 'Angle', free: 'About the axis', unit: 'deg' },
] as const;

export function MateInspector(props: MateInspectorProps) {
  const { edit, free, size = 'md' } = props;
  const held = VALUES.filter(({ key }) => props[key] !== undefined);
  const moving = VALUES.filter(({ key }) => free?.[key] !== undefined);
  const dimension = (key: FreeValue) => (key === 'angle' ? 'angle' : 'length');
  return (
    <div data-testid="mate-inspector" data-state={props.state}>
      <Header title={props.name}>
        {edit && !props.suppressed ? null : (
          <p className="text-2xs text-fg-muted">
            {mateLook(props.type).label}
            {props.suppressed ? ' · Suppressed' : ''}
          </p>
        )}
      </Header>
      {props.state === 'attention' ? (
        <Attention of={props} otherwise="This mate needs attention." />
      ) : props.state === 'pending' && !props.suppressed ? (
        <Note tone="muted">Waiting for a part to be built…</Note>
      ) : props.note ? (
        <Note tone="info">{props.note}</Note>
      ) : null}
      {edit ? (
        <Section title="Type">
          <select
            aria-label="Type"
            value={props.type}
            onChange={(e) => edit.onType(e.target.value as MateType)}
            className={cn(fieldClass, size === 'touch' && 'h-11')}
          >
            {mateTools.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </Section>
      ) : null}
      <Section title="Between">
        {(['a', 'b'] as const).map((side) => (
          <div key={side} className="flex items-center gap-2" data-side={side}>
            <span className="min-w-0 flex-1 truncate text-ui" title={props[side]}>
              {props[side]}
            </span>
            {edit ? (
              <Button
                variant={props.picking === side ? 'primary' : 'secondary'}
                size={size}
                aria-pressed={props.picking === side}
                aria-label={`Pick ${side === 'a' ? 'the first' : 'the second'} side again`}
                onClick={() => edit.onRepick(side)}
              >
                {props.picking === side ? 'Picking…' : 'Pick again'}
              </Button>
            ) : null}
          </div>
        ))}
      </Section>
      {held.length > 0 || (edit && props.flip !== undefined) ? (
        <Section title="Placement">
          {held.map(({ key, label, unit }) => (
            <Field key={key} label={label}>
              {edit ? (
                <ExpressionInput
                  label={label}
                  value={props[key] ?? ''}
                  placeholder={`0 ${unit}`}
                  unitHint={unit}
                  allowEmpty
                  evaluate={(e) => props.evaluate(e, dimension(key))}
                  onCommit={key === 'angle' ? edit.onAngle : edit.onDistance}
                  size={size}
                  testId={`mate-${key}`}
                />
              ) : (
                <span className="tnum text-ui">{props[key] || `0 ${unit}`}</span>
              )}
            </Field>
          ))}
          {edit && props.flip !== undefined ? (
            <div>
              <Button
                variant="secondary"
                size={size}
                aria-pressed={props.flip}
                icon={<FlipVertical2 className="size-4" />}
                onClick={edit.onFlip}
              >
                Flip
              </Button>
            </div>
          ) : null}
        </Section>
      ) : null}
      {moving.length > 0 ? (
        <Section title="Moves freely">
          {moving.map(({ key, free: label }) => {
            const unit = key === 'angle' ? 'deg' : props.unit;
            return (
              <Field key={key} label={`${label} (${unit})`}>
                {edit ? (
                  <ExpressionInput
                    label={label}
                    value={free?.[key] ?? ''}
                    evaluate={(e) => props.evaluate(e, dimension(key))}
                    onCommit={(v) => edit.onDrive(key, v)}
                    showValue={false}
                    paramLinks="off"
                    size={size}
                    testId={`free-${key}`}
                  />
                ) : (
                  <span className="tnum text-ui">{free?.[key]}</span>
                )}
              </Field>
            );
          })}
          {edit ? (
            <p className="text-2xs leading-4 text-fg-muted">
              Where it is now. A value moves it there; dragging still moves it on.
            </p>
          ) : null}
        </Section>
      ) : null}
      {props.making ? (
        <div className="flex gap-2 px-4 py-3">
          <Button
            variant="primary"
            size={size}
            data-testid="mate-done"
            onClick={props.making.onDone}
          >
            Done
          </Button>
          <Button variant="ghost" size={size} onClick={props.making.onCancel}>
            Cancel
          </Button>
        </div>
      ) : edit ? (
        <div className="flex gap-2 px-4 py-3">
          <Button variant="ghost" size={size} onClick={() => edit.onSuppressed(!props.suppressed)}>
            {props.suppressed ? 'Unsuppress' : 'Suppress'}
          </Button>
          <Button
            variant="ghost"
            size={size}
            icon={<Trash2 className="size-4" />}
            onClick={edit.onDelete}
          >
            Delete mate
          </Button>
        </div>
      ) : null}
    </div>
  );
}
