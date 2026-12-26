// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The signed-in GitHub account, for the "choose a repository" step: who it is, the repositories the
 * site's app was given, and what is in one. Everything else about a repository goes over git
 * (`createGitHistory`).
 */

import type { StorageResult } from '@wren-cad/contracts';
import {
  defaultFetch,
  type Fetcher,
  fail,
  forward,
  httpFailure,
  ok,
  request,
  type TokenGetter,
} from './common';

const API = 'https://api.github.com';
const SERVICE = 'GitHub';
const PER_PAGE = 100;
/** Of one installation: 2000 repositories, most recently used first, are more than a list can hold. */
const MAX_PAGES = 20;

export interface GitHubRepository {
  /** `owner/name`. */
  name: string;
  /** HTTPS clone URL (`ProjectLink.path`). */
  url: string;
  private: boolean;
}

/** What is at the top of a repository: a Wren project, other files only, or no commit at all. */
export type RepositoryContent = 'project' | 'files' | 'nothing';

interface RawRepository {
  full_name: string;
  clone_url: string;
  private: boolean;
  archived?: boolean;
  disabled?: boolean;
  pushed_at?: string | null;
  permissions?: { push?: boolean };
}

export class GitHubAccount {
  constructor(
    private readonly token: TokenGetter,
    private readonly fetcher: Fetcher = defaultFetch,
  ) {}

  async #get(path: string): Promise<StorageResult<Response>> {
    for (const force of [false, true]) {
      const t = await this.token(force);
      if (!t.ok) return forward(t);
      const r = await request(this.fetcher, SERVICE, `${API}${path}`, {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${t.value}` },
        // GitHub lets a browser keep answers for a minute: a repository just allowed would not show.
        cache: 'no-store',
      });
      // Refused although it has not expired: one try with a renewed token.
      if (!r.ok || r.value.status !== 401 || force) return r;
    }
    return fail('AUTH', 'GitHub signed you out. Sign in again.');
  }

  async #json<T>(path: string): Promise<StorageResult<T>> {
    const r = await this.#get(path);
    if (!r.ok) return forward(r);
    if (!r.value.ok) return httpFailure(SERVICE, r.value, await summary(r.value));
    return ok((await r.value.json()) as T);
  }

  /** Every page of a list GitHub wraps in an object under `key`. */
  async #all<T>(path: string, key: string): Promise<StorageResult<T[]>> {
    const out: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await this.#json<Record<string, T[]>>(`${path}?per_page=${PER_PAGE}&page=${page}`);
      if (!r.ok) return forward(r);
      const got = r.value[key] ?? [];
      out.push(...got);
      if (got.length < PER_PAGE) break;
    }
    return ok(out);
  }

  /** The account's user name. */
  async login(): Promise<StorageResult<string>> {
    const r = await this.#json<{ login: string }>('/user');
    return r.ok ? ok(r.value.login) : forward(r);
  }

  /** What the user gave the app access to and may write to, most recently used first. */
  async repositories(): Promise<StorageResult<GitHubRepository[]>> {
    const installs = await this.#all<{ id: number; suspended_at?: string | null }>(
      '/user/installations',
      'installations',
    );
    if (!installs.ok) return forward(installs);
    const found = new Map<string, RawRepository>();
    for (const i of installs.value) {
      if (i.suspended_at) continue;
      const r = await this.#all<RawRepository>(
        `/user/installations/${i.id}/repositories`,
        'repositories',
      );
      if (!r.ok) return forward(r);
      for (const x of r.value) {
        const usable = !x.archived && !x.disabled && x.permissions?.push !== false;
        if (usable) found.set(x.full_name, x);
      }
    }
    const last = (x: RawRepository) => x.pushed_at ?? '';
    return ok(
      [...found.values()]
        .sort((a, b) => last(b).localeCompare(last(a)) || a.full_name.localeCompare(b.full_name))
        .map((x) => ({ name: x.full_name, url: x.clone_url, private: x.private })),
    );
  }

  /** What is at the top of the default branch of `name` (`owner/name`). */
  async content(name: string): Promise<StorageResult<RepositoryContent>> {
    const repo = `/repos/${name.split('/').map(encodeURIComponent).join('/')}`;
    const project = await this.#get(`${repo}/contents/wren.project.json`);
    if (!project.ok) return forward(project);
    if (project.value.ok) return ok('project');
    if (project.value.status !== 404)
      return httpFailure(SERVICE, project.value, await summary(project.value));
    // 404 for "no such file" and "no commit yet" alike; the list of commits tells them apart.
    const commits = await this.#get(`${repo}/commits?per_page=1`);
    if (!commits.ok) return forward(commits);
    if (commits.value.ok) return ok('files');
    if (commits.value.status === 409) return ok('nothing');
    return httpFailure(SERVICE, commits.value, await summary(commits.value), name);
  }
}

async function summary(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: unknown };
    return typeof body.message === 'string' ? body.message : '';
  } catch {
    return '';
  }
}
