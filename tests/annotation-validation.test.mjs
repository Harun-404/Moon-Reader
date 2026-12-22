import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeAnnotations } from '../www/annotation-validation.mjs';

test('keeps valid paths, text, rectangles and bounded notes', () => {
  const result = sanitizeAnnotations({
    0: [
      { t: 'pen', c: '#abcdef', w: 2, p: [[1, 2], [3, 4]], note: 'review' },
      { t: 'text', c: '#123456', s: 14, x: 10, y: 20, text: 'Hello' },
      { t: 'hr', c: '#ffcc00', r: [[1, 2, 30, 4]] },
    ],
  });
  assert.equal(result.rejected, 0);
  assert.equal(result.items[0].length, 3);
  assert.equal(result.items[0][0].note, 'review');
});

test('rejects CSS values, malformed coordinates and unsupported types', () => {
  const result = sanitizeAnnotations({
    0: [
      { t: 'pen', c: 'url(https://example.invalid/x)', w: 2, p: [[1, 2]] },
      { t: 'pen', c: '#abcdef', w: 2, p: [[1, Infinity]] },
      { t: 'anything', c: '#abcdef' },
    ],
  });
  assert.equal(result.items[0], undefined);
  assert.equal(result.rejected, 3);
});

test('does not accept prototype-like or non-numeric page keys', () => {
  const raw = JSON.parse('{"__proto__":[{"t":"pen","c":"#abcdef","w":2,"p":[[1,2]]}],"constructor":[],"0":[{"t":"pen","c":"#abcdef","w":2,"p":[[1,2]]}]}');
  const result = sanitizeAnnotations(raw);
  assert.equal(Object.getPrototypeOf(result.items), null);
  assert.deepEqual(Object.keys(result.items), ['0']);
  assert.equal(result.rejected, 2);
});

test('skips malformed roots and oversized text', () => {
  assert.equal(sanitizeAnnotations([]).rejected, 1);
  const result = sanitizeAnnotations({ 0: [{ t: 'text', c: '#abcdef', s: 12, x: 0, y: 0, text: 'x'.repeat(16001) }] });
  assert.equal(result.rejected, 1);
});


test('rejects text annotations with excessive line count or line length', () => {
  const result = sanitizeAnnotations({
    0: [
      { t: 'text', c: '#abcdef', text: 'line\n'.repeat(257), x: 1, y: 1, s: 16 },
      { t: 'text', c: '#abcdef', text: 'x'.repeat(4097), x: 1, y: 1, s: 16 },
      { t: 'text', c: '#abcdef', text: 'valid', x: 1, y: 1, s: 65 }
    ]
  });
  assert.deepEqual(result.items, Object.create(null));
  assert.equal(result.rejected, 3);
});
