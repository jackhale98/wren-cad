import type { Feature, Part, WrenDoc } from '@wren-cad/contracts';
import { newDoc, newPart } from '@wren-cad/document';
import { describe, expect, it } from 'vitest';
import type { BrokenFeature, PartRecord } from '../doc/part-record';
import type { PartShape } from './shapes';
import { partTrouble, whyLost } from './why';

const feature = (id: string, name: string, more: Partial<Feature> = {}) =>
  ({ id, name, type: 'primitive', suppressed: false, ...more }) as Feature;

const block = (over: Partial<Part> = {}): Part => ({
  ...newPart('Pillow block'),
  id: 'P',
  features: [feature('BOX', 'Block'), feature('FIL', 'Fillet 1'), feature('CHA', 'Chamfer 1')],
  rollbackIndex: 3,
  ...over,
});
const docOf = (part: Part): WrenDoc => ({ ...newDoc({ name: 'Doc' }), parts: [part] });
const shape = (broken: BrokenFeature[], over: Partial<PartShape> = {}): PartShape => ({
  partId: 'P',
  configurationId: null,
  key: 'k',
  state: 'ready',
  record: { key: 'k', bodies: [], sketches: [], references: [], broken } as PartRecord,
  ...over,
});
/** The edge the chamfer made on the block. */
const RIM = 'edge(FBOX:face.zmax|FCHA:chamfer(edge(FBOX:face.side|FBOX:face.zmax)))';
const lost = (name = RIM) => ({
  partId: 'P',
  configurationId: null,
  ref: { kind: 'edge' as const, name },
});
const REASON = '‘Block 1’ no longer has the edge it uses';
const why = (part: Part, broken: BrokenFeature[] = [], name = RIM) =>
  whyLost(docOf(part), lost(name), REASON, shape(broken));

describe('why a mate lost its edge', () => {
  it('names the feature that failed, also when the one that made the edge only waits for it', () => {
    expect(why(block(), [{ featureId: 'CHA', state: 'error' }])).toMatchObject({
      text: `${REASON}: Chamfer 1 in Pillow block failed`,
      cause: { featureId: 'CHA', name: 'Chamfer 1', selectable: true },
    });
    const waits: BrokenFeature[] = [
      { featureId: 'FIL', state: 'needsAttention' },
      { featureId: 'CHA', state: 'blocked', by: 'FIL' },
    ];
    expect(why(block(), waits)).toMatchObject({
      text: `${REASON}: Fillet 1 in Pillow block needs attention`,
      cause: { featureId: 'FIL' },
    });
  });

  it('names one that is suppressed, rolled back or deleted', () => {
    const [box, fillet, chamfer] = block().features as [Feature, Feature, Feature];
    const off = block({ features: [box, fillet, { ...chamfer, suppressed: true }] });
    expect(why(off)?.text).toBe(`${REASON}: Chamfer 1 in Pillow block is suppressed`);
    expect(why(block({ rollbackIndex: 2 }))?.text).toBe(
      `${REASON}: Chamfer 1 in Pillow block is rolled back`,
    );
    expect(why(block({ features: [box, fillet] }))).toMatchObject({
      text: `${REASON}: the feature that made it was deleted from Pillow block`,
      cause: { selectable: false },
    });
  });

  it('says another failure of the part beside it, not as the cause, and else nothing', () => {
    expect(why(block(), [{ featureId: 'FIL', state: 'error' }])?.text).toBe(
      `${REASON}. Fillet 1 in Pillow block failed`,
    );
    expect(why(block())).toBeNull();
  });

  it('says which configuration, when the part shows another one', () => {
    const part = block({ configurations: [{ id: 'T', name: 'Tall' }], activeConfigurationId: 'T' });
    expect(why(part, [{ featureId: 'CHA', state: 'error' }])?.text).toBe(
      `${REASON}: Chamfer 1 in Pillow block (Default) failed`,
    );
  });
});

describe('what is wrong with a part', () => {
  const trouble = (broken: BrokenFeature[], over?: Partial<PartShape>) =>
    partTrouble(docOf(block()), shape(broken, over))?.text;

  it('names what failed itself, not what waits for it', () => {
    expect(trouble([])).toBeUndefined();
    expect(
      trouble([
        { featureId: 'FIL', state: 'error' },
        { featureId: 'CHA', state: 'blocked', by: 'FIL' },
      ]),
    ).toBe('Fillet 1 in Pillow block failed');
    expect(
      trouble([
        { featureId: 'FIL', state: 'error' },
        { featureId: 'CHA', state: 'needsAttention' },
      ]),
    ).toBe('Fillet 1 and Chamfer 1 in Pillow block need attention');
  });

  it('and why, when nothing of the part could be built', () => {
    const broken: BrokenFeature[] = [{ featureId: 'BOX', state: 'error' }];
    const none = { state: 'failed', record: null, message: 'The box is flat', broken } as const;
    expect(trouble([], none)).toBe('Block in Pillow block failed: The box is flat');
  });
});
