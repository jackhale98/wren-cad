/**
 * "Normal to" (owner, 2026-12-26): turns the view until a flat face lies straight in front, as a
 * sketch does when it opens. In a sketch it goes back to the sketch's own plane.
 */

import type { PickHit } from '@wren-cad/contracts';
import type { FaceInfo } from '../model/faces';
import { frameFromNormal, toPlaneFrame } from '../model/frames';
import { resolvePick } from '../selection/pick';
import type { Workbench } from './workbench';

/** The flat face that was hit, in the space of what is open; null for anything else. */
export function flatFace(wb: Workbench, hit: PickHit | null | undefined): FaceInfo | null {
  if (hit?.kind !== 'face') return null;
  const f = wb.assembly ? wb.assembly.face(hit) : wb.face(hit.bodyId, hit.index);
  return f?.planar ? f : null;
}

/** The one selected face. */
export function selectedFace(wb: Workbench): PickHit | null {
  const { selection } = wb.ui.get();
  return selection.length === 1 ? (selection[0]?.hit ?? null) : null;
}

/** The face at a point of the view, whatever a tool is picking there. */
export function faceAt(
  wb: Workbench,
  g: { x: number; y: number; pointerType: 'mouse' | 'pen' | 'touch' },
): PickHit | null {
  const { pointerType } = g;
  return resolvePick(wb.pickAt(g.x, g.y, pointerType, ['face']), { pointerType }).best;
}

/** The face under a mouse that is over the view. */
export function faceUnderPointer(wb: Workbench): PickHit | null {
  const p = wb.lastPointer;
  if (!p || document.elementFromPoint(p.x, p.y) !== wb.canvas) return null;
  return faceAt(wb, { ...wb.local({ clientX: p.x, clientY: p.y }), pointerType: 'mouse' });
}

/** Turns to the face that was hit, or in a sketch to the sketch. */
export function lookNormal(wb: Workbench, hit: PickHit | null): void {
  const view = wb.viewport;
  if (!view) return;
  const { sketch } = wb.ui.get();
  if (sketch) {
    if (sketch.frame) view.lookAtPlane(sketch.frame, true);
    return;
  }
  const f = flatFace(wb, hit);
  if (!f) {
    wb.toast(
      wb.assembly ? 'Point at a flat face first.' : 'Select a flat face first, or point at one.',
    );
    return;
  }
  view.lookAtPlane(toPlaneFrame(frameFromNormal(f.centroid, f.normal)), true, {
    center: f.centroid,
    radius: f.radius,
  });
}
