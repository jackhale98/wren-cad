/** Saving: two tabs on one project, storage that won't open, hidden pages (audit 1.2, 1.5, 1.7). */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadLinks, setLink } from '../sync/store';
import { type Bench, edit, installBrowserGlobals, openTab, params, project } from './testing/bench';

beforeAll(installBrowserGlobals);

const tabs: Bench[] = [];
const tab = async (id?: string) => {
  const wb = await openTab(id);
  tabs.push(wb);
  return wb;
};
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const t of tabs.splice(0)) {
    clearTimeout(t.retryTimer);
    clearTimeout(t.adoptTimer);
    clearTimeout(t.cacheTimer);
    t.autosaver.cancel();
    t.dispose();
  }
});
const toast = (wb: Bench) => wb.ui.get().toast?.text ?? null;

/** Web Locks as the browser has them: one holder per name, across tabs. */
function fakeLocks() {
  const chains = new Map<string, Promise<unknown>>();
  let taken = 0;
  return {
    count: () => taken,
    locks: {
      request<T>(name: string, _o: unknown, fn: () => Promise<T>): Promise<T> {
        const run = (chains.get(name) ?? Promise.resolve()).then(() => {
          taken++;
          return fn();
        });
        chains.set(
          name,
          run.catch(() => undefined),
        );
        return run;
      },
    },
  };
}

// Loaded on the first clash between tabs; not part of what any one test times.
beforeAll(async () => {
  await import('../sync/tab-merge');
}, 30_000);

describe.each(['Web Locks', 'no Web Locks'])('two tabs on one project (%s)', (mode) => {
  const setup = async () => {
    const l = fakeLocks();
    vi.stubGlobal('navigator', mode === 'Web Locks' ? { locks: l.locks } : {});
    const { lib, id } = await project();
    return { lib, id, a: await tab(id), b: await tab(id), taken: l.count };
  };

  it('edits of different parameters both survive, and the tab says so', async () => {
    const { lib, id, a, b, taken } = await setup();
    edit(a, 'width', '45 mm');
    await a.flushSave();
    edit(b, 'height', '25 mm');
    await b.flushSave();
    expect(params((await lib.open(id)).doc)).toEqual({ width: '45 mm', height: '25 mm' });
    expect(params(b.doc)).toEqual({ width: '45 mm', height: '25 mm' });
    expect(toast(b)).toMatch(/also edited in another tab.*Both tabs’ changes are kept/);
    expect(b.saveProblem.get()).toBeNull();
    // And back: the first tab's next edit keeps the second tab's.
    edit(a, 'width', '46 mm');
    await a.flushSave();
    expect(params((await lib.open(id)).doc)).toEqual({ width: '46 mm', height: '25 mm' });
    if (mode === 'Web Locks') expect(taken()).toBeGreaterThan(0);
  });

  it('saves racing at the same moment both survive', async () => {
    const { lib, id, a, b } = await setup();
    for (let i = 0; i < 5; i++) {
      edit(a, 'width', `${50 + i} mm`);
      edit(b, 'height', `${30 + i} mm`);
      await Promise.all([a.flushSave(), b.flushSave()]);
    }
    expect(params((await lib.open(id)).doc)).toEqual({ width: '54 mm', height: '34 mm' });
  });

  it('clashing edits: nothing is overwritten, this tab goes on in a named copy', async () => {
    const { lib, id, a, b } = await setup();
    edit(a, 'width', '45 mm');
    await a.flushSave();
    edit(b, 'width', '60 mm');
    await b.flushSave();
    expect(params((await lib.open(id)).doc).width).toBe('45 mm');
    expect(b.doc.meta.name).toBe('Bracket (conflicting edits)');
    expect(b.doc.meta.id).not.toBe(id);
    expect(params(b.doc).width).toBe('60 mm');
    const copy = await lib.open(b.doc.meta.id as string);
    expect(params(copy.doc).width).toBe('60 mm');
    expect(toast(b)).toContain('“Bracket (conflicting edits)”');
    // Later edits in this tab go to the copy only.
    edit(b, 'height', '99 mm');
    await b.flushSave();
    expect(params((await lib.open(id)).doc)).toEqual({ width: '45 mm', height: '20 mm' });
    expect(params((await lib.open(b.doc.meta.id as string)).doc).height).toBe('99 mm');
    await lib.remove(b.doc.meta.id as string);
  });
});

describe('two tabs: special cases', () => {
  it('a clash while sketching keeps one copy up to date and switches to it afterwards', async () => {
    const { lib, id } = await project('Sketchy');
    const a = await tab(id);
    const b = await tab(id);
    edit(a, 'width', '45 mm');
    await a.flushSave();
    let busy = true;
    b.midEdit = () => busy;
    edit(b, 'width', '60 mm');
    await b.flushSave();
    edit(b, 'width', '61 mm');
    await b.flushSave();
    expect(b.doc.meta.id).toBe(id); // the sketch is not interrupted
    const copies = (await lib.list()).filter((e) => e.name.startsWith('Sketchy ('));
    expect(copies).toHaveLength(1);
    expect(params((await lib.open(copies[0]?.id as string)).doc).width).toBe('61 mm');
    busy = false;
    await expect.poll(() => b.doc.meta.id, { timeout: 3000 }).toBe(copies[0]?.id);
    expect(params(b.doc).width).toBe('61 mm');
    expect(params((await lib.open(id)).doc).width).toBe('45 mm');
  });

  it('a merge made while sketching reaches the screen afterwards; the library is right at once', async () => {
    const { lib, id } = await project();
    const a = await tab(id);
    const b = await tab(id);
    edit(a, 'width', '45 mm');
    await a.flushSave();
    let busy = true;
    b.midEdit = () => busy;
    edit(b, 'height', '25 mm');
    await b.flushSave();
    expect(params((await lib.open(id)).doc)).toEqual({ width: '45 mm', height: '25 mm' });
    expect(params(b.doc)).toEqual({ width: '40 mm', height: '25 mm' });
    edit(b, 'height', '26 mm'); // goes on editing the same value: not a clash with itself
    await b.flushSave();
    expect(params((await lib.open(id)).doc)).toEqual({ width: '45 mm', height: '26 mm' });
    busy = false;
    await expect
      .poll(() => params(b.doc), { timeout: 3000 })
      .toEqual({ width: '45 mm', height: '26 mm' });
  });

  it('coming back to a tab with nothing unsaved shows what the other tab saved', async () => {
    const { id } = await project();
    const a = await tab(id);
    const b = await tab(id);
    edit(a, 'width', '45 mm');
    await a.flushSave();
    const { refreshFromLibrary } = await import('./library-save');
    await refreshFromLibrary(b);
    expect(params(b.doc).width).toBe('45 mm');
    expect(b.autosaver.pending).toBe(false);
  });

  it('deleted in another tab: unsaved edits bring it back; without any, it stays deleted', async () => {
    const { lib, id } = await project();
    const a = await tab(id);
    const b = await tab(id);
    await a.deleteFromLibrary(id);
    await b.saveToLibrary(b.doc); // a mesh-cache save, no edits
    expect(await lib.find(id)).toBeNull();
    edit(b, 'width', '45 mm');
    await b.flushSave();
    expect(params((await lib.find(id))?.doc as never).width).toBe('45 mm');
    expect(toast(b)).toContain('deleted in another tab');
  });

  it('deleting a project also drops its link', async () => {
    const { id } = await project();
    setLink(id, { connectionId: 'c', path: '/p' });
    const a = await tab(id);
    await a.deleteFromLibrary(id);
    expect(loadLinks()[id]).toBeUndefined();
  });

  it('an edit made right before a switch still merges with the other tab', async () => {
    const { lib, id } = await project();
    const other = await project('Other');
    const a = await tab(id);
    const b = await tab(id);
    edit(a, 'width', '45 mm');
    await a.flushSave();
    edit(b, 'height', '25 mm');
    b.loadDocument(await other.lib.open(other.id), true); // no flush first
    await b.autosaver.flush();
    expect(params((await lib.open(id)).doc)).toEqual({ width: '45 mm', height: '25 mm' });
    expect(b.doc.meta.id).toBe(other.id);
  });
});

describe('storage that can’t be opened (audit 1.5)', () => {
  it('says "not being saved" until a retry gets everything in', async () => {
    const { lib } = await project();
    const wb = await tab();
    const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    wb.renameDocument('Work');
    wb.commit();
    await wb.flushSave();
    expect(wb.saveProblem.get()).toMatch(/can’t open this browser’s storage/);
    expect(wb.autosaver.pending).toBe(true);
    expect(wb.autosaver.lastSaved).toBeNull();
    // An edit in a document that is then replaced is not forgotten either.
    const id = wb.doc.meta.id as string;
    await wb.newDocument();
    await wb.autosaver.flush();
    wb.renameDocument('Second');
    wb.commit();
    await wb.retrySave();
    expect(wb.saveProblem.get()).not.toBeNull();

    open.mockRestore();
    await wb.retrySave();
    expect(wb.saveProblem.get()).toBeNull();
    expect((await lib.find(id))?.doc.meta.name).toBe('Work');
    expect((await lib.find(wb.doc.meta.id as string))?.doc.meta.name).toBe('Second');
  });

  it('a failed save (storage full) shows too, and the next good save clears it', async () => {
    const { id } = await project();
    const wb = await tab(id);
    const lib = await wb.library();
    if (!lib) throw new Error('no library');
    const save = lib.save;
    lib.save = async () => {
      throw new Error('Not enough browser storage to save the document.');
    };
    edit(wb, 'width', '45 mm');
    await wb.flushSave();
    expect(wb.saveProblem.get()).toMatch(/Not enough browser storage/);
    lib.save = save;
    edit(wb, 'width', '46 mm');
    await wb.flushSave();
    expect(wb.saveProblem.get()).toBeNull();
    expect(params((await lib.open(id)).doc).width).toBe('46 mm');
  });
});

describe('leaving the page right after an edit (audit 1.7)', () => {
  const withView = (wb: Bench, nextFrame: () => Promise<void>) => {
    wb.canvas = {} as HTMLCanvasElement;
    wb.shownBodies = new Set(['b']);
    wb.viewport = { nextFrame } as unknown as Bench['viewport'];
  };

  it('the edit is saved although no frame is ever drawn', async () => {
    const { lib, id } = await project();
    const wb = await tab(id);
    withView(wb, () => new Promise(() => undefined));
    edit(wb, 'width', '77 mm');
    void wb.flushSave();
    await expect
      .poll(async () => params((await lib.open(id)).doc).width, { timeout: 1500 })
      .toBe('77 mm');
    // A second edit is not held up by the first one's thumbnail either.
    edit(wb, 'width', '78 mm');
    void wb.flushSave();
    await expect
      .poll(async () => params((await lib.open(id)).doc).width, { timeout: 1500 })
      .toBe('78 mm');
    wb.viewport = null;
  });

  it('a hidden page takes no thumbnail', async () => {
    const { id } = await project();
    const wb = await tab(id);
    const nextFrame = vi.fn(async () => undefined);
    withView(wb, nextFrame);
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    edit(wb, 'width', '77 mm');
    await wb.flushSave();
    expect(nextFrame).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    wb.viewport = null;
  });
});
