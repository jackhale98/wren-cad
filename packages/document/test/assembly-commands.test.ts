// SPDX-License-Identifier: GPL-3.0-or-later
import type { Assembly, AssemblyCommand, Command, Mate, WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { assemblyProblems, compileCommand, createDocumentStore, validateDoc } from '../src';
import { ASM, at, id, instance, ref, req, sampleDoc } from './fixtures';

const inAsm = ASM.asm;
const asmOf = (doc: WrenDoc, aid = ASM.asm): Assembly =>
  req(doc.assemblies.find((a) => a.id === aid));

/**
 * Applies one command to `sampleDoc()` (or `start`) and requires what every command owes: a valid
 * document, and undo and redo that land on the exact states.
 */
function run(cmd: Command, start: WrenDoc = sampleDoc()): { doc: WrenDoc; label: string } {
  const store = createDocumentStore(start);
  const before = store.getDoc();
  const r = store.apply(cmd);
  expect(r.ok, r.ok ? '' : r.error).toBe(true);
  const doc = store.getDoc();
  expect(validateDoc(doc)).toEqual([]);
  const label = store.history().past.at(-1)?.label ?? '';
  if (doc !== before) {
    expect(store.undo()).toBe(true);
    expect(store.getDoc()).toEqual(before);
    expect(store.redo()).toBe(true);
    expect(store.getDoc()).toEqual(doc);
  }
  return { doc, label };
}

function refusal(cmd: Command, start: WrenDoc = sampleDoc()): string {
  const c = compileCommand(start, cmd);
  return c.ok ? 'accepted' : c.error;
}

const mate = (n: number, over: Partial<Mate> = {}): Mate => ({
  id: id(n),
  name: `Mate ${n}`,
  type: 'slider',
  a: { ref: { ...ref('F40:top'), path: [ASM.block] } },
  b: { ref: { ...ref('F12:top'), path: [ASM.base] } },
  ...over,
});

describe('assemblies', () => {
  const empty: Assembly = { id: id(700), name: 'New', instances: [], mates: [] };

  it('adds one, in normal form', () => {
    const made: Assembly = {
      ...empty,
      instances: [{ ...instance(id(701), 'Block 1', id(4)), folderId: 'gone' }],
      mates: [mate(703), mate(702)],
      folders: [],
    };
    const { doc, label } = run({ kind: 'addAssembly', assembly: made });
    expect(label).toBe('Add New');
    const a = asmOf(doc, id(700));
    expect(a.mates.map((m) => m.id)).toEqual([id(702), id(703)]);
    expect(a.instances[0]).not.toHaveProperty('folderId');
    expect(a).not.toHaveProperty('folders');
  });

  it('refuses a taken id, no name, and content the project does not have', () => {
    const add = (assembly: Assembly) => refusal({ kind: 'addAssembly', assembly });
    expect(add({ ...empty, id: ASM.sub })).toMatch(/already in use/);
    expect(add({ ...empty, name: ' ' })).toMatch(/needs a name/);
    expect(add({ ...empty, instances: [instance(id(701), 'X', 'gone')] })).toMatch(
      /not in this project/,
    );
    const itself = { ...instance(id(701), 'X', ''), of: { kind: 'assembly', assemblyId: id(700) } };
    expect(add({ ...empty, instances: [itself] as Assembly['instances'] })).not.toBe('accepted');
  });

  it('renames and removes; one that is used stays', () => {
    const r = run({ kind: 'renameAssembly', assemblyId: inAsm, name: 'Gearbox' });
    expect(asmOf(r.doc).name).toBe('Gearbox');
    expect(refusal({ kind: 'renameAssembly', assemblyId: inAsm, name: '' })).toMatch(/name/);
    const gone = run({ kind: 'removeAssembly', assemblyId: inAsm }).doc;
    expect(gone.assemblies.map((a) => a.id)).toEqual([ASM.sub]);
    expect(refusal({ kind: 'removeAssembly', assemblyId: ASM.sub })).toBe(
      '‘Pair’ is used by ‘Asm’',
    );
    expect(refusal({ kind: 'removeAssembly', assemblyId: 'gone' })).toMatch(/not found/);
  });
});

describe('removePart', () => {
  it('refuses while something shows the part, naming what', () => {
    expect(refusal({ kind: 'removePart', partId: id(4) })).toMatch(/used by ‘Asm’, ‘Pair’/);
    const doc = { ...sampleDoc(), assemblies: [] };
    expect(refusal({ kind: 'removePart', partId: id(3) }, doc)).toMatch(/used by ‘/); // a drawing
    expect(refusal({ kind: 'removePart', partId: 'gone' })).toMatch(/not found/);
  });

  it('removes an unused part, but not the last', () => {
    const doc = { ...sampleDoc(), assemblies: [], drawings: [] };
    const next = run({ kind: 'removePart', partId: id(4) }, doc).doc;
    expect(next.parts.map((p) => p.id)).toEqual([id(3)]);
    expect(refusal({ kind: 'removePart', partId: id(3) }, next)).toMatch(/at least one part/);
  });
});

describe('instances', () => {
  const add = (over: Partial<Extract<AssemblyCommand, { kind: 'addInstances' }>> = {}) =>
    ({
      kind: 'addInstances',
      assemblyId: inAsm,
      instances: [instance(id(700), 'Block 2', id(4)), instance(id(701), 'Block 3', id(4))],
      ...over,
    }) satisfies AssemblyCommand;

  it('go in at the end or where asked, in order', () => {
    const end = run(add());
    expect(end.label).toBe('Insert 2 components');
    expect(
      asmOf(end.doc)
        .instances.map((i) => i.id)
        .slice(-2),
    ).toEqual([id(700), id(701)]);
    const at1 = asmOf(run(add({ index: 1 })).doc).instances.map((i) => i.id);
    expect(at1.slice(0, 4)).toEqual([ASM.base, id(700), id(701), ASM.block]);
    expect(refusal(add({ index: 9 }))).toMatch(/position 9/);
    expect(refusal(add({ instances: [] }))).toMatch(/nothing/);
  });

  it('refuse a circle at any depth, and what the project does not have', () => {
    const of = (assemblyId: string) => ({ kind: 'assembly' as const, assemblyId });
    const put = (assemblyId: string, source: string) =>
      refusal({
        kind: 'addInstances',
        assemblyId,
        instances: [{ ...instance(id(700), 'X', ''), of: of(source) }],
      });
    expect(put(ASM.sub, ASM.sub)).toBe('‘Pair’ cannot contain itself');
    expect(put(ASM.sub, ASM.asm)).toBe('‘Asm’ contains ‘Pair’, so it cannot go inside it');
    expect(put(ASM.asm, ASM.sub)).toBe('accepted');
    expect(put(ASM.asm, 'gone')).toMatch(/not in this project/);
    const configured = { ...instance(id(700), 'X', id(4)), configurationId: 'gone' };
    expect(refusal(add({ instances: [configured] }))).toMatch(/no such configuration/);
  });

  it('are stored with an exact placement', () => {
    const skewed = {
      ...instance(id(700), 'X', id(4)),
      placement: { ...at(), z: [0, 0, 1.0000001] },
    };
    const doc = run(add({ instances: [skewed] as never })).doc;
    expect(asmOf(doc).instances.at(-1)?.placement).toEqual(at());
    const flat = { ...skewed, placement: { ...at(), z: [1, 0, 0] } };
    expect(refusal(add({ instances: [flat] as never }))).toMatch(/no usable placement/);
    expect(refusal(add({ instances: [{ ...skewed, placement: undefined }] as never }))).toMatch(
      /no usable placement/,
    );
  });

  it('are edited whole; the patch holds only what changed', () => {
    const doc = sampleDoc();
    const block = req(asmOf(doc).instances[1]);
    const cmd: Command = {
      kind: 'updateInstances',
      assemblyId: inAsm,
      instances: [{ ...block, hidden: true }],
    };
    expect(compileCommand(doc, cmd)).toMatchObject({
      ok: true,
      label: 'Edit Block 1',
      ops: [{ op: 'add', path: '/assemblies/0/instances/1/hidden', value: true }],
    });
    run(cmd);
    const lost = { ...block, folderId: ASM.joints };
    expect(refusal({ ...cmd, instances: [lost] })).toMatch(/folder of ‘Block 1’/);
  });

  it('can be renamed while their part is missing, but not pointed at another missing one', () => {
    const doc = sampleDoc();
    doc.parts.pop();
    const block = req(asmOf(doc).instances[1]);
    const edit = (i: typeof block): Command => ({
      kind: 'updateInstances',
      assemblyId: inAsm,
      instances: [i],
    });
    expect(asmOf(run(edit({ ...block, name: 'Lost' }), doc).doc).instances[1]?.name).toBe('Lost');
    const other = { kind: 'part' as const, partId: 'x' };
    expect(refusal(edit({ ...block, of: other }), doc)).toMatch(/not in this project/);
  });

  it('take their mates, overrides and explode steps with them', () => {
    const { doc, label } = run({
      kind: 'removeInstances',
      assemblyId: inAsm,
      instanceIds: [ASM.block],
    });
    expect(label).toBe('Delete Block 1 and 1 mate');
    const a = asmOf(doc);
    expect(a.mates.map((m) => m.id)).toEqual([ASM.hinge]);
    expect(a.configurations).toEqual([
      { id: ASM.config, name: 'Short', properties: { partNumber: 'A-1S' } },
    ]);
    expect(a.explodedViews?.[0]?.steps[0]?.instances).toEqual([ASM.pair]);
    expect(assemblyProblems(doc, inAsm)).toEqual([]);
    const all = run({
      kind: 'removeInstances',
      assemblyId: inAsm,
      instanceIds: [ASM.pair, ASM.block, ASM.base],
    });
    expect(all.label).toBe('Delete 3 components and 2 mates');
    expect(asmOf(all.doc)).toMatchObject({ instances: [], mates: [] });
    expect(asmOf(all.doc).explodedViews?.[0]?.steps).toEqual([]);
  });

  it('removed from a sub-assembly leave the parent mate, which then needs attention', () => {
    const { doc } = run({
      kind: 'removeInstances',
      assemblyId: ASM.sub,
      instanceIds: [ASM.subB],
    });
    expect(asmOf(doc).mates).toHaveLength(2);
    expect(assemblyProblems(doc, inAsm)).toEqual([
      expect.objectContaining({ kind: 'instanceMissing', mateId: ASM.hinge }),
    ]);
  });

  it('move in the tree', () => {
    const move = (toIndex: number): Command => ({
      kind: 'moveInstance',
      assemblyId: inAsm,
      instanceId: ASM.base,
      toIndex,
    });
    expect(asmOf(run(move(2)).doc).instances.map((i) => i.id)).toEqual([
      ASM.block,
      ASM.pair,
      ASM.base,
    ]);
    expect(run(move(0)).label).toBe(''); // nothing to do: no undo step
    expect(refusal(move(3))).toMatch(/position 3/);
  });

  it('a drag is one undo step, and one that ends where it began is none', () => {
    const store = createDocumentStore(sampleDoc());
    const before = store.getDoc();
    const drag = (x: number) =>
      store.apply(
        { kind: 'placeInstances', assemblyId: inAsm, poses: { [ASM.block]: at(x) } },
        { coalesceKey: 'drag' },
      );
    for (const x of [51, 52, 53]) expect(drag(x).ok).toBe(true);
    store.commit();
    expect(asmOf(store.getDoc()).instances[1]?.placement).toEqual(at(53));
    expect(store.history().past.map((h) => h.label)).toEqual(['Move Block 1']);
    expect(store.undo()).toBe(true);
    expect(store.getDoc()).toEqual(before);
    drag(50);
    expect(store.history().past).toEqual([]);
    expect(refusal({ kind: 'placeInstances', assemblyId: inAsm, poses: { gone: at() } })).toMatch(
      /not found/,
    );
  });
});

describe('mates', () => {
  it('go in sorted by id, with the placements they solved to, as one step', () => {
    const { doc, label } = run({
      kind: 'addMate',
      assemblyId: inAsm,
      mate: mate(605),
      poses: { [ASM.block]: at(0, 0, 10) },
    });
    expect(label).toBe('Add Mate 605');
    expect(asmOf(doc).mates.map((m) => m.id)).toEqual([id(605), ASM.mate, ASM.hinge]);
    expect(asmOf(doc).instances[1]?.placement).toEqual(at(0, 0, 10));
  });

  it('are replaced whole and refused when malformed', () => {
    const doc = sampleDoc();
    const old = req(asmOf(doc).mates[0]);
    const { flip: _, ...rest } = old;
    const next = run({ kind: 'updateMate', assemblyId: inAsm, mate: rest }).doc;
    expect(asmOf(next).mates[0]).toEqual(rest);
    const update = (m: Mate) => refusal({ kind: 'updateMate', assemblyId: inAsm, mate: m });
    expect(update(mate(999))).toMatch(/not found/);
    expect(update({ ...old, type: 'gear' as never })).toMatch(/type/);
    expect(update({ ...old, folderId: ASM.things })).toMatch(/folder of ‘Fasten 1’/);
    expect(refusal({ kind: 'addMate', assemblyId: inAsm, mate: { ...old } })).toMatch(/in use/);
  });

  it('removed ones leave the configurations too', () => {
    const { doc, label } = run({ kind: 'removeMates', assemblyId: inAsm, mateIds: [ASM.mate] });
    expect(label).toBe('Delete Fasten 1');
    expect(asmOf(doc).configurations?.[0]).not.toHaveProperty('mates');
    expect(asmOf(doc).configurations?.[0]).toHaveProperty('instances');
    expect(refusal({ kind: 'removeMates', assemblyId: inAsm, mateIds: ['gone'] })).toMatch(
      /not found/,
    );
  });

  it('follow a parameter rename', () => {
    const paramId = id(1);
    const doc = run({ kind: 'updateParam', paramId, name: 'span' }).doc;
    expect(asmOf(doc).mates[0]?.offset?.distance).toBe('span / 4');
  });
});

describe('folders', () => {
  const folderOf = (doc: WrenDoc) =>
    Object.fromEntries(
      [...asmOf(doc).instances, ...asmOf(doc).mates].map((x) => [x.name, x.folderId]),
    );

  it('are made with members, renamed, and dissolved without losing any', () => {
    const made = run({
      kind: 'addAssemblyFolder',
      assemblyId: inAsm,
      folder: { id: id(629), name: 'Frame', of: 'instances' },
      members: [ASM.base, ASM.block],
    }).doc;
    expect(asmOf(made).folders?.map((f) => f.id)).toEqual([id(629), ASM.things, ASM.joints]);
    expect(folderOf(made)).toMatchObject({ 'Bracket 1': id(629), 'Block 1': id(629) });
    const renamed = run({
      kind: 'renameAssemblyFolder',
      assemblyId: inAsm,
      folderId: ASM.joints,
      name: 'Mates',
    }).doc;
    expect(asmOf(renamed).folders?.[1]?.name).toBe('Mates');
    const gone = run({ kind: 'removeAssemblyFolder', assemblyId: inAsm, folderId: ASM.joints }).doc;
    expect(folderOf(gone)['Fasten 1']).toBeUndefined();
    expect(asmOf(gone).mates).toHaveLength(2);
  });

  it('hold one kind of thing', () => {
    const file = (members: string[], folderId: string | null): Command => ({
      kind: 'fileInAssemblyFolder',
      assemblyId: inAsm,
      members,
      folderId,
    });
    expect(folderOf(run(file([ASM.hinge], ASM.joints)).doc)['Revolute 1']).toBe(ASM.joints);
    expect(folderOf(run(file([ASM.mate, ASM.block], null)).doc)).toEqual({
      'Bracket 1': undefined,
      'Block 1': undefined,
      'Pair 1': undefined,
      'Fasten 1': undefined,
      'Revolute 1': undefined,
    });
    expect(refusal(file([ASM.hinge], ASM.things))).toMatch(/folder of components/);
    expect(refusal(file(['gone'], ASM.things))).toMatch(/not in this assembly/);
    expect(refusal(file([ASM.mate], 'gone'))).toMatch(/not found/);
  });
});
