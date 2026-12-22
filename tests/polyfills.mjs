// Test-only polyfills for environments on Node < 24, where a couple of newer
// built-ins the vendored pdf.js build (www/lib/pdf.worker.min.mjs, pdf.min.mjs)
// relies on are not available yet: Promise.try, and the Uint8Array base64/hex
// methods (Uint8Array.prototype.toHex / Uint8Array.fromBase64). CI and the
// build script target Node 24+, where these are native and these shims are
// skipped entirely.

if (typeof Promise.try !== 'function') {
  Promise.try = function (fn, ...args) {
    return new Promise((resolve) => resolve(fn(...args)));
  };
}

if (typeof Uint8Array.prototype.toHex !== 'function') {
  Object.defineProperty(Uint8Array.prototype, 'toHex', {
    value() {
      return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('hex');
    },
    writable: true,
    configurable: true,
  });
}

if (typeof Uint8Array.fromHex !== 'function') {
  Uint8Array.fromHex = function (hex) {
    return new Uint8Array(Buffer.from(hex, 'hex'));
  };
}

if (typeof Uint8Array.prototype.toBase64 !== 'function') {
  Object.defineProperty(Uint8Array.prototype, 'toBase64', {
    value() {
      return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('base64');
    },
    writable: true,
    configurable: true,
  });
}

if (typeof Uint8Array.fromBase64 !== 'function') {
  Uint8Array.fromBase64 = function (b64) {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  };
}

// Map/Set "upsert" methods (TC39 proposal-upsert), also used by the vendored pdf.js.
if (typeof Map.prototype.getOrInsertComputed !== 'function') {
  Object.defineProperty(Map.prototype, 'getOrInsertComputed', {
    value(key, callbackfn) {
      if (this.has(key)) return this.get(key);
      const value = callbackfn(key);
      this.set(key, value);
      return value;
    },
    writable: true,
    configurable: true,
  });
}

if (typeof Map.prototype.getOrInsert !== 'function') {
  Object.defineProperty(Map.prototype, 'getOrInsert', {
    value(key, value) {
      if (this.has(key)) return this.get(key);
      this.set(key, value);
      return value;
    },
    writable: true,
    configurable: true,
  });
}
