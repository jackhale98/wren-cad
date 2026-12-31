// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The parts list of an assembly (M6 6.5, ADR-117): derived from the document on every read, never
 * stored. One row per part (or sub-assembly) and configuration, numbered in the order of the tree.
 */

import type { Id, Instance, InstanceSource, WrenDoc } from '@wren-cad/contracts';
import { findAssembly, instanceSource } from './assemblies';
import { effectiveAssembly } from './assembly-solve';
import { generatedPartNumber, partNumberFor, resolveConfiguration } from './configurations';

/** `top`: a sub-assembly is one row. `parts`: the parts in it are listed instead. */
export type PartsListLevel = 'top' | 'parts';

export interface PartsListRow {
  /** The same for as long as the row is about the same thing; `item` changes with the tree. */
  id: string;
  /** 1, 2, 3 … */
  item: number;
  of: InstanceSource;
  /** `null` = Default. */
  configurationId: Id | null;
  /** The name of the part or sub-assembly, and of the configuration when it is not Default. */
  name: string;
  configuration?: string;
  partNumber: string;
  /** Nobody gave it a part number: `partNumber` is made from the names. */
  generated?: true;
  description?: string;
  /** The name of a part's material. */
  material?: string;
  quantity: number;
  /** Where each of them is, as `EntityRef.path`. */
  paths: Id[][];
  /** What it shows is no longer in the project. */
  missing?: true;
}

/**
 * Suppressed components are left out; hidden ones are listed, as hiding is only about the view.
 * `configurationId` of the assembly: omitted = the active one, `null` = Default.
 */
export function partsList(
  doc: WrenDoc,
  assemblyId: Id,
  options: { level?: PartsListLevel; configurationId?: Id | null } = {},
): PartsListRow[] {
  const rows = new Map<string, PartsListRow>();
  const add = (assembly: Id, configurationId: Id | null | undefined, above: readonly Id[]) => {
    const a = findAssembly(doc, assembly);
    if (!a) return;
    for (const i of effectiveAssembly(a, configurationId).instances) {
      if (i.suppressed) continue;
      const path = [...above, i.id];
      if (options.level === 'parts' && i.of.kind === 'assembly' && findAssembly(doc, idOf(i.of))) {
        add(i.of.assemblyId, i.configurationId ?? null, path);
        continue;
      }
      const key = `${idOf(i.of)}|${i.configurationId ?? ''}`;
      const row = rows.get(key);
      if (row) {
        row.quantity++;
        row.paths.push(path);
      } else {
        rows.set(key, {
          id: key,
          item: rows.size + 1,
          ...describe(doc, i),
          quantity: 1,
          paths: [path],
        });
      }
    }
  };
  add(assemblyId, options.configurationId, []);
  return [...rows.values()];
}

/** The row that counts the component at `path`, with the component it counts there (`path` or above it). */
export function partsListRowOf(
  rows: readonly PartsListRow[],
  path: readonly Id[],
): { row: PartsListRow; path: Id[] } | undefined {
  for (const row of rows)
    for (const p of row.paths)
      if (p.length <= path.length && p.every((id, k) => path[k] === id)) return { row, path: p };
  return undefined;
}

const idOf = (of: InstanceSource): Id => (of.kind === 'part' ? of.partId : of.assemblyId);
const text = (s: string | undefined): string | undefined => s?.trim() || undefined;

/** As `generatedPartNumber`: "<project>-<assembly>", and its configuration when it is not Default. */
export function generatedAssemblyNumber(
  doc: Pick<WrenDoc, 'meta' | 'assemblies'>,
  assemblyId: Id,
  configurationId: Id | null = null,
): string {
  const a = findAssembly(doc, assemblyId);
  const configuration = a?.configurations?.find((c) => c.id === configurationId)?.name;
  return [doc.meta.name, a?.name, configuration].filter(Boolean).join('-');
}

/** What a parts list or a title block says about an assembly in a configuration (`null` = Default). */
export function assemblyDetails(
  doc: Pick<WrenDoc, 'meta' | 'assemblies'>,
  assemblyId: Id,
  configurationId: Id | null = null,
): { partNumber: string; generated?: true; description?: string } {
  const a = findAssembly(doc, assemblyId);
  const own = a?.configurations?.find((c) => c.id === configurationId)?.properties;
  const properties = { ...a?.properties, ...own };
  const number = text(properties.partNumber);
  const description = text(properties.description);
  return {
    partNumber: number ?? generatedAssemblyNumber(doc, assemblyId, configurationId),
    ...(number ? {} : { generated: true }),
    ...(description ? { description } : {}),
  };
}

function describe(
  doc: WrenDoc,
  i: Instance,
): Omit<PartsListRow, 'id' | 'item' | 'quantity' | 'paths'> {
  const { of } = i;
  const configurationId = i.configurationId ?? null;
  const source = instanceSource(doc, of);
  const same = { of, configurationId };
  if (!source) return { ...same, name: i.name, partNumber: i.name, missing: true };
  const configuration = source.configurations?.find((c) => c.id === configurationId)?.name;
  const named = { ...same, name: source.name, ...(configuration ? { configuration } : {}) };
  if (of.kind === 'assembly') {
    return { ...named, ...assemblyDetails(doc, of.assemblyId, configurationId) };
  }
  const part = resolveConfiguration(doc, of.partId, configurationId).doc.parts.find(
    (p) => p.id === of.partId,
  );
  const partNumber = partNumberFor(doc, of.partId, configurationId);
  const description = text(part?.properties?.description);
  const material = text(part?.material?.name);
  return {
    ...named,
    partNumber,
    ...(partNumber === generatedPartNumber(doc, of.partId, configurationId)
      ? { generated: true }
      : {}),
    ...(description ? { description } : {}),
    ...(material ? { material } : {}),
  };
}

const HEADINGS = [
  'Item',
  'Quantity',
  'Part number',
  'Name',
  'Configuration',
  'Description',
  'Material',
  'Mass each (kg)',
  'Total mass (kg)',
];

/**
 * As a CSV file (RFC 4180, UTF-8 with a byte order mark, or a spreadsheet takes ø and ² for
 * something else). `massOf`: kg of one; undefined when it is not known.
 */
export function partsListCsv(
  rows: readonly PartsListRow[],
  massOf: (row: PartsListRow) => number | undefined,
): string {
  const lines = rows.map((r) => {
    const each = massOf(r);
    return [
      r.item,
      r.quantity,
      r.partNumber,
      r.name,
      r.configuration,
      r.description,
      r.material,
      each,
      each === undefined ? undefined : each * r.quantity,
    ];
  });
  return `\uFEFF${[HEADINGS, ...lines].map((l) => `${l.map(cell).join(',')}\r\n`).join('')}`;
}

function cell(value: string | number | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'number') return String(Number(value.toPrecision(6)));
  // A project can come from anyone: a name like "=1+1" must not become a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
