/**
 * The sizes of the shape being drawn, at the pointer: its width and height, its diameter, a line's
 * length and angle, as they are now. A digit types into the first, Tab goes on to the next, Enter
 * places the point; what is typed holds while the pointer still gives the side and the rest
 * (../sketch/sizes.ts). Lazy: sketch mode only.
 */

import type { EvalResult } from '@wren-cad/contracts';
import { Button, cn, ExpressionInput } from '@wren-cad/ui';
import { type KeyboardEvent, useEffect, useRef } from 'react';
import type { SketchSession } from '../app/sketch-session';
import type { Workbench } from '../app/workbench';
import type { DrawState } from '../sketch/draw';
import { type DrawSize, drawStep, isSized, sizesOf } from '../sketch/sizes';

/** Keys that begin a value. A letter is a tool's shortcut; a parameter's name goes in after Tab. */
const STARTS_VALUE = /^[\d.,(]$/;

/** Focus is somewhere that has its own use for the keyboard. */
const inUse = (t: EventTarget | null) =>
  t instanceof Element &&
  t.closest(
    'input, textarea, select, button, a[href], [contenteditable="true"], [role="menu"], [role="dialog"], [role="listbox"]',
  ) !== null;

const shown = (s: DrawSize): string => {
  if (Math.abs(s.value) < 1e-9 && s.kind === 'length') return '';
  const v = s.kind === 'angle' ? (s.value * 180) / Math.PI : s.value;
  return `${Math.round(v * 100) / 100} ${s.kind === 'angle' ? 'deg' : 'mm'}`;
};

const fieldsIn = (box: HTMLElement | null) => [
  ...(box?.querySelectorAll<HTMLInputElement>('input') ?? []),
];
const enter = (f: HTMLInputElement | undefined) => {
  f?.focus();
  f?.select();
};

/** The sizes beside the pointer, kept inside the view. */
const WIDTH = 148;

export default function SketchSizes({
  wb,
  session,
  draw,
  at,
  touch,
}: {
  wb: Workbench;
  session: SketchSession;
  draw: DrawState;
  /** The pointer in the overlay's px. A finger has none between taps: the fields stay at the top. */
  at: { x: number; y: number } | null;
  touch: boolean;
}) {
  const box = useRef<HTMLFieldSetElement>(null);
  const step = drawStep(draw);
  const sizes = sizesOf(draw);
  const present = sizes.length > 0;

  useEffect(() => {
    if (!present) return;
    const on = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || inUse(e.target)) return;
      const fields = fieldsIn(box.current);
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        enter(e.shiftKey ? fields.at(-1) : fields[0]);
      } else if (STARTS_VALUE.test(e.key)) {
        // Not prevented: the key goes into the field that has the focus by then.
        e.stopPropagation();
        enter(fields[0]);
      }
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [present]);

  if (!present) return null;

  const evaluate =
    (s: DrawSize) =>
    (expr: string): EvalResult => {
      const r = wb.evaluate(expr, s.kind);
      return r.ok && s.kind === 'length' && !(typeof r.value === 'number' && r.value > 0)
        ? { ok: false, error: { message: 'Type a size greater than zero' } }
        : r;
    };
  const type = (s: DrawSize, expr: string) => {
    const r = evaluate(s)(expr);
    if (r.ok && typeof r.value === 'number')
      session.typeSize(step, s.key, { expr, value: r.value });
  };

  // The list of parameters takes its own Enter, Tab and Esc.
  const listOpen = () => document.activeElement?.getAttribute('aria-expanded') === 'true';
  let list = false;
  const onKeyDown = (e: KeyboardEvent) => {
    if (list) return;
    const fields = fieldsIn(box.current);
    if (e.key === 'Tab') {
      e.preventDefault();
      const i = fields.indexOf(e.target as HTMLInputElement);
      enter(fields[(i + (e.shiftKey ? -1 : 1) + fields.length) % fields.length]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!box.current?.querySelector('[data-invalid]')) session.placeSized();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      (e.target as HTMLElement).blur();
      if (isSized(draw)) for (const s of sizes) session.typeSize(step, s.key, null);
      else session.escapeTool();
    }
  };

  const width = (wb.canvas?.clientWidth ?? 1e4) - WIDTH;
  const height = (wb.canvas?.clientHeight ?? 1e4) - 90;
  return (
    <fieldset
      ref={box}
      // One set of fields per point: what was typed for the last one stays with it.
      key={step}
      data-testid="draw-sizes"
      aria-label="Sizes of the shape"
      onKeyDownCapture={() => {
        list = listOpen();
      }}
      onKeyDown={onKeyDown}
      className={cn(
        'absolute z-[2] m-0 flex min-w-0 border-0 p-0',
        // The mouse draws through them. A finger has to reach them, so they are not where it draws:
        // beside the last point they would take the tap that is meant for the next one.
        touch ? 'pointer-events-auto gap-1.5' : 'pointer-events-none flex-col gap-1',
      )}
      style={
        touch
          ? {
              left: 'var(--chrome-left, 0.75rem)',
              top: 'calc(var(--chrome-top, 3.5rem) + 6rem)',
            }
          : {
              width: WIDTH,
              left: Math.max(8, Math.min((at?.x ?? 0) + 22, width)),
              top: Math.max(8, Math.min((at?.y ?? 0) + 40, height)),
            }
      }
    >
      {sizes.map((s) => {
        const typed = draw.typed?.[s.key];
        return (
          <div
            key={s.key}
            data-size={s.key}
            data-typed={typed ? '' : undefined}
            className={cn(
              'w-panel flex items-center gap-1.5 rounded-control pl-2',
              touch && 'w-36',
              typed ? 'text-accent-text' : 'text-fg-muted',
            )}
          >
            <span aria-hidden className="w-3 shrink-0 text-center text-xs font-semibold">
              {s.mark}
            </span>
            <ExpressionInput
              label={s.label}
              value={typed?.expr ?? shown(s)}
              evaluate={evaluate(s)}
              unitHint={s.kind === 'angle' ? '°' : 'mm'}
              step={s.kind === 'angle' ? 5 : 1}
              showValue={false}
              allowEmpty
              paramLinks="complete"
              size={touch ? 'touch' : 'md'}
              onPreview={(x) => type(s, x)}
              onCommit={(x) => (x.trim() ? type(s, x) : session.typeSize(step, s.key, null))}
              onCancel={() => session.typeSize(step, s.key, null)}
              className="min-w-0 flex-1"
            />
          </div>
        );
      })}
      {touch && isSized(draw) ? (
        <Button variant="primary" size="touch" onClick={() => session.placeSized()}>
          Place
        </Button>
      ) : null}
    </fieldset>
  );
}
