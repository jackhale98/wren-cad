// SPDX-License-Identifier: GPL-3.0-or-later
/** Drawings of assemblies in the document (M6 6.6, ADR-118). */
import type { Balloon, Command, Drawing, DrawingView, WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { createDocumentStore, validateDoc } from '../src';
import {
  drawingProblems,
  explodedViewOf,
  normalizeDrawings,
  planDuplicateDrawing,
  remapDrawing,
} from '../src/drawing';
import { ASM, DRAWN, id, req, sampleAssemblyDrawing, sampleDoc, sampleDrawing } from './fixtures';

const drawn = (change?: (d: Drawing) => void): WrenDoc => {
  const d = sampleAssemblyDrawing();
  change?.(d);
  return { ...sampleDoc(), drawings: [sampleDrawing(), d] };
};
const of = (doc: WrenDoc): Drawing => req(doc.drawings.find((d) => d.id === DRAWN.drawing));
const drawingId = DRAWN.drawing;

/** Applies commands one by one; undoing them all gives the first document back. */
function run(doc: WrenDoc, ...cmds: Command[]): { doc: WrenDoc; labels: (string | undefined)[] } {
  const store = createDocumentStore(doc, { trackModified: false });
  const before = store.getDoc();
  for (const c of cmds) {
    const r = store.apply(c);
    expect(r.ok, r.ok ? '' : r.error).toBe(true);
    expect(validateDoc(store.getDoc())).toEqual([]);
  }
  const after = store.getDoc();
  const labels = store.history().past.map((x) => x.label);
  while (store.undo());
  expect(store.getDoc()).toEqual(before);
  return { doc: after, labels };
}
const refusal = (doc: WrenDoc, cmd: Command): string => {
  const r = createDocumentStore(doc).apply(cmd);
  return r.ok ? 'accepted' : r.error;
};

const balloon = (over: Partial<Balloon> = {}): Balloon => ({
  id: id(799),
  viewId: DRAWN.front,
  path: [ASM.block],
  offset: [10.00049, 20],
  ...over,
});

describe('a drawing of an assembly', () => {
  it('is a valid document and passes the normaliser unchanged', () => {
    const doc = drawn();
    expect(validateDoc(doc)).toEqual([]);
    expect(normalizeDrawings(doc)).toEqual({ doc, notes: [] });
  });

  it('is added when the assembly exists', () => {
    const doc = sampleDoc();
    const { labels } = run(doc, { kind: 'addDrawing', drawing: sampleAssemblyDrawing() });
    expect(labels).toEqual(['Add drawing Asm drawing']);
    const ghost: Drawing = {
      ...sampleAssemblyDrawing(),
      subject: { kind: 'assembly', assemblyId: 'ghost' },
    };
    expect(refusal(doc, { kind: 'addDrawing', drawing: ghost })).toMatch(/Assembly ‘ghost’/);
    const wrong = { ...sampleAssemblyDrawing(), configurationId: 'ghost' };
    expect(refusal(doc, { kind: 'addDrawing', drawing: wrong })).toMatch(/Configuration ‘ghost’/);
    run(doc, {
      kind: 'addDrawing',
      drawing: { ...sampleAssemblyDrawing(), configurationId: ASM.config },
    });
  });

  it('checks its structure', () => {
    const problems = (change: (d: Drawing) => void) => {
      const d = sampleAssemblyDrawing();
      change(d);
      return drawingProblems(d).join('; ');
    };
    expect(problems(() => {})).toBe('');
    expect(problems((d) => Object.assign(d, { subject: { kind: 'assembly' } }))).toMatch(
      /subject.assemblyId/,
    );
    expect(problems((d) => Object.assign(d, { subject: { kind: 'sheet' } }))).toMatch(
      /subject.kind/,
    );
    expect(problems((d) => Object.assign(d, { partsList: { level: 'deep' } }))).toMatch(
      /partsList.level/,
    );
    expect(problems((d) => Object.assign(req(d.tables[0]), { columns: ['item', 'cost'] }))).toMatch(
      /columns\[1\]/,
    );
    expect(problems((d) => Object.assign(req(d.tables[0]), { columns: [] }))).toMatch(
      /at least one column/,
    );
    expect(problems((d) => Object.assign(req(d.balloons?.[0]), { path: [] }))).toMatch(
      /at least one component/,
    );
    expect(problems((d) => Object.assign(req(d.views[0]), { explodedViewId: '' }))).toMatch(
      /explodedViewId/,
    );
  });

  it('keeps what it shows from being deleted', () => {
    const doc = drawn();
    expect(refusal(doc, { kind: 'removeAssembly', assemblyId: ASM.asm })).toBe(
      '‘Asm’ is used by ‘Asm drawing’',
    );
    expect(
      refusal(doc, { kind: 'removeExplodedView', assemblyId: ASM.asm, viewId: ASM.view }),
    ).toBe('‘Exploded 1’ is used by ‘Asm drawing’');
    // A component may go: its balloon then needs attention.
    const { doc: after } = run(doc, {
      kind: 'removeInstances',
      assemblyId: ASM.asm,
      instanceIds: [ASM.block],
    });
    expect(of(after).balloons).toHaveLength(2);
  });

  it('changes to show something else only while nothing on it is about the assembly', () => {
    const subject = { kind: 'assembly', assemblyId: ASM.sub } as const;
    const change: Command = { kind: 'updateDrawing', drawingId, changes: { subject } };
    expect(refusal(drawn(), change)).toMatch(/before showing a different assembly/);
    const { doc } = run(
      drawn((d) => delete d.balloons),
      change,
    );
    expect(of(doc).subject).toEqual(subject);
  });

  it('counts parts or sub-assemblies, for the balloons and the list alike', () => {
    const { doc } = run(drawn(), {
      kind: 'updateDrawing',
      drawingId,
      changes: { partsList: { level: 'top' } },
    });
    expect(of(doc).partsList).toEqual({ level: 'top' });
  });

  it('has a parts list, and a drawing of a part has none', () => {
    const list = { ...req(sampleAssemblyDrawing().tables[0]), id: id(798) };
    const { labels } = run(
      drawn(),
      { kind: 'addTable', drawingId, table: list },
      { kind: 'updateTable', drawingId, table: { ...list, position: [10, 10] } },
      { kind: 'removeTable', drawingId, tableId: list.id },
    );
    expect(labels).toEqual(['Add parts list', 'Edit parts list', 'Delete table']);
    const part = sampleDrawing();
    const onPart = { ...list, sheetId: req(part.sheets[0]).id };
    expect(refusal(drawn(), { kind: 'addTable', drawingId: part.id, table: onPart })).toMatch(
      /Only a drawing of an assembly/,
    );
    const properties = req(part.tables.find((t) => t.kind === 'partProperties'));
    const onAssembly = { ...properties, id: id(797), sheetId: DRAWN.sheet };
    expect(refusal(drawn(), { kind: 'addTable', drawingId, table: onAssembly })).toMatch(
      /has a parts list instead/,
    );
  });
});

describe('balloons', () => {
  it('are added, moved and removed, rounded and sorted by id', () => {
    const second = balloon({ id: id(690000), path: [ASM.base] });
    const plain = drawn((d) => delete d.balloons);
    const added = run(plain, { kind: 'addBalloons', drawingId, balloons: [second, balloon()] });
    expect(added.labels).toEqual(['Add 2 balloons']);
    expect(of(added.doc).balloons?.map((b) => b.id)).toEqual([id(799), id(690000)]);
    expect(of(added.doc).balloons?.[0]?.offset).toEqual([10, 20]);

    const moved = run(drawn(), {
      kind: 'updateBalloons',
      drawingId,
      balloons: [balloon({ id: DRAWN.b1, viewId: DRAWN.iso, offset: [5, 6] })],
    });
    expect(moved.labels).toEqual(['Edit balloon']);
    expect(of(moved.doc).balloons?.[0]?.offset).toEqual([5, 6]);

    const gone = run(drawn(), {
      kind: 'removeBalloons',
      drawingId,
      balloonIds: [DRAWN.b1, DRAWN.b2],
    });
    expect('balloons' in of(gone.doc)).toBe(false);
  });

  it('are refused where they make no sense', () => {
    const add = (over: Partial<Balloon>, doc = drawn()) =>
      refusal(doc, { kind: 'addBalloons', drawingId, balloons: [balloon(over)] });
    expect(add({ viewId: 'ghost' })).toMatch(/View ‘ghost’/);
    expect(add({ id: ASM.block })).toMatch(/already in use/);
    expect(add({ path: [] })).toMatch(/at least one component/);
    expect(add({ viewId: DRAWN.iso })).toMatch(/already has a balloon/);
    expect(refusal(drawn(), { kind: 'addBalloons', drawingId, balloons: [] })).toMatch(
      /No balloon/,
    );
    const part = sampleDrawing();
    expect(
      refusal(drawn(), {
        kind: 'addBalloons',
        drawingId: part.id,
        balloons: [balloon({ viewId: req(part.views[0]).id })],
      }),
    ).toMatch(/Only a drawing of an assembly/);
    expect(refusal(drawn(), { kind: 'removeBalloons', drawingId, balloonIds: ['x'] })).toMatch(
      /‘x’ was not found/,
    );
  });

  it('go with their view and their sheet', () => {
    const { doc } = run(drawn(), { kind: 'removeViews', drawingId, viewIds: [DRAWN.iso] });
    expect('balloons' in of(doc)).toBe(false);
    const two = drawn((d) => d.sheets.push({ ...req(d.sheets[0]), id: id(796), name: 'Sheet 2' }));
    const { doc: after } = run(two, { kind: 'removeSheet', drawingId, sheetId: DRAWN.sheet });
    expect('balloons' in of(after)).toBe(false);
  });

  it('are repaired after a merge: a lost view, and two on one component', () => {
    const doc = drawn((d) => {
      req(d.balloons).push(
        balloon({ id: id(798), viewId: 'gone' }),
        balloon({ id: id(799), viewId: DRAWN.iso }),
      );
    });
    const r = normalizeDrawings(doc);
    expect(of(r.doc).balloons?.map((b) => b.id)).toEqual([DRAWN.b1, DRAWN.b2]);
    expect(r.notes.map((n) => n.kind)).toEqual(['balloonDropped', 'duplicateBalloonDropped']);
    const none = normalizeDrawings(
      drawn((d) => {
        d.balloons = [balloon({ viewId: 'gone' })];
      }),
    );
    expect('balloons' in of(none.doc)).toBe(false);
  });

  it('are copied with the drawing', () => {
    let n = 5000;
    const d = sampleAssemblyDrawing();
    const ids = planDuplicateDrawing(d, () => id(n++));
    const copy = remapDrawing(d, ids, id(9000), 'Copy', null);
    expect(copy.balloons?.map((b) => [b.id, b.viewId])).toEqual([
      [ids[DRAWN.b1], ids[DRAWN.iso]],
      [ids[DRAWN.b2], ids[DRAWN.iso]],
    ]);
    const { doc } = run(drawn(), {
      kind: 'duplicateDrawing',
      drawingId,
      newDrawingId: id(9000),
      name: 'Copy',
      configurationId: ASM.config,
      ids,
    });
    expect(doc.drawings).toHaveLength(3);
  });
});

describe('the exploded view of a view', () => {
  const base = (over: object = {}): DrawingView => ({
    ...(req(sampleAssemblyDrawing().views[0]) as DrawingView & { kind: 'base' }),
    ...over,
  });
  const iso = (over: object = {}): DrawingView => {
    const { explodedViewId: _, ...v } = req(sampleAssemblyDrawing().views[1]) as DrawingView & {
      kind: 'iso';
    };
    return { ...v, ...over };
  };
  const projected: DrawingView = {
    id: 'side',
    sheetId: DRAWN.sheet,
    kind: 'projected',
    parentId: DRAWN.front,
    from: 'left',
    layout: { kind: 'aligned', distance: 50 },
  };

  it('is its own, or that of the view it is made from', () => {
    const apart = base({ explodedViewId: 'E' });
    expect(explodedViewOf([base()], DRAWN.front)).toBeUndefined();
    expect(explodedViewOf([apart, projected], 'side')).toBe('E');
    expect(explodedViewOf([apart, iso()], DRAWN.iso)).toBe('E');
    expect(explodedViewOf([apart, iso({ explodedViewId: null })], DRAWN.iso)).toBeUndefined();
    expect(explodedViewOf([base(), iso({ explodedViewId: 'F' })], DRAWN.iso)).toBe('F');
    expect(explodedViewOf([projected], 'side')).toBeUndefined();
    const loop = [{ ...projected, parentId: 'side' }];
    expect(explodedViewOf(loop, 'side')).toBeUndefined();
  });

  it('stays when the view is detached from its parent', () => {
    const doc = drawn((d) => {
      d.views = [base({ explodedViewId: ASM.view }), iso()];
      delete d.balloons;
    });
    const { doc: after } = run(doc, {
      kind: 'removeViews',
      drawingId,
      viewIds: [DRAWN.front],
      dependents: 'detach',
    });
    expect(of(after).views).toMatchObject([
      { id: DRAWN.iso, kind: 'base', explodedViewId: ASM.view },
    ]);
  });
});
