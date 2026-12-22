'use strict';
// A PDF dragged in from Explorer (or a cover dragged off the bookshelf) shows where it would go inside THIS pane: the left, right, top or
// bottom half (like Obsidian). Dropping it there opens it in a new tab on that side of the pane. The middle of the pane keeps the usual
// behaviour. Tabs dragged from the strip use the window-wide layer instead (tabdrag.js, dropzones.html). app.mjs calls this.
(() => {
  const TEXT = { left: 'Open on the left', right: 'Open on the right', top: 'Open above', bottom: 'Open below' };
  const style = document.createElement('style');
  style.textContent = '#paneZone{position:fixed;z-index:9999;box-sizing:border-box;display:flex;align-items:center;justify-content:center;pointer-events:none;border-radius:12px;'
    + 'border:2px solid #b69df8;background:#b69df833;box-shadow:0 0 0 1px #00000055,0 10px 36px #0000006e,inset 0 0 40px #b69df822;color:#e8e6ee;font:600 15px system-ui,sans-serif;'
    + 'text-shadow:0 1px 8px #000;transition:left .12s cubic-bezier(.2,.8,.2,1),top .12s cubic-bezier(.2,.8,.2,1),width .12s cubic-bezier(.2,.8,.2,1),height .12s cubic-bezier(.2,.8,.2,1)}'
    + '#paneZone[hidden]{display:none}';
  document.head.append(style);
  let box = null, cur = null;
  const top = () => 36;   // below this pane's tab strip
  // Which side the pointer is nearest to. edgeOnly (the bookshelf, where covers and the sidebar are drop targets too): only near the outer edge.
  function zone(e, edgeOnly) {
    const t = top(), w = innerWidth, h = innerHeight - t, x = e.clientX, y = e.clientY - t;
    if (!(w > 0) || !(h > 0) || x < 0 || x > w || y < 0 || y > h) return null;
    const nx = x / w - 0.5, ny = y / h - 0.5;
    if (edgeOnly) { if (Math.min(0.5 - Math.abs(nx), 0.5 - Math.abs(ny)) > 0.16) return null; }
    else if (Math.abs(nx) < 0.15 && Math.abs(ny) < 0.15) return null;
    return Math.abs(nx) >= Math.abs(ny) ? (nx < 0 ? 'left' : 'right') : (ny < 0 ? 'top' : 'bottom');
  }
  function show(z) {
    cur = z || null;
    if (!cur) { if (box) box.hidden = true; return; }
    if (!box) { box = document.createElement('div'); box.id = 'paneZone'; box.setAttribute('aria-hidden', 'true'); document.body.append(box); }
    const t = top(), w = innerWidth, h = innerHeight - t;
    const r = z === 'left' ? [0, t, w / 2, h] : z === 'right' ? [w / 2, t, w / 2, h] : z === 'top' ? [0, t, w, h / 2] : [0, t + h / 2, w, h / 2];
    box.style.left = r[0] + 'px'; box.style.top = r[1] + 'px'; box.style.width = r[2] + 'px'; box.style.height = r[3] + 'px';
    box.textContent = TEXT[z]; box.hidden = false;
  }
  window.paneZones = { zone, show, hide: () => show(null), get current() { return cur; } };
})();
