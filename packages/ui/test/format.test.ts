import { describe, expect, it } from 'vitest';
import {
  defaultFormatValue,
  fmtNumber,
  formatDensity,
  formatMass,
  prettyUnits,
} from '../src/format';
import { distinctNames, withArticle } from '../src/inspector/PickField';

describe('display formatting', () => {
  it('densities read 2.70 g/cm³ (two decimals, superscript)', () => {
    expect(formatDensity(2.7e-6)).toBe('2.70 g/cm³');
    expect(defaultFormatValue(7.85e-6, [-3, 1, 0, 0])).toBe('7.85 g/cm³');
    expect(prettyUnits('2.70 g/cm^3')).toBe('2.70 g/cm³');
    expect(prettyUnits('2700 kg/m^3')).toBe('2700 kg/m³');
    expect(prettyUnits('width^2')).toBe('width²');
  });

  it('masses are g below 1 kg and kg from there on, everywhere', () => {
    expect(formatMass(0.0369923)).toBe('36.992 g');
    expect(formatMass(0.0843)).toBe('84.3 g');
    expect(formatMass(1.116)).toBe('1.116 kg');
    expect(formatMass(2.029712)).toBe('2.03 kg');
    expect(formatMass(1)).toBe('1 kg');
    expect(formatMass(0.9999)).toBe('999.9 g');
    expect(formatMass(0.99999999)).toBe('1 kg'); // not 1,000 g
    expect(formatMass(0.0000114)).toBe('0.0114 g');
    expect(formatMass(-0.0114)).toBe('−11.4 g');
    expect(formatMass(0)).toBe('0 g');
    expect(formatMass(Number.NaN)).toBe('—');
    expect(defaultFormatValue(0.25, [0, 1, 0, 0])).toBe('250 g');
  });

  it('has no minus zero', () => {
    expect(fmtNumber(-0)).toBe('0');
    expect(fmtNumber(Number((-0.0001).toFixed(3)))).toBe('0');
  });

  it('uses a/an by the next word', () => {
    expect(withArticle('edge')).toBe('an edge');
    expect(withArticle('axis or edge')).toBe('an axis or edge');
    expect(withArticle('face')).toBe('a face');
    expect(withArticle('sketch region')).toBe('a sketch region');
  });
});

describe('names of several picks', () => {
  it('numbers the ones that would read the same, in the order they were picked', () => {
    expect(distinctNames(['Edge of Extrude 1', 'Edge of Hole 1', 'Edge of Extrude 1'])).toEqual([
      'Edge 1 of Extrude 1',
      'Edge of Hole 1',
      'Edge 2 of Extrude 1',
    ]);
    expect(distinctNames(['Top plane'])).toEqual(['Top plane']);
  });
});
