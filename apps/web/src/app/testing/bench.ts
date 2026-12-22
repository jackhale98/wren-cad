/**
 * A `Workbench` on real storage code in Node (fake IndexedDB, in-memory localStorage, no kernel,
 * no viewport) for the save and sync tests. Two benches on one project are two tabs: each opens
 * its own library connection.
 */
import 'fake-indexeddb/auto';
import type { Connection, WrenDoc } from '@wren-cad/contracts';
import { newDoc, newPart, ulid } from '@wren-cad/document';
import { FakeDir } from '../../../../../packages/sync/test/support/fake-dir';
import { createDocLibrary } from '../../doc/library';
import type { SyncController, SyncView } from '../../sync/controller';
import { saveConnection, setLink } from '../../sync/store';

const kv = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    length: 0,
  };
};

/** Browser globals the app reads; call before importing the workbench. */
export function installBrowserGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  const events = new EventTarget();
  g.window = g;
  g.addEventListener = events.addEventListener.bind(events);
  g.removeEventListener = events.removeEventListener.bind(events);
  g.dispatchEvent = events.dispatchEvent.bind(events);
  g.localStorage = kv();
  g.sessionStorage = kv();
  g.location = { search: '', origin: 'http://x', pathname: '/', href: 'http://x/' };
  g.requestAnimationFrame = () => 1;
  g.cancelAnimationFrame = () => undefined;
}

export type Bench = import('../workbench').Workbench;

export const params = (d: WrenDoc): Record<string, string> =>
  Object.fromEntries(d.params.map((p) => [p.name, p.expr]));

/** A stored project with parameters width = 40 mm and height = 20 mm. */
export async function project(name = 'Bracket') {
  const lib = await createDocLibrary();
  const id = ulid();
  const base = newDoc({ name });
  const doc: WrenDoc = {
    ...base,
    meta: { ...base.meta, id },
    parts: [newPart('A'), newPart('Lid')],
    params: [
      { id: ulid(), name: 'width', expr: '40 mm' },
      { id: ulid(), name: 'height', expr: '20 mm' },
    ],
  };
  await lib.save(doc, { extra: new Map() });
  return { lib, id };
}

/** A tab with that project open. */
export async function openTab(id?: string): Promise<Bench> {
  const { Workbench } = await import('../workbench');
  const wb = new Workbench();
  wb.ensureKernel = () => undefined; // no Wasm here
  wb.patchUi({ ready: true });
  const onDoc = (
    wb as unknown as { onDocChange(d: WrenDoc, loaded: boolean): void }
  ).onDocChange.bind(wb);
  wb.cleanup.push(wb.store.subscribe((d, c) => onDoc(d, c.patches[0]?.path === '')));
  if (id) await wb.openFromLibrary(id);
  return wb;
}

export function edit(wb: Bench, name: string, expr: string): void {
  const i = wb.doc.params.findIndex((p) => p.name === name);
  wb.apply(
    { kind: 'patch', ops: [{ op: 'replace', path: `/params/${i}/expr`, value: expr }] },
    'edit',
  );
  wb.commit();
}

/** The project linked to a folder "in the cloud", open in a tab, synced once. */
export async function linkedProject() {
  const p = await project();
  const dir = new FakeDir('cloud');
  const c: Connection = { id: ulid(), kind: 'folder', label: 'cloud', handleKey: ulid() };
  saveConnection(c);
  setLink(p.id, { connectionId: c.id, path: '/proj' });
  await dir.getDirectoryHandle('proj', { create: true });
  const wb = await openTab(p.id);
  const ctl = await wb.syncController();
  (ctl as unknown as { handles: Map<string, FakeDir> }).handles.set(c.handleKey, dir);
  await ctl.openProject(p.id);
  await ctl.idle();
  return { ...p, dir, wb, ctl, connection: c };
}

export const projectView = (ctl: SyncController): SyncView['project'] => ctl.view.get().project;

/** Every file path under a fake folder. */
export const tree = (d: FakeDir, pre = ''): string[] =>
  [...d.children].flatMap(([n, c]) =>
    c instanceof FakeDir ? tree(c, `${pre}${n}/`) : [`${pre}${n}`],
  );
