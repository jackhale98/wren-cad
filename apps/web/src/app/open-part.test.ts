import type { Id, PrimitiveFeature, WrenDoc } from '@wren-cad/contracts';
import { standardPreset } from '@wren-cad/drawing';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureDrawingSupport } from '../doc/drawing-support';
import { newDrawing } from '../drawing/model';
import type { RegenLoop } from '../model/modeling';
import { followDocument, keptBecause, SPARE_PARTS } from './open-part';
import type { RegenView } from './state';
import type { Workbench as WorkbenchClass } from './workbench';

let Workbench: typeof WorkbenchClass;
beforeAll(async () => {
  // The workbench reads a few browser facts when built; a bare window answers them.
  const win = {
    navigator: { hardwareConcurrency: 4, userAgent: 'node', maxTouchPoints: 0 },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    location: { search: '', href: 'http://localhost/' },
  };
  vi.stubGlobal('window', win);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  Workbench = (await import('./workbench')).Workbench;
  await ensureDrawingSupport();
}, 60_000); // a cold start imports the whole workbench

const box = (id: Id, dz = '10 mm'): PrimitiveFeature =>
  ({
    id,
    type: 'primitive',
    name: `Box ${id}`,
    suppressed: false,
    shape: 'box',
    op: 'new',
    dx: '10 mm',
    dy: '10 mm',
    dz,
  }) as PrimitiveFeature;

let wb: WorkbenchClass;
let requests: number;
let forgotten: Id[];
const ids = () => wb.doc.parts.map((p) => p.id);
const [A, B] = ['PA', 'PB'];

/** Two parts with a box each, part A open. Never renders or starts the kernel. */
beforeEach(() => {
  wb = new Workbench();
  // What `start()` subscribes, without a page to run in.
  wb.store.subscribe((doc) => followDocument(wb, doc));
  const start: WrenDoc = {
    ...wb.doc,
    parts: [
      { id: A, name: 'Plate', features: [box('XA')], rollbackIndex: 1 },
      { id: B, name: 'Pin', features: [box('XB')], rollbackIndex: 1 },
    ],
  };
  expect(wb.store.load(start).ok).toBe(true);
  requests = 0;
  forgotten = [];
  wb.loop = {
    request: () => requests++,
    forget: (id: Id) => forgotten.push(id),
  } as unknown as RegenLoop;
});

const live = (partId: Id): RegenView => ({
  source: 'live',
  quality: 'fine',
  doc: wb.doc,
  result: {
    partId,
    revision: 1,
    features: [],
    bodies: [],
    sketches: [],
    totalMs: 1,
    cache: { hits: 0, misses: 0 },
  },
});
const resize = (partId: Id, id: Id, dz: string) => {
  const ok = wb.apply({ kind: 'updateFeature', partId, featureId: id, feature: box(id, dz) });
  expect(ok).toBe(true);
  wb.commit();
};

describe('the open part', () => {
  it('is the first one until another is opened', () => {
    expect(wb.part?.id).toBe(A);
    expect(wb.openPart(B)).toBe(true);
    expect(wb.part?.id).toBe(B);
    expect(wb.openPart('gone')).toBe(false);
    expect(wb.part?.id).toBe(B);
  });

  it('takes nothing of the last part along: no body, pick, status or open tool stays', () => {
    wb.regen.set(live(A));
    wb.treeStatuses.set([{ featureId: 'XA', state: 'ok', durationMs: 1 } as never]);
    wb.setTreeSelection(['XA']);
    wb.patchUi({ featureId: 'XA' });
    wb.heals = new Map([['XA', []]]);
    wb.openPart(B);
    expect(wb.regen.get()).toBeNull();
    expect(wb.treeStatuses.get()).toBeUndefined();
    expect(wb.treeSelection.get()).toEqual([]);
    expect(wb.ui.get()).toMatchObject({ featureId: null, selection: [], sketch: null });
    expect(wb.heals.size).toBe(0);
    expect(requests).toBe(1);
    expect(wb.fitPending).toBe(true);
  });

  it('opening the part that is open changes nothing', () => {
    wb.regen.set(live(A));
    expect(wb.openPart(A)).toBe(true);
    expect(wb.regen.get()).not.toBeNull();
    expect(requests).toBe(0);
  });

  it('waits while every configuration is exported: that uses the live model', () => {
    wb.config.setExportingAll(true);
    expect(wb.openPart(B)).toBe(false);
    expect(wb.addPart()).toBe(false);
    expect(wb.removePart(B)).toBe(false);
    expect(wb.doc.parts).toHaveLength(2);
    expect(wb.part?.id).toBe(A);
  });

  it('resolves configurations, attachments and the rolled-back view of that part', () => {
    wb.apply({
      kind: 'addConfiguration',
      partId: B,
      configuration: { id: 'CB', name: 'Tall', features: { XB: { fields: { '/dz': '99 mm' } } } },
    });
    wb.apply({ kind: 'setActiveConfiguration', partId: B, configurationId: 'CB' });
    wb.commit();
    expect(wb.config.resolved().doc).toBe(wb.doc); // part A has no configurations
    wb.openPart(B);
    expect(wb.config.activeName).toBe('Tall');
    expect(wb.config.effectiveFeature('XB')).toMatchObject({ dz: '99 mm' });
    wb.patchUi({ before: true, featureId: 'XB' });
    const view = wb.viewDoc();
    expect(view.parts.map((p) => p.rollbackIndex)).toEqual([1, 0]);
    expect(wb.partIn(view)?.id).toBe(B);
  });
});

describe('undo and redo across parts', () => {
  it('open the part the step changed', () => {
    wb.openPart(B);
    resize(B, 'XB', '20 mm');
    wb.openPart(A);
    wb.undo();
    expect(wb.part?.id).toBe(B);
    expect(wb.part?.features[0]).toMatchObject({ dz: '10 mm' });
    wb.openPart(A);
    wb.redo();
    expect(wb.part?.id).toBe(B);
    expect(wb.part?.features[0]).toMatchObject({ dz: '20 mm' });
  });

  it('stay where they are for a step of the open part or of the project', () => {
    resize(A, 'XA', '20 mm');
    wb.renameDocument('Clamp');
    wb.undo();
    wb.undo();
    expect(wb.part?.id).toBe(A);
  });

  it('undoing "New part" goes back to the part it was made from', () => {
    wb.openPart(B);
    expect(wb.addPart()).toBe(true);
    expect(wb.part?.name).toBe('Part 3');
    wb.undo();
    expect(ids()).toEqual([A, B]);
    expect(wb.part?.id).toBe(B);
    wb.redo();
    expect(wb.part?.name).toBe('Part 3');
  });

  it('undoing a delete opens the part that is back', () => {
    wb.openPart(B);
    expect(wb.removePart(B)).toBe(true);
    expect(wb.part?.id).toBe(A);
    wb.undo();
    expect(wb.part?.id).toBe(B);
  });
});

describe('undo and redo of what is not on screen', () => {
  const said = () => wb.ui.get().toast?.text ?? null;
  const drawingOf = (id: Id, name: string, partId: Id) =>
    newDrawing({
      id,
      name,
      subject: { kind: 'part', partId },
      sheetId: `${id}S`,
      scale: 1,
      defaults: { standard: standardPreset('iso'), projection: 'first' },
    });

  it('say what and where; a step that is visible says nothing', () => {
    resize(B, 'XB', '20 mm');
    wb.undo();
    expect(said()).toBe('Undid: Edit Box XB in Pin'); // opened, but it was not on screen
    wb.dismissToast();
    wb.redo();
    expect(said()).toBeNull();
    wb.openPart(A);
    wb.undo();
    wb.dismissToast();
    wb.openPart(A);
    wb.redo();
    expect(said()).toBe('Redid: Edit Box XB in Pin');
  });

  it('a drawing, unless it is the one in front', () => {
    wb.apply({ kind: 'addDrawing', drawing: drawingOf('D1', 'Pin sheet', B) });
    wb.apply({ kind: 'addDrawing', drawing: drawingOf('D2', 'Plate sheet', A) });
    const rename = (drawingId: Id, name: string) => {
      wb.apply({ kind: 'updateDrawing', drawingId, changes: { name } }, 'Edit view');
      wb.commit();
    };
    rename('D1', 'Pin drawing');
    wb.undo();
    expect(said()).toBe('Undid: Edit view in Pin sheet');
    expect(wb.part?.id).toBe(A); // it is not opened
    wb.openDrawing('D1');
    wb.dismissToast();
    wb.redo();
    expect(said()).toBeNull();
    // The label of a step that made or removed the whole thing says it already.
    wb.undo();
    wb.closeDrawing();
    wb.openPart(A);
    wb.undo();
    expect(said()).toBe('Undid: Add drawing Plate sheet');
  });

  it('a parameter', () => {
    wb.apply({ kind: 'addParam', param: { id: 'p', name: 'gap', expr: '5 mm' } });
    wb.commit();
    wb.undo();
    expect(said()).toBe('Undid: Add parameter gap');
  });
});

describe('the parts list', () => {
  it('duplicates a part under new ids and opens the copy', () => {
    expect(wb.duplicatePart(A)).toBe(true);
    const copy = wb.part;
    expect(copy?.name).toBe('Plate copy');
    expect(copy?.features[0]).toMatchObject({ dz: '10 mm' });
    expect(copy?.features[0]?.id).not.toBe('XA');
    wb.undo();
    expect(ids()).toEqual([A, B]);
  });

  it('renames in one step, and ignores an empty or unchanged name', () => {
    wb.renamePart(B, '  Dowel ');
    expect(wb.doc.parts[1]?.name).toBe('Dowel');
    const before = wb.doc;
    wb.renamePart(B, ' ');
    wb.renamePart(B, 'Dowel');
    expect(wb.doc).toBe(before);
    wb.undo();
    expect(wb.doc.parts[1]?.name).toBe('Pin');
  });

  it('keeps a part a drawing shows, and says why', () => {
    const drawing = newDrawing({
      id: 'D1',
      name: 'Pin sheet',
      subject: { kind: 'part', partId: B },
      sheetId: 'S1',
      scale: 1,
      defaults: { standard: standardPreset('iso'), projection: 'first' },
    });
    expect(wb.apply({ kind: 'addDrawing', drawing })).toBe(true);
    wb.commit();
    expect(wb.removePart(B)).toBe(false);
    expect(wb.ui.get().toast?.text).toContain('Pin sheet');
    const kept = (partId: Id) => keptBecause(wb.doc, { kind: 'removePart', partId });
    expect(kept(B)).toBe('‘Pin’ is used by ‘Pin sheet’. Before you delete it, remove it there.');
    expect(kept(A)).toBeNull();
    expect(ids()).toEqual([A, B]);
    // Opening the drawing opens its part; opening another part closes the drawing.
    wb.openDrawing('D1');
    expect(wb.part?.id).toBe(B);
    expect(wb.ui.get().drawing).toEqual({ id: 'D1' });
    wb.openPart(A);
    expect(wb.ui.get().drawing).toBeNull();
  });
});

describe('what the engine keeps', () => {
  it('releases the parts left longest ago, never the open one', () => {
    const more = ['P1', 'P2', 'P3', 'P4'];
    for (const id of more) {
      wb.apply({ kind: 'addPart', part: { id, name: id, features: [], rollbackIndex: 0 } });
    }
    wb.partBuilt(A);
    for (const id of more) wb.partBuilt(id); // e.g. a release builds the others
    expect(forgotten).toEqual(more.slice(0, more.length - SPARE_PARTS));
    expect(wb.builtParts.has(A)).toBe(true);
  });

  it('releases a deleted part', () => {
    wb.partBuilt(B);
    wb.removePart(B);
    expect(forgotten).toEqual([B]);
  });
});
