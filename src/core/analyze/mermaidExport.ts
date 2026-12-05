/** Mermaid text for the call graph and the module map (class diagrams: classDiagram.ts). */

import type { ModuleMap } from './moduleMap';
import type { RelGraph, RelNode } from './relationGraph';

const label = (s: string): string => s.replace(/["`\n\r]/g, ' ').replace(/[<>]/g, (c) => (c === '<' ? '#lt;' : '#gt;'));

export function callGraphMermaid(graph: RelGraph): string {
  const lines = ['flowchart LR'];
  const ids = new Map<number, string>();
  const byKey = new Map<string, RelNode>([[graph.center.key, graph.center], ...graph.nodes.map((n): [string, RelNode] => [n.key, n])]);
  const id = (n: RelNode): string => {
    let v = ids.get(n.id);
    if (!v) {
      v = `n${ids.size}`;
      ids.set(n.id, v);
      lines.push(`  ${v}["${label(n.qualified ?? n.name)}"]`);
    }
    return v;
  };
  id(graph.center);
  const edges = new Set<string>();
  for (const n of graph.nodes) {
    const parent = n.parent ? byKey.get(n.parent) : undefined;
    if (!parent || !n.rel) continue;
    const [from, to] = n.side === 'in' ? [n, parent] : [parent, n];
    const a = id(from);
    const b = id(to);
    edges.add(`  ${a} ${n.fuzzy ? '-.->' : '-->'}|${n.rel}| ${b}`);
  }
  return [...lines, ...edges, `  style n0 stroke-width:3px`].join('\n');
}

export function moduleMapMermaid(map: ModuleMap): string {
  const ids = new Map(map.modules.map((m, i) => [m, `m${i}`]));
  const lines = ['flowchart LR'];
  map.clusters.forEach((c, i) => {
    lines.push(`  subgraph s${i}["Subsystem ${i + 1}"]`);
    for (const m of c.modules) lines.push(`    ${ids.get(m)}["${label(m)}"]`);
    lines.push('  end');
  });
  for (const e of map.edges) lines.push(`  ${ids.get(e.from)} --> ${ids.get(e.to)}`);
  return lines.join('\n');
}
