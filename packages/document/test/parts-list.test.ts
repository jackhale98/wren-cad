// SPDX-License-Identifier: GPL-3.0-or-later
import type { Assembly, Instance, Part, WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  addUpMass,
  assemblyDetails,
  createDocumentStore,
  newDoc,
  newPart,
  partsList,
  partsListCsv,
  partsListRowOf,
  validateDoc,
} from '../src';
import { ASM, sampleDoc } from './fixtures';

const place = { origin: [0, 0, 0], z: [0, 0, 1], x: [1, 0, 0] } as Instance['placement'];
const of = (partId: string, over: Partial<Instance> = {}): Instance => ({
  id: `${partId}-${JSON.stringify(over).length}-${n++}`,
  name: `${partId} ${n}`,
  of: { kind: 'part', partId },
  placement: place,
  ...over,
});
let n = 0;
const asm = (id: string, instances: Instance[], over: Partial<Assembly> = {}): Assembly => ({
  id,
  name: id,
  instances,
  mates: [],
  ...over,
});

const steel = { name: 'Steel', density: '7850 kg/m^3' };
function doc(assemblies: Assembly[]): WrenDoc {
  const base = newDoc({ name: 'Gate', now: '2026-01-02T03:04:05.000Z', app: 'wren/test' });
  const part = (id: string, over: Partial<Part> = {}): Part => ({ ...newPart(id), id, ...over });
  const d: WrenDoc = {
    ...base,
    parts: [
      part('Post', {
        properties: { partNumber: 'P-1', description: 'Square post' },
        material: steel,
      }),
      part('Bolt', {
        configurations: [
          { id: 'long', name: 'Long', properties: { partNumber: 'B-50' }, material: null },
        ],
        material: steel,
      }),
    ],
    assemblies,
  };
  expect(validateDoc(d)).toEqual([]);
  return d;
}
const brief = (rows: ReturnType<typeof partsList>) =>
  rows.map((r) => [r.item, r.quantity, r.partNumber]);

describe('the parts list', () => {
  it('counts per part and configuration, in the order of the tree', () => {
    const rows = partsList(
      doc([
        asm('A', [of('Bolt'), of('Post'), of('Bolt', { configurationId: 'long' }), of('Bolt')]),
      ]),
      'A',
    );
    expect(brief(rows)).toEqual([
      [1, 2, 'Gate-Bolt'],
      [2, 1, 'P-1'],
      [3, 1, 'B-50'],
    ]);
    expect(rows[0]).toMatchObject({ name: 'Bolt', generated: true, material: 'Steel' });
    expect(rows[0]?.paths).toHaveLength(2);
    expect(rows[1]).toMatchObject({ description: 'Square post' });
    expect(rows[2]).toMatchObject({ name: 'Bolt', configuration: 'Long' });
    expect(rows[2]).not.toHaveProperty('material'); // the configuration takes it away
    expect(rows[2]).not.toHaveProperty('generated');
  });

  it('leaves out what is suppressed, not what is hidden', () => {
    const list = [of('Bolt', { suppressed: true }), of('Post', { hidden: true })];
    expect(brief(partsList(doc([asm('A', list)]), 'A'))).toEqual([[1, 1, 'P-1']]);
  });

  it('a sub-assembly is one row, or its parts are listed with the others', () => {
    const inner = (over: Partial<Instance> = {}) =>
      of('', { of: { kind: 'assembly', assemblyId: 'Hinge' }, ...over });
    const d = doc([
      asm('A', [of('Bolt'), inner(), inner(), inner({ configurationId: 'bare' })]),
      asm('Hinge', [of('Post'), of('Bolt', { id: 'b' })], {
        properties: { description: 'Left hand' },
        configurations: [
          {
            id: 'bare',
            name: 'Bare',
            instances: { b: { suppressed: true } },
            properties: { partNumber: 'H-0' },
          },
        ],
      }),
    ]);
    const rows = partsList(d, 'A');
    expect(brief(rows)).toEqual([
      [1, 1, 'Gate-Bolt'],
      [2, 2, 'Gate-Hinge'],
      [3, 1, 'H-0'],
    ]);
    expect(rows[1]).toMatchObject({ generated: true, description: 'Left hand' });
    expect(rows[2]).toMatchObject({ configuration: 'Bare', description: 'Left hand' });
    const parts = partsList(d, 'A', { level: 'parts' });
    expect(brief(parts)).toEqual([
      [1, 3, 'Gate-Bolt'],
      [2, 3, 'P-1'],
    ]);
    expect(parts[0]?.paths.map((p) => p.length)).toEqual([1, 2, 2]);
  });

  it('takes the assembly as a configuration has it', () => {
    // Its active configuration leaves the block out; Default has it.
    expect(partsList(sampleDoc(), ASM.asm).map((r) => r.name)).toEqual(['Bracket', 'Pair']);
    const all = partsList(sampleDoc(), ASM.asm, { configurationId: null });
    expect(all.map((r) => r.name)).toEqual(['Bracket', 'Bracket', 'Pair']);
  });

  it('a part that is gone keeps its row, and says so', () => {
    const d = doc([asm('A', [of('Post')])]);
    const gone = { ...d, parts: d.parts.filter((p) => p.id !== 'Post') };
    expect(partsList(gone, 'A')).toMatchObject([{ missing: true, quantity: 1 }]);
  });
});

it('as a CSV file: quoted, with its masses, and no formula from a name', () => {
  const d = doc([asm('A', [of('Post'), of('Post'), of('Bolt')])]);
  const [post, bolt] = d.parts as [Part, Part];
  post.properties = { partNumber: '=1+1', description: 'Post, "square"' };
  const csv = partsListCsv(partsList(d, 'A'), (r) =>
    r.name === bolt.name ? undefined : 0.1234567,
  );
  expect(csv.split('\r\n')).toEqual([
    '\uFEFFItem,Quantity,Part number,Name,Configuration,Description,Material,Mass each (kg),Total mass (kg)',
    `1,2,'=1+1,Post,,"Post, ""square""",Steel,0.123457,0.246913`,
    '2,1,Gate-Bolt,Bolt,,,Steel,,',
    '',
  ]);
});

describe('the mass of parts put together', () => {
  const cube = { volume: 1000, area: 600, centroid: [5, 5, 5] } as const;
  const at = (x: number, z: [number, number, number] = [0, 0, 1]) => ({
    origin: [x, 0, 0] as [number, number, number],
    z,
    x: (z[2] === 1 ? [1, 0, 0] : [0, 1, 0]) as [number, number, number],
  });
  const part = (mass?: number) => ({
    ...cube,
    centroid: [...cube.centroid] as [number, number, number],
    ...(mass === undefined ? {} : { mass }),
  });

  it('the heavier one pulls the centre', () => {
    const sum = addUpMass([
      { part: part(1), frame: at(0) },
      { part: part(3), frame: at(40) },
    ]);
    expect(sum).toEqual({ volume: 2000, area: 1200, mass: 4, centroid: [35, 5, 5] });
  });

  it('a turned part weighs where it is', () => {
    // z points along x, x along y: (5, 5, 5) is at (5, 5, 5) again, a corner is not.
    const long = { ...part(2), centroid: [10, 0, 0] as [number, number, number] };
    expect(addUpMass([{ part: long, frame: at(7, [1, 0, 0]) }])?.centroid).toEqual([7, 10, 0]);
  });

  it('without a material anywhere it is the centre of the volume', () => {
    const sum = addUpMass([
      { part: part(), frame: at(0) },
      { part: part(), frame: at(40) },
    ]);
    expect(sum).toEqual({ volume: 2000, area: 1200, centroid: [25, 5, 5] });
  });

  it('one without a material does not pull at the centre of the others', () => {
    const sum = addUpMass([
      { part: part(1), frame: at(0) },
      { part: part(), frame: at(400) },
    ]);
    expect(sum).toEqual({ volume: 2000, area: 1200, mass: 1, centroid: [5, 5, 5] });
    expect(addUpMass([])).toBeUndefined();
  });
});

it('part number and description of an assembly: set, cleared, one undo step each', () => {
  const store = createDocumentStore(sampleDoc());
  const set = (properties: never) =>
    store.apply({ kind: 'setAssemblyProperties', assemblyId: ASM.sub, properties });
  const now = () => store.getDoc().assemblies.find((a) => a.id === ASM.sub)?.properties;
  expect(set({ partNumber: 'S-1', description: ' ' } as never).ok).toBe(true);
  expect(now()).toEqual({ partNumber: 'S-1' });
  expect(store.history().past.at(-1)?.label).toBe('Set part number');
  expect(set({} as never).ok).toBe(true);
  expect(now()).toBeUndefined();
  store.undo();
  expect(now()).toEqual({ partNumber: 'S-1' });
  expect(set({ weight: '3' } as never)).toMatchObject({
    ok: false,
    error: '‘weight’ is not an assembly property',
  });
});

describe('the row that counts a component', () => {
  const inner = asm('Frame', [of('Post', { id: 'p1' }), of('Post', { id: 'p2' })]);
  const sub = { id: 's1', of: { kind: 'assembly', assemblyId: 'Frame' } } as Partial<Instance>;
  const d = doc([asm('Gate', [of('Bolt', { id: 'b1' }), of('', sub)]), inner]);

  it('is its own, that of the sub-assembly it is in, or of the parts in it', () => {
    const top = partsList(d, 'Gate', { level: 'top' });
    expect(partsListRowOf(top, ['b1'])).toMatchObject({ row: { name: 'Bolt' }, path: ['b1'] });
    expect(partsListRowOf(top, ['s1'])).toMatchObject({ row: { name: 'Frame' }, path: ['s1'] });
    // A post inside it: the sub-assembly is what is counted.
    expect(partsListRowOf(top, ['s1', 'p2'])).toMatchObject({
      row: { name: 'Frame' },
      path: ['s1'],
    });
    const parts = partsList(d, 'Gate', { level: 'parts' });
    expect(partsListRowOf(parts, ['s1', 'p2'])).toMatchObject({
      row: { name: 'Post' },
      path: ['s1', 'p2'],
    });
    // The sub-assembly itself has no row there, and nothing stands in for it.
    expect(partsListRowOf(parts, ['s1'])).toBeUndefined();
    expect(partsListRowOf(parts, ['gone'])).toBeUndefined();
  });
});

it('the part number of an assembly is its own, or made from the names, and says which', () => {
  const properties = { partNumber: 'G-1', description: 'Garden gate' };
  const d = doc([asm('Gate', [of('Post')], { properties }), asm('Plain', [of('Post')])]);
  expect(assemblyDetails(d, 'Gate')).toEqual({ partNumber: 'G-1', description: 'Garden gate' });
  expect(assemblyDetails(d, 'Plain')).toEqual({ partNumber: 'Gate-Plain', generated: true });
});
