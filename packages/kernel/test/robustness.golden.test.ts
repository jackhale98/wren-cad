/**
 * Golden tests for cases where the kernel used to return a wrong solid and call it good:
 * "up to" far from the sketch origin, regions that cross themselves, holes under a ceiling.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Feature, FeatureInputs, Frame, SketchEntity } from '@wren-cad/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { WhittleKernelModule } from '../src/index';
import {
  boxFeature,
  boxValues,
  extrude,
  frameAt,
  indexOf,
  loadVariant,
  names,
  profileRefs,
  type RawFeatureResult,
  rect,
  relClose,
  Session,
  sketch,
  sketchInputs,
  suiteTitle,
  VARIANTS,
  variantBuilt,
} from './helpers';

const SK = '01JRSKETCH0000000000000001';
const SK2 = '01JRSKETCH0000000000000002';
const EX = '01JREXTRUDE000000000000001';
const BOX = '01JRBOX0000000000000000001';
const CUT = '01JRBOX0000000000000000002';
const HO = '01JRHOLE000000000000000001';
const FI = '01JRFILLET0000000000000001';
const PI = Math.PI;

/** The plane z = c + x. */
const slope = (c: number): Frame => ({
  origin: [0, 0, c],
  z: [-Math.SQRT1_2, 0, Math.SQRT1_2],
  x: [0, 1, 0],
});

const spline = (poles: [number, number][], periodic: boolean): SketchEntity[] => [
  ...poles.map(
    ([x, y], i) => ({ id: `q${i}`, kind: 'point', x, y, construction: false }) as SketchEntity,
  ),
  {
    id: 'S1',
    kind: 'bspline',
    poles: poles.map((_, i) => `q${i}`),
    degree: 3,
    periodic,
    construction: false,
  } as SketchEntity,
];

const hole = (frames: Frame[], extra: Partial<Record<string, unknown>> = {}): Feature =>
  ({
    id: HO,
    type: 'hole',
    name: 'Hole',
    suppressed: false,
    points: frames.map((_, i) => ({ name: `S${SK}:p(h${i})`, kind: 'vertex' })),
    face: { name: 'face', kind: 'face' },
    standard: 'ISO',
    kind: 'simple',
    size: 'M6',
    fit: 'normal',
    end: { kind: 'blind', depth: '5' },
    ...extra,
  }) as unknown as Feature;

const holeInputs = (
  target: number,
  frames: Frame[],
  values: Record<string, number>,
): FeatureInputs => ({
  target,
  values,
  frames: Object.fromEntries(frames.map((f, i) => [`hole:${i}`, f])),
});

const down = (x: number, y: number, z: number): Frame => frameAt([x, y, z], [0, 0, -1], [1, 0, 0]);

for (const { variant } of VARIANTS) {
  describe.skipIf(!variantBuilt(variant))(suiteTitle('robustness', variant), () => {
    let k: WhittleKernelModule;
    let s: Session;
    let baseline = 0;

    beforeAll(async () => {
      k = await loadVariant(variant);
      baseline = k.liveHandleCount();
    }, 60_000);

    afterEach(() => {
      s?.releaseAll();
      expect(k.liveHandleCount()).toBe(baseline);
    });

    afterAll(() => {
      if (k) expect(k.liveHandleCount()).toBe(baseline);
    });

    const session = () => {
      s = new Session(k);
      return s;
    };
    const region = (ss: Session, id: string, entities: SketchEntity[], plane?: Frame) =>
      ss.exec(sketch(id, entities), sketchInputs(plane));
    const upTo = (
      profile: RawFeatureResult,
      target: Frame,
      direction: 'normal' | 'reverse' = 'normal',
    ): [Feature, FeatureInputs] => [
      extrude(EX, { end: 'upTo', direction }),
      { values: {}, refs: profileRefs(profile.shape, [0]), frames: { upTo: target } },
    ];

    describe('extrude up to a tilted plane', () => {
      it('reaches the plane when the profile is far from the sketch origin', () => {
        const ss = session();
        const sk = region(ss, SK, rect(100, 0, 110, 10));
        // Height 5 + x over x = 100…110, 10 deep: 100 · 110.
        const r = ss.exec(...upTo(sk, slope(5)));
        const m = ss.mass(r.shape);
        relClose(m.volume, 11_000, 1e-7);
        expect(m.faceCount).toBe(6);
        relClose(m.bbox.max[2], 115, 1e-6);
        expect(names(r, 'face')).toContain(`F${EX}:end`);
        expect(names(r, 'face')).toContain(`F${EX}:start`);
      });

      it('keeps the profile’s side when the plane passes between it and the sketch origin', () => {
        const ss = session();
        const sk = region(ss, SK, rect(100, 0, 110, 10));
        const r = ss.exec(...upTo(sk, slope(-50)));
        relClose(ss.mass(r.shape).volume, 5_500, 1e-7);
        relClose(ss.mass(r.shape).bbox.min[2], 0, 1e-6);
      });

      it('works in reverse and refuses a plane behind the sketch', () => {
        const ss = session();
        const sk = region(ss, SK, rect(0, 0, 10, 10));
        // z = x − 20 lies below the sketch: 20 − x deep, 100 · 15.
        const r = ss.exec(...upTo(sk, slope(-20), 'reverse'));
        relClose(ss.mass(r.shape).volume, 1_500, 1e-7);
        const behind = ss.fail(...upTo(sk, slope(-20)));
        expect(behind.message).toContain('behind the sketch');
      });

      it('refuses a plane the extrude runs along, or all but', () => {
        const ss = session();
        const sk = region(ss, SK, rect(0, 0, 10, 10));
        const wall = (x: number, tilt = 0) =>
          frameAt([x, 0, 0], [Math.cos(tilt), 0, -Math.sin(tilt)], [0, 1, 0]);
        for (const at of [
          wall(50),
          wall(5),
          wall(-50),
          wall(10),
          wall(50, 1e-7),
          wall(50, -1e-7),
          wall(50, 6e-17),
        ]) {
          const e = ss.fail(...upTo(sk, at));
          expect(e.code).toBe('INVALID_INPUT');
          expect(e.message).toContain('parallel to the extrude direction');
        }
      });

      it('a plane that crosses the profile keeps only the part in front of it', () => {
        const ss = session();
        const sk = region(ss, SK, rect(0, 0, 10, 10));
        // z = x − 5 is above the sketch for x > 5 only: a 5 × 5 / 2 triangle, 10 deep.
        const r = ss.exec(...upTo(sk, slope(-5)));
        relClose(ss.mass(r.shape).volume, 125, 1e-7);
      });
    });

    it('extrude up to a parallel plane ends every region on it, whatever plane it is in', () => {
      const ss = session();
      const low = region(ss, SK, rect(0, 0, 10, 10));
      const high = region(ss, SK2, rect(20, 0, 30, 10), frameAt([0, 0, 8]));
      const r = ss.exec(extrude(EX, { end: 'upTo', profiles: 2 }), {
        values: {},
        refs: {
          '/profile/0': { shape: low.shape, kind: 'face', index: 0 },
          '/profile/1': { shape: high.shape, kind: 'face', index: 0 },
        },
        frames: { upTo: frameAt([0, 0, 20]) },
      });
      const m = ss.mass(r.shape);
      relClose(m.volume, 100 * 20 + 100 * 12, 1e-9);
      relClose(m.bbox.max[2], 20, 1e-6);
    });

    describe('regions that cross themselves', () => {
      const bow: [number, number][] = [
        [0, 0],
        [20, 20],
        [20, 0],
        [0, 20],
      ];
      const loop: [number, number][] = [
        [0, 0],
        [30, 30],
        [-10, 30],
        [20, 0],
      ];

      it('refuses a closed spline in a figure of eight', () => {
        const ss = session();
        const sk = region(ss, SK, spline(bow, true));
        const e = ss.fail(extrude(EX), {
          values: { '/end/depth': 5 },
          refs: profileRefs(sk.shape, [0]),
        });
        expect(e.message).toContain('crosses itself');
      });

      it('refuses a looped open spline closed by a line, for every body operation', () => {
        const ss = session();
        const sk = region(ss, SK, [
          ...spline(loop, false),
          { id: 'L', kind: 'line', start: 'q3', end: 'q0', construction: false } as SketchEntity,
        ]);
        const body = ss.exec(boxFeature(BOX, frameAt([-20, -20, -5])), boxValues(60, 60, 20));
        for (const op of ['cut', 'add', 'intersect'] as const) {
          const e = ss.fail(extrude(EX, { op }), {
            values: { '/end/depth': 5 },
            target: body.shape,
            refs: profileRefs(sk.shape, [0]),
          });
          expect(e.message).toContain('crosses itself');
        }
      });

      it('still accepts a plain closed spline', () => {
        const ss = session();
        const sk = region(
          ss,
          SK,
          spline(
            [
              [0, 0],
              [20, 0],
              [20, 20],
              [0, 20],
            ],
            true,
          ),
        );
        const r = ss.exec(extrude(EX), {
          values: { '/end/depth': 5 },
          refs: profileRefs(sk.shape, [0]),
        });
        const m = ss.mass(r.shape);
        expect(m.volume).toBeGreaterThan(0);
        relClose(m.volume, ss.mass(sk.shape).area * 5, 1e-6);
      });
    });

    it('a small cut in a very large body is not reported as missing it', () => {
      const ss = session();
      const body = ss.exec(boxFeature(BOX), boxValues(2000, 1000, 1000));
      const r = ss.exec(boxFeature(CUT, frameAt([10, 10, 999]), 'cut'), {
        ...boxValues(1, 1, 2),
        target: body.shape,
      });
      expect(r.warnings ?? []).toEqual([]);
      const miss = ss.exec(boxFeature(CUT, frameAt([10, 10, 1500]), 'cut'), {
        ...boxValues(1, 1, 2),
        target: body.shape,
      });
      expect(miss.warnings?.[0]?.message).toContain('does not touch');
    });

    describe('hole starts at its face', () => {
      /** 60 × 40 × 30 block with a slot from z = 10 to z = 10 + gap, open at both ends. */
      const slotted = (ss: Session, gap: number) => {
        const block = ss.exec(boxFeature(BOX), boxValues(60, 40, 30));
        return ss.exec(boxFeature(CUT, frameAt([-1, -1, 10]), 'cut'), {
          ...boxValues(62, 42, gap),
          target: block.shape,
        });
      };

      it('drilled in a slot’s floor, it leaves the ceiling alone', () => {
        const ss = session();
        const body = slotted(ss, 8);
        const at = [down(30, 20, 10)];
        const r = ss.exec(
          hole(at),
          holeInputs(body.shape, at, { '/diameter': 10, '/end/depth': 5 }),
        );
        relClose(ss.mass(r.shape).volume, 60 * 40 * 22 - PI * 25 * 5, 1e-7);
      });

      it('counterbored and countersunk holes too', () => {
        const ss = session();
        const body = slotted(ss, 8);
        const at = [down(30, 20, 10)];
        const cbore = ss.exec(
          hole(at, { kind: 'counterbore' }),
          holeInputs(body.shape, at, {
            '/diameter': 6,
            '/end/depth': 8,
            '/counterbore/diameter': 12,
            '/counterbore/depth': 3,
          }),
        );
        relClose(ss.mass(cbore.shape).volume, 52_800 - PI * (36 * 3 + 9 * 5), 1e-7);
        const csink = ss.exec(
          hole(at, { kind: 'countersink' }),
          holeInputs(body.shape, at, {
            '/diameter': 6,
            '/end/depth': 8,
            '/countersink/diameter': 12,
            '/countersink/angle': PI / 2,
          }),
        );
        // Cone frustum r 6 → 3 over 3 mm, then Ø6 for the other 5 mm.
        relClose(ss.mass(csink.shape).volume, 52_800 - PI * (63 + 45), 1e-7);
        expect(names(csink, 'face')).toContain(`F${HO}:hole(S${SK}:p(h0)):csink`);
      });

      it('beside a boss, it does not cut into the boss', () => {
        const ss = session();
        const plate = ss.exec(boxFeature(BOX), boxValues(40, 40, 10));
        const body = ss.exec(boxFeature(CUT, frameAt([22, 0, 10]), 'add'), {
          ...boxValues(18, 40, 10),
          target: plate.shape,
        });
        const at = [down(20, 20, 10)];
        const r = ss.exec(
          hole(at),
          holeInputs(body.shape, at, { '/diameter': 10, '/end/depth': 5 }),
        );
        relClose(ss.mass(r.shape).volume, 16_000 + 7_200 - PI * 25 * 5, 1e-7);
      });

      /** A 40 × 40 × 10 plate with a wall from x = 22 and an R2 fillet between: its foot is at x = 20. */
      const filleted = (ss: Session) => {
        const plate = ss.exec(boxFeature(BOX), boxValues(40, 40, 10));
        const body = ss.exec(boxFeature(CUT, frameAt([22, 0, 10]), 'add'), {
          ...boxValues(18, 40, 10),
          target: plate.shape,
        });
        const edge = names(body, 'edge').find(
          (n) => n.includes(`F${BOX}:face.zmax`) && n.includes(`F${CUT}:face.xmin`),
        );
        if (!edge) throw new Error(names(body, 'edge').join('\n'));
        return ss.exec(
          {
            id: FI,
            type: 'fillet',
            name: 'Fillet',
            suppressed: false,
            edges: [{ name: edge, kind: 'edge' }],
            radius: '2',
          } as unknown as Feature,
          {
            target: body.shape,
            values: { '/radius': 2 },
            refs: {
              '/edges/0': { shape: body.shape, kind: 'edge', index: indexOf(body, edge, 'edge') },
            },
          },
        );
      };

      it.each(['simple', 'counterbore'])('%s: no lip of a fillet is left over the rim', (kind) => {
        const ss = session();
        const body = filleted(ss);
        const before = ss.mass(body.shape);
        const at = [down(15.5, 20, 10)]; // the rim, 5 mm out, is 0.5 mm under the fillet
        const cbore = kind === 'counterbore';
        const r = ss.exec(
          hole(at, { kind }),
          holeInputs(body.shape, at, {
            '/diameter': cbore ? 6 : 10,
            '/end/depth': 5,
            ...(cbore ? { '/counterbore/diameter': 10, '/counterbore/depth': 2 } : {}),
          }),
        );
        // What the fillet has over the hole: up to 0.064 mm high.
        let lip = 0;
        const n = 20_000;
        for (let i = 0; i < n; i++) {
          const x = 20 + (0.5 * (i + 0.5)) / n;
          lip +=
            2 * Math.sqrt(25 - (x - 15.5) ** 2) * (2 - Math.sqrt(4 - (x - 20) ** 2)) * (0.5 / n);
        }
        const drilled = cbore ? PI * (25 * 2 + 9 * 3) : PI * 25 * 5;
        const after = ss.mass(r.shape);
        expect(before.volume - after.volume).toBeCloseTo(drilled + lip, 5);
        expect(after.faceCount).toBe(before.faceCount + (cbore ? 4 : 2));
      });

      it('a rim that goes past the fillet leaves the wall behind it whole', () => {
        const ss = session();
        const body = filleted(ss);
        const at = [down(18, 20, 10)]; // the rim is at x = 23, the wall at x = 22
        const r = ss.exec(
          hole(at),
          holeInputs(body.shape, at, { '/diameter': 10, '/end/depth': 5 }),
        );
        relClose(ss.mass(r.shape).volume, ss.mass(body.shape).volume - PI * 25 * 5, 1e-7);
      });

      it('the tool that patterns copy stops short of the ceiling too', () => {
        const ss = session();
        const body = slotted(ss, 8);
        const at = [down(15, 20, 10)];
        const tool = ss.exec(
          hole(at, { op: 'new' }),
          holeInputs(body.shape, at, { '/diameter': 10, '/end/depth': 5 }),
        );
        // Half the 8 mm gap, not the 10 mm a free-standing tool gets.
        relClose(ss.mass(tool.shape).volume, PI * 25 * (5 + 4), 1e-7);
        const open = ss.exec(boxFeature(BOX), boxValues(60, 40, 10));
        const free = ss.exec(
          hole(at, { op: 'new' }),
          holeInputs(open.shape, at, { '/diameter': 10, '/end/depth': 5 }),
        );
        relClose(ss.mass(free.shape).volume, PI * 25 * (5 + 10), 1e-7);
      });

      it('on a cylinder it still clears the rim', () => {
        const ss = session();
        const cyl = ss.exec(
          {
            id: BOX,
            type: 'primitive',
            shape: 'cylinder',
            name: 'Cylinder',
            suppressed: false,
            op: 'new',
            radius: '10',
            height: '40',
          } as unknown as Feature,
          { values: { '/radius': 10, '/height': 40 } },
        );
        const at = [frameAt([10, 0, 20], [-1, 0, 0], [0, 0, 1])];
        const r = ss.exec(
          hole(at, { end: { kind: 'throughAll' } }),
          holeInputs(cyl.shape, at, { '/diameter': 8 }),
        );
        const m = ss.mass(r.shape);
        // Top, bottom, outer wall and one bore: no sliver left over the rim.
        expect(m.faceCount).toBe(4);
        expect(indexOf(r, `F${HO}:hole(S${SK}:p(h0)):wall`, 'face')).toBeGreaterThanOrEqual(0);
      });
    });
  });
}
