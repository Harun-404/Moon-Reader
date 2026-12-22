'use strict';
// Everything persisted under <appData>/PDFViewer (the same folder the PowerShell version used, so an existing
// library, settings, recovery copies and revision records carry over untouched).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { idOf, sleep, Mutex } = require('./util');
const { swapFile } = require('./files');

function createStore(appData) {
  const p = {
    appData,
    lib: path.join(appData, 'library.json'),
    thumbs: path.join(appData, 'thumbs'),
    revisions: path.join(appData, 'revisions'),
    recovery: path.join(appData, 'recovery'),
    dropped: path.join(appData, 'dropped'),
    settings: path.join(appData, 'settings.json'),
    guide: path.join(appData, 'guide-dismissed.json'),
    reading: path.join(appData, 'reading.json'),
    defcache: path.join(appData, 'defcache.json'),
    logs: path.join(appData, 'logs'),
  };
  const libMutex = new Mutex();

  async function atomicWrite(dest, data) {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try { await fsp.writeFile(tmp, data); await swapFile(tmp, dest); }
    finally { try { if (fs.existsSync(tmp)) await fsp.unlink(tmp); } catch {} }
  }

  // ---- saved revisions (detect a PDF changed by another program) ----
  async function getSavedRevision(file, log) {
    try {
      const v = (await fsp.readFile(path.join(p.revisions, idOf(file) + '.sha256'), 'utf8')).trim().toLowerCase();
      return /^[0-9a-f]{64}$/.test(v) ? v : null;
    } catch (e) { if (e.code !== 'ENOENT' && log) log(`Could not read a saved PDF revision record: ${e.message}`, 'WARN'); return null; }
  }
  async function setSavedRevision(file, rev, log) {
    try { await atomicWrite(path.join(p.revisions, idOf(file) + '.sha256'), rev); }
    catch (e) { if (log) log(`Could not persist the saved PDF revision: ${e.message}`, 'WARN'); }
  }

  // ---- library ----
  // readLib() -> { ok, items }. ok=false means the file exists but could not be read: callers must NOT write it back.
  async function readLib() {
    let txt = null;
    if (!fs.existsSync(p.lib)) return { ok: true, items: [] };
    for (let a = 0; a < 5 && txt === null; a++) {
      try { txt = await fsp.readFile(p.lib, 'utf8'); } catch { await sleep(80 * (a + 1)); }
    }
    if (txt === null) return { ok: false, items: [] };
    try {
      const j = JSON.parse(txt.replace(/^﻿/, ''));
      return { ok: true, items: (Array.isArray(j.items) ? j.items : []).filter((e) => e && e.path) };
    } catch {
      try { await fsp.copyFile(p.lib, p.lib + '.corrupt'); } catch {}   // unparsable: keep a copy, carry on with an empty list
      return { ok: true, items: [] };
    }
  }
  // Windows (antivirus, OneDrive, the search indexer, a second window) can hold library.json for a moment and make the swap fail once: retry before giving up
  async function writeLib(items) {
    const data = JSON.stringify({ items });
    let last;
    for (let a = 0; a < 5; a++) {
      try { return await atomicWrite(p.lib, data); } catch (e) { last = e; await sleep(60 * (a + 1)); }
    }
    throw last;
  }

  function addRecent(file) {
    if (!file) return Promise.resolve();
    return libMutex.run(async () => {
      const { ok, items } = await readLib(); if (!ok) return;
      const id = idOf(file), now = Date.now(), name = path.basename(file);
      const e = items.find((x) => x.id === id);
      if (e) { e.opened = now; e.count = (e.count | 0) + 1; e.path = file; e.name = name; if (e.status === 'toread') e.status = 'reading'; }   // opening a "to read" book starts it
      else {
        let guest = false; try { guest = JSON.parse(await fsp.readFile(p.settings, 'utf8')).trackNew === false; } catch {}
        items.push({ id, path: file, name, opened: now, added: now, count: 1, tags: [], guest });
      }
      await writeLib(items);
    }).catch(() => {});
  }
  // Disk checks for the shelf are asynchronous and run in small parallel batches. They used to be statSync calls (two per book) made on Electron's main
  // thread every time the shelf was listed: a big library, or one book on a slow / disconnected drive, froze the whole app while they ran.
  const statOf = (f) => fsp.stat(f).catch(() => null);
  async function mapLimit(arr, n, fn) {
    const out = new Array(arr.length); let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, arr.length) }, async () => { while (i < arr.length) { const k = i++; out[k] = await fn(arr[k]); } }));
    return out;
  }
  async function libJson(curPath) {
    const { items } = await readLib();
    return mapLimit(items, 24, async (e) => {
      const [ts, st] = await Promise.all([statOf(path.join(p.thumbs, e.id + '.jpg')), statOf(e.path)]);
      const tv = ts ? Math.floor(ts.mtimeMs) : 0, exists = !!(st && st.isFile()), size = exists ? st.size : 0;
      return { id: String(e.id), name: String(e.name), dir: path.basename(path.dirname(e.path)), opened: +e.opened || 0, added: +e.added || +e.opened || 0, count: e.count | 0, exists, size, tv, cur: !!(curPath && e.path === curPath),
        page: e.page | 0, pages: e.pages | 0, order: Number.isFinite(e.order) ? e.order : null, tags: cleanTags(e.tags), status: cleanStatus(e.status), guest: !!e.guest };
    });
  }
  async function findLibPath(id) { const { items } = await readLib(); const e = items.find((x) => String(x.id) === id); return e ? String(e.path) : null; }
  // forget: returns false when the library could not be read or written ("library busy")
  function forget(id) {
    return libMutex.run(async () => {
      const { ok, items } = await readLib(); if (!ok) return false;
      const keep = [];
      for (const e of items) {
        if (String(e.id) !== id) { keep.push(e); continue; }
        try { await fsp.rm(path.join(p.thumbs, e.id + '.jpg'), { force: true }); } catch {}
      }
      await writeLib(keep); return true;
    }).catch(() => false);
  }
  // ---- shelf extras: reading progress, collections (tags), manual order, bulk remove, locate ----
  const cleanTags = (t) => Array.isArray(t) ? [...new Set(t.map((x) => String(x).trim().slice(0, 24)).filter(Boolean))].slice(0, 8) : [];
  const cleanStatus = (s) => (s === 'toread' || s === 'reading' || s === 'done') ? s : '';   // reading status: none / to read / reading / finished
  const setStatus = (ids, status) => patchLib((items) => { const set = new Set(ids.map(String)), v = cleanStatus(status); for (const e of items) if (set.has(String(e.id))) { if (v) e.status = v; else delete e.status; } });
  const setGuest = (ids, on) => patchLib((items) => { const set = new Set(ids.map(String)); for (const e of items) if (set.has(String(e.id))) e.guest = !!on; });
  async function isGuest(id) { const { items } = await readLib(); return !!items.find((x) => String(x.id) === id)?.guest; }
  const dropThumb = (id) => fsp.rm(path.join(p.thumbs, id + '.jpg'), { force: true }).catch(() => {});
  function patchLib(fn) {   // run fn(items) under the library lock; fn may return a replacement list
    return libMutex.run(async () => {
      const { ok, items } = await readLib(); if (!ok) return false;
      const out = (await fn(items)) || items; await writeLib(out); return true;
    }).catch(() => false);
  }
  const setProgress = (id, page, pages) => patchLib((items) => { const e = items.find((x) => String(x.id) === id); if (e) { e.page = Math.max(1, page | 0); e.pages = Math.max(0, pages | 0); } });
  async function getProgress(id) { const { items } = await readLib(); const e = items.find((x) => String(x.id) === id); return e ? { page: e.page | 0, pages: e.pages | 0 } : { page: 0, pages: 0 }; }
  const setTags = (ids, add, remove) => patchLib((items) => {
    const set = new Set(ids.map(String)), a = cleanTags(add), r = new Set(cleanTags(remove));
    for (const e of items) if (set.has(String(e.id))) e.tags = cleanTags([...cleanTags(e.tags).filter((t) => !r.has(t)), ...a]);
  });
  const setOrder = (ids) => patchLib((items) => { const pos = new Map(ids.map((id, i) => [String(id), i])); for (const e of items) if (pos.has(String(e.id))) e.order = pos.get(String(e.id)); });
  const forgetMany = (ids) => patchLib(async (items) => {
    const set = new Set(ids.map(String)), keep = [];
    for (const e of items) { if (set.has(String(e.id))) await dropThumb(e.id); else keep.push(e); }
    return keep;
  });
  const forgetMissing = () => patchLib(async (items) => {
    const keep = [], okAll = await mapLimit(items, 24, async (e) => { const st = await statOf(e.path); return !!(st && st.isFile()); });
    for (let i = 0; i < items.length; i++) { if (okAll[i]) keep.push(items[i]); else await dropThumb(items[i].id); }
    return keep;
  });
  const relocate = (id, file) => patchLib(async (items) => {   // the file moved: keep the entry (tags, stars, progress...) under its new path / id
    const e = items.find((x) => String(x.id) === id); if (!e) return;
    const nid = idOf(file), dup = items.find((x) => String(x.id) === nid && x !== e);
    if (dup) { await dropThumb(e.id); return items.filter((x) => x !== e); }
    try { await fsp.rename(path.join(p.thumbs, e.id + '.jpg'), path.join(p.thumbs, nid + '.jpg')); } catch {}
    e.id = nid; e.path = file; e.name = path.basename(file);
  });
  const clearLibrary = async () => {
    await libMutex.run(() => fsp.rm(p.lib, { force: true })).catch(() => {});
    await fsp.rm(p.thumbs, { recursive: true, force: true }).catch(() => {});
  };


  // ---- reading log (widgets: heatmap / weekly goal / streak): { days: { 'YYYY-MM-DD': pages }, seen: { day, docs: { id: [pages] } } } ----
  // `seen` only remembers which pages were already auto-counted TODAY, so re-reading a page on the same day is not counted twice.
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  function cleanReading(j) {
    const days = {}, src = j && typeof j.days === 'object' && j.days ? j.days : {};
    for (const [k, v] of Object.entries(src).slice(0, 20000)) {
      const n = Math.round(Number(v));
      if (DAY_RE.test(k) && Number.isFinite(n) && n > 0) days[k] = Math.min(n, 100000);
    }
    let seen = { day: '', docs: {} };
    if (j && j.seen && DAY_RE.test(String(j.seen.day)) && j.seen.docs && typeof j.seen.docs === 'object') {
      seen.day = j.seen.day;
      for (const [id, arr] of Object.entries(j.seen.docs).slice(0, 500)) {
        if (/^[0-9a-f]{8,64}$/i.test(id) && Array.isArray(arr)) seen.docs[id] = [...new Set(arr.map((x) => x | 0).filter((x) => x > 0))].slice(0, 20000);
      }
    }
    return { days, seen };
  }
  async function readReading() {
    let text;
    // Only a missing file means "no history". Any other read error is thrown, so nothing gets saved over the real log.
    for (let tries = 0; ; tries++) {
      try { text = await fsp.readFile(p.reading, 'utf8'); break; }
      catch (e) {
        if (e.code === 'ENOENT') return cleanReading(null);
        if (tries >= 3) throw e;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    try { return cleanReading(JSON.parse(text.replace(/^\uFEFF/, ''))); }
    catch {   // damaged: keep it aside for recovery before starting a new one
      await fsp.rename(p.reading, `${p.reading}.damaged-${Date.now()}`);
      return cleanReading(null);
    }
  }
  const readingMutex = new Mutex();
  // Every change is a small operation applied under one lock to what is on disk, so several tabs/windows never overwrite each other's pages.
  //   { add: { day, id, page } }  auto-count one page, once per book+page per day      { set: { day, pages } }  manual entry (0 clears the day)
  //   { inc: { day, pages } }     manual "+N pages"                                    { clear: true }          forget the whole log
  const dayOk = (d) => typeof d === 'string' && DAY_RE.test(d);
  function applyReadingOp(log, op) {
    const o = op || {};
    if (o.clear) return { days: {}, seen: { day: '', docs: {} } };
    if (o.add && dayOk(o.add.day) && /^[0-9a-f]{8,64}$/i.test(String(o.add.id)) && (o.add.page | 0) > 0) {
      const { day, id } = o.add, page = o.add.page | 0;
      if (log.seen.day !== day) log.seen = { day, docs: {} };
      const list = log.seen.docs[id] || (log.seen.docs[id] = []);
      if (!list.includes(page) && list.length < 20000) { list.push(page); log.days[day] = Math.min(100000, (log.days[day] | 0) + 1); }
    } else if (o.set && dayOk(o.set.day)) {
      const n = Math.max(0, Math.min(100000, Math.round(Number(o.set.pages)) || 0));
      if (n) log.days[o.set.day] = n; else delete log.days[o.set.day];
    } else if (o.inc && dayOk(o.inc.day)) {
      const n = Math.round(Number(o.inc.pages)) || 0;
      const v = Math.max(0, Math.min(100000, (log.days[o.inc.day] | 0) + n));
      if (v) log.days[o.inc.day] = v; else delete log.days[o.inc.day];
    }
    return log;
  }
  const readingOp = (op) => readingMutex.run(async () => {
    const log = applyReadingOp(await readReading(), op);
    if (op && (op.add || op.set || op.inc || op.clear)) await atomicWrite(p.reading, JSON.stringify(cleanReading(log)));
    return cleanReading(log);
  });

  // ---- small files ----
  const readSettings = async () => { try { return await fsp.readFile(p.settings); } catch { return null; } };
  async function readSettingsObject() { try { const b = await readSettings(); return b ? JSON.parse(b.toString('utf8').replace(/^﻿/, '')) : null; } catch { return null; } }
  const writeSettings = (buf) => atomicWrite(p.settings, buf);
  // Merge only the changed keys, one at a time, so a tab with older values cannot undo another tab's changes.
  const settingsMutex = new Mutex();
  const patchSettings = (patch) => settingsMutex.run(async () => {
    let txt = '{}', base = {};
    try { txt = await fsp.readFile(p.settings, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    try { base = JSON.parse(txt.replace(/^\uFEFF/, '')); } catch {}
    await writeSettings(JSON.stringify({ ...base, ...patch }));
  });
  const guideDismissed = () => fs.existsSync(p.guide);
  const dismissGuide = () => atomicWrite(p.guide, '{"dismissed":true}');

  async function clearAll(keepNames = []) {
    // everything except the folders in `keepNames` (Chromium's own profile, which the running window is using)
    let names = []; try { names = await fsp.readdir(appData); } catch {}
    for (const n of names) if (!keepNames.includes(n)) await fsp.rm(path.join(appData, n), { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(appData, { recursive: true });
  }

  return { paths: p, readReading, readingOp, cleanReading, setProgress, getProgress, setTags, setStatus, setGuest, isGuest, setOrder, forgetMany, forgetMissing, relocate, getSavedRevision, setSavedRevision, readLib, addRecent, libJson, findLibPath, forget, clearLibrary, readSettings, readSettingsObject, writeSettings, patchSettings, guideDismissed, dismissGuide, clearAll, atomicWrite };
}

module.exports = { createStore };
