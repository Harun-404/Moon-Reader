'use strict';
// Panes in two directions, no Electron. src/tabs.js owns the views; this answers "where does each pane go" and "what happens when a tab
// is dropped on the left / right / top / bottom of a pane" (the way Obsidian splits its workspace).
// The layout is a tree. A leaf is a tab ({ id }). A split is a row or a column of children ({ dir: 'row' | 'col', kids, ratios }):
// a 'row' puts its children side by side, a 'col' stacks them. Ratios are shares of the split and always add up to 1.
const L = require('./splitlayout');
const MIN_H = 160;   // px: a pane is never dragged shorter than this (less when the window itself is too short for that)

const leaf = (id) => ({ id });
const isLeaf = (n) => !!n && typeof n.id === 'string' && !n.kids;
const AXIS = { left: 'row', right: 'row', top: 'col', bottom: 'col' };
const ZONES = Object.keys(AXIS);

function leaves(n, out = []) {
  if (!n) return out;
  if (isLeaf(n)) out.push(n.id); else n.kids.forEach((k) => leaves(k, out));
  return out;
}
const has = (n, id) => leaves(n).includes(id);

// Collapse what a change leaves behind: a split with one child is that child, and a split inside a split of the same direction joins it.
function normalize(n) {
  if (!n || isLeaf(n)) return n || null;
  const own = L.fit(n.ratios, n.kids.length), kids = [], ratios = [];
  n.kids.forEach((k, i) => {
    const c = normalize(k); if (!c) return;
    if (!isLeaf(c) && c.dir === n.dir) c.kids.forEach((g, j) => { kids.push(g); ratios.push(own[i] * c.ratios[j]); });
    else { kids.push(c); ratios.push(own[i]); }
  });
  if (!kids.length) return null;
  if (kids.length === 1) return kids[0];
  return { dir: n.dir, kids, ratios: L.fit(ratios, kids.length) };
}

// Taking a pane out hands its space to its neighbours in proportion.
function remove(n, id) {
  if (!n) return null;
  if (isLeaf(n)) return n.id === id ? null : n;
  const kids = [], ratios = [];
  n.kids.forEach((k, i) => { const c = remove(k, id); if (c) { kids.push(c); ratios.push(n.ratios[i]); } });
  return normalize({ dir: n.dir, kids, ratios });
}

// Put `id` on the `zone` side of `targetId`. Beside a pane that sits in a split of the same direction it joins that split and takes half of the
// target's space (or, with { even: true }, an even share of the whole split); otherwise the target becomes a new split of its own.
function insert(n, targetId, id, zone, opts = {}) {
  const dir = AXIS[zone];
  if (!n || !dir || !has(n, targetId) || has(n, id)) return n;
  const before = zone === 'left' || zone === 'top';
  const go = (node) => {
    if (isLeaf(node)) {
      if (node.id !== targetId) return node;
      return { dir, kids: before ? [leaf(id), node] : [node, leaf(id)], ratios: [0.5, 0.5] };
    }
    const i = node.kids.findIndex((k) => has(k, targetId)), k = node.kids[i];
    if (isLeaf(k) && node.dir === dir) {
      const at = before ? i : i + 1, kids = node.kids.slice();
      kids.splice(at, 0, leaf(id));
      let ratios;
      if (opts.even) ratios = L.withAdded(L.fit(node.ratios, node.kids.length), at);
      else { ratios = L.fit(node.ratios, node.kids.length).slice(); const half = ratios[i] / 2; ratios[i] = half; ratios.splice(at, 0, half); }
      return { dir: node.dir, kids, ratios };
    }
    const kids = node.kids.slice(); kids[i] = go(k);
    return { dir: node.dir, kids, ratios: node.ratios.slice() };
  };
  return normalize(go(n));
}

// Every pane gets the same share of its split.
function equalize(n) {
  if (!n || isLeaf(n)) return n;
  return { dir: n.dir, kids: n.kids.map(equalize), ratios: L.equal(n.kids.length) };
}

// Trade which tab sits in which pane: the two leaves swap ids, everything else (sizes, position in the tree) stays put.
function swap(n, a, b) {
  if (!n || a === b) return n;
  if (isLeaf(n)) return n.id === a ? leaf(b) : n.id === b ? leaf(a) : n;
  return { dir: n.dir, kids: n.kids.map((k) => swap(k, a, b)), ratios: n.ratios.slice() };
}

const nodeAt = (n, path) => { let c = n; for (const i of path) { c = c && c.kids && c.kids[i]; } return c || null; };

// Pixel boxes for every pane in `box`, plus one divider strip for every gap between neighbours.
// A divider knows which split it belongs to (`path`), which two children it sits between (`i`, `i + 1`) and how big all the children of that split are.
function layout(n, box, gap = L.GAP) {
  const rects = {}, dividers = [];
  if (!n) return { rects, dividers };
  (function go(node, b, path) {
    if (isLeaf(node)) { rects[node.id] = b; return; }
    const row = node.dir === 'row', total = row ? b.width : b.height;
    const cols = L.columns(total, L.fit(node.ratios, node.kids.length), gap, row ? L.MIN_W : MIN_H);
    const sizes = cols.map((c) => c.width);
    node.kids.forEach((k, i) => {
      const c = cols[i];
      go(k, row ? { x: b.x + c.x, y: b.y, width: c.width, height: b.height } : { x: b.x, y: b.y + c.x, width: b.width, height: c.width }, path.concat(i));
      if (i < node.kids.length - 1) {
        dividers.push({ path, i, dir: node.dir, sizes,
          rect: row ? { x: b.x + c.x + c.width, y: b.y, width: gap, height: b.height } : { x: b.x, y: b.y + c.x + c.width, width: b.width, height: gap } });
      }
    });
  })(n, box, []);
  return { rects, dividers };
}

// Which side of a pane the pointer is nearest to, judged along the pane's two diagonals. The middle of the pane is no zone at all
// (for a dropped file that means "open it the usual way"). Returns 'left' | 'right' | 'top' | 'bottom' | null.
function zoneAt(r, px, py, dead = 0.15) {
  if (!r || !(r.width > 0) || !(r.height > 0)) return null;
  const dx = (px - r.x) / r.width - 0.5, dy = (py - r.y) / r.height - 0.5;
  if (!(Math.abs(dx) <= 0.5) || !(Math.abs(dy) <= 0.5)) return null;
  if (Math.abs(dx) < dead && Math.abs(dy) < dead) return null;
  return Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'top' : 'bottom');
}

// The half of the pane a dropped tab would take: this is what gets highlighted.
function zoneRect(r, zone) {
  if (!r || !AXIS[zone]) return null;
  const w = Math.floor(r.width / 2), h = Math.floor(r.height / 2);
  if (zone === 'left') return { x: r.x, y: r.y, width: w, height: r.height };
  if (zone === 'right') return { x: r.x + r.width - w, y: r.y, width: w, height: r.height };
  if (zone === 'top') return { x: r.x, y: r.y, width: r.width, height: h };
  return { x: r.x, y: r.y + r.height - h, width: r.width, height: h };
}

module.exports = { MIN_H, ZONES, leaf, isLeaf, leaves, has, normalize, remove, insert, equalize, swap, nodeAt, layout, zoneAt, zoneRect };
