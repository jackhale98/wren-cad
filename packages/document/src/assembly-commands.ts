// SPDX-License-Identifier: GPL-3.0-or-later
/** Compiles assembly commands (M6, ADR-108) and `removePart` into patches. */

import type {
  Assembly,
  AssemblyCommand,
  Command,
  Id,
  Instance,
  InstancePoses,
  JsonPatchOp,
  Mate,
  WrenDoc,
} from '@wren-cad/contracts';
import {
  assembliesUsing,
  assemblyContains,
  checkAssembly,
  checkAssemblyFolder,
  checkInstance,
  checkMate,
  findAssembly,
  instanceSource,
  mateInstances,
  normalizeAssembly,
} from './assemblies';
import {
  type Compiled,
  compileProperties,
  err,
  firstProblem,
  newIdChecker,
  partIndex,
  plainChecker,
  plural,
  SortedSet,
  usedIds,
} from './command-support';
import { compileExplodedView } from './exploded-views';
import { tidyFrame } from './frames';
import { diff } from './patch';

type Cmd<K extends AssemblyCommand['kind']> = Extract<AssemblyCommand, { kind: K }>;

const quoted = (names: string[]): string => names.map((n) => `‘${n}’`).join(', ');

export function compileRemovePart(
  doc: WrenDoc,
  cmd: Extract<Command, { kind: 'removePart' }>,
): Compiled {
  const i = partIndex(doc, cmd.partId);
  const part = doc.parts[i];
  if (!part) return err(`Part ‘${cmd.partId}’ was not found`);
  if (doc.parts.length === 1) return err('A project keeps at least one part');
  const users = [
    ...assembliesUsing(doc, { kind: 'part', partId: part.id }),
    ...drawingsOf(doc, part.id),
  ];
  if (users.length > 0) return err(`‘${part.name}’ is used by ${quoted(users)}`);
  return { ok: true, label: `Delete ${part.name}`, ops: [{ op: 'remove', path: `/parts/${i}` }] };
}

/** The names of the drawings that show a part or an assembly. */
const drawingsOf = (doc: WrenDoc, id: Id): string[] =>
  doc.drawings
    .filter((d) => (d.subject.kind === 'part' ? d.subject.partId : d.subject.assemblyId) === id)
    .map((d) => d.name);

/** Why these instances cannot be in this assembly, if they cannot. */
function sourceProblem(doc: WrenDoc, assemblyId: Id, list: readonly Instance[]): string | null {
  for (const i of list) {
    const source = instanceSource(doc, i.of);
    if (!source) return `The ${i.of.kind} ‘${i.name}’ shows is not in this project`;
    if (i.of.kind === 'assembly' && assemblyContains(doc, i.of.assemblyId, assemblyId)) {
      const name = findAssembly(doc, assemblyId)?.name ?? 'The assembly';
      return source.id === assemblyId
        ? `‘${name}’ cannot contain itself`
        : `‘${source.name}’ contains ‘${name}’, so it cannot go inside it`;
    }
    if (
      i.configurationId !== undefined &&
      !source.configurations?.some((c) => c.id === i.configurationId)
    ) {
      return `‘${source.name}’ has no such configuration`;
    }
  }
  return null;
}

/** Copies with their placements exact and rounded, or the first that is not a placement. */
function tidied(
  list: readonly Instance[],
): { ok: true; list: Instance[] } | { ok: false; error: string } {
  const out: Instance[] = [];
  for (const i of structuredClone(list) as Instance[]) {
    const p = i.placement;
    const frame = p && [p.origin, p.z, p.x].every((v) => Array.isArray(v)) ? tidyFrame(p) : null;
    if (!frame) return { ok: false, error: `‘${i.name}’ has no usable placement` };
    out.push({ ...i, placement: frame });
  }
  return { ok: true, list: out };
}

export function compileAssemblyCommand(doc: WrenDoc, cmd: AssemblyCommand): Compiled {
  if (cmd.kind === 'addAssembly') return compileAdd(doc, cmd);
  const ai = doc.assemblies.findIndex((a) => a.id === cmd.assemblyId);
  const a = doc.assemblies[ai];
  if (!a) return err(`Assembly ‘${cmd.assemblyId}’ was not found`);
  const base = `/assemblies/${ai}`;
  switch (cmd.kind) {
    case 'renameAssembly':
      if (cmd.name.trim() === '') return err('An assembly needs a name');
      return {
        ok: true,
        label: `Rename ${a.name}`,
        ops: cmd.name === a.name ? [] : [{ op: 'replace', path: `${base}/name`, value: cmd.name }],
      };
    case 'removeAssembly': {
      const users = [
        ...assembliesUsing(doc, { kind: 'assembly', assemblyId: a.id }),
        ...drawingsOf(doc, a.id),
      ];
      if (users.length > 0) return err(`‘${a.name}’ is used by ${quoted(users)}`);
      return { ok: true, label: `Delete ${a.name}`, ops: [{ op: 'remove', path: base }] };
    }
    case 'addInstances':
      return compileAddInstances(doc, a, base, cmd);
    case 'updateInstances':
      return compileUpdateInstances(doc, a, base, cmd);
    case 'removeInstances':
      return compileRemoveInstances(a, base, cmd);
    case 'moveInstance': {
      const from = a.instances.findIndex((i) => i.id === cmd.instanceId);
      const n = a.instances.length;
      if (from < 0) return err(`Component ‘${cmd.instanceId}’ was not found`);
      if (!Number.isInteger(cmd.toIndex) || cmd.toIndex < 0 || cmd.toIndex >= n) {
        return err(`Cannot move to position ${cmd.toIndex} (there are ${n} components)`);
      }
      const ops: JsonPatchOp[] =
        from === cmd.toIndex
          ? []
          : [
              {
                op: 'move',
                from: `${base}/instances/${from}`,
                path: `${base}/instances/${cmd.toIndex}`,
              },
            ];
      return { ok: true, label: `Move ${(a.instances[from] as Instance).name} in the tree`, ops };
    }
    case 'placeInstances': {
      const ops: JsonPatchOp[] = [];
      const bad = placeOps(a, base, cmd.poses, ops);
      if (bad) return err(bad);
      const ids = Object.keys(cmd.poses);
      const one = ids.length === 1 ? a.instances.find((i) => i.id === ids[0])?.name : undefined;
      return {
        ok: true,
        label: `Move ${one ?? plural(ids.length, 'component', 'components')}`,
        ops,
      };
    }
    case 'addMate':
    case 'updateMate':
      return compileMate(doc, a, base, cmd);
    case 'removeMates':
      return compileRemoveMates(a, base, cmd);
    case 'setAssemblyProperties':
      return compileProperties(base, 'assembly', a.properties, cmd.properties);
    case 'addExplodedView':
    case 'updateExplodedView':
    case 'removeExplodedView':
      return compileExplodedView(doc, a, base, cmd);
    default:
      return compileFolder(doc, a, base, cmd);
  }
}

function compileAdd(doc: WrenDoc, cmd: Cmd<'addAssembly'>): Compiled {
  const c = newIdChecker(usedIds(doc));
  checkAssembly(c, cmd.assembly, 'assembly');
  const bad = firstProblem(c, 'Invalid assembly');
  if (bad) return bad;
  if (cmd.assembly.name.trim() === '') return err('An assembly needs a name');
  const r = tidied(cmd.assembly.instances);
  if (!r.ok) return err(r.error);
  const wrong = sourceProblem(doc, cmd.assembly.id, r.list);
  if (wrong) return err(wrong);
  const value = normalizeAssembly({ ...structuredClone(cmd.assembly), instances: r.list });
  return {
    ok: true,
    label: `Add ${value.name}`,
    ops: [{ op: 'add', path: '/assemblies/-', value }],
  };
}

const folderProblem = (
  a: Assembly,
  of: 'instances' | 'mates',
  list: readonly { name: string; folderId?: Id }[],
): string | null => {
  const lost = list.find(
    (x) => x.folderId !== undefined && !a.folders?.some((f) => f.id === x.folderId && f.of === of),
  );
  return lost ? `The folder of ‘${lost.name}’ was not found` : null;
};

function compileAddInstances(
  doc: WrenDoc,
  a: Assembly,
  base: string,
  cmd: Cmd<'addInstances'>,
): Compiled {
  const n = a.instances.length;
  const at = cmd.index ?? n;
  if (!Number.isInteger(at) || at < 0 || at > n) {
    return err(`Cannot insert at position ${at} (there are ${n} components)`);
  }
  if (cmd.instances.length === 0) return err('There is nothing to insert');
  const r = tidied(cmd.instances);
  if (!r.ok) return err(r.error);
  const c = newIdChecker(usedIds(doc));
  for (const i of r.list) checkInstance(c, i, 'component');
  const bad = firstProblem(c, 'Invalid component');
  if (bad) return bad;
  const wrong = sourceProblem(doc, a.id, r.list) ?? folderProblem(a, 'instances', r.list);
  if (wrong) return err(wrong);
  const first = r.list[0] as Instance;
  return {
    ok: true,
    label: `Insert ${r.list.length === 1 ? first.name : `${r.list.length} components`}`,
    ops: r.list.map((value, k) => ({ op: 'add', path: `${base}/instances/${at + k}`, value })),
  };
}

function compileUpdateInstances(
  doc: WrenDoc,
  a: Assembly,
  base: string,
  cmd: Cmd<'updateInstances'>,
): Compiled {
  const r = tidied(cmd.instances);
  if (!r.ok) return err(r.error);
  const c = plainChecker();
  for (const i of r.list) checkInstance(c, i, 'component');
  const bad = firstProblem(c, 'Invalid component');
  if (bad) return bad;
  const ops: JsonPatchOp[] = [];
  for (const i of r.list) {
    const k = a.instances.findIndex((x) => x.id === i.id);
    const old = a.instances[k];
    if (!old) return err(`Component ‘${i.id}’ was not found`);
    // Only what this edit brings in must exist: renaming a component whose part is gone is fine.
    const newSource =
      diff(old.of, i.of, '').length > 0 || i.configurationId !== old.configurationId;
    const wrong =
      (newSource ? sourceProblem(doc, a.id, [i]) : null) ?? folderProblem(a, 'instances', [i]);
    if (wrong) return err(wrong);
    ops.push(...diff(old, i, `${base}/instances/${k}`));
  }
  const one = r.list.length === 1 ? (r.list[0] as Instance).name : undefined;
  return {
    ok: true,
    label: `Edit ${one ?? plural(r.list.length, 'component', 'components')}`,
    ops,
  };
}

/** Ops that take what `next` no longer has out of the configurations and exploded views. */
function forgetOps(a: Assembly, base: string, next: Assembly): JsonPatchOp[] {
  const clean = normalizeAssembly(next);
  return (['configurations', 'explodedViews'] as const).flatMap((k) =>
    a[k] ? diff(a[k], clean[k], `${base}/${k}`) : [],
  );
}

function compileRemoveInstances(a: Assembly, base: string, cmd: Cmd<'removeInstances'>): Compiled {
  const ids = new Set(cmd.instanceIds);
  const gone = a.instances.filter((i) => ids.has(i.id));
  if (gone.length < ids.size || ids.size === 0) return err('That component was not found');
  const mates = new Set(
    a.mates.filter((m) => mateInstances(m).some((id) => ids.has(id))).map((m) => m.id),
  );
  const ops = forgetOps(a, base, {
    ...a,
    instances: a.instances.filter((i) => !ids.has(i.id)),
    mates: a.mates.filter((m) => !mates.has(m.id)),
  });
  const set = new SortedSet(`${base}/mates`, a.mates, ops, false);
  for (const id of mates) set.remove(id);
  for (let k = a.instances.length - 1; k >= 0; k--) {
    if (ids.has((a.instances[k] as Instance).id)) {
      ops.push({ op: 'remove', path: `${base}/instances/${k}` });
    }
  }
  const what = gone.length === 1 ? (gone[0] as Instance).name : `${gone.length} components`;
  const also = mates.size > 0 ? ` and ${plural(mates.size, 'mate', 'mates')}` : '';
  return { ok: true, label: `Delete ${what}${also}`, ops };
}

/** Adds the ops that write `poses`; the message of the first one that cannot be written. */
function placeOps(
  a: Assembly,
  base: string,
  poses: InstancePoses,
  ops: JsonPatchOp[],
): string | null {
  for (const [id, pose] of Object.entries(poses)) {
    const k = a.instances.findIndex((i) => i.id === id);
    const old = a.instances[k];
    if (!old) return `Component ‘${id}’ was not found`;
    const frame = tidyFrame(pose);
    if (!frame) return `‘${old.name}’ has no usable placement`;
    // Whole frames, so the steps of one drag collapse to a single op per component.
    if (diff(old.placement, frame, '').length > 0) {
      ops.push({ op: 'replace', path: `${base}/instances/${k}/placement`, value: frame });
    }
  }
  return null;
}

function compileMate(
  doc: WrenDoc,
  a: Assembly,
  base: string,
  cmd: Cmd<'addMate' | 'updateMate'>,
): Compiled {
  const adding = cmd.kind === 'addMate';
  const c = adding ? newIdChecker(usedIds(doc)) : plainChecker();
  checkMate(c, cmd.mate, 'mate');
  const bad = firstProblem(c, 'Invalid mate');
  if (bad) return bad;
  const mate: Mate = structuredClone(cmd.mate);
  const wrong = folderProblem(a, 'mates', [mate]);
  if (wrong) return err(wrong);
  const ops: JsonPatchOp[] = [];
  const set = new SortedSet(`${base}/mates`, a.mates, ops, false);
  if (adding) set.add(mate);
  else if (set.has(mate.id)) set.replace(mate);
  else return err(`Mate ‘${mate.id}’ was not found`);
  const unplaced = placeOps(a, base, cmd.poses ?? {}, ops);
  if (unplaced) return err(unplaced);
  return { ok: true, label: `${adding ? 'Add' : 'Edit'} ${mate.name}`, ops };
}

function compileRemoveMates(a: Assembly, base: string, cmd: Cmd<'removeMates'>): Compiled {
  const ids = new Set(cmd.mateIds);
  const gone = a.mates.filter((m) => ids.has(m.id));
  if (gone.length < ids.size || ids.size === 0) return err('That mate was not found');
  const ops = forgetOps(a, base, { ...a, mates: a.mates.filter((m) => !ids.has(m.id)) });
  const set = new SortedSet(`${base}/mates`, a.mates, ops, false);
  for (const id of ids) set.remove(id);
  const what = gone.length === 1 ? (gone[0] as Mate).name : `${gone.length} mates`;
  return { ok: true, label: `Delete ${what}`, ops };
}

/** Ops that set (or clear) the folder of members, which must all be of the folder's kind. */
function fileOps(
  a: Assembly,
  base: string,
  members: readonly Id[],
  folder: { id: Id; of: 'instances' | 'mates' } | null,
): JsonPatchOp[] | string {
  const ops: JsonPatchOp[] = [];
  for (const id of new Set(members)) {
    const of = (['instances', 'mates'] as const).find((k) => a[k].some((x) => x.id === id));
    if (!of) return `‘${id}’ is not in this assembly`;
    const k = a[of].findIndex((x) => x.id === id);
    const item = a[of][k] as Instance | Mate;
    if (folder && folder.of !== of) {
      return `‘${item.name}’ cannot go in a folder of ${folder.of === 'mates' ? 'mates' : 'components'}`;
    }
    const path = `${base}/${of}/${k}/folderId`;
    if (folder === null) {
      if (item.folderId !== undefined) ops.push({ op: 'remove', path });
    } else if (item.folderId !== folder.id) {
      ops.push({ op: item.folderId === undefined ? 'add' : 'replace', path, value: folder.id });
    }
  }
  return ops;
}

function compileFolder(
  doc: WrenDoc,
  a: Assembly,
  base: string,
  cmd: Cmd<
    'addAssemblyFolder' | 'renameAssemblyFolder' | 'removeAssemblyFolder' | 'fileInAssemblyFolder'
  >,
): Compiled {
  if (cmd.kind === 'addAssemblyFolder') {
    const c = newIdChecker(usedIds(doc));
    checkAssemblyFolder(c, cmd.folder, 'folder');
    const bad = firstProblem(c, 'Invalid folder');
    if (bad) return bad;
    const ops = fileOps(a, base, cmd.members, cmd.folder);
    if (typeof ops === 'string') return err(ops);
    new SortedSet(`${base}/folders`, a.folders, ops, true).add(structuredClone(cmd.folder));
    return { ok: true, label: `New folder ${cmd.folder.name}`, ops };
  }
  const folder = a.folders?.find((f) => f.id === cmd.folderId);
  if (!folder && cmd.folderId !== null) return err(`Folder ‘${cmd.folderId}’ was not found`);
  if (cmd.kind === 'fileInAssemblyFolder') {
    const ops = fileOps(a, base, cmd.members, folder ?? null);
    if (typeof ops === 'string') return err(ops);
    return { ok: true, label: folder ? `Move to ${folder.name}` : 'Take out of folder', ops };
  }
  if (!folder) return err('That folder was not found');
  const k = a.folders?.indexOf(folder) ?? 0;
  if (cmd.kind === 'renameAssemblyFolder') {
    if (cmd.name.trim() === '') return err('A folder needs a name');
    return {
      ok: true,
      label: `Rename folder ${folder.name} to ${cmd.name}`,
      ops:
        cmd.name === folder.name
          ? []
          : [{ op: 'replace', path: `${base}/folders/${k}/name`, value: cmd.name }],
    };
  }
  const members = [...a.instances, ...a.mates].filter((x) => x.folderId === folder.id);
  const ops = fileOps(
    a,
    base,
    members.map((x) => x.id),
    null,
  ) as JsonPatchOp[];
  new SortedSet(`${base}/folders`, a.folders, ops, true).remove(folder.id);
  return { ok: true, label: `Remove folder ${folder.name}`, ops };
}
