/** Content keys: equal keys = equal content. Not cryptographic; nothing here protects anything. */

import type { WrenDoc } from '@wren-cad/contracts';
import { canonicalJson } from '@wren-cad/document';

/** FNV-1a over UTF-16 code units with two seeds → 16 hex chars. */
export function hash64(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 13);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** Content key of a document's geometry inputs (units, params, parts; not names/timestamps of meta). */
export function docKey(doc: WrenDoc): string {
  return hash64(
    canonicalJson({
      schemaVersion: doc.schemaVersion,
      units: doc.units,
      params: doc.params,
      parts: doc.parts,
    }),
  );
}
