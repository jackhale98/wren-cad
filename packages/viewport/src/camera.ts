import type { CameraChange, StandardView, Vec2, Vec3 } from '@wren-cad/contracts';
import CameraControls from 'camera-controls';
import { Vector3 } from 'three/webgpu';
import { bodyBoundsList, sceneIsEmpty } from './bodies';
import { compareBounds } from './compare';
import { rayAt, syncCameraMatrices } from './picking';
import { lookAtPlanePose, type PlaneFrame, planeScreenAxes, rayToPlane } from './plane';
import { getCameraState } from './probes';
import { fitDistanceFor, fitInsetFrameFor, inFrontOfEye, insetPanFor } from './projection';
import { requestRender } from './renderLoop';
import type { FitOptions } from './types';
import { type CubeHit, ViewCube } from './viewcube';
import type { ViewportImpl } from './viewport';
import {
  type Bounds,
  boundsCenter,
  boundsRadius,
  cameraPositionFor,
  type FrameInsets,
  NO_FRAME_INSETS,
  unionBounds,
  VIEW_DIRECTIONS,
} from './views';

export function fitAll(vp: ViewportImpl, animate = true, options: FitOptions = {}): void {
  let bounds: Bounds | undefined;
  if (options.includeOverlay && vp.compare) {
    const ob = compareBounds(vp.compare.overlay);
    if (ob) bounds = unionBounds([...bodyBoundsList(vp), ob]) ?? undefined;
  }
  fitTo(vp, currentDirection(vp), animate, true, bounds);
}

/**
 * The first body arrived: frame it, unless the camera has been anywhere since the viewport opened.
 * Someone who has turned to a sketch plane or zoomed in wants to see the preview from there, and
 * the last body leaving and coming back (an undo, a rebuild) is no reason to move at all.
 */
export function fitFirst(vp: ViewportImpl): void {
  const home = vp.homePose;
  vp.homePose = null;
  if (!home) return;
  const { position, target } = getCameraState(vp);
  const moved = Math.hypot(
    ...position.map((v, i) => v - (home.position[i] as number)),
    ...target.map((v, i) => v - (home.target[i] as number)),
  );
  if (moved <= home.distance * 1e-4) fitAll(vp, false);
}

export function setView(vp: ViewportImpl, view: StandardView, animate = true): void {
  fitTo(vp, VIEW_DIRECTIONS[view], animate);
}

export function setViewDirection(vp: ViewportImpl, dir: Vec3, animate = true): void {
  fitTo(vp, dir, animate);
}

export function setReducedMotion(vp: ViewportImpl, reduced: boolean): void {
  vp.reducedMotion = reduced;
  configureControls(vp);
}

export function screenToPlane(
  vp: ViewportImpl,
  x: number,
  y: number,
  plane: PlaneFrame,
): Vec2 | null {
  const ray = rayAt(vp, x, y);
  return rayToPlane(ray.origin, ray.dir, plane)?.local ?? null;
}

export function worldToScreen(
  vp: ViewportImpl,
  point: Vec3,
): { x: number; y: number; visible: boolean } {
  syncCameraMatrices(vp);
  const v = new Vector3(point[0], point[1], point[2]).project(vp.camera);
  const w = vp.canvas.clientWidth;
  const h = vp.canvas.clientHeight;
  const eye = new Vector3(point[0], point[1], point[2]).applyMatrix4(vp.camera.matrixWorldInverse);
  return {
    x: (v.x * 0.5 + 0.5) * w,
    y: (1 - (v.y * 0.5 + 0.5)) * h,
    // Orthographic: in front of the near plane (which may be behind the camera) and inside far.
    visible: inFrontOfEye(vp, eye.z) && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1,
  };
}

/**
 * Puts the camera where it is heading, before a new gesture takes over from there. Not only while
 * `controls.active`: that ends within `restThreshold` (0.01) of the goal, and the camera eases on
 * for some frames after it.
 */
export function landCamera(vp: ViewportImpl): void {
  const pos = vp.controls.getPosition(new Vector3(), true);
  const tgt = vp.controls.getTarget(new Vector3(), true);
  void vp.controls.setLookAt(pos.x, pos.y, pos.z, tgt.x, tgt.y, tgt.z, false);
  vp.controls.update(0);
}

/** Where `lookAtPlane` turns to and how far from it, with a face to centre in the free area. */
function focusOn(
  vp: ViewportImpl,
  plane: PlaneFrame,
  focus: { center: Vec3; radius: number },
): { target: Vec3; distance: number } {
  const [x, y, z] = focus.center;
  const ins = vp.frameInsets;
  const w = vp.canvas.clientWidth;
  const h = vp.canvas.clientHeight;
  const radius = Math.max(focus.radius, 1e-6);
  const fits =
    w > 0 && h > 0 ? fitInsetFrameFor(vp, radius, w, h, ins).distance : fitDistanceFor(vp, radius);
  // As large on screen as it is now, unless not all of it would show. An orthographic view has one
  // scale for everything, which follows the distance to its target.
  const seen = vp.camera.orthographic ? vp.controls.getTarget(new Vector3()) : new Vector3(x, y, z);
  const now = vp.controls.getPosition(new Vector3()).distanceTo(seen);
  const distance = Math.max(now, fits);
  const pan = insetPanFor(vp, NO_FRAME_INSETS, ins, h, distance);
  const { right, up } = planeScreenAxes(plane);
  const at = (k: 0 | 1 | 2) => focus.center[k] + right[k] * pan.right + up[k] * pan.up;
  return { target: [at(0), at(1), at(2)], distance };
}

export function lookAtPlane(
  vp: ViewportImpl,
  plane: PlaneFrame,
  animate = true,
  focus?: { center: Vec3; radius: number },
): void {
  const target = vp.controls.getTarget(new Vector3());
  const pos = vp.controls.getPosition(new Vector3());
  const to = focus
    ? focusOn(vp, plane, focus)
    : {
        target: [target.x, target.y, target.z] as Vec3,
        distance: Math.max(pos.distanceTo(target), vp.sceneRadius * 0.2),
      };
  const pose = lookAtPlanePose(plane, to.target, to.distance);
  const rolled = resetRoll(vp);
  const transition = animate && !vp.reducedMotion && !rolled;
  vp.cameraAwake = true;
  void vp.controls.setLookAt(
    pose.position[0],
    pose.position[1],
    pose.position[2],
    pose.target[0],
    pose.target[1],
    pose.target[2],
    transition,
  );
  if (!transition) vp.controls.update(0);
  requestRender(vp);
}

export function createViewCube(vp: ViewportImpl): void {
  const host = vp.canvas.parentElement ?? document.body;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  const touch =
    typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches === true;
  vp.cube = new ViewCube({
    host,
    colors: vp.ui,
    touch,
    onSelect: (hit: CubeHit) => vp.setViewDirection(hit.dir, true),
  });
  vp.cube.place(vp.canvas, vp.frameInsets);
}

export function configureControls(vp: ViewportImpl): void {
  const c = vp.controls;
  const A = CameraControls.ACTION;
  // M3.5 (ADR-046): camera-controls only handles the wheel and two/three-finger touch. Every
  // mouse button (and one-finger / pen orbit) is driven by NavigationMachine in this file, so
  // the pivot is picked at the cursor, left drag never navigates and a drag follows the
  // pointer 1:1.
  c.mouseButtons.left = A.NONE;
  c.mouseButtons.right = A.NONE;
  c.mouseButtons.middle = A.NONE;
  // The wheel is ours (`onWheel`): zoom toward the surface under the cursor, one ratio per
  // notch. camera-controls' own wheel dolly scales the distance to its *target* and eases with
  // `draggingSmoothTime`, which is 0 here, so it jumped and crawled near the target.
  c.mouseButtons.wheel = A.NONE;
  c.touches.one = A.NONE;
  c.touches.two = A.TOUCH_DOLLY_TRUCK;
  c.touches.three = A.TOUCH_TRUCK;
  c.dollyToCursor = true;
  c.dollySpeed = vp.navigation.invertZoom ? -1 : 1;
  // Programmatic moves (fit, setView, lookAtPlane, wheel) ease; dragging never does.
  c.smoothTime = vp.reducedMotion ? 0 : 0.18;
  c.draggingSmoothTime = 0;
}

export function zoomTo(vp: ViewportImpl, point: Vec3, radius: number, animate = true): void {
  const distance = fitDistanceFor(vp, Math.max(radius, 1e-6) * 2, 1);
  const pos = cameraPositionFor(point, currentDirection(vp), distance);
  const transition = animate && !vp.reducedMotion;
  vp.cameraAwake = true;
  void vp.controls.setLookAt(pos[0], pos[1], pos[2], point[0], point[1], point[2], transition);
  if (!transition) vp.controls.update(0);
  requestRender(vp);
}

export function getRoll(vp: ViewportImpl): number {
  const t = vp.controls.getTarget(new Vector3());
  const f = vp.controls.getPosition(new Vector3()).sub(t).negate().normalize();
  const z = new Vector3(0, 0, 1);
  const zp = z.addScaledVector(f, -f.dot(z));
  if (zp.lengthSq() < 1e-8) return 0;
  zp.normalize();
  const up = vp.camera.up.clone().addScaledVector(f, -f.dot(vp.camera.up)).normalize();
  return Math.atan2(new Vector3().crossVectors(zp, up).dot(f), zp.dot(up));
}

/** Two-finger twist: roll the camera around its view axis. */
export function applyRoll(vp: ViewportImpl, delta: number): void {
  const t = vp.controls.getTarget(new Vector3());
  const axis = vp.controls.getPosition(new Vector3()).sub(t).negate().normalize();
  vp.camera.up.applyAxisAngle(axis, -delta).normalize();
  vp.controls.applyCameraUp();
  requestRender(vp);
}

/** Back to world +Z up. Returns true when the camera was rolled (the caller then cuts, not tweens). */
export function resetRoll(vp: ViewportImpl): boolean {
  const up = vp.camera.up;
  if (up.x === 0 && up.y === 0 && up.z === 1) return false;
  up.set(0, 0, 1);
  vp.controls.updateCameraUp();
  return true;
}

export function emitCamera(vp: ViewportImpl): void {
  const moving = vp.isCameraMoving();
  if (
    vp.cameraListeners.size > 0 &&
    (vp.cameraChangedSinceEmit || moving !== vp.lastEmittedMoving)
  ) {
    const p = vp.camera.position;
    const t = vp.controls.getTarget(new Vector3());
    const change: CameraChange = {
      position: [p.x, p.y, p.z],
      target: [t.x, t.y, t.z],
      moving,
    };
    for (const l of [...vp.cameraListeners]) l(change);
  }
  vp.cameraChangedSinceEmit = false;
  vp.lastEmittedMoving = moving;
}

export function currentDirection(vp: ViewportImpl): Readonly<[number, number, number]> {
  const p = vp.controls.getPosition(new Vector3());
  const t = vp.controls.getTarget(new Vector3());
  const d = p.sub(t);
  if (d.lengthSq() < 1e-12) return VIEW_DIRECTIONS.iso;
  return [d.x, d.y, d.z];
}

export function fitTo(
  vp: ViewportImpl,
  direction: Readonly<[number, number, number]>,
  animate: boolean,
  keepRoll = false,
  bounds?: Bounds,
): void {
  let target = boundsCenter(bounds ?? vp.sceneBounds);
  const radius = bounds ? boundsRadius(bounds) : vp.sceneRadius;
  const ins = vp.frameInsets;
  const w = vp.canvas.clientWidth;
  const h = vp.canvas.clientHeight;
  let distance: number;
  if (w > 0 && h > 0 && (ins.top || ins.right || ins.bottom || ins.left)) {
    const f = fitInsetFrameFor(vp, radius, w, h, ins);
    distance = f.distance;
    // Camera axes for this direction (and the current roll): right = f x up, up = right x f.
    const len = Math.hypot(direction[0], direction[1], direction[2]) || 1;
    const fwd = new Vector3(-direction[0] / len, -direction[1] / len, -direction[2] / len);
    const right = new Vector3().crossVectors(fwd, vp.camera.up);
    if (right.lengthSq() < 1e-12) right.set(1, 0, 0);
    right.normalize();
    const up = new Vector3().crossVectors(right, fwd).normalize();
    target = [
      target[0] + right.x * f.shiftRight + up.x * f.shiftUp,
      target[1] + right.y * f.shiftRight + up.y * f.shiftUp,
      target[2] + right.z * f.shiftRight + up.z * f.shiftUp,
    ];
  } else {
    distance = fitDistanceFor(vp, radius);
  }
  const pos = cameraPositionFor(target, direction, distance);
  // Standard views are level: undo any twist-roll (cut, since a tween would swing through it).
  const rolled = !keepRoll && resetRoll(vp);
  const transition = animate && !vp.reducedMotion && !rolled;
  // setLookAt is synchronous when transition is false (smoothing is bypassed via a jump).
  vp.cameraAwake = true;
  void vp.controls.setLookAt(pos[0], pos[1], pos[2], target[0], target[1], target[2], transition);
  if (!transition) vp.controls.update(0);
  requestRender(vp);
}

/**
 * The insets changed (bottom sheet opened, collapsed, resized): truck the camera so what the user
 * was looking at stays centred in the free area. Zoom (distance) and orientation are unchanged; it
 * snaps, since the sheet is moving itself. Nothing happens before the first fit has a body.
 */
export function keepInView(vp: ViewportImpl, prev: FrameInsets, next: FrameInsets): void {
  const h = vp.canvas.clientHeight;
  if (sceneIsEmpty(vp) || h <= 0 || vp.canvas.clientWidth <= 0) return;
  if (
    prev.top === next.top &&
    prev.right === next.right &&
    prev.bottom === next.bottom &&
    prev.left === next.left
  ) {
    return;
  }
  const target = vp.controls.getTarget(new Vector3());
  const pos = vp.controls.getPosition(new Vector3());
  const fwd = target.clone().sub(pos);
  const distance = fwd.length();
  if (distance < 1e-9) return;
  fwd.divideScalar(distance);
  const right = new Vector3().crossVectors(fwd, vp.camera.up);
  if (right.lengthSq() < 1e-12) return;
  right.normalize();
  const up = new Vector3().crossVectors(right, fwd).normalize();
  const pan = insetPanFor(vp, prev, next, h, distance);
  const d = right.multiplyScalar(pan.right).addScaledVector(up, pan.up);
  vp.cameraAwake = true;
  void vp.controls.setLookAt(
    pos.x + d.x,
    pos.y + d.y,
    pos.z + d.z,
    target.x + d.x,
    target.y + d.y,
    target.z + d.z,
    false,
  );
  vp.controls.update(0);
  requestRender(vp);
}
