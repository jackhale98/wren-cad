/**
 * Projected curves on the sheet.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Curve2, Vec2 } from '@wren-cad/contracts';
import type { Primitive } from '../annotation/display';
import { scale2 } from '../annotation/geom';
import { type SolvedView, viewToSheet } from './solve';

/** A projected 2D curve (view plane, part mm) on the sheet. */
export function curveToSheet(c: Curve2, v: SolvedView): Primitive {
  const pt = (p: Vec2) => viewToSheet(v, p);
  switch (c.kind) {
    case 'line':
      return { kind: 'line', a: pt(c.a), b: pt(c.b) };
    case 'arc':
      return {
        kind: 'arc',
        center: pt(c.center),
        radius: c.radius * v.scale,
        start: c.start,
        end: c.end,
      };
    case 'ellipse':
      return {
        kind: 'ellipse',
        center: pt(c.center),
        major: scale2(c.major, v.scale),
        ratio: c.ratio,
        start: c.start,
        end: c.end,
      };
    case 'bspline':
      return {
        kind: 'spline',
        degree: c.degree,
        poles: c.poles.map(pt),
        knots: c.knots,
        ...(c.weights ? { weights: c.weights } : {}),
      };
    case 'polyline':
      return { kind: 'polyline', points: c.points.map(pt) };
  }
}
