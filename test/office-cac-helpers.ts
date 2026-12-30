// Test identities for CAC signing, built here from RFC 5280 by hand: a root, an "ID CA" under it, and card certificates
// with the key usages a PIV card's certificates carry (the signing one: digitalSignature + nonRepudiation; the
// authentication one: digitalSignature only). RSA or P-256 keys. Nothing here comes from a real card.
import { X509Certificate, createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";

const len = (n: number) => (n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : n < 0x10000 ? [0x82, n >> 8, n & 0xff] : [0x83, n >> 16, (n >> 8) & 0xff, n & 0xff]);
export const der = (tag: number, ...parts: Uint8Array[]) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag, ...len(body.length)]), body]); };
export function oid(s: string) {
  const p = s.split(".").map(Number), out = [p[0] * 40 + p[1]];
  for (const n of p.slice(2)) { const seven = [n & 0x7f]; for (let v = Math.floor(n / 128); v; v = Math.floor(v / 128)) seven.unshift((v & 0x7f) | 0x80); out.push(...seven); }
  return der(6, Buffer.from(out));
}
const seq = (...p: Uint8Array[]) => der(0x30, ...p);
const utf8 = (s: string) => der(0x0c, Buffer.from(s, "utf8"));
const time = (d: Date) => der(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z", "latin1"));
const name = (cn: string, o = "Test Government") => seq(der(0x31, seq(oid("2.5.4.6"), der(0x13, Buffer.from("US")))), der(0x31, seq(oid("2.5.4.10"), utf8(o))), der(0x31, seq(oid("2.5.4.3"), utf8(cn))));
const ext = (id: string, value: Buffer, critical = false) => seq(oid(id), ...(critical ? [Buffer.from([1, 1, 0xff])] : []), der(0x04, value));

export type Who = { cert: X509Certificate; der: Buffer; key: KeyObject; pem: string };
export type Usage = "sign" | "auth" | "ca" | "none";
let serial = 0x1000;
/** A certificate for `cn`, signed by `by` (or itself). */
export function issue(cn: string, o: { by?: Who; usage?: Usage; kind?: "rsa" | "ec"; aia?: string[]; email?: string; days?: number; from?: number; eku?: string[]; ekuCritical?: boolean; bits?: number; org?: string } = {}): Who {
  const pair = o.kind === "ec" ? generateKeyPairSync("ec", { namedCurve: "P-256" }) : generateKeyPairSync("rsa", { modulusLength: o.bits ?? 2048 });
  const signer = o.by?.key ?? pair.privateKey, ecSigner = signer.asymmetricKeyType === "ec";
  const alg = ecSigner ? seq(oid("1.2.840.10045.4.3.2")) : seq(oid("1.2.840.113549.1.1.11"), Buffer.from([5, 0]));
  const usage = o.usage ?? "sign", now = Date.now() + (o.from ?? 0) * 86_400_000;
  const exts: Buffer[] = [];
  if (usage === "ca") exts.push(ext("2.5.29.19", seq(Buffer.from([1, 1, 0xff])), true), ext("2.5.29.15", der(3, Buffer.from([1, 0x06])), true)); // keyCertSign + cRLSign
  if (usage === "sign") exts.push(ext("2.5.29.15", der(3, Buffer.from([6, 0xc0])), true)); // digitalSignature + nonRepudiation
  if (usage === "auth") exts.push(ext("2.5.29.15", der(3, Buffer.from([7, 0x80])), true)); // digitalSignature only (PIV authentication)
  if (o.email) exts.push(ext("2.5.29.17", seq(der(0x81, Buffer.from(o.email)))));
  if (o.eku?.length) exts.push(ext("2.5.29.37", seq(...o.eku.map((e) => oid(e))), o.ekuCritical ?? true)); // extended key usage (RFC 3161 §2.3: a time server's is critical)
  if (o.aia?.length) exts.push(ext("1.3.6.1.5.5.7.1.1", seq(...o.aia.map((u) => seq(oid("1.3.6.1.5.5.7.48.2"), der(0x86, Buffer.from(u)))))));
  const issuer = o.by ? Buffer.from(subjectOf(o.by.der)) : name(cn, o.org);
  const tbs = seq(
    der(0xa0, Buffer.from([2, 1, 2])), der(2, Buffer.from([(serial >> 8) & 0x7f, serial++ & 0xff])), alg, issuer,
    seq(time(new Date(now - 86_400_000)), time(new Date(now + (o.days ?? 365) * 86_400_000))), name(cn, o.org),
    pair.publicKey.export({ type: "spki", format: "der" }), ...(exts.length ? [der(0xa3, seq(...exts))] : []),
  );
  const sig = sign("sha256", tbs, ecSigner ? { key: signer, dsaEncoding: "der" } : signer);
  const raw = seq(tbs, alg, der(3, Buffer.concat([Buffer.from([0]), sig])));
  const cert = new X509Certificate(raw);
  return { cert, der: raw, key: pair.privateKey, pem: cert.toString() };
}
// the subject Name's DER, cut out of a certificate (tbs: [0] version, serial, algorithm, issuer, validity, subject)
function subjectOf(raw: Buffer) {
  const at = (b: Buffer, p: number) => { let n = b[p + 1], h = p + 2; if (n & 0x80) { const k = n & 0x7f; n = 0; for (let i = 0; i < k; i++) n = n * 256 + b[h + i]; h += k; } return { head: h, next: h + n }; };
  const cert = at(raw, 0), tbs = at(raw, cert.head);
  let p = tbs.head;
  for (let i = 0; i < 5; i++) p = at(raw, p).next;
  return raw.subarray(p, at(raw, p).next);
}
export const fingerprint = (w: Who) => createHash("sha256").update(w.der).digest("hex");

/** A root, an ID CA under it, and the owner's card: its signing certificate, its PIV authentication one, and an EC card. */
export function dodLike(aia = "http://127.0.0.1:9/ID_CA.cer") {
  const root = issue("Test Root CA 3", { usage: "ca", days: 3650 });
  const ca = issue("TEST ID CA-99", { by: root, usage: "ca", days: 1500 });
  const card = issue("BALDWIN.MORGAN.Q.1234567890", { by: ca, usage: "sign", email: "morgan.q.baldwin.mil@mail.test", aia: [aia] });
  const auth = issue("BALDWIN.MORGAN.Q.1234567890", { by: ca, usage: "auth" });
  const ec = issue("BALDWIN.MORGAN.Q.1234567890", { by: ca, usage: "sign", kind: "ec" });
  return { root, ca, card, auth, ec };
}
