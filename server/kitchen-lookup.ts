// Family → Kitchen's outside barcode lookup (docs/FAMILY-KITCHEN.md, "Barcodes"): for a barcode the house has never
// seen, and only while the owner has switched it on in Kitchen's settings (settings.lookup), this server asks Open Food
// Facts for the product's name. Only the barcode's digits go out: no name, no household, no sign-in, no cookie, a plain
// client name of its own (never the owner's). The browser and the phone never call it.
// - Short: one try, 3 seconds at most, no redirects followed, 64 KB of answer at most.
// - No storms: one call a barcode at a time; an answer (a name, or a real "not known": a 404, or a well-formed answer
//   that says so) is kept here (500 barcodes: a name for 30 days, "not known" for a day); after a call that fails (no
//   answer, too slow, an odd one), nothing goes out for 5 minutes and nothing is kept; never more than 30 calls an
//   hour, and 10 of those are the owner's (a family sign-in's misses stop at 20: Astra 5).
// - The owner's switch going off or on starts a new generation (newGeneration): a call asked before it is never shared
//   with one asked after, and its answer isn't kept (final fix pass, Sol 6 / Astra M2).
// - The journal hears a fixed word for what went wrong (too slow, no answer, an HTTP status, not JSON, too long, an odd
//   answer), never what came back.
// - What comes back is someone else's words: only a plain name is taken (no markup, no control characters, 60
//   characters at most, with a letter in it), and the rules treat it like any name a person could have typed.
// - Off, offline, slow or unknown all come back as null: the page then says "Type its name once and the house will
//   remember it."
// - Round four: the product's own picture. The same answer names the picture Open Food Facts keeps of the product's
//   front; only an https address on Open Food Facts' own picture host, of a product picture's shape, is taken. Fetching
//   it (fetchPicture) is a call like the name's: an hourly limit with the same shares (its own since fix pass 1), a
//   5-minute quiet after a failure, the same plain client name and nothing else (no cookie, no sign-in, nothing about the house). No
//   redirect is followed, and the connection is refused when the host's address is on the home network or this machine
//   (public-ip.ts); 2 MB and 4 seconds at most. What comes back is checked and stored by server/kitchen-pics.ts.
// - Fix pass 1 (Kitchen round four review): the name's request goes through the same connect-time fence as the
//   picture's (Astra A-M2). Pictures have an hour and a quiet spell of their own (the lead's L1): names keep exactly
//   their 30 an hour, 10 of them the owner's, and pictures get the same again, so a picture never costs a name and a
//   picture that fails quiets pictures only. A product answer asked for a picture (the fill-in's, for a barcode
//   remembered before) counts as a picture's. A call asked under a switch generation that has ended is never started
//   (Sol M3), and fetchPicture says whether a call went out and failed (false) or none went (null), so a picture that
//   didn't come is asked again after an hour, not a month (Sol M4, Astra L13).
// Tests point it at a fake (BWOS_KITCHEN_LOOKUP_URL, test runs only) and never at the network: a test run without that
// asks nothing of anyone.
const REAL = "https://world.openfoodfacts.org";
const BASE = process.env.NODE_ENV === "test" ? process.env.BWOS_KITCHEN_LOOKUP_URL ?? "" : REAL;
const TIMEOUT_MS = 3000, MAX_BYTES = 64 * 1024, KEEP = 500, NAME_MS = 30 * 86_400_000, NONE_MS = 86_400_000, QUIET_MS = 5 * 60_000, PER_HOUR = 30, OWNERS = 10, RAW_NAME = 500;
const CODE = /^\d{8,14}$/;
const PIC_TIMEOUT_MS = 4000, PIC_MAX_BYTES = 2_000_000;
// Open Food Facts' own picture hosts (a picture address anywhere else is never fetched); a test run, its fake's
const PIC_HOSTS = new Set(["images.openfoodfacts.org", "static.openfoodfacts.org"]);
const UA = "OS-Kitchen/1.0";
// (a test can have the fence on for its own stand-in too, to see that every call goes through it: A-M2)
const FENCE_ALL = process.env.NODE_ENV === "test" && process.env.BWOS_KITCHEN_FENCE_ALWAYS === "1";

// img: the product picture's address, when the answer had one of the right shape (round four)
type Kept = { name: string | null; img: string | null; at: number };
const kept = new Map<string, Kept>();
// the calls out right now, by the switch's generation and the barcode (never shared across an off and on)
const asking = new Map<string, Promise<Kept | null>>();
/** What a call is for: a product's name, or its picture (each its own hour and quiet spell: L1). */
export type Kind = "name" | "picture";
const hours: Record<Kind, { calls: number[]; quietUntil: number }> = { name: { calls: [], quietUntil: 0 }, picture: { calls: [], quietUntil: 0 } };
let generation = 0;
/** The owner's lookup switch changed (server/kitchen.ts, once the change is saved): what's asked from now on is a new
 *  generation's, and an answer to a call made before is kept by nobody. */
export function newGeneration() { generation++; }
/** The switch's generation now (a job keeps it, so a call for a generation that has ended is never started). */
export const currentGeneration = () => generation;
/** A picture came back as something that isn't one: pictures go quiet for a while, as after a failed call (A-L13). */
export function quietPictures() { hours.picture.quietUntil = Date.now() + QUIET_MS; }

/** A product name from someone else, made plain: no markup, no control or invisible characters, one line, 60 at most
 *  (cut at a word). */
export function plainName(raw: unknown): string | null {
  // (a "name" this long isn't one: let go before anything scans it)
  if (typeof raw !== "string" || raw.length > RAW_NAME) return null;
  let s = raw.replace(/<[^>]*>/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/[<>{}\\`]/g, " ").replace(/\s+/g, " ").trim();
  // (a long one cut at a word)
  if (s.length > 60) { const cut = s.slice(0, 61); s = (cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : cut.slice(0, 60)).trim(); }
  return /\p{L}/u.test(s) ? s : null;
}
const remember = (code: string, name: string | null, gen: number, img: string | null = null): Kept => {
  const k = { name, img: name ? img : null, at: Date.now() };
  if (gen !== generation) return k;
  kept.delete(code);
  kept.set(code, k);
  while (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  return k;
};
/** A product picture's address as Open Food Facts gives it, if it's one this OS may fetch: https on Open Food Facts'
 *  own picture host, no port, user, query or fragment, and a product picture's path (round four). Else null. */
export function pictureUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 300) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const fake = process.env.NODE_ENV === "test" && !!BASE && u.origin === new URL(BASE).origin;
  if (!fake && (u.protocol !== "https:" || !PIC_HOSTS.has(u.hostname) || u.port)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  if (!/^\/images\/products\/[0-9/]{1,40}\/[A-Za-z0-9_.-]{1,80}\.(jpe?g|png|webp)$/i.test(u.pathname)) return null;
  return u.toString();
}

/** What went wrong with a call, in a fixed word (the journal's; never what came back). */
class Failed extends Error {}
/** One more call of the hour's, for this share and kind, when there's room and no quiet spell; false when there isn't. */
function spend(who: "owner" | "family", kind: Kind) {
  const now = Date.now(), h = hours[kind];
  h.calls = h.calls.filter((t) => now - t < 3_600_000);
  if (now < h.quietUntil || h.calls.length >= (who === "owner" ? PER_HOUR : PER_HOUR - OWNERS)) return false;
  h.calls.push(now);
  return true;
}
/** The fence for a call to this address: none only for a test's own stand-in on this machine. */
const fenceFor = async (url: string) => (!FENCE_ALL && process.env.NODE_ENV === "test" && !!BASE && new URL(url).origin === new URL(BASE).origin ? {} : { dispatcher: await fenced() });
async function ask(code: string, who: "owner" | "family", gen: number, kind: Kind): Promise<Kept | null> {
  if (!BASE) return null;
  if (gen !== generation || !spend(who, kind)) return null;
  try {
    const url = `${BASE}/api/v2/product/${code}.json?fields=product_name,product_name_en,image_front_url,image_front_small_url,image_url`;
    const res = await fetch(url, {
      redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: "application/json", "user-agent": UA },
      ...(await fenceFor(url)),
    } as RequestInit);
    // not known there: a plain answer, kept for a day
    if (res.status === 404) { await res.body?.cancel(); return remember(code, null, gen); }
    if (res.status !== 200 || !res.body) { await res.body?.cancel(); throw new Failed(`answered ${Number(res.status) || 0}`); }
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) { await reader.cancel(); throw new Failed("too long an answer"); }
      parts.push(value);
    }
    let data: any;
    try { data = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { throw new Failed("not JSON"); }
    const p = data && typeof data === "object" ? data.product : null;
    // a real "not known" is kept as one; a product with a name, its name; anything else is an odd answer (a failure:
    // nothing kept, a quiet spell), so a passing fault never hides a real name for a day (L1, Astra 13)
    if (data && typeof data === "object" && data.status === 0) return remember(code, null, gen);
    // (a product that's a list, an empty one, or one with no name to use is odd too, never a day-long "not known")
    const name = p && typeof p === "object" && !Array.isArray(p) ? plainName(p.product_name_en) ?? plainName(p.product_name) : null;
    if (!(data && typeof data === "object" && data.status === 1 && name)) throw new Failed("an odd answer");
    // (its picture's address, when there's one this OS may fetch: round four)
    return remember(code, name, gen, pictureUrl(p.image_front_url) ?? pictureUrl(p.image_front_small_url) ?? pictureUrl(p.image_url));
  } catch (e) {
    hours[kind].quietUntil = Date.now() + QUIET_MS;
    // (the journal hears that it failed in a fixed word; never what came back, which barcode or whose house)
    const why = e instanceof Failed ? e.message : (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError" ? "too slow" : "no answer";
    console.error(`kitchen: the barcode lookup didn't answer (${why}); ${kind === "name" ? "none" : "no pictures"} for 5 minutes`);
    return null;
  }
}

/** The name Open Food Facts has for a barcode, or null (not known there, no answer, or nothing asked: too many lately,
 *  or a recent failure). The caller checks the owner's switch first. */
export async function lookupName(code: string, who: "owner" | "family" = "owner"): Promise<string | null> {
  return (await lookupProduct(code, who))?.name ?? null;
}
/** The name and the picture's address Open Food Facts has for a barcode (round four), by the same rules and the same
 *  kept answers as lookupName; null as lookupName's null. */
export async function lookupProduct(code: string, who: "owner" | "family" = "owner", opts: { kind?: Kind; gen?: number } = {}): Promise<{ name: string | null; img: string | null } | null> {
  if (!CODE.test(code)) return null;
  const k = kept.get(code);
  if (k && Date.now() - k.at < (k.name ? NAME_MS : NONE_MS)) return k;
  // (a job from a switch generation that has ended starts nothing: Sol M3)
  if (opts.gen !== undefined && opts.gen !== generation) return null;
  const gen = generation, key = `${gen}:${code}`, on = asking.get(key);
  if (on) return on;
  const p = ask(code, who, gen, opts.kind ?? "name").finally(() => asking.delete(key));
  asking.set(key, p);
  return p;
}
/** The picture's address kept with a fresh answer for this barcode: a string, null (the answer had none), or undefined
 *  (nothing fresh kept: asking would be a call). */
export function keptPicture(code: string): string | null | undefined {
  const k = kept.get(code);
  return k && Date.now() - k.at < (k.name ? NAME_MS : NONE_MS) ? k.img : undefined;
}

type Resolve = (host: string, opts: { all: true }, cb: (err: NodeJS.ErrnoException | null, list: { address: string; family: number }[]) => void) => void;
/** A `lookup` for the picture's connection: the host's addresses, refused when any is this machine or on the home network
 *  (checked as the socket connects, so a name can't be checked one way and connect another). */
export function pictureLookup(resolve: Resolve, blocked: (ip: string) => boolean) {
  return (host: string, opts: any, cb: (...a: any[]) => void) => resolve(host, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err);
    const all = Array.isArray(list) ? list : [];
    if (!all.length || all.some((a) => blocked(a.address))) return cb(Object.assign(new Error("a private address"), { code: "EPRIVATE" }));
    if (opts?.all) cb(null, all); else cb(null, all[0].address, all[0].family);
  });
}
let fence: unknown;
async function fenced() {
  if (!fence) {
    const [{ Agent }, { lookup }, { blockedIp }] = await Promise.all([import("undici"), import("node:dns"), import("./public-ip.ts")]);
    fence = new Agent({ connect: { timeout: PIC_TIMEOUT_MS, lookup: pictureLookup(lookup as unknown as Resolve, blockedIp) as any }, headersTimeout: PIC_TIMEOUT_MS, bodyTimeout: PIC_TIMEOUT_MS });
  }
  return fence;
}
/** The bytes of a product picture (round four): a Buffer; null when no call went (not an address this OS fetches
 *  (pictureUrl), no room in this share of the pictures' hour, their quiet spell, or a switch generation that has ended);
 *  false when a call went and failed (which starts the pictures' quiet spell). Nothing is checked here but the size:
 *  the caller (server/kitchen-pics.ts) checks what it is by its bytes before keeping anything. */
export async function fetchPicture(raw: string, who: "owner" | "family" = "owner", gen?: number): Promise<Buffer | null | false> {
  const url = pictureUrl(raw);
  if (!url || !BASE) return null;
  if ((gen !== undefined && gen !== generation) || !spend(who, "picture")) return null;
  try {
    const res = await fetch(url, {
      redirect: "manual", signal: AbortSignal.timeout(PIC_TIMEOUT_MS), credentials: "omit",
      headers: { accept: "image/webp,image/png,image/jpeg", "user-agent": UA },
      ...(await fenceFor(url)),
    } as RequestInit);
    if (res.status >= 300 && res.status < 400) { await res.body?.cancel(); throw new Failed("a picture moved elsewhere"); }
    if (res.status !== 200 || !res.body) { await res.body?.cancel(); throw new Failed(`a picture answered ${Number(res.status) || 0}`); }
    const reader = res.body.getReader(), parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > PIC_MAX_BYTES) { await reader.cancel(); throw new Failed("too big a picture"); }
      parts.push(value);
    }
    return Buffer.concat(parts);
  } catch (e) {
    quietPictures();
    const why = e instanceof Failed ? e.message : (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError" ? "too slow" : "no answer";
    console.error(`kitchen: a product picture didn't come (${why}); no pictures for 5 minutes`);
    return false;
  }
}
/** What a lookup of this barcode would do now (round three, for looking up the ones waiting a few at a time): "kept"
 *  answers from what's kept here (a name, or a "not known" still fresh), "ask" would ask Open Food Facts, "full" would ask
 *  nobody because this share of the hour's calls is used up (the family's 20 can be, while the owner's ten aren't),
 *  "quiet" would ask nobody for anyone (switched off in tests, or a quiet spell after a failure). */
export function lookupState(code: string, who: "owner" | "family" = "owner"): "kept" | "ask" | "full" | "quiet" {
  const k = kept.get(code);
  if (k && Date.now() - k.at < (k.name ? NAME_MS : NONE_MS)) return "kept";
  return roomFor(who);
}
/** Whether a call out of this kind (a name, or a picture) could go now for this share: "ask", "full" (this share of
 *  that kind's hour used up) or "quiet" (switched off in tests, or that kind's quiet spell after a failure). */
export function roomFor(who: "owner" | "family" = "owner", kind: Kind = "name"): "ask" | "full" | "quiet" {
  const now = Date.now(), h = hours[kind];
  if (!BASE || now < h.quietUntil) return "quiet";
  return h.calls.filter((t) => now - t < 3_600_000).length >= (who === "owner" ? PER_HOUR : PER_HOUR - OWNERS) ? "full" : "ask";
}
/** Tests only: forget what was kept, the quiet spells and the hours' calls. */
export function resetForTests() { kept.clear(); asking.clear(); for (const h of Object.values(hours)) { h.quietUntil = 0; h.calls = []; } }
