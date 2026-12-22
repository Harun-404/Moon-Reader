// Bookshelf widgets: a right-hand "Widgets" bar to add them from, and the widgets themselves, shown above the books on the Library page.
//   - Reading activity: GitHub-style heatmap of pages read per day (colour scheme of your choice, click a day to edit it)
//   - Weekly goal:      "42 / 100 pages" for the current week
//   - Daily streak:     consecutive days that reached the daily goal; the flame changes colour as today's goal fills up
// Every widget floats freely over the bookshelf, but the layout is LOCKED unless you switch on "Move & resize" in the Widgets bar (it switches itself
// off again when the bar is closed), so nothing gets rearranged by accident. In that mode drag a title to move a widget and its edges or corners to
// resize it (positions are kept in cfg.wdLayout). The Widgets bar also shows / hides each widget and has a Size slider per widget; a widget's
// The "Back to reading" card and the grid of PDFs are movable the same way (blocks, cfg.wdBlocks); the card can also be hidden. A widget's
// content is scaled to fit its size, so a small widget is a small copy of the big one rather than big text crammed into a small box. The reading log lives in <appData>/reading.json (see src/store.js) and is changed through small operations (/api/reading), so several
// windows never overwrite each other. Pages are auto-counted while reading (can be switched off): a page counts once you have stayed on it
// for DWELL seconds, and each page of each book counts once per day.
import { askDelete } from './confirm.mjs';
import { fillOf, dayKey, addDays, weekOf, streakOf, streakTone, levelOf, heatGrid, schemeOf, SCHEMES, TONE_COLORS, MONTHS, WEEKDAYS, prettyDay, BASE, MINSZ, fitScale, pctOf, pctRange, sizeFromPct, arrange, makeRoom, align, flowRows, WEIGHT } from './widgets-logic.mjs';

const DWELL = 8;   // seconds on a page before it counts as read
const CATALOG = [
  { id: 'heat', title: 'Reading activity', blurb: 'A year of reading as a colour grid, like GitHub. Click a day to edit it.', wide: true },
  { id: 'week', title: 'Weekly goal', blurb: 'Set how many pages you want to read this week and watch it fill up.' },
  { id: 'streak', title: 'Daily streak', blurb: 'Days in a row you reached your daily goal. The flame changes colour as you get there.' },
];
const ICON = {
  heat: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="5" height="5" rx="1" opacity=".35"/><rect x="9.5" y="3" width="5" height="5" rx="1" opacity=".7"/><rect x="16" y="3" width="5" height="5" rx="1"/><rect x="3" y="9.5" width="5" height="5" rx="1" opacity=".7"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><rect x="16" y="9.5" width="5" height="5" rx="1" opacity=".35"/><rect x="3" y="16" width="5" height="5" rx="1"/><rect x="9.5" y="16" width="5" height="5" rx="1" opacity=".35"/><rect x="16" y="16" width="5" height="5" rx="1" opacity=".7"/></svg>',
  week: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" opacity=".4"/><path d="M12 3a9 9 0 0 1 9 9"/><path d="M12 8v4l2.5 1.5"/></svg>',
  cont: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.500 2.500 0 0 1 6.500 3H20v15H6.500A2.500 2.500 0 0 0 4 20.500z"/><path d="M4 20.500A2.500 2.500 0 0 0 6.500 23H20v-5"/></svg>',
  pdfs: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="3" y="4" width="4.500" height="16" rx="1"/><rect x="9.750" y="4" width="4.500" height="16" rx="1"/><path d="M17 5.200l3.600 1-3.400 13.600-3.600-1z"/></svg>',
  streak: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12.6 2.2c.5 3.3-1.2 5-2.7 6.8C8.5 10.700 7 12.400 7 15a5 5 0 0 0 10 0c0-2.200-1-3.800-2.100-5-.3 1.300-1 2-1.800 2.300.5-3.100-.1-6.300-.5-10.100z"/></svg>',
};
const FLAME = '<svg class="wdFlame" viewBox="0 0 24 24" aria-hidden="true"><path d="M12.6 2c.6 3.600-1.300 5.400-2.900 7.300C8.200 11 6.700 12.800 6.700 15.600a5.300 5.300 0 0 0 10.600 0c0-2.300-1-4-2.200-5.300-.3 1.400-1.100 2.200-2 2.500.6-3.300-.1-6.800-.5-10.800z"/><path class="in" d="M12.200 13.200c-.2 1.300-1.300 1.900-1.300 3.200a1.700 1.700 0 0 0 3.400 0c0-1.300-1-1.900-1.300-2.800a2 2 0 0 1-.8-.4z"/></svg>';
const typeOf = id => String(id).split('~')[0];   // "week~2" is a second copy of the weekly goal
const clampN = (v, lo, hi, d) => { v = Math.round(+v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };

export function initWidgets({ $, call, cfg, saveCfg, status, dbg, pullCfg = async () => false, getReading, goLibrary, redrawShelf, playSound }) {
  let log = { days: {}, seen: { day: '', docs: {} } }, loaded = false;
  const counted = new Set(), dwell = { key: '', secs: 0 };
  let lastDay = dayKey(), rt = 0, pop = null, logRev = 0, editing = false;   // editing = the layout is unlocked; never saved, so every start is locked

  const list = () => (Array.isArray(cfg.widgets) ? cfg.widgets : []).filter(id => CATALOG.some(w => w.id === typeOf(id)));
  const opt = () => ({
    scheme: SCHEMES[cfg.wdScheme] ? cfg.wdScheme : 'purple', auto: cfg.wdAuto !== false,
    dayGoal: clampN(cfg.wdDayGoal, 1, 9999, 10), weekGoal: clampN(cfg.wdWeekGoal, 1, 99999, 100), startsOn: cfg.wdWeekStart === 0 ? 0 : 1,
  });
  /** Colour scheme of one widget: its own choice (cfg.wdSchemes), else the old single setting, else green. */
  const schemeId = id => { const m = cfg.wdSchemes && typeof cfg.wdSchemes === 'object' ? cfg.wdSchemes[id] : null; return SCHEMES[m] ? m : SCHEMES[cfg.wdScheme] ? cfg.wdScheme : 'purple'; };
  const inUse = () => list().length > 0;

  /* ---------- reading log ---------- */
  async function op(body) {
    try {
      const r = await call('/api/reading', { method: 'POST', body: JSON.stringify(body) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      log = await r.json(); loaded = true; logRev++; return true;
    } catch (e) { dbg('widgets-fail', String(e && e.message || e)); status('Could not save your reading log', 'bad'); return false; }
  }
  async function loadLog() {   // true only when something changed, so typing in a widget is not wiped by a redraw
    try {
      const r = await call('/api/reading'); if (!r.ok) return false;
      const next = await r.json(), changed = JSON.stringify(next) !== JSON.stringify(log);
      log = next; loaded = true; if (changed) logRev++; return changed;
    } catch { return false; }
  }
  async function refresh() { await pullCfg(); await loadLog(); render(); }
  let beat = 0;
  async function sync5() {
    if (editing) return;
    const a = await pullCfg(), b = inUse() && !area.hidden && area.clientWidth ? await loadLog() : false;
    if (a || b) render(true);
  }

  /* ---------- auto count: called once a second ---------- */
  function tick() {
    const today = dayKey();
    if (today !== lastDay) { lastDay = today; counted.clear(); render(true); }
    if (++beat % 5 === 0) sync5();
    const o = opt();
    if (!inUse() || !o.auto) { dwell.key = ''; return; }
    const r = getReading();
    if (!r || !r.reading || !r.id || !(r.page > 0)) { dwell.key = ''; return; }   // nothing open, shelf showing, window hidden or not in front
    const key = r.id + ':' + r.page;
    if (key !== dwell.key) { dwell.key = key; dwell.secs = 0; return; }
    if (++dwell.secs < DWELL) return;
    const ck = today + ':' + key; if (counted.has(ck)) return;
    counted.add(ck);
    op({ add: { day: today, id: r.id, page: r.page } }).then(ok => { if (!ok) counted.delete(ck); });
  }

  /* ---------- the right-hand bar ---------- */
  const panel = $('#wd');
  /* ---------- the edit dock at the bottom: add widgets, goals, reset, done ---------- */
  let sel = null, group = new Set(), goalsOpen = false, toolKey = '';   // sel = the main selection (widget or block); group = every selected widget (one or many)
  const targets = () => group.size > 1 ? [...group].filter(id => cards.has(id)) : (cards.has(sel) ? [sel] : []);
  function selectOnly(id) { sel = id; group = cards.has(id) ? new Set([id]) : new Set(); }
  function selectMany(ids, primary) { group = new Set(ids.filter(id => cards.has(id))); sel = group.has(primary) ? primary : ([...group].pop() || null); }
  function renderPanel() {
    const o = opt(), add = (k, t) => `<button class="dkAdd" data-add="${k}" title="Add ${t}">${ICON[k]}<span>${t}</span></button>`;
    panel.innerHTML = `${goalsOpen ? `<div class="dkPop">
<label>Daily goal<input class="wdNum" type="number" id="wdDayGoal" min="1" value="${o.dayGoal}"></label>
<label>Weekly target<input class="wdNum" type="number" id="wdWeekGoal" min="1" value="${o.weekGoal}"></label>
<label>Week starts<select id="wdWeekStart"><option value="1"${o.startsOn === 1 ? ' selected' : ''}>Monday</option><option value="0"${o.startsOn === 0 ? ' selected' : ''}>Sunday</option></select></label>
<label>Count pages automatically<input type="checkbox" id="wdAuto"${o.auto ? ' checked' : ''}></label>
<div><input type="date" id="wdDate" aria-label="Day"><input class="wdNum" type="number" id="wdPages" min="0" placeholder="pages" aria-label="Pages read"><button class="sbtn" id="wdSave">Set</button></div></div>` : ''}
${CATALOG.map(w => add(w.id, w.title)).join('')}${add('cont', 'Back to reading')}
<button class="sbtn" id="wdGoals">Goals</button><button class="sbtn" id="wdTidy">Reset</button><button class="sbtn pri" id="wdClose">Done</button>`;
    const d = $('#wdDate'); if (d) { d.value = dayKey(); d.max = dayKey(); }
  }
  function addWidget(type) {
    if (type === 'cont') { cfg.contHidden = false; saveCfg(); redrawShelf(); return; }
    const cur = list(); let id = type;
    for (let n = 2; cur.includes(id); n++) id = `${type}~${n}`;
    showWidget(id, true);
  }
  /** Geometry of whatever is selected: a widget, or the \"Back to reading\" / PDF-grid block. */
  function selInfo() {
    const c = cards.get(sel); if (c && c.g) return { g: c.g, block: false };
    const el = sel && shelves.querySelector(`.blk[data-b="${sel}"]`);
    return el && el._g ? { g: { ...el._g, h: el.offsetHeight }, block: true } : null;
  }
  /** Controls under the selection: size, layout mode (full width / auto-fit), colours, remove. For several widgets at once they act on all of them. */
  function tools() {
    let t = area.querySelector('#wdTools');
    const ids = editing ? targets() : [], multi = ids.length > 1, si = editing && !multi && selInfo();
    cards.forEach((c, id) => { c.el.classList.toggle('sel', ids.includes(id)); c.el.classList.toggle('multi', multi); });
    shelves.querySelectorAll('.blk').forEach(el => el.classList.toggle('sel', !!si && si.block && el.dataset.b === sel));
    if (!multi && !si) { t?.remove(); toolKey = ''; return; }
    let g, mode, k, r, schemeKey;
    if (multi) {
      const gs = ids.map(id => cards.get(id).g), modes = new Set(gs.map(x => x.mode || 'free')), x0 = Math.min(...gs.map(x => x.x)), y0 = Math.min(...gs.map(x => x.y));
      g = { x: x0, y: y0, w: Math.max(...gs.map(x => x.x + x.w)) - x0, h: Math.max(...gs.map(x => x.y + x.h)) - y0 };
      mode = modes.size === 1 ? [...modes][0] : 'mixed'; k = typeOf(sel && cards.has(sel) ? sel : ids[0]);
      const rs = ids.map(id => pctRange(typeOf(id), areaW())); r = { lo: Math.min(...rs.map(v => v.lo)), hi: Math.max(...rs.map(v => v.hi)) };
      const sc = new Set(ids.map(schemeId)); schemeKey = sc.size === 1 ? [...sc][0] : '';
    } else {
      g = si.g; mode = g.mode || 'free'; k = typeOf(sel); r = si.block ? null : pctRange(k, areaW()); schemeKey = si.block ? '' : schemeId(sel);
    }
    const key = (multi ? 'multi:' + ids.join(',') : sel) + '|' + schemeKey + '|' + mode;
    if (!t || key !== toolKey) {
      t?.remove(); toolKey = key; t = document.createElement('div'); t.id = 'wdTools';
      const modes = `<button class="sbtn dkMode${mode === 'full' ? ' on' : ''}" data-t="full" aria-pressed="${mode === 'full'}" title="Full width: spans the whole row and nothing can sit beside it">⇹ Full width</button><button class="sbtn dkMode${mode === 'fill' ? ' on' : ''}" data-t="fill" aria-pressed="${mode === 'fill'}" title="Auto-fit: shares the free width of its row with the other auto-fit widgets, bigger ones get more">⇔ Auto-fit row</button>`;
      const colors = `${Object.entries(SCHEMES).map(([id, sc]) => `<button class="dkCol${id === schemeKey ? ' on' : ''}" data-s="${id}" title="${sc.name}" aria-label="${sc.name}"></button>`).join('')}<button class="sbtn dkDel" data-t="del" title="${multi ? 'Remove these widgets' : 'Remove'}" aria-label="Remove">✕</button>`;
      const size = `<input type="range" class="wdScale" min="${r?.lo}" max="${r?.hi}" aria-label="Size"><button class="sbtn" data-t="reset" title="Normal size">↺</button>`;
      t.innerHTML = multi ? `<b class="dkName">${ids.length} widgets</b>${size}${modes}${colors}`
        : si.block ? `<b class="dkName">${BLK[sel].title}</b>${modes}`
        : (mode === 'free' ? `<output></output>${size}` : '<output></output>') + modes + colors;
      t.querySelectorAll('.dkCol').forEach(b => b.style.background = SCHEMES[b.dataset.s].c[3]);
      area.appendChild(t);
    }
    const o = t.querySelector('output');
    if (o) o.textContent = mode === 'free' ? `${g.w}×${g.h} · ${pctOf(k, g.w)}%` : `${g.w}×${g.h} · ${mode === 'full' ? 'full width' : 'auto-fit'}`;
    const sl = t.querySelector('input');
    if (sl) sl.value = multi ? Math.round(ids.reduce((n, id) => n + pctOf(typeOf(id), cards.get(id).g.w), 0) / ids.length) : pctOf(k, g.w);
    t.style.left = Math.max(0, Math.min(g.x, areaW() - t.offsetWidth)) + 'px'; t.style.top = (g.y + g.h + 6) + 'px';
  }
  /** The same buttons for a group: turn a layout mode on for all of them, or off again if they all have it. */
  function setModeGroup(want) {
    const ids = targets(), W = areaW(), L = layout(); ensureLayout(list());
    const mode = ids.every(id => (cards.get(id).g.mode || 'free') === want) ? 'free' : want;
    for (const id of ids) {
      const g = { ...cards.get(id).g }, cur = g.mode || 'free';
      if (cur === 'free') g.pw = g.w;
      if (mode === 'free') { g.w = g.pw || BASE[typeOf(id)][0]; delete g.pw; } else if (mode === 'full') { g.x = 0; g.w = W; }
      g.mode = mode; L[id] = fit(g, W, id);
    }
    reserve(); commit();
    status(mode === 'full' ? 'Full width for all of them' : mode === 'fill' ? 'Auto-fit: they share their rows' : 'Back to free sizes', 'ok');
  }
  /** The Size slider for a group: every selected widget goes to `pct` % of its own normal size. */
  function applyScaleGroup(pct) {
    if (!area.clientWidth) return; const W = areaW(), L = layout(); ensureLayout(list());
    for (const id of targets()) { const g = okGeo(L[id]) ? fit(L[id], W, id) : null; if (!g) continue; const r = sizeFromPct(typeOf(id), pct, W); L[id] = fit({ ...g, w: r.w, h: r.h }, W, id); }
    reserve();
  }
  /** Turn a layout mode on for the selection, or off again (back to the width it had before). */
  function setMode(id, want) {
    const si = selInfo(); if (!si) return;
    const g = { ...si.g }, cur = g.mode || 'free', W = areaW(), mode = want === cur ? 'free' : want;
    delete g.h; if (cur === 'free') g.pw = g.w;
    if (mode === 'free') { g.w = g.pw || (si.block ? 600 : BASE[typeOf(id)][0]); delete g.pw; }
    else if (mode === 'full') { g.x = 0; g.w = W; }
    g.mode = mode;
    if (!si.block) g.h = si.g.h; else delete g.h;
    reserve({ id, g, resize: true }); commit();
    status(mode === 'full' ? 'Full width: nothing can sit beside it' : mode === 'fill' ? 'Auto-fit: it shares the row with its neighbours' : 'Back to a free size', 'ok');
  }
  function guides(gx, gy) {
    for (const [cls, v, prop] of [['gdX', gx, 'left'], ['gdY', gy, 'top']]) {
      let el = area.querySelector('.' + cls);
      if (v == null) { el?.remove(); continue; }
      if (!el) { el = document.createElement('i'); el.className = cls; area.appendChild(el); }
      el.style[prop] = v + 'px';
    }
  }
  function setPanel(open) {
    panel.hidden = !open; $('#shelfWidgets').classList.toggle('on', open); $('#shelfWidgets').setAttribute('aria-expanded', open);
    goalsOpen = false;
    if (open) { goLibrary(); renderPanel(); if (!loaded) refresh(); }
    setEditing(open);
  }
  $('#shelfWidgets').onclick = () => setPanel(panel.hidden);
  panel.addEventListener('click', async e => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.id === 'wdClose') return setPanel(false);
    if (t.dataset.add) return addWidget(t.dataset.add);
    if (t.id === 'wdGoals') { goalsOpen = !goalsOpen; return renderPanel(); }
    if (t.id === 'wdSave') {
      const day = $('#wdDate').value, raw = $('#wdPages').value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > dayKey()) return status('Pick a day that is not in the future', 'bad');
      if (raw === '' || !(+raw >= 0)) return status('Type how many pages you read that day', 'bad');
      if (await op({ set: { day, pages: clampN(raw, 0, 99999, 0) } })) { status(`${prettyDay(day)}: ${clampN(raw, 0, 99999, 0)} pages`, 'ok'); $('#wdPages').value = ''; render(true); }
      return;
    }
    if (t.id === 'wdTidy') { tidy(); status('Widgets put back in a tidy row', 'ok'); }
  });
  panel.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'wdAuto') { cfg.wdAuto = t.checked; dwell.key = ''; status(t.checked ? 'Pages are counted automatically' : 'Automatic counting is off', 'ok'); }
    else if (t.id === 'wdDayGoal') { cfg.wdDayGoal = clampN(t.value, 1, 9999, 10); t.value = cfg.wdDayGoal; }
    else if (t.id === 'wdWeekGoal') { cfg.wdWeekGoal = clampN(t.value, 1, 99999, 100); t.value = cfg.wdWeekGoal; }
    else if (t.id === 'wdWeekStart') cfg.wdWeekStart = +t.value === 0 ? 0 : 1;
    else return;
    saveCfg(); render(true);
  });
  panel.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.target.id === 'wdPages' || e.target.id === 'wdDate')) $('#wdSave').click(); });

  /** Show or hide a widget. Hiding keeps its place, size and the reading log: showing it again puts it back exactly as it was. */
  async function showWidget(id, on) {
    const cur = list(), had = cur.includes(id); if (on === had) return;
    cfg.widgets = on ? [...cur, id] : cur.filter(x => x !== id); saveCfg();
    dbg('widgets', { [on ? 'shown' : 'hidden']: id });
    if (on) { if (!loaded) await refresh(); goLibrary(); }   // the widgets live on the Library page: take the person there so they see it
    else { group.delete(id); if (sel === id) sel = [...group].pop() || null; if (id.includes('~')) delete layout()[id]; saveCfg(); }
    render(true);
    if (on && cards.has(id)) { selectOnly(id); reserve({ id, g: { ...cards.get(id).g, x: 0, y: scroller.scrollTop } }); commit(); }
  }

  /* ---------- the widgets on the shelf: each one floats, with a position and size of its own ---------- */
  const area = $('#wdArea'), scroller = $('#shelfScroll'), shelves = $('#shelves');
  const TITLE = { heat: 'Reading activity', week: 'Weekly goal', streak: 'Daily streak' };
  const DEF_SIZE = BASE;                                                            // width, height a widget starts with (widgets-logic.mjs); MINSZ = smallest it may be
  const MIN_W = 140, MAX_H = 3000, GRID = 8;                                        // narrowest any widget can be / tallest / snap step (hold Alt for none)
  const cards = new Map();                                                          // id -> { el, fit, body, g: { x, y, w, h, z }, s: content scale, sig }
  const GRIP = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>';
  const XICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const okGeo = g => !!g && typeof g === 'object' && [g.x, g.y, g.w, g.h].every(Number.isFinite) && g.w > 0 && g.h > 0;
  const layout = () => (cfg.wdLayout && typeof cfg.wdLayout === 'object' && !Array.isArray(cfg.wdLayout)) ? cfg.wdLayout : (cfg.wdLayout = {});
  const areaW = () => Math.max(MIN_W, area.clientWidth || 700);
  const bottomLimit = () => Math.max(scroller.clientHeight, shelves.offsetTop + shelves.offsetHeight) - 30;   // how far down a widget's top edge may go
  const topZ = () => Object.values(layout()).reduce((m, g) => Math.max(m, (g && g.z) | 0), 0);
  const overlap = (a, b, gap) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
  /** A saved geometry made to fit the shelf as it is now (a narrower window pulls widgets back in; the saved numbers are left alone). */
  function fit(g, W, id) {
    const [mw, mh] = MINSZ[typeOf(id)] || [MIN_W, 90], mode = g.mode === 'full' || g.mode === 'fill' ? g.mode : 'free';
    const w = mode === 'full' ? W : Math.min(Math.max(mw, Math.round(g.w)), W), h = Math.min(Math.max(mh, Math.round(g.h)), MAX_H);
    const r = { x: mode === 'full' ? 0 : Math.min(Math.max(0, Math.round(g.x)), Math.max(0, W - w)), y: Math.max(0, Math.round(g.y)), w, h, z: g.z | 0, mode };
    if (g.pw > 0) r.pw = Math.round(g.pw);
    return r;
  }
  /** Widgets that have no place yet go to the first free spot, reading left to right, top to bottom. */
  function ensureLayout(ids) {
    const L = layout(), W = areaW(); let dirty = false;
    const placed = ids.filter(id => okGeo(L[id])).map(id => fit(L[id], W, id));
    for (const id of ids) {
      if (okGeo(L[id])) continue;
      const w = Math.min(DEF_SIZE[typeOf(id)][0], W), h = DEF_SIZE[typeOf(id)][1], g = { x: 0, y: 0, w, h, z: topZ() + 1 };
      find: for (let y = 0; y < 6000; y += GRID) for (let x = 0; x + w <= W; x += GRID * 2) if (!placed.some(p => overlap(p, { x, y, w, h }, 14))) { g.x = x; g.y = y; break find; }
      L[id] = g; placed.push(g); dirty = true;
    }
    if (dirty) saveCfg();
  }
  function makeCard(id) {
    const el = document.createElement('section');
    el.className = 'wd'; el.dataset.w = id; el.setAttribute('aria-label', TITLE[typeOf(id)]);
    el.innerHTML = `<div class="wdFit"><header class="wdHd" role="group" aria-label="${TITLE[typeOf(id)]} widget"><span class="wdGrip">${GRIP}</span><h2>${TITLE[typeOf(id)]}</h2><button class="wdX" data-rm="${id}" title="Hide this widget (you can show it again in the Widgets bar)" aria-label="Hide ${TITLE[typeOf(id)]}">${XICON}</button></header><div class="wdIn"></div></div>${['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(d => `<i class="rh rh-${d}" data-d="${d}"></i>`).join('')}`;
    const c = { el, fit: el.querySelector('.wdFit'), body: el.querySelector('.wdIn'), g: null, s: 1, sig: '' };
    cards.set(id, c); area.appendChild(el); markEditing(c); return c;
  }
  /** Locked: a plain card. Unlocked: the title can be dragged and focused (arrow keys), and the edges resize. */
  function markEditing(c) {
    const hd = c.el.querySelector('.wdHd');
    c.body.inert = editing;   // while arranging, what is inside a widget (add pages, day squares) cannot be clicked, typed in or tabbed to
    if (editing) { hd.tabIndex = 0; hd.title = 'Drag to move it anywhere'; hd.setAttribute('aria-label', `${TITLE[typeOf(c.el.dataset.w)]} widget. Arrow keys move it, Shift plus arrow keys resize it`); }
    else { hd.removeAttribute('tabindex'); hd.removeAttribute('title'); hd.setAttribute('aria-label', `${TITLE[typeOf(c.el.dataset.w)]} widget`); }
  }
  function setEditing(on) {
    on = !!on; if (on === editing) return;
    if (!on && gesture) endGesture();
    if (!on && bg) endBlock();
    editing = on; if (!on) { sel = null; group.clear(); tools(); guides(); }
    area.classList.toggle('editing', on); scroller.classList.toggle('wdEditing', on);
    cards.forEach(markEditing);
    if (on) status('Click a widget to size and colour it. Drag to move it.', 'ok');
    render();
  }
  function syncCards(ids) {
    for (const [id, c] of cards) if (!ids.includes(id)) { c.el.remove(); cards.delete(id); }
    for (const id of ids) if (!cards.has(id)) makeCard(id);
  }
  function place(id, g) {
    const c = cards.get(id); if (!c) return;
    c.g = g; const st = c.el.style;
    st.left = g.x + 'px'; st.top = g.y + 'px'; st.width = g.w + 'px'; st.height = g.h + 'px'; st.zIndex = String(1 + (g.z | 0));
    // The content is laid out at a "virtual" size and then scaled to the widget: a small widget is a small copy of the big one, never huge text in a small box.
    const sc = c.s = fitScale(typeOf(id), g.w, g.h), fs = c.fit.style;
    fs.width = ((g.w - 2) / sc) + 'px'; fs.height = ((g.h - 2) / sc) + 'px'; fs.transform = sc === 1 ? '' : `scale(${sc})`;
  }
  /** Lays out widgets, "Back to reading" and the PDF grid on one canvas without overlaps. `mv` = { id, g } is what is being moved or resized.
   *  Others start from their saved places every time, so they slide back when the mover leaves. */
  function reserve(mv) {
    const els = [...shelves.querySelectorAll('.blk')];
    if (!blkOn() || !scroller.clientWidth) { placeBlocks(); shelves.style.height = ''; return; }
    const W = areaW(), items = [], mover = new Map(mv ? [[mv.id, mv.g], ...(mv.group || []).map(m => [m.id, m.g])] : []), grp = (mv?.group?.length || 0) > 1, fixed = grp ? new Set(mover.keys()) : mv?.id;
    for (const [id, c] of cards) { const g = mover.has(id) ? mover.get(id) : okGeo(layout()[id]) && fit(layout()[id], W, id); if (g) items.push({ ...g, id }); }
    let flow = 0, grew = true;   // blocks never moved follow the widgets stacked at the top
    while (grew) { grew = false; for (const g of items) if (g.y <= flow + 40 && g.y + g.h > flow) { flow = g.y + g.h + 12; grew = true; } }
    for (const el of els) {
      decorate(el);
      const id = el.dataset.b, saved = mover.has(id) ? mover.get(id) : blkGeo(id), g = blkFit(id, saved || { x: 0, y: flow, w: blkW() });
      blkApply(el, g);
      g.h = el.offsetHeight;
      if (!saved) flow += g.h + 12;
      items.push({ ...g, id });
    }
    const minOf = id => (cards.has(id) ? (MINSZ[typeOf(id)] || [MIN_W])[0] : BLK[id].min), weightOf = id => WEIGHT[typeOf(id)] || 300;
    // a widget dropped onto a row of auto-fit widgets joins it: they make room for it by narrowing, instead of being pushed down
    let joined = false;
    if (mv && !mv.resize && !grp) { const pre = flowRows(items, W, 8, minOf, weightOf, Number.isFinite(mv.px) ? { id: mv.id, x: mv.px } : null); if (pre.changed) { joined = true; items.splice(0, items.length, ...pre.items); } }
    const me = mv && items.find(it => it.id === mv.id), fixedX = joined || (me && me.mode && me.mode !== 'free');
    if (me && !mv.resize && !grp && !fixedX && (gesture || bg)) { const a = align(me, items.filter(it => it !== me), W); me.x = a.x; me.y = a.y; guides(a.gx, a.gy); }
    let out = me && !mv.resize && !grp ? makeRoom(me, items.filter(it => it !== me), W) : arrange(items, fixed);
    // auto-fit rows: widgets marked "Auto-fit" share the free width of their row; blocks are re-measured at their new width and anything pushed is moved down
    const fl = flowRows(Object.values(out), W, 8, minOf, weightOf);
    if (fl.changed) {
      for (const it of fl.items) { const el = els.find(e => e.dataset.b === it.id); if (el) { blkApply(el, it); it.h = el.offsetHeight; } }
      out = arrange(fl.items, fixed);
    }
    for (const [id, c] of cards) if (out[id]) { place(id, { ...out[id], z: c.g?.z | 0 }); paint(id); }
    for (const el of els) { const g = out[el.dataset.b]; el._g = { x: g.x, y: g.y, w: g.w, mode: g.mode || 'free', ...(g.pw ? { pw: g.pw } : {}) }; blkApply(el, g); }
    shelves.style.height = Math.max(0, ...Object.values(out).map(g => g.y + g.h)) + 'px';
    tools();
  }
  /** After a change made by the person, what is on screen becomes the saved layout. */
  function commit() {
    for (const [id, c] of cards) if (c.g) layout()[id] = { x: c.g.x, y: c.g.y, w: c.g.w, h: c.g.h, z: c.g.z | 0, ...(c.g.mode && c.g.mode !== 'free' ? { mode: c.g.mode } : {}), ...(c.g.pw ? { pw: c.g.pw } : {}) };
    shelves.querySelectorAll('.blk').forEach(el => { if (el._g) setBlkGeo(el.dataset.b, el._g); });
    saveCfg(); syncSizeUI();
  }

  function heatBody(o, today, weeks) {
    const g = heatGrid(log.days, today, weeks, o.startsOn);
    let total = 0, active = 0;
    for (const c of g.cols) for (const d of c) if (!d.future && d.pages) { total += d.pages; active++; }
    const dayNames = [0, 2, 4].map(i => WEEKDAYS[(o.startsOn + i) % 7]);
    const months = g.months.map((m, i) => m >= 0 ? `<span class="hmMo" data-col="${i}">${MONTHS[m]}</span>` : '').join('');
    const cells = g.cols.map(c => c.map(d => d.future ? '<i class="wc fut"></i>' : `<i class="wc" data-l="${levelOf(d.pages, o.dayGoal)}" data-k="${d.key}" title="${d.pages ? d.pages + (d.pages === 1 ? ' page' : ' pages') : 'No pages'} · ${prettyDay(d.key)}"></i>`).join('')).join('');
    return `<div class="hmSum"><b>${total.toLocaleString()}</b> pages in the last ${weeks === 53 ? 'year' : weeks + ' weeks'} · ${active} active ${active === 1 ? 'day' : 'days'}</div>
<div class="hm"><div class="hmDays"><span>${dayNames[0]}</span><span>${dayNames[1]}</span><span>${dayNames[2]}</span></div><div class="hmMain"><div class="hmMonths">${months}</div><div class="hmGrid">${cells}</div></div></div>
<footer class="hmFoot"><form class="hmQuick" autocomplete="off"><span>Today</span><input class="wdNum" type="number" min="1" max="9999" placeholder="pages" aria-label="Pages read today"><button class="sbtn" type="submit">Add</button></form><span class="hmLegend">Less ${[0, 1, 2, 3, 4].map(l => `<i class="wc" data-l="${l}"></i>`).join('')} More</span></footer>`;
  }
  function weekBody(o, today) {
    const w = weekOf(log.days, today, o.startsOn), pct = Math.min(100, Math.round(w.total / o.weekGoal * 100)), left = o.weekGoal - w.total;
    const rest = w.days.filter(d => d.future).length + 1;   // days still to read in, including today
    const note = left <= 0 ? 'Goal reached' : `${left.toLocaleString()} to go · about ${Math.ceil(left / rest)} a day`;
    const max = Math.max(1, o.dayGoal, ...w.days.map(d => d.pages));
    return `<div class="wkNum"><b>${w.total.toLocaleString()}</b><span>/ ${o.weekGoal.toLocaleString()} pages</span><em>${pct}%</em></div>
<div class="wkBar liquid" role="progressbar" aria-valuemin="0" aria-valuemax="${o.weekGoal}" aria-valuenow="${w.total}"><i data-pct="${pct}"></i></div>
<div class="wkNote">${note}</div>
<div class="wkDays">${dayTanks(w.days, o, today)}</div>`;
  }
  /** The moving surface of the liquid: two identical waves side by side, so sliding by half of it loops without a seam. */
  const WAVE = '<svg class="wave" viewBox="0 0 200 14" preserveAspectRatio="none" aria-hidden="true"><path d="M0 5C17 1 33 1 50 5S83 9 100 5S133 1 150 5S183 9 200 5V14H0Z"/></svg>';
  /** The seven day tiles of the weekly goal; each fills up to the daily goal and then stays full. */
  function dayTanks(days, o, today) {
    return days.map(d => {
      const f = fillOf(d.pages, o.dayGoal);
      return `<div class="wkD${d.future ? ' fut' : ''}${d.key === today ? ' today' : ''}" title="${prettyDay(d.key)}: ${d.pages} of ${o.dayGoal} pages"><b data-fill="${f}"><i class="tank">${f ? `<i class="liq">${WAVE}</i>` : ''}</i><u>${d.pages || ''}</u></b><span>${WEEKDAYS[new Date(d.key + 'T12:00').getDay()][0]}</span></div>`;
    }).join('');
  }
  function streakBody(o, today) {
    const s = streakOf(log.days, o.dayGoal, today), tp = log.days[today] | 0, t = streakTone(tp, o.dayGoal);
    const msg = s.todayMet ? 'Today’s goal is done' : s.atRisk ? `Read ${o.dayGoal - tp} more ${o.dayGoal - tp === 1 ? 'page' : 'pages'} today to keep it` : s.current === 0 ? `Read ${o.dayGoal - tp} ${tp ? 'more ' : ''}${o.dayGoal - tp === 1 ? 'page' : 'pages'} today to start one` : '';
    return `<div class="stk" data-tone="${t.tone}" data-big="${s.current >= 30 ? 2 : s.current >= 7 ? 1 : 0}">${FLAME}<div class="stkTxt"><div class="stkN"><b>${s.current}</b><span>${s.current === 1 ? 'day' : 'days'}</span></div><div class="stkMsg">${msg}</div></div></div>
<div class="stkWeek">${weekOf(log.days, today, o.startsOn).days.map(d => `<div class="wkD${d.pages >= o.dayGoal ? ' met' : d.pages ? ' some' : ''}${d.future ? ' fut' : ''}${d.key === today ? ' today' : ''}" title="${prettyDay(d.key)}: ${d.pages} pages"><b>${WEEKDAYS[new Date(d.key + 'T12:00').getDay()]}</b></div>`).join('')}</div>
<div class="stkBest"><span>Best streak</span><span><b>${s.best}</b> ${s.best === 1 ? 'day' : 'days'}</span></div>`;
  }

  /** The activity grid fills the widget: the height decides how big a day-square is, the width decides how many weeks fit. */
  function heatMetrics(g, sc) {   // g is the real size; the grid is laid out at the virtual size the content is drawn at (see place)
    const vw = (g.w - 2) / sc + 2, vh = (g.h - 2) / sc + 2;
    const gap = 3, availW = vw - 76, availH = vh - 162;   // 162px = border, padding, title, summary line, month row and the footer; 76px = border, padding and the weekday labels
    const csH = Math.floor((availH - 6 * gap) / 7), csW = Math.floor((availW - 52 * gap) / 53);
    const cs = Math.max(8, Math.min(28, Math.min(csH, Math.max(csW, 12))));
    return { cs, weeks: Math.max(4, Math.min(53, Math.floor((availW + gap) / (cs + gap)))) };
  }
  function paint(id, force) {
    const c = cards.get(id); if (!c || !c.g) return;
    const o = opt(), today = dayKey(), m = typeOf(id) === 'heat' ? heatMetrics(c.g, c.s) : null;
    const sid = schemeId(id), sig = logRev + '|' + JSON.stringify([o, sid, today, m]);
    if (!force && sig === c.sig) return; c.sig = sig;
    const b = c.body, c5 = schemeOf(sid).c;
    c5.forEach((col, i) => c.el.style.setProperty('--l' + i, col)); c.el.style.setProperty('--top', c5[4]);
    b.innerHTML = typeOf(id) === 'heat' ? heatBody(o, today, m.weeks) : typeOf(id) === 'week' ? weekBody(o, today) : streakBody(o, today);
    b.querySelectorAll('[data-pct]').forEach(el => el.style.width = el.dataset.pct + '%');
    b.querySelectorAll('[data-fill]').forEach(el => { el.style.setProperty('--f', el.dataset.fill + '%'); });
    b.querySelectorAll('[data-h]').forEach(el => el.style.height = Math.max(+el.dataset.l ? 8 : 3, +el.dataset.h) + '%');
    b.querySelectorAll('.hmMo').forEach(el => el.style.gridColumn = (+el.dataset.col + 1) + ' / span 1');
    b.querySelectorAll('.stk').forEach(el => { el.style.setProperty('--tone', el.dataset.tone === 'idle' ? TONE_COLORS.idle : c5[4]); });
    b.querySelector(`.hmGrid .wc[data-k="${today}"]`)?.classList.add('now');
    const hm = b.querySelector('.hm'); if (hm) { hm.style.setProperty('--n', m.weeks); hm.style.setProperty('--cs', m.cs + 'px'); }
  }
  function render(force) {
    if (gesture || bg) return;   // never re-lay-out under a finger that is dragging
    const ids = list(), q = ($('#shelfSearch').value || '').trim();
    const show = (ids.length > 0 || editing) && !q && (cfg.shelfNav || 'all') === 'all';   // while editing the area stays up even with no widgets: it holds the tools bar of a selected block
    area.hidden = !show;
    if (!show) { syncCards([]); reserve(); return; }
    if (!area.clientWidth) return;   // the bookshelf is not on screen right now: widgets are placed when it is, so they get the real width
    syncCards(ids); ensureLayout(ids);
    const W = areaW(), L = layout();
    for (const id of ids) { place(id, fit(L[id], W, id)); paint(id, force); }
    reserve();
  }
  /** The Size slider: scale a widget (width and height together, from its top-left corner) to `pct` % of its normal size. Returns the percentage it ended up at. */
  function applyScale(id, pct) {
    if (!cards.has(id) || !area.clientWidth) return 0;
    const W = areaW(), L = layout(); ensureLayout(list());
    const g = okGeo(L[id]) ? fit(L[id], W, id) : null; if (!g) return 0;
    const r = sizeFromPct(typeOf(id), pct, W);
    L[id] = fit({ ...g, w: r.w, h: r.h }, W, id);
    if (cards.has(id)) reserve({ id, g: L[id] });
    return r.pct;
  }
  function syncSizeUI() { tools(); }
  function tidy() { cfg.wdLayout = {}; cfg.wdBlocks = {}; saveCfg(); render(true); syncSizeUI(); placeBlocks(); }   // every widget back to its normal size, in a tidy row at the top

  /* ---- dragging and resizing: drag a widget by its title (or any empty part of it), drag an edge or corner to resize ---- */
  let gesture = null;
  function raise(id) {
    const g = layout()[id], top = topZ();
    if (g && (g.z | 0) < top) { g.z = top + 1; const c = cards.get(id); if (c) c.el.style.zIndex = String(1 + g.z); saveCfg(); }
  }
  area.addEventListener('pointerdown', e => {
    if (!editing || e.button !== 0 || gesture) return;   // locked: widgets cannot be moved or resized
    const el = e.target.closest('.wd'); if (!el) return;
    const handle = e.target.closest('.rh');
    if (!handle && e.target.closest('button,input,select,textarea,a,label,form,.wc[data-k]')) return;   // real controls and day squares keep their clicks
    const id = el.dataset.w, c = cards.get(id); if (!c || !c.g) return;
    e.preventDefault(); closePop();
    if (!handle && (e.shiftKey || e.ctrlKey || e.metaKey)) {   // Shift / Ctrl + click: add it to the selection or take it out
      if (group.has(id)) { group.delete(id); sel = [...group].pop() || null; } else { group.add(id); sel = id; }
      tools(); return;
    }
    if (handle || !group.has(id)) selectOnly(id); else sel = id;   // grabbing one of the selected widgets moves all of them
    raise(id);
    const ids = !handle && group.size > 1 ? [...group] : [id];
    try { el.setPointerCapture(e.pointerId); } catch {}
    gesture = { id, c, ids, g0s: Object.fromEntries(ids.map(i => [i, { ...cards.get(i).g }])), moved: false, pid: e.pointerId, mode: handle ? 'resize' : 'move', dir: handle ? handle.dataset.d : '', sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, st0: scroller.scrollTop, g0: { ...c.g }, z: c.g.z | 0, free: e.altKey, raf: 0 };
    ids.forEach(i => cards.get(i).el.classList.add('moving')); document.documentElement.classList.add('wdDragging');
    commit();   // pin everything where it is, so nothing follows the widget being dragged
  });
  area.addEventListener('mousedown', e => { if (e.target.closest('.rh, .wdHd') && !e.target.closest('button')) e.preventDefault(); });   // a drag must never start a text selection
  area.addEventListener('pointermove', e => {
    const gs = gesture; if (!gs || e.pointerId !== gs.pid) return;
    gs.lx = e.clientX; gs.ly = e.clientY; gs.free = e.altKey;
    if (Math.hypot(gs.lx - gs.sx, gs.ly - gs.sy) > 3) gs.moved = true;
    if (!gs.raf) gs.raf = requestAnimationFrame(() => step());
  });
  function step(final) {
    const gs = gesture; if (!gs) return; gs.raf = 0;
    if (!final) {   // near the top or bottom edge of the shelf: scroll it so a widget can be taken anywhere on a long shelf
      const sr = scroller.getBoundingClientRect();
      const v = gs.ly < sr.top + 40 ? -Math.ceil((sr.top + 40 - gs.ly) / 3) : gs.ly > sr.bottom - 40 ? Math.ceil((gs.ly - sr.bottom + 40) / 3) : 0;
      if (v) { scroller.scrollTop += v; gs.raf = requestAnimationFrame(() => step()); }
    }
    const W = areaW(), sn = gs.free ? 1 : GRID, snap = v => Math.round(v / sn) * sn;
    const dx = gs.lx - gs.sx, dy = gs.ly - gs.sy + scroller.scrollTop - gs.st0, g0 = gs.g0;
    if (gs.ids.length > 1) {   // a group moves as one piece: same shift for every member, kept inside the shelf
      const gl = gs.g0s, ids = gs.ids, p = gl[gs.id];
      const nx = Math.min(Math.max(0, snap(p.x + dx)), Math.max(0, W - p.w)), ny = Math.min(Math.max(0, snap(p.y + dy)), Math.max(0, bottomLimit()));
      const minX = Math.min(...ids.map(i => gl[i].x)), maxR = Math.max(...ids.map(i => gl[i].x + gl[i].w)), minY = Math.min(...ids.map(i => gl[i].y));
      const ddx = Math.min(Math.max(nx - p.x, -minX), W - maxR), ddy = Math.max(ny - p.y, -minY);
      const members = ids.map(i => { const g = gl[i]; return { id: i, g: { x: g.x + ddx, y: g.y + ddy, w: g.w, h: g.h, z: g.z | 0, mode: g.mode, ...(g.pw ? { pw: g.pw } : {}) } }; });
      reserve({ id: gs.id, g: members.find(m => m.id === gs.id).g, group: members }); return;
    }
    let { x, y, w, h } = g0; const [mw, mh] = MINSZ[typeOf(gs.id)], hz = !g0.mode || g0.mode === 'free';   // auto-fit / full-width widgets only move up and down or resize in height
    if (gs.mode === 'move') {
      x = g0.mode === 'full' ? 0 : Math.min(Math.max(0, snap(g0.x + dx)), Math.max(0, W - w));
      y = Math.min(Math.max(0, snap(g0.y + dy)), Math.max(0, bottomLimit()));
    } else {
      const d = gs.dir, right = g0.x + g0.w, bottom = g0.y + g0.h;
      if (hz && d.includes('e')) w = Math.max(mw, Math.min(snap(g0.w + dx), W - g0.x));
      if (hz && d.includes('w')) { x = Math.min(Math.max(0, snap(g0.x + dx)), right - mw); w = right - x; }
      if (d.includes('s')) h = Math.min(Math.max(mh, snap(g0.h + dy)), MAX_H);
      if (d.includes('n')) { y = Math.min(Math.max(0, snap(g0.y + dy)), bottom - mh); h = bottom - y; }
    }
    reserve({ id: gs.id, g: { x, y, w, h, z: gs.z, mode: g0.mode, ...(g0.pw ? { pw: g0.pw } : {}) }, resize: gs.mode === 'resize', px: gs.lx - area.getBoundingClientRect().left });
  }
  function endGesture(e) {
    const gs = gesture; if (!gs || (e && e.pointerId != null && e.pointerId !== gs.pid)) return;
    cancelAnimationFrame(gs.raf); step(true);
    gesture = null; gs.ids.forEach(i => cards.get(i)?.el.classList.remove('moving')); document.documentElement.classList.remove('wdDragging');
    try { gs.c.el.releasePointerCapture(gs.pid); } catch {}
    commit(); guides();
    if (!gs.moved && gs.ids.length > 1 && gs.mode === 'move') { selectOnly(gs.id); tools(); }   // a plain click on one of several selected widgets keeps just that one
  }
  area.addEventListener('pointerup', endGesture); area.addEventListener('pointercancel', endGesture); area.addEventListener('lostpointercapture', endGesture);
  area.addEventListener('keydown', e => {   // keyboard: arrows move the focused title's widget, Shift + arrows resize it (Ctrl = bigger steps)
    const hd = e.target.closest && e.target.closest('.wdHd'); if (!editing || !hd || e.target !== hd) return;
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!dir) return;
    const id = hd.parentElement.dataset.w, c = cards.get(id); if (!c || !c.g) return;
    e.preventDefault();
    const W = areaW(), st = GRID * (e.ctrlKey ? 4 : 1), [mw, mh] = MINSZ[typeOf(id)]; let { x, y, w, h } = c.g;
    const mode = c.g.mode || 'free';
    if (e.shiftKey) { if (mode === 'free') w = Math.max(mw, Math.min(w + dir[0] * st, W - x)); h = Math.min(Math.max(mh, h + dir[1] * st), MAX_H); }
    else { if (mode !== 'full') x = Math.min(Math.max(0, x + dir[0] * st), Math.max(0, W - w)); y = Math.min(Math.max(0, y + dir[1] * st), Math.max(0, bottomLimit())); }
    reserve({ id, g: { x, y, w, h, z: c.g.z, mode, ...(c.g.pw ? { pw: c.g.pw } : {}) }, resize: e.shiftKey }); commit();
  });

  /* ---- drag a box over empty space to select every widget it touches; Shift / Ctrl keeps what was already selected; Ctrl+A all, Esc none, Delete removes ---- */
  let mq = null;
  scroller.addEventListener('pointerdown', e => {
    if (!editing || e.button !== 0 || gesture || bg || mq || !area.clientWidth) return;
    if (e.target.closest('.wd, #wdTools, .card, .blkHd, button, input, select, textarea, a, label, .rh, #selBar')) return;
    const sr = scroller.getBoundingClientRect(); if (e.clientX > sr.left + scroller.clientWidth || e.clientY > sr.top + scroller.clientHeight) return;   // the scroll bar
    const ar = area.getBoundingClientRect();
    mq = { pid: e.pointerId, ax: e.clientX - ar.left, ay: e.clientY - ar.top, lx: e.clientX, ly: e.clientY, moved: false, add: e.shiftKey || e.ctrlKey || e.metaKey, base: new Set(group), el: null };
    try { scroller.setPointerCapture(e.pointerId); } catch {}
  });
  scroller.addEventListener('mousedown', e => { if (mq) e.preventDefault(); });
  scroller.addEventListener('pointermove', e => {
    if (!mq || e.pointerId !== mq.pid) return;
    mq.lx = e.clientX; mq.ly = e.clientY;
    const ar = area.getBoundingClientRect(), bx = e.clientX - ar.left, by = e.clientY - ar.top;
    if (!mq.moved && Math.hypot(bx - mq.ax, by - mq.ay) < 4) return;
    mq.moved = true;
    const x = Math.min(mq.ax, bx), y = Math.min(mq.ay, by), w = Math.abs(bx - mq.ax), h = Math.abs(by - mq.ay);
    if (!mq.el) { mq.el = document.createElement('div'); mq.el.className = 'wdMarq'; area.appendChild(mq.el); }
    Object.assign(mq.el.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    const hit = [...cards].filter(([, c]) => c.g && c.g.x < x + w && c.g.x + c.g.w > x && c.g.y < y + h && c.g.y + c.g.h > y).map(([id]) => id);
    selectMany([...(mq.add ? mq.base : []), ...hit], hit[hit.length - 1] || [...mq.base].pop()); tools();
  });
  function endMarquee(e) {
    if (!mq || (e && e.pointerId != null && e.pointerId !== mq.pid)) return;
    const m = mq; mq = null; m.el?.remove();
    try { scroller.releasePointerCapture(m.pid); } catch {}
    if (!m.moved && !m.add) { selectOnly(null); tools(); }   // a click on empty space selects nothing
  }
  scroller.addEventListener('pointerup', endMarquee); scroller.addEventListener('pointercancel', endMarquee);
  const typing = t => t && t.closest && t.closest('input,select,textarea,[contenteditable]');
  addEventListener('keydown', e => {
    if (!editing || panel.hidden || typing(e.target)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && cards.size) { e.preventDefault(); e.stopPropagation(); selectMany([...cards.keys()], sel); tools(); }
    else if (e.key === 'Escape' && (group.size || sel)) { e.preventDefault(); e.stopPropagation(); selectOnly(null); tools(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && group.size) { e.preventDefault(); e.stopPropagation(); [...group].forEach(id => showWidget(id, false)); }
  }, true);

  /* ---------- the "Back to reading" card and the PDF grid: blocks that can be moved like widgets ----------
     In the normal flow until moved. Moving one gives it a place (x, y, w; the height is whatever it needs) in the same coordinates as the widgets, and the page
     closes up around the gap. Only on the Library page with nothing typed in the search box, where the widgets are shown too. */
  const BLK = { cont: { title: 'Back to reading', min: 300 }, pdfs: { title: 'Your PDFs', min: 260 } }, PADX = 28, PADY = 2;   // PADX / PADY = where the widget area starts in the shelf
  const blkGeos = () => (cfg.wdBlocks && typeof cfg.wdBlocks === 'object' && !Array.isArray(cfg.wdBlocks)) ? cfg.wdBlocks : {};
  const blkGeo = id => { const g = blkGeos()[id]; return g && [g.x, g.y, g.w].every(Number.isFinite) && g.w > 0 ? g : null; };
  const setBlkGeo = (id, g) => { cfg.wdBlocks = { ...blkGeos(), [id]: g }; };
  const blkOn = () => (cfg.shelfNav || 'all') === 'all' && !($('#shelfSearch').value || '').trim();
  const blkW = () => Math.max(MIN_W, scroller.clientWidth - 2 * PADX);
  const blkMode = g => g.mode || (g.w >= blkW() - 2 ? 'full' : 'free');   // a block that spans the shelf follows the window; older saved layouts have no mode
  const blkFit = (id, g) => {
    const W = blkW(), mode = blkMode(g), w = mode === 'full' ? W : Math.min(Math.max(BLK[id].min, Math.round(g.w)), W);
    const r = { x: mode === 'full' ? 0 : Math.min(Math.max(0, Math.round(g.x)), Math.max(0, W - w)), y: Math.min(Math.max(0, Math.round(g.y)), 1e6), w, mode };
    if (g.pw > 0) r.pw = Math.round(g.pw);
    return r;
  };
  function blkApply(el, g) { el.classList.add('free'); el.style.left = (PADX + g.x) + 'px'; el.style.top = (PADY + g.y) + 'px'; el.style.width = g.w + 'px'; }
  function decorate(el) {
    const id = el.dataset.b; if (!BLK[id] || el.querySelector(':scope>.blkHd')) return;
    blkRO.observe(el);
    el.insertAdjacentHTML('afterbegin', `<div class="blkHd" role="group" aria-label="${BLK[id].title}"><span class="wdGrip">${GRIP}</span><h2>${BLK[id].title}</h2>${id === 'cont' ? `<button class="wdX" data-blk-hide="cont" title="Hide this card (you can show it again in the Widgets bar)" aria-label="Hide ${BLK[id].title}">${XICON}</button>` : ''}</div>`);
    el.insertAdjacentHTML('beforeend', '<i class="rh rh-w" data-d="w"></i><i class="rh rh-e" data-d="e"></i>');
  }
  function placeBlocks() {
    shelves.querySelectorAll('.blk').forEach(el => {
      decorate(el);
      const g = blkGeo(el.dataset.b);
      if (g && blkOn()) blkApply(el, blkFit(el.dataset.b, g));
      else { el.classList.remove('free'); el.style.left = el.style.top = el.style.width = ''; }
    });
  }
  let bg = null, bt = 0;
  const blkRO = new ResizeObserver(() => { clearTimeout(bt); bt = setTimeout(() => { if (!gesture && !bg) reserve(); }, 60); });   // covers or view changes alter the grid's height
  shelves.addEventListener('pointerdown', e => {
    if (!editing || e.button !== 0 || bg || gesture || !blkOn()) return;
    const el = e.target.closest('.blk'); if (!el) return;
    const handle = e.target.closest('.rh'), hd = e.target.closest('.blkHd');
    if ((!handle && !hd) || e.target.closest('button')) return;
    e.preventDefault(); closePop();
    const r = el.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
    const g0 = { x: Math.round(r.left - sr.left - PADX), y: Math.round(r.top - sr.top - PADY + scroller.scrollTop), w: Math.round(r.width), mode: el._g?.mode || 'free', ...(el._g?.pw ? { pw: el._g.pw } : {}) };
    sel = el.dataset.b; group.clear(); tools();
    try { el.setPointerCapture(e.pointerId); } catch {}
    bg = { id: el.dataset.b, el, pid: e.pointerId, mode: handle ? 'resize' : 'move', dir: handle ? handle.dataset.d : '', sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, st0: scroller.scrollTop, g0, g: g0, free: e.altKey, raf: 0 };
    el.classList.add('moving'); document.documentElement.classList.add('wdDragging');
    commit();
    blkApply(el, g0);   // from now on it floats where it stood, and the page closes up around the gap
  });
  shelves.addEventListener('mousedown', e => { if (editing && e.target.closest('.blkHd,.rh') && !e.target.closest('button')) e.preventDefault(); });
  shelves.addEventListener('pointermove', e => {
    if (!bg || e.pointerId !== bg.pid) return;
    bg.lx = e.clientX; bg.ly = e.clientY; bg.free = e.altKey;
    if (!bg.raf) bg.raf = requestAnimationFrame(() => stepBlock());
  });
  function stepBlock(final) {
    const b = bg; if (!b) return; b.raf = 0;
    if (!final) {
      const sr = scroller.getBoundingClientRect();
      const v = b.ly < sr.top + 40 ? -Math.ceil((sr.top + 40 - b.ly) / 3) : b.ly > sr.bottom - 40 ? Math.ceil((b.ly - sr.bottom + 40) / 3) : 0;
      if (v) { scroller.scrollTop += v; b.raf = requestAnimationFrame(() => stepBlock()); }
    }
    const W = blkW(), sn = b.free ? 1 : GRID, snap = v => Math.round(v / sn) * sn, min = BLK[b.id].min;
    const dx = b.lx - b.sx, dy = b.ly - b.sy + scroller.scrollTop - b.st0, g0 = b.g0;
    let { x, y, w } = g0, mode = g0.mode;
    if (b.mode === 'move') { x = Math.min(Math.max(0, snap(g0.x + dx)), Math.max(0, W - w)); y = Math.min(Math.max(0, snap(g0.y + dy)), 1e6); }
    else if (b.dir === 'e') w = Math.max(min, Math.min(snap(g0.w + dx), W - g0.x));
    else { const right = g0.x + g0.w; x = Math.min(Math.max(0, snap(g0.x + dx)), right - min); w = right - x; }
    if (b.mode === 'resize') mode = 'free';
    b.g = { x, y, w, mode, ...(g0.pw ? { pw: g0.pw } : {}) }; reserve({ id: b.id, g: b.g, resize: b.mode === 'resize' });
  }
  function endBlock(e) {
    const b = bg; if (!b || (e && e.pointerId != null && e.pointerId !== b.pid)) return;
    cancelAnimationFrame(b.raf); stepBlock(true);
    bg = null; b.el.classList.remove('moving'); document.documentElement.classList.remove('wdDragging');
    try { b.el.releasePointerCapture(b.pid); } catch {}
    commit(); guides();
  }
  shelves.addEventListener('pointerup', endBlock); shelves.addEventListener('pointercancel', endBlock); shelves.addEventListener('lostpointercapture', endBlock);
  shelves.addEventListener('click', e => { const h = e.target.closest('[data-blk-hide]'); if (h && editing) { cfg.contHidden = true; saveCfg(); redrawShelf(); status('Back to reading hidden. Add it again from the bar below.', 'ok'); } });

  area.addEventListener('click', e => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { if (editing) showWidget(rm.dataset.rm, false); return; }
    const cell = e.target.closest('.wc[data-k]');
    if (cell && !editing && !cell.closest('.hmLegend')) openPop(cell);
  });
  area.addEventListener('click', e => {
    const b = e.target.closest('#wdTools button'); if (!b) return;
    const ids = targets(), many = ids.length > 1;
    if (b.dataset.s) { cfg.wdSchemes = { ...(cfg.wdSchemes || {}), ...Object.fromEntries((ids.length ? ids : [sel]).map(id => [id, b.dataset.s])) }; saveCfg(); render(true); tools(); }
    else if (b.dataset.t === 'del') ids.forEach(id => showWidget(id, false));
    else if (b.dataset.t === 'full' || b.dataset.t === 'fill') many ? setModeGroup(b.dataset.t) : setMode(sel, b.dataset.t);
    else { many ? applyScaleGroup(100) : applyScale(sel, 100); commit(); }
  });
  area.addEventListener('input', e => { if (e.target.matches('#wdTools .wdScale')) group.size > 1 ? applyScaleGroup(+e.target.value) : applyScale(sel, +e.target.value); });
  area.addEventListener('change', e => { if (e.target.matches('#wdTools .wdScale')) commit(); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) setPanel(false); });
  area.addEventListener('submit', async e => {
    e.preventDefault(); if (editing) return;   // no adding pages while arranging widgets
    const inp = e.target.querySelector('input'), n = clampN(inp.value, 1, 9999, 0);
    if (!n) return status('Type how many pages you read today', 'bad');
    if (await op({ inc: { day: dayKey(), pages: n } })) { inp.value = ''; status(`Added ${n} ${n === 1 ? 'page' : 'pages'} to today`, 'ok'); render(true); }
  });

  /* ---------- deleting the reading log (the button lives in Settings → Bookshelf): says what goes, and has to be typed ---------- */
  async function clearLog() {
    if (!loaded) await refresh();
    const days = Object.keys(log.days), pages = days.reduce((n, k) => n + (log.days[k] | 0), 0), s = streakOf(log.days, opt().dayGoal, dayKey());
    if (!days.length) return status('Your reading log is already empty', 'ok');
    const ok = await askDelete({
      title: 'Delete your reading log?', lead: 'You are about to permanently delete:',
      items: [
        `${days.length.toLocaleString()} ${days.length === 1 ? 'day' : 'days'} of reading history, ${pages.toLocaleString()} ${pages === 1 ? 'page' : 'pages'} in all (the whole reading-activity grid)`,
        'Your progress toward this week’s goal',
        `Your daily streak (${s.current} ${s.current === 1 ? 'day' : 'days'} now, best ${s.best})`,
      ],
      keep: 'Your PDFs, bookshelf, goals and widget layout are not touched. This cannot be undone.',
      phrase: 'I want to delete my reading log', action: 'Delete reading log',
    });
    if (!ok) return;
    if (await op({ clear: true })) { counted.clear(); dwell.key = ''; if (playSound) playSound('delete'); status('Reading log deleted', 'ok'); render(true); }
  }

  /* click a day: small editor next to it */
  function closePop() { if (pop) { pop.remove(); pop = null; } }
  function openPop(cell) {
    closePop();
    const k = cell.dataset.k, cur = log.days[k] | 0;
    pop = document.createElement('div'); pop.id = 'wdPop'; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', 'Edit pages for ' + prettyDay(k));
    pop.innerHTML = `<b>${prettyDay(k)}</b><label>Pages read<input class="wdNum" type="number" min="0" max="99999" value="${cur || ''}" placeholder="0"></label><div class="wdPopBtns"><button class="sbtn" data-a="clear"${cur ? '' : ' disabled'}>Clear</button><button class="sbtn pri" data-a="save">Save</button></div>`;
    document.body.appendChild(pop);
    const r = cell.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(innerWidth - pw - 8, r.left + r.width / 2 - pw / 2)) + 'px';
    pop.style.top = (r.bottom + 8 + ph > innerHeight ? Math.max(8, r.top - ph - 8) : r.bottom + 8) + 'px';
    const inp = pop.querySelector('input'); inp.focus(); inp.select();
    const save = async n => { if (await op({ set: { day: k, pages: n } })) { closePop(); render(true); } };
    pop.onclick = e => { const a = e.target.closest('button')?.dataset.a; if (a === 'save') save(clampN(inp.value, 0, 99999, 0)); else if (a === 'clear') save(0); };
    pop.onkeydown = e => { if (e.key === 'Enter') save(clampN(inp.value, 0, 99999, 0)); else if (e.key === 'Escape') { e.stopPropagation(); closePop(); } };
  }
  document.addEventListener('pointerdown', e => { if (pop && !pop.contains(e.target) && !e.target.closest('.wc[data-k]')) closePop(); }, true);

  addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => render(), 120); });
  new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => render(), 120); }).observe($('#shelfScroll'));
  setInterval(tick, 1000);

  return {
    render, refresh, closePop, clearLog, tidy, layoutBlocks: () => render(),
    sync() { if (!editing) panel.hidden = true; render(true); if (inUse() && !loaded) refresh(); },
  };
}
