/**
 * An angle's arc and its number describe the same sector (audit 2.4): the value comes from the
 * regen's own `measureAnnotation`, the arc from the drawing's layout. Two faces are measured
 * between their outward normals (180° − the wedge), edges at a shared corner by the corner, and
 * edges a fillet separates by the acute angle; the arc follows each.
 */

import type {
  AngleDimension,
  AnnotationAnchor,
  AnnotationResolution,
  Vec2,
  Vec3,
} from '@wren-cad/contracts';
import {
  angleChoiceAt,
  layoutPlacement,
  partToSheet,
  type SolvedView,
  stylePreset,
} from '@wren-cad/drawing';
import { describe, expect, it } from 'vitest';
import { measureAnnotation, type RefGeo } from '../../src/regen/annotation-geometry';
import type { EngineCore } from '../../src/regen/core';

const DEG = Math.PI / 180;
/** The kernel's edge–edge rule: the corner's own angle when the edges share a vertex. */
const core = {
  kernel: {
    measureShapes: async (a: { line?: [Vec3, Vec3] }, b: { line?: [Vec3, Vec3] }) => {
      if (!a.line || !b.line || Math.hypot(...a.line[0]) + Math.hypot(...b.line[0]) > 1e-9)
        return { ok: false };
      const [u, v] = [a.line[1], b.line[1]];
      const cos = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v));
      return { ok: true, value: { angle: Math.acos(cos) } };
    },
  },
} as unknown as EngineCore;

/** Seen from the front: view x = part x, view y = part z, 1:1, part origin at (100, 100). */
const view = {
  ok: true,
  view: { id: 'V', kind: 'base' },
  frame: { x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  scale: 1,
  position: [100, 100],
  center: [0, 0],
  bounds: { min: [-50, -50], max: [50, 50] },
} as unknown as SolvedView;

type Pair = [AnnotationAnchor, AnnotationAnchor];
const dirOf = (deg: number): Vec3 => [Math.cos(deg * DEG), 0, Math.sin(deg * DEG)];
const along = (deg: number, r: number): Vec3 => dirOf(deg).map((x) => x * r) as Vec3;
const lift = (p: Vec3, y: number): Vec3 => [p[0], y, p[2]];

/** The two faces of a solid wedge of `w` degrees, the first along +x. */
function faces(w: number): Pair {
  const face = (at: number, normal: Vec3): AnnotationAnchor => ({
    kind: 'plane',
    origin: along(at, 20),
    normal,
    outline: [[0, 0, 0], along(at, 40), lift(along(at, 40), 30), [0, 30, 0]],
  });
  return [face(0, [0, 0, -1]), face(w, dirOf(w + 90))];
}
/** The same corner's edges, from `from` mm out (0: they share the vertex). */
const edges = (w: number, from: number): Pair => [
  { kind: 'line', a: along(0, from), b: along(0, 40) },
  { kind: 'line', a: along(w, from), b: along(w, 40) },
];
const geoOf = (a: AnnotationAnchor): RefGeo =>
  (a.kind === 'plane'
    ? { t: 'plane', origin: a.origin, normal: a.normal, outline: a.outline }
    : a.kind === 'line'
      ? { t: 'line', a: a.a, b: a.b, target: { line: [a.a, a.b] } }
      : a) as unknown as RefGeo;

async function drawn(pair: Pair, over: Partial<AngleDimension> = {}, opposite = false) {
  const a = {
    id: 'X',
    kind: 'angle',
    origin: { kind: 'model' },
    refs: [
      { name: 'a', kind: pair[0].kind === 'plane' ? 'face' : 'edge' },
      { name: 'b', kind: pair[1].kind === 'plane' ? 'face' : 'edge' },
    ],
    ...over,
  } as AngleDimension;
  const value = (await measureAnnotation(core, a, pair.map(geoOf), ['self', 'self'])) as number;
  const res: AnnotationResolution = {
    annotationId: 'X',
    state: 'ok',
    value,
    measured: value,
    anchors: pair,
  };
  const out = layoutPlacement(
    {
      id: 'p',
      viewId: 'V',
      annotationId: 'X',
      layout: { kind: 'arc', radius: 15, ...(opposite ? { opposite: true } : {}) },
    },
    a,
    {
      view,
      style: stylePreset('iso'),
      standard: 'ISO 1101:2017',
      evaluate: () => undefined,
      annotations: new Map([['X', a]]),
      resolutions: new Map([['X', res]]),
      placed: new Map(),
    },
  );
  const arc = out.items.find((i) => i.kind === 'arc');
  if (arc?.kind !== 'arc') throw new Error('no arc');
  const twoPi = 2 * Math.PI;
  const drawnArc = (((arc.end - arc.start) % twoPi) + twoPi) % twoPi;
  // Between the arrows (`line`): a small angle's arc runs on past them, by 90° at most.
  const vertex = partToSheet(view, [0, 0, 0]);
  const [u, v] = (out.line as [Vec2, Vec2]).map((p) => [p[0] - vertex[0], p[1] - vertex[1]]) as [
    Vec2,
    Vec2,
  ];
  const sweep = Math.acos((u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v)));
  expect(drawnArc).toBeGreaterThan(sweep - 1e-9);
  expect(drawnArc).toBeLessThan(sweep + Math.PI / 2);
  const text = out.items.flatMap((i) => (i.kind === 'text' ? [i.text] : [])).join('');
  const mid = arc.start + drawnArc / 2;
  return { value: value / DEG, sweep: sweep / DEG, text, mid, attention: out.attention };
}

describe('the arc and the number describe the same angle', () => {
  for (const wedge of [30, 60, 90, 120, 150])
    for (const [name, pair] of [
      ['faces', faces(wedge)],
      ['edges at a corner', edges(wedge, 0)],
      ['edges a fillet separates', edges(wedge, 5)],
    ] as const)
      for (const measure of ['between', 'supplement'] as const)
        it(`${name}, ${wedge}° wedge, ${measure}`, async () => {
          const r = await drawn(pair, measure === 'supplement' ? { measure } : {});
          expect(r.sweep).toBeCloseTo(r.value, 6);
          expect(r.text).toBe(`${Math.round(r.value)}°`);
          expect(r.attention).toBe(false);
          const flipped = await drawn(pair, measure === 'supplement' ? { measure } : {}, true);
          expect(flipped.sweep).toBeCloseTo(r.value, 6);
        });

  it('a new angle is in the sector that was picked, whatever the refs are', async () => {
    const pick = (deg: number): Vec2 => partToSheet(view, along(deg, 20));
    for (const wedge of [40, 120])
      for (const pair of [faces(wedge), edges(wedge, 0), edges(wedge, 5)]) {
        const choice = angleChoiceAt(view, pair, undefined, [pick(0), pick(wedge)]);
        const r = await drawn(
          pair,
          choice?.measure ? { measure: choice.measure } : {},
          choice?.opposite,
        );
        expect(r.sweep).toBeCloseTo(wedge, 6);
        // Between the two picked points: the arc's middle is the wedge's.
        expect(Math.cos(r.mid - (wedge / 2) * DEG)).toBeCloseTo(1, 9);
      }
  });
});
