import test from 'node:test';
import assert from 'node:assert/strict';
import { dayKey, addDays, weekStart, levelOf, streakOf, weekOf, streakTone, heatGrid, diffDays, fitScale, sizeFromPct, pctRange, pctOf, BASE, MINSZ, fillOf } from '../www/widgets-logic.mjs';

test('addDays / weekStart cross month, year and daylight-saving boundaries', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2026-03-29', 1), '2026-03-30');   // EU clock change
  assert.equal(addDays('2026-11-01', 1), '2026-11-02');   // US clock change
  assert.equal(diffDays('2026-12-15', '2026-12-01'), 14);
  assert.equal(weekStart('2026-12-15', 1), '2026-12-14');   // Tuesday -> Monday
  assert.equal(weekStart('2026-12-14', 1), '2026-12-14');
  assert.equal(weekStart('2026-12-15', 0), '2026-12-13');   // Sunday start
  assert.equal(weekStart('2026-12-13', 1), '2026-12-07');   // a Sunday belongs to the week that began Monday
  assert.equal(dayKey(new Date(2026, 0, 5)), '2026-01-05');
});

test('levelOf: how far a day got towards the daily goal', () => {
  assert.deepEqual([0, 1, 4, 5, 9, 10, 19, 20, 99].map(n => levelOf(n, 10)), [0, 1, 1, 2, 2, 3, 3, 4, 4]);
  assert.equal(levelOf(1, 0), 3, 'a goal below 1 is treated as 1 (1 page = 100 %)');
});

test('streak counts back from today, or from yesterday while today is unfinished', () => {
  const days = { '2026-12-11': 10, '2026-12-12': 12, '2026-12-13': 10, '2026-12-14': 15 };
  let s = streakOf(days, 10, '2026-12-14'); assert.deepEqual(s, { current: 4, best: 4, todayMet: true, atRisk: false });
  s = streakOf(days, 10, '2026-12-15'); assert.deepEqual(s, { current: 4, best: 4, todayMet: false, atRisk: true });   // still alive
  s = streakOf(days, 10, '2026-12-16'); assert.equal(s.current, 0); assert.equal(s.best, 4);   // a whole day was missed
  days['2026-12-15'] = 9; assert.equal(streakOf(days, 10, '2026-12-15').current, 4, 'below the goal does not extend it');
  days['2026-12-15'] = 10; assert.equal(streakOf(days, 10, '2026-12-15').current, 5);
});

test('best streak is found in the past, across a gap', () => {
  const days = { '2026-01-01': 5, '2026-01-02': 5, '2026-01-03': 5, '2026-01-05': 5, '2026-01-06': 5 };
  const s = streakOf(days, 5, '2026-06-01'); assert.equal(s.best, 3); assert.equal(s.current, 0);
  assert.equal(streakOf({}, 5, '2026-06-01').best, 0);
});

test('weekOf sums the week that contains today, Monday or Sunday first', () => {
  const days = { '2026-12-13': 7, '2026-12-14': 10, '2026-12-15': 20, '2026-12-20': 99, '2026-12-21': 1 };
  const w = weekOf(days, '2026-12-15', 1);
  assert.equal(w.start, '2026-12-14'); assert.equal(w.total, 10 + 20 + 99); assert.equal(w.days.length, 7);
  assert.deepEqual(w.days.map(d => d.future), [false, false, true, true, true, true, true]);   // 99 on a future day is still counted: it was typed in
  assert.equal(weekOf(days, '2026-12-15', 0).total, 7 + 10 + 20);   // Sunday start: 13th..19th, so the 20th falls in the next week
});

test('streakTone follows today\'s progress', () => {
  assert.deepEqual([0, 2, 5, 9, 10, 30].map(n => streakTone(n, 10).tone), ['idle', 'spark', 'warm', 'warm', 'done', 'done']);
});

test('heatGrid: whole weeks, last column holds today, no cell before the first week start', () => {
  const g = heatGrid({ '2026-12-15': 3 }, '2026-12-15', 53, 1);
  assert.equal(g.cols.length, 53); assert.ok(g.cols.every(c => c.length === 7));
  const last = g.cols[52]; assert.equal(last[0].key, '2026-12-14'); assert.equal(last[1].key, '2026-12-15'); assert.equal(last[1].pages, 3);
  assert.deepEqual(last.map(d => d.future), [false, false, true, true, true, true, true]);
  assert.equal(g.months.length, 53); assert.ok(g.months.filter(m => m >= 0).length >= 10);
  const labelled = g.months.map((m, i) => m >= 0 ? i : -1).filter(i => i >= 0);
  for (let i = 1; i < labelled.length; i++) assert.ok(labelled[i] - labelled[i - 1] >= 3, 'month labels do not collide');
});

test('fitScale: content shrinks with a small widget, and is 1 at the designed size', () => {
  assert.equal(fitScale('week', 300, 250), 1);
  assert.ok(fitScale('week', 150, 108) < .55 && fitScale('week', 150, 108) >= .5);
  assert.equal(fitScale('week', 20, 20), .5, 'never smaller than the floor');
  assert.equal(fitScale('week', 3000, 3000), 2.2, 'never bigger than the ceiling');
  assert.equal(fitScale('streak', 300, 100), .5, 'the tighter side decides');
  assert.equal(fitScale('heat', 1000, 250), 1, 'the grid itself grows, only its text shrinks');
  assert.ok(fitScale('heat', 400, 150) < 1);
  assert.equal(fitScale('week', NaN, 100), 1, 'a bad size falls back to normal');
});

test('size slider maps to a proportional width and height, within the allowed range', () => {
  assert.deepEqual(sizeFromPct('week', 100, 800), { w: 300, h: 250, pct: 100 });
  assert.deepEqual(sizeFromPct('week', 50, 800), { w: 150, h: 125, pct: 50 });
  assert.equal(sizeFromPct('week', 5, 800).pct, pctRange('week', 800).lo, 'cannot go below the minimum size');
  assert.equal(sizeFromPct('heat', 200, 600).w <= 600, true, 'cannot be wider than the shelf');
  const r = pctRange('streak', 100); assert.ok(r.hi >= r.lo, 'a tiny shelf still gives a usable range');
  for (const id of Object.keys(BASE)) { const { lo } = pctRange(id, 5000), s = sizeFromPct(id, lo, 5000); assert.ok(s.w >= MINSZ[id][0] && s.h >= MINSZ[id][1], id + ' at its smallest still meets the minimum'); }
  assert.equal(pctOf('week', 150), 50);
});

test('arrange: mover stays, others slide down without overlap', async () => {
  const { arrange } = await import('../www/widgets-logic.mjs');
  const o = arrange([{ id: 'a', x: 0, y: 0, w: 100, h: 100 }, { id: 'b', x: 0, y: 50, w: 100, h: 100 }, { id: 'c', x: 200, y: 0, w: 50, h: 50 }], 'b', 10);
  assert.deepEqual([o.a.y, o.b.y, o.c.y], [160, 50, 0]);
});

test('makeRoom: opens only the space the mover needs', async () => {
  const { makeRoom } = await import('../www/widgets-logic.mjs');
  const o = makeRoom({ id: 'm', x: 0, y: 40, w: 300, h: 100 }, [{ id: 'big', x: 0, y: 0, w: 1000, h: 600 }], 1000);
  assert.deepEqual([o.m.y, o.big.y], [0, 108]);
});

import { flowRows } from '../www/widgets-logic.mjs';
test('flowRows: auto-fit widgets in one row share the width by weight and end at the edge', () => {
  const W = 1200, items = [
    { id: 'heat', x: 0, y: 0, w: 500, h: 250, mode: 'fill' }, { id: 'week', x: 520, y: 0, w: 300, h: 215, mode: 'fill' }, { id: 'streak', x: 840, y: 0, w: 300, h: 200, mode: 'fill' },
  ];
  const r = flowRows(items, W, 8, id => ({ heat: 300, week: 140, streak: 140 })[id]);
  assert.equal(r.changed, true);
  const [h, w, s] = r.items;
  assert.equal(h.x, 0); assert.equal(w.x, h.w + 8); assert.equal(s.x, w.x + w.w + 8); assert.equal(s.x + s.w, W);
  assert.ok(h.w > w.w && h.w > s.w); assert.equal(w.w, s.w);
  assert.deepEqual([h.h, w.h, s.h], [250, 250, 250]);
});
test('flowRows: fixed items keep their width; a lone auto-fit widget takes the whole row; other rows are untouched', () => {
  const items = [
    { id: 'a', x: 0, y: 0, w: 300, h: 100, mode: 'free' }, { id: 'b', x: 400, y: 0, w: 200, h: 100, mode: 'fill' },
    { id: 'c', x: 0, y: 300, w: 400, h: 100, mode: 'free' },
  ];
  const r = flowRows(items, 1000, 8, () => 100);
  assert.deepEqual([r.items[0].x, r.items[0].w], [0, 300]);
  assert.deepEqual([r.items[1].x, r.items[1].w], [308, 692]);
  assert.deepEqual(r.items[2], items[2]);
});
test('flowRows: leaves a row alone when the minimum widths do not fit, and does nothing without auto-fit items', () => {
  const tight = [{ id: 'a', x: 0, y: 0, w: 300, h: 80, mode: 'fill' }, { id: 'b', x: 310, y: 0, w: 300, h: 80, mode: 'fill' }];
  assert.equal(flowRows(tight, 500, 8, () => 300).changed, false);
  const none = [{ id: 'a', x: 0, y: 0, w: 300, h: 80, mode: 'free' }];
  assert.equal(flowRows(none, 900).changed, false);
});

import { arrange as arrangeSet } from '../www/widgets-logic.mjs';
test('arrange: a whole group can stay put while the others slide out of its way', () => {
  const items = [{ id: 'a', x: 0, y: 0, w: 100, h: 50 }, { id: 'b', x: 120, y: 0, w: 100, h: 50 }, { id: 'c', x: 0, y: 10, w: 220, h: 40 }];
  const out = arrangeSet(items, new Set(['a', 'b']));
  assert.deepEqual([out.a.y, out.b.y], [0, 0]); assert.equal(out.c.y, 58);
});

test('flowRows: a dragged auto-fit widget can be put before or after its neighbour, even pressed against the edge', () => {
  const row = [{ id: 'a', x: 0, y: 0, w: 494, h: 200, mode: 'fill' }, { id: 'b', x: 0, y: 0, w: 494, h: 200, mode: 'fill' }];   // b dragged to x = 0
  const r = flowRows(row, 996, 8, () => 140, () => 300, { id: 'b', x: 5 });   // pointer at the far left
  assert.ok(r.items[1].x < r.items[0].x);
  const r2 = flowRows(row, 996, 8, () => 140, () => 300, { id: 'a', x: 990 });
  assert.ok(r2.items[0].x > r2.items[1].x);
});

test('a day tile fills up to the daily goal and never goes past full', () => {
  assert.equal(fillOf(0, 10), 0);
  assert.equal(fillOf(5, 10), 50);
  assert.equal(fillOf(10, 10), 100);
  assert.equal(fillOf(500, 100), 100);
});
