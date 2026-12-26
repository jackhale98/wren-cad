import { ArrowLeft, Check, GitBranch, LoaderCircle, Lock, Plus, Settings2 } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { Button, cn } from '../components/primitives';
import { Badge, type SyncDensity, TextField } from './shared';

export interface RepositoryItem {
  /** `owner/name`. */
  name: string;
  /** Clone URL. */
  url: string;
  private: boolean;
}

/** The repository step after signing in to a git host (GitHub App, ADR-114). */
export interface RepositoryBrowse {
  /** The signed-in account. */
  connectionLabel: string;
  /** What Wren may use there; `null` while loading. */
  repositories: readonly RepositoryItem[] | null;
  /** The one that was chosen, and what is in it (`null` while looking). */
  chosen: { item: RepositoryItem; content: 'project' | 'files' | 'nothing' | null } | null;
  /** The page on the host where the user decides which repositories Wren may use. */
  accessUrl: string;
  /** The page on the host that makes a new repository. */
  createUrl: string;
  error?: string;
}

/** One step of the inline add flow: a card with "Step 1 of 3" and a title. */
export function StepFrame({
  title,
  step,
  children,
}: {
  title: string;
  /** "Step 1 of 3". */
  step: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-testid="add-connection"
      className="flex flex-col gap-3 rounded-control bg-surface p-3 shadow-card"
    >
      <div>
        <p className="text-2xs font-medium text-fg-subtle">{step}</p>
        <h3 id={id} className="text-sm font-semibold">
          {title}
        </h3>
      </div>
      {children}
    </section>
  );
}

/** Lists longer than this get a search field. */
const FILTER_FROM = 8;

/** A link that leaves for the git host in a new tab, looking like the buttons beside it. */
function HostLink({
  href,
  icon,
  density,
  children,
}: {
  href: string;
  icon: ReactNode;
  density: SyncDensity;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-control bg-surface-2 px-3 font-medium text-fg no-underline transition-colors duration-fast hover:bg-surface-3',
        density === 'touch' ? 'min-h-11 text-sm' : 'min-h-8 text-ui',
      )}
    >
      {icon}
      {children}
    </a>
  );
}

const Waiting = ({ children }: { children: ReactNode }) => (
  <p role="status" className="flex items-center gap-2 text-ui text-fg-muted">
    <LoaderCircle className="w-spinner size-4" aria-hidden /> {children}
  </p>
);

/**
 * Choose a repository, then say what will happen before it does: opening the project that is in
 * it and putting the open project into it are different things.
 */
export function RepositoryStep({
  browse,
  projectName,
  density,
  onChoose,
  onUse,
  onCancel,
}: {
  browse: RepositoryBrowse;
  /** The open project, which goes into a repository that has none. */
  projectName: string;
  density: SyncDensity;
  /** A repository of the list, or `null` for back to the list. */
  onChoose(url: string | null): void;
  /** Open the project that is in the chosen repository, or put the open one there. */
  onUse(): void;
  onCancel(): void;
}) {
  const [filter, setFilter] = useState('');
  const touch = density === 'touch';
  const size = touch ? 'touch' : 'md';
  const { chosen, repositories, error } = browse;
  const problem = error ? (
    <p role="alert" className="text-xs text-danger-text">
      {error}
    </p>
  ) : null;

  if (chosen) {
    const { item, content } = chosen;
    const put = `Put ‘${projectName}’ here`;
    return (
      <StepFrame title={item.name} step="Step 3 of 3 · Use this repository?">
        {problem}
        {content === null ? (
          error ? null : (
            <Waiting>Looking at what is in it…</Waiting>
          )
        ) : (
          <p className="text-ui text-fg-muted" aria-live="polite">
            {content === 'project'
              ? 'There is a Wren project in this repository. It opens as a project of its own; the one you have open stays as it is.'
              : content === 'nothing'
                ? `This repository is empty. ‘${projectName}’ goes into it as the first version.`
                : `This repository has files, but no Wren project. ‘${projectName}’ is added beside them as a new version. The files that are there stay as they are.`}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="ghost"
            size={size}
            icon={<ArrowLeft className="size-4" aria-hidden />}
            onClick={() => onChoose(null)}
          >
            Other repository
          </Button>
          {content ? (
            <Button
              variant="primary"
              size={size}
              icon={<Check className="size-4" aria-hidden />}
              onClick={onUse}
            >
              {content === 'project' ? 'Open project' : put}
            </Button>
          ) : null}
        </div>
      </StepFrame>
    );
  }

  const words = filter.trim().toLowerCase();
  const shown = repositories?.filter((r) => r.name.toLowerCase().includes(words)) ?? null;
  return (
    <StepFrame title="Choose a repository" step="Step 3 of 3 · Choose a repository">
      {problem}
      {shown === null ? (
        error ? null : (
          <Waiting>Loading repositories…</Waiting>
        )
      ) : repositories?.length === 0 ? (
        <p className="text-ui text-fg-muted">
          Wren can’t use any repository of {browse.connectionLabel} yet. Choose on GitHub which ones
          it may use, then come back here.
        </p>
      ) : (
        <>
          {(repositories?.length ?? 0) > FILTER_FROM ? (
            <TextField
              label="Search"
              type="search"
              value={filter}
              density={density}
              autoComplete="off"
              onChange={(e) => setFilter(e.target.value)}
            />
          ) : null}
          {shown.length === 0 ? (
            <p className="text-ui text-fg-muted">
              No repository has ‘{filter.trim()}’ in its name.
            </p>
          ) : (
            <ul
              aria-label="Repositories"
              className="m-0 flex max-h-80 list-none flex-col gap-1.5 overflow-y-auto p-0"
            >
              {shown.map((r) => (
                <li key={r.url}>
                  <button
                    type="button"
                    onClick={() => onChoose(r.url)}
                    className={cn(
                      'flex w-full min-w-0 items-center gap-2.5 rounded-control bg-surface-2 px-3 text-left hover:bg-surface-3',
                      touch ? 'min-h-11' : 'min-h-9',
                    )}
                  >
                    <GitBranch className="size-4 shrink-0 text-fg-muted" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-sm">{r.name}</span>
                    {r.private ? (
                      <Badge tone="neutral">
                        <Lock className="size-3" aria-hidden /> Private
                      </Badge>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <HostLink
          href={browse.accessUrl}
          density={density}
          icon={<Settings2 className="size-4" aria-hidden />}
        >
          Choose repositories on GitHub
        </HostLink>
        <HostLink
          href={browse.createUrl}
          density={density}
          icon={<Plus className="size-4" aria-hidden />}
        >
          New repository
        </HostLink>
      </div>
      <div className="flex justify-end">
        <Button variant="ghost" size={size} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </StepFrame>
  );
}
