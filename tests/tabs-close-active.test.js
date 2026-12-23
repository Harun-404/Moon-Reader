'use strict';
// Regression: closing the tab you are in, while other tabs remain, must hand over to the next tab.
// In real Electron (verified on 42.11) a WebContentsView's `webContents` becomes `undefined` once its page is destroyed. The old code then
// threw "Cannot read properties of undefined (reading 'isDestroyed')" inside the 'destroyed' handler, half-way through activating the next tab:
// the next tab was made visible but never loaded / focused / announced, i.e. a blank black window with no tab strip (the strip is drawn by the page).
// The fakes below behave like Electron in that respect (the earlier fakes kept `webContents` alive, which is why this was never caught).
const test = require('node:test'), assert = require('node:assert');
const Module = require('module'), path = require('path'), fs = require('fs'), os = require('os');
const ipc = {}, allViews = [];   // allViews also holds the shared toolbar's view (chrome.html), which every window has
const views = { get length() { return pdfViews().length; }, map: (f) => pdfViews().map(f), at: (i) => pdfViews()[i] };
const pdfViews = () => allViews.filter((v) => !(v.webContents && /chrome\.html/.test(v.webContents.url || '')));
class FakeWC {
  constructor(view) { this.view = view; this.h = {}; this.destroyed = false; this.loads = 0; this.js = []; this.focused = 0; this.sent = []; }
  on(e, f) { this.h[e] = f; } send(ch, arg) { if (this.destroyed) throw new Error('Object has been destroyed'); this.sent.push([ch, arg]); }
  focus() { if (this.destroyed) throw new Error('Object has been destroyed'); this.focused++; } isDestroyed() { return this.destroyed; }
  executeJavaScript(js) { if (this.destroyed) throw new Error('Object has been destroyed'); this.js.push(js); return Promise.resolve(js.includes('flush') ? true : js.includes('prepareClose') ? true : undefined); }
  loadURL(u) { this.loads++; this.url = u; return Promise.resolve(); }
  close() { this.destroyed = true; setImmediate(() => { this.view.webContents = undefined; this.h.destroyed && this.h.destroyed(); }); }   // like Electron 42
  setVisualZoomLevelLimits() {} setWindowOpenHandler() {}
}
class FakeView { constructor() { this.webContents = new FakeWC(this); this.visible = true; allViews.push(this); } setBackgroundColor() {} setBounds() {} setVisible(v) { this.visible = v; } }
class FakeWin { constructor() { this.h = {}; this.dead = false; this.contentView = { addChildView() {}, removeChildView() {} }; } on(e, f) { this.h[e] = f; } show() {} focus() {} restore() {} isDestroyed() { return this.dead; } isMinimized() { return false; } isMaximized() { return false; } getContentBounds() { return { width: 100, height: 100 }; } destroy() { this.dead = true; } }
const electron = { BrowserWindow: FakeWin, WebContentsView: FakeView, dialog: {}, ipcMain: { on(e, f) { ipc[e] = f; }, handle() {} } };
const orig = Module._load; Module._load = function (r, ...a) { return r === 'electron' ? electron : orig.call(this, r, ...a); };
const { createTabs } = require('../src/tabs.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uncaught = []; process.on('uncaughtException', (e) => uncaught.push(e));

function setup(files, active) {
  allViews.length = 0; uncaught.length = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-close-'));
  const pdfs = files.map((n) => { const f = path.join(dir, n + '.pdf'); fs.writeFileSync(f, 'x'); return f; });
  if (active !== undefined) fs.writeFileSync(path.join(dir, 'tabs.json'), JSON.stringify({ files: pdfs, active: pdfs[active] }));
  let n = 0; const sess = [];
  const server = { newSession() { const s = { token: 'tok' + String(n++).padStart(3, '0') + 'xxxxxxxxxxxxxxx', cur: null, setCurrent(f) { this.cur = f; return Promise.resolve(); } }; sess.push(s); return s; }, dropSession() {}, urlFor: (s) => 'http://x/?t=' + s.token };
  const store = { paths: { settings: path.join(dir, 's.json') }, addRecent: async () => {} };
  const tabs = createTabs({ server, store, dataDir: dir, windowOptions: { webPreferences: {} }, wirePage() {}, paneInset: 0 });
  return { tabs, pdfs, sess, dir };
}
const lastState = (v) => { const s = v.webContents.sent.filter((x) => x[0] === 'tabs:state'); return s.length ? s[s.length - 1][1] : null; };

test('closing the active tab hands over to a tab that was restored but never loaded (the black-window case)', async () => {
  const { tabs, sess } = setup(['a', 'b', 'c'], 2);          // c is active and loaded; a and b are lazy
  await tabs.start(null); await sleep(30);
  assert.deepEqual(views.map((v) => v.webContents.loads), [0, 0, 1]);
  ipc['tabs:close']({}, sess[2].token.slice(0, 12)); await sleep(80);
  assert.deepEqual(uncaught.map(String), [], 'no exception while handing over');
  assert.equal(pdfViews()[1].webContents.loads, 1, 'the next tab (b) is loaded now, not left blank');
  assert.equal(pdfViews()[1].visible, true); assert.equal(pdfViews()[0].visible, false);
  assert.ok(pdfViews()[1].webContents.focused >= 1, 'the next tab gets keyboard focus');
  const st = lastState(pdfViews()[1]);
  assert.ok(st && st.tabs.length === 2 && st.tabs.find((t) => t.active).title === 'b.pdf', 'the tab strip is republished without the closed tab');
});

test('closing the active tab hands over to a tab that is already loaded', async () => {
  const { tabs, sess, pdfs } = setup(['a', 'b'], undefined);
  await tabs.open(pdfs[0]); await sleep(30); await tabs.open(pdfs[1]); await sleep(1700);
  assert.equal(views.length, 2);
  const before = pdfViews()[0].webContents.focused;
  ipc['tabs:close']({}, sess[1].token.slice(0, 12)); await sleep(80);
  assert.deepEqual(uncaught.map(String), []);
  assert.equal(pdfViews()[0].visible, true);
  assert.ok(pdfViews()[0].webContents.focused > before, 'focus moves to the remaining tab');
  assert.ok(pdfViews()[0].webContents.js.some((j) => j.includes('nrTab.show')), 'the remaining tab is told to show its PDF');
  const st = lastState(pdfViews()[0]);
  assert.ok(st && st.tabs.length === 1 && st.tabs[0].active, 'the strip no longer lists the closed tab');
});
