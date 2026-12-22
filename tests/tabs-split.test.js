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
const server = { newSession() { const s = { token: 'tok' + String(n++).padStart(3, '0') + 'xxxxxxxxxxxxxxx', cur: null, setCurrent(f) { this.cur = f; return Promise.resolve(); } }; sess.push(s); return s; }, dropSession() {}, urlFor(_s, extra) { return 'http://127.0.0.1:1/?t=x' + (extra || ''); } };
const store = { paths: { settings: path.join(dir, 's.json') }, addRecent: async () => {} };
const tabs = createTabs({ server, store, dataDir: dir, windowOptions: { webPreferences: {} }, wirePage() {}, paneInset: 0 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const id = (i) => sess[i].token.slice(0, 12);
const pdf = (name) => { const p = path.join(dir, name); fs.writeFileSync(p, 'x'); return p; };
const special = /chrome\.html|divider\.html|dropzones\.html/;
const tv = () => views.filter((v) => !special.test(v.webContents.url || ''));   // the PDF panes, in the order they were opened
const wc = (i) => tv()[i].webContents;
const chromeView = () => views.find((v) => /chrome\.html/.test(v.webContents.url || ''));
const dividers = () => views.filter((v) => /divider\.html/.test(v.webContents.url || '') && v.visible);
const stripOf = (i) => { const s = wc(i).sent.filter(([c]) => c === 'tabs:state'); return s.length ? s[s.length - 1][1].tabs : null; };
const drag = (who, dragId, x, y) => ipc['tabdrag:start']({ sender: wc(who) }, { id: dragId, x, y });
const drop = (who, x, y) => ipc['tabdrag:end']({ sender: wc(who) }, { x, y });
const shown = () => tv().filter((v) => v.visible);

test('two tabs share one pane and one strip; dragging one to the right edge makes a second pane with its own strip', async () => {
  await tabs.open(pdf('a.pdf')); await tabs.open(pdf('b.pdf')); await sleep(30);
  assert.equal(tv().length, 2);
  assert.equal(stripOf(1).length, 2, 'both tabs are in the one strip'); assert.equal(stripOf(0).length, 2);
  assert.ok(chromeView() && chromeView().visible, 'a single pane already has the shared toolbar: it is the only toolbar a PDF page ever has');
  assert.ok(wc(0).sent.some(([c, m]) => c === 'tabs:pane' && m.split === true && m.multi === false), 'alone, a page still hands its toolbar to the shared one (split), but is not one of several (multi)');
  assert.ok(tv().every((v) => /[?&]split=1/.test(v.webContents.url || '')), 'every PDF page is loaded as a pane: it never draws a toolbar of its own');
  drag(1, id(0), 900, 300); drop(1, 900, 300); await sleep(300);   // a goes to the right of b (the page you are in)
  const [a, b] = tv();
  assert.ok(a.bounds.x > b.bounds.x, 'a is on the right');
  assert.equal(shown().length, 2, 'every pane shows its tab');
  assert.deepEqual(stripOf(0).map((t) => t.id), [id(0)], 'a pane has only its own tabs in its strip');
  assert.deepEqual(stripOf(1).map((t) => t.id), [id(1)]);
  const bar = chromeView();
  assert.ok(bar && bar.visible, 'now there is one shared toolbar');
  assert.equal(bar.bounds.x, 0); assert.equal(bar.bounds.width, 1000); assert.equal(bar.bounds.y, 0);
  assert.equal(a.bounds.y, bar.bounds.height); assert.equal(b.bounds.y, bar.bounds.height);
  assert.equal(b.bounds.x + b.bounds.width + 8, a.bounds.x, 'one gap between panes');
  assert.equal(a.bounds.x + a.bounds.width, 1000);
  assert.ok(wc(0).sent.some(([c, m]) => c === 'tabs:pane' && m.split === true), 'each page is told it is one of several panes');
  assert.equal(dividers().length, 1);
});

test('there is no handle on the divider any more: the only extra views are the toolbar, the dividers and the drop layer', () => {
  for (const v of views) assert.ok(!/divhandle/.test(v.webContents.url || ''));
  assert.equal(typeof ipc['handle:open'], 'undefined'); assert.equal(typeof ipc['split:hover'], 'undefined');
});

test('the divider resizes the panes and double-click makes them equal again', async () => {
  const [a, b] = tv(), div = dividers()[0];
  assert.equal(div.bounds.x, b.bounds.x + b.bounds.width); assert.equal(div.bounds.width, 8);
  const before = b.bounds.width;
  ipc['split:drag']({ sender: div.webContents }, { phase: 'start', screenX: 500 });
  ipc['split:drag']({ sender: div.webContents }, { phase: 'move', screenX: 620 });
  ipc['split:drag']({ sender: div.webContents }, { phase: 'end' }); await sleep(30);
  assert.equal(b.bounds.width, before + 120); assert.equal(a.bounds.x + a.bounds.width, 1000);
  ipc['split:drag']({ sender: div.webContents }, { phase: 'reset' });
  assert.ok(Math.abs(a.bounds.width - b.bounds.width) <= 1);
});

test('the shared toolbar works on the pane you last clicked', async () => {
  const bar = chromeView(), a = wc(0), b = wc(1);
  const msg = { t: 'click', root: 'bar', path: [1], tag: 'BUTTON', focus: true };
  const asked = (w) => w.sent.filter(([c]) => c === 'split:relay').length;
  const [a0, b0] = [asked(a), asked(b)];
  a.h.focus(); await sleep(5);
  ipc['chrome:relay']({ sender: bar.webContents }, msg);
  assert.equal(asked(a), a0 + 1); assert.equal(asked(b), b0);
  ipc['chrome:relay']({ sender: b }, msg);   // a pane may not drive the toolbar relay
  assert.equal(asked(a), a0 + 1);
  b.h.focus(); await sleep(5);
  ipc['chrome:relay']({ sender: bar.webContents }, msg);
  assert.equal(asked(b), b0 + 1, 'after clicking the other pane the clicks go there');
});

test('the toolbar reports its height and the panes move to fit it', async () => {
  const bar = chromeView(), [a, b] = tv();
  ipc['chrome:height']({ sender: bar.webContents }, 64); await sleep(5);
  assert.equal(bar.bounds.height, 64); assert.equal(a.bounds.y, 64); assert.equal(b.bounds.y, 64);
  ipc['chrome:height']({ sender: a.webContents }, 50);   // ignored: not the toolbar
  assert.equal(bar.bounds.height, 64);
});

test('+ in a pane\'s strip adds a tab to that pane only', async () => {
  const [a, b] = tv();
  ipc['tabs:new']({ sender: a.webContents }); await sleep(60);
  assert.equal(tv().length, 3);
  const fresh = tv()[2];
  assert.equal(stripOf(0).length, 2, 'a\'s pane has two tabs'); assert.equal(stripOf(1).length, 1, 'b\'s pane still has one');
  assert.equal(JSON.stringify(fresh.bounds), JSON.stringify(a.bounds), 'the new tab fills a\'s pane');
  assert.equal(fresh.visible, true); assert.equal(a.visible, false, 'a is behind it now');
  // switching back inside the pane
  ipc['tabs:select']({ sender: fresh.webContents }, id(0)); await sleep(10);
  assert.equal(a.visible, true); assert.equal(fresh.visible, false);
  assert.equal(b.visible, true, 'the other pane is left alone');
});

test('Ctrl+Tab goes round the tabs of the pane you are in only', async () => {
  const [a, b, c] = tv();
  a.webContents.h.focus(); await sleep(5);
  const press = (shift) => { let stopped = false; a.webContents.h['before-input-event']({ preventDefault() { stopped = true; } }, { type: 'keyDown', key: 'Tab', control: true, shift: !!shift }); return stopped; };
  assert.equal(press(), true); await sleep(10);
  assert.equal(c.visible, true); assert.equal(a.visible, false); assert.equal(b.visible, true, 'b is not part of a\'s pane');
  press(); await sleep(10);
  assert.equal(a.visible, true); assert.equal(c.visible, false);
});

test('closing the last tab of a pane closes the pane: the others take its space', async () => {
  const [a, b, c] = tv();
  ipc['tabs:close']({ sender: b.webContents }, id(1)); await sleep(300);
  assert.equal(dividers().length, 0, 'no divider left');
  const bar = chromeView(); assert.equal(bar.visible, true, 'one pane again: the shared toolbar stays, it is the only toolbar');
  const alive = tv().filter((v) => !v.webContents.destroyed);
  assert.equal(alive.length, 2);
  for (const v of alive) assert.deepEqual(v.bounds, { x: 0, y: bar.bounds.height, width: 1000, height: 700 - bar.bounds.height }, 'alone, it fills the window under the shared toolbar');
  assert.equal(stripOf(0).length, 2, 'the strip lists both tabs again');
});

test('at most four panes: Ctrl+\\ makes a new pane beside the one you are in, and a fifth is refused', async () => {
  const live = () => tv().filter((v) => !v.webContents.destroyed && v.visible);
  const press = () => { const w = live()[0].webContents; w.h['before-input-event']({ preventDefault() {} }, { type: 'keyDown', key: '\\', control: true }); return sleep(300); };
  assert.equal(live().length, 1);
  await press(); assert.equal(live().length, 2);
  await press(); await press(); assert.equal(live().length, 4);
  const sum = live().reduce((t, v) => t + v.bounds.width, 0) + 3 * 8;
  assert.equal(sum, 1000, 'four panes and three gaps fill the row');
  const w = live()[0].webContents, before = w.sent.length;
  await press();
  assert.equal(live().length, 4, 'the fifth is refused');
  assert.ok(w.sent.length >= before);
});
