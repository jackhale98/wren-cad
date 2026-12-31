import type {
  Annotation,
  AnnotationAnchor,
  AnnotationPlacement,
  AnnotationResolution,
  Vec2,
  Vec3,
} from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import type { DisplayItem } from '../src/annotation';
import { boxOf } from '../src/annotation/geom';
import { layoutPlacement, layoutView } from '../src/placement';
import {
  clearestPlace,
  crowding,
  type Ink,
  leaderPlaces,
  radialPlaces,
} from '../src/placement/clear';
import { arcSpans, onArc } from '../src/placement/profile';
import { boxesOverlap } from '../src/sheet/obstacles';
import { partToSheet, type SolvedView, solveViews } from '../src/view';
import { boxProjection, bracketBuild, drawing, evaluate, PART_BOUNDS } from './fixtures';

/** Review findings 24 and 55: symbols keep their meaning, and stand where there is room. */

const d = drawing();
const views = solveViews({ drawing: d, bounds: PART_BOUNDS, evaluate });
const front = views.get('V1') as SolvedView;
const H = d.style.text.dimension;

const ok = (id: string, anchors: AnnotationAnchor[], value?: number): AnnotationResolution => ({
  annotationId: id,
  state: 'ok',
  anchors,
  ...(value !== undefined ? { value } : {}),
});

function ctx(list: Annotation[], res: AnnotationResolution[]) {
  return {
    view: front,
    style: d.style,
    standard: d.standard.gps,
    evaluate: () => 0.0016,
    annotations: new Map(list.map((a) => [a.id, a])),
    resolutions: new Map(res.map((r) => [r.annotationId, r])),
    projection: boxProjection(front),
  };
}
const line = (items: readonly DisplayItem[]) =>
  items.flatMap((i): [Vec2, Vec2][] => {
    if (i.kind === 'line') return [[i.a, i.b]];
    if (i.kind !== 'polyline') return [];
    return i.points.slice(1).map((p, k) => [i.points[k] as Vec2, p]);
  });

describe('a surface texture symbol', () => {
  const finish: Annotation = {
    id: 'F',
    kind: 'surfaceFinish',
    origin: { kind: 'model' },
    refs: [{ name: 'f', kind: 'face' }],
    process: 'any',
    requirements: [{ parameter: 'Ra', value: '1.6 um' }],
  };
  // The front view's four sides: x 0..100, z 0..40.
  const side = (normal: Vec3, a: Vec3, b: Vec3): AnnotationAnchor => ({
    kind: 'plane',
    origin: [(a[0] + b[0]) / 2, 30, (a[2] + b[2]) / 2],
    normal,
    outline: [a, b, [b[0], 60, b[2]], [a[0], 60, a[2]]],
  });
  const at = (anchor: AnnotationAnchor, text: Vec2 = [0, 0]) => {
    const p: AnnotationPlacement = {
      id: 'p',
      viewId: 'V1',
      annotationId: 'F',
      layout: { kind: 'leader', attach: { kind: 'ref', index: 0 }, text },
    };
    return layoutPlacement(p, finish, { ...ctx([finish], [ok('F', [anchor])]), placed: new Map() });
  };
  const box = (p: { textBox: Vec2[] }) => boxOf(p.textBox) as { min: Vec2; max: Vec2 };
  const outline = {
    min: partToSheet(front, [0, 0, 0]),
    max: partToSheet(front, [100, 0, 40]),
  };

  it('stands on the free side of every surface, readable from the bottom or the right', () => {
    const top = at(side([0, 0, 1], [0, 0, 40], [100, 0, 40]));
    expect(box(top).min[1]).toBeGreaterThanOrEqual(outline.max[1] - 1e-6);
    const left = at(side([-1, 0, 0], [0, 0, 0], [0, 0, 40]));
    expect(box(left).max[0]).toBeLessThanOrEqual(outline.min[0] + 1e-6);
    for (const p of [top, left])
      for (const i of p.items)
        if (i.kind === 'text') {
          expect(i.angle).toBeGreaterThan(-90);
          expect(i.angle).toBeLessThanOrEqual(90);
        }
    // To the right and below there is no readable way on the surface: a leader takes it there.
    const right = at(side([1, 0, 0], [100, 0, 0], [100, 0, 40]));
    expect(box(right).min[0]).toBeGreaterThan(outline.max[0]);
    const under = at(side([0, 0, -1], [0, 0, 0], [100, 0, 0]));
    expect(box(under).max[1]).toBeLessThan(outline.min[1]);
    for (const p of [right, under]) expect(p.items.some((i) => i.kind === 'fill')).toBe(true);
  });

  it('is never struck through by its leader, wherever it is dragged', () => {
    const top = side([0, 0, 1], [0, 0, 40], [100, 0, 40]);
    for (const text of [
      [20, 15],
      [-20, 15],
      [20, -15],
      [-20, -15],
      [0, -20],
      [0.5, 20],
    ] as Vec2[]) {
      const p = at(top, text);
      const b = box(p);
      const [leader] = p.items.filter((i) => i.kind === 'polyline');
      const pts = leader?.kind === 'polyline' ? leader.points : [];
      const inside = (q: Vec2) =>
        q[0] > b.min[0] + 0.01 &&
        q[0] < b.max[0] - 0.01 &&
        q[1] > b.min[1] + 0.01 &&
        q[1] < b.max[1] - 0.01;
      for (let k = 0; k <= 50; k++) {
        const [a, z] = [pts[0] as Vec2, pts[1] as Vec2];
        expect(inside([a[0] + ((z[0] - a[0]) * k) / 50, a[1] + ((z[1] - a[1]) * k) / 50])).toBe(
          false,
        );
      }
    }
  });
});

describe('a tolerance frame under its dimension', () => {
  const width: Annotation = {
    id: 'D',
    kind: 'linear',
    origin: { kind: 'model' },
    refs: [
      { name: 'a', kind: 'face' },
      { name: 'b', kind: 'face' },
    ],
    direction: [1, 0, 0],
  };
  const frame: Annotation = {
    id: 'G',
    kind: 'geometricTolerance',
    origin: { kind: 'model' },
    refs: [],
    appliesTo: 'D',
    standard: 'ISO 1101:2017',
    characteristic: 'flatness',
    zone: { value: '0.1 mm' },
  };
  const res = [
    ok(
      'D',
      [
        { kind: 'point', at: [0, 0, 0] },
        { kind: 'point', at: [100, 0, 0] },
      ],
      100,
    ),
    ok('G', []),
  ];
  const lay = (text: Vec2) =>
    layoutView(
      [
        {
          id: 'pd',
          viewId: 'V1',
          annotationId: 'D',
          layout: { kind: 'lane', side: 'bottom', lane: 0 },
        },
        {
          id: 'pg',
          viewId: 'V1',
          annotationId: 'G',
          layout: { kind: 'leader', attach: { kind: 'placement', placementId: 'pd' }, text },
        },
      ],
      ctx([width, frame], res),
    );

  it('needs no leader there, and gets one to the dimension line when it is moved away', () => {
    const arrows = (text: Vec2) =>
      lay(text)[1]?.items.filter((i) => i.kind === 'fill').length ?? -1;
    expect(arrows([0, 0])).toBe(0);
    expect(arrows([60, -30])).toBe(1);
    const [dim, moved] = lay([60, -30]);
    const ends = dim?.line as [Vec2, Vec2];
    const starts = line(moved?.items ?? []).flat();
    const touch = ends.some((e) => starts.some((s) => Math.hypot(e[0] - s[0], e[1] - s[1]) < 1e-6));
    expect(touch).toBe(true);
  });
});

describe('a radius arrow', () => {
  it('stays on its arc, whichever way its text is dragged', () => {
    const quarter: [number, number][] = [[0, Math.PI / 2]];
    expect(onArc(Math.PI / 4, quarter)).toBe(Math.PI / 4);
    const back = onArc((-3 * Math.PI) / 4 + 0.2, quarter);
    expect(back).toBeGreaterThan(0);
    expect(back).toBeLessThan(Math.PI / 2);
    expect(onArc(-0.3, quarter)).toBeLessThan(0.2);
    // A whole circle is there all round.
    expect(onArc(-0.3, [[0, 2 * Math.PI]])).toBe(-0.3);
  });

  it('reads the arc from a draft’s short lines too', () => {
    const at = (t: number): Vec2 => [10 * Math.cos(t), 10 * Math.sin(t)];
    const points = Array.from({ length: 9 }, (_, i) => at(Math.PI / 2 - (i * Math.PI) / 16));
    const proj = boxProjection(front);
    proj.curves = [{ role: 'visible', edge: 'sharp', curve: { kind: 'polyline', points } }];
    const c = partToSheet(front, [0, 0, 0]);
    const centre = boxOf([c]) && c;
    const spans = arcSpans(front, proj, centre as Vec2, 10 * front.scale);
    // The view's own zero is the model's in this view.
    if (spans.length > 0) {
      expect((spans[0] as [number, number])[0]).toBeCloseTo(0, 6);
      expect((spans[0] as [number, number])[1]).toBeCloseTo(Math.PI / 2, 6);
    }
    expect(spans).toHaveLength(1);
  });
});

describe('room for a callout', () => {
  const ink = (over: Partial<Ink> = {}): Ink => ({
    boxes: [],
    lines: [],
    faint: [],
    views: [],
    frame: { min: [0, 0], max: [400, 280] },
    ...over,
  });
  /** A stand-in: a 10 × 4 text at the leader's end. */
  const lay = (p: AnnotationPlacement) => {
    if (p.layout.kind !== 'leader') return undefined;
    const [x, y] = [100 + p.layout.text[0], 100 + p.layout.text[1]];
    return {
      placementId: p.id,
      annotationId: p.annotationId,
      viewId: p.viewId,
      items: [
        { kind: 'line', a: [100, 100], b: [x, y], role: 'dimension', source: { kind: 'scaleBar' } },
      ] as DisplayItem[],
      textBox: [
        [x, y],
        [x + 10, y],
        [x + 10, y + 4],
        [x, y + 4],
      ] as Vec2[],
      attention: false,
      suppressed: false,
      issues: [],
    };
  };
  const layout = {
    kind: 'leader' as const,
    attach: { kind: 'ref' as const, index: 0 },
    text: [10, 8] as Vec2,
  };
  const placement: AnnotationPlacement = { id: 'p', viewId: 'V1', annotationId: 'A', layout };
  const places = [layout, ...leaderPlaces(layout, H)];

  it('stays where it was asked for when that is clear', () => {
    expect(clearestPlace(placement, places, lay, ink())?.layout).toEqual(layout);
  });
  it('moves off text, lines and the frame', () => {
    const busy = ink({
      boxes: [{ min: [105, 104], max: [140, 130] }],
      lines: [
        [
          [60, 109],
          [104, 109],
        ],
      ],
      frame: { min: [70, 60], max: [400, 280] },
    });
    const best = clearestPlace(placement, places, lay, busy);
    expect(best).not.toBeNull();
    expect(crowding(best!.placed, busy)).toBeLessThan(20);
    expect(crowding(lay(placement)!, busy)).toBeGreaterThanOrEqual(1000);
  });
  it('says so when there is no room at all', () => {
    const full = ink({ boxes: [{ min: [-500, -500], max: [900, 900] }] });
    expect(clearestPlace(placement, places, lay, full)).toBeNull();
  });
  it('goes round a circle for a diameter', () => {
    const l = { kind: 'radial' as const, angle: 45, distance: 7 };
    const all = radialPlaces(l, H);
    expect(all[0]).toMatchObject({ angle: 45, distance: 7 });
    expect(new Set(all.map((x) => (x.kind === 'radial' ? x.angle : 0))).size).toBe(16);
  });
  it('a drawing moves its own diameter off the text another one has there', () => {
    const b = bracketBuild();
    const p3 = b.placed.find((p) => p.placementId === 'p3') as { textBox: Vec2[] };
    const p: AnnotationPlacement = {
      id: 'new',
      viewId: 'V2',
      annotationId: 'A3',
      layout: { kind: 'radial', angle: 45, distance: 7 },
    };
    const moved = b.relayout({ ...p, layout: b.clearLayout(p) }) as { textBox: Vec2[] };
    const [x, y] = [p3, moved].map((q) => boxOf(q.textBox) as { min: Vec2; max: Vec2 });
    expect(boxesOverlap(x as never, y as never)).toBe(false);
  });
});
