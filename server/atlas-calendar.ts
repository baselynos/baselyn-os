// Owner-only, read-only calendar aggregation. Never exports provider errors or file paths.
import { constants, lstatSync, realpathSync, openSync, fstatSync, readFileSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, isAbsolute, resolve } from "node:path";
import { createHash } from "node:crypto";
import { CALENDAR_TZ, civil, rangeOf, inWindow, pacificMidnight, type CalendarEvent, type CalendarFeed, type CalendarSource } from "../src/lib/calendar.ts";
import { calendarCheckoffKey } from "./calendar-checkoffs.ts";

// The Google accounts Calendar reads, by alias: config calendar.google ({ "personal": "<address>" }, server/config.ts),
// set once at start (setGoogleAliases). None configured: no Google sources. Each alias's sign-in must say it is that address.
let ALIASES: Readonly<Record<string, string>> = Object.freeze({});
export const googleAliases = () => ALIASES;
export function setGoogleAliases(map: Record<string, string>) { ALIASES = Object.freeze({ ...map }); }
const aliasName = (alias: string) => alias.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export const SCOPES = ["gmail.readonly", "calendar.calendarlist.readonly", "calendar.events.readonly"].map((s) => "https://www.googleapis.com/auth/" + s).sort();
type Range = { from: string; to: string };
type Fetcher = typeof fetch;

// Minimized UI text only: never forward raw mail, credentials or local source paths.
export const safeText = (v: unknown, n = 500) => typeof v === "string" ? v
  .replace(/<[^>]*>/g, " ")
  .replace(/(?:authorization\s*[:=]\s*)?Bearer\s+\S+/gi, "[private]")
  .replace(/(?:access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password|passcode|access[_ -]?code|meeting[_ -]?id|api[_ -]?key)\s*[:=]\s*["']?[^\s"',;]+/gi, "[private]")
  .replace(/(?:file:\/\/|[a-z]:[\\/]|\/(?:home|Users|root|mnt|tmp|etc|var)\/)\S*/gi, "[private]")
  .replace(/[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[private address]")
  .replace(/\b(?:student[\s_-]*(?:id|number)|student\s*#)\s*[:=#-]?\s*[A-Z]*\d[A-Z0-9-]{3,}\b/gi, "[private student identifier]")
  .replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").slice(0, n).trim() : "";

const hash = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 32);
const fullHash = (v: string) => createHash("sha256").update(v).digest("hex");

// Identity stays exclusively in memory on the backend, not as an enumerable wire field.
const identity = new WeakMap<CalendarEvent, string>();
const occurrence = (uid: unknown, start: unknown, allDay: boolean) =>
  typeof uid === "string" && /^[a-f0-9]{64}$/.test(uid) && (allDay ? civil(start) : instant(start))
    ? uid + "\0" + (allDay ? "day:" + start : "instant:" + Date.parse(start as string))
    : undefined;

const urlOf = (v: unknown) => {
  try {
    if (typeof v !== "string" || v.length > 4096 || /[\u0000-\u0020\u007f<>"']|(?:access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passcode|api[_-]?key)/i.test(v)) return undefined;
    const u = new URL(v);
    const path = decodeURIComponent(u.pathname);
    if (safeText(path, 4096) !== path) return undefined;
    if (u.protocol !== "https:" || u.username || u.password || u.hash || ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return undefined;
    return u.search ? undefined : u.href;
  } catch {
    return undefined;
  }
};

const instant = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(v) && civil(v.slice(0, 10)) && Number.isFinite(Date.parse(v));

export function sanitizeEvent(raw: any, source: CalendarSource): CalendarEvent | null {
  if (!raw || typeof raw.id !== "string" || !raw.id || raw.id.length > 2048) return null;
  const allDay = raw.allDay === true;
  if (!(allDay ? civil(raw.start) : instant(raw.start)) || (raw.end !== undefined && !(allDay ? civil(raw.end) : instant(raw.end)))) return null;
  if (raw.end && (allDay ? raw.end <= raw.start : Date.parse(raw.end) <= Date.parse(raw.start))) return null;
  if (source.kind === "email" && /\b(?:otp|one[- ]time|verification code|security code|password reset|newsletter|unsubscribe)\b/i.test(String(raw.title ?? "") + " " + String(raw.description ?? ""))) return null;
  const kind = source.kind === "email" ? "email" : source.kind === "school-upload" ? "school-upload" : source.kind === "google-calendar" ? "google-calendar" : source.kind === "task" ? "task" : "os";
  const allowed = ["confirmed", "deadline", "optional", "needs-review", "reference"];
  const category = kind === "email" ? "needs-review" : kind === "school-upload" ? (raw.category === "needs-review" ? "needs-review" : "reference") : allowed.includes(raw.category) ? raw.category : "needs-review";
  const priority = raw.priority === "required" || raw.priority === "high" ? raw.priority : undefined;
  const milestone = raw.milestone === "birthday" ? "birthday" : undefined;
  const event: CalendarEvent = {
    id: hash(source.id + "\0" + raw.id),
    sourceId: source.id,
    sourceLabel: safeText(source.label),
    title: safeText(raw.title) || "Untitled",
    start: raw.start,
    ...(raw.end ? { end: raw.end } : {}),
    allDay,
    kind,
    category,
    busy: category === "confirmed" && raw.busy === true,
    ...(priority ? { priority } : {}),
    ...(milestone ? { milestone } : {}),
    description: safeText(raw.description, 1500) || undefined,
    sourceUrl: urlOf(raw.sourceUrl),
  };
  event.completionKey = calendarCheckoffKey(event);
  return event;
}

export function privateJson(path: string, root: string, limit = 2_000_000): any {
  if (!isAbsolute(path) || !isAbsolute(root) || resolve(path) !== path || resolve(root) !== root || !path.startsWith(root + "/")) throw Error("storage");
  // Every component is checked, and final open is no-follow; no mkdir/chmod/repair/write.
  let p = path;
  while (true) {
    const s = lstatSync(p);
    if (s.isSymbolicLink()) throw Error("storage");
    if (p === root) break;
    const parent = dirname(p);
    if (parent === p) throw Error("storage");
    p = parent;
  }
  p = dirname(path);
  while (p.startsWith(root)) {
    const s = lstatSync(p);
    if (!s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o777) !== 0o700) throw Error("storage");
    if (p === root) break;
    p = dirname(p);
  }
  const realRoot = realpathSync(root);
  const darwinAlias = process.platform === "darwin" && (root.startsWith("/var/") || root.startsWith("/tmp/")) && realRoot === "/private" + root;
  if (realRoot !== root && !darwinAlias) throw Error("storage");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.uid !== process.getuid?.() || (s.mode & 0o777) !== 0o600 || s.size > limit || s.nlink !== 1) throw Error("storage");
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

export function savedImports(dataDir: string, configured = process.env.BWOS_CALENDAR_IMPORTS) {
  const path = configured ?? join(dataDir, "calendar-imports.json");
  return privateJson(path, configured ? dirname(path) : dataDir);
}

export function exactScopes(v: unknown) {
  const s = Array.isArray(v) ? v : typeof v === "string" ? v.split(/\s+/) : [];
  if ([...new Set(s)].sort().join(" ") !== SCOPES.join(" ")) throw Error("scope");
}

async function jsonFetch(f: Fetcher, url: string, init: RequestInit = {}) {
  const r = await f(url, { ...init, redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw Error(r.status === 401 ? "reauthorization" : r.status === 403 ? "permission" : "provider");
  const len = Number(r.headers.get("content-length") || 0);
  if (len > 4_000_000) throw Error("limit");
  const reader = r.body?.getReader();
  if (!reader) throw Error("provider");
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4_000_000) throw Error("limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function pages(read: (token?: string) => Promise<any>, maxPages: number, maxItems: number) {
  const out: any[] = [];
  const seen = new Set<string>();
  let token: string | undefined;
  for (let n = 0; n < maxPages; n++) {
    const r = await read(token);
    if (!r || typeof r !== "object" || (r.items !== undefined && !Array.isArray(r.items))) throw Error("provider");
    out.push(...(r.items ?? []));
    if (out.length > maxItems) throw Error("limit");
    if (!r.nextPageToken) return out;
    if (typeof r.nextPageToken !== "string" || r.nextPageToken.length > 4096 || seen.has(r.nextPageToken)) throw Error("pagination");
    seen.add(r.nextPageToken);
    token = r.nextPageToken;
  }
  throw Error("limit");
}

export async function googleAlias(alias: string, r: Range, deps: { read?: () => any; fetch?: Fetcher } = {}) {
  if (!Object.hasOwn(ALIASES, alias)) throw Error("alias");
  const store = join(homedir(), ".hermes/atlas_planner");
  const raw = (deps.read ?? (() => privateJson(join(store, "credentials/google", alias, "token.json"), store)))();
  exactScopes(raw.verified_scopes);
  exactScopes(raw.credentials?.scopes);
  if (raw.principal !== ALIASES[alias] || raw.writes_implemented !== false || raw.writer_calendar_allowlist?.length) throw Error("identity");
  const c = raw.credentials;
  if (c.token_uri !== "https://oauth2.googleapis.com/token" || !c.client_id || !c.client_secret || !c.refresh_token) throw Error("credential");
  const transport = deps.fetch ?? fetch;
  const deadline = AbortSignal.timeout(25_000);
  const f: Fetcher = (url, init = {}) => transport(url, { ...init, signal: AbortSignal.any([deadline, ...(init.signal ? [init.signal] : [])]) });
  // Refresh only this approved alias in memory, never legacy/global token and never token writeback.
  const auth = await jsonFetch(f, "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: c.refresh_token, client_id: c.client_id, client_secret: c.client_secret }),
  });
  if (auth.scope) exactScopes(auth.scope);
  if (typeof auth.access_token !== "string" || auth.token_type !== "Bearer") throw Error("credential");
  const tokenInfo = await jsonFetch(f, "https://oauth2.googleapis.com/tokeninfo?" + new URLSearchParams({ access_token: auth.access_token }));
  exactScopes(tokenInfo.scope);
  if (tokenInfo.aud !== c.client_id) throw Error("identity");
  const get = (url: string) => jsonFetch(f, url, { headers: { authorization: "Bearer " + auth.access_token } });
  const profile = await get("https://gmail.googleapis.com/gmail/v1/users/me/profile");
  if (profile.emailAddress !== ALIASES[alias]) throw Error("identity");
  const calendars = await pages((t) => get("https://www.googleapis.com/calendar/v3/users/me/calendarList?" + new URLSearchParams({ maxResults: "100", showDeleted: "false", ...(t ? { pageToken: t } : {}) })), 3, 30);
  const sources: CalendarSource[] = [], events: CalendarEvent[] = [], errors: CalendarFeed["errors"] = [];
  for (const cal of calendars) {
    if (typeof cal.id !== "string" || cal.deleted) continue;
    const source: CalendarSource = {
      id: "google-" + alias + "-" + hash(cal.id),
      label: aliasName(alias) + " · " + (safeText(cal.summary) || "Calendar"),
      kind: "google-calendar",
      status: "connected",
      lastSyncAt: new Date().toISOString(),
      detail: "Verified read-only calendar. Gmail profile identity check only; no inbox scan.",
    };
    try {
      const rows = await pages((t) => get("https://www.googleapis.com/calendar/v3/calendars/" + encodeURIComponent(cal.id) + "/events?" + new URLSearchParams({
        timeMin: pacificMidnight(r.from), timeMax: pacificMidnight(r.to), timeZone: CALENDAR_TZ, singleEvents: "true", showDeleted: "false", orderBy: "startTime", maxResults: "250", ...(t ? { pageToken: t } : {}),
      })), 5, 1000);
      if (events.length + rows.length > 2000) throw Error("limit");
      for (const e of rows) {
        if (e.status === "cancelled" || e.attendees?.some((a: any) => a.self && a.responseStatus === "declined")) continue;
        const self = e.attendees?.find((a: any) => a.self);
        const category = e.status === "tentative" || self?.responseStatus === "needsAction" ? "needs-review" : e.transparency === "transparent" ? "optional" : e.status === "confirmed" ? "confirmed" : "needs-review";
        const out = sanitizeEvent({
          id: e.id, title: e.summary, start: e.start?.date ?? e.start?.dateTime, end: e.end?.date ?? e.end?.dateTime, allDay: !!e.start?.date,
          category, busy: category === "confirmed" && e.transparency !== "transparent", description: e.description, sourceUrl: e.htmlLink,
        }, source);
        if (out && inWindow(out, r)) {
          const key = occurrence(typeof e.iCalUID === "string" ? fullHash(e.iCalUID) : undefined, e.originalStartTime?.date ?? e.originalStartTime?.dateTime ?? out.start, out.allDay);
          if (key) identity.set(out, key);
          events.push(out);
        }
      }
      source.itemCount = events.filter((e) => e.sourceId === source.id).length;
    } catch {
      for (let i = events.length - 1; i >= 0; i--) if (events[i].sourceId === source.id) events.splice(i, 1);
      source.status = "error";
      source.lastSyncAt = undefined;
      source.detail = "Calendar read failed or exceeded its bounded page limit. No complete coverage claimed.";
      errors.push({ sourceId: source.id, code: "calendar_read_failed", message: "This calendar could not be fully read." });
    }
    sources.push(source);
  }
  return { sources, events, errors, calendarCount: calendars.length };
}

export function importFeed(raw: any, r: Range) {
  if (raw?.version !== 1 || !instant(raw.generatedAt) || !Array.isArray(raw.sources) || !Array.isArray(raw.events) || raw.sources.length > 30 || raw.events.length > 4000) throw Error("imports");
  const sources: CalendarSource[] = [], events: CalendarEvent[] = [];
  const ids = new Set<string>();
  for (const s of raw.sources) {
    if (!s || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(s.id) || ids.has(s.id) || !["email", "school-upload", "task"].includes(s.kind) || !["uploaded", "pending", "awaiting-upload", "error"].includes(s.status)) throw Error("imports");
    ids.add(s.id);
    sources.push({
      id: s.id,
      label: safeText(s.label) || s.id,
      kind: s.kind,
      status: s.status,
      lastSyncAt: s.status === "uploaded" ? (instant(s.lastSyncAt) ? s.lastSyncAt : raw.generatedAt) : undefined,
      detail: safeText(s.detail, 1200),
    });
  }
  for (const e of raw.events) {
    const source = sources.find((s) => s.id === e?.sourceId);
    if (!source || source.status !== "uploaded") throw Error("imports");
    const item = sanitizeEvent(e, source);
    if (!item) throw Error("imports");
    const meta = raw.backendIdentity?.[e.id];
    if (meta) {
      const key = occurrence(meta.iCalUIDSha256, meta.occurrenceStart, item.allDay);
      if (!key) throw Error("imports");
      identity.set(item, key);
    }
    if (inWindow(item, r)) events.push(item);
  }
  for (const s of sources) s.itemCount = events.filter((e) => e.sourceId === s.id).length;
  return { sources, events };
}

export type NativeCollector = { id: string; label: string; enabled: boolean; detail?: string; read: () => Promise<any[]> | any[] };

export async function aggregateCalendar(r: Range, imports: () => any, native: NativeCollector[] = [], google: typeof googleAlias = googleAlias): Promise<CalendarFeed> {
  rangeOf(r.from, r.to);
  const feed: CalendarFeed = {
    generatedAt: new Date().toISOString(),
    timeZone: CALENDAR_TZ,
    range: r,
    events: [],
    sources: [],
    errors: [],
    capabilities: { readOnly: true, googleWrites: false, mailScanned: false, emailMode: "Bounded imported snapshot only; not continuous inbox extraction." },
  };
  await Promise.all(Object.keys(ALIASES).map(async (alias) => {
    try {
      const g = await google(alias, r);
      feed.sources.push(...g.sources);
      feed.events.push(...g.events);
      feed.errors.push(...g.errors);
      if (!g.sources.length) feed.sources.push({ id: "google-" + alias, label: aliasName(alias) + " Google", kind: "google-calendar", status: "connected", itemCount: 0, detail: "Identity and scopes verified; no calendars returned.", lastSyncAt: feed.generatedAt });
    } catch {
      const id = "google-" + alias;
      feed.sources.push({ id, label: aliasName(alias) + " Google", kind: "google-calendar", status: "error", detail: "Private read unavailable. Credentials, exact scopes, identity or provider connection need owner review." });
      feed.errors.push({ sourceId: id, code: "google_read_failed", message: "Read-only Google source unavailable; no complete coverage claimed." });
    }
  }));
  try {
    const imp = importFeed(imports(), r);
    feed.sources.push(...imp.sources);
    feed.events.push(...imp.events);
  } catch (e: any) {
    if (e?.code !== "ENOENT") feed.errors.push({ sourceId: "imports", code: "imports_unavailable", message: "Private import could not be validated." });
  }
  for (const n of native) {
    const source: CalendarSource = { id: n.id, label: n.label, kind: "task", status: n.enabled ? "connected" : "pending", detail: n.detail ?? (n.enabled ? "Native OS due dates; read-only." : "Feature unavailable or off.") };
    if (n.enabled) {
      try {
        const rows = await n.read();
        for (const row of rows) {
          const e = sanitizeEvent(row, source);
          if (e && inWindow(e, r)) feed.events.push(e);
        }
        source.lastSyncAt = feed.generatedAt;
        source.itemCount = feed.events.filter((e) => e.sourceId === source.id).length;
      } catch {
        source.status = "error";
        source.detail = "Native source could not be read.";
        feed.errors.push({ sourceId: n.id, code: "native_read_failed", message: "Native due-date source unavailable." });
      }
    }
    feed.sources.push(source);
  }
  const seenEmailIdentities = new Set<string>();
  const liveIdentities = new Set(feed.events.filter((e) => e.kind === "google-calendar").map((e) => identity.get(e)).filter(Boolean));
  feed.events = [...new Map(feed.events.filter((e) => {
    if (e.kind !== "email" || !identity.has(e)) return true;
    const key = identity.get(e)!;
    if (liveIdentities.has(key) || seenEmailIdentities.has(key)) return false;
    seenEmailIdentities.add(key);
    return true;
  }).map((e) => [e.sourceId + "\0" + e.id, e])).values()].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  for (const source of feed.sources) if (source.status === "connected" || source.status === "uploaded") source.itemCount = feed.events.filter((e) => e.sourceId === source.id).length;
  feed.sources.sort((a, b) => a.id.localeCompare(b.id));
  return feed;
}

// Pure request gate, additionally enforced after the existing trusted()/feature gate.
export function calendarRequest(req: { method?: string; url?: string; headers: { authorization?: string } }, role: string | null, enabled: boolean) {
  const raw = (req.url ?? "").split("?")[0];
  if (raw !== "/os/api/atlas/calendar") return 400;
  if (role !== "owner" || req.headers.authorization) return 403;
  if (!enabled) return 404;
  if (req.method !== "GET") return 405;
  return 200;
}
