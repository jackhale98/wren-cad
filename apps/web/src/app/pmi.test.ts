/**
 * M5a (ADR-100): the app's PMI reports and the STEP import step (annotations from the worker's
 * mapped PMI, one undo step, nothing dropped silently).
 */

import type { Annotation, Command, ImportFeature, WrenDoc } from '@wren-cad/contracts';
import type { ImportedPmi } from '@wren-cad/kernel-client';
import { describe, expect, it, vi } from 'vitest';
import {
  annotationLabel,
  exportReportUi,
  importReportUi,
  importStepPmi,
  unreadReportUi,
} from './pmi';
import type { PmiReportUi } from './state';
import type { Workbench } from './workbench';

vi.mock('../doc/drawing-support', () => ({ ensureDrawingSupport: async () => {} }));

const model = { kind: 'model' } as const;
const face = (name: string) => ({ name, kind: 'face' as const });
const dia: Annotation = {
  id: '01JD7A00000000000000000000',
  kind: 'diameter',
  origin: model,
  refs: [face('h')],
};
const datum: Annotation = {
  id: '01JDAT00000000000000000000',
  kind: 'datumFeature',
  origin: model,
  label: 'A',
  refs: [face('b')],
};
const frame: Annotation = {
  id: '01JFCF00000000000000000000',
  kind: 'geometricTolerance',
  origin: model,
  characteristic: 'surfaceProfile',
  zone: { value: '0.1 mm' },
  refs: [face('p')],
};

describe('report labels', () => {
  it('names annotations as the drawing shows them', () => {
    expect(annotationLabel(dia, dia.id, 6)).toBe('Diameter dimension Ø6');
    expect(annotationLabel(datum, datum.id)).toBe('Datum A');
    expect(annotationLabel(frame, frame.id)).toBe('Profile of a surface frame');
    expect(
      annotationLabel(
        { ...dia, kind: 'angle', refs: [face('a'), face('b')] } as Annotation,
        dia.id,
        Math.PI / 4,
      ),
    ).toBe('Angle dimension 45°');
    expect(annotationLabel(undefined, '01JXYZ0000000000000000ABCD')).toBe('Annotation 00ABCD');
  });

  it('export: exported n, every skipped one with its reason, notes', () => {
    const r = exportReportUi(
      [dia, datum, frame],
      { exported: 1, skipped: [{ annotationId: datum.id, reason: 'Needs attention' }] },
      [{ annotationId: dia.id, note: 'Written without a tolerance' }],
      new Map([[dia.id, 6]]),
    );
    expect(r).toMatchObject({
      kind: 'export',
      title: 'Exported 1 annotation as PMI (AP242)',
      counts: { done: 1, verb: 'exported' },
      entries: [
        { label: 'Datum A', reason: 'Needs attention', severity: 'lost' },
        {
          label: 'Diameter dimension Ø6',
          reason: 'Written without a tolerance',
          severity: 'approximated',
        },
      ],
    });
    expect(r.summary).toBeUndefined();
    expect(
      exportReportUi([dia], { exported: 1, skipped: [] }, [], new Map(), false).summary,
    ).toMatch(/Without presentation.*ids are kept only with presentation/);
    expect(exportReportUi([], { exported: 0, skipped: [] }).title).toBe(
      'No annotations were exported as PMI',
    );
  });

  it('export: a reason names geometry as the part does, never by its internal name', () => {
    const ref = datum.refs[0]?.name ?? '';
    const reason = `${ref} is construction geometry, not part of the exported solid`;
    const report = { exported: 0, skipped: [{ annotationId: datum.id, reason }] };
    const r = exportReportUi([datum], report, [], new Map(), true, () => 'Line 3 of Sketch 2');
    expect(r.entries[0]?.reason).toBe(
      'Line 3 of Sketch 2 is construction geometry, not part of the exported solid',
    );
  });

  it('import: imported n, skipped, presentation only and notes', () => {
    const r = importReportUi('ctc.step', [frame], {
      imported: [{ annotationId: frame.id, kind: 'geometricTolerance' }],
      presentationOnly: [{ name: 'Note 1' }],
      skipped: [{ name: 'GT2', reason: 'Value not read' }],
      notes: [{ annotationId: frame.id, note: 'Datum C is not defined' }],
    });
    expect(r.title).toBe('Imported 1 annotation from ctc.step');
    expect(r.counts).toEqual({ done: 1, verb: 'imported' });
    expect(r.entries.map((e) => [e.label, e.severity])).toEqual([
      ['GT2', 'lost'],
      ['Note 1', 'lost'],
      ['Profile of a surface frame', 'approximated'],
    ]);
  });

  it('import: a kernel issue keeps its code and severity, so the report can group it', () => {
    const r = importReportUi('ctc.step', [], {
      imported: [],
      presentationOnly: [],
      skipped: [
        { name: 'A', reason: 'Filled text', code: 'filledPresentation', severity: 'cosmetic' },
        { name: 'B', reason: 'Filled text', code: 'filledPresentation', severity: 'cosmetic' },
        { name: 'C', reason: 'No value', code: 'noValue' },
      ],
      notes: [],
    });
    expect(r.entries).toEqual([
      { label: 'A', reason: 'Filled text', code: 'filledPresentation', severity: 'cosmetic' },
      { label: 'B', reason: 'Filled text', code: 'filledPresentation', severity: 'cosmetic' },
      { label: 'C', reason: 'No value', code: 'noValue', severity: 'lost' },
    ]);
  });

  it('a file whose PMI the kernel cannot read says so', () => {
    const r = unreadReportUi('ctc.step', {
      schemas: ['AP242'],
      dimensions: 12,
      tolerances: 6,
      datums: 3,
      presentation: 40,
    });
    expect(r.title).toMatch(/not imported/);
    expect(r.entries[0]?.reason).toMatch(
      /12 dimensions, 6 tolerances, 3 datums, 40 presentation items/,
    );
  });
});

// ---------------------------------------------------------------------------------------------

const feature: ImportFeature = {
  id: '01JIMP00000000000000000000',
  type: 'import',
  name: 'Import',
  suppressed: false,
  source: { path: 'imports/x.step', format: 'step', sha256: 'ab', fileName: 'x.step' },
  op: 'new',
};

function stubWb(pmi: ImportedPmi | null, existing: Annotation[] = []) {
  const applied: Command[] = [];
  let report: PmiReportUi | null = null;
  let commits = 0;
  const doc = { parts: [{ id: 'P', annotations: existing }] } as unknown as WrenDoc;
  const wb = {
    doc,
    whenLive: async () => true,
    modeling: {
      port: pmi ? { importedPmi: async () => ({ ok: true as const, value: pmi }) } : {},
    },
    apply: (c: Command) => {
      applied.push(c);
      return true;
    },
    commit: () => {
      commits++;
    },
    patchUi: (p: { pmiReport: PmiReportUi | null }) => {
      report = p.pmiReport;
    },
  } as unknown as Workbench;
  return { wb, applied, report: () => report, commits: () => commits };
}

const STEP_WITH_PMI = new TextEncoder().encode(
  "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF'));\nENDSEC;\nDATA;\n#5=DIMENSIONAL_SIZE(#4,'diameter');\n#7=FLATNESS_TOLERANCE('',$,#8,#9);\n#9=DRAUGHTING_CALLOUT('',(#10));\nENDSEC;\n",
);
const STEP_PLAIN = new TextEncoder().encode(
  'ISO-10303-21;\nDATA;\n#1=CARTESIAN_POINT();\nENDSEC;\n',
);

describe('importing a STEP file’s PMI', () => {
  it('adds the annotations in one step, with origin import, and reports', async () => {
    const s = stubWb({
      featureId: feature.id,
      file: 'x.step',
      supported: true,
      entries: [
        {
          item: {
            annotationId: '01JD7A00000000000000000000',
            kind: 'dimension',
            type: 'linearDiameter',
            targets: [{ body: 0, kind: 'face', index: 3 }],
            value: 6,
          },
          refs: [{ name: `F${feature.id}:face#2`, kind: 'face' }],
        },
        {
          item: {
            annotationId: 'GT1',
            name: 'GT1',
            kind: 'tolerance',
            type: 'flatness',
            targets: [{ body: 0, kind: 'face', index: 9 }],
            value: 0.1,
          },
          refs: [{ reason: 'face 9 of body 1 is not in the imported shape' }],
        },
      ],
      issues: [{ name: 'DIM4', reason: 'Its value could not be read' }],
    });
    await importStepPmi(s.wb, 'P', feature, STEP_WITH_PMI);
    expect(s.applied).toEqual([
      {
        kind: 'addAnnotation',
        partId: 'P',
        annotation: {
          id: '01JD7A00000000000000000000',
          kind: 'diameter',
          origin: { kind: 'import', file: 'imports/x.step' },
          refs: [{ name: `F${feature.id}:face#2`, kind: 'face' }],
          nominal: '6 mm',
        },
      },
    ]);
    expect(s.commits()).toBe(1);
    expect(s.report()).toMatchObject({
      kind: 'import',
      title: 'Imported 1 annotation from x.step',
      entries: [
        { label: 'DIM4', reason: 'Its value could not be read', severity: 'lost' },
        {
          label: 'GT1',
          reason: 'face 9 of body 1 is not in the imported shape',
          code: 'targetNotInBodies',
          severity: 'lost',
        },
      ],
    });
  });

  it('a kernel that reads no PMI: reports the file’s PMI, adds nothing', async () => {
    const s = stubWb({
      featureId: feature.id,
      file: 'x.step',
      supported: false,
      entries: [],
      issues: [],
    });
    await importStepPmi(s.wb, 'P', feature, STEP_WITH_PMI);
    expect(s.applied).toEqual([]);
    expect(s.report()?.title).toBe(
      'x.step has model dimensions and tolerances (PMI) that were not imported',
    );
    // Without the worker call at all (the main-thread fake engine), the same.
    const t = stubWb(null);
    await importStepPmi(t.wb, 'P', feature, STEP_WITH_PMI);
    expect(t.report()?.kind).toBe('import');
  });

  it('a file without PMI: no report', async () => {
    const s = stubWb({
      featureId: feature.id,
      file: 'x.step',
      supported: false,
      entries: [],
      issues: [],
    });
    await importStepPmi(s.wb, 'P', feature, STEP_PLAIN);
    expect(s.report()).toBeNull();
    expect(s.applied).toEqual([]);
  });
});
