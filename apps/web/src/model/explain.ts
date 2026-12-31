/**
 * Plain-language feature errors the app can say better than the engine (PLAN 9.2 "one-line human
 * explanation and a suggested fix"). Today: fillet / chamfer with "Propagate along tangent edges"
 * off. OCCT cannot stop a blend inside a tangent chain, so the kernel refuses with
 * UNSUPPORTED_FEATURE and lists the selection plus the tangent edges it would pull in (ADR-040);
 * the message here names those edges in the user's own terms.
 */

import type {
  EntityRef,
  Feature,
  FeatureStatus,
  Id,
  RegenResult,
  WrenDoc,
} from '@wren-cad/contracts';
import { Namer } from '@wren-cad/sketch';
import { missingPick } from '../features/factories';
import { featureIn, featureNamed } from './parts';

/** "fillet face of Fillet 1", "side of Arc 2 (Extrude 1)", "end face of Extrude 1". */
export function describeFaceName(doc: WrenDoc, name: string): string {
  const m = /^F([0-9A-Z]+):(.*)$/.exec(name);
  const f = m ? featureIn(doc, m[1]) : undefined;
  if (!m || !f) return 'a face';
  const role = m[2] as string;
  // Boolean / push-pull images keep the original face name inside `face(...)`.
  const inner = /^face\((.*)\)$/.exec(role);
  if (inner) return describeFaceName(doc, inner[1] as string);
  const side = /^side\(S([0-9A-Z]+):e\(([^)]+)\)\)$/.exec(role);
  if (side) {
    const sk = featureIn(doc, side[1]);
    const curve = sk?.type === 'sketch' ? new Namer(sk.entities).entity(side[2] as Id) : 'a curve';
    return `side of ${curve} (${f.name})`;
  }
  const word = /^[a-z]+/i.exec(role)?.[0] ?? 'face';
  const noun: Record<string, string> = {
    end: 'end face',
    start: 'start face',
    fillet: 'fillet face',
    chamfer: 'chamfer face',
    wall: 'wall',
    rim: 'rim',
  };
  return `${noun[word] ?? `${word} face`} of ${f.name}`;
}

/** "the edge between the end face of Extrude 1 and the side of Arc 2 (Extrude 1)". */
export function describeEdgeName(doc: WrenDoc, name: string): string {
  const m = /^edge\((.*)\)$/.exec(name);
  if (!m) return 'an edge';
  // Split `A|B` at the top-level bar (names nest parentheses).
  const body = m[1] as string;
  let depth = 0;
  let cut = -1;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === '|' && depth === 0) {
      cut = i;
      break;
    }
  }
  if (cut < 0) return 'an edge';
  const a = describeFaceName(doc, body.slice(0, cut));
  const b = describeFaceName(doc, body.slice(cut + 1));
  return `the edge between the ${a} and the ${b}`;
}

/**
 * What a reference is, in words, for a report that cannot point at it: "Line 3 of Sketch 2", "the
 * side of Arc 2 (Extrude 1)", "an axis or centre of Extrude 1".
 */
export function describeSpot(doc: WrenDoc, ref: Pick<EntityRef, 'name'>): string {
  const inSketch = /^S([0-9A-Z]+):[ep]\(([^)]+)\)/.exec(ref.name);
  const sketch = inSketch ? featureIn(doc, inSketch[1]) : undefined;
  if (inSketch && sketch?.type === 'sketch')
    return `${new Namer(sketch.entities).entity(inSketch[2] as Id)} of ${sketch.name}`;
  if (ref.name.startsWith('edge(')) return describeEdgeName(doc, ref.name);
  if (/^F[0-9A-Z]+:/.test(ref.name)) return `the ${describeFaceName(doc, ref.name)}`;
  const owner = featureNamed(doc, ref.name);
  return owner ? `an axis or centre of ${owner.name}` : 'a plane or axis of the part';
}

const isBlend = (f: Feature | undefined): f is Extract<Feature, { type: 'fillet' | 'chamfer' }> =>
  f?.type === 'fillet' || f?.type === 'chamfer';

/**
 * The status with a clearer message where the app knows one. A fillet or chamfer that may not
 * propagate and was refused for tangent edges names the edges that would be pulled in and how to
 * proceed; the kernel's own text stays in `detail`.
 */
export function explainStatus(doc: WrenDoc, status: FeatureStatus): FeatureStatus {
  const e = status.error;
  if (!e) return status;
  if (status.state === 'needsAttention' || status.state === 'error') {
    const at = featureIn(doc, status.featureId);
    const missing = at ? missingPick(at) : null;
    if (missing !== null) {
      // Never picked is not lost: no old place, no cause, nothing to pick again.
      const { unresolved: _u, cause: _c, ...rest } = status;
      return {
        ...rest,
        state: 'needsAttention',
        error: { code: 'UNRESOLVED_REFERENCE', message: missing },
      };
    }
  }
  if (e.code !== 'UNSUPPORTED_FEATURE') return status;
  const f = featureIn(doc, status.featureId);
  if (!isBlend(f) || f.propagate !== false) return status;
  const picked = new Set(f.edges.map((r) => r.name));
  const extra = (e.entityRefs ?? []).filter((n) => !picked.has(n) && n.startsWith('edge('));
  if (extra.length === 0) return status;
  const what = f.type === 'fillet' ? 'fillet' : 'chamfer';
  const n = extra.length;
  const list = extra.map((x) => describeEdgeName(doc, x));
  return {
    ...status,
    error: {
      ...e,
      message: `The ${what} can’t stop at a tangent edge: ${n} tangent edge${n === 1 ? '' : 's'} continue${n === 1 ? 's' : ''} the selection (${list.join('; ')}).`,
      hint: `Turn on “Propagate along tangent edges”, or add ${n === 1 ? 'that edge' : 'those edges'} to the selection.`,
      detail: [e.detail, e.message].filter(Boolean).join(' · '),
    },
  };
}

/**
 * A `blocked` feature names the feature it waits on; when that one is blocked too, the real news
 * is further up the chain. Follows `blocked` links to the first feature that is not blocked (the
 * one that failed or needs attention), so the message and its button point at the root cause.
 * Cycles stop where they started; a status without a cause is returned as it is, never invented.
 */
export function followBlockedCauses(statuses: readonly FeatureStatus[]): FeatureStatus[] {
  const byId = new Map(statuses.map((s) => [s.featureId, s]));
  return statuses.map((s) => {
    if (s.state !== 'blocked' || !s.cause) return s;
    let cause = s.cause;
    const seen = new Set<string>([s.featureId]);
    for (;;) {
      const up = byId.get(cause.featureId);
      if (up?.state !== 'blocked' || !up.cause || seen.has(up.featureId)) break;
      seen.add(up.featureId);
      cause = up.cause;
    }
    return cause === s.cause ? s : { ...s, cause };
  });
}

/**
 * The feature to put right when the view shows the last good shape of a body (`RegenResult.ghosts`,
 * ADR-120): the one that makes the body, or the one that waits for further up. Null without one.
 */
export function lastGoodFeature(result: Pick<RegenResult, 'features' | 'ghosts'>): Id | null {
  const body = result.ghosts?.[0]?.id;
  if (body === undefined) return null;
  const owner = followBlockedCauses(result.features).find(
    (s) => body === `B${s.featureId}` || body.startsWith(`B${s.featureId}#`),
  );
  if (!owner) return null;
  return owner.state === 'blocked' && owner.cause ? owner.cause.featureId : owner.featureId;
}
