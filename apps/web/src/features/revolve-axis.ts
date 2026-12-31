/**
 * What a new revolve turns around when nothing was picked yet (review finding 44): the centre line
 * drawn in the profile's sketch, or the origin axis the profile lies along. Only where the drawing
 * says so; otherwise null, and the axis is asked for. Shown and changeable like any picked axis.
 */

import type { EntityRef, Id, RegenResult, SketchFeature, Vec2 } from '@wren-cad/contracts';
import { indexEntities, sampleEntity } from '@wren-cad/sketch';

/** Sketch directions of the origin planes, by the axes of the model. */
const ALONG: Record<string, { x: string; y: string }> = {
  'origin:XY': { x: 'origin:X', y: 'origin:Y' },
  'origin:XZ': { x: 'origin:X', y: 'origin:Z' },
  'origin:YZ': { x: 'origin:Y', y: 'origin:Z' },
};

/** A straight line through two points of the sketch. */
type Line = readonly [Vec2, Vec2];

/** Curves of a region by its name: `S…:region(L1,L2#0|C1)`. */
const curvesOf = (region: string): Id[] =>
  (/region\((.*)\)/.exec(region)?.[1] ?? '')
    .split(/[,|]/)
    .map((c) => c.replace(/#\d+$/, ''))
    .filter(Boolean);

/**
 * How much of the profile lies on a line, in mm; null when the profile is on both sides of it: a
 * body turned around such a line would go through itself.
 */
function contact(profile: readonly Vec2[][], [a, b]: Line): number | null {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]];
  const l = Math.hypot(d[0], d[1]);
  if (l < 1e-9) return null;
  const off = (p: Vec2) => ((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]) / l;
  let [low, high, on] = [0, 0, 0];
  for (const curve of profile) {
    const at = curve.map(off);
    low = Math.min(low, ...at);
    high = Math.max(high, ...at);
    for (let i = 1; i < curve.length; i++) {
      const [p, q] = [curve[i - 1] as Vec2, curve[i] as Vec2];
      if (Math.abs(at[i - 1] as number) < 1e-6 && Math.abs(at[i] as number) < 1e-6)
        on += Math.hypot(q[0] - p[0], q[1] - p[1]);
    }
  }
  return low < -1e-6 && high > 1e-6 ? null : on;
}

/** The one the profile lies along the most; null when none stands out. */
function best<T>(lines: readonly { is: T; on: number }[]): T | null {
  const [first, second] = [...lines].sort((a, b) => b.on - a.on);
  if (!first) return null;
  if (!second) return first.is;
  return first.on > second.on + 1e-6 ? first.is : null;
}

export function revolveAxis(
  sketch: SketchFeature,
  regions: readonly string[],
): { line: Id } | { origin: EntityRef } | null {
  const index = indexEntities(sketch.entities);
  const profile = [...new Set(regions.flatMap(curvesOf))].flatMap((id) => {
    const e = index.get(id);
    return e ? [sampleEntity(index, e, { chordTolerance: 0.1 })] : [];
  });
  if (profile.length === 0) return null;
  const at = (id: Id): Vec2 => {
    const p = index.get(id);
    return p?.kind === 'point' ? [p.x, p.y] : [0, 0];
  };
  const centre = sketch.entities.flatMap((e) => {
    if (e.kind !== 'line' || !e.construction) return [];
    const on = contact(profile, [at(e.start), at(e.end)]);
    return on === null ? [] : [{ is: e.id, on }];
  });
  if (centre.length > 0) {
    const line = best(centre);
    return line === null ? null : { line };
  }
  const plane = ALONG[sketch.on.name];
  if (!plane) return null;
  const axes = [
    { is: plane.x, on: contact(profile, [at(''), [1, 0]]) },
    { is: plane.y, on: contact(profile, [at(''), [0, 1]]) },
  ].flatMap((a) => (a.on !== null && a.on > 0 ? [{ is: a.is, on: a.on }] : []));
  const name = best(axes);
  return name === null ? null : { origin: { name, kind: 'edge' } };
}

/** The only region that no feature uses yet, when there is just that one to choose. */
export function onlyRegion(
  sketches: RegenResult['sketches'],
  used: (sketch: Id) => boolean,
): { sketch: Id; index: number; name: string } | null {
  const free = sketches
    .filter((s) => !used(s.featureId))
    .flatMap((s) => s.regions.map((r, index) => ({ sketch: s.featureId, index, name: r.name })));
  return free.length === 1 ? (free[0] ?? null) : null;
}
