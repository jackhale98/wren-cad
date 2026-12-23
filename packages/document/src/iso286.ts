// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ISO 286 fit classes (M4, ADR-090): parsing and deviations.
 *
 * Deviations are computed from the closed formulas of ISO 286-1 (standard tolerance unit
 * `i = 0.45 ∛D + 0.001 D`, fundamental deviation formulas per letter) over the standard's main and
 * intermediate size steps. Where the standard's value is not the rounded formula, the value is
 * listed (`IT_ROUNDED`, `FD_ROUNDED`), so a result is the standard's value and not one step off it.
 * The deviations without a usable closed formula are listed whole (`FD_LISTED`, `J_SHAFT`, `J_HOLE`).
 * **Provisional (secondary sources):** the owner decided (ADR-090, D9) to build from public sources
 * first and re-verify once the standards are bought, so every result carries `provisional: true`.
 * Checked against tables 1, 2, 3 and 5 of IS 919 (Part 1):1993, the openly published edition
 * identical to ISO 286-1:1988.
 * A size or grade at which a letter does not exist is reported as unsupported; callers then show the
 * symbol without deviations. Nothing is ever guessed.
 *
 * Units: input diameter in mm; deviations are returned in mm (signed, relative to the nominal).
 */

export { HOLE_FIT_RE, isHoleFitClass, isShaftFitClass, SHAFT_FIT_RE } from './annotation-fields';

import { HOLE_FIT_RE, SHAFT_FIT_RE } from './annotation-fields';

export interface FitClass {
  /** `hole` for capitals, `shaft` for lower case. */
  side: 'hole' | 'shaft';
  /** Fundamental deviation letter(s) in lower case: `h`, `js`, `cd`. */
  letter: string;
  /** IT grade: `0` stands for IT01 (use `grade === 0`), otherwise 1–18. */
  grade: number;
}

/** Parses `H7`, `g6`, `JS9`, `cd8`. Returns undefined when the text is not an ISO 286 class. */
export function parseFitClass(text: string): FitClass | undefined {
  const hole = HOLE_FIT_RE.exec(text);
  const shaft = hole ? null : SHAFT_FIT_RE.exec(text);
  const m = hole ?? shaft;
  if (!m) return undefined;
  const letter = (m[1] as string).toLowerCase();
  if (!LETTERS.includes(letter)) return undefined;
  const g = m[2] as string;
  return { side: hole ? 'hole' : 'shaft', letter, grade: g === '01' ? 0 : Number(g) };
}

/** Fundamental deviation letters ISO 286-1 defines (`js` is symmetric, `j` is not). */
const LETTERS = [
  'a',
  'b',
  'c',
  'cd',
  'd',
  'e',
  'ef',
  'f',
  'fg',
  'g',
  'h',
  'j',
  'js',
  'k',
  'm',
  'n',
  'p',
  'r',
  's',
  't',
  'u',
  'v',
  'x',
  'y',
  'z',
  'za',
  'zb',
  'zc',
];

/** Main nominal size steps of ISO 286-1 up to 500 mm (upper limits; the first starts above 0). */
const RANGE_UPPER = [3, 6, 10, 18, 30, 50, 80, 120, 180, 250, 315, 400, 500];
/**
 * The intermediate steps. The deviations a to c and r to zc grow with the size itself, so ISO 286-1
 * splits the main steps for them (u6 is not the same at 190 and at 240 mm).
 */
const FINE_RANGE_UPPER = [
  3, 6, 10, 14, 18, 24, 30, 40, 50, 65, 80, 100, 120, 140, 160, 180, 200, 225, 250, 280, 315, 355,
  400, 450, 500,
];
const FINE_LETTERS = new Set([
  'a',
  'b',
  'c',
  'r',
  's',
  't',
  'u',
  'v',
  'x',
  'y',
  'z',
  'za',
  'zb',
  'zc',
]);
export const ISO286_MAX_SIZE = 500;
/** mm; far below any tolerance grade, far above measurement noise in a double. */
const RANGE_EPS = 1e-9;

interface SizeStep {
  /** Upper limit of the step (mm). */
  upper: number;
  /** Geometric mean of its limits (mm); the first step counts from 1 mm. */
  mean: number;
}

function stepOf(d: number, limits: readonly number[]): SizeStep | undefined {
  if (!Number.isFinite(d) || d <= 0 || d > ISO286_MAX_SIZE + RANGE_EPS) return undefined;
  // A size on a range's upper limit belongs to that range, also when it carries float noise
  // (30 + 4e-15 is "30", not the start of the next range).
  const k = limits.findIndex((u) => d <= u + RANGE_EPS);
  const upper = limits[k] as number;
  const lower = k === 0 ? 1 : (limits[k - 1] as number);
  return { upper, mean: Math.sqrt(lower * upper) };
}

/** Geometric mean of the main size range containing `d` (mm), or undefined outside 0 < d ≤ 500. */
export function rangeMean(d: number): number | undefined {
  return stepOf(d, RANGE_UPPER)?.mean;
}

/** Rounds an IT grade in µm: 1 µm below 100, 5 below 200, 10 below 1000, then 50 and 100. */
function roundGrade(x: number): number {
  const step = x < 100 ? 1 : x < 200 ? 5 : x < 1000 ? 10 : x < 2000 ? 50 : 100;
  return Math.round(x / step) * step;
}

/** Rounding steps of fundamental deviations (µm): up to, step for a to g, step for k to zc. */
const FD_STEPS: readonly (readonly [number, number, number])[] = [
  [60, 1, 1],
  [100, 5, 1],
  [200, 5, 2],
  [300, 10, 2],
  [560, 10, 5],
  [600, 20, 5],
  [800, 20, 10],
  [1000, 20, 20],
  [2000, 50, 50],
  [Number.POSITIVE_INFINITY, 100, 100],
];

/**
 * Standard tolerance grades whose standard value is not the rounded formula (µm), by grade and
 * upper limit of the main size step. Everything not listed is the formula.
 */
const IT_ROUNDED: Readonly<Record<number, Readonly<Record<number, number>>>> = {
  0: { 6: 0.4, 18: 0.5, 30: 0.6, 120: 1, 180: 1.2, 400: 3, 500: 4 },
  1: {
    6: 1,
    18: 1.2,
    30: 1.5,
    50: 1.5,
    80: 2,
    120: 2.5,
    180: 3.5,
    250: 4.5,
    315: 6,
    400: 7,
    500: 8,
  },
  2: { 6: 1.5, 18: 2, 30: 2.5, 50: 2.5, 80: 3, 120: 4, 180: 5, 250: 7, 315: 8, 400: 9, 500: 10 },
  3: { 3: 2, 6: 2.5, 18: 3, 30: 4, 50: 4, 80: 5, 120: 6, 180: 8, 250: 10, 400: 13, 500: 15 },
  4: { 3: 3, 6: 4, 10: 4, 18: 5, 30: 6, 50: 7, 80: 8, 120: 10, 250: 14, 315: 16, 400: 18, 500: 20 },
  6: { 3: 6, 6: 8, 400: 36, 500: 40 },
  7: { 3: 10, 10: 15, 18: 18, 500: 63 },
  9: { 3: 25, 6: 30 },
  10: { 3: 40, 6: 48, 10: 58, 18: 70 },
  11: { 3: 60, 6: 75, 50: 160, 80: 190, 400: 360, 500: 400 },
  12: { 3: 100, 6: 120, 10: 150, 18: 180, 500: 630 },
  13: { 3: 140, 6: 180 },
  14: { 3: 250, 6: 300 },
  15: { 3: 400, 6: 480, 10: 580, 18: 700 },
  16: { 3: 600, 6: 750, 50: 1600, 80: 1900, 400: 3600, 500: 4000 },
  17: { 3: 1000, 6: 1200, 10: 1500, 18: 1800, 500: 6300 },
  18: { 3: 1400, 6: 1800 },
};

/** The same for fundamental deviations (magnitudes, µm), by letter and upper limit of its step. */
const FD_ROUNDED: Readonly<Record<string, Readonly<Record<number, number>>>> = {
  a: { 14: 290, 24: 300, 140: 460, 180: 580, 250: 820, 355: 1200, 400: 1350 },
  b: {
    6: 140,
    10: 150,
    18: 150,
    30: 160,
    120: 240,
    140: 260,
    160: 280,
    250: 420,
    315: 540,
    500: 840,
  },
  d: { 10: 40 },
  e: { 50: 50, 120: 72, 400: 125 },
  f: { 3: 6, 250: 50, 315: 56, 400: 62, 500: 68 },
  g: { 3: 2 },
  k: { 3: 0 },
  m: { 3: 2 },
  n: { 3: 4, 120: 23 },
  t: { 30: 41, 40: 48, 50: 54 },
  u: { 3: 18, 6: 23, 10: 28, 14: 33, 18: 33, 24: 41, 450: 490, 500: 540 },
  v: { 18: 39 },
  x: { 3: 20, 6: 28, 10: 34, 14: 40, 18: 45 },
  z: { 3: 26, 6: 35, 10: 42, 14: 50, 18: 60 },
  za: { 3: 32, 6: 42, 10: 52 },
  zb: { 3: 40, 6: 50, 18: 108, 50: 242 },
  zc: { 3: 60, 6: 80 },
  ef: { 3: 10 },
  fg: { 3: 4 },
};

/**
 * Whole rows of the standard (magnitudes, µm), from the first size step up; a letter whose row ends
 * early goes on with its formula (`s`) or does not exist there (`cd`). `p` and `r` have no exact
 * formula, `c` and `cd` are not rounded by the general rule.
 */
const FD_LISTED: Readonly<Record<string, readonly number[]>> = {
  // Intermediate steps.
  c: [
    60, 70, 80, 95, 95, 110, 110, 120, 130, 140, 150, 170, 180, 200, 210, 230, 240, 260, 280, 300,
    330, 360, 400, 440, 480,
  ],
  r: [
    10, 15, 19, 23, 23, 28, 28, 34, 34, 41, 43, 51, 54, 63, 65, 68, 77, 80, 84, 94, 98, 108, 114,
    126, 132,
  ],
  s: [14, 19, 23, 28, 28, 35, 35, 43, 43],
  // Main steps.
  cd: [34, 46, 56],
  p: [6, 12, 15, 18, 22, 26, 32, 37, 43, 50, 56, 62, 68],
};

/**
 * `j` and `J` belong to a few grades only and have no rule that links them: the shaft's lower
 * deviation `ei` and the hole's upper deviation `ES` (signed, µm) by grade and main step.
 */
const J_SHAFT_5_6 = [-2, -2, -2, -3, -4, -5, -7, -9, -11, -13, -16, -18, -20];
const J_SHAFT: Readonly<Record<number, readonly number[]>> = {
  5: J_SHAFT_5_6,
  6: J_SHAFT_5_6,
  7: [-4, -4, -5, -6, -8, -10, -12, -15, -18, -21, -26, -28, -32],
  8: [-6],
};
const J_HOLE: Readonly<Record<number, readonly number[]>> = {
  6: [2, 5, 5, 6, 8, 10, 13, 16, 18, 22, 25, 29, 33],
  7: [4, 6, 8, 10, 12, 14, 18, 22, 26, 30, 36, 39, 43],
  8: [6, 10, 12, 15, 20, 24, 28, 34, 41, 47, 55, 60, 66],
};

/** Letters without a value at small or large sizes: above the first and up to the second (mm). */
const FD_SIZES: Readonly<Record<string, readonly [number, number]>> = {
  a: [1, ISO286_MAX_SIZE],
  b: [1, ISO286_MAX_SIZE],
  ef: [0, 10],
  fg: [0, 10],
  t: [24, ISO286_MAX_SIZE],
  v: [14, ISO286_MAX_SIZE],
  y: [18, ISO286_MAX_SIZE],
};

const KMULT: Record<number, number> = {
  5: 7,
  6: 10,
  7: 16,
  8: 25,
  9: 40,
  10: 64,
  11: 100,
  12: 160,
  13: 250,
  14: 400,
  15: 640,
  16: 1000,
  17: 1600,
  18: 2500,
};

/** Standard tolerance IT grade in µm for a size-range mean `D` (`grade` 0 = IT01). */
export function itMicrometres(grade: number, D: number): number {
  const fixed = IT_ROUNDED[grade]?.[stepOf(D, RANGE_UPPER)?.upper ?? 0];
  if (fixed !== undefined) return fixed;
  const i = 0.45 * Math.cbrt(D) + 0.001 * D;
  if (grade === 0) return Math.round((0.3 + 0.008 * D) * 10) / 10;
  if (grade === 1) return Math.round((0.8 + 0.02 * D) * 10) / 10;
  if (grade >= 2 && grade <= 4) {
    // Geometric progression between IT1 and IT5.
    const it1 = 0.8 + 0.02 * D;
    const it5 = 7 * i;
    return Math.round(it1 * (it5 / it1) ** ((grade - 1) / 4) * 10) / 10;
  }
  return roundGrade((KMULT[grade] as number) * i);
}

/** Letters whose shaft fundamental deviation is the upper one (es). */
const ES_LETTERS = new Set(['a', 'b', 'c', 'cd', 'd', 'e', 'ef', 'f', 'fg', 'g', 'h']);

/** `D`: the mean of the letter's own size step; `it`: standard grades at the size (main step). */
type Formula = (D: number, it: (grade: number) => number) => number;

/**
 * Magnitude of the shaft's fundamental deviation in µm (`es` is minus it for a to g, `ei` plus it for
 * k to zc). Letters listed whole (`FD_LISTED`) are absent.
 */
const SHAFT_FD: Readonly<Record<string, Formula>> = {
  a: (D) => (D <= 120 ? 265 + 1.3 * D : 3.5 * D),
  b: (D) => (D <= 160 ? 140 + 0.85 * D : 1.8 * D),
  d: (D) => 16 * D ** 0.44,
  e: (D) => 11 * D ** 0.41,
  f: (D) => 5.5 * D ** 0.41,
  g: (D) => 2.5 * D ** 0.34,
  k: (D) => 0.6 * Math.cbrt(D),
  m: (_, it) => it(7) - it(6),
  n: (D) => 5 * D ** 0.34,
  s: (D, it) => it(7) + 0.4 * D,
  t: (D, it) => it(7) + 0.63 * D,
  u: (D, it) => it(7) + D,
  v: (D, it) => it(7) + 1.25 * D,
  x: (D, it) => it(7) + 1.6 * D,
  y: (D, it) => it(7) + 2 * D,
  z: (D, it) => it(7) + 2.5 * D,
  za: (D, it) => it(8) + 3.15 * D,
  zb: (D, it) => it(9) + 4 * D,
  zc: (D, it) => it(10) + 5 * D,
};

/** Letters built as the geometric mean of two neighbours. */
const MEAN_OF: Readonly<Record<string, readonly [string, string]>> = {
  ef: ['e', 'f'],
  fg: ['f', 'g'],
};

/** Shaft fundamental deviation in µm, signed; undefined when there is none at this size. */
function shaftFd(letter: string, size: number, grade: number): number | undefined {
  if (letter === 'h') return 0;
  // `k` has a deviation in the grades IT4 to IT7 only.
  if (letter === 'k' && (grade < 4 || grade > 7)) return 0;
  const sizes = FD_SIZES[letter];
  if (sizes && (size <= sizes[0] + RANGE_EPS || size > sizes[1] + RANGE_EPS)) return undefined;
  const limits = FINE_LETTERS.has(letter) ? FINE_RANGE_UPPER : RANGE_UPPER;
  const step = stepOf(size, limits);
  if (!step) return undefined;
  const upperSide = ES_LETTERS.has(letter);
  const signed = (um: number) => (upperSide ? -um : um);
  const fixed = FD_LISTED[letter]?.[limits.indexOf(step.upper)] ?? FD_ROUNDED[letter]?.[step.upper];
  if (fixed !== undefined) return signed(fixed);
  const pair = MEAN_OF[letter];
  if (pair) {
    const a = shaftFd(pair[0], size, grade);
    const b = shaftFd(pair[1], size, grade);
    return a === undefined || b === undefined ? undefined : signed(Math.round(Math.sqrt(a * b)));
  }
  const D = rangeMean(size) as number;
  const x = SHAFT_FD[letter]?.(step.mean, (g) => itMicrometres(g, D));
  if (x === undefined) return undefined;
  const row = FD_STEPS.find((r) => x <= r[0]) as readonly [number, number, number];
  const by = row[upperSide ? 1 : 2];
  return signed(Math.round(x / by) * by);
}

/**
 * A hole's upper deviation `ES` in µm for K to ZC: the general rule ES = −ei, plus
 * Δ = IT(n) − IT(n−1) above 3 mm (K, M, N up to IT8; P to ZC up to IT7), with the standard's own
 * exceptions. Undefined when there is none at this size and grade.
 */
function holeEs(c: FitClass, size: number, D: number): number | undefined {
  const small = size <= 3 + RANGE_EPS;
  const main = stepOf(size, RANGE_UPPER)?.upper;
  const kmn = 'kmn'.includes(c.letter);
  if (c.letter === 'k' && small) return 0;
  // Δ in IT1 needs IT0, which is not among the grades here.
  if (!small && c.grade <= 1) return undefined;
  // Above 3 mm, K is not defined above IT8 and N is 0 there (N9, the keyway class).
  if (c.letter === 'k' && c.grade > 8) return undefined;
  if (c.letter === 'n' && c.grade > 8 && !small) return 0;
  // The one cell that breaks the Δ rule: M6 from 250 to 315 mm is −9, not −11.
  if (c.letter === 'm' && c.grade === 6 && main === 315) return -9;
  // K with Δ mirrors the shaft's IT4 to IT7 value, also in IT8.
  const ei = shaftFd(
    c.letter,
    size,
    c.letter === 'k' ? Math.min(7, Math.max(4, c.grade)) : c.grade,
  );
  if (ei === undefined) return undefined;
  const withDelta = !small && c.grade <= (kmn ? 8 : 7);
  return -ei + (withDelta ? itMicrometres(c.grade, D) - itMicrometres(c.grade - 1, D) : 0);
}

export type FitDeviationResult =
  | {
      ok: true;
      /** Upper and lower deviation in mm (signed), relative to the nominal size. */
      upper: number;
      lower: number;
      provisional: true;
    }
  | { ok: false; reason: string };

/**
 * Upper and lower deviations of a fit class for a nominal size, as in ISO 286-1.
 * `size` in mm, 0 < size ≤ 500.
 */
export function fitDeviations(fitClass: string, size: number): FitDeviationResult {
  const c = parseFitClass(fitClass);
  if (!c) return { ok: false, reason: `‘${fitClass}’ is not an ISO 286 class` };
  const D = rangeMean(size);
  if (D === undefined) {
    return {
      ok: false,
      reason: `ISO 286 deviations are computed for sizes up to ${ISO286_MAX_SIZE} mm`,
    };
  }
  // Tables 1 to 3, notes: not for sizes up to 1 mm.
  if (
    size <= 1 + RANGE_EPS &&
    (c.grade >= 14 || (c.letter === 'n' && c.side === 'hole' && c.grade > 8))
  )
    return { ok: false, reason: `‘${fitClass}’ is not for sizes up to 1 mm` };
  const it = itMicrometres(c.grade, D);
  const mm = (um: number): number => Math.round(um * 1000) / 1e6 + 0; // `+ 0` turns −0 into 0
  const none = (): FitDeviationResult => ({
    ok: false,
    reason: `ISO 286 has no ‘${fitClass}’ at this size`,
  });
  if (c.letter === 'js') {
    return { ok: true, upper: mm(it / 2), lower: mm(-it / 2), provisional: true };
  }
  if (c.letter === 'j') {
    const k = RANGE_UPPER.indexOf(stepOf(size, RANGE_UPPER)?.upper ?? 0);
    const fd = (c.side === 'shaft' ? J_SHAFT : J_HOLE)[c.grade]?.[k];
    if (fd === undefined) return none();
    return c.side === 'shaft'
      ? { ok: true, upper: mm(fd + it), lower: mm(fd), provisional: true }
      : { ok: true, upper: mm(fd), lower: mm(fd - it), provisional: true };
  }
  if (c.side === 'shaft') {
    const fd = shaftFd(c.letter, size, c.grade);
    if (fd === undefined) return none();
    return ES_LETTERS.has(c.letter)
      ? { ok: true, upper: mm(fd), lower: mm(fd - it), provisional: true }
      : { ok: true, upper: mm(fd + it), lower: mm(fd), provisional: true };
  }
  // Holes A–H mirror the shaft's upper deviation (EI = −es).
  if (ES_LETTERS.has(c.letter)) {
    const es = shaftFd(c.letter, size, c.grade);
    if (es === undefined) return none();
    return { ok: true, upper: mm(-es + it), lower: mm(-es), provisional: true };
  }
  const es = holeEs(c, size, D);
  if (es === undefined) return none();
  return { ok: true, upper: mm(es), lower: mm(es - it), provisional: true };
}

/** One fundamental deviation letter with the IT grades that have a deviation at a size. */
export interface FitClassChoice {
  /** As written: `H`, `JS` for a hole; `g`, `js` for a shaft. */
  letter: string;
  grades: number[];
}

/**
 * The classes a picker may offer for a nominal size: every letter with the grades (1–18) for which
 * `fitDeviations` has a value. A letter with none at this size is left out; a size outside
 * 0 < size ≤ 500 mm has no choices at all (the caller says so with `ISO286_MAX_SIZE`).
 */
export function fitClassChoices(side: 'hole' | 'shaft', size: number): FitClassChoice[] {
  if (rangeMean(size) === undefined) return [];
  const out: FitClassChoice[] = [];
  for (const l of LETTERS) {
    const letter = side === 'hole' ? l.toUpperCase() : l;
    const grades: number[] = [];
    for (let g = 1; g <= 18; g++) {
      const cls = `${letter}${g}`;
      if (parseFitClass(cls)?.side === side && fitDeviations(cls, size).ok) grades.push(g);
    }
    if (grades.length > 0) out.push({ letter, grades });
  }
  return out;
}
