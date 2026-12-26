// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What the geometry of a part depends on (M6 6.1c, ADR-110): the features, the material's density
 * and the parameters they read, directly or through other parameters. Two versions of a project
 * with equal inputs give the part the same shape and names, whatever else was edited, so this is
 * what a cached part is checked against.
 */

import type { Expr, Id, Part, WrenDoc } from '@wren-cad/contracts';
import { exprFields } from './features';
import { getAt } from './patch';

/** Fields of a part that never change its shape, its names or its mass. */
type Shown =
  | 'name'
  | 'color'
  | 'folders'
  | 'properties'
  | 'configurations'
  | 'activeConfigurationId'
  | 'annotations';

export interface PartInputs {
  schemaVersion: number;
  units: WrenDoc['units'];
  params: Record<string, Expr>;
  part: Omit<Part, Shown>;
}

/** Anything that could be a parameter's name; a word that is none of them is ignored. */
const WORD = /[\p{L}_][\p{L}\p{N}_]*/gu;

/**
 * The inputs of a part, or null when the document has no such part. `doc` is the document as
 * regenerated: with a configuration already applied (`resolveConfiguration`).
 */
export function partInputs(doc: WrenDoc, partId: Id): PartInputs | null {
  const part = doc.parts.find((p) => p.id === partId);
  if (!part) return null;
  const {
    name: _name,
    color: _color,
    folders: _folders,
    properties: _properties,
    configurations: _configurations,
    activeConfigurationId: _active,
    annotations: _annotations,
    ...shape
  } = part;

  const table = new Map(doc.params.map((p) => [p.name, p.expr]));
  const params = new Map<string, Expr>();
  const read = (expr: unknown): void => {
    if (typeof expr !== 'string') return;
    for (const [word] of expr.matchAll(WORD)) {
      const value = table.get(word);
      if (value === undefined || params.has(word)) continue;
      params.set(word, value);
      read(value);
    }
  };
  for (const f of part.features) for (const field of exprFields(f)) read(getAt(f, field.pointer));
  read(part.material?.density);
  return {
    schemaVersion: doc.schemaVersion,
    units: doc.units,
    params: Object.fromEntries(params),
    part: shape,
  };
}
