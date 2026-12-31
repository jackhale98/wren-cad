import type { MateType } from '@wren-cad/contracts';
import {
  Anchor,
  Ban,
  Box,
  Boxes,
  Copy,
  CopyPlus,
  Ellipsis,
  Eye,
  EyeOff,
  FlipVertical2,
  LoaderCircle,
  Move,
  PackageOpen,
  Pencil,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, type ReactNode, useRef, useState } from 'react';
import { type FloatingAnchor, Menu, type MenuItem } from '../components/floating';
import { cn } from '../components/primitives';
import type { ToolDef } from '../components/tools';
import { formatBindingLabel } from '../input/keymap';
import { mateLook } from './mateLook';

export interface AssemblyTreeInstance {
  id: string;
  name: string;
  kind: 'part' | 'assembly';
  /** What it shows, when its own name does not say so ("Bracket"). */
  source?: string;
  state: 'ok' | 'building' | 'attention';
  message?: string;
  fixed?: boolean;
  /** Its mates leave it something: "Can turn about 1 axis". */
  loose?: string;
  hidden?: boolean;
  suppressed?: boolean;
}

export interface AssemblyTreeMate {
  id: string;
  name: string;
  type: MateType;
  /** "Bracket 1 · Pin 1". */
  between: string;
  state: 'ok' | 'attention';
  message?: string;
  suppressed?: boolean;
}

export interface AssemblyTreeEdit {
  onRename(id: string, name: string): void;
  onFixed(ids: readonly string[], on: boolean): void;
  onHidden(ids: readonly string[], on: boolean): void;
  onSuppressed(ids: readonly string[], on: boolean): void;
  onDuplicate(ids: readonly string[]): void;
  /** It is fastened to a hole that has others like it. Asked when its menu opens. */
  canRepeat(id: string): boolean;
  /** Chooses the other holes that get a copy of it. */
  onRepeat(id: string): void;
  onDelete(ids: readonly string[]): void;
  onRenameMate(id: string, name: string): void;
  onFlipMate(id: string): void;
  onSuppressMate(id: string, on: boolean): void;
  onDeleteMate(id: string): void;
}

export interface AssemblyTreeProps {
  instances: readonly AssemblyTreeInstance[];
  mates: readonly AssemblyTreeMate[];
  selected: readonly string[];
  mateId: string | null;
  hover?: string | null;
  onSelect(ids: readonly string[]): void;
  onSelectMate(id: string): void;
  onHover?(id: string | null): void;
  /** Opens the part or sub-assembly a component shows. */
  onOpen(id: string): void;
  /** Absent where the assembly cannot be edited: the tree then only selects and opens. */
  edit?: AssemblyTreeEdit;
  /** `touch`: 44 px rows. */
  size?: 'md' | 'touch';
}

/**
 * What an assembly is made of (M6 6.3): its components and its mates, in the place of a part's
 * features. One tab stop per list (Up and Down move, Shift+Up and Shift+Down extend); the rows'
 * menu has everything a row can do, F2 and a double click rename.
 */
export function AssemblyTree(props: AssemblyTreeProps) {
  const { instances, mates, selected, mateId, edit, size = 'md' } = props;
  const [menu, setMenu] = useState<{ id: string; anchor: FloatingAnchor } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** Where a Shift selection starts. */
  const anchor = useRef<string | null>(null);
  const touch = size === 'touch';

  function pick(id: string, e: Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'metaKey'>) {
    const from = instances.findIndex((i) => i.id === anchor.current);
    if (e.shiftKey && from >= 0) {
      const to = instances.findIndex((i) => i.id === id);
      const run = instances.slice(Math.min(from, to), Math.max(from, to) + 1);
      return props.onSelect(run.map((i) => i.id));
    }
    anchor.current = id;
    const on = selected.includes(id);
    if (e.ctrlKey || e.metaKey)
      return props.onSelect(on ? selected.filter((s) => s !== id) : [...selected, id]);
    props.onSelect(on && selected.length === 1 ? [] : [id]);
  }

  /** The rows an action from `id`'s menu is about: the whole selection when it is part of it. */
  const about = (id: string) => (selected.includes(id) ? selected : [id]);

  function instanceItems(i: AssemblyTreeInstance): MenuItem[] {
    const ids = about(i.id);
    const n = ids.length;
    const open: MenuItem = {
      id: 'open',
      label: i.kind === 'part' ? 'Open part' : 'Open assembly',
      icon: <PackageOpen className="size-4" />,
      onSelect: () => props.onOpen(i.id),
    };
    if (!edit) return [open];
    return [
      ...(n === 1 ? [open] : []),
      ...(n === 1
        ? [
            {
              id: 'rename',
              label: 'Rename',
              icon: <Pencil className="size-4" />,
              ...(touch ? {} : { shortcut: 'F2' }),
              onSelect: () => setRenaming(i.id),
            },
          ]
        : []),
      {
        id: 'duplicate',
        label: n > 1 ? `Duplicate ${n} components` : 'Duplicate',
        icon: <Copy className="size-4" />,
        ...(touch ? {} : { shortcut: formatBindingLabel('Mod+KeyD') }),
        onSelect: () => edit.onDuplicate(ids),
      },
      ...(n === 1 && edit.canRepeat(i.id)
        ? [
            {
              id: 'repeat',
              label: 'Repeat on other holes',
              icon: <CopyPlus className="size-4" />,
              onSelect: () => edit.onRepeat(i.id),
            },
          ]
        : []),
      {
        id: 'fixed',
        label: 'Fixed in place',
        checked: i.fixed === true,
        icon: <Anchor className="size-4" />,
        separatorBefore: true,
        onSelect: () => edit.onFixed(ids, !i.fixed),
      },
      {
        id: 'hidden',
        label: i.hidden ? 'Show' : 'Hide',
        icon: i.hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />,
        onSelect: () => edit.onHidden(ids, !i.hidden),
      },
      {
        id: 'suppressed',
        label: i.suppressed ? 'Unsuppress' : 'Suppress',
        icon: <Ban className="size-4" />,
        onSelect: () => edit.onSuppressed(ids, !i.suppressed),
      },
      {
        id: 'delete',
        label: n > 1 ? `Delete ${n} components` : 'Delete',
        icon: <Trash2 className="size-4" />,
        danger: true,
        separatorBefore: true,
        onSelect: () => edit.onDelete(ids),
      },
    ];
  }

  function mateItems(m: AssemblyTreeMate): MenuItem[] {
    if (!edit) return [];
    return [
      {
        id: 'rename',
        label: 'Rename',
        icon: <Pencil className="size-4" />,
        ...(touch ? {} : { shortcut: 'F2' }),
        onSelect: () => setRenaming(m.id),
      },
      ...(m.type === 'ball'
        ? [] // it has no side
        : [
            {
              id: 'flip',
              label: 'Flip',
              icon: <FlipVertical2 className="size-4" />,
              onSelect: () => edit.onFlipMate(m.id),
            },
          ]),
      {
        id: 'suppressed',
        label: m.suppressed ? 'Unsuppress' : 'Suppress',
        icon: <Ban className="size-4" />,
        onSelect: () => edit.onSuppressMate(m.id, !m.suppressed),
      },
      {
        id: 'delete',
        label: 'Delete',
        icon: <Trash2 className="size-4" />,
        danger: true,
        separatorBefore: true,
        onSelect: () => edit.onDeleteMate(m.id),
      },
    ];
  }

  function listKey(e: KeyboardEvent<HTMLUListElement>) {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[e.key];
    if (step === undefined || (e.target as HTMLElement).tagName === 'INPUT') return;
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-row]'));
    const at = rows.findIndex((r) => r.closest('li')?.contains(document.activeElement));
    const next = rows[Math.max(0, Math.min(rows.length - 1, at + step))];
    e.preventDefault();
    next?.focus();
    const id = next?.dataset.row;
    if (e.shiftKey && id && instances.some((i) => i.id === id)) {
      anchor.current ??= rows[at]?.dataset.row ?? null;
      pick(id, { shiftKey: true, ctrlKey: false, metaKey: false });
    }
  }

  function rowKey(e: KeyboardEvent, id: string, remove: () => void) {
    if (!edit) return;
    if (e.key === 'F2') setRenaming(id);
    else if (e.key === 'Delete' || e.key === 'Backspace') remove();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const open = menu
    ? (instances.find((i) => i.id === menu.id) ?? mates.find((m) => m.id === menu.id))
    : undefined;
  const items = !open ? [] : 'kind' in open ? instanceItems(open) : mateItems(open);
  /** The one row of a list that Tab reaches. */
  const stop = (ids: readonly string[], on: readonly string[]) =>
    ids.find((id) => on.includes(id)) ?? ids[0];
  const instanceStop = stop(
    instances.map((i) => i.id),
    selected,
  );
  const mateStop = stop(
    mates.map((m) => m.id),
    mateId === null ? [] : [mateId],
  );

  const row = {
    touch,
    onMenu: (id: string, at: FloatingAnchor) => setMenu({ id, anchor: at }),
    onRenameEnd: () => setRenaming(null),
  };
  return (
    <div className="flex flex-col pb-3" data-testid="assembly-tree">
      <ListTitle count={instances.length}>Components</ListTitle>
      {instances.length === 0 ? (
        <p className="px-4 pb-2 text-ui text-fg-muted">
          {edit ? 'Nothing here yet. Insert a part to begin.' : 'Nothing here yet.'}
        </p>
      ) : (
        <ul aria-label="Components" onKeyDown={listKey} className="m-0 list-none px-2 py-0">
          {instances.map((i) => (
            <Row
              {...row}
              key={i.id}
              id={i.id}
              name={i.name}
              detail={i.source}
              icon={i.kind === 'part' ? Box : Boxes}
              on={selected.includes(i.id)}
              hovered={props.hover === i.id}
              dim={i.hidden === true || i.suppressed === true}
              struck={i.suppressed === true}
              state={i.state}
              message={i.message}
              tabStop={i.id === instanceStop}
              renaming={renaming === i.id}
              marks={
                <>
                  {i.fixed ? <Mark icon={Anchor} label="Fixed in place" /> : null}
                  {i.loose && !i.suppressed ? <Mark icon={Move} label={i.loose} /> : null}
                  {i.hidden ? <Mark icon={EyeOff} label="Hidden" /> : null}
                  {i.suppressed ? <Mark icon={Ban} label="Suppressed" /> : null}
                </>
              }
              onPress={(e) => pick(i.id, e)}
              onHover={props.onHover}
              onKeyDown={(e) => rowKey(e, i.id, () => edit?.onDelete(about(i.id)))}
              onMenu={(id, at) => {
                if (!selected.includes(id)) props.onSelect([id]);
                row.onMenu(id, at);
              }}
              {...(edit ? { onRename: (name: string) => edit.onRename(i.id, name) } : {})}
              onRenameStart={() => edit && setRenaming(i.id)}
            />
          ))}
        </ul>
      )}
      {mates.length > 0 ? (
        <>
          <ListTitle count={mates.length}>Mates</ListTitle>
          <ul aria-label="Mates" onKeyDown={listKey} className="m-0 list-none px-2 py-0">
            {mates.map((m) => (
              <Row
                {...row}
                key={m.id}
                id={m.id}
                name={m.name}
                detail={m.between}
                icon={mateLook(m.type).Icon}
                on={mateId === m.id}
                hovered={false}
                dim={m.suppressed === true}
                struck={m.suppressed === true}
                state={m.state}
                message={m.message}
                tabStop={m.id === mateStop}
                renaming={renaming === m.id}
                marks={m.suppressed ? <Mark icon={Ban} label="Suppressed" /> : null}
                onPress={() => props.onSelectMate(m.id)}
                onKeyDown={(e) => rowKey(e, m.id, () => edit?.onDeleteMate(m.id))}
                {...(edit ? { onRename: (name: string) => edit.onRenameMate(m.id, name) } : {})}
                {...(edit ? {} : { onMenu: undefined })}
                onRenameStart={() => edit && setRenaming(m.id)}
              />
            ))}
          </ul>
        </>
      ) : null}
      {menu && open && items.length > 0 ? (
        <Menu
          anchor={menu.anchor}
          items={items}
          label={`${open.name} actions`}
          size={size}
          onDismiss={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}

function ListTitle({ children, count }: { children: string; count: number }) {
  return (
    <h3 className="flex items-baseline gap-2 px-4 pt-3 pb-1.5 text-2xs font-semibold tracking-[0.08em] text-fg-muted uppercase">
      {children}
      {count > 0 ? <span className="tnum font-medium tracking-normal">{count}</span> : null}
    </h3>
  );
}

function Mark({ icon: Icon, label }: { icon: typeof Anchor; label: string }) {
  return (
    <span role="img" aria-label={label} title={label} className="text-fg-muted">
      <Icon className="size-3.5" aria-hidden />
    </span>
  );
}

function Row({
  id,
  name,
  detail,
  icon: Icon,
  on,
  hovered,
  dim,
  struck,
  state,
  message,
  marks,
  tabStop,
  renaming,
  touch,
  onPress,
  onHover,
  onKeyDown,
  onMenu,
  onRename,
  onRenameStart,
  onRenameEnd,
}: {
  id: string;
  name: string;
  detail: string | undefined;
  icon: ToolDef['Icon'];
  on: boolean;
  hovered: boolean;
  dim: boolean;
  struck: boolean;
  state: 'ok' | 'building' | 'attention';
  message: string | undefined;
  marks: ReactNode;
  tabStop: boolean;
  renaming: boolean;
  touch: boolean;
  onPress(e: MouseEvent): void;
  onHover?: ((id: string | null) => void) | undefined;
  onKeyDown(e: KeyboardEvent): void;
  onMenu?: ((id: string, at: FloatingAnchor) => void) | undefined;
  onRename?: (name: string) => void;
  onRenameStart(): void;
  onRenameEnd(): void;
}) {
  const li = useRef<HTMLLIElement>(null);
  const attention = state === 'attention';
  const LeadIcon = attention ? TriangleAlert : state === 'building' ? LoaderCircle : Icon;
  const hint = attention && message ? message : undefined;
  return (
    <li
      ref={li}
      data-id={id}
      data-state={state}
      onPointerEnter={(e) => e.pointerType === 'mouse' && onHover?.(id)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && onHover?.(null)}
      onContextMenu={(e) => {
        if (!onMenu || renaming) return;
        e.preventDefault();
        onMenu(id, { x: e.clientX, y: e.clientY });
      }}
      className={cn(
        'group flex items-center rounded-[8px] transition-colors duration-fast',
        on ? 'bg-accent-soft' : hovered ? 'bg-surface-2' : 'hover:bg-surface-2',
      )}
    >
      {renaming && onRename ? (
        <RenameField
          name={name}
          touch={touch}
          onDone={(text) => {
            if (text !== null) onRename(text);
            onRenameEnd();
            requestAnimationFrame(() =>
              li.current?.querySelector<HTMLElement>('[data-row]')?.focus(),
            );
          }}
        />
      ) : (
        <button
          type="button"
          data-row={id}
          aria-pressed={on}
          tabIndex={tabStop ? 0 : -1}
          onClick={onPress}
          onDoubleClick={onRenameStart}
          onKeyDown={onKeyDown}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2.5 rounded-[8px] py-1 pr-1 pl-2 text-left',
            touch ? 'min-h-11' : 'min-h-8',
          )}
        >
          <LeadIcon
            className={cn(
              'size-4 shrink-0',
              attention ? 'text-warning-text' : 'text-fg-muted',
              state === 'building' && 'animate-spin motion-reduce:animate-none',
            )}
            aria-hidden
          />
          <span className="min-w-0 flex-1">
            <span
              className={cn(
                'block truncate text-ui leading-5',
                dim ? 'text-fg-muted' : 'text-fg',
                struck && 'line-through',
              )}
              title={name}
            >
              {name}
            </span>
            {hint ? (
              <span className="block text-2xs leading-4 text-warning-text">{hint}</span>
            ) : detail ? (
              <span className="block truncate text-2xs leading-4 text-fg-muted" title={detail}>
                {detail}
              </span>
            ) : null}
            {state === 'building' ? <span className="sr-only">Building</span> : null}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">{marks}</span>
        </button>
      )}
      {onMenu && !renaming ? (
        <button
          type="button"
          aria-label={`${name} actions`}
          aria-haspopup="menu"
          tabIndex={tabStop ? 0 : -1}
          onClick={(e) => onMenu(id, e.currentTarget)}
          className={cn(
            'flex shrink-0 items-center justify-center rounded-[8px] text-fg-muted hover:text-fg focus-visible:opacity-100',
            touch ? 'size-11' : cn('size-8 opacity-0 group-hover:opacity-100', on && 'opacity-100'),
          )}
        >
          <Ellipsis className="size-4" aria-hidden />
        </button>
      ) : null}
    </li>
  );
}

/** Enter or leaving the field keeps the name, Esc does not. */
function RenameField({
  name,
  touch,
  onDone,
}: {
  name: string;
  touch: boolean;
  /** `null`: cancelled. */
  onDone(text: string | null): void;
}) {
  const done = useRef(false);
  const finish = (text: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };
  return (
    <input
      // biome-ignore lint/a11y/noAutofocus: opened by an explicit Rename
      autoFocus
      aria-label={`Rename ${name}`}
      defaultValue={name}
      autoComplete="off"
      onFocus={(e) => e.target.select()}
      onBlur={(e) => finish(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(e.currentTarget.value);
        else if (e.key === 'Escape') finish(null);
      }}
      className={cn(
        'mx-1 w-full min-w-0 rounded-control bg-surface-2 px-2 text-ui text-fg shadow-[inset_0_0_0_1px_var(--color-border)] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent)]',
        touch ? 'h-11' : 'my-0.5 h-7',
      )}
    />
  );
}
