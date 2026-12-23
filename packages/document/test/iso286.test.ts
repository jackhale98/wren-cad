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
  p: [6, 12, 15, 18, 22, 26, 32, 37, 43, 50, 56, 62, 68],
};

/** Shaft fundamental deviations (magnitude) by intermediate step; null: none. */
const SHAFT_FINE: Record<string, (number | null)[]> = {
  a: [
    270, 270, 280, 290, 290, 300, 300, 310, 320, 340, 360, 380, 410, 460, 520, 580, 660, 740, 820,
    920, 1050, 1200, 1350, 1500, 1650,
  ],
  b: [
    140, 140, 150, 150, 150, 160, 160, 170, 180, 190, 200, 220, 240, 260, 280, 310, 340, 380, 420,
    480, 540, 600, 680, 760, 840,
  ],
  c: [
    60, 70, 80, 95, 95, 110, 110, 120, 130, 140, 150, 170, 180, 200, 210, 230, 240, 260, 280, 300,
    330, 360, 400, 440, 480,
  ],
  r: [
    10, 15, 19, 23, 23, 28, 28, 34, 34, 41, 43, 51, 54, 63, 65, 68, 77, 80, 84, 94, 98, 108, 114,
    126, 132,
  ],
  s: [
    14, 19, 23, 28, 28, 35, 35, 43, 43, 53, 59, 71, 79, 92, 100, 108, 122, 130, 140, 158, 170, 190,
    208, 232, 252,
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

/** `j` (ei) and `J` (ES) by grade and main step; a grade that is not here does not exist. */
const J_EI: Record<number, number[]> = {
  5: [-2, -2, -2, -3, -4, -5, -7, -9, -11, -13, -16, -18, -20],
  6: [-2, -2, -2, -3, -4, -5, -7, -9, -11, -13, -16, -18, -20],
  7: [-4, -4, -5, -6, -8, -10, -12, -15, -18, -21, -26, -28, -32],
  8: [-6],
};
const J_ES: Record<number, number[]> = {
  6: [2, 5, 5, 6, 8, 10, 13, 16, 18, 22, 25, 29, 33],
  7: [4, 6, 8, 10, 12, 14, 18, 22, 26, 30, 36, 39, 43],
  8: [6, 10, 12, 15, 20, 24, 28, 34, 41, 47, 55, 60, 66],
};

/** Table 3's Δ for holes P to ZC by grade and main step (none up to 3 mm). */
const DELTA: Record<number, number[]> = {
  3: [0, 1, 1, 1, 1.5, 1.5, 2, 2, 3, 3, 4, 4, 5],
  4: [0, 1.5, 1.5, 2, 2, 3, 3, 4, 4, 4, 4, 5, 5],
  5: [0, 1, 2, 3, 3, 4, 5, 5, 6, 6, 7, 7, 7],
  6: [0, 3, 3, 3, 4, 5, 6, 7, 7, 9, 9, 11, 13],
  7: [0, 4, 6, 7, 8, 9, 11, 13, 15, 17, 20, 21, 23],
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

  it('shaft deviations d to n, and p, in every main step', () => {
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

  it('shaft deviations a to c and r to zc in every intermediate step', () => {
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
              'abc'.includes(letter) ? [-fd, -fd - it7] : [fd + it7, fd],
            );
        }
      });
  });

  it('j and J have their own values, in their own grades only', () => {
    MAIN.forEach((_, k) => {
      for (const size of inside(MAIN, k))
        for (let g = 1; g <= 18; g++) {
          const t = IT[g]?.[k] as number;
          const ei = J_EI[g]?.[k];
          const es = J_ES[g]?.[k];
          if (ei === undefined) expect(um(`j${g}`, size), `j${g} at ${size}`).toBeTypeOf('string');
          else expect(um(`j${g}`, size), `j${g} at ${size}`).toEqual([ei + t, ei]);
          if (es === undefined) expect(um(`J${g}`, size), `J${g} at ${size}`).toBeTypeOf('string');
          else expect(um(`J${g}`, size), `J${g} at ${size}`).toEqual([es, es - t]);
        }
    });
  });

  it('holes C and P to ZC mirror the shaft, with Δ up to IT7', () => {
    for (const letter of ['c', 'p', 'r', 's', 'u', 'x', 'z', 'zc'])
      FINE.forEach((u, i) => {
        const k = MAIN.findIndex((m) => u <= m);
        const fd = (SHAFT_FINE[letter]?.[i] ?? SHAFT_MAIN[letter]?.[k]) as number;
        for (const size of inside(FINE, i))
          for (const g of [3, 4, 5, 6, 7, 8, 9, 10, 11]) {
            const t = IT[g]?.[k] as number;
            const es = -fd + (DELTA[g]?.[k] ?? 0);
            expect(um(`${letter.toUpperCase()}${g}`, size), `${letter}${g} at ${size}`).toEqual(
              letter === 'c' ? [fd + t, fd] : [es, expect.closeTo(es - t, 6)],
            );
          }
      });
  });

  it('the usual fits of these classes, as the tables of limits print them', () => {
    expect(um('c11', 20)).toEqual([-110, -240]);
    expect(um('C11', 20)).toEqual([240, 110]);
    expect(um('j6', 20)).toEqual([9, -4]);
    expect(um('J7', 20)).toEqual([12, -9]);
    expect(um('p6', 20)).toEqual([35, 22]);
    expect(um('P7', 20)).toEqual([-14, -35]);
    expect(um('r6', 20)).toEqual([41, 28]);
    expect(um('R7', 20)).toEqual([-20, -41]);
    expect(um('s6', 20)).toEqual([48, 35]);
    expect(um('S7', 20)).toEqual([-27, -48]);
    // The standard's own example (table 3, note 3).
    expect(um('S6', 20)).toEqual([-31, -44]);
    const letters = (side: 'hole' | 'shaft', size: number) =>
      fitClassChoices(side, size).map((c) => c.letter);
    expect(letters('hole', 20)).toEqual(expect.arrayContaining(['C', 'J', 'P', 'R', 'S']));
    expect(letters('shaft', 8)).toEqual(expect.arrayContaining(['c', 'cd', 'j', 'p', 'r', 's']));
    expect(fitClassChoices('shaft', 20).find((c) => c.letter === 'j')?.grades).toEqual([5, 6, 7]);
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
    expect(um('P9', 8)).toEqual([-15, -51]);
    expect(um('u6', 240)).toEqual([313, 284]);
    expect(um('K7', 2)).toEqual([0, -10]);
    expect(um('H9', 200)).toEqual([115, 0]);
    expect(um('d9', 20)).toEqual([-65, -117]);
    expect(um('S7', 60)).toEqual([-42, -72]);
    expect(um('U7', 20)).toEqual([-33, -54]);
    expect(um('A11', 45)).toEqual([480, 320]);
  });

  it('cd, ef and fg, which the standard gives up to 10 mm', () => {
    for (const [size, cd, ef, fg] of [
      [3, 34, 10, 4],
      [6, 46, 14, 6],
      [10, 56, 18, 8],
    ] as const) {
      const t = IT[6]?.[MAIN.indexOf(size)] as number;
      expect(um('cd6', size)).toEqual([-cd, -cd - t]);
      expect(um('CD6', size)).toEqual([cd + t, cd]);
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
      ['cd6', 12],
      ['j8', 5],
      ['j9', 20],
      ['P1', 20],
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
