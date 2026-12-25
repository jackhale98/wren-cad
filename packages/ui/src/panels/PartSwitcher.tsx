import { Box, Check, ChevronDown, Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { type KeyboardEvent, useId, useRef, useState } from 'react';
import { FloatingLayer } from '../components/floating';
import { Button, cn, IconButton } from '../components/primitives';

export interface PartSwitcherItem {
  id: string;
  name: string;
}

export interface PartSwitcherProps {
  parts: readonly PartSwitcherItem[];
  /** The part being shown and edited. */
  openId: string | null;
  onOpen(id: string): void;
  /** Absent where parts cannot be edited: the list then only switches. */
  edit?: {
    onAdd(): void;
    onRename(id: string, name: string): void;
    onDuplicate(id: string): void;
    /** Not offered for the only part. Refusals (a drawing uses it) are the app's to say. */
    onDelete(id: string): void;
  };
  /** `touch`: 44 px targets. */
  size?: 'md' | 'touch';
}

/**
 * The head of the feature panel (M6): which part is open, and on a press the project's parts to
 * open, add, rename, duplicate or delete. Renaming and the delete question are inline in the row,
 * never a dialog.
 */
export function PartSwitcher({ parts, openId, onOpen, edit, size = 'md' }: PartSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const errId = useId();
  const touch = size === 'touch';
  const current = parts.find((p) => p.id === openId);

  const typed = renaming?.text.trim() ?? '';
  const taken =
    renaming !== null &&
    parts.some((p) => p.id !== renaming.id && p.name.toLowerCase() === typed.toLowerCase());

  function commitRename() {
    if (renaming && typed !== '' && !taken) edit?.onRename(renaming.id, typed);
    setRenaming(null);
  }
  function close() {
    setOpen(false);
    setRenaming(null);
    setConfirm(null);
  }
  function onListKey(e: KeyboardEvent<HTMLUListElement>) {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[e.key];
    if (step === undefined || (e.target as HTMLElement).tagName === 'INPUT') return;
    // Up and Down move between the parts; Tab reaches each part's own buttons.
    const rows = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-part-open]') ?? []);
    const at = rows.findIndex((r) => r.closest('li')?.contains(document.activeElement));
    e.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, at + step))]?.focus();
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        data-testid="part-switcher"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Part: ${current?.name ?? 'none'}, ${parts.length} in this project. Parts list`}
        onClick={() => (open ? close() : setOpen(true))}
        className={cn(
          'flex w-full items-center gap-2 rounded-control px-2 text-left text-ui font-semibold transition-colors duration-fast select-none hover:bg-surface-2',
          open && 'bg-surface-2',
          touch ? 'min-h-11' : 'min-h-8',
        )}
      >
        <Box className="size-4 shrink-0 text-fg-muted" aria-hidden />
        <span className="min-w-0 flex-1 truncate" title={current?.name}>
          {current?.name ?? 'No part'}
        </span>
        {parts.length > 1 ? (
          <span className="shrink-0 text-2xs font-medium text-fg-muted">{parts.length} parts</span>
        ) : null}
        <ChevronDown className="size-3.5 shrink-0 opacity-70" aria-hidden />
      </button>
      {open && btn.current ? (
        <FloatingLayer
          anchor={btn.current}
          placement="bottom-start"
          onDismiss={(reason) => {
            if (reason === 'outside') commitRename(); // as leaving any other name field does
            close();
          }}
          label="Parts"
          role="dialog"
          testId="part-list"
          className="w-80 max-w-[calc(100vw-16px)] p-1"
        >
          <ul
            ref={list}
            onKeyDown={onListKey}
            className="m-0 flex max-h-[50vh] list-none flex-col gap-0.5 overflow-y-auto p-0"
          >
            {parts.map((p) => {
              const on = p.id === openId;
              if (renaming?.id === p.id)
                return (
                  <li key={p.id} data-part={p.id} className="p-1">
                    <input
                      // biome-ignore lint/a11y/noAutofocus: opened by an explicit Rename press
                      autoFocus
                      onFocus={(e) => e.target.select()}
                      aria-label="Part name"
                      aria-invalid={taken || undefined}
                      aria-describedby={taken ? errId : undefined}
                      autoComplete="off"
                      value={renaming.text}
                      onChange={(e) => setRenaming({ id: p.id, text: e.target.value })}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !taken) commitRename();
                      }}
                      className={cn(
                        'w-full min-w-0 rounded-control bg-surface-2 px-2.5 text-ui text-fg shadow-[inset_0_0_0_1px_var(--color-border)] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent)]',
                        touch ? 'h-11' : 'h-8',
                      )}
                    />
                    {taken ? (
                      <p id={errId} role="alert" className="px-1 pt-1 text-2xs text-danger-text">
                        Another part has this name
                      </p>
                    ) : null}
                  </li>
                );
              return (
                <li
                  key={p.id}
                  data-part={p.id}
                  className={cn(
                    'flex items-center rounded-[8px] transition-colors duration-fast',
                    on ? 'bg-accent-soft' : 'hover:bg-surface-2',
                  )}
                >
                  <button
                    type="button"
                    data-part-open=""
                    data-autofocus={on ? '' : undefined}
                    aria-current={on ? 'true' : undefined}
                    onClick={() => {
                      if (!on) onOpen(p.id);
                      close();
                    }}
                    className={cn(
                      'flex min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2 text-left text-ui',
                      touch ? 'min-h-11' : 'min-h-8',
                    )}
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center text-accent-text">
                      {on ? <Check className="size-4" aria-hidden /> : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate" title={p.name}>
                      {p.name}
                    </span>
                  </button>
                  {!edit ? null : confirm === p.id ? (
                    <span className="flex shrink-0 items-center gap-1 pr-1">
                      <Button
                        variant="secondary"
                        size={size}
                        onClick={() => {
                          setConfirm(null);
                          edit.onDelete(p.id);
                        }}
                        data-testid="part-delete-confirm"
                      >
                        Delete
                      </Button>
                      <Button variant="ghost" size={size} onClick={() => setConfirm(null)}>
                        Keep
                      </Button>
                    </span>
                  ) : (
                    <span className="flex shrink-0 items-center">
                      <IconButton
                        label={`Rename ${p.name}`}
                        icon={<Pencil className="size-4" />}
                        size={size}
                        onClick={() => setRenaming({ id: p.id, text: p.name })}
                      />
                      <IconButton
                        label={`Duplicate ${p.name}`}
                        icon={<Copy className="size-4" />}
                        size={size}
                        onClick={() => {
                          edit.onDuplicate(p.id);
                          close();
                        }}
                      />
                      {parts.length > 1 ? (
                        <IconButton
                          label={`Delete ${p.name}`}
                          icon={<Trash2 className="size-4" />}
                          size={size}
                          onClick={() => setConfirm(p.id)}
                        />
                      ) : null}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {edit ? (
            <div className="mt-1 border-t border-border pt-1">
              <button
                type="button"
                data-testid="part-new"
                onClick={() => {
                  edit.onAdd();
                  close();
                }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-[8px] px-2 text-left text-ui hover:bg-surface-2',
                  touch ? 'min-h-11' : 'min-h-8',
                )}
              >
                <Plus className="size-4 shrink-0 text-fg-muted" aria-hidden />
                New part
              </button>
            </div>
          ) : null}
        </FloatingLayer>
      ) : null}
    </>
  );
}
