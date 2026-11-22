/**
 * HTML for the "PAiRS Relations" webview view: a two-sided relation diagram
 * (callers ◀ center ▶ callees, subtypes ◀ type ▶ supertypes, …) drawn from
 * the RelGraph the extension posts. Pure core: string in, string out, no
 * vscode import, no external libraries — one inline script allowed by a
 * nonce CSP. The script only renders and sends intents back (open, focus,
 * expand, depth, …); every graph query runs in the extension.
 *
 * Look: nodes are tinted with a per-kind color (violet functions, orange
 * classes, blue interfaces, teal values) mixed into the editor background,
 * connectors are colored by relation (calls blue, extends amber, reads green,
 * writes red, …) and the center carries the PAiRS fuchsia. Mixing into the
 * theme background keeps text in the theme's own foreground, so it reads on
 * light, dark and high-contrast themes alike.
 */

function attr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

const STYLE = String.raw`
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
body { margin: 0; display: flex; flex-direction: column; background: var(--bg); color: var(--fg);
  font-family: var(--vscode-font-family, sans-serif); font-size: 12px; overflow: hidden; user-select: none; }

#bar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; padding: 5px 10px;
  border-bottom: 1px solid var(--line); background: color-mix(in srgb, var(--brand) 7%, var(--bg)); }
.brand { color: #fff; font-weight: 700; letter-spacing: .3px; padding: 2px 9px; border-radius: 6px;
  background: linear-gradient(135deg, var(--brand), var(--brand2)); box-shadow: 0 1px 6px color-mix(in srgb, var(--brand) 40%, transparent); }
.grp { display: inline-flex; align-items: center; gap: 2px; padding-left: 6px; margin-left: 2px; border-left: 1px solid var(--line); }
.lbl { color: var(--muted); margin: 0 3px; }
button.tb { font: inherit; color: var(--fg); background: transparent; border: 1px solid transparent; border-radius: 5px;
  padding: 1px 7px; min-width: 24px; height: 22px; cursor: pointer; position: relative; }
button.tb:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.2)); }
button.tb:disabled { opacity: .35; cursor: default; }
button.tb.on { color: #fff; background: linear-gradient(135deg, var(--brand), var(--brand2)); }
button.tb:focus-visible, .node:focus-visible, .pill:focus-visible, .choice:focus-visible, .tog:focus-visible, #wrap:focus-visible { outline: 2px solid var(--vscode-focusBorder, #4fc1ff); outline-offset: 1px; }
button.tb.stale::after { content: ''; position: absolute; top: 2px; right: 2px; width: 7px; height: 7px; border-radius: 50%;
  background: var(--brand); box-shadow: 0 0 0 2px var(--bg); animation: blink 1.4s ease-in-out infinite; }
#depthv { min-width: 14px; text-align: center; font-weight: 700; }
.legend { display: inline-flex; gap: 8px; margin-left: auto; color: var(--muted); flex-wrap: wrap; }
.legend span { display: inline-flex; align-items: center; gap: 4px; }
.legend i { display: inline-block; width: 16px; height: 0; border-top: 2.5px solid; border-radius: 2px; }
.legend i.dash { border-top-style: dashed; }
#busy { width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--brand) 30%, transparent);
  border-top-color: var(--brand); animation: spin .7s linear infinite; visibility: hidden; }
body.busy #busy { visibility: visible; }

#wrap { flex: 1; position: relative; overflow: auto; cursor: grab; display: flex; }
#wrap.drag { cursor: grabbing; }
/* auto margins center a small diagram yet keep a large one fully scrollable */
#sizer { position: relative; flex: none; margin: auto; }
#stage { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
svg#edges { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
.edge { fill: none; stroke-width: 1.7; opacity: .7; transition: opacity .15s, stroke-width .15s; }
.edge.implements { stroke-dasharray: 6 3; }
.edge.fuzzy { stroke-dasharray: 2 3; opacity: .45; }
#stage.hl .edge { opacity: .14; }
#stage.hl .edge.on { opacity: 1; stroke-width: 2.6; stroke-dasharray: 7 4; animation: flow .7s linear infinite; }
#stage.hl .node:not(.on), #stage.hl .pill { opacity: .42; }

.hdr { position: absolute; display: flex; align-items: center; gap: 6px; height: 22px; padding: 0 9px; border-radius: 11px;
  font-weight: 700; color: #fff; background: var(--h); white-space: nowrap; box-shadow: 0 1px 6px color-mix(in srgb, var(--h) 40%, transparent); }
.hdr b { background: rgba(255,255,255,.25); border-radius: 8px; padding: 0 6px; font-size: 11px; }
.hdr.none { color: var(--muted); background: transparent; border: 1px dashed var(--line); box-shadow: none; font-weight: 400; }

.node { position: absolute; width: 200px; height: 40px; display: flex; align-items: center; gap: 7px; padding: 0 9px 0 6px;
  border-radius: 8px; cursor: pointer; background: color-mix(in srgb, var(--k) 15%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--k) 45%, transparent); border-left: 4px solid var(--k);
  transition: transform .12s ease, background .12s ease, box-shadow .12s ease, opacity .15s; }
#stage.anim .node, #stage.anim .pill, .node.new, .pill.new { animation: pop .28s ease-out both; animation-delay: calc(var(--d, 0) * 45ms); }
.node:hover { background: color-mix(in srgb, var(--k) 27%, var(--bg)); transform: translateY(-1px);
  box-shadow: 0 5px 16px color-mix(in srgb, var(--k) 35%, transparent); }
.node.sel { box-shadow: 0 0 0 2px var(--vscode-focusBorder, #4fc1ff); }
.node.fuzzy { border-style: dashed; opacity: .8; }
.node.fuzzy .nm::after { content: ' ?'; color: var(--muted); }
.node.rec { border-style: dashed; }
.node.test { opacity: .72; }
.node.test .loc::before { content: "test · "; color: var(--r-reads); }
.kc { flex: none; width: 20px; height: 20px; border-radius: 5px; display: grid; place-items: center; background: var(--k); color: #fff;
  font: 700 11px var(--vscode-editor-font-family, monospace); box-shadow: inset 0 -2px 0 rgba(0,0,0,.18); }
.txt { min-width: 0; flex: 1; display: flex; flex-direction: column; line-height: 1.25; }
.nm { font: 600 12px var(--vscode-editor-font-family, monospace); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.loc { font-size: 10.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cnt { flex: none; font-size: 10px; color: var(--muted); border: 1px solid var(--line); border-radius: 8px; padding: 0 5px; }
.center { width: 250px; height: 60px; border: 2px solid var(--brand); border-radius: 12px; padding-left: 10px;
  background: linear-gradient(135deg, color-mix(in srgb, var(--brand) 24%, var(--bg)), color-mix(in srgb, var(--k) 22%, var(--bg)));
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--brand) 16%, transparent), 0 8px 26px color-mix(in srgb, var(--brand) 28%, transparent); }
#stage.anim .center { animation: pop .3s ease-out both, glow 2.2s ease-in-out .3s 2; }
.center:hover { transform: none; }
.center .kc { width: 26px; height: 26px; font-size: 13px; border-radius: 7px; }
.center .nm { font-size: 13.5px; }
.kind { font-size: 10px; text-transform: uppercase; letter-spacing: .6px; color: var(--muted); }
.tog { flex: none; height: 18px; min-width: 22px; padding: 0 6px; border: 0; border-radius: 9px;
  font: 700 10.5px var(--vscode-font-family, sans-serif); color: #fff; background: var(--k); cursor: pointer;
  box-shadow: 0 1px 4px color-mix(in srgb, var(--k) 45%, transparent); }
.tog:hover { filter: brightness(1.2); }
.rec .tog { background: var(--muted); cursor: default; }
.pill { position: absolute; width: 200px; height: 26px; display: flex; align-items: center; justify-content: center; gap: 5px;
  border: 1px dashed var(--line); border-radius: 13px; color: var(--muted); cursor: pointer; }
.pill:hover { color: var(--fg); border-color: var(--brand); background: color-mix(in srgb, var(--brand) 10%, var(--bg)); }

#msg { position: absolute; inset: 0; display: none; place-items: center; padding: 24px; }
#msg.show { display: grid; }
.card { max-width: 560px; text-align: center; line-height: 1.6; }
.card h2 { margin: 0 0 6px; font-size: 15px; }
.card .spark { font-size: 30px; background: linear-gradient(135deg, var(--brand), var(--brand2), #2563eb); -webkit-background-clip: text; background-clip: text; color: transparent; }
.card .tips { color: var(--muted); margin-top: 10px; }
.card kbd { border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 4px; padding: 0 5px; font-size: 11px; }
.choices { display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; margin-top: 10px; }
.choice { display: inline-flex; align-items: center; gap: 6px; padding: 4px 9px 4px 5px; border-radius: 8px; cursor: pointer;
  background: color-mix(in srgb, var(--k) 15%, var(--bg)); border: 1px solid color-mix(in srgb, var(--k) 45%, transparent); }
.choice:hover { background: color-mix(in srgb, var(--k) 28%, var(--bg)); }
.choice .kc { width: 18px; height: 18px; font-size: 10px; }

body.vscode-high-contrast .node, body.vscode-high-contrast .choice { background: var(--bg); border-color: var(--vscode-contrastBorder, #fff); }
body.vscode-high-contrast .center { background: var(--bg); }

@keyframes pop { from { opacity: 0; translate: var(--dx, 0) 0; } }
@keyframes glow { 50% { box-shadow: 0 0 0 7px color-mix(in srgb, var(--brand) 22%, transparent), 0 8px 30px color-mix(in srgb, var(--brand) 40%, transparent); } }
@keyframes flow { to { stroke-dashoffset: -11; } }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes blink { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
`;

// Plain ES5-ish script (no template literals: this file is itself a template).
const SCRIPT = String.raw`
(function () {
  var vscode = acquireVsCodeApi();
  var W = 200, H = 40, CW = 250, CH = 60, GAP = 64, ROW = 50, PILL = 26, PADX = 30, PADY = 46;
  var KIND = {
    'function': ['ƒ', '#7c3aed'], method: ['m', '#7c3aed'], macro: ['#', '#7c3aed'],
    'class': ['C', '#c2410c'], struct: ['S', '#c2410c'], impl: ['⊕', '#c2410c'],
    'interface': ['I', '#2563eb'], trait: ['T', '#2563eb'], 'enum': ['E', '#a16207'],
    field: ['F', '#0f766e'], 'var': ['v', '#0f766e'], param: ['p', '#0f766e'], 'const': ['K', '#0f766e'], 'static': ['s', '#0f766e'],
    module: ['M', '#475569']
  };
  var REL = { calls: 'calls', 'extends': 'extends', 'implements': 'implements', uses: 'uses', reads: 'reads', writes: 'writes', type: 'type', imports: 'imports' };
  var SIDE_COLOR = { 'in': '#2563eb', out: '#7c3aed' };

  var G = null, kids = {}, byKey = {}, open = {}, pos = {}, sel = null, zoom = 1, fresh = {};
  var $ = function (id) { return document.getElementById(id); };
  var wrap = $('wrap'), sizer = $('sizer'), stage = $('stage'), msg = $('msg');

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function kindOf(k) { return KIND[k] || KIND.module; }
  function baseName(f) { var i = f.lastIndexOf('/'); return i < 0 ? f : f.slice(i + 1); }
  function post(m) { vscode.postMessage(m); }
  function kidKey(parent, side) { return parent + '|' + side; }

  // ---- model ---------------------------------------------------------------
  function index() {
    kids = {}; byKey = {};
    byKey.c = G.center;
    G.nodes.forEach(function (n) { byKey[n.key] = n; var k = kidKey(n.parent, n.side); (kids[k] = kids[k] || []).push(n); });
  }
  function childrenOf(n, side) { return kids[kidKey(n.key, side)] || []; }
  function hiddenOf(n, side) { return n.key === 'c' ? (side === 'in' ? G.inHidden : G.outHidden) || 0 : n.hidden || 0; }
  function isOpen(n, side) { return n.key === 'c' || open[n.key] !== false && childrenOf(n, side).length > 0; }
  function pathIds(n) { var ids = []; for (var x = n; x; x = x.parent ? byKey[x.parent] : null) ids.unshift(x.id); return ids; }

  // ---- layout --------------------------------------------------------------
  var items, pills, maxD;
  function place(n, side, depth, top) {
    var r = top;
    if (isOpen(n, side)) {
      childrenOf(n, side).forEach(function (c) { r += place(c, side, depth + 1, r); });
      var h = hiddenOf(n, side);
      if (h > 0) { pills.push({ parent: n, side: side, depth: depth + 1, row: r, hidden: h }); r += 1; }
    }
    var used = Math.max(1, r - top);
    if (n.key !== 'c') { items.push({ n: n, side: side, depth: depth, row: top + (used - 1) / 2 }); maxD[side] = Math.max(maxD[side], depth); }
    return used;
  }
  function layout() {
    items = []; pills = []; maxD = { 'in': 0, out: 0 };
    var l = place(G.center, 'in', 0, 0), li = items.length, lp = pills.length;
    var r = place(G.center, 'out', 0, 0);
    if (!childrenOf(G.center, 'in').length && !G.inHidden) l = 1;
    if (!childrenOf(G.center, 'out').length && !G.outHidden) r = 1;
    var total = Math.max(l, r, 1);
    var offL = (total - l) / 2, offR = (total - r) / 2;
    items.forEach(function (it, i) { it.row += i < li ? offL : offR; });
    pills.forEach(function (p, i) { p.row += i < lp ? offL : offR; });
    var dl = Math.max(1, maxD['in']);
    var cx = PADX + 16 + dl * (W + GAP);
    var colX = function (side, d) { return side === 'in' ? cx - d * (W + GAP) : cx + CW + GAP + (d - 1) * (W + GAP); };
    pos = {};
    var crow = (total - 1) / 2;
    pos.c = { x: cx, y: PADY + crow * ROW + H / 2 - CH / 2, w: CW, h: CH };
    items.forEach(function (it) { pos[it.n.key] = { x: colX(it.side, it.depth), y: PADY + it.row * ROW, w: W, h: H, side: it.side }; });
    pills.forEach(function (p) { p.x = colX(p.side, p.depth); p.y = PADY + p.row * ROW + (H - PILL) / 2; });
    var dr = Math.max(1, maxD.out);
    return { w: cx + CW + GAP + dr * (W + GAP) + PADX - GAP + 16, h: PADY + total * ROW + 24, colX: colX, cx: cx };
  }

  // ---- render --------------------------------------------------------------
  function curve(x1, y1, x2, y2) { var m = (x1 + x2) / 2; return 'M' + x1 + ' ' + y1 + ' C' + m + ' ' + y1 + ' ' + m + ' ' + y2 + ' ' + x2 + ' ' + y2; }
  function nodeHtml(n, side, depth) {
    var k = kindOf(n.kind), p = pos[n.key], center = n.key === 'c';
    var mod = n.kind === 'module', dir = n.file.lastIndexOf('/') > 0 ? n.file.slice(0, n.file.lastIndexOf('/')) : '.';
    var name = mod ? baseName(n.name) : n.qualified && n.qualified.length <= (center ? 42 : 30) ? n.qualified : n.name;
    var cls = 'node ' + (center ? 'center' : side) + (n.fuzzy ? ' fuzzy' : '') + (n.test ? ' test' : '') + (n.recursive ? ' rec' : '') + (sel === n.key ? ' sel' : '') + (fresh[n.key] ? ' new' : '');
    var tip = (n.qualified || n.name) + '  [' + n.kind + ']\n' + n.file + ':' + n.line;
    if (n.rel && !center) tip += '\n' + (side === 'in' ? n.rel + ' → ' + byKey[n.parent].name : byKey[n.parent].name + ' ' + n.rel + ' →') + (n.site ? '  @ ' + n.site.file + ':' + n.site.line : '');
    if (n.sites > 1) tip += '\n' + n.sites + ' reference sites';
    if (n.fuzzy) tip += '\nfuzzy: name-only match, may be wrong';
    if (n.test) tip += '\nonly referenced from test code';
    if (n.recursive) tip += '\nalready on this path (recursion / cycle)';
    tip += center ? '\nClick: go to declaration' : '\nClick: ' + (side === 'in' && n.site ? 'go to the reference' : 'go to declaration') + ' · Double-click: center here';
    var dx = center ? '0' : side === 'in' ? '18px' : '-18px';
    var h = '<div class="' + cls + '" data-key="' + esc(n.key) + '" tabindex="0" role="button" title="' + esc(tip) + '" style="left:' + p.x + 'px;top:' + p.y + 'px;--k:' + k[1] + ';--d:' + depth + ';--dx:' + dx + '">';
    h += '<span class="kc">' + esc(k[0]) + '</span><span class="txt">';
    if (center) h += '<span class="kind">' + esc(n.kind) + '</span>';
    h += '<span class="nm">' + esc(name) + '</span><span class="loc">' + esc(mod && !center ? dir : center ? n.file + ':' + n.line : baseName(n.file) + ':' + n.line) + '</span></span>';
    if (n.sites > 1) h += '<span class="cnt" title="reference sites">×' + n.sites + '</span>';
    if (!center) {
      var has = childrenOf(n, side).length > 0;
      if (n.recursive) h += '<button class="tog" tabindex="-1" title="recursion: already on this path">↻</button>';
      else if (has) h += '<button class="tog" data-tog="' + esc(n.key) + '" tabindex="-1" title="' + (isOpen(n, side) ? 'Collapse' : 'Expand') + '">' + (isOpen(n, side) ? '−' : '+' + childrenOf(n, side).length) + '</button>';
      else if (n.more > 0) h += '<button class="tog" data-tog="' + esc(n.key) + '" tabindex="-1" title="Expand ' + n.more + ' more">+' + n.more + '</button>';
    }
    return h + '</div>';
  }
  function render(scrollToCenter) {
    msg.className = '';
    stage.classList.toggle('anim', !!scrollToCenter);
    var L = layout(), svg = '', html = '';
    var markers = Object.keys(REL).map(function (r) {
      return '<marker id="m-' + r + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" style="fill:var(--r-' + r + ')"/></marker>';
    }).join('');
    var used = {};
    items.forEach(function (it) {
      var n = it.n, a = pos[n.key], b = pos[n.parent], rel = REL[n.rel] ? n.rel : 'uses';
      used[rel] = 1;
      var y1 = a.y + a.h / 2, y2 = b.y + b.h / 2;
      var d = it.side === 'in' ? curve(a.x + a.w, y1, b.x - 2, y2) : curve(b.x + b.w, y2, a.x - 2, y1);
      svg += '<path id="e-' + esc(n.key) + '" class="edge ' + rel + (n.fuzzy ? ' fuzzy' : '') + '" d="' + d + '" style="stroke:var(--r-' + rel + ')" marker-end="url(#m-' + rel + ')"/>';
    });
    pills.forEach(function (p) {
      var b = pos[p.parent.key], y = p.y + PILL / 2, yb = b.y + b.h / 2;
      var d = p.side === 'in' ? curve(p.x + W, y, b.x - 2, yb) : curve(b.x + b.w, yb, p.x - 2, y);
      svg += '<path class="edge fuzzy" d="' + d + '" style="stroke:var(--muted)"/>';
    });
    html += nodeHtml(G.center, 'center', 0);
    items.forEach(function (it) { html += nodeHtml(it.n, it.side, it.depth); });
    pills.forEach(function (p, i) {
      html += '<div class="pill' + (fresh[p.parent.key] ? ' new' : '') + '" tabindex="0" role="button" data-pill="' + i + '" style="left:' + p.x + 'px;top:' + p.y + 'px;--d:' + p.depth + '" title="Show all">+' + p.hidden + ' more…</div>';
    });
    // Column headers over the first level on each side.
    var hy = 12;
    [['in', G.inTitle, G.inCount], ['out', G.outTitle, G.outCount]].forEach(function (s) {
      var side = s[0], x = L.colX(side, 1), none = !s[2];
      var label = side === 'in' ? '◀ ' + esc(s[1]) : esc(s[1]) + ' ▶';
      html += '<div class="hdr' + (none ? ' none' : '') + '" style="left:' + x + 'px;top:' + hy + 'px;--h:' + SIDE_COLOR[side] + '">' + (none ? (side === 'in' ? '◀ no ' : 'no ') + esc(s[1].toLowerCase()) + (side === 'in' ? '' : ' ▶') : label + ' <b>' + s[2] + '</b>') + '</div>';
    });
    stage.innerHTML = '<svg id="edges" width="' + L.w + '" height="' + L.h + '"><defs>' + markers + '</defs>' + svg + '</svg>' + html;
    stage.style.width = L.w + 'px'; stage.style.height = L.h + 'px';
    applyZoom();
    legend(used);
    if (scrollToCenter) {
      var c = pos.c;
      wrap.scrollLeft = Math.max(0, (c.x + c.w / 2) * zoom - wrap.clientWidth / 2);
      wrap.scrollTop = Math.max(0, (c.y + c.h / 2) * zoom - wrap.clientHeight / 2);
    }
  }
  function applyZoom() {
    stage.style.transform = 'scale(' + zoom + ')';
    sizer.style.width = parseFloat(stage.style.width || '0') * zoom + 'px';
    sizer.style.height = parseFloat(stage.style.height || '0') * zoom + 'px';
    $('zoomv').textContent = Math.round(zoom * 100) + '%';
  }
  function legend(used) {
    var names = { calls: 'calls', 'extends': 'extends', 'implements': 'implements', uses: 'uses', reads: 'reads', writes: 'writes', type: 'type', imports: 'imports' };
    $('legend').innerHTML = Object.keys(names).filter(function (r) { return used[r]; }).map(function (r) {
      return '<span><i class="' + (r === 'implements' ? 'dash' : '') + '" style="border-color:var(--r-' + r + ')"></i>' + names[r] + '</span>';
    }).join('');
  }
  function message(html) { stage.innerHTML = ''; sizer.style.width = '0'; sizer.style.height = '0'; msg.innerHTML = '<div class="card">' + html + '</div>'; msg.className = 'show'; $('legend').innerHTML = ''; }
  function welcome(text) {
    message('<div class="spark">✦</div><h2>' + esc(text || 'Click a function, type or variable in the editor') + '</h2>' +
      '<div>PAiRS draws who depends on it on the left and what it depends on on the right.</div>' +
      '<div class="tips">Click a box to jump there · double-click to center on it · <kbd>+</kbd> expands a level · <kbd>Alt</kbd>+<kbd>←</kbd> goes back · <kbd>Ctrl</kbd>+wheel zooms · drag to pan</div>');
  }

  // ---- highlight the path to the center -------------------------------------
  function highlight(key) {
    stage.classList.toggle('hl', !!key);
    stage.querySelectorAll('.on').forEach(function (e) { e.classList.remove('on'); });
    if (!key) return;
    for (var n = byKey[key]; n; n = n.parent ? byKey[n.parent] : null) {
      var el = stage.querySelector('.node[data-key="' + CSS.escape(n.key) + '"]'); if (el) el.classList.add('on');
      var e = document.getElementById('e-' + n.key); if (e) e.classList.add('on');
    }
  }

  // ---- intents -------------------------------------------------------------
  function openNode(n, alt) {
    sel = n.key;
    stage.querySelectorAll('.node.sel').forEach(function (e) { e.classList.remove('sel'); });
    var el = stage.querySelector('.node[data-key="' + CSS.escape(n.key) + '"]'); if (el) el.classList.add('sel');
    if (n.side === 'in' && n.site && !alt) post({ type: 'open', file: n.site.file, line: n.site.line, name: byKey[n.parent].name });
    else post({ type: 'open', file: n.file, line: n.line, name: n.name });
  }
  function toggle(n) {
    if (n.recursive) return;
    var side = n.side;
    if (childrenOf(n, side).length > 0) {
      open[n.key] = !isOpen(n, side);
      fresh = {}; if (open[n.key]) G.nodes.forEach(function (x) { for (var p = x.parent; p; p = byKey[p] && byKey[p].parent) if (p === n.key) { fresh[x.key] = 1; break; } });
      render(false); fresh = {}; return;
    }
    if (n.more > 0) expand(n, false);
  }
  function expand(n, all) {
    document.body.classList.add('busy');
    post({ type: 'expand', all: !!all, node: { key: n.key, id: n.id, kind: n.kind, file: n.file, side: n.side, depth: n.depth, path: pathIds(n) } });
  }

  stage.addEventListener('click', function (ev) {
    var t = ev.target;
    var tog = t.closest('[data-tog]');
    if (tog) { ev.stopPropagation(); toggle(byKey[tog.getAttribute('data-tog')]); return; }
    var pill = t.closest('.pill');
    if (pill) { var p = pills[+pill.getAttribute('data-pill')]; if (p.parent.key === 'c') post({ type: 'all', side: p.side }); else expand(p.parent, true); return; }
    var node = t.closest('.node');
    if (node) openNode(byKey[node.getAttribute('data-key')], ev.altKey);
  });
  stage.addEventListener('dblclick', function (ev) {
    var node = ev.target.closest('.node');
    if (!node || ev.target.closest('[data-tog]')) return;
    var n = byKey[node.getAttribute('data-key')];
    if (n.key !== 'c') post({ type: 'focus', id: n.id });
  });
  stage.addEventListener('mouseover', function (ev) { var node = ev.target.closest('.node'); highlight(node && node.getAttribute('data-key') !== 'c' ? node.getAttribute('data-key') : null); });
  stage.addEventListener('mouseleave', function () { highlight(null); });
  stage.addEventListener('focusin', function (ev) { var node = ev.target.closest('.node'); if (node) highlight(node.getAttribute('data-key') === 'c' ? null : node.getAttribute('data-key')); });
  stage.addEventListener('keydown', function (ev) {
    var node = ev.target.closest('.node'), pill = ev.target.closest('.pill');
    if (pill && (ev.key === 'Enter' || ev.key === ' ')) { pill.click(); ev.preventDefault(); return; }
    if (!node) return;
    var n = byKey[node.getAttribute('data-key')];
    if (ev.key === 'Enter' && (ev.shiftKey || ev.ctrlKey)) { if (n.key !== 'c') post({ type: 'focus', id: n.id }); ev.preventDefault(); }
    else if (ev.key === 'Enter' || ev.key === ' ') { openNode(n, ev.altKey); ev.preventDefault(); }
    else if ((ev.key === '+' || ev.key === '=' || ev.key === '-') && n.key !== 'c') {
      var openNow = isOpen(n, n.side) && childrenOf(n, n.side).length > 0;
      if ((ev.key === '-') === openNow) toggle(n);
      ev.preventDefault();
    }
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.altKey && ev.key === 'ArrowLeft') { post({ type: 'back' }); ev.preventDefault(); }
    if (ev.altKey && ev.key === 'ArrowRight') { post({ type: 'fwd' }); ev.preventDefault(); }
  });
  msg.addEventListener('click', function (ev) { var c = ev.target.closest('.choice'); if (c) post({ type: 'focus', id: +c.getAttribute('data-id') }); });
  msg.addEventListener('keydown', function (ev) { var c = ev.target.closest('.choice'); if (c && (ev.key === 'Enter' || ev.key === ' ')) { c.click(); ev.preventDefault(); } });

  // Pan by dragging the background, zoom with Ctrl+wheel.
  var drag = null;
  wrap.addEventListener('mousedown', function (ev) {
    if (ev.button !== 0 || ev.target.closest('.node,.pill,.tog,.choice')) return;
    drag = { x: ev.clientX, y: ev.clientY, l: wrap.scrollLeft, t: wrap.scrollTop }; wrap.classList.add('drag');
  });
  window.addEventListener('mousemove', function (ev) { if (drag) { wrap.scrollLeft = drag.l - (ev.clientX - drag.x); wrap.scrollTop = drag.t - (ev.clientY - drag.y); } });
  window.addEventListener('mouseup', function () { drag = null; wrap.classList.remove('drag'); });
  function setZoom(z, cx, cy) {
    z = Math.min(2, Math.max(0.35, z));
    var r = wrap.getBoundingClientRect();
    var px = cx === undefined ? wrap.clientWidth / 2 : cx - r.left, py = cy === undefined ? wrap.clientHeight / 2 : cy - r.top;
    var sx = (wrap.scrollLeft + px) / zoom, sy = (wrap.scrollTop + py) / zoom;
    zoom = z; applyZoom();
    wrap.scrollLeft = sx * zoom - px; wrap.scrollTop = sy * zoom - py;
  }
  wrap.addEventListener('wheel', function (ev) { if (!ev.ctrlKey || !G) return; ev.preventDefault(); setZoom(zoom * (ev.deltaY < 0 ? 1.1 : 1 / 1.1), ev.clientX, ev.clientY); }, { passive: false });

  // Toolbar.
  $('back').onclick = function () { post({ type: 'back' }); };
  $('fwd').onclick = function () { post({ type: 'fwd' }); };
  $('follow').onclick = function () { post({ type: 'follow', on: !$('follow').classList.contains('on') }); };
  $('dminus').onclick = function () { post({ type: 'depth', delta: -1 }); };
  $('dplus').onclick = function () { post({ type: 'depth', delta: 1 }); };
  $('fuzzy').onclick = function () { post({ type: 'fuzzy', on: !$('fuzzy').classList.contains('on') }); };
  $('refresh').onclick = function () { post({ type: 'refresh' }); };
  $('zminus').onclick = function () { setZoom(zoom / 1.15); };
  $('zplus').onclick = function () { setZoom(zoom * 1.15); };
  $('zoomv').onclick = function () {
    if (!G) return;
    var w = parseFloat(stage.style.width), h = parseFloat(stage.style.height);
    var fit = Math.min(wrap.clientWidth / w, wrap.clientHeight / h);
    setZoom(zoom === 1 ? Math.min(1, fit) : 1); wrap.scrollLeft = 0; wrap.scrollTop = 0;
  };

  function prefs(m) {
    $('back').disabled = !m.canBack; $('fwd').disabled = !m.canFwd;
    $('follow').classList.toggle('on', !!m.follow); $('follow').setAttribute('aria-pressed', m.follow ? 'true' : 'false'); $('follow').title = m.follow ? 'Following the editor cursor (click to pin the current diagram)' : 'Pinned (click to follow the editor cursor again)';
    $('follow').textContent = m.follow ? '◉ Follow' : '◎ Pinned';
    $('depthv').textContent = m.depth; $('dminus').disabled = m.depth <= 1; $('dplus').disabled = m.depth >= 6;
    $('fuzzy').classList.toggle('on', !!m.fuzzy); $('fuzzy').setAttribute('aria-pressed', m.fuzzy ? 'true' : 'false');
    $('refresh').classList.remove('stale');
  }

  window.addEventListener('message', function (ev) {
    var m = ev.data || {};
    if (m.type === 'prefs') { prefs(m); return; }
    if (m.type === 'stale') { $('refresh').classList.add('stale'); $('refresh').title = 'The index changed: refresh this diagram'; return; }
    if (m.type === 'busy') { document.body.classList.toggle('busy', !!m.on); return; }
    document.body.classList.remove('busy');
    if (m.type === 'graph') {
      var same = G && G.center.id === m.graph.center.id;
      G = m.graph; index(); if (!same) { open = {}; sel = null; }
      render(!same);
    } else if (m.type === 'expanded' && G) {
      // A late reply for a graph that is no longer shown must not be grafted onto this one.
      if (m.center !== undefined && m.center !== G.center.id) return;
      var parent = byKey[m.key]; if (!parent) return;
      // Replace that subtree (for the center: that side) with the fresh one.
      G.nodes = G.nodes.filter(function (n) {
        if (m.key === 'c') return n.side !== m.side;
        for (var p = n.parent; p; p = byKey[p] && byKey[p].parent) { if (p === m.key) return false; }
        return true;
      });
      if (m.key === 'c') { if (m.side === 'in') G.inHidden = m.hidden.c || 0; else G.outHidden = m.hidden.c || 0; }
      else { parent.more = undefined; parent.hidden = m.hidden[m.key] || undefined; }
      fresh = {}; m.nodes.forEach(function (n) { fresh[n.key] = 1; });
      m.nodes.forEach(function (n) { if (m.hidden[n.key]) n.hidden = m.hidden[n.key]; });
      G.nodes = G.nodes.concat(m.nodes); open[m.key] = true; index(); render(false); fresh = {};
    } else if (m.type === 'choices') {
      message('<div class="spark">✦</div><h2>' + esc(m.word) + ' matches ' + m.total + ' symbols</h2><div>Pick one to draw its relations:</div><div class="choices">' +
        m.candidates.map(function (c) { var k = kindOf(c.kind); return '<span class="choice" tabindex="0" role="button" data-id="' + c.id + '" style="--k:' + k[1] + '" title="' + esc(c.file + ':' + c.line) + '"><span class="kc">' + esc(k[0]) + '</span>' + esc(c.qualified || c.name) + ' <span class="loc">' + esc(baseName(c.file)) + ':' + c.line + '</span></span>'; }).join('') +
        '</div>');
      G = null;
    } else if (m.type === 'empty') { G = null; welcome(m.text); }
  });
  welcome();
  post({ type: 'ready' });
})();
`;

export function relationsHtml(nonce: string, cspSource: string): string {
  const csp = `default-src 'none'; style-src ${attr(cspSource)} 'unsafe-inline'; script-src 'nonce-${attr(nonce)}'; font-src ${attr(cspSource)}; img-src ${attr(cspSource)} data:;`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>PAiRS Relations</title>
<style>${STYLE}</style>
</head>
<body>
<div id="bar">
  <span class="brand">✦ PAiRS</span>
  <span class="grp">
    <button class="tb" id="back" title="Back (Alt+←)" aria-label="Back" disabled>‹</button>
    <button class="tb" id="fwd" title="Forward (Alt+→)" aria-label="Forward" disabled>›</button>
    <button class="tb on" id="follow" title="Following the editor cursor" aria-pressed="true">◉ Follow</button>
  </span>
  <span class="grp"><span class="lbl" id="depthlbl">depth</span>
    <button class="tb" id="dminus" title="Fewer levels" aria-label="Fewer levels">−</button><span id="depthv" role="status" aria-labelledby="depthlbl">2</span><button class="tb" id="dplus" title="More levels" aria-label="More levels">+</button>
  </span>
  <span class="grp">
    <button class="tb" id="fuzzy" title="Also show name-only (fuzzy) matches, drawn dashed with ?" aria-label="Include fuzzy matches" aria-pressed="false">≈ fuzzy</button>
    <button class="tb" id="refresh" title="Refresh" aria-label="Refresh diagram">⟳</button>
    <span id="busy" aria-hidden="true"></span>
  </span>
  <span class="grp">
    <button class="tb" id="zminus" title="Zoom out (Ctrl+wheel)" aria-label="Zoom out">−</button><button class="tb" id="zoomv" title="Fit / 100%" aria-label="Fit to view or 100% zoom">100%</button><button class="tb" id="zplus" title="Zoom in (Ctrl+wheel)" aria-label="Zoom in">+</button>
  </span>
  <span class="legend" id="legend"></span>
</div>
<div id="wrap"><div id="sizer"><div id="stage"></div></div><div id="msg" aria-live="polite"></div></div>
<script nonce="${attr(nonce)}">${SCRIPT}</script>
</body>
</html>`;
}
