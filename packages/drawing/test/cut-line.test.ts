import type { Vec2 } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import { CUT_OVERRUN, cutPastOutline, cuttingPlaneItems } from '../src/sheet';
import { solveViews, viewOutline } from '../src/view';
import { drawing, evaluate, PART_BOUNDS } from './fixtures';

/** The front view (V1) of the fixture and its section (V4). */
function views() {
  const d = drawing();
  const m = solveViews({ drawing: d, bounds: PART_BOUNDS, evaluate });
  const [front, section] = [m.get('V1'), m.get('V4')];
  if (!front?.ok || !section?.ok) throw new Error('no views');
  return { d, front, section, o: viewOutline(front) };
}

describe('the cut line on the parent view', () => {
  it('stands out of the outline at both ends, along its own direction', () => {
    const { front, o } = views();
    const x = (o.min[0] + o.max[0]) / 2;
    const y = (o.min[1] + o.max[1]) / 2;
    const cut = cutPastOutline(
      [
        [x, y - 5],
        [x, y + 5],
      ],
      front,
    );
    expect(cut[0]).toEqual([x, o.min[1] - CUT_OVERRUN]);
    expect(cut[1]).toEqual([x, o.max[1] + CUT_OVERRUN]);
  });

  it('leaves an end alone that is out already, and the bends of a half section', () => {
    const { front, o } = views();
    const x = (o.min[0] + o.max[0]) / 2;
    const y = (o.min[1] + o.max[1]) / 2;
    const half: Vec2[] = [
      [x, o.min[1] - 20],
      [x, y],
      [x + 1, y],
    ];
    expect(cutPastOutline(half, front)).toEqual([half[0], half[1], [o.max[0] + CUT_OVERRUN, y]]);
  });

  it('keeps arrows and letters clear of the outline', () => {
    const { d, front, section, o } = views();
    const letters = cuttingPlaneItems(section, front, d).filter((i) => i.kind === 'text');
    expect(letters).toHaveLength(2);
    for (const l of letters) {
      if (l.kind !== 'text') continue;
      const inside =
        l.at[0] > o.min[0] && l.at[0] < o.max[0] && l.at[1] > o.min[1] && l.at[1] < o.max[1];
      expect(inside).toBe(false);
    }
  });
});
