import type { ConnectorGeometry, Frame, MeshBuffers, Vec3 } from '@wren-cad/contracts';
import { connectorFrame, IDENTITY_FRAME } from '@wren-cad/document';
import { describe, expect, it } from 'vitest';
import { type FitSide, freeSide, inFrameOf } from './fit';

/** A solid of revolution about z, from its closed profile of [radius, height]. */
function turned(profile: [number, number][], sides = 24): MeshBuffers {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let k = 0; k < sides; k++) {
    const angle = (2 * Math.PI * k) / sides;
    for (const [r, z] of profile) positions.push(r * Math.cos(angle), r * Math.sin(angle), z);
  }
  const n = profile.length;
  for (let k = 0; k < sides; k++) {
    for (let i = 0; i < n; i++) {
      const [a, b] = [k * n + i, k * n + ((i + 1) % n)];
      const [c, d] = [a, b].map((v) => (v + n) % (sides * n)) as [number, number];
      indices.push(a, b, d, a, d, c);
    }
  }
  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
  } as MeshBuffers;
}
/** An M5 screw, the underside of its head at z = 0, the shank below. */
const SCREW = turned([
  [0, -16],
  [2.5, -16],
  [2.5, 0],
  [4.25, 0],
  [4.25, 5],
  [0, 5],
]);
const plate = (hole: number, thick = 8) =>
  turned([
    [hole, 0],
    [30, 0],
    [30, thick],
    [hole, thick],
  ]);
const pin = (r: number, length = 30) =>
  turned([
    [0, 0],
    [r, 0],
    [r, length],
    [0, length],
  ]);
const circle = (radius: number, z: number, up = 1): ConnectorGeometry => ({
  kind: 'circle',
  center: [0, 0, z],
  normal: [0, 0, up],
  radius,
});
const side = (mesh: MeshBuffers, geometry: ConnectorGeometry, frame: Frame = IDENTITY_FRAME) => {
  const place = connectorFrame(geometry) as Frame;
  return { geometry, bodies: [inFrameOf(place, mesh, frame)] } satisfies FitSide;
};
const none = { flipped: 0, straight: 0 };
/** Which way the part's own +z points when it is on the other one: the axis turns over or not. */
const up = (a: FitSide, b: FitSide, turns = none) => {
  const flip = freeSide(a, b, turns);
  if (flip === undefined) return undefined;
  const z = (s: FitSide): number => ((s.geometry as { normal: Vec3 }).normal[2] > 0 ? 1 : -1);
  return z(a) * z(b) * (flip ? -1 : 1);
};

describe('the side a component goes on', () => {
  it('a screw goes into the hole, by either edge of its head and whichever way edges run', () => {
    for (const r of [2.5, 4.25]) {
      for (const [a, b] of [
        [1, 1],
        [1, -1],
        [-1, 1],
        [-1, -1],
      ]) {
        const screw = side(SCREW, circle(r, 0, a));
        expect(up(screw, side(plate(2.75), circle(2.75, 8, b)))).toBe(1); // from above
        expect(up(screw, side(plate(2.75), circle(2.75, 0, b)))).toBe(-1); // from below
      }
    }
  });

  it('also into thin sheet, and the sheet onto the screw', () => {
    const screw = side(SCREW, circle(2.5, 0));
    const sheet = side(plate(2.75, 1.5), circle(2.75, 1.5));
    expect(up(screw, sheet)).toBe(1);
    expect(up(sheet, screw)).toBe(1);
    expect(up(screw, sheet, { flipped: 3, straight: 1 })).toBe(1);
  });

  it('two plates lie on each other, not in each other', () => {
    expect(up(side(plate(5), circle(5, 8)), side(plate(5), circle(5, 8)))).toBe(-1);
    expect(up(side(plate(5), circle(5, 0)), side(plate(5), circle(5, 8)))).toBe(1);
  });

  it('a pin may stand in a hole or on it: that is left to where it is now', () => {
    expect(up(side(pin(5), circle(5, 0)), side(plate(5), circle(5, 8)))).toBeUndefined();
    expect(up(side(pin(5), circle(5, 0)), side(plate(5.2), circle(5.2, 0)))).toBeUndefined();
  });

  it('does not depend on where the components are, and says nothing about what is not round', () => {
    const place: Frame = { origin: [40, -7, 3], z: [0, 1, 0], x: [1, 0, 0] };
    const screw = side(SCREW, circle(4.25, 0));
    const at = side(
      plate(2.75),
      { kind: 'circle', center: [40, 5, 3], normal: [0, 1, 0], radius: 2.75 },
      {
        ...place,
        origin: [40, -3, 3],
      },
    );
    expect(freeSide(screw, at, none)).toBe(false);
    const edge: ConnectorGeometry = { kind: 'line', a: [0, 0, 0], b: [0, 0, 5] };
    expect(freeSide(side(SCREW, edge), side(plate(5), edge), none)).toBeUndefined();
  });
});
