import type { Measurement, MeshBuffers, PickHit, Vec3 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  atPicks,
  labelText,
  type MeasurePick,
  measureLabel,
  measureMarkers,
  measureTargetFor,
  nextPicks,
  pickIdentity,
  remapPicks,
  withRoundness,
} from './measure';

const hit = (kind: PickHit['kind'], point: [number, number, number] = [1, 2, 3]): PickHit => ({
  bodyId: 'B1',
  kind,
  index: 4,
  point,
  distancePx: 0,
});

const pick = (id: string, at: [number, number, number] = [0, 0, 0]): MeasurePick => ({
  id,
  label: 'Face',
  kind: 'face',
  target: { bodyId: 'B1', kind: 'face', index: 0 },
  at,
});

describe('measure targets', () => {
  it('body sub-shapes by mesh ordinal, anything else as its point', () => {
    expect(measureTargetFor(hit('edge'))).toEqual({
      kind: 'edge',
      target: { bodyId: 'B1', kind: 'edge', index: 4 },
      at: [1, 2, 3],
    });
    expect(measureTargetFor(hit('region')).target).toEqual({ point: [1, 2, 3] });
  });
  it('keeps up to two picks; a third starts over', () => {
    const a = pick('a');
    const b = pick('b');
    const c = pick('c');
    expect(nextPicks([], a)).toEqual([a]);
    expect(nextPicks([a], b)).toEqual([a, b]);
    expect(nextPicks([a, b], c)).toEqual([c]);
  });
});

describe('measure display', () => {
  it('labels: distance (+ angle), length (+ radius), radius, area, angle, position', () => {
    expect(labelText({ distance: { value: 6, a: [0, 0, 0], b: [0, 0, 6] }, angle: Math.PI })).toBe(
      '6.00 mm · 180.00°',
    );
    expect(labelText({ length: 7.85, radius: 5 })).toBe('R 5.00 mm');
    expect(labelText({ length: 31.4159, radius: 5, whole: true })).toBe('Ø 10.00 mm');
    expect(labelText({ radius: 2.5 })).toBe('R 2.50 mm');
    expect(labelText({ area: 1800 })).toBe('1,800.0 mm²');
    expect(labelText({ angle: -Math.PI / 2 })).toBe('−90.00°');
    expect(labelText({ position: [1, -2, 3] })).toBe('1.00, −2.00, 3.00');
    expect(labelText({})).toBeNull();
  });
  it('a circle all the way round is a diameter, an arc and a corner stay a radius', () => {
    const edge = { target: { bodyId: 'B', kind: 'edge', index: 0 } } as const;
    expect(withRoundness({ length: 10 * Math.PI, radius: 5 }, edge, []).whole).toBe(true);
    expect(withRoundness({ length: 7.85, radius: 5 }, edge, []).whole).toBeUndefined();
    expect(withRoundness({ length: 60 }, edge, []).whole).toBeUndefined();
    // A face's mesh says how far round it goes (`cylinderOf`); without one it stays a radius.
    const face = { target: { bodyId: 'B', kind: 'face', index: 0 } } as const;
    expect(withRoundness({ area: 100, radius: 5 }, face, []).whole).toBeUndefined();
    const ring = [0, 1, 2, 3, 4, 5].map((i) => (i * Math.PI) / 3);
    const at = ring.flatMap((a) => [Math.cos(a), Math.sin(a), 0]);
    const mesh = {
      positions: new Float32Array(at.map((v) => 5 * v)),
      normals: new Float32Array(at),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
      faceRanges: new Uint32Array([0, 2]),
    } as unknown as MeshBuffers;
    expect(withRoundness({ area: 100, radius: 5 }, face, [{ id: 'B', mesh }]).whole).toBe(true);
  });
  it('markers: a dot per pick, the closest points and the line between them', () => {
    const picks = [pick('a', [0, 0, 0]), pick('b', [0, 0, 9])];
    const m = {
      distance: {
        value: 6,
        a: [0, 0, 1] as [number, number, number],
        b: [0, 0, 7] as [number, number, number],
      },
    };
    expect(measureMarkers(picks, m)).toEqual([
      {
        kind: 'point',
        points: [
          [0, 0, 0],
          [0, 0, 9],
        ],
        tone: 'muted',
      },
      {
        kind: 'point',
        points: [
          [0, 0, 1],
          [0, 0, 7],
        ],
        tone: 'accent',
      },
      {
        kind: 'line',
        points: [
          [0, 0, 1],
          [0, 0, 7],
        ],
        tone: 'accent',
      },
    ]);
    expect(measureMarkers([], null)).toEqual([]);
    // Touching targets: no zero-length line.
    expect(
      measureMarkers(picks, { distance: { value: 0, a: [0, 0, 0], b: [0, 0, 0] } }).map(
        (x) => x.kind,
      ),
    ).toEqual(['point', 'point']);
  });
  it('the distance between two parallel faces is shown where it was picked', () => {
    // Two 20 × 20 walls facing each other, 5 apart; the second one only from y = 10 up.
    const wall = (x: number, y0: number) => [x, y0, 0, x, y0 + 20, 0, x, y0 + 20, 20, x, y0, 20];
    const mesh = {
      positions: new Float32Array([...wall(0, 0), ...wall(5, 10)]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
      faceRanges: new Uint32Array([0, 2, 2, 2]),
    } as unknown as MeshBuffers;
    const bodies = [{ id: 'B', mesh }];
    const pick = (index: number, at: Vec3): MeasurePick => ({
      id: `${index}`,
      label: 'Face',
      kind: 'face',
      target: { bodyId: 'B', kind: 'face', index },
      at,
    });
    // The kernel's pair is in the top corner.
    const kernel: Measurement = { distance: { value: 5, a: [0, 10, 20], b: [5, 10, 20] } };
    const shown = (p: MeasurePick, q: MeasurePick) => atPicks(kernel, [p, q], bodies).distance;
    expect(shown(pick(0, [0, 15, 3]), pick(1, [5, 28, 8]))).toEqual({
      value: 5,
      a: [0, 15, 3],
      b: [5, 15, 3],
    });
    // Nothing is opposite the first pick, but there is opposite the second.
    expect(shown(pick(0, [0, 2, 3]), pick(1, [5, 12, 8]))?.a).toEqual([0, 12, 8]);
    // Neither: the closest points as the kernel gave them.
    expect(shown(pick(0, [0, 2, 3]), pick(1, [5, 28, 8]))).toEqual(kernel.distance);
  });

  it('the label sits mid-distance, else at the pick', () => {
    const picks = [pick('a', [4, 4, 4])];
    expect(measureLabel(picks, { distance: { value: 2, a: [0, 0, 0], b: [0, 0, 2] } })?.at).toEqual(
      [0, 0, 1],
    );
    expect(measureLabel(picks, { area: 5 })?.at).toEqual([4, 4, 4]);
    expect(measureLabel(picks, null)).toBeNull();
  });
});

describe('measure picks across regens', () => {
  const mesh = (faces: string[], edges: string[] = [], vertices: number[] = []) => ({
    faceNames: faces,
    edgeNames: edges,
    vertexPositions: new Float32Array(vertices),
  });
  const at = (
    kind: 'face' | 'edge' | 'vertex',
    index: number,
    extra: Partial<MeasurePick> = {},
  ): MeasurePick => ({
    id: `${kind}${index}`,
    label: kind,
    kind,
    target: { bodyId: 'B1', kind, index },
    at: [0, 0, 0],
    ...extra,
  });

  it('records the persistent name (faces, edges) or the position (vertices) of a pick', () => {
    const m = mesh(['Ftop', 'Fside'], ['edge(a|b)'], [0, 0, 0, 1, 2, 3]);
    expect(pickIdentity({ bodyId: 'B1', kind: 'face', index: 1 }, m)).toEqual({ name: 'Fside' });
    expect(pickIdentity({ bodyId: 'B1', kind: 'edge', index: 0 }, m)).toEqual({
      name: 'edge(a|b)',
    });
    expect(pickIdentity({ bodyId: 'B1', kind: 'vertex', index: 1 }, m)).toEqual({
      vertexAt: [1, 2, 3],
    });
    expect(pickIdentity({ bodyId: 'B1', kind: 'face', index: 9 }, m)).toEqual({});
    expect(pickIdentity({ point: [0, 0, 0] }, m)).toEqual({});
  });

  it('re-finds faces and edges by name after an edit, dropping names that are gone', () => {
    const point: Vec3 = [1, 1, 1];
    const picks: MeasurePick[] = [
      at('face', 0, { name: 'Ftop' }),
      at('edge', 0, { name: 'edge(a|b)' }),
      at('face', 1, { name: 'Fpocket' }),
      { id: 'pt', label: 'Point', kind: 'point', target: { point }, at: point },
    ];
    // An undo removed the pocket and reordered the faces and edges.
    const after = mesh(['Fside', 'Fbottom', 'Ftop'], ['x', 'edge(a|b)']);
    const out = remapPicks(picks, [{ id: 'B1', mesh: after }]);
    expect(out.map((p) => p.id)).toEqual(['face0', 'edge0', 'pt']);
    expect(out[0]?.target).toEqual({ bodyId: 'B1', kind: 'face', index: 2 });
    expect(out[1]?.target).toEqual({ bodyId: 'B1', kind: 'edge', index: 1 });
    // Unchanged geometry keeps the very same picks.
    const same = remapPicks(picks.slice(0, 1), [{ id: 'B1', mesh: mesh(['Ftop']) }]);
    expect(same[0]).toBe(picks[0]);
  });

  it('never keeps an ordinal it cannot vouch for: unnamed picks, moved vertices, gone bodies', () => {
    const m = mesh(['Ftop'], [], [5, 5, 5]);
    expect(remapPicks([at('face', 0)], [{ id: 'B1', mesh: m }])).toEqual([]);
    const v = at('vertex', 0, { vertexAt: [5, 5, 5] });
    expect(remapPicks([v], [{ id: 'B1', mesh: m }])).toEqual([v]);
    expect(remapPicks([v], [{ id: 'B1', mesh: mesh(['Ftop'], [], [6, 5, 5]) }])).toEqual([]);
    expect(remapPicks([at('face', 0, { name: 'Ftop' })], [])).toEqual([]);
  });
});
