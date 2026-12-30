// Office → signing a PDF with a CAC (the military smart card, which carries a PIV applet) in a reader on the owner's Mac.
// The card's private key never leaves the card, so the card signs on the Mac through the OS Signer helper
// (deploy/mac-signer), and this file does everything else. Built from ISO 32000-1 §12.8, RFC 5652 (CMS), RFC 5035
// (signing-certificate-v2), RFC 5280 (certificates, AIA) and ETSI EN 319 142-1 (PAdES baseline); docs/OFFICE-CLEAN-ROOM.md.
//   • Pairing: the owner makes a one-time code in Settings → Signing (10 minutes, 5 tries). The helper's installer trades it
//     for a device secret, which lives in the Mac's Keychain; only its SHA-256 is kept here (data/office/cac/devices.json,
//     600). A paired helper can do three things and nothing else (/os/api/signer/*): say which card certificates are in
//     the reader (certificates only), fetch its signing jobs, and post a signature or a refusal. Agents never reach any
//     of it: their keys aren't device secrets, and the owner's own routes (/os/api/office/cac/*) refuse any Authorization.
//   • Two-phase signing: the owner asks (the PDF and the box, exactly as for office-sign.ts) with a card ON a Mac he picks,
//     and the job is bound to both: only that Mac can fetch it, ask about it or answer it, and it waits up to 10
//     minutes for that Mac with that card in its reader. (A card's certificate is public, so any paired Mac can say it
//     has it; the same card on two Macs is shown to the owner as a warning, and he picks the Mac.) When the helper asks for work, the PDF gets its
//     placeholder right then (an incremental update when it's signed already) and the DER of the CMS signed attributes
//     goes to the helper: PAdES baseline, so content type, message digest and signing-certificate-v2, with the signing
//     time in the signature's /M entry, never a CMS attribute. The helper shows its own confirmation, macOS asks for
//     the PIN, the card signs. The helper won't start on bytes older than 2 minutes; this side takes no answer after 3.
//   • The answer is checked against the card's certificate, the CMS is finished with the issuing CA chain when one can
//     be had (what the Mac's keychain knows, then the certificate's AIA caIssuers link; never a reason to fail), and
//     office-sign.ts splices it in and checks it like every signature it makes before it's saved as a NEW file.
//   • Jobs live in memory: a restart drops them, and the browser is told to sign again. Nothing about a PIN reaches here.
import { X509Certificate, constants as CRYPTO, createHash, randomBytes, randomInt, timingSafeEqual, verify as verifyWith } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { DATA } from "./config.ts";
import * as inst from "./instance.ts";
import * as office from "./office.ts";
import { fencedGet } from "./unfurl.ts";
import {
  bodyOf, extensions, fail, kids, oidOf, privateDir, rawOf, readBody, readJson, readLook, signPdfAs, signPdfReport, signRequest, splitBody, tidy, tlv, who, writable, writePrivate, HEAD_MAX,
  type Place, type Signer,
} from "./office-sign.ts";
import { OFFICE_MAX, mb, type OfficeMeta } from "../src/lib/office.ts";

const DIR = join(DATA, "office", "cac"), DEVICES = join(DIR, "devices.json");
const PAIR_MS = 10 * 60_000, PAIR_TRIES = 5, MAX_DEVICES = 5, MAX_CARDS = 8, OPEN_JOBS = 4;
const WAIT_MS = 10 * 60_000; // a job waits this long for the Mac and the card
const TTL_MS = 2 * 60_000; // once the helper has the bytes, it starts signing within this
const ANSWER_MS = 3 * 60_000; // and the card's answer is taken until this (the PIN prompt sits in between)
const KEEP_MS = 10 * 60_000, POLL_MAX = 25, ONLINE_MS = 45_000, CHAIN_RETRY_MS = 60 * 60_000;
const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no I, L, O, 0 or 1: a code is read off a screen and typed
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const OTHER_MAC = "the Mac";

// ── Certificates: what the card's certificate says, read from its DER (RFC 5280 §4.2.1.3 key usage, §4.2.2.1 AIA) ──
/** digitalSignature and nonRepudiation (contentCommitment): the PIV "digital signature" certificate has both; the PIV
 *  authentication, card authentication and key management certificates don't. Null when the extension is missing. */
export function keyUsage(raw: Buffer): { digitalSignature: boolean; nonRepudiation: boolean } | null {
  const v = extensions(raw).get("2.5.29.15");
  if (!v) return null;
  try { const t = tlv(v, 0); if (t.tag !== 3) return null; const bits = bodyOf(v, t); return { digitalSignature: !!(bits[1] & 0x80), nonRepudiation: !!(bits[1] & 0x40) }; }
  catch { return null; }
}
/** The http(s) caIssuers links in the certificate's Authority Information Access. */
export function caIssuers(raw: Buffer): string[] {
  const v = extensions(raw).get("1.3.6.1.5.5.7.1.1"), out: string[] = [];
  if (!v) return out;
  try { for (const ad of kids(v, tlv(v, 0))) { const [how, where] = kids(v, ad); if (oidOf(v, how) === "1.3.6.1.5.5.7.48.2" && where?.tag === 0x86) out.push(bodyOf(v, where).toString("latin1")); } } catch {}
  return out.filter((u) => /^https?:\/\/[^\s]+$/i.test(u)).slice(0, 4);
}
/** Certificates in what an AIA link hands back: one DER certificate, a PKCS #7 / CMS bundle (.p7c, RFC 5652 §5.1), or PEM. */
export function certsIn(buf: Buffer, depth = 0): X509Certificate[] {
  if (buf.subarray(0, 100).includes("-----BEGIN") && depth === 0) {
    return [...buf.toString("latin1").matchAll(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]+?)-----END \1-----/g)].flatMap((m) => certsIn(Buffer.from(m[2].replace(/\s+/g, ""), "base64"), 1)).slice(0, 20);
  }
  try { return [new X509Certificate(buf)]; } catch {}
  try {
    const info = kids(buf, tlv(buf, 0));
    if (oidOf(buf, info[0]) !== "1.2.840.113549.1.7.2") return [];
    const sd = kids(buf, kids(buf, info[1])[0]), bag = sd.find((t, i) => i > 2 && t.tag === 0xa0);
    return (bag ? kids(buf, bag) : []).filter((t) => t.tag === 0x30).slice(0, 20).flatMap((t) => { try { return [new X509Certificate(rawOf(buf, t))]; } catch { return []; } });
  } catch { return []; }
}
const selfSigned = (x: X509Certificate) => { try { return x.checkIssued(x) && x.verify(x.publicKey); } catch { return false; } };
const issued = (child: X509Certificate, by: X509Certificate) => { try { return child.checkIssued(by) && child.verify(by.publicKey); } catch { return false; } };
/** The issuers above `leaf` found in `pool`, each checked against the one it signed; a self-signed root ends it. */
export function linked(leaf: X509Certificate, pool: X509Certificate[]): X509Certificate[] {
  const out: X509Certificate[] = [];
  for (let at = leaf; out.length < 5 && !selfSigned(at);) {
    const next = pool.filter((c) => c.fingerprint256 !== leaf.fingerprint256 && !out.some((o) => o.fingerprint256 === c.fingerprint256) && issued(at, c))
      .sort((a, b) => Number(selfSigned(b)) - Number(selfSigned(a)))[0]; // a root before a cross-certificate for the same name
    if (!next) break;
    out.push(next);
    at = next;
  }
  return out;
}
const aiaGet = async (url: string) => {
  const r = await fencedGet(url, { maxBytes: 256_000, timeoutMs: 6000, accept: "application/pkix-cert, application/pkcs7-mime, application/x-pkcs7-certificates, */*;q=0.5" });
  if (r.status !== 200) throw new Error(`AIA ${r.status}`);
  return r.body;
};
/** Walk up from `from` through each certificate's AIA caIssuers link (DoD ID CA → DoD Root CA). Fenced like link previews. */
export async function issuerChain(from: X509Certificate, get: (url: string) => Promise<Buffer> = aiaGet): Promise<X509Certificate[]> {
  const out: X509Certificate[] = [];
  for (let at = from; out.length < 4 && !selfSigned(at);) {
    let next: X509Certificate | undefined;
    for (const url of caIssuers(at.raw)) { try { next = linked(at, certsIn(await get(url)))[0]; } catch {} if (next) break; }
    if (!next || out.some((o) => o.fingerprint256 === next!.fingerprint256)) break;
    out.push(next);
    at = next;
  }
  return out;
}

export type CardFacts = {
  id: string; name: string; email: string | null; issuer: string; notAfter: string; kind: "rsa" | "ec" | null;
  signing: boolean; why: string | null; // whether this certificate can sign a document here, and if not, why not
};
function factsOf(x: X509Certificate): CardFacts {
  const w = who(x), ku = keyUsage(x.raw), type = x.publicKey.asymmetricKeyType, kind = type === "rsa" ? "rsa" : type === "ec" ? "ec" : null;
  const until = new Date(x.validTo), from = new Date(x.validFrom), day = (d: Date) => d.toISOString().slice(0, 10);
  const why = !ku?.digitalSignature || !ku.nonRepudiation ? "This isn't the card's signing certificate (it's for logging in or for email encryption)."
    : !kind ? "This certificate uses a kind of key the OS can't sign with. RSA and elliptic-curve keys work."
    : Date.now() > until.getTime() ? `This certificate expired on ${day(until)}. Get the card updated at an ID card office (RAPIDS).`
    : Date.now() < from.getTime() ? `This certificate isn't good until ${day(from)}.` : null;
  return { id: w.fingerprint, name: w.name || "Unnamed certificate", email: w.email, issuer: w.issuer, notAfter: until.toISOString(), kind, signing: !why, why };
}

// ── Paired helpers ───────────────────────────────────────
type Card = { fp: string; cert: string; chain: string[]; seen: string }; // base64 DER: the card's certificate, and what the Mac said issued it
type Device = { id: string; name: string; hash: string; createdAt: string; lastSeenAt: string | null; cards: Card[] };
const b64 = (s: unknown, max: number) => (typeof s === "string" && s.length <= max && /^[A-Za-z0-9+/=\s]+$/.test(s) ? Buffer.from(s, "base64") : null);
function loadDevices(): Device[] {
  try {
    const j = JSON.parse(readFileSync(DEVICES, "utf8"));
    return Array.isArray(j) ? j.filter((d) => d && typeof d.id === "string" && typeof d.hash === "string" && /^[a-f0-9]{64}$/.test(d.hash)).map((d) => ({ ...d, cards: Array.isArray(d.cards) ? d.cards : [] })) : [];
  } catch { return []; }
}
let devices = loadDevices();
const saveDevices = () => { privateDir(DIR); writePrivate(DEVICES, JSON.stringify(devices, null, 1)); };
const cardCert = (c: Card) => new X509Certificate(Buffer.from(c.cert, "base64"));

// in memory: which cards each helper says are in its reader, when it last asked, and its long-polls waiting for work
const live = new Map<string, { fps: string[]; at: number; polls: number }>();
const wakers = new Map<string, Set<() => void>>();
const presence = (id: string) => { let l = live.get(id); if (!l) live.set(id, (l = { fps: [], at: 0, polls: 0 })); return l; };
const online = (id: string) => { const l = live.get(id); return !!l && (l.polls > 0 || Date.now() - l.at < ONLINE_MS); };
const inReader = (id: string, fp: string) => online(id) && !!live.get(id)?.fps.includes(fp);
function wake(deviceId?: string) { for (const [id, set] of wakers) if (!deviceId || id === deviceId) { for (const f of [...set]) f(); set.clear(); } }

/** The paired helper behind "Authorization: Bearer bws_…", or null. */
export function deviceFrom(req: IncomingMessage): Device | null {
  const m = (req.headers.authorization ?? "").match(/^Bearer\s+(bws_[A-Za-z0-9_-]{40,60})$/);
  if (!m) return null;
  const h = Buffer.from(sha(m[1]), "hex");
  return devices.find((d) => timingSafeEqual(Buffer.from(d.hash, "hex"), h)) ?? null;
}
/** Who may call /os/api/signer/<path>: a paired helper; pairing itself carries its one-time code instead. */
export const signerTrusted = (req: IncomingMessage, pathname: string) => pathname === "/os/api/signer/pair" || deviceFrom(req) !== null;
const me = (req: IncomingMessage) => { const d = deviceFrom(req); if (!d) throw fail(403, "This helper isn't paired with the OS."); return d; };
function seen(d: Device) {
  const now = new Date(), last = d.lastSeenAt ? Date.parse(d.lastSeenAt) : 0;
  if (now.getTime() - last > 10 * 60_000) { d.lastSeenAt = now.toISOString(); saveDevices(); }
}

// one pairing code at a time, kept only as a hash
let pairing: { hash: string; expires: number; tries: number } | null = null;
const pairingOpen = () => (pairing && Date.now() < pairing.expires ? pairing : (pairing = null));
export function newPairing() {
  if (devices.length >= MAX_DEVICES) throw fail(409, `${MAX_DEVICES} Macs are paired already, the most the OS keeps. Unpair one first.`);
  const code = Array.from({ length: 10 }, () => ALPHA[randomInt(ALPHA.length)]).join("");
  pairing = { hash: sha(code), expires: Date.now() + PAIR_MS, tries: 0 };
  return { code: `${code.slice(0, 5)}-${code.slice(5)}`, expiresAt: new Date(pairing.expires).toISOString() };
}
export function cancelPairing() { pairing = null; return { ok: true }; }
/** The helper's side of pairing: a right code (once) gets a new device secret. It's in this answer and nowhere else. */
export async function pair(req: IncomingMessage) {
  const b = await readJson(req, 4096, "That's too much for a pairing request.");
  const code = (typeof b.code === "string" ? b.code : "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const bad = fail(403, "That pairing code isn't right, or it was used or ran out. Make a new one in Settings → Signing.");
  const p = pairingOpen();
  if (!p) throw bad;
  if (code.length !== 10 || !timingSafeEqual(Buffer.from(sha(code), "hex"), Buffer.from(p.hash, "hex"))) { if (++p.tries >= PAIR_TRIES) pairing = null; throw bad; }
  pairing = null;
  if (devices.length >= MAX_DEVICES) throw fail(409, `${MAX_DEVICES} Macs are paired already, the most the OS keeps. Unpair one first.`);
  const secret = `bws_${randomBytes(32).toString("base64url")}`, now = new Date().toISOString();
  const d: Device = { id: randomBytes(6).toString("hex"), name: tidy(b.name, 60) || "Mac", hash: sha(secret), createdAt: now, lastSeenAt: now, cards: [] };
  devices = [...devices, d];
  saveDevices();
  return { id: d.id, name: d.name, secret };
}
export function unpair(id: string) {
  const d = devices.find((x) => x.id === id);
  if (!d) throw fail(404, "That Mac isn't paired.");
  devices = devices.filter((x) => x !== d);
  saveDevices();
  live.delete(id);
  wake(id);
  for (const j of jobs.values()) if (j.device === id) stop(j, "cancelled", "The Mac this signature was for was unpaired, so nothing was signed.");
  return { ok: true };
}

/** The helper unpairs itself (its uninstaller): the secret it holds stops working here at once. */
export const forget = (req: IncomingMessage) => unpair(me(req).id);

/** What the helper says is in its reader: certificates only (each card's signing certificate, and what the Mac's
 *  keychain says issued it). The OS remembers them, so the owner can pick his card before it's in the reader. */
export async function reportCards(req: IncomingMessage) {
  const d = me(req), b = await readJson(req, 400_000, "That's more certificates than a card holds.");
  const now = new Date().toISOString(), here: string[] = [], got: Card[] = [];
  for (const c of Array.isArray(b.cards) ? b.cards.slice(0, MAX_CARDS) : []) {
    const der = b64(c?.cert, 16_000);
    let x: X509Certificate;
    try { if (!der) continue; x = new X509Certificate(der); } catch { continue; }
    const fp = sha(x.raw), chain = (Array.isArray(c.chain) ? c.chain.slice(0, 6) : []).flatMap((s: unknown) => { const r = b64(s, 16_000); try { return r ? [new X509Certificate(r)] : []; } catch { return []; } });
    if (here.includes(fp)) continue;
    got.push({ fp, cert: x.raw.toString("base64"), chain: linked(x, chain).map((y) => y.raw.toString("base64")), seen: now });
    here.push(fp);
  }
  d.cards = [...got, ...d.cards.filter((k) => !here.includes(k.fp))].slice(0, MAX_CARDS); // newest first, in the order the Mac listed them
  d.lastSeenAt = now;
  saveDevices();
  const l = presence(d.id);
  l.fps = here;
  l.at = Date.now();
  touchAll();
  return { ok: true, cards: d.cards.filter((c) => here.includes(c.fp)).map((c) => factsOf(cardCert(c))) };
}

// the issuers to put in the signature: what the Mac's keychain linked, then AIA from the top of that (cached per run)
const chains = new Map<string, { at: number; p: Promise<X509Certificate[]> }>();
async function chainOf(card: Card): Promise<X509Certificate[]> {
  const leaf = cardCert(card), mac = linked(leaf, card.chain.map((s) => new X509Certificate(Buffer.from(s, "base64")))), top = mac[mac.length - 1] ?? leaf;
  if (selfSigned(top)) return mac;
  const key = sha(top.raw), had = chains.get(key);
  let p = had?.p;
  if (!had || (Date.now() - had.at > CHAIN_RETRY_MS && !(await had.p).length)) chains.set(key, { at: Date.now(), p: (p = issuerChain(top).catch(() => [])) });
  const more = await Promise.race([p!, new Promise<X509Certificate[]>((r) => setTimeout(() => r([]), 8000).unref())]);
  return [...mac, ...more];
}

// ── Jobs ─────────────────────────────────────────────────
type State = "waiting" | "preparing" | "confirm" | "signed" | "cancelled" | "failed" | "expired";
const final = (s: State) => s === "signed" || s === "cancelled" || s === "failed" || s === "expired";
type Job = {
  id: string; card: string; cardName: string; doc: string; where: string; folder: string; name: string; place: Place; pdf: Buffer | null; asker: string;
  createdAt: number; state: State; message: string; device: string; deviceName: string; file: Saved | null; // device: the Mac the owner picked, the only one that may take it
  attrs: Buffer | null; issuedAt: number; answer: ((sig: Buffer) => void) | null; refuse: ((e: Error) => void) | null; done: Promise<void> | null;
  timer: ReturnType<typeof setTimeout> | null; watchers: Set<() => void>;
};
const jobs = new Map<string, Job>();
const touch = (j: Job) => { for (const f of [...j.watchers]) f(); j.watchers.clear(); };
const touchAll = () => { for (const j of jobs.values()) if (j.state === "waiting") touch(j); };
const asState = (e: Error, state: State) => Object.assign(e, { state });
const REQUEUE = Object.assign(new Error("requeue"), { code: 0 });
/** The signed file, and why it has no trusted timestamp (null: it has one, or none was asked for). */
type Saved = OfficeMeta & { note: string | null };
function stop(j: Job, state: State, message: string, file: Saved | null = null) {
  if (final(j.state)) return;
  const refuse = j.refuse;
  if (j.timer) clearTimeout(j.timer);
  Object.assign(j, { state, message, file, pdf: null, attrs: null, answer: null, refuse: null });
  j.timer = setTimeout(() => jobs.delete(j.id), KEEP_MS);
  j.timer.unref?.();
  touch(j);
  refuse?.(asState(fail(409, message), state));
}
const holders = (fp: string) => devices.filter((d) => d.cards.some((c) => c.fp === fp));
function waitingWhy(j: Job): { why: "helper" | "card" | null; message: string } {
  const name = devices.find((d) => d.id === j.device)?.name ?? j.deviceName ?? OTHER_MAC;
  if (inReader(j.device, j.card)) return { why: null, message: `Handing it to ${name}…` };
  if (online(j.device)) return { why: "card", message: `Waiting for your CAC. Put it in the card reader on ${name}.` };
  return { why: "helper", message: `Waiting for the OS Signer on ${name}. The Mac may be asleep or off the network, or the OS Signer isn't running there.` };
}
export type JobView = {
  id: string; state: State; why: "helper" | "card" | null; message: string; card: string; device: string;
  createdAt: string; until: string | null; file: Saved | null;
};
function view(j: Job): JobView {
  const w = j.state === "waiting" ? waitingWhy(j) : { why: null, message: j.message };
  const until = j.state === "waiting" ? j.createdAt + WAIT_MS : j.state === "confirm" ? j.issuedAt + TTL_MS : null;
  return { id: j.id, state: j.state, why: w.why, message: w.message, card: j.cardName, device: j.deviceName, createdAt: new Date(j.createdAt).toISOString(), until: until ? new Date(until).toISOString() : null, file: j.file };
}
const keyOf = (v: JobView) => `${v.state}:${v.why}:${v.device}`;

// a probe signer that stops at the moment it would sign: proves the PDF can be laid out before anyone waits on a card
const READY = Object.assign(new Error("ready"), { code: 0 });
function signerFor(card: Card, chain: X509Certificate[], sign: Signer["sign"]): Signer {
  return { chain: [cardCert(card), ...chain], kind: cardCert(card).publicKey.asymmetricKeyType === "ec" ? "ec" : "rsa", pades: true, sign };
}
function askerOf(req: IncomingMessage) {
  const ua = String(req.headers["user-agent"] ?? "");
  return /iPhone/.test(ua) ? "your iPhone" : /iPad/.test(ua) ? "your iPad" : /Android/.test(ua) ? "an Android phone" : /Macintosh|Mac OS X/.test(ua) ? "a Mac" : /Windows/.test(ua) ? "a Windows PC" : "a browser";
}

/** The owner's request: sign the PDF in the body with card `card` (its certificate's SHA-256) on the paired Mac `device`,
 *  placed like office-sign.ts's /sign. Answers at once with the job; the browser follows it with job(). */
export async function sign(req: IncomingMessage, u: URL): Promise<JobView> {
  const r = signRequest(u), fp = (u.searchParams.get("card") ?? "").toLowerCase();
  const mac = devices.find((d) => d.id === u.searchParams.get("device"));
  if (!mac) throw fail(404, "That Mac isn't paired any more. Pick your card again; the list shows each card on the Mac that reported it.");
  const card = mac.cards.find((c) => c.fp === fp);
  if (!/^[a-f0-9]{64}$/.test(fp) || !card) throw fail(404, `That card isn't known on ${mac.name}. Put it in the reader there, then try again.`);
  const facts = factsOf(cardCert(card));
  if (!facts.signing) throw fail(409, facts.why!);
  writable(r.folder, r.name);
  if ([...jobs.values()].filter((j) => !final(j.state)).length >= OPEN_JOBS) throw fail(429, `${OPEN_JOBS} signatures are already waiting for your CAC. Finish or cancel one first.`);
  const { pdf, head } = splitBody(await readBody(req, OFFICE_MAX.pdf + HEAD_MAX + 4, `That's over ${mb(OFFICE_MAX.pdf)}, the most the OS signs.`), u.searchParams.get("head") === "1");
  r.place.look = readLook(head.look); // (what its box shows: a signature added after another is drawn in its own box)
  try { await signPdfAs(signerFor(card, [], async () => { throw READY; }), pdf, r.place); }
  catch (e) { if (e !== READY) throw e; }
  const j: Job = {
    id: randomBytes(8).toString("hex"), card: fp, cardName: facts.name, doc: tidy(u.searchParams.get("doc"), 200) || r.name, where: tidy(u.searchParams.get("where"), 200), folder: r.folder, name: r.name, place: r.place, pdf,
    asker: askerOf(req), createdAt: Date.now(), state: "waiting", message: "", device: mac.id, deviceName: mac.name, file: null,
    attrs: null, issuedAt: 0, answer: null, refuse: null, done: null, timer: null, watchers: new Set(),
  };
  j.timer = setTimeout(() => j.state === "waiting" && stop(j, "expired", "Nobody signed it in 10 minutes: the Mac or the card wasn't there. Nothing was saved; sign again when they're ready."), WAIT_MS);
  j.timer.unref?.();
  jobs.set(j.id, j);
  wake(mac.id);
  return view(j);
}
/** Where a job is. With `after` (what the browser last saw) it waits up to 20 s for something to change. */
export async function job(id: string, u: URL, res: ServerResponse): Promise<JobView> {
  const j = jobs.get(id);
  if (!j) throw fail(404, "That signing job is gone (the OS may have restarted). Nothing was saved; sign again.");
  const after = u.searchParams.get("after");
  if (after && after === keyOf(view(j)) && !final(j.state)) {
    await new Promise<void>((done) => { const t = setTimeout(done, 20_000); t.unref?.(); const f = () => { clearTimeout(t); done(); }; j.watchers.add(f); res.once("close", f); });
  }
  return view(j);
}
export function cancel(id: string): JobView {
  const j = jobs.get(id);
  if (!j) throw fail(404, "That signing job is gone.");
  stop(j, "cancelled", "Cancelled here. Nothing was signed.");
  return view(j);
}

// ── The helper's side: long-poll for work, then the card's answer ──
export type HelperJob = {
  id: string; os: string; asker: string; doc: string; name: string; where: string; reason: string; page: number;
  card: string; alg: "rsa-pkcs1-sha256" | "ecdsa-sha256"; attrs: string; digest: string; ttl: number;
};
// the oldest waiting job bound to this Mac for a card in its reader (one at a time per card)
const nextFor = (d: Device, fps: string[]) => [...jobs.values()].filter((j) => j.state === "waiting" && j.device === d.id && fps.includes(j.card) && ![...jobs.values()].some((o) => o.device === d.id && o.card === j.card && (o.state === "preparing" || o.state === "confirm"))).sort((a, b) => a.createdAt - b.createdAt)[0];

async function claim(j: Job, d: Device): Promise<HelperJob | null> {
  const card = d.cards.find((c) => c.fp === j.card)!;
  if (j.device !== d.id) return null; // never another Mac's job
  Object.assign(j, { state: "preparing", message: `Getting the file ready for your card on ${d.name}…` });
  if (j.timer) clearTimeout(j.timer);
  touch(j);
  let hand!: (attrs: Buffer) => void, broke!: (e: unknown) => void;
  const handed = new Promise<Buffer>((ok, no) => { hand = ok; broke = no; });
  const signer = signerFor(card, await chainOf(card), (attrs) => { hand(attrs); return new Promise<Buffer>((ok, no) => { j.answer = ok; j.refuse = no; }); });
  const pdf = j.pdf;
  if (!pdf || j.state !== "preparing") return null; // cancelled while the chain was being fetched
  j.done = signPdfReport(signer, pdf, j.place, new Date()).then(
    (out) => {
      try { const file = office.createBuffer(j.folder, j.name, out.pdf); stop(j, "signed", `Signed with your CAC. Saved as ${file.name} in ${file.where}.${out.note ? ` ${out.note}` : ""}`, { ...file, note: out.note }); }
      catch (e: any) { stop(j, "failed", `The card signed, but the file couldn't be saved: ${e?.message ?? e}`); }
    },
    (e: any) => {
      broke(e);
      if (e === REQUEUE) { if (j.timer) clearTimeout(j.timer); Object.assign(j, { state: "waiting", attrs: null, answer: null, refuse: null }); j.timer = setTimeout(() => j.state === "waiting" && stop(j, "expired", "Nobody signed it in 10 minutes. Nothing was saved."), Math.max(1000, j.createdAt + WAIT_MS - Date.now())); j.timer.unref?.(); touch(j); wake(); return; }
      stop(j, e?.state ?? "failed", e?.message ?? String(e));
    },
  );
  let attrs: Buffer;
  try { attrs = await handed; } catch { return null; }
  if (j.state !== "preparing") { j.refuse?.(asState(fail(409, j.message), j.state)); return null; }
  Object.assign(j, { state: "confirm", attrs, issuedAt: Date.now(), message: `Confirm on ${d.name}, then enter your PIN. You have 2 minutes.` });
  j.timer = setTimeout(() => j.state === "confirm" && stop(j, "expired", "The card didn't sign within 3 minutes, so nothing was saved. Sign again."), ANSWER_MS);
  j.timer.unref?.();
  touch(j);
  const pageNo = j.place.page + 1;
  return {
    id: j.id, os: inst.PRODUCT, asker: j.asker, doc: j.doc, name: j.name, where: j.where, reason: j.place.reason, page: pageNo,
    card: j.card, alg: signer.kind === "ec" ? "ecdsa-sha256" : "rsa-pkcs1-sha256", attrs: attrs.toString("base64"), digest: sha(attrs), ttl: TTL_MS,
  };
}

/** The helper asks for work: `cards` = the SHA-256 of each signing certificate in its reader now. Waits up to `wait`
 *  seconds (25 at most) for a job for one of them. An unknown card gets `need: "cards"` (report the certificates first). */
export async function poll(req: IncomingMessage, res: ServerResponse, u: URL): Promise<{ job: HelperJob | null; need?: "cards" }> {
  const d = me(req);
  const fps = (u.searchParams.get("cards") ?? "").toLowerCase().split(",").filter((s) => /^[a-f0-9]{64}$/.test(s)).slice(0, MAX_CARDS);
  if (fps.some((fp) => !d.cards.some((c) => c.fp === fp))) return { job: null, need: "cards" };
  seen(d);
  const l = presence(d.id), changed = l.fps.join() !== fps.join() || !online(d.id);
  Object.assign(l, { fps, at: Date.now(), polls: l.polls + 1 });
  if (changed) touchAll();
  let gone = false;
  const wait = Math.min(POLL_MAX, Math.max(0, Number(u.searchParams.get("wait") ?? POLL_MAX) || 0)) * 1000, until = Date.now() + wait;
  res.once("close", () => { gone = true; wake(d.id); });
  try {
    for (;;) {
      if (gone || !devices.includes(d)) return { job: null };
      const j = nextFor(d, fps);
      if (j) {
        const h = await claim(j, d);
        if (h && gone) { j.refuse?.(REQUEUE); return { job: null }; }
        if (h) return { job: h };
        continue;
      }
      const left = until - Date.now();
      if (left <= 0) return { job: null };
      await new Promise<void>((r) => {
        const set = wakers.get(d.id) ?? new Set(), f = () => { clearTimeout(t); set.delete(f); r(); }, t = setTimeout(f, left);
        wakers.set(d.id, set.add(f));
      });
    }
  } finally {
    l.polls = Math.max(0, l.polls - 1);
    l.at = Date.now();
  }
}
/** "Is this still wanted?" — asked by the helper after the owner confirms on the Mac, before the card is asked to sign. */
export function still(req: IncomingMessage, id: string) {
  const d = me(req), j = jobs.get(id);
  if (!j || j.device !== d.id) throw fail(404, "That job isn't this Mac's.");
  return { state: j.state, ttl: j.state === "confirm" ? Math.max(0, j.issuedAt + TTL_MS - Date.now()) : 0 };
}
const REFUSED: Record<string, [State, string]> = {
  declined: ["cancelled", "You chose not to sign it on the Mac. Nothing was saved."],
  "pin-cancelled": ["cancelled", "The PIN prompt was closed, so the card didn't sign. Nothing was saved."],
  pin: ["failed", "The card didn't accept the PIN. Check it and sign again; a CAC locks after a few wrong tries, and only an ID card office can unlock it."],
  card: ["failed", "Your CAC was taken out, or the Mac couldn't reach it, before it signed. Put it back in the reader and sign again."],
  expired: ["expired", "It wasn't confirmed on the Mac within 2 minutes, so it wasn't signed. Sign again."],
  busy: ["failed", "The Mac was busy with another signature. Sign again."],
  error: ["failed", "The card couldn't sign it."],
};
/** The card's answer: `{signature}` (base64), or `{refused, detail?}`. Answers when the file is saved, or why it wasn't. */
export async function answer(req: IncomingMessage, id: string) {
  const d = me(req), j = jobs.get(id);
  if (!j || j.device !== d.id) throw fail(404, "That job isn't this Mac's.");
  const b = await readJson(req, 64_000, "That's too long for a signature.");
  if (j.state === "confirm" && j.answer && j.refuse && j.attrs) {
    const sig = b64(b.signature, 4096), cert = cardCert(d.cards.find((c) => c.fp === j.card)!);
    if (typeof b.refused === "string" || !sig) {
      const [state, said] = REFUSED[String(b.refused)] ?? REFUSED.error, detail = tidy(b.detail, 160);
      j.refuse(asState(fail(409, b.refused === "error" || !REFUSED[String(b.refused)] ? `${said}${detail ? ` The Mac said: ${detail}` : ""}` : said), state));
    } else if (Date.now() > j.issuedAt + ANSWER_MS) j.refuse(asState(fail(408, "The card's answer came after 3 minutes, so nothing was saved. Sign again."), "expired"));
    else {
      let good = false;
      try { good = verifyWith("sha256", j.attrs, cert.publicKey.asymmetricKeyType === "ec" ? { key: cert.publicKey, dsaEncoding: "der" } : { key: cert.publicKey, padding: CRYPTO.RSA_PKCS1_PADDING }, sig); } catch {}
      if (good) j.answer(sig);
      else j.refuse(asState(fail(502, "The card's answer doesn't match its certificate, so nothing was saved."), "failed"));
    }
  }
  await j.done?.catch(() => {});
  return { state: j.state, message: view(j).message };
}

// ── the owner's view: paired Macs, their cards, a pairing code ──
export function state() {
  const p = pairingOpen();
  const list = devices.map((d) => ({
    id: d.id, name: d.name, createdAt: d.createdAt, online: online(d.id),
    lastSeenAt: live.get(d.id)?.at ? new Date(Math.max(live.get(d.id)!.at, Date.parse(d.lastSeenAt ?? "") || 0)).toISOString() : d.lastSeenAt, // the file is written every 10 minutes at most
    // alsoOn: the other paired Macs that say they have this same card (its certificate is public, so one of them may not be his)
    cards: d.cards.map((c) => ({ ...factsOf(cardCert(c)), inReader: inReader(d.id, c.fp), chain: c.chain.length, alsoOn: holders(c.fp).filter((o) => o !== d).map((o) => o.name) })),
  }));
  return {
    devices: list, pairing: p ? { expiresAt: new Date(p.expires).toISOString() } : null,
    // the dialog's list: each signing card on each Mac that reported it; a job goes to the one the owner picks
    cards: list.flatMap((d) => d.cards.filter((c) => c.signing).map((c) => ({ ...c, device: d.id, deviceName: d.name, online: d.online })))
      .sort((a, b) => Number(b.inReader) - Number(a.inReader) || Number(b.online) - Number(a.online)),
  };
}
