/** The size of a new thread, from the cylinder that was picked for it (in the table's own chunk). */

import type { MeshBuffers, ThreadFeature } from '@wren-cad/contracts';
import { cylinderOf, threadFor } from '@wren-cad/document';

/** The feature with the size that fits its face, or null when it already fits or nothing does. */
export function sizedThread(
  f: ThreadFeature,
  bodies: readonly { mesh: MeshBuffers }[],
): ThreadFeature | null {
  for (const { mesh } of bodies) {
    const at = mesh.faceNames.indexOf(f.face.name);
    if (at < 0) continue;
    const c = cylinderOf(mesh, at);
    const size = c ? threadFor(f.standard, c)?.size : undefined;
    return size && size !== f.size ? { ...f, size } : null;
  }
  return null;
}
