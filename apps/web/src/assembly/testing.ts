/** An assembly of cubes on a `Workbench` in Node: shapes from the part cache, a recording viewport. */

import {
  type ConnectorGeometry,
  type Id,
  type MassProperties,
  type MeshBuffers,
  type PickHit,
  type PrimitiveFeature,
  packConnectors,
  type Vec3,
  type WrenDoc,
} from '@wren-cad/contracts';
import { createDocumentStore, newPart } from '@wren-cad/document';
import { vi } from 'vitest';
import { type Bench, openTab } from '../app/testing/bench';
import { type PartRecord, partKey } from '../doc/part-record';
import type { AssemblySession } from './session';

/** A 10 mm cube with a corner at its origin. */
export const FACES = ['bottom', 'top', 'left', 'right', 'front', 'back'] as const;
type Face = (typeof FACES)[number];
const NORMALS: Record<Face, Vec3> = {
  bottom: [0, 0, -1],
  top: [0, 0, 1],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  front: [0, -1, 0],
  back: [0, 1, 0],
};
const plane = (f: Face, height: number): ConnectorGeometry => ({
  kind: 'plane',
  origin: NORMALS[f].map((n, k) => (5 + 5 * n) * (k === 2 ? height / 10 : 1)) as Vec3,
  normal: NORMALS[f],
});

function cubeMesh(height: number): MeshBuffers {
  const n = FACES.length;
  return {
    positions: new Float32Array(9 * n),
    normals: new Float32Array(9 * n),
    indices: new Uint32Array([...Array(3 * n).keys()]),
    faceRanges: new Uint32Array(FACES.flatMap((_, i) => [i, 1])),
    edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeRanges: new Uint32Array([0, 2]),
    faceNames: [...FACES],
    edgeNames: ['edge'],
    bbox: { min: [0, 0, 0], max: [10, 10, height] },
  };
}

/** A cube of another height, or one whose face has another name than before. */
interface Shape {
  height?: number;
  lost?: Face;
  broken?: PartRecord['broken'];
}

/** What a 10 mm cube weighs; `kg` when its part has a material. */
export const cubeMass = (kg?: number): MassProperties => ({
  volume: 1000,
  area: 600,
  centroid: [5, 5, 5],
  ...(kg === undefined ? {} : { mass: kg }),
  bbox: { min: [0, 0, 0], max: [10, 10, 10] },
  faceCount: 6,
  edgeCount: 12,
  vertexCount: 8,
});

export const cubeRecord = (
  doc: WrenDoc,
  partId: Id,
  kg?: number,
  { height = 10, lost, broken }: Shape = {},
): PartRecord => ({
  key: partKey(doc, partId) ?? '',
  bodies: [
    {
      id: 'cube',
      mesh: {
        ...cubeMesh(height),
        faceNames: FACES.map((f) => (f === lost ? `${f}, made anew` : f)),
      },
      massProperties: cubeMass(kg),
    },
  ],
  sketches: [],
  references: [],
  ...(broken ? { broken } : {}),
  connectors: [
    {
      bodyId: 'cube',
      faces: packConnectors(FACES.map((f) => plane(f, height))),
      edges: packConnectors([{ kind: 'line', a: [0, 0, 0], b: [10, 0, 0] }]),
      vertexNames: [],
      vertices: new Float64Array(),
    },
  ],
});

export const box = (id: Id): PrimitiveFeature => ({
  id,
  type: 'primitive',
  name: id,
  suppressed: false,
  shape: 'box',
  op: 'new',
  dx: '10 mm',
  dy: '10 mm',
  dz: '10 mm',
});

export const [CUBE, LID] = ['CUBE', 'LID'];

/** What the session asks of the viewport; everything else is answered with nothing. */
export function fakeViewport() {
  const spies = {
    setShape: vi.fn(),
    setInstances: vi.fn(),
    placeInstances: vi.fn(),
    setInstanceHighlights: vi.fn(),
    setHighlights: vi.fn(),
    fitAll: vi.fn(),
    zoomTo: vi.fn(),
    /** Seen from above, 1 mm = 1 px. */
    worldToScreen: vi.fn((p: Vec3) => ({ x: p[0], y: -p[1], visible: true })),
    screenToPlane: vi.fn((x: number, y: number) => [x, -y] as [number, number]),
    getCameraState: vi.fn(() => ({ position: [0, 0, 100], target: [0, 0, 0] })),
    pick: vi.fn((): PickHit[] => []),
    pickRect: vi.fn((): PickHit[] => []),
    nextFrame: vi.fn(async () => undefined),
  };
  return new Proxy(spies, {
    get: (t, k) => (k in t ? t[k as keyof typeof t] : k === 'then' ? undefined : () => undefined),
  });
}

export interface AssemblyBench {
  wb: Bench;
  s: AssemblySession;
  view: ReturnType<typeof fakeViewport>;
  /** The placement of a component by name, as it is solved. */
  at(name: string): Vec3 | undefined;
  id(name: string): Id;
  /** A pick on a face of a component. */
  hit(name: string, face: Face): PickHit;
  /** On its one edge: along x, from its origin. */
  edge(name: string): PickHit;
  labels(): (string | undefined)[];
  /** Edits a part, as one step, and has its new shape at hand. */
  reshape(partId: Id, shape: Shape): Promise<void>;
}

/** An empty assembly open in a project with two parts, both cubes. */
export async function assemblyBench(): Promise<AssemblyBench> {
  const wb = await openTab();
  const start: WrenDoc = {
    ...wb.doc,
    parts: [
      { ...newPart('Cube'), id: CUBE, features: [box('XC')], rollbackIndex: 1 },
      { ...newPart('Lid'), id: LID, features: [box('XL')], rollbackIndex: 1 },
    ],
  };
  if (!wb.store.load(start).ok) throw new Error('not loaded');
  for (const id of [CUBE, LID]) wb.records.add(wb.doc, id, null, cubeRecord(wb.doc, id));
  const view = fakeViewport();
  wb.viewport = view as never;
  if (!(await wb.addAssembly()) || !wb.assembly) throw new Error('no assembly');
  const s = wb.assembly;
  const id = (name: string) => {
    const found = s.assembly?.instances.find((i) => i.name === name);
    if (!found) throw new Error(`No component “${name}”`);
    return found.id;
  };
  const pick = (name: string, kind: 'face' | 'edge', index: number): PickHit => ({
    kind,
    bodyId: 'cube',
    index,
    path: [id(name)],
    point: [0, 0, 0],
    distancePx: 0,
  });
  return {
    wb,
    s,
    view,
    id,
    at: (name) => s.solved.frames.get(id(name))?.origin,
    hit: (name, face) => pick(name, 'face', FACES.indexOf(face)),
    edge: (name) => pick(name, 'edge', 0),
    labels: () => wb.store.history().past.map((x) => x.label),
    reshape: async (partId, shape) => {
      const old = wb.doc.parts.find((p) => p.id === partId)?.features[0] as PrimitiveFeature;
      const feature = {
        ...old,
        dz: `${shape.height ?? 10} mm`,
        dx: shape.lost ? '11 mm' : '10 mm',
      };
      const command = { kind: 'updateFeature', partId, featureId: old.id, feature } as const;
      const next = createDocumentStore(wb.doc);
      next.apply(command);
      wb.records.add(
        next.getDoc(),
        partId,
        null,
        cubeRecord(next.getDoc(), partId, undefined, shape),
      );
      wb.apply(command);
      wb.commit();
      await wb.assembly?.whenSettled();
    },
  };
}
