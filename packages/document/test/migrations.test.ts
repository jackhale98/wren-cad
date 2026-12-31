// SPDX-License-Identifier: GPL-3.0-or-later
import { SCHEMA_VERSION, type WrenDoc } from '@wren-cad/contracts';
import { describe, expect, it } from 'vitest';
import {
  createDocumentStore,
  MIGRATIONS,
  type Migration,
  migrateDoc,
  newDoc,
  validateDoc,
} from '../src';
import { KNOWN_FEATURE_TYPES } from '../src/features';
import { id, req, sampleDoc } from './fixtures';

describe('migration framework', () => {
  it('converts from version 4 on, one step per version', () => {
    expect(MIGRATIONS.map((m) => [m.from, m.to])).toEqual([
      [4, 5],
      [5, 6],
      [6, 7],
    ]);
    expect(MIGRATIONS.at(-1)?.to).toBe(SCHEMA_VERSION);
  });

  it('4 → 7: a project opens with nothing changed but the version', () => {
    const doc = { ...sampleDoc(), assemblies: [] };
    const r = migrateDoc({ ...doc, schemaVersion: 4 });
    expect(r.ok && r.applied).toEqual([5, 6, 7]);
    expect(r.ok && r.doc).toEqual(doc);
  });

  it.each([
    [5, [6, 7]],
    [6, [7]],
  ])('%i → 7: a project with assemblies opens with nothing changed but the version', (v, steps) => {
    const doc = sampleDoc();
    const r = migrateDoc({ ...doc, schemaVersion: v });
    expect(r.ok && r.applied).toEqual(steps);
    expect(r.ok && r.doc).toEqual(doc);
  });

  it('4 → 5: an assembly that was only a name becomes an empty one', () => {
    const r = migrateDoc({
      ...newDoc(),
      schemaVersion: 4,
      assemblies: [{ id: id(6), name: 'Asm' }],
    });
    expect(r.ok && r.doc.assemblies).toEqual([
      { id: id(6), name: 'Asm', instances: [], mates: [] },
    ]);
    expect(migrateDoc({ ...newDoc(), schemaVersion: 4, assemblies: ['x'] }).ok).toBe(false);
  });

  it('a current document passes through unchanged (no-op) and is copied', () => {
    const doc = sampleDoc();
    const r = migrateDoc(doc);
    expect(r.ok && r.applied).toEqual([]);
    expect(r.ok && r.doc).toEqual(doc);
    expect(r.ok && r.doc).not.toBe(doc);
  });

  it('refuses every earlier version with a plain message and converts nothing', () => {
    for (const v of [undefined, 0, 1, 2, 3]) {
      const raw: Record<string, unknown> = { ...newDoc({ name: 'Old' }) };
      if (v === undefined) delete raw.schemaVersion;
      else raw.schemaVersion = v;
      const r = migrateDoc(raw);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toMatch(/earlier preview of Wren and can't be opened/);
    }
  });

  it('chains steps from a registry', () => {
    const v4to5: Migration = {
      from: 4,
      to: 5,
      description: 'rename meta.name to meta.title',
      migrate(d) {
        const meta = d.meta as Record<string, unknown>;
        meta.title = meta.name;
        meta.name = undefined;
        return d;
      },
    };
    const v5to6: Migration = {
      from: 5,
      to: 6,
      description: 'upper-case the title',
      migrate(d) {
        const meta = d.meta as Record<string, unknown>;
        meta.title = String(meta.title).toUpperCase();
        return d;
      },
    };
    const r = migrateDoc(
      { ...newDoc({ name: 'hello' }), schemaVersion: 4 },
      {
        migrations: [v4to5, v5to6],
        target: 6,
        validate: false,
      },
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.applied).toEqual([5, 6]);
      expect(r.doc.schemaVersion).toBe(6);
      expect((r.doc.meta as unknown as Record<string, unknown>).title).toBe('HELLO');
    }
  });

  it('reports failing steps and newer versions', () => {
    const boom: Migration = {
      from: 4,
      to: 5,
      description: 'fails',
      migrate() {
        throw new Error('kaboom');
      },
    };
    const failing = migrateDoc(
      { ...newDoc(), schemaVersion: 4 },
      { migrations: [boom], target: 5 },
    );
    expect(failing).toEqual({ ok: false, error: 'Migration 4→5 failed: kaboom' });
    const newer = migrateDoc({ ...newDoc(), schemaVersion: 8 });
    expect(newer.ok).toBe(false);
    expect(!newer.ok && newer.error).toMatch(/version 8.*up to version 7/);
    expect(migrateDoc({ schemaVersion: -1 }).ok).toBe(false);
    expect(migrateDoc({ schemaVersion: 1.5 }).ok).toBe(false);
    expect(migrateDoc([]).ok).toBe(false);
    expect(migrateDoc(null).ok).toBe(false);
  });

  it('the store refuses an earlier file and keeps the current document', () => {
    const store = createDocumentStore(newDoc());
    const before = store.getDoc();
    const r = store.load({ ...sampleDoc(), schemaVersion: 3 });
    expect(r.ok).toBe(false);
    expect(store.getDoc()).toBe(before);
    expect(store.load(sampleDoc()).ok).toBe(true);
  });
});

describe('validateDoc', () => {
  it('accepts a full valid document', () => {
    expect(validateDoc(sampleDoc())).toEqual([]);
    expect(validateDoc(newDoc())).toEqual([]);
  });

  it('pinpoints problems', () => {
    const d = sampleDoc() as unknown as Record<string, unknown>;
    const bad = structuredClone(d) as {
      units: { length: string };
      params: { name: string; id: string }[];
      parts: { rollbackIndex: number; features: Record<string, unknown>[] }[];
    };
    bad.units.length = 'furlong';
    bad.params.push({ id: id(1), name: 'width' });
    const part0 = req(bad.parts[0]);
    part0.rollbackIndex = 99;
    req(part0.features[0]).type = 'teleport';
    req(part0.features[2]).dx = 7;
    const errs = validateDoc(bad);
    expect(errs.join('\n')).toMatch(/units.length must be one of/);
    expect(errs.join('\n')).toMatch(/duplicate id/);
    expect(errs.join('\n')).toMatch(/duplicate parameter name ‘width’/);
    expect(errs.join('\n')).toMatch(/rollbackIndex must be an integer between 0 and 15/);
    expect(errs.join('\n')).toMatch(/features\[0\].type ‘teleport’/);
    expect(errs.join('\n')).toMatch(/features\[2\]\/dx must be an expression string/);
  });

  it('flags structurally broken input without throwing', () => {
    expect(validateDoc(null)).toEqual(['the document is not an object']);
    expect(validateDoc({}).length).toBeGreaterThan(3);
    const weird = {
      ...newDoc(),
      parts: [
        {
          id: 'p',
          name: 'n',
          rollbackIndex: 0,
          features: [{ id: 'f', type: 'extrude', name: 'x', suppressed: false }],
        },
      ],
    };
    expect(validateDoc(weird).join('\n')).toMatch(/malformed|must be/);
  });
});

describe('validateDoc knows every feature type', () => {
  it('accepts the M3 types (a saved hole, thread, shell or pattern must reload)', () => {
    const doc = newDoc();
    const features = KNOWN_FEATURE_TYPES.map((type, i) => ({
      id: `01J0000000000000000000F${String(i).padStart(3, '0')}`,
      type,
      name: type,
      suppressed: false,
    }));
    const withAll = {
      ...doc,
      parts: [{ id: '01J0000000000000000000P001', name: 'P', features, rollbackIndex: 0 }],
    } as unknown as WrenDoc;
    const unknown = validateDoc(withAll).filter((e) => e.includes('not a known feature type'));
    expect(unknown).toEqual([]);
    for (const t of ['hole', 'thread', 'shell', 'linearPattern', 'mirror', 'point'] as const) {
      expect(KNOWN_FEATURE_TYPES).toContain(t);
    }
  });
});
