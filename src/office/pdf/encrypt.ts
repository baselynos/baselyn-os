// The Standard security handler at its strongest, written here (gap list #6, Codex's review of it): AES-256, revision 6
// (ISO 32000-2 §7.6.4), worked from the spec with WebCrypto (in the PDF worker and in Node alike), nothing of another
// library's. The fork's own encryption left strings nested inside arrays inside direct dictionaries (a page label's
// prefix) as they were, which readers then decrypt into garbage while the words sit in the file in plain; here every
// string in every object is encrypted, wherever it sits, and every stream, with the file key (Algorithm 1.A: AESV3, a
// random 16-byte IV before each), but for the encryption dictionary itself and the trailer's /ID (§7.6.1).
//  - Algorithm 2.B: the hash a password is turned into (SHA-256, then rounds of AES-128-CBC and SHA-256/384/512).
//  - Algorithm 8: /U and /UE from the open password; Algorithm 9: /O and /OE from the permissions password, with /U;
//    Algorithm 10: /Perms, the /P value encrypted with the file key.
//  - Algorithm 2.A: a password checked and the file key got back, which decrypt() uses to read a file back.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFContext, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";

const N = (s: string) => PDFName.of(s);
/** WebCrypto's subtle, there only in a secure context (gate review: on the OS's plain http address it isn't; the
 *  dialog says so before anything is attempted, and this says so for any other way in). */
const subtle = () => { const s = globalThis.crypto?.subtle; if (!s) throw Object.assign(new Error("Password protection needs the OS's secure (https) address: on a plain http page the browser won't encrypt. Nothing was saved."), { code: 400 }); return s; };
const rand = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const cat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let k = 0; for (const p of parts) { out.set(p, k); k += p.length; } return out; };
const ZERO_IV = new Uint8Array(16);
/** AES-CBC with no padding on whole blocks: WebCrypto always pads, and the blocks before the padding block are the
 *  unpadded cipher's own. */
async function cbcNoPad(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await subtle().importKey("raw", key as BufferSource, { name: "AES-CBC" }, false, ["encrypt"]);
  return new Uint8Array(await subtle().encrypt({ name: "AES-CBC", iv: iv as BufferSource }, k, data as BufferSource)).subarray(0, data.length);
}
/** AES-CBC decryption with no padding (the last block's padding put on first, so WebCrypto takes it back off). */
async function cbcDecryptNoPad(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await subtle().importKey("raw", key as BufferSource, { name: "AES-CBC" }, false, ["encrypt", "decrypt"]);
  const last = data.subarray(data.length - 16), pad = await cbcNoPad(key, last, new Uint8Array(16).fill(16)); // (a full block of padding after the data, as it would have been written)
  return new Uint8Array(await subtle().decrypt({ name: "AES-CBC", iv: iv as BufferSource }, k, cat(data, pad) as BufferSource));
}
const sha = async (alg: "SHA-256" | "SHA-384" | "SHA-512", data: Uint8Array) => new Uint8Array(await subtle().digest(alg, data as BufferSource));

/** Algorithm 2.B (ISO 32000-2 §7.6.4.3.4): a password's hash with a salt and, for the permissions password, /U. */
export async function hash2B(password: Uint8Array, salt: Uint8Array, udata: Uint8Array): Promise<Uint8Array> {
  let k = await sha("SHA-256", cat(password, salt, udata));
  for (let round = 0; ; round++) {
    const block = cat(password, k, udata), k1 = new Uint8Array(block.length * 64);
    for (let i = 0; i < 64; i++) k1.set(block, i * block.length);
    const e = await cbcNoPad(k.subarray(0, 16), k.subarray(16, 32), k1);
    let mod = 0; for (let i = 0; i < 16; i++) mod = (mod * 256 + e[i]) % 3; // (the first 16 bytes as one big-endian number, mod 3)
    k = await sha(mod === 0 ? "SHA-256" : mod === 1 ? "SHA-384" : "SHA-512", e);
    if (round >= 63 && e[e.length - 1] <= round + 1 - 32) break; // (64 rounds at least, then until the last byte of E is at most the round number less 32)
  }
  return k.subarray(0, 32);
}

export type Encryption = { key: Uint8Array; dict: { O: Uint8Array; U: Uint8Array; OE: Uint8Array; UE: Uint8Array; Perms: Uint8Array; P: number } };
/** Algorithms 8, 9 and 10: a new file key, and the encryption dictionary's values for these passwords (each already
 *  prepared: SASLprep, UTF-8, 127 bytes at most) and this /P. */
export async function makeEncryption(user: Uint8Array, owner: Uint8Array, P: number, encryptMetadata = true): Promise<Encryption> {
  const key = rand(32), uv = rand(8), uk = rand(8), ov = rand(8), ok = rand(8);
  const U = cat(await hash2B(user, uv, new Uint8Array(0)), uv, uk), UE = await cbcNoPad(await hash2B(user, uk, new Uint8Array(0)), ZERO_IV, key);
  const O = cat(await hash2B(owner, ov, U), ov, ok), OE = await cbcNoPad(await hash2B(owner, ok, U), ZERO_IV, key);
  const perms = new Uint8Array(16); new DataView(perms.buffer).setInt32(0, P, true); perms.fill(0xff, 4, 8);
  perms[8] = encryptMetadata ? 0x54 : 0x46; perms.set([0x61, 0x64, 0x62], 9); perms.set(rand(4), 12);
  return { key, dict: { O, U, OE, UE, Perms: await cbcNoPad(key, ZERO_IV, perms), P } };
}
/** Algorithm 2.A: the file key from a password (the open one, else the permissions one), or null when neither fits. */
export async function fileKey(password: Uint8Array, d: { O: Uint8Array; U: Uint8Array; OE: Uint8Array; UE: Uint8Array }): Promise<Uint8Array | null> {
  const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
  if (same(await hash2B(password, d.O.subarray(32, 40), d.U.subarray(0, 48)), d.O.subarray(0, 32))) return cbcDecryptNoPad(await hash2B(password, d.O.subarray(40, 48), d.U.subarray(0, 48)), ZERO_IV, d.OE);
  if (same(await hash2B(password, d.U.subarray(32, 40), new Uint8Array(0)), d.U.subarray(0, 32))) return cbcDecryptNoPad(await hash2B(password, d.U.subarray(40, 48), new Uint8Array(0)), ZERO_IV, d.UE);
  return null;
}
/** Algorithm 1.A: a string's or a stream's bytes encrypted with the file key (AES-256-CBC, PKCS#7 padding, a random IV
 *  written before it). */
export async function encryptBytes(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const iv = rand(16), k = await subtle().importKey("raw", key as BufferSource, { name: "AES-CBC" }, false, ["encrypt"]);
  return cat(iv, new Uint8Array(await subtle().encrypt({ name: "AES-CBC", iv: iv as BufferSource }, k, data as BufferSource)));
}
/** …and decrypted (an empty string's 16 bytes of IV and nothing else read as empty, as readers do). */
export async function decryptBytes(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (data.length < 32 || data.length % 16) return data.length === 16 ? new Uint8Array(0) : data;
  const k = await subtle().importKey("raw", key as BufferSource, { name: "AES-CBC" }, false, ["decrypt"]);
  return new Uint8Array(await subtle().decrypt({ name: "AES-CBC", iv: data.subarray(0, 16) as BufferSource }, k, data.subarray(16) as BufferSource));
}

const isStr = (o: unknown): o is PDFString | PDFHexString => o instanceof PDFString || o instanceof PDFHexString;
/** Every string in an object, wherever it sits (a dictionary's values, an array's items, at any depth, a stream's
 *  dictionary too), changed by `f`; each container once. */
async function eachString(o: PDFObject, f: (s: PDFString | PDFHexString) => Promise<PDFObject>, seen: Set<object>) {
  const d = o instanceof PDFStream ? o.dict : o;
  if (seen.has(d)) return;
  seen.add(d);
  if (d instanceof PDFDict) for (const [k, v] of d.entries()) { if (isStr(v)) d.set(k, await f(v)); else if (v instanceof PDFDict || v instanceof PDFArray) await eachString(v, f, seen); }
  else if (d instanceof PDFArray) for (let i = 0; i < d.size(); i++) { const v = d.get(i); if (isStr(v)) d.set(i, await f(v)); else if (v instanceof PDFDict || v instanceof PDFArray) await eachString(v, f, seen); }
}
const hex = (b: Uint8Array) => PDFHexString.of(Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""));
/** The document encrypted in place: every string of every indirect object and every stream's bytes with the file key,
 *  then the encryption dictionary added (not encrypted) and named from the trailer, with an /ID. Object and
 *  cross-reference streams are dropped first (the file is written with a classic cross-reference table, which is
 *  never encrypted). The document's own strings must be what it holds (loaded from bytes: every stream raw). */
export async function encryptDocument(doc: PDFDocument, e: Encryption, encryptMetadata = true) {
  const ctx: PDFContext = doc.context, seen = new Set<object>(), enc = (s: PDFString | PDFHexString) => encryptBytes(e.key, s.asBytes()).then(hex);
  for (const [ref, o] of [...ctx.enumerateIndirectObjects()]) {
    if (o instanceof PDFStream && (o.dict.get(N("Type")) === N("ObjStm") || o.dict.get(N("Type")) === N("XRef"))) { ctx.delete(ref); continue; }
    await eachString(o, enc, seen);
    if (o instanceof PDFStream) {
      if (!encryptMetadata && o.dict.get(N("Type")) === N("Metadata")) continue;
      if (!(o instanceof PDFRawStream)) throw new Error("A stream the encryption can't read (not one loaded from the file).");
      const body = await encryptBytes(e.key, o.contents);
      o.dict.set(N("Length"), PDFNumber.of(body.length));
      ctx.assign(ref, PDFRawStream.of(o.dict, body));
    }
  }
  const d = e.dict;
  const dict = ctx.obj({
    Filter: "Standard", V: 5, R: 6, Length: 256, P: d.P,
    CF: { StdCF: { AuthEvent: "DocOpen", CFM: "AESV3", Length: 32 } }, StmF: "StdCF", StrF: "StdCF",
    O: hex(d.O), U: hex(d.U), OE: hex(d.OE), UE: hex(d.UE), Perms: hex(d.Perms),
    ...(encryptMetadata ? {} : { EncryptMetadata: false }),
  });
  ctx.trailerInfo.Encrypt = ctx.register(dict);
  const id = hex(rand(16));
  ctx.trailerInfo.ID = ctx.obj([id, id]);
}
/** Every string and stream of a file encrypted by encryptDocument, read back with `password` (Algorithm 2.A, then
 *  1.A), by object: what the file holds, decrypted, to be compared with what was written. Null when the password
 *  doesn't fit. */
export async function readEncrypted(doc: PDFDocument, password: Uint8Array): Promise<Map<string, { strings: Uint8Array[]; stream: Uint8Array | null; bad?: boolean }> | null> {
  const ctx = doc.context, encRef = ctx.trailerInfo.Encrypt, ed = encRef instanceof PDFRef ? ctx.lookup(encRef) : encRef;
  if (!(ed instanceof PDFDict)) return null;
  const bytes = (k: string) => { const v = ed.lookup(N(k)); return isStr(v) ? v.asBytes() : new Uint8Array(0); };
  const key = await fileKey(password, { O: bytes("O"), U: bytes("U"), OE: bytes("OE"), UE: bytes("UE") });
  if (!key) return null;
  const out = new Map<string, { strings: Uint8Array[]; stream: Uint8Array | null; bad?: boolean }>();
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    if (ref === encRef || o === ed) continue;
    const strings: Uint8Array[] = [];
    let bad = false; // (something that doesn't decrypt at all: never what was written)
    const open = (b: Uint8Array) => decryptBytes(key, b).catch(() => { bad = true; return b; });
    await eachString(o, async (s) => { strings.push(await open(s.asBytes())); return s; }, new Set());
    out.set(ref.toString(), { strings, stream: o instanceof PDFRawStream ? await open(o.contents) : null, ...(bad ? { bad } : {}) });
  }
  return out;
}
/** What an object holds, the same way readEncrypted reads it, from a file that isn't encrypted. */
export async function readPlain(doc: PDFDocument): Promise<Map<string, { strings: Uint8Array[]; stream: Uint8Array | null }>> {
  const out = new Map<string, { strings: Uint8Array[]; stream: Uint8Array | null }>();
  for (const [ref, o] of doc.context.enumerateIndirectObjects()) {
    if (o instanceof PDFStream && (o.dict.get(N("Type")) === N("ObjStm") || o.dict.get(N("Type")) === N("XRef"))) continue;
    const strings: Uint8Array[] = [];
    await eachString(o, async (s) => { strings.push(s.asBytes()); return s; }, new Set());
    out.set(ref.toString(), { strings, stream: o instanceof PDFRawStream ? o.contents : null });
  }
  return out;
}
