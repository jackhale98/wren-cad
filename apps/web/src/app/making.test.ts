import type { FeatureStatus } from '@wren-cad/contracts';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { newFeatureFor, newFillet } from '../features/factories';
import type { Workbench as WorkbenchClass } from './workbench';

let Workbench: typeof WorkbenchClass;
beforeAll(async () => {
  // The workbench reads a few browser facts when built; a bare window answers them.
  vi.stubGlobal('window', {
    navigator: { hardwareConcurrency: 4, userAgent: 'node', maxTouchPoints: 0 },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    location: { search: '', href: 'http://localhost/' },
  });
  Workbench = (await import('./workbench')).Workbench;
}, 60_000); // a cold start imports the whole workbench

const edge = (name: string) => ({ name, kind: 'edge' as const });

/** A workbench with one finished edit (a parameter), then a fillet being made with one edge. */
function bench() {
  const wb = new Workbench();
  const part = wb.part;
  if (!part) throw new Error('no part');
  wb.apply({ kind: 'addParam', param: { id: 'P1', name: 'wall', expr: '3 mm' } });
  wb.commit();
  const fillet = newFillet(part, [edge('a')]);
  wb.addFeature(fillet, '/edges');
  const steps = () => wb.store.history().past.map((e) => e.label);
  const features = () => wb.part?.features.map((f) => f.name) ?? [];
  const pick = (...names: string[]) =>
    wb.updateFeatureRaw({ ...fillet, edges: ['a', ...names].map(edge) }, 'commit');
  return { wb, part, fillet, steps, features, pick };
}

describe('the feature being made (ADR-121)', () => {
  it('is one undo step once it is done, and Redo brings all of it back', () => {
    const { wb, steps, features, pick } = bench();
    pick('b');
    pick('b', 'c');
    expect(steps()).toHaveLength(4);
    wb.selectFeature(null); // Done
    expect(wb.making.id).toBeNull();
    expect(steps()).toHaveLength(2);
    wb.undo();
    expect(features()).toEqual([]);
    expect(wb.doc.params).toHaveLength(1);
    wb.redo();
    expect(wb.part?.features[0]).toMatchObject({ edges: [edge('a'), edge('b'), edge('c')] });
  });

  it('Undo while it is being made takes back one pick, then the feature', () => {
    const { wb, features, pick } = bench();
    pick('b');
    wb.undo();
    expect(wb.part?.features[0]).toMatchObject({ edges: [edge('a')] });
    expect(wb.making.id).not.toBeNull();
    wb.undo();
    expect(features()).toEqual([]);
    expect(wb.making.id).toBeNull();
    expect(wb.store.history().past).toHaveLength(1);
  });

  it('Esc or Cancel drops it with what was picked, and leaves the steps before it', () => {
    const { wb, features, pick, steps } = bench();
    pick('b');
    expect(wb.cancel()).toBe(true);
    expect(features()).toEqual([]);
    expect(steps()).toHaveLength(1);
    expect(wb.ui.get().toast?.text).toBe('Fillet 1 was not made.');
    wb.ui.get().toast?.action?.run();
    expect(wb.part?.features[0]).toMatchObject({ edges: [edge('a'), edge('b')] });
    // Brought back, it is a feature like any other: Esc closes it and nothing more.
    wb.selectFeature(wb.part?.features[0]?.id ?? null);
    wb.cancel();
    expect(features()).toEqual(['Fillet 1']);
  });

  it('an edit of anything else finishes it first', () => {
    const { wb, part, steps, pick } = bench();
    pick('b');
    wb.apply({ kind: 'addParam', param: { id: 'P2', name: 'r', expr: '2 mm' } });
    expect(wb.making.id).not.toBeNull(); // a parameter made from one of its fields belongs to it
    wb.apply({ kind: 'renamePart', partId: part.id, name: 'Bracket' });
    wb.commit();
    expect(wb.making.id).toBeNull();
    expect(steps()).toHaveLength(3);
    wb.undo();
    expect(wb.part?.name).toBe(part.name);
    wb.undo();
    expect(wb.doc.params.map((p) => p.name)).toEqual(['wall']);
    expect(wb.part?.features).toEqual([]);
  });

  it('shows no fault for what is still to be picked, until it is done', () => {
    const { wb, part } = bench();
    wb.selectFeature(null);
    const hole = newFeatureFor('hole', part, { bodyCount: 1, sources: [] });
    wb.addFeature(hole, '/face');
    const status = (featureId: string, state: FeatureStatus['state']): FeatureStatus =>
      ({ featureId, state, cached: false, ms: 1 }) as FeatureStatus;
    const fillet = wb.part?.features[0]?.id ?? '';
    wb.publishStatuses([status(fillet, 'ok'), status(hole.id, 'needsAttention')]);
    expect(wb.treeStatuses.get()?.map((s) => s.state)).toEqual(['ok']);
    wb.selectFeature(null);
    expect(wb.treeStatuses.get()?.map((s) => s.state)).toEqual(['ok', 'needsAttention']);
  });
});
