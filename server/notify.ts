// Notifications: notify() is the one place anything in the OS raises one. The owner sees it in the title-bar bell, as a
// banner in any open tab (the live channel below), and as a push on the devices he turned on in Settings → Notifications.
// App-owned: data/notify.sqlite and data/vapid.json (this server's Web Push key pair), both mode 600.
//   notifications  category, title, a one-line body, a deep link into the OS (/?…), urgency, read or not. The same `key`
//                  inside its window is the same notification: no second banner, no second push. Kept 30 days, at most 500.
//   devices        a browser's push subscription (endpoint + keys), its name, what it gets (per category, quiet hours) and
//                  how the last push went. A 404/410 from the push service means that subscription is gone: it's dropped.
//   settings       what every device sees the same: which cron runs raise one, the stalled-ticker thresholds, and the
//                  cron watcher's memory of the last run it saw per job (server/watch.ts).
// Push is Web Push done here with node:crypto: the payload is encrypted for the device (RFC 8291, aes128gcm) and signed
// with the VAPID key (RFC 8292), so the push service (Google, Apple, Mozilla) only carries ciphertext. The payload is
// title/body/url/category: summaries, never run output, a prompt, a grade or a secret. Agents can't raise one (there's no
// /os/api/agent route); Discord stays their way to reach the owner.
import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createECDH, createHash, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, randomUUID, sign, type KeyObject } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { config, DATA } from "./config.ts";
import { redact } from "./redact.ts";
import * as skin from "./skin.ts";
import * as features from "./features.ts";
import { authOn } from "./people.ts";
import { PRODUCT, STOCK } from "./instance.ts";
import { placeAfter, type AddonDef } from "../src/lib/addon.ts";
import { ADDON_DEFS } from "../addons/defs.ts";

// push: what a new device gets by default ("failures" = a cron run that failed, not the every-run opt-ins)
export const CORE_CATEGORIES = {
  approvals: { label: "Approvals", urgency: "high", push: "on", hint: "An agent is waiting on your OK." },
  reminders: { label: "Reminders", urgency: "high", push: "on", hint: "Jot reminders, and don't-forgets not ticked off by their time." },
  crons: { label: "Crons", urgency: "normal", push: "failures", hint: "Hermes cron runs, timers and OS loops: failures, or every run you opt into." },
  studio: { label: "Studio", urgency: "normal", push: "on", hint: "Image, motion and voice jobs that took a while, done or failed." },
  crew: { label: "Crew", urgency: "normal", push: "off", hint: "An agent's reply finished while you weren't looking at that chat." },
  projects: { label: "Projects", urgency: "normal", push: "pings", hint: "Pings and major drops from collaborators and agents on your projects." },
  system: { label: "System", urgency: "normal", push: "on", hint: "The Hermes gateway not answering, the cron ticker stalled." },
  school: { label: "School", urgency: "normal", push: "on", hint: "A new assignment, one due tomorrow, one due in two hours and not handed in, a grade." },
  family: { label: "Family", urgency: "normal", push: "on", hint: "The plan for an outing you accepted is ready, or couldn't be made." },
  messages: { label: "Messages", urgency: "normal", push: "on", hint: "A message, a locked note or a question from someone you're linked with." },
} as const;
// the add-ons' own categories (addons/defs.ts `notify`), each after the core one it names
type AddonCategory = (typeof ADDON_DEFS)[number] extends infer A ? (A extends { notify?: infer N } ? keyof N & string : never) : never;
export type Category = keyof typeof CORE_CATEGORIES | AddonCategory;
type Cat = { label: string; urgency: "low" | "normal" | "high"; push: "on" | "off" | "failures" | "pings"; hint: string };
const ADDON_CATS = (ADDON_DEFS as readonly AddonDef[]).flatMap((a) => Object.entries(a.notify ?? {}).map(([id, c]) => ({ id, after: c.after, feature: c.feature, cat: { label: c.label, urgency: c.urgency, push: c.push, hint: c.hint } })));
export const CATEGORIES = Object.fromEntries(placeAfter<{ id: string; cat: Cat }>(Object.entries(CORE_CATEGORIES).map(([id, cat]) => ({ id, cat })), ADDON_CATS, (c) => c.id).map((c) => [c.id, c.cat])) as Record<Category, Cat>;
// a category that belongs to a switchable area is only offered while that area is on
const CATEGORY_FEATURE: Partial<Record<Category, Parameters<typeof features.on>[0]>> = { school: "school", family: "family", projects: "projects", messages: "messages", ...Object.fromEntries(ADDON_CATS.filter((c) => c.feature).map((c) => [c.id, c.feature])) };
export type Urgency = "low" | "normal" | "high";
const URGENCIES: Urgency[] = ["low", "normal", "high"];
type Row = Record<string, any>;

const fail = (code: number, m: string) => Object.assign(new Error(m), { code });
const newId = () => randomUUID().replace(/-/g, "").slice(0, 12);
const iso = (t: number) => new Date(t).toISOString();
const KEEP_MS = 30 * 86_400_000, KEEP_MAX = 500, DEDUPE_MS = 15 * 60_000;
// Studio: a job that ran at least this long raises one when it ends (by then the owner has likely moved on to something else).
// Tests can lower it with BWOS_NOTIFY_SLOW_MS.
export const SLOW_MS = process.env.NODE_ENV === "test" && process.env.BWOS_NOTIFY_SLOW_MS ? Number(process.env.BWOS_NOTIFY_SLOW_MS) : 20_000;
const TZ = config.jot.timezone; // quiet hours are the owner's wall clock, the same zone as Jot
const httpsDomain = config.allowedHosts.find((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(h) && !/^\d+(\.\d+){3}$/.test(h));

// ── storage ──────────────────────────────────────────────
mkdirSync(DATA, { recursive: true });
const FILE = join(DATA, "notify.sqlite");
if (!existsSync(FILE)) writeFileSync(FILE, "", { mode: 0o600 }); else chmodSync(FILE, 0o600);
const db = new DatabaseSync(FILE);
db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000;");
db.exec(`
  create table if not exists notifications (
    id text primary key, category text not null, title text not null, body text not null default '', url text,
    urgency text not null, key text, created_at text not null, read_at text);
  create index if not exists notifications_at on notifications(created_at);
  create index if not exists notifications_key on notifications(key, created_at);
  create table if not exists devices (
    id text primary key, name text not null, platform text not null default '', endpoint text not null unique, hash text not null,
    p256dh text not null, auth text not null, prefs text not null default '{}', created_at text not null,
    last_ok_at text, last_fail_at text, last_error text, pushes integer not null default 0);
  create table if not exists settings (k text primary key, v text not null);
`);
// owner_only: a notice for the owner's own sign-in alone (a channel's name is theirs). A view-only sign-in never gets
// it: not in its list, not in its count, not on its live stream.
if (!(db.prepare("select name from pragma_table_info('notifications')").all() as Row[]).some((r) => r.name === "owner_only"))
  db.exec("alter table notifications add column owner_only integer not null default 0");
// A channel's notice kept from before that column (or before channels set it) came out of the migration as everyone's:
// each is the owner's alone, as a new one is. They're known by their key ("channel:<id>:<post>") or by where they lead
// (/?crew=channel, /?crew=channel&channel=<id>). Checked on every start; it changes nothing once they're marked.
db.exec("update notifications set owner_only = 1 where owner_only = 0 and (key like 'channel:%' or url = '/?crew=channel' or url like '/?crew=channel&%')");
// owner_only 2: the owner's own sign-in, and only while this OS asks for one (Messages: who sent a locked note or asked
// for an OK). An OS whose sign-in was taken off counts whoever is at the machine as the owner, and must not show them
// what an earlier sign-in kept (Messages' fix list, E). Every Messages notice is that, the ones kept before this too.
db.exec("update notifications set owner_only = 2 where owner_only < 2 and category = 'messages'");

export function getSetting<T>(k: string): T | null {
  const r = db.prepare("select v from settings where k = ?").get(k) as Row | undefined;
  try { return r ? (JSON.parse(r.v) as T) : null; } catch { return null; }
}
export function setSetting(k: string, v: unknown) {
  db.prepare("insert into settings (k, v) values (?, ?) on conflict(k) do update set v = excluded.v").run(k, JSON.stringify(v));
}

// ── raising one ──────────────────────────────────────────
// One line each; redact() is the same filter Crew → Search and Schedules use, in case a caller passes an error through.
const oneLine = (v: unknown, cap: number) => {
  const t = redact(String(v ?? "")).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > cap ? `${t.slice(0, cap - 1).trimEnd()}…` : t;
};
// only a path inside this app: a push tapped on the phone opens it, so never another site
const safeUrl = (v: unknown) => {
  const u = typeof v === "string" ? v.trim() : "";
  return /^\/(?![/\\])[^\s\\]{0,400}$/.test(u) ? u : null;
};
const shape = (r: Row) => ({
  id: r.id as string, category: r.category as Category, title: r.title as string, body: r.body as string, url: r.url as string | null,
  urgency: r.urgency as Urgency, createdAt: r.created_at as string, readAt: r.read_at as string | null,
});
export type Note = ReturnType<typeof shape> & { appPath?: string };
type AppNote = Pick<Note, "category" | "title" | "body" | "url" | "appPath">;

/** A caller supplies an opaque path inside its own area. Never put private data in that path. */
export function safeAppPath(path: unknown): string | undefined {
  if (typeof path !== "string" || !path || path.length > 160 || /[^A-Za-z0-9/_.-]/.test(path)) return;
  if (path.split("/").some((part) => !part || part === "." || part === "..")) return;
  return path;
}

const noteWords = (input: Input) => ({
  title: oneLine(input.title, 120) || CATEGORIES[input.category].label,
  body: oneLine(input.body, 300),
  url: safeUrl(input.url),
});
export type Input = {
  category: Category; title: string; body?: string; url?: string | null; urgency?: Urgency;
  key?: string | null; windowMs?: number; push?: boolean; // push: false keeps it in the OS (e.g. "that device's push expired")
  appPath?: string;
  pushId?: string; // stable across retries of the same app delivery
  appPush?: false; // callers with their own retry queue can deliver separately from the bell and Web Push
  // true: only the owner is shown it (list, count and live stream alike); "signed": only the owner's own sign-in, never
  // on an OS that asks nobody to sign in
  owner?: boolean | "signed";
};
type AppListener = (note: Readonly<AppNote>, key: string | null, confirm: boolean, pushId?: string) => unknown;
const listeners = new Set<AppListener>();
export function onNotify(fn: AppListener) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function dispatchApp(note: AppNote, key: string | null, confirm: boolean, pushId?: string) {
  return [...listeners].map((fn) => {
    try { return fn(note, key, confirm, pushId); } catch { console.error("notify: A push listener failed."); }
  });
}

/** Attempt only the phone push. True means the relay accepted it, or it was written to a legacy relay. */
export async function deliverAppPush(input: Input): Promise<boolean> {
  if (input.push === false || !features.on("notifications") || !Object.hasOwn(CATEGORIES, input.category)
    || (input.owner === "signed" && !authOn())) return false;
  const results = dispatchApp({ ...noteWords(input), category: input.category, appPath: safeAppPath(input.appPath) },
    input.key ? String(input.key).slice(0, 200) : null, true, input.pushId);
  return (await Promise.allSettled(results)).some((r) => r.status === "fulfilled" && r.value === true);
}

/** Raise one. Never throws for a storage problem (the reminder, render or cron pass that called it carries on); a bad
 *  category is a programming error and does throw. Returns the stored one (deduped: the earlier one it repeats). */
export function notify(input: Input, at = Date.now()): (Note & { deduped: boolean }) | null {
  const cat = Object.hasOwn(CATEGORIES, input.category) ? input.category : null;
  if (!cat) throw fail(400, `category must be one of ${Object.keys(CATEGORIES).join(", ")}`);
  if (!features.on("notifications")) return null; // switched off on this OS: nothing is kept, shown or pushed
  const urgency = URGENCIES.includes(input.urgency as Urgency) ? (input.urgency as Urgency) : CATEGORIES[cat].urgency;
  const key = input.key ? String(input.key).slice(0, 200) : null;
  let n: Note;
  try {
    if (key) {
      const dup = db.prepare("select * from notifications where key = ? and created_at >= ? order by created_at desc limit 1").get(key, iso(at - (input.windowMs ?? DEDUPE_MS))) as Row | undefined;
      if (dup) return { ...shape(dup), deduped: true };
    }
    const id = newId(), { title, body, url } = noteWords(input);
    db.prepare("insert into notifications (id, category, title, body, url, urgency, key, created_at, owner_only) values (?,?,?,?,?,?,?,?,?)")
      .run(id, cat, title, body, url, urgency, key, iso(at), input.owner === "signed" ? 2 : input.owner === true ? 1 : 0);
    // shape before prune(): if 500 unread high notices already fill the bell, prune removes this row, yet live delivery still proceeds
    n = shape(db.prepare("select * from notifications where id = ?").get(id) as Row);
    prune(at);
  } catch (e: any) { console.error("notify:", e?.message ?? e); return null; }
  broadcast("note", n, input.owner === "signed" ? "signed" : input.owner === true);
  // a device for push and a paired phone are the owner's alone (only their own sign-in adds one: server/index.ts
  // deviceGate, phonesOwner); what needs that sign-in goes to them only while this OS asks for one
  if (input.push !== false && (input.owner !== "signed" || authOn())) {
    void pushAll(n, key, at).catch((e) => console.error("notify push:", e?.message ?? e));
    if (input.appPush !== false) dispatchApp({ ...n, appPath: safeAppPath(input.appPath) }, key, false);
  }
  return { ...n, deduped: false };
}
/** Rewrite the stored notices whose key starts with `prefix` (an add-on's older ones that said more than they should).
 *  Like notify(), a storage problem is logged, never thrown. */
export function reword(prefix: string, to: (title: string) => { title: string; body: string }) {
  try {
    for (const r of db.prepare("select id, title from notifications where substr(key, 1, ?) = ?").all(prefix.length, prefix) as Row[]) {
      const n = to(r.title as string);
      db.prepare("update notifications set title = ?, body = ? where id = ?").run(n.title, n.body, r.id);
    }
  } catch (e: any) { console.error("notify:", e?.message ?? e); }
}
/** Restrict legacy bell rows to a signed-in owner and replace their display words in place. */
export function tightenLegacyByKeyPrefix(prefixes: readonly string[], generic: { title: string; body: string }) {
  const title = oneLine(generic.title, 120), body = oneLine(generic.body, 300);
  const update = db.prepare("update notifications set owner_only = 2, title = ?, body = ? where substr(key, 1, length(?)) = ?");
  for (const prefix of prefixes) {
    if (prefix) update.run(title, body, prefix, prefix);
  }
}

function prune(at: number) {
  db.prepare("delete from notifications where created_at < ?").run(iso(at - KEEP_MS));
  // over the cap, the oldest go first, but never an unread high one (an approval waiting, a reminder) while anything
  // read or less urgent is left: a burst of routine notices can't push it out of the bell
  db.prepare("delete from notifications where id not in (select id from notifications order by (read_at is null and urgency = 'high') desc, created_at desc, rowid desc limit ?)").run(KEEP_MAX);
}

// ── the bell ─────────────────────────────────────────────
// `owner`: the owner sees everything but what needs a sign-in while nobody signs in (`signed` false: an OS that asks
// nobody to sign in); anyone else, never an owner-only notice (nor its place in a count)
const seen = (owner: boolean, signed = true) => (!owner ? "owner_only = 0" : signed ? "1" : "owner_only < 2");
const unread = (owner = true, signed = true) => Number((db.prepare(`select count(*) n from notifications where read_at is null and ${seen(owner, signed)}`).get() as Row).n);
export function list(opts: { limit?: number; before?: string; owner?: boolean; signed?: boolean } = {}) {
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 50)), 200), w = seen(opts.owner !== false, opts.signed !== false);
  const rows = (opts.before
    ? db.prepare(`select * from notifications where created_at < ? and ${w} order by created_at desc, rowid desc limit ?`).all(String(opts.before), limit)
    : db.prepare(`select * from notifications where ${w} order by created_at desc, rowid desc limit ?`).all(limit)) as Row[];
  return { items: rows.map(shape), unread: unread(opts.owner !== false, opts.signed !== false), total: Number((db.prepare(`select count(*) n from notifications where ${w}`).get() as Row).n) };
}
const ids = (v: unknown) => (Array.isArray(v) ? v.map(String).filter((x) => /^[0-9a-f]{12}$/.test(x)).slice(0, 500) : []);
export function markRead(input: any, owner = true, signed = true) {
  const t = iso(Date.now());
  if (input?.all === true) db.prepare(`update notifications set read_at = ? where read_at is null and ${seen(owner, signed)}`).run(t);
  else for (const id of ids(input?.ids)) db.prepare(`update notifications set read_at = coalesce(read_at, ?) where id = ? and ${seen(owner, signed)}`).run(t, id);
  broadcast("sync", (c: Conn) => ({ unread: unread(c.owner, c.signed) }));
  return { unread: unread(owner, signed) };
}
/** What this notice was about is settled (an ask answered anywhere): it is read, and an open page drops its banner. */
export function settled(key: string) {
  try {
    const { changes } = db.prepare("update notifications set read_at = ? where key = ? and read_at is null").run(iso(Date.now()), key);
    if (Number(changes)) broadcast("sync", (c: Conn) => ({ unread: unread(c.owner, c.signed) }));
  } catch (e: any) { console.error("notify:", e?.message ?? e); }
}
/** Clear the list: everything, or the ids given. Notifications are only pointers, so this is a real delete. */
export function clear(input: any, owner = true, signed = true) {
  if (input?.all === true) db.exec(`delete from notifications where ${seen(owner, signed)}`);
  else for (const id of ids(input?.ids)) db.prepare(`delete from notifications where id = ? and ${seen(owner, signed)}`).run(id);
  broadcast("sync", (c: Conn) => ({ unread: unread(c.owner, c.signed) }));
  return { unread: unread(owner, signed) };
}

// ── the live channel (Server-Sent Events) ────────────────
// Every open tab keeps one stream: a new notification arrives as `note` (its banner), `sync` when another tab read or
// cleared. Each tab also says whether it's focused, what it's looking at ("comms:<profile>:<session>" in a Crew chat) and
// which device it is, so a reply in the chat the owner is reading raises nothing, and a device he's using right now gets
// the banner instead of a push.
// The same channel carries Crew's live updates (server/crew-live.ts, server/chat-marks.ts): with Notifications off it's
// open only to the owner while Crew is on, and then carries nothing of notifications (no count in hello, no note, no
// sync), only Crew's events. When the switches change, a tab no longer allowed is let go (refit()).
type Conn = { res: ServerResponse; tab: string; focused: boolean; where: string; device: string | null; at: number; owner: boolean; signed: boolean };
const conns = new Set<Conn>();
const FRESH = 3 * 60_000; // a tab re-reports every minute while focused; a phone put to sleep mid-way goes stale
const live = (c: Conn) => c.focused && Date.now() - c.at < FRESH;
/** May this sign-in keep the live channel open with the switches as they are now? The owner keeps it for Crew alone, and
 *  the owner's own sign-in for Messages alone (Notifications and Crew both off: Messages' live updates still come). */
export const streamAllowed = (owner: boolean, signed = false) => features.on("notifications") || (owner && features.on("crew")) || (owner && signed && features.on("messages"));
/** Notifications' own events, to every open tab. `ownerOnly`: to the owner's tabs alone ("signed": the owner's own
 *  sign-in alone). `data` as a function: worked out for each tab (a count isn't the same for the owner and for a
 *  view-only sign-in). */
function broadcast(event: string, data: unknown | ((c: Conn) => unknown), ownerOnly: boolean | "signed" = false) {
  if (!features.on("notifications")) return; // notifications' own events: none while they're off
  for (const c of conns) {
    if (!reaches(c, ownerOnly)) continue;
    try { c.res.write(`event: ${event}\ndata: ${JSON.stringify(typeof data === "function" ? (data as (c: Conn) => unknown)(c) : data)}\n\n`); } catch {}
  }
}
const reaches = (c: Conn, ownerOnly: boolean | "signed") => !ownerOnly || (c.owner && (ownerOnly !== "signed" || c.signed));
export function stream(req: IncomingMessage, res: ServerResponse, url: URL, owner: boolean, signed = owner) {
  if (!streamAllowed(owner, signed)) { res.writeHead(404, { "content-type": "application/json" }); return void res.end(JSON.stringify({ error: features.FEATURE_OFF })); }
  const tab = /^[\w-]{6,40}$/.test(url.searchParams.get("tab") ?? "") ? url.searchParams.get("tab")! : newId();
  // no-transform keeps Caddy's gzip from buffering the stream (as Crew chat's stream does)
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" });
  const c: Conn = { res, tab, focused: false, where: "", device: null, at: Date.now(), owner, signed: owner && signed };
  conns.add(c);
  res.write(`retry: 5000\nevent: hello\ndata: ${JSON.stringify(features.on("notifications") ? { unread: unread(owner, signed), tab } : { tab })}\n\n`);
  const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 25_000);
  ping.unref();
  const gone = () => { clearInterval(ping); conns.delete(c); };
  res.on("close", gone);
  req.on("close", gone);
}
/** The switches changed (Settings → Features): every tab no longer allowed the channel is let go. */
export function refit() {
  for (const c of [...conns]) if (!streamAllowed(c.owner, c.signed)) { conns.delete(c); try { c.res.end(); } catch {} }
}
export function presence(input: any) {
  const tab = String(input?.tab ?? "");
  const found = [...conns].filter((c) => c.tab === tab);
  for (const c of found) {
    c.focused = input?.focused === true;
    c.where = String(input?.where ?? "").slice(0, 200);
    c.device = typeof input?.device === "string" && /^[0-9a-f]{12}$/.test(input.device) ? input.device : null;
    c.at = Date.now();
  }
  return { ok: found.length > 0 };
}
/** A focused tab is showing exactly this (e.g. the Crew chat a reply just landed in). */
export const lookingAt = (where: string) => [...conns].some((c) => live(c) && c.where === where);
/** What the open tabs are showing, focused or not (server/crew-live.ts follows the Crew chats among them). */
export const showing = () => new Set([...conns].map((c) => c.where).filter(Boolean));
/** Tell the tabs showing a matching place, focused or not: a chat on a second screen keeps up too. `ownerOnly`: the
 *  owner's tabs alone (what's told names something that is only theirs, e.g. a channel); "signed": the owner's own
 *  sign-in alone (Messages). */
export function tell(match: (where: string) => boolean, event: string, data: unknown, ownerOnly: boolean | "signed" = false) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of conns) if (reaches(c, ownerOnly) && match(c.where)) { try { c.res.write(msg); } catch {} }
}
const inUse = () => new Set([...conns].filter((c) => live(c) && c.device).map((c) => c.device!));

// ── devices and what they get ────────────────────────────
type CatPref = "on" | "off" | "failures" | "pings" | "all";
export type Prefs = { cats: Record<Category, CatPref>; quiet: { on: boolean; from: string; to: string } };
const defaultPrefs = (): Prefs => ({
  cats: Object.fromEntries(Object.entries(CATEGORIES).map(([k, c]) => [k, c.push])) as Record<Category, CatPref>,
  quiet: { on: false, from: "23:00", to: "07:00" },
});
const allowed = (cat: Category): CatPref[] => (cat === "crons" ? ["off", "failures", "all"] : cat === "projects" ? ["off", "pings", "all"] : ["on", "off"]);
const clock = (v: unknown, what: string) => {
  const m = typeof v === "string" ? v.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/) : null;
  if (!m) throw fail(400, `${what} must be HH:MM (24-hour), like 23:00`);
  return `${m[1].padStart(2, "0")}:${m[2]}`;
};
function mergePrefs(base: Prefs, input: any): Prefs {
  const out: Prefs = { cats: { ...base.cats }, quiet: { ...base.quiet } };
  for (const [k, v] of Object.entries(input?.cats ?? {})) {
    if (!(k in CATEGORIES)) continue;
    if (!allowed(k as Category).includes(v as CatPref)) throw fail(400, `${k} can be ${allowed(k as Category).join(", ")}`);
    out.cats[k as Category] = v as CatPref;
  }
  if (input?.quiet) {
    if (typeof input.quiet.on === "boolean") out.quiet.on = input.quiet.on;
    if (input.quiet.from !== undefined) out.quiet.from = clock(input.quiet.from, "quiet hours start");
    if (input.quiet.to !== undefined) out.quiet.to = clock(input.quiet.to, "quiet hours end");
  }
  return out;
}
const prefsOf = (r: Row) => { try { return mergePrefs(defaultPrefs(), JSON.parse(r.prefs)); } catch { return defaultPrefs(); } };

const minutesOf = (at: number, tz: string) => {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
};
const hm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
/** Quiet hours, wall clock in `tz`; they may wrap midnight (23:00–07:00). Same start and end means none. */
export function inQuiet(q: { from: string; to: string }, at: number, tz = TZ) {
  const now = minutesOf(at, tz), f = hm(q.from), t = hm(q.to);
  if (f === t) return false;
  return f < t ? now >= f && now < t : now >= f || now < t;
}
/** Does a device with these prefs get this one pushed? Quiet hours hold everything but high urgency. */
export function wants(p: Prefs, n: { category: Category; urgency: Urgency }, at = Date.now(), tz = TZ) {
  const c = p.cats[n.category] ?? CATEGORIES[n.category]?.push ?? "off";
  if (c === "off") return false;
  if (n.category === "crons" && c === "failures" && n.urgency === "low") return false; // low = a run that went fine
  if (n.category === "projects" && c === "pings" && n.urgency === "low") return false; // low = a routine edit (All updates)
  if (p.quiet.on && n.urgency !== "high" && inQuiet(p.quiet, at, tz)) return false;
  return true;
}

const dShape = (r: Row) => ({
  id: r.id as string, name: r.name as string, platform: r.platform as string, hash: r.hash as string, createdAt: r.created_at as string,
  lastOkAt: r.last_ok_at as string | null, lastFailAt: r.last_fail_at as string | null, lastError: r.last_error as string | null,
  pushes: Number(r.pushes), prefs: prefsOf(r),
});
export const devices = () => (db.prepare("select * from devices order by created_at").all() as Row[]).map(dShape);
const deviceRow = (id: string) => {
  const r = db.prepare("select * from devices where id = ?").get(id) as Row | undefined;
  if (!r) throw fail(404, "that device isn't on the list any more");
  return r;
};

// Only the browsers' own push services: the server posts to the endpoint a browser hands it, so nothing else.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /\.notify\.windows\.com$/];
const ANY_ENDPOINT = process.env.NODE_ENV === "test" && process.env.BWOS_PUSH_ANY === "1"; // tests: a fake push service, loopback only
function endpointOf(v: unknown) {
  let u: URL;
  try { u = new URL(String(v ?? "")); } catch { throw fail(400, "that isn't a push subscription (no endpoint)"); }
  if (ANY_ENDPOINT && /^https?:$/.test(u.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return u.href;
  if (u.protocol !== "https:" || (u.port && u.port !== "443") || !PUSH_HOSTS.some((re) => re.test(u.hostname)))
    throw fail(400, `${u.hostname} isn't a push service this server sends to (Chrome, Safari, Firefox or Edge)`);
  return u.href;
}
const b64 = (v: unknown, len: number, what: string) => {
  const b = typeof v === "string" && /^[A-Za-z0-9_-]+={0,2}$/.test(v) ? Buffer.from(v, "base64url") : Buffer.alloc(0);
  if (b.length !== len || (len === 65 && b[0] !== 4)) throw fail(400, `the subscription's ${what} key is malformed`);
  return b.toString("base64url");
};
const hashOf = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex").slice(0, 16);
const cleanName = (v: unknown) => oneLine(v, 60);

/** A browser's subscription → a device (the same endpoint again updates it and keeps its choices). */
export function addDevice(input: any) {
  const sub = input?.subscription ?? {};
  const endpoint = endpointOf(sub.endpoint), p256dh = b64(sub.keys?.p256dh, 65, "p256dh"), auth = b64(sub.keys?.auth, 16, "auth");
  const name = cleanName(input?.name) || "This device", platform = cleanName(input?.platform).slice(0, 30);
  const old = db.prepare("select * from devices where endpoint = ?").get(endpoint) as Row | undefined;
  if (old) db.prepare("update devices set name = ?, platform = ?, p256dh = ?, auth = ? where id = ?").run(name, platform || old.platform, p256dh, auth, old.id);
  else db.prepare("insert into devices (id, name, platform, endpoint, hash, p256dh, auth, prefs, created_at) values (?,?,?,?,?,?,?,?,?)")
    .run(newId(), name, platform, endpoint, hashOf(endpoint), p256dh, auth, JSON.stringify(defaultPrefs()), iso(Date.now()));
  return dShape(db.prepare("select * from devices where endpoint = ?").get(endpoint) as Row);
}
/** The browser rotated a subscription (the service worker's pushsubscriptionchange): same device, new endpoint. */
export function renewDevice(input: any) {
  const old = db.prepare("select * from devices where endpoint = ?").get(String(input?.old ?? "")) as Row | undefined;
  if (!old) throw fail(404, "no device had that subscription");
  const sub = input?.subscription ?? {};
  const endpoint = endpointOf(sub.endpoint);
  db.prepare("delete from devices where endpoint = ? and id != ?").run(endpoint, old.id);
  db.prepare("update devices set endpoint = ?, hash = ?, p256dh = ?, auth = ? where id = ?").run(endpoint, hashOf(endpoint), b64(sub.keys?.p256dh, 65, "p256dh"), b64(sub.keys?.auth, 16, "auth"), old.id);
  return dShape(deviceRow(old.id));
}
export function updateDevice(id: string, input: any) {
  const r = deviceRow(id);
  if (input?.name !== undefined) { const n = cleanName(input.name); if (!n) throw fail(400, "give the device a name"); db.prepare("update devices set name = ? where id = ?").run(n, id); }
  if (input?.prefs) db.prepare("update devices set prefs = ? where id = ?").run(JSON.stringify(mergePrefs(prefsOf(r), input.prefs)), id);
  return dShape(deviceRow(id));
}
export function removeDevice(id: string) {
  deviceRow(id);
  db.prepare("delete from devices where id = ?").run(id);
  return { ok: true };
}

// ── Web Push ─────────────────────────────────────────────
// The VAPID key pair is made on first start and never leaves data/vapid.json; only the public half is served. If the
// file is unreadable, push is off (making a new pair would silently orphan every subscribed device).
const VAPID_FILE = join(DATA, "vapid.json");
const SUBJECT = process.env.BWOS_VAPID_SUBJECT ?? config.notify.subject ?? (httpsDomain ? `https://${httpsDomain}` : "mailto:notifications@bruceworks.net");
let vapid: { key: KeyObject; pub: string } | null = null;
try {
  if (!existsSync(VAPID_FILE)) {
    const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
    writeFileSync(VAPID_FILE, JSON.stringify({ jwk, createdAt: iso(Date.now()) }), { mode: 0o600 });
  } else chmodSync(VAPID_FILE, 0o600);
  const { jwk } = JSON.parse(readFileSync(VAPID_FILE, "utf8"));
  vapid = { key: createPrivateKey({ key: jwk, format: "jwk" }), pub: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url") };
} catch (e: any) { console.error(`notify: ${VAPID_FILE} can't be used (${e?.code ?? e?.name ?? "error"}) — push is off until it's fixed or removed`); }

const jwts = new Map<string, { t: string; exp: number }>();
function vapidJwt(endpoint: string, now: number) {
  const aud = new URL(endpoint).origin, c = jwts.get(aud);
  if (c && c.exp - now > 3_600_000) return c.t;
  const exp = Math.floor(now / 1000) + 12 * 3600;
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud, exp, sub: SUBJECT })}`;
  const t = `${head}.${sign("sha256", Buffer.from(head), { key: vapid!.key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  jwts.set(aud, { t, exp: exp * 1000 });
  return t;
}

/** RFC 8291 aes128gcm: one record, ephemeral ECDH key per message. `fixed` exists for the RFC's own test vector. */
export function encrypt(plain: Buffer, uaPublic: Buffer, authSecret: Buffer, fixed?: { salt: Buffer; privateKey: Buffer }) {
  const ecdh = createECDH("prime256v1");
  if (fixed) ecdh.setPrivateKey(fixed.privateKey); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(), salt = fixed?.salt ?? randomBytes(16);
  const ikm = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(uaPublic), authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const c = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([plain, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, body]);
}

// how long a push service may hold it for a phone that's off: a reminder is stale by tomorrow, an approval isn't
const TTL: Record<Urgency, number> = { low: 3600, normal: 6 * 3600, high: 24 * 3600 };
type Pushed = { ok: boolean; status: number | null; error: string | null; gone: boolean };

async function pushTo(r: Row, n: Pick<Note, "id" | "category" | "title" | "body" | "url" | "urgency" | "createdAt">, key: string | null): Promise<Pushed> {
  if (!vapid) return { ok: false, status: null, error: "push is off on this server (no VAPID key)", gone: false };
  // a skin's own icon and badge ride along (public /os/skin/ paths); without a skin the payload is what it always was
  const art = { icon: skin.url(skin.skin?.icons["192"]), badge: skin.url(skin.skin?.icons.badge) };
  const payload = Buffer.from(JSON.stringify({ id: n.id, title: n.title, body: n.body, url: n.url ?? "/", category: n.category, urgency: n.urgency, tag: key ? `k${hashOf(key)}` : n.id, at: Date.parse(n.createdAt),
    ...(art.icon ? { icon: art.icon } : {}), ...(art.badge ? { badge: art.badge } : {}), ...(STOCK ? {} : { app: PRODUCT }) }));
  const headers: Record<string, string> = {
    "content-type": "application/octet-stream", "content-encoding": "aes128gcm", ttl: String(TTL[n.urgency]), urgency: n.urgency,
    authorization: `vapid t=${vapidJwt(r.endpoint, Date.now())}, k=${vapid.pub}`,
  };
  if (key) headers.topic = createHash("sha256").update(key).digest("base64url").slice(0, 32); // a newer one replaces an undelivered older one
  let out: Pushed;
  try {
    const res = await fetch(r.endpoint, { method: "POST", headers, body: encrypt(payload, Buffer.from(r.p256dh, "base64url"), Buffer.from(r.auth, "base64url")), redirect: "manual", signal: AbortSignal.timeout(15_000) });
    const why = res.ok ? "" : oneLine((await res.text().catch(() => "")).replace(/<[^>]+>/g, " "), 160);
    if (res.ok) await res.body?.cancel().catch(() => {});
    out = { ok: res.ok, status: res.status, error: res.ok ? null : `HTTP ${res.status}${why ? `: ${why}` : ""}`, gone: res.status === 404 || res.status === 410 };
  } catch (e: any) {
    out = { ok: false, status: null, error: `push service unreachable (${e?.cause?.code ?? e?.name ?? "error"})`, gone: false };
  }
  const t = iso(Date.now());
  if (out.gone) {
    db.prepare("delete from devices where id = ?").run(r.id);
    notify({ category: "system", urgency: "low", push: false, title: `${r.name} stopped getting notifications`, body: "Its push subscription expired or was turned off in the browser. Turn notifications on again on that device.", url: "/?view=settings&section=notifications" });
  } else if (out.ok) db.prepare("update devices set last_ok_at = ?, last_error = null, pushes = pushes + 1 where id = ?").run(t, r.id);
  else db.prepare("update devices set last_fail_at = ?, last_error = ? where id = ?").run(t, out.error, r.id);
  return out;
}

async function pushAll(n: Note, key: string | null, at: number) {
  const busy = inUse();
  const rows = (db.prepare("select * from devices").all() as Row[]).filter((r) => !busy.has(r.id) && wants(prefsOf(r), n, at));
  await Promise.all(rows.map((r) => pushTo(r, n, key)));
}

/** Settings → Send test: straight to that device, whatever its choices or the hour. Not kept in the bell. */
export async function testDevice(id: string) {
  const r = deviceRow(id);
  const res = await pushTo(r, { id: newId(), category: "system", urgency: "high", title: `Test from ${PRODUCT}`, body: `${r.name} gets notifications.`, url: "/?view=settings&section=notifications", createdAt: iso(Date.now()) }, null);
  return { ...res, device: res.gone ? null : dShape(deviceRow(id)) };
}

// ── settings every device shares ─────────────────────────
// crons: what a finished run raises (server/watch.ts). runs is the default; jobs overrides it per "<source>/<id>" (the
// Schedules key). stall: "the ticker is stuck" = at least `jobs` jobs late and nothing started for `minutes`.
export type CronMode = "failures" | "every" | "off";
export type CronPrefs = { runs: CronMode; jobs: Record<string, CronMode>; stall: { jobs: number; minutes: number } };
const CRON_DEFAULT: CronPrefs = { runs: "failures", jobs: {}, stall: { jobs: 2, minutes: 20 } };
const MODES: CronMode[] = ["failures", "every", "off"];
export function cronPrefs(): CronPrefs {
  const s = getSetting<Partial<CronPrefs>>("crons") ?? {};
  return { runs: MODES.includes(s.runs as CronMode) ? s.runs! : CRON_DEFAULT.runs, jobs: { ...(s.jobs ?? {}) }, stall: { ...CRON_DEFAULT.stall, ...(s.stall ?? {}) } };
}
function saveCrons(input: any) {
  const cur = cronPrefs();
  if (input?.runs !== undefined) { if (!MODES.includes(input.runs)) throw fail(400, `runs must be ${MODES.join(", ")}`); cur.runs = input.runs; }
  if (input?.jobs && typeof input.jobs === "object") {
    for (const [k, v] of Object.entries(input.jobs)) {
      if (!/^(hermes|system|os)\/\S{1,200}$/.test(k)) throw fail(400, "unknown job");
      if (v === null || v === "default") delete cur.jobs[k];
      else if (MODES.includes(v as CronMode)) cur.jobs[k] = v as CronMode;
      else throw fail(400, `a job can be default, ${MODES.join(", ")}`);
    }
    if (Object.keys(cur.jobs).length > 500) throw fail(400, "too many per-job choices");
  }
  if (input?.stall) {
    const n = (v: unknown, lo: number, hi: number, what: string) => { const x = Math.round(Number(v)); if (!Number.isFinite(x) || x < lo || x > hi) throw fail(400, `${what} is ${lo}–${hi}`); return x; };
    if (input.stall.jobs !== undefined) cur.stall.jobs = n(input.stall.jobs, 1, 50, "late jobs");
    if (input.stall.minutes !== undefined) cur.stall.minutes = n(input.stall.minutes, 5, 720, "minutes");
  }
  setSetting("crons", cur);
  return cur;
}

// projects: what the OS's Projects raise (server/project-collab.ts, server/connected-projects.ts). `mode` is the default,
// `projects` overrides it per project: "p_<16 hex>" for one of this OS's own (its lasting name, server/projects.ts
// projectRef: never its id, which another folder can take while a root is offline), "connected:<connection id>" for a
// project another OS shares with this one. pings = someone's explicit ping, and the major drops (build checks pushed, a
// file uploaded on the share link); all = those plus every routine edit, a few minutes apart at most; off = nothing.
// The map has no prototype and is read by own keys only, so a name like "constructor" can never answer for a project.
export type ProjectNotifyMode = "pings" | "all" | "off";
export type ProjectNotifyPrefs = { mode: ProjectNotifyMode; projects: Record<string, ProjectNotifyMode> };
const PROJECT_MODES: ProjectNotifyMode[] = ["pings", "all", "off"];
export const PROJECT_KEY = /^(p_[a-f0-9]{16}|connected:[a-f0-9]{24})$/;
const RESERVED = new Set(["__proto__", "constructor", "prototype"]);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const isMode = (v: unknown): v is ProjectNotifyMode => typeof v === "string" && (PROJECT_MODES as string[]).includes(v);
export function projectPrefs(): ProjectNotifyPrefs {
  const s = getSetting<Partial<ProjectNotifyPrefs>>("projects") ?? {};
  const projects: Record<string, ProjectNotifyMode> = Object.create(null);
  for (const [k, v] of Object.entries(s.projects && typeof s.projects === "object" ? s.projects : {}))
    if (PROJECT_KEY.test(k) && !RESERVED.has(k) && isMode(v)) projects[k] = v;
  return { mode: isMode(s.mode) ? s.mode : "pings", projects };
}
/** What one project raises: its own choice, else the default. */
export const projectMode = (key: string): ProjectNotifyMode => {
  const p = projectPrefs();
  return own(p.projects, key) && isMode(p.projects[key]) ? p.projects[key] : p.mode;
};
/** One project's own choice, or "default" when it follows the default. */
export const projectChoice = (key: string): ProjectNotifyMode | "default" => {
  const p = projectPrefs();
  return own(p.projects, key) && isMode(p.projects[key]) ? p.projects[key] : "default";
};
// told after every change of the project choices (server/connected-projects.ts forgets what it saw of a connection
// that went Off, so switching it back on learns again quietly instead of raising what came in meanwhile)
const projectListeners = new Set<(prefs: ProjectNotifyPrefs) => void>();
export function onProjectPrefs(fn: (prefs: ProjectNotifyPrefs) => void) {
  projectListeners.add(fn);
  return () => { projectListeners.delete(fn); };
}
function saveProjects(input: any) {
  const cur = projectPrefs();
  if (input?.mode !== undefined) {
    if (!isMode(input.mode)) throw fail(400, "Choose Pings & major, All updates or Off.");
    cur.mode = input.mode;
  }
  if (input?.projects && typeof input.projects === "object") {
    for (const [k, v] of Object.entries(input.projects)) {
      if (RESERVED.has(k) || !PROJECT_KEY.test(k)) throw fail(400, "That project couldn't be found.");
      if (v === null || v === "default") delete cur.projects[k];
      else if (isMode(v)) cur.projects[k] = v;
      else throw fail(400, "A project can follow the default, or be Pings & major, All updates or Off.");
    }
    if (Object.keys(cur.projects).length > 500) throw fail(400, "Too many per-project choices.");
  }
  setSetting("projects", cur);
  for (const fn of projectListeners) {
    try { fn(cur); } catch { console.error("notify: A project alerts listener failed."); }
  }
  return cur;
}
/** One project's own choice ("default" or null: back to the default). The project pages save it here. */
export function setProjectMode(key: string, mode: unknown) {
  saveProjects({ projects: { [key]: mode ?? null } });
  return projectChoice(key);
}

/** Settings → Notifications. `owner`: false for a view-only sign-in, which sees the project alerts' default only, never
 *  the per-project choices (which of the owner's projects, and which connections, they're set for). */
export function overview(owner = true) {
  const projects = projectPrefs();
  return {
    categories: Object.entries(CATEGORIES).filter(([id]) => !CATEGORY_FEATURE[id as Category] || features.on(CATEGORY_FEATURE[id as Category]!)).map(([id, c]) => ({ id, ...c, options: allowed(id as Category) })),
    crons: cronPrefs(), projects: owner ? projects : { mode: projects.mode, projects: {} }, devices: devices(), publicKey: vapid?.pub ?? null, timezone: TZ,
    https: httpsDomain ? `https://${httpsDomain}` : null,
  };
}
export function saveSettings(input: any) {
  if (input?.crons) saveCrons(input.crons);
  if (input?.projects) saveProjects(input.projects);
  return overview(true);
}
