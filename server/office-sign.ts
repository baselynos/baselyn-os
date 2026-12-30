// Office → signing, the part that must not happen in a browser: the signature pictures the owner saves, his signing
// certificate, real digital signatures on PDFs, and checking the signatures a PDF carries. The PDF editor (src/office/)
// draws the visible block on the page; this file puts the cryptographic signature under it.
//   • The private key never leaves this machine: it is written mode 600 under data/office/cert/, no route returns it
//     (or a .p12, or its password), and it never goes into a log line or an error message.
//   • A signed PDF is always a NEW file (office.createBuffer: a unique name, the folder's own path checks).
//   • Signing writes a /Sig dictionary (Adobe.PPKLite, adbe.pkcs7.detached), a widget and the AcroForm with pdf-lib, then
//     hashes the byte ranges and splices a detached CMS (SHA-256, signing time) into /Contents. A PDF that already
//     carries a signature is only ever appended to (an incremental update); when that can't be done it is refused.
//     A signature placed on a form's own empty signature box goes into that box. What comes out is checked before it
//     is saved: the new signature must hold and cover the whole file, and every earlier one must read as it did.
//   • Who signs is a Signer (signPdfAs): this machine's key here, or a CAC on the owner's Mac (server/office-cac.ts),
//     through the same placeholder, CMS assembly and checks.
//   • Checking claims one thing: these bytes haven't changed since this certificate signed them. It never says who the
//     signer really is — no certificate authority is consulted — and the answer says so.
//   • Once the signature value exists, a time server (config office.timestampUrl, RFC 3161; server/office-timestamp.ts
//     carries the request) is asked to timestamp it, and the checked token goes in as the signature's
//     signature-time-stamp attribute (PAdES B-T). Only the SHA-256 of the signature value goes to the time server. When
//     it can't be reached or its answer doesn't check out, the PDF is signed without one and the result says so: the
//     time server never fails a signature.
// App data: data/office/signatures/{index.json,<id>.png} and data/office/cert/{cert.pem,key.pem,meta.json} (700 / 600).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import {
  X509Certificate, constants as CRYPTO, createHash, createPrivateKey, createVerify, generateKeyPairSync, randomBytes,
  sign as signWith, verify as verifyWith, type KeyObject,
} from "node:crypto";
import forge from "node-forge";
import { EncryptedPDFError, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import { DATA } from "./config.ts";
import * as files from "./files.ts";
import * as library from "./library.ts";
import * as office from "./office.ts";
import { NOTE, Refused, timestamp, timestampUrl, type Granted } from "./office-timestamp.ts";
import { OFFICE_MAX, cleanFileName, extOf, locIn, mb, parseLoc, signDate, stemOf, type OfficeMeta } from "../src/lib/office.ts";
import { nameBefore, nameEnd, nameTokens } from "../src/office/pdf/pdfsyntax.ts";
import { covers, fieldsOf, inheritedFf, permits, refusal, signedEnd, updateChanges, updateRefusal } from "../src/office/pdf/mdp.ts";
import { stdWidth } from "../src/office/pdf/content.ts";

const SIG_DIR = join(DATA, "office", "signatures"), SIG_INDEX = join(SIG_DIR, "index.json");
const CERT_DIR = join(DATA, "office", "cert"), CERT = join(CERT_DIR, "cert.pem"), KEY = join(CERT_DIR, "key.pem"), META = join(CERT_DIR, "meta.json");
const SIG_MAX = 1024 * 1024, SIG_COUNT = 20, P12_MAX = 200 * 1024, YEARS = 5;
const fail = (code: number, message: string, extra?: Record<string, unknown>) => Object.assign(new Error(message), { code, extra });
const tidy = (s: unknown, max: number) => (typeof s === "string" ? s : "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

// ── Private files: directories 700, files 600, written whole (tmp + rename) ──
function privateDir(dir: string) { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); }
function writePrivate(abs: string, data: string | Buffer) {
  const tmp = `${abs}.${randomBytes(4).toString("hex")}.tmp`;
  try { writeFileSync(tmp, data, { mode: 0o600, flag: "wx" }); chmodSync(tmp, 0o600); renameSync(tmp, abs); }
  catch { try { unlinkSync(tmp); } catch {} throw fail(500, "Couldn't save that on this machine."); }
}
async function readBody(req: IncomingMessage, max: number, over: string) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw fail(413, over); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function readJson(req: IncomingMessage, max: number, over: string): Promise<Record<string, unknown>> {
  const buf = await readBody(req, max, over);
  try { const j = JSON.parse(buf.toString("utf8") || "{}"); if (j && typeof j === "object" && !Array.isArray(j)) return j; } catch {}
  throw fail(400, "That request couldn't be read.");
}

// ── Saved signature pictures (a signature or initials, drawn or uploaded in the PDF editor) ──
export type SigItem = { id: string; kind: "signature" | "initials"; name: string; width: number; height: number; createdAt: string };
const SIG_ID = /^[a-f0-9]{16}$/;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const sigPng = (id: string) => join(SIG_DIR, `${id}.png`);
function loadSigs(): SigItem[] {
  try { const j = JSON.parse(readFileSync(SIG_INDEX, "utf8")); return Array.isArray(j) ? j.filter((s) => s && typeof s.id === "string" && SIG_ID.test(s.id) && existsSync(sigPng(s.id))) : []; }
  catch { return []; }
}
const saveSigs = (rows: SigItem[]) => { privateDir(SIG_DIR); writePrivate(SIG_INDEX, JSON.stringify(rows, null, 1)); };
const full = () => fail(409, `You've saved ${SIG_COUNT} signatures, the most the OS keeps. Delete one to add another.`);
const noSig = () => fail(404, "That signature isn't saved here any more.");

export const signatures = () => ({ items: loadSigs() });
export function signatureFile(id: string) {
  if (!SIG_ID.test(id) || !loadSigs().some((s) => s.id === id)) throw noSig();
  return sigPng(id);
}
export async function addSignature(req: IncomingMessage, u: URL): Promise<SigItem> {
  const kind = u.searchParams.get("kind") ?? "signature";
  if (kind !== "signature" && kind !== "initials") throw fail(400, "A saved signature is either a signature or initials.");
  if (loadSigs().length >= SIG_COUNT) throw full();
  const buf = await readBody(req, SIG_MAX, "That picture is over 1 MB, the most the OS keeps for a signature.");
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG) || buf.toString("latin1", 12, 16) !== "IHDR") throw fail(400, "A signature has to be a PNG picture, so nothing was saved.");
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
  if (!width || !height || width > 8192 || height > 8192) throw fail(400, "That picture is too big to keep as a signature.");
  const rows = loadSigs();
  if (rows.length >= SIG_COUNT) throw full();
  const item: SigItem = { id: randomBytes(8).toString("hex"), kind, name: tidy(u.searchParams.get("name"), 60) || (kind === "initials" ? "Initials" : "Signature"), width, height, createdAt: new Date().toISOString() };
  privateDir(SIG_DIR);
  writePrivate(sigPng(item.id), buf);
  saveSigs([...rows, item]);
  return item;
}
export function removeSignature(id: string) {
  const rows = loadSigs();
  if (!SIG_ID.test(id) || !rows.some((s) => s.id === id)) throw noSig();
  saveSigs(rows.filter((s) => s.id !== id));
  try { unlinkSync(sigPng(id)); } catch {}
  return { ok: true };
}

// ── DER, read and written by hand: a signature is checked against the exact bytes that were signed, and a certificate
//    goes into a signature byte for byte as it was issued — nothing is re-encoded on the way through. ──
type Tlv = { tag: number; start: number; head: number; end: number; next: number }; // tag, where it starts, its contents [head, end), what follows
function tlv(b: Buffer, at: number, limit = b.length): Tlv {
  if (at + 2 > limit || (b[at] & 0x1f) === 0x1f) throw new Error("der");
  const tag = b[at];
  let len = b[at + 1], head = at + 2;
  if (len === 0x80) { // indefinite length (BER): its parts run up to an end-of-contents marker
    for (let p = head; ;) {
      if (p + 2 > limit) throw new Error("der");
      if (b[p] === 0 && b[p + 1] === 0) return { tag, start: at, head, end: p, next: p + 2 };
      p = tlv(b, p, limit).next;
    }
  }
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n > 4 || head + n > limit) throw new Error("der");
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[head + i];
    head += n;
  }
  if (head + len > limit) throw new Error("der");
  return { tag, start: at, head, end: head + len, next: head + len };
}
const kids = (b: Buffer, t: Tlv) => { const out: Tlv[] = []; for (let p = t.head; p < t.end;) { const k = tlv(b, p, t.end); out.push(k); p = k.next; } return out; };
const rawOf = (b: Buffer, t: Tlv) => b.subarray(t.start, t.next);
const bodyOf = (b: Buffer, t: Tlv) => b.subarray(t.head, t.end);
function oidOf(b: Buffer, t: Tlv) {
  const ids: number[] = [];
  let n = 0;
  for (const byte of bodyOf(b, t)) { n = n * 128 + (byte & 0x7f); if (!(byte & 0x80)) { ids.push(n); n = 0; } }
  if (t.tag !== 6 || !ids.length) throw new Error("der");
  const x = ids[0] < 40 ? 0 : ids[0] < 80 ? 1 : 2;
  return [x, ids[0] - 40 * x, ...ids.slice(1)].join(".");
}
const textOf = (b: Buffer, t: Tlv) => tidy(t.tag === 0x1e ? new TextDecoder("utf-16be").decode(bodyOf(b, t)) : bodyOf(b, t).toString(t.tag === 0x0c ? "utf8" : "latin1"), 200);
function timeOf(b: Buffer, t: Tlv): Date | null {
  const m = bodyOf(b, t).toString("latin1").match(t.tag === 0x17 ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/ : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?Z$/);
  if (!m || (t.tag !== 0x17 && t.tag !== 0x18)) return null;
  const y = t.tag === 0x17 ? Number(m[1]) + (Number(m[1]) < 50 ? 2000 : 1900) : Number(m[1]);
  const d = new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)));
  return Number.isNaN(d.getTime()) ? null : d;
}
const derLen = (n: number) => (n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : n < 0x10000 ? [0x82, n >> 8, n & 0xff] : [0x83, n >> 16, (n >> 8) & 0xff, n & 0xff]);
const der = (tag: number, ...parts: Uint8Array[]) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag, ...derLen(body.length)]), body]); };
function oid(s: string) {
  const p = s.split(".").map(Number), out = [p[0] * 40 + p[1]];
  for (const n of p.slice(2)) { const seven = [n & 0x7f]; for (let v = Math.floor(n / 128); v; v = Math.floor(v / 128)) seven.unshift((v & 0x7f) | 0x80); out.push(...seven); }
  return der(6, Buffer.from(out));
}
const NULL = Buffer.from([5, 0]), ONE = Buffer.from([2, 1, 1]);
const OID = {
  data: "1.2.840.113549.1.7.1", signedData: "1.2.840.113549.1.7.2", contentType: "1.2.840.113549.1.9.3", messageDigest: "1.2.840.113549.1.9.4",
  signingTime: "1.2.840.113549.1.9.5", sha256: "2.16.840.1.101.3.4.2.1", rsa: "1.2.840.113549.1.1.1", ecdsaSha256: "1.2.840.10045.4.3.2",
  signingCertV2: "1.2.840.113549.1.9.16.2.47", signingCert: "1.2.840.113549.1.9.16.2.12",
  tstInfo: "1.2.840.113549.1.9.16.1.4", timeStampToken: "1.2.840.113549.1.9.16.2.14", timeStamping: "1.3.6.1.5.5.7.3.8",
};
// what the OS can check: these digests, with RSA (PKCS #1 v1.5) or ECDSA. Anything else is named and refused, never guessed at.
const HASH: Record<string, string> = { "1.3.14.3.2.26": "sha1", "2.16.840.1.101.3.4.2.4": "sha224", [OID.sha256]: "sha256", "2.16.840.1.101.3.4.2.2": "sha384", "2.16.840.1.101.3.4.2.3": "sha512" };
const RSA: Record<string, string | null> = { [OID.rsa]: null, "1.2.840.113549.1.1.5": "sha1", "1.2.840.113549.1.1.14": "sha224", "1.2.840.113549.1.1.11": "sha256", "1.2.840.113549.1.1.12": "sha384", "1.2.840.113549.1.1.13": "sha512" };
const ECDSA: Record<string, string | null> = { "1.2.840.10045.2.1": null, "1.2.840.10045.4.1": "sha1", "1.2.840.10045.4.3.1": "sha224", [OID.ecdsaSha256]: "sha256", "1.2.840.10045.4.3.3": "sha384", "1.2.840.10045.4.3.4": "sha512" };
const NAMED: Record<string, string> = {
  "1.2.840.113549.1.1.10": "RSA-PSS", "1.3.101.112": "Ed25519", "1.3.101.113": "Ed448", "1.2.840.10040.4.3": "DSA", "2.16.840.1.101.3.4.3.2": "DSA",
  "1.2.840.113549.2.5": "MD5", "1.2.840.113549.1.1.4": "MD5 with RSA", "2.16.840.1.101.3.4.2.8": "SHA3-256", "2.16.840.1.101.3.4.2.9": "SHA3-384", "2.16.840.1.101.3.4.2.10": "SHA3-512",
};
const cantCheck = (id: string) => `Signed with ${NAMED[id] ?? `an algorithm (${id})`}, which the OS can't check yet.`;

// ── Certificates: who one names, who issued it, and whether it vouches for itself ──
type DName = { cn?: string; o?: string; email?: string };
function nameOf(b: Buffer, name: Tlv): DName {
  const out: DName = {};
  for (const rdn of kids(b, name)) for (const pair of kids(b, rdn)) {
    const [k, v] = kids(b, pair);
    const key = ({ "2.5.4.3": "cn", "2.5.4.10": "o", "1.2.840.113549.1.9.1": "email" } as const)[oidOf(b, k)];
    if (key && v) out[key] = textOf(b, v);
  }
  return out;
}
function certParts(raw: Buffer) {
  const tbs = kids(raw, kids(raw, tlv(raw, 0))[0]), i = tbs[0].tag === 0xa0 ? 1 : 0; // [0] version, serial, algorithm, issuer, validity, subject, key…
  return { serial: rawOf(raw, tbs[i]), issuer: rawOf(raw, tbs[i + 2]), subject: rawOf(raw, tbs[i + 4]), issuerName: nameOf(raw, tbs[i + 2]), subjectName: nameOf(raw, tbs[i + 4]) };
}
/** A certificate's extensions by OID, each its extnValue's contents (RFC 5280 §4.1: tbsCertificate's [3]). */
export function extensions(raw: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  try {
    const tbs = kids(raw, kids(raw, tlv(raw, 0))[0]), ext = tbs.find((t) => t.tag === 0xa3);
    for (const e of ext ? kids(raw, kids(raw, ext)[0]) : []) { const p = kids(raw, e); out.set(oidOf(raw, p[0]), Buffer.from(bodyOf(raw, p[p.length - 1]))); }
  } catch {}
  return out;
}
function who(x: X509Certificate) {
  const p = certParts(x.raw);
  let selfSigned = false;
  try { selfSigned = p.issuer.equals(p.subject) && x.verify(x.publicKey); } catch {}
  return {
    name: p.subjectName.cn ?? p.subjectName.o ?? p.subjectName.email ?? "", email: p.subjectName.email ?? x.subjectAltName?.match(/(?:^|, )email:([^,\s]+)/)?.[1] ?? null,
    issuer: p.issuerName.cn ?? p.issuerName.o ?? "", selfSigned, fingerprint: createHash("sha256").update(x.raw).digest("hex"), parts: p,
  };
}

// ── The signing certificate: one per install. Public facts go to the browser; the key stays in data/office/cert/key.pem. ──
export type CertFacts = { name: string; email: string; selfSigned: boolean; issuer: string; createdAt: string; notAfter: string; fingerprint: string; imported: boolean };
type Identity = { key: KeyObject; chain: X509Certificate[] };
const pemCerts = (pem: string) => (pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []).map((p) => new X509Certificate(p));
const hasCert = () => existsSync(KEY) && existsSync(CERT);
function facts(x: X509Certificate, imported: boolean, createdAt: string): CertFacts {
  const w = who(x);
  return { name: w.name, email: w.email ?? "", selfSigned: w.selfSigned, issuer: w.issuer, createdAt, notAfter: new Date(x.validTo).toISOString(), fingerprint: w.fingerprint, imported };
}
function loadFacts(): CertFacts | null {
  if (!hasCert()) return null;
  try { const j = JSON.parse(readFileSync(META, "utf8")); if (j && typeof j.fingerprint === "string" && typeof j.name === "string") return { name: j.name, email: String(j.email ?? ""), selfSigned: !!j.selfSigned, issuer: String(j.issuer ?? ""), createdAt: String(j.createdAt ?? ""), notAfter: String(j.notAfter ?? ""), fingerprint: j.fingerprint, imported: !!j.imported }; } catch {}
  try { return facts(pemCerts(readFileSync(CERT, "utf8"))[0], false, statSync(CERT).mtime.toISOString()); } catch { return null; }
}
function store(chain: X509Certificate[], key: KeyObject, imported: boolean): CertFacts {
  const f = facts(chain[0], imported, new Date().toISOString());
  privateDir(CERT_DIR);
  try { unlinkSync(META); } catch {}
  writePrivate(KEY, key.export({ type: "pkcs8", format: "pem" }));
  writePrivate(CERT, chain.map((x) => x.toString()).join(""));
  writePrivate(META, JSON.stringify(f, null, 1));
  return f;
}
const taken = () => fail(409, "There's already a signing certificate here. Replacing it won't undo anything you've signed, but new signatures will come from the new one.", { exists: true });

export function cert(): { exists: false } | ({ exists: true } & CertFacts) {
  const f = loadFacts();
  return f ? { exists: true, ...f } : { exists: false };
}
/** A self-signed certificate made here: RSA 2048, SHA-256, good for five years, for signing only. */
export async function createCert(req: IncomingMessage) {
  const b = await readJson(req, 10_000, "That's too much for a name and an email.");
  const name = tidy(b.name, 200), email = typeof b.email === "string" ? b.email.trim() : "";
  if (!name || name.length > 80) throw fail(400, "Give the certificate your name, up to 80 characters.");
  if (email.length > 254 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(email)) throw fail(400, "Give the certificate a real email address.");
  if (hasCert() && b.replace !== true) throw taken();
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const c = forge.pki.createCertificate(), serial = randomBytes(16), now = Date.now();
  serial[0] = (serial[0] & 0x7f) | 0x40; // a positive number, always 16 bytes
  c.publicKey = forge.pki.publicKeyFromPem(pair.publicKey.export({ type: "spki", format: "pem" }) as string);
  c.serialNumber = serial.toString("hex");
  c.validity.notBefore = new Date(now - 5 * 60_000);
  c.validity.notAfter = new Date(now);
  c.validity.notAfter.setFullYear(c.validity.notAfter.getFullYear() + YEARS);
  const dn = [{ name: "commonName", value: name, valueTagClass: forge.asn1.Type.UTF8 }, { name: "emailAddress", value: email, valueTagClass: forge.asn1.Type.IA5STRING }] as unknown as forge.pki.CertificateField[];
  c.setSubject(dn);
  c.setIssuer(dn);
  c.setExtensions([
    { name: "basicConstraints", cA: false, critical: true },
    { name: "keyUsage", digitalSignature: true, nonRepudiation: true, critical: true },
    { name: "subjectAltName", altNames: [{ type: 1, value: email }] },
    { name: "subjectKeyIdentifier" },
  ]);
  try { c.sign(forge.pki.privateKeyFromPem(pair.privateKey.export({ type: "pkcs8", format: "pem" }) as string), forge.md.sha256.create()); }
  catch { throw fail(500, "Couldn't make the certificate."); }
  return { exists: true, ...store([new X509Certificate(forge.pki.certificateToPem(c))], pair.privateKey, false) };
}
/** His own certificate, from a .p12 / .pfx file. Only the key and the certificates are kept; the file and its password aren't. */
export async function importCert(req: IncomingMessage) {
  const b = await readJson(req, Math.ceil(P12_MAX / 3) * 4 + 10_000, P12_BIG);
  if (hasCert() && b.replace === false) throw taken();
  const id = readP12(b);
  return { exists: true, ...store(id.chain, id.key, true) };
}
/** "Use once": what a .p12 says about its owner, read in memory and forgotten; nothing is kept. */
export async function peekCert(req: IncomingMessage): Promise<{ exists: true } & CertFacts> {
  const id = readP12(await readJson(req, Math.ceil(P12_MAX / 3) * 4 + 10_000, P12_BIG));
  return { exists: true, ...facts(id.chain[0], true, new Date().toISOString()) };
}
const P12_BIG = "That certificate file is over 200 KB, more than the OS takes.";
/** A .p12's key and certificate chain, in memory only. */
function readP12(b: { p12?: unknown; password?: unknown }): Identity {
  const raw = typeof b.p12 === "string" && /^[A-Za-z0-9+/=\s_-]+$/.test(b.p12) ? Buffer.from(b.p12, "base64") : Buffer.alloc(0);
  const password = typeof b.password === "string" ? b.password : "";
  if (!raw.length) throw fail(400, "Choose a .p12 certificate file.");
  if (raw.length > P12_MAX) throw fail(413, P12_BIG);
  let asn: forge.asn1.Asn1;
  try { asn = forge.asn1.fromDer(forge.util.createBuffer(raw.toString("binary"))); } catch { throw fail(400, "That isn't a .p12 certificate file."); }
  let p12: forge.pkcs12.Pkcs12Pfx | null = null, other = false;
  for (const pw of password ? [password] : ["", undefined]) { try { p12 = forge.pkcs12.pkcs12FromAsn1(asn, false, pw as string); break; } catch (e: any) { other = /not an? PKCS#12|PFX/i.test(String(e?.message)); } }
  if (!p12) throw fail(400, other ? "That isn't a .p12 certificate file." : "That password doesn't open this .p12 file.");
  const missing = fail(400, "That .p12 doesn't hold both a private key and its certificate, so it can't be used to sign.");
  let id: Identity;
  try {
    const bags = (type: string) => p12!.getBags({ bagType: type })[type] ?? [];
    const toDer = (a: forge.asn1.Asn1) => Buffer.from(forge.asn1.toDer(a).getBytes(), "binary");
    const keyBag = [...bags(forge.pki.oids.pkcs8ShroudedKeyBag), ...bags(forge.pki.oids.keyBag)][0];
    const certs = bags(forge.pki.oids.certBag).slice(0, 12).flatMap((c) => { try { return [new X509Certificate(toDer(c.cert ? forge.pki.certificateToAsn1(c.cert) : c.asn1!))]; } catch { return []; } });
    if (!keyBag || !certs.length) throw missing;
    const key = createPrivateKey({ key: toDer(keyBag.key ? forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(keyBag.key)) : keyBag.asn1!), format: "der", type: "pkcs8" });
    const own = certs.find((x) => x.checkPrivateKey(key));
    if (!own) throw missing;
    const chain = [own];
    for (let next = certs.find((x) => x !== own && own.checkIssued(x)); next && chain.length < 6 && !chain.includes(next);) { chain.push(next); const at = next; next = certs.find((x) => !chain.includes(x) && at.checkIssued(x)); }
    id = { key, chain };
  } catch (e: any) { throw e === missing ? e : fail(400, "That .p12 couldn't be read, so nothing was imported."); }
  if (id.key.asymmetricKeyType !== "rsa" && id.key.asymmetricKeyType !== "ec") throw fail(400, "That certificate uses a kind of key the OS can't sign with yet. RSA and elliptic-curve keys work.");
  const me = id.chain[0], issuer = me.checkIssued(me) ? me : id.chain[1];
  if (issuer && !me.verify(issuer.publicKey)) throw fail(400, "That certificate doesn't check out against the one that issued it, so nothing was imported.");
  if (Date.now() > new Date(me.validTo).getTime()) throw fail(400, `That certificate expired on ${new Date(me.validTo).toISOString().slice(0, 10)}.`);
  return id;
}
export function removeCert() {
  for (const f of [KEY, CERT, META]) { try { unlinkSync(f); } catch {} }
  if (existsSync(KEY)) throw fail(500, "Couldn't remove the certificate from this machine.");
  return { ok: true };
}
function identity(): Identity {
  const again = { needsCert: true };
  if (!hasCert()) throw fail(409, "There's no signing certificate yet. Make one, then sign.", again);
  let id: Identity | null = null;
  try { const chain = pemCerts(readFileSync(CERT, "utf8")), key = createPrivateKey(readFileSync(KEY)); if (chain.length && chain[0].checkPrivateKey(key)) id = { key, chain }; } catch {}
  if (!id) throw fail(409, "The signing certificate on this machine is damaged. Make a new one, then sign.", again);
  const until = new Date(id.chain[0].validTo);
  if (Date.now() > until.getTime()) throw fail(409, `Your signing certificate expired on ${until.toISOString().slice(0, 10)}. Make a new one, then sign.`, again);
  return id;
}

// ── Signing ──────────────────────────────────────────────
/** What the signature shows in its box (round 1 of the routed-form work: drawn into the field's own appearance, so a
 *  signature added after another is seen on the page without the page itself changing): a few lines of words and,
 *  optionally, the picture of a signature beside them. */
export type Look = { lines: string[]; picture?: { bytes: Buffer; type: "png" | "jpeg" } };
export type Place = { page: number; rect: [number, number, number, number] | null; reason: string; location: string; look?: Look; certify?: 1 | 2 | 3; timestamp?: string | null }; // certify: a first signature that certifies at that level (§12.8.2.2); the OS's own requests never ask for it (signRequest), its tests do. timestamp: the time server to timestamp it by (signRequest: config office.timestampUrl); none, no timestamp
const MARK = 9999999999; // stands in for the byte ranges until the file has been laid out
const N = (s: string) => PDFName.of(s);

/** Who signs: the certificate chain (the signer's own first) and `sign`, which signs the DER of the signed attributes
 *  (a SET) with SHA-256 — this machine's key, or a CAC on the owner's Mac (server/office-cac.ts). `pades`: a PAdES
 *  baseline signature (ETSI EN 319 142-1: ETSI.CAdES.detached, signing-certificate-v2, the time only in /M). */
export type Signer = { chain: X509Certificate[]; kind: "rsa" | "ec"; sign: (attrs: Buffer) => Promise<Buffer>; pades?: boolean };
const local = (id: Identity): Signer => ({ chain: id.chain, kind: id.key.asymmetricKeyType === "ec" ? "ec" : "rsa", sign: async (attrs) => signWith("sha256", attrs, id.key) });

// the detached CMS (PKCS #7) over the digest of everything in the file except the /Contents value it goes into: the
// signature value, and the CMS around it with or without unsigned attributes (the timestamp, which is over the value)
async function cms(s: Signer, digest: Buffer, now: Date) {
  const c = certParts(s.chain[0].raw), sha = der(0x30, oid(OID.sha256), NULL);
  const attrs = [
    der(0x30, oid(OID.contentType), der(0x31, oid(OID.data))),
    s.pades // RFC 5035 ESSCertIDv2: the certificate's SHA-256 (the default algorithm, so left out) and its issuer and serial
      ? der(0x30, oid(OID.signingCertV2), der(0x31, der(0x30, der(0x30, der(0x30, der(0x04, createHash("sha256").update(s.chain[0].raw).digest()), der(0x30, der(0x30, der(0xa4, c.issuer)), c.serial))))))
      : der(0x30, oid(OID.signingTime), der(0x31, der(0x17, Buffer.from(now.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z", "latin1")))),
    der(0x30, oid(OID.messageDigest), der(0x31, der(0x04, digest))),
  ].sort(Buffer.compare); // what is signed is this list as a SET; inside the message it is tagged [0]
  const how = s.kind === "ec" ? der(0x30, oid(OID.ecdsaSha256)) : der(0x30, oid(OID.rsa), NULL);
  const value = await s.sign(der(0x31, ...attrs));
  const wrap = (unsigned?: Buffer) => {
    const signer = der(0x30, ONE, der(0x30, c.issuer, c.serial), sha, der(0xa0, ...attrs), how, der(0x04, value), ...(unsigned ? [der(0xa1, unsigned)] : []));
    return der(0x30, oid(OID.signedData), der(0xa0, der(0x30, ONE, der(0x31, sha), der(0x30, oid(OID.data)), der(0xa0, ...s.chain.map((x) => x.raw)), der(0x31, signer))));
  };
  return { value, wrap };
}

// A form's own empty signature box under where he put his signature: the signature belongs in that box, not in a new
// one beside it (a contract or a state form with "sign here" fields would otherwise still show its box as unsigned).
function emptyBox(page: PDFPage, [x, y, w, h]: number[]) {
  try {
    const annots = page.node.lookupMaybe(N("Annots"), PDFArray), within = (px: number, py: number, r: number[]) => px >= Math.min(r[0], r[2]) && px <= Math.max(r[0], r[2]) && py >= Math.min(r[1], r[3]) && py <= Math.max(r[1], r[3]);
    for (let i = 0; annots && i < annots.size(); i++) {
      const widget = annots.lookupMaybe(i, PDFDict), r = widget?.lookupMaybe(N("Rect"), PDFArray)?.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : NaN));
      if (!widget || widget.get(N("Subtype")) !== N("Widget") || r?.length !== 4 || r.some(Number.isNaN)) continue;
      let field = widget;
      for (let up = 0; up < 4 && !field.has(N("FT")); up++) { const parent = field.lookupMaybe(N("Parent"), PDFDict); if (!parent) break; field = parent; }
      if (field.get(N("FT")) !== N("Sig") || field.has(N("V"))) continue;
      if (within(x + w / 2, y + h / 2, r) || within((r[0] + r[2]) / 2, (r[1] + r[3]) / 2, [x, y, x + w, y + h])) return { widget, field, w: Math.abs(r[2] - r[0]), h: Math.abs(r[3] - r[1]) };
    }
  } catch {}
  return null;
}

/** A field's full name (its /T and its parents', §12.7.3.2). */
function fieldName(d: PDFDict): string {
  const parts: string[] = [];
  let x: PDFDict | undefined = d;
  for (let k = 0; x && k < 60; k++) { const t = x.lookup(N("T")); if (t instanceof PDFString || t instanceof PDFHexString) parts.unshift(t.decodeText()); x = x.lookupMaybe(N("Parent"), PDFDict); }
  return parts.join(".");
}
// the signature dictionary with room left for the CMS, its widget on the page, and the field in the AcroForm
/** The name a new signature box gets: Signature1, Signature2…, the first the form doesn't have at its top. */
function newBoxName(doc: PDFDocument): string {
  const fields = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookupMaybe(N("Fields"), PDFArray), names = new Set<string>();
  for (let i = 0; fields && i < fields.size(); i++) { const t = fields.lookupMaybe(i, PDFDict)?.get(N("T")); if (t instanceof PDFString || t instanceof PDFHexString) names.add(t.decodeText()); }
  let n = 1;
  while (names.has(`Signature${n}`)) n++;
  return `Signature${n}`;
}
async function placeholder(doc: PDFDocument, s: Signer, o: Place, now: Date, room: number) {
  const ctx = doc.context, page = doc.getPages()[o.page], me = who(s.chain[0]);
  if (!page) throw fail(400, "That page isn't in this PDF.");
  const sig = ctx.obj({ Type: "Sig", Filter: "Adobe.PPKLite", SubFilter: s.pades ? "ETSI.CAdES.detached" : "adbe.pkcs7.detached" });
  sig.set(N("ByteRange"), ctx.obj([0, MARK, MARK, MARK]));
  sig.set(N("Contents"), PDFHexString.of("0".repeat(room * 2)));
  sig.set(N("M"), PDFString.fromDate(now));
  const sigRef = ctx.register(sig), first = !permits(doc).signed;
  for (const [k, v] of [["Name", me.name], ["Reason", o.reason], ["Location", o.location], ["ContactInfo", me.email ?? ""]]) if (v) sig.set(N(k), PDFHexString.fromText(v));
  let form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict);
  if (!form) { form = ctx.obj({}); doc.catalog.set(N("AcroForm"), ctx.register(form)); }
  let fields = form.lookupMaybe(N("Fields"), PDFArray);
  if (!fields) { fields = ctx.obj([]); form.set(N("Fields"), fields); }
  const [x, y, w, h] = o.rect ?? [0, 0, 0, 0], box = o.rect ? emptyBox(page, o.rect) : null, bw = box?.w ?? w, bh = box?.h ?? h;
  // what it shows: the block drawn into its own appearance (a signature added after another, where the page can't
  // change), else nothing (the editor drew the block on the page itself, before this first signature)
  const look = o.look && bw > 0 && bh > 0 ? ctx.obj({ N: await drawLook(doc, dated(o.look, now), bw, bh, page.getRotation().angle) })
    : ctx.obj({ N: ctx.register(ctx.stream("", { Type: "XObject", Subtype: "Form", FormType: 1, BBox: [0, 0, bw, bh], Resources: {} })) });
  // a box with a lock (§12.7.4.5): signing it locks those fields, said in the signature as a FieldMDP reference
  // (§12.8.2.3), so a reader holds later changes to them against it
  const lock = box?.field.lookupMaybe(N("Lock"), PDFDict), action = lock?.get(N("Action")), references: PDFObject[] = [];
  if (lock && action instanceof PDFName && ["All", "Include", "Exclude"].includes(action.decodeText())) {
    const params = ctx.obj({ Type: "TransformParams", Action: action, V: N("1.2") });
    const list = lock.get(N("Fields"));
    if (list && action.decodeText() !== "All") params.set(N("Fields"), list);
    const ref = ctx.obj({ Type: "SigRef", TransformMethod: "FieldMDP", TransformParams: params });
    const root = ctx.trailerInfo.Root;
    if (root) ref.set(N("Data"), root);
    references.push(ref);
    // (countersigning review: Adobe's FieldMDP procedure) the fields it locks are made read-only in the same update,
    // each by its own /Ff (what it inherited, with ReadOnly on), the box being signed left as it is
    const names = (lock.lookupMaybe(N("Fields"), PDFArray)?.asArray() ?? []).map((x) => { const t = x instanceof PDFRef ? ctx.lookup(x) : x; return t instanceof PDFString || t instanceof PDFHexString ? t.decodeText() : ""; }).filter(Boolean);
    for (const f of fieldsOf(doc)) {
      if (f.dict === box!.field || !covers(action.decodeText() as "All" | "Include" | "Exclude", names, f.name)) continue;
      const ff = inheritedFf(f.dict);
      if (!(ff & 1)) f.dict.set(N("Ff"), PDFNumber.of(ff | 1));
    }
  }
  // (tests) a certifying first signature: what may change after it, as a DocMDP reference and the catalog's /Perms
  if (o.certify && first) {
    const ref = ctx.obj({ Type: "SigRef", TransformMethod: "DocMDP", TransformParams: ctx.obj({ Type: "TransformParams", P: o.certify, V: N("1.2") }) });
    references.push(ref);
    doc.catalog.set(N("Perms"), ctx.obj({ DocMDP: sigRef }));
  }
  if (references.length) sig.set(N("Reference"), ctx.obj(references));
  if (box) {
    box.field.set(N("V"), sigRef);
    box.widget.set(N("AP"), look);
    box.widget.set(N("F"), PDFNumber.of(132));
  } else {
    const widget = ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", Rect: [x, y, x + w, y + h], F: 132, P: page.ref }); // 132: prints, and can't be moved
    widget.set(N("AP"), look);
    widget.set(N("T"), PDFHexString.fromText(newBoxName(doc)));
    widget.set(N("V"), sigRef);
    const ref = ctx.register(widget), annots = page.node.lookupMaybe(N("Annots"), PDFArray);
    if (annots) annots.push(ref); else page.node.set(N("Annots"), ctx.obj([ref]));
    fields.push(ref);
  }
  form.set(N("SigFlags"), PDFNumber.of(3)); // signatures exist, and the file may only be appended to from here on
}
// WinAnsiEncoding's codes above the ASCII range that aren't Latin-1's (ISO 32000-1 Annex D.2)
const WIN_ANSI: Record<string, number> = { "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f };
/** A line in Helvetica's WinAnsi encoding: a letter it doesn't have is written as its base letter (é stays é, ā is a),
 *  else "?". */
function winAnsi(line: string): string {
  let out = "";
  for (const ch of line) {
    const c = ch.codePointAt(0)!;
    if ((c >= 32 && c <= 126) || (c >= 160 && c <= 255) || ch in WIN_ANSI) { out += ch; continue; }
    const base = ch.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    out += /^[\x20-\x7e]+$/.test(base) ? base : "?";
  }
  return out;
}
const LINE = 1.2;
/** The box shows when it was signed: a "Date:" line with a time is kept as it is; one with only a date, or none, gets
 *  this machine's time as Acrobat writes it (2026.10.13 14:05:22 -07'00'). The box is part of what's signed and the
 *  timestamp is over the signature, so the box can't carry the timestamp's own time. */
export function dated(look: Look, now: Date): Look {
  const line = `Date: ${signDate(now)}`, at = look.lines.findIndex((l) => /^Date:/i.test(l));
  if (at >= 0 && /\d{1,2}:\d{2}/.test(look.lines[at])) return look;
  const lines = [...look.lines];
  if (at >= 0) lines[at] = line;
  else { const before = lines.findIndex((l) => /^(Reason|Place|Location):/i.test(l)); lines.splice(before < 0 ? lines.length : before, 0, line); }
  return { ...look, lines };
}
/** The signature's look as a form XObject `w` by `h` (the box), upright on a page turned by `turn` degrees: the
 *  picture of a signature on the left (when there is one), and the lines in Helvetica, as large as fit, up to 9 pt. */
async function drawLook(doc: PDFDocument, look: Look, w: number, h: number, turn: number) {
  const ctx = doc.context, t = ((turn % 360) + 360) % 360, side = t === 90 || t === 270, W = side ? h : w, H = side ? w : h;
  const ops: string[] = [], res = ctx.obj({}), f = (n: number) => (Math.round(n * 1000) / 1000).toString();
  let left = 4;
  if (look.picture) {
    const img = look.picture.type === "jpeg" ? await doc.embedJpg(look.picture.bytes) : await doc.embedPng(look.picture.bytes);
    const k = Math.min((W * 0.42) / img.width, (H - 6) / img.height), iw = img.width * k, ih = img.height * k;
    res.set(N("XObject"), ctx.obj({ Im1: img.ref }));
    ops.push(`q ${f(iw)} 0 0 ${f(ih)} 3 ${f((H - ih) / 2)} cm /Im1 Do Q`);
    left = 3 + iw + 6;
  }
  const lines = look.lines.map(winAnsi), width = (s: string, size: number) => [...s].reduce((a, ch) => a + (stdWidth("Helvetica", ch) ?? 556), 0) * size / 1000;
  if (lines.length) {
    const widest = Math.max(1, ...lines.map((l) => width(l, 9)));
    const size = Math.max(3.5, Math.min(9, (H - 4) / (lines.length * LINE), (9 * (W - left - 3)) / widest));
    res.set(N("Font"), ctx.obj({ F1: ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" })) }));
    const top = (H + lines.length * size * LINE) / 2 - size;
    ops.push(`BT /F1 ${f(size)} Tf 0 g`);
    lines.forEach((l, i) => {
      const hex = [...l].map((ch) => (WIN_ANSI[ch] ?? ch.codePointAt(0)!).toString(16).padStart(2, "0")).join("");
      ops.push(`1 0 0 1 ${f(left)} ${f(top - i * size * LINE)} Tm <${hex}> Tj`);
    });
    ops.push("ET");
  }
  const m = t === 90 ? [0, 1, -1, 0, 0, 0] : t === 180 ? [-1, 0, 0, -1, 0, 0] : t === 270 ? [0, -1, 1, 0, 0, 0] : [1, 0, 0, 1, 0, 0];
  return ctx.register(ctx.stream(ops.join("\n"), { Type: "XObject", Subtype: "Form", FormType: 1, BBox: [0, 0, W, H], Matrix: m, Resources: res }));
}

// fill in the byte ranges, then the signature over them. `from` is where this save's own bytes begin. The placeholder
// is found in the bytes this save wrote itself (pdf-lib writes the names as /ByteRange and /Contents, and the numbers
// as MARK), and it has to be there exactly once: the file's own content can't stand in for it. With a time server, the
// signature value is timestamped before the CMS goes in; a token that doesn't fit is left out, saying so.
async function seal(pdf: Buffer, s: Signer, now: Date, room: number, from: number, tsa: string | null): Promise<Stamping> {
  const shape = new RegExp(`^/ByteRange\\s*\\[\\s*0\\s+${MARK}\\s+${MARK}\\s+${MARK}\\s*\\]\\s*/Contents\\s*<`), found: { at: number; m: RegExpMatchArray }[] = [];
  for (let i = pdf.indexOf("/ByteRange", from); i !== -1 && found.length < 2; i = pdf.indexOf("/ByteRange", i + 1)) { const m = pdf.toString("latin1", i, Math.min(pdf.length, i + 240)).match(shape); if (m) found.push({ at: i, m }); }
  if (found.length !== 1) throw new Error("no placeholder");
  const { at, m } = found[0];
  const start = at + m[0].length - 1, end = start + room * 2 + 2, range = m[0].slice(0, m[0].indexOf("]") + 1);
  if (pdf[end - 1] !== 0x3e || pdf[start + 1] !== 0x30 || pdf[end - 2] !== 0x30) throw new Error("no placeholder");
  pdf.write(`/ByteRange [0 ${start} ${end} ${pdf.length - end}]`.padEnd(range.length), at, "latin1");
  const { value, wrap } = await cms(s, createHash("sha256").update(pdf.subarray(0, start)).update(pdf.subarray(end)).digest(), now);
  const bare = wrap();
  if (bare.length > room) throw new Error("no room");
  let body = bare, done: Stamping = { timestamp: null, note: null };
  if (tsa) {
    let got: Awaited<ReturnType<typeof timestamp>>;
    try { got = await timestamp(tsa, createHash("sha256").update(value).digest(), room - bare.length - 64, (reply, nonce) => readReply(reply, value, nonce)); } // (64: the attribute round the token, and the longer lengths of what holds it)
    catch { got = { note: NOTE.silent }; } // (timestamp never throws; if it ever did, the signature is still saved)
    if ("token" in got) {
      const stamped = wrap(der(0x30, oid(OID.timeStampToken), der(0x31, got.token)));
      if (stamped.length <= room) { body = stamped; done = { timestamp: { at: got.at.toISOString(), by: got.by }, note: null }; }
      else done.note = NOTE.big;
    } else done.note = got.note;
  }
  pdf.write(body.toString("hex"), start + 1, "latin1");
  return done;
}

const ALREADY = "This PDF is already signed. Signing it again here would break the first signature.";
export const signPdf = (pdf: Buffer, o: Place, now = new Date(), once?: Identity) => signPdfAs(local(once ?? identity()), pdf, o, now);
/** What a signature's timestamp came to: the time server's name and time, or why there's none (a plain sentence for
 *  the editor's toast; null when no time server was asked). */
export type Stamping = { timestamp: { at: string; by: string } | null; note: string | null };
/** signPdfReport, the signed file alone. */
export const signPdfAs = async (s: Signer, pdf: Buffer, o: Place, now = new Date()): Promise<Buffer> => (await signPdfReport(s, pdf, o, now)).pdf;
/** Sign `pdf` as `s`: lay out the placeholder (appending when it's already signed), sign the byte ranges, timestamp the
 *  signature when `o.timestamp` names a time server, splice the CMS in, and hand back only a file whose new signature
 *  holds and covers it all, with every earlier one as it was. An error `s.sign` throws with a numeric `code` comes back
 *  as it is; the time server never makes it fail. */
export async function signPdfReport(s: Signer, pdf: Buffer, o: Place, now = new Date()): Promise<Stamping & { pdf: Buffer }> {
  const own = who(s.chain[0]).fingerprint;
  if (!pdf.subarray(0, 1024).includes("%PDF-")) throw fail(400, "That doesn't look like a PDF, so nothing was signed.");
  // a signature that no longer holds (the file was re-saved or edited since) is not signed on top of; one the OS can't
  // check (an algorithm it doesn't know) is left exactly as it is, which appending guarantees
  const before = scan(pdf, own), append = before.length > 0;
  if (before.some((s) => !s.valid && !s.unsure)) throw fail(409, ALREADY);
  const tsa = o.timestamp || null, room = Math.max(6144, s.chain.reduce((n, x) => n + x.raw.length, 0) + 2048) + (tsa ? TOKEN_ROOM : 0);
  let out: Buffer, stamping: Stamping;
  try {
    // a signed file is only ever added to: what is already there has to stay byte for byte as it was signed
    const doc = await PDFDocument.load(pdf, { updateMetadata: false, parseSpeed: 1500, forIncrementalUpdate: append });
    if (doc.isEncrypted) throw new EncryptedPDFError();
    if (!doc.getPageCount()) throw fail(400, "That PDF has no pages to sign.");
    // what the signatures already in it allow (mdp.ts): a certification's level, and the fields their locks hold;
    // a signature they forbid is refused, saying which
    const page = doc.getPages()[o.page], box = o.rect && page ? emptyBox(page, o.rect) : null;
    const why = refusal(permits(doc), { newSignature: box ? false : newBoxName(doc), signField: box ? fieldName(box.field) : null }); // (gate review: a new box by the name it'll get, held to every lock)
    if (why) throw fail(409, why);
    const tail = doc.context.pdfFileDetails.prevStartXRef, table = pdf.toString("latin1", tail, tail + 4) === "xref";
    if (append && (!tail || !doc.context.snapshot)) throw new Error("nothing to append to");
    const signedTo = append ? signedEnd(doc) : 0; // (the revision the newest signature signed)
    await placeholder(doc, s, o, now, room);
    out = append
      ? Buffer.concat([pdf, await doc.saveIncremental(doc.context.snapshot!, { useObjectStreams: !table, objectsPerTick: 500 })])
      : Buffer.from(await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: 500 }));
    // (countersigning review) what's been added since the newest signature, this signature included, read object by
    // object from the bytes and held to what every signature allows: whatever code made a change (the editor, another
    // app, a request put together by hand), one they don't allow is refused here, named, and nothing is signed
    if (append && signedTo > 0 && signedTo <= pdf.length) { const why = await updateRefusal(pdf.subarray(0, signedTo), out); if (why) throw fail(409, why); }
    stamping = await seal(out, s, now, room, append ? pdf.length : 0, tsa);
  } catch (e: any) {
    if (typeof e?.code === "number") throw e;
    if (e instanceof EncryptedPDFError) throw fail(400, "This PDF is locked with a password, so the OS can't sign it. Save a copy without the password first.");
    throw fail(append ? 409 : 400, append ? ALREADY : "The OS couldn't sign this PDF. It may be damaged, or built in a way the OS can't add a signature to.");
  }
  // never hand back a file that doesn't check out: the new signature covers all of it, and the earlier ones still hold
  const after = scan(out, own), last = after[after.length - 1];
  if (after.length !== before.length + 1 || !last.valid || !last.coversWholeFile || last.fingerprint !== own || before.some((s, i) => after[i].valid !== s.valid || after[i].fingerprint !== s.fingerprint || after[i].end !== s.end)) throw fail(append ? 409 : 500, append ? ALREADY : "The OS couldn't sign this PDF.");
  if (stamping.timestamp && last.timestamp?.at !== stamping.timestamp.at) throw fail(500, "The OS couldn't sign this PDF."); // (the token that went in reads back as the one checked)
  return { pdf: out, ...stamping };
}

// where a signed copy may go, asked before the upload is read (office.createBuffer asks again when it writes)
export function writable(folder: string, name: string) {
  const p = parseLoc(locIn(folder, name));
  if (!p) throw fail(400, "That isn't a folder the OS can save to.");
  if (p.src === "linked") throw fail(403, "A file from a chat opens read-only. Save the signed copy to a folder in the OS.");
  let why: string | null;
  try { why = (p.src === "library" ? library.officePath(p.path) : files.officePath(files.wsOf(p.ws), p.path)).why; }
  catch (e: any) { throw fail(typeof e?.code === "number" ? e.code : 400, e?.message ?? String(e)); }
  if (why) throw fail(403, why);
}
/** Sign the PDF in the request and save it as a new file in `folder`. x/y/w/h (PDF points, origin bottom-left) place the
 *  visible field; none = invisible. `note`: why it has no trusted timestamp, for the editor to say. */
export async function sign(req: IncomingMessage, u: URL): Promise<OfficeMeta & { note: string | null }> {
  const r = signRequest(u), once = u.searchParams.get("once") === "1";
  if (!once) identity();
  writable(r.folder, r.name);
  const { pdf, head } = splitBody(await readBody(req, OFFICE_MAX.pdf + HEAD_MAX + 4, `That's over ${mb(OFFICE_MAX.pdf)}, the most the OS signs.`), once || u.searchParams.get("head") === "1");
  // "use once": the .p12 and its password travel in the head with this PDF; the key is read here, used, and dropped
  const id = once ? readP12(head) : undefined;
  r.place.look = readLook(head.look);
  const done = await signPdfReport(local(id ?? identity()), pdf, r.place, new Date());
  return { ...office.createBuffer(r.folder, r.name, done.pdf), note: done.note };
}
const HEAD_MAX = 3 * 1024 * 1024;
/** A signing request's body: the PDF, or with a head ([4-byte length][a JSON object][the PDF]) what travels with it: a
 *  .p12 to use once, the look its box shows. */
export function splitBody(buf: Buffer, headed: boolean): { pdf: Buffer; head: Record<string, unknown> } {
  if (!headed) return { pdf: onlyPdfSize(buf), head: {} };
  const n = buf.length >= 4 ? buf.readUInt32BE(0) : 0;
  if (!n || n > HEAD_MAX || 4 + n > buf.length) throw fail(400, "That signing request couldn't be read.");
  let head: unknown;
  try { head = JSON.parse(buf.subarray(4, 4 + n).toString("utf8")); } catch { throw fail(400, "That signing request couldn't be read."); }
  if (!head || typeof head !== "object" || Array.isArray(head)) throw fail(400, "That signing request couldn't be read.");
  return { pdf: onlyPdfSize(buf.subarray(4 + n)), head: head as Record<string, unknown> };
}
const onlyPdfSize = (pdf: Buffer) => { if (pdf.length > OFFICE_MAX.pdf) throw fail(413, `That's over ${mb(OFFICE_MAX.pdf)}, the most the OS signs.`); return pdf; };
/** What a signature's box shows, as the browser sends it: up to 6 lines of words, and a PNG or JPEG of a signature. */
export function readLook(x: unknown): Look | undefined {
  if (!x || typeof x !== "object") return undefined;
  const o = x as { lines?: unknown; picture?: { type?: unknown; data?: unknown } };
  const lines = Array.isArray(o.lines) ? o.lines.slice(0, 6).map((l) => tidy(l, 200)).filter(Boolean) : [];
  let picture: Look["picture"];
  const p = o.picture;
  if (p && (p.type === "png" || p.type === "jpeg") && typeof p.data === "string" && /^[A-Za-z0-9+/=]+$/.test(p.data)) {
    const bytes = Buffer.from(p.data, "base64");
    const ok = p.type === "png" ? bytes.subarray(0, 8).equals(PNG) : bytes[0] === 0xff && bytes[1] === 0xd8;
    if (ok && bytes.length <= SIG_MAX * 2) picture = { bytes, type: p.type };
  }
  return lines.length || picture ? { lines, ...(picture ? { picture } : {}) } : undefined;
}
/** What a signing request asks for: the new file's folder and name, and where the field goes (also server/office-cac.ts). */
export function signRequest(u: URL): { folder: string; name: string; place: Place } {
  const q = (k: string) => u.searchParams.get(k), folder = q("folder") ?? "", name = cleanFileName(q("name") ?? "");
  if (extOf(name) !== "pdf" || !stemOf(name)) throw fail(400, "Give the signed copy a name ending in .pdf.");
  const box = ["x", "y", "w", "h"].map((k) => (q(k) === null || q(k) === "" ? null : Number(q(k)))), page = q("page") ? Number(q("page")) : 0;
  if (!Number.isInteger(page) || page < 0) throw fail(400, "That page isn't in this PDF.");
  if (box.some((v) => v !== null) && !box.every((v) => v !== null && Number.isFinite(v) && Math.abs(v) <= 100_000)) throw fail(400, "To show the signature on the page, send all of x, y, w and h as numbers. Leave them all out for an invisible one.");
  const rect = box[0] === null ? null : (box as [number, number, number, number]);
  if (rect && (rect[2] <= 0 || rect[3] <= 0)) throw fail(400, "The signature's box needs a width and a height.");
  return { folder, name, place: { page, rect, reason: tidy(q("reason"), 200), location: tidy(q("location"), 200), timestamp: timestampUrl() } };
}

// ── Trusted timestamps (RFC 3161; RFC 5816 for ESSCertIDv2) ──
// A signature's own time is the signer's clock. A time server signs "this hash existed at this time" instead, and the
// hash it's given is of the signature value, so the token says when the signature existed (ETSI EN 319 142-1 §5.3:
// the signature-time-stamp, PAdES B-T), and the signature can still be shown as made while its certificate was good
// after that certificate expires. What leaves this machine is that SHA-256 and a random nonce: never the PDF, its name,
// or anything about the signer. The answer is checked before it's used (granted, the same hash and nonce, signed by
// the certificate it carries, which is a time-stamping one); whether that certificate is trusted is the reader's call
// (Acrobat trusts DigiCert's through the AATL).
const TOKEN_ROOM = 8192; // more room in /Contents for the token (a time server's certificate chain and its signature)
/** The time server's answer (a TimeStampResp, §2.4.2) to a request for `value`'s timestamp with `nonce`: granted (0)
 *  or granted with changes (1), a token over SHA-256 of the value carrying that nonce, and the token checks out
 *  (readToken). Throws Refused for any other status, and an Error saying what failed otherwise. */
function readReply(b: Buffer, value: Buffer, nonce: Buffer): Granted {
  const top = tlv(b, 0);
  if (top.tag !== 0x30 || top.next !== b.length) throw new Error("not a TimeStampResp");
  const [status, token] = kids(b, top), code = kids(b, status)[0];
  if (code?.tag !== 0x02 || bodyOf(b, code).length !== 1) throw new Error("no PKIStatus");
  if (b[code.head] > 1) throw new Refused(`PKIStatus ${b[code.head]}`);
  if (!token) throw new Error("granted, with no token");
  const raw = Buffer.from(rawOf(b, token)), t = readToken(raw, value);
  if (t.imprintAlg !== "sha256") throw new Error("not over SHA-256");
  if (!t.nonce || !t.nonce.equals(nonce)) throw new Error("not this request's nonce");
  return { token: raw, at: t.at, by: t.by };
}
/** Whether a SigningCertificate (v1, RFC 2634 §5.4: ESSCertID, SHA-1) or SigningCertificateV2 (RFC 5035 §3: ESSCertIDv2,
 *  its hash algorithm, SHA-256 when left out) value names `cert`: its first ESSCertID is the signer's (§5.4.1), whose
 *  hash must be the certificate's and whose issuerSerial, when there is one, its issuer (a directoryName) and serial. */
function namesCert(t: Buffer, value: Tlv, v2: boolean, cert: X509Certificate): boolean {
  try {
    const first = kids(t, kids(t, value)[0])[0], parts = first ? kids(t, first) : [];
    let i = 0;
    const alg = !v2 ? "sha1" : parts[0]?.tag === 0x30 ? HASH[oidOf(t, kids(t, parts[i++])[0])] : "sha256", h = parts[i++];
    if (!alg || h?.tag !== 0x04 || !bodyOf(t, h).equals(createHash(alg).update(cert.raw).digest())) return false;
    const is = parts[i++];
    if (parts.length > i) return false;
    if (!is) return true;
    const [names, serial] = is.tag === 0x30 ? kids(t, is) : [], p = certParts(cert.raw);
    if (names?.tag !== 0x30 || serial?.tag !== 0x02 || !p.serial.equals(rawOf(t, serial))) return false;
    return kids(t, names).some((n) => n.tag === 0xa4 && p.issuer.equals(rawOf(t, kids(t, n)[0])));
  } catch { return false; }
}
/** One extension of a certificate: whether it's marked critical, and its extnValue's contents (RFC 5280 §4.1). */
function extensionOf(raw: Buffer, id: string): { critical: boolean; value: Buffer } | null {
  try {
    const tbs = kids(raw, kids(raw, tlv(raw, 0))[0]), ext = tbs.find((t) => t.tag === 0xa3);
    for (const e of ext ? kids(raw, kids(raw, ext)[0]) : []) {
      const p = kids(raw, e);
      if (oidOf(raw, p[0]) === id) return { critical: p.length === 3 && p[1].tag === 0x01 && raw[p[1].head] !== 0, value: Buffer.from(bodyOf(raw, p[p.length - 1])) };
    }
  } catch {}
  return null;
}
/** A timestamp token (a CMS SignedData over a TSTInfo, RFC 3161 §2.4.2) checked against the signature value it's for:
 *  its message imprint is that value's hash, the TSTInfo's digest is in its signed attributes, those attributes are
 *  signed by the certificate it carries (named by the ESS signing-certificate attribute), and that certificate is a
 *  time-stamping one (RFC 3161 §2.3) in date at the time it gives. Throws, with what failed, otherwise. */
function readToken(t: Buffer, value: Buffer) {
  const no = (why: string) => new Error(why);
  const info = kids(t, tlv(t, 0));
  if (oidOf(t, info[0]) !== OID.signedData || info[1]?.tag !== 0xa0) throw no("not a SignedData");
  const sd = kids(t, kids(t, info[1])[0]), encap = kids(t, sd[2]);
  if (oidOf(t, encap[0]) !== OID.tstInfo || encap[1]?.tag !== 0xa0) throw no("not a TSTInfo");
  const os = kids(t, encap[1])[0];
  if (os?.tag !== 0x04) throw no("not a TSTInfo");
  const tst = Buffer.from(bodyOf(t, os)), bag = sd.find((x, i) => i > 2 && x.tag === 0xa0), infos = sd[sd.length - 1];
  const certs = bag ? kids(t, bag).filter((x) => x.tag === 0x30).flatMap((x) => { try { return [new X509Certificate(rawOf(t, x))]; } catch { return []; } }) : [];
  if (infos.tag !== 0x31 || kids(t, infos).length !== 1) throw no("not one signer");
  const si = kids(t, kids(t, infos)[0]), sid = si[1], digestAlg = oidOf(t, kids(t, si[2])[0]), attrs = si[3];
  if (attrs?.tag !== 0xa0 || si[5]?.tag !== 0x04) throw no("no signed attributes");
  const sigAlg = oidOf(t, kids(t, si[4])[0]), hash = HASH[digestAlg], kind = sigAlg in RSA ? "rsa" : sigAlg in ECDSA ? "ec" : null;
  if (!hash || !kind) throw no("an algorithm it can't check");
  // the time server's certificate: by issuer and serial number, or by subject key identifier ([0])
  const tsa = certs.find((x) => {
    if (sid.tag === 0x30) { const [i, n] = kids(t, sid), p = certParts(x.raw); return p.issuer.equals(rawOf(t, i)) && p.serial.equals(rawOf(t, n)); }
    const ski = extensions(x.raw).get("2.5.29.14");
    try { return sid.tag === 0x80 && !!ski && bodyOf(ski, tlv(ski, 0)).equals(bodyOf(t, sid)); } catch { return false; }
  });
  if (!tsa) throw no("no time server certificate");
  // every signing-certificate attribute present, v1 and v2 alike, must name this certificate: one that names another
  // isn't outweighed by one that names it
  let type = "", digest: Buffer | null = null, named = 0, misnamed = false;
  for (const a of kids(t, attrs)) {
    const [k, set] = kids(t, a), v = set ? kids(t, set)[0] : undefined, id = oidOf(t, k);
    if (id === OID.contentType && v) type = oidOf(t, v);
    if (id === OID.messageDigest && v?.tag === 0x04) digest = Buffer.from(bodyOf(t, v));
    if (id === OID.signingCertV2 || id === OID.signingCert) {
      const values = set ? kids(t, set) : [];
      named++;
      if (!values.length || !values.every((x) => namesCert(t, x, id === OID.signingCertV2, tsa))) misnamed = true;
    }
  }
  if (type !== OID.tstInfo || !digest || !digest.equals(createHash(hash).update(tst).digest())) throw no("signed attributes that don't match the TSTInfo");
  if (!named) throw no("no signing-certificate attribute");
  if (misnamed) throw no("a signing-certificate attribute that doesn't name its certificate");
  const signed = Buffer.concat([Buffer.from([0x31]), t.subarray(attrs.start + 1, attrs.next)]);
  let holds = false;
  try { holds = tsa.publicKey.asymmetricKeyType === kind && verifyWith(hash, signed, kind === "rsa" ? { key: tsa.publicKey, padding: CRYPTO.RSA_PKCS1_PADDING } : { key: tsa.publicKey, dsaEncoding: "der" }, bodyOf(t, si[5])); } catch {}
  if (!holds) throw no("a signature that doesn't match its certificate");
  // RFC 3161 §2.3: the time server's certificate has exactly one extended key usage, id-kp-timeStamping, marked critical
  const eku = extensionOf(tsa.raw, "2.5.29.37");
  let stamping = false;
  try { const v = eku?.value, ids = v ? kids(v, tlv(v, 0)).map((x) => oidOf(v, x)) : []; stamping = !!eku?.critical && ids.length === 1 && ids[0] === OID.timeStamping; } catch {}
  if (!stamping) throw no("a certificate that isn't only for time-stamping, critically");
  // TSTInfo: version, policy, messageImprint, serialNumber, genTime, then accuracy, ordering, nonce, tsa, extensions
  const ti = kids(tst, tlv(tst, 0)), [alg, hashed] = kids(tst, ti[2]), imprintAlg = HASH[oidOf(tst, kids(tst, alg)[0])];
  if (!imprintAlg || hashed?.tag !== 0x04 || !bodyOf(tst, hashed).equals(createHash(imprintAlg).update(value).digest())) throw no("a hash that isn't this signature's");
  const at = ti[4]?.tag === 0x18 ? timeOf(tst, ti[4]) : null;
  if (!at) throw no("no time");
  if (at.getTime() < new Date(tsa.validFrom).getTime() || at.getTime() > new Date(tsa.validTo).getTime()) throw no("a certificate that wasn't in date");
  const n = ti.slice(5).find((x) => x.tag === 0x02), p = certParts(tsa.raw).subjectName;
  return { at, by: p.cn ?? p.o ?? "a time server", nonce: n ? Buffer.from(bodyOf(tst, n)) : null, imprintAlg };
}

// ── Checking ─────────────────────────────────────────────
export type SigCheck = {
  valid: boolean; coversWholeFile: boolean; changedAfter: boolean;
  signer: { name: string; email: string | null }; signedAt: string | null; reason: string | null;
  selfSigned: boolean; mine: boolean; fingerprint: string; problem: string | null;
  issuer: string | null; subFilter: string | null; // extras: who issued the certificate (never checked against an authority), and the kind of signature
  validationOnly?: boolean; // (countersigning round 2) what came after it is validation data alone (explained, below)
  timestamp?: { by: string; at: string; says: string } | null; // a trusted timestamp that checks out: who and when ("Timestamped by … at …")
};

// Just enough PDF syntax to read a signature dictionary: names, strings, nested dictionaries and arrays.
type PVal = string | Buffer | Map<string, PVal> | PVal[] | null; // a name, a string's bytes, a dictionary, an array, anything else
const SPACE = "\0\t\n\f\r ", EDGE = "()<>[]{}/%";
function skip(s: string, i: number) {
  for (; i < s.length; i++) { if (s[i] === "%") { while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++; } else if (!SPACE.includes(s[i])) break; }
  return i;
}
function pdfValue(s: string, at: number, depth = 0): [PVal, number] {
  let i = skip(s, at);
  if (depth > 16 || i >= s.length) throw new Error("pdf");
  const word = (j: number) => { while (j < s.length && !SPACE.includes(s[j]) && !EDGE.includes(s[j])) j++; return j; };
  if (s[i] === "<" && s[i + 1] === "<") {
    const map = new Map<string, PVal>();
    for (i = skip(s, i + 2); !(s[i] === ">" && s[i + 1] === ">"); i = skip(s, i)) {
      if (s[i] !== "/") throw new Error("pdf");
      const [k, j] = pdfValue(s, i, depth + 1), [v, n] = pdfValue(s, j, depth + 1);
      for (i = skip(s, n); i < s.length && s[i] !== "/" && s[i] !== ">"; i = skip(s, i)) i = pdfValue(s, i, depth + 1)[1]; // "12 0 R": the rest of a reference
      map.set(k as string, v);
    }
    return [map, i + 2];
  }
  if (s[i] === "[") {
    const arr: PVal[] = [];
    for (i = skip(s, i + 1); s[i] !== "]"; i = skip(s, i)) { const [v, j] = pdfValue(s, i, depth + 1); arr.push(v); i = j; }
    return [arr, i + 1];
  }
  if (s[i] === "(") {
    const out: number[] = [], ESC: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
    for (let open = 1, j = i + 1; j < s.length;) {
      const c = s[j++];
      if (c === "\\") {
        const e = s[j++] ?? "", oct = s.slice(j - 1, j + 2).match(/^[0-7]{1,3}/)?.[0];
        if (oct) { out.push(parseInt(oct, 8) & 0xff); j += oct.length - 1; }
        else if (e === "\r" || e === "\n") { if (e === "\r" && s[j] === "\n") j++; }
        else out.push(ESC[e] ?? e.charCodeAt(0));
      } else if (c === ")" && !--open) return [Buffer.from(out), j];
      else { if (c === "(") open++; out.push(c.charCodeAt(0)); }
    }
    throw new Error("pdf");
  }
  if (s[i] === "<") {
    const j = s.indexOf(">", i), hex = j < 0 ? "" : s.slice(i + 1, j).replace(/[^0-9a-fA-F]/g, "");
    if (j < 0) throw new Error("pdf");
    return [Buffer.from(hex.length % 2 ? hex + "0" : hex, "hex"), j + 1];
  }
  const j = word(s[i] === "/" ? i + 1 : i);
  if (j === i) throw new Error("pdf");
  return s[i] === "/" ? [s.slice(i + 1, j).replace(/#([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))), j] : [null, j];
}
const withRange = (v: PVal, depth = 0): Map<string, PVal> | null => {
  if (!(v instanceof Map) || depth > 4) return null;
  if (v.has("ByteRange")) return v;
  for (const x of v.values()) { const hit = withRange(x, depth + 1); if (hit) return hit; }
  return null;
};
// the dictionary a /ByteRange sits in, read from the object around it (the /Contents value, which can be huge, is stepped over)
function sigDict(pdf: Buffer, at: number, gap: [number, number] | null) {
  const first = gap ? Math.min(at, gap[0]) : at, from = Math.max(0, first - 16384), before = pdf.toString("latin1", from, first);
  let start = -1;
  for (const m of before.matchAll(/\d+\s+\d+\s+obj\b/g)) start = from + m.index + m[0].length;
  if (start < 0) return null;
  const text = gap ? pdf.toString("latin1", start, gap[0]) + "<>" + pdf.toString("latin1", gap[1], Math.min(pdf.length, gap[1] + 16384)) : pdf.toString("latin1", start, Math.min(pdf.length, at + 262144)); // (unframed: far enough to step over a /Contents with a timestamp in it, or Acrobat's validation data)
  try { return withRange(pdfValue(text, 0)[0]); } catch { return null; }
}
const pdfText = (b: Buffer) => tidy(b[0] === 0xfe && b[1] === 0xff ? new TextDecoder("utf-16be").decode(b.subarray(2)) : b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.toString("utf8", 3) : b.toString("latin1"), 300);
function pdfDate(s: string | null): string | null {
  const m = s?.match(/^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?\s*(?:([Z+-])(\d{2})?'?(\d{2})?)?/);
  if (!m) return null;
  const off = m[7] && m[7] !== "Z" ? (m[7] === "-" ? -1 : 1) * (Number(m[8] ?? 0) * 60 + Number(m[9] ?? 0)) : 0;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2] ?? 1) - 1, Number(m[3] ?? 1), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)) - off * 60_000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// the one signer in a CMS SignedData: the certificates it carries, what was signed (the attributes) and the signature
function readCms(b: Buffer) {
  const info = kids(b, tlv(b, 0));
  if (oidOf(b, info[0]) !== OID.signedData) throw new Error("cms");
  const sd = kids(b, kids(b, info[1])[0]), si = kids(b, kids(b, sd[sd.length - 1])[0]); // SignedData; its first SignerInfo
  const bag = sd.find((t, i) => i > 2 && t.tag === 0xa0);
  let i = 2;
  const digestAlg = oidOf(b, kids(b, si[i++])[0]), attrs = si[i].tag === 0xa0 ? si[i++] : null, sigAlg = oidOf(b, kids(b, si[i++])[0]);
  if (si[i]?.tag !== 0x04) throw new Error("cms");
  const stamps: Buffer[] = []; // its unsigned attributes' signature-time-stamp tokens
  for (const a of si[i + 1]?.tag === 0xa1 ? kids(b, si[i + 1]) : []) {
    const [k, set] = kids(b, a);
    if (set && oidOf(b, k) === OID.timeStampToken) for (const v of kids(b, set)) stamps.push(Buffer.from(rawOf(b, v)));
  }
  let digest: Buffer | null = null, at: Date | null = null;
  for (const a of attrs ? kids(b, attrs) : []) {
    const [k, set] = kids(b, a), v = set ? kids(b, set)[0] : undefined, id = oidOf(b, k);
    if (id === OID.messageDigest && v?.tag === 0x04) digest = Buffer.from(bodyOf(b, v));
    if (id === OID.signingTime && v) at = timeOf(b, v);
  }
  return {
    certs: bag ? kids(b, bag).filter((t) => t.tag === 0x30).map((t) => Buffer.from(rawOf(b, t))) : [],
    sid: si[1].tag === 0x30 ? kids(b, si[1]).map((t) => rawOf(b, t)) : null, // issuer + serial number, when that is how the signer is named
    digestAlg, sigAlg, digest, at, signature: Buffer.from(bodyOf(b, si[i])), embedded: kids(b, sd[2]).length > 1, stamps,
    // what the signature is over: the attributes re-tagged as a SET (in the message they sit under [0])
    signed: attrs && b[attrs.start + 1] !== 0x80 ? Buffer.concat([Buffer.from([0x31]), b.subarray(attrs.start + 1, attrs.next)]) : null, hasAttrs: !!attrs,
  };
}

type Found = SigCheck & { end: number; unsure: boolean }; // where its signed bytes stop; and "couldn't be checked" as opposed to "checked, and wrong"
function checkOne(pdf: Buffer, at: number, [a, b, c, d]: number[], own: string | null): Found | null {
  const len = pdf.length, gs = a + b, ge = c;
  const framed = gs < ge && gs < len && pdf[gs] === 0x3c && nameBefore(pdf, gs) === "Contents"; // (the hex string right after a /Contents key, however the name is spelled)
  const dict = sigDict(pdf, at, framed ? [gs, Math.min(ge, len)] : null);
  const name = (k: string) => { const v = dict?.get(k); return typeof v === "string" ? v : null; };
  const text = (k: string) => { const v = dict?.get(k); return Buffer.isBuffer(v) ? pdfText(v) || null : null; };
  const sub = name("SubFilter");
  if (!framed && !sub && name("Type") !== "Sig" && name("Type") !== "DocTimeStamp") return null; // the words "/ByteRange" in some other place, not a signature
  const out: Found = {
    valid: false, coversWholeFile: false, changedAfter: false, signer: { name: text("Name") ?? "Unknown signer", email: null }, signedAt: pdfDate(text("M")), reason: text("Reason"),
    selfSigned: false, mine: false, fingerprint: "", problem: null, issuer: null, subFilter: sub, timestamp: null, end: Math.min(c + d, len), unsure: false,
  };
  const bad = (problem: string) => ({ ...out, problem }), cant = (problem: string) => ({ ...out, problem, unsure: true });
  if (!framed || a !== 0 || ge > len || c + d > len) return bad(ge > len || c + d > len ? "Part of this file is missing, so this signature can't be checked." : "This signature doesn't line up with the file it's in, so it can't be checked.");
  const hex = pdf.toString("latin1", gs + 1, ge - 1).replace(/\s+/g, "");
  if (pdf[ge - 1] !== 0x3e || (at >= gs && at < ge) || !hex || hex.length % 2 || /[^0-9a-fA-F]/.test(hex)) return bad("This signature doesn't line up with the file it's in, so it can't be checked.");
  out.coversWholeFile = c + d === len;
  out.changedAfter = c + d < len;
  let s: ReturnType<typeof readCms>;
  try { s = readCms(Buffer.from(hex, "hex")); } catch { return bad("This signature's data can't be read, so it can't be checked."); }
  if (s.at) out.signedAt = s.at.toISOString();
  const certs = s.certs.flatMap((raw) => { try { const x = new X509Certificate(raw); return [{ x, w: who(x) }]; } catch { return []; } });
  const named = s.sid ? certs.filter(({ w }) => w.parts.issuer.equals(s.sid![0]) && w.parts.serial.equals(s.sid![1])) : [];
  const tries = named.length ? named : certs;
  const show = (t: (typeof certs)[number]) => {
    out.signer = { name: t.w.name || out.signer.name, email: t.w.email };
    Object.assign(out, { selfSigned: t.w.selfSigned, fingerprint: t.w.fingerprint, mine: !!own && t.w.fingerprint === own, issuer: t.w.issuer || null });
  };
  if (!tries.length) return bad("This signature doesn't carry its certificate, so the OS can't check it.");
  show(tries[0]);
  if (sub && sub !== "adbe.pkcs7.detached" && sub !== "ETSI.CAdES.detached") return cant(sub === "ETSI.RFC3161" ? "This is a timestamp on the document (ETSI.RFC3161), which the OS can't check yet." : `This is an older or unusual kind of signature (${tidy(sub, 40)}), which the OS can't check yet.`);
  const hash = HASH[s.digestAlg], kind = s.sigAlg in RSA ? "rsa" : s.sigAlg in ECDSA ? "ec" : null;
  if (!hash) return cant(cantCheck(s.digestAlg));
  if (!kind) return cant(cantCheck(s.sigAlg));
  const implied = (kind === "rsa" ? RSA : ECDSA)[s.sigAlg];
  if ((implied && implied !== hash) || s.embedded || (s.hasAttrs && !s.signed)) return cant("This signature is put together in a way the OS can't check yet.");
  const ranges = [pdf.subarray(0, gs), pdf.subarray(ge, c + d)];
  const intact = !s.hasAttrs || (!!s.digest && s.digest.equals(createHash(hash).update(ranges[0]).update(ranges[1]).digest()));
  const holds = (x: X509Certificate) => {
    try {
      if (x.publicKey.asymmetricKeyType !== kind) return false;
      const key = kind === "rsa" ? { key: x.publicKey, padding: CRYPTO.RSA_PKCS1_PADDING } : { key: x.publicKey, dsaEncoding: "der" as const };
      return s.signed ? verifyWith(hash, s.signed, key, s.signature) : createVerify(hash).update(ranges[0]).update(ranges[1]).verify(key, s.signature);
    } catch { return false; }
  };
  const signer = tries.find((t) => holds(t.x));
  if (signer) show(signer);
  else if (tries[0].x.publicKey.asymmetricKeyType !== kind) return cant(cantCheck(tries[0].x.publicKey.asymmetricKeyType === "rsa-pss" ? "1.2.840.113549.1.1.10" : s.sigAlg));
  if (!intact || (!signer && !s.hasAttrs)) return bad("This PDF was changed after it was signed: what's in the file no longer matches what was signed.");
  if (!signer) return bad("The signature doesn't match the certificate it came with, so it can't be relied on.");
  out.valid = true;
  // a trusted timestamp over the signature value: its time is when it was signed (the signer's own clock otherwise)
  let stamp: ReturnType<typeof readToken> | null = null;
  try { if (s.stamps.length) stamp = readToken(s.stamps[0], s.signature); } catch {}
  if (stamp) {
    const at = stamp.at.toISOString();
    Object.assign(out, { signedAt: at, timestamp: { by: stamp.by, at, says: `Timestamped by ${stamp.by} at ${at.replace("T", " ").replace(/\.\d+Z$/, " UTC")}` } });
  }
  // honest small print: valid means unchanged since signing, nothing more
  const notes: string[] = [], x = signer.x, when = stamp?.at.getTime() ?? s.at?.getTime();
  if (s.stamps.length && !stamp) notes.push("It carries a timestamp that doesn't check out, so its time is the signer's own clock.");
  if (hash === "sha1") notes.push("It was signed with SHA-1, an older method that's no longer considered strong.");
  if (when && (when < new Date(x.validFrom).getTime() || when > new Date(x.validTo).getTime())) notes.push("The certificate wasn't in date when this was signed.");
  if (!out.mine) notes.push(out.selfSigned ? "The signer made this certificate themselves, so nothing here confirms who they are." : `The OS doesn't check certificate authorities, so it can't confirm who issued this certificate${out.issuer ? ` (it names ${out.issuer})` : ""}.`);
  return { ...out, problem: notes.join(" ") || null };
}

// every signature dictionary in the file, in the order they were made (each one signs a longer stretch than the last).
// Found as the name token /ByteRange however it's spelled (/Byte#52ange too: src/office/pdf/pdfsyntax.ts), followed
// by its array of four numbers, read as tokens (white space and comments between them)
function scan(pdf: Buffer, own: string | null) {
  const found: Found[] = [];
  let looked = 0;
  for (const at of nameTokens(pdf, "ByteRange", 400)) {
    if (found.length >= 40) break;
    const nums = rangeAfter(pdf, nameEnd(pdf, at));
    const one = nums && ++looked ? checkOne(pdf, at, nums, own) : null;
    if (one) found.push(one);
  }
  return found.sort((x, y) => x.end - y.end);
}
// the array of four whole numbers that starts at `from` (after white space), or null
function rangeAfter(pdf: Buffer, from: number): number[] | null {
  const s = pdf.toString("latin1", from, Math.min(pdf.length, from + 256)), out: number[] = [];
  let i = skip(s, 0);
  if (s[i] !== "[") return null;
  for (i = skip(s, i + 1); i < s.length && s[i] !== "]"; i = skip(s, i)) {
    const m = /^\d{1,15}/.exec(s.slice(i, i + 16));
    if (!m || out.length >= 4) return null;
    i += m[0].length;
    if (i < s.length && !SPACE.includes(s[i]) && !EDGE.includes(s[i])) return null;
    out.push(Number(m[0]));
  }
  return s[i] === "]" && out.length === 4 ? out : null;
}
/** Every signature in a PDF, in the order they were made. `valid` means the signed bytes are unchanged and the signature matches the certificate inside it. */
export function verify(pdf: Buffer): { signed: boolean; signatures: SigCheck[] } {
  const found = scan(pdf, loadFacts()?.fingerprint ?? null);
  const signatures = found.map(({ end, unsure, ...s }, i) => {
    if (!s.valid || !s.changedAfter) return s;
    const added = found.slice(i + 1).some((l) => l.end > end && l.fingerprint)
      ? "Another signature was added after this one. What this one signed hasn't changed, but it doesn't cover what came later."
      : "Something was added to this file after it was signed. What was signed hasn't changed, but this signature doesn't cover what was added.";
    return { ...s, problem: [added, s.problem].filter(Boolean).join(" ") };
  });
  return { signed: signatures.length > 0, signatures };
}
const onlyPdf = (buf: Buffer) => { if (!buf.subarray(0, 1024).includes("%PDF-")) throw fail(400, "Only PDFs carry this kind of signature."); return buf; };
/** (Countersigning round 2) The check, with what came after a signature said for what it is: when everything added
 *  after the newest signature is validation data (the document security store, as Acrobat's Add Verification
 *  Information adds it: mdp.ts updateChanges, every change of the `dss` class), that signature says so, instead of
 *  "something was added", and isn't called changed. */
export async function explained(pdf: Buffer): Promise<{ signed: boolean; signatures: SigCheck[] }> {
  const v = verify(pdf), i = v.signatures.length - 1, s = v.signatures[i], end = scan(pdf, loadFacts()?.fingerprint ?? null)[i]?.end;
  if (!s || !s.valid || !s.changedAfter || !end) return v;
  try {
    const opts = { updateMetadata: false, ignoreEncryption: true } as never;
    const changes = updateChanges(await PDFDocument.load(pdf.subarray(0, end), opts), await PDFDocument.load(pdf, opts));
    if (changes.length && changes.every((c) => c.kind === "dss")) v.signatures[i] = { ...s, validationOnly: true, problem: "Validation data was added after it was signed (the certificates and revocation answers that check the signatures, as Acrobat's Add Verification Information adds them). What was signed hasn't changed." };
  } catch { /* (read as it was: "something was added") */ }
  return v;
}
export function verifyFile(loc: string) {
  if (extOf(parseLoc(loc)?.path ?? "") !== "pdf") throw fail(400, "Only PDFs carry this kind of signature.");
  return explained(onlyPdf(office.readBuffer(loc).buf));
}
export const verifyBody = async (req: IncomingMessage) => explained(onlyPdf(await readBody(req, OFFICE_MAX.pdf, `That's over ${mb(OFFICE_MAX.pdf)}, the most the OS checks.`)));
// shared with server/office-cac.ts (signing with a CAC on the owner's Mac): reading DER and requests, naming a certificate's holder
export { bodyOf, fail, kids, oidOf, rawOf, readBody, readJson, privateDir, tidy, tlv, who, writePrivate, HEAD_MAX };
