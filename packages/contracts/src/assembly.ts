/**
 * Assemblies (PLAN §2.3, M6; docs/m6-design.md, ADR-108). Lead-owned.
 *
 * An assembly places instances of the project's parts, and of its other assemblies, and holds them
 * together with mates. Geometry stays in the parts: an assembly stores placements and references,
 * never shapes. A sub-assembly is rigid in its parent (its own mates are solved in its own frame).
 */

import type { Annotation, RefPoint } from './annotation';
import type { EntityRef, Expr, Frame, Id, PartProperties, Vec3 } from './document';

export interface Assembly {
  id: Id;
  name: string;
  /** Tree order. It carries no geometric meaning. */
  instances: Instance[];
  /** A set, kept sorted by id (store, merge and loader), so concurrent adds never conflict. */
  mates: Mate[];
  /** Tree folders of instances and of mates; a set sorted by id. Members point at their folder. */
  folders?: AssemblyFolder[];
  properties?: PartProperties;
  /** Sparse overrides over an implicit Default, as `Part.configurations` (ADR-074). */
  configurations?: AssemblyConfiguration[];
  /** Absent = Default. */
  activeConfigurationId?: Id;
  /** Annotations that measure the assembly; their refs carry a `path`. A set sorted by id. */
  annotations?: Annotation[];
  explodedViews?: ExplodedView[];
}

/** What an instance is a copy of. Both live in the same project. */
export type InstanceSource = { kind: 'part'; partId: Id } | { kind: 'assembly'; assemblyId: Id };

export interface Instance {
  id: Id;
  /** Shown in the tree, e.g. "Bracket 2". */
  name: string;
  of: InstanceSource;
  /**
   * The configuration of the part or sub-assembly. Absent = its Default, never "whatever is active
   * there": an assembly must not change because someone switched a part's view.
   */
  configurationId?: Id;
  /**
   * Where the instance is, in the assembly's frame (mm). With mates it is also where the solver
   * starts, and that decides which way a linkage folds, so a solved pose is written back here when
   * a drag or a mate edit ends. `z` and `x` are unit vectors at right angles.
   */
  placement: Frame;
  /** The solver may not move it. The app fixes the first instance of an assembly. */
  fixed?: boolean;
  suppressed?: boolean;
  hidden?: boolean;
  /** CSS hex; replaces the part's colour for this instance. */
  color?: string;
  /** An `AssemblyFolder` with `of: 'instances'`. */
  folderId?: Id;
}

/**
 * A tree folder. Members name it (`Instance.folderId`, `Mate.folderId`), so moving one is an edit
 * of that member alone and two people filing different things never conflict. Display only: a
 * folder is not a sub-assembly. Members need not be next to each other.
 */
export interface AssemblyFolder {
  id: Id;
  name: string;
  of: 'instances' | 'mates';
}

/**
 * What the two may still do: `fasten` nothing; `revolute` turn about z; `slider` slide along z;
 * `cylindrical` both; `planar` slide in the plane and turn about z; `ball` turn any way.
 */
export type MateType = 'fasten' | 'revolute' | 'slider' | 'cylindrical' | 'planar' | 'ball';

export interface Mate {
  id: Id;
  name: string;
  type: MateType;
  /** `a`'s frame is brought onto `b`'s, with `flip` and `offset` applied to `b`'s. */
  a: MateConnector;
  b: MateConnector;
  /** The z axes point against each other (two faces touching) instead of the same way. */
  flip?: boolean;
  /** Along (length) and about (angle) the z axis of `b`'s frame, where the type fixes them. */
  offset?: MateOffset;
  suppressed?: boolean;
  /** An `AssemblyFolder` with `of: 'mates'`. */
  folderId?: Id;
}

export interface MateOffset {
  distance?: Expr;
  angle?: Expr;
}

/**
 * A frame taken from picked geometry, so it follows the part when that changes. `ref.path` names
 * the instance; without a path the ref is the assembly's own origin (`origin:O`, `origin:XY` …).
 * `at` picks the point on the entity; absent: a planar face's centroid, the middle of a cylinder's
 * axis, a circular edge's centre, a straight edge's middle, the vertex.
 */
export interface MateConnector {
  ref: EntityRef;
  at?: RefPoint;
}

/** One configuration of an assembly: only what differs from Default is stored. */
export interface AssemblyConfiguration {
  id: Id;
  name: string;
  instances?: Record<Id, InstanceOverride>;
  mates?: Record<Id, MateOverride>;
  properties?: PartProperties;
}

export interface InstanceOverride {
  suppressed?: boolean;
  /** `null` = the part's Default; absent = as the instance says. */
  configurationId?: Id | null;
}

export interface MateOverride {
  suppressed?: boolean;
  offset?: MateOffset;
}

/**
 * Where components are drawn apart (ADR-117). It moves nothing: the placements, mates and masses
 * are those of the assembly. A component is moved by the sum of its steps.
 */
export interface ExplodedView {
  id: Id;
  name: string;
  /** The order they happen in while the view opens. */
  steps: ExplodeStep[];
}

export interface ExplodeStep {
  id: Id;
  instances: Id[];
  /** Unit vector in the assembly's frame. */
  direction: Vec3;
  distance: Expr;
}

/**
 * Something about an assembly that needs the user's attention. It opens and shows everything else;
 * what a problem names is left out, never replaced by a guess (packages/document
 * `assemblyProblems`).
 */
export interface AssemblyProblem {
  kind: /** The part or assembly an instance shows is not in the project. */
    | 'sourceMissing'
    | 'configurationMissing'
    /** The assembly would contain itself. */
    | 'cycle'
    /** A mate or an exploded view names an instance that is not there. */
    | 'instanceMissing'
    /** Both ends of a mate are on the same instance. */
    | 'sameInstance';
  instanceId?: Id;
  mateId?: Id;
  message: string;
}
