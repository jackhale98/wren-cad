import type { MeshBuffers } from '@wren-cad/contracts';
import { importMesh } from '@wren-cad/io';
import { buildExportRequest } from '@wren-cad/ui';
import { describe, expect, it } from 'vitest';
import type { Modeling } from '../model/modeling';
import { exportMeshes } from './config-export';

const mesh = (): MeshBuffers => ({
  positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]),
  normals: new Float32Array(12),
  indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
  faceRanges: new Uint32Array([0, 4]),
  faceNames: ['f'],
  edgePositions: new Float32Array(),
  edgeRanges: new Uint32Array(),
  edgeNames: [],
  bbox: { min: [0, 0, 0], max: [10, 10, 10] },
});

describe('3MF and GLB export (audit 5.6)', () => {
  for (const target of ['3mf', 'glb'] as const) {
    it(`${target}: meshes the chosen bodies at the chosen quality`, async () => {
      const asked: unknown[] = [];
      const modeling: Pick<Modeling, 'bodyMeshes'> = {
        async bodyMeshes(partId, options) {
          asked.push([partId, options]);
          return { ok: true, value: [{ id: 'B', mesh: mesh() }] };
        },
      };
      const request = buildExportRequest({
        target,
        stlBinary: true,
        stlPerBody: false,
        quality: 'fine',
        bodies: ['B'],
        allBodies: 2,
      });
      const r = await exportMeshes(modeling, 'P', request, '#ff0000');
      expect(asked).toEqual([
        ['P', { bodies: ['B'], linearDeflection: 0.005, angularDeflection: 0.1 }],
      ]);
      if (!r.ok) throw new Error(r.error.message);
      expect(importMesh(r.value, `x.${target}`)[0]?.mesh.indices).toHaveLength(12);
    });
  }

  it('says why when the kernel cannot', async () => {
    const error = { code: 'INVALID_INPUT' as const, message: 'There are no bodies to export' };
    const request = buildExportRequest({
      target: '3mf',
      stlBinary: true,
      stlPerBody: false,
      quality: 'coarse',
    });
    const r = await exportMeshes(
      { bodyMeshes: async () => ({ ok: false, error }) },
      'P',
      request,
      undefined,
    );
    expect(r).toEqual({ ok: false, error });
  });
});
