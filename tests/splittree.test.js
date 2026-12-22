// Panes in rows and columns: dropping a tab on the left / right / top / bottom of a pane.
const test = require('node:test'), assert = require('node:assert');
const T = require('../src/splittree.js'), L = require('../src/splitlayout.js');
const sum = (a) => a.reduce((x, y) => x + y, 0);
const shape = (n) => (T.isLeaf(n) ? n.id : `${n.dir}(${n.kids.map(shape).join(' ')})`);

test('dropping on the right or left of a lone pane makes a row; top or bottom makes a column', () => {
  assert.equal(shape(T.insert(T.leaf('a'), 'a', 'b', 'right')), 'row(a b)');
  assert.equal(shape(T.insert(T.leaf('a'), 'a', 'b', 'left')), 'row(b a)');
  assert.equal(shape(T.insert(T.leaf('a'), 'a', 'b', 'top')), 'col(b a)');
  assert.equal(shape(T.insert(T.leaf('a'), 'a', 'b', 'bottom')), 'col(a b)');
});

test('a new pane takes half of the pane it was dropped on, and shares always add up to 1', () => {
  let t = T.insert(T.leaf('a'), 'a', 'b', 'right');          // row(a b) 50 / 50
  t = T.insert(t, 'b', 'c', 'right');                         // joins the row, takes half of b
  assert.equal(shape(t), 'row(a b c)');
  assert.deepEqual(t.ratios.map((r) => +r.toFixed(3)), [0.5, 0.25, 0.25]);
  assert.ok(Math.abs(sum(t.ratios) - 1) < 1e-9);
});

test('dropping above or below a pane inside a row splits only that pane', () => {
  let t = T.insert(T.leaf('a'), 'a', 'b', 'right');
  t = T.insert(t, 'b', 'c', 'bottom');
  assert.equal(shape(t), 'row(a col(b c))');
  t = T.insert(t, 'c', 'd', 'right');
  assert.equal(shape(t), 'row(a col(b row(c d)))');
  assert.deepEqual(T.leaves(t), ['a', 'b', 'c', 'd']);
});

test('removing a pane gives its space to the others and collapses what is left over', () => {
  let t = T.insert(T.insert(T.leaf('a'), 'a', 'b', 'right'), 'b', 'c', 'bottom');   // row(a col(b c))
  const noC = T.remove(t, 'c');
  assert.equal(shape(noC), 'row(a b)');
  assert.ok(Math.abs(sum(noC.ratios) - 1) < 1e-9);
  assert.equal(shape(T.remove(t, 'a')), 'col(b c)');
  assert.equal(T.remove(T.leaf('a'), 'a'), null);
  assert.equal(shape(T.remove(T.insert(T.leaf('a'), 'a', 'b', 'right'), 'b')), 'a');
});

test('a split inside a split of the same direction joins it', () => {
  let t = T.insert(T.insert(T.leaf('a'), 'a', 'b', 'bottom'), 'b', 'c', 'right');   // col(a row(b c))
  t = T.insert(t, 'a', 'd', 'bottom');                                              // joins the column
  assert.equal(shape(t), 'col(a d row(b c))');
  assert.equal(shape(T.remove(T.insert(T.insert(T.leaf('a'), 'a', 'b', 'right'), 'b', 'c', 'right'), 'b')), 'row(a c)');
});

test('inserting something that is already there, or beside something missing, changes nothing', () => {
  const t = T.insert(T.leaf('a'), 'a', 'b', 'right');
  assert.equal(T.insert(t, 'a', 'b', 'left'), t);
  assert.equal(T.insert(t, 'zzz', 'c', 'left'), t);
  assert.equal(T.insert(t, 'a', 'c', 'middle'), t);
});

test('layout: every pane fits its box exactly, with a gap and a divider between neighbours', () => {
  let t = T.insert(T.insert(T.leaf('a'), 'a', 'b', 'right'), 'b', 'c', 'bottom');
  for (const [w, h] of [[1000, 700], [777, 555], [1919, 1000]]) {
    const { rects, dividers } = T.layout(t, { x: 0, y: 80, width: w, height: h });
    assert.equal(rects.a.x, 0); assert.equal(rects.a.y, 80); assert.equal(rects.a.height, h);
    assert.equal(rects.a.x + rects.a.width + L.GAP, rects.b.x);
    assert.equal(rects.b.x + rects.b.width, w); assert.equal(rects.c.x, rects.b.x); assert.equal(rects.c.width, rects.b.width);
    assert.equal(rects.b.y, 80); assert.equal(rects.b.y + rects.b.height + L.GAP, rects.c.y); assert.equal(rects.c.y + rects.c.height, 80 + h);
    assert.equal(dividers.length, 2);
    const [row, col] = dividers;
    assert.equal(row.dir, 'row'); assert.deepEqual(row.rect, { x: rects.a.width, y: 80, width: L.GAP, height: h });
    assert.equal(col.dir, 'col'); assert.deepEqual(col.rect, { x: rects.b.x, y: rects.b.y + rects.b.height, width: rects.b.width, height: L.GAP });
    assert.deepEqual(col.path, [1]); assert.equal(col.sizes.length, 2);
  }
});

test('equalize resets every split to equal shares; nodeAt finds a split by its path', () => {
  let t = T.insert(T.insert(T.leaf('a'), 'a', 'b', 'right'), 'b', 'c', 'bottom');
  t.ratios = [0.8, 0.2]; T.nodeAt(t, [1]).ratios = [0.9, 0.1];
  const e = T.equalize(t);
  assert.deepEqual(e.ratios, [0.5, 0.5]); assert.deepEqual(T.nodeAt(e, [1]).ratios, [0.5, 0.5]);
  assert.equal(T.nodeAt(e, [1]).dir, 'col'); assert.equal(T.nodeAt(e, [5, 5]), null);
});

test('zoneAt: the side the pointer is nearest to, nothing in the middle or outside', () => {
  const r = { x: 100, y: 100, width: 400, height: 300 };
  assert.equal(T.zoneAt(r, 110, 250), 'left');
  assert.equal(T.zoneAt(r, 490, 250), 'right');
  assert.equal(T.zoneAt(r, 300, 105), 'top');
  assert.equal(T.zoneAt(r, 300, 395), 'bottom');
  assert.equal(T.zoneAt(r, 300, 250), null);          // the middle
  assert.equal(T.zoneAt(r, 50, 250), null);           // outside
  assert.equal(T.zoneAt(r, 120, 120), 'left');        // a corner goes to the nearer side, judged on the diagonals
  assert.equal(T.zoneAt({ x: 0, y: 0, width: 100, height: 400 }, 20, 40), 'top');
  assert.equal(T.zoneAt({ x: 0, y: 0, width: 0, height: 0 }, 0, 0), null);
});

test('zoneRect is the half of the pane that gets highlighted', () => {
  const r = { x: 10, y: 20, width: 400, height: 300 };
  assert.deepEqual(T.zoneRect(r, 'left'), { x: 10, y: 20, width: 200, height: 300 });
  assert.deepEqual(T.zoneRect(r, 'right'), { x: 210, y: 20, width: 200, height: 300 });
  assert.deepEqual(T.zoneRect(r, 'top'), { x: 10, y: 20, width: 400, height: 150 });
  assert.deepEqual(T.zoneRect(r, 'bottom'), { x: 10, y: 170, width: 400, height: 150 });
  assert.equal(T.zoneRect(r, 'middle'), null);
});

test('a column of tall panes can be dragged up and down: minimum height holds', () => {
  const start = [400, 400];
  assert.deepEqual(L.drag(start, 0, 100, T.MIN_H), [500, 300]);
  assert.deepEqual(L.drag(start, 0, -5000, T.MIN_H), [T.MIN_H, 640]);
});
