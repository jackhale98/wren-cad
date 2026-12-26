/**
 * Two parts that go together (M6 6.3): a 40 × 40 × 10 mm plate with a 10 mm hole in its middle, and
 * a 30 mm long pin that fits the hole. Both start at their own origin; the pin stands on it.
 */

import type { Feature, WrenDoc } from '@wren-cad/contracts';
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
