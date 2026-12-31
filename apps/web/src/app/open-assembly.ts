/**
 * Opening an assembly (M6 6.3, ADR-112): it takes the place of the open part on screen, which
 * `Workbench.openPartId` keeps for the way back. While one is open `Workbench.part` is null, so
 * nothing regenerates and no part tool can act; `Workbench.assembly` is what the app shows instead.
 */

import type { Assembly, Id } from '@wren-cad/contracts';
import { findAssembly, nextAssemblyName, ulid } from '@wren-cad/document';
import { finishOpenEdits } from './edit-layout';
import { clearView } from './open-part';
import type { Workbench } from './workbench';

function held(wb: Workbench): boolean {
  if (wb.config.exportingAll) wb.config.holdHint();
  return wb.config.exportingAll;
}

/** Shows and edits an assembly. False (and says why) when it cannot now. */
export async function openAssembly(wb: Workbench, id: Id): Promise<boolean> {
  if (!findAssembly(wb.doc, id)) return false;
  if (wb.openAssemblyId.get() === id) return true;
  if (held(wb)) return false;
  finishOpenEdits(wb);
  wb.commit();
  leaveAssembly(wb);
  wb.closeDrawing();
  wb.openAssemblyId.set(id);
  wb.config.reset();
  clearView(wb);
  wb.refreshSketchVisibility();
  const session = await import('../assembly/session').catch(() => null);
  if (wb.openAssemblyId.get() !== id) return false; // something else was opened meanwhile
  if (!session) {
    wb.toast('The assembly could not be loaded. Check the connection and try again.', 'error');
    const part = wb.openPartId.get();
    if (part) wb.openPart(part);
    return false;
  }
  wb.assembly = new session.AssemblySession(wb, id);
  wb.assembly.enter();
  wb.assemblyReady.set((n) => n + 1);
  return true;
}

/** Ends it without showing anything else yet. */
export function leaveAssembly(wb: Workbench): void {
  if (wb.openAssemblyId.get() === null) return;
  wb.assembly?.dispose();
  wb.assembly = null;
  wb.openAssemblyId.set(null);
}

/**
 * "New assembly": an empty one, opened with the list of parts to insert. The first one switches the
 * preview on, and says so.
 */
export async function addAssembly(wb: Workbench): Promise<boolean> {
  if (held(wb)) return false;
  finishOpenEdits(wb);
  wb.commit();
  const first = !wb.previewAssemblies.get() && wb.doc.assemblies.length === 0;
  const assembly: Assembly = {
    id: ulid(),
    name: nextAssemblyName(wb.doc),
    instances: [],
    mates: [],
  };
  const ok = wb.apply({ kind: 'addAssembly', assembly }, `New assembly ${assembly.name}`);
  wb.commit();
  if (!ok || !(await openAssembly(wb, assembly.id))) return false;
  wb.assembly?.startTool('insert');
  if (first) {
    wb.setPreviewAssemblies(true);
    wb.toast('Assemblies are a preview, still unfinished. They are now on in Settings.', 'info');
  }
  return true;
}

export function renameAssembly(wb: Workbench, id: Id, name: string): void {
  const text = name.trim();
  if (text === '' || text === findAssembly(wb.doc, id)?.name) return;
  wb.apply({ kind: 'renameAssembly', assemblyId: id, name: text });
  wb.commit();
}

/** Deletes an assembly. The store refuses one that another assembly uses, and says which. */
export function removeAssembly(wb: Workbench, id: Id): boolean {
  if (held(wb)) return false;
  wb.commit();
  const ok = wb.apply({ kind: 'removeAssembly', assemblyId: id });
  wb.commit();
  return ok;
}
