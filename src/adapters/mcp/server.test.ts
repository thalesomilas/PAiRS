/**
 * Spins createMcpServer in-process against an InMemoryTransport pair (an
 * MCP Client on one end, the Server under test on the other) and drives it
 * through real MCP protocol calls — tools/list, then tools/call for
 * find_symbol and outline — against a small real fixture indexed by
 * src/test/indexProject.ts (the same real parse→extract→store pipeline the
 * CLI and VS Code adapter run). Verifies every codeToolSchemas entry is
 * exposed automatically (no hand-maintained tool list) and that the
 * find_symbol/outline results cite the fixture's real symbol.
 */

import { describe, expect, it, afterAll } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createExecutors } from '../../core/tools/executors';
import { codeToolSchemas } from '../../core/tools/tools';
import { indexProject } from '../../test/indexProject';
import { createMcpServer } from './server';

describe('mcp server', () => {
  it('exposes every codeToolSchemas tool and answers find_symbol/outline against a real fixture', async () => {
    const { store, root } = await indexProject({
      'src/greeter.ts': [
        '/** Greets someone by name. */',
        'export function greet(name: string): string {',
        "  return `Hello, ${name}!`;",
        '}',
        '',
      ].join('\n'),
    });

    try {
      const executors = createExecutors({ store, root });
      const server = createMcpServer({ executors, name: 'pairs-test', version: '0.0.0' });

      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'test-client', version: '0.0.0' }, { capabilities: {} });

      await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

      try {
        // tools/list — every codeToolSchemas entry must show up automatically,
        // with its verbatim description and a converted JSON Schema, not a
        // hand-maintained subset.
        const { tools } = await client.listTools();
        const toolNames = tools.map((t) => t.name).sort();
        expect(toolNames).toEqual(Object.keys(codeToolSchemas).sort());

        const findSymbolTool = tools.find((t) => t.name === 'find_symbol');
        expect(findSymbolTool?.description).toBe(codeToolSchemas.find_symbol.description);
        expect(findSymbolTool?.inputSchema).toBeTruthy();
        expect(findSymbolTool?.inputSchema.type).toBe('object');
        expect(findSymbolTool?.inputSchema.properties).toHaveProperty('name');

        // tools/call — find_symbol locates the fixture's real symbol.
        const findResult = await client.callTool({
          name: 'find_symbol',
          arguments: { name: 'greet' },
        });
        expect(findResult.isError).not.toBe(true);
        const findText = (findResult.content as Array<{ type: string; text: string }>)
          .map((c) => c.text)
          .join('\n');
        expect(findText).toContain('greet');
        expect(findText).toContain('src/greeter.ts');

        // tools/call — outline reflects the same file's structure.
        const outlineResult = await client.callTool({
          name: 'outline',
          arguments: { path: 'src/greeter.ts' },
        });
        expect(outlineResult.isError).not.toBe(true);
        const outlineText = (outlineResult.content as Array<{ type: string; text: string }>)
          .map((c) => c.text)
          .join('\n');
        expect(outlineText).toContain('greet');

        // tools/call — an unknown tool name is an error result, not a thrown
        // exception across the protocol boundary.
        const badResult = await client.callTool({ name: 'not_a_real_tool', arguments: {} });
        expect(badResult.isError).toBe(true);
      } finally {
        await client.close();
        await server.close();
      }
    } finally {
      store.dispose();
    }
  });
});
