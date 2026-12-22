'use strict';
// Start-up speed: the browser may cache (and keep compiled) the app's static files, the server reuses its port between launches,
// and tabs restored at launch are only loaded when they are looked at.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { createStore } = require('../src/store'), { createLogger } = require('../src/logger'), { createServer } = require('../src/server');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mr-perf-'));
function mkServer(d, hooks = {}) {
  const store = createStore(path.join(d, 'data')), logger = createLogger({ logDir: store.paths.logs, enabled: false });
  return createServer({ store, logger, dict: { warm() {}, clear: async () => {} }, version: '9.9.9', wwwRoot: path.join(__dirname, '..', 'www'), hooks });
}
const get = (port, p, headers = {}) => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port, path: p, agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } }, (r) => { const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: Buffer.concat(c) })); }).on('error', rej);
});

test('static files: cached with an ETag and revalidated with 304; the API stays uncached', async () => {
  const d = tmp(), server = mkServer(d), port = await server.listen();
  try {
    const a = await get(port, '/lib/pdf.min.mjs');
    assert.equal(a.status, 200); assert.ok(a.headers.etag, 'has an ETag'); assert.equal(a.headers['cache-control'], 'no-cache');
    const b = await get(port, '/lib/pdf.min.mjs', { 'if-none-match': a.headers.etag });
    assert.equal(b.status, 304); assert.equal(b.body.length, 0, 'no body is sent again');
    const c = await get(port, '/lib/pdf.min.mjs', { 'if-none-match': '"something-else"' });
    assert.equal(c.status, 200, 'a changed file is sent in full');
    const s = server.newSession(null);
    const api = await get(port, '/api/ping', { 'x-token': s.token });
    assert.equal(api.status, 200); assert.equal(api.headers['cache-control'], 'no-store');
    assert.equal((await get(port, '/app.mjs')).headers['content-type'], 'text/javascript', 'the page script is served as a module');
  } finally { await server.close(); }
});

test('server: reuses the remembered port, and falls back to another when it is taken', async () => {
  const d = tmp(), portFile = path.join(d, 'port.txt');
  const s1 = mkServer(d, { portFile }), p1 = await s1.listen();
  assert.equal(fs.readFileSync(portFile, 'utf8'), String(p1), 'the port is remembered');
  await s1.close();
  const s2 = mkServer(d, { portFile }), p2 = await s2.listen();
  assert.equal(p2, p1, 'same port on the next launch (so the browser cache still applies)');
  const s3 = mkServer(d, { portFile }), p3 = await s3.listen();   // p1 is busy now (s2 holds it)
  assert.notEqual(p3, p1, 'a taken port is never an error: another free one is used');
  assert.equal(fs.readFileSync(portFile, 'utf8'), String(p3));
  await s2.close(); await s3.close();
});

test('server: works without a port file (random port)', async () => {
  const s = mkServer(tmp()), p = await s.listen();
  assert.ok(p > 0); await s.close();
});
