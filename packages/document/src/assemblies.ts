// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Assemblies in the document (M6, ADR-108): structure checks, what loading repairs, instance paths
 * and the problems to show. A reference to something that is gone never fails a load: the assembly
 * opens and `assemblyProblems` says what needs attention.
 */

import type {
  Assembly,
  AssemblyProblem,
  EntityRef,
  Frame,
  Id,
  Instance,
  InstanceSource,
  MateType,
  Part,
  WrenDoc,
} from '@wren-cad/contracts';
import { type Checker, isObj, isSortedById, type Obj, sortedById } from './check';
import { DRAWING_SUPPORT_MISSING, drawingSupport } from './drawing-hooks';
import { composeFrames, IDENTITY_FRAME, isRigidFrame } from './frames';

export const MATE_TYPES: readonly MateType[] = [
  'fasten',
  'revolute',
  'slider',
  'cylindrical',
  'planar',
  'ball',
];

const ENTITY_KINDS = ['face', 'edge', 'vertex', 'region', 'body'] as const;
const REF_POINTS = ['self', 'center', 'axis', 'start', 'end', 'mid', 'min', 'max'] as const;

// ---------------------------------------------------------------------------------------------
// Structure
// ---------------------------------------------------------------------------------------------

function checkFrame(c: Checker, v: unknown, at: string): void {
  if (!c.obj(v, at)) return;
  const ok = [
    c.vec3(v.origin, `${at}.origin`),
    c.vec3(v.z, `${at}.z`),
    c.vec3(v.x, `${at}.x`),
  ].every(Boolean);
  if (ok && !isRigidFrame(v as unknown as Frame)) {
    c.err(`${at}.z and ${at}.x must be unit vectors at right angles`);
  }
}

export function checkInstance(c: Checker, v: unknown, at: string): void {
  if (!c.obj(v, at)) return;
  c.id(v.id, `${at}.id`);
  c.str(v.name, `${at}.name`);
  if (c.obj(v.of, `${at}.of`) && c.oneOf(v.of.kind, `${at}.of.kind`, ['part', 'assembly'])) {
    const key = v.of.kind === 'part' ? 'partId' : 'assemblyId';
    c.nonEmpty(v.of[key], `${at}.of.${key}`);
  }
  checkFrame(c, v.placement, `${at}.placement`);
  for (const k of ['configurationId', 'folderId'] as const) {
    if (v[k] !== undefined) c.nonEmpty(v[k], `${at}.${k}`);
  }
  for (const k of ['fixed', 'suppressed', 'hidden'] as const) {
    if (v[k] !== undefined) c.bool(v[k], `${at}.${k}`);
  }
  if (v.color !== undefined) c.str(v.color, `${at}.color`);
}

function checkOffset(c: Checker, v: unknown, at: string): void {
  if (!c.obj(v, at)) return;
  for (const [k, x] of Object.entries(v)) {
    if (k !== 'distance' && k !== 'angle') c.err(`${at}.${k} is not an offset`);
    else c.str(x, `${at}.${k}`);
  }
}

function checkConnector(c: Checker, v: unknown, at: string): void {
  if (!c.obj(v, at)) return;
  if (v.at !== undefined) c.oneOf(v.at, `${at}.at`, REF_POINTS);
  if (!c.obj(v.ref, `${at}.ref`)) return;
  const { name, kind, path } = v.ref;
  c.oneOf(kind, `${at}.ref.kind`, ENTITY_KINDS);
  const named = c.nonEmpty(name, `${at}.ref.name`);
  if (path === undefined) {
    if (named && !name.startsWith('origin:')) {
      c.err(`${at}.ref needs the path of the instance ‘${name}’ belongs to`);
    }
  } else if (c.arr(path, `${at}.ref.path`)) {
    if (path.length === 0) c.err(`${at}.ref.path must not be empty`);
    path.forEach((id, i) => {
      c.nonEmpty(id, `${at}.ref.path[${i}]`);
    });
  }
}

export function checkMate(c: Checker, v: unknown, at: string): void {
  if (!c.obj(v, at)) return;
  c.id(v.id, `${at}.id`);
  c.str(v.name, `${at}.name`);
  c.oneOf(v.type, `${at}.type`, MATE_TYPES);
  checkConnector(c, v.a, `${at}.a`);
  checkConnector(c, v.b, `${at}.b`);
  for (const k of ['flip', 'suppressed'] as const) {
    if (v[k] !== undefined) c.bool(v[k], `${at}.${k}`);
  }
  if (v.offset !== undefined) checkOffset(c, v.offset, `${at}.offset`);
  if (v.folderId !== undefined) c.nonEmpty(v.folderId, `${at}.folderId`);
}

export function checkAssemblyFolder(c: Checker, v: unknown, at: string): void {
  if (!c.obj(v, at)) return;
  c.id(v.id, `${at}.id`);
  c.nonEmpty(v.name, `${at}.name`);
  c.oneOf(v.of, `${at}.of`, ['instances', 'mates']);
}

function checkProperties(c: Checker, v: unknown, at: string): void {
  if (!c.obj(v, at)) return;
  for (const [k, x] of Object.entries(v)) {
    if (k !== 'partNumber' && k !== 'description') c.err(`${at}.${k} is not a property`);
    else c.str(x, `${at}.${k}`);
  }
}

function checkConfiguration(c: Checker, v: unknown, at: string): void {
  if (!c.obj(v, at)) return;
  c.id(v.id, `${at}.id`);
  c.str(v.name, `${at}.name`);
  const overrides = (key: 'instances' | 'mates', check: (o: Obj, oa: string) => void): void => {
    if (v[key] === undefined || !c.obj(v[key], `${at}.${key}`)) return;
    for (const [id, o] of Object.entries(v[key])) {
      const oa = `${at}.${key}.${id}`;
      if (id === '') c.err(`${at}.${key} has an empty id`);
      if (!c.obj(o, oa)) continue;
      if (o.suppressed !== undefined) c.bool(o.suppressed, `${oa}.suppressed`);
      check(o, oa);
    }
  };
  overrides('instances', (o, oa) => {
    if (o.configurationId !== undefined && o.configurationId !== null) {
      c.nonEmpty(o.configurationId, `${oa}.configurationId`);
    }
  });
  overrides('mates', (o, oa) => {
    if (o.offset !== undefined) checkOffset(c, o.offset, `${oa}.offset`);
  });
  if (v.properties !== undefined) checkProperties(c, v.properties, `${at}.properties`);
}

export function checkExplodedView(c: Checker, v: unknown, at: string): void {
  if (!c.obj(v, at)) return;
  c.id(v.id, `${at}.id`);
  c.str(v.name, `${at}.name`);
  if (!c.arr(v.steps, `${at}.steps`)) return;
  v.steps.forEach((s, i) => {
    const sa = `${at}.steps[${i}]`;
    if (!c.obj(s, sa)) return;
    c.id(s.id, `${sa}.id`);
    if (c.arr(s.instances, `${sa}.instances`)) {
      s.instances.forEach((id, k) => {
        c.nonEmpty(id, `${sa}.instances[${k}]`);
      });
    }
    c.vec3(s.direction, `${sa}.direction`);
    c.str(s.distance, `${sa}.distance`);
  });
}

export function checkAssembly(c: Checker, v: unknown, at: string): void {
  if (!c.obj(v, at)) return;
  c.id(v.id, `${at}.id`);
  c.str(v.name, `${at}.name`);
  const each = (
    key: 'instances' | 'mates' | 'folders' | 'configurations' | 'explodedViews' | 'annotations',
    check: (c: Checker, x: unknown, xa: string) => void,
    required = false,
  ): void => {
    const list = v[key];
    if (list === undefined && !required) return;
    if (!c.arr(list, `${at}.${key}`)) return;
    list.forEach((x, i) => {
      check(c, x, `${at}.${key}[${i}]`);
    });
  };
  each('instances', checkInstance, true);
  each('mates', checkMate, true);
  each('folders', checkAssemblyFolder);
  each('configurations', checkConfiguration);
  each('explodedViews', checkExplodedView);
  each('annotations', (k, x, xa) => {
    const support = drawingSupport();
    if (support) support.checkAnnotation(k, x, xa);
    else k.err(DRAWING_SUPPORT_MISSING);
  });
  if (v.properties !== undefined) checkProperties(c, v.properties, `${at}.properties`);
  if (v.activeConfigurationId === undefined) return;
  const known = Array.isArray(v.configurations)
    ? v.configurations.some((x) => isObj(x) && x.id === v.activeConfigurationId)
    : false;
  if (!known) c.err(`${at}.activeConfigurationId is not one of the assembly’s configurations`);
}

// ---------------------------------------------------------------------------------------------
// Normal form
// ---------------------------------------------------------------------------------------------

const SETS = ['mates', 'folders', 'annotations'] as const;

/** The entries of a record whose id is in `live`; the same object when that is all of them. */
function only<T>(record: Record<Id, T>, live: ReadonlySet<Id>): Record<Id, T> {
  const all = Object.entries(record);
  const kept = all.filter(([id]) => live.has(id));
  return kept.length === all.length ? record : Object.fromEntries(kept);
}

/** Overrides and explode steps without the instances and mates the assembly no longer has. */
function pruned(a: Assembly): Pick<Assembly, 'configurations' | 'explodedViews'> {
  const instances = new Set(a.instances.map((i) => i.id));
  const mates = new Set(a.mates.map((m) => m.id));
  const configurations = a.configurations?.map((c) => {
    const next = { ...c };
    let same = true;
    for (const [k, live] of [
      ['instances', instances],
      ['mates', mates],
    ] as const) {
      const record = c[k];
      const kept = record && only<unknown>(record, live);
      if (kept === record) continue;
      same = false;
      if (Object.keys(kept ?? {}).length === 0) delete next[k];
      else Object.assign(next, { [k]: kept });
    }
    return same ? c : next;
  });
  const explodedViews = a.explodedViews?.map((v) => {
    if (v.steps.every((s) => s.instances.every((id) => instances.has(id)))) return v;
    const steps = v.steps.flatMap((s) => {
      const left = s.instances.filter((id) => instances.has(id));
      if (left.length === s.instances.length) return [s];
      return left.length === 0 ? [] : [{ ...s, instances: left }];
    });
    return { ...v, steps };
  });
  return {
    ...(configurations ? { configurations } : {}),
    ...(explodedViews ? { explodedViews } : {}),
  };
}

/**
 * An assembly in normal form: its sets sorted by id, no member in a folder that is not there (or
 * of the other kind), no override or explode step of an instance or mate that is gone, no active
 * configuration that is gone, no empty optional set. The same object when nothing changes.
 */
export function normalizeAssembly(a: Assembly): Assembly {
  const out: Assembly = { ...a };
  let changed = false;
  for (const k of SETS) {
    const list = a[k];
    if (list === undefined) continue;
    if (list.length === 0 && k !== 'mates') {
      delete out[k];
      changed = true;
    } else if (!isSortedById(list)) {
      Object.assign(out, { [k]: sortedById<{ id: string }>(list) });
      changed = true;
    }
  }
  const filed = <T extends { folderId?: Id }>(list: T[], of: 'instances' | 'mates'): T[] => {
    const ids = new Set((a.folders ?? []).filter((f) => f.of === of).map((f) => f.id));
    if (list.every((x) => x.folderId === undefined || ids.has(x.folderId))) return list;
    changed = true;
    return list.map((x) => {
      if (x.folderId === undefined || ids.has(x.folderId)) return x;
      const { folderId: _, ...rest } = x;
      return rest as T;
    });
  };
  out.instances = filed(out.instances, 'instances');
  out.mates = filed(out.mates, 'mates');
  const rest = pruned(a);
  for (const k of ['configurations', 'explodedViews'] as const) {
    if (rest[k] === undefined || rest[k]?.every((x, i) => x === a[k]?.[i])) continue;
    Object.assign(out, { [k]: rest[k] });
    changed = true;
  }
  if (
    a.activeConfigurationId !== undefined &&
    !a.configurations?.some((c) => c.id === a.activeConfigurationId)
  ) {
    delete out.activeConfigurationId;
    changed = true;
  }
  return changed ? out : a;
}

/** `normalizeAssembly` for every assembly whose structure is sound (the rest is reported). */
export function normalizeAssemblies<T extends { assemblies?: unknown }>(doc: T): T {
  if (!Array.isArray(doc.assemblies) || doc.assemblies.length === 0) return doc;
  const sound = (l: unknown): boolean =>
    l === undefined || (Array.isArray(l) && l.every((x) => isObj(x) && typeof x.id === 'string'));
  const soundSteps = (views: unknown): boolean =>
    sound(views) &&
    ((views ?? []) as Obj[]).every(
      (v) => sound(v.steps ?? null) && (v.steps as Obj[]).every((s) => Array.isArray(s.instances)),
    );
  const next = doc.assemblies.map((a: unknown) =>
    isObj(a) &&
    Array.isArray(a.instances) &&
    Array.isArray(a.mates) &&
    ['instances', 'configurations', ...SETS].every((k) => sound(a[k])) &&
    soundSteps(a.explodedViews)
      ? normalizeAssembly(a as unknown as Assembly)
      : a,
  );
  return next.every((a, i) => a === (doc.assemblies as unknown[])[i])
    ? doc
    : { ...doc, assemblies: next };
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export const findAssembly = (doc: Pick<WrenDoc, 'assemblies'>, id: Id): Assembly | undefined =>
  doc.assemblies.find((a) => a.id === id);

/** “Bracket 2”: `base` and the first number that is free. */
function numbered(base: string, taken: readonly { name: string }[]): string {
  const names = new Set(taken.map((x) => x.name));
  for (let n = 1; ; n++) if (!names.has(`${base} ${n}`)) return `${base} ${n}`;
}

export const nextAssemblyName = (doc: Pick<WrenDoc, 'assemblies'>): string =>
  numbered('Assembly', doc.assemblies);
/** `base`: the name of the part or assembly it shows. */
export const nextInstanceName = (a: Pick<Assembly, 'instances'>, base: string): string =>
  numbered(base, a.instances);
export const nextMateName = (a: Pick<Assembly, 'mates'>, type: MateType): string =>
  numbered(`${type[0]?.toUpperCase()}${type.slice(1)}`, a.mates);
export const nextExplodedViewName = (a: Pick<Assembly, 'explodedViews'>): string =>
  numbered('Exploded', a.explodedViews ?? []);

/** The part or assembly an instance is a copy of, if it is in the project. */
export function instanceSource(
  doc: Pick<WrenDoc, 'parts' | 'assemblies'>,
  of: InstanceSource,
): Part | Assembly | undefined {
  return of.kind === 'part'
    ? doc.parts.find((p) => p.id === of.partId)
    : findAssembly(doc, of.assemblyId);
}

/** Does `assemblyId` contain `target`, at any depth, or is it `target`? Ends on cyclic documents. */
export function assemblyContains(
  doc: Pick<WrenDoc, 'assemblies'>,
  assemblyId: Id,
  target: Id,
): boolean {
  const seen = new Set<Id>();
  const queue = [assemblyId];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const i of findAssembly(doc, id)?.instances ?? []) {
      if (i.of.kind === 'assembly') queue.push(i.of.assemblyId);
    }
  }
  return false;
}

/** Names of the assemblies that hold an instance of this part or assembly. */
export function assembliesUsing(doc: WrenDoc, of: InstanceSource): string[] {
  const same = (x: InstanceSource): boolean =>
    x.kind === 'part'
      ? of.kind === 'part' && x.partId === of.partId
      : of.kind === 'assembly' && x.assemblyId === of.assemblyId;
  return doc.assemblies.filter((a) => a.instances.some((i) => same(i.of))).map((a) => a.name);
}

/** What an instance path leads to: the innermost instance and where it is in the assembly. */
export interface PathTarget {
  instance: Instance;
  source: Part | Assembly;
  /** The innermost instance's frame in the outermost assembly's coordinates. */
  frame: Frame;
}

export type PathResult = { ok: true; value: PathTarget } | { ok: false; reason: string };

/**
 * Walks an instance path (`EntityRef.path`) with the stored placements. A path that does not lead
 * all the way is an answer with a reason, never the nearest thing that exists.
 */
export function resolveInstancePath(
  doc: Pick<WrenDoc, 'parts' | 'assemblies'>,
  assemblyId: Id,
  path: readonly Id[],
): PathResult {
  let node: Part | Assembly | undefined = findAssembly(doc, assemblyId);
  let frame = IDENTITY_FRAME;
  let instance: Instance | undefined;
  for (const id of path) {
    const list: Instance[] | undefined =
      node && 'instances' in node ? (node as Assembly).instances : undefined;
    const next = list?.find((i) => i.id === id);
    if (!next) return { ok: false, reason: 'The component it was on is no longer there' };
    instance = next;
    frame = composeFrames(frame, next.placement);
    node = instanceSource(doc, next.of);
    if (!node) return { ok: false, reason: `What ‘${next.name}’ shows is not in this project` };
  }
  if (!instance || !node) return { ok: false, reason: 'No component is named' };
  return { ok: true, value: { instance, source: node, frame } };
}

/** The instances of this assembly itself that a mate holds: the first step of each ref's path. */
export const mateInstances = (m: { a: { ref: EntityRef }; b: { ref: EntityRef } }): Id[] =>
  [m.a.ref.path?.[0], m.b.ref.path?.[0]].filter((x): x is Id => x !== undefined);

/** What needs attention in one assembly, in tree order. Geometry is not looked at. */
export function assemblyProblems(doc: WrenDoc, assemblyId: Id): AssemblyProblem[] {
  const a = findAssembly(doc, assemblyId);
  if (!a) return [];
  const out: AssemblyProblem[] = [];
  for (const i of a.instances) {
    const source = instanceSource(doc, i.of);
    if (!source) {
      out.push({
        kind: 'sourceMissing',
        instanceId: i.id,
        message: `The ${i.of.kind} ‘${i.name}’ shows is not in this project`,
      });
      continue;
    }
    if (i.of.kind === 'assembly' && assemblyContains(doc, i.of.assemblyId, a.id)) {
      out.push({
        kind: 'cycle',
        instanceId: i.id,
        message: `‘${i.name}’ contains ‘${a.name}’, so it cannot be inside it`,
      });
    }
    if (
      i.configurationId !== undefined &&
      !source.configurations?.some((c) => c.id === i.configurationId)
    ) {
      out.push({
        kind: 'configurationMissing',
        instanceId: i.id,
        message: `The configuration ‘${i.name}’ uses was deleted from ‘${source.name}’`,
      });
    }
  }
  for (const m of a.mates) {
    const broken = [m.a, m.b].flatMap((k) => {
      if (k.ref.path === undefined) return [];
      const r = resolveInstancePath(doc, a.id, k.ref.path);
      return r.ok ? [] : [r.reason];
    })[0];
    if (broken !== undefined) {
      out.push({ kind: 'instanceMissing', mateId: m.id, message: `${m.name}: ${broken}` });
      continue;
    }
    const [x, y] = [m.a.ref.path?.[0], m.b.ref.path?.[0]];
    if (x === y) {
      const message = x === undefined ? 'no component' : 'the same component';
      out.push({
        kind: 'sameInstance',
        mateId: m.id,
        message: `${m.name}: both sides are on ${message}, so it holds nothing`,
      });
    }
  }
  return out;
}
