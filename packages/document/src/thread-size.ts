// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Which thread fits a cylindrical face. A shank carries the thread's major diameter; a bore is made
 * with the tap drill. So the side the material is on decides: Ø5 is an M5 shank, but an M6 bore.
 */

import type { HoleSizeRow, HoleStandard } from '@wren-cad/contracts';
import type { Cylinder } from './cylinder';
import { HOLE_TABLES } from './hole-tables';

/** The diameter a thread of this size needs on that side: the major diameter, or the tap drill. */
export function threadBlank(row: HoleSizeRow, external: boolean): number {
  return external ? row.nominal : row.tap.drill;
}

/** Whether the cylinder is the right blank for the size (5 % off at most). */
export function threadFits(row: HoleSizeRow, c: Cylinder): boolean {
  const want = threadBlank(row, c.external);
  return Math.abs(c.diameter - want) <= 0.05 * want;
}

/** The size of the standard that fits the cylinder best, or undefined when none does. */
export function threadFor(standard: HoleStandard, c: Cylinder): HoleSizeRow | undefined {
  const off = (r: HoleSizeRow) => Math.abs(c.diameter - threadBlank(r, c.external));
  const best = [...HOLE_TABLES[standard].rows].sort((a, b) => off(a) - off(b))[0];
  return best && threadFits(best, c) ? best : undefined;
}
