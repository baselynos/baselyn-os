import { createRequire } from "node:module"; const require = createRequire(import.meta.url);

// home/deploy/pair-phone.ts
import { randomBytes as randomBytes4 } from "node:crypto";
import { readFileSync } from "node:fs";

// packages/line-protocol/src/bytes.ts
function secureRandom() {
  const source = globalThis.crypto;
  if (typeof source?.getRandomValues !== "function") throw new Error("Secure randomness is unavailable");
  return (size) => source.getRandomValues(new Uint8Array(size));
}
function randomOf(random, size) {
  const bytes = random(size);
  if (!(bytes instanceof Uint8Array) || bytes.length !== size) {
    throw new Error("A secure random byte source is required");
  }
  return bytes;
}
function join(...parts) {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}
function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function unhex(text2, size) {
  if (typeof text2 !== "string" || text2.length !== size * 2 || /[^0-9a-f]/.test(text2)) {
    throw new Error("Invalid hexadecimal value");
  }
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = parseInt(text2.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
var encoder = typeof TextEncoder === "function" ? new TextEncoder() : void 0;
var decoder = (() => {
  if (typeof TextDecoder !== "function") return;
  try {
    const candidate = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    if (candidate.fatal && candidate.ignoreBOM) return candidate;
  } catch {
  }
})();
function utf8(input) {
  if (encoder) return encoder.encode(input);
  const bytes = new Uint8Array(input.length * 3);
  let size = 0;
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code >= 55296 && code <= 57343) {
      const low = input.charCodeAt(i + 1);
      if (code < 56320 && low >= 56320 && low <= 57343) {
        code = 65536 + (code - 55296 << 10) + low - 56320;
        i++;
      } else {
        code = 65533;
      }
    }
    if (code < 128) {
      bytes[size++] = code;
    } else if (code < 2048) {
      bytes[size++] = 192 | code >> 6;
      bytes[size++] = 128 | code & 63;
    } else {
      if (code >= 65536) {
        bytes[size++] = 240 | code >> 18;
        bytes[size++] = 128 | code >> 12 & 63;
      } else {
        bytes[size++] = 224 | code >> 12;
      }
      bytes[size++] = 128 | code >> 6 & 63;
      bytes[size++] = 128 | code & 63;
    }
  }
  return bytes.subarray(0, size);
}
var UTF8_MIN = [0, 128, 2048, 65536];
function text(bytes) {
  if (decoder) return decoder.decode(bytes);
  const block = new Uint16Array(Math.min(bytes.length, 4096));
  const pieces = [];
  let used = 0;
  function push(code) {
    block[used++] = code;
    if (used === block.length) {
      pieces.push(String.fromCharCode(...block));
      used = 0;
    }
  }
  for (let i = 0; i < bytes.length; ) {
    const lead = bytes[i++];
    if (lead < 128) {
      push(lead);
      continue;
    }
    const extra = lead < 224 ? 1 : lead < 240 ? 2 : 3;
    if (lead < 194 || lead > 244 || i + extra > bytes.length) throw new Error("Invalid UTF-8");
    let code = lead & 127 >> extra + 1;
    for (let k = 0; k < extra; k++) {
      const part = bytes[i++];
      if ((part & 192) !== 128) throw new Error("Invalid UTF-8");
      code = code << 6 | part & 63;
    }
    if (code < UTF8_MIN[extra] || code > 1114111 || code >= 55296 && code <= 57343) {
      throw new Error("Invalid UTF-8");
    }
    if (code < 65536) push(code);
    else {
      push(55296 | code - 65536 >> 10);
      push(56320 | code - 65536 & 1023);
    }
  }
  if (used) pieces.push(String.fromCharCode(...block.subarray(0, used)));
  return pieces.join("");
}
function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// packages/line-protocol/src/forwarded.ts
var EMOJI = new RegExp("\\p{Extended_Pictographic}[\\ufe0e\\ufe0f]?\\p{Emoji_Modifier}?(?:\\u200d\\p{Extended_Pictographic}[\\ufe0e\\ufe0f]?\\p{Emoji_Modifier}?)*|[0-9#*]\\ufe0f?\\u20e3", "gu");
var JOINING_SCRIPTS = [
  new RegExp("\\p{scx=Arabic}", "u"),
  new RegExp("\\p{scx=Devanagari}", "u"),
  new RegExp("\\p{scx=Bengali}", "u"),
  new RegExp("\\p{scx=Gujarati}", "u"),
  new RegExp("\\p{scx=Gurmukhi}", "u"),
  new RegExp("\\p{scx=Kannada}", "u"),
  new RegExp("\\p{scx=Malayalam}", "u"),
  new RegExp("\\p{scx=Oriya}", "u"),
  new RegExp("\\p{scx=Sinhala}", "u"),
  new RegExp("\\p{scx=Tamil}", "u"),
  new RegExp("\\p{scx=Telugu}", "u")
];
var JOINERS_IN_WORDS = new RegExp("(\\p{L})\\p{M}*[\\u200c\\u200d](?=(\\p{L}))", "gu");
var SOURCES = { messages: "Messages", share: "Shared from another app", selected: "Selected words or file", legacy: "Earlier phone share" };
function readForwarded(value) {
  if (!value || typeof value !== "object") return null;
  const { kind, sender, at, note } = value;
  if (!kind || !Object.hasOwn(SOURCES, kind) || sender !== void 0 && typeof sender !== "string" || at !== void 0 && (typeof at !== "number" || !Number.isFinite(at)) || note !== void 0 && (typeof note !== "string" || kind === "legacy")) return null;
  return { kind, ...sender !== void 0 && { sender }, ...at !== void 0 && { at }, ...note !== void 0 && { note } };
}

// packages/line-protocol/node_modules/@noble/hashes/utils.js
function isBytes(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
}
function anumber(n, title = "") {
  if (typeof n !== "number") {
    const prefix = title && `"${title}" `;
    throw new TypeError(`${prefix}expected number, got ${typeof n}`);
  }
  if (!Number.isSafeInteger(n) || n < 0) {
    const prefix = title && `"${title}" `;
    throw new RangeError(`${prefix}expected integer >= 0, got ${n}`);
  }
}
function abytes(value, length, title = "") {
  const bytes = isBytes(value);
  const len = value?.length;
  const needsLen = length !== void 0;
  if (!bytes || needsLen && len !== length) {
    const prefix = title && `"${title}" `;
    const ofLen = needsLen ? ` of length ${length}` : "";
    const got = bytes ? `length=${len}` : `type=${typeof value}`;
    const message = prefix + "expected Uint8Array" + ofLen + ", got " + got;
    if (!bytes)
      throw new TypeError(message);
    throw new RangeError(message);
  }
  return value;
}
function ahash(h) {
  if (typeof h !== "function" || typeof h.create !== "function")
    throw new TypeError("Hash must wrapped by utils.createHasher");
  anumber(h.outputLen);
  anumber(h.blockLen);
  if (h.outputLen < 1)
    throw new Error('"outputLen" must be >= 1');
  if (h.blockLen < 1)
    throw new Error('"blockLen" must be >= 1');
}
function aexists(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("Hash instance has been destroyed");
  if (checkFinished && instance.finished)
    throw new Error("Hash#digest() has already been called");
}
function aoutput(out, instance) {
  abytes(out, void 0, "digestInto() output");
  const min = instance.outputLen;
  if (out.length < min) {
    throw new RangeError('"digestInto() output" expected to be of length >=' + min);
  }
}
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0);
  }
}
function createView(arr) {
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}
function rotr(word, shift) {
  return word << 32 - shift | word >>> shift;
}
var hasHexBuiltin = /* @__PURE__ */ (() => (
  // @ts-ignore
  typeof Uint8Array.from([]).toHex === "function" && typeof Uint8Array.fromHex === "function"
))();
var hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
function bytesToHex(bytes) {
  abytes(bytes);
  if (hasHexBuiltin)
    return bytes.toHex();
  let hex2 = "";
  for (let i = 0; i < bytes.length; i++) {
    hex2 += hexes[bytes[i]];
  }
  return hex2;
}
var asciis = { _0: 48, _9: 57, A: 65, F: 70, a: 97, f: 102 };
function asciiToBase16(ch) {
  if (ch >= asciis._0 && ch <= asciis._9)
    return ch - asciis._0;
  if (ch >= asciis.A && ch <= asciis.F)
    return ch - (asciis.A - 10);
  if (ch >= asciis.a && ch <= asciis.f)
    return ch - (asciis.a - 10);
  return;
}
function hexToBytes(hex2) {
  if (typeof hex2 !== "string")
    throw new TypeError("hex string expected, got " + typeof hex2);
  if (hasHexBuiltin) {
    try {
      return Uint8Array.fromHex(hex2);
    } catch (error) {
      if (error instanceof SyntaxError)
        throw new RangeError(error.message);
      throw error;
    }
  }
  const hl = hex2.length;
  const al = hl / 2;
  if (hl % 2)
    throw new RangeError("hex string expected, got unpadded hex of length " + hl);
  const array = new Uint8Array(al);
  for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
    const n1 = asciiToBase16(hex2.charCodeAt(hi));
    const n2 = asciiToBase16(hex2.charCodeAt(hi + 1));
    if (n1 === void 0 || n2 === void 0) {
      const char = hex2[hi] + hex2[hi + 1];
      throw new RangeError('hex string expected, got non-hex character "' + char + '" at index ' + hi);
    }
    array[ai] = n1 * 16 + n2;
  }
  return array;
}
function concatBytes(...arrays) {
  let sum = 0;
  for (let i = 0; i < arrays.length; i++) {
    const a = arrays[i];
    abytes(a);
    sum += a.length;
  }
  const res = new Uint8Array(sum);
  for (let i = 0, pad = 0; i < arrays.length; i++) {
    const a = arrays[i];
    res.set(a, pad);
    pad += a.length;
  }
  return res;
}
function createHasher(hashCons, info = {}) {
  const hashC = (msg, opts) => hashCons(opts).update(msg).digest();
  const tmp = hashCons(void 0);
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.canXOF = tmp.canXOF;
  hashC.create = (opts) => hashCons(opts);
  Object.assign(hashC, info);
  return Object.freeze(hashC);
}
function randomBytes(bytesLength = 32) {
  anumber(bytesLength, "bytesLength");
  const cr = typeof globalThis === "object" ? globalThis.crypto : null;
  if (typeof cr?.getRandomValues !== "function")
    throw new Error("crypto.getRandomValues must be defined");
  if (bytesLength > 65536)
    throw new RangeError(`"bytesLength" expected <= 65536, got ${bytesLength}`);
  return cr.getRandomValues(new Uint8Array(bytesLength));
}
var oidNist = (suffix) => ({
  // Current NIST hashAlgs suffixes used here fit in one DER subidentifier octet.
  // Larger suffix values would need base-128 OID encoding and a different length byte.
  oid: Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2, suffix])
});

// packages/line-protocol/node_modules/@noble/hashes/_md.js
function Chi(a, b, c) {
  return a & b ^ ~a & c;
}
function Maj(a, b, c) {
  return a & b ^ a & c ^ b & c;
}
var HashMD = class {
  blockLen;
  outputLen;
  canXOF = false;
  padOffset;
  isLE;
  // For partial updates less than block size
  buffer;
  view;
  finished = false;
  length = 0;
  pos = 0;
  destroyed = false;
  constructor(blockLen, outputLen, padOffset, isLE2) {
    this.blockLen = blockLen;
    this.outputLen = outputLen;
    this.padOffset = padOffset;
    this.isLE = isLE2;
    this.buffer = new Uint8Array(blockLen);
    this.view = createView(this.buffer);
  }
  update(data) {
    aexists(this);
    abytes(data);
    const { view, buffer, blockLen } = this;
    const len = data.length;
    for (let pos = 0; pos < len; ) {
      const take = Math.min(blockLen - this.pos, len - pos);
      if (take === blockLen) {
        const dataView = createView(data);
        for (; blockLen <= len - pos; pos += blockLen)
          this.process(dataView, pos);
        continue;
      }
      buffer.set(data.subarray(pos, pos + take), this.pos);
      this.pos += take;
      pos += take;
      if (this.pos === blockLen) {
        this.process(view, 0);
        this.pos = 0;
      }
    }
    this.length += data.length;
    this.roundClean();
    return this;
  }
  digestInto(out) {
    aexists(this);
    aoutput(out, this);
    this.finished = true;
    const { buffer, view, blockLen, isLE: isLE2 } = this;
    let { pos } = this;
    buffer[pos++] = 128;
    clean(this.buffer.subarray(pos));
    if (this.padOffset > blockLen - pos) {
      this.process(view, 0);
      pos = 0;
    }
    for (let i = pos; i < blockLen; i++)
      buffer[i] = 0;
    view.setBigUint64(blockLen - 8, BigInt(this.length * 8), isLE2);
    this.process(view, 0);
    const oview = createView(out);
    const len = this.outputLen;
    if (len % 4)
      throw new Error("_sha2: outputLen must be aligned to 32bit");
    const outLen = len / 4;
    const state = this.get();
    if (outLen > state.length)
      throw new Error("_sha2: outputLen bigger than state");
    for (let i = 0; i < outLen; i++)
      oview.setUint32(4 * i, state[i], isLE2);
  }
  digest() {
    const { buffer, outputLen } = this;
    this.digestInto(buffer);
    const res = buffer.slice(0, outputLen);
    this.destroy();
    return res;
  }
  _cloneInto(to) {
    to ||= new this.constructor();
    to.set(...this.get());
    const { blockLen, buffer, length, finished, destroyed, pos } = this;
    to.destroyed = destroyed;
    to.finished = finished;
    to.length = length;
    to.pos = pos;
    if (length % blockLen)
      to.buffer.set(buffer);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
};
var SHA256_IV = /* @__PURE__ */ Uint32Array.from([
  1779033703,
  3144134277,
  1013904242,
  2773480762,
  1359893119,
  2600822924,
  528734635,
  1541459225
]);
var SHA512_IV = /* @__PURE__ */ Uint32Array.from([
  1779033703,
  4089235720,
  3144134277,
  2227873595,
  1013904242,
  4271175723,
  2773480762,
  1595750129,
  1359893119,
  2917565137,
  2600822924,
  725511199,
  528734635,
  4215389547,
  1541459225,
  327033209
]);

// packages/line-protocol/node_modules/@noble/hashes/_u64.js
var U32_MASK64 = /* @__PURE__ */ BigInt(2 ** 32 - 1);
var _32n = /* @__PURE__ */ BigInt(32);
function fromBig(n, le = false) {
  if (le)
    return { h: Number(n & U32_MASK64), l: Number(n >> _32n & U32_MASK64) };
  return { h: Number(n >> _32n & U32_MASK64) | 0, l: Number(n & U32_MASK64) | 0 };
}
function split(lst, le = false) {
  const len = lst.length;
  let Ah = new Uint32Array(len);
  let Al = new Uint32Array(len);
  for (let i = 0; i < len; i++) {
    const { h, l } = fromBig(lst[i], le);
    [Ah[i], Al[i]] = [h, l];
  }
  return [Ah, Al];
}
var shrSH = (h, _l, s) => h >>> s;
var shrSL = (h, l, s) => h << 32 - s | l >>> s;
var rotrSH = (h, l, s) => h >>> s | l << 32 - s;
var rotrSL = (h, l, s) => h << 32 - s | l >>> s;
var rotrBH = (h, l, s) => h << 64 - s | l >>> s - 32;
var rotrBL = (h, l, s) => h >>> s - 32 | l << 64 - s;
function add(Ah, Al, Bh, Bl) {
  const l = (Al >>> 0) + (Bl >>> 0);
  return { h: Ah + Bh + (l / 2 ** 32 | 0) | 0, l: l | 0 };
}
var add3L = (Al, Bl, Cl) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0);
var add3H = (low, Ah, Bh, Ch) => Ah + Bh + Ch + (low / 2 ** 32 | 0) | 0;
var add4L = (Al, Bl, Cl, Dl) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0) + (Dl >>> 0);
var add4H = (low, Ah, Bh, Ch, Dh) => Ah + Bh + Ch + Dh + (low / 2 ** 32 | 0) | 0;
var add5L = (Al, Bl, Cl, Dl, El) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0) + (Dl >>> 0) + (El >>> 0);
var add5H = (low, Ah, Bh, Ch, Dh, Eh) => Ah + Bh + Ch + Dh + Eh + (low / 2 ** 32 | 0) | 0;

// packages/line-protocol/node_modules/@noble/hashes/sha2.js
var SHA256_K = /* @__PURE__ */ Uint32Array.from([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
var SHA256_W = /* @__PURE__ */ new Uint32Array(64);
var SHA2_32B = class extends HashMD {
  constructor(outputLen) {
    super(64, outputLen, 8, false);
  }
  get() {
    const { A, B, C, D, E, F, G, H } = this;
    return [A, B, C, D, E, F, G, H];
  }
  // prettier-ignore
  set(A, B, C, D, E, F, G, H) {
    this.A = A | 0;
    this.B = B | 0;
    this.C = C | 0;
    this.D = D | 0;
    this.E = E | 0;
    this.F = F | 0;
    this.G = G | 0;
    this.H = H | 0;
  }
  process(view, offset) {
    for (let i = 0; i < 16; i++, offset += 4)
      SHA256_W[i] = view.getUint32(offset, false);
    for (let i = 16; i < 64; i++) {
      const W15 = SHA256_W[i - 15];
      const W2 = SHA256_W[i - 2];
      const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
      const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;
      SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;
    }
    let { A, B, C, D, E, F, G, H } = this;
    for (let i = 0; i < 64; i++) {
      const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
      const T1 = H + sigma1 + Chi(E, F, G) + SHA256_K[i] + SHA256_W[i] | 0;
      const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
      const T2 = sigma0 + Maj(A, B, C) | 0;
      H = G;
      G = F;
      F = E;
      E = D + T1 | 0;
      D = C;
      C = B;
      B = A;
      A = T1 + T2 | 0;
    }
    A = A + this.A | 0;
    B = B + this.B | 0;
    C = C + this.C | 0;
    D = D + this.D | 0;
    E = E + this.E | 0;
    F = F + this.F | 0;
    G = G + this.G | 0;
    H = H + this.H | 0;
    this.set(A, B, C, D, E, F, G, H);
  }
  roundClean() {
    clean(SHA256_W);
  }
  destroy() {
    this.destroyed = true;
    this.set(0, 0, 0, 0, 0, 0, 0, 0);
    clean(this.buffer);
  }
};
var _SHA256 = class extends SHA2_32B {
  // We cannot use array here since array allows indexing by variable
  // which means optimizer/compiler cannot use registers.
  A = SHA256_IV[0] | 0;
  B = SHA256_IV[1] | 0;
  C = SHA256_IV[2] | 0;
  D = SHA256_IV[3] | 0;
  E = SHA256_IV[4] | 0;
  F = SHA256_IV[5] | 0;
  G = SHA256_IV[6] | 0;
  H = SHA256_IV[7] | 0;
  constructor() {
    super(32);
  }
};
var K512 = /* @__PURE__ */ (() => split([
  "0x428a2f98d728ae22",
  "0x7137449123ef65cd",
  "0xb5c0fbcfec4d3b2f",
  "0xe9b5dba58189dbbc",
  "0x3956c25bf348b538",
  "0x59f111f1b605d019",
  "0x923f82a4af194f9b",
  "0xab1c5ed5da6d8118",
  "0xd807aa98a3030242",
  "0x12835b0145706fbe",
  "0x243185be4ee4b28c",
  "0x550c7dc3d5ffb4e2",
  "0x72be5d74f27b896f",
  "0x80deb1fe3b1696b1",
  "0x9bdc06a725c71235",
  "0xc19bf174cf692694",
  "0xe49b69c19ef14ad2",
  "0xefbe4786384f25e3",
  "0x0fc19dc68b8cd5b5",
  "0x240ca1cc77ac9c65",
  "0x2de92c6f592b0275",
  "0x4a7484aa6ea6e483",
  "0x5cb0a9dcbd41fbd4",
  "0x76f988da831153b5",
  "0x983e5152ee66dfab",
  "0xa831c66d2db43210",
  "0xb00327c898fb213f",
  "0xbf597fc7beef0ee4",
  "0xc6e00bf33da88fc2",
  "0xd5a79147930aa725",
  "0x06ca6351e003826f",
  "0x142929670a0e6e70",
  "0x27b70a8546d22ffc",
  "0x2e1b21385c26c926",
  "0x4d2c6dfc5ac42aed",
  "0x53380d139d95b3df",
  "0x650a73548baf63de",
  "0x766a0abb3c77b2a8",
  "0x81c2c92e47edaee6",
  "0x92722c851482353b",
  "0xa2bfe8a14cf10364",
  "0xa81a664bbc423001",
  "0xc24b8b70d0f89791",
  "0xc76c51a30654be30",
  "0xd192e819d6ef5218",
  "0xd69906245565a910",
  "0xf40e35855771202a",
  "0x106aa07032bbd1b8",
  "0x19a4c116b8d2d0c8",
  "0x1e376c085141ab53",
  "0x2748774cdf8eeb99",
  "0x34b0bcb5e19b48a8",
  "0x391c0cb3c5c95a63",
  "0x4ed8aa4ae3418acb",
  "0x5b9cca4f7763e373",
  "0x682e6ff3d6b2b8a3",
  "0x748f82ee5defb2fc",
  "0x78a5636f43172f60",
  "0x84c87814a1f0ab72",
  "0x8cc702081a6439ec",
  "0x90befffa23631e28",
  "0xa4506cebde82bde9",
  "0xbef9a3f7b2c67915",
  "0xc67178f2e372532b",
  "0xca273eceea26619c",
  "0xd186b8c721c0c207",
  "0xeada7dd6cde0eb1e",
  "0xf57d4f7fee6ed178",
  "0x06f067aa72176fba",
  "0x0a637dc5a2c898a6",
  "0x113f9804bef90dae",
  "0x1b710b35131c471b",
  "0x28db77f523047d84",
  "0x32caab7b40c72493",
  "0x3c9ebe0a15c9bebc",
  "0x431d67c49c100d4c",
  "0x4cc5d4becb3e42b6",
  "0x597f299cfc657e2a",
  "0x5fcb6fab3ad6faec",
  "0x6c44198c4a475817"
].map((n) => BigInt(n))))();
var SHA512_Kh = /* @__PURE__ */ (() => K512[0])();
var SHA512_Kl = /* @__PURE__ */ (() => K512[1])();
var SHA512_W_H = /* @__PURE__ */ new Uint32Array(80);
var SHA512_W_L = /* @__PURE__ */ new Uint32Array(80);
var SHA2_64B = class extends HashMD {
  constructor(outputLen) {
    super(128, outputLen, 16, false);
  }
  // prettier-ignore
  get() {
    const { Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl } = this;
    return [Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl];
  }
  // prettier-ignore
  set(Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl) {
    this.Ah = Ah | 0;
    this.Al = Al | 0;
    this.Bh = Bh | 0;
    this.Bl = Bl | 0;
    this.Ch = Ch | 0;
    this.Cl = Cl | 0;
    this.Dh = Dh | 0;
    this.Dl = Dl | 0;
    this.Eh = Eh | 0;
    this.El = El | 0;
    this.Fh = Fh | 0;
    this.Fl = Fl | 0;
    this.Gh = Gh | 0;
    this.Gl = Gl | 0;
    this.Hh = Hh | 0;
    this.Hl = Hl | 0;
  }
  process(view, offset) {
    for (let i = 0; i < 16; i++, offset += 4) {
      SHA512_W_H[i] = view.getUint32(offset);
      SHA512_W_L[i] = view.getUint32(offset += 4);
    }
    for (let i = 16; i < 80; i++) {
      const W15h = SHA512_W_H[i - 15] | 0;
      const W15l = SHA512_W_L[i - 15] | 0;
      const s0h = rotrSH(W15h, W15l, 1) ^ rotrSH(W15h, W15l, 8) ^ shrSH(W15h, W15l, 7);
      const s0l = rotrSL(W15h, W15l, 1) ^ rotrSL(W15h, W15l, 8) ^ shrSL(W15h, W15l, 7);
      const W2h = SHA512_W_H[i - 2] | 0;
      const W2l = SHA512_W_L[i - 2] | 0;
      const s1h = rotrSH(W2h, W2l, 19) ^ rotrBH(W2h, W2l, 61) ^ shrSH(W2h, W2l, 6);
      const s1l = rotrSL(W2h, W2l, 19) ^ rotrBL(W2h, W2l, 61) ^ shrSL(W2h, W2l, 6);
      const SUMl = add4L(s0l, s1l, SHA512_W_L[i - 7], SHA512_W_L[i - 16]);
      const SUMh = add4H(SUMl, s0h, s1h, SHA512_W_H[i - 7], SHA512_W_H[i - 16]);
      SHA512_W_H[i] = SUMh | 0;
      SHA512_W_L[i] = SUMl | 0;
    }
    let { Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl } = this;
    for (let i = 0; i < 80; i++) {
      const sigma1h = rotrSH(Eh, El, 14) ^ rotrSH(Eh, El, 18) ^ rotrBH(Eh, El, 41);
      const sigma1l = rotrSL(Eh, El, 14) ^ rotrSL(Eh, El, 18) ^ rotrBL(Eh, El, 41);
      const CHIh = Eh & Fh ^ ~Eh & Gh;
      const CHIl = El & Fl ^ ~El & Gl;
      const T1ll = add5L(Hl, sigma1l, CHIl, SHA512_Kl[i], SHA512_W_L[i]);
      const T1h = add5H(T1ll, Hh, sigma1h, CHIh, SHA512_Kh[i], SHA512_W_H[i]);
      const T1l = T1ll | 0;
      const sigma0h = rotrSH(Ah, Al, 28) ^ rotrBH(Ah, Al, 34) ^ rotrBH(Ah, Al, 39);
      const sigma0l = rotrSL(Ah, Al, 28) ^ rotrBL(Ah, Al, 34) ^ rotrBL(Ah, Al, 39);
      const MAJh = Ah & Bh ^ Ah & Ch ^ Bh & Ch;
      const MAJl = Al & Bl ^ Al & Cl ^ Bl & Cl;
      Hh = Gh | 0;
      Hl = Gl | 0;
      Gh = Fh | 0;
      Gl = Fl | 0;
      Fh = Eh | 0;
      Fl = El | 0;
      ({ h: Eh, l: El } = add(Dh | 0, Dl | 0, T1h | 0, T1l | 0));
      Dh = Ch | 0;
      Dl = Cl | 0;
      Ch = Bh | 0;
      Cl = Bl | 0;
      Bh = Ah | 0;
      Bl = Al | 0;
      const All = add3L(T1l, sigma0l, MAJl);
      Ah = add3H(All, T1h, sigma0h, MAJh);
      Al = All | 0;
    }
    ({ h: Ah, l: Al } = add(this.Ah | 0, this.Al | 0, Ah | 0, Al | 0));
    ({ h: Bh, l: Bl } = add(this.Bh | 0, this.Bl | 0, Bh | 0, Bl | 0));
    ({ h: Ch, l: Cl } = add(this.Ch | 0, this.Cl | 0, Ch | 0, Cl | 0));
    ({ h: Dh, l: Dl } = add(this.Dh | 0, this.Dl | 0, Dh | 0, Dl | 0));
    ({ h: Eh, l: El } = add(this.Eh | 0, this.El | 0, Eh | 0, El | 0));
    ({ h: Fh, l: Fl } = add(this.Fh | 0, this.Fl | 0, Fh | 0, Fl | 0));
    ({ h: Gh, l: Gl } = add(this.Gh | 0, this.Gl | 0, Gh | 0, Gl | 0));
    ({ h: Hh, l: Hl } = add(this.Hh | 0, this.Hl | 0, Hh | 0, Hl | 0));
    this.set(Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl);
  }
  roundClean() {
    clean(SHA512_W_H, SHA512_W_L);
  }
  destroy() {
    this.destroyed = true;
    clean(this.buffer);
    this.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  }
};
var _SHA512 = class extends SHA2_64B {
  Ah = SHA512_IV[0] | 0;
  Al = SHA512_IV[1] | 0;
  Bh = SHA512_IV[2] | 0;
  Bl = SHA512_IV[3] | 0;
  Ch = SHA512_IV[4] | 0;
  Cl = SHA512_IV[5] | 0;
  Dh = SHA512_IV[6] | 0;
  Dl = SHA512_IV[7] | 0;
  Eh = SHA512_IV[8] | 0;
  El = SHA512_IV[9] | 0;
  Fh = SHA512_IV[10] | 0;
  Fl = SHA512_IV[11] | 0;
  Gh = SHA512_IV[12] | 0;
  Gl = SHA512_IV[13] | 0;
  Hh = SHA512_IV[14] | 0;
  Hl = SHA512_IV[15] | 0;
  constructor() {
    super(64);
  }
};
var sha256 = /* @__PURE__ */ createHasher(
  () => new _SHA256(),
  /* @__PURE__ */ oidNist(1)
);
var sha512 = /* @__PURE__ */ createHasher(
  () => new _SHA512(),
  /* @__PURE__ */ oidNist(3)
);

// packages/line-protocol/node_modules/@noble/ciphers/utils.js
/*! noble-ciphers - MIT License (c) 2023 Paul Miller (paulmillr.com) */
function isBytes2(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
}
function abool(b) {
  if (typeof b !== "boolean")
    throw new Error(`boolean expected, not ${b}`);
}
function anumber2(n) {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error("positive integer expected, got " + n);
}
function abytes2(value, length, title = "") {
  const bytes = isBytes2(value);
  const len = value?.length;
  const needsLen = length !== void 0;
  if (!bytes || needsLen && len !== length) {
    const prefix = title && `"${title}" `;
    const ofLen = needsLen ? ` of length ${length}` : "";
    const got = bytes ? `length=${len}` : `type=${typeof value}`;
    throw new Error(prefix + "expected Uint8Array" + ofLen + ", got " + got);
  }
  return value;
}
function aexists2(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("Hash instance has been destroyed");
  if (checkFinished && instance.finished)
    throw new Error("Hash#digest() has already been called");
}
function aoutput2(out, instance) {
  abytes2(out, void 0, "output");
  const min = instance.outputLen;
  if (out.length < min) {
    throw new Error("digestInto() expects output buffer of length at least " + min);
  }
}
function u32(arr) {
  return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
}
function clean2(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0);
  }
}
function createView2(arr) {
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}
var isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([287454020]).buffer)[0] === 68)();
function checkOpts(defaults, opts) {
  if (opts == null || typeof opts !== "object")
    throw new Error("options must be defined");
  const merged = Object.assign(defaults, opts);
  return merged;
}
function equalBytes(a, b) {
  if (a.length !== b.length)
    return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++)
    diff |= a[i] ^ b[i];
  return diff === 0;
}
var wrapCipher = /* @__NO_SIDE_EFFECTS__ */ (params, constructor) => {
  function wrappedCipher(key, ...args) {
    abytes2(key, void 0, "key");
    if (!isLE)
      throw new Error("Non little-endian hardware is not yet supported");
    if (params.nonceLength !== void 0) {
      const nonce = args[0];
      abytes2(nonce, params.varSizeNonce ? void 0 : params.nonceLength, "nonce");
    }
    const tagl = params.tagLength;
    if (tagl && args[1] !== void 0)
      abytes2(args[1], void 0, "AAD");
    const cipher = constructor(key, ...args);
    const checkOutput = (fnLength, output) => {
      if (output !== void 0) {
        if (fnLength !== 2)
          throw new Error("cipher output not supported");
        abytes2(output, void 0, "output");
      }
    };
    let called = false;
    const wrCipher = {
      encrypt(data, output) {
        if (called)
          throw new Error("cannot encrypt() twice with same key + nonce");
        called = true;
        abytes2(data);
        checkOutput(cipher.encrypt.length, output);
        return cipher.encrypt(data, output);
      },
      decrypt(data, output) {
        abytes2(data);
        if (tagl && data.length < tagl)
          throw new Error('"ciphertext" expected length bigger than tagLength=' + tagl);
        checkOutput(cipher.decrypt.length, output);
        return cipher.decrypt(data, output);
      }
    };
    return wrCipher;
  }
  Object.assign(wrappedCipher, params);
  return wrappedCipher;
};
function getOutput(expectedLength, out, onlyAligned = true) {
  if (out === void 0)
    return new Uint8Array(expectedLength);
  if (out.length !== expectedLength)
    throw new Error('"output" expected Uint8Array of length ' + expectedLength + ", got: " + out.length);
  if (onlyAligned && !isAligned32(out))
    throw new Error("invalid output, must be aligned");
  return out;
}
function u64Lengths(dataLength, aadLength, isLE2) {
  abool(isLE2);
  const num = new Uint8Array(16);
  const view = createView2(num);
  view.setBigUint64(0, BigInt(aadLength), isLE2);
  view.setBigUint64(8, BigInt(dataLength), isLE2);
  return num;
}
function isAligned32(bytes) {
  return bytes.byteOffset % 4 === 0;
}
function copyBytes(bytes) {
  return Uint8Array.from(bytes);
}

// packages/line-protocol/node_modules/@noble/ciphers/_arx.js
var encodeStr = (str) => Uint8Array.from(str.split(""), (c) => c.charCodeAt(0));
var sigma16 = encodeStr("expand 16-byte k");
var sigma32 = encodeStr("expand 32-byte k");
var sigma16_32 = u32(sigma16);
var sigma32_32 = u32(sigma32);
function rotl(a, b) {
  return a << b | a >>> 32 - b;
}
function isAligned322(b) {
  return b.byteOffset % 4 === 0;
}
var BLOCK_LEN = 64;
var BLOCK_LEN32 = 16;
var MAX_COUNTER = 2 ** 32 - 1;
var U32_EMPTY = Uint32Array.of();
function runCipher(core, sigma, key, nonce, data, output, counter, rounds) {
  const len = data.length;
  const block = new Uint8Array(BLOCK_LEN);
  const b32 = u32(block);
  const isAligned = isAligned322(data) && isAligned322(output);
  const d32 = isAligned ? u32(data) : U32_EMPTY;
  const o32 = isAligned ? u32(output) : U32_EMPTY;
  for (let pos = 0; pos < len; counter++) {
    core(sigma, key, nonce, b32, counter, rounds);
    if (counter >= MAX_COUNTER)
      throw new Error("arx: counter overflow");
    const take = Math.min(BLOCK_LEN, len - pos);
    if (isAligned && take === BLOCK_LEN) {
      const pos32 = pos / 4;
      if (pos % 4 !== 0)
        throw new Error("arx: invalid block position");
      for (let j = 0, posj; j < BLOCK_LEN32; j++) {
        posj = pos32 + j;
        o32[posj] = d32[posj] ^ b32[j];
      }
      pos += BLOCK_LEN;
      continue;
    }
    for (let j = 0, posj; j < take; j++) {
      posj = pos + j;
      output[posj] = data[posj] ^ block[j];
    }
    pos += take;
  }
}
function createCipher(core, opts) {
  const { allowShortKeys, extendNonceFn, counterLength, counterRight, rounds } = checkOpts({ allowShortKeys: false, counterLength: 8, counterRight: false, rounds: 20 }, opts);
  if (typeof core !== "function")
    throw new Error("core must be a function");
  anumber2(counterLength);
  anumber2(rounds);
  abool(counterRight);
  abool(allowShortKeys);
  return (key, nonce, data, output, counter = 0) => {
    abytes2(key, void 0, "key");
    abytes2(nonce, void 0, "nonce");
    abytes2(data, void 0, "data");
    const len = data.length;
    if (output === void 0)
      output = new Uint8Array(len);
    abytes2(output, void 0, "output");
    anumber2(counter);
    if (counter < 0 || counter >= MAX_COUNTER)
      throw new Error("arx: counter overflow");
    if (output.length < len)
      throw new Error(`arx: output (${output.length}) is shorter than data (${len})`);
    const toClean = [];
    let l = key.length;
    let k;
    let sigma;
    if (l === 32) {
      toClean.push(k = copyBytes(key));
      sigma = sigma32_32;
    } else if (l === 16 && allowShortKeys) {
      k = new Uint8Array(32);
      k.set(key);
      k.set(key, 16);
      sigma = sigma16_32;
      toClean.push(k);
    } else {
      abytes2(key, 32, "arx key");
      throw new Error("invalid key size");
    }
    if (!isAligned322(nonce))
      toClean.push(nonce = copyBytes(nonce));
    const k32 = u32(k);
    if (extendNonceFn) {
      if (nonce.length !== 24)
        throw new Error(`arx: extended nonce must be 24 bytes`);
      extendNonceFn(sigma, k32, u32(nonce.subarray(0, 16)), k32);
      nonce = nonce.subarray(16);
    }
    const nonceNcLen = 16 - counterLength;
    if (nonceNcLen !== nonce.length)
      throw new Error(`arx: nonce must be ${nonceNcLen} or 16 bytes`);
    if (nonceNcLen !== 12) {
      const nc = new Uint8Array(12);
      nc.set(nonce, counterRight ? 0 : 12 - nonce.length);
      nonce = nc;
      toClean.push(nonce);
    }
    const n32 = u32(nonce);
    runCipher(core, sigma, k32, n32, data, output, counter, rounds);
    clean2(...toClean);
    return output;
  };
}

// packages/line-protocol/node_modules/@noble/ciphers/_poly1305.js
function u8to16(a, i) {
  return a[i++] & 255 | (a[i++] & 255) << 8;
}
var Poly1305 = class {
  blockLen = 16;
  outputLen = 16;
  buffer = new Uint8Array(16);
  r = new Uint16Array(10);
  // Allocating 1 array with .subarray() here is slower than 3
  h = new Uint16Array(10);
  pad = new Uint16Array(8);
  pos = 0;
  finished = false;
  // Can be speed-up using BigUint64Array, at the cost of complexity
  constructor(key) {
    key = copyBytes(abytes2(key, 32, "key"));
    const t0 = u8to16(key, 0);
    const t1 = u8to16(key, 2);
    const t2 = u8to16(key, 4);
    const t3 = u8to16(key, 6);
    const t4 = u8to16(key, 8);
    const t5 = u8to16(key, 10);
    const t6 = u8to16(key, 12);
    const t7 = u8to16(key, 14);
    this.r[0] = t0 & 8191;
    this.r[1] = (t0 >>> 13 | t1 << 3) & 8191;
    this.r[2] = (t1 >>> 10 | t2 << 6) & 7939;
    this.r[3] = (t2 >>> 7 | t3 << 9) & 8191;
    this.r[4] = (t3 >>> 4 | t4 << 12) & 255;
    this.r[5] = t4 >>> 1 & 8190;
    this.r[6] = (t4 >>> 14 | t5 << 2) & 8191;
    this.r[7] = (t5 >>> 11 | t6 << 5) & 8065;
    this.r[8] = (t6 >>> 8 | t7 << 8) & 8191;
    this.r[9] = t7 >>> 5 & 127;
    for (let i = 0; i < 8; i++)
      this.pad[i] = u8to16(key, 16 + 2 * i);
  }
  process(data, offset, isLast = false) {
    const hibit = isLast ? 0 : 1 << 11;
    const { h, r } = this;
    const r0 = r[0];
    const r1 = r[1];
    const r2 = r[2];
    const r3 = r[3];
    const r4 = r[4];
    const r5 = r[5];
    const r6 = r[6];
    const r7 = r[7];
    const r8 = r[8];
    const r9 = r[9];
    const t0 = u8to16(data, offset + 0);
    const t1 = u8to16(data, offset + 2);
    const t2 = u8to16(data, offset + 4);
    const t3 = u8to16(data, offset + 6);
    const t4 = u8to16(data, offset + 8);
    const t5 = u8to16(data, offset + 10);
    const t6 = u8to16(data, offset + 12);
    const t7 = u8to16(data, offset + 14);
    let h0 = h[0] + (t0 & 8191);
    let h1 = h[1] + ((t0 >>> 13 | t1 << 3) & 8191);
    let h2 = h[2] + ((t1 >>> 10 | t2 << 6) & 8191);
    let h3 = h[3] + ((t2 >>> 7 | t3 << 9) & 8191);
    let h4 = h[4] + ((t3 >>> 4 | t4 << 12) & 8191);
    let h5 = h[5] + (t4 >>> 1 & 8191);
    let h6 = h[6] + ((t4 >>> 14 | t5 << 2) & 8191);
    let h7 = h[7] + ((t5 >>> 11 | t6 << 5) & 8191);
    let h8 = h[8] + ((t6 >>> 8 | t7 << 8) & 8191);
    let h9 = h[9] + (t7 >>> 5 | hibit);
    let c = 0;
    let d0 = c + h0 * r0 + h1 * (5 * r9) + h2 * (5 * r8) + h3 * (5 * r7) + h4 * (5 * r6);
    c = d0 >>> 13;
    d0 &= 8191;
    d0 += h5 * (5 * r5) + h6 * (5 * r4) + h7 * (5 * r3) + h8 * (5 * r2) + h9 * (5 * r1);
    c += d0 >>> 13;
    d0 &= 8191;
    let d1 = c + h0 * r1 + h1 * r0 + h2 * (5 * r9) + h3 * (5 * r8) + h4 * (5 * r7);
    c = d1 >>> 13;
    d1 &= 8191;
    d1 += h5 * (5 * r6) + h6 * (5 * r5) + h7 * (5 * r4) + h8 * (5 * r3) + h9 * (5 * r2);
    c += d1 >>> 13;
    d1 &= 8191;
    let d2 = c + h0 * r2 + h1 * r1 + h2 * r0 + h3 * (5 * r9) + h4 * (5 * r8);
    c = d2 >>> 13;
    d2 &= 8191;
    d2 += h5 * (5 * r7) + h6 * (5 * r6) + h7 * (5 * r5) + h8 * (5 * r4) + h9 * (5 * r3);
    c += d2 >>> 13;
    d2 &= 8191;
    let d3 = c + h0 * r3 + h1 * r2 + h2 * r1 + h3 * r0 + h4 * (5 * r9);
    c = d3 >>> 13;
    d3 &= 8191;
    d3 += h5 * (5 * r8) + h6 * (5 * r7) + h7 * (5 * r6) + h8 * (5 * r5) + h9 * (5 * r4);
    c += d3 >>> 13;
    d3 &= 8191;
    let d4 = c + h0 * r4 + h1 * r3 + h2 * r2 + h3 * r1 + h4 * r0;
    c = d4 >>> 13;
    d4 &= 8191;
    d4 += h5 * (5 * r9) + h6 * (5 * r8) + h7 * (5 * r7) + h8 * (5 * r6) + h9 * (5 * r5);
    c += d4 >>> 13;
    d4 &= 8191;
    let d5 = c + h0 * r5 + h1 * r4 + h2 * r3 + h3 * r2 + h4 * r1;
    c = d5 >>> 13;
    d5 &= 8191;
    d5 += h5 * r0 + h6 * (5 * r9) + h7 * (5 * r8) + h8 * (5 * r7) + h9 * (5 * r6);
    c += d5 >>> 13;
    d5 &= 8191;
    let d6 = c + h0 * r6 + h1 * r5 + h2 * r4 + h3 * r3 + h4 * r2;
    c = d6 >>> 13;
    d6 &= 8191;
    d6 += h5 * r1 + h6 * r0 + h7 * (5 * r9) + h8 * (5 * r8) + h9 * (5 * r7);
    c += d6 >>> 13;
    d6 &= 8191;
    let d7 = c + h0 * r7 + h1 * r6 + h2 * r5 + h3 * r4 + h4 * r3;
    c = d7 >>> 13;
    d7 &= 8191;
    d7 += h5 * r2 + h6 * r1 + h7 * r0 + h8 * (5 * r9) + h9 * (5 * r8);
    c += d7 >>> 13;
    d7 &= 8191;
    let d8 = c + h0 * r8 + h1 * r7 + h2 * r6 + h3 * r5 + h4 * r4;
    c = d8 >>> 13;
    d8 &= 8191;
    d8 += h5 * r3 + h6 * r2 + h7 * r1 + h8 * r0 + h9 * (5 * r9);
    c += d8 >>> 13;
    d8 &= 8191;
    let d9 = c + h0 * r9 + h1 * r8 + h2 * r7 + h3 * r6 + h4 * r5;
    c = d9 >>> 13;
    d9 &= 8191;
    d9 += h5 * r4 + h6 * r3 + h7 * r2 + h8 * r1 + h9 * r0;
    c += d9 >>> 13;
    d9 &= 8191;
    c = (c << 2) + c | 0;
    c = c + d0 | 0;
    d0 = c & 8191;
    c = c >>> 13;
    d1 += c;
    h[0] = d0;
    h[1] = d1;
    h[2] = d2;
    h[3] = d3;
    h[4] = d4;
    h[5] = d5;
    h[6] = d6;
    h[7] = d7;
    h[8] = d8;
    h[9] = d9;
  }
  finalize() {
    const { h, pad } = this;
    const g = new Uint16Array(10);
    let c = h[1] >>> 13;
    h[1] &= 8191;
    for (let i = 2; i < 10; i++) {
      h[i] += c;
      c = h[i] >>> 13;
      h[i] &= 8191;
    }
    h[0] += c * 5;
    c = h[0] >>> 13;
    h[0] &= 8191;
    h[1] += c;
    c = h[1] >>> 13;
    h[1] &= 8191;
    h[2] += c;
    g[0] = h[0] + 5;
    c = g[0] >>> 13;
    g[0] &= 8191;
    for (let i = 1; i < 10; i++) {
      g[i] = h[i] + c;
      c = g[i] >>> 13;
      g[i] &= 8191;
    }
    g[9] -= 1 << 13;
    let mask = (c ^ 1) - 1;
    for (let i = 0; i < 10; i++)
      g[i] &= mask;
    mask = ~mask;
    for (let i = 0; i < 10; i++)
      h[i] = h[i] & mask | g[i];
    h[0] = (h[0] | h[1] << 13) & 65535;
    h[1] = (h[1] >>> 3 | h[2] << 10) & 65535;
    h[2] = (h[2] >>> 6 | h[3] << 7) & 65535;
    h[3] = (h[3] >>> 9 | h[4] << 4) & 65535;
    h[4] = (h[4] >>> 12 | h[5] << 1 | h[6] << 14) & 65535;
    h[5] = (h[6] >>> 2 | h[7] << 11) & 65535;
    h[6] = (h[7] >>> 5 | h[8] << 8) & 65535;
    h[7] = (h[8] >>> 8 | h[9] << 5) & 65535;
    let f = h[0] + pad[0];
    h[0] = f & 65535;
    for (let i = 1; i < 8; i++) {
      f = (h[i] + pad[i] | 0) + (f >>> 16) | 0;
      h[i] = f & 65535;
    }
    clean2(g);
  }
  update(data) {
    aexists2(this);
    abytes2(data);
    data = copyBytes(data);
    const { buffer, blockLen } = this;
    const len = data.length;
    for (let pos = 0; pos < len; ) {
      const take = Math.min(blockLen - this.pos, len - pos);
      if (take === blockLen) {
        for (; blockLen <= len - pos; pos += blockLen)
          this.process(data, pos);
        continue;
      }
      buffer.set(data.subarray(pos, pos + take), this.pos);
      this.pos += take;
      pos += take;
      if (this.pos === blockLen) {
        this.process(buffer, 0, false);
        this.pos = 0;
      }
    }
    return this;
  }
  destroy() {
    clean2(this.h, this.r, this.buffer, this.pad);
  }
  digestInto(out) {
    aexists2(this);
    aoutput2(out, this);
    this.finished = true;
    const { buffer, h } = this;
    let { pos } = this;
    if (pos) {
      buffer[pos++] = 1;
      for (; pos < 16; pos++)
        buffer[pos] = 0;
      this.process(buffer, 0, true);
    }
    this.finalize();
    let opos = 0;
    for (let i = 0; i < 8; i++) {
      out[opos++] = h[i] >>> 0;
      out[opos++] = h[i] >>> 8;
    }
    return out;
  }
  digest() {
    const { buffer, outputLen } = this;
    this.digestInto(buffer);
    const res = buffer.slice(0, outputLen);
    this.destroy();
    return res;
  }
};
function wrapConstructorWithKey(hashCons) {
  const hashC = (msg, key) => hashCons(key).update(msg).digest();
  const tmp = hashCons(new Uint8Array(32));
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.create = (key) => hashCons(key);
  return hashC;
}
var poly1305 = /* @__PURE__ */ (() => wrapConstructorWithKey((key) => new Poly1305(key)))();

// packages/line-protocol/node_modules/@noble/ciphers/chacha.js
function chachaCore(s, k, n, out, cnt, rounds = 20) {
  let y00 = s[0], y01 = s[1], y02 = s[2], y03 = s[3], y04 = k[0], y05 = k[1], y06 = k[2], y07 = k[3], y08 = k[4], y09 = k[5], y10 = k[6], y11 = k[7], y12 = cnt, y13 = n[0], y14 = n[1], y15 = n[2];
  let x00 = y00, x01 = y01, x02 = y02, x03 = y03, x04 = y04, x05 = y05, x06 = y06, x07 = y07, x08 = y08, x09 = y09, x10 = y10, x11 = y11, x12 = y12, x13 = y13, x14 = y14, x15 = y15;
  for (let r = 0; r < rounds; r += 2) {
    x00 = x00 + x04 | 0;
    x12 = rotl(x12 ^ x00, 16);
    x08 = x08 + x12 | 0;
    x04 = rotl(x04 ^ x08, 12);
    x00 = x00 + x04 | 0;
    x12 = rotl(x12 ^ x00, 8);
    x08 = x08 + x12 | 0;
    x04 = rotl(x04 ^ x08, 7);
    x01 = x01 + x05 | 0;
    x13 = rotl(x13 ^ x01, 16);
    x09 = x09 + x13 | 0;
    x05 = rotl(x05 ^ x09, 12);
    x01 = x01 + x05 | 0;
    x13 = rotl(x13 ^ x01, 8);
    x09 = x09 + x13 | 0;
    x05 = rotl(x05 ^ x09, 7);
    x02 = x02 + x06 | 0;
    x14 = rotl(x14 ^ x02, 16);
    x10 = x10 + x14 | 0;
    x06 = rotl(x06 ^ x10, 12);
    x02 = x02 + x06 | 0;
    x14 = rotl(x14 ^ x02, 8);
    x10 = x10 + x14 | 0;
    x06 = rotl(x06 ^ x10, 7);
    x03 = x03 + x07 | 0;
    x15 = rotl(x15 ^ x03, 16);
    x11 = x11 + x15 | 0;
    x07 = rotl(x07 ^ x11, 12);
    x03 = x03 + x07 | 0;
    x15 = rotl(x15 ^ x03, 8);
    x11 = x11 + x15 | 0;
    x07 = rotl(x07 ^ x11, 7);
    x00 = x00 + x05 | 0;
    x15 = rotl(x15 ^ x00, 16);
    x10 = x10 + x15 | 0;
    x05 = rotl(x05 ^ x10, 12);
    x00 = x00 + x05 | 0;
    x15 = rotl(x15 ^ x00, 8);
    x10 = x10 + x15 | 0;
    x05 = rotl(x05 ^ x10, 7);
    x01 = x01 + x06 | 0;
    x12 = rotl(x12 ^ x01, 16);
    x11 = x11 + x12 | 0;
    x06 = rotl(x06 ^ x11, 12);
    x01 = x01 + x06 | 0;
    x12 = rotl(x12 ^ x01, 8);
    x11 = x11 + x12 | 0;
    x06 = rotl(x06 ^ x11, 7);
    x02 = x02 + x07 | 0;
    x13 = rotl(x13 ^ x02, 16);
    x08 = x08 + x13 | 0;
    x07 = rotl(x07 ^ x08, 12);
    x02 = x02 + x07 | 0;
    x13 = rotl(x13 ^ x02, 8);
    x08 = x08 + x13 | 0;
    x07 = rotl(x07 ^ x08, 7);
    x03 = x03 + x04 | 0;
    x14 = rotl(x14 ^ x03, 16);
    x09 = x09 + x14 | 0;
    x04 = rotl(x04 ^ x09, 12);
    x03 = x03 + x04 | 0;
    x14 = rotl(x14 ^ x03, 8);
    x09 = x09 + x14 | 0;
    x04 = rotl(x04 ^ x09, 7);
  }
  let oi = 0;
  out[oi++] = y00 + x00 | 0;
  out[oi++] = y01 + x01 | 0;
  out[oi++] = y02 + x02 | 0;
  out[oi++] = y03 + x03 | 0;
  out[oi++] = y04 + x04 | 0;
  out[oi++] = y05 + x05 | 0;
  out[oi++] = y06 + x06 | 0;
  out[oi++] = y07 + x07 | 0;
  out[oi++] = y08 + x08 | 0;
  out[oi++] = y09 + x09 | 0;
  out[oi++] = y10 + x10 | 0;
  out[oi++] = y11 + x11 | 0;
  out[oi++] = y12 + x12 | 0;
  out[oi++] = y13 + x13 | 0;
  out[oi++] = y14 + x14 | 0;
  out[oi++] = y15 + x15 | 0;
}
function hchacha(s, k, i, out) {
  let x00 = s[0], x01 = s[1], x02 = s[2], x03 = s[3], x04 = k[0], x05 = k[1], x06 = k[2], x07 = k[3], x08 = k[4], x09 = k[5], x10 = k[6], x11 = k[7], x12 = i[0], x13 = i[1], x14 = i[2], x15 = i[3];
  for (let r = 0; r < 20; r += 2) {
    x00 = x00 + x04 | 0;
    x12 = rotl(x12 ^ x00, 16);
    x08 = x08 + x12 | 0;
    x04 = rotl(x04 ^ x08, 12);
    x00 = x00 + x04 | 0;
    x12 = rotl(x12 ^ x00, 8);
    x08 = x08 + x12 | 0;
    x04 = rotl(x04 ^ x08, 7);
    x01 = x01 + x05 | 0;
    x13 = rotl(x13 ^ x01, 16);
    x09 = x09 + x13 | 0;
    x05 = rotl(x05 ^ x09, 12);
    x01 = x01 + x05 | 0;
    x13 = rotl(x13 ^ x01, 8);
    x09 = x09 + x13 | 0;
    x05 = rotl(x05 ^ x09, 7);
    x02 = x02 + x06 | 0;
    x14 = rotl(x14 ^ x02, 16);
    x10 = x10 + x14 | 0;
    x06 = rotl(x06 ^ x10, 12);
    x02 = x02 + x06 | 0;
    x14 = rotl(x14 ^ x02, 8);
    x10 = x10 + x14 | 0;
    x06 = rotl(x06 ^ x10, 7);
    x03 = x03 + x07 | 0;
    x15 = rotl(x15 ^ x03, 16);
    x11 = x11 + x15 | 0;
    x07 = rotl(x07 ^ x11, 12);
    x03 = x03 + x07 | 0;
    x15 = rotl(x15 ^ x03, 8);
    x11 = x11 + x15 | 0;
    x07 = rotl(x07 ^ x11, 7);
    x00 = x00 + x05 | 0;
    x15 = rotl(x15 ^ x00, 16);
    x10 = x10 + x15 | 0;
    x05 = rotl(x05 ^ x10, 12);
    x00 = x00 + x05 | 0;
    x15 = rotl(x15 ^ x00, 8);
    x10 = x10 + x15 | 0;
    x05 = rotl(x05 ^ x10, 7);
    x01 = x01 + x06 | 0;
    x12 = rotl(x12 ^ x01, 16);
    x11 = x11 + x12 | 0;
    x06 = rotl(x06 ^ x11, 12);
    x01 = x01 + x06 | 0;
    x12 = rotl(x12 ^ x01, 8);
    x11 = x11 + x12 | 0;
    x06 = rotl(x06 ^ x11, 7);
    x02 = x02 + x07 | 0;
    x13 = rotl(x13 ^ x02, 16);
    x08 = x08 + x13 | 0;
    x07 = rotl(x07 ^ x08, 12);
    x02 = x02 + x07 | 0;
    x13 = rotl(x13 ^ x02, 8);
    x08 = x08 + x13 | 0;
    x07 = rotl(x07 ^ x08, 7);
    x03 = x03 + x04 | 0;
    x14 = rotl(x14 ^ x03, 16);
    x09 = x09 + x14 | 0;
    x04 = rotl(x04 ^ x09, 12);
    x03 = x03 + x04 | 0;
    x14 = rotl(x14 ^ x03, 8);
    x09 = x09 + x14 | 0;
    x04 = rotl(x04 ^ x09, 7);
  }
  let oi = 0;
  out[oi++] = x00;
  out[oi++] = x01;
  out[oi++] = x02;
  out[oi++] = x03;
  out[oi++] = x12;
  out[oi++] = x13;
  out[oi++] = x14;
  out[oi++] = x15;
}
var chacha20 = /* @__PURE__ */ createCipher(chachaCore, {
  counterRight: false,
  counterLength: 4,
  allowShortKeys: false
});
var xchacha20 = /* @__PURE__ */ createCipher(chachaCore, {
  counterRight: false,
  counterLength: 8,
  extendNonceFn: hchacha,
  allowShortKeys: false
});
var ZEROS16 = /* @__PURE__ */ new Uint8Array(16);
var updatePadded = (h, msg) => {
  h.update(msg);
  const leftover = msg.length % 16;
  if (leftover)
    h.update(ZEROS16.subarray(leftover));
};
var ZEROS32 = /* @__PURE__ */ new Uint8Array(32);
function computeTag(fn, key, nonce, ciphertext, AAD) {
  if (AAD !== void 0)
    abytes2(AAD, void 0, "AAD");
  const authKey = fn(key, nonce, ZEROS32);
  const lengths = u64Lengths(ciphertext.length, AAD ? AAD.length : 0, true);
  const h = poly1305.create(authKey);
  if (AAD)
    updatePadded(h, AAD);
  updatePadded(h, ciphertext);
  h.update(lengths);
  const res = h.digest();
  clean2(authKey, lengths);
  return res;
}
var _poly1305_aead = (xorStream) => (key, nonce, AAD) => {
  const tagLength = 16;
  return {
    encrypt(plaintext, output) {
      const plength = plaintext.length;
      output = getOutput(plength + tagLength, output, false);
      output.set(plaintext);
      const oPlain = output.subarray(0, -tagLength);
      xorStream(key, nonce, oPlain, oPlain, 1);
      const tag = computeTag(xorStream, key, nonce, oPlain, AAD);
      output.set(tag, plength);
      clean2(tag);
      return output;
    },
    decrypt(ciphertext, output) {
      output = getOutput(ciphertext.length - tagLength, output, false);
      const data = ciphertext.subarray(0, -tagLength);
      const passedTag = ciphertext.subarray(-tagLength);
      const tag = computeTag(xorStream, key, nonce, data, AAD);
      if (!equalBytes(passedTag, tag))
        throw new Error("invalid tag");
      output.set(ciphertext.subarray(0, -tagLength));
      xorStream(key, nonce, output, output, 1);
      clean2(tag);
      return output;
    }
  };
};
var chacha20poly1305 = /* @__PURE__ */ wrapCipher({ blockSize: 64, nonceLength: 12, tagLength: 16 }, _poly1305_aead(chacha20));
var xchacha20poly1305 = /* @__PURE__ */ wrapCipher({ blockSize: 64, nonceLength: 24, tagLength: 16 }, _poly1305_aead(xchacha20));

// packages/line-protocol/node_modules/@noble/curves/utils.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var abytes3 = (value, length, title) => abytes(value, length, title);
var anumber3 = anumber;
var bytesToHex3 = bytesToHex;
var concatBytes3 = (...arrays) => concatBytes(...arrays);
var hexToBytes2 = (hex2) => hexToBytes(hex2);
var isBytes3 = isBytes;
var randomBytes3 = (bytesLength) => randomBytes(bytesLength);
var _0n = /* @__PURE__ */ BigInt(0);
var _1n = /* @__PURE__ */ BigInt(1);
function abool2(value, title = "") {
  if (typeof value !== "boolean") {
    const prefix = title && `"${title}" `;
    throw new TypeError(prefix + "expected boolean, got type=" + typeof value);
  }
  return value;
}
function abignumber(n) {
  if (typeof n === "bigint") {
    if (!isPosBig(n))
      throw new RangeError("positive bigint expected, got " + n);
  } else
    anumber3(n);
  return n;
}
function asafenumber(value, title = "") {
  if (typeof value !== "number") {
    const prefix = title && `"${title}" `;
    throw new TypeError(prefix + "expected number, got type=" + typeof value);
  }
  if (!Number.isSafeInteger(value)) {
    const prefix = title && `"${title}" `;
    throw new RangeError(prefix + "expected safe integer, got " + value);
  }
}
function hexToNumber2(hex2) {
  if (typeof hex2 !== "string")
    throw new TypeError("hex string expected, got " + typeof hex2);
  return hex2 === "" ? _0n : BigInt("0x" + hex2);
}
function bytesToNumberBE(bytes) {
  return hexToNumber2(bytesToHex(bytes));
}
function bytesToNumberLE(bytes) {
  return hexToNumber2(bytesToHex(copyBytes2(abytes(bytes)).reverse()));
}
function numberToBytesBE2(n, len) {
  anumber(len);
  if (len === 0)
    throw new RangeError("zero length");
  n = abignumber(n);
  const hex2 = n.toString(16);
  if (hex2.length > len * 2)
    throw new RangeError("number too large");
  return hexToBytes(hex2.padStart(len * 2, "0"));
}
function numberToBytesLE(n, len) {
  return numberToBytesBE2(n, len).reverse();
}
function equalBytes2(a, b) {
  a = abytes3(a);
  b = abytes3(b);
  if (a.length !== b.length)
    return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++)
    diff |= a[i] ^ b[i];
  return diff === 0;
}
function copyBytes2(bytes) {
  return Uint8Array.from(abytes3(bytes));
}
function asciiToBytes(ascii) {
  if (typeof ascii !== "string")
    throw new TypeError("ascii string expected, got " + typeof ascii);
  return Uint8Array.from(ascii, (c, i) => {
    const charCode = c.charCodeAt(0);
    if (c.length !== 1 || charCode > 127) {
      throw new RangeError(`string contains non-ASCII character "${ascii[i]}" with code ${charCode} at position ${i}`);
    }
    return charCode;
  });
}
var isPosBig = (n) => typeof n === "bigint" && _0n <= n;
function inRange(n, min, max) {
  return isPosBig(n) && isPosBig(min) && isPosBig(max) && min <= n && n < max;
}
function aInRange(title, n, min, max) {
  if (!inRange(n, min, max))
    throw new RangeError("expected valid " + title + ": " + min + " <= n < " + max + ", got " + n);
}
function bitLen(n) {
  if (n < _0n)
    throw new Error("expected non-negative bigint, got " + n);
  let len;
  for (len = 0; n > _0n; n >>= _1n, len += 1)
    ;
  return len;
}
var bitMask = (n) => (_1n << BigInt(n)) - _1n;
function validateObject(object, fields = {}, optFields = {}) {
  if (Object.prototype.toString.call(object) !== "[object Object]")
    throw new TypeError("expected valid options object");
  function checkField(fieldName, expectedType, isOpt) {
    if (!isOpt && expectedType !== "function" && !Object.hasOwn(object, fieldName))
      throw new TypeError(`param "${fieldName}" is invalid: expected own property`);
    const val = object[fieldName];
    if (isOpt && val === void 0)
      return;
    const current = typeof val;
    if (current !== expectedType || val === null)
      throw new TypeError(`param "${fieldName}" is invalid: expected ${expectedType}, got ${current}`);
  }
  const iter = (f, isOpt) => Object.entries(f).forEach(([k, v]) => checkField(k, v, isOpt));
  iter(fields, false);
  iter(optFields, true);
}
var notImplemented = () => {
  throw new Error("not implemented");
};

// packages/line-protocol/node_modules/@noble/curves/abstract/modular.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var _0n2 = /* @__PURE__ */ BigInt(0);
var _1n2 = /* @__PURE__ */ BigInt(1);
var _2n = /* @__PURE__ */ BigInt(2);
var _3n = /* @__PURE__ */ BigInt(3);
var _4n = /* @__PURE__ */ BigInt(4);
var _5n = /* @__PURE__ */ BigInt(5);
var _7n = /* @__PURE__ */ BigInt(7);
var _8n = /* @__PURE__ */ BigInt(8);
var _9n = /* @__PURE__ */ BigInt(9);
var _16n = /* @__PURE__ */ BigInt(16);
function mod(a, b) {
  if (b <= _0n2)
    throw new Error("mod: expected positive modulus, got " + b);
  const result = a % b;
  return result >= _0n2 ? result : b + result;
}
function pow2(x, power, modulo) {
  if (power < _0n2)
    throw new Error("pow2: expected non-negative exponent, got " + power);
  let res = x;
  while (power-- > _0n2) {
    res *= res;
    res %= modulo;
  }
  return res;
}
function invert(number, modulo) {
  if (number === _0n2)
    throw new Error("invert: expected non-zero number");
  if (modulo <= _0n2)
    throw new Error("invert: expected positive modulus, got " + modulo);
  let a = mod(number, modulo);
  let b = modulo;
  let x = _0n2, y = _1n2, u = _1n2, v = _0n2;
  while (a !== _0n2) {
    const q = b / a;
    const r = b - a * q;
    const m = x - u * q;
    const n = y - v * q;
    b = a, a = r, x = u, y = v, u = m, v = n;
  }
  const gcd = b;
  if (gcd !== _1n2)
    throw new Error("invert: does not exist");
  return mod(x, modulo);
}
function assertIsSquare(Fp2, root, n) {
  const F = Fp2;
  if (!F.eql(F.sqr(root), n))
    throw new Error("Cannot find square root");
}
function sqrt3mod4(Fp2, n) {
  const F = Fp2;
  const p1div4 = (F.ORDER + _1n2) / _4n;
  const root = F.pow(n, p1div4);
  assertIsSquare(F, root, n);
  return root;
}
function sqrt5mod8(Fp2, n) {
  const F = Fp2;
  const p5div8 = (F.ORDER - _5n) / _8n;
  const n2 = F.mul(n, _2n);
  const v = F.pow(n2, p5div8);
  const nv = F.mul(n, v);
  const i = F.mul(F.mul(nv, _2n), v);
  const root = F.mul(nv, F.sub(i, F.ONE));
  assertIsSquare(F, root, n);
  return root;
}
function sqrt9mod16(P) {
  const Fp_ = Field(P);
  const tn = tonelliShanks(P);
  const c1 = tn(Fp_, Fp_.neg(Fp_.ONE));
  const c2 = tn(Fp_, c1);
  const c3 = tn(Fp_, Fp_.neg(c1));
  const c4 = (P + _7n) / _16n;
  return ((Fp2, n) => {
    const F = Fp2;
    let tv1 = F.pow(n, c4);
    let tv2 = F.mul(tv1, c1);
    const tv3 = F.mul(tv1, c2);
    const tv4 = F.mul(tv1, c3);
    const e1 = F.eql(F.sqr(tv2), n);
    const e2 = F.eql(F.sqr(tv3), n);
    tv1 = F.cmov(tv1, tv2, e1);
    tv2 = F.cmov(tv4, tv3, e2);
    const e3 = F.eql(F.sqr(tv2), n);
    const root = F.cmov(tv1, tv2, e3);
    assertIsSquare(F, root, n);
    return root;
  });
}
function tonelliShanks(P) {
  if (P < _3n)
    throw new Error("sqrt is not defined for small field");
  let Q = P - _1n2;
  let S = 0;
  while (Q % _2n === _0n2) {
    Q /= _2n;
    S++;
  }
  let Z = _2n;
  const _Fp = Field(P);
  while (FpLegendre(_Fp, Z) === 1) {
    if (Z++ > 1e3)
      throw new Error("Cannot find square root: probably non-prime P");
  }
  if (S === 1)
    return sqrt3mod4;
  let cc = _Fp.pow(Z, Q);
  const Q1div2 = (Q + _1n2) / _2n;
  return function tonelliSlow(Fp2, n) {
    const F = Fp2;
    if (F.is0(n))
      return n;
    if (FpLegendre(F, n) !== 1)
      throw new Error("Cannot find square root");
    let M = S;
    let c = F.mul(F.ONE, cc);
    let t = F.pow(n, Q);
    let R = F.pow(n, Q1div2);
    while (!F.eql(t, F.ONE)) {
      if (F.is0(t))
        return F.ZERO;
      let i = 1;
      let t_tmp = F.sqr(t);
      while (!F.eql(t_tmp, F.ONE)) {
        i++;
        t_tmp = F.sqr(t_tmp);
        if (i === M)
          throw new Error("Cannot find square root");
      }
      const exponent = _1n2 << BigInt(M - i - 1);
      const b = F.pow(c, exponent);
      M = i;
      c = F.sqr(b);
      t = F.mul(t, c);
      R = F.mul(R, b);
    }
    return R;
  };
}
function FpSqrt(P) {
  if (P % _4n === _3n)
    return sqrt3mod4;
  if (P % _8n === _5n)
    return sqrt5mod8;
  if (P % _16n === _9n)
    return sqrt9mod16(P);
  return tonelliShanks(P);
}
var isNegativeLE = (num, modulo) => (mod(num, modulo) & _1n2) === _1n2;
var FIELD_FIELDS = [
  "create",
  "isValid",
  "is0",
  "neg",
  "inv",
  "sqrt",
  "sqr",
  "eql",
  "add",
  "sub",
  "mul",
  "pow",
  "div",
  "addN",
  "subN",
  "mulN",
  "sqrN"
];
function validateField(field) {
  const initial = {
    ORDER: "bigint",
    BYTES: "number",
    BITS: "number"
  };
  const opts = FIELD_FIELDS.reduce((map, val) => {
    map[val] = "function";
    return map;
  }, initial);
  validateObject(field, opts);
  asafenumber(field.BYTES, "BYTES");
  asafenumber(field.BITS, "BITS");
  if (field.BYTES < 1 || field.BITS < 1)
    throw new Error("invalid field: expected BYTES/BITS > 0");
  if (field.ORDER <= _1n2)
    throw new Error("invalid field: expected ORDER > 1, got " + field.ORDER);
  return field;
}
function FpPow(Fp2, num, power) {
  const F = Fp2;
  if (power < _0n2)
    throw new Error("invalid exponent, negatives unsupported");
  if (power === _0n2)
    return F.ONE;
  if (power === _1n2)
    return num;
  let p = F.ONE;
  let d = num;
  while (power > _0n2) {
    if (power & _1n2)
      p = F.mul(p, d);
    d = F.sqr(d);
    power >>= _1n2;
  }
  return p;
}
function FpInvertBatch(Fp2, nums, passZero = false) {
  const F = Fp2;
  const inverted = new Array(nums.length).fill(passZero ? F.ZERO : void 0);
  const multipliedAcc = nums.reduce((acc, num, i) => {
    if (F.is0(num))
      return acc;
    inverted[i] = acc;
    return F.mul(acc, num);
  }, F.ONE);
  const invertedAcc = F.inv(multipliedAcc);
  nums.reduceRight((acc, num, i) => {
    if (F.is0(num))
      return acc;
    inverted[i] = F.mul(acc, inverted[i]);
    return F.mul(acc, num);
  }, invertedAcc);
  return inverted;
}
function FpLegendre(Fp2, n) {
  const F = Fp2;
  const p1mod2 = (F.ORDER - _1n2) / _2n;
  const powered = F.pow(n, p1mod2);
  const yes = F.eql(powered, F.ONE);
  const zero = F.eql(powered, F.ZERO);
  const no = F.eql(powered, F.neg(F.ONE));
  if (!yes && !zero && !no)
    throw new Error("invalid Legendre symbol result");
  return yes ? 1 : zero ? 0 : -1;
}
function nLength(n, nBitLength) {
  if (nBitLength !== void 0)
    anumber3(nBitLength);
  if (n <= _0n2)
    throw new Error("invalid n length: expected positive n, got " + n);
  if (nBitLength !== void 0 && nBitLength < 1)
    throw new Error("invalid n length: expected positive bit length, got " + nBitLength);
  const bits = bitLen(n);
  if (nBitLength !== void 0 && nBitLength < bits)
    throw new Error(`invalid n length: expected bit length (${bits}) >= n.length (${nBitLength})`);
  const _nBitLength = nBitLength !== void 0 ? nBitLength : bits;
  const nByteLength = Math.ceil(_nBitLength / 8);
  return { nBitLength: _nBitLength, nByteLength };
}
var FIELD_SQRT = /* @__PURE__ */ new WeakMap();
var _Field = class {
  ORDER;
  BITS;
  BYTES;
  isLE;
  ZERO = _0n2;
  ONE = _1n2;
  _lengths;
  _mod;
  constructor(ORDER, opts = {}) {
    if (ORDER <= _1n2)
      throw new Error("invalid field: expected ORDER > 1, got " + ORDER);
    let _nbitLength = void 0;
    this.isLE = false;
    if (opts != null && typeof opts === "object") {
      if (typeof opts.BITS === "number")
        _nbitLength = opts.BITS;
      if (typeof opts.sqrt === "function")
        Object.defineProperty(this, "sqrt", { value: opts.sqrt, enumerable: true });
      if (typeof opts.isLE === "boolean")
        this.isLE = opts.isLE;
      if (opts.allowedLengths)
        this._lengths = Object.freeze(opts.allowedLengths.slice());
      if (typeof opts.modFromBytes === "boolean")
        this._mod = opts.modFromBytes;
    }
    const { nBitLength, nByteLength } = nLength(ORDER, _nbitLength);
    if (nByteLength > 2048)
      throw new Error("invalid field: expected ORDER of <= 2048 bytes");
    this.ORDER = ORDER;
    this.BITS = nBitLength;
    this.BYTES = nByteLength;
    Object.freeze(this);
  }
  create(num) {
    return mod(num, this.ORDER);
  }
  isValid(num) {
    if (typeof num !== "bigint")
      throw new TypeError("invalid field element: expected bigint, got " + typeof num);
    return _0n2 <= num && num < this.ORDER;
  }
  is0(num) {
    return num === _0n2;
  }
  // is valid and invertible
  isValidNot0(num) {
    return !this.is0(num) && this.isValid(num);
  }
  isOdd(num) {
    return (num & _1n2) === _1n2;
  }
  neg(num) {
    return mod(-num, this.ORDER);
  }
  eql(lhs, rhs) {
    return lhs === rhs;
  }
  sqr(num) {
    return mod(num * num, this.ORDER);
  }
  add(lhs, rhs) {
    return mod(lhs + rhs, this.ORDER);
  }
  sub(lhs, rhs) {
    return mod(lhs - rhs, this.ORDER);
  }
  mul(lhs, rhs) {
    return mod(lhs * rhs, this.ORDER);
  }
  pow(num, power) {
    return FpPow(this, num, power);
  }
  div(lhs, rhs) {
    return mod(lhs * invert(rhs, this.ORDER), this.ORDER);
  }
  // Same as above, but doesn't normalize
  sqrN(num) {
    return num * num;
  }
  addN(lhs, rhs) {
    return lhs + rhs;
  }
  subN(lhs, rhs) {
    return lhs - rhs;
  }
  mulN(lhs, rhs) {
    return lhs * rhs;
  }
  inv(num) {
    return invert(num, this.ORDER);
  }
  sqrt(num) {
    let sqrt = FIELD_SQRT.get(this);
    if (!sqrt)
      FIELD_SQRT.set(this, sqrt = FpSqrt(this.ORDER));
    return sqrt(this, num);
  }
  toBytes(num) {
    return this.isLE ? numberToBytesLE(num, this.BYTES) : numberToBytesBE2(num, this.BYTES);
  }
  fromBytes(bytes, skipValidation = false) {
    abytes3(bytes);
    const { _lengths: allowedLengths, BYTES, isLE: isLE2, ORDER, _mod: modFromBytes } = this;
    if (allowedLengths) {
      if (bytes.length < 1 || !allowedLengths.includes(bytes.length) || bytes.length > BYTES) {
        throw new Error("Field.fromBytes: expected " + allowedLengths + " bytes, got " + bytes.length);
      }
      const padded = new Uint8Array(BYTES);
      padded.set(bytes, isLE2 ? 0 : padded.length - bytes.length);
      bytes = padded;
    }
    if (bytes.length !== BYTES)
      throw new Error("Field.fromBytes: expected " + BYTES + " bytes, got " + bytes.length);
    let scalar = isLE2 ? bytesToNumberLE(bytes) : bytesToNumberBE(bytes);
    if (modFromBytes)
      scalar = mod(scalar, ORDER);
    if (!skipValidation) {
      if (!this.isValid(scalar))
        throw new Error("invalid field element: outside of range 0..ORDER");
    }
    return scalar;
  }
  // TODO: we don't need it here, move out to separate fn
  invertBatch(lst) {
    return FpInvertBatch(this, lst);
  }
  // We can't move this out because Fp6, Fp12 implement it
  // and it's unclear what to return in there.
  cmov(a, b, condition) {
    abool2(condition, "condition");
    return condition ? b : a;
  }
};
Object.freeze(_Field.prototype);
function Field(ORDER, opts = {}) {
  return new _Field(ORDER, opts);
}

// packages/line-protocol/node_modules/@noble/curves/abstract/curve.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var _0n3 = /* @__PURE__ */ BigInt(0);
var _1n3 = /* @__PURE__ */ BigInt(1);
function negateCt(condition, item) {
  const neg = item.negate();
  return condition ? neg : item;
}
function normalizeZ(c, points) {
  const invertedZs = FpInvertBatch(c.Fp, points.map((p) => p.Z));
  return points.map((p, i) => c.fromAffine(p.toAffine(invertedZs[i])));
}
function validateW(W, bits) {
  if (!Number.isSafeInteger(W) || W <= 0 || W > bits)
    throw new Error("invalid window size, expected [1.." + bits + "], got W=" + W);
}
function calcWOpts(W, scalarBits) {
  validateW(W, scalarBits);
  const windows = Math.ceil(scalarBits / W) + 1;
  const windowSize = 2 ** (W - 1);
  const maxNumber = 2 ** W;
  const mask = bitMask(W);
  const shiftBy = BigInt(W);
  return { windows, windowSize, mask, maxNumber, shiftBy };
}
function calcOffsets(n, window, wOpts) {
  const { windowSize, mask, maxNumber, shiftBy } = wOpts;
  let wbits = Number(n & mask);
  let nextN = n >> shiftBy;
  if (wbits > windowSize) {
    wbits -= maxNumber;
    nextN += _1n3;
  }
  const offsetStart = window * windowSize;
  const offset = offsetStart + Math.abs(wbits) - 1;
  const isZero = wbits === 0;
  const isNeg = wbits < 0;
  const isNegF = window % 2 !== 0;
  const offsetF = offsetStart;
  return { nextN, offset, isZero, isNeg, isNegF, offsetF };
}
var pointPrecomputes = /* @__PURE__ */ new WeakMap();
var pointWindowSizes = /* @__PURE__ */ new WeakMap();
function getW(P) {
  return pointWindowSizes.get(P) || 1;
}
function assert0(n) {
  if (n !== _0n3)
    throw new Error("invalid wNAF");
}
var wNAF = class {
  BASE;
  ZERO;
  Fn;
  bits;
  // Parametrized with a given Point class (not individual point)
  constructor(Point, bits) {
    this.BASE = Point.BASE;
    this.ZERO = Point.ZERO;
    this.Fn = Point.Fn;
    this.bits = bits;
  }
  // non-const time multiplication ladder
  _unsafeLadder(elm, n, p = this.ZERO) {
    let d = elm;
    while (n > _0n3) {
      if (n & _1n3)
        p = p.add(d);
      d = d.double();
      n >>= _1n3;
    }
    return p;
  }
  /**
   * Creates a wNAF precomputation window. Used for caching.
   * Default window size is set by `utils.precompute()` and is equal to 8.
   * Number of precomputed points depends on the curve size:
   * 2^(𝑊−1) * (Math.ceil(𝑛 / 𝑊) + 1), where:
   * - 𝑊 is the window size
   * - 𝑛 is the bitlength of the curve order.
   * For a 256-bit curve and window size 8, the number of precomputed points is 128 * 33 = 4224.
   * @param point - Point instance
   * @param W - window size
   * @returns precomputed point tables flattened to a single array
   */
  precomputeWindow(point, W) {
    const { windows, windowSize } = calcWOpts(W, this.bits);
    const points = [];
    let p = point;
    let base = p;
    for (let window = 0; window < windows; window++) {
      base = p;
      points.push(base);
      for (let i = 1; i < windowSize; i++) {
        base = base.add(p);
        points.push(base);
      }
      p = base.double();
    }
    return points;
  }
  /**
   * Implements ec multiplication using precomputed tables and w-ary non-adjacent form.
   * More compact implementation:
   * https://github.com/paulmillr/noble-secp256k1/blob/47cb1669b6e506ad66b35fe7d76132ae97465da2/index.ts#L502-L541
   * @returns real and fake (for const-time) points
   */
  wNAF(W, precomputes, n) {
    if (!this.Fn.isValid(n))
      throw new Error("invalid scalar");
    let p = this.ZERO;
    let f = this.BASE;
    const wo = calcWOpts(W, this.bits);
    for (let window = 0; window < wo.windows; window++) {
      const { nextN, offset, isZero, isNeg, isNegF, offsetF } = calcOffsets(n, window, wo);
      n = nextN;
      if (isZero) {
        f = f.add(negateCt(isNegF, precomputes[offsetF]));
      } else {
        p = p.add(negateCt(isNeg, precomputes[offset]));
      }
    }
    assert0(n);
    return { p, f };
  }
  /**
   * Implements unsafe EC multiplication using precomputed tables
   * and w-ary non-adjacent form.
   * @param acc - accumulator point to add result of multiplication
   * @returns point
   */
  wNAFUnsafe(W, precomputes, n, acc = this.ZERO) {
    const wo = calcWOpts(W, this.bits);
    for (let window = 0; window < wo.windows; window++) {
      if (n === _0n3)
        break;
      const { nextN, offset, isZero, isNeg } = calcOffsets(n, window, wo);
      n = nextN;
      if (isZero) {
        continue;
      } else {
        const item = precomputes[offset];
        acc = acc.add(isNeg ? item.negate() : item);
      }
    }
    assert0(n);
    return acc;
  }
  getPrecomputes(W, point, transform) {
    let comp = pointPrecomputes.get(point);
    if (!comp) {
      comp = this.precomputeWindow(point, W);
      if (W !== 1) {
        if (typeof transform === "function")
          comp = transform(comp);
        pointPrecomputes.set(point, comp);
      }
    }
    return comp;
  }
  cached(point, scalar, transform) {
    const W = getW(point);
    return this.wNAF(W, this.getPrecomputes(W, point, transform), scalar);
  }
  unsafe(point, scalar, transform, prev) {
    const W = getW(point);
    if (W === 1)
      return this._unsafeLadder(point, scalar, prev);
    return this.wNAFUnsafe(W, this.getPrecomputes(W, point, transform), scalar, prev);
  }
  // We calculate precomputes for elliptic curve point multiplication
  // using windowed method. This specifies window size and
  // stores precomputed values. Usually only base point would be precomputed.
  createCache(P, W) {
    validateW(W, this.bits);
    pointWindowSizes.set(P, W);
    pointPrecomputes.delete(P);
  }
  hasCache(elm) {
    return getW(elm) !== 1;
  }
};
function createField(order, field, isLE2) {
  if (field) {
    if (field.ORDER !== order)
      throw new Error("Field.ORDER must match order: Fp == p, Fn == n");
    validateField(field);
    return field;
  } else {
    return Field(order, { isLE: isLE2 });
  }
}
function createCurveFields(type, CURVE, curveOpts = {}, FpFnLE) {
  if (FpFnLE === void 0)
    FpFnLE = type === "edwards";
  if (!CURVE || typeof CURVE !== "object")
    throw new Error(`expected valid ${type} CURVE object`);
  for (const p of ["p", "n", "h"]) {
    const val = CURVE[p];
    if (!(typeof val === "bigint" && val > _0n3))
      throw new Error(`CURVE.${p} must be positive bigint`);
  }
  const Fp2 = createField(CURVE.p, curveOpts.Fp, FpFnLE);
  const Fn2 = createField(CURVE.n, curveOpts.Fn, FpFnLE);
  const _b = type === "weierstrass" ? "b" : "d";
  const params = ["Gx", "Gy", "a", _b];
  for (const p of params) {
    if (!Fp2.isValid(CURVE[p]))
      throw new Error(`CURVE.${p} must be valid field element of CURVE.Fp`);
  }
  CURVE = Object.freeze(Object.assign({}, CURVE));
  return { CURVE, Fp: Fp2, Fn: Fn2 };
}
function createKeygen(randomSecretKey, getPublicKey) {
  return function keygen(seed) {
    const secretKey = randomSecretKey(seed);
    return { secretKey, publicKey: getPublicKey(secretKey) };
  };
}

// packages/line-protocol/node_modules/@noble/curves/abstract/edwards.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var _0n4 = /* @__PURE__ */ BigInt(0);
var _1n4 = /* @__PURE__ */ BigInt(1);
var _2n2 = /* @__PURE__ */ BigInt(2);
var _8n2 = /* @__PURE__ */ BigInt(8);
function isEdValidXY(Fp2, CURVE, x, y) {
  const x2 = Fp2.sqr(x);
  const y2 = Fp2.sqr(y);
  const left = Fp2.add(Fp2.mul(CURVE.a, x2), y2);
  const right = Fp2.add(Fp2.ONE, Fp2.mul(CURVE.d, Fp2.mul(x2, y2)));
  return Fp2.eql(left, right);
}
function edwards(params, extraOpts = {}) {
  const opts = extraOpts;
  const validated = createCurveFields("edwards", params, opts, opts.FpFnLE);
  const { Fp: Fp2, Fn: Fn2 } = validated;
  let CURVE = validated.CURVE;
  const { h: cofactor } = CURVE;
  validateObject(opts, {}, { uvRatio: "function" });
  const MASK = _2n2 << BigInt(Fn2.BYTES * 8) - _1n4;
  const modP = (n) => Fp2.create(n);
  const uvRatio2 = opts.uvRatio === void 0 ? (u, v) => {
    try {
      return { isValid: true, value: Fp2.sqrt(Fp2.div(u, v)) };
    } catch (e) {
      return { isValid: false, value: _0n4 };
    }
  } : opts.uvRatio;
  if (!isEdValidXY(Fp2, CURVE, CURVE.Gx, CURVE.Gy))
    throw new Error("bad curve params: generator point");
  function acoord(title, n, banZero = false) {
    const min = banZero ? _1n4 : _0n4;
    aInRange("coordinate " + title, n, min, MASK);
    return n;
  }
  function aedpoint(other) {
    if (!(other instanceof Point))
      throw new Error("EdwardsPoint expected");
  }
  class Point {
    // base / generator point
    static BASE = new Point(CURVE.Gx, CURVE.Gy, _1n4, modP(CURVE.Gx * CURVE.Gy));
    // zero / infinity / identity point
    static ZERO = new Point(_0n4, _1n4, _1n4, _0n4);
    // 0, 1, 1, 0
    // math field
    static Fp = Fp2;
    // scalar field
    static Fn = Fn2;
    X;
    Y;
    Z;
    T;
    constructor(X, Y, Z, T) {
      this.X = acoord("x", X);
      this.Y = acoord("y", Y);
      this.Z = acoord("z", Z, true);
      this.T = acoord("t", T);
      Object.freeze(this);
    }
    static CURVE() {
      return CURVE;
    }
    /**
     * Create one extended Edwards point from affine coordinates.
     * Does NOT validate that the point is on-curve or torsion-free.
     * Use `.assertValidity()` on adversarial inputs.
     */
    static fromAffine(p) {
      if (p instanceof Point)
        throw new Error("extended point not allowed");
      const { x, y } = p || {};
      acoord("x", x);
      acoord("y", y);
      return new Point(x, y, _1n4, modP(x * y));
    }
    // Uses algo from RFC8032 5.1.3.
    static fromBytes(bytes, zip215 = false) {
      const len = Fp2.BYTES;
      const { a, d } = CURVE;
      bytes = copyBytes2(abytes3(bytes, len, "point"));
      abool2(zip215, "zip215");
      const normed = copyBytes2(bytes);
      const lastByte = bytes[len - 1];
      normed[len - 1] = lastByte & ~128;
      const y = bytesToNumberLE(normed);
      const max = zip215 ? MASK : Fp2.ORDER;
      aInRange("point.y", y, _0n4, max);
      const y2 = modP(y * y);
      const u = modP(y2 - _1n4);
      const v = modP(d * y2 - a);
      let { isValid, value: x } = uvRatio2(u, v);
      if (!isValid)
        throw new Error("bad point: invalid y coordinate");
      const isXOdd = (x & _1n4) === _1n4;
      const isLastByteOdd = (lastByte & 128) !== 0;
      if (!zip215 && x === _0n4 && isLastByteOdd)
        throw new Error("bad point: x=0 and x_0=1");
      if (isLastByteOdd !== isXOdd)
        x = modP(-x);
      return Point.fromAffine({ x, y });
    }
    static fromHex(hex2, zip215 = false) {
      return Point.fromBytes(hexToBytes2(hex2), zip215);
    }
    get x() {
      return this.toAffine().x;
    }
    get y() {
      return this.toAffine().y;
    }
    precompute(windowSize = 8, isLazy = true) {
      wnaf.createCache(this, windowSize);
      if (!isLazy)
        this.multiply(_2n2);
      return this;
    }
    // Useful in fromAffine() - not for fromBytes(), which always created valid points.
    assertValidity() {
      const p = this;
      const { a, d } = CURVE;
      if (p.is0())
        throw new Error("bad point: ZERO");
      const { X, Y, Z, T } = p;
      const X2 = modP(X * X);
      const Y2 = modP(Y * Y);
      const Z2 = modP(Z * Z);
      const Z4 = modP(Z2 * Z2);
      const aX2 = modP(X2 * a);
      const left = modP(Z2 * modP(aX2 + Y2));
      const right = modP(Z4 + modP(d * modP(X2 * Y2)));
      if (left !== right)
        throw new Error("bad point: equation left != right (1)");
      const XY = modP(X * Y);
      const ZT = modP(Z * T);
      if (XY !== ZT)
        throw new Error("bad point: equation left != right (2)");
    }
    // Compare one point to another.
    equals(other) {
      aedpoint(other);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const { X: X2, Y: Y2, Z: Z2 } = other;
      const X1Z2 = modP(X1 * Z2);
      const X2Z1 = modP(X2 * Z1);
      const Y1Z2 = modP(Y1 * Z2);
      const Y2Z1 = modP(Y2 * Z1);
      return X1Z2 === X2Z1 && Y1Z2 === Y2Z1;
    }
    is0() {
      return this.equals(Point.ZERO);
    }
    negate() {
      return new Point(modP(-this.X), this.Y, this.Z, modP(-this.T));
    }
    // Fast algo for doubling Extended Point.
    // https://hyperelliptic.org/EFD/g1p/auto-twisted-extended.html#doubling-dbl-2008-hwcd
    // Cost: 4M + 4S + 1*a + 6add + 1*2.
    double() {
      const { a } = CURVE;
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const A = modP(X1 * X1);
      const B = modP(Y1 * Y1);
      const C = modP(_2n2 * modP(Z1 * Z1));
      const D = modP(a * A);
      const x1y1 = X1 + Y1;
      const E = modP(modP(x1y1 * x1y1) - A - B);
      const G = D + B;
      const F = G - C;
      const H = D - B;
      const X3 = modP(E * F);
      const Y3 = modP(G * H);
      const T3 = modP(E * H);
      const Z3 = modP(F * G);
      return new Point(X3, Y3, Z3, T3);
    }
    // Fast algo for adding 2 Extended Points.
    // https://hyperelliptic.org/EFD/g1p/auto-twisted-extended.html#addition-add-2008-hwcd
    // Cost: 9M + 1*a + 1*d + 7add.
    add(other) {
      aedpoint(other);
      const { a, d } = CURVE;
      const { X: X1, Y: Y1, Z: Z1, T: T1 } = this;
      const { X: X2, Y: Y2, Z: Z2, T: T2 } = other;
      const A = modP(X1 * X2);
      const B = modP(Y1 * Y2);
      const C = modP(T1 * d * T2);
      const D = modP(Z1 * Z2);
      const E = modP((X1 + Y1) * (X2 + Y2) - A - B);
      const F = D - C;
      const G = D + C;
      const H = modP(B - a * A);
      const X3 = modP(E * F);
      const Y3 = modP(G * H);
      const T3 = modP(E * H);
      const Z3 = modP(F * G);
      return new Point(X3, Y3, Z3, T3);
    }
    subtract(other) {
      aedpoint(other);
      return this.add(other.negate());
    }
    // Constant-time multiplication.
    multiply(scalar) {
      if (!Fn2.isValidNot0(scalar))
        throw new RangeError("invalid scalar: expected 1 <= sc < curve.n");
      const { p, f } = wnaf.cached(this, scalar, (p2) => normalizeZ(Point, p2));
      return normalizeZ(Point, [p, f])[0];
    }
    // Non-constant-time multiplication. Uses double-and-add algorithm.
    // It's faster, but should only be used when you don't care about
    // an exposed private key e.g. sig verification.
    // Keeps the same subgroup-scalar contract: 0 is allowed for public-scalar callers, but
    // n and larger values are rejected instead of being reduced mod n to the identity point.
    multiplyUnsafe(scalar) {
      if (!Fn2.isValid(scalar))
        throw new RangeError("invalid scalar: expected 0 <= sc < curve.n");
      if (scalar === _0n4)
        return Point.ZERO;
      if (this.is0() || scalar === _1n4)
        return this;
      return wnaf.unsafe(this, scalar, (p) => normalizeZ(Point, p));
    }
    // Checks if point is of small order.
    // If you add something to small order point, you will have "dirty"
    // point with torsion component.
    // Clears cofactor and checks if the result is 0.
    isSmallOrder() {
      return this.clearCofactor().is0();
    }
    // Multiplies point by curve order and checks if the result is 0.
    // Returns `false` is the point is dirty.
    isTorsionFree() {
      return wnaf.unsafe(this, CURVE.n).is0();
    }
    // Converts Extended point to default (x, y) coordinates.
    // Can accept precomputed Z^-1 - for example, from invertBatch.
    toAffine(invertedZ) {
      const p = this;
      let iz = invertedZ;
      const { X, Y, Z } = p;
      const is0 = p.is0();
      if (iz == null)
        iz = is0 ? _8n2 : Fp2.inv(Z);
      const x = modP(X * iz);
      const y = modP(Y * iz);
      const zz = Fp2.mul(Z, iz);
      if (is0)
        return { x: _0n4, y: _1n4 };
      if (zz !== _1n4)
        throw new Error("invZ was invalid");
      return { x, y };
    }
    clearCofactor() {
      if (cofactor === _1n4)
        return this;
      return this.multiplyUnsafe(cofactor);
    }
    toBytes() {
      const { x, y } = this.toAffine();
      const bytes = Fp2.toBytes(y);
      bytes[bytes.length - 1] |= x & _1n4 ? 128 : 0;
      return bytes;
    }
    toHex() {
      return bytesToHex3(this.toBytes());
    }
    toString() {
      return `<Point ${this.is0() ? "ZERO" : this.toHex()}>`;
    }
  }
  const wnaf = new wNAF(Point, Fn2.BITS);
  if (Fn2.BITS >= 8)
    Point.BASE.precompute(8);
  Object.freeze(Point.prototype);
  Object.freeze(Point);
  return Point;
}
var PrimeEdwardsPoint = class {
  static BASE;
  static ZERO;
  static Fp;
  static Fn;
  ep;
  /**
   * Wrap one internal Edwards representative directly.
   * This is not a canonical encoding boundary: alternate Edwards
   * representatives may still describe the same abstract wrapper element.
   */
  constructor(ep) {
    this.ep = ep;
  }
  // Static methods that must be implemented by subclasses
  static fromBytes(_bytes) {
    notImplemented();
  }
  static fromHex(_hex) {
    notImplemented();
  }
  get x() {
    return this.toAffine().x;
  }
  get y() {
    return this.toAffine().y;
  }
  // Common implementations
  clearCofactor() {
    return this;
  }
  assertValidity() {
    this.ep.assertValidity();
  }
  /**
   * Return affine coordinates of the current internal Edwards representative.
   * This is a convenience helper, not a canonical Ristretto/Decaf encoding.
   * Equal abstract elements may expose different `x` / `y`; use
   * `toBytes()` / `fromBytes()` for canonical roundtrips.
   */
  toAffine(invertedZ) {
    return this.ep.toAffine(invertedZ);
  }
  toHex() {
    return bytesToHex3(this.toBytes());
  }
  toString() {
    return this.toHex();
  }
  isTorsionFree() {
    return true;
  }
  isSmallOrder() {
    return false;
  }
  add(other) {
    this.assertSame(other);
    return this.init(this.ep.add(other.ep));
  }
  subtract(other) {
    this.assertSame(other);
    return this.init(this.ep.subtract(other.ep));
  }
  multiply(scalar) {
    return this.init(this.ep.multiply(scalar));
  }
  multiplyUnsafe(scalar) {
    return this.init(this.ep.multiplyUnsafe(scalar));
  }
  double() {
    return this.init(this.ep.double());
  }
  negate() {
    return this.init(this.ep.negate());
  }
  precompute(windowSize, isLazy) {
    this.ep.precompute(windowSize, isLazy);
    return this;
  }
};
function eddsa(Point, cHash, eddsaOpts = {}) {
  if (typeof cHash !== "function")
    throw new Error('"hash" function param is required');
  const hash = cHash;
  const opts = eddsaOpts;
  validateObject(opts, {}, {
    adjustScalarBytes: "function",
    randomBytes: "function",
    domain: "function",
    prehash: "function",
    zip215: "boolean",
    mapToCurve: "function"
  });
  const { prehash } = opts;
  const { BASE, Fp: Fp2, Fn: Fn2 } = Point;
  const outputLen = hash.outputLen;
  const expectedLen = 2 * Fp2.BYTES;
  if (outputLen !== void 0) {
    asafenumber(outputLen, "hash.outputLen");
    if (outputLen !== expectedLen)
      throw new Error(`hash.outputLen must be ${expectedLen}, got ${outputLen}`);
  }
  const randomBytes5 = opts.randomBytes === void 0 ? randomBytes3 : opts.randomBytes;
  const adjustScalarBytes2 = opts.adjustScalarBytes === void 0 ? (bytes) => bytes : opts.adjustScalarBytes;
  const domain = opts.domain === void 0 ? (data, ctx, phflag) => {
    abool2(phflag, "phflag");
    if (ctx.length || phflag)
      throw new Error("Contexts/pre-hash are not supported");
    return data;
  } : opts.domain;
  function modN_LE(hash2) {
    return Fn2.create(bytesToNumberLE(hash2));
  }
  function getPrivateScalar(key) {
    const len = lengths.secretKey;
    abytes3(key, lengths.secretKey, "secretKey");
    const hashed = abytes3(hash(key), 2 * len, "hashedSecretKey");
    const head = adjustScalarBytes2(hashed.slice(0, len));
    const prefix = hashed.slice(len, 2 * len);
    const scalar = modN_LE(head);
    return { head, prefix, scalar };
  }
  function getExtendedPublicKey(secretKey) {
    const { head, prefix, scalar } = getPrivateScalar(secretKey);
    const point = BASE.multiply(scalar);
    const pointBytes = point.toBytes();
    return { head, prefix, scalar, point, pointBytes };
  }
  function getPublicKey(secretKey) {
    return getExtendedPublicKey(secretKey).pointBytes;
  }
  function hashDomainToScalar(context = Uint8Array.of(), ...msgs) {
    const msg = concatBytes3(...msgs);
    return modN_LE(hash(domain(msg, abytes3(context, void 0, "context"), !!prehash)));
  }
  function sign(msg, secretKey, options = {}) {
    msg = abytes3(msg, void 0, "message");
    if (prehash)
      msg = prehash(msg);
    const { prefix, scalar, pointBytes } = getExtendedPublicKey(secretKey);
    const r = hashDomainToScalar(options.context, prefix, msg);
    const R = BASE.multiply(r).toBytes();
    const k = hashDomainToScalar(options.context, R, pointBytes, msg);
    const s = Fn2.create(r + k * scalar);
    if (!Fn2.isValid(s))
      throw new Error("sign failed: invalid s");
    const rs = concatBytes3(R, Fn2.toBytes(s));
    return abytes3(rs, lengths.signature, "result");
  }
  const verifyOpts = {
    zip215: opts.zip215
  };
  function verify(sig, msg, publicKey, options = verifyOpts) {
    const { context } = options;
    const zip215 = options.zip215 === void 0 ? !!verifyOpts.zip215 : options.zip215;
    const len = lengths.signature;
    sig = abytes3(sig, len, "signature");
    msg = abytes3(msg, void 0, "message");
    publicKey = abytes3(publicKey, lengths.publicKey, "publicKey");
    if (zip215 !== void 0)
      abool2(zip215, "zip215");
    if (prehash)
      msg = prehash(msg);
    const mid = len / 2;
    const r = sig.subarray(0, mid);
    const s = bytesToNumberLE(sig.subarray(mid, len));
    let A, R, SB;
    try {
      A = Point.fromBytes(publicKey, zip215);
      R = Point.fromBytes(r, zip215);
      SB = BASE.multiplyUnsafe(s);
    } catch (error) {
      return false;
    }
    if (!zip215 && A.isSmallOrder())
      return false;
    const k = hashDomainToScalar(context, r, publicKey, msg);
    const RkA = R.add(A.multiplyUnsafe(k));
    return RkA.subtract(SB).clearCofactor().is0();
  }
  const _size = Fp2.BYTES;
  const lengths = {
    secretKey: _size,
    publicKey: _size,
    signature: 2 * _size,
    seed: _size
  };
  function randomSecretKey(seed) {
    seed = seed === void 0 ? randomBytes5(lengths.seed) : seed;
    return abytes3(seed, lengths.seed, "seed");
  }
  function isValidSecretKey(key) {
    return isBytes3(key) && key.length === lengths.secretKey;
  }
  function isValidPublicKey(key, zip215) {
    try {
      return !!Point.fromBytes(key, zip215 === void 0 ? verifyOpts.zip215 : zip215);
    } catch (error) {
      return false;
    }
  }
  const utils = {
    getExtendedPublicKey,
    randomSecretKey,
    isValidSecretKey,
    isValidPublicKey,
    /**
     * Converts ed public key to x public key. Uses formula:
     * - ed25519:
     *   - `(u, v) = ((1+y)/(1-y), sqrt(-486664)*u/x)`
     *   - `(x, y) = (sqrt(-486664)*u/v, (u-1)/(u+1))`
     * - ed448:
     *   - `(u, v) = ((y-1)/(y+1), sqrt(156324)*u/x)`
     *   - `(x, y) = (sqrt(156324)*u/v, (1+u)/(1-u))`
     */
    toMontgomery(publicKey) {
      const { y } = Point.fromBytes(publicKey);
      const size = lengths.publicKey;
      const is25519 = size === 32;
      if (!is25519 && size !== 57)
        throw new Error("only defined for 25519 and 448");
      const u = is25519 ? Fp2.div(_1n4 + y, _1n4 - y) : Fp2.div(y - _1n4, y + _1n4);
      return Fp2.toBytes(u);
    },
    toMontgomerySecret(secretKey) {
      const size = lengths.secretKey;
      abytes3(secretKey, size);
      const hashed = hash(secretKey.subarray(0, size));
      return adjustScalarBytes2(hashed).subarray(0, size);
    }
  };
  Object.freeze(lengths);
  Object.freeze(utils);
  return Object.freeze({
    keygen: createKeygen(randomSecretKey, getPublicKey),
    getPublicKey,
    sign,
    verify,
    utils,
    Point,
    lengths
  });
}

// packages/line-protocol/node_modules/@noble/curves/abstract/hash-to-curve.js
function i2osp(value, length) {
  asafenumber(value);
  asafenumber(length);
  if (length < 0 || length > 4)
    throw new Error("invalid I2OSP length: " + length);
  if (value < 0 || value > 2 ** (8 * length) - 1)
    throw new Error("invalid I2OSP input: " + value);
  const res = Array.from({ length }).fill(0);
  for (let i = length - 1; i >= 0; i--) {
    res[i] = value & 255;
    value >>>= 8;
  }
  return new Uint8Array(res);
}
function strxor(a, b) {
  const arr = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) {
    arr[i] = a[i] ^ b[i];
  }
  return arr;
}
function normDST(DST) {
  if (!isBytes3(DST) && typeof DST !== "string")
    throw new Error("DST must be Uint8Array or ascii string");
  const dst = typeof DST === "string" ? asciiToBytes(DST) : DST;
  if (dst.length === 0)
    throw new Error("DST must be non-empty");
  return dst;
}
function expand_message_xmd(msg, DST, lenInBytes, H) {
  abytes3(msg);
  asafenumber(lenInBytes);
  DST = normDST(DST);
  if (DST.length > 255)
    DST = H(concatBytes3(asciiToBytes("H2C-OVERSIZE-DST-"), DST));
  const { outputLen: b_in_bytes, blockLen: r_in_bytes } = H;
  const ell = Math.ceil(lenInBytes / b_in_bytes);
  if (lenInBytes > 65535 || ell > 255)
    throw new Error("expand_message_xmd: invalid lenInBytes");
  const DST_prime = concatBytes3(DST, i2osp(DST.length, 1));
  const Z_pad = new Uint8Array(r_in_bytes);
  const l_i_b_str = i2osp(lenInBytes, 2);
  const b = new Array(ell);
  const b_0 = H(concatBytes3(Z_pad, msg, l_i_b_str, i2osp(0, 1), DST_prime));
  b[0] = H(concatBytes3(b_0, i2osp(1, 1), DST_prime));
  for (let i = 1; i < ell; i++) {
    const args = [strxor(b_0, b[i - 1]), i2osp(i + 1, 1), DST_prime];
    b[i] = H(concatBytes3(...args));
  }
  const pseudo_random_bytes = concatBytes3(...b);
  return pseudo_random_bytes.slice(0, lenInBytes);
}
var _DST_scalar = "HashToScalar-";

// packages/line-protocol/node_modules/@noble/curves/abstract/montgomery.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var _0n5 = BigInt(0);
var _1n5 = BigInt(1);
var _2n3 = BigInt(2);
function validateOpts(curve) {
  validateObject(curve, {
    P: "bigint",
    type: "string",
    adjustScalarBytes: "function",
    powPminus2: "function"
  }, {
    randomBytes: "function"
  });
  return Object.freeze({ ...curve });
}
function montgomery(curveDef) {
  const CURVE = validateOpts(curveDef);
  const { P, type, adjustScalarBytes: adjustScalarBytes2, powPminus2, randomBytes: rand } = CURVE;
  const is25519 = type === "x25519";
  if (!is25519 && type !== "x448")
    throw new Error("invalid type");
  const randomBytes_ = rand === void 0 ? randomBytes3 : rand;
  const montgomeryBits = is25519 ? 255 : 448;
  const fieldLen = is25519 ? 32 : 56;
  const Gu = is25519 ? BigInt(9) : BigInt(5);
  const a24 = is25519 ? BigInt(121665) : BigInt(39081);
  const minScalar = is25519 ? _2n3 ** BigInt(254) : _2n3 ** BigInt(447);
  const maxAdded = is25519 ? BigInt(8) * _2n3 ** BigInt(251) - _1n5 : BigInt(4) * _2n3 ** BigInt(445) - _1n5;
  const maxScalar = minScalar + maxAdded + _1n5;
  const modP = (n) => mod(n, P);
  const GuBytes = encodeU(Gu);
  function encodeU(u) {
    return numberToBytesLE(modP(u), fieldLen);
  }
  function decodeU(u) {
    const _u = copyBytes2(abytes3(u, fieldLen, "uCoordinate"));
    if (is25519)
      _u[31] &= 127;
    return modP(bytesToNumberLE(_u));
  }
  function decodeScalar(scalar) {
    return bytesToNumberLE(adjustScalarBytes2(copyBytes2(abytes3(scalar, fieldLen, "scalar"))));
  }
  function scalarMult(scalar, u) {
    const pu = montgomeryLadder(decodeU(u), decodeScalar(scalar));
    if (pu === _0n5)
      throw new Error("invalid private or public key received");
    return encodeU(pu);
  }
  function scalarMultBase(scalar) {
    return scalarMult(scalar, GuBytes);
  }
  const getPublicKey = scalarMultBase;
  const getSharedSecret = scalarMult;
  function cswap(swap, x_2, x_3) {
    const dummy = modP(swap * (x_2 - x_3));
    x_2 = modP(x_2 - dummy);
    x_3 = modP(x_3 + dummy);
    return { x_2, x_3 };
  }
  function montgomeryLadder(u, scalar) {
    aInRange("u", u, _0n5, P);
    aInRange("scalar", scalar, minScalar, maxScalar);
    const k = scalar;
    const x_1 = u;
    let x_2 = _1n5;
    let z_2 = _0n5;
    let x_3 = u;
    let z_3 = _1n5;
    let swap = _0n5;
    for (let t = BigInt(montgomeryBits - 1); t >= _0n5; t--) {
      const k_t = k >> t & _1n5;
      swap ^= k_t;
      ({ x_2, x_3 } = cswap(swap, x_2, x_3));
      ({ x_2: z_2, x_3: z_3 } = cswap(swap, z_2, z_3));
      swap = k_t;
      const A = x_2 + z_2;
      const AA = modP(A * A);
      const B = x_2 - z_2;
      const BB = modP(B * B);
      const E = AA - BB;
      const C = x_3 + z_3;
      const D = x_3 - z_3;
      const DA = modP(D * A);
      const CB = modP(C * B);
      const dacb = DA + CB;
      const da_cb = DA - CB;
      x_3 = modP(dacb * dacb);
      z_3 = modP(x_1 * modP(da_cb * da_cb));
      x_2 = modP(AA * BB);
      z_2 = modP(E * (AA + modP(a24 * E)));
    }
    ({ x_2, x_3 } = cswap(swap, x_2, x_3));
    ({ x_2: z_2, x_3: z_3 } = cswap(swap, z_2, z_3));
    const z2 = powPminus2(z_2);
    return modP(x_2 * z2);
  }
  const lengths = {
    secretKey: fieldLen,
    publicKey: fieldLen,
    seed: fieldLen
  };
  const randomSecretKey = (seed) => {
    seed = seed === void 0 ? randomBytes_(fieldLen) : seed;
    abytes3(seed, lengths.seed, "seed");
    return seed;
  };
  const utils = { randomSecretKey };
  Object.freeze(lengths);
  Object.freeze(utils);
  return Object.freeze({
    keygen: createKeygen(randomSecretKey, getPublicKey),
    getSharedSecret,
    getPublicKey,
    scalarMult,
    scalarMultBase,
    utils,
    GuBytes: GuBytes.slice(),
    lengths
  });
}

// packages/line-protocol/node_modules/@noble/curves/ed25519.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var _0n6 = /* @__PURE__ */ BigInt(0);
var _1n6 = /* @__PURE__ */ BigInt(1);
var _2n4 = /* @__PURE__ */ BigInt(2);
var _3n2 = /* @__PURE__ */ BigInt(3);
var _5n2 = /* @__PURE__ */ BigInt(5);
var _8n3 = /* @__PURE__ */ BigInt(8);
var ed25519_CURVE_p = /* @__PURE__ */ BigInt("0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffed");
var ed25519_CURVE = /* @__PURE__ */ (() => ({
  p: ed25519_CURVE_p,
  n: BigInt("0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed"),
  h: _8n3,
  a: BigInt("0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffec"),
  d: BigInt("0x52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3"),
  Gx: BigInt("0x216936d3cd6e53fec0a4e231fdd6dc5c692cc7609525a7b2c9562d608f25d51a"),
  Gy: BigInt("0x6666666666666666666666666666666666666666666666666666666666666658")
}))();
function ed25519_pow_2_252_3(x) {
  const _10n = BigInt(10), _20n = BigInt(20), _40n = BigInt(40), _80n = BigInt(80);
  const P = ed25519_CURVE_p;
  const x2 = x * x % P;
  const b2 = x2 * x % P;
  const b4 = pow2(b2, _2n4, P) * b2 % P;
  const b5 = pow2(b4, _1n6, P) * x % P;
  const b10 = pow2(b5, _5n2, P) * b5 % P;
  const b20 = pow2(b10, _10n, P) * b10 % P;
  const b40 = pow2(b20, _20n, P) * b20 % P;
  const b80 = pow2(b40, _40n, P) * b40 % P;
  const b160 = pow2(b80, _80n, P) * b80 % P;
  const b240 = pow2(b160, _80n, P) * b80 % P;
  const b250 = pow2(b240, _10n, P) * b10 % P;
  const pow_p_5_8 = pow2(b250, _2n4, P) * x % P;
  return { pow_p_5_8, b2 };
}
function adjustScalarBytes(bytes) {
  bytes[0] &= 248;
  bytes[31] &= 127;
  bytes[31] |= 64;
  return bytes;
}
var ED25519_SQRT_M1 = /* @__PURE__ */ BigInt("19681161376707505956807079304988542015446066515923890162744021073123829784752");
function uvRatio(u, v) {
  const P = ed25519_CURVE_p;
  const v3 = mod(v * v * v, P);
  const v7 = mod(v3 * v3 * v, P);
  const pow = ed25519_pow_2_252_3(u * v7).pow_p_5_8;
  let x = mod(u * v3 * pow, P);
  const vx2 = mod(v * x * x, P);
  const root1 = x;
  const root2 = mod(x * ED25519_SQRT_M1, P);
  const useRoot1 = vx2 === u;
  const useRoot2 = vx2 === mod(-u, P);
  const noRoot = vx2 === mod(-u * ED25519_SQRT_M1, P);
  if (useRoot1)
    x = root1;
  if (useRoot2 || noRoot)
    x = root2;
  if (isNegativeLE(x, P))
    x = mod(-x, P);
  return { isValid: useRoot1 || useRoot2, value: x };
}
var ed25519_Point = /* @__PURE__ */ edwards(ed25519_CURVE, { uvRatio });
var Fp = /* @__PURE__ */ (() => ed25519_Point.Fp)();
var Fn = /* @__PURE__ */ (() => ed25519_Point.Fn)();
function ed(opts) {
  return eddsa(ed25519_Point, sha512, Object.assign({ adjustScalarBytes, zip215: true }, opts));
}
var ed25519 = /* @__PURE__ */ ed({});
var x25519 = /* @__PURE__ */ (() => {
  const P = ed25519_CURVE_p;
  return montgomery({
    P,
    type: "x25519",
    powPminus2: (x) => {
      const { pow_p_5_8, b2 } = ed25519_pow_2_252_3(x);
      return mod(pow2(pow_p_5_8, _3n2, P) * b2, P);
    },
    adjustScalarBytes
  });
})();
var SQRT_M1 = ED25519_SQRT_M1;
var SQRT_AD_MINUS_ONE = /* @__PURE__ */ BigInt("25063068953384623474111414158702152701244531502492656460079210482610430750235");
var INVSQRT_A_MINUS_D = /* @__PURE__ */ BigInt("54469307008909316920995813868745141605393597292927456921205312896311721017578");
var ONE_MINUS_D_SQ = /* @__PURE__ */ BigInt("1159843021668779879193775521855586647937357759715417654439879720876111806838");
var D_MINUS_ONE_SQ = /* @__PURE__ */ BigInt("40440834346308536858101042469323190826248399146238708352240133220865137265952");
var invertSqrt = (number) => uvRatio(_1n6, number);
var MAX_255B = /* @__PURE__ */ BigInt("0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff");
var bytes255ToNumberLE = (bytes) => Fp.create(bytesToNumberLE(bytes) & MAX_255B);
function calcElligatorRistrettoMap(r0) {
  const { d } = ed25519_CURVE;
  const P = ed25519_CURVE_p;
  const mod2 = (n) => Fp.create(n);
  const r = mod2(SQRT_M1 * r0 * r0);
  const Ns = mod2((r + _1n6) * ONE_MINUS_D_SQ);
  let c = BigInt(-1);
  const D = mod2((c - d * r) * mod2(r + d));
  let { isValid: Ns_D_is_sq, value: s } = uvRatio(Ns, D);
  let s_ = mod2(s * r0);
  if (!isNegativeLE(s_, P))
    s_ = mod2(-s_);
  if (!Ns_D_is_sq)
    s = s_;
  if (!Ns_D_is_sq)
    c = r;
  const Nt = mod2(c * (r - _1n6) * D_MINUS_ONE_SQ - D);
  const s2 = s * s;
  const W0 = mod2((s + s) * D);
  const W1 = mod2(Nt * SQRT_AD_MINUS_ONE);
  const W2 = mod2(_1n6 - s2);
  const W3 = mod2(_1n6 + s2);
  return new ed25519_Point(mod2(W0 * W3), mod2(W2 * W1), mod2(W1 * W3), mod2(W0 * W2));
}
var _RistrettoPoint = class __RistrettoPoint extends PrimeEdwardsPoint {
  // Do NOT change syntax: the following gymnastics is done,
  // because typescript strips comments, which makes bundlers disable tree-shaking.
  // prettier-ignore
  static BASE = /* @__PURE__ */ (() => new __RistrettoPoint(ed25519_Point.BASE))();
  // prettier-ignore
  static ZERO = /* @__PURE__ */ (() => new __RistrettoPoint(ed25519_Point.ZERO))();
  // prettier-ignore
  static Fp = /* @__PURE__ */ (() => Fp)();
  // prettier-ignore
  static Fn = /* @__PURE__ */ (() => Fn)();
  constructor(ep) {
    super(ep);
  }
  /**
   * Create one Ristretto255 point from affine Edwards coordinates.
   * This wraps the internal Edwards representative directly and is not a
   * canonical ristretto255 decoding path.
   * Use `toBytes()` / `fromBytes()` if canonical ristretto255 bytes matter.
   */
  static fromAffine(ap) {
    return new __RistrettoPoint(ed25519_Point.fromAffine(ap));
  }
  assertSame(other) {
    if (!(other instanceof __RistrettoPoint))
      throw new Error("RistrettoPoint expected");
  }
  init(ep) {
    return new __RistrettoPoint(ep);
  }
  static fromBytes(bytes) {
    abytes(bytes, 32);
    const { a, d } = ed25519_CURVE;
    const P = ed25519_CURVE_p;
    const mod2 = (n) => Fp.create(n);
    const s = bytes255ToNumberLE(bytes);
    if (!equalBytes2(Fp.toBytes(s), bytes) || isNegativeLE(s, P))
      throw new Error("invalid ristretto255 encoding 1");
    const s2 = mod2(s * s);
    const u1 = mod2(_1n6 + a * s2);
    const u2 = mod2(_1n6 - a * s2);
    const u1_2 = mod2(u1 * u1);
    const u2_2 = mod2(u2 * u2);
    const v = mod2(a * d * u1_2 - u2_2);
    const { isValid, value: I } = invertSqrt(mod2(v * u2_2));
    const Dx = mod2(I * u2);
    const Dy = mod2(I * Dx * v);
    let x = mod2((s + s) * Dx);
    if (isNegativeLE(x, P))
      x = mod2(-x);
    const y = mod2(u1 * Dy);
    const t = mod2(x * y);
    if (!isValid || isNegativeLE(t, P) || y === _0n6)
      throw new Error("invalid ristretto255 encoding 2");
    return new __RistrettoPoint(new ed25519_Point(x, y, _1n6, t));
  }
  /**
   * Converts ristretto-encoded string to ristretto point.
   * Described in [RFC9496](https://www.rfc-editor.org/rfc/rfc9496#name-decode).
   * @param hex - Ristretto-encoded 32 bytes. Not every 32-byte string is valid ristretto encoding
   */
  static fromHex(hex2) {
    return __RistrettoPoint.fromBytes(hexToBytes(hex2));
  }
  /**
   * Encodes ristretto point to Uint8Array.
   * Described in [RFC9496](https://www.rfc-editor.org/rfc/rfc9496#name-encode).
   */
  toBytes() {
    let { X, Y, Z, T } = this.ep;
    const P = ed25519_CURVE_p;
    const mod2 = (n) => Fp.create(n);
    const u1 = mod2(mod2(Z + Y) * mod2(Z - Y));
    const u2 = mod2(X * Y);
    const u2sq = mod2(u2 * u2);
    const { value: invsqrt } = invertSqrt(mod2(u1 * u2sq));
    const D1 = mod2(invsqrt * u1);
    const D2 = mod2(invsqrt * u2);
    const zInv = mod2(D1 * D2 * T);
    let D;
    if (isNegativeLE(T * zInv, P)) {
      let _x = mod2(Y * SQRT_M1);
      let _y = mod2(X * SQRT_M1);
      X = _x;
      Y = _y;
      D = mod2(D1 * INVSQRT_A_MINUS_D);
    } else {
      D = D2;
    }
    if (isNegativeLE(X * zInv, P))
      Y = mod2(-Y);
    let s = mod2((Z - Y) * D);
    if (isNegativeLE(s, P))
      s = mod2(-s);
    return Fp.toBytes(s);
  }
  /**
   * Compares two Ristretto points.
   * Described in [RFC9496](https://www.rfc-editor.org/rfc/rfc9496#name-equals).
   */
  equals(other) {
    this.assertSame(other);
    const { X: X1, Y: Y1 } = this.ep;
    const { X: X2, Y: Y2 } = other.ep;
    const mod2 = (n) => Fp.create(n);
    const one = mod2(X1 * Y2) === mod2(Y1 * X2);
    const two = mod2(Y1 * Y2) === mod2(X1 * X2);
    return one || two;
  }
  is0() {
    return this.equals(__RistrettoPoint.ZERO);
  }
};
Object.freeze(_RistrettoPoint.BASE);
Object.freeze(_RistrettoPoint.ZERO);
Object.freeze(_RistrettoPoint.prototype);
Object.freeze(_RistrettoPoint);
var ristretto255_hasher = Object.freeze({
  Point: _RistrettoPoint,
  /**
  * Spec: https://www.rfc-editor.org/rfc/rfc9380.html#name-hashing-to-ristretto255. Caveats:
  * * There are no test vectors
  * * encodeToCurve / mapToCurve is undefined
  * * mapToCurve would be `calcElligatorRistrettoMap(scalars[0])`, not ristretto255_map!
  * * hashToScalar is undefined too, so we just use OPRF implementation
  * * We cannot re-use 'createHasher', because ristretto255_map is different algorithm/RFC
    (os2ip -> bytes255ToNumberLE)
  * * mapToCurve == calcElligatorRistrettoMap, hashToCurve == ristretto255_map
  * * hashToScalar is undefined in RFC9380 for ristretto, so we use the OPRF
    version here. Using `bytes255ToNumblerLE` will create a different result
    if we use `bytes255ToNumberLE` as os2ip
  * * current version is closest to spec.
  */
  hashToCurve(msg, options) {
    const DST = options?.DST === void 0 ? "ristretto255_XMD:SHA-512_R255MAP_RO_" : options.DST;
    const xmd = expand_message_xmd(msg, DST, 64, sha512);
    return ristretto255_hasher.deriveToCurve(xmd);
  },
  hashToScalar(msg, options = { DST: _DST_scalar }) {
    const xmd = expand_message_xmd(msg, options.DST, 64, sha512);
    return Fn.create(bytesToNumberLE(xmd));
  },
  /**
   * HashToCurve-like construction based on RFC 9496 (Element Derivation).
   * Converts 64 uniform random bytes into a curve point.
   *
   * WARNING: This represents an older hash-to-curve construction from before
   * RFC 9380 was finalized.
   * It was later reused as a component in the newer
   * `hash_to_ristretto255` function defined in RFC 9380.
   */
  deriveToCurve(bytes) {
    abytes(bytes, 64);
    const r1 = bytes255ToNumberLE(bytes.subarray(0, 32));
    const R1 = calcElligatorRistrettoMap(r1);
    const r2 = bytes255ToNumberLE(bytes.subarray(32, 64));
    const R2 = calcElligatorRistrettoMap(r2);
    return new _RistrettoPoint(R1.add(R2));
  }
});

// packages/line-protocol/node_modules/@noble/hashes/hmac.js
var _HMAC = class {
  oHash;
  iHash;
  blockLen;
  outputLen;
  canXOF = false;
  finished = false;
  destroyed = false;
  constructor(hash, key) {
    ahash(hash);
    abytes(key, void 0, "key");
    this.iHash = hash.create();
    if (typeof this.iHash.update !== "function")
      throw new Error("Expected instance of class which extends utils.Hash");
    this.blockLen = this.iHash.blockLen;
    this.outputLen = this.iHash.outputLen;
    const blockLen = this.blockLen;
    const pad = new Uint8Array(blockLen);
    pad.set(key.length > blockLen ? hash.create().update(key).digest() : key);
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54;
    this.iHash.update(pad);
    this.oHash = hash.create();
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54 ^ 92;
    this.oHash.update(pad);
    clean(pad);
  }
  update(buf) {
    aexists(this);
    this.iHash.update(buf);
    return this;
  }
  digestInto(out) {
    aexists(this);
    aoutput(out, this);
    this.finished = true;
    const buf = out.subarray(0, this.outputLen);
    this.iHash.digestInto(buf);
    this.oHash.update(buf);
    this.oHash.digestInto(buf);
    this.destroy();
  }
  digest() {
    const out = new Uint8Array(this.oHash.outputLen);
    this.digestInto(out);
    return out;
  }
  _cloneInto(to) {
    to ||= Object.create(Object.getPrototypeOf(this), {});
    const { oHash, iHash, finished, destroyed, blockLen, outputLen } = this;
    to = to;
    to.finished = finished;
    to.destroyed = destroyed;
    to.blockLen = blockLen;
    to.outputLen = outputLen;
    to.oHash = oHash._cloneInto(to.oHash);
    to.iHash = iHash._cloneInto(to.iHash);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
  destroy() {
    this.destroyed = true;
    this.oHash.destroy();
    this.iHash.destroy();
  }
};
var hmac = /* @__PURE__ */ (() => {
  const hmac_ = ((hash, key, message) => new _HMAC(hash, key).update(message).digest());
  hmac_.create = (hash, key) => new _HMAC(hash, key);
  return hmac_;
})();

// packages/line-protocol/src/noise.ts
var empty = new Uint8Array();
var MAX_FRAME = 65535;
var MAX_COUNTER2 = 2 ** 32;
var softwareKeys = /* @__PURE__ */ new WeakMap();
function softwareIdentity(privateKey) {
  const key = new Uint8Array(privateKey);
  const identity = {
    publicKey: x25519.getPublicKey(key),
    dh(remote) {
      if (!softwareKeys.has(identity)) throw new Error("The identity was released");
      return x25519.getSharedSecret(key, remote);
    },
    destroy() {
      softwareKeys.delete(identity);
      key.fill(0);
    }
  };
  softwareKeys.set(identity, key);
  return identity;
}
function kdf(ck, ikm, count) {
  const seed = hmac(sha256, ck, ikm);
  const result = [];
  let previous = empty;
  for (let i = 1; i <= count; i++) {
    previous = hmac(sha256, seed, join(previous, Uint8Array.of(i)));
    result.push(previous);
  }
  seed.fill(0);
  return result;
}
var Cipher = class {
  constructor(key) {
    this.key = key;
  }
  key;
  counter = 0;
  aead(ad) {
    if (this.counter >= MAX_COUNTER2) throw new Error("Fresh handshake required");
    const nonce = new Uint8Array(12);
    new DataView(nonce.buffer).setUint32(4, this.counter, true);
    return chacha20poly1305(this.key, nonce, ad);
  }
  seal(bytes, ad = empty) {
    const ciphertext = this.aead(ad).encrypt(bytes);
    this.counter++;
    return ciphertext;
  }
  open(bytes, ad = empty) {
    const plaintext = this.aead(ad).decrypt(bytes);
    this.counter++;
    return plaintext;
  }
  destroy() {
    this.key.fill(0);
  }
};
var SymmetricState = class {
  ck;
  hash;
  cipher;
  constructor(osId, responder, psk) {
    const name = utf8(psk ? "Noise_IKpsk0_25519_ChaChaPoly_SHA256" : "Noise_IK_25519_ChaChaPoly_SHA256");
    this.hash = name.length <= 32 ? join(name, new Uint8Array(32 - name.length)) : sha256(name);
    this.ck = this.hash;
    this.mixHash(utf8("bw-line/1\0" + osId));
    this.mixHash(responder);
    if (psk) {
      if (psk.length !== 32) throw new Error("Invalid pairing code");
      const [ck, hash, key] = kdf(this.ck, psk, 3);
      this.ck = ck;
      this.mixHash(hash);
      this.cipher = new Cipher(key);
    }
  }
  mixHash(bytes) {
    this.hash = sha256(join(this.hash, bytes));
  }
  mixKey(bytes) {
    const [ck, key] = kdf(this.ck, bytes, 2);
    this.ck.fill(0);
    this.ck = ck;
    this.cipher?.destroy();
    this.cipher = new Cipher(key);
  }
  ephemeral(key, pairing2) {
    this.mixHash(key);
    if (pairing2) this.mixKey(key);
  }
  dh(secret) {
    if (secret.length !== 32 || secret.every((byte) => byte === 0)) throw new Error("Invalid shared secret");
    this.mixKey(secret);
    secret.fill(0);
  }
  seal(bytes) {
    const ciphertext = this.cipher.seal(bytes, this.hash);
    this.mixHash(ciphertext);
    return ciphertext;
  }
  open(bytes) {
    const plaintext = this.cipher.open(bytes, this.hash);
    this.mixHash(bytes);
    return plaintext;
  }
  split(initiator) {
    const [first, second] = kdf(this.ck, empty, 2);
    const fingerprint = sha256(join(utf8("bw-line/approval/1"), this.hash));
    const check = (new DataView(fingerprint.buffer, fingerprint.byteOffset).getUint32(0) % 1e6).toString().padStart(6, "0");
    this.destroy();
    return initiator ? new NoiseSession(first, second, check) : new NoiseSession(second, first, check);
  }
  destroy() {
    this.ck.fill(0);
    this.cipher?.destroy();
  }
};
var NoiseSession = class {
  constructor(sendKey, receiveKey, check) {
    this.check = check;
    this.sending = new Cipher(sendKey);
    this.receiving = new Cipher(receiveKey);
  }
  check;
  sending;
  receiving;
  closed = false;
  seal(bytes) {
    try {
      if (this.closed || bytes.length > MAX_FRAME - 16) throw new Error("Invalid frame");
      return this.sending.seal(bytes);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  open(bytes) {
    try {
      if (this.closed || bytes.length < 16 || bytes.length > MAX_FRAME) throw new Error("Invalid frame");
      return this.receiving.open(bytes);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  close() {
    this.closed = true;
    this.sending.destroy();
    this.receiving.destroy();
  }
};
async function initiate(io, options) {
  const { osId, identity, random, psk, responder } = options;
  const state = new SymmetricState(osId, responder, psk);
  const ephemeral = randomOf(random, 32);
  try {
    const e = x25519.getPublicKey(ephemeral);
    state.ephemeral(e, !!psk);
    state.dh(x25519.getSharedSecret(ephemeral, responder));
    const s = state.seal(identity.publicKey);
    state.dh(await identity.dh(responder));
    io.send(join(e, s, state.seal(empty)));
    const reply = await io.receive();
    if (reply.length !== 48) throw new Error("Invalid handshake");
    const remote = reply.subarray(0, 32);
    state.ephemeral(remote, !!psk);
    state.dh(x25519.getSharedSecret(ephemeral, remote));
    state.dh(await identity.dh(remote));
    state.open(reply.subarray(32));
    return state.split(true);
  } finally {
    ephemeral.fill(0);
    state.destroy();
  }
}

// packages/line-protocol/src/framing.ts
var HEADER = 21;
var CONTENT = MAX_FRAME - 16;
var MAX_JSON = 512 * 1024;
var START = 2;
var MORE = 3;
var CHUNK_SIZE = MAX_FRAME - 16 - HEADER;
var LAST_SEQUENCE = 4294967294;
function encode(packet) {
  if (packet.t !== "chunk") return join(Uint8Array.of(0), utf8(JSON.stringify(packet)));
  if (!validSequence(packet.seq) || packet.seq > LAST_SEQUENCE || packet.bytes.length === 0 || packet.bytes.length > CHUNK_SIZE) throw new Error("Invalid chunk");
  const frame = new Uint8Array(HEADER + packet.bytes.length);
  frame[0] = 1;
  frame.set(unhex(packet.id, 16), 1);
  new DataView(frame.buffer).setUint32(17, packet.seq);
  frame.set(packet.bytes, HEADER);
  return frame;
}
function decode(bytes) {
  if (bytes[0] === 0) {
    const packet = JSON.parse(text(bytes.subarray(1)));
    if (typeof packet === "object" && packet !== null && "t" in packet && typeof packet.t === "string" && packet.t !== "chunk") return packet;
  }
  if (bytes[0] === 1 && bytes.length > HEADER && bytes.length <= HEADER + CHUNK_SIZE) {
    const seq = new DataView(bytes.buffer, bytes.byteOffset).getUint32(17);
    if (seq <= LAST_SEQUENCE) return { t: "chunk", id: hex(bytes.subarray(1, 17)), seq, bytes: bytes.subarray(HEADER) };
  }
  throw new Error("Invalid frame");
}
function paddedAuth(packet) {
  const base = { ...packet, padding: "" };
  const size = 512 - encode(base).length;
  if (size < 0) throw new Error("Invalid authentication message");
  return { ...base, padding: "0".repeat(size) };
}
function validSequence(seq) {
  return typeof seq === "number" && Number.isInteger(seq) && seq >= 0 && seq <= 4294967295;
}
function sealed(transport, noise) {
  function close() {
    noise.close();
    transport.close();
  }
  const send = (bytes) => transport.send(noise.seal(bytes));
  const receive = async () => noise.open(await transport.receive());
  return {
    send(packet) {
      const frame = encode(packet);
      if (packet.t === "req" && frame.length > MAX_JSON) throw failure("too-big", "This message is too large.");
      try {
        if (frame.length <= CONTENT) return send(frame);
        if (frame.length > MAX_JSON || frame[0] !== 0) throw failure("too-big", "This message is too large.");
        const start = new Uint8Array(5);
        start[0] = START;
        new DataView(start.buffer).setUint32(1, frame.length);
        const first = CONTENT - start.length;
        send(join(start, frame.subarray(0, first)));
        for (let offset = first; offset < frame.length; offset += CONTENT - 1) {
          send(join(Uint8Array.of(MORE), frame.subarray(offset, offset + CONTENT - 1)));
        }
      } catch (error) {
        close();
        throw error;
      }
    },
    async receive(allowFragments = false) {
      try {
        const start = await receive();
        if (start[0] !== START) return decode(start);
        if (!allowFragments || start.length !== CONTENT || start[5] !== 0) throw new Error("Invalid message fragment");
        const size = new DataView(start.buffer, start.byteOffset).getUint32(1);
        if (size <= CONTENT || size > MAX_JSON) throw new Error("Invalid message size");
        const bytes = new Uint8Array(size);
        bytes.set(start.subarray(5));
        for (let offset = CONTENT - 5; offset < size; ) {
          const next = await receive();
          const count = Math.min(size - offset, CONTENT - 1);
          if (next[0] !== MORE || next.length !== count + 1) throw new Error("Invalid continuation");
          bytes.set(next.subarray(1), offset);
          offset += count;
        }
        return decode(bytes);
      } catch (error) {
        close();
        throw error;
      }
    },
    close
  };
}
var LineFailure = class extends Error {
  constructor(detail) {
    super(detail.say);
    this.detail = detail;
  }
  detail;
};
function failure(kind, say) {
  return new LineFailure({ kind, say });
}

// packages/line-protocol/src/delivery.ts
var MemoryOutbox = class {
  queues = /* @__PURE__ */ new Map();
  queue(scope) {
    const id = scope.osId + "/" + scope.deviceId;
    const queue = this.queues.get(id) ?? /* @__PURE__ */ new Map();
    this.queues.set(id, queue);
    return queue;
  }
  async append(scope, command) {
    const queue = this.queue(scope);
    const previous = queue.get(command.key);
    if (previous && sayFingerprint(previous) !== sayFingerprint(command)) throw mismatchedSay();
    if (!previous) queue.set(command.key, { ...command, files: command.files?.slice() });
  }
  async list(scope) {
    return [...this.queue(scope).values()].map((item) => ({ ...item, files: item.files?.slice() }));
  }
  async remove(scope, key) {
    this.queue(scope).delete(key);
  }
};
function sayFingerprint(command) {
  const contents = [
    command.talk,
    command.text,
    command.files ?? [],
    command.replyTo ?? null,
    command.textTransfer ?? null
  ];
  if (command.mode && command.mode !== "send" || command.snippet !== void 0)
    contents.push(command.mode ?? "send", command.snippet ?? null);
  if (command.during !== void 0) contents.push({ during: command.during });
  if (command.forwarded) {
    const { kind, sender, at, note } = command.forwarded;
    contents.push({ forwarded: [kind, sender ?? null, at ?? null, note ?? null] });
  }
  return hex(sha256(utf8(JSON.stringify(contents))));
}
function mismatchedSay() {
  return failure("failed", "This send matches a different message. Try sending it again as a new message.");
}
function isSay(value) {
  if (typeof value !== "object" || value === null) return false;
  const { key, talk, text: text2, files, replyTo, textTransfer, mode, snippet, during, forwarded } = value;
  return typeof key === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(key) && typeof talk === "string" && talk.length > 0 && typeof text2 === "string" && (textTransfer === void 0 || text2 === "" && typeof textTransfer === "string" && /^[0-9a-f]{32}$/.test(textTransfer)) && (replyTo === void 0 || typeof replyTo === "string" && replyTo.length > 0) && (mode === void 0 || mode === "send" || mode === "queue" || mode === "steer" || mode === "guide") && (snippet === void 0 || typeof snippet === "string" && replyTo !== void 0) && (during === void 0 || typeof during === "string" && during.length > 0 && (mode === "steer" || mode === "guide")) && (forwarded === void 0 || replyTo === void 0 && readForwarded(forwarded) !== null) && (files === void 0 || Array.isArray(files) && files.every((id) => typeof id === "string"));
}

// packages/line-protocol/src/relay-wire.ts
var RELAY_MAX_FRAME = 65535;
var HOST_MAX_FRAME = RELAY_MAX_FRAME + 5;
function relayJSON(message) {
  return utf8(JSON.stringify(message));
}
function readRelayJSON(bytes, maxLength = 256) {
  if (bytes.length > maxLength) throw new Error("Invalid relay authentication frame");
  return JSON.parse(text(bytes));
}
function deviceRelayProof(relayId, challenge) {
  return join(utf8("bw-line-device/1\0" + relayId + "\0"), challenge);
}

// packages/line-protocol/src/relay-device.ts
function relayPassHash(pass) {
  return hex(sha256(ed25519.getPublicKey(pass)));
}
async function admitRelayDevice(transport, relayId, pass) {
  let packet = readRelayJSON(await transport.receive());
  if (pass) {
    if (!record(packet) || packet.t !== "challenge" || typeof packet.challenge !== "string") throw new Error("Relay refused the device");
    const seed = unhex(pass, 32);
    try {
      const proof = deviceRelayProof(relayId, unhex(packet.challenge, 32));
      transport.send(relayJSON({ t: "proof", key: hex(ed25519.getPublicKey(seed)), signature: hex(ed25519.sign(proof, seed)) }));
    } finally {
      seed.fill(0);
    }
    packet = readRelayJSON(await transport.receive());
  }
  if (!record(packet) || packet.t !== "ready") throw new Error("Relay refused the device");
}

// packages/line-protocol/src/routes.ts
function validOS(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
}
function parsePairing(value) {
  const input = typeof value === "string" ? JSON.parse(value) : value;
  if (!record(input) || input.v !== 1 || !validOS(input.osId) || typeof input.osName !== "string" || typeof input.osKey !== "string" || typeof input.code !== "string" || !Array.isArray(input.routes) || input.routes.length > 8 || !input.routes.every((route) => typeof route === "string") || typeof input.relay !== "string" && input.relay !== null) throw new Error("This pairing code isn\u2019t valid.");
  const { osId, osName, osKey, code, routes, relay, relayId } = input;
  unhex(osKey, 32);
  unhex(code, 32).fill(0);
  if (relay && (!validOS(relayId) || relayId === osId)) throw new Error("This pairing code has no private route.");
  const pairing2 = {
    v: 1,
    osId,
    osName,
    osKey,
    code,
    routes,
    relay,
    ...typeof relayId === "string" ? { relayId } : {}
  };
  routeURLs(pairing2);
  return pairing2;
}
var ADDRESS = /^(https?|wss?):\/\/(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?(\/[a-z0-9._~!$&'()*+,;=:@%/-]*)?$/i;
function socketAddress(address) {
  const match = ADDRESS.exec(address);
  if (!match || address.length > 512) throw new Error("This connection address isn\u2019t valid.");
  const [, scheme, hostname, port, path] = match;
  if (port && (Number(port) < 1 || Number(port) > 65535)) throw new Error("This connection port isn\u2019t valid.");
  const protocol = { http: "ws", https: "wss", ws: "ws", wss: "wss" }[scheme.toLowerCase()];
  const name = hostname.toLowerCase();
  return { protocol, name, origin: protocol + "://" + name + (port ? ":" + port : ""), path };
}
function privateHost(name) {
  const host = name.toLowerCase().replace(/^\[|\]$/g, "");
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    return a === 10 || a === 127 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254;
  }
  if (host.includes(":")) return host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  if (/^[0-9.]+$/.test(host)) return false;
  return host === "localhost" || !host.includes(".") || /\.(local|lan|internal|home\.arpa|ts\.net)$/.test(host);
}
function relayURL(address, role, relayId, pass) {
  const url = socketAddress(address);
  if (!validOS(relayId)) throw new Error("This connection address isn\u2019t valid.");
  if (url.protocol !== "wss" && !["127.0.0.1", "localhost", "[::1]"].includes(url.name)) {
    throw new Error("This connection needs a secure address.");
  }
  let path = url.origin + "/v1/" + role + "?id=" + relayId;
  if (pass) {
    const seed = unhex(pass, 32);
    try {
      path += "&pass=" + relayPassHash(seed);
    } finally {
      seed.fill(0);
    }
  }
  return path;
}
function routeURLs(address) {
  if (!validOS(address.osId)) throw new Error("This connection address isn\u2019t valid.");
  const urls = address.routes.map((route) => {
    const url = socketAddress(route);
    if (url.protocol !== "wss" && !privateHost(url.name)) throw new Error("This connection needs a secure address.");
    return url.origin + (!url.path || url.path === "/" ? "/v1/line" : url.path);
  });
  if (address.relay) {
    if (!address.relayId || address.relayId === address.osId) throw new Error("This connection address isn\u2019t valid.");
    urls.push(relayURL(address.relay, "device", address.relayId, address.relayPass));
  }
  return urls;
}

// packages/line-protocol/src/transfers.ts
function transferId(random) {
  return hex(randomOf(random, 16));
}

// packages/line-protocol/src/transport.ts
var Disconnected = class extends Error {
  constructor() {
    super("The connection closed. Try again.");
  }
};
function channel(write, onClose) {
  const queue = [];
  let waiter;
  let closed = false;
  let ended;
  const completion = new Promise((resolve) => {
    ended = resolve;
  });
  function finish(discard) {
    if (discard) queue.length = 0;
    if (closed) return;
    closed = true;
    ended();
    waiter?.reject(new Disconnected());
    waiter = void 0;
    if (discard) onClose();
  }
  function close() {
    finish(true);
  }
  return {
    push(frame) {
      if (closed) return;
      if (waiter) {
        waiter.resolve(frame);
        waiter = void 0;
      } else if (queue.length < 64) {
        queue.push(frame);
      } else {
        close();
      }
    },
    receive() {
      if (queue.length) return Promise.resolve(queue.shift());
      if (closed) return Promise.reject(new Disconnected());
      if (waiter) return Promise.reject(new Error("Only one reader is allowed"));
      return new Promise((resolve, reject) => {
        waiter = { resolve, reject };
      });
    },
    send(frame) {
      if (closed) throw new Disconnected();
      try {
        write(frame);
      } catch {
        close();
        throw new Disconnected();
      }
    },
    close,
    end: () => finish(false),
    closed: completion
  };
}
function webSocketTransport(socket, maxFrame = MAX_FRAME) {
  const port = channel((frame) => {
    if (socket.readyState !== 1 || socket.bufferedAmount > 1024 * 1024 || frame.length > maxFrame) {
      throw new Disconnected();
    }
    const buffer = frame.buffer;
    socket.send(buffer instanceof ArrayBuffer && frame.byteOffset === 0 && frame.length === buffer.byteLength ? buffer : new Uint8Array(frame).buffer);
  }, () => socket.close());
  socket.binaryType = "arraybuffer";
  socket.addEventListener("message", ({ data }) => {
    if (!(data instanceof ArrayBuffer) || data.byteLength > maxFrame) return port.close();
    port.push(new Uint8Array(data));
  });
  socket.addEventListener("close", port.end);
  socket.addEventListener("error", port.close);
  return Object.assign(port, { terminate: () => {
    if (!socket.terminate) return port.close();
    socket.terminate();
    port.end();
  } });
}
function openWebSocket(url, maxFrame = MAX_FRAME, timeoutMs = 5e3, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Disconnected());
    const socket = new WebSocket(url);
    const port = webSocketTransport(socket, maxFrame);
    const timer = setTimeout(failed, timeoutMs);
    function failed() {
      done();
      port.close();
      reject(new Disconnected());
    }
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", failed);
    }
    signal?.addEventListener("abort", failed);
    socket.addEventListener("open", () => {
      done();
      resolve(port);
    });
    socket.addEventListener("error", failed);
    socket.addEventListener("close", failed);
  });
}
function deadline(promise, ms, expire) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      expire();
      reject(new Disconnected());
    }, ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

// packages/line-protocol/src/client.ts
function cancellable(work, signal) {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const cancel = () => reject(failure("failed", "The download was stopped."));
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}
var TRANSFER_WINDOW = 8;
var TRANSFER_AIRTIME_MS = 1e3;
var REPLY_CEILING_MS = 45e3;
var SLOW_REPLIES = {
  // The phone line allows the selected voice up to 65 seconds, including a home fallback.
  "speak": 68e3,
  "finance.import": 65e3,
  "talks.readAll": 6e4,
  "push.test": 12e3,
  "secrets.give": 62e3,
  // The OS copies a big screen recording onto the NAS before it answers (the line waits 15 minutes for it).
  "inbox.add": 15 * 6e4 + 3e4,
  // Listing the Inbox and moving a file in it read the NAS (the line gives the OS 20 s).
  "skin.design": 55e3,
  "messages.call": 35e3,
  "inbox.list": 22e3,
  "inbox.done": 22e3,
  "inbox.back": 22e3,
  // Business calls from the app: each waits a little longer than the line gives the OS (home/src/desk-call.ts), so a
  // lost answer comes back as the line's own `unconfirmed`, not as a closed line in the middle of a call.
  "desk.callToken": 12e3,
  "desk.callStart": 24e3,
  "desk.callCancel": 18e3,
  "desk.callEnd": 18e3,
  "desk.callHandoff": 24e3,
  "desk.callNote": 12e3
};
var RELAY_TRANSFER_INTERVAL = 35;
var RELAY_HEAD_START = 250;
var ROUTE_STAGGER = 150;
var DIRECT_GRACE = 600;
var RESUME_QUIET = 1500;
var TransferConsumerFailure = class {
  constructor(cause) {
    this.cause = cause;
  }
  cause;
};
var LineClient = class {
  constructor(options) {
    this.options = options;
    if (options.identity.publicKey.length !== 32) throw new Error("Invalid device identity");
    this.random = options.random ?? secureRandom();
    this.outbox = options.outbox ?? new MemoryOutbox();
    this.timeout = options.timeoutMs ?? 5e3;
  }
  options;
  active;
  connecting;
  bootedWith;
  info;
  generation = 0;
  outbox;
  waiting = /* @__PURE__ */ new Map();
  flushing;
  queuedVersion = 0;
  retry;
  abandon;
  early = [];
  /** The last connection came in over the relay: the next one tries it and the direct route together. */
  cameByRelay = false;
  /** The route whose sign-in went through and whose boot then never came (small frames get by on it, bigger ones don't):
   *  the next connection gives the others a real chance first. */
  stalled;
  backoff = 250;
  enabled = false;
  effect = /* @__PURE__ */ new Map();
  transferLocks = /* @__PURE__ */ new Set();
  timeout;
  random;
  newMessageKey() {
    return transferId(this.random);
  }
  newTransferId() {
    return transferId(this.random);
  }
  on(event, listener) {
    const listeners = this.effect.get(event) ?? /* @__PURE__ */ new Set();
    this.effect.set(event, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  async pair(input, deviceName, platform, onApproval) {
    this.close();
    this.enabled = true;
    this.info = void 0;
    this.bootedWith = void 0;
    let pairing2;
    try {
      pairing2 = parsePairing(input);
    } catch {
      throw failure("failed", "This pairing code isn\u2019t valid.");
    }
    const { v: _version, code, ...address } = pairing2;
    const attempt = this.open(address, { code, deviceName, platform, onApproval });
    this.connecting = attempt;
    try {
      await attempt;
      return this.info;
    } finally {
      if (this.connecting === attempt) this.connecting = void 0;
    }
  }
  async connect(info, boot2) {
    if (info) {
      this.close();
      this.info = info;
      this.bootedWith = boot2;
    }
    this.enabled = true;
    try {
      await this.ensure();
    } catch (error) {
      if (error instanceof Disconnected) this.retryConnection();
      throw error;
    }
    this.kickOutbox();
  }
  async reconnect() {
    this.resetConnection();
    this.enabled = true;
    try {
      await this.ensure();
    } catch (error) {
      if (error instanceof Disconnected) this.retryConnection();
      throw error;
    }
    this.kickOutbox();
  }
  /** Check a possibly stale socket when the app returns to the foreground. */
  async resume() {
    if (!this.enabled || !this.info) return;
    const active = this.active;
    if (active) {
      try {
        await this.probe(active, this.quietLine(active) ? Math.min(RESUME_QUIET, this.timeout) : void 0);
        return;
      } catch (error) {
        if (!(error instanceof Disconnected) || !this.enabled) throw error;
      }
      if (this.active !== active && this.active) return;
    }
    await this.connect();
  }
  close() {
    this.enabled = false;
    this.resetConnection();
    this.backoff = 250;
    this.rejectWaiters(new Disconnected());
  }
  resetConnection() {
    this.generation++;
    clearTimeout(this.retry);
    this.retry = void 0;
    this.connecting = void 0;
    this.abandon?.();
    this.abandon = void 0;
    this.active?.pipe.close();
    this.active = void 0;
    this.dropEarly(new Disconnected());
  }
  dropEarly(error) {
    for (const ask of this.early.splice(0)) ask.reject(error);
  }
  rejectWaiters(error) {
    for (const group of this.waiting.values()) for (const waiter of group) waiter.reject(error);
    this.waiting.clear();
  }
  removed(error) {
    this.enabled = false;
    this.info = void 0;
    this.bootedWith = void 0;
    this.resetConnection();
    this.rejectWaiters(error);
  }
  async ensure() {
    if (this.connecting) return this.connecting;
    if (this.active) return this.active;
    if (!this.info) throw failure("not-paired", "Pair this device with your OS first.");
    const attempt = this.open(this.info);
    this.connecting = attempt;
    try {
      return await attempt;
    } finally {
      if (this.connecting === attempt) this.connecting = void 0;
    }
  }
  async open(address, pairing2) {
    const generation = this.generation;
    try {
      const urls = routeURLs(address).map((url, index) => ({ url, relay: index >= address.routes.length }));
      const active = await (pairing2 ? this.pairOn(urls, address, generation, pairing2) : this.race(urls, address, generation));
      this.watchConnection(active);
      if (this.bootedWith) this.sendEarly(active);
      this.kickOutbox();
      return active;
    } catch (error) {
      if (generation === this.generation) this.dropEarly(error);
      throw error;
    }
  }
  /** Pairing goes one route at a time: its code is good for one go, and the owner checks one phone. */
  async pairOn(urls, address, generation, pairing2) {
    const psk = unhex(pairing2.code, 32);
    try {
      for (const { url, relay } of urls) {
        if (generation !== this.generation) throw new Disconnected();
        const going = new AbortController();
        const abandon = () => going.abort();
        this.abandon = abandon;
        try {
          const opened = await this.reach(url, relay, address, relay ? this.timeout : this.options.directTimeoutMs ?? 2e3, going.signal, void 0, psk);
          const active = await this.signIn(opened, address, generation, pairing2);
          if (this.abandon === abandon) this.abandon = void 0;
          return active;
        } catch (error) {
          if (this.abandon === abandon) this.abandon = void 0;
          going.abort();
          if (error instanceof LineFailure) throw error;
        }
      }
      if (generation !== this.generation) throw new Disconnected();
      throw failure("not-paired", "Couldn\u2019t pair this device. Get a new code in Settings and try again.");
    } finally {
      psk.fill(0);
    }
  }
  /**
   * Tries this phone's routes together, each a moment after the one before (or at once when that one has failed). Every
   * try stops short of signing in; then they sign in one at a time, first come first served. The first the OS lets in is
   * the line, and every other try is closed then and there: whatever becomes of that line afterwards (its boot never
   * comes, say) is a line that dropped, made again as any other. So the OS only ever has one session for this phone.
   */
  race(urls, address, generation) {
    return new Promise((resolve, reject) => {
      const tries = urls.map((route) => ({ ...route, started: false, done: false, socket: false, going: new AbortController() }));
      let over = false;
      let signing = false;
      let line;
      const ready = [];
      const wakes = /* @__PURE__ */ new Set();
      const finish = (settle, winner) => {
        if (over) return;
        over = true;
        if (this.abandon === abandon) this.abandon = void 0;
        closeOthers(winner);
        for (const wake of wakes) wake();
        settle();
      };
      const closeOthers = (keep) => {
        for (const attempt of tries) {
          if (attempt === keep) continue;
          clearTimeout(attempt.timer);
          attempt.going.abort();
        }
      };
      const abandon = () => finish(() => reject(new Disconnected()));
      this.abandon = abandon;
      const failed = (attempt, error) => {
        attempt.done = true;
        attempt.going.abort();
        if (error instanceof LineFailure) return finish(() => reject(error));
        if (line === attempt) {
          this.stalled = attempt.url;
          return finish(() => reject(new Disconnected()));
        }
        for (const wake of wakes) wake();
        if (tries.every(({ done }) => done)) return finish(() => reject(new Disconnected()));
        const next = tries.find(({ started }) => !started);
        if (next && !signing) launch(next);
      };
      const sign = () => {
        if (over || signing || line) return;
        const next = ready.shift();
        if (!next) return;
        signing = true;
        this.signIn(next.opened, address, generation, void 0, () => {
          line = next.from;
          closeOthers(line);
        }).then((active) => {
          this.cameByRelay = next.from.relay;
          this.stalled = void 0;
          finish(() => resolve(active), next.from);
        }, (error) => {
          signing = false;
          failed(next.from, error);
          sign();
        });
      };
      const directNearly = () => tries.some(({ url, relay, socket, done }) => !relay && socket && !done && url !== this.stalled);
      const letDirectGo = (ms) => new Promise((done) => {
        const check = () => {
          if (!over && directNearly()) return;
          clearTimeout(timer);
          wakes.delete(check);
          done();
        };
        const timer = setTimeout(() => {
          wakes.delete(check);
          done();
        }, ms);
        wakes.add(check);
        check();
      });
      const launch = (attempt) => {
        if (over || line || attempt.started) return;
        attempt.started = true;
        clearTimeout(attempt.timer);
        const budget = attempt.relay ? this.timeout : this.options.directTimeoutMs ?? this.timeout;
        this.reach(attempt.url, attempt.relay, address, budget, attempt.going.signal, () => {
          attempt.socket = true;
        }).then(async (opened) => {
          if (attempt.relay && directNearly()) await letDirectGo(DIRECT_GRACE);
          if (over || line) return;
          ready.push({ opened, from: attempt });
          sign();
        }).catch((error) => {
          if (!over && !line) failed(attempt, error);
        });
      };
      const due = (attempt, held = 0) => {
        if (over || line || attempt.started) return;
        if (held < DIRECT_GRACE && (signing || attempt.relay && directNearly())) {
          attempt.timer = setTimeout(() => due(attempt, held + ROUTE_STAGGER), ROUTE_STAGGER);
        } else launch(attempt);
      };
      if (generation !== this.generation) return abandon();
      if (!tries.length) return finish(() => reject(new Disconnected()));
      const relayWait = this.cameByRelay || tries.every(({ url, relay }) => relay || url === this.stalled) ? 0 : RELAY_HEAD_START;
      tries.forEach((attempt, index) => {
        const wait = attempt.url === this.stalled && tries.length > 1 ? this.timeout : attempt.relay ? relayWait : index * ROUTE_STAGGER;
        if (!wait) launch(attempt);
        else attempt.timer = setTimeout(() => due(attempt), wait);
      });
    });
  }
  /** Opens one route and proves the OS on it. `stop` closes it at any point, a socket still being opened included;
   *  `socket` hears that it is open. */
  async reach(url, relay, address, budget, stop, socket, psk) {
    const { identity, connect } = this.options;
    const expires = Date.now() + budget;
    const remaining = () => Math.max(0, expires - Date.now());
    const opening = new AbortController();
    const cancel = () => opening.abort();
    stop.addEventListener("abort", cancel);
    if (stop.aborted) cancel();
    const connection = Promise.resolve().then(() => {
      if (opening.signal.aborted) throw new Disconnected();
      return connect ? connect(url, opening.signal) : openWebSocket(url, void 0, remaining(), opening.signal);
    });
    let transport;
    try {
      transport = await deadline(connection, remaining(), cancel);
    } catch (error) {
      void connection.then((port) => port.close(), () => {
      });
      throw error;
    } finally {
      stop.removeEventListener("abort", cancel);
    }
    const dispose = () => transport.close();
    stop.addEventListener("abort", dispose);
    if (stop.aborted) {
      dispose();
      throw new Disconnected();
    }
    socket?.();
    if (relay && address.relayId) {
      await deadline(admitRelayDevice(transport, address.relayId, address.relayPass), remaining(), dispose);
    }
    const session = await deadline(initiate(transport, { osId: address.osId, responder: unhex(address.osKey, 32), identity, random: this.random, psk }), remaining(), dispose);
    let receivedAt = performance.now();
    const openFrame = session.open.bind(session);
    session.open = (frame) => {
      const bytes = openFrame(frame);
      receivedAt = performance.now();
      return bytes;
    };
    return { url, relay, transport, pipe: sealed(transport, session), check: session.check, receivedAt: () => receivedAt, remaining };
  }
  /** Signs this phone in on a route whose OS is proven. Its boot, and any reads asked for early, go out right behind
   *  the sign-in: the OS takes them in order, so a far line answers them all in one trip instead of three. */
  async signIn({ url, relay, transport, pipe, check, receivedAt, remaining }, address, generation, pairing2, letIn) {
    const dispose = () => pipe.close();
    const active = {
      pipe,
      lastReceivedAt: receivedAt,
      requests: /* @__PURE__ */ new Map(),
      transfers: /* @__PURE__ */ new Map(),
      transferFrames: 0,
      transferWaiters: /* @__PURE__ */ new Set(),
      openedAt: Date.now(),
      uploadWindow: { size: 1, inFlight: 0, measuredAt: 0, offsetRtt: 0 },
      downloadWindow: { size: 1, inFlight: 0, measuredAt: 0 },
      relayTransferAt: relay ? 0 : void 0
    };
    try {
      if (generation !== this.generation) throw new Disconnected();
      pipe.send(paddedAuth(pairing2 ? { t: "pair", code: pairing2.code, deviceName: pairing2.deviceName, platform: pairing2.platform, deviceKey: hex(this.options.identity.publicKey) } : { t: "confirm" }));
      const booting = !pairing2 && this.bootedWith ? this.sendRequest(active, "boot", this.bootedWith) : void 0;
      booting?.catch(() => {
      });
      if (booting) this.sendEarly(active);
      let result = await deadline(pipe.receive(), remaining(), dispose);
      let checked = false;
      if (pairing2 && result.t === "approval") {
        if (result.check !== check) throw new Error("Invalid pairing check");
        checked = true;
        try {
          pairing2.onApproval?.(check);
        } catch {
        }
        result = await deadline(pipe.receive(), 12e4, dispose);
      }
      if (result.t === "refused") {
        const error = new LineFailure(result.error);
        if (generation === this.generation && error.detail.kind === "removed") {
          this.abandon = void 0;
          this.removed(error);
          this.notify("removed", { say: error.detail.say });
        }
        throw error;
      }
      if (pairing2 && !checked) throw new Error("Invalid session");
      if (result.t !== (pairing2 ? "paired" : "ready") || typeof result.deviceId !== "string" || address.deviceId !== void 0 && result.deviceId !== address.deviceId) throw new Error("Invalid session");
      if (generation !== this.generation) throw new Disconnected();
      if (result.relayPass) unhex(result.relayPass, 32).fill(0);
      this.active = active;
      this.options.chosen?.(transport, url);
      letIn?.();
      void this.read(active);
      if (booting) {
        try {
          active.boot = await booting;
        } catch (error) {
          if (!(error instanceof LineFailure) || error.detail.kind !== "update-app" && error.detail.kind !== "update-os") throw error;
          active.refused = error;
        }
      }
      if (generation !== this.generation) throw new Disconnected();
      this.info = { ...address, deviceId: result.deviceId, ...result.relayPass ? { relayPass: result.relayPass } : {} };
      return active;
    } catch (error) {
      pipe.close();
      const disconnected = new Disconnected();
      for (const pending of active.requests.values()) pending.reject(disconnected);
      throw error;
    }
  }
  sendEarly(active) {
    for (const { method, params, resolve, reject } of this.early.splice(0)) {
      this.sendRequest(active, method, params).then(resolve, reject);
    }
  }
  async read(active) {
    try {
      for (; ; ) {
        const packet = await active.pipe.receive(true);
        if (this.active !== active) break;
        if (packet.t === "res") {
          active.requests.get(packet.id)?.resolve(packet);
        } else if (packet.t === "ev") {
          if (packet.e === "removed") {
            const say = packet.p.say;
            this.removed(failure("removed", say));
          }
          this.notify(packet.e, packet.p);
        } else if (packet.t === "pong") {
          active.pong?.resolve();
        } else if (packet.t === "reply") {
          const { talk, message, revision } = packet;
          this.notify(message.state === "writing" ? "talk.writing" : "talk.done", { talk, message });
          active.pipe.send({ t: "seen", message: message.id, revision });
        } else if (packet.t === "ack" || packet.t === "chunk" || packet.t === "end" || packet.t === "transfer-error") {
          const pending = active.transfers.get(packet.id);
          if (!pending) throw new Error("Unexpected transfer packet");
          pending.resolve(packet);
        } else {
          throw new Error("Unexpected packet");
        }
      }
    } catch {
    } finally {
      active.pipe.close();
      clearInterval(active.keepalive);
      const disconnected = new Disconnected();
      active.pong?.reject(disconnected);
      if (this.active === active) {
        this.active = void 0;
        this.retryConnection();
      }
      for (const pending of active.requests.values()) pending.reject(disconnected);
      for (const pending of active.transfers.values()) pending.reject(disconnected);
    }
  }
  notify(event, payload) {
    for (const listener of this.effect.get(event) ?? []) {
      try {
        listener(payload);
      } catch {
      }
    }
  }
  async request(method, params, signal) {
    if (method === "talks.say") {
      if (this.outbox) return this.queueAndWait(params);
      checkSay(params);
      if (!this.active) throw new Disconnected();
      return this.sendRequest(this.active, method, params);
    }
    const active = await cancellable(this.ensure(), signal);
    if (signal?.aborted) throw new Disconnected();
    const result = await this.sendRequest(active, method, params, void 0, signal);
    if (method === "boot" && this.active === active) {
      this.bootedWith = { ...params };
      this.sendEarly(active);
      this.kickOutbox();
    }
    return result;
  }
  /** The boot answer of the connection this phone is on, or is making (it went out with the sign-in). Each connection's
   *  own answer is handed out once; asked again, the OS is. */
  async booted(params) {
    const active = await this.ensure();
    const { boot: boot2, refused } = active;
    active.boot = void 0;
    active.refused = void 0;
    if (refused) throw refused;
    return boot2 ?? this.request("boot", params);
  }
  /** A read wanted as soon as the line is up. On an open line it goes now; before that it goes out right behind the
   *  next sign-in, in the same trip. If that sign-in fails it is refused, never kept for another. Reads only: what
   *  must go exactly once has `requestNow`. */
  requestEarly(method, params) {
    if (this.active && !this.connecting && this.bootedWith) return this.sendRequest(this.active, method, params);
    return new Promise((resolve, reject) => {
      this.early.push({ method, params, resolve, reject });
    });
  }
  /** Resolve once the message is stored locally. Delivery starts when the line is booted. */
  async enqueueTalk(command) {
    if (!this.outbox) throw failure("off", "This device keeps its own messages waiting to send.");
    checkSay(command);
    const scope = this.scope();
    if (!scope) throw failure("not-paired", "Pair this device with your OS first.");
    await this.outbox.append(scope, command);
    this.queuedVersion++;
    if (this.enabled && this.bootedWith) void this.ensure().then(() => this.kickOutbox(), (error) => {
      if (error instanceof Disconnected) this.retryConnection();
    });
  }
  scope() {
    return this.info && { osId: this.info.osId, deviceId: this.info.deviceId };
  }
  outboxId(scope, key) {
    return scope.osId + "/" + scope.deviceId + "/" + key;
  }
  async queueAndWait(command) {
    const scope = this.scope();
    if (!scope) throw failure("not-paired", "Pair this device with your OS first.");
    const id = this.outboxId(scope, command.key);
    const group = this.waiting.get(id) ?? /* @__PURE__ */ new Set();
    this.waiting.set(id, group);
    let listener;
    return new Promise((resolve, reject) => {
      listener = { resolve, reject };
      group.add(listener);
      void this.enqueueTalk(command).catch(reject);
    }).finally(() => {
      group.delete(listener);
      if (!group.size && this.waiting.get(id) === group) this.waiting.delete(id);
    });
  }
  retryConnection() {
    if (!this.enabled || this.active || !this.info || this.retry) return;
    const generation = this.generation;
    this.retry = setTimeout(() => {
      this.retry = void 0;
      if (generation !== this.generation || !this.enabled) return;
      void this.ensure().catch((error) => {
        if (error instanceof Disconnected && this.generation === generation) this.retryConnection();
      });
    }, jitter(this.backoff));
    this.backoff = Math.min(this.backoff * 2, 1e4);
  }
  watchConnection(active) {
    const interval = this.options.keepaliveMs ?? 4e4;
    active.keepalive = setInterval(() => {
      void this.probe(active).then(() => {
        if (this.active === active && Date.now() - active.openedAt >= 3e4) this.backoff = 250;
      }, () => {
      });
    }, interval);
  }
  /** Nothing is on its way either way: a ping is answered at once, or the line is gone. */
  quietLine(active) {
    return !active.transferFrames && !active.requests.size;
  }
  probe(active, quietMs) {
    const stopTimer = this.startReplyTimer(active, quietMs);
    if (active.probe) return active.probe.finally(stopTimer);
    const pong = new Promise((resolve, reject) => {
      active.pong = { resolve, reject };
      active.pipe.send({ t: "ping" });
    });
    active.probe = pong.finally(() => {
      stopTimer();
      active.pong = void 0;
      active.probe = void 0;
    });
    return active.probe;
  }
  kickOutbox() {
    const active = this.active;
    const scope = this.scope();
    const outbox = this.outbox;
    if (!outbox || !active || !scope || !this.bootedWith || this.flushing) return;
    this.flushing = active;
    let drained;
    void this.flushOutbox(active, scope, outbox).then((version) => {
      drained = version;
    }, (error) => this.rejectWaiters(error)).finally(() => {
      this.flushing = void 0;
      if (this.active !== active || drained !== void 0 && drained !== this.queuedVersion) this.kickOutbox();
    });
  }
  async flushOutbox(active, scope, outbox) {
    while (this.active === active) {
      const version = this.queuedVersion;
      const batch = await outbox.list(scope);
      for (const command of batch) {
        if (this.active !== active) return;
        let ack;
        let refusal;
        try {
          ack = await this.sendRequest(active, "talks.say", command);
        } catch (error) {
          if (error instanceof Disconnected) return;
          refusal = error;
        }
        await outbox.remove(scope, command.key);
        for (const listener of this.waiting.get(this.outboxId(scope, command.key)) ?? []) {
          if (ack) listener.resolve(ack);
          else listener.reject(refusal);
        }
      }
      if (version === this.queuedVersion) return version;
    }
  }
  /** Sends on the connection that is open and checked right now, decided at once: it never starts a connect and
   *  never joins a reconnect. With none open (or one being made), or when the connection would not take the frame
   *  (a socket already closing, a full line), it throws before anything is sent, so the caller can say "nothing was
   *  sent" and mean it. Once it returns, the frame was handed to the socket. For a request that must go once or not at
   *  all (`secrets.give`). */
  requestNow(method, params) {
    const active = this.active;
    if (!active || this.connecting) throw new Disconnected();
    let handed = false;
    const reply = this.sendRequest(active, method, params, () => {
      handed = true;
    });
    if (!handed) {
      reply.catch(() => {
      });
      throw new Disconnected();
    }
    return reply;
  }
  async sendRequest(active, method, params, handed, signal) {
    const id = hex(randomOf(this.random, 16));
    const request = { t: "req", id, m: method, p: params };
    const quiet = (this.options.slowRepliesMs ?? SLOW_REPLIES)[method];
    const response = await this.exchange(active, active.requests, request, method === "talks.say" ? 33 : 32, quiet, handed, signal);
    if (!response.ok) throw new LineFailure(response.error);
    return response.r;
  }
  async exchange(active, pending, packet, limit, quietMs, handed, signal) {
    if (pending.size >= limit || pending.has(packet.id)) throw failure("busy", "Try again in a moment.");
    const stopTimer = this.startReplyTimer(active, quietMs);
    const reply = new Promise((resolve, reject) => {
      pending.set(packet.id, { resolve, reject });
      active.pipe.send(packet);
      handed?.();
    });
    try {
      return await cancellable(reply, signal);
    } finally {
      stopTimer();
      pending.delete(packet.id);
    }
  }
  startReplyTimer(active, quietMs = this.timeout) {
    const started = performance.now();
    const ceiling = started + Math.max(REPLY_CEILING_MS, quietMs);
    const expires = () => Math.min(ceiling, Math.max(started, active.lastReceivedAt()) + quietMs);
    const expire = () => {
      const remaining = expires() - performance.now();
      if (remaining > 0) timer = setTimeout(expire, Math.ceil(remaining));
      else active.pipe.close();
    };
    let timer = setTimeout(expire, Math.ceil(expires() - started));
    return () => clearTimeout(timer);
  }
  currentWindowSize(window) {
    if (!window.inFlight && performance.now() - window.measuredAt > this.timeout) window.size = 1;
    return window.size;
  }
  /**
   * Moves one transfer's packets through a sliding window. The next packet is sealed as soon as a slot frees (one
   * reply in, one packet out), never a whole batch at a time. Each transfer ID gets its replies in FIFO order, and they
   * are handed to `consume` one at a time, in order. The window also limits read-ahead: no more than the window is
   * sent and not yet consumed, so a slow `consume` (a slow writer) holds the sender back, and `next` (a file being
   * read) is only asked for a packet once there is a slot to send it in. The connection also caps the total work sent
   * to the host, including when several files are moving at once.
   * Before this returns or throws, every packet sent has its reply or the connection is gone, so a later transfer with
   * the same ID can never be handed this one's replies.
   */
  async pipeline(active, id, kind, next, consume, options) {
    const window = kind === "chunk" ? active.uploadWindow : kind === "pull" ? active.downloadWindow : void 0;
    const sampleOffset = kind === "offset" && active.transferFrames === 0;
    const budget = Math.min(TRANSFER_AIRTIME_MS, this.timeout / 3);
    const sent = [];
    const awaiting = [];
    let stopped = false, exhausted = false, failure2;
    let lastAckAt;
    let wakeConsumer;
    const wakeSenders = () => {
      for (const wake of active.transferWaiters) wake();
      active.transferWaiters.clear();
    };
    const nudgeConsumer = () => {
      const wake = wakeConsumer;
      wakeConsumer = void 0;
      wake?.();
    };
    const reserve = () => {
      active.transferFrames++;
      if (window) window.inFlight++;
    };
    const unreserve = () => {
      active.transferFrames--;
      if (window) window.inFlight--;
      wakeSenders();
    };
    const arrive = (slot, reply) => {
      slot.stopTimer();
      if (!slot.arrived) {
        slot.arrived = true;
        unreserve();
      }
      slot.settle(reply);
    };
    active.transfers.set(id, {
      resolve: (packet) => {
        const slot = awaiting.shift();
        if (!slot) throw new Error("Unexpected transfer packet");
        const now = performance.now();
        if (packet.t === "ack" && isFullChunk(slot.packet)) {
          const upload = active.uploadWindow;
          const queued = lastAckAt !== void 0 && slot.sentAt < lastAckAt;
          const airtime = queued ? now - lastAckAt : now - slot.sentAt - upload.offsetRtt;
          upload.size = Math.min(TRANSFER_WINDOW, Math.max(1, Math.ceil(budget / Math.max(1, airtime))));
          upload.measuredAt = now;
          lastAckAt = now;
        }
        if (sampleOffset && packet.t === "ack") active.uploadWindow.offsetRtt = now - slot.sentAt;
        if (kind === "pull" && isFullChunk(packet)) {
          const download = active.downloadWindow;
          const perChunk = (now - slot.sentAt) / slot.ahead;
          download.size = Math.min(TRANSFER_WINDOW, Math.max(1, Math.ceil(budget / Math.max(1, perChunk))));
          download.measuredAt = now;
        }
        arrive(slot, packet);
      },
      reject: () => {
        for (const slot of awaiting.splice(0)) arrive(slot);
      }
    });
    const canSend = () => {
      const size = window ? this.currentWindowSize(window) : 1;
      return active.transferFrames < TRANSFER_WINDOW && (!window || window.inFlight < size) && sent.length < size;
    };
    const sender = async () => {
      while (!stopped) {
        while (!stopped && this.active === active && !canSend()) {
          await new Promise((resolve) => active.transferWaiters.add(resolve));
        }
        if (stopped) return;
        if (this.active !== active) throw new Disconnected();
        reserve();
        let packet;
        try {
          packet = await next();
          if (packet && (packet.t === "chunk" || packet.t === "pull")) {
            await Promise.resolve();
            if (active.relayTransferAt !== void 0) {
              const now = performance.now();
              const at = Math.max(active.relayTransferAt, now - (TRANSFER_WINDOW - 1) * RELAY_TRANSFER_INTERVAL);
              active.relayTransferAt = at + RELAY_TRANSFER_INTERVAL;
              if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
            }
          }
        } catch (error) {
          unreserve();
          throw error;
        }
        if (options?.expired?.() || options?.signal?.aborted) stopped = true;
        if (!packet || stopped || this.active !== active) {
          unreserve();
          if (!packet) {
            exhausted = true;
            nudgeConsumer();
            return;
          }
          if (stopped) return;
          throw new Disconnected();
        }
        let settle;
        const reply = new Promise((resolve) => {
          settle = resolve;
        });
        const slot = {
          packet,
          sentAt: performance.now(),
          ahead: window ? window.inFlight : 1,
          arrived: false,
          reply,
          settle,
          stopTimer: this.startReplyTimer(active)
        };
        try {
          active.pipe.send(packet);
        } catch {
          slot.stopTimer();
          unreserve();
          active.pipe.close();
          throw new Disconnected();
        }
        sent.push(slot);
        awaiting.push(slot);
        nudgeConsumer();
      }
    };
    const consumer = async () => {
      for (; ; ) {
        while (!sent.length) {
          if (exhausted || stopped) return;
          await new Promise((resolve) => {
            wakeConsumer = resolve;
          });
        }
        const slot = sent[0];
        const reply = await slot.reply;
        if (!reply) throw new Disconnected();
        if (!stopped) {
          try {
            await consume(reply, slot.packet);
          } catch (error) {
            throw new TransferConsumerFailure(error);
          }
        }
        sent.shift();
        wakeSenders();
      }
    };
    const stop = (error) => {
      failure2 ??= error;
      stopped = true;
      wakeSenders();
      nudgeConsumer();
    };
    const cancel = () => stop(new Error("The download was stopped."));
    options?.signal?.addEventListener("abort", cancel, { once: true });
    if (options?.signal?.aborted) cancel();
    const sending = sender().catch(stop);
    try {
      await consumer();
    } catch (error) {
      stop(error);
    } finally {
      stopped = true;
      wakeSenders();
      await sending;
      for (const slot of sent) await slot.reply;
      active.transfers.delete(id);
      options?.signal?.removeEventListener("abort", cancel);
    }
    if (failure2 !== void 0) throw failure2;
  }
  /** One status packet (`offset`, `finish`) and its reply. */
  async exchangeTransfer(active, packet, consume) {
    let left = packet;
    await this.pipeline(active, packet.id, packet.t, () => {
      const next = left;
      left = void 0;
      return next;
    }, consume);
  }
  async retryTransfer(generation, run, progress, options) {
    let failures = 0, retry = false, checkpoint = progress?.();
    while (generation === this.generation) {
      let active;
      try {
        if (options?.signal?.aborted || options?.expired?.()) throw failure("failed", "The download was stopped.");
        active = await cancellable(this.ensure(), options?.signal);
        if (options?.signal?.aborted || options?.expired?.()) throw failure("failed", "The download was stopped.");
        if (generation !== this.generation) throw new Disconnected();
        return await run(active, retry);
      } catch (error) {
        if (error instanceof TransferConsumerFailure) throw error.cause;
        if (options?.signal?.aborted || options?.expired?.() || !(error instanceof Disconnected) || generation !== this.generation) throw error;
        const position = progress?.();
        if (position !== checkpoint) {
          checkpoint = position;
          failures = 0;
        }
        if (failures >= 2) throw error;
        if (active && this.active === active) active.pipe.close();
        await new Promise((resolve) => setTimeout(resolve, jitter(150 * 2 ** failures)));
        failures++;
        retry = true;
      }
    }
    throw new Disconnected();
  }
  async uploadStatus(active, t, id) {
    let status;
    await this.exchangeTransfer(active, { t, id }, (reply) => {
      status = checkedAck(reply);
    });
    return status;
  }
  async withTransfer(id, run) {
    unhex(id, 16);
    if (this.transferLocks.has(id)) throw failure("busy", "This file is already moving.");
    if (this.transferLocks.size >= 32) throw failure("busy", "Try again in a moment.");
    this.transferLocks.add(id);
    try {
      return await run(this.generation);
    } finally {
      this.transferLocks.delete(id);
    }
  }
  async upload(id, data, options = {}) {
    return this.withTransfer(id, async (generation) => {
      const start = options.startSequence ?? 0, rewind = options.rewind;
      let seq = start;
      if (!validSequence(seq)) throw new Error("Invalid chunk sequence");
      let status = await this.retryTransfer(generation, (active) => this.uploadStatus(active, "offset", id));
      if (status.next < seq && !rewind) throw failure("failed", "This file is missing a piece.");
      let confirmedBytes = 0, maxAckedSeq = status.next;
      const progress = (bytes) => {
        confirmedBytes += bytes.length;
        options.onProgress?.(confirmedBytes);
      };
      async function* pieces(parts) {
        for await (const part of parts) {
          for (let offset = 0; offset < part.length; offset += CHUNK_SIZE) {
            if (seq > LAST_SEQUENCE) throw failure("too-big", "This file is too big.");
            yield { seq: seq++, bytes: part.subarray(offset, offset + CHUNK_SIZE) };
          }
        }
      }
      let source = pieces(data instanceof Uint8Array ? [data] : data);
      const unacked = [];
      let resend = [];
      const reopen = async (at) => {
        await source.return(void 0).catch(() => {
        });
        status = at;
        unacked.length = 0;
        resend = [];
        seq = at.next;
        confirmedBytes = (at.next - start) * CHUNK_SIZE;
        source = pieces(rewind(at.next));
      };
      if (status.next < seq) await reopen(status);
      const next = async () => {
        const again = resend.shift();
        if (again) return again;
        for (; ; ) {
          const piece = await source.next();
          if (piece.done) return void 0;
          if (piece.value.seq < status.next) {
            progress(piece.value.bytes);
            continue;
          }
          if (status.done) throw failure("failed", "This file was already sent.");
          const chunk = { t: "chunk", id, seq: piece.value.seq, bytes: new Uint8Array(piece.value.bytes) };
          unacked.push(chunk);
          return chunk;
        }
      };
      try {
        await this.retryTransfer(generation, async (active, retry) => {
          if (retry) {
            resend = [];
            const saved = await this.uploadStatus(active, "offset", id);
            const first = unacked.length ? unacked[0].seq : seq;
            if (!saved.done && saved.next < first && rewind) {
              await reopen(saved);
            } else {
              if (saved.done || saved.next < first || saved.next > first + unacked.length) {
                throw failure("failed", "This file is out of order. Try again.");
              }
              while (unacked.length && unacked[0].seq < saved.next) {
                const done = unacked.shift();
                maxAckedSeq = Math.max(maxAckedSeq, done.seq + 1);
                try {
                  progress(done.bytes);
                } catch (error) {
                  throw new TransferConsumerFailure(error);
                }
              }
              resend = [...unacked];
            }
          }
          await this.pipeline(active, id, "chunk", next, (reply, request) => {
            const ack = checkedAck(reply);
            const chunk = unacked[0];
            if (!chunk || chunk !== request || ack.done || ack.next !== chunk.seq + 1) throw new Error("Invalid chunk acknowledgment");
            unacked.shift();
            maxAckedSeq = Math.max(maxAckedSeq, chunk.seq + 1);
            progress(chunk.bytes);
          });
        }, () => maxAckedSeq);
      } finally {
        await source.return(void 0).catch(() => {
        });
      }
      if (options.final !== false) {
        if (seq < status.next) throw failure("failed", "This file is missing a piece.");
        const finish = await this.retryTransfer(generation, (active) => this.uploadStatus(active, "finish", id));
        if (!finish.done || finish.next !== seq) throw new Error("Invalid file acknowledgment");
      }
      return Math.max(seq, status.next);
    });
  }
  async download(id, options) {
    return cancellable(this.withTransfer(id, async (generation) => {
      let seq = options?.startSequence ?? 0;
      if (!validSequence(seq)) throw new Error("Invalid chunk sequence");
      const chunks = [];
      let size = 0, done = false;
      while (!done) {
        await this.retryTransfer(generation, async (active) => {
          let ask = seq;
          const next = () => done || ask >= 4294967296 ? void 0 : { t: "pull", id, seq: ask++ };
          await this.pipeline(active, id, "pull", next, async (reply) => {
            if (done) return;
            if (reply.t === "transfer-error") throw new LineFailure(reply.error);
            if (reply.t === "end" && reply.seq === seq) {
              done = true;
              return;
            }
            if (reply.t !== "chunk" || reply.seq !== seq) throw new Error("Invalid file sequence");
            if (options) await options.write(reply.bytes, seq);
            else {
              size += reply.bytes.length;
              if (size > 64 * 1024 * 1024) throw failure("too-big", "This file is too big to open here.");
              chunks.push(reply.bytes);
            }
            seq++;
          }, options).catch((error) => {
            if (!done || !(error instanceof Disconnected)) throw error;
          });
        }, () => seq, options);
      }
      if (!options) return join(...chunks);
    }), options?.signal);
  }
};
function isFullChunk(packet) {
  return packet.t === "chunk" && packet.bytes.length === CHUNK_SIZE;
}
function checkedAck(reply) {
  if (reply.t === "transfer-error") throw new LineFailure(reply.error);
  if (reply.t !== "ack" || !validSequence(reply.next) || typeof reply.done !== "boolean") {
    throw new Error("Invalid file acknowledgment");
  }
  return reply;
}
function fitsSay(command) {
  return utf8(JSON.stringify(command)).length <= MAX_JSON - 256;
}
function checkSay(command) {
  if (!isSay(command)) throw failure("failed", "This message couldn\u2019t be sent.");
  if (!fitsSay(command)) throw failure("too-big", "This message is too large.");
}
function jitter(ms) {
  return Math.round(ms * (0.8 + Math.random() * 0.4));
}

// packages/line-protocol/src/push-seal.ts
var KEY_TAG_PREFIX = utf8("bw-push-id\0");

// home/deploy/pair-phone.ts
var words = process.argv[2] ?? "Say hello in one short line.";
var pairing = JSON.parse(readFileSync(0, "utf8"));
var client = new LineClient({ identity: softwareIdentity(randomBytes4(32)), random: randomBytes4, timeoutMs: 15e3 });
var boot = { platform: "ios", protocol: 0, app: "install-check" };
var end = Date.now() + 12e4;
try {
  const info = await client.pair(pairing, "Install check", "ios", (check) => console.log("check " + check));
  await client.connect(info, boot);
  const { agents, has } = await client.request("boot", boot);
  console.log("paired; agents: " + agents.map((a) => a.name).join(", ") + "; can: " + has.length);
  const { talk } = await client.request("talks.new", { agent: agents[0].id });
  await client.request("talks.say", { talk: talk.id, text: words, key: randomBytes4(12).toString("hex") });
  for (; ; ) {
    const { messages } = await client.request("talks.open", { talk: talk.id });
    const reply = messages.findLast((m) => m.from !== "you" && "text" in m && m.text && !("live" in m && m.live));
    if (reply && "text" in reply) {
      console.log("reply " + reply.text);
      break;
    }
    if (Date.now() > end) throw new Error("no reply in two minutes");
    await new Promise((ok) => setTimeout(ok, 1e3));
  }
} catch (error) {
  console.log("failed: " + (error instanceof Error ? error.message : "unknown"));
  process.exitCode = 1;
} finally {
  client.close();
}
