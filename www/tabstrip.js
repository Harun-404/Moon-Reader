'use strict';
// Draws the tabs of this pane (src/tabs.js sends the ones in the same pane as this page). The strip starts where the bookshelf sidebar ends.
(() => {
  if (!window.tabbar) return;
  document.documentElement.dataset.boot = '1';   // no slide-in while a new tab is still loading
  setTimeout(() => delete document.documentElement.dataset.boot, 2000);
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const strip = el('div', { id: 'strip' }), list = el('div', { id: 'tabList' }), add = el('button', { id: 'tabAdd', title: 'New tab (Ctrl+T)', textContent: '+' });
  list.setAttribute('role', 'tablist');
  strip.append(list, add);
  document.body.append(strip);
  strip.addEventListener('click', (e) => e.stopPropagation());
  strip.addEventListener('dblclick', (e) => { if (e.target === strip) window.winctl.toggleMax(); });
  add.onclick = () => tabbar.add();

  const home = document.getElementById('home'), side = document.getElementById('sb');
  let wasHidden = home.hidden, timer = 0;
  const place = () => { strip.style.left = (home.hidden ? 0 : side.offsetWidth) + 'px'; };
  new ResizeObserver(place).observe(side);   // follows the sidebar frame by frame while it opens, closes or is dragged
  new MutationObserver(() => {
    if (home.hidden === wasHidden) return;
    wasHidden = home.hidden;
    strip.classList.add('slide'); clearTimeout(timer); timer = setTimeout(() => strip.classList.remove('slide'), 600);
    place();
  }).observe(home, { attributes: true, attributeFilter: ['hidden'] });
  place();

  // Tell the window where each tab is: a tab dragged from another pane needs a place to go in THIS strip (src/tabs.js works out which, and marks it).
  let sent = '', rafId = 0;
  const report = () => {
    rafId = 0;
    const rs = [...list.children].map((d) => { const r = d.getBoundingClientRect(); return { id: d.dataset.id, x: Math.round(r.left), w: Math.round(r.width) }; });
    const j = JSON.stringify(rs); if (j === sent) return; sent = j; tabbar.rects(rs);
  };
  const later = () => { if (!rafId) rafId = requestAnimationFrame(report); };
  new ResizeObserver(later).observe(list);
  addEventListener('resize', later);
  strip.addEventListener('transitionend', later);
  new MutationObserver(() => setTimeout(later, 650)).observe(home, { attributes: true, attributeFilter: ['hidden'] });   // the strip slides along with the shelf's sidebar

  tabbar.onState(({ tabs }) => {
    list.replaceChildren(...tabs.map((t) => {
      const d = el('div', { className: 'tab' + (t.active ? ' on' : ''), title: t.title }), x = el('button', { textContent: '✕', title: 'Close tab (Ctrl+W)' });
      d.dataset.id = t.id; d.setAttribute('role', 'tab');
      x.onclick = (e) => { e.stopPropagation(); tabbar.close(t.id); };
      d.onclick = () => tabbar.select(t.id);
      d.onauxclick = (e) => { if (e.button === 1) tabbar.close(t.id); };
      d.append(el('span', { textContent: t.title }), x);
      return d;
    }));
    later();
  });
  tabbar.onFlash((id) => list.querySelector(`[data-id="${id}"]`)?.classList.add('flash'));
  tabbar.ready();
})();
