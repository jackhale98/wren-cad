import type { Frame, WrenDoc } from '@wren-cad/contracts';
import type { AssemblyLeaf } from '@wren-cad/document';
import { describe, expect, it } from 'vitest';
import type { PartRecord } from '../doc/part-record';
import { weigh } from './mass';
import type { PartShape } from './shapes';
import { cubeMass, cubeRecord } from './testing';

const at = (x: number): Frame => ({ origin: [x, 0, 0], z: [0, 0, 1], x: [1, 0, 0] });
const leaf = (partId: string, x = 0, over: Partial<AssemblyLeaf> = {}): AssemblyLeaf => ({
  path: [`${partId}${x}`],
  partId,
  configurationId: null,
  frame: at(x),
  visible: true,
  ...over,
});
const doc = {
  parts: ['Base', 'Lid', 'Knob'].map((name) => ({ id: name, name, features: [] })),
} as unknown as WrenDoc;

const shape = (partId: string, over: Partial<PartShape> = {}, kg?: number): PartShape => ({
  partId,
  configurationId: null,
  key: '',
  state: 'ready',
  record: cubeRecord({ ...doc, params: [], assemblies: [], drawings: [] } as never, partId, kg),
  ...over,
});
const without = (r: PartRecord | null): PartRecord | null =>
  r && { ...r, bodies: r.bodies.map(({ massProperties: _m, ...b }) => b) };
const weighAll = (leaves: AssemblyLeaf[], shapes: PartShape[]) =>
  weigh(doc, leaves, (l) => shapes.find((s) => s.partId === l.partId));

describe('the mass of an assembly', () => {
  it('counts every component, hidden ones too, where it is', () => {
    const w = weighAll(
      [leaf('Base'), leaf('Lid', 40), leaf('Lid', 80, { visible: false })],
      [shape('Base', {}, 2), shape('Lid', {}, 1)],
    );
    expect(w).toEqual({
      mass: { volume: 3000, area: 1800, mass: 4, centroid: [35, 5, 5] },
      pending: false,
      noMaterial: [],
      unknown: [],
      broken: [],
    });
  });

  it('counts a part with errors as far as it is built, and says so', () => {
    const broken = [{ featureId: 'X', state: 'error' as const }];
    const lid = shape('Lid', {}, 1);
    lid.record = { ...(lid.record as PartRecord), broken };
    const nothing = shape('Knob');
    nothing.record = { ...(nothing.record as PartRecord), bodies: [], broken };
    const w = weighAll(
      [leaf('Base'), leaf('Lid'), leaf('Knob')],
      [shape('Base', {}, 2), lid, nothing],
    );
    expect(w).toMatchObject({ mass: { mass: 3 }, broken: ['Lid'], unknown: ['Knob'] });
  });

  it('names what is not in it', () => {
    const bad = shape('Knob', { state: 'failed', record: null });
    const w = weighAll(
      [leaf('Base'), leaf('Lid'), leaf('Lid', 9), leaf('Knob')],
      [shape('Base', {}, 2), shape('Lid'), bad],
    );
    expect(w).toMatchObject({ mass: { mass: 2 }, noMaterial: ['Lid'], unknown: ['Knob'] });
    expect(w.pending).toBe(false);
  });

  it('is not all there while a part is built or weighed', () => {
    const base = shape('Base', {}, 2);
    const lid = shape('Lid');
    const pending = (s: PartShape) => weighAll([leaf('Base'), leaf('Lid')], [base, s]).pending;
    expect(pending({ ...lid, state: 'building', record: null })).toBe(true);
    const unweighed = { ...lid, record: without(lid.record) };
    expect(pending(unweighed)).toBe(true);
    // Asked, and it has none: an open shell.
    const w = weighAll([leaf('Base'), leaf('Lid')], [base, { ...unweighed, weighed: true }]);
    expect(w).toMatchObject({ pending: false, unknown: ['Lid'], mass: { mass: 2 } });
  });

  it('an empty part weighs nothing and is no question', () => {
    const empty = shape('Lid');
    empty.record = { ...(empty.record as PartRecord), bodies: [] };
    expect(weighAll([leaf('Lid')], [empty])).toEqual({
      pending: false,
      noMaterial: [],
      unknown: [],
      broken: [],
    });
  });

  it('several bodies of a part are one part', () => {
    const two = shape('Base', {}, 2);
    const [b] = two.record?.bodies ?? [];
    if (!b) throw new Error('no body');
    two.record?.bodies.push({
      ...b,
      id: 'other',
      massProperties: { ...cubeMass(2), centroid: [15, 5, 5] },
    });
    expect(weighAll([leaf('Base')], [two]).mass).toMatchObject({ mass: 4, centroid: [10, 5, 5] });
  });
});
