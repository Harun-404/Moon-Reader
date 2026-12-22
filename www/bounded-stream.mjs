/* Bounded decoder for Moon Reader's private PDF streams. Never inflate untrusted
 * annotation/original streams into an unbounded allocation. */
export async function decodeBoundedStream(raw, filterName, maxBytes, label = 'PDF stream') {
  if (!(raw instanceof Uint8Array)) throw new Error(`${label} is not a byte stream`);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new TypeError('Invalid stream size limit');
  if (raw.byteLength > maxBytes) throw new Error(`${label} exceeds the compressed size limit`);
  if (!filterName) return raw.slice();
  if (filterName !== '/FlateDecode') throw new Error(`${label} uses an unsupported PDF filter`);
  if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot safely decode Moon Reader metadata');

  const decoder = new DecompressionStream('deflate');
  const reader = decoder.readable.getReader();
  const writer = decoder.writable.getWriter();
  const chunks = [];
  let total = 0;
  const writeDone = (async () => {
    await writer.write(raw);
    await writer.close();
  })();

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error(`${label} exceeds the decompressed size limit`);
      chunks.push(value);
    }
    await writeDone;
  } catch (error) {
    try { await reader.cancel(error); } catch {}
    try { await writer.abort(error); } catch {}
    try { await writeDone; } catch {} // consume a write rejection caused by cancelling an oversized stream
    throw error;
  } finally {
    try { reader.releaseLock(); } catch {}
    try { writer.releaseLock(); } catch {}
  }

  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}
