import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EntityRef } from '@wren-cad/contracts';
import { describe, expect, it, vi } from 'vitest';
import { distinctNames, PickField } from '../src/inspector/PickField';
import { renderUI } from './helpers';

const edge = (name: string): EntityRef => ({ name, kind: 'edge' });

describe('PickField', () => {
  it('numbers the picks that would read the same, in the order they were picked', () => {
    expect(
      distinctNames(['Edge of Extrude 1', 'Edge of Extrude 1', 'Edge of Hole 1', 'Front (XZ)']),
    ).toEqual(['Edge 1 of Extrude 1', 'Edge 2 of Extrude 1', 'Edge of Hole 1', 'Front (XZ)']);
  });

  it('points at its geometry while the pointer or the keyboard is on it, and when it is removed', async () => {
    const onPoint = vi.fn();
    const onRemove = vi.fn();
    const refs = [edge('a'), edge('b')];
    renderUI(
      <PickField
        path="/edges"
        label="Edges"
        accepts="edge"
        multi
        picking={false}
        refs={refs}
        describeRef={() => 'Edge of Extrude 1'}
        onPoint={onPoint}
        onRemove={onRemove}
      />,
    );
    const second = screen.getByText('Edge 2 of Extrude 1');
    await userEvent.hover(second);
    expect(onPoint).toHaveBeenLastCalledWith(refs[1]);
    await userEvent.unhover(second);
    expect(onPoint).toHaveBeenLastCalledWith(null);

    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Remove Edge 1 of Extrude 1' })).toHaveFocus();
    expect(onPoint).toHaveBeenLastCalledWith(refs[0]);
    await userEvent.keyboard('{Enter}');
    expect(onRemove).toHaveBeenCalledWith(0);
    expect(onPoint).toHaveBeenLastCalledWith(null);
  });
});
