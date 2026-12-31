import type { PickHit, PickKind, PickOptions, Vec3 } from '@wren-cad/contracts';
import {
  BufferAttribute,
  BufferGeometry,
  FrontSide,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  NearestFilter,
  Ray,
  RenderTarget,
  Vector3,
} from 'three/webgpu';
import { MeshBVH } from 'three-mesh-bvh';
import { handleAt } from './adornments';
import { BVH_PREBUILD_QUIET_MS, REST_WORK_DEBOUNCE_MS } from './constants';
import { cutUnder } from './cutView';
import { isSeamEdge } from './geometry';
import type { ArrowHandle } from './handles';
import { hiddenVertices } from './hidden-vertices';
import {
  deriveVertices,
  encodeId,
  faceIdPerVertex,
  idAtPixel,
  NO_FACE,
  triangleToFace,
} from './ids';
import {
  type BodyEntry,
  DEFAULT_TOLERANCE_PX,
  ID_SCALE,
  LARGE_FACE_TRIANGLES,
  NAV_SYNC_BVH_TRIANGLES,
} from './internal';
import { disposeOverlay } from './overlays';
import {
  bestCandidate,
  closestOnPolyline,
  type PolylineHit,
  type ProjectFn,
  raycastTriangles,
  sortByDistance,
} from './pick';
import {
  boundsNearRect,
  emptyPickData,
  hitOn,
  type PickShape,
  type Placed,
  rayHitsBounds,
  transformDirection,
  transformPoint,
} from './placed';
import { depthFromEye, eyeFor, screenRay, syncProjection } from './projection';
import { requestRender, scheduleRestWork } from './renderLoop';
import { isClipped, keptRayRange } from './section';
import type { ViewportImpl } from './viewport';

/** Slack when an instance is skipped because its box is not near the pointer: a line's width. */
const INSTANCE_CULL_PX = 4;

export function pick(vp: ViewportImpl, x: number, y: number, options: PickOptions = {}): PickHit[] {
  if (vp.disposed) return [];
  enablePicking(vp);
  const tol = options.tolerancePx ?? DEFAULT_TOLERANCE_PX;
  const want = (k: PickKind) => !options.kinds || options.kinds.includes(k);
  const out: PickHit[] = [];
  // Handles sit above everything.
  const handleHits: PickHit[] = [];
  if (want('handle') && vp.handles.size > 0) {
    const h = handleAt(vp, x, y, tol);
    if (h) {
      const handle = vp.handles.get(h.id) as ArrowHandle;
      handleHits.push({
        bodyId: h.id,
        kind: 'handle',
        index: 0,
        entity: h.id,
        point: [...handle.origin],
        distancePx: h.distancePx,
      });
    }
    if (handleHits.length > 0 && !options.all) return withDepth(vp, handleHits);
  }
  const ray = rayAt(vp, x, y);
  const project = projector(vp);
  const sectionEq = vp.section?.eq ?? null;
  const anySketchActive = [...vp.sketches.values()].some((s) => s.overlay.active);
  const cut = anySketchActive ? null : cutUnder(vp, ray, project, x, y, tol);
  const along = (p: Vec3) =>
    (p[0] - ray.origin[0]) * ray.dir[0] +
    (p[1] - ray.origin[1]) * ray.dir[1] +
    (p[2] - ray.origin[2]) * ray.dir[2];
  const behindCut = (p: Vec3) => !!cut?.covers && along(p) > cut.t + 1e-3 * vp.sceneRadius;

  // Sketch entities.
  if (want('sketchCurve') || want('sketchPoint') || want('region')) {
    for (const [featureId, s] of vp.sketches) {
      s.curves.forEach((c, i) => {
        const kind: PickKind = c.isPoint ? 'sketchPoint' : 'sketchCurve';
        if (!want(kind)) return;
        const h = closestOnPolyline(c.points, 0, c.points.length / 3, project, x, y);
        if (h && h.distancePx <= tol) {
          out.push({
            bodyId: featureId,
            kind,
            index: i,
            entity: c.entity,
            point: h.point,
            distancePx: h.distancePx,
          });
        }
      });
      if (want('region')) {
        s.regions.forEach((r, i) => {
          const tri = raycastTriangles(
            ray.origin,
            ray.dir,
            r.mesh.positions,
            r.mesh.indices,
            0,
            r.mesh.indices.length / 3,
            false,
          );
          if (tri) {
            out.push({
              bodyId: featureId,
              kind: 'region',
              index: i,
              entity: r.name,
              point: [
                ray.origin[0] + ray.dir[0] * tri.t,
                ray.origin[1] + ray.dir[1] * tri.t,
                ray.origin[2] + ray.dir[2] * tri.t,
              ],
              distancePx: 0,
            });
          }
        });
      }
    }
  }

  // Body vertices and edges (screen-space distance, occlusion-tested).
  const thin: PickHit[] = [];
  const at = { x0: x, y0: y, x1: x, y1: y };
  const addThin = (p: Placed, kind: 'vertex' | 'edge', index: number, h: PolylineHit | null) => {
    if (!h || h.distancePx > tol) return;
    const hit = hitOn(p, kind, index, h.point, h.distancePx);
    if (!isClipped(sectionEq, hit.point, 1e-6)) thin.push(hit);
  };
  const wantThin = want('vertex') || want('edge');
  for (const p of wantThin ? placedIn(vp) : []) {
    if (p.toWorld && !boundsNearRect(project, p.bounds, at, tol + INSTANCE_CULL_PX)) continue;
    const local = p.toWorld ? projector(vp, p.toWorld) : project;
    if (want('vertex')) {
      const v = vertexPositions(p.shape);
      for (let i = 0; i < v.length / 3; i++) {
        if (isHiddenVertex(p.shape, i)) continue;
        addThin(p, 'vertex', i, closestOnPolyline(v, i, 1, local, x, y));
      }
    }
    if (want('edge')) {
      const { edgePositions, edgeRanges, edgeNames } = p.shape.buffers;
      const pointCount = edgePositions.length / 3;
      for (let i = 0; i < edgeRanges.length / 2; i++) {
        if (isSeamEdge(edgeNames[i])) continue;
        const first = edgeRanges[2 * i] as number;
        const count = Math.min(edgeRanges[2 * i + 1] as number, pointCount - first);
        addThin(p, 'edge', i, closestOnPolyline(edgePositions, first, count, local, x, y));
      }
    }
  }
  for (const t of thin) {
    if (behindCut(t.point)) continue;
    if (anySketchActive || isVisiblePoint(vp, ray.origin, t.point)) out.push(t);
  }

  // Faces (ID buffer, BVH fallback).
  let faceHit: PickHit | null = null;
  if (want('face') && !anySketchActive) {
    // On the cut face there is nothing to pick but its edges.
    faceHit = (cut?.covers ? null : pickFace(vp, x, y, ray)) ?? cut?.edge ?? null;
    if (faceHit) out.push(faceHit);
  }
  // A sketch shown but not being edited (beside a feature being edited, say) is behind the body:
  // its regions only win where no body face is nearer along the pick ray. Regions outrank faces,
  // so without this a region hidden under a face won the click (seen once the orthographic view
  // sent the ray straight through to the sketch plane, ADR-098).
  if (faceHit && !anySketchActive) {
    const faceT = along(faceHit.point);
    const eps = 1e-6 * Math.max(1, vp.sceneRadius);
    for (let i = out.length - 1; i >= 0; i--) {
      const h = out[i] as PickHit;
      if (h.kind === 'region' && along(h.point) > faceT + eps) out.splice(i, 1);
    }
  }

  // Reference geometry (ADR-093). A body face under the pointer always wins over a plane, so a
  // plane never blocks the faces behind it (a plane through a part is picked where it is in the
  // open, or from the tree); axes and points are thin hits that compete by screen distance.
  if (vp.references.hasAny && !anySketchActive) {
    const nearer = faceHit || cut?.covers ? 0 : Number.POSITIVE_INFINITY;
    // An axis is hidden by a body in front of it, but never at the price of building a BVH for a
    // large body on the pick path (the same guard the orbit start uses).
    const canOcclude = () =>
      [...shapesIn(vp)].every((s) => s.bvh !== null || s.triangles <= NAV_SYNC_BVH_TRIANGLES);
    for (const r of vp.references.pick(
      ray,
      project,
      x,
      y,
      tol,
      want,
      nearer,
      (p) => !canOcclude() || isVisiblePoint(vp, ray.origin, p),
    )) {
      out.push(r);
    }
  }

  if (options.all) return withDepth(vp, [...handleHits, ...sortByDistance(out)]);
  const best = bestCandidate(out);
  return best ? withDepth(vp, [best]) : [];
}

/** Stamp hits with their distance from the camera (mm), the chooser's stable tie-break. */
export function withDepth(vp: ViewportImpl, hits: PickHit[]): PickHit[] {
  for (const h of hits) h.depth = depthFromEye(vp, h.point);
  return hits;
}

export function whenPickReady(vp: ViewportImpl): Promise<void> {
  if (vp.disposed) return Promise.resolve();
  enablePicking(vp);
  if (idFresh(vp)) return Promise.resolve();
  return new Promise((resolve) => {
    vp.pickWaiters.push(resolve);
    requestRender(vp);
    // Someone is waiting: no debounce (the frame loop may be idle, so ask directly).
    if (!vp.raf) scheduleRestWork(vp);
  });
}

export function enablePicking(vp: ViewportImpl): void {
  if (vp.pickingEnabled) return;
  vp.pickingEnabled = true;
  requestRender(vp);
}

export function idFresh(vp: ViewportImpl): boolean {
  return vp.idImage !== null && vp.idImage.version === vp.viewVersion;
}

export function syncCameraMatrices(vp: ViewportImpl): void {
  vp.camera.updateMatrixWorld();
  syncProjection(vp);
  vp.camera.matrixWorldInverse.copy(vp.camera.matrixWorld).invert();
}

/** The ID image to pick from: null while it is out of date, or when not every face fitted in it. */
export function idImage(vp: ViewportImpl): ViewportImpl['idImage'] {
  return idFresh(vp) && vp.idComplete ? vp.idImage : null;
}

/** Everything visible that can be picked: bodies, then the bodies of instances. */
export function* placedIn(vp: ViewportImpl): Generator<Placed> {
  for (const [id, e] of vp.bodies) if (e.display.visible) yield placedBody(id, e);
  yield* vp.instances.placed();
}

export const placedBody = (bodyId: string, e: BodyEntry): Placed => ({
  bodyId,
  path: null,
  shape: e,
  bounds: e.bounds,
  toWorld: null,
  toLocal: null,
});

/** The distinct shapes among them: a part placed many times counts once. */
export function shapesIn(vp: ViewportImpl): Set<PickShape> {
  return new Set(Array.from(placedIn(vp), (p) => p.shape));
}

export function rayAt(vp: ViewportImpl, x: number, y: number): { origin: Vec3; dir: Vec3 } {
  syncCameraMatrices(vp);
  return screenRay(vp, x, y);
}

/**
 * World -> CSS px projector for the current camera (allocation-free per call). With `toWorld`, for
 * points in the coordinates it places.
 */
export function projector(vp: ViewportImpl, toWorld?: Matrix4): ProjectFn {
  syncCameraMatrices(vp);
  const viewProjection = new Matrix4().multiplyMatrices(
    vp.camera.projectionMatrix,
    vp.camera.matrixWorldInverse,
  );
  if (toWorld) viewProjection.multiply(toWorld);
  const m = viewProjection.elements;
  const w = vp.canvas.clientWidth || 1;
  const h = vp.canvas.clientHeight || 1;
  const m0 = m[0] as number;
  const m1 = m[1] as number;
  const m3 = m[3] as number;
  const m4 = m[4] as number;
  const m5 = m[5] as number;
  const m7 = m[7] as number;
  const m8 = m[8] as number;
  const m9 = m[9] as number;
  const m11 = m[11] as number;
  const m12 = m[12] as number;
  const m13 = m[13] as number;
  const m15 = m[15] as number;
  return (x, y, z, out) => {
    const cw = m3 * x + m7 * y + m11 * z + m15;
    if (cw <= 1e-9) return false;
    const cx = m0 * x + m4 * y + m8 * z + m12;
    const cy = m1 * x + m5 * y + m9 * z + m13;
    out.x = (cx / cw) * 0.5 * w + 0.5 * w;
    out.y = (1 - cy / cw) * 0.5 * h;
    return true;
  };
}

export function invalidatePickData(vp: ViewportImpl, e: BodyEntry): void {
  Object.assign(e, emptyPickData());
  e.idBuiltBase = -1;
  if (e.idMesh) {
    vp.idRoot.remove(e.idMesh);
    disposeOverlay(e.idMesh, true);
    e.idMesh = null;
  }
}

export function vertexPositions(e: PickShape): Float32Array {
  e.vertices ??= deriveVertices(e.buffers.edgePositions, e.buffers.edgeRanges, e.buffers.bbox);
  return e.vertices;
}

/** No line ends there and nothing has a corner: the seam point of a circle, for one. */
export function isHiddenVertex(e: PickShape, i: number): boolean {
  e.hiddenVertices ??= hiddenVertices(e.buffers);
  return e.hiddenVertices.has(i);
}

export function bvhFor(vp: ViewportImpl, e: PickShape): MeshBVH {
  if (!e.bvh) {
    const t0 = performance.now();
    // `indirect` keeps the kernel's index buffer untouched (it is shared with the GPU geometry).
    e.bvh = new MeshBVH(e.geometry, { indirect: true });
    vp.pickStats.lastBvhBuildMs = performance.now() - t0;
  }
  return e.bvh;
}

export function triFaceFor(e: PickShape): Uint32Array {
  e.triFace ??= triangleToFace(e.buffers.faceRanges, e.triangles);
  return e.triFace;
}

interface SurfaceHit {
  /** From the ray's origin; placements keep lengths, so it is the same in both coordinates. */
  distance: number;
  triangle: number;
  /** In the shape's coordinates. */
  point: Vec3;
  normal: Vec3;
}

/** The nearest front-facing triangle the scene ray meets between `near` and `far`. */
export function castOn(
  vp: ViewportImpl,
  p: Placed,
  ray: { origin: Vec3; dir: Vec3 },
  near = 0,
  far = Number.POSITIVE_INFINITY,
): SurfaceHit | null {
  // An instance the ray passes by costs no BVH: its shape may not have one yet.
  if (p.toLocal && !rayHitsBounds(ray.origin, ray.dir, p.bounds, near, far)) return null;
  const r = new Ray(new Vector3(...ray.origin), new Vector3(...ray.dir));
  if (p.toLocal) r.applyMatrix4(p.toLocal);
  const hit = bvhFor(vp, p.shape).raycastFirst(r, FrontSide, near, far);
  if (hit?.faceIndex == null) return null;
  const n = hit.face?.normal;
  return {
    distance: hit.distance,
    triangle: hit.faceIndex,
    point: [hit.point.x, hit.point.y, hit.point.z],
    normal: [n?.x ?? 0, n?.y ?? 0, n?.z ?? 0],
  };
}

/** True when no visible body lies between the camera and `point`. */
export function isVisiblePoint(vp: ViewportImpl, _origin: Vec3, point: Vec3): boolean {
  // The sight line to a point starts where the projection says (the camera, or straight back).
  const origin = eyeFor(vp, point);
  const dx = point[0] - origin[0];
  const dy = point[1] - origin[1];
  const dz = point[2] - origin[2];
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1e-9) return true;
  const eps = dist * 3e-3 + vp.sceneRadius * 2e-3;
  const dir: Vec3 = [dx / dist, dy / dist, dz / dist];
  // Geometry removed by the section cannot occlude.
  const range = keptRayRange(vp.section?.eq ?? null, origin, dir, Math.max(dist - eps, 0));
  if (!range) return true;
  for (const p of placedIn(vp)) if (castOn(vp, p, { origin, dir }, ...range)) return false;
  return true;
}

export function pickFace(
  vp: ViewportImpl,
  x: number,
  y: number,
  ray: { origin: Vec3; dir: Vec3 },
): PickHit | null {
  // 1. ID buffer, when current.
  const img = idImage(vp);
  if (img) {
    const id = idAtPixel(
      img.data,
      img.w,
      img.h,
      (x * img.w) / (vp.canvas.clientWidth || 1),
      (y * img.h) / (vp.canvas.clientHeight || 1),
      vp.backend === 'webgl2',
    );
    if (id === 0) {
      vp.pickStats.idBufferPicks++;
      return null;
    }
    const slot = vp.idLayout.find((l) => id - 1 >= l.base && id - 1 < l.base + l.faces * l.count);
    if (slot) {
      vp.pickStats.idBufferPicks++;
      const face = (id - 1 - slot.base) % slot.faces;
      const hit = faceHit(slot.at(Math.floor((id - 1 - slot.base) / slot.faces)), face, ray);
      if (hit && !isClipped(vp.section?.eq ?? null, hit.point, 1e-6)) return hit;
      // The pixel's face was missed by the exact ray (silhouette rounding): use the BVH.
    }
  }
  // 2. CPU fallback: nearest front-facing triangle over all visible bodies.
  vp.pickStats.fallbackPicks++;
  const range = keptRayRange(vp.section?.eq ?? null, ray.origin, ray.dir);
  if (!range) return null;
  let best: { p: Placed; hit: SurfaceHit } | null = null;
  for (const p of placedIn(vp)) {
    const hit = castOn(vp, p, ray, ...range);
    if (hit && (!best || hit.distance < best.hit.distance)) best = { p, hit };
  }
  if (!best) return null;
  const { p, hit } = best;
  const face = triFaceFor(p.shape)[hit.triangle];
  if (face === undefined || face === NO_FACE) return null;
  return hitOn(p, 'face', face, hit.point, 0, hit.normal);
}

/** Exact hit point and smooth normal of the ray on one face (brute force over its triangles). */
export function faceHit(p: Placed, face: number, ray: { origin: Vec3; dir: Vec3 }): PickHit | null {
  const { faceRanges, indices, positions, normals } = p.shape.buffers;
  if (2 * face + 1 >= faceRanges.length) return null;
  const first = faceRanges[2 * face] as number;
  const count = faceRanges[2 * face + 1] as number;
  // Huge faces (dense imports) are cheaper through the BVH than brute force.
  if (count > LARGE_FACE_TRIANGLES) return null;
  const origin = transformPoint(p.toLocal, ray.origin);
  const dir = transformDirection(p.toLocal, ray.dir);
  const hit = raycastTriangles(origin, dir, positions, indices, first, count, true);
  if (!hit) return null;
  const ia = indices[3 * hit.tri] as number;
  const ib = indices[3 * hit.tri + 1] as number;
  const ic = indices[3 * hit.tri + 2] as number;
  const wa = 1 - hit.u - hit.v;
  const n: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    n[k] =
      wa * (normals[3 * ia + k] as number) +
      hit.u * (normals[3 * ib + k] as number) +
      hit.v * (normals[3 * ic + k] as number);
  }
  const len = Math.hypot(n[0], n[1], n[2]) || 1;
  const at: Vec3 = [
    origin[0] + dir[0] * hit.t,
    origin[1] + dir[1] * hit.t,
    origin[2] + dir[2] * hit.t,
  ];
  return hitOn(p, 'face', face, at, 0, [n[0] / len, n[1] / len, n[2] / len]);
}

/**
 * Render body face ids into the offscreen target and read it back asynchronously. Runs when the
 * view is idle, so orbiting never pays for it; `pick` uses the result while it is current and
 * the BVH otherwise.
 */
export function kickIdRefresh(vp: ViewportImpl): void {
  if (!vp.pickingEnabled || vp.idBusy || vp.disposed || idFresh(vp)) return;
  const w = vp.canvas.clientWidth;
  const h = vp.canvas.clientHeight;
  if (w === 0 || h === 0) return;
  const rw = Math.max(1, Math.round(w * ID_SCALE));
  const rh = Math.max(1, Math.round(h * ID_SCALE));
  const version = vp.viewVersion;
  const t0 = performance.now();

  if (!vp.idTarget) {
    vp.idTarget = new RenderTarget(rw, rh, {
      depthBuffer: true,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      generateMipmaps: false,
    });
  } else if (vp.idTarget.width !== rw || vp.idTarget.height !== rh) {
    vp.idTarget.setSize(rw, rh);
  }

  // Lay out ids and (re)build id geometry for bodies that need it.
  vp.idLayout = [];
  vp.idComplete = true;
  let base = 0;
  for (const [id, e] of vp.bodies) {
    const faces = e.buffers.faceRanges.length / 2;
    if (!e.display.visible || faces === 0 || base + faces > vp.maxFaceIds) {
      if (e.idMesh) e.idMesh.visible = false;
      if (e.display.visible) vp.idComplete &&= faces === 0;
      continue;
    }
    e.idBase = base;
    ensureIdMesh(vp, e);
    if (e.idMesh) e.idMesh.visible = true;
    vp.idLayout.push({ base, faces, count: 1, at: () => placedBody(id, e) });
    base += faces;
  }
  if (vp.instances.layOutIds(base, vp.maxFaceIds, vp.idLayout) > vp.maxFaceIds)
    vp.idComplete = false;

  const r = vp.renderer;
  const prevTarget = r.getRenderTarget();
  syncCameraMatrices(vp);
  r.setRenderTarget(vp.idTarget);
  r.render(vp.idScene, vp.camera);
  r.setRenderTarget(prevTarget);

  vp.idBusy = true;
  const target = vp.idTarget;
  void r
    .readRenderTargetPixelsAsync(target, 0, 0, rw, rh)
    .then((data) => {
      vp.idImage = { data: data as Uint8Array, w: rw, h: rh, version };
      vp.pickStats.idRefreshes++;
      vp.pickStats.lastIdRefreshMs = performance.now() - t0;
    })
    .catch((err) => {
      console.warn('[wren/viewport] ID buffer readback failed', err);
    })
    .finally(() => {
      vp.idBusy = false;
      if (vp.disposed) return;
      prebuildBvh(vp);
      if (idFresh(vp)) {
        const waiters = vp.pickWaiters;
        vp.pickWaiters = [];
        for (const wk of waiters) wk();
      } else {
        requestRender(vp); // the view moved meanwhile; refresh again when idle
      }
    });
}

/** Build missing BVHs one shape per idle slot so the first edge/occlusion pick does not stall. */
export function prebuildBvh(vp: ViewportImpl): void {
  const next = [...shapesIn(vp)].find((s) => !s.bvh);
  if (!next) return;
  const run = () => {
    if (vp.disposed || next.bvh || !shapesIn(vp).has(next)) return;
    // A build is one uninterruptible task (hundreds of ms at 1M triangles): never start one
    // while the camera moves or the wheel has just turned; try again after a quiet spell.
    const need =
      next.triangles > NAV_SYNC_BVH_TRIANGLES ? BVH_PREBUILD_QUIET_MS : REST_WORK_DEBOUNCE_MS;
    const quietFor = performance.now() - vp.lastActivityAt;
    if (vp.isCameraMoving() || vp.nav || quietFor < need) {
      setTimeout(wait, Math.max(REST_WORK_DEBOUNCE_MS, need - quietFor));
      return;
    }
    bvhFor(vp, next);
    prebuildBvh(vp);
  };
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void) => number })
    .requestIdleCallback;
  const wait = () => (ric ? ric(run) : run());
  setTimeout(wait, 50);
}

/** What the ID pass draws a shape with: every vertex belongs to one face. */
export function idAttributes(shape: PickShape): {
  position: BufferAttribute;
  index: BufferAttribute;
  faceOfVertex: Uint32Array;
} {
  const { positions, indices, faceRanges } = shape.buffers;
  shape.faceLayout ??= faceIdPerVertex(positions.length / 3, indices, faceRanges);
  const { appended, faceOfVertex, indices: drawn } = shape.faceLayout;
  if (appended.length === 0) {
    return {
      position: shape.geometry.getAttribute('position') as BufferAttribute,
      index: shape.geometry.index as BufferAttribute,
      faceOfVertex,
    };
  }
  const n = positions.length / 3;
  const pos = new Float32Array(faceOfVertex.length * 3);
  pos.set(positions);
  for (let i = 0; i < appended.length; i++) {
    const s = (appended[i] as number) * 3;
    pos[3 * (n + i)] = positions[s] as number;
    pos[3 * (n + i) + 1] = positions[s + 1] as number;
    pos[3 * (n + i) + 2] = positions[s + 2] as number;
  }
  return {
    position: new BufferAttribute(pos, 3),
    index: new BufferAttribute(drawn, 1),
    faceOfVertex,
  };
}

export function ensureIdMesh(vp: ViewportImpl, e: BodyEntry): void {
  if (e.idMesh && e.idBuiltBase === e.idBase) return;
  const { position, index, faceOfVertex } = idAttributes(e);
  const nVerts = faceOfVertex.length;
  const colors = new Uint8Array(nVerts * 3);
  for (let v = 0; v < nVerts; v++) {
    const f = faceOfVertex[v] as number;
    if (f === NO_FACE) continue;
    const [r, g, b] = encodeId(e.idBase + f + 1);
    colors[3 * v] = r;
    colors[3 * v + 1] = g;
    colors[3 * v + 2] = b;
  }
  if (e.idMesh) {
    // Same mesh version, shifted base: refill the colour attribute in place.
    const attr = e.idMesh.geometry.getAttribute('color') as BufferAttribute;
    attr.array = colors;
    attr.needsUpdate = true;
    e.idBuiltBase = e.idBase;
    return;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', position);
  geometry.setIndex(index);
  geometry.setAttribute('color', new BufferAttribute(colors, 3, true));
  const material = new MeshBasicNodeMaterial({ vertexColors: true, side: FrontSide });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  vp.idRoot.add(mesh);
  e.idMesh = mesh;
  e.idBuiltBase = e.idBase;
}
