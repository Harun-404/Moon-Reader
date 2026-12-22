// Panes like Obsidian's: each pane has its own tabs, panes share one toolbar, dividers resize them. Electron is mocked.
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


test('right-clicking the Library button opens the Library in a pane below the current one', async () => {
  await tabs.open(pdf('a.pdf')); await sleep(30);
  const a = tv()[0];
  assert.ok(chromeView() && chromeView().visible, 'a single pane already has the shared toolbar: it is the only toolbar');
  ipc['tabs:library']({ sender: a.webContents }); await sleep(300);
  assert.equal(tv().length, 2);
  const lib = tv()[1];
  assert.ok(lib.bounds.y > a.bounds.y, 'the Library is below');
  assert.equal(lib.bounds.width, 1000); assert.equal(a.bounds.width, 1000);
  assert.ok(chromeView().visible, 'two panes share a toolbar');
  assert.equal(lib.visible, true); assert.equal(a.visible, true);
});

const shelfView = () => views.find((v) => /shelf=1/.test(v.webContents.url || ''));
const boxes = () => JSON.stringify([...tv().filter((v) => !v.webContents.destroyed).map((v) => v.bounds), chromeView().bounds]);

test('side by side, the Library is a view of its own on top: no pane, no toolbar is touched', async () => {
  const [a] = tv(), before = boxes(), sentBefore = a.webContents.sent.length;
  ipc['shelf:open']({ sender: a.webContents }); await sleep(20);
  const sh = shelfView();
  assert.ok(sh, 'the Library view is made');
  assert.equal(sess[sess.length - 1].shelf, true, 'with a session of its own');
  assert.match(sh.webContents.url, /shelf=1/);
  sh.webContents.h['did-finish-load'](); await sleep(30);   // its page has loaded
  assert.equal(sess[sess.length - 1].shelfFor, sess[0], 'that shows the pane it was opened from as the open PDF');
  assert.deepEqual(sh.bounds, { x: 0, y: 0, width: 1000, height: 700 }, 'it covers the whole window');
  assert.equal(boxes(), before, 'no pane or toolbar changed size or place');
  assert.ok(!a.webContents.sent.slice(sentBefore).some(([c]) => c === 'tabs:pane'), 'the pane page is not even told');
  assert.deepEqual(sh.webContents.sent.find(([c]) => c === 'shelf:show')[1], { has: true, id: undefined }, 'the page is told to slide in');
  ipc['shelf:closed']({ sender: sh.webContents }); await sleep(20);
  assert.equal(sh.bounds.x, -20000, 'closed: parked outside the window, not destroyed');
  assert.equal(boxes(), before);
});

test('a PDF chosen on the Library view: the same PDF only closes it, another one opens as a new tab in that pane after which it leaves', async () => {
  const [a] = tv(), sh = shelfView(), shelfSess = sess.find((x) => x.shelf);
  ipc['shelf:open']({ sender: a.webContents }); await sleep(30);
  sh.webContents.sent.length = 0;
  assert.equal(tabs.route(shelfSess, sess[0].cur, 0), true, 'back to the PDF that is open: handled');
  assert.equal(tv().filter((v) => !v.webContents.destroyed).length, 2, 'no new tab');
  ipc['shelf:closed']({ sender: sh.webContents }); await sleep(10);
  ipc['shelf:open']({ sender: a.webContents }); await sleep(30);
  sh.webContents.sent.length = 0;
  assert.equal(tabs.route(shelfSess, pdf('c.pdf'), 0), 'hold', 'a new PDF: the Library stays until it is on screen');
  await sleep(200);
  assert.equal(tv().filter((v) => !v.webContents.destroyed).length, 3, 'a new tab was made');
  assert.ok(sh.webContents.sent.some(([c]) => c === 'shelf:hide'), 'then the Library is asked to slide away');
  ipc['shelf:closed']({ sender: sh.webContents }); await sleep(10);
  assert.equal(sh.bounds.x, -20000);
  const extra = sess[sess.length - 1];
  ipc['tabs:close']({ sender: tv()[1].webContents }, extra.token.slice(0, 12)); await sleep(300);
  ipc['tabs:close']({ sender: tv()[1].webContents }, id(1)); await sleep(300);   // back to a single pane for the next test
});

test('a PDF opened from the Library pane opens in THAT pane, not in the one above', async () => {
  ipc['tabs:library']({ sender: tv().find((v) => !v.webContents.destroyed).webContents }); await sleep(300);
  const liveTabs = () => tv().filter((v) => !v.webContents.destroyed);
  const [a, lib] = liveTabs(), libSess = sess[sess.length - 1];
  assert.equal(libSess.cur, null);
  // a different PDF: the shelf's own page opens it in place (route says "not mine")
  assert.equal(tabs.route(libSess, pdf('other.pdf')), false);
  assert.equal(liveTabs().length, 2, 'no extra tab, nothing opened in the upper pane');
  // a PDF that is already open above: it moves into the Library pane instead of staying up there
  const aFile = sess[0].cur;
  assert.equal(tabs.route(libSess, aFile), true); await sleep(300);
  const live = tv().filter((v) => !v.webContents.destroyed);
  assert.equal(live.length, 1, 'the empty Library tab is gone and a is the only tab');
  assert.equal(live[0], a);
  assert.deepEqual(a.bounds, { x: 0, y: 42, width: 1000, height: 658 }, 'alone again: it fills the window under the shared toolbar');
});

test('panes snap into place in one step (no resize animation) and a new pane waits until its page has loaded', async () => {
  const liveTabs = () => tv().filter((v) => !v.webContents.destroyed);
  const a = liveTabs()[0], steps = [];
  const set = a.setBounds.bind(a); a.setBounds = (b) => { steps.push(b); set(b); };
  ipc['tabs:library']({ sender: a.webContents }); await sleep(300);
  assert.ok(steps.length <= 3, 'one resize (plus at most a repeat), not a run of animation frames: ' + steps.length);
  assert.equal(liveTabs().length, 2);
  assert.equal(liveTabs()[1].bounds.y > a.bounds.y, true);
});
