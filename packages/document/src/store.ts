// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Document store (implements `DocumentStore`).
 *
 * - The document is immutable; `getDoc()` returns a stable reference until the next change.
 * - `apply` compiles a `Command` to patches (`commands.ts`), applies them with structural sharing
 *   and records the inverse for undo/redo.
 * - Edits sharing a `coalesceKey` merge into one history entry while the group is open: it stays
 *   open until `commit()`, any other apply/undo/redo/load, or `coalesceWindowMs` of inactivity.
 */

import type {
  ApplyOptions,
  ApplyResult,
  Command,
  DocumentStore,
  HistoryEntry,
  JsonPatchOp,
  WrenDoc,
} from '@wren-cad/contracts';
import { compileCommand } from './commands';
import { newDoc } from './factory';
import { type Migration, migrateDoc } from './migrations';
import { applyPatch, PatchError } from './patch';

export interface StoreOptions {
  /** Milliseconds clock (injectable for tests). */
  clock?: () => number;
  /** Idle time after which a coalescing group closes by itself. Default 1000 ms. */
  coalesceWindowMs?: number;
  /** Undo depth. Default 500. */
  maxHistory?: number;
  /** Keep `meta.modified` current on every change. Default true. */
  trackModified?: boolean;
  migrations?: readonly Migration[];
}

interface Entry {
  /** Counts up with every new step; a merged or redone step keeps its own. */
  id: number;
  label: string;
  at: string;
  patches: JsonPatchOp[];
  inverse: JsonPatchOp[];
  coalesceKey?: string;
  lastTime: number;
  open: boolean;
  /** The redo stack the entry's first apply cleared, for `cancelGroup`. */
  priorFuture?: Entry[];
}

type Listener = (doc: WrenDoc, change: { patches: JsonPatchOp[] }) => void;

/**
 * Is one of these paths inside another (`/a` and `/a/0/x`)? Then the order of the writes matters
 * and what the inner path means can change between them, so they must not be collapsed by path.
 */
function pathsOverlap(ops: readonly JsonPatchOp[]): boolean {
  const paths = new Set(ops.map((o) => o.path));
  for (const p of paths) {
    for (let at = p.lastIndexOf('/'); at >= 0; at = p.lastIndexOf('/', at - 1)) {
      if (paths.has(p.slice(0, at))) return true;
      if (at === 0) break;
    }
  }
  return false;
}

/**
 * Merges two consecutive entries' ops. Runs of `replace` on separate places collapse to one op per
 * path, so drags stay O(1); anything else is kept in order.
 */
function mergeOps(
  aP: JsonPatchOp[],
  bP: JsonPatchOp[],
  aI: JsonPatchOp[],
  bI: JsonPatchOp[],
): { patches: JsonPatchOp[]; inverse: JsonPatchOp[] } {
  const all = [...aP, ...bP, ...aI, ...bI];
  if (all.every((o) => o.op === 'replace') && !pathsOverlap(all)) {
    const fwd = new Map<string, JsonPatchOp>();
    for (const o of [...aP, ...bP]) if (o.op === 'replace') fwd.set(o.path, o);
    const back = new Map<string, JsonPatchOp>();
    // Inverse restores the state before `a`: earliest recorded old value wins.
    for (const o of [...bI, ...aI]) if (o.op === 'replace') back.set(o.path, o);
    return { patches: [...fwd.values()], inverse: [...back.values()] };
  }
  return { patches: [...aP, ...bP], inverse: [...bI, ...aI] };
}

export class DocumentStoreImpl implements DocumentStore {
  private doc: WrenDoc;
  private past: Entry[] = [];
  private future: Entry[] = [];
  private lastId = 0;
  private readonly listeners = new Set<Listener>();
  private readonly clock: () => number;
  private readonly coalesceMs: number;
  private readonly maxHistory: number;
  private readonly trackModified: boolean;
  private readonly migrations?: readonly Migration[];

  constructor(initial: WrenDoc = newDoc(), options: StoreOptions = {}) {
    this.doc = initial;
    this.clock = options.clock ?? Date.now;
    this.coalesceMs = options.coalesceWindowMs ?? 1000;
    this.maxHistory = options.maxHistory ?? 500;
    this.trackModified = options.trackModified ?? true;
    this.migrations = options.migrations;
  }

  getDoc(): WrenDoc {
    return this.doc;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(patches: JsonPatchOp[]): void {
    for (const l of [...this.listeners]) {
      try {
        l(this.doc, { patches });
      } catch (e) {
        // A faulty subscriber must not break the store; surface the error asynchronously.
        queueMicrotask(() => {
          throw e;
        });
      }
    }
  }

  private closeGroup(): void {
    const top = this.past[this.past.length - 1];
    if (top) top.open = false;
  }

  apply(command: Command, options: ApplyOptions = {}): ApplyResult {
    const compiled = compileCommand(this.doc, command);
    if (!compiled.ok) return { ok: false, error: compiled.error };
    if (compiled.ops.length === 0) return { ok: true, doc: this.doc };

    const now = this.clock();
    const ops = compiled.ops.slice();
    if (this.trackModified && !ops.some((o) => 'path' in o && o.path === '/meta/modified')) {
      ops.push({ op: 'replace', path: '/meta/modified', value: new Date(now).toISOString() });
    }
    let result: ReturnType<typeof applyPatch<WrenDoc>>;
    try {
      result = applyPatch(this.doc, ops);
    } catch (e) {
      if (e instanceof PatchError)
        return { ok: false, error: `That edit could not be applied: ${e.message}` };
      throw e;
    }

    const key = options.coalesceKey;
    const top = this.past[this.past.length - 1];
    const at = new Date(now).toISOString();
    if (
      key !== undefined &&
      top?.open &&
      top.coalesceKey === key &&
      now - top.lastTime <= this.coalesceMs
    ) {
      const merged = mergeOps(top.patches, ops, top.inverse, result.inverse);
      top.patches = merged.patches;
      top.inverse = merged.inverse;
      top.lastTime = now;
      top.at = at;
      if (options.label !== undefined) top.label = options.label;
    } else {
      this.closeGroup();
      const entry: Entry = {
        id: ++this.lastId,
        label: options.label ?? compiled.label,
        at,
        patches: ops,
        inverse: result.inverse,
        lastTime: now,
        open: key !== undefined,
      };
      if (key !== undefined) entry.coalesceKey = key;
      if (key !== undefined) entry.priorFuture = this.future;
      this.past.push(entry);
      if (this.past.length > this.maxHistory) this.past.shift();
    }
    this.future = [];
    this.doc = result.doc;
    this.notify(ops);
    return { ok: true, doc: this.doc };
  }

  /**
   * Adds to the last step something that follows from it, such as where the mates have put a
   * component since a part changed. Undo and redo take both together, and what can be redone
   * stays. False, with nothing changed, when there is no step or nothing to do.
   */
  amend(command: Command, label?: string): boolean {
    const top = this.past[this.past.length - 1];
    const compiled = compileCommand(this.doc, command);
    if (!top || !compiled.ok || compiled.ops.length === 0) return false;
    let result: ReturnType<typeof applyPatch<WrenDoc>>;
    try {
      result = applyPatch(this.doc, compiled.ops);
    } catch (e) {
      if (e instanceof PatchError) return false;
      throw e;
    }
    Object.assign(top, mergeOps(top.patches, compiled.ops, top.inverse, result.inverse));
    if (label !== undefined) top.label = label;
    this.doc = result.doc;
    this.notify(compiled.ops);
    return true;
  }

  commit(): void {
    this.closeGroup();
  }

  mark(): number {
    this.closeGroup();
    return this.lastId;
  }

  squash(mark: number, label?: string): boolean {
    this.closeGroup();
    let from = this.past.length;
    while (from > 0 && (this.past[from - 1] as Entry).id > mark) from--;
    const steps = this.past.slice(from);
    const [first, ...rest] = steps;
    if (!first) return false;
    const joined = rest.reduce((a, b) => {
      const ops = mergeOps(a.patches, b.patches, a.inverse, b.inverse);
      return { ...a, ...ops, at: b.at, lastTime: b.lastTime };
    }, first);
    delete joined.coalesceKey;
    delete joined.priorFuture;
    this.past.splice(from, steps.length, { ...joined, label: label ?? first.label });
    return true;
  }

  /**
   * Abandons the open coalescing group `key` (a drag that was cancelled): its edits are reverted
   * and the entry is dropped, so nothing stays on the undo stack or lands on the redo stack, and
   * the redo stack the group cleared comes back. Returns false when no such group is open.
   */
  cancelGroup(key: string): boolean {
    return this.past[this.past.length - 1]?.open === true && this.takeBack(key);
  }

  /** The last step was made with this key; nothing has been done or undone since. */
  isLast(key: string): boolean {
    return this.past[this.past.length - 1]?.coalesceKey === key;
  }

  /** Drops the last step as if it had never been made, when it was made with this key. */
  takeBack(key: string): boolean {
    const entry = this.past[this.past.length - 1];
    if (!entry || entry.coalesceKey !== key) return false;
    let next: WrenDoc;
    try {
      next = applyPatch(this.doc, entry.inverse).doc;
    } catch {
      return false;
    }
    this.past.pop();
    this.future = entry.priorFuture ?? [];
    this.doc = next;
    this.notify(entry.inverse);
    return true;
  }

  undo(): boolean {
    this.closeGroup();
    const entry = this.past[this.past.length - 1];
    if (!entry) return false;
    let next: WrenDoc;
    try {
      next = applyPatch(this.doc, entry.inverse).doc;
    } catch {
      return false;
    }
    this.past.pop();
    this.future.push(entry);
    this.doc = next;
    this.notify(entry.inverse);
    return true;
  }

  redo(): boolean {
    this.closeGroup();
    const entry = this.future[this.future.length - 1];
    if (!entry) return false;
    let next: WrenDoc;
    try {
      next = applyPatch(this.doc, entry.patches).doc;
    } catch {
      return false;
    }
    this.future.pop();
    entry.open = false;
    this.past.push(entry);
    this.doc = next;
    this.notify(entry.patches);
    return true;
  }

  canUndo(): boolean {
    return this.past.length > 0;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  /** `past`: oldest → newest. `future`: the next redo first. */
  history(): { past: HistoryEntry[]; future: HistoryEntry[] } {
    const pub = (e: Entry): HistoryEntry => ({ label: e.label, at: e.at });
    return { past: this.past.map(pub), future: this.future.slice().reverse().map(pub) };
  }

  /**
   * Which of `needles` appear anywhere in the undo/redo history (patch values and their inverses),
   * i.e. could come back into the document through undo or redo. Used to keep data a document
   * refers to by string (attachment paths) alive exactly as long as the history can restore it.
   */
  historyMentions(needles: readonly string[]): Set<string> {
    const found = new Set<string>();
    if (needles.length === 0) return found;
    for (const e of [...this.past, ...this.future]) {
      const text = JSON.stringify([e.patches, e.inverse]);
      for (const n of needles) if (!found.has(n) && text.includes(n)) found.add(n);
      if (found.size === needles.length) break;
    }
    return found;
  }

  /** `notes`: what loading repaired (dangling drawing references); show them once. */
  load(raw: unknown): ApplyResult & { notes?: string[] } {
    const r = migrateDoc(raw, this.migrations ? { migrations: this.migrations } : {});
    if (!r.ok) return { ok: false, error: r.error };
    this.doc = r.doc;
    this.past = [];
    this.future = [];
    this.notify([{ op: 'replace', path: '', value: r.doc }]);
    return r.notes ? { ok: true, doc: this.doc, notes: r.notes } : { ok: true, doc: this.doc };
  }
}

export function createDocumentStore(initial?: WrenDoc, options?: StoreOptions): DocumentStoreImpl {
  return new DocumentStoreImpl(initial, options);
}
