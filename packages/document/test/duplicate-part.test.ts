// SPDX-License-Identifier: GPL-3.0-or-later
import type { Configuration, Id, Part, WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  copyPartName,
  createDocumentStore,
  duplicatePart,
  entityRefs,
  exportFileNames,
  generatedPartNumber,
  newDoc,
  newPart,
  nextPartName,
  partNumberFor,
  validateDoc,
} from '../src';
import { id, ref, req, sampleDoc } from './fixtures';

/** New ids that do not come out in sorted order, as ids made on two devices would not. */
const shuffled = () => {
  let n = 0;
  return (): Id => {
    n = (n + 61_987) % 100_003;
    return `01Z${String(n).padStart(23, '0')}`;
  };
};

const owned = (part: Part): Id[] => [
  part.id,
  ...part.features.map((f) => f.id),
  ...(part.folders ?? []).map((f) => f.id),
  ...(part.configurations ?? []).map((c) => c.id),
  ...(part.annotations ?? []).map((a) => a.id),
];

/** The sample part with a folder and a configuration too. */
function start(): { doc: WrenDoc; part: Part } {
  const doc = sampleDoc();
  const part = req(doc.parts[0]);
  part.folders = [{ id: id(700), name: 'Blends', features: [id(14), id(15)] }];
  const long: Configuration = {
    id: id(701),
    name: 'Long',
    params: { [id(1)]: '60mm' },
    features: { [id(14)]: { fields: { '/radius': '1mm' } }, [id(15)]: { suppressed: true } },
  };
  part.configurations = [long];
  part.activeConfigurationId = long.id;
  return { doc, part };
}

describe('duplicatePart', () => {
  it('gives everything the part owns a new id and mentions none of the old ones', () => {
    const { part } = start();
    const copy = duplicatePart(part, 'Bracket copy', shuffled());
    expect(copy.name).toBe('Bracket copy');
    expect(new Set(owned(copy)).size).toBe(owned(part).length);
    const source = req(copy.features.find((f) => f.type === 'import'));
    const text = JSON.stringify({
      ...copy,
      features: copy.features.map((f) => (f === source ? { ...f, source: null } : f)),
    });
    for (const old of owned(part)) expect(text).not.toContain(old);
  });

  it('keeps the attachment, the parameters and the sketch geometry it was made from', () => {
    const { part } = start();
    const copy = duplicatePart(part, 'Copy', shuffled());
    const imported = (p: Part) => req(p.features.find((f) => f.type === 'import'));
    expect(imported(copy)).toMatchObject({ source: (imported(part) as { source: object }).source });
    expect(Object.keys(req(copy.configurations?.[0]).params ?? {})).toEqual([id(1)]);
    expect(copy.features[0]).toEqual({ ...part.features[0], id: copy.features[0]?.id });
  });

  it('follows the ids into overrides, folders and the active configuration', () => {
    const { part } = start();
    const copy = duplicatePart(part, 'Copy', shuffled());
    const at = (i: number) => req(copy.features[i]).id;
    expect(copy.folders?.[0]?.features).toEqual([at(3), at(4)]);
    expect(copy.configurations?.[0]?.features).toEqual({
      [at(3)]: { fields: { '/radius': '1mm' } },
      [at(4)]: { suppressed: true },
    });
    expect(copy.activeConfigurationId).toBe(copy.configurations?.[0]?.id);
  });

  it('keeps the sorted order inside edge and vertex names', () => {
    const part = newPart('P', id(1));
    const blend = sampleDoc().parts[0]?.features.find((f) => f.type === 'fillet');
    const name = `edge(F${id(12)}:end|F${id(30)}:side(S${id(11)}:e(${id(5)})))`;
    part.features = [30, 12, 11].map((n) => ({
      ...structuredClone(req(sampleDoc().parts[1]?.features[0])),
      id: id(n),
    }));
    part.features.push({ ...req(blend), edges: [ref(name, 'edge')] } as Part['features'][number]);
    const copy = duplicatePart(part, 'Copy', shuffled());
    const made = req(entityRefs(req(copy.features[3]))[0]).name;
    const [, a, b] = req(/^edge\((.*)\|(.*)\)$/.exec(made));
    expect([a, b]).toEqual([a, b].sort());
    expect(a).toBe(`F${copy.features[1]?.id}:end`);
    // The sketch entity is not the part's to rename: it is unique inside its sketch only.
    expect(b).toBe(`F${copy.features[0]?.id}:side(S${copy.features[2]?.id}:e(${id(5)}))`);
  });

  it('never touches what a person wrote', () => {
    const { part } = start();
    req(part.features[1]).name = `Pad ${id(12)}`;
    part.properties = { description: `F${id(12)}` };
    const copy = duplicatePart(part, 'Copy', shuffled());
    expect(copy.features[1]?.name).toBe(`Pad ${id(12)}`);
    expect(copy.properties?.description).toBe(`F${id(12)}`);
  });

  it('is accepted by the store as one undoable step', () => {
    const { doc, part } = start();
    const store = createDocumentStore(doc);
    const r = store.apply({ kind: 'addPart', part: duplicatePart(part, 'Copy', shuffled()) });
    expect(r.ok, r.ok ? '' : r.error).toBe(true);
    expect(validateDoc(store.getDoc())).toEqual([]);
    store.undo();
    expect(store.getDoc().parts).toEqual(doc.parts);
  });
});

describe('names and numbers of several parts', () => {
  const two = (): WrenDoc => {
    const doc = newDoc({ name: 'Clamp', firstPart: 'Part 1' });
    doc.parts.push(newPart('Jaw', id(2)));
    return doc;
  };

  it('numbers a new part past the ones there', () => {
    const doc = two();
    expect(nextPartName(doc)).toBe('Part 3');
    doc.parts.push(newPart('Part 4', id(3)));
    expect(nextPartName(doc)).toBe('Part 5');
  });

  it('names a copy after its original, once', () => {
    const doc = two();
    expect(copyPartName(doc, 'Jaw')).toBe('Jaw copy');
    doc.parts.push(newPart('Jaw copy', id(3)));
    expect(copyPartName(doc, 'Jaw')).toBe('Jaw copy 2');
    expect(copyPartName(doc, 'Jaw copy')).toBe('Jaw copy 2');
  });

  it('puts the part in the generated number once there are several', () => {
    const doc = two();
    const [first, jaw] = doc.parts as [Part, Part];
    expect(partNumberFor(doc, jaw.id)).toBe('Clamp-Jaw');
    expect(generatedPartNumber(doc, first.id, null)).toBe('Clamp-Part 1');
    jaw.configurations = [{ id: id(9), name: 'Long' }];
    expect(partNumberFor(doc, jaw.id, id(9))).toBe('Clamp-Jaw-Long');
    expect(exportFileNames(doc, jaw.id, [null, id(9)], '.step').collisions).toEqual([]);
    doc.parts.pop();
    expect(partNumberFor(doc, first.id)).toBe('Clamp');
  });
});
