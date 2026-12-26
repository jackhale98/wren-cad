import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_STRIDE,
  type ConnectorGeometry,
  connectorAt,
  packConnectors,
} from '../src/index';

const list: (ConnectorGeometry | null)[] = [
  { kind: 'plane', origin: [1, 2, 3], normal: [0, 0, 1] },
  null,
  { kind: 'axis', origin: [1 / 3, 0, 0], direction: [0, 1, 0], extent: [-2, 5], radius: 4 },
  { kind: 'axis', origin: [0, 0, 0], direction: [0, 0, 1], extent: [0, 0] },
  { kind: 'circle', center: [9, 8, 7], normal: [1, 0, 0], radius: 0.1 },
  { kind: 'line', a: [0, 0, 0], b: [1e6, 0, 1e-9] },
  { kind: 'sphere', center: [1, 1, 1], radius: 12 },
];

describe('packed mate geometry', () => {
  it('comes back exactly as it went in', () => {
    const table = packConnectors(list);
    expect(table.values).toHaveLength(list.length * CONNECTOR_STRIDE);
    expect(list.map((_, i) => connectorAt(table, i))).toEqual(list);
  });
  it('says null for an entry that is not there', () => {
    expect(connectorAt(packConnectors(list), 99)).toBeNull();
    expect(connectorAt(packConnectors([]), 0)).toBeNull();
  });
});
