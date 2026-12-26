import { describe, expect, it } from 'vitest';
import { GitHubAccount } from '../../src/providers/github';
import { must } from '../support/fetch';

/** A tiny api.github.com: path (without the paging) → answer. */
function api(routes: Record<string, (page: number) => Response>, seen: string[] = []) {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get('authorization');
    seen.push(`${auth} ${url.pathname}${url.search}`);
    const route = routes[url.pathname];
    return route
      ? route(Number(url.searchParams.get('page') ?? 1))
      : new Response('{}', { status: 404 });
  }) as typeof fetch;
  return new GitHubAccount(async (force) => ({ ok: true, value: force ? 'new' : 'old' }), fetcher);
}
const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const repo = (full_name: string, more: object = {}) => ({
  full_name,
  clone_url: `https://github.com/${full_name}.git`,
  private: false,
  permissions: { admin: true, push: true, pull: true },
  ...more,
});

describe('GitHubAccount', () => {
  it('lists the repositories of every installation it may write to, the latest used first', async () => {
    const many = Array.from({ length: 100 }, (_, i) => repo(`org/r${i}`));
    const seen: string[] = [];
    const a = api(
      {
        '/user/installations': json({
          total_count: 3,
          installations: [{ id: 1 }, { id: 2 }, { id: 3, suspended_at: '2026-01-01T00:00:00Z' }],
        }),
        '/user/installations/1/repositories': json({
          repositories: [
            repo('ann/older', { pushed_at: '2026-01-01T00:00:00Z' }),
            repo('ann/secret', { private: true, pushed_at: '2026-12-01T00:00:00Z' }),
            repo('ann/archived', { archived: true }),
            repo('ann/read-only', { permissions: { push: false } }),
          ],
        }),
        '/user/installations/2/repositories': (page) =>
          json({ repositories: page === 1 ? many : [repo('org/last')] })(),
      },
      seen,
    );
    const list = must(await a.repositories());
    expect(list).toHaveLength(103);
    expect(list.slice(0, 2)).toEqual([
      { name: 'ann/secret', url: 'https://github.com/ann/secret.git', private: true },
      { name: 'ann/older', url: 'https://github.com/ann/older.git', private: false },
    ]);
    expect(list.some((r) => /archived|read-only/.test(r.name))).toBe(false);
    expect(list.some((r) => r.name === 'org/last')).toBe(true);
    expect(seen.filter((s) => s.includes('/installations/2/'))).toHaveLength(2);
    expect(seen.some((s) => s.includes('/installations/3/'))).toBe(false);
  });

  it('tells a project from other files and from an empty repository', async () => {
    const at = (contents: number, commits: number) =>
      api({
        '/repos/ann/x/contents/wren.project.json': json({}, contents),
        '/repos/ann/x/commits': json({ message: 'Git Repository is empty.' }, commits),
      }).content('ann/x');
    expect(must(await at(200, 200))).toBe('project');
    expect(must(await at(404, 200))).toBe('files');
    expect(must(await at(404, 409))).toBe('nothing');
    const gone = await at(404, 404);
    expect(gone.ok || gone.error.code).toBe('NOT_FOUND');
    const refused = await at(403, 200);
    expect(refused.ok || refused.error.code).toBe('PERMISSION');
  });

  it('tries once more with a renewed token when GitHub refuses the present one', async () => {
    const seen: string[] = [];
    let calls = 0;
    const a = api({ '/user': () => json({ login: 'ann' }, ++calls === 1 ? 401 : 200)() }, seen);
    expect(must(await a.login())).toBe('ann');
    expect(seen).toEqual(['Bearer old /user', 'Bearer new /user']);
    const b = await api({ '/user': json({}, 401) }).login();
    expect(b.ok || b.error.code).toBe('AUTH');
  });
});
