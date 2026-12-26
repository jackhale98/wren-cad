/**
 * The cached shapes of the project's parts (M6 6.1c, ADR-110). A part whose shape is known shows at
 * once, before or without the kernel, and gives an assembly its meshes, mass and mate geometry. The
 * shapes are kept beside the library, not in the project: a save of the project writes the document
 * only. A shape is used only while its key says it was made from what the part is now.
 */

import type { Id, ProjectFiles, WrenDoc } from '@wren-cad/contracts';
import { resolveConfiguration } from '@wren-cad/document';
import type { RecordCache, RecordId } from '@wren-cad/io/browser';
import {
  decodeRecord,
  encodeRecord,
  isRecord,
  type PartRecord,
  partKey,
  recordBytes,
  recordOf,
  recordPath,
} from '../doc/part-record';
import { SPARE_PARTS } from './open-part';
import type { RegenView } from './state';
import { massPending } from './tree-actions';
import type { Workbench } from './workbench';

/** Quiet time (ms) after a regen before its shape is stored. */
const STORE_AFTER_MS = 600;

/** Where the shape of a part belongs, and what it has to be made from. */
interface Address {
  /** `[project, part, configuration]`; '' = Default. */
  id: RecordId;
  key: string;
}

interface Waiting extends Address {
  record: PartRecord;
  /** The live result it was made from; absent for one from a file or built for an assembly. */
  from?: RegenView;
}

const nameOf = (id: RecordId): string => id.join('/');

export class PartRecords {
  /** The parts used last, by key: shown without reading storage. */
  private readonly recent = new Map<string, PartRecord>();
  /** Shapes that are not in storage yet, by name. */
  private readonly waiting = new Map<string, Waiting>();
  /** Key of the complete shape this tab stored last, by name: it is not stored twice. */
  private readonly stored = new Map<string, string>();
  private store: Promise<RecordCache | null> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private writing: Promise<void> = Promise.resolve();
  private swept = false;
  /** The device is out of space: projects come first, nothing more is stored in this session. */
  private full = false;

  constructor(private readonly wb: Workbench) {}

  /** Opens the storage; at boot beside the library, so that the first frame waits for neither. */
  open(): Promise<RecordCache | null> {
    this.store ??= import('../doc/library')
      .then((m) => m.openPartStore(this.wb.policy.partStoreBytes))
      .catch((e: unknown) => {
        console.warn('Shapes of parts are not kept on this device:', String(e));
        return null;
      });
    return this.store;
  }

  /**
   * `doc` is the stored document. `configurationId`: omitted = the part's active configuration,
   * `null` = Default (an assembly says which one it uses).
   */
  private addressOf(doc: WrenDoc, partId: Id, configurationId?: Id | null): Address | null {
    const key = partKey(resolveConfiguration(doc, partId, configurationId).doc, partId);
    if (key === null) return null;
    const active = doc.parts.find((p) => p.id === partId)?.activeConfigurationId;
    const configuration = configurationId === undefined ? active : configurationId;
    return { id: [doc.meta.id ?? '', partId, configuration ?? ''], key };
  }

  private remember(record: PartRecord): void {
    this.recent.delete(record.key);
    this.recent.set(record.key, record); // last = most recent
    for (const key of this.recent.keys()) {
      if (this.recent.size <= SPARE_PARTS + 1) break;
      this.recent.delete(key);
    }
  }

  private known(at: Address): PartRecord | null {
    const waiting = this.waiting.get(nameOf(at.id));
    return this.recent.get(at.key) ?? (waiting?.key === at.key ? waiting.record : null);
  }

  // ------------------------------------------------------------------ reading

  /** The shape of a part as the document has it now, when it is in memory. */
  recall(doc: WrenDoc, partId: Id): PartRecord | null {
    const at = this.addressOf(doc, partId);
    return at && this.known(at);
  }

  /** The shape of a part as the document has it now, from memory or storage; null when unknown. */
  async read(doc: WrenDoc, partId: Id, configurationId?: Id | null): Promise<PartRecord | null> {
    try {
      const at = this.addressOf(doc, partId, configurationId);
      if (!at) return null;
      const known = this.known(at);
      if (known) return known;
      const found = await this.load(at);
      if (found) this.remember(found);
      return found;
    } catch (e) {
      // Opening a project never depends on this: without a shape the kernel builds the part.
      console.warn('The shape of a part could not be read:', String(e));
      return null;
    }
  }

  private async load(at: Address): Promise<PartRecord | null> {
    const value = await (await this.open())?.get(at.id);
    return isRecord(value) && value.key === at.key ? value : null;
  }

  // ------------------------------------------------------------------ keeping

  /** A settled result of the document on screen: remembered now, stored when things are quiet. */
  keep(view: RegenView): void {
    const at = this.addressOf(this.wb.doc, view.result.partId);
    if (!at || this.stored.get(nameOf(at.id)) === at.key) return;
    const record = recordOf(at.key, view.result, !massPending(this.wb));
    this.remember(record);
    this.waiting.set(nameOf(at.id), { ...at, record, from: view });
    this.schedule();
  }

  /** A shape an assembly had to build: kept until the part itself is opened and gives a whole one. */
  add(doc: WrenDoc, partId: Id, configurationId: Id | null, record: PartRecord): void {
    const at = this.addressOf(doc, partId, configurationId);
    if (at?.key !== record.key) return;
    this.remember(record);
    this.waiting.set(nameOf(at.id), { ...at, record });
    this.schedule();
  }

  schedule(): void {
    clearTimeout(this.timer);
    if (this.waiting.size > 0) this.timer = setTimeout(() => void this.flush(), STORE_AFTER_MS);
  }

  /** Stores what is waiting. Never fails: a shape that is not stored is made again. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.writing = this.writing
      .then(() => this.write())
      .catch((e: unknown) => console.warn('The shape of a part was not kept:', String(e)));
    return this.writing;
  }

  private async write(): Promise<void> {
    if (this.waiting.size === 0 || this.full) return;
    const [store, lib] = await Promise.all([this.open(), this.wb.library()]);
    if (!store || !lib) return;
    for (const [name, w] of [...this.waiting]) {
      // Only what the library has: nothing would ever delete the shapes of another project.
      const owner = w.id[0] ?? '';
      if (!owner || (await lib.revision(owner)) === null) {
        if (owner !== this.wb.doc.meta.id) this.waiting.delete(name);
        continue; // the open project is stored after its first save (library-save.ts)
      }
      const { record, whole } = await this.complete(w);
      // Since then: a newer one, the project was deleted, or its place was needed. From here to
      // the transaction nothing can come in between.
      if (this.waiting.get(name) !== w || this.full) continue;
      if (this.recent.has(w.key)) this.remember(record);
      try {
        await store.put(w.id, record, recordBytes(record));
      } catch (e) {
        this.full = (e as { name?: unknown } | null)?.name === 'QuotaExceededError';
        throw e;
      }
      if (this.waiting.get(name) === w) this.waiting.delete(name);
      if (whole) this.stored.set(name, w.key);
    }
    if (!this.swept) {
      this.swept = true;
      await this.sweep(store);
    }
  }

  /** The record with what takes the engine longer: the mass and the mate geometry. */
  private async complete(w: Waiting): Promise<{ record: PartRecord; whole: boolean }> {
    const { from, key } = w;
    if (!from) return { record: w.record, whole: false }; // the live result replaces it
    await this.wb.loop?.whenIdle();
    // Handles and revisions mean nothing once the engine went on to something else.
    const shown = () => {
      const now = this.wb.regen.get();
      const same =
        now?.source === 'live' &&
        now.doc === from.doc &&
        now.result.partId === from.result.partId &&
        now.result.revision === from.result.revision;
      return same ? now : null;
    };
    const live = shown();
    if (!live) return { record: w.record, whole: false };
    const mass = !massPending(this.wb);
    const record = recordOf(key, live.result, mass);
    const port = this.wb.modeling?.port;
    const r = await port?.connectors?.(live.result.partId).catch(() => null);
    const read = r?.ok === true && r.value.revision === from.result.revision && shown() !== null;
    if (read) record.connectors = r.value.bodies;
    // A failed feature may work next time (memory, a crash): such a shape is replaced by the next.
    const failed = live.result.features.some((f) => f.state === 'error' || f.state === 'blocked');
    return { record, whole: mass && !failed && (read || !port?.connectors) };
  }

  /** The complete shape of the part as it is now has been stored (tests). */
  isStored(doc: WrenDoc, partId: Id): boolean {
    const at = this.addressOf(doc, partId);
    return at !== null && this.stored.get(nameOf(at.id)) === at.key;
  }

  // ------------------------------------------------------------------ files

  /** The known shapes of every part, as `.wren/` files for a `.wrencad`. */
  async files(doc: WrenDoc): Promise<ProjectFiles> {
    const out: ProjectFiles = new Map();
    for (const part of doc.parts) {
      const at = this.addressOf(doc, part.id);
      const record = at && (this.known(at) ?? (await this.load(at)));
      if (record) out.set(recordPath(part.id, part.activeConfigurationId), encodeRecord(record));
    }
    return out;
  }

  /** Takes in the shapes that came with a file, those that are made from what is in it. */
  adopt(doc: WrenDoc, files: ProjectFiles): void {
    for (const part of doc.parts) {
      const bytes = files.get(recordPath(part.id, part.activeConfigurationId));
      const at = bytes && this.addressOf(doc, part.id);
      const record = at && decodeRecord(bytes);
      if (record && record.key === at.key) this.waiting.set(nameOf(at.id), { ...at, record });
    }
    this.schedule();
  }

  // ------------------------------------------------------------------ letting go

  /** The project was deleted from the library: nothing of its parts stays on the device. */
  async forget(projectId: Id): Promise<void> {
    const mine = (name: string) => name.startsWith(`${projectId}/`);
    for (const [name, w] of [...this.waiting]) {
      if (!mine(name)) continue;
      this.waiting.delete(name);
      this.recent.delete(w.key);
    }
    for (const name of [...this.stored.keys()]) if (mine(name)) this.stored.delete(name);
    // Not after `writing`, which can wait for a long regen; one already in storage's queue is
    // written before this and deleted by it.
    await (await this.open())?.removeOwner(projectId).catch(() => undefined);
  }

  /** A project could not be saved for lack of space: gives up all of it. False: there was none. */
  async makeRoom(): Promise<boolean> {
    this.full = true; // a write that is still waiting for the engine stops there
    const store = await this.open();
    try {
      if (!store || (await store.ids()).length === 0) return false;
      await store.clear();
      this.stored.clear();
      return true;
    } catch {
      return false;
    }
  }

  /** Projects deleted while this could not follow (another tab, no storage) leave nothing behind. */
  private async sweep(store: RecordCache): Promise<void> {
    const owners = new Set((await store.ids()).map((id) => id[0] ?? ''));
    // Listed after the shapes: a project is in the library before its shapes are stored.
    const entries = new Set((await (await this.wb.library())?.list())?.map((e) => e.id));
    if (entries.size === 0) return;
    for (const owner of owners) if (!entries.has(owner)) await store.removeOwner(owner);
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.waiting.clear();
    void this.store?.then((s) => s?.close());
  }
}
