/**
 * The outline of a section: the lines in which the plane cuts what is shown. It closes the cut face
 * (which is only a colour in the stencil) and gives it something to pick: a cut edge is the face it
 * runs in, so a wall is measured between its two cut edges, exactly, by the kernel.
 */

import type { PickHit, Vec3 } from '@wren-cad/contracts';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { cutMesh, enterCut, insideContour } from './contour';
import { distPointSegment2D, type ProjectFn } from './pick';
import { placedIn, triFaceFor } from './picking';
import { hitOn, type Placed, transformDirection, transformPoint, writeSegments } from './placed';
import { requestRender } from './renderLoop';
import type { SectionEq } from './section';
import type { ViewportImpl } from './viewport';

/** More cut triangles than this are not outlined for every step of a drag, only when it rests. */
const EVERY_FRAME_TRIANGLES = 400_000;
const REST_MS = 120;

interface CutPart {
  placed: Placed;
  /** In the scene's coordinates, as `triangles` one entry for six numbers. */
  segments: Float32Array;
  triangles: Uint32Array;
}

export interface CutOutline {
  parts: CutPart[];
  lines: LineSegments2 | null;
}

/** The plane in the coordinates of a placed shape. */
function localPlane(p: Placed, eq: SectionEq): SectionEq {
  if (!p.toLocal) return eq;
  const n = transformDirection(p.toLocal, eq.n);
  const on = transformPoint(p.toLocal, [
    eq.n[0] * eq.offset,
    eq.n[1] * eq.offset,
    eq.n[2] * eq.offset,
  ]);
  return { n, offset: n[0] * on[0] + n[1] * on[1] + n[2] * on[2] };
}

/** Does the plane pass through the box? */
function reaches(eq: SectionEq, { min, max }: Placed['bounds']): boolean {
  let mid = -eq.offset;
  let half = 0;
  for (let k = 0; k < 3; k++) {
    const n = eq.n[k] as number;
    mid += (n * ((min[k] as number) + (max[k] as number))) / 2;
    half += (Math.abs(n) * ((max[k] as number) - (min[k] as number))) / 2;
  }
  return Math.abs(mid) <= half;
}

function clear(vp: ViewportImpl): void {
  if (vp.cut?.lines) {
    vp.scene.remove(vp.cut.lines);
    vp.cut.lines.geometry.dispose();
  }
  vp.cut = null;
}

/** Brings the outline up to date with the plane and the shapes. Cheap when nothing changed. */
export function syncCut(vp: ViewportImpl): void {
  if (!vp.cutStale) return;
  const eq = vp.section?.caps ? vp.section.eq : null;
  const hit = eq ? [...placedIn(vp)].filter((p) => reaches(eq, p.bounds)) : [];
  const triangles = hit.reduce((n, p) => n + p.shape.triangles, 0);
  const wait = vp.cutAt + REST_MS - performance.now();
  clear(vp);
  if (triangles > EVERY_FRAME_TRIANGLES && wait > 0) {
    clearTimeout(vp.cutTimer);
    vp.cutTimer = window.setTimeout(() => requestRender(vp), wait);
    return;
  }
  vp.cutStale = false;
  if (!eq || vp.disposed) return;
  const parts: CutPart[] = [];
  let count = 0;
  for (const placed of hit) {
    const { positions, indices } = placed.shape.buffers;
    const c = cutMesh(positions, indices, localPlane(placed, eq));
    if (c.triangles.length === 0) continue;
    if (placed.toWorld) writeSegments(placed.toWorld, c.segments, c.segments, 0);
    parts.push({ placed, ...c });
    count += c.segments.length;
  }
  let lines: LineSegments2 | null = null;
  if (count > 0) {
    const all = new Float32Array(count);
    let at = 0;
    for (const p of parts) {
      all.set(p.segments, at);
      at += p.segments.length;
    }
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(all);
    lines = new LineSegments2(geometry, vp.edgeMaterial);
    lines.frustumCulled = false;
    vp.scene.add(lines); // not among the clipped things: it lies exactly on the plane
  }
  vp.cut = { parts, lines };
}

/** The plane or a shape changed: the outline is made again with the next frame. */
export function cutChanged(vp: ViewportImpl): void {
  vp.cutStale = true;
  vp.cutAt = performance.now();
}

export function disposeCut(vp: ViewportImpl): void {
  clearTimeout(vp.cutTimer);
  clear(vp);
}

export interface CutUnder {
  /** The pointer is on the cut face: what lies behind it cannot be meant. */
  covers: boolean;
  /** Along the ray to the plane (mm). */
  t: number;
  /** The nearest cut edge within the tolerance, as a hit on the face it runs in. */
  edge: PickHit | null;
}

/** What the section shows under the pointer; null without one, or seen from behind. */
export function cutUnder(
  vp: ViewportImpl,
  ray: { origin: Vec3; dir: Vec3 },
  project: ProjectFn,
  x: number,
  y: number,
  tolerance: number,
): CutUnder | null {
  if (!vp.section?.caps) return null;
  syncCut(vp);
  const eq = vp.section.eq;
  const into = enterCut(eq, ray.origin, ray.dir);
  if (!into || !vp.cut) return null;
  let covers = false;
  let best: { part: CutPart; i: number; t: number; d: number } | null = null;
  const a = { x: 0, y: 0 };
  const b = { x: 0, y: 0 };
  for (const part of vp.cut.parts) {
    const s = part.segments;
    covers ||= insideContour(s, eq, into.at);
    for (let i = 0; i < part.triangles.length; i++) {
      const o = 6 * i;
      const n = (k: number) => s[o + k] as number;
      if (!project(n(0), n(1), n(2), a) || !project(n(3), n(4), n(5), b)) continue;
      const near = distPointSegment2D(x, y, a.x, a.y, b.x, b.y);
      if (near.d <= tolerance && (!best || near.d < best.d))
        best = { part, i, t: near.t, d: near.d };
    }
  }
  return { covers, t: into.t, edge: best && edgeHit(best.part, best.i, best.t, best.d) };
}

function edgeHit(part: CutPart, i: number, t: number, distancePx: number): PickHit | null {
  const { placed, segments: s } = part;
  const triangle = part.triangles[i] as number;
  const face = triFaceFor(placed.shape)[triangle];
  if (face === undefined || face >= placed.shape.buffers.faceRanges.length / 2) return null;
  const at = [0, 1, 2].map((k) => {
    const from = s[6 * i + k] as number;
    return from + ((s[6 * i + 3 + k] as number) - from) * t;
  }) as Vec3;
  const { normals, indices } = placed.shape.buffers;
  const v = 3 * (indices[3 * triangle] as number);
  const normal: Vec3 = [normals[v] as number, normals[v + 1] as number, normals[v + 2] as number];
  return hitOn(placed, 'face', face, transformPoint(placed.toLocal, at), distancePx, normal);
}
