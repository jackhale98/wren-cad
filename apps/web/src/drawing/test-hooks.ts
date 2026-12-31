/**
 * E2E hooks of the drawing route (`window.__wrenDrawing`): read-only views of the build and a
 * settle promise. Installed when the route loads, so they cost the initial route nothing. Not an
 * extension API.
 */

import {
  curveRole,
  curveToSheet,
  primitiveBox,
  textBox,
  viewOutline,
  viewToSheet,
} from '@wren-cad/drawing';
import { flattenPrimitive } from '@wren-cad/drawing/annotation';
import { constructionOf } from './construction';
import type { DrawingController } from './controller';
import { edgeAt, viewHit } from './interact-pick';
import { cutPositionsOf } from './ops-views';

export interface DrawingHooks {
  settled(): Promise<void>;
  /** Replaces the drawing kernel with one that fails to load, as a failed Wasm fetch would. */
  failKernel(): void;
  /** Waits until the shown edges are the exact ones (what an export waits for). */
  exact(): Promise<void>;
  /** The kernel's output for a view, part mm (not sheet mm). */
  projection(viewId: string): {
    quality: string;
    curves: {
      role: string;
      edge: string;
      name?: string;
      /** The outlined face (`ProjectedCurve.face`). */
      face?: string;
      /** M4.1: a section cut edge's model face (`ProjectedCurve.cutFace`). */
      cutFace?: string;
      kind: string;
      radius?: number;
      center?: [number, number];
      sweep?: number;
      a?: [number, number];
      b?: [number, number];
    }[];
    sectionFaces: { face: string; loops: number }[];
    /** The kernel's own wall time for this projection. */
    ms: number;
  } | null;
  /**
   * The pickable curves a view draws (sheet mm): where a test can click. Outlines without an edge
   * name are listed by the face they outline (`name` empty, `face` set). M4.1: section cut edges
   * carry `cut` (the model face; `name` empty unless the curve has an edge name too); tangent and
   * hidden curves are listed when the view draws them, with their `role`; curves that are neither
   * lines nor arcs (a fillet's B-spline outline) are listed with `kind` `spline`, `ellipse` or
   * `polyline` and a point on them as `at`. Order: visible named curves first (as before), then
   * visible cut-only curves, then tangent, then hidden. With `{ construction: true }` the view's
   * construction candidates follow (`construction` set, `name` empty, `role` `construction`,
   * `kind` `line`, `arc` or `point`).
   */
  edges(viewId: string, opts?: { construction?: boolean }): HookEdge[];
  /** Laid-out placements: where their text sits (sheet mm) and what they say. */
  placements(): {
    id: string;
    annotationId: string;
    viewId: string;
    layout: unknown;
    text: [number, number] | null;
    box: { min: [number, number]; max: [number, number] } | null;
    attention: boolean;
    /** Leader layouts as drawn (sheet mm): attach point, the line it is held on, bends, text. */
    leader: {
      attach: string;
      at: [number, number];
      on: [[number, number], [number, number]] | null;
      bends: [number, number][];
      text: [number, number];
      /** The direction the first leg leaves along (across a surface, in line with a dimension). */
      axis: [number, number] | null;
      /** The leader as drawn, from the triangle's apex (or arrow tip) to the text point. */
      path: [number, number][] | null;
      /** The layout as drawn, when the layout moved it (a datum off a dimension's text end). */
      layout: unknown;
    } | null;
    /** Its filled shapes (a datum triangle, arrowheads): each one's first loop, sheet mm. */
    fills: [number, number][][];
    /** A dimension's line between its arrow tips. */
    line: [[number, number], [number, number]] | null;
    /** The kinds of display items it drew (a datum triangle is a `fill`). */
    items: string[];
    /** The stored text placement (`shift`, `side`). */
    textPlacement: { shift?: number; side?: string } | null;
  }[];
  /**
   * Every laid-out placement's real extent, from the display list items it drew (sheet mm): the
   * text boxes (as the renderers measure them), every straight segment (dimension, extension and
   * leader lines) and the bounds of everything. What overlap checks measure, not an estimate.
   */
  extents(): {
    placementId: string;
    annotationId: string;
    viewId: string;
    /** The label as drawn, text items joined by a space. */
    text: string;
    texts: { min: [number, number]; max: [number, number] }[];
    segments: [[number, number], [number, number]][];
    bounds: { min: [number, number]; max: [number, number] } | null;
  }[];
  /**
   * What a picking tool's click at sheet point `at` (mm) picks with tolerance `tol` (mm): the view
   * item's source, and the edge pick made of it (null when it makes none).
   */
  hit(
    at: [number, number],
    tol: number,
  ): {
    source: unknown;
    pick: {
      name: string;
      /** `edge`, `face` (outline or cut edge) or `vertex` (a construction point). */
      ref: string;
      shape: string;
      face?: string;
      /** M4.1: a section cut edge (`name` is the model face). */
      cut?: boolean;
      /** M4.1: construction geometry (`name` is the construction ref). */
      construction?: boolean;
      /** M4.1: how the picked run is drawn. */
      role?: string;
    } | null;
  };
  /** The balloons of the drawing of an assembly as they are drawn (sheet mm). */
  balloons(): {
    id: string;
    viewId: string;
    path: string[];
    number: string;
    center: [number, number];
    radius: number;
    /** Where the leader ends. */
    tip: [number, number] | null;
    issues: number;
  }[];
  /** Points on the drawn outline of a component in a view that nothing else is near. */
  component(viewId: string, path: string[]): [number, number][];
  /** The open import plan (Import panel), one row per candidate; null when the panel is closed. */
  importPlan():
    | {
        key: string;
        kind: string;
        annotationKind: string;
        checked: boolean;
        viewId: string | null;
        reason: string | null;
        duplicateOf: string | null;
        count: boolean;
      }[]
    | null;
  state(): {
    phase: string;
    drawingId: string | null;
    sheetId: string | null;
    tool: string;
    selected: unknown;
    pending: boolean;
    error: string | null;
    quality: string;
    refining: boolean;
    projectionProblems: string[];
    hatchLines: number;
    panel: string;
    hint: string | null;
    /** Builds delivered so far. */
    builds: number;
    projection: string | null;
    views: {
      id: string;
      kind: string;
      from?: string;
      layout: string;
      position: [number, number] | null;
      scale: number | null;
      outline: { min: [number, number]; max: [number, number] } | null;
      curves: number;
      problems: string[];
      /** A detail view's circle: centre (parent view plane, part mm) and radius. */
      clip: { center: [number, number]; radius: number } | null;
      /** A section's vertices where they are now (parent view plane, part mm). */
      cut?: ([number, number] | null)[];
    }[];
    placements: number;
    attention: { key: string; severity: string; message: string }[];
    texts: string[];
    /** M4.1: construction refs the sheet draws because a placement uses them (exact names). */
    construction: string[];
    resolutions: {
      id: string;
      state: string;
      value: number | null;
      /** Measured from the geometry (absent when it cannot be). */
      measured: number | null;
      count: number | null;
    }[];
  };
}

/** One entry of `edges()`. */
export interface HookEdge {
  name: string;
  face?: string;
  /** M4.1: the model face a section's cut edge lies on (`ProjectedCurve.cutFace`). */
  /** In a view of an assembly: the component. */
  path?: string[];
  cut?: string;
  /** M4.1: a construction candidate's exact ref name. */
  construction?: string;
  /** M4.1: `visible`, `tangent`, `hidden` (as drawn), or `construction`. */
  role: string;
  /** The kernel's edge kind (`sharp`, `smooth`, `outline`, ...); absent for construction. */
  edge?: string;
  kind: string;
  at: [number, number];
  a?: [number, number];
  b?: [number, number];
  radius?: number;
  /** Arcs: start and end angle on the sheet (radians, counter-clockwise). */
  start?: number;
  end?: number;
}

declare global {
  interface Window {
    __wrenDrawing?: DrawingHooks;
  }
}

export function installDrawingHooks(c: DrawingController): void {
  window.__wrenDrawing = {
    settled: () => c.settled(),
    exact: () => c.ensureExact(),
    failKernel() {
      c.kernel.dispose();
      c.kernel = {
        project: async () => ({
          ok: false,
          error: { code: 'INTERNAL', message: 'Failed to load the threaded drawing kernel.' },
        }),
        dispose: () => {},
      };
      c.schedule(0);
    },
    projection(viewId) {
      const b = c.ui.get().built;
      const p = b?.projections.get(viewId);
      if (!b || !p) return null;
      return {
        quality: b.quality,
        ms: p.ms,
        curves: p.curves.map((k) => ({
          role: k.role,
          edge: k.edge,
          ...(k.name ? { name: k.name } : {}),
          ...(k.face ? { face: k.face } : {}),
          ...(k.cutFace ? { cutFace: k.cutFace } : {}),
          kind: k.curve.kind,
          ...(k.curve.kind === 'line'
            ? { a: k.curve.a as [number, number], b: k.curve.b as [number, number] }
            : {}),
          ...(k.curve.kind === 'arc'
            ? {
                radius: k.curve.radius,
                center: k.curve.center as [number, number],
                sweep: k.curve.end - k.curve.start,
              }
            : {}),
        })),
        sectionFaces: (p.sectionFaces ?? []).map((f) => ({ face: f.face, loops: f.loops.length })),
      };
    },
    balloons() {
      const b = c.ui.get().built;
      return (b?.build.balloons ?? []).map((p) => ({
        id: p.balloonId,
        viewId: p.viewId,
        path: [...(b?.drawing.balloons?.find((x) => x.id === p.balloonId)?.path ?? [])],
        number: p.items.flatMap((i) => (i.kind === 'text' ? [i.text] : [])).join(' '),
        center: p.circle.center,
        radius: p.circle.radius,
        tip: p.tip ?? null,
        issues: p.issues.length,
      }));
    },
    component(viewId, path) {
      const outlines = c.ui.get().built?.build.balloonContext(viewId)?.outlines;
      return (outlines?.pointsOf(path) ?? []).filter((p) => outlines?.isClear(p, path));
    },
    placements() {
      const b = c.ui.get().built;
      return (b?.drawing.placements ?? []).map((p) => {
        const placed = b?.build.placed.find((x) => x.placementId === p.id);
        const box = placed?.textBox ?? [];
        const n = box.length || 1;
        return {
          id: p.id,
          annotationId: p.annotationId,
          viewId: p.viewId,
          layout: p.layout,
          text: box.length
            ? ([box.reduce((s, v) => s + v[0], 0) / n, box.reduce((s, v) => s + v[1], 0) / n] as [
                number,
                number,
              ])
            : null,
          box: box.length
            ? {
                min: [Math.min(...box.map((v) => v[0])), Math.min(...box.map((v) => v[1]))],
                max: [Math.max(...box.map((v) => v[0])), Math.max(...box.map((v) => v[1]))],
              }
            : null,
          attention: placed?.attention ?? false,
          leader: placed?.leader
            ? {
                attach: placed.leader.attach,
                at: placed.leader.at,
                on: placed.leader.on ?? null,
                bends: placed.leader.bends,
                text: placed.leader.text,
                axis: placed.leader.axis ?? null,
                path: placed.leader.path ?? null,
                layout: placed.leader.layout ?? null,
              }
            : null,
          fills: (placed?.items ?? []).flatMap((i) =>
            i.kind === 'fill' && i.loops[0] ? [i.loops[0] as [number, number][]] : [],
          ),
          line: placed?.line ?? null,
          items: (placed?.items ?? []).map((i) => i.kind),
          textPlacement: p.text ?? null,
        };
      });
    },
    extents() {
      const b = c.ui.get().built;
      return (b?.build.placed ?? []).map((p) => {
        const texts: { min: [number, number]; max: [number, number] }[] = [];
        const segments: [[number, number], [number, number]][] = [];
        const words: string[] = [];
        let lo: [number, number] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
        let hi: [number, number] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
        for (const it of p.items) {
          const box = primitiveBox(it);
          if (box) {
            lo = [Math.min(lo[0], box.min[0]), Math.min(lo[1], box.min[1])];
            hi = [Math.max(hi[0], box.max[0]), Math.max(hi[1], box.max[1])];
          }
          if (it.kind === 'text') {
            const t = textBox(it);
            texts.push({ min: [t.min[0], t.min[1]], max: [t.max[0], t.max[1]] });
            words.push(it.text);
          } else if (it.kind === 'line')
            segments.push([
              [it.a[0], it.a[1]],
              [it.b[0], it.b[1]],
            ]);
          else if (it.kind === 'polyline')
            for (let i = 0; i + 1 < it.points.length; i++) {
              const a = it.points[i] as [number, number];
              const q = it.points[i + 1] as [number, number];
              segments.push([
                [a[0], a[1]],
                [q[0], q[1]],
              ]);
            }
        }
        return {
          placementId: p.placementId,
          annotationId: p.annotationId,
          viewId: p.viewId,
          text: words.join(' '),
          texts,
          segments,
          bounds: Number.isFinite(lo[0]) ? { min: lo, max: hi } : null,
        };
      });
    },
    hit(at, tol) {
      // As a measuring tool picks: construction candidates included, ranked below model edges.
      const s = viewHit(c, { at, tol }, true)?.source;
      const e = edgeAt(c, { at, tol }, true);
      const pick: ReturnType<DrawingHooks['hit']>['pick'] = e
        ? {
            name: e.name,
            ref: e.ref ?? 'edge',
            shape: e.shape,
            ...(e.face ? { face: e.face } : {}),
            ...(e.cut ? { cut: true } : {}),
            ...(e.construction ? { construction: true } : {}),
            ...(e.role ? { role: e.role } : {}),
          }
        : null;
      return { source: s ?? null, pick };
    },
    importPlan() {
      const plan = c.ui.get().importPlan;
      if (!plan) return null;
      return plan.candidates.map((x) => {
        const text: unknown = 'text' in x.annotation ? x.annotation.text : undefined;
        return {
          key: x.key,
          kind: x.kind,
          annotationKind: x.annotation.kind,
          checked: x.checked,
          viewId: x.viewId ?? null,
          reason: x.reason ?? null,
          duplicateOf: x.duplicateOf ?? null,
          count:
            typeof text === 'object' &&
            text !== null &&
            (text as { count?: boolean }).count === true,
        };
      });
    },
    edges(viewId, opts) {
      const b = c.ui.get().built;
      const sv = b?.build.views.get(viewId);
      if (!b || !sv?.ok) return [];
      const ranked: { rank: number; e: HookEdge }[] = [];
      for (const k of b.projections.get(viewId)?.curves ?? []) {
        const role = curveRole(k, sv);
        if (!role || (!k.name && !k.face && !k.cutFace)) continue;
        const p = curveToSheet(k.curve, sv);
        const named = {
          name: k.name ?? '',
          ...(k.face ? { face: k.face } : {}),
          ...(k.cutFace ? { cut: k.cutFace } : {}),
          ...(k.path ? { path: k.path } : {}),
          role,
          edge: k.edge,
        };
        // Visible named curves keep the order they always had; the rest follow.
        const rank = role === 'hidden' ? 3 : role === 'tangent' ? 2 : k.name || k.face ? 0 : 1;
        let e: HookEdge;
        if (p.kind === 'line')
          e = {
            ...named,
            kind: 'line',
            at: [(p.a[0] + p.b[0]) / 2, (p.a[1] + p.b[1]) / 2],
            a: p.a,
            b: p.b,
          };
        else if (p.kind === 'arc') {
          const a = (p.start + p.end) / 2;
          e = {
            ...named,
            kind: 'arc',
            at: [p.center[0] + p.radius * Math.cos(a), p.center[1] + p.radius * Math.sin(a)],
            radius: p.radius,
            start: p.start,
            end: p.end,
          };
        } else {
          // A point on the curve near the middle of its flattened run (a spline outline).
          const pts = flattenPrimitive(p, 0.02).flat();
          const mid = pts[Math.floor(pts.length / 2)];
          if (!mid) continue;
          e = {
            ...named,
            kind: p.kind === 'spline' ? 'spline' : p.kind,
            at: [mid[0], mid[1]],
          };
        }
        ranked.push({ rank, e });
      }
      const out = ranked.sort((x, y) => x.rank - y.rank).map((x) => x.e);
      if (!opts?.construction) return out;
      for (const s of constructionOf(b, viewId)) {
        const base = { name: '', construction: s.name, role: 'construction' };
        if (s.kind === 'line') {
          const a = viewToSheet(sv, s.a);
          const q = viewToSheet(sv, s.b);
          out.push({ ...base, kind: 'line', at: [(a[0] + q[0]) / 2, (a[1] + q[1]) / 2], a, b: q });
        } else if (s.kind === 'circle') {
          const ctr = viewToSheet(sv, s.center);
          const r = s.radius * sv.scale;
          out.push({
            ...base,
            kind: 'arc',
            at: [ctr[0] + r, ctr[1]],
            radius: r,
            start: 0,
            end: 2 * Math.PI,
          });
        } else out.push({ ...base, kind: 'point', at: viewToSheet(sv, s.at) });
      }
      return out;
    },
    state() {
      const ui = c.ui.get();
      const b = ui.built;
      const sheet = c.sheet();
      const composed = b?.build.sheets.find((s) => s.sheetId === sheet?.id);
      return {
        phase: ui.phase,
        drawingId: ui.drawingId,
        sheetId: ui.sheetId,
        tool: ui.tool,
        selected: ui.selected,
        pending: ui.pending,
        error: ui.error,
        quality: b?.quality ?? 'none',
        refining: ui.refining,
        projectionProblems: (b?.problems ?? []).map((p) => p.message),
        hatchLines: (composed?.list.items ?? []).filter((i) => i.role === 'hatch').length,
        panel: ui.panel,
        hint: ui.hint?.text ?? null,
        builds: c.builds,
        projection: b?.drawing.projection ?? null,
        views: (b?.drawing.views ?? []).map((v) => {
          const s = b?.build.views.get(v.id);
          return {
            id: v.id,
            kind: v.kind,
            ...(v.kind === 'projected' ? { from: v.from } : {}),
            layout: v.layout.kind,
            position: s?.ok ? s.position : null,
            scale: s?.ok ? s.scale : null,
            outline: s?.ok ? viewOutline(s) : null,
            curves: b?.projections.get(v.id)?.curves.length ?? 0,
            problems: s && !s.ok ? s.problems.map((p) => p.kind) : [],
            ...(b && v.kind === 'section' ? { cut: cutPositionsOf(b, v) } : {}),
            clip: s?.ok && s.clip ? { center: s.clip.center, radius: s.clip.radius } : null,
          };
        }),
        placements: b?.drawing.placements.length ?? 0,
        attention: (b?.build.attention ?? []).map((e) => ({
          key: e.key,
          severity: e.severity,
          message: e.message,
        })),
        texts: (composed?.list.items ?? []).flatMap((i) => (i.kind === 'text' ? [i.text] : [])),
        construction: [
          ...new Set(
            (composed?.list.items ?? []).flatMap((i) =>
              i.source?.kind === 'view' && i.source.construction ? [i.source.construction] : [],
            ),
          ),
        ],
        resolutions: [...(b?.resolutionsIn()?.values() ?? [])].map((r) => ({
          id: r.annotationId,
          state: r.state,
          value: r.value ?? null,
          measured: r.measured ?? null,
          count: r.count ?? null,
        })),
      };
    },
  };
}
