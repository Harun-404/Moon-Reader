'use strict';
// Local API + static file server for the page. Same HTTP contract as server.ps1, so www/index.html barely changes.
// Binds 127.0.0.1 on a random port; every /api call needs the per-window token; the Host header is checked so a
// web page in some other browser cannot reach it through DNS rebinding.
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { idOf } = require('./util');
const { hashBytes, writeSafeFile, tryWriteIfRevision, tryAppendIfRevision } = require('./files');
const { DocSession } = require('./session');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
const CSP = "default-src 'self' data: blob:; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'";
const MAX_PDF = 1024 * 1024 * 1024;   // refuse request bodies over 1 GB
const MAX_SMALL = 32 * 1024 * 1024;   // settings (wallpaper data URL) and thumbnails stay far below this

function createServer({ store, logger, dict, wwwRoot, version, hooks }) {
  const { log, dbg } = logger;
  const sessions = new Map();     // token -> DocSession
  const locks = new Map();        // document id -> DocSession holding it
  let port = 0, server = null;

  const rootResolved = path.resolve(wwwRoot) + path.sep;
  const isFileAt = async (f) => { try { return (await fsp.stat(f)).isFile(); } catch { return false; } };   // never block the main thread on a slow or disconnected drive

  function newSession(win) {
    const token = crypto.randomBytes(16).toString('hex');
    const s = new DocSession({ store, log, locks }); s.token = token; s.win = win || null;
    sessions.set(token, s); return s;
  }
  function dropSession(s) { s.dispose(); sessions.delete(s.token); }
  function sessionHolding(file) { const h = locks.get(idOf(file)); return h || null; }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('request too large'), { code: 413 })); req.destroy(); return; } chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }
  function send(res, code, type, body, headers) {
    const b = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    res.writeHead(code, { 'Content-Type': type, 'Content-Length': b.length, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store', ...(headers || {}) });
    res.end(b);
  }
  const text = (res, s, code = 200, headers) => send(res, code, 'text/plain; charset=utf-8', s, headers);
  const json = (res, o, code = 200) => send(res, code, 'application/json', JSON.stringify(o));

  const isPdfHead = (b) => b.length >= 4 && b.toString('latin1', 0, 4) === '%PDF';

  // ---- /api handlers: (ctx) where ctx = { req, res, q (URLSearchParams), s (session), method } ----
  const api = {
    async '/api/ping'({ res }) { text(res, 'ok'); },
    async '/api/current'({ res, s }) { json(res, { name: s.cur ? path.basename(s.cur) : null, id: s.id, readOnly: !!s.cur && !s.hasLock, ...(s.id ? await store.getProgress(s.id) : {}) }); },

    async '/api/file'({ res, s, q }) {
      const fid = q.get('id') || '';
      if (!s.cur) return text(res, 'no file', 404);
      if (fid && fid !== s.id) return text(res, 'document changed', 409);
      const bytes = await fsp.readFile(s.cur);
      let revision, external;
      if (s.stampUnchanged()) { revision = s.curRevision; external = s.curExternalChanged; }   // don't hash a file of hundreds of MB twice
      else {
        revision = hashBytes(bytes);
        const saved = await store.getSavedRevision(s.cur, log);
        external = !!(saved && saved !== revision);
        s.curRevision = revision; s.curExternalChanged = external; s.setStamp();
      }
      send(res, 200, 'application/pdf', bytes, { 'X-MoonReader-Revision': revision, 'X-MoonReader-External-Change': external ? '1' : '0' });
    },

    async '/api/pick'({ res, s }) {
      const file = hooks.pickFile ? await hooks.pickFile(s) : null;
      let changed = false;
      if (file && !(hooks.routeOpen && hooks.routeOpen(s, file))) { await s.setCurrent(file); changed = true; await store.addRecent(s.cur); }
      json(res, { name: s.cur ? path.basename(s.cur) : null, changed });
    },

    async '/api/save'({ req, res, s, q }) {
      const body = await readBody(req, MAX_PDF);
      const isAppend = q.get('mode') === 'append';
      const submitted = String(req.headers['x-moonreader-revision'] || '');
      const expectedLength = Number.parseInt(String(req.headers['x-moonreader-base-length'] || ''), 10);
      s.updateLock();
      if (!s.cur) return text(res, 'no file open', 400);
      if ((q.get('id') || '') !== s.id) return text(res, 'document changed - save refused', 409);
      if (!s.hasLock) return text(res, 'This PDF is already open for editing in another Moon Reader window - save refused', 409);
      if (!/^[0-9a-fA-F]{64}$/.test(submitted)) return text(res, 'missing or invalid document revision - save refused', 428);
      if (isAppend && !(Number.isFinite(expectedLength) && expectedLength >= 8)) return text(res, 'missing or invalid base length - save refused', 428);
      if (isAppend && (body.length < 16 || !/startxref[\s\r\n]+\d+[\s\r\n]+%%EOF/.test(body.toString('latin1', Math.max(0, body.length - 128))))) return text(res, 'invalid incremental PDF update', 400);
      if (!isAppend && (body.length < 8 || !isPdfHead(body))) return text(res, 'not a PDF', 400);
      const rev = submitted.toLowerCase();
      try {
        // Compare the current bytes with the snapshot the page loaded. Never replace an externally modified file:
        // keep Moon Reader's edits in a separate recovery PDF instead.
        const target = s.curConflictPath || s.cur;
        if (isAppend) {
          const r = await tryAppendIfRevision(body, target, rev, expectedLength);
          if (r.status === 'conflict') return text(res, 'external-change-need-full', 409, { 'X-MoonReader-Need-Full': '1' });
          s.curRevision = r.revision; s.curStamp = null;
          const h = { 'X-MoonReader-Revision': r.revision };
          if (s.curConflictPath) { h['X-MoonReader-Recovery'] = '1'; log('Appended incremental update to the active recovery copy.'); }
          else await store.setSavedRevision(s.cur, r.revision, log);
          return text(res, 'ok', 200, h);
        }
        const replaced = await tryWriteIfRevision(body, target, rev, log);
        if (!replaced) {
          await fsp.mkdir(store.paths.recovery, { recursive: true });
          const stem = path.basename(s.cur, path.extname(s.cur));
          const stamp = new Date().toISOString().replace(/[-:T]/g, '').replace(/\.(\d{3})Z$/, '-$1').replace(/^(\d{8})/, '$1-');   // yyyyMMdd-HHmmss-fff
          const name = `${stem}.moon-reader-recovery-${stamp}-${process.pid}.pdf`;
          const rp = path.join(store.paths.recovery, name);
          await writeSafeFile(body, rp);
          s.curConflictPath = rp; const nr = hashBytes(body); s.curRevision = nr; s.curStamp = null;
          log(`External file change detected; saved the current Moon Reader work to recovery copy ${name}.`, 'WARN');
          return text(res, 'External changes detected. Moon Reader saved your edits to a recovery copy; the original PDF was not overwritten.', 200, { 'X-MoonReader-Revision': nr, 'X-MoonReader-Recovery': '1' });
        }
        const nr = hashBytes(body); s.curRevision = nr; s.curStamp = null;
        const h = { 'X-MoonReader-Revision': nr };
        if (s.curConflictPath) { h['X-MoonReader-Recovery'] = '1'; log('Updated the active recovery copy.'); }
        else await store.setSavedRevision(s.cur, nr, log);
        return text(res, 'ok', 200, h);
      } catch (e) {
        log(`PDF save failed: ${e.message}`, 'ERROR');
        return text(res, `Could not write the file: ${e.message}`, 500);
      }
    },

    async '/api/library'({ res, s }) { send(res, 200, 'application/json', JSON.stringify(await store.libJson(s.shelfFor ? s.shelfFor.cur : s.cur))); },   // the Library view (side by side) shows the PDF of the pane it was opened from as the one that is open

    async '/api/open'({ res, s, q }) {   // open a PDF from the shelf (by id: the page never sends file paths)
      const hit = await store.findLibPath(q.get('id') || '');
      const isFile = !!hit && await isFileAt(hit);
      if (!isFile) return json(res, { error: 'missing' }, 404);
      if (q.get('quiet') !== '1' && hooks.routeOpen) { const rr = hooks.routeOpen(s, hit, Math.max(0, Math.min(1500, Number(q.get('wait')) || 0))); if (rr) return json(res, { routed: true, hold: rr === 'hold' }); }
      await s.setCurrent(hit);
      if (q.get('quiet') !== '1') await store.addRecent(hit);   // quiet=1: the page is only re-pointing the server at the document it still shows
      json(res, { name: path.basename(hit), id: idOf(hit) });
    },

    async '/api/progress'({ res, q }) { (await store.setProgress(q.get('id') || '', +q.get('page') || 1, +q.get('pages') || 0)) ? text(res, 'ok') : text(res, 'library busy', 503); },
    async '/api/tags'({ req, res }) { const b = JSON.parse((await readBody(req, MAX_SMALL)).toString('utf8') || '{}'); (await store.setTags(Array.isArray(b.ids) ? b.ids : [], b.add || [], b.remove || [])) ? text(res, 'ok') : text(res, 'library busy', 503); },
    async '/api/status'({ req, res }) { const b = JSON.parse((await readBody(req, MAX_SMALL)).toString('utf8') || '{}'); (await store.setStatus(Array.isArray(b.ids) ? b.ids : [], b.status)) ? text(res, 'ok') : text(res, 'library busy', 503); },
    async '/api/guest'({ res, q }) {
      const id = q.get('id') || '', v = q.get('v');
      if (v !== null && !(await store.setGuest([id], v === '1'))) return text(res, 'library busy', 503);
      json(res, { guest: await store.isGuest(id) });
    },
    async '/api/order'({ req, res }) { const b = JSON.parse((await readBody(req, MAX_SMALL)).toString('utf8') || '{}'); (await store.setOrder(Array.isArray(b.ids) ? b.ids : [])) ? text(res, 'ok') : text(res, 'library busy', 503); },
    async '/api/forget-many'({ req, res }) { const b = JSON.parse((await readBody(req, MAX_SMALL)).toString('utf8') || '{}'); (await store.forgetMany(Array.isArray(b.ids) ? b.ids : [])) ? text(res, 'ok') : text(res, 'library busy', 503); },
    async '/api/forget-missing'({ res }) { (await store.forgetMissing()) ? text(res, 'ok') : text(res, 'library busy', 503); },
    async '/api/path'({ res, q }) { const f = await store.findLibPath(q.get('id') || ''); f ? text(res, f) : text(res, 'none', 404); },
    async '/api/reveal'({ res, q }) { const f = await store.findLibPath(q.get('id') || ''); if (!f) return text(res, 'none', 404); hooks.showItem && hooks.showItem(f); text(res, 'ok'); },
    async '/api/relocate'({ res, s, q }) {   // "Locate...": pick where a missing PDF went
      const id = q.get('id') || '', file = hooks.pickFile ? await hooks.pickFile(s) : null;
      const ok = !!file && /\.pdf$/i.test(file) && await isFileAt(file);
      if (!ok) return json(res, { changed: false });
      json(res, { changed: await store.relocate(id, file), name: path.basename(file) });
    },
    async '/api/forget'({ res, q }) { (await store.forget(q.get('id') || '')) ? text(res, 'ok') : text(res, 'library busy', 503); },

    async '/api/thumb'({ req, res, s, q, method }) {
      const id = (q.get('id') || '').replace(/[^0-9a-f]/g, '');
      const tf = path.join(store.paths.thumbs, id + '.jpg');
      if (method === 'POST') {   // cover picture of the PDF that is open right now
        const b = await readBody(req, MAX_SMALL);
        if (!s.cur || q.get('id') !== s.id || b.length < 100 || b.length > 800000 || b[0] !== 0xff || b[1] !== 0xd8) return text(res, 'rejected', 400);
        await fsp.mkdir(store.paths.thumbs, { recursive: true }); await fsp.writeFile(tf, b); return text(res, 'ok');
      }
      try { send(res, 200, 'image/jpeg', await fsp.readFile(tf)); } catch { text(res, 'none', 404); }
    },

    // A PDF was dropped on the window. The preload script reads the file's real path from the OS drop (the page itself
    // only ever sees name/size), so edits are saved back to the original. Without a path: fall back to /api/drop.
    async '/api/locate'({ res, s, q }) {
      const p = q.get('path');
      const ok = !!p && path.isAbsolute(p) && /\.pdf$/i.test(p) && await isFileAt(p);
      if (!ok) return text(res, '{}');
      const head = Buffer.alloc(1024); const fd = fs.openSync(p, 'r'); let n = 0; try { n = fs.readSync(fd, head, 0, 1024, 0); } finally { fs.closeSync(fd); }
      if (!head.subarray(0, n).toString('latin1').includes('%PDF')) return text(res, '{}');
      if (hooks.routeOpen && hooks.routeOpen(s, p)) return json(res, { routed: true });
      await s.setCurrent(p); await store.addRecent(p);
      json(res, { name: path.basename(p), id: idOf(p) });
    },
    async '/api/drop'({ req, res, s, q }) {   // ...and if it can't be found, keep a copy so it can still be read and annotated
      const nm = path.basename(q.get('name') || '');
      const b = await readBody(req, MAX_PDF);
      if (!nm || !/\.pdf$/i.test(nm) || b.length < 8 || !b.toString('latin1', 0, Math.min(1024, b.length)).includes('%PDF')) return json(res, { error: 'not a PDF' }, 400);
      const h = crypto.createHash('sha1').update(b).digest('hex').slice(0, 10);
      const dir = path.join(store.paths.dropped, h); await fsp.mkdir(dir, { recursive: true });
      const dest = path.join(dir, nm); if (!fs.existsSync(dest)) await fsp.writeFile(dest, b);
      await s.setCurrent(dest); await store.addRecent(dest);
      json(res, { name: nm, id: idOf(dest) });
    },

    async '/api/define'({ res, q }) {
      const word = q.get('word');
      if (!word) return json(res, { error: 'no word' }, 400);
      const r = await dict.define(word, q.get('src'));
      send(res, r.status, 'text/plain; charset=utf-8', r.body);
    },
    async '/api/version'({ res }) { text(res, version); },

    // The window is no longer drawn by an external browser, so there is nothing to choose. Kept so an older page does not break.
    async '/api/browsers'({ res }) { json(res, []); },
    async '/api/checkbrowser'({ res }) { json(res, { ok: false }); },

    async '/api/guide'({ req, res, method }) {
      if (method === 'POST') { await store.dismissGuide(); return text(res, 'ok'); }
      send(res, 200, 'application/json', store.guideDismissed() ? '{"dismissed":true}' : '{"dismissed":false}');
    },
    async '/api/settings'({ req, res, q, method }) {
      if (method === 'POST') {
        const body = await readBody(req, MAX_SMALL);
        if (q.get('patch') === '1') await store.patchSettings(JSON.parse(body.toString('utf8'))); else await store.writeSettings(body);
        return text(res, 'ok');
      }
      const b = await store.readSettings(); send(res, 200, 'application/json', b || '{}');
    },
    async '/api/reading'({ req, res, method }) {   // the reading log behind the bookshelf widgets (GET = read it, POST = apply one small change, see store.readingOp)
      let op = null;
      if (method === 'POST') { try { op = JSON.parse((await readBody(req, 4096)).toString('utf8') || '{}'); } catch { return text(res, 'bad json', 400); } }
      send(res, 200, 'application/json', JSON.stringify(await store.readingOp(op)));
    },
    async '/api/debuglog'({ req, res, method }) {
      if (method === 'POST' && logger.dbgOn && Number(req.headers['content-length'] || 0) <= 262144) {
        const b = (await readBody(req, 262144)).toString('utf8');
        logger.dbgRaw(b.replace(/^/gm, 'CLI ').replace(/^CLI $/gm, ''));
      }
      text(res, logger.dbgOn ? '1' : '0');
    },
    async '/api/open-logs'({ res }) { await fsp.mkdir(logger.logDir, { recursive: true }); hooks.openPath && (await hooks.openPath(logger.logDir)); text(res, 'ok'); },
    async '/api/export-log'({ res }) {   // this run's logs (server, kept crash cases, activity) joined into one text file on the Desktop
      try {
        logger.flush();
        let dest = hooks.desktopDir ? hooks.desktopDir() : null;
        if (!dest || !fs.existsSync(dest)) dest = logger.logDir;
        const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
        const out = path.join(dest, `MoonReader-log-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.txt`);
        const parts = [`Moon Reader ${version} log export · ${d.toISOString()} · pid ${process.pid} · Electron ${process.versions.electron || '-'} / Chromium ${process.versions.chrome || '-'} · ${process.platform} ${process.arch} · activity log ${logger.dbgOn ? 'on' : 'OFF (only the basic server log was written)'}\n`];
        for (const f of [`server-${process.pid}.log`, `debug-${process.pid}.crashes.log`, `debug-${process.pid}.log`]) {
          const pp = path.join(logger.logDir, f);
          if (fs.existsSync(pp)) parts.push(`\n######## ${f} ########\n`, await fsp.readFile(pp, 'utf8'));
        }
        await fsp.writeFile(out, parts.join(''), 'utf8');
        dbg('SRV/INFO', 'log exported');
        hooks.showItem && hooks.showItem(out);
        text(res, out);
      } catch (e) { log(`Log export failed: ${e.message}`, 'WARN'); text(res, 'error', 500); }
    },
    async '/api/clear-cache'({ res }) { await dict.clear(); text(res, 'ok'); },
    async '/api/clear-library'({ res }) { await store.clearLibrary(); text(res, 'ok'); },
    async '/api/clear-all'({ res }) {
      await dict.clear();
      await store.clearAll(hooks.keepOnClear || []);
      text(res, 'ok');
    },
  };

  async function handle(req, res) {
    const t0 = Date.now();
    let url; try { url = new URL(req.url, 'http://127.0.0.1'); } catch { return text(res, 'bad request', 400); }
    const host = String(req.headers.host || '');
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return text(res, 'forbidden', 403);
    const p = url.pathname, method = req.method;
    try {
      if (p.startsWith('/api/')) {
        const s = sessions.get(String(req.headers['x-token'] || ''));
        if (!s) return text(res, 'forbidden', 403);
        const h = api[p];
        if (!h) return text(res, 'not found', 404);
        await h({ req, res, s, q: url.searchParams, method });
      } else {
        const rel = decodeURIComponent(p.replace(/^\/+/, '')) || 'index.html';
        const full = path.resolve(wwwRoot, rel);
        if (!(full + path.sep).startsWith(rootResolved) && full + path.sep !== rootResolved) return text(res, 'not found', 404);
        // Static files are cached by the browser but always revalidated (ETag), so an update shows up at once, while an unchanged file costs a
        // 304 instead of a re-download, and Chromium can keep its compiled copy of every script (the big pdf.js files especially).
        let st; try { st = await fsp.stat(full); if (!st.isFile()) throw 0; } catch { return text(res, 'not found', 404); }
        const etag = `"${version}-${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache', 'Content-Security-Policy': CSP });
          res.end(); dbg('SRV/req', `${method} ${p} -> 304 in ${Date.now() - t0}ms`); return;
        }
        let data; try { data = await fsp.readFile(full); } catch { return text(res, 'not found', 404); }
        send(res, 200, MIME[path.extname(full).toLowerCase()] || 'application/octet-stream', data, { ETag: etag, 'Cache-Control': 'no-cache' });
      }
    } catch (e) {
      log(`Request failed for ${p}: ${e.stack || e.message}`, 'ERROR');
      if (!res.headersSent) text(res, e.code === 413 ? 'request too large' : e.message, e.code === 413 ? 413 : 500);
      else res.end();
    }
    if (p !== '/api/ping' && p !== '/api/debuglog') dbg('SRV/req', `${method} ${p} -> ${res.statusCode} in ${Date.now() - t0}ms`);
  }

  function listen() {
    return new Promise((resolve, reject) => {
      server = http.createServer((req, res) => { handle(req, res); });
      // Same port every launch when it is free: the browser keeps its cache (and its compiled copy of every script) per address, so a changing
      // port would make every launch start cold. If the remembered port is taken by something else, any free port is used (and remembered).
      const portFile = hooks && hooks.portFile;
      let want = 0; try { want = parseInt(fs.readFileSync(portFile, 'utf8'), 10) || 0; } catch {}
      if (!(want >= 1024 && want <= 65535)) want = 0;
      const tryPort = (p) => {
        server.once('error', (e) => { if (p && e && e.code === 'EADDRINUSE') tryPort(0); else reject(e); });
        server.listen(p, '127.0.0.1', () => {
          server.removeAllListeners('error'); server.on('error', (e) => log(`Local server error: ${e && e.message}`, 'WARN'));
          port = server.address().port; log(`Local server listening on 127.0.0.1:${port}.`);
          if (portFile && port !== want) { try { fs.writeFileSync(portFile, String(port)); } catch {} }   // tiny, and it must be there before the next launch can look
          resolve(port);
        });
      };
      tryPort(want);
    });
  }
  const close = () => new Promise((r) => (server ? server.close(() => r()) : r()));

  return { listen, close, newSession, dropSession, sessionHolding, sessions, get port() { return port; }, urlFor: (s, extra) => `http://127.0.0.1:${port}/?t=${s.token}${extra || ''}` };
}

module.exports = { createServer };
