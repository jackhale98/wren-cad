/**
 * Exports of part configurations (M3.7, owner D4): the active configuration, or every
 * configuration with one file each, named by part number (else "<document name>-<configuration
 * name>"). Two configurations that would write the same file are a warning and nothing is
 * written: files are never renamed or overwritten silently.
 */

import type { ExportFormat, Id, Result } from '@wren-cad/contracts';
import { exportFileNames, resolveConfiguration } from '@wren-cad/document';
import type { ExportRequest } from '@wren-cad/ui';
import type { Modeling } from '../model/modeling';
import { activeIdOf, isMissingActive } from './config-model';
import type { Workbench } from './workbench';
import { fileBase } from './workbench-util';

/** The base name (no extension) of the active configuration's export. */
export function exportBase(wb: Workbench): string {
  const part = wb.part;
  if (!part || (!part.configurations?.length && !part.properties?.partNumber)) {
    return fileBase(wb.doc.meta.name);
  }
  const f = exportFileNames(wb.doc, part.id, [activeIdOf(part)]).files[0];
  return f?.fileName ?? fileBase(wb.doc.meta.name);
}

/** A missing active configuration is never exported as if it were Default (trap T2). */
export function refuseMissing(wb: Workbench): boolean {
  if (!isMissingActive(wb.part)) return false;
  wb.toast(
    'This configuration needs attention: it no longer exists. Choose a configuration before exporting.',
    'error',
  );
  return true;
}

/**
 * The active configuration has overrides that no longer apply: it is not exported (the model on
 * screen is a partial one). Same rule as "export all".
 */
export function refuseIssues(wb: Workbench): boolean {
  const issues = wb.config.resolved().issues;
  if (issues.length === 0) return false;
  wb.toast(
    `Not exported: ${wb.config.activeName} needs attention (${issues[0]?.reason}). Fix or reset the override first.`,
    'error',
  );
  return true;
}

const EXT: Record<string, string> = { step: 'step', stl: 'stl', '3mf': '3mf', glb: 'glb' };

/** A plain download (several files in a row cannot each open a save dialog). */
function download(bytes: Uint8Array, name: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mime }));
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/** A 3MF or GLB file of the latest regen's bodies, meshed at the quality that was chosen. */
export async function exportMeshes(
  modeling: Pick<Modeling, 'bodyMeshes'>,
  partId: Id,
  request: ExportRequest,
  color: string | undefined,
): Promise<Result<Uint8Array>> {
  const { bodies, linearDeflection, angularDeflection } = request.options;
  const r = await modeling.bodyMeshes(partId, {
    ...(bodies ? { bodies } : {}),
    ...(linearDeflection !== undefined ? { linearDeflection } : {}),
    ...(angularDeflection !== undefined ? { angularDeflection } : {}),
  });
  if (!r.ok) return r;
  const { meshExporters } = await import('@wren-cad/io');
  const items = r.value.map((b, i) => ({
    name: `Body ${i + 1}`,
    mesh: b.mesh,
    ...(color ? { color } : {}),
  }));
  const value =
    request.target === '3mf'
      ? meshExporters.to3mf(items, 'millimeter')
      : meshExporters.toGlb(items);
  return { ok: true, value };
}

/** "Export all": one file per configuration. */
export async function exportAll(wb: Workbench, request: ExportRequest): Promise<void> {
  const part = wb.part;
  if (!part) return;
  const target = request.target;
  const ext = EXT[target];
  if (!ext) return;
  const doc = wb.doc;
  const ids: (Id | null)[] = [null, ...(part.configurations ?? []).map((c) => c.id)];
  const { files, collisions } = exportFileNames(doc, part.id, ids, `.${ext}`);
  const nameOf = (id: Id | null) =>
    id === null ? 'Default' : (part.configurations?.find((c) => c.id === id)?.name ?? id);
  if (collisions.length > 0) {
    const c = collisions[0];
    wb.toast(
      `Nothing was exported: ${(c?.configurationIds.map(nameOf) ?? []).join(', ')} would both be written to ${c?.fileName}. Give them different part numbers.`,
      'error',
    );
    return;
  }
  const live = wb.regen.get()?.source === 'live' || (await wb.whenLive());
  const modeling = wb.modeling;
  const loop = wb.loop;
  if (!modeling || !loop || !live) return wb.toast('The geometry kernel is still loading.', 'info');
  const lib = await import('../doc/library');
  const skipped: string[] = [];
  const saved: string[] = [];
  let failed: { name: string; message: string } | null = null;
  let written = 0;
  /** M5a: each configuration's PMI report (STEP with PMI), shown together at the end. */
  const pmiReports: {
    name: string;
    report: import('@wren-cad/contracts').PmiExportReport;
    notes: { annotationId: string; note: string }[];
  }[] = [];
  const docId = doc.meta.id;
  // Each wait of the export races Cancel and a per-configuration timeout (a kernel that hangs must
  // not hold the model forever); both release the hold and the live model regenerates.
  const timeoutMs = wb.policy.exportTimeoutMs; // hardware: keyed by tier in the policy;
  let abort: (reason: string) => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = (reason) => reject(new Error(reason));
  });
  aborted.catch(() => {});
  wb.config.onExportAbort(() => abort('Cancelled.'));
  const guard = <T>(p: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const t = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`The kernel did not answer within ${timeoutMs / 1000} s.`)),
        timeoutMs,
      );
    });
    return Promise.race([p, aborted, t]).finally(() => clearTimeout(timer));
  };
  wb.config.setExportingAll(true);
  try {
    await loop.exclusive(async () => {
      for (const f of files) {
        // Another document was opened meanwhile: stop at this boundary.
        if (wb.doc.meta.id !== docId) {
          skipped.push(`${nameOf(f.configurationId)} (the document changed)`);
          continue;
        }
        const resolved = resolveConfiguration(doc, part.id, f.configurationId);
        // Overrides that no longer apply: the configuration is partial, so it is never exported.
        if (resolved.issues.length > 0) {
          skipped.push(`${nameOf(f.configurationId)} (${resolved.issues[0]?.reason})`);
          continue;
        }
        try {
          const attachments = Object.fromEntries(
            wb.attachmentsFor(resolved.doc).map((a) => [a.path, a.bytes] as const),
          );
          // The engine exports "the latest regen of main": regenerate this configuration there.
          // The live model is regenerated again when this block ends (value-cached).
          if (wb.config.exportDelayMs > 0) {
            await guard(new Promise((r) => setTimeout(r, wb.config.exportDelayMs)));
          }
          const result = await guard(
            modeling.port.regenerate({
              doc: resolved.doc,
              partId: part.id,
              quality: 'fine',
              // Exports carry no mass properties: never integrate a body for them (ADR-084).
              massProperties: false,
              ...(Object.keys(attachments).length ? { attachments } : {}),
            }),
          );
          if (result.features.some((s) => s.state === 'error' || s.state === 'needsAttention')) {
            skipped.push(nameOf(f.configurationId));
            continue;
          }
          let bytes: Uint8Array;
          if (target === 'step' || target === 'stl') {
            const r = await guard(
              modeling.exportPart(part.id, target as ExportFormat, request.options),
            );
            if (!r.ok) {
              skipped.push(nameOf(f.configurationId));
              continue;
            }
            bytes = r.bytes;
            if (r.pmi) {
              pmiReports.push({
                name: nameOf(f.configurationId),
                report: r.pmi,
                notes: r.pmi.notes ?? [],
              });
            }
          } else {
            const shown = resolved.doc.parts.find((p) => p.id === part.id);
            const color = shown?.color ?? shown?.material?.appearance;
            const r = await guard(exportMeshes(modeling, part.id, request, color));
            if (!r.ok) {
              skipped.push(nameOf(f.configurationId));
              continue;
            }
            bytes = r.value;
          }
          download(bytes, f.fileName, lib.MIME[target as keyof typeof lib.MIME]);
          saved.push(f.fileName);
          written++;
        } catch (e) {
          failed = {
            name: nameOf(f.configurationId),
            message: e instanceof Error ? e.message : String(e),
          };
          return;
        }
      }
    });
  } finally {
    wb.config.onExportAbort(null);
    wb.config.setExportingAll(false);
  }
  if (written > 0) wb.exports.set((n) => n + 1);
  if (pmiReports.length > 0) {
    const pmi = await import('./pmi');
    const ui = pmiReports.map((p) => ({
      name: p.name,
      ui: pmi.exportReportUi(
        part.annotations ?? [],
        p.report,
        p.notes,
        new Map(),
        request.options.pmi?.presentation !== false,
      ),
    }));
    const exported = pmiReports.reduce((n, p) => n + p.report.exported, 0);
    wb.patchUi({
      pmiReport: {
        ...(ui[0]?.ui as NonNullable<ReturnType<typeof pmi.exportReportUi>>),
        title: `Exported ${exported} annotations as PMI in ${pmiReports.length} files (AP242)`,
        counts: { done: exported, verb: 'exported' },
        entries: ui.flatMap((u) =>
          u.ui.entries.map((e) => ({ ...e, label: `${u.name}: ${e.label}` })),
        ),
      },
    });
  }
  const f = failed as { name: string; message: string } | null;
  if (f) {
    wb.toast(
      `Export stopped at ${f.name}: ${f.message}${saved.length ? ` Already saved: ${saved.join(', ')}.` : ''}`,
      'error',
    );
  } else if (skipped.length > 0) {
    wb.toast(
      `Not exported: ${skipped.join(', ')}. ${skipped.length === 1 ? 'It needs' : 'They need'} attention or failed to rebuild.${written ? ` Exported: ${saved.join(', ')}.` : ''}`,
      'error',
    );
  } else wb.toast(`Exported ${written} files, one per configuration.`);
}
