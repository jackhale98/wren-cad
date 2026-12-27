/**
 * An exploded view on screen (M6 6.5, ADR-117): where it puts the components, and the drag that
 * takes one out along an axis. It changes the view and its steps, never a placement.
 */

import type {
  ExplodedView,
  ExplodeStep,
  Expr,
  Frame,
  Id,
  Marker,
  Vec3,
  WrenDoc,
} from '@wren-cad/contracts';
import {
  type AssemblyLeaf,
  type ExplodeOffsets,
  explodeOffsets,
  nextExplodedViewName,
  ulid,
} from '@wren-cad/document';
import type { ExplodeDirection } from '@wren-cad/ui/assembly';
import { observable } from '../app/observable';
import { distanceExpr, snapDistance } from '../model/faces';
import type { AssemblySession } from './session';

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const along = (a: Vec3, d: Vec3, by: number): Vec3 => [
  a[0] + d[0] * by,
  a[1] + d[1] * by,
  a[2] + d[2] * by,
];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const reversed = (d: Vec3): Vec3 => d.map((v) => (v === 0 ? 0 : -v)) as Vec3;
/** Within about a quarter of a degree of the same line, either way round. */
const parallel = (a: Vec3, b: Vec3): boolean => Math.abs(dot(a, b)) > 1 - 1e-5;

const AXES: readonly Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const NAMES = ['x', 'y', 'z'] as const;

/** The way a direction is offered in the panel. */
export function directionOf(d: Vec3): ExplodeDirection {
  const k = AXES.findIndex((a) => parallel(a, d));
  const name = NAMES[k];
  if (!name) return 'other';
  return (d[k] as number) < 0 ? `-${name}` : name;
}

/** Null for `other`, which is only ever what a step already has. */
export function vectorOf(d: ExplodeDirection): Vec3 | null {
  if (d === 'other') return null;
  const axis = AXES[NAMES.indexOf(d.replace('-', '') as 'x')] as Vec3;
  return d.startsWith('-') ? reversed(axis) : axis;
}

/** The lines a component can be taken out along: the assembly's axes, then its own. */
export function linesOf(frame: Frame): Vec3[] {
  const own = [frame.x, cross(frame.z, frame.x), frame.z];
  return [...AXES, ...own.filter((d) => !AXES.some((a) => parallel(a, d)))];
}

/**
 * The line whose picture on the screen goes the way the pointer went. One that points at the eye
 * is not among them: no movement of the pointer means it. An axis of the assembly wins over one of
 * the component that looks almost the same.
 */
export function lineFor(
  lines: readonly Vec3[],
  went: { x: number; y: number },
  onScreen: (line: Vec3) => { x: number; y: number },
): Vec3 | null {
  const length = Math.hypot(went.x, went.y);
  const seen = lines.map((line) => ({ line, at: onScreen(line) }));
  const longest = Math.max(...seen.map(({ at }) => Math.hypot(at.x, at.y)));
  let best: Vec3 | null = null;
  let most = 0;
  for (const { line, at } of seen) {
    const l = Math.hypot(at.x, at.y);
    if (l < 1 || l < longest * 0.12) continue;
    const score = Math.abs(at.x * went.x + at.y * went.y) / (l * length);
    if (score <= most + 0.01) continue;
    most = score;
    best = line;
  }
  return best;
}

/**
 * How far along `line` from `from` is the point nearest to what the pointer is on (`ray`); null
 * when it looks along the line, where any point would do.
 */
export function distanceAlong(from: Vec3, line: Vec3, ray: { at: Vec3; to: Vec3 }): number | null {
  const b = dot(line, ray.to);
  const open = 1 - b * b;
  if (open < 1e-3) return null;
  const w = along(from, ray.at, -1);
  return (b * dot(ray.to, w) - dot(line, w)) / open;
}

const sameSet = (a: readonly Id[], b: readonly Id[]): boolean =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * The steps with `ids` moved to `distance` along `line`. Two steps of the same components along
 * one line are one step: where the components end up is the same.
 */
export function withStep(
  steps: readonly ExplodeStep[],
  ids: readonly Id[],
  line: Vec3,
  distance: number,
): ExplodeStep[] {
  const direction = distance < 0 ? reversed(line) : line;
  const next = { direction, distance: distanceExpr(Math.abs(distance)) };
  const k = steps.findIndex((s) => sameSet(s.instances, ids) && parallel(s.direction, line));
  if (snapDistance(distance) === 0) return steps.filter((_, i) => i !== k);
  if (k < 0) return [...steps, { id: ulid(), instances: [...ids], ...next }];
  return steps.map((s, i) => (i === k ? { ...s, ...next } : s));
}

/** How far these components are along a line already, by the one step that does it. */
export function stepDistance(
  doc: WrenDoc,
  steps: readonly ExplodeStep[],
  ids: readonly Id[],
  line: Vec3,
): number {
  const s = steps.find((x) => sameSet(x.instances, ids) && parallel(x.direction, line));
  const offset = s && explodeOffsets(doc, [s]).offsets.get(s.instances[0] as Id);
  return offset ? dot(offset, line) : 0;
}

/** The steps without these components; a step that has no other goes. */
export function withoutInstances(steps: readonly ExplodeStep[], ids: readonly Id[]): ExplodeStep[] {
  return steps.flatMap((s) => {
    const instances = s.instances.filter((id) => !ids.includes(id));
    if (instances.length === s.instances.length) return [s];
    return instances.length > 0 ? [{ ...s, instances }] : [];
  });
}

/** The way each component took from its place, as dashed lines from where its middle was. */
export function trails(
  steps: readonly ExplodeStep[],
  moves: readonly Vec3[],
  middleOf: (id: Id) => Vec3 | null,
): Marker[] {
  const paths = new Map<Id, Vec3[]>();
  steps.forEach((s, k) => {
    const move = moves[k];
    if (!move || Math.hypot(...move) < 1e-6) return;
    for (const id of s.instances) {
      const middle = paths.has(id) ? null : middleOf(id);
      const path = paths.get(id) ?? (middle ? [middle] : null);
      if (!path) continue;
      path.push(along(path.at(-1) as Vec3, move, 1));
      paths.set(id, path);
    }
  });
  return [...paths.values()].map((points) => ({
    kind: 'polyline',
    points,
    tone: 'muted',
    dashed: true,
  }));
}

/** What the pointer is on: a point, and the way it looks from there. */
export interface PointerRay {
  at: Vec3;
  to: Vec3;
}

interface Pull {
  /** What was pressed, and what goes with it. */
  ids: Id[];
  grab: Vec3;
  from: PointerRay;
  /** Set once it goes somewhere. */
  line: Vec3 | null;
  /** How far it was before. */
  start: number;
  steps: ExplodeStep[];
}

/** The exploded view an open assembly shows, if it shows one. */
export class Exploded {
  private pull: Pull | null = null;
  /** "Pin 1: 40 mm along Z", while a component is dragged. */
  readonly pulling = observable<string | null>(null);

  constructor(private readonly s: AssemblySession) {}

  /** Its id (of one that may not be there yet) and how far it is open; null: not exploded. */
  get open(): { viewId: Id; amount: number } | null {
    const { tool } = this.s.view.get();
    return tool?.kind === 'explode' ? tool : null;
  }

  /** The view as the document has it: null before its first step. */
  get view(): ExplodedView | null {
    const id = this.open?.viewId;
    return this.s.assembly?.explodedViews?.find((v) => v.id === id) ?? null;
  }

  /** With the one that is being dragged. */
  get steps(): readonly ExplodeStep[] {
    return this.pull?.line ? this.pull.steps : (this.view?.steps ?? []);
  }

  get dragging(): boolean {
    return this.pull?.line != null;
  }

  private get offsets(): ExplodeOffsets | null {
    const { open } = this;
    return open && explodeOffsets(this.s.doc, this.steps, open.amount);
  }

  /** Why the distance of a step is of no use. */
  get failed(): ReadonlyMap<Id, string> {
    return this.offsets?.failed ?? new Map();
  }

  /** Parts where the view shows them, from where they are. */
  place(leaves: readonly AssemblyLeaf[]): readonly AssemblyLeaf[] {
    const at = this.offsets?.offsets;
    if (!at || at.size === 0) return leaves;
    return leaves.map((l) => {
      const by = at.get(l.path[0] as Id);
      return by ? { ...l, frame: { ...l.frame, origin: along(l.frame.origin, by, 1) } } : l;
    });
  }

  /** The ways the components took. `middleOf`: of a component where it belongs. */
  trails(middleOf: (id: Id) => Vec3 | null): Marker[] {
    const o = this.offsets;
    return o ? trails(this.steps, o.moves, middleOf) : [];
  }

  // ------------------------------------------------------------------ dragging one out

  /** The start of a drag of a component, with all that is selected when it is one of them. */
  press(id: Id, grab: Vec3, from: PointerRay): void {
    const { selected } = this.s.view.get();
    const ids = selected.includes(id) ? [...selected] : [id];
    this.pull = { ids, grab, from, line: null, start: 0, steps: [] };
  }

  /** `went`: the pointer, in px since the press. `size`: about how large the assembly is, mm. */
  move(
    ray: PointerRay,
    went: { x: number; y: number },
    onScreen: (from: Vec3, to: Vec3) => { x: number; y: number },
    size: number,
  ): void {
    const { pull, open } = this;
    const { doc, solved } = this.s;
    if (!pull || !open) return;
    if (!pull.line) {
      const frame = solved.frames.get(pull.ids[0] as Id);
      if (!frame) return;
      pull.line = lineFor(linesOf(frame), went, (line) =>
        onScreen(pull.grab, along(pull.grab, line, size * 0.1)),
      );
      if (!pull.line) return;
      pull.start = stepDistance(doc, this.view?.steps ?? [], pull.ids, pull.line);
      pull.steps = [...(this.view?.steps ?? [])];
      // A step is dragged where it ends, not somewhere on the way there.
      if (open.amount < 1) this.setAmount(1);
    }
    const now = distanceAlong(pull.grab, pull.line, ray);
    const then = distanceAlong(pull.grab, pull.line, pull.from);
    if (now === null || then === null) return;
    const by = snapDistance(pull.start + now - then);
    pull.steps = withStep(this.view?.steps ?? [], pull.ids, pull.line, by);
    const way = directionOf(pull.line);
    this.pulling.set(
      `${this.s.namesOf(pull.ids)}: ${distanceExpr(by)}${way === 'other' ? '' : ` along ${way.toUpperCase()}`}`,
    );
    this.s.refreshShown();
  }

  /** Ends the drag; false when nothing was dragged. */
  release(keep: boolean): boolean {
    const { pull } = this;
    this.pull = null;
    this.pulling.set(null);
    if (!pull?.line) return false;
    if (!keep || !this.store(pull.steps, `Explode ${this.s.namesOf(pull.ids)}`)) {
      this.s.refreshShown();
    } else this.s.select(pull.ids);
    return true;
  }

  // ------------------------------------------------------------------ the panel

  setAmount(amount: number): void {
    const { open } = this;
    if (open) this.s.setTool({ kind: 'explode', viewId: open.viewId, amount });
  }

  /** One undo step; a view comes into being with its first step. */
  private store(steps: ExplodeStep[], label: string): boolean {
    const { assembly } = this.s;
    const { open, view } = this;
    if (!assembly || !open || (!view && steps.length === 0)) return false;
    const assemblyId = assembly.id;
    if (view) {
      return this.s.edit(
        [{ kind: 'updateExplodedView', assemblyId, view: { ...view, steps } }],
        label,
      );
    }
    const made = { id: open.viewId, name: nextExplodedViewName(assembly), steps };
    return this.s.edit([{ kind: 'addExplodedView', assemblyId, view: made }], label);
  }

  private change(stepId: Id, patch: Partial<ExplodeStep>): void {
    const steps = this.view?.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s));
    const s = steps?.find((x) => x.id === stepId);
    if (steps && s) this.store(steps, `Explode ${this.s.namesOf(s.instances)}`);
  }

  setDirection(stepId: Id, to: ExplodeDirection): void {
    const direction = vectorOf(to);
    if (direction) this.change(stepId, { direction });
  }

  setDistance(stepId: Id, distance: Expr): void {
    if (distance.trim() !== '') this.change(stepId, { distance });
  }

  removeStep(stepId: Id): void {
    const { view } = this;
    const step = view?.steps.find((s) => s.id === stepId);
    if (!view || !step) return;
    const label = `Put ${this.s.namesOf(step.instances)} back`;
    this.store(
      view.steps.filter((s) => s !== step),
      label,
    );
  }

  /** Delete: the components go back to their places. */
  putBack(ids: readonly Id[]): void {
    const { view } = this;
    if (!view) return;
    const steps = withoutInstances(view.steps, ids);
    const same = steps.length === view.steps.length && steps.every((s, k) => s === view.steps[k]);
    if (!same) this.store(steps, `Put ${this.s.namesOf(ids)} back`);
  }

  rename(name: string): void {
    const { view } = this;
    const { assembly } = this.s;
    const text = name.trim();
    if (!view || !assembly || text === '' || text === view.name) return;
    this.s.edit(
      [{ kind: 'updateExplodedView', assemblyId: assembly.id, view: { ...view, name: text } }],
      `Rename ${view.name}`,
    );
  }

  /** Deletes the view and shows the assembly together again. */
  remove(): void {
    const { view } = this;
    const { assembly } = this.s;
    if (!view || !assembly) return;
    this.s.endTool();
    this.s.edit([{ kind: 'removeExplodedView', assemblyId: assembly.id, viewId: view.id }]);
  }
}
