/**
 * Inputs that crash the kernel. A Wasm trap (a damaged STEP file, a degenerate blend) takes the
 * whole instance down with every shape in it; the engine restarts it and computes the model again
 * (engine.ts `recover`). Doing the same thing again would crash it again, for ever, so what was
 * running is written down here and refused once it is known to be the cause:
 *
 * - The first crash of an input may be the late effect of something else (a corrupted heap), so it
 *   gets one more try on the fresh instance. The second time it is refused.
 * - A second crash within one regeneration, and any crash of a feature already refused once, is
 *   refused straight away: a drag through values that all crash costs one restart per value.
 *
 * Inputs are identified by content (a feature's cache key, a file's checksum), so changing the
 * feature, or anything it depends on, makes it a new input that is tried again.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Id, KernelError } from '@wren-cad/contracts';

export class CrashBook {
  private readonly seen = new Map<string, { refused: boolean; error: KernelError }>();
  /** Features that were refused at least once. */
  private readonly features = new Set<Id>();

  /** Remembers that `key` was running when the kernel crashed with `error`. */
  note(key: string, error: KernelError, how: { featureId?: Id; final?: boolean } = {}): void {
    const { featureId } = how;
    const refused =
      how.final === true ||
      this.seen.has(key) ||
      (featureId !== undefined && this.features.has(featureId));
    this.seen.delete(key);
    this.seen.set(key, { refused, error });
    if (refused && featureId !== undefined) this.features.add(featureId);
    if (this.seen.size > MAX_KEYS) this.seen.delete(this.seen.keys().next().value as string);
  }

  /** The crash `key` is refused for, or undefined: it may run. */
  refused(key: string): KernelError | undefined {
    const c = this.seen.get(key);
    return c?.refused ? c.error : undefined;
  }

  get empty(): boolean {
    return this.seen.size === 0;
  }
}

/** Far more than a session meets; the oldest goes first. */
const MAX_KEYS = 256;
