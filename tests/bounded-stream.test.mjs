import test from 'node:test';
import assert from 'node:assert/strict';
import { CompressionStream } from 'node:stream/web';
import { decodeBoundedStream } from '../www/bounded-stream.mjs';

async function deflate(bytes) {
  const stream = new CompressionStream('deflate');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const chunks = [];
  const writeDone = (async () => { await writer.write(bytes); await writer.close(); })();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  await writeDone;
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk)));
}

test('copies unfiltered data within the limit', async () => {
  const source = new Uint8Array([37, 80, 68, 70, 45]);
  const result = await decodeBoundedStream(source, '', 16, 'test');
  assert.deepEqual([...result], [...source]);
  assert.notEqual(result, source);
});

test('rejects unsupported PDF filters', async () => {
  await assert.rejects(() => decodeBoundedStream(new Uint8Array([1]), '/DCTDecode', 100), /unsupported PDF filter/);
});

test('decodes Flate streams within the expanded-size limit', async () => {
  const source = new TextEncoder().encode('Moon Reader bounded metadata test');
  const zipped = await deflate(source);
  const result = await decodeBoundedStream(new Uint8Array(zipped), '/FlateDecode', 1024, 'test metadata');
  assert.equal(new TextDecoder().decode(result), 'Moon Reader bounded metadata test');
});

test('rejects a compressed stream whose output exceeds the limit', async () => {
  const source = new TextEncoder().encode('A'.repeat(100_000));
  const zipped = await deflate(source);
  await assert.rejects(
    () => decodeBoundedStream(new Uint8Array(zipped), '/FlateDecode', 4096, 'test metadata'),
    /decompressed size limit/
  );
});

test('rejects a compressed stream larger than the raw limit', async () => {
  await assert.rejects(
    () => decodeBoundedStream(new Uint8Array(10), '/FlateDecode', 5, 'test metadata'),
    /compressed size limit/
  );
});
