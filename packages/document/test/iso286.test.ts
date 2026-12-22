import { describe, expect, it } from 'vitest';
import { fitClassChoices, fitDeviations, itMicrometres, rangeMean } from '../src/drawing';

/**
 * ISO 286 values against the standard's own numbers over every size step (µm).
 *
 * The numbers are written out, not computed, so the test does not repeat the code's formulas. They
 * were compared with IS 919 (Part 1):1993, identical to ISO 286-1:1988: tables 1 and 5 (IT grades),
 * 2 (shafts) and 3 (holes). Results stay flagged `provisional` until checked against the current
 * edition (ADR-090, D9).
 */
const MAIN = [3, 6, 10, 18, 30, 50, 80, 120, 180, 250, 315, 400, 500];
const FINE = [
  3, 6, 10, 14, 18, 24, 30, 40, 50, 65, 80, 100, 120, 140, 160, 180, 200, 225, 250, 280, 315, 355,
  400, 450, 500,
];

/** Standard tolerance grades by main step; `0` is IT01. */
const IT: Record<number, number[]> = {
  0: [0.3, 0.4, 0.4, 0.5, 0.6, 0.6, 0.8, 1, 1.2, 2, 2.5, 3, 4],
  1: [0.8, 1, 1, 1.2, 1.5, 1.5, 2, 2.5, 3.5, 4.5, 6, 7, 8],
  2: [1.2, 1.5, 1.5, 2, 2.5, 2.5, 3, 4, 5, 7, 8, 9, 10],
  3: [2, 2.5, 2.5, 3, 4, 4, 5, 6, 8, 10, 12, 13, 15],
  4: [3, 4, 4, 5, 6, 7, 8, 10, 12, 14, 16, 18, 20],
  5: [4, 5, 6, 8, 9, 11, 13, 15, 18, 20, 23, 25, 27],
  6: [6, 8, 9, 11, 13, 16, 19, 22, 25, 29, 32, 36, 40],
  7: [10, 12, 15, 18, 21, 25, 30, 35, 40, 46, 52, 57, 63],
  8: [14, 18, 22, 27, 33, 39, 46, 54, 63, 72, 81, 89, 97],
  9: [25, 30, 36, 43, 52, 62, 74, 87, 100, 115, 130, 140, 155],
  10: [40, 48, 58, 70, 84, 100, 120, 140, 160, 185, 210, 230, 250],
  11: [60, 75, 90, 110, 130, 160, 190, 220, 250, 290, 320, 360, 400],
  12: [100, 120, 150, 180, 210, 250, 300, 350, 400, 460, 520, 570, 630],
  13: [140, 180, 220, 270, 330, 390, 460, 540, 630, 720, 810, 890, 970],
  14: [250, 300, 360, 430, 520, 620, 740, 870, 1000, 1150, 1300, 1400, 1550],
  15: [400, 480, 580, 700, 840, 1000, 1200, 1400, 1600, 1850, 2100, 2300, 2500],
  16: [600, 750, 900, 1100, 1300, 1600, 1900, 2200, 2500, 2900, 3200, 3600, 4000],
  17: [1000, 1200, 1500, 1800, 2100, 2500, 3000, 3500, 4000, 4600, 5200, 5700, 6300],
  18: [1400, 1800, 2200, 2700, 3300, 3900, 4600, 5400, 6300, 7200, 8100, 8900, 9700],
};

/** Shaft fundamental deviations (magnitude) by main step: `es` for d to g, `ei` for k to n. */
const SHAFT_MAIN: Record<string, number[]> = {
  d: [20, 30, 40, 50, 65, 80, 100, 120, 145, 170, 190, 210, 230],
  e: [14, 20, 25, 32, 40, 50, 60, 72, 85, 100, 110, 125, 135],
  f: [6, 10, 13, 16, 20, 25, 30, 36, 43, 50, 56, 62, 68],
  g: [2, 4, 5, 6, 7, 9, 10, 12, 14, 15, 17, 18, 20],
  k: [0, 1, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4, 5],
  m: [2, 4, 6, 7, 8, 9, 11, 13, 15, 17, 20, 21, 23],
  n: [4, 8, 10, 12, 15, 17, 20, 23, 27, 31, 34, 37, 40],
};

/** Shaft fundamental deviations (magnitude) by intermediate step; null: none, or not supported. */
const SHAFT_FINE: Record<string, (number | null)[]> = {
  a: [
    270, 270, 280, 290, 290, 300, 300, 310, 320, 340, 360, 380, 410, 460, 520, 580, 660, 740, 820,
    920, 1050, 1200, 1350, 1500, 1650,
  ],
  b: [
    140, 140, 150, 150, 150, 160, 160, 170, 180, 190, 200, 220, 240, 260, 280, 310, 340, 380, 420,
    480, 540, 600, 680, 760, 840,
  ],
  s: [
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    53,
    59,
    71,
    79,
    92,
    100,
    108,
    122,
    130,
    140,
    158,
    170,
    190,
    208,
    232,
    252,
  ],
  t: [
    null,
    null,
    null,
    null,
    null,
    null,
    41,
    48,
    54,
    66,
    75,
    91,
    104,
    122,
    134,
    146,
    166,
    180,
    196,
    218,
    240,
    268,
    294,
    330,
    360,
  ],
  u: [
    18, 23, 28, 33, 33, 41, 48, 60, 70, 87, 102, 124, 144, 170, 190, 210, 236, 258, 284, 315, 350,
    390, 435, 490, 540,
  ],
  v: [
    null,
    null,
    null,
    null,
    39,
    47,
    55,
    68,
    81,
    102,
    120,
    146,
    172,
    202,
    228,
    252,
    284,
    310,
    340,
    385,
    425,
    475,
    530,
    595,
    660,
  ],
  x: [
    20, 28, 34, 40, 45, 54, 64, 80, 97, 122, 146, 178, 210, 248, 280, 310, 350, 385, 425, 475, 525,
    590, 660, 740, 820,
  ],
  y: [
    null,
    null,
    null,
    null,
    null,
    63,
    75,
    94,
    114,
    144,
    174,
    214,
    254,
    300,
    340,
    380,
    425,
    470,
    520,
    580,
    650,
    730,
    820,
    920,
    1000,
  ],
  z: [
    26, 35, 42, 50, 60, 73, 88, 112, 136, 172, 210, 258, 310, 365, 415, 465, 520, 575, 640, 710,
    790, 900, 1000, 1100, 1250,
  ],
  za: [
    32, 42, 52, 64, 77, 98, 118, 148, 180, 226, 274, 335, 400, 470, 535, 600, 670, 740, 820, 920,
    1000, 1150, 1300, 1450, 1600,
  ],
  zb: [
    40, 50, 67, 90, 108, 136, 160, 200, 242, 300, 360, 445, 525, 620, 700, 780, 880, 960, 1050,
    1200, 1300, 1500, 1650, 1850, 2100,
  ],
  zc: [
    60, 80, 97, 130, 150, 188, 218, 274, 325, 405, 480, 585, 690, 800, 900, 1000, 1150, 1250, 1350,
    1550, 1700, 1900, 2100, 2400, 2600,
  ],
};

/** Upper deviations ES of common hole classes by main step. */
const HOLE_ES: Record<string, number[]> = {
  K6: [0, 2, 2, 2, 2, 3, 4, 4, 4, 5, 5, 7, 8],
  K7: [0, 3, 5, 6, 6, 7, 9, 10, 12, 13, 16, 17, 18],
  K8: [0, 5, 6, 8, 10, 12, 14, 16, 20, 22, 25, 28, 29],
  M6: [-2, -1, -3, -4, -4, -4, -5, -6, -8, -8, -9, -10, -10],
  M7: [-2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  M8: [-2, 2, 1, 2, 4, 5, 5, 6, 8, 9, 9, 11, 11],
  N6: [-4, -5, -7, -9, -11, -12, -14, -16, -20, -22, -25, -26, -27],
  N7: [-4, -4, -4, -5, -7, -8, -9, -10, -12, -14, -14, -16, -17],
  N8: [-4, -2, -3, -3, -3, -3, -4, -4, -4, -5, -5, -5, -6],
  N9: [-4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  N11: [-4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};

const um = (cls: string, size: number): [number, number] | string => {
  const r = fitDeviations(cls, size);
  if (!r.ok) return r.reason;
  expect(r.provisional).toBe(true);
  return [Math.round(r.upper * 1e4) / 10, Math.round(r.lower * 1e4) / 10];
};
/** Sizes inside a step: just above its lower limit, and on its upper limit. */
const inside = (steps: number[], k: number): number[] => [
  (k === 0 ? 1 : (steps[k - 1] as number)) + 0.01,
  steps[k] as number,
];
const plus0 = (x: number) => x + 0;

describe('ISO 286 against the standard’s values', () => {
  it('every IT grade in every size step', () => {
    for (const [g, row] of Object.entries(IT))
      MAIN.forEach((u, k) => {
        const got = itMicrometres(Number(g), rangeMean(u) as number);
        expect(got, `IT${g} up to ${u} mm`).toBe(row[k]);
      });
  });

  it('shaft deviations d to n in every main step', () => {
    for (const [letter, row] of Object.entries(SHAFT_MAIN))
      MAIN.forEach((_, k) => {
        for (const size of inside(MAIN, k)) {
          const it6 = IT[6]?.[k] as number;
          const fd = row[k] as number;
          const want = 'defg'.includes(letter) ? [-fd, -fd - it6] : [fd + it6, fd];
          expect(um(`${letter}6`, size), `${letter}6 at ${size}`).toEqual(want);
        }
      });
  });

  it('shaft deviations a, b and s to zc in every intermediate step', () => {
    for (const [letter, row] of Object.entries(SHAFT_FINE))
      FINE.forEach((u, k) => {
        const it7 = IT[7]?.[MAIN.findIndex((m) => u <= m)] as number;
        for (const size of inside(FINE, k)) {
          const fd = row[k];
          const got = um(`${letter}7`, size);
          if (fd === null || fd === undefined)
            expect(got, `${letter} at ${size}`).toBeTypeOf('string');
          else
            expect(got, `${letter}7 at ${size}`).toEqual(
              letter === 'a' || letter === 'b' ? [-fd, -fd - it7] : [fd + it7, fd],
            );
        }
      });
  });

  it('H, JS and the K, M, N hole classes with their exceptions in every step', () => {
    MAIN.forEach((_, k) => {
      for (const size of inside(MAIN, k)) {
        for (const g of [6, 7, 8, 9, 11]) {
          const t = IT[g]?.[k] as number;
          expect(um(`H${g}`, size)).toEqual([t, 0]);
          expect(um(`h${g}`, size)).toEqual([0, -t]);
          expect(um(`JS${g}`, size)).toEqual([t / 2, -t / 2]);
        }
        for (const [cls, row] of Object.entries(HOLE_ES)) {
          const t = IT[Number(cls.slice(1))]?.[k] as number;
          const es = row[k] as number;
          expect(um(cls, size), `${cls} at ${size}`).toEqual([plus0(es), es - t]);
        }
      }
    });
  });

  it('the keyway, press and interference fits the audit found wrong', () => {
    expect(um('N9', 8)).toEqual([0, -36]);
    expect(um('P9', 8)).toBeTypeOf('string');
    expect(um('u6', 240)).toEqual([313, 284]);
    expect(um('K7', 2)).toEqual([0, -10]);
    expect(um('H9', 200)).toEqual([115, 0]);
    expect(um('d9', 20)).toEqual([-65, -117]);
    expect(um('S7', 60)).toEqual([-42, -72]);
    expect(um('U7', 20)).toEqual([-33, -54]);
    expect(um('A11', 45)).toEqual([480, 320]);
  });

  it('ef and fg, which the standard gives up to 10 mm', () => {
    for (const [size, ef, fg] of [
      [3, 10, 4],
      [6, 14, 6],
      [10, 18, 8],
    ] as const) {
      const t = IT[6]?.[MAIN.indexOf(size)] as number;
      expect(um('ef6', size)).toEqual([-ef, -ef - t]);
      expect(um('FG6', size)).toEqual([fg + t, fg]);
    }
  });

  it('IT14 to IT18, and N above IT8, are not for sizes up to 1 mm', () => {
    for (const cls of ['h14', 'H18', 'js14', 'N9']) {
      expect(fitDeviations(cls, 1).ok, cls).toBe(false);
      expect(fitDeviations(cls, 1.1).ok, cls).toBe(true);
    }
    for (const cls of ['h13', 'N8', 'n9']) expect(fitDeviations(cls, 1).ok, cls).toBe(true);
  });

  it('refuses a class that has no value at the size, and the picker does not offer it', () => {
    for (const [cls, size] of [
      ['t6', 20],
      ['v6', 10],
      ['y6', 18],
      ['K9', 20],
      ['ef6', 12],
      ['FG7', 10.5],
      ['a11', 1],
      ['B11', 0.8],
    ] as const)
      expect(um(cls, size), `${cls} at ${size}`).toBeTypeOf('string');
    const k = fitClassChoices('hole', 20).find((c) => c.letter === 'K');
    expect(Math.max(...(k?.grades ?? []))).toBe(8);
    expect(fitClassChoices('shaft', 20).map((c) => c.letter)).not.toContain('t');
  });
});
