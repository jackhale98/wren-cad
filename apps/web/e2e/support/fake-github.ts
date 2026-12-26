/**
 * GitHub as far as the app's GitHub App sign-in uses it (ADR-114), on its own origins so the
 * browser applies CORS: the sign-in page, the Worker's token exchange, `api.github.com`, and the
 * repositories themselves on a real git server that takes only tokens that are valid now.
 *
 * Like GitHub: PKCE is checked, a code and a refresh token work once, and renewing ends the token
 * before it.
 */

import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type GitServer, startGitServer } from './git-server';

export const APP = { clientId: 'Iv23.wren-e2e', slug: 'wren-e2e' };

export interface FakeGitHub {
  /** `__wrenSyncOverrides` for a page that uses it. */
  overrides: unknown;
  git: GitServer;
  /** On GitHub, the user lets the app use these repositories (`owner/name`). */
  allow(...names: string[]): void;
  /** Seconds the tokens given from now on last. */
  lifetime: number;
  /** The user withdraws the app's access: every token ends. */
  revoke(): void;
  /** Renewals so far, and how many were refused (a refresh token used twice). */
  renewed: number;
  refused: number;
  /** Every token given out, to check that none is stored or sent in plain text. */
  issued: string[];
  close(): void;
}

const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');

export async function startFakeGitHub(): Promise<FakeGitHub> {
  const codes = new Map<string, string>();
  const access = new Set<string>();
  /** Refresh token → the access token that ends with it. */
  const refresh = new Map<string, string>();
  const allowed: string[] = [];

  const git = await startGitServer(
    'ann/workshop',
    { 'README.md': '# Workshop\n', 'notes/todo.txt': 'sharpen the saw\n' },
    { auth: (s) => s.startsWith('x-access-token:') && access.has(s.slice(15)) },
  );
  const has = (repo: string, what: string) => {
    try {
      git.git(`${repo}.git`, 'cat-file', '-e', what);
      return true;
    } catch {
      return false;
    }
  };

  const tokens = () => {
    const a = `ghu_${randomBytes(12).toString('hex')}`;
    const r = `ghr_${randomBytes(12).toString('hex')}`;
    access.add(a);
    refresh.set(r, a);
    fake.issued.push(a, r);
    return { access_token: a, refresh_token: r, expires_in: fake.lifetime, token_type: 'bearer' };
  };
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const body = async (req: IncomingMessage) => {
    let s = '';
    for await (const c of req) s += c;
    return JSON.parse(s || '{}') as Record<string, string>;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake.invalid');
    const { origin } = req.headers;
    if (origin) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      res.setHeader('access-control-allow-headers', 'Authorization, Content-Type, Accept');
    }
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();

    if (url.pathname === '/login/oauth/authorize') {
      const q = url.searchParams;
      if (q.get('client_id') !== APP.clientId || q.get('code_challenge_method') !== 'S256')
        return void res.writeHead(404).end();
      const back = (answer: Record<string, string>) => {
        const to = new URL(q.get('redirect_uri') ?? '/');
        to.search = new URLSearchParams({ ...answer, state: q.get('state') ?? '' }).toString();
        return to.toString().replaceAll('&', '&amp;');
      };
      const code = randomBytes(10).toString('hex');
      codes.set(code, q.get('code_challenge') ?? '');
      const denied = {
        error: 'access_denied',
        error_description: 'The user has denied your application access.',
      };
      // A page of its own, as on GitHub: the app is really left, and its isolation with it.
      return void res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          `<title>Sign in</title><a href="${back({ code })}">Authorize</a> <a href="${back(denied)}">Cancel</a>`,
        );
    }
    if (url.pathname === '/worker/oauth/github/token') {
      const b = await body(req);
      const want = codes.get(b.code ?? '');
      codes.delete(b.code ?? '');
      return want && s256(b.code_verifier ?? '') === want
        ? json(res, 200, tokens())
        : json(res, 200, { error: 'bad_verification_code' });
    }
    if (url.pathname === '/worker/oauth/github/refresh') {
      const { refresh_token = '' } = await body(req);
      const old = refresh.get(refresh_token);
      if (!old) {
        fake.refused += 1;
        return json(res, 200, { error: 'bad_refresh_token' });
      }
      refresh.delete(refresh_token);
      access.delete(old);
      fake.renewed += 1;
      return json(res, 200, tokens());
    }

    if (!access.has((req.headers.authorization ?? '').replace(/^Bearer /, '')))
      return json(res, 401, { message: 'Bad credentials' });
    if (url.pathname === '/api/user') return json(res, 200, { login: 'ann' });
    if (url.pathname === '/api/user/installations')
      return json(res, 200, { installations: allowed.length ? [{ id: 7 }] : [] });
    if (url.pathname === '/api/user/installations/7/repositories')
      return json(res, 200, {
        repositories: allowed.map((full_name) => ({
          full_name,
          clone_url: `https://github.com/${full_name}.git`,
          private: true,
          permissions: { push: true, pull: true },
        })),
      });
    const repo = /^\/api\/repos\/([^/]+\/[^/]+)\/(.+)$/.exec(url.pathname);
    if (repo?.[1] && allowed.includes(repo[1])) {
      if (repo[2] === 'commits')
        return has(repo[1], 'HEAD')
          ? json(res, 200, [{}])
          : json(res, 409, { message: 'Git Repository is empty.' });
      const file = (repo[2] ?? '').replace(/^contents\//, '');
      if (has(repo[1], `HEAD:${file}`)) return json(res, 200, { type: 'file' });
    }
    return json(res, 404, { message: 'Not Found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  const at = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

  const fake: FakeGitHub = {
    overrides: {
      endpoints: {
        'https://api.github.com': `${at}/api`,
        'https://github.com/login': `${at}/login`,
        'https://github.com': git.url,
      },
      config: {
        githubClientId: APP.clientId,
        githubAppSlug: APP.slug,
        syncWorkerUrl: `${at}/worker`,
      },
    },
    git,
    allow: (...names) => void allowed.push(...names),
    lifetime: 28_800,
    revoke: () => {
      access.clear();
      refresh.clear();
    },
    renewed: 0,
    refused: 0,
    issued: [],
    close: () => {
      server.closeAllConnections();
      server.close();
      git.close();
    },
  };
  return fake;
}
