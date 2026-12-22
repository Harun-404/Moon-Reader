// Dragging a tab onto another strip, the middle of a pane, or a pane's edge; dropping a PDF on an edge; moving to a new window. Electron is mocked.
const test = require('node:test'), assert = require('node:assert');
const Module = require('module'), path = require('path'), fs = require('fs'), os = require('os');
const ipc = {}, views = [];
class FakeWC { constructor() { this.h = {}; this.destroyed = false; this.sent = []; } on(e, f) { this.h[e] = f; } send(c, m) { this.sent.push([c, m]); } focus() {} isDestroyed() { return this.destroyed; }
  executeJavaScript() { return Promise.resolve(true); } loadURL(u) { this.url = u; return Promise.resolve(); } close() { this.destroyed = true; setImmediate(() => this.h.destroyed && this.h.destroyed()); } setVisualZoomLevelLimits() {} setWindowOpenHandler() {} }
class FakeView { constructor() { this.webContents = new FakeWC(); this.bounds = null; this.visible = true; views.push(this); } setBackgroundColor() {} setBounds(b) { this.bounds = b; } setVisible(v) { this.visible = v; } getBounds() { return this.bounds; } }
const wins = [];
class FakeWin { constructor(o) { wins.push(this); this.opts = o; this.h = {}; this.contentView = { addChildView() {}, removeChildView() {} }; } on(e, f) { this.h[e] = f; } show() {} focus() {} restore() {} isDestroyed() { return false; } isMinimized() { return false; } isMaximized() { return false; } getContentBounds() { return { x: 0, y: 0, width: 1000, height: 700 }; } getBounds() { return { x: 100, y: 100, width: 1000, height: 700 }; } destroy() {} }
const electron = { BrowserWindow: FakeWin, WebContentsView: FakeView, dialog: {}, Menu: { buildFromTemplate: (t) => ({ popup() { electron.lastMenu = t; } }) }, ipcMain: { on(e, f) { ipc[e] = f; }, handle() {} } };
const orig = Module._load; Module._load = function (r, ...a) { return r === 'electron' ? electron : orig.call(this, r, ...a); };
const { createTabs } = require('../src/tabs.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-'));
let n = 0; const sess = [];
const server = { newSession() { const s = { token: 'tok' + String(n++).padStart(3, '0') + 'xxxxxxxxxxxxxxx', cur: null, setCurrent(f) { this.cur = f; return Promise.resolve(); } }; sess.push(s); return s; }, dropSession() {}, urlFor() { return 'http://127.0.0.1:1/?t=x'; } };
const store = { paths: { settings: path.join(dir, 's.json') }, addRecent: async () => {} };
const tabs = createTabs({ server, store, dataDir: dir, windowOptions: { webPreferences: {} }, wirePage() {}, paneInset: 0 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const id = (i) => sess[i].token.slice(0, 12);
const pdf = (name) => { const p = path.join(dir, name); fs.writeFileSync(p, 'x'); return p; };
const special = /chrome\.html|divider\.html|dropzones\.html/;
const tv = () => views.filter((v) => !special.test(v.webContents.url || ''));
const overlay = () => views.find((v) => /dropzones\.html/.test(v.webContents.url || ''));
const dividers = () => views.filter((v) => /divider\.html/.test(v.webContents.url || '') && v.visible);
const lastState = () => { const s = overlay().webContents.sent.filter(([c]) => c === 'tabdrag:state'); return s[s.length - 1][1]; };
const wc = (i) => tv()[i].webContents;
const drag = (who, dragId, x, y, endAt) => {
  ipc['tabdrag:start']({ sender: wc(who) }, { id: dragId, x, y });
  const st = lastState();
  if (endAt) { ipc['tabdrag:move']({ sender: wc(who) }, { x: endAt[0], y: endAt[1] }); }
  return st;
};
const drop = (who, x, y) => ipc['tabdrag:end']({ sender: wc(who) }, { x, y });

const alive = () => tv().filter((v) => !v.webContents.destroyed);
const shown = () => alive().filter((v) => v.visible);
const rects = (who, list) => ipc['tabs:rects']({ sender: wc(who) }, list);

test('dragging a tab over a pane shows what it would do: the strip, the middle, or an edge half', async () => {
  await tabs.open(pdf('a.pdf')); await tabs.open(pdf('b.pdf')); await sleep(30);   // both are in one pane, b showing
  drag(1, id(0), 900, 300);
  assert.equal(lastState().zone, 'right');
  assert.deepEqual(lastState().rect, { x: 500, y: 78, width: 500, height: 622 });   // below the shared toolbar (42) and the pane's strip (36)
  assert.equal(overlay().visible, true);
  ipc['tabdrag:move']({ sender: wc(1) }, { x: 100, y: 300 }); assert.equal(lastState().zone, 'left');
  ipc['tabdrag:move']({ sender: wc(1) }, { x: 500, y: 100 }); assert.equal(lastState().zone, 'top');
  ipc['tabdrag:move']({ sender: wc(1) }, { x: 500, y: 690 }); assert.equal(lastState().zone, 'bottom');
  ipc['tabdrag:move']({ sender: wc(1) }, { x: 500, y: 368 }); assert.equal(lastState().zone, null, 'the middle of its own pane: nothing to do');
  ipc['tabdrag:move']({ sender: wc(1) }, { x: 500, y: 52 }); assert.equal(lastState().zone, 'tabs', 'over the strip');
  ipc['tabdrag:cancel']({ sender: wc(1) });
  assert.equal(overlay().visible, false); assert.equal(lastState(), null);
});

test('dropping on an edge gives the tab a pane of its own there; a pane can sit above another', async () => {
  drag(1, id(0), 900, 300); drop(1, 900, 300); await sleep(300);   // a to the right of b
  const [a, b] = tv();
  assert.ok(a.bounds.x > b.bounds.x, 'a landed on the right of b');
  assert.equal(a.bounds.y, b.bounds.y); assert.equal(a.bounds.x + a.bounds.width, 1000);
  await tabs.open(pdf('c.pdf')); await sleep(40);   // opened in the pane you are in: a's
  const c = tv()[2];
  assert.equal(JSON.stringify(c.bounds), JSON.stringify(a.bounds));
  const r = a.bounds;
  drag(2, id(0), r.x + r.width / 2, 690); drop(2, r.x + r.width / 2, 690); await sleep(300);   // a (behind c) to the bottom of that pane
  assert.ok(a.bounds.y > c.bounds.y, 'a is under c'); assert.equal(a.bounds.x, c.bounds.x); assert.equal(a.bounds.width, c.bounds.width);
  assert.equal(b.bounds.height, c.bounds.height + 8 + a.bounds.height, 'b keeps the whole left column');
  assert.equal(dividers().length, 2);
});

test('the divider between stacked panes drags up and down', async () => {
  const [a, b, c] = tv();
  const horizontal = dividers().find((v) => v.bounds.height === 8);
  const before = c.bounds.height;
  ipc['split:drag']({ sender: horizontal.webContents }, { phase: 'start', screenX: 700, screenY: 300 });
  ipc['split:drag']({ sender: horizontal.webContents }, { phase: 'move', screenX: 700, screenY: 360 });
  ipc['split:drag']({ sender: horizontal.webContents }, { phase: 'end' }); await sleep(30);
  assert.equal(c.bounds.height, before + 60);
  assert.equal(a.bounds.y + a.bounds.height, 700, 'a still reaches the bottom of the window');
  assert.ok(horizontal.webContents.sent.some(([ch, m]) => ch === 'divider:dir' && m === 'col'));
  ipc['split:drag']({ sender: horizontal.webContents }, { phase: 'reset' });
  assert.ok(Math.abs(c.bounds.height - a.bounds.height) <= 1);
});

test('over the middle of another pane a tab joins that pane, and the pane it left closes', async () => {
  const [a, b, c] = tv();   // b: left pane, alone. c over a: right column.
  drag(0, id(1), a.bounds.x + 200, a.bounds.y + 200);   // (page 0 drives the drag; any strip may)
  assert.equal(lastState().zone, 'center');
  assert.deepEqual(lastState().rect.y, a.bounds.y + 36);
  drop(0, a.bounds.x + 200, a.bounds.y + 200); await sleep(300);
  assert.equal(JSON.stringify(b.bounds), JSON.stringify(a.bounds), 'b now fills a\'s pane and shows');
  assert.equal(b.visible, true); assert.equal(a.visible, false);
  assert.equal(c.bounds.width, 1000, 'the left pane is gone: the column fills the window');
  assert.equal(dividers().length, 1);
});

test('a tab can be moved along inside its own strip, and the strip reports where the tabs are', async () => {
  const [a, b] = tv();   // one pane: a, b (b showing); c in the pane above
  rects(1, [{ id: id(0), x: 8, w: 190 }, { id: id(1), x: 200, w: 190 }]);
  const st = () => { const s = b.webContents.sent.filter(([ch]) => ch === 'tabs:state'); return s[s.length - 1][1].tabs.map((t) => t.id); };
  assert.deepEqual(st(), [id(0), id(1)]);
  drag(1, id(1), b.bounds.x + 20, b.bounds.y + 10);
  const s = lastState();
  assert.equal(s.zone, 'tabs'); assert.equal(s.mark.x, b.bounds.x + 8, 'the mark is before the first tab');
  drop(1, b.bounds.x + 20, b.bounds.y + 10); await sleep(40);
  assert.deepEqual(st(), [id(1), id(0)], 'b moved in front of a');
  rects(1, [{ id: id(1), x: 8, w: 190 }, { id: id(0), x: 200, w: 190 }]);
  drag(1, id(1), b.bounds.x + 900, b.bounds.y + 10); drop(1, b.bounds.x + 900, b.bounds.y + 10); await sleep(40);
  assert.deepEqual(st(), [id(0), id(1)], 'dropped past the last tab: it goes to the end');
});

test('releasing where nothing would change, or pressing Escape, changes nothing', async () => {
  await sleep(300);   // let the last move finish
  const before = JSON.stringify(tv().map((v) => v.bounds));
  const [a] = tv();
  const mx = a.bounds.x + a.bounds.width / 2, my = a.bounds.y + 36 + (a.bounds.height - 36) / 2;
  drag(1, id(1), mx, my); drop(1, mx, my); await sleep(10);   // its own pane's middle
  assert.equal(JSON.stringify(tv().map((v) => v.bounds)), before);
  drag(1, id(1), 900, 200); ipc['tabdrag:cancel']({ sender: wc(1) }); await sleep(10);
  assert.equal(JSON.stringify(tv().map((v) => v.bounds)), before); assert.equal(overlay().visible, false);
  ipc['tabdrag:move']({ sender: wc(1) }, { x: 10, y: 10 });   // no drag running: ignored
  ipc['tabdrag:end']({ sender: wc(1) }, { x: 900, y: 200 });
  assert.equal(JSON.stringify(tv().map((v) => v.bounds)), before);
});

test('only the tab strips may drive a drag', async () => {
  const stranger = new FakeWC();
  const sent = overlay().webContents.sent.length;
  ipc['tabdrag:start']({ sender: stranger }, { id: id(0), x: 900, y: 200 });
  assert.equal(overlay().webContents.sent.length, sent); assert.equal(overlay().visible, false);
});

test('the right-click menu of a tab has Obsidian\'s entries', async () => {
  ipc['tabs:menu']({ sender: wc(1) }, id(1));
  const labels = electron.lastMenu.filter((m) => m.label).map((m) => m.label);
  assert.deepEqual(labels, ['Split right', 'Split down', 'Open in new window', 'Close tab', 'Close other tabs']);
  const right = electron.lastMenu.find((m) => m.label === 'Split right');
  assert.equal(right.enabled, true);
  right.click(); await sleep(300);
  assert.equal(shown().length, 3, 'b got a pane of its own, beside the one it was in');
  assert.ok(tv()[1].bounds.x > 0 || tv()[1].bounds.width < 1000);
});

test('a PDF dropped on a pane edge opens in a pane of its own on that side', async () => {
  const c = tv()[2];
  ipc['tabs:place']({ sender: c.webContents }, 'left');
  const s = sess.find((x) => x.token.startsWith(id(2)));
  assert.equal(tabs.route(s, pdf('e.pdf')), true); await sleep(80);
  const e = tv()[3];
  assert.ok(e, 'a new tab was created');
  assert.ok(e.bounds.x < c.bounds.x || e.bounds.y < c.bounds.y, 'it sits beside the pane it was dropped on');
  assert.equal(shown().length, 4);
});

test('a PDF that is already open moves to the side it was dropped on instead of opening twice', async () => {
  const before = tv().length;
  const a = tv()[0], c = tv()[2];
  ipc['tabs:place']({ sender: c.webContents }, 'bottom');
  assert.equal(tabs.route(sess.find((x) => x.token.startsWith(id(2))), path.join(dir, 'a.pdf')), true); await sleep(40);
  assert.equal(tv().length, before, 'no new tab');
  assert.ok(a.visible);
});

test('a side that was never used up is forgotten: the next open is an ordinary one', async () => {
  const c = tv()[2], before = tv().length;
  ipc['tabs:place']({ sender: c.webContents }, 'left'); ipc['tabs:place']({ sender: c.webContents }, null);
  tabs.route(sess.find((x) => x.token.startsWith(id(2))), pdf('f.pdf')); await sleep(60);
  assert.equal(tv().length, before + 1);
});

test('a fifth pane is refused, but tabs can still be moved between the four', async () => {
  const panes = shown().length;
  assert.equal(panes, 4);
  const hidden = alive().find((v) => !v.visible);
  const i = tv().indexOf(hidden), who = tv().indexOf(shown()[0]);
  const other = shown().find((v) => JSON.stringify(v.bounds) !== JSON.stringify(hidden.bounds));   // a pane that is not the one the hidden tab is in
  drag(who, id(i), other.bounds.x + other.bounds.width - 4, other.bounds.y + 36 + (other.bounds.height - 36) / 2);   // the right edge of a pane
  const st = lastState();
  assert.equal(st.zone, null); assert.match(st.note, /Up to 4/);
  ipc['tabdrag:cancel']({ sender: wc(who) });
  drag(who, id(i), other.bounds.x + other.bounds.width / 2, other.bounds.y + 36 + (other.bounds.height - 36) / 2);
  assert.equal(lastState().zone, 'center'); ipc['tabdrag:cancel']({ sender: wc(who) });
});

test('letting go of a tab outside the window moves its PDF to a window of its own', async () => {
  const winsBefore = wins.length, sessBefore = sess.length;
  const before = alive().length;
  const victim = sess.findIndex((s) => s.cur && /b\.pdf$/i.test(s.cur));
  const who = tv().indexOf(shown()[0]);
  drag(who, id(victim), 500, 300);
  ipc['tabdrag:move']({ sender: wc(who) }, { x: 1500, y: 300 });
  assert.equal(lastState().out, true); assert.equal(lastState().zone, null);
  ipc['tabdrag:end']({ sender: wc(who) }, { x: 1500, y: 300 });
  await sleep(500);
  assert.equal(wins.length, winsBefore + 1, 'a second window was made');
  assert.equal(sess.length, sessBefore + 1, 'with one new tab');
  const moved = sess[sess.length - 1];
  assert.equal(moved.cur.toLowerCase(), path.join(dir, 'b.pdf').toLowerCase());
  assert.ok(wins[wins.length - 1].opts.x < 1500 && wins[wins.length - 1].opts.width === 1000, 'it opens where the tab was let go');
  assert.equal(alive().length, before, 'one tab left the first window, one arrived in the new one');
});

test('a tab in the second window answers to that window; the same PDF is not opened twice', async () => {
  const moved = sess[sess.length - 1];
  const v = tv()[tv().length - 1];
  const before = sess.length;
  const first = sess.find((x) => x !== moved && x.cur);
  assert.equal(tabs.route(first, moved.cur), true); await sleep(30);
  assert.equal(sess.length, before, 'no new tab');
  assert.equal(tabs.windowOf(v.webContents), wins[wins.length - 1]);
  assert.equal(tabs.windowFor(moved), wins[wins.length - 1]);
});

test('"open in a new window" from the shelf or a menu opens a PDF there; closing the last tab closes that window', async () => {
  const anchor = sess.find((x) => x.cur && /c\.pdf$/i.test(x.cur));
  const holder = tv().find((v) => !v.webContents.destroyed);
  ipc['tabs:place']({ sender: holder.webContents }, 'window');
  const n = wins.length;
  assert.equal(tabs.route(anchor, pdf('w.pdf')), true); await sleep(80);
  assert.equal(wins.length, n + 1);
  let destroyed = 0; wins[wins.length - 1].destroy = () => { destroyed++; };
  const newest = sess[sess.length - 1];
  ipc['tabs:close']({ sender: tv()[tv().length - 1].webContents }, newest.token.slice(0, 12)); await sleep(150);
  assert.equal(destroyed, 1, 'the extra window closes with its last tab');
});

test('a tab torn off into its own window can be dragged back', async () => {
  const before = wins.length;
  await tabs.open(pdf('back1.pdf')); await tabs.open(pdf('back2.pdf')); await sleep(60);
  const i = tv().findIndex((v) => !v.webContents.destroyed && v.visible), who = tv()[i].webContents;
  const tabId = () => sess.find((s) => s.cur && s.cur.endsWith('back2.pdf')).token.slice(0, 12);
  const mine = () => sess.filter((s) => s.cur && s.cur.endsWith('back2.pdf'));
  wins[before - 1].getContentBounds = () => ({ x: 0, y: 0, width: 1000, height: 700 });
  ipc['tabdrag:start']({ sender: who }, { id: tabId(), x: 900, y: 300 });
  ipc['tabdrag:end']({ sender: who }, { x: 3000, y: 300 }); await sleep(2200);
  assert.equal(wins.length, before + 1, 'torn off into a new window');
  wins[before].getContentBounds = () => ({ x: 2000, y: 0, width: 1000, height: 700 });
  const s = mine().pop(), moved = tv().find((v) => !v.webContents.destroyed && v.webContents.url && v !== tv()[i] && v.webContents === views.filter((x) => !special.test(x.webContents.url || '')).pop().webContents).webContents;
  ipc['tabdrag:start']({ sender: moved }, { id: s.token.slice(0, 12), x: 2500, y: 300 });
  ipc['tabdrag:end']({ sender: moved }, { x: 500, y: 52 }); await sleep(2200);
  assert.equal(moved.destroyed, true, 'it left the extra window');
  assert.equal(wins.length, before + 1, 'and did not open yet another one');
  assert.equal(views.filter((v) => !special.test(v.webContents.url || '') && !v.webContents.destroyed).length >= 2, true);
});
