// One pane: + slides the Library over the PDF without adding a tab or resizing anything. Electron is mocked.
const test = require('node:test'), assert = require('node:assert');
const Module = require('module'), path = require('path'), fs = require('fs'), os = require('os');
const ipc = {}, views = [];
class FakeWC { constructor() { this.h = {}; this.destroyed = false; this.sent = []; } on(e, f) { this.h[e] = f; } send(c, m) { this.sent.push([c, m]); } focus() {} isDestroyed() { return this.destroyed; }
  executeJavaScript() { return Promise.resolve(true); } loadURL(u) { this.url = u; return Promise.resolve(); } close() { this.destroyed = true; setImmediate(() => this.h.destroyed && this.h.destroyed()); } setVisualZoomLevelLimits() {} setWindowOpenHandler() {} }
class FakeView { constructor() { this.webContents = new FakeWC(); this.bounds = null; this.visible = true; views.push(this); } setBackgroundColor() {} setBounds(b) { this.bounds = b; } getBounds() { return this.bounds; } setVisible(v) { this.visible = v; } }
class FakeWin { constructor() { this.h = {}; this.contentView = { addChildView() {}, removeChildView() {} }; } on(e, f) { this.h[e] = f; } show() {} focus() {} restore() {} isDestroyed() { return false; } isMinimized() { return false; } isMaximized() { return false; } getContentBounds() { return { x: 0, y: 0, width: 1000, height: 700 }; } destroy() {} }
const electron = { BrowserWindow: FakeWin, WebContentsView: FakeView, dialog: {}, Menu: { buildFromTemplate: (t) => ({ popup() { electron.lastMenu = t; } }) }, ipcMain: { on(e, f) { ipc[e] = f; }, handle() {} } };
const orig = Module._load; Module._load = function (r, ...a) { return r === 'electron' ? electron : orig.call(this, r, ...a); };
const { createTabs } = require('../src/tabs.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-'));
let n = 0; const sess = [];
const server = { newSession() { const s = { token: 'tok' + String(n++).padStart(3, '0') + 'xxxxxxxxxxxxxxx', cur: null, setCurrent(f) { this.cur = f; return Promise.resolve(); } }; sess.push(s); return s; }, dropSession() {}, urlFor(s, extra) { return 'http://127.0.0.1:1/?t=x' + (extra || ''); } };
const store = { paths: { settings: path.join(dir, 's.json') }, addRecent: async () => {} };
const tabs = createTabs({ server, store, dataDir: dir, windowOptions: { webPreferences: {} }, wirePage() {}, paneInset: 0 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const id = (i) => sess[i].token.slice(0, 12);
const pdf = (name) => { const p = path.join(dir, name); fs.writeFileSync(p, 'x'); return p; };
const special = /chrome\.html|divider\.html|dropzones\.html|shelf=1/;
const tv = () => views.filter((v) => !special.test(v.webContents.url || ''));   // the PDF panes, in the order they were opened
const wc = (i) => tv()[i].webContents;
const chromeView = () => views.find((v) => /chrome\.html/.test(v.webContents.url || ''));
const dividers = () => views.filter((v) => /divider\.html/.test(v.webContents.url || '') && v.visible);
const stripOf = (i) => { const s = wc(i).sent.filter(([c]) => c === 'tabs:state'); return s.length ? s[s.length - 1][1].tabs : null; };
const drag = (who, dragId, x, y) => ipc['tabdrag:start']({ sender: wc(who) }, { id: dragId, x, y });
const drop = (who, x, y) => ipc['tabdrag:end']({ sender: wc(who) }, { x, y });
const shown = () => tv().filter((v) => v.visible);


test('one pane: + opens the Library over the PDF, with no new tab and no resize', async () => {
  await tabs.open(pdf('a.pdf')); await sleep(30);
  const a = tv()[0], before = JSON.stringify(a.bounds);
  ipc['tabs:new']({ sender: a.webContents }); await sleep(20);
  const sh = views.find((v) => /shelf=1/.test(v.webContents.url || ''));
  sh.webContents.h['did-finish-load'](); await sleep(30);
  assert.deepEqual(sh.bounds, { x: 0, y: 0, width: 1000, height: 700 });
  assert.equal(tv().length, 1);
  assert.equal(JSON.stringify(a.bounds), before);
});
