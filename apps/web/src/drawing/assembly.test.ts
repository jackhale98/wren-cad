/**
 * Drawings of assemblies (M6 6.6, ADR-118) on a `Workbench` with an engine of 10 mm cubes: which
 * parts are built for a drawing and when, where they are drawn, and what balloons and the parts
 * list do. The drawing kernel draws every part as the outline of its box.
 */

import type {
  Annotation,
  AnnotationResolution,
  Balloon,
  BaseView,
  Drawing,
  Id,
  IsoView,
  Mate,
  ProjectedCurve,
  RegenRequest,
  RegenResult,
  Vec2,
  Vec3,
  WrenDoc,
} from '@wren-cad/contracts';
import { projectBounds, standardPreset } from '@wren-cad/drawing';
import type { SheetPointer } from '@wren-cad/ui/drawing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowserGlobals } from '../app/testing/bench';
import { placedBounds } from '../assembly/geometry';
import { type AssemblyBench, assemblyBench, CUBE, cubeRecord, LID } from '../assembly/testing';
import { ensureDrawingSupport } from '../doc/drawing-support';
import { attentionRows } from './adapters';
import { AssemblySource } from './assembly-source';
import { DrawingController } from './controller';
import { buildExport } from './exports';
import { beginInteraction } from './interact';
import type { Composition, DrawingKernel } from './kernel';
import {
  createDimension,
  deleteAnnotation,
  pickEdge,
  reattachPick,
  startReattach,
  updateAnnotation,
} from './ops-annot';
import {
  addPartsList,
  arrangeViewBalloons,
  balloonAll,
  nudgeBalloon,
  setPartsListLevel,
} from './ops-balloons';
import { ownAnnotations } from './ops-forms';
import { updateTable } from './ops-tables';
import { setWhole } from './ops-views';
import type { AssemblyBuilt } from './pipeline';
import { partsListTable } from './pipeline-assembly';

beforeAll(installBrowserGlobals);
beforeAll(async () => {
  await import('../app/workbench');
  await ensureDrawingSupport();
}, 60_000);

let b: AssemblyBench;
let c: DrawingController;
/** What the drawing kernel was given, one entry per view. */
let drawn: Composition[];
let built: string[];
/** Parts that do not build, with the message; `null` = a mesh. */
let broken: Map<Id, string | null>;
let during: ((partId: Id) => void) | undefined;

const kernel: DrawingKernel = {
  async project(shape, request) {
    if (!('parts' in shape)) throw new Error('a part on its own');
    drawn.push(shape);
    const curves = shape.shape.parts.flatMap((p): ProjectedCurve[] => {
      const part = shape.parts.find((x) => x.key === p.shapeKey);
      if (!part) throw new Error('not loaded');
      const { x, y } = request.frame;
      const n = [
        x[1] * y[2] - x[2] * y[1],
        x[2] * y[0] - x[0] * y[2],
        x[0] * y[1] - x[1] * y[0],
      ] as Vec3;
      const { min, max } = projectBounds({ x, y, n }, placedBounds(part.bounds, p.placement));
      const at: Vec2[] = [min, [max[0], min[1]], max, [min[0], max[1]]];
      return at.map((a, i) => ({
        role: 'visible',
        edge: 'sharp',
        name: `e${i}`,
        path: p.path,
        curve: { kind: 'line', a, b: at[(i + 1) % 4] as Vec2 },
      }));
    });
    const value = { key: request.shapeKey, curves, bounds: { min: [0, 0], max: [1, 1] }, ms: 1 };
    return { ok: true, value: value as never };
  },
  dispose() {},
};

/** The left (`e3`) and right (`e1`) edge of a cube as the front view shows them; no others. */
function answersOf(doc: WrenDoc, partId: Id): AnnotationResolution[] {
  const part = doc.parts.find((p) => p.id === partId);
  const width = Number.parseFloat((part?.features[0] as { dx?: string } | undefined)?.dx ?? '');
  const at: Record<string, number> = { e1: width, e3: 0 };
  return (part?.annotations ?? []).map((a): AnnotationResolution => {
    const name = a.refs[0]?.name ?? '';
    const x = at[name];
    const base = { annotationId: a.id };
    if (name === 'top' || name === 'bottom') {
      const [z, up] = name === 'top' ? [10, 1] : [0, -1];
      const plane = { kind: 'plane', origin: [5, 5, z], normal: [0, 0, up], outline: [] } as const;
      return { ...base, state: 'ok', anchors: [plane as never] };
    }
    if (x === undefined)
      return { ...base, state: 'needsAttention', cause: { featureId: partId, kind: 'changed' } };
    return { ...base, state: 'ok', anchors: [{ kind: 'line', a: [x, 0, 0], b: [x, 0, 10] }] };
  });
}

/** An engine that answers with a cube, and a mass for a part with a material. */
function engine() {
  let revision = 0;
  let running = 0;
  const open = new Set<string>();
  return {
    regenerate: vi.fn(async ({ doc, partId, slot = 'main' }: RegenRequest) => {
      during?.(partId);
      expect(++running, 'one part at a time').toBe(1);
      built.push(`${partId} ${slot}`);
      await Promise.resolve();
      running--;
      open.add(`${partId} ${slot}`);
      const steel = doc.parts.find((p) => p.id === partId)?.material ? 2 : undefined;
      const message = broken.get(partId);
      const bodies = message ? [] : cubeRecord(doc, partId, steel).bodies;
      const features = message ? [{ state: 'error', error: { message } }] : [];
      const annotations = answersOf(doc, partId);
      const result = { revision: ++revision, features, bodies, sketches: [], annotations };
      return result as unknown as RegenResult;
    }),
    connectors: vi.fn(async (partId: Id) => {
      const bodies = broken.has(partId) ? [] : (cubeRecord(b.wb.doc, partId).connectors ?? []);
      return { ok: true, value: { revision, bodies } };
    }),
    shapeForDrawing: vi.fn(async (partId: Id, slot = 'main') => {
      expect(open.has(`${partId} ${slot}`)).toBe(true);
      const box = { min: [0, 0, 0], max: [10, 10, 10] };
      return { ok: true, value: { key: `${partId} ${slot}`, brep: new Uint8Array(), bounds: box } };
    }),
    closePart: vi.fn(async (partId: Id, slot: string) => void open.delete(`${partId} ${slot}`)),
  };
}
let port: ReturnType<typeof engine>;

beforeEach(async () => {
  drawn = [];
  built = [];
  broken = new Map();
  during = undefined;
  b = await assemblyBench();
  // Two cubes 30 mm apart, and a lid on the first one.
  await b.s.insert({ kind: 'part', partId: CUBE });
  await b.s.insert({ kind: 'part', partId: CUBE });
  await b.s.insert({ kind: 'part', partId: LID });
  place('Cube 2', [30, 0, 0]);
  place('Lid 1', [0, 0, 10]);
  b.wb.commit();
  port = engine();
  b.wb.boot = { modeling: Promise.resolve({ port }), dispose() {} } as never;
  c = new DrawingController(b.wb, kernel);
  c.start();
});
afterEach(() => {
  c.dispose();
  vi.restoreAllMocks();
  b.wb.autosaver.cancel();
  b.wb.dispose();
});

const here = () => {
  if (!b.s.assembly) throw new Error('no assembly');
  return b.s.assembly;
};
function place(name: string, origin: Vec3, x: Vec3 = [1, 0, 0]) {
  const poses = { [b.id(name)]: { origin, z: [0, 0, 1] as Vec3, x } };
  if (!b.wb.apply({ kind: 'placeInstances', assemblyId: here().id, poses })) throw new Error();
}
function explode(name: string, by: string): Id {
  const step = { id: 'ST', instances: [b.id(name)], direction: [0, 0, 1] as Vec3, distance: by };
  const view = { id: 'EX', name: 'Apart', steps: [step] };
  const ok = b.wb.apply({ kind: 'addExplodedView', assemblyId: here().id, view });
  if (!ok) throw new Error('no exploded view');
  b.wb.commit();
  return view.id;
}
const iso = { standard: standardPreset('iso'), projection: 'first' as const };
const create = async (): Promise<Drawing> => {
  await c.create(iso);
  await c.settled();
  const d = c.drawing();
  if (!d) throw new Error(c.ui.get().error ?? 'no drawing');
  return d;
};
const sheet = (): AssemblyBuilt => {
  const x = c.assemblyBuilt();
  if (!x) throw new Error(c.ui.get().error ?? 'not built');
  return x;
};
/** An edit, and the sheet that shows it. */
async function edit(fn: () => unknown): Promise<AssemblyBuilt> {
  fn();
  b.wb.commit();
  c.schedule(0);
  await c.settled();
  return sheet();
}
const setView = (change: Partial<BaseView>) => {
  const d = c.drawing() as Drawing;
  const view = { ...(d.views[0] as BaseView), ...change };
  return c.apply({ kind: 'updateView', drawingId: d.id, view }, 'view');
};
const numbers = () =>
  sheet()
    .build.balloons.map((x) => x.items.flatMap((i) => (i.kind === 'text' ? [i.text] : [])).join())
    .sort();
const problems = () => sheet().build.attention.map((e) => e.message);
const toast = () => c.ui.get().toast?.text;

describe('a new drawing of the open assembly', () => {
  it('shows every component where it is, each part built once', async () => {
    const d = await create();
    expect(d).toMatchObject({
      name: 'Assembly 1 drawing',
      subject: { kind: 'assembly', assemblyId: here().id },
    });
    expect(d.configurationId).toBeUndefined();
    expect(built).toEqual([`${CUBE} main`, `${LID} main`]);
    const [first] = drawn;
    expect(first?.parts.map((p) => p.key).sort()).toEqual([`${CUBE} main`, `${LID} main`]);
    expect(first?.shape.parts.map((p) => [p.path, p.placement.origin])).toEqual([
      [[b.id('Cube 1')], [0, 0, 0]],
      [[b.id('Cube 2')], [30, 0, 0]],
      [[b.id('Lid 1')], [0, 0, 10]],
    ]);
    expect(first?.shape.bounds).toEqual({ min: [0, 0, 0], max: [40, 10, 20] });
    expect(sheet().build.attention).toEqual([]);
  });

  it('is one undo step, and nothing is asked of the engine for a later edit of the sheet', async () => {
    const before = b.wb.doc;
    await create();
    b.wb.undo();
    expect(b.wb.doc.drawings).toEqual(before.drawings);
    b.wb.redo();
    await edit(() => setView({ label: 'Front' }));
    expect(built).toHaveLength(2);
  });

  it('says why there is none when nothing can be drawn', async () => {
    broken.set(CUBE, 'No profile').set(LID, 'No profile');
    await c.create(iso);
    expect(b.wb.doc.drawings).toEqual([]);
    expect(c.ui.get()).toMatchObject({ phase: 'missing' });
    expect(c.ui.get().error).toContain('has anything to draw');
  });

  it('is not made when it was closed while the parts were prepared', async () => {
    during = () => c.dispose();
    await c.create(iso);
    expect(b.wb.doc.drawings).toEqual([]);
  });

  it('is offered for an assembly with components only', async () => {
    b.wb.openDrawing(null);
    expect(b.wb.ui.get().drawing).toEqual({ id: null });
    b.wb.closeDrawing();
    for (const i of [...here().instances])
      b.wb.apply({ kind: 'removeInstances', assemblyId: here().id, instanceIds: [i.id] } as never);
    expect(here().instances).toEqual([]);
    b.wb.openDrawing(null);
    expect(b.wb.ui.get().drawing).toBeNull();
    expect(b.wb.ui.get().toast?.text).toContain('Insert a component first');
  });
});

describe('opening', () => {
  it('a drawing of an assembly opens the assembly, one of a part leaves it', async () => {
    const d = await create();
    const assemblyId = here().id;
    b.wb.openPart(CUBE);
    b.wb.openDrawing(d.id);
    await vi.waitFor(() => expect(b.wb.ui.get().drawing).toEqual({ id: d.id }));
    expect(b.wb.openAssemblyId.get()).toBe(assemblyId);
  });

  it('a drawing of an assembly that is gone still opens, and says so', async () => {
    const d = await create();
    const gone = { ...b.wb.doc, assemblies: [] };
    expect(b.wb.store.load(gone).ok).toBe(true);
    b.wb.openDrawing(d.id);
    expect(b.wb.ui.get().drawing).toEqual({ id: d.id });
    await c.open(d.id);
    await c.settled();
    expect(c.ui.get()).toMatchObject({ phase: 'missing' });
    expect(c.ui.get().error).toContain('no longer exists');
  });
});

describe('what a view shows', () => {
  it('follows a component that moves, without building the parts again', async () => {
    await create();
    const x = await edit(() => place('Cube 2', [50, 0, 0]));
    expect(built).toHaveLength(2);
    expect(x.boundsOf(x.drawing.views[0] as BaseView).max[0]).toBe(60);
  });

  it('builds only the part that changed', async () => {
    await create();
    const old = b.wb.doc.parts[1]?.features[0];
    const feature = { ...old, dx: '12 mm' } as never;
    await edit(() =>
      b.wb.apply({ kind: 'updateFeature', partId: LID, featureId: old?.id as Id, feature }),
    );
    expect(built).toEqual([`${CUBE} main`, `${LID} main`, `${LID} main`]);
  });

  it('a hidden component is drawn, a suppressed one is not', async () => {
    await create();
    const set = (changes: object) =>
      b.wb.apply({
        kind: 'updateInstances',
        assemblyId: here().id,
        instances: [{ ...here().instances[2], ...changes }],
      } as never);
    await edit(() => set({ visible: false }));
    expect(drawn.at(-1)?.shape.parts).toHaveLength(3);
    await edit(() => set({ suppressed: true }));
    expect(drawn.at(-1)?.shape.parts).toHaveLength(2);
  });

  it('an exploded view takes the components apart in that view only', async () => {
    const id = explode('Lid 1', '25 mm');
    const d = await create();
    const front = d.views[0] as BaseView;
    const pictorial: IsoView = {
      id: 'ISO',
      sheetId: front.sheetId,
      kind: 'iso',
      parentId: front.id,
      corner: 'topRight',
      layout: { kind: 'free', position: [250, 150] },
      explodedViewId: id,
    };
    const lid = () => drawn.map((x) => x.shape.parts[2]?.placement.origin[2]).sort();
    drawn = [];
    const x = await edit(() =>
      c.apply({ kind: 'addView', drawingId: d.id, view: pictorial }, 'iso'),
    );
    expect(new Set(lid())).toEqual(new Set([10, 35]));
    expect(x.boundsOf(front).max[2]).toBe(20);
    expect(x.boundsOf(pictorial).max[2]).toBe(45);
  });

  it('says so when a step of the exploded view has no distance', async () => {
    const id = explode('Lid 1', 'gap');
    await create();
    await edit(() => setView({ explodedViewId: id }));
    expect(problems()).toEqual([expect.stringContaining('A step of the exploded view')]);
  });

  it('says so when a mate does not hold', async () => {
    await create();
    const face = (name: string, f: string) => ({
      ref: { kind: 'face', name: f, path: [b.id(name)] },
    });
    const mate = { id: 'M', name: 'Stack', type: 'fasten' };
    const lost = { ...mate, a: face('Lid 1', 'bottom'), b: face('Cube 1', 'gone') };
    await edit(() =>
      b.wb.apply({ kind: 'addMate', assemblyId: here().id, mate: lost as unknown as Mate }),
    );
    expect(problems()).toEqual([
      'The mate ‘Stack’ does not hold, so components may not be where they belong',
    ]);
  });
});

describe('parts that cannot be drawn', () => {
  it('one that was not built is named, and the drawing is not exported without it', async () => {
    broken.set(LID, 'The sketch is not closed.');
    await create();
    expect(drawn.at(-1)?.shape.parts).toHaveLength(2);
    expect(problems()).toEqual(['Lid is not drawn, as it was not built: The sketch is not closed']);
    await expect(buildExport(c, 'svg', 'sheet')).rejects.toThrow('Lid could not be built');
  });

  it('a mesh is named, and the rest can be exported', async () => {
    broken.set(LID, null);
    await create();
    expect(sheet().build.attention).toMatchObject([
      { severity: 'warning', message: 'Lid is not drawn: it is a mesh' },
    ]);
    const [file] = await buildExport(c, 'svg', 'sheet');
    expect(new TextDecoder().decode(file?.bytes)).toContain('<svg');
  });

  it('a kernel that is not there is no property of the part: it is asked again', async () => {
    b.wb.boot = null;
    const source = new AssemblySource(b.wb);
    expect(await source.get(b.wb.doc, here().id, [null])).toMatchObject({
      ok: false,
      reason: 'error',
      message: 'The geometry kernel did not start',
    });
    b.wb.boot = { modeling: Promise.resolve({ port }), dispose() {} } as never;
    expect(await source.get(b.wb.doc, here().id, [null])).toMatchObject({ ok: true });
  });

  it('an engine that breaks off is named, and the part is tried again with the next change', async () => {
    during = (partId) => {
      if (partId === CUBE) throw new Error('The worker stopped');
    };
    await create();
    expect(problems()).toEqual(['Cube is not drawn, as it was not built: The worker stopped']);
    during = undefined;
    await edit(() => setView({ label: 'Front' }));
    expect(problems()).toEqual([]);
    expect(drawn.at(-1)?.shape.parts).toHaveLength(3);
    expect(built).toEqual([`${LID} main`, `${CUBE} main`]);
  });

  it('a part that changes while it is waited for is asked for again', async () => {
    const source = new AssemblySource(b.wb);
    const { doc } = b.wb;
    const old = doc.parts[1]?.features[0];
    during = (partId) => {
      if (partId !== CUBE) return;
      const feature = { ...old, dx: '12 mm' } as never;
      b.wb.apply({ kind: 'updateFeature', partId: LID, featureId: old?.id as Id, feature });
    };
    expect(await source.get(doc, here().id, [null])).toEqual({ ok: false, reason: 'pending' });
    expect(await source.get(b.wb.doc, here().id, [null])).toMatchObject({ ok: true });
    expect(built).toEqual([`${CUBE} main`, `${LID} main`]);
  });

  it('another configuration is built beside the one of the part, and closed again', async () => {
    const configuration = { id: 'T', name: 'Tall' };
    b.wb.apply({ kind: 'addConfiguration', partId: LID, configuration } as never);
    b.wb.apply({
      kind: 'updateInstances',
      assemblyId: here().id,
      instances: [{ ...here().instances[2], configurationId: 'T' }],
    } as never);
    await create();
    expect(built).toEqual([`${CUBE} main`, `${LID} config:T`]);
    expect(port.closePart.mock.calls).toEqual([[LID, 'config:T']]);
  });
});

describe('balloons', () => {
  const pointer = (at: Vec2): SheetPointer => ({
    at,
    px: { x: 0, y: 0 },
    pointerType: 'mouse',
    button: 0,
    shift: false,
    alt: false,
    ctrl: false,
    tol: 1,
    mm: 0.2,
  });
  /** A point on the outline of a component in the first view. */
  const onLine = (name: string): Vec2 => {
    const ctx = sheet().build.balloonContext((sheet().drawing.views[0] as BaseView).id);
    const points = ctx?.outlines?.pointsOf([b.id(name)]) ?? [];
    const clear = points.find((p) => ctx?.outlines?.isClear(p, [b.id(name)]));
    if (!clear) throw new Error(`nothing of ${name}`);
    return clear;
  };
  const balloons = (): Balloon[] => c.drawing()?.balloons ?? [];

  it('for all items: one each, numbered as the parts list, in one undo step', async () => {
    await create();
    await edit(() => balloonAll(c));
    expect(numbers()).toEqual(['1', '2']);
    const [p, q] = sheet().build.balloons.map((x) => x.circle);
    expect(Math.hypot((p?.center[0] ?? 0) - (q?.center[0] ?? 0), 0)).toBeGreaterThan(0);
    expect(problems()).toEqual([]);
    await edit(() => balloonAll(c));
    expect(balloons()).toHaveLength(2);
    expect(toast()).toContain('Every item');
    b.wb.undo();
    expect(balloons()).toEqual([]);
  });

  it('the tool puts one where there is room on a click, and where a drag ends', async () => {
    await create();
    c.setTool('balloon');
    const start = onLine('Cube 2');
    const click = beginInteraction(c, pointer(start));
    await edit(() => click?.up?.(pointer(start), false));
    expect(balloons()).toMatchObject([{ path: [b.id('Cube 2')] }]);
    expect(c.ui.get().selected).toEqual({ kind: 'balloon', id: balloons()[0]?.id });
    expect(numbers()).toEqual(['1']);

    const lid = onLine('Lid 1');
    const end: Vec2 = [lid[0] - 30, lid[1] + 40];
    const drag = beginInteraction(c, pointer(lid));
    drag?.move?.(pointer(end));
    expect(balloons()).toHaveLength(1);
    await edit(() => drag?.up?.(pointer(end), true));
    const placed = sheet().build.balloons.find((x) => x.balloonId === balloons()[1]?.id);
    expect(placed?.circle.center[0]).toBeCloseTo(end[0], 1);
    expect(placed?.circle.center[1]).toBeCloseTo(end[1], 1);
    // The same component again: no second one.
    beginInteraction(c, pointer(onLine('Lid 1')));
    expect(toast()).toContain('already');
    expect(balloons()).toHaveLength(2);
  });

  it('moves with a drag and with the arrow keys, and can be deleted', async () => {
    await create();
    await edit(() => balloonAll(c));
    c.setTool('select');
    const first = sheet().build.balloons[0];
    const from = first?.circle.center as Vec2;
    const to: Vec2 = [from[0] + 10, from[1] + 5];
    const drag = beginInteraction(c, pointer(from));
    drag?.move?.(pointer(to));
    await edit(() => drag?.up?.(pointer(to), true));
    const at = () =>
      sheet().build.balloons.find((x) => x.balloonId === first?.balloonId)?.circle.center as Vec2;
    expect(at()[0]).toBeCloseTo(to[0], 1);
    await edit(() => nudgeBalloon(c, first?.balloonId as Id, [0, 1], true));
    expect(at()[1]).toBeCloseTo(to[1] + 5, 1);
    await edit(() => arrangeViewBalloons(c, first?.viewId as Id));
    expect(at()[1]).not.toBeCloseTo(to[1] + 5, 1);
    expect(c.ui.get().selected).toEqual({ kind: 'balloon', id: first?.balloonId });
    await edit(() => c.deleteSelected());
    expect(balloons()).toHaveLength(1);
  });

  it('keeps the number of its row when the parts list changes, and says when it lost it', async () => {
    await create();
    await edit(() => balloonAll(c));
    // The cubes go: the lid is item 1 now.
    const ids = [b.id('Cube 1'), b.id('Cube 2')];
    await edit(() =>
      b.wb.apply({ kind: 'removeInstances', assemblyId: here().id, instanceIds: ids } as never),
    );
    expect(numbers()).toEqual(['1', '?']);
    expect(sheet().build.attention).toMatchObject([
      { severity: 'attention', subject: { kind: 'balloon' } },
    ]);
  });
});

describe('the parts list', () => {
  it('stands on the title block, one per sheet, with a row per item', async () => {
    await create();
    await edit(() => addPartsList(c));
    const [table] = sheet().drawing.tables;
    expect(table).toMatchObject({ kind: 'partsList', anchor: 'bottomRight' });
    const data = table && sheet().tableData(table);
    expect(data?.header).toEqual(['ITEM', 'QTY', 'PART NO.', 'NAME', 'MATERIAL']);
    expect(data?.rows.map((r) => [r[0], r[1], r[3]])).toEqual([
      ['1', '2', 'Cube'],
      ['2', '1', 'Lid'],
    ]);
    const { box } = sheet().build.sheets[0]?.template.titleBlock ?? {};
    expect(table?.position).toEqual(box?.max);
    expect(problems()).toEqual([]);
    await edit(() => addPartsList(c));
    expect(sheet().drawing.tables).toHaveLength(1);
  });

  it('has the mass of one and of all, empty where a part has no material', async () => {
    b.wb.apply({ kind: 'setMaterial', partId: CUBE, material: { name: 'S', density: '8 g/cm^3' } });
    await create();
    await edit(() => addPartsList(c));
    const table = sheet().drawing.tables[0];
    if (table?.kind !== 'partsList') throw new Error('no parts list');
    const columns = ['quantity', 'material', 'massEach', 'mass'] as const;
    await edit(() =>
      updateTable(c, { ...table, columns: [...columns], massUnit: 'kg' }, 'columns'),
    );
    const shown = sheet().drawing.tables[0];
    expect(shown && sheet().tableData(shown)).toMatchObject({
      header: ['QTY', 'MATERIAL', 'MASS EACH (kg)', 'TOTAL MASS (kg)'],
      rows: [
        ['2', 'S', '2', '4'],
        ['1', '', '', ''],
      ],
      align: ['center', 'left', 'right', 'right'],
    });
  });

  it('counts sub-assemblies or the parts in them, and the balloons with it', async () => {
    const inner = here().id;
    b.wb.apply({
      kind: 'addAssembly',
      assembly: {
        id: 'OUTER',
        name: 'Outer',
        mates: [],
        instances: [
          {
            id: 'SUB',
            name: 'Sub',
            of: { kind: 'assembly', assemblyId: inner },
            placement: { origin: [0, 0, 0], z: [0, 0, 1], x: [1, 0, 0] },
          },
        ],
      },
    } as never);
    b.wb.commit();
    await b.wb.openAssembly('OUTER');
    await create();
    await edit(() => balloonAll(c));
    expect(sheet().rows.map((r) => r.name)).toEqual(['Assembly 1']);
    expect(numbers()).toEqual(['1']);
    await edit(() => setPartsListLevel(c, 'parts'));
    expect(sheet().rows.map((r) => [r.name, r.quantity])).toEqual([
      ['Cube', 2],
      ['Lid', 1],
    ]);
    expect(problems()).toEqual([expect.stringContaining('parts list')]);
    await edit(() => balloonAll(c));
    expect(numbers()).toEqual(['1', '2', '?']);
  });

  it('writes a mass with four digits, in its unit', () => {
    const row = { id: 'r', item: 1, quantity: 3, name: 'Bolt', partNumber: 'B-1', paths: [] };
    const table = { columns: ['mass', 'configuration'], massUnit: 'g' };
    const text = partsListTable(table as never, [row as never], () => 0.0123456);
    expect(text.rows).toEqual([['37.04', '']]);
  });
});

describe('dimensions between components (7)', () => {
  const front = () => (sheet().drawing.views[0] as BaseView).id;
  const pick = (name: string, edge: string) => {
    const p = pickEdge(c, front(), edge, [100, 100], 'edge', [b.id(name)]);
    if (!p) throw new Error(`no ${edge} of ${name}`);
    return p;
  };
  const measure = async () => {
    await create();
    await createDimension(c, [pick('Cube 1', 'e1'), pick('Cube 2', 'e3')]);
    return edit(() => {});
  };
  const own = (): Annotation => here().annotations?.[0] as Annotation;
  const said = () => sheet().resolutionsIn(front())?.get(own().id);

  it('two of one part are told apart by the component, in one undo step', async () => {
    const before = b.wb.doc;
    await measure();
    expect(own()).toMatchObject({
      kind: 'linear',
      refs: [
        { name: 'e1', path: [b.id('Cube 1')] },
        { name: 'e3', path: [b.id('Cube 2')] },
      ],
    });
    expect(said()).toMatchObject({ state: 'ok', value: 20 });
    expect(sheet().build.placed[0]?.textBox.length).toBeGreaterThan(0);
    expect(problems()).toEqual([]);
    b.wb.undo();
    expect(b.wb.doc.assemblies).toEqual(before.assemblies);
  });

  it('follows a component that moves, turns, or whose part changes', async () => {
    await measure();
    const n = built.length;
    await edit(() => place('Cube 2', [45, 0, 0]));
    expect(said()?.value).toBe(35);
    expect(built).toHaveLength(n);
    const old = b.wb.doc.parts[0]?.features[0];
    const feature = { ...old, dx: '12 mm' } as never;
    await edit(() =>
      b.wb.apply({ kind: 'updateFeature', partId: CUBE, featureId: old?.id as Id, feature }),
    );
    expect(said()?.value).toBe(33);
    await edit(() => place('Cube 2', [45, 0, 0], [-1, 0, 0]));
    expect(said()?.value).toBe(33);
    await edit(() => place('Cube 2', [45, 0, 0], [Math.SQRT1_2, Math.SQRT1_2, 0]));
    expect(said()?.state).toBe('ok');
  });

  it('measures between faces that mates hold parallel, at an odd angle', async () => {
    const assemblyId = here().id;
    const face = (name: string, f: string) => ({
      ref: { kind: 'face', name: f, path: [b.id(name)] },
    });
    const turn = 0.6512;
    const z: Vec3 = [0, Math.sin(turn), Math.cos(turn)];
    const lean = 1.234;
    const poses = {
      [b.id('Cube 1')]: { origin: [3, 4, 5], z, x: [1, 0, 0] },
      [b.id('Cube 2')]: {
        origin: [40, 7, 60],
        z: [Math.sin(lean), 0, Math.cos(lean)],
        x: [Math.cos(lean), 0, -Math.sin(lean)],
      },
    };
    const [one] = here().instances;
    b.wb.apply({ kind: 'placeInstances', assemblyId, poses } as never);
    b.wb.apply({
      kind: 'updateInstances',
      assemblyId,
      instances: [{ ...one, fixed: true, placement: poses[b.id('Cube 1')] }],
    } as never);
    const planar = (id: string, f: string, g: string, by: string) => ({
      kind: 'addMate',
      assemblyId,
      mate: {
        id,
        name: id,
        type: 'planar',
        a: face('Cube 2', f),
        b: face('Cube 1', g),
        offset: { distance: by },
      },
    });
    expect(b.wb.apply(planar('M1', 'bottom', 'top', '12.5 mm') as never)).toBe(true);
    expect(b.wb.apply(planar('M2', 'left', 'right', '3 mm') as never)).toBe(true);
    await create();
    expect(problems()).toEqual([]);
    const annotation = {
      id: 'GAP',
      kind: 'linear',
      origin: { kind: 'model' },
      refs: [face('Cube 1', 'top').ref, face('Cube 2', 'bottom').ref],
    };
    const placement = {
      id: 'GP',
      annotationId: 'GAP',
      viewId: front(),
      layout: { kind: 'offset', distance: 10 },
    };
    const place = { drawingId: c.drawing()?.id, placement };
    await edit(() =>
      c.apply({ kind: 'addAnnotation', assemblyId, annotation, place } as never, 'x'),
    );
    expect(said()?.error).toBeUndefined();
    expect(said()?.value).toBeCloseTo(12.5, 4);
  });

  it('a component that is deleted leaves it needing attention, one that is suppressed does not', async () => {
    await measure();
    const cube = here().instances.find((i) => i.name === 'Cube 2');
    const instances = [{ ...cube, suppressed: true }];
    const assemblyId = here().id;
    await edit(() => b.wb.apply({ kind: 'updateInstances', assemblyId, instances } as never));
    expect(said()).toMatchObject({ state: 'suppressed' });
    await edit(() => b.wb.undo());
    expect(said()?.value).toBe(20);
    const instanceIds = [cube?.id as Id];
    await edit(() => b.wb.apply({ kind: 'removeInstances', assemblyId, instanceIds }));
    expect(said()).toMatchObject({ state: 'needsAttention' });
    expect(said()?.value).toBeUndefined();
    expect(attentionRows(sheet())[0]).toMatchObject({
      message: expect.stringContaining('The component it was on is no longer there'),
      reattachable: true,
    });
    // Put on another component by hand, it measures again.
    startReattach(c, own().id);
    await reattachPick(c, pick('Cube 1', 'e3'));
    await reattachPick(c, pick('Cube 1', 'e1'));
    await edit(() => {});
    expect(own().refs.map((r) => r.path)).toEqual([[b.id('Cube 1')], [b.id('Cube 1')]]);
    expect(said()).toMatchObject({ state: 'ok', value: 10 });
  });

  it('a reference the part no longer has is never put on another edge', async () => {
    await measure();
    const a = own();
    const refs = [a.refs[0], { ...a.refs[1], name: 'gone' }];
    await edit(() =>
      c.apply(
        {
          kind: 'updateAnnotation',
          ...sheet().owner,
          annotationId: a.id,
          annotation: { ...a, refs },
        } as never,
        'x',
      ),
    );
    expect(said()).toMatchObject({ state: 'needsAttention', unresolved: [{ path: '/refs/1' }] });
    expect(attentionRows(sheet())[0]?.message).toContain('Cube 2');
  });

  it('a view that takes the components apart does not show it, and refuses a new one', async () => {
    await measure();
    const id = explode('Cube 2', '25 mm');
    await edit(() => setView({ explodedViewId: id }));
    expect(said()).toMatchObject({ state: 'needsAttention' });
    expect(problems().join()).toContain('takes the two components apart');
    expect(await createDimension(c, [pick('Cube 1', 'e1'), pick('Cube 2', 'e3')])).toBe(false);
    expect(toast()).toContain('not exploded');
    // On one component it is what it is, where the view has the component.
    expect(await createDimension(c, [pick('Cube 2', 'e3'), pick('Cube 2', 'e1')])).toBe(true);
    await edit(() => {});
    const second = here().annotations?.find((x) => x.id !== own().id) ?? own();
    const both = [...(sheet().resolutionsIn(front())?.values() ?? [])];
    expect(both.find((r) => r.state === 'ok')).toMatchObject({
      value: 10,
      anchors: [{ a: [30, 0, 25] }, { a: [40, 0, 25] }],
    });
    expect(second).toBeDefined();
  });

  it('is edited from the document, also while the sheet is still being built', async () => {
    await measure();
    const id = own().id;
    updateAnnotation(c, { ...own(), tolerance: { kind: 'basic' } } as Annotation, 'x');
    expect(sheet().kind === 'assembly' && sheet().assembly.annotations?.[0]).not.toHaveProperty(
      'tolerance',
    );
    expect(ownAnnotations(c).find((x) => x.id === id)).toMatchObject({
      tolerance: { kind: 'basic' },
    });
  });

  it('deleting it takes it off the drawing', async () => {
    await measure();
    await edit(() => deleteAnnotation(c, own().id));
    expect(here()).not.toHaveProperty('annotations');
    expect(sheet().drawing.placements).toEqual([]);
  });
});

describe('components that are not sectioned (59)', () => {
  it('are handed to the kernel with a section, and drop out when they are gone', async () => {
    const asked: unknown[] = [];
    const project = vi.spyOn(kernel, 'project');
    const d = await create();
    const parent = d.views[0] as BaseView;
    const cut = [
      { kind: 'free', at: [5, -5] },
      { kind: 'free', at: [5, 25] },
    ];
    const view = {
      id: 'SEC',
      sheetId: parent.sheetId,
      kind: 'section',
      parentId: parent.id,
      cut,
      look: 'right',
      depth: 'full',
      letter: 'A',
      layout: { kind: 'free', position: [250, 150] },
    };
    await edit(() => c.apply({ kind: 'addView', drawingId: d.id, view } as never, 'section'));
    expect(sheet().build.views.get('SEC')?.ok).toBe(true);
    project.mockClear();
    await edit(() => setWhole(c, [b.id('Cube 1')], true));
    for (const [, r] of project.mock.calls) if (r.section) asked.push(r.section.uncut);
    expect(asked[0]).toEqual([[b.id('Cube 1')]]);
    expect(b.wb.store.history().past.at(-1)?.label).toBe('Do not section a component');
    project.mockClear();
    const instanceIds = [b.id('Cube 1')];
    await edit(() => b.wb.apply({ kind: 'removeInstances', assemblyId: here().id, instanceIds }));
    expect(project.mock.calls.some(([, r]) => r.section?.uncut)).toBe(false);
    await edit(() => setWhole(c, [b.id('Lid 1')], true));
    expect(c.drawing()?.uncut).toEqual([[b.id('Lid 1')]]);
    await edit(() => setWhole(c, [b.id('Lid 1')], false));
    expect(c.drawing()).not.toHaveProperty('uncut');
  });
});
