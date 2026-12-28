// SPDX-License-Identifier: GPL-3.0-or-later
/** Exploded views of an assembly (M6 6.5, ADR-117): the commands, and where a view puts things. */

import type {
  Assembly,
  AssemblyCommand,
  ExplodedView,
  ExplodeStep,
  Id,
  JsonPatchOp,
  Vec3,
  WrenDoc,
} from '@wren-cad/contracts';
import { checkExplodedView } from './assemblies';
import { type Compiled, err, firstProblem, newIdChecker, usedIds } from './command-support';
import { scopeOf } from './evaluate';
import { expressionEngine } from './expressions';
import { tidyDirection } from './frames';
import { diff } from './patch';

type Cmd = Extract<
  AssemblyCommand,
  { kind: 'addExplodedView' | 'updateExplodedView' | 'removeExplodedView' }
>;

export function compileExplodedView(doc: WrenDoc, a: Assembly, base: string, cmd: Cmd): Compiled {
  const views = a.explodedViews ?? [];
  const path = `${base}/explodedViews`;
  if (cmd.kind === 'removeExplodedView') {
    const k = views.findIndex((v) => v.id === cmd.viewId);
    if (k < 0) return err('That exploded view was not found');
    const name = (views[k] as ExplodedView).name;
    const users = doc.drawings.filter((d) =>
      d.views.some((v) => 'explodedViewId' in v && v.explodedViewId === cmd.viewId),
    );
    if (users.length > 0) {
      return err(`‘${name}’ is used by ${users.map((d) => `‘${d.name}’`).join(', ')}`);
    }
    const op: JsonPatchOp = { op: 'remove', path: views.length === 1 ? path : `${path}/${k}` };
    return { ok: true, label: `Delete ${name}`, ops: [op] };
  }
  const adding = cmd.kind === 'addExplodedView';
  const k = adding ? views.length : views.findIndex((v) => v.id === cmd.view.id);
  const old = views[k];
  if (!adding && !old) return err('That exploded view was not found');
  // Its own ids stay; the id of a new step must be new in the whole document.
  const used = usedIds(doc);
  for (const x of old ? [old, ...old.steps] : []) used.delete(x.id);
  const c = newIdChecker(used);
  checkExplodedView(c, cmd.view, 'view');
  const bad = firstProblem(c, 'Invalid exploded view');
  if (bad) return bad;
  if (cmd.view.name.trim() === '') return err('An exploded view needs a name');
  const steps: ExplodeStep[] = [];
  for (const s of cmd.view.steps) {
    const direction = tidyDirection(s.direction);
    if (!direction) return err('A step needs a direction');
    if (s.instances.length === 0) return err('A step needs a component');
    if (!s.instances.every((id) => a.instances.some((i) => i.id === id))) {
      return err('A step names a component that is not in this assembly');
    }
    steps.push({ ...s, instances: [...new Set(s.instances)], direction });
  }
  const view: ExplodedView = { ...cmd.view, steps };
  if (old) {
    return { ok: true, label: `Edit ${old.name}`, ops: diff(old, view, `${path}/${k}`) };
  }
  const op: JsonPatchOp = a.explodedViews
    ? { op: 'add', path: `${path}/-`, value: view }
    : { op: 'add', path, value: [view] };
  return { ok: true, label: `Add ${view.name}`, ops: [op] };
}

export interface ExplodeOffsets {
  /** How far each component is from its place, in the assembly's frame (mm). */
  offsets: Map<Id, Vec3>;
  /** What each step adds to that, in their order. */
  moves: Vec3[];
  /** Steps whose distance does not evaluate, and why. They move nothing. */
  failed: Map<Id, string>;
}

/**
 * Where a view puts components. `amount`: 0 = together, 1 = apart; between them the steps happen
 * one after the other, so that a part shows its way out.
 */
export function explodeOffsets(
  doc: Pick<WrenDoc, 'params' | 'units'>,
  steps: readonly ExplodeStep[],
  amount = 1,
): ExplodeOffsets {
  const offsets = new Map<Id, Vec3>();
  const moves: Vec3[] = [];
  const failed = new Map<Id, string>();
  const scope = scopeOf(doc);
  for (const [k, s] of steps.entries()) {
    const r = expressionEngine.evaluate(s.distance, 'length', scope);
    if (!r.ok) {
      failed.set(s.id, r.error.message);
      moves.push([0, 0, 0]);
      continue;
    }
    const by = r.value * Math.min(1, Math.max(0, amount * steps.length - k));
    const move = s.direction.map((d) => d * by) as Vec3;
    moves.push(move);
    for (const id of s.instances) {
      const at = offsets.get(id) ?? [0, 0, 0];
      offsets.set(id, at.map((v, i) => v + (move[i] as number)) as Vec3);
    }
  }
  return { offsets, moves, failed };
}
