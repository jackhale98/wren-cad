/**
 * Annotations of an assembly (M6): what each of them refers to is on a part, so it is resolved where
 * a part's own annotations are, in the regen of that part, and put where the assembly has the
 * component. A `Probe` is what is asked of a part. A value between components is measured from the
 * places of the assembly as it stands, also in an exploded view; a component that is gone is never
 * replaced by another.
 */

import type {
  Annotation,
  AnnotationAnchor,
  AnnotationResolution,
  EntityRef,
  Expr,
  Frame,
  Id,
  KernelError,
  UnresolvedRef,
  Vec3,
} from '@wren-cad/contracts';
import { type AssemblyLeaf, resolveInstancePath } from '@wren-cad/document';
import { anchorIn, measureAnchors } from '@wren-cad/drawing';
import type { AssemblyData } from './assembly-source';
import { host } from './host';
import { APART } from './state';

/** One question to a part: an annotation it does not have, resolved as if it had. */
export interface Probe {
  key: string;
  annotation: Annotation;
}

/** What is asked for: a ref, for which kind of annotation. */
export interface AnchorAsk {
  ref: EntityRef;
  annotationKind?: Annotation['kind'];
}

const origin = { kind: 'model' as const };
/** Read from the one part they are on, value and all. */
const ON_ONE = new Set<Annotation['kind']>(['radius', 'diameter', 'holeCallout']);

const probe = (annotation: Omit<Annotation, 'id'>): Probe => ({
  key: JSON.stringify(annotation),
  annotation: { ...annotation, id: '' } as Annotation,
});
const inPart = ({ path: _, ...ref }: EntityRef): EntityRef => ref;

/** What the parts are asked for one annotation, with the path of the component each is for. */
export function probesOf(a: Annotation): { path: readonly Id[]; probe: Probe }[] {
  const [first] = a.refs;
  if (ON_ONE.has(a.kind)) {
    if (!first?.path) return [];
    const count = 'text' in a && typeof a.text === 'object' && 'count' in a.text && !!a.text.count;
    const own = {
      kind: a.kind,
      origin,
      refs: [inPart(first)],
      ...(a.kind === 'holeCallout' ? { source: a.source } : {}),
      ...(count ? { text: { count: true } } : {}),
    } as unknown as Omit<Annotation, 'id'>;
    return [{ path: first.path, probe: probe(own) }];
  }
  return a.refs.flatMap((ref, i) => {
    if (!ref.path) return [];
    const at = a.at?.[i];
    const note = {
      kind: 'note',
      origin,
      refs: [inPart(ref)],
      ...(at && at !== 'self' ? { at: [at] } : {}),
      text: '',
    } as Omit<Annotation, 'id'>;
    return [{ path: ref.path, probe: probe(note) }];
  });
}

/** The annotation that asks what `refAnchors` asks: the one that is about to be made. */
export const askOf = ({ ref, annotationKind }: AnchorAsk): Annotation =>
  ({
    id: '',
    kind: annotationKind === 'radius' || annotationKind === 'diameter' ? annotationKind : 'note',
    origin,
    refs: [ref],
  }) as unknown as Annotation;

export interface Resolved {
  resolutions: Map<Id, AnnotationResolution>;
  /** Why what an annotation refers to is not there, in words. */
  causes: Map<Id, string>;
}

const err = (message: string, hint?: string): KernelError => ({
  code: 'UNRESOLVED_REFERENCE',
  message,
  ...(hint ? { hint } : {}),
});

const keyOf = (path: readonly Id[]) => path.join('/');
const NO_MOVE: Vec3 = [0, 0, 0];

export class AnnotationResolver {
  private readonly leaves: ReadonlyMap<string, AssemblyLeaf>;

  /** `offsets`: how far an exploded view moves each component of the assembly itself. */
  constructor(
    private readonly data: AssemblyData,
    configurationId: Id | null,
    private readonly offsets: ReadonlyMap<Id, Vec3>,
    private readonly evaluate: (e: Expr, kind: 'length' | 'angle') => number | undefined,
  ) {
    this.leaves = new Map(data.leaves(configurationId).map((l) => [keyOf(l.path), l]));
  }

  all(annotations: readonly Annotation[]): Resolved {
    const out: Resolved = { resolutions: new Map(), causes: new Map() };
    const byId = new Map(annotations.map((a) => [a.id, a]));
    const applied = (a: Annotation) => ('appliesTo' in a && a.appliesTo !== undefined ? 1 : 0);
    // What a datum or a frame applies to comes first.
    for (const a of [...annotations].sort((x, y) => applied(x) - applied(y)))
      out.resolutions.set(a.id, this.one(a, byId, out));
    return out;
  }

  /** The place of a ref in the view, for what is about to be made; null when it is not known. */
  anchor(ask: AnchorAsk): AnnotationAnchor | null {
    const a = askOf(ask);
    const r = this.one(a, new Map(), { resolutions: new Map(), causes: new Map() });
    return r.anchors?.[0] ?? null;
  }

  private moveOf(ref: EntityRef): Vec3 {
    return this.offsets.get(ref.path?.[0] ?? '') ?? NO_MOVE;
  }

  private one(
    a: Annotation,
    byId: ReadonlyMap<Id, Annotation>,
    done: Resolved,
  ): AnnotationResolution {
    const base = { annotationId: a.id };
    if (a.suppressed) return { ...base, state: 'suppressed' };
    const unresolved: UnresolvedRef[] = [];
    let error: KernelError | undefined;
    let suppressed = false;
    const why = (text: string) => {
      if (!done.causes.has(a.id)) done.causes.set(a.id, text);
    };

    /** Where the component is, or why there is none. */
    const leafOf = (ref: EntityRef, i: number): AssemblyLeaf | null => {
      const path = ref.path ?? [];
      const leaf = this.leaves.get(keyOf(path));
      const { doc, assembly } = this.data;
      const target = resolveInstancePath(doc, assembly.id, path);
      if (target.ok && !leaf) suppressed = true;
      else if (!target.ok) {
        unresolved.push({ path: `/refs/${i}`, ref, reason: 'missing' });
        why(target.reason);
      }
      return (target.ok && leaf) || null;
    };
    const placeOf = (leaf: AssemblyLeaf): string => {
      const { doc, assembly } = this.data;
      const t = resolveInstancePath(doc, assembly.id, leaf.path);
      return t.ok ? t.value.instance.name : 'the component';
    };
    /** What the part answered, its refs numbered as the annotation's. */
    const answerOf = (leaf: AssemblyLeaf, p: Probe, ref: EntityRef, i: number) => {
      const part = this.data.partOf(leaf);
      const answer = part?.found.get(p.key);
      if (answer?.state === 'suppressed') suppressed = true;
      else if (answer?.state !== 'ok') {
        unresolved.push({
          ...(answer?.unresolved?.[0] ?? { reason: 'missing' as const }),
          path: `/refs/${i}`,
          ref,
        });
        const feature = this.data.doc.parts
          .find((x) => x.id === leaf.partId)
          ?.features.find((f) => f.id === answer?.cause?.featureId)?.name;
        const what = { deleted: 'was deleted', suppressed: 'is suppressed' }[
          answer?.cause?.kind as string
        ];
        why(
          part?.problem
            ? `${placeOf(leaf)} could not be built`
            : feature
              ? `${feature} in ${placeOf(leaf)} ${what ?? 'changed'}`
              : `${placeOf(leaf)} no longer has it`,
        );
      }
      return answer;
    };

    const probes = probesOf(a);
    const still: (AnnotationAnchor | null)[] = [];
    let measured: number | undefined;
    let instances: EntityRef[] | undefined;
    let count: number | undefined;
    if (ON_ONE.has(a.kind)) {
      const [ref] = a.refs;
      const [asked] = probes;
      if (!ref || !asked) error = err('It names no component');
      else {
        const leaf = leafOf(ref, 0);
        const answer = leaf && answerOf(leaf, asked.probe, ref, 0);
        const anchor = answer?.anchors?.[0];
        still.push(leaf && anchor ? anchorIn(leaf.frame, anchor) : null);
        measured = answer?.value ?? answer?.measured;
        instances = answer?.instances?.map((x) => ({
          ...x,
          ...(ref.path ? { path: ref.path } : {}),
        }));
        count = answer?.count;
      }
    } else {
      let k = 0;
      a.refs.forEach((ref, i) => {
        const leaf = leafOf(ref, i);
        const p = ref.path ? probes[k++]?.probe : undefined;
        const anchor = leaf && p && answerOf(leaf, p, ref, i)?.anchors?.[0];
        still.push(leaf && anchor ? anchorIn(leaf.frame, anchor) : null);
      });
    }

    // Datums by id, and the dimension a datum or a frame applies to.
    if (a.kind === 'geometricTolerance')
      (a.datums ?? []).forEach((c, i) => {
        c.datums.forEach((d, j) => {
          const target = 'datum' in d ? byId.get(d.datum) : undefined;
          if (target?.kind !== 'datumFeature') {
            const name = 'datum' in d ? d.datum : d.label;
            const ref: EntityRef = { name, kind: 'body' };
            unresolved.push({ path: `/datums/${i}/datums/${j}`, ref, reason: 'missing' });
          } else if (target.suppressed) suppressed = true;
        });
      });
    if ((a.kind === 'geometricTolerance' || a.kind === 'datumFeature') && a.appliesTo) {
      const of = done.resolutions.get(a.appliesTo);
      if (!of) {
        const ref: EntityRef = { name: a.appliesTo, kind: 'body' };
        unresolved.push({ path: '/appliesTo', ref, reason: 'missing' });
      } else if (of.state === 'suppressed') suppressed = true;
      else if (of.state === 'needsAttention')
        error = err('The dimension it applies to needs attention', 'Fix that dimension first.');
    }
    if (suppressed && unresolved.length === 0 && !error) return { ...base, state: 'suppressed' };

    const anchors = still.map((x, i) => {
      const by = this.moveOf(a.refs[i] as EntityRef);
      const frame: Frame = { origin: by, z: [0, 0, 1], x: [1, 0, 0] };
      return x && anchorIn(frame, x);
    });
    const whole = still.length > 0 && still.every((x) => x !== null);
    if (whole && !error) {
      const [from, ...rest] = a.refs.map((r) => this.moveOf(r));
      const apart = rest.some((m) => m.some((v, k) => Math.abs(v - (from?.[k] ?? 0)) > 1e-9));
      if (apart && host.ANNOTATION_DEFS[a.kind].isDimension) error = err(APART);
      else {
        const m = measureAnchors(a, still as AnnotationAnchor[]);
        if (typeof m === 'number') measured = m;
        else if (m && !('nominal' in a && a.nominal !== undefined)) error = err(m.reason, m.hint);
      }
    }
    let value = measured;
    if (!error && 'nominal' in a && a.nominal !== undefined) {
      value = this.evaluate(a.nominal, a.kind === 'angle' ? 'angle' : 'length');
      if (value === undefined) error = err('The stated value has no result', 'Correct the value.');
    }
    const valued = host.ANNOTATION_DEFS[a.kind].valueForm !== undefined;
    if (valued && value === undefined && unresolved.length === 0)
      error ??= err('This dimension has no value');
    const more = {
      ...(a.refs.length > 0 ? { anchors } : {}),
      ...(measured !== undefined ? { measured } : {}),
      ...(instances ? { instances } : {}),
    };
    if (unresolved.length > 0 || error)
      return {
        ...base,
        state: 'needsAttention',
        ...more,
        ...(unresolved.length > 0 ? { unresolved } : {}),
        error: error ?? err('A reference no longer exists', 'Reattach the highlighted reference.'),
      };
    return {
      ...base,
      state: 'ok',
      ...more,
      ...(valued && value !== undefined ? { value } : {}),
      ...(count !== undefined ? { count } : {}),
    };
  }
}
