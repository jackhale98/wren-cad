// SPDX-License-Identifier: GPL-3.0-or-later
import type { PrimitiveFeature, WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { newDoc, partInputs, resolveConfiguration } from '../src/index';

const box = (id: string, dx: string): PrimitiveFeature => ({
  id,
  type: 'primitive',
  name: id,
  suppressed: false,
  op: 'new',
  shape: 'box',
  dx,
  dy: '10 mm',
  dz: '10 mm',
});

/** Two parts: `Plate` reads `length`, which reads `unit_`; `Pin` reads `pin`. */
function project(): WrenDoc {
  const doc = newDoc({ name: 'Clamp', firstPart: 'Plate' });
  const params = { length: '4 * unit_', unit_: '10 mm', pin: '3 mm', spare: '1 mm' };
  doc.params = Object.entries(params).map(([name, expr]) => ({ id: `P_${name}`, name, expr }));
  const [plate] = doc.parts;
  if (!plate) throw new Error('no part');
  plate.id = 'A';
  plate.features = [box('XA', 'length + 2 mm')];
  plate.rollbackIndex = 1;
  doc.parts.push({ id: 'B', name: 'Pin', features: [box('XB', 'pin')], rollbackIndex: 1 });
  return doc;
}
const edit = (change: (doc: WrenDoc) => void): WrenDoc => {
  const doc = structuredClone(base);
  change(doc);
  return doc;
};
const base = project();
const same = (doc: WrenDoc, id = 'A') => expect(partInputs(doc, id)).toEqual(partInputs(base, id));
const differs = (doc: WrenDoc, id = 'A') =>
  expect(partInputs(doc, id)).not.toEqual(partInputs(base, id));
const param = (doc: WrenDoc, name: string, expr: string) => {
  const p = doc.params.find((x) => x.name === name);
  if (p) p.expr = expr;
};

describe('partInputs', () => {
  it('has the parameters the part reads, through other parameters too, and no more', () => {
    expect(partInputs(base, 'A')?.params).toEqual({ length: '4 * unit_', unit_: '10 mm' });
    expect(partInputs(base, 'B')?.params).toEqual({ pin: '3 mm' });
    expect(partInputs(base, 'gone')).toBeNull();
  });

  it('changes with everything that changes the shape or the mass', () => {
    differs(edit((d) => param(d, 'length', '50 mm')));
    differs(edit((d) => param(d, 'unit_', '11 mm')));
    differs(edit((d) => void Object.assign(d.parts[0]?.features[0] ?? {}, { dy: '11 mm' })));
    differs(edit((d) => void Object.assign(d.parts[0]?.features[0] ?? {}, { suppressed: true })));
    differs(edit((d) => void Object.assign(d.parts[0] ?? {}, { rollbackIndex: 0 })));
    differs(edit((d) => void Object.assign(d, { units: { ...d.units, length: 'in' } })));
    const heavy = edit((d) => {
      Object.assign(d.parts[0] ?? {}, { material: { name: 'M', density: 'spare / 1' } });
    });
    differs(heavy);
    expect(partInputs(heavy, 'A')?.params).toHaveProperty('spare');
  });

  it('stays the same when something else is edited', () => {
    same(edit((d) => param(d, 'pin', '4 mm')));
    same(edit((d) => param(d, 'spare', '4 mm')));
    same(edit((d) => void Object.assign(d.parts[1]?.features[0] ?? {}, { dy: '11 mm' })));
    same(edit((d) => void Object.assign(d.meta, { name: 'Other' })));
    same(
      edit((d) => {
        const shown = { name: 'Base', color: '#123456', properties: { partNumber: 'X' } };
        Object.assign(d.parts[0] ?? {}, { ...shown, annotations: [], folders: [] });
      }),
    );
    same(edit((d) => void d.params.reverse()));
  });

  it('two configurations with the same values have the same inputs', () => {
    const doc = edit((d) => {
      Object.assign(d.parts[0] ?? {}, {
        configurations: [
          { id: 'C1', name: 'Same', params: { P_unit_: '10 mm' } },
          { id: 'C2', name: 'Long', params: { P_unit_: '20 mm' } },
        ],
      });
    });
    same(resolveConfiguration(doc, 'A', null).doc);
    same(resolveConfiguration(doc, 'A', 'C1').doc);
    differs(resolveConfiguration(doc, 'A', 'C2').doc);
  });

  it('ends for parameters that read each other, or are named like object members', () => {
    const doc = edit((d) => {
      param(d, 'unit_', 'length');
      d.params.push({ id: 'P_c', name: 'constructor', expr: '7 mm' });
      Object.assign(d.parts[0]?.features[0] ?? {}, { dy: 'constructor' });
    });
    const inputs = partInputs(doc, 'A');
    expect(Object.keys(inputs?.params ?? {}).sort()).toEqual(['constructor', 'length', 'unit_']);
  });
});
