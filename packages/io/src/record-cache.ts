// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A bounded store of regenerable records in IndexedDB (M6 6.1c, ADR-110: the shapes of the parts of
 * a project). It is apart from the library on purpose: a save of a project writes the whole
 * project, and must not carry megabytes of meshes with it. Everything here can be made again, so
 * the records used longest ago go when it is full, and losing all of it only costs time.
 */
import { type DBSchema, type IDBPDatabase, openDB } from 'idb';

/** Where a record belongs, outermost first, e.g. `[project, part, configuration]`. */
export type RecordId = readonly string[];

interface RecordInfo {
  id: string[];
  bytes: number;
  usedAt: number;
}

interface CacheSchema extends DBSchema {
  /** Apart from the values, so that counting and expiring never reads them. */
  info: { key: string[]; value: RecordInfo };
  values: { key: string[]; value: unknown };
}

export interface RecordCacheOptions {
  dbName: string;
  /** What all records together may take (each says its own size, `put`). */
  maxBytes: number;
  now?: () => number;
}

export class RecordCache {
  private constructor(
    private readonly db: IDBPDatabase<CacheSchema>,
    private readonly maxBytes: number,
    private readonly now: () => number,
  ) {}

  static async open(options: RecordCacheOptions): Promise<RecordCache> {
    const db = await openDB<CacheSchema>(options.dbName, 1, {
      upgrade(d) {
        d.createObjectStore('info', { keyPath: 'id' });
        d.createObjectStore('values');
      },
      // Another tab wants a newer version: let it, this one goes without a cache.
      blocking: (_from, _to, event) => (event.target as IDBDatabase | null)?.close(),
    });
    return new RecordCache(db, options.maxBytes, options.now ?? Date.now);
  }

  /** The record, or undefined. Reading it makes it the last to go. */
  async get(id: RecordId): Promise<unknown> {
    const key = [...id];
    const value = await this.db.get('values', key);
    if (value !== undefined) void this.touch(key).catch(() => undefined);
    return value;
  }

  private async touch(key: string[]): Promise<void> {
    const tx = this.db.transaction('info', 'readwrite');
    const info = await tx.store.get(key);
    if (info) await tx.store.put({ ...info, usedAt: this.now() });
    await tx.done;
  }

  /**
   * Stores a record (structured-clonable), replacing the one with this id, and drops the ones used
   * longest ago until everything fits. A record larger than the whole cache is not kept.
   */
  async put(id: RecordId, value: unknown, bytes: number): Promise<void> {
    const key = [...id];
    const tx = this.db.transaction(['info', 'values'], 'readwrite');
    const info = tx.objectStore('info');
    const values = tx.objectStore('values');
    const drop = (k: string[]) => Promise.all([info.delete(k), values.delete(k)]);
    try {
      if (bytes > this.maxBytes) await drop(key);
      else {
        await Promise.all([
          values.put(value, key),
          info.put({ id: key, bytes, usedAt: this.now() }),
        ]);
        const all = await info.getAll();
        let total = all.reduce((n, r) => n + r.bytes, 0);
        all.sort((a, b) => a.usedAt - b.usedAt);
        for (const old of all) {
          if (total <= this.maxBytes) break;
          if (indexedDB.cmp(old.id, key) === 0) continue;
          await drop(old.id);
          total -= old.bytes;
        }
      }
      await tx.done;
    } catch (e) {
      tx.done.catch(() => undefined); // the same failure, already on its way to the caller
      throw e;
    }
  }

  /** Drops every record whose id starts with `owner`. */
  async removeOwner(owner: string): Promise<void> {
    // In IndexedDB's order an array key sorts after every string: this is all of `[owner, …]`.
    const range = IDBKeyRange.bound([owner], [owner, []]);
    const tx = this.db.transaction(['info', 'values'], 'readwrite');
    await Promise.all([
      tx.objectStore('info').delete(range),
      tx.objectStore('values').delete(range),
      tx.done,
    ]);
  }

  async clear(): Promise<void> {
    const tx = this.db.transaction(['info', 'values'], 'readwrite');
    await Promise.all([tx.objectStore('info').clear(), tx.objectStore('values').clear(), tx.done]);
  }

  /** Ids present, in key order (tests and diagnostics). */
  ids(): Promise<string[][]> {
    return this.db.getAllKeys('info');
  }

  close(): void {
    this.db.close();
  }
}
