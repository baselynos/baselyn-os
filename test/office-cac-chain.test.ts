// CAC signing, the certificate side (server/office-cac.ts): which of a card's certificates may sign, where a
// certificate says its issuer can be fetched (AIA, RFC 5280 §4.2.2.1), what an AIA link hands back (one certificate, a
// .p7c bundle, PEM), and walking up to the root with every link checked. No network: the fetcher is a stand-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { der, dodLike, issue, oid } from "./office-cac-helpers.ts";

const box = mkdtempSync(join(tmpdir(), "bwos-cac-chain-"));
writeFileSync(join(box, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4199, library: { root: box } }));
process.env.BWOS_CONFIG = join(box, "config.json");
process.env.BWOS_DATA = join(box, "data");
const cac = await import("../server/office-cac.ts");

// a certs-only CMS SignedData (RFC 5652 §5.1; what a .p7c is), made by hand
const p7c = (...certs: Buffer[]) => der(0x30, oid("1.2.840.113549.1.7.2"), der(0xa0, der(0x30, der(2, Buffer.from([1])), der(0x31), der(0x30, oid("1.2.840.113549.1.7.1")), der(0xa0, ...certs), der(0x31))));

test("key usage: only the card's signing certificate (digitalSignature + nonRepudiation) counts as one", () => {
  const d = dodLike();
  assert.deepEqual(cac.keyUsage(d.card.der), { digitalSignature: true, nonRepudiation: true });
  assert.deepEqual(cac.keyUsage(d.ec.der), { digitalSignature: true, nonRepudiation: true });
  assert.deepEqual(cac.keyUsage(d.auth.der), { digitalSignature: true, nonRepudiation: false }, "PIV authentication");
  assert.deepEqual(cac.keyUsage(d.ca.der), { digitalSignature: false, nonRepudiation: false });
  assert.equal(cac.keyUsage(issue("No Usage", { usage: "none" }).der), null);
  assert.equal(cac.keyUsage(Buffer.from("not a certificate")), null);
});

test("AIA: the caIssuers links, http(s) only", () => {
  const d = dodLike("http://crl.example.test/sign/TESTIDCA_99.cer");
  assert.deepEqual(cac.caIssuers(d.card.der), ["http://crl.example.test/sign/TESTIDCA_99.cer"]);
  assert.deepEqual(cac.caIssuers(d.root.der), []);
  const odd = issue("Odd", { aia: ["ldap://dir.example.test/cn=CA", "https://ok.example.test/ca.p7c", "http://has space.test/x"] });
  assert.deepEqual(cac.caIssuers(odd.der), ["https://ok.example.test/ca.p7c"]);
});

test("what an AIA link hands back: one DER certificate, a .p7c bundle, or PEM; anything else is nothing", () => {
  const d = dodLike(), fps = (xs: { fingerprint256: string }[]) => xs.map((x) => x.fingerprint256);
  assert.deepEqual(fps(cac.certsIn(d.ca.der)), [d.ca.cert.fingerprint256]);
  assert.deepEqual(fps(cac.certsIn(p7c(d.ca.der, d.root.der))), [d.ca.cert.fingerprint256, d.root.cert.fingerprint256]);
  assert.deepEqual(fps(cac.certsIn(Buffer.from(d.ca.pem + "\n" + d.root.pem))), [d.ca.cert.fingerprint256, d.root.cert.fingerprint256]);
  const pemP7 = `-----BEGIN PKCS7-----\n${p7c(d.root.der).toString("base64").replace(/.{64}/g, "$&\n")}\n-----END PKCS7-----\n`;
  assert.deepEqual(fps(cac.certsIn(Buffer.from(pemP7))), [d.root.cert.fingerprint256]);
  for (const junk of [Buffer.from("<html>Not Found</html>"), Buffer.alloc(0), Buffer.from([0x30, 0x82, 0xff, 0xff, 0])]) assert.deepEqual(cac.certsIn(junk), []);
});

test("linking up: each issuer is checked against the certificate it signed; an impostor with the same name is passed over", () => {
  const d = dodLike(), fps = (xs: { fingerprint256: string }[]) => xs.map((x) => x.fingerprint256);
  const impostor = issue("TEST ID CA-99", { usage: "ca" }); // the same name, someone else's key
  assert.deepEqual(fps(cac.linked(d.card.cert, [impostor.cert, d.root.cert, d.auth.cert, d.ca.cert])), [d.ca.cert.fingerprint256, d.root.cert.fingerprint256]);
  assert.deepEqual(fps(cac.linked(d.card.cert, [impostor.cert])), []);
  assert.deepEqual(fps(cac.linked(d.root.cert, [d.ca.cert])), [], "a root has nothing above it");
});

test("walking AIA up to the root: DoD-style links, a .p7c at the top; a dead link or a self-signed root ends it", async () => {
  const root = issue("Test Root CA 3", { usage: "ca" });
  const ca = issue("TEST ID CA-99", { by: root, usage: "ca", aia: ["http://crl.example.test/issuedto/TESTROOTCA3_IT.p7c"] });
  const card = issue("BALDWIN.MORGAN.Q.1234567890", { by: ca, aia: ["http://crl.example.test/sign/TESTIDCA_99.cer"] });
  const impostor = issue("Test Root CA 3", { usage: "ca" });
  const served: Record<string, Buffer> = {
    "http://crl.example.test/sign/TESTIDCA_99.cer": ca.der,
    "http://crl.example.test/issuedto/TESTROOTCA3_IT.p7c": p7c(impostor.der, root.der),
  };
  const asked: string[] = [];
  const get = async (url: string) => { asked.push(url); if (!served[url]) throw new Error("404"); return served[url]; };
  const chain = await cac.issuerChain(card.cert, get);
  assert.deepEqual(chain.map((x) => x.fingerprint256), [ca.cert.fingerprint256, root.cert.fingerprint256]);
  assert.deepEqual(asked, Object.keys(served));

  assert.deepEqual(await cac.issuerChain(card.cert, async () => { throw new Error("offline"); }), [], "no network: no chain, no error");
  const top = issue("Top CA", { usage: "ca", aia: ["http://loop.example.test/self.cer"] }); // a root that points at itself
  const under = issue("Under", { by: top, aia: ["http://loop.example.test/self.cer"] });
  let calls = 0;
  const once = await cac.issuerChain(under.cert, async () => { calls++; return top.der; });
  assert.deepEqual([once.map((x) => x.fingerprint256), calls], [[top.cert.fingerprint256], 1], "the root isn't fetched again");
});
