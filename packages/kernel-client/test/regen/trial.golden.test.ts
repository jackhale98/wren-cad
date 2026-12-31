/**
 * Regen golden (ADR-121): the feature whose references are being picked stands right after the
 * rollback bar and is tried on the model before it. The bodies, names and references stay those of
 * the model before it; the result says how the feature would go and what it would change.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { EntityRef, Feature, HoleFeature, WrenDoc } from '@wren-cad/contracts';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type Api,
  built,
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
} from './helpers';

const PART = fid('PART');
const S1 = fid('YS1');
const E1 = fid('YE1');
const S2 = fid('YS2');
const X = fid('YXX');
const AFTER = fid('YAF');

const PI = Math.PI;
const PLATE = 80 * 50 * 10;
const top: EntityRef = { name: `F${E1}:end`, kind: 'face' };
const topFront = edge(edgeName(`F${E1}:end`, side(E1, S1, 'L1')));
const upright = (a: string, b: string) => edge(edgeName(side(E1, S1, a), side(E1, S1, b)));

function plate(): Feature[] {
  const s = new Sk();
  const r = s.rect('p', 'L', 0, 0, 80, 50, '80', '50');
  s.geo({ kind: 'fix', entity: r.a });
  return [s.feature(S1), extrude(E1, [region(S1, 'L1,L2,L3,L4')], '10')];
}

/** Two points on the top face. */
function points(): Feature {
  const s = new Sk();
  s.point('p1', 20, 25);
  s.point('p2', 60, 25);
  s.geo({ kind: 'fix', entity: 'p1' });
  s.geo({ kind: 'fix', entity: 'p2' });
  return s.feature(S2, top, 'Points');
}

const hole = (at: string[], face: EntityRef = top): HoleFeature => ({
  id: X,
  type: 'hole',
  name: 'Hole',
  suppressed: false,
  points: at.map((p) => ({ name: `S${S2}:p(${p})`, kind: 'vertex' })),
  face,
  standard: 'ISO',
  kind: 'simple',
  size: 'M6',
  fit: 'normal',
  diameter: '6 mm',
  end: { kind: 'throughAll' },
});

describe.skipIf(!built)(`regen golden: trying the feature being picked${skipNote}`, () => {
  let api: Api;
  beforeAll(async () => {
    api = await loadApi();
  }, 60_000);
  afterEach(async () => {
    await api.closePart(PART);
  });

  /** The part with the bar right before `X`, as a pick field of `X` shows it. */
  const picking = (features: Feature[]): WrenDoc => {
    const doc = makeDoc({}, features);
    const part = doc.parts[0];
    if (part) part.rollbackIndex = features.findIndex((f) => f.id === X);
    return doc;
  };
  const run = (doc: WrenDoc, preview = true) =>
    api.regenerate({
      doc,
      partId: PART,
      quality: 'coarse',
      massProperties: true,
      ...(preview ? { preview: { featureId: X } } : {}),
    });

  it('a fillet: the body stays as it was, the preview is the rounding and its volume', async () => {
    const features = [
      ...plate(),
      fillet(X, [topFront], '3'),
      fillet(AFTER, [upright('L1', 'L2')], '2'),
    ];
    const r = await run(picking(features));
    expect(states(r), describeFailures(r)).toEqual(['ok', 'ok', 'rolledBack', 'rolledBack']);
    relClose(totalVolume(r.bodies), PLATE, 1e-12);
    expect(r.bodies[0]?.mesh.faceNames).toHaveLength(6);
    expect(r.trial).toMatchObject({ featureId: X, state: 'ok' });
    expect(r.preview).toMatchObject({ featureId: X, effect: 'cut', shows: 'faces' });
    relClose(r.preview?.volume ?? 0, (1 - PI / 4) * 9 * 80, 1e-9);
    // Only the rounding: within 3 mm of the edge.
    const m = r.preview?.meshes[0];
    if (!m) throw new Error('no preview');
    expect(m.faceRanges).toHaveLength(2);
    for (const i of m.indices) {
      expect(m.positions[3 * i + 1]).toBeLessThanOrEqual(3 + 1e-5);
      expect(m.positions[3 * i + 2]).toBeGreaterThanOrEqual(7 - 1e-5);
    }
    expect(m.edgeRanges.length).toBeGreaterThan(0);

    // A pick names the model on screen, before the fillet.
    const body = r.bodies[0];
    const index = body?.mesh.edgeNames.indexOf(topFront.name) ?? -1;
    expect(index).toBeGreaterThanOrEqual(0);
    const ref = await api.refFor(PART, { bodyId: body?.id ?? '', kind: 'edge', index });
    expect(ref?.name).toBe(topFront.name);
    expect(ref?.fingerprint?.length).toBeCloseTo(80, 9);

    // Taken in, it is not computed again.
    const done = await run(makeDoc({}, features), false);
    expect(states(done)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(done.trial).toBeUndefined();
    expect(done.cache.misses).toBe(1); // the feature after it
  });

  it('says at once that a radius is too large, and what is not picked yet', async () => {
    const big = await run(picking([...plate(), fillet(X, [topFront], '60')]));
    expect(big.trial).toMatchObject({
      state: 'error',
      error: { message: 'Fillet radius is too large for this edge' },
    });
    expect(big.preview).toBeUndefined();
    relClose(totalVolume(big.bodies), PLATE, 1e-12);
    const none = await run(picking([...plate(), points(), hole([])]));
    expect(none.trial?.state).toBe('error');
    expect(none.trial?.error?.message).toBe('Place at least one hole point');
  });

  it('holes show their walls as removed material, point by point', async () => {
    const one = await run(picking([...plate(), points(), hole(['p1'])]));
    expect(one.trial?.state, one.trial?.error?.message).toBe('ok');
    expect(one.preview).toMatchObject({ effect: 'cut', shows: 'faces' });
    relClose(one.preview?.volume ?? 0, PI * 9 * 10, 1e-9);
    const two = await run(picking([...plate(), points(), hole(['p1', 'p2'])]));
    relClose(two.preview?.volume ?? 0, 2 * PI * 9 * 10, 1e-9);
    relClose(totalVolume(two.bodies), PLATE, 1e-12);
  });

  it('a feature with a tool solid shows that, and nothing is tried without the request', async () => {
    const s = new Sk();
    s.circle('C', 40, 25, 5);
    s.geo({ kind: 'fix', entity: 'Cc' });
    const features = [
      ...plate(),
      s.feature(S2, top, 'Boss'),
      extrude(X, [region(S2, 'C')], '4', 'add'),
    ];
    const r = await run(picking(features));
    expect(r.trial?.state).toBe('ok');
    expect(r.preview).toMatchObject({ effect: 'add', shows: 'tool' });
    relClose(r.preview?.volume ?? 0, PI * 25 * 4, 1e-9);
    const plain = await run(picking(features), false);
    expect(plain.trial).toBeUndefined();
    expect(plain.preview).toBeUndefined();
  });
});
