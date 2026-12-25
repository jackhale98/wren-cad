// SPDX-License-Identifier: GPL-3.0-or-later
/** A small assembly over the shared fixture's two parts: a bracket, two pins, two mates. */

import type {
  Assembly,
  AssemblyCommand,
  Frame,
  Id,
  Instance,
  Mate,
  WrenDoc,
} from '@wren-cad/contracts';
import { apply, baseDoc, id, PART, PIN, ref } from './fixtures';

export const ASM = id(400);
export const SUB = id(401);
export const I_BRACKET = id(410);
export const I_PIN = id(411);
export const I_PIN2 = id(412);
export const M_ONE = id(420);
export const M_TWO = id(421);
export const FOLDER = id(430);
export const CONFIG = id(440);
export const VIEW = id(450);
export const STEP = id(451);

export const at = (x = 0, y = 0, z = 0): Frame => ({
  origin: [x, y, z],
  z: [0, 0, 1],
  x: [1, 0, 0],
});

export const instance = (iid: Id, name: string, partId = PIN, x = 0): Instance => ({
  id: iid,
  name,
  of: { kind: 'part', partId },
  placement: at(x),
});

export const mate = (mid: Id, name: string, a: Id, b: Id, over: Partial<Mate> = {}): Mate => ({
  id: mid,
  name,
  type: 'fasten',
  a: { ref: { ...ref('F30:bottom'), path: [a] } },
  b: { ref: { ...ref('F21:top'), path: [b] } },
  ...over,
});

export function assemblyDoc(): WrenDoc {
  const main: Assembly = {
    id: ASM,
    name: 'Gearbox',
    instances: [
      { ...instance(I_BRACKET, 'Bracket 1', PART), fixed: true },
      instance(I_PIN, 'Pin 1', PIN, 10),
      { ...instance(I_PIN2, 'Pin 2', PIN, 20), folderId: FOLDER },
    ],
    mates: [
      mate(M_ONE, 'Fasten 1', I_PIN, I_BRACKET, { offset: { distance: '2mm' } }),
      mate(M_TWO, 'Fasten 2', I_PIN2, I_BRACKET),
    ],
    folders: [{ id: FOLDER, name: 'Pins', of: 'instances' }],
    configurations: [{ id: CONFIG, name: 'Bare', instances: { [I_PIN2]: { suppressed: true } } }],
    explodedViews: [
      {
        id: VIEW,
        name: 'Exploded',
        steps: [{ id: STEP, instances: [I_PIN], direction: [0, 0, 1], distance: '30mm' }],
      },
    ],
  };
  return apply(
    baseDoc(),
    { kind: 'addAssembly', assembly: main },
    { kind: 'addAssembly', assembly: { id: SUB, name: 'Sub', instances: [], mates: [] } },
  );
}

export const asm = (doc: WrenDoc, aid = ASM): Assembly => {
  const a = doc.assemblies.find((x) => x.id === aid);
  if (!a) throw new Error(`no assembly ${aid}`);
  return a;
};

type Body<T> = T extends { assemblyId: Id } ? Omit<T, 'assemblyId'> : never;

/** Applies assembly commands to ‘Gearbox’. */
export const edit = (doc: WrenDoc, ...cmds: Body<AssemblyCommand>[]): WrenDoc =>
  apply(doc, ...cmds.map((c) => ({ ...c, assemblyId: ASM }) as AssemblyCommand));

export const editInstance = (doc: WrenDoc, iid: Id, over: Partial<Instance>): WrenDoc =>
  edit(doc, {
    kind: 'updateInstances',
    instances: asm(doc)
      .instances.filter((i) => i.id === iid)
      .map((i) => ({ ...i, ...over })),
  });

export const editMate = (doc: WrenDoc, mid: Id, over: Partial<Mate>): WrenDoc =>
  edit(doc, {
    kind: 'updateMate',
    mate: { ...(asm(doc).mates.find((m) => m.id === mid) as Mate), ...over },
  });
