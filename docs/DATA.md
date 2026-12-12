# Data Files & Fixtures

Guide to test data, golden values, fixtures, and reference data in PAiRS.

---

## Test Fixtures

There is no checked-in fixture tree. Test data is built in code:

| File | Purpose | Format | Usage |
|------|---------|--------|-------|
| `src/test/indexProject.ts` | Helper that indexes a fixture written into a temp dir through the real pipeline | TS module | Shared by command/tool tests |
| `src/test/*.test.ts` | Inline fixtures (source strings written to temp dirs, then indexed) | TS modules | Parser, store and tool tests |
| `scripts/demo/project.js` | The demo shop filmed in the README GIFs | TS module | `npm run record-demo` |
| `test/vscode/` | Integration projects that run inside VS Code | TS | `npm run test:vscode` |

---

## Data Files

| File | Purpose | Format | When Used |
|------|---------|--------|-----------|
| `.pairs/index.db` | Code graph index | SQLite | Queried by tools/CLI/extension |
| `dist/cli.js` | CLI binary (generated) | JavaScript | Installed to `~/.local/bin/pairs` |

---

## Golden Values

Accuracy targets are enforced by the test suite rather than fixed percentages here: the precision and self-index tests (`src/test/precision.test.ts`, `src/test/selfIndex.test.ts`, `src/test/polyglot.test.ts`) pin the extraction quality per language and fail the build on regressions.

**Confidence Levels:**
- **Resolved** (AST-verified): Safe for automated refactoring
- **Fuzzy** (name-only match): Lower confidence; requires explicit opt-in for risky operations like rename
- **Unresolved**: Could not verify; excluded from refactoring

**Edge Types & Meanings:**
- `CALLS`: Function/method call
- `READS`: Variable/field read
- `WRITES`: Variable/field write
- `IMPLEMENTS`: Class implements interface
- `EXTENDS`: Class extends another class
- `REFERENCES`: Generic reference (used when edge type unclear). Also a function named as a value (`xs.sort(byRank)`, `{ onSave: flush }`, `register(handler)`) in TS/JS/Python, emitted only when the name is declared in the same file or imported

---

## How to Add Test Fixtures

Fixtures are written in code, not checked in as files. To add one:

```bash
# 1. Write the sample source into a temp dir in the test itself
# 2. Index it through the real pipeline with the shared helper
#    (see src/test/indexProject.ts and its callers, e.g.
#    src/adapters/vscode/extension.commands.test.ts)
# 3. Assert against the store (symbols, edges, confidence labels) —
#    there is no expected_*.json layer; the assertions live in the test.
```

### Test Rename Safety
Rename safety is pinned by `src/core/tools/rename.test.ts`: a rename refuses
fuzzy sites unless `includeFuzzy` is set, treats a line reached by both a
fuzzy and a resolved edge as resolved, and aborts without writing when any
site can't be matched.

---

## Database Schema

**Core Tables:**
- `File`: workspace-relative path, language, last indexed, `test` (test code: test-path naming in any supported language, or the file imports a test framework such as vitest, pytest, Go `testing`, JUnit, gtest, flutter_test, RSpec, GUT)
- `Symbol`: name, kind (function/class/var), file, line range, signature, doc
- `Edge`: source → target, kind (CALLS/READS/WRITES/etc), file, line, confidence (resolved/fuzzy), test (true when the edge originates in test code: test-file path rule or in-file test region such as Rust `#[cfg(test)]`; used by `coverage`)
- `PendingRef`: unresolved references (name-only, lower confidence)

**Example Queries:**
```sql
-- Find all callers of a function
SELECT DISTINCT e.source_symbol
FROM Edge e
WHERE e.target_symbol = 'findUser' AND e.kind = 'CALLS';

-- Find all symbols in a file
SELECT name, kind, line_start, line_end
FROM Symbol
WHERE file = 'src/auth.ts'
ORDER BY line_start;

-- Check symbol dependencies
SELECT COUNT(*) as dep_count
FROM Edge
WHERE source_symbol = 'AuthService' AND kind IN ('CALLS', 'READS');
```

---

## Reference Data

**Supported Languages (Tree-Sitter):**
- TypeScript, JavaScript
- Python, Go, Rust
- Java, C, C++
- Ruby, Dart, GDScript
- CSS, HTML
- (New languages via tree-sitter WASM)

**Symbol Kinds (per language):**
- Function/Method
- Class/Struct/Interface
- Variable/Constant
- Type/Enum
- Module/Package
- Field/Property
- Parameter

**Edge Confidence Levels:**
- **Resolved**: AST-verified, safe for automated changes
- **Fuzzy**: Name-only match, use with caution
- **Unresolved**: Could not verify, excluded from queries

---

**Last updated:** 2026-09-15
