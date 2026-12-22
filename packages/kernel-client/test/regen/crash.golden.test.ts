/**
 * A crash of the real kernel, on both builds: a STEP file in which a vertex lost its point makes OCCT
 * call through a null pointer, a Wasm trap that no C++ `catch` sees. The engine restarts the
 * kernel and the rest of the document stays usable; the file is reported on its feature and never
 * read again. Also what "the bodies have nothing in common" looks like, which the engine tells
 * from a failed intersection by the façade's words.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Feature, ImportFeature, KernelStatus, PrimitiveFeature } from '@wren-cad/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelingApi, type ModelingApiImpl } from '../../src/modeling-api';
import { isEmptyIntersection } from '../../src/regen/exec-solids';
import { sha256Hex } from '../../src/regen/imports';
import {
  built,
  describeFailures,
  fid,
  makeDoc,
  relClose,
  skipNote,
  states,
  variants,
} from './helpers';

const PART = fid('PART');
const BASE = fid('BASE');
const IMP = fid('IMP');
const LATE = fid('LATE');

type Box = Extract<PrimitiveFeature, { shape: 'box' }>;
const box = (id: string, x: number, extra: Partial<Box> = {}): Box => ({
  id,
  type: 'primitive',
  name: 'Box',
  suppressed: false,
  op: 'new',
  shape: 'box',
  dx: '10 mm',
  dy: '20 mm',
  dz: '30 mm',
  frame: { origin: [x, 0, 0], z: [0, 0, 1], x: [1, 0, 0] },
  ...extra,
});

/** `step` without the point of its last vertex (OCCT survives the loss of any other one). */
function damaged(step: Uint8Array): Uint8Array {
  const text = new TextDecoder('latin1').decode(step);
  const point = [...text.matchAll(/VERTEX_POINT\s*\(\s*'[^']*'\s*,\s*#(\d+)\s*\)/g)].at(-1)?.[1];
  const without = text.replace(new RegExp(`#${point}\\s*=\\s*CARTESIAN_POINT[^;]*;`), '');
  expect(without.length).toBeLessThan(text.length);
  return new TextEncoder().encode(without);
}

describe.skipIf(!built).each(['single', 'threaded'] as const)(
  `regen golden: a file that crashes the %s kernel${skipNote}`,
  (variant) => {
    let api: ModelingApiImpl;
    const statuses: KernelStatus['state'][] = [];
    let bad: { path: string; bytes: Uint8Array; sha256: string };
    const restarts = () => statuses.filter((s) => s === 'ready').length - 1;

    beforeAll(async () => {
      api = createModelingApi({
        variants,
        canUseThreads: () => variant === 'threaded',
        onStatus: (s) => statuses.push(s.state),
      });
      const r = await api.init({ variant });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      const doc = makeDoc({}, [box(BASE, 0)], PART);
      await api.regenerate({ doc, partId: PART, quality: 'coarse' });
      const step = await api.exportPart(PART, 'step');
      if (!step.ok) throw new Error(JSON.stringify(step.error));
      const bytes = damaged(step.bytes);
      bad = { path: 'imports/bad.step', bytes, sha256: await sha256Hex(bytes) };
    }, 120_000);
    afterAll(async () => {
      await api?.closePart(PART);
    });

    const importOf = (extra: Partial<ImportFeature> = {}): ImportFeature => ({
      id: IMP,
      type: 'import',
      name: 'bad',
      suppressed: false,
      source: { path: bad.path, format: 'step', sha256: bad.sha256, fileName: 'bad.step' },
      op: 'new',
      ...extra,
    });
    const regen = (features: Feature[]) =>
      api.regenerate({
        doc: makeDoc({}, features, PART),
        partId: PART,
        quality: 'coarse',
        massProperties: true,
        attachments: { [bad.path]: bad.bytes },
      });

    it('restarts, reports the file on its feature and builds everything else', async () => {
      const r = await regen([box(BASE, 0), importOf(), box(LATE, 100)]);
      expect(states(r), describeFailures(r)).toEqual(['ok', 'error', 'ok']);
      expect(r.features[1]?.error).toMatchObject({
        code: 'OPERATION_FAILED',
        message: 'bad.step could not be read: it crashed the geometry engine',
      });
      expect(r.bodies.map((b) => b.id)).toEqual([`B${BASE}`, `B${LATE}`]);
      for (const b of r.bodies) relClose(b.massProperties?.volume ?? 0, 6000, 1e-9);
      expect(restarts()).toBe(2);
      expect(statuses).not.toContain('error');
    }, 60_000);

    it('does not read the file again: not on the next regen, nor for another feature', async () => {
      const again = await regen([
        box(BASE, 0),
        importOf(),
        importOf({ id: fid('IMP2'), frame: { origin: [5, 0, 0], z: [0, 0, 1], x: [1, 0, 0] } }),
        box(LATE, 100, { dx: '5 mm' }),
      ]);
      expect(states(again)).toEqual(['ok', 'error', 'error', 'ok']);
      // The app sends a file once; without it the feature still says what is wrong with the file.
      const without = await api.regenerate({
        doc: makeDoc({}, [box(BASE, 0), importOf()], PART),
        partId: PART,
        quality: 'fine',
      });
      expect(without.features[1]?.error?.message).toContain('crashed the geometry engine');
      expect(restarts()).toBe(2);
      // Everything still works, exact geometry included.
      await regen([box(BASE, 0), box(LATE, 100)]);
      const m = await api.measure(PART, { bodyId: `B${LATE}`, kind: 'face', index: 0 });
      expect(m.ok).toBe(true);
      expect((await api.exportPart(PART, 'step')).ok).toBe(true);
    }, 60_000);

    it('a direct call that crashes also leaves a running kernel behind', async () => {
      const before = restarts();
      const r = await api.importShapes(bad.bytes, 'step');
      expect(r.ok).toBe(false);
      expect(restarts()).toBe(before + 1);
      expect(states(await regen([box(BASE, 0)]))).toEqual(['ok']);
      expect(api.crashed()).toBeNull();
    }, 60_000);

    it('bodies with nothing in common: the façade says so in the words the engine knows', async () => {
      const r = await regen([
        box(BASE, 0),
        box(LATE, 100, {
          op: 'intersect',
          scope: { kind: 'bodies', bodies: [{ name: `B${BASE}`, kind: 'body' }] },
        }),
      ]);
      const e = r.features[1]?.error;
      expect(e && isEmptyIntersection(e), JSON.stringify(e)).toBe(true);
    });
  },
);
