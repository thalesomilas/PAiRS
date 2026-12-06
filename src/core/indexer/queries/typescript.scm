; TypeScript extraction query (also parses .tsx via the typescript grammar).
; Capture-name contract: see ../extractors.ts. Superset of javascript.scm plus
; type-only constructs (interface, type alias, implements, return types).

(
  (comment)? @doc
  .
  (function_declaration
    name: (identifier) @name
    parameters: (formal_parameters) @params
    return_type: (type_annotation)? @ret) @def.function
)

(
  (comment)? @doc
  .
  (variable_declarator
    name: (identifier) @name
    value: [(arrow_function parameters: (formal_parameters) @params return_type: (type_annotation)? @ret)
            (function_expression parameters: (formal_parameters) @params return_type: (type_annotation)? @ret)]) @def.function
)

(
  (comment)? @doc
  .
  (class_declaration
    name: (type_identifier) @name
    (class_heritage
      (extends_clause value: (identifier) @ref.extends)?
      (implements_clause (type_identifier) @ref.implements)?)?) @def.class
)

(
  (comment)? @doc
  .
  (interface_declaration
    name: (type_identifier) @name
    (extends_type_clause (type_identifier) @ref.extends)?) @def.interface
)

(
  (comment)? @doc
  .
  (method_definition
    name: (property_identifier) @name
    parameters: (formal_parameters) @params
    return_type: (type_annotation)? @ret) @def.method
)

(
  (comment)? @doc
  .
  (public_field_definition
    name: (property_identifier) @name
    type: (type_annotation)? @ret) @def.field
)

; INTERFACE property members only — receiver-type inference (Step T2) needs
; `Interface.field`'s declared type indexed the same way a class field is, so
; a call through an interface-typed receiver (`store: CodeStore` param,
; `store.applyExtraction()`) can look the method up on CodeStore directly
; instead of capping at the bare-name ladder.
;
; Deliberately scoped to `interface_body`, NOT the bare `property_signature`
; node type: that node shape is reused for ANY inline type-literal
; (`Array<{ from: string; to: string }>`, `type X = { a: number }`), and
; capturing those too flooded the global name index with generic-name field
; symbols (`from`, `to`, `get`) that then made unrelated bare-name calls
; (`Array.from(...)`, `Map.get(...)`) ambiguous at the Rung 3 fallback —
; regressed fuzzyRate from 0.24 to 0.39 before this scoping fix.
(interface_body
  (property_signature
    name: (property_identifier) @name
    type: (type_annotation)? @ret) @def.field
)

; INTERFACE method members (`applyExtraction(x): Promise<Y>;`) — these parse
; as method_signature, not property_signature, so without this pattern an
; interface never gets a symbol for its own methods at all and
; `store.applyExtraction()` (receiver type CodeStore) can never resolve, no
; matter how good the receiver-type inference is. Same interface_body scoping
; as above, for the same reason (object_type/type-literal method shapes would
; otherwise pollute the global name index too).
(interface_body
  (method_signature
    name: (property_identifier) @name
    parameters: (formal_parameters) @params
    return_type: (type_annotation)? @ret) @def.method
)

(
  (comment)? @doc
  .
  (enum_declaration
    name: (identifier) @name) @def.enum
)

(
  (comment)? @doc
  .
  (type_alias_declaration
    name: (type_identifier) @name) @def.interface
)

; --- exports -------------------------------------------------------------------
(export_statement (function_declaration name: (identifier) @exported))
(export_statement (class_declaration name: (type_identifier) @exported))
(export_statement (interface_declaration name: (type_identifier) @exported))
(export_statement (type_alias_declaration name: (type_identifier) @exported))
(export_statement (variable_declaration (variable_declarator name: (identifier) @exported)))
(export_statement "default" (identifier) @exported)

; --- calls -----------------------------------------------------------------------
(call_expression function: (identifier) @ref.call)
(call_expression function: (member_expression property: (property_identifier) @ref.call))
; Constructor calls: `new Foo()` is a call to class Foo (CALLS edge to the class).
(new_expression constructor: (identifier) @ref.call)
(new_expression constructor: (member_expression property: (property_identifier) @ref.call))

; --- type references -------------------------------------------------------------
; Any use of a type name (parameter/field/return/variable annotations, generic type
; args, unions, casts...) is a REFERENCES edge to that type, so `impact` of an
; interface/class/alias reaches the code that merely names it. The extractor drops
; the declaration's own name and nodes already captured as extends/implements
; (see isTypeReferenceNoise in extractorImpl.ts).
(type_identifier) @ref.reference

; --- type references (extends/implements outside class_heritage shape above) -----
(extends_type_clause (type_identifier) @ref.extends)
(implements_clause (type_identifier) @ref.implements)

; --- structural type annotations (const x: Interface = {...}) — treated as implicit
;     implements since TypeScript's structural typing means the object literal `x`
;     satisfies Interface regardless of whether Interface is an interface or type alias.
;     Only matches when the value is an object literal (not a new expression, call, or
;     uninitialized declaration), keeping the index focused on meaningful relationships.
(variable_declarator
  name: (identifier)
  type: (type_annotation (type_identifier) @ref.implements)
  value: (object))

; --- imports -----------------------------------------------------------------------
; The bound names must be captured by the SAME pattern as the specifier:
; tree-sitter reports one match per pattern, and foldMatch reads
; `import.bound` out of the specifier's match. As separate top-level
; patterns they landed in different matches and every `boundNames` came
; back empty, so an imported name was indistinguishable from a local one.
(import_statement
  (import_clause [
    (identifier) @import.bound
    (namespace_import (identifier) @import.bound)
    (named_imports (import_specifier name: (identifier) @import.bound))
  ])?
  source: (string) @import.specifier)

; --- re-exports (export ... from) ------------------------------------------------
(export_statement source: (string) @import.specifier)

; --- functions passed as values ------------------------------------------------------
; `xs.sort(bySeverity)`, `register(handler)`, `{ onSave: flush }`: the function runs
; later through the receiver. Kept by the extractor only for names declared in the
; file or imported (ref.value), so plain data arguments add no edges.
(arguments (identifier) @ref.value)
(pair value: (identifier) @ref.value)
(object (shorthand_property_identifier) @ref.value)
