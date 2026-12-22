/// Sync never turns a missing or unlinked local copy into remote deletions, never hangs on a file
/// it can't read, and never reports a merge that did not happen.

import { PARAMS_FILE, toFiles } from '@wren-cad/document';
import { afterEach, describe, expect, it } from 'vitest';
import { MemorySyncStore } from '../../src/engine/store';
import { docMerger } from '../../src/merge/merge';
import { MemoryProvider } from '../../src/providers/memory';
import { Device, LINK, remoteSnapshot } from '../support/device';
import { makeDoc, paramOf, withParam } from '../support/project';

const abs = (p: string) => `${LINK.path}/${p}`;
const devices: Device[] = [];
afterEach(() => {
  for (const d of devices.splice(0)) d.engine.dispose();
});

async function linked(options: ConstructorParameters<typeof Device>[2] = {}) {
  const remote = new MemoryProvider();
  for (const [p, b] of toFiles(makeDoc({ width: '40 mm', height: '20 mm' }))) remote.put(abs(p), b);
  const store = new MemorySyncStore();
  const a = new Device(remote, store, { merger: docMerger, ...options });
  devices.push(a);
  await a.sync();
  expect(paramOf(a.doc(), 'width')).toBe('40 mm');
  return { remote, store, a };
}

describe('a missing local copy is never pushed as deletions (audit 1.1)', () => {
  it('refuses when the local manifest is absent', async () => {
    const { remote, store, a } = await linked();
    const before = remoteSnapshot(remote.files);
    store.files.clear();
    const r = await a.engine.syncNow();
    expect(r.ok).toBe(false);
    expect(remoteSnapshot(remote.files)).toEqual(before);
    expect(a.engine.status()).toMatchObject({ state: 'error' });
  });

  it('refuses when the copy disappears during the round, after the first read', async () => {
    const { remote, store, a } = await linked();
    const before = remoteSnapshot(remote.files);
    const list = remote.list.bind(remote);
    remote.list = async (o) => {
      store.files.clear();
      return list(o);
    };
    expect((await a.engine.syncNow()).ok).toBe(false);
    expect(remoteSnapshot(remote.files)).toEqual(before);
  });

  it('reports a working copy that can’t be read instead of treating it as empty', async () => {
    const { remote, store, a } = await linked();
    const before = remoteSnapshot(remote.files);
    store.readFiles = async () => {
      throw new Error('That document is no longer in the library.');
    };
    expect(await a.engine.syncNow()).toMatchObject({ ok: false });
    expect(remoteSnapshot(remote.files)).toEqual(before);
    expect(a.engine.status()).toMatchObject({
      state: 'error',
      error: { message: expect.stringContaining('no longer in the library') },
    });
  });

  it('still pushes a deliberate deletion of one file', async () => {
    const { remote, a } = await linked();
    a.save('notes/a.txt', 'x');
    await a.sync();
    expect(remote.text(abs('notes/a.txt'))).toBe('x');
    a.save('notes/a.txt', null);
    await a.sync();
    expect(remote.text(abs('notes/a.txt'))).toBeUndefined();
  });

  it.each(['disposed', 'unlinked'] as const)('pushes nothing once %s mid-round', async (how) => {
    let isLinked = true;
    const { remote, a } = await linked({ isLinked: () => isLinked });
    const before = remoteSnapshot(remote.files);
    a.saveDoc(withParam(a.doc(), 'width', '50 mm'));
    const list = remote.list.bind(remote);
    remote.list = async (o) => {
      if (how === 'disposed') a.engine.dispose();
      else isLinked = false;
      return list(o);
    };
    expect((await a.engine.syncNow()).ok).toBe(false);
    expect(remoteSnapshot(remote.files)).toEqual(before);
    expect(paramOf(a.doc(), 'width')).toBe('50 mm');
  });
});

describe('a file that can’t be read ends in a visible error (audit 5.1)', () => {
  it('leaves "Syncing", says which file, and recovers when it is fixed', async () => {
    const { remote, store, a } = await linked();
    const good = remote.text(abs(PARAMS_FILE)) as string;
    // The app's store refuses files that don't make a project (as `writeProject` does).
    const write = store.writeFiles.bind(store);
    store.writeFiles = async (changes, expected) => {
      const next = new Map(store.files);
      for (const [p, b] of changes) if (b) next.set(p, b);
      const { fromFiles } = await import('@wren-cad/document');
      fromFiles(next);
      return write(changes, expected);
    };
    remote.put(abs(PARAMS_FILE), new TextEncoder().encode('{ "params": ['));
    const r = await a.engine.syncNow();
    expect(r).toMatchObject({ ok: false });
    expect(a.engine.status()).toMatchObject({
      state: 'error',
      error: { message: expect.stringContaining('params.json') },
    });
    expect(paramOf(a.doc(), 'width')).toBe('40 mm');

    remote.put(abs(PARAMS_FILE), new TextEncoder().encode(good.replace('40 mm', '44 mm')));
    expect((await a.engine.syncNow()).ok).toBe(true);
    expect(a.engine.status()).toMatchObject({ state: 'idle' });
    expect(paramOf(a.doc(), 'width')).toBe('44 mm');
  });
});

describe('resolve never reports a merge that did not happen (audit 5.3)', () => {
  async function conflicted() {
    const { remote, store, a } = await linked();
    const b = new Device(remote, new MemorySyncStore(), { merger: docMerger });
    devices.push(b);
    await b.sync();
    b.saveDoc(withParam(b.doc(), 'width', '45 mm'));
    await b.sync();
    a.saveDoc(withParam(a.doc(), 'width', '50 mm'));
    const out = await a.sync();
    const id = out.merge?.conflicts[0]?.id as string;
    expect(id).toBeTruthy();
    return { remote, store, a, b, id };
  }

  it('says the choices were not used when the project changed meanwhile', async () => {
    const { remote, store, a, id } = await conflicted();
    // Saved while the panel was open; the engine has not run since.
    for (const [p, b] of toFiles(withParam(a.doc(), 'height', '21 mm'))) store.files.set(p, b);
    const r = await a.engine.resolve([{ conflictId: id, take: 'theirs' }]);
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(a.engine.status()).toMatchObject({ state: 'conflicts' });
    expect(paramOf(a.doc(), 'width')).toBe('50 mm');
    // Reviewed again: now it counts.
    expect(await a.engine.resolve([{ conflictId: id, take: 'theirs' }])).toMatchObject({
      ok: true,
    });
    expect(paramOf(a.doc(), 'width')).toBe('45 mm');
    expect(paramOf(a.doc(), 'height')).toBe('21 mm');
    expect(remote.text(abs(PARAMS_FILE))).toContain('21 mm');
  });

  it('says so when there was nothing left to resolve', async () => {
    const { a, id } = await conflicted();
    expect((await a.engine.resolve([{ conflictId: id, take: 'theirs' }])).ok).toBe(true);
    expect(await a.engine.resolve([{ conflictId: id, take: 'ours' }])).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' },
    });
    expect(paramOf(a.doc(), 'width')).toBe('45 mm');
  });
});
