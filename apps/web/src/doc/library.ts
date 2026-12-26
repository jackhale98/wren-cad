/**
 * Local library + file I/O, loaded lazily (IndexedDB/OPFS, the zip codec and the file pickers are
 * not needed to paint the shell). Wraps `@wren-cad/io/browser` with the document codec.
 *
 * A project travels as three parts (contracts io.ts): the document, its `extra` project files
 * (attachments such as `imports/<featureId>.step`, `previews/`, `releases/`) and the regenerable
 * `.wren/` cache (the parts' shapes, for instant open). Opening and re-saving never drops the first
 * two. The cache travels in `.wrencad` files only: the library keeps it apart (`openPartStore`,
 * ADR-110), so that a save does not write every mesh again.
 */

import type { LibraryEntry, ProjectFiles, WrenDoc } from '@wren-cad/contracts';
import { projectCodec, ulid } from '@wren-cad/document';
import {
  canvasToThumbnail,
  type OpenedFile,
  onLaunchFiles,
  openFile,
  openLibrary,
  RecordCache,
  type RevisionedEntry,
  saveFile,
} from '@wren-cad/io/browser';
import { ensureDrawingSupport } from './drawing-support';

export interface ProjectBundle {
  doc: WrenDoc;
  /** `.wren/` cache files (paths relative to `.wren/`, e.g. `parts/<partId>.bin`). */
  cache: ProjectFiles;
  /** Project files outside the document model (attachments, previews/, releases/). */
  extra: ProjectFiles;
}

/** A project read from the library, with the revision it was read at. */
export interface StoredBundle extends ProjectBundle {
  revision: string;
}

export interface SaveOptions {
  /** Save only while the entry still has this revision (null: only when there is none). */
  expected?: string | null;
  thumbnail?: Uint8Array;
  extra?: ProjectFiles;
}

export interface DocLibrary {
  list(query?: string): Promise<LibraryEntry[]>;
  open(id: string): Promise<StoredBundle>;
  /** The entry with this id, or null (no error) when the library has none. */
  find(id: string): Promise<StoredBundle | null>;
  /** The entry's revision, or null when the library has none. */
  revision(id: string): Promise<string | null>;
  save(doc: WrenDoc, options?: SaveOptions): Promise<RevisionedEntry>;
  /** Only while the entry is still at `revision` (false otherwise); the revision stays. */
  setThumbnail(id: string, revision: string, png: Uint8Array): Promise<boolean>;
  remove(id: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
}

export async function createDocLibrary(): Promise<DocLibrary> {
  await ensureDrawingSupport();
  const lib = await openLibrary({ codec: projectCodec });
  const open = async (id: string): Promise<StoredBundle> => {
    const r = await lib.open(id);
    return {
      doc: { ...r.doc, meta: { ...r.doc.meta, id } },
      cache: r.cache,
      extra: r.extra,
      revision: r.revision,
    };
  };
  return {
    list: (query) => (query?.trim() ? lib.search(query) : lib.list()),
    open,
    async find(id) {
      if ((await lib.revision(id)) === null) return null;
      try {
        return await open(id);
      } catch (e) {
        // Deleted between the two reads; an entry that is there but won't open is an error.
        if ((await lib.revision(id)) === null) return null;
        throw e;
      }
    },
    revision: (id) => lib.revision(id),
    setThumbnail: (id, revision, png) => lib.setThumbnail(id, revision, png),
    save: (doc, o = {}) =>
      lib.save(doc, undefined, o.thumbnail, {
        ...(doc.meta.id ? { id: doc.meta.id } : {}),
        ...(o.extra ? { extra: o.extra } : {}),
        ...(o.expected !== undefined ? { expected: o.expected } : {}),
      }),
    remove: (id) => lib.remove(id),
    async rename(id, name) {
      // Keep the extra files: a rename must not drop attachments.
      for (let attempt = 0; ; attempt++) {
        const r = await open(id);
        try {
          await lib.save({ ...r.doc, meta: { ...r.doc.meta, id, name } }, undefined, undefined, {
            id,
            extra: r.extra,
            expected: r.revision,
          });
          return;
        } catch (e) {
          // Another tab saved it in between: rename that version instead.
          if ((e as { code?: unknown }).code !== 'conflict' || attempt >= 4) throw e;
        }
      }
    },
  };
}

/** Where the shapes of the library's parts are kept (app/part-records.ts). */
export const openPartStore = (maxBytes: number): Promise<RecordCache> =>
  RecordCache.open({ dbName: 'wren-parts', maxBytes });

/** `.wrencad` bytes for a project (document + extra files + cache). */
export const toWrenBytes = (doc: WrenDoc, extra?: ProjectFiles, cache?: ProjectFiles): Uint8Array =>
  projectCodec.toWren(doc, cache, extra);

/** Reads a `.wrencad` file; documents without a library id get one. */
export function fromWrenBytes(bytes: Uint8Array): ProjectBundle {
  const r = projectCodec.fromWren(bytes);
  const doc = r.doc.meta.id ? r.doc : { ...r.doc, meta: { ...r.doc.meta, id: ulid() } };
  return { doc, cache: r.cache, extra: r.extra ?? new Map() };
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
};

function sameFiles(a: ProjectFiles, b: ProjectFiles): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const w = b.get(k);
    if (!w || !sameBytes(v, w)) return false;
  }
  return true;
}

/**
 * Same project content: identical canonical document files (meta included, so a later edit —
 * which bumps `meta.modified` — counts as different) and identical extra files. The cache is
 * regenerable and ignored.
 */
export function sameProject(
  a: Pick<ProjectBundle, 'doc' | 'extra'>,
  b: Pick<ProjectBundle, 'doc' | 'extra'>,
): boolean {
  return (
    sameFiles(projectCodec.toFiles(a.doc), projectCodec.toFiles(b.doc)) &&
    sameFiles(a.extra, b.extra)
  );
}

/** "Bracket" → "Bracket (copy)", "Bracket (copy 2)", … — the first name not in `taken`. */
export function copyName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const base = `${name} (copy)`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const next = `${name} (copy ${n})`;
    if (!taken.has(next)) return next;
  }
}

export { canvasToThumbnail, type OpenedFile, onLaunchFiles, openFile, saveFile };

export const MIME = {
  wrencad: 'application/x-wren',
  step: 'model/step',
  stl: 'model/stl',
  brep: 'application/octet-stream',
  '3mf': 'model/3mf',
  glb: 'model/gltf-binary',
} as const;
