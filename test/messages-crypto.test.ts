// Messages' sealing on its own (server/messages-crypto.ts): the published examples its key handling must agree with, the
// known-answer vectors in test/fixtures/messages-vectors.json (for another language to check later), the check-word list
// pinned by its hash, and every way a sealed message must fail to open: tampered, for someone else, signed by another key.
// BWOS_WRITE_VECTORS=1 writes the vectors file again (only when the format changes on purpose; review the diff).
import assert from "node:assert/strict";
import { createHash, createHmac, diffieHellman, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CHECK_WORDS } from "../src/lib/check-words.ts";
import {
  aadOf, b64u, boxKeyOf, boxPair, checkWords, envelopeOf, fingerprint, fp, open, seal, SealError, signBox, signPair, unb64u, type Envelope, type KeyPair,
} from "../server/messages-crypto.ts";

const VECTORS = join(import.meta.dirname, "fixtures", "messages-vectors.json");
const hex = (s: string) => Buffer.from(s, "hex");

test("the check-word list is the fixed one: 2,048 plain words, each its own first four letters", () => {
  assert.equal(CHECK_WORDS.length, 2048);
  assert.equal(new Set(CHECK_WORDS).size, 2048);
  assert.equal(new Set(CHECK_WORDS.map((w) => w.slice(0, 4))).size, 2048);
  assert.ok(CHECK_WORDS.every((w) => /^[a-z]{4,6}$/.test(w)));
  assert.deepEqual([...CHECK_WORDS], [...CHECK_WORDS].sort(), "A to Z");
  // a word's place is part of the wire contract: this hash may never change
  assert.equal(createHash("sha256").update(CHECK_WORDS.join("\n")).digest("hex"), "d811e454f90c8bb5d48f83e6e68d78119f623af32bd3f2a9d5704f2a3232ba03");
});

test("key handling agrees with the published examples (RFC 8032 test 1, RFC 7748 §6.1)", () => {
  const ed = signPair(hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
  assert.equal(unb64u(ed.pub).toString("hex"), "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
  const alice = boxPair(hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a"));
  const bob = boxPair(hex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb"));
  assert.equal(unb64u(alice.pub).toString("hex"), "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a");
  assert.equal(unb64u(bob.pub).toString("hex"), "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
  const x = (k: KeyPair) => createPrivateKey({ key: Buffer.concat([hex("302e020100300506032b656e04220420"), unb64u(k.priv)]), format: "der", type: "pkcs8" });
  const shared = diffieHellman({ privateKey: x(alice), publicKey: createPublicKey({ key: { kty: "OKP", crv: "X25519", x: bob.pub }, format: "jwk" }) });
  assert.equal(shared.toString("hex"), "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");
});

/** HKDF-SHA-256 done again by hand from HMAC (RFC 5869), to hold the library call to the spec. */
function hkdf(ikm: Buffer, salt: Buffer, info: string, len: number) {
  const prk = createHmac("sha256", salt).update(ikm).digest();
  let t = Buffer.alloc(0), out = Buffer.alloc(0);
  for (let i = 1; out.length < len; i++) { t = createHmac("sha256", prk).update(Buffer.concat([t, Buffer.from(info), Buffer.from([i])])).digest(); out = Buffer.concat([out, t]); }
  return out.subarray(0, len);
}

// the known-answer case: fixed seeds (TEST ONLY, never a real key), a fixed body, a fixed fresh key and nonce
function vectors() {
  const a = signPair(hex("1111111111111111111111111111111111111111111111111111111111111111"));
  const b = signPair(hex("2222222222222222222222222222222222222222222222222222222222222222"));
  const bBox = boxPair(hex("3333333333333333333333333333333333333333333333333333333333333333"));
  const box = signBox(b, { id: "Qm94S2V5MDAwMDAx", pub: bBox.pub, createdAt: 1_765_300_000_000 });
  const link = "TGlua0lkMDAwMDAwMDAwMDAw", id = "TXNnSWQwMDAwMDAwMDAwMDAx";
  const body = Buffer.from(JSON.stringify({ v: 1, id, link, from: fp(a.pub), to: fp(b.pub), n: 1, at: 1_765_300_100_000, kind: "text", text: "Hi Sam. Héllo ✓" }), "utf8");
  const ephSeed = hex("4444444444444444444444444444444444444444444444444444444444444444"), nonce = hex("555555555555555555555555");
  const env = seal({ id, link, body, sign: a, to: { id: box.id, pub: box.pub } }, { eph: ephSeed, nonce });
  const eph = boxPair(ephSeed);
  const shared = diffieHellman({
    privateKey: createPrivateKey({ key: Buffer.concat([hex("302e020100300506032b656e04220420"), ephSeed]), format: "der", type: "pkcs8" }),
    publicKey: createPublicKey({ key: { kty: "OKP", crv: "X25519", x: box.pub }, format: "jwk" }),
  });
  const key = hkdf(shared, Buffer.concat([unb64u(eph.pub), unb64u(box.pub)]), "bwmsg1 key", 32);
  return {
    note: "Messages known-answer vectors (docs/MESSAGES.md). TEST-ONLY keys: never use these seeds for anything real. Strings are base64url without padding unless named *_hex.",
    a: { sign_seed_hex: "11".repeat(32), sign_pub: a.pub, fingerprint: fp(a.pub), card: { v: 1, name: "Robin", sign: a.pub } },
    b: { sign_seed_hex: "22".repeat(32), sign_pub: b.pub, fingerprint: fp(b.pub), box_seed_hex: "33".repeat(32), box },
    box_signed_text: `bwbox1|${box.id}|${box.pub}|${box.createdAt}`,
    check_words: checkWords(fingerprint(a.pub), fingerprint(b.pub)),
    message: {
      body_utf8: body.toString("utf8"),
      signed_prefix: "bwmsg1\n",
      signature: b64u(sign(null, Buffer.concat([Buffer.from("bwmsg1\n"), body]), createPrivateKey({ key: Buffer.concat([hex("302e020100300506032b657004220420"), unb64u(a.priv)]), format: "der", type: "pkcs8" }))),
      eph_seed_hex: ephSeed.toString("hex"), eph_pub: eph.pub, nonce_hex: nonce.toString("hex"),
      shared_secret_hex: shared.toString("hex"), key_hex: key.toString("hex"),
      aad: aadOf(link, box.id, id).toString("utf8"),
      envelope: env,
    },
  };
}

test("the known-answer vectors: the fixture is what this code makes, and its parts hold up on their own", () => {
  const made = vectors();
  if (process.env.BWOS_WRITE_VECTORS === "1") writeFileSync(VECTORS, JSON.stringify(made, null, 2) + "\n");
  const fixed = JSON.parse(readFileSync(VECTORS, "utf8"));
  assert.deepEqual(made, fixed, "the vectors file still matches the code (regenerate only for a deliberate format change)");
  // the fingerprint, by hand
  assert.equal(fixed.a.fingerprint, b64u(createHash("sha256").update("bwcard1\n").update(unb64u(fixed.a.sign_pub)).digest()));
  // the box key's signature checks with B's card key, and not with A's
  assert.ok(boxKeyOf(fixed.b.box, fixed.b.sign_pub));
  assert.equal(boxKeyOf(fixed.b.box, fixed.a.sign_pub), null);
  // the check words, by hand: the smaller fingerprint first, twelve words of 11 bits each from the top bit (132 bits)
  const [lo, hi] = [unb64u(fixed.a.fingerprint), unb64u(fixed.b.fingerprint)].sort(Buffer.compare);
  const h = createHash("sha256").update("bwcheck1\n").update(lo).update(hi).digest();
  const bits = [...h].map((x) => x.toString(2).padStart(8, "0")).join("");
  assert.equal(fixed.check_words.length, 12);
  assert.deepEqual(fixed.check_words, Array.from({ length: 12 }, (_, i) => CHECK_WORDS[parseInt(bits.slice(i * 11, i * 11 + 11), 2)]));
  assert.deepEqual(checkWords(unb64u(fixed.b.fingerprint), unb64u(fixed.a.fingerprint)), fixed.check_words, "the same either way round");
  // the receiver opens it with the box key's private half, and the body is exactly what was signed
  const bBox = boxPair(hex(fixed.b.box_seed_hex));
  const opened = open(fixed.message.envelope, (id) => (id === fixed.b.box.id ? bBox : null), fixed.a.sign_pub);
  assert.equal(opened.body.toString("utf8"), fixed.message.body_utf8);
});

test("a sealed message opens only as it was sealed, for the one it was sealed for, signed by the one who sent it", () => {
  const robin = signPair(), sam = signPair(), mallory = signPair();
  const samBox = boxPair(), otherBox = boxPair();
  const box = signBox(sam, { id: "c2FtQm94S2V5MDAx", pub: samBox.pub, createdAt: Date.now() });
  const link = "bGlua0ZvclRlc3RpbmcwMQ", id = "bWVzc2FnZUZvclRlc3Q";
  const body = Buffer.from(JSON.stringify({ v: 1, id, link, kind: "text", text: "Lunch at noon?" }));
  const env = seal({ id, link, body, sign: robin, to: box });
  const samKeys = (k: string) => (k === box.id ? samBox : null);
  assert.equal(open(env, samKeys, robin.pub).body.toString(), body.toString());
  const fails = (e: Envelope, why: SealError["why"], keys = samKeys, sender = robin.pub) =>
    assert.throws(() => open(e, keys, sender), (err: unknown) => err instanceof SealError && err.why === why);
  // tampering with any part
  const ct = unb64u(env.ct); ct[5] ^= 1;
  fails({ ...env, ct: b64u(ct) }, "open");
  const nonce = unb64u(env.nonce); nonce[0] ^= 1;
  fails({ ...env, nonce: b64u(nonce) }, "open");
  fails({ ...env, id: "bWVzc2FnZUZvclRlc3Q2" }, "open", samKeys);           // the id is in the additional data
  fails({ ...env, link: "bGlua0ZvclRlc3RpbmcwMg" }, "open");                // so is the link
  fails({ ...env, eph: boxPair().pub }, "open");                            // and the fresh key goes into the key
  // for someone else: a box key nobody here has, or the right id with another key's private half
  fails(env, "box", () => null);
  fails(env, "open", (k) => (k === box.id ? otherBox : null));
  // signed by someone else: Mallory seals to Sam's box but can't sign as Robin
  const forged = seal({ id, link, body, sign: mallory, to: box });
  fails(forged, "signature");
  // the envelope shape: exactly its seven fields, canonical base64url, within its size
  assert.ok(envelopeOf(JSON.parse(JSON.stringify(env))));
  assert.equal(envelopeOf({ ...env, extra: 1 }), null);
  assert.equal(envelopeOf({ ...env, v: 2 }), null);
  assert.equal(envelopeOf({ ...env, nonce: env.nonce + "A" }), null);
  assert.equal(envelopeOf({ ...env, eph: env.eph.slice(0, -1) + (env.eph.endsWith("A") ? "B" : "A") + "=" }), null);
  assert.equal(envelopeOf({ ...env, id: "short" }), null);
  assert.equal(envelopeOf({ ...env, link: "has|a|bar|in|it|1234" }), null);
  assert.equal(envelopeOf({ ...env, ct: b64u(Buffer.alloc(70 * 1024)) }), null, "over 64 KiB");
});

test("a box key is taken only exactly as signed, by the card it claims", () => {
  const sam = signPair(), robin = signPair();
  const box = signBox(sam, { id: "c2FtQm94S2V5MDAy", pub: boxPair().pub, createdAt: 1_765_300_000_000 });
  assert.ok(boxKeyOf(box, sam.pub));
  assert.equal(boxKeyOf(box, robin.pub), null);
  assert.equal(boxKeyOf({ ...box, createdAt: box.createdAt + 1 }, sam.pub), null);
  assert.equal(boxKeyOf({ ...box, pub: boxPair().pub }, sam.pub), null);
  assert.equal(boxKeyOf({ ...box, id: "c2FtQm94S2V5MDAz" }, sam.pub), null);
  assert.equal(boxKeyOf({ ...box, more: true }, sam.pub), null);
  assert.throws(() => signBox(sam, { id: "bad|id|here|0000", pub: boxPair().pub, createdAt: 1 }));
});
