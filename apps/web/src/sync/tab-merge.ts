/**
 * Three-way merge for two tabs that saved the same library entry:
 * `base` is what this tab last read or saved, `ours` what it wants to save, `theirs` what the
 * other tab stored meanwhile. Lazy: loads `@wren-cad/sync` only when two tabs really collide.
 */

import type { ProjectFiles, WrenDoc } from '@wren-cad/contracts';
import { mergeProjectFiles } from '@wren-cad/sync';
import { HISTORY_PREFIX, projectFiles, sameBytes, splitProject } from './working-copy';

export interface TabVersion {
  doc: WrenDoc;
  extra: ProjectFiles;
}

/** The merged project, or null when both tabs changed the same thing (nothing is guessed). */
export async function mergeTabs(
  base: TabVersion,
  ours: TabVersion,
  theirs: TabVersion,
): Promise<TabVersion | null> {
  const id = ours.doc.meta.id ?? '';
  const files = (v: TabVersion) => projectFiles(v.doc, v.extra);
  const merged = await mergeProjectFiles(files(base), files(ours), files(theirs));
  if (merged.merge.conflicts.length > 0) return null;
  const out: ProjectFiles = new Map(merged.files);
  mergeHistory(out, base.extra, ours.extra, theirs.extra);
  return splitProject(out, id);
}

/**
 * `.wren-history/` files are immutable or empty markers, so both tabs' new ones are kept; a
 * marker one tab removed (it moved a branch on) stays removed.
 */
function mergeHistory(out: ProjectFiles, b: ProjectFiles, o: ProjectFiles, t: ProjectFiles): void {
  for (const p of new Set([...o.keys(), ...t.keys()])) {
    if (!p.startsWith(HISTORY_PREFIX)) continue;
    const [bb, ob, tb] = [b.get(p), o.get(p), t.get(p)];
    const keep = sameBytes(bb, ob) ? tb : sameBytes(bb, tb) ? ob : (ob ?? tb);
    if (keep) out.set(p, keep);
  }
}
