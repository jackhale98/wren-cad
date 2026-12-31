/**
 * Why a component or a mate needs attention, said at its cause: the feature in the part that did
 * not work (finding 10 of the engineer's review). Only what the engine reported or the document
 * says is named, never a guess.
 */

import type { Id, Part, WrenDoc } from '@wren-cad/contracts';
import { type LostGeometry, resolveConfiguration } from '@wren-cad/document';
import type { AttentionSentence } from '@wren-cad/ui';
import type { BrokenFeature } from '../doc/part-record';
import { names } from './mate-words';
import { brokenOf, type PartShape, type PartUse } from './shapes';

/** "Pillow block", or "Pillow block (Tall)" when another configuration than its own is used. */
function partNamed(part: Part, configurationId: Id | null): string {
  const active = part.activeConfigurationId ?? null;
  if (configurationId === active) return part.name;
  const name = part.configurations?.find((c) => c.id === configurationId)?.name ?? 'Default';
  return `${part.name} (${name})`;
}

const partOf = (doc: WrenDoc, u: PartUse): Part | undefined =>
  resolveConfiguration(doc, u.partId, u.configurationId).doc.parts.find((p) => p.id === u.partId);

function sentence(
  before: string,
  featureId: Id,
  name: string,
  after: string,
  selectable = true,
): AttentionSentence {
  return {
    before,
    cause: { featureId, name, selectable },
    after,
    text: `${before}${name}${after}`,
  };
}

/** The ones that did not work themselves; the others only wait for them. */
const roots = (broken: readonly BrokenFeature[]) => broken.filter((b) => b.state !== 'blocked');

const says = (b: BrokenFeature) => (b.state === 'error' ? 'failed' : 'needs attention');

/** "Fillet 1 in Pillow block failed"; null when all of the part worked. */
export function partTrouble(doc: WrenDoc, shape: PartShape): AttentionSentence | null {
  const part = partOf(doc, shape);
  const [first, ...more] = roots(brokenOf(shape));
  const nameOf = (id: Id) => part?.features.find((f) => f.id === id)?.name ?? 'A feature';
  if (!part || !first) return null;
  const where = ` in ${partNamed(part, shape.configurationId)}`;
  const reason = shape.state === 'failed' && shape.message ? `: ${shape.message}` : '';
  if (more.length === 0) {
    return sentence(
      '',
      first.featureId,
      nameOf(first.featureId),
      `${where} ${says(first)}${reason}`,
    );
  }
  const others = names(more.map((b) => nameOf(b.featureId)));
  const after = `${more.length === 1 ? ' and ' : ', '}${others}${where} need attention${reason}`;
  return sentence('', first.featureId, nameOf(first.featureId), after);
}

/** Ids of the features a persistent name was made from (the grammar is in contracts/naming). */
const madeBy = (name: string): Id[] =>
  [...name.matchAll(/(?:^|[(|])[FS]([0-9A-Z]+):/g)].map((m) => m[1] as Id);

/**
 * What became of the geometry a mate lost, after `reason`: the feature that made it failed, is
 * suppressed, rolled back or deleted. When all of those are fine but another feature of the part
 * failed, that is said as a sentence of its own: it may or may not be the cause.
 */
export function whyLost(
  doc: WrenDoc,
  lost: LostGeometry,
  reason: string,
  shape: PartShape | undefined,
): AttentionSentence | null {
  const part = partOf(doc, lost);
  if (!part) return null;
  const where = ` in ${partNamed(part, lost.configurationId)}`;
  const broken = brokenOf(shape);
  const made = madeBy(lost.ref.name);
  for (const [index, f] of part.features.entries()) {
    if (!made.includes(f.id)) continue;
    const bad = broken.find((b) => b.featureId === f.id);
    const root = bad?.by === undefined ? bad : roots(broken).find((b) => b.featureId === bad.by);
    const at = root && part.features.find((x) => x.id === root.featureId);
    if (root && at) return sentence(`${reason}: `, at.id, at.name, `${where} ${says(root)}`);
    const off = f.suppressed
      ? 'is suppressed'
      : index >= part.rollbackIndex
        ? 'is rolled back'
        : null;
    if (off) return sentence(`${reason}: `, f.id, f.name, `${where} ${off}`);
  }
  const deleted = made.find((id) => !part.features.some((f) => f.id === id));
  if (deleted !== undefined) {
    return sentence(
      `${reason}: `,
      deleted,
      'the feature that made it',
      ` was deleted from ${partNamed(part, lost.configurationId)}`,
      false,
    );
  }
  const trouble = shape ? partTrouble(doc, shape) : null;
  return trouble && { ...trouble, before: `${reason}. `, text: `${reason}. ${trouble.text}` };
}
