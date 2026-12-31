// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Merging and comparing drawings of assemblies (M6 6.6, ADR-118): balloons, the parts list and
 * the exploded view of a view. The last test merges random concurrent edits, seeded
 * (`FUZZ_SEED`, default 2026).
 */

import type { Balloon, Command, Drawing, WrenDoc } from '@wren-cad/contracts';
import { canonicalJson } from '@wren-cad/document';
import { describe, expect, it } from 'vitest';
import {
  conflictSummary,
  docDiffer,
  docMerger,
  mergeNotes,
  type StructuralMergeConflict,
} from '../src';
import { ASM, assemblyDoc, I_BRACKET, I_PIN, I_PIN2, SUB, VIEW } from './support/assemblies';
import { drawing, sheet } from './support/drawings';
import { apply, id, problems } from './support/fixtures';

const SHOWN = id(500);
const S = id(501);
const FRONT = id(502);
const ISO = id(503);
const LIST = id(504);
const B1 = id(505);

const balloon = (bid: string, instance: string, viewId = ISO, x = 10): Balloon => ({
  id: bid,
  viewId,
  path: [instance],
  offset: [x, 20],
});

function shown(): Drawing {
  const { standard, projection, style, template } = drawing();
  return {
    id: SHOWN,
    name: 'Gearbox drawing',
    subject: { kind: 'assembly', assemblyId: ASM },
    standard,
    projection,
    units: 'mm',
    style,
    template,
    sheets: [sheet(S, 'Sheet 1')],
    views: [
      {
        id: FRONT,
        sheetId: S,
        kind: 'base',
        orientation: { kind: 'named', name: 'front' },
        layout: { kind: 'free', position: [120, 150] },
      },
      {
        id: ISO,
        sheetId: S,
        kind: 'iso',
        parentId: FRONT,
        corner: 'topRight',
        layout: { kind: 'free', position: [300, 150] },
      },
    ],
    placements: [],
    centerMarks: [],
    tables: [
      {
        id: LIST,
        sheetId: S,
        kind: 'partsList',
        position: [410, 60],
        anchor: 'bottomRight',
        columns: ['item', 'quantity', 'name'],
      },
    ],
    notes: [],
    balloons: [balloon(B1, I_BRACKET)],
  };
}

const base = (): WrenDoc => apply(assemblyDoc(), { kind: 'addDrawing', drawing: shown() });
const of = (doc: WrenDoc) => doc.drawings.find((d) => d.id === SHOWN) as Drawing;
const drawingId = SHOWN;
const add = (doc: WrenDoc, ...balloons: Balloon[]) =>
  apply(doc, { kind: 'addBalloons', drawingId, balloons });
const merge = (b: WrenDoc, o: WrenDoc, t: WrenDoc) => docMerger.merge(b, o, t);
const summaries = (a: WrenDoc, b: WrenDoc) => docDiffer.diff(a, b).map((c) => c.summary);
const editView = (doc: WrenDoc, vid: string, change: object) =>
  apply(doc, {
    kind: 'updateView',
    drawingId,
    view: { ...of(doc).views.find((v) => v.id === vid), ...change },
  } as Command);

describe('merging', () => {
  it('keeps the balloons both sides add, sorted by id', () => {
    const b = base();
    const o = add(b, balloon(id(510), I_PIN));
    const t = add(b, balloon(id(507), I_PIN2));
    for (const r of [merge(b, o, t), merge(b, t, o)]) {
      expect(r.conflicts).toEqual([]);
      expect(of(r.doc).balloons?.map((x) => x.id)).toEqual([B1, id(507), id(510)]);
      expect(problems(r.doc)).toEqual([]);
    }
  });

  it('keeps one when both sides put one on the same component, and says so', () => {
    const b = base();
    const r = merge(
      b,
      add(b, balloon(id(510), I_PIN, ISO, 30)),
      add(b, balloon(id(507), I_PIN, ISO, 40)),
    );
    expect(r.conflicts).toEqual([]);
    expect(of(r.doc).balloons?.map((x) => x.id)).toEqual([B1, id(507)]);
    expect(mergeNotes(r).map((n) => n.kind)).toEqual(['duplicateBalloonDropped']);
  });

  it('asks when one side deletes the view the other puts a balloon in', () => {
    const b = base();
    const o = apply(b, { kind: 'removeViews', drawingId, viewIds: [ISO] });
    const t = add(b, balloon(id(507), I_PIN));
    const r = merge(b, o, t);
    expect(r.conflicts).toHaveLength(1);
    const c = r.conflicts[0] as StructuralMergeConflict;
    expect(c).toMatchObject({ kind: 'modifiedDeleted', subject: { label: 'Isometric view' } });
    expect(conflictSummary(c)).toMatch(/1 balloon/);
    expect(c.dependents?.map((d) => d.subject.label).sort()).toEqual([
      'Balloon on Bracket 1 in Isometric view',
      'Balloon on Pin 1 in Isometric view',
    ]);
    const kept = docMerger.resolve(r, [{ conflictId: c.id, take: 'theirs' }]);
    expect(of(kept).balloons?.map((x) => x.id)).toEqual([B1, id(507)]);
    const gone = docMerger.resolve(r, [{ conflictId: c.id, take: 'ours' }]);
    expect(of(gone).views.map((v) => v.id)).toEqual([FRONT]);
    expect(of(gone).balloons).toBeUndefined();
    for (const doc of [kept, gone]) expect(problems(doc)).toEqual([]);
  });

  it('reports the balloons that went with a view nobody else touched', () => {
    const b = base();
    const o = apply(b, { kind: 'removeViews', drawingId, viewIds: [ISO] });
    const t = apply(b, { kind: 'updateDrawing', drawingId, changes: { name: 'Main' } });
    const r = merge(b, o, t);
    expect(r.conflicts).toEqual([]);
    expect(of(r.doc)).toMatchObject({ name: 'Main' });
    expect(mergeNotes(r).map((n) => n.summary)).toEqual([
      '1 balloon was removed with Isometric view',
    ]);
  });

  it('never mixes a part with an assembly in what a drawing shows', () => {
    const b = apply(base(), { kind: 'removeBalloons', drawingId, balloonIds: [B1] });
    const o = apply(b, {
      kind: 'updateDrawing',
      drawingId,
      changes: { subject: { kind: 'assembly', assemblyId: SUB } },
    });
    const part = b.parts[0]?.id as string;
    const t = apply(b, {
      kind: 'updateDrawing',
      drawingId,
      changes: { subject: { kind: 'part', partId: part } },
    });
    const r = merge(b, o, t);
    expect(r.conflicts.map((c) => c.path)).toEqual([`/drawings/${SHOWN}/subject`]);
    const theirs = docMerger.resolve(r, [{ conflictId: r.conflicts[0]?.id ?? '', take: 'theirs' }]);
    expect(of(theirs).subject).toEqual({ kind: 'part', partId: part });
  });
});

describe('comparing', () => {
  it('names the component of a balloon, the exploded view and the parts list', () => {
    const b = base();
    expect(summaries(b, add(b, balloon(id(507), I_PIN)))).toEqual([
      'Added balloon on Pin 1 in Isometric view',
    ]);
    expect(summaries(b, apply(b, { kind: 'removeBalloons', drawingId, balloonIds: [B1] }))).toEqual(
      ['Removed balloon on Bracket 1 in Isometric view'],
    );
    expect(summaries(b, apply(b, { kind: 'removeTable', drawingId, tableId: LIST }))).toEqual([
      'Removed parts list',
    ]);
    expect(summaries(b, editView(b, ISO, { explodedViewId: VIEW })).join()).toMatch(
      /^Isometric view: .*exploded view/,
    );
    const parts = apply(b, {
      kind: 'updateDrawing',
      drawingId,
      changes: { partsList: { level: 'parts' } },
    });
    expect(summaries(b, parts).join()).toMatch(/^Gearbox drawing: .*parts list/);
  });

  it('says so when the component is gone', () => {
    const b = base();
    const gone = apply(b, {
      kind: 'removeInstances',
      assemblyId: ASM,
      instanceIds: [I_BRACKET],
    });
    const moved = apply(gone, {
      kind: 'updateBalloons',
      drawingId,
      balloons: [balloon(B1, I_BRACKET, ISO, 99)],
    });
    expect(summaries(gone, moved).join()).toMatch(/^Balloon on a removed component in/);
  });
});

it('random concurrent edits: valid, symmetric, and no balloon lost without a word', () => {
  let seed = Number(process.env.FUZZ_SEED ?? 2026) >>> 0;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
  let last = 5000;
  const next = () => {
    last += 1 + Math.floor(rand() * 3);
    return id(last);
  };
  const edit = (doc: WrenDoc): WrenDoc => {
    const d = of(doc);
    if (d.views.length === 0) return doc;
    const view = pick(d.views);
    const old = d.balloons?.length ? pick(d.balloons) : undefined;
    const one = () => balloon(next(), pick([I_BRACKET, I_PIN, I_PIN2]), view.id, rand() * 50);
    const commands: (Command | undefined)[] = [
      { kind: 'addBalloons', drawingId, balloons: [one()] },
      { kind: 'addBalloons', drawingId, balloons: [one(), one()] },
      old && {
        kind: 'updateBalloons',
        drawingId,
        balloons: [{ ...old, offset: [rand() * 50, 1] }],
      },
      old && { kind: 'removeBalloons', drawingId, balloonIds: [old.id] },
      rand() < 0.4 ? { kind: 'removeViews', drawingId, viewIds: [view.id] } : undefined,
      {
        kind: 'addView',
        drawingId,
        view: { ...(shown().views[0] as Drawing['views'][number]), id: next() },
      },
      {
        kind: 'updateDrawing',
        drawingId,
        changes: { partsList: { level: pick(['top', 'parts'] as const) } },
      },
      {
        kind: 'removeInstances',
        assemblyId: ASM,
        instanceIds: [pick([I_BRACKET, I_PIN, I_PIN2])],
      },
    ];
    const command = pick(commands);
    try {
      return command ? apply(doc, command) : doc;
    } catch {
      return doc; // refused: a second balloon on a component, a component that is gone
    }
  };
  const side = (doc: WrenDoc) => {
    let out = doc;
    for (let n = 1 + Math.floor(rand() * 5); n > 0; n--) out = edit(out);
    return out;
  };
  let conflicted = 0;
  for (let i = 0; i < 200; i++) {
    const b = i % 3 === 0 ? side(base()) : base();
    const [o, t] = [side(b), side(b)];
    const r = merge(b, o, t);
    const swapped = merge(b, t, o);
    expect(problems(r.doc), `pair ${i}`).toEqual([]);
    expect(swapped.conflicts.map((c) => c.id).sort()).toEqual(r.conflicts.map((c) => c.id).sort());
    if (r.conflicts.length === 0) {
      expect(canonicalJson(swapped.doc), `pair ${i}`).toBe(canonicalJson(r.doc));
    } else {
      conflicted++;
      const theirs = docMerger.resolve(
        r,
        r.conflicts.map((c) => ({ conflictId: c.id, take: 'theirs' as const })),
      );
      expect(problems(theirs), `pair ${i}`).toEqual([]);
    }
    const said = JSON.stringify([
      mergeNotes(r),
      r.conflicts.map((c) => [c.path, (c as StructuralMergeConflict).dependents]),
    ]);
    const kept = new Set(of(r.doc).balloons?.map((x) => x.id));
    for (const [mine, other] of [
      [o, t],
      [t, o],
    ] as const) {
      for (const x of of(mine).balloons ?? []) {
        const was = of(b).balloons?.find((y) => y.id === x.id);
        const deleted =
          canonicalJson(was ?? null) === canonicalJson(x) &&
          !of(other).balloons?.some((y) => y.id === x.id);
        const twice = said.includes('duplicateBalloonDropped');
        expect(kept.has(x.id) || deleted || twice || said.includes(x.id), `pair ${i}`).toBe(true);
      }
    }
    for (const c of docDiffer.diff(b, r.doc)) expect(c.summary).not.toMatch(/undefined|01J0/);
  }
  expect(conflicted).toBeGreaterThan(5);
});

describe('annotations and components left whole (7, 59)', () => {
  const dim = (n: number) => ({
    id: id(n),
    kind: 'note' as const,
    origin: { kind: 'model' as const },
    refs: [{ name: 'F1:a', kind: 'face' as const, path: [I_PIN] }],
    text: `Text ${n}`,
  });
  const put = (doc: WrenDoc, n: number, viewId = ISO) =>
    apply(doc, {
      kind: 'addAnnotation',
      assemblyId: ASM,
      annotation: dim(n),
      place: {
        drawingId,
        placement: {
          id: id(n + 100),
          annotationId: id(n),
          viewId,
          layout: { kind: 'leader', attach: { kind: 'ref', index: 0 }, text: [10, 10] },
        },
      },
    } as Command);
  const ids = (doc: WrenDoc) =>
    doc.assemblies.find((a) => a.id === ASM)?.annotations?.map((a) => a.id);
  const uncut = (doc: WrenDoc, paths: string[][]) =>
    apply(doc, { kind: 'updateDrawing', drawingId, changes: { uncut: paths } });

  it('keeps what both sides add', () => {
    const b = base();
    const r = merge(b, put(b, 560), put(b, 550));
    expect(r.conflicts).toEqual([]);
    expect(ids(r.doc)).toEqual([id(550), id(560)]);
    expect(of(r.doc).placements).toHaveLength(2);
    expect(problems(r.doc)).toEqual([]);
  });

  it('asks when one side deletes the annotation the other moves', () => {
    const b = put(base(), 550);
    const o = apply(b, { kind: 'removeAnnotation', assemblyId: ASM, annotationIds: [id(550)] });
    const placement = of(b).placements[0] as Drawing['placements'][number];
    const t = apply(b, {
      kind: 'updatePlacements',
      drawingId,
      placements: [
        {
          ...placement,
          layout: { kind: 'leader', attach: { kind: 'ref', index: 0 }, text: [50, 50] },
        },
      ],
    } as Command);
    const r = merge(b, o, t);
    expect(r.conflicts).toHaveLength(1);
    const c = r.conflicts[0] as StructuralMergeConflict;
    expect(c.subject.label).toMatch(/Text 550/);
    for (const take of ['ours', 'theirs'] as const) {
      const doc = docMerger.resolve(r, [{ conflictId: c.id, take }]);
      expect(of(doc).placements).toHaveLength(take === 'ours' ? 0 : 1);
      expect(ids(doc)).toEqual(take === 'ours' ? undefined : [id(550)]);
      expect(problems(doc)).toEqual([]);
    }
  });

  it('names an annotation in a comparison', () => {
    const b = base();
    expect(summaries(b, put(b, 550)).join('; ')).toMatch(
      /Placed Note “Text 550”.*; Added Note “Text 550” to /,
    );
  });

  it('merges the components left whole as a set', () => {
    const b = uncut(base(), [[I_BRACKET]]);
    const r = merge(b, uncut(b, [[I_BRACKET], [I_PIN]]), uncut(b, [[I_PIN2]]));
    expect(r.conflicts).toEqual([]);
    expect(of(r.doc).uncut).toEqual([[I_PIN], [I_PIN2]].sort());
    expect(of(merge(b, uncut(b, []), uncut(b, [])).doc).uncut).toBeUndefined();
    expect(summaries(base(), b).join()).toMatch(/components left whole in sections/);
  });
});
