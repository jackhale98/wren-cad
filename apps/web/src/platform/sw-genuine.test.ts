import { describe, expect, it, vi } from 'vitest';
import { genuineOrMissing, isGenuineAsset } from './sw-genuine';

const WASM = '/assets/whittle-kernel-AbCd1234.wasm';
const GLUE = '/assets/whittle-kernel-AbCd1234.js';
const HTML = '<!doctype html><html><div id="root"></div></html>';
/** What Cloudflare answers for a file that isn't there: the shell, 200, even typed as Wasm. */
const shell = (type = 'text/html; charset=utf-8') =>
  new Response(HTML, { status: 200, headers: { 'content-type': type } });
const wasm = () => new Response(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
const request = (path: string) => new Request(`https://wren.example${path}`);

describe('telling a kernel file from the SPA fallback (audit 5.9)', () => {
  it('accepts real files and leaves their body readable', async () => {
    const r = wasm();
    expect(await isGenuineAsset(WASM, r)).toBe(true);
    expect((await r.arrayBuffer()).byteLength).toBe(8);
    expect(await isGenuineAsset(GLUE, new Response('var Module = {};'))).toBe(true);
    expect(
      await isGenuineAsset('/assets/osifont-x.ttf', new Response(new Uint8Array([0, 1]))),
    ).toBe(true);
  });

  it('rejects the shell whatever its content type, and empty or failed answers', async () => {
    // `_headers` gives every /assets/*.wasm path application/wasm, the fallback included.
    for (const type of ['text/html', 'application/wasm', 'text/javascript']) {
      expect(await isGenuineAsset(WASM, shell(type))).toBe(false);
      expect(await isGenuineAsset(GLUE, shell(type))).toBe(false);
    }
    expect(await isGenuineAsset(WASM, new Response(''))).toBe(false);
    expect(await isGenuineAsset(WASM, new Response('x', { status: 404 }))).toBe(false);
  });

  it('asks again past the HTTP cache, and uses the file if it is there now', async () => {
    const refetch = vi.fn(async () => wasm());
    const r = await genuineOrMissing(request(WASM), shell(), refetch);
    expect(refetch).toHaveBeenCalledWith(expect.anything(), { cache: 'reload' });
    expect(await isGenuineAsset(WASM, r)).toBe(true);
  });

  it('otherwise answers 404, which is never cached', async () => {
    expect((await genuineOrMissing(request(WASM), shell(), async () => shell())).status).toBe(404);
    const offline = async () => {
      throw new TypeError('offline');
    };
    expect((await genuineOrMissing(request(GLUE), shell(), offline)).status).toBe(404);
  });

  it('passes a real file or an honest error through without another request', async () => {
    const refetch = vi.fn();
    expect((await genuineOrMissing(request(WASM), wasm(), refetch)).status).toBe(200);
    const gone = new Response('', { status: 404 });
    expect(await genuineOrMissing(request(WASM), gone, refetch)).toBe(gone);
    expect(refetch).not.toHaveBeenCalled();
  });
});
