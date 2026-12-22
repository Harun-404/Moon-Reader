'use strict';
// Server log + activity ("debug") log. Same files, caps and retention as the PowerShell version:
//   logs/server-<pid>.log, logs/debug-<pid>.log, logs/debug-<pid>.crashes.log
const fs = require('fs');
const path = require('path');

const MB = 1024 * 1024;
const DBG_CAP = 44 * MB, CRASH_CAP = 5 * MB, CTX = 20;
const TOKENS = [' js-error', ' js-unhandled-rejection', ' console.error ', ' early-error', '-fail ', 'SRV/ERROR', 'Unhandled error'];
const isCrashLine = (l) => TOKENS.some((t) => l.includes(t));

const pad = (n, w = 2) => String(n).padStart(w, '0');
function stamp(d = new Date(), withDate = true) {
  const t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  return withDate ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${t}` : t;
}

// Copies every error line, with CTX lines before and after, from the full log into the crash file.
function extractCrashCases(mainPath, crashPath) {
  const lines = fs.readFileSync(mainPath, 'utf8').split('\n');
  const out = [];
  if (!fs.existsSync(crashPath)) out.push(`===== Moon Reader crash cases: every error with ${CTX} lines before and after, kept when the activity log was cleared =====`);
  let cases = 0, gap = true, after = 0, ring = [];
  for (const line of lines) {
    if (isCrashLine(line)) {
      if (gap) { out.push(`-------- crash case ${stamp()} (kept at log cleanup) --------`); cases++; gap = false; }
      out.push(...ring); ring = [];
      out.push(line); after = CTX;
    } else if (after > 0) { out.push(line); after--; }
    else { ring.push(line); if (ring.length > CTX) { ring.shift(); gap = true; } }
  }
  fs.appendFileSync(crashPath, out.join('\n') + '\n', 'utf8');
  // the crash file has its own cap: drop the oldest cases, keep the newest
  const st = fs.statSync(crashPath);
  if (st.size > CRASH_CAP) {
    const keep = Math.floor(CRASH_CAP * 4 / 5);
    const fd = fs.openSync(crashPath, 'r'); const buf = Buffer.alloc(keep);
    fs.readSync(fd, buf, 0, keep, st.size - keep); fs.closeSync(fd);
    const nl = buf.indexOf(10);
    fs.writeFileSync(crashPath, Buffer.concat([Buffer.from('-------- older crash cases were dropped to stay under the size limit --------\n'), buf.subarray(nl < 0 ? 0 : nl + 1)]));
  }
  return cases;
}

function createLogger({ logDir, pid = process.pid, enabled = true }) {
  const serverPath = path.join(logDir, `server-${pid}.log`);
  const dbgPath = path.join(logDir, `debug-${pid}.log`);
  const crashPath = path.join(logDir, `debug-${pid}.crashes.log`);
  let dbgOn = !!enabled, dbgBytes = 0, buf = [], timer = null, serverBuf = [];

  const ensureDir = () => { try { fs.mkdirSync(logDir, { recursive: true }); } catch {} };
  function flush() {
    timer = null;
    ensureDir();
    if (serverBuf.length) { try { fs.appendFileSync(serverPath, serverBuf.join(''), 'utf8'); } catch {} serverBuf = []; }
    if (!buf.length) return;
    let text = buf.join(''); buf = [];
    try {
      dbgBytes += text.length;
      if (dbgBytes > DBG_CAP) {            // full: keep the crash cases, clear the rest, carry on
        let note;
        try { const n = extractCrashCases(dbgPath, crashPath); fs.writeFileSync(dbgPath, ''); note = `log cleared at the size limit; ${n} crash case(s) kept in debug-${pid}.crashes.log`; }
        catch (e) { try { const keep = Buffer.alloc(3 * MB); const fd = fs.openSync(dbgPath, 'r'); const sz = fs.fstatSync(fd).size; const k = Math.min(3 * MB, sz); fs.readSync(fd, keep, 0, k, sz - k); fs.closeSync(fd); fs.writeFileSync(dbgPath, keep.subarray(0, k)); } catch { try { fs.writeFileSync(dbgPath, ''); } catch {} } note = `log cleared at the size limit; crash extraction failed (${e.message}), newest part kept`; }
        text = `${stamp(new Date(), false)} SRV/INFO ${note}\n` + text; dbgBytes = text.length;
      }
      fs.appendFileSync(dbgPath, text, 'utf8');
    } catch {}
  }
  // The routine flush happens off the main thread's critical path: this process is also Electron's UI/input thread, so a synchronous disk write
  // (slowed further by antivirus scanning a growing log file on Windows) is felt as a stutter in the window. Writes are queued one after another;
  // flush() (used when quitting, and for the rare size-limit rollover) stays synchronous.
  let chain = Promise.resolve();
  function flushSoon() {
    timer = null;
    if (!serverBuf.length && !buf.length) return;
    if (dbgBytes + buf.reduce((n, t) => n + t.length, 0) > DBG_CAP) return flush();   // rollover: rare, keep the careful synchronous path
    ensureDir();
    const sText = serverBuf.join(''), dText = buf.join(''); serverBuf = []; buf = [];
    dbgBytes += dText.length;
    chain = chain.then(async () => {
      if (sText) await fs.promises.appendFile(serverPath, sText, 'utf8').catch(() => {});
      if (dText) await fs.promises.appendFile(dbgPath, dText, 'utf8').catch(() => {});
    });
  }
  const schedule = () => { if (!timer) { timer = setTimeout(flushSoon, 150); if (timer.unref) timer.unref(); } };

  function dbgRaw(text) {
    if (!dbgOn) return;
    if (!text.endsWith('\n')) text += '\n';
    buf.push(text); schedule();
  }
  function dbg(src, msg) { if (dbgOn) dbgRaw(`${stamp(new Date(), false)} ${src} ${msg}`); }
  function log(msg, level = 'INFO') {
    serverBuf.push(`[${stamp()}] [${level}] [PID ${pid}] ${msg}\n`); schedule();
    dbg('SRV/' + level, msg);
  }

  // retention, same rules as before
  function cleanup() {
    try {
      const now = Date.now(), day = 86400000;
      const files = fs.readdirSync(logDir).map((n) => { const p = path.join(logDir, n); try { const s = fs.statSync(p); return { n, p, s }; } catch { return null; } }).filter(Boolean);
      for (const f of files) {
        const age = now - f.s.mtimeMs;
        if (/^server-.*\.log$/.test(f.n) && (age > 30 * day || f.s.size > 2 * MB)) try { fs.unlinkSync(f.p); } catch {}
        else if (/^debug-.*\.log$/.test(f.n)) {
          const crash = f.n.endsWith('.crashes.log');
          if ((crash && age > 60 * day) || (!crash && age > 14 * day)) try { fs.unlinkSync(f.p); } catch {}
        }
      }
      // earlier runs together stay under 50 MB: oldest full logs go first, crash-case files last
      const prev = fs.readdirSync(logDir).filter((n) => /^debug-.*\.log$/.test(n) && !n.includes(`-${pid}.`)).map((n) => { const p = path.join(logDir, n); const s = fs.statSync(p); return { n, p, size: s.size, m: s.mtimeMs }; }).sort((a, b) => a.m - b.m);
      let total = prev.reduce((a, f) => a + f.size, 0);
      for (const f of [...prev.filter((f) => !f.n.endsWith('.crashes.log')), ...prev.filter((f) => f.n.endsWith('.crashes.log'))]) {
        if (total <= 50 * MB) break;
        try { fs.unlinkSync(f.p); total -= f.size; } catch {}
      }
    } catch {}
  }

  return { log, dbg, dbgRaw, flush, cleanup, logDir, serverPath, dbgPath, crashPath, get dbgOn() { return dbgOn; }, setDbg(v) { dbgOn = !!v; }, pid };
}

module.exports = { createLogger, extractCrashCases, stamp };
