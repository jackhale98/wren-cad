import { screen } from '@testing-library/react';
import type { FeatureStatus, ThreadFeature } from '@wren-cad/contracts';
import { expect, it } from 'vitest';
import { FeatureInspector } from '../src';
import { describeStatus } from '../src/features/featureStatus';
import { renderUI } from './helpers';

const thread: ThreadFeature = {
  id: 't1',
  type: 'thread',
  name: 'Thread 1',
  suppressed: false,
  face: { name: 'pin', kind: 'face' },
  standard: 'ISO',
  size: 'M6',
};
const status: FeatureStatus = {
  featureId: 't1',
  state: 'ok',
  cached: false,
  ms: 1,
  warnings: [
    {
      code: 'INVALID_INPUT',
      message: 'The shaft is 5 mm across; M6 needs 6 mm',
      hint: 'M5 fits.',
    },
    { code: 'INVALID_INPUT', message: 'Thread 2 is already on this face' },
  ],
};

it('a feature that was made with a warning says so in the tree and in full in the inspector', () => {
  expect(describeStatus(status, 'Thread 1', () => undefined)).toMatchObject({
    tone: 'warning',
    message: 'The shaft is 5 mm across; M6 needs 6 mm (and 1 more)',
    hint: 'M5 fits.',
  });
  renderUI(
    <FeatureInspector
      feature={thread}
      status={status}
      evaluate={() => ({ ok: false, error: { code: 'EMPTY', message: '' } }) as never}
      onChange={() => {}}
    />,
  );
  const note = screen.getByTestId('feature-warnings');
  expect(note).toHaveTextContent('The shaft is 5 mm across; M6 needs 6 mm');
  expect(note).toHaveTextContent('M5 fits.');
  expect(note).toHaveTextContent('Thread 2 is already on this face');
});
