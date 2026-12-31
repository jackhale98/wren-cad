/**
 * What a drawing reads from the model, per configuration: the regen result (meshes, annotation
 * resolutions), its shape for the drawing kernel, and the resolved document the values come from.
 *
 * The active configuration reads the live regen, and only when it is current for the document: a
 * regen that predates the last model edit is "pending", never shown as if it were fresh (trap T1).
 * Any other configuration regenerates in its own `config:<id>` slot, as the configuration builds do
 * (ADR-074), memoised by what the regen reads.
 */

import type {
  AnchorAnswer,
  AnnotationAnchor,
  AnnotationResolution,
  EntityRef,
  Id,
  RegenResult,
  RegenSlot,
  Result,
  ShapeForDrawing,
  WrenDoc,
} from '@wren-cad/contracts';
import {
  type ConstructionCandidate,
  constructionCandidates,
  constructionQueries,
  type RoundFaces,
} from '@wren-cad/drawing';
import type { Workbench } from '../app/workbench';
import { host } from './host';
import { roundsOf, threadsOf } from './rounds';

export interface ConfigData {
  configId: Id | null;
  /** The configuration's resolved document (what the regen read). */
  doc: WrenDoc;
  result: RegenResult;
  resolutions: ReadonlyMap<Id, AnnotationResolution>;
  shape: ShapeForDrawing;
  /** Part mass in kg, or `'building'` while it is computed, or undefined without a material. */
  mass?: number | 'building';
  /**
   * Construction geometry the views offer as pick targets (M4.1, ADR-095): the part's
   * `constructionQueries` answered by one `annotationAnchors` call in this regen's slot. Empty
   * when the worker cannot answer (nothing is offered then, never a guess).
   */
  construction: readonly ConstructionCandidate[];
  /** Its cylinders and threads, for centre lines and cosmetic threads. */
  rounds: RoundFaces;
  /** Where the entities are that the drawing's own points follow (a cut line, a detail's centre). */
  anchors: ReadonlyMap<string, AnnotationAnchor>;
}

export type ConfigLookup =
  | { ok: true; data: ConfigData }
  | { ok: false; reason: 'pending' | 'missing' | 'error'; message?: string };

/** What the regen reads, ignoring the drawings: the freshness key of a result. */
export function modelKey(doc: WrenDoc): string {
  return host.valueKey({ ...doc, drawings: [] });
}

/** `ModelingApi.shapeForDrawing`: the final BREP of the part's latest regen in a slot. */
export type ShapeFor = (partId: Id, slot: RegenSlot) => Promise<Result<ShapeForDrawing>>;

export class ConfigDataSource {
  private readonly byResult = new WeakMap<RegenResult, Promise<ConfigData>>();
  private readonly others = new Map<string, ConfigData>();
  private readonly known = new WeakMap<RegenResult, Map<string, AnnotationAnchor | null>>();

  constructor(
    private readonly wb: Workbench,
    private readonly shapeFor: ShapeFor,
  ) {}

  /** Forget the other configurations' regens (a new document). */
  reset(): void {
    this.others.clear();
  }

  /** `refs`: what else the drawing needs to know the place of. */
  async get(configId: Id | null, refs: readonly EntityRef[] = []): Promise<ConfigLookup> {
    const { wb } = this;
    const doc = wb.doc;
    const part = wb.partIn(doc); // the drawing's: opening a drawing opens its part
    if (!part) return { ok: false, reason: 'missing', message: 'The part is gone' };
    if (configId !== null && !(part.configurations ?? []).some((c) => c.id === configId))
      return { ok: false, reason: 'missing', message: 'That configuration no longer exists' };

    if (configId === host.activeIdOf(part)) {
      const view = wb.regen.get();
      if (view?.source !== 'live') return { ok: false, reason: 'pending' };
      // Only the model matters: moving a view on the sheet does not make the regen stale.
      if (modelKey(view.doc) !== modelKey(wb.viewDoc())) return { ok: false, reason: 'pending' };
      let pending = this.byResult.get(view.result);
      if (!pending) {
        pending = this.make(part.id, 'main', configId, view.doc, view.result);
        this.byResult.set(view.result, pending);
      }
      try {
        const data = await pending;
        // Mass arrives later than geometry: refresh the figure without rebuilding the shape.
        const mass = massOf(view.result, view.doc);
        const anchors = await this.anchorsOf(part.id, 'main', view.result, refs);
        return { ok: true, data: { ...data, anchors, ...withMass(mass) } };
      } catch (e) {
        this.byResult.delete(view.result);
        return { ok: false, reason: 'error', message: messageOf(e) };
      }
    }

    const resolved = host.resolveConfiguration(doc, part.id, configId).doc;
    // Its slot closes after the regen, so the refs are asked for there and are part of the key.
    const asked = [...new Set(refs.map((r) => r.name))].sort().join('|');
    const key = `${part.id}|${host.keyOf(configId)}|${modelKey(resolved)}|${asked}`;
    const hit = this.others.get(key);
    if (hit) return { ok: true, data: hit };
    const modeling = wb.modeling;
    if (!modeling || !wb.loop) return { ok: false, reason: 'pending' };
    try {
      await wb.loop.whenIdle();
      const attachments = Object.fromEntries(
        wb.attachmentsFor(resolved).map((a) => [a.path, a.bytes] as const),
      );
      const result = await modeling.port.regenerate({
        doc: resolved,
        partId: part.id,
        quality: 'coarse',
        massProperties: true,
        annotations: true,
        slot: host.slotOf(configId),
        ...(Object.keys(attachments).length ? { attachments } : {}),
      });
      const slot = host.slotOf(configId);
      let data: ConfigData;
      try {
        data = await this.make(part.id, slot, configId, resolved, result);
        data.anchors = await this.anchorsOf(part.id, slot, result, refs);
      } finally {
        void modeling.port.closePart(part.id, slot).catch(() => {});
      }
      this.others.set(key, data);
      for (const k of [...this.others.keys()].slice(0, Math.max(0, this.others.size - 6)))
        this.others.delete(k);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, reason: 'error', message: messageOf(e) };
    }
  }

  private async make(
    partId: Id,
    slot: RegenSlot,
    configId: Id | null,
    doc: WrenDoc,
    result: RegenResult,
  ): Promise<ConfigData> {
    const shape = await this.shapeFor(partId, slot);
    if (!shape.ok) throw new Error(shape.error.message);
    // Asked here, while the slot is still open (the other configurations' slots close after).
    const construction = await this.constructionOf(partId, slot, doc);
    const meshes = result.bodies.map((b) => b.mesh);
    const port = this.wb.modeling?.port;
    const threads = port ? await threadsOf(port, doc, partId, slot, meshes) : [];
    return {
      configId,
      doc,
      result,
      resolutions: new Map((result.annotations ?? []).map((r) => [r.annotationId, r])),
      shape: shape.value,
      construction,
      rounds: roundsOf(meshes, threads),
      anchors: new Map(),
      ...withMass(massOf(result, doc)),
    };
  }

  /** Where `refs` are in a regen, by name; one that does not resolve is left out. */
  private async anchorsOf(
    partId: Id,
    slot: RegenSlot,
    result: RegenResult,
    refs: readonly EntityRef[],
  ): Promise<ReadonlyMap<string, AnnotationAnchor>> {
    const known = this.known.get(result) ?? new Map<string, AnnotationAnchor | null>();
    this.known.set(result, known);
    const missing = refs.filter((r) => !known.has(r.name));
    const port = this.wb.modeling?.port;
    if (missing.length > 0 && port?.annotationAnchors) {
      const r = await port.annotationAnchors(
        partId,
        missing.map((ref) => ({ ref })),
        slot,
      );
      if (r.ok)
        for (const [i, ref] of missing.entries()) known.set(ref.name, r.value[i]?.anchor ?? null);
    }
    const out = new Map<string, AnnotationAnchor>();
    for (const { name } of refs) {
      const a = known.get(name);
      if (a) out.set(name, a);
    }
    return out;
  }

  /** One `annotationAnchors` call for the part's construction refs in `slot`. */
  private async constructionOf(
    partId: Id,
    slot: RegenSlot,
    doc: WrenDoc,
  ): Promise<ConstructionCandidate[]> {
    const part = doc.parts.find((p) => p.id === partId);
    const port = this.wb.modeling?.port;
    if (!part || !port?.annotationAnchors) return [];
    const queries = constructionQueries(part);
    try {
      const r = await port.annotationAnchors(
        partId,
        queries.map((q) => ({ ref: q.ref })),
        slot,
      );
      const answers: readonly (AnchorAnswer | undefined)[] = r.ok ? r.value : [];
      return constructionCandidates(queries, answers);
    } catch {
      return [];
    }
  }
}

function massOf(result: RegenResult, doc: WrenDoc): number | 'building' | undefined {
  const m = host.summarizeMass(result.bodies)?.mass;
  if (m !== undefined) return m;
  const part = doc.parts.find((p) => p.id === result.partId);
  return part?.material !== undefined && result.bodies.length > 0 ? 'building' : undefined;
}

const withMass = (m: number | 'building' | undefined): { mass?: number | 'building' } =>
  m === undefined ? {} : { mass: m };

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : 'The configuration could not be built';
