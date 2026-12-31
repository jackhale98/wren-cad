import type { EntityRef, Id, SketchConstraint, SketchEntity } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { click, move, type SketchData, startDraw } from './draw';
import { adoptModelEdges, freeModelEdges, isModelEdge, modelIds, withAdopted } from './model-edges';
import { rankSketchHits } from './references';

/** Two edges of a face: along the bottom, 0 to 100, and up the right side, 0 to 60. */
function outline(): SketchEntity[] {
  const id = modelIds();
  const edge = (name: string, a: [number, number], b: [number, number]): SketchEntity[] => {
    const source = { ref: { name, kind: 'edge' } as EntityRef };
    const [p, q, l] = [id(), id(), id()];
    return [
      { id: p, kind: 'point', construction: true, x: a[0], y: a[1], source },
      { id: q, kind: 'point', construction: true, x: b[0], y: b[1], source },
      { id: l, kind: 'line', construction: true, start: p, end: q, source },
    ];
  };
  return [...edge('bottom', [0, 0], [100, 0]), ...edge('right', [100, 0], [100, 60])];
}

const counter = () => {
  let n = 0;
  return () => `n${n++}`;
};
const full = async (ref: EntityRef): Promise<EntityRef> => ({ ...ref, name: ref.name });

const own: SketchEntity[] = [
  { id: 'c', kind: 'point', construction: false, x: 30, y: 20 },
  { id: 'k', kind: 'circle', construction: false, center: 'c', radius: 5 },
];

describe('model edges under a sketch (review finding 35)', () => {
  it('a sketch that uses none is left exactly as it is', async () => {
    const sketch: SketchData = { entities: own, constraints: [] };
    expect(await adoptModelEdges(sketch, outline(), new Map(), counter(), full)).toBe(sketch);
  });

  it('a dimension to an edge brings that edge in, whole and linked, and no other', async () => {
    const dim = {
      id: 'd',
      kind: 'distance',
      a: 'c',
      b: 'model:2',
      value: '20 mm',
      driving: true,
    } as SketchConstraint;
    const next = await adoptModelEdges(
      { entities: own, constraints: [dim] },
      outline(),
      new Map(),
      counter(),
      full,
    );
    const added = next?.entities.filter((e) => e.source) ?? [];
    expect(added.map((e) => e.kind)).toEqual(['point', 'point', 'line']);
    expect(added.every((e) => e.construction && e.source?.ref.name === 'bottom')).toBe(true);
    const line = added.find((e) => e.kind === 'line');
    expect(next?.constraints[0]).toMatchObject({ a: 'c', b: line?.id });
    expect(JSON.stringify(next)).not.toContain('model:');
  });

  it('a second use of the edge reuses it, also when the first had not landed yet', async () => {
    const ids = new Map<Id, Id>();
    const id = counter();
    const on = (cid: string): SketchConstraint =>
      ({ id: cid, kind: 'pointOn', point: 'c', on: 'model:2' }) as SketchConstraint;
    const first = await adoptModelEdges(
      { entities: own, constraints: [on('a')] },
      outline(),
      ids,
      id,
      full,
    );
    if (!first) throw new Error('refused');
    const second = await adoptModelEdges(
      { entities: first.entities, constraints: [...first.constraints, on('b')] },
      outline(),
      ids,
      id,
      full,
    );
    expect(second?.entities).toHaveLength(first.entities.length);
    expect(second?.constraints[1]).toMatchObject({ on: ids.get('model:2') });
    // Undone and used again: it comes back.
    const again = await adoptModelEdges(
      { entities: own, constraints: [on('c')] },
      outline(),
      ids,
      id,
      full,
    );
    expect(again?.entities).toHaveLength(first.entities.length);
  });

  it('an edge that cannot be named is refused, never guessed', async () => {
    const on = { id: 'a', kind: 'pointOn', point: 'c', on: 'model:2' } as SketchConstraint;
    const sketch = { entities: own, constraints: [on] };
    expect(
      await adoptModelEdges(sketch, outline(), new Map(), counter(), async () => null),
    ).toBeNull();
    expect(await adoptModelEdges(sketch, [], new Map(), counter(), full)).toBeNull();
  });

  it('an edge that is in the sketch is no longer offered from the model', async () => {
    const model = outline();
    expect(freeModelEdges(model, own)).toBe(model);
    const linked = { ...own[0], source: { ref: { name: 'bottom', kind: 'edge' } } } as SketchEntity;
    expect(freeModelEdges(model, [linked]).every((e) => e.source?.ref.name === 'right')).toBe(true);
  });

  it('what is in hand follows an edge into the sketch', () => {
    const ids = new Map([['model:1', 'n7']]);
    const draw = { chainFrom: { at: [1, 2], pointId: 'model:1' }, tool: 'line' };
    expect(withAdopted(draw, ids)).toEqual({ ...draw, chainFrom: { at: [1, 2], pointId: 'n7' } });
    const other = { chainFrom: { at: [1, 2], pointId: 'p' } };
    expect(withAdopted(other, ids)).toBe(other);
  });
});

describe('drawing over model edges', () => {
  const sketch: SketchData = { entities: outline(), constraints: [] };

  it('a line starts on the corner of the face and is joined to it', () => {
    const at = move(startDraw('line'), sketch, [99.6, 59.7], 1);
    expect(at.cursor).toEqual([100, 60]);
    expect(at.glyphs).toEqual(['coincident']);
    const start = click(at, sketch).state;
    const r = click(move(start, sketch, [140, 95], 1), sketch);
    const line = r.edit?.entities.find((e) => e.kind === 'line');
    expect(line?.kind === 'line' && isModelEdge(line.start)).toBe(true);
  });

  it('a point lands on an edge; being level with a corner or parallel to an edge is chance', () => {
    const on = move(startDraw('point'), sketch, [40, 0.5], 1);
    expect(on.cursor?.[1]).toBeCloseTo(0, 9);
    // Level with the corner at (100, 60), away from the edges and the axes.
    const level = move(startDraw('point'), sketch, [40, 60.4], 1);
    expect(level.cursor).toEqual([40, 60.4]);
    expect(level.glyphs).toEqual([]);
    const from = click(move(startDraw('line'), sketch, [20, 20], 1), sketch).state;
    const free = move(from, sketch, [21, 45], 0.5);
    expect(free.glyphs).not.toContain('parallel');
  });

  it('the own geometry at the same spot wins, for snapping and for picking', () => {
    const mine: SketchEntity = { id: 'p', kind: 'point', construction: false, x: 100, y: 60 };
    const both: SketchData = { entities: [...outline(), mine], constraints: [] };
    const at = move(startDraw('line'), both, [99.8, 60], 1);
    expect(at.hover?.pointId).toBe('p');
    const hit = (entity: string, kind: 'sketchPoint' | 'sketchCurve', distancePx: number) => ({
      bodyId: 's',
      kind,
      index: 0,
      entity,
      point: [0, 0, 0] as [number, number, number],
      distancePx,
    });
    expect(
      rankSketchHits([hit('model:2', 'sketchCurve', 0), hit('l', 'sketchCurve', 3)])?.entity,
    ).toBe('l');
    expect(
      rankSketchHits([hit('l', 'sketchCurve', 0), hit('model:1', 'sketchPoint', 3)])?.entity,
    ).toBe('model:1');
    expect(
      rankSketchHits([hit('@x', 'sketchCurve', 0), hit('model:2', 'sketchCurve', 3)])?.entity,
    ).toBe('model:2');
  });
});
