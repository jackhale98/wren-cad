import { Box, Boxes, Plus } from 'lucide-react';
import { Button, cn } from '../components/primitives';

export interface InsertSource {
  id: string;
  kind: 'part' | 'assembly';
  name: string;
  /** How many of it the assembly already has. */
  count: number;
  /** Why it cannot be inserted here ("It contains this assembly"). */
  unavailable?: string;
}

/**
 * What can go into the assembly: the project's parts and its other assemblies. A press adds one
 * and the panel stays, so several copies are several presses.
 */
export function InsertPanel({
  sources,
  onInsert,
  onDone,
  size = 'md',
}: {
  sources: readonly InsertSource[];
  onInsert(source: InsertSource): void;
  onDone(): void;
  size?: 'md' | 'touch';
}) {
  const touch = size === 'touch';
  const parts = sources.filter((s) => s.kind === 'part');
  const assemblies = sources.filter((s) => s.kind === 'assembly');
  return (
    <div className="flex flex-col gap-3 px-4 pt-3.5 pb-4" data-testid="insert-panel">
      <header>
        <h2 className="text-sm leading-5 font-semibold">Insert</h2>
        <p className="text-2xs text-fg-muted">
          {touch ? 'Tap' : 'Press'} a part to add one. The first stays fixed where it is.
        </p>
      </header>
      {sources.length === 0 ? (
        <p className="text-ui text-fg-muted">This project has no parts yet.</p>
      ) : null}
      {[
        { title: 'Parts', of: parts },
        { title: 'Assemblies', of: assemblies },
      ].map(({ title, of }) =>
        of.length === 0 ? null : (
          <section key={title} aria-label={title} className="flex flex-col gap-1">
            {assemblies.length > 0 ? (
              <h3 className="text-2xs font-semibold tracking-wider text-fg-muted uppercase">
                {title}
              </h3>
            ) : null}
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {of.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    data-insert={s.id}
                    aria-disabled={s.unavailable ? true : undefined}
                    onClick={() => (s.unavailable ? undefined : onInsert(s))}
                    className={cn(
                      'group flex w-full items-center gap-2.5 rounded-control bg-surface-2 px-2.5 py-1 text-left text-ui text-fg transition-colors duration-fast hover:bg-surface-3 active:bg-surface-3 aria-disabled:opacity-60',
                      touch ? 'min-h-12' : 'min-h-9',
                    )}
                  >
                    {s.kind === 'part' ? (
                      <Box className="size-4 shrink-0 text-fg-muted" aria-hidden />
                    ) : (
                      <Boxes className="size-4 shrink-0 text-fg-muted" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium" title={s.name}>
                        {s.name}
                      </span>
                      {s.unavailable ? (
                        <span className="block text-2xs leading-4 text-fg-muted">
                          {s.unavailable}
                        </span>
                      ) : null}
                    </span>
                    {s.count > 0 ? (
                      <span className="tnum shrink-0 text-2xs text-fg-muted">{s.count} here</span>
                    ) : null}
                    {s.unavailable ? null : (
                      <Plus className="size-4 shrink-0 text-fg-muted" aria-hidden />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ),
      )}
      <Button variant="secondary" size={size} onClick={onDone} data-testid="insert-done">
        Done
      </Button>
    </div>
  );
}
