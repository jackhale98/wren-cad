/**
 * Pure edits of a section's cut line (PLAN §2.4 P1: half and offset sections). The cut is
 * a list of points in the parent's view plane (part mm); each segment is a cutting plane
 * perpendicular to the parent, so two points are a full section, an L-shaped line is a half
 * section, and a jogged line is an offset one. No document access: tested in isolation.
 */

import type { AnchoredPoint, Vec2 } from '@wren-cad/contracts';

const free = (at: Vec2): AnchoredPoint => ({ kind: 'free', at });
const round = (n: number) => Math.round(n * 1000) / 1000;

/** Where the vertices are, in the parent's view plane; `null` for one that cannot be found. */
export type Positions = readonly (Vec2 | null)[];

const placed = (cut: readonly AnchoredPoint[], positions?: Positions): (Vec2 | null)[] =>
  cut.map((p, i) => (p.kind === 'free' ? p.at : (positions?.[i] ?? null)));

/** A point at `to`, following what `p` (now at `from`) follows. */
const like = (p: AnchoredPoint, from: Vec2, to: Vec2): AnchoredPoint => {
  if (p.kind === 'free') return free([round(to[0]), round(to[1])]);
  const o = p.offset ?? [0, 0];
  return { ...p, offset: [o[0] + to[0] - from[0], o[1] + to[1] - from[1]] };
};

/**
 * The vertex moved to `to`. One that follows a hole and moves along the view's x or y only
 * (`from`: where it is now) still follows it; moved both ways it becomes a free point.
 */
export function moveVertex(
  cut: readonly AnchoredPoint[],
  index: number,
  to: Vec2,
  from?: Vec2 | null,
): AnchoredPoint[] {
  return cut.map((p, i) => {
    if (i !== index) return p;
    const straight = from && [0, 1].some((k) => Math.abs((to[k] ?? 0) - (from[k] ?? 0)) < 1e-6);
    return straight ? like(p, from, to) : free([round(to[0]), round(to[1])]);
  });
}

/** A vertex in the middle of the longest segment, so the line can be bent there. */
export function addVertex(cut: readonly AnchoredPoint[], positions?: Positions): AnchoredPoint[] {
  const at = placed(cut, positions);
  let best = -1;
  let bestLen = -1;
  for (let i = 0; i + 1 < cut.length; i++) {
    const a = at[i];
    const b = at[i + 1];
    if (!a || !b) continue;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > bestLen) {
      best = i;
      bestLen = l;
    }
  }
  if (best < 0) return [...cut];
  const a = at[best] as Vec2;
  const b = at[best + 1] as Vec2;
  const out = [...cut];
  const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  out.splice(best + 1, 0, like(cut[best] as AnchoredPoint, a, mid));
  return out;
}

/** The vertex removed; a cut line keeps at least two points. */
export function removeVertex(cut: readonly AnchoredPoint[], index: number): AnchoredPoint[] {
  return cut.length <= 2 ? [...cut] : cut.filter((_, i) => i !== index);
}

/** A plain two-point cut: its ends, its middle and the unit vector to the side it looks to. */
function straight(
  cut: readonly AnchoredPoint[],
  look: 'left' | 'right',
  positions?: Positions,
): { a: Vec2; b: Vec2; mid: Vec2; to: Vec2; length: number } | null {
  if (cut.length !== 2) return null;
  const [a, b] = placed(cut, positions);
  if (!a || !b) return null;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length < 1e-9) return null;
  const s = (look === 'left' ? 1 : -1) / length;
  return {
    a,
    b,
    mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
    to: [-(b[1] - a[1]) * s, (b[0] - a[0]) * s],
    length,
  };
}

/**
 * A straight cut turned into a half section: in to the middle, then a right angle out to the side
 * the viewer looks to, as far as the half the line has gone. `null` unless it is a plain
 * two-point cut whose ends are known.
 */
export function toHalfSection(
  cut: readonly AnchoredPoint[],
  look: 'left' | 'right',
  positions?: Positions,
): AnchoredPoint[] | null {
  const s = straight(cut, look, positions);
  if (!s) return null;
  const first = cut[0] as AnchoredPoint;
  const half = s.length / 2;
  const out: Vec2 = [s.mid[0] + s.to[0] * half, s.mid[1] + s.to[1] * half];
  return [s.a, s.mid, out].map((p) => like(first, s.a, p));
}

/**
 * A straight cut turned into an offset section: along to the middle, a jog across, then on in a
 * parallel plane a quarter of the cut's length away. `null` unless it is a plain two-point cut.
 */
export function toOffsetSection(
  cut: readonly AnchoredPoint[],
  look: 'left' | 'right',
  positions?: Positions,
): AnchoredPoint[] | null {
  const s = straight(cut, look, positions);
  if (!s) return null;
  const [first, last] = cut as [AnchoredPoint, AnchoredPoint];
  const o: Vec2 = [(s.to[0] * s.length) / 4, (s.to[1] * s.length) / 4];
  return [
    like(first, s.a, s.a),
    like(first, s.a, s.mid),
    like(first, s.a, [s.mid[0] + o[0], s.mid[1] + o[1]]),
    like(last, s.b, [s.b[0] + o[0], s.b[1] + o[1]]),
  ];
}

/** What a cut line is, in a word: full (straight), half (L-shaped), offset (one jog) or stepped. */
export function cutKind(
  cut: readonly AnchoredPoint[],
  positions?: Positions,
): 'full' | 'half' | 'offset' | 'stepped' {
  if (cut.length <= 2) return 'full';
  if (cut.length === 3) {
    const [a, m, b] = placed(cut, positions);
    if (a && m && b) {
      const u: Vec2 = [m[0] - a[0], m[1] - a[1]];
      const v: Vec2 = [b[0] - m[0], b[1] - m[1]];
      if (Math.abs(u[0] * v[0] + u[1] * v[1]) < 1e-6 * Math.hypot(...u) * Math.hypot(...v))
        return 'half';
    }
  }
  return cut.length === 4 ? 'offset' : 'stepped';
}
