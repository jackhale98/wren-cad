// SPDX-License-Identifier: GPL-3.0-or-later
import type { WrenDoc } from '@wren-cad/contracts';

/**
 * The version written to files: the lowest one that can read this document. A project without an
 * assembly is still a version 4 file, so it stays unchanged on disk and opens in a copy of Wren
 * that has not updated yet.
 */
export const fileSchemaVersion = (doc: WrenDoc): number =>
  doc.schemaVersion === 5 && doc.assemblies.length === 0 ? 4 : doc.schemaVersion;
