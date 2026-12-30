// Trusted timestamps on PDF signatures (RFC 3161, PAdES B-T), against a stand-in time server (office-tsa.ts): the token
// goes in as the signature's signature-time-stamp attribute, over the SHA-256 of the signature value and nothing else;
// verify() reports it; the CMS and the byte range still hold; and every way a time server can fail (down, slow, refusing,
// the wrong hash, the wrong nonce, a bad signature, not a time-stamping certificate, not a timestamp reply, too big, a
// redirect elsewhere, a token that won't fit) signs without one, saying so. Signing runs in this process; the routes,
// the note in their answers and the log line are in office-sign.test.ts and office-cac.test.ts.
process.env.BWOS_DATA ??= (await import("node:fs")).mkdtempSync(`${(await import("node:os")).tmpdir()}/bwos-timestamp-data-`);
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, sign as signWith, type X509Certificate } from "node:crypto";
import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { dated, signPdfReport, verify, type Place, type Signer } from "../server/office-sign.ts";
import { timestampUrl, transport, tsaLimits } from "../server/office-timestamp.ts";
import { config } from "../server/config.ts";
import { signDate } from "../src/lib/office.ts";
import { dodLike, issue, type Who } from "./office-cac-helpers.ts";
import { closedPort, cmsAt, imprintOf, readQuery, standInTsa, tokensIn, TSA_NAME, type Tsa, type TsaMode } from "./office-tsa.ts";
import { PDFKIT_ON, pdfkit } from "./office-pdf-readers.ts";

let tsa: Tsa;
before(async () => { tsa = await standInTsa(); });
after(async () => { await tsa?.close(); });

const own = issue("Morgan Baldwin", { usage: "sign", email: "bruce@bruceworks.test" }); // this machine's certificate (local())
const dod = dodLike();
const signerOf = (w: Who, chain: X509Certificate[] = [], pades = false): Signer => ({
  chain: [w.cert, ...chain], kind: w.key.asymmetricKeyType === "ec" ? "ec" : "rsa", pades,
  sign: async (attrs) => signWith("sha256", attrs, w.key.asymmetricKeyType === "ec" ? { key: w.key, dsaEncoding: "der" } : w.key),
});
const OWN = signerOf(own), CARD = signerOf(dod.card, [dod.ca.cert, dod.root.cert], true); // the CAC path: PAdES, the card's chain
const at = (o: Partial<Place> = {}): Place => ({ page: 1, rect: [72, 100, 220, 60], reason: "I agree", location: "San Diego", timestamp: tsa.url, ...o });
async function pdf(text = "Agreement") {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([612, 792]).drawText(text, { x: 72, y: 700, size: 18, font });
  doc.addPage([612, 792]).drawText("Signed here", { x: 72, y: 140, size: 12, font });
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}
/** The log lines a call prints. */
async function logged<T>(f: () => Promise<T>): Promise<{ out: T; lines: string[] }> {
  const lines: string[] = [], was = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try { return { out: await f(), lines }; } finally { console.log = was; }
}
/** The signed file holds: one more signature, valid, covering it all, its gap exactly /Contents' hex string. */
function holds(out: Buffer, n = 1) {
  const v = verify(out), last = v.signatures[v.signatures.length - 1], c = cmsAt(out);
  assert.equal(v.signatures.length, n);
  assert.deepEqual([last.valid, last.coversWholeFile, last.changedAfter], [true, true, false], last.problem ?? "");
  assert.equal(c.range[0], 0);
  assert.equal(c.range[2] + c.range[3], out.length, "the byte range reaches the end of the file");
  assert.ok(c.gapIsContents, "what the range leaves out is the /Contents hex string, and only that");
  return { v, last, c };
}

for (const [path, signer] of [["own certificate", OWN], ["CAC (PAdES)", CARD]] as const) {
  test(`${path}: the token goes in over the signature value's SHA-256, verify() reports it, and the CMS and byte range hold`, async () => {
    tsa.mode = "ok";
    const asked = tsa.asked, doc = await pdf(`Timestamped ${path}`);
    const { out: r, lines } = await logged(() => signPdfReport(signer, doc, at()));
    assert.equal(r.note, null);
    assert.equal(tsa.asked, asked + 1, "one request a signature");
    assert.deepEqual(r.timestamp, { by: TSA_NAME, at: tsa.lastAt!.toISOString() });
    const { last, c } = holds(r.pdf);
    assert.equal(last.subFilter, signer.pades ? "ETSI.CAdES.detached" : "adbe.pkcs7.detached");
    assert.deepEqual(last.timestamp, { by: TSA_NAME, at: tsa.lastAt!.toISOString(), says: `Timestamped by ${TSA_NAME} at ${tsa.lastAt!.toISOString().replace("T", " ").replace(".000Z", " UTC")}` });
    assert.equal(last.signedAt, tsa.lastAt!.toISOString(), "the timestamp's time is the signing time");
    // read by hand: the unsigned attribute holds the very token the time server sent, over the signature value's hash
    const { signature, tokens } = tokensIn(c.cms), sha = createHash("sha256").update(signature).digest();
    assert.deepEqual(tokens, [tsa.tokens[tsa.tokens.length - 1]]);
    assert.deepEqual(imprintOf(tokens[0]), sha);
    // what went to the time server: a TimeStampReq and nothing else (the hash, a nonce, certReq), as timestamp-query
    const q = tsa.queries[tsa.queries.length - 1], read = readQuery(q);
    assert.ok(read.whole);
    assert.deepEqual([read.hash, read.certReq, read.nonce?.length, read.parts], [sha, true, 8, 4]);
    assert.ok(q.length < 80, `${q.length} bytes`);
    assert.equal(tsa.types[tsa.types.length - 1], "application/timestamp-query");
    // one log line: the host and how it went, never the hash or the nonce
    assert.deepEqual(lines, [`office: timestamp from ${tsa.host}: granted`]);
    // pdf.js opens it without repairing it and sees the signature field; so does PDFKit, when it's here
    await opens(r.pdf, 1);
  });
}

test("a second signature after a timestamped one: both timestamped, both hold", async () => {
  tsa.mode = "ok";
  const one = (await signPdfReport(OWN, await pdf("Twice"), at({ page: 0, rect: [72, 600, 180, 50] }))).pdf;
  const two = await signPdfReport(CARD, one, at({ look: { lines: ["Digitally signed by BALDWIN.MORGAN", "Date: 10/13/2026"] } }));
  assert.equal(two.note, null);
  assert.deepEqual(two.pdf.subarray(0, one.length), one, "the first file is untouched at the front");
  const v = verify(two.pdf).signatures;
  assert.deepEqual(v.map((s) => [s.valid, s.timestamp?.by]), [[true, TSA_NAME], [true, TSA_NAME]]);
  assert.match(boxText(two.pdf), /^Date: \d{4}\.\d\d\.\d\d \d\d:\d\d:\d\d [+-]\d\d'\d\d'$/m, "the box's date-only line got this machine's time");
  await opens(two.pdf, 2);
});
/** pdf.js opens the file without repairing it and sees `sigs` signature fields; PDFKit opens it (BWOS_PDFKIT=1). */
async function opens(p: Buffer, sigs: number) {
  const said: string[] = [], log = console.log, warn = console.warn;
  console.log = console.warn = (...a: unknown[]) => { said.push(a.join(" ")); };
  try {
    const task = getDocument({ data: new Uint8Array(p), verbosity: 1, useSystemFonts: false, isEvalSupported: false }), doc = await task.promise, found: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) found.push(...(await (await doc.getPage(i)).getAnnotations()).filter((a: any) => a.fieldType === "Sig").map((a: any) => a.fieldName));
    await task.destroy();
    assert.equal(found.length, sigs, String(found));
    assert.deepEqual(said.filter((x) => /xref|Indexing|Invalid|recover/i.test(x)), [], "pdf.js had to repair it");
  } finally { console.log = log; console.warn = warn; }
  if (PDFKIT_ON) { const kit = pdfkit(p); assert.ok(kit.opened && !kit.locked, "PDFKit opens it"); assert.equal(kit.pageCount, 2); }
}
// the words of the newest box's appearance (hex strings shown with Tj, in Helvetica's WinAnsi)
function boxText(p: Buffer) { return [...p.toString("latin1").matchAll(/<([0-9a-f]+)> Tj/g)].map((m) => Buffer.from(m[1], "hex").toString("latin1")).join("\n"); }

const FAILS: [TsaMode | "down" | "bad address", RegExp, RegExp][] = [
  ["down", /the time server didn't answer\.$/, /: no answer \(ECONNREFUSED\)$/],
  ["drop", /the time server didn't answer\.$/, /: no answer \((ECONNRESET|socket hang up)\)$|: the answer broke off$/],
  ["slow", /the time server didn't answer\.$/, /: no answer in time$/],
  ["status", /the time server turned the request down\.$/, /: turned down \(PKIStatus 2\)$/],
  ["imprint", /the time server's answer didn't check out\.$/, /didn't check out \(a hash that isn't this signature's\)$/],
  ["nonce", /the time server's answer didn't check out\.$/, /didn't check out \(not this request's nonce\)$/],
  ["signature", /the time server's answer didn't check out\.$/, /didn't check out \(a signature that doesn't match its certificate\)$/],
  ["eku", /the time server's answer didn't check out\.$/, /didn't check out \(a certificate that isn't only for time-stamping, critically\)$/],
  // RFC 3161 §2.3: the extended key usage is critical and holds id-kp-timeStamping alone
  ["ekuMore", /the time server's answer didn't check out\.$/, /didn't check out \(a certificate that isn't only for time-stamping, critically\)$/],
  ["ekuSoft", /the time server's answer didn't check out\.$/, /didn't check out \(a certificate that isn't only for time-stamping, critically\)$/],
  // every signing-certificate attribute present must name the certificate: a wrong v1 isn't outweighed by a right v2
  ["essV1", /the time server's answer didn't check out\.$/, /didn't check out \(a signing-certificate attribute that doesn't name its certificate\)$/],
  ["essV2", /the time server's answer didn't check out\.$/, /didn't check out \(a signing-certificate attribute that doesn't name its certificate\)$/],
  ["essSerial", /the time server's answer didn't check out\.$/, /didn't check out \(a signing-certificate attribute that doesn't name its certificate\)$/],
  ["essNone", /the time server's answer didn't check out\.$/, /didn't check out \(no signing-certificate attribute\)$/],
  // a redirect to the same host with a user name in it (one node can't even decode) isn't followed
  ["creds", /the time server's answer wasn't a timestamp\.$/, /: a redirect it won't follow \(HTTP 307\)$/],
  ["type", /the time server's answer wasn't a timestamp\.$/, /: not a timestamp reply \(text\/html\)$/],
  ["huge", /the time server's answer wasn't a timestamp\.$/, /: an answer over 64 KB$/],
  ["elsewhere", /the time server's answer wasn't a timestamp\.$/, /: a redirect it won't follow \(HTTP 307\)$/],
  ["fat", /the time server's answer was too big to fit in the signature\.$/, /: a token too big to fit$/],
  ["bad address", /the time server's address in the config isn't a web address\.$/, /^office: timestamp from \(config\): office\.timestampUrl isn't an http\(s\) address$/],
];
for (const [mode, note, line] of FAILS) {
  test(`time server ${mode}: signed without a timestamp, saying so, and the signature holds (both paths)`, async () => {
    const url = mode === "down" ? `http://127.0.0.1:${await closedPort()}/` : mode === "bad address" ? "ftp://timestamp.example/" : tsa.url;
    tsa.mode = mode === "down" || mode === "bad address" ? "ok" : mode;
    const was = tsaLimits.timeoutMs;
    if (mode === "slow") tsaLimits.timeoutMs = 600;
    try {
      for (const signer of [OWN, CARD]) {
        const asked = tsa.asked, t0 = Date.now();
        const { out: r, lines } = await logged(async () => signPdfReport(signer, await pdf(`No stamp ${mode}`), at({ timestamp: url })));
        assert.match(r.note ?? "", /^Signed without a trusted timestamp: /);
        assert.match(r.note!, note);
        assert.equal(r.timestamp, null);
        const { last, c } = holds(r.pdf);
        assert.equal(last.timestamp, null);
        assert.deepEqual(tokensIn(c.cms).tokens, [], "no token in the signature");
        assert.equal(lines.length, 1, lines.join("\n"));
        assert.match(lines[0], line);
        assert.ok(!/[0-9a-f]{32}/i.test(lines[0]), "no hash in the log");
        assert.equal(tsa.asked - asked, mode === "down" || mode === "bad address" ? 0 : 1, "one request, no redirect followed");
        if (mode === "slow") assert.ok(Date.now() - t0 < 5000, "the wait ends at the time limit");
      }
    } finally { tsaLimits.timeoutMs = was; }
  });
}

test("a token with only SigningCertificateV2 (RFC 5816) is taken; the default stand-in carries both, as DigiCert's does", async () => {
  for (const mode of ["essV2Only", "ok"] as const) {
    tsa.mode = mode;
    const r = await signPdfReport(OWN, await pdf(`ESS ${mode}`), at());
    assert.deepEqual([r.note, r.timestamp?.by], [null, TSA_NAME], mode);
    assert.equal(holds(r.pdf).last.timestamp?.by, TSA_NAME);
  }
});

test("the transport throwing (at once, or later) never stops the signature being saved: it's signed without a timestamp, saying so", async () => {
  tsa.mode = "ok";
  const was = transport.ask;
  try {
    for (const fails of [() => { throw new URIError("URI malformed"); }, async () => { throw new TypeError("Invalid URL"); }]) {
      transport.ask = fails as typeof transport.ask;
      for (const signer of [OWN, CARD]) {
        const { out: r, lines } = await logged(async () => signPdfReport(signer, await pdf("Transport"), at()));
        assert.equal(r.note, "Signed without a trusted timestamp: the time server didn't answer.");
        assert.equal(r.timestamp, null);
        assert.equal(holds(r.pdf).last.timestamp, null);
        assert.equal(lines.length, 1, lines.join("\n"));
        assert.match(lines[0], new RegExp(`^office: timestamp from ${tsa.host}: the request failed \\((URIError|TypeError)\\)$`));
      }
    }
  } finally { transport.ask = was; }
});

test(`"off": no time server is asked, and nothing is said`, async () => {
  tsa.mode = "ok";
  const asked = tsa.asked;
  for (const timestamp of [null, undefined, ""]) {
    const r = await signPdfReport(OWN, await pdf("Off"), at({ timestamp }));
    assert.deepEqual([r.timestamp, r.note], [null, null]);
    assert.equal(holds(r.pdf).last.timestamp, null);
  }
  assert.equal(tsa.asked, asked);
  // the config key: "off" is none, unset is DigiCert's, anything else is that address (signRequest puts it in the Place)
  const office = (config as any).office;
  try {
    (config as any).office = { timestampUrl: "off" };
    assert.equal(timestampUrl(), null);
    (config as any).office = {};
    assert.equal(timestampUrl(), "http://timestamp.digicert.com");
    (config as any).office = { timestampUrl: " http://tsa.example/ts " };
    assert.equal(timestampUrl(), "http://tsa.example/ts");
  } finally { (config as any).office = office; }
});

test("the placeholder holds a realistic token: an RSA 4096 time server with a three-certificate chain, on the card's three-certificate chain", async () => {
  tsa.mode = "ok";
  const r = await signPdfReport(CARD, await pdf("Room"), at());
  const token = tsa.tokens[tsa.tokens.length - 1], c = cmsAt(r.pdf);
  assert.ok(token.length > 6000, `a token the size of a real one (${token.length} bytes)`);
  assert.ok(c.cms.length <= c.room, "it fits");
  assert.ok(c.room - c.cms.length > 1500, `room to spare (${c.room - c.cms.length} bytes)`);
});

test("the box's date line: kept when it has a time, given this machine's time as Acrobat writes it when it hasn't", () => {
  const now = new Date(2026, 9, 13, 14, 5, 22), when = signDate(now);
  assert.match(when, /^2026\.10\.13 14:05:22 [+-]\d\d'\d\d'$/);
  const lines = (l: string[]) => dated({ lines: l }, now).lines;
  assert.deepEqual(lines(["Digitally signed by A", "Date: 2026.10.13 09:00:00 -07'00'"]), ["Digitally signed by A", "Date: 2026.10.13 09:00:00 -07'00'"]);
  assert.deepEqual(lines(["Digitally signed by A", "Date: 10/13/2026", "Reason: I agree"]), ["Digitally signed by A", `Date: ${when}`, "Reason: I agree"]);
  assert.deepEqual(lines(["Digitally signed by A", "a@b.test", "Reason: I agree", "Place: Here"]), ["Digitally signed by A", "a@b.test", `Date: ${when}`, "Reason: I agree", "Place: Here"]);
  assert.deepEqual(lines(["Digitally signed by A"]), ["Digitally signed by A", `Date: ${when}`]);
});
