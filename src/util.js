'use strict';
const crypto = require('crypto');

// Document id: first 16 hex chars of SHA-1 of the lower-cased path. Same formula as the PowerShell version,
// so the library, thumbnails and saved-revision records of an existing install keep working.
function idOf(p) {
  return crypto.createHash('sha1').update(String(p).toLowerCase(), 'utf8').digest('hex').slice(0, 16);
}

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Serialises async work (used for library.json, which several windows share).
class Mutex {
  constructor() { this._tail = Promise.resolve(); }
  run(fn) {
    const next = this._tail.then(fn, fn);
    this._tail = next.catch(() => {});
    return next;
  }
}

module.exports = { idOf, sha256Hex, sleep, Mutex };
