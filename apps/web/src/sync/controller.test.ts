/** The sync controller on a real workbench and library, against a fake folder (audit 1.1, 1.3, 1.6, 5.1–5.3). */
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection, GitHistory, ProjectFiles } from '@wren-cad/contracts';
import { projectCodec, ulid } from '@wren-cad/document';
import {
  createGitHistory,
  createSnapshotHistory,
  createSyncEngine,
  docMerger,
  FolderProvider,
  MemorySyncStore,
} from '@wren-cad/sync';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type Bench,
  edit,
  installBrowserGlobals,
  linkedProject,
  openTab,
  params,
  project,
  projectView,
  tree,
} from '../app/testing/bench';
import { SyncController } from './controller';
import { linkOf, saveConnection, setLink } from './store';

beforeAll(installBrowserGlobals);

const open: Bench[] = [];
const dirs: string[] = [];
const linked = async () => {
  const l = await linkedProject();
  open.push(l.wb);
  return l;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const wb of open.splice(0)) {
    clearTimeout(wb.retryTimer);
    clearTimeout(wb.adoptTimer);
    wb.autosaver.cancel();
    wb.syncCtl?.dispose();
    wb.dispose();
  }
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const cloud = async (dir: { text(p: string): Promise<string | undefined | null> }) =>
  (await dir.text('/proj/params.json')) as string;
const toast = (wb: Bench) => wb.ui.get().toast?.text ?? null;

describe('a deleted library entry never deletes the connected folder (audit 1.1)', () => {
  it('deleted by another tab, then the next poll', async () => {
    const { lib, id, dir, ctl } = await linked();
    const before = tree(dir);
    expect(before).toHaveLength(4);
    await lib.remove(id); // older versions leave the link in place
    expect(await ctl.syncNow()).toMatchObject({ ok: false });
    expect(tree(dir)).toEqual(before);
    expect(projectView(ctl).status).toMatchObject({
      state: 'error',
      error: { message: expect.stringContaining('no longer in the library') },
    });
  });

  it('deleted in this tab during a sync round', async () => {
    const { id, dir, ctl, wb } = await linked();
    const before = tree(dir);
    const proj = dir.children.get('proj') as unknown as { values(): AsyncIterable<unknown> };
    const values = proj.values.bind(proj);
    let listing!: () => void;
    const started = new Promise<void>((r) => {
      listing = r;
    });
    proj.values = async function* () {
      listing();
      await new Promise((r) => setTimeout(r, 200));
      yield* values();
    };
    const round = ctl.syncNow();
    await started;
    await wb.deleteFromLibrary(id);
    await round;
    await ctl.idle();
    expect(tree(dir)).toEqual(before);
    expect(linkOf(id)).toBeNull();
  });
});

describe('an edit typed while a remote change is written (audit 1.3)', () => {
  it('keeps both, on screen, in the library and in the cloud', async () => {
    const { id, dir, ctl, wb } = await linked();
    const lib = await wb.library();
    if (!lib) throw new Error('no library');
    await dir.put('/proj/params.json', (await cloud(dir)).replace('20 mm', '99 mm'));
    const save = lib.save;
    let typed = false;
    lib.save = async (...a) => {
      if (!typed) {
        typed = true;
        edit(wb, 'width', '55 mm');
      }
      return save(...a);
    };
    await ctl.syncNow();
    expect(typed).toBe(true);
    expect(params(wb.doc).width).toBe('55 mm'); // never taken off the screen
    await wb.flushSave();
    const both = { width: '55 mm', height: '99 mm' };
    expect(params((await lib.open(id)).doc)).toEqual(both);
    expect(params(wb.doc)).toEqual(both);
    await ctl.syncNow();
    expect(await cloud(dir)).toContain('55 mm');
    expect(await cloud(dir)).toContain('99 mm');
  });
});

describe('a malformed remote file (audit 5.1)', () => {
  it('shows an error naming the file instead of syncing for ever', async () => {
    const { dir, ctl, wb } = await linked();
    await dir.put('/proj/params.json', '{ "params": [');
    expect(await ctl.syncNow()).toMatchObject({ ok: false });
    expect(projectView(ctl).status).toMatchObject({
      state: 'error',
      error: { message: expect.stringContaining('params.json') },
    });
    expect(params(wb.doc)).toEqual({ width: '40 mm', height: '20 mm' });
  });
});

describe('sync conflicts whose choices are out of date (audit 5.3)', () => {
  it('does not say "Merged"; shows the current conflicts, and then merges', async () => {
    const { dir, ctl, wb, id } = await linked();
    const base = await cloud(dir);
    edit(wb, 'width', '50 mm');
    await wb.flushSave();
    await dir.put('/proj/params.json', base.replace('40 mm', '45 mm'));
    await ctl.syncNow();
    ctl.openSyncConflicts();
    const conflictId = () => {
      const m = ctl.view.get().mode;
      return m?.kind === 'merge' ? (m.result.conflicts[0]?.id as string) : '';
    };
    // Saved while the panel is open; the engine has not looked again yet.
    edit(wb, 'height', '21 mm');
    await wb.flushSave();
    ctl.setResolution({ conflictId: conflictId(), take: 'theirs' });
    await ctl.finishMerge();
    expect(toast(wb) ?? '').not.toContain('Merged');
    expect(ctl.view.get().mode).toMatchObject({
      kind: 'merge',
      finishing: false,
      error: expect.stringContaining('nothing was merged yet'),
    });
    expect(params(wb.doc)).toEqual({ width: '50 mm', height: '21 mm' });

    ctl.setResolution({ conflictId: conflictId(), take: 'theirs' });
    await ctl.finishMerge();
    expect(ctl.view.get().mode).toBeNull();
    expect(toast(wb)).toContain('Merged');
    expect(params(projectCodec.fromFiles(model(await ctl.readProject(id))))).toEqual({
      width: '45 mm',
      height: '21 mm',
    });
  });
});

const model = (f: ProjectFiles | null): ProjectFiles =>
  new Map([...(f ?? [])].filter(([p]) => !p.startsWith('.wren-history/')));

describe('"Merge" for diverged versions (audit 5.2)', () => {
  /** Two devices saved a version each from one base, then synced through the folder. */
  async function diverged(theirWidth?: string) {
    const l = await linked();
    const { dir, wb, ctl, id } = l;
    await ctl.saveVersion('base');
    await ctl.syncNow();
    const store = new MemorySyncStore();
    const engine = createSyncEngine({
      provider: new FolderProvider(dir),
      link: { connectionId: 'B', path: '/proj' },
      store,
      merger: docMerger,
      environment: null,
      syncOnStart: false,
    });
    await engine.syncNow();
    const historyB = createSnapshotHistory({
      files: {
        read: async (p) => store.files.get(p) ?? null,
        write: async (p, b) => void store.files.set(p, b),
        list: async (x) => [...store.files.keys()].filter((k) => k.startsWith(x)),
        remove: async (p) => void store.files.delete(p),
      },
    });
    const doc = projectCodec.fromFiles(model(store.files));
    const theirs = {
      ...doc,
      meta: { ...doc.meta, modified: new Date().toISOString() },
      params: doc.params.map((p) => (p.name === 'height' ? { ...p, expr: '30 mm' } : p)),
    };
    for (const [k, v] of projectCodec.toFiles(theirs)) store.files.set(k, v);
    await historyB.saveVersion(new Map(store.files), 'B: height 30', { author: { name: 'B' } });
    edit(wb, 'width', '50 mm');
    await wb.flushSave();
    const history = (ctl as unknown as { history: GitHistory }).history;
    await history.saveVersion((await ctl.readProject(id)) as ProjectFiles, 'A: width 50', {
      author: { name: 'A' },
    });
    await wb.saveToLibrary(wb.doc);
    await engine.syncNow();
    await ctl.syncNow();
    await ctl.idle();
    engine.dispose();
    if (theirWidth) edit(wb, 'width', theirWidth);
    await wb.flushSave();
    await ctl.refreshHistory();
    const h = projectView(ctl).history;
    expect(h?.diverged).not.toBeNull();
    return { ...l, theirs: h?.diverged?.theirs as string };
  }

  it('merges although the project matches no version exactly (the usual case after sync)', async () => {
    const { ctl, wb, theirs } = await diverged();
    expect(projectView(ctl).history?.currentId).toBeUndefined();
    await ctl.mergeDiverged(theirs);
    const h = projectView(ctl).history;
    expect(h?.diverged).toBeNull();
    expect(h?.branches).toHaveLength(1);
    expect(h?.versions[0]).toMatchObject({ message: 'Merge diverged versions' });
    expect(h?.versions[0]?.parents).toHaveLength(2);
    expect(params(wb.doc)).toEqual({ width: '50 mm', height: '30 mm' });
    expect(toast(wb)).toContain('Merged');
  });

  it('keeps edits made since the last version', async () => {
    const { ctl, wb, theirs } = await diverged('70 mm');
    await ctl.mergeDiverged(theirs);
    expect(projectView(ctl).history?.diverged).toBeNull();
    expect(params(wb.doc)).toEqual({ width: '70 mm', height: '30 mm' });
  });

  it('says why when the other version can’t be read, and merges nothing', async () => {
    const { ctl, wb } = await diverged();
    await ctl.mergeDiverged('01NOTAVERSION');
    expect(projectView(ctl).notice).toContain('Nothing was merged.');
    expect(toast(wb) ?? '').not.toContain('Merged');
    expect(projectView(ctl).history?.diverged).not.toBeNull();
  });
});

describe('hosted git never discards edits no version holds (audit 1.6)', () => {
  async function hosted() {
    const { id, lib } = await project();
    const c = { id: ulid(), kind: 'github', label: 'r', host: 'github.com' } as Connection;
    saveConnection(c);
    setLink(id, { connectionId: c.id, path: 'https://github.com/a/b.git' });
    const dir = fs.mkdtempSync(join(tmpdir(), 'wren-git-'));
    dirs.push(dir);
    const history = createGitHistory({
      fs: { promises: fs.promises },
      dir,
      url: null,
      http: {},
      author: { name: 'W' },
    } as unknown as Parameters<typeof createGitHistory>[0]);
    // No network: fetch says so, as when offline.
    vi.spyOn(
      SyncController.prototype as unknown as { gitHostHistory(): GitHistory },
      'gitHostHistory',
    ).mockReturnValue(history);
    const wb = await openTab(id);
    open.push(wb);
    const ctl = await wb.syncController();
    await ctl.saveVersion('v1');
    return { id, lib, wb, ctl, history };
  }

  it('switching branch is refused with a notice, and works once saved', async () => {
    const { wb, ctl } = await hosted();
    const main = projectView(ctl).history?.branches.find((b) => b.current)?.name as string;
    await ctl.createBranch('idea');
    expect(projectView(ctl).notice).toBeNull();
    edit(wb, 'width', '66 mm');
    await ctl.switchBranch(main);
    expect(projectView(ctl).notice).toMatch(/uncommitted changes.*Nothing was changed/);
    expect(params(wb.doc).width).toBe('66 mm');
    await ctl.saveVersion('wider');
    await ctl.switchBranch(main);
    expect(projectView(ctl).notice).toBeNull();
    expect(params(wb.doc).width).toBe('40 mm');
    await ctl.switchBranch('idea'); // straight back: nothing was edited in between
    expect(projectView(ctl).notice).toBeNull();
    expect(params(wb.doc).width).toBe('66 mm');
  });

  it('a new branch over unsaved edits is refused before it is made', async () => {
    const { wb, ctl, history } = await hosted();
    edit(wb, 'width', '66 mm');
    await ctl.createBranch('idea');
    expect(projectView(ctl).notice).toContain('uncommitted changes');
    expect((await history.branches()).map((b) => b.name)).not.toContain('idea');
    expect(params(wb.doc).width).toBe('66 mm');
  });

  it('pull is refused with a notice and never reaches the repository', async () => {
    const { wb, ctl, history } = await hosted();
    const pull = vi.spyOn(history, 'pull');
    edit(wb, 'width', '66 mm');
    await ctl.pull();
    expect(pull).not.toHaveBeenCalled();
    expect(projectView(ctl).notice).toMatch(/uncommitted changes.*then pull/);
    expect(params(wb.doc).width).toBe('66 mm');
    await ctl.saveVersion('wider');
    await ctl.pull();
    expect(pull).toHaveBeenCalledOnce();
  });

  const bytes = (t: string) => new TextEncoder().encode(t);
  const headFiles = async (history: GitHistory) => {
    const head = (await history.branches()).find((b) => b.current)?.head as string;
    const r = await history.read(head);
    return r.ok ? r.value : new Map<string, Uint8Array>();
  };
  const addFile = async (wb: Awaited<ReturnType<typeof openTab>>, path: string, text: string) => {
    wb.extra.set(path, bytes(text));
    wb.extraDirty = true;
    await wb.saveToLibrary(wb.doc);
  };

  it('a release is not an edit, and later versions keep its files', async () => {
    const { wb, ctl, history } = await hosted();
    const host = (ctl as unknown as { host: { modeling: unknown } }).host;
    host.modeling = async () => ({ exportPart: async () => ({ ok: true, bytes: bytes('STEP') }) });
    await ctl.release(projectView(ctl).history?.versions[0]?.id as string, 'R1');
    const frozen = [...(await headFiles(history)).keys()].filter((p) => p.startsWith('releases/'));
    expect(frozen).toHaveLength(1);
    expect(wb.extra.has(frozen[0] as string)).toBe(true);
    await ctl.createBranch('idea');
    expect(projectView(ctl).notice).toBeNull();
    edit(wb, 'width', '66 mm');
    await ctl.saveVersion('wider');
    expect([...(await headFiles(history)).keys()]).toContain(frozen[0]);
    // A copy from before this fix, without the files: still no edit, and they stay in the repository.
    wb.extra.delete(frozen[0] as string);
    wb.extraDirty = true;
    edit(wb, 'width', '67 mm');
    await ctl.saveVersion('wider still');
    expect([...(await headFiles(history)).keys()]).toContain(frozen[0]);
    await ctl.createBranch('idea2');
    expect(projectView(ctl).notice).toBeNull();
  });

  it('a file the repository ignores: said on saving, no obstacle, and kept through a switch', async () => {
    const { wb, ctl, history } = await hosted();
    const main = projectView(ctl).history?.branches.find((b) => b.current)?.name as string;
    // The ignore rule is in the repository, as a git tool would have committed it.
    await addFile(wb, '.gitignore', '*.step\n');
    await ctl.saveVersion('ignore exports');
    expect(projectView(ctl).notice).toBeNull();
    await addFile(wb, 'previews/x.step', 'ISO-10303-21');
    edit(wb, 'width', '66 mm');
    await ctl.saveVersion('with an export');
    expect(projectView(ctl).notice).toMatch(/\.gitignore.*previews\/x\.step/);
    expect([...(await headFiles(history)).keys()]).not.toContain('previews/x.step');
    await ctl.createBranch('idea');
    expect(projectView(ctl).notice).toBeNull();
    edit(wb, 'width', '70 mm');
    await ctl.saveVersion('idea');
    await ctl.switchBranch(main);
    expect(projectView(ctl).notice).toBeNull();
    expect(params(wb.doc).width).toBe('66 mm');
    expect(wb.extra.get('previews/x.step')).toEqual(bytes('ISO-10303-21'));
    // Edits are still edits.
    edit(wb, 'width', '71 mm');
    await ctl.switchBranch('idea');
    expect(projectView(ctl).notice).toMatch(/uncommitted changes/);
  });
});
