/**
 * Goldens of composed shapes in the drawing kernel (M6 6.6, ADR-118): several placed parts drawn
 * as one. What a body on its own never shows and an assembly is full of: a pin of exactly the
 * diameter of its hole, a screw larger than the hole it is modelled in, copies of one part, turned
 * parts, and a section that cuts through parts that touch or overlap. Expected values are worked
 * out from the numbers of the parts, never copied from the kernel.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type {
  ComposedShape,
  Frame,
  Id,
  KernelVariant,
  ProjectedCurve,
  ShapeForDrawing,
  Vec2,
  Vec3,
  ViewProjection,
  ViewProjectionRequest,
} from '@wren-cad/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDrawingKernelApi, type DrawingWorkerApi } from '../src/drawing/api';
import type { DrawingInitModule } from '../src/drawing/facade';
import { loadVariant, ok, type RawFeatureResult, Session, variantBuilt } from './helpers';

const drawingDist = fileURLToPath(new URL('../drawing/dist/', import.meta.url));
const DRAWING_INIT: Record<KernelVariant, string> = {
  single: 'init.single.js',
  threaded: 'init.multi.js',
};
const drawingBuilt = (v: KernelVariant) => existsSync(`${drawingDist}${DRAWING_INIT[v]}`);
const loadDrawing = (v: KernelVariant) => () =>
  import(pathToFileURL(`${drawingDist}${DRAWING_INIT[v]}`).href) as Promise<DrawingInitModule>;

const r2 = Math.SQRT2;
const r6 = Math.sqrt(6);
const ISO = { x: [1 / r2, 1 / r2, 0] as Vec3, y: [-1 / r6, 1 / r6, 2 / r6] as Vec3 };
const FRONT = { x: [1, 0, 0] as Vec3, y: [0, 0, 1] as Vec3 };
const TOP = { x: [1, 0, 0] as Vec3, y: [0, 1, 0] as Vec3 };
const BOTTOM = { x: [1, 0, 0] as Vec3, y: [0, -1, 0] as Vec3 };
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const seen = (f: { x: Vec3; y: Vec3 }, p: Vec3): Vec2 => [dot(p, f.x), dot(p, f.y)];

const at = (origin: Vec3, z: Vec3 = [0, 0, 1], x: Vec3 = [1, 0, 0]): Frame => ({ origin, z, x });

/** A 40 × 40 × 10 plate with a hole of radius 5 through its middle at (20, 20). */
const PLATE = 'plate';
const C: Vec3 = [20, 20, 0];

const MAIN_BUILT = variantBuilt('single');

for (const variant of ['single', 'threaded'] as const) {
  const built = MAIN_BUILT && drawingBuilt(variant);
  const title = built
    ? `drawing kernel golden, assemblies (${variant})`
    : `drawing kernel golden, assemblies (${variant}) — SKIPPED: build packages/kernel/dist and drawing/dist`;

  describe.skipIf(!built)(title, () => {
    let api: DrawingWorkerApi;
    let s: Session;
    const parts = new Map<string, ShapeForDrawing>();

    beforeAll(async () => {
      const k = await loadVariant('single');
      s = new Session(k);
      let n = 0;
      const primitive = (rest: object, values: Record<string, number>, target?: number) =>
        s.exec(
          {
            id: `01J${n++}`,
            name: 'F',
            suppressed: false,
            type: 'primitive',
            op: target === undefined ? 'new' : 'cut',
            ...rest,
          },
          { values, ...(target === undefined ? {} : { target }) },
        );
      const cylinder = (radius: number, height: number, origin: Vec3 = [0, 0, 0], from?: number) =>
        primitive(
          { shape: 'cylinder', radius: `${radius}`, height: `${height}`, frame: at(origin) },
          { '/radius': radius, '/height': height },
          from,
        );
      const box = (dx: number, dy: number, dz: number) =>
        primitive(
          { shape: 'box', dx: `${dx}`, dy: `${dy}`, dz: `${dz}` },
          { '/dx': dx, '/dy': dy, '/dz': dz },
        );
      const save = (key: string, r: RawFeatureResult) => {
        const ex = ok<{ path: string }>(
          k.exportShapes(JSON.stringify([{ shape: r.shape, name: key }]), 'brep', '{}'),
        );
        const brep = k.FS.readFile(ex.path, { encoding: 'binary' }).slice();
        k.FS.unlink(ex.path);
        const names = (kind: 'edge' | 'face') => {
          const out: string[] = [];
          for (const x of r.naming) if (x.kind === kind) out[x.index] = x.name;
          return Array.from(out, (x) => x ?? '');
        };
        parts.set(key, {
          key,
          brep,
          edgeNames: names('edge'),
          faceNames: names('face'),
          bounds: s.mass(r.shape).bbox,
        });
      };
      save(PLATE, cylinder(5, 10, C, box(40, 40, 10).shape));
      save('solid', box(40, 40, 10));
      save('pin', cylinder(5, 30));
      save('press', cylinder(5.001, 30));
      save('screw', cylinder(5.5, 30));
      save('short', cylinder(5, 5));
      save('post', cylinder(8, 20));
      save('small', cylinder(2, 14));
      api = createDrawingKernelApi({
        variants: {
          single: { load: loadDrawing('single') },
          threaded: { load: loadDrawing('threaded') },
        },
        canUseThreads: () => variant === 'threaded',
      });
      const info = await api.init({ variant });
      if (!info.ok) throw new Error(JSON.stringify(info.error));
      for (const p of parts.values()) expect(await api.loadShape(p)).toEqual({ ok: true });
    }, 120_000);

    afterAll(async () => {
      for (const key of parts.keys()) await api?.releaseShape(key);
    });

    type Placed = [part: string, path: Id[], placement: Frame];

    async function draw(
      placed: Placed[],
      view: Partial<ViewProjectionRequest> & { frame: ViewProjectionRequest['frame'] },
    ): Promise<ViewProjection> {
      const key = JSON.stringify(placed);
      const shape: ComposedShape = {
        key,
        parts: placed.map(([shapeKey, path, placement]) => ({ shapeKey, path, placement })),
        bounds: { min: [-60, -60, -60], max: [160, 160, 60] },
      };
      const made = await api.composeShape(shape);
      if (!made.ok) throw new Error(JSON.stringify(made.error));
      const r = await api.project({
        shapeKey: key,
        quality: 'exact',
        hidden: false,
        smooth: false,
        ...view,
      });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      return r.value;
    }

    const of = (v: ViewProjection, id: Id, more: Partial<ProjectedCurve> = {}) =>
      v.curves.filter(
        (c) =>
          c.path?.at(-1) === id &&
          Object.entries(more).every(([k, x]) => c[k as keyof ProjectedCurve] === x),
      );
    /** The spans of upright lines at `x`, low end first. */
    const upright = (curves: readonly ProjectedCurve[], x: number): Vec2[] =>
      curves
        .flatMap(({ curve: c }): Vec2[] =>
          c.kind === 'line' && Math.abs(c.a[0] - x) < 1e-6 && Math.abs(c.b[0] - x) < 1e-6
            ? [[Math.min(c.a[1], c.b[1]), Math.max(c.a[1], c.b[1])]]
            : [],
        )
        .sort((a, b) => a[0] - b[0]);
    /** How much of the ellipses and circles around `centre` is drawn, in turns. */
    const turns = (curves: readonly ProjectedCurve[], centre: Vec2): number =>
      curves.reduce((sum, { curve: c }) => {
        if (c.kind !== 'ellipse' && c.kind !== 'arc') return sum;
        if (Math.hypot(c.center[0] - centre[0], c.center[1] - centre[1]) > 1e-6) return sum;
        return sum + (c.end - c.start) / (2 * Math.PI);
      }, 0);
    const spans = (got: Vec2[], want: Vec2[], digits = 4) => {
      expect(got).toHaveLength(want.length);
      got.forEach((g, i) => {
        expect(g[0]).toBeCloseTo((want[i] as Vec2)[0], digits);
        expect(g[1]).toBeCloseTo((want[i] as Vec2)[1], digits);
      });
    };

    const [cx] = seen(ISO, C);
    const height = (z: number) => seen(ISO, [20, 20, z])[1];
    const rim = seen(ISO, [20, 20, 10]);

    describe('a pin in a hole of the plate, seen from a corner', () => {
      const pinned = (pin: string, quality: 'exact' | 'draft' = 'exact') =>
        draw(
          [
            [PLATE, ['P'], at([0, 0, 0])],
            [pin, ['Q'], at([20, 20, -5])],
          ],
          { frame: ISO, quality },
        );

      it('of exactly its diameter: the back of the rim is behind the pin', async () => {
        const v = await pinned('pin');
        expect(turns(of(v, 'P'), rim)).toBeCloseTo(0.5, 5);
        for (const x of [cx - 5, cx + 5]) {
          spans(upright(of(v, 'Q', { edge: 'outline' }), x), [[height(10), height(25)]]);
        }
        expect(turns(of(v, 'Q'), seen(ISO, [20, 20, 25]))).toBeCloseTo(1, 5);
        expect(turns(of(v, 'Q'), seen(ISO, [20, 20, -5]))).toBe(0);
      });

      it('pressed in: the same, although the two overlap', async () => {
        const v = await pinned('press');
        expect(turns(of(v, 'P'), rim)).toBeCloseTo(0.5, 2);
        for (const x of [cx - 5.001, cx + 5.001]) {
          spans(upright(of(v, 'Q', { edge: 'outline' }), x), [[height(10), height(25)]], 3);
        }
      });

      it('a screw wider than its hole: stops where it goes into the plate', async () => {
        const v = await pinned('screw');
        for (const x of [cx - 5.5, cx + 5.5]) {
          spans(upright(of(v, 'Q', { edge: 'outline' }), x), [[height(10), height(25)]], 3);
        }
        expect(turns(of(v, 'P'), rim)).toBeCloseTo(0, 5); // inside the screw
      });

      it('the hidden lines are the rest of each edge, not a second copy', async () => {
        for (const pin of ['pin', 'press', 'screw']) {
          const v = await draw(
            [
              [PLATE, ['P'], at([0, 0, 0])],
              [pin, ['Q'], at([20, 20, -5])],
            ],
            { frame: ISO, hidden: true },
          );
          expect(turns(of(v, 'P'), rim), pin).toBeCloseTo(1, 6);
          expect(turns(of(v, 'Q'), seen(ISO, [20, 20, -5])), pin).toBeCloseTo(1, 6);
          const side = upright(
            of(v, 'Q', { edge: 'outline' }),
            cx + (pin === 'screw' ? 5.5 : pin === 'press' ? 5.001 : 5),
          );
          expect(
            side.reduce((n, [a, b]) => n + b - a, 0),
            pin,
          ).toBeCloseTo(height(25) - height(-5), 4);
        }
      });

      it('asks for nothing it was not asked for: no hidden lines', async () => {
        const v = await pinned('pin');
        expect(v.curves.every((c) => c.role === 'visible')).toBe(true);
      });

      it('sunk in the hole: shows only what the mouth of the hole leaves', async () => {
        const v = await draw(
          [
            [PLATE, ['P'], at([0, 0, 0])],
            ['short', ['Q'], at(C)],
          ],
          { frame: ISO },
        );
        expect(turns(of(v, 'P'), rim)).toBeCloseTo(1, 5);
        // Its top is 5 below the mouth: half the angle where the two ellipses cross.
        const b = 5 / Math.sqrt(3);
        const half = Math.acos((height(10) - height(5)) / 2 / b);
        expect(turns(of(v, 'Q'), seen(ISO, [20, 20, 5]))).toBeCloseTo(half / Math.PI, 4);
        expect(of(v, 'Q', { edge: 'outline' })).toHaveLength(0);
      });
    });

    it('a post on the plate: its foot is drawn where it shows', async () => {
      const v = await draw(
        [
          ['solid', ['P'], at([0, 0, 0])],
          ['post', ['Q'], at([20, 20, 10])],
        ],
        { frame: ISO },
      );
      expect(turns(of(v, 'Q'), rim)).toBeCloseTo(0.5, 5);
      expect(turns(of(v, 'Q'), seen(ISO, [20, 20, 30]))).toBeCloseTo(1, 5);
    });

    it('one part twice, one of them turned over and one in a sub-assembly', async () => {
      const v = await draw(
        [
          [PLATE, ['A'], at([0, 0, 0])],
          [PLATE, ['S', 'B'], at([100, 0, 10], [0, 0, -1], [0, 1, 0])],
        ],
        { frame: TOP },
      );
      for (const [id, centre] of [
        ['A', [20, 20]],
        ['B', [120, 20]],
      ] as const) {
        const own = of(v, id);
        expect(own.filter((c) => c.curve.kind === 'line')).toHaveLength(4);
        expect(turns(own, centre as Vec2)).toBeCloseTo(1, 6);
      }
      expect(new Set(v.curves.map((c) => c.path?.join('/')))).toEqual(new Set(['A', 'S/B']));
      // The same names in both: the path tells them apart.
      const names = (id: Id) => new Set(of(v, id).map((c) => c.name));
      const plate = parts.get(PLATE) as ShapeForDrawing;
      for (const id of ['A', 'B']) {
        for (const name of names(id)) expect(plate.edgeNames).toContain(name);
      }
    });

    it('lying down: a turned pin keeps its shape', async () => {
      const v = await draw(
        [
          ['solid', ['P'], at([0, 0, 0])],
          ['pin', ['Q'], at([0, 20, 15], [1, 0, 0], [0, 0.6, 0.8])],
        ],
        { frame: TOP },
      );
      const long = of(v, 'Q', { edge: 'outline' })
        .flatMap(({ curve: c }) => (c.kind === 'line' ? [Math.abs(c.a[0] - c.b[0])] : []))
        .sort();
      expect(long).toHaveLength(2);
      for (const l of long) expect(l).toBeCloseTo(30, 5);
    });

    it('from below, the pin comes through', async () => {
      const v = await draw(
        [
          [PLATE, ['P'], at([0, 0, 0])],
          ['screw', ['Q'], at([20, 20, -5])],
        ],
        { frame: BOTTOM },
      );
      expect(turns(of(v, 'Q'), [20, -20])).toBeCloseTo(1, 6);
      expect(turns(of(v, 'P'), [20, -20])).toBe(0);
    });

    describe('a section through the middle', () => {
      const section = {
        cut: [
          [-10, 20, 0],
          [50, 20, 0],
        ] as Vec3[],
        along: [0, 0, 1] as Vec3,
        look: [0, 1, 0] as Vec3,
        depth: 'full' as const,
      };

      for (const [pin, r] of [
        ['pin', 5],
        ['screw', 5.5],
      ] as const) {
        it(`cuts each component by itself (${pin})`, async () => {
          const v = await draw(
            [
              [PLATE, ['P'], at([0, 0, 0])],
              [pin, ['Q'], at([20, 20, -5])],
            ],
            { frame: FRONT, section },
          );
          const faces = v.sectionFaces ?? [];
          // The plate on both sides of its hole, and the pin.
          expect(faces.map((f) => f.path?.[0]).sort()).toEqual(['P', 'P', 'Q']);
          for (const f of faces) expect(f.loops).toHaveLength(1);
          // The sides of the pin's cut face are the full length of the pin.
          for (const x of [20 - r, 20 + r]) {
            spans(upright(of(v, 'Q'), x), [[-5, 25]]);
          }
        });
      }

      it('leaves a component the cut does not reach as it is', async () => {
        const v = await draw(
          [
            [PLATE, ['P'], at([0, 0, 0])],
            ['small', ['Q'], at([20, 35, 10])],
          ],
          { frame: FRONT, section },
        );
        expect((v.sectionFaces ?? []).every((f) => f.path?.[0] === 'P')).toBe(true);
        for (const x of [18, 22]) spans(upright(of(v, 'Q'), x), [[10, 24]]);
      });

      describe('with a component that is left whole (ISO 128: a shaft)', () => {
        const shaft = (uncut: Id[][], depth: 'full' | 'slice' = 'full', quality = 'exact') =>
          draw(
            [
              [PLATE, ['P'], at([0, 0, 0])],
              ['pin', ['S', 'Q'], at([20, 20, -5])],
            ],
            {
              frame: FRONT,
              quality: quality as 'exact' | 'draft',
              section: { ...section, depth, uncut },
            },
          );

        for (const quality of ['exact', 'draft']) {
          it(`shows it uncut in front of the cut face (${quality})`, async () => {
            // By the path of the sub-assembly it is in.
            const v = await shaft([['S']], 'full', quality);
            expect((v.sectionFaces ?? []).map((f) => f.path)).toEqual([['P'], ['P']]);
            // Its silhouette, over the whole length: it was not cut.
            for (const x of [15, 25]) {
              let end = -5;
              for (const [a, b] of upright(of(v, 'Q'), x)) {
                expect(a, `a gap at ${end}`).toBeLessThan(end + 1e-3);
                end = Math.max(end, b);
              }
              expect(end).toBeCloseTo(25, 3);
            }
            expect(of(v, 'Q').some((c) => c.cutFace !== undefined)).toBe(false);
          });
        }

        it('is not in a slice, which shows cut faces only', async () => {
          const v = await shaft([['S', 'Q']], 'slice');
          expect((v.sectionFaces ?? []).map((f) => f.path)).toEqual([['P'], ['P']]);
          expect(of(v, 'Q')).toEqual([]);
        });

        it('with every component left whole, is the view without a cut', async () => {
          const v = await shaft([['P'], ['S']]);
          expect(v.sectionFaces ?? []).toEqual([]);
          spans(upright(of(v, 'P'), 0), [[0, 10]]);
          spans(upright(of(v, 'P'), 40), [[0, 10]]);
        });

        it('a path that names nothing changes nothing', async () => {
          const v = await shaft([['gone']]);
          expect((v.sectionFaces ?? []).map((f) => f.path?.[0]).sort()).toEqual(['P', 'P', 'S']);
        });
      });
    });

    it('draws a plate with 36 pins that fit exactly in a reasonable time', async () => {
      const placed: Placed[] = [];
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 6; j++) {
          placed.push([PLATE, [`P${i}${j}`], at([40 * i - 60, 40 * j - 60, 0])]);
          placed.push(['pin', [`Q${i}${j}`], at([40 * i - 40, 40 * j - 40, -5])]);
        }
      }
      const started = performance.now();
      const v = await draw(placed, { frame: ISO });
      const ms = performance.now() - started;
      console.info(`72 components, exact (${variant}): ${ms.toFixed(0)} ms`);
      expect(new Set(v.curves.map((c) => c.path?.[0])).size).toBe(72);
      expect(ms).toBeLessThan(20_000);
    }, 30_000);
  });
}
