import type { Drawing, DrawingPartsList } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { freeTablePlace, sheetObstacles } from '../src/sheet';
import { solveViews } from '../src/view';
import { drawing, evaluate, PART_BOUNDS } from './fixtures';

/** Review finding 55: a parts list never covers balloons or views. */

const d: Drawing = { ...drawing({}, []), notes: [] };
const table: DrawingPartsList = {
  id: 'T',
  sheetId: 'S1',
  kind: 'partsList',
  position: [0, 0],
  anchor: 'bottomRight',
  columns: ['item', 'name'],
};
const data = {
  header: ['Item', 'Name'],
  rows: [
    ['1', 'Pillow block'],
    ['2', 'Shaft'],
  ],
};
const sheet = (from = d) =>
  sheetObstacles({
    drawing: from,
    sheetId: 'S1',
    views: solveViews({ drawing: from, bounds: PART_BOUNDS, evaluate }),
  });

describe('a new parts list', () => {
  const own = sheet();
  const [x, y] = own.titleBlock.max;

  it('goes above the title block', () => {
    expect(freeTablePlace({ drawing: d, table, data, sheet: own, circles: [] })).toEqual({
      position: [x, y],
      anchor: 'bottomRight',
    });
  });
  it('goes to a free corner when a balloon is there', () => {
    const circles = [{ center: [x - 8, y + 8] as [number, number], radius: 5 }];
    expect(freeTablePlace({ drawing: d, table, data, sheet: own, circles })?.anchor).toBe(
      'topRight',
    );
  });
  it('keeps clear of notes, and says so when no corner is free', () => {
    const note = {
      id: 'n',
      sheetId: 'S1',
      position: [x - 40, y + 14] as [number, number],
      text: 'Torque 20 Nm',
    };
    const noted = { ...d, notes: [note] };
    const on = sheet(noted);
    expect(freeTablePlace({ drawing: noted, table, data, sheet: on, circles: [] })?.anchor).toBe(
      'topRight',
    );
    const all = { center: [x / 2, y] as [number, number], radius: 1000 };
    expect(freeTablePlace({ drawing: d, table, data, sheet: own, circles: [all] })).toBeNull();
  });
});
