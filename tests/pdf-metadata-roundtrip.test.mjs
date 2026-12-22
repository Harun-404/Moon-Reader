import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { decodeBoundedStream } from '../www/bounded-stream.mjs';
import { sanitizeAnnotations } from '../www/annotation-validation.mjs';

const require = createRequire(import.meta.url);
const PDFLib = require('../www/lib/pdf-lib.min.js');

test('decodes Moon Reader PVOrig and PVItems streams from a saved PDF', async () => {
  const source = await PDFLib.PDFDocument.create();
  source.addPage([300, 400]);
  const sourceBytes = await source.save();

  const outer = await PDFLib.PDFDocument.create();
  outer.addPage([300, 400]);
  const annotations = {
    0: [{ t: 'pen', c: '#ff00aa', w: 2, p: [[10, 20], [12, 22]], note: 'test' }]
  };
  const N = PDFLib.PDFName.of;
  outer.catalog.set(N('PVOrig'), outer.context.register(outer.context.flateStream(sourceBytes)));
  outer.catalog.set(N('PVItems'), outer.context.register(outer.context.flateStream(new TextEncoder().encode(JSON.stringify(annotations)))));

  const saved = await outer.save();
  const reopened = await PDFLib.PDFDocument.load(saved, { ignoreEncryption: true });
  const decode = async key => {
    const stream = reopened.catalog.lookup(N(key));
    const filter = stream.dict.lookup(N('Filter'))?.toString() || '';
    return decodeBoundedStream(stream.contents, filter, 8 * 1024 * 1024, key);
  };
  const recoveredSource = await decode('PVOrig');
  const recoveredJson = await decode('PVItems');
  assert.deepEqual([...recoveredSource], [...sourceBytes]);
  const checked = sanitizeAnnotations(JSON.parse(new TextDecoder().decode(recoveredJson)));
  assert.equal(checked.rejected, 0);
  assert.equal(checked.items[0][0].note, 'test');
});
