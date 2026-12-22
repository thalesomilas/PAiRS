/**
 * The package.json `contributes.languageModelTools` manifest, derived from the
 * agent tools in core/tools/tools.ts. scripts/sync-lm-tools.mjs writes it into
 * package.json; lmManifest.test.ts fails when package.json drifts from it or
 * when it grows past its size budget (it ships with every Copilot request).
 *
 * No `vscode` import: this only shapes data (G1).
 */

import { AGENT_TOOL_NAMES, codeToolSchemas, type CodeToolName } from '../../core/tools/tools';

export interface JsonSchema {
  type: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  description?: string;
}

export interface LmToolEntry {
  name: string;
  displayName: string;
  toolReferenceName: string;
  modelDescription: string;
  canBeReferencedInPrompt: true;
  inputSchema: JsonSchema;
}

/** Zod 4 schema: `_def.type` names the kind ('object', 'number', 'optional', ...). */
interface ZodLike {
  description?: string;
  _def: Record<string, unknown> & { type?: string };
}

/** A zod 4 number check (`.min()`, `.max()`, `.int()`) as stored in `_zod.def`. */
interface ZodNumberCheck {
  _zod: { def: { check: string; value?: number | bigint; format?: string } };
}

const isWrapper = (s: ZodLike): boolean => s._def.type === 'optional' || s._def.type === 'default';

/** Peels optional/default: the base schema, its description, and whether callers may omit it. */
function unwrap(schema: ZodLike): { base: ZodLike; optional: boolean; description?: string } {
  let s = schema;
  let optional = false;
  let description = s.description;
  while (isWrapper(s)) {
    optional = true;
    s = s._def.innerType as ZodLike;
    description ??= s.description;
  }
  return { base: s, optional, ...(description ? { description } : {}) };
}

/**
 * Minimal zod -> JSON Schema converter for the node types tools.ts uses
 * (object/string/number/int/boolean/enum/array/optional/default). Throws on
 * anything else so a new zod type can't silently ship a wrong schema.
 */
export function toJsonSchema(schema: ZodLike): JsonSchema {
  const def = schema._def;
  switch (def.type) {
    case 'object': {
      const shape = def.shape as Record<string, ZodLike>;
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        const u = unwrap(value);
        properties[key] = toJsonSchema(u.base);
        if (u.description) properties[key].description = u.description;
        if (!u.optional) required.push(key);
      }
      return { type: 'object', properties, ...(required.length ? { required } : {}) };
    }
    case 'string':
      return { type: 'string' };
    case 'number': {
      const checks = (def.checks as ZodNumberCheck[] | undefined) ?? [];
      const defs = checks.map((c) => c._zod.def);
      const isInt = defs.some((d) => d.check === 'number_format' && d.format === 'safeint');
      const out: JsonSchema = { type: isInt ? 'integer' : 'number' };
      for (const d of defs) {
        if (d.check === 'greater_than') out.minimum = Number(d.value);
        if (d.check === 'less_than') out.maximum = Number(d.value);
      }
      return out;
    }
    case 'boolean':
      return { type: 'boolean' };
    case 'enum':
      return { type: 'string', enum: Object.values(def.entries as Record<string, string>) };
    case 'array':
      return { type: 'array', items: toJsonSchema(unwrap(def.element as ZodLike).base) };
    default:
      throw new Error(`lmManifest: unhandled zod type ${String(def.type)}`);
  }
}

const pascal = (n: string): string => n.replace(/(?:^|_)(\w)/g, (_, c: string) => c.toUpperCase());

export function lmToolEntry(name: CodeToolName): LmToolEntry {
  const t = codeToolSchemas[name];
  return {
    name: `pairs_${name}`,
    displayName: `PAiRS: ${name.replace(/_/g, ' ')}`,
    toolReferenceName: `pairs${pascal(name)}`,
    modelDescription: t.description,
    canBeReferencedInPrompt: true,
    inputSchema: toJsonSchema(t.input as unknown as ZodLike),
  };
}

/** One entry per agent tool, in tools.ts order. */
export function lmToolManifest(): LmToolEntry[] {
  return AGENT_TOOL_NAMES.map(lmToolEntry);
}
