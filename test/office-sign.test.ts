// Office signing against the real server: saved signature pictures, the signing certificate (made here or imported from
// a .p12), real signatures on PDFs and checking them. The private key must never come back over any route, so every
// response body in this file is kept and scanned at the end. Signatures are also checked by a second implementation
// (openssl, when it's installed) in both directions: openssl accepts what the OS signs, and the OS accepts — or plainly
// refuses — what openssl signs. pdf.js reads the signed files as a second PDF reader.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync, type ChildProcess } from "node:child_process";
import { X509Certificate, createHash, createPrivateKey } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import forge from "node-forge";
import sharp from "sharp";
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts } from "@cantoo/pdf-lib";
import { AGENT_KEY, TOKEN, logOf, sandbox, start, stop, type Box } from "./helpers.ts";
import { cmsAt, readQuery, standInTsa, tokensIn, TSA_NAME, type Tsa } from "./office-tsa.ts";
import { FEATURE_OFF } from "../src/lib/instance-defs.ts";
import { fileLoc, libLoc } from "../src/lib/office.ts";
import { appearanceLook } from "../src/office/pdf/form.ts";

let box: Box, srv: ChildProcess, tsa: Tsa; // tsa: a stand-in time server (office-tsa.ts): every signature here is timestamped by it
let proj = "", code = "", outside = "", certDir = "", sigDir = "", tmp = "";
const DOCS = fileLoc("p:night-school", "Docs");
const q = (o: Record<string, string | number>) => new URLSearchParams(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]))).toString();
const mode = (p: string) => statSync(p).mode & 0o777;
const ME = { name: "Morgan Baldwin", email: "bruce@bruceworks.test" };

// every body the server sends back in this file; the last test proves the key is in none of them
const seen: string[] = [];
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const bin = body instanceof Uint8Array;
  const r = await fetch(box.base + path, {
    method, headers: { cookie: `bwos=${TOKEN}`, ...(body !== undefined && !bin ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : bin ? body : JSON.stringify(body),
  });
  const buf = Buffer.from(await r.arrayBuffer());
  seen.push(buf.toString("latin1"));
  let data: any = null;
  try { data = JSON.parse(buf.toString("utf8")); } catch {}
  return { status: r.status, data, buf, headers: r.headers };
}
const get = (p: string) => call("GET", p), post = (p: string, b?: unknown) => call("POST", p, b ?? {}), del = (p: string) => call("DELETE", p);
const signIt = (pdf: Uint8Array, o: Record<string, string | number> = {}) => post(`/os/api/office/sign?${q({ folder: DOCS, name: "Agreement.pdf", ...o })}`, pdf);
const check = async (pdf: Uint8Array) => (await post("/os/api/office/verify", pdf)).data;
const onDisk = (name: string) => readFileSync(join(proj, "Docs", name));

async function pdfDoc(text = "Agreement") {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([612, 792]).drawText(text, { x: 72, y: 700, size: 18, font });
  doc.addPage([612, 792]).drawText("Signed here", { x: 72, y: 140, size: 12, font });
  return doc;
}
const plainPdf = async (text?: string) => Buffer.from(await (await pdfDoc(text)).save({ useObjectStreams: false }));
const streamsPdf = async (text?: string) => Buffer.from(await (await pdfDoc(text)).save()); // object streams + an xref stream
async function formPdf() {
  const doc = await pdfDoc("Intake form"), field = doc.getForm().createTextField("Client name");
  field.addToPage(doc.getPage(0), { x: 72, y: 600, width: 240, height: 24 });
  field.setText("Night School LLC");
  return Buffer.from(await doc.save());
}

// the pieces of the nth signature, cut out of the file by hand (not with the server's code)
function parts(pdf: Buffer, nth = -1) {
  const all = [...pdf.toString("latin1").matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)];
  const [a, b, c, d] = all.at(nth)!.slice(1).map(Number), der = Buffer.from(pdf.toString("latin1", b + 1, c - 1), "hex");
  const n = der[1] & 0x80 ? der[1] & 0x7f : 0, len = n ? der.readUIntBE(2, n) : der[1];
  return { range: [a, b, c, d], cms: der.subarray(0, 2 + n + len), content: Buffer.concat([pdf.subarray(a, a + b), pdf.subarray(c, c + d)]), count: all.length };
}
// the same file with a different signature spliced into the same /Contents
function resign(pdf: Buffer, cms: Buffer) {
  const { range: [, b, c] } = parts(pdf), out = Buffer.from(pdf), room = c - b - 2;
  assert.ok(cms.length * 2 <= room, "the replacement fits");
  out.write(cms.toString("hex").padEnd(room, "0"), b + 1, "latin1");
  return out;
}

// A strict look at the cross-reference data, newest section first and back through every /Prev: each object it lists
// must really start at the offset it gives. (A reader that finds otherwise has to guess, or shows a broken file.)
function xrefProblems(b: Buffer) {
  const text = b.toString("latin1"), problems: string[] = [], seen = new Map<number, [string, number, number]>(), kinds: string[] = [];
  let off: number | null = Number([...text.matchAll(/startxref\s+(\d+)\s+%%EOF/g)].at(-1)?.[1] ?? NaN);
  for (let hops = 0; off !== null && hops < 20; hops++) {
    const entries = new Map<number, [string, number, number]>();
    let dict = "";
    if (text.startsWith("xref", off)) {
      kinds.push("table");
      let p = off + 4;
      for (let m; (m = /^\s*(\d+) (\d+)\s*\n/.exec(text.slice(p, p + 40)));) {
        p += m[0].length;
        for (let i = 0; i < Number(m[2]); i++, p += 20) {
          const line = text.slice(p, p + 20);
          if (!/^\d{10} \d{5} [nf][ \r][\r\n]$/.test(line)) problems.push(`bad xref line ${JSON.stringify(line)}`);
          entries.set(Number(m[1]) + i, [line[17], Number(line.slice(0, 10)), Number(line.slice(11, 16))]);
        }
      }
      dict = /^\s*trailer\s*<<([\s\S]*?)>>\s*startxref/.exec(text.slice(p, p + 2000))?.[1] ?? "";
      if (!dict) problems.push("no trailer after the xref table");
    } else {
      const m = /^\d+ \d+ obj\s*<<([\s\S]*?)>>\s*stream\r?\n/.exec(text.slice(off, off + 2000));
      if (!m || !/\/Type\s*\/XRef/.test(m[1])) { problems.push(`startxref ${off} points at neither an xref table nor an xref stream`); break; }
      kinds.push("stream");
      dict = m[1];
      const raw = b.subarray(off + m[0].length, off + m[0].length + Number(/\/Length (\d+)/.exec(dict)![1])), data = /FlateDecode/.test(dict) ? inflateSync(raw) : raw;
      const w = /\/W\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(dict)!.slice(1).map(Number), size = Number(/\/Size (\d+)/.exec(dict)![1]);
      const index = /\/Index\s*\[([^\]]*)\]/.exec(dict)?.[1].trim().split(/\s+/).map(Number) ?? [0, size];
      let p = 0;
      for (let k = 0; k < index.length; k += 2) for (let i = 0; i < index[k + 1]; i++) {
        const f = w.map((n) => { const v = n ? data.readUIntBE(p, n) : 1; p += n; return v; });
        entries.set(index[k] + i, [["f", "n", "c"][f[0]], f[1], f[2]]);
      }
      if (p !== data.length) problems.push("the xref stream's length doesn't match its index");
    }
    for (const [num, e] of entries) {
      if (seen.has(num)) continue;
      seen.set(num, e);
      if (e[0] === "n" && !new RegExp(`^${num} ${e[2]} obj\\b`).test(text.slice(e[1], e[1] + 30))) problems.push(`object ${num} isn't at ${e[1]}`);
    }
    const prev = /\/Prev (\d+)/.exec(dict);
    off = prev ? Number(prev[1]) : null;
  }
  for (const [num, e] of seen) if (e[0] === "c" && seen.get(e[1])?.[0] !== "n") problems.push(`object ${num} is in object stream ${e[1]}, which isn't there`);
  return { problems, kinds, objects: seen.size };
}

const OPENSSL = (() => {
  for (const bin of ["/opt/homebrew/bin/openssl", "/usr/local/bin/openssl", "openssl"]) { try { if (/^OpenSSL [3-9]/.test(execFileSync(bin, ["version"], { encoding: "utf8" }))) return bin; } catch {} }
  return null;
})();
const ssl = (...args: string[]) => spawnSync(OPENSSL!, args, { encoding: "utf8" });
// someone else's identity, made by openssl: a self-signed certificate and its key
function outsider(id: string, keyArgs: string[], cn: string) {
  const key = join(tmp, `${id}.key`), crt = join(tmp, `${id}.crt`);
  const r = ssl("req", "-x509", "-nodes", ...keyArgs, "-keyout", key, "-out", crt, "-days", "30", "-subj", `/CN=${cn}/emailAddress=${id}@elsewhere.test`);
  assert.equal(r.status, 0, r.stderr);
  return { key, crt };
}
function opensslSign(content: Buffer, who: { key: string; crt: string }, ...extra: string[]) {
  const input = join(tmp, "content.bin"), out = join(tmp, "out.der");
  writeFileSync(input, content);
  const r = ssl("cms", "-sign", "-binary", "-in", input, "-signer", who.crt, "-inkey", who.key, "-outform", "DER", "-out", out, ...extra);
  assert.equal(r.status, 0, r.stderr);
  return readFileSync(out);
}

// a .p12 like one a certificate authority hands out: a key, its certificate, and the authority's certificate
function p12(password: string, o: { key?: boolean; expired?: boolean } = {}) {
  const pki = forge.pki, ca = pki.rsa.generateKeyPair(2048), leaf = pki.rsa.generateKeyPair(2048), day = 86_400_000;
  const make = (pub: forge.pki.PublicKey, subject: string, issuer: string, signer: forge.pki.PrivateKey, isCa: boolean, serial: string) => {
    const c = pki.createCertificate();
    c.publicKey = pub;
    c.serialNumber = serial;
    c.validity.notBefore = new Date(Date.now() - 30 * day);
    c.validity.notAfter = new Date(Date.now() + (o.expired && !isCa ? -day : 365 * day));
    c.setSubject([{ name: "commonName", value: subject }, ...(isCa ? [] : [{ name: "emailAddress", value: "pat@client.test" }])]);
    c.setIssuer([{ name: "commonName", value: issuer }]);
    c.setExtensions([{ name: "basicConstraints", cA: isCa }, { name: "keyUsage", digitalSignature: true, nonRepudiation: true, keyCertSign: isCa }]);
    c.sign(signer as forge.pki.rsa.PrivateKey, forge.md.sha256.create());
    return c;
  };
  const root = make(ca.publicKey, "Test Signing Authority", "Test Signing Authority", ca.privateKey, true, "01");
  const mine = make(leaf.publicKey, "Pat Imported", "Test Signing Authority", ca.privateKey, false, "0a1b2c");
  const asn = forge.pkcs12.toPkcs12Asn1(o.key === false ? null : leaf.privateKey, [mine, root], password, { algorithm: "3des" });
  return { b64: Buffer.from(forge.asn1.toDer(asn).getBytes(), "binary").toString("base64"), leafKeyPem: pki.privateKeyToPem(leaf.privateKey) };
}

before(async () => {
  box = await sandbox();
  const biz = join(box.dir, "nas", "20 - Business");
  proj = join(biz, "Night School");
  code = join(box.dir, "code");
  outside = join(box.dir, "outside");
  tmp = mkdtempSync(join(box.dir, "scratch-"));
  certDir = join(box.dir, "data", "office", "cert");
  sigDir = join(box.dir, "data", "office", "signatures");
  for (const d of [join(proj, "Docs"), join(proj, "Files"), code, outside, join(box.library, "Documents")]) mkdirSync(d, { recursive: true });
  symlinkSync(outside, join(proj, "Docs", "leak"));
  writeFileSync(join(proj, "Docs", "notes.docx"), "PK\u0003\u0004 not a pdf");
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.projects = { roots: [{ path: biz, kind: "mine" }] };
  cfg.workspaces = [{ name: "code", path: code }];
  cfg.library.sources = [{ id: "watched", name: "Watched", path: outside, agent: "codex" }];
  tsa = await standInTsa();
  cfg.office = { timestampUrl: tsa.url };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_NAS_ROOT: join(box.dir, "no-nas") });
});
after(async () => { if (srv) await stop(srv); await tsa?.close(); });

test("signature pictures: saved, listed, served back byte for byte, capped, private on disk", async () => {
  const png = await sharp({ create: { width: 320, height: 120, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const small = await sharp({ create: { width: 90, height: 60, channels: 4, background: { r: 20, g: 20, b: 20, alpha: 1 } } }).png().toBuffer();
  assert.deepEqual((await get("/os/api/office/signatures")).data, { items: [] });

  const a = await post(`/os/api/office/signatures?${q({ kind: "signature", name: "  Full\u0007 signature  " })}`, png);
  const b = await post(`/os/api/office/signatures?${q({ kind: "initials" })}`, small);
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.deepEqual([a.data.kind, a.data.name, a.data.width, a.data.height], ["signature", "Full signature", 320, 120]);
  assert.deepEqual([b.data.kind, b.data.name, b.data.width, b.data.height], ["initials", "Initials", 90, 60]);
  assert.match(a.data.id, /^[a-f0-9]{16}$/);
  assert.ok(Math.abs(Date.parse(a.data.createdAt) - Date.now()) < 60_000);
  assert.deepEqual((await get("/os/api/office/signatures")).data.items, [a.data, b.data]);

  const pic = await get(`/os/api/office/signatures/${a.data.id}`);
  assert.equal(pic.status, 200);
  assert.deepEqual(pic.buf, png, "the same bytes come back");
  assert.equal(pic.headers.get("content-type"), "image/png");
  assert.equal(pic.headers.get("cache-control"), "no-store");
  assert.match(pic.headers.get("content-security-policy") ?? "", /sandbox/);

  // private on disk
  assert.deepEqual([mode(sigDir), mode(join(sigDir, `${a.data.id}.png`)), mode(join(sigDir, "index.json"))], [0o700, 0o600, 0o600]);
  assert.deepEqual(readdirSync(sigDir).sort(), [`${a.data.id}.png`, `${b.data.id}.png`, "index.json"].sort(), "no temp files left behind");

  // what isn't a PNG, is too big, or has a made-up kind or id is refused and nothing is kept
  const jpeg = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).jpeg().toBuffer();
  for (const [body, kind, status, say] of [
    [jpeg, "signature", 400, /PNG/], [new TextEncoder().encode("<svg onload=alert(1)>"), "signature", 400, /PNG/], [png.subarray(0, 20), "signature", 400, /PNG/],
    [png, "stamp", 400, /signature or initials/], [Buffer.concat([png, Buffer.alloc(1024 * 1024)]), "signature", 413, /1 MB/],
  ] as const) {
    const r = await post(`/os/api/office/signatures?${q({ kind })}`, body);
    assert.equal(r.status, status, JSON.stringify(r.data));
    assert.match(r.data.error, say);
  }
  for (const id of ["nope", "0123456789abcdef", "..%2Findex.json", "%2e%2e%2f%2e%2e%2fcert%2fkey.pem", `${a.data.id}.png`]) {
    assert.equal((await get(`/os/api/office/signatures/${id}`)).status, 404, id);
    assert.equal((await del(`/os/api/office/signatures/${id}`)).status, 404, id);
  }
  assert.equal(readdirSync(sigDir).length, 3);

  // twenty at most, then a plain refusal
  for (let i = 2; i < 20; i++) assert.equal((await post(`/os/api/office/signatures?${q({ kind: "initials", name: `n${i}` })}`, small)).status, 200);
  const over = await post(`/os/api/office/signatures?${q({ kind: "signature" })}`, png);
  assert.equal(over.status, 409);
  assert.match(over.data.error, /20 signatures/);
  assert.equal((await get("/os/api/office/signatures")).data.items.length, 20);

  // deleting makes room; the picture is gone from disk
  assert.deepEqual((await del(`/os/api/office/signatures/${b.data.id}`)).data, { ok: true });
  assert.ok(!existsSync(join(sigDir, `${b.data.id}.png`)));
  assert.equal((await get(`/os/api/office/signatures/${b.data.id}`)).status, 404);
  const items = (await get("/os/api/office/signatures")).data.items;
  assert.equal(items.length, 19);
  assert.ok(!items.some((s: any) => s.id === b.data.id));
  assert.equal((await post(`/os/api/office/signatures?${q({ kind: "signature" })}`, png)).status, 200);
});

test("certificate: none, made once, replaced only when asked, private on disk, removed", async () => {
  assert.deepEqual((await get("/os/api/office/cert")).data, { exists: false });
  const early = await signIt(await plainPdf());
  assert.equal(early.status, 409);
  assert.match(early.data.error, /no signing certificate yet/);
  assert.equal(early.data.needsCert, true);

  for (const bad of [{ name: "", email: ME.email }, { name: "x".repeat(81), email: ME.email }, { name: "Bruce", email: "not-an-email" }, { name: "Bruce", email: "a@b" }, { name: "Bruce" }, { email: ME.email }, { name: 7, email: ME.email }]) {
    assert.equal((await post("/os/api/office/cert", bad)).status, 400, JSON.stringify(bad));
  }
  assert.ok(!existsSync(certDir) || !readdirSync(certDir).length);

  const made = await post("/os/api/office/cert", ME);
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.deepEqual(Object.keys(made.data).sort(), ["createdAt", "email", "exists", "fingerprint", "imported", "issuer", "name", "notAfter", "selfSigned"]);
  assert.deepEqual([made.data.exists, made.data.name, made.data.email, made.data.selfSigned, made.data.issuer, made.data.imported], [true, ME.name, ME.email, true, ME.name, false]);
  assert.match(made.data.fingerprint, /^[a-f0-9]{64}$/);
  assert.ok(Math.abs(Date.parse(made.data.createdAt) - Date.now()) < 60_000);
  const years = (Date.parse(made.data.notAfter) - Date.now()) / (365.25 * 86_400_000);
  assert.ok(years > 4.99 && years < 5.01, `five years (${years})`);
  assert.deepEqual((await get("/os/api/office/cert")).data, made.data);

  // on disk: a directory only he can open, files only he can read, nothing half-written
  assert.equal(mode(certDir), 0o700);
  assert.deepEqual(readdirSync(certDir).sort(), ["cert.pem", "key.pem", "meta.json"]);
  for (const f of ["cert.pem", "key.pem", "meta.json"]) assert.equal(mode(join(certDir, f)), 0o600, f);
  // the certificate is what was asked for, and it belongs to that key
  const x = new X509Certificate(readFileSync(join(certDir, "cert.pem")));
  assert.match(x.subject, /CN=Morgan Baldwin/);
  assert.match(x.subject, /emailAddress=bruce@bruceworks\.test/);
  assert.equal(x.issuer, x.subject);
  assert.ok(x.verify(x.publicKey), "self-signed");
  assert.ok(x.checkPrivateKey(createPrivateKey(readFileSync(join(certDir, "key.pem")))));
  assert.deepEqual([x.publicKey.asymmetricKeyType, x.publicKey.asymmetricKeyDetails?.modulusLength, x.ca], ["rsa", 2048, false]);
  assert.deepEqual(x.keyUsage, undefined, "no extended key usage that would narrow what it can sign");
  assert.match(x.subjectAltName ?? "", /email:bruce@bruceworks\.test/);
  assert.equal(x.fingerprint256.replace(/:/g, "").toLowerCase(), made.data.fingerprint);
  if (OPENSSL) {
    const text = ssl("x509", "-in", join(certDir, "cert.pem"), "-noout", "-text").stdout;
    assert.match(text, /Signature Algorithm: sha256WithRSAEncryption/);
    assert.match(text, /X509v3 Key Usage: critical\s+Digital Signature, Non Repudiation/);
  }

  // a second one is refused unless he says replace
  const again = await post("/os/api/office/cert", { name: "Someone Else", email: "else@example.test" });
  assert.equal(again.status, 409);
  assert.match(again.data.error, /already a signing certificate/);
  assert.equal((await get("/os/api/office/cert")).data.fingerprint, made.data.fingerprint);
  const replaced = await post("/os/api/office/cert", { name: "José Ñandú", email: ME.email, replace: true });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.data));
  assert.equal(replaced.data.name, "José Ñandú", "a name with accents survives");
  assert.notEqual(replaced.data.fingerprint, made.data.fingerprint);

  assert.deepEqual((await del("/os/api/office/cert")).data, { ok: true });
  assert.deepEqual(readdirSync(certDir), []);
  assert.deepEqual((await get("/os/api/office/cert")).data, { exists: false });
  assert.deepEqual((await del("/os/api/office/cert")).data, { ok: true }, "removing nothing is fine");
});

test("certificate: his own .p12 is imported with the right password and refused plainly otherwise", async () => {
  const good = p12("correct horse"), url = "/os/api/office/cert/import";
  const wrong = await post(url, { p12: good.b64, password: "wrong" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /password doesn't open/);
  assert.equal((await post(url, { p12: good.b64 })).status, 400, "no password");
  const keyless = await post(url, { p12: p12("pw", { key: false }).b64, password: "pw" });
  assert.equal(keyless.status, 400);
  assert.match(keyless.data.error, /private key and its certificate/);
  const stale = await post(url, { p12: p12("pw", { expired: true }).b64, password: "pw" });
  assert.equal(stale.status, 400);
  assert.match(stale.data.error, /expired on \d{4}-\d{2}-\d{2}/);
  for (const junk of [{ p12: Buffer.from("not a p12 at all").toString("base64"), password: "x" }, { p12: "", password: "x" }, { password: "x" }, { p12: "<<<>>>", password: "x" }]) {
    assert.equal((await post(url, junk)).status, 400, JSON.stringify(junk));
  }
  const huge = await post(url, { p12: Buffer.alloc(200 * 1024 + 1, 1).toString("base64"), password: "x" });
  assert.equal(huge.status, 413);
  assert.match(huge.data.error, /200 KB/);
  assert.deepEqual((await get("/os/api/office/cert")).data, { exists: false }, "nothing was kept from any of those");

  const ok = await post(url, { p12: good.b64, password: "correct horse" });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual([ok.data.exists, ok.data.name, ok.data.email, ok.data.selfSigned, ok.data.issuer, ok.data.imported], [true, "Pat Imported", "pat@client.test", false, "Test Signing Authority", true]);
  assert.deepEqual((await get("/os/api/office/cert")).data, ok.data);
  assert.deepEqual(readdirSync(certDir).sort(), ["cert.pem", "key.pem", "meta.json"], "the .p12 and its password aren't kept");
  assert.equal(mode(join(certDir, "key.pem")), 0o600);
  assert.ok(!JSON.stringify(readFileSync(join(certDir, "meta.json"), "utf8")).includes("correct horse"));
  assert.equal((readFileSync(join(certDir, "cert.pem"), "utf8").match(/BEGIN CERTIFICATE/g) ?? []).length, 2, "his certificate and the authority's");
  assert.equal((await post(url, { p12: good.b64, password: "correct horse", replace: false })).status, 409, "replace: false never replaces");

  // it signs, the signature carries both certificates, and the check doesn't pretend to know the authority
  const r = await signIt(await plainPdf(), { name: "Imported.pdf" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const v = await check(onDisk("Imported.pdf"));
  assert.deepEqual([v.signed, v.signatures.length], [true, 1]);
  const s = v.signatures[0];
  assert.deepEqual([s.valid, s.coversWholeFile, s.changedAfter, s.selfSigned, s.mine, s.signer.name, s.signer.email, s.issuer], [true, true, false, false, true, "Pat Imported", "pat@client.test", "Test Signing Authority"]);
  assert.equal(s.problem, null, "his own certificate: nothing to warn about");
  if (OPENSSL) {
    const p = parts(onDisk("Imported.pdf")), der = join(tmp, "imported.der");
    writeFileSync(der, p.cms);
    assert.equal((ssl("pkcs7", "-inform", "DER", "-in", der, "-print_certs", "-noout").stdout.match(/subject=/g) ?? []).length, 2);
  }

  // back to a certificate made here for the rest of the file
  const mine = await post("/os/api/office/cert", { ...ME, replace: true });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.imported, false);
  // what the imported one signed is still valid, just no longer "mine"
  const later = (await check(onDisk("Imported.pdf"))).signatures[0];
  assert.deepEqual([later.valid, later.mine], [true, false]);
  assert.match(later.problem, /doesn't check certificate authorities/);
});

test("certificate: a .p12 from other software imports too (openssl: today's encryption, the older kind, an elliptic-curve key)", { skip: OPENSSL ? false : "openssl 3 isn't installed" }, async () => {
  const url = "/os/api/office/cert/import";
  const bundle = (id: string, keyArgs: string[], cn: string, ...extra: string[]) => {
    const o = outsider(id, keyArgs, cn), out = join(tmp, `${id}.p12`);
    const r = ssl("pkcs12", "-export", "-inkey", o.key, "-in", o.crt, "-out", out, "-passout", "pass:hunter2", ...extra);
    assert.equal(r.status, 0, r.stderr);
    return { p12: readFileSync(out).toString("base64"), password: "hunter2", crt: o.crt };
  };
  const verifies = (name: string, crt: string) => {
    const p = parts(onDisk(name)), der = join(tmp, "p12.der"), content = join(tmp, "p12.bin");
    writeFileSync(der, p.cms);
    writeFileSync(content, p.content);
    return ssl("cms", "-verify", "-binary", "-inform", "DER", "-in", der, "-content", content, "-CAfile", crt, "-purpose", "any", "-out", "/dev/null");
  };
  for (const [id, keyArgs, extra, keyType] of [
    ["modern", ["-newkey", "rsa:3072"], [], "rsa"], // AES-256 + PBKDF2, a SHA-256 MAC: what openssl 3 and current tools write
    ["older", ["-newkey", "rsa:2048"], ["-certpbe", "PBE-SHA1-3DES", "-keypbe", "PBE-SHA1-3DES", "-macalg", "sha1"], "rsa"], // what Keychain and Windows have written for years
    ["curve", ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"], [], "ec"],
  ] as const) {
    const b = bundle(id, [...keyArgs], `P12 ${id}`, ...extra);
    assert.equal((await post(url, { ...b, password: "hunter3" })).status, 400, `${id}: wrong password`);
    const r = await post(url, b);
    assert.equal(r.status, 200, `${id}: ${JSON.stringify(r.data)}`);
    assert.deepEqual([r.data.name, r.data.email, r.data.selfSigned, r.data.imported], [`P12 ${id}`, `${id}@elsewhere.test`, true, true]);
    assert.equal(createPrivateKey(readFileSync(join(certDir, "key.pem"))).asymmetricKeyType, keyType);
    assert.deepEqual(new X509Certificate(readFileSync(join(certDir, "cert.pem"))).raw, new X509Certificate(readFileSync(b.crt)).raw, `${id}: the certificate is kept byte for byte`);
    const signed = await signIt(await plainPdf(), { name: `By ${id}.pdf` });
    assert.equal(signed.status, 200, `${id}: ${JSON.stringify(signed.data)}`);
    const s = (await check(onDisk(signed.data.name))).signatures[0];
    assert.deepEqual([s.valid, s.coversWholeFile, s.mine, s.signer.name, s.problem], [true, true, true, `P12 ${id}`, null], id);
    const v = verifies(signed.data.name, b.crt);
    assert.equal(v.status, 0, `${id}: openssl says ${v.stderr}`);
  }
  // a key the OS can't sign with is refused before anything is replaced
  const was = (await get("/os/api/office/cert")).data;
  const ed = await post(url, bundle("edp12", ["-newkey", "ed25519"], "Ed Wards"));
  assert.equal(ed.status, 400, JSON.stringify(ed.data));
  assert.match(ed.data.error, /kind of key the OS can't sign with yet/);
  // a certificate on its own (a .cer) is not a .p12
  const cer = await post(url, { p12: new X509Certificate(readFileSync(join(tmp, "curve.crt"))).raw.toString("base64"), password: "" });
  assert.equal(cer.status, 400);
  assert.match(cer.data.error, /isn't a \.p12/);
  assert.deepEqual((await get("/os/api/office/cert")).data, was);
  assert.equal((await post("/os/api/office/cert", { ...ME, replace: true })).status, 200);
});

test("sign: a new file every time, still a PDF, the form intact, the field where it was asked", async () => {
  const before = readdirSync(join(proj, "Docs")).sort();
  const plain = await signIt(await plainPdf(), { reason: "I approve this document", location: "San Diego, CA", page: 1, x: 72, y: 100, w: 200, h: 60 });
  assert.equal(plain.status, 200, JSON.stringify(plain.data));
  assert.deepEqual([plain.data.name, plain.data.loc, plain.data.kind, plain.data.ext, plain.data.writable], ["Agreement.pdf", `${DOCS}/Agreement.pdf`, "pdf", "pdf", true]);
  const second = await signIt(await streamsPdf()); // object streams + xref stream going in, invisible signature
  const third = await signIt(await formPdf(), { name: "Agreement.pdf" });
  assert.deepEqual([second.data.name, third.data.name], ["Agreement 2.pdf", "Agreement 3.pdf"], "never over the last one");
  assert.deepEqual(readdirSync(join(proj, "Docs")).sort(), [...before, "Agreement.pdf", "Agreement 2.pdf", "Agreement 3.pdf"].sort());

  for (const name of ["Agreement.pdf", "Agreement 2.pdf", "Agreement 3.pdf"]) {
    const buf = onDisk(name), text = buf.toString("latin1");
    assert.equal(text.slice(0, 5), "%PDF-", name);
    assert.match(text, /\/ByteRange \[0 \d+ \d+ \d+\]/, name);
    assert.ok(text.includes("adbe.pkcs7.detached") && text.includes("Adobe.PPKLite"), name);
    assert.ok(!text.includes("9999999999"), "the placeholder numbers are gone");
    assert.match(text.trimEnd().slice(-40), /startxref\s+\d+\s+%%EOF$/);
    assert.equal(parts(buf).count, 1);
    const doc = await PDFDocument.load(buf, { updateMetadata: false });
    assert.equal(doc.getPageCount(), 2, name);
    assert.deepEqual(doc.getForm().getFields().filter((f) => f.constructor.name === "PDFSignature").map((f) => f.getName()), ["Signature1"], name);
    assert.equal(doc.catalog.lookup(PDFName.of("AcroForm"), PDFDict).lookup(PDFName.of("SigFlags"), PDFNumber).asNumber(), 3);
  }
  // the visible one: on the second page, at the box the editor drew; the invisible one: no size, first page
  const rectOf = async (name: string) => {
    const doc = await PDFDocument.load(onDisk(name), { updateMetadata: false }), w = doc.getForm().getSignature("Signature1").acroField.getWidgets()[0];
    return { rect: w.getRectangle(), page: doc.getPages().findIndex((p) => p.ref === w.P()), flags: w.dict.lookup(PDFName.of("F"), PDFNumber).asNumber() };
  };
  assert.deepEqual(await rectOf("Agreement.pdf"), { rect: { x: 72, y: 100, width: 200, height: 60 }, page: 1, flags: 132 });
  assert.deepEqual(await rectOf("Agreement 2.pdf"), { rect: { x: 0, y: 0, width: 0, height: 0 }, page: 0, flags: 132 });
  // the form that was there is still there, filled in
  const form = (await PDFDocument.load(onDisk("Agreement 3.pdf"), { updateMetadata: false })).getForm();
  assert.deepEqual(form.getFields().map((f) => f.getName()).sort(), ["Client name", "Signature1"]);
  assert.equal(form.getTextField("Client name").getText(), "Night School LLC");

  // into the Library too
  const lib = await post(`/os/api/office/sign?${q({ folder: libLoc("Documents"), name: 'Signed: "final"?.pdf' })}`, await plainPdf());
  assert.equal(lib.status, 200, JSON.stringify(lib.data));
  assert.doesNotMatch(lib.data.name, /[:"?]/);
  assert.ok(existsSync(join(box.library, "Documents", lib.data.name)));

  // asked for wrongly: refused in words, nothing written
  const listing = readdirSync(join(proj, "Docs")).sort();
  for (const [o, body, status, say] of [
    [{ name: "Agreement.docx" }, await plainPdf(), 400, /ending in \.pdf/], [{ name: "" }, await plainPdf(), 400, /ending in \.pdf/],
    [{ page: 2 }, await plainPdf(), 400, /page isn't in this PDF/], [{ page: -1 }, await plainPdf(), 400, /page isn't in this PDF/], [{ page: "one" }, await plainPdf(), 400, /page isn't in this PDF/],
    [{ x: 10, y: 10 }, await plainPdf(), 400, /all of x, y, w and h/], [{ x: 10, y: 10, w: 0, h: 20 }, await plainPdf(), 400, /width and a height/], [{ x: "left", y: 1, w: 1, h: 1 }, await plainPdf(), 400, /all of x, y, w and h/],
    [{}, new TextEncoder().encode("<html>not a pdf</html>"), 400, /doesn't look like a PDF/], [{}, new TextEncoder().encode("%PDF-1.7\nnot really\n%%EOF"), 400, /couldn't sign this PDF/],
  ] as const) {
    const r = await signIt(body, o);
    assert.equal(r.status, status, `${JSON.stringify(o)} → ${JSON.stringify(r.data)}`);
    assert.match(r.data.error, say);
  }
  assert.deepEqual(readdirSync(join(proj, "Docs")).sort(), listing);
});

test("verify: a signed file checks out; a changed byte, added bytes and a cut-off file are each told apart", async () => {
  const signed = onDisk("Agreement.pdf"), loc = `${DOCS}/Agreement.pdf`;
  const v = (await get(`/os/api/office/verify?${q({ loc })}`)).data;
  assert.deepEqual([v.signed, v.signatures.length], [true, 1]);
  const s = v.signatures[0];
  assert.deepEqual(
    [s.valid, s.coversWholeFile, s.changedAfter, s.selfSigned, s.mine, s.signer, s.reason, s.problem, s.subFilter, s.issuer],
    [true, true, false, true, true, ME, "I approve this document", null, "adbe.pkcs7.detached", ME.name],
  );
  assert.ok(Math.abs(Date.parse(s.signedAt) - Date.now()) < 60_000, "signed within the last minute");
  assert.equal(s.fingerprint, (await get("/os/api/office/cert")).data.fingerprint);
  assert.deepEqual(await check(signed), v, "the same answer for bytes that aren't on disk");
  for (const name of ["Agreement 2.pdf", "Agreement 3.pdf"]) assert.deepEqual((await check(onDisk(name))).signatures.map((x: any) => [x.valid, x.coversWholeFile, x.mine]), [[true, true, true]], name);

  // one byte changed inside what was signed
  const { range: [, b, c] } = parts(signed);
  for (const at of [20, Math.floor(b / 2), c + 200, signed.length - 12]) {
    const bent = Buffer.from(signed);
    bent[at] ^= 0x01;
    const r = (await check(bent)).signatures[0];
    assert.deepEqual([r.valid, r.mine, r.signer.name], [false, true, ME.name], `byte ${at}`);
    assert.match(r.problem, /changed after it was signed/);
  }
  // …or anywhere else at all: no single changed byte leaves a signature that still says valid
  for (let at = 0; at < signed.length; at += Math.max(1, Math.floor(signed.length / 400))) {
    const bent = Buffer.from(signed);
    bent[at] ^= 0x04;
    const r = await check(bent);
    assert.ok((r.signatures ?? []).every((x: any) => !x.valid || (at > b && at < c)), `byte ${at} of ${signed.length}`); // inside the /Contents value is the signature itself and its padding
  }
  // the timestamp tampered with (an unsigned attribute: the signature holds, its timestamp no longer counts)
  const cms = parts(signed).cms, { signature, tokens } = tokensIn(cms);
  assert.equal(tokens.length, 1, "this file is timestamped");
  const stamped = Buffer.from(signed), mark = b + 1 + (cms.indexOf(tokens[0]) + tokens[0].length - 40) * 2;
  stamped.write(stamped.toString("latin1", mark, mark + 1) === "0" ? "1" : "0", mark, "latin1");
  const ts = (await check(stamped)).signatures[0];
  assert.deepEqual([ts.valid, ts.timestamp], [true, null]);
  assert.match(ts.problem, /carries a timestamp that doesn't check out/);
  // the signature itself tampered with
  const forged = Buffer.from(signed), spot = b + 1 + (cms.indexOf(signature) + signature.length) * 2 - 9;
  forged.write(forged.toString("latin1", spot, spot + 1) === "0" ? "1" : "0", spot, "latin1");
  const f = (await check(forged)).signatures[0];
  assert.equal(f.valid, false);
  assert.match(f.problem, /doesn't match the certificate/);

  // something added after the end: what was signed still holds, but it no longer covers the whole file
  const grown = (await check(Buffer.concat([signed, Buffer.from("\n% a page slipped in afterwards\n")]))).signatures[0];
  assert.deepEqual([grown.valid, grown.coversWholeFile, grown.changedAfter], [true, false, true]);
  assert.match(grown.problem, /added to this file after it was signed/);
  assert.match(grown.problem, /doesn't cover what was added/);
  // cut short
  const cut = (await check(signed.subarray(0, signed.length - 60))).signatures[0];
  assert.deepEqual([cut.valid, cut.coversWholeFile], [false, false]);
  assert.match(cut.problem, /missing/);
  // the byte range pointed somewhere else (a signature wrapped around other content)
  const moved = Buffer.from(signed), at = signed.indexOf("/ByteRange");
  moved.write(`/ByteRange [0 ${b - 1} ${c} ${signed.length - c}]`, at, "latin1");
  assert.equal((await check(moved)).signatures[0].valid, false);

  // not signed at all, and the words "/ByteRange" in an ordinary file don't make it signed
  assert.deepEqual(await check(await plainPdf()), { signed: false, signatures: [] });
  assert.deepEqual(await check(Buffer.concat([await plainPdf(), Buffer.from("\n% /ByteRange [0 10 20 30] is how a signature says what it covers\n")])), { signed: false, signatures: [] });
  // not a PDF
  assert.equal((await post("/os/api/office/verify", new TextEncoder().encode("hello"))).status, 400);
  assert.equal((await get(`/os/api/office/verify?${q({ loc: `${DOCS}/notes.docx` })}`)).status, 400);
  assert.equal((await get(`/os/api/office/verify?${q({ loc: `${DOCS}/Missing.pdf` })}`)).status, 404);
  assert.ok((await get(`/os/api/office/verify?${q({ loc: fileLoc("p:night-school", "../../../outside/x.pdf") })}`)).status >= 400);
});

test("a second implementation agrees: openssl accepts what the OS signs", { skip: OPENSSL ? false : "openssl 3 isn't installed" }, async () => {
  for (const name of ["Agreement.pdf", "Agreement 2.pdf", "Agreement 3.pdf"]) {
    const p = parts(onDisk(name)), der = join(tmp, "sig.der"), content = join(tmp, "signed-ranges.bin");
    writeFileSync(der, p.cms);
    writeFileSync(content, p.content);
    // the signature and the digest, without asking who the signer is
    const loose = ssl("cms", "-verify", "-binary", "-inform", "DER", "-in", der, "-content", content, "-noverify", "-out", "/dev/null");
    assert.equal(loose.status, 0, `${name}: ${loose.stderr}`);
    assert.match(loose.stderr, /Verification successful/);
    // and again trusting exactly the OS's certificate: the signer is that certificate and no other
    const strict = ssl("cms", "-verify", "-binary", "-inform", "DER", "-in", der, "-content", content, "-CAfile", join(certDir, "cert.pem"), "-purpose", "any", "-out", "/dev/null");
    assert.equal(strict.status, 0, `${name}: ${strict.stderr}`);
    // openssl refuses the same signature over different bytes
    const bent = Buffer.from(p.content);
    bent[30] ^= 1;
    writeFileSync(content, bent);
    assert.notEqual(ssl("cms", "-verify", "-binary", "-inform", "DER", "-in", der, "-content", content, "-noverify", "-out", "/dev/null").status, 0);
    // what's inside: SHA-256, RSA, one signer, a signing time
    const dump = ssl("cms", "-cmsout", "-print", "-noout", "-inform", "DER", "-in", der).stdout;
    assert.match(dump, /digestAlgorithm:\s+algorithm: sha256/);
    assert.match(dump, /signatureAlgorithm:\s+algorithm: rsaEncryption/);
    assert.match(dump, /object: signingTime/);
    assert.equal((dump.match(/object: messageDigest/g) ?? []).length, 1);
  }
});

test("signed elsewhere: the OS checks what openssl signs, and names what it can't check", { skip: OPENSSL ? false : "openssl 3 isn't installed" }, async () => {
  const signed = onDisk("Agreement 2.pdf"), content = parts(signed).content;
  const rsa = outsider("rsa", ["-newkey", "rsa:2048"], "Dana Outside"), ec = outsider("ec", ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"], "Eli Curve");
  const one = async (cms: Buffer) => (await check(resign(signed, cms))).signatures[0];

  const a = await one(opensslSign(content, rsa, "-md", "sha256"));
  assert.deepEqual([a.valid, a.coversWholeFile, a.selfSigned, a.mine, a.signer], [true, true, true, false, { name: "Dana Outside", email: "rsa@elsewhere.test" }]);
  assert.match(a.problem, /made this certificate themselves, so nothing here confirms who they are/);
  assert.ok(Math.abs(Date.parse(a.signedAt) - Date.now()) < 120_000);
  assert.equal(a.fingerprint, new X509Certificate(readFileSync(rsa.crt)).fingerprint256.replace(/:/g, "").toLowerCase());

  const e = await one(opensslSign(content, ec, "-md", "sha384"));
  assert.deepEqual([e.valid, e.signer.name, e.mine], [true, "Eli Curve", false], `ECDSA: ${e.problem}`);
  const old = await one(opensslSign(content, rsa, "-md", "sha1"));
  assert.equal(old.valid, true);
  assert.match(old.problem, /SHA-1/);
  const bare = await one(opensslSign(content, rsa, "-md", "sha256", "-noattr")); // no signed attributes: the signature is over the bytes themselves
  assert.deepEqual([bare.valid, bare.signer.name], [true, "Dana Outside"]);
  assert.ok(Math.abs(Date.parse(bare.signedAt) - Date.now()) < 120_000, "with no signing time inside, the date written in the PDF is used");

  // an algorithm the OS doesn't check: said so, never guessed
  const pss = await one(opensslSign(content, rsa, "-md", "sha256", "-keyopt", "rsa_padding_mode:pss"));
  assert.deepEqual([pss.valid, pss.signer.name], [false, "Dana Outside"]);
  assert.equal(pss.problem, "Signed with RSA-PSS, which the OS can't check yet.");
  // OpenSSL 3.0 and 3.1 (Ubuntu 24.04: Mira's VM, the test laptop) can't make an Ed25519 CMS signature with a digest
  // ("eddsa_digest_signverify_init: invalid digest"); newer ones can. On those, this one part is left out.
  const oldSsl = /^OpenSSL 3\.[01]\./.test(ssl("version").stdout);
  if (!oldSsl) {
    const ed = outsider("ed", ["-newkey", "ed25519"], "Ed Wards");
    const edSig = await one(opensslSign(content, ed, "-md", "sha512"));
    assert.equal(edSig.valid, false);
    assert.match(edSig.problem, /which the OS can't check yet/);
  }

  // right signature, wrong document: openssl signed other bytes
  const other = await one(opensslSign(Buffer.concat([content, Buffer.from("x")]), rsa, "-md", "sha256"));
  assert.equal(other.valid, false);
  assert.match(other.problem, /changed after it was signed/);
  assert.equal((await one(opensslSign(Buffer.concat([content, Buffer.from("x")]), rsa, "-md", "sha256", "-noattr"))).valid, false);
  // not a signature at all in there
  const junk = await one(Buffer.from("3003020101", "hex"));
  assert.equal(junk.valid, false);
  assert.match(junk.problem, /can't be read/);
});

// a PDF signed by someone else's software: the signature dictionary written by hand here, the signature by openssl
async function signedElsewhere(who: { key: string; crt: string }, useObjectStreams: boolean) {
  const doc = await pdfDoc("Countersign me"), ctx = doc.context, N = PDFName.of;
  const sig = ctx.obj({ Type: "Sig", Filter: "Adobe.PPKLite", SubFilter: "adbe.pkcs7.detached", Prop_Build: { App: { Name: "Some#20Other#20App" } } });
  sig.set(N("Contents"), PDFHexString.of("0".repeat(8000)));
  sig.set(N("ByteRange"), ctx.obj([0, 1111111111, 1111111111, 1111111111]));
  sig.set(N("Reason"), PDFString.of("Approved \\(first pass\\)"));
  sig.set(N("M"), PDFString.of("D:20260102030405-07'00'"));
  const widget = ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", Rect: [0, 0, 0, 0], F: 132, P: doc.getPage(0).ref });
  widget.set(N("T"), PDFString.of("Signature1"));
  widget.set(N("V"), ctx.register(sig));
  const ref = ctx.register(widget);
  doc.getPage(0).node.set(N("Annots"), ctx.obj([ref]));
  doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: [ref], SigFlags: 3 }));
  const buf = Buffer.from(await doc.save({ useObjectStreams })), text = buf.toString("latin1");
  const at = text.indexOf("/ByteRange"), old = text.slice(at).match(/^\/ByteRange \[ 0 1111111111 1111111111 1111111111 \]/)![0];
  const start = text.indexOf("<0000", text.indexOf("/Contents")), end = start + 8002;
  buf.write(`/ByteRange [0 ${start} ${end} ${buf.length - end}]`.padEnd(old.length), at, "latin1");
  buf.write(opensslSign(Buffer.concat([buf.subarray(0, start), buf.subarray(end)]), who, "-md", "sha256").toString("hex"), start + 1, "latin1");
  return buf;
}

// the same, written out by hand the way Acrobat lays a signature out: no spaces, /Contents before /ByteRange, a nested
// /Prop_Build with its own /Name entries, strings with escapes — none of it produced by the library the server uses
function acrobatStyle(who: { key: string; crt: string }, ...sslArgs: string[]) {
  const room = 16000, blank = "/ByteRange[0 1111111111 1111111111 1111111111";
  const objs = [
    "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[5 0 R]/SigFlags 3>>>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Annots[5 0 R]/Resources<<>>>>",
    `<</Type/Sig/Filter/Adobe.PPKLite/SubFilter/adbe.pkcs7.detached/Contents<${"0".repeat(room)}>${blank}]/Prop_Build<</Filter<</Name/Adobe.PPKLite/Date(Jan  2 2026 10:00:00)/R 131104>>/App<</Name/Exchange-Pro/REx(2025.001.20432)/TrustedMode true/OS[/Win]/R 131104>>>>`
      + "/M(D:20260102030405-07'00')/Name(Not the name \\(the certificate's is used\\))/Reason(I am the author of this document \\050final\\051)/Location<FEFF00530061006E00200044006900650067006F>>>",
    "<</Type/Annot/Subtype/Widget/FT/Sig/T(Signature1)/V 4 0 R/Rect[0 0 0 0]/F 132/P 3 0 R>>",
  ];
  let text = "%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n";
  const at = objs.map((o, i) => { const here = text.length; text += `${i + 1} 0 obj\n${o}\nendobj\n`; return here; });
  const xref = text.length;
  text += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  const buf = Buffer.from(text, "latin1"), start = text.indexOf("/Contents<") + 9, end = start + room + 2;
  buf.write(`/ByteRange[0 ${start} ${end} ${buf.length - end}`.padEnd(blank.length), text.indexOf(blank), "latin1");
  buf.write(opensslSign(Buffer.concat([buf.subarray(0, start), buf.subarray(end)]), who, ...sslArgs).toString("hex"), start + 1, "latin1");
  return buf;
}

test("already signed: a second signature is only ever appended, and the first one still holds", { skip: OPENSSL ? false : "openssl 3 isn't installed" }, async () => {
  const dana = outsider("dana", ["-newkey", "rsa:2048"], "Dana Outside");
  // with no signing time inside the signature, the date written in the PDF is what's shown (and its time zone is honoured)
  const dated = (await check(acrobatStyle(dana, "-md", "sha256", "-noattr"))).signatures;
  assert.deepEqual(dated.map((s: any) => [s.valid, s.coversWholeFile, s.signedAt, s.signer.name]), [[true, true, "2026-01-02T10:04:05.000Z", "Dana Outside"]]);

  for (const useObjectStreams of [false, true]) {
    const first = useObjectStreams ? await signedElsewhere(dana, true) : acrobatStyle(dana, "-md", "sha256"), label = useObjectStreams ? "xref stream" : "xref table";
    const pages = useObjectStreams ? 2 : 1, reason = useObjectStreams ? "Approved (first pass)" : "I am the author of this document (final)";
    assert.equal(/\/Type\s*\/XRef/.test(first.toString("latin1")), useObjectStreams, label);
    assert.deepEqual(xrefProblems(first).problems, [], label);
    const was = (await check(first)).signatures;
    assert.deepEqual(was.map((s: any) => [s.valid, s.coversWholeFile, s.signer.name, s.reason, s.mine]), [[true, true, "Dana Outside", reason, false]], label);

    const r = await signIt(first, { name: `Countersigned ${label}.pdf`, reason: "Countersigned", page: pages - 1, x: 300, y: 80, w: 180, h: 50 });
    assert.equal(r.status, 200, `${label}: ${JSON.stringify(r.data)}`);
    const both = onDisk(r.data.name);
    assert.deepEqual(both.subarray(0, first.length), first, `${label}: every byte that was signed the first time is still there, in place`);
    assert.ok(both.length > first.length);
    const now = (await check(both)).signatures;
    assert.deepEqual(now.map((s: any) => [s.valid, s.coversWholeFile, s.changedAfter, s.signer.name, s.mine, s.reason]), [
      [true, false, true, "Dana Outside", false, reason], [true, true, false, ME.name, true, "Countersigned"],
    ], label);
    assert.match(now[0].problem, /Another signature was added after this one/);
    assert.equal(now[1].problem, null);
    // openssl agrees about both, each over its own byte ranges
    for (const nth of [0, 1]) {
      const p = parts(both, nth), der = join(tmp, "n.der"), content = join(tmp, "n.bin");
      writeFileSync(der, p.cms);
      writeFileSync(content, p.content);
      const ok = ssl("cms", "-verify", "-binary", "-inform", "DER", "-in", der, "-content", content, "-noverify", "-out", "/dev/null");
      assert.equal(ok.status, 0, `${label} #${nth}: ${ok.stderr}`);
    }
    // a PDF reader sees both fields, the new one where it was put, and the pages
    const doc = await PDFDocument.load(both, { updateMetadata: false }), form = doc.getForm();
    assert.equal(doc.getPageCount(), pages);
    assert.deepEqual(form.getFields().map((f) => f.getName()).sort(), ["Signature1", "Signature2"], label);
    assert.deepEqual(form.getSignature("Signature2").acroField.getWidgets()[0].getRectangle(), { x: 300, y: 80, width: 180, height: 50 });

    // and a third time, on top of the OS's own
    const third = await signIt(both, { name: `Countersigned ${label}.pdf` });
    assert.equal(third.status, 200, JSON.stringify(third.data));
    assert.equal(third.data.name, `Countersigned ${label} 2.pdf`);
    assert.deepEqual((await check(onDisk(third.data.name))).signatures.map((s: any) => [s.valid, s.coversWholeFile]), [[true, false], [true, false], [true, true]], label);
  }

  // a first signature the OS can't check (RSA-PSS) is left exactly as it was: appending can't touch it, and the answer stays honest
  const pss = acrobatStyle(dana, "-md", "sha256", "-keyopt", "rsa_padding_mode:pss");
  assert.deepEqual((await check(pss)).signatures.map((s: any) => [s.valid, s.problem]), [[false, "Signed with RSA-PSS, which the OS can't check yet."]]);
  const onTop = await signIt(pss, { name: "On top of PSS.pdf" });
  assert.equal(onTop.status, 200, JSON.stringify(onTop.data));
  assert.deepEqual(onDisk(onTop.data.name).subarray(0, pss.length), pss);
  assert.deepEqual((await check(onDisk(onTop.data.name))).signatures.map((s: any) => [s.valid, s.coversWholeFile, s.signer.name]), [[false, false, "Dana Outside"], [true, true, ME.name]]);
  { // …and openssl, which does know RSA-PSS, still accepts that first signature in the new file
    const p = parts(onDisk(onTop.data.name), 0), der = join(tmp, "pss.der"), content = join(tmp, "pss.bin");
    writeFileSync(der, p.cms);
    writeFileSync(content, p.content);
    assert.equal(ssl("cms", "-verify", "-binary", "-inform", "DER", "-in", der, "-content", content, "-noverify", "-out", "/dev/null").status, 0);
  }
});

test("the OS's own signed file can be signed again by the OS, appended", async () => {
  const first = onDisk("Agreement 3.pdf"); // the one with a form
  const r = await signIt(first, { name: "Agreement 3 again.pdf", reason: "Second look" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const both = onDisk(r.data.name);
  assert.deepEqual(both.subarray(0, first.length), first);
  assert.deepEqual((await check(both)).signatures.map((s: any) => [s.valid, s.coversWholeFile, s.changedAfter, s.mine, s.reason]), [[true, false, true, true, null], [true, true, false, true, "Second look"]]);
  const form = (await PDFDocument.load(both, { updateMetadata: false })).getForm();
  assert.deepEqual(form.getFields().map((f) => f.getName()).sort(), ["Client name", "Signature1", "Signature2"]);
  assert.equal(form.getTextField("Client name").getText(), "Night School LLC");

  // a signed file that was re-saved (as the editor does when it draws on a page) has already lost its first signature: refused
  const listing = readdirSync(join(proj, "Docs")).sort();
  const resaved = Buffer.from(await (await PDFDocument.load(onDisk("Agreement.pdf"), { updateMetadata: false })).save({ useObjectStreams: false }));
  const refused = await signIt(resaved, { name: "Twice.pdf" });
  assert.equal(refused.status, 409, JSON.stringify(refused.data));
  assert.equal(refused.data.error, "This PDF is already signed. Signing it again here would break the first signature.");
  const bent = Buffer.from(onDisk("Agreement.pdf"));
  bent[30] ^= 1;
  assert.equal((await signIt(bent, { name: "Twice.pdf" })).status, 409, "nor on top of a signature that no longer checks out");
  assert.deepEqual(readdirSync(join(proj, "Docs")).sort(), listing, "nothing written");
});

// a two-party agreement whose last page has a "sign here" box for each side, the way Acrobat's form tools make them
async function contractPdf() {
  const doc = await pdfDoc("Two-party agreement"), ctx = doc.context, N = PDFName.of, page = doc.getPage(1);
  const refs = ([["Client signature", [72, 100, 272, 160]], ["Contractor signature", [330, 160, 530, 100]]] as const).map(([name, rect]) => {
    const w = ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", Rect: [...rect], F: 4, P: page.ref });
    w.set(N("T"), PDFString.of(name));
    return ctx.register(w);
  });
  page.node.set(N("Annots"), ctx.obj(refs));
  doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: refs }));
  return Buffer.from(await doc.save());
}
const boxes = async (name: string) => {
  const form = (await PDFDocument.load(onDisk(name), { updateMetadata: false })).getForm();
  return Object.fromEntries(form.getFields().map((f) => [f.getName(), f.acroField.dict.has(PDFName.of("V")) ? "signed" : "empty"]));
};

test("a form's own signature boxes: a signature placed on an empty box goes into that box", async () => {
  const blank = await contractPdf();
  assert.deepEqual(await check(blank), { signed: false, signatures: [] }, "empty boxes aren't signatures");
  // the first signer puts his block on the left box
  const a = await signIt(blank, { name: "Contract.pdf", reason: "Client", page: 1, x: 90, y: 108, w: 150, h: 44 });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.deepEqual(await boxes("Contract.pdf"), { "Client signature": "signed", "Contractor signature": "empty" }, "no extra field beside the box");
  assert.deepEqual((await check(onDisk("Contract.pdf"))).signatures.map((s: any) => [s.valid, s.coversWholeFile, s.reason]), [[true, true, "Client"]]);
  // the second puts his on the right box: appended, the first still holds
  const b = await signIt(onDisk("Contract.pdf"), { name: "Contract.pdf", reason: "Contractor", page: 1, x: 340, y: 100, w: 300, h: 80 }); // a block bigger than the box
  assert.equal(b.status, 200, JSON.stringify(b.data));
  assert.equal(b.data.name, "Contract 2.pdf");
  assert.deepEqual(onDisk("Contract 2.pdf").subarray(0, onDisk("Contract.pdf").length), onDisk("Contract.pdf"));
  assert.deepEqual(await boxes("Contract 2.pdf"), { "Client signature": "signed", "Contractor signature": "signed" });
  assert.deepEqual((await check(onDisk("Contract 2.pdf"))).signatures.map((s: any) => [s.valid, s.coversWholeFile, s.reason]), [[true, false, "Client"], [true, true, "Contractor"]]);
  // placed somewhere else on the page, on another page, or invisible: a field of its own, the boxes left alone
  for (const [o, name] of [[{ page: 1, x: 72, y: 400, w: 150, h: 44 }, "Contract elsewhere.pdf"], [{ page: 0, x: 90, y: 108, w: 150, h: 44 }, "Contract other page.pdf"], [{}, "Contract invisible.pdf"]] as const) {
    assert.equal((await signIt(blank, { name, ...o })).status, 200, name);
    assert.deepEqual(await boxes(name), { "Client signature": "empty", "Contractor signature": "empty", Signature1: "signed" }, name);
  }
});

test("countersigning: what the box shows travels in the request's head and is drawn in the form's own box, after the first signature; a head that can't be read is refused in words", async () => {
  const env = (head: object, pdf: Buffer) => { const h = Buffer.from(JSON.stringify(head)), l = Buffer.alloc(4); l.writeUInt32BE(h.length); return Buffer.concat([l, h, pdf]); };
  assert.equal((await signIt(await contractPdf(), { name: "Contract routed.pdf", page: 1, x: 90, y: 108, w: 150, h: 44 })).status, 200);
  const first = onDisk("Contract routed.pdf");
  const b = await post(`/os/api/office/sign?${q({ folder: DOCS, name: "Contract routed.pdf", page: 1, x: 340, y: 100, w: 190, h: 60, head: 1 })}`, env({ look: { lines: ["Digitally signed by Morgan Baldwin", "Date: 2026-10-13"] } }, first));
  assert.equal(b.status, 200, JSON.stringify(b.data));
  const two = onDisk(b.data.name);
  assert.deepEqual(two.subarray(0, first.length), first);
  assert.deepEqual((await check(two)).signatures.map((s: any) => s.valid), [true, true]);
  assert.deepEqual(await boxes(b.data.name), { "Client signature": "signed", "Contractor signature": "signed" });
  const doc = await PDFDocument.load(two), ap = doc.getForm().getField("Contractor signature").acroField.getWidgets()[0].dict.lookup(PDFName.of("AP"), PDFDict).lookup(PDFName.of("N")) as never;
  assert.match(appearanceLook(doc, ap, undefined)?.text ?? "", /^Digitally signed by Morgan Baldwin\nDate: \d{4}\.\d\d\.\d\d \d\d:\d\d:\d\d [+-]\d\d'\d\d'$/, "a date line with no time gets the server's, as Acrobat writes it");
  const listing = readdirSync(join(proj, "Docs")).sort();
  const bad = await post(`/os/api/office/sign?${q({ folder: DOCS, name: "Contract routed.pdf", head: 1 })}`, Buffer.concat([Buffer.from([0, 0, 0, 9]), Buffer.from("not json!"), first]));
  assert.deepEqual([bad.status, bad.data.error], [400, "That signing request couldn't be read."]);
  assert.deepEqual(readdirSync(join(proj, "Docs")).sort(), listing, "nothing written");
});

test("every signed file's cross-reference data is exact: each object is where it says, one section per signing", async () => {
  // the strict check does catch a wrong offset
  const good = onDisk("Agreement.pdf"), text = good.toString("latin1"), at = text.lastIndexOf("startxref");
  assert.deepEqual(xrefProblems(good).problems, []);
  assert.notDeepEqual(xrefProblems(Buffer.from(text.slice(0, at) + text.slice(at).replace(/\d+/, (n) => String(Number(n) + 3)), "latin1")).problems, []);
  assert.notDeepEqual(xrefProblems(Buffer.from(text.replace(/\n(\d{9})(\d) 00000 n /, (_m, a, d) => `\n${a}${(Number(d) + 1) % 10} 00000 n `), "latin1")).problems, []);
  const names = readdirSync(join(proj, "Docs")).filter((n) => n.endsWith(".pdf")).sort();
  assert.ok(names.length >= 10, names.join(", "));
  for (const name of names) {
    const x = xrefProblems(onDisk(name)), signings = (await check(onDisk(name))).signatures.length;
    assert.deepEqual(x.problems, [], name);
    assert.ok(signings >= 1 && x.objects > 5, name);
    // the first signing writes the file whole (one section); each signature after that appends exactly one more
    assert.equal(x.kinds.length, signings, `${name}: ${x.kinds} for ${signings} signature(s)`);
  }
});

test("a second PDF reader (pdf.js) opens the signed files without having to repair them, and sees the signature fields", async (t) => {
  let pdfjs: any;
  const read = async (buf: Buffer) => {
    // pdf.js says "Indexing all PDF objects" (and the like) when the cross-reference data is wrong and it has to guess
    const said: string[] = [], log = console.log, warn = console.warn, sigs: { page: number; name: string; rect: number[] }[] = [];
    console.log = console.warn = (...a: unknown[]) => { said.push(a.join(" ")); };
    try {
      const task = pdfjs.getDocument({ data: new Uint8Array(buf), verbosity: pdfjs.VerbosityLevel.WARNINGS, useSystemFonts: false, isEvalSupported: false });
      const doc = await task.promise, pages = doc.numPages;
      for (let i = 1; i <= pages; i++) sigs.push(...(await (await doc.getPage(i)).getAnnotations()).filter((a: any) => a.fieldType === "Sig").map((a: any) => ({ page: i, name: a.fieldName, rect: a.rect.map(Math.round) })));
      await task.destroy();
      return { pages, sigs, repaired: said.filter((s) => /xref|Indexing|Invalid|recover/i.test(s)) };
    } finally { console.log = log; console.warn = warn; }
  };
  // pdf.js has to work in this Node at all, and has to notice a broken file, before its silence means anything
  const good = onDisk("Agreement.pdf"), text = good.toString("latin1"), at = text.lastIndexOf("startxref");
  try {
    pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const broken = await read(Buffer.from(text.slice(0, at) + text.slice(at).replace(/\d+/, (n) => String(Number(n) + 7)), "latin1"));
    if ((await read(await plainPdf())).pages !== 2 || !broken.repaired.length) throw new Error("no signal");
  } catch { return t.skip("pdf.js doesn't run in this Node"); }

  for (const name of readdirSync(join(proj, "Docs")).filter((n) => n.endsWith(".pdf")).sort()) {
    const r = await read(onDisk(name)), expected = (await check(onDisk(name))).signatures.length;
    assert.deepEqual(r.repaired, [], `${name}: pdf.js had to repair the file`);
    assert.equal(r.pages, (await PDFDocument.load(onDisk(name), { updateMetadata: false })).getPageCount(), `${name}: both readers count the same pages`);
    assert.ok(r.sigs.length >= expected && (r.sigs.length === expected || name.startsWith("Contract")), `${name}: ${JSON.stringify(r.sigs)}`); // a contract's unsigned box is a signature field too
    if (name === "Agreement.pdf") assert.deepEqual(r.sigs, [{ page: 2, name: "Signature1", rect: [72, 100, 272, 160] }]);
  }
});

test("trusted timestamp: the signed copy carries the time server's token and the check reports it; when the time server fails, it's signed without one and the answer says so", async () => {
  tsa.mode = "ok";
  const asked = tsa.asked, made = await signIt(await plainPdf("Timestamped"), { name: "Timestamped.pdf" });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(made.data.note, null);
  assert.equal(tsa.asked, asked + 1);
  const file = onDisk(made.data.name), s = (await check(file)).signatures[0], c = cmsAt(file), { signature, tokens } = tokensIn(c.cms);
  assert.deepEqual([s.valid, s.coversWholeFile, s.timestamp?.by, s.signedAt], [true, true, TSA_NAME, tsa.lastAt!.toISOString()]);
  assert.match(s.timestamp.says, new RegExp(`^Timestamped by ${TSA_NAME} at \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d UTC$`));
  assert.deepEqual(tokens, [tsa.tokens[tsa.tokens.length - 1]]);
  // only the signature value's hash went: the query is a bare TimeStampReq, with nothing of the file or its name
  const q = tsa.queries[tsa.queries.length - 1];
  assert.deepEqual(readQuery(q).hash, createHash("sha256").update(signature).digest());
  assert.ok(q.length < 80 && !q.includes("Timestamped") && !q.includes("Night School"));
  // the time server fails: the file is still signed, and the answer says why there's no timestamp
  tsa.mode = "drop";
  try {
    const plain = await signIt(await plainPdf("No stamp"), { name: "No stamp.pdf" });
    assert.equal(plain.status, 200, JSON.stringify(plain.data));
    assert.equal(plain.data.note, "Signed without a trusted timestamp: the time server didn't answer.");
    const v = (await check(onDisk(plain.data.name))).signatures[0];
    assert.deepEqual([v.valid, v.coversWholeFile, v.timestamp], [true, true, null]);
  } finally { tsa.mode = "ok"; }
  // one log line a request: the time server's host and how it went, never a hash
  const lines = logOf(srv).split("\n").filter((l) => l.includes("office: timestamp from"));
  assert.ok(lines.some((l) => l.endsWith(`office: timestamp from ${tsa.host}: granted`)), lines.join("\n"));
  assert.ok(lines.some((l) => new RegExp(`office: timestamp from ${tsa.host}: (no answer \\(ECONNRESET\\)|the answer broke off)$`).test(l)), lines.join("\n"));
  assert.ok(lines.every((l) => !/[0-9a-f]{32}/i.test(l)));
  assert.ok(!logOf(srv).includes(createHash("sha256").update(signature).digest("hex")));
});

test("a locked PDF is refused in words; nothing is written", async () => {
  const doc = await pdfDoc("Locked");
  doc.encrypt({ userPassword: "open sesame", ownerPassword: "owner" });
  const listing = readdirSync(join(proj, "Docs")).sort();
  const r = await signIt(Buffer.from(await doc.save()), { name: "Locked.pdf" });
  assert.equal(r.status, 400, JSON.stringify(r.data));
  assert.match(r.data.error, /locked with a password/);
  assert.deepEqual(readdirSync(join(proj, "Docs")).sort(), listing);
});

test("path safety: a signed copy only lands where Office may write", async () => {
  const pdf = await plainPdf(), docs = readdirSync(join(proj, "Docs")).sort(), lib = readdirSync(box.library).sort();
  for (const folder of [
    fileLoc("p:night-school", "Docs/leak"), fileLoc("p:night-school", ".."), fileLoc("p:night-school", "../../../outside"), libLoc(".."), libLoc("../outside"), libLoc("@watched"), libLoc(".archive"),
    fileLoc(0, ""), fileLoc(9, ""), fileLoc("p:night-school", "Nope"), fileLoc("p:nobody", "Docs"), "/etc", outside, "",
  ]) {
    const r = await post(`/os/api/office/sign?${q({ folder, name: "Planted.pdf" })}`, pdf);
    assert.ok(r.status >= 400 && r.status < 500, `sign into ${folder}: ${r.status} ${JSON.stringify(r.data)}`);
    assert.equal(typeof r.data.error, "string");
  }
  assert.equal((await post(`/os/api/office/sign?${q({ folder: fileLoc(0, ""), name: "Planted.pdf" })}`, pdf)).status, 403, "a read-only workspace");
  assert.deepEqual(readdirSync(outside), [], "nothing outside");
  assert.deepEqual(readdirSync(code), [], "nothing in the read-only workspace");
  assert.deepEqual(readdirSync(join(proj, "Docs")).sort(), docs);
  assert.deepEqual(readdirSync(box.library).sort(), lib);
  assert.ok(!existsSync(join(proj, "Planted.pdf")) && !existsSync(join(box.dir, "nas", "Planted.pdf")));
  // a name can't climb out of the folder either
  const sly = await signIt(pdf, { name: "../../Escaped.pdf" });
  assert.equal(sly.status, 200);
  assert.ok(existsSync(join(proj, "Docs", sly.data.name)) && !sly.data.name.includes("/"));
});

test("use once: a .p12 signs one file and nothing of it is kept anywhere", async () => {
  const files = () => readdirSync(certDir).map((n) => `${n}:${readFileSync(join(certDir, n), "latin1")}`).join("|"), was = files();
  const pk = p12("once pass");
  const peek = await post("/os/api/office/cert/peek", { p12: pk.b64, password: "once pass" });
  assert.equal(peek.status, 200, JSON.stringify(peek.data));
  assert.equal(peek.data.name, "Pat Imported"); assert.equal(peek.data.selfSigned, false);
  assert.equal((await post("/os/api/office/cert/peek", { p12: pk.b64, password: "wrong" })).status, 400);
  const head = Buffer.from(JSON.stringify({ p12: pk.b64, password: "once pass" })), len = Buffer.alloc(4);
  len.writeUInt32BE(head.length);
  const r = await post(`/os/api/office/sign?${q({ folder: DOCS, name: "Once.pdf", once: 1 })}`, new Uint8Array(Buffer.concat([len, head, await plainPdf("Signed once")])));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const v = await check(onDisk(r.data.name));
  assert.equal(v.signatures.length, 1); assert.equal(v.signatures[0].valid, true); assert.equal(v.signatures[0].signer.name, "Pat Imported");
  assert.equal(files(), was, "the stored certificate is exactly as it was: the .p12 wasn't kept");
  const lines = pk.leafKeyPem.split("\n").filter((l) => l.length === 64).slice(2);
  const scan = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? scan(join(dir, e.name)) : [join(dir, e.name)]));
  for (const f of scan(join(box.dir, "data"))) { const body = readFileSync(f, "latin1"); assert.ok(!lines.some((l) => body.includes(l)), `the key isn't in ${f}`); }
  assert.equal((await post(`/os/api/office/sign?${q({ folder: DOCS, name: "Once 2.pdf", once: 1 })}`, new Uint8Array(await plainPdf()))).status, 400, "use once needs the certificate with the PDF");
});

test("remove my certificate: its key and certificate files go; what was signed with it stays signed", async () => {
  const signed = onDisk("Agreement.pdf");
  assert.equal((await check(signed)).signatures[0].valid, true);
  const r = await del("/os/api/office/cert");
  assert.equal(r.status, 200);
  for (const n of ["key.pem", "cert.pem", "meta.json"]) assert.ok(!existsSync(join(certDir, n)), `${n} is gone`);
  assert.equal((await get("/os/api/office/cert")).data.exists, false);
  assert.equal((await check(signed)).signatures[0].valid, true, "a file signed before still checks out");
  const again = await signIt(new Uint8Array(await plainPdf()));
  assert.equal(again.status, 409); assert.equal(again.data.needsCert, true);
  assert.equal((await post("/os/api/office/cert", ME)).status, 200); // a certificate again, for the tests after this one
});

test("the private key is in no response, no signed file and no log line", async () => {
  const pem = readFileSync(join(certDir, "key.pem"), "utf8"), key = createPrivateKey(pem), jwk = key.export({ format: "jwk" }) as Record<string, string>;
  assert.match(pem, /^-----BEGIN PRIVATE KEY-----/);
  assert.equal(mode(join(certDir, "key.pem")), 0o600);
  // touch every route once more so each kind of answer is in the pile
  const pic = (await get("/os/api/office/signatures")).data.items[0];
  await get(`/os/api/office/signatures/${pic.id}`);
  await get("/os/api/office/cert");
  await post("/os/api/office/cert", ME); // 409
  await post("/os/api/office/cert/import", { p12: "AAAA", password: "x" }); // 400
  await get(`/os/api/office/verify?${q({ loc: `${DOCS}/Agreement.pdf` })}`);
  const file = await get(`/os/api/office/file?${q({ loc: `${DOCS}/Agreement.pdf` })}`);
  assert.equal(file.status, 200);
  assert.ok(seen.length > 120, `${seen.length} responses kept`);

  // the secret numbers of the key (never the public modulus, which is rightly inside every signature's certificate)
  const secrets = ["d", "p", "q", "dp", "dq", "qi"].map((k) => Buffer.from(jwk[k], "base64url"));
  const lines = pem.split("\n").filter((l) => l.length === 64).slice(4); // the base64 past the public part at the front
  assert.ok(secrets.every((s) => s.length >= 120) && lines.length > 10); // (dp, dq or qi a byte short now and then: a leading zero isn't written)
  const needles = [...lines, ...secrets.flatMap((s) => [s.toString("latin1"), s.toString("hex"), s.toString("hex").toUpperCase(), s.toString("base64").slice(4, 60), s.toString("base64url").slice(4, 60)])];
  const piles = [...seen, ...readdirSync(join(proj, "Docs")).filter((n) => n.endsWith(".pdf")).map((n) => onDisk(n).toString("latin1")), readFileSync(join(certDir, "meta.json"), "latin1"), readFileSync(join(certDir, "cert.pem"), "latin1")];
  for (const [i, body] of piles.entries()) {
    assert.ok(!/PRIVATE KEY/.test(body), `"PRIVATE KEY" in body #${i}`);
    for (const n of needles) assert.ok(!body.includes(n), `key material in body #${i}`);
  }
  // and the server code has no way to print it: this file never logs
  assert.doesNotMatch(readFileSync(join(import.meta.dirname, "..", "server", "office-sign.ts"), "utf8"), /console\.|process\.std(out|err)/);
});

test("Bruce only: an agent key is refused on every route, and the switch turns every route off", async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: "#000" } }).png().toBuffer(), pdf = await plainPdf();
  const loc = `${DOCS}/Agreement.pdf`, pic = (await get("/os/api/office/signatures")).data.items[0].id;
  const routes: [string, string, unknown?][] = [
    ["GET", "/os/api/office/signatures"], ["GET", `/os/api/office/signatures/${pic}`], ["POST", "/os/api/office/signatures?kind=signature", png], ["DELETE", `/os/api/office/signatures/${pic}`],
    ["GET", "/os/api/office/cert"], ["POST", "/os/api/office/cert", { ...ME, replace: true }], ["POST", "/os/api/office/cert/import", { p12: "AAAA", password: "" }], ["POST", "/os/api/office/cert/peek", { p12: "AAAA", password: "" }], ["DELETE", "/os/api/office/cert"],
    ["POST", `/os/api/office/sign?${q({ folder: DOCS, name: "Agent.pdf" })}`, pdf], ["GET", `/os/api/office/verify?${q({ loc })}`], ["POST", "/os/api/office/verify", pdf],
  ];
  const state = async () => [(await get("/os/api/office/cert")).data.fingerprint, (await get("/os/api/office/signatures")).data.items.length, readdirSync(join(proj, "Docs")).length, readdirSync(certDir).length];
  const was = await state();
  for (const [method, path, body] of routes) {
    // an agent's key, even riding along with the owner's cookie
    const both = await call(method, path, body, { authorization: `Bearer ${AGENT_KEY}` });
    assert.equal(both.status, 403, `${method} ${path}`);
    assert.match(both.data.error, /Only Bruce can/);
    assert.equal((await call(method, path, body, { authorization: "Bearer made-up" })).status, 403, `${method} ${path} (any Authorization header)`);
    // the key alone, no cookie
    assert.equal((await call(method, path, body, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" })).status, 403, `${method} ${path} (no cookie)`);
    // and there is no agent door to any of it
    assert.equal((await call(method, path.replace("/os/api/office/", "/os/api/agent/office/"), body, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" })).status, 404, `agent ${method} ${path}`);
  }
  assert.deepEqual(await state(), was, "nothing was read out, made, replaced or removed");

  await stop(srv);
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.features = { office: false };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_NAS_ROOT: join(box.dir, "no-nas") });
  for (const [method, path, body] of routes) {
    const r = await call(method, path, body);
    assert.equal(r.status, 404, `${method} ${path}`);
    assert.equal(r.data.error, FEATURE_OFF);
  }
  assert.deepEqual([readdirSync(certDir).length, readdirSync(join(proj, "Docs")).includes("Agent.pdf")], [3, false]);
});
