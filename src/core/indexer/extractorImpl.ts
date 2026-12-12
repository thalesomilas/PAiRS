/**
 * Extractor implementation: runs a language's compiled query over a parsed
 * tree and folds captures into a FileExtraction. See extractors.ts for the
 * capture-name contract this depends on. One implementation over all 12
 * languages — everything language-specific lives in the query file.
 *
 * Adapted from vendor/reference-indexer/src/index/extractorImpl.ts — the
 * containment-stack / qualified-name / ref-folding logic is unchanged in
 * shape; complexity counting and FTS name-splitting were dropped (out of
 * PAiRS's scope, see extractors.ts). DEF_CAPTURE_TO_KIND is the reference
 * project's map unchanged (`def.struct`/`def.interface` etc. already existed
 * for Rust/Java/TS there). REF_CAPTURE_TO_KIND is Rust-specific — it maps
 * onto PAiRS's own rule-engine vocabulary (subsystem_indexer_spec.md §3);
 * other languages fall back to GENERIC_REF_KIND (the reference project's
 * original calls/extends/implements/references, hoisted into EdgeKind — see
 * types.ts). Trait bounds in Rust ARE `ref.implements`, matching the .scm.
 */

import * as crypto from 'node:crypto';
import type { Node, QueryCapture, QueryMatch } from 'web-tree-sitter';
import type { LoadedLanguage } from './parserRegistry';
import { docOf, isTrailing } from './docComment';
import type { Extractor } from './extractors';
import type { CodeLang, FileExtraction, NewSymbol, ReferenceEdgeKind, SymbolKind } from './types';

const QUALIFIER_SEP: Readonly<Record<CodeLang, string>> = {
  c: '::',
  cpp: '::',
  python: '.',
  javascript: '.',
  typescript: '.',
  java: '.',
  go: '.',
  ruby: '.',
  dart: '.',
  rust: '::',
  css: '.',
  html: '.',
  gdscript: '.',
};

const DEF_CAPTURE_TO_KIND: Readonly<Record<string, SymbolKind>> = {
  'def.function': 'function',
  'def.method': 'method',
  'def.class': 'class',
  'def.struct': 'struct',
  'def.interface': 'interface',
  'def.enum': 'enum',
  'def.field': 'field',
  'def.var': 'var',
  'def.macro': 'macro',
  'def.module': 'module',
};

/** Rust emits PAiRS's refined rule-engine vocabulary (subsystem_indexer_spec.md §3). */
const RUST_REF_CAPTURE_TO_KIND: Readonly<Record<string, ReferenceEdgeKind>> = {
  'ref.call': 'CALLS',
  'ref.implements': 'IMPLEMENTS',
  // Supertrait bound: `trait Shape: Draw` — Shape EXTENDS Draw. Without this
  // entry the capture is silently dropped (the trait-inheritance graph is lost).
  'ref.extends': 'EXTENDS',
  'ref.reference': 'DEPENDS_ON',
};

/** All other languages emit the reference project's original generic kinds. */
const GENERIC_REF_CAPTURE_TO_KIND: Readonly<Record<string, ReferenceEdgeKind>> = {
  'ref.call': 'CALLS',
  'ref.extends': 'EXTENDS',
  'ref.implements': 'IMPLEMENTS',
  'ref.reference': 'REFERENCES',
  // A function named as a value (`xs.sort(bySeverity)`, `{ key: fn }`): kept
  // only when the name is declared in this file or imported (see below).
  'ref.value': 'REFERENCES',
};

function refCaptureMap(lang: CodeLang): Readonly<Record<string, ReferenceEdgeKind>> {
  return lang === 'rust' ? RUST_REF_CAPTURE_TO_KIND : GENERIC_REF_CAPTURE_TO_KIND;
}

interface PendingDef {
  node: Node;
  name: string;
  kind: SymbolKind;
  paramsText: string | null;
  retText: string | null;
  /** The comment a query captured next to the declaration; {@link docOf} is asked first. */
  docNode: Node | null;
  exported: boolean;
  /**
   * Qualifier-only entry (`@scope.<name>` capture): contributes a segment to
   * descendants' `qualified` but emits no symbol of its own. Exists for
   * constructs that name a scope without declaring anything new — Rust's
   * `impl Greeter` block, whose symbol is the separately-captured
   * `struct_item`. Without it, methods qualify bare and every same-named
   * method across every type collides into one candidate set (the dominant
   * source of `fuzzy` CALLS edges — the S1 precision fix).
   */
  scope: boolean;
}

function stripCommentMarkers(text: string): string {
  const docstring = /^[rRbBuU]*(["']{3}|["'])/.exec(text);
  return (docstring ? text.slice(docstring[0].length, -docstring[1]!.length) : text)
    .replace(/^\/\*[*!]?|\*\/$/g, '')
    .split('\n')
    .map((l) => l.trim().replace(/^(\/\/+|#+|\*(?!\*))\s?/, '').trim())
    .join('\n')
    .trim();
}

function docText(def: PendingDef, lang: CodeLang): string | null {
  const text = docOf(def.node, lang) ?? (def.docNode && !isTrailing(def.docNode) ? def.docNode.text : null);
  return text ? stripCommentMarkers(text) || null : null;
}

/**
 * `isCallable` distinguishes a function/method (params default to `'()'`
 * when the query captured no `@params` — a real zero-arg parameter list)
 * from a field/property (no params exist at all — `paramsText` is always
 * null there, and defaulting it to `'()'` would corrupt a field's `": Foo"`
 * signature into `"(): Foo"`, which breaks receiver-type inference's
 * regex-based type extraction from a field's stored signature; Step T2).
 */
function buildSignature(paramsText: string | null, retText: string | null, isCallable: boolean, lang: CodeLang): string | null {
  if (!paramsText && !retText) return null;
  const params = paramsText ?? (isCallable ? '()' : '');
  if (!retText) return params;
  return `${params}${signatureReturnSeparator(lang, retText)}${retText}`;
}

/**
 * Separator between the parameter list and the return type. TS/TSX `@ret` is a
 * `type_annotation` whose text already starts with `:`; Rust/Go/Java capture a
 * bare type, which without a separator mashes the two together
 * (`(a: i32, b: i32)i32`) and leaves ambiguous text for regex consumers.
 */
function signatureReturnSeparator(lang: CodeLang, ret: string): string {
  if (/^[:\-]/.test(ret)) return ''; // already carries its own separator
  switch (lang) {
    case 'rust':
    case 'java':
      return ' -> ';
    case 'go':
      return ' ';
    default:
      return '';
  }
}

/** Strips a receiver that names no type and so can't qualify anything. */
/**
 * Does `#[<needle>...]` appear among the item's preceding attribute siblings?
 * Rust attributes are `attribute_item` siblings immediately before the item
 * node, so walk back over attributes/comments only. `needle` matches the start
 * of the attribute body: 'test' matches `#[test]` but not `#[tests_util]`.
 */
function hasAttr(item: Node, needle: string): boolean {
  for (let sib = item.previousNamedSibling; sib; sib = sib.previousNamedSibling) {
    if (sib.type === 'attribute_item') {
      const body = sib.text.replace(/^#\s*\[\s*/, '');
      if (body.startsWith(needle) && !/^[A-Za-z0-9_]/.test(body.slice(needle.length))) return true;
      continue;
    }
    if (sib.type === 'line_comment' || sib.type === 'block_comment') continue;
    break;
  }
  return false;
}

/** Prefixes `stripReceiver` erases — kept in one place so detection and stripping can't drift apart. */
const SELF_RECEIVER_RE = /^(this|self|Self|cls)\.|^(self|Self)::/;

function stripReceiver(name: string): string {
  return name.replace(SELF_RECEIVER_RE, '');
}

/**
 * True when `node` (the property/field/attribute identifier captured by
 * `@ref.call`) is a direct member access off a bare `this`/`self`/`Self`/`cls`
 * receiver — `this.foo` in `member_expression`, `self.foo` in
 * `field_expression`, `self.foo` in Python's `attribute`. The query captures
 * only the identifier itself (`foo`), never the receiver, so this can't be
 * read off `name` the way the `::`-qualified case can — it has to walk up to
 * the receiver node in the CST.
 *
 * A receiver of anything other than a bare identifier (`self.engine.foo`,
 * `this.getEngine().foo`) is a value chain, not a self reference, and must not
 * match — the static type of `engine` is exactly the kind of thing this
 * repo's fuzzy cap exists for.
 */
function isSelfReceiverMemberAccess(node: Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  // Field name varies by grammar: TS/JS member_expression → object, Rust
  // field_expression → value, C++ field_expression → argument, Ruby call →
  // receiver. `this`/`self` are dedicated node types in most grammars (TS,
  // Java, C++, Ruby) but a plain `identifier` in Python's.
  const receiver =
    parent.childForFieldName('object') ??
    parent.childForFieldName('value') ??
    parent.childForFieldName('argument') ??
    parent.childForFieldName('receiver');
  if (!receiver) return false;
  if (receiver.type === 'this' || receiver.type === 'self') return true;
  return receiver.type === 'identifier' && /^(this|self|Self|cls)$/.test(receiver.text);
}

/** `type_annotation` wraps `: Foo` — its one named child is the type node. */
function typeAnnotationName(typeAnnotation: Node | null): string | null {
  if (!typeAnnotation) return null;
  const typeNode = typeAnnotation.namedChild(0);
  if (!typeNode || typeNode.type !== 'type_identifier') return null;
  return typeNode.text;
}

/**
 * TypeScript/JavaScript only (grammar `typescript`): the declared type of a
 * `member_expression` call's receiver, plus any extra field hops beyond the
 * first (Step T2's `receiverPath` — see types.ts).
 *
 * Handles two receiver shapes, each of which can carry further `.field`
 * hops between the root and the call itself:
 *  - a bare identifier root, bound as a parameter or a `const`/`let` with a
 *    written type annotation (or, failing that, a `new Foo(...)`
 *    initializer) somewhere in an enclosing scope — `function f(x: Widget) {
 *    x.foo() }`, `const w: Widget = ...; w.foo()`, `const q = new
 *    WatchQueue(); q.dispose()`, or `activeWs.indexer.stats()` where
 *    `activeWs`'s type is locally known.
 *  - `this` as the root — `this.store.stats()`, `this.deps.store.stats()` —
 *    resolved against the enclosing class's own field/constructor-
 *    parameter-property declarations (same file, so no cross-file lookup
 *    needed for the FIRST hop; later hops are field-type chases the
 *    resolver performs once the full workspace index exists).
 *
 * Returns null for anything else (untyped bindings, a root that is some
 * other kind of expression, `any`/generic-looking names), since those give
 * the resolver no more evidence than a bare method call.
 */
function tsReceiverTypeAndPath(node: Node): { receiverType: string; receiverPath: string[] } | null {
  const parent = node.parent;
  if (!parent) return null;
  let receiver = parent.childForFieldName('object');
  if (!receiver) return null;

  // Walk the `.field` chain outward from the call, collecting each hop's
  // property name, until hitting the chain's root (`this` or a bare
  // identifier). `path` accumulates innermost-first, so it's reversed once
  // the root is found to read outermost-first (declaration order).
  const path: string[] = [];
  while (receiver.type === 'member_expression') {
    const prop = receiver.childForFieldName('property');
    if (prop?.type !== 'property_identifier') return null;
    path.push(prop.text);
    const next = receiver.childForFieldName('object');
    if (!next) return null;
    receiver = next;
  }
  path.reverse();

  if (receiver.type === 'this') {
    if (path.length === 0) return null; // bare `this.method()` — selfReceiver handles it, not receiverType.
    const [first, ...rest] = path as [string, ...string[]];
    const fieldType = tsThisFieldType(receiver, first);
    if (!fieldType) return null;
    return { receiverType: fieldType, receiverPath: rest };
  }

  if (receiver.type !== 'identifier') return null;
  const receiverName = receiver.text;
  const rootType = tsLocalDeclaredType(node, receiverName);
  if (!rootType) return null;
  return { receiverType: rootType, receiverPath: path };
}

/**
 * The declared type of a bare local identifier (`receiverName`), read off a
 * typed parameter or `const`/`let` in an enclosing scope. Walks outward
 * through enclosing block/function scopes rather than doing a whole-file
 * scope analysis — good enough for the common case (the declaration lives
 * in the same function or an ancestor) without building a real symbol
 * table.
 */
function tsLocalDeclaredType(node: Node, receiverName: string): string | null {
  // Function-like node types across the grammar's several call shapes
  // (declarations, arrow functions, methods, function expressions).
  const isFunctionLike = (n: Node): boolean =>
    /^(function_declaration|arrow_function|function_expression|method_definition|generator_function_declaration)$/.test(n.type);

  for (let scope: Node | null = node.parent; scope !== null; scope = scope.parent) {
    if (!isFunctionLike(scope)) continue;
    // Parameters of the enclosing function — `parameters: formal_parameters`
    // is a SIBLING field of `body`, never an ancestor of the call node
    // (which lives inside `body`), so it must be read off the function node
    // directly rather than found by walking further up.
    const params = scope.childForFieldName('parameters');
    if (params) {
      for (const param of params.namedChildren) {
        if (!param) continue;
        const pat = param.childForFieldName('pattern');
        if (pat?.type === 'identifier' && pat.text === receiverName) {
          const t = typeAnnotationName(param.childForFieldName('type'));
          if (t) return t;
        }
      }
    }
    // `const`/`let` declarations anywhere in the enclosing function body — a
    // sibling statement earlier in the block, not an ancestor of the call
    // node, so this needs a subtree scan rather than another parent walk.
    const body = scope.childForFieldName('body') ?? scope;
    const found = findVariableDeclaratorType(body, receiverName, typeAnnotationName);
    if (found) return found;
  }
  // No local binding: a capitalised bare identifier receiver (`Cls.method()`) is
  // a static call through the class/namespace itself. Report the identifier as
  // the receiver "type" so the resolver looks the member up on that class; it
  // stays unresolved (not fuzzy) when no workspace type of that name exists.
  if (/^[A-Z]/.test(receiverName)) return receiverName;
  return null;
}

/** Built-in/global type names that never name a workspace symbol — not worth a pending ref. */
const TS_BUILTIN_TYPE_NAMES: ReadonlySet<string> = new Set([
  'Array', 'ReadonlyArray', 'Promise', 'PromiseLike', 'Record', 'Partial', 'Required', 'Readonly', 'Pick', 'Omit',
  'Exclude', 'Extract', 'NonNullable', 'ReturnType', 'Parameters', 'InstanceType', 'Awaited', 'Map', 'Set',
  'WeakMap', 'WeakSet', 'Date', 'Error', 'RegExp', 'Function', 'Object', 'Iterable', 'Iterator', 'AsyncIterable',
  'AsyncIterator', 'IterableIterator', 'AsyncGenerator', 'Generator', 'Uint8Array', 'Buffer', 'Symbol', 'Boolean',
  'String', 'Number',
]);

/**
 * TypeScript `type_identifier` captured as `@ref.reference` that must NOT become
 * an edge: a declaration's own name (`class Foo`, `type T = ...`, `<T>`) and
 * heritage-clause members (already captured as extends/implements).
 */
function isTypeReferenceNoise(node: Node): boolean {
  if (node.type !== 'type_identifier') return false;
  if (TS_BUILTIN_TYPE_NAMES.has(node.text)) return true;
  const parent = node.parent;
  if (!parent) return false;
  const nameField = parent.childForFieldName('name');
  if (nameField && nameField.id === node.id && parent.type !== 'generic_type' && parent.type !== 'nested_type_identifier') return true;
  return /^(extends_type_clause|implements_clause|extends_clause|class_heritage)$/.test(parent.type);
}

/**
 * `this.field` receiver type, resolved against the enclosing class's own
 * declarations in THIS file — ordinary `public_field_definition`s and TS
 * constructor parameter properties alike. Only ever looks at the nearest
 * enclosing `class_declaration`; a field inherited from a base class isn't
 * visible here and correctly falls through to fuzzy (its type may live in
 * another file, or may not exist at all if the subclass shadows it).
 *
 * `fieldNameOverride` is set for the two-hop `this.field.method()` shape,
 * where the field being typed (`field`) isn't the direct property of
 * `thisNode`'s own parent — the caller has already walked past one more
 * `member_expression` to find it.
 */
function tsThisFieldType(thisNode: Node, fieldNameOverride: string | null): string | null {
  let fieldName = fieldNameOverride;
  if (fieldName === null) {
    const memberExpr = thisNode.parent; // member_expression: object=this, property=<field>
    if (!memberExpr) return null;
    const fieldNode = memberExpr.childForFieldName('property');
    if (!fieldNode || fieldNode.type !== 'property_identifier') return null;
    fieldName = fieldNode.text;
  }

  let classBody: Node | null = null;
  for (let n: Node | null = thisNode.parent; n !== null; n = n.parent) {
    if (n.type === 'class_declaration' || n.type === 'class') {
      classBody = n.childForFieldName('body');
      break;
    }
  }
  if (!classBody) return null;

  for (const member of classBody.namedChildren) {
    if (!member) continue;
    if (member.type === 'public_field_definition') {
      const nameNode = member.childForFieldName('name');
      if (nameNode?.text === fieldName) {
        const t = typeAnnotationName(member.childForFieldName('type'));
        if (t) return t;
      }
      continue;
    }
    if (member.type !== 'method_definition') continue;
    const nameNode = member.childForFieldName('name');
    if (nameNode?.text !== 'constructor') continue;
    const params = member.childForFieldName('parameters');
    if (!params) continue;
    for (const param of params.namedChildren) {
      if (!param || param.type !== 'required_parameter') continue;
      const hasModifier =
        param.namedChildren.some((c) => c?.type === 'accessibility_modifier') ||
        param.children.some((c) => c?.type === 'readonly' || c?.type === 'accessibility_modifier');
      if (!hasModifier) continue;
      const pat = param.childForFieldName('pattern');
      if (pat?.type === 'identifier' && pat.text === fieldName) {
        const t = typeAnnotationName(param.childForFieldName('type'));
        if (t) return t;
      }
    }
  }
  return null;
}

/**
 * Depth-first search for a `variable_declarator` binding `name`, returning its declared
 * type: from a written annotation (via `typeNameOf`) if there is one, else (Step T2) from a
 * `new Foo(...)` initializer, since `const q = new WatchQueue()` pins `q`'s static type as
 * precisely as an annotation would without anyone having to write one.
 */
function findVariableDeclaratorType(
  root: Node,
  name: string,
  typeNameOf: (typeAnnotation: Node | null) => string | null
): string | null {
  if (root.type === 'variable_declarator') {
    const declName = root.childForFieldName('name');
    if (declName?.type === 'identifier' && declName.text === name) {
      const t = typeNameOf(root.childForFieldName('type'));
      if (t) return t;
      let value = root.childForFieldName('value');
      if (value?.type === 'await_expression') value = value.namedChild(0);
      if (value?.type === 'new_expression') {
        const ctor = value.childForFieldName('constructor');
        if (ctor?.type === 'identifier') return ctor.text;
      }
      // `const store = await SqliteCodeStore.open(...)` — a call through a
      // static-looking qualified name (Capitalized object, e.g. a class).
      // The object's own declared type isn't known here (it may live in
      // another file), so this can't be resolved to a bare type name during
      // extraction. Instead it's deferred with a `call:` sentinel that only
      // the resolver's Rung 0.5 (which has the full workspace index) can
      // chase, by looking up `Object.method`'s stored signature and reading
      // off its return type — see resolveOneRef's `resolveDeferredCallType`.
      // Deliberately narrow: only a bare `Identifier.method(...)` call whose
      // object starts with an uppercase letter (the class/static-factory
      // convention), never a general expression — anything else stays fuzzy
      // rather than risk guessing.
      if (value?.type === 'call_expression') {
        const fn = value.childForFieldName('function');
        if (fn?.type === 'member_expression') {
          const obj = fn.childForFieldName('object');
          const prop = fn.childForFieldName('property');
          if (obj?.type === 'identifier' && /^[A-Z]/.test(obj.text) && prop?.type === 'property_identifier') {
            return `call:${obj.text}.${prop.text}`;
          }
        }
      }
    }
  }
  for (const child of root.namedChildren) {
    if (!child) continue;
    // Don't descend into a nested function-like scope — a same-named local
    // there is a different binding, not this receiver's declaration.
    if (/^(function_declaration|arrow_function|function_expression|method_definition)$/.test(child.type)) continue;
    const found = findVariableDeclaratorType(child, name, typeNameOf);
    if (found) return found;
  }
  return null;
}

/** Bare final segment of a possibly-qualified reference name (`this.x`/`self.x` → `x`). */
function bareRefName(name: string): string {
  const cleaned = stripReceiver(name);
  const parts = cleaned.split(/\.|::/);
  return parts[parts.length - 1] ?? cleaned;
}

/**
 * The reference as written if it carries a real qualifier, else null.
 *
 * Only `::` paths qualify: they name a type or module (`Foo::new`), which is
 * what `Symbol.qualified` is built from. A `.` chain is a *value* receiver
 * (`self.engine.start()`), whose static type we don't infer in v1 — treating
 * `engine.start` as a qualified name would never match and would silently
 * disable the bare-name fallback.
 */
function qualifiedRefName(name: string): string | null {
  const cleaned = stripReceiver(name);
  return cleaned.includes('::') ? cleaned : null;
}

export class ExtractorImpl implements Extractor {
  extract(loaded: LoadedLanguage, path: string, source: string, stat: { mtimeMs: number; size: number }, crate: string | null): FileExtraction {
    const hash = crypto.createHash('sha1').update(source).digest('hex');
    const tree = loaded.parser.parse(source);
    const extraction: FileExtraction = {
      path,
      lang: loaded.lang,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      hash,
      crate,
      parseError: false,
      symbols: [],
      refs: [],
      uses: [],
    };
    if (!tree) return extraction;

    try {
      extraction.parseError = tree.rootNode.hasError;

      const matches = loaded.query.matches(tree.rootNode);
      const defs: PendingDef[] = [];
      const rawRefs: Array<{ node: Node; name: string; kind: ReferenceEdgeKind; value?: boolean }> = [];
      const rawUses: Array<{ node: Node; specifier: string; bound: string[]; line: number }> = [];
      const standaloneExportedNames = new Set<string>();

      const refCaptures = refCaptureMap(loaded.lang);
      for (const match of matches) {
        this.foldMatch(match, refCaptures, defs, rawRefs, rawUses, standaloneExportedNames);
      }

      // Synthesize the implicit module symbol as symbols[0] so refs made at
      // file scope have somewhere to attach.
      const moduleSymbol: NewSymbol = {
        name: path.split('/').pop() ?? path,
        qualified: path,
        kind: 'module',
        lang: loaded.lang,
        startLine: 1,
        endLine: source.split('\n').length,
        signature: null,
        doc: null,
        exported: true,
        parentIndex: null,
      };
      extraction.symbols.push(moduleSymbol);

      // Sort defs by (start byte asc, end byte desc) so containment can be
      // computed with a simple stack: a def's parent is the nearest still-open
      // enclosing def.
      defs.sort((a, b) => a.node.startIndex - b.node.startIndex || b.node.endIndex - a.node.endIndex);

      // Stack entries carry `qualified` directly rather than a symbol index, so
      // scope-only entries (index === null) participate in qualification
      // without ever being pushed to extraction.symbols.
      const stack: Array<{ def: PendingDef; index: number | null; qualified: string }> = [];
      const nodeIdToIndex = new Map<number, number>();

      for (const def of defs) {
        while (stack.length && stack[stack.length - 1]!.def.node.endIndex <= def.node.startIndex) {
          stack.pop();
        }
        const sep = QUALIFIER_SEP[loaded.lang];
        const parentQualified = stack.length ? stack[stack.length - 1]!.qualified : null;
        const qualified = parentQualified ? `${parentQualified}${sep}${def.name}` : def.name;

        if (def.scope) {
          stack.push({ def, index: null, qualified });
          continue;
        }

        // parentIndex points at the nearest enclosing *symbol*, skipping past
        // scope-only entries: `qualified` gets the scope's segment, but the
        // graph edge must reference a node that exists.
        const parentIndex = [...stack].reverse().find((e) => e.index !== null)?.index ?? null;

        const symbol: NewSymbol = {
          name: def.name,
          qualified,
          kind: def.kind,
          lang: loaded.lang,
          startLine: def.node.startPosition.row + 1,
          endLine: def.node.endPosition.row + 1,
          signature: buildSignature(def.paramsText, def.retText, def.kind !== 'field', loaded.lang),
          doc: docText(def, loaded.lang),
          exported: def.exported || standaloneExportedNames.has(def.name),
          parentIndex,
        };
        const index = extraction.symbols.length;
        extraction.symbols.push(symbol);
        nodeIdToIndex.set(def.node.id, index);
        stack.push({ def, index, qualified });
      }

      // TypeScript constructor parameter properties (`constructor(private
      // store: CodeStore)`) are implicit class fields — the modifier makes
      // the parameter both a constructor arg AND an assigned `this.store`
      // field, but the grammar never emits a separate field node for them,
      // so the def-query pass above never sees them. Without this, `store`'s
      // declared type is invisible to receiver-type inference and every
      // `this.store.m()` / `store.m()` call stays capped at fuzzy — this was
      // the single largest source of the `applyExtraction`/`extract` fuzzy
      // pile-up (T2). Synthesized as `field` symbols qualified under the
      // ENCLOSING CLASS (not the constructor) so they land at
      // `Class.store`, matching where an ordinary `public_field_definition`
      // would qualify and what the resolver's Rung 0.5 (`${receiverType}.${name}`)
      // looks up.
      if (loaded.lang === 'typescript' || loaded.lang === 'javascript') {
        const sep = QUALIFIER_SEP[loaded.lang];
        for (const classDef of defs) {
          if (classDef.kind !== 'class' || classDef.scope) continue;
          const classIndex = nodeIdToIndex.get(classDef.node.id);
          if (classIndex === undefined) continue;
          const classQualified = extraction.symbols[classIndex]!.qualified;
          const classBody = classDef.node.childForFieldName('body');
          if (!classBody) continue;
          for (const member of classBody.namedChildren) {
            if (!member || member.type !== 'method_definition') continue;
            const nameNode = member.childForFieldName('name');
            if (nameNode?.text !== 'constructor') continue;
            const params = member.childForFieldName('parameters');
            if (!params) continue;
            for (const param of params.namedChildren) {
              if (!param || param.type !== 'required_parameter') continue;
              const hasModifier =
                param.namedChildren.some((c) => c?.type === 'accessibility_modifier') ||
                param.children.some((c) => c?.type === 'readonly' || c?.type === 'accessibility_modifier');
              if (!hasModifier) continue;
              const pat = param.childForFieldName('pattern');
              if (pat?.type !== 'identifier') continue;
              const typeAnn = param.childForFieldName('type');
              const symbol: NewSymbol = {
                name: pat.text,
                qualified: `${classQualified}${sep}${pat.text}`,
                kind: 'field',
                lang: loaded.lang,
                startLine: param.startPosition.row + 1,
                endLine: param.endPosition.row + 1,
                signature: typeAnn ? typeAnn.text : null,
                doc: null,
                exported: false,
                parentIndex: classIndex,
              };
              extraction.symbols.push(symbol);
            }
          }
        }
      }

      // Test regions: `#[cfg(test)]`-attributed mods `#[cfg(test)]`-attributed mods (or the conventional
      // `mod tests`) and `#[test]`-attributed fns. References/uses inside them
      // are flagged inTest so architectural rules can exclude them — a core
      // unit test calling the real sim integrator is deliberate, not a
      // layering breach (R1: this was a Tier-1 FP on ARES).
      const testRanges: Array<{ start: number; end: number }> = [];
      for (const d of defs) {
        const t = d.node.type;
        const isTestMod = t === 'mod_item' && (d.name === 'tests' || hasAttr(d.node, 'cfg(test)'));
        const isTestFn = t === 'function_item' && hasAttr(d.node, 'test');
        if (isTestMod || isTestFn) testRanges.push({ start: d.node.startIndex, end: d.node.endIndex });
      }
      const inTestRegion = (n: Node): boolean =>
        testRanges.some((r) => n.startIndex >= r.start && n.endIndex <= r.end);

      // Resolve refs to their innermost enclosing def (module symbol = index 0
      // when no def encloses the reference site).
      // Scope-only entries have no symbol, so a ref inside one attributes to
      // the nearest enclosing real def (or the module symbol).
      const defRanges = defs
        .filter((d) => !d.scope)
        .map((d) => ({ index: nodeIdToIndex.get(d.node.id)!, def: d }));
      /**
       * True when `name` is bound as a parameter of some function enclosing
       * `node` — i.e. the call target is a local binding, not a workspace
       * symbol.
       *
       * Parameters are deliberately not indexed as symbols, so without this a
       * bare `pick(e)` whose `pick` is a callback parameter falls through to
       * the resolver's global name ladder and binds to the only workspace
       * symbol named `pick` — in another module. That produced a *confirmed*
       * cross-module CALLS edge (analyze/hierarchy.ts → adapters/bench) and a
       * false Tier-1 layering error. A higher-order function taking `fn`,
       * `cb`, `next`, or `handler` hits this constantly.
       *
       * Detected structurally rather than per-grammar: every supported
       * language nests parameter identifiers under a node whose type contains
       * "param" (formal_parameters, required_parameter, parameter_list,
       * method_parameters, parameters, …).
       */
      const shadowedByParam = (node: Node, name: string): boolean => {
        for (let fn: Node | null = node.parent; fn !== null; fn = fn.parent) {
          for (const child of fn.namedChildren) {
            if (child === null || !/param/i.test(child.type)) continue;
            // Any identifier directly under the parameter list binds a name.
            const names: string[] = [];
            const collect = (n: Node): void => {
              if (n.type === 'identifier' || n.type === 'shorthand_property_identifier_pattern') names.push(n.text);
              for (const c of n.namedChildren) if (c !== null) collect(c);
            };
            collect(child);
            if (names.includes(name)) return true;
          }
        }
        return false;
      };

      // TypeScript type references: nodes already captured as extends/implements
      // (e.g. `const x: I = {...}`) must not also emit a REFERENCES edge, and a
      // symbol naming the same type twice needs only one edge.
      const claimedByOtherKind = new Set<number>();
      for (const r of rawRefs) if (r.kind !== 'REFERENCES') claimedByOtherKind.add(r.node.id);
      const seenTypeRefs = new Set<string>();
      // Value refs bind only to names this file declares as callables or
      // imports: an arbitrary identifier argument (`f(data)`) must not become a
      // name-only edge to every workspace symbol called `data`.
      const valueTargets = new Set<string>();
      for (const d of defs) if (d.kind === 'function' || d.kind === 'method') valueTargets.add(d.name);
      for (const u of rawUses) for (const b of u.bound) valueTargets.add(b);
      const seenValueRefs = new Set<string>();

      for (const ref of rawRefs) {
        if (ref.value && !valueTargets.has(ref.name)) continue;
        const isTypeRef = loaded.lang === 'typescript' && ref.kind === 'REFERENCES' && ref.node.type === 'type_identifier';
        if (isTypeRef && (isTypeReferenceNoise(ref.node) || claimedByOtherKind.has(ref.node.id))) continue;
        let enclosing = 0; // module symbol
        let bestSize = Infinity;
        for (const dr of defRanges) {
          const start = dr.def.node.startIndex;
          const end = dr.def.node.endIndex;
          if (ref.node.startIndex >= start && ref.node.endIndex <= end) {
            const size = end - start;
            if (size < bestSize) {
              bestSize = size;
              enclosing = dr.index;
            }
          }
        }
        // A bare ref naming an enclosing parameter is a call through that
        // local binding. Its real target is whatever the caller passed in, is
        // not knowable here, and is certainly not a same-named symbol in
        // another module — so emit no edge at all rather than a wrong one.
        // Qualified refs are exempt: the qualifier already constrains them.
        const bare = bareRefName(ref.name);
        if (qualifiedRefName(ref.name) === null && shadowedByParam(ref.node, bare)) continue;
        if (ref.value) {
          const key = `${enclosing}\0${bare}`;
          if (seenValueRefs.has(key)) continue;
          seenValueRefs.add(key);
        }
        if (isTypeRef) {
          // A member mentioning its own enclosing type adds no dependency, and
          // one edge per (symbol, type) is enough.
          let selfMention = false;
          for (let i: number | null = enclosing; i !== null; i = extraction.symbols[i]!.parentIndex) {
            if (extraction.symbols[i]!.name === bare) selfMention = true;
          }
          const key = `${enclosing}\0${bare}`;
          if (selfMention || seenTypeRefs.has(key)) continue;
          seenTypeRefs.add(key);
        }

        const receiverInfo =
          loaded.lang === 'typescript' && ref.node.type === 'property_identifier' ? tsReceiverTypeAndPath(ref.node) : null;

        extraction.refs.push({
          fromIndex: enclosing,
          name: bare,
          qualifiedName: qualifiedRefName(ref.name),
          kind: ref.kind,
          line: ref.node.startPosition.row + 1,
          // Bare names that carry no path evidence about their target — the
          // resolver caps these at `fuzzy` even on a unique name match:
          // member/method calls (Rust `field_identifier`, TS/JS
          // `property_identifier`, Python `attribute`) where the receiver's
          // static type is unknown, and Rust macro invocations (`write!`,
          // `matches!`) whose expansion is invisible to the AST — a workspace
          // fn/method sharing the macro's name is pure coincidence.
          methodCall:
            ref.node.type === 'field_identifier' ||
            ref.node.type === 'property_identifier' ||
            ref.node.parent?.type === 'attribute' ||
            ref.node.parent?.type === 'macro_invocation',
          // Two shapes carry this evidence: a `self::`/`Self::` scoped path,
          // whose text survives on `ref.name` (checked before stripReceiver
          // erases it); and a `this.foo`/`self.foo` member access, where the
          // query captures only the property identifier and the receiver has
          // to be read off the CST instead (see isSelfReceiverMemberAccess).
          selfReceiver: SELF_RECEIVER_RE.test(ref.name) || isSelfReceiverMemberAccess(ref.node),
          // TypeScript only (Step 2.3, extended by Step T2): the receiver's
          // declared type, when it can be read off a typed parameter,
          // const/let, `new` initializer, or class field in an enclosing
          // scope — lets the resolver look the method up on that type
          // directly instead of capping at the workspace-wide name ladder.
          // `receiverPath` carries any further field hops (see types.ts).
          receiverType: receiverInfo?.receiverType,
          receiverPath: receiverInfo && receiverInfo.receiverPath.length > 0 ? receiverInfo.receiverPath : undefined,
          inTest: inTestRegion(ref.node),
        });
      }

      for (const use of rawUses) {
        extraction.uses.push({
          specifier: use.specifier,
          boundNames: use.bound,
          isGlob: use.specifier.endsWith('*'),
          line: use.line,
          inTest: inTestRegion(use.node),
        });
      }
    } finally {
      tree.delete();
    }

    return extraction;
  }

  private foldMatch(
    match: QueryMatch,
    refCaptures: Readonly<Record<string, ReferenceEdgeKind>>,
    defs: PendingDef[],
    rawRefs: Array<{ node: Node; name: string; kind: ReferenceEdgeKind; value?: boolean }>,
    rawUses: Array<{ node: Node; specifier: string; bound: string[]; line: number }>,
    standaloneExportedNames: Set<string>
  ): void {
    const byName = new Map<string, QueryCapture[]>();
    for (const cap of match.captures) {
      if (!byName.has(cap.name)) byName.set(cap.name, []);
      byName.get(cap.name)!.push(cap);
    }

    // `@scope` + `@scope.name`: a qualifier segment with no symbol of its own.
    const scopeNode = byName.get('scope')?.[0]?.node;
    const scopeName = byName.get('scope.name')?.[0]?.node;
    if (scopeNode && scopeName) {
      defs.push({
        node: scopeNode,
        name: scopeName.text,
        kind: 'module', // unused: scope entries never become symbols
        paramsText: null,
        retText: null,
        docNode: null,
        exported: false,
        scope: true,
      });
    }

    const defCapture = [...byName.keys()].find((k) => k.startsWith('def.'));
    if (defCapture) {
      const kind = DEF_CAPTURE_TO_KIND[defCapture];
      const nameNode = byName.get('name')?.[0]?.node;
      const defNode = byName.get(defCapture)?.[0]?.node;
      if (kind && nameNode && defNode) {
        defs.push({
          node: defNode,
          name: nameNode.text,
          kind,
          paramsText: byName.get('params')?.[0]?.node.text ?? null,
          retText: byName.get('ret')?.[0]?.node.text ?? null,
          docNode: byName.get('doc')?.[0]?.node ?? null,
          exported: byName.has('exported'),
          scope: false,
        });
      }
      // A single match can also carry ref.implements captures for the same
      // def (trait bounds on trait_item) — fall through.
    }

    for (const [capName, kind] of Object.entries(refCaptures)) {
      for (const cap of byName.get(capName) ?? []) {
        rawRefs.push(capName === 'ref.value' ? { node: cap.node, name: cap.node.text, kind, value: true } : { node: cap.node, name: cap.node.text, kind });
      }
    }

    const specCap = byName.get('import.specifier')?.[0];
    if (specCap) {
      const bound = (byName.get('import.bound') ?? []).map((c) => c.node.text);
      rawUses.push({
        node: specCap.node,
        specifier: specCap.node.text.replace(/^["']|["']$/g, ''),
        bound,
        line: specCap.node.startPosition.row + 1,
      });
    } else if (byName.has('exported') && !defCapture) {
      const nameNode = byName.get('exported')![0]!.node;
      standaloneExportedNames.add(nameNode.text);
    }
  }
}

export const extractorImpl = new ExtractorImpl();
