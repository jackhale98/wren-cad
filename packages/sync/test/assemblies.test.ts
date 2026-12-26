// SPDX-License-Identifier: GPL-3.0-or-later
/** M6 (ADR-108): merging, comparing and naming what is in assemblies. */

import type { MergeResult, WrenDoc } from '@wren-cad/contracts';
import { canonicalJson } from '@wren-cad/document';
import { describe, expect, it } from 'vitest';
import { conflictSummary, docDiffer, docMerger, mergeNotes, subjectAt } from '../src';
import {
  ASM,
  asm,
  assemblyDoc,
  at,
  CONFIG,
  edit,
  editInstance,
  editMate,
  FOLDER,
  I_BRACKET,
  I_PIN,
  I_PIN2,
  instance,
  M_ONE,
  M_TWO,
  mate,
  SUB,
} from './support/assemblies';
import { apply, id, PIN, problems, ref } from './support/fixtures';

const merge = (b: WrenDoc, o: WrenDoc, t: WrenDoc): MergeResult => {
  const r = docMerger.merge(b, o, t);
  expect(problems(r.doc)).toEqual([]);
  return r;
};
/** Merged both ways round, without a conflict, to the same document. */
const clean = (b: WrenDoc, x: WrenDoc, y: WrenDoc): MergeResult => {
  const [r, s] = [merge(b, x, y), merge(b, y, x)];
  expect(r.conflicts).toEqual([]);
  expect(s.conflicts).toEqual([]);
  expect(canonicalJson(s.doc)).toBe(canonicalJson(r.doc));
  return r;
};
const names = (xs: { name: string }[]) => xs.map((x) => x.name);
const notes = (r: MergeResult) => mergeNotes(r).map((n) => n.summary);

describe('merging assemblies', () => {
  const base = assemblyDoc();

  it('a component added here and a mate added there', () => {
    const ours = edit(base, { kind: 'addInstances', instances: [instance(id(500), 'Pin 3')] });
    const theirs = edit(base, { kind: 'addMate', mate: mate(id(501), 'New', I_PIN2, I_PIN) });
    const r = clean(base, ours, theirs);
    expect(names(asm(r.doc).instances)).toEqual(['Bracket 1', 'Pin 1', 'Pin 2', 'Pin 3']);
    expect(names(asm(r.doc).mates)).toEqual(['Fasten 1', 'Fasten 2', 'New']);
    expect(notes(r)).toEqual([]);
  });

  it('mates added on both sides never conflict and stay sorted', () => {
    const one = edit(base, { kind: 'addMate', mate: mate(id(502), 'Late', I_PIN, I_PIN2) });
    const two = edit(base, { kind: 'addMate', mate: mate(id(419), 'Early', I_PIN2, I_PIN) });
    const r = clean(base, one, two);
    expect(names(asm(r.doc).mates)).toEqual(['Early', 'Fasten 1', 'Fasten 2', 'Late']);
  });

  it('different fields of one component, and filing different things', () => {
    const ours = editInstance(base, I_PIN, { color: '#ff0000' });
    const theirs = edit(editInstance(base, I_PIN, { placement: at(1, 2, 3) }), {
      kind: 'fileInAssemblyFolder',
      members: [I_BRACKET],
      folderId: FOLDER,
    });
    const r = clean(base, ours, theirs);
    expect(asm(r.doc).instances[1]).toMatchObject({ color: '#ff0000', placement: at(1, 2, 3) });
    expect(asm(r.doc).instances[0]?.folderId).toBe(FOLDER);
  });

  it('a placement is one value: two moves conflict and are never mixed', () => {
    const turned = { origin: [10, 0, 0], z: [1, 0, 0], x: [0, 1, 0] } as ReturnType<typeof at>;
    const loose = edit(base, { kind: 'removeMates', mateIds: [M_ONE] });
    const ours = editInstance(loose, I_PIN, { placement: at(10, 5, 0) });
    const theirs = editInstance(loose, I_PIN, { placement: turned });
    const r = merge(loose, ours, theirs);
    expect(r.conflicts.map((c) => c.path)).toEqual([
      `/assemblies/${ASM}/instances/${I_PIN}/placement`,
    ]);
    const [c] = r.conflicts;
    if (!c) return;
    expect(conflictSummary(c)).toBe('Pin 1 in Gearbox position: at 10, 5, 0 mm vs at 10, 0, 0 mm');
    const taken = docMerger.resolve(r, [{ conflictId: c.id, take: 'theirs' }]);
    expect(asm(taken).instances[1]?.placement).toEqual(turned);
  });

  describe('two places for a component', () => {
    const moved = (doc: WrenDoc, iid = I_PIN) =>
      merge(
        doc,
        editInstance(doc, iid, { placement: at(1, 1, 1) }),
        editInstance(doc, iid, { placement: at(2, 2, 2) }),
      );
    const paths = (r: MergeResult) => r.conflicts.map((c) => c.path.split('/').slice(3).join('/'));
    const free = editInstance(base, I_BRACKET, { fixed: false });

    it('are no conflict when it is fastened to something fixed, or to the origin', () => {
      const [here, there] = [at(1, 1, 1), at(2, 2, 2)].map((placement) =>
        editInstance(base, I_PIN, { placement }),
      ) as [WrenDoc, WrenDoc];
      // The same file on both devices, whichever of them merges.
      expect(asm(clean(base, here, there).doc).instances[1]?.placement).toEqual(at(1, 1, 1));
      // Through another one, and to the origin itself.
      const shown = apply(base, {
        kind: 'patch',
        ops: [{ op: 'remove', path: '/assemblies/0/configurations' }],
      });
      const chain = editMate(shown, M_TWO, { b: { ref: { ...ref('F30:top'), path: [I_PIN] } } });
      expect(paths(moved(chain, I_PIN2))).toEqual([]);
      const origin = editMate(free, M_ONE, { b: { ref: ref('origin:XY') } });
      expect(paths(moved(origin))).toEqual([]);
      expect(paths(moved(origin, I_BRACKET))).toEqual([`instances/${I_BRACKET}/placement`]);
    });

    it('are one for the component the others hang on, and only for that', () => {
      expect(paths(moved(free))).toEqual([]);
      expect(paths(moved(free, I_BRACKET))).toEqual([`instances/${I_BRACKET}/placement`]);
      // The fixed one itself goes where someone puts it.
      expect(paths(moved(base, I_BRACKET))).toEqual([`instances/${I_BRACKET}/placement`]);
    });

    it('are one on a hinge, or when a configuration lets go of it', () => {
      const place = [`instances/${I_PIN}/placement`];
      expect(paths(moved(editMate(base, M_ONE, { type: 'revolute' })))).toEqual(place);
      expect(paths(moved(editMate(base, M_ONE, { suppressed: true })))).toEqual(place);
      const bare = apply(base, {
        kind: 'patch',
        ops: [
          {
            op: 'add',
            path: '/assemblies/0/configurations/0/mates',
            value: { [M_ONE]: { suppressed: true } },
          },
        ],
      });
      expect(paths(moved(bare))).toEqual(place);
      expect(paths(moved(base, I_PIN2))).toEqual([`instances/${I_PIN2}/placement`]); // not in "Bare"
    });

    it('are one as long as the mate itself is still to be decided', () => {
      const ours = editInstance(editMate(base, M_ONE, { name: 'Seat' }), I_PIN, {
        placement: at(1, 1, 1),
      });
      const theirs = editInstance(edit(base, { kind: 'removeMates', mateIds: [M_ONE] }), I_PIN, {
        placement: at(2, 2, 2),
      });
      expect(paths(merge(base, ours, theirs)).sort()).toEqual([
        `instances/${I_PIN}/placement`,
        `mates/${M_ONE}`,
      ]);
    });
  });

  it('a side of a mate is one value: the point belongs to its reference', () => {
    const m = asm(base).mates[0];
    if (!m) return;
    const ours = editMate(base, M_ONE, { a: { ...m.a, at: 'center' } });
    const other = { ref: { ...ref('F30:top'), path: [I_PIN] } };
    const r = merge(base, ours, editMate(base, M_ONE, { a: other }));
    expect(r.conflicts.map((c) => c.path)).toEqual([`/assemblies/${ASM}/mates/${M_ONE}/a`]);
    // The two sides of a mate are separate.
    clean(base, ours, editMate(base, M_ONE, { b: other }));
  });

  it('a conflict names folders, configurations and faces, never ids', () => {
    const more = edit(base, {
      kind: 'addAssemblyFolder',
      folder: { id: id(431), name: 'Others', of: 'instances' },
      members: [],
    });
    const said = (b: WrenDoc, o: WrenDoc, t: WrenDoc) =>
      merge(b, o, t).conflicts.map(conflictSummary);
    const file = (folderId: string | null) =>
      edit(more, { kind: 'fileInAssemblyFolder', members: [I_PIN2], folderId });
    expect(said(more, file(null), file(id(431)))).toEqual([
      'Pin 2 in Gearbox folder: no folder vs Others',
    ]);
    const face = (name: string, on?: string) => ({
      ref: { ...ref(name), ...(on ? { path: [on] } : {}) },
    });
    expect(
      said(
        base,
        editMate(base, M_ONE, { b: face('origin:XY') }),
        editMate(base, M_ONE, { b: face('F30:side', I_PIN2) }),
      ),
    ).toEqual(['Fasten 1 in Gearbox second side: the assembly’s origin vs a face of Pin 2']);
    const flip = (v: boolean) => editMate(base, M_ONE, { type: v ? 'ball' : 'planar' });
    expect(said(base, flip(true), flip(false))).toEqual([
      'Fasten 1 in Gearbox type: ball vs planar',
    ]);
  });

  it('offsets and overrides set on both sides go together, value by value', () => {
    const doc = editMate(base, M_TWO, {});
    const r = clean(
      doc,
      editMate(doc, M_TWO, { offset: { distance: '1mm' } }),
      editMate(doc, M_TWO, { offset: { angle: '30deg' } }),
    );
    expect(asm(r.doc).mates[1]?.offset).toEqual({ distance: '1mm', angle: '30deg' });
    const config = (doc2: WrenDoc, value: object): WrenDoc =>
      apply(doc2, {
        kind: 'patch',
        ops: [{ op: 'add', path: '/assemblies/0/configurations/0/mates', value }],
      });
    const both = clean(
      base,
      config(base, { [M_ONE]: { suppressed: true } }),
      config(base, { [M_TWO]: { suppressed: true } }),
    );
    expect(asm(both.doc).configurations?.[0]?.mates).toEqual({
      [M_ONE]: { suppressed: true },
      [M_TWO]: { suppressed: true },
    });
  });

  it('a mate added to a component the other side deleted stays and needs attention', () => {
    const ours = edit(base, { kind: 'removeInstances', instanceIds: [I_PIN] });
    const theirs = edit(base, { kind: 'addMate', mate: mate(id(501), 'New', I_PIN, I_PIN2) });
    const r = clean(base, ours, theirs);
    expect(names(asm(r.doc).mates)).toEqual(['Fasten 2', 'New']);
    expect(notes(r)).toEqual(['Gearbox: New: The component it was on is no longer there']);
  });

  it('a component whose part the other side deleted stays and needs attention', () => {
    const lone = apply(base, { kind: 'removeAssembly', assemblyId: ASM });
    const ours = apply(lone, { kind: 'removePart', partId: PIN });
    const theirs = apply(lone, {
      kind: 'addInstances',
      assemblyId: SUB,
      instances: [instance(id(500), 'Pin 1')],
    });
    const r = clean(lone, ours, theirs);
    expect(asm(r.doc, SUB).instances).toHaveLength(1);
    expect(notes(r)).toEqual(['Sub: The part ‘Pin 1’ shows is not in this project']);
  });

  it('two assemblies put inside each other are both kept and both named', () => {
    const put = (into: string, source: string, iid: string) =>
      apply(base, {
        kind: 'addInstances',
        assemblyId: into,
        instances: [{ ...instance(iid, 'Nested'), of: { kind: 'assembly', assemblyId: source } }],
      });
    const r = clean(base, put(ASM, SUB, id(500)), put(SUB, ASM, id(501)));
    expect(notes(r)).toEqual([
      'Gearbox: ‘Nested’ contains ‘Gearbox’, so it cannot be inside it',
      'Sub: ‘Nested’ contains ‘Sub’, so it cannot be inside it',
    ]);
  });

  it('says what went with a component, a folder or the active configuration', () => {
    const gone = edit(base, { kind: 'removeInstances', instanceIds: [I_PIN] });
    const steps = apply(base, {
      kind: 'patch',
      ops: [
        {
          op: 'add',
          path: '/assemblies/0/configurations/0/instances',
          value: { [I_PIN]: { suppressed: true }, [I_PIN2]: { suppressed: true } },
        },
      ],
    });
    const r = clean(base, gone, steps);
    expect(asm(r.doc).configurations?.[0]?.instances).toEqual({ [I_PIN2]: { suppressed: true } });
    expect(notes(r)).toEqual([
      'Gearbox: what configurations and exploded views said about Pin 1 was removed with it',
    ]);
    const filed = clean(
      base,
      edit(base, { kind: 'removeAssemblyFolder', folderId: FOLDER }),
      edit(base, { kind: 'fileInAssemblyFolder', members: [I_PIN], folderId: FOLDER }),
    );
    expect(notes(filed)).toEqual([
      'Gearbox: Pin 1 is in no folder now, because the folder was removed',
    ]);
    const patch = (op: object) => apply(base, { kind: 'patch', ops: [op as never] });
    const active = clean(
      base,
      patch({ op: 'remove', path: '/assemblies/0/configurations' }),
      patch({ op: 'add', path: '/assemblies/0/activeConfigurationId', value: CONFIG }),
    );
    expect(notes(active)).toEqual([
      'Gearbox is on Default again: its active configuration was removed',
    ]);
  });

  it('editing what the other side deleted is a conflict, resolved the same way without the inputs', () => {
    const ours = edit(base, { kind: 'removeMates', mateIds: [M_ONE] });
    const theirs = editMate(base, M_ONE, { flip: true });
    const r = merge(base, ours, theirs);
    expect(r.conflicts).toEqual([expect.objectContaining({ kind: 'modifiedDeleted' })]);
    const pick = [{ conflictId: r.conflicts[0]?.id ?? '', take: 'theirs' as const }];
    const back = docMerger.resolve(r, pick);
    expect(names(asm(back).mates)).toEqual(['Fasten 1', 'Fasten 2']);
    expect(canonicalJson(docMerger.resolve(structuredClone(r), pick))).toBe(canonicalJson(back));
  });
});

describe('comparing assemblies', () => {
  const base = assemblyDoc();
  const lines = (after: WrenDoc, before = base) =>
    docDiffer.diff(before, after).map((c) => c.summary);

  it('names what was added, removed, renamed and moved', () => {
    const after = edit(
      editInstance(base, I_PIN2, { name: 'Dowel' }),
      { kind: 'addInstances', instances: [instance(id(500), 'Pin 3')], index: 0 },
      { kind: 'removeMates', mateIds: [M_ONE] },
      { kind: 'moveInstance', instanceId: I_BRACKET, toIndex: 3 },
    );
    expect(lines(after)).toEqual([
      'Added component Pin 3 to Gearbox',
      'Renamed component Pin 2 → Dowel',
      'Moved Bracket 1 after Dowel',
      'Removed mate Fasten 1 from Gearbox',
    ]);
    expect(docDiffer.diff(base, after)[0]?.subject).toEqual({
      kind: 'instance',
      id: id(500),
      assemblyId: ASM,
      label: 'Pin 3 in Gearbox',
    });
  });

  it('says what changed in one, without ids or numbers that mean nothing', () => {
    const after = editMate(
      editInstance(base, I_PIN, { placement: at(9), hidden: true, folderId: FOLDER }),
      M_ONE,
      { flip: true, offset: { distance: '3mm', angle: '15deg' }, type: 'slider' },
    );
    expect(lines(after)).toEqual([
      'Pin 1: folder changed; hidden set to on; position changed',
      'Fasten 1: flip set to on; angle set to 15°; distance 2 mm → 3 mm; type fasten → slider',
    ]);
  });

  it('a whole assembly is one line', () => {
    const without = apply(base, { kind: 'removeAssembly', assemblyId: ASM });
    expect(lines(without)).toEqual(['Removed assembly Gearbox']);
    expect(lines(base, without)).toEqual(['Added assembly Gearbox']);
  });

  it('subjects read on their own', () => {
    const label = (...segs: string[]) => subjectAt(['assemblies', ASM, ...segs], [base]).label;
    expect(label()).toBe('Gearbox');
    expect(label('instances')).toBe('Component order in Gearbox');
    expect(label('mates', M_TWO, 'offset', 'distance')).toBe('Fasten 2 in Gearbox');
    expect(label('folders', FOLDER)).toBe('Folder Pins in Gearbox');
    expect(label('configurations', CONFIG)).toBe('Configuration Bare in Gearbox');
  });
});
