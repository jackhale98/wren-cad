import type {
  Id,
  SketchConstraint,
  SketchEntity,
  SketchFeature,
  SketchSolveResult,
  Vec2,
} from '@wren-cad/contracts';
import type { SketchSolverClient } from '@wren-cad/sketch';
import { createSketchSolverCore } from '@wren-cad/sketch/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { SketchSession } from './sketch-session';
import type { Workbench } from './workbench';

/**
 * The sketch session against the real solver (in process, in place of its worker) and a flat
 * stand-in for the viewport: 10 px per mm, the sketch plane facing the screen.
 */
let client: SketchSolverClient;
/** How long each solve takes, to reproduce what fast input does while one is running. */
let solveMs = 0;
vi.mock('@wren-cad/sketch', async (original) => ({
  ...(await original<typeof import('@wren-cad/sketch')>()),
  createSketchSolverClient: () => client,
}));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  const core = await createSketchSolverCore();
  const slow =
    <A extends unknown[], R>(fn: (...a: A) => R) =>
    async (...a: A): Promise<R> => {
      await wait(solveMs);
      return fn(...structuredClone(a));
    };
  client = {
    api: {
      solve: slow((i: Parameters<typeof core.solve>[0]) => core.solve(i)),
      beginDrag: slow((...a: Parameters<typeof core.beginDrag>) => core.beginDrag(...a)),
      drag: slow((...a: Parameters<typeof core.drag>) => core.drag(...a)),
      endDrag: slow((...a: Parameters<typeof core.endDrag>) => core.endDrag(...a)),
    },
    dispose() {},
  } as unknown as SketchSolverClient;
  vi.stubGlobal('window', {
    navigator: { hardwareConcurrency: 4, userAgent: 'node', maxTouchPoints: 0 },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener() {},
    removeEventListener() {},
    location: { search: '', href: 'http://localhost/' },
  });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
  vi.stubGlobal('cancelAnimationFrame', (n: number) => clearTimeout(n));
});

const point = (id: Id, x: number, y: number): SketchEntity => ({
  id,
  kind: 'point',
  construction: false,
  x,
  y,
});
const line = (id: Id, start: Id, end: Id): SketchEntity => ({
  id,
  kind: 'line',
  construction: false,
  start,
  end,
});
const rect = (): { entities: SketchEntity[]; constraints: SketchConstraint[] } => ({
  entities: [
    point('a', 0, 0),
    point('b', 40, 0),
    point('c', 40, 20),
    point('d', 0, 20),
    line('ab', 'a', 'b'),
    line('bc', 'b', 'c'),
    line('cd', 'c', 'd'),
    line('da', 'd', 'a'),
  ],
  constraints: [
    { id: 'h1', kind: 'horizontal', line: 'ab' },
    { id: 'h2', kind: 'horizontal', line: 'cd' },
    { id: 'v1', kind: 'vertical', line: 'bc' },
    { id: 'v2', kind: 'vertical', line: 'da' },
  ],
});

/** Every entity id a sketch refers to but does not have. */
function dangling(f: SketchFeature): string[] {
  const ids = new Set(f.entities.map((e) => e.id));
  const refs = ['start', 'end', 'center', 'poles', 'through', 'sources', 'targets'];
  const single = ['a', 'b', 'line', 'point', 'on', 'curve', 'entity', 'about'];
  return [...f.entities, ...f.constraints].flatMap((o) =>
    Object.entries(o)
      .filter(([k]) => refs.includes(k) || single.includes(k))
      .flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => [k, x] as const))
      .filter(([, x]) => typeof x === 'string' && !x.startsWith('@') && !ids.has(x))
      .map(([k, x]) => `${o.kind} ${k} -> ${x}`),
  );
}

async function bench() {
  const { Workbench } = await import('./workbench');
  const { SketchSession } = await import('./sketch-session');
  const wb = new Workbench();
  const part = wb.part;
  if (!part) throw new Error('no part');
  wb.ensureKernel = async () => {};
  wb.ui.set((u) => ({ ...u, ready: true }));
  const entities = () => sketch()?.entities ?? [];
  const at = (id: Id): Vec2 => {
    const p = entities().find((e) => e.id === id);
    return p?.kind === 'point' ? [p.x, p.y] : [Number.NaN, Number.NaN];
  };
  /** Distance in px from a sketch position to an entity (points and lines are enough here). */
  const distance = (e: SketchEntity, [x, y]: Vec2): number => {
    if (e.kind === 'point') return Math.hypot(e.x - x, e.y - y) * 10;
    if (e.kind !== 'line') return Number.POSITIVE_INFINITY;
    const [p, q] = [at(e.start), at(e.end)];
    const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
    const t = Math.max(
      0,
      Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / Math.max(dx * dx + dy * dy, 1e-12)),
    );
    return Math.hypot(p[0] + t * dx - x, p[1] + t * dy - y) * 10;
  };
  wb.viewport = {
    screenToPlane: (x: number, y: number) => [x / 10, y / 10],
    worldToScreen: (p: Vec2) => ({ x: p[0] * 10, y: p[1] * 10, visible: true }),
    setSketch() {},
    setHighlights() {},
    lookAtPlane() {},
    pick: (x: number, y: number) =>
      entities()
        .map((e) => ({
          bodyId: 'S1',
          kind: e.kind === 'point' ? 'sketchPoint' : 'sketchCurve',
          entity: e.id,
          distancePx: distance(e, [x / 10, y / 10]),
          index: 0,
          point: [0, 0, 0],
        }))
        .filter((h) => h.distancePx < 8)
        .sort((p, q) => q.kind.localeCompare(p.kind) || p.distancePx - q.distancePx),
  } as unknown as Workbench['viewport'];
  wb.canvas = {
    clientWidth: 1000,
    clientHeight: 1000,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 1000 }),
    parentElement: null,
  } as unknown as HTMLCanvasElement;

  const addSketch = (id: Id) =>
    wb.apply({
      kind: 'addFeature',
      partId: part.id,
      feature: {
        id,
        type: 'sketch',
        name: id,
        suppressed: false,
        on: { name: 'origin:XY', kind: 'face' },
        entities: [],
        constraints: [],
      },
    });
  addSketch('S1');
  wb.commit();
  const sketch = (id: Id = 'S1') =>
    wb.part?.features.find((f): f is SketchFeature => f.id === id && f.type === 'sketch');
  const s: SketchSession = new SketchSession(wb, 'S1', true);
  wb.store.subscribe(() => {
    if (wb.sketch === s) s.onDocChange();
  });
  wb.sketch = s;
  s.enter();

  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await s.whenSettled();
      await wait(5);
    }
  };
  await settle();
  const event = (x: number, y: number, buttons: number) =>
    ({
      clientX: x * 10,
      clientY: y * 10,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons,
      stopPropagation() {},
      preventDefault() {},
      target: null,
    }) as unknown as PointerEvent;
  const move = (x: number, y: number, buttons = 0) => s.onPointerMove(event(x, y, buttons));
  const down = (x: number, y: number) => s.onPointerDown(event(x, y, 1));
  const up = (x: number, y: number, from: Vec2 = [x, y]) =>
    s.onPointerUp(event(x, y, 0), { x: from[0] * 10, y: from[1] * 10, id: 1, type: 'mouse' });
  return {
    wb,
    s,
    addSketch,
    settle,
    move,
    down,
    up,
    at,
    click: (x: number, y: number) => {
      move(x, y);
      down(x, y);
      up(x, y);
    },
    sketch,
    f: () => {
      const f = sketch();
      if (!f) throw new Error('the sketch is gone');
      return f;
    },
    /** What the open edit tool's panel holds. */
    edit: (p: { picks: Id[]; value: string }) => {
      const edit = wb.ui.get().sketch?.edit;
      if (edit) s.patch({ edit: { ...edit, ...p } as typeof edit });
    },
    solve: (): SketchSolveResult | null => wb.ui.get().sketch?.solve ?? null,
    /** Puts geometry in the sketch and leaves the drawing tool. */
    put: async (entities: SketchEntity[], constraints: SketchConstraint[]) => {
      s.setTool(null);
      const f = sketch() as SketchFeature;
      wb.apply({
        kind: 'updateFeature',
        partId: part.id,
        featureId: 'S1',
        feature: { ...f, entities, constraints },
      });
      wb.commit();
      await settle();
    },
  };
}
type Bench = Awaited<ReturnType<typeof bench>>;
const value = (b: Bench, id: Id) => {
  const c = b.f().constraints.find((k) => k.id === id);
  return c && 'value' in c ? c.value : undefined;
};
const kinds = (b: Bench) => b.f().entities.map((e) => e.kind);

describe('drawing after an undo (audit 3.2)', () => {
  it('a line chain never continues from a point that undo removed', async () => {
    const b = await bench();
    b.click(10, 10);
    b.click(40, 13);
    await b.settle();
    expect(kinds(b)).toContain('line');
    b.wb.undo();
    await b.settle();
    expect(b.f().entities).toEqual([]);
    // The chain is over: this click starts a new line, the next one ends it.
    b.click(60, 40);
    await b.settle();
    expect(b.f().entities).toEqual([]);
    b.click(80, 47);
    await b.settle();
    expect(dangling(b.f())).toEqual([]);
    expect(kinds(b).filter((k) => k === 'line')).toHaveLength(1);
    expect(b.solve()?.status).toBe('solved');
  });

  it('a first corner on a point that undo removed keeps its place', async () => {
    const b = await bench();
    b.click(10, 10);
    b.click(40, 13);
    await b.settle();
    b.s.setTool('rectangle');
    b.click(40, 13);
    b.wb.undo();
    await b.settle();
    b.click(70, 44);
    await b.settle();
    expect(dangling(b.f())).toEqual([]);
    const xs = b.f().entities.flatMap((e) => (e.kind === 'point' ? [e.x] : []));
    expect(Math.min(...xs)).toBeCloseTo(40, 6);
    expect(Math.max(...xs)).toBeCloseTo(70, 6);
  });
});

describe('leaving a sketch while an edit is still solving (audit 3.8)', () => {
  const slowly = async (fn: () => Promise<void>) => {
    solveMs = 40;
    try {
      await fn();
    } finally {
      solveMs = 0;
    }
  };

  it('a value typed just before Finish is kept', () =>
    slowly(async () => {
      for (const gap of [0, 20, 60]) {
        const b = await bench();
        await b.put(
          [point('a', 0, 0), point('b', 20, 0), line('l', 'a', 'b')],
          [{ id: 'w', kind: 'length', line: 'l', value: '20 mm', driving: true }],
        );
        b.s.updateDimension('w', '30 mm', 'commit');
        b.s.updateDimension('w', '50 mm', 'commit'); // waits for the first one's solve
        await wait(gap);
        b.s.finish();
        expect(b.wb.ui.get().sketch).toBeNull(); // it closes at once
        await wait(250);
        expect(value(b, 'w'), `Finish after ${gap} ms`).toBe('50 mm');
        expect(Math.hypot(b.at('b')[0] - b.at('a')[0], b.at('b')[1])).toBeCloseTo(50, 6);
      }
    }));

  it('a new sketch whose first shape is still solving is not discarded', () =>
    slowly(async () => {
      const b = await bench();
      b.s.setTool('rectangle');
      b.click(1, 1);
      b.click(30, 20);
      b.s.finish();
      await wait(300);
      expect(kinds(b).filter((k) => k === 'line')).toHaveLength(4);
    }));

  it('opening another project waits for the last edit of this one', () =>
    slowly(async () => {
      const b = await bench();
      b.s.setTool('rectangle');
      b.click(1, 1);
      b.click(30, 20);
      b.s.finish();
      expect(b.wb.midEdit()).toBe(true); // nothing from another tab replaces the document now
      await b.wb.flushSave();
      expect(kinds(b).filter((k) => k === 'line')).toHaveLength(4);
      expect(b.wb.midEdit()).toBe(false);
    }));

  it('a new sketch that stayed empty still goes', async () => {
    const b = await bench();
    b.s.finish();
    expect(b.sketch()).toBeUndefined();
  });

  it('opening another sketch does not leave the empty one behind (audit 3.17)', async () => {
    const b = await bench();
    b.addSketch('S2');
    b.wb.commit();
    await b.wb.enterSketch('S2', false);
    expect(b.sketch('S1')).toBeUndefined();
    expect(b.sketch('S2')).toBeDefined();
    expect(b.wb.ui.get().sketch?.featureId).toBe('S2');
  });
});

describe('dimension values', () => {
  const fixedRect = (): ReturnType<typeof rect> => {
    const r = rect();
    r.constraints.push(
      { id: 'fx', kind: 'fix', entity: 'a' },
      { id: 'w', kind: 'length', line: 'ab', value: '40 mm', driving: true },
      { id: 'h', kind: 'length', line: 'bc', value: '20 mm', driving: true },
    );
    return r;
  };

  it('a conflict fix that sets a value resolves the conflict (audit 3.9)', async () => {
    const r = rect();
    r.constraints.push(
      { id: 'fx', kind: 'fix', entity: 'a' },
      { id: 'w', kind: 'length', line: 'ab', value: '20 mm', driving: true },
      { id: 'h', kind: 'length', line: 'bc', value: '20 mm', driving: true },
      { id: 'diag', kind: 'distance', a: 'a', b: 'c', value: '30 mm', driving: true },
    );
    const b = await bench();
    await b.put(r.entities, r.constraints);
    expect(b.solve()?.status).toBe('conflicting');
    const fixes = b.solve()?.conflicts[0]?.fixes.filter((f) => f.action.kind === 'setValue') ?? [];
    expect(fixes.length).toBeGreaterThan(0);
    for (const fix of fixes) {
      b.s.applyFix(fix);
      await b.settle();
      expect(b.solve()?.status, fix.label).toBe('solved');
      b.wb.undo();
      await b.settle();
    }
  });

  it('zero or a negative size is refused and the geometry stays (audit 3.11)', async () => {
    const b = await bench();
    const r = fixedRect();
    await b.put(r.entities, r.constraints);
    for (const bad of ['0', '-10 mm']) {
      b.s.updateDimension('w', bad, 'commit');
      await b.settle();
      expect(value(b, 'w')).toBe('40 mm');
      expect(b.at('b')[0]).toBeCloseTo(40, 6);
      expect(b.wb.ui.get().toast?.text).toMatch(/greater than zero/);
    }
    b.s.updateDimension('w', '45 mm', 'commit');
    await b.settle();
    expect(b.at('b')[0]).toBeCloseTo(45, 6);
  });

  it('a crossed reference that starts driving leaves the geometry where it is (audit 3.12)', async () => {
    const b = await bench();
    await b.put(
      [point('a', 0, 0), point('b', -20.123456, 5)],
      [
        { id: 'f', kind: 'fix', entity: 'a' },
        { id: 'h', kind: 'hDistance', a: 'a', b: 'b', value: '20 mm', driving: false },
      ],
    );
    b.s.toggleDriving('h');
    await b.settle();
    expect(b.solve()?.status).toBe('solved');
    expect(b.at('b')[0]).toBeCloseTo(-20.123456, 6);
    expect(value(b, 'h')).toBe('20.123456 mm');
    b.s.updateDimension('h', '30 mm', 'commit');
    await b.settle();
    expect(b.at('b')[0]).toBeCloseTo(-30, 6);
  });
});

describe('editing tools', () => {
  it('deleting a line of an offset keeps the rest, on the same side (audit 3.7)', async () => {
    const b = await bench();
    const r = rect();
    await b.put(r.entities, r.constraints);
    b.s.setTool('offset');
    b.edit({ picks: ['ab', 'bc', 'cd', 'da'], value: '5 mm' });
    await b.s.edits.apply();
    await b.settle();
    b.s.setTool(null);
    const offset = () => b.f().constraints.find((c) => c.kind === 'offset');
    const before = offset();
    if (before?.kind !== 'offset') throw new Error('no offset');
    const second = before.targets[1] as Id;
    b.s.patch({ selected: [before.targets[0] as Id] });
    b.s.deleteSelected();
    await b.settle();
    expect(dangling(b.f())).toEqual([]);
    expect(b.solve()?.status).toBe('solved');
    const kept = offset();
    expect(kept?.kind === 'offset' && kept.targets.includes(second)).toBe(true);
    const xOf = (id: Id) => {
      const l = b.f().entities.find((e) => e.id === id);
      return l?.kind === 'line' ? b.at(l.start)[0] : Number.NaN;
    };
    const x = xOf(second);
    expect(Math.abs(x - 40)).toBeCloseTo(5, 6);
    expect(Math.sign(x - b.at('b')[0])).toBe(Math.sign(x - 40));
  });

  it('a negative offset is refused (audit 3.10)', async () => {
    const b = await bench();
    const r = rect();
    await b.put(r.entities, r.constraints);
    b.s.setTool('offset');
    b.edit({ picks: ['ab', 'bc', 'cd', 'da'], value: '-5 mm' });
    await b.s.edits.apply();
    await b.settle();
    expect(b.f().entities).toHaveLength(8);
    expect(b.wb.ui.get().toast?.text).toMatch(/greater than zero/);
  });

  it('filleting four corners at once is one undo step (audit 3.14)', async () => {
    const b = await bench();
    const r = rect();
    await b.put(r.entities, r.constraints);
    b.s.setTool('sketchFillet');
    b.edit({ picks: ['a', 'b', 'c', 'd'], value: '3 mm' });
    await b.s.edits.apply();
    await b.settle();
    expect(kinds(b).filter((k) => k === 'arc')).toHaveLength(4);
    expect(b.solve()?.status).toBe('solved');
    expect(dangling(b.f())).toEqual([]);
    b.wb.undo();
    await b.settle();
    expect(b.f().entities).toHaveLength(8);
  });

  it('a drag never brings back what was just deleted (audit 3.13)', async () => {
    const b = await bench();
    await b.put(
      [
        point('a', 0, 0),
        point('b', 20, 0),
        line('l', 'a', 'b'),
        point('c', 0, 30),
        point('d', 20, 31),
        line('m', 'c', 'd'),
      ],
      [{ id: 'h', kind: 'horizontal', line: 'l' }],
    );
    b.s.patch({ selected: ['l'] });
    b.s.deleteSelected();
    b.down(20, 31);
    b.move(25, 35, 1);
    await wait(20);
    b.up(25, 35, [20, 31]);
    await b.settle();
    expect(b.f().entities.map((e) => e.id)).toEqual(['c', 'd', 'm']);
    expect(b.at('d')[0]).toBeCloseTo(25, 6);
  });
});
