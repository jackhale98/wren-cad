/**
 * The size over rounded corners. A straight edge between two rounded corners is shorter than the
 * part: its own length is rarely the size wanted. The Dimension tool then offers both, by name: the
 * edge, and the overall size from the outermost point of one corner to that of the other.
 */

import type { ProjectedCurve, Vec2 } from '@wren-cad/contracts';
import { straight } from '@wren-cad/drawing';
import { formatLength } from '@wren-cad/drawing/annotation';
import type { Built } from './pipeline';
import { type EdgePick, type HintAction, pathKey } from './state';

const NEAR = 1e-3;
const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < NEAR;

function arcEnds(c: ProjectedCurve): [Vec2, Vec2] | null {
  const k = c.curve;
  if (k.kind === 'arc') {
    if (k.end - k.start > 2 * Math.PI - 1e-6) return null;
    const at = (t: number): Vec2 => [
      k.center[0] + k.radius * Math.cos(t),
      k.center[1] + k.radius * Math.sin(t),
    ];
    return [at(k.start), at(k.end)];
  }
  if (k.kind === 'polyline' && k.points.length > 2)
    return [k.points[0] as Vec2, k.points[k.points.length - 1] as Vec2];
  return null;
}

export interface Corners {
  /** The corner arcs, the one at the lower end of the axis first (it is measured from its `min`). */
  arcs: [string, string];
  axis: 'x' | 'y';
  /** The edge's own length and the size over both corners, mm. */
  length: number;
  overall: number;
}

/** The two rounded corners a straight, level or upright edge runs between; null when it does not. */
export function cornersOf(b: Built, pick: EdgePick): Corners | null {
  if (pick.shape !== 'line' || pick.ref === 'face' || !pick.geom || !('a' in pick.geom))
    return null;
  const { a, b: z } = pick.geom;
  const d: Vec2 = [z[0] - a[0], z[1] - a[1]];
  const axis = Math.abs(d[1]) < 1e-6 ? 'x' : Math.abs(d[0]) < 1e-6 ? 'y' : null;
  if (!axis) return null;
  const [k, across] = axis === 'x' ? ([0, 1] as const) : ([1, 0] as const);
  const out = Math.sign(d[k]);
  const curves = (b.projections.get(pick.viewId)?.curves ?? []).filter(
    (x) => pathKey(x.path) === pathKey(pick.path),
  );
  // Where the side ends: other edges may go on in line with this one (a housing standing on it).
  const farthest = (from: Vec2, way: number): Vec2 => {
    let end = from;
    for (let i = 0; i < curves.length; i++) {
      const next = curves.flatMap(({ curve: c, role }) => {
        const s = role === 'visible' ? straight(c) : null;
        const to = s && (near(s[0], end) ? s[1] : near(s[1], end) ? s[0] : null);
        return to && Math.abs(to[across] - end[across]) < NEAR && (to[k] - end[k]) * way > NEAR
          ? [to]
          : [];
      })[0];
      if (!next) break;
      end = next;
    }
    return end;
  };
  // The corner there: its arc goes on past the end, away from the edge.
  const corner = (from: Vec2, way: number) => {
    const end = farthest(from, way);
    for (const c of curves) {
      const ends = c.name && c.role === 'visible' ? arcEnds(c) : null;
      const other = ends && (near(ends[0], end) ? ends[1] : near(ends[1], end) ? ends[0] : null);
      if (other && (other[k] - end[k]) * way > NEAR)
        return { name: c.name as string, past: (other[k] - from[k]) * way };
    }
    return null;
  };
  const first = corner(a, -out);
  const second = corner(z, out);
  if (!first || !second) return null;
  const length = Math.abs(d[k]);
  return {
    arcs: out > 0 ? [first.name, second.name] : [second.name, first.name],
    axis,
    length,
    overall: length + first.past + second.past,
  };
}

/** What the prompt offers for an edge between two rounded corners. */
export function cornerActions(b: Built, pick: EdgePick): HintAction[] {
  const c = cornersOf(b, pick);
  if (!c) return [];
  const text = (v: number) => formatLength(v, b.drawing.style.numbers);
  return [
    { id: 'overall', label: `Overall ${text(c.overall)}` },
    { id: 'length', label: `Edge only ${text(c.length)}` },
  ];
}
