// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * M6 fuzz: random concurrent edits of one assembly, three-way merged. For every pair:
 *  - the merged and the resolved documents are valid and in normal form;
 *  - swapping the sides swaps the conflicts, and taking theirs everywhere gives the swapped merge;
 *  - nothing is lost silently: a component or mate a side added is there, and one a side changed is
 *    there as changed, or a conflict names it;
 *  - a merge that needs attention where neither side did says so in its notes.
 * Seeded (`FUZZ_SEED`, default 2027) so a failure names a reproducible pair.
 */

import type { Mate, WrenDoc } from '@wren-cad/contracts';
import { assemblyProblems, canonicalJson, normalizeAssembly } from '@wren-cad/document';
import { describe, expect, it } from 'vitest';
import { conflictSummary, docDiffer, docMerger, mergeNotes } from '../src';
import { ASM, asm, assemblyDoc, at, edit, instance, mate } from './support/assemblies';
import { id, problems } from './support/fixtures';

const SEED = Number(process.env.FUZZ_SEED ?? 2027);
const PAIRS = 300;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomEdits(doc: WrenDoc, rand: () => number, firstId: number, count: number): WrenDoc {
  let next = firstId;
  const pick = <T>(xs: readonly T[]): T | undefined => xs[Math.floor(rand() * xs.length)];
  const n = () => Math.floor(rand() * 100);
  const step = (d: WrenDoc): WrenDoc => {
    const a = asm(d);
    const i = pick(a.instances);
    const m = pick(a.mates);
    const other = pick(a.instances);
    const folder = pick(a.folders ?? []);
    switch (Math.floor(rand() * 13)) {
      case 0: {
        const added = instance(id(next++), `Pin ${next}`);
        return edit(d, { kind: 'addInstances', instances: [added], index: 0 });
      }
      case 1:
        return i ? edit(d, { kind: 'removeInstances', instanceIds: [i.id] }) : d;
      case 2:
      case 3:
        return i ? edit(d, { kind: 'placeInstances', poses: { [i.id]: at(n(), n(), n()) } }) : d;
      case 4:
        return i
          ? edit(d, { kind: 'updateInstances', instances: [{ ...i, hidden: rand() < 0.5 }] })
          : d;
      case 5:
        return i
          ? edit(d, { kind: 'updateInstances', instances: [{ ...i, name: `Name ${n()}` }] })
          : d;
      case 6:
        return i
          ? edit(d, {
              kind: 'moveInstance',
              instanceId: i.id,
              toIndex: Math.floor(rand() * a.instances.length),
            })
          : d;
      case 7:
      case 8:
        return i && other
          ? edit(d, { kind: 'addMate', mate: mate(id(next++), `Mate ${next}`, i.id, other.id) })
          : d;
      case 9: {
        const over: Partial<Mate> =
          rand() < 0.5
            ? { offset: rand() < 0.5 ? { distance: `${n()}mm` } : { angle: `${n()}deg` } }
            : { flip: rand() < 0.5 };
        return m ? edit(d, { kind: 'updateMate', mate: { ...m, ...over } }) : d;
      }
      case 10:
        return m ? edit(d, { kind: 'removeMates', mateIds: [m.id] }) : d;
      case 11:
        return edit(d, {
          kind: 'addAssemblyFolder',
          folder: { id: id(next++), name: `Folder ${next}`, of: 'instances' },
          members: i ? [i.id] : [],
        });
      default: {
        if (!folder) return d;
        if (rand() < 0.4) return edit(d, { kind: 'removeAssemblyFolder', folderId: folder.id });
        const members = i ? [i.id] : [];
        return edit(d, { kind: 'fileInAssemblyFolder', members, folderId: folder.id });
      }
    }
  };
  let out = doc;
  for (let k = 0; k < count; k++) out = step(out);
  return out;
}

const key = (doc: WrenDoc) =>
  assemblyProblems(doc, ASM).map((p) => `${p.kind} ${p.instanceId ?? p.mateId}`);

describe('assembly merge fuzz', () => {
  it(`keeps every edit over ${PAIRS} random pairs (seed ${SEED})`, () => {
    let conflicted = 0;
    let attention = 0;
    for (let pair = 0; pair < PAIRS; pair++) {
      const tag = `pair ${pair}, seed ${SEED}`;
      const rand = mulberry32(SEED * 7919 + pair);
      const base = randomEdits(assemblyDoc(), rand, 1000, Math.floor(rand() * 4));
      const ours = randomEdits(base, rand, 3000, 1 + Math.floor(rand() * 5));
      const theirs = randomEdits(base, rand, 5000, 1 + Math.floor(rand() * 5));
      const r = docMerger.merge(base, ours, theirs);
      const s = docMerger.merge(base, theirs, ours);
      expect(problems(r.doc), tag).toEqual([]);
      for (const a of r.doc.assemblies) expect(normalizeAssembly(a), tag).toBe(a);

      expect(s.conflicts.map((c) => c.id).sort(), tag).toEqual(r.conflicts.map((c) => c.id).sort());
      const taken = docMerger.resolve(
        r,
        r.conflicts.map((c) => ({ conflictId: c.id, take: 'theirs' as const })),
      );
      expect(problems(taken), tag).toEqual([]);
      expect(canonicalJson(taken), `${tag}: theirs = swapped`).toBe(canonicalJson(s.doc));

      const inConflict = (x: string) => r.conflicts.some((c) => c.path.includes(x));
      const [b, m] = [asm(base), asm(r.doc)];
      for (const [side, away] of [
        [asm(ours), asm(theirs)],
        [asm(theirs), asm(ours)],
      ] as const) {
        for (const coll of ['instances', 'mates'] as const) {
          for (const x of side[coll] as { id: string }[]) {
            const [was, got, there] = [b, m, away].map((d) =>
              (d[coll] as { id: string }[]).find((y) => y.id === x.id),
            );
            if (inConflict(x.id)) continue;
            // A folder that is gone lets go of its members (and says so).
            const plain = (v: object | undefined) =>
              v && canonicalJson({ ...v, folderId: undefined });
            if (!was) expect(plain(got), `${tag}: added ${x.id}`).toBe(plain(x));
            else if (plain(was) !== plain(x)) {
              expect(got, `${tag}: changed ${x.id}`).toBeDefined();
              if (plain(there) === plain(was)) {
                expect(plain(got), `${tag}: changed ${x.id}`).toBe(plain(x));
              }
            }
          }
        }
      }

      const known = new Set([...key(ours), ...key(theirs)]);
      const fresh = key(r.doc).filter((k) => !known.has(k));
      const said = mergeNotes(r).filter((n) => n.kind === 'assemblyNeedsAttention');
      expect(said.length, tag).toBe(fresh.length);
      for (const text of [
        ...mergeNotes(r).map((n) => n.summary),
        ...r.conflicts.map(conflictSummary),
        ...docDiffer.diff(base, r.doc).map((c) => c.summary),
      ]) {
        expect(text, tag).not.toMatch(/undefined|01J0|\[object/);
      }
      if (r.conflicts.length > 0) conflicted++;
      if (fresh.length > 0) attention++;
    }
    expect(conflicted).toBeGreaterThan(20);
    expect(attention).toBeGreaterThan(5);
  }, 60_000); // under 2 s locally; a loaded CI runner took over the 5 s default
});
