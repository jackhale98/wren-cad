/**
 * `ModelingApi.connectors` (M6 6.1c, ADR-110): the exact mate geometry of a part's faces, edges
 * and vertices, parallel to the mesh's names, and its size and time on the largest part of the
 * NIST set. Real kernel.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  type BodyConnectors,
  type BodyResult,
  type ConnectorGeometry,
  connectorAt,
  type Feature,
  type Vec3,
} from '@wren-cad/contracts';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type Api,
  built,
  describeFailures,
  extrude,
  fid,
  loadApi,
  makeDoc,
  PERF_FACTOR,
  region,
  Sk,
  skipNote,
} from './helpers';

const PART = fid('CONNPART');
const BASE = fid('CBASE');
const near = (a: Vec3, b: Vec3) => {
  for (const [i, v] of a.entries()) expect(v).toBeCloseTo(b[i] as number, 9);
};

const prim = (id: string, rest: object): Feature =>
  ({ id, type: 'primitive', name: id, suppressed: false, op: 'new', ...rest }) as Feature;

describe.skipIf(!built)(`connectors${skipNote}`, () => {
  let api: Api;
  beforeAll(async () => {
    api = await loadApi();
  }, 60_000);
  afterEach(async () => {
    await api.closePart(PART);
  });

  async function read(features: Feature[], attachments?: Record<string, Uint8Array>) {
    const doc = makeDoc({}, features, PART);
    const r = await api.regenerate({
      doc,
      partId: PART,
      quality: 'coarse',
      ...(attachments ? { attachments } : {}),
    });
    expect(
      r.features.every((f) => f.state === 'ok'),
      describeFailures(r),
    ).toBe(true);
    const t0 = performance.now();
    const c = await api.connectors(PART);
    const ms = performance.now() - t0;
    if (!c.ok) throw new Error(JSON.stringify(c.error));
    expect(c.value.revision).toBe(r.revision);
    expect(c.value.bodies.map((b) => b.bodyId)).toEqual(r.bodies.map((b) => b.id));
    return { bodies: r.bodies, connectors: c.value.bodies, ms };
  }
  const face = (b: BodyResult, c: BodyConnectors, name: string) =>
    connectorAt(c.faces, b.mesh.faceNames.indexOf(name));
  const all = (b: BodyResult, c: BodyConnectors, of: 'faces' | 'edges') =>
    (of === 'faces' ? b.mesh.faceNames : b.mesh.edgeNames).map((_, i) => connectorAt(c[of], i));

  it('a box: outward planes at the face centroids, exact lines, named corners', async () => {
    const { bodies, connectors } = await read([
      prim(BASE, { shape: 'box', dx: '40 mm', dy: '20 mm', dz: '10 mm' }),
    ]);
    const [b, c] = [bodies[0] as BodyResult, connectors[0] as BodyConnectors];
    const top = face(b, c, `F${BASE}:face.zmax`);
    if (top?.kind !== 'plane') throw new Error(`top is ${top?.kind}`);
    near(top.origin, [20, 10, 10]);
    near(top.normal, [0, 0, 1]);
    const bottom = face(b, c, `F${BASE}:face.zmin`);
    if (bottom?.kind !== 'plane') throw new Error(`bottom is ${bottom?.kind}`);
    near(bottom.normal, [0, 0, -1]);
    const lines = all(b, c, 'edges') as Extract<ConnectorGeometry, { kind: 'line' }>[];
    expect(lines.map((l) => l.kind)).toEqual(Array(12).fill('line'));
    const lengths = lines.map((l) => Math.hypot(...l.a.map((v, i) => v - (l.b[i] as number))));
    expect(lengths.map(Math.round).sort((x, y) => x - y)).toEqual([
      ...Array(4).fill(10),
      ...Array(4).fill(20),
      ...Array(4).fill(40),
    ]);
    // Every vertex has the name a picked one gets, and its exact place.
    expect(c.vertexNames).toHaveLength(8);
    for (const [i, name] of c.vertexNames.entries()) {
      const ref = await api.refFor(PART, { bodyId: b.id, kind: 'vertex', index: i });
      const k = c.vertexNames.indexOf(ref?.name ?? '');
      expect(k, name).toBeGreaterThanOrEqual(0);
      near([...c.vertices.subarray(3 * k, 3 * k + 3)] as Vec3, ref?.fingerprint?.centroid as Vec3);
    }
  });

  it('a drilled box and a ball: the hole’s axis with its extent and radius, circles, a centre', async () => {
    const HOLE = fid('CHOLE');
    const BALL = fid('CBALL');
    const frame = { origin: [10, 5, -1], z: [0, 0, 1], x: [1, 0, 0] };
    const { bodies, connectors } = await read([
      prim(BASE, { shape: 'box', dx: '40 mm', dy: '20 mm', dz: '10 mm' }),
      prim(HOLE, { shape: 'cylinder', radius: '3 mm', height: '20 mm', op: 'cut', frame }),
      prim(BALL, {
        shape: 'sphere',
        radius: '6 mm',
        frame: { ...frame, origin: [100, 0, 0] },
      }),
    ]);
    const [box, ball] = bodies as [BodyResult, BodyResult];
    const [cBox, cBall] = connectors as [BodyConnectors, BodyConnectors];
    const axes = all(box, cBox, 'faces').filter((g) => g?.kind === 'axis');
    expect(axes).toHaveLength(1);
    const [wall] = axes as Extract<ConnectorGeometry, { kind: 'axis' }>[];
    if (!wall) throw new Error('no wall');
    near(wall.direction, [0, 0, 1]);
    near(wall.origin, [10, 5, 0]);
    expect(wall.extent[0]).toBeCloseTo(0, 9);
    expect(wall.extent[1]).toBeCloseTo(10, 9);
    expect(wall.radius).toBeCloseTo(3, 9);
    const rims = all(box, cBox, 'edges').filter((g) => g?.kind === 'circle');
    expect(rims.map((g) => (g as { center: Vec3 }).center[2]).sort((a, b) => a - b)).toEqual([
      expect.closeTo(0, 9),
      expect.closeTo(10, 9),
    ]);
    const [sphere] = all(ball, cBall, 'faces');
    if (sphere?.kind !== 'sphere') throw new Error(`ball is ${sphere?.kind}`);
    near(sphere.center, [100, 0, 0]);
    expect(sphere.radius).toBeCloseTo(6, 9);
  });

  it('is exact where a mesh is not, and follows the part', async () => {
    const S = fid('CSK');
    const E = fid('CEX');
    const plate = (w: number) => {
      const s = new Sk();
      const r = s.rect('p', 'L', 0, 0, w, 20, `${w} mm`, '20 mm');
      s.geo({ kind: 'fix', entity: r.a });
      return [s.feature(S), extrude(E, [region(S, 'L1,L2,L3,L4')], '10 mm', 'new')];
    };
    const topOf = async (w: number) => {
      const { bodies, connectors } = await read(plate(w));
      return face(bodies[0] as BodyResult, connectors[0] as BodyConnectors, `F${E}:end`);
    };
    const a = await topOf(100 / 3);
    const b = await topOf(70);
    if (a?.kind !== 'plane' || b?.kind !== 'plane') throw new Error('no top');
    expect(a.origin[0]).toBeCloseTo(100 / 6, 9);
    expect(b.origin[0]).toBeCloseTo(35, 9);
  });

  it('answers only for a part that has been regenerated', async () => {
    const r = await api.connectors(PART);
    expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  });

  it('an edit does not wait for a long read, which then says the part changed', async () => {
    const S = fid('CMANY');
    const E = fid('CMANYX');
    const plate = (depth: string) => {
      const s = new Sk();
      s.rect('p', 'L', 0, 0, 200, 200);
      for (let i = 0; i < 20; i++)
        for (let j = 0; j < 20; j++) s.circle(`H${i}x${j}`, i * 10 + 5, j * 10 + 5, 3);
      return [s.feature(S), extrude(E, [region(S, 'PLATE')], depth, 'new')];
    };
    const regen = async (depth: string, profile: string) => {
      const features = plate(depth);
      Object.assign(features[1] as Feature, { profile: [{ name: profile, kind: 'region' }] });
      const doc = makeDoc({}, features, PART);
      return api.regenerate({ doc, partId: PART, quality: 'coarse' });
    };
    // The plate around the holes is the region with every outline in its name.
    const regions = (await regen('10 mm', 'none')).sketches[0]?.regions ?? [];
    const name = regions.map((r) => r.name).sort((a, b) => b.length - a.length)[0] as string;
    const first = await regen('10 mm', name);
    expect(first.bodies[0]?.mesh.faceNames).toHaveLength(406);

    const order: string[] = [];
    const reading = api.connectors(PART).then((r) => {
      order.push('read');
      return r;
    });
    const edited = regen('12 mm', name).then((r) => {
      order.push('edit');
      return r;
    });
    const [read, r] = await Promise.all([reading, edited]);
    expect(order).toEqual(['edit', 'read']);
    expect(read).toMatchObject({ ok: false, error: { message: /changed while/ } });
    const again = await api.connectors(PART);
    expect(again.ok && again.value.revision).toBe(r.revision);
    expect(again.ok && again.value.bodies[0]?.faces.kinds).toHaveLength(406);
  }, 60_000);

  it('a NIST part: small beside its meshes, and quick', async () => {
    const file = new URL(
      '../../../test-fixtures/step/nist/nist_stc_06_asme1_ap242-e3.stp.gz',
      import.meta.url,
    );
    const bytes = new Uint8Array(gunzipSync(readFileSync(file)));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const path = 'imports/nist.step';
    const { bodies, connectors, ms } = await read(
      [
        {
          id: fid('CNIST'),
          type: 'import',
          name: 'NIST',
          suppressed: false,
          op: 'new',
          source: { path, sha256, format: 'step', fileName: 'nist.step' },
        } as Feature,
      ],
      { [path]: bytes },
    );
    const [b, c] = [bodies[0] as BodyResult, connectors[0] as BodyConnectors];
    const usable = (of: 'faces' | 'edges') => all(b, c, of).filter(Boolean).length;
    // 71 planes, 62 cylinders and cones, 5 spheres, 6 tori; 183 lines and 133 circles.
    expect(usable('faces')).toBe(144);
    expect(usable('edges')).toBe(316);
    const bytesOf = (a: ArrayBufferView[]) => a.reduce((n, x) => n + x.byteLength, 0);
    const mesh = Object.values(b.mesh).filter((v) => ArrayBuffer.isView(v)) as ArrayBufferView[];
    const own = [c.faces.kinds, c.faces.values, c.edges.kinds, c.edges.values, c.vertices];
    expect(bytesOf(own)).toBeLessThan(bytesOf(mesh) / 3);
    expect(ms).toBeLessThan(400 * PERF_FACTOR);
  }, 60_000);
});
