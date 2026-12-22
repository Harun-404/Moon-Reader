'use strict';
// Revision hashing and safe PDF writing. Behaviour matches the PowerShell version:
//  - a "revision" is the SHA-256 of the exact bytes on disk
//  - full saves go through a temp file + atomic swap, never delete the original first
//  - nothing is written if the file on disk is no longer the revision the page loaded
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { sleep } = require('./util');

async function hashFile(p, upTo) {
  const h = crypto.createHash('sha256');
  const fh = await fsp.open(p, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let pos = 0;
    for (;;) {
      const want = upTo == null ? buf.length : Math.min(buf.length, upTo - pos);
      if (want <= 0) break;
      const { bytesRead } = await fh.read(buf, 0, want, pos);
      if (!bytesRead) break;
      h.update(buf.subarray(0, bytesRead)); pos += bytesRead;
    }
  } finally { await fh.close(); }
  return h.digest('hex');
}
const hashBytes = (b) => crypto.createHash('sha256').update(b).digest('hex');
async function fileRevision(p) { try { return p && fs.existsSync(p) ? await hashFile(p) : null; } catch { return null; } }

// Replace dest with tmp. Never leaves a moment where the user's PDF exists nowhere.
async function swapFile(tmp, dest) {
  if (!fs.existsSync(dest)) { await fsp.rename(tmp, dest); return; }
  try { await fsp.rename(tmp, dest); return; } catch {}   // atomic replace (MoveFileEx REPLACE_EXISTING on Windows)
  if (!fs.existsSync(dest)) { await fsp.rename(tmp, dest); return; }
  const aside = `${dest}.mr-old-${crypto.randomBytes(4).toString('hex')}`;
  await fsp.rename(dest, aside);
  try { await fsp.rename(tmp, dest); }
  catch (why) {
    try { if (fs.existsSync(dest)) await fsp.unlink(dest); await fsp.rename(aside, dest); } catch {}
    throw why;
  }
  try { await fsp.unlink(aside); } catch {}
}

async function writeSafeFile(bytes, dest, beforeSwap) {
  const tmp = `${dest}.tmp-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  let last = new Error('write failed');
  try {
    for (let a = 0; a < 6; a++) {
      try {
        await fsp.writeFile(tmp, bytes);
        if (beforeSwap) await beforeSwap();
        await swapFile(tmp, dest);
        return true;
      } catch (e) {
        if (e && e.code === 'EMR_CONFLICT') throw e;
        last = e; await sleep(200 * (a + 1));
      }
    }
    throw last;
  } finally { try { if (fs.existsSync(tmp)) await fsp.unlink(tmp); } catch {} }
}

// Full save: only if dest still has the revision the page loaded. The check is repeated right before the swap,
// so the window in which another program could slip a change in is a few milliseconds.
// false = the file really is different (or gone). A failed read or write (file locked, disk full...) throws instead, so the page retries.
async function tryWriteIfRevision(bytes, dest, expectedRevision, log) {
  const unchanged = async () => {
    try { return (await hashFile(dest)) === expectedRevision; }
    catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  };
  try {
    if (!(await unchanged())) return false;
    await writeSafeFile(bytes, dest, async () => {
      if (!(await unchanged())) { const e = new Error('changed during save'); e.code = 'EMR_CONFLICT'; throw e; }
    });
    return true;
  } catch (e) {
    if (log) log(`Could not safely replace '${dest}': ${e.message}`, 'WARN');
    if (e.code === 'EMR_CONFLICT') return false;
    throw e;
  }
}

// Incremental save: append `delta` only if dest is exactly the expected length and revision.
async function tryAppendIfRevision(delta, dest, expectedRevision, expectedLength) {
  let fh = null, lastErr = null;
  for (let a = 0; a < 5; a++) {
    try { fh = await fsp.open(dest, 'r+'); break; } catch (e) { lastErr = e; if (a < 4) await sleep(100 * (a + 1)); }
  }
  if (!fh) {
    const cur = await fileRevision(dest);
    if (cur && cur !== expectedRevision) return { status: 'conflict' };
    throw lastErr;
  }
  try {
    const st = await fh.stat();
    if (st.size !== expectedLength) return { status: 'conflict' };
    const h = crypto.createHash('sha256'); const buf = Buffer.allocUnsafe(1 << 20); let pos = 0;
    while (pos < st.size) { const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, st.size - pos), pos); if (!bytesRead) break; h.update(buf.subarray(0, bytesRead)); pos += bytesRead; }
    if (pos !== st.size || h.digest('hex') !== expectedRevision) return { status: 'conflict' };
    try {
      let off = 0; while (off < delta.length) { const { bytesWritten } = await fh.write(delta, off, delta.length - off, expectedLength + off); off += bytesWritten; }
      await fh.sync();
    } catch (e) { try { await fh.truncate(expectedLength); await fh.sync(); } catch {} throw e; }
    const h2 = crypto.createHash('sha256'); pos = 0; const total = expectedLength + delta.length;
    while (pos < total) { const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, total - pos), pos); if (!bytesRead) break; h2.update(buf.subarray(0, bytesRead)); pos += bytesRead; }
    return { status: 'ok', revision: h2.digest('hex') };
  } finally { await fh.close(); }
}

module.exports = { hashFile, hashBytes, fileRevision, swapFile, writeSafeFile, tryWriteIfRevision, tryAppendIfRevision };
