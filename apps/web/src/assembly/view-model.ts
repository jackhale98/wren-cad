/** What the assembly's panels show, from the document and the session (no React). */

import type { Assembly, Id, Mate, WrenDoc } from '@wren-cad/contracts';
import { assemblyContains, instanceSource, lengthFactor, mateInstances } from '@wren-cad/document';
import type {
  AssemblyTreeInstance,
  AssemblyTreeMate,
  InsertSource,
  MateLink,
} from '@wren-cad/ui/assembly';
import type { AssemblySession } from './session';

const MATE_LABEL: Record<Mate['type'], string> = {
  fasten: 'Fasten',
  revolute: 'Revolute',
  slider: 'Slider',
  cylindrical: 'Cylindrical',
  planar: 'Planar',
  ball: 'Ball',
};
export const mateLabel = (m: Pick<Mate, 'type'>): string => MATE_LABEL[m.type];

/** What a position field shows: a bare number, which means `unit` in this document. */
export function lengthText(mm: number, unit: WrenDoc['units']['length']): string {
  const places = unit === 'mm' ? 1e4 : 1e5;
  return String(Math.round((mm / lengthFactor(unit)) * places) / places || 0);
}

/** "Bracket 1 · Pin 1"; a side on the assembly itself is "Origin". */
export function between(assembly: Assembly, mate: Mate): string {
  const side = (id: Id | undefined) =>
    id === undefined
      ? 'Origin'
      : (assembly.instances.find((i) => i.id === id)?.name ?? 'Deleted component');
  return `${side(mate.a.ref.path?.[0])} · ${side(mate.b.ref.path?.[0])}`;
}

export function treeInstances(session: AssemblySession, doc: WrenDoc): AssemblyTreeInstance[] {
  return (session.assembly?.instances ?? []).map((i) => {
    const source = instanceSource(doc, i.of)?.name;
    const { state, message } = session.status(i.id);
    return {
      id: i.id,
      name: i.name,
      kind: i.of.kind,
      state,
      // "Bracket 2" already says that it is a Bracket.
      ...(source && !i.name.startsWith(source) ? { source } : {}),
      ...(message ? { message } : {}),
      ...(i.fixed ? { fixed: true } : {}),
      ...(i.hidden ? { hidden: true } : {}),
      ...(i.suppressed ? { suppressed: true } : {}),
    };
  });
}

/** What a mate's row and panel say about it; a suppressed one asks for nothing. */
export function mateState(
  session: AssemblySession,
  mate: Mate,
): { state: 'ok' | 'attention' | 'pending'; message?: string } {
  if (mate.suppressed) return { state: 'ok' };
  const r = session.mateResult(mate.id);
  if (r.state === 'ok' || r.state === 'inactive') return { state: 'ok' };
  if (r.state === 'pending') return { state: 'pending' };
  return { state: 'attention', ...(r.reason ? { message: r.reason } : {}) };
}

export function treeMates(session: AssemblySession): AssemblyTreeMate[] {
  const { assembly } = session;
  return (assembly?.mates ?? []).map((m) => {
    const { state, message } = mateState(session, m);
    return {
      id: m.id,
      name: m.name,
      between: between(assembly as Assembly, m),
      state: state === 'attention' ? 'attention' : 'ok',
      ...(message ? { message } : {}),
      ...(m.suppressed ? { suppressed: true } : {}),
    };
  });
}

/** The mates that hold a component, for its panel. */
export function matesOf(session: AssemblySession, id: Id): MateLink[] {
  const { assembly } = session;
  return (assembly?.mates ?? [])
    .filter((m) => mateInstances(m).includes(id))
    .map((m) => ({
      id: m.id,
      name: m.name,
      between: between(assembly as Assembly, m),
      ...(mateState(session, m).state === 'attention' ? { attention: true } : {}),
    }));
}

export const attentionCount = (session: AssemblySession, doc: WrenDoc): number =>
  [...treeInstances(session, doc), ...treeMates(session)].filter((r) => r.state === 'attention')
    .length;

/** The project's parts, then its other assemblies; one that would contain itself says so. */
export function insertSources(doc: WrenDoc, assembly: Assembly): InsertSource[] {
  const count = (id: Id) =>
    assembly.instances.filter((i) => (i.of.kind === 'part' ? i.of.partId : i.of.assemblyId) === id)
      .length;
  return [
    ...doc.parts.map((p) => ({
      id: p.id,
      kind: 'part' as const,
      name: p.name,
      count: count(p.id),
    })),
    ...doc.assemblies
      .filter((a) => a.id !== assembly.id)
      .map((a) => ({
        id: a.id,
        kind: 'assembly' as const,
        name: a.name,
        count: count(a.id),
        ...(assemblyContains(doc, a.id, assembly.id)
          ? { unavailable: `It contains ${assembly.name}` }
          : {}),
      })),
  ];
}
