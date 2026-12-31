/**
 * Ground helpers: a fading "infinite" grid (TSL node material, so it works on both WebGPU and
 * WebGL2 backends) and a soft contact shadow quad.
 */

import type { Vec3 } from '@wren-cad/contracts';
import {
  abs,
  cameraPosition,
  dot,
  float,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  normalize,
  positionWorld,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import {
  CanvasTexture,
  Color,
  DoubleSide,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  Vector2,
  Vector3,
} from 'three/webgpu';
import type { Palette } from './themes';
import { type Bounds, boundsCenter } from './views';
import { viewUniforms } from './viewUniforms';

/** The plane the grid lies in: what is right (`u`) and up (`v`) in it, and what it faces. */
export interface GridPlane {
  axis: 'x' | 'y' | 'z';
  u: Vec3;
  v: Vec3;
  normal: Vec3;
}

const GROUND: GridPlane = { axis: 'z', u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] };
const FRONT: GridPlane = { axis: 'y', u: [1, 0, 0], v: [0, 0, 1], normal: [0, -1, 0] };
const SIDE: GridPlane = { axis: 'x', u: [0, 1, 0], v: [0, 0, 1], normal: [1, 0, 0] };

/**
 * The plane whose grid a view shows. The ground, except looking straight at a front or side plane,
 * where the ground is edge-on and shows nothing: then the grid stands behind the model instead.
 * `back` points from the scene to the eye (unit).
 */
export function gridPlaneFor(back: Vec3): GridPlane {
  if (Math.abs(back[1]) > UPRIGHT) return FRONT;
  if (Math.abs(back[0]) > UPRIGHT) return SIDE;
  return GROUND;
}

/** cos 1.8°: `lookAtPlane` tips a level view by a thousandth, an orbit leaves this at once. */
const UPRIGHT = 0.9995;

/** Where the grid stands along its normal: just past the far side of the model. */
export function gridOffset(plane: GridPlane, bounds: Bounds, back: Vec3, gap: number): number {
  const i = plane.axis === 'x' ? 0 : plane.axis === 'y' ? 1 : 2;
  if (plane.axis === 'z') return bounds.min[2] - gap;
  return back[i] > 0 ? bounds.min[i] - gap : bounds.max[i] + gap;
}

export class Grid {
  readonly mesh: Mesh;
  private readonly material: MeshBasicNodeMaterial;
  private readonly cell = uniform(10);
  private readonly center = uniform(new Vector2());
  private readonly radius = uniform(100);
  private readonly minorColor = uniform(new Color());
  private readonly majorColor = uniform(new Color());
  private readonly axisXColor = uniform(new Color());
  private readonly axisYColor = uniform(new Color());
  private readonly u = uniform(new Vector3(1, 0, 0));
  private readonly v = uniform(new Vector3(0, 1, 0));
  private readonly normal = uniform(new Vector3(0, 0, 1));
  private palette: Palette | null = null;
  private plane: GridPlane = GROUND;
  private bounds: Bounds = { min: [0, 0, 0], max: [0, 0, 0] };
  private gap = 0;
  private back: Vec3 = [0, 0, 1];

  constructor() {
    const p = vec2(dot(positionWorld, this.u), dot(positionWorld, this.v));

    // Anti-aliased line coverage for a lattice with the given world-space pitch.
    const lattice = (pitch: ReturnType<typeof float>) => {
      const q = p.div(pitch);
      const w = fwidth(q);
      const d = abs(fract(q.sub(0.5)).sub(0.5)).div(w);
      const coverage = float(1).sub(min(min(d.x, d.y), 1));
      // Fade a lattice out when its lines get closer than a few pixels (avoids moire).
      const density = float(1).sub(smoothstep(0.12, 0.5, max(w.x, w.y)));
      return coverage.mul(density);
    };

    const minor = lattice(float(this.cell));
    const major = lattice(float(this.cell.mul(10)));

    const axis = (coord: typeof p.x) => {
      const w = fwidth(coord);
      return float(1).sub(min(abs(coord).div(w).mul(0.7), 1));
    };
    const axisX = axis(p.y); // the plane's right axis is the line v = 0
    const axisY = axis(p.x);

    let colour = mix(this.minorColor, this.majorColor, major);
    colour = mix(colour, this.axisXColor, axisX);
    colour = mix(colour, this.axisYColor, axisY);

    const lineAlpha = max(minor.mul(0.35), max(major.mul(0.75), max(axisX, axisY).mul(0.9)));
    const radial = float(1).sub(
      smoothstep(this.radius.mul(0.3), this.radius, length(p.sub(this.center))),
    );
    // Orthographic: the eye direction is the camera's back axis everywhere (ADR-098).
    const viewDir = mix(
      normalize(cameraPosition.sub(positionWorld)),
      viewUniforms.back,
      viewUniforms.ortho,
    );
    const grazing = smoothstep(0.015, 0.18, abs(dot(viewDir, this.normal)));

    this.material = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });
    this.material.colorNode = vec3(colour);
    this.material.opacityNode = lineAlpha.mul(radial).mul(grazing);

    this.mesh = new Mesh(new PlaneGeometry(2, 2), this.material);
    this.mesh.renderOrder = -2;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = true;
  }

  /** Lays the grid under (or, in a front or side view, behind) `bounds`, fading out at `radius`. */
  place(bounds: Bounds, gap: number, radius: number, cell: number): void {
    this.bounds = bounds;
    this.gap = gap;
    this.radius.value = radius;
    this.cell.value = cell;
    this.stand();
  }

  /** The view turned: stands the grid up behind the model where the ground would be edge-on. */
  face(back: Vec3): void {
    const plane = gridPlaneFor(back);
    if (plane === this.plane && (plane === GROUND || sameSide(plane, back, this.back))) return;
    this.plane = plane;
    this.back = back;
    this.stand();
    if (this.palette) this.setPalette(this.palette);
  }

  /** Millimetres between two lines, for the label beside the units. */
  get step(): number {
    return this.cell.value;
  }

  /** The axis the grid's plane is square to (tests). */
  get facing(): GridPlane['axis'] {
    return this.plane.axis;
  }

  private stand(): void {
    const { u, v, normal } = this.plane;
    const c = boundsCenter(this.bounds);
    const at = gridOffset(this.plane, this.bounds, this.back, this.gap);
    const r = this.radius.value;
    this.u.value.set(...u);
    this.v.value.set(...v);
    this.normal.value.set(...normal);
    this.center.value.set(dot3(c, u), dot3(c, v));
    const [x, y, z] = c;
    if (this.plane.axis === 'x') this.mesh.position.set(at, y, z);
    else if (this.plane.axis === 'y') this.mesh.position.set(x, at, z);
    else this.mesh.position.set(x, y, at);
    this.mesh.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(...normal));
    this.mesh.scale.set(r, r, 1);
  }

  setPalette(p: Palette): void {
    this.palette = p;
    this.minorColor.value.set(p.grid);
    this.majorColor.value.set(p.gridMajor);
    const colour = { x: p.axisX, y: p.axisY, z: p.axisZ };
    this.axisXColor.value.set(this.plane.axis === 'x' ? colour.y : colour.x);
    this.axisYColor.value.set(this.plane.axis === 'z' ? colour.y : colour.z);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Both views see the plane from the same side, so the grid is on the right side of the model. */
function sameSide(plane: GridPlane, a: Vec3, b: Vec3): boolean {
  return dot3(a, plane.normal) > 0 === dot3(b, plane.normal) > 0;
}

/** Fraction of the canvas covered by the shadow caster rectangle (the rest is blur falloff). */
const SHADOW_CORE = 0.6;

function makeShadowTexture(): CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const core = size * SHADOW_CORE;
    const off = size * 4;
    ctx.shadowColor = 'rgba(0,0,0,1)';
    ctx.shadowBlur = size * 0.09;
    ctx.shadowOffsetX = off;
    ctx.fillStyle = '#000';
    ctx.fillRect((size - core) / 2 - off, (size - core) / 2, core, core);
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export class ContactShadow {
  readonly mesh: Mesh;
  private readonly material: MeshBasicNodeMaterial;
  private readonly texture: CanvasTexture;

  constructor() {
    this.texture = makeShadowTexture();
    this.material = new MeshBasicNodeMaterial({
      map: this.texture,
      color: 0x000000,
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new Mesh(new PlaneGeometry(1, 1), this.material);
    this.mesh.renderOrder = -1;
    this.mesh.frustumCulled = false;
  }

  /** Footprint (width x depth) centred at (cx, cy) on the plane z. */
  place(cx: number, cy: number, z: number, width: number, depth: number): void {
    this.mesh.position.set(cx, cy, z);
    this.mesh.scale.set(width / SHADOW_CORE, depth / SHADOW_CORE, 1);
  }

  setPalette(p: Palette): void {
    this.material.opacity = p.shadow;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
