/**
 * Keeps what is stored of an assembly where its mates have put it (finding 9 of the engineer's
 * review). A mate that loses its reference moves nothing: its components stay where they are stored,
 * so that has to be where they were seen last, also after a part changed under them.
 *
 * It is never a change of its own. It joins the step that was made last, which is what moved the
 * components, so one undo takes back both. A project that was only opened has no such step: then it
 * waits for the first edit and goes along with that.
 */

import type { Frame, Id, InstancePoses, WrenDoc } from '@wren-cad/contracts';
import { type DocumentStoreImpl, findAssembly } from '@wren-cad/document';

/** Where a component is solved, and where it was stored then. */
interface Found {
  from: Frame;
  to: Frame;
}

export class SolvedPlacements {
  /** By assembly and component. */
  private readonly waiting = new Map<Id, Map<Id, Found>>();

  constructor(private readonly store: DocumentStoreImpl) {}

  /** What an open assembly is solved to, by assembly (`AssemblySolver.unstored`). */
  found(solved: ReadonlyMap<Id, InstancePoses>): void {
    const doc = this.store.getDoc();
    for (const [id, poses] of solved) {
      const list = new Map<Id, Found>();
      for (const [instance, to] of Object.entries(poses)) {
        const from = placementOf(doc, id, instance);
        if (from) list.set(instance, { from, to });
      }
      if (list.size > 0) this.waiting.set(id, list);
      else this.waiting.delete(id);
    }
    this.join();
  }

  /** The document changed. True: it changed once more, with the placements, and that was told too. */
  follow(loaded: boolean): boolean {
    if (loaded) this.waiting.clear();
    return this.join();
  }

  private join(): boolean {
    if (this.waiting.size === 0 || !this.store.canUndo()) return false;
    const all = [...this.waiting];
    this.waiting.clear();
    let joined = false;
    for (const [assemblyId, list] of all) {
      const poses: InstancePoses = {};
      for (const [id, { from, to }] of list) {
        // One the step itself has moved, or taken away, is not where this was worked out from.
        if (placementOf(this.store.getDoc(), assemblyId, id) === from) poses[id] = to;
      }
      if (Object.keys(poses).length === 0) continue;
      joined = this.store.amend({ kind: 'placeInstances', assemblyId, poses }) || joined;
    }
    return joined;
  }
}

const placementOf = (doc: WrenDoc, assemblyId: Id, id: Id): Frame | undefined =>
  findAssembly(doc, assemblyId)?.instances.find((i) => i.id === id)?.placement;
