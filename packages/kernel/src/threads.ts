/**
 * Starting a threaded build (ADR-116). Emscripten starts its thread workers first and listens to
 * them only once the Wasm has compiled, so a browser that refuses one (WebKit, when the worker's
 * script arrives without `Cross-Origin-Embedder-Policy`) goes unheard and the factory never
 * settles. Here every thread worker is listened to from the moment it is made.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** The browser would not start a thread of the threaded build; the single-threaded one still works. */
export class ThreadsRefusedError extends Error {
  override readonly name = 'ThreadsRefusedError';
}

/**
 * Runs `load`, collecting in `pool` the `Worker`s it starts (the glue does not expose them), so the
 * caller can stop them with the instance they belong to. If one of them fails before `load` has
 * settled, they are all stopped and this rejects with `ThreadsRefusedError`.
 */
export async function startThreads<T>(pool: Worker[], load: () => Promise<T>): Promise<T> {
  const scope = globalThis as { Worker?: typeof Worker };
  const Original = scope.Worker;
  if (typeof Original !== 'function') return load();
  let starting = true;
  let refuse: (e: ThreadsRefusedError) => void = () => {};
  const refused = new Promise<never>((_, reject) => {
    refuse = reject;
  });
  const Listening = new Proxy(Original, {
    construct(target, args, newTarget) {
      const w = Reflect.construct(target, args, newTarget) as Worker;
      pool.push(w);
      w.addEventListener('error', (e) => {
        if (!starting) return; // running: the glue's own handler reports it
        // The glue's handler rethrows, which would end the whole kernel worker.
        e.stopImmediatePropagation();
        e.preventDefault();
        refuse(new ThreadsRefusedError(e.message || 'The browser refused a kernel thread'));
      });
      return w;
    },
  });
  scope.Worker = Listening;
  try {
    return await Promise.race([load(), refused]);
  } catch (e) {
    for (const w of pool) w.terminate();
    pool.length = 0;
    throw e;
  } finally {
    starting = false;
    if (scope.Worker === Listening) scope.Worker = Original;
  }
}
