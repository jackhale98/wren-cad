/**
 * Text metrics for layout, from the bundled font's advance widths (no font file, no DOM). Text
 * height h is the ISO 3098 nominal height (cap height); the font size every renderer uses is
 * `fontSizeFor(h)`. Kerning is never applied, so SVG, PDF and DXF place text identically.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { OSIFONT_METRICS } from '../font/osifont-metrics';

export interface FontMetrics {
  family: string;
  unitsPerEm: number;
  ascender: number;
  descender: number;
  capHeight: number;
  missingAdvance: number;
  advance(codePoint: number): number;
  has(codePoint: number): boolean;
}

function fromRuns(m: typeof OSIFONT_METRICS): FontMetrics {
  const table = new Map<number, number>();
  for (const run of m.runs) {
    const first = run[0] ?? 0;
    for (let i = 1; i < run.length; i++) table.set(first + i - 1, run[i] ?? 0);
  }
  return {
    family: m.family,
    unitsPerEm: m.unitsPerEm,
    ascender: m.ascender,
    descender: m.descender,
    capHeight: m.capHeight,
    missingAdvance: m.missingAdvance,
    advance: (cp) => table.get(cp) ?? m.missingAdvance,
    has: (cp) => table.has(cp),
  };
}

let osifont: FontMetrics | undefined;

/** Metrics of the bundled drawing font (Osifont, ADR-091). */
export function drawingFont(): FontMetrics {
  osifont ??= fromRuns(OSIFONT_METRICS);
  return osifont;
}

/** Font size (em, sheet mm) for ISO 3098 text height `h` (cap height). */
export function fontSizeFor(h: number, font: FontMetrics = drawingFont()): number {
  return (h * font.unitsPerEm) / font.capHeight;
}

/** Width of one line of text at height `h`, sheet mm. */
export function textWidth(text: string, h: number, font: FontMetrics = drawingFont()): number {
  let units = 0;
  for (const ch of text) units += font.advance(ch.codePointAt(0) ?? 0);
  return (units * h) / font.capHeight;
}

/**
 * Typographic characters the font lacks, as the closest ones it has (what a word processor or a
 * phone keyboard types by itself). Applied before layout and again by every renderer, so the
 * screen, SVG, PDF and DXF show the same thing.
 */
const SUBSTITUTES: Readonly<Record<string, string>> = {
  '\u2212': '-',
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2015': '-',
  '\u2018': '\u2019',
  '\u2019': "'",
  '\u201a': "'",
  '\u201b': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u201e': '"',
  '\u201f': '"',
  '\u2039': "'",
  '\u203a': "'",
  '\u2032': "'",
  '\u2033': '"',
  '\u2034': `'"`,
  '\u2026': '...',
  '\u2044': '/',
  '\u00ba': '°',
  '\ufb01': 'fi',
  '\ufb02': 'fl',
  '\t': ' ',
  '\u00a0': ' ',
  '\u2002': ' ',
  '\u2003': ' ',
  '\u2009': ' ',
  '\u202f': ' ',
  '\u00ad': '',
  '\u200b': '',
  '\ufeff': '',
};

export function normalizeText(text: string, font: FontMetrics = drawingFont()): string {
  let out = '';
  for (const ch of text) {
    const sub = SUBSTITUTES[ch];
    out += sub !== undefined && !font.has(ch.codePointAt(0) ?? 0) ? sub : ch;
  }
  return out;
}

/** Characters no renderer can draw (the font has neither them nor a substitute), once each. */
export function missingCharacters(
  texts: Iterable<string>,
  font: FontMetrics = drawingFont(),
): string[] {
  const out = new Set<string>();
  for (const t of texts)
    for (const ch of normalizeText(t, font))
      if (ch !== '\n' && !font.has(ch.codePointAt(0) ?? 0)) out.add(ch);
  return [...out];
}
