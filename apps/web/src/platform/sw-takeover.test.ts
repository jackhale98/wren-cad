/** "Update available · Reload" in a tab whose update another tab already applied (audit 5.4). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const wb = vi.hoisted(() => ({ skip: vi.fn(), listeners: new Map<string, () => void>() }));
vi.mock('workbox-window', () => ({
  Workbox: class {
    addEventListener(type: string, fn: () => void) {
      wb.listeners.set(type, fn);
    }
    register = async () => undefined;
    update = async () => undefined;
    messageSkipWaiting = wb.skip;
  },
}));

let sw: EventTarget & { controller: object | null; waiting: object | null };
let reload: ReturnType<typeof vi.fn>;

/** A page the current worker controls, with the app's registration done. */
async function page(controller: object | null = {}) {
  vi.resetModules();
  wb.skip.mockReset();
  reload = vi.fn();
  sw = Object.assign(new EventTarget(), { controller, waiting: null }) as typeof sw;
  Object.assign(sw, {
    ready: Promise.resolve({}),
    getRegistration: async () => ({ waiting: sw.waiting }),
  });
  vi.stubGlobal('navigator', { serviceWorker: sw });
  const win = Object.assign(new EventTarget(), { crossOriginIsolated: true, location: { reload } });
  vi.stubGlobal('window', win);
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubEnv('DEV', false);
  const m = await import('./sw-register');
  await m.initServiceWorker();
  const seen = vi.fn();
  m.onSwUpdateAvailable(seen);
  return { m, seen };
}
const takeOver = () => {
  sw.controller = {};
  sw.waiting = null;
  sw.dispatchEvent(new Event('controllerchange'));
};

describe('applying an update', () => {
  beforeEach(() => vi.unstubAllGlobals());

  it('this tab applies it: activates the waiting worker, reloads once it is in charge', async () => {
    const { m, seen } = await page();
    sw.waiting = {};
    wb.listeners.get('waiting')?.();
    expect(seen).toHaveBeenCalled();
    await m.applySwUpdate();
    expect(wb.skip).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    takeOver();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('another tab applied it: this tab still offers the reload, and the button works', async () => {
    const { m, seen } = await page();
    sw.waiting = {};
    wb.listeners.get('waiting')?.();
    takeOver();
    expect(reload).not.toHaveBeenCalled(); // never under the user's hands
    expect(seen).toHaveBeenCalled();
    await m.applySwUpdate();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('a tab that never heard of the update is told when the new version takes over', async () => {
    const { seen } = await page();
    expect(seen).not.toHaveBeenCalled();
    takeOver();
    expect(seen).toHaveBeenCalledOnce();
  });

  it('the first install claiming the page is not an update', async () => {
    const { seen } = await page(null);
    takeOver();
    expect(seen).not.toHaveBeenCalled();
  });
});
