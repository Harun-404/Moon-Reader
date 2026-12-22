import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  openPdfIndex,
  unpackPdfForReader,
  IncrementalPdfSession,
  applyDecodeParms,
} from '../www/pdf-incremental.mjs';

globalThis.DOMMatrix = class DOMMatrix {
  constructor(a = [1, 0, 0, 1, 0, 0]) {
    [this.a, this.b, this.c, this.d, this.e, this.f] = a;
  }
};

const require = createRequire(import.meta.url);
const PDFLib = require('../www/lib/pdf-lib.min.js');
const pdfjsLib = await import('../www/lib/pdf.min.mjs');
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../www/lib/pdf.worker.min.mjs', import.meta.url).href;

function concatParts(parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const dummyRasterizer = it => {
  const w = 16;
  const h = 8;
  const rgbBytes = new Uint8Array(w * h * 3).fill(20);
  const alphaBytes = new Uint8Array(w * h);
  alphaBytes.fill(255);
  alphaBytes[0] = 0; // trigger SMask generation
  void it;
  return { width: w, height: h, rgbBytes, alphaBytes };
};

async function getPdfJsPageInfo(bytes, pageNum1Based) {
  const task = pdfjsLib.getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(pageNum1Based);
    const ops = await page.getOperatorList();
    return { numPages: doc.numPages, opsFnCount: ops.fnArray.length, fnArray: [...ops.fnArray] };
  } finally {
    await task.destroy();
  }
}

test('classic xref incremental save: appends small delta, preserves base prefix, updates & erases cleanly', async () => {
  const src = await PDFLib.PDFDocument.create();
  const p0 = src.addPage([400, 600]);
  p0.drawText('Page One Original', { x: 40, y: 500, size: 16 });
  const p1 = src.addPage([400, 600]);
  p1.drawText('Page Two Original', { x: 40, y: 500, size: 16 });
  const origBytes = await src.save({ useObjectStreams: false });

  const basePdfJsP0 = await getPdfJsPageInfo(origBytes, 1);
  const basePdfJsP1 = await getPdfJsPageInfo(origBytes, 2);

  const u0 = await unpackPdfForReader(origBytes, false, PDFLib);
  assert.equal(u0.packed, false);
  assert.equal(u0.canIncremental, true);

  const session = new IncrementalPdfSession(origBytes, u0, PDFLib);
  const ann = {
    0: [
      { t: 'pen', c: '#ff3355', w: 3, p: [[20, 30], [100, 120]] },
      { t: 'hr', c: '#ffe600', r: [[30, 40, 80, 14]] },
      { t: 'text', c: '#111111', s: 16, x: 50, y: 80, text: 'Hello', bw: 40, bh: 20 },
    ],
  };
  let pageEditSeq = { 0: 1 };
  let metaSeq = 1;
  const cfg = { ha: 0.55 };

  // Save #1
  const prep1 = await session.preparePagesForSave([0]);
  const pend1 = session.buildDeltaSync(ann, pageEditSeq, metaSeq, cfg, dummyRasterizer, prep1);
  assert.equal(pend1.isFullFile, false);
  assert.ok(pend1.deltaBytes.length < 4096, `delta1 expected small, got ${pend1.deltaBytes.length}`);
  session.commitSave(pend1);

  const afterSave1 = concatParts(session.getFullParts());
  // Exact byte prefix untouched!
  assert.deepEqual(afterSave1.subarray(0, origBytes.length), origBytes);

  // Save #2: add another stroke on Page 0 (should NOT rewrite Page 0 dict or re-embed text PNG!)
  ann[0].push({ t: 'hl', c: '#00f5a0', w: 12, p: [[15, 15], [90, 15]] });
  pageEditSeq[0] = 2;
  metaSeq = 2;
  const prep2 = await session.preparePagesForSave([0]);
  const pend2 = session.buildDeltaSync(ann, pageEditSeq, metaSeq, cfg, () => {
    throw new Error('Should have reused cached text note PNG!');
  }, prep2);
  assert.ok(pend2.deltaBytes.length < 2048, `delta2 expected tiny, got ${pend2.deltaBytes.length}`);
  session.commitSave(pend2);

  const afterSave2 = concatParts(session.getFullParts());
  assert.deepEqual(afterSave2.subarray(0, afterSave1.length), afterSave1);

  // Verify pdf-lib & pdf.js both read Save #2 cleanly
  const reloadedByPdfLib = await PDFLib.PDFDocument.load(afterSave2);
  assert.equal(reloadedByPdfLib.getPageCount(), 2);
  const s2P0 = await getPdfJsPageInfo(afterSave2, 1);
  const s2P1 = await getPdfJsPageInfo(afterSave2, 2);
  assert.ok(s2P0.opsFnCount > basePdfJsP0.opsFnCount, 'Page 0 must include drawn annotations');
  assert.equal(s2P1.opsFnCount, basePdfJsP1.opsFnCount, 'Page 1 must stay untouched');

  // Reopen in Moon Reader -> recovers exact original bytes + annotations!
  const reopened = await unpackPdfForReader(afterSave2, false, PDFLib);
  assert.equal(reopened.packed, true);
  assert.equal(reopened.format, 'incremental');
  assert.deepEqual([...reopened.bytes], [...origBytes]);
  assert.equal(reopened.items[0].length, 4);

  // Erase ALL annotations on Page 0 after reopening -> Save #3
  const session2 = new IncrementalPdfSession(reopened.bytes, reopened, PDFLib);
  const ann2 = Object.create(null);
  const prep3 = await session2.preparePagesForSave([0]);
  const pend3 = session2.buildDeltaSync(ann2, { 0: 1 }, 1, cfg, dummyRasterizer, prep3);
  session2.commitSave(pend3);

  const afterErase = concatParts(session2.getFullParts());
  const s3P0 = await getPdfJsPageInfo(afterErase, 1);
  // Original text ops + q/Q wrapper (no stroke/fill/Do annotation ops!)
  assert.ok(s3P0.opsFnCount < s2P0.opsFnCount, 'Erased annotations must no longer render in pdf.js');

  const reopened2 = await unpackPdfForReader(afterErase, false, PDFLib);
  assert.equal(reopened2.packed, true);
  assert.deepEqual(Object.keys(reopened2.items), []);
  assert.deepEqual([...reopened2.bytes], [...origBytes]);
});

test('PDF 1.5+ /Type /XRef stream + /ObjStm incremental save works across multiple saves & reopens', async () => {
  const src = await PDFLib.PDFDocument.create();
  src.addPage([300, 400]).drawText('Stream XRef PDF', { x: 30, y: 300, size: 14 });
  const origBytes = await src.save({ useObjectStreams: true });

  const u0 = await unpackPdfForReader(origBytes, false, PDFLib);
  assert.equal(u0.index.useXRefStream, true);

  const session = new IncrementalPdfSession(origBytes, u0, PDFLib);
  const ann = { 0: [{ t: 'pen', c: '#3d7bff', w: 2, p: [[10, 20], [80, 90]] }] };
  const prep1 = await session.preparePagesForSave([0]);
  const pend1 = session.buildDeltaSync(ann, { 0: 1 }, 1, { ha: 0.55 }, dummyRasterizer, prep1);
  session.commitSave(pend1);

  const saved1 = concatParts(session.getFullParts());
  assert.deepEqual(saved1.subarray(0, origBytes.length), origBytes);

  // Must also write /Type /XRef stream in the incremental update
  const idxAfter = await openPdfIndex(saved1, PDFLib);
  assert.equal(idxAfter.useXRefStream, true);

  // Reopen & verify pdf.js + pdf-lib both read it
  const reopened = await unpackPdfForReader(saved1, false, PDFLib);
  assert.equal(reopened.packed, true);
  assert.equal(reopened.format, 'incremental');
  assert.deepEqual([...reopened.bytes], [...origBytes]);
  assert.equal(reopened.items[0][0].c, '#3d7bff');

  const pdfLibCheck = await PDFLib.PDFDocument.load(saved1);
  assert.equal(pdfLibCheck.getPageCount(), 1);
  const pdfJsCheck = await getPdfJsPageInfo(saved1, 1);
  assert.ok(pdfJsCheck.opsFnCount > 0);
});

test('supports rotated pages, non-zero CropBox, shared Resources, and inherited attributes', async () => {
  const src = await PDFLib.PDFDocument.create();
  const p0 = src.addPage([500, 700]);
  p0.setCropBox(50, 80, 400, 500);
  p0.setRotation(PDFLib.degrees(90));
  const p1 = src.addPage([500, 700]);
  // Share an explicit indirect /Resources dict between p0 and p1
  const sharedRes = src.context.register(src.context.obj({ ProcSet: ['PDF', 'Text'] }));
  const N = PDFLib.PDFName.of;
  p0.node.set(N('Resources'), sharedRes);
  p1.node.set(N('Resources'), sharedRes);

  const origBytes = await src.save({ useObjectStreams: false });
  const u0 = await unpackPdfForReader(origBytes, false, PDFLib);
  const session = new IncrementalPdfSession(origBytes, u0, PDFLib);
  const ann = {
    0: [{ t: 'text', c: '#111111', s: 14, x: 25, y: 30, text: 'Rotated', bw: 50, bh: 18 }],
  };
  const prep = await session.preparePagesForSave([0]);
  const pend = session.buildDeltaSync(ann, { 0: 1 }, 1, { ha: 0.55 }, dummyRasterizer, prep);
  session.commitSave(pend);

  const saved = concatParts(session.getFullParts());
  const pdfJsP0 = await getPdfJsPageInfo(saved, 1);
  const pdfJsP1 = await getPdfJsPageInfo(saved, 2);
  assert.ok(pdfJsP0.opsFnCount > 0);
  assert.equal(pdfJsP1.opsFnCount, 0);

  // Verify sharedRes itself was NOT mutated in the xref chain
  const idx = await openPdfIndex(saved, PDFLib);
  const origSharedRes = await idx.resolve(sharedRes);
  assert.equal(origSharedRes.get(N('XObject')), undefined);
});

test('migrates legacy PVOrig + PVItems PDF once on first save, then becomes incremental', async () => {
  const innerDoc = await PDFLib.PDFDocument.create();
  innerDoc.addPage([300, 400]).drawText('Clean Source', { x: 20, y: 350, size: 12 });
  const innerBytes = await innerDoc.save({ useObjectStreams: false });

  const outerDoc = await PDFLib.PDFDocument.create();
  outerDoc.addPage([300, 400]);
  const N = PDFLib.PDFName.of;
  const legacyAnn = { 0: [{ t: 'pen', c: '#ffe600', w: 3, p: [[10, 10], [50, 50]] }] };
  outerDoc.catalog.set(N('PVOrig'), outerDoc.context.register(outerDoc.context.flateStream(innerBytes)));
  outerDoc.catalog.set(N('PVItems'), outerDoc.context.register(outerDoc.context.flateStream(new TextEncoder().encode(JSON.stringify(legacyAnn)))));
  const legacyOuterBytes = await outerDoc.save({ useObjectStreams: false });

  const uLegacy = await unpackPdfForReader(legacyOuterBytes, false, PDFLib);
  assert.equal(uLegacy.packed, true);
  assert.equal(uLegacy.format, 'legacy');
  assert.equal(uLegacy.needsMigration, true);
  assert.deepEqual([...uLegacy.bytes], [...innerBytes]);

  const session = new IncrementalPdfSession(uLegacy.bytes, uLegacy, PDFLib);
  // User erases the legacy stroke and draws a new one
  const ann = { 0: [{ t: 'pen', c: '#00d4ff', w: 4, p: [[30, 30], [70, 70]] }] };
  const prep = await session.preparePagesForSave([0]);
  const pend1 = session.buildDeltaSync(ann, { 0: 1 }, 1, { ha: 0.55 }, dummyRasterizer, prep);
  assert.equal(pend1.isFullFile, true);
  session.commitSave(pend1);

  const migratedBytes = concatParts(session.getFullParts());
  assert.deepEqual(migratedBytes.subarray(0, innerBytes.length), innerBytes);

  // Reopen migrated PDF -> now format === 'incremental', NO PVOrig!
  const uNew = await unpackPdfForReader(migratedBytes, false, PDFLib);
  assert.equal(uNew.packed, true);
  assert.equal(uNew.format, 'incremental');
  assert.equal(uNew.needsMigration, false);
  assert.deepEqual([...uNew.bytes], [...innerBytes]);
  assert.equal(uNew.items[0][0].c, '#00d4ff');

  const idx = await openPdfIndex(migratedBytes, PDFLib);
  const cat = await idx.resolve(idx.rootRef);
  assert.equal(cat.get(N('PVOrig')), undefined);
});

test('detects external PDF modifications via PVXRef mismatch and rejects tampered PVState', async () => {
  const src = await PDFLib.PDFDocument.create();
  src.addPage([200, 300]);
  const origBytes = await src.save({ useObjectStreams: false });

  const u0 = await unpackPdfForReader(origBytes, false, PDFLib);
  const session = new IncrementalPdfSession(origBytes, u0, PDFLib);
  const ann = { 0: [{ t: 'pen', c: '#ff3355', w: 2, p: [[10, 10], [40, 40]] }] };
  const prep = await session.preparePagesForSave([0]);
  const pend = session.buildDeltaSync(ann, { 0: 1 }, 1, { ha: 0.55 }, dummyRasterizer, prep);
  session.commitSave(pend);
  const saved = concatParts(session.getFullParts());

  // Simulate another editor appending an incremental update with a new trailer / startxref
  const externalDoc = await PDFLib.PDFDocument.load(saved);
  externalDoc.addPage([200, 300]);
  const externallyEdited = await externalDoc.save({ useObjectStreams: false });

  // Even without server sidecar flag (externalChanged=false), PVXRef mismatch catches external edit!
  const checkExt = await unpackPdfForReader(externallyEdited, false, PDFLib);
  assert.equal(checkExt.packed, false);
  assert.equal(checkExt.externalChanged, true);

  // Tampered PVState pointing ov to rootRef (Catalog) must fail safely
  const idx = await openPdfIndex(saved, PDFLib);
  const N = PDFLib.PDFName.of;
  const cat = await idx.resolve(idx.rootRef);
  const stateRef = cat.get(N('PVState'));
  const docTamper = await PDFLib.PDFDocument.load(saved);
  const badState = { v: 2, q: null, Q: null, gs: {}, pages: { 0: { ov: idx.rootRef.objectNumber, res: 2, gsNames: {}, imgs: {}, imgSeq: 0 } } };
  docTamper.context.assign(stateRef, docTamper.context.flateStream(new TextEncoder().encode(JSON.stringify(badState))));
  const tamperedBytes = await docTamper.save({ useObjectStreams: false });
  const checkTamper = await unpackPdfForReader(tamperedBytes, false, PDFLib);
  assert.equal(checkTamper.packed, false);
});

test('applyDecodeParms handles PNG Predictor 12 (Up) used in modern XRef streams', () => {
  // 2 rows of 3 bytes each, filter = 2 (Up)
  const raw = new Uint8Array([
    2, 1, 10, 0,
    2, 0, 5, 0,
  ]);
  const ctx = PDFLib.PDFContext.create();
  const parms = ctx.obj({ Predictor: 12, Columns: 3, Colors: 1, BitsPerComponent: 8 });
  const out = applyDecodeParms(raw, parms, PDFLib);
  assert.deepEqual([...out], [1, 10, 0, 1, 15, 0]);
});

test('100-page ObjStm PDF: fast incremental saves across sparse pages, note-only edit, opacity change, and buildPrintParts', async () => {
  const src = await PDFLib.PDFDocument.create();
  for (let i = 0; i < 100; i++) {
    src.addPage([400, 600]).drawText(`Page ${i + 1}`, { x: 40, y: 520, size: 12 });
  }
  const origBytes = await src.save({ useObjectStreams: true });

  const u0 = await unpackPdfForReader(origBytes, false, PDFLib);
  const session = new IncrementalPdfSession(origBytes, u0, PDFLib);

  const ann = {
    0: [{ t: 'hr', c: '#ffe600', r: [[20, 40, 120, 14]] }],
    99: [{ t: 'pen', c: '#3d7bff', w: 3, p: [[10, 10], [80, 90]] }],
  };
  const pageEditSeq = { 0: 1, 99: 1 };
  const t0 = performance.now();
  const prep1 = await session.preparePagesForSave([0, 99]);
  const pend1 = session.buildDeltaSync(ann, pageEditSeq, 1, { ha: 0.55 }, dummyRasterizer, prep1);
  const elapsedMs = performance.now() - t0;
  assert.ok(pend1.deltaBytes.length < 4096, `100-page incremental delta should be tiny (<4KB), got ${pend1.deltaBytes.length}`);
  assert.ok(elapsedMs < 500, `incremental build took ${elapsedMs.toFixed(1)}ms`);
  session.commitSave(pend1);

  // Note-only edit (no pages dirty, only PVItems + PVState + Catalog)
  ann[0][0].note = 'Remember this';
  const prep2 = await session.preparePagesForSave([]);
  const pend2 = session.buildDeltaSync(ann, pageEditSeq, 2, { ha: 0.55 }, dummyRasterizer, prep2);
  assert.ok(pend2.deltaBytes.length < 1500, `note-only delta should be <1.5KB, got ${pend2.deltaBytes.length}`);
  session.commitSave(pend2);

  // Opacity change on page 0 + print preview WITHOUT committing
  pageEditSeq[0] = 2;
  const lenBeforePrint = session.totalLength;
  const printParts = await session.buildPrintParts(ann, pageEditSeq, 3, { ha: 0.35 }, dummyRasterizer);
  assert.equal(session.totalLength, lenBeforePrint, 'buildPrintParts must not mutate committed session length');
  assert.equal(session.persistedPageSeq[0], 1, 'buildPrintParts must not mark dirty page as persisted');
  const printBytes = concatParts(printParts);
  const loadedPrint = await PDFLib.PDFDocument.load(printBytes);
  assert.equal(loadedPrint.getPageCount(), 100);

  // Commit opacity change & verify both pdf.js and unpackPdfForReader
  const prep3 = await session.preparePagesForSave([0]);
  const pend3 = session.buildDeltaSync(ann, pageEditSeq, 3, { ha: 0.35 }, dummyRasterizer, prep3);
  session.commitSave(pend3);

  const finalBytes = concatParts(session.getFullParts());
  const reopened = await unpackPdfForReader(finalBytes, false, PDFLib);
  assert.equal(reopened.packed, true);
  assert.equal(reopened.items[0][0].note, 'Remember this');
  assert.equal(reopened.items[99][0].c, '#3d7bff');
  assert.deepEqual([...reopened.bytes], [...origBytes]);
  const pdfJsP100 = await getPdfJsPageInfo(finalBytes, 100);
  assert.ok(pdfJsP100.opsFnCount > 0);
});

test('failed save does not poison memImgCache for text notes on retry', async () => {
  const src = await PDFLib.PDFDocument.create();
  src.addPage([300, 400]);
  const origBytes = await src.save({ useObjectStreams: false });
  const u0 = await unpackPdfForReader(origBytes, false, PDFLib);
  const session = new IncrementalPdfSession(origBytes, u0, PDFLib);

  const ann = { 0: [{ t: 'text', c: '#111111', s: 14, x: 20, y: 20, text: 'RetryNote', bw: 60, bh: 18 }] };
  const prep1 = await session.preparePagesForSave([0]);
  let rasterCalls = 0;
  const countingRaster = it => { rasterCalls++; return dummyRasterizer(it); };

  // Build #1 (simulate HTTP save failure: DO NOT call commitSave!)
  const pend1 = session.buildDeltaSync(ann, { 0: 1 }, 1, { ha: 0.55 }, countingRaster, prep1);
  assert.equal(rasterCalls, 1);
  assert.ok(pend1.deltaBytes.length > 0);

  // Build #2 (retry): must rasterize & embed again because commitSave was never called!
  const prep2 = await session.preparePagesForSave([0]);
  const pend2 = session.buildDeltaSync(ann, { 0: 1 }, 1, { ha: 0.55 }, countingRaster, prep2);
  assert.equal(rasterCalls, 2);
  session.commitSave(pend2);

  // Build #3 after commit: must reuse committed image without re-rasterizing!
  ann[0].push({ t: 'pen', c: '#ff3355', w: 2, p: [[5, 5], [15, 15]] });
  const prep3 = await session.preparePagesForSave([0]);
  const pend3 = session.buildDeltaSync(ann, { 0: 2 }, 2, { ha: 0.55 }, countingRaster, prep3);
  assert.equal(rasterCalls, 2);
  session.commitSave(pend3);

  const saved = concatParts(session.getFullParts());
  const pdfJsP0 = await getPdfJsPageInfo(saved, 1);
  assert.ok(pdfJsP0.opsFnCount > 0);
  const pdfLibDoc = await PDFLib.PDFDocument.load(saved);
  assert.equal(pdfLibDoc.getPageCount(), 1);
});

test('encrypted PDF is fast-detected via trailer without incremental saving', async () => {
  const raw = new TextEncoder().encode(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n' +
    '3 0 obj\n<< /Filter /Standard /V 1 /R 2 /O (abc) /U (def) /P -4 >>\nendobj\n' +
    'xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000107 00000 n \n' +
    'trailer\n<< /Size 4 /Root 1 0 R /Encrypt 3 0 R >>\nstartxref\n182\n%%EOF\n'
  );
  const u = await unpackPdfForReader(raw, false, PDFLib);
  assert.equal(u.enc, true);
  assert.equal(u.canIncremental, false);
});
