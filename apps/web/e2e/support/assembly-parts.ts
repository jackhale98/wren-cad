/**
 * Two parts that go together (M6 6.3): a 40 × 40 × 10 mm plate with a 10 mm hole in its middle, and
 * a 30 mm long pin that fits the hole. Both start at their own origin; the pin stands on it.
 */

import type { Assembly, Feature, WrenDoc } from '@wren-cad/contracts';
import { SCHEMA_VERSION } from '@wren-cad/contracts';
import { fid } from '../fixtures';

export const PLATE = fid('APLATE');
export const PIN = fid('APIN');

const base = { type: 'primitive', suppressed: false } as const;

export function assemblyPartsDoc(): WrenDoc {
  const plate: Feature[] = [
    {
      ...base,
      id: fid('APBOX'),
      name: 'Slab',
      op: 'new',
      shape: 'box',
      dx: '40 mm',
      dy: '40 mm',
      dz: '10 mm',
    },
    {
      ...base,
      id: fid('APHOLE'),
      name: 'Hole',
      op: 'cut',
      shape: 'cylinder',
      radius: '5 mm',
      height: '30 mm',
      frame: { origin: [20, 20, -10], z: [0, 0, 1], x: [1, 0, 0] },
    },
  ];
  const pin: Feature[] = [
    {
      ...base,
      id: fid('APCYL'),
      name: 'Shaft',
      op: 'new',
      shape: 'cylinder',
      radius: '5 mm',
      height: '30 mm',
    },
  ];
  const now = '2026-12-20T00:00:00.000Z';
  return {
    schemaVersion: SCHEMA_VERSION,
    units: { length: 'mm', angle: 'deg' },
    params: [],
    parts: [
      { id: PLATE, name: 'Plate', features: plate, rollbackIndex: plate.length },
      { id: PIN, name: 'Pin', features: pin, rollbackIndex: pin.length },
    ],
    assemblies: [],
    drawings: [],
    meta: {
      id: fid('DOCASM'),
      name: 'Plate and pin',
      created: now,
      modified: now,
      app: 'wren/e2e',
    },
  };
}

/** The two parts as an assembly: the plate fixed at the origin, the pin beside its hole. */
export const INSTANCE = { plate: fid('IPLATE'), pin: fid('IPIN') };
export const STAND: Assembly = {
  id: fid('ASMTOUCH'),
  name: 'Stand',
  instances: [
    {
      id: INSTANCE.plate,
      name: 'Plate 1',
      of: { kind: 'part', partId: PLATE },
      placement: { origin: [0, 0, 0], z: [0, 0, 1], x: [1, 0, 0] },
      fixed: true,
    },
    {
      id: INSTANCE.pin,
      name: 'Pin 1',
      of: { kind: 'part', partId: PIN },
      placement: { origin: [60, 20, 0], z: [0, 0, 1], x: [1, 0, 0] },
    },
  ],
  mates: [],
};
/** A copy each time: tests move its components. */
export const standDoc = (): WrenDoc => ({
  ...assemblyPartsDoc(),
  assemblies: [structuredClone(STAND)],
});

/** The pin already in its hole, where a cylindrical mate lets it turn and slide. */
export const pistonDoc = (): WrenDoc => ({
  ...assemblyPartsDoc(),
  assemblies: [
    {
      ...STAND,
      instances: STAND.instances.map((i) =>
        i.id === INSTANCE.pin
          ? { ...i, placement: { origin: [20, 20, 0], z: [0, 0, 1], x: [1, 0, 0] } }
          : i,
      ),
      mates: [
        {
          id: fid('MCYL'),
          name: 'Cylindrical 1',
          type: 'cylindrical',
          a: {
            ref: { name: `F${fid('APCYL')}:face.side`, kind: 'face', path: [INSTANCE.pin] },
          },
          b: {
            ref: { name: `F${fid('APHOLE')}:face.side`, kind: 'face', path: [INSTANCE.plate] },
          },
        },
      ],
    },
  ],
});

/** `standDoc` with a head on the pin, so that it is a screw: 30 mm of shank, its head above. */
export function screwDoc(): WrenDoc {
  const doc = standDoc();
  const pin = doc.parts.find((p) => p.id === PIN);
  const shaft = pin?.features[0];
  if (!pin || shaft?.type !== 'primitive' || shaft.shape !== 'cylinder') throw new Error('no pin');
  pin.features.push({
    ...shaft,
    id: fid('APHEAD'),
    name: 'Head',
    op: 'add',
    radius: '8 mm',
    height: '6 mm',
    frame: { origin: [0, 0, 30], z: [0, 0, 1], x: [1, 0, 0] },
  });
  pin.rollbackIndex = pin.features.length;
  return doc;
}
