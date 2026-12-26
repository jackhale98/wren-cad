/**
 * The mate geometry of a body (M6 6.1c, ADR-110): the exact plane, axis, circle, line, sphere or
 * point of every face, edge and vertex, by persistent name. It is read with the annotation rules
 * (`subGeometry`), so a mate and a drawing dimension see the same axis, and it is memoised per
 * shape handle: bodies that did not change cost lookups. Measured on the NIST parts (560 faces and
 * edges): 15 to 65 ms, and 4 to 8 kB compressed beside 190 to 620 kB of meshes.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import {
  type BodyConnectors,
  type ConnectorGeometry,
  type PartConnectors,
  packConnectors,
} from '@wren-cad/contracts';
import { type RefGeo, subGeometry } from './annotation-geometry';
import type { EngineCore } from './core';
import { type BodyState, primaryNaming } from './state';

/** What a mate can use of a resolved sub-shape; null for freeform faces and curves. */
function connectorOf(g: RefGeo | null): ConnectorGeometry | null {
  switch (g?.t) {
    case 'plane':
      return { kind: 'plane', origin: g.origin, normal: g.normal };
    case 'axis':
      return {
        kind: 'axis',
        origin: g.origin,
        direction: g.dir,
        extent: g.extent,
        ...(g.radius === undefined ? {} : { radius: g.radius }),
      };
    case 'torus':
      return { kind: 'axis', origin: g.center, direction: g.axis, extent: [0, 0] };
    case 'circle':
      return { kind: 'circle', center: g.center, normal: g.normal, radius: g.radius };
    case 'line':
      return { kind: 'line', a: g.a, b: g.b };
    case 'sphere':
      return { kind: 'sphere', center: g.center, radius: g.radius };
    default:
      return null;
  }
}

/** How long (ms) one slice may keep the engine from other work, such as the user's next edit. */
export const SLICE_MS = 30;

/**
 * Reads the bodies in slices: a part of thousands of faces takes a second or more (about 0.1 ms per
 * face or edge), which an edit must not wait for. The engine runs one slice at a time and drops the
 * reader when the part has been regenerated in between.
 */
export class ConnectorReader {
  readonly out: BodyConnectors[] = [];
  private readonly steps: AsyncGenerator<void, void, void>;

  constructor(
    core: EngineCore,
    bodies: readonly BodyState[],
    private readonly now: () => number = () => performance.now(),
  ) {
    this.steps = this.read(core, bodies);
  }

  /** Reads on for one slice; true when every body has been read. */
  async slice(): Promise<boolean> {
    const until = this.now() + SLICE_MS;
    do {
      if ((await this.steps.next()).done) return true;
    } while (this.now() < until);
    return false;
  }

  private async *read(core: EngineCore, bodies: readonly BodyState[]) {
    for (const body of bodies) {
      const { shape } = body;
      const fp = await core.fingerprints(shape);
      if (!fp) throw new Unreadable(body.id);
      const faces: (ConnectorGeometry | null)[] = [];
      for (let index = 0; index < fp.faces.length; index++) {
        faces.push(connectorOf(await subGeometry(core, { shape, kind: 'face', index })));
        yield;
      }
      const edges: (ConnectorGeometry | null)[] = [];
      for (const [index, e] of fp.edges.entries()) {
        // Other curves would be meshed for an anchor polyline, which no mate uses.
        const exact = e.curve === 'line' || e.curve === 'circle';
        edges.push(
          exact ? connectorOf(await subGeometry(core, { shape, kind: 'edge', index })) : null,
        );
        yield;
      }
      const vertexNames: string[] = [];
      const at: number[] = [];
      for (const n of primaryNaming(body.naming)) {
        const v = n.kind === 'vertex' ? fp.vertices[n.index] : undefined;
        if (!v) continue;
        vertexNames.push(n.name);
        at.push(...v.point);
      }
      this.out.push({
        bodyId: body.id,
        faces: packConnectors(faces),
        edges: packConnectors(edges),
        vertexNames,
        vertices: new Float64Array(at),
      });
    }
  }
}

/** The kernel could not read this body. */
export class Unreadable extends Error {
  constructor(readonly bodyId: string) {
    super(`Body ${bodyId} could not be read`);
  }
}

export const connectorTransferables = (c: PartConnectors): ArrayBuffer[] =>
  c.bodies.flatMap((b) =>
    [b.faces.kinds, b.faces.values, b.edges.kinds, b.edges.values, b.vertices].map(
      (a) => a.buffer as ArrayBuffer,
    ),
  );
