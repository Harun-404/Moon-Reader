import test from 'node:test';
import assert from 'node:assert/strict';
import { toneOf, toneSpec, mapPixels, TONES } from '../www/tone.mjs';

test('tone: old dark switch still maps to Night / Paper; unknown ids fall back', () => {
  assert.equal(toneOf({ dark: true }).id, 'night'); assert.equal(toneOf({}).id, 'paper'); assert.equal(toneOf({ tone: 'nope' }).id, 'paper');
  assert.deepEqual(toneSpec({ dark: true }), { night: true }); assert.equal(toneSpec({}), null);
});
test('tone: dark family is decided by the paper colour, custom colours are validated', () => {
  assert.equal(toneOf({ tone: 'sepia' }).dark, false); assert.equal(toneOf({ tone: 'navy' }).dark, true);
  const c = toneOf({ tone: 'custom', toneBg: '#102030', toneFg: '#eeeeee' }); assert.equal(c.dark, true); assert.deepEqual(toneSpec({ tone: 'custom', toneBg: '#102030', toneFg: '#eeeeee' }).bg, [16, 32, 48]);
  assert.equal(toneOf({ tone: 'custom', toneBg: 'red' }).bg, '#f1e7d0');
});
test('tone: mapPixels sends black to the text colour and white to the paper colour', () => {
  const t = TONES.sepia, hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const d = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
  mapPixels(d, { bg: hex(t.bg), fg: hex(t.fg) });
  assert.deepEqual([...d.slice(0, 3)], hex(t.fg)); assert.deepEqual([...d.slice(4, 7)], hex(t.bg)); assert.equal(d[3], 255);
});
