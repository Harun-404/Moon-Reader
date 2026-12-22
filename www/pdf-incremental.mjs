/*
 * Incremental PDF reader and writer for Moon Reader (ISO 32000-1 §7.5.6 & §7.5.8).
 *
 * Instead of re-parsing, re-embedding PVOrig, and rewriting the entire PDF on every
 * autosave, Moon Reader appends only changed objects, an updated xref section (or
 * /Type /XRef stream for cross-reference-stream PDFs), and a trailer linking /Prev
 * back to the previous cross-reference section.
 */
import { decodeBoundedStream } from './bounded-stream.mjs';
import { sanitizeAnnotations, ANNOTATION_LIMITS } from './annotation-validation.mjs';

const MAX_SYSTEM_STREAM_BYTES = 64 * 1024 * 1024;
const MAX_STATE_JSON_BYTES = 2 * 1024 * 1024;
const MAX_XREF_CHAIN_DEPTH = 4096;
const asciiEncoder = new TextEncoder();

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function toLatin1(bytes) {
  let out = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + step)));
  }
  return out;
}

function isPdfWhitespace(byte) {
  return byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;
}

function skipWsAndComments(bytes, pos) {
  const len = bytes.length;
  while (pos < len) {
    const b = bytes[pos];
    if (isPdfWhitespace(b)) {
      pos++;
    } else if (b === 37) { // '%'
      while (pos < len && bytes[pos] !== 10 && bytes[pos] !== 13) pos++;
    } else {
      break;
    }
  }
  return pos;
}

function matchAsciiAt(bytes, pos, text) {
  if (pos < 0 || pos + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[pos + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function readAsciiInt(bytes, pos) {
  const len = bytes.length;
  pos = skipWsAndComments(bytes, pos);
  let start = pos;
  while (pos < len && bytes[pos] >= 48 && bytes[pos] <= 57) pos++;
  if (pos === start) return null;
  let val = 0;
  for (let i = start; i < pos; i++) val = val * 10 + (bytes[i] - 48);
  return { value: val, nextPos: pos };
}

function parseIndirectHeaderAt(bytes, offset) {
  let pos = skipWsAndComments(bytes, offset);
  const objN = readAsciiInt(bytes, pos);
  if (!objN) return null;
  pos = objN.nextPos;
  const genN = readAsciiInt(bytes, pos);
  if (!genN) return null;
  pos = skipWsAndComments(bytes, genN.nextPos);
  if (!matchAsciiAt(bytes, pos, 'obj')) return null;
  const after = pos + 3;
  if (after < bytes.length && !isPdfWhitespace(bytes[after]) && bytes[after] !== 60 && bytes[after] !== 91 && bytes[after] !== 47 && bytes[after] !== 40) {
    return null;
  }
  return { objNum: objN.value, gen: genN.value, bodyPos: after };
}

export function findLastStartXRef(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) return null;
  const scanStart = Math.max(0, bytes.length - 65536);
  const tailStr = toLatin1(bytes.subarray(scanStart));
  const rx = /(?:^|[\s\r\n\x00])startxref[\s\r\n]+(\d+)[\s\r\n]+%%EOF/g;
  let match = null;
  let last = null;
  while ((match = rx.exec(tailStr)) !== null) last = match;
  if (!last) return null;
  const offset = Number(last[1]);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length) return null;
  return offset;
}

function applyPngPredictor(raw, columns, colors, bpc) {
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowBytes = Math.ceil((columns * colors * bpc) / 8);
  const stride = rowBytes + 1;
  if (rowBytes <= 0 || raw.length === 0) return raw;
  const rowCount = Math.ceil(raw.length / stride);
  const out = new Uint8Array(rowCount * rowBytes);
  let outLen = 0;

  for (let row = 0; row < rowCount; row++) {
    const inStart = row * stride;
    if (inStart >= raw.length) break;
    const filter = raw[inStart];
    const avail = Math.min(rowBytes, raw.length - inStart - 1);
    const outStart = row * rowBytes;
    const prevStart = (row - 1) * rowBytes;

    for (let c = 0; c < avail; c++) {
      const x = raw[inStart + 1 + c];
      const left = c >= bpp ? out[outStart + c - bpp] : 0;
      const up = row > 0 ? out[prevStart + c] : 0;
      const upLeft = row > 0 && c >= bpp ? out[prevStart + c - bpp] : 0;
      let val;
      if (filter === 0) val = x;
      else if (filter === 1) val = x + left;
      else if (filter === 2) val = x + up;
      else if (filter === 3) val = x + ((left + up) >> 1);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        val = x + pr;
      } else {
        throw new Error(`Unsupported PNG predictor filter ${filter}`);
      }
      out[outStart + c] = val & 0xff;
    }
    outLen += avail;
  }
  return outLen === out.length ? out : out.subarray(0, outLen);
}

function applyTiffPredictor2(raw, columns, colors, bpc) {
  if (bpc !== 8) throw new Error(`Unsupported TIFF predictor bit depth ${bpc}`);
  const bpp = Math.max(1, colors);
  const rowBytes = columns * colors;
  if (rowBytes <= 0) return raw;
  const out = raw.slice();
  for (let base = 0; base < out.length; base += rowBytes) {
    const limit = Math.min(rowBytes, out.length - base);
    for (let c = bpp; c < limit; c++) {
      out[base + c] = (out[base + c] + out[base + c - bpp]) & 0xff;
    }
  }
  return out;
}

export function applyDecodeParms(decoded, decodeParms, PDFLib) {
  if (!decodeParms || !(decodeParms instanceof PDFLib.PDFDict)) return decoded;
  const N = PDFLib.PDFName.of;
  const predObj = decodeParms.lookup(N('Predictor'));
  const predictor = predObj instanceof PDFLib.PDFNumber ? predObj.asNumber() : 1;
  if (predictor <= 1) return decoded;
  const colObj = decodeParms.lookup(N('Columns'));
  const colorsObj = decodeParms.lookup(N('Colors'));
  const bpcObj = decodeParms.lookup(N('BitsPerComponent'));
  const columns = colObj instanceof PDFLib.PDFNumber ? colObj.asNumber() : 1;
  const colors = colorsObj instanceof PDFLib.PDFNumber ? colorsObj.asNumber() : 1;
  const bpc = bpcObj instanceof PDFLib.PDFNumber ? bpcObj.asNumber() : 8;
  if (predictor === 2) return applyTiffPredictor2(decoded, columns, colors, bpc);
  if (predictor >= 10 && predictor <= 15) return applyPngPredictor(decoded, columns, colors, bpc);
  throw new Error(`Unsupported PDF stream predictor ${predictor}`);
}

async function decodeSystemStream(rawStream, PDFLib, maxBytes = MAX_SYSTEM_STREAM_BYTES) {
  const N = PDFLib.PDFName.of;
  const dict = rawStream.dict;
  const filter = dict.lookup(N('Filter'));
  const parms = dict.lookup(N('DecodeParms'));

  let decoded;
  if (!filter) {
    if (rawStream.contents.byteLength > maxBytes) throw new Error('PDF stream exceeds size limit');
    decoded = rawStream.contents;
  } else if (
    (filter instanceof PDFLib.PDFName && filter.toString() === '/FlateDecode') ||
    (filter instanceof PDFLib.PDFArray && filter.size() === 1 && filter.lookup(0)?.toString() === '/FlateDecode')
  ) {
    try {
      decoded = await decodeBoundedStream(rawStream.contents, '/FlateDecode', maxBytes, 'PDF system stream');
    } catch (err) {
      // Some PDF writers omit zlib wrappers or leave trailing padding bytes; fall back to pdf-lib only when compressed size is already bounded
      if (rawStream.contents.byteLength > maxBytes || String(err?.message || '').includes('exceeds the decompressed size limit')) {
        throw err;
      }
      decoded = PDFLib.decodePDFRawStream(rawStream).decode();
      if (decoded.byteLength > maxBytes) throw new Error('PDF stream exceeds size limit');
    }
  } else {
    if (rawStream.contents.byteLength > maxBytes) throw new Error('PDF stream exceeds size limit');
    decoded = PDFLib.decodePDFRawStream(rawStream).decode();
    if (decoded.byteLength > maxBytes) throw new Error('PDF stream exceeds size limit');
  }

  const activeParms = parms instanceof PDFLib.PDFArray ? parms.lookup(0) : parms;
  return applyDecodeParms(decoded, activeParms, PDFLib);
}

function parseXRefStreamEntries(decoded, dict, PDFLib) {
  const N = PDFLib.PDFName.of;
  const sizeObj = dict.lookup(N('Size'), PDFLib.PDFNumber);
  const wArr = dict.lookup(N('W'), PDFLib.PDFArray);
  if (!wArr || wArr.size() < 3) throw new Error('Invalid /W array in XRef stream');
  const w0 = wArr.lookup(0, PDFLib.PDFNumber).asNumber();
  const w1 = wArr.lookup(1, PDFLib.PDFNumber).asNumber();
  const w2 = wArr.lookup(2, PDFLib.PDFNumber).asNumber();
  if (w0 < 0 || w1 < 0 || w2 < 0 || w0 > 8 || w1 > 8 || w2 > 8) throw new Error('Invalid XRef entry byte widths');

  const subsections = [];
  const indexObj = dict.lookup(N('Index'));
  if (indexObj instanceof PDFLib.PDFArray) {
    for (let i = 0; i + 1 < indexObj.size(); i += 2) {
      subsections.push([
        indexObj.lookup(i, PDFLib.PDFNumber).asNumber(),
        indexObj.lookup(i + 1, PDFLib.PDFNumber).asNumber(),
      ]);
    }
  } else {
    subsections.push([0, sizeObj.asNumber()]);
  }

  const readUint = (buf, pos, width) => {
    let val = 0;
    for (let i = 0; i < width; i++) val = val * 256 + buf[pos + i];
    return val;
  };

  const entryWidth = w0 + w1 + w2;
  const entries = [];
  let pos = 0;
  for (const [firstObj, count] of subsections) {
    for (let k = 0; k < count; k++) {
      if (pos + entryWidth > decoded.length) throw new Error('Truncated XRef stream');
      const type = w0 === 0 ? 1 : readUint(decoded, pos, w0);
      const f1 = readUint(decoded, pos + w0, w1);
      const f2 = readUint(decoded, pos + w0 + w1, w2);
      pos += entryWidth;
      entries.push({ objNum: firstObj + k, type, f1, f2 });
    }
  }
  return entries;
}

function parseClassicXRefTable(bytes, offset, PDFLib, ctx) {
  let pos = skipWsAndComments(bytes, offset);
  if (!matchAsciiAt(bytes, pos, 'xref')) throw new Error('Expected xref keyword');
  pos += 4;

  const entries = [];
  while (pos < bytes.length) {
    pos = skipWsAndComments(bytes, pos);
    if (matchAsciiAt(bytes, pos, 'trailer')) {
      pos += 7;
      break;
    }
    const first = readAsciiInt(bytes, pos);
    if (!first) throw new Error('Malformed xref subsection header');
    const count = readAsciiInt(bytes, first.nextPos);
    if (!count) throw new Error('Malformed xref subsection count');
    pos = count.nextPos;

    for (let k = 0; k < count.value; k++) {
      const offTok = readAsciiInt(bytes, pos);
      if (!offTok) throw new Error('Malformed xref entry offset');
      const genTok = readAsciiInt(bytes, offTok.nextPos);
      if (!genTok) throw new Error('Malformed xref entry generation');
      let flagPos = skipWsAndComments(bytes, genTok.nextPos);
      const flag = bytes[flagPos];
      if (flag !== 110 && flag !== 102) throw new Error('Malformed xref entry flag'); // 'n' or 'f'
      pos = flagPos + 1;
      entries.push({
        objNum: first.value + k,
        type: flag === 102 ? 0 : 1,
        f1: offTok.value,
        f2: genTok.value,
      });
    }
  }

  pos = skipWsAndComments(bytes, pos);
  const trailerDict = PDFLib.PDFObjectParser.forBytes(bytes.subarray(pos), ctx).parseObject();
  if (!(trailerDict instanceof PDFLib.PDFDict)) throw new Error('Expected trailer dictionary');
  return { entries, trailerDict };
}

function getSliceForOffset(baseBytes, tailBytes, offset) {
  if (offset < baseBytes.length) return baseBytes.subarray(offset);
  if (tailBytes && offset < baseBytes.length + tailBytes.length) {
    return tailBytes.subarray(offset - baseBytes.length);
  }
  throw new Error(`PDF offset ${offset} out of bounds`);
}

function concatUint8Arrays(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export class PdfIndex {
  constructor(baseBytes, tailBytes, PDFLib) {
    this.baseBytes = baseBytes;
    this.tailBytes = tailBytes;
    this.totalLength = baseBytes.length + (tailBytes ? tailBytes.length : 0);
    this.PDFLib = PDFLib;
    this.N = PDFLib.PDFName.of;
    this.tmpCtx = PDFLib.PDFContext.create();
    this.xrefMap = new Map();
    this.objectCache = new Map();
    this.parsedObjStms = new Set();
    this.lastXRefOffset = 0;
    this.useXRefStream = false;
    this.size = 1;
    this.rootRef = null;
    this.encryptRef = null;
    this.infoRef = null;
    this.idObj = null;
  }

  sliceAt(offset) {
    return getSliceForOffset(this.baseBytes, this.tailBytes, offset);
  }

  setTailBytes(tailBytes) {
    this.tailBytes = tailBytes;
    this.totalLength = this.baseBytes.length + (tailBytes ? tailBytes.length : 0);
  }

  async init() {
    const fullView = this.tailBytes && this.tailBytes.length
      ? concatUint8Arrays([this.baseBytes, this.tailBytes])
      : this.baseBytes;
    const lastOffset = findLastStartXRef(fullView);
    if (lastOffset == null) throw new Error('Missing startxref / %%EOF');
    this.lastXRefOffset = lastOffset;

    const visited = new Set();
    const queue = [{ offset: lastOffset, isMain: true }];
    let maxObjNum = 0;
    let isNewest = true;

    while (queue.length) {
      if (visited.size >= MAX_XREF_CHAIN_DEPTH) throw new Error('XRef chain exceeds depth limit');
      const item = queue.shift();
      const off = item.offset;
      if (visited.has(off) || off < 0 || off >= fullView.length) continue;
      visited.add(off);

      const wsOff = skipWsAndComments(fullView, off);
      let dict;
      let entries;
      let sectionIsStream = false;

      if (matchAsciiAt(fullView, wsOff, 'xref')) {
        const parsed = parseClassicXRefTable(fullView, wsOff, this.PDFLib, this.tmpCtx);
        dict = parsed.trailerDict;
        entries = parsed.entries;
      } else {
        const hdr = parseIndirectHeaderAt(fullView, wsOff);
        if (!hdr) throw new Error(`Invalid XRef section at offset ${off}`);
        const obj = this.PDFLib.PDFObjectParser.forBytes(fullView.subarray(hdr.bodyPos), this.tmpCtx).parseObject();
        if (!(obj instanceof this.PDFLib.PDFRawStream) || obj.dict.lookup(this.N('Type')) !== this.N('XRef')) {
          throw new Error(`Expected /Type /XRef stream at offset ${off}`);
        }
        const decoded = await decodeSystemStream(obj, this.PDFLib);
        entries = parseXRefStreamEntries(decoded, obj.dict, this.PDFLib);
        dict = obj.dict;
        sectionIsStream = true;
      }

      for (const e of entries) {
        if (e.objNum > maxObjNum) maxObjNum = e.objNum;
        if (!this.xrefMap.has(e.objNum)) {
          if (e.type === 0) this.xrefMap.set(e.objNum, { type: 'f', gen: e.f2 });
          else if (e.type === 1) this.xrefMap.set(e.objNum, { type: 'n', offset: e.f1, gen: e.f2 });
          else if (e.type === 2) this.xrefMap.set(e.objNum, { type: 'objstm', stmObjNum: e.f1, index: e.f2 });
        }
      }

      const sz = dict.lookup(this.N('Size'));
      if (sz instanceof this.PDFLib.PDFNumber) {
        this.size = Math.max(this.size, sz.asNumber());
      }

      if (isNewest) {
        isNewest = false;
        this.useXRefStream = sectionIsStream;
        this.rootRef = dict.get(this.N('Root')) || null;
        this.encryptRef = dict.get(this.N('Encrypt')) || null;
        this.infoRef = dict.get(this.N('Info')) || null;
        this.idObj = dict.get(this.N('ID')) || null;
      }

      const xrefStm = dict.lookup(this.N('XRefStm'));
      if (xrefStm instanceof this.PDFLib.PDFNumber) {
        queue.push({ offset: xrefStm.asNumber(), isMain: false });
      }
      const prev = dict.lookup(this.N('Prev'));
      if (prev instanceof this.PDFLib.PDFNumber) {
        queue.push({ offset: prev.asNumber(), isMain: false });
      }
    }

    this.size = Math.max(this.size, maxObjNum + 1);
    if (!this.rootRef && !this.encryptRef) {
      throw new Error('Trailer missing /Root reference');
    }
  }

  async getObject(refOrObj, depth = 0) {
    if (depth > 32) throw new Error('Circular indirect reference');
    if (!(refOrObj instanceof this.PDFLib.PDFRef)) return refOrObj;
    const objNum = refOrObj.objectNumber;
    if (this.objectCache.has(objNum)) return this.objectCache.get(objNum);

    const entry = this.xrefMap.get(objNum);
    if (!entry || entry.type === 'f') return undefined;

    if (entry.type === 'n') {
      const slice = this.sliceAt(entry.offset);
      const hdr = parseIndirectHeaderAt(slice, 0);
      if (!hdr || hdr.objNum !== objNum) {
        throw new Error(`Object header mismatch for ${objNum} 0 R at ${entry.offset}`);
      }
      let obj = this.PDFLib.PDFObjectParser.forBytes(slice.subarray(hdr.bodyPos), this.tmpCtx).parseObject();
      if (obj instanceof this.PDFLib.PDFRawStream) {
        const rawLen = obj.dict.get(this.N('Length'));
        if (rawLen instanceof this.PDFLib.PDFRef && !this.tmpCtx.lookup(rawLen)) {
          const lenObj = await this.getObject(rawLen, depth + 1);
          if (lenObj instanceof this.PDFLib.PDFNumber) {
            this.tmpCtx.assign(rawLen, lenObj);
            obj = this.PDFLib.PDFObjectParser.forBytes(slice.subarray(hdr.bodyPos), this.tmpCtx).parseObject();
          }
        }
      }
      this.objectCache.set(objNum, obj);
      this.tmpCtx.assign(this.PDFLib.PDFRef.of(objNum, entry.gen), obj);
      return obj;
    }

    if (entry.type === 'objstm') {
      if (!this.parsedObjStms.has(entry.stmObjNum)) {
        this.parsedObjStms.add(entry.stmObjNum);
        const stmObj = await this.getObject(this.PDFLib.PDFRef.of(entry.stmObjNum, 0), depth + 1);
        if (!(stmObj instanceof this.PDFLib.PDFRawStream)) {
          throw new Error(`Expected ObjStm at ${entry.stmObjNum} 0 R`);
        }
        const decoded = await decodeSystemStream(stmObj, this.PDFLib);
        const cleanDict = stmObj.dict.clone(this.tmpCtx);
        cleanDict.delete(this.N('Filter'));
        cleanDict.delete(this.N('DecodeParms'));
        cleanDict.set(this.N('Length'), this.PDFLib.PDFNumber.of(decoded.length));
        const plainStm = this.PDFLib.PDFRawStream.of(cleanDict, decoded);
        const parser = this.PDFLib.PDFObjectStreamParser.forStream(plainStm);
        const offsetsAndNums = parser.parseOffsetsAndObjectNumbers();
        const firstOffset = cleanDict.lookup(this.N('First'), this.PDFLib.PDFNumber).asNumber();
        const stmBytes = this.PDFLib.decodePDFRawStream(plainStm).decode();
        for (const item of offsetsAndNums) {
          const currentEntry = this.xrefMap.get(item.objectNumber);
          if (currentEntry && currentEntry.type === 'objstm' && currentEntry.stmObjNum === entry.stmObjNum) {
            const parsedVal = this.PDFLib.PDFObjectParser.forBytes(stmBytes.subarray(firstOffset + item.offset), this.tmpCtx).parseObject();
            this.objectCache.set(item.objectNumber, parsedVal);
            this.tmpCtx.assign(this.PDFLib.PDFRef.of(item.objectNumber, 0), parsedVal);
          }
        }
      }
      return this.objectCache.get(objNum);
    }
    return undefined;
  }

  async resolve(val) {
    let cur = val;
    for (let i = 0; i < 16 && cur instanceof this.PDFLib.PDFRef; i++) {
      cur = await this.getObject(cur);
    }
    return cur;
  }

  async getPageInfo(pageIndex) {
    const catalog = await this.resolve(this.rootRef);
    const pagesRef = catalog.get(this.N('Pages'));
    let cursor = 0;

    const walk = async (nodeRef, inherited) => {
      const node = await this.resolve(nodeRef);
      if (!(node instanceof this.PDFLib.PDFDict)) return null;

      const nextInherited = {
        Resources: node.get(this.N('Resources')) || inherited.Resources,
        MediaBox: node.get(this.N('MediaBox')) || inherited.MediaBox,
        CropBox: node.get(this.N('CropBox')) || inherited.CropBox,
        Rotate: node.get(this.N('Rotate')) || inherited.Rotate,
      };

      const kids = await this.resolve(node.get(this.N('Kids')));
      if (kids instanceof this.PDFLib.PDFArray) {
        for (let i = 0; i < kids.size(); i++) {
          const kidRef = kids.get(i);
          const kid = await this.resolve(kidRef);
          if (!(kid instanceof this.PDFLib.PDFDict)) continue;
          const isPagesNode = kid.get(this.N('Type')) === this.N('Pages') || kid.get(this.N('Kids')) != null;
          if (isPagesNode) {
            const cntObj = await this.resolve(kid.get(this.N('Count')));
            const cnt = cntObj instanceof this.PDFLib.PDFNumber ? cntObj.asNumber() : 0;
            if (cursor + cnt <= pageIndex) {
              cursor += cnt;
              continue;
            }
            const found = await walk(kidRef, nextInherited);
            if (found) return found;
          } else {
            if (cursor === pageIndex) {
              return {
                pageRef: kidRef instanceof this.PDFLib.PDFRef ? kidRef : null,
                pageDict: kid,
                inherited: {
                  Resources: kid.get(this.N('Resources')) || nextInherited.Resources,
                  MediaBox: kid.get(this.N('MediaBox')) || nextInherited.MediaBox,
                  CropBox: kid.get(this.N('CropBox')) || nextInherited.CropBox,
                  Rotate: kid.get(this.N('Rotate')) || nextInherited.Rotate,
                },
              };
            }
            cursor++;
          }
        }
      }
      return null;
    };

    const info = await walk(pagesRef, {});
    if (!info || !info.pageRef) throw new Error(`Page ${pageIndex} not found`);

    const boxArr = await this.resolve(info.inherited.CropBox || info.inherited.MediaBox);
    if (!(boxArr instanceof this.PDFLib.PDFArray) || boxArr.size() < 4) {
      throw new Error(`Page ${pageIndex} missing CropBox/MediaBox`);
    }
    const n0 = (await this.resolve(boxArr.get(0))).asNumber();
    const n1 = (await this.resolve(boxArr.get(1))).asNumber();
    const n2 = (await this.resolve(boxArr.get(2))).asNumber();
    const n3 = (await this.resolve(boxArr.get(3))).asNumber();
    const cropBox = {
      x: Math.min(n0, n2),
      y: Math.min(n1, n3),
      width: Math.abs(n2 - n0),
      height: Math.abs(n3 - n1),
    };
    const rotObj = info.inherited.Rotate ? await this.resolve(info.inherited.Rotate) : null;
    const rawRot = rotObj instanceof this.PDFLib.PDFNumber ? rotObj.asNumber() : 0;
    const rot = ((rawRot % 360) + 360) % 360;
    return { ...info, cropBox, rot };
  }
}

export async function openPdfIndex(bytes, PDFLib) {
  const index = new PdfIndex(bytes, null, PDFLib);
  await index.init();
  return index;
}

function sanitizeIncrementalState(raw, xrefSize) {
  if (!isRecord(raw) || raw.v !== 2) throw new Error('Unsupported PVState version');
  const validObj = v => Number.isSafeInteger(v) && v >= 1 && v < xrefSize;
  const q = raw.q == null ? null : validObj(raw.q) ? raw.q : (() => { throw new Error('Invalid PVState.q'); })();
  const Q = raw.Q == null ? null : validObj(raw.Q) ? raw.Q : (() => { throw new Error('Invalid PVState.Q'); })();

  const gs = Object.create(null);
  if (raw.gs != null) {
    if (!isRecord(raw.gs)) throw new Error('Invalid PVState.gs');
    const entries = Object.entries(raw.gs);
    if (entries.length > 64) throw new Error('Too many ExtGState entries in PVState');
    for (const [k, v] of entries) {
      if (!/^\d+(\.\d+)?$/.test(k) || !isRecord(v) || typeof v.name !== 'string' || !/^[A-Za-z0-9_]{1,32}$/.test(v.name) || !validObj(v.ref)) {
        throw new Error('Invalid ExtGState entry in PVState');
      }
      gs[k] = { name: v.name, ref: v.ref };
    }
  }

  const pages = Object.create(null);
  const usedRefs = new Set();
  if (q != null) usedRefs.add(q);
  if (Q != null) usedRefs.add(Q);

  if (raw.pages != null) {
    if (!isRecord(raw.pages)) throw new Error('Invalid PVState.pages');
    const pEntries = Object.entries(raw.pages);
    if (pEntries.length > ANNOTATION_LIMITS.maxPages) throw new Error('Too many pages in PVState');
    for (const [pk, pv] of pEntries) {
      if (!/^(0|[1-9]\d{0,5})$/.test(pk) || Number(pk) >= ANNOTATION_LIMITS.maxPages || !isRecord(pv)) {
        throw new Error('Invalid page entry in PVState');
      }
      if (!validObj(pv.ov) || !validObj(pv.res)) throw new Error('Invalid page object refs in PVState');
      if (usedRefs.has(pv.ov) || usedRefs.has(pv.res) || pv.ov === pv.res) {
        throw new Error('Duplicate object ref in PVState');
      }
      usedRefs.add(pv.ov);
      usedRefs.add(pv.res);

      const gsNames = Object.create(null);
      if (pv.gsNames != null) {
        if (!isRecord(pv.gsNames)) throw new Error('Invalid page gsNames in PVState');
        const gEntries = Object.entries(pv.gsNames);
        if (gEntries.length > 64) throw new Error('Too many page gsNames in PVState');
        for (const [gk, gv] of gEntries) {
          if (!/^\d+(\.\d+)?$/.test(gk) || typeof gv !== 'string' || !/^[A-Za-z0-9_]{1,32}$/.test(gv)) {
            throw new Error('Invalid page gsName');
          }
          gsNames[gk] = gv;
        }
      }

      const imgs = Object.create(null);
      if (pv.imgs != null) {
        if (!isRecord(pv.imgs)) throw new Error('Invalid page imgs in PVState');
        const iEntries = Object.entries(pv.imgs);
        if (iEntries.length > 1000) throw new Error('Too many cached images in PVState');
        for (const [ik, iv] of iEntries) {
          if (!isRecord(iv) || typeof iv.name !== 'string' || !/^[A-Za-z0-9_]{1,32}$/.test(iv.name) ||
              !validObj(iv.ref) || typeof iv.w !== 'number' || !Number.isFinite(iv.w) || iv.w <= 0 ||
              typeof iv.h !== 'number' || !Number.isFinite(iv.h) || iv.h <= 0) {
            throw new Error('Invalid image entry in PVState');
          }
          imgs[ik] = { name: iv.name, ref: iv.ref, w: iv.w, h: iv.h };
        }
      }

      const imgSeq = Number.isSafeInteger(pv.imgSeq) && pv.imgSeq >= 0 && pv.imgSeq <= 100000 ? pv.imgSeq : 0;
      pages[pk] = { ov: pv.ov, res: pv.res, gsNames, imgs, imgSeq };
    }
  }

  return { v: 2, q, Q, gs, pages };
}

async function decodePrivateJsonStream(stream, maxBytes, label, PDFLib) {
  if (!(stream instanceof PDFLib.PDFRawStream)) throw new Error(`${label} is not a stream`);
  const N = PDFLib.PDFName.of;
  const filterVal = stream.dict.lookup(N('Filter'));
  const filter = filterVal ? filterVal.toString() : '';
  const raw = await decodeBoundedStream(stream.contents, filter, maxBytes, label);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
}

export async function unpackPdfForReader(fileBytes, externalChanged, PDFLib, opts = {}) {
  const maxOrigBytes = opts.maxOrigBytes || 512 * 1024 * 1024;
  const maxJsonBytes = opts.maxJsonBytes || ANNOTATION_LIMITS.maxJsonBytes;

  let index = null;
  try {
    index = await openPdfIndex(fileBytes, PDFLib);
  } catch (indexErr) {
    // Fallback for malformed PDFs whose startxref/xref table cannot be parsed cleanly
    try {
      const d0 = await PDFLib.PDFDocument.load(fileBytes, { ignoreEncryption: true });
      const enc = !!d0.isEncrypted;
      if (externalChanged || enc) return { packed: false, enc, externalChanged: !!externalChanged, canIncremental: false };
      const N = PDFLib.PDFName.of;
      const o = d0.catalog.lookup(N('PVOrig'));
      const j = d0.catalog.lookup(N('PVItems'));
      if (o && j) {
        const inner = await decodeBoundedStream(o.contents, o.dict.lookup(N('Filter'))?.toString() || '', maxOrigBytes, 'embedded source PDF');
        if (inner.length < 5 || toLatin1(inner.subarray(0, 5)) !== '%PDF-') throw new Error('invalid embedded source PDF');
        const parsed = await decodePrivateJsonStream(j, maxJsonBytes, 'annotation metadata', PDFLib);
        const checked = sanitizeAnnotations(parsed);
        let innerEnc = false;
        let innerIndex = null;
        try {
          innerIndex = await openPdfIndex(inner, PDFLib);
          innerEnc = !!innerIndex.encryptRef;
        } catch {
          try { innerEnc = !!(await PDFLib.PDFDocument.load(inner, { ignoreEncryption: true })).isEncrypted; } catch {}
        }
        return {
          packed: true,
          format: 'legacy',
          bytes: inner,
          items: checked.items,
          rejectedAnnotations: checked.rejected,
          enc: innerEnc,
          needsMigration: true,
          canIncremental: !!innerIndex && !innerEnc,
          index: innerIndex,
        };
      }
      return { packed: false, enc: false, canIncremental: false };
    } catch (fallbackErr) {
      console.warn('Moon Reader metadata was invalid; using the visible PDF instead.', fallbackErr || indexErr);
      return { packed: false, enc: false, invalidMetadata: true, canIncremental: false };
    }
  }

  if (index.encryptRef) {
    return { packed: false, enc: true, canIncremental: false, index };
  }
  if (externalChanged) {
    return { packed: false, enc: false, externalChanged: true, canIncremental: true, index };
  }

  try {
    const N = PDFLib.PDFName.of;
    const catalog = await index.resolve(index.rootRef);
    if (!(catalog instanceof PDFLib.PDFDict)) throw new Error('Invalid Catalog object');

    const pvBaseLenObj = await index.resolve(catalog.get(N('PVBaseLen')));
    const pvXRefObj = await index.resolve(catalog.get(N('PVXRef')));
    const pvItemsRef = catalog.get(N('PVItems'));
    const pvStateRef = catalog.get(N('PVState'));
    const pvOrigRef = catalog.get(N('PVOrig'));

    // New incremental format
    if (pvBaseLenObj instanceof PDFLib.PDFNumber && pvXRefObj instanceof PDFLib.PDFNumber && pvItemsRef && pvStateRef) {
      const pvBaseLen = pvBaseLenObj.asNumber();
      const pvXRef = pvXRefObj.asNumber();
      if (pvXRef !== index.lastXRefOffset) {
        // Another PDF editor modified or appended to this file after Moon Reader's last save
        return { packed: false, enc: false, externalChanged: true, canIncremental: true, index };
      }
      if (!Number.isSafeInteger(pvBaseLen) || pvBaseLen < 8 || pvBaseLen > fileBytes.length || toLatin1(fileBytes.subarray(0, 5)) !== '%PDF-') {
        throw new Error('Invalid PVBaseLen');
      }
      const itemsStream = await index.resolve(pvItemsRef);
      const stateStream = await index.resolve(pvStateRef);
      const parsedItems = await decodePrivateJsonStream(itemsStream, maxJsonBytes, 'annotation metadata', PDFLib);
      const checked = sanitizeAnnotations(parsedItems);
      const parsedState = await decodePrivateJsonStream(stateStream, MAX_STATE_JSON_BYTES, 'Moon Reader state', PDFLib);
      const pvState = sanitizeIncrementalState(parsedState, index.size);

      // Verify state object refs don't collide with core PDF objects
      const rootNum = index.rootRef instanceof PDFLib.PDFRef ? index.rootRef.objectNumber : -1;
      const itemsNum = pvItemsRef instanceof PDFLib.PDFRef ? pvItemsRef.objectNumber : -1;
      const stateNum = pvStateRef instanceof PDFLib.PDFRef ? pvStateRef.objectNumber : -1;
      for (const pv of Object.values(pvState.pages)) {
        if (pv.ov === rootNum || pv.res === rootNum || pv.ov === itemsNum || pv.res === itemsNum || pv.ov === stateNum || pv.res === stateNum) {
          throw new Error('PVState conflicts with metadata objects');
        }
        const resObj = await index.resolve(PDFLib.PDFRef.of(pv.res, 0));
        if (!(resObj instanceof PDFLib.PDFDict)) throw new Error('PVState page res is not a PDFDict');
      }

      const baseSlice = fileBytes.subarray(0, pvBaseLen);
      const tailSlice = fileBytes.subarray(pvBaseLen).slice();
      return {
        packed: true,
        format: 'incremental',
        bytes: baseSlice,
        tailBytes: tailSlice,
        totalLength: fileBytes.length,
        items: checked.items,
        rejectedAnnotations: checked.rejected,
        enc: false,
        needsMigration: false,
        canIncremental: true,
        index,
        pvState,
        pvItemsRef: pvItemsRef instanceof PDFLib.PDFRef ? pvItemsRef : null,
        pvStateRef: pvStateRef instanceof PDFLib.PDFRef ? pvStateRef : null,
      };
    }

    // Legacy Moon Reader PVOrig + PVItems format
    if (pvOrigRef && pvItemsRef) {
      const origStream = await index.resolve(pvOrigRef);
      const itemsStream = await index.resolve(pvItemsRef);
      if (!(origStream instanceof PDFLib.PDFRawStream)) throw new Error('PVOrig is not a stream');
      const filterVal = origStream.dict.lookup(N('Filter'));
      const inner = await decodeBoundedStream(origStream.contents, filterVal ? filterVal.toString() : '', maxOrigBytes, 'embedded source PDF');
      if (inner.length < 5 || toLatin1(inner.subarray(0, 5)) !== '%PDF-') throw new Error('invalid embedded source PDF');
      const parsedItems = await decodePrivateJsonStream(itemsStream, maxJsonBytes, 'annotation metadata', PDFLib);
      const checked = sanitizeAnnotations(parsedItems);

      let innerEnc = false;
      let innerIndex = null;
      try {
        innerIndex = await openPdfIndex(inner, PDFLib);
        innerEnc = !!innerIndex.encryptRef;
      } catch {
        try { innerEnc = !!(await PDFLib.PDFDocument.load(inner, { ignoreEncryption: true })).isEncrypted; } catch {}
      }

      return {
        packed: true,
        format: 'legacy',
        bytes: inner,
        items: checked.items,
        rejectedAnnotations: checked.rejected,
        enc: innerEnc,
        needsMigration: true,
        canIncremental: !!innerIndex && !innerEnc,
        index: innerIndex,
      };
    }

    return { packed: false, format: 'plain', enc: false, canIncremental: true, index };
  } catch (e) {
    console.warn('Moon Reader metadata was invalid; using the visible PDF instead.', e);
    return { packed: false, enc: false, invalidMetadata: true, canIncremental: true, index };
  }
}

function pageMapFromBox(b, rot) {
  const f = rot === 90 ? (x, y) => [b.x + y, b.y + x]
    : rot === 180 ? (x, y) => [b.x + b.width - x, b.y + y]
    : rot === 270 ? (x, y) => [b.x + b.width - y, b.y + b.height - x]
    : (x, y) => [b.x + x, b.y + b.height - y];
  return { f, rot };
}

const hexToRgb = h => [1, 3, 5].map(i => +(parseInt(h.slice(i, i + 2), 16) / 255).toFixed(4));
const fmtNum = n => {
  const s = n.toFixed(3);
  return s.indexOf('.') >= 0 ? s.replace(/\.?0+$/, '') || '0' : s;
};

function uniqueDictKey(dict, prefix, startSeq = 0) {
  const N = dict.context.obj ? dict.constructor.name : null;
  void N;
  let seq = startSeq;
  while (true) {
    const candidate = `${prefix}${seq++}`;
    let found = false;
    for (const [k] of dict.entries()) {
      if (k.asString() === '/' + candidate || k.decodeText?.() === candidate || k.toString() === '/' + candidate) {
        found = true;
        break;
      }
    }
    if (!found) return { key: candidate, nextSeq: seq };
  }
}

function cloneDictIntoContext(srcDict, targetCtx, PDFLib) {
  const cloned = targetCtx.obj({});
  if (srcDict instanceof PDFLib.PDFDict) {
    for (const [k, v] of srcDict.entries()) {
      cloned.set(k, v);
    }
  }
  return cloned;
}

function writeAscii(buf, pos, str) {
  for (let i = 0; i < str.length; i++) buf[pos++] = str.charCodeAt(i);
  return str.length;
}

function computeIndirectObjectSize(ref, obj) {
  return ref.sizeInBytes() + 3 + obj.sizeInBytes() + 9;
}

function writeIndirectObject(buf, pos, ref, obj) {
  pos += writeAscii(buf, pos, `${ref.objectNumber} ${ref.generationNumber} obj\n`);
  pos += obj.copyBytesInto(buf, pos);
  pos += writeAscii(buf, pos, '\nendobj\n\n');
  return pos;
}

export class IncrementalPdfSession {
  constructor(baseBytes, unpackResult, PDFLib) {
    this.PDFLib = PDFLib;
    this.N = PDFLib.PDFName.of;
    this.baseBytes = baseBytes;
    this.needsMigration = !!unpackResult.needsMigration;
    this.tailChunks = unpackResult.tailBytes && unpackResult.tailBytes.length ? [unpackResult.tailBytes] : [];
    this.totalLength = this.needsMigration
      ? baseBytes.length
      : baseBytes.length + this.tailChunks.reduce((a, b) => a + b.length, 0);

    const idx = unpackResult.index;
    this.index = idx;
    if (this.needsMigration && idx) {
      // Ensure index points directly to baseBytes (inner clean PDF)
      this.index.baseBytes = baseBytes;
      this.index.setTailBytes(null);
    } else if (idx && this.tailChunks.length) {
      this.index.baseBytes = baseBytes;
      this.index.setTailBytes(this.tailChunks[0]);
    }

    this.lastXRefOffset = idx ? idx.lastXRefOffset : 0;
    this.useXRefStream = idx ? idx.useXRefStream : false;
    this.nextObjNum = idx ? idx.size : 1;
    this.rootRef = idx ? idx.rootRef : null;
    this.infoRef = idx ? idx.infoRef : null;
    this.idObj = idx ? idx.idObj : null;

    this.pvItemsRef = unpackResult.pvItemsRef || null;
    this.pvStateRef = unpackResult.pvStateRef || null;
    this.pvState = unpackResult.pvState || { v: 2, q: null, Q: null, gs: Object.create(null), pages: Object.create(null) };

    this.persistedPageSeq = Object.create(null);
    this.persistedMetaSeq = 0;
    this.pageInfoCache = new Map();
    this.memImgCache = new Map(); // pageIdx -> Map(imgKey -> { name, ref, w, h })
    this.liveResDicts = new Map(); // resObjNum -> cloned PDFDict

    // Seed in-session image cache from persisted PVState
    for (const [pk, pv] of Object.entries(this.pvState.pages)) {
      const m = new Map();
      for (const [ik, iv] of Object.entries(pv.imgs || {})) m.set(ik, { ...iv });
      this.memImgCache.set(Number(pk), m);
    }
  }

  async preparePagesForSave(pageIndices) {
    if (!this.index) throw new Error('PDF index unavailable');
    const out = new Map();
    for (const pageIdx of pageIndices) {
      let info = this.pageInfoCache.get(pageIdx);
      if (!info) {
        info = await this.index.getPageInfo(pageIdx);
        this.pageInfoCache.set(pageIdx, info);
      }
      const pKey = String(pageIdx);
      const pState = this.pvState.pages[pKey];
      let resDict = null;
      let resolvedContents = null;
      let resolvedInheritedRes = null;
      if (pState) {
        if (this.liveResDicts.has(pState.res)) {
          resDict = this.liveResDicts.get(pState.res);
        } else {
          resDict = await this.index.resolve(this.PDFLib.PDFRef.of(pState.res, 0));
        }
        if (resDict instanceof this.PDFLib.PDFDict) {
          const eg = resDict.get(this.N('ExtGState'));
          const xo = resDict.get(this.N('XObject'));
          resolvedInheritedRes = {
            baseRes: resDict,
            extGState: eg ? await this.index.resolve(eg) : null,
            xObject: xo ? await this.index.resolve(xo) : null,
          };
        }
      } else {
        // Resolve page contents and inherited Resources (including indirect ExtGState / XObject)
        const rawContents = info.pageDict.get(this.N('Contents'));
        if (rawContents instanceof this.PDFLib.PDFArray) {
          resolvedContents = [];
          for (let i = 0; i < rawContents.size(); i++) resolvedContents.push(rawContents.get(i));
        } else if (rawContents instanceof this.PDFLib.PDFRef) {
          const target = await this.index.resolve(rawContents);
          if (target instanceof this.PDFLib.PDFArray) {
            resolvedContents = [];
            for (let i = 0; i < target.size(); i++) resolvedContents.push(target.get(i));
          } else if (target) {
            resolvedContents = [rawContents];
          }
        }
        const baseRes = info.inherited.Resources ? await this.index.resolve(info.inherited.Resources) : null;
        if (baseRes instanceof this.PDFLib.PDFDict) {
          const eg = baseRes.get(this.N('ExtGState'));
          const xo = baseRes.get(this.N('XObject'));
          resolvedInheritedRes = {
            baseRes,
            extGState: eg ? await this.index.resolve(eg) : null,
            xObject: xo ? await this.index.resolve(xo) : null,
          };
        }
      }
      out.set(pageIdx, { info, resDict, resolvedContents, resolvedInheritedRes });
    }
    const catalog = await this.index.resolve(this.rootRef);
    return { catalog, pages: out };
  }

  buildDeltaSync(ann, pageEditSeq, metaSeq, cfg, rasterizeTextFn, prepared, forcePages = null) {
    const PDFLib = this.PDFLib;
    const N = this.N;
    const ctx = PDFLib.PDFContext.create();
    let allocObjNum = this.nextObjNum;
    const allocRef = () => PDFLib.PDFRef.of(allocObjNum++, 0);

    const workingState = {
      v: 2,
      q: this.pvState.q,
      Q: this.pvState.Q,
      gs: Object.assign(Object.create(null), this.pvState.gs),
      pages: Object.create(null),
    };
    for (const [pk, pv] of Object.entries(this.pvState.pages)) {
      workingState.pages[pk] = {
        ov: pv.ov,
        res: pv.res,
        gsNames: Object.assign(Object.create(null), pv.gsNames),
        imgs: Object.assign(Object.create(null), pv.imgs),
        imgSeq: pv.imgSeq || 0,
      };
    }

    const dirtyPagesSet = new Set();
    if (forcePages) {
      for (const p of forcePages) dirtyPagesSet.add(p);
    } else {
      for (const k of Object.keys(pageEditSeq)) {
        const p = Number(k);
        if ((pageEditSeq[p] || 0) > (this.persistedPageSeq[p] || 0)) dirtyPagesSet.add(p);
      }
      if (this.needsMigration) {
        for (const [k, list] of Object.entries(ann)) {
          if (list && list.length) dirtyPagesSet.add(Number(k));
        }
      }
    }
    const dirtyPages = [...dirtyPagesSet].sort((a, b) => a - b);

    const writtenObjects = new Map(); // objNum -> [ref, obj]
    const setObj = (ref, obj) => writtenObjects.set(ref.objectNumber, [ref, obj]);
    const updatedResDicts = new Map();
    const pendingMemImgs = new Map();
    const savedPageSeqs = Object.create(null);

    const activeDirtyPages = [];
    for (const pageIdx of dirtyPages) {
      const pKey = String(pageIdx);
      const list = ann[pKey] || ann[pageIdx] || [];
      if (!workingState.pages[pKey] && list.length === 0) {
        savedPageSeqs[pageIdx] = pageEditSeq[pageIdx] || 0;
        continue;
      }
      activeDirtyPages.push(pageIdx);
    }

    if (activeDirtyPages.length > 0) {
      if (workingState.q == null) {
        const qRef = allocRef();
        workingState.q = qRef.objectNumber;
        setObj(qRef, ctx.stream(asciiEncoder.encode('q\n')));
      }
      if (workingState.Q == null) {
        const QRef = allocRef();
        workingState.Q = QRef.objectNumber;
        setObj(QRef, ctx.stream(asciiEncoder.encode('Q\n')));
      }
    }

    const haVal = Number(cfg.ha ?? 0.55);
    const haKey = haVal.toFixed(3);

    for (const pageIdx of activeDirtyPages) {
      const pKey = String(pageIdx);
      const prep = prepared.pages.get(pageIdx);
      if (!prep) continue;
      const { info, resDict: existingResDict, resolvedContents, resolvedInheritedRes } = prep;
      const list = ann[pKey] || ann[pageIdx] || [];
      let pState = workingState.pages[pKey];
      let resDict = null;
      let resDirty = false;

      const ensureResDict = () => {
        if (resDict) return resDict;
        if (pState) {
          resDict = cloneDictIntoContext(existingResDict, ctx, PDFLib);
          if (resolvedInheritedRes?.extGState instanceof PDFLib.PDFDict) {
            resDict.set(N('ExtGState'), cloneDictIntoContext(resolvedInheritedRes.extGState, ctx, PDFLib));
          }
          if (resolvedInheritedRes?.xObject instanceof PDFLib.PDFDict) {
            resDict.set(N('XObject'), cloneDictIntoContext(resolvedInheritedRes.xObject, ctx, PDFLib));
          }
          return resDict;
        }
        resDict = ctx.obj({});
        if (resolvedInheritedRes) {
          for (const [k, v] of resolvedInheritedRes.baseRes.entries()) {
            resDict.set(k, v);
          }
          if (resolvedInheritedRes.extGState instanceof PDFLib.PDFDict) {
            resDict.set(N('ExtGState'), cloneDictIntoContext(resolvedInheritedRes.extGState, ctx, PDFLib));
          }
          if (resolvedInheritedRes.xObject instanceof PDFLib.PDFDict) {
            resDict.set(N('XObject'), cloneDictIntoContext(resolvedInheritedRes.xObject, ctx, PDFLib));
          }
        }
        return resDict;
      };

      if (!pState) {
        const ovRef = allocRef();
        const resRef = allocRef();
        ensureResDict();
        resDirty = true;

        const newPageDict = cloneDictIntoContext(info.pageDict, ctx, PDFLib);
        const contentsArr = ctx.obj([]);
        if (resolvedContents && resolvedContents.length > 0) {
          contentsArr.push(PDFLib.PDFRef.of(workingState.q, 0));
          for (const cRef of resolvedContents) contentsArr.push(cRef);
          contentsArr.push(PDFLib.PDFRef.of(workingState.Q, 0));
        }
        contentsArr.push(ovRef);
        newPageDict.set(N('Contents'), contentsArr);
        newPageDict.set(N('Resources'), resRef);
        setObj(info.pageRef, newPageDict);

        pState = {
          ov: ovRef.objectNumber,
          res: resRef.objectNumber,
          gsNames: Object.create(null),
          imgs: Object.create(null),
          imgSeq: 0,
        };
        workingState.pages[pKey] = pState;
      }

      const needsHighlightGs = list.some(it => it.t === 'hr' || it.t === 'hl' || it.t === 'mk');
      let gsName = null;
      if (needsHighlightGs) {
        if (!workingState.gs[haKey]) {
          const gsRef = allocRef();
          const gsObj = ctx.obj({
            Type: 'ExtGState',
            ca: haVal,
            CA: haVal,
            BM: 'Multiply',
          });
          setObj(gsRef, gsObj);
          workingState.gs[haKey] = {
            name: `PVGS_${Math.round(haVal * 1000)}`,
            ref: gsRef.objectNumber,
          };
        }
        const globalGs = workingState.gs[haKey];
        if (!pState.gsNames[haKey]) {
          const rd = ensureResDict();
          let egDict = rd.get(N('ExtGState'));
          if (!(egDict instanceof PDFLib.PDFDict)) {
            egDict = ctx.obj({});
            rd.set(N('ExtGState'), egDict);
          }
          const picked = uniqueDictKey(egDict, globalGs.name + '_', 0);
          // Prefer exact global name if not already taken
          let chosenName = globalGs.name;
          let exists = false;
          for (const [k] of egDict.entries()) {
            if (k.toString() === '/' + chosenName) { exists = true; break; }
          }
          if (exists) chosenName = picked.key;
          egDict.set(N(chosenName), PDFLib.PDFRef.of(globalGs.ref, 0));
          pState.gsNames[haKey] = chosenName;
          resDirty = true;
        }
        gsName = pState.gsNames[haKey];
      }

      const { f, rot } = pageMapFromBox(info.cropBox, info.rot);
      let ops = '';

      // Pass 1: highlights (underneath ink & text, matching on-screen hc layer)
      for (const it of list) {
        if (it.t === 'hr') {
          const [r, g, b] = hexToRgb(it.c);
          ops += `q\n/${gsName} gs\n${r} ${g} ${b} rg\n`;
          for (const [x, y, w, h] of it.r) {
            const [x0, y0] = f(x, y);
            const [x1, y1] = f(x + w, y);
            const [x2, y2] = f(x + w, y + h);
            const [x3, y3] = f(x, y + h);
            ops += `${fmtNum(x0)} ${fmtNum(y0)} m ${fmtNum(x1)} ${fmtNum(y1)} l ${fmtNum(x2)} ${fmtNum(y2)} l ${fmtNum(x3)} ${fmtNum(y3)} l h\n`;
          }
          ops += 'f\nQ\n';
        } else if (it.t === 'hl' || it.t === 'mk') {
          const [r, g, b] = hexToRgb(it.c);
          ops += `q\n/${gsName} gs\n${r} ${g} ${b} RG\n${fmtNum(it.w)} w\n1 J\n1 j\n`;
          const pts = it.p;
          const [x0, y0] = f(pts[0][0], pts[0][1]);
          ops += `${fmtNum(x0)} ${fmtNum(y0)} m\n`;
          if (pts.length === 1) {
            const [x1, y1] = f(pts[0][0] + 0.01, pts[0][1]);
            ops += `${fmtNum(x1)} ${fmtNum(y1)} l\n`;
          } else {
            for (let i = 1; i < pts.length; i++) {
              const [xi, yi] = f(pts[i][0], pts[i][1]);
              ops += `${fmtNum(xi)} ${fmtNum(yi)} l\n`;
            }
          }
          ops += 'S\nQ\n';
        }
      }

      // Pass 2: pen & text notes
      const pageMemCache = this.memImgCache.get(pageIdx);
      const pendingPageImgs = new Map();
      const activeImgs = Object.create(null);

      for (const it of list) {
        if (it.t === 'pen') {
          const [r, g, b] = hexToRgb(it.c);
          ops += `q\n${r} ${g} ${b} RG\n${fmtNum(it.w)} w\n1 J\n1 j\n`;
          const pts = it.p;
          const [x0, y0] = f(pts[0][0], pts[0][1]);
          ops += `${fmtNum(x0)} ${fmtNum(y0)} m\n`;
          if (pts.length === 1) {
            const [x1, y1] = f(pts[0][0] + 0.01, pts[0][1]);
            ops += `${fmtNum(x1)} ${fmtNum(y1)} l\n`;
          } else {
            for (let i = 1; i < pts.length; i++) {
              const [xi, yi] = f(pts[i][0], pts[i][1]);
              ops += `${fmtNum(xi)} ${fmtNum(yi)} l\n`;
            }
          }
          ops += 'S\nQ\n';
        } else if (it.t === 'text') {
          const imgKey = `${it.c}|${it.s}|${it.text}`;
          let imgInfo = pState.imgs[imgKey] || pendingPageImgs.get(imgKey) || (pageMemCache ? pageMemCache.get(imgKey) : null);
          if (!imgInfo) {
            const raster = rasterizeTextFn(it);
            const pxW = raster.width;
            const pxH = raster.height;
            const imgRef = allocRef();
            let smaskRef = null;
            if (raster.alphaBytes) {
              let hasTrans = false;
              for (let a = 0; a < raster.alphaBytes.length; a++) {
                if (raster.alphaBytes[a] !== 255) { hasTrans = true; break; }
              }
              if (hasTrans) {
                smaskRef = allocRef();
                setObj(smaskRef, ctx.flateStream(raster.alphaBytes, {
                  Type: 'XObject',
                  Subtype: 'Image',
                  Width: pxW,
                  Height: pxH,
                  BitsPerComponent: 8,
                  ColorSpace: 'DeviceGray',
                  Decode: [0, 1],
                }));
              }
            }
            const imgDictExtra = {
              Type: 'XObject',
              Subtype: 'Image',
              Width: pxW,
              Height: pxH,
              BitsPerComponent: 8,
              ColorSpace: 'DeviceRGB',
            };
            if (smaskRef) imgDictExtra.SMask = smaskRef;
            setObj(imgRef, ctx.flateStream(raster.rgbBytes, imgDictExtra));

            const rd = ensureResDict();
            let xoDict = rd.get(N('XObject'));
            if (!(xoDict instanceof PDFLib.PDFDict)) {
              xoDict = ctx.obj({});
              rd.set(N('XObject'), xoDict);
            }
            const picked = uniqueDictKey(xoDict, 'PVI', pState.imgSeq);
            pState.imgSeq = picked.nextSeq;
            xoDict.set(N(picked.key), imgRef);
            resDirty = true;

            imgInfo = {
              name: picked.key,
              ref: imgRef.objectNumber,
              w: pxW / 4,
              h: pxH / 4,
            };
            pendingPageImgs.set(imgKey, imgInfo);
          }
          activeImgs[imgKey] = imgInfo;
          const W = imgInfo.w;
          const H = imgInfo.h;
          const [X, Y] = f(it.x, it.y + H);
          let cm;
          if (rot === 0) cm = `${fmtNum(W)} 0 0 ${fmtNum(H)} ${fmtNum(X)} ${fmtNum(Y)}`;
          else if (rot === 90) cm = `0 ${fmtNum(W)} ${fmtNum(-H)} 0 ${fmtNum(X)} ${fmtNum(Y)}`;
          else if (rot === 180) cm = `${fmtNum(-W)} 0 0 ${fmtNum(-H)} ${fmtNum(X)} ${fmtNum(Y)}`;
          else if (rot === 270) cm = `0 ${fmtNum(-W)} ${fmtNum(H)} 0 ${fmtNum(X)} ${fmtNum(Y)}`;
          else {
            const rad = (rot * Math.PI) / 180;
            const c = Math.cos(rad);
            const s = Math.sin(rad);
            cm = `${fmtNum(c * W)} ${fmtNum(s * W)} ${fmtNum(-s * H)} ${fmtNum(c * H)} ${fmtNum(X)} ${fmtNum(Y)}`;
          }
          ops += `q\n${cm} cm\n/${imgInfo.name} Do\nQ\n`;
        }
      }
      pState.imgs = activeImgs;

      const ovRef = PDFLib.PDFRef.of(pState.ov, 0);
      const ovStream = ops.length > 0
        ? ctx.flateStream(asciiEncoder.encode(ops))
        : ctx.stream(new Uint8Array(0));
      setObj(ovRef, ovStream);

      if (resDirty && resDict) {
        const resRef = PDFLib.PDFRef.of(pState.res, 0);
        setObj(resRef, resDict);
        updatedResDicts.set(pState.res, resDict);
      }
      if (pendingPageImgs.size > 0) {
        pendingMemImgs.set(pageIdx, pendingPageImgs);
      }
      savedPageSeqs[pageIdx] = pageEditSeq[pageIdx] || 0;
    }

    // Write PVItems & PVState
    const itemsRef = this.pvItemsRef || allocRef();
    const stateRef = this.pvStateRef || allocRef();
    const itemsBytes = new TextEncoder().encode(JSON.stringify(ann));
    const stateBytes = new TextEncoder().encode(JSON.stringify(workingState));
    setObj(itemsRef, ctx.flateStream(itemsBytes));
    setObj(stateRef, ctx.flateStream(stateBytes));

    // Write updated Catalog
    const newCatalog = cloneDictIntoContext(prepared.catalog, ctx, PDFLib);
    newCatalog.delete(N('PVOrig'));
    newCatalog.set(N('PVBaseLen'), PDFLib.PDFNumber.of(this.baseBytes.length));
    newCatalog.set(N('PVItems'), itemsRef);
    newCatalog.set(N('PVState'), stateRef);
    newCatalog.set(N('PVXRef'), PDFLib.PDFNumber.of(0));
    setObj(this.rootRef, newCatalog);

    // Sort written indirect objects by objectNumber ascending (required by PDFCrossRefSection / PDFCrossRefStream)
    const sortedObjects = [...writtenObjects.values()].sort((a, b) => a[0].objectNumber - b[0].objectNumber);

    // Fixed-point compute exact xref offset so Catalog /PVXRef === startxref
    const startOffset = this.needsMigration ? this.baseBytes.length : this.totalLength;
    const bodyStart = startOffset + 1; // leading '\n'
    let xrefOffset = bodyStart;
    for (let pass = 0; pass < 5; pass++) {
      let bodySize = 0;
      for (const [ref, obj] of sortedObjects) {
        bodySize += computeIndirectObjectSize(ref, obj);
      }
      const nextGuess = bodyStart + bodySize;
      if (pass > 0 && nextGuess === xrefOffset) break;
      xrefOffset = nextGuess;
      newCatalog.set(N('PVXRef'), PDFLib.PDFNumber.of(xrefOffset));
    }

    // Build XRef section (or XRef stream) + trailer
    const maxAllocated = allocObjNum;
    let deltaBytes;
    if (this.useXRefStream) {
      const xrefStreamRef = allocRef();
      const newSize = Math.max(this.nextObjNum, allocObjNum);
      const trailerFields = {
        Size: PDFLib.PDFNumber.of(newSize),
        Root: this.rootRef,
        Prev: PDFLib.PDFNumber.of(this.lastXRefOffset),
      };
      if (this.infoRef) trailerFields.Info = this.infoRef;
      if (this.idObj) trailerFields.ID = this.idObj;
      const xrefStream = PDFLib.PDFCrossRefStream.of(ctx.obj(trailerFields), [], true);

      let cursor = bodyStart;
      for (const [ref] of sortedObjects) {
        xrefStream.addUncompressedEntry(ref, cursor);
        cursor += computeIndirectObjectSize(ref, writtenObjects.get(ref.objectNumber)[1]);
      }
      xrefStream.addUncompressedEntry(xrefStreamRef, xrefOffset);

      const xrefObjSize = computeIndirectObjectSize(xrefStreamRef, xrefStream);
      const trailer = PDFLib.PDFTrailer.forLastCrossRefSectionOffset(xrefOffset);
      const totalDeltaLen = 1 + (xrefOffset - bodyStart) + xrefObjSize + trailer.sizeInBytes() + 1;
      deltaBytes = new Uint8Array(totalDeltaLen);
      let pos = 0;
      deltaBytes[pos++] = 10; // '\n'
      for (const [ref, obj] of sortedObjects) {
        pos = writeIndirectObject(deltaBytes, pos, ref, obj);
      }
      pos = writeIndirectObject(deltaBytes, pos, xrefStreamRef, xrefStream);
      pos += trailer.copyBytesInto(deltaBytes, pos);
      deltaBytes[pos++] = 10;
    } else {
      const newSize = Math.max(this.nextObjNum, maxAllocated);
      const xref = PDFLib.PDFCrossRefSection.createEmpty();
      let cursor = bodyStart;
      for (const [ref, obj] of sortedObjects) {
        xref.addEntry(ref, cursor);
        cursor += computeIndirectObjectSize(ref, obj);
      }
      const trailerFields = {
        Size: PDFLib.PDFNumber.of(newSize),
        Root: this.rootRef,
        Prev: PDFLib.PDFNumber.of(this.lastXRefOffset),
      };
      if (this.infoRef) trailerFields.Info = this.infoRef;
      if (this.idObj) trailerFields.ID = this.idObj;
      const trailerDict = PDFLib.PDFTrailerDict.of(ctx.obj(trailerFields));
      const trailer = PDFLib.PDFTrailer.forLastCrossRefSectionOffset(xrefOffset);

      const totalDeltaLen = 1 + (xrefOffset - bodyStart) + xref.sizeInBytes() + 1 + trailerDict.sizeInBytes() + 2 + trailer.sizeInBytes() + 1;
      deltaBytes = new Uint8Array(totalDeltaLen);
      let pos = 0;
      deltaBytes[pos++] = 10; // '\n'
      for (const [ref, obj] of sortedObjects) {
        pos = writeIndirectObject(deltaBytes, pos, ref, obj);
      }
      pos += xref.copyBytesInto(deltaBytes, pos);
      deltaBytes[pos++] = 10;
      pos += trailerDict.copyBytesInto(deltaBytes, pos);
      deltaBytes[pos++] = 10;
      deltaBytes[pos++] = 10;
      pos += trailer.copyBytesInto(deltaBytes, pos);
      deltaBytes[pos++] = 10;
    }

    for (const p of activeDirtyPages) savedPageSeqs[p] = pageEditSeq[p] || 0;

    return {
      deltaBytes,
      isFullFile: this.needsMigration,
      expectedBaseLength: this.totalLength,
      workingState,
      itemsRef,
      stateRef,
      nextXRefOffset: xrefOffset,
      nextObjNum: Math.max(this.nextObjNum, allocObjNum),
      updatedResDicts,
      pendingMemImgs,
      newCatalog,
      savedPageSeqs,
      savedMetaSeq: metaSeq,
    };
  }

  commitSave(pending) {
    if (this.needsMigration) {
      this.needsMigration = false;
      this.tailChunks = [pending.deltaBytes];
      this.totalLength = this.baseBytes.length + pending.deltaBytes.length;
    } else {
      this.tailChunks.push(pending.deltaBytes);
      this.totalLength += pending.deltaBytes.length;
    }
    this.pvItemsRef = pending.itemsRef;
    this.pvStateRef = pending.stateRef;
    this.pvState = pending.workingState;
    this.lastXRefOffset = pending.nextXRefOffset;
    this.nextObjNum = pending.nextObjNum;
    for (const [resNum, rd] of pending.updatedResDicts.entries()) {
      this.liveResDicts.set(resNum, rd);
    }
    if (pending.pendingMemImgs) {
      for (const [pageIdx, imgsMap] of pending.pendingMemImgs.entries()) {
        let mc = this.memImgCache.get(pageIdx);
        if (!mc) { mc = new Map(); this.memImgCache.set(pageIdx, mc); }
        for (const [k, v] of imgsMap.entries()) mc.set(k, v);
      }
    }
    if (this.index) {
      this.index.setTailBytes(concatUint8Arrays(this.tailChunks));
      this.index.objectCache.set(this.rootRef.objectNumber, pending.newCatalog);
      this.index.lastXRefOffset = pending.nextXRefOffset;
      this.index.size = pending.nextObjNum;
    }
    for (const [p, seq] of Object.entries(pending.savedPageSeqs)) {
      this.persistedPageSeq[p] = Math.max(this.persistedPageSeq[p] || 0, seq);
    }
    this.persistedMetaSeq = Math.max(this.persistedMetaSeq, pending.savedMetaSeq);
  }

  async buildPrintParts(ann, pageEditSeq, metaSeq, cfg, rasterizeTextFn) {
    const pagesNeeded = new Set();
    for (const k of Object.keys(pageEditSeq)) {
      const p = Number(k);
      if ((pageEditSeq[p] || 0) > (this.persistedPageSeq[p] || 0)) pagesNeeded.add(p);
    }
    if (this.needsMigration) {
      for (const [k, list] of Object.entries(ann)) {
        if (list && list.length) pagesNeeded.add(Number(k));
      }
    }
    if (pagesNeeded.size === 0 && metaSeq === this.persistedMetaSeq && !this.needsMigration) {
      return this.getFullParts();
    }
    const prepared = await this.preparePagesForSave([...pagesNeeded]);
    const pending = this.buildDeltaSync(ann, pageEditSeq, metaSeq, cfg, rasterizeTextFn, prepared);
    return this.getFullParts(pending);
  }

  getFullParts(pending = null) {
    if (!pending) return [this.baseBytes, ...this.tailChunks];
    if (pending.isFullFile) return [this.baseBytes, pending.deltaBytes];
    return [this.baseBytes, ...this.tailChunks, pending.deltaBytes];
  }
}
