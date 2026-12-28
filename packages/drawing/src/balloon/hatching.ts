/**
 * Which hatching each component of an assembly has in its sections (ISO 128-50): parts that touch
 * differ, and one part looks the same in every view of the drawing.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Id } from '@wren-cad/contracts';
import { HATCH_VARIANTS } from '../sheet/hatch';
import type { DrawnComponent } from './place';

const TOUCH = 0.01;

const touching = (a: DrawnComponent['bounds'], b: DrawnComponent['bounds']): boolean =>
  [0, 1, 2].every(
    (k) =>
      (a.min[k] as number) <= (b.max[k] as number) + TOUCH &&
      (b.min[k] as number) <= (a.max[k] as number) + TOUCH,
  );

/**
 * The variant (`hatchVariant`) per component, by its path joined with `/`. `lists`: what each view
 * shows; parts that touch in any of them differ, as long as there are variants left.
 */
export function componentHatching(lists: Iterable<readonly DrawnComponent[]>): Map<string, number> {
  const neighbours = new Map<string, Set<string>>();
  for (const list of new Set(lists)) {
    const keys = list.map((c) => c.path.join('/'));
    for (const k of keys) if (!neighbours.has(k)) neighbours.set(k, new Set());
    list.forEach((a, i) => {
      for (let j = i + 1; j < list.length; j++) {
        if (!touching(a.bounds, (list[j] as DrawnComponent).bounds)) continue;
        neighbours.get(keys[i] as string)?.add(keys[j] as string);
        neighbours.get(keys[j] as string)?.add(keys[i] as string);
      }
    });
  }
  const out = new Map<string, number>();
  for (const [key, near] of neighbours) {
    const uses = Array.from({ length: HATCH_VARIANTS }, () => 0);
    for (const n of near) {
      const v = out.get(n);
      if (v !== undefined) uses[v] = (uses[v] as number) + 1;
    }
    out.set(key, uses.indexOf(Math.min(...uses)));
  }
  return out;
}

export const hatchOf = (variants: ReadonlyMap<string, number>, path: readonly Id[]): number =>
  variants.get(path.join('/')) ?? 0;
