/*
 * Moon Reader's private PDF annotation metadata is untrusted input. Keep this
 * module dependency-free so the same validation can be exercised under Node.
 */
const LIMITS = Object.freeze({
  maxJsonBytes: 8 * 1024 * 1024,
  maxPages: 100000,
  maxAnnotations: 20000,
  maxAnnotationsPerPage: 5000,
  maxPointsPerItem: 8000,
  maxTotalPoints: 150000,
  maxRectsPerItem: 2000,
  maxCoordinate: 1000000,
  maxTextLength: 16000,
  maxTextLines: 256,
  maxTextLineLength: 4096,
  maxNoteLength: 2000,
});

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = (value, min = -LIMITS.maxCoordinate, max = LIMITS.maxCoordinate) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const isColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

/**
 * Return only the supported, bounded annotation fields. Invalid entries are
 * skipped individually; one malformed entry must not make the entire PDF
 * impossible to open or save.
 */
export function sanitizeAnnotations(raw) {
  const items = Object.create(null);
  let rejected = 0;
  let count = 0;
  let totalPoints = 0;

  if (!isRecord(raw)) return { items, rejected: 1 };

  for (const [pageKey, list] of Object.entries(raw)) {
    if (!/^(0|[1-9]\d{0,5})$/.test(pageKey) || Number(pageKey) >= LIMITS.maxPages || !Array.isArray(list)) {
      rejected++;
      continue;
    }

    const accepted = [];
    const source = list.slice(0, LIMITS.maxAnnotationsPerPage);
    if (list.length > source.length) rejected += list.length - source.length;

    for (const value of source) {
      if (++count > LIMITS.maxAnnotations || !isRecord(value) || !isColor(value.c)) {
        rejected++;
        continue;
      }

      const note = typeof value.note === 'string' && value.note.length <= LIMITS.maxNoteLength
        ? value.note
        : undefined;
      let clean = null;

      if (value.t === 'hr') {
        if (!Array.isArray(value.r) || value.r.length < 1 || value.r.length > LIMITS.maxRectsPerItem) {
          rejected++;
          continue;
        }
        const rects = [];
        let valid = true;
        for (const rect of value.r) {
          if (!Array.isArray(rect) || rect.length !== 4 ||
              !finite(rect[0]) || !finite(rect[1]) ||
              !finite(rect[2], 0.001, LIMITS.maxCoordinate) ||
              !finite(rect[3], 0.001, LIMITS.maxCoordinate)) {
            valid = false;
            break;
          }
          rects.push([rect[0], rect[1], rect[2], rect[3]]);
        }
        if (valid) clean = { t: 'hr', c: value.c, r: rects };
      } else if (value.t === 'text') {
        const lines = typeof value.text === 'string' ? value.text.split('\n') : [];
        if (typeof value.text === 'string' && value.text.length > 0 &&
            value.text.length <= LIMITS.maxTextLength &&
            lines.length <= LIMITS.maxTextLines &&
            lines.every(line => line.length <= LIMITS.maxTextLineLength) &&
            finite(value.x) && finite(value.y) && finite(value.s, 8, 64)) {
          clean = { t: 'text', c: value.c, text: value.text, x: value.x, y: value.y, s: value.s };
        }
      } else if (value.t === 'hl' || value.t === 'mk' || value.t === 'pen') {
        if (Array.isArray(value.p) && value.p.length >= 1 && value.p.length <= LIMITS.maxPointsPerItem &&
            finite(value.w, 0.1, 100)) {
          const points = [];
          let valid = true;
          for (const point of value.p) {
            if (!Array.isArray(point) || point.length !== 2 || !finite(point[0]) || !finite(point[1])) {
              valid = false;
              break;
            }
            points.push([point[0], point[1]]);
          }
          if (valid && totalPoints + points.length <= LIMITS.maxTotalPoints) {
            totalPoints += points.length;
            clean = { t: value.t, c: value.c, w: value.w, p: points };
          }
        }
      }

      if (!clean) {
        rejected++;
        continue;
      }
      if (note !== undefined && note.length) clean.note = note;
      accepted.push(clean);
    }

    if (accepted.length) items[pageKey] = accepted;
  }

  return { items, rejected };
}

export { LIMITS as ANNOTATION_LIMITS };
