import type {
  AnnotationAnchor,
  AnnotationResolution,
  ChamferDimension,
  DiameterDimension,
  Part,
  ProjectedCurve,
  RadiusDimension,
  SketchFeature,
  Vec2,
  Vec3,
  ViewProjection,
} from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { type ImportInput, planImport, type SketchFrame } from '../src/import';
import { collectPromotions } from '../src/import/promote';
import { faceProfile, layoutPlacement } from '../src/placement';
import { projectToView, type SolvedView, solveViews } from '../src/view';
import { drawing, evaluate, PART_BOUNDS } from './fixtures';

/** Review findings 5, 11 and 58: where imported callouts go, and what a promoted distance measures. */

const XZ: SketchFrame = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] };

function sketch(end: [number, number]): SketchFeature {
  return {
    id: 'S',
    type: 'sketch',
    name: 'Sketch 1',
    suppressed: false,
    on: { name: 'origin:XZ', kind: 'face' },
    entities: [
      { id: 'a', kind: 'point', construction: false, x: 0, y: 0 },
      { id: 'b', kind: 'point', construction: false, x: end[0], y: end[1] },
      { id: 'm', kind: 'point', construction: false, x: 10, y: 45 },
      { id: 'L', kind: 'line', construction: false, start: 'a', end: 'b' },
    ],
    constraints: [{ id: 'h', kind: 'distance', a: 'L', b: 'm', value: '45 mm', driving: true }],
  };
}
const partOf = (features: Part['features'], annotations: Part['annotations'] = []) =>
  ({ id: 'P1', name: 'Block', rollbackIndex: features.length, features, annotations }) as Part;

describe('a promoted distance to a line (11)', () => {
  const direction = (end: [number, number]) => {
    const { promotions } = collectPromotions(partOf([sketch(end)]), new Map([['S', XZ]]));
    const d = promotions[0]?.draft;
    return d?.kind === 'linear' ? d.direction : undefined;
  };

  it('is measured square to the line, in the sketch’s plane', () => {
    expect(direction([60, 0])).toEqual([0, 0, 1]);
    expect(direction([0, 60])).toEqual([1, 0, 0]);
    const tilted = direction([30, 40]) as Vec3;
    expect(tilted.map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([0.8, 0, -0.6]);
  });
});

describe('a callout goes only where what it points at is seen (5, 58)', () => {
  const FACE = 'FC:chamfer(edge(a|b))';
  const chamfer: ChamferDimension = {
    id: 'C1',
    kind: 'chamfer',
    origin: { kind: 'model' },
    form: 'distanceAngle',
    refs: [{ name: FACE, kind: 'face' }],
  };
  // A bore along x at y 20, z 20: its chamfer is a cone, which has no flat side anywhere.
  const cone: AnnotationAnchor = {
    kind: 'axis',
    origin: [0, 20, 20],
    direction: [1, 0, 0],
    extent: [0, 1],
  };
  const d = drawing();
  const views = solveViews({ drawing: d, bounds: PART_BOUNDS, evaluate });
  const ok = [...views.values()].filter((v): v is SolvedView => v.ok && v.view.kind !== 'iso');
  /** A line through these model points, as a view draws it. */
  const line = (
    v: SolvedView,
    a: Vec3,
    b: Vec3,
    more: Partial<ProjectedCurve>,
  ): ProjectedCurve => ({
    role: 'visible',
    edge: 'sharp',
    ...more,
    curve: { kind: 'line', a: projectToView(v.frame, a), b: projectToView(v.frame, b) },
  });
  const proj = (curves: ProjectedCurve[]) =>
    ({ key: '', curves, bounds: { min: [0, 0], max: [1, 1] }, ms: 0 }) as ViewProjection;
  const res: AnnotationResolution = { annotationId: 'C1', state: 'ok', value: 1, anchors: [cone] };
  const input = (projections: Map<string, ViewProjection>, more: Partial<ImportInput> = {}) => {
    let n = 0;
    return {
      drawing: d,
      part: partOf([], [chamfer]),
      views,
      resolutions: new Map([['C1', res]]),
      projections,
      newId: () => `N${++n}`,
      ...more,
    };
  };
  const [first, second] = ok as [SolvedView, SolvedView];
  const cut = (v: SolvedView) =>
    proj([
      line(v, [0, 20, 10], [1, 20, 11], { cutFace: FACE }),
      line(v, [0, 20, 30], [1, 20, 29], { cutFace: FACE }),
    ]);
  const none = new Map(ok.map((v) => [v.view.id, proj([])]));

  it('a chamfer goes where it is in profile, and its leader ends on it', () => {
    const all = new Map(none).set(second.view.id, cut(second));
    const [c] = planImport(input(all)).candidates;
    expect(c?.viewId).toBe(second.view.id);
    expect(c?.views).toEqual([second.view.id]);
    const projection = all.get(second.view.id) as ViewProjection;
    const laid = layoutPlacement(c?.placement as never, chamfer, {
      view: second,
      style: d.style,
      standard: d.standard.gps,
      evaluate: () => undefined,
      annotations: new Map([['C1', chamfer]]),
      resolutions: new Map([['C1', res]]),
      projection,
      placed: new Map(),
    });
    const at = laid.leader?.at as Vec2;
    const middles = faceProfile(second, projection, FACE).map(([a, b]) => [
      (a[0] + b[0]) / 2,
      (a[1] + b[1]) / 2,
    ]);
    expect(middles).toContainEqual(at);
  });

  it('a note on a face ends on its outline too', () => {
    const projection = cut(second);
    const note = { ...chamfer, id: 'N1', kind: 'note', text: 'NOTE' } as never;
    const placement = {
      id: 'P1',
      annotationId: 'N1',
      viewId: second.view.id,
      layout: { kind: 'leader', attach: { kind: 'ref', index: 0 }, text: [10, 8] },
    };
    const laid = layoutPlacement(placement as never, note, {
      view: second,
      style: d.style,
      standard: d.standard.gps,
      evaluate: () => undefined,
      annotations: new Map([['N1', note]]),
      resolutions: new Map([['N1', { ...res, annotationId: 'N1' }]]),
      projection,
      placed: new Map(),
    });
    const middles = faceProfile(second, projection, FACE).map(([a, b]) => [
      (a[0] + b[0]) / 2,
      (a[1] + b[1]) / 2,
    ]);
    expect(middles).toContainEqual(laid.leader?.at);
  });

  it('stays in the list with the reason when no view shows it', () => {
    const hidden = proj(cut(second).curves.map((k) => ({ ...k, role: 'hidden' as const })));
    const [c] = planImport(input(new Map(none).set(second.view.id, hidden))).candidates;
    expect(c).toMatchObject({ reason: 'notVisible', checked: false });
    expect(c?.placement).toBeUndefined();
  });

  it('goes on the view the user chose, if that shows it', () => {
    const both = new Map(none).set(first.view.id, cut(first)).set(second.view.id, cut(second));
    const other = planImport(input(both)).candidates[0]?.viewId === first.view.id ? second : first;
    const viewFor = new Map([['annotation:C1', other.view.id]]);
    expect(planImport(input(both, { viewFor })).candidates[0]?.viewId).toBe(other.view.id);
    const gone = new Map([['annotation:C1', 'nowhere']]);
    expect(planImport(input(both, { viewFor: gone })).candidates[0]?.viewId).toBeDefined();
  });

  it('a hole’s circle has to be drawn, not only to face the viewer', () => {
    const dia: DiameterDimension = {
      id: 'C1',
      kind: 'diameter',
      origin: { kind: 'model' },
      refs: [{ name: 'e', kind: 'edge' }],
    };
    const n = first.frame.n;
    const circle: AnnotationAnchor = { kind: 'circle', center: [20, 20, 20], normal: n, radius: 5 };
    const seen = proj([
      {
        role: 'visible',
        edge: 'sharp',
        curve: {
          kind: 'arc',
          center: projectToView(first.frame, circle.center),
          radius: 5,
          start: 0,
          end: 2 * Math.PI,
        },
      },
    ]);
    const plan = (p: ViewProjection) =>
      planImport(
        input(new Map(none).set(first.view.id, p), {
          part: partOf([], [dia]),
          resolutions: new Map([['C1', { ...res, value: 10, anchors: [circle] }]]),
        }),
      ).candidates[0];
    expect(plan(seen)).toMatchObject({ viewId: first.view.id, value: 10 });
    expect(plan(proj([]))).toMatchObject({ reason: 'notVisible' });
  });

  it('the bend of a sweep’s path is shown by the two sides of what is swept along it', () => {
    const bend = {
      id: 'C1',
      kind: 'radius',
      origin: { kind: 'model' },
      refs: [{ name: 'S:e(A)', kind: 'edge' }],
      source: { kind: 'sketchDimension', featureId: 'S', constraintId: 'r' },
    } as RadiusDimension;
    const sweep = { id: 'W', type: 'sweep', path: [{ name: 'S:e(A)', kind: 'edge' }] };
    const center = projectToView(first.frame, [20, 20, 20]);
    const arc = (radius: number): ProjectedCurve => ({
      role: 'visible',
      edge: 'sharp',
      curve: { kind: 'arc', center, radius, start: 0, end: Math.PI / 2 },
    });
    const circle: AnnotationAnchor = {
      kind: 'circle',
      center: [20, 20, 20],
      normal: first.frame.n,
      radius: 10,
    };
    const plan = (features: unknown[]) =>
      planImport(
        input(new Map(none).set(first.view.id, proj([arc(5), arc(15)])), {
          part: partOf(features as Part['features'], [bend]),
          resolutions: new Map([['C1', { ...res, value: 10, anchors: [circle] }]]),
        }),
      ).candidates[0];
    expect(plan([sweep])).toMatchObject({ viewId: first.view.id, value: 10 });
    // Any other radius between two concentric edges points at nothing.
    expect(plan([])).toMatchObject({ reason: 'notVisible' });
  });
});
