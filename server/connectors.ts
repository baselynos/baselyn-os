// Connected AIs (Settings → Connect an AI): another AI the owner has an account with, reached over the OpenAI-style chat
// API (OpenAI, OpenRouter, Groq, Together, a company's own gateway, or Ollama on the owner's own network), so it can sit in
// a Crew room beside the Hermes agents and the signed-in Claude and Codex (server/rooms.ts, member "connector:<id>").
//   • Kept in data/connectors.json (0600), app-owned, written whole: a temp file made exclusively (random name, mode 0600)
//     in data/.connectors-tmp/ (0700), then renamed over it. Both are private paths (server/files.ts, server/blocked.ts):
//     Files, the Library, previews and a chat's linked files never open them, by path or as a hard link (to the store
//     as it is now, or as it was at any save since the OS started: storeIdentities). A store that can't be read is never
//     overwritten: every change is refused until the owner fixes or moves the file, and the log says so in fixed words
//     (never the file's text). The file is looked at again (its identity, size and times) before every use, so a store
//     fixed or replaced by hand is read again without a restart, and a save made from what the file said before is
//     refused (409) rather than written over what's there now.
//   • The key the owner gives is used only as the Authorization header of this connector's own calls, and only to the
//     address it was given for: an edit that moves the connector to another origin (scheme, host or port) drops the
//     saved key unless a new one comes with it. Never sent back to a browser (a list says hasKey), never logged, never in
//     an error, never handed to a child process, and taken out of anything an AI answers (scrubKeys): every key saved
//     here, and the key that call was sent with, so a key changed or removed while an answer was on its way still comes
//     out of it. A key is plain printable ASCII with no spaces (what an Authorization header can carry): anything else is
//     refused when it's typed, and a saved one like that (a file edited by hand) sends nothing and says so.
//   • An id is random (12 characters) and never given out twice (data/connectors.json `retired`, kept whole for good), so
//     a connector removed and made again under the same name is a new member: old rooms keep naming the old one "A
//     removed AI".
//   • Fenced like a custom catalog (server/catalog.ts): https:// only, no user name or password in the address, no query
//     or fragment, and every address the name resolves to must be the public internet, checked again on the socket as it
//     connects (remote-fence.ts blockedPublicIp), so a name can't be checked one way and connect another. Node never asks
//     `lookup` about an address written as numbers, so the address the request really goes to is checked here too, right
//     before the key is put on it (fenceTarget). The path is set on a copy of the checked address, never parsed as a
//     link of its own (a saved "//other-host" path can't move the request), and its origin must be the checked one. No
//     redirect is followed (a 3xx is a failure). An AI on the owner's own network (Ollama) needs `allowLocal`, which the
//     owner confirms in Settings: then http:// is allowed too, and every address must be the owner's own network instead
//     (loopback, private ranges, Tailscale, fc00::/7; never link-local or a metadata address: remote-fence.ts ownNetworkIp).
//   • One request per turn, unpooled (agent: false, so the fenced lookup always runs), 15 s to connect, a time limit for
//     the whole answer (5 minutes in a room, 30 s for Test connection), an answer of at most 2 MB, and a reply kept to
//     20,000 characters. An answer that's refused (a redirect, an error status, too big, cut off) closes the socket at once.
//   • What the owner sees when it fails is the OS's own plain words (osWords marks them), never the AI's error text, a
//     status code or one of Node's own errors (an ERR_INVALID_CHAR from a bad header included). Test
//     connection names the model as the owner configured it, and its result counts only for the settings it tested
//     (`rev`): an edit while a test is out makes that test's answer stale, and it isn't recorded.
//   • Owner only: the routes (server/index.ts) refuse any Authorization header, and no other sign-in's list names them.
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileIdentity } from "./blocked.ts";
import { DATA } from "./config.ts";
import { blockedPublicIp, FenceError, LOCAL_HOST_RE, ownNetworkIp } from "./remote-fence.ts";

const FILE = join(DATA, "connectors.json");
const TMP_DIR = join(DATA, ".connectors-tmp");
/** The store and its temp folder: private paths nothing but this module opens (server/index.ts, server/files.ts). */
export const STORE_PATHS = [FILE, TMP_DIR] as const;
export const MAX_CONNECTORS = 12;
const ANSWER_BYTES = 2_000_000, REPLY_CHARS = 20_000, CONNECT_MS = 15_000;
export const TURN_MS = 5 * 60_000, TEST_MS = 30_000;
const ID = /^[a-z0-9][a-z0-9-]{1,31}$/;
const MODEL = /^[\w.:/@+-]{1,120}$/;
// what an Authorization header can carry, and what a real API key is: printable ASCII, no spaces
const HEADER_SAFE = /^[\x21-\x7e]+$/;

export type Connector = {
  id: string; name: string; baseUrl: string; model: string; allowLocal: boolean; key?: string;
  createdAt: string; updatedAt: string; rev?: number; lastTest?: { at: string; ok: boolean; message: string; ms?: number; model?: string };
};
/** What a browser sees: everything but the key. */
export type ConnectorView = Omit<Connector, "key"> & { hasKey: boolean };

const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
const UNREADABLE = "Connect an AI's file (data/connectors.json) can't be read on this OS, so nothing was changed. Fix it or move it aside, then try again.";
const MOVED = "Connect an AI's file (data/connectors.json) was changed outside the OS just now, so nothing was changed. Try again.";

// The OS's own words for what went wrong: what the owner may see (Test's result, a room's note). Anything not marked is
// someone else's text, and the callers put their own fixed words in its place.
const OS_WORDS = Symbol("bwos.connector-words");
const osErr = (message: string) => Object.assign(new Error(message), { [OS_WORDS]: true });
/** Is this one of this module's own plain-words errors (safe to show as it is)? */
export const osWords = (e: unknown): e is Error => !!e && typeof e === "object" && (e as any)[OS_WORDS] === true;

// ── storage ──────────────────────────────────────────────
type Store = { list: Connector[]; retired: string[]; at: string; hash: string };
let cache: Store | null = null;
let unreadable = false;
// the file as it stands: which file (device, inode), its size and times; "missing" when there's none
const stamp = () => {
  try { const s = statSync(FILE, { bigint: true }); return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`; }
  catch (e: any) { return e?.code === "ENOENT" ? "missing" : "unknown"; }
};
const hashOf = (b: Buffer | null) => (b ? createHash("sha256").update(b).digest("hex") : "missing");
// every file the store has been since the OS started (device, inode and its birth time: server/blocked.ts fileIdentity, so
// a new file given a deleted copy's inode number isn't one of them): a hard link to an older copy still holds keys
const identities = new Set<string>();
const remember = () => { try { identities.add(fileIdentity(statSync(FILE, { bigint: true }))); } catch {} };
/** Every file the store has been since the OS started, as fileIdentity gives it (server/files.ts refuses each by identity). */
export const storeIdentities = () => { remember(); return [...identities]; };
/** The store as the file says now. Read again whenever the file isn't the one last read (fixed by hand, replaced,
 *  removed); one that can't be read is an empty list and every change is refused (`unreadable`) until it's fixed. */
function load(): Store {
  const at = stamp();
  if (cache && at === cache.at && at !== "unknown") return cache;
  let bytes: Buffer | null = null, bad = false;
  if (at !== "missing") { try { bytes = readFileSync(FILE); } catch (e: any) { if (e?.code !== "ENOENT") bad = true; } }
  const hash = hashOf(bytes);
  if (!bad && cache && !unreadable && hash === cache.hash) { cache.at = at; return cache; }
  try {
    if (bad) throw new Error("read");
    if (!bytes) cache = { list: [], retired: [], at, hash };
    else {
      const j = JSON.parse(bytes.toString("utf8"));
      if (!j || typeof j !== "object" || !Array.isArray(j.connectors)) throw new Error("shape");
      cache = {
        list: j.connectors.filter((c: any) => c && typeof c === "object" && ID.test(String(c.id)) && typeof c.baseUrl === "string"),
        retired: Array.isArray(j.retired) ? j.retired.filter((x: unknown) => typeof x === "string" && ID.test(x)) : [],
        at, hash,
      };
      remember();
    }
    if (unreadable) console.error("bwos: data/connectors.json can be read again; connected AIs are back.");
    unreadable = false;
  } catch {
    // fixed words only: a JSON error's own message quotes the file, and the file holds keys
    if (!unreadable) console.error("bwos: data/connectors.json couldn't be read (it isn't a connectors file this OS can read); no connected AIs until it's fixed or moved aside. It won't be overwritten.");
    unreadable = true;
    cache = { list: [], retired: [], at, hash };
  }
  return cache!;
}
/** Write the store whole. Only over the file this change was worked out from: a file that can't be read, or one that
 *  changed since it was read (by hand, or another copy of the OS), is never written over. */
function save(list: Connector[], retired?: string[]) {
  const from = cache; // (never load() first: that would take in a file changed meanwhile and write over it)
  if (unreadable) throw fail(503, UNREADABLE);
  const stillThere = () => !!from && stamp() === from.at;
  if (!stillThere()) { load(); throw fail(unreadable ? 503 : 409, unreadable ? UNREADABLE : MOVED); }
  mkdirSync(TMP_DIR, { recursive: true, mode: 0o700 });
  const tmp = join(TMP_DIR, `${randomUUID()}.tmp`);
  const keep = retired ?? from!.retired;
  const bytes = Buffer.from(JSON.stringify({ connectors: list, retired: keep }, null, 1) + "\n");
  try {
    writeFileSync(tmp, bytes, { mode: 0o600, flag: "wx" });
    if (!stillThere()) throw fail(409, MOVED); // (looked at once more, right before the rename)
    renameSync(tmp, FILE);
  } catch (e) {
    try { unlinkSync(tmp); } catch {}
    if ((e as any)?.code === 409) load();
    throw e;
  }
  cache = { list, retired: keep, at: stamp(), hash: hashOf(bytes) };
  remember();
  for (const f of changed) { try { f(); } catch (e: any) { console.error("connectors:", e?.message ?? e); } }
}
const changed = new Set<() => void>();
/** Called after every add, change or removal (server/index.ts recounts whether Rooms has members enough). */
export const onChange = (f: () => void) => { changed.add(f); };

export const view = (c: Connector): ConnectorView => {
  const { key, ...rest } = c;
  return { ...rest, hasKey: !!key };
};
export const list = (): ConnectorView[] => load().list.map(view);
export const count = () => load().list.length;
/** The room-member ids of every connected AI ("connector:<id>"), for counting Rooms' members (server/features.ts). */
export const memberIds = () => load().list.map((c) => `connector:${c.id}`);
/** One connector by its id (with its key: server-side only). */
export const find = (id: string): Connector | null => load().list.find((c) => c.id === id) ?? null;

/** Text an AI sent back, with every key saved here taken out, exactly as saved (an AI that echoes the key it was sent,
 *  or another connector's, never puts it in a room or on screen), and the keys in `also`: the key a call went out with,
 *  which may have been changed or removed while the answer was on its way. Longest first, so a key inside another
 *  never leaves part of the longer one behind. */
export function scrubKeys(text: string, also: (string | undefined)[] = []): string {
  let out = text;
  const keys = [...new Set([...load().list.map((c) => c.key), ...also].filter((k): k is string => typeof k === "string" && k.length >= 8))];
  for (const k of keys.sort((a, b) => b.length - a.length)) out = out.split(k).join("[key removed]");
  return out;
}

// ── the owner's input ────────────────────────────────────
const one = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** The address the chat calls go to: https://host[:port][/path] (the API's base, e.g. https://api.openai.com/v1), or
 *  with allowLocal http:// too. Throws FenceError in plain words. A trailing /chat/completions is taken off, and runs of
 *  slashes in the path are made one. */
export function baseUrlOf(input: unknown, allowLocal: boolean): URL {
  const text = typeof input === "string" ? input.trim() : "";
  if (!text) throw new FenceError("Enter the AI's address, for example https://api.openai.com/v1.");
  if (text.length > 512 || /[\x00-\x20\x7f-\x9f\\]/.test(text)) throw new FenceError("That address has spaces or symbols an address can't have.");
  const u = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) throw new FenceError("Use an address starting with https://.");
  if (u.protocol === "http:" && !allowLocal) throw new FenceError("Use an address starting with https://. Plain http:// is only for an AI on your own network (tick that box).");
  if (u.username || u.password) throw new FenceError("Take the user name and password out of the address. Put the key in the key box instead.");
  if (u.search || u.hash) throw new FenceError("Take the ? and # parts out of the address. Put the key in the key box instead.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === ".") throw new FenceError("That address has no computer name in it.");
  if (!isIP(host) && !/^[a-z0-9.-]+$/i.test(host)) throw new FenceError("That address has a computer name an address can't have.");
  if (allowLocal) {
    if (/^(metadata|metadata\.google\.internal|metadata\.goog|instance-data|instance-data\.ec2\.internal|metadata\.azure\.com)\.?$/i.test(host)) throw new FenceError("That address can't be used for a connected AI.");
    if (isIP(host) && !ownNetworkIp(host)) throw new FenceError("That isn't an address on your own network. Untick the box for an AI on the internet.");
  } else {
    if (LOCAL_HOST_RE.test(host)) throw new FenceError("That's a name on your own network. Tick “It runs on my own network” for an AI at home, like Ollama.");
    if (isIP(host) && blockedPublicIp(host)) throw new FenceError("That address isn't on the public internet. Tick “It runs on my own network” for an AI at home, like Ollama.");
  }
  u.pathname = u.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "").replace(/\/chat\/completions$/i, "").replace(/\/+$/, "");
  return u;
}

/** Where a connector's chat calls go: a copy of its checked address with the path set on it (never the saved path read
 *  as a link of its own, so a path like "//other-host/v1" stays a path on the same host), refused unless it's still the
 *  checked origin and, written as numbers, an address the fence allows. Throws FenceError. */
export function endpointOf(c: Pick<Connector, "baseUrl" | "allowLocal">): URL {
  const base = baseUrlOf(c.baseUrl, c.allowLocal);
  const url = new URL(base.href);
  url.pathname = `${base.pathname.replace(/\/+$/, "")}/chat/completions`;
  url.search = ""; url.hash = "";
  if (url.origin !== base.origin || url.username || url.password) throw new FenceError("That address can't be used for a connected AI.");
  fenceTarget(url, c.allowLocal);
  return url;
}

/** The fence for an address written as numbers, which Node connects to without asking `lookup`: the public internet
 *  only, or (allowLocal) the owner's own network only. Names are checked on the socket (connectorLookup). */
export function fenceTarget(url: URL, allowLocal: boolean) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!isIP(host)) return;
  if (allowLocal ? !ownNetworkIp(host) : blockedPublicIp(host)) {
    throw new FenceError(allowLocal ? "That address isn't on your own network, so nothing was sent." : "That address isn't on the public internet, so nothing was sent.");
  }
}

const cleanModel = (v: unknown) => {
  const m = typeof v === "string" ? v.trim() : "";
  if (!m) throw fail(400, "Enter the model's name, as that AI writes it (for example gpt-4o-mini or llama3.1).");
  if (!MODEL.test(m)) throw fail(400, "A model name is letters, numbers and . : / @ + - only.");
  return m;
};
const cleanKey = (v: unknown) => {
  const k = typeof v === "string" ? v.trim() : "";
  if (k.length < 8 || k.length > 400 || /[\s\u0000-\u001f\u007f]/.test(k)) throw fail(400, "That key doesn't look right: paste it exactly, with no spaces.");
  if (!HEADER_SAFE.test(k)) throw fail(400, "That key has a letter or symbol a key can't have (only plain A to Z, 0 to 9 and punctuation). Paste it exactly as the AI's site shows it.");
  return k;
};
const BAD_SAVED_KEY = "The saved key has a character a key can't have, so nothing was sent. Paste the key again in Settings → Connect an AI.";
/** A new connector's id: random, and never one this OS has given out before. */
function newId(taken: Set<string>) {
  for (;;) {
    const id = randomUUID().slice(0, 12);
    if (ID.test(id) && !taken.has(id)) return id;
  }
}

export function create(input: any): ConnectorView {
  const { list: all, retired } = load();
  if (unreadable) throw fail(503, UNREADABLE);
  if (all.length >= MAX_CONNECTORS) throw fail(409, `${MAX_CONNECTORS} connected AIs is the most this OS keeps. Remove one first.`);
  const name = one(input?.name, 40);
  if (!name) throw fail(400, "Give it a name, the way it should show in a room (for example “GPT” or “Llama at home”).");
  if (all.some((c) => c.name.toLowerCase() === name.toLowerCase())) throw fail(409, `There's already a connected AI called ${name}.`);
  const allowLocal = input?.allowLocal === true;
  const base = baseUrlOf(input?.baseUrl, allowLocal);
  const model = cleanModel(input?.model);
  const key = input?.key === undefined || input?.key === null || input?.key === "" ? undefined : cleanKey(input.key);
  const id = newId(new Set([...all.map((c) => c.id), ...retired]));
  const now = new Date().toISOString();
  const c: Connector = { id, name, baseUrl: base.href.replace(/\/$/, ""), model, allowLocal, ...(key ? { key } : {}), createdAt: now, updatedAt: now, rev: 1 };
  save([...all, c]);
  return view(c);
}

/** The owner's edit. The saved key stays only while the address keeps its origin (scheme, host and port): moved
 *  anywhere else it's dropped unless a new key comes with the edit (`key`), and `removeKey` drops it outright (an AI
 *  that needs none). The answer says when a key was dropped (`keyDropped`). */
export function update(id: string, input: any): ConnectorView & { keyDropped?: true } {
  const { list: all } = load();
  if (unreadable) throw fail(503, UNREADABLE);
  const c = all.find((x) => x.id === id);
  if (!c) throw fail(404, "That connected AI isn't here any more.");
  const next: Connector = { ...c };
  if (input?.name !== undefined) {
    const name = one(input.name, 40);
    if (!name) throw fail(400, "Give it a name.");
    if (all.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw fail(409, `There's already a connected AI called ${name}.`);
    next.name = name;
  }
  if (input?.allowLocal !== undefined) next.allowLocal = input.allowLocal === true;
  if (input?.baseUrl !== undefined || input?.allowLocal !== undefined) next.baseUrl = baseUrlOf(input?.baseUrl ?? c.baseUrl, next.allowLocal).href.replace(/\/$/, "");
  if (input?.model !== undefined) next.model = cleanModel(input.model);
  const newKey = typeof input?.key === "string" && input.key.trim() ? cleanKey(input.key) : null;
  let keyDropped = false;
  if (newKey) next.key = newKey;
  else if (input?.removeKey === true) delete next.key;
  else if (c.key && originOf(next.baseUrl) !== originOf(c.baseUrl)) { delete next.key; keyDropped = true; } // never the old key to a new host
  if (next.baseUrl !== c.baseUrl || next.model !== c.model || next.key !== c.key || next.allowLocal !== c.allowLocal) {
    delete next.lastTest;
    next.rev = (c.rev ?? 1) + 1;
  }
  next.updatedAt = new Date().toISOString();
  save(all.map((x) => (x.id === id ? next : x)));
  return { ...view(next), ...(keyDropped ? { keyDropped: true as const } : {}) };
}
const originOf = (u: string) => { try { return new URL(u).origin; } catch { return u; } };

export function remove(id: string) {
  const { list: all, retired } = load();
  if (unreadable) throw fail(503, UNREADABLE);
  if (!all.some((c) => c.id === id)) throw fail(404, "That connected AI isn't here any more.");
  save(all.filter((c) => c.id !== id), [...retired.filter((x) => x !== id), id]);
  return { ok: true };
}

// ── the fenced call ──────────────────────────────────────
type Resolve = (host: string, options: { all: true }, callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;
/** A `lookup` for the socket: the name's addresses, refusing the connection when any of them is outside the fence (the
 *  public internet; or, allowLocal, the owner's own network). Exported for the tests, which hand it made-up answers. */
export function connectorLookup(allowLocal: boolean, resolve: Resolve = dnsLookup as unknown as Resolve) {
  const ok = allowLocal ? ownNetworkIp : (ip: string) => !blockedPublicIp(ip);
  const refused = () => new FenceError(allowLocal ? "That address isn't on your own network, so nothing was sent." : "That address isn't on the public internet, so nothing was sent.");
  return (host: string, options: { all?: boolean; family?: number } | number | undefined, callback: (...args: any[]) => void) => {
    const opts = typeof options === "object" && options ? options : {};
    if (!allowLocal && LOCAL_HOST_RE.test(host)) return callback(refused());
    resolve(host, { ...opts, all: true } as { all: true }, (error, addresses) => {
      if (error) return callback(error);
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length || list.some((a) => !ok(a.address))) return callback(refused());
      if (opts.all) callback(null, list);
      else callback(null, list[0].address, list[0].family);
    });
  };
}

// Plain words for what went wrong, all the OS's own: never a status code, the AI's own error text or the key.
function httpWhy(status: number): string {
  if (status === 401 || status === 403) return "The AI turned the key down. Check the key in Settings → Connect an AI.";
  if (status === 404) return "Nothing answered at that address for that model. Check the address and the model's name.";
  if (status === 429) return "The AI said it's busy or out of credit. Try again later.";
  if (status >= 500) return "The AI had a problem on its side. Try again in a minute.";
  return "The AI couldn't take that request. Check the model's name in Settings → Connect an AI.";
}
function netWhy(e: any): string {
  if (e instanceof FenceError || e?.code === "EFENCE") return e.message;
  const code = String(e?.code ?? "");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "That address couldn't be found. Check it for typos.";
  if (code === "ECONNREFUSED") return "Nothing is listening at that address. Is the AI running?";
  if (code === "CERT_HAS_EXPIRED" || /CERT|SSL|TLS/i.test(code)) return "The address's security certificate wasn't accepted, so nothing was sent.";
  if (e?.message === "stopped") return "Stopped.";
  if (e?.timeout) return "The AI didn't answer in time.";
  return "The AI couldn't be reached just now.";
}

/** One chat completion: a system line and the user's text, as OpenAI's chat API takes them. Resolves with the reply's
 *  text (keys taken out) and the model that answered (its name only when it's a plain model name, else the configured
 *  one); rejects with an Error whose message is the OS's plain words for the owner. */
export function chat(c: Connector, system: string, prompt: string, o: { signal?: AbortSignal; timeoutMs?: number; maxTokens?: number } = {}): Promise<{ text: string; model: string }> {
  let url: URL;
  try { url = endpointOf(c); } catch (e: any) { return Promise.reject(osErr(e instanceof FenceError ? e.message : "That address can't be used for a connected AI.")); }
  if (o.signal?.aborted) return Promise.reject(osErr("Stopped."));
  // the key this call goes out with, taken now: what the answer is scrubbed of even if the saved key changes meanwhile
  const key = c.key;
  if (key !== undefined && (typeof key !== "string" || !HEADER_SAFE.test(key))) return Promise.reject(osErr(BAD_SAVED_KEY));
  const payload = JSON.stringify({ model: c.model, stream: false, messages: [{ role: "system", content: system }, { role: "user", content: prompt }], ...(o.maxTokens ? { max_tokens: o.maxTokens } : {}) });
  const request = url.protocol === "http:" ? httpRequest : httpsRequest;
  return new Promise((resolve, reject) => {
    let settled = false, deadline: ReturnType<typeof setTimeout> | null = null, connectTimer: ReturnType<typeof setTimeout> | null = null;
    let res: IncomingMessage | null = null, req: ClientRequest | null = null;
    const done = (e: Error | null, v?: { text: string; model: string }) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      if (connectTimer) clearTimeout(connectTimer);
      o.signal?.removeEventListener("abort", onAbort);
      if (e) { res?.destroy(); req?.destroy(); } // a refused or failed answer: the socket closes now, nothing more is read
      if (e) reject(e); else resolve(v!);
    };
    const onAbort = () => done(osErr("Stopped."));
    try {
      req = request(url, {
        method: "POST", agent: false, lookup: connectorLookup(c.allowLocal) as any,
        headers: { "content-type": "application/json", accept: "application/json", "user-agent": "bwos-rooms", "content-length": Buffer.byteLength(payload), ...(key ? { authorization: `Bearer ${key}` } : {}) },
      }, (r: IncomingMessage) => {
        res = r;
        const status = r.statusCode ?? 0;
        if (status >= 300 && status < 400) return done(osErr("The AI's address sent the request somewhere else, which isn't followed. Use the address it moved to."));
        if (status < 200 || status >= 300) return done(osErr(httpWhy(status)));
        if (Number(r.headers["content-length"] ?? 0) > ANSWER_BYTES) return done(osErr("The AI's answer was too big to take."));
        const chunks: Buffer[] = [];
        let total = 0;
        r.on("data", (d: Buffer) => {
          total += d.length;
          if (total > ANSWER_BYTES) return done(osErr("The AI's answer was too big to take."));
          chunks.push(d);
        });
        r.on("error", (e) => done(osErr(netWhy(e))));
        r.on("close", () => { if (!r.complete) done(osErr("The AI's answer was cut off. Try again in a moment.")); });
        r.on("end", () => {
          try {
            let j: any = null;
            try { j = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
            const m = j?.choices?.[0]?.message?.content;
            const text = scrubKeys((typeof m === "string" ? m : Array.isArray(m) ? m.map((x: any) => (typeof x?.text === "string" ? x.text : "")).join("") : "").trim(), [key]);
            if (!text) return done(osErr("The AI answered with nothing."));
            const said = typeof j?.model === "string" ? j.model.trim() : "";
            done(null, { text: text.slice(0, REPLY_CHARS), model: MODEL.test(said) && said.length <= 80 && scrubKeys(said, [key]) === said ? said : c.model });
          } catch { done(osErr("The AI answered in a shape the OS can't read.")); }
        });
      });
    } catch {
      // Node refused the request before sending anything (a header it won't put on the wire): the OS's words, never Node's
      return done(osErr("That request couldn't be made, so nothing was sent. Check the AI's key and address in Settings → Connect an AI."));
    }
    const sent = req;
    connectTimer = setTimeout(() => { const e: any = new Error("timeout"); e.timeout = true; sent.destroy(e); }, CONNECT_MS);
    sent.on("socket", (s) => s.once(url.protocol === "http:" ? "connect" : "secureConnect", () => { if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; } }));
    deadline = setTimeout(() => { const e: any = new Error("timeout"); e.timeout = true; sent.destroy(e); done(osErr(netWhy(e))); }, o.timeoutMs ?? TURN_MS);
    o.signal?.addEventListener("abort", onAbort, { once: true });
    sent.on("error", (e) => done(osErr(netWhy(e))));
    sent.end(payload);
  });
}

/** Test connection: a tiny question, nothing from the OS in it. Records how it went on the connector, naming the model
 *  as configured, but only while the connector still has the settings that were tested (an edit meanwhile: not recorded,
 *  and the answer says `stale`). */
export async function test(id: string): Promise<ConnectorView & { stale?: true }> {
  const c = find(id);
  if (!c) throw fail(404, "That connected AI isn't here any more.");
  if (unreadable) throw fail(503, UNREADABLE);
  const rev = c.rev ?? 1, t0 = Date.now();
  let lastTest: Connector["lastTest"];
  try {
    await chat(c, "You are being checked by a connection test.", "Reply with the single word OK.", { timeoutMs: TEST_MS, maxTokens: 16 });
    const ms = Date.now() - t0;
    lastTest = { at: new Date().toISOString(), ok: true, message: `Connected. ${c.model} answered in ${(ms / 1000).toFixed(1)}\u00a0s.`, ms, model: c.model };
  } catch (e: any) {
    lastTest = { at: new Date().toISOString(), ok: false, message: osWords(e) ? e.message : "The AI couldn't be reached just now." };
  }
  const { list: all } = load(), cur = all.find((x) => x.id === id);
  if (!cur) throw fail(404, "That connected AI isn't here any more.");
  if ((cur.rev ?? 1) !== rev) return { ...view(cur), stale: true }; // changed while it was being tested
  const next = { ...cur, lastTest };
  save(all.map((x) => (x.id === id ? next : x)));
  return view(next);
}
