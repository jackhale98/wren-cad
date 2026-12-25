// SPDX-License-Identifier: GPL-3.0-or-later
import type { Annotation, Drawing, Feature, WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  createDocumentStore,
  documentExprSites,
  getAt,
  newDoc,
  resolveConfiguration,
} from '../src';
import { contractExprMembers } from './contract-exprs';
import { id, ref, sampleDrawing } from './fixtures';

const E = 'gauge';
const base = (n: number) => ({ id: id(n), name: `F${n}`, suppressed: false });
const face = ref('origin:XY');
const edge = ref('origin:X', 'edge');
const copy = { kind: 'features', features: [id(100)] };

/** Every feature shape that stores an expression, each expression being the parameter alone. */
const FEATURES = [
  { type: 'primitive', shape: 'box', op: 'new', dx: E, dy: E, dz: E },
  { type: 'primitive', shape: 'cylinder', op: 'new', radius: E, height: E },
  { type: 'primitive', shape: 'sphere', op: 'new', radius: E },
  {
    type: 'sketch',
    on: face,
    entities: [],
    constraints: [{ id: id(9000), kind: 'length', line: 'l', value: E, driving: true }],
  },
  {
    type: 'extrude',
    profile: [],
    direction: 'normal',
    op: 'new',
    end: { kind: 'blind', depth: E },
    draft: E,
  },
  { type: 'revolve', profile: [], axis: edge, angle: E, direction: 'normal', op: 'new' },
  { type: 'fillet', edges: [], radius: E },
  { type: 'chamfer', edges: [], mode: { kind: 'distance', distance: E } },
  { type: 'chamfer', edges: [], mode: { kind: 'distanceAngle', distance: E, angle: E } },
  { type: 'pushPull', faces: [], distance: E },
  { type: 'plane', definition: { kind: 'offset', from: face, distance: E } },
  { type: 'plane', definition: { kind: 'angle', from: face, axis: edge, angle: E } },
  { type: 'plane', definition: { kind: 'normalToCurve', curve: edge, at: { t: E } } },
  { type: 'point', definition: { kind: 'coordinates', x: E, y: E, z: E } },
  { type: 'point', definition: { kind: 'alongEdge', edge, t: E } },
  { type: 'shell', openFaces: [], thickness: E, direction: 'inward' },
  { type: 'draft', faces: [], neutral: face, angle: E, reverse: false },
  {
    type: 'linearPattern',
    source: copy,
    direction: edge,
    reverse: false,
    count: E,
    spacing: E,
    second: { direction: edge, reverse: false, count: E, spacing: E },
  },
  { type: 'circularPattern', source: copy, axis: edge, count: E, angle: E, equalSpacing: true },
  {
    type: 'hole',
    points: [],
    face,
    standard: 'ISO',
    kind: 'simple',
    size: 'M6',
    fit: 'normal',
    diameter: E,
    end: { kind: 'blind', depth: E },
    tipAngle: E,
    counterbore: { diameter: E, depth: E },
    countersink: { diameter: E, angle: E },
    thread: { depth: E },
  },
  { type: 'thread', face, standard: 'ISO', size: 'M6', length: E },
  // Default is through all: only the configuration below makes its depth reachable.
  { type: 'extrude', profile: [], direction: 'normal', op: 'new', end: { kind: 'throughAll' } },
].map((f, i) => ({ ...base(100 + i), ...f })) as unknown as Feature[];

const model = { origin: { kind: 'model' }, refs: [] };
const ANNOTATIONS = [
  { kind: 'linear', nominal: E, tolerance: { kind: 'symmetric', value: E } },
  { kind: 'linear', nominal: E, tolerance: { kind: 'bilateral', upper: E, lower: E } },
  { kind: 'linear', nominal: E, tolerance: { kind: 'limits', upper: E, lower: E } },
  {
    kind: 'geometricTolerance',
    characteristic: 'position',
    zone: {
      value: E,
      projected: E,
      unequal: E,
      perUnit: { value: E, length: E, width: E },
    },
  },
  {
    kind: 'surfaceFinish',
    process: 'any',
    requirements: [{ parameter: 'Ra', value: E }],
    allowance: E,
  },
].map((a, i) => ({ id: id(900 + i), ...model, ...a })) as unknown as Annotation[];

const material = () => ({
  name: 'X',
  density: E,
  properties: { youngsModulus: E, poissonsRatio: E, yieldStrength: E },
});

function everything(): WrenDoc {
  const doc = newDoc({ name: 'All', firstPart: 'P' });
  doc.params = [
    { id: id(1), name: E, expr: '2' },
    { id: id(2), name: 'other', expr: E },
  ];
  const part = doc.parts[0] as WrenDoc['parts'][0];
  part.features = structuredClone(FEATURES);
  part.rollbackIndex = part.features.length;
  part.annotations = structuredClone(ANNOTATIONS);
  part.material = material();
  const drawing = sampleDrawing();
  for (const s of drawing.sheets) s.scale = E;
  for (const v of drawing.views) {
    v.scale = E;
    if (v.kind === 'base') v.rotation = E;
  }
  doc.drawings = [drawing as Drawing];
  const offset = { distance: E, angle: E };
  const on = { ref: face };
  doc.assemblies = [
    {
      id: id(600),
      name: 'Asm',
      instances: [],
      mates: [{ id: id(601), name: 'M', type: 'fasten', a: on, b: on, offset }],
      configurations: [{ id: id(602), name: 'Long', mates: { [id(601)]: { offset } } }],
      explodedViews: [
        {
          id: id(603),
          name: 'V',
          steps: [{ id: id(604), instances: [], direction: [0, 0, 1], distance: E }],
        },
      ],
      annotations: [
        { ...(structuredClone(ANNOTATIONS[0]) as Annotation), id: id(605) } as Annotation,
      ],
    },
  ];
  part.configurations = [
    {
      id: id(700),
      name: 'Long',
      params: { [id(2)]: E },
      material: material(),
      features: {
        [id(100)]: { fields: { '/dx': E } },
        [id(121)]: { fields: { '/end/kind': 'blind', '/end/depth': E } },
      },
      annotations: { [id(900)]: { fields: { '/nominal': E } } },
    },
  ];
  return doc;
}

const F = (k: number, p: string) => `/parts/0/features/${k}${p}`;
const A = (k: number, p: string) => `/parts/0/annotations/${k}${p}`;

/** Where `everything()` stores each `Expr` member of the contracts. */
const WHERE: Record<string, string> = {
  'Param.expr': '/params/1/expr',
  'Configuration.params': `/parts/0/configurations/0/params/${id(2)}`,
  'Material.density': '/parts/0/material/density',
  'Material.properties.youngsModulus': '/parts/0/material/properties/youngsModulus',
  'Material.properties.poissonsRatio': '/parts/0/material/properties/poissonsRatio',
  'Material.properties.yieldStrength': '/parts/0/material/properties/yieldStrength',
  'PrimitiveFeature[box].dx': F(0, '/dx'),
  'PrimitiveFeature[box].dy': F(0, '/dy'),
  'PrimitiveFeature[box].dz': F(0, '/dz'),
  'PrimitiveFeature[cylinder].radius': F(1, '/radius'),
  'PrimitiveFeature[cylinder].height': F(1, '/height'),
  'PrimitiveFeature[sphere].radius': F(2, '/radius'),
  'DimensionConstraint.value': F(3, '/constraints/0/value'),
  'ExtrudeFeature.end[blind].depth': F(4, '/end/depth'),
  'ExtrudeFeature.draft': F(4, '/draft'),
  'RevolveFeature.angle': F(5, '/angle'),
  'FilletFeature.radius': F(6, '/radius'),
  'ChamferFeature.mode[distance].distance': F(7, '/mode/distance'),
  'ChamferFeature.mode[distanceAngle].distance': F(8, '/mode/distance'),
  'ChamferFeature.mode[distanceAngle].angle': F(8, '/mode/angle'),
  'PushPullFeature.distance': F(9, '/distance'),
  'PlaneFeature.definition[offset].distance': F(10, '/definition/distance'),
  'PlaneFeature.definition[angle].angle': F(11, '/definition/angle'),
  'PlaneFeature.definition[normalToCurve].at.t': F(12, '/definition/at/t'),
  'PointFeature.definition[coordinates].x': F(13, '/definition/x'),
  'PointFeature.definition[coordinates].y': F(13, '/definition/y'),
  'PointFeature.definition[coordinates].z': F(13, '/definition/z'),
  'PointFeature.definition[alongEdge].t': F(14, '/definition/t'),
  'ShellFeature.thickness': F(15, '/thickness'),
  'DraftFeature.angle': F(16, '/angle'),
  'LinearPatternFeature.count': F(17, '/count'),
  'LinearPatternFeature.spacing': F(17, '/spacing'),
  'LinearPatternFeature.second.count': F(17, '/second/count'),
  'LinearPatternFeature.second.spacing': F(17, '/second/spacing'),
  'CircularPatternFeature.count': F(18, '/count'),
  'CircularPatternFeature.angle': F(18, '/angle'),
  'HoleFeature.diameter': F(19, '/diameter'),
  'HoleFeature.end[blind].depth': F(19, '/end/depth'),
  'HoleFeature.tipAngle': F(19, '/tipAngle'),
  'HoleFeature.counterbore.diameter': F(19, '/counterbore/diameter'),
  'HoleFeature.counterbore.depth': F(19, '/counterbore/depth'),
  'HoleFeature.countersink.diameter': F(19, '/countersink/diameter'),
  'HoleFeature.countersink.angle': F(19, '/countersink/angle'),
  'HoleFeature.thread.depth': F(19, '/thread/depth'),
  'ThreadFeature.length': F(20, '/length'),
  'DimensionBase.nominal': A(0, '/nominal'),
  'Tolerance[symmetric].value': A(0, '/tolerance/value'),
  'Tolerance[bilateral].upper': A(1, '/tolerance/upper'),
  'Tolerance[bilateral].lower': A(1, '/tolerance/lower'),
  'Tolerance[limits].upper': A(2, '/tolerance/upper'),
  'Tolerance[limits].lower': A(2, '/tolerance/lower'),
  'ToleranceZone.value': A(3, '/zone/value'),
  'ToleranceZone.projected': A(3, '/zone/projected'),
  'ToleranceZone.unequal': A(3, '/zone/unequal'),
  'ToleranceZone.perUnit.value': A(3, '/zone/perUnit/value'),
  'ToleranceZone.perUnit.length': A(3, '/zone/perUnit/length'),
  'ToleranceZone.perUnit.width': A(3, '/zone/perUnit/width'),
  'SurfaceRequirement.value': A(4, '/requirements/0/value'),
  'SurfaceFinishAnnotation.allowance': A(4, '/allowance'),
  'MateOffset.distance': '/assemblies/0/mates/0/offset/distance',
  'MateOffset.angle': '/assemblies/0/mates/0/offset/angle',
  'ExplodeStep.distance': '/assemblies/0/explodedViews/0/steps/0/distance',
  'Sheet.scale': '/drawings/0/sheets/0/scale',
  'ViewBase.scale': '/drawings/0/views/0/scale',
  'BaseView.rotation': '/drawings/0/views/0/rotation',
  'DetailView.scale': '/drawings/0/views/3/scale',
};

/** The places a configuration or an assembly repeats some of them. */
const CONFIGURED = [
  '/parts/0/configurations/0/material/density',
  '/parts/0/configurations/0/material/properties/youngsModulus',
  '/parts/0/configurations/0/material/properties/poissonsRatio',
  '/parts/0/configurations/0/material/properties/yieldStrength',
  `/parts/0/configurations/0/features/${id(100)}/fields/~1dx`,
  `/parts/0/configurations/0/features/${id(121)}/fields/~1end~1depth`,
  `/parts/0/configurations/0/annotations/${id(900)}/fields/~1nominal`,
  `/assemblies/0/configurations/0/mates/${id(601)}/offset/distance`,
  `/assemblies/0/configurations/0/mates/${id(601)}/offset/angle`,
  '/assemblies/0/annotations/0/nominal',
];

describe('every stored expression', () => {
  it('of the contracts has a place in this fixture (a new `Expr` member must be added here)', () => {
    expect(Object.keys(WHERE).sort()).toEqual(contractExprMembers());
  });

  it('is listed by documentExprSites', () => {
    const doc = everything();
    const sites = new Set(documentExprSites(doc).map((s) => s.path));
    for (const path of [...Object.values(WHERE), ...CONFIGURED]) {
      expect(getAt(doc, path), path).toBe(E);
      expect(sites.has(path), path).toBe(true);
    }
  });

  it('follows a parameter rename in one undo step, and nothing keeps the old name', () => {
    const doc = everything();
    const store = createDocumentStore(doc);
    expect(store.apply({ kind: 'updateParam', paramId: id(1), name: 'calibre' }).ok).toBe(true);
    const next = store.getDoc();
    for (const path of [...Object.values(WHERE), ...CONFIGURED]) {
      expect(getAt(next, path), path).toBe('calibre');
    }
    expect(JSON.stringify(next)).not.toContain(E);
    expect(resolveConfiguration(next, next.parts[0]?.id ?? '', id(700)).issues).toEqual([]);
    expect(store.undo()).toBe(true);
    expect({ ...store.getDoc(), meta: null }).toEqual({ ...doc, meta: null });
  });
});
