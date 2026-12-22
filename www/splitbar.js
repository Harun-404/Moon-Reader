'use strict';
// Side-by-side PDFs share ONE toolbar (chrome.html). The pane that has focus sends it a copy of its own toolbar ~10x a second and
// performs the clicks / slider moves / page numbers the shared toolbar sends back. Panes that are not focused stay silent.
(() => {
  if (!window.splitbar || !window.tabbar) return;
  const $ = (s) => document.querySelector(s);
  const ROOTS = { bar: '#bar' };
  let live = false, timer = 0, last = '';
  function collect() {
    const roots = {};
    for (const k of Object.keys(ROOTS)) {
      const el = $(ROOTS[k]); if (!el) continue;
      const vals = {};
      el.querySelectorAll('input[id],select[id]').forEach((i) => { vals[i.id] = i.value; });
      roots[k] = { html: el.innerHTML, vals };
    }
    const home = $('#home');
    return { roots, home: !!home && !home.hidden, rootStyle: document.documentElement.getAttribute('style') || '',
      body: [...document.body.classList].filter((c) => c !== 'split' && c !== 'activePane').join(' ') };
  }
  function push(force) {
    if (!live) return;
    const s = collect(), j = JSON.stringify(s);
    if (!force && j === last) return;
    last = j; splitbar.snap(s);
  }
  const start = () => { if (!live) { live = true; timer = setInterval(push, 100); } last = ''; push(true); };
  const stop = () => { live = false; clearInterval(timer); };
  tabbar.onPane((p) => { if (p.split && p.active) start(); else stop(); });

  function find(m) {
    if (!m || !ROOTS[m.root] || !Array.isArray(m.path) || !m.path.every(Number.isInteger)) return null;
    let n = $(ROOTS[m.root]);
    for (const i of m.path) n = n && n.childNodes[i];
    return n && n.nodeName === m.tag ? n : null;
  }
  splitbar.onRelay((m) => {
    const n = find(m); if (!n || !live) return;
    if (m.t === 'click') {
      n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: Number(m.x) || 0, clientY: Number(m.y) || 0, ctrlKey: !!m.ctrl, shiftKey: !!m.shift, altKey: !!m.alt, metaKey: !!m.meta }));
    } else if (m.t === 'contextmenu') {
      n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window }));
    } else if ((m.t === 'input' || m.t === 'change') && n.tagName === 'INPUT') {
      const v = String(m.value == null ? '' : m.value);
      if (n.value !== v) n.value = v;
      n.dispatchEvent(new Event(m.t, { bubbles: true }));
    }
    push(true);
  });
})();
