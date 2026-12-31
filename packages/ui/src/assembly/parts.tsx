/** Pieces the assembly's panels share. */

import { Info, LoaderCircle, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ExpressionInputProps } from '../components/ExpressionInput';
import { cn } from '../components/primitives';
import { formatMass } from '../format';
import type { AttentionSentence } from '../inspector/attentionMessage';
import { CauseSentence } from '../inspector/CauseSentence';
import { defaultMassFormat, type MassSummary } from '../inspector/PartInspector';

export type Size = 'md' | 'touch';
export type Evaluate = (
  expr: string,
  dimension: 'length' | 'angle',
) => ReturnType<NonNullable<ExpressionInputProps['evaluate']>>;

export function Header({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="px-4 pt-3.5 pb-3">
      <h2 className="truncate text-sm leading-5 font-semibold" title={title}>
        {title}
      </h2>
      {children}
    </header>
  );
}

/** `muted`: something is being built; `info`: worth knowing, nothing to do. */
export function Note({
  tone,
  children,
}: {
  tone: 'warning' | 'muted' | 'info';
  children: ReactNode;
}) {
  return (
    <p
      role={tone === 'warning' ? 'alert' : 'status'}
      data-testid="assembly-note"
      className={cn(
        'mx-4 mb-3 flex items-start gap-2 rounded-control px-2.5 py-2 text-ui leading-5',
        tone === 'warning' ? 'bg-warning-soft text-warning-text' : 'bg-surface-2 text-fg-muted',
      )}
    >
      {tone === 'warning' ? (
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      ) : tone === 'info' ? (
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
      ) : (
        <LoaderCircle
          className="mt-0.5 size-4 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden
        />
      )}
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** Why something needs attention; the feature it names, if any, is a link that opens it. */
export function Attention({ of, otherwise }: { of: AttentionProps; otherwise?: string }) {
  const { message = otherwise, cause, onOpenFeature } = of;
  return (
    <Note tone="warning">
      {cause ? (
        <CauseSentence
          sentence={cause}
          verb="Open"
          {...(onOpenFeature ? { onSelectFeature: onOpenFeature } : {})}
        />
      ) : (
        message
      )}
    </Note>
  );
}

export interface AttentionProps {
  message?: string;
  /** `message` as a sentence with the feature to look at. */
  cause?: AttentionSentence;
  onOpenFeature?(id: string): void;
}

/** "A", "A and B", "A, B and 3 more". */
export const listed = (names: readonly string[]): string =>
  names.length < 3
    ? names.join(' and ')
    : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;

export interface AssemblyMassProps {
  /** Absent without a solid. */
  total?: MassSummary;
  /** Parts are still being weighed: no number is shown that would grow. */
  pending: boolean;
  /** Parts without a material, and parts that could not be weighed: the total is without them. */
  noMaterial: readonly string[];
  unknown: readonly string[];
  /** Parts with a feature that did not work: the total has them only as far as they were built. */
  broken?: readonly string[];
}

/** "Lid has errors", "Lid and Base have errors"; null when none has. */
const withErrors = ({ broken = [] }: AssemblyMassProps): string | null =>
  broken.length === 0 ? null : `${listed(broken)} ${broken.length === 1 ? 'has' : 'have'} errors`;

/** What the mass is without, in words; null when it is all there. */
export function missingMass(m: AssemblyMassProps): string | null {
  const parts = [
    ...(m.noMaterial.length > 0
      ? [`${listed(m.noMaterial)} ${m.noMaterial.length === 1 ? 'has' : 'have'} no material`]
      : []),
    ...(m.unknown.length > 0 ? [`${listed(m.unknown)} could not be weighed`] : []),
  ];
  const none = m.total?.mass === undefined;
  const errors = withErrors(m);
  const lines = [
    ...(errors ? [`Incomplete: ${errors}.`] : []),
    ...(parts.length > 0 ? [`${none ? 'No mass' : 'Not in the mass'}: ${parts.join('; ')}.`] : []),
  ];
  return lines.length > 0 ? lines.join(' ') : null;
}

/** One line under a name: "120 g", or "1.2 cm³, no material". */
export function massLine(m: AssemblyMassProps | undefined): string | null {
  if (!m?.total || m.pending) return null;
  const { mass, volume } = m.total;
  if (mass === undefined) return `${defaultMassFormat.volume(volume)}, no material`;
  const without = [...m.noMaterial, ...m.unknown];
  const text = formatMass(mass);
  const errors = withErrors(m);
  return [
    text,
    ...(errors ? [`incomplete: ${errors}`] : []),
    ...(without.length > 0 ? [`without ${listed(without)}`] : []),
  ].join(', ');
}
