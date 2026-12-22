// SPDX-License-Identifier: GPL-3.0-or-later
import 'fake-indexeddb/auto';
import type { ProjectFiles, WrenDoc } from '@wren-cad/contracts';
import { SCHEMA_VERSION } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  type BlobStore,
  createOpfsStore,
  isQuotaError,
  type LibraryCodec,
  LibraryError,
  openLibrary,
} from '../src/browser';

const codec: LibraryCodec = {
  toWren: (doc, cache) =>
    new TextEncoder().encode(JSON.stringify({ doc, cache: [...(cache ?? new Map()).keys()] })),
  fromWren: (bytes) => {
    const o = JSON.parse(new TextDecoder().decode(bytes)) as { doc: WrenDoc; cache: string[] };
    return { doc: o.doc, cache: new Map(o.cache.map((k) => [k, new Uint8Array([1])])) };
  },
};

function doc(name: string, extra: Record<string, unknown> = {}): WrenDoc {
  return {
    schemaVersion: SCHEMA_VERSION,
    units: { length: 'mm', angle: 'deg' },
    params: [],
    parts: [],
    assemblies: [],
    drawings: [],
    meta: { name, created: 'c', modified: 'm', app: 'test', ...extra },
  } as WrenDoc;
}

let n = 0;
const fresh = () => `lib-${++n}`;

/** Minimal in-memory OPFS directory. */
function mockOpfs(opts: { writeError?: () => Error; noWritable?: boolean } = {}) {
  const files = new Map<string, Uint8Array>();
  const dir = {
    files,
    async getFileHandle(name: string, o?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!o?.create) throw Object.assign(new Error('nf'), { name: 'NotFoundError' });
        files.set(name, new Uint8Array(0));
      }
      return {
        async getFile() {
          const b = files.get(name) as Uint8Array;
          return new File([b as unknown as BlobPart], name);
        },
        ...(opts.noWritable
          ? {}
          : {
              async createWritable() {
                return {
                  async write(d: BufferSource) {
                    if (opts.writeError) throw opts.writeError();
                    files.set(name, new Uint8Array(d as ArrayBuffer).slice());
                  },
                  async close() {},
                };
              },
            }),
      };
    },
    async removeEntry(name: string) {
      if (!files.delete(name)) throw Object.assign(new Error('nf'), { name: 'NotFoundError' });
    },
  };
  return dir;
}

const quota = () => Object.assign(new Error('full'), { name: 'QuotaExceededError' });

describe('LocalLibrary on IndexedDB blobs', () => {
  it('CRUD, recency order, search, thumbnail', async () => {
    let t = 0;
    const lib = await openLibrary({
      codec,
      dbName: fresh(),
      disableOpfs: true,
      now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++t)),
    });
    expect(lib.backend).toBe('idb');
    expect(await lib.list()).toEqual([]);
    const thumb = new Uint8Array([137, 80, 78, 71]);
    const a = await lib.save(doc('Bracket'), undefined, thumb);
    const b = await lib.save(doc('bracket cover'));
    const c = await lib.save(doc('Gear'));
    expect(a.thumbnail).toEqual(thumb);
    expect(a.sizeBytes).toBeGreaterThan(10);
    expect((await lib.list()).map((e) => e.name)).toEqual(['Gear', 'bracket cover', 'Bracket']);
    expect((await lib.search('  BRACKET ')).map((e) => e.name)).toEqual([
      'bracket cover',
      'Bracket',
    ]);
    expect(await lib.search('zzz')).toEqual([]);
    expect((await lib.search('')).length).toBe(3);

    const opened = await lib.open(c.id);
    expect(opened.doc.meta.name).toBe('Gear');
    // re-save same name replaces in place, keeps thumbnail, bumps recency
    const a2 = await lib.save(doc('Bracket'), new Map([['x', new Uint8Array(1)]]) as ProjectFiles);
    expect(a2.id).toBe(a.id);
    expect(a2.thumbnail).toEqual(thumb);
    expect((await lib.list()).map((e) => e.name)[0]).toBe('Bracket');
    expect((await lib.open(a.id)).cache.has('x')).toBe(true);

    await lib.remove(b.id);
    expect((await lib.list()).length).toBe(2);
    await lib.remove(b.id); // idempotent
    await expect(lib.open(b.id)).rejects.toMatchObject({ code: 'not-found' });
    lib.close();
  });

  it('uses doc.meta.id and explicit id so renames do not duplicate', async () => {
    const lib = await openLibrary({ codec, dbName: fresh(), disableOpfs: true });
    const e1 = await lib.save(doc('One', { id: 'doc-1' }));
    const e2 = await lib.save(doc('Renamed', { id: 'doc-1' }));
    expect(e2.id).toBe(e1.id);
    expect((await lib.list()).map((e) => e.name)).toEqual(['Renamed']);
    const e3 = await lib.save(doc('Other'), undefined, undefined, { id: 'explicit' });
    expect(e3.id).toBe('explicit');
    lib.close();
  });

  it('reports corrupt documents', async () => {
    const bad: LibraryCodec = {
      ...codec,
      fromWren: () => {
        throw new Error('boom');
      },
    };
    const lib = await openLibrary({ codec: bad, dbName: fresh(), disableOpfs: true });
    const e = await lib.save(doc('X'));
    await expect(lib.open(e.id)).rejects.toMatchObject({ code: 'corrupt' });
    lib.close();
  });

  it('turns quota errors into a human message and leaves no partial entry', async () => {
    const store: BlobStore = {
      kind: 'idb',
      put: async () => {
        throw quota();
      },
      get: async () => undefined,
      remove: async () => {},
    };
    const lib = await openLibrary({ codec, dbName: fresh(), blobStore: store });
    const err = await lib.save(doc('Big')).catch((e) => e);
    expect(err).toBeInstanceOf(LibraryError);
    expect(err.code).toBe('quota');
    expect(err.message).toMatch(/Not enough browser storage/);
    expect(await lib.list()).toEqual([]);
    lib.close();
  });

  it('isQuotaError recognises variants', () => {
    expect(isQuotaError(quota())).toBe(true);
    expect(isQuotaError({ code: 22 })).toBe(true);
    expect(isQuotaError(new Error('The quota has been exceeded'))).toBe(true);
    expect(isQuotaError(new Error('other'))).toBe(false);
    expect(isQuotaError(null)).toBe(false);
  });
});

describe('OPFS blobs', () => {
  it('stores bytes in OPFS, metadata in IndexedDB', async () => {
    const dir = mockOpfs();
    const store = await createOpfsStore(async () => dir);
    expect(store?.kind).toBe('opfs');
    const lib = await openLibrary({ codec, dbName: fresh(), blobStore: store });
    expect(lib.backend).toBe('opfs');
    const e = await lib.save(doc('Part A'));
    // Storage name kept from before the rename (ADR-032).
    expect([...dir.files.keys()].filter((k) => k.endsWith('.whittle')).length).toBe(1);
    expect((await lib.open(e.id)).doc.meta.name).toBe('Part A');
    await lib.remove(e.id);
    expect([...dir.files.keys()].filter((k) => k.endsWith('.wrencad')).length).toBe(0);
    lib.close();
  });

  it('createOpfsStore is undefined when OPFS is missing or has no createWritable', async () => {
    expect(await createOpfsStore(async () => mockOpfs({ noWritable: true }))).toBeUndefined();
    expect(
      await createOpfsStore(async () => {
        throw new Error('no');
      }),
    ).toBeUndefined();
    expect(await createOpfsStore()).toBeUndefined(); // Node: no navigator.storage
  });

  it('falls back to IndexedDB blobs when an OPFS write fails (non-quota)', async () => {
    const dir = mockOpfs();
    const store = (await createOpfsStore(async () => dir)) as BlobStore;
    const failing: BlobStore = {
      ...store,
      put: async () => {
        throw new Error('InvalidStateError');
      },
    };
    const lib = await openLibrary({ codec, dbName: fresh(), blobStore: failing });
    const e = await lib.save(doc('Fallback'));
    expect(dir.files.size).toBe(0);
    expect((await lib.open(e.id)).doc.meta.name).toBe('Fallback');
    await lib.remove(e.id);
    lib.close();
  });

  it('does not fall back on OPFS quota errors', async () => {
    const dir = mockOpfs({ writeError: quota });
    const store = await createOpfsStore(async () => dir);
    const lib = await openLibrary({ codec, dbName: fresh(), blobStore: store });
    await expect(lib.save(doc('Full'))).rejects.toMatchObject({ code: 'quota' });
    expect(await lib.list()).toEqual([]);
    lib.close();
  });

  it('moves a document between stores without leaking the old blob', async () => {
    const dir = mockOpfs();
    const opfs = (await createOpfsStore(async () => dir)) as BlobStore;
    let failNext = true;
    const flaky: BlobStore = {
      ...opfs,
      put: async (id, b) => {
        if (failNext) throw new Error('transient');
        return opfs.put(id, b);
      },
    };
    const lib = await openLibrary({ codec, dbName: fresh(), blobStore: flaky });
    const e = await lib.save(doc('Mover')); // lands in idb
    failNext = false;
    await lib.save(doc('Mover')); // now opfs
    expect(dir.files.size).toBe(1);
    expect((await lib.open(e.id)).doc.meta.name).toBe('Mover');
    lib.close();
  });
});

/** The library's private database handle, to make its metadata write fail. */
interface Inner {
  db: object;
}

describe.each(['opfs', 'idb'] as const)('a failed save keeps the previous copy (%s)', (kind) => {
  async function setup() {
    const dir = mockOpfs();
    const blobStore = kind === 'opfs' ? await createOpfsStore(async () => dir) : undefined;
    const dbName = fresh();
    const lib = await openLibrary({
      codec,
      dbName,
      ...(blobStore ? { blobStore } : { disableOpfs: true }),
    });
    expect(lib.backend).toBe(kind);
    return { lib, dir, dbName, blobStore };
  }

  it('metadata write fails: the entry still opens with the previous document', async () => {
    const { lib, dir } = await setup();
    const first = await lib.save(doc('One', { id: 'D', modified: 'first' }));
    const inner = lib as unknown as Inner;
    const real = inner.db;
    inner.db = new Proxy(real, {
      get(t, k) {
        if (k === 'transaction')
          return () => {
            throw quota();
          };
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    const err = await lib.save(doc('One', { id: 'D', modified: 'second' })).catch((e) => e);
    expect(err).toMatchObject({ name: 'LibraryError', code: 'quota' });
    inner.db = real;
    expect((await lib.open('D')).doc.meta.modified).toBe('first');
    expect(await lib.revision('D')).toBe(first.revision);
    // The bytes of the failed save are not left behind.
    if (kind === 'opfs') expect(dir.files.size).toBe(1);
    // And the next save works.
    await lib.save(doc('One', { id: 'D', modified: 'third' }));
    expect((await lib.open('D')).doc.meta.modified).toBe('third');
    if (kind === 'opfs') expect(dir.files.size).toBe(1);
    lib.close();
  });

  it('blob write fails: the entry still opens with the previous document', async () => {
    const { lib } = await setup();
    await lib.save(doc('One', { id: 'D', modified: 'first' }));
    const store = (lib as unknown as { primary: BlobStore }).primary;
    const put = store.put;
    store.put = async () => {
      throw quota();
    };
    await expect(lib.save(doc('One', { id: 'D' }))).rejects.toMatchObject({ code: 'quota' });
    store.put = put;
    expect((await lib.open('D')).doc.meta.modified).toBe('first');
    lib.close();
  });

  it('opens and updates an entry saved before revisions (blob under the id, no key)', async () => {
    const { lib, dbName, blobStore, dir } = await setup();
    const bytes = codec.toWren(doc('Old', { id: 'D', modified: 'old' }));
    const db = (lib as unknown as { db: { put(s: string, v: unknown, k?: string): unknown } }).db;
    if (blobStore) await blobStore.put('D', bytes);
    else await db.put('blobs', bytes, 'D');
    const modified = '2026-01-01T00:00:00.000Z';
    await db.put('meta', { id: 'D', name: 'Old', modified, sizeBytes: 1, store: kind });

    const old = await lib.open('D');
    expect(old.doc.meta.modified).toBe('old');
    expect(await lib.revision('D')).toBe(old.revision);
    const next = await lib.save(doc('Old', { id: 'D', modified: 'new' }), undefined, undefined, {
      expected: old.revision,
    });
    expect(next.revision).not.toBe(old.revision);
    expect((await lib.open('D')).doc.meta.modified).toBe('new');
    if (blobStore) expect(dir.files.size).toBe(1); // the old blob is gone
    await lib.remove('D');
    if (blobStore) expect(dir.files.size).toBe(0);
    expect(dbName).toBeTruthy();
    lib.close();
  });
});

describe('revisions', () => {
  const open2 = async () => {
    const dbName = fresh();
    return [
      await openLibrary({ codec, dbName, disableOpfs: true }),
      await openLibrary({ codec, dbName, disableOpfs: true }),
    ] as const;
  };

  it('compare-and-swap: a save against an old revision writes nothing', async () => {
    const [a, b] = await open2();
    const r0 = (await a.save(doc('X', { id: 'D', modified: '0' }))).revision;
    await b.save(doc('X', { id: 'D', modified: 'b' }), undefined, undefined, { expected: r0 });
    const err = await a
      .save(doc('X', { id: 'D', modified: 'a' }), undefined, undefined, { expected: r0 })
      .catch((e) => e);
    expect(err).toMatchObject({ code: 'conflict' });
    expect((await a.open('D')).doc.meta.modified).toBe('b');
    a.close();
    b.close();
  });

  it('of two saves racing from one revision, exactly one wins', async () => {
    const [a, b] = await open2();
    for (let i = 0; i < 10; i++) {
      const expected = (await a.save(doc('X', { id: 'D' }))).revision;
      const saves = await Promise.allSettled([
        a.save(doc('X', { id: 'D', modified: 'a' }), undefined, undefined, { expected }),
        b.save(doc('X', { id: 'D', modified: 'b' }), undefined, undefined, { expected }),
      ]);
      expect(saves.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
      const winner = saves[0].status === 'fulfilled' ? 'a' : 'b';
      expect((await a.open('D')).doc.meta.modified).toBe(winner);
    }
    a.close();
    b.close();
  });

  it('expected null: only when there is no entry; a deleted entry is a conflict', async () => {
    const [a, b] = await open2();
    const opt = { expected: null };
    const e = await a.save(doc('X', { id: 'D' }), undefined, undefined, opt);
    await expect(b.save(doc('X', { id: 'D' }), undefined, undefined, opt)).rejects.toMatchObject({
      code: 'conflict',
    });
    await b.remove('D');
    expect(await a.revision('D')).toBeNull();
    await expect(
      a.save(doc('X', { id: 'D' }), undefined, undefined, { expected: e.revision }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(await a.list()).toEqual([]);
    a.close();
    b.close();
  });

  it('a thumbnail set later keeps the revision, and never lands on a newer document', async () => {
    const [a, b] = await open2();
    const png = new Uint8Array([1, 2]);
    const e = await a.save(doc('X', { id: 'D' }));
    await a.setThumbnail('D', e.revision, png);
    expect((await a.list())[0]).toMatchObject({ thumbnail: png, revision: e.revision });
    await b.save(doc('X', { id: 'D' }));
    await a.setThumbnail('D', e.revision, new Uint8Array([9]));
    expect((await a.list())[0]?.thumbnail).toEqual(png);
    a.close();
    b.close();
  });

  it('blobs left by an interrupted save are cleared a day later, never sooner', async () => {
    const dir = mockOpfs();
    const key = (ms: number) => `D__${ms.toString(36)}-1abc.whittle`;
    const recent = key(Date.now() - 60_000);
    dir.files.set(key(Date.now() - 48 * 3_600_000), new Uint8Array(1));
    dir.files.set(recent, new Uint8Array(1));
    dir.files.set('OLDSTYLE.whittle', new Uint8Array(1)); // never touched
    const withKeys = Object.assign(dir, {
      async *keys() {
        yield* [...dir.files.keys()];
      },
    });
    const store = await createOpfsStore(async () => withKeys);
    const lib = await openLibrary({ codec, dbName: fresh(), blobStore: store });
    await expect.poll(() => [...dir.files.keys()].sort()).toEqual([recent, 'OLDSTYLE.whittle']);
    lib.close();
  });
});
