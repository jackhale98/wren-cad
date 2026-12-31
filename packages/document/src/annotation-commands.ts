// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Compiles the M4 annotation commands (ADR-090). Each command is one undo step. Annotations live
 * on the part or the assembly, sorted by id; removing one also removes its placements and configuration overrides
 * in the same step, and never rebinds anything silently.
 */

import type {
  Annotation,
  AnnotationCommand,
  AnnotationOwner,
  Assembly,
  DatumCompartment,
  Id,
  JsonPatchOp,
  Part,
  RefPoint,
  WrenDoc,
} from '@wren-cad/contracts';
import {
  annotationProblems,
  annotationRefsProblem,
  describeAnnotation,
  REF_POINTS,
} from './annotations';
import { Checker } from './check';
import {
  type Compiled,
  err,
  firstProblem,
  newIdChecker,
  partIndex,
  plural,
  SortedSet,
  subjectOf,
} from './command-support';
import { configurationPruneOps } from './configurations';
import { checkPlacement, roundPlacement } from './drawings';
import { markupAnchorOps } from './markup-anchors';
import { diff } from './patch';

type Cmd<K extends AnnotationCommand['kind']> = Extract<AnnotationCommand, { kind: K }>;

/** The part or assembly whose annotations are edited, and where it is in the document. */
export interface Owner {
  item: Part | Assembly;
  index: number;
  base: string;
  /** Set when it is a part. */
  part?: Part;
}

export function ownerOf(doc: WrenDoc, of: AnnotationOwner): Owner | undefined {
  if (of.partId !== undefined) {
    const index = partIndex(doc, of.partId);
    const part = doc.parts[index];
    return part && { item: part, index, base: `/parts/${index}`, part };
  }
  const index = doc.assemblies.findIndex((a) => a.id === of.assemblyId);
  const item = doc.assemblies[index];
  return item && { item, index, base: `/assemblies/${index}` };
}

/** What an assembly's annotation measures is on a component, which each of its refs names. */
export function pathProblem(
  owner: Owner,
  a: Pick<Annotation, 'kind' | 'refs'>,
): string | undefined {
  const named = a.refs.filter((r) => r.path !== undefined && r.path.length > 0).length;
  if (owner.part) {
    return named > 0 ? 'A part’s annotation cannot refer to a component of an assembly' : undefined;
  }
  const loose = a.refs.some((r) => !r.path?.length);
  // A callout without a ref is of a feature of the part, wherever that is: here it has to say.
  if (a.kind === 'holeCallout' && a.refs.length === 0)
    return 'A hole callout has to name its component';
  return loose ? 'A reference in an assembly has to name its component' : undefined;
}

export function compileAnnotationCommand(
  doc: WrenDoc,
  cmd: AnnotationCommand,
  used: Set<string>,
): Compiled {
  const owner = ownerOf(doc, cmd);
  if (!owner) {
    return err(
      cmd.partId === undefined
        ? `Assembly ‘${cmd.assemblyId}’ was not found`
        : `Part ‘${cmd.partId}’ was not found`,
    );
  }
  switch (cmd.kind) {
    case 'addAnnotation':
      return compileAdd(doc, owner, cmd, used);
    case 'updateAnnotation':
      return compileUpdate(owner, cmd);
    case 'removeAnnotation':
      return compileRemove(doc, owner, cmd);
    case 'reattachAnnotation':
      return compileReattach(owner, cmd);
  }
}

function compileAdd(
  doc: WrenDoc,
  owner: Owner,
  cmd: Cmd<'addAnnotation'>,
  used: Set<string>,
): Compiled {
  const { item } = owner;
  const a = structuredClone(cmd.annotation);
  const taken = new Set(used);
  const c = newIdChecker(taken);
  const bad = annotationProblems(a);
  if (bad.length > 0) return err(`Invalid annotation: ${bad[0]}`);
  const astray = pathProblem(owner, a);
  if (astray) return err(astray);
  c.id(a.id, 'annotation.id');
  const origin = a.origin;
  if (origin.kind === 'drawing' && !doc.drawings.some((d) => d.id === origin.drawingId)) {
    return err(`Drawing ‘${origin.drawingId}’ was not found`);
  }
  const ops: JsonPatchOp[] = [];
  new SortedSet(`${owner.base}/annotations`, item.annotations, ops, true).add(a);
  if (cmd.place) {
    const di = doc.drawings.findIndex((d) => d.id === cmd.place?.drawingId);
    const d = doc.drawings[di];
    if (!d) return err(`Drawing ‘${cmd.place.drawingId}’ was not found`);
    if (subjectOf(doc, d.subject)?.id !== item.id) {
      return err(`That drawing shows a different ${owner.part ? 'part' : 'assembly'}`);
    }
    const p = roundPlacement(structuredClone(cmd.place.placement));
    checkPlacement(c, p, 'placement');
    if (p.annotationId !== a.id) return err('The placement must be of the new annotation');
    if (!d.views.some((v) => v.id === p.viewId)) return err(`View ‘${p.viewId}’ was not found`);
    const bad2 = firstProblem(c, 'Invalid placement');
    if (bad2) return bad2;
    new SortedSet(`/drawings/${di}/placements`, d.placements, ops, false).add(p);
  } else {
    const bad2 = firstProblem(c, 'Invalid annotation');
    if (bad2) return bad2;
  }
  return { ok: true, label: `Add ${describeAnnotation(a)}`, ops };
}

function compileUpdate(owner: Owner, cmd: Cmd<'updateAnnotation'>): Compiled {
  const { item } = owner;
  const k = (item.annotations ?? []).findIndex((a) => a.id === cmd.annotationId);
  const old = item.annotations?.[k];
  if (!old) return err(`Annotation ‘${cmd.annotationId}’ was not found`);
  if (cmd.annotation.id !== cmd.annotationId) return err('An annotation’s id cannot be changed');
  const bad = annotationProblems(cmd.annotation);
  if (bad.length > 0) return err(`Invalid annotation: ${bad[0]}`);
  const astray = pathProblem(owner, cmd.annotation);
  if (astray) return err(astray);
  return {
    ok: true,
    label: `Edit ${describeAnnotation(cmd.annotation)}`,
    ops: diff(old, cmd.annotation, `${owner.base}/annotations/${k}`),
  };
}

/**
 * Patch ops that remove annotations of a part or an assembly together with everything that hangs on them:
 * placements in every drawing (except `skipDrawingId`, which is being removed whole), markup
 * anchors to those placements, and configuration overrides. Frames bound to a removed datum keep
 * its letter as `{ label }`; a frame's or a datum's `appliesTo` that pointed at a removed dimension
 * stays (ADR-094). Both then show as needs attention, never as a silent rebinding.
 */
export function annotationRemovalOps(
  doc: WrenDoc,
  owner: Owner,
  ids: ReadonlySet<Id>,
  skipDrawingId?: Id,
): JsonPatchOp[] {
  const { item } = owner;
  const ops: JsonPatchOp[] = [];
  const annotations = new SortedSet(`${owner.base}/annotations`, item.annotations, ops, true);
  const letters = new Map<Id, string>();
  for (const a of item.annotations ?? []) {
    if (a.kind === 'datumFeature' && ids.has(a.id)) letters.set(a.id, a.label);
  }
  if (letters.size > 0) {
    for (const a of item.annotations ?? []) {
      if (ids.has(a.id) || a.kind !== 'geometricTolerance' || !a.datums) continue;
      let changed = false;
      const datums: DatumCompartment[] = a.datums.map((comp) => ({
        ...comp,
        datums: comp.datums.map((r) => {
          if ('datum' in r && letters.has(r.datum)) {
            changed = true;
            return { label: letters.get(r.datum) as string };
          }
          return r;
        }),
      }));
      if (changed) annotations.replace({ ...a, datums });
    }
  }
  doc.drawings.forEach((d, di) => {
    if (d.id === skipDrawingId) return;
    const gone = d.placements.filter((p) => ids.has(p.annotationId));
    if (gone.length === 0) return;
    const goneIds = new Set(gone.map((p) => p.id));
    ops.push(...markupAnchorOps(d, `/drawings/${di}`, { placementIds: goneIds }));
    const set = new SortedSet(`/drawings/${di}/placements`, d.placements, ops, false);
    for (const p of gone) set.remove(p.id);
  });
  for (const id of [...ids].sort()) annotations.remove(id);
  // Only a part's configurations override annotations.
  if (owner.part)
    ops.push(...configurationPruneOps(owner.part, owner.index, { annotationIds: ids }));
  return ops;
}

function compileRemove(doc: WrenDoc, owner: Owner, cmd: Cmd<'removeAnnotation'>): Compiled {
  const { item } = owner;
  const ids = new Set(cmd.annotationIds);
  if (ids.size === 0) return err('Choose at least one annotation to remove');
  for (const id of ids) {
    if (!item.annotations?.some((a) => a.id === id)) return err(`Annotation ‘${id}’ was not found`);
  }
  const first = item.annotations?.find((a) => ids.has(a.id)) as Annotation;
  return {
    ok: true,
    label:
      ids.size === 1
        ? `Delete ${describeAnnotation(first)}`
        : `Delete ${plural(ids.size, 'annotation', 'annotations')}`,
    ops: annotationRemovalOps(doc, owner, ids),
  };
}

function compileReattach(owner: Owner, cmd: Cmd<'reattachAnnotation'>): Compiled {
  const { item } = owner;
  const k = (item.annotations ?? []).findIndex((a) => a.id === cmd.annotationId);
  const old = item.annotations?.[k];
  if (!old) return err(`Annotation ‘${cmd.annotationId}’ was not found`);
  const c = new Checker();
  if (!Array.isArray(cmd.refs)) return err('The references must be a list');
  cmd.refs.forEach((r, i) => {
    if (typeof r?.name !== 'string' || r.name === '')
      c.err(`refs[${i}] must be an entity reference`);
  });
  if (cmd.at !== undefined) {
    if (!Array.isArray(cmd.at) || cmd.at.length > cmd.refs.length) {
      c.err('at must not be longer than refs');
    } else {
      cmd.at.forEach((p, i) => {
        if (!(REF_POINTS as readonly string[]).includes(p))
          c.err(`at[${i}] is not a point of an entity`);
      });
    }
  }
  const bad = firstProblem(c, 'Invalid reattach');
  if (bad) return bad;
  const next = { ...old, refs: structuredClone(cmd.refs) } as Annotation;
  const at: RefPoint[] | undefined = cmd.at ?? old.at?.slice(0, cmd.refs.length);
  if (at && at.length > 0) next.at = at;
  else delete next.at;
  const problem = annotationRefsProblem(next) ?? pathProblem(owner, next);
  if (problem) return err(problem);
  return {
    ok: true,
    label: `Reattach ${describeAnnotation(old)}`,
    ops: diff(old, next, `${owner.base}/annotations/${k}`),
  };
}
