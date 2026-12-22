import * as pdfjsLib from './lib/pdf.min.mjs';
import { sanitizeAnnotations, ANNOTATION_LIMITS } from './annotation-validation.mjs';
import { initWidgets } from './widgets.mjs';
import { TONES, DEFAULT_CUSTOM, toneOf, toneSpec, toneKey, mapPixels } from './tone.mjs';
import { askDelete, confirmOpen } from './confirm.mjs';
import { unpackPdfForReader, IncrementalPdfSession } from './pdf-incremental.mjs';
const $ = s => document.querySelector(s);
/* The Library view: side by side, a Library opened over an open PDF is a page of its own (this same app with ?shelf=1) in a window-sized transparent view above
   every pane (src/tabs.js, openShelf). Nothing underneath is resized, raised or covered by a picture, so nothing underneath can flicker or jump. */
const HOST = new URLSearchParams(location.search).get('shelf') === '1';
if (HOST) { document.documentElement.classList.add('shelfHost'); document.body.classList.add('shelfHost'); }
var hostDoc = { has: false, id: null };   // HOST only: the PDF of the pane the Library was opened from (told by the window)
const hasDoc = () => HOST ? hostDoc.has : !!pdfDoc;   // is there a PDF to go back to?
const curDocId = () => HOST ? hostDoc.id : (pdfDoc ? docId : null);

/* ---------- window controls: frameless window (see main.js), so these ghost buttons do what the OS's
   min/max/close used to. The library header and the reading toolbar are themselves the drag handle
   (see "-webkit-app-region" in styles.css) — double-clicking empty space in either also toggles maximize. */
if (window.winctl) {
  $('#wcMin').onclick = () => winctl.minimize();
  $('#wcMax').onclick = () => winctl.toggleMax();
  $('#wcClose').onclick = () => winctl.close();
  const setMaxed = on => { $('#winctl').classList.toggle('maxed', on); $('#wcMax').title = on ? 'Restore' : 'Maximize'; };
  winctl.isMaximized().then(setMaxed).catch(() => {});
  winctl.onMaxChange(setMaxed);
  for (const row of [$('#shelfBar'), $('#bar')]) {
    row?.addEventListener('dblclick', e => { if (e.target === row || e.target.classList.contains('sp')) winctl.toggleMax(); });
  }
}

/* ---------- debug log (Settings > Debug log) ----------
   Off by default, and when it is off every dbg() call returns on its first line and no listener is installed, so there is no cost.
   When on (decided by the server when Moon Reader starts, so the log really starts at launch), events are queued in memory,
   formatted and sent in small batches while the browser is idle-ish (every 1.5 s), and the server appends them to
   %APPDATA%\PDFViewer\logs\debug-<pid>.log next to its own events. Nothing here ever blocks drawing, scrolling or saving. */
const DBG = { on: null, q: [], t0: performance.now(), timer: 0, last: Object.create(null) };
const dbgTok = new URLSearchParams(location.search).get('t');
const p2 = n => (n < 10 ? '0' : '') + n;
const dbgStamp = t => { const d = new Date(t); return p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()) + '.' + String(d.getMilliseconds()).padStart(3, '0'); };
const dbgStr = d => { if (d == null) return ''; if (typeof d === 'string') return d; try { return JSON.stringify(d); } catch { return String(d); } };
function dbg(ev, d) {
  if (DBG.on === false) return;
  if (DBG.q.length > 6000) DBG.q.splice(0, 1000);   // never grow without bound (e.g. while the server is unreachable)
  DBG.q.push([Date.now(), performance.now() - DBG.t0, ev, d]);
  if (DBG.on && !DBG.timer) DBG.timer = setTimeout(dbgFlush, 1500);
}
function dbgT(key, ms, ev, d) {   // same as dbg(), but at most once per `ms` for this key (scrolling, mouse moves, zooming)
  if (DBG.on === false) return;
  const n = performance.now(); if (n - (DBG.last[key] || -1e9) < ms) return; DBG.last[key] = n; dbg(ev, d);
}
function dbgFlush() {
  clearTimeout(DBG.timer); DBG.timer = 0;
  if (!DBG.on || !DBG.q.length) return Promise.resolve();
  const items = DBG.q.splice(0, 300);
  const body = items.map(x => dbgStamp(x[0]) + ' +' + Math.round(x[1]) + 'ms ' + x[2] + (x[3] == null ? '' : ' ' + dbgStr(x[3]).slice(0, 1500))).join('\n');
  const p = fetch('/api/debuglog', { method: 'POST', body, keepalive: body.length < 30000, headers: { 'X-Token': dbgTok } })
    .then(r => r.text()).then(t => { if (t === '0') { DBG.on = false; DBG.q.length = 0; } }).catch(() => {});
  if (DBG.q.length) DBG.timer = setTimeout(dbgFlush, 300);
  return p;
}
async function dbgFlushAll() { for (let i = 0; i < 100 && DBG.on && DBG.q.length; i++) await dbgFlush(); }   // used by Export log: everything queued reaches the file first
const dbgEl = el => {   // short description of an element: tag#id.class[page]
  if (!el || !el.tagName) return '';
  let r = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '');
  const c = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''; if (c) r += '.' + c;
  const pgEl = el.closest && el.closest('[data-i]'); if (pgEl) r += '[p' + (+pgEl.dataset.i + 1) + ']';
  return r;
};
const dbgTyping = el => !!el && (/^(TEXTAREA|INPUT|SELECT)$/.test(el.tagName) || el.isContentEditable);
function dbgAttach() {   // installed only when logging is on
  const o = { capture: true, passive: true };
  addEventListener('error', e => dbg('js-error', (e.message || 'error') + ' @' + String(e.filename || '').split('/').pop() + ':' + (e.lineno || 0) + ':' + (e.colno || 0) + (e.error && e.error.stack ? '\n' + String(e.error.stack).slice(0, 600) : '')));
  addEventListener('unhandledrejection', e => { const r = e.reason; dbg('js-unhandled-rejection', r && r.stack ? String(r.stack).slice(0, 700) : dbgStr(r instanceof Error ? r.message : r)); });
  for (const k of ['error', 'warn']) {
    const orig = console[k].bind(console);
    console[k] = (...a) => { try { dbg('console.' + k, a.map(x => x instanceof Error ? (x.stack || x.message) : dbgStr(x)).join(' ').slice(0, 1500)); } catch {} orig(...a); };
  }
  addEventListener('pointerdown', e => dbg('ptr-down', { b: e.button, ty: e.pointerType, x: e.clientX | 0, y: e.clientY | 0, el: dbgEl(e.target), tool }), o);
  addEventListener('pointerup', e => dbg('ptr-up', { b: e.button, x: e.clientX | 0, y: e.clientY | 0, el: dbgEl(e.target), drawing: !!cur }), o);
  addEventListener('pointercancel', e => dbg('ptr-cancel', { el: dbgEl(e.target) }), o);
  addEventListener('pointermove', e => dbgT(cur ? 'pmd' : 'pm', cur ? 40 : 150, cur ? 'ptr-draw' : 'ptr-move', { x: e.clientX | 0, y: e.clientY | 0, el: dbgEl(e.target) }), o);
  addEventListener('click', e => { const b = e.target.closest && e.target.closest('button,a,label,select,input'); if (b) dbg('click', dbgEl(b) + (b.title ? ' "' + b.title.slice(0, 40) + '"' : '')); }, o);
  addEventListener('dblclick', e => dbg('dblclick', { x: e.clientX | 0, y: e.clientY | 0, el: dbgEl(e.target) }), o);
  addEventListener('contextmenu', e => dbg('contextmenu', dbgEl(e.target)), o);
  addEventListener('keydown', e => {
    if (dbgTyping(e.target) && e.key.length === 1) return;   // never record what is typed into a note, a field or the path box
    dbg('key', (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + (e.metaKey ? 'Meta+' : '') + e.key + (e.repeat ? ' (repeat)' : '') + (dbgTyping(e.target) ? ' [typing in ' + dbgEl(e.target) + ']' : ''));
  }, o);
  addEventListener('keyup', e => { if (e.key === 'Control' || e.key === 'Alt' || e.key === 'Shift') dbg('key-up', e.key); }, o);
  addEventListener('wheel', e => dbgT('wh', 120, 'wheel', { dy: e.deltaY | 0, ctrl: e.ctrlKey, top: view.scrollTop | 0 }), o);
  addEventListener('scroll', e => dbgT('sc', 250, 'scroll', { el: e.target === document ? 'document' : dbgEl(e.target), top: e.target.scrollTop | 0, pg: ($('#pg') || {}).value || ($('#pg') || {}).textContent }), o);
  addEventListener('resize', () => dbgT('rs', 200, 'resize', { w: innerWidth, h: innerHeight, dpr: devicePixelRatio }));
  addEventListener('focus', () => dbg('window-focus')); addEventListener('blur', () => dbg('window-blur'));
  addEventListener('online', () => dbg('net-online')); addEventListener('offline', () => dbg('net-offline'));
  document.addEventListener('visibilitychange', () => { dbg('visibility', document.visibilityState); if (document.visibilityState === 'hidden') dbgFlush(); });
  addEventListener('pagehide', () => { dbg('pagehide'); dbgFlush(); });
  addEventListener('beforeunload', () => { dbg('beforeunload', { dirty }); dbgFlush(); });
  document.addEventListener('selectionchange', () => dbgT('sel', 300, 'selection', { len: String(getSelection()).length }));
  addEventListener('dragenter', e => dbgT('dg', 500, 'drag-enter', { files: e.dataTransfer ? e.dataTransfer.items.length : 0 }), o);
  addEventListener('drop', e => dbg('drop', { files: e.dataTransfer ? [...e.dataTransfer.files].map(f => ({ n: f.name, size: f.size })) : [] }), o);
  try { new PerformanceObserver(l => { for (const x of l.getEntries()) dbg('long-task', { ms: Math.round(x.duration), at: Math.round(x.startTime) }); }).observe({ entryTypes: ['longtask'] }); } catch {}
  setInterval(() => {   // heartbeat: a small snapshot every 30 s, to see growth and stalls over time
    let a = 0; try { for (const k in ann) a += ann[k].length; } catch {}
    const m = performance.memory;
    dbg('heartbeat', { heapMB: m ? Math.round(m.usedJSHeapSize / 1048576) : null, pages: pages.length, rendered: pages.filter(p => p.on).length, queue: rq.length, active: rqActive, ann: a, hist: hist.length, dirty, saving, scale: +scale.toFixed(3), tool });
  }, 30000);
}
dbg('boot', { ua: navigator.userAgent, screen: screen.width + 'x' + screen.height, win: innerWidth + 'x' + innerHeight, dpr: devicePixelRatio, cores: navigator.hardwareConcurrency, memGB: navigator.deviceMemory, lang: navigator.language, worker: typeof Worker !== 'undefined', osReduceMotion: matchMedia('(prefers-reduced-motion:reduce)').matches });
fetch('/api/debuglog', { headers: { 'X-Token': dbgTok } }).then(r => r.text()).then(t => {
  if (t !== '1') { DBG.on = false; DBG.q.length = 0; return; }
  DBG.on = true;
  for (const [at, m] of (window.__dbgEarly || [])) DBG.q.unshift([at, 0, 'early-error', m]);
  window.__dbgEarly = null;
  dbgAttach(); dbgFlush();
}).catch(() => { DBG.on = false; DBG.q.length = 0; });
pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.mjs';
/* The pdf.js parsing worker (a 1.2 MB script) is started once, at launch, and shared by every document opened afterwards. It used to be created
   by the first getDocument(), so the very first PDF waited for the worker to download, compile and start. */
let mainPdfWorker = null;
function pdfWorker() {
  try { if (!mainPdfWorker || mainPdfWorker.destroyed) mainPdfWorker = new pdfjsLib.PDFWorker({ name: 'moonreader' }); } catch { mainPdfWorker = null; }
  return mainPdfWorker;
}
const PDF_OPTS = { cMapUrl: './lib/cmaps/', cMapPacked: true, standardFontDataUrl: './lib/standard_fonts/', wasmUrl: './lib/wasm/', iccUrl: './lib/iccs/', isEvalSupported: false, enableXfa: false };

// Offloads the actual page rasterizing to render-worker.mjs so a complex page never blocks scrolling.
// Fully optional: anything that goes wrong here (unsupported browser, worker failing to start or erroring
// mid-session) just falls back to rendering on the main thread exactly as before, page by page.
// (This used to also require 'transferFromImageBitmap' on CanvasRenderingContext2D. That method only exists on ImageBitmapRenderingContext,
// so the test was false in every browser and the worker was never started: all drawing ran on the UI thread.)
let useWorkerRender = typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
// Pool of render workers: several pages rasterize truly in parallel on separate CPU cores (each worker holds its own copy of the PDF,
// which costs RAM but makes scrolling through heavy documents smooth). Size follows the CPU, 2..6 workers.
/* Performance level 1..5 (Settings > System). 3 is the default. Each step trades memory for smoothness:
   workers = parallel page renderers (each keeps its own copy of the PDF), pre = screens rendered ahead, keep = screens kept cached,
   dpr = sharpness cap (1.25 / 1.5 / 2 x device pixel ratio). */
const CORES = navigator.hardwareConcurrency || 4, clampI = (v, a, b) => Math.max(a, Math.min(b, v));
const PERF = [null,
  { name: 'Lowest · 2 GB', hint: '1 renderer, 1 screen ahead, 1.25× sharpness cap. For PCs with about 2 GB of RAM.', w: () => 1, pre: 1, keep: 2.5, dpr: 1.25, th: 150 },
  { name: 'Low · 4 GB', hint: '2 renderers, 2 screens ahead, 1.5× sharpness cap. For PCs with about 4 GB of RAM.', w: () => Math.min(2, Math.max(1, CORES - 1)), pre: 2, keep: 4, dpr: 1.5, th: 400 },
  { name: 'Balanced', hint: 'Up to 4 renderers, 3 screens ahead. Good for 8 GB of RAM.', w: () => Math.min(4, Math.max(1, CORES - 2)), pre: 3, keep: 8, dpr: 2, th: 1000 },
  { name: 'High', hint: 'Up to 6 renderers, 4 screens ahead, 12 screens kept ready. Good for 16 GB of RAM.', w: () => Math.min(6, Math.max(2, CORES - 2)), pre: 4, keep: 12, dpr: 2, th: 2000 },
  { name: 'Maximum', hint: 'Up to 8 renderers, 6 screens ahead, 20 screens kept ready. Smoothest, uses the most RAM.', w: () => Math.min(8, Math.max(2, CORES - 2)), pre: 6, keep: 20, dpr: 2, th: 4000 },
];
let perfLvl = 0, THUMB_CAP = 1000, RW_COUNT = 2, RQ_CONCURRENCY = 2, PRELOAD_MARGIN = '3500px 0px', KEEP_MARGIN = '9000px 0px', DPR_CAP = 2;
function perfVars(l) {
  perfLvl = l; const P = PERF[l], sh = Math.max(700, screen.height || 1000);
  RW_COUNT = P.w(); RQ_CONCURRENCY = RW_COUNT; DPR_CAP = P.dpr; THUMB_CAP = P.th;   // always at least one core stays free for the UI
  PRELOAD_MARGIN = Math.round(sh * P.pre) + 'px 0px'; KEEP_MARGIN = Math.round(sh * P.keep) + 'px 0px';
}
perfVars(3);
let rWorkers = []; const rPending = new Map(), rReqW = new Map(); let rReqId = 0;
const tidy = page => { try { page.cleanup(); } catch {} };   // pdf.js keeps every drawn page's operator list + decoded images until told to let go
function killWorkers() {
  for (const resolve of rPending.values()) resolve({ type: 'rendererror' });
  rPending.clear(); rReqW.clear();
  for (const r of rWorkers) { try { r.w.terminate(); } catch {} }
  rWorkers = []; clearTimeout(growT); growT = 0;
}
function failWorker() { useWorkerRender = false; killWorkers(); }
function postDoc(r) { if (!origBytes) return; const copy = origBytes.slice(); try { r.w.postMessage({ type: 'doc', gen, bytes: copy.buffer }, [copy.buffer]); r.gen = gen; } catch {} }
function postDocToWorkers() { for (const r of rWorkers) postDoc(r); }
function spawnWorker() {
  const r = { w: new Worker('render-worker.mjs', { type: 'module' }), load: 0, gen: -1 };
  r.w.onmessage = e => { const m = e.data; if (!m) return; if (m.type === 'workerfail') { dbg('worker-fail', { msg: String(m.error).slice(0, 300) }); failWorker(); return; } const resolve = rPending.get(m.reqId); if (resolve) { rPending.delete(m.reqId); resolve(m); } };
  r.w.onerror = () => failWorker();
  rWorkers.push(r); return r;
}
/* Renderers start one at a time. Starting all of them together when a PDF opens (up to 8 threads, each downloading pdf.js, compiling it and parsing its
   own copy of the file) is what made the first open stutter. One renderer is enough to paint the first screen; the others join, a few hundred ms apart,
   once page 1 is visible (growWorkers). Settings > Performance still decides how many there end up being. */
function ensureWorker(n = 1) {
  if (!useWorkerRender) return;
  try { while (rWorkers.length < Math.min(n, RW_COUNT)) { const r = spawnWorker(); if (origBytes) postDoc(r); } } catch { failWorker(); }
}
let growT = 0;
function growWorkers() {
  clearTimeout(growT); growT = 0;
  if (animBusy()) { growT = setTimeout(growWorkers, 200); return; }
  if (!useWorkerRender || !pdfDoc || !rWorkers.length || rWorkers.length >= RW_COUNT) return;
  ensureWorker(rWorkers.length + 1); pump();
  if (rWorkers.length < RW_COUNT) growT = setTimeout(growWorkers, 350);
}
/* While the shelf is showing and no PDF is open yet: start one renderer so it has already loaded pdf.js when the first page is needed. */
function warmRenderer() {
  if (!useWorkerRender || rWorkers.length) return;
  try { const r = spawnWorker(); r.w.postMessage({ type: 'warm' }); } catch { failWorker(); }
}
const pickWorker = () => rWorkers.reduce((a, b) => (b.gen === gen && (!a || b.load < a.load) ? b : a), null);   // only renderers that already have this document
const COLORS = ['#ffe600','#00f5a0','#00d4ff','#ff4dd8','#ff3355','#3d7bff','#111111'];
const FONT = '"Segoe UI", Arial, sans-serif', LH = 1.25;
const MAX_TEXT_NOTE_RASTER_PIXELS = 4_000_000;
const MAX_TOTAL_TEXT_RASTER_PIXELS = 32_000_000;
const RANGE = { hl: [4, 40], mk: [4, 40], pen: [1, 12], text: [8, 64], erase: [4, 80] };   // erase = diameter of the eraser circle, in page units
const size = { hl: 14, mk: 14, pen: 3, text: 16, erase: 12 };
const ICON = {
  hl: '<path d="M14 4l6 6-9 9H5v-6z"/><path d="M4 22h16"/>',
  mk: '<path d="M3 15c3-7 6 3 9-3s5-4 9-8"/><path d="M3 21h18"/>',
  pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  text: '<path d="M5 7V4h14v3"/><path d="M12 4v16"/><path d="M9 20h6"/>',
  erase: '<path d="M20 20H9l-5.5-5.5a2 2 0 0 1 0-2.8L13 2.2a2 2 0 0 1 2.8 0L21 7.4a2 2 0 0 1 0 2.8L12 19"/>'
};
const TITLES = { hl: 'Highlight text – drag over text; start on blank space or hold Alt to draw freehand (Ctrl+1 · H)', mk: 'Freehand highlighter – draw anywhere, over text or not (Ctrl+2 · M)', pen: 'Pen (Ctrl+3 · P)', text: 'Text (Ctrl+4 · T)', erase: 'Eraser (Ctrl+5 · E)' };

const TC_DEF = { hl: COLORS[0], mk: COLORS[0], pen: COLORS[0], text: '#111111' };   // text is black by default
const DEF = { as: true, perTool: true, textBlack: false, zs: 3, ha: .55, hp: .12, dictSrc: 'cambridge', dpw: 260, dph: 300, dpf: 13, hideEdgeBar: true, dbgLog: true, browser: 'auto', browserPath: '', wpOpacity: .35, wpContrast: 1, perf: 3, wdScheme: 'green', wdSchemes: {}, contHidden: false, wdAuto: true, wdDayGoal: 10, wdWeekGoal: 100, wdWeekStart: 1, snd: 50, sound: true, openAnim: 'slide', shelfSort: 'recent', shelfView: 'grid', shelfSize: 150, shelfGroup: true, shelfTag: '', shelfNav: 'all', sbPicOn: true, sbPic: '', sbCollapsed: null, sbWidth: 248, tagOrder: [], tagColors: {}, anim: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 2 }, cfg = { ...DEF, custom: [], dark: false, tc: { ...TC_DEF }, wallpaper: '' };
let color = TC_DEF.hl, tool = 'hl';
let pdfDoc = null, origBytes = null, pdfSession = null, pageEditSeq = Object.create(null), metaSeq = 0, fname = '', pages = [], ann = {}, hist = [], cur = null, editor = null;
let docRevision = null, externalChangeOnLoad = false, recoveryMode = false, invalidMetadataOnLoad = false;
let rev = 0, gen = 0, fails = 0, retryT = 0, saveP = null, isCopy = false;
let viewOnly = false;   // the same PDF is being edited in another tab
let noSave = false, docId = null, opening = false;   // noSave: the open PDF is encrypted, so marks can't be written back · docId: id of the document that is really shown · opening: an open is in progress   // rev: edit counter · gen: which document is open · isCopy: edits go to a copy, not the original
let scale = 1, fit = true, dirty = false, saving = false, again = false, timer = null, zt = null, rz = null, raf = 0, obs = null, kobs = null, tokC = 0;
let scrollDir = 1, lastTop = 0, lastScrollT = 0, scrollVel = 0, scrollEndT = 0;
const scrollingFast = () => scrollVel > 2.5 && performance.now() - lastScrollT < 140;   // px per ms   // which way the person is scrolling: pages ahead are rendered first
const rq = []; let rqActive = 0;   // render queue: throttles & prioritizes so a fast scroll doesn't fire many heavy rasters at once
const view = $('#view'), pagesEl = $('#pages'), pg = $('#pg');

/* ---------- toolbar setup ---------- */
Object.keys(ICON).forEach(t => {
  const b = document.createElement('button');
  b.className = 'b' + (t === tool ? ' on' : ''); b.dataset.t = t; b.title = TITLES[t];
  b.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON[t]}</svg>`;
  b.onclick = () => setTool(t);
  $('#tools').appendChild(b);
});
new ResizeObserver(() => moveInd(true)).observe($('#tools'));   // also fires when the toolbar is hidden or shown (Ctrl+B)
const known = {};   // each setting as this page last read or wrote it
const took = c => { for (const k in c) known[k] = JSON.stringify(cfg[k]); };
let st = 0; const saveCfg = () => { clearTimeout(st); st = setTimeout(async () => {
  const patch = {}; for (const k in cfg) if (JSON.stringify(cfg[k]) !== known[k]) patch[k] = cfg[k];
  if (!Object.keys(patch).length) return;
  const body = JSON.stringify(patch);
  dbg('settings-save', { keys: Object.keys(patch) });
  try { const r = await call('/api/settings?patch=1', { method: 'POST', body }); if (!r.ok) return; for (const [k, v] of Object.entries(JSON.parse(body))) known[k] = JSON.stringify(v); if (HOST) window.shelfHost?.settingsSaved(); } catch {}
}, 400); };
/** Picks up widget settings changed in another tab or window (never over a change of our own that is not saved yet). */
async function pullCfg() {
  let changed = false;
  try {
    const c = await (await call('/api/settings')).json();
    for (const k in c) if (/^(widgets$|wd|contHidden$)/.test(k) && JSON.stringify(cfg[k]) === known[k] && JSON.stringify(c[k]) !== known[k]) { cfg[k] = c[k]; known[k] = JSON.stringify(c[k]); changed = true; }
  } catch {}
  return changed;
}
const forcedBlack = t => t === 'text' && cfg.textBlack;
function colorFor(t) {   // which color a tool should start with
  if (forcedBlack(t)) return TC_DEF.text;
  if (cfg.perTool && t && cfg.tc && cfg.tc[t]) return cfg.tc[t];
  return color;   // feature off: one shared color
}
function setColor(c) {   // user picked a color for the current tool
  color = c;
  if (cfg.perTool && tool && tool !== 'erase' && RANGE[tool] && !forcedBlack(tool)) { cfg.tc = cfg.tc || { ...TC_DEF }; cfg.tc[tool] = c; saveCfg(); }
  if (editor) editor._setC(c);
}
function altColor(e) {   // Alt+1..7 = the swatches, in order (also works while typing text)
  if (!e.altKey || e.ctrlKey || e.metaKey) return false;
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(e.code || ''); if (!m) return false;
  const i = +m[1] - 1; if (i >= COLORS.length) return false;
  e.preventDefault(); playSound('click'); setColor(COLORS[i]); renderSw(true); return true;
}
function applyToolColor() { color = colorFor(tool); if (editor) editor._setC(color); renderSw(); }
function renderSw(pop) {   // pop = the person just picked a colour. A tool change only moves the selection ring: nothing is rebuilt or re-animated, so nothing jumps.
  const box = $('#swatches'), key = cfg.custom.join(',');
  if (box.dataset.key === key && box.children.length) {
    box.querySelectorAll('.sw').forEach(b => { const on = b.dataset.c === color; b.classList.toggle('sel', on); b.classList.remove('pop'); if (on && pop) { b.offsetWidth; b.classList.add('pop'); } });
    const cc = $('#cc'); if (cc) cc.value = color; return;
  }
  box.dataset.key = key; box.innerHTML = '';
  const mk = (c, custom) => {
    const b = document.createElement('button');
    b.className = 'sw' + (c === color ? ' sel' + (pop ? ' pop' : '') : ''); b.dataset.c = c; b.style.background = c; b.title = c + (custom ? ' (right-click to remove)' : '') + (!custom && COLORS.indexOf(c) < 9 ? '  ·  Alt+' + (COLORS.indexOf(c) + 1) : '');
    b.onclick = () => { setColor(c); renderSw(true); if (editor) editor.focus(); };
    if (custom) b.oncontextmenu = e => { e.preventDefault(); cfg.custom = cfg.custom.filter(x => x !== c); saveCfg(); renderSw(); };
    box.appendChild(b);
  };
  COLORS.forEach(c => mk(c)); cfg.custom.forEach(c => mk(c, true));
  const cc = document.createElement('input'); cc.type = 'color'; cc.id = 'cc'; cc.title = 'Custom color'; cc.value = color;
  cc.onchange = () => { setColor(cc.value); pop = true; if (!COLORS.includes(color) && !cfg.custom.includes(color)) { cfg.custom.push(color); cfg.custom = cfg.custom.slice(-8); saveCfg(); } renderSw(); };
  box.appendChild(cc);
}
const KEYS = ['anim', 'snd', 'perf', 'zs', 'ha', 'hp', 'dpw', 'dph', 'dpf', 'wpOpacity', 'wpContrast'];
const clampN = (v, d, lo, hi) => Math.min(hi, Math.max(lo, +v || d));
function applyDictStyle() {   // size + font of the definition popup (querySelector, so it is safe to call early)
  const s = $('#dictpop').style;
  s.setProperty('--dpw', clampN(cfg.dpw, 260, 160, 640) + 'px');
  s.setProperty('--dph', clampN(cfg.dph, 300, 100, 640) + 'px');
  s.setProperty('--dpf', clampN(cfg.dpf, 13, 10, 28) + 'px');
}
// The wallpaper is stored as a data: URL, which the browser re-parses every time it is put in a style. Convert it ONCE to a blob: URL
// and only touch the image when the picture really changes; the sliders then only change opacity/contrast (cheap compositor work).
let wpSrc = null, wpUrl = '';
function wpImageUrl() {
  if (cfg.wallpaper === wpSrc) return wpUrl;
  if (wpUrl.startsWith('blob:')) URL.revokeObjectURL(wpUrl);
  wpSrc = cfg.wallpaper; wpUrl = '';
  if (wpSrc) {
    try {
      const i = wpSrc.indexOf(','), mime = (/^data:([^;,]+)/.exec(wpSrc) || [])[1] || 'image/jpeg', bin = atob(wpSrc.slice(i + 1)), u8 = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) u8[k] = bin.charCodeAt(k);
      wpUrl = URL.createObjectURL(new Blob([u8], { type: mime }));
    } catch { wpUrl = wpSrc; }
  }
  return wpUrl;
}
function applyWallpaperLook() {   // sliders: opacity + contrast only, never re-sets the picture
  const wp = $('#homeWallpaper');
  wp.style.opacity = cfg.wallpaper ? clampN(cfg.wpOpacity, .35, 0, 1) : 0;
  wp.style.filter = `contrast(${clampN(cfg.wpContrast, 1, .3, 2)})`;
}
function applyWallpaper() {      // picture added / removed / settings loaded
  const url = wpImageUrl(), img = url ? `url("${url}")` : 'none';
  const wpEl = $('#homeWallpaper'); wpEl.style.backgroundImage = img; wpEl.classList.toggle('on', !!cfg.wallpaper);
  applyWallpaperLook();
  $('#wpClear').disabled = !cfg.wallpaper;
  $('#wpOpacity').disabled = $('#wpContrast').disabled = !cfg.wallpaper;
  document.querySelectorAll('.wpThumb').forEach(t => { t.style.backgroundImage = img; t.textContent = cfg.wallpaper ? '' : (t.dataset.empty || ''); });
}
// value read-outs next to the sliders
const RO = { anim: v => ['Off', 'Subtle', 'Full'][clampI(Math.round(+v), 0, 2)], snd: v => (+v ? v + '%' : 'Off'), perf: v => (PERF[clampI(Math.round(+v), 1, 5)] || PERF[3]).name, zs: v => v, ha: v => Math.round(v * 100) + '%', hp: v => (+v).toFixed(2), dpw: v => v + ' px', dph: v => v + ' px', dpf: v => v + ' px', wpOpacity: v => Math.round(v * 100) + '%', wpContrast: v => (+v).toFixed(2) + '×' };
function syncReadouts() { document.querySelectorAll('output[data-for]').forEach(o => { const el = document.getElementById(o.dataset.for); if (el) o.textContent = (RO[o.dataset.for] || (v => v))(el.value); }); }
addEventListener('input', e => { const t = e.target; if (t && t.type === 'range' && t.id) { const o = document.querySelector('output[data-for="' + t.id + '"]'); if (o) o.textContent = (RO[t.id] || (v => v))(t.value); } });
// settings tabs
function moveTabInd(jump) {
  const ind = $('#stabInd'), on = document.querySelector('#set .stab.on');
  if (!on || !on.offsetWidth) return;
  if (jump) ind.classList.add('jump');
  ind.style.width = on.offsetWidth + 'px'; ind.style.transform = `translateX(${on.offsetLeft}px)`; ind.style.opacity = 1;
  if (jump) { ind.offsetWidth; ind.classList.remove('jump'); }
}
new ResizeObserver(() => moveTabInd(true)).observe($('.setTabs'));   // also fires when Settings is opened
function setTab(name) {
  const order = [...document.querySelectorAll('#set .stab')].map(b => b.dataset.tab), prev = document.querySelector('#set .setPane:not([hidden])');
  const dir = prev ? Math.sign(order.indexOf(name) - order.indexOf(prev.dataset.pane)) : 0;
  document.querySelectorAll('#set .stab').forEach(b => { const on = b.dataset.tab === name; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  document.querySelectorAll('#set .setPane').forEach(p => p.hidden = p.dataset.pane !== name);
  $('#setBody').scrollTop = 0; moveTabInd();
  const now = document.querySelector('#set .setPane:not([hidden])');
  if (dir && now && now !== prev) anim(now, [{ opacity: 0, transform: `translateX(${dir * 22}px)` }, { opacity: 1, transform: 'none' }], 260);
}
document.querySelectorAll('#set .stab').forEach(b => {
  b.onclick = () => setTab(b.dataset.tab);
  b.onkeydown = e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const tabs = [...document.querySelectorAll('#set .stab')], i = tabs.indexOf(b), n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    e.preventDefault(); setTab(n.dataset.tab); n.focus();
  };
});
const syncSet = () => { KEYS.forEach(k => $('#' + k).value = cfg[k]); $('#as').checked = cfg.as; $('#tabNew').checked = cfg.tabAlwaysNew === true; $('#tabRestore').checked = cfg.tabRestore !== false; $('#trackNew').checked = cfg.trackNew !== false; $('#soundOn').checked = cfg.sound !== false; $('#rc').checked = cfg.perTool !== false; $('#tb').checked = !!cfg.textBlack; $('#dictsrc').value = cfg.dictSrc || 'cambridge'; $('#oanim').value = oaMode();  $('#dbgl').checked = cfg.dbgLog !== false; if (typeof syncBrowser === 'function') syncBrowser(); if (shelfReady) { syncShelfBar(); if (homeOpen) drawShelf(); } applyDictStyle(); applyWallpaper(); applySbPic(); syncReadouts(); };
$('#trackNew').onchange = e => { cfg.trackNew = e.target.checked; saveCfg(); };
$('#dbgl').onchange = e => { cfg.dbgLog = e.target.checked; saveCfg(); status(cfg.dbgLog ? 'Activity log will be on from next launch' : 'Activity log will be off from next launch', 'ok'); };
$('#exportLog').onclick = async () => {
  status('Exporting log…', 'busy');
  try {
    await dbgFlushAll();
    const r = await call('/api/export-log', { method: 'POST' }); const t = await r.text();
    if (!r.ok) throw new Error(t);
    status('Log saved to ' + t, 'ok');
  } catch (e) { status('Could not export the log', 'bad'); }
};
$('#tabNew').onchange = e => { cfg.tabAlwaysNew = e.target.checked; saveCfg(); };
$('#tabRestore').onchange = e => { cfg.tabRestore = e.target.checked; saveCfg(); };
// used by the tab manager (src/tabs.js)
/* Coming back to a PDF that is already open fades it in softly (a little longer when it was reached from the bookshelf) */
function softIn(flash) {
  const am = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--am'));
  if (am === 0) return;   // animations are off in Settings
  const k = Number.isFinite(am) ? am : 1, ease = 'cubic-bezier(.22,1,.36,1)';
  document.body.animate([{ opacity: flash ? .35 : .55 }, { opacity: 1 }], { duration: (flash ? 760 : 340) * k, easing: ease });
  if (flash) $('#wrap').animate([{ transform: 'scale(.988)' }, { transform: 'none' }], { duration: 760 * k, easing: ease });
}
window.mrTab = {
  painted: () => new Promise(res => {
    const check = () => (!opening && (homeOpen || pdfDoc)) ? requestAnimationFrame(() => requestAnimationFrame(() => { delete document.documentElement.dataset.boot; res(); })) : setTimeout(check, 30);
    check();
  }),
  enter: () => $(homeOpen ? '#shelfMain' : '#view').animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' }),
  park: () => viewPark(),   // the tab manager is about to show this tab after a shelf: out of sight first, then show(true) slides it in
  leave: () => {   // this tab was just covered by another one: finish any bookshelf motion now, while nobody is looking
    document.documentElement.dataset.still = '1';
    if (homeOpen && pdfDoc) hideHome();
  },
  show: async (flash, slide) => {
    if (slide && AMS()) viewIn(); else if (!document.documentElement.classList.contains('park')) softIn(flash);   // taking over after a shelf: slide in from the right (no dim, no scale); parked and not yet sliding: wait for it; plain tab switch: soft fade   // a tab that takes over after a shelf slides in from the right (no dim, no scale); a plain tab switch still fades softly
    if (!pdfDoc) await lockOpen(openCurrent);
    if (!pdfDoc) return;
    if (homeOpen) hideHome();
    if (flash) status('Already open', 'ok');
  },
  say: (m, k) => status(m, k || ''),
  flush: async () => (cfg.as && dirty && !noSave) ? flush() : true,
  prepareClose: () => {   // the tab is about to close: stop everything that is still working so the teardown is quick. Only when nothing is unsaved.
    if (dirty || saving) return false;
    try { clearTimeout(timer); clearTimeout(retryT); clearTimeout(growT); rq.length = 0; gen++; if (obs) obs.disconnect(); if (kobs) kobs.disconnect(); killWorkers(); pages.forEach(P => { try { cancelRender(P); } catch {} }); pagesEl.style.display = 'none'; } catch {}
    return true;
  },
  sync: async () => {
    requestAnimationFrame(() => requestAnimationFrame(() => delete document.documentElement.dataset.still));   // visible again: motion is allowed from now on
    const c = await (await call('/api/settings')).json();
    if (Object.keys(c).every(k => JSON.stringify(c[k]) === JSON.stringify(cfg[k]))) return;
    Object.assign(cfg, c); took(c); syncSet(); applyPerf(); applyAnim(); applyToolColor();
  },
};
$('#openLogs').onclick = () => { call('/api/open-logs', { method: 'POST' }).catch(() => status('Could not open the log folder', 'bad')); };
function previewDict() {   // while a size/font slider moves, show a sample popup next to the settings panel
  applyDictStyle();
  const dp = $('#dictpop'), sr = $('#set').getBoundingClientRect();
  dictFrame('Preview', '<div class="dpSrc">Cambridge Dictionary</div><ol><li>A sample definition, so you can see how large the text and the window will be.</li><li>A second line of sample text.</li></ol>');
  place(dp, innerWidth / 2, innerHeight / 2);
  dp.style.left = Math.max(6, sr.left - dp.getBoundingClientRect().width - 12) + 'px'; dp.style.top = Math.max(6, sr.top) + 'px';
}
$('#as').onchange = e => { cfg.as = e.target.checked; saveCfg(); if (!pdfDoc) return; if (cfg.as) { if (dirty) changed(); else status('Autosave on', 'ok'); } else status(dirty ? 'Unsaved – Ctrl+S' : 'Autosave off', dirty ? 'busy' : ''); };
$('#rc').onchange = e => { cfg.perTool = e.target.checked; if (cfg.perTool && cfg.tc && tool) cfg.tc[tool] = cfg.tc[tool] || color; saveCfg(); applyToolColor(); };
$('#soundOn').onchange = e => { cfg.sound = e.target.checked; saveCfg(); stopSounds(); playSound(cfg.sound ? 'click' : 'disable'); };
$('#tb').onchange = e => { cfg.textBlack = e.target.checked; saveCfg(); applyToolColor(); };
$('#dictsrc').onchange = e => { cfg.dictSrc = e.target.value; saveCfg(); };
$('#oanim').onchange = e => { cfg.openAnim = e.target.value; saveCfg(); applyAnim(); playSound('click'); };   // a dropdown choice is not a click event, so it ticks here
KEYS.forEach(k => $('#' + k).oninput = e => { cfg[k] = +e.target.value; saveCfg(); if (k === 'perf') applyPerf(); if (k === 'anim') applyAnim(); if (k.startsWith('dp')) previewDict(); if (k === 'ha') { pages.forEach(drawInk); if (pdfDoc) { markHighlightPagesDirty(); changed(); } } if (k === 'wpOpacity' || k === 'wpContrast') applyWallpaperLook(); });
$('#wpChoose').onclick = () => $('#wpFile').click();
$('#wpFile').onchange = async e => {
  const file = e.target.files && e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const bmp = await createImageBitmap(file);
    const maxDim = 1920, scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    const cw = Math.round(bmp.width * scale), ch = Math.round(bmp.height * scale);
    const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
    cv.getContext('2d').drawImage(bmp, 0, 0, cw, ch);
    cfg.wallpaper = cv.toDataURL('image/jpeg', 0.85);
    applyWallpaper(); saveCfg(); status('Wallpaper updated', 'ok');
  } catch { status('Could not use that image', 'bad'); }
};
function applySbPic() {   // the picture behind the sidebar: on / off, and the person's own picture instead of the default
  const el = $('#sbScene'); if (!el) return;
  const on = cfg.sbPicOn !== false;
  el.hidden = !on;
  if (cfg.sbPic) { el.style.setProperty('--sbpic', `url("${cfg.sbPic}")`); el.dataset.custom = '1'; } else { el.style.removeProperty('--sbpic'); delete el.dataset.custom; }
  $('#sbPicOn').checked = on; $('#sbPicClear').disabled = !cfg.sbPic;
  $('#sbPicThumb').style.backgroundImage = `url("${cfg.sbPic || 'sidebar-scene.jpg'}")`;
}
$('#sbPicOn').onchange = e => { cfg.sbPicOn = e.target.checked; applySbPic(); saveCfg(); };
$('#sbPicChoose').onclick = () => $('#sbPicFile').click();
$('#sbPicFile').onchange = async e => {
  const file = e.target.files && e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const bmp = await createImageBitmap(file), k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    cfg.sbPic = cv.toDataURL('image/jpeg', 0.85); cfg.sbPicOn = true;
    applySbPic(); saveCfg(); status('Sidebar picture updated', 'ok');
  } catch { status('Could not use that image', 'bad'); }
};
$('#sbPicClear').onclick = () => { cfg.sbPic = ''; applySbPic(); saveCfg(); status('Default sidebar picture restored', 'ok'); };
$('#wpClear').onclick = () => { cfg.wallpaper = ''; applyWallpaper(); saveCfg(); status('Wallpaper removed', 'ok'); };
function resetSettings() { const oldHa = cfg.ha; Object.assign(cfg, DEF); cfg.tc = { ...TC_DEF }; syncSet(); applyPerf(); applyAnim(); applyToolColor(); saveCfg(); pages.forEach(drawInk); if (pdfDoc && cfg.ha !== oldHa) { markHighlightPagesDirty(); changed(); } widgets && widgets.sync(); }
$('#reset').onclick = resetSettings;
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || one + 's'}`;
const entryName = e => e.name || String(e.path || '').split(/[\\/]/).pop() || 'PDF';
const nameList = es => { const l = es.slice(0, 6).map(e => '“' + entryName(e) + '”'); if (es.length > 6) l.push(`…and ${(es.length - 6).toLocaleString()} more`); return l; };
$('#clearCache').onclick = async () => {
  if (!await askDelete({
    title: 'Clear the dictionary cache and reset every setting?',
    items: ['Every saved dictionary lookup', 'Every setting goes back to its default: tool colours, sounds, animation, shelf view, reading goals and widget colours'],
    keep: 'Your bookshelf, reading log and PDF files are not touched.', phrase: 'I want to reset all settings', action: 'Clear and reset' })) return;
  resetSettings();
  try { await call('/api/clear-cache', { method: 'POST' }); status('Cache cleared, settings reset', 'ok'); }
  catch { status('Could not clear the cache', 'bad'); }
};
$('#clearLibrary').onclick = async () => {
  if (!await askDelete({
    title: 'Clear your whole bookshelf?',
    items: [`Every PDF entry on your shelf (${plural(libList.length, 'entry', 'entries')})`, 'Their cover pictures, reading progress and collection assignments'],
    keep: 'The PDF files themselves are not touched.', phrase: 'I want to clear my bookshelf', action: 'Clear bookshelf' })) return;
  try {
    await call('/api/clear-library', { method: 'POST' });
    playSound('delete');
    for (const u of thumbs.values()) URL.revokeObjectURL(u);
    thumbs.clear(); libList = []; drawShelf();
    status('Bookshelf cleared', 'ok');
  } catch { status('Could not clear the bookshelf', 'bad'); }
};
$('#clearAll').onclick = async () => {
  if (!await askDelete({
    title: 'Delete EVERYTHING Moon Reader has saved?',
    items: ['All your settings', 'The dictionary cache', `Your whole bookshelf${libList.length ? ` (${plural(libList.length, 'entry', 'entries')})` : ''} with covers, reading progress and collections`,
      'Your reading log and widget layout', 'Kept copies of dropped files, recovery copies of unsaved edits and revision records'],
    keep: 'PDF files that are on your computer are not touched. This cannot be undone, and Moon Reader will reload.', phrase: 'I want to delete everything', action: 'Delete everything' })) return;
  try { await call('/api/clear-all', { method: 'POST' }); await playSound('delete'); await new Promise(r => setTimeout(r, 600)); } catch {}   // let it be heard before the reload
  location.reload();
};
function openWp(on) { const pop = $('#wpPop'); pop.hidden = !on; $('#wpBtn').classList.toggle('open', on); $('#wpBtn').setAttribute('aria-expanded', on); }
$('#wpBtn').onclick = e => { e.stopPropagation(); openWp($('#wpPop').hidden); };
$('#wpGo').onclick = e => { e.stopPropagation(); $('#set').hidden = true; showHome(); openWp(true); };
$('#setClose').onclick = e => { e.stopPropagation(); $('#set').hidden = true; };
let keysFrom = null;
const keysRows = [...document.querySelectorAll('#keys .kr')].map(r => { const keys = [...r.querySelectorAll('kbd')].map(k => k.textContent.toLowerCase()); return { r, keys, h: [r.firstChild.textContent, r.dataset.s || '', ...keys, r.querySelector('.kk').textContent].join(' ').toLowerCase() }; });
function filterKeys() {
  const toks = $('#keysQ').value.toLowerCase().split(/[\s+]+/).filter(Boolean);
  let shown = 0;
  for (const { r, h, keys } of keysRows) { const ok = toks.every(t => t.length > 1 ? h.includes(t) : keys.includes(t));   // a single letter must be a key cap (so "s" finds Ctrl+S, not every word with an s)
    r.hidden = !ok; if (ok) shown++; }
  document.querySelectorAll('#keys .kgrid > div').forEach(col => {   // hide a section heading when none of its rows match
    let head = null, any = false;
    const close = () => { if (head) head.hidden = !any; };
    for (const el of col.children) { if (el.tagName === 'H3') { close(); head = el; any = false; } else if (!el.hidden) any = true; }
    close();
  });
  $('#keysNone').hidden = shown > 0;
}
$('#keysQ').oninput = filterKeys;
function showKeys(on) {
  const k = $('#keys'); if (on === !k.hidden) return;
  if (on) { keysFrom = document.activeElement; $('#set').hidden = true; $('#keysQ').value = ''; filterKeys(); k.hidden = false; $('#keysQ').focus(); }
  else { k.hidden = true; try { keysFrom && keysFrom.focus && keysFrom.focus(); } catch {} keysFrom = null; }
}
$('#keysBtn').onclick = e => { e.stopPropagation(); showKeys(true); };
$('#keysClose').onclick = () => showKeys(false);
$('#keys').addEventListener('mousedown', e => { if (e.target === $('#keys')) showKeys(false); });
$('#keys').addEventListener('keydown', e => {   // keep Tab inside the dialog
  if (e.key !== 'Tab') return; e.preventDefault(); (document.activeElement === $('#keysQ') ? $('#keysClose') : $('#keysQ')).focus();
});
// open Settings beside the button that belongs to the current view
let setAt = null;   // where the person right-clicked, when Settings was opened from that menu
let setUnder = null;   // right and bottom edge of the SHARED toolbar's button (window pixels), when this page's own button is hidden
// Side by side, a panel drawn by a pane cannot leave that pane: Settings then opens in the window-sized view above all panes.
const setElsewhere = () => !HOST && document.body.classList.contains('multi') && !!window.tabbar?.openSettings;
function toggleSet(at) {
  if (setElsewhere()) { $('#set').hidden = true; window.tabbar.openSettings(at); return; }
  setAt = null; setUnder = at; $('#set').hidden = !$('#set').hidden; placeSet();
}
function placeSet() {
  const p = $('#set'), home = document.body.classList.contains('inHome'), r = $(home ? '#sbGear' : '#gear').getBoundingClientRect();
  if (p.hidden) return;
  if (setAt) {
    const w = p.offsetWidth, h = p.offsetHeight, fit = (v, max) => Math.max(8, Math.min(v, max - 8));
    Object.assign(p.style, { left: fit(setAt.x, innerWidth - w) + 'px', top: fit(setAt.y, innerHeight - h) + 'px', right: 'auto', transformOrigin: 'top left' });
    return;
  }
  if (!r.width && setUnder) {
    const w = p.offsetWidth, top = HOST ? setUnder.y + 6 : 8;
    Object.assign(p.style, { left: Math.max(8, Math.min(setUnder.x - w, innerWidth - w - 8)) + 'px', top: top + 'px', right: 'auto', maxHeight: `calc(100vh - ${top + 12}px)`, transformOrigin: 'top right' });
    return;
  }
  p.style.maxHeight = '';
  if (!r.width) { p.style.cssText = ''; return; }   // button not on screen (toolbar hidden): keep the default spot
  const w = p.offsetWidth, h = p.offsetHeight, clamp = (v, max) => Math.max(8, Math.min(v, max - 8));
  const x = clamp(home ? r.right + 8 : r.right - w, innerWidth - w), y = clamp(home ? r.bottom - h : r.bottom + 6, innerHeight - h);
  Object.assign(p.style, { left: x + 'px', top: y + 'px', right: 'auto', transformOrigin: home ? 'bottom left' : 'top right' });
}
new ResizeObserver(placeSet).observe($('#set'));   // fires on open and when the section changes height
addEventListener('resize', placeSet);
$('#gear').onclick = e => { e.stopPropagation(); toggleSet(e.clientY ? { x: e.clientX, y: e.clientY } : null); };
$('#sbGear').onclick = e => { e.stopPropagation(); $('#gear').click(); };
addEventListener('click', e => { if (e.target.closest('#cfm')) return;   // clicks inside a delete dialog are not "outside" the panel that opened it
  if (!e.target.closest('#set')) $('#set').hidden = true; if (!e.target.closest('#wpWrap')) openWp(false); });
addEventListener('keydown', e => {   // Esc closes the open panel first, before any other Esc handler acts
  if (e.key !== 'Escape' || confirmOpen()) return;   // (a delete dialog on top handles its own Esc)
  if (!$('#keys').hidden) { if ($('#keysQ').value) { $('#keysQ').value = ''; filterKeys(); } else showKeys(false); e.stopPropagation(); e.preventDefault(); }
  else if (!$('#set').hidden) { $('#set').hidden = true; e.stopPropagation(); e.preventDefault(); }
  else if (!$('#wpPop').hidden) { openWp(false); e.stopPropagation(); e.preventDefault(); }
}, true);
let toneDrawn = toneKey(cfg);
const applyDark = () => {
  const t = toneOf(cfg), was = document.body.classList.contains('dark'), k = toneKey(cfg);
  document.body.classList.toggle('dark', t.dark); document.body.classList.toggle('night', t.night); $('#dark').classList.toggle('on', t.dark);
  document.documentElement.style.setProperty('--pageBg', t.night ? '#111' : t.bg);
  if ((was !== t.dark || k !== toneDrawn) && typeof pdfDoc !== 'undefined' && pdfDoc && pages.length) { pages.forEach(P => { P.ph?.remove(); P.ph = null; P.thumbTried = false; }); phCount = 0; toneEpoch++;
    const top = view.scrollTop - pagesEl.offsetTop, bot = top + view.clientHeight;
    pages.forEach(P => { if (P.el.offsetTop > bot || P.el.offsetTop + P.el.offsetHeight < top) release(P); });
    rerender(); window.railReset?.(); }   // pages are drawn already in their colours, so redraw them
  toneDrawn = k;
};
/* ---------- reading comfort: page colours (presets or your own), warm light and dimming ---------- */
function setToneId(id) {
  cfg.tone = id; const t = toneOf(cfg); cfg.dark = t.dark; cfg[t.dark ? 'darkTone' : 'lightTone'] = t.id; saveCfg();
}
function applyVeil() {
  const warm = clampN(cfg.warm, 0, 0, 100) / 100, dim = clampN(cfg.dim, 0, 0, 60) / 100, v = $('#veil');
  v.style.background = warm || dim ? `linear-gradient(rgba(0,0,0,${dim}),rgba(0,0,0,${dim})),rgba(255,140,30,${(warm * .4).toFixed(3)})` : '';
  v.style.display = warm || dim ? 'block' : 'none';
}
let toneT = 0;
function drawTonePop() {
  const t = toneOf(cfg), pop = $('#tonePop');
  const sw = Object.entries(TONES).map(([id, x]) => `<button class="toneSw${t.id === id ? ' on' : ''}" data-tone="${id}" style="background:${x.bg};color:${x.fg}" title="${x.name}"><b>Aa</b><span>${x.name}</span></button>`).join('')
    + `<button class="toneSw${t.id === 'custom' ? ' on' : ''}" data-tone="custom" style="background:${t.id === 'custom' ? t.bg : DEFAULT_CUSTOM.bg};color:${t.id === 'custom' ? t.fg : DEFAULT_CUSTOM.fg}" title="Your own colours"><b>Aa</b><span>Custom</span></button>`;
  const cb = t.id === 'custom' ? t.bg : (cfg.toneBg || t.bg), cf = t.id === 'custom' ? t.fg : (cfg.toneFg || t.fg);
  pop.innerHTML = `<div class="toneHead"><b>Page colours</b><button class="b" id="toneClose" aria-label="Close">✕</button></div>
<div class="toneGrid">${sw}</div>
<div class="toneRow"><label>Paper<input type="color" id="toneBg" value="${cb}"></label><label>Text<input type="color" id="toneFg" value="${cf}"></label><span class="toneHint">Pick your own pair of colours</span></div>
<label class="toneSl">Warm light<input type="range" id="toneWarm" min="0" max="100" value="${clampN(cfg.warm, 0, 0, 100)}"></label>
<label class="toneSl">Dim<input type="range" id="toneDim" min="0" max="60" value="${clampN(cfg.dim, 0, 0, 60)}"></label>
<div class="toneFoot"><button class="sbtn" id="toneReset">Reset comfort</button></div>`;
}
function openTone(on, x) {
  const pop = $('#tonePop'); pop.hidden = !on; $('#toneBtn').setAttribute('aria-expanded', on);
  if (!on) return;
  drawTonePop(); const r = $('#toneBtn').getBoundingClientRect(), w = pop.offsetWidth;
  // Under the shared toolbar this page's own button is hidden (no size): use the shared button's position (one pane), else the pane's right edge.
  const right = r.width ? r.right : (!document.body.classList.contains('multi') && x) || innerWidth;
  pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, right - w)) + 'px'; pop.style.top = (r.width ? r.bottom + 8 : 8) + 'px';
}
$('#toneBtn').onclick = e => openTone($('#tonePop').hidden, e.clientX);
document.addEventListener('pointerdown', e => { const p = $('#tonePop'); if (!p.hidden && !p.contains(e.target) && !e.target.closest('#toneBtn')) openTone(false); }, true);
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#tonePop').hidden) openTone(false); });
$('#tonePop').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'toneClose') return openTone(false);
  if (b.id === 'toneReset') { cfg.warm = 0; cfg.dim = 0; saveCfg(); applyVeil(); return drawTonePop(); }
  if (b.dataset.tone) {
    if (b.dataset.tone === 'custom') { cfg.toneBg = cfg.toneBg || DEFAULT_CUSTOM.bg; cfg.toneFg = cfg.toneFg || DEFAULT_CUSTOM.fg; }
    setToneId(b.dataset.tone); applyDark(); drawTonePop();
  }
});
$('#tonePop').addEventListener('input', e => {
  const id = e.target.id;
  if (id === 'toneWarm') { cfg.warm = +e.target.value; applyVeil(); clearTimeout(toneT); toneT = setTimeout(saveCfg, 300); }
  else if (id === 'toneDim') { cfg.dim = +e.target.value; applyVeil(); clearTimeout(toneT); toneT = setTimeout(saveCfg, 300); }
  else if (id === 'toneBg' || id === 'toneFg') {
    cfg[id === 'toneBg' ? 'toneBg' : 'toneFg'] = e.target.value; setToneId('custom');
    document.querySelectorAll('#tonePop .toneSw').forEach(x => x.classList.toggle('on', x.dataset.tone === 'custom'));
    clearTimeout(toneT); toneT = setTimeout(() => { applyDark(); const c = document.querySelector('#tonePop [data-tone=custom]'); if (c) { c.style.background = cfg.toneBg; c.style.color = cfg.toneFg; } }, 220);   // redraw the pages once the colour stops changing
  }
});

// Theme switch: night (or daylight) spreads in a circle from under the button, the theme changes while it is
// covered, then the sky fades away. Night gets twinkling stars and now and then a shooting star.
let sky = null;
function endSky() { if (!sky) return; cancelAnimationFrame(sky.raf); clearTimeout(sky.guard); sky.cv.remove(); sky = null; applyDark(); }
function playSky(night) {
  const cv = document.createElement('canvas'), g = cv.getContext('2d'), btn = $('#dark');
  const W = innerWidth, H = innerHeight, dpr = Math.min(devicePixelRatio || 1, 2);
  cv.id = 'sky'; cv.setAttribute('aria-hidden', 'true'); cv.width = W * dpr; cv.height = H * dpr; g.scale(dpr, dpr);
  const r = btn.getBoundingClientRect(), shown = r.width > 0;   // the toolbar can be hidden (Ctrl+D still works)
  const x = shown ? r.left + r.width / 2 : W / 2, y = shown ? r.top + r.height / 2 : 0;
  const R = Math.hypot(Math.max(x, W - x), Math.max(y, H - y));
  const k = AMS(), COVER = 750 * k, HOLD = 700 * k, FADE = 650 * k, END = COVER + HOLD + FADE;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const count = night ? Math.min(220, Math.round(W * H / 7000)) * (+cfg.perf <= 2 ? .5 : 1) : 0;
  const stars = Array.from({ length: count }, () => ({ x: rnd(0, W), y: rnd(0, H), s: Math.random() ** 3 * 1.7 + .5, p: rnd(0, 7), v: rnd(.004, .011) }));
  const shoot = at => ({ at, x: rnd(W * .15, W * .85), y: rnd(H * .08, H * .4), dir: Math.random() < .5 ? -1 : 1, len: rnd(90, 170) });
  const flyers = [];
  if (night && Math.random() < .75) flyers.push(shoot(rnd(.45, .85) * COVER));
  if (night && Math.random() < .3) flyers.push(shoot(COVER + rnd(.2, .7) * HOLD));
  const [near, far, rim] = night ? ['#252a63', '#070917', '182,157,248'] : ['#fff1c4', '#f3f6fd', '255,190,80'];
  const fill = g.createRadialGradient(x, y, 0, x, y, R); fill.addColorStop(0, near); fill.addColorStop(.7, far);
  let t0 = 0, switched = false;
  const frame = now => {
    t0 ||= now;
    const t = now - t0;
    if (t >= END) return endSky();
    const p = Math.min(1, t / COVER), e = p < .5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
    const rad = e * (R + 60);
    if (p === 1 && !switched) { switched = true; applyDark(); }
    g.clearRect(0, 0, W, H);
    g.globalAlpha = t < COVER + HOLD ? 1 : 1 - ((t - COVER - HOLD) / FADE) ** 2;
    g.save();
    g.beginPath(); g.arc(x, y, rad, 0, 7); g.fillStyle = fill; g.fill(); g.clip();
    const base = g.globalAlpha;
    g.fillStyle = g.strokeStyle = '#fff';
    for (const s of stars) {
      const tw = .65 + .35 * Math.sin(s.p + t * s.v);
      g.globalAlpha = base * tw;
      g.beginPath(); g.arc(s.x, s.y, s.s * (.8 + .2 * tw), 0, 7); g.fill();
      if (s.s > 1.6) { const l = s.s * 4 * tw; g.lineWidth = .7; g.beginPath(); g.moveTo(s.x - l, s.y); g.lineTo(s.x + l, s.y); g.moveTo(s.x, s.y - l); g.lineTo(s.x, s.y + l); g.stroke(); }
    }
    for (const f of flyers) {
      const q = (t - f.at) / (600 * k);
      if (q <= 0 || q >= 1) continue;
      const hx = f.x + f.dir * q * 320, hy = f.y + q * 160, tx = hx - f.dir * f.len * .89, ty = hy - f.len * .45;
      const tail = g.createLinearGradient(hx, hy, tx, ty); tail.addColorStop(0, '#fff'); tail.addColorStop(1, 'rgba(180,170,255,0)');
      g.globalAlpha = base * Math.sin(q * Math.PI);
      g.strokeStyle = tail; g.lineWidth = 2; g.lineCap = 'round'; g.beginPath(); g.moveTo(hx, hy); g.lineTo(tx, ty); g.stroke();
      g.beginPath(); g.arc(hx, hy, 2, 0, 7); g.fill();
    }
    g.restore();
    if (p < 1) {   // glowing edge of the spreading circle
      const glow = g.createRadialGradient(x, y, Math.max(0, rad - 50), x, y, rad + 40);
      glow.addColorStop(0, `rgba(${rim},0)`); glow.addColorStop(.55, `rgba(${rim},${.55 * (1 - p * p)})`); glow.addColorStop(1, `rgba(${rim},0)`);
      g.fillStyle = glow; g.beginPath(); g.arc(x, y, rad + 40, 0, 7); g.fill();
    }
    if (shown) {   // cut the button out, so the sky comes from underneath it
      g.save(); g.globalCompositeOperation = 'destination-out'; g.globalAlpha = 1; g.fillStyle = '#000';
      g.beginPath(); g.roundRect(r.left, r.top, r.width, r.height, 7); g.fill(); g.restore();
    }
    sky.raf = requestAnimationFrame(frame);
  };
  document.body.appendChild(cv);
  sky = { cv, raf: requestAnimationFrame(frame), guard: setTimeout(endSky, END + 500) };   // the guard covers a minimised window
}
$('#dark').onclick = () => {
  endSky();
  setToneId(toneOf(cfg).dark ? (cfg.lightTone || 'paper') : (cfg.darkTone || 'night'));
  // Only the Animations slider decides (its default already follows Windows "reduce motion"), so a person can switch the sky back on.
  dbg('theme-switch', { night: cfg.dark, anim: cfg.anim, ams: AMS(), osReduce: matchMedia('(prefers-reduced-motion:reduce)').matches });
  if (!AMS()) return applyDark();
  $('#dark').classList.toggle('on', cfg.dark);
  playSky(cfg.dark);
};
addEventListener('resize', endSky);
renderSw(); syncSet();
function setTool(t) {
  if (editor) editor.blur();
  closeFmenu();
  tool = t === tool ? null : t; dbg('tool', tool || 'none');
  if (tool) applyToolColor();
  document.querySelectorAll('#tools .b').forEach(b => b.classList.toggle('on', b.dataset.t === tool));
  moveInd();
  pagesEl.className = (tool && tool !== 'hl' ? 't' : 'sel') + (tool ? ' tool-' + tool : '');
  syncSlider();
}
function syncSlider() {
  if (tool !== 'erase') $('#erasePreview')?.setAttribute('hidden', '');
  const r = RANGE[tool], el = $('#range');
  el.disabled = !r;
  if (r) { el.min = r[0]; el.max = r[1]; el.value = size[tool]; }
  dot();
}
function dot() {
  const v = tool && RANGE[tool] ? size[tool] : 0;
  const d = tool === 'text' ? Math.min(18, 4 + v * .28) : Math.min(18, 3 + v * .45);
  $('#bigdot').style.cssText = `width:${d}px;height:${d}px`;
}
let eraseT = 0;
function hideErasePreview() { clearTimeout(eraseT); $('#erasePreview').hidden = true; }
function showErasePreview() {   // a circle in the middle of the page area, exactly as big as what the eraser will cover at this zoom
  const el = $('#erasePreview'), r = view.getBoundingClientRect(), d = size.erase * scale;
  el.style.cssText = `width:${d}px;height:${d}px;left:${r.left + r.width / 2}px;top:${r.top + r.height / 2}px`;
  el.hidden = false; clearTimeout(eraseT); eraseT = setTimeout(hideErasePreview, 1200);
}
$('#range').oninput = e => { if (RANGE[tool]) { size[tool] = +e.target.value; dot(); if (tool === 'text' && editor) editor._set(size.text); if (tool === 'erase') showErasePreview(); } };
$('#range').onchange = () => { if (editor) editor.focus(); };
syncSlider(); pagesEl.className = 'sel tool-hl';

function status(t, k) { dbg('status', t + (k ? ' [' + k + ']' : '')); if (k === 'bad') finishOpenAnim(); if ($('#stext').textContent !== t) anim($('#stext'), [{ opacity: 0, transform: 'translateY(7px)' }, { opacity: 1, transform: 'none' }], 200, 'ease-out'); $('#stext').textContent = t; $('#dot').className = k || ''; $('#status').title = t + (isCopy ? '\nThe original file could not be found, so your edits are saved to a copy inside %APPDATA%\\PDFViewer\\dropped. Open the PDF with the Open button (or from the library) to save into the original.' : ''); }
const updateUndo = () => $('#undo').disabled = !hist.length;

/* ---------- opening (talks to the local launcher) ---------- */
const T = new URLSearchParams(location.search).get('t');
const call = (p, o = {}) => {
  const pr = fetch(p, { ...o, headers: { ...(o.headers || {}), 'X-Token': T } });
  if (DBG.on === false || p === '/api/ping') return pr;
  const t0 = performance.now(), path = String(p).split('?')[0], m = o.method || 'GET';
  return pr.then(r => { dbg('api', m + ' ' + path + ' -> ' + r.status + ' in ' + Math.round(performance.now() - t0) + 'ms'); return r; },
    e => { dbg('api-fail', m + ' ' + path + ' after ' + Math.round(performance.now() - t0) + 'ms: ' + (e && e.name) + ' ' + (e && e.message)); throw e; });
};
const ping = () => call('/api/ping').catch(() => {});
setInterval(ping, 5000); document.addEventListener('visibilitychange', ping); addEventListener('focus', ping);   // heartbeat: lets the launcher know the window is still open
call('/api/version').then(r => r.text()).then(v => $('#ver').textContent = 'Moon Reader v' + v).catch(() => {});
call('/api/settings').then(r => r.json()).then(c => { Object.assign(cfg, c); cfg.custom ||= []; cfg.tc = { ...TC_DEF, ...(c.tc || {}) }; cfg.wallpaper ||= ''; took(cfg); syncSet(); widgets && widgets.sync(); applyPerf(); applyAnim(); applyToolColor(); applyDark(); applyVeil(); moveInd(true); }).catch(() => {});
applyPerf(); applyAnim();
/* Only one open at a time: a second click / drop while one is running would race it (two loads writing into the same pages). */
async function lockOpen(fn) {
  if (opening) return;
  opening = true;
  try { if (editor) editor.blur(); return await fn(); } finally { opening = false; }
}
/* The server switches to the new file before this page does. If the open then fails, point the server back at the
   document that is still on screen, so a later save can never land in the wrong file. */
async function resync(id) {
  if (!pdfDoc || !id) return;
  try { await call('/api/open?id=' + encodeURIComponent(id) + '&quiet=1', { method: 'POST' }); } catch {}
}
async function openCurrent() {
  const prev = docId; dbg('open-start');
  try {
    if (progT) sendProgress();   // save the place in the PDF we are leaving
    const r = await (await call('/api/current')).json();
    viewOnly = !!r.readOnly;
    if (!r.name) { if (!pdfDoc) showHome(); return false; }
    resumePage = r.pages && r.page > 1 ? r.page : 0;
    const fr = await call('/api/file?id=' + encodeURIComponent(r.id));
    if (!fr.ok) throw new Error('file request failed: ' + fr.status);
    dbg('open-file', { name: r.name, id: r.id, bytes: fr.headers.get('content-length') });
    await load(await fr.arrayBuffer(), r.name, r.id, fr.headers.get('X-MoonReader-Revision'), fr.headers.get('X-MoonReader-External-Change') === '1');
    (window.requestIdleCallback ? requestIdleCallback(uploadThumb, { timeout: 4000 }) : setTimeout(uploadThumb, 1500));   // never in the middle of the first render
    return true;
  } catch (e) {
    console.error(e); dbg('open-fail', e && (e.stack || e.message)); status((e && e.userMsg) || 'Could not open file', 'bad');
    await resync(prev);
    if (!pdfDoc) showHome();
    return false;
  }
}
function pickFile() { armWhoosh(); return lockOpen(pickFileNow); }
async function pickFileNow() {
  if (!(await flush())) return;   // never switch files while edits are still unsaved
  try { const r = await (await call('/api/pick', { method: 'POST' })).json(); if (r.name && r.changed) await openCurrent(); }
  catch (e) { console.error(e); status('Open failed', 'bad'); }
}
$('#open').onclick = $('#open2').onclick = pickFile;

/* ---------- drop a PDF on the window to open it ---------- */
let dragN = 0;
const hasFiles = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragN++; $('#dropov').hidden = false; });
addEventListener('dragleave', e => {
  if (!hasFiles(e)) { if (dragIds && !e.relatedTarget) window.paneZones?.hide(); return; }
  if (--dragN <= 0) { dragN = 0; $('#dropov').hidden = true; window.paneZones?.hide(); }
});
/* Over the edge of the pane a PDF (from Explorer, or a cover from the shelf) shows the half it would open in: left, right, above or below this pane.
   The middle keeps the old behaviour. Covers only show it near the outer edge, so moving covers around and dropping them on the sidebar still works. */
addEventListener('dragover', e => {
  e.preventDefault();
  const pz = window.paneZones;
  if (hasFiles(e)) {
    e.dataTransfer.dropEffect = 'copy';
    const z = pz ? pz.zone(e) : null; pz && pz.show(z); $('#dropov').hidden = !!z;
  } else if (dragIds && pz) {
    const z = e.target.closest && e.target.closest('#sb') ? null : pz.zone(e, true);
    pz.show(z); if (z) { e.dataTransfer.dropEffect = 'copy'; document.querySelectorAll('.card.dropbefore').forEach(x => x.classList.remove('dropbefore')); }
  }
});
addEventListener('dragend', () => window.paneZones?.hide(), true);
addEventListener('drop', e => {   // a cover dropped on a pane edge opens that PDF beside this pane
  const z = window.paneZones?.current;
  if (!dragIds || hasFiles(e) || !z) return;
  e.preventDefault(); e.stopPropagation();
  const id = dragIds[0]; dragIds = null; window.paneZones.hide();
  $('#home').classList.remove('dragcards'); document.querySelectorAll('.card.dragging,.card.dropbefore').forEach(x => x.classList.remove('dragging', 'dropbefore'));
  openBeside(id, z);
}, true);
async function openBeside(id, zone) {
  try {
    window.tabdrag?.place(zone);
    const r = await call('/api/open?id=' + encodeURIComponent(id), { method: 'POST' }), j = await r.json().catch(() => ({}));
    if (j.routed) { status(zone === 'window' ? 'Opened in a new window' : 'Opened beside', 'ok'); return; }
    if (!r.ok || !j.name) { status('Could not open – file missing', 'bad'); return; }
    await openCurrent();
  } catch (err) { console.error(err); status('Open failed', 'bad'); }
  finally { window.tabdrag?.place(null); }
}
addEventListener('drop', e => {
  e.preventDefault(); dragN = 0; $('#dropov').hidden = true;
  const zone = window.paneZones?.current || null; window.paneZones?.hide();
  const fs = [...((e.dataTransfer && e.dataTransfer.files) || [])]; if (!fs.length) return;
  const f = fs.find(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (f) { if (!zone) armWhoosh(); openDropped(f, zone); } else status('That file is not a PDF', 'bad');
});
function openDropped(f, zone) { return lockOpen(() => openDroppedNow(f, zone)); }
async function openDroppedNow(f, zone) {
  try {
    status('Opening ' + f.name + '…', 'busy');
    if (!(await flush())) return;
    if (zone) window.tabdrag?.place(zone);   // dropped on a pane edge: the new tab goes on that side of this pane
    // the page cannot see where a dropped file lives; the desktop shell supplies the real path (without it, a copy is kept below)
    let fp = ''; try { fp = (window.moonReader && window.moonReader.pathForFile(f)) || ''; } catch {}   // the desktop shell reads the real path from the OS drop
    const q = fp ? `path=${encodeURIComponent(fp)}` : `name=${encodeURIComponent(f.name)}&size=${f.size}&mtime=${f.lastModified}`;
    let j = await (await call('/api/locate?' + q, { method: 'POST' })).json();
    if (j.routed) { status('Ready', 'ok'); return; }
    if (j.name) { await openCurrent(); return; }   // found: edits are saved back to the original file
    const buf = await f.arrayBuffer();
    const r = await call('/api/drop?name=' + encodeURIComponent(f.name), { method: 'POST', body: buf }); j = await r.json();
    if (!r.ok || !j.name) throw new Error(j.error || 'drop failed');
    if (await openCurrent()) {   // read it back from the server, so a copy that already holds earlier edits is not overwritten with the bare original
      isCopy = true; status('Working on a copy – original not found', 'busy');
    }
  } catch (e) { console.error(e); status('Could not open that file', 'bad'); if (!pdfDoc) showHome(); }
  finally { if (zone) window.tabdrag?.place(null); }
}

/* ---------- library shelf: recently opened, frequently opened ---------- */
let homeOpen = false, libList = [];
/* ---------- animation helpers ---------- */
function AMS() { return [0, .55, 1][clampI(Math.round(+cfg.anim), 0, 2)]; }   // motion scale: off / subtle / full
function oaMode() { return cfg.openAnim === 'fade' ? 'fade' : 'slide'; }   // older choices (glass, morph, spring...) all become the slide
function applyAnim() { document.documentElement.style.setProperty('--am', AMS()); document.documentElement.dataset.oa = oaMode(); }
function anim(el, frames, ms, easing = 'cubic-bezier(.2,.8,.2,1)') { const a = AMS(); if (a && el && el.animate) try { return el.animate(frames, { duration: ms * a, easing }); } catch {} }
/* the sliding highlight behind the active tool button */
function moveInd(jump) {
  const ind = $('#toolInd'), on = document.querySelector('#tools .b.on');
  if (!on || !on.offsetWidth) { ind.classList.remove('show'); return; }
  if (jump || !ind.classList.contains('show')) ind.classList.add('jump');
  ind.style.width = on.offsetWidth + 'px'; ind.style.height = on.offsetHeight + 'px'; ind.style.top = on.offsetTop + 'px';
  ind.style.transform = `translateX(${on.offsetLeft}px)`; ind.classList.add('show');
  if (ind.classList.contains('jump')) { ind.offsetWidth; ind.classList.remove('jump'); }   // flush, so only later moves are animated
}
/* Opening a PDF from the shelf: the clicked cover lifts (and breathes if the PDF is slow), the PDF loads behind the shelf, and once page 1 is painted
   the whole shelf slides away to the left (hideHome) so the reader is never blank. Going back is the reverse (showHome). The slide itself is CSS (#home). */
let oa = null, oaTimer = 0, oaPending = false;
const EXPO = 'cubic-bezier(.16,1,.3,1)';
function openAnimStart(card) {
  finishOpenAnim(true); const a = AMS(); if (!a) return;
  slideHint();   // the layers the slide needs are made now, during the lift, so the slide itself starts smooth
  const cv = card.querySelector('.cv'); if (!cv) return;
  const SH = '0 7px 14px #000a,0 0 0 1px #ffffff14', SH2 = '0 22px 40px #000e,0 0 0 1px #ffffff33';
  const lift = cv.animate([{ transform: 'none', boxShadow: SH }, { transform: 'translateY(-7px) scale(1.045)', boxShadow: SH2 }], { duration: 170 * a, easing: EXPO, fill: 'forwards' });
  oa = { anims: [lift], card, t: performance.now() }; oaPending = true;
  oa.pulse = setTimeout(() => card.classList.add('ld'), 300 * a);
  clearTimeout(oaTimer); oaTimer = setTimeout(() => finishOpenAnim(true), 7000);   // safety: never leave it stuck
}
function landOpenAnim() {   // the PDF is loaded: the shelf leaves at once (page 1 paints underneath while it travels)
  if (!oa || !oaPending) return; oaPending = false;
  const o = oa, a = AMS();
  clearTimeout(oaTimer); oaTimer = setTimeout(() => { finishOpenAnim(true); if (homeOpen) hideHome(); }, 2500);
  const lead = a ? Math.max(0, 170 * a - (performance.now() - o.t)) : 0;   // the cover's lift always finishes first: the shelf never leaves the instant you click
  const t0 = performance.now(), ready = () => { const P = pages[0]; return !P || P.on || performance.now() - t0 > 40; };   // don't make the person wait: the shelf needs ~100 ms to uncover the page, which is about how long page 1 takes to paint
  const go = () => { if (oa !== o) return; hideHome(true); clearTimeout(oaTimer); oaTimer = setTimeout(() => finishOpenAnim(true), 420 * (a || 1)); };   // the lifted cover stays lifted until the shelf has left
  const wait = () => { if (oa !== o) return; if (ready()) go(); else requestAnimationFrame(wait); };
  setTimeout(() => requestAnimationFrame(wait), lead);
}
function finishOpenAnim(now) {
  clearTimeout(oaTimer); oaPending = false; const o = oa; oa = null; if (!o) return;
  clearTimeout(o.pulse); if (o.card) o.card.classList.remove('ld');
  o.anims.forEach(x => { try { x.cancel(); } catch {} });
}

/* UI sounds: decoded once into memory and played through Web Audio, so a click is heard instantly and rapid clicks overlap instead of cutting off. */
const SOUNDS = { click: 'click.mp3', whoosh: 'whoosh.mp3', scroll: 'scroll.wav', delete: 'delete.mp3', disable: 'disable.mp3' };
const SND = { ctx: null, buf: {}, loading: null, live: new Set(), scroll: null, scrollT: 0 };
function sndInit() {
  if (SND.loading) return SND.loading;
  try { SND.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }); } catch { return (SND.loading = Promise.resolve()); }
  const get = async (k, url) => { try { SND.buf[k] = await SND.ctx.decodeAudioData(await (await fetch(url)).arrayBuffer()); } catch {} };
  return (SND.loading = Promise.all(Object.entries(SOUNDS).map(([k, url]) => get(k, 'sounds/' + url))));
}
function playSound(kind) {
  const vol = (+cfg.snd || 0) / 100; if (!vol) return Promise.resolve();
  if (cfg.sound === false && kind !== 'disable') return Promise.resolve();   // "Sounds" switch: only the goodbye sound may play
  return sndInit().then(() => {
    const b = SND.buf[kind]; if (!b || !SND.ctx || (cfg.sound === false && kind !== 'disable')) return;
    if (SND.ctx.state === 'suspended') SND.ctx.resume().catch(() => {});
    const src = SND.ctx.createBufferSource(), g = SND.ctx.createGain(); src.buffer = b; g.gain.value = vol; src.connect(g).connect(SND.ctx.destination);
    if (kind === 'scroll') { try { SND.scroll?.stop(); } catch {} SND.scroll = src; }   // one scroll voice at a time, so dragging never piles up
    SND.live.add(src); src.onended = () => SND.live.delete(src); src.start();
  });
}
/* Decode the UI sounds once the window is idle (or on the first touch), so the first bookshelf whoosh doesn't stutter the first slide. */
{ const warm = () => { try { sndInit(); } catch {} }; addEventListener('pointerdown', warm, { once: true, capture: true }); addEventListener('keydown', warm, { once: true, capture: true }); setTimeout(warm, 1500); }
function stopSounds() { for (const src of SND.live) { try { src.stop(); } catch {} } SND.live.clear(); }
/* Every slider (toolbar size and all the Settings ones, including any added later) ticks while its value changes: drag, click or arrow keys. */
addEventListener('input', e => {
  if (!e.target || e.target.type !== 'range') return;
  const now = performance.now(); if (now - SND.scrollT < 90) return; SND.scrollT = now;
  playSound('scroll');
}, true);
/* Anything the person can click gets the sound: real buttons, toggles, tabs, swatches, shelf cards... plus anything that shows the hand cursor.
   Not text boxes, sliders (those fire on every release) or the PDF pages themselves. */
const CLICKABLE = 'button, [role="button"], [role="tab"], summary, label, select, input[type=checkbox], input[type=radio], input[type=color], .b, .hb, .sbtn, .sw, .card';
function isClickable(t) {
  if (!t || !t.closest) return null;
  if (t.closest('input[type=range], input[type=text], input[type=search], input[type=number], textarea, #view')) return null;
  let el = t.closest(CLICKABLE);
  if (!el) for (let n = t, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) if (getComputedStyle(n).cursor === 'pointer') { el = n; break; }
  return el;
}
addEventListener('click', e => {
  const el = isClickable(e.target);
  if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true' || (el.control && el.control.disabled)) return;
  if (el.closest('#homeBtn, #homeClose')) return;   // these play the whoosh instead
  if (el.closest('.cx, #soundRow, .nosnd')) return;   // delete sound / the Sounds switch choose their own sound
  if (el.closest('.card, .cont') && !selMode) return;   // opening a shelf card whooshes
  const now = performance.now(); if (now - lastClickSnd < 40) return; lastClickSnd = now;   // a click on a <label> also clicks its checkbox: one sound, not two
  playSound('click');
}, true);
let lastClickSnd = 0;
/* Whoosh moments: going to / coming back from the bookshelf, and entering a PDF (shelf card, Open button, Ctrl+O, drag and drop).
   armWhoosh() marks a person-started open, so the whoosh plays once the document is really on screen and never when the app launches by itself. */
let whooshArmed = -1e9;
const whoosh = () => playSound('whoosh');
const armWhoosh = () => { whooshArmed = performance.now(); };
const thumbs = new Map();   // "id:version" -> object URL of the cover picture
// The reading toolbar (page, zoom, pens, Print, Save) does nothing on the bookshelf, so it is hidden there; Settings and Dark mode live in the sidebar instead.
var noFitUntil = 0;
function setShelfChrome(on) { document.body.classList.toggle('inHome', on); }
/* While the sheet slides, promote the reader to its own compositor layer (transform + opacity only), then release it so text stays crisp and memory is freed. */
var animBusyUntil = 0;
const animBusy = () => performance.now() < animBusyUntil;   // the shelf is moving: heavy background work (extra renderers, text layers, previews) waits for it
setInterval(() => { if (rq.length && !animBusy()) pump(); }, 250);
function slideHint() {
  const b = document.body; b.classList.add('slide'); clearTimeout(slideHint.t); animBusyUntil = performance.now() + 460 * (AMS() || 1);
  slideHint.t = setTimeout(() => b.classList.remove('slide'), 700 * (AMS() || 1));
}
var homeTok = 0, homeDocId = null;   // homeDocId: the PDF that was open here when the shelf opened (so closing it can tell "same PDF" from "a new one")
const SLIDE_IN = new URLSearchParams(location.search).get('slide') === '1';
/* Smooth return to the bookshelf: everything that costs time (saving progress, fetching the library, rebuilding every card) happens BEFORE the sheet
   starts to slide, so the slide itself only moves a finished layer on the GPU. A slow fetch never holds the animation up for more than 140 ms. */
function showHome(opts) {
  // Side by side, over an open PDF: the Library is a view of its own above everything (src/tabs.js, openShelf). This page is left exactly as it is.
  // (Right-click asks for the Library inside this pane only: that one is drawn here.)
  if (!HOST && pdfDoc && !(opts && opts.inPane && document.body.classList.contains('multi')) && window.tabbar?.openShelf) { window.tabbar.openShelf(); return; }
  dbg('library', 'show'); finishOpenAnim(true); homeOpen = true;
  const tok = ++homeTok; slideHint();   // prepare the layers while the shelf is still being built
  widgets && widgets.refresh();
  if (document.activeElement) document.activeElement.blur();
  closeDict();
  $('#homeClose').hidden = !hasDoc();
  const reveal = () => {
    if (tok !== homeTok || !homeOpen) return;   // left again (or shown again) while we were preparing
    const h = $('#home');
    h.classList.add('opening'); clearTimeout(showHome.t); showHome.t = setTimeout(() => h.classList.remove('opening'), 900);
    if (!showHome.seen) { showHome.seen = true; if (!SLIDE_IN && !HOST) { h.classList.add('instant'); setTimeout(() => h.classList.remove('instant'), 80); } }   // first show at launch is instant; after the last tab was closed (and in the Library view) the shelf slides in
    slideHint();
    h.hidden = false; setShelfChrome(true);
    if ((SLIDE_IN || HOST) && !showHome.slid) {   // a freshly loaded page gets no CSS start-state, so the first slide-in from the left is played by hand
      showHome.slid = true; const a = AMS();
      if (a) h.animate([{ transform: 'translate3d(calc(-100% - 110px),0,0)' }, { transform: 'none' }], { duration: 520 * a, easing: EXPO });
    }
  };
  if (!shelfReady || (!showHome.seen && !SLIDE_IN && !HOST)) { reveal(); renderShelf(); return; }   // first ever show / startup: nothing to wait for
  let done = false;
  const ready = renderShelf(true).catch(() => {});
  const go = () => { if (done) return; done = true; reveal(); };
  ready.then(go); setTimeout(go, 100);
}
function hideHomeIfOpenDoc() { if (hasDoc() && homeOpen) hideHome(); }
function hideHome(keepAnim) { homeTok++; slideHint(); shelfLeave(); if (!keepAnim && !oaPending) finishOpenAnim(); dbg('library', 'hide'); homeOpen = false; openWp(false); $('#home').hidden = true;
  setShelfChrome(false);
  // The Library view: once the shelf has slid away, the window is told so it can put the view away. The panes underneath were never touched, so nothing else moves here.
  if (HOST) { try { window.shelfHost?.leaving(); } catch {} clearTimeout(hideHome.t); hideHome.t = setTimeout(() => { if (!homeOpen) window.shelfHost?.closed(); }, Math.round(380 * (AMS() || 0)) + 30); return; }
  viewIn(); focusLater(); }
// Back from the Library: the tab strip eases in WITH the shelf's exit (same length and curve), and the reader takes keyboard focus only once the shelf has left,
// so no focus / blur work lands in the middle of the slide.
function stripIn() {   // the strip comes in from beyond the pane's left edge and settles in its place (clipped to the pane, so it never crosses a neighbour)
  const a = AMS(), st = document.getElementById('strip'); if (!a || !st || !st.animate) return;
  const W = Math.ceil(st.getBoundingClientRect().width); if (!W) return;
  try { st.animate([{ transform: `translate3d(${-W}px,0,0)`, clipPath: `inset(0 0 0 ${W}px)` }, { transform: 'translate3d(0,0,0)', clipPath: 'inset(0 0 0 0px)' }], { duration: 480 * a, easing: 'cubic-bezier(.16,1,.3,1)' }); } catch {}
}
/* Back from the Library: the whole pane (its tab strip AND its page) is out of sight beyond the right edge of the window, and slides left to its place while the
   shelf leaves to the left. Distance = from the element's own left edge to the right edge of the window (side by side, the page is window-sized while its shelf
   covers everything, so the pane starts fully off screen and crosses its neighbours; in a pane-only shelf the pane's own edge clips it). While it moves, the page
   carries its own background and the strip its own, so no static frame is left behind.
   viewPark() puts the pane out of sight WITHOUT animating (used by the tab manager just before it shows a tab that takes over after a shelf), and the next
   viewIn() slides it in from there, so the incoming tab never flashes in place first. A shelf that hands over to ANOTHER tab skips its own slide (skipSlide):
   it uncovers the old page as it is, and the other tab then slides in over it, instead of the old page sliding in and being swapped out. */
var skipSlide = false, skipSlideT = 0;
const slideEls = () => [document.getElementById('strip')].filter(Boolean);   // only the tab strip travels; the PDF page itself never moves
function viewPark() {
  const root = document.documentElement, els = slideEls(); if (!els.length || !AMS()) return;
  const d = Math.ceil(innerWidth - els[0].getBoundingClientRect().left); if (d <= 0) return;
  root.style.setProperty('--pd', d + 'px'); root.classList.add('park');
  clearTimeout(viewPark.t); viewPark.t = setTimeout(() => root.classList.remove('entering', 'park'), 1500);   // never leave a pane parked if its slide never comes
}
function viewIn() {
  const a = AMS(), root = document.documentElement, parked = root.classList.contains('park');
  if (skipSlide && !parked) { skipSlide = false; return; }
  if (!a || !document.getElementById('strip') || root.dataset.oa === 'fade' || root.dataset.still === '1') { root.classList.remove('entering', 'park'); return; }
  const opt = { duration: 360 * a, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'backwards' }, runs = [];
  const pd = parseFloat(root.style.getPropertyValue('--pd'));
  for (const el of slideEls()) {
    const d = parked && pd > 0 ? pd : Math.ceil(innerWidth - el.getBoundingClientRect().left); if (d <= 0) continue;
    try { runs.push(el.animate([{ transform: `translate3d(${d}px,0,0)` }, { transform: 'translate3d(0,0,0)' }], opt)); } catch {}
  }
  root.classList.remove('park'); clearTimeout(viewPark.t);   // the animations now hold the pane off screen until they play
  const done = () => root.classList.remove('entering');
  if (!runs.length) return done();
  Promise.all(runs.map(r => r.finished.catch(() => {}))).then(done); setTimeout(done, opt.duration + 120);
}
function focusLater() { clearTimeout(focusLater.t); focusLater.t = setTimeout(() => { if (pdfDoc && !homeOpen) view.focus({ preventScroll: true }); }, Math.round(380 * (AMS() || 0))); }
$('#homeBtn').onclick = () => { if (homeOpen && !hasDoc()) return; whoosh(); homeOpen ? hideHome() : showHome(); };
$('#homeBtn').addEventListener('contextmenu', (e) => { e.preventDefault(); if (homeOpen && !hasDoc()) return; whoosh(); homeOpen ? hideHome() : showHome({ inPane: true }); });   // right-click: the Library inside the focused pane only (no new pane, no window change)
$('#homeClose').onclick = () => { whoosh(); hideHome(); };
function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60); if (h < 24) return h + ' h ago';
  const d = Math.round(h / 24); if (d === 1) return 'yesterday'; if (d < 30) return d + ' days ago';
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d > 330 ? 'numeric' : undefined });
}
/* ================= Bookshelf =================
   Search, sort, three views, cover size, date groups, pinned strip, continue card, collections (tags), select mode, right-click menu,
   drag to reorder / into a collection, missing files, reading progress. Everything lives in libList (from /api/library). */
var shelfReady = false;   // var: syncSet() can run before this block has been evaluated
const SORTS = { recent: 'Recently opened', name: 'Name A–Z', count: 'Most opened', added: 'Date added', manual: 'My order' };
const CMP = {
  recent: (a, b) => b.opened - a.opened,
  name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
  count: (a, b) => b.count - a.count || b.opened - a.opened,
  added: (a, b) => b.added - a.added || b.opened - a.opened,
  manual: (a, b) => (a.order ?? -1) - (b.order ?? -1) || b.opened - a.opened,
};
const sortKey = () => (navNow() === 'recent' ? 'recent' : CMP[cfg.shelfSort] ? cfg.shelfSort : 'recent');   // "Recently opened" is always newest first
const sortList = l => [...l].sort(CMP[sortKey()]);
let shelfQ = '', selMode = false, dragIds = null, shelfIO = null, shelfT = 0;
const selected = new Set();
const fmtSize = b => b >= 1048576 ? (b / 1048576).toFixed(b >= 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
const hueOf = s => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 360; };
const initialsOf = n => { const w = n.replace(/\.pdf$/i, '').split(/[\s_\-.]+/).filter(Boolean); return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] || '?').slice(0, 2)).toUpperCase(); };
const pctOf = e => e.pages > 1 && e.page > 0 ? Math.min(100, Math.round(e.page / e.pages * 100)) : 0;
const io = () => shelfIO || (shelfIO = new IntersectionObserver(es => es.forEach(x => { if (x.isIntersecting) { shelfIO.unobserve(x.target); x.target._load && x.target._load(); } }), { root: $('#shelfScroll'), rootMargin: '500px 0px' }));

/* ---- reading progress: remembered per PDF, resumed on open ---- */
let curPageNo = 1, progSent = 0, progId = null, progT = 0, resumePage = 0;
function noteProgress() { if (!docId || !pages.length || (curPageNo === progSent && progId === docId)) return; clearTimeout(progT); progT = setTimeout(sendProgress, 1200); }
function sendProgress() {
  clearTimeout(progT); progT = 0; if (!docId || !pages.length) return Promise.resolve();
  const id = docId, p = curPageNo, n = pages.length; progSent = p; progId = id;
  const e = libList.find(x => x.id === id); if (e) { e.page = p; e.pages = n; }
  return call(`/api/progress?id=${id}&page=${p}&pages=${n}`, { method: 'POST' }).catch(() => {});
}

/* ---- bookshelf widgets (right-hand Widgets bar; reading heatmap / weekly goal / streak). Pages are counted while a PDF is on screen and the window is in front. ---- */
let winFront = false;
setInterval(async () => { try { winFront = await window.winctl.isFocused(); } catch { winFront = false; } }, 1000);
var widgets = initWidgets({ $, call, cfg, saveCfg, pullCfg, status, dbg,
  getReading: () => ({ id: docId, page: curPageNo, reading: !!docId && !docGuest && pages.length > 0 && !homeOpen && !document.hidden && (document.hasFocus() || (winFront && (!document.body.classList.contains('multi') || document.body.classList.contains('activePane')))) }),
  goLibrary: () => { if (navNow() !== 'all') setNav('all'); }, redrawShelf: () => drawShelf(), playSound });
$('#wdClearLog').onclick = () => widgets.clearLog();

var shelfSig = '';
/* A PDF can be left out of the reading stats (page counter, heatmap, goal). It stays on the shelf like any other. */
var docGuest = false;
let guestFor = null;
setInterval(async () => {
  const id = pdfDoc ? docId : null;
  if (id === guestFor) return; guestFor = id; docGuest = false; if (!id) return;
  try { const j = await (await call('/api/guest?id=' + id)).json(); if (id === guestFor) docGuest = !!j.guest; } catch { guestFor = null; }
}, 500);
async function setGuestIds(ids, on) {
  try { for (const id of ids) { const r = await call(`/api/guest?id=${id}&v=${on ? 1 : 0}`, { method: 'POST' }); if (!r.ok) throw 0; } }
  catch { return status('Could not update the bookshelf', 'bad'); }
  if (ids.includes(docId)) docGuest = on;
  libList.forEach(e => { if (ids.includes(e.id)) e.guest = on; });
  status(on ? 'No longer counted in reading stats' : 'Counted in reading stats', 'ok'); shelfSig = ''; if (homeOpen) drawShelf();
}
async function renderShelf(soft) {
  if (progT) await sendProgress();
  let fresh; try { const r = await call('/api/library'); fresh = r.ok ? await r.json() : []; } catch { fresh = []; }
  fresh;
  const sig = JSON.stringify(fresh) + '|' + (curDocId() || '');
  if (soft && sig === shelfSig && libList.length) { libList = fresh; return; }   // nothing changed: keep the cards that are already built, no re-render, no cover flicker
  shelfSig = sig; libList = fresh;
  drawShelf();
}
const allTags = () => { const m = new Map(); libList.forEach(e => e.tags.forEach(t => m.set(t, (m.get(t) || 0) + 1))); return [...m].sort((a, b) => a[0].localeCompare(b[0])); };
/* Collections: a collection is a tag on PDFs. cfg.tagOrder remembers their order (and keeps empty ones); cfg.tagColors their colours. */
const TAG_PALETTE = ['#b69df8', '#6ec1ff', '#5fd4a3', '#ffd166', '#ff8a7a', '#f58bd0', '#9aa5ff', '#7be0e0'];
const tagColor = t => (cfg.tagColors && cfg.tagColors[t]) || TAG_PALETTE[hueOf(t) % TAG_PALETTE.length];
const tagList = () => {   // [[name, count], ...] in the person's order; collections nobody listed yet follow alphabetically
  const used = new Map(allTags()), out = [];
  for (const t of Array.isArray(cfg.tagOrder) ? cfg.tagOrder : []) if (!out.includes(t)) out.push(t);
  for (const [t] of used) if (!out.includes(t)) out.push(t);
  return out.map(t => [t, used.get(t) || 0]);
};
const NAV_TITLES = { all: 'Library', recent: 'Recently opened', missing: 'Missing files', toread: 'To read', reading: 'Reading', done: 'Finished' };
const STATUS = { toread: 'To read', reading: 'Reading', done: 'Finished' }, STATUS_NEXT = { '': 'toread', toread: 'reading', reading: 'done', done: '' };
/** Reading status of one or more PDFs: shown at once, then saved. */
function setStatusIds(ids, st) {
  ids.forEach(id => { const e = libList.find(x => x.id === id); if (e) e.status = st; });
  showStatus(ids);
  call('/api/status', { method: 'POST', body: JSON.stringify({ ids, status: st }) }).then(r => { if (!r.ok) throw 0; }).catch(() => status('Could not save the reading status', 'bad'));
}
/** Puts a card's status on screen: the look of its cover, the tag, and the detail line of the list view. */
function paintStatus(c, e) {
  const st = e.status || '', b = c.querySelector('.cst');
  c.dataset.st = st; c.querySelector('.cv').dataset.page = e.pages > 1 ? `Page ${e.page || 1} of ${e.pages}\n${pctOf(e)}% read` : 'Just started';
  b.dataset.s = st; b.textContent = st ? STATUS[st] : '+ Status'; b.title = st ? `Reading status: ${STATUS[st]} (click to change)` : 'Set a reading status';
  c.querySelector('.cd').textContent = [e.dir, e.size ? fmtSize(e.size) : '', e.pages ? e.pages + (e.pages === 1 ? ' page' : ' pages') : '', cfg.shelfView === 'list' && st ? STATUS[st] : ''].filter(Boolean).join(' · ');
}
/** A status change never rebuilds the shelf (that made every cover flicker). */
function showStatus(ids) {
  shelfSig = JSON.stringify(libList) + '|' + (curDocId() || '');   // so the next background refresh sees nothing new
  const nav = navNow(), tag = nav.startsWith('tag:') ? nav.slice(4) : '', filtered = !!(STATUS[nav] || tag);
  for (const id of ids) {
    const e = libList.find(x => x.id === id); if (!e) continue;
    for (const c of $('#shelves').querySelectorAll(`.card[data-id="${id}"]`)) {
      if (!filtered || (tag ? e.tags.includes(tag) : e.status === nav)) { paintStatus(c, e); continue; }
      const sec = c.closest('.shelf'); c.remove();   // it no longer belongs in this filtered view
      const left = sec.querySelectorAll('.card').length, n = sec.querySelector('h2 b');
      if (!left) sec.remove(); else if (n) n.textContent = left;
    }
  }
  if (filtered) {
    const left = $('#shelves').querySelectorAll('.card').length; $('#shelfTitleN').textContent = left;
    if (!left) return drawShelf();   // show the empty-state message
  }
  drawSidebar(); updateSelBar();
}
const navNow = () => cfg.shelfNav && cfg.shelfNav !== 'pinned' ? cfg.shelfNav : 'all';
function setNav(n) { cfg.shelfNav = n; saveCfg(); $('#shelfScroll').scrollTop = 0; drawShelf(); }
let dragTag = null;

const sbCollapsed = () => (typeof cfg.sbCollapsed === 'boolean' ? cfg.sbCollapsed : innerWidth < 820);   // until the person chooses, narrow windows start collapsed
function syncShelfBar() {
  const v = ['grid', 'compact', 'list'].includes(cfg.shelfView) ? cfg.shelfView : 'grid', nav = navNow(), key = sortKey();
  $('#shelfSort').value = CMP[cfg.shelfSort] ? cfg.shelfSort : 'recent';
  $('#shelfSort').hidden = nav === 'recent' || nav === 'missing';
  $('#shelfSize').value = clampN(cfg.shelfSize, 150, 100, 220);
  $('#shelfSize').hidden = v !== 'grid';
  document.querySelectorAll('#shelfViews button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  const g = $('#shelfGroup'); g.hidden = key !== 'recent' || nav === 'missing'; g.classList.toggle('on', cfg.shelfGroup !== false); g.setAttribute('aria-pressed', cfg.shelfGroup !== false);
  $('#shelfSelect').classList.toggle('on', selMode);
  $('#shelfSelect').textContent = selMode ? 'Done' : 'Select';
  $('#shelves').style.setProperty('--cw', clampN(cfg.shelfSize, 150, 100, 220) + 'px');
  applySb();
}
const sbW = () => clampN(cfg.sbWidth, 248, 190, 360);   // the person can drag the sidebar edge: 190-360 px, or below ~130 it folds into the icon rail
function applySb() {
  const col = sbCollapsed(), h = $('#home');
  h.classList.toggle('sbc', col);
  if (col) h.style.removeProperty('--sbw'); else h.style.setProperty('--sbw', sbW() + 'px');
  h.classList.toggle('sbn', !col && sbW() < 224);   // narrow: the shortcut chips make room
  const t = $('#sbToggle'); t.setAttribute('aria-expanded', !col); t.title = col ? 'Open sidebar' : 'Close sidebar'; t.setAttribute('aria-label', t.title);
}
function tagItem(t, n, on) {
  const b = document.createElement('button'); b.className = 'sbItem sbTag' + (on ? ' on' : ''); b.dataset.tag = t; b.draggable = true; b.style.setProperty('--tc', tagColor(t));
  b.title = `${t}\nDrop PDFs here to add them · drag to reorder · right-click for more`;
  b.innerHTML = `<i class="dot"></i><span class="lbl">${esc(t)}</span><b class="n">${n}</b>`;
  b.onclick = () => setNav('tag:' + t);
  b.oncontextmenu = ev => { ev.preventDefault(); showTagCtx(t, ev.clientX, ev.clientY); };
  b.ondragstart = ev => { if (dragIds) return; dragTag = t; ev.dataTransfer.setData('text/x-moonreader-tag', t); ev.dataTransfer.effectAllowed = 'move'; setTimeout(() => b.classList.add('dragging'), 0); };
  b.ondragend = () => { dragTag = null; clearDropMarks(); };
  b.ondragover = ev => {
    if (dragIds) { ev.preventDefault(); b.classList.add('drop'); }
    else if (dragTag && dragTag !== t) { ev.preventDefault(); const r = b.getBoundingClientRect(), after = ev.clientY > r.top + r.height / 2; b.classList.toggle('before', !after); b.classList.toggle('after', after); }
  };
  b.ondragleave = () => b.classList.remove('drop', 'before', 'after');
  b.ondrop = ev => {
    ev.preventDefault(); const after = b.classList.contains('after'); b.classList.remove('drop', 'before', 'after');
    if (dragIds) { const ids = dragIds; dragIds = null; $('#home').classList.remove('dragcards'); applyTag(ids, t, true); status(`Added ${ids.length === 1 ? 'to' : ids.length + ' PDFs to'} “${t}”`, 'ok'); }
    else if (dragTag && dragTag !== t) { const f = dragTag; dragTag = null; moveTag(f, t, after); }
  };
  return b;
}
function clearDropMarks() { document.querySelectorAll('#sbNav .dragging,#sbNav .drop,#sbNav .before,#sbNav .after').forEach(x => x.classList.remove('dragging', 'drop', 'before', 'after')); $('#home').classList.remove('dragcards'); }
function moveTag(from, to, after) {
  const order = tagList().map(x => x[0]).filter(t => t !== from); let i = order.indexOf(to); if (i < 0) return; if (after) i++;
  order.splice(i, 0, from); cfg.tagOrder = order; saveCfg(); drawSidebar();
}
function drawSidebar() {
  if (document.querySelector('#sbNav .sbEdit')) return;   // never wipe a name the person is typing
  const miss = libList.filter(e => !e.exists).length, tags = tagList();
  if (navNow() === 'missing' && !miss) cfg.shelfNav = 'all';
  if (navNow().startsWith('tag:') && !tags.some(x => 'tag:' + x[0] === navNow())) cfg.shelfNav = 'all';
  const nav = navNow(), cnt = { all: libList.length, recent: Math.min(20, libList.length), missing: miss, toread: libList.filter(e => e.status === 'toread').length, reading: libList.filter(e => e.status === 'reading').length, done: libList.filter(e => e.status === 'done').length };
  document.querySelectorAll('#sbNav .sbItem[data-nav]').forEach(b => {
    const k = b.dataset.nav; b.classList.toggle('on', nav === k); b.querySelector('.n').textContent = cnt[k];
    if (k === 'missing') b.hidden = !miss;
    b.setAttribute('aria-current', nav === k ? 'page' : 'false');
  });
  const box = $('#sbTags'); box.replaceChildren(); tags.forEach(([t, n]) => box.append(tagItem(t, n, nav === 'tag:' + t)));
  $('#sbNoTags').hidden = tags.length > 0;
}
/* inline name editing inside the sidebar (Electron has no window.prompt) */
function sbEdit(replaceEl, initial, color, onDone) {
  if (sbCollapsed()) { cfg.sbCollapsed = false; saveCfg(); syncShelfBar(); }
  const row = document.createElement('div'), dot = document.createElement('i'), inp = document.createElement('input'); row.className = 'sbNew'; dot.className = 'dot'; dot.style.cssText = `flex:none;width:10px;height:10px;margin:0 3.5px;border-radius:50%;background:${color}`;
  inp.className = 'sbEdit'; inp.value = initial; inp.maxLength = 24; inp.placeholder = 'Collection name'; inp.setAttribute('aria-label', 'Collection name'); inp.spellcheck = false; row.append(dot, inp);
  if (replaceEl) replaceEl.replaceWith(row); else $('#sbTags').append(row);
  let done = false; const finish = ok => { if (done) return; done = true; const v = inp.value.trim().slice(0, 24); row.remove(); if (ok && v) onDone(v); drawSidebar(); };
  inp.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); } };
  inp.onblur = () => finish(true);
  inp.focus(); inp.select(); row.scrollIntoView({ block: 'nearest' });
}
const tagExists = (n, except) => tagList().some(([t]) => t.toLowerCase() === n.toLowerCase() && t !== except);
function newTag() {
  sbEdit(null, '', TAG_PALETTE[tagList().length % TAG_PALETTE.length], v => {
    if (tagExists(v)) { status(`“${v}” already exists`, 'bad'); return; }
    cfg.tagOrder = [...tagList().map(x => x[0]), v]; setNav('tag:' + v);
  });
}
function renameTag(old, neu) {
  if (neu === old) return; if (tagExists(neu, old)) { status(`“${neu}” already exists`, 'bad'); return; }
  const order = tagList().map(([t]) => t === old ? neu : t), ids = libList.filter(e => e.tags.includes(old)).map(e => e.id);
  libList.forEach(e => { if (e.tags.includes(old)) e.tags = [...new Set(e.tags.map(t => t === old ? neu : t))]; });
  cfg.tagOrder = order; if (cfg.tagColors && cfg.tagColors[old]) { const c = { ...cfg.tagColors, [neu]: cfg.tagColors[old] }; delete c[old]; cfg.tagColors = c; }
  if (navNow() === 'tag:' + old) cfg.shelfNav = 'tag:' + neu; saveCfg(); drawShelf();
  if (ids.length) call('/api/tags', { method: 'POST', body: JSON.stringify({ ids, add: [neu], remove: [old] }) }).catch(() => status('Could not rename the collection', 'bad'));
}
function renameTagInline(t) {
  const b = [...document.querySelectorAll('#sbTags .sbTag')].find(x => x.dataset.tag === t); if (!b) return;
  sbEdit(b, t, tagColor(t), v => renameTag(t, v));
}
async function deleteTag(t) {
  const n = (tagList().find(x => x[0] === t) || [])[1] || 0;
  if (!await askDelete({
    title: `Delete the collection “${t}”?`,
    items: [`The collection “${t}”${n ? ` (${plural(n, 'PDF')} ${n === 1 ? 'is' : 'are'} in it)` : ' (it is empty)'}`, 'Its colour and its place in the sidebar'],
    keep: 'The PDFs themselves stay on your shelf.', phrase: 'I want to delete collection ' + t, action: 'Delete collection' })) return;
  cfg.tagOrder = tagList().map(x => x[0]).filter(x => x !== t); const c = { ...cfg.tagColors }; delete c[t]; cfg.tagColors = c;
  if (navNow() === 'tag:' + t) cfg.shelfNav = 'all'; saveCfg();
  const ids = libList.filter(e => e.tags.includes(t)).map(e => e.id);
  if (ids.length) applyTag(ids, t, false); else drawShelf();
}
function showTagCtx(t, x, y) {
  closeShelfPopups(); const menu = $('#ctx'); menu.replaceChildren(); menu.className = '';
  const btn = (label, fn, cls = '') => { const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls; b.onclick = () => { closeShelfPopups(); fn(); }; menu.append(b); };
  btn('Rename…', () => renameTagInline(t));
  const lab = document.createElement('div'); lab.className = 'ctxLab'; lab.textContent = 'Colour'; menu.append(lab);
  const row = document.createElement('div'); row.className = 'swRow';
  TAG_PALETTE.forEach(c => { const b = document.createElement('button'); b.style.setProperty('--c', c); b.title = c; b.setAttribute('aria-label', 'Colour ' + c); if (c === tagColor(t)) b.className = 'on'; b.onclick = () => { closeShelfPopups(); cfg.tagColors = { ...cfg.tagColors, [t]: c }; saveCfg(); drawSidebar(); }; row.append(b); });
  menu.append(row); const s = document.createElement('div'); s.className = 'sep'; menu.append(s);
  btn('Delete collection', () => deleteTag(t), 'danger nosnd');
  menu.hidden = false; const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(6, Math.min(innerWidth - w - 6, x)) + 'px'; menu.style.top = Math.max(6, Math.min(innerHeight - h - 6, y)) + 'px';
}

function emptyState(icon, title, text, withOpen) {
  return `<div id="homeEmpty"><div class="big">${icon}</div><h3>${title}</h3><p>${text}</p>${withOpen ? '<button class="hb" id="emptyOpen">Open a PDF…</button>' : ''}</div>`;
}
/** The Library page is made of movable blocks (widgets.mjs): the "Back to reading" card and the grid of PDFs. A block is a plain wrapper here; widgets.mjs adds its drag handle and places it. */
const mkBlock = id => { const el = document.createElement('div'); el.className = 'blk'; el.dataset.b = id; const body = document.createElement('div'); body.className = 'blkIn'; el.append(body); return { el, body }; };
function drawShelf() { drawShelfInner(); widgets && widgets.layoutBlocks(); }
function drawShelfInner() {
  widgets && widgets.render();
  const el = $('#shelves'); el.replaceChildren(); if (shelfIO) shelfIO.disconnect();
  const live = new Set(libList.map(e => e.id + ':' + e.tv));
  for (const [k, u] of thumbs) if (!live.has(k)) { URL.revokeObjectURL(u); thumbs.delete(k); }
  for (const id of [...selected]) if (!libList.some(e => e.id === id)) selected.delete(id);
  if (cfg.shelfTag) { cfg.shelfNav = 'tag:' + cfg.shelfTag; cfg.shelfTag = ''; saveCfg(); }   // from 4.9: the old tag filter became the sidebar selection
  const v = ['grid', 'compact', 'list'].includes(cfg.shelfView) ? cfg.shelfView : 'grid';
  el.className = 'v-' + v + (selMode ? ' selmode' : '');
  drawSidebar(); syncShelfBar();
  const nav = navNow(), tag = nav.startsWith('tag:') ? nav.slice(4) : '';
  const miss = libList.filter(e => !e.exists).length, mb = $('#shelfMissing'); mb.hidden = !(nav === 'missing' && miss); mb.textContent = `Remove all ${miss}`;
  $('#shelfTitleT').textContent = tag || NAV_TITLES[nav] || 'Library';
  updateSelBar();
  if (!libList.length) { $('#shelfTitleN').textContent = '0'; el.innerHTML = emptyState('☾', 'Your bookshelf is empty', 'PDFs you open will appear here, with your place in each one saved.<br>You can also drop a PDF anywhere on this window.', true); const o = $('#emptyOpen'); if (o) o.onclick = pickFile; return; }
  let base;
  if (nav === 'recent') base = [...libList].sort(CMP.recent).slice(0, 20);
  else if (nav === 'missing') base = libList.filter(e => !e.exists);
  else if (STATUS[nav]) base = libList.filter(e => e.status === nav);
  else if (tag) base = libList.filter(e => e.tags.includes(tag));
  else base = libList;
  const q = shelfQ.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const vis = base.filter(e => !q.length || q.every(t => (e.name + ' ' + e.dir + ' ' + e.tags.join(' ')).toLowerCase().includes(t)));
  $('#shelfTitleN').textContent = vis.length;
  if (!vis.length) {
    if (q.length) el.innerHTML = emptyState('⌕', 'No matches', `Nothing in “${esc(tag || NAV_TITLES[nav] || 'Library')}” matches “${esc(shelfQ.trim())}”.`);
    else if (tag) el.innerHTML = emptyState('▤', `“${esc(tag)}” is empty`, 'Drag PDFs from the shelf onto this collection in the sidebar, or right-click a PDF and choose Collections…');
    else if (STATUS[nav]) el.innerHTML = emptyState('◔', `Nothing marked “${STATUS[nav]}” yet`, 'Click the little status tag on a cover, or right-click a PDF and choose a reading status.');
    else el.innerHTML = emptyState('✓', 'No missing files', 'Every PDF on your shelf was found.');
    return;
  }
  if (nav === 'all' && !q.length) {   // stays visible in select mode too: nothing on the shelf may jump when you start selecting
    const last = libList.filter(e => e.exists).sort(CMP.recent)[0];
    if (last && !cfg.contHidden) { const bc = mkBlock('cont'); bc.body.append(continueCard(last)); el.append(bc.el); }
  }
  const bp = mkBlock('pdfs'); el.append(bp.el);
  const rest = sortList(vis), key = sortKey();
  if (key === 'recent' && cfg.shelfGroup !== false && nav !== 'missing') {
    const t0 = new Date().setHours(0, 0, 0, 0), D = 864e5, groups = [['Today', e => e.opened >= t0], ['Yesterday', e => e.opened >= t0 - D], ['This week', e => e.opened >= t0 - 6 * D], ['Earlier', () => true]];
    let left = rest; for (const [name, f] of groups) { const g = left.filter(f); left = left.filter(e => !f(e)); if (g.length) addShelf(bp.body, name, g); }
  } else addShelf(bp.body, null, rest);
}
function addShelf(el, title, items, opts = {}) {
  const sec = document.createElement('section'); sec.className = 'shelf';
  if (title) sec.innerHTML = `<h2>${esc(title)} <b>${items.length}</b></h2>`;
  const row = document.createElement('div'); row.className = 'row' + (opts.strip ? ' strip' : '');
  items.forEach(e => row.append(makeCard(e))); sec.append(row); el.append(sec);
}
function attachCover(cv, e, host) {
  const hue = hueOf(e.name); cv.style.background = `linear-gradient(150deg,hsl(${hue} 38% 30%),hsl(${hue} 46% 14%))`;
  if (!e.tv) return;
  const key = e.id + ':' + e.tv, put = u => { const im = new Image(); im.alt = ''; im.draggable = false; im.onload = () => { cv.querySelector('.ph')?.remove(); cv.prepend(im); }; im.src = u; };
  if (thumbs.has(key)) put(thumbs.get(key));
  else { host._load = () => call('/api/thumb?id=' + e.id).then(r => r.ok ? r.blob() : null).then(b => { if (b) { const u = URL.createObjectURL(b); thumbs.set(key, u); put(u); } }).catch(() => {}); io().observe(host); }
}
function continueCard(e) {
  const d = document.createElement('div'), pct = pctOf(e), back = e.cur && hasDoc(); d.className = 'cont';
  const info = e.pages > 1 ? `Page ${e.page || 1} of ${e.pages} · ${pct}% · ${ago(e.opened)}` : ago(e.opened);
  d.innerHTML = `<div class="cv"><span class="ph">${esc(initialsOf(e.name))}</span></div><div class="cbody"><div class="ck">${back ? 'Back to reading' : 'Continue reading'}</div><div class="cn">${esc(e.name.replace(/\.pdf$/i, ''))}</div><div class="ci">${esc(info)}</div>${pct ? `<div class="cbar"><i style="width:${pct}%"></i></div>` : ''}</div><button class="hb">${back ? 'Back' : 'Continue'}</button>`;
  attachCover(d.querySelector('.cv'), e, d);
  d.onclick = () => { whoosh(); openAnimStart(d); openEntry(e); };
  return d;
}
function makeCard(e) {
  const c = document.createElement('div'); c.className = 'card' + (e.exists ? '' : ' gone') + (selected.has(e.id) ? ' sel' : ''); c.tabIndex = 0; c.dataset.id = e.id; c.draggable = true;
  const pct = pctOf(e);
  c.title = [e.name, e.dir, e.pages ? e.pages + (e.pages === 1 ? ' page' : ' pages') : '', e.size ? fmtSize(e.size) : '', e.pages && e.page > 1 ? 'Last read: page ' + e.page : '', e.tags.length ? 'Collections: ' + e.tags.join(', ') : '', e.exists ? '' : '(file not found)'].filter(Boolean).join('\n');
  const sub = !e.exists ? 'File not found' : cfg.shelfSort === 'count' ? `${e.count} time${e.count === 1 ? '' : 's'} · ${ago(e.opened)}` : e.pages > 1 && e.page > 0 ? `Page ${e.page}/${e.pages} · ${ago(e.opened)}` : ago(e.opened);
  c.innerHTML = `<div class="cv"><span class="ph">${esc(initialsOf(e.name))}</span>${e.cur && hasDoc() ? '<div class="cnow">OPEN NOW</div>' : ''}<button class="cst nosnd" data-s="${e.status || ''}" title="${e.status ? 'Reading status: ' + STATUS[e.status] + ' (click to change)' : 'Set a reading status'}">${e.status ? STATUS[e.status] : '+ Status'}</button>${pct ? `<div class="cp"><i style="width:${pct}%"></i></div>` : ''}${e.exists ? '' : '<button class="cl nosnd" title="Find this PDF on your computer">Locate…</button>'}<span class="csel" aria-hidden="true">✓</span></div>`
    + `<button class="cx nosnd" title="Remove from this list">✕</button>`
    + `<div class="ct">${esc(e.name.replace(/\.pdf$/i, ''))}</div><div class="cm">${esc(sub)}</div><div class="cd">${esc([e.dir, e.size ? fmtSize(e.size) : '', e.pages ? e.pages + (e.pages === 1 ? ' page' : ' pages') : '', cfg.shelfView === 'list' && e.status ? STATUS[e.status] : ''].filter(Boolean).join(' · '))}</div>`;
  paintStatus(c, e);
  attachCover(c.querySelector('.cv'), e, c);
  const open = () => { whoosh(); openAnimStart(c); openEntry(e); };
  c.onclick = ev => {
    if (ev.target.closest('.cst')) { ev.stopPropagation(); setStatusIds([e.id], STATUS_NEXT[e.status || '']); return; }
    if (ev.target.closest('.cx')) { forget(e); return; }
    if (ev.target.closest('.cl')) { locate(e); return; }
    if (selMode || ev.ctrlKey || ev.metaKey) { if (!selMode) setSelMode(true); toggleSel(e.id); return; }
    open();
  };
  c.onkeydown = ev => {
    if (ev.target !== c) return;
    if (ev.key === 'Enter') { if (selMode) toggleSel(e.id); else open(); }
    else if (ev.key === ' ' && selMode) { ev.preventDefault(); toggleSel(e.id); }
    else if (ev.key === 'Delete') forget(e);
  };
  const tally = document.createElement('button'), tip = e.guest ? 'Not counted in reading stats. Click to count it.' : 'Counted in reading stats. Click to stop counting it.';
  tally.className = 'tally' + (e.guest ? ' off' : ''); tally.title = tip; tally.setAttribute('aria-label', tip);
  tally.innerHTML = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 20v-6M12 20V5M18 20V10${e.guest ? 'M3 3l18 18' : ''}"/></svg>`;
  tally.onclick = ev => { ev.stopPropagation(); setGuestIds([e.id], !e.guest); };
  c.querySelector('.cv').append(tally);
  c.oncontextmenu = ev => { ev.preventDefault(); showCtx(e, ev.clientX, ev.clientY); };
  c.ondragstart = ev => { dragIds = selMode && selected.has(e.id) ? [...selected] : [e.id]; ev.dataTransfer.setData('text/x-moonreader', dragIds.join(',')); ev.dataTransfer.effectAllowed = 'copyMove'; $('#home').classList.add('dragcards'); setTimeout(() => c.classList.add('dragging'), 0); };
  c.ondragend = () => { dragIds = null; $('#home').classList.remove('dragcards'); document.querySelectorAll('.card.dragging,.card.dropbefore').forEach(x => x.classList.remove('dragging', 'dropbefore')); };
  c.ondragover = ev => { if (dragIds && !dragIds.includes(e.id)) { ev.preventDefault(); c.classList.add('dropbefore'); } };
  c.ondragleave = () => c.classList.remove('dropbefore');
  c.ondrop = ev => { if (!dragIds || dragIds.includes(e.id)) return; ev.preventDefault(); c.classList.remove('dropbefore'); const ids = dragIds; dragIds = null; reorder(ids, e.id); };
  return c;
}
function reorder(moveIds, beforeId) {   // dragging a card onto another one switches to "My order" and drops it in front of that card
  const base = sortList(libList).map(e => e.id).filter(id => !moveIds.includes(id)), at = base.indexOf(beforeId);
  base.splice(at < 0 ? base.length : at, 0, ...moveIds);
  base.forEach((id, i) => { const e = libList.find(x => x.id === id); if (e) e.order = i; });
  cfg.shelfSort = 'manual'; saveCfg(); drawShelf();
  call('/api/order', { method: 'POST', body: JSON.stringify({ ids: base }) }).catch(() => status('Could not save the order', 'bad'));
}
async function forgetIds(ids) {
  playSound('delete');
  const set = new Set(ids); libList = libList.filter(x => !set.has(x.id)); ids.forEach(id => selected.delete(id)); drawShelf();
  try { await call('/api/forget-many', { method: 'POST', body: JSON.stringify({ ids }) }); } catch {}
}
// Removing PDFs from the shelf: one PDF asks with a plain Remove button; several (select mode, the whole "missing" list) must be typed.
async function askForget(ids) {
  const es = ids.map(id => libList.find(x => x.id === id)).filter(Boolean), n = ids.length;
  if (n === 1) return askDelete({ title: `Remove “${es[0] ? entryName(es[0]) : 'this PDF'}” from the shelf?`, lead: 'This takes off the shelf:',
    items: ['Its entry, cover picture, reading progress and collections'], keep: 'The PDF file itself is not touched.', action: 'Remove from shelf' });
  return askDelete({ title: `Remove ${plural(n, 'PDF')} from the shelf?`, lead: 'These entries will be removed from the shelf:',
    items: [...nameList(es), 'Along with their cover pictures, reading progress and collections'], keep: 'The PDF files themselves are not touched.',
    phrase: `I want to remove ${n} ${n === 1 ? 'pdf' : 'pdfs'}`, action: `Remove ${n} from shelf` });
}
const forget = async e => { if (await askForget([e.id])) forgetIds([e.id]); };
async function locate(e) {
  try { const r = await call('/api/relocate?id=' + e.id, { method: 'POST' }), j = await r.json(); if (j.changed) { status('Found ' + j.name, 'ok'); renderShelf(); } } catch { status('Could not locate the file', 'bad'); }
}
async function applyTag(ids, tag, on) {
  libList.forEach(e => { if (ids.includes(e.id)) e.tags = on ? [...new Set([...e.tags, tag])].slice(0, 8) : e.tags.filter(t => t !== tag); });
  showStatus(ids); if (!$('#tagPop').hidden) renderTagPop();
  try { await call('/api/tags', { method: 'POST', body: JSON.stringify({ ids, add: on ? [tag] : [], remove: on ? [] : [tag] }) }); } catch { status('Could not update collections', 'bad'); }
}

/* ---- select mode ---- */
/* Switching select mode on or off must not rebuild the shelf (that reloaded every cover and made the layout jump): it only flips a class. */
function setSelMode(on) {
  selMode = on; if (!on) { selected.clear(); document.querySelectorAll('#shelves .card.sel').forEach(c => c.classList.remove('sel')); }
  closeShelfPopups(); $('#shelves').classList.toggle('selmode', on); syncShelfBar(); updateSelBar();
}
function toggleSel(id) { selected.has(id) ? selected.delete(id) : selected.add(id); const c = document.querySelector(`.card[data-id="${id}"]`); if (c) c.classList.toggle('sel', selected.has(id)); updateSelBar(); }
function updateSelBar() {
  const bar = $('#selBar'), n = selected.size; bar.hidden = !(selMode && homeOpen);
  $('#selCount').textContent = n ? n + ' selected' : 'Click PDFs or drag a box over them';
  ['selTag', 'selDel'].forEach(id => $('#' + id).disabled = !n);
}
$('#shelfSelect').onclick = () => setSelMode(!selMode);
/* The sidebar takes its new width in one layout, then only transforms and clipping move, so the covers are not re-laid out on every frame. */
$('#sbToggle').onclick = () => {
  const sb = $('#sb'), main = $('#shelfMain'), from = sb.getBoundingClientRect().width;
  cfg.sbCollapsed = !sbCollapsed(); saveCfg(); syncShelfBar();
  const d = sb.getBoundingClientRect().width - from, a = AMS();
  if (!a || !d) return;
  const how = { duration: 260 * a, easing: 'cubic-bezier(.25,.8,.25,1)' };
  main.animate([{ transform: `translateX(${-d}px)` }, { transform: 'none' }], how);
  if (d > 0) sb.animate([{ clipPath: `inset(0 ${d}px 0 0)` }, { clipPath: 'inset(0 0 0 0)' }], how);
};
{ // drag the sidebar's edge to resize it; far enough left it folds into the rail, dragging the rail out opens it again
  const grip = $('#sbGrip'), home = $('#home'); let drag = null;
  const to = x => {
    const w = x - $('#sb').getBoundingClientRect().left, col = sbCollapsed();
    if (!col && w < 130) cfg.sbCollapsed = true;
    else if (col && w > 170) { cfg.sbCollapsed = false; cfg.sbWidth = clampN(w, 248, 190, 360); }
    else if (!col) cfg.sbWidth = clampN(w, 248, 190, 360);
    else return;
    applySb();
  };
  grip.onpointerdown = e => { if (e.button) return; e.preventDefault(); drag = e.pointerId; grip.setPointerCapture(e.pointerId); home.classList.add('resizing'); };
  grip.onpointermove = e => { if (drag === e.pointerId) to(e.clientX); };
  const end = e => { if (drag !== e.pointerId) return; drag = null; home.classList.remove('resizing'); saveCfg(); };
  grip.onpointerup = end; grip.onpointercancel = end;
  grip.ondblclick = () => { cfg.sbWidth = 248; cfg.sbCollapsed = false; saveCfg(); applySb(); };
  grip.onkeydown = e => {
    const d = e.key === 'ArrowRight' ? 16 : e.key === 'ArrowLeft' ? -16 : 0;
    if (e.key === 'Enter' || e.key === 'Home') grip.ondblclick();
    else if (d) { if (sbCollapsed()) { if (d > 0) { cfg.sbCollapsed = false; cfg.sbWidth = 190; } } else if (sbW() + d < 190) cfg.sbCollapsed = true; else cfg.sbWidth = sbW() + d; saveCfg(); applySb(); }
    else return;
    e.preventDefault(); e.stopPropagation();
  };
}
$('#sbNoTags').onclick = newTag;
addEventListener('resize', () => { if (homeOpen) syncShelfBar(); });
$('#sbAddTag').onclick = newTag;
document.querySelectorAll('#sbNav .sbItem[data-nav]').forEach(b => b.onclick = () => setNav(b.dataset.nav));
addEventListener('drop', () => clearDropMarks(), true);
$('#shelfScroll').addEventListener('click', ev => { if (selMode && !ev.target.closest('.card,.cont,button,input,select,a')) setSelMode(false); });   // click the empty background to leave select mode

/* ---- drag a rectangle over the covers to select many at once (like Explorer or the desktop) ----
   Press on empty shelf space and drag: every cover the box touches is selected, and select mode switches on by itself.
   Ctrl / Shift keeps what is already selected. Dragging near the top or bottom edge scrolls. Esc cancels. A plain click on the
   background still just leaves select mode, as before. */
const marquee = (() => {
  const area = $('#shelfScroll'), box = document.createElement('div');
  box.id = 'marquee'; box.hidden = true; box.setAttribute('aria-hidden', 'true'); area.append(box);
  const SKIP = '.card,.cont,button,input,select,textarea,a,label,.wd,.blkHd,.rh,#marquee';
  let st = null, swallow = false, swallowT = 0;
  const content = (cx, cy) => { const r = area.getBoundingClientRect(); return [cx - r.left + area.scrollLeft, cy - r.top + area.scrollTop]; };
  function measure() {
    const r = area.getBoundingClientRect();
    st.rects = [...document.querySelectorAll('#shelves .card')].map(c => {
      const q = c.getBoundingClientRect(), l = q.left - r.left + area.scrollLeft, t = q.top - r.top + area.scrollTop;
      return { c, id: c.dataset.id, l, t, r: l + q.width, b: t + q.height };
    });
  }
  function begin() {
    st.moved = true;
    st.before = new Set(selected);
    st.keep = st.add ? new Set(selected) : new Set();
    const top = area.scrollTop;
    if (!selMode) setSelMode(true);   // switches select mode on (this rebuilds the covers)
    area.scrollTop = top;
    area.classList.add('marqueeing'); document.body.classList.add('marqueeing');
    measure();
  }
  function update() {
    if (!st || !st.moved) return;
    if (st.rects.length && !st.rects[0].c.isConnected) measure();   // the shelf was redrawn meanwhile
    const [x1, y1] = content(st.cx, st.cy);
    const W = area.scrollWidth, H = area.scrollHeight;
    const L = Math.max(0, Math.min(st.x0, x1)), T = Math.max(0, Math.min(st.y0, y1)), R = Math.min(W, Math.max(st.x0, x1)), B = Math.min(H, Math.max(st.y0, y1));
    box.style.left = L + 'px'; box.style.top = T + 'px'; box.style.width = (R - L) + 'px'; box.style.height = (B - T) + 'px'; box.hidden = false;
    const next = new Set(st.keep);
    for (const q of st.rects) if (q.l < R && q.r > L && q.t < B && q.b > T) next.add(q.id);
    selected.clear(); next.forEach(id => selected.add(id));
    for (const q of st.rects) { const on = selected.has(q.id); if (q.c.classList.contains('sel') !== on) q.c.classList.toggle('sel', on); }
    updateSelBar();
  }
  function tick() {   // near the top or bottom edge the shelf scrolls under the box
    if (!st || !st.moved) return;
    const r = area.getBoundingClientRect(), edge = 48;
    let dy = 0;
    if (st.cy < r.top + edge) dy = -Math.ceil((r.top + edge - st.cy) / 3); else if (st.cy > r.bottom - edge) dy = Math.ceil((st.cy - (r.bottom - edge)) / 3);
    dy = Math.max(-28, Math.min(28, dy));
    if (dy) { const was = area.scrollTop; area.scrollTop += dy; if (area.scrollTop !== was) update(); }
    st.raf = requestAnimationFrame(tick);
  }
  function move(ev) {
    if (!st) return;
    if (!(ev.buttons & 1)) return end(false);   // the button was released somewhere we did not see
    st.cx = ev.clientX; st.cy = ev.clientY;
    if (!st.moved) { if (Math.hypot(st.cx - st.sx, st.cy - st.sy) < 5) return; begin(); st.raf = requestAnimationFrame(tick); }
    update();
  }
  function end(cancel) {
    if (!st) return;
    const s = st; st = null;
    removeEventListener('mousemove', move, true); removeEventListener('mouseup', up, true); removeEventListener('keydown', key, true); removeEventListener('blur', lost);
    cancelAnimationFrame(s.raf);
    box.hidden = true; area.classList.remove('marqueeing'); document.body.classList.remove('marqueeing');
    if (!s.moved) return;
    if (cancel) { selected.clear(); s.before.forEach(id => selected.add(id)); for (const q of s.rects) q.c.classList.toggle('sel', selected.has(q.id)); updateSelBar(); }
    swallow = true; clearTimeout(swallowT); swallowT = setTimeout(() => { swallow = false; }, 150);   // the click that follows the drag must not leave select mode
  }
  const up = () => end(false), lost = () => end(false);
  const key = ev => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(true); } };
  area.addEventListener('click', ev => { if (swallow) { swallow = false; ev.stopPropagation(); ev.preventDefault(); } }, true);
  area.addEventListener('mousedown', ev => {
    swallow = false;
    if (ev.button !== 0 || !homeOpen || st || area.classList.contains('wdEditing') || ev.target.closest(SKIP)) return;
    const r = area.getBoundingClientRect();
    if (ev.clientX - r.left >= area.clientWidth || ev.clientY - r.top >= area.clientHeight) return;   // the scrollbar is not part of the shelf
    const [x0, y0] = content(ev.clientX, ev.clientY);
    st = { x0, y0, sx: ev.clientX, sy: ev.clientY, cx: ev.clientX, cy: ev.clientY, add: ev.ctrlKey || ev.metaKey || ev.shiftKey, moved: false, rects: [], raf: 0 };
    ev.preventDefault();   // no text selection while dragging
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    addEventListener('mousemove', move, true); addEventListener('mouseup', up, true); addEventListener('keydown', key, true); addEventListener('blur', lost);
  });
  return { active: () => !!(st && st.moved) };
})();
function selectAllVisible() {   // Ctrl+A on the shelf
  const vis = [...document.querySelectorAll('#shelves .card')].map(c => c.dataset.id);
  if (!vis.length) return;
  vis.forEach(id => selected.add(id)); setSelMode(true);
  document.querySelectorAll('#shelves .card').forEach(c => c.classList.add('sel')); updateSelBar();
}
$('#selAll').onclick = () => { const vis = [...document.querySelectorAll('#shelves .card')].map(c => c.dataset.id); const allOn = vis.every(id => selected.has(id)); vis.forEach(id => allOn ? selected.delete(id) : selected.add(id)); drawShelf(); };
$('#selTag').onclick = ev => openTagPop([...selected], ev.currentTarget.getBoundingClientRect().left, ev.currentTarget.getBoundingClientRect().top, true);
$('#selDel').onclick = async () => { const ids = [...selected]; if (ids.length && await askForget(ids)) forgetIds(ids); };
$('#selDone').onclick = () => setSelMode(false);
$('#shelfMissing').onclick = async () => {
  const gone = libList.filter(e => !e.exists), n = gone.length;
  if (!n || !await askDelete({ title: `Remove ${plural(n, 'missing PDF')} from the shelf?`, lead: 'These PDFs can no longer be found on your computer:',
    items: [...nameList(gone), 'Their shelf entries, cover pictures, reading progress and collections will be removed'], keep: 'No PDF files are touched (these ones are already gone).',
    phrase: `I want to remove ${n} missing ${n === 1 ? 'pdf' : 'pdfs'}`, action: `Remove ${n} missing` })) return;
  playSound('delete'); libList = libList.filter(e => e.exists); drawShelf();
  try { await call('/api/forget-missing', { method: 'POST' }); } catch {}
};

/* ---- collections popover ---- */
let tagTargets = [];
function openTagPop(ids, x, y, above) {
  if (!ids.length) return; closeShelfPopups(); tagTargets = ids; const pop = $('#tagPop'); renderTagPop(); pop.hidden = false;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, x)) + 'px'; pop.style.top = Math.max(8, Math.min(innerHeight - h - 8, above ? y - h - 8 : y)) + 'px';
}
function renderTagPop() {
  const list = $('#tagList'); list.replaceChildren(); const tags = tagList();
  if (!tags.length) list.innerHTML = '<div class="tpEmpty">No collections yet. Type a name below to make one.</div>';
  tags.forEach(([t]) => {
    const have = libList.filter(e => tagTargets.includes(e.id) && e.tags.includes(t)).length, lab = document.createElement('label'), cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = have === tagTargets.length; cb.indeterminate = have > 0 && have < tagTargets.length;
    cb.onchange = () => applyTag(tagTargets, t, cb.checked);
    lab.append(cb, document.createTextNode(' ' + t)); list.append(lab);
  });
}
$('#tagNew').onkeydown = ev => { if (ev.key !== 'Enter') return; const t = ev.target.value.trim().slice(0, 24); if (t) { ev.target.value = ''; applyTag(tagTargets, t, true); } };

/* ---- right-click menu ---- */
function closeShelfPopups() { $('#ctx').hidden = true; $('#tagPop').hidden = true; }
const CI = {   // small line icons for the right-click menu
  open: '<path d="M5 12h14M13 6l6 6-6 6"/>', pin: '<path d="M12 17v5M8 3h8l-1 7 3 3v2H6v-2l3-3z"/>', folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>', check: '<path d="M4 12.5l5 5L20 6.5"/>', locate: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>', tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.2"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  select: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>', toread: '<path d="M6 3.5h12v17l-6-4-6 4z"/>',
  reading: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H12v16H6.5A2.5 2.5 0 0 0 4 21.5z"/><path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H12v16h5.5A2.5 2.5 0 0 1 20 21.5z"/>', done: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.6 2.6L16 9.6"/>',
};
const ci = k => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CI[k]}</svg>`;
function showCtx(e, x, y) {
  closeShelfPopups();
  const multi = selMode && selected.has(e.id) && selected.size > 1, ids = multi ? [...selected] : [e.id], es = libList.filter(z => ids.includes(z.id)), menu = $('#ctx');
  menu.replaceChildren(); menu.className = 'rich';
  const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
  const act = (b, fn) => { b.onclick = () => { closeShelfPopups(); fn(); }; return b; };
  // header: which book(s) this is about
  const sub = multi ? 'Applies to all selected' : [e.pages ? e.pages + (e.pages === 1 ? ' page' : ' pages') : '', e.size ? fmtSize(e.size) : '', !e.exists ? 'File missing' : ''].filter(Boolean).join(' · ');
  menu.append(el('div', 'ctxHead', `<b>${esc(multi ? ids.length + ' books' : e.name.replace(/\.pdf$/i, ''))}</b><span>${esc(sub)}</span>`));
  // quick actions
  const q = el('div', 'ctxQuick');
  const qb = (icon, label, fn, cls = '') => { const b = el('button', 'qa ' + cls, ci(icon) + `<span>${label}</span>`); b.title = label === 'Path' ? 'Copy file path' : label; q.append(act(b, fn)); };
  if (!multi) {
    if (e.exists) qb('open', 'Open', () => { whoosh(); const c = document.querySelector(`.card[data-id="${e.id}"]`); if (c) openAnimStart(c); openEntry(e); }, 'pri');
    else qb('locate', 'Locate', () => locate(e), 'pri');
    if (e.exists) qb('open', 'Window', () => openBeside(e.id, 'window'));   // in a window of its own
  }
  if (!multi) {
    if (e.exists) qb('folder', 'Folder', () => call('/api/reveal?id=' + e.id, { method: 'POST' }).catch(() => {}));
    qb('copy', 'Path', async () => { try { await navigator.clipboard.writeText(await (await call('/api/path?id=' + e.id)).text()); status('Path copied', 'ok'); } catch { status('Could not copy the path', 'bad'); } });
    qb('select', 'Select', () => { setSelMode(true); toggleSel(e.id); });
  }
  menu.append(q);
  // reading status: segmented control, click the lit one again to clear it
  menu.append(el('div', 'ctxLab', 'Reading status'));
  const seg = el('div', 'ctxSeg');
  for (const k of ['toread', 'reading', 'done']) {
    const on = es.every(z => z.status === k), b = el('button', 'sg s-' + k + (on ? ' on' : ''), ci(k) + `<span>${STATUS[k]}</span>`);
    seg.append(act(b, () => setStatusIds(ids, on ? '' : k)));
  }
  menu.append(seg);
  menu.append(el('div', 'ctxLab', 'Reading stats'));
  const stats = el('div', 'ctxSeg');
  for (const [off, label] of [[false, 'Count'], [true, 'Don’t count']]) stats.append(act(el('button', 'sg' + (es.every(z => !!z.guest === off) ? ' on' : ''), `<span>${label}</span>`), () => setGuestIds(ids, off)));
  menu.append(stats);
  // collections: tap a chip to add or remove, "New" opens the full picker
  menu.append(el('div', 'ctxLab', 'Collections'));
  const chips = el('div', 'ctxChips'), tags = tagList().map(t => t[0]);
  for (const t of tags.slice(0, 8)) {
    const has = es.every(z => z.tags.includes(t)), some = !has && es.some(z => z.tags.includes(t));
    const b = el('button', 'chip' + (has ? ' on' : some ? ' part' : ''), `<i style="background:${tagColor(t)}"></i>${esc(t)}`); b.style.setProperty('--c', tagColor(t));
    b.onclick = () => { closeShelfPopups(); applyTag(ids, t, !has); };
    chips.append(b);
  }
  const more = el('button', 'chip add', ci('plus') + (tags.length ? (tags.length > 8 ? 'More…' : 'New') : 'New collection')); chips.append(act(more, () => openTagPop(ids, x, y)));
  menu.append(chips);
  for (const t of tags.filter(t => es.some(z => z.tags.includes(t)))) menu.append(act(el('button', 'item nosnd', `<span>✕&ensp;Remove from “${esc(t)}”</span>`), () => { applyTag(ids, t, false); status(`Removed from “${t}”`, 'ok'); }));
  // cover size
  if (cfg.shelfView === 'grid' || !cfg.shelfView) {
    menu.append(el('div', 'ctxLab', 'Cover size'));
    const sz = el('div', 'ctxSeg sizes'), cur = clampN(cfg.shelfSize, 150, 100, 220);
    for (const [label, v] of [['Small', 120], ['Medium', 160], ['Large', 210]]) {
      const b = el('button', 'sg' + (Math.abs(cur - v) < 25 ? ' on' : ''), `<span>${label}</span>`);
      b.onclick = () => { closeShelfPopups(); cfg.shelfSize = v; $('#shelfSize').value = v; $('#shelves').style.setProperty('--cw', v + 'px'); saveCfg(); };
      sz.append(b);
    }
    menu.append(sz);
  }
  menu.append(el('div', 'sep'));
  const rm = el('button', 'item danger nosnd', ci('trash') + `<span>${multi ? `Remove ${ids.length} from shelf` : 'Remove from shelf'}</span>`);
  menu.append(act(rm, async () => { if (await askForget(ids)) forgetIds(ids); }));
  menu.hidden = false; const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(6, Math.min(innerWidth - w - 6, x)) + 'px'; menu.style.top = Math.max(6, Math.min(innerHeight - h - 6, y)) + 'px';
  menu.style.transformOrigin = `${x > innerWidth - w - 6 ? 'right' : 'left'} ${y > innerHeight - h - 6 ? 'bottom' : 'top'}`;
}
addEventListener('pointerdown', ev => { if (!ev.target.closest('#ctx, #tagPop, #selTag')) closeShelfPopups(); }, true);
$('#shelfScroll').addEventListener('scroll', () => { $('#ctx').hidden = true; }, { passive: true });
function shelfLeave() { closeShelfPopups(); if (selMode) { selMode = false; selected.clear(); } $('#selBar').hidden = true; }

/* ---- bar controls, search, keys ---- */
$('#shelfSearch').oninput = e => { shelfQ = e.target.value; clearTimeout(shelfT); shelfT = setTimeout(drawShelf, 90); };
$('#shelfSort').onchange = e => { cfg.shelfSort = e.target.value; saveCfg(); drawShelf(); };
document.querySelectorAll('#shelfViews button').forEach(b => b.onclick = () => { cfg.shelfView = b.dataset.v; saveCfg(); drawShelf(); });
$('#shelfSize').oninput = e => { cfg.shelfSize = +e.target.value; $('#shelves').style.setProperty('--cw', cfg.shelfSize + 'px'); saveCfg(); };
$('#shelfGroup').onclick = () => { cfg.shelfGroup = cfg.shelfGroup === false; saveCfg(); drawShelf(); };
addEventListener('keydown', e => {   // on the shelf, typing searches; Ctrl+F jumps to the search box
  if (!homeOpen || !$('#set').hidden || !$('#keys').hidden) return;
  const t = e.target, typing = /^(TEXTAREA|INPUT|SELECT)$/.test(t.tagName) && t.type !== 'range', s = $('#shelfSearch');
  if (e.key === 'Escape') {
    if (!$('#ctx').hidden || !$('#tagPop').hidden) { closeShelfPopups(); e.stopPropagation(); e.preventDefault(); }
    else if (t === s && s.value) { s.value = ''; shelfQ = ''; drawShelf(); e.stopPropagation(); e.preventDefault(); }
    else if (t === s) { s.blur(); e.stopPropagation(); e.preventDefault(); }
    else if (selMode) { setSelMode(false); e.stopPropagation(); e.preventDefault(); }
    return;
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'f') { e.preventDefault(); e.stopPropagation(); s.focus(); s.select(); return; }
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a' && !typing) { e.preventDefault(); e.stopPropagation(); selectAllVisible(); return; }
  if (typing || e.ctrlKey || e.altKey || e.metaKey || e.key.length !== 1 || e.key === '?') return;
  e.stopPropagation(); s.focus();   // the typed character lands in the search box
}, true);
shelfReady = true;
function openEntry(e) { return lockOpen(() => openEntryNow(e)); }
async function openEntryNow(e) {
  if (!e.exists) { status('File not found – it was moved or deleted (✕ removes it from the list)', 'bad'); return; }
  if (e.cur && hasDoc()) { if (oa) { oaPending = true; landOpenAnim(); } else hideHome(); return; }   // already open: same lift, then the shelf slides away onto it
  try {
    if (!(await flush())) { finishOpenAnim(); return; }
    // `wait`: if the PDF turns out to be open in another tab, that tab takes over only after this shelf has finished closing
    const a = AMS(), wait = a ? Math.round((hasDoc() ? 560 : 240) * a) : 0;
    const r = await call('/api/open?id=' + e.id + (wait ? '&wait=' + wait : ''), { method: 'POST' }), j = await r.json().catch(() => ({}));
    if (j.routed) { if (HOST && j.hold) return;   // the window keeps the Library up until the new tab is on screen, then closes it
      if (wait) { skipSlide = true; clearTimeout(skipSlideT); skipSlideT = setTimeout(() => { skipSlide = false; }, 2500); } if (oa && hasDoc()) { oaPending = true; landOpenAnim(); } else if (!oa) hideHomeIfOpenDoc(); return; }
    if (!r.ok || !j.name) { status('Could not open – file missing', 'bad'); renderShelf(); return; }
    await openCurrent();
  } catch (err) { console.error(err); status('Open failed', 'bad'); }
}
async function uploadThumb() {   // a small cover picture of page 1, kept by the server for the shelf
  const doc = pdfDoc, id = docId; if (!doc || !id) return;
  const known = libList.find(x => x.id === id); if (known && known.tv && !externalChangeOnLoad) return;   // the shelf already has its cover: no extra render + JPEG + upload on every open
  // Only in a calm moment: not while the shelf is moving, a page is being scrolled or pages are still being drawn
  for (let n = 0; n < 40 && (animBusy() || performance.now() - lastScrollT < 400 || rqActive > 0); n++) await new Promise(r => setTimeout(r, 150));
  if (doc !== pdfDoc) return;
  try {
    let blob = null;
    const rw = useWorkerRender ? pickWorker() : null;
    if (rw) {   // drawn and JPEG-encoded in a renderer thread: the page stays smooth (toBlob on the UI thread froze it for a long moment, once per new PDF)
      const reqId = ++rReqId; rw.load++; rReqW.set(reqId, rw);
      const res = await new Promise(resolve => { rPending.set(reqId, resolve); rw.w.postMessage({ type: 'cover', reqId, gen }); });
      if (rReqW.delete(reqId)) rw.load = Math.max(0, rw.load - 1);
      if (doc !== pdfDoc) return;
      blob = (res && res.blob) || null;
    }
    if (!blob) {   // no renderer thread available: the old way, on this thread
      const page = await doc.getPage(1), v1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: 300 / v1.width });
      const cv = document.createElement('canvas'); cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
      const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise; tidy(page);
      if (doc !== pdfDoc) return;
      blob = await new Promise(res => cv.toBlob(res, 'image/jpeg', .82));
    }
    if (blob) await call('/api/thumb?id=' + id, { method: 'POST', body: blob });
  } catch (e) { /* the cover is optional */ }
}

async function load(buf, name, id, revision, externalChanged = false) {
  const loadT0 = performance.now(); dbg('load-start', { name, bytes: buf.byteLength });
  // Phase 1: everything that can fail or take long works on locals only, so a failed open leaves the current document untouched.
  if (editor) editor.blur();
  closeFmenu();
  const fileBytes = new Uint8Array(buf);
  const u = await unpackPdfForReader(fileBytes, externalChanged, PDFLib, { maxOrigBytes: 512 * 1024 * 1024, maxJsonBytes: ANNOTATION_LIMITS.maxJsonBytes });
  const bytes = u && u.packed ? u.bytes : fileBytes;
  const items = u && u.packed ? u.items : Object.create(null);
  const enc = !!(u && u.enc);
  const nextSession = u && u.canIncremental ? new IncrementalPdfSession(bytes, u, PDFLib) : null;
  let doc = null; const sizes = []; let n0 = 0;
  try {
    const pw = pdfWorker();
    doc = await pdfjsLib.getDocument({ data: bytes.slice(), ...PDF_OPTS, ...(pw ? { worker: pw } : {}) }).promise;
    n0 = doc.numPages; dbg('load-parsed', { pages: n0, ms: Math.round(performance.now() - loadT0), packed: !!(u && u.packed), enc });
    // Only page 1 is measured here; every later page starts out the same size as page 1 (corrected in the
    // background by fillRemainingSizes, once the document is already open). Walking every page up front used
    // to make opening a long document take as long as pdf.js needs to parse its *entire* page tree, before
    // page 1 could even be shown.
    const v1 = (await doc.getPage(1)).getViewport({ scale: 1 });
    const size1 = [v1.width, v1.height];
    for (let i = 0; i < n0; i++) sizes.push(size1);
    if (dirty) { const err = new Error('edits made while opening'); err.userMsg = 'Edits were made while the file was opening – open cancelled'; throw err; }
  } catch (e) { if (doc) { try { Promise.resolve(doc.destroy()).catch(() => {}); } catch {} } throw e; }
  // Phase 2: commit. No await below until the page list is built, so nothing can interleave.
  const old = pdfDoc;
  clearTimeout(timer); clearTimeout(retryT); fails = 0; rev = 0; gen++; isCopy = false;
  const myGen = gen;
  if (obs) obs.disconnect();
  if (kobs) kobs.disconnect();
  pages.forEach(release); rq.length = 0;
  for (const resolve of rPending.values()) resolve({ type: 'rendererror' }); rPending.clear(); rReqW.clear(); rWorkers.forEach(r => r.load = 0);
  origBytes = bytes; pdfSession = nextSession; pageEditSeq = Object.create(null); metaSeq = 0; fname = name; docId = id || null; docRevision = revision || null;
  externalChangeOnLoad = !!(externalChanged || (u && u.externalChanged));
  invalidMetadataOnLoad = !!(u && u.invalidMetadata) || !!(u && u.rejectedAnnotations);
  recoveryMode = false; noSave = enc || viewOnly; pdfDoc = doc;
  if (useWorkerRender) { ensureWorker(1); postDocToWorkers(); }   // the rest join after page 1 is painted (growWorkers)
  if (old && old !== doc) { try { Promise.resolve(old.destroy()).catch(() => {}); } catch {} }   // frees the old pdf.js worker and its memory
  pagesEl.innerHTML = ''; ann = items;
  let loadedTextPixels = 0;
  for (const key of Object.keys(ann)) {
    if (!/^\d+$/.test(key) || Number(key) >= sizes.length) { delete ann[key]; continue; }
    const list = ann[key];
    for (let i = list.length - 1; i >= 0; i--) {
      const it = list[i];
      if (it.t !== 'text') continue;
      try {
        const pixels = measure(it);
        if (loadedTextPixels + pixels > MAX_TOTAL_TEXT_RASTER_PIXELS) throw new Error('aggregate text-note limit exceeded');
        loadedTextPixels += pixels;
      } catch {
        list.splice(i, 1);
        invalidMetadataOnLoad = true;
      }
    }
    if (!list.length) delete ann[key];
  }
  hist = []; dirty = false; updateUndo(); phCount = 0;
  const n = sizes.length;
  pages = sizes.map(([w, h], i) => {
    const el = document.createElement('div'); el.className = 'page'; el.dataset.i = i;
    const cv = document.createElement('canvas'); cv.className = 'pdf';
    const ink = document.createElement('canvas'); ink.className = 'ink';
    const hc = document.createElement('canvas'); hc.className = 'hc'; const tl = document.createElement('div'); tl.className = 'tl';
    const mk = document.createElement('div'); mk.className = 'marks';
    el.append(cv, hc, tl, ink, mk); pagesEl.appendChild(el);
    return { i, w, h, el, cv, ink, hc, tl, marks: mk, on: false, busy: false, tok: 0, task: null, queued: false, reqId: null };
  });
  if (!oaPending) hideHome();   // opened from a cover: the shelf stays until page 1 is painted (landOpenAnim)
  { const n = performance.now(); if (n - whooshArmed < 120000) { whooshArmed = -1e9; whoosh(); } }   // an Open / Ctrl+O / drop finished: whoosh (shelf cards whoosh at the click instead and never arm)
  ['zout','zfit','zin','print','save'].forEach(i => $('#' + i).disabled = false);
  pg.disabled = false; $('#pgn').textContent = '/ ' + n;
  scale = fitScale(); fit = true; applySizes();
  // obs renders a page as soon as it's within reach; kobs only frees it once it's well off-screen,
  // so pages already rendered stay cached (no re-rasterizing) across ordinary back-and-forth scrolling.
  makeObservers();
  view.scrollTop = 0; updatePage(); view.focus(); thumbNext(); landOpenAnim();
  progSent = 0; progId = null;
  if (resumePage > 1 && resumePage <= n) { view.scrollTop = pages[resumePage - 1].el.offsetTop + pagesEl.offsetTop - 8; updatePage(); }   // pick up where you left off
  resumePage = 0;
  if (noSave) status(viewOnly ? 'View only – this PDF is open in another tab' : 'Encrypted PDF – you can read it, but marks cannot be saved', 'bad');
  else if (externalChangeOnLoad) status('This PDF changed outside Moon Reader. Its visible content is preserved; older marks are no longer editable.', 'bad');
  else if (invalidMetadataOnLoad) status('Some invalid Moon Reader annotation metadata was ignored. The visible PDF was preserved.', 'bad');
  else status(cfg.as ? 'Autosave on' : 'Autosave off', cfg.as ? 'ok' : '');
  document.title = 'Moon Reader';
  if (n0 > 1) fillRemainingSizes(myGen, doc, n0);
}
/* Corrects every page-2-onward placeholder size (set to page 1's size in load(), above) in the background,
   now that the document is already open and the person can read and scroll it. Bails out the moment a
   different document has been opened (gen no longer matches), so it never touches a destroyed doc or a
   pages[] array that belongs to something else. If a page the person has already scrolled past turns out
   a different size than its placeholder, the scroll position is nudged by the same amount so nothing jumps
   on screen. At the end, if "fit to width" is on and some later page turned out wider than page 1, the zoom
   is recalculated once – deliberately once, rather than on every page, so it doesn't visibly creep while
   this is still running. */
async function fillRemainingSizes(myGen, doc, n0) {
  for (let i = 1; i < n0; i += 25) {
    if (gen !== myGen) return;
    const part = await Promise.all(Array.from({ length: Math.min(25, n0 - i) }, (_, j) =>
      doc.getPage(i + j + 1).then(p => { const v = p.getViewport({ scale: 1 }); return [v.width, v.height]; }).catch(() => null)));
    if (gen !== myGen) return;
    // Pass 1: only READ layout (nothing written yet, so the browser lays out once, not once per page).
    const vTop = view.getBoundingClientRect().top, changes = [];
    part.forEach((wh, j) => {
      const P = pages[i + j];
      if (!P || !wh || (wh[0] === P.w && wh[1] === P.h)) return;
      changes.push({ P, w: wh[0], h: wh[1], above: P.el.getBoundingClientRect().bottom <= vTop, oldH: P.h * scale });
    });
    // Pass 2: write, and compensate the scroll position once for everything that changed above the viewport.
    if (changes.length) {
      let delta = 0;
      for (const c of changes) {
        c.P.w = c.w; c.P.h = c.h;
        c.P.el.style.width = c.w * scale + 'px'; c.P.el.style.height = c.h * scale + 'px';
        if (c.above) delta += (c.h * scale) - c.oldH;
      }
      if (delta) view.scrollTop += delta;
    }
    await new Promise(r => setTimeout(r, 40));   // let scrolling / painting / input run between batches
  }
  if (gen === myGen && fit) { const s = fitScale(); if (Math.abs(s - scale) > 0.001) { scale = s; applySizes(); rerender(); } }
}

/* ---------- layout, zoom, rendering ---------- */
const fitScale = () => Math.min(2.2, (view.clientWidth - 48) / Math.max(...pages.map(p => p.w)));
function applySizes() {
  pagesEl.style.setProperty('--scale-factor', scale);   // inherited by every text layer
  pages.forEach(p => { p.el.style.width = p.w * scale + 'px'; p.el.style.height = p.h * scale + 'px'; });
  $('#zfit').textContent = Math.round(scale * 100) + '%';
}
function setScale(s, isFit, cx, cy) {
  if (!pdfDoc) return;
  if (editor) editor.blur();
  const vr = view.getBoundingClientRect();
  if (cx == null) { cx = vr.left + vr.width / 2; cy = vr.top + vr.height / 2; }
  const P = pages.find(p => p.el.getBoundingClientRect().bottom > cy) || pages[pages.length - 1];
  const r = P.el.getBoundingClientRect(), u = (cx - r.left) / scale, v = (cy - r.top) / scale;
  scale = Math.max(.25, Math.min(5, s)); fit = !!isFit; dbgT('zoom', 100, 'zoom', { scale: +scale.toFixed(3), fit }); applySizes();
  const n = P.el.getBoundingClientRect();
  view.scrollLeft += n.left + u * scale - cx; view.scrollTop += n.top + v * scale - cy;
  clearTimeout(zt); zt = setTimeout(() => { zt = 0; rerender(); }, 150);
}
let zf = 1, zx = 0, zy = 0, zr = 0;   // zoom requests are merged into one step per frame, anchored at the cursor / fingers
function zoomBy(f, cx, cy) {
  zf *= f; zx = cx; zy = cy;
  if (!zr) zr = requestAnimationFrame(() => { zr = 0; const k = zf; zf = 1; setScale(scale * k, false, zx, zy); });
}
function cancelRender(P) {
  if (P.task) { try { P.task.cancel(); } catch {} }
  if (P.reqId != null) {
    const resolve = rPending.get(P.reqId);
    if (resolve) { rPending.delete(P.reqId); resolve({ type: 'cancelled' }); }
    const rw = rReqW.get(P.reqId); if (rw) { rReqW.delete(P.reqId); rw.load = Math.max(0, rw.load - 1); try { rw.w.postMessage({ type: 'cancel', reqId: P.reqId }); } catch {} }
    P.reqId = null;
  }
  P.task = null; P.tok = 0; P.busy = false;
  if (P.queued) { P.queued = false; const qi = rq.indexOf(P); if (qi !== -1) rq.splice(qi, 1); }
}
function makeObservers() {
  if (obs) obs.disconnect(); if (kobs) kobs.disconnect();
  obs = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) schedule(pages[+e.target.dataset.i]);
  }), { root: view, rootMargin: PRELOAD_MARGIN });
  kobs = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) release(pages[+e.target.dataset.i]);
  }), { root: view, rootMargin: KEEP_MARGIN });
  pages.forEach(p => { obs.observe(p.el); kobs.observe(p.el); });
}
/* Applies cfg.perf immediately, even with a document open: resizes the renderer pool, the render-ahead / keep margins and the sharpness cap. */
function applyPerf() {
  const l = clampI(Math.round(+cfg.perf || 3), 1, 5);
  const hint = $('#perfHint'); if (hint) hint.textContent = PERF[l].hint;
  if (l === perfLvl) return;
  const oldDpr = Math.min(devicePixelRatio || 1, DPR_CAP), oldW = RW_COUNT;
  perfVars(l); dbg('perf', { level: l, workers: RW_COUNT, pre: PRELOAD_MARGIN, keep: KEEP_MARGIN, dpr: DPR_CAP });
  if (!pdfDoc || !pages.length) return;
  rq.length = 0; pages.forEach(cancelRender);
  if (useWorkerRender && rWorkers.length && RW_COUNT !== oldW) { killWorkers(); ensureWorker(RW_COUNT); postDocToWorkers(); }
  thumbNext();
  if (Math.min(devicePixelRatio || 1, DPR_CAP) !== oldDpr) pages.forEach(P => { if (P.on) P.stale = true; });
  makeObservers();
}
function rerender() {
  // scale changed: every rendered bitmap is the wrong resolution. Do NOT blank them (that made the whole window flash white on every
  // zoom step): keep each old bitmap, which the browser simply stretches to the new size, mark it stale, and swap in the sharp one
  // as soon as it is drawn. Pages that are far off-screen are freed by kobs as usual.
  rq.length = 0;
  pages.forEach(P => { cancelRender(P); if (P.on) P.stale = true; });
  obs.disconnect(); kobs.disconnect();
  pages.forEach(p => { obs.observe(p.el); kobs.observe(p.el); });
}
function schedule(P) {
  if ((P.on && !P.stale) || P.busy || P.queued) return;
  P.queued = true; rq.push(P); pump();
}
function pump() {
  if (scrollingFast()) return;   // mid-fling: the pages would be scrolled past before they appear. Resumes the moment scrolling slows or stops
  const conc = animBusy() ? 1 : (useWorkerRender && rWorkers.length ? Math.min(RQ_CONCURRENCY, rWorkers.length) : RQ_CONCURRENCY);   // one page at a time while the shelf moves
  while (rqActive < conc && rq.length) {
    // render whichever queued page is physically closest to the viewport first, so the page
    // you're about to land on wins over one at the far edge of the preload margin
    const cy = view.scrollTop + view.clientHeight / 2 - pagesEl.offsetTop;
    const cost = p => { const d = p.el.offsetTop + p.el.offsetHeight / 2 - cy; return Math.abs(d) * (d * scrollDir < 0 ? 1.8 : 1); };   // pages behind the scroll direction wait longer
    rq.sort((a, b) => cost(a) - cost(b));
    const P = rq.shift(); P.queued = false;
    if ((P.on && !P.stale) || P.busy) continue;
    rqActive++;
    renderPage(P).finally(() => { rqActive--; pump(); });
  }
}
/* Finished bitmaps are put on screen one page per animation frame, and as a zero-copy hand-over (bitmaprenderer), so several pages that finish
   together can never cost one long frame in the middle of a scroll. */
const landQ = []; let landT = 0;
const nextFrame = f => (document.hidden ? setTimeout(f, 16) : requestAnimationFrame(f));
function land(fn) { return new Promise(res => { landQ.push({ fn, res }); if (!landT) { landT = 1; nextFrame(landDrain); } }); }
function landDrain() { landT = 0; const j = landQ.shift(); if (j) { try { j.fn(); } catch {} j.res(); } if (landQ.length) { landT = 1; nextFrame(landDrain); } }
/* Placeholders: a tiny image of each page, shown under the real canvas, so a page that is not rendered yet looks like the page, not white. */
let phCount = 0, toneEpoch = 0;   // toneEpoch: counts theme changes, so a preview asked for in the old colours is thrown away
function setPlaceholder(P, bmp) {
  try {
    if (!P.ph) {
      if (phCount >= THUMB_CAP) { bmp.close(); return; }
      P.ph = document.createElement('canvas'); P.ph.className = 'pdf pre'; P.el.insertBefore(P.ph, P.el.firstChild); phCount++;
    }
    P.ph.width = bmp.width; P.ph.height = bmp.height; const x = P.ph.getContext('2d'); if (document.body.classList.contains('night')) x.filter = 'invert(.9) hue-rotate(180deg)'; x.drawImage(bmp, 0, 0);
  } catch {}
  try { bmp.close(); } catch {}
}
/* Visible pages that have neither a real render nor a preview yet (typical right after a fast fling, when real rendering is deliberately paused)
   get a cheap 144px preview straight away, so the screen is never a blank sheet while the sharp page is on its way. */
let thumbVisBusy = 0;
function thumbVisible() {
  if (!useWorkerRender || !rWorkers.length || !pages.length || phCount >= THUMB_CAP) return;
  const top = view.scrollTop - pagesEl.offsetTop, bot = top + view.clientHeight;
  let lo = 0, hi = pages.length - 1; while (lo < hi) { const m = (lo + hi) >> 1, e = pages[m].el; if (e.offsetTop + e.offsetHeight < top) lo = m + 1; else hi = m; }
  for (let i = lo; i < pages.length && thumbVisBusy < 3; i++) {
    const P = pages[i]; if (P.el.offsetTop > bot) break;
    if (P.ph || P.on || P.thumbBusy) continue;
    const rw = pickWorker(); if (!rw) break;
    P.thumbBusy = true; thumbVisBusy++; const te = toneEpoch, myGen = gen, reqId = ++rReqId; rw.load++; rReqW.set(reqId, rw);
    new Promise(resolve => { rPending.set(reqId, resolve); rw.w.postMessage({ type: 'thumb', reqId, gen, i: P.i, tone: toneSpec(cfg) }); }).then(res => {
      if (rReqW.delete(reqId)) rw.load = Math.max(0, rw.load - 1);
      thumbVisBusy--; P.thumbBusy = false; P.thumbTried = true;
      if (res && res.bitmap) { if (gen === myGen && te === toneEpoch && !P.ph) setPlaceholder(P, res.bitmap); else res.bitmap.close(); }
    });
  }
}
let thumbGen = -1;
function thumbNext() {   // low-priority background loop: previews for pages nobody has looked at yet, nearest pages first, only while nothing else is rendering
  if (thumbGen === gen || !useWorkerRender || !rWorkers.length || !pages.length) return;
  const myGen = thumbGen = gen, end = () => { if (thumbGen === myGen) thumbGen = -1; };
  const step = async () => {
    if (gen !== myGen || !rWorkers.length || phCount >= THUMB_CAP) return end();
    if (rqActive > 0 || rq.length || scrollingFast() || animBusy() || performance.now() - lastScrollT < 140) { setTimeout(step, 160); return; }
    const cy = view.scrollTop + view.clientHeight / 2 - pagesEl.offsetTop;
    let best = null, bd = Infinity;
    for (const P of pages) { if (P.ph || P.thumbTried) continue; const d = Math.abs(P.el.offsetTop - cy); if (d < bd) { bd = d; best = P; } }
    if (!best) return end();
    const rw = pickWorker(); if (!rw) { setTimeout(step, 300); return; }
    best.thumbTried = true; const te = toneEpoch;
    const reqId = ++rReqId; rw.load++; rReqW.set(reqId, rw);
    const res = await new Promise(resolve => { rPending.set(reqId, resolve); rw.w.postMessage({ type: 'thumb', reqId, gen, i: best.i, tone: toneSpec(cfg) }); });
    if (rReqW.delete(reqId)) rw.load = Math.max(0, rw.load - 1);
    if (res.bitmap) { if (gen === myGen && te === toneEpoch) setPlaceholder(best, res.bitmap); else res.bitmap.close(); }
    setTimeout(step, 25);
  };
  step();
}
async function renderPage(P) {
  if ((P.on && !P.stale) || P.busy) return;
  P.busy = true; const tok = ++tokC; P.tok = tok; const rT0 = performance.now();
  try {
    const page = await pdfDoc.getPage(P.i + 1); if (P.tok !== tok) return;
    const dpr = Math.min(devicePixelRatio || 1, DPR_CAP);   // above 2x the extra sharpness is invisible but costs ~2x the RAM
    const spec = toneSpec(cfg);
    let w, h, bitmap, dk = !!(spec && spec.night);
    if (useWorkerRender) {
      ensureWorker();
      const rw = pickWorker();
      if (rw) {
        const reqId = ++rReqId; P.reqId = reqId; rw.load++; rReqW.set(reqId, rw);
        const res = await new Promise(resolve => { rPending.set(reqId, resolve); rw.w.postMessage({ type: 'render', reqId, gen, i: P.i, scale, dpr, thumb: !P.ph, tone: spec }); });
        if (rReqW.delete(reqId)) rw.load = Math.max(0, rw.load - 1);
        P.reqId = null;
        if (P.tok !== tok) { try { res.bitmap && res.bitmap.close(); res.thumb && res.thumb.close(); } catch {} return; }
        if (res.type === 'cancelled') { return; }   // dropped on purpose (scrolled away, zoomed): never redo it on the UI thread; the watchdog re-queues it if it is still wanted
        if (res.type === 'rendered' && res.gen === gen) { w = res.w; h = res.h; bitmap = res.bitmap; dk = !!res.dark; if (res.thumb) setPlaceholder(P, res.thumb); }
      }
    }
    if (!bitmap) {
      // fallback: unsupported browser, worker failed to start, or this one request errored out
      let vp = page.getViewport({ scale: scale * dpr });
      const cap = Math.min(1, Math.sqrt(10e6 / (vp.width * vp.height))); if (cap < 1) vp = page.getViewport({ scale: scale * dpr * cap });
      const tmp = document.createElement('canvas'); tmp.width = w = Math.floor(vp.width); tmp.height = h = Math.floor(vp.height);
      P.task = page.render({ canvasContext: tmp.getContext('2d'), viewport: vp });
      await P.task.promise; tidy(page); if (P.tok !== tok) return;
      if (spec && spec.night) { const d = document.createElement('canvas'); d.width = w; d.height = h; const x = d.getContext('2d'); x.filter = 'invert(.9) hue-rotate(180deg)'; x.drawImage(tmp, 0, 0); bitmap = await createImageBitmap(d); }
      else if (spec) { const x = tmp.getContext('2d'), img = x.getImageData(0, 0, w, h); mapPixels(img.data, spec); x.putImageData(img, 0, 0); bitmap = await createImageBitmap(tmp); }
      else bitmap = await createImageBitmap(tmp); if (P.tok !== tok) { bitmap.close(); return; }
    }
    // ink / hc are sized lazily by drawInk, only when the page has marks
    await land(() => { if (P.tok !== tok) { bitmap.close(); return; } P.cv.className = 'pdf ' + (dk ? 'dk' : 'lt'); P.cv.width = w; P.cv.height = h; P.cv.getContext('bitmaprenderer').transferFromImageBitmap(bitmap); });
    if (P.tok !== tok) return;
    if (!growT && rWorkers.length < RW_COUNT) growT = setTimeout(growWorkers, 250);   // first page is on screen: bring in the other renderers
    P.on = true; P.stale = false; drawInk(P); dbg('render', { pg: P.i + 1, ms: Math.round(performance.now() - rT0), worker: useWorkerRender, scale: +scale.toFixed(3), queued: rq.length });
    P.tl.replaceChildren();
    queueText(P, tok, page, scale);
  } catch (e) { if (e && e.name !== 'RenderingCancelledException') { console.error(e); dbg('render-fail', { pg: P.i + 1, msg: e && e.message }); } }
  finally { if (P.tok === tok) P.busy = false; }
}
/* Text layers (the invisible selectable text) are built one page at a time in idle moments, never in the middle of a scroll frame. */
const tlq = []; let tlRun = false;
const idle = fn => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 250 }) : setTimeout(fn, 16));
function queueText(P, tok, page, sc) { tlq.push({ P, tok, page, sc }); if (!tlRun) { tlRun = true; idle(drainText); } }
async function drainText() {
  if (animBusy()) { setTimeout(() => idle(drainText), 150); return; }
  if (performance.now() - lastScrollT < 140) { setTimeout(() => idle(drainText), 120); return; }   // never build text elements while the page is moving
  const cy = view.scrollTop + view.clientHeight / 2 - pagesEl.offsetTop;
  tlq.sort((a, b) => Math.abs(a.P.el.offsetTop - cy) - Math.abs(b.P.el.offsetTop - cy));
  const j = tlq.shift();
  if (j) {
    const { P, tok, page, sc } = j;
    if (P.tok === tok && P.on) {
      try { await new pdfjsLib.TextLayer({ textContentSource: page.streamTextContent(), container: P.tl, viewport: page.getViewport({ scale: sc }) }).render(); if (P.tok === tok && P.on) addEndOfContent(P.tl); } catch {}
    }
    tidy(page);
  }
  if (tlq.length) idle(drainText); else tlRun = false;
}
function release(P) {
  cancelRender(P); P.stale = false;
  if (P.on || P.cv.width > 1) { P.cv.width = P.cv.height = P.ink.width = P.ink.height = P.hc.width = P.hc.height = 1; P.tl.replaceChildren(); P.marks.replaceChildren(); P.on = false; }
}
function updatePage() {
  if (!pages.length) return;
  const y = view.scrollTop + view.clientHeight / 3 - pagesEl.offsetTop;
  let c = 0, lo = 0, hi = pages.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (pages[m].el.offsetTop <= y) { c = m; lo = m + 1; } else hi = m - 1; }
  if (document.activeElement !== pg) pg.value = c + 1;
  curPageNo = c + 1; noteProgress();
}
/* Watchdog: a page that is on screen (or just next to it) but neither drawn, drawing nor queued would stay white until the next scroll. Look again twice a second. */
function ensureVisible() {
  if (!pdfDoc || !pages.length || document.hidden || scrollingFast()) return;
  const top = view.scrollTop - pagesEl.offsetTop - 250, bot = top + view.clientHeight + 500;
  let lo = 0, hi = pages.length - 1; while (lo < hi) { const m = (lo + hi) >> 1, e = pages[m].el; if (e.offsetTop + e.offsetHeight < top) lo = m + 1; else hi = m; }
  for (let i = lo; i < pages.length && pages[i].el.offsetTop <= bot; i++) { const P = pages[i]; if ((!P.on || P.stale) && !P.busy && !P.queued) schedule(P); }
}
setInterval(ensureVisible, 500);
view.addEventListener('scroll', () => {
  const now = performance.now(), t = view.scrollTop, dt = now - lastScrollT;
  if (t !== lastTop) { scrollDir = t > lastTop ? 1 : -1; scrollVel = dt > 200 ? 0 : scrollVel * .5 + (Math.abs(t - lastTop) / Math.max(1, dt)) * .5; lastTop = t; }
  lastScrollT = now;
  clearTimeout(scrollEndT); scrollEndT = setTimeout(() => { scrollVel = 0; ensureVisible(); pump(); thumbNext(); }, 130);
  if (!scrollingFast() && rq.length) pump();
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; updatePage(); thumbVisible(); });
}, { passive: true });
pg.onchange = () => {
  const n = Math.max(1, Math.min(pages.length, parseInt(pg.value) || 1));
  view.scrollTop = pages[n - 1].el.offsetTop + pagesEl.offsetTop - 8; pg.blur(); view.focus();
  anim(pagesEl, [{ opacity: .3 }, { opacity: 1 }], 220, 'ease-out');   // soft landing on the new page
};
view.addEventListener('wheel', e => {
  if (!e.ctrlKey) {
    return;   // plain wheel / touchpad scrolling is always NATIVE (Chromium scrolls on its own compositor thread, so it stays smooth even when the page is busy)
  }
  if (e.cancelable) e.preventDefault();
  const d = e.deltaMode ? e.deltaY * 33 : e.deltaY, notch = Math.abs(d) >= 50 && Number.isInteger(d);   // mouse wheel notch vs touchpad pinch
  zoomBy(notch ? (d < 0 ? 1.1 : 1 / 1.1) : Math.exp(-Math.max(-30, Math.min(30, d)) * cfg.zs / 1000), e.clientX, e.clientY);
}, { passive: /Electron/.test(navigator.userAgent) });   // a blocking wheel listener makes every scroll wait for this thread; Electron has no native Ctrl+wheel zoom to block
const tp = new Map(); let pd = 0;   // touchscreen two-finger pinch (damped)
view.addEventListener('pointerdown', e => { if (e.pointerType === 'touch') { tp.set(e.pointerId, e); pd = 0; } });
view.addEventListener('pointermove', e => {
  if (e.pointerType !== 'touch' || !tp.has(e.pointerId)) return; tp.set(e.pointerId, e);
  if (tp.size !== 2) return; const [a, b] = [...tp.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  if (pd) zoomBy(Math.pow(d / pd, cfg.zs / 5), (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2); pd = d;
});
['pointerup', 'pointercancel'].forEach(n => view.addEventListener(n, e => { tp.delete(e.pointerId); pd = 0; }));
addEventListener('resize', () => { if (fit && pdfDoc && !homeOpen) { clearTimeout(rz); rz = setTimeout(() => { if (homeOpen || performance.now() < noFitUntil) return; const f = fitScale(); if (Math.abs(f - scale) / scale > .005) setScale(f, true); }, 150); } });   // while the shelf is open the PDF underneath is not re-laid out, so nothing jumps or re-renders when you come back
$('#zin').onclick = () => setScale(scale * 1.15);
$('#zout').onclick = () => setScale(scale / 1.15);
$('#zfit').onclick = () => setScale(fitScale(), true);

/* ---------- annotations ---------- */
const mctx = document.createElement('canvas').getContext('2d');
function measure(it) {
  if (typeof it.text !== 'string' || it.text.length > ANNOTATION_LIMITS.maxTextLength) throw new Error('Text annotation is too long');
  const ln = it.text.split('\n');
  if (ln.length > ANNOTATION_LIMITS.maxTextLines || ln.some(line => line.length > ANNOTATION_LIMITS.maxTextLineLength)) {
    throw new Error('Text annotation has too many lines or an overlong line');
  }
  mctx.font = `${it.s * 4}px ${FONT}`;
  let maxWidth = 0;
  for (const line of ln) maxWidth = Math.max(maxWidth, mctx.measureText(line).width);
  it.bw = maxWidth / 4;
  it.bh = ln.length * it.s * LH;
  const rasterWidth = Math.ceil(it.bw * 4) + 8;
  const rasterHeight = Math.ceil(it.bh * 4) + 4;
  const pixels = rasterWidth * rasterHeight;
  if (!Number.isSafeInteger(pixels) || rasterWidth > 8192 || rasterHeight > 8192 || pixels > MAX_TEXT_NOTE_RASTER_PIXELS) {
    throw new Error('Text annotation exceeds the safe export size');
  }
  return pixels;
}
function drawItem(g, it, k) {
  if (it.t === 'hr') { g.globalAlpha = cfg.ha; g.fillStyle = it.c; g.beginPath(); it.r.forEach(([x, y, w, h]) => g.rect(x * k, y * k, w * k, h * k)); g.fill(); return; }
  if (it.t === 'text') {
    g.globalAlpha = 1; g.fillStyle = it.c; g.textBaseline = 'top'; g.font = `${it.s * k}px ${FONT}`;
    it.text.split('\n').forEach((l, i) => g.fillText(l, it.x * k, (it.y + i * it.s * LH + it.s * (LH - 1) / 2) * k));
    return;
  }
  g.globalAlpha = it.t === 'hl' ? cfg.ha : 1; g.strokeStyle = it.c; g.lineWidth = it.w * k; g.lineCap = g.lineJoin = 'round';
  g.beginPath(); it.p.forEach(([x, y], i) => i ? g.lineTo(x * k, y * k) : g.moveTo(x * k, y * k));
  if (it.p.length === 1) g.lineTo(it.p[0][0] * k + .01, it.p[0][1] * k);
  g.stroke();
}
const inkQ = new Set(); let inkRaf = 0;
function drawInkSoon(P) {   // pointer events can arrive 500-1000 times a second; each redraw repaints the whole page's marks, so do it once per frame
  inkQ.add(P);
  if (!inkRaf) inkRaf = requestAnimationFrame(() => { inkRaf = 0; const l = [...inkQ]; inkQ.clear(); l.forEach(drawInk); });
}
let veiled = null;
function shownMarks(i) { const l = ann[i] || []; return veiled ? l.filter(x => !veiled.has(x)) : l; }
function drawInk(P) {
  window.railLive?.(P.i);
  if (!P.on) return;
  // The ink and highlight canvases are full-resolution bitmaps, the same size as the page canvas. Most pages have no marks,
  // so they stay 1x1 (almost no RAM) until something is drawn on the page, and shrink back when the last mark is removed.
  const need = (ann[P.i] && ann[P.i].length) || (cur && cur.P === P && cur.it) || (hp && hp.P === P && hp.show);
  if (!need) {
    if (P.ink.width > 1 || P.hc.width > 1) { P.ink.width = P.ink.height = P.hc.width = P.hc.height = 1; }
    P.hc.style.display = 'none';   // an empty mix-blend-mode layer still costs a blend pass per page
    renderMarks(P); return;
  }
  P.hc.style.display = '';
  if (P.ink.width !== P.cv.width || P.ink.height !== P.cv.height) { P.ink.width = P.hc.width = P.cv.width; P.ink.height = P.hc.height = P.cv.height; }
  const g = P.ink.getContext('2d'), h = P.hc.getContext('2d'), k = P.ink.width / P.w;
  g.clearRect(0, 0, P.ink.width, P.ink.height); h.clearRect(0, 0, P.ink.width, P.ink.height);
  const dr = it => drawItem(it.t === 'hl' || it.t === 'hr' ? h : g, it, k);
  shownMarks(P.i).forEach(dr);
  if (cur && cur.P === P && cur.it) dr(cur.it);
  if (hp && hp.P === P && hp.show) dr(hp.it);
  renderMarks(P);
}
function bbox(it) {   // anchor point used for a note badge / the floating menu
  if (it.t === 'hr') { const [x, y, w, h] = it.r[0]; return [x + w, y]; }
  if (it.t === 'text') return [it.x + (it.bw || 0), it.y];
  return it.p[0];
}
function renderMarks(P) {
  P.marks.replaceChildren();
  shownMarks(P.i).forEach(it => {
    if (!it.note) return;
    const [x, y] = bbox(it), m = document.createElement('div');
    m.className = 'noteMark';
    m.innerHTML = '<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>';
    m.style.left = (x * scale) + 'px'; m.style.top = (y * scale) + 'px';
    m.title = it.note;
    m.onclick = e => { e.stopPropagation(); openFmenu([{ P, it }], e.clientX, e.clientY); $('#fmNote').click(); };
    P.marks.appendChild(m);
  });
}
function segDist(px, py, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l)) : 0;
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}
function hit(it, x, y, r) {
  if (it.t === 'text') return x >= it.x - 2 && x <= it.x + it.bw + 2 && y >= it.y - 2 && y <= it.y + it.bh + 2;
  if (it.t === 'hr') return it.r.some(([a, b, w, h]) => x >= a - r && x <= a + w + r && y >= b - r && y <= b + h + r);
  const R = it.w / 2 + r, p = it.p;
  if (p.length === 1) return Math.hypot(x - p[0][0], y - p[0][1]) <= R;
  for (let i = 0; i < p.length - 1; i++) if (segDist(x, y, p[i], p[i + 1]) <= R) return true;
  return false;
}
function markPageDirty(i) { pageEditSeq[i] = (pageEditSeq[i] || 0) + 1; metaSeq++; }
function markMetaDirty() { metaSeq++; }
function markHighlightPagesDirty() {
  for (const [k, list] of Object.entries(ann)) {
    if (Array.isArray(list) && list.some(it => it.t === 'hl' || it.t === 'mk' || it.t === 'hr')) markPageDirty(Number(k));
  }
}
function add(P, it) {
  if (it.t === 'text') {
    let totalPixels = 0;
    for (const list of Object.values(ann)) for (const existing of list) {
      if (existing.t === 'text') totalPixels += (Math.ceil(existing.bw * 4) + 8) * (Math.ceil(existing.bh * 4) + 4);
    }
    const ownPixels = (Math.ceil(it.bw * 4) + 8) * (Math.ceil(it.bh * 4) + 4);
    if (totalPixels + ownPixels > MAX_TOTAL_TEXT_RASTER_PIXELS) {
      status('Text-note export limit reached. Remove or shorten an existing text note first.', 'bad');
      return false;
    }
  }
  (ann[P.i] ||= []).push(it); hist.push({ op: 'add', i: P.i, it }); dbg('ann-add', { pg: P.i + 1, t: it.t, pts: it.p ? it.p.length : 0, w: it.w }); drawInk(P); markPageDirty(P.i); updateUndo(); changed();
  return true;
}
function eraseAt(P, x, y) {
  const list = ann[P.i] || []; let any = false;
  for (let j = list.length - 1; j >= 0; j--) if (hit(list[j], x, y, size.erase / 2)) {
    hist.push({ op: 'del', i: P.i, it: list.splice(j, 1)[0], idx: j }); any = true;
  }
  if (any) { dbg('ann-erase', { pg: P.i + 1 }); drawInk(P); markPageDirty(P.i); updateUndo(); changed(); }
}
function undo() {
  const h = hist.pop(); if (!h) return; dbg('undo', { op: h.op, pg: h.i + 1 });
  if (h.op === 'flag') {   // flags live in the settings, not in the PDF: nothing to mark as changed
    cfg[h.key] = { ...cfg[h.key], [docId]: h.prev }; saveCfg(); window.paintFlags(); window.railMarks?.(); updateUndo();
    pages[h.i]?.el.scrollIntoView({ block: 'nearest' }); return;
  }
  const l = (ann[h.i] ||= []);
  if (h.op === 'add') { const j = l.indexOf(h.it); if (j >= 0) l.splice(j, 1); }
  else if (h.op === 'edit') Object.assign(h.it, h.prev);
  else l.splice(Math.min(h.idx, l.length), 0, h.it);
  drawInk(pages[h.i]);
  const r = pages[h.i].el.getBoundingClientRect(), v = view.getBoundingClientRect();
  if (r.bottom < v.top || r.top > v.bottom) pages[h.i].el.scrollIntoView({ block: 'center' });
  markPageDirty(h.i); updateUndo(); changed();
}
$('#undo').onclick = undo;

/* ---------- floating menu: color / note / delete for a highlight (mouse click, or a two-finger tap on touch) ---------- */
const fmenu = $('#fmenu'), fswatches = $('#fswatches'), fnote = $('#fnote'), fnoteTa = $('#fnoteTa');
let fSel = null;   // { entries:[{P,it}] } currently targeted
function place(el, cx, cy) {   // position a popover above (cx,cy), clamped to the viewport
  el.hidden = false;
  const r = el.getBoundingClientRect();
  let left = cx - r.width / 2, top = cy - r.height - 10;
  left = Math.max(6, Math.min(innerWidth - r.width - 6, left));
  top = Math.max(6, Math.min(innerHeight - r.height - 6, top));
  el.style.left = left + 'px'; el.style.top = top + 'px';
}
function closeFmenu() { fmenu.hidden = fswatches.hidden = fnote.hidden = true; fSel = null; }
function openFmenu(entries, cx, cy) {
  if (!entries || !entries.length) return;
  fSel = { entries }; fswatches.hidden = fnote.hidden = true;
  for (const c of fmenu.children) c.style.display = '';
  $('#fmDot').style.background = entries[0].it.c;
  place(fmenu, cx, cy);
}
function findHit(P, x, y, r) {
  const list = ann[P.i] || [];
  for (let j = list.length - 1; j >= 0; j--) if (hit(list[j], x, y, r)) return list[j];
  return null;
}
$('#fmColor').onclick = e => {
  e.stopPropagation(); if (!fSel) return;
  if (!fswatches.hidden) { fswatches.hidden = true; return; }
  fnote.hidden = true; fswatches.innerHTML = '';
  const mk = c => {
    const b = document.createElement('button'); b.className = 'sw'; b.style.background = c;
    b.onclick = ev => {
      ev.stopPropagation();
      fSel.entries.forEach(({ P, it }) => { hist.push({ op: 'edit', i: P.i, it, prev: { c: it.c } }); it.c = c; drawInk(P); markPageDirty(P.i); });
      $('#fmDot').style.background = c; updateUndo(); changed(); fswatches.hidden = true;
    };
    fswatches.appendChild(b);
  };
  COLORS.forEach(mk); cfg.custom.forEach(mk);
  const r = fmenu.getBoundingClientRect(); place(fswatches, (r.left + r.right) / 2, r.top - 2);
};
$('#fmNote').onclick = e => {
  e.stopPropagation(); if (!fSel) return;
  fswatches.hidden = true; fnoteTa.value = fSel.entries[0].it.note || '';
  const r = fmenu.getBoundingClientRect(); place(fnote, (r.left + r.right) / 2, r.top - 2); fnoteTa.focus();
};
fnoteTa.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape') { fnote.hidden = true; e.target.blur(); } };
function commitNote() {   // save the note text if the note box is open (Done button, or clicking away)
  if (fnote.hidden || !fSel) return;
  const { P, it } = fSel.entries[0], v = fnoteTa.value.trim();
  if (v !== (it.note || '')) {
    hist.push({ op: 'edit', i: P.i, it, prev: { note: it.note } });
    it.note = v || undefined; drawInk(P); markMetaDirty(); updateUndo(); changed();
  }
  fnote.hidden = true;
}
$('#fnoteDone').onclick = e => { e.stopPropagation(); commitNote(); };
$('#fmDel').onclick = e => {
  e.stopPropagation(); if (!fSel) return;
  if (fSel.flag) { fSel.flag(); return closeFmenu(); }
  fSel.entries.forEach(({ P, it }) => {
    const l = ann[P.i] || []; const j = l.indexOf(it);
    if (j >= 0) { hist.push({ op: 'del', i: P.i, it: l.splice(j, 1)[0], idx: j }); drawInk(P); markPageDirty(P.i); }
  });
  updateUndo(); changed(); closeFmenu();
};
addEventListener('pointerdown', e => { if (fSel && !e.target.closest('#fmenu,#fswatches,#fnote,.noteMark')) { commitNote(); closeFmenu(); } });
addEventListener('scroll', e => { if (!(e.target.closest && e.target.closest('#fnote,#fswatches'))) closeFmenu(); }, true);
addEventListener('resize', closeFmenu);

// Right-click, or a two-finger click on a trackpad, fires the browser's "contextmenu" event — that's the
// one and only desktop trigger for the floating menu, so a plain single click never opens it.
pagesEl.addEventListener('contextmenu', e => {
  const pageEl = e.target.closest('.page');
  if (pageEl) {
    const P = pages[+pageEl.dataset.i], b = pageEl.getBoundingClientRect();
    const it = findHit(P, (e.clientX - b.left) / scale, (e.clientY - b.top) / scale, 6);
    if (it) { e.preventDefault(); openFmenu([{ P, it }], e.clientX, e.clientY); return; }
    const flag = window.flagAt?.(P.i, (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height);
    if (flag) { e.preventDefault(); closeFmenu(); fSel = { flag }; for (const c of fmenu.children) c.style.display = c.id === 'fmDel' ? '' : 'none'; place(fmenu, e.clientX, e.clientY); return; }
  }
  if (tool === 'hl') e.preventDefault();   // still suppress the native menu while actively highlighting
});

// Two-finger tap (no pinch, no drag) is the touchscreen equivalent of that right-click/trackpad-click: it opens
// the menu for whatever annotation sits under the fingers, without needing pixel-precise single-finger accuracy.
const tfTouches = new Map(); let tfMoved = false;
pagesEl.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'touch') return;
  tfTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (tfTouches.size <= 2) tfMoved = false;
}, true);
pagesEl.addEventListener('pointermove', e => {
  if (e.pointerType !== 'touch' || !tfTouches.has(e.pointerId)) return;
  const s = tfTouches.get(e.pointerId);
  if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > 12) tfMoved = true;
}, true);
['pointerup', 'pointercancel'].forEach(n => pagesEl.addEventListener(n, e => {
  if (e.pointerType !== 'touch') return;
  const wasTwoFingerTap = tfTouches.size === 2 && !tfMoved;
  const other = [...tfTouches.entries()].find(([id]) => id !== e.pointerId);
  tfTouches.delete(e.pointerId);
  if (n === 'pointerup' && wasTwoFingerTap && tfTouches.size === 0) {
    const cx = other ? (e.clientX + other[1].x) / 2 : e.clientX, cy = other ? (e.clientY + other[1].y) / 2 : e.clientY;
    const pageEl = document.elementFromPoint(cx, cy)?.closest('.page');
    if (pageEl) {
      const P = pages[+pageEl.dataset.i], b = pageEl.getBoundingClientRect();
      const it = findHit(P, (cx - b.left) / scale, (cy - b.top) / scale, 10);
      if (it) openFmenu([{ P, it }], cx, cy);
    }
  }
  if (tfTouches.size === 0) tfMoved = false;
}, true));

/* ---------- text selection: keeps drags from jumping around, like the stock pdf.js viewer ---------- */
const tlEnds = new Map();   // text layer -> its "endOfContent" sentinel
let selDown = false, prevRange = null;
function addEndOfContent(tl) {
  if (!tl.isConnected) return;
  tl.querySelectorAll(':scope > .endOfContent').forEach(n => n.remove());
  const end = document.createElement('div'); end.className = 'endOfContent'; tl.append(end); tlEnds.set(tl, end);
}
function resetEnd(tl, end) { tl.append(end); end.style.width = ''; end.style.height = ''; tl.classList.remove('selecting'); }
function resetAllEnds() { tlEnds.forEach((end, tl) => { if (!tl.isConnected) tlEnds.delete(tl); else resetEnd(tl, end); }); }
addEventListener('pointerdown', () => { selDown = true; }, true);
addEventListener('pointerup', () => { selDown = false; resetAllEnds(); }, true);
addEventListener('blur', () => { selDown = false; resetAllEnds(); });
addEventListener('keyup', () => { if (!selDown) resetAllEnds(); });
document.addEventListener('selectionchange', () => {
  const sel = getSelection();
  if (!sel.rangeCount) { resetAllEnds(); return; }
  const active = new Set();
  for (let i = 0; i < sel.rangeCount; i++) { const r = sel.getRangeAt(i); for (const tl of tlEnds.keys()) if (tl.isConnected && r.intersectsNode(tl)) active.add(tl); }
  for (const [tl, end] of tlEnds) { if (!tl.isConnected) tlEnds.delete(tl); else if (active.has(tl)) tl.classList.add('selecting'); else resetEnd(tl, end); }
  if (getComputedStyle([...tlEnds.values()][0] || document.body).getPropertyValue('-moz-user-select') === 'none') return;   // Firefox copes natively
  const r = sel.getRangeAt(0);
  const modifyStart = prevRange && (r.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 || r.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0);
  let anchor = modifyStart ? r.startContainer : r.endContainer;
  if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
  if (!modifyStart && r.endOffset === 0) {
    try { do { while (!anchor.previousSibling) anchor = anchor.parentNode; anchor = anchor.previousSibling; } while (!anchor.childNodes.length); } catch { return; }
  }
  const tl = anchor.parentElement && anchor.parentElement.closest('.tl'), end = tl && tlEnds.get(tl);
  if (end) { end.style.width = tl.style.width; end.style.height = tl.style.height; anchor.parentElement.insertBefore(end, modifyStart ? anchor : anchor.nextSibling); }
  prevRange = r.cloneRange();
});

/* ---------- dictionary lookup: select a word, hold/press Ctrl, see its definition ---------- */
const dictpop = $('#dictpop');
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function closeDict() { dictpop.hidden = true; lkTok++; }
function dictFrame(word, body) {
  dictpop.innerHTML = `<div class="dpHead"><span class="dpWord">${esc(word)}</span><button class="dpClose">✕</button></div>${body}`;
  dictpop.querySelector('.dpClose').onclick = closeDict;
}
let lkTok = 0, lastLk = { t: '', at: 0 };
const defMem = new Map();   // key -> Promise of {ok, j}; shared by prefetch and real lookups, so a prefetched word shows instantly
function fetchDef(word) {
  const src = cfg.dictSrc || 'cambridge', key = src + '|' + word.toLowerCase();
  let p = defMem.get(key);
  if (!p) {
    const dT0 = performance.now(); dbg('define-fetch', { word, src });
    p = call('/api/define?word=' + encodeURIComponent(word) + '&src=' + encodeURIComponent(src))
      .then(async r => ({ ok: r.ok, j: await r.json() }))
      .then(x => { dbg('define-result', { word, ok: x.ok, err: x.j && x.j.error, defs: x.j && x.j.definitions ? x.j.definitions.length : 0, ms: Math.round(performance.now() - dT0) }); if (!x.ok || x.j.error || !x.j.definitions || !x.j.definitions.length) defMem.delete(key); return x; })   // never keep failures
      .catch(e => { defMem.delete(key); throw e; });
    if (defMem.size > 200) defMem.delete(defMem.keys().next().value);
    defMem.set(key, p);
  }
  else dbg('define-memo', { word });
  return p;
}
async function lookupWord(text, cx, cy) {
  const word = cleanTerm(text);
  if (!word || word.length > 48 || word.split(' ').length > 4) return;
  if (word === lastLk.t && Date.now() - lastLk.at < 400) return;   // Ctrl-down and pointer-up can both fire for one gesture
  lastLk = { t: word, at: Date.now() };
  const tok = ++lkTok;
  dictpop.hidden = false; dictFrame(word, '<div class="dpMsg">Looking up…</div>'); place(dictpop, cx, cy);
  try {
    const { ok: rok, j } = await fetchDef(word); if (tok !== lkTok) return;   // a newer lookup (or close) superseded this one
    if (!rok || j.error || !j.definitions || !j.definitions.length) {
      const nm = (j.source || cfg.dictSrc) === 'vocabulary' ? 'Vocabulary.com' : 'Cambridge Dictionary';
      const msg = { blocked: nm + ' refused the request (busy or blocking this app). Try again in a moment, or switch the source in Settings.',
        timeout: nm + ' took too long to answer. Try again.', network: 'Could not reach ' + nm + '. Check your connection and try again.' }[j.error] || 'No definition found.';
      dictFrame(word, '<div class="dpMsg">' + esc(msg) + '</div>');
    } else {
      const src = j.source === 'vocabulary' ? 'Vocabulary.com' : 'Cambridge Dictionary';
      dictFrame(j.word || word, `<div class="dpSrc">${esc(src)}${j.url ? ` · <a href="${esc(j.url)}" target="_blank" rel="noopener">open ↗</a>` : ''}</div><ol>${j.definitions.map(d => `<li>${esc(d)}</li>`).join('')}</ol>`);
    }
  } catch (e) { if (tok !== lkTok) return; dictFrame(word, '<div class="dpMsg">Lookup failed.</div>'); }
  place(dictpop, cx, cy);
}
// Prefetch: as soon as a word is selected (or hovered with Ctrl about to be pressed), start downloading its definition in the background.
let pfTimer = 0, ptrDown = false, pfBusy = 0;
function prefetchSel() {
  clearTimeout(pfTimer);
  pfTimer = setTimeout(() => {   // not while the mouse is still dragging over words, and never more than 2 background lookups at once: a burst of them gets throttled by the dictionary site and makes real lookups slow/unstable
    if (ptrDown || pfBusy >= 2) return;
    const t = selectedTerm(), w = t && cleanTerm(t);
    if (w && w.length <= 48 && w.split(' ').length <= 4) { pfBusy++; fetchDef(w).catch(() => {}).finally(() => pfBusy--); }
  }, 300);
}
document.addEventListener('selectionchange', prefetchSel);
addEventListener('pointerdown', () => { ptrDown = true; }, true);
addEventListener('pointerup', () => { ptrDown = false; prefetchSel(); }, true);
['pointercancel', 'dragend'].forEach(ev => addEventListener(ev, () => { ptrDown = false; }, true));
addEventListener('blur', () => { ptrDown = false; });   // window blur only (no capture): a release outside the window must not switch prefetch off for good
addEventListener('pointerdown', e => { if (!dictpop.hidden && !e.target.closest('#dictpop')) closeDict(); });
addEventListener('scroll', e => { if (!(e.target.closest && e.target.closest('#dictpop'))) closeDict(); }, true); addEventListener('resize', closeDict);

// --- work out exactly which word(s) the person meant ---
const isW = ch => !!ch && /[\p{L}\p{N}'’]/u.test(ch);
const cleanTerm = t => String(t || '').replace(/\u00ad/g, '').replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim();
function textNodesOf(tl) { const w = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT), a = []; for (let n; (n = w.nextNode());) a.push(n); return a; }
// text that is physically continuous with (node, off): glued across neighbouring spans when no line break / space separates them
function charBefore(nodes, i, off) { if (off > 0) return nodes[i].data[off - 1]; const p = nodes[i - 1]; return p && sameLine(p, nodes[i]) ? p.data.slice(-1) : ''; }
function charAfter(nodes, i, off) { if (off < nodes[i].data.length) return nodes[i].data[off]; const n = nodes[i + 1]; return n && sameLine(nodes[i], n) ? n.data[0] : ''; }
function sameLine(a, b) { const x = a.parentElement.getBoundingClientRect(), y = b.parentElement.getBoundingClientRect(); return Math.abs((x.top + x.bottom) - (y.top + y.bottom)) < Math.min(x.height, y.height) && Math.abs(y.left - x.right) < Math.max(x.height, y.height) * .35; }
function expandPoint(nodes, i, off, dir) {   // grow a boundary outward until it sits on a real word edge
  for (let guard = 0; guard < 80; guard++) {
    if (dir < 0) {
      const ch = charBefore(nodes, i, off); if (!isW(ch)) break;
      if (off > 0) off--; else { i--; off = nodes[i].data.length - 1; }
    } else {
      const ch = charAfter(nodes, i, off); if (!isW(ch)) break;
      if (off < nodes[i].data.length) off++; else { i++; off = 1; }
    }
  }
  return [i, off];
}
function termFromRange(r) {
  const tl = (r.commonAncestorContainer.nodeType === 3 ? r.commonAncestorContainer.parentElement : r.commonAncestorContainer).closest('.tl');
  if (!tl) return null;
  const nodes = textNodesOf(tl); const near = (c, o) => { let n = c; if (n.nodeType !== 3) { n = n.childNodes[o] || n.lastChild; while (n && n.nodeType !== 3) n = n.firstChild || n.nextSibling; o = 0; } return [nodes.indexOf(n), o]; };
  let [si, so] = near(r.startContainer, r.startOffset), [ei, eo] = near(r.endContainer, r.endOffset);
  if (si < 0 || ei < 0) return cleanTerm(r.toString());
  // skip whitespace / punctuation swallowed at the edges of the drag, then snap to whole words
  while (si < ei || (si === ei && so < eo)) { const ch = nodes[si].data[so]; if (ch === undefined) { si++; so = 0; if (si > ei) break; } else if (!isW(ch)) so++; else break; }
  while (ei > si || (ei === si && eo > so)) { const ch = eo > 0 ? nodes[ei].data[eo - 1] : undefined; if (ch === undefined) { ei--; eo = nodes[ei].data.length; if (ei < si) break; } else if (!isW(ch)) eo--; else break; }
  [si, so] = expandPoint(nodes, si, so, -1); [ei, eo] = expandPoint(nodes, ei, eo, 1);
  const rr = document.createRange(); rr.setStart(nodes[si], Math.min(so, nodes[si].data.length)); rr.setEnd(nodes[ei], Math.min(eo, nodes[ei].data.length));
  return cleanTerm(rr.toString());
}
function selectedTerm() {
  const s = getSelection(); if (!s.rangeCount || s.isCollapsed) return null;
  const a = s.anchorNode && (s.anchorNode.nodeType === 3 ? s.anchorNode.parentElement : s.anchorNode); if (!a || !a.closest || !a.closest('.tl')) return null;   // only PDF text
  return termFromRange(s.getRangeAt(0)) || null;
}
function wordAtPoint(x, y) {   // Ctrl+click with no drag: the word under the pointer
  let r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
  if (!r && document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (p) { r = document.createRange(); r.setStart(p.offsetNode, p.offset); r.collapse(true); } }
  if (!r || !r.startContainer) return null;
  const n = r.startContainer; if (n.nodeType !== 3 || !n.parentElement.closest('.tl')) return null;
  const tl = n.parentElement.closest('.tl'), nodes = textNodesOf(tl), i = nodes.indexOf(n); if (i < 0) return null;
  const [si, so] = expandPoint(nodes, i, r.startOffset, -1), [ei, eo] = expandPoint(nodes, i, r.startOffset, 1);
  const rr = document.createRange(); rr.setStart(nodes[si], so); rr.setEnd(nodes[ei], Math.min(eo, nodes[ei].data.length));
  const b = rr.getBoundingClientRect(); if (y < b.top - 4 || y > b.bottom + 4 || x < b.left - 4 || x > b.right + 4) return null;   // clicked in empty space, not on the word
  return cleanTerm(rr.toString());
}
// Trigger 1: a selection already exists (e.g. double-click a word), then Ctrl is pressed (cancelled if it's just Ctrl+S / Ctrl+wheel…).
let ctrlTimer = 0;
addEventListener('keydown', e => {
  if (e.key !== 'Control') { clearTimeout(ctrlTimer); return; }
  if (e.repeat) return;
  const text = selectedTerm(); if (!text) return;
  const r = getSelection().getRangeAt(0).getBoundingClientRect();
  clearTimeout(ctrlTimer);
  ctrlTimer = setTimeout(() => lookupWord(text, (r.left + r.right) / 2 || innerWidth / 2, r.top || innerHeight / 2), 50);
});
addEventListener('wheel', () => clearTimeout(ctrlTimer), { passive: true });
// Trigger 2: Ctrl is already held while the drag (or click) finishes.
view.addEventListener('pointerup', e => {
  if (!e.ctrlKey || e.button !== 0) return;
  const x = e.clientX, y = e.clientY;
  setTimeout(() => {   // let the browser finalise the selection first
    const text = selectedTerm() || wordAtPoint(x, y);
    if (text) lookupWord(text, x, y);
  }, 0);
});

const pt = (e, P) => { const r = P.ink.getBoundingClientRect(); return [(e.clientX - r.left) / scale, (e.clientY - r.top) / scale]; };
pagesEl.addEventListener('pointerdown', e => {
  if (!tool || e.button !== 0 || !e.target.classList.contains('ink')) return;
  e.preventDefault();
  const P = pages[+e.target.parentNode.dataset.i], [x, y] = pt(e, P);
  if (tool === 'text') { openEditor(P, x, y); return; }
  e.target.setPointerCapture(e.pointerId);
  if (tool === 'erase') { cur = { P, erase: true }; eraseAt(P, x, y); return; }
  cur = { P, it: { t: tool === 'mk' ? 'hl' : tool, c: color, w: size[tool], p: [[x, y]] } }; drawInk(P);   // 'mk' = freehand highlighter, stored like any highlight stroke
});
pagesEl.addEventListener('pointermove', e => {
  if (!cur) return;
  const [x, y] = pt(e, cur.P);
  if (cur.erase) eraseAt(cur.P, x, y); else { cur.it.p.push([x, y]); drawInkSoon(cur.P); }
});
let hp = null;   // freehand stroke candidate, used only when the drag selects no text
function captureSel() {   // turn a text selection into clean, straight highlight bars (like Firefox)
  const s = getSelection(); if (tool !== 'hl' || !s.rangeCount || s.isCollapsed) return null;
  const inTl = n => !!(n && (n.nodeType === 3 ? n.parentElement : n).closest && (n.nodeType === 3 ? n.parentElement : n).closest('.tl'));
  if (!inTl(s.anchorNode) && !inTl(s.focusNode)) return null;
  const made = [];
  const rs = []; for (let i = 0; i < s.rangeCount; i++) rs.push(...s.getRangeAt(i).getClientRects());
  const last = rs.filter(r => r.width > 1 && r.height > 1).sort((a, c) => a.top - c.top || a.left - c.left).pop();
  s.removeAllRanges();
  pages.forEach(P => {
    if (!P.on) return; const b = P.el.getBoundingClientRect(), out = [];
    rs.filter(r => r.width > 1 && r.height > 1 && r.height < b.height / 3 && r.top + r.height / 2 >= b.top && r.top + r.height / 2 <= b.bottom)
      .sort((a, c) => a.top - c.top || a.left - c.left).forEach(r => {
        const l = out.find(o => Math.abs((o.t + o.b) / 2 - (r.top + r.bottom) / 2) < Math.min(o.b - o.t, r.height) * .5 && r.left <= o.r + Math.max(o.b - o.t, r.height) * 1.5 && r.right >= o.l - Math.max(o.b - o.t, r.height) * 1.5);
        if (l) { l.l = Math.min(l.l, r.left); l.r = Math.max(l.r, r.right); l.t = Math.min(l.t, r.top); l.b = Math.max(l.b, r.bottom); }
        else out.push({ l: r.left, r: r.right, t: r.top, b: r.bottom });
      });
    if (out.length) {   // pad around the text like Firefox, and never thinner than the chosen thickness
      const it = { t: 'hr', c: color, r: out.map(o => {
        const w = (o.r - o.l) / scale, h = (o.b - o.t) / scale, H = Math.max(h * (1 + 2 * cfg.hp), size.hl);
        return [(o.l - b.left) / scale - 1.5, (o.t - b.top) / scale + h / 2 - H / 2, w + 3, H];
      }) };
      add(P, it); made.push({ P, it });
    }
  });
  return made.length ? { made, anchor: last } : null;
}
/* Is there actual text under (x,y)? The text layer <div> covers the whole page, so asking the browser for the caret
   position there always lands inside it (that made every drag look like a text drag and freehand never started).
   Instead look for a real text <span> at the point, with a few pixels of tolerance for the gaps between lines. */
function textAt(x, y) {
  for (const dy of [0, -3, 3]) {
    for (const el of document.elementsFromPoint(x, y + dy)) {
      if (el.tagName === 'SPAN' && !el.matches('[role=img]') && el.closest('.tl')) return true;
    }
  }
  return false;
}
pagesEl.addEventListener('pointerdown', e => {
  hp = null; if (tool !== 'hl' || e.button !== 0 || e.pointerType === 'touch' || e.ctrlKey) return;   // Ctrl = dictionary lookup
  const el = e.target.closest('.page'); if (!el || e.target.closest('.noteMark')) return;
  if (!e.altKey && textAt(e.clientX, e.clientY)) return;   // started on text: normal text selection; Alt forces freehand anywhere
  const P = pages[+el.dataset.i]; if (!P.on) return;
  hp = { P, it: { t: 'hl', c: color, w: size.hl, p: [pt(e, P)] } };
  try { e.target.setPointerCapture(e.pointerId); } catch {}   // keep receiving the stroke if the pointer leaves the page
});
pagesEl.addEventListener('mousedown', e => { if (tool === 'hl' && hp) { e.preventDefault(); getSelection().removeAllRanges(); } });
pagesEl.addEventListener('pointermove', e => {
  if (!hp) return; hp.it.p.push(pt(e, hp.P)); hp.show = hp.it.p.length > 1; drawInkSoon(hp.P);
});
view.addEventListener('pointerup', e => {
  if (tool !== 'hl') return;
  if (e.ctrlKey && !hp) return;   // Ctrl+drag is reserved for the dictionary lookup, not highlighting
  setTimeout(() => { const h = hp; hp = null; if (h) { if (h.it.p.length > 3) add(h.P, h.it); else drawInk(h.P); } else captureSel(); }, 0);
});
const endDraw = () => { if (!cur) return; const c = cur; cur = null; if (!c.erase) add(c.P, c.it); };
pagesEl.addEventListener('pointerup', endDraw);
pagesEl.addEventListener('pointercancel', endDraw);

function openEditor(P, x, y) {
  if (editor) editor.blur();
  let it = null; const list = ann[P.i] || [];
  for (let j = list.length - 1; j >= 0; j--) if (list[j].t === 'text' && hit(list[j], x, y, 0)) {
    it = list.splice(j, 1)[0]; hist.push({ op: 'del', i: P.i, it, idx: j }); drawInk(P); updateUndo(); break;
  }
  let s = it ? it.s : size.text, c = it ? it.c : color; if (it) { x = it.x; y = it.y; }
  const ta = document.createElement('textarea'); ta.className = 'te'; ta.wrap = 'off'; ta.spellcheck = false; ta.value = it ? it.text : '';
  ta.style.cssText = `left:${x * scale}px;top:${y * scale}px;font:${s * scale}px/${LH} ${FONT};color:${c}`;
  const fitTa = () => {
    const n = ta.value.split('\n'); mctx.font = `${s * 4}px ${FONT}`;
    const w = Math.max(...n.map(l => mctx.measureText(l || ' ').width)) / 4;
    ta.style.width = Math.max(90, w + 16) * scale + 'px'; ta.style.height = n.length * s * LH * scale + 4 + 'px';
  };
  ta._set = v => { s = v; ta.style.fontSize = s * scale + 'px'; fitTa(); };   // size / color can change while typing
  ta._setC = v => { c = v; ta.style.color = v; };
  let done = false;
  ta.onblur = ev => {
    if (ev && ev.relatedTarget && ev.relatedTarget.matches && ev.relatedTarget.matches('#range,.sw')) return;
    if (done) return; done = true;
    const text = ta.value.replace(/\s+$/, ''); ta.remove(); if (editor === ta) editor = null;
    if (it && text === it.text && c === it.c && s === it.s) {
      // nothing was actually changed (the box was opened just to look at / reposition the cursor near an
      // existing note and then clicked away): put the original item back exactly as it was, instead of
      // recording a delete+add and calling changed(), which marked the file dirty and forced an autosave
      // write to disk even though nothing in it differs from what is already saved.
      const h = hist.pop();   // the 'del' pushed when the editor opened above; nothing else can push onto hist while this box has focus
      const l = (ann[P.i] ||= []);
      l.splice(Math.min(h ? h.idx : l.length, l.length), 0, it);
      drawInk(P); updateUndo();
      return;
    }
    if (text) {
      const n = { t: 'text', c, s, x, y, text };
      try { measure(n); add(P, n); }
      catch (_) { status('Text note is too large to export safely. Shorten it or reduce its font size.', 'bad'); }
    } else if (it) {
      markPageDirty(P.i); updateUndo(); changed();
    }
  };
  ta.onkeydown = e => { if (altColor(e)) { e.stopPropagation(); return; } if (e.key === 'Escape') { ta.value = it ? it.text : ''; ta.blur(); } if (!e.ctrlKey) e.stopPropagation(); };
  ta.oninput = fitTa; P.el.appendChild(ta); editor = ta; fitTa(); ta.focus();
}

/* ---------- saving ---------- */
function saveIfIdle() {
  if (!pdfDoc || !dirty || !cfg.as) return;
  if (cur || hp || zr || zt) { clearTimeout(timer); timer = setTimeout(saveIfIdle, 350); return; }
  save();
}
function changed() {
  if (noSave) { status(viewOnly ? 'View only – edit it in the other tab' : 'Encrypted PDF – marks cannot be saved', 'bad'); return; }
  dirty = true; rev++; clearTimeout(timer); clearTimeout(retryT); dbgT('chg', 400, 'changed', { rev, as: cfg.as });
  if (cfg.as) { status('Unsaved changes…', 'busy'); timer = setTimeout(saveIfIdle, 1200); } else status('Unsaved – Ctrl+S', 'busy');   // autosave 1.2 s after the last change
}
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);

function rasterizeTextForPdf(it) {
  const S = 4, lh = it.s * LH * S, ln = it.text.split('\n');
  const c = document.createElement('canvas'); c.width = Math.ceil(it.bw * S) + 8; c.height = Math.ceil(ln.length * lh) + 4;
  const g = c.getContext('2d'); g.fillStyle = it.c; g.textBaseline = 'top'; g.font = `${it.s * S}px ${FONT}`;
  ln.forEach((l, i) => g.fillText(l, 0, i * lh + it.s * S * (LH - 1) / 2));
  const imgData = g.getImageData(0, 0, c.width, c.height).data;
  const pxCount = c.width * c.height;
  const rgbBytes = new Uint8Array(pxCount * 3);
  const alphaBytes = new Uint8Array(pxCount);
  for (let k = 0, p3 = 0, p4 = 0; k < pxCount; k++, p3 += 3, p4 += 4) {
    rgbBytes[p3] = imgData[p4]; rgbBytes[p3 + 1] = imgData[p4 + 1]; rgbBytes[p3 + 2] = imgData[p4 + 2];
    alphaBytes[k] = imgData[p4 + 3];
  }
  return { width: c.width, height: c.height, rgbBytes, alphaBytes };
}

/* Viewer coordinates (top-left origin, unrotated, 1 unit = 1 pt) -> PDF user space. This honours /Rotate and a crop box
   that does not start at 0,0; the old code assumed neither, so highlights on such pages were saved (and printed) misplaced. */
function pageMap(page) {
  const b = page.getCropBox(), rot = ((page.getRotation().angle % 360) + 360) % 360;
  const f = rot === 90 ? (x, y) => [b.x + y, b.y + x]
    : rot === 180 ? (x, y) => [b.x + b.width - x, b.y + y]
    : rot === 270 ? (x, y) => [b.x + b.width - y, b.y + b.height - x]
    : (x, y) => [b.x + x, b.y + b.height - y];
  return { f, rot };
}
async function buildLegacyFallbackPdf() {
  const doc = await PDFLib.PDFDocument.load(origBytes, { ignoreEncryption: true });
  // pdf-lib keeps /Encrypt but writes the objects it creates unencrypted, which gives a PDF other readers cannot open: never write one
  if (doc.isEncrypted) throw new Error('encrypted PDF: refusing to write');
  const pgs = doc.getPages();
  for (const [n, list] of Object.entries(ann)) {
    const page = pgs[n]; if (!page || !list.length) continue;
    const { f, rot } = pageMap(page);
    const svg = pts => pts.map(([x, y], i) => { const [X, Y] = f(x, y); return (i ? 'L' : 'M') + X.toFixed(2) + ' ' + (-Y).toFixed(2); }).join(' ');   // drawSvgPath flips y, so pass -Y
    for (const it of list) {
      if (it.t === 'hr') {
        it.r.forEach(([x, y, w, h]) => page.drawSvgPath(svg([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]) + ' Z', { x: 0, y: 0, color: PDFLib.rgb(...rgb(it.c)), opacity: cfg.ha, blendMode: PDFLib.BlendMode.Multiply }));
        continue;
      }
      if (it.t === 'text') {                       // text is drawn as an image so any language/font works
        const S = 4, lh = it.s * LH * S, ln = it.text.split('\n');
        const c = document.createElement('canvas'); c.width = Math.ceil(it.bw * S) + 8; c.height = Math.ceil(ln.length * lh) + 4;
        const g = c.getContext('2d'); g.fillStyle = it.c; g.textBaseline = 'top'; g.font = `${it.s * S}px ${FONT}`;
        ln.forEach((l, i) => g.fillText(l, 0, i * lh + it.s * S * (LH - 1) / 2));
        const img = await doc.embedPng(Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), ch => ch.charCodeAt(0)));
        const [X, Y] = f(it.x, it.y + c.height / S);   // bottom-left corner of the picture
        page.drawImage(img, { x: X, y: Y, width: c.width / S, height: c.height / S, rotate: PDFLib.degrees(rot) });
      } else {
        const d = svg(it.p) + (it.p.length === 1 ? ' l0.01 0' : '');
        page.drawSvgPath(d, { x: 0, y: 0, borderColor: PDFLib.rgb(...rgb(it.c)), borderWidth: it.w,
          borderOpacity: it.t === 'hl' ? cfg.ha : 1, borderLineCap: PDFLib.LineCapStyle.Round,
          blendMode: it.t === 'hl' ? PDFLib.BlendMode.Multiply : undefined });   // like the on-screen highlighter, text stays readable
      }
    }
  }
  const cx = doc.context, N = PDFLib.PDFName.of;
  doc.catalog.set(N('PVOrig'), cx.register(cx.flateStream(origBytes)));
  doc.catalog.set(N('PVItems'), cx.register(cx.flateStream(new TextEncoder().encode(JSON.stringify(ann)))));
  return doc.save();
}
/* One save runs at a time. Edits made while it runs are picked up by another pass, a failed save is retried with
   a growing delay (a locked file / antivirus / OneDrive hiccup is usually gone a moment later), and the returned
   promise says whether everything is really on disk. */
function save() {
  if (!pdfDoc) return Promise.resolve(true);
  if (noSave) { status(viewOnly ? 'View only – edit it in the other tab' : 'Encrypted PDF – marks cannot be saved', 'bad'); return Promise.resolve(true); }
  clearTimeout(timer); clearTimeout(retryT);
  if (saving) { again = true; return saveP; }
  saving = true;
  return saveP = (async () => {
    let ok = true; const g = gen;
    try {
      do {
        again = false; const mine = rev; const sT = performance.now(); dbg('save-start', { rev: mine, as: cfg.as, incr: !!pdfSession });
        status('Saving…', 'busy');
        const activeSession = pdfSession;
        let pending = null, body = null, mode = 'full', headers = { 'X-MoonReader-Revision': docRevision || '' };
        if (activeSession) {
          const neededPages = new Set();
          for (const k of Object.keys(pageEditSeq)) {
            const p = Number(k);
            if ((pageEditSeq[p] || 0) > (activeSession.persistedPageSeq[p] || 0)) neededPages.add(p);
          }
          if (activeSession.needsMigration) {
            for (const [k, list] of Object.entries(ann)) { if (list && list.length) neededPages.add(Number(k)); }
          }
          const prepared = await activeSession.preparePagesForSave([...neededPages]);
          if (g !== gen) return true;   // another file was opened meanwhile: this snapshot is stale, never write it
          pending = activeSession.buildDeltaSync(ann, pageEditSeq, metaSeq, cfg, rasterizeTextForPdf, prepared);
          mode = pending.isFullFile ? 'full' : 'append';
          body = pending.isFullFile ? new Blob(activeSession.getFullParts(pending), { type: 'application/pdf' }) : pending.deltaBytes;
          if (!pending.isFullFile) headers['X-MoonReader-Base-Length'] = String(pending.expectedBaseLength);
          dbg('save-built', { ms: Math.round(performance.now() - sT), bytes: body.byteLength ?? body.size, mode, dirtyPages: neededPages.size });
        } else {
          body = await buildLegacyFallbackPdf();
          dbg('save-built', { ms: Math.round(performance.now() - sT), bytes: body.byteLength ?? body.size, mode: 'legacy-fallback' });
        }
        if (g !== gen) return true;
        const ac = new AbortController(), to = setTimeout(() => ac.abort(), 60000);   // a stuck request must not leave "saving" on forever
        let r; try {
          r = await call('/api/save?id=' + encodeURIComponent(docId || '') + '&mode=' + mode, {
            method: 'POST', body, signal: ac.signal, headers
          });
        } finally { clearTimeout(to); }
        if (activeSession && r.status === 409 && r.headers.get('X-MoonReader-Need-Full') === '1') {
          const fullBlob = new Blob(activeSession.getFullParts(pending), { type: 'application/pdf' });
          const ac2 = new AbortController(), to2 = setTimeout(() => ac2.abort(), 60000);
          try {
            r = await call('/api/save?id=' + encodeURIComponent(docId || '') + '&mode=full', {
              method: 'POST', body: fullBlob, signal: ac2.signal,
              headers: { 'X-MoonReader-Revision': docRevision || '' }
            });
          } finally { clearTimeout(to2); }
        }
        if (!r.ok) { const e = new Error(await r.text()); e.status = r.status; throw e; }
        if (g !== gen) return true;
        if (activeSession && pending) activeSession.commitSave(pending);
        const nextRevision = r.headers.get('X-MoonReader-Revision');
        if (nextRevision) docRevision = nextRevision;
        recoveryMode = r.headers.get('X-MoonReader-Recovery') === '1';
        dbg('save-ok', { ms: Math.round(performance.now() - sT), status: r.status, recovery: recoveryMode, stale: mine !== rev });
        if (mine === rev) dirty = false;   // edits made during the save stay "unsaved"
        fails = 0;
        const t = new Date().toLocaleTimeString();
        if (recoveryMode) status('External changes detected — your edits are saved in %APPDATA%\\PDFViewer\\recovery. The original PDF was preserved.', 'bad');
        else if (dirty) status('Unsaved changes…', 'busy');
        else status(isCopy ? 'Saved copy ' + t : 'Saved ' + t, isCopy ? 'busy' : 'ok');
      } while (again);
    } catch (e) {
      ok = false; console.error(e); fails++; dbg('save-fail', { status: e && e.status, msg: String((e && e.message) || '').slice(0, 200), fails });
      if (g === gen) {
        if (e && e.status === 409) {
          status('Save refused: the document changed or is locked by another Moon Reader window. Your edits remain open and unsaved.', 'bad');
        } else if (cfg.as) {
          const wait = Math.min(30000, 2000 * fails);
          status('Save failed – retrying… ' + String((e && e.message) || '').slice(0, 90), 'bad');
          retryT = setTimeout(save, wait);
        } else status('Save failed – press Ctrl+S', 'bad');
      }
    } finally { saving = false; again = false; }
    return ok;
  })();
}
async function flush() {   // make sure nothing is unsaved before leaving the current file
  while (dirty) { if (!(await save())) { status('Save failed – file kept open so nothing is lost', 'bad'); return false; } }
  return true;
}
// leaving the window (minimise, switch app, close) is the riskiest moment for a pending autosave: save right away
document.addEventListener('visibilitychange', () => { if (document.hidden && dirty && cfg.as) save(); });
addEventListener('pagehide', () => { if (dirty && cfg.as) save(); });
async function printPdf() {
  if (!pdfDoc) return;
  status('Preparing print…', 'busy');
  let blob;
  try {
    if (pdfSession) {
      const parts = await pdfSession.buildPrintParts(ann, pageEditSeq, metaSeq, cfg, rasterizeTextForPdf);
      blob = new Blob(parts, { type: 'application/pdf' });
    } else {
      blob = new Blob([await buildLegacyFallbackPdf()], { type: 'application/pdf' });
    }
  } catch (e) { console.error(e); status(noSave ? 'Printing with marks is not available for encrypted PDFs' : 'Could not prepare print', 'bad'); return; }
  const url = URL.createObjectURL(blob);
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; f.src = url;
  f.onload = () => { f.contentWindow.focus(); f.contentWindow.print(); status(dirty ? 'Unsaved changes…' : 'Ready', dirty ? 'busy' : 'ok'); };
  document.body.appendChild(f); setTimeout(() => { f.remove(); URL.revokeObjectURL(url); }, 120000);
}
$('#save').onclick = save; $('#print').onclick = printPdf;

/* ---------- keyboard ---------- */
addEventListener('keydown', e => {
  const typing = /^(TEXTAREA|INPUT|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range';
  const k = e.key.toLowerCase();
  if (!typing && altColor(e)) return;
  if ((e.ctrlKey && (k === '/' || e.code === 'Slash')) || (!typing && !e.ctrlKey && !e.altKey && !e.metaKey && k === '?')) { e.preventDefault(); showKeys($('#keys').hidden); return; }
  if (!$('#keys').hidden) return;   // the cheat sheet is open: other shortcuts wait
  if (k === 'escape' && homeOpen && hasDoc() && !typing) { whoosh(); hideHome(); return; }
  if (e.ctrlKey) {
    if (k === 'h') { e.preventDefault(); if (homeOpen && !hasDoc()) return; whoosh(); homeOpen ? hideHome() : showHome(); return; }
    if (k === 'z') { if (typing) return; e.preventDefault(); undo(); }
    else if (k === 's') { e.preventDefault(); save(); }
    else if (k === 'p') { e.preventDefault(); printPdf(); }
    else if (k === '=' || k === '+') { e.preventDefault(); setScale(scale * 1.15); }
    else if (k === '-') { e.preventDefault(); setScale(scale / 1.15); }
    else if (k >= '1' && k <= '5') { e.preventDefault(); playSound('click'); setTool(['hl', 'mk', 'pen', 'text', 'erase'][+k - 1]); }
    else if (k === 'd') { e.preventDefault(); $('#dark').click(); }
    else if (k === 'o') { e.preventDefault(); pickFile(); }
    else if (k === 'b') { if (typing) return; e.preventDefault(); document.body.classList.toggle('nobar'); dispatchEvent(new Event('resize')); }
    else if (k === ',') { e.preventDefault(); toggleSet(null); }
    else if (k === '0') { e.preventDefault(); setScale(fitScale(), true); }
    return;
  }
  if (typing || e.altKey || e.metaKey || !pdfDoc) return;
  const t = { h: 'hl', m: 'mk', p: 'pen', t: 'text', e: 'erase' }[k]; if (t) { playSound('click'); setTool(t); }
});
addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
// Show default-PDF setup guide only once for the installation. State is saved server-side,
// so it survives changing browser profiles, ephemeral localhost ports, and app launches.
(async () => {
  const guide = document.getElementById('defaultGuide');
  const close = document.getElementById('dismissDefaultGuide');
  try {
    const state = await (await call('/api/guide')).json();
    if (!state.dismissed) { guide.hidden = false; }
    close.addEventListener('click', async () => {
      guide.hidden = true;
      try { await call('/api/guide', { method: 'POST' }); } catch (_) {}
    });
  } catch (_) { /* fail closed: don't repeatedly interrupt PDF opening */ }
})();
pdfWorker();   // starts loading pdf.js's worker in parallel with fetching and unpacking the file
if (HOST && window.shelfHost) {   // the Library view: the window says when to slide the shelf in and out; it starts empty, with nothing opened
  const reload = async () => { const c = await (await call('/api/settings')).json(); Object.assign(cfg, c); took(c); syncSet(); applyAnim(); applyDark(); applyVeil(); };
  let asPanel = false;   // the view is showing only the Settings panel
  shelfHost.onSettings(async at => { asPanel = true; await reload().catch(() => {}); setAt = null; setUnder = at; $('#set').hidden = false; placeSet(); });
  new MutationObserver(() => {   // panel closed (✕, Esc, click outside): give the window back once it has faded. "Set wallpaper" opens the Library instead, which closes the view itself.
    if (!asPanel || !$('#set').hidden) return; asPanel = false;
    setTimeout(() => { if (!homeOpen) window.shelfHost.closed(); }, Math.round(220 * (AMS() || 0)));
  }).observe($('#set'), { attributes: true, attributeFilter: ['hidden'] });
  shelfHost.onShow(info => { hostDoc = { has: !!(info && info.has), id: (info && info.id) || null }; clearTimeout(hideHome.t); if (!homeOpen) showHome(); });
  shelfHost.onHide(() => { if (!homeOpen) { window.shelfHost.closed(); return; } if (oa && oaPending) landOpenAnim(); else hideHome(); });
} else {
  lockOpen(openCurrent);
  window.tabbar?.onSettings?.(async () => {   // changed in the panel above the panes: take the new values over
    const c = await (await call('/api/settings')).json(); Object.assign(cfg, c); took(c);
    syncSet(); widgets && widgets.sync(); applyPerf(); applyAnim(); applyToolColor(); applyDark(); applyVeil(); pages.forEach(drawInk);
  });
}
setTimeout(warmRenderer, 1200);   // no PDF yet (bookshelf)? get one renderer ready while the person chooses

/* ---- first-use warm-up (GPU + images + audio) --------------------------------------------------------------------------------------------------
   "Everything stutters the first time, then is smooth" is Chromium compiling a GPU program for each visual effect the FIRST time something using it is
   drawn (blur, backdrop-filter, drop-shadow, the dark-mode invert/hue-rotate, mix-blend-mode, big soft shadows), decoding the pictures, and starting the
   audio output. The JS side was already warmed; this warms the drawing side. One tiny, almost invisible stage uses every effect once while the app is
   idle after launch, so the first real click only reuses what is already compiled. It is removed again right away. */
function warmGpu() {
  if (warmGpu.done) return; warmGpu.done = true;
  try {
    const st = document.createElement('div'); st.setAttribute('aria-hidden', 'true');
    st.style.cssText = 'position:fixed;left:0;top:0;width:120px;height:120px;opacity:.015;pointer-events:none;overflow:hidden;z-index:-1;contain:strict';
    const bg = 'background:linear-gradient(135deg,#b69df8,#2b2840 60%,#fff);';
    st.innerHTML =
      `<div style="position:absolute;inset:0;background:url(sidebar-scene.jpg) center/cover;filter:blur(7px) brightness(.5) saturate(.7)"></div>` +                    // collapsed sidebar scene
      `<div style="position:absolute;left:0;top:0;width:60px;height:60px;${bg}"></div>` +
      `<div style="position:absolute;left:10px;top:10px;width:90px;height:90px;-webkit-backdrop-filter:blur(18px) saturate(1.4);backdrop-filter:blur(18px) saturate(1.4);background:#15141bd6"></div>` +   // sidebar over a wallpaper
      `<div style="position:absolute;left:0;top:0;width:60px;height:60px;${bg}filter:contrast(1.1);will-change:opacity,filter;transform:translateZ(0)"></div>` +    // wallpaper layer
      `<div style="position:absolute;left:20px;top:20px;width:50px;height:50px;${bg}filter:invert(.9) hue-rotate(180deg)"></div>` +                                  // dark-mode PDF pages
      `<div style="position:absolute;left:0;top:0;width:50px;height:50px;${bg}mix-blend-mode:multiply"></div>` +
      `<div style="position:absolute;left:30px;top:0;width:50px;height:50px;${bg}mix-blend-mode:screen"></div>` +                                                     // highlights
      `<div style="position:absolute;left:5px;top:5px;width:60px;height:80px;background:#18171d;border-radius:12px;box-shadow:26px 0 70px #000c,0 10px 30px #0006,inset 0 1px 0 #ffffff12;will-change:transform;transform:translate3d(0,0,0)"></div>` +   // the sliding shelf
      `<div style="position:absolute;left:70px;top:70px;width:40px;height:40px;transform:scale(.985);opacity:.45;will-change:transform,opacity;${bg}"></div>` +       // the reader under the shelf
      `<svg viewBox="0 0 32 32" style="position:absolute;left:80px;top:10px;width:28px;height:28px;filter:drop-shadow(0 0 7px #b69df877)"><circle cx="16" cy="16" r="13" fill="#d3c4f9"/></svg>`;   // the moon
    document.body.appendChild(st);
    // keep it for a few frames so every effect is really drawn, then drop it
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => st.remove(), 120))));
  } catch {}
  // pictures: fetched, decoded and uploaded now instead of when the sidebar first appears
  try { for (const u of ['sidebar-scene.jpg', cfg.sbPic, wpImageUrl()]) if (u) { const im = new Image(); im.decoding = 'async'; im.src = u; im.decode().catch(() => {}); } } catch {}
}
{ const go = () => { try { (window.requestIdleCallback || setTimeout)(warmGpu, { timeout: 1500 }); } catch {} }; setTimeout(go, 700); }
/* The first PDF you open used to pay for compiling pdf.js and pdf-lib on the spot. Open a tiny built-in one in the background, once, while the shelf is idle. */
async function warmOpen() {
  if (warmOpen.done || pdfDoc || opening) return; warmOpen.done = true;
  try {
    const tiny = new TextEncoder().encode('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF\n');
    try { await unpackPdfForReader(tiny.slice(), false, PDFLib, { maxOrigBytes: 1 << 20, maxJsonBytes: 1 << 20 }); } catch {}
    if (pdfDoc || opening) return;
    const pw = pdfWorker(), d = await pdfjsLib.getDocument({ data: tiny.slice(), ...PDF_OPTS, ...(pw ? { worker: pw } : {}) }).promise;
    try { await d.getPage(1); } catch {}
    try { await d.destroy(); } catch {}
  } catch {}
  try {   // the cover lift and the page fade: WAAPI + the big soft shadow, drawn once on a throwaway element
    const e = document.createElement('div'); e.style.cssText = 'position:fixed;left:0;top:0;width:60px;height:80px;opacity:.015;pointer-events:none;z-index:-1;background:#2b2840;border-radius:8px';
    document.body.appendChild(e);
    e.animate([{ transform: 'none', boxShadow: '0 7px 14px #000a,0 0 0 1px #ffffff14' }, { transform: 'translateY(-7px) scale(1.045)', boxShadow: '0 22px 40px #000e,0 0 0 1px #ffffff33' }], { duration: 170, easing: EXPO }).finished.finally(() => e.remove());
  } catch {}
}
setTimeout(() => { try { (window.requestIdleCallback || setTimeout)(warmOpen, { timeout: 4000 }); } catch {} }, 2200);

/* The sound engine: open the audio output and run one silent buffer right after launch, so opening the device (slow on Windows) never lands on the first click. */
function primeAudio() {
  try {
    sndInit().then(() => {
      if (!SND.ctx) return;
      if (SND.ctx.state === 'suspended') SND.ctx.resume().catch(() => {});
      const s = SND.ctx.createBufferSource(); s.buffer = SND.ctx.createBuffer(1, 256, SND.ctx.sampleRate); s.connect(SND.ctx.destination); s.start();
    }).catch(() => {});
  } catch {}
}
setTimeout(primeAudio, 400);

const appStroke = () => cur;   // the stroke in progress
/* ---------- Page rail: page previews, a "moonlight" band showing what is on screen, drag to scrub ---------- */
{
  const wrap = $('#wrap'), rail = document.createElement('aside'), btn = document.createElement('button');
  rail.id = 'rail'; rail.setAttribute('aria-label', 'Pages');
  rail.innerHTML = '<div id="railHead"><div class="seg"><button data-f="0" class="on">All pages</button><button data-f="1">Marked</button><button data-f="2">Flagged</button></div><input id="railSize" type="range" min="110" max="420" value="200" aria-label="Preview size"><button id="railFull" title="See all pages full screen" aria-label="Full screen"></button></div><div id="railGrip" title="Drag to resize"></div><div id="railList"></div>';
  wrap.insertBefore(rail, view);
  btn.className = 'b'; btn.title = 'Page previews (F4)'; btn.setAttribute('aria-label', 'Page previews');
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M8 3h8l4 4v11H8zM16 3v4h4M8 7H4v14h11v-3"/></svg>'; $('#homeBtn').after(btn);
  const list = rail.querySelector('#railList'), band = document.createElement('i'); band.className = 'band';
  let open = false, only = 0, items = [], now_ = -1, running = 0, frame = 0, seen;
  try { open = localStorage.getItem('rail') === '1'; } catch {}
  const want = new Set();
  function compose(it) {   // clean page + the person's marks, including the stroke being drawn right now
    const P = pages[it.i], b = it.base; if (!P || !b) return;
    it.cv.width = b.width; it.cv.height = b.height;
    const g = it.cv.getContext('2d'), k = b.width / P.w, l = [...shownMarks(it.i)];
    if (appStroke()?.P === P && appStroke().it) l.push(appStroke().it);
    g.drawImage(b, 0, 0);
    l.forEach(a => { g.save(); if (a.t === 'hl' || a.t === 'hr') g.globalCompositeOperation = 'multiply'; drawItem(g, a, k); g.restore(); });
    it.sig = JSON.stringify(ann[it.i] || []);
  }
  const keep = (it, src) => { const c = document.createElement('canvas'); c.width = src.width; c.height = src.height; c.getContext('2d').drawImage(src, 0, 0); it.base = c; compose(it); };
  async function draw(it) {
    const P = pages[it.i], g = gen, te = toneEpoch; if (!P) return;
    const px = Math.min(700, Math.round((it.cv.clientWidth || 140) * devicePixelRatio));
    if (P.ph && !document.body.classList.contains('night')) keep(it, P.ph);   // the side list stays in paper colours at night
    else {
      const rw = useWorkerRender && rWorkers.length && pickWorker();
      if (rw) {
        const reqId = ++rReqId; rw.load++; rReqW.set(reqId, rw);
        const res = await new Promise(r => { rPending.set(reqId, r); rw.w.postMessage({ type: 'thumb', reqId, gen, i: P.i, tone: toneSpec(cfg) }); });
        if (rReqW.delete(reqId)) rw.load = Math.max(0, rw.load - 1);
        if (res && res.bitmap) { if (g === gen && te === toneEpoch) { keep(it, res.bitmap); if (!P.ph) return setPlaceholder(P, res.bitmap); } res.bitmap.close(); }
      }
    }
    if (g === gen && (!it.base || it.base.width < px * .7)) { soft.add(it); settle(); }
  }
  window.railReset = () => { recent.length = 0; items.forEach(x => { x.base = null; io.unobserve(x.el); io.observe(x.el); }); };   // theme changed: draw the previews again
  const soft = new Set(); let calm = 0, moved = 0;
  const settle = (ms = 300) => { clearTimeout(calm); calm = setTimeout(sharpen, ms); };
  async function sharpen() {   // one at a time, and never while something is scrolling
    const it = soft.values().next().value; if (!it) return;
    if (performance.now() - Math.max(moved, lastScrollT) < 300 || rqActive) return settle();
    soft.delete(it);
    const P = pages[it.i], g = gen;
    try {
      if (P && it.base !== null && open) {
        const page = await pdfDoc.getPage(P.i + 1), px = Math.min(700, Math.round(it.cv.clientWidth * devicePixelRatio));
        const v = page.getViewport({ scale: px / page.getViewport({ scale: 1 }).width }), c = document.createElement('canvas');
        c.width = v.width; c.height = v.height; await page.render({ canvasContext: c.getContext('2d'), viewport: v }).promise;
        if (g === gen) { it.base = c; compose(it); }
      }
    } catch {}
    settle(60);
  }
  const live = new Set();
  window.railLive = i => {
    if (!open || !items[i]?.base) return;
    if (!live.size) requestAnimationFrame(() => { live.forEach(n => items[n] && compose(items[n])); live.clear(); });
    live.add(i);
  };
  function fill() {
    while (running < 2 && want.size) {
      const it = want.values().next().value; want.delete(it); running++;
      draw(it).catch(() => {}).finally(() => { running--; fill(); });
    }
  }
  const recent = [];
  list.addEventListener('scroll', () => { moved = performance.now(); }, { passive: true });
  const io = new IntersectionObserver(es => { es.forEach(e => {
    const it = items[+e.target.dataset.i]; if (!it) return;
    if (e.isIntersecting) { if (!it.base || it.base.width < it.cv.clientWidth * devicePixelRatio * .7) want.add(it); const n = recent.indexOf(it); if (n >= 0) recent.splice(n, 1); recent.push(it);
      while (recent.length > 80) { const old = recent.shift(); old.cv.width = old.cv.height = 1; old.base = null; } } else { want.delete(it); soft.delete(it); }
  }); fill(); }, { root: list, rootMargin: '300px 0px' });
  function build() {
    io.disconnect(); want.clear(); soft.clear(); recent.length = 0; now_ = -1;
    items = pages.map((P, i) => {
      const el = document.createElement('button'), cv = document.createElement('canvas'), n = document.createElement('span');
      el.className = 'leaf'; el.dataset.i = i; el.setAttribute('aria-label', 'Page ' + (i + 1));
      cv.width = cv.height = 1; cv.style.aspectRatio = P.w + ' / ' + P.h; n.textContent = i + 1; el.append(cv, n);
      return { i, el, cv };
    });
    list.replaceChildren(...items.map(x => x.el)); items.forEach(x => io.observe(x.el)); marks(); sync();
  }
  function thumbFlags(x) {   // the flagged parts, drawn over the page's preview (the canvas fills the top of the leaf)
    const areas = areasNow().filter(a => a.p === x.i), sig = JSON.stringify(areas);
    if (x.flagSig === sig) return;
    x.flagSig = sig; x.flagBox?.remove();
    const box = x.flagBox = document.createElement('div'); box.className = 'thumbFlags'; box.style.aspectRatio = x.cv.style.aspectRatio;
    areas.forEach(({ r }) => { const m = document.createElement('i'); ['left', 'top', 'width', 'height'].forEach((k, n) => m.style[k] = r[n] * 100 + '%'); box.appendChild(m); });
    x.el.appendChild(box);
  }
  function marks() { items.forEach(x => { const m = !!ann[x.i]?.length; x.el.classList.toggle('marked', m); const f = flagsNow().includes(x.i); x.el.classList.toggle('flagged', f); x.el.hidden = (only === 1 && !m) || (only === 2 && !f); thumbFlags(x); }); }
  function sync() {
    frame = 0; if (!open || !items.length) return;
    const top = view.scrollTop - pagesEl.offsetTop;
    let i = 0, hi = pages.length - 1; while (i < hi) { const m = (i + hi) >> 1, e = pages[m].el; if (e.offsetTop + e.offsetHeight <= top + view.clientHeight / 3) i = m + 1; else hi = m; }
    const e = pages[i].el, a = Math.max(0, (top - e.offsetTop) / e.offsetHeight), z = Math.min(1, (top + view.clientHeight - e.offsetTop) / e.offsetHeight), it = items[i];
    if (now_ !== i) { items[now_]?.el.classList.remove('now'); now_ = i; it.el.classList.add('now'); it.el.append(band); if (!rail.matches(':hover') && !rail.classList.contains('full')) it.el.scrollIntoView({ block: 'nearest' }); }
    band.style.top = it.cv.offsetTop + a * it.cv.offsetHeight + 'px'; band.style.height = Math.max(0, z - a) * it.cv.offsetHeight + 'px';
  }
  const later = () => { if (!frame) frame = requestAnimationFrame(sync); };
  view.addEventListener('scroll', later, { passive: true });
  const full = on => { rail.classList.toggle('full', on); fullIcon(on); redraw(); };
  const fullIcon = on => { const b = rail.querySelector('#railFull'); b.title = on ? 'Close (Esc)' : 'See all pages full screen'; b.setAttribute('aria-label', b.title);
    b.innerHTML = on ? '← Back to PDF' : '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>'; };
  const redraw = () => { io.disconnect(); items.forEach(x => io.observe(x.el)); later(); };
  function go(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('.leaf'); if (!el) return;
    const P = pages[+el.dataset.i], r = el.firstChild.getBoundingClientRect(), f = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    view.scrollTop = pagesEl.offsetTop + P.el.offsetTop + f * P.el.offsetHeight - view.clientHeight / 2;
  }
  list.onpointerdown = e => { if (e.button === 0 && e.pointerType !== 'touch' && !rail.classList.contains('full') && e.target.closest('.leaf')) { list.setPointerCapture(e.pointerId); go(e); } };
  list.onpointermove = e => { if (list.hasPointerCapture(e.pointerId)) go(e); };
  list.onclick = e => {   // keyboard and touch; the mouse is handled on pointerdown
    const el = e.target.closest('.leaf'); if (!el) return; const f = rail.classList.contains('full');
    if (f || e.detail === 0 || e.pointerType === 'touch') view.scrollTop = pagesEl.offsetTop + pages[+el.dataset.i].el.offsetTop - 8;
    if (f) full(false);
  };
  rail.querySelector('#railHead').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.id === 'railFull') return full(!rail.classList.contains('full')); only = +b.dataset.f; [...rail.querySelectorAll('[data-f]')].forEach(x => x.classList.toggle('on', x === b)); marks(); };
  function show(on) {
    if (!on) full(false);
    open = on; wrap.classList.toggle('railOn', on); btn.classList.toggle('on', on);
    try { localStorage.setItem('rail', on ? '1' : '0'); } catch {}
    if (pdfDoc && fit) setScale(fitScale(), true);
    if (on && seen !== pages) { seen = pages; build(); } else later();
  }
  const size = rail.querySelector('#railSize'), grip = rail.querySelector('#railGrip');
  size.oninput = () => rail.style.setProperty('--leaf', size.value + 'px'); size.onchange = redraw;
  const width = w => wrap.style.setProperty('--railW', Math.max(180, Math.min(520, w)) + 'px');
  try { width(+localStorage.getItem('railW') || 176); } catch {}
  grip.onpointerdown = e => grip.setPointerCapture(e.pointerId);
  grip.onpointermove = e => { if (grip.hasPointerCapture(e.pointerId)) width(e.clientX - wrap.getBoundingClientRect().left); };
  grip.onlostpointercapture = () => { try { localStorage.setItem('railW', parseInt(wrap.style.getPropertyValue('--railW'))); } catch {} if (pdfDoc && fit) setScale(fitScale(), true); redraw(); };
  addEventListener('keydown', e => { if (e.key === 'Escape' && rail.classList.contains('full')) { e.stopImmediatePropagation(); full(false); } }, true);
  fullIcon(false);
  window.railMarks = () => { marks(); items.forEach(compose); later(); };
  btn.onclick = () => rail.classList.contains('full') ? full(false) : show(!open);
  // the all-pages view never lingers: using anything else, or going to the bookshelf, returns to the PDF first
  const leave = () => { if (rail.classList.contains('full')) full(false); };
  addEventListener('pointerdown', e => { if (!rail.contains(e.target) && !btn.contains(e.target) && !$('#ctx').contains(e.target)) leave(); }, true);
  new MutationObserver(() => { if (!$('#home').hidden) leave(); }).observe($('#home'), { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(leave).observe(pagesEl, { childList: true });
  addEventListener('keydown', e => { if (e.key === 'F4' && !e.altKey && !e.ctrlKey) { e.preventDefault(); show(!open); } });
  new MutationObserver(() => { if (open && seen !== pages) { seen = pages; build(); } }).observe(pagesEl, { childList: true });
  setInterval(() => { if (!open || document.hidden) return; marks(); items.forEach(x => { if (x.base && x.sig !== JSON.stringify(ann[x.i] || [])) compose(x); }); }, 1000);
  show(open);
}

/* ---------- right-click on empty space: shortcuts for wherever you are ---------- */
{
  const tap = sel => () => document.querySelector(sel)?.click();
  function quick(ev, list) {
    ev.preventDefault(); closeShelfPopups();
    const m = $('#ctx'); m.className = 'rich';
    m.replaceChildren(...list.map(x => {
      const b = document.createElement(x ? 'button' : 'div'); b.className = x ? 'item' : 'sep';
      if (x) { b.textContent = x[0]; b.disabled = x[1].length > 1 && /^[#\[]/.test(x[1]) && !!document.querySelector(x[1])?.disabled; b.onclick = e => {
        e.stopPropagation(); closeShelfPopups();   // stopped, or the "clicked outside" handler shuts the panel again at once
        if (x[1] === 'settings') { setAt = { x: ev.clientX, y: ev.clientY }; $('#glide').value = cfg.glide ?? 6; $('#set').hidden = false; placeSet(); }
        else if (x[1] === 'keys') showKeys(true);
        else tap(x[1])();
      }; }
      return b;
    }));
    m.hidden = false; m.style.transformOrigin = 'left top';
    m.style.left = Math.max(6, Math.min(innerWidth - m.offsetWidth - 6, ev.clientX)) + 'px';
    m.style.top = Math.max(6, Math.min(innerHeight - m.offsetHeight - 6, ev.clientY)) + 'px';
  }
  const PAGES = '[aria-label="Page previews"]';
  $('#home').addEventListener('contextmenu', ev => {
    if (ev.defaultPrevented || ev.target.closest('.card,.cont,button,input,select,textarea')) return;
    quick(ev, [['Open a PDF…', '#open'], ['Select books', '#shelfSelect'], ['New collection', '#sbAddTag'], null,
      ['Large covers', '[data-v="grid"]'], ['Compact grid', '[data-v="compact"]'], ['List', '[data-v="list"]'], null, ['Keyboard shortcuts', 'keys'], ['Settings', 'settings']]);
  });
  view.addEventListener('contextmenu', ev => {
    if (ev.target !== view && ev.target !== pagesEl) return;
    quick(ev, [['Fit to width', '#zfit'], ['Page previews', PAGES], null, ['Open a PDF…', '#open'], ['Library', '#homeBtn'], null, ['Print', '#print'], ['Save', '#save'], ['Keyboard shortcuts', 'keys'], ['Settings', 'settings']]);
  });
  $('#rail').addEventListener('contextmenu', ev => quick(ev, [['All pages', '#rail [data-f="0"]'], ['Marked pages only', '#rail [data-f="1"]'], null, ['Full screen on / off', '#railFull'], ['Hide page previews', PAGES]]));
  addEventListener('pointerdown', ev => { if (!ev.target.closest('#ctx')) $('#ctx').hidden = true; }, true);
}

/* ---------- momentum scrolling: keep scrolling to build speed, let go and it coasts to a stop ---------- */
{
  const slider = $('#glide'), level = () => Math.max(0, Math.min(10, +(cfg.glide ?? 6)));
  slider.oninput = () => { cfg.glide = +slider.value; saveCfg(); };
  ['#gear', '#sbGear'].forEach(q => $(q).addEventListener('click', () => { slider.value = level(); }));
  addEventListener('keydown', e => { if (e.ctrlKey && e.key === ',') slider.value = level(); });
  slider.value = level();
  function momentum(el) {
    let vx = 0, vy = 0, x = 0, y = 0, raf = 0, t = 0, lastEv = 0, boost = 1, tau = 300;
    const stop = () => { cancelAnimationFrame(raf); raf = 0; vx = vy = 0; boost = 1; };
    function frame(now) {
      // something else moved us (page jump, zoom, scrollbar): let go
      if (Math.abs(el.scrollTop - y) > 2 || Math.abs(el.scrollLeft - x) > 2) return stop();
      const dt = Math.max(0, Math.min(48, now - t)); t = now;
      const keep = Math.exp(-dt / tau), travel = tau * (1 - keep);
      const nx = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, x + vx * travel)), ny = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, y + vy * travel));
      if (nx === x && vx && Math.abs(vx * travel) > .5) vx = 0;   // hit an edge
      if (ny === y && vy && Math.abs(vy * travel) > .5) vy = 0;
      x = nx; y = ny; vx *= keep; vy *= keep;
      el.scrollTo(x, y);
      // the browser may round to device pixels: stay within the 2px tolerance above
      if (Math.abs(vx) + Math.abs(vy) > .015) raf = requestAnimationFrame(frame); else stop();
    }
    el.addEventListener('wheel', e => {
      const g = level();
      if (!g || e.ctrlKey || e.deltaMode === 2 || e.target.closest('textarea,select,input[type=range]')) return stop();
      e.preventDefault();
      const unit = e.deltaMode ? 33 : 1;
      let dx = e.deltaX * unit, dy = e.deltaY * unit;
      if (e.shiftKey && !dx) { dx = dy; dy = 0; }
      const notch = Math.abs(dx || dy) >= 50, now = performance.now();
      if (dy * vy < 0 || dx * vx < 0) stop();   // turning round answers at once
      boost = notch && now - lastEv < 180 ? Math.min(4, boost + .18) : 1;
      lastEv = now;
      tau = notch ? 80 + g * 50 : 40 + g * 18;   // touchpads already send their own tail, so they coast less
      if (!raf) { x = el.scrollLeft; y = el.scrollTop; t = now; raf = requestAnimationFrame(frame); }
      vx += dx * boost / tau; vy += dy * boost / tau;
    }, { passive: false });
    el.addEventListener('pointerdown', stop, true);
    addEventListener('keydown', stop, true);
  }
  [view, $('#railList'), $('#shelfScroll')].forEach(momentum);
}

/* ---------- hide my marks, review flags, side by side ---------- */
// Whole-page flags are page numbers in cfg.flags; flags on a part of a page are {p, r:[x,y,w,h]} (fractions of the page) in cfg.flagAreas.
function areasNow() { return cfg.flagAreas?.[docId] || []; }
function flagsNow() { return [...new Set([...(cfg.flags?.[docId] || []), ...areasNow().map(a => a.p)])]; }
{
  const make = (title, path) => { const b = document.createElement('button'); b.className = 'b'; b.title = title; b.setAttribute('aria-label', title);
    b.innerHTML = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`; return b; };
  const hide = make('Hide my marks', 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6');
  const flag = make('Flag for review (F): drag over a part, or click to flag the whole page', 'M5 21V4h12l-2 4 2 4H5');
  document.querySelector('[aria-label="Page previews"]').after(hide, flag);
  const repaint = () => { pages.forEach(P => drawInk(P)); window.railMarks?.(); };
  const veil = on => { veiled = on ? new WeakSet(Object.values(ann).flat().filter(Boolean)) : null; hide.classList.toggle('on', on); hide.title = on ? 'Show my marks' : 'Hide my marks'; repaint(); };
  hide.onclick = () => { if (!pdfDoc) return; veil(!veiled); status(veiled ? 'Your earlier marks are hidden' : 'Marks are back', 'ok'); };
  new MutationObserver(() => veiled && veil(false)).observe(pagesEl, { childList: true });
  let flagging = false, toolThen = null, painted = '', firstPage = null;
  const paintFlags = () => {
    const whole = cfg.flags?.[docId] || [], areas = areasNow(), sig = JSON.stringify([docId, whole, areas]);
    if (sig === painted && firstPage === pages[0]?.el) return;
    painted = sig; firstPage = pages[0]?.el;
    pagesEl.querySelectorAll('.flagMark').forEach(n => n.remove());
    const add = (p, cls, r) => {
      const d = document.createElement('div'); d.className = 'flagMark ' + cls; if (r) ['left', 'top', 'width', 'height'].forEach((k, n) => d.style[k] = r[n] * 100 + '%');
      if (cls === 'whole') d.textContent = '⚑ Flagged'; pages[p]?.el.appendChild(d);
    };
    whole.forEach(p => add(p, 'whole'));
    areas.forEach(a => add(a.p, 'area', a.r));
  };
  window.paintFlags = paintFlags;
  // What a right-click at (x, y) on page p can remove: the newest box there, else the page's own flag.
  window.flagAt = (p, x, y) => {
    const areas = areasNow(), whole = cfg.flags?.[docId] || [], done = `Flag removed from page ${p + 1}`;
    const a = areas.findLast(n => n.p === p && x >= n.r[0] && x <= n.r[0] + n.r[2] && y >= n.r[1] && y <= n.r[1] + n.r[3]);
    if (a) return () => save(p, 'flagAreas', areas.filter(n => n !== a), done);
    return whole.includes(p) ? () => save(p, 'flags', whole.filter(n => n !== p), done) : null;
  };
  const save = (i, key, list, msg) => { hist.push({ op: 'flag', i, key, prev: cfg[key]?.[docId] || [] }); updateUndo(); cfg[key] = { ...cfg[key], [docId]: list }; saveCfg(); paintFlags(); window.railMarks?.(); status(msg, 'ok'); };
  const setFlagging = on => {
    flagging = on && !!pdfDoc; toolThen = tool;
    flag.classList.toggle('on', flagging); document.body.classList.toggle('flagging', flagging);
    if (flagging) status('Drag or click to flag. Esc ends', 'ok');
  };
  view.addEventListener('pointerdown', e => {
    const el = flagging && !e.button && e.target.closest('.page'); if (!el) return;
    e.preventDefault(); e.stopPropagation();
    const i = +el.dataset.i, box = el.getBoundingClientRect(), doc = docId;
    const at = ev => [Math.min(1, Math.max(0, (ev.clientX - box.left) / box.width)), Math.min(1, Math.max(0, (ev.clientY - box.top) / box.height))];
    const from = at(e), band = document.createElement('div'); band.className = 'flagMark area'; el.appendChild(band);
    const rect = ev => { const to = at(ev); return [Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1])]; };
    const dragged = ev => Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 6;
    const move = ev => { if (ev.pointerId === e.pointerId) ['left', 'top', 'width', 'height'].forEach((k, n) => band.style[k] = rect(ev)[n] * 100 + '%'); };
    const end = ev => {
      if (ev.pointerId !== e.pointerId) return;
      removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
      band.remove();
      if (ev.type === 'pointercancel' || doc !== docId) return;
      const areas = areasNow();
      if (dragged(ev)) return save(i, 'flagAreas', [...areas, { p: i, r: rect(ev) }], `Flagged part of page ${i + 1}`);
      const whole = cfg.flags?.[docId] || [];
      if (!whole.includes(i)) save(i, 'flags', [...whole, i], `Page ${i + 1} flagged for review`);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  }, true);
  flag.onclick = () => setFlagging(!flagging);
  setInterval(() => { if (flagging && (tool !== toolThen || !pdfDoc)) setFlagging(false); paintFlags(); }, 300);
  $('#tools').addEventListener('click', () => flagging && setFlagging(false));
  addEventListener('keydown', e => {
    if (homeOpen || e.ctrlKey || e.altKey || e.metaKey || e.target.closest('input,textarea,select,[contenteditable]')) return;
    if (e.code === 'KeyF') setFlagging(!flagging);
    else if (e.code === 'Escape' && flagging) { e.stopPropagation(); setFlagging(false); }
  }, true);
  if (window.tabbar?.onPane) {
    // This page just needs to know whether it is currently one of several panes (it then hands its toolbar to the shared one) and whether it is the pane that has it.
    let pane = { ids: [] };
    const paint = () => { const b = document.body; b.classList.add('split'); b.classList.toggle('multi', !!pane.multi); b.classList.toggle('activePane', !!pane.active); };   // zoomed under its shelf the page is still one of several panes: its own toolbar must not appear when the shelf leaves and then vanish when the pane shrinks back
    tabbar.onPane(p => { pane = p; paint(); });
  }
}
