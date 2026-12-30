// Signing with a CAC against the real server (server/office-cac.ts), with a stand-in for the OS Signer helper on the
// Mac: pairing, the helper's own door, the card's certificates, the two-phase signature (what the card is handed to
// sign, and the file that comes back), refusals, cancelling, waiting for the Mac or the card, a restart, and who may
// reach any of it. The "card" is a test identity (test/office-cac-helpers.ts); the helper's side signs with its key.
// The signed files are checked by the OS's own checker, by hand, by pdf-lib, by pdf.js and (when it's installed) openssl.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, sign as signWith } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, StandardFonts } from "@cantoo/pdf-lib";
import { AGENT_KEY, TOKEN, logOf, sandbox, start, stop, type Box } from "./helpers.ts";
import { FEATURE_OFF } from "../src/lib/instance-defs.ts";
import { fileLoc } from "../src/lib/office.ts";
import { appearanceLook } from "../src/office/pdf/form.ts";
import { dodLike, fingerprint, type Who } from "./office-cac-helpers.ts";
import { readQuery, standInTsa, tokensIn, TSA_NAME, type Tsa } from "./office-tsa.ts";

let box: Box, srv: ChildProcess, proj = "", tmp = "", cacDir = "", tsa: Tsa; // tsa: a stand-in time server (office-tsa.ts): every card signature here is timestamped by it
const DOCS = fileLoc("p:night-school", "Docs");
const ids = dodLike(); // the card's AIA link is 127.0.0.1:9, which the server's fence refuses: no network in tests
const CN = "BALDWIN.MORGAN.Q.1234567890";
const q = (o: Record<string, string | number>) => new URLSearchParams(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]))).toString();
const mode = (p: string) => statSync(p).mode & 0o777;
const sha = (b: Buffer) => createHash("sha256").update(b).digest();
const docs = () => readdirSync(join(proj, "Docs")).filter((n) => n.endsWith(".pdf")).sort();

const seen: { path: string; body: string }[] = []; // every answer, so the last test can say where a secret ever went
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const bin = body instanceof Uint8Array;
  const r = await fetch(box.base + path, {
    method, headers: { cookie: `bwos=${TOKEN}`, ...(body !== undefined && !bin ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : bin ? body : JSON.stringify(body),
  });
  const buf = Buffer.from(await r.arrayBuffer());
  seen.push({ path, body: buf.toString("latin1") });
  let data: any = null;
  try { data = JSON.parse(buf.toString("utf8")); } catch {}
  return { status: r.status, data, buf };
}
const get = (p: string) => call("GET", p), post = (p: string, b?: unknown) => call("POST", p, b ?? {}), del = (p: string) => call("DELETE", p);
/** The OS Signer's side: its device secret and nothing else (no cookie). */
const helper = (secret: string) => (method: string, path: string, body?: unknown) => call(method, path, body, { authorization: `Bearer ${secret}`, cookie: "" });
type H = ReturnType<typeof helper>;
const card = (w: Who, chain: Who[] = []) => ({ cert: w.der.toString("base64"), chain: chain.map((c) => c.der.toString("base64")) });
const fp = (w: Who) => fingerprint(w);
const poll = (h: H, cards: Who[], wait = 0) => h("GET", `/os/api/signer/jobs?${q({ cards: cards.map(fp).join(","), wait })}`);
const answerWith = (h: H, id: string, body: unknown) => h("POST", `/os/api/signer/jobs/${id}`, body);
const cardSigns = (w: Who, attrs: string) => signWith("sha256", Buffer.from(attrs, "base64"), w.key.asymmetricKeyType === "ec" ? { key: w.key, dsaEncoding: "der" } : w.key).toString("base64");
const ask = (pdf: Uint8Array, w: Who, o: Record<string, string | number> = {}) =>
  post(`/os/api/office/cac/sign?${q({ card: fp(w), device: macId, folder: DOCS, name: "Agreement (signed).pdf", page: 1, x: 72, y: 100, w: 200, h: 60, doc: "Agreement.pdf", where: "Night School → Docs", ...o })}`, pdf);
const jobOf = (id: string, after?: string) => get(`/os/api/office/cac/jobs/${id}${after ? `?${q({ after })}` : ""}`);

async function pdfDoc(text = "Agreement") {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([612, 792]).drawText(text, { x: 72, y: 700, size: 18, font });
  doc.addPage([612, 792]).drawText("Signed here", { x: 72, y: 140, size: 12, font });
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

// ── DER, read by hand (not with the server's code) ──
type T = { tag: number; head: number; end: number; start: number };
function tlv(b: Buffer, at: number): T {
  let n = b[at + 1], head = at + 2;
  if (n & 0x80) { const k = n & 0x7f; n = 0; for (let i = 0; i < k; i++) n = n * 256 + b[head + i]; head += k; }
  return { tag: b[at], head, end: head + n, start: at };
}
const kids = (b: Buffer, t: T) => { const out: T[] = []; for (let p = t.head; p < t.end;) { const k = tlv(b, p); out.push(k); p = k.end; } return out; };
const raw = (b: Buffer, t: T) => b.subarray(t.start, t.end), body = (b: Buffer, t: T) => b.subarray(t.head, t.end);
function oidText(b: Buffer, t: T) {
  const ids: number[] = []; let n = 0;
  for (const x of body(b, t)) { n = n * 128 + (x & 0x7f); if (!(x & 0x80)) { ids.push(n); n = 0; } }
  const a = ids[0] < 80 ? Math.floor(ids[0] / 40) : 2;
  return [a, ids[0] - 40 * a, ...ids.slice(1)].join(".");
}
// the certificate's issuer Name and serial INTEGER, as they are in it
function issuerSerial(cert: Buffer) { const tbs = kids(cert, kids(cert, tlv(cert, 0))[0]); return { serial: raw(cert, tbs[1]), issuer: raw(cert, tbs[3]) }; }
/** The signed attributes the card is handed, by type. */
function attrsOf(b64: string) {
  const b = Buffer.from(b64, "base64"), set = tlv(b, 0), out = new Map<string, Buffer>();
  assert.equal(set.tag, 0x31, "a SET");
  assert.equal(set.end, b.length, "nothing after it");
  for (const a of kids(b, set)) { const [k, v] = kids(b, a); out.set(oidText(b, k), Buffer.from(body(b, v))); }
  return out;
}
// the nth signature in a file: its byte range, its CMS and the signed bytes, cut out by hand
function parts(pdf: Buffer, nth = -1) {
  const all = [...pdf.toString("latin1").matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)];
  const [a, b, c, d] = all.at(nth)!.slice(1).map(Number), hex = Buffer.from(pdf.toString("latin1", b + 1, c - 1), "hex");
  const cms = raw(hex, tlv(hex, 0));
  return { range: [a, b, c, d], cms, content: Buffer.concat([pdf.subarray(a, a + b), pdf.subarray(c, c + d)]), count: all.length };
}
/** From a CMS SignedData: the certificates it carries, and its one signer's attributes and algorithms. */
function cmsOf(cms: Buffer) {
  const sd = kids(cms, kids(cms, kids(cms, tlv(cms, 0))[1])[0]), bag = sd.find((t, i) => i > 2 && t.tag === 0xa0)!;
  const si = kids(cms, kids(cms, sd[sd.length - 1])[0]), attrs = new Map<string, Buffer>();
  for (const a of kids(cms, si[3])) { const [k, v] = kids(cms, a); attrs.set(oidText(cms, k), Buffer.from(body(cms, v))); }
  return { certs: kids(cms, bag).map((t) => Buffer.from(raw(cms, t))), attrs, digestAlg: oidText(cms, kids(cms, si[2])[0]), sigAlg: oidText(cms, kids(cms, si[4])[0]) };
}

const OPENSSL = (() => {
  for (const bin of ["/opt/homebrew/bin/openssl", "/usr/local/bin/openssl", "openssl"]) { try { if (/^OpenSSL [3-9]/.test(execFileSync(bin, ["version"], { encoding: "utf8" }))) return bin; } catch {} }
  return null;
})();

before(async () => {
  box = await sandbox();
  const biz = join(box.dir, "nas", "20 - Business");
  proj = join(biz, "Night School");
  tmp = mkdtempSync(join(box.dir, "scratch-"));
  cacDir = join(box.dir, "data", "office", "cac");
  mkdirSync(join(proj, "Docs"), { recursive: true });
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.projects = { roots: [{ path: biz, kind: "mine" }] };
  tsa = await standInTsa();
  cfg.office = { timestampUrl: tsa.url };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_NAS_ROOT: join(box.dir, "no-nas") });
});
after(async () => { if (srv) await stop(srv); await tsa?.close(); });

let mac: H, macId = "", secrets: string[] = [];
async function pairOne(name: string) {
  const code = (await post("/os/api/office/cac/pair")).data.code;
  const r = await call("POST", "/os/api/signer/pair", { code, name }, { cookie: "" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  secrets.push(r.data.secret);
  return { h: helper(r.data.secret), id: r.data.id as string, secret: r.data.secret as string };
}

test("pairing: a one-time code with five tries; the secret goes to the helper once and is kept only as a hash", async () => {
  assert.deepEqual((await get("/os/api/office/cac")).data, { devices: [], pairing: null, cards: [] });
  const none = await call("POST", "/os/api/signer/pair", { code: "ABCDE-FGHJK", name: "Mac" }, { cookie: "" });
  assert.equal(none.status, 403, "no code has been made");
  assert.match(none.data.error, /Settings → Signing/);

  const made = await post("/os/api/office/cac/pair");
  assert.equal(made.status, 200);
  assert.match(made.data.code, /^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
  const left = Date.parse(made.data.expiresAt) - Date.now();
  assert.ok(left > 9 * 60_000 && left <= 10 * 60_000, `ten minutes (${left})`);
  assert.deepEqual((await get("/os/api/office/cac")).data.pairing, { expiresAt: made.data.expiresAt });

  const wrong = (n: number) => call("POST", "/os/api/signer/pair", { code: `${made.data.code.slice(0, 10)}${made.data.code[10] === "A" ? "B" : "A"}`, name: `try ${n}` }, { cookie: "" });
  for (let i = 0; i < 4; i++) assert.equal((await wrong(i)).status, 403);
  // typed in lower case with a space instead of the dash still counts
  const typed = made.data.code.toLowerCase().replace("-", " ");
  const ok = await call("POST", "/os/api/signer/pair", { code: typed, name: "Bruce's MacBook\u0007  Pro" }, { cookie: "" });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual(Object.keys(ok.data).sort(), ["id", "name", "secret"]);
  assert.equal(ok.data.name, "Bruce's MacBook Pro");
  assert.match(ok.data.secret, /^bws_[A-Za-z0-9_-]{43}$/);
  mac = helper(ok.data.secret);
  macId = ok.data.id;
  secrets.push(ok.data.secret);
  assert.equal((await call("POST", "/os/api/signer/pair", { code: typed, name: "again" }, { cookie: "" })).status, 403, "a code works once");
  assert.equal((await get("/os/api/office/cac")).data.pairing, null);

  // five wrong tries end a code, even for the right one after
  const second = await post("/os/api/office/cac/pair");
  for (let i = 0; i < 5; i++) assert.equal((await call("POST", "/os/api/signer/pair", { code: "XXXXX-XXXXX", name: "guess" }, { cookie: "" })).status, 403);
  assert.equal((await call("POST", "/os/api/signer/pair", { code: second.data.code, name: "late" }, { cookie: "" })).status, 403);
  // and the owner can take a code back
  const third = await post("/os/api/office/cac/pair");
  assert.deepEqual((await del("/os/api/office/cac/pair")).data, { ok: true });
  assert.equal((await call("POST", "/os/api/signer/pair", { code: third.data.code, name: "late" }, { cookie: "" })).status, 403);

  // on disk: the hash, never the secret; a folder and a file only the OS can read
  const file = join(cacDir, "devices.json"), text = readFileSync(file, "utf8"), rows = JSON.parse(text);
  assert.deepEqual([mode(cacDir), mode(file)], [0o700, 0o600]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hash, createHash("sha256").update(ok.data.secret).digest("hex"));
  assert.ok(!text.includes(ok.data.secret.slice(4)), "the secret isn't on disk");
  const st = (await get("/os/api/office/cac")).data;
  assert.deepEqual(st.devices.map((d: any) => [d.id, d.name, d.cards]), [[macId, "Bruce's MacBook Pro", []]]);
  assert.ok(!JSON.stringify(st).includes(ok.data.secret.slice(4)) && !JSON.stringify(st).includes(rows[0].hash), "Bruce's view has neither");
});

test("the helper's door: only a paired secret opens it, and that secret opens nothing else", async () => {
  assert.deepEqual((await mac("GET", "/os/api/signer/jobs?wait=0")).data, { job: null });
  for (const headers of [{}, { authorization: `Bearer ${AGENT_KEY}` }, { authorization: `Bearer bws_${"A".repeat(43)}` }]) {
    const r = await call("GET", "/os/api/signer/jobs?wait=0", undefined, { ...headers, cookie: "" });
    assert.equal(r.status, 403, JSON.stringify(headers));
  }
  assert.equal((await get("/os/api/signer/jobs?wait=0")).status, 403, "Bruce's cookie isn't a helper");
  // the secret on the owner's routes, the agents' and the rest of the OS
  for (const [method, path] of [["GET", "/os/api/office/cac"], ["POST", "/os/api/office/cac/pair"], ["GET", "/os/api/office/recent"], ["GET", "/os/api/agent/actions"], ["GET", "/os/api/health"]]) {
    assert.equal((await mac(method, path)).status, 403, `${method} ${path}`);
  }
});

test("cards: certificates only; the signing one is offered, the authentication one isn't", async () => {
  const r = await mac("PUT", "/os/api/signer/cards", { cards: [card(ids.card, [ids.ca, ids.root]), card(ids.auth), { cert: "bm90IGEgY2VydA==" }, { cert: 42 }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.cards.map((c: any) => [c.name, c.signing]), [[CN, true], [CN, false]]);
  assert.match(r.data.cards[1].why, /isn't the card's signing certificate/);
  const st = (await get("/os/api/office/cac")).data;
  assert.equal(st.devices[0].online, true);
  assert.deepEqual(st.devices[0].cards.map((c: any) => [c.signing, c.inReader, c.chain]), [[true, true, 2], [false, true, 0]]);
  assert.equal(st.cards.length, 1, "only the signing certificate is offered");
  const c = st.cards[0];
  assert.deepEqual([c.id, c.name, c.email, c.issuer, c.kind, c.inReader, c.online, c.device, c.deviceName], [fp(ids.card), CN, "morgan.q.baldwin.mil@mail.test", "TEST ID CA-99", "rsa", true, true, macId, "Bruce's MacBook Pro"]);
  assert.equal(c.notAfter, new Date(ids.card.cert.validTo).toISOString());
  // a card the server hasn't seen is asked for first
  assert.deepEqual((await poll(mac, [ids.ec])).data, { job: null, need: "cards" });
  // the authentication certificate can't be asked to sign
  const refused = await ask(await pdfDoc(), ids.auth);
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /signing certificate/);
  assert.equal((await ask(await pdfDoc(), ids.root)).status, 404, "a certificate no Mac reported");
});

let first = Buffer.alloc(0);
test("signing end to end: what the card is handed, the signature it makes, and the new file", async () => {
  const pdf = await pdfDoc();
  const made = await ask(pdf, ids.card, { reason: "Approved", location: "Camp Example" });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(made.data.state, "waiting");
  assert.equal(made.data.card, CN);
  assert.deepEqual(docs(), [], "nothing is saved yet");

  const got = await poll(mac, [ids.card, ids.auth]);
  assert.equal(got.status, 200, JSON.stringify(got.data));
  const job = got.data.job;
  assert.deepEqual(
    [job.id, job.os, job.asker, job.doc, job.name, job.where, job.reason, job.page, job.card, job.alg, job.ttl],
    [made.data.id, "Baselyn OS", "a browser", "Agreement.pdf", "Agreement (signed).pdf", "Night School → Docs", "Approved", 2, fp(ids.card), "rsa-pkcs1-sha256", 120_000],
  );
  // what the card signs: content type, message digest and signing-certificate-v2 (PAdES baseline), no signing time
  const attrs = attrsOf(job.attrs);
  assert.deepEqual([...attrs.keys()].sort(), ["1.2.840.113549.1.9.16.2.47", "1.2.840.113549.1.9.3", "1.2.840.113549.1.9.4"]);
  assert.equal(job.digest, sha(Buffer.from(job.attrs, "base64")).toString("hex"));
  const ct = attrs.get("1.2.840.113549.1.9.3")!;
  assert.equal(oidText(ct, tlv(ct, 0)), "1.2.840.113549.1.7.1");
  const md = attrs.get("1.2.840.113549.1.9.4")!, digest = body(md, tlv(md, 0));
  assert.equal(digest.length, 32);
  const ess = attrs.get("1.2.840.113549.1.9.16.2.47")!; // SigningCertificateV2 { certs { ESSCertIDv2 { certHash, issuerSerial } } }
  const certId = kids(ess, kids(ess, kids(ess, tlv(ess, 0))[0])[0]);
  assert.equal(certId.length, 2, "the hash algorithm is SHA-256, the default, so it's left out");
  assert.deepEqual(Buffer.from(body(ess, certId[0])), sha(ids.card.der), "the card's own certificate");
  const [names, serial] = kids(ess, certId[1]), dirName = kids(ess, names)[0], mine = issuerSerial(ids.card.der);
  assert.equal(dirName.tag, 0xa4);
  assert.deepEqual([Buffer.from(body(ess, dirName)), Buffer.from(raw(ess, serial))], [mine.issuer, mine.serial]);

  const waiting = await jobOf(job.id);
  assert.equal(waiting.data.state, "confirm");
  assert.match(waiting.data.message, /Confirm on Bruce's MacBook Pro, then enter your PIN/);
  assert.equal(waiting.data.device, "Bruce's MacBook Pro");
  const still = await mac("GET", `/os/api/signer/jobs/${job.id}`);
  assert.equal(still.data.state, "confirm");
  assert.ok(still.data.ttl > 100_000 && still.data.ttl <= 120_000);

  const done = await answerWith(mac, job.id, { signature: cardSigns(ids.card, job.attrs) });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.state, "signed");
  const end = (await jobOf(job.id)).data;
  assert.deepEqual([end.state, end.file.name, end.file.where], ["signed", "Agreement (signed).pdf", "Night School → Docs"]);
  assert.match(end.message, /^Signed with your CAC\. Saved as Agreement \(signed\)\.pdf/);
  assert.deepEqual(docs(), ["Agreement (signed).pdf"]);

  // the file: the OS's own checker
  first = readFileSync(join(proj, "Docs", "Agreement (signed).pdf"));
  const v = (await post("/os/api/office/verify", first)).data;
  assert.equal(v.signatures.length, 1);
  const s = v.signatures[0];
  assert.deepEqual([s.valid, s.coversWholeFile, s.changedAfter, s.signer.name, s.signer.email, s.subFilter, s.issuer, s.reason, s.mine, s.selfSigned],
    [true, true, false, CN, "morgan.q.baldwin.mil@mail.test", "ETSI.CAdES.detached", "TEST ID CA-99", "Approved", false, false]);
  assert.ok(Math.abs(Date.parse(s.signedAt) - Date.now()) < 120_000, "the time is the signature's /M entry");
  assert.match(s.problem, /doesn't check certificate authorities.*TEST ID CA-99/);
  // by hand: the digest the card signed covers every byte but the signature itself, and the CMS is what was asked for
  const p = parts(first), c = cmsOf(p.cms);
  assert.equal(p.range[2] + p.range[3], first.length);
  assert.deepEqual(Buffer.from(digest), sha(p.content));
  assert.deepEqual(c.certs, [ids.card.der, ids.ca.der, ids.root.der], "the card's certificate, then the chain the Mac knew");
  assert.deepEqual([c.digestAlg, c.sigAlg], ["2.16.840.1.101.3.4.2.1", "1.2.840.113549.1.1.1"]);
  assert.ok(!c.attrs.has("1.2.840.113549.1.9.5"), "no signing-time attribute (PAdES baseline)");
  assert.match(first.toString("latin1"), /\/SubFilter\s*\/ETSI\.CAdES\.detached/);
  assert.match(first.toString("latin1"), /\/M\s*\(D:\d{14}/);
  // pdf-lib: the field is where it was asked, on page 2
  const doc = await PDFDocument.load(first, { updateMetadata: false });
  assert.equal(doc.getPageCount(), 2);
  const annots = doc.getPage(1).node.lookup(PDFName.of("Annots"), PDFArray), w = annots.lookup(0, PDFDict);
  assert.deepEqual(w.lookup(PDFName.of("Rect"), PDFArray).asArray().map((n) => (n as PDFNumber).asNumber()), [72, 100, 272, 160]);
  if (OPENSSL) { // a second implementation: openssl checks the CMS against the content and the test root
    const sig = join(tmp, "cac.der"), content = join(tmp, "cac.bin"), ca = join(tmp, "root.pem");
    writeFileSync(sig, p.cms); writeFileSync(content, p.content); writeFileSync(ca, ids.root.pem);
    const r = spawnSync(OPENSSL, ["cms", "-verify", "-binary", "-inform", "DER", "-in", sig, "-content", content, "-CAfile", ca, "-purpose", "any", "-out", "/dev/null"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /Verification successful/);
  }
});

test("an elliptic-curve card signs too (ECDSA P-256 with SHA-256)", async () => {
  assert.equal((await mac("PUT", "/os/api/signer/cards", { cards: [card(ids.card, [ids.ca, ids.root]), card(ids.ec, [ids.ca, ids.root]), card(ids.auth)] })).status, 200);
  const made = await ask(await pdfDoc("EC"), ids.ec, { name: "EC (signed).pdf" });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const job = (await poll(mac, [ids.card, ids.ec, ids.auth])).data.job;
  assert.deepEqual([job.id, job.alg], [made.data.id, "ecdsa-sha256"]);
  assert.equal((await answerWith(mac, job.id, { signature: cardSigns(ids.ec, job.attrs) })).data.state, "signed");
  const file = readFileSync(join(proj, "Docs", "EC (signed).pdf")), s = (await post("/os/api/office/verify", file)).data.signatures[0];
  assert.deepEqual([s.valid, s.coversWholeFile, s.signer.name], [true, true, CN]);
  assert.equal(cmsOf(parts(file).cms).sigAlg, "1.2.840.10045.4.3.2");
});

test("trusted timestamp on the card's signature: the token goes in after the card signs (PAdES B-T); when the time server fails, it's saved without one and the job says so", async () => {
  tsa.mode = "ok";
  const asked = tsa.asked, made = await ask(await pdfDoc("Stamped"), ids.card, { name: "Stamped (signed).pdf" });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(tsa.asked, asked, "nothing goes to the time server before the card signs");
  const job = (await poll(mac, [ids.card])).data.job;
  const done = (await answerWith(mac, job.id, { signature: cardSigns(ids.card, job.attrs) })).data;
  assert.equal(done.state, "signed", JSON.stringify(done));
  assert.equal(tsa.asked, asked + 1);
  const end = (await jobOf(job.id)).data;
  assert.equal(end.file.note, null);
  assert.doesNotMatch(end.message, /timestamp/);
  const file = readFileSync(join(proj, "Docs", "Stamped (signed).pdf")), s = (await post("/os/api/office/verify", file)).data.signatures[0];
  assert.deepEqual([s.valid, s.coversWholeFile, s.subFilter, s.timestamp?.by, s.signedAt], [true, true, "ETSI.CAdES.detached", TSA_NAME, tsa.lastAt!.toISOString()]);
  const { signature, tokens } = tokensIn(parts(file).cms);
  assert.deepEqual(tokens, [tsa.tokens[tsa.tokens.length - 1]]);
  assert.deepEqual(readQuery(tsa.queries[tsa.queries.length - 1]).hash, sha(signature), "over the card's signature value");
  // the time server fails: the card's signature is still saved, and the job says why there's no timestamp
  tsa.mode = "status";
  try {
    const again = await ask(await pdfDoc("Unstamped"), ids.card, { name: "Unstamped (signed).pdf" });
    const j2 = (await poll(mac, [ids.card])).data.job;
    assert.equal((await answerWith(mac, j2.id, { signature: cardSigns(ids.card, j2.attrs) })).data.state, "signed");
    const e2 = (await jobOf(again.data.id)).data, note = "Signed without a trusted timestamp: the time server turned the request down.";
    assert.equal(e2.file.note, note);
    assert.ok(e2.message.endsWith(note), e2.message);
    const v = (await post("/os/api/office/verify", readFileSync(join(proj, "Docs", "Unstamped (signed).pdf")))).data.signatures[0];
    assert.deepEqual([v.valid, v.coversWholeFile, v.timestamp], [true, true, null]);
  } finally { tsa.mode = "ok"; }
});

test("a signed PDF gets the card's signature appended, and the first one still holds", async () => {
  const made = await ask(first, ids.card, { name: "Agreement (countersigned).pdf", page: 0, x: 72, y: 600, w: 180, h: 50 });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const job = (await poll(mac, [ids.card])).data.job;
  assert.equal((await answerWith(mac, job.id, { signature: cardSigns(ids.card, job.attrs) })).data.state, "signed");
  const two = readFileSync(join(proj, "Docs", "Agreement (countersigned).pdf"));
  assert.deepEqual(two.subarray(0, first.length), first, "the first file is untouched at the front");
  const v = (await post("/os/api/office/verify", two)).data.signatures;
  assert.deepEqual(v.map((s: any) => [s.valid, s.coversWholeFile]), [[true, false], [true, true]]);
  assert.match(v[0].problem, /Another signature was added after this one/);
});

test("countersigning with the card (a routed form's second signature): what the box shows travels with the PDF, is drawn in the card's own box, and both signatures check", async () => {
  const head = Buffer.from(JSON.stringify({ look: { lines: [`Digitally signed by ${CN}`, "Date: 2026-10-13"] } })), len = Buffer.alloc(4);
  len.writeUInt32BE(head.length);
  const made = await post(`/os/api/office/cac/sign?${q({ card: fp(ids.card), device: macId, folder: DOCS, name: "Agreement (routed).pdf", page: 0, x: 72, y: 500, w: 200, h: 50, doc: "Agreement.pdf", where: "Night School → Docs", head: 1 })}`, Buffer.concat([len, head, first]));
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const job = (await poll(mac, [ids.card])).data.job;
  assert.equal((await answerWith(mac, job.id, { signature: cardSigns(ids.card, job.attrs) })).data.state, "signed");
  const two = readFileSync(join(proj, "Docs", "Agreement (routed).pdf"));
  assert.deepEqual(two.subarray(0, first.length), first, "appended after the first");
  assert.deepEqual((await post("/os/api/office/verify", two)).data.signatures.map((s: any) => s.valid), [true, true]);
  const doc = await PDFDocument.load(two), widget = doc.getForm().getField("Signature2").acroField.getWidgets()[0].dict;
  const ap = widget.lookup(PDFName.of("AP"), PDFDict).lookup(PDFName.of("N")) as never;
  assert.match(appearanceLook(doc, ap, undefined)?.text ?? "", new RegExp(`^Digitally signed by ${CN}\nDate: \\d{4}\\.\\d\\d\\.\\d\\d \\d\\d:\\d\\d:\\d\\d [+-]\\d\\d'\\d\\d'$`), "drawn in its own box, a date line with no time given the server's");
});

test("gate review: countersigning with the card holds a new box to every earlier lock: after a signature locking every field but two (Exclude), a box of its own is refused before the Mac is asked, naming the field; the box the lock leaves open is signed", async () => {
  process.env.BWOS_DATA ??= mkdtempSync(join(tmp || "/tmp", "bwos-cac-lock-"));
  const { signPdfAs } = await import("../server/office-sign.ts"), { routed, place } = await import("./office-pdf-routed.ts"), { issue } = await import("./office-cac-helpers.ts"), { PDFString } = await import("@cantoo/pdf-lib");
  const soldier = issue("SOLDIER.LOCK.TEST"), lock = { Type: "SigFieldLock", Action: "Exclude", Fields: [PDFString.of("Supervisor name"), PDFString.of("Supervisor signature")] };
  const r = await routed({ soldierLock: lock as never }), signed = await signPdfAs({ chain: [soldier.cert], kind: "rsa", sign: async (a: Buffer) => signWith("sha256", a, soldier.key) }, r.bytes, place(r.boxes[0]));
  const refused = await ask(signed, ids.card, { name: "Routed (new box).pdf", page: 0, x: 72, y: 100, w: 200, h: 50 });
  assert.equal(refused.status, 409);
  assert.match(JSON.stringify(refused.data), /locked a new field called “Signature1”/);
  const [x0, y0, x1, y1] = r.boxes[1].rect, made = await ask(signed, ids.card, { name: "Routed (her box).pdf", page: 0, x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const job = (await poll(mac, [ids.card])).data.job;
  assert.equal((await answerWith(mac, job.id, { signature: cardSigns(ids.card, job.attrs) })).data.state, "signed");
  assert.deepEqual((await post("/os/api/office/verify", readFileSync(join(proj, "Docs", "Routed (her box).pdf")))).data.signatures.map((s: any) => s.valid), [true, true]);
});

test("no on the Mac, a wrong PIN, an answer that doesn't fit the card: nothing is saved, and the browser is told why", async () => {
  const before = docs();
  const cases: [unknown, string, RegExp][] = [
    [{ refused: "declined" }, "cancelled", /chose not to sign it on the Mac/],
    [{ refused: "pin-cancelled" }, "cancelled", /PIN prompt was closed/],
    [{ refused: "pin" }, "failed", /didn't accept the PIN.*locks after a few wrong tries/],
    [{ refused: "card" }, "failed", /taken out/],
    [{ refused: "error", detail: "OSStatus -25300\u0007 something" }, "failed", /The Mac said: OSStatus -25300 something/],
    [{ refused: "nonsense" }, "failed", /couldn't sign it/],
    [{ signature: "AAAA" }, "failed", /doesn't match its certificate/],
    ["wrong key", "failed", /doesn't match its certificate/],
  ];
  for (const [answer, state, said] of cases) {
    const made = await ask(await pdfDoc(), ids.card, { name: "Refused.pdf" });
    const job = (await poll(mac, [ids.card])).data.job;
    assert.equal(job.id, made.data.id);
    const r = await answerWith(mac, job.id, answer === "wrong key" ? { signature: cardSigns(ids.auth, job.attrs) } : answer);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.state, state, JSON.stringify(answer));
    assert.match(r.data.message, said);
    const seenBy = (await jobOf(job.id)).data;
    assert.deepEqual([seenBy.state, seenBy.message, seenBy.file], [state, r.data.message, null]);
    // a second answer changes nothing
    assert.equal((await answerWith(mac, job.id, { signature: cardSigns(ids.card, job.attrs) })).data.state, state);
  }
  assert.deepEqual(docs(), before, "no file was written");
});

test("cancelling from the browser: before the Mac has it, and while it waits for the PIN", async () => {
  const before = docs();
  const a = await ask(await pdfDoc(), ids.card, { name: "Cancelled.pdf" });
  const gone = await del(`/os/api/office/cac/jobs/${a.data.id}`);
  assert.deepEqual([gone.data.state, gone.data.message], ["cancelled", "Cancelled here. Nothing was signed."]);
  assert.deepEqual((await poll(mac, [ids.card])).data, { job: null }, "the Mac never gets it");

  const b = await ask(await pdfDoc(), ids.card, { name: "Cancelled.pdf" });
  const job = (await poll(mac, [ids.card])).data.job;
  assert.equal((await del(`/os/api/office/cac/jobs/${b.data.id}`)).data.state, "cancelled");
  assert.deepEqual((await mac("GET", `/os/api/signer/jobs/${job.id}`)).data, { state: "cancelled", ttl: 0 }, "the helper asks before the card signs");
  assert.equal((await answerWith(mac, job.id, { signature: cardSigns(ids.card, job.attrs) })).data.state, "cancelled");
  assert.deepEqual(docs(), before);
  // someone else's job id isn't this Mac's business
  const other = await pairOne("Other Mac");
  assert.equal((await other.h("GET", `/os/api/signer/jobs/${job.id}`)).status, 404);
  assert.equal((await answerWith(other.h, job.id, { refused: "declined" })).status, 404);
  assert.equal((await del(`/os/api/office/cac/devices/${other.id}`)).status, 200);
});

test("waiting: the browser hears the card isn't in the reader, and the job reaches the Mac the moment it is", async () => {
  assert.equal((await mac("PUT", "/os/api/signer/cards", { cards: [] })).status, 200); // the card came out
  const made = await ask(await pdfDoc(), ids.card, { name: "Waited.pdf" });
  assert.deepEqual([made.data.state, made.data.why], ["waiting", "card"]);
  assert.match(made.data.message, /Put it in the card reader on Bruce's MacBook Pro/);
  assert.ok(Math.abs(Date.parse(made.data.until) - Date.now() - 600_000) < 60_000, "it waits ten minutes");
  assert.deepEqual((await poll(mac, [])).data, { job: null });

  // the browser is waiting on the job, and the Mac is waiting for work, when the card goes in
  const t0 = Date.now(), key = `${made.data.state}:${made.data.why}:${made.data.device}`;
  const browser = jobOf(made.data.id, key), macWaits = poll(mac, [ids.card], 20);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await mac("PUT", "/os/api/signer/cards", { cards: [card(ids.card, [ids.ca, ids.root])] })).status, 200);
  const heard = (await browser).data;
  assert.ok(Date.now() - t0 < 5000, "the browser heard at once");
  assert.notEqual(heard.why, "card");
  const job = (await macWaits).data.job;
  assert.ok(Date.now() - t0 < 5000, "the Mac got it at once");
  assert.equal(job.id, made.data.id);
  assert.equal((await answerWith(mac, job.id, { signature: cardSigns(ids.card, job.attrs) })).data.state, "signed");
  assert.ok(docs().includes("Waited.pdf"));
});

test("a rogue Mac paired with a stolen code can say it has his card, but never gets, sees or answers a job meant for his Mac", async () => {
  const rogue = await pairOne("Unknown Mac");
  // a card's certificate is public: the rogue reports it, and asks for work before his Mac does
  assert.equal((await rogue.h("PUT", "/os/api/signer/cards", { cards: [card(ids.card)] })).status, 200);
  const st = (await get("/os/api/office/cac")).data;
  assert.deepEqual(st.devices.find((d: any) => d.id === macId).cards.find((c: any) => c.id === fp(ids.card)).alsoOn, ["Unknown Mac"], "Settings flags it on his Mac");
  assert.deepEqual(st.devices.find((d: any) => d.id === rogue.id).cards.map((c: any) => c.alsoOn), [["Bruce's MacBook Pro"]], "and on the other one");
  assert.deepEqual(st.cards.filter((c: any) => c.id === fp(ids.card)).map((c: any) => c.deviceName).sort(), ["Bruce's MacBook Pro", "Unknown Mac"], "the dialog lists the card on each Mac, for him to pick");

  const made = await ask(await pdfDoc(), ids.card, { name: "Bound to his Mac.pdf", doc: "Private contract.pdf", where: "Night School → Docs", reason: "Approved" });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(made.data.device, "Bruce's MacBook Pro");
  const asks = [await poll(rogue.h, [ids.card], 0), await poll(rogue.h, [ids.card], 2)];
  const sneak = await rogue.h("GET", `/os/api/signer/jobs/${made.data.id}`);
  const kill = await answerWith(rogue.h, made.data.id, { refused: "declined" });
  const forge = await answerWith(rogue.h, made.data.id, { signature: "AAAA" });
  for (const r of asks) assert.deepEqual(r.data, { job: null }, "the rogue gets no job");
  for (const r of [sneak, kill, forge]) assert.equal(r.status, 404, "the rogue can't ask about it or answer it");
  for (const r of [...asks, sneak, kill, forge]) {
    const said = r.buf.toString("utf8");
    for (const secret of ["Bound to his Mac", "Private contract", "Night School", "Approved", made.data.id]) assert.ok(!said.includes(secret), `the rogue never hears "${secret}"`);
  }
  const still = (await jobOf(made.data.id)).data;
  assert.deepEqual([still.state, still.device], ["waiting", "Bruce's MacBook Pro"], "not cancelled, still his Mac's");

  // his Mac still gets it, and signs it
  const job = (await poll(mac, [ids.card])).data.job;
  assert.deepEqual([job.id, job.doc, job.name], [made.data.id, "Private contract.pdf", "Bound to his Mac.pdf"]);
  assert.equal((await answerWith(mac, job.id, { signature: cardSigns(ids.card, job.attrs) })).data.state, "signed");
  assert.equal((await rogue.h("GET", `/os/api/signer/jobs/${job.id}`)).status, 404);

  // a job sent to the other Mac (the owner picked it, warned) goes to that one only
  const there = await ask(await pdfDoc(), ids.card, { device: rogue.id, name: "Other.pdf" });
  assert.equal(there.data.device, "Unknown Mac");
  assert.deepEqual((await poll(mac, [ids.card])).data, { job: null }, "his Mac doesn't take another Mac's job either");
  // unpairing the rogue calls off what was sent to it, and clears the flag
  assert.deepEqual((await del(`/os/api/office/cac/devices/${rogue.id}`)).data, { ok: true });
  assert.equal((await jobOf(there.data.id)).data.state, "cancelled");
  assert.deepEqual((await get("/os/api/office/cac")).data.devices.find((d: any) => d.id === macId).cards.find((c: any) => c.id === fp(ids.card)).alsoOn, []);
});

test("a restart: the Mac and its card are remembered, waiting jobs aren't, and a new one waits for the helper", async () => {
  const old = await ask(await pdfDoc(), ids.card, { name: "Lost.pdf" });
  await stop(srv);
  srv = await start(box, { BWOS_NAS_ROOT: join(box.dir, "no-nas") });
  const lost = await jobOf(old.data.id);
  assert.equal(lost.status, 404);
  assert.match(lost.data.error, /sign again/);
  const st = (await get("/os/api/office/cac")).data;
  assert.deepEqual([st.devices[0].online, st.cards[0].id, st.cards[0].inReader], [false, fp(ids.card), false]);
  const made = await ask(await pdfDoc(), ids.card, { name: "After restart.pdf" });
  assert.deepEqual([made.data.state, made.data.why], ["waiting", "helper"]);
  assert.match(made.data.message, /Waiting for the OS Signer on Bruce's MacBook Pro/);
  // the helper comes back with the card in: it gets the job on its first ask
  const job = (await poll(mac, [ids.card])).data.job;
  assert.equal(job.id, made.data.id);
  assert.equal((await answerWith(mac, job.id, { signature: cardSigns(ids.card, job.attrs) })).data.state, "signed");
});

test("bad requests are refused in words before anything waits", async () => {
  const pdf = await pdfDoc();
  for (const [o, status, said] of [
    [{ name: "Agreement.docx" }, 400, /ending in \.pdf/], [{ page: 9 }, 400, /page isn't in this PDF/], [{ x: 1, y: "", w: "", h: "" }, 400, /all of x, y, w and h/],
    [{ folder: "f/nope/x" }, 400, /./], [{ card: "abc" }, 404, /isn't known on Bruce's MacBook Pro/], [{ device: "" }, 404, /isn't paired/], [{ device: "0123456789ab" }, 404, /isn't paired/],
  ] as const) {
    const r = await ask(pdf, ids.card, o as Record<string, string | number>);
    assert.equal(r.status, status, `${JSON.stringify(o)}: ${JSON.stringify(r.data)}`);
    assert.match(r.data.error, said);
  }
  const notPdf = await ask(Buffer.from("hello"), ids.card);
  assert.equal(notPdf.status, 400);
  assert.match(notPdf.data.error, /doesn't look like a PDF/);
  assert.deepEqual((await poll(mac, [ids.card])).data, { job: null }, "none of those became a job");
});

test("Bruce only: agent keys are refused on his routes, the helper's door takes no agent key, and the switch shuts both", async () => {
  const pdf = await pdfDoc(), routes: [string, string, unknown?][] = [
    ["GET", "/os/api/office/cac"], ["POST", "/os/api/office/cac/pair"], ["DELETE", "/os/api/office/cac/pair"], ["DELETE", `/os/api/office/cac/devices/${macId}`],
    ["POST", `/os/api/office/cac/sign?${q({ card: fp(ids.card), folder: DOCS, name: "Agent.pdf" })}`, pdf], ["GET", "/os/api/office/cac/jobs/0123456789abcdef"], ["DELETE", "/os/api/office/cac/jobs/0123456789abcdef"],
  ];
  for (const [method, path, b] of routes) {
    const both = await call(method, path, b, { authorization: `Bearer ${AGENT_KEY}` });
    assert.equal(both.status, 403, `${method} ${path}`);
    assert.match(both.data.error, /Only Bruce can/);
    assert.equal((await call(method, path, b, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" })).status, 403, `${method} ${path} (no cookie)`);
    assert.equal((await call(method, path.replace("/os/api/office/", "/os/api/agent/office/"), b, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" })).status, 404, `agent ${method} ${path}`);
  }
  const signer: [string, string, unknown?][] = [["GET", "/os/api/signer/jobs?wait=0"], ["PUT", "/os/api/signer/cards", { cards: [] }], ["GET", "/os/api/signer/jobs/0123456789abcdef"], ["POST", "/os/api/signer/jobs/0123456789abcdef", {}], ["DELETE", "/os/api/signer/device"]];
  for (const [method, path, b] of signer) assert.equal((await call(method, path, b, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" })).status, 403, `agent on ${method} ${path}`);
  assert.equal((await get("/os/api/office/cac")).data.devices.length, 1, "the Mac is still paired");
  assert.ok(!docs().includes("Agent.pdf"));

  await stop(srv);
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  writeFileSync(join(box.dir, "config.json"), JSON.stringify({ ...cfg, features: { office: false } }));
  srv = await start(box, { BWOS_NAS_ROOT: join(box.dir, "no-nas") });
  for (const [method, path, b] of routes) assert.deepEqual([(await call(method, path, b)).status, (await call(method, path, b)).data.error], [404, FEATURE_OFF], `${method} ${path}`);
  for (const [method, path, b] of [...signer, ["POST", "/os/api/signer/pair", { code: "ABCDE-FGHJK" }]] as [string, string, unknown?][]) {
    const r = await mac(method, path, b);
    assert.deepEqual([r.status, r.data.error], [404, FEATURE_OFF], `${method} ${path}`);
  }
  await stop(srv);
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_NAS_ROOT: join(box.dir, "no-nas") });
});

test("unpairing: from Settings, or the helper itself; its secret stops working at once", async () => {
  assert.equal((await mac("GET", "/os/api/signer/jobs?wait=0")).status, 200);
  const waiting = await ask(await pdfDoc(), ids.card, { name: "Never.pdf" });
  assert.deepEqual((await del(`/os/api/office/cac/devices/${macId}`)).data, { ok: true });
  assert.equal((await mac("GET", "/os/api/signer/jobs?wait=0")).status, 403);
  const j = (await jobOf(waiting.data.id)).data;
  assert.equal(j.state, "cancelled", "a job for a card no paired Mac has is called off");
  assert.match(j.message, /unpaired/);
  assert.equal((await del(`/os/api/office/cac/devices/${macId}`)).status, 404);

  const again = await pairOne("Bruce's MacBook Pro");
  assert.deepEqual((await again.h("DELETE", "/os/api/signer/device")).data, { ok: true });
  assert.equal((await again.h("GET", "/os/api/signer/jobs?wait=0")).status, 403);
  assert.deepEqual((await get("/os/api/office/cac")).data.devices, []);
  assert.deepEqual(JSON.parse(readFileSync(join(cacDir, "devices.json"), "utf8")), []);
});

test("a second PDF reader (pdf.js) opens every file the card signed without repairing it, and sees its signature fields", async (t) => {
  let pdfjs: any;
  try { pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs"); } catch { return t.skip("pdf.js doesn't run in this Node"); }
  for (const name of docs()) {
    const said: string[] = [], log = console.log, warn = console.warn;
    console.log = console.warn = (...a: unknown[]) => { said.push(a.join(" ")); };
    try {
      const task = pdfjs.getDocument({ data: new Uint8Array(readFileSync(join(proj, "Docs", name))), verbosity: pdfjs.VerbosityLevel.WARNINGS, useSystemFonts: false, isEvalSupported: false });
      const doc = await task.promise, sigs: string[] = [];
      for (let i = 1; i <= doc.numPages; i++) sigs.push(...(await (await doc.getPage(i)).getAnnotations()).filter((a: any) => a.fieldType === "Sig").map((a: any) => a.fieldName));
      await task.destroy();
      const expected = (await post("/os/api/office/verify", readFileSync(join(proj, "Docs", name)))).data.signatures.length;
      assert.equal(sigs.length, expected, `${name}: ${sigs}`);
      assert.deepEqual(said.filter((x) => /xref|Indexing|Invalid|recover/i.test(x)), [], `${name}: pdf.js had to repair it`);
    } finally { console.log = log; console.warn = warn; }
  }
});

test("a device secret is in the pairing answer and nowhere else: no other response, no file, no log line", () => {
  assert.ok(secrets.length >= 3);
  for (const secret of secrets) {
    const tail = secret.slice(4);
    assert.deepEqual(seen.filter((s) => s.body.includes(tail)).map((s) => s.path), ["/os/api/signer/pair"], "only its own pairing answer");
    assert.ok(!logOf(srv).includes(tail));
    for (const f of docs()) assert.ok(!readFileSync(join(proj, "Docs", f)).toString("latin1").includes(tail), f);
  }
});
