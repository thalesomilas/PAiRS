/**
 * Tool contracts for PAiRS's code-graph retrieval surface.
 *
 * One zod schema per tool; the VS Code Language Model Tools (Copilot) derive
 * their JSON schema from here (adapters/vscode/lmManifest.ts, written into
 * package.json by scripts/sync-lm-tools.mjs), so the contract can't drift from
 * what's actually registered. `agent: false` tools are CLI-only.
 *
 * Descriptions and field docs are shipped with every Copilot request: keep
 * them to what an agent needs to pick the tool and set a parameter.
 *
 * Every tool maps to CodeStore methods and core/analyze; merged tools keep
 * their old names as CLI aliases (adapters/cli/args.ts CLI_ALIASES).
 */

import { z } from 'zod';
import { SYMBOL_KINDS } from '../indexer/types';
import { IMPACT_EDGE_KINDS } from '../analyze/impact';

const symbolKind = z.enum(SYMBOL_KINDS as [string, ...string[]]);
const offset = z.number().int().min(0).default(0).describe('Skip this many results (paging).');
const pathHint = z.string().optional().describe('Prefer the definition in this file (path or suffix).');

export const codeToolSchemas = {
  find_symbol: {
    agent: true,
    description:
      'Find a symbol by bare/qualified name: file:line, kind, signature, doc, first body lines. ' +
      'full:true: whole declaration + members. Use instead of grep/Read.',
    input: z.object({
      name: z.string().min(1).describe('Bare or qualified, e.g. "Auth::login".'),
      path: pathHint,
      kinds: z.array(symbolKind).optional().describe('Restrict to these kinds.'),
      full: z.boolean().default(false).describe('Whole declaration of one symbol, with members.'),
      preview: z.boolean().default(true).describe('Doc and first body lines per hit.'),
      limit: z.number().int().min(1).max(50).default(20),
      offset,
    }),
  },

  outline: {
    agent: true,
    description: "Symbols of one file with signatures and line numbers, in order. Use instead of Read to see a file's shape.",
    input: z.object({
      path: z.string().min(1).describe('Workspace-relative file path.'),
    }),
  },

  impact: {
    agent: true,
    description:
      'Blast radius: transitive dependants (callers, readers, implementers) of a symbol, or of all symbols in a ' +
      'git diff (changes). Call BEFORE changing, renaming or removing code.',
    input: z.object({
      name: z.string().min(1).optional().describe('Bare or qualified name. Omit when using changes.'),
      path: pathHint,
      changes: z
        .string()
        .min(1)
        .optional()
        .describe('Instead of name: "working", "staged" or a git rev/range ("main...HEAD").'),
      depth: z.number().int().min(1).max(6).default(3).describe('Hops to walk.'),
      limit: z.number().int().min(1).max(200).default(25),
      offset,
      includeTests: z.boolean().default(true).describe('false: drop test-only dependants.'),
      kinds: z.array(z.enum(IMPACT_EDGE_KINDS)).optional().describe('Only these edge kinds; omit for all.'),
    }),
  },

  class_diagram: {
    agent: false,
    description:
      'Mermaid classDiagram of types: members, inheritance, realization, composition/aggregation/association from field types. ' +
      'Give `name` (a type and its neighbours) and/or `path`.',
    input: z.object({
      name: z.string().min(1).optional().describe('Centre on this type (bare or qualified name).'),
      path: z.string().optional().describe('Only types in this directory or file.'),
      depth: z.number().int().min(1).max(6).default(1).describe('Hops from `name`.'),
      includeFuzzy: z.boolean().default(false).describe('Include name-match (unverified) edges.'),
      limit: z.number().int().min(1).max(200).default(30).describe('Max types.'),
    }),
  },

  who_calls: {
    agent: true,
    description:
      'Callers/callees of a function, one hop. depth>1: callers tree; from/to: call paths between two symbols.',
    input: z.object({
      name: z.string().min(1),
      path: pathHint,
      direction: z.enum(['callers', 'callees']).default('callers'),
      depth: z.number().int().min(1).max(6).optional().describe('Tree levels; max hops for from/to (default 3).'),
      from: z.string().min(1).optional().describe('Entry symbol: paths from it to name.'),
      to: z.string().min(1).optional().describe('Target symbol: paths from name to it.'),
      includeFuzzy: z.boolean().optional().describe('Name-only edges (default: on for one hop, off for trees/paths).'),
      includeTests: z.boolean().default(true).describe('Include edges from test files.'),
      limit: z.number().int().min(1).max(200).default(20),
    }),
  },

  class_info: {
    agent: true,
    description:
      'A type in one call: bases, subtypes, members, users by file. Use before changing a class/interface.',
    input: z.object({
      name: z.string().min(1).describe('Bare or qualified class/interface/struct/trait name.'),
      path: pathHint,
      depth: z.number().int().min(1).max(6).default(2).describe('Hops for ancestors/subtypes.'),
      includeFuzzy: z.boolean().default(false).describe('Include name-match (unverified) edges.'),
      limit: z.number().int().min(1).max(100).default(15).describe('Max rows per section.'),
    }),
  },

  file_deps: {
    agent: true,
    description:
      'Files importing this file (what breaks if it moves/changes), or its imports. Use before moving/deleting a file.',
    input: z.object({
      path: z.string().min(1).describe('Workspace-relative file path.'),
      direction: z.enum(['importers', 'imports']).default('importers'),
      transitive: z.boolean().default(false).describe('Walk up to 5 hops; results carry depth.'),
      limit: z.number().int().min(1).max(200).default(25),
    }),
  },

  module_map: {
    agent: true,
    description:
      'Directory-level architecture: subsystems, cycles, layers, fan-in/out, folder-vs-dependency drift. ' +
      'For "where does this belong" and big refactors.',
    input: z.object({
      limit: z.number().int().min(1).max(100).default(20).describe('Max items per list (drift edges, cycles).'),
      depth: z.number().int().min(1).max(20).optional().describe('Group modules by N leading path segments.'),
      resolution: z.number().min(0.1).max(10).default(1).describe('Louvain resolution: >1 more/smaller subsystems.'),
      boundary: z
        .string()
        .optional()
        .describe('"<from> -> <to>" module keys: the symbols one module uses from the other.'),
    }),
  },

  analyze: {
    agent: false,
    description:
      'Workspace analyses by `kind`: dead_code (unreferenced), fan_out (most calls out), ' +
      'cycles (module/type), test_gap (untested exports), anti_patterns (god class, long method, hubs...), ' +
      'risk (modules by churn, tests, cycles, anti-patterns).',
    input: z.object({
      kind: z.enum(['dead_code', 'fan_out', 'cycles', 'test_gap', 'anti_patterns', 'risk']),
      scope: z.enum(['module', 'type']).default('module').describe('cycles only.'),
      pathPrefix: z.string().optional().describe('Only files under this directory.'),
      excludePath: z.string().optional().describe('Skip files under this directory.'),
      includeExported: z.boolean().default(false).describe('dead_code: also exported symbols.'),
      patterns: z.array(z.enum(['god_class', 'long_method', 'long_params', 'type_cycle', 'deep_inheritance', 'hub', 'feature_envy', 'data_class', 'refused_bequest'])).optional().describe('anti_patterns: only these.'),
      includeFuzzy: z.boolean().optional().describe('anti_patterns: include fuzzy edges.'),
      limit: z.number().int().min(1).max(100).default(20),
      offset,
    }),
  },

  rename_symbol: {
    agent: true,
    description:
      'Rename a symbol and all its references in one pass; aborts without writing if any site is unsafe or fuzzy ' +
      '(unless includeFuzzy). Revert via VCS.',
    input: z.object({
      name: z.string().min(1).describe('Bare or qualified name.'),
      newName: z.string().min(1).describe('New bare identifier.'),
      path: pathHint,
      includeFuzzy: z.boolean().optional().describe('Also rename fuzzy (name-only) sites; may hit unrelated symbols.'),
    }),
  },

  grep_symbols: {
    agent: true,
    description:
      'Regex search over symbol names, signatures and docs; returns file:line hits. Use when the exact name is unknown.',
    input: z.object({
      pattern: z.string().min(1).describe('Case-insensitive regex (invalid = literal).'),
      kinds: z.array(symbolKind).optional().describe('Restrict to these kinds.'),
      pathPrefix: z.string().optional().describe('Only files under this directory.'),
      limit: z.number().int().min(1).max(100).default(20),
    }),
  },

  brief: {
    agent: false,
    description:
      'Workspace orientation in one call: languages, subsystems, entry points, cycles. Call ONCE per session.',
    input: z.object({}),
  },

  context_pack: {
    agent: false,
    description:
      "One call bundling a symbol's or file's definition, callers, callees, type hierarchy and module deps. " +
      'Use instead of several separate calls.',
    input: z.object({
      name: z.string().min(1).optional().describe('Symbol name. Give this or `path`.'),
      path: z.string().min(1).optional().describe('Workspace-relative file path. Give this or `name`.'),
      limit: z.number().int().min(1).max(50).default(10).describe('Max items per section.'),
    }),
  },
} as const;

export type CodeToolName = keyof typeof codeToolSchemas;

/**
 * Tools registered as Copilot Language Model Tools (`agent: true`). Every
 * agent tool's description and schema ship with every Copilot request, so a
 * tool is only an agent tool when agents actually call it; the rest stay CLI
 * commands. The LM manifest, `pairs.disabledTools` and the skill derive from this.
 */
export const AGENT_TOOL_NAMES: readonly CodeToolName[] = (Object.keys(codeToolSchemas) as CodeToolName[]).filter(
  (n) => codeToolSchemas[n].agent
);
export type CodeToolInput<T extends CodeToolName> = z.infer<(typeof codeToolSchemas)[T]['input']>;
export type CodeToolArgs<T extends CodeToolName> = z.input<(typeof codeToolSchemas)[T]['input']>;
