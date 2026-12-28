// SPDX-License-Identifier: GPL-3.0-or-later
import type { Drawing, WrenDoc } from '@wren-cad/contracts';

/**
 * The version written to files: the lowest one that can read this document. A project without an
 * assembly is still a version 4 file, so it stays unchanged on disk and opens in a copy of Wren
 * that has not updated yet; one with assemblies but no drawing of one is a version 5 file.
 */
export function fileSchemaVersion(doc: WrenDoc): number {
  if (doc.schemaVersion !== 6 || doc.drawings.some(needsVersion6)) return doc.schemaVersion;
  return doc.assemblies.length === 0 ? 4 : 5;
}

const needsVersion6 = (d: Drawing): boolean =>
  d.subject.kind === 'assembly' ||
  d.balloons !== undefined ||
  d.partsList !== undefined ||
  d.tables.some((t) => t.kind === 'partsList') ||
  d.views.some((v) => (v.kind === 'base' || v.kind === 'iso') && v.explodedViewId !== undefined);
