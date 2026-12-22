/**
 * Number formatting from `DrawingStyle.numbers`: decimal mark, precision, trailing zeros, and
 * decimal or DMS angles. Lengths are mm in, mm out (M4 drawings are mm, ADR-090). Rounding is half
 * away from zero; `-0` never shows.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { DrawingStyle } from '@wren-cad/contracts';
import { roundTo } from './geom';

export type NumberStyle = DrawingStyle['numbers'];

export interface FormatOptions {
  /** Decimals; absent = the style's precision for the quantity. */
  precision?: number;
  /** Always show the sign (`+0.1`); zero shows without one (ISO 129-1: `0`). */
  sign?: boolean;
  /** Keep trailing zeros whatever the style says (the two deviations of a pair line up). */
  fixed?: boolean;
}

function plain(value: number, precision: number, style: NumberStyle, fixed = false): string {
  const p = Math.max(0, Math.min(6, Math.round(precision)));
  const r = roundTo(value, p);
  let s = Math.abs(r).toFixed(p);
  if (!fixed && style.trailingZeros === 'strip' && s.includes('.')) s = s.replace(/\.?0+$/, '');
  if (style.decimal === ',') s = s.replace('.', ',');
  return r < 0 && Number(s.replace(',', '.')) !== 0 ? `-${s}` : s;
}

function signed(s: string, sign: boolean | undefined): string {
  if (!sign || s.startsWith('-')) return s;
  return Number(s.replace(',', '.')) === 0 ? s : `+${s}`;
}

/** A length in mm: `12.5`, `12,5`, `12.50`. */
export function formatLength(mm: number, style: NumberStyle, options: FormatOptions = {}): string {
  const p = options.precision ?? style.lengthPrecision;
  return signed(plain(mm, p, style, options.fixed), options.sign);
}

/** An angle in radians, shown in degrees (`30°`) or degrees, minutes, seconds (`30°15'20"`). */
export function formatAngle(rad: number, style: NumberStyle, options: FormatOptions = {}): string {
  const deg = (rad * 180) / Math.PI;
  const precision = options.precision ?? style.anglePrecision;
  if (style.angleFormat === 'decimal')
    return `${signed(plain(deg, precision, style, options.fixed), options.sign)}°`;
  // DMS: precision 0 = degrees, 1–2 = minutes, ≥ 3 = seconds (decimals of seconds beyond 4).
  const neg = deg < 0;
  const totalSeconds = Math.abs(deg) * 3600;
  const secDecimals = Math.max(0, precision - 4);
  const unit = precision === 0 ? 3600 : precision <= 2 ? 60 : 1;
  const rounded =
    unit === 1 ? roundTo(totalSeconds, secDecimals) : Math.round(totalSeconds / unit) * unit;
  const d = Math.floor(rounded / 3600 + 1e-9);
  const m = Math.floor((rounded - d * 3600) / 60 + 1e-9);
  const s = rounded - d * 3600 - m * 60;
  let out = `${d}°`;
  if (unit <= 60) out += `${m}'`;
  if (unit === 1) out += `${plain(s, secDecimals, { ...style, trailingZeros: 'strip' })}"`;
  const zero = rounded === 0;
  return neg && !zero ? `-${out}` : options.sign && !zero ? `+${out}` : out;
}

/** Float noise in a stated value (mm, degrees or seconds): not a digit anyone typed. */
const NOISE = 1e-8;
/** A tolerance under this (mm or degrees) is zero: half the last decimal the formatter has. */
const ZERO = 5e-7;
/** Decimals shown of a value that never ends (`1/3 mm`). */
const REPEATING_DECIMALS = 4;
const MAX_DECIMALS = 6;

/** Decimals `x` needs to be shown as it is; a value that never ends gets four, or more to not be 0. */
function decimalsOf(x: number): number {
  for (let p = 0; p <= MAX_DECIMALS; p++) if (Math.abs(roundTo(x, p) - x) <= NOISE) return p;
  let p = REPEATING_DECIMALS;
  while (p < MAX_DECIMALS && roundTo(x, p) === 0) p++;
  return p;
}

/**
 * The precision a tolerance, a limit or a zone needs to be printed without losing any of it: a
 * wrong tolerance on a drawing makes wrong parts, so the style's precision is only the least.
 * Values in mm or rad; the result is a `FormatOptions.precision` (for DMS angles too).
 */
export function neededPrecision(
  value: number,
  quantity: 'length' | 'angle',
  style: NumberStyle,
): number {
  if (quantity === 'length') return decimalsOf(value);
  const deg = Math.abs((value * 180) / Math.PI);
  if (style.angleFormat === 'decimal') return decimalsOf(deg);
  const whole = (x: number) => Math.abs(x - Math.round(x)) <= 1e-6;
  if (whole(deg)) return 0;
  if (whole(deg * 60)) return 1;
  return whole(deg * 3600) ? 3 : 4 + Math.min(2, decimalsOf(roundTo(deg * 3600, 6)));
}

/** One tolerance value: at least `least` decimals, and as many more as it needs. */
export function formatTolerance(
  value: number,
  quantity: 'length' | 'angle',
  style: NumberStyle,
  options: { least?: number | undefined; sign?: boolean } = {},
): string {
  return formatPair([value], quantity, style, options)[0] as string;
}

/**
 * Values printed together (two deviations, two limits): all with the same number of decimals, as
 * many as the finest needs, and a zero as a plain `0`.
 */
export function formatPair(
  values: readonly number[],
  quantity: 'length' | 'angle',
  style: NumberStyle,
  options: { least?: number | undefined; sign?: boolean } = {},
): string[] {
  const least =
    options.least ?? (quantity === 'angle' ? style.anglePrecision : style.lengthPrecision);
  const needed = Math.max(...values.map((v) => neededPrecision(v, quantity, style)));
  const strip = style.trailingZeros === 'strip';
  // A style that strips zeros has no least: the pair shows what its finest value needs.
  const dms = quantity === 'angle' && style.angleFormat === 'dms';
  const precision = strip && !dms ? needed : Math.max(least, needed);
  const format = quantity === 'angle' ? formatAngle : formatLength;
  const unit = quantity === 'angle' ? 180 / Math.PI : 1;
  return values.map((v) =>
    Math.abs(v * unit) < ZERO
      ? format(0, style, { precision: 0 })
      : format(v, style, {
          precision,
          fixed: values.length > 1,
          ...(options.sign ? { sign: true } : {}),
        }),
  );
}

/** The scale ratio as drawn: `1:2`, `2:1`, `1:1` (ISO 5455), from a unitless value. */
export function formatScale(ratio: number): string {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return '?';
  const near = (x: number) => Math.abs(x - Math.round(x)) < 1e-9 * Math.max(1, Math.abs(x));
  if (ratio >= 1 && near(ratio)) return `${Math.round(ratio)}:1`;
  if (ratio < 1 && near(1 / ratio)) return `1:${Math.round(1 / ratio)}`;
  if (ratio >= 1) return `${roundTo(ratio, 4)}:1`;
  return `1:${roundTo(1 / ratio, 4)}`;
}

/**
 * The inline scale field: `1:2` → `1/2`, `2:1` → `2`, `1/5` and `0.5` kept. Returns null for
 * anything else (the field shows the error inline).
 */
export function parseScaleInput(text: string): string | null {
  const t = text.trim();
  const ratio = /^(\d+(?:[.,]\d+)?)\s*:\s*(\d+(?:[.,]\d+)?)$/.exec(t);
  if (ratio) {
    const a = (ratio[1] ?? '').replace(',', '.');
    const b = (ratio[2] ?? '').replace(',', '.');
    if (Number(a) <= 0 || Number(b) <= 0) return null;
    return b === '1' ? a : `${a}/${b}`;
  }
  if (/^\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?$/.test(t)) return t.replace(/\s+/g, '');
  return null;
}
