// SPDX-License-Identifier: GPL-3.0-or-later
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { RecordCache } from '../src/record-cache';

let cache: RecordCache;
let clock: number;
let n = 0;
beforeEach(async () => {
  clock = 0;
  cache = await RecordCache.open({
    dbName: `records-${n++}`,
    maxBytes: 100,
    now: () => ++clock,
  });
});
const settled = () => new Promise((r) => setTimeout(r, 5));

describe('RecordCache', () => {
  it('gives back what was stored, typed arrays included, and replaces by id', async () => {
    const value = { key: 'k', mesh: { positions: new Float32Array([1, 2, 3]) } };
    await cache.put(['doc', 'part', ''], value, 10);
    expect(await cache.get(['doc', 'part', ''])).toEqual(value);
    expect(await cache.get(['doc', 'part', 'long'])).toBeUndefined();
    await cache.put(['doc', 'part', ''], { key: 'k2' }, 10);
    expect(await cache.get(['doc', 'part', ''])).toEqual({ key: 'k2' });
    expect(await cache.ids()).toEqual([['doc', 'part', '']]);
  });

  it('drops the records used longest ago when it is full', async () => {
    await cache.put(['d', 'a'], 'a', 40);
    await cache.put(['d', 'b'], 'b', 40);
    await cache.get(['d', 'a']); // a is now the more recent of the two
    await settled();
    await cache.put(['d', 'c'], 'c', 40);
    expect(await cache.ids()).toEqual([
      ['d', 'a'],
      ['d', 'c'],
    ]);
    expect(await cache.get(['d', 'b'])).toBeUndefined();
  });

  it('never holds a record larger than itself, nor an old one in its place', async () => {
    await cache.put(['d', 'a'], 'old', 10);
    await cache.put(['d', 'b'], 'b', 10);
    await cache.put(['d', 'a'], 'huge', 101);
    expect(await cache.ids()).toEqual([['d', 'b']]);
  });

  it('removes one project and nothing of another', async () => {
    await cache.put(['d1', 'a', ''], 1, 1);
    await cache.put(['d1', 'b', 'long'], 1, 1);
    await cache.put(['d10', 'a', ''], 1, 1);
    await cache.put(['d', 'a', ''], 1, 1);
    await cache.removeOwner('d1');
    expect(await cache.ids()).toEqual([
      ['d', 'a', ''],
      ['d10', 'a', ''],
    ]);
    await cache.clear();
    expect(await cache.ids()).toEqual([]);
  });

  it('a value that cannot be stored fails the call and leaves the old record', async () => {
    await cache.put(['d', 'a'], 'kept', 10);
    await expect(cache.put(['d', 'a'], { f: () => 0 }, 10)).rejects.toThrow();
    expect(await cache.get(['d', 'a'])).toBe('kept');
  });
});
