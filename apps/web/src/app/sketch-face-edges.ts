/**
 * Fetches the outline of the face a sketch lies on, projected into the sketch by the kernel worker
 * (sketch/model-edges.ts says what for). Only a sketch on a face of the model has one; a sketch on
 * an origin plane or a reference plane has nothing under it that is certainly meant.
 */

import type { EntityRef, Frame, Id, SketchEntity, SketchFeature } from '@wren-cad/contracts';
import { nameTouchesFeature } from '@wren-cad/document';
import type { KernelProjectionApi } from '@wren-cad/kernel-client';
import type { PlaneFrame } from '../model/frames';
import { modelIds } from '../sketch/model-edges';
import type { Workbench } from './workbench';

/** A face with more edges than this (a perforated sheet) offers the outer ones and stops. */
const MAX_EDGES = 200;

export class FaceEdges {
  /** Curves and their end points under `model:` ids, each with its edge as `source`. */
  entities: readonly SketchEntity[] = [];
  /** Where each edge is in the shape last asked, to name it properly when it is used. */
  private readonly at = new Map<string, { bodyId: string; index: number }>();
  private asked = '';
  private made = 0;

  constructor(
    private readonly wb: Workbench,
    private readonly changed: () => void,
  ) {}

  /** Asks again when the face, its shape or the sketch plane is another than last time. */
  async sync(f: SketchFeature, frame: PlaneFrame): Promise<void> {
    const port = this.wb.modeling?.port as Partial<KernelProjectionApi> | undefined;
    const view = this.wb.regen.get();
    if (!port?.projectFaceOutline || view?.source !== 'live') return;
    const body =
      f.on.kind === 'face'
        ? view.result.bodies.find((b) => b.mesh.faceNames.includes(f.on.name))
        : undefined;
    const face = body?.mesh.faceNames.indexOf(f.on.name) ?? -1;
    const key = body ? `${body.shape}|${face}|${JSON.stringify(frame)}` : '';
    if (key === this.asked) return;
    this.asked = key;
    if (!body) return this.show([]);
    const plane: Frame = { origin: frame.origin, z: frame.z, x: frame.x };
    const [outline, edit] = await Promise.all([
      port.projectFaceOutline(body.shape, face, plane).catch(() => null),
      import('@wren-cad/sketch/edit'),
    ]);
    if (this.asked !== key || !outline?.ok) return; // a newer shape is on its way
    // The model on screen has every feature in it. What this sketch or a later feature made is not
    // there yet when the sketch is solved, so it cannot be built on.
    const features = this.wb.part?.features ?? [];
    const later = features.slice(features.findIndex((x) => x.id === f.id));
    const made: SketchEntity[] = [];
    const id = modelIds(this.made);
    this.at.clear();
    for (const e of outline.value.slice(0, MAX_EDGES)) {
      const name = body.mesh.edgeNames[e.edge];
      if (!name || this.at.has(name) || later.some((x) => nameTouchesFeature(name, x.id))) continue;
      const ref: EntityRef = { name, kind: 'edge' };
      this.at.set(name, { bodyId: body.id, index: e.edge });
      for (const curve of e.curves) {
        const r = edit.convertEntities({ entities: [], constraints: [] }, [{ ref, curve }], {
          construction: true,
          id,
        });
        if (r.ok) made.push(...r.sketch.entities);
      }
    }
    this.made += made.length;
    this.show(made);
  }

  /** The full reference of an edge that is about to be used. */
  async refOf(ref: EntityRef): Promise<EntityRef | null> {
    const at = this.at.get(ref.name);
    if (!at) return null;
    const hit = { ...at, kind: 'edge' as const, point: [0, 0, 0] as [number, number, number] };
    return this.wb.refFor({ ...hit, distancePx: 0 });
  }

  /** The ids edges got when they came into the sketch (`adoptModelEdges`). */
  readonly ids = new Map<Id, Id>();

  private show(entities: readonly SketchEntity[]): void {
    if (entities.length === 0 && this.entities.length === 0) return;
    this.entities = entities;
    this.changed();
  }
}
