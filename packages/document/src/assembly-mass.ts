// SPDX-License-Identifier: GPL-3.0-or-later
/** The mass and centre of mass of parts put together (M6 6.5). */

import type { Frame, Vec3 } from '@wren-cad/contracts';
import { framePoint } from './frames';

/** What one part weighs, in its own coordinates. */
export interface PartMass {
  /** mm³ */
  volume: number;
  /** mm² */
  area: number;
  /** kg; absent without a material. */
  mass?: number;
  centroid: Vec3;
}

/**
 * Parts at their places, added up; undefined when there are none. The centre is that of the mass.
 * While no part has one, it is that of the volume: the same place if all were of one material. A
 * part without a mass among others that have one adds its volume, but does not pull at the centre.
 */
export function addUpMass(
  parts: readonly { part: PartMass; frame: Frame }[],
): PartMass | undefined {
  if (parts.length === 0) return undefined;
  const weighed = parts.some(({ part }) => part.mass !== undefined);
  let [volume, area, mass, weight] = [0, 0, 0, 0];
  const sum: [number, number, number] = [0, 0, 0];
  for (const { part, frame } of parts) {
    volume += part.volume;
    area += part.area;
    mass += part.mass ?? 0;
    const w = weighed ? (part.mass ?? 0) : part.volume;
    weight += w;
    framePoint(frame, part.centroid).forEach((v, k) => {
      sum[k] = (sum[k] as number) + v * w;
    });
  }
  const centroid = weight > 0 ? (sum.map((v) => v / weight) as [number, number, number]) : sum;
  return { volume, area, centroid, ...(weighed ? { mass } : {}) };
}
