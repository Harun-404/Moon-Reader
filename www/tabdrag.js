'use strict';
// Drag a tab out of the strip and the window shows where it would land: the left, right, top or bottom half of the pane under the pointer
// (like Obsidian). It uses the mouse directly instead of the browser's drag-and-drop so it keeps working over every pane. The main window
// (src/tabs.js) works out the zone and draws it; this file only reports where the pointer is. Used by the page's own strip and by the shared one.
(() => {
  if (!window.tabdrag) return;
  const THRESHOLD = 6;   // px the pointer must move before a press on a tab counts as a drag, so plain clicks still select the tab
  let st = null;
  const root = document.documentElement;
  function finish(how, e) {
    const s = st; if (!s) return; st = null;
    if (s.on) {
      try { root.releasePointerCapture(s.pid); } catch {}
      root.classList.remove('tabDragging');
      if (how === 'end') tabdrag.end(e.screenX, e.screenY); else tabdrag.cancel();
      // the click that follows a drag must not also select the tab
      const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
      addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', eat, true), 0);
    }
  }
  addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || st) return;
    const tab = e.target.closest && e.target.closest('#strip .tab');
    if (!tab || !tab.dataset.id || e.target.closest('button')) return;
    st = { id: tab.dataset.id, x: e.screenX, y: e.screenY, pid: e.pointerId, on: false };
  }, true);
  addEventListener('pointermove', (e) => {
    if (!st || e.pointerId !== st.pid) return;
    if (!st.on) {
      if (Math.hypot(e.screenX - st.x, e.screenY - st.y) < THRESHOLD) return;
      st.on = true;
      try { root.setPointerCapture(e.pointerId); } catch {}   // from here on the pointer is followed even outside the strip and outside this pane
      root.classList.add('tabDragging');
      tabdrag.start(st.id, e.screenX, e.screenY);
    }
    tabdrag.move(e.screenX, e.screenY);
  }, true);
  addEventListener('pointerup', (e) => { if (st && e.pointerId === st.pid) finish('end', e); }, true);
  addEventListener('pointercancel', (e) => { if (st && e.pointerId === st.pid) finish('cancel', e); }, true);
  addEventListener('lostpointercapture', (e) => { if (st && st.on && e.pointerId === st.pid) finish('cancel', e); }, true);
  addEventListener('contextmenu', (e) => {
    const tab = e.target.closest && e.target.closest('#strip .tab');
    if (tab && tab.dataset.id) { e.preventDefault(); tabdrag.menu(tab.dataset.id); }
  }, true);
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && st && st.on) { e.preventDefault(); finish('cancel', e); } }, true);
})();
