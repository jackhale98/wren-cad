/** What the assembly's panels show, from the document and the session (no React). */

import type { Assembly, Id, Mate, WrenDoc } from '@wren-cad/contracts';
import {
  assemblyContains,
  type InstanceFreedom,
  instanceSource,
  lengthFactor,
  type MateResult,
  mateInstances,
  mateUses,
} from '@wren-cad/document';
import type { AttentionSentence } from '@wren-cad/ui';
import type {
  AssemblyMassProps,
  AssemblyTreeInstance,
  AssemblyTreeMate,
  ExplodePanelProps,
  InsertSource,
  MateLink,
  PartsListItem,
} from '@wren-cad/ui/assembly';
import { directionOf } from './explode';
import type { AssemblyWeight } from './mass';
import { names } from './mate-words';
import type { AssemblySession } from './session';

/** What a position field shows: a bare number, which means `unit` in this document. */
export function lengthText(mm: number, unit: WrenDoc['units']['length']): string {
  const places = unit === 'mm' ? 1e4 : 1e5;
  return String(Math.round((mm / lengthFactor(unit)) * places) / places || 0);
}

/** Radians as what an angle field shows: degrees, a bare number, above −180 up to 180. */
export function angleText(rad: number): string {
  const deg = Math.round(((rad * 180) / Math.PI) * 100) / 100;
  return String(deg === -180 ? 180 : deg || 0);
}

/** "Can turn about 1 axis and slide in 2 directions"; null for what is held or fixed. */
export function freedomText({ turns, slides, floating }: InstanceFreedom): string | null {
  if (floating) return 'Free to move';
  const turn = turns === 3 ? 'turn any way' : turns > 0 ? `turn about ${axes(turns)}` : '';
  const slide = slides === 3 ? 'move any way' : slides > 0 ? `slide in ${directions(slides)}` : '';
  const can = [turn, slide].filter(Boolean).join(' and ');
  return can === '' ? null : `Can ${can}`;
}
const axes = (n: number) => (n === 1 ? '1 axis' : `${n} axes`);
const directions = (n: number) => (n === 1 ? '1 direction' : `${n} directions`);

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
    const free = i.fixed ? null : session.solved.freedomOf(i.id);
    const loose = free && freedomText(free);
    return {
      id: i.id,
      name: i.name,
      kind: i.of.kind,
      state,
      ...(loose ? { loose } : {}),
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
): { state: 'ok' | 'attention' | 'pending'; message?: string; cause?: AttentionSentence } {
  if (mate.suppressed) return { state: 'ok' };
  const r = session.mateResult(mate.id);
  if (r.state === 'ok' || r.state === 'inactive') return { state: 'ok' };
  if (r.state === 'pending') return { state: 'pending' };
  const cause = session.whyLost(r);
  if (cause) return { state: 'attention', message: cause.text, cause };
  return { state: 'attention', ...(r.reason ? { message: whatIsWrong(session, r) } : {}) };
}

/** "… not where this mate would put them (5 mm off). It disagrees with Slider 1." */
function whatIsWrong(session: AssemblySession, r: MateResult): string {
  const { distance = 0, angle = 0 } = r.apart ?? {};
  const unit = session.units;
  const mm = Math.round((distance / lengthFactor(unit)) * 1000) / 1000;
  const deg = Math.round(((angle * 180) / Math.PI) * 100) / 100;
  const off = mm > 0 ? ` (${mm} ${unit} off)` : deg > 0 ? ` (${deg}° off)` : '';
  const others = mateNames(session, r.with ?? []);
  return `${r.reason}${off}${others ? `. It disagrees with ${others}` : ''}`;
}

const mateNames = (session: AssemblySession, ids: readonly Id[]): string =>
  names(ids.flatMap((id) => session.mate(id)?.name ?? []));

/** Of a mate that holds: that others already do all of it. */
export function mateNote(session: AssemblySession, mate: Mate): string | null {
  const by = mateNames(session, session.solved.impliedBy(mate.id));
  return by === ''
    ? null
    : `It adds nothing: ${by} already ${by.includes(' and ') ? 'hold' : 'holds'} all of this.`;
}

/** The values of a mate its type has, and where it is now on what the type leaves free. */
export function mateValues(session: AssemblySession, mate: Mate) {
  const uses = mateUses(mate.type);
  const now = session.solved.measure(mate.id);
  return {
    ...(uses.flip ? { flip: mate.flip === true } : {}),
    ...(uses.distance ? { distance: mate.offset?.distance ?? '' } : {}),
    ...(uses.angle ? { angle: mate.offset?.angle ?? '' } : {}),
    free: {
      ...(now.distance === undefined ? {} : { distance: lengthText(now.distance, session.units) }),
      ...(now.angle === undefined ? {} : { angle: angleText(now.angle) }),
    },
  };
}

export function treeMates(session: AssemblySession): AssemblyTreeMate[] {
  const { assembly } = session;
  return (assembly?.mates ?? []).map((m) => {
    const { state, message } = mateState(session, m);
    return {
      id: m.id,
      name: m.name,
      type: m.type,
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
      type: m.type,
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

/** For the panels; nothing for what has no solid at all. */
export function massProps(w: AssemblyWeight): { mass?: AssemblyMassProps } {
  if (!w.mass && !w.pending && w.unknown.length === 0) return {};
  const { mass, ...rest } = w;
  return { mass: { ...rest, ...(mass ? { total: mass } : {}) } };
}

export function partsListItems(session: AssemblySession): PartsListItem[] {
  return session.partsRows().map((r) => {
    const mass = session.massOfRow(r);
    return {
      id: r.id,
      item: r.item,
      quantity: r.quantity,
      name: r.configuration ? `${r.name} (${r.configuration})` : r.name,
      // A number made from the names says nothing new; the file has it.
      details: [r.generated ? undefined : r.partNumber, r.description, r.material].filter(
        (x) => x !== undefined,
      ),
      ...(mass === undefined ? {} : { mass }),
      ...(r.missing ? { missing: true } : {}),
    };
  });
}

export function explodeSteps(session: AssemblySession): ExplodePanelProps['steps'] {
  const { exploded } = session;
  const { selected } = session.view.get();
  const { failed } = exploded;
  return (exploded.view?.steps ?? []).map((s) => {
    const error = failed.get(s.id);
    return {
      id: s.id,
      label: session.namesOf(s.instances),
      direction: directionOf(s.direction),
      distance: s.distance,
      ...(error ? { error } : {}),
      selected:
        selected.length === s.instances.length && s.instances.every((id) => selected.includes(id)),
    };
  });
}
