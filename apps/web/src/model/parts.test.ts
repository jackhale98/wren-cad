import type { Assembly, WrenDoc } from '@wren-cad/contracts';
import { newDoc, newPart } from '@wren-cad/document';
import { describe, expect, it } from 'vitest';
import { assemblyChanged, changedElsewhere, type Shown } from './parts';

const at = (x: number) => ({ origin: [x, 0, 0], z: [0, 0, 1], x: [1, 0, 0] }) as const;
const assembly = (id: string, x: number): Assembly => ({
  id,
  name: id,
  instances: [
    { id: `${id}1`, name: 'Pin 1', of: { kind: 'part', partId: 'P' }, placement: at(x) as never },
  ],
  mates: [],
});
const [A, B] = [assembly('A', 0), assembly('B', 0)];
const doc: WrenDoc = {
  ...newDoc({ name: 'Doc' }),
  parts: [{ ...newPart('Pin'), id: 'P' }],
  assemblies: [A, B],
};
/** `A` with its component somewhere else. */
const placed: Assembly = {
  ...A,
  instances: A.instances.map((i) => ({ ...i, placement: at(5) as never })),
};
const step = (more: Partial<WrenDoc>) => assemblyChanged(doc, { ...doc, ...more }, null);

describe('the assembly an undo is about', () => {
  it('one whose component was moved, unless it is open already', () => {
    expect(step({ assemblies: [placed, B] })).toBe('A');
    expect(assemblyChanged(doc, { ...doc, assemblies: [placed, B] }, 'A')).toBeNull();
    expect(step({ assemblies: [A, { ...B, name: 'Other' }] })).toBe('B');
  });

  it('not one whose components only went along with something else', () => {
    const params = [{ id: 'p', name: 'height', expr: '5 mm' }];
    expect(step({ assemblies: [placed, B], params })).toBeNull();
    expect(step({ assemblies: [placed, B], drawings: [] })).toBeNull();
    expect(step({ assemblies: [placed, B], parts: [{ ...newPart('Pin'), id: 'P' }] })).toBeNull();
    // Edited in one assembly, moved in another.
    expect(step({ assemblies: [placed, { ...B, name: 'Other' }] })).toBe('B');
  });
});

describe('what an undo changed that is not on screen', () => {
  const on: Shown = { part: null, assembly: null, drawing: null };
  const shown: Shown = { ...on, assembly: 'A' };
  const go = (more: Partial<WrenDoc>, was = shown) =>
    changedElsewhere(doc, { ...doc, ...more }, was);
  const parts = [{ ...newPart('Pin'), id: 'P', color: '#ff0000' }];

  it('nothing for a part inside the open assembly, or for the name of the project', () => {
    expect(go({ parts })).toBeNull();
    expect(go({ meta: { ...doc.meta, name: 'Other' } })).toBeNull();
  });

  it('another assembly, by name', () => {
    expect(go({ assemblies: [A, { ...B, mates: [] }] })).toEqual({ where: 'B' });
  });

  it('the part, and not the assembly whose components went along with it', () => {
    const elsewhere = { ...on, part: 'Q' };
    expect(go({ parts, assemblies: [placed, B] }, elsewhere)).toEqual({ where: 'Pin' });
    expect(go({ assemblies: [placed, B] }, elsewhere)).toEqual({ where: 'A' });
  });

  it('no name for what came or went as a whole', () => {
    expect(go({ assemblies: [A] })).toEqual({ where: null });
  });
});
