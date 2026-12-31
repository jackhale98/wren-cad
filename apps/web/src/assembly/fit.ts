/**
 * Which way round a component goes on a round edge, shaft or hole (finding 52 of the engineer's
 * review). Edges have no outside, but their parts do: the head of a screw does not go into the
 * plate, so its shank goes into the hole. Both ways are tried, and the one in which the two
 * components are inside each other is not taken; when neither is, `easiestFit` turns it the least.
 *
 * It looks along lines beside the axis, near the picked places, with the meshes that are shown.
 */

import type { ConnectorGeometry, Frame, MeshBuffers } from '@wren-cad/contracts';
import { composeFrames, IDENTITY_FRAME, invertFrame, mateTarget } from '@wren-cad/document';

/** Bodies of a component, and where they are in the frame of the picked place. */
export interface Placed {
  mesh: MeshBuffers;
  frame: Frame;
}

export interface FitSide {
  bodies: readonly Placed[];
  geometry: ConnectorGeometry;
}

const AROUND = 12;
/** Off the round numbers, where meshes have their edges and corners. */
const OFF = 0.1234;
/** Of the space looked at: less than this is the coarseness of the meshes. */
const SLIGHT = 0.02;

const radiusOf = (g: ConnectorGeometry): number | undefined =>
  g.kind === 'circle' || g.kind === 'axis' ? g.radius : undefined;
const halfLength = (g: ConnectorGeometry): number =>
  g.kind === 'axis' ? (g.extent[1] - g.extent[0]) / 2 : 0;

/** Where a line parallel to z at each point goes through the bodies, as [from, to] pairs. */
function columns(
  bodies: readonly Placed[],
  points: readonly (readonly [number, number])[],
): [number, number][][] {
  const hits: number[][] = points.map(() => []);
  const out: [number, number][][] = points.map(() => []);
  const reach = Math.max(...points.map(([x, y]) => Math.hypot(x, y)));
  for (const { mesh, frame } of bodies) {
    const { origin: o, x, z } = frame;
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    const { positions: p, indices } = mesh;
    const at = new Float64Array(p.length);
    for (let i = 0; i < p.length; i += 3) {
      const [u, v, w] = [p[i] as number, p[i + 1] as number, p[i + 2] as number];
      for (let k = 0; k < 3; k++) {
        at[i + k] =
          (o[k] as number) + u * (x[k] as number) + v * (y[k] as number) + w * (z[k] as number);
      }
    }
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => 3 * (indices[t + k] as number)) as [
        number,
        number,
        number,
      ];
      const [ax, ay, bx, by] = [at[a], at[a + 1], at[b], at[b + 1]] as number[] as [
        number,
        number,
        number,
        number,
      ];
      const [cx, cy] = [at[c] as number, at[c + 1] as number];
      if (Math.min(ax, bx, cx) > reach || Math.max(ax, bx, cx) < -reach) continue;
      if (Math.min(ay, by, cy) > reach || Math.max(ay, by, cy) < -reach) continue;
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(area) < 1e-12) continue; // seen from its edge
      points.forEach(([px, py], n) => {
        const wb = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / area;
        const wc = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / area;
        const wa = 1 - wb - wc;
        if (wa < 0 || wb < 0 || wc < 0) return;
        const height =
          wa * (at[a + 2] as number) + wb * (at[b + 2] as number) + wc * (at[c + 2] as number);
        hits[n]?.push(height);
      });
    }
    // In and out by turns; a line that met an edge of the mesh has one too many and says nothing.
    hits.forEach((list, n) => {
      list.sort((m, k) => m - k);
      if (list.length % 2 === 0) {
        for (let i = 0; i < list.length; i += 2) {
          out[n]?.push([list[i] as number, list[i + 1] as number]);
        }
      }
      list.length = 0;
    });
  }
  return out;
}

/** How much of two sets of intervals is in both, within ± `reach`. */
function shared(a: [number, number][], b: [number, number][], reach: number): number {
  let sum = 0;
  for (const [a0, a1] of a) {
    for (const [b0, b1] of b) {
      sum += Math.max(0, Math.min(a1, b1, reach) - Math.max(a0, b0, -reach));
    }
  }
  return sum;
}

/**
 * The side `a` has to be on so that it is not inside `b`; undefined when both sides would do, or
 * nothing round was picked. `turns`: the quarter turns each side would come with.
 */
export function freeSide(
  a: FitSide,
  b: FitSide,
  turns: Record<'flipped' | 'straight', number>,
): boolean | undefined {
  const known = [radiusOf(a.geometry), radiusOf(b.geometry)].filter((r) => r !== undefined);
  if (known.length === 0) return undefined;
  const [small, large] = [Math.min(...known), Math.max(...known)];
  const reach = Math.max(1.5 * large, halfLength(a.geometry), halfLength(b.geometry));
  const rings = [0.5 * small, ...(large > 1.05 * small ? [(small + large) / 2] : []), 1.2 * large];
  const points = rings.flatMap((r) =>
    Array.from({ length: AROUND }, (_, k) => {
      const angle = OFF + (2 * Math.PI * k) / AROUND;
      return [r * Math.cos(angle), r * Math.sin(angle)] as const;
    }),
  );
  const there = columns(b.bodies, points);
  const inside = (flip: boolean) => {
    const quarter = Math.PI / 2;
    const angle = (flip ? turns.flipped : turns.straight) * quarter;
    const moved = mateTarget(IDENTITY_FRAME, { distance: 0, angle, flip });
    const here = columns(
      a.bodies.map((p) => ({ ...p, frame: composeFrames(moved, p.frame) })),
      points,
    );
    // A line farther out stands for more of the space.
    return points.reduce(
      (sum, p, n) => sum + Math.hypot(...p) * shared(here[n] ?? [], there[n] ?? [], reach),
      0,
    );
  };
  const space = points.reduce((sum, p) => sum + Math.hypot(...p) * 2 * reach, 0);
  const [flipped, straight] = [inside(true) / space, inside(false) / space];
  return Math.abs(flipped - straight) > SLIGHT ? flipped < straight : undefined;
}

/** A body where it is, in the frame of a picked place. */
export const inFrameOf = (place: Frame, mesh: MeshBuffers, frame: Frame): Placed => ({
  mesh,
  frame: composeFrames(invertFrame(place), frame),
});
