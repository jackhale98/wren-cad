import type { SectionPlane } from '@wren-cad/contracts';
import {
  fract,
  materialColor,
  mix,
  screenCoordinate,
  screenDPR,
  smoothstep,
  uniform,
} from 'three/tsl';
import {
  AlwaysStencilFunc,
  BackSide,
  Color,
  DecrementWrapStencilOp,
  DoubleSide,
  FrontSide,
  IncrementWrapStencilOp,
  InstancedMesh,
  Mesh,
  MeshBasicNodeMaterial,
  NotEqualStencilFunc,
  PlaneGeometry,
  Quaternion,
  ReplaceStencilOp,
  type StencilOp,
  Vector3,
} from 'three/webgpu';
import { drawnIn, drawnOpacity, effectiveBodyColor } from './bodies';
import { cutChanged } from './cutView';
import type { Drawn } from './internal';
import { requestRender } from './renderLoop';
import { sectionEq, threePlane } from './section';
import { mixHex } from './sketchStyle';
import type { ViewportImpl } from './viewport';
import { boundsCenter } from './views';

export function setSection(vp: ViewportImpl, section: SectionPlane | null): void {
  if (vp.disposed) return;
  const eq = section ? sectionEq(section) : null;
  if (!section || !eq) {
    vp.section = null;
    vp.bodyRoot.enabled = false;
    vp.idRoot.enabled = false;
    for (const e of drawnIn(vp)) applyCapState(vp, e);
  } else {
    const tp = threePlane(eq);
    vp.sectionPlane.normal.set(tp.normal[0], tp.normal[1], tp.normal[2]);
    vp.sectionPlane.constant = tp.constant;
    vp.section = { eq, caps: section.caps !== false };
    vp.bodyRoot.enabled = true;
    vp.idRoot.enabled = true;
    for (const e of drawnIn(vp)) {
      if (vp.section.caps) ensureCap(vp, e);
      applyCapState(vp, e);
    }
    placeCaps(vp);
  }
  cutChanged(vp);
  vp.touchStats.sectionActive = vp.section !== null;
  vp.viewVersion++;
  requestRender(vp);
}

/**
 * The solid(s) of `object` with another material. All instances of a batch are counted together:
 * they do not overlap, so the count is still 1 inside a solid and 0 outside.
 */
function sameSolid(object: Mesh, material: MeshBasicNodeMaterial): Mesh {
  if (!(object instanceof InstancedMesh)) return new Mesh(object.geometry, material);
  const mesh = new InstancedMesh(object.geometry, material, object.count);
  mesh.instanceMatrix = object.instanceMatrix;
  return mesh;
}

/**
 * Caps are drawn one after the other (each counts in the stencil), after the bodies and their edges
 * (2 and 3) and before every overlay (5 and up): those write no depth, so a later cap would paint
 * over what lies in front of it.
 */
const CAP_ORDER = 3.5;
const CAP_STEP = 1e-6;

/** The hatch of a cut face, in CSS px across the screen: how far apart its lines are, and how wide. */
const HATCH_PX = [9, 9, 13] as const;
const HATCH_LINE_PX = 1.2;

/**
 * Slanted lines over the body's own colour, as a cut is drawn on paper. Neighbours get another slant
 * or spacing, so a shaft and the hub around it stay apart. The lines keep to the screen: they are
 * as dense near as far, and need nothing when the view zooms.
 */
function hatch(material: MeshBasicNodeMaterial, nth: number): Color {
  const ink = new Color();
  const slant = nth % 2 === 0 ? 1 : -1;
  const apart = HATCH_PX[nth % HATCH_PX.length] as number;
  const p = screenCoordinate.xy.div(screenDPR);
  const from = fract(p.x.add(p.y.mul(slant)).div(apart))
    .sub(0.5)
    .abs()
    .mul(apart);
  const line = smoothstep(HATCH_LINE_PX + 0.6, HATCH_LINE_PX - 0.6, from);
  material.colorNode = mix(materialColor, uniform(ink), line);
  return ink;
}

export function ensureCap(vp: ViewportImpl, e: Drawn): void {
  if (e.cap) return;
  const stencil = (m: MeshBasicNodeMaterial, op: StencilOp) => {
    m.colorWrite = false;
    m.depthWrite = false;
    m.depthTest = false;
    m.stencilWrite = true;
    m.stencilFunc = AlwaysStencilFunc;
    m.stencilFail = op;
    m.stencilZFail = op;
    m.stencilZPass = op;
  };
  // Count back faces up and front faces down (clipped geometry only): non-zero = inside solid.
  const backMat = new MeshBasicNodeMaterial({ side: BackSide });
  stencil(backMat, IncrementWrapStencilOp);
  const frontMat = new MeshBasicNodeMaterial({ side: FrontSide });
  stencil(frontMat, DecrementWrapStencilOp);
  // The cap: a plane quad drawn where the count is non-zero; it also resets the count to 0.
  const quadMat = new MeshBasicNodeMaterial({ side: DoubleSide });
  quadMat.stencilWrite = true;
  quadMat.stencilRef = 0;
  quadMat.stencilFunc = NotEqualStencilFunc;
  quadMat.stencilFail = ReplaceStencilOp;
  quadMat.stencilZFail = ReplaceStencilOp;
  quadMat.stencilZPass = ReplaceStencilOp;
  const nth = vp.capCounter++;
  const ink = hatch(quadMat, nth);
  const base = CAP_ORDER + 3 * CAP_STEP * nth;
  const back = sameSolid(e.object, backMat);
  const front = sameSolid(e.object, frontMat);
  const quad = new Mesh(new PlaneGeometry(1, 1), quadMat);
  for (const [m, order] of [
    [back, base],
    [front, base + CAP_STEP],
    [quad, base + 2 * CAP_STEP],
  ] as const) {
    m.frustumCulled = false;
    m.renderOrder = order;
  }
  e.group.add(back, front); // inside the clipping group: only the kept half is counted
  vp.scene.add(quad); // outside it: the cap lies exactly on the plane
  e.cap = { back, front, quad, backMat, frontMat, quadMat, ink };
}

export function applyCapState(vp: ViewportImpl, e: Drawn): void {
  const cap = e.cap;
  if (!cap) return;
  const on = vp.section?.caps === true && e.display.visible && drawnOpacity(vp, e) >= 1;
  cap.back.visible = on;
  cap.front.visible = on;
  cap.quad.visible = on;
  if (!on) return;
  const body = effectiveBodyColor(vp, e);
  cap.quadMat.color.set(mixHex(body, '#000000', 0.2));
  // Darker lines on a light part, lighter ones on a dark one.
  const { r, g, b } = new Color(body);
  const dark = 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.08;
  cap.ink.set(dark ? mixHex(body, '#ffffff', 0.35) : mixHex(body, '#000000', 0.5));
}

export function placeCaps(vp: ViewportImpl): void {
  const sec = vp.section;
  if (!sec) return;
  const c = boundsCenter(vp.sceneBounds);
  const n = sec.eq.n;
  const d = n[0] * c[0] + n[1] * c[1] + n[2] * c[2] - sec.eq.offset;
  const q = new Quaternion().setFromUnitVectors(
    new Vector3(0, 0, 1),
    new Vector3(n[0], n[1], n[2]),
  );
  const size = Math.max(vp.sceneRadius * 2.6, 1);
  for (const e of drawnIn(vp)) {
    if (!e.cap) continue;
    e.cap.quad.position.set(c[0] - n[0] * d, c[1] - n[1] * d, c[2] - n[2] * d);
    e.cap.quad.quaternion.copy(q);
    e.cap.quad.scale.set(size, size, 1);
  }
}

export function disposeCap(vp: ViewportImpl, e: Drawn): void {
  const cap = e.cap;
  if (!cap) return;
  e.group.remove(cap.back, cap.front);
  vp.scene.remove(cap.quad);
  cap.quad.geometry.dispose();
  cap.backMat.dispose();
  cap.frontMat.dispose();
  cap.quadMat.dispose();
  e.cap = null;
}
