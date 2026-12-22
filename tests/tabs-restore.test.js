'use strict';
// Tabs restored at launch are created but not loaded; each one loads the moment it is first shown.
const test = require('node:test'), assert = require('node:assert');
const Module = require('module'), path = require('path'), fs = require('fs'), os = require('os');
const ipc = {}, allViews = [];   // allViews also holds the shared toolbar's view (chrome.html), which every window has
const views = { get length() { return pdfViews().length; }, map: (f) => pdfViews().map(f), at: (i) => pdfViews()[i] };
const pdfViews = () => allViews.filter((v) => !(v.webContents && /chrome\.html/.test(v.webContents.url || '')));
class FakeWC { constructor() { this.h = {}; this.destroyed = false; this.loads = 0; this.js = []; } on(e, f) { this.h[e] = f; } send() {} focus() {} isDestroyed() { return this.destroyed; }
  executeJavaScript(js) { this.js.push(js); return Promise.resolve(js.includes('flush') ? true : undefined); } loadURL(u) { this.loads++; this.url = u; return Promise.resolve(); }
  close() { this.destroyed = true; setImmediate(() => this.h.destroyed && this.h.destroyed()); } setVisualZoomLevelLimits() {} setWindowOpenHandler() {} }
class FakeView { constructor() { this.webContents = new FakeWC(); this.visible = true; allViews.push(this); } setBackgroundColor() {} setBounds() {} setVisible(v) { this.visible = v; } }
let win;
class FakeWin { constructor() { win = this; this.h = {}; this.dead = false; this.contentView = { addChildView() {}, removeChildView() {} }; } on(e, f) { this.h[e] = f; } show() {} focus() {} restore() {} isDestroyed() { return this.dead; } isMinimized() { return false; } isMaximized() { return false; } getContentBounds() { return { width: 100, height: 100 }; } destroy() { this.dead = true; } }
const electron = { BrowserWindow: FakeWin, WebContentsView: FakeView, dialog: {}, ipcMain: { on(e, f) { ipc[e] = f; }, handle() {} } };
const orig = Module._load; Module._load = function (r, ...a) { return r === 'electron' ? electron : orig.call(this, r, ...a); };
const { createTabs } = require('../src/tabs.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('restored tabs load lazily: only the active one at launch, the others when selected', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-tabs-'));
  const pdfs = ['a', 'b', 'c'].map((n) => { const f = path.join(dir, n + '.pdf'); fs.writeFileSync(f, 'x'); return f; });
  fs.writeFileSync(path.join(dir, 'tabs.json'), JSON.stringify({ files: pdfs, active: pdfs[1] }));
  let n = 0; const sess = [], recent = [];
  const server = { newSession() { const s = { token: 'tok' + String(n++).padStart(3, '0') + 'xxxxxxxxxxxxxxx', cur: null, setCurrent(f) { this.cur = f; return Promise.resolve(); } }; sess.push(s); return s; }, dropSession() {}, urlFor: (s) => 'http://x/?t=' + s.token };
  const store = { paths: { settings: path.join(dir, 's.json') }, addRecent: async (f) => { recent.push(f); } };
  const tabs = createTabs({ server, store, dataDir: dir, windowOptions: { webPreferences: {} }, wirePage() {}, paneInset: 0 });
  await tabs.start(null); await sleep(30);
  assert.equal(views.length, 3, 'a tab exists for every restored file (the strip shows them all)');
  assert.deepEqual(views.map((v) => v.webContents.loads), [0, 1, 0], 'only the active tab (b) was loaded');
  assert.deepEqual(views.map((v) => v.visible), [false, true, false]);
  assert.deepEqual(recent, [pdfs[1]], 'only the loaded tab counts as "just opened"');
  ipc['tabs:select']({}, sess[0].token.slice(0, 12)); await sleep(20);
  assert.deepEqual(views.map((v) => v.webContents.loads), [1, 1, 0], 'selecting tab a loads it now');
  ipc['tabs:select']({}, sess[1].token.slice(0, 12)); ipc['tabs:select']({}, sess[0].token.slice(0, 12)); await sleep(20);
  assert.deepEqual(views.map((v) => v.webContents.loads), [1, 1, 0], 'switching back and forth never reloads a tab');
  ipc['tabs:close']({}, sess[2].token.slice(0, 12)); await sleep(40);    // close a tab that was never loaded
  assert.ok(!pdfViews()[2].webContents.js.some((j) => j.includes('flush')), 'nothing to flush in a tab that never loaded');
  assert.ok(pdfViews()[2].webContents.destroyed && !win.isDestroyed(), 'it closes without touching the other tabs or the window');
});
