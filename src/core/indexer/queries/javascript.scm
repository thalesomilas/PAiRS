; JavaScript extraction query. Capture-name contract: see ../extractors.ts.

; --- function declarations -------------------------------------------------
(
  (comment)? @doc
  .
  (function_declaration
    name: (identifier) @name
    parameters: (formal_parameters) @params) @def.function
)

; arrow/function assigned to a top-level or class-field const/let/var
(
  (comment)? @doc
  .
  (variable_declarator
    name: (identifier) @name
    value: [(arrow_function parameters: (formal_parameters) @params)
            (function_expression parameters: (formal_parameters) @params)]) @def.function
)

; --- classes -----------------------------------------------------------------
(
  (comment)? @doc
  .
  (class_declaration
    name: (identifier) @name
    (class_heritage (identifier) @ref.extends)?) @def.class
)

; --- methods (inside class_body) ---------------------------------------------
(
  (comment)? @doc
  .
  (method_definition
    name: (property_identifier) @name
    parameters: (formal_parameters) @params) @def.method
)

; --- exports (marks the wrapped declaration as exported) ----------------------
(export_statement
  (function_declaration name: (identifier) @exported))
(export_statement
  (class_declaration name: (identifier) @exported))
(export_statement
  (variable_declaration (variable_declarator name: (identifier) @exported)))
(export_statement "default" (identifier) @exported)

; --- calls ---------------------------------------------------------------------
(call_expression
  function: (identifier) @ref.call)
(call_expression
  function: (member_expression
    property: (property_identifier) @ref.call))
; Constructor calls: `new Foo()` is a call to class Foo.
(new_expression
  constructor: (identifier) @ref.call)
(new_expression
  constructor: (member_expression
    property: (property_identifier) @ref.call))

; --- imports ---------------------------------------------------------------------
; The bound names must be captured by the SAME pattern as the specifier (see
; typescript.scm): tree-sitter reports one match per pattern, and foldMatch
; reads `import.bound` out of the specifier's match. As separate top-level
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
(export_statement
  source: (string) @import.specifier)

; --- functions passed as values ------------------------------------------------------
; `xs.sort(bySeverity)`, `register(handler)`, `{ onSave: flush }`: the function runs
; later through the receiver. Kept by the extractor only for names declared in the
; file or imported (ref.value), so plain data arguments add no edges.
(arguments (identifier) @ref.value)
(pair value: (identifier) @ref.value)
(object (shorthand_property_identifier) @ref.value)
