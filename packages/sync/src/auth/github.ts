// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Sign-in with the site's GitHub App (owner, 2026-12-26). The user signs in on GitHub and chooses
 * there which repositories the app may use, so there is no token to make and paste. A user access
 * token of an app lasts 8 hours; its refresh token 6 months, **and works once**: whoever renews
 * gets a new pair, and the old one is refused from then on (`oauthTokenSource` renews one at a time).
 * GitHub wants the client secret for both, so both go through the Worker (`TokenExchange`).
 */

import type { StorageResult } from '@wren-cad/contracts';
import { fail, forward, ok } from '../providers/common';
import type { OAuthCredential, TokenEndpointBody, TokenExchange } from './types';

export const GITHUB_AUTHORIZE = 'https://github.com/login/oauth/authorize';

/** No scopes: what an app may do is set on the app, and where on its installations. */
export function githubAuthorizeUrl(
  clientId: string,
  redirectUri: string,
  state: string,
  challenge: string,
): string {
  const url = new URL(GITHUB_AUTHORIZE);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

/** What GitHub answers (with status 200) when the code or the refresh token is spent or unknown. */
const REFUSED = new Set(['bad_verification_code', 'bad_refresh_token', 'invalid_grant']);

function tokens(body: TokenEndpointBody, now: number): StorageResult<OAuthCredential> {
  if (!body.access_token) {
    const why = body.error_description || body.error || 'sign-in failed';
    return fail(REFUSED.has(body.error ?? '') ? 'AUTH' : 'REMOTE', `GitHub: ${why}`);
  }
  return ok({
    kind: 'oauth',
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    // An app can be set to give tokens that do not expire: then there is nothing to renew.
    expiresAt: body.expires_in ? now + body.expires_in * 1000 : null,
  });
}

export async function exchangeGitHubCode(
  exchange: TokenExchange,
  input: { code: string; verifier: string; redirectUri: string },
  now = Date.now(),
): Promise<StorageResult<OAuthCredential>> {
  const r = await exchange('github', 'token', {
    code: input.code,
    code_verifier: input.verifier,
    redirect_uri: input.redirectUri,
  });
  return r.ok ? tokens(r.value, now) : forward(r);
}

export async function refreshGitHubToken(
  exchange: TokenExchange,
  refreshToken: string,
  now = Date.now(),
): Promise<StorageResult<OAuthCredential>> {
  const r = await exchange('github', 'refresh', { refresh_token: refreshToken });
  return r.ok ? tokens(r.value, now) : forward(r);
}
