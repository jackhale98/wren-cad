/**
 * The shapes of the parts an assembly shows (M6 6.3, ADR-112): one per part and configuration,
 * however many instances there are. They come from the part cache (ADR-110); a part without a
 * current one is built once, in the background and one at a time. A shape that was made from
 * another version of its part is never shown.
 */

import type {
  ConnectorGeometry,
  Id,
  MeshBuffers,
  RegenResult,
  Vec3,
  WrenDoc,
} from '@wren-cad/contracts';
import { connectorAt } from '@wren-cad/contracts';
import {
  type PartGeometry,
  resolveConfiguration,
  scopeOf,
  tryResolveDensity,
} from '@wren-cad/document';
import { slotOf } from '../app/config-model';
import type { Workbench } from '../app/workbench';
import {
  type BrokenFeature,
  brokenIn,
  isWeighed,
  type PartRecord,
  partKey,
  recordOf,
} from '../doc/part-record';
import type { ModelingPort } from '../model/modeling';

export interface PartUse {
  partId: Id;
  /** `null` = Default. */
  configurationId: Id | null;
}

/** `loading`: from storage. `building`: by the kernel, or waiting for it. */
export type ShapeState = 'loading' | 'building' | 'ready' | 'failed';

export interface PartShape extends PartUse {
  /** What the part is now; another key is another shape. */
  key: string;
  state: ShapeState;
  /** Known before `ready` when only the mate geometry is missing. */
  record: PartRecord | null;
  /** Its masses are in the record, or cannot be had: they are not asked for (again). */
  weighed?: true;
  /** Why it `failed`, for the user. */
  message?: string;
  /** The features it `failed` for. */
  broken?: BrokenFeature[];
}

/** What did not work in the part; a shape it has is not all of it then. */
export const brokenOf = (s: PartShape | undefined): readonly BrokenFeature[] =>
  s?.record?.broken ?? s?.broken ?? [];

/** The id of a shape in the viewport and in the maps here. */
export const shapeId = (u: PartUse): string => `${u.partId}|${u.configurationId ?? ''}`;

/** What mates read from a shape, by persistent name. */
export function geometryIn(record: PartRecord): PartGeometry {
  const at = new Map<string, () => ConnectorGeometry | null>();
  const add = (key: string, read: () => ConnectorGeometry | null) =>
    // Two of the same name: neither is picked for the user.
    at.set(key, at.has(key) ? () => null : read);
  for (const c of record.connectors ?? []) {
    const mesh = record.bodies.find((b) => b.id === c.bodyId)?.mesh;
    mesh?.faceNames.forEach((name, i) => void add(`face|${name}`, () => connectorAt(c.faces, i)));
    mesh?.edgeNames.forEach((name, i) => void add(`edge|${name}`, () => connectorAt(c.edges, i)));
    c.vertexNames.forEach((name, i) => {
      const xyz = [0, 1, 2].map((k) => c.vertices[3 * i + k]) as Vec3;
      add(`vertex|${name}`, () => ({ kind: 'point', at: xyz }));
    });
  }
  return (ref) => at.get(`${ref.kind}|${ref.name}`)?.() ?? null;
}

/** `partKey` per part and configuration, worked out once for as long as nothing they read changes. */
export class PartKeys {
  private readonly keys = new Map<string, { part: unknown; params: unknown; key: string | null }>();

  /** Null when the part or the configuration is gone. */
  of(doc: WrenDoc, u: PartUse): string | null {
    const id = shapeId(u);
    const part = doc.parts.find((p) => p.id === u.partId);
    const had = this.keys.get(id);
    if (had && had.part === part && had.params === doc.params) return had.key;
    const missing =
      u.configurationId !== null && !part?.configurations?.some((c) => c.id === u.configurationId);
    const at = missing ? null : resolveConfiguration(doc, u.partId, u.configurationId).doc;
    const key = at && partKey(at, u.partId);
    this.keys.set(id, { part, params: doc.params, key });
    return key;
  }
}

export class AssemblyShapes {
  private readonly shapes = new Map<string, PartShape>();
  private readonly geometry = new WeakMap<PartRecord, PartGeometry>();
  private readonly keys = new PartKeys();
  private building = false;
  private disposed = false;

  /** `onChange`: something arrived or failed; ask again what is known. */
  constructor(
    private readonly wb: Workbench,
    private readonly onChange: () => void,
  ) {}

  get(u: PartUse): PartShape | undefined {
    return this.shapes.get(shapeId(u));
  }

  all(): readonly PartShape[] {
    return [...this.shapes.values()];
  }

  /** Nothing is being read or built. */
  get settled(): boolean {
    return this.all().every((s) => s.state === 'ready' || s.state === 'failed');
  }

  /** The mass of a shape that is there is still to come. */
  lacksMass(u: PartUse): boolean {
    const s = this.get(u);
    return s?.state === 'ready' && s.record !== null && !s.weighed && !isWeighed(s.record);
  }

  /** What the mates read; undefined until it is known. */
  geometryOf = (partId: Id, configurationId: Id | null): PartGeometry | undefined => {
    const s = this.get({ partId, configurationId });
    if (s?.state !== 'ready' || !s.record) return undefined;
    let g = this.geometry.get(s.record);
    if (!g) {
      g = geometryIn(s.record);
      this.geometry.set(s.record, g);
    }
    return g;
  };

  /**
   * What is on screen now, as `doc` has it: what is new is fetched, what is not used is dropped.
   * True when one of the shapes is another one than before.
   */
  follow(doc: WrenDoc, uses: readonly PartUse[]): boolean {
    let changed = false;
    const wanted = new Set<string>();
    for (const u of uses) {
      const id = shapeId(u);
      if (wanted.has(id)) continue;
      wanted.add(id);
      const key = this.keys.of(doc, u);
      const known = this.shapes.get(id);
      if (known && known.key === (key ?? '')) continue;
      changed = true;
      const { partId, configurationId } = u;
      if (key === null) {
        const message = 'The configuration it uses was deleted';
        const gone = { partId, configurationId, key: '', record: null, message };
        this.shapes.set(id, { ...gone, state: 'failed' });
        continue;
      }
      const shape: PartShape = { partId, configurationId, key, state: 'loading', record: null };
      this.shapes.set(id, shape);
      void this.load(doc, shape);
    }
    for (const id of [...this.shapes.keys()]) if (!wanted.has(id)) this.shapes.delete(id);
    return changed;
  }

  /** Tries again what failed. */
  retry(): void {
    for (const s of this.shapes.values()) {
      if (s.state !== 'failed' || s.key === '') continue;
      s.state = 'building';
      delete s.message;
      delete s.broken;
    }
    this.onChange();
    void this.build();
  }

  dispose(): void {
    this.disposed = true;
    this.shapes.clear();
  }

  private current(s: PartShape): boolean {
    return !this.disposed && this.shapes.get(shapeId(s)) === s;
  }

  private async load(doc: WrenDoc, s: PartShape): Promise<void> {
    const part = doc.parts.find((p) => p.id === s.partId);
    if (part?.features.length === 0) {
      // An empty part has nothing to build.
      s.record = { key: s.key, bodies: [], sketches: [], references: [], connectors: [] };
      s.state = 'ready';
      return;
    }
    const record = await this.wb.records.read(doc, s.partId, s.configurationId);
    if (!this.current(s)) return;
    s.record = record;
    s.state = record?.connectors ? 'ready' : 'building';
    this.onChange();
    void this.build();
  }

  /** Builds what is missing, one part at a time: the engine is serial, and each holds memory. */
  private async build(): Promise<void> {
    if (this.building) return;
    this.building = true;
    try {
      for (;;) {
        // The masses come last, when all is on screen (`load` comes back here).
        const next =
          this.all().find((s) => s.state === 'building') ??
          (this.settled ? this.all().find((s) => this.lacksMass(s)) : undefined);
        if (!next || this.disposed) return;
        const shown = next.state === 'ready';
        const failed = await this.wb.partTurns
          .run(() => this.buildOne(next))
          .catch((e: unknown) => String(e));
        if (!this.current(next)) continue;
        if (failed !== null) console.warn('A part of the assembly could not be built:', failed);
        next.weighed = true;
        if (!shown) next.state = failed === null ? 'ready' : 'failed';
        if (!shown && failed !== null) next.message = failed;
        this.onChange();
      }
    } finally {
      this.building = false;
    }
  }

  /**
   * Builds a part, shows it, and weighs it while the engine still has it; one that is `ready` is
   * built again for its mass only. Null when it worked, else why not.
   */
  private async buildOne(s: PartShape): Promise<string | null> {
    const { wb } = this;
    wb.ensureKernel();
    const modeling = await wb.boot?.modeling.catch(() => null);
    if (!modeling) return 'The geometry kernel did not start';
    await wb.loop?.whenIdle();
    await wb.config.builds.whenSettled();
    if (!this.current(s)) return null; // the part was edited meanwhile, or is no longer shown
    const { doc } = wb;
    const { partId, configurationId } = s;
    const part = doc.parts.find((p) => p.id === partId);
    if (!part || this.keys.of(doc, s) !== s.key) return null;
    const shown = resolveConfiguration(doc, partId, configurationId).doc;
    // As the part shows itself: the engine may still have it, or can keep it for when it is opened.
    const own = configurationId === (part.activeConfigurationId ?? null);
    const slot = own ? undefined : slotOf(configurationId);
    const { port } = modeling;
    const files = wb.attachmentsFor(shown, partId).map((a) => [a.path, a.bytes] as const);
    try {
      const result = await port.regenerate({
        doc: shown,
        partId,
        quality: wb.policy.meshQuality,
        massProperties: false,
        ...(slot ? { slot } : {}),
        ...(files.length > 0 ? { attachments: Object.fromEntries(files) } : {}),
      });
      if (!this.current(s)) return null;
      if (s.state === 'ready') {
        await this.weigh(port, shown, s, result);
        return null;
      }
      const read = await port.connectors?.(partId, slot);
      if (read && !read.ok) return read.error.message;
      if (read && read.value.revision !== result.revision) return 'It was rebuilt meanwhile';
      if (!this.current(s)) return null;
      const broken = result.features.find((f) => f.state === 'error');
      if (result.bodies.length === 0 && broken) {
        s.broken = brokenIn(result);
        return broken.error?.message ?? 'It has errors. Open it to fix them';
      }
      const record = recordOf(s.key, result, false);
      const before = s.record;
      for (const b of record.bodies) {
        const mass = before?.bodies.find((x) => x.id === b.id)?.massProperties;
        if (mass) b.massProperties = mass;
      }
      if (before?.weighed) record.weighed = true;
      record.connectors = read?.value.bodies ?? [];
      s.record = record;
      s.state = 'ready';
      wb.records.add(doc, partId, configurationId, record);
      this.onChange();
      if (this.lacksMass(s)) await this.weigh(port, shown, s, result);
      return null;
    } finally {
      if (own) wb.partBuilt(partId);
      else void port.closePart(partId, slot).catch(() => undefined);
    }
  }

  /**
   * Adds the masses to the record that is there: another one would be drawn again. It never fails:
   * what has no mass is said where the mass is shown, and is asked for again another time.
   */
  private async weigh(
    port: Pick<ModelingPort, 'massProperties'>,
    shown: WrenDoc,
    s: PartShape,
    result: RegenResult,
  ): Promise<void> {
    const { record } = s;
    if (!record || !port.massProperties) return;
    const material = shown.parts.find((p) => p.id === s.partId)?.material;
    const density = material && tryResolveDensity(material, undefined, scopeOf(shown));
    let answered = true;
    for (const b of result.bodies) {
      const to = record.bodies.find((x) => x.id === b.id);
      if (!to || to.massProperties) continue;
      const r = await port
        .massProperties(b.shape, density?.ok ? density.value : undefined)
        .catch(() => null);
      if (r?.ok) to.massProperties = r.value;
      answered &&= r !== null;
      if (!this.current(s)) return;
    }
    if (answered) record.weighed = true;
    this.wb.records.add(this.wb.doc, s.partId, s.configurationId, record);
  }
}

/** The mesh of the body a pick is on. */
export function meshIn(shape: PartShape | undefined, bodyId: string): MeshBuffers | undefined {
  return shape?.record?.bodies.find((b) => b.id === bodyId)?.mesh;
}
