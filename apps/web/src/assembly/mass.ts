/** What an assembly weighs (M6 6.5, ADR-117): the masses of its parts where they are. */

import type { Id, WrenDoc } from '@wren-cad/contracts';
import { type AssemblyLeaf, addUpMass, type PartMass } from '@wren-cad/document';
import { summarizeMass } from '../app/config-model';
import { isWeighed } from '../doc/part-record';
import type { PartShape } from './shapes';

export interface AssemblyWeight {
  /** Of what is known by now; undefined without a solid. */
  mass?: PartMass;
  /** Parts are still being built or weighed: `mass` is not all of it yet. */
  pending: boolean;
  /** Names of parts that have a volume but no material, so no mass. */
  noMaterial: string[];
  /** Names of parts that could not be built or weighed: nothing of them is in `mass`. */
  unknown: string[];
}

/** Suppressed components are not among the leaves; hidden ones count, as they are there. */
export function weigh(
  doc: Pick<WrenDoc, 'parts'>,
  leaves: readonly AssemblyLeaf[],
  shapeOf: (leaf: AssemblyLeaf) => PartShape | undefined,
): AssemblyWeight {
  const parts: { part: PartMass; frame: AssemblyLeaf['frame'] }[] = [];
  const [noMaterial, unknown] = [new Set<Id>(), new Set<Id>()];
  let pending = false;
  for (const leaf of leaves) {
    const shape = shapeOf(leaf);
    const bodies = shape?.record?.bodies ?? [];
    if (shape?.state === 'ready' && bodies.length === 0) continue; // an empty part weighs nothing
    const settled = shape?.state === 'failed' || (shape?.state === 'ready' && isDone(shape));
    if (!settled) pending = true;
    const part = shape?.state === 'ready' ? summarizeMass(bodies) : undefined;
    if (!part) {
      if (settled) unknown.add(leaf.partId);
      continue;
    }
    if (part.mass === undefined) noMaterial.add(leaf.partId);
    parts.push({ part, frame: leaf.frame });
  }
  const mass = addUpMass(parts);
  const names = (ids: ReadonlySet<Id>) =>
    [...ids].map((id) => doc.parts.find((p) => p.id === id)?.name ?? 'A deleted part');
  return {
    ...(mass ? { mass } : {}),
    pending,
    noMaterial: names(noMaterial),
    unknown: names(unknown),
  };
}

const isDone = (s: PartShape): boolean =>
  s.weighed === true || (s.record !== null && isWeighed(s.record));
