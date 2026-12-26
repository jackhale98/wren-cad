/** The STEP files a release freezes: one per part, each in its active configuration. */

import type { Id, ProjectFiles, Result, WrenDoc } from '@wren-cad/contracts';
import { resolveConfiguration, slugify } from '@wren-cad/document';
import type { Modeling } from '../model/modeling';

export interface ReleaseExportHost {
  modeling: Modeling;
  doc: WrenDoc;
  /** The part on screen: the engine already holds it as it is now. */
  /** The part the engine has as it is on screen; null when an assembly is open. */
  openPartId: Id | null;
  /** The files a part's imports read. */
  attachments(doc: WrenDoc, partId: Id): Record<string, Uint8Array>;
  /** The engine now holds this part's shapes too (`Workbench.partBuilt`). */
  built(partId: Id): void;
}

const failed = (message: string) => ({
  ok: false as const,
  error: { code: 'INTERNAL' as const, message },
});

export async function releaseExports(h: ReleaseExportHost): Promise<Result<ProjectFiles>> {
  const { doc, modeling } = h;
  // A part without features has no shape to freeze (the open one says so itself, as it always did).
  const parts = doc.parts.filter((p) => p.id === h.openPartId || p.features.length > 0);
  const files: ProjectFiles = new Map();
  for (const part of parts) {
    if (part.id !== h.openPartId) {
      const { doc: shown, issues } = resolveConfiguration(doc, part.id);
      try {
        const built = await modeling.port.regenerate({
          doc: shown,
          partId: part.id,
          quality: 'coarse',
          massProperties: false,
          attachments: h.attachments(shown, part.id),
        });
        h.built(part.id);
        // Nobody sees this part now: a partial one is never frozen without saying so.
        const broken = built.features.some(
          (f) => f.state === 'error' || f.state === 'needsAttention',
        );
        if (broken || issues.length > 0)
          return failed(`${part.name} needs attention. Open it, fix it and release again.`);
      } catch (e) {
        return failed(`${part.name} could not be built: ${e instanceof Error ? e.message : e}`);
      }
    }
    const step = await modeling.exportPart(part.id, 'step', { stepSchema: 'AP214' });
    if (!step.ok) return step;
    const base = slugify(part.name, 'part');
    let name = `${base}.step`;
    for (let n = 2; files.has(name); n++) name = `${base}-${n}.step`; // parts may share a name
    files.set(name, step.bytes);
  }
  return { ok: true, value: files };
}
