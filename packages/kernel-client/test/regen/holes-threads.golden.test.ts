/**
 * Holes placed from any sketch, and threads judged by the side the material is on (engineer's
 * review 2026-12-28, findings 17 and 18), with the real kernel.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { EntityRef, Feature, HoleFeature, ThreadFeature } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  type Api,
  describeFailures,
  extrude,
  fid,
  m3Kernel,
  makeDoc,
  region,
  relClose,
  Sk,
  side,
  totalVolume,
} from './helpers';

const m3 = await m3Kernel();
const PART = fid('HTPART');
const [S1, E1, S2, H, S3, E3, T1, T2] = ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8'].map(fid);
const top: EntityRef = { name: `F${E1}:end`, kind: 'face' };

/** An 80 × 50 × 10 plate on XY. */
function plate(): Feature[] {
  const s = new Sk();
  const r = s.rect('p', 'L', 0, 0, 80, 50, '80 mm', '50 mm');
  s.geo({ kind: 'fix', entity: r.a });
  return [
    s.feature(S1 as string),
    extrude(E1 as string, [region(S1 as string, 'L1,L2,L3,L4')], '10 mm'),
  ];
}

/** A hole at (x, 25), its point sketched on the plate's back (the origin plane), in its front. */
function backHole(x: number, extra: Partial<HoleFeature> = {}): Feature[] {
  const s = new Sk();
  s.point('p', x, 25);
  s.dim({ kind: 'hDistance', a: '@origin', b: 'p' }, `${x} mm`);
  s.dim({ kind: 'vDistance', a: '@origin', b: 'p' }, '25 mm');
  const hole: HoleFeature = {
    id: H as string,
    type: 'hole',
    name: 'Hole 1',
    suppressed: false,
    points: [{ name: `S${S2}:p(p)`, kind: 'vertex' }],
    face: top,
    standard: 'ISO',
    kind: 'simple',
    size: 'M6',
    fit: 'normal',
    end: { kind: 'blind', depth: '4 mm' },
    ...extra,
  };
  return [s.feature(S2 as string, 'origin:XY', 'Points'), hole];
}

const thread = (id: string, name: string, face: string, size: string): ThreadFeature => ({
  id,
  type: 'thread',
  name,
  suppressed: false,
  face: { name: face, kind: 'face' },
  standard: 'ISO',
  size,
});

/** A Ø5 pin, 20 long, on the plate's top. */
function pin(): Feature[] {
  const s = new Sk();
  s.circle('c', 20, 25, 2.5);
  s.dim({ kind: 'hDistance', a: '@origin', b: 'cc' }, '20 mm');
  s.dim({ kind: 'vDistance', a: '@origin', b: 'cc' }, '25 mm');
  s.dim({ kind: 'radius', curve: 'c' }, '2.5 mm');
  return [
    s.feature(S3 as string, top, 'Pin sketch'),
    extrude(E3 as string, [region(S3 as string, 'c')], '20 mm', 'add'),
  ];
}

describe.skipIf(!m3)('holes and threads (golden)', () => {
  const run = (features: Feature[]) =>
    (m3 as Api).regenerate({
      doc: makeDoc({}, features, PART),
      partId: PART,
      quality: 'coarse',
      massProperties: true,
    });
  const wall = `F${H}:hole(S${S2}:p(p)):wall`;

  it('a point sketched on the back of the plate drills its front', async () => {
    const r = await run([...plate(), ...backHole(40)]);
    expect(r.features.at(-1)?.state, describeFailures(r)).toBe('ok');
    // Ø6.6, 4 deep, with the 118° drill tip below it.
    const tip = 3.3 / Math.tan((59 * Math.PI) / 180);
    const hole = Math.PI * 3.3 ** 2 * (4 + tip / 3);
    const flat = Math.PI * 3.3 ** 2 * 4;
    const removed = 40_000 - totalVolume(r.bodies);
    expect([hole, flat].some((v) => Math.abs(removed - v) < 1e-3)).toBe(true);
    const at = r.bodies[0]?.mesh.faceNames.findIndex((n) => n.startsWith(wall)) ?? -1;
    expect(at).toBeGreaterThanOrEqual(0);
  });

  it('a point beside the plate says the hole cuts nothing', async () => {
    const r = await run([...plate(), ...backHole(120)]);
    const s = r.features.at(-1);
    expect(s?.state).toBe('ok');
    expect(s?.warnings?.[0]?.message).toContain('does not cut the body');
    relClose(totalVolume(r.bodies), 40_000, 1e-9);
  });

  it('M6 does not go on a Ø5 shaft, and M5 is named; in a Ø5 bore it does', async () => {
    const shaft = side(E3 as string, S3 as string, 'c');
    const bad = await run([...plate(), ...pin(), thread(T1 as string, 'Thread 1', shaft, 'M6')]);
    expect(bad.features.at(-1)).toMatchObject({
      state: 'ok',
      warnings: [{ message: 'The shaft is 5 mm across; M6 needs 6 mm', hint: 'M5 fits.' }],
    });
    const good = await run([...plate(), ...pin(), thread(T1 as string, 'Thread 1', shaft, 'M5')]);
    expect(good.features.at(-1)?.state).toBe('ok');
    expect(good.features.at(-1)?.warnings ?? []).toEqual([]);

    const tapped = backHole(40, { kind: 'tapped', end: { kind: 'throughAll' } });
    const bore = await run([...plate(), ...tapped, thread(T1 as string, 'Thread 1', wall, 'M6')]);
    expect(bore.features.at(-1)?.state, describeFailures(bore)).toBe('ok');
    expect(bore.features.at(-1)?.warnings ?? []).toEqual([]);
    const big = await run([...plate(), ...tapped, thread(T1 as string, 'Thread 1', wall, 'M5')]);
    expect(big.features.at(-1)?.warnings?.[0]).toMatchObject({
      message: 'The bore is 5 mm across; M5 is tapped into a 4.2 mm hole',
      hint: 'M6 fits.',
    });
  });

  it('a second thread on the same face says which one is already there', async () => {
    const shaft = side(E3 as string, S3 as string, 'c');
    const two = [
      thread(T1 as string, 'Thread 1', shaft, 'M5'),
      thread(T2 as string, 'Thread 2', shaft, 'M5'),
    ];
    const r = await run([...plate(), ...pin(), ...two]);
    expect(r.features.at(-2)?.state).toBe('ok');
    expect(r.features.at(-1)?.warnings?.map((w) => w.message)).toEqual([
      'Thread 1 is already on this face',
    ]);
    // With the first one gone the second is fine: the answer is not kept from before.
    const one = await run([...plate(), ...pin(), two[1] as Feature]);
    expect(one.features.at(-1)?.warnings ?? []).toEqual([]);
  });
});
