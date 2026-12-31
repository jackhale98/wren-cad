import type { MeshBuffers, RegenResult, WrenDoc } from '@wren-cad/contracts';
import { packConnectors } from '@wren-cad/contracts';
import { newDoc, projectCodec } from '@wren-cad/document';
import { describe, expect, it } from 'vitest';
import { docKey } from './content-key';
import {
  decodeRecord,
  encodeRecord,
  isRecord,
  type PartRecord,
  partKey,
  recordBytes,
  recordOf,
  recordPath,
} from './part-record';

const mesh = (offset = 0): MeshBuffers => ({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, offset]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  faceRanges: new Uint32Array([0, 1]),
  edgePositions: new Float32Array([0, 0, 0, 1, 0, 0]),
  edgeRanges: new Uint32Array([0, 2]),
  vertexPositions: new Float32Array([0, 0, 0]),
  faceNames: ['F1:face.top'],
  edgeNames: ['F1:edge(a|b)', 'Kante „ü“ $'],
  bbox: { min: [0, 0, 0], max: [1, 1, offset] },
});
const mass = { volume: 8, area: 24, centroid: [1, 1, 1] };

const result = {
  partId: 'P',
  revision: 4,
  features: [],
  bodies: [{ id: 'B01J#0', shape: 7, mesh: mesh(0.5), massProperties: mass }],
  sketches: [
    {
      featureId: 'S',
      curves: [{ entity: 'e', points: new Float32Array([0, 0, 0, 1, 2, 3]), construction: false }],
      regions: [{ name: 'R', mesh: mesh() }],
      frame: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
    },
  ],
  totalMs: 1,
  cache: { hits: 0, misses: 1 },
} as unknown as RegenResult;

const full = (): PartRecord => ({
  ...recordOf('k', result, true),
  connectors: [
    {
      bodyId: 'B01J#0',
      faces: packConnectors([{ kind: 'plane', origin: [0, 0, 0.5], normal: [0, 0, 1] }]),
      edges: packConnectors([{ kind: 'line', a: [0, 0, 0], b: [1, 0, 0] }, null]),
      vertexNames: ['F1:v'],
      vertices: new Float64Array([0.1, 0.2, 0.3]),
    },
  ],
});

describe('the shape of a part as bytes', () => {
  it('comes back as it was, double precision included, from unaligned bytes', () => {
    const record = full();
    const bytes = encodeRecord(record);
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('WPR1');
    const shifted = new Uint8Array(bytes.byteLength + 1); // zip entries are not aligned
    shifted.set(bytes, 1);
    expect(decodeRecord(shifted.subarray(1))).toEqual(record);
    expect(recordBytes(record)).toBeGreaterThan(250);
    expect(recordBytes(record)).toBeLessThanOrEqual(bytes.byteLength + 64);
  });

  it('says which features did not work, and what the others wait for', () => {
    const cause = (featureId: string) => ({ cause: { featureId, kind: 'failed' } });
    const features = [
      { featureId: 'a', state: 'ok' },
      { featureId: 'b', state: 'error' },
      { featureId: 'c', state: 'blocked', ...cause('b') },
      { featureId: 'd', state: 'blocked', ...cause('c') },
      { featureId: 'e', state: 'suppressed' },
    ] as RegenResult['features'];
    const record = recordOf('k', { ...result, features }, false);
    expect(record.broken).toEqual([
      { featureId: 'b', state: 'error' },
      { featureId: 'c', state: 'blocked', by: 'b' },
      { featureId: 'd', state: 'blocked', by: 'b' },
    ]);
    expect(decodeRecord(encodeRecord(record))).toEqual(record);
    expect(isRecord({ ...record, broken: [null] })).toBe(false);
    expect(full()).not.toHaveProperty('broken');
  });

  it('keeps no handles, regions or a mass that is still being worked out', () => {
    expect(full().bodies[0]).toEqual({ id: 'B01J#0', mesh: mesh(0.5), massProperties: mass });
    expect(full().sketches[0]?.regions).toEqual([]);
    expect(recordOf('k', result, false).bodies[0]).toEqual({ id: 'B01J#0', mesh: mesh(0.5) });
  });

  it('is null for anything that is not a whole record', () => {
    const bytes = encodeRecord(full());
    for (const n of [0, 3, 7, 40, bytes.byteLength - 8])
      expect(decodeRecord(bytes.slice(0, n)), String(n)).toBeNull();
    expect(decodeRecord(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBeNull();
    const without = (change: (r: PartRecord) => void) => {
      const r = full();
      change(r);
      return decodeRecord(encodeRecord(r));
    };
    expect(without((r) => delete (r as Partial<PartRecord>).references)).toBeNull();
    expect(without((r) => Object.assign(r.bodies[0] ?? {}, { mesh: {} }))).toBeNull();
    expect(without((r) => Object.assign(r.connectors?.[0] ?? {}, { faces: null }))).toBeNull();
    expect(isRecord(undefined)).toBe(false);
    expect(isRecord({ key: 'k', bodies: [null], sketches: [], references: [] })).toBe(false);
  });

  it('travels in a .wrencad file', () => {
    const files = new Map([[recordPath('P'), encodeRecord(full())]]);
    const { cache } = projectCodec.fromWren(projectCodec.toWren(newDoc({ name: 'A' }), files));
    expect(decodeRecord(cache.get('parts/P.bin') ?? new Uint8Array())).toEqual(full());
    expect(recordPath('P', 'C/../1')).toBe('parts/P.C____1.bin');
  });
});

describe('keys', () => {
  it('a document key covers the parameters and parts, not names and times', () => {
    const doc = newDoc({ name: 'A', firstPart: 'P' });
    const key = docKey(doc);
    expect(docKey({ ...doc, meta: { ...doc.meta, name: 'B', modified: 'x' } })).toBe(key);
    expect(docKey({ ...doc, params: [{ id: 'x', name: 'w', expr: '1 mm' }] })).not.toBe(key);
  });

  it('a part key covers what the part is made from', () => {
    const doc = newDoc({ name: 'A', firstPart: 'P' });
    const id = doc.parts[0]?.id ?? '';
    const key = partKey(doc, id);
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    const other: WrenDoc = { ...doc, params: [{ id: 'x', name: 'w', expr: '1 mm' }] };
    expect(partKey(other, id)).toBe(key); // no feature reads `w`
    expect(partKey({ ...doc, units: { ...doc.units, length: 'in' } }, id)).not.toBe(key);
    expect(partKey(doc, 'gone')).toBeNull();
  });
});
