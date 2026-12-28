import type { Balloon, Drawing, DrawingPartsList, Id, ViewProjection } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  type AssemblyModel,
  arrangeBalloons,
  buildDrawing,
  componentHatching,
  type DrawingBuildInput,
  type DrawnComponent,
  hatchLines,
  hatchVariant,
  type NewBalloon,
  type SolvedView,
  sheetObstacles,
  solveViews,
  standardPreset,
  stylePreset,
  tableItems,
} from '../src';
import { type DisplayItem, type DisplayList, textWidth } from '../src/annotation';
import { type Box2, boxOf, dist2 } from '../src/annotation/geom';
import { renderDxf } from '../src/dxf';
import { primitiveBox } from '../src/sheet';
import { renderSvg } from '../src/svg';
import { boxProjection, drawing, evaluate } from './fixtures';

/** A plate, a block standing on it, and a sub-assembly of two pins beside the block. */
const PARTS: DrawnComponent[] = [
  { path: ['plate'], bounds: { min: [0, 0, 0], max: [100, 60, 10] } },
  { path: ['block'], bounds: { min: [0, 0, 10], max: [40, 60, 40] } },
  { path: ['pins', 'p1'], bounds: { min: [60, 10, 10], max: [70, 20, 40] } },
  { path: ['pins', 'p2'], bounds: { min: [80, 10, 10], max: [90, 20, 40] } },
];
const NUMBERS: Record<string, string> = { plate: '1', block: '2', pins: '3' };

const model = (over: Partial<AssemblyModel> = {}): AssemblyModel => ({
  components: () => PARTS,
  itemOf: (path) => NUMBERS[path[0] as string],
  items: Object.values(NUMBERS),
  exists: (path) => path[0] === 'spare',
  explodedViewIds: new Set(['X1']),
  ...over,
});

const assemblyDrawing = (over: Partial<Drawing> = {}): Drawing =>
  drawing({ subject: { kind: 'assembly', assemblyId: 'A1' }, ...over });

function projectionOf(v: SolvedView, parts: readonly DrawnComponent[] = PARTS): ViewProjection {
  const each = parts.map((c) => ({ c, p: boxProjection(v, c.bounds) }));
  return {
    key: v.view.id,
    curves: each.flatMap(({ c, p }) =>
      p.curves
        .filter((k) => k.curve.kind === 'line')
        .map((k) => ({ ...k, ...(c.path.length ? { path: c.path } : {}) })),
    ),
    bounds: { min: [0, 0], max: [0, 0] },
    ms: 1,
  };
}

const BOUNDS: DrawnComponent['bounds'] = { min: [0, 0, 0], max: [100, 60, 40] };
const solve = (d: Drawing) => solveViews({ drawing: d, bounds: BOUNDS, evaluate });

function build(d: Drawing, m = model(), over: Partial<DrawingBuildInput> = {}) {
  const projections = new Map<Id, ViewProjection>();
  for (const s of solve(d).values())
    if (s.ok) projections.set(s.view.id, projectionOf(s, m.components(s.view) ?? []));
  return buildDrawing({
    drawing: d,
    annotations: [],
    configurationIds: new Set(),
    bounds: BOUNDS,
    evaluate,
    evaluateAnnotation: () => undefined,
    projections,
    resolutions: () => undefined,
    annotationIssues: () => [],
    titleBlock: (_s, index, count) => ({
      title: 'Clamp',
      partNumber: 'C-1',
      projection: 'first',
      units: 'mm',
      standard: standardPreset('iso'),
      sheet: { index, count },
    }),
    assembly: m,
    ...over,
  });
}

const balloon = (over: Partial<Balloon> = {}): Balloon => ({
  id: 'B1',
  viewId: 'V1',
  path: ['block'],
  offset: [-40, 30],
  ...over,
});
const textOf = (items: readonly DisplayItem[]) =>
  items.flatMap((i) => (i.kind === 'text' ? [i.text] : []));

describe('balloons on the sheet', () => {
  it('draws the number in a circle, with a leader to the component', () => {
    const b = build(assemblyDrawing({ balloons: [balloon()] }));
    const placed = b.balloons[0];
    expect(placed?.issues).toEqual([]);
    // The front view is centred on [50, 20] at [190, 190]: the block's middle is [160, 195].
    expect(placed?.circle.center[0]).toBeCloseTo(120);
    expect(placed?.circle.center[1]).toBeCloseTo(225);
    // Its upper left corner is the nearest point of its outline.
    expect(placed?.tip?.[0]).toBeCloseTo(140);
    expect(placed?.tip?.[1]).toBeCloseTo(210);
    const own = b.sheets[0]?.list.items.filter((i) => i.source?.kind === 'balloon') ?? [];
    expect(textOf(own)).toEqual(['2']);
    const leader = own.find((i) => i.kind === 'line');
    if (leader?.kind !== 'line' || !placed) throw new Error('no leader');
    expect(dist2(leader.a, placed.circle.center)).toBeCloseTo(placed.circle.radius);
    expect(leader.b).toEqual(placed.tip);
    expect(own.some((i) => i.kind === 'fill')).toBe(true);
    expect(own.every((i) => !i.attention)).toBe(true);
    expect(b.attention).toEqual([]);
  });

  it('points where only this component is, not at a corner two of them share', () => {
    // From the left, half way up: the nearest point of the plate is the corner it shares with the
    // block (which stands on its upper left edge).
    const b = build(
      assemblyDrawing({ balloons: [balloon({ path: ['plate'], offset: [-90, 40] })] }),
    );
    const tip = b.balloons[0]?.tip as [number, number];
    expect(tip[0]).toBeCloseTo(140);
    expect(tip[1]).toBeLessThanOrEqual(180 - 1.5 + 1e-6);
    expect(tip[1]).toBeGreaterThan(175);
  });

  it('gives a sub-assembly one balloon, and measures from the middle of all its parts', () => {
    const b = build(assemblyDrawing({ balloons: [balloon({ path: ['pins'], offset: [0, 40] })] }));
    expect(b.balloons[0]?.circle.center[0]).toBeCloseTo(140 + 75);
    expect(textOf(b.balloons[0]?.items ?? [])).toEqual(['3']);
  });

  it('says so instead of guessing: gone, behind other parts, not listed', () => {
    const d = assemblyDrawing({
      balloons: [
        balloon({ id: 'gone', path: ['ghost'] }),
        balloon({ id: 'unlisted', path: ['pins', 'p1'] }),
        balloon({ id: 'spare', path: ['spare'] }),
      ],
    });
    const b = build(
      d,
      model({ itemOf: (p) => (p.length === 1 ? NUMBERS[p[0] as string] : undefined) }),
    );
    expect(b.attention.map((a) => [a.severity, a.key])).toEqual([
      ['attention', 'balloon:gone:componentMissing'],
      ['attention', 'balloon:unlisted:notInPartsList'],
      ['info', 'balloon:spare:suppressed'],
    ]);
    const of = (id: Id) => b.balloons.find((x) => x.balloonId === id)?.items ?? [];
    expect(textOf(of('gone'))).toEqual(['?']);
    expect(of('gone').every((i) => i.attention)).toBe(true);
    expect(textOf(of('unlisted'))).toEqual(['?']);
    expect(of('spare')).toEqual([]);
  });

  it('a component no line of which is in the view needs attention and is still numbered', () => {
    const d = assemblyDrawing({ balloons: [balloon()] });
    const v1 = solve(d).get('V1') as SolvedView;
    const b = build(d, model(), {
      projections: new Map([['V1', projectionOf(v1, PARTS.slice(0, 1))]]),
    });
    expect(b.attention.map((a) => a.key)).toEqual(['balloon:B1:componentNotVisible']);
    expect(textOf(b.balloons[0]?.items ?? [])).toEqual(['2']);
    expect(b.balloons[0]?.items.every((i) => i.attention)).toBe(true);
  });

  it('makes every circle as large as the longest number needs', () => {
    const few = build(assemblyDrawing({ balloons: [balloon()] }));
    const many = build(assemblyDrawing({ balloons: [balloon()] }), model({ items: ['1', '1000'] }));
    const r = (b: typeof few) => b.balloons[0]?.circle.radius as number;
    expect(r(many)).toBeGreaterThan(r(few));
    expect(2 * r(many)).toBeGreaterThan(textWidth('1000', stylePreset('iso').text.dimension));
  });

  it('lays one out again for a drag, without touching the build', () => {
    const b = build(assemblyDrawing({ balloons: [balloon()] }));
    const moved = b.relayoutBalloon(balloon({ offset: [-40, 40] }));
    expect(moved?.circle.center[1]).toBeCloseTo((b.balloons[0]?.circle.center[1] ?? 0) + 10);
    expect(b.relayoutBalloon(balloon({ viewId: 'nowhere' }))).toBeUndefined();
  });

  it('reaches every export', () => {
    const b = build(assemblyDrawing({ balloons: [balloon()] }));
    const list = b.sheets[0]?.list;
    if (!list) throw new Error('no sheet');
    const style = stylePreset('iso');
    const svg = renderSvg(list, style);
    expect(svg).toContain('data-source="balloon:B1"');
    expect(svg).toContain('data-host="V1"');
    const none = build(assemblyDrawing()).sheets[0]?.list;
    if (!none) throw new Error('no sheet');
    const circles = (l: DisplayList) =>
      (renderDxf(l, style, { profile: 'r12' }).match(/\nCIRCLE\n/g) ?? []).length;
    expect(circles(list)).toBe(circles(none) + 1);
  });
});

describe('exploded views', () => {
  it('a view that shows one that is gone fails, and what is derived from it', () => {
    const views = drawing().views.map((v) =>
      v.kind === 'base' ? { ...v, explodedViewId: 'X9' } : v,
    );
    const b = build(assemblyDrawing({ views }));
    expect(b.views.get('V1')?.ok).toBe(false);
    expect(b.attention[0]?.message).toMatch(/exploded view/);
    expect(b.attention.filter((a) => a.key.startsWith('view:'))).toHaveLength(5);
    const fine = drawing().views.map((v) =>
      v.kind === 'base' ? { ...v, explodedViewId: 'X1' } : v,
    );
    expect(build(assemblyDrawing({ views: fine })).attention).toEqual([]);
  });

  it('an assembly that is gone is named as one', () => {
    const b = build(assemblyDrawing(), model(), { annotations: undefined });
    expect(b.attention[0]?.message).toBe('The assembly this drawing shows no longer exists');
  });
});

describe('arrangeBalloons', () => {
  const context = (d = assemblyDrawing(), m = model()) => {
    const b = build(d, m);
    const ctx = b.balloonContext('V1');
    if (!ctx) throw new Error('no context');
    return { b, ctx, d };
  };
  const rows: Id[][][] = [
    [['plate']],
    [['block']],
    [
      ['pins', 'p1'],
      ['pins', 'p2'],
    ],
  ];

  it('puts one per row around the view, apart from each other and clear of the rest', () => {
    const { b, ctx, d } = context();
    const obstacles = sheetObstacles({ drawing: d, sheetId: 'S1', views: b.views });
    const r = arrangeBalloons({
      ctx,
      wanted: rows,
      taken: [],
      obstacles: obstacles.obstacles,
      frame: obstacles.frame,
    });
    expect(r.notVisible).toEqual([]);
    expect(r.balloons).toHaveLength(3);
    const placed = r.balloons.map((x, i) => b.relayoutBalloon({ id: `N${i}`, viewId: 'V1', ...x }));
    const circles = placed.map((p) => p?.circle as { center: [number, number]; radius: number });
    for (const [i, c] of circles.entries()) {
      // Outside the view (which fills [140, 170] to [240, 210]).
      const inside =
        c.center[0] > 140 && c.center[0] < 240 && c.center[1] > 170 && c.center[1] < 210;
      expect(inside).toBe(false);
      for (const o of circles.slice(i + 1))
        expect(dist2(c.center, o.center)).toBeGreaterThan(c.radius + o.radius);
    }
    expect(placed.every((p) => p?.issues.length === 0)).toBe(true);
  });

  it('goes to another side where the edge of the sheet leaves no room for a leader', () => {
    const { b, ctx } = context();
    // The view fills [140, 170] to [240, 210]: 2 mm are left above it, then 5 at its left.
    const frame: Box2 = { min: [135, 20], max: [400, 212] };
    const r = arrangeBalloons({ ctx, wanted: rows, taken: [], frame });
    expect(r.balloons).toHaveLength(3);
    for (const x of r.balloons) {
      const c = b.relayoutBalloon({ id: 'N', viewId: 'V1', ...x })?.circle;
      if (!c) throw new Error('not placed');
      const dx = Math.max(140 - c.center[0], c.center[0] - 240, 0);
      const dy = Math.max(170 - c.center[1], c.center[1] - 210, 0);
      expect(Math.hypot(dx, dy) - c.radius).toBeGreaterThanOrEqual(4 - 0.01);
      expect(c.center[1] + c.radius).toBeLessThan(212);
    }
  });

  it('leaves the ones that are there alone, and says what the view does not show', () => {
    const { b, ctx } = context();
    const first = arrangeBalloons({ ctx, wanted: [[['block']]], taken: [] });
    const at = b.relayoutBalloon({
      id: 'X',
      viewId: 'V1',
      ...(first.balloons[0] as NewBalloon),
    })?.circle;
    if (!at) throw new Error('not placed');
    const second = arrangeBalloons({ ctx, wanted: [[['block']], [['ghost']]], taken: [at] });
    expect(second.notVisible).toEqual([1]);
    const again = b.relayoutBalloon({
      id: 'Y',
      viewId: 'V1',
      ...(second.balloons[0] as NewBalloon),
    });
    expect(dist2(again?.circle.center as [number, number], at.center)).toBeGreaterThan(
      2 * at.radius,
    );
  });

  it.each([
    ['with room', undefined],
    ['at the edge of the sheet', { min: [130, 160], max: [250, 220] } as Box2],
  ])('spreads forty of them without overlaps, %s', (_name, frame) => {
    const many: DrawnComponent[] = Array.from({ length: 40 }, (_, i) => ({
      path: [`c${i}`],
      bounds: { min: [2 * i, 0, 0], max: [2 * i + 1.5, 10, 10 + (i % 5)] },
    }));
    const { b, ctx } = context(
      assemblyDrawing(),
      model({ components: () => many, itemOf: () => '1' }),
    );
    const r = arrangeBalloons({
      ctx,
      wanted: many.map((c) => [c.path]),
      taken: [],
      ...(frame ? { frame } : {}),
    });
    expect(r.balloons).toHaveLength(40);
    const at = r.balloons.flatMap(
      (x, i) => b.relayoutBalloon({ id: `N${i}`, viewId: 'V1', ...x })?.circle ?? [],
    );
    for (const [i, c] of at.entries())
      for (const o of at.slice(i + 1))
        expect(dist2(c.center, o.center)).toBeGreaterThan(c.radius + o.radius);
  });
});

describe('hatching per component', () => {
  it('parts that touch differ, and a part looks the same in every view', () => {
    const h = componentHatching([PARTS, PARTS]);
    expect(h.get('plate')).toBe(0);
    expect(h.get('block')).not.toBe(0);
    expect(h.get('pins/p1')).not.toBe(0);
    // The block and the pins do not touch.
    expect(h.get('pins/p1')).toBe(h.get('block'));
    expect([...h.keys()]).toHaveLength(4);
  });

  it('every variant is another direction or spacing', () => {
    const style = stylePreset('iso').hatch;
    expect(hatchVariant(style, 0)).toBe(style);
    for (const pattern of ['iso-general', 'iso-metal-cross'] as const) {
      const seen = new Set(
        Array.from({ length: 6 }, (_, i) => {
          const v = hatchVariant({ ...style, pattern }, i);
          return `${pattern === 'iso-metal-cross' ? v.angle % 90 : v.angle}/${v.spacing}`;
        }),
      );
      expect(seen.size).toBe(6);
    }
    expect(hatchVariant({ ...style, pattern: 'none' }, 3).pattern).toBe('none');
  });

  it('a section draws each cut component with its own', () => {
    const d = assemblyDrawing();
    const v4 = solve(d).get('V4') as SolvedView;
    const square = (x: number, path: Id[]) => {
      const p: [number, number][] = [
        [x, 0],
        [x + 10, 0],
        [x + 10, 10],
        [x, 10],
      ];
      return {
        face: `section:0#${x}`,
        path,
        loops: [
          p.map((a, i) => ({ kind: 'line' as const, a, b: p[(i + 1) % 4] as [number, number] })),
        ],
      };
    };
    const sectionFaces = [square(0, ['plate']), square(10, ['block'])];
    const b = build(d, model(), {
      projections: new Map([['V4', { ...projectionOf(v4), sectionFaces }]]),
    });
    const slopes = (key: string) => {
      const lines = (b.sheets[0]?.list.items ?? []).filter(
        (i) => i.role === 'hatch' && i.source?.kind === 'view' && i.source.path?.join('/') === key,
      );
      expect(lines.length).toBeGreaterThan(2);
      return new Set(
        lines.map((l) =>
          l.kind === 'line' ? Math.sign((l.b[1] - l.a[1]) * (l.b[0] - l.a[0])) : 0,
        ),
      );
    };
    expect(slopes('plate')).toEqual(new Set([1]));
    expect(slopes('block')).toEqual(new Set([-1]));
    expect(hatchLines([], hatchVariant(stylePreset('iso').hatch, 1))).toEqual([]);
  });
});

describe('the parts list on the sheet', () => {
  const list = (over: Partial<DrawingPartsList> = {}): DrawingPartsList => ({
    id: 'T1',
    sheetId: 'S1',
    kind: 'partsList',
    anchor: 'bottomRight',
    position: [410, 70],
    columns: ['item', 'quantity', 'name'],
    ...over,
  });
  const data = {
    header: ['ITEM', 'QTY', 'NAME'],
    rows: [
      ['1', '1', 'Plate'],
      ['2', '12', 'Block'],
    ],
    align: ['center', 'right'] as ('center' | 'right')[],
  };
  const yOf = (items: DisplayItem[], text: string) => {
    const t = items.find((i) => i.kind === 'text' && i.text === text);
    return t?.kind === 'text' ? t.at[1] : Number.NaN;
  };

  it('grows upwards from its headings above the title block, downwards from the top', () => {
    const up = tableItems(list(), data, assemblyDrawing());
    expect(yOf(up, 'ITEM')).toBeLessThan(yOf(up, 'Plate'));
    expect(yOf(up, 'Plate')).toBeLessThan(yOf(up, 'Block'));
    const boxes = up.flatMap((i) => primitiveBox(i) ?? []);
    const box = boxOf(boxes.flatMap((b) => [b.min, b.max]));
    expect(box?.min[1]).toBeCloseTo(70);
    expect(box?.max[0]).toBeCloseTo(410);
    const down = tableItems(
      list({ anchor: 'topLeft', position: [30, 280] }),
      data,
      assemblyDrawing(),
    );
    expect(yOf(down, 'ITEM')).toBeGreaterThan(yOf(down, 'Plate'));
    expect(yOf(down, 'Plate')).toBeGreaterThan(yOf(down, 'Block'));
  });

  it('sets a long text in several lines, inside its own row', () => {
    const long = 'Hexagon head screw with washer face, property class 8.8, zinc plated';
    const items = tableItems(
      list({ anchor: 'topLeft', position: [30, 280] }),
      {
        header: ['NAME', 'QTY'],
        rows: [
          [long, '4'],
          ['Nut', '4'],
        ],
        wrap: 60,
      },
      assemblyDrawing(),
    );
    const lines = items.filter((i) => i.kind === 'text' && long.includes(i.text) && i.text !== '4');
    expect(lines.length).toBeGreaterThan(1);
    const rules = items.flatMap((i) => (i.kind === 'line' && i.a[1] === i.b[1] ? [i.a[1]] : []));
    expect(rules).toHaveLength(2);
    for (const l of lines) {
      expect(yOf([l], (l as { text: string }).text)).toBeLessThan(rules[0] as number);
      expect(yOf([l], (l as { text: string }).text)).toBeGreaterThan(rules[1] as number);
    }
    expect(yOf(items, 'Nut')).toBeLessThan(rules[1] as number);
  });

  it('needs attention when it is longer than the sheet', () => {
    const rows = Array.from({ length: 60 }, (_, i) => [`${i + 1}`, '1', `Part ${i}`]);
    const d = assemblyDrawing({ tables: [list()] });
    const b = build(d, model(), { tables: () => ({ ...data, rows }) });
    expect(b.attention.map((a) => a.key)).toEqual(['table:T1:outside']);
    expect(build(d, model(), { tables: () => data }).attention).toEqual([]);
  });
});
