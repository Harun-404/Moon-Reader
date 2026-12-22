'use strict';
// Word-definition lookup (Cambridge Dictionary / Vocabulary.com), scraped in the main process so the page never
// makes a cross-origin request. Best-effort HTML scrape with no API key: if a site changes its markup, the
// patterns in parseDefinition() are the only thing to update.
const fs = require('fs');
const fsp = fs.promises;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä' };

function htmlDecode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, g) => {
    if (g[0] === '#') { const cp = g[1].toLowerCase() === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10); try { return String.fromCodePoint(cp); } catch { return m; } }
    return NAMED[g.toLowerCase()] ?? m;
  });
}
const cleanHtml = (h) => htmlDecode(h.replace(/<[^>]+>/g, '')).trim();

function parseDefinition(html, word, src, url) {
  const patterns = src === 'vocabulary' ? [/<p class="short">([\s\S]*?)<\/p>/g, /<p class="long">([\s\S]*?)<\/p>/g] : [/<div class="def ddef_d db">([\s\S]*?)<\/div>/g];
  const defs = [];
  for (const rx of patterns) {
    for (const m of html.matchAll(rx)) {
      const t = cleanHtml(m[1]);
      if (t && !defs.includes(t)) defs.push(t);
      if (defs.length >= 3) break;
    }
    if (defs.length) break;
  }
  if (!defs.length) {   // markup changed: the page's own description text usually still holds a definition
    for (const rx of [/<meta[^>]+(?:property="og:description"|name="description")[^>]+content="([^"]+)"/i, /<meta[^>]+content="([^"]+)"[^>]+(?:property="og:description"|name="description")/i]) {
      const m = rx.exec(html);
      if (m) { const t = cleanHtml(m[1]); if (t.length > 20) { defs.push(t); break; } }
    }
  }
  if (!defs.length) return null;
  return JSON.stringify({ word, source: src, url, definitions: defs });
}

function createDict({ cacheFile, log, dbg, fetchImpl }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  let cache = new Map(), dirty = false, saveTimer = null, lastSrc = null;
  try { const j = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); for (const [k, v] of Object.entries(j)) cache.set(k, String(v)); } catch {}

  const getText = async (url) => {
    const r = await doFetch(url, { headers: HEADERS, signal: AbortSignal.timeout(6000), redirect: 'follow' });
    if (!r.ok) throw new Error(String(r.status));
    return r.text();
  };
  // slow request: race a second one instead of waiting for the timeout
  function getWithHedge(url) {
    return new Promise((resolve, reject) => {
      let failed = 0, done = false, hedge = null;
      const attempt = () => getText(url).then((t) => { if (!done) { done = true; clearTimeout(hedge); resolve(t); } }, (e) => { if (++failed >= (hedge === 'fired' ? 2 : 1) && !done) { done = true; clearTimeout(hedge); reject(e); } });
      attempt();
      hedge = setTimeout(() => { if (!done) { hedge = 'fired'; attempt(); } }, 1200);
    });
  }
  function scheduleSave() {
    dirty = true;
    if (saveTimer) return;
    saveTimer = setTimeout(async () => {
      saveTimer = null; if (!dirty) return; dirty = false;
      try { await fsp.mkdir(require('path').dirname(cacheFile), { recursive: true }); await fsp.writeFile(cacheFile, JSON.stringify(Object.fromEntries(cache)), 'utf8'); } catch {}
    }, 1500);
    if (saveTimer.unref) saveTimer.unref();
  }

  // returns { status, body } (body is a JSON string)
  async function define(word, src) {
    if (src !== 'vocabulary') src = 'cambridge';
    lastSrc = src;
    const w = word.trim().replace(/\s+/g, ' ');
    const key = `${src}|${w.toLowerCase()}`;
    dbg && dbg('SRV/define', `lookup '${word}' src=${src} cached=${cache.has(key)}`);
    if (cache.has(key)) return { status: 200, body: cache.get(key) };
    const url = src === 'vocabulary' ? `https://www.vocabulary.com/dictionary/${encodeURIComponent(w)}` : `https://dictionary.cambridge.org/dictionary/english/${encodeURIComponent(w)}`;
    const t0 = Date.now();
    let html, err;
    for (let attempt = 0; attempt < 2 && html === undefined; attempt++) {   // one automatic retry: blocks and timeouts are often momentary
      try { html = await getWithHedge(url); } catch (e) { err = e; }
    }
    dbg && dbg('SRV/define', `finished '${word}' in ${Date.now() - t0}ms failed=${html === undefined}`);
    if (html === undefined) {
      const msg = String(err && (err.name === 'TimeoutError' || err.name === 'AbortError' ? 'timeout' : err.message));
      const why = /403|429|503|forbidden|too many/i.test(msg) ? 'blocked' : /404/.test(msg) ? 'not found' : /timeout|timed out|abort/i.test(msg) ? 'timeout' : 'network';
      return { status: 502, body: JSON.stringify({ error: why, source: src }) };
    }
    const json = parseDefinition(html, word, src, url);
    if (!json) return { status: 200, body: JSON.stringify({ error: 'not found', source: src }) };
    if (cache.size >= 500) { let n = 0; for (const k of cache.keys()) { cache.delete(k); if (++n >= 100) break; } }   // drop 100 old words, not the whole cache
    cache.set(key, json); scheduleSave();
    return { status: 200, body: json };
  }
  // keep a TLS connection to the dictionary warm: a cold connection is what makes a lookup sometimes take seconds
  function warm(settingsSrc) {
    const u = (lastSrc || settingsSrc) === 'vocabulary' ? 'https://www.vocabulary.com/' : 'https://dictionary.cambridge.org/';
    doFetch(u, { method: 'HEAD', headers: HEADERS, signal: AbortSignal.timeout(6000) }).then((r) => r.body && r.body.cancel && r.body.cancel()).catch(() => {});
  }
  const clear = async () => { cache = new Map(); dirty = false; await fsp.rm(cacheFile, { force: true }).catch(() => {}); };
  return { define, warm, clear, parseDefinition };
}

module.exports = { createDict, parseDefinition, htmlDecode };
