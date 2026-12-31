/**
 * Where a new parts list goes: above the title block (ISO 7573) when that is free, else in a corner
 * of the frame that is; it never covers a view, a balloon, a note or another table.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Drawing, DrawingTable, TableAnchor, Vec2 } from '@wren-cad/contracts';
import { type Box2, boxOf } from '../annotation/geom';
import { type TableData, tableItems } from './compose';
import { boxesOverlap, primitiveBox, type SheetObstacles, shapeHitsBox } from './obstacles';

export interface TablePlace {
  position: Vec2;
  anchor: TableAnchor;
}

export function freeTablePlace(input: {
  drawing: Drawing;
  table: DrawingTable;
  data: TableData;
  sheet: SheetObstacles;
  /** Balloons, sheet mm. */
  circles: readonly { center: Vec2; radius: number }[];
}): TablePlace | null {
  const { sheet } = input;
  const { frame, titleBlock } = sheet;
  const places: TablePlace[] = [
    { position: [titleBlock.max[0], titleBlock.max[1]], anchor: 'bottomRight' },
    { position: [frame.max[0], frame.max[1]], anchor: 'topRight' },
    { position: [frame.min[0], frame.max[1]], anchor: 'topLeft' },
    { position: [frame.min[0], frame.min[1]], anchor: 'bottomLeft' },
  ];
  const balloons = input.circles.map(
    ({ center: [x, y], radius: r }): Box2 => ({ min: [x - r, y - r], max: [x + r, y + r] }),
  );
  for (const p of places) {
    const items = tableItems({ ...input.table, ...p }, input.data, input.drawing);
    const box = boxOf(
      items.flatMap((i) => {
        const b = primitiveBox(i);
        return b ? [b.min, b.max] : [];
      }),
    );
    if (!box) return p;
    const inside =
      box.min[0] >= frame.min[0] - 0.01 &&
      box.min[1] >= frame.min[1] - 0.01 &&
      box.max[0] <= frame.max[0] + 0.01 &&
      box.max[1] <= frame.max[1] + 0.01;
    // Lines of the table lie on the title block's edge and on the frame.
    const clear =
      sheet.obstacles.every((o) => !shapeHitsBox(o.shape, box, 0.05)) &&
      balloons.every((b) => !boxesOverlap(b, box));
    if (inside && clear) return p;
  }
  return null;
}
