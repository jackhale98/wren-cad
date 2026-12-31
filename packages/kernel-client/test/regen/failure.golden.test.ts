/**
 * Regen golden (ADR-120, engineer's review 2026-12-28, finding 1): a feature that fails stops only
 * what needs it. Everything else is built on the body as it is, and nothing is renamed or guessed
 * on a body that lacks the failed feature.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { EntityRef, Feature } from '@wren-cad/contracts';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type Api,
  built,
  chamfer,
  describeFailures,
  edge,
  edgeName,
  extrude,
  fid,
  fillet,
  loadApi,
  makeDoc,
  region,
  relClose,
  Sk,
  side,
  skipNote,
  states,
  totalVolume,
  withParams,
} from './helpers';

const PART = fid('PART');
const S1 = fid('XS1');
const E1 = fid('XE1');
const S2 = fid('XS2');
const E2 = fid('XE2');
const F1 = fid('XF1');
const F2 = fid('XF2');
const F3 = fid('XF3');
const CH = fid('XCH');
const RING = fid('XRG');

const PI = Math.PI;
const top: EntityRef = { name: `F${E1}:end`, kind: 'face' };
const upright = (a: string, b: string) => edge(edgeName(side(E1, S1, a), side(E1, S1, b)));
const topFront = edge(edgeName(`F${E1}:end`, side(E1, S1, 'L1')), {
  centroid: [40, 0, 10],
  length: 80,
});

/** An 80 × 50 × 10 plate. */
function plate(op: 'new' | 'add' = 'new', depth = '10 mm'): Feature[] {
  const s = new Sk();
  const r = s.rect('p', 'L', 0, 0, 80, 50, '80', '50');
  s.geo({ kind: 'fix', entity: r.a });
  return [s.feature(S1), extrude(E1, [region(S1, 'L1,L2,L3,L4')], depth, op)];
}

/** A Ø6 hole through at (20, 25), copied `n` times along x every 15 mm. */
function holes(n: string): Feature[] {
  const s = new Sk();
  s.circle('C', 20, 25, 3);
  s.geo({ kind: 'fix', entity: 'Cc' });
  return [
    s.feature(S2, top, 'Hole'),
    extrude(E2, [region(S2, 'C')], 'throughAll', 'cut', 'reverse'),
    {
      id: RING,
      type: 'linearPattern',
      name: 'Holes',
      suppressed: false,
      source: { kind: 'features', features: [E2] },
      direction: edge('origin:X'),
      reverse: false,
      count: n,
      spacing: '15 mm',
    },
  ];
}

/** A slot across the top face between x = 55 and 65, `depth` deep: it cuts the face in two. */
function slot(depth: string): Feature[] {
  const s = new Sk();
  s.rect('s', 'K', 55, -5, 65, 55);
  for (const id of ['sa', 'sb', 'sc', 'sd']) s.geo({ kind: 'fix', entity: id });
  return [
    s.feature(S2, top, 'Slot'),
    extrude(E2, [region(S2, 'K1,K2,K3,K4')], depth, 'cut', 'reverse'),
  ];
}

describe.skipIf(!built)(`regen golden: a failure stops only what needs it${skipNote}`, () => {
  let api: Api;
  beforeAll(async () => {
    api = await loadApi();
  }, 60_000);
  afterEach(async () => {
    await api.closePart(PART);
  });

  const run = (doc: ReturnType<typeof makeDoc>) =>
    api.regenerate({ doc, partId: PART, quality: 'coarse', massProperties: true });

  it('a fillet that no longer fits: other fillets, a chamfer, holes and their pattern are made', async () => {
    const doc = makeDoc({ r: '4 mm' }, [
      ...plate(),
      fillet(F1, [upright('L1', 'L2')], 'r'),
      fillet(F2, [upright('L3', 'L4')], '5'),
      chamfer(CH, [edge(edgeName(`F${E1}:start`, side(E1, S1, 'L2')))], '1'),
      ...holes('3'),
    ]);
    const good = await run(doc);
    expect(states(good), describeFailures(good)).toEqual(Array(8).fill('ok'));
    const bad = await run(withParams(doc, { r: '70 mm' }));
    expect(states(bad), describeFailures(bad)).toEqual([
      'ok',
      'ok',
      'error',
      'ok',
      'ok',
      'ok',
      'ok',
      'ok',
    ]);
    // Plate − corner fillet r 5 − chamfer 1 × 45° along the whole 50 edge − 3 holes Ø6.
    relClose(
      totalVolume(bad.bodies),
      40000 - (1 - PI / 4) * 25 * 10 - 0.5 * 50 - 3 * PI * 9 * 10,
      1e-9,
    );
    // Nothing is written back from a body that lacks the fillet.
    expect(bad.features.every((f) => f.rebound === undefined)).toBe(true);
    const back = await run(doc);
    expect(states(back)).toEqual(Array(8).fill('ok'));
    relClose(totalVolume(back.bodies), totalVolume(good.bodies), 1e-12);
  });

  it('what is made from the failed feature waits for it, and what copies it', async () => {
    const doc = makeDoc({ d: '4 mm' }, [
      ...plate(),
      ...slot('d'),
      fillet(F1, [edge(edgeName(`F${E2}:end`, side(E2, S2, 'K2')))], '1'),
      fillet(F2, [upright('L3', 'L4')], '5'),
    ]);
    const good = await run(doc);
    expect(states(good), describeFailures(good)).toEqual(Array(6).fill('ok'));
    const bad = await run(withParams(doc, { d: '0 mm' }));
    expect(states(bad), describeFailures(bad)).toEqual([
      'ok',
      'ok',
      'ok',
      'error',
      'blocked',
      'ok',
    ]);
    expect(bad.features[4]?.cause).toEqual({ featureId: E2, kind: 'failed' });
  });

  it('a reference that only fits under another name without the failed feature waits, unhealed', async () => {
    // The slot splits the top front edge; the fillet is on its left piece (#0).
    const left = edge(edgeName(`F${E1}:end#0`, side(E1, S1, 'L1')), {
      centroid: [27.5, 0, 10],
      length: 55,
    });
    const doc = makeDoc({ d: '3 mm' }, [
      ...plate(),
      ...slot('d'),
      fillet(F1, [left], '2'),
      fillet(F2, [upright('L3', 'L4')], '5'),
    ]);
    const good = await run(doc);
    expect(states(good), describeFailures(good)).toEqual(Array(6).fill('ok'));
    const bad = await run(withParams(doc, { d: '0 mm' }));
    // Without the slot the edge is whole: rounding all of it is not what was asked for.
    expect(states(bad), describeFailures(bad)).toEqual([
      'ok',
      'ok',
      'ok',
      'error',
      'blocked',
      'ok',
    ]);
    expect(bad.features[4]?.cause).toEqual({ featureId: E2, kind: 'failed' });
    expect(bad.features.every((f) => f.rebound === undefined)).toBe(true);
    relClose(totalVolume(bad.bodies), 40000 - (1 - PI / 4) * 25 * 10, 1e-9);
    const back = await run(doc);
    expect(states(back)).toEqual(Array(6).fill('ok'));
    relClose(totalVolume(back.bodies), totalVolume(good.bodies), 1e-12);
  });

  it('a reference that is lost on its own account asks for attention, failed feature or not', async () => {
    const doc = makeDoc({ r: '70 mm' }, [
      ...plate(),
      fillet(F1, [upright('L1', 'L2')], 'r'),
      // Its extrude is not in the part any more.
      fillet(F2, [edge(edgeName(`F${fid('XGONE')}:end`, side(E1, S1, 'L1')))], '1'),
      fillet(F3, [topFront], '1'),
    ]);
    const r = await run(doc);
    expect(states(r), describeFailures(r)).toEqual(['ok', 'ok', 'error', 'needsAttention', 'ok']);
    expect(r.features[3]?.cause).toEqual({ featureId: fid('XGONE'), kind: 'deleted' });
  });

  it('a cut waits when the only body it could cut was not made, and cuts another one if it can', async () => {
    const s = new Sk();
    s.rect('b', 'M', 10, 10, 30, 30);
    for (const id of ['ba', 'bb', 'bc', 'bd']) s.geo({ kind: 'fix', entity: id });
    const cutter: Feature[] = [
      s.feature(S2, 'origin:XY', 'Cut'),
      extrude(E2, [region(S2, 'M1,M2,M3,M4')], '2', 'cut'),
    ];
    const alone = await run(makeDoc({}, [...plate('new', 'nope'), ...cutter]));
    expect(states(alone)).toEqual(['ok', 'error', 'ok', 'blocked']);
    expect(alone.features[3]?.cause).toEqual({ featureId: E1, kind: 'failed' });

    const box: Feature = {
      id: F3,
      type: 'primitive',
      name: 'Box',
      suppressed: false,
      op: 'new',
      shape: 'box',
      dx: '20 mm',
      dy: '20 mm',
      dz: '5 mm',
    };
    const other = await run(makeDoc({}, [...plate('new', 'nope'), box, ...cutter]));
    expect(states(other), describeFailures(other)).toEqual(['ok', 'error', 'ok', 'ok', 'ok']);
    // The box is centred or cornered at the origin; the cut takes 2 mm off where they overlap.
    expect(totalVolume(other.bodies)).toBeLessThan(2000);
  });

  it('the last good shape is offered only for a body whose own feature fails', async () => {
    const box: Feature = {
      id: F3,
      type: 'primitive',
      name: 'Box',
      suppressed: false,
      op: 'new',
      shape: 'box',
      dx: '20 mm',
      dy: '20 mm',
      dz: '30 mm',
    };
    const doc = makeDoc({ t: '10 mm', r: '4 mm' }, [
      ...plate('new', 't'),
      box,
      fillet(F1, [upright('L1', 'L2')], 'r'),
    ]);
    expect(states(await run(doc))).toEqual(Array(4).fill('ok'));
    // The fillet fails: the plate is there without it, so nothing old is drawn over it.
    const noFillet = await run(withParams(doc, { r: '70 mm' }));
    expect(states(noFillet)).toEqual(['ok', 'ok', 'ok', 'error']);
    expect(noFillet.ghosts).toBeUndefined();
    // The plate itself fails: its last shape is all there is to see. The box goes on.
    const noPlate = await run(withParams(doc, { t: '0 mm' }));
    expect(states(noPlate)).toEqual(['ok', 'error', 'ok', 'blocked']);
    expect(noPlate.bodies.map((b) => b.id)).toEqual([`B${F3}`]);
    expect(noPlate.ghosts?.map((g) => g.id)).toEqual([`B${E1}`]);
    // The box is suppressed at the same time: it is gone on purpose, no faded box.
    const next = withParams(doc, { t: '0 mm' });
    (next.parts[0]?.features[2] as Feature).suppressed = true;
    expect((await run(next)).ghosts?.map((g) => g.id)).toEqual([`B${E1}`]);
  });
});
