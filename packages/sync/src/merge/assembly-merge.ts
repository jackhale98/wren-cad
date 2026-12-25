// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * After the walk, a merged assembly is brought to normal form (`normalizeAssembly`) and the report
 * says what that took away and what needs attention now (M6, ADR-108). The merge itself is by id
 * (`tree.ts`); what one side needs and the other deleted (an instance's part, a mate's instance) is
 * kept and named here, never replaced.
 */

import type { Assembly, DiffSubject, Id, WrenDoc } from '@wren-cad/contracts';
import { assemblyProblems, normalizeAssembly } from '@wren-cad/document';
import type { DrawingSides } from './drawing-merge';
import { formatValue, listText } from './format';
import { subjectAt } from './labels';
import { isObj, type Segs } from './tree';

export interface AssemblyMergeNote {
  kind: /** Something neither side had to look at: "the part ‘Pin 2’ shows is not in this project". */
    | 'assemblyNeedsAttention'
    /** Overrides or explode steps of a component or mate the merge removed went with it. */
    | 'assemblySettingsRemoved'
    /** The folder is gone (or never held such things): its members are in none now. */
    | 'assemblyFolderLeft'
    /** The active configuration is gone: the assembly is on Default. */
    | 'activeConfigurationFallback';
  subject: DiffSubject;
  summary: string;
}

const nameIn = (lists: ({ id: Id; name: string }[] | undefined)[], id: unknown) =>
  lists.flatMap((l) => l ?? []).find((x) => x.id === id)?.name;

/**
 * One side's value of a field inside an assembly's item, where the value itself says nothing to a
 * reader (an id, a placement, a reference) or its absence means something. Undefined: the general
 * wording does.
 */
export function assemblyValueText(
  segs: Segs,
  value: unknown,
  docs: readonly WrenDoc[],
): string | undefined {
  const versions = docs.flatMap((d) => d.assemblies.filter((a) => a.id === segs[1]));
  const field = segs[segs.length - 1];
  if (field === 'activeConfigurationId' && segs.length === 3) {
    if (value === undefined) return 'Default';
    return nameIn(
      versions.map((a) => a.configurations),
      value,
    );
  }
  if (segs.length < 5) return undefined;
  switch (field) {
    case 'folderId':
      if (value === undefined) return 'no folder';
      return (
        nameIn(
          versions.map((a) => a.folders),
          value,
        ) ?? 'a removed folder'
      );
    case 'configurationId': {
      if (value === undefined || value === null) return 'Default';
      const sources = docs.flatMap((d) => [...d.parts, ...d.assemblies]);
      return (
        nameIn(
          sources.map((s) => s.configurations),
          value,
        ) ?? 'a removed configuration'
      );
    }
    case 'of': {
      if (!isObj(value)) return undefined;
      const id = value.partId ?? value.assemblyId;
      return (
        nameIn(
          docs.flatMap((d) => [d.parts, d.assemblies]),
          id,
        ) ?? 'something removed'
      );
    }
    case 'placement': {
      if (!isObj(value) || !Array.isArray(value.origin)) return undefined;
      return `at ${(value.origin as number[]).map((n) => formatValue(n)).join(', ')} mm`;
    }
    case 'a':
    case 'b': {
      const ref = isObj(value) && isObj(value.ref) ? value.ref : undefined;
      if (!ref || segs[2] !== 'mates') return undefined;
      const path = Array.isArray(ref.path) ? ref.path : [];
      if (path.length === 0) return 'the assembly’s origin';
      const on = nameIn(
        versions.map((a) => a.instances),
        path[0],
      );
      return `a ${ref.kind} of ${on ?? 'a removed component'}`;
    }
    default:
      return value === undefined ? 'not set' : undefined;
  }
}

/** Ids a configuration or an exploded view of `a` mentions. */
function mentioned(a: Assembly): Set<Id> {
  const ids = new Set<Id>();
  for (const c of a.configurations ?? []) {
    for (const id of [...Object.keys(c.instances ?? {}), ...Object.keys(c.mates ?? {})]) {
      ids.add(id);
    }
  }
  for (const v of a.explodedViews ?? []) {
    for (const s of v.steps) for (const id of s.instances) ids.add(id);
  }
  return ids;
}

export function finishAssemblies(
  doc: WrenDoc,
  sides: DrawingSides,
): { doc: WrenDoc; notes: AssemblyMergeNote[] } {
  const notes: AssemblyMergeNote[] = [];
  const all = [sides.ours, sides.theirs, sides.base];
  const assemblies = doc.assemblies.map((a) => {
    const next = normalizeAssembly(a);
    if (next === a) return a;
    const subject = subjectAt(['assemblies', a.id], [doc]);
    const nameOf = (id: Id): string => {
      const versions = all.flatMap((d) => d.assemblies.filter((x) => x.id === a.id));
      const items = versions.flatMap((v) => [...v.instances, ...v.mates]);
      return items.find((x) => x.id === id)?.name ?? 'a removed component';
    };
    const kept = mentioned(next);
    const lost = [...mentioned(a)].filter((id) => !kept.has(id)).map(nameOf);
    if (lost.length > 0) {
      const them = lost.length === 1 ? 'it' : 'them';
      notes.push({
        kind: 'assemblySettingsRemoved',
        subject,
        summary: `${a.name}: what configurations and exploded views said about ${listText(lost)} was removed with ${them}`,
      });
    }
    const filed = new Set(
      [...next.instances, ...next.mates].filter((x) => x.folderId !== undefined).map((x) => x.id),
    );
    const left = [...a.instances, ...a.mates].filter(
      (x) => x.folderId !== undefined && !filed.has(x.id),
    );
    if (left.length > 0) {
      const names = left.map((x) => x.name);
      notes.push({
        kind: 'assemblyFolderLeft',
        subject,
        summary: `${a.name}: ${listText(names)} ${left.length === 1 ? 'is' : 'are'} in no folder now, because the folder was removed`,
      });
    }
    if (a.activeConfigurationId !== undefined && next.activeConfigurationId === undefined) {
      notes.push({
        kind: 'activeConfigurationFallback',
        subject,
        summary: `${a.name} is on Default again: its active configuration was removed`,
      });
    }
    return next;
  });
  const out = assemblies.every((a, i) => a === doc.assemblies[i]) ? doc : { ...doc, assemblies };
  for (const a of out.assemblies) {
    const known = new Set(
      [sides.ours, sides.theirs].flatMap((s) => assemblyProblems(s, a.id).map(problemKey)),
    );
    for (const p of assemblyProblems(out, a.id)) {
      if (known.has(problemKey(p))) continue;
      const segs = p.mateId ? ['mates', p.mateId] : ['instances', p.instanceId ?? ''];
      notes.push({
        kind: 'assemblyNeedsAttention',
        subject: subjectAt(['assemblies', a.id, ...segs], [out]),
        summary: `${a.name}: ${p.message}`,
      });
    }
  }
  return { doc: out, notes };
}

const problemKey = (p: { kind: string; instanceId?: Id; mateId?: Id }): string =>
  `${p.kind}/${p.instanceId ?? ''}/${p.mateId ?? ''}`;
