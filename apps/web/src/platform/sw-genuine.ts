/**
 * Cloudflare answers a path it does not have with the app shell and status 200 (SPA fallback,
 * ADR-082), so a kernel file missing mid-deploy arrives as HTML. Status alone can't tell; these
 * checks look at the first bytes. Used by the service worker (src/sw.ts) for the files it caches
 * forever. Pure, unit-tested.
 */

/** The first bytes of a response's body, without consuming `response`. */
async function firstBytes(response: Response, n: number): Promise<Uint8Array> {
  const reader = response.clone().body?.getReader();
  if (!reader) return new Uint8Array(0);
  const out = new Uint8Array(n);
  let have = 0;
  try {
    while (have < n) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const part = value.subarray(0, n - have);
      out.set(part, have);
      have += part.length;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return out.subarray(0, have);
}

/** Whether a 200 response really is the asset `pathname` names, not an HTML page in its place. */
export async function isGenuineAsset(pathname: string, response: Response): Promise<boolean> {
  if (response.status !== 200) return false;
  if (pathname.endsWith('.wasm')) {
    const b = await firstBytes(response, 4);
    return b[0] === 0x00 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d; // "\0asm"
  }
  if (/\btext\/html\b/i.test(response.headers.get('content-type') ?? '')) return false;
  const start = new TextDecoder().decode(await firstBytes(response, 64));
  return !/^\s*<(!doctype|html|!--)/i.test(start);
}

/** What the app gets instead of the wrong page: a plain failure it already handles and retries. */
export const missingAsset = (pathname: string): Response =>
  new Response(`${pathname} is not on the server`, {
    status: 404,
    statusText: 'Not Found',
    headers: { 'Content-Type': 'text/plain' },
  });

/**
 * Checks a network answer: genuine passes through; otherwise asks once more past the browser's
 * HTTP cache (which may hold the wrong page as "immutable"), and then reports it missing.
 */
export async function genuineOrMissing(
  request: Request,
  response: Response,
  refetch: (request: Request, init: RequestInit) => Promise<Response>,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (response.status !== 200 || (await isGenuineAsset(pathname, response))) return response;
  const again = await refetch(request, { cache: 'reload' }).catch(() => null);
  if (again && (again.status !== 200 || (await isGenuineAsset(pathname, again)))) return again;
  return missingAsset(pathname);
}
