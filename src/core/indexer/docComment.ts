/**
 * The comment that documents a declaration, read off the tree: what stands
 * directly above it (also above `export`, `const` or `template <…>`), or the
 * docstring inside it. Query patterns only see a comment next to the
 * declaration node itself.
 */

import type { Node } from 'web-tree-sitter';

/** Nodes around a declaration that may start before it; the comment stands above them. */
const WRAPPERS = new Set(['export_statement', 'ambient_declaration', 'template_declaration', 'decorated_definition', 'type_declaration']);
const DECLARATORS = new Set(['lexical_declaration', 'variable_declaration']);
/** May stand between the comment and the declaration. */
const BETWEEN = new Set(['attribute_item', 'decorator', 'annotation', 'marker_annotation']);
/** Comments for tools, rulers, and Rust comments about the enclosing module. */
const NOT_DOC = /^(\/\/!|\/\*!|(\/\/+|\/\*+|#+)\s*(eslint|@ts-|prettier-|istanbul|c8 |v8 |#?(end)?region|noqa|type:|pylint|clang-format|NOLINT|ignore:|!))|^[\s/*#=~_─━-]*$/;

const isComment = (n: Node): boolean => n.type.includes('comment');
/** Some grammars count the line break as part of a line comment. */
const lastRow = (n: Node): number => (n.endPosition.column === 0 && n.endPosition.row > n.startPosition.row ? n.endPosition.row - 1 : n.endPosition.row);

/** A comment after code on the same line is about that code. */
export function isTrailing(comment: Node): boolean {
  const before = comment.previousSibling;
  return !!before && !isComment(before) && lastRow(before) === comment.startPosition.row;
}

/** The comment block that ends on the line above `node`: one block comment, or a run of line comments. */
function above(node: Node): string | null {
  const lines: string[] = [];
  let top = node.startPosition.row;
  let prev = node.previousNamedSibling;
  for (; prev && BETWEEN.has(prev.type); prev = prev.previousNamedSibling) top = prev.startPosition.row;
  for (; prev && isComment(prev) && lastRow(prev) === top - 1 && !isTrailing(prev); prev = prev.previousNamedSibling) {
    const text = prev.text.trimEnd();
    top = prev.startPosition.row;
    const block = text.startsWith('/*');
    if (block && lines.length) break;
    if (!NOT_DOC.test(text)) lines.unshift(text);
    else if (lines.length) break;
    if (block && lines.length) break;
  }
  return lines.length ? lines.join('\n') : null;
}

function docstring(def: Node): string | null {
  const first = def.childForFieldName('body')?.firstNamedChild;
  const text = first?.type === 'expression_statement' ? first.firstNamedChild : first;
  return text?.type === 'string' ? text.text : null;
}

export function docOf(def: Node, lang: string): string | null {
  if (lang === 'python') {
    const inside = docstring(def);
    if (inside) return inside;
  }
  for (let node = def; ; ) {
    const found = above(node);
    if (found) return found;
    const parent = node.parent;
    if (!parent) return null;
    const firstInside = !node.previousNamedSibling && (DECLARATORS.has(parent.type) || parent.startIndex === node.startIndex);
    if (!WRAPPERS.has(parent.type) && !firstInside) return null;
    if (parent.type === 'type_declaration' && node.previousNamedSibling) return null;
    node = parent;
  }
}
