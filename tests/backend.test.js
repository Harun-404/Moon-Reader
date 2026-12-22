'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { idOf } = require('../src/util');
const files = require('../src/files');
const { createStore } = require('../src/store');
const { createLogger, extractCrashCases } = require('../src/logger');
const { createDict, parseDefinition } = require('../src/dict');
const { createServer } = require('../src/server');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mr-test-'));
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\nstartxref\n9\n%%EOF\n';
const DELTA = '2 0 obj<</Foo 1>>endobj\nstartxref\n77\n%%EOF\n';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('idOf matches the PowerShell formula (sha1 of lower-cased path, 16 hex)', () => {
  assert.equal(idOf('C:\\Docs\\A.pdf'), crypto.createHash('sha1').update('c:\\docs\\a.pdf').digest('hex').slice(0, 16));
  assert.equal(idOf('C:\\X.pdf'), idOf('c:\\x.PDF'));
});

test('full save: writes only when the file still has the loaded revision', async () => {
  const d = tmp(), f = path.join(d, 'a.pdf'); fs.writeFileSync(f, PDF);
  const rev = sha(PDF);
  assert.equal(await files.tryWriteIfRevision(Buffer.from(PDF + '%new\n'), f, rev), true);
  assert.equal(fs.readFileSync(f, 'utf8'), PDF + '%new\n');
  // someone else changed it: stale revision is refused and the file is untouched
  fs.writeFileSync(f, PDF + '%other program\n');
  assert.equal(await files.tryWriteIfRevision(Buffer.from('%PDF-mine'), f, rev), false);
  assert.equal(fs.readFileSync(f, 'utf8'), PDF + '%other program\n');
  assert.deepEqual(fs.readdirSync(d), ['a.pdf'], 'no temp files left behind');
});

test('incremental save: appends on matching revision+length, conflicts otherwise', async () => {
  const d = tmp(), f = path.join(d, 'b.pdf'); fs.writeFileSync(f, PDF);
  const r = await files.tryAppendIfRevision(Buffer.from(DELTA), f, sha(PDF), Buffer.byteLength(PDF));
  assert.equal(r.status, 'ok');
  assert.equal(r.revision, sha(PDF + DELTA));
  assert.equal(fs.readFileSync(f, 'utf8'), PDF + DELTA);
  const stale = await files.tryAppendIfRevision(Buffer.from(DELTA), f, sha(PDF), Buffer.byteLength(PDF));
  assert.equal(stale.status, 'conflict');
  const wrongLen = await files.tryAppendIfRevision(Buffer.from(DELTA), f, sha(PDF + DELTA), 5);
  assert.equal(wrongLen.status, 'conflict');
  assert.equal(fs.readFileSync(f, 'utf8'), PDF + DELTA, 'conflicts do not modify the file');
});

test('library: recent list, forget, unreadable list is never overwritten', async () => {
  const d = tmp(), st = createStore(d);
  const a = path.join(d, 'a.pdf'), b = path.join(d, 'b.pdf'); fs.writeFileSync(a, PDF); fs.writeFileSync(b, PDF);
  await st.addRecent(a); await st.addRecent(b); await st.addRecent(a);
  let lib = await st.libJson(a);
  assert.equal(lib.length, 2);
  const ea = lib.find((e) => e.name === 'a.pdf');
  assert.equal(ea.count, 2); assert.equal(ea.exists, true); assert.equal(ea.cur, true);
  assert.equal(await st.forget(idOf(b)), true);
  assert.equal((await st.libJson(null)).length, 1);
  // corrupt list: a copy is kept, and an empty list is used
  fs.writeFileSync(st.paths.lib, '{not json');
  assert.deepEqual(await st.libJson(null), []);
  assert.ok(fs.existsSync(st.paths.lib + '.corrupt'));
});

test('library: progress, collections, manual order, bulk remove, relocate', async () => {
  const d = tmp(), st = createStore(d), mk = (n) => { const f = path.join(d, n); fs.writeFileSync(f, PDF); return f; };
  const a = mk('a.pdf'), b = mk('b.pdf'), c = mk('c.pdf');
  for (const f of [a, b, c]) await st.addRecent(f);
  const [ia, ib, ic] = [idOf(a), idOf(b), idOf(c)];
  assert.equal(await st.setProgress(ia, 7, 40), true);
  assert.deepEqual(await st.getProgress(ia), { page: 7, pages: 40 });
  assert.equal(await st.setTags([ia, ib], ['SAT', ' SAT ', 'Math'], []), true);
  let lib = await st.libJson(null);
  assert.deepEqual(lib.find((e) => e.id === ia).tags.sort(), ['Math', 'SAT']);
  assert.equal(lib.find((e) => e.id === ia).page, 7);
  assert.ok(lib.find((e) => e.id === ia).added > 0 && lib.find((e) => e.id === ia).size > 0);
  await st.setTags([ia], [], ['Math']);
  assert.deepEqual((await st.libJson(null)).find((e) => e.id === ia).tags, ['SAT']);
  await st.setOrder([ic, ia, ib]);
  lib = await st.libJson(null);
  assert.deepEqual([ic, ia, ib].map((id) => lib.find((e) => e.id === id).order), [0, 1, 2]);
  // the file moves: the entry keeps its tags and progress under the new id
  const moved = path.join(d, 'moved.pdf'); fs.renameSync(a, moved);
  assert.equal(await st.relocate(ia, moved), true);
  lib = await st.libJson(null);
  const em = lib.find((e) => e.id === idOf(moved));
  assert.ok(em && em.exists && em.page === 7 && em.tags.includes('SAT') && !lib.some((e) => e.id === ia));
  fs.unlinkSync(b);
  assert.equal(await st.forgetMissing(), true);
  assert.equal((await st.libJson(null)).length, 2);
  assert.equal(await st.forgetMany([ic]), true);
  assert.deepEqual((await st.libJson(null)).map((e) => e.id), [idOf(moved)]);
});

test('logger: crash cases keep 20 lines of context and survive a cleanup', () => {
  const d = tmp(), main = path.join(d, 'debug-1.log'), crash = path.join(d, 'debug-1.crashes.log');
  const lines = []; for (let i = 0; i < 100; i++) lines.push(`12:00:00.000 CLI line ${i}`);
  lines[50] = '12:00:00.000 CLI js-error boom';
  fs.writeFileSync(main, lines.join('\n') + '\n');
  assert.equal(extractCrashCases(main, crash), 1);
  const out = fs.readFileSync(crash, 'utf8');
  assert.ok(out.includes('line 30') && out.includes('js-error boom') && out.includes('line 70'));
  assert.ok(!out.includes('line 29') && !out.includes('line 71'));
  const lg = createLogger({ logDir: d, pid: 7, enabled: true });
  lg.log('hello'); lg.dbg('X', 'y'); lg.flush();
  assert.ok(fs.readFileSync(path.join(d, 'server-7.log'), 'utf8').includes('hello'));
});

test('dictionary: parsing, caching, error classification', async () => {
  assert.equal(JSON.parse(parseDefinition('<p class="short">a &amp; b</p>', 'w', 'vocabulary', 'u')).definitions[0], 'a & b');
  assert.equal(parseDefinition('<html></html>', 'w', 'cambridge', 'u'), null);
  let calls = 0;
  const d = tmp();
  const ok = createDict({ cacheFile: path.join(d, 'c.json'), log() {}, fetchImpl: async () => { calls++; return { ok: true, text: async () => '<div class="def ddef_d db">to run</div>' }; } });
  assert.equal((await ok.define('run', 'cambridge')).status, 200);
  assert.equal((await ok.define(' RUN ', 'cambridge')).status, 200);
  assert.equal(calls, 1, 'second lookup is served from the cache');
  const blocked = createDict({ cacheFile: path.join(d, 'c2.json'), log() {}, fetchImpl: async () => ({ ok: false, status: 403 }) });
  const r = await blocked.define('x', 'cambridge'); assert.equal(r.status, 502); assert.equal(JSON.parse(r.body).error, 'blocked');
});

// ---- the whole HTTP API, end to end -------------------------------------------------------------------------------
async function boot() {
  const d = tmp(), store = createStore(path.join(d, 'data')), logger = createLogger({ logDir: store.paths.logs, enabled: true });
  const dict = createDict({ cacheFile: store.paths.defcache, log() {}, fetchImpl: async () => ({ ok: false, status: 404 }) });
  let nextPick = null; const shown = [];
  const server = createServer({ store, logger, dict, version: '9.9.9', wwwRoot: path.join(__dirname, '..', 'www'), hooks: { pickFile: async () => nextPick, desktopDir: () => d, showItem: (p) => shown.push(p), openPath: async () => {}, keepOnClear: ['electron'] } });
  const port = await server.listen();
  const s = server.newSession(null);
  const call = (p, o = {}) => fetch(`http://127.0.0.1:${port}${p}`, { ...o, headers: { 'X-Token': s.token, ...(o.headers || {}) } });
  return { d, store, server, s, port, call, pick: (f) => { nextPick = f; }, shown, close: () => server.close() };
}

test('http: token, host check, static files, traversal', async () => {
  const t = await boot();
  try {
    assert.equal((await fetch(`http://127.0.0.1:${t.port}/api/ping`)).status, 403, 'no token');
    assert.equal((await t.call('/api/ping')).status, 200);
    const idx = await fetch(`http://127.0.0.1:${t.port}/?t=${t.s.token}`);
    assert.equal(idx.status, 200); assert.match(await idx.text(), /Moon Reader/);
    assert.match(idx.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal((await fetch(`http://127.0.0.1:${t.port}/lib/pdf.min.mjs`)).headers.get('content-type'), 'text/javascript');
    assert.equal((await fetch(`http://127.0.0.1:${t.port}/..%2f..%2fpackage.json`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${t.port}/%2e%2e/package.json`)).status, 404);
    // DNS-rebinding style request with a foreign Host header
    const http = require('http');
    const code = await new Promise((res) => http.get({ host: '127.0.0.1', port: t.port, path: '/', headers: { Host: 'evil.example' } }, (r) => { r.resume(); res(r.statusCode); }));
    assert.equal(code, 403);
    assert.equal(await (await t.call('/api/version')).text(), '9.9.9');
  } finally { await t.close(); }
});

test('http: open, read, full save, incremental save, external change -> recovery copy', async () => {
  const t = await boot();
  try {
    const f = path.join(t.d, 'doc.pdf'); fs.writeFileSync(f, PDF);
    t.pick(f);
    const picked = await (await t.call('/api/pick', { method: 'POST' })).json();
    assert.deepEqual(picked, { name: 'doc.pdf', changed: true });
    const cur = await (await t.call('/api/current')).json();
    assert.equal(cur.id, idOf(f));

    const fr = await t.call('/api/file?id=' + cur.id);
    assert.equal(fr.status, 200);
    const rev0 = fr.headers.get('x-moonreader-revision');
    assert.equal(rev0, sha(PDF)); assert.equal(fr.headers.get('x-moonreader-external-change'), '0');
    assert.equal((await t.call('/api/file?id=deadbeef')).status, 409);

    // incremental save
    let r = await t.call(`/api/save?id=${cur.id}&mode=append`, { method: 'POST', body: DELTA, headers: { 'X-MoonReader-Revision': rev0, 'X-MoonReader-Base-Length': String(Buffer.byteLength(PDF)) } });
    assert.equal(r.status, 200, await r.clone().text());
    const rev1 = r.headers.get('x-moonreader-revision'); assert.equal(rev1, sha(PDF + DELTA));
    assert.equal(fs.readFileSync(f, 'utf8'), PDF + DELTA);
    // refused without a revision / for the wrong document / for a non-PDF
    assert.equal((await t.call(`/api/save?id=${cur.id}&mode=full`, { method: 'POST', body: PDF })).status, 428);
    assert.equal((await t.call(`/api/save?id=nope&mode=full`, { method: 'POST', body: PDF, headers: { 'X-MoonReader-Revision': rev1 } })).status, 409);
    assert.equal((await t.call(`/api/save?id=${cur.id}&mode=full`, { method: 'POST', body: 'hello world', headers: { 'X-MoonReader-Revision': rev1 } })).status, 400);

    // full save
    const full = PDF + '%rewritten\n';
    r = await t.call(`/api/save?id=${cur.id}&mode=full`, { method: 'POST', body: full, headers: { 'X-MoonReader-Revision': rev1 } });
    assert.equal(r.status, 200); const rev2 = r.headers.get('x-moonreader-revision'); assert.equal(rev2, sha(full));

    // another program edits the file: append says "need full", a full save goes to a recovery copy and the original is untouched
    fs.writeFileSync(f, 'EXTERNAL%PDF');
    r = await t.call(`/api/save?id=${cur.id}&mode=append`, { method: 'POST', body: DELTA, headers: { 'X-MoonReader-Revision': rev2, 'X-MoonReader-Base-Length': String(Buffer.byteLength(full)) } });
    assert.equal(r.status, 409); assert.equal(r.headers.get('x-moonreader-need-full'), '1');
    r = await t.call(`/api/save?id=${cur.id}&mode=full`, { method: 'POST', body: full + '%mine\n', headers: { 'X-MoonReader-Revision': rev2 } });
    assert.equal(r.status, 200); assert.equal(r.headers.get('x-moonreader-recovery'), '1');
    assert.equal(fs.readFileSync(f, 'utf8'), 'EXTERNAL%PDF');
    const rec = fs.readdirSync(t.store.paths.recovery); assert.equal(rec.length, 1);
    assert.match(rec[0], /^doc\.moon-reader-recovery-\d{8}-\d{6}-\d{3}-\d+\.pdf$/);
    assert.equal(fs.readFileSync(path.join(t.store.paths.recovery, rec[0]), 'utf8'), full + '%mine\n');
    // later saves keep updating the recovery copy, still never the original
    const rrev = r.headers.get('x-moonreader-revision');
    r = await t.call(`/api/save?id=${cur.id}&mode=full`, { method: 'POST', body: full + '%mine2\n', headers: { 'X-MoonReader-Revision': rrev } });
    assert.equal(r.status, 200); assert.equal(fs.readFileSync(f, 'utf8'), 'EXTERNAL%PDF');
  } finally { await t.close(); }
});

test('http: change made outside while closed is reported on the next open', async () => {
  const t = await boot();
  try {
    const f = path.join(t.d, 'x.pdf'); fs.writeFileSync(f, PDF);
    await t.s.setCurrent(f);
    let r = await t.call(`/api/save?id=${idOf(f)}&mode=full`, { method: 'POST', body: PDF + '%a\n', headers: { 'X-MoonReader-Revision': sha(PDF) } });
    assert.equal(r.status, 200);
    fs.writeFileSync(f, PDF + '%edited elsewhere\n');
    await t.s.setCurrent(f);
    r = await t.call('/api/file?id=' + idOf(f));
    assert.equal(r.headers.get('x-moonreader-external-change'), '1');
  } finally { await t.close(); }
});

test('http: a second window cannot save a PDF another window holds', async () => {
  const t = await boot();
  try {
    const f = path.join(t.d, 'shared.pdf'); fs.writeFileSync(f, PDF);
    await t.s.setCurrent(f);
    const s2 = t.server.newSession(null); await s2.setCurrent(f);
    assert.equal(s2.hasLock, false); assert.equal(t.s.hasLock, true);
    const r = await fetch(`http://127.0.0.1:${t.port}/api/save?id=${idOf(f)}&mode=full`, { method: 'POST', body: PDF + '%x\n', headers: { 'X-Token': s2.token, 'X-MoonReader-Revision': sha(PDF) } });
    assert.equal(r.status, 409); assert.match(await r.text(), /already open for editing in another Moon Reader window/);
    t.server.dropSession(t.s);                               // first window closes: the lock is free again
    const r2 = await fetch(`http://127.0.0.1:${t.port}/api/save?id=${idOf(f)}&mode=full`, { method: 'POST', body: PDF + '%x\n', headers: { 'X-Token': s2.token, 'X-MoonReader-Revision': sha(PDF) } });
    assert.equal(r2.status, 200);
  } finally { await t.close(); }
});

test('http: library, forget, thumbnails, settings, guide, drop, locate, clear', async () => {
  const t = await boot();
  try {
    const f = path.join(t.d, 'lib.pdf'); fs.writeFileSync(f, PDF);
    t.pick(f); await t.call('/api/pick', { method: 'POST' });
    const id = idOf(f);
    let lib = await (await t.call('/api/library')).json(); assert.equal(lib.length, 1); assert.equal(lib[0].cur, true);

    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(300, 1)]);
    assert.equal((await t.call(`/api/thumb?id=${id}`, { method: 'POST', body: jpg })).status, 200);
    assert.equal((await t.call(`/api/thumb?id=${id}`, { method: 'POST', body: Buffer.alloc(300) })).status, 400);
    const got = await t.call(`/api/thumb?id=${id}`); assert.equal(got.headers.get('content-type'), 'image/jpeg'); assert.equal((await got.arrayBuffer()).byteLength, jpg.length);

    assert.deepEqual(await (await t.call('/api/settings')).json(), {});
    await t.call('/api/settings', { method: 'POST', body: JSON.stringify({ dictSrc: 'vocabulary' }) });
    assert.equal((await (await t.call('/api/settings')).json()).dictSrc, 'vocabulary');
    assert.deepEqual(await (await t.call('/api/guide')).json(), { dismissed: false });
    await t.call('/api/guide', { method: 'POST' });
    assert.deepEqual(await (await t.call('/api/guide')).json(), { dismissed: true });

    // opening from the shelf: by id only; a PDF that vanished is "missing"
    assert.equal((await t.call(`/api/open?id=${id}&quiet=1`, { method: 'POST' })).status, 200);
    assert.equal((await t.call(`/api/open?id=0000000000000000`, { method: 'POST' })).status, 404);

    // drop: real path -> opened in place; no path -> a copy is kept
    const g = path.join(t.d, 'dropped-here.pdf'); fs.writeFileSync(g, PDF);
    const loc = await (await t.call(`/api/locate?path=${encodeURIComponent(g)}`, { method: 'POST' })).json(); assert.equal(loc.name, 'dropped-here.pdf');
    assert.equal(t.s.cur, g);
    assert.deepEqual(await (await t.call('/api/locate?name=x.pdf&size=1&mtime=1', { method: 'POST' })).json(), {});
    assert.deepEqual(await (await t.call('/api/locate?path=' + encodeURIComponent(path.join(t.d, 'nope.pdf')), { method: 'POST' })).json(), {});
    const dr = await t.call('/api/drop?name=copy.pdf', { method: 'POST', body: PDF }); assert.equal(dr.status, 200);
    assert.ok(t.s.cur.includes(path.join('dropped')) && t.s.cur.endsWith('copy.pdf'));
    assert.equal((await t.call('/api/drop?name=evil.exe', { method: 'POST', body: PDF })).status, 400);
    assert.equal((await t.call('/api/drop?name=a.pdf', { method: 'POST', body: 'not a pdf at all' })).status, 400);

    assert.equal((await t.call(`/api/forget?id=${id}`, { method: 'POST' })).status, 200);
    assert.equal((await (await t.call('/api/library')).json()).find((e) => e.id === id), undefined);

    // dictionary: upstream failure is reported, not thrown
    assert.equal((await t.call('/api/define?word=zzz&src=cambridge')).status, 502);
    assert.equal((await t.call('/api/define')).status, 400);

    // logs
    await t.call('/api/debuglog', { method: 'POST', body: '12:00 test event\n' });
    const out = await (await t.call('/api/export-log', { method: 'POST' })).text();
    assert.ok(fs.existsSync(out)); assert.ok(fs.readFileSync(out, 'utf8').includes('log export')); assert.deepEqual(t.shown, [out]);

    // "clear everything" keeps the Chromium profile folder
    fs.mkdirSync(path.join(t.store.paths.appData, 'electron'), { recursive: true });
    assert.equal((await t.call('/api/clear-all', { method: 'POST' })).status, 200);
    assert.deepEqual(fs.readdirSync(t.store.paths.appData), ['electron']);
  } finally { await t.close(); }
});

// ---- reading log (bookshelf widgets) ------------------------------------------------------------------------------
test('reading log API: auto-count once per book+page per day, manual set / add, clear, bad input', async () => {
  const b = await boot(); const post = async (body) => (await b.call('/api/reading', { method: 'POST', body: JSON.stringify(body) })).json();
  try {
    assert.deepEqual(await (await b.call('/api/reading')).json(), { days: {}, seen: { day: '', docs: {} } });
    const id = 'a1b2c3d4e5f60718', day = '2026-12-15';
    await post({ add: { day, id, page: 3 } }); await post({ add: { day, id, page: 3 } });   // same page twice: once
    let j = await post({ add: { day, id, page: 4 } }); assert.equal(j.days[day], 2);
    j = await post({ add: { day, id: 'ffffffffffffffff', page: 3 } }); assert.equal(j.days[day], 3, 'another book counts');
    j = await post({ add: { day: '2026-12-16', id, page: 3 } }); assert.equal(j.days['2026-12-16'], 1, 'a new day forgets the old dedupe list');
    j = await post({ add: { day, id, page: 3 } }); assert.equal(j.days[day], 4, 'back to the old day is no longer deduped (only today is remembered)');
    j = await post({ set: { day, pages: 25 } }); assert.equal(j.days[day], 25);
    j = await post({ inc: { day, pages: 5 } }); assert.equal(j.days[day], 30);
    j = await post({ inc: { day, pages: -100 } }); assert.equal(j.days[day], undefined, 'never below zero; zero removes the day');
    await post({ set: { day: 'nope', pages: 5 } }); await post({ add: { day, id: '../x', page: 1 } }); await post({ set: { day, pages: 'abc' } });
    assert.equal(Object.keys((await (await b.call('/api/reading')).json()).days).includes('nope'), false);
    assert.equal((await b.call('/api/reading', { method: 'POST', body: '{not json' })).status, 400);
    // stored file is read back, and survives a store restart
    await post({ set: { day, pages: 12 } });
    const again = await createStore(path.join(b.d, 'data')).readReading(); assert.equal(again.days[day], 12);
    j = await post({ clear: true }); assert.deepEqual(j.days, {});
  } finally { await b.close(); }
});

test('reading log: concurrent changes from several windows are all kept', async () => {
  const b = await boot();
  try {
    const id = 'a1b2c3d4e5f60718'; const day = '2026-12-15';
    await Promise.all(Array.from({ length: 25 }, (_, i) => b.call('/api/reading', { method: 'POST', body: JSON.stringify({ add: { day, id, page: i + 1 } }) })));
    assert.equal((await (await b.call('/api/reading')).json()).days[day], 25);
  } finally { await b.close(); }
});

test('full save: a failed write is an error, not an external change', async () => {
  const d = tmp(), f = path.join(d, 'c.pdf'); fs.writeFileSync(f, PDF);
  const real = fs.promises.rename;
  fs.promises.rename = async () => { throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' }); };
  try {
    await assert.rejects(files.tryWriteIfRevision(Buffer.from(PDF + '%new\n'), f, sha(PDF)), { code: 'EPERM' });
  } finally { fs.promises.rename = real; }
  assert.equal(fs.readFileSync(f, 'utf8'), PDF);
  assert.deepEqual(fs.readdirSync(d), ['c.pdf'], 'no temp files left behind');
});

test('settings patch: a stale tab changing one key keeps the others', async () => {
  const s = createStore(tmp());
  await Promise.all([s.patchSettings({ widgets: ['streak'] }), s.patchSettings({ zoom: 2 })]);
  assert.deepEqual(await s.readSettingsObject(), { widgets: ['streak'], zoom: 2 });
});
