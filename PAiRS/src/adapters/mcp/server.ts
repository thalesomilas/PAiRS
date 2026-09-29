/**
 * MCP (Model Context Protocol) server adapter — stdio transport. Exposes
 * every tool in `codeToolSchemas` (core/tools/tools.ts) as an MCP tool,
 * reusing the same executors (core/tools/executors.ts) the CLI and VS Code
 * extension call, so behavior can't drift between surfaces.
 *
 * G1: this file (and the rest of adapters/mcp/) never imports `vscode` —
 * enforced by eslint no-restricted-imports outside adapters/vscode/**.
 *
 * Output: the compact prose rendering (same as the CLI's `--naked` mode) by
 * default, since it's the cheaper-in-tokens form and this is exactly the
 * "LM tool" consumption path. `rename_symbol` keeps its all-or-nothing
 * semantics (G2) — the executor itself enforces that; this layer just
 * surfaces its result (success prose or a thrown/returned error) verbatim,
 * never partially.
 *
 * Freshness: the caller (serverCli.ts) opens the store, runs an initial
 * index, and wires a WatchQueue exactly like `pairs watch` before handing
 * the executors to `createMcpServer` — this module itself does no I/O setup,
 * it only turns already-built executors into MCP tool handlers so it stays
 * testable against an in-memory transport without touching the filesystem.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { codeToolSchemas, type CodeToolName } from '../../core/tools/tools';
import type { Executors } from '../../core/tools/executors';

export interface McpServerDeps {
  /** Tool executors — same object shape createExecutors() returns. */
  executors: Executors;
  /** Server name/version reported during MCP initialize. */
  name?: string;
  version?: string;
}

/**
 * JSON Schema for each tool's input, converted once from its zod schema.
 *
 * zod-to-json-schema's exported type expects a `zod/v3`-subpath `ZodSchema`;
 * our schemas come from plain `zod` (core/tools/tools.ts, zod ^3.23). Both
 * are the same runtime v3 API, but TS treats the two import specifiers as
 * structurally distinct deep generics and blows the instantiation depth
 * (TS2589) trying to unify them. The cast below is a type-only escape hatch
 * for that mismatch — zodToJsonSchema only ever reads the schema at runtime
 * via its `._def` walker, so the loss of static input-type checking here is
 * safe.
 */
const zodToJsonSchemaAny = zodToJsonSchema as (schema: unknown, options?: unknown) => Record<string, unknown>;

function buildInputSchemas(): Record<CodeToolName, Record<string, unknown>> {
  const out = {} as Record<CodeToolName, Record<string, unknown>>;
  for (const name of Object.keys(codeToolSchemas) as CodeToolName[]) {
    out[name] = zodToJsonSchemaAny(codeToolSchemas[name].input, { target: 'jsonSchema7' });
  }
  return out;
}

/**
 * Builds an MCP `Server` wired to `deps.executors`. Transport-agnostic: the
 * caller decides stdio vs. in-memory (tests) by choosing what to `.connect()`
 * it to.
 */
export function createMcpServer(deps: McpServerDeps): Server {
  const { executors, name = 'pairs', version = '0.25.0' } = deps;
  const inputSchemas = buildInputSchemas();

  const server = new Server({ name, version }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (Object.keys(codeToolSchemas) as CodeToolName[]).map((toolName) => ({
      name: toolName,
      description: codeToolSchemas[toolName].description,
      inputSchema: inputSchemas[toolName],
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const toolName = request.params.name as CodeToolName;
    const schema = codeToolSchemas[toolName];
    if (!schema) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown tool: ${request.params.name}` }],
      };
    }
    const parsed = schema.input.safeParse(request.params.arguments ?? {});
    if (!parsed.success) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Invalid input for ${toolName}: ${parsed.error.message}` }],
      };
    }
    try {
      const exec = executors[toolName] as (input: unknown) => Promise<string>;
      const text = await exec(parsed.data);
      return { content: [{ type: 'text', text }] };
    } catch (err) {
      // rename_symbol (G2) throws/aborts without touching any file when a
      // reference site can't be matched safely; surface that message as an
      // error result rather than a partial success — never invent a partial
      // "some renamed, some not" text here.
      return {
        isError: true,
        content: [{ type: 'text', text: `Error: ${(err as Error).message}` }],
      };
    }
  });

  return server;
}
