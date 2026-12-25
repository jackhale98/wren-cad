import type { Id, RegenRequest, WrenDoc } from '@wren-cad/contracts';
import { newDoc, newPart } from '@wren-cad/document';
import { describe, expect, it } from 'vitest';
import type { Modeling } from '../model/modeling';
import { releaseExports } from './release-exports';

const box = (id: Id) =>
  ({
    ...{ id, type: 'primitive', name: id, suppressed: false, shape: 'box', op: 'new' },
    ...{ dx: '1 mm', dy: '1 mm', dz: '1 mm' },
  }) as never;

function project(): WrenDoc {
  const doc = newDoc({ name: 'Clamp', firstPart: 'Plate' });
  const pin = newPart('Pin', 'PB');
  const twin = newPart('Pin', 'PC');
  const empty = newPart('Idea', 'PD');
  pin.features = [box('XB')];
  twin.features = [box('XC')];
  pin.rollbackIndex = twin.rollbackIndex = 1;
  doc.parts.push(pin, twin, empty);
  return doc;
}

function engine(broken?: Id) {
  const built: RegenRequest[] = [];
  const modeling = {
    port: {
      regenerate: async (r: RegenRequest) => {
        built.push(r);
        const state = r.partId === broken ? 'needsAttention' : 'ok';
        return { partId: r.partId, features: [{ featureId: 'X', state }], bodies: [] };
      },
    },
    exportPart: async (id: Id) => ({ ok: true, bytes: new TextEncoder().encode(id) }),
  } as unknown as Modeling;
  return { modeling, built };
}

const run = (doc: WrenDoc, e: ReturnType<typeof engine>, kept: Id[] = []) =>
  releaseExports({
    modeling: e.modeling,
    doc,
    openPartId: doc.parts[0]?.id ?? '',
    attachments: () => ({}),
    built: (id) => kept.push(id),
  });

describe('releaseExports', () => {
  it('writes one STEP file per part, building the parts that are not open', async () => {
    const doc = project();
    const e = engine();
    const kept: Id[] = [];
    const r = await run(doc, e, kept);
    if (!r.ok) throw new Error(r.error.message);
    const files = [...r.value].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]);
    // Two parts share a name: both are there. The part with no features has no shape.
    expect(files).toEqual([
      ['plate.step', doc.parts[0]?.id],
      ['pin.step', 'PB'],
      ['pin-2.step', 'PC'],
    ]);
    expect(e.built.map((b) => b.partId)).toEqual(['PB', 'PC']);
    expect(kept).toEqual(['PB', 'PC']);
  });

  it('refuses when a part nobody is looking at needs attention', async () => {
    const r = await run(project(), engine('PC'));
    expect(r).toMatchObject({ ok: false, error: { message: /^Pin needs attention/ } });
  });
});
