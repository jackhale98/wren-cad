// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The frame a mate connector takes from the geometry it names (M6, ADR-108 and ADR-110): the origin,
 * the z axis (a face's outward normal, an axis, an edge's direction) and an x axis that fixes the
 * rotation about it. x depends on z alone, by the rule sketches on faces use, so neither a resized
 * face nor another parametrisation of it turns a fastened part.
 */

import type { ConnectorGeometry, Frame, RefPoint, Vec3 } from '@wren-cad/contracts';

/** Within this of ±Z a direction counts as vertical, and x follows the world's X axis. */
const VERTICAL = 0.9999;

const unit = (v: Vec3): Vec3 | null => {
  const l = Math.hypot(...v);
  // No −0, so that equal directions are equal frames.
  return l > 1e-12 && Number.isFinite(l) ? (v.map((n) => n / l + 0) as Vec3) : null;
};

/** Right-handed frame at `origin` with this z; null for a direction without a length. */
export function frameAlong(origin: Vec3, direction: Vec3): Frame | null {
  const z = unit(direction);
  if (!z) return null;
  const across: Vec3 =
    Math.abs(z[2]) > VERTICAL
      ? [1 - z[0] * z[0], -z[0] * z[1], -z[0] * z[2]] // X, square to z
      : [-z[1], z[0], 0]; // Z × z: level
  const x = unit(across);
  return x && { origin, z, x };
}

const between = (a: Vec3, b: Vec3): Vec3 => a.map((v, i) => (v + (b[i] as number)) / 2) as Vec3;

/** Where the connector's origin is, and its z; null when the geometry has no such point. */
function place(g: ConnectorGeometry, at: RefPoint): [Vec3, Vec3] | null {
  // Extreme points depend on a direction, which only a dimension has.
  if (at === 'min' || at === 'max') return null;
  const whole = at === 'self' || at === 'center' || at === 'axis';
  switch (g.kind) {
    case 'plane':
      return whole ? [g.origin, g.normal] : null;
    case 'axis': {
      const [t0, t1] = g.extent;
      const t = at === 'start' ? t0 : at === 'end' ? t1 : (t0 + t1) / 2;
      return [g.origin.map((v, i) => v + t * (g.direction[i] as number)) as Vec3, g.direction];
    }
    case 'circle':
      return whole ? [g.center, g.normal] : null;
    case 'line': {
      const direction = g.b.map((v, i) => v - (g.a[i] as number)) as Vec3;
      const origin = at === 'start' ? g.a : at === 'end' ? g.b : between(g.a, g.b);
      return [origin, direction];
    }
    case 'sphere':
      return whole ? [g.center, [0, 0, 1]] : null;
    case 'point':
      return at === 'self' ? [g.at, [0, 0, 1]] : null;
  }
}

/**
 * The frame of a connector on `g`, in part coordinates. Without `at`: a planar face's centroid, the
 * middle of a cylinder's axis, a circular edge's centre, a straight edge's middle, a sphere's
 * centre, the vertex. Null when `g` has no such point: the mate then needs attention, and is never
 * moved to another point.
 */
export function connectorFrame(g: ConnectorGeometry, at: RefPoint = 'self'): Frame | null {
  const p = place(g, at);
  return p && frameAlong(p[0], p[1]);
}
