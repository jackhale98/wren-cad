/** Boxes, planes and picks of an assembly: pure helpers of the session (M6 6.3). */

import type { EntityRef, Frame, MeshBuffers, PickHit, Vec3 } from '@wren-cad/contracts';
import { framePoint } from '@wren-cad/document';
import type { Bounds } from '../model/faces';
import { pickVertices } from '../selection/pick';
import type { PartShape } from './shapes';
import { meshIn } from './shapes';

/** The box around `b` once its part is placed at `frame`. */
export function placedBounds(b: Bounds, frame: Frame): Bounds {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of corners(b)) {
    framePoint(frame, p).forEach((v, k) => {
      min[k] = Math.min(min[k] as number, v);
      max[k] = Math.max(max[k] as number, v);
    });
  }
  return { min, max };
}

export function corners({ min, max }: Bounds): Vec3[] {
  const out: Vec3[] = [];
  for (const x of [min[0], max[0]])
    for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) out.push([x, y, z]);
  return out;
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** The plane through `at` that faces the eye: what a component is dragged in. */
export function dragPlane(at: Vec3, eye: Vec3, target: Vec3) {
  const unit = (v: Vec3): Vec3 => {
    const l = Math.hypot(...v) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const z = unit([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const x = unit(cross(Math.abs(z[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1], z));
  return { origin: at, x, y: cross(z, x), z };
}

/** The vertices of a mesh as the viewport numbers them; worked out once (hovering asks often). */
const vertices = new WeakMap<MeshBuffers, Float32Array>();
function verticesOf(mesh: MeshBuffers): Float32Array {
  let v = vertices.get(mesh);
  if (!v) {
    v = pickVertices(mesh) ?? new Float32Array();
    vertices.set(mesh, v);
  }
  return v;
}

/** Which of `points` (xyz each) is at point `i` of `from`; -1 when none is within `TOUCH` mm. */
const TOUCH = 1e-3;
function samePoint(points: ArrayLike<number>, from: ArrayLike<number>, i: number): number {
  const [x, y, z] = [from[3 * i], from[3 * i + 1], from[3 * i + 2]];
  if (x === undefined || y === undefined || z === undefined) return -1;
  for (let k = 0; 3 * k + 2 < points.length; k++) {
    const d = Math.hypot(
      (points[3 * k] as number) - x,
      (points[3 * k + 1] as number) - y,
      (points[3 * k + 2] as number) - z,
    );
    if (d <= TOUCH) return k;
  }
  return -1;
}

/** The persistent name of what was hit, with the instance it is on; null when it has none. */
export function refOfHit(shape: PartShape | undefined, hit: PickHit): EntityRef | null {
  const mesh = meshIn(shape, hit.bodyId);
  if (!mesh || !hit.path?.length) return null;
  const { path, kind, index } = hit;
  if (kind === 'face' || kind === 'edge') {
    const name = (kind === 'face' ? mesh.faceNames : mesh.edgeNames)[index];
    return name ? { name, kind, path: [...path] } : null;
  }
  if (kind !== 'vertex') return null;
  // The mesh does not name its vertices; the mate geometry does, by where they are.
  const c = shape?.record?.connectors?.find((x) => x.bodyId === hit.bodyId);
  const name = c?.vertexNames[samePoint(c.vertices, verticesOf(mesh), index)];
  return name ? { name, kind, path: [...path] } : null;
}

/** The entity `ref` names, as the viewport numbers it; null when the part no longer has it. */
export function hitOfRef(
  shape: PartShape | undefined,
  ref: EntityRef,
): { bodyId: string; kind: 'face' | 'edge' | 'vertex'; index: number } | null {
  const { kind, name } = ref;
  if (kind !== 'face' && kind !== 'edge' && kind !== 'vertex') return null;
  for (const { id: bodyId, mesh } of shape?.record?.bodies ?? []) {
    let index = -1;
    if (kind === 'vertex') {
      const c = shape?.record?.connectors?.find((x) => x.bodyId === bodyId);
      const i = c?.vertexNames.indexOf(name) ?? -1;
      if (c && i >= 0) index = samePoint(verticesOf(mesh), c.vertices, i);
    } else index = (kind === 'face' ? mesh.faceNames : mesh.edgeNames).indexOf(name);
    if (index >= 0) return { bodyId, kind, index };
  }
  return null;
}
