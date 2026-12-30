// Messages' sealing (docs/MESSAGES.md, "The wire"). Node's own crypto only, no other imports from the server, so a test
// (and the known-answer vectors in test/fixtures/messages-vectors.json) can use it on its own.
//
//   A person's card      { v: 1, name, sign, sig }: `sign` is their Ed25519 public key, raw 32 bytes in base64url;
//                        `sig` is that key's signature over "bwcard1 name\n" + sign + "\n" + name, so the name they gave
//                        can't be changed on the way without breaking the card.
//   Its fingerprint      SHA-256 of "bwcard1\n" followed by the raw public key (32 bytes).
//   A box key            { id, pub, createdAt, sig }: an X25519 public key (raw, base64url), its id, when it was made
//                        (whole milliseconds), signed by the card's key over "bwbox1|" + id + "|" + pub + "|" + createdAt.
//   Check words          SHA-256 of "bwcheck1\n" + the two fingerprints (raw bytes, the smaller first); its first 132
//                        bits, 11 at a time from the first byte's top bit, each a place in src/lib/check-words.ts:
//                        twelve words (six, 66 bits, could be matched by someone sitting between both people who
//                        tried about 2^33 substitute cards on each side; twelve can't).
//   One message          body = the exact UTF-8 bytes of its JSON; signed = Ed25519 over "bwmsg1\n" + body;
//                        plaintext = the 64 signature bytes + body; sealed with a fresh X25519 key pair against the
//                        receiver's box key: key = HKDF-SHA-256(shared secret, salt = fresh public key + box public key,
//                        info "bwmsg1 key", 32 bytes); ChaCha20-Poly1305, a random 12-byte nonce, additional data
//                        "bwmsg1|" + link + "|" + box id + "|" + message id. On the wire:
//                        { v: 1, id, link, box, eph, nonce, ct } (ct = ciphertext followed by the 16-byte tag).
//   A door call          (between two linked OSes, around the sealed messages; never part of one) Ed25519 by the caller's
//                        card key over "bwdoor1\n" + method + "\n" + path + "\n" + link + "\n" + time (whole ms) + "\n" +
//                        nonce + "\n" + the body's SHA-256 in hex. The answer: the host's card key over "bwdoor1 answer\n"
//                        + the host's card key + "\n" + the caller's card key + "\n" + the SHA-256 (hex) of the call's
//                        whole signed text above + "\n" + status + "\n" + the answer body's SHA-256 in hex: an answer
//                        counts only for the very call it answers, between these two OSes.
// Every string on the wire is base64url without padding, and only its one canonical spelling is taken. Ids are
// base64url too, so "|" can never appear inside one of the joined strings.
import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync,
  hkdfSync, randomBytes, sign as edSign, verify as edVerify, type KeyObject,
} from "node:crypto";
import { CHECK_WORDS } from "../src/lib/check-words.ts";

export const ENVELOPE_MAX = 64 * 1024;
/** Ids on the wire (messages, links, box keys): base64url, 16 to 64 characters. */
export const ID = /^[A-Za-z0-9_-]{16,64}$/;

export class SealError extends Error {
  why: "shape" | "box" | "open" | "signature" | "body";
  constructor(why: SealError["why"], message: string = why) { super(message); this.why = why; }
}

// ── bytes ────────────────────────────────────────────────
export const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
/** base64url, only in its one canonical spelling (no padding, no stray bits), optionally of an exact length. */
export function unb64u(s: unknown, len?: number): Buffer {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s)) throw new SealError("shape", "not base64url");
  const b = Buffer.from(s, "base64url");
  if (b.toString("base64url") !== s) throw new SealError("shape", "not canonical base64url");
  if (len !== undefined && b.length !== len) throw new SealError("shape", `not ${len} bytes`);
  return b;
}
const utf8 = (s: string) => Buffer.from(s, "utf8");
export const newId = (bytes = 16) => b64u(randomBytes(bytes));

// ── keys ─────────────────────────────────────────────────
// raw 32-byte seeds as PKCS#8 (RFC 8410): the fixed prefix, then the seed
const ED_PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");
const X_PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");
export type KeyPair = { pub: string; priv: string }; // both raw, base64url (priv: the 32-byte seed)

function pairFrom(prefix: Buffer, seed: Buffer): KeyPair {
  if (seed.length !== 32) throw new SealError("shape", "a seed is 32 bytes");
  const key = createPrivateKey({ key: Buffer.concat([prefix, seed]), format: "der", type: "pkcs8" });
  return { pub: createPublicKey(key).export({ format: "jwk" }).x!, priv: b64u(seed) };
}
/** An Ed25519 key pair from its seed (the vectors), or a fresh one. */
export const signPair = (seed: Buffer = randomBytes(32)) => pairFrom(ED_PKCS8, seed);
/** An X25519 key pair from its seed (the vectors), or a fresh one. */
export const boxPair = (seed: Buffer = randomBytes(32)) => pairFrom(X_PKCS8, seed);
const privKey = (prefix: Buffer, priv: string) => createPrivateKey({ key: Buffer.concat([prefix, unb64u(priv, 32)]), format: "der", type: "pkcs8" });
const pubKey = (crv: "Ed25519" | "X25519", pub: string): KeyObject => {
  unb64u(pub, 32);
  return createPublicKey({ key: { kty: "OKP", crv, x: pub }, format: "jwk" });
};
const signWith = (sign: KeyPair, text: Buffer) => b64u(edSign(null, text, privKey(ED_PKCS8, sign.priv)));
/** Does `sig` (base64url, 64 bytes) sign `text` with the Ed25519 key `signPub`? Anything malformed is no. */
function verifyWith(signPub: unknown, text: Buffer, sig: unknown): boolean {
  try { return edVerify(null, text, pubKey("Ed25519", signPub as string), unb64u(sig, 64)); } catch { return false; }
}

// ── a card and its fingerprint ───────────────────────────
export type Card = { v: 1; name: string; sign: string; sig: string };
export const cardText = (sign: string, name: string) => utf8(`bwcard1 name\n${sign}\n${name}`);
/** This OS's card: its name signed by its own card key. */
export function makeCard(sign: KeyPair, name: string): Card {
  return { v: 1, name, sign: sign.pub, sig: b64u(edSign(null, cardText(sign.pub, name), privKey(ED_PKCS8, sign.priv))) };
}
/** A card exactly as another OS (or an invite) gives it: v, name, sign and sig, the name signed by the card's own key.
 *  What the name may say (one plain line, its length) is the caller's to check. */
export function cardOf(value: unknown): Card | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).length !== 4 || v.v !== 1 || typeof v.name !== "string" || typeof v.sign !== "string" || typeof v.sig !== "string") return null;
  return verifyWith(v.sign, cardText(v.sign, v.name), v.sig) ? { v: 1, name: v.name, sign: v.sign, sig: v.sig } : null;
}
/** The fingerprint's 32 bytes. */
export const fingerprint = (signPub: string) => createHash("sha256").update(utf8("bwcard1\n")).update(unb64u(signPub, 32)).digest();
/** The fingerprint as it's written in a message's `from` and `to`. */
export const fp = (signPub: string) => b64u(fingerprint(signPub));

// ── box keys ─────────────────────────────────────────────
export type BoxKey = { id: string; pub: string; createdAt: number; sig: string };
export const boxText = (id: string, pub: string, createdAt: number) => `bwbox1|${id}|${pub}|${createdAt}`;
const wholeMs = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
export function signBox(sign: KeyPair, box: { id: string; pub: string; createdAt: number }): BoxKey {
  if (!ID.test(box.id) || !wholeMs(box.createdAt)) throw new SealError("shape", "a box key's id or time");
  unb64u(box.pub, 32);
  const sig = edSign(null, utf8(boxText(box.id, box.pub, box.createdAt)), privKey(ED_PKCS8, sign.priv));
  return { id: box.id, pub: box.pub, createdAt: box.createdAt, sig: b64u(sig) };
}
/** A box key as another OS sent it: exactly these four fields, each the right shape, signed by `signPub`. */
export function boxKeyOf(value: unknown, signPub: string): BoxKey | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).length !== 4 || typeof v.id !== "string" || !ID.test(v.id) || !wholeMs(v.createdAt) || typeof v.pub !== "string" || typeof v.sig !== "string") return null;
  try {
    unb64u(v.pub, 32);
    const sig = unb64u(v.sig, 64);
    if (!edVerify(null, utf8(boxText(v.id, v.pub, v.createdAt)), pubKey("Ed25519", signPub), sig)) return null;
  } catch { return null; }
  return { id: v.id, pub: v.pub, createdAt: v.createdAt, sig: v.sig };
}

// ── check words ──────────────────────────────────────────
export const CHECK_COUNT = 12;
export function checkWords(fpA: Buffer, fpB: Buffer): string[] {
  if (fpA.length !== 32 || fpB.length !== 32) throw new SealError("shape", "a fingerprint is 32 bytes");
  const [lo, hi] = Buffer.compare(fpA, fpB) <= 0 ? [fpA, fpB] : [fpB, fpA];
  const h = createHash("sha256").update(utf8("bwcheck1\n")).update(lo).update(hi).digest();
  const words: string[] = [];
  for (let w = 0; w < CHECK_COUNT; w++) {
    let n = 0;
    for (let b = 0; b < 11; b++) {
      const bit = w * 11 + b;
      n = (n << 1) | ((h[bit >> 3] >> (7 - (bit & 7))) & 1);
    }
    words.push(CHECK_WORDS[n]);
  }
  return words;
}

// ── door calls and their answers ─────────────────────────
const hexSha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
export type DoorCall = { method: string; path: string; link: string; at: number; nonce: string; body: Uint8Array };
export const doorText = (c: DoorCall) => utf8(`bwdoor1\n${c.method}\n${c.path}\n${c.link}\n${c.at}\n${c.nonce}\n${hexSha(c.body)}`);
/** A door call signed by the caller's card key (base64url). */
export const signDoor = (sign: KeyPair, c: DoorCall) => signWith(sign, doorText(c));
export const verifyDoor = (signPub: string, c: DoorCall, sig: unknown) => verifyWith(signPub, doorText(c), sig);
/** An answer: its status and body, the call it answers (exactly as that call was signed) and the caller's card key. */
export type DoorAnswer = { status: number; body: Uint8Array; call: DoorCall; caller: string };
export const answerText = (host: string, a: DoorAnswer) =>
  utf8(`bwdoor1 answer\n${host}\n${a.caller}\n${hexSha(doorText(a.call))}\n${a.status}\n${hexSha(a.body)}`);
/** A door's answer signed by the host's card key, bound to the whole call it answers (its method, path, link, time,
 *  nonce and body) and to both OSes' card keys: it can't be handed to another call, even one with the same nonce. */
export const signAnswer = (sign: KeyPair, a: DoorAnswer) => signWith(sign, answerText(sign.pub, a));
export const verifyAnswer = (hostPub: string, a: DoorAnswer, sig: unknown) => verifyWith(hostPub, answerText(hostPub, a), sig);

// ── sealing one message ──────────────────────────────────
export type Envelope = { v: 1; id: string; link: string; box: string; eph: string; nonce: string; ct: string };
export const aadOf = (link: string, box: string, id: string) => utf8(`bwmsg1|${link}|${box}|${id}`);
const signedText = (body: Buffer) => Buffer.concat([utf8("bwmsg1\n"), body]);

function keyFor(shared: Buffer, ephPub: string, boxPub: string) {
  if (shared.length !== 32 || shared.every((x) => x === 0)) throw new SealError("open", "no shared secret");
  return Buffer.from(hkdfSync("sha256", shared, Buffer.concat([unb64u(ephPub, 32), unb64u(boxPub, 32)]), utf8("bwmsg1 key"), 32));
}

/** Seal one message's body for the box key it names. `fixed` (the vectors only): the fresh key pair's seed and the nonce. */
export function seal(o: { id: string; link: string; body: Buffer; sign: KeyPair; to: { id: string; pub: string } }, fixed?: { eph: Buffer; nonce: Buffer }): Envelope {
  if (!ID.test(o.id) || !ID.test(o.link) || !ID.test(o.to.id)) throw new SealError("shape", "an id");
  const sig = edSign(null, signedText(o.body), privKey(ED_PKCS8, o.sign.priv));
  const plain = Buffer.concat([sig, o.body]);
  const eph = boxPair(fixed?.eph);
  const shared = diffieHellman({ privateKey: privKey(X_PKCS8, eph.priv), publicKey: pubKey("X25519", o.to.pub) });
  const key = keyFor(shared, eph.pub, o.to.pub);
  const nonce = fixed?.nonce ?? randomBytes(12);
  if (nonce.length !== 12) throw new SealError("shape", "a nonce is 12 bytes");
  const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
  cipher.setAAD(aadOf(o.link, o.to.id, o.id), { plaintextLength: plain.length });
  const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return { v: 1, id: o.id, link: o.link, box: o.to.id, eph: eph.pub, nonce: b64u(nonce), ct: b64u(ct) };
}

/** An envelope as it came from another OS: exactly its seven fields, each the right shape, at most ENVELOPE_MAX written. */
export function envelopeOf(value: unknown): Envelope | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v);
  if (keys.length !== 7 || v.v !== 1) return null;
  for (const k of ["id", "link", "box"] as const) if (typeof v[k] !== "string" || !ID.test(v[k] as string)) return null;
  try {
    unb64u(v.eph, 32);
    unb64u(v.nonce, 12);
    if (unb64u(v.ct).length < 16 + 64 + 2) return null;
  } catch { return null; }
  const env = { v: 1 as const, id: v.id as string, link: v.link as string, box: v.box as string, eph: v.eph as string, nonce: v.nonce as string, ct: v.ct as string };
  return Buffer.byteLength(JSON.stringify(env)) <= ENVELOPE_MAX ? env : null;
}

/** Open an envelope with the private half of the box key it names, and check the sender's signature over the body. The
 *  body's bytes come back as they were signed; what they say is the caller's to check. */
export function open(env: Envelope, boxPriv: (id: string) => KeyPair | null, senderSign: string): { body: Buffer } {
  const box = boxPriv(env.box);
  if (!box) throw new SealError("box", "no such box key here");
  let plain: Buffer;
  try {
    const shared = diffieHellman({ privateKey: privKey(X_PKCS8, box.priv), publicKey: pubKey("X25519", env.eph) });
    const key = keyFor(shared, env.eph, box.pub);
    const ct = unb64u(env.ct);
    const decipher = createDecipheriv("chacha20-poly1305", key, unb64u(env.nonce, 12), { authTagLength: 16 });
    decipher.setAAD(aadOf(env.link, env.box, env.id), { plaintextLength: ct.length - 16 });
    decipher.setAuthTag(ct.subarray(ct.length - 16));
    plain = Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]);
  } catch (e) {
    if (e instanceof SealError && e.why !== "open") throw e;
    throw new SealError("open", "it doesn't open");
  }
  const sig = plain.subarray(0, 64), body = plain.subarray(64);
  let good = false;
  try { good = edVerify(null, signedText(body), pubKey("Ed25519", senderSign), sig); } catch { good = false; }
  if (!good) throw new SealError("signature", "the signature isn't the sender's");
  return { body: Buffer.from(body) };
}

/** A profile thumbnail is a bounded inline JPEG. Never relay or display an arbitrary image URL. */
export function profilePhoto(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 3095 || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(v)) return;
  const jpg = Buffer.from(v.slice(23), "base64");
  if (jpg.length < 16 || jpg.readUInt16BE(jpg.length - 2) !== 0xffd9) return;
  // Only the single baseline 96px square our OS encoder writes, without EXIF or embedded profiles.
  for (let i = 2; i + 9 < jpg.length;) {
    const marker = jpg.readUInt16BE(i), size = jpg.readUInt16BE(i + 2);
    if (size < 2 || i + 2 + size > jpg.length) return;
    if (marker === 0xffc0) return size >= 8 && jpg[i + 4] === 8 && jpg.readUInt16BE(i + 5) === 96 && jpg.readUInt16BE(i + 7) === 96 ? v : undefined;
    if (marker !== 0xffdb && marker !== 0xffe0 && marker !== 0xffc4) return;
    i += 2 + size;
  }
}
