'use strict';
// The shared toolbar shown while PDFs are side by side. It owns no PDF logic: the focused pane sends a copy of its toolbar
// (splitbar.js), this page draws it, and every click / slider / page-number edit is sent back to that pane to perform.
(() => {
  const $ = (s) => document.querySelector(s);
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const bar = $('#bar');

  /* ---- window buttons ---- */
  $('#wcMin').onclick = () => winctl.minimize();
  $('#wcMax').onclick = () => winctl.toggleMax();
  $('#wcClose').onclick = () => winctl.close();
  const setMaxed = (on) => { $('#winctl').classList.toggle('maxed', on); $('#wcMax').title = on ? 'Restore' : 'Maximize'; };
  winctl.isMaximized().then(setMaxed).catch(() => {});
  winctl.onMaxChange(setMaxed);

  bar.addEventListener('dblclick', (e) => { if (e.target === bar || e.target.classList.contains('sp')) winctl.toggleMax(); });

  /* ---- mirrored toolbar ---- */
  const ROOTS = { bar };
  // Make a's children identical to those of b, touching only what differs: the page you are typing in or dragging keeps its focus.
  function patch(a, b) {
    const A = a.childNodes, B = b.childNodes;
    for (let i = 0; i < B.length; i++) {
      const nb = B[i], na = A[i];
      if (!na) { a.appendChild(clean(nb.cloneNode(true))); continue; }
      if (na.nodeType !== nb.nodeType || na.nodeName !== nb.nodeName) { a.replaceChild(clean(nb.cloneNode(true)), na); continue; }
      if (na.nodeType !== 1) { if (na.nodeValue !== nb.nodeValue) na.nodeValue = nb.nodeValue; continue; }
      if (na.id !== 'toolInd') {   // the sliding tool highlight is placed here (moveInd), not copied
        for (const at of [...na.attributes]) if (!nb.hasAttribute(at.name)) na.removeAttribute(at.name);
        for (const at of nb.attributes) if (!/^on/i.test(at.name) && na.getAttribute(at.name) !== at.value) na.setAttribute(at.name, at.value);
      }
      patch(na, nb);
    }
    while (A.length > B.length) a.removeChild(a.lastChild);
  }
  function clean(n) {   // nothing in a copied toolbar may carry inline script
    if (n.nodeType === 1) { for (const at of [...n.attributes]) if (/^on/i.test(at.name)) n.removeAttribute(at.name); n.querySelectorAll('*').forEach((c) => { for (const at of [...c.attributes]) if (/^on/i.test(at.name)) c.removeAttribute(at.name); }); }
    return n;
  }
  let got = false;   // the first copy of a pane's toolbar has arrived (until then the bar is empty and must not tell the window it is tiny)
  let down = null, last = null;   // the control being dragged, and the latest copy (re-applied when you leave a box you were typing in)
  const busy = (n) => n === down || (n === document.activeElement && n.tagName === 'INPUT' && n.type !== 'range');
  function moveInd() {   // the highlight behind the active tool, placed like the page does it
    const ind = $('#toolInd'), on = document.querySelector('#tools .b.on');
    if (!ind) return;
    if (!on || !on.offsetWidth) { ind.classList.remove('show'); return; }
    const first = !ind.classList.contains('show'); if (first) ind.classList.add('jump');
    ind.style.width = on.offsetWidth + 'px'; ind.style.height = on.offsetHeight + 'px'; ind.style.top = on.offsetTop + 'px';
    ind.style.transform = `translateX(${on.offsetLeft}px)`; ind.classList.add('show');
    if (first) { ind.offsetWidth; ind.classList.remove('jump'); }
  }
  function render(s) {
    last = s;
    document.body.className = ('chromeHost ' + (s.body || '')).trim();
    document.documentElement.setAttribute('style', s.rootStyle || '');
    for (const k of Object.keys(ROOTS)) {
      const r = s.roots && s.roots[k]; if (!r) continue;
      const t = document.createElement('template'); t.innerHTML = r.html;
      patch(ROOTS[k], t.content);
      for (const id of Object.keys(r.vals || {})) { const i = document.getElementById(id); if (i && !busy(i) && i.value !== r.vals[id]) i.value = r.vals[id]; }
    }
    bar.classList.toggle('dim', !!s.home);
    got = true; moveInd(); fit();
  }
  splitbar.onSnap(render);
  const tools = $('#tools'); if (tools) new ResizeObserver(moveInd).observe(tools);

  /* ---- tell the window how tall this toolbar is (it wraps when narrow, and Ctrl+B hides it) ---- */
  let sentH = 0;
  function fit() {
    if (!got) return;
    const h = bar.offsetParent ? Math.ceil(bar.getBoundingClientRect().bottom) : 36;
    if (h !== sentH) { sentH = h; splitbar.height(h); }
  }
  new ResizeObserver(fit).observe(bar); addEventListener('resize', fit); fit();

  /* ---- send what you do back to the pane ---- */
  const rootOf = (n) => (n.closest && n.closest('#bar') ? 'bar' : null);
  function addr(n) {
    const root = rootOf(n); if (!root) return null;
    const top = ROOTS[root], path = [];
    for (let c = n; c !== top; c = c.parentNode) { if (!c.parentNode) return null; path.push([...c.parentNode.childNodes].indexOf(c)); }
    return { root, path: path.reverse(), tag: n.nodeName };
  }
  const mods = (e) => ({ ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey });
  const isField = (n) => n.tagName === 'INPUT' && (n.type === 'range' || n.type === 'text' || n.type === 'search' || n.type === 'number' || n.type === 'color');
  document.addEventListener('click', (e) => {
    const a = isField(e.target) ? null : addr(e.target); if (!a) return;
    const tone = e.target.closest('#toneBtn, #gear');   // their panels open under this button: say where it is
    splitbar.relay({ t: 'click', ...a, ...mods(e), ...(tone && { x: tone.getBoundingClientRect().right, y: tone.getBoundingClientRect().bottom }), focus: true });
  });
  document.addEventListener('contextmenu', (e) => {   // right-click on the Library button is performed by the pane
    e.preventDefault();
    const a = addr(e.target); if (a) splitbar.relay({ t: 'contextmenu', ...a, ...mods(e), focus: true });
  });
  document.addEventListener('pointerdown', (e) => { if (e.target.tagName === 'INPUT' && e.target.type === 'range') down = e.target; }, true);
  const release = () => { down = null; };
  addEventListener('pointerup', release, true); addEventListener('blur', release);
  document.addEventListener('input', (e) => {
    if (!isField(e.target)) return; const a = addr(e.target); if (!a) return;
    splitbar.relay({ t: 'input', ...a, value: e.target.value });
  });
  document.addEventListener('change', (e) => {
    if (!isField(e.target)) return; const a = addr(e.target); if (!a) return;
    splitbar.relay({ t: 'change', ...a, value: e.target.value, focus: true });
    if (e.target.type !== 'range') e.target.blur();   // a page number was entered: back to the PDF
    else down = null;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isField(e.target)) { e.target.blur(); splitbar.focusPane(); }
  });
  document.addEventListener('focusout', (e) => { if (isField(e.target) && last) setTimeout(() => render(last)); });   // typed but not entered: show the real value again
  tabbar.ready();
})();
