// SPDX-License-Identifier: GPL-3.0-or-later
import type { AssemblyCommand, ExplodedView, WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  compileCommand,
  createDocumentStore,
  explodeOffsets,
  nextExplodedViewName,
  validateDoc,
} from '../src';
import { ASM, id, req, sampleDoc } from './fixtures';

const view = (over: Partial<ExplodedView> = {}): ExplodedView => ({
  id: id(800),
  name: 'Exploded 2',
  steps: [{ id: id(801), instances: [ASM.block], direction: [0, 0, 1], distance: 'width' }],
  ...over,
});
const views = (doc: WrenDoc) => req(doc.assemblies.find((a) => a.id === ASM.asm)).explodedViews;

/** Applies commands one by one; undoing them all gives the first document back. */
function run(...cmds: AssemblyCommand[]): { doc: WrenDoc; labels: (string | undefined)[] } {
  const store = createDocumentStore(sampleDoc());
  const before = store.getDoc();
  for (const c of cmds) {
    const r = store.apply(c);
    expect(r.ok, r.ok ? '' : r.error).toBe(true);
    expect(validateDoc(store.getDoc())).toEqual([]);
  }
  const doc = store.getDoc();
  const labels = store.history().past.map((x) => x.label);
  while (store.undo());
  expect(store.getDoc()).toEqual(before);
  return { doc, labels };
}
const refusal = (cmd: AssemblyCommand): string => {
  const c = compileCommand(sampleDoc(), cmd);
  return c.ok ? 'accepted' : c.error;
};
const on = { assemblyId: ASM.asm };

describe('commands', () => {
  it('add one after the others, its directions as unit vectors', () => {
    const steps = [
      { ...req(view().steps[0]), direction: [0, 3, 4], instances: [ASM.block, ASM.block] },
    ];
    const made = view({ steps } as never);
    const { doc, labels } = run({ kind: 'addExplodedView', ...on, view: made });
    expect(labels).toEqual(['Add Exploded 2']);
    expect(views(doc)?.map((v) => v.name)).toEqual(['Exploded 1', 'Exploded 2']);
    expect(views(doc)?.[1]?.steps[0]).toMatchObject({
      direction: [0, 0.6, 0.8],
      instances: [ASM.block],
    });
  });

  it('the first of an assembly', () => {
    const { doc } = run({
      kind: 'addExplodedView',
      assemblyId: ASM.sub,
      view: view({ steps: [] }),
    });
    expect(doc.assemblies.find((a) => a.id === ASM.sub)?.explodedViews).toHaveLength(1);
  });

  it('change one as a whole: steps come, change and go', () => {
    const old = req(views(sampleDoc())?.[0]);
    const step = req(old.steps[0]);
    const { doc } = run(
      { kind: 'updateExplodedView', ...on, view: { ...old, steps: [step, ...view().steps] } },
      {
        kind: 'updateExplodedView',
        ...on,
        view: { ...old, name: 'Open', steps: [{ ...req(view().steps[0]), distance: '12 mm' }] },
      },
    );
    expect(views(doc)).toEqual([
      { id: ASM.view, name: 'Open', steps: [{ ...req(view().steps[0]), distance: '12 mm' }] },
    ]);
  });

  it('take the last one away without leaving an empty list', () => {
    const { doc, labels } = run({ kind: 'removeExplodedView', ...on, viewId: ASM.view });
    expect(labels).toEqual(['Delete Exploded 1']);
    expect(views(doc)).toBeUndefined();
  });

  it('refuse what makes no sense', () => {
    const add = (over: Partial<ExplodedView>) =>
      refusal({ kind: 'addExplodedView', ...on, view: view(over) });
    const step = req(view().steps[0]);
    expect(add({ id: ASM.mate })).toMatch(/already in use/);
    expect(add({ steps: [{ ...step, id: ASM.step }] })).toMatch(/already in use/);
    expect(add({ name: ' ' })).toMatch(/needs a name/);
    expect(add({ steps: [{ ...step, direction: [0, 0, 0] }] })).toMatch(/needs a direction/);
    expect(add({ steps: [{ ...step, instances: [] }] })).toMatch(/needs a component/);
    expect(add({ steps: [{ ...step, instances: [ASM.subA] }] })).toMatch(/not in this assembly/);
    expect(refusal({ kind: 'updateExplodedView', ...on, view: view() })).toMatch(/not found/);
    expect(refusal({ kind: 'removeExplodedView', ...on, viewId: 'gone' })).toMatch(/not found/);
  });

  it('names count on', () => {
    expect(nextExplodedViewName({})).toBe('Exploded 1');
    expect(nextExplodedViewName({ explodedViews: views(sampleDoc()) ?? [] })).toBe('Exploded 2');
  });
});

describe('where a view puts components', () => {
  const doc = sampleDoc(); // width is 40 mm
  const steps: ExplodedView['steps'] = [
    { id: 'a', instances: ['p', 'q'], direction: [0, 0, 1], distance: 'width' },
    { id: 'b', instances: ['q'], direction: [1, 0, 0], distance: '-10 mm' },
  ];
  const at = (amount?: number) => Object.fromEntries(explodeOffsets(doc, steps, amount).offsets);

  it('adds up the steps of each', () => {
    expect(at()).toEqual({ p: [0, 0, 40], q: [-10, 0, 40] });
  });

  it('one step after the other while it opens', () => {
    expect(at(0)).toEqual({ p: [0, 0, 0], q: [0, 0, 0] });
    expect(at(0.25)).toEqual({ p: [0, 0, 20], q: [0, 0, 20] });
    expect(at(0.75)).toEqual({ p: [0, 0, 40], q: [-5, 0, 40] });
  });

  it('a distance that does not evaluate moves nothing, and says why', () => {
    const { offsets, failed } = explodeOffsets(doc, [{ ...req(steps[0]), distance: 'gone * 2' }]);
    expect(offsets.size).toBe(0);
    expect(failed.get('a')).toMatch(/gone/);
  });
});
