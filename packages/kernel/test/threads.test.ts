/**
 * `startThreads` on scripted workers: a thread worker the browser refuses is heard at once, its
 * siblings are stopped and the caller learns which failure it was.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startThreads, ThreadsRefusedError } from '../src/threads';

class FakeWorker extends EventTarget {
  static made: FakeWorker[] = [];
  stopped = false;
  constructor(readonly url: string) {
    super();
    FakeWorker.made.push(this);
  }
  terminate() {
    this.stopped = true;
  }
}

beforeEach(() => {
  FakeWorker.made = [];
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

const never = new Promise<never>(() => {});
const refusal = () => new Event('error', { cancelable: true });

describe('startThreads', () => {
  it('hands over the threads of a build that starts, and leaves their later errors alone', async () => {
    const pool: Worker[] = [];
    const value = await startThreads(pool, async () => {
      new Worker('a.js');
      new Worker('b.js');
      return 'kernel';
    });
    expect(value).toBe('kernel');
    expect(pool).toEqual(FakeWorker.made);
    expect(globalThis.Worker).toBe(FakeWorker);
    const own = vi.fn();
    pool[0]?.addEventListener('error', own);
    const late = refusal();
    pool[0]?.dispatchEvent(late);
    expect(own).toHaveBeenCalledOnce();
    expect(late.defaultPrevented).toBe(false);
  });

  it('a refused thread ends a start that would never settle, and stops the others', async () => {
    const pool: Worker[] = [];
    const glue = vi.fn();
    const starting = startThreads(pool, () => {
      new Worker('a.js');
      new Worker('b.js').addEventListener('error', glue);
      return never;
    });
    const event = refusal();
    FakeWorker.made[1]?.dispatchEvent(event);
    await expect(starting).rejects.toBeInstanceOf(ThreadsRefusedError);
    // The glue's handler rethrows, which would take the whole kernel worker down.
    expect(glue).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    expect(FakeWorker.made.map((w) => w.stopped)).toEqual([true, true]);
    expect(pool).toEqual([]);
    expect(globalThis.Worker).toBe(FakeWorker);
  });

  it('any other failure passes through, with the threads stopped', async () => {
    const pool: Worker[] = [];
    const starting = startThreads(pool, async () => {
      new Worker('a.js');
      throw new TypeError('Failed to fetch');
    });
    await expect(starting).rejects.toBeInstanceOf(TypeError);
    expect(FakeWorker.made[0]?.stopped).toBe(true);
  });

  it('just loads where there are no workers (Node)', async () => {
    vi.stubGlobal('Worker', undefined);
    expect(await startThreads([], async () => 1)).toBe(1);
  });
});
