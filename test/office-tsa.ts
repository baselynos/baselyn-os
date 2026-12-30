// A stand-in RFC 3161 time server for the signing tests, built here from RFC 3161 and RFC 5816 with node:crypto and the
// tests' own DER code (office-cac-helpers.ts): a root, a CA under it and a time-stamping certificate (critical extended
// key usage id-kp-timeStamping), RSA 4096 with long AIA links so a token is the size of a real one. It answers a
// TimeStampReq with a TimeStampResp whose token signs a TSTInfo (the request's imprint and nonce, the time now), the
// signed attributes holding the content type, the TSTInfo's digest and both signing-certificate attributes naming its
// certificate with issuer and serial (SigningCertificate's SHA-1 ESSCertID and SigningCertificateV2's SHA-256
// ESSCertIDv2), as DigiCert's own does. `mode` makes it go wrong in one way at a time. Nothing here reads the server's code.
import { createServer, type IncomingMessage } from "node:http";
import { createHash, sign as signWith } from "node:crypto";
import { der, issue, oid, type Who } from "./office-cac-helpers.ts";

export type TsaMode =
  | "ok" | "drop" | "slow" | "status" | "imprint" | "nonce" | "signature" | "type" | "huge" | "eku" | "elsewhere" | "fat"
  | "ekuMore" | "ekuSoft" | "essV1" | "essV2" | "essSerial" | "essNone" | "essV2Only" | "creds";
export const TIME_STAMPING = "1.3.6.1.5.5.7.3.8";
export const TSA_NAME = "Stand-in Timestamp Responder 2026";
const OID = {
  signedData: "1.2.840.113549.1.7.2", tstInfo: "1.2.840.113549.1.9.16.1.4", contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4", signingCertV2: "1.2.840.113549.1.9.16.2.47", signingCert: "1.2.840.113549.1.9.16.2.12", sha256: "2.16.840.1.101.3.4.2.1",
  sha256Rsa: "1.2.840.113549.1.1.11",
};
const seq = (...p: Uint8Array[]) => der(0x30, ...p), set = (...p: Uint8Array[]) => der(0x31, ...p), NULL = Buffer.from([5, 0]);

// ── DER, read by hand ──
type T = { tag: number; start: number; head: number; end: number };
function tlv(b: Buffer, at: number): T {
  let n = b[at + 1], head = at + 2;
  if (n & 0x80) { const k = n & 0x7f; n = 0; for (let i = 0; i < k; i++) n = n * 256 + b[head + i]; head += k; }
  return { tag: b[at], start: at, head, end: head + n };
}
const kids = (b: Buffer, t: T) => { const out: T[] = []; for (let p = t.head; p < t.end;) { const k = tlv(b, p); out.push(k); p = k.end; } return out; };
const raw = (b: Buffer, t: T) => Buffer.from(b.subarray(t.start, t.end)), body = (b: Buffer, t: T) => Buffer.from(b.subarray(t.head, t.end));

/** What a TimeStampReq asked: its imprint's algorithm (DER) and hash, its nonce, whether it wants the certificate. */
export function readQuery(q: Buffer) {
  const top = tlv(q, 0), parts = kids(q, top), [alg, hashed] = kids(q, parts[1]);
  const nonce = parts.slice(2).find((t) => t.tag === 0x02), certReq = parts.slice(2).find((t) => t.tag === 0x01);
  return { whole: top.end === q.length, version: body(q, parts[0]), alg: raw(q, alg), hash: body(q, hashed), nonce: nonce ? body(q, nonce) : null, certReq: certReq ? q[certReq.head] === 0xff : false, parts: parts.length };
}
function issuerSerial(cert: Buffer) { const tbs = kids(cert, kids(cert, tlv(cert, 0))[0]); return seq(raw(cert, tbs[3]), raw(cert, tbs[1])); }
// an ESS IssuerSerial: the issuer as a GeneralName (directoryName [4]), and the serial (or another one)
function essIssuerSerial(cert: Buffer, serial?: Buffer) { const tbs = kids(cert, kids(cert, tlv(cert, 0))[0]); return seq(seq(der(0xa4, raw(cert, tbs[3]))), serial ?? raw(cert, tbs[1])); }
const genTime = (d: Date) => der(0x18, Buffer.from(d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z", "latin1"));

export type Tsa = {
  url: string; host: string; mode: TsaMode; asked: number; queries: Buffer[]; types: string[]; tokens: Buffer[]; lastAt: Date | null;
  chain: Who[]; close: () => Promise<void>;
};

/** The stand-in, listening on 127.0.0.1. */
export async function standInTsa(): Promise<Tsa> {
  // (AIA links as long as a real CA's AIA, CRL and policy extensions together: a token comes out about 6.7 KB, a real one's size)
  const long = (n: number) => ["cacerts", "crl3", "crl4", "ocsp"].map((h) => `http://${h}.stand-in-certificate-authority.test/repository/StandInTrustedG4TimeStampingRSA4096SHA256-2026-CA${n}/${h}.crt`);
  const root = issue("Stand-in Trusted Root G4", { usage: "ca", days: 3650, bits: 4096, org: "Stand-in Inc", aia: long(1) });
  const ca = issue("Stand-in Trusted G4 TimeStamping RSA4096 SHA256 2026 CA1", { by: root, usage: "ca", days: 2000, bits: 4096, org: "Stand-in Inc", aia: long(2) });
  const leaf = issue(TSA_NAME, { by: ca, usage: "none", eku: [TIME_STAMPING], days: 400, bits: 4096, org: "Stand-in Inc", aia: long(3) });
  const plain = issue("Stand-in Not A Time Server", { by: ca, usage: "sign", days: 400, org: "Stand-in Inc" }); // no timeStamping usage
  const more = issue("Stand-in Timestamp And Mail", { by: ca, usage: "none", eku: [TIME_STAMPING, "1.3.6.1.5.5.7.3.4"], days: 400, org: "Stand-in Inc" }); // critical, but not only time-stamping
  const soft = issue("Stand-in Timestamp Not Critical", { by: ca, usage: "none", eku: [TIME_STAMPING], ekuCritical: false, days: 400, org: "Stand-in Inc" });
  let serial = 1;
  const tsa: Tsa = {
    url: "", host: "", mode: "ok", asked: 0, queries: [], types: [], tokens: [], lastAt: null, chain: [leaf, ca, root],
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
  /** The TimeStampResp for a query, as `mode` makes it. */
  function answer(query: Buffer): Buffer {
    const q = readQuery(query);
    if (tsa.mode === "status") return seq(seq(der(2, Buffer.from([2])), seq(der(0x0c, Buffer.from("request not accepted"))), der(3, Buffer.from([7, 0x80])))); // rejection, badAlg
    const hash = tsa.mode === "imprint" ? createHash("sha256").update("something else").digest() : q.hash;
    const nonce = tsa.mode === "nonce" ? Buffer.from([0x41, 1, 2, 3, 4, 5, 6, 7]) : q.nonce;
    const at = new Date(Math.floor(Date.now() / 1000) * 1000);
    tsa.lastAt = at;
    const tst = seq(
      der(2, Buffer.from([1])), oid("2.16.840.1.114412.7.1"), seq(q.alg, der(4, hash)), der(2, Buffer.from([0x10, (serial >> 8) & 0xff, serial++ & 0xff])), genTime(at),
      seq(der(2, Buffer.from([1]))), ...(nonce ? [der(2, nonce)] : []),
    );
    const signer = tsa.mode === "eku" ? plain : tsa.mode === "ekuMore" ? more : tsa.mode === "ekuSoft" ? soft : leaf;
    const certHash = (alg: string, wrong: boolean) => createHash(alg).update(wrong ? ca.der : signer.der).digest();
    const v1 = seq(oid(OID.signingCert), set(seq(seq(seq(der(4, certHash("sha1", tsa.mode === "essV1")), essIssuerSerial(signer.der))))));
    const v2 = seq(oid(OID.signingCertV2), set(seq(seq(seq(der(4, certHash("sha256", tsa.mode === "essV2")), essIssuerSerial(signer.der, tsa.mode === "essSerial" ? Buffer.from([2, 2, 0x7f, 0x7f]) : undefined))))));
    const attrs = [
      seq(oid(OID.contentType), set(oid(OID.tstInfo))),
      seq(oid(OID.messageDigest), set(der(4, createHash("sha256").update(tst).digest()))),
      ...(tsa.mode === "essNone" ? [] : tsa.mode === "essV2Only" ? [v2] : [v1, v2]),
    ].sort(Buffer.compare);
    const sig = signWith("sha256", set(...attrs), signer.key);
    if (tsa.mode === "signature") sig[sig.length - 3] ^= 0x5a;
    const certs = tsa.mode === "fat" ? Array.from({ length: 6 }, () => [signer, ca, root]).flat() : [signer, ca, root];
    const si = seq(der(2, Buffer.from([1])), issuerSerial(signer.der), seq(oid(OID.sha256), NULL), der(0xa0, ...attrs), seq(oid(OID.sha256Rsa), NULL), der(4, sig));
    const sd = seq(der(2, Buffer.from([3])), set(seq(oid(OID.sha256), NULL)), seq(oid(OID.tstInfo), der(0xa0, der(4, tst))), der(0xa0, ...certs.map((c) => c.der)), set(si));
    const token = seq(oid(OID.signedData), der(0xa0, sd));
    tsa.tokens.push(token);
    return seq(seq(der(2, Buffer.from([0]))), token); // granted
  }
  const read = (req: IncomingMessage) => new Promise<Buffer>((done) => { const c: Buffer[] = []; req.on("data", (x) => c.push(x)); req.on("end", () => done(Buffer.concat(c))); });
  const server = createServer(async (req, res) => {
    tsa.asked++;
    tsa.types.push(String(req.headers["content-type"] ?? ""));
    const query = await read(req);
    tsa.queries.push(query);
    if (tsa.mode === "drop") { req.socket.destroy(); return; }
    if (tsa.mode === "slow") return; // never answers (closed with the server)
    if (tsa.mode === "elsewhere") { res.writeHead(307, { location: `http://127.0.0.2:${(server.address() as { port: number }).port}/` }).end(); return; }
    if (tsa.mode === "creds") { res.writeHead(307, { location: `http://%FF@${tsa.host}/` }).end(); return; } // the same host, with a user name node can't decode
    if (tsa.mode === "huge") { res.writeHead(200, { "content-type": "application/timestamp-reply" }).end(Buffer.alloc(70 * 1024, 0x30)); return; }
    const reply = answer(query);
    res.writeHead(200, { "content-type": tsa.mode === "type" ? "text/html" : "application/timestamp-reply" }).end(reply);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  tsa.host = `127.0.0.1:${(server.address() as { port: number }).port}`;
  tsa.url = `http://${tsa.host}/`;
  return tsa;
}

/** A port on 127.0.0.1 nothing listens on. */
export function closedPort(): Promise<number> {
  return new Promise((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
}

/** The timestamp tokens in a CMS SignedData's (first) SignerInfo's unsigned attributes, and its signature value. */
export function tokensIn(cms: Buffer): { signature: Buffer; tokens: Buffer[] } {
  const sd = kids(cms, kids(cms, kids(cms, tlv(cms, 0))[1])[0]), si = kids(cms, kids(cms, sd[sd.length - 1])[0]);
  const at = si.findIndex((t, i) => i > 3 && t.tag === 0x04), tokens: Buffer[] = [];
  for (const a of si[at + 1]?.tag === 0xa1 ? kids(cms, si[at + 1]) : []) {
    const [k, v] = kids(cms, a);
    if (raw(cms, k).equals(oid("1.2.840.113549.1.9.16.2.14"))) for (const x of kids(cms, v)) tokens.push(raw(cms, x));
  }
  return { signature: body(cms, si[at]), tokens };
}
/** A token's TSTInfo message imprint (the hash it's over). */
export function imprintOf(token: Buffer): Buffer {
  const sd = kids(token, kids(token, kids(token, tlv(token, 0))[1])[0]), encap = kids(token, sd[2]), os = kids(token, encap[1])[0];
  const tst = body(token, os), ti = kids(tst, tlv(tst, 0));
  return body(tst, kids(tst, ti[2])[1]);
}
/** The CMS in a signed PDF's nth signature, and its byte range, cut out by hand. */
export function cmsAt(pdf: Buffer, nth = -1) {
  const all = [...pdf.toString("latin1").matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)];
  const [a, b, c, d] = all.at(nth)!.slice(1).map(Number), hex = Buffer.from(pdf.toString("latin1", a + b + 1, c - 1), "hex");
  return { range: [a, b, c, d], cms: raw(hex, tlv(hex, 0)), room: (c - a - b - 2) / 2, gapIsContents: pdf[a + b] === 0x3c && pdf[c - 1] === 0x3e, count: all.length };
}
