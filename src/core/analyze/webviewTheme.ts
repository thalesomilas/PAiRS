/**
 * The PAiRS look, shared by the webview pages (Relations and Live Changes):
 * brand colors, the toolbar, and the kind-tinted node with its kind chip.
 */

export const THEME_CSS = `
:root {
  --brand: #c026d3; --brand2: #7c3aed;
  --bg: var(--vscode-editor-background, #1e1e1e);
  --fg: var(--vscode-foreground, #cccccc);
  --muted: var(--vscode-descriptionForeground, #999999);
  --line: var(--vscode-panel-border, rgba(128,128,128,.35));
  --r-calls: #3b82f6; --r-extends: #f59e0b; --r-implements: #f59e0b; --r-uses: #14b8a6;
  --r-reads: #22c55e; --r-writes: #ef4444; --r-type: #06b6d4; --r-imports: #a78bfa;
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body { margin: 0; padding: 0; display: flex; flex-direction: column; background: var(--bg); color: var(--fg);
  font-family: var(--vscode-font-family, sans-serif); font-size: 12px; overflow: hidden; user-select: none; }

.bar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; padding: 5px 10px;
  border-bottom: 1px solid var(--line); background: color-mix(in srgb, var(--brand) 7%, var(--bg)); }
.brand { color: #fff; font-weight: 700; letter-spacing: .3px; padding: 2px 9px; border-radius: 6px;
  background: linear-gradient(135deg, var(--brand), var(--brand2)); box-shadow: 0 1px 6px color-mix(in srgb, var(--brand) 40%, transparent); }
.grp { display: inline-flex; align-items: center; gap: 2px; padding-left: 6px; margin-left: 2px; border-left: 1px solid var(--line); }
button.tb { font: inherit; color: var(--fg); background: transparent; border: 1px solid transparent; border-radius: 5px;
  padding: 1px 7px; min-width: 24px; height: 22px; cursor: pointer; position: relative; }
button.tb:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.2)); }
button.tb:disabled { opacity: .35; cursor: default; }
button.tb.on { color: #fff; background: linear-gradient(135deg, var(--brand), var(--brand2)); }
.legend { display: inline-flex; gap: 8px; margin-left: auto; color: var(--muted); flex-wrap: wrap; }
.legend span { display: inline-flex; align-items: center; gap: 4px; }
.legend i { display: inline-block; width: 16px; height: 0; border-top: 2.5px solid; border-radius: 2px; }
.legend i.dash { border-top-style: dashed; }

.node { display: flex; align-items: center; gap: 7px; padding: 0 9px 0 6px;
  border-radius: 8px; cursor: pointer; background: color-mix(in srgb, var(--k) 15%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--k) 45%, transparent); border-left: 4px solid var(--k); }
.kc { flex: none; width: 20px; height: 20px; border-radius: 5px; display: grid; place-items: center; background: var(--k); color: #fff;
  font: 700 11px var(--vscode-editor-font-family, monospace); box-shadow: inset 0 -2px 0 rgba(0,0,0,.18); }
.txt { min-width: 0; flex: 1; display: flex; flex-direction: column; line-height: 1.25; }
.nm { font: 600 12px var(--vscode-editor-font-family, monospace); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.loc { font-size: 10.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.card { max-width: 560px; text-align: center; line-height: 1.6; }
.card h2 { margin: 0 0 6px; font-size: 15px; }
.card .spark { font-size: 30px; background: linear-gradient(135deg, var(--brand), var(--brand2), #2563eb); -webkit-background-clip: text; background-clip: text; color: transparent; }
.card .tips { color: var(--muted); margin-top: 10px; }
.card kbd { border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 4px; padding: 0 5px; font-size: 11px; }
`;

/** Symbol kind → [chip letter, color], as a script literal for the pages. */
export const KIND_JS = `{
    'function': ['ƒ', '#7c3aed'], method: ['m', '#7c3aed'], macro: ['#', '#7c3aed'],
    'class': ['C', '#c2410c'], struct: ['S', '#c2410c'], impl: ['⊕', '#c2410c'],
    'interface': ['I', '#2563eb'], trait: ['T', '#2563eb'], 'enum': ['E', '#a16207'],
    field: ['F', '#0f766e'], 'var': ['v', '#0f766e'], param: ['p', '#0f766e'], 'const': ['K', '#0f766e'], 'static': ['s', '#0f766e'],
    module: ['M', '#475569']
  }`;
