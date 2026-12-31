import type { EntityRef, Feature } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { explainStatus } from '../model/explain';
import {
  FEATURE_PICKS,
  type FeatureTool,
  missingPick,
  newBox,
  newCylinder,
  newExtrude,
  newFeatureFor,
  newFillet,
} from './factories';

const part = { features: [] };
const make = (tool: FeatureTool, sources: string[] = []) =>
  newFeatureFor(tool, part, { bodyCount: 1, sources });
const ref = (name: string, kind: EntityRef['kind']): EntityRef => ({ name, kind });

describe('missingPick (what a new feature still needs)', () => {
  it('says what to pick first for every tool that starts empty, in words of its own', () => {
    const say = (Object.keys(FEATURE_PICKS) as FeatureTool[])
      .filter((t) => FEATURE_PICKS[t].length > 0 && t !== 'shell')
      .map((t) => [t, missingPick(make(t))]);
    expect(Object.fromEntries(say)).toEqual({
      sweep: 'Pick the profile region.',
      loft: 'Pick the sections, at least two.',
      draft: 'Pick the faces to taper.',
      hole: 'Pick the flat face to drill.',
      thread: 'Pick a cylindrical face.',
      mirror: 'Pick the features to mirror.',
      linearPattern: 'Pick the features to repeat.',
      circularPattern: 'Pick the features to repeat.',
      plane: 'Pick a plane or face.',
      axis: 'Pick an edge or axis.',
    });
  });

  it('moves on as fields are filled, and is null once nothing is missing', () => {
    const p = make('circularPattern', ['01A']) as Extract<Feature, { type: 'circularPattern' }>;
    expect(missingPick(p)).toBe('Pick the axis to repeat around.');
    expect(missingPick({ ...p, axis: ref('origin:Z', 'edge') })).toBeNull();
    const h = make('hole') as Extract<Feature, { type: 'hole' }>;
    const faced = { ...h, face: ref('F1:end', 'face') };
    expect(missingPick(faced)).toBe('Pick the points for the holes.');
    expect(missingPick({ ...faced, points: [ref('S1:p(a)', 'vertex')] })).toBeNull();
  });

  it('a feature that is complete, or takes no picks, misses nothing', () => {
    expect(missingPick(newBox(part))).toBeNull();
    expect(missingPick(newCylinder(part))).toBeNull();
    expect(missingPick(newFillet(part, [ref('edge(a|b)', 'edge')]))).toBeNull();
    expect(missingPick(newExtrude(part, [ref('S1:region(a)', 'region')], 0))).toBeNull();
    // Every face may stay: a closed hollow body.
    expect(missingPick(make('shell'))).toBeNull();
  });
});

describe('explainStatus: never picked is not lost', () => {
  it('replaces "its geometry is gone" by what to pick', () => {
    const f = make('circularPattern', ['01A']);
    const doc = { parts: [{ id: 'P', name: 'P', features: [f], rollbackIndex: 1 }] };
    const status = {
      featureId: f.id,
      state: 'needsAttention' as const,
      cached: false,
      ms: 1,
      unresolved: [{ path: '/axis', ref: ref('', 'edge'), reason: 'missing' as const }],
      error: { code: 'UNRESOLVED_REFERENCE' as const, message: 'A selection no longer exists' },
    };
    const out = explainStatus(doc as never, status);
    expect(out).toMatchObject({
      state: 'needsAttention',
      error: { message: 'Pick the axis to repeat around.' },
    });
    expect(out.unresolved).toBeUndefined();
  });
});
