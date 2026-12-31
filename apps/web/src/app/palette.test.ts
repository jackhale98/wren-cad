import { describe, expect, it } from 'vitest';
import { capabilitiesFor } from '../platform/tier-policy';
import { allowedCommands } from './palette';

const ids = [
  'settings',
  'full-editor',
  'box',
  'cylinder',
  'offset-plane',
  'boolean',
  'new-drawing',
  'new-part',
  'duplicate-part',
  'section-view',
  'undo',
  'open-file',
];
const offered = (fullEditor: boolean, tier: 'phone' | 'tablet' | 'desktop') =>
  allowedCommands(
    ids.map((id) => ({ id, label: id })),
    capabilitiesFor(tier, { fullEditor }),
  ).map((c) => c.id);

describe('palette commands by capability', () => {
  it('the phone review layout keeps viewing, files and Settings, and drops what edits the model', () => {
    expect(offered(false, 'phone')).toEqual([
      'settings',
      'full-editor',
      'section-view',
      'undo',
      'open-file',
    ]);
  });
  it('an assembly has no use for what makes or changes the features of a part', () => {
    const caps = capabilitiesFor('desktop', { fullEditor: true });
    const commands = ids.map((id) => ({ id, label: id }));
    expect(allowedCommands(commands, caps, true).map((c) => c.id)).toEqual([
      'settings',
      'full-editor',
      'new-drawing',
      'new-part',
      'section-view',
      'undo',
      'open-file',
    ]);
  });
  it('every other layout offers everything', () => {
    expect(offered(true, 'phone')).toEqual(ids);
    expect(offered(false, 'tablet')).toEqual(ids);
    expect(offered(false, 'desktop')).toEqual(ids);
  });
});
