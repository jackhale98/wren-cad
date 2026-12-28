import type { EvalResult, Expr, Vec2 } from '@wren-cad/contracts';
import { Trash2, TriangleAlert } from 'lucide-react';
import { Section } from '../components/controls';
import { Button } from '../components/primitives';
import { SheetValueField } from './SheetValueField';

export interface BalloonInspectorProps {
  /** Its number in the parts list; undefined when it has none. */
  item?: string;
  /** The component it points at, by name; undefined when that is gone. */
  component?: string;
  /** Said instead of the usual explanation: why it needs attention, or is not drawn. */
  problem?: string;
  /** From the middle of the component in the view to the circle, sheet mm. */
  offset: Vec2;
  evaluate(expr: Expr): EvalResult;
  onOffset(offset: Vec2): void;
  onDelete(): void;
  size?: 'md' | 'touch';
}

/** Inspector of one balloon: what it points at and, as typed values, where its circle is. */
export function BalloonInspector({
  item,
  component,
  problem,
  offset,
  evaluate,
  onOffset,
  onDelete,
  size = 'md',
}: BalloonInspectorProps) {
  const [x, y] = offset;
  return (
    <div data-testid="balloon-inspector" className="flex flex-col">
      <Section title={item === undefined ? 'Balloon' : `Balloon ${item}`}>
        <p className="text-ui font-medium">{component ?? 'Missing component'}</p>
        {problem ? (
          <p
            role="status"
            className="flex items-start gap-1.5 rounded-control bg-warning-soft px-2 py-1.5 text-xs text-warning-text"
          >
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            {problem}
          </p>
        ) : (
          <p className="text-2xs text-fg-muted">
            The number is that of its row in the parts list, so it follows the assembly.
          </p>
        )}
      </Section>
      <Section title="Place on the sheet">
        <SheetValueField
          label="Right of the component (mm)"
          value={x}
          evaluate={evaluate}
          onCommit={(to) => onOffset([to, y])}
          size={size}
        />
        <SheetValueField
          label="Above the component (mm)"
          value={y}
          evaluate={evaluate}
          onCommit={(to) => onOffset([x, to])}
          size={size}
        />
        <p className="text-2xs text-fg-subtle">
          Measured from the middle of the component. Or drag the balloon on the sheet.
        </p>
      </Section>
      <Section title="Balloon">
        <Button
          variant="secondary"
          size={size}
          icon={<Trash2 className="size-4" />}
          onClick={onDelete}
          data-testid="delete-balloon"
        >
          Delete balloon
        </Button>
      </Section>
    </div>
  );
}
