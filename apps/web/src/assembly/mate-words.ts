/** What the app calls the types of mates, and what their tools ask for. */

import type { Mate, MateType } from '@wren-cad/contracts';

const LABEL: Record<MateType, string> = {
  fasten: 'Fasten',
  revolute: 'Revolute',
  slider: 'Slider',
  cylindrical: 'Cylindrical',
  planar: 'Planar',
  ball: 'Ball',
};
export const mateLabel = (m: Pick<Mate, 'type'>): string => LABEL[m.type];

/** The first pick is on the component that moves, the second says where it goes. */
export const PICKS: Record<MateType, readonly [string, string]> = {
  fasten: [
    'Pick a face, edge or vertex of the component to move',
    'Pick where it goes: a face, edge or vertex of another component',
  ],
  revolute: [
    'Pick the hole, shaft or edge that the component turns about',
    'Pick the hole, shaft or edge it turns on',
  ],
  slider: [
    'Pick the hole, shaft or edge that the component slides along',
    'Pick the hole, shaft or edge it slides on',
  ],
  cylindrical: [
    'Pick the hole or shaft of the component to move',
    'Pick the hole or shaft it turns and slides on',
  ],
  planar: ['Pick the flat face of the component to move', 'Pick the face it slides on'],
  ball: [
    'Pick the ball, round edge or vertex that the component swivels about',
    'Pick the point it swivels on',
  ],
};

/** "A", "A and B", "A, B and 3 more". */
export function names(list: readonly string[]): string {
  if (list.length < 3) return list.join(' and ');
  return `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`;
}
