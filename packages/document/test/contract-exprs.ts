// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Reads the contracts' source and lists every member typed `Expr`, so a test can require that each
 * one is handled. `Expr` is an alias of `string`: the type checker cannot tell them apart, the
 * source can.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/** The contract files that describe what a document stores. */
const FILES = ['document', 'sketch', 'annotation', 'assembly', 'drawing'] as const;

/** `kind` / `shape` of a union member, to tell its branches apart. */
function tagOf(members: ts.NodeArray<ts.TypeElement>): string {
  for (const m of members) {
    if (!ts.isPropertySignature(m) || !m.type || !['kind', 'shape'].includes(m.name.getText()))
      continue;
    const t = m.type;
    if (ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal)) return `[${t.literal.text}]`;
  }
  return '';
}

/** `Extrude.end[blind].depth`-style keys of every stored `Expr` member, sorted. */
export function contractExprMembers(): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node, path: string): void => {
    if (ts.isPropertySignature(node)) {
      const at = `${path}.${node.name.getText()}`;
      if (node.type?.getText() === 'Expr' || node.type?.getText() === 'Record<Id, Expr>')
        out.push(at);
      else if (node.type) visit(node.type, at);
      return;
    }
    if (ts.isTypeLiteralNode(node)) {
      const tag = tagOf(node.members);
      for (const m of node.members) visit(m, `${path}${tag}`);
      return;
    }
    if (ts.isTypeReferenceNode(node) && node.typeName.getText() === 'Expr') {
      out.push(`${path}: ${node.parent.getText()}`);
      return;
    }
    ts.forEachChild(node, (c) => visit(c, path));
  };
  for (const f of FILES) {
    const file = fileURLToPath(new URL(`../../contracts/src/${f}.ts`, import.meta.url));
    const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const s of src.statements) {
      if (ts.isInterfaceDeclaration(s)) for (const m of s.members) visit(m, s.name.text);
      else if (ts.isTypeAliasDeclaration(s)) visit(s.type, s.name.text);
    }
  }
  return out.sort();
}
