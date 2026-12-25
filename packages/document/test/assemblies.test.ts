// SPDX-License-Identifier: GPL-3.0-or-later
import type { Assembly, WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  assemblyContains,
  assemblyProblems,
  migrateDoc,
  newDoc,
  normalizeAssembly,
  resolveInstancePath,
  usesDrawingFeatures,
  validateDoc,
} from '../src';
import { ASM, id, instance, ref, req, sampleDoc } from './fixtures';

const asmOf = (doc: WrenDoc, aid = ASM.asm): Assembly =>
  req(doc.assemblies.find((a) => a.id === aid));

/** `sampleDoc()` with ‘Asm’ changed by hand, as a file someone edited would be. */
function edited(change: (a: Assembly, doc: WrenDoc) => void): WrenDoc {
  const doc = sampleDoc();
  change(asmOf(doc), doc);
  return doc;
}

describe('validateDoc on assemblies', () => {
  it('accepts every member of the contract', () => {
    expect(validateDoc(sampleDoc())).toEqual([]);
  });

  it.each<[string, (a: Assembly) => void, RegExp]>([
    ['no instance list', (a) => Object.assign(a, { instances: undefined }), /instances/],
    [
      'a source of no kind',
      (a) => Object.assign(req(a.instances[0]).of, { kind: 'x' }),
      /of\.kind/,
    ],
    [
      'a stretched placement',
      (a) => Object.assign(req(a.instances[0]).placement, { z: [0, 0, 2] }),
      /unit vectors at right angles/,
    ],
    [
      'a sheared placement',
      (a) => Object.assign(req(a.instances[0]).placement, { x: [Math.SQRT1_2, 0, Math.SQRT1_2] }),
      /unit vectors at right angles/,
    ],
    ['an unknown mate type', (a) => Object.assign(req(a.mates[0]), { type: 'gear' }), /type/],
    [
      'a mate ref without its instance',
      (a) => Object.assign(req(a.mates[0]).a, { ref: ref('F12:top') }),
      /needs the path of the instance/,
    ],
    ['an empty path', (a) => Object.assign(req(a.mates[0]).a.ref, { path: [] }), /not be empty/],
    [
      'a number for an offset',
      (a) => Object.assign(req(a.mates[0]), { offset: { distance: 4 } }),
      /offset\.distance/,
    ],
    [
      'a folder of neither kind',
      (a) => Object.assign(req(a.folders?.[0]), { of: 'parts' }),
      /folders\[0\]\.of/,
    ],
    [
      'an active configuration that is not there',
      (a) => Object.assign(a, { activeConfigurationId: 'gone' }),
      /activeConfigurationId/,
    ],
    [
      'an explode step without a distance',
      (a) => Object.assign(req(a.explodedViews?.[0]?.steps[0]), { distance: 40 }),
      /steps\[0\]\.distance/,
    ],
    [
      'an id used twice',
      (a) => Object.assign(req(a.instances[1]), { id: ASM.base }),
      /duplicate id/,
    ],
  ])('refuses %s', (_, change, message) => {
    expect(validateDoc(edited(change)).join('\n')).toMatch(message);
  });

  it('never throws on nonsense', () => {
    for (const junk of [null, 5, 'x', {}, { id: 'a', name: 'b', instances: [null], mates: [3] }]) {
      expect(validateDoc({ ...newDoc(), assemblies: [junk] }).length).toBeGreaterThan(0);
      expect(migrateDoc({ ...newDoc(), assemblies: [junk] }).ok).toBe(false);
    }
  });
});

describe('loading', () => {
  it('keeps a document in normal form as it is', () => {
    const doc = sampleDoc();
    expect(normalizeAssembly(asmOf(doc))).toBe(asmOf(doc));
    const r = migrateDoc(doc);
    expect(r.ok && r.doc).toEqual(doc);
  });

  it('sorts the sets and drops what points at nothing', () => {
    const doc = edited((a) => {
      a.mates.reverse();
      a.folders?.reverse();
      req(a.instances[0]).folderId = ASM.joints; // a folder of mates
      req(a.mates[0]).folderId = 'gone';
      req(a.configurations?.[0]).instances = { gone: { suppressed: true } };
      req(a.explodedViews?.[0]).steps[0]?.instances.push('gone');
    });
    const r = migrateDoc(doc);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const want = sampleDoc();
    delete asmOf(want).configurations?.[0]?.instances;
    expect(r.doc).toEqual(want);
  });

  it('opens a project whose part, configuration or instance is gone, or that is circular', () => {
    const doc = edited((_, d) => {
      d.parts.pop();
      asmOf(d, ASM.sub).instances.push({
        ...instance(id(612), 'Loop', ''),
        of: { kind: 'assembly', assemblyId: ASM.asm },
      });
    });
    expect(migrateDoc(doc).ok).toBe(true);
  });

  it('knows that annotations on an assembly need the drawing support', () => {
    const bare = { ...sampleDoc(), parts: [], drawings: [] } as Partial<WrenDoc>;
    delete bare.drawingDefaults;
    expect(usesDrawingFeatures(bare as Record<string, unknown>)).toBe(true);
    for (const a of bare.assemblies ?? []) delete a.annotations;
    expect(usesDrawingFeatures(bare as Record<string, unknown>)).toBe(false);
  });
});

describe('instance paths', () => {
  it('lead through sub-assemblies, adding up the placements', () => {
    const r = resolveInstancePath(sampleDoc(), ASM.asm, [ASM.pair, ASM.subB]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.instance.id).toBe(ASM.subB);
    expect(r.value.source.id).toBe(id(4));
    // Block 2 is 10 along Pair's x, which points along the assembly's y.
    expect(r.value.frame.origin).toEqual([0, 10, 100]);
    expect(r.value.frame.z).toEqual([1, 0, 0]);
  });

  it('never settle for something near: a path that breaks says why', () => {
    const doc = sampleDoc();
    const why = (path: string[]) => {
      const r = resolveInstancePath(doc, ASM.asm, path);
      return r.ok ? 'ok' : r.reason;
    };
    expect(why([])).toMatch(/No component/);
    expect(why(['gone'])).toMatch(/no longer there/);
    expect(why([ASM.pair, 'gone'])).toMatch(/no longer there/);
    expect(why([ASM.base, ASM.subB])).toMatch(/no longer there/); // a part has no instances
    doc.parts.pop();
    expect(why([ASM.pair, ASM.subB])).toMatch(/not in this project/);
  });

  it('containment ends on a circular project', () => {
    const doc = sampleDoc();
    expect(assemblyContains(doc, ASM.asm, ASM.sub)).toBe(true);
    expect(assemblyContains(doc, ASM.sub, ASM.asm)).toBe(false);
    asmOf(doc, ASM.sub).instances.push({
      ...instance(id(612), 'Loop', ''),
      of: { kind: 'assembly', assemblyId: ASM.sub },
    });
    expect(assemblyContains(doc, ASM.sub, ASM.asm)).toBe(false);
  });
});

describe('assemblyProblems', () => {
  const kinds = (doc: WrenDoc, aid = ASM.asm) => assemblyProblems(doc, aid).map((p) => p.kind);

  it('has nothing to say about a sound assembly, or one that is not there', () => {
    expect(assemblyProblems(sampleDoc(), ASM.asm)).toEqual([]);
    expect(assemblyProblems(sampleDoc(), 'gone')).toEqual([]);
  });

  it('names a missing part and the mates that lose their hold with it', () => {
    const doc = sampleDoc();
    doc.parts.pop(); // Block 1, and both blocks of ‘Pair’
    expect(assemblyProblems(doc, ASM.asm)).toEqual([
      expect.objectContaining({ kind: 'sourceMissing', instanceId: ASM.block }),
      expect.objectContaining({ kind: 'instanceMissing', mateId: ASM.mate }),
      expect.objectContaining({ kind: 'instanceMissing', mateId: ASM.hinge }),
    ]);
    expect(kinds(doc, ASM.sub)).toEqual(['sourceMissing', 'sourceMissing', 'instanceMissing']);
  });

  it('names a deleted configuration, a circle, and a mate that holds nothing', () => {
    const doc = edited((a, d) => {
      req(a.instances[0]).configurationId = 'gone';
      Object.assign(req(a.mates[0]).b.ref, { path: [ASM.block] });
      asmOf(d, ASM.sub).instances.push({
        ...instance(id(612), 'Loop', ''),
        of: { kind: 'assembly', assemblyId: ASM.asm },
      });
    });
    expect(kinds(doc)).toEqual(['configurationMissing', 'cycle', 'sameInstance']);
    expect(kinds(doc, ASM.sub)).toEqual(['cycle']);
  });
});
