// Pure helpers for the bookshelf widgets (reading heatmap, weekly goal, daily streak). No DOM in here, so they can be tested with node:test.
// Days are local calendar dates as 'YYYY-MM-DD' strings; `days` is the reading log: { 'YYYY-MM-DD': pagesRead }.

const p2 = n => String(n).padStart(2, '0');
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
// Noon, not midnight: adding whole days then never lands on the wrong date around a daylight-saving change.
export const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); };
export const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return dayKey(d); };
export const diffDays = (a, b) => Math.round((parseKey(a) - parseKey(b)) / 864e5);
/** First day of the week that contains `k`. startsOn: 1 = Monday, 0 = Sunday. */
export const weekStart = (k, startsOn = 1) => addDays(k, -((parseKey(k).getDay() - startsOn + 7) % 7));

/** Colour schemes: [empty, level1, level2, level3, level4]. Each has a version for the dark and the light look of the app. */
export const SCHEMES = {
  green:  { name: 'Forest',  c: ['#2a2933', '#0e4429', '#006d32', '#26a641', '#39d353'] },
  purple: { name: 'Moonlight', c: ['#2a2933', '#3b2f6b', '#5b47a8', '#8b72e0', '#c4b0ff'] },
  blue:   { name: 'Ocean',   c: ['#2a2933', '#12385a', '#1b5e9b', '#2f8fe0', '#6cc4ff'] },
  orange: { name: 'Ember',   c: ['#2a2933', '#5a2e0e', '#9a4a12', '#e0771f', '#ffb04d'] },
  pink:   { name: 'Blossom', c: ['#2a2933', '#5c1f45', '#9a2f72', '#d94c9f', '#ff8fcf'] },
  mono:   { name: 'Mono',    c: ['#2a2933', '#4a4955', '#76758a', '#a9a8bd', '#e8e6ee'] },
};
export const schemeOf = id => SCHEMES[id] || SCHEMES.green;

/** How full a day's tile is: 0-100 % of the daily goal. Reading past the goal keeps it at 100. */
export function fillOf(pages, dayGoal) {
  const r = (+pages || 0) / Math.max(1, +dayGoal || 1);
  return Math.round(Math.min(1, r) * 100);
}

/** 0 = nothing read; 1-4 = how far the day got towards the daily goal (<50 %, <100 %, <200 %, 200 % or more). */
export function levelOf(pages, dayGoal) {
  const n = +pages || 0, g = Math.max(1, +dayGoal || 1);
  if (n <= 0) return 0;
  const r = n / g;
  return r < .5 ? 1 : r < 1 ? 2 : r < 2 ? 3 : 4;
}

/**
 * Streak of days that reached the daily goal. The streak is still alive while today is unfinished (it counts back from yesterday),
 * so it only drops to 0 once a whole day was missed.
 */
export function streakOf(days, dayGoal, today) {
  const g = Math.max(1, +dayGoal || 1), met = k => (days[k] | 0) >= g;
  const todayMet = met(today);
  let cur = 0, k = todayMet ? today : addDays(today, -1);
  while (met(k)) { cur++; k = addDays(k, -1); }
  let best = 0, run = 0, prev = null;
  for (const key of Object.keys(days).sort()) {
    if (!met(key)) continue;
    run = prev && diffDays(key, prev) === 1 ? run + 1 : 1;
    prev = key; if (run > best) best = run;
  }
  return { current: cur, best: Math.max(best, cur), todayMet, atRisk: cur > 0 && !todayMet };
}

/** Pages read in the week (Mon..Sun or Sun..Sat) that contains `today`, plus each day of it. */
export function weekOf(days, today, startsOn = 1) {
  const start = weekStart(today, startsOn), list = [];
  let total = 0;
  for (let i = 0; i < 7; i++) { const key = addDays(start, i), pages = days[key] | 0; total += pages; list.push({ key, pages, future: diffDays(key, today) > 0 }); }
  return { start, total, days: list };
}

/** Today's progress towards the daily goal as 0..1+ and the colour the streak flame / ring should wear for it. */
export function streakTone(todayPages, dayGoal) {
  const r = (+todayPages || 0) / Math.max(1, +dayGoal || 1);
  const tone = r <= 0 ? 'idle' : r < .5 ? 'spark' : r < 1 ? 'warm' : 'done';
  return { ratio: r, tone };
}
export const TONE_COLORS = { idle: '#6f6e7c', spark: '#ffcf5a', warm: '#ff9a3c', done: null /* the scheme's brightest colour */ };

/** `weeks` columns of 7 days (a column is one week, rows run top to bottom in week order), ending with the week of `today`; month label per column. */
export function heatGrid(days, today, weeks, startsOn = 1) {
  const lastStart = weekStart(today, startsOn), firstStart = addDays(lastStart, -7 * (weeks - 1)), cols = [], months = [];
  let lastMonth = -1;
  for (let w = 0; w < weeks; w++) {
    const col = [], ws = addDays(firstStart, 7 * w);
    for (let i = 0; i < 7; i++) { const key = addDays(ws, i); col.push({ key, pages: days[key] | 0, future: diffDays(key, today) > 0 }); }
    cols.push(col);
    const m = parseKey(col[0].key).getMonth();   // label a column when its first day starts a new month
    months.push(m !== lastMonth ? m : -1); lastMonth = m;
  }
  // a month label needs room (3 columns): when two are too close, keep the later one if the earlier is just the stub of the first column
  let prevI = -1;
  for (let i = 0; i < months.length; i++) {
    if (months[i] < 0) continue;
    if (prevI >= 0 && i - prevI < 3) { if (prevI === 0) months[prevI] = -1; else { months[i] = -1; continue; } }
    prevI = i;
  }
  return { cols, months };
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const prettyDay = k => { const d = parseKey(k); return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };

/* ---------- widget size ---------- */
/** Size (width, height) each widget starts with, and the smallest it may be made. */
export const BASE = { heat: [1000, 250], week: [300, 250], streak: [300, 250] };
export const MINSZ = { heat: [300, 130], week: [140, 96], streak: [140, 90] };
/** How a widget's content scales with its size: [width, height it is designed for, smallest scale, biggest scale]. */
const FIT = { heat: [560, 230, .55, 1], week: [300, 250, .5, 2.2], streak: [300, 250, .5, 2.2] };
/** Scale (1 = designed size) the whole content of a w x h widget is drawn at, so text and numbers shrink and grow with the widget instead of overflowing it. */
export function fitScale(id, w, h) {
  const [bw, bh, lo, hi] = FIT[id] || FIT.week;
  const s = Math.min(w / bw, h / bh);
  return Math.min(hi, Math.max(lo, Number.isFinite(s) ? s : 1));
}
/** The "Size" slider: 100 % is the widget's starting size. Width and height scale together. */
export const pctOf = (id, w) => Math.round(w / BASE[id][0] * 100);
export function pctRange(id, maxW) {
  const [bw, bh] = BASE[id], [mw, mh] = MINSZ[id];
  const lo = Math.ceil(Math.max(mw / bw, mh / bh) * 100), hi = Math.min(200, Math.floor(maxW / bw * 100));
  return { lo, hi: Math.max(lo, hi) };
}
export function sizeFromPct(id, pct, maxW) {
  const [bw, bh] = BASE[id], { lo, hi } = pctRange(id, maxW), p = Math.min(hi, Math.max(lo, Math.round(+pct) || 100)), f = p / 100;
  return { w: Math.round(bw * f), h: Math.round(bh * f), pct: p };
}

/** No overlaps: the item (or group of items) being moved stays put; the others, top to bottom, slide down only as far as they must. Input is not changed. */
export function arrange(items, movingId, gap = 8) {
  const placed = [], out = {};
  const fixed = id => movingId instanceof Set ? movingId.has(id) : id === movingId;   // one mover, or a whole group that stays put
  const order = [...items].sort((a, b) => fixed(b.id) - fixed(a.id) || a.y - b.y || a.x - b.x);
  for (const it of order) {
    const r = { ...it };
    for (let hit; (hit = placed.find(p => r.x < p.x + p.w + gap && p.x < r.x + r.w + gap && r.y < p.y + p.h + gap && p.y < r.y + r.h + gap));) r.y = hit.y + hit.h + gap;
    placed.push(r); out[r.id] = r;
  }
  return out;
}

export const hits = (a, list, gap = 8) => list.some(b => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap);
/** Makes just enough room for `mover`: it lines up with an edge of what it lands on, and neighbours step aside (if free) or down by no more than needed. */
export function makeRoom(mover, others, width, gap = 8) {
  const m = { ...mover };
  for (const p of [...others].sort((a, b) => a.y - b.y)) {
    if (!hits(m, [p], gap)) continue;
    const x = m.x + m.w / 2 < p.x + p.w / 2 ? p.x - gap - m.w : p.x + p.w + gap;   // mostly beside it: snap to that side
    if (Math.abs(x - m.x) < m.w / 2 && x >= 0 && x + m.w <= width && !hits({ ...m, x }, others, gap)) m.x = x;
    else m.y = m.y < p.y + p.h / 2 ? Math.min(m.y, p.y) : p.y + p.h + gap;
  }
  const placed = [m], out = { [m.id]: m }, rest = [...others].sort((a, b) => a.y - b.y || a.x - b.x);
  rest.forEach((it, i) => {
    let r = { ...it };
    if (hits(r, placed, gap)) {
      const all = [...placed, ...rest.slice(i + 1)];
      let down = { ...r };
      for (let p; (p = placed.find(q => hits(down, [q], gap)));) down.y = p.y + p.h + gap;
      const side = [m.x + m.w + gap, m.x - gap - r.w].map(x => ({ ...r, x }))
        .filter(c => c.x >= 0 && c.x + c.w <= width && Math.abs(c.x - r.x) < down.y - r.y && !hits(c, all, gap))
        .sort((a, b) => Math.abs(a.x - r.x) - Math.abs(b.x - r.x))[0];
      r = side || down;
    }
    placed.push(r); out[r.id] = r;
  });
  return out;
}

/** Alignment help: snaps to the edges and centres of the others (and the canvas centre). gx / gy = where to draw the guide line. */
export function align(it, others, width, tol = 8) {
  const best = (pos, size, list) => {
    let out = { v: pos, line: null }, d = tol + 1;
    for (const [at, span] of list) for (const [v, line] of [[at, at], [at + span - size, at + span], [at + (span - size) / 2, at + span / 2]])
      if (v >= 0 && Math.abs(v - pos) < d) { d = Math.abs(v - pos); out = { v: Math.round(v), line }; }
    return out;
  };
  const x = best(it.x, it.w, others.map(p => [p.x, p.w])), c = (width - it.w) / 2;
  if (x.line == null && Math.abs(it.x - c) <= tol) { x.v = Math.round(c); x.line = width / 2; }
  const y = best(it.y, it.h, others.map(p => [p.y, p.h]));
  return { x: x.v, y: y.v, gx: x.line, gy: y.line };
}

/* ---------- layout modes: "free" (default), "full" (whole row to itself) and "fill" (auto-fit: shares the free width of its row) ---------- */
/** How much of a row each kind of widget wants when several auto-fit widgets share it: the big activity grid takes the most, the small cards the least. */
export const WEIGHT = { heat: 1000, week: 300, streak: 300, cont: 520, pdfs: 1000 };
/** Rows are the groups of items that sit side by side (their vertical spans overlap). In every row that has at least one "fill" item, the fill items
 *  stretch to use all the width the other items leave free, split by WEIGHT (never below their minimum width), the row is packed edge to edge in
 *  its current left-to-right order, and the fill items get the height of the tallest of them. Items: { id, x, y, w, h, mode }. Input is not changed.
 *  `hint` = { id, x }: the pointer's position for the widget being dragged. Returns { items, changed }. */
export function flowRows(items, W, gap = 8, minOf = () => 140, weightOf = id => WEIGHT[String(id).split('~')[0]] || 300, hint = null) {
  const rows = [];
  for (const it of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.find(r => it.y < r.bottom - 4 && it.y + it.h > r.top + 4);
    if (row) { row.list.push(it); row.bottom = Math.max(row.bottom, it.y + it.h); } else rows.push({ list: [it], top: it.y, bottom: it.y + it.h });
  }
  const out = new Map(items.map(it => [it.id, it])); let changed = false;
  for (const { list } of rows) {
    if (!list.some(it => it.mode === 'fill') || list.some(it => it.mode === 'full')) continue;
    const key = it => (hint && it.id === hint.id ? hint.x : it.x + it.w / 2);   // order by centre; the widget being dragged by where the pointer is, so it can pass its neighbours even at the edge
    const row = [...list].sort((a, b) => key(a) - key(b)), fills = row.filter(it => it.mode === 'fill');
    const avail = W - gap * (row.length - 1) - row.filter(it => it.mode !== 'fill').reduce((n, it) => n + it.w, 0);
    if (avail < fills.reduce((n, it) => n + minOf(it.id), 0)) continue;   // no room for all of them: leave this row as it is
    const width = new Map(); let free = [...fills], room = avail;
    while (free.length) {
      const total = free.reduce((n, it) => n + weightOf(it.id), 0), small = free.filter(it => room * weightOf(it.id) / total < minOf(it.id));
      if (!small.length) { for (const it of free) width.set(it.id, Math.floor(room * weightOf(it.id) / total)); break; }
      for (const it of small) { width.set(it.id, minOf(it.id)); room -= minOf(it.id); }
      free = free.filter(it => !small.includes(it));
    }
    const left = avail - [...width.values()].reduce((n, v) => n + v, 0);   // rounding leftovers go to the widest one, so the row ends exactly at the edge
    if (left) { const big = fills.reduce((a, b) => (width.get(b.id) > width.get(a.id) ? b : a)); width.set(big.id, width.get(big.id) + left); }
    const hh = Math.max(...fills.map(it => it.h)), top = Math.min(...fills.map(it => it.y)); let x = 0;   // the auto-fit widgets of a row also line up along their top edge
    for (const it of row) {
      const n = it.mode === 'fill' ? { ...it, x, y: top, w: width.get(it.id), h: hh } : { ...it, x };
      if (n.x !== it.x || n.y !== it.y || n.w !== it.w || n.h !== it.h) changed = true;
      out.set(it.id, n); x += n.w + gap;
    }
  }
  return { items: items.map(it => out.get(it.id)), changed };
}
