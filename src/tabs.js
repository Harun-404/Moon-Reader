'use strict';
// One window, many tabs. Each tab is a WebContentsView running the normal viewer page with its own DocSession.
const { BrowserWindow, WebContentsView, dialog, ipcMain, Menu } = require('electron');
const L = require('./splitlayout');
const T = require('./splittree');
const path = require('path');
const fs = require('fs');
// The window manager. Every window is a "workspace" (its own tabs, side-by-side layout, toolbar and dividers); this keeps the list of them,
// sends each message from a page to the workspace that page belongs to, and lets a PDF move to a new window.
function createTabs({ server, store, dataDir, preload, windowOptions, wirePage, paneInset = 8, prewarm = false }) {
  const stateFile = path.join(dataDir, 'tabs.json');
  const workspaces = [], registered = new Set();
  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const alwaysNew = () => { try { return JSON.parse(fs.readFileSync(store.paths.settings, 'utf8').replace(/^\uFEFF/, '')).tabAlwaysNew === true; } catch { return false; } };
  const ownerOf = (wc) => workspaces.find((w) => w.owns(wc)) || workspaces[0];
  function register(ws) {   // one listener per message name, whichever window it comes from
    for (const c of Object.keys(ws.handlers)) {
      if (registered.has(c)) continue;
      registered.add(c);
      ipcMain.on(c, (e, ...a) => { const w = ownerOf(e.sender); if (w && w.handlers[c]) w.handlers[c](e, ...a); });
    }
  }
  const shared = {
    async spawn(file, bounds) {   // a new window with this PDF in it
      const ws = workspace({ secondary: true, onClosed: () => { const i = workspaces.indexOf(ws); if (i > 0) workspaces.splice(i, 1); } });
      workspaces.push(ws); register(ws);
      await ws.begin(file, bounds);
      return ws;
    },
    others: (me) => workspaces.filter((w) => w !== me),
    // the other window under a screen point; where windows overlap, the one used last is the one you see
    at: (me, x, y) => workspaces.filter((w) => w !== me && w.covers(x, y)).sort((a, b) => b.usedAt() - a.usedAt())[0] || null,
  };
  function workspace(opts = {}) {
  const self = {}, handlers = {};
  let used = Date.now(), foreign = null;   // when this window last had focus; the other window our dragged tab is over
  const ipcMain = { on: (c, f) => { handlers[c] = f; } };   // inside a workspace, messages are collected and sent on by the coordinator above
  let win = null, tabs = [], active = null, closing = false, ready = null;
  const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; } };
  const settings = () => readJson(store.paths.settings);
  const alive = () => win && !win.isDestroyed();
  // Panes work like Obsidian's. The window holds a tree of PANES (src/splittree.js: rows and columns, each with its shares of the space). A pane is a
  // GROUP of tabs and shows one of them, and every pane draws its own tab strip along its top edge (www/tabstrip.js, inside the pane's page).
  // While there is more than one pane they lose their toolbar: ONE shared toolbar (`chrome`, a view across the top that mirrors the focused pane's
  // toolbar and passes clicks back to it) serves them all, and a thin `divider` view sits between neighbours so their sizes can be dragged.
  // A tab dragged from a strip lands in another pane's strip (it joins that pane's tabs where the pointer is), in the middle of a pane (it joins the end
  // of its tabs) or on its left / right / top / bottom edge (it gets a pane of its own there): see "drop zones" below. A pane left with no tabs closes.
  let shelfWarm = 0;
  let shelf = null;   // side by side: the Library is a view of its own, above everything (see openShelf)
  let tree = null, geo = null, chrome = null, drag = null, tdrag = null, overlay = null, hint = null;
  const groups = new Map();   // pane id -> { id, tabs: [tab ids, in strip order], sel: the tab it shows }
  let gseq = 0;
  const dividers = [];
  const CHROME_H = 42, STRIP_H = 36;
  const INSET = paneInset, RADIUS = 10;   // side by side the panes are rounded cards floating on the window colour: INSET px from the window's left / right / bottom edge
  // ---- smooth pane transitions -------------------------------------------------------------------------------------
  // Panes are native views, not DOM, so "animating" them means re-issuing setBounds a few dozen times a second while we
  // tween from where a view actually is right now to where it is headed. Only used for layout() calls that follow a
  // deliberate action (split, move, close) -- a window resize or a divider drag stays 1:1 with the pointer.
  const ANIM_MS = 0;   // 0 = panes snap to their place in one step. Tweening resized every PDF page ~14 times per move, and each resize re-lays out and re-renders it: that was the lag.
  let animTimer = null, lastOn = [];
  const stopAnim = () => { if (animTimer) { clearInterval(animTimer); animTimer = null; } };
  const ease = (t) => 1 - (1 - t) ** 3;
  const round = (r) => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
  const lerpRect = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, width: a.width + (b.width - a.width) * t, height: a.height + (b.height - a.height) * t });
  const boundsOf = (view) => { try { return view.getBounds(); } catch { return null; } };
  const byId = (id) => tabs.find((t) => t.id === id);
  const origin = () => new URL(server.urlFor({ token: '' })).origin;
  const chromeAlive = () => !!chrome && !chrome.wc.isDestroyed();
  // Once a tab's page is destroyed, Electron 42 sets `view.webContents` to undefined, so reading it off a tab that is closing (or already closed) throws.
  // That exception used to abort activate() half-way when the tab you were in was closed: the next tab was shown but never loaded, focused or announced,
  // which is a blank black window with no tab strip. Every access goes through wcOf(), which returns null for a page that is gone.
  const wcOf = (t) => { try { const wc = t && t.wc; return wc && !wc.isDestroyed() ? wc : null; } catch { return null; } };

  // ---- panes: groups of tabs ----------------------------------------------------------------------------------------
  const grp = (gid) => groups.get(gid) || null;
  const groupIds = () => (tree ? T.leaves(tree) : []);
  const splitting = () => groupIds().length > 1;
  // A tab's page is always told at load time that it is a pane (&split=1): the shared toolbar is the ONLY toolbar, with one PDF as with several, so a PDF page
  // never draws one of its own (not even for the moment before the window's first 'tabs:pane' message reaches it). `joining` is kept for the callers' sake.
  const pageUrl = (s, extra, joining) => server.urlFor(s, '&split=1' + (extra || ''));
  const selOf = (g) => (g && (byId(g.sel) || byId(g.tabs[0]))) || null;
  const tabsOf = (g) => (g ? g.tabs.map(byId).filter(Boolean) : []);
  function newGroup(ids = [], sel) {
    const g = { id: 'g' + (++gseq), tabs: ids.slice(), sel: sel || ids[0] || null };
    groups.set(g.id, g);
    return g;
  }
  // The tabs that are ON SCREEN right now: the one each pane shows.
  const visiblePanes = () => {
    const out = [];
    for (const gid of groupIds()) { const g = grp(gid), s = g && byId(g.sel); if (s) out.push(s); }
    return out.length ? out : [active].filter(Boolean);
  };
  const visibleIds = () => new Set(visiblePanes().map((x) => x.id));
  // `holds`: tabs that stay on screen, on top, while the tab that replaces them gets ready underneath (see activate): the swap is a clean cut to a finished page.
  const holds = new Set();
  let swapSeq = 0;
  const applyVisibility = () => {
    const on = visiblePanes();
    for (const x of tabs) try { x.view.setVisible(on.includes(x) || holds.has(x)); } catch {}
    for (const g of groups.values()) if (!g.swap) g.shown = g.sel;   // what each pane really shows
  };
  // A tab leaves its pane (it is closing, or moving to another). A pane left with no tabs closes, and its space goes to its neighbours.
  // Returns the tab that stands in for it: the neighbour in the same strip, or the one the pane next door shows.
  function leaveGroup(t) {
    const g = grp(t.gid); if (!g) return null;
    const gi = g.tabs.indexOf(t.id);
    g.tabs = g.tabs.filter((id) => id !== t.id);
    let near = byId(g.tabs[gi]) || byId(g.tabs[gi - 1]) || null;
    if (g.sel === t.id) g.sel = near ? near.id : null;
    if (!g.tabs.length && groupIds().length > 1) {
      const ids = groupIds(), k = ids.indexOf(g.id), next = grp(ids[k + 1]) || grp(ids[k - 1]);
      tree = T.remove(tree, g.id); groups.delete(g.id);
      near = selOf(next);
    }
    t.gid = null;
    return near;
  }
  // May `t` (an existing tab, or null for one that is about to be made) get a pane of its own beside pane `targetGid`?
  function canSplit(t, targetGid) {
    const src = t && grp(t.gid), emptied = !!src && src.tabs.length === 1;
    if (t && t.gid === targetGid && emptied) return false;   // already alone in that pane: there is nothing to split off
    return groupIds().length - (emptied ? 1 : 0) + 1 <= L.MAX_PANES;
  }
  // Where a tab that is being made goes: in a pane of its own beside `place.anchor`'s pane, or at the end of the strip of pane `gid`.
  function seat(t, place, gid) {
    if (place && place.anchor && grp(place.anchor.gid) && T.ZONES.includes(place.zone) && canSplit(null, place.anchor.gid)) {
      const ng = newGroup([t.id], t.id);
      tree = T.insert(tree, place.anchor.gid, ng.id, place.zone);
      t.gid = ng.id;
      return true;
    }
    const g = grp(gid) || grp(active && active.gid) || grp(groupIds()[0]);
    t.gid = g.id; g.tabs.push(t.id);
    if (!g.sel) g.sel = t.id;
    return false;
  }

  function publish() {
    if (!alive() || closing) return;
    const max = win.isMaximized();
    for (const t of tabs) {   // every page draws the strip of its own pane
      const wc = wcOf(t); if (!wc) continue;
      const g = grp(t.gid), sel = (g && g.sel) || (active && active.id);
      wc.send('tabs:state', { tabs: tabsOf(g).map((x) => ({ id: x.id, active: x.id === sel, title: x.s.cur ? path.basename(x.s.cur) : 'Library' })) });
      wc.send('win:max-changed', max);
    }
    if (chromeAlive()) chrome.wc.send('win:max-changed', max);
    if (!opts.secondary) try { fs.writeFileSync(stateFile, JSON.stringify({ files: tabs.map((t) => t.s.cur).filter(Boolean), active: active && active.s.cur })); } catch {}   // only the first window is remembered
  }
  const run = (t, js) => { const wc = wcOf(t); if (!wc) return; wc.executeJavaScript(js).catch(() => {}); };
  const show = (t, flash, slide) => { if (t.s.cur) run(t, `window.mrTab&&window.mrTab.show(${!!flash},${!!slide})`); };
  function arrive(t) { const slide = t !== active && !!t.s.cur; if (slide) run(t, 'window.mrTab&&window.mrTab.park&&window.mrTab.park()'); activate(t); show(t, true, slide); const wc = wcOf(t); if (wc) wc.send('tabs:flash', t.id); }   // "it is already open"
  function ensureChrome() {
    if (chromeAlive()) return chrome;
    const view = new WebContentsView({ webPreferences: windowOptions.webPreferences });
    view.setBackgroundColor('#121214');
    const wc = view.webContents;
    chrome = { view, wc, height: CHROME_H };
    win.contentView.addChildView(view);
    wirePage(wc, win);
    wc.on('before-input-event', keys);
    wc.on('destroyed', () => { if (chrome && chrome.wc === wc) chrome = null; });
    wc.loadURL(`${origin()}/chrome.html`).catch(() => {});
    return chrome;
  }

  // Window-drag areas of a view underneath still swallow clicks on the views above it, so the covered toolbar gives its drag areas up.
  const coverChrome = (on) => { for (const wc of [chromeAlive() ? chrome.wc : null, ...tabs.map(wcOf)]) if (wc) wc.executeJavaScript(`document.documentElement.classList.toggle('covered',${!!on})`).catch(() => {}); };

  // ---- the Library view ------------------------------------------------------------------------------------------------
  // Side by side, the Library is a native view of its own: window-sized, transparent, above everything. The panes, the shared toolbar and the dividers are
  // never resized, raised or re-ordered for it, so nothing underneath can flicker, jump or change size; the page in that view slides the shelf in and out.
  // It is made once per window and kept: while closed it is parked outside the window (moving a view needs no new picture from its page).
  const shelfBox = (open, w, h) => { const b = w ? { width: w, height: h } : win.getContentBounds(); return { x: open ? 0 : -20000, y: 0, width: b.width, height: b.height }; };
  async function ensureShelf() {
    if (shelf && !shelf.wc.isDestroyed()) return shelf;
    const view = new WebContentsView({ webPreferences: windowOptions.webPreferences });
    view.setBackgroundColor('#00000000');
    const s = server.newSession(win); s.shelf = true;
    const wc = view.webContents, sh = { view, wc, s, open: false, hiding: false, target: null, safeT: 0, ready: null };
    shelf = sh;
    try { view.setBounds(shelfBox(false)); } catch {}
    win.contentView.addChildView(view);
    wirePage(wc, win);
    wc.on('before-input-event', keys);
    wc.on('destroyed', () => { try { server.dropSession(s); } catch {} if (shelf === sh) shelf = null; });
    sh.ready = new Promise((res) => { let d = false; const fin = (v) => { if (!d) { d = true; res(v); } }; wc.on('did-finish-load', () => fin(true)); setTimeout(() => fin(false), 8000); });
    wc.loadURL(server.urlFor(s, '&shelf=1')).catch(() => {});
    return sh;
  }
  const soloEmpty = (t) => !splitting() && tabs.length === 1 && tabs[0] === t && !t.s.cur;
  async function openShelf(t) {
    if (!alive() || !t || !tabs.includes(t) || !(t.s.cur || soloEmpty(t))) return;
    const sh = await ensureShelf();
    if (sh.open || !(await sh.ready) || !alive() || !tabs.includes(t)) return;
    sh.open = true; sh.hiding = false; sh.noPark = false; sh.target = t; sh.s.shelfFor = t.s;
    clearTimeout(sh.safeT);
    sh.view.setBounds(shelfBox(true)); win.contentView.addChildView(sh.view); coverChrome(true);   // on top of everything, the one and only change to the window's views
    sh.wc.send('shelf:show', { has: !!t.s.cur, id: t.s.id });
    sh.wc.focus();
  }
  // Settings, side by side: the same window-sized view with only the panel showing, under the shared toolbar's button.
  async function openSettings(t, at) {
    if (!alive() || !t || !tabs.includes(t) || !splitting()) return;
    const sh = await ensureShelf();
    if (sh.open || !(await sh.ready) || !alive() || !tabs.includes(t)) return;
    sh.open = true; sh.hiding = false; sh.noPark = false; sh.target = t; sh.s.shelfFor = t.s;
    clearTimeout(sh.safeT);
    sh.view.setBounds(shelfBox(true)); win.contentView.addChildView(sh.view); coverChrome(true);
    const num = (v) => (Number.isFinite(+v) ? +v : 0);
    sh.wc.send('settings:show', at ? { x: num(at.x), y: num(at.y) } : null);
    sh.wc.focus();
  }
  // asks the Library page to slide away; it answers 'shelf:closed' when it has (and the safety timer is only for a page that never answers)
  function closeShelf() {
    const sh = shelf;
    if (!sh || !sh.open || sh.hiding) return;
    sh.hiding = true;
    try { sh.wc.send('shelf:hide'); } catch {}
    clearTimeout(sh.safeT); sh.safeT = setTimeout(finishShelf, 1500);
  }
  function finishShelf() {
    const sh = shelf;
    if (!sh || !sh.open) return;
    clearTimeout(sh.safeT); coverChrome(false); sh.open = false; sh.hiding = false; sh.target = null; sh.s.shelfFor = null;
    const parked = sh.parked; sh.parked = null;
    try { sh.view.setBounds(shelfBox(false)); } catch {}
    const f = active && tabs.includes(active) ? active : null, wc = f && wcOf(f);
    if (wc) wc.focus();   // keys go back to the reader
    if (parked && tabs.includes(parked)) show(parked, false, true);   // the strip slides back in (viewIn); a tab that is no longer the open one just ends its park by itself
  }
  // A PDF chosen on the Library view. Returns true (handled), or 'hold' (the Library stays until the new tab is on screen; the window then closes it).
  function routeFromShelf(s, file, wait) {
    const sh = shelf;
    if (!sh || sh.s !== s) return false;
    const own = sh.target && tabs.includes(sh.target) ? sh.target : null, always = settings().tabAlwaysNew === true;
    const later = (fn) => { if (wait > 0) setTimeout(fn, wait); else fn(); };
    if (own && !own.s.cur) {   // an empty tab: the PDF loads underneath, and the Library slides away once it is painted
      sh.noPark = true; clearTimeout(sh.safeT); sh.safeT = setTimeout(closeShelf, 10000);
      own.s.setCurrent(file).then(() => store.addRecent(file)).then(() => own.wc.loadURL(pageUrl(own.s))).then(() => Promise.race([own.wc.executeJavaScript('window.mrTab.painted()').catch(() => {}), new Promise((r) => setTimeout(r, 1500))])).then(() => { publish(); closeShelf(); }).catch(() => closeShelf());
      return 'hold';
    }
    const safety = (ms) => { clearTimeout(sh.safeT); sh.safeT = setTimeout(() => { closeShelf(); }, ms); };   // the page normally closes the shelf itself; this is only for a path where it does not
    if (!own || (!always && same(own.s.cur, file))) { safety(1500); return true; }   // back to the PDF that is already here: only the shelf moves
    const other = !always && tabs.find((t) => same(t.s.cur, file));
    if (other) { sh.noPark = true; safety(Math.max(0, wait) + 1500); later(() => { if (tabs.includes(other)) arrive(other); }); return true; }   // open in another tab: it takes over as the shelf leaves
    safety(10000);
    add(file, { group: own.gid }).then(() => { if (shelf === sh && sh.open) { try { win.contentView.addChildView(sh.view); } catch {} closeShelf(); } }).catch(() => closeShelf());   // the new tab raises itself; the Library goes back on top at once and leaves when it is on screen
    return 'hold';
  }
  function ensureDividers(n) {
    while (dividers.length < n) {
      const i = dividers.length, view = new WebContentsView({ webPreferences: windowOptions.webPreferences });
      view.setBackgroundColor('#121214');
      win.contentView.addChildView(view);
      const wc = view.webContents, d = { view, wc, dir: '' };
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('did-finish-load', () => { d.dir = ''; layout(); });   // the page is told which way it resizes once it is there to hear it
      wc.loadURL(`${origin()}/divider.html?i=${i}`).catch(() => {});
      dividers.push(d);
    }
  }
  // `animate`: tween every pane (and the toolbar bar, and the dividers) from where it is now to where this layout puts it,
  // instead of snapping -- used after a deliberate layout change (split / move / close). A window resize or a live divider
  // drag calls this with no argument and stays instant, so it never lags behind the pointer.
  function layout(animate) {
    if (!alive()) return;
    animate = animate && ANIM_MS > 0;
    stopAnim();
    const { width, height } = win.getContentBounds();
    const side = splitting(), on = visiblePanes(), onIds = on.map((x) => x.id);
    const bars = true;   // the shared toolbar is the only toolbar: on screen with one PDF as with several (`side` is only about several panes: gaps, dividers, rounded corners)
    const prevSet = new Set(lastOn);
    const tweenIds = animate ? onIds.filter((id) => prevSet.has(id)) : [];
    const fromTab = {}; for (const id of tweenIds) { const b = boundsOf(byId(id).view); if (b) fromTab[id] = b; }
    const fromChrome = animate && chromeAlive() && bars && lastOn.length > 1 ? boundsOf(chrome.view) : null;
    const prevDividerBounds = animate ? dividers.map((d) => boundsOf(d.view)) : [];

    let top = 0;
    geo = null;
    {
      const c = ensureChrome(); top = c.height;
      const m = side ? INSET : 0;   // the panes keep their normal margins while one of them is raised to the full window: the others must not grow, shift or lose their rounded corners under it; one pane alone fills the window under the toolbar
      geo = T.layout(tree, { x: m, y: top, width: Math.max(0, width - 2 * m), height: Math.max(0, height - top - m) }, L.GAP);
      c.view.setVisible(true);
      ensureDividers(geo.dividers.length);
    }

    const toChrome = bars ? { x: 0, y: 0, width, height: top } : null;
    const whole = { x: 0, y: 0, width, height };
    // a tab that is not showing sits under the one that is, in the same box
    const toTab = {}; for (const t of tabs) toTab[t.id] = !t.gid ? { x: -20000, y: 0, width, height } : geo.rects[t.gid] ? geo.rects[t.gid] : whole;
    const toDividers = bars ? geo.dividers.map((d) => d.rect) : [];

    for (const t of tabs) if (!tweenIds.includes(t.id)) { try { t.view.setBounds(round(toTab[t.id])); } catch {} }
    for (const t of tabs) {   // rounded corners only for a pane that is one of several (not alone)
      const r = side && t.gid && INSET ? RADIUS : 0;
      if ((t.rad || 0) !== r) { t.rad = r; try { t.view.setBorderRadius(r); } catch {} }
    }
    if (!(fromChrome && toChrome)) { if (toChrome) try { chrome.view.setBounds(round(toChrome)); } catch {} }
    dividers.forEach((d, i) => {
      try {
        const g = bars && geo.dividers[i];
        if (g) {
          d.view.setVisible(true);
          if (!(animate && prevDividerBounds[i])) d.view.setBounds(g.rect);
          if (d.dir !== g.dir) { d.dir = g.dir; if (!d.wc.isDestroyed()) d.wc.send('divider:dir', g.dir); }
        } else d.view.setVisible(false);
      } catch {}
    });

    if (tweenIds.length || (fromChrome && toChrome)) {
      const t0 = Date.now();
      animTimer = setInterval(() => {
        const p = ease(Math.min(1, (Date.now() - t0) / ANIM_MS));
        for (const id of tweenIds) { const f = fromTab[id], tgt = toTab[id]; if (f && tgt) try { byId(id).view.setBounds(round(lerpRect(f, tgt, p))); } catch {} }
        if (fromChrome && toChrome) try { chrome.view.setBounds(round(lerpRect(fromChrome, toChrome, p))); } catch {}
        if (prevDividerBounds.length === toDividers.length) toDividers.forEach((r, i) => { const f = prevDividerBounds[i]; if (f && r) try { dividers[i].view.setBounds(round(lerpRect(f, r, p))); } catch {} });
        if (p >= 1) stopAnim();
      }, 16);
    }

    lastOn = onIds;
    if (prewarm && !shelf && !shelfWarm) shelfWarm = setTimeout(() => { shelfWarm = 0; if (alive() && !shelf) ensureShelf().catch(() => {}); }, 2500);   // the Library page is loaded in the background once panes are side by side, so the first open does not wait for it
    if (shelf && !shelf.wc.isDestroyed()) { try { shelf.view.setBounds(shelfBox(shelf.open, width, height)); if (shelf.open) win.contentView.addChildView(shelf.view); } catch {} }   // the Library view follows the window and stays on top while open
    for (const t of tabs) {
      const i = onIds.indexOf(t.id);
      const pr = t.gid && geo.rects[t.gid];
      const info = { id: t.id, split: i >= 0, multi: side, active: t === active, x: pr ? Math.round(pr.x) : 0, y: pr ? Math.round(pr.y) : 0 };   // split: this page is on screen and hands its toolbar to the shared one (always, even alone); multi: there are several panes
      const sig = JSON.stringify(info);
      if (t.paneSig !== sig) { t.paneSig = sig; const wc = wcOf(t); if (wc) wc.send('tabs:pane', info); }
    }
  }
  // `before`: the tabs that were showing before the change that led here (so a pane that was only just uncovered is told to show its PDF)
  function activate(t, animate, before) {
    if (!t || !alive()) return;
    before = before || visibleIds();
    const prev = active, g = grp(t.gid);
    // Switching tabs inside a pane: the tab that is on screen stays there, on top, until the new one has a finished picture (a tab restored at launch has to
    // load first). Showing the new view at once showed a blank or half-drawn page for a moment, and its fade-in then ran on frames nobody saw.
    const from = g && !closing && g.shown && g.shown !== t.id ? byId(g.shown) : null;
    const hold = from && from !== t && tabs.includes(from) && !from.lazy && wcOf(from) ? from : null;
    active = t;
    if (g) g.sel = t.id;
    if (hold) { holds.add(hold); g.swap = ++swapSeq; }
    applyVisibility();
    if (hold) { try { win.contentView.addChildView(hold.view); } catch {} }
    layout(animate);
    for (const x of visiblePanes()) { if (x === t) continue; if (x.lazy) loadLazy(x); else if (!before.has(x.id)) show(x); }
    // The tab we just left may still have its bookshelf open (or be halfway through closing it). Settle it now, out of sight,
    // so it does not slide away in front of the person when they come back to it.
    if (!hold && prev && prev !== t && !visiblePanes().includes(prev)) run(prev, 'window.mrTab&&window.mrTab.leave()');
    const wc = wcOf(t);
    if (wc) wc.focus();
    if (hold) swapTo(t, hold, g, g.swap);
    else if (t.lazy) loadLazy(t);   // restored at launch but never looked at: its page loads (and opens its PDF) only now
    else {
      run(t, 'window.mrTab&&window.mrTab.sync()');   // settings changed in another tab
      show(t);   // a PDF tab always shows its PDF, not the bookshelf
    }
    publish();
  }
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  async function swapTo(t, hold, g, seq) {
    const wc = wcOf(t);
    try {
      if (!wc) return;
      if (t.lazy) await Promise.race([Promise.resolve(loadLazy(t)).then(() => wc.executeJavaScript('window.mrTab.painted()')), pause(3000)]);   // load it underneath, then wait for its first picture
      else await Promise.race([wc.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))'), pause(1200)]);   // it was hidden: let it paint now that it is shown
    } catch {}
    if (!alive() || g.swap !== seq) return;   // a newer switch took over
    holds.delete(hold); g.swap = 0;
    applyVisibility();
    if (tabs.includes(hold) && !visiblePanes().includes(hold)) run(hold, 'window.mrTab&&window.mrTab.leave()');
    if (tabs.includes(t)) { run(t, 'window.mrTab&&window.mrTab.sync()'); show(t); }
  }
  // A tab restored at launch is created but not loaded: with 5 tabs open last time, starting Moon Reader used to start 5 pages, 5 PDF parsers
  // and 5 sets of render workers at once. Now only the tab you land on does; the rest load the moment you click them.
  function loadLazy(t) {
    if (!t.lazy) return;
    t.lazy = false;
    const wc = wcOf(t);
    if (!wc) return;
    if (t.s.cur) store.addRecent(t.s.cur).catch(() => {});
    return wc.loadURL(pageUrl(t.s)).catch(() => {});
  }
  // opts.group: the pane whose strip the new tab joins (default: the pane you are in). opts.place { anchor, zone }: a pane of its own beside the anchor's.
  async function add(file, opts = {}) {
    const view = new WebContentsView({ webPreferences: windowOptions.webPreferences });
    view.setBackgroundColor('#121214');
    const s = server.newSession(win);
    const t = { id: s.token.slice(0, 12), s, view, wc: view.webContents, gid: null };
    tabs.push(t);
    if (opts.lazy) t.lazy = true;
    // A new pane appears when its page is ready, not before: until then it waits off-screen (still painting), so nobody watches an empty box while the page loads.
    const deferred = !!opts.place && !opts.lazy;
    let ownPane = deferred ? false : seat(t, opts.place, opts.group);
    if (file) { await s.setCurrent(file); if (!opts.lazy) await store.addRecent(file); }
    s.onChange = publish;
    const wc = view.webContents;
    win.contentView.addChildView(view, 0);
    layout();
    wirePage(wc, win);
    wc.on('before-input-event', keys);
    wc.on('focus', () => { const g = grp(t.gid); if (active !== t && splitting() && g && g.sel === t.id) { active = t; publish(); layout(); } });   // the pane you click owns the toolbar
    wc.on('did-finish-load', () => { t.paneSig = ''; layout(); });
    wc.on('will-prevent-unload', (e) => {
      activate(t);
      const c = dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Close tab', 'Stay'], defaultId: 1, cancelId: 1, title: 'Moon Reader', message: 'This PDF has unsaved changes.', detail: 'Close anyway? Unsaved edits may be lost.' });
      if (c === 0) e.preventDefault(); else closing = false;
    });
    wc.on('destroyed', () => removed(t));
    if (opts.lazy) { publish(); return t; }   // created, not loaded: see loadLazy()
    const first = !active;
    if (first) activate(t); else publish();
    await wc.loadURL(pageUrl(s, '', !!opts.place));
    const painted = wc.executeJavaScript('window.mrTab.painted()').catch(() => {});
    await Promise.race([painted, new Promise((r) => setTimeout(r, 1500))]);
    if (first && !file && alive() && soloEmpty(t)) openShelf(t).catch(() => {});
    if (first || !alive() || !tabs.includes(t)) return t;
    if (deferred) ownPane = seat(t, opts.place, opts.group);   // now it takes its place
    win.contentView.addChildView(view);   // raise it above the others
    activate(t, ownPane);
    wc.executeJavaScript('window.mrTab.enter()').catch(() => {});
    return t;
  }
  function removed(t) {
    const i = tabs.indexOf(t);
    if (i < 0) return;
    const before = visibleIds();
    tabs.splice(i, 1);
    if (shelf && shelf.target === t) { shelf.target = null; closeShelf(); }
    const near = leaveGroup(t);
    if (tdrag && tdrag.id === t.id) endTabDrag();
    try { server.dropSession(t.s); } catch {}
    if (!alive()) return;
    try { win.contentView.removeChildView(t.view); } catch {}
    if (!tabs.length) {
      if (closing || opts.secondary) return win.destroy();   // the window's own close button (or the last tab of an extra window)
      active = null; add(null);            // the last tab was closed: stay open, on the bookshelf (an empty Library tab)
      return;
    }
    if (closing) return closeTab(tabs[0]);
    if (active === t) activate((near && tabs.includes(near) ? near : null) || tabs[Math.min(i, tabs.length - 1)], true, before);
    else {   // a tab in another pane (or a hidden one) went: that pane may now show a different tab, or be gone
      applyVisibility(); layout(true);
      for (const x of visiblePanes()) { if (x.lazy) loadLazy(x); else if (!before.has(x.id)) show(x); }
      publish();
    }
  }
  const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]);
  const closingNow = new Set();
  async function closeTab(t) {
    if (!t || closingNow.has(t)) return;
    if (!closing && !opts.secondary && tabs.length === 1 && !t.s.cur) return;   // the only tab is already the empty bookshelf: nothing left to close (the window's X still quits)
    closingNow.add(t);
    try {
      const wc = wcOf(t);
      if (!wc) return;
      let saved = true, clean = false;
      const last = !closing && !opts.secondary && tabs.length === 1 && !!t.s.cur;
      if (!t.lazy) {
        // a page that is busy (or stuck) must not hold the whole app: give the save a generous but limited time
        try { saved = await withTimeout(wc.executeJavaScript('window.mrTab?window.mrTab.flush():true'), 10000, true); } catch {}
        if (saved === false) { closing = false; return activate(t); }   // save failed: keep the tab
        // with nothing unsaved, let the page stop its renderers and timers first, so closing it is quick instead of one big teardown
        if (!last) try { clean = await withTimeout(wc.executeJavaScript('window.mrTab?window.mrTab.prepareClose():false'), 1500, false); } catch {}
      }
      // The last PDF tab does not close. The Library view slides in over the PDF, and only then, out of sight, the tab is emptied.
      if (last) {
        await t.s.setCurrent(null);
        t.lazy = false; closingNow.delete(t); publish();
        await openShelf(t).catch(() => {});
        await new Promise((r) => setTimeout(r, 600));
        if (!t.s.cur && tabs.includes(t)) wc.loadURL(pageUrl(t.s)).catch(() => {});
        return;
      }
      wc.close({ waitForBeforeUnload: true });
      // still alive well after being asked to close and the page does not respond: drop the stuck renderer (nothing is unsaved: it was flushed above)
      if (clean) setTimeout(() => {
        try { if (!wc.isDestroyed() && tabs.includes(t)) { wc.forcefullyCrashRenderer(); setTimeout(() => { try { if (!wc.isDestroyed()) wc.close(); } catch {} }, 300); } } catch {}
      }, 6000);
    } finally { setTimeout(() => closingNow.delete(t), 8000); }
  }
  // Ctrl+Tab goes round the tabs of the pane you are in, like Obsidian
  function cycle(step) {
    const ts = tabsOf(grp(active && active.gid));
    if (ts.length > 1) activate(ts[(ts.indexOf(active) + step + ts.length) % ts.length]);
  }
  // With one pane, a new tab is the Library sliding over the PDF; the tab itself appears when a PDF is chosen.
  function newTab(t) {
    if (t && !splitting()) openShelf(t).catch(() => {});
    else add(null, { group: t && t.gid });
  }
  function keys(e, i) {
    if (i.type !== 'keyDown') return;
    if (!(i.control || i.meta) || i.alt) return;
    const k = i.key.toLowerCase();
    if (k === '\\' || k === '|') splitDirection(active, i.shift ? 'bottom' : 'right').catch(() => {});   // Ctrl+\ : a new pane to the right; with Shift, below
    else if (k === 't') newTab(active); else if (k === 'n' && i.shift) toNewWindow(active, null).catch(() => {}); else if (k === 'w') closeTab(active); else if (k === 'tab') cycle(i.shift ? -1 : 1); else return;
    e.preventDefault();
  }
  // true = handled by another tab, false = the asking tab should open the file itself
  // `wait` (ms): the asking page is playing its bookshelf-close animation; the other tab takes over only after it, so the shelf never just vanishes.
  function route(s, file, wait = 0) {
    if (s && s.shelf) return routeFromShelf(s, file, wait);
    const always = settings().tabAlwaysNew === true;
    const later = (t) => { if (wait > 0) setTimeout(() => { if (tabs.includes(t)) arrive(t); }, wait); else arrive(t); };
    const h = takeHint();   // the file was dropped on the edge of a pane: it opens (or moves) to that side of the pane
    if (h && h.zone === 'window') {   // "open in a new window"
      const o = always ? null : tabs.find((t) => same(t.s.cur, file));
      if (o) { later(o); return true; }
      shared.spawn(file, cascade()).catch((err) => console.error(err));
      return true;
    }
    if (h) {
      const other = always ? null : tabs.find((t) => same(t.s.cur, file));
      if (other !== h.anchor) {
        if (!canSplit(other || null, h.anchor.gid)) { full(h.anchor); if (other) { later(other); return true; } }
        else if (other) { splitTab(other, h.anchor.gid, h.zone); show(other); return true; }
        else { add(file, { place: h }).catch((err) => console.error(err)); return true; }
      }
    }
    const own = tabs.find((t) => t.s === s);
    if (!always) {
      if (own && same(s.cur, file)) { later(own); return true; }
      const other = tabs.find((t) => same(t.s.cur, file));
      if (other && own && !own.s.cur && other !== own && grp(own.gid)) {   // opened from a Library pane: it appears THERE, not in the pane it was already in
        const adopt = () => { if (!tabs.includes(own) || !tabs.includes(other) || !grp(own.gid)) return; moveTab(other, own.gid, grp(own.gid).tabs.indexOf(own.id)); closeTab(own); };
        if (wait > 0) setTimeout(adopt, wait); else adopt();
        return true;
      }
      if (other) { later(other); return true; }
    }
    if (!s.cur) return false;   // an empty Library tab is filled in place
    add(file, { group: own && own.gid });   // a PDF opened from a pane's own tab opens in that pane
    return true;
  }
  function open(file) {   // from Explorer / second launch / startup
    ready = Promise.resolve(ready).then(async () => {
      if (!alive()) await createWindow();
      if (win.isMinimized()) win.restore();
      win.show(); win.focus();
      if (!file) { if (!tabs.length) await add(null); return; }
      const hit = settings().tabAlwaysNew !== true && tabs.find((t) => same(t.s.cur, file));
      if (hit) return arrive(hit);
      const empty = active && !active.s.cur ? active : null;
      closeShelf();
      await add(file);
      if (empty) closeTab(empty);
    }).catch((err) => console.error(err));
    return ready;
  }
  async function createWindow(o = {}) {
    closing = false; tabs = []; active = null; geo = null; chrome = null; overlay = null; dividers.length = 0; drag = null; tdrag = null; hint = null;
    groups.clear(); gseq = 0; lastOn = []; shelf = null;
    tree = T.leaf(newGroup().id);   // one pane to begin with
    win = new BrowserWindow(o.bounds ? { ...windowOptions, ...o.bounds } : windowOptions);
    win.on('closed', () => { if (opts.onClosed) opts.onClosed(); });
    win.on('resize', layout);
    used = Date.now(); win.on('focus', () => { used = Date.now(); });
    win.on('maximize', publish); win.on('unmaximize', publish);
    win.on('page-title-updated', (e) => e.preventDefault());
    win.on('close', (e) => {
      if (!tabs.length) return;
      e.preventDefault();
      if (closing) return;
      publish();   // remember the tabs before they start closing
      closing = true;
      closeTab(tabs[0]);
    });
    win.show();
    // The shared toolbar is made by the window's first layout() and is the only toolbar. Nothing else is loaded in the background: a divider is made when panes first split.
  }
  async function start(file) {
    const last = settings().tabRestore === false ? {} : readJson(stateFile);
    const files = (last.files || []).filter((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } });
    if (files.length) {
      await createWindow();
      for (const f of files) await add(f, { lazy: true });
      activate(tabs.find((t) => same(t.s.cur, last.active)) || tabs[0]);   // loads only this one
    }
    if (file || !files.length) await open(file);
  }

  ipcMain.on('tabs:ready', () => { for (const t of tabs) t.paneSig = ''; publish(); layout(); });
  const full = (me) => run(me, `window.mrTab&&window.mrTab.say('Up to ${L.MAX_PANES} panes fit side by side','bad')`);
  // ---- split / move: the things you can do to panes ---------------------------------------------------------------
  // A new, empty pane (the bookshelf) beside the pane of `me`.
  async function splitDirection(me, zone) {
    if (!me || !tabs.includes(me) || !T.ZONES.includes(zone)) return;
    if (!canSplit(null, me.gid)) return full(me);
    const t = await add(null, { place: { anchor: me, zone } });
    if (t) activate(t, true);
  }
  // The tab `t` gets a pane of its own on the `zone` side of pane `targetGid` (it leaves its old pane, which closes if it was the only tab there).
  function splitTab(t, targetGid, zone) {
    if (!alive() || !t || !tabs.includes(t) || !grp(targetGid) || !T.ZONES.includes(zone) || !canSplit(t, targetGid)) return false;
    const before = visibleIds(), ng = newGroup([t.id], t.id);
    tree = T.insert(tree, targetGid, ng.id, zone);
    leaveGroup(t);
    t.gid = ng.id;
    activate(t, true, before);
    return true;
  }
  // The tab `t` joins the strip of pane `gid` at `index` (the end when there is none); inside its own strip it is just moved along.
  function moveTab(t, gid, index) {
    const dst = grp(gid);
    if (!alive() || !t || !tabs.includes(t) || !dst) return false;
    const before = visibleIds(), at = (n) => (index == null || index < 0 ? n : Math.min(index, n));
    if (t.gid === gid) {
      const from = dst.tabs.indexOf(t.id);
      let to = at(dst.tabs.length); if (to > from) to--;
      if (to === from) return false;
      dst.tabs.splice(from, 1); dst.tabs.splice(to, 0, t.id);
      activate(t, false, before);
      return true;
    }
    leaveGroup(t);   // the pane it came from closes when this was its only tab
    dst.tabs.splice(at(dst.tabs.length), 0, t.id); t.gid = gid;
    activate(t, true, before);
    return true;
  }
  // the focused pane sends its toolbar; the shared toolbar sends clicks back to that pane
  ipcMain.on('split:snap', (e, snap) => { const wc = wcOf(active); if (!chromeAlive() || !wc || e.sender !== wc) return; chrome.wc.send('chrome:snap', snap); });
  ipcMain.on('chrome:relay', (e, m) => {
    if (!chromeAlive() || e.sender !== chrome.wc || !m || typeof m !== 'object') return;
    const wc = wcOf(active); if (!wc) return;
    wc.send('split:relay', m);
    if (m.focus) wc.focus();   // keys (arrows, Ctrl+S, ...) keep going to the PDF, not to the toolbar
  });
  ipcMain.on('chrome:focus', (e) => { if (chromeAlive() && e.sender === chrome.wc) { const wc = wcOf(active); if (wc) wc.focus(); } });
  ipcMain.on('chrome:height', (e, h) => {
    if (!chromeAlive() || e.sender !== chrome.wc) return;
    const v = Math.max(30, Math.min(160, Math.round(+h) || 0));
    if (v && v !== chrome.height) { chrome.height = v; layout(); }
  });
  // dragging a divider: the sizes at the start plus how far the mouse has moved since (sideways for a divider between panes in a row, up / down in a column)
  function dragDivider(i, m) {
    if (i < 0 || !m || !alive()) return;
    const apply = () => {
      if (!drag) return; drag.timer = 0;
      const n = T.nodeAt(tree, drag.path); if (!n || !n.kids) return;
      const min = drag.dir === 'row' ? L.MIN_W : T.MIN_H;
      n.ratios = L.toRatios(L.drag(drag.sizes, drag.k, drag.dx, min)); layout();
    };
    if (m.phase === 'start') {
      const g = geo && geo.dividers[i], pos = g && (g.dir === 'row' ? +m.screenX : +m.screenY);
      if (!splitting() || !g || !Number.isFinite(pos)) return;
      drag = { i, dir: g.dir, path: g.path, k: g.i, x0: pos, dx: 0, sizes: g.sizes.slice(), timer: 0 };
    } else if (m.phase === 'move') {
      const pos = drag && (drag.dir === 'row' ? +m.screenX : +m.screenY);
      if (!drag || drag.i !== i || !Number.isFinite(pos)) return;
      drag.dx = pos - drag.x0;
      if (!drag.timer) drag.timer = setTimeout(apply, 12);   // at most one relayout per frame or so: every pane re-fits its page each time
    } else if (m.phase === 'end') {
      if (drag) { clearTimeout(drag.timer); apply(); drag = null; }
    } else if (m.phase === 'reset') {
      const g = geo && geo.dividers[i], n = g && T.nodeAt(tree, g.path);
      if (n && n.kids) { n.ratios = L.equal(n.kids.length); layout(); }
    }
  }
  ipcMain.on('split:drag', (e, m) => dragDivider(dividers.findIndex((d) => d.wc === e.sender), m));
  // ---- drop zones -----------------------------------------------------------------------------------------------------
  // The strip drags with the mouse (www/tabdrag.js), not with the browser's drag-and-drop, so it keeps working over every pane. The main
  // process knows where every pane is: it works out what is under the pointer and a transparent view above everything (www/dropzones.html)
  // draws what the tab would do:
  //   over a pane's tab strip   -> it joins that strip, at the marked place            (zone 'tabs')
  //   over the middle of a pane -> it joins the end of that pane's strip, the pane lit (zone 'center')
  //   near a pane's edge        -> it gets a pane of its own on that side, the half lit (zone 'left' | 'right' | 'top' | 'bottom')
  const paneRects = () => {   // pane id -> its box, strip included
    const { width, height } = win.getContentBounds();
    if (geo) return geo.rects;
    const g = grp(active && active.gid) || grp(groupIds()[0]);
    return g ? { [g.id]: { x: 0, y: 0, width, height } } : {};
  };
  // where in the strip of pane `gid` a tab dropped `relX` px from the pane's left edge would land (the pages report where their tabs are: tabs:rects)
  function stripSlot(gid, relX) {
    const g = grp(gid), s = selOf(g), rs = s && s.stripRects;
    if (!g || !rs || !rs.length || rs.length !== g.tabs.length || rs.some((r, i) => r.id !== g.tabs[i])) return { index: g ? g.tabs.length : 0, x: null };
    let index = 0; for (const r of rs) if (relX > r.x + r.w / 2) index++;
    const last = rs[rs.length - 1];
    return { index, x: index < rs.length ? rs[index].x : last.x + last.w };
  }
  function ensureOverlay() {
    if (overlay && !overlay.wc.isDestroyed()) return overlay;
    const view = new WebContentsView({ webPreferences: windowOptions.webPreferences });
    view.setBackgroundColor('#00000000');
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.contentView.addChildView(view);
    view.setVisible(false);
    wc.loadURL(`${origin()}/dropzones.html`).catch(() => {});
    overlay = { view, wc };
    return overlay;
  }
  const tabOrChrome = (wc) => tabs.some((t) => t.wc === wc) || (chromeAlive() && chrome.wc === wc);
  // What a drop at (x, y) in this window would do. `t` is the dragged tab, or null when it comes from another window.
  function zoneFor(x, y, t, inside) {
    const d = { zone: null, target: null, index: -1 };
    let rect = null, hl = null, mark = null, note = '';
    const rs = paneRects();
    for (const gid of Object.keys(rs)) { const r = rs[gid]; if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) { d.target = gid; rect = r; break; } }
    if (inside && rect) {
      const sh = Math.min(STRIP_H, rect.height);
      const strip = { x: rect.x, y: rect.y, width: rect.width, height: sh };
      const body = { x: rect.x, y: rect.y + sh, width: rect.width, height: Math.max(0, rect.height - sh) };
      if (y < body.y) {
        const slot = stripSlot(d.target, x - rect.x);
        d.zone = 'tabs'; d.index = slot.index; hl = strip;
        if (slot.x != null) mark = { x: Math.round(rect.x + slot.x), y: rect.y + 5, height: Math.max(0, sh - 10) };
      } else {
        const z = T.zoneAt(body, x, y);
        if (z) {
          if (canSplit(t, d.target)) { d.zone = z; hl = T.zoneRect(body, z); }
          else if (!(t && t.gid === d.target && grp(t.gid).tabs.length === 1)) note = `Up to ${L.MAX_PANES} panes fit side by side`;
        } else if (!t || t.gid !== d.target) { d.zone = 'center'; hl = body; }
      }
    }
    return { ...d, hl, mark, note };
  }
  function tabDragState(x, y) {
    const d = tdrag, t = byId(d.id);
    d.x = x; d.y = y;
    const b = win.getContentBounds(), M = 8;
    d.out = x < -M || y < -M || x > b.width + M || y > b.height + M;   // let go out here and the tab leaves this window
    const z = zoneFor(x, y, t, !d.out && !!t);
    d.zone = z.zone; d.target = z.target; d.index = z.index;
    const sx = x + (b.x || 0), sy = y + (b.y || 0);
    const over = d.out && t && t.s.cur ? shared.at(self, sx, sy) : null;
    if (foreign && foreign !== over) foreign.dragLeave();
    foreign = over;
    const name = (t && t.s.cur ? path.basename(t.s.cur) : 'Library').replace(/\.pdf$/i, '');
    if (over) over.dragOver(sx, sy, name);
    return { rect: z.hl, zone: z.zone, mark: z.mark, note: z.note, out: !over && d.out && tabs.length > 1 && !!(t && t.s.cur), x, y, label: over ? 'Release to move it to that window' : name };
  }
  // ---- a tab from another window over this one ----
  function covers(x, y) {
    if (!alive() || closing || win.isMinimized()) return false;
    const b = win.getContentBounds();
    return x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height;
  }
  function showOverlay() {
    const o = ensureOverlay(), b = win.getContentBounds();
    o.view.setBounds({ x: 0, y: 0, width: b.width, height: b.height });
    win.contentView.addChildView(o.view);   // above the panes, the toolbar and the dividers
    o.view.setVisible(true);
  }
  function dragOver(sx, sy, label) {
    if (!overlay || overlay.wc.isDestroyed() || !overlay.shown) { showOverlay(); overlay.shown = true; }
    const b = win.getContentBounds(), x = sx - b.x, y = sy - b.y, z = zoneFor(x, y, null, true);
    overlay.wc.send('tabdrag:state', { rect: z.hl, zone: z.zone, mark: z.mark, note: z.note, out: false, x, y, label });
  }
  function dragLeave() {
    if (!overlay || overlay.wc.isDestroyed()) return;
    overlay.shown = false; overlay.wc.send('tabdrag:state', null); try { overlay.view.setVisible(false); } catch {}
  }
  // Takes a PDF that another window has just closed. Returns where it would go, worked out before the source changes anything.
  function dropAt(sx, sy) {
    const b = win.getContentBounds(), z = zoneFor(sx - b.x, sy - b.y, null, true);
    return { zone: z.zone, index: z.index, group: z.target, anchor: z.target ? selOf(grp(z.target)) : null };
  }
  async function accept(file, at) {
    if (!alive()) return false;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    if (!alwaysNew() && tabs.some((x) => same(x.s.cur, file))) return reveal(file);
    const g = at.group && grp(at.group) ? at.group : active && active.gid;
    const empty = selOf(grp(g)), edge = at.zone && at.zone !== 'tabs' && at.zone !== 'center';
    const t = await add(file, edge && at.anchor && tabs.includes(at.anchor) ? { place: { anchor: at.anchor, zone: at.zone } } : { group: g });
    if (!t || !tabs.includes(t)) return false;
    if (at.zone === 'tabs' && grp(g)) moveTab(t, g, at.index);
    if (!edge && empty && empty !== t && !empty.s.cur) closeTab(empty);   // a Library tab that was only holding the place
    return true;
  }
  function tabDragMove(x, y) {
    if (!tdrag || !alive() || !overlay || overlay.wc.isDestroyed()) return;
    overlay.wc.send('tabdrag:state', tabDragState(x, y));
  }
  function endTabDrag() {
    tdrag = null;
    if (foreign) { foreign.dragLeave(); foreign = null; }
    if (overlay && !overlay.wc.isDestroyed()) { overlay.wc.send('tabdrag:state', null); try { overlay.view.setVisible(false); } catch {} }
  }
  const toContent = (m) => { const b = win.getContentBounds(); return [(+m.x) - (b.x || 0), (+m.y) - (b.y || 0)]; };
  ipcMain.on('tabdrag:start', (e, m) => {
    if (!alive() || !m || !tabOrChrome(e.sender) || (tabs.length < 2 && !shared.others(self).length) || !byId(m.id) || !Number.isFinite(+m.x) || !Number.isFinite(+m.y)) return;
    showOverlay();
    tdrag = { id: m.id, zone: null, target: null, index: -1 };
    tabDragMove(...toContent(m));
  });
  ipcMain.on('tabdrag:move', (e, m) => { if (tdrag && m && tabOrChrome(e.sender) && Number.isFinite(+m.x) && Number.isFinite(+m.y)) tabDragMove(...toContent(m)); });
  ipcMain.on('tabdrag:end', (e, m) => {
    if (!tdrag || !tabOrChrome(e.sender)) return;
    if (m && Number.isFinite(+m.x) && Number.isFinite(+m.y)) { const [x, y] = toContent(m); tabDragState(x, y); }
    const { id, target, zone, out, index } = tdrag, t = byId(id);
    const dest = out && m && t && t.s.cur ? shared.at(self, +m.x, +m.y) : null;
    const at = dest && dest.dropAt(+m.x, +m.y);
    endTabDrag();
    if (dest) toWindow(t, dest, at).catch(() => {});
    else if (out && m) toNewWindow(t, { x: +m.x, y: +m.y }).catch(() => {});
    else if (t && target && zone) { if (zone === 'tabs' || zone === 'center') moveTab(t, target, zone === 'tabs' ? index : -1); else splitTab(t, target, zone); }
  });
  ipcMain.on('tabdrag:cancel', (e) => { if (tdrag && tabOrChrome(e.sender)) endTabDrag(); });
  // each page tells where the tabs of its strip are, so a drag can show (and work out) the place a tab would take
  ipcMain.on('tabs:rects', (e, list) => {
    const t = tabs.find((x) => x.wc === e.sender);
    if (!t || !Array.isArray(list)) return;
    t.stripRects = list.slice(0, 64).map((r) => ({ id: String(r && r.id), x: +(r && r.x), w: +(r && r.w) })).filter((r) => Number.isFinite(r.x) && Number.isFinite(r.w));
  });
  // A PDF dropped from Explorer or from the shelf on the edge of a pane: the page says which side first, then opens the file the usual way,
  // and route() above puts the new tab there.
  ipcMain.on('tabs:place', (e, zone) => {
    const me = tabs.find((t) => t.wc === e.sender);
    hint = me && (T.ZONES.includes(zone) || zone === 'window') ? { anchor: me, zone, at: Date.now() } : null;
  });
  function takeHint() { const h = hint; hint = null; return h && Date.now() - h.at < 20000 && tabs.includes(h.anchor) ? h : null; }
  // ---- more than one window ------------------------------------------------------------------------------------------------
  // A PDF moves to a window of its own by being closed here (which saves it first) and opened there: the page and its state belong to one window.
  const cascade = () => { const b = win.getBounds(); return { x: b.x + 40, y: b.y + 40, width: b.width, height: b.height }; };
  // Closes the tab here (which saves it). True once the PDF has really left this window.
  async function release(t) {
    const file = t.s.cur, gone = () => !tabs.includes(t) || t.s.cur !== file;   // the first window keeps its last tab, as the bookshelf
    await closeTab(t);
    for (let i = 0; i < 50 && !gone(); i++) await new Promise((r) => setTimeout(r, 60));
    return gone();   // false: unsaved changes were kept, so nothing moves
  }
  async function toWindow(t, dest, at) {
    if (!t || !alive() || !tabs.includes(t) || !t.s.cur) return false;
    const file = t.s.cur, b = win.getBounds();
    if (!(await release(t))) return false;
    if (await dest.accept(file, at)) return true;
    await shared.spawn(file, { x: b.x, y: b.y, width: b.width, height: b.height });   // that window went away meanwhile: the PDF must not vanish
    return false;
  }
  async function toNewWindow(t, at) {
    if (!t || !alive() || !tabs.includes(t) || !t.s.cur || tabs.length < 2) return false;
    const file = t.s.cur, b = win.getBounds();
    if (!(await release(t))) return false;
    await shared.spawn(file, at ? { x: Math.round(at.x - 140), y: Math.round(at.y - 16), width: b.width, height: b.height } : cascade());
    return true;
  }
  function reveal(file) {   // this window already has the file: bring it up
    const t = tabs.find((x) => same(x.s.cur, file));
    if (!t || !alive()) return false;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus(); arrive(t);
    return true;
  }
  ipcMain.on('tabs:menu', (e, tid) => {   // right-click on a tab: what Obsidian's tab menu offers
    if (!tabOrChrome(e.sender) || !Menu) return;
    const t = byId(tid); if (!t) return;
    const mates = tabsOf(grp(t.gid));
    Menu.buildFromTemplate([
      { label: 'Split right', enabled: canSplit(t, t.gid), click: () => splitTab(t, t.gid, 'right') },
      { label: 'Split down', enabled: canSplit(t, t.gid), click: () => splitTab(t, t.gid, 'bottom') },
      { label: 'Open in new window', enabled: tabs.length > 1 && !!t.s.cur, click: () => toNewWindow(t, null).catch(() => {}) },
      { type: 'separator' },
      { label: 'Close tab', click: () => closeTab(t) },
      { label: 'Close other tabs', enabled: mates.length > 1, click: () => { for (const x of mates) if (x !== t) closeTab(x); } },
    ]).popup({ window: win });
  });
  ipcMain.on('tabs:new', (e) => { const t = tabs.find((x) => x.wc === e.sender); newTab(t); });   // the + in a pane's strip: a tab in that pane
  // Side by side, the Library opened over a PDF with the button covers the whole window (the shared toolbar and dividers step aside), and the panes come back when it closes.
  ipcMain.on('shelf:open', (e) => { const t = tabs.find((x) => x.wc === e.sender); if (t) openShelf(t).catch(() => {}); });
  // Back to the PDF that was already open in that pane: its tab strip steps out of sight as the shelf starts to leave and slides back to its place once it has gone.
  ipcMain.on('shelf:leaving', (e) => {
    const sh = shelf, t = sh && e.sender === sh.wc ? sh.target : null;
    if (!t || sh.noPark || !tabs.includes(t) || active !== t) return;   // another tab takes over (or is about to): it does its own slide
    sh.parked = t; run(t, 'window.mrTab&&window.mrTab.park&&window.mrTab.park()');
  });
  ipcMain.on('settings:open', (e, at) => { const t = tabs.find((x) => x.wc === e.sender); if (t) openSettings(t, at).catch(() => {}); });
  ipcMain.on('settings:saved', (e) => { if (shelf && e.sender === shelf.wc) for (const t of tabs) { const wc = wcOf(t); if (wc) wc.send('settings:changed'); } });
  ipcMain.on('shelf:closed', (e) => { if (shelf && e.sender === shelf.wc) finishShelf(); });
  // A Library in a pane of its own below `me` (no longer wired to the Library button: right-click now opens the shelf inside the focused pane).
  ipcMain.on('tabs:library', (e) => { const t = tabs.find((x) => x.wc === e.sender); if (t) splitDirection(t, 'bottom').catch(() => {}); });
  ipcMain.on('tabs:select', (_e, id) => activate(tabs.find((t) => t.id === id)));
  ipcMain.on('tabs:close', (_e, id) => closeTab(tabs.find((t) => t.id === id)));

  return Object.assign(self, { handlers, start, open, route, reveal, toNewWindow, window: () => win,
    covers, dragOver, dragLeave, dropAt, accept, usedAt: () => used,
    begin: async (file, bounds) => { await createWindow({ bounds }); await add(file); },
    owns: (wc) => !!wc && (tabs.some((t) => t.wc === wc) || (chromeAlive() && chrome.wc === wc) || dividers.some((d) => d.wc === wc) || (!!overlay && overlay.wc === wc) || (!!shelf && shelf.wc === wc)),
    hasSession: (s) => tabs.some((t) => t.s === s) || (!!shelf && shelf.s === s),
    shelfDone: () => { if (shelf) { clearTimeout(shelf.safeT); shelf.safeT = setTimeout(closeShelf, 400); } },
    clearHint: () => { hint = null; } });
  }
  const primary = workspace();
  workspaces.push(primary); register(primary);
  return {
    start: (file) => primary.start(file),
    open(file) {   // from Explorer / second launch: a window that already shows the file comes to the front
      if (file && !alwaysNew()) for (const w of workspaces) if (w.reveal(file)) return Promise.resolve();
      return primary.open(file);
    },
    route(s, file, wait) {
      const own = workspaces.find((w) => w.hasSession(s)) || primary;
      if (!alwaysNew()) for (const w of workspaces) if (w !== own && w.reveal(file)) { own.clearHint(); own.shelfDone(); return true; }
      return own.route(s, file, wait);
    },
    window: () => primary.window(),
    windowOf: (wc) => { const w = workspaces.find((x) => x.owns(wc)); return w ? w.window() : null; },
    windowFor: (s) => { const w = workspaces.find((x) => x.hasSession(s)); return w ? w.window() : null; },
  };
}
module.exports = { createTabs };
