import { describe, expect, it } from 'vitest';
import type { PartRecord } from '../doc/part-record';
import { holesLike, mayHaveMore } from './holes';
import { type HoleSpec, plate } from './testing-holes';

const rims = (r: PartRecord, name = 'H0.rim') =>
  holesLike(r, { kind: 'edge', name }).map((h) => h.name);
const walls = (r: PartRecord, name = 'H0.wall') =>
  holesLike(r, { kind: 'face', name }).map((h) => h.name);

describe('the other holes like a picked one', () => {
  it('has the same radius and starts on the same side; the nearest is first', () => {
    const r = plate([
      { at: [0, 0] },
      { at: [50, 0] },
      { at: [20, 0] },
      { at: [30, 30], radius: 4 },
    ]);
    expect(rims(r)).toEqual(['H2.rim', 'H1.rim']);
    expect(rims(r, 'H1.far')).toEqual(['H2.far', 'H0.far']);
    expect(walls(r)).toEqual(['H2.wall', 'H1.wall']);
    expect(rims(r, 'H3.rim')).toEqual([]);
    expect(holesLike(r, { kind: 'edge', name: 'H0.rim' })[0]).toEqual({
      name: 'H2.rim',
      center: [20, 0, 10],
      reversed: false,
      near: true,
    });
    expect(holesLike(r, { kind: 'face', name: 'H0.wall' })[0]).toMatchObject({
      center: [20, 0, 5],
      near: true,
    });
  });

  it('those that start in another flat face come after, and are not near', () => {
    const r = plate([
      { at: [0, 0], z: [10, 4] },
      { at: [20, 0], z: [6, 2] },
      { at: [50, 0], z: [10, 5] },
    ]);
    const found = holesLike(r, { kind: 'edge', name: 'H0.rim' });
    expect(found.map((h) => [h.name, h.near])).toEqual([
      ['H2.rim', true],
      ['H1.rim', false],
    ]);
  });

  it('takes a rim for the same whichever way the kernel turned its circle', () => {
    const r = plate([{ at: [0, 0] }, { at: [20, 0], against: true }]);
    const [other, ...rest] = holesLike(r, { kind: 'edge', name: 'H0.rim' });
    expect(other).toMatchObject({ name: 'H1.rim', reversed: true, near: true });
    expect(rest).toEqual([]);
    expect(holesLike(r, { kind: 'face', name: 'H0.wall' })).toMatchObject([
      { name: 'H1.wall', reversed: true, center: [20, 0, 5] },
    ]);
  });

  it('no pin, no bottom of a blind hole, no end of a slot', () => {
    const r = plate([
      { at: [0, 0] },
      { at: [20, 0], z: [10, 16], solid: true, ends: ['out', 'in'] }, // stands on the top face
      { at: [40, 0], z: [10, 4], ends: ['out', 'in'] }, // blind: its rim counts, its bottom not
      { at: [60, 0], sweep: Math.PI },
    ]);
    expect(rims(r)).toEqual(['H2.rim']);
    expect(walls(r)).toEqual(['H2.wall']);
    expect(rims(r, 'H3.rim')).toEqual([]);
  });

  it('goes from pin to pin as well', () => {
    const pin = { z: [10, 16], solid: true, ends: ['out', 'in'] } as const;
    const of = (at: [number, number]) =>
      ({ at, ...pin, z: [10, 16], ends: ['out', 'in'] }) as HoleSpec;
    const r = plate([of([0, 0]), { at: [20, 0] }, of([40, 0])]);
    expect(rims(r, 'H0.far')).toEqual(['H2.far']);
    expect(walls(r)).toEqual(['H2.wall']);
  });

  it('a hole in two halves is one hole', () => {
    const r = plate([{ at: [0, 0], halves: true }, { at: [20, 0], halves: true }, { at: [40, 0] }]);
    expect(rims(r, 'H0.rim.1')).toEqual(['H1.rim.0', 'H2.rim']);
    expect(walls(r, 'H0.wall.0')).toEqual(['H1.wall.0', 'H2.wall']);
  });

  it('a name that two places have is no name', () => {
    const r = plate([{ at: [0, 0] }, { at: [20, 0] }, { at: [40, 0] }]);
    const { mesh } = r.bodies[0] as PartRecord['bodies'][number];
    mesh.edgeNames = mesh.edgeNames.map((n) => (n === 'H1.far' ? 'H1.rim' : n));
    expect(rims(r)).toEqual(['H2.rim']);
  });

  it('is asked cheaply first', () => {
    const r = plate([{ at: [0, 0] }, { at: [20, 0] }, { at: [50, 50], radius: 7 }]);
    expect(mayHaveMore(r, { kind: 'edge', name: 'H0.rim' })).toBe(true);
    expect(mayHaveMore(r, { kind: 'edge', name: 'H2.rim' })).toBe(false);
    expect(mayHaveMore(r, { kind: 'face', name: 'top' })).toBe(false);
    expect(mayHaveMore(r, { kind: 'vertex', name: 'x' })).toBe(false);
  });
});
