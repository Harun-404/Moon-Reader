'use strict';
// Side-by-side PDFs: pure width maths, no Electron. src/tabs.js owns the views; this only answers "how wide is each pane".
// A split group is a row of up to MAX_PANES panes. Each pane has a share (a ratio) of the row; the shares always add up to 1.
// Neighbouring panes are separated by a GAP-wide strip that holds the drag handle.
const MAX_PANES = 4;
const GAP = 8;        // px between two panes (the draggable divider lives in it)
const MIN_W = 240;    // px: a pane is never dragged narrower than this (less when the window itself is too narrow for that)

const equal = (n) => Array.from({ length: Math.max(0, n) }, () => 1 / n);

// shares for n panes: keep the given ones when they are usable, otherwise start equal
function fit(ratios, n) {
  if (!(n > 0)) return [];
  if (!Array.isArray(ratios) || ratios.length !== n || ratios.some((r) => !(r > 0) || !Number.isFinite(r))) return equal(n);
  const sum = ratios.reduce((a, b) => a + b, 0);
  return ratios.map((r) => r / sum);
}

// A new pane takes 1/(n+1) of the row at index `at`; the others shrink in proportion.
function withAdded(ratios, at) {
  const n = ratios.length;
  if (!n) return [1];
  const k = n / (n + 1), i = Math.max(0, Math.min(n, at == null ? n : at));
  const out = ratios.map((r) => r * k);
  out.splice(i, 0, 1 / (n + 1));
  return out;
}

// Removing a pane hands its width to the others in proportion.
function withoutIndex(ratios, i) {
  const out = ratios.filter((_, j) => j !== i);
  return out.length ? fit(out, out.length) : [];
}

const toRatios = (widths) => { const s = widths.reduce((a, b) => a + b, 0) || 1; return widths.map((w) => w / s); };

// Pixel boxes {x, width} for the panes in a row `width` px wide.
function columns(width, ratios, gap = GAP, minW = MIN_W) {
  const n = ratios.length;
  if (!n) return [];
  const usable = Math.max(n, Math.floor(width) - gap * (n - 1));
  const min = Math.max(1, Math.min(minW, Math.floor(usable / n)));
  const w = ratios.map((r) => Math.max(min, Math.round(r * usable)));
  let diff = usable - w.reduce((a, b) => a + b, 0);
  // rounding and the minimum width can leave the row a few px off: settle it on the widest panes
  for (let guard = 0; diff !== 0 && guard < 10000; guard++) {
    if (diff > 0) { let k = 0; for (let i = 1; i < n; i++) if (w[i] > w[k]) k = i; w[k]++; diff--; }
    else { let k = -1; for (let i = 0; i < n; i++) if (w[i] > min && (k < 0 || w[i] > w[k])) k = i; if (k < 0) break; w[k]--; diff++; }
  }
  let x = 0;
  return w.map((wi) => { const c = { x, width: wi }; x += wi + gap; return c; });
}

// Dragging the divider between pane i and pane i+1 by dx px (from the widths they had when the drag began).
function drag(startWidths, i, dx, minW = MIN_W) {
  if (i < 0 || i + 1 >= startWidths.length) return startWidths.slice();
  const a = startWidths[i], b = startWidths[i + 1], total = a + b, min = Math.min(minW, Math.floor(total / 2));
  const na = Math.max(min, Math.min(total - min, Math.round(a + (Number.isFinite(dx) ? dx : 0))));
  const out = startWidths.slice(); out[i] = na; out[i + 1] = total - na;
  return out;
}

module.exports = { MAX_PANES, GAP, MIN_W, equal, fit, withAdded, withoutIndex, toRatios, columns, drag };
