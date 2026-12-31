import { Box, Boxes, Check, ChevronDown, Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from 'react';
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
    /** Why this one cannot be deleted, with what uses it; said at once, in place of the question. */
    keptBecause?(id: string): string | null;
    /** Not offered for the only part. */
    onDelete(id: string): void;
  };
  /** The project's assemblies, listed after the parts (M6 6.3). Absent: not shown at all. */
  assemblies?: {
    items: readonly PartSwitcherItem[];
    /** They are not switched on yet: only "New assembly" shows, and says that it is a preview. */
    preview?: boolean;
    /** The one that is open, in place of a part. */
    openId: string | null;
    onOpen(id: string): void;
    edit?: {
      onAdd(): void;
      onRename(id: string, name: string): void;
      /** As for a part. */
      keptBecause?(id: string): string | null;
      onDelete(id: string): void;
    };
  };
  /** `touch`: 44 px targets. */
  size?: 'md' | 'touch';
}

/** One of the two lists, as the rows need it. */
interface Group {
  noun: 'part' | 'assembly';
  items: readonly PartSwitcherItem[];
  openId: string | null;
  onOpen(id: string): void;
  onRename?: ((id: string, name: string) => void) | undefined;
  onDuplicate?: ((id: string) => void) | undefined;
  /** Absent when this one cannot be deleted. */
  onDelete?: ((id: string) => void) | undefined;
  keptBecause?: ((id: string) => string | null) | undefined;
}

/**
 * The head of the feature panel (M6): which part or assembly is open, and on a press the project's
 * parts and assemblies to open, add, rename, duplicate or delete. Renaming and the delete question
 * are inline in the row, never a dialog.
 */
export function PartSwitcher(props: PartSwitcherProps) {
  const { parts, openId, onOpen, edit, assemblies, size = 'md' } = props;
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  /** The row whose Delete was pressed; `kept` says why it stays, else it asks. */
  const [confirm, setConfirm] = useState<{ id: string; kept: string | null } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const errId = useId();
  const touch = size === 'touch';
  const openAssembly = assemblies?.items.find((a) => a.id === assemblies.openId);
  const current = openAssembly ?? parts.find((p) => p.id === openId);
  const CurrentIcon = openAssembly ? Boxes : Box;

  const partGroup: Group = {
    noun: 'part',
    items: parts,
    openId: openAssembly ? null : openId,
    onOpen,
    ...(edit
      ? {
          onRename: edit.onRename,
          onDuplicate: edit.onDuplicate,
          keptBecause: edit.keptBecause,
          ...(parts.length > 1 ? { onDelete: edit.onDelete } : {}),
        }
      : {}),
  };
  const assemblyGroup: Group = {
    noun: 'assembly',
    items: assemblies?.items ?? [],
    openId: assemblies?.openId ?? null,
    onOpen: (id) => assemblies?.onOpen(id),
    ...(assemblies?.edit
      ? {
          onRename: assemblies.edit.onRename,
          onDelete: assemblies.edit.onDelete,
          keptBecause: assemblies.edit.keptBecause,
        }
      : {}),
  };

  const typed = renaming?.text.trim() ?? '';
  const group = [partGroup, assemblyGroup].find((g) => g.items.some((p) => p.id === renaming?.id));
  const taken =
    renaming !== null &&
    !!group?.items.some(
      (p) => p.id !== renaming.id && p.name.toLowerCase() === typed.toLowerCase(),
    );

  function commitRename() {
    if (renaming && typed !== '' && !taken) group?.onRename?.(renaming.id, typed);
    setRenaming(null);
  }
  function close() {
    setOpen(false);
    setRenaming(null);
    setConfirm(null);
  }
  function onListKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[e.key];
    if (step === undefined || (e.target as HTMLElement).tagName === 'INPUT') return;
    // Up and Down move between the parts; Tab reaches each part's own buttons.
    const rows = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-part-open]') ?? []);
    const at = rows.findIndex((r) => r.closest('li')?.contains(document.activeElement));
    e.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, at + step))]?.focus();
  }

  function row(g: Group, p: PartSwitcherItem) {
    const on = p.id === g.openId;
    if (renaming?.id === p.id)
      return (
        <li key={p.id} data-part={p.id} className="p-1">
          <input
            // biome-ignore lint/a11y/noAutofocus: opened by an explicit Rename press
            autoFocus
            onFocus={(e) => e.target.select()}
            aria-label={g.noun === 'part' ? 'Part name' : 'Assembly name'}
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
              Another {g.noun} has this name
            </p>
          ) : null}
        </li>
      );
    return (
      <li
        key={p.id}
        data-part={p.id}
        className={cn(
          'flex flex-wrap items-center rounded-[8px] transition-colors duration-fast',
          on ? 'bg-accent-soft' : 'hover:bg-surface-2',
        )}
      >
        <button
          type="button"
          data-part-open=""
          data-autofocus={on ? '' : undefined}
          aria-current={on ? 'true' : undefined}
          onClick={() => {
            if (!on) g.onOpen(p.id);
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
        {!g.onRename ? null : confirm?.id === p.id && confirm.kept === null ? (
          <span className="flex shrink-0 items-center gap-1 pr-1">
            <Button
              variant="secondary"
              size={size}
              onClick={() => {
                setConfirm(null);
                g.onDelete?.(p.id);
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
            {g.onDuplicate ? (
              <IconButton
                label={`Duplicate ${p.name}`}
                icon={<Copy className="size-4" />}
                size={size}
                onClick={() => {
                  g.onDuplicate?.(p.id);
                  close();
                }}
              />
            ) : null}
            {g.onDelete ? (
              <IconButton
                label={`Delete ${p.name}`}
                icon={<Trash2 className="size-4" />}
                size={size}
                onClick={() => setConfirm({ id: p.id, kept: g.keptBecause?.(p.id) ?? null })}
              />
            ) : null}
          </span>
        )}
        {confirm?.id === p.id && confirm.kept !== null ? (
          <p role="alert" className="w-full pr-2 pb-2 pl-8 text-2xs text-danger-text">
            {confirm.kept}
          </p>
        ) : null}
      </li>
    );
  }

  const newButton = (noun: Group['noun'], onAdd: () => void, tag?: string) => (
    <button
      type="button"
      data-testid={`${noun}-new`}
      onClick={() => {
        onAdd();
        close();
      }}
      className={cn(
        'flex w-full items-center gap-2 rounded-[8px] px-2 text-left text-ui hover:bg-surface-2',
        touch ? 'min-h-11' : 'min-h-8',
      )}
    >
      <Plus className="size-4 shrink-0 text-fg-muted" aria-hidden />
      New {noun}
      {tag ? <span className="ml-auto text-2xs text-fg-muted">{tag}</span> : null}
    </button>
  );

  return (
    <>
      <button
        ref={btn}
        type="button"
        data-testid="part-switcher"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          openAssembly
            ? `Assembly: ${openAssembly.name}. Parts and assemblies list`
            : `Part: ${current?.name ?? 'none'}, ${parts.length} in this project. Parts list`
        }
        onClick={() => (open ? close() : setOpen(true))}
        className={cn(
          'flex w-full items-center gap-2 rounded-control px-2 text-left text-ui font-semibold transition-colors duration-fast select-none hover:bg-surface-2',
          open && 'bg-surface-2',
          touch ? 'min-h-11' : 'min-h-8',
        )}
      >
        <CurrentIcon className="size-4 shrink-0 text-fg-muted" aria-hidden />
        <span className="min-w-0 flex-1 truncate" title={current?.name}>
          {current?.name ?? 'No part'}
        </span>
        {parts.length > 1 && !openAssembly ? (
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
          {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys between the rows of both lists */}
          <div ref={list} onKeyDown={onListKey} className="max-h-[50vh] overflow-y-auto">
            <List label="Parts">{partGroup.items.map((p) => row(partGroup, p))}</List>
            {assemblies && !assemblies.preview ? (
              <>
                <h3 className="px-2 pt-3 pb-1 text-2xs font-semibold tracking-[0.08em] text-fg-muted uppercase">
                  Assemblies
                </h3>
                <List label="Assemblies">
                  {assemblyGroup.items.map((a) => row(assemblyGroup, a))}
                </List>
                {assemblyGroup.items.length === 0 ? (
                  <p className="px-2 pb-1.5 text-ui text-fg-muted">None yet</p>
                ) : null}
              </>
            ) : null}
          </div>
          {edit || assemblies?.edit ? (
            <div className="mt-1 border-t border-border pt-1">
              {edit ? newButton('part', edit.onAdd) : null}
              {assemblies?.edit
                ? newButton(
                    'assembly',
                    assemblies.edit.onAdd,
                    assemblies.preview ? 'Preview' : undefined,
                  )
                : null}
            </div>
          ) : null}
        </FloatingLayer>
      ) : null}
    </>
  );
}

function List({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-col gap-0.5 p-0">
      {children}
    </ul>
  );
}
