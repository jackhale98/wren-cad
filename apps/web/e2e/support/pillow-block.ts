/**
 * The pillow block of the engineer's review (2026-12-28), as its author built it: a base with a
 * round housing, a bore with a chamfer at both ends, counterbored holes made by a hole and its
 * mirror, and four tapped holes made by a hole and a circular pattern about the bore. The axis height
 * is a sketch distance between the bottom line and the housing's centre.
 */

import type { SketchFeature, WrenDoc } from '@wren-cad/contracts';
import { buildDoc } from '@wren-cad/test-fixtures/reference-parts';

type PartDef = Parameters<typeof buildDoc>[0];
type Pick = NonNullable<ReturnType<PartDef['steps']>[number]['on']>;

const face = (name: string): Pick => ({ pick: 'face', name });
const plane = (name: string): Pick => ({ pick: 'plane', name });
const edge = (a: string, b: string): Pick => ({
  pick: 'edge',
  name: `edge(${[a, b].sort().join('|')})`,
});
const side = (line: string) => `F{base}:side(S{prof}:e(${line}))`;
const BORE = 'F{bore}:side(S{bore_sk}:e(C))';
const dim = (value: number, description: string) => ({ value, unit: 'mm' as const, description });

const block: PartDef = {
  id: 'pillow-block',
  no: 61,
  title: 'Pillow block',
  level: 'CSWA-like',
  summary: '',
  material: 'whittle:cast-iron',
  dims: {
    axis_h: dim(45, 'Axis height'),
    bore_d: dim(40, 'Bore'),
    pcd: dim(52, 'Bolt circle'),
  },
  tags: [],
  method: '',
  stages: [],
  draw: () => {},
  model: () => ({ volume: 0, bbox: { min: [0, 0, 0], max: [0, 0, 0] }, terms: [] }),
  steps: () => [
    {
      tool: 'sketch',
      id: 'prof',
      say: '',
      on: plane('origin:XZ'),
      ops: [
        { op: 'point', id: 'a', x: '-60', y: '0' },
        { op: 'point', id: 'b', x: '60', y: '0' },
        { op: 'point', id: 'c', x: '60', y: '14' },
        { op: 'point', id: 'd', x: '32', y: '14' },
        { op: 'point', id: 'e', x: '32', y: '45', dims: 'none' },
        { op: 'point', id: 'm', x: '0', y: '45', dims: 'none' },
        { op: 'point', id: 'f', x: '-32', y: '45', dims: 'none' },
        { op: 'point', id: 'g', x: '-32', y: '14' },
        { op: 'point', id: 'h', x: '-60', y: '14' },
        { op: 'line', id: 'L1', a: 'a', b: 'b' },
        { op: 'line', id: 'L2', a: 'b', b: 'c' },
        { op: 'line', id: 'L3', a: 'c', b: 'd' },
        { op: 'line', id: 'L4', a: 'd', b: 'e' },
        { op: 'arc', id: 'A', c: 'm', a: 'e', b: 'f', radius: '32' },
        { op: 'line', id: 'L5', a: 'f', b: 'g' },
        { op: 'line', id: 'L6', a: 'g', b: 'h' },
        { op: 'line', id: 'L7', a: 'h', b: 'a' },
      ],
    },
    {
      tool: 'extrude',
      id: 'base',
      say: '',
      profile: [
        { pick: 'region', sketch: 'prof', curves: ['L1', 'L2', 'L3', 'L4', 'A', 'L5', 'L6', 'L7'] },
      ],
      direction: 'reverse',
      end: { kind: 'blind', depth: '40' },
      op: 'new',
    },
    {
      tool: 'sketch',
      id: 'bore_sk',
      say: '',
      on: plane('origin:XZ'),
      ops: [{ op: 'circle', id: 'C', cx: '0', cy: 'axis_h', d: 'bore_d' }],
    },
    {
      tool: 'extrude',
      id: 'bore',
      say: '',
      profile: [{ pick: 'region', sketch: 'bore_sk', curves: ['C'] }],
      direction: 'reverse',
      end: { kind: 'throughAll' },
      op: 'cut',
    },
    {
      tool: 'chamfer',
      id: 'cham',
      say: '',
      edges: [edge('F{base}:start', BORE), edge('F{base}:end', BORE)],
      mode: { kind: 'distance', distance: '1' },
      propagate: false,
    },
    {
      tool: 'fillet',
      id: 'corners',
      say: '',
      edges: [
        edge('F{base}:start', side('L2')),
        edge('F{base}:end', side('L2')),
        edge('F{base}:start', side('L7')),
        edge('F{base}:end', side('L7')),
      ],
      radius: '6',
      propagate: false,
    },
    {
      tool: 'sketch',
      id: 'bolt_sk',
      say: '',
      on: plane('origin:XZ'),
      ops: [{ op: 'point', id: 'P', x: 'pcd/2*0.70710678', y: 'axis_h + pcd/2*0.70710678' }],
    },
    {
      tool: 'hole',
      id: 'tap',
      say: '',
      name: 'Hole 2',
      points: [{ pick: 'vertex', name: 'S{bolt_sk}:p(P)' }],
      face: face('F{base}:start'),
      standard: 'ISO',
      kind: 'tapped',
      size: 'M5',
      fit: 'normal',
      end: { kind: 'blind', depth: '17' },
      thread: { depth: '14' },
    },
    {
      tool: 'circularPattern',
      id: 'ring',
      say: '',
      source: { kind: 'features', features: ['tap'] },
      axis: face(BORE),
      count: '4',
      angle: '360 deg',
      equalSpacing: true,
    },
    {
      tool: 'sketch',
      id: 'foot_sk',
      say: '',
      on: face(side('L3')),
      ops: [{ op: 'point', id: 'P', x: '46', y: '20' }],
    },
    {
      tool: 'hole',
      id: 'foot',
      say: '',
      name: 'Hole 1',
      points: [{ pick: 'vertex', name: 'S{foot_sk}:p(P)' }],
      face: face(side('L3')),
      standard: 'ISO',
      kind: 'counterbore',
      size: 'M10',
      fit: 'normal',
      end: { kind: 'throughAll' },
      counterbore: { diameter: '18', depth: '6' },
    },
    {
      tool: 'mirror',
      id: 'mir',
      say: '',
      source: { kind: 'features', features: ['foot'] },
      plane: plane('origin:YZ'),
    },
  ],
};

export function pillowBlockDoc(): WrenDoc {
  const doc = buildDoc(block);
  doc.meta.name = 'Pillow block project';
  // What the review's sketch had: the housing's centre dimensioned from the bottom line.
  const sketch = doc.parts[0]?.features[0] as SketchFeature;
  sketch.constraints.push({ id: 'ax1', kind: 'pointOnCurve', point: 'o', curve: 'L1' } as never, {
    id: 'height',
    kind: 'distance',
    a: 'L1',
    b: 'm',
    value: 'axis_h',
    driving: true,
  });
  return doc;
}
