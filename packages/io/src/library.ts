// SPDX-License-Identifier: GPL-3.0-or-later
// Browser-only: IndexedDB (idb) metadata + OPFS blobs with an IndexedDB-blob fallback.
import type { Id, LibraryEntry, LocalLibrary, ProjectFiles, WrenDoc } from '@wren-cad/contracts';
import { type DBSchema, type IDBPDatabase, openDB } from 'idb';

/** The subset of `ProjectCodec` (packages/document) the library needs; inject any instance. */
export interface LibraryCodec {
  toWren(doc: WrenDoc, cache?: ProjectFiles, extra?: ProjectFiles): Uint8Array;
  fromWren(bytes: Uint8Array): { doc: WrenDoc; cache: ProjectFiles; extra?: ProjectFiles };
}

export type LibraryErrorCode = 'quota' | 'not-found' | 'storage' | 'corrupt' | 'conflict';

/** Error with a message that is safe to show to the user. */
export class LibraryError extends Error {
  readonly code: LibraryErrorCode;
  constructor(code: LibraryErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LibraryError';
    this.code = code;
  }
}

/** Where document bytes live. Every save writes a new key (never over the previous copy). */
export interface BlobStore {
  readonly kind: 'opfs' | 'idb';
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  remove(key: string): Promise<void>;
  /** Keys present (used to clear blobs left by an interrupted save). */
  keys?(): Promise<string[]>;
}

/**
 * A library entry with its revision: an opaque token that changes with every save of the document
 * (`save(…, { expected })` compares against it).
 */
export interface RevisionedEntry extends LibraryEntry {
  revision: string;
}

export interface LibrarySaveOptions {
  id?: Id;
  extra?: ProjectFiles;
  /**
   * Compare-and-swap: save only while the stored entry still has this revision (`null`: only
   * while there is no entry). Otherwise nothing is written and a `conflict` error is thrown.
   * Omitted: replaces whatever is stored.
   */
  expected?: string | null;
}

interface MetaRecord {
  id: Id;
  name: string;
  modified: string;
  sizeBytes: number;
  thumbnail?: Uint8Array;
  /** Which BlobStore holds the bytes. */
  store: 'opfs' | 'idb';
  /** The blob's key in that store. Absent on entries from before revisions: the id. */
  key?: string;
}

/** Entries from before revisions have no key of their own: their save time stands in for it. */
const revisionOf = (r: MetaRecord): string => r.key ?? `saved:${r.modified}`;
const blobKey = (r: MetaRecord): string => r.key ?? r.id;

/** File-name-safe, so a key reads back from OPFS exactly as written. */
const safe = (key: string) => key.replace(/[^A-Za-z0-9_-]/g, '_');
let keySeq = 0;
function newKey(id: Id): string {
  const unique = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  return `${safe(id)}__${Date.now().toString(36)}-${(++keySeq).toString(36)}${unique}`;
}
/** When a key made by `newKey` was made (ms); null for older keys, which are never swept. */
function keyTime(key: string): number | null {
  const m = /__([0-9a-z]+)-[0-9a-z]+$/.exec(key);
  return m ? Number.parseInt(m[1] as string, 36) : null;
}
/** Unreferenced blobs this old are leftovers of an interrupted save, not one in progress. */
const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;

interface LibSchema extends DBSchema {
  meta: { key: Id; value: MetaRecord; indexes: { modified: string } };
  blobs: { key: Id; value: Uint8Array };
}

export function isQuotaError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const err = e as { name?: string; code?: number; message?: string };
  return (
    err.name === 'QuotaExceededError' ||
    err.code === 22 ||
    err.code === 1014 ||
    /quota/i.test(err.message ?? '')
  );
}

const DIR_NAME = 'whittle-library';

// Minimal OPFS typings (not all lib.dom versions include createWritable).
interface OpfsFileHandle {
  getFile(): Promise<File>;
  createWritable?: () => Promise<{
    write(d: BufferSource): Promise<void>;
    close(): Promise<void>;
    abort?: () => Promise<void>;
  }>;
}
interface OpfsDir {
  getFileHandle(name: string, o?: { create?: boolean }): Promise<OpfsFileHandle>;
  removeEntry(name: string): Promise<void>;
  keys?(): AsyncIterable<string>;
}

/** OPFS-backed store; `undefined` when OPFS (with `createWritable`) is unavailable. */
export async function createOpfsStore(
  root?: () => Promise<OpfsDir>,
): Promise<BlobStore | undefined> {
  try {
    const getRoot =
      root ??
      (async () => {
        const nav = navigator as unknown as { storage?: { getDirectory?: () => Promise<unknown> } };
        if (!nav.storage?.getDirectory) throw new Error('no OPFS');
        const r = (await nav.storage.getDirectory()) as {
          getDirectoryHandle(n: string, o?: { create?: boolean }): Promise<OpfsDir>;
        };
        return r.getDirectoryHandle(DIR_NAME, { create: true });
      });
    const dir = await getRoot();
    const probe = await dir.getFileHandle('.probe', { create: true });
    if (typeof probe.createWritable !== 'function') return undefined; // Safari main thread
    await dir.removeEntry('.probe').catch(() => undefined);
    // Storage name kept from before the rename (ADR-032): existing libraries keep working.
    const fname = (key: string) => `${safe(key)}.whittle`;
    return {
      kind: 'opfs',
      async put(id, bytes) {
        const fh = await dir.getFileHandle(fname(id), { create: true });
        const w = await (fh.createWritable as NonNullable<OpfsFileHandle['createWritable']>)();
        try {
          await w.write(bytes as unknown as BufferSource);
          await w.close();
        } catch (e) {
          await w.abort?.().catch(() => undefined);
          throw e;
        }
      },
      async get(id) {
        try {
          const fh = await dir.getFileHandle(fname(id));
          return new Uint8Array(await (await fh.getFile()).arrayBuffer());
        } catch (e) {
          if ((e as { name?: string }).name === 'NotFoundError') return undefined;
          throw e;
        }
      },
      async remove(id) {
        try {
          await dir.removeEntry(fname(id));
        } catch (e) {
          if ((e as { name?: string }).name !== 'NotFoundError') throw e;
        }
      },
      async keys() {
        const out: string[] = [];
        if (!dir.keys) return out;
        for await (const n of dir.keys()) if (n.endsWith('.whittle')) out.push(n.slice(0, -8));
        return out;
      },
    };
  } catch {
    return undefined;
  }
}

export interface LibraryOptions {
  codec: LibraryCodec;
  /** IndexedDB database name (default `whittle-library`). */
  dbName?: string;
  /** Override blob storage (tests). Default: OPFS when usable, else IndexedDB blobs. */
  blobStore?: BlobStore;
  /** Force the IndexedDB blob fallback even if OPFS works. */
  disableOpfs?: boolean;
  now?: () => Date;
  newId?: () => Id;
}

function defaultId(): Id {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Local document library: implements `LocalLibrary`. Create with `openLibrary()`. */
export class IdbLibrary implements LocalLibrary {
  private constructor(
    private readonly db: IDBPDatabase<LibSchema>,
    private readonly primary: BlobStore,
    private readonly idbBlobs: BlobStore,
    private readonly opts: Required<Pick<LibraryOptions, 'codec' | 'now' | 'newId'>>,
  ) {}

  static async open(options: LibraryOptions): Promise<IdbLibrary> {
    const db = await openDB<LibSchema>(options.dbName ?? 'whittle-library', 1, {
      upgrade(d) {
        const meta = d.createObjectStore('meta', { keyPath: 'id' });
        meta.createIndex('modified', 'modified');
        d.createObjectStore('blobs');
      },
    });
    const idbBlobs: BlobStore = {
      kind: 'idb',
      async put(id, bytes) {
        await db.put('blobs', bytes, id);
      },
      get: (id) => db.get('blobs', id),
      async remove(id) {
        await db.delete('blobs', id);
      },
      keys: () => db.getAllKeys('blobs'),
    };
    const primary =
      options.blobStore ?? (options.disableOpfs ? undefined : await createOpfsStore()) ?? idbBlobs;
    const lib = new IdbLibrary(db, primary, idbBlobs, {
      codec: options.codec,
      now: options.now ?? (() => new Date()),
      newId: options.newId ?? defaultId,
    });
    void lib.sweep().catch(() => undefined);
    return lib;
  }

  /** Where new documents are written. */
  get backend(): 'opfs' | 'idb' {
    return this.primary.kind;
  }

  close(): void {
    this.db.close();
  }

  private store(kind: 'opfs' | 'idb'): BlobStore {
    return kind === this.primary.kind ? this.primary : this.idbBlobs;
  }

  /** Removes blobs an interrupted save left behind (never one that could still be in progress). */
  private async sweep(): Promise<void> {
    const old = Date.now() - ORPHAN_AGE_MS;
    for (const store of new Set([this.primary, this.idbBlobs])) {
      const orphans = ((await store.keys?.()) ?? []).filter((k) => (keyTime(k) ?? old) < old);
      if (orphans.length === 0) continue;
      const used = new Set((await this.db.getAll('meta')).map(blobKey));
      for (const k of orphans) if (!used.has(k)) await store.remove(k);
    }
  }

  private toEntry(r: MetaRecord): RevisionedEntry {
    const e: RevisionedEntry = {
      revision: revisionOf(r),
      id: r.id,
      name: r.name,
      modified: r.modified,
      sizeBytes: r.sizeBytes,
    };
    if (r.thumbnail) e.thumbnail = r.thumbnail;
    return e;
  }

  async list(): Promise<RevisionedEntry[]> {
    try {
      const all = await this.db.getAll('meta');
      all.sort((a, b) => (a.modified < b.modified ? 1 : a.modified > b.modified ? -1 : 0));
      return all.map((r) => this.toEntry(r));
    } catch (e) {
      throw this.wrap(e, 'list the library');
    }
  }

  async search(query: string): Promise<RevisionedEntry[]> {
    const q = query.trim().toLowerCase();
    const all = await this.list();
    return q ? all.filter((e) => e.name.toLowerCase().includes(q)) : all;
  }

  /** The stored revision, or null when the library has no such entry. */
  async revision(id: Id): Promise<string | null> {
    try {
      const meta = await this.db.get('meta', id);
      return meta ? revisionOf(meta) : null;
    } catch (e) {
      throw this.wrap(e, 'read the library');
    }
  }

  async open(
    id: Id,
  ): Promise<{ doc: WrenDoc; cache: ProjectFiles; extra: ProjectFiles; revision: string }> {
    let meta: MetaRecord | undefined;
    let bytes: Uint8Array | undefined;
    try {
      // Another tab may save (and drop the previous blob) between the two reads: follow it.
      for (let i = 0; i < 5 && !bytes; i++) {
        const next = await this.db.get('meta', id);
        if (!next || (meta && revisionOf(next) === revisionOf(meta))) break;
        meta = next;
        bytes = await this.store(meta.store).get(blobKey(meta));
      }
    } catch (e) {
      throw this.wrap(e, 'open the document');
    }
    if (!meta || !bytes) {
      throw new LibraryError('not-found', 'That document is no longer in the library.');
    }
    try {
      const r = this.opts.codec.fromWren(bytes);
      return {
        doc: r.doc,
        cache: r.cache,
        extra: r.extra ?? new Map(),
        revision: revisionOf(meta),
      };
    } catch (e) {
      throw new LibraryError(
        'corrupt',
        `"${meta.name}" could not be read; the saved file may be damaged.`,
        { cause: e },
      );
    }
  }

  /**
   * Save (insert or replace). The id is `options.id`, else `doc.meta.id` when the document carries
   * one, else the id of the entry with the same name, else a fresh UUID.
   *
   * The bytes go under a new key; the entry then switches to them in one transaction (which also
   * checks `options.expected`), and only after that is the previous blob dropped. So a failure at
   * any step leaves the previous copy in place and openable.
   */
  async save(
    doc: WrenDoc,
    cache?: ProjectFiles,
    thumbnail?: Uint8Array,
    options: LibrarySaveOptions = {},
  ): Promise<RevisionedEntry> {
    const name = doc.meta.name || 'Untitled';
    let id = options.id ?? (doc.meta as { id?: unknown }).id;
    try {
      if (typeof id !== 'string') {
        id = (await this.db.getAll('meta')).find((r) => r.name === name)?.id ?? this.opts.newId();
      }
      // Cheap early check; the transaction below is the one that decides.
      if (options.expected !== undefined)
        this.check(await this.db.get('meta', id as string), options.expected);
    } catch (e) {
      throw this.wrap(e, 'save the document');
    }
    const docId: Id = id as string;
    const bytes = this.opts.codec.toWren(doc, cache, options.extra);

    // 1. blob: primary, falling back to IndexedDB for non-quota failures.
    const key = newKey(docId);
    const drop = (kind: 'opfs' | 'idb', k: string) =>
      this.store(kind)
        .remove(k)
        .catch(() => undefined);
    let kind = this.primary.kind;
    try {
      await this.primary.put(key, bytes);
    } catch (e) {
      await drop(kind, key); // a half-written file
      if (isQuotaError(e) || this.primary === this.idbBlobs)
        throw this.wrap(e, 'save the document', name);
      try {
        await this.idbBlobs.put(key, bytes);
        kind = 'idb';
      } catch (e2) {
        throw this.wrap(e2, 'save the document', name);
      }
    }
    // 2. metadata: the commit point.
    let prev: MetaRecord | undefined;
    let rec: MetaRecord;
    try {
      const tx = this.db.transaction('meta', 'readwrite');
      tx.done.catch(() => undefined); // awaited below; never unhandled when a step fails first
      prev = await tx.store.get(docId);
      if (options.expected !== undefined) this.check(prev, options.expected);
      rec = {
        id: docId,
        name,
        modified: this.opts.now().toISOString(),
        sizeBytes: bytes.byteLength,
        store: kind,
        key,
        ...(thumbnail ? { thumbnail } : prev?.thumbnail ? { thumbnail: prev.thumbnail } : {}),
      };
      await tx.store.put(rec);
      await tx.done;
    } catch (e) {
      await drop(kind, key);
      throw this.wrap(e, 'save the document', name);
    }
    // 3. the previous copy is no longer needed
    if (prev) await drop(prev.store, blobKey(prev));
    return this.toEntry(rec);
  }

  private check(stored: MetaRecord | undefined, expected: string | null): void {
    if ((stored ? revisionOf(stored) : null) === expected) return;
    throw new LibraryError(
      'conflict',
      stored
        ? 'This document was saved somewhere else in the meantime.'
        : 'This document was deleted from the library in the meantime.',
    );
  }

  /**
   * Sets an entry's thumbnail without touching the document or its revision; ignored when the
   * entry is gone or has moved past `revision` (returns false).
   */
  async setThumbnail(id: Id, revision: string, thumbnail: Uint8Array): Promise<boolean> {
    try {
      const tx = this.db.transaction('meta', 'readwrite');
      const rec = await tx.store.get(id);
      const current = !!rec && revisionOf(rec) === revision;
      if (current) await tx.store.put({ ...rec, thumbnail });
      await tx.done;
      return current;
    } catch (e) {
      throw this.wrap(e, 'save the thumbnail');
    }
  }

  async remove(id: Id): Promise<void> {
    try {
      const meta = await this.db.get('meta', id);
      if (!meta) return;
      // Entry first: a failure in between leaves a stray blob, never an entry that won't open.
      await this.db.delete('meta', id);
      await this.store(meta.store)
        .remove(blobKey(meta))
        .catch(() => undefined);
    } catch (e) {
      throw this.wrap(e, 'delete the document');
    }
  }

  /** Approximate browser storage usage/quota, when the platform reports it. */
  async estimate(): Promise<{ usage: number; quota: number } | undefined> {
    const s = (globalThis.navigator as Navigator | undefined)?.storage;
    if (!s?.estimate) return undefined;
    const { usage, quota } = await s.estimate();
    return { usage: usage ?? 0, quota: quota ?? 0 };
  }

  private wrap(e: unknown, action: string, name?: string): LibraryError {
    if (e instanceof LibraryError) return e;
    if (isQuotaError(e)) {
      return new LibraryError(
        'quota',
        `Not enough browser storage to ${action}${name ? ` ("${name}")` : ''}. Delete some library items or use Save to disk instead.`,
        { cause: e },
      );
    }
    return new LibraryError(
      'storage',
      `Could not ${action}: the browser's local storage is unavailable or failed.`,
      { cause: e },
    );
  }
}

/** Open the local library (IndexedDB metadata, OPFS blobs with IndexedDB fallback). */
export const openLibrary = (options: LibraryOptions): Promise<IdbLibrary> =>
  IdbLibrary.open(options);
