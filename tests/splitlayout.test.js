// Pane widths for side-by-side PDFs.
const test = require('node:test'), assert = require('node:assert');
const L = require('../src/splitlayout.js');
const sum = (a) => a.reduce((x, y) => x + y, 0);

test('equal shares add up to 1 and fit() repairs unusable ones', () => {
  assert.ok(Math.abs(sum(L.equal(3)) - 1) < 1e-9);
  assert.deepEqual(L.fit([1, 1], 3), L.equal(3));
  assert.deepEqual(L.fit([0.5, NaN], 2), L.equal(2));
  assert.deepEqual(L.fit([-1, 2], 2), L.equal(2));
  const f = L.fit([2, 6], 2); assert.ok(Math.abs(f[0] - 0.25) < 1e-9 && Math.abs(f[1] - 0.75) < 1e-9);
  assert.deepEqual(L.fit([1], 0), []);
});

test('columns fill the row exactly, with a gap between panes, for any width and pane count', () => {
  for (const n of [1, 2, 3, 4]) for (const width of [480, 777, 1150, 1919, 3840]) {
    const cols = L.columns(width, L.equal(n));
    assert.equal(cols.length, n);
    assert.equal(cols[0].x, 0);
    const last = cols[n - 1];
    assert.equal(last.x + last.width, width, `n=${n} width=${width}`);
    for (let i = 1; i < n; i++) assert.equal(cols[i].x, cols[i - 1].x + cols[i - 1].width + L.GAP);
  }
});

test('unequal shares are honoured, and no pane is narrower than the minimum', () => {
  const cols = L.columns(1200, [0.7, 0.2, 0.1]);
  assert.ok(cols[0].width > cols[1].width && cols[1].width > cols[2].width - 1);
  assert.ok(cols.every((c) => c.width >= L.MIN_W));
  assert.equal(cols[2].x + cols[2].width, 1200);
});

test('a window too narrow for the minimum width shrinks the minimum instead of overflowing', () => {
  const cols = L.columns(500, L.equal(4));
  assert.equal(cols[3].x + cols[3].width, 500);
  assert.ok(cols.every((c) => c.width >= 1));
});

test('dragging a divider moves width between its two neighbours only, and stops at the minimum', () => {
  const start = [400, 400, 400];
  assert.deepEqual(L.drag(start, 0, 100), [500, 300, 400]);
  assert.deepEqual(L.drag(start, 1, -50), [400, 350, 450]);
  const far = L.drag(start, 0, 5000); assert.deepEqual(far, [560, L.MIN_W, 400]);
  const farL = L.drag(start, 0, -5000); assert.deepEqual(farL, [L.MIN_W, 560, 400]);
  assert.equal(sum(far), sum(start));
  assert.deepEqual(L.drag(start, 2, 10), start);      // no divider to the right of the last pane
  assert.deepEqual(L.drag(start, 0, NaN), start);
});

test('a drag is relative to where it began (no drift when the mouse comes back)', () => {
  const start = [500, 500];
  const there = L.drag(start, 0, 120), back = L.drag(start, 0, 0);
  assert.deepEqual(there, [620, 380]); assert.deepEqual(back, start);
});

test('adding and removing a pane keeps the shares summing to 1', () => {
  let r = L.equal(2);
  r = L.withAdded(r, 1);
  assert.equal(r.length, 3); assert.ok(Math.abs(sum(r) - 1) < 1e-9);
  assert.ok(Math.abs(r[1] - 1 / 3) < 1e-9, 'the new pane sits where it was inserted and takes an even share');
  r = L.withoutIndex(r, 0);
  assert.equal(r.length, 2); assert.ok(Math.abs(sum(r) - 1) < 1e-9);
  assert.deepEqual(L.withoutIndex([1], 0), []);
  assert.deepEqual(L.withAdded([], 0), [1]);
});

test('widths turned into shares and back give the same widths', () => {
  const widths = [431, 300, 421];
  const cols = L.columns(sum(widths) + 2 * L.GAP, L.toRatios(widths));
  assert.deepEqual(cols.map((c) => c.width), widths);
});
