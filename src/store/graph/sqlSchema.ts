/**
 * SQLite DDL for the derived code graph.
 *
 * Two deliberate departures from the previous Kuzu schema:
 *
 *  1. **One `Edge` table, not thirteen.** Kuzu needed a REL TABLE per edge
 *     kind; that cost ~2 MB of page allocation on first write to *each*, which
 *     is why a 50 KB graph occupied a 50 MB file. Here `kind` is a column, so
 *     an unused edge kind costs nothing and the whole index is ~0.3 MB.
 *  2. **No PendingRef id counter.** SQLite hands out rowids, so the
 *     `next_id`/`next_pending_id` Meta counters Kuzu forced on us are gone —
 *     ids come from `INTEGER PRIMARY KEY` / `last_insert_rowid()`.
 *
 * Schema versioning is unchanged in spirit: a mismatched SCHEMA_VERSION means
 * an old index — drop and recreate. The index is derived data, never migrated.
 */

/**
 * v10: Edge is WITHOUT ROWID keyed on (src,dst,kind,line) — the former UNIQUE
 * index is now the table itself (no second copy of every edge), and the
 * redundant idx_edge_src (a prefix of that key) is gone. Old databases are
 * dropped and rebuilt by SqliteCodeStore.migrate().
 */
/**
 * v11: extractor emits constructor-call CALLS edges (`new Foo()`), TypeScript
 * type-reference REFERENCES edges, and static `Cls.method()` receiver types —
 * existing indexes lack these edges and are dropped/rebuilt on version mismatch.
 */
/**
 * v12: Edge.test is also set for references written anywhere in a test file
 * (not only Rust test regions), and a method-style call no longer resolves
 * "confirmed" onto a free function the calling file does not import. Both
 * change stored edges, so existing indexes are rebuilt.
 */
/**
 * v14: PendingRef.receiverPath — the field hops between a TypeScript/JavaScript
 * receiver type and the call (`this.deps.store.stats()`), so a multi-hop receiver
 * resolves through each field's declared type (Step T2). Old databases are rebuilt.
 */
/**
 * v15: PendingRef.retired — a full index flags (not deletes) refs nothing
 * resolved, so a later incremental index declaring the name can re-link them.
 */
/**
 * v17: Symbol.doc also holds the comment above `export`/`const`/`template`
 * declarations, interface members and Rust functions, whole runs of line
 * comments, and Python docstrings. Existing indexes lack them and are rebuilt.
 */
export const SCHEMA_VERSION = 17;

export const SCHEMA_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS File(
     id INTEGER PRIMARY KEY,
     path TEXT NOT NULL UNIQUE,
     lang TEXT,
     mtimeMs REAL,
     size INTEGER,
     hash TEXT,
     indexedAt INTEGER,
     crate TEXT,
     parseError INTEGER DEFAULT 0,
     -- Test code: test-path rule (isTestPath) or imports a test framework
     -- (importsTestFramework). Edge.test follows it for every ref in the file.
     test INTEGER DEFAULT 0
   )`,
  `CREATE TABLE IF NOT EXISTS Symbol(
     id INTEGER PRIMARY KEY,
     fileId INTEGER NOT NULL REFERENCES File(id) ON DELETE CASCADE,
     file TEXT NOT NULL,
     name TEXT NOT NULL,
     qualified TEXT,
     kind TEXT,
     lang TEXT,
     startLine INTEGER,
     endLine INTEGER,
     signature TEXT,
     doc TEXT,
     parentId INTEGER,
     exported INTEGER DEFAULT 0
   )`,
  /**
   * All edge kinds in one table. `src`/`dst` are Symbol ids except for
   * DECLARES, whose src is a File id (it is the one File→Symbol edge; kept
   * here rather than in its own table so the edge model stays single).
   */
  `CREATE TABLE IF NOT EXISTS Edge(
     src INTEGER NOT NULL,
     dst INTEGER NOT NULL,
     kind TEXT NOT NULL,
     line INTEGER DEFAULT 0,
     confidence TEXT DEFAULT 'resolved',
     test INTEGER DEFAULT 0,
     -- confidence is deliberately NOT in the key: two resolution passes can
     -- reach the same site with different confidence, and that must collapse
     -- to one row, not two (see the ON CONFLICT upserts in the store).
     PRIMARY KEY (src, dst, kind, line)
   ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS PendingRef(
     id INTEGER PRIMARY KEY,
     fileId INTEGER NOT NULL REFERENCES File(id) ON DELETE CASCADE,
     fromSymbolId INTEGER NOT NULL,
     name TEXT NOT NULL,
     qualifiedName TEXT DEFAULT '',
     kind TEXT NOT NULL,
     line INTEGER DEFAULT 0,
     methodCall INTEGER DEFAULT 0,
     selfReceiver INTEGER DEFAULT 0,
     receiverType TEXT DEFAULT NULL,
     receiverPath TEXT DEFAULT NULL,
     inTest INTEGER DEFAULT 0,
     retired INTEGER NOT NULL DEFAULT 0
   )`,
  // Names a file binds from OUTSIDE the workspace (`import { expect } from
  // 'vitest'`). Needed by resolvePending, which re-resolves parked refs long
  // after the extraction that knew the imports is gone — without it a bare ref
  // binds to any workspace namesake and is reported `resolved`.
  `CREATE TABLE IF NOT EXISTS ExternalName(
     fileId INTEGER NOT NULL REFERENCES File(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     PRIMARY KEY (fileId, name)
   )`,
  `CREATE TABLE IF NOT EXISTS Meta(key TEXT PRIMARY KEY, value TEXT)`,
  // Non-source-code files (README.md, assets, config, ...) — filename-only
  // index, no content/symbols. Kept separate from File (source files with
  // parsed symbols) so File's "has a lang, has symbols" semantics stay exact.
  `CREATE TABLE IF NOT EXISTS NamedFile(
     id INTEGER PRIMARY KEY,
     path TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     mtimeMs REAL,
     size INTEGER
   )`,
];

/**
 * Created after the bulk insert, not before: building indexes once at the end
 * of a full index beats maintaining them across every row insert.
 */
export const SCHEMA_INDEXES: readonly string[] = [
  `CREATE INDEX IF NOT EXISTS idx_symbol_file ON Symbol(file)`,
  `CREATE INDEX IF NOT EXISTS idx_symbol_fileId ON Symbol(fileId)`,
  `CREATE INDEX IF NOT EXISTS idx_symbol_name ON Symbol(name)`,
  `CREATE INDEX IF NOT EXISTS idx_symbol_name_lower ON Symbol(LOWER(name))`,
  `CREATE INDEX IF NOT EXISTS idx_symbol_qualified ON Symbol(qualified)`,
  `CREATE INDEX IF NOT EXISTS idx_symbol_parent ON Symbol(parentId)`,
  // Forward lookups (`src IN (...)`) are served by the Edge primary key.
  `CREATE INDEX IF NOT EXISTS idx_edge_dst ON Edge(dst, kind)`,
  `CREATE INDEX IF NOT EXISTS idx_pending_file ON PendingRef(fileId)`,
  `CREATE INDEX IF NOT EXISTS idx_pending_name ON PendingRef(name)`,
  `CREATE INDEX IF NOT EXISTS idx_pending_from ON PendingRef(fromSymbolId)`,
  `CREATE INDEX IF NOT EXISTS idx_namedfile_name ON NamedFile(name)`,
];

/** Reference (Pass 2) edge kinds — carry line/confidence/test. */
export const REFERENCE_EDGE_KINDS: readonly string[] = ['CALLS', 'READS', 'WRITES', 'DEPENDS_ON', 'IMPLEMENTS', 'EXTENDS', 'REFERENCES', 'IMPORTS'];
/** Structural (Pass 1) edge kinds — always resolved. */
export const STRUCTURAL_EDGE_KINDS: readonly string[] = ['DECLARES', 'OWNS', 'PARAM', 'OF_TYPE', 'RETURNS'];

export const ALL_TABLES: readonly string[] = ['Edge', 'PendingRef', 'ExternalName', 'Symbol', 'File', 'NamedFile', 'Meta'];
