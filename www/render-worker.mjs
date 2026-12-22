// Off-main-thread PDF rasterizer. Loaded as a module worker from index.html.
//
// pdf.js's own parsing worker (pdf.worker.min.mjs) only moves the PDF *parsing* off the
// main thread; the actual page.render() canvas drawing always happens in whatever JS
// context called it. Previously that was the main (UI) thread, so a complex page could
// visibly freeze scrolling for a moment. Here we call page.render() against an
// OffscreenCanvas created inside this worker instead, so that drawing work runs on this
// thread, and we hand the finished bitmap back to the main thread as a cheap, transferable
// ImageBitmap (a GPU blit, not a redraw) for it to display.
//
// We deliberately do NOT set pdfjsLib.GlobalWorkerOptions.workerSrc here. With it unset,
// pdf.js falls back to its well-documented "fake worker" mode and runs its parsing code
// directly on this thread instead of spawning a nested worker — simpler and avoids relying
// on nested-worker support. This thread is dedicated to PDF work anyway, so that's fine.
import * as pdfjsLib from './lib/pdf.min.mjs';
import { mapPixels } from './tone.mjs';

// pdf.js (6.x) needs a workerSrc even inside a worker: without one its "fake worker" setup throws, getDocument() fails,
// and every render request used to error out and fall back to drawing on the UI thread (the freezes while scrolling/zooming).
const WORKER_SRC = new URL('./lib/pdf.worker.min.mjs', import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER_SRC;

// useWorkerFetch:false - its default probes `document.baseURI`, and there is no `document` in a worker
// disableFontFace:true - a worker has no `document`, so pdf.js cannot register embedded fonts there and every glyph comes out as
// the wrong character / a box. With this flag it draws glyph outlines directly onto the canvas instead (works in a worker).
const PDF_OPTS = { cMapUrl: './lib/cmaps/', cMapPacked: true, standardFontDataUrl: './lib/standard_fonts/', wasmUrl: './lib/wasm/', iccUrl: './lib/iccs/' };

let doc = null, docGen = -1, docPromise = null;
let renders = 0;
const tasks = new Map();   // reqId -> pdf.js RenderTask, so a 'cancel' message can stop in-flight work

async function loadDoc(gen, bytes) {
  try {
    doc = await pdfjsLib.getDocument({ data: new Uint8Array(bytes), ...PDF_OPTS, useWorkerFetch: false, disableFontFace: true }).promise;
    docGen = gen;
  } catch (e) {
    try { postMessage({ type: 'workerfail', error: String((e && e.message) || e) }); } catch {}
    doc = null; docGen = gen;   // still mark this gen "settled" so render requests fail fast instead of hanging
  }
}

const THUMB_W = 144;   // width of the tiny stand-in image shown while a page is not rendered yet
function makeThumb(canvas, w, h, spec) {
  const th = Math.max(1, Math.round(h * THUMB_W / w)), tc = new OffscreenCanvas(THUMB_W, th), x = tc.getContext('2d');
  x.imageSmoothingQuality = 'medium'; x.drawImage(canvas, 0, 0, THUMB_W, th);
  if (spec && !spec.night) { const img = x.getImageData(0, 0, THUMB_W, th); mapPixels(img.data, spec); x.putImageData(img, 0, 0); }   // night thumbnails are inverted by a CSS filter instead
  return tc.transferToImageBitmap();
}
// A cheap whole-page preview, rendered straight at thumbnail size (used to fill in pages the person has not reached yet).
async function renderThumb(reqId, gen, i, spec) {
  try {
    if (docPromise) await docPromise;
    if (gen !== docGen || !doc) { postMessage({ type: 'thumbed', reqId, gen, i }); return; }
    const page = await doc.getPage(i + 1);
    const v0 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: THUMB_W / v0.width });
    const canvas = new OffscreenCanvas(Math.max(1, Math.floor(vp.width)), Math.max(1, Math.floor(vp.height)));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    try { page.cleanup(); } catch {}
    if (spec && !spec.night) darken(canvas, canvas.width, canvas.height, spec);
    const bitmap = canvas.transferToImageBitmap();
    postMessage({ type: 'thumbed', reqId, gen, i, bitmap }, [bitmap]);
  } catch { postMessage({ type: 'thumbed', reqId, gen, i }); }
}

// The cover picture for the bookshelf: page 1 on a white sheet, drawn AND JPEG-encoded here, so none of it (the encode used to block the page
// for a long time, once for every PDF opened for the first time) happens on the UI thread.
async function renderCover(reqId, gen) {
  try {
    if (docPromise) await docPromise;
    if (gen !== docGen || !doc) { postMessage({ type: 'covered', reqId, gen }); return; }
    const page = await doc.getPage(1);
    const v0 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: 300 / v0.width });
    const canvas = new OffscreenCanvas(Math.max(1, Math.floor(vp.width)), Math.max(1, Math.floor(vp.height))), x = canvas.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: x, viewport: vp }).promise;
    try { page.cleanup(); } catch {}
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: .82 });
    postMessage({ type: 'covered', reqId, gen, blob });
  } catch { postMessage({ type: 'covered', reqId, gen }); }
}

// Dark reading mode is baked into the bitmap here, once, off the UI thread. (It used to be a CSS filter on every page canvas,
// which the GPU re-ran on every full-size page texture on every scrolled frame.)
function darken(canvas, w, h, spec) {
  if (spec.night) {
    const out = new OffscreenCanvas(w, h), x = out.getContext('2d');
    x.filter = 'invert(.9) hue-rotate(180deg)'; x.drawImage(canvas, 0, 0);
    return out;
  }
  const x = canvas.getContext('2d'), img = x.getImageData(0, 0, w, h);   // any other tone: black text -> its text colour, white paper -> its paper colour
  mapPixels(img.data, spec); x.putImageData(img, 0, 0);
  return canvas;
}
async function renderOne(reqId, gen, i, scale, dpr, wantThumb, spec) {
  try {
    if (docPromise) await docPromise;
    if (gen !== docGen || !doc) { postMessage({ type: 'rendererror', reqId, gen, i, error: 'stale-doc' }); return; }
    const page = await doc.getPage(i + 1);
    let vp = page.getViewport({ scale: scale * dpr });
    const cap = Math.min(1, Math.sqrt(10e6 / (vp.width * vp.height))); if (cap < 1) vp = page.getViewport({ scale: scale * dpr * cap });
    const w = Math.max(1, Math.floor(vp.width)), h = Math.max(1, Math.floor(vp.height));
    const canvas = new OffscreenCanvas(w, h);
    const task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
    tasks.set(reqId, task);
    await task.promise;
    tasks.delete(reqId);
    try { page.cleanup(); } catch {}   // drop this page's cached operator list / images (re-parsed on demand if it is drawn again)
    const thumb = wantThumb ? makeThumb(canvas, w, h, spec) : null;   // made before transferToImageBitmap empties the canvas
    const bitmap = spec ? darken(canvas, w, h, spec).transferToImageBitmap() : canvas.transferToImageBitmap();
    postMessage({ type: 'rendered', reqId, gen, i, w, h, bitmap, thumb, dark: !!(spec && spec.night) }, thumb ? [bitmap, thumb] : [bitmap]);
    // every 60 pages, once the worker is idle, also release fonts and other shared caches
    if (++renders % 60 === 0 && tasks.size === 0) { try { await doc.cleanup(); } catch {} }
  } catch (e) {
    tasks.delete(reqId);
    postMessage({ type: 'rendererror', reqId, gen, i, error: String((e && e.name) || e) });
  }
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'doc') { docPromise = loadDoc(m.gen, m.bytes); }
  else if (m.type === 'render') { renderOne(m.reqId, m.gen, m.i, m.scale, m.dpr, m.thumb, m.tone || null); }
  else if (m.type === 'thumb') { renderThumb(m.reqId, m.gen, m.i, m.tone || null); }
  else if (m.type === 'cover') { renderCover(m.reqId, m.gen); }
  else if (m.type === 'warm') { import(WORKER_SRC).catch(() => {}); }   // load + compile pdf.js's parser now, so the first real document starts at once
  else if (m.type === 'cancel') { const t = tasks.get(m.reqId); if (t) { try { t.cancel(); } catch {} } }
};
