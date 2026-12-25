// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Every stored expression of a document, with where it is. The rename refactor rewrites exactly
 * these, so a field that is missing here keeps the old parameter name and breaks. The test
 * `expr-sites.test.ts` reads the contracts' `Expr` members and fails when one is not covered.
 */

import type {
  Annotation,
  Configuration,
  ConfiguredValue,
  Feature,
  MateOffset,
  Material,
  Part,
  WrenDoc,
} from '@wren-cad/contracts';
import { annotationExprFields } from './annotation-fields';
import { stageOptions } from './configurations';
import { exprFields } from './features';
import { existsAt, getAt, pointerOf } from './patch';

export interface ExprSite {
  /** JSON pointer into the document. */
  path: string;
  expr: string;
}

const MATERIAL_PROPERTIES = ['youngsModulus', 'poissonsRatio', 'yieldStrength'] as const;
type MissingProperty = Exclude<
  keyof NonNullable<Material['properties']>,
  (typeof MATERIAL_PROPERTIES)[number]
>;
export const _allMaterialPropertiesListed: [MissingProperty] extends [never] ? true : never = true;

/** Collects sites; anything that is not a string there is left out (validation reports it). */
class Sites {
  readonly out: ExprSite[] = [];

  add(path: string, expr: unknown): void {
    if (typeof expr === 'string') this.out.push({ path, expr });
  }

  fields(base: string, owner: Feature | Annotation, pointers: Iterable<string>): void {
    for (const p of pointers) if (existsAt(owner, p)) this.add(`${base}${p}`, getAt(owner, p));
  }

  material(base: string, m: Material | null | undefined): void {
    if (!m) return;
    this.add(`${base}/density`, m.density);
    for (const k of MATERIAL_PROPERTIES) this.add(`${base}/properties/${k}`, m.properties?.[k]);
  }

  /** Overridden fields of one feature or annotation, restricted to those that are expressions. */
  overrides(
    base: string,
    fields: Record<string, ConfiguredValue> | undefined,
    pointers: ReadonlySet<string>,
  ): void {
    for (const [path, v] of Object.entries(fields ?? {})) {
      if (pointers.has(path)) this.add(`${base}${pointerOf('fields', path)}`, v);
    }
  }
}

function configurationSites(s: Sites, base: string, part: Part, c: Configuration): void {
  for (const [id, e] of Object.entries(c.params ?? {}))
    s.add(`${base}${pointerOf('params', id)}`, e);
  for (const [id, ov] of Object.entries(c.features ?? {})) {
    const feature = part.features.find((f) => f.id === id);
    if (!feature) continue;
    // An option override can make a field reachable that Default does not have (`end.kind`: blind).
    const pointers = new Set(
      [feature, stageOptions(feature, ov.fields)].flatMap((f) =>
        exprFields(f).map((x) => x.pointer),
      ),
    );
    s.overrides(`${base}${pointerOf('features', id)}`, ov.fields, pointers);
  }
  for (const [id, ov] of Object.entries(c.annotations ?? {})) {
    const annotation = part.annotations?.find((a) => a.id === id);
    if (!annotation) continue;
    const pointers = new Set(annotationExprFields(annotation).map((x) => x.pointer));
    s.overrides(`${base}${pointerOf('annotations', id)}`, ov.fields, pointers);
  }
  s.material(`${base}/material`, c.material);
}

/** Every expression stored in `doc`. Parameters' own expressions come first, in table order. */
export function documentExprSites(
  doc: Pick<WrenDoc, 'params' | 'parts' | 'assemblies' | 'drawings'>,
): ExprSite[] {
  const s = new Sites();
  doc.params.forEach((p, i) => {
    s.add(`/params/${i}/expr`, p.expr);
  });
  doc.parts.forEach((part, pi) => {
    const base = `/parts/${pi}`;
    s.material(`${base}/material`, part.material);
    (part.configurations ?? []).forEach((c, ci) => {
      configurationSites(s, `${base}/configurations/${ci}`, part, c);
    });
    (part.annotations ?? []).forEach((a, ai) => {
      s.fields(
        `${base}/annotations/${ai}`,
        a,
        annotationExprFields(a).map((x) => x.pointer),
      );
    });
    part.features.forEach((f, fi) => {
      s.fields(
        `${base}/features/${fi}`,
        f,
        exprFields(f).map((x) => x.pointer),
      );
    });
  });
  doc.assemblies.forEach((a, ai) => {
    const base = `/assemblies/${ai}`;
    const offset = (at: string, o: MateOffset | undefined): void => {
      s.add(`${at}/offset/distance`, o?.distance);
      s.add(`${at}/offset/angle`, o?.angle);
    };
    a.mates.forEach((m, k) => {
      offset(`${base}/mates/${k}`, m.offset);
    });
    (a.configurations ?? []).forEach((c, k) => {
      for (const [id, o] of Object.entries(c.mates ?? {})) {
        offset(`${base}/configurations/${k}${pointerOf('mates', id)}`, o.offset);
      }
    });
    (a.explodedViews ?? []).forEach((v, k) => {
      v.steps.forEach((step, n) => {
        s.add(`${base}/explodedViews/${k}/steps/${n}/distance`, step.distance);
      });
    });
    (a.annotations ?? []).forEach((x, k) => {
      s.fields(
        `${base}/annotations/${k}`,
        x,
        annotationExprFields(x).map((f) => f.pointer),
      );
    });
  });
  doc.drawings.forEach((d, di) => {
    d.sheets.forEach((sheet, k) => {
      s.add(`/drawings/${di}/sheets/${k}/scale`, sheet.scale);
    });
    d.views.forEach((v, k) => {
      s.add(`/drawings/${di}/views/${k}/scale`, v.scale);
      if (v.kind === 'base') s.add(`/drawings/${di}/views/${k}/rotation`, v.rotation);
    });
  });
  return s.out;
}
