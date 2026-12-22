// SPDX-License-Identifier: GPL-3.0-or-later
import { CONSTANTS, FUNCTIONS, UNITS, validateParamName } from '@wren-cad/document';
import { RESERVED_WORDS, UNIT_WORDS, validateNewParamName } from '@wren-cad/ui';
import { describe, expect, it } from 'vitest';

/**
 * packages/ui does not depend on packages/document, so the name rule of the Params table and "Make
 * parameter" keeps its own word lists. The app is where both meet: they must stay equal.
 */
describe('parameter names: the fields and the store refuse the same words', () => {
  it('knows the same units, functions and constants', () => {
    expect([...UNIT_WORDS].sort()).toEqual([...UNITS.keys()].sort());
    expect([...RESERVED_WORDS].sort()).toEqual([...FUNCTIONS.keys(), ...CONSTANTS.keys()].sort());
  });

  it('gives the same verdict', () => {
    const words = [...UNITS.keys(), ...FUNCTIONS.keys(), ...CONSTANTS.keys()];
    const others = ['', 'width', 'wall_2', '_a', 'Größe', '2wall', 'a b', 'mms', 'M', 'e3', 'π2'];
    for (const w of [...words, ...others]) {
      expect(validateNewParamName(w, []) === null, w).toBe(validateParamName(w) === undefined);
    }
    for (const w of words) expect(validateParamName(w), w).toBeDefined();
  });
});
