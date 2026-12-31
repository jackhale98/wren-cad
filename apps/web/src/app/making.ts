/**
 * The feature being made (ADR-121). From the tool's click until Done it is new: its steps stay
 * separate, so Undo takes back the last pick or value; Done joins them, so one Undo then removes the
 * feature; Esc or Cancel drops it, and Redo (or the message's button) brings it back. While
 * something it needs has not been picked yet, that is what the prompt asks for, not a fault.
 *
 * It ends by itself when another feature or a sketch is opened, or something else is edited.
 */

import type { Command, FeatureStatus, Id } from '@wren-cad/contracts';
import { missingPick } from '../features/factories';
import type { Workbench } from './workbench';

export class Making {
  private mark = 0;
  /** Features made along with it (the sketch a hole's clicks go into). */
  private readonly helpers = new Set<Id>();

  constructor(private readonly wb: Workbench) {
    // Another feature, a sketch or nothing is open: the new feature is done.
    wb.ui.subscribe(() => {
      const u = wb.ui.get();
      if (u.making !== null && (u.featureId !== u.making || u.sketch)) this.finish();
    });
    // Undone: there is nothing left to make, and Redo takes its steps one by one.
    wb.store.subscribe(() => {
      const id = this.id;
      if (id !== null && !wb.part?.features.some((f) => f.id === id)) wb.patchUi({ making: null });
    });
  }

  get id(): Id | null {
    return this.wb.ui.get().making;
  }

  /** Before the feature is added: where the undo history stands. */
  begin(): void {
    this.finish();
    this.mark = this.wb.store.mark();
    this.helpers.clear();
  }

  /** A feature that comes and goes with the one being made. */
  helps(id: Id): void {
    this.helpers.add(id);
  }

  /** An edit of the new feature, or a parameter made from one of its fields. */
  covers(c: Command): boolean {
    if (c.kind === 'addParam') return true;
    if (c.kind === 'setConfigurationOverrides')
      return c.edits.every((e) => 'featureId' in e.target && e.target.featureId === this.id);
    if (c.kind === 'addFeature') return this.helpers.has(c.feature.id);
    if (!('featureId' in c) || c.kind === 'removeFeature') return false;
    return c.featureId === this.id || this.helpers.has(c.featureId);
  }

  /** The feature stays as it is; making it becomes one step. */
  finish(): void {
    if (this.id === null) return;
    this.wb.store.squash(this.mark);
    this.wb.patchUi({ making: null });
    this.wb.publishStatuses();
  }

  /** The first pick of a new thread also says its size: the one that fits the cylinder. */
  async sizeThread(): Promise<void> {
    const { sizedThread } = await import('../features/thread-size');
    const { wb } = this;
    const f = wb.part?.features.find((x) => x.id === this.id);
    if (f?.type !== 'thread') return;
    const sized = sizedThread(f, wb.regen.get()?.result.bodies ?? []);
    if (sized) wb.updateFeatureRaw(sized, 'commit');
  }

  /** The feature goes, with everything that was picked for it. */
  cancel(): boolean {
    const { wb } = this;
    const f = wb.part?.features.find((x) => x.id === this.id);
    if (!f) return false;
    wb.store.squash(this.mark);
    wb.patchUi({ making: null, featureId: null, picking: null, selection: [] });
    wb.changePreview.clear();
    wb.store.undo();
    wb.restoreSheet();
    wb.toast(`${f.name} was not made.`, 'info', {
      label: 'Bring it back',
      run: () => wb.redo(),
    });
    return true;
  }
}

/** Statuses as shown: a feature being made is not at fault for what is still to be picked. */
export function shownStatuses(
  wb: Workbench,
  statuses: readonly FeatureStatus[],
): readonly FeatureStatus[] {
  const id = wb.ui.get().making;
  const f = id === null ? undefined : wb.part?.features.find((x) => x.id === id);
  if (!f || missingPick(f) === null) return statuses;
  return statuses.filter((s) => s.featureId !== id);
}
