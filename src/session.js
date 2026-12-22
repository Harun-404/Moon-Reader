'use strict';
// One DocSession per Moon Reader window: which PDF the window shows, its revision, and the per-document lock.
//
// The lock stops two windows from editing the SAME PDF at once (each autosave would silently erase the other's
// edits). It is an in-process registry now - all windows live in one Electron process - instead of a named mutex.
const fs = require('fs');
const { idOf } = require('./util');
const { hashFile } = require('./files');

class DocSession {
  constructor({ store, log, locks }) {
    this.store = store; this.log = log; this.locks = locks;
    this.cur = null; this.curRevision = null; this.curStamp = null;
    this.curConflictPath = null; this.curExternalChanged = false; this.hasLock = false;
  }
  get id() { return this.cur ? idOf(this.cur) : null; }

  releaseLock() {
    if (this.hasLock && this.cur) { const id = idOf(this.cur); if (this.locks.get(id) === this) this.locks.delete(id); }
    this.hasLock = false;
  }
  tryLock() {
    if (!this.cur || this.hasLock) return;
    const id = idOf(this.cur), holder = this.locks.get(id);
    if (!holder || holder === this) { this.locks.set(id, this); this.hasLock = true; }
  }
  // a window that lost the race for the lock takes it as soon as it is free
  updateLock() { this.tryLock(); }

  async setCurrent(p) {
    this.releaseLock();
    this.cur = p; this.curConflictPath = null; this.curExternalChanged = false; this.curRevision = null; this.curStamp = null;
    if (!p) return;
    this.tryLock();   // take the lock first: nothing below can then be raced by a second window
    try {
      this.curRevision = await hashFile(p);
      const saved = await this.store.getSavedRevision(p, this.log);
      this.curExternalChanged = !!(saved && this.curRevision && saved !== this.curRevision);
      const st = fs.statSync(p);   // cheap fingerprint of the bytes just hashed; /api/file reuses the hash while size+mtime match
      this.curStamp = { len: st.size, ms: st.mtimeMs };
      if (this.onChange) this.onChange();
    } catch (e) { this.log(`Could not fingerprint the selected PDF: ${e.message}`, 'WARN'); }
  }
  // true when the file on disk still has the size and mtime recorded when it was hashed
  stampUnchanged() {
    if (!this.curRevision || !this.curStamp) return false;
    try { const st = fs.statSync(this.cur); return st.size === this.curStamp.len && st.mtimeMs === this.curStamp.ms; } catch { return false; }
  }
  setStamp() { try { const st = fs.statSync(this.cur); this.curStamp = { len: st.size, ms: st.mtimeMs }; } catch { this.curStamp = null; } }
  dispose() { this.releaseLock(); this.cur = null; }
}

module.exports = { DocSession };
