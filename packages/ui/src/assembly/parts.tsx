/** Pieces the assembly's panels share. */

import { Info, LoaderCircle, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ExpressionInputProps } from '../components/ExpressionInput';
import { cn } from '../components/primitives';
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
}

/** What the mass is without, in words; null when it is all there. */
export function missingMass(m: AssemblyMassProps): string | null {
  const parts = [
    ...(m.noMaterial.length > 0
      ? [`${listed(m.noMaterial)} ${m.noMaterial.length === 1 ? 'has' : 'have'} no material`]
      : []),
    ...(m.unknown.length > 0 ? [`${listed(m.unknown)} could not be weighed`] : []),
  ];
  if (parts.length === 0) return null;
  const none = m.total?.mass === undefined;
  return `${none ? 'No mass' : 'Not in the mass'}: ${parts.join('; ')}.`;
}

/** One line under a name: "120 g", or "1.2 cm³, no material". */
export function massLine(m: AssemblyMassProps | undefined): string | null {
  if (!m?.total || m.pending) return null;
  const { mass, volume } = m.total;
  if (mass === undefined) return `${defaultMassFormat.volume(volume)}, no material`;
  const without = [...m.noMaterial, ...m.unknown];
  const text = defaultMassFormat.mass(mass);
  return without.length > 0 ? `${text}, without ${listed(without)}` : text;
}
