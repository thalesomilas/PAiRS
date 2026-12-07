/**
 * The Live Changes stage: a self-contained webview page that plays
 * {@link PlayScene}s as animated beats. It only renders; all wording and
 * layout come from the host. Text is set through the DOM, never as HTML.
 */

import { KIND_JS, THEME_CSS } from '../analyze/webviewTheme';
import { BOX, MAX_BOXES } from './stage';

const PAD = 14; // room around a box for its glow

const STYLE = THEME_CSS + `
footer.bar { border-bottom: 0; border-top: 1px solid var(--line); }
#mode { font-weight: 700; padding-left: 4px; }
#files { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
#waiting { color: var(--brand); }
button.tb:focus-visible, .box:focus-visible .node { outline: 2px solid var(--vscode-focusBorder, #4fc1ff); outline-offset: 1px; }
.box:focus-visible { outline: none; }
button.tb#rec.on { background: #c0392b; }
button.tb { white-space: nowrap; }
.grp { flex-wrap: wrap; }
select { font: inherit; color: var(--fg); background: var(--vscode-dropdown-background, transparent); border: 1px solid var(--line); border-radius: 5px; height: 22px; }
#summary { flex: none; max-height: clamp(70px, 24%, 260px); overflow: auto; padding: 6px 14px 8px; border-bottom: 1px solid var(--line); }
#summary[hidden], select[hidden], button.tb[hidden] { display: none; }
#summary h3 { margin: 2px 0 4px; font-size: 12px; color: #b45309; }
#summary h3.files { color: var(--muted); margin-top: 8px; }
#summary .item .fl { margin-left: auto; font-size: 11px; }
#session { color: #fff; background: var(--brand); border-radius: 9px; padding: 0 9px; font-weight: 600; white-space: nowrap; }
#session.done { background: #15803d; }
#session[hidden] { display: none; }
#more { position: absolute; right: 12px; bottom: 8px; padding: 1px 9px; border-radius: 10px; border: 1px solid var(--line); background: var(--bg); color: var(--muted); font-weight: 600; }
#more[hidden] { display: none; }
#summary h3.calm { color: #15803d; }
#summary summary { cursor: pointer; color: var(--muted); padding: 2px 0; }
#summary .item { display: flex; gap: 7px; align-items: baseline; width: 100%; text-align: left; font: inherit; color: var(--fg); background: none; border: 0; border-left: 3px solid transparent; padding: 2px 8px; border-radius: 4px; cursor: pointer; }
#summary .item:hover { background: color-mix(in srgb, var(--brand) 12%, transparent); }
#summary .item.on { border-left-color: var(--brand); background: color-mix(in srgb, var(--brand) 18%, transparent); }
#summary .item b { font-weight: 600; }
#summary .item span { color: var(--muted); }
#summary .item .src { flex: none; color: #fff; background: var(--s); border-radius: 8px; padding: 0 6px; font-size: 10px; font-weight: 700; }
#summary .where { display: flex; flex-wrap: wrap; gap: 4px; padding: 2px 0 5px; }
#summary .mod { font: inherit; color: var(--fg); background: none; border: 1px solid var(--line); border-radius: 11px; padding: 0 9px; cursor: pointer; }
#summary .mod:hover { border-color: var(--brand); }
#summary .mod span { color: var(--muted); }
#summary .mod em { color: #b45309; font-style: normal; font-weight: 700; }
#scope { max-width: 220px; }
#summary .note { color: var(--muted); font-style: italic; padding-top: 3px; }
.split { flex: none; height: 5px; margin: -3px 0 -2px; position: relative; z-index: 2; cursor: row-resize; touch-action: none; background: transparent; }
.split:hover, .split.drag, .split:focus-visible { background: var(--vscode-sash-hoverBorder, var(--brand)); }
.split:focus-visible { outline: none; }
#summary[hidden] + #split { display: none; }
main { flex: 1; position: relative; min-height: 60px; }
svg { width: 100%; height: 100%; display: block; cursor: grab; touch-action: none; }
svg.panning, svg.panning .box { cursor: grabbing; }
#empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 24px; }
#caption { flex: none; max-height: min(40vh, 300px); overflow-y: auto; box-sizing: border-box; padding: 10px 14px 12px; min-height: 90px; border-top: 1px solid var(--line); background: color-mix(in srgb, var(--c) 7%, var(--bg)); }
#caption[data-sized] { max-height: none; min-height: 0; }
#caption[data-sized] #code { max-height: none; }
#caption[data-min] { display: flex; align-items: center; gap: 8px; height: auto !important; min-height: 0; padding: 4px 14px; overflow: hidden; }
#caption[data-min] #title { flex: none; }
#caption[data-min] #text { flex: 1; min-width: 0; margin: 0; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#caption[data-min] #min { order: 1; }
#caption[data-min] #quote, #caption[data-min] #points, #caption[data-min] #code { display: none; }
#min { float: right; flex: none; width: 24px; height: 20px; padding: 0; font: inherit; line-height: 1; color: var(--muted); background: none; border: 1px solid transparent; border-radius: 5px; cursor: pointer; }
#min:hover { color: var(--fg); border-color: var(--line); }
#min:focus-visible { outline: 2px solid var(--vscode-focusBorder, #4fc1ff); }
#title { display: inline-block; padding: 1px 10px; border-radius: 11px; font-weight: 700; font-size: 10.5px; text-transform: uppercase; letter-spacing: .6px;
  color: #fff; background: var(--c); box-shadow: 0 1px 6px color-mix(in srgb, var(--c) 40%, transparent); }
#title:empty { display: none; }
#text, #quote, #points { overflow-wrap: anywhere; }
#text { font-size: 16px; line-height: 1.4; margin-top: 6px; animation: rise .35s ease-out; }
#quote { margin-top: 6px; color: var(--muted); }
#quote:empty { display: none; }
#quote b { font-style: normal; font-weight: 700; color: var(--fg); margin-right: 6px; }
#points { font-size: 13px; margin: 6px 0 0; padding-left: 18px; }
#code { margin-top: 6px; max-height: min(170px, 26vh); overflow: auto; border-radius: 6px; font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; line-height: 1.45; tab-size: 4; user-select: text; }
/* Long lines wrap with the sign hanging, so the part that changed is never cut off. */
#code div { white-space: pre-wrap; overflow-wrap: anywhere; padding: 0 8px 0 calc(6px + 2ch); text-indent: -2ch; }
#code .g { display: inline-block; width: 2ch; text-indent: 0; font-weight: 700; }
#code .add { background: color-mix(in srgb, #15803d 22%, transparent); }
#code .del { background: color-mix(in srgb, #dc2626 22%, transparent); }
#code .ctx { color: var(--muted); }
body.vscode-high-contrast #code .add, body.vscode-high-contrast #code .del { background: none; }
#scrub { flex: 1; min-width: 80px; accent-color: var(--brand); }
#count { color: var(--muted); }
.added { --c: #15803d; }
.changed, .renamed, .warn { --c: #b45309; }
.removed { --c: #dc2626; }
.context, .info { --c: #7c3aed; }

.box { cursor: pointer; transition: transform .6s cubic-bezier(.2,.7,.2,1), opacity .4s; }
.box .node { width: ${BOX.w}px; height: ${BOX.h}px; margin: ${PAD}px; }
.why { margin-top: 2px; font-size: 10.5px; line-height: 1.25; color: color-mix(in srgb, var(--fg) 85%, transparent); white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; text-overflow: ellipsis; }
.box:hover .node { background: color-mix(in srgb, var(--k) 27%, var(--bg)); box-shadow: 0 5px 12px color-mix(in srgb, var(--k) 35%, transparent); }
.badge { flex: none; font-size: 9.5px; font-weight: 700; letter-spacing: .4px; color: #fff; background: var(--c); border-radius: 8px; padding: 1px 6px; }
.badge:empty { display: none; }
.box.context { opacity: .6; }
.box.context .node { border-style: dashed; border-left-style: solid; }
.box.removed .node { border: 1px dashed var(--c); border-left: 4px solid var(--c); }
.box.removed .nm { text-decoration: line-through; }
.box.context.focus { opacity: 1; }
.box.dim { opacity: .25; }
.box.focus .node { border: 2px solid var(--brand); border-left: 4px solid var(--k); border-radius: 12px;
  background: linear-gradient(135deg, color-mix(in srgb, var(--brand) 24%, var(--bg)), color-mix(in srgb, var(--k) 22%, var(--bg)));
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--brand) 16%, transparent), 0 4px 12px color-mix(in srgb, var(--brand) 30%, transparent); }
.box.enter .inner { animation: grow .55s cubic-bezier(.2,1.4,.4,1); }
.box.focus.changed .inner, .box.focus.renamed .inner { animation: pulse 1.2s ease-in-out 2; }
.inner { transform-origin: ${BOX.w / 2}px ${BOX.h / 2}px; }

.edge { transition: opacity .4s; }
.edge path { fill: none; stroke: var(--r); stroke-width: 1.8; }
.edge path.head { fill: var(--r); stroke: none; }
.edge path.head.hollow { fill: var(--bg); stroke: var(--r); }
.edge text { fill: var(--r); font-size: 11px; font-weight: 600; paint-order: stroke; stroke: var(--bg); stroke-width: 4px; }
.edge.context { opacity: .6; }
.edge.removed { --r: var(--r-writes); }
.edge.uncertain path.line, .edge.removed path.line { stroke-dasharray: 6 5; }
.edge.dim { opacity: .15; }
.edge.draw { animation: rise .6s ease-out; }
.edge.draw.added:not(.uncertain) path.line { stroke-dasharray: 1; stroke-dashoffset: 1; animation: draw .8s ease-out forwards; }
#stage.hl .edge { opacity: .14; }
#stage.hl .edge.on { opacity: 1; }
#stage.hl .edge.on path.line { stroke-width: 2.6; stroke-dasharray: 7 4; stroke-dashoffset: 0; animation: flow .7s linear infinite; }

body.vscode-high-contrast .box .node { background: var(--bg); border-color: var(--vscode-contrastBorder, #fff); }

@keyframes grow { from { transform: scale(.4); opacity: 0; } to { transform: scale(1); opacity: 1; } }
@keyframes pulse { 50% { transform: scale(1.07); } }
@keyframes draw { to { stroke-dashoffset: 0; } }
@keyframes flow { to { stroke-dashoffset: -11; } }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } .edge.draw.added:not(.uncertain) path.line { stroke-dashoffset: 0; } }
`;

const SCRIPT = `
(function () {
  var vscode = acquireVsCodeApi();
  var NS = 'http://www.w3.org/2000/svg';
  var PAD = ${PAD};
  var W = ${BOX.w}, H = ${BOX.h}, ROW = ${BOX.h + BOX.gapY};
  var scenes = [], si = 0, bi = 0, playing = true, speed = 1, hover = false, timer = null, replay = false;
  var boxes = {}, seen = {}, drawn = null, view = null, frame = 0, manual = false;
  var net = false, review = null, note = '', opened = {}, wasEnded = false;
  var SOURCE_COLORS = ['#7c3aed', '#0369a1', '#15803d', '#be185d', '#b45309', '#0f766e'];
  var LOOKED = { reviewed: 'since you last looked', session: 'since the session started' };
  var $ = function (id) { return document.getElementById(id); };
  var svg = $('stage'), edgeLayer = $('edges'), boxLayer = $('boxes');
  var still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function el(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  var KIND = ${KIND_JS};
  var BADGE = { added: 'NEW', changed: 'CHANGED', renamed: 'RENAMED', removed: 'REMOVED', context: '' };
  var REL = { CALLS: 'calls', EXTENDS: 'extends', IMPLEMENTS: 'implements', READS: 'reads', WRITES: 'writes', IMPORTS: 'imports' };
  function relOf(kind) { return REL[kind] || (/TYPE|RETURN/.test(kind) ? 'type' : 'uses'); }
  function div(cls, text, parent) {
    var e = document.createElement('div');
    e.className = cls; e.textContent = text; parent.appendChild(e);
    return e;
  }
  function highlight(key) {
    svg.classList.toggle('hl', !!key);
    Array.prototype.forEach.call(edgeLayer.children, function (e) { e.classList.toggle('on', !!key && (e.getAttribute('data-from') === key || e.getAttribute('data-to') === key)); });
  }

  function clearStage() {
    edgeLayer.textContent = ''; boxLayer.textContent = '';
    boxes = {}; seen = {}; view = null; drawn = null; manual = false; lastNear = null;
    legend([]); svg.classList.remove('hl');
  }

  function makeBox(n) {
    var g = el('g', { 'class': 'box enter ' + n.state, tabindex: '0', role: 'button' });
    var inner = el('g', { 'class': 'inner' }, g);
    var k = KIND[n.kind] || KIND.module;
    var host = el('foreignObject', { x: -PAD, y: -PAD, width: W + 2 * PAD, height: H + 2 * PAD }, inner);
    var node = div('node', '', host);
    node.style.setProperty('--k', k[1]);
    div('kc', k[0], node);
    var txt = div('txt', '', node);
    // The member's own name stands in full; its owner goes on the small line, where a long name cannot cut it off.
    var dot = n.kind === 'module' ? -1 : n.name.lastIndexOf('.');
    var own = dot > 0 && dot < n.name.length - 1 ? n.name.slice(dot + 1) : n.name;
    var owner = own === n.name ? '' : n.name.slice(0, dot);
    var tie = /^(method|field|property|getter|setter|constructor)$/.test(n.kind) ? ' of ' : ' in ';
    div('nm', own, txt);
    div('loc', n.kind + (owner ? tie + owner : '') + ' · ' + n.file.slice(n.file.lastIndexOf('/') + 1), txt);
    if (n.purpose) div('why', n.purpose, txt);
    div('badge', BADGE[n.state], node);
    el('title', {}, g).textContent = n.name + ' — ' + n.file + ' (click to open)' + (n.purpose ? '\\n' + n.purpose : '');
    g.addEventListener('mouseenter', function () { highlight(n.key); });
    g.addEventListener('mouseleave', function () { highlight(null); });
    var open = function () { vscode.postMessage({ type: 'open', scene: scenes[si].id, key: n.key }); };
    g.addEventListener('click', open);
    g.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(); });
    boxLayer.appendChild(g);
    return g;
  }

  // The offset moves an arrow aside when several run between the same two boxes, so that they and their labels do not lie on top of each other.
  function route(a, b, off) {
    if (Math.abs(a.x - b.x) < 1) {
      if (Math.abs(a.y - b.y) <= ROW + 1) {
        var down = b.y > a.y;
        return { d: 'M' + (a.x + W / 2 + off) + ' ' + (a.y + (down ? H : 0)) + ' L' + (b.x + W / 2 + off) + ' ' + (b.y + (down ? 0 : H)), mx: a.x + W / 2, my: (a.y + b.y + H) / 2 + off, ex: b.x + W / 2 + off, ey: b.y + (down ? 0 : H), ang: down ? 90 : -90 };
      }
      return { d: 'M' + a.x + ' ' + (a.y + H / 2 + off) + ' C' + (a.x - 70) + ' ' + (a.y + H / 2 + off) + ' ' + (b.x - 70) + ' ' + (b.y + H / 2 + off) + ' ' + b.x + ' ' + (b.y + H / 2 + off), mx: a.x - 52, my: (a.y + b.y + H) / 2 + off, ex: b.x, ey: b.y + H / 2 + off, ang: 0 };
    }
    var right = b.x > a.x, sx = a.x + (right ? W : 0), tx = b.x + (right ? 0 : W), sy = a.y + H / 2 + off, ty = b.y + H / 2 + off, c = (tx - sx) / 2;
    return { d: 'M' + sx + ' ' + sy + ' C' + (sx + c) + ' ' + sy + ' ' + (tx - c) + ' ' + ty + ' ' + tx + ' ' + ty, mx: (sx + tx) / 2, my: (sy + ty) / 2, ex: tx, ey: ty, ang: right ? 0 : 180 };
  }

  function makeEdge(l, a, b, fresh, off) {
    var g = el('g', { 'class': 'edge ' + l.state + (l.uncertain ? ' uncertain' : '') + (fresh ? ' draw' : ''), 'data-from': l.from, 'data-to': l.to }, edgeLayer);
    if (l.state !== 'removed') g.style.setProperty('--r', 'var(--r-' + relOf(l.kind) + ')');
    var r = route(a, b, off);
    var line = el('path', { 'class': 'line', d: r.d }, g);
    // Unit length lets a solid new arrow draw itself; dashed ones keep real lengths.
    if (l.state === 'added' && !l.uncertain) line.setAttribute('pathLength', '1');
    var isa = l.kind === 'EXTENDS' || l.kind === 'IMPLEMENTS';
    el('path', { 'class': 'head' + (isa ? ' hollow' : ''), d: isa ? 'M0 0 L-12 -7 L-12 7 Z' : 'M0 0 L-9 -4.5 L-9 4.5 Z', transform: 'translate(' + r.ex + ' ' + r.ey + ') rotate(' + r.ang + ')' }, g);
    el('text', { x: r.mx, y: r.my - 5, 'text-anchor': 'middle' }, g).textContent = (l.state === 'removed' ? 'no longer: ' : l.uncertain ? 'probably ' : '') + l.label;
    return g;
  }

  function legend(links) {
    var host = $('legend'), used = {};
    host.textContent = '';
    links.forEach(function (l) { used[l.state === 'removed' ? 'removed' : relOf(l.kind)] = 1; });
    Object.keys(used).forEach(function (r) {
      var item = document.createElement('span');
      var swatch = document.createElement('i');
      if (r === 'removed' || r === 'implements') swatch.className = 'dash';
      swatch.style.borderColor = 'var(--r-' + (r === 'removed' ? 'writes' : r) + ')';
      item.appendChild(swatch); item.appendChild(document.createTextNode(r));
      host.appendChild(item);
    });
  }

  var lastNear = null;
  // Frame the boxes in the shape of the space the diagram really has, and never
  // magnify beyond 1.25x: in a narrow side panel a fixed 700x360 frame would
  // shrink the writing on the boxes to nothing.
  function camera(boxesInView) {
    lastNear = boxesInView;
    if (manual) return;
    var xs = boxesInView.map(function (b) { return b.x; }), ys = boxesInView.map(function (b) { return b.y; });
    var x0 = Math.min.apply(null, xs) - 90, y0 = Math.min.apply(null, ys) - 28;
    var w = Math.max.apply(null, xs) + W + 90 - x0, h = Math.max.apply(null, ys) + H + 28 - y0;
    var cx = x0 + w / 2, cy = y0 + h / 2;
    var cw = svg.clientWidth || 700, ch = svg.clientHeight || 360, ar = cw / ch;
    if (w / h < ar) w = h * ar; else h = w / ar;
    if (cw / w > 1.25) { w = cw / 1.25; h = ch / 1.25; }
    var target = [cx - w / 2, cy - h / 2, w, h], from = view || target, start = null;
    cancelAnimationFrame(frame);
    function step(t) {
      if (start === null) start = t;
      var p = still ? 1 : Math.min(1, (t - start) / 600), e = 1 - Math.pow(1 - p, 3);
      view = from.map(function (v, i) { return v + (target[i] - v) * e; });
      svg.setAttribute('viewBox', view.join(' '));
      if (p < 1) frame = requestAnimationFrame(step);
    }
    frame = requestAnimationFrame(step);
  }

  if (typeof ResizeObserver === 'function') new ResizeObserver(function () { if (lastNear && !manual) camera(lastNear); }).observe(svg);

  // Mouse wheel zooms around the pointer, dragging pans, double-click on the
  // background re-frames. Once the user has moved the view the camera stays put
  // until the next scene (or the double-click).
  (function () {
    var MIN_W = 120, MAX_W = 20000, moved = false;
    function adopt() {
      if (!view) view = (svg.getAttribute('viewBox') || '0 0 700 360').split(/[ ,]+/).map(Number);
      cancelAnimationFrame(frame); manual = true;
    }
    svg.addEventListener('wheel', function (e) {
      var m = svg.getScreenCTM();
      if (!m) return;
      e.preventDefault(); adopt();
      var p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
      var f = Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
      f = Math.max(MIN_W / view[2], Math.min(MAX_W / view[2], f));
      view = [p.x - (p.x - view[0]) * f, p.y - (p.y - view[1]) * f, view[2] * f, view[3] * f];
      svg.setAttribute('viewBox', view.join(' '));
    }, { passive: false });
    svg.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      var x0 = e.clientX, y0 = e.clientY, id = e.pointerId, v0 = null, k = 1;
      moved = false;
      function move(ev) {
        if (!moved) {
          if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 4) return;
          var m = svg.getScreenCTM();
          if (!m) return;
          moved = true; adopt(); v0 = view.slice(); k = m.a || 1;
          svg.classList.add('panning'); svg.setPointerCapture(id);
        }
        view = [v0[0] - (ev.clientX - x0) / k, v0[1] - (ev.clientY - y0) / k, v0[2], v0[3]];
        svg.setAttribute('viewBox', view.join(' '));
      }
      function up() {
        svg.classList.remove('panning');
        svg.removeEventListener('pointermove', move); svg.removeEventListener('pointerup', up); svg.removeEventListener('pointercancel', up);
        if (svg.hasPointerCapture(id)) svg.releasePointerCapture(id);
        setTimeout(function () { moved = false; }, 0);
      }
      svg.addEventListener('pointermove', move); svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
    });
    // A drag that ends over a box must not open it.
    svg.addEventListener('click', function (e) { if (moved) { e.stopPropagation(); e.preventDefault(); } }, true);
    svg.addEventListener('dblclick', function (e) {
      if (e.target.closest && e.target.closest('.box')) return;
      manual = false; if (scenes[si]) render();
    });
  })();

  function render() {
    var s = scenes[si];
    $('empty').style.display = s ? 'none' : 'flex';
    ['prev', 'play', 'next', 'catch', 'scrub'].forEach(function (id) { $(id).disabled = !s; });
    $('catch').hidden = net;
    emptyCard();
    mark();
    $('play').textContent = playing ? '❚❚ Pause' : '▶ Play';
    if (!s) { $('more').hidden = true; clearStage(); ['title', 'text', 'quote', 'files', 'count', 'points', 'code'].forEach(function (id) { $(id).textContent = ''; }); $('points').hidden = $('code').hidden = true; return; }
    var beat = s.beats[bi], whole = bi === 0;
    if (drawn !== s) { clearStage(); drawn = s; }
    var byKey = {}; s.nodes.forEach(function (n) { byKey[n.key] = n; });
    var focus = {}; beat.focus.forEach(function (k) { focus[k] = true; });
    // The opening sentence shows the whole picture; after it, boxes and arrows
    // appear when they are first spoken of.
    var spoken = {}, told = {};
    for (var i = 1; i <= bi; i++) {
      s.beats[i].focus.forEach(function (k) { spoken[k] = true; });
      s.beats[i].links.forEach(function (n) { told[n] = true; });
    }
    var at = {};
    beat.stage.boxes.forEach(function (b) { if (whole || spoken[b.key]) at[b.key] = b; });
    Object.keys(boxes).forEach(function (k) { if (!at[k]) { boxes[k].remove(); delete boxes[k]; } });
    Object.keys(at).forEach(function (k) {
      var g = boxes[k];
      if (!g) g = boxes[k] = makeBox(byKey[k]);
      g.style.transform = 'translate(' + at[k].x + 'px,' + at[k].y + 'px)';
      g.classList.toggle('focus', !whole && !!focus[k]);
      g.classList.toggle('dim', !whole && !focus[k]);
    });
    var now = {}; beat.links.forEach(function (n) { now[n] = true; });
    var drawnNow = {};
    edgeLayer.textContent = '';
    var pairs = {}, pairOf = function (l) { return l.from < l.to ? l.from + '|' + l.to : l.to + '|' + l.from; };
    s.links.forEach(function (l, n) {
      if (!(whole || told[n]) || !at[l.from] || !at[l.to]) return;
      (pairs[pairOf(l)] = pairs[pairOf(l)] || []).push(n);
    });
    s.links.forEach(function (l, n) {
      if (!(whole || told[n]) || !at[l.from] || !at[l.to]) return;
      var same = pairs[pairOf(l)];
      var g = makeEdge(l, at[l.from], at[l.to], !seen[n], (same.indexOf(n) - (same.length - 1) / 2) * 16);
      if (!whole && !now[n]) g.classList.add('dim');
      drawnNow[n] = true;
    });
    seen = drawnNow;
    legend(s.links.filter(function (l, n) { return drawnNow[n]; }));
    var shown = beat.stage.boxes.filter(function (b) { return at[b.key]; });
    var near = whole ? shown : shown.filter(function (b) { return focus[b.key]; });
    if (!near.length) near = shown.length ? shown : beat.stage.boxes;
    if (near.length) camera(near);
    $('more').hidden = !beat.stage.hidden;
    $('more').textContent = '+' + beat.stage.hidden + ' more';
    $('more').title = beat.stage.hidden + ' more nodes are not drawn; the stage holds ${MAX_BOXES}. Pick one of the items above to see its neighbours.';
    $('caption').className = beat.tone; $('caption').scrollTop = 0;
    var text = $('text');
    text.textContent = beat.text + (beat.stage.hidden ? ' (' + beat.stage.hidden + ' more not drawn; the stage holds ${MAX_BOXES}.)' : '');
    text.style.animation = 'none'; void text.offsetWidth; text.style.animation = '';
    $('title').textContent = beat.title;
    quote(beat);
    var pts = $('points');
    pts.textContent = '';
    (beat.points || []).forEach(function (p) { var li = document.createElement('li'); li.textContent = p; pts.appendChild(li); });
    pts.hidden = !pts.firstChild;
    var code = $('code');
    code.textContent = '';
    (beat.code || []).forEach(function (l) {
      var d = document.createElement('div'), gutter = document.createElement('span');
      d.className = l.sign === '+' ? 'add' : l.sign === '-' ? 'del' : 'ctx';
      gutter.className = 'g'; gutter.textContent = l.sign;
      d.appendChild(gutter); d.appendChild(document.createTextNode(l.text)); d.title = l.text;
      code.appendChild(d);
    });
    code.hidden = !code.firstChild;
    $('files').textContent = s.files.join(', ');
    $('files').title = s.files.join('\\n');
    count();
  }

  function quote(beat) {
    var q = $('quote');
    q.textContent = '';
    if (!beat.quote) return;
    var k = document.createElement('b'), t = document.createElement('span');
    k.textContent = 'What it is for:'; t.textContent = beat.quote + ' (from its comment)';
    q.appendChild(k); q.appendChild(t);
  }

  function count() {
    var s = scenes[si];
    if (!s) return;
    $('scrub').max = scenes.length - 1; $('scrub').value = si;
    $('count').textContent = (net ? 'item ' : 'change ') + (si + 1) + ' of ' + scenes.length + ' · ' + new Date(s.at).toLocaleTimeString();
  }

  function emptyCard() {
    var title = 'Waiting for changes', text = 'Edit and save a source file, and what changed in the structure of the code plays here.';
    if (net && review) {
      var any = review.items.length > 0;
      title = any ? 'Nothing needs attention' : 'Nothing changed ' + (review.scope ? 'in ' + review.scope + ' ' : '') + LOOKED[review.since];
      text = any ? 'Open a list above to look at the other changes.' : 'Changes that were undone again do not show.';
    }
    $('emptyTitle').textContent = title; $('emptyText').textContent = text;
  }

  function mark() {
    var id = scenes[si] && scenes[si].id;
    Array.prototype.forEach.call($('summary').querySelectorAll('.item'), function (e) { e.classList.toggle('on', e.getAttribute('data-id') === id); });
  }

  function pick(id) {
    var plays = review.plays;
    for (var i = 0; i < plays.length; i++) {
      if (plays[i].id === id) { scenes = plays; si = i; bi = 0; playing = true; drawn = null; show(); return; }
    }
    vscode.postMessage({ type: 'show', id: id });
  }

  function row(item, host, showFile) {
    var b = document.createElement('button');
    b.className = 'item'; b.setAttribute('data-id', item.id);
    if (review.sources.length > 1) div('src', review.sources[item.source], b).style.setProperty('--s', SOURCE_COLORS[item.source % SOURCE_COLORS.length]);
    var name = document.createElement('b'); name.textContent = item.title; b.appendChild(name);
    var why = document.createElement('span'); why.textContent = item.reason; b.appendChild(why);
    if (showFile && item.file) { var fl = document.createElement('span'); fl.className = 'fl'; fl.textContent = item.file.slice(item.file.lastIndexOf('/') + 1); fl.title = item.file; b.appendChild(fl); }
    b.onclick = function () { pick(item.id); };
    // The symbol itself: a click on its name opens it in the editor, a click elsewhere on the row plays it.
    name.title = 'Open ' + item.title + ' in the editor';
    name.style.textDecoration = 'underline dotted';
    name.onclick = function (e) { e.stopPropagation(); vscode.postMessage({ type: 'open', scene: item.id, key: item.focus }); };
    host.appendChild(b);
  }

  function group(level, label, host) {
    var of = review.items.filter(function (i) { return i.level === level; });
    if (!of.length) return;
    var d = document.createElement('details'), head = document.createElement('summary');
    head.textContent = label; d.appendChild(head); d.open = !!opened[level];
    d.ontoggle = function () { opened[level] = d.open; };
    of.forEach(function (i) { row(i, d); });
    host.appendChild(d);
  }

  // The rest of the changes, one fold per file; files with the most structural change first.
  function byFile(host) {
    var rest = review.items.filter(function (i) { return i.level !== 'attention'; });
    if (!rest.length) return;
    var files = {}, order = [];
    rest.forEach(function (i) { var f = i.file || '(unknown file)'; if (!files[f]) { files[f] = []; order.push(f); } files[f].push(i); });
    var weight = function (f) { return files[f].filter(function (i) { return i.level === 'structure'; }).length; };
    order.sort(function (a, b) { return weight(b) - weight(a) || a.localeCompare(b); });
    var h = document.createElement('h3'); h.className = 'files'; h.textContent = order.length + (order.length === 1 ? ' other changed file' : ' other changed files'); host.appendChild(h);
    order.forEach(function (f) {
      var d = document.createElement('details'), head = document.createElement('summary');
      head.textContent = f + ' (' + files[f].length + ')'; d.appendChild(head); d.open = !!opened[f];
      d.ontoggle = function () { opened[f] = d.open; };
      files[f].forEach(function (i) { row(i, d, false); });
      host.appendChild(d);
    });
  }

  function setScope(path) { vscode.postMessage({ type: 'scope', value: path }); }

  function chip(label, host, path) {
    var b = document.createElement('button');
    b.className = 'mod'; b.textContent = label; b.onclick = function () { setScope(path); };
    host.appendChild(b);
    return b;
  }

  function overview(host) {
    if (!review.scope && !review.overview.length) return;
    var bar = div('where', '', host);
    if (review.scope) chip('✕ ' + review.scope, bar, '').title = 'Show everything again';
    review.overview.forEach(function (m) {
      if (m.module === review.scope) return;
      var b = chip(m.module + ' ', bar, m.module);
      if (m.attention) { var a = document.createElement('em'); a.textContent = '⚠' + m.attention + ' '; b.appendChild(a); }
      var n = document.createElement('span'); n.textContent = String(m.attention + m.structure + m.detail); b.appendChild(n);
    });
  }

  function scopeChoices() {
    var select = $('scope');
    select.textContent = '';
    var paths = review ? review.scopes.slice() : [];
    var current = review ? review.scope : '';
    if (current && paths.indexOf(current) < 0) paths.push(current);
    [''].concat(paths).forEach(function (p) { var o = document.createElement('option'); o.value = p; o.textContent = p || 'everywhere'; select.appendChild(o); });
    select.value = current;
    select.hidden = !net || !review || (!current && paths.length < 2);
    // Marking is for everything, so it is not offered while only a part is in view.
    $('reviewed').hidden = replay || $('since').value === 'saves' || (net && !!current);
  }

  function summaryList() {
    var host = $('summary');
    host.textContent = '';
    var lines = [];
    if (net && review) {
      var c = review.counts;
      overview(host);
      if (review.overall) {
        var whole = document.createElement('button');
        whole.className = 'mod whole'; whole.setAttribute('data-id', review.overall);
        whole.textContent = '▦ Whole picture'; whole.title = 'All the changes in one diagram';
        whole.onclick = function () { pick(review.overall); };
        host.appendChild(whole);
      }
      if (c.attention) {
        var h = document.createElement('h3'); h.textContent = '⚠ ' + c.attention + (c.attention === 1 ? ' needs attention' : ' need attention'); host.appendChild(h);
        review.items.forEach(function (i) { if (i.level === 'attention') row(i, host, true); });
      } else if (review.items.length) {
        var calm = document.createElement('h3'); calm.className = 'calm'; calm.textContent = '✓ Nothing needs attention'; host.appendChild(calm);
      }
      byFile(host);
      if (review.tests) lines.push(review.tests + ' of the details are in tests.');
      if (review.writing.length) lines.push('Still being written: ' + review.writing.join(', '));
      if (review.unlisted) lines.push(review.unlisted + ' more changes are not listed.');
      var out = review.outside;
      if (out.total) lines.push(out.total + ' changes outside ' + review.scope + (out.attention ? ', ' + out.attention + ' needing attention.' : '.'));
    }
    if (note && !replay) lines.push(note);
    lines.forEach(function (l) { div('note', l, host); });
    host.hidden = !host.firstChild;
    scopeChoices();
    mark();
  }

  function onReview(v) {
    var before = {}, known = review && net && review.since === v.since && review.scope === v.scope;
    if (known) review.items.forEach(function (i) { before[i.id + '\\n' + i.reason] = 1; });
    var current = scenes[si], fresh = -1, i;
    review = v;
    var reasons = {}; v.items.forEach(function (it) { reasons[it.id] = it.reason; });
    for (i = 0; i < v.plays.length && fresh < 0; i++) if (v.plays[i].id !== v.overall && !before[v.plays[i].id + '\\n' + reasons[v.plays[i].id]]) fresh = i;
    var same = -1;
    for (i = 0; i < v.plays.length; i++) if (current && v.plays[i].id === current.id) same = i;
    net = true;
    if (fresh >= 0) { scenes = v.plays; si = fresh; bi = 0; playing = true; drawn = null; summaryList(); show(); return; }
    if (same >= 0) {
      var unchanged = JSON.stringify(current.beats) === JSON.stringify(v.plays[same].beats);
      scenes = v.plays.slice(); si = same;
      if (unchanged) { scenes[si] = current; summaryList(); count(); return; }
      bi = Math.min(bi, scenes[si].beats.length - 1); drawn = null; summaryList(); show(); return;
    }
    // Something picked from a list stays on stage as long as it is still a change.
    if (known && current && reasons[current.id]) { summaryList(); return; }
    scenes = v.plays; si = 0; bi = 0; drawn = null; summaryList(); show();
  }

  function atEnd() { return !scenes.length || (si === scenes.length - 1 && bi === scenes[si].beats.length - 1); }
  function schedule() {
    clearTimeout(timer);
    if (!playing || hover || atEnd()) return;
    var beat = scenes[si].beats[bi], len = beat.text.length, behind = scenes.length - 1 - si;
    var hurry = replay || net ? 1 : behind > 6 ? 3 : behind > 2 ? 1.8 : 1;
    var extra = (beat.code ? beat.code.length * 450 : 0) + (beat.points ? beat.points.length * 900 : 0);
    timer = setTimeout(function () { move(1); }, (Math.min(5500, Math.max(1800, 1100 + len * 40)) + extra) / speed / hurry);
  }
  function show() { render(); schedule(); }
  function move(d) {
    if (!scenes.length) return;
    bi += d;
    if (bi >= scenes[si].beats.length) { if (si < scenes.length - 1) { si++; bi = 0; } else bi--; }
    else if (bi < 0) { if (si > 0) { si--; bi = scenes[si].beats.length - 1; } else bi = 0; }
    show();
  }
  function toggle() {
    if (atEnd() && (replay || net)) { si = 0; bi = 0; playing = true; }
    else playing = !playing;
    show();
  }

  $('play').onclick = toggle;
  $('prev').onclick = function () { playing = false; move(-1); };
  $('next').onclick = function () { move(1); };
  $('catch').onclick = function () { if (!scenes.length) return; si = scenes.length - 1; bi = 0; playing = true; show(); };
  $('scrub').oninput = function () { si = Number(this.value); bi = 0; show(); };
  $('speed').onchange = function () { speed = Number(this.value); schedule(); };
  $('source').onchange = function () { vscode.postMessage({ type: 'source', id: this.value }); };
  $('since').onchange = function () { vscode.postMessage({ type: 'since', value: this.value }); };
  $('scope').onchange = function () { setScope(this.value); };
  $('reviewed').onclick = function () { vscode.postMessage({ type: 'reviewed' }); };
  $('rec').onclick = function () { vscode.postMessage({ type: 'record' }); };
  $('load').onclick = function () { vscode.postMessage({ type: replay ? 'live' : 'replay' }); };
  $('caption').onmouseenter = function () { hover = true; clearTimeout(timer); };
  $('caption').onmouseleave = function () { hover = false; schedule(); };
  document.addEventListener('keydown', function (e) {
    var tag = e.target.tagName;
    if (tag === 'SELECT' || tag === 'INPUT') return;
    if (e.key === ' ' && tag !== 'BUTTON') { e.preventDefault(); toggle(); }
    else if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'ArrowLeft') move(-1);
  });
  window.addEventListener('message', function (ev) {
    var m = ev.data;
    if (m.type === 'reset') {
      scenes = m.scenes; replay = m.mode === 'replay'; playing = true; net = false; review = null;
      si = replay ? 0 : Math.max(0, scenes.length - 1); bi = 0; drawn = null;
      $('mode').textContent = replay ? '⏵ Replay — ' + m.label : '● Live';
      $('load').textContent = replay ? 'Back to live' : 'Replay recording…';
      speed = m.speed; $('speed').value = String(m.speed);
      summaryList(); show();
    } else if (m.type === 'controls') {
      var select = $('source');
      select.textContent = '';
      m.sources.forEach(function (s) { var o = document.createElement('option'); o.value = s.id; o.textContent = s.label; select.appendChild(o); });
      select.value = m.source; select.hidden = m.replay || m.sources.length < 2;
      $('since').value = m.since; $('since').hidden = m.replay;
      $('reviewed').hidden = m.replay || m.since === 'saves';
      note = m.note; speed = m.speed; $('speed').value = String(m.speed);
      summaryList();
    } else if (m.type === 'review') {
      replay = false;
      $('mode').textContent = '● Live';
      $('load').textContent = 'Replay recording…';
      onReview(m.view);
    } else if (m.type === 'session') {
      var sb = $('session');
      sb.hidden = !m.text; sb.textContent = m.text || ''; sb.className = m.ended ? 'done' : '';
      // An agent finished: open on the picture of everything it did.
      if (m.ended && !wasEnded && net && review && review.overall && !replay) pick(review.overall);
      wasEnded = !!m.ended;
      sb.title = m.reason || '';
    } else if (m.type === 'show') {
      scenes = [m.scene]; si = 0; bi = 0; playing = true; drawn = null; show();
    } else if (m.type === 'add') {
      var idle = atEnd();
      scenes.push(m.scene);
      while (scenes.length > m.max) { scenes.shift(); if (si > 0) si--; else bi = 0; }
      if (idle && playing) { si = scenes.length - 1; bi = 0; show(); }
      else show();
    } else if (m.type === 'status') {
      $('rec').textContent = m.recording ? '■ Stop recording' : '● Record';
      $('rec').className = m.recording ? 'tb on' : 'tb';
      $('waiting').textContent = m.waiting ? m.waiting + ' new live changes waiting' : '';
    }
  });
  // The host remembers the layout for the next time the panel opens.
  var layout = vscode.getState() || LAYOUT, layoutTimer = null;
  function keepLayout() {
    vscode.setState(layout);
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(function () { vscode.postMessage({ type: 'layout', layout: layout }); }, 200);
  }
  // A bar that shares the height between the diagram and the pane above (dir 1) or below (dir -1) it.
  // Where onSmall is given, dragging the pane to almost nothing calls it with true.
  function splitter(split, pane, key, dir, onSmall) {
    var MIN = 60, STEP = 20;
    function room() { return pane.getBoundingClientRect().height + $('stage').parentNode.getBoundingClientRect().height - MIN - Math.max(0, document.body.scrollHeight - document.body.clientHeight); }
    function set(h, keep) {
      if (onSmall && !keep) onSmall(h != null && h < MIN - 15);
      if (h == null) { pane.style.height = ''; pane.style.maxHeight = ''; pane.removeAttribute('data-sized'); }
      else if (!pane.hasAttribute('data-min')) {
        h = Math.round(Math.max(MIN, Math.min(h, room())));
        pane.style.height = h + 'px'; pane.style.maxHeight = 'none'; pane.setAttribute('data-sized', '');
        split.setAttribute('aria-valuenow', String(h));
      } else h = layout[key];
      if (!keep) { layout[key] = h; keepLayout(); }
    }
    if (typeof layout[key] === 'number') set(layout[key], true);
    split.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      var y0 = e.clientY, h0 = pane.getBoundingClientRect().height, old = layout[key];
      split.setPointerCapture(e.pointerId); split.classList.add('drag'); e.preventDefault();
      function move(ev) { if (ev.clientY !== y0) set(h0 + dir * (ev.clientY - y0)); }
      function up(ev) {
        split.classList.remove('drag');
        // Dragged shut: it opens again at the size it had.
        if (pane.hasAttribute('data-min')) { layout[key] = old; keepLayout(); }
        split.removeEventListener('pointermove', move); split.removeEventListener('pointerup', up); split.removeEventListener('pointercancel', up);
        if (split.hasPointerCapture(ev.pointerId)) split.releasePointerCapture(ev.pointerId);
      }
      split.addEventListener('pointermove', move); split.addEventListener('pointerup', up); split.addEventListener('pointercancel', up);
    });
    split.addEventListener('dblclick', function () { set(null); });
    split.addEventListener('keydown', function (e) {
      var d = e.key === 'ArrowUp' ? -STEP : e.key === 'ArrowDown' ? STEP : 0;
      if (!d) return;
      e.preventDefault(); set(pane.getBoundingClientRect().height + dir * d);
    });
    function refit() { if (typeof layout[key] === 'number') set(layout[key], true); }
    window.addEventListener('resize', refit);
    return refit;
  }
  function minimize(on) {
    var pane = $('caption'), b = $('min');
    if (on) pane.setAttribute('data-min', ''); else pane.removeAttribute('data-min');
    b.textContent = on ? '▴' : '▾'; b.title = on ? 'Show the explanation' : 'Minimize the explanation';
    b.setAttribute('aria-label', b.title); b.setAttribute('aria-expanded', String(!on));
    layout.captionMin = on;
  }
  minimize(!!layout.captionMin);
  splitter($('split'), $('summary'), 'summaryH', 1);
  var refitCaption = splitter($('split2'), $('caption'), 'captionH', -1, minimize);
  $('min').onclick = function () { minimize(!layout.captionMin); refitCaption(); keepLayout(); };
  show();
  vscode.postMessage({ type: 'ready' });
})();
`;

/** Sizes the user gave the panes. */
export interface Layout {
  summaryH?: number;
  captionH?: number;
  captionMin?: boolean;
}

/** The known fields of a layout that came from the page. */
export function readLayout(value: unknown): Layout {
  const { summaryH, captionH, captionMin } = (value ?? {}) as Record<string, unknown>;
  return {
    ...(Number.isFinite(summaryH) ? { summaryH: summaryH as number } : {}),
    ...(Number.isFinite(captionH) ? { captionH: captionH as number } : {}),
    ...(captionMin === true ? { captionMin } : {}),
  };
}

export function playerHtml(nonce: string, cspSource: string, layout: Layout = {}): string {
  const csp = `default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>PAiRS Live Changes</title>
<style>${STYLE}</style>
</head>
<body>
<header class="bar"><span class="brand">✦ PAiRS</span><span id="mode">● Live</span><span id="session" hidden></span><span id="files"></span><span id="waiting"></span><span class="grp"><select id="source" aria-label="Source" hidden></select><select id="scope" aria-label="Folder or module" hidden></select><select id="since" aria-label="Compare with"><option value="reviewed">since I last looked</option><option value="session">since the session started</option><option value="saves">every save</option></select><button class="tb" id="reviewed" title="Start again from here">✓ Mark reviewed</button><button class="tb" id="load">Replay recording…</button><button class="tb" id="rec">● Record</button></span><span class="legend" id="legend"></span></header>
<section id="summary" aria-label="Changes by importance" hidden></section>
<div id="split" role="separator" aria-orientation="horizontal" aria-label="Resize the change list and the diagram" aria-valuemin="60" tabindex="0" title="Drag to resize, double-click to reset" class="split"></div>
<main>
  <svg id="stage" viewBox="0 0 700 360" aria-label="Diagram of the change"><g id="edges"></g><g id="boxes"></g></svg>
  <div id="more" hidden></div>
  <div id="empty"><div class="card"><div class="spark">✦</div><h2 id="emptyTitle">Waiting for changes</h2><div id="emptyText">Edit and save a source file, and what changed in the structure of the code plays here.</div><div class="tips">Click a box to open it · <kbd>Space</kbd> pauses · <kbd>←</kbd> <kbd>→</kbd> step</div></div></div>
</main>
<div id="split2" role="separator" aria-orientation="horizontal" aria-label="Resize the diagram and the explanation" aria-valuemin="60" tabindex="0" title="Drag to resize, double-click to reset" class="split"></div>
<div id="caption" class="info" aria-live="polite"><button id="min" aria-controls="caption"></button><div id="title"></div><div id="text"></div><div id="quote"></div><ul id="points" hidden></ul><div id="code" hidden></div></div>
<footer class="bar">
  <button class="tb" id="prev" title="Previous (left arrow)">⏮</button><button class="tb on" id="play" title="Play or pause (space)">❚❚ Pause</button><button class="tb" id="next" title="Next (right arrow)">⏭</button>
  <input id="scrub" type="range" min="0" max="0" value="0" aria-label="Choose a change">
  <span id="count"></span>
  <select id="speed" aria-label="Playback speed"><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select>
  <button class="tb" id="catch" title="Jump to the newest change">Catch up ⏩</button>
</footer>
<script nonce="${nonce}">var LAYOUT = ${JSON.stringify(readLayout(layout))};${SCRIPT}</script>
</body>
</html>`;
}
