// SPDX-License-Identifier: GPL-3.0-or-later
import type { Drawing, Feature, WrenDoc } from '@wren-cad/contracts';

/**
 * The version written to files: the lowest one that can read this document. A project without an
 * assembly is still a version 4 file, so it stays unchanged on disk and opens in a copy of Wren
 * that has not updated yet; one with assemblies but no drawing of one is a version 5 file.
 */
export function fileSchemaVersion(doc: WrenDoc): number {
  if (doc.schemaVersion !== 7 || doc.parts.some((p) => p.features.some(needsVersion7)))
    return doc.schemaVersion;
  if (doc.drawings.some(needsVersion6)) return 6;
  return doc.assemblies.length === 0 ? 4 : 5;
}

const needsVersion7 = (f: Feature): boolean =>
  f.type === 'sketch' &&
  f.constraints.some(
    (c) =>
      (c.kind === 'angle' && c.reversed === true) || (c.kind === 'distance' && c.across === true),
  );

const needsVersion6 = (d: Drawing): boolean =>
  d.subject.kind === 'assembly' ||
  d.balloons !== undefined ||
  d.partsList !== undefined ||
  d.tables.some((t) => t.kind === 'partsList') ||
  d.views.some((v) => (v.kind === 'base' || v.kind === 'iso') && v.explodedViewId !== undefined);
