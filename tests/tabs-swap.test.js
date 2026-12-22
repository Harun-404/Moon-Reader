// Switching tabs: the tab on screen stays until the new one is ready underneath. Electron is mocked.
const test = require('node:test'), assert = require('node:assert');
const Module = require('module'), path = require('path'), fs = require('fs'), os = require('os');
const ipc = {}, views = [];
class FakeWC { constructor() { this.h = {}; this.destroyed = false; this.sent = []; } on(e, f) { this.h[e] = f; } send(c, m) { this.sent.push([c, m]); } focus() {} isDestroyed() { return this.destroyed; }
  executeJavaScript(js) { (this.js = this.js || []).push(js); return /painted|requestAnimationFrame/.test(js) ? new Promise((r) => setTimeout(() => r(true), this.slow || 0)) : Promise.resolve(true); } loadURL(u) { this.url = u; return Promise.resolve(); } close() { this.destroyed = true; setImmediate(() => this.h.destroyed && this.h.destroyed()); } setVisualZoomLevelLimits() {} setWindowOpenHandler() {} }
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


test('switching tabs: the old tab stays on screen until the new one has painted, then it goes', async () => {
  await tabs.open(pdf('a.pdf')); await sleep(30);
  await tabs.open(pdf('b.pdf')); await sleep(60);
  const [a, b] = tv();
  assert.equal(b.visible, true); assert.equal(a.visible, false, 'b is on screen alone');
  b.webContents.slow = 80;   // its picture takes a moment
  a.webContents.slow = 80;
  ipc['tabs:select']({ sender: b.webContents }, id(0)); await sleep(20);   // back to a (it was hidden: it has to paint again)
  assert.equal(a.visible, true, 'the new tab is shown underneath');
  assert.equal(b.visible, true, 'the old tab is still on screen on top of it');
  await sleep(200);
  assert.equal(b.visible, false, 'the old tab goes once the new one is ready');
  assert.equal(a.visible, true);
  assert.ok(a.webContents.js.some((j) => /mrTab.show/.test(j)), 'its fade-in starts only now');
});

test('switching quickly: only the last tab ends up on screen, nothing stays stuck on top', async () => {
  await tabs.open(pdf('c.pdf')); await sleep(60);
  const [a, b, c] = tv();
  for (const x of [a, b, c]) x.webContents.slow = 60;
  ipc['tabs:select']({ sender: c.webContents }, id(0)); ipc['tabs:select']({ sender: c.webContents }, id(1)); ipc['tabs:select']({ sender: c.webContents }, id(0));
  await sleep(300);
  assert.deepEqual(tv().map((v) => v.visible), [true, false, false], 'a alone');
});
