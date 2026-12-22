// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  analyzeStl,
  detectMeshFormat,
  IoError,
  import3mf,
  importGlb,
  importMesh,
  importObj,
  importStl,
  meshToStl,
  to3mf,
  toGlb,
} from '../src';
import { boxMesh } from './helpers';

const fx = (n: string): Uint8Array =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url))));
const enc = new TextEncoder();

function expectIoError(fn: () => unknown, code?: string) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(IoError);
    if (code) expect((e as IoError).code).toBe(code);
    return;
  }
  throw new Error('expected IoError');
}

describe('STL import', () => {
  it('ASCII fixture', () => {
    const [b] = importStl(fx('tetra.stl'), { name: 'tetra' });
    expect(b?.mesh.indices.length).toBe(12);
    expect(b?.mesh.faceRanges).toEqual(Uint32Array.from([0, 4]));
    expect(b?.mesh.edgePositions.length).toBe(0);
    expect(b?.mesh.bbox).toEqual({ min: [0, 0, 0], max: [1, 1, 1] });
    expect(analyzeStl(fx('tetra.stl')).volume).toBeCloseTo(1 / 6, 9);
  });
  it('binary round trip keeps geometry', () => {
    const bin = meshToStl([{ mesh: boxMesh(10, 20, 30) }]);
    const [b] = importStl(bin);
    expect(b?.mesh.bbox).toEqual({ min: [0, 0, 0], max: [10, 20, 30] });
    expect(b?.mesh.normals.length).toBe(b?.mesh.positions.length);
    expect(analyzeStl(meshToStl([{ mesh: b?.mesh as never }])).volume).toBeCloseTo(6000, 6);
  });
  it('ASCII keywords in upper case', () => {
    const upper = enc.encode(new TextDecoder().decode(fx('tetra.stl')).toUpperCase());
    expect(analyzeStl(upper).volume).toBeCloseTo(1 / 6, 9);
  });
  it('binary with extra bytes at the end, also when its header says “solid”', () => {
    const bin = meshToStl([{ mesh: boxMesh(10, 20, 30) }]);
    const longer = new Uint8Array(bin.length + 7);
    longer.set(bin);
    expect(analyzeStl(longer).volume).toBeCloseTo(6000, 6);
    longer.fill(0x20, 0, 80);
    longer.set(enc.encode('solid part'));
    expect(analyzeStl(longer).volume).toBeCloseTo(6000, 6);
  });
  it('rejects junk with clear errors', () => {
    expectIoError(() => importStl(fx('two-vertex-facet.stl')), 'malformed');
    expectIoError(() => importStl(fx('nan.stl')), 'malformed');
    expectIoError(() => importStl(fx('junk.bin')), 'malformed');
    expectIoError(() => importStl(new Uint8Array(10)), 'malformed');
    expectIoError(() => importStl(enc.encode('solid x\nendsolid x\n')), 'empty');
  });
  it('binary header lying about triangle count is rejected, not allocated', () => {
    const b = new Uint8Array(84 + 50);
    new DataView(b.buffer).setUint32(80, 0xffffffff, true);
    expectIoError(() => importStl(b), 'malformed');
  });
  it('enforces size and triangle caps', () => {
    const bin = meshToStl([{ mesh: boxMesh(1, 1, 1) }]);
    expectIoError(() => importStl(bin, { limits: { maxBytes: 100 } }), 'too-large');
    expectIoError(() => importStl(bin, { limits: { maxTriangles: 5 } }), 'too-large');
    const asc = meshToStl([{ mesh: boxMesh(1, 1, 1) }], { binary: false });
    expectIoError(() => importStl(asc, { limits: { maxTriangles: 5 } }), 'too-large');
  });
});

describe('OBJ import', () => {
  it('fan-triangulates quads and uses vn', () => {
    const [b] = importObj(fx('cube.obj'));
    expect(b?.name).toBe('Cube');
    expect((b?.mesh.indices.length ?? 0) / 3).toBe(12);
    expect(b?.mesh.bbox).toEqual({ min: [0, 0, 0], max: [10, 10, 10] });
    expect(Array.from(b?.mesh.normals.slice(0, 3) ?? [])).toEqual([0, 0, -1]);
    const a = analyzeStl(meshToStl([{ mesh: b?.mesh as never }]));
    expect(a.watertight).toBe(true);
    expect(a.volume).toBeCloseTo(1000, 6);
  });
  it('splits objects and supports negative indices', () => {
    const r = importObj(fx('negative.obj'));
    expect(r.map((b) => b.name)).toEqual(['Two', 'Other']);
    expect(r[0]?.mesh.indices.length).toBe(6);
  });
  it('fills a concave polygon without spilling outside it', () => {
    // An L of area 3 (counter-clockwise), starting at a corner a fan would get wrong.
    const l = [
      [2, 1],
      [1, 1],
      [1, 2],
      [0, 2],
      [0, 0],
      [2, 0],
    ];
    const text = `${l.map(([x, y]) => `v ${x} ${y} 0`).join('\n')}\nf 1 2 3 4 5 6\n`;
    const [b] = importObj(text);
    const { positions: p, indices } = (b as NonNullable<typeof b>).mesh;
    let area = 0;
    for (let t = 0; t < indices.length; t += 3) {
      const [i, j, k] = [0, 1, 2].map((c) => (indices[t + c] as number) * 3) as [
        number,
        number,
        number,
      ];
      const at = (a: number, c: number) => p[a + c] as number;
      const signed =
        ((at(j, 0) - at(i, 0)) * (at(k, 1) - at(i, 1)) -
          (at(j, 1) - at(i, 1)) * (at(k, 0) - at(i, 0))) /
        2;
      expect(signed).toBeGreaterThan(0);
      area += signed;
    }
    expect(area).toBeCloseTo(3, 6);
  });
  it('joins lines continued with a backslash', () => {
    const [b] = importObj('v 0 0 0\nv 1 0 0\nv 1 1 \\\n 0\nv 0 1 0\nf 1 2 \\\r\n 3 4\n');
    expect(b?.mesh.indices.length).toBe(6);
  });
  it('rejects bad indices, empty and size', () => {
    expectIoError(() => importObj(fx('bad-index.obj')), 'malformed');
    expectIoError(() => importObj('# nothing\n'), 'empty');
    expectIoError(() => importObj('f 1 2\n'), 'malformed');
    expectIoError(() => importObj(fx('cube.obj'), { limits: { maxBytes: 10 } }), 'too-large');
    expectIoError(() => importObj(fx('cube.obj'), { limits: { maxTriangles: 3 } }), 'too-large');
  });
});

describe('3MF import', () => {
  it('reads back what we write', () => {
    const out = import3mf(
      to3mf(
        [
          { name: 'A', mesh: boxMesh(10, 20, 30) },
          { name: 'B', mesh: boxMesh(1, 1, 1, 5, 5, 5) },
        ],
        'millimeter',
      ),
    );
    expect(out.map((b) => b.name)).toEqual(['A', 'B']);
    expect(out[0]?.mesh.bbox).toEqual({ min: [0, 0, 0], max: [10, 20, 30] });
    expect((out[0]?.mesh.indices.length ?? 0) / 3).toBe(12);
    expect(analyzeStl(meshToStl([{ mesh: out[0]?.mesh as never }])).volume).toBeCloseTo(6000, 4);
  });

  const tri =
    '<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh>';
  const pkg = (model: string, extra: Record<string, Uint8Array> = {}) =>
    zipSync({
      '_rels/.rels': enc.encode(
        '<Relationships xmlns="r"><Relationship Target="/3D/3dmodel.model" Id="r" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
      ),
      '3D/3dmodel.model': enc.encode(model),
      ...extra,
    });

  it('slicer-style: components, transforms, inch units, namespaces, comments', () => {
    const model = `<?xml version="1.0"?><!-- slicer --><model unit="inch" xmlns="x" xmlns:p="p">
      <resources>
        <object id="1" type="model">${tri}</object>
        <object id="2" type="model" name="Asm"><components>
          <component objectid="1" transform="1 0 0 0 1 0 0 0 1 1 0 0"/>
          <component objectid="1" transform="1 0 0 0 1 0 0 0 1 0 2 0"/>
        </components></object>
      </resources>
      <build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 3" p:uuid="u"/></build></model>`;
    const out = import3mf(pkg(model));
    expect(out).toHaveLength(1);
    expect(out[0]?.name).toBe('Asm');
    expect((out[0]?.mesh.indices.length ?? 0) / 3).toBe(2);
    const b = out[0]?.mesh.bbox;
    expect(b?.min[0]).toBeCloseTo(0, 5);
    expect(b?.max[0]).toBeCloseTo(2 * 25.4, 4); // second tri x up to 1in, first shifted 1in
    expect(b?.max[1]).toBeCloseTo(3 * 25.4, 4);
    expect(b?.min[2]).toBeCloseTo(3 * 25.4, 4);
  });
  it('a mirrored build item keeps its outside out', () => {
    const plain = to3mf([{ name: 'A', mesh: boxMesh(10, 20, 30) }], 'millimeter');
    const files = unzipSync(plain);
    const model = new TextDecoder().decode(files['3D/3dmodel.model']);
    const mirrored = model.replace(/<item ([^>]*?)\/>/, (_, attrs: string) => {
      const rest = attrs.replace(/transform="[^"]*"/, '').trim();
      return `<item ${rest} transform="-1 0 0 0 1 0 0 0 1 0 0 0"/>`;
    });
    expect(mirrored).toContain('transform="-1');
    const [b] = import3mf(pkg(mirrored));
    expect(b?.mesh.bbox.min[0]).toBeCloseTo(-10, 5);
    expect(analyzeStl(meshToStl([{ mesh: b?.mesh as never }])).volume).toBeCloseTo(6000, 4);
  });
  it('a build item may name an object in another part of the package (p:path)', () => {
    const [b] = import3mf(
      pkg(
        '<model xmlns:p="p"><resources/><build><item p:path="/3D/Objects/a.model" objectid="7"/></build></model>',
        {
          '3D/Objects/a.model': enc.encode(
            `<model><resources><object id="7" type="model" name="Far">${tri}</object></resources></model>`,
          ),
        },
      ),
    );
    expect(b?.name).toBe('Far');
  });
  it('without build items imports model objects', () => {
    const out = import3mf(
      pkg(
        `<model unit="millimeter"><resources><object id="1" type="model">${tri}</object></resources></model>`,
      ),
    );
    expect(out).toHaveLength(1);
  });
  it('rejects malformed packages', () => {
    expectIoError(() => import3mf(fx('junk.bin')), 'malformed');
    expectIoError(() => import3mf(zipSync({ 'a.txt': enc.encode('hi') })), 'malformed');
    expectIoError(
      () =>
        import3mf(
          pkg(
            `<model><resources><object id="1">${tri.replace('v3="2"', 'v3="7"')}</object></resources><build><item objectid="1"/></build></model>`,
          ),
        ),
      'malformed',
    );
    expectIoError(
      () =>
        import3mf(pkg('<model><resources></resources><build><item objectid="4"/></build></model>')),
      'malformed',
    );
    expectIoError(() => import3mf(pkg('<model><resources></resources></model>')), 'empty');
    expectIoError(
      () =>
        import3mf(
          pkg(
            `<model><resources><object id="1">${tri}</object></resources><build><item objectid="1"/></build></model>`,
          ),
          { limits: { maxTriangles: 0 } },
        ),
      'too-large',
    );
  });
  it('guards against zip bombs via entry size', () => {
    const big = pkg(`<model>${' '.repeat(2_000_000)}</model>`);
    expectIoError(() => import3mf(big, { limits: { maxBytes: 1_000_000 } }), 'too-large');
  });
  it('detects self-referencing components', () => {
    const model = `<model><resources><object id="1"><components><component objectid="1"/></components></object></resources><build><item objectid="1"/></build></model>`;
    expectIoError(() => import3mf(pkg(model)), 'malformed');
  });
});

describe('GLB import', () => {
  it('round-trips our exporter (mm -> m -> mm), multiple bodies', () => {
    const out = importGlb(
      toGlb([
        { name: 'A', mesh: boxMesh(10, 20, 30) },
        { name: 'B', mesh: boxMesh(1, 1, 1, 100, 0, 0) },
      ]),
    );
    expect(out.map((b) => b.name)).toEqual(['A', 'B']);
    const bb = out[0]?.mesh.bbox;
    expect(bb?.max[0]).toBeCloseTo(10, 4);
    expect(bb?.max[2]).toBeCloseTo(30, 4);
    expect(out[1]?.mesh.bbox.min[0]).toBeCloseTo(100, 4);
    expect((out[0]?.mesh.indices.length ?? 0) / 3).toBe(12);
    // normals kept from file
    expect(Array.from(out[0]?.mesh.normals.slice(0, 3) ?? [])).toEqual([0, 0, -1]);
  });
  /** `toGlb` output with its JSON chunk edited. */
  const withJson = (
    base: Uint8Array,
    // biome-ignore lint/suspicious/noExplicitAny: free-form glTF JSON
    edit: (json: any) => void,
  ): Uint8Array => {
    const jl = new DataView(base.buffer, base.byteOffset).getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(base.subarray(20, 20 + jl)));
    edit(json);
    const js = enc.encode(JSON.stringify(json));
    const padded = new Uint8Array((js.length + 3) & ~3).fill(0x20);
    padded.set(js);
    const rest = base.subarray(20 + jl);
    const out = new Uint8Array(20 + padded.length + rest.length);
    out.set(base.subarray(0, 12));
    const dv = new DataView(out.buffer);
    dv.setUint32(8, out.length, true);
    dv.setUint32(12, padded.length, true);
    dv.setUint32(16, 0x4e4f534a, true);
    out.set(padded, 20);
    out.set(rest, 20 + padded.length);
    return out;
  };
  const volume = (mesh: unknown) => analyzeStl(meshToStl([{ mesh: mesh as never }])).volume;
  const box = () => toGlb([{ name: 'A', mesh: boxMesh(10, 20, 30) }]);

  it('applies node transforms (TRS and matrix, nested)', () => {
    const [b] = importGlb(
      withJson(toGlb([{ name: 'A', mesh: boxMesh(1, 1, 1) }]), (json) => {
        json.nodes = [
          { name: 'parent', translation: [1, 0, 0], scale: [2, 2, 2], children: [1] },
          { name: 'child', mesh: 0, translation: [0, 1, 0] },
        ];
        json.scenes = [{ nodes: [0] }];
      }),
    );
    // Child 1 m up glTF's Y, which is Wren's Z; box 1 mm; parent scale 2 and 1 m along X.
    expect(b?.name).toBe('child');
    expect(b?.mesh.bbox.min[0]).toBeCloseTo(1000, 3);
    expect(b?.mesh.bbox.min[2]).toBeCloseTo(2000, 3);
    expect(b?.mesh.bbox.max[0]).toBeCloseTo(1002, 3);
  });
  it('turns Y-up files upright, and leaves Wren’s older Z-up files and documents alone', () => {
    const size = (m: { bbox: { min: number[]; max: number[] } } | undefined) =>
      m?.bbox.max.map((v, i) => Math.round(v - (m.bbox.min[i] as number)));
    const foreign = withJson(box(), (json) => {
      json.asset.generator = 'Blender';
    });
    expect(size(importGlb(foreign)[0]?.mesh)).toEqual([10, 20, 30]);
    // The raw coordinates of the same bytes: 30 along Y.
    expect(size(importGlb(foreign, { upAxis: 'z' })[0]?.mesh)).toEqual([10, 30, 20]);
    const legacy = withJson(box(), (json) => {
      json.asset.generator = 'Wren';
    });
    expect(size(importGlb(legacy)[0]?.mesh)).toEqual([10, 30, 20]);
  });
  it('a mirrored or unevenly scaled node keeps its outside out and its normals right', () => {
    const [b] = importGlb(
      withJson(box(), (json) => {
        json.nodes[0].scale = [-1, 2, 1];
      }),
    );
    expect(volume(b?.mesh)).toBeCloseTo(12_000, 1);
    const { positions: p, normals: n, indices } = (b as NonNullable<typeof b>).mesh;
    for (let t = 0; t < indices.length; t += 3) {
      const [i, j, k] = [0, 1, 2].map((c) => (indices[t + c] as number) * 3) as [
        number,
        number,
        number,
      ];
      const e = (a: number, c: number) => (p[a + c] as number) - (p[i + c] as number);
      const facet = [
        e(j, 1) * e(k, 2) - e(j, 2) * e(k, 1),
        e(j, 2) * e(k, 0) - e(j, 0) * e(k, 2),
        e(j, 0) * e(k, 1) - e(j, 1) * e(k, 0),
      ];
      const dot = facet.reduce((sum, v, c) => sum + v * (n[i + c] as number), 0);
      expect(dot / Math.hypot(...facet)).toBeCloseTo(1, 4);
    }
  });
  it('says that a compressed file is compressed instead of importing an empty body', () => {
    const packed = withJson(box(), (json) => {
      json.extensionsRequired = ['KHR_draco_mesh_compression'];
      const prim = json.meshes[0].primitives[0];
      prim.extensions = { KHR_draco_mesh_compression: { bufferView: 0, attributes: {} } };
      for (const a of json.accessors) delete a.bufferView;
    });
    expectIoError(() => importGlb(packed), 'unsupported');
    expect(() => importGlb(packed)).toThrow(/Draco/);
  });
  it('rejects junk', () => {
    expectIoError(() => importGlb(fx('junk.bin')), 'malformed');
    expectIoError(() => importGlb(new Uint8Array(4)), 'malformed');
    const good = toGlb([{ name: 'A', mesh: boxMesh(1, 1, 1) }]);
    expectIoError(() => importGlb(good.subarray(0, good.length - 40)), 'malformed');
    const bad = good.slice();
    new DataView(bad.buffer).setUint32(4, 1, true);
    expectIoError(() => importGlb(bad), 'unsupported');
    expectIoError(() => importGlb(toGlb([])), 'empty');
    expectIoError(() => importGlb(good, { limits: { maxTriangles: 3 } }), 'too-large');
  });
});

describe('importMesh dispatch', () => {
  it('detects formats by content then extension', () => {
    expect(detectMeshFormat(fx('tetra.stl'))).toBe('stl');
    expect(detectMeshFormat(meshToStl([{ mesh: boxMesh(1, 1, 1) }]))).toBe('stl');
    expect(detectMeshFormat(fx('cube.obj'), 'x.obj')).toBe('obj');
    expect(detectMeshFormat(fx('cube.obj'))).toBe('obj');
    expect(detectMeshFormat(to3mf([{ name: 'a', mesh: boxMesh(1, 1, 1) }], 'millimeter'))).toBe(
      '3mf',
    );
    expect(detectMeshFormat(toGlb([{ name: 'a', mesh: boxMesh(1, 1, 1) }]))).toBe('glb');
    expect(detectMeshFormat(fx('junk.bin'))).toBeUndefined();
  });
  it('imports and names by file', () => {
    expect(importMesh(fx('tetra.stl'), 'C:\\x\\part.stl')[0]?.name).toBe('part');
    expectIoError(() => importMesh(fx('junk.bin'), 'junk.bin'), 'unsupported');
  });
});
