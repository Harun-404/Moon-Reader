// Reading comfort: the colours the PDF pages are drawn in. Shared by the page and the render worker (no DOM in here).
//   Paper = the PDF as it is. Night = the classic inverted dark mode. Every other tone maps the page's black text to `fg` and its white paper to `bg`
//   (everything in between is blended), so any pair of colours works, including your own.
export const TONES = {
  paper:    { name: 'Paper',        bg: '#ffffff', fg: '#000000' },
  sepia:    { name: 'Sepia',        bg: '#f4ecd8', fg: '#433422' },
  cream:    { name: 'Cream',        bg: '#fbf5e6', fg: '#2b2a26' },
  mint:     { name: 'Mint',         bg: '#e1f0e4', fg: '#1d2b22' },
  sky:      { name: 'Soft blue',    bg: '#e3ecf7', fg: '#1b2433' },
  gray:     { name: 'Soft gray',    bg: '#d9dade', fg: '#1d1f24' },
  night:    { name: 'Night',        bg: '#1a1a1c', fg: '#e6e6e6', night: true },
  charcoal: { name: 'Charcoal',     bg: '#1e1f22', fg: '#d6d3cb' },
  navy:     { name: 'Midnight blue', bg: '#101a2e', fg: '#c9d4ee' },
  amber:    { name: 'Amber dusk',   bg: '#1c1610', fg: '#e6c9a0' },
  forest:   { name: 'Forest',       bg: '#13201a', fg: '#c5dccb' },
};
export const DEFAULT_CUSTOM = { bg: '#f1e7d0', fg: '#2e2a24' };
const HEX = /^#[0-9a-f]{6}$/i;
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
export const lum = h => { const [r, g, b] = rgb(h); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
/** The tone in use: { id, name, bg, fg, night, dark }. Old settings that only had the dark-mode switch still work. */
export function toneOf(cfg) {
  const id = cfg.tone === 'custom' || TONES[cfg.tone] ? cfg.tone : cfg.dark ? 'night' : 'paper';
  const t = id === 'custom'
    ? { name: 'Custom', bg: HEX.test(cfg.toneBg) ? cfg.toneBg : DEFAULT_CUSTOM.bg, fg: HEX.test(cfg.toneFg) ? cfg.toneFg : DEFAULT_CUSTOM.fg }
    : TONES[id];
  return { id, ...t, night: !!t.night, dark: !!t.night || lum(t.bg) < 0.45 };
}
/** What the renderer needs: null (draw the PDF unchanged), { night: true } (invert) or { bg: [r,g,b], fg: [r,g,b] }. */
export function toneSpec(cfg) {
  const t = toneOf(cfg);
  if (t.night) return { night: true };
  if (t.bg.toLowerCase() === '#ffffff' && t.fg.toLowerCase() === '#000000') return null;
  return { bg: rgb(t.bg), fg: rgb(t.fg) };
}
export const toneKey = cfg => JSON.stringify(toneSpec(cfg));
/** Recolour RGBA pixels in place: dark pixels become `fg`, light pixels `bg`. */
export function mapPixels(data, spec) {
  const L = [new Uint8ClampedArray(256), new Uint8ClampedArray(256), new Uint8ClampedArray(256)];
  for (let l = 0; l < 256; l++) for (let c = 0; c < 3; c++) L[c][l] = spec.fg[c] + (spec.bg[c] - spec.fg[c]) * l / 255;
  for (let i = 0; i < data.length; i += 4) {
    const l = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    data[i] = L[0][l]; data[i + 1] = L[1][l]; data[i + 2] = L[2][l];
  }
}
