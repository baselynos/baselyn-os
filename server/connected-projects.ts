import { OUTSIDE_END, OUTSIDE_HEADER, quoteData, visibleText } from "../src/lib/outside-material.ts";
// Connected projects: a project someone else's OS shares with this one (src/lib/connected-projects.ts).
//   • The owner pastes an OS connect code (or an address and a project key) in Projects → Connect project. This server
//     checks the key against the other OS right then, and keeps it in data/connected-projects.json (0600, written whole
//     and renamed into place). The key never goes back to the browser: every answer carries only its first characters.
//   • Every look at the project goes through this server (/os/api/connected-projects/:id/…), which calls the other OS's
//     bridge (/os/api/bridge/v1, server/project-collab.ts) with the key. Only the owner's own sign-in opens these routes:
//     no agent key, no project key, no family, viewer or caller sign-in.
//   • The other OS is another person's computer, so what it sends is data, never trusted as-is: every answer is read
//     with a size cap and a time limit, rebuilt field by field (lengths capped, links http(s) only, file paths plain),
//     a redirect is refused (so the key is never sent on to another address), and a shared file goes to the browser
//     under this OS's own headers (server/project-collab.ts sharedFileHeaders), never the other OS's.
//   • Addresses are fenced (server/remote-fence.ts): http(s) only, no sign-in details, no metadata or link-local
//     addresses, checked again on every connection; LAN, tailnet and loopback addresses are allowed.
//   • Pings: a light background check (`connected-projects-watch`, once a minute) asks each
//     connected OS for the pings this key may see, and raises one here for each new one (not this OS's own), as
//     this OS's Settings → Notifications says (Off, Pings & major, All updates: then new activity too, a few minutes
//     apart at most). The first look at a connection only learns where things stand: no backlog of old pings.
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Agent } from "undici";
import {
  PROJECT_KEY, defaultLabel, parseConnectCode,
  type Connection, type ConnectionState, type ConnectedOverview, type RemoteCheckDetail, type RemoteProject,
} from "../src/lib/connected-projects.ts";
import {
  ACTIVITY_KINDS, BRIDGE_ROLES, COMMENT_TARGETS, COMMENT_VIA, LINK_KINDS, PING_MESSAGE_MAX, PIN_TASK_HIDDEN, TASK_PRIORITIES, TASK_STATUSES, fileKind, isBlockedFolder,
  type PingRecipient, type ProjectPing, type SharedCheck, type SharedFile, type SharedNote,
  AUTHOR_FIELD_MAX, isLocalHostname, parseRepo, plainLine, plainLines, type Author,
} from "../src/lib/project-collab.ts";
import { POKE_MESSAGE_MAX, type GiveAgent, type OwnPoke, type TaskGive } from "../src/lib/task-gives.ts";
import { redact } from "./redact.ts";
import { FEATURE_OFF } from "../src/lib/instance-defs.ts";
import { DATA } from "./config.ts";
import * as features from "./features.ts";
import * as notify from "./notify.ts";
import { every } from "./timers.ts";
import { ContentError } from "./content-files.ts";
import { pingUrl, safePingUrl, scrubPing, sharedFileHeaders } from "./project-collab.ts";
import { FenceError, fencedLookup, ownNetworkIp, remoteOrigin } from "./remote-fence.ts";

const FILE = join(DATA, "connected-projects.json");
const BRIDGE = "/os/api/bridge/v1";
const CONNECTIONS_MAX = 100;
// how long the other OS gets to answer (a test sets it shorter)
const TIMEOUT_MS = Math.max(500, Number(process.env.BWOS_CONNECTED_TIMEOUT_MS) || 9_000);
const JSON_MAX = 8 * 1024 * 1024;
const FILE_MAX = 4 * 1024 * 1024 * 1024;
const FILE_IDLE_MS = 60_000;
const UA = "bwos-connected-project/1";
const ID = /^(?!\.+$)[\w.-]{1,128}$/;
const bad = (message: string, code = 400, extra?: Record<string, unknown>) => new ContentError(code, message, extra);
const now = () => new Date().toISOString();

// ── The store ─────────────────────────────────────────────
type Stored = Connection & { key: string; publicOnly?: boolean };
type Store = { connections: Stored[] };

function readStore(): Store {
  try {
    const store = JSON.parse(readFileSync(FILE, "utf8"));
    if (Array.isArray(store?.connections)) return store;
  } catch (error: any) {
    if (error?.code === "ENOENT") return { connections: [] };
  }
  throw bad("Couldn’t read your connected projects.", 500);
}

function saveStore(store: Store) {
  const temp = `${FILE}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    mkdirSync(DATA, { recursive: true });
    writeFileSync(temp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, FILE);
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* keep the save error */ }
    throw bad("Couldn’t save your connected projects.", 500);
  }
}

/** A connection as the browser gets it: everything but the key. */
const view = ({ key: _key, publicOnly: _publicOnly, ...connection }: Stored): Connection => connection;

function find(id: string): Stored {
  const conn = ID.test(id) ? readStore().connections.find((c) => c.id === id) : undefined;
  if (!conn) throw bad("That connected project couldn’t be found.", 404);
  return conn;
}

/** Note what the other OS last said. Written only when something changed, or every ten minutes for the time. */
function mark(id: string, patch: Partial<Pick<Stored, "state" | "projectName" | "role" | "ownerLabel" | "pingsSupported">>): Connection | null {
  const store = readStore(), conn = store.connections.find((c) => c.id === id);
  if (!conn) return null;
  // once revoked, an in-flight read must never flip the connection back to ok
  if (conn.state === "revoked" && patch.state === "ok") return view(conn);
  const changed = Object.entries(patch).some(([k, v]) => conn[k as keyof Stored] !== v);
  const stale = !conn.checkedAt || Date.now() - Date.parse(conn.checkedAt) > 10 * 60_000;
  if (changed || stale) {
    Object.assign(conn, patch, { checkedAt: now() });
    try { saveStore(store); } catch { /* the answer still goes out */ }
  }
  if (patch.state === "revoked") notifyDisconnected(id);
  return view(conn);
}

// ── Talking to the other OS ───────────────────────────────
let dispatcher: Agent | undefined;
let privateDispatcher: Agent | undefined;
let publicDispatcher: Agent | undefined;
async function fenced(origin: string, publicOnly = false) {
  // A Messages invitation comes from another OS. Keep its connections off this network
  // on every dial, including later downloads, writes and background checks.
  if (publicOnly) {
    const { Agent } = await import("undici");
    return publicDispatcher ??= new Agent({ connect: { lookup: fencedLookup(undefined, { publicOnly: true }) as any, timeout: TIMEOUT_MS }, headersTimeout: TIMEOUT_MS, bodyTimeout: FILE_IDLE_MS });
  }
  // loaded on first use, after Node's own fetch is set up (as server/audio-fetch.ts does)
  if (origin?.startsWith("http://")) {
    if (!privateDispatcher) {
      const { Agent } = await import("undici");
      privateDispatcher = new Agent({ connect: { lookup: fencedLookup(undefined, { privateOnly: true }) as any, timeout: TIMEOUT_MS }, headersTimeout: TIMEOUT_MS, bodyTimeout: FILE_IDLE_MS });
    }
    return privateDispatcher;
  }
  if (!dispatcher) {
    const { Agent } = await import("undici");
    dispatcher = new Agent({ connect: { lookup: fencedLookup() as any, timeout: TIMEOUT_MS }, headersTimeout: TIMEOUT_MS, bodyTimeout: FILE_IDLE_MS });
  }
  return dispatcher;
}

const unreachable = (conn: Pick<Stored, "host">, words?: string) =>
  bad(words ?? `Can’t reach ${conn.host} right now. Check that it’s on and on your network, then try again.`, 502, { state: "offline" satisfies ConnectionState });
const ended = (keyRefused = false) => bad("Access ended. Ask the owner for a new key, or disconnect.", 410, { state: "revoked" satisfies ConnectionState, ...(keyRefused && { keyRefused }) });
const redirected = (conn: Pick<Stored, "host">) => unreachable(conn,
  `${conn.host} sent this OS to a different address, so the project key wasn’t sent on. Use the exact address the owner gave you.`);

/** Why a fetch to the other OS failed, in plain words. */
function failure(conn: Pick<Stored, "host">, error: any) {
  const cause = error?.cause;
  if (cause instanceof FenceError || cause?.code === "EFENCE" || error instanceof FenceError)
    return unreachable(conn, `${conn.host} can’t be used for a connected project: its address is one this OS never calls.`);
  return unreachable(conn);
}

const isRedirect = (res: Response) => res.type === "opaqueredirect" || res.status === 0 || (res.status >= 300 && res.status < 400);

async function readCapped(res: Response, max: number) {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    throw new Error("too large");
  }
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error("too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

type Reply = { status: number; data: any; error: string };
/** One call to the other OS's bridge, with the key. Throws (502) when it can't be reached, answers garbage, or redirects. */
async function send(conn: Pick<Stored, "url" | "host" | "key" | "publicOnly">, method: string, path: string, input?: unknown): Promise<Reply> {
  const target = new URL(BRIDGE + path, conn.url);
  if (target.origin !== conn.url) throw unreachable(conn);
  let res: Response;
  try {
    res = await fetch(target, {
      method, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), dispatcher: await fenced(conn.url, conn.publicOnly),
      headers: {
        authorization: `Bearer ${conn.key}`, accept: "application/json", "user-agent": UA,
        ...(input !== undefined && { "content-type": "application/json" }),
      },
      body: input === undefined ? undefined : JSON.stringify(input),
    } as RequestInit);
  } catch (error) { throw failure(conn, error); }
  if (isRedirect(res)) {
    await res.body?.cancel().catch(() => {});
    throw redirected(conn);
  }
  let text: string;
  try { text = await readCapped(res, JSON_MAX); } catch { throw unreachable(conn); }
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  const error = clean(data?.error, 300);
  return { status: res.status, data, error: error === FEATURE_OFF ? "" : error };
}

/** A read: the data, or the project's access ended (401 / 403, or the project itself gone), or it can't be reached. */
async function read(conn: Stored, path: string, missing?: string) {
  const r = await send(conn, "GET", path);
  if (r.status >= 200 && r.status < 300 && r.data && typeof r.data === "object") return r.data;
  if (missing && r.status === 404) throw bad(missing, 404);
  if (r.status === 401) throw ended(true);
  if ( r.status === 403 || r.status === 404 || r.status === 410) throw ended();
  throw unreachable(conn);
}

const VIEW_ONLY = "This key can only view the project. Ask the owner for collaborator access to make changes.";
/** A change: refused here for a viewer's key, and by the other OS whatever this one thinks. */
async function write(conn: Stored, method: string, path: string, input: unknown, fallback: string) {
  if (conn.role !== "collaborator") throw bad(VIEW_ONLY, 403);
  const r = await send(conn, method, path, input);
  if (r.status >= 200 && r.status < 300 && r.data && typeof r.data === "object") return r.data;
  if (r.status === 401 || r.status === 410) throw ended(r.status === 401);
  if (r.status === 403) throw bad(VIEW_ONLY, 403);
  if ([400, 404, 409, 413, 422, 429].includes(r.status)) throw bad(r.error || fallback, r.status);
  throw unreachable(conn);
}

/** Runs a call to the other OS and notes how it went on the connection (Connected, Access Ended, Can’t Reach). */
async function tracked<T>(conn: Stored, run: () => Promise<T>): Promise<T> {
  try {
    const out = await run();
    mark(conn.id, { state: "ok" });
    return out;
  } catch (error) {
    const state = error instanceof ContentError ? error.extra?.state : undefined;
    if (state === "revoked" || state === "offline") mark(conn.id, { state });
    throw error;
  }
}

// ── Rebuilding what the other OS sent ─────────────────────
// Text from another OS: control characters and invisible characters (bidi overrides, zero-width, Hangul fillers, tags…) come out as it
// arrives, on top of whatever that OS did (src/lib/project-collab.ts plainLine / plainLines).
function clean(value: unknown, max: number, multiline = false) {
  if (typeof value !== "string") return "";
  const text = multiline ? plainLines(value.slice(0, max * 2)) : plainLine(value.slice(0, max * 2));
  return text.trim().slice(0, max);
}
const when = (v: unknown) => (typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : "");
const idOf = (v: unknown) => (typeof v === "string" && ID.test(v) ? v : null);
const pick = <T extends string>(v: unknown, options: readonly T[], fallback: T): T => options.find((o) => o === v) ?? fallback;
const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
function list<T>(value: unknown, each: (row: Record<string, unknown>) => T | null, max = 1_000): T[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, max).map((row) => (row && typeof row === "object" && !Array.isArray(row) ? each(row) : null)).filter((x): x is T => x !== null);
}
function webLink(value: unknown) {
  const url = typeof value === "string" && value.length <= 2_048 ? URL.parse(value.trim()) : null;
  return url && (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password ? url.href : null;
}
const plainName = (name: string) => !!name && name.length <= 255 && !name.startsWith(".") && !/[/\\\x00-\x1f\x7f]/.test(name);
/** A shared file's path inside the project ("Shared/plan.pdf", "Docs/Specs/plan.md"), or null when it isn't a plain one. */
function sharedPath(value: unknown) {
  if (typeof value !== "string" || value.length > 600) return null;
  const parts = value.split("/");
  if (parts.length < 2 || parts.length > 3 || !parts.every(plainName) || parts.slice(0, -1).some(isBlockedFolder)) return null;
  return { path: value, name: parts.at(-1)!, folder: parts.slice(0, -1).join("/") };
}

function note(v: unknown): SharedNote | null {
  if (!v || typeof v !== "object") return null;
  const n = v as Record<string, unknown>;
  const text = clean(n.text, 12_000, true);
  return text ? { text, updatedBy: clean(n.updatedBy, 100), updatedAt: when(n.updatedAt), cut: n.cut === true } : null;
}
/** Who added an item, as the other OS recorded it: rebuilt field by field, each one line and capped. The reported parts
 *  (app, model, reasoning level) are redacted again here: they're text from another machine. */
function authorOf(value: unknown): Author | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const a = value as Record<string, unknown>;
  const person = clean(a.person, 100);
  if (!person) return undefined;
  const said = (v: unknown) => clean(redact(clean(v, 200)), AUTHOR_FIELD_MAX) || null;
  return { person, via: pick(a.via, COMMENT_VIA, "bridge"), agent: clean(a.agent, 60) || null, app: said(a.app), model: said(a.model), effort: said(a.effort), at: when(a.at) };
}
const withAuthor = (row: Record<string, unknown>, key: "author" | "changed" = "author") => {
  const author = authorOf(row[key]);
  return author ? { [key]: author } : {};
};

const checkSummary = (c: Record<string, unknown>): SharedCheck | null => {
  const id = idOf(c.id);
  if (!id) return null;
  const k = (c.counts && typeof c.counts === "object" ? c.counts : {}) as Record<string, unknown>;
  return {
    id, title: clean(c.title, 200) || "Build checks", build: clean(c.build, 200), status: pick(c.status, ["open", "archived"] as const, "open"),
    updatedAt: when(c.updatedAt), ...withAuthor(c), ...withAuthor(c, "changed"), ...(clean(c.createdBy, 100) && { createdBy: clean(c.createdBy, 100) }),
    counts: { total: count(k.total), passed: count(k.passed), failed: count(k.failed), left: count(k.left), mustPassTotal: count(k.mustPassTotal), mustPassLeft: count(k.mustPassLeft) },
  };
};
function checkDetail(c: Record<string, unknown>): RemoteCheckDetail | null {
  const summary = checkSummary(c);
  if (!summary) return null;
  const items = list(c.items, (i) => {
    const id = idOf(i.id);
    return id ? { id, group: clean(i.group, 120), title: clean(i.title, 300), state: pick(i.state, ["", "pass", "fail"] as const, ""), note: clean(i.note, 2_000, true), mustPass: i.mustPass === true, optional: i.optional === true } : null;
  }, 500);
  const counts = { total: items.length, passed: 0, failed: 0, left: 0, mustPassTotal: 0, mustPassLeft: 0 };
  for (const item of items) {
    if (item.state === "pass") counts.passed++;
    else if (item.state === "fail") counts.failed++;
    else counts.left++;
    if (item.mustPass) { counts.mustPassTotal++; if (item.state !== "pass") counts.mustPassLeft++; }
  }
  const notes = Array.isArray(c.notes) ? c.notes.slice(0, 100).map((x) => clean(x, 2_000, true)).filter(Boolean) : [];
  return { ...summary, counts, summary: clean(c.summary, 4_000, true), notes, items };
}
const file = (f: Record<string, unknown>): SharedFile | null => {
  const at = sharedPath(f.path);
  return at ? { name: at.name, folder: at.folder, path: at.path, size: count(f.size), mtime: when(f.mtime), kind: fileKind(at.name) } : null;
};
const link = (l: Record<string, unknown>) => {
  const id = idOf(l.id), url = webLink(l.url);
  return id && url ? { id, url, title: clean(l.title, 180) || url, kind: pick(l.kind, LINK_KINDS, "link"), note: clean(l.note, 2_000, true), createdBy: clean(l.createdBy, 100), createdAt: when(l.createdAt), ...withAuthor(l) } : null;
};
const task = (t: Record<string, unknown>) => {
  const id = idOf(t.id);
  return id ? {
    id, title: clean(t.title, 180) || "Untitled task", note: clean(t.note, 2_000, true), status: pick(t.status, TASK_STATUSES, "open"),
    assignee: clean(t.assignee, 100) || null, priority: pick(t.priority, TASK_PRIORITIES, "normal"), updatedAt: when(t.updatedAt), updatedBy: clean(t.updatedBy, 100),
    createdBy: clean(t.createdBy, 100), ...withAuthor(t), ...withAuthor(t, "changed"), ...poked(t.poked),
    // (an OS from before the mark: a pinned note's task is that title, with no words and nobody's name)
    ...((t.hidden === true || (t.title === PIN_TASK_HIDDEN && !t.note && !t.createdBy)) && { hidden: true as const }),
  } : null;
};
/** Our own poke on a task, as the owner's OS says it stands. */
const poked = (value: unknown): { poked?: OwnPoke } => {
  const at = value && typeof value === "object" ? when((value as Record<string, unknown>).at) : "";
  return at ? { poked: { at, seen: (value as Record<string, unknown>).seen === true } } : {};
};
const decision = (d: Record<string, unknown>) => {
  const id = idOf(d.id);
  return id ? { id, title: clean(d.title, 180), rationale: clean(d.rationale, 2_000, true), decidedBy: clean(d.decidedBy, 100), createdAt: when(d.createdAt), ...withAuthor(d) } : null;
};
const comment = (c: Record<string, unknown>) => {
  const id = idOf(c.id), body = clean(c.body, 2_000, true);
  return id && body ? {
    id, body, by: clean(c.by, 100), via: pick(c.via, COMMENT_VIA, "bridge"), targetType: pick(c.targetType, COMMENT_TARGETS, "project"),
    targetId: idOf(c.targetId), itemId: idOf(c.itemId), createdAt: when(c.createdAt), ...withAuthor(c),
  } : null;
};
const event = (a: Record<string, unknown>) => {
  const id = idOf(a.id), text = clean(a.text, 400);
  return id && text ? {
    id, at: when(a.at), by: clean(a.by, 100), text, ...(a.ping === true && { ping: true as const }),
    ...(a.kind !== undefined && { kind: pick(a.kind, ACTIVITY_KINDS, "routine") }), ...(a.quiet === true && { quiet: true as const }), ...(a.self === true && { self: true as const }),
  } : null;
};
const ping = (g: Record<string, unknown>): ProjectPing | null => {
  const id = idOf(g.id), message = scrubPing(clean(g.message, PING_MESSAGE_MAX)), createdAt = when(g.createdAt);
  if (!id || !message || !createdAt) return null;
  const to = pick(g.to, ["all", "owner", "selected"] as const, "selected");
  return {
    id, project: "", message, url: safePingUrl(webLink(g.url)), targetType: g.targetType ? pick(g.targetType, COMMENT_TARGETS, "project") : null, targetId: idOf(g.targetId),
    by: clean(g.by, 100), via: pick(g.via, COMMENT_VIA, "bridge"), ...withAuthor(g), to,
    targets: Array.isArray(g.targets) ? g.targets.slice(0, 50).map(idOf).filter((x): x is string => !!x) : [],
    toLabel: clean(g.toLabel, 300) || (to === "all" ? "Everyone" : ""), createdAt, ...(g.self === true && { self: true }),
  };
};
const recipient = (r: Record<string, unknown>): PingRecipient | null => {
  const id = idOf(r.id), label = clean(r.label, 100);
  if (!id || !label) return null;
  const kind = r.kind === "owner" && id === "owner" ? "owner" as const : "key" as const;
  return { id, label, kind, ...(kind === "key" && { role: pick(r.role, BRIDGE_ROLES, "viewer") }), ...(r.self === true && { self: true }) };
};

function remoteProject(project: Record<string, any>, decisions: Record<string, any>, comments: Record<string, any>, activity: Record<string, any>): RemoteProject {
  const access = (project.access && typeof project.access === "object" ? project.access : {}) as Record<string, unknown>;
  return {
    project: { name: clean(project.name, 180) || "Shared project", status: pick(project.status, ["active", "paused", "done"] as const, "active"), brief: clean(project.brief, 8_000, true) },
    // an older OS doesn't say what the key may do: treated as view only until it does
    access: { role: pick(access.role, BRIDGE_ROLES, "viewer"), label: clean(access.label, 100), owner: clean(access.owner, 100) },
    note: note(project.note),
    // the repo, only as a plain https repo address (src/lib/project-collab.ts parseRepo); anything else is dropped
    repo: parseRepo(project.repo)?.url ?? null,
    links: list(project.links, link, 500),
    tasks: list(project.tasks, task),
    checks: list(project.checks, checkSummary, 200),
    sharedFiles: list(project.sharedFiles, file),
    decisions: list(decisions.decisions, decision, 300),
    comments: list(comments.comments, comment, 500),
    activity: list(activity.activity, event, 200),
    pings: list(project.pings, ping, 100),
    recipients: list(project.recipients, recipient, 200),
    // an older OS sends no pings at all: nothing to send them to there
    pingsSupported: Array.isArray(project.pings),
    pokesSupported: project.pokes === true,
  };
}

/** Give to Agent (server/project-give.ts sets this when it loads: that module imports this one): the shared project's
 *  tasks with the agent on this OS each was given to, and the agents one can be given to. */
type Gives = {
  of: (connection: string) => Map<string, TaskGive>; agents: () => GiveAgent[];
  /** What the agents here still hold over there, with the ids it was claimed with. */
  claims: (connection: string) => { taskId: string; claims: string[] }[];
};
let gives: Gives | null = null;
export const setGives = (reader: Gives) => { gives = reader; };
function withGives(id: string, remote: RemoteProject): RemoteProject {
  const given = gives?.of(id);
  return given?.size ? { ...remote, tasks: remote.tasks.map((t) => (given.has(t.id) ? { ...t, given: given.get(t.id) } : t)) } : remote;
}

// ── What the owner does ───────────────────────────────────
function object(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("Send the details you want to save.");
  return input as Record<string, unknown>;
}
/** Only the fields a change may carry, and only as text: the other OS checks the rest. */
function fields(input: unknown, names: string[], textOnly = true) {
  const v = object(input), out: Record<string, unknown> = {};
  for (const name of names) {
    if (v[name] === undefined) continue;
    if (textOnly && typeof v[name] !== "string" && v[name] !== null) throw bad("Send the details as text.");
    out[name] = v[name];
  }
  return out;
}

type MessageOffer = { title: string; role: "viewer" | "collaborator"; stillAllowed: () => boolean };
async function connect(input: unknown, offer?: MessageOffer) {
  const v = object(input);
  let url: unknown = v.url, key = typeof v.key === "string" ? v.key.trim() : "", ownerLabel = "", nameHint = "";
  if (typeof v.code === "string" && v.code.trim()) {
    const code = parseConnectCode(v.code);
    if (!code) throw bad("That doesn’t look like an OS connect code. Copy it again from the owner’s Share window.");
    ownerLabel = code.ownerLabel;
    nameHint = code.projectName;
    // what the person typed wins over the code: they may know a better address for the owner's OS
    if (typeof url !== "string" || !url.trim()) url = code.url;
    if (!key) key = code.key;
  }
  if (!PROJECT_KEY.test(key)) throw bad("That doesn’t look like a whole project key. Copy it again from the owner’s message, or paste their OS connect code.");
  let origin: URL;
  try { origin = remoteOrigin(url); } catch (error) {
    throw bad(error instanceof FenceError ? error.message : "Enter the other OS’s address.");
  }
  const label = clean(v.label, 100);
  const duplicate = (store: Store) => store.connections.some((c) => c.url === origin.origin && c.key === key);
  if (duplicate(readStore())) throw bad("That project is already connected.", 409);
  const at = now();
  const conn: Stored = {
    ...(offer && { publicOnly: true }),
    id: randomBytes(12).toString("hex"), label, url: origin.origin, host: origin.host, ownerLabel, projectName: nameHint, role: "viewer",
    keyPrefix: key.slice(0, 8), connectedAt: at, checkedAt: at, state: "ok", key,
  };
  // the key is checked live before anything is kept
  let project: Record<string, any>;
  try { project = await read(conn, "/project"); } catch (error) {
    if (error instanceof ContentError && error.extra?.state === "revoked")
      throw bad(`${conn.host} didn’t accept that project key. Ask the owner for a new one.`, 400);
    throw error;
  }
  const remote = remoteProject(project, {}, {}, {});
  if (offer && (clean(project.name, 180) !== offer.title || project.access?.role !== offer.role || !offer.stillAllowed()))
    throw bad("That invitation changed. Ask for a new one.", 409);
  conn.projectName = remote.project.name;
  conn.role = remote.access.role;
  conn.pingsSupported = remote.pingsSupported;
  conn.ownerLabel = ownerLabel || remote.access.owner;
  conn.label = label || defaultLabel(conn.ownerLabel || conn.host, conn.projectName);
  const store = readStore();
  if (duplicate(store)) throw bad("That project is already connected.", 409);
  if (store.connections.length >= CONNECTIONS_MAX) throw bad(`You can connect up to ${CONNECTIONS_MAX} projects. Disconnect one first.`, 409);
  store.connections.push(conn);
  saveStore(store);
  return { connection: view(conn) };
}

// Who to tell when a connection goes (the phone line's remote transfers, server/app-line/files.ts dropRemote): told once
// it is out of the store, so a part asked for after that finds no connection either way.
const disconnected = new Set<(id: string) => void>();
function notifyDisconnected(id: string) {
  for (const listener of disconnected) {
    try { listener(id); } catch { /* cleanup continues */ }
  }
}
/** Runs `listener(id)` each time a connection is disconnected or revoked. Returns a way to stop. */
export function onDisconnect(listener: (id: string) => void) {
  disconnected.add(listener);
  return () => void disconnected.delete(listener);
}

function disconnect(id: string) {
  const store = readStore(), at = ID.test(id) ? store.connections.findIndex((c) => c.id === id) : -1;
  if (at < 0) throw bad("That connected project couldn’t be found.", 404);
  const claims = gives?.claims(id) ?? [], [conn] = store.connections.splice(at, 1);
  saveStore(store);
  forget(id);
  notifyDisconnected(id);
  // the key's last use: what the agents here hold over there is let go, if that OS can be reached
  for (const held of claims) void letGo(conn, held.taskId, held.claims).catch(() => {});
  return { ok: true };
}

async function overview(conn: Stored): Promise<ConnectedOverview> {
  try {
    const [project, decisions, comments, activity] = await Promise.all([
      read(conn, "/project"), read(conn, "/decisions"), read(conn, "/comments"), read(conn, "/activity"),
    ]);
    const remote = remoteProject(project, decisions, comments, activity);
    const ownerLabel = conn.ownerLabel || remote.access.owner;
    const connection = mark(conn.id, { state: "ok", projectName: remote.project.name, role: remote.access.role, ownerLabel, pingsSupported: remote.pingsSupported }) ?? view(conn);
    return { connection, state: "ok", message: null, remote: withGives(conn.id, remote), notifyMode: notify.projectChoice(watchKey(conn)), giveTo: gives?.agents() ?? [] };
  } catch (error) {
    const state = error instanceof ContentError ? error.extra?.state as ConnectionState | undefined : undefined;
    if (state !== "revoked" && state !== "offline") throw error;
    const connection = mark(conn.id, { state }) ?? view(conn);
    return { connection, state, message: (error as Error).message, remote: null, notifyMode: notify.projectChoice(watchKey(conn)), giveTo: [] };
  }
}

/** A shared file from the other OS, streamed to the browser under this OS's own headers. */
async function proxyFile(req: IncomingMessage, res: ServerResponse, conn: Stored, rel: string, inline: boolean) {
  const at = sharedPath(rel);
  if (!at) throw bad("That shared file couldn’t be found.", 404);
  if (inline && fileKind(at.name) === "file") throw bad("This file can only be downloaded.", 404);
  const range = String(req.headers.range ?? "");
  const ranged = /^bytes=(\d+-\d*|-\d+)$/.test(range) ? range : null;
  const abort = new AbortController();
  const waiting = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let remote: Response;
  try {
    remote = await fetch(new URL(BRIDGE + "/files/" + encodeURIComponent(at.path), conn.url), {
      method: "GET", redirect: "manual", signal: abort.signal, dispatcher: await fenced(conn.url, conn.publicOnly),
      headers: { authorization: `Bearer ${conn.key}`, accept: "*/*", "user-agent": UA, ...(ranged && { range: ranged }) },
    } as RequestInit);
  } catch (error) {
    mark(conn.id, { state: "offline" });
    throw failure(conn, error);
  } finally { clearTimeout(waiting); }
  const drop = () => remote.body?.cancel().catch(() => {});
  if (isRedirect(remote)) { await drop(); mark(conn.id, { state: "offline" }); throw redirected(conn); }
  if (remote.status === 401 || remote.status === 403 || remote.status === 410) { await drop(); mark(conn.id, { state: "revoked" }); throw ended(); }
  if (remote.status === 404) { await drop(); throw bad("That file isn’t shared anymore.", 404); }
  const headers: Record<string, string> = { ...sharedFileHeaders(at.name, inline), "accept-ranges": "bytes" };
  if (remote.status === 416) {
    await drop();
    const whole = /^bytes \*\/(\d{1,15})$/.exec(remote.headers.get("content-range") ?? "");
    res.writeHead(416, { ...headers, ...(whole && { "content-range": `bytes */${whole[1]}` }) });
    return void res.end();
  }
  if (remote.status !== 200 && remote.status !== 206) { await drop(); mark(conn.id, { state: "offline" }); throw unreachable(conn); }
  mark(conn.id, { state: "ok" });
  // a length only when the bytes arrive as they were sent (fetch unpacks a compressed answer)
  const length = !remote.headers.get("content-encoding") ? /^\d{1,15}$/.exec(remote.headers.get("content-length") ?? "")?.[0] : undefined;
  if (length && Number(length) > FILE_MAX) { await drop(); throw bad("That file is too big to open here.", 413); }
  if (length) headers["content-length"] = length;
  if (remote.status === 206) {
    const part = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/.exec(remote.headers.get("content-range") ?? "");
    if (!part) { await drop(); throw unreachable(conn); }
    headers["content-range"] = `bytes ${part[1]}-${part[2]}/${part[3]}`;
  }
  res.writeHead(remote.status, headers);
  const reader = remote.body?.getReader();
  if (!reader) return void res.end();
  let idle: NodeJS.Timeout | undefined;
  const stop = () => { abort.abort(); reader.cancel().catch(() => {}); };
  res.on("close", stop);
  try {
    let sent = 0;
    for (;;) {
      idle = setTimeout(stop, FILE_IDLE_MS);
      const { done, value } = await reader.read();
      clearTimeout(idle);
      if (done) break;
      sent += value.length;
      if (sent > FILE_MAX) { stop(); break; }
      if (!res.write(value)) await new Promise((resume) => { res.once("drain", resume); res.once("close", resume); });
    }
    res.end();
  } catch {
    clearTimeout(idle);
    res.destroy();
  } finally { res.off("close", stop); }
}

// ── Watching for pings ────────────────────────────────────
// What this OS last saw of each connection, kept with the notifications (data/notify.sqlite settings
// "connected.seen"): the newest ping and the newest activity line, by id and time. A connection not in it yet is learnt
// silently on its next look, so connecting (or switching a project back on) never brings a flood of old ones; going
// Off or disconnecting forgets it.
type Seen = { pingId: string | null; pingAt: string | null; pings?: boolean; activityId: string | null; activityAt: string | null; activity?: boolean };
type Look = { checked: number; raised: number };
const SEEN = "connected.seen";
/** A look raises at most 3 notices one by one for a connection, and 12 an hour; the rest of its news is folded into one
 *  "more updates" notice (capped at 6 summaries an hour), and what it saw is passed either way. */
const EACH_PER_LOOK = 3, EACH_PER_HOUR = 12, MORE_PER_HOUR = 6, HOUR_MS = 60 * 60_000;
/** How many connections are asked at once. */
const AT_ONCE = 4;
/** A connection that can't be reached is asked again after 2, then 5, then every 10 minutes, until it answers. */
const BACKOFF_MS = [2 * 60_000, 5 * 60_000, 10 * 60_000];
/** An OS that answered it has no pings (an older one) is asked again an hour later. */
const PINGS_RETRY_MS = HOUR_MS;
export const watchKey = (conn: Pick<Connection, "id">) => `connected:${conn.id}`;
const watchUrl = (conn: Pick<Connection, "id">) => `/?connected=${encodeURIComponent(conn.id)}`;
const POLL_MS = process.env.NODE_ENV === "test" && Number(process.env.BWOS_CONNECTED_POLL_MS) > 0 ? Number(process.env.BWOS_CONNECTED_POLL_MS) : 60_000;
const watching = () => features.on("projects") && features.on("notifications");
// in memory: a restart asks everything again at once and forgets the hour's count
const backoff = new Map<string, { fails: number; until: number }>();
const raisedAt = new Map<string, number[]>();
const moreAt = new Map<string, number[]>();
const pingsAskedAt = new Map<string, number>();
// bumped every time a connection is forgotten (turned Off or disconnected) so an in-flight look can never write back a stale baseline
const resetGen = new Map<string, number>();

function readSeen(): Record<string, Seen> {
  const seen = notify.getSetting<Record<string, Seen>>(SEEN);
  return seen && typeof seen === "object" && !Array.isArray(seen) ? seen : {};
}
/** One connection's line in what was seen, read and written fresh (two looks never undo each other). null: forget it. */
function saveSeen(id: string, value: Seen | null) {
  const seen = readSeen();
  if (value) seen[id] = value;
  else if (Object.prototype.hasOwnProperty.call(seen, id)) delete seen[id];
  else return;
  notify.setSetting(SEEN, seen);
}
/** Forget a connection: what it saw, its wait and its count. The next look (if it's still on) learns again quietly. */
function forget(id: string) {
  resetGen.set(id, (resetGen.get(id) ?? 0) + 1);
  backoff.delete(id);
  raisedAt.delete(id);
  moreAt.delete(id);
  pingsAskedAt.delete(id);
  try { saveSeen(id, null); } catch { /* the next look starts it over anyway */ }
}
// a connection turned Off (its own choice, or the default it follows) forgets what it saw
notify.onProjectPrefs(() => {
  let connections: Stored[];
  try { connections = readStore().connections; } catch { return; }
  for (const conn of connections) if (notify.projectMode(watchKey(conn)) === "off") forget(conn.id);
});

/** Newer than what was seen: by time, then by id for one at the same moment. Newest first, as the bridge sends them. */
function fresh<T extends { id: string }>(rows: T[], at: (row: T) => string, seenId: string | null, seenAt: string | null) {
  const out: T[] = [];
  for (const row of rows) {
    if (row.id === seenId) break;
    if (seenAt && at(row) && at(row) < seenAt) break;
    out.push(row);
  }
  return out;
}

/** Still worth telling about: connected, its access not ended, and not Off. Asked again right before anything is raised. */
function stillWatched(id: string): Stored | null {
  let conn: Stored | undefined;
  try { conn = readStore().connections.find((c) => c.id === id); } catch { return null; }
  return conn && conn.state !== "revoked" && notify.projectMode(watchKey(conn)) !== "off" ? conn : null;
}

const accessEnded = (status: number) => status === 401 || status === 403 || status === 410;
type Line = NonNullable<ReturnType<typeof event>>;
const NOTHING: Look = { checked: 0, raised: 0 };

/** One look at one connection. */
async function lookAt(conn: Stored): Promise<Look> {
  const mode = notify.projectMode(watchKey(conn));
  if (mode === "off") { forget(conn.id); return NOTHING; }
  const wait = backoff.get(conn.id), at = Date.now();
  if (wait && wait.until > at) return NOTHING;
  const startGen = resetGen.get(conn.id) ?? 0;
  const askPings = conn.pingsSupported !== false || at - (pingsAskedAt.get(conn.id) ?? 0) >= PINGS_RETRY_MS;
  let pings: ProjectPing[] | null = null, selfLabel = "", activity: Line[] | null = null;
  try {
    if (askPings) {
      pingsAskedAt.set(conn.id, at);
      const r = await send(conn, "GET", "/pings");
      if (accessEnded(r.status)) { mark(conn.id, { state: "revoked" }); forget(conn.id); return NOTHING; }
      if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
      if (r.status === 404) { if (conn.pingsSupported !== false) mark(conn.id, { pingsSupported: false }); }
      else if (r.status === 200 && r.data && typeof r.data === "object") {
        pings = list(r.data.pings, ping, 100);
        selfLabel = clean(r.data.self?.label, 100);
        if (conn.pingsSupported === false) mark(conn.id, { pingsSupported: true });
      }
    }
    const a = await send(conn, "GET", "/activity");
    if (accessEnded(a.status)) { mark(conn.id, { state: "revoked" }); forget(conn.id); return NOTHING; }
    if (a.status >= 500) throw new Error(`HTTP ${a.status}`);
    if (a.status === 200 && a.data && typeof a.data === "object") activity = list(a.data.activity, event, 200);
  } catch {
    // can't reach it (or 5xx): wait longer each time before asking again
    const fails = (wait?.fails ?? 0) + 1;
    backoff.set(conn.id, { fails, until: Date.now() + BACKOFF_MS[Math.min(fails, BACKOFF_MS.length) - 1] });
    return NOTHING;
  }
  backoff.delete(conn.id);
  if (!pings && !activity) return NOTHING; // nothing it would say: the next look tries again
  // turned Off or disconnected while this look was in flight: discard so we never restore a stale baseline
  if ((resetGen.get(conn.id) ?? 0) !== startGen) return { checked: 1, raised: 0 };

  const was = readSeen()[conn.id];
  const hadPings = was ? (was.pings ?? (was.pingId !== null || was.pingAt !== null)) : false;
  const next: Seen = {
    pingId: pings?.[0]?.id ?? was?.pingId ?? null, pingAt: pings?.[0]?.createdAt ?? was?.pingAt ?? null,
    pings: !!pings || hadPings,
    activityId: activity?.[0]?.id ?? was?.activityId ?? null, activityAt: activity?.[0]?.at ?? was?.activityAt ?? null,
    // activity is learnt the first time it's read
    activity: !!activity || was?.activity === true,
  };
  // disconnected, ended or switched Off while it was being asked: nothing is raised and nothing kept
  const live = stillWatched(conn.id);
  if (!live || (resetGen.get(conn.id) ?? 0) !== startGen) return { checked: 1, raised: 0 };
  saveSeen(conn.id, next);
  if (!was) return { checked: 1, raised: 0 }; // the first look only learns where things stand
  const nowMode = notify.projectMode(watchKey(live)), label = live.label || live.projectName || "A connected project";
  const fromHost = live.host ? ` (${live.host})` : "";

  // what's worth a notice of its own, oldest first (reverse newest-first lists before sorting so equal timestamps keep chronological order)
  type News = { id: string; at: string; key: string; title: string; body: string };
  const news: News[] = [];
  if (pings && hadPings) for (const g of fresh(pings, (x) => x.createdAt, was.pingId, was.pingAt).reverse()) {
    if (g.self) continue;
    const who = g.author?.via === "crew" && g.author.agent ? g.author.agent[0].toUpperCase() + g.author.agent.slice(1) : g.by || live.ownerLabel || "Someone";
    news.push({ id: g.id, at: g.createdAt, key: `connected:ping:${live.id}:${g.id}`, title: `${label} · ping from ${who}${fromHost}`, body: g.message });
  }
  const lines = activity && was.activity ? fresh(activity, (x) => x.at, was.activityId, was.activityAt) : [];
  for (const e of [...lines].reverse()) {
    if (e.kind !== "major" || e.self || e.quiet) continue;
    news.push({ id: e.id, at: e.at, key: `connected:major:${live.id}:${e.id}`, title: `${label} · update from ${e.by || live.ownerLabel || "someone"}${fromHost}`, body: e.text });
  }
  news.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));

  let raised = 0;
  const hour = (raisedAt.get(live.id) ?? []).filter((t) => Date.now() - t < HOUR_MS);
  const each = Math.max(0, Math.min(EACH_PER_LOOK, EACH_PER_HOUR - hour.length));
  for (const item of news.slice(0, each)) {
    const n = notify.notify({ category: "projects", urgency: "normal", owner: true, url: watchUrl(live), key: item.key, title: item.title, body: item.body });
    if (n && !n.deduped) { raised++; hour.push(Date.now()); }
  }
  raisedAt.set(live.id, hour);
  const rest = news.slice(each);
  if (rest.length) {
    const more = (moreAt.get(live.id) ?? []).filter((t) => Date.now() - t < HOUR_MS);
    if (more.length < MORE_PER_HOUR) {
      const last = rest.at(-1)!;
      const n = notify.notify({
        category: "projects", urgency: "normal", owner: true, url: watchUrl(live), key: `connected:more:${live.id}:${last.id}`, windowMs: 10 * 60_000,
        title: `${label} · +${rest.length} more update${rest.length === 1 ? "" : "s"}`, body: last.body,
      });
      if (n && !n.deduped) { raised++; more.push(Date.now()); }
      moreAt.set(live.id, more);
    }
  }

  // All updates: the routine lines too, one notice a few minutes apart at most. Never a ping's line (the ping itself
  // came above), a major one, a quiet one or this OS's own.
  if (nowMode === "all") {
    const routine = lines.filter((x) => !x.ping && x.kind !== "ping" && x.kind !== "major" && !x.quiet && !x.self && (!selfLabel || x.by !== selfLabel));
    if (routine.length) {
      const latest = routine[0];
      const n = notify.notify({
        category: "projects", urgency: "low", owner: true, url: watchUrl(live), key: `connected:routine:${live.id}`, windowMs: 5 * 60_000,
        title: `${label} · new activity`, body: routine.length > 1 ? `${latest.text} (and ${routine.length - 1} more)` : latest.text,
      });
      if (n && !n.deduped) raised++;
    }
  }
  return { checked: 1, raised };
}

async function lookAll(): Promise<Look> {
  if (!watching()) return NOTHING;
  let connections: Stored[];
  try { connections = readStore().connections.filter((c) => c.state !== "revoked"); } catch { return NOTHING; }
  const total: Look = { checked: 0, raised: 0 };
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, connections.length) }, async () => {
    while (next < connections.length) {
      const conn = connections[next++];
      try {
        const r = await lookAt(conn);
        total.checked += r.checked;
        total.raised += r.raised;
      } catch (error) { console.error("Connected projects: a look failed:", (error as Error)?.message ?? error); }
    }
  }));
  // connections that are gone leave nothing behind
  try {
    const ids = new Set(readStore().connections.map((c) => c.id));
    for (const id of Object.keys(readSeen())) if (!ids.has(id)) forget(id);
  } catch { /* the next look tidies it */ }
  return total;
}

/** One look at every connection: new pings and major drops (and, on All updates, new activity) raise notifications here.
 *  The minute's timer and Look now share one look: a second call while one runs gets that one's answer. */
let looking: Promise<Look> | null = null;
export function pollConnectedProjectsOnce(): Promise<Look> {
  looking ??= lookAll().finally(() => { looking = null; });
  return looking;
}
every("connected-projects-watch", "Connected project updates", POLL_MS, async () => {
  const r = await pollConnectedProjectsOnce();
  return r.checked ? `${r.checked} checked${r.raised ? `, ${r.raised} new` : ""}` : undefined;
}, { what: "Asks each connected project for new pings and major drops (and, on All updates, new activity) and raises them here", on: () => watching() && hasConnections() });
function hasConnections() {
  try { return readStore().connections.some((c) => c.state !== "revoked"); } catch { return false; }
}

// ── The owner's phone (server/app-line/pages/projects.ts) ──
// The phone line is the owner's own device, so it gets what the owner's routes give: the connections without their keys,
// the cleaned overview, and a shared file a part at a time. The key is read from the store here and sent only to the
// other OS's bridge, never to the phone and never into a log line.
/** Every connection, without its key. */
export const listConnections = (): Connection[] => readStore().connections.map(view);
/** One connection, without its key, or null when it isn't there. */
export const connectionOf = (id: string): Connection | null => {
  const conn = ID.test(id) ? readStore().connections.find((c) => c.id === id) : undefined;
  return conn ? view(conn) : null;
};
/** Connect with an OS connect code (only a code: an address and a bare key are the Connect window's). */
export const addConnection = (input: { code: string }, offer?: MessageOffer) => connect({ code: input.code }, offer);
/** Is this connection still there, with the same key it had (a disconnect, or a disconnect and connect again, ends
 *  whatever was reading through it)? */
const stillThere = (conn: Stored) => {
  try { return readStore().connections.some((c) => c.id === conn.id && c.key === conn.key && c.url === conn.url && c.state !== "revoked"); } catch { return false; }
};

/** Whether an address a connect code points at may be used over plain http: only one on this machine, the home network
 *  or a tailnet (a .local / .lan / .ts.net name, a private, Tailscale or loopback address, or a name that resolves only
 *  to those). A project key never crosses the internet in the clear. https is always fine. */
export async function plainHttpAllowed(origin: string): Promise<boolean> {
  const url = URL.parse(origin);
  if (!url) return false;
  if (url.protocol !== "http:") return true;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isLocalHostname(host)) return true;
  if (isIP(host)) return false;
  try {
    const found = await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, fail) => setTimeout(() => fail(new Error("slow")), 3_000).unref()),
    ]);
    return found.length > 0 && found.every((a) => ownNetworkIp(a.address));
  } catch { return false; }
}
export const removeConnection = (id: string) => disconnect(id);
export const connectedOverview = (id: string) => overview(find(id));

/** The most one part of a shared file may be. */
export const PART_MAX = 4 * 1024 * 1024;
const PART_MS = Math.max(TIMEOUT_MS, 30_000);
/** Up to `max` bytes of an answer, then the rest is left unread. `ended`: the answer had no more. */
async function readUpTo(res: Response, max: number) {
  const reader = res.body?.getReader();
  if (!reader) return { bytes: Buffer.alloc(0), ended: true };
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { bytes: Buffer.concat(chunks), ended: true };
      if (size + value.length > max) {
        chunks.push(value.subarray(0, max - size));
        size = max;
        await reader.cancel().catch(() => {});
        return { bytes: Buffer.concat(chunks), ended: false };
      }
      chunks.push(value);
      size += value.length;
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
}

/** A file version as the other OS names it (its ETag), or null when it sent none or one that isn't plainly written. */
const versionOf = (res: Response) => {
  const tag = res.headers.get("etag");
  return tag && tag.length <= 200 && /^(W\/)?"[\x21\x23-\x7e]*"$/.test(tag) ? tag : null;
};
/** Bytes that arrive as they were sent: no content-encoding, or "identity". */
const plainBytes = (res: Response) => {
  const coding = res.headers.get("content-encoding");
  return coding === null || coding.trim().toLowerCase() === "identity";
};

/** One part of a shared file on the other OS: `size` bytes from `from` (fewer at its end), how long the whole file is,
 *  and its version (`etag`, null when that OS sends none) so a reader taking it a part at a time can tell when the file
 *  changed under it. The same fence as every call there (fenced addresses, no redirect followed, a time limit) and the
 *  same plain-path check as the browser's look (no "..", no hidden, Chats, Finance or Private folder); a file over
 *  FILE_MAX is refused. A part starting at or past the end is empty. Only an answer for exactly the part asked for is
 *  taken: a 206 for exactly from…min(from + size, total) - 1 and no more bytes than that, a 416 only past the end, never
 *  a compressed one. The connection must still be there, with the same key, when the bytes are handed on. */
export async function readSharedPart(id: string, rel: string, from: number, size: number, signal?: AbortSignal): Promise<{ bytes: Buffer; total: number; etag: string | null }> {
  const conn = find(id), at = sharedPath(rel);
  if (!at) throw bad("That shared file couldn’t be found.", 404);
  if (!Number.isSafeInteger(from) || from < 0 || from >= FILE_MAX || !Number.isSafeInteger(size) || size <= 0 || size > PART_MAX)
    throw bad("Ask for a smaller part of this file.");
  const target = new URL(BRIDGE + "/files/" + encodeURIComponent(at.path), conn.url);
  if (target.origin !== conn.url) throw unreachable(conn);
  let remote: Response;
  try {
    remote = await fetch(target, {
      method: "GET", redirect: "manual", dispatcher: await fenced(conn.url, conn.publicOnly),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(PART_MS)]) : AbortSignal.timeout(PART_MS),
      headers: { authorization: `Bearer ${conn.key}`, accept: "*/*", "accept-encoding": "identity", "user-agent": UA, range: `bytes=${from}-${from + size - 1}` },
    } as RequestInit);
  } catch (error) {
    if (signal?.aborted) throw error;
    mark(conn.id, { state: "offline" });
    throw failure(conn, error);
  }
  const drop = () => remote.body?.cancel().catch(() => {});
  const garbage = async () => { await drop(); mark(conn.id, { state: "offline" }); return unreachable(conn); };
  const gone = async () => { await drop(); return ended(); };
  if (!stillThere(conn)) throw await gone();
  if (isRedirect(remote)) { await drop(); mark(conn.id, { state: "offline" }); throw redirected(conn); }
  if (remote.status === 401 || remote.status === 403 || remote.status === 410) { await drop(); mark(conn.id, { state: "revoked" }); throw ended(); }
  if (remote.status === 404) { await drop(); throw bad("That file isn’t shared anymore.", 404); }
  const tooBig = (total: number) => total > FILE_MAX ? bad("That file is too big to open here.", 413) : null;
  const etag = versionOf(remote);
  if (remote.status === 416) {
    // asked past the end: the whole file's length, and nothing more (a 416 for a part inside the file is garbage)
    const whole = /^bytes \*\/(\d{1,15})$/.exec(remote.headers.get("content-range") ?? "");
    if (!whole || from < Number(whole[1])) throw await garbage();
    await drop();
    const total = Number(whole[1]);
    if (tooBig(total)) throw tooBig(total);
    mark(conn.id, { state: "ok" });
    return { bytes: Buffer.alloc(0), total, etag };
  }
  if (!plainBytes(remote)) throw await garbage();
  let total: number, want: number, exact: boolean;
  if (remote.status === 206) {
    const part = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/.exec(remote.headers.get("content-range") ?? "");
    // only the part that was asked for, exactly as asked: from its start to min(from + size, total) - 1 (an answer for any
    // other part, a shorter or longer one, is garbage)
    if (!part || Number(part[1]) !== from || from >= Number(part[3]) || Number(part[2]) !== Math.min(from + size, Number(part[3])) - 1) throw await garbage();
    total = Number(part[3]);
    want = Number(part[2]) - from + 1;
    const length = remote.headers.get("content-length");
    if (length !== null && length.trim() !== String(want)) throw await garbage();
    exact = true;
  } else if (remote.status === 200 && from === 0) {
    // an OS that answers the whole file: its length, and only the first part is read
    const length = /^\d{1,15}$/.exec(remote.headers.get("content-length") ?? "")?.[0];
    if (!length) throw await garbage();
    total = Number(length);
    want = Math.max(0, Math.min(size, total));
    exact = want === total;
  } else {
    await drop();
    mark(conn.id, { state: "offline" });
    throw unreachable(conn, `${conn.host} sent the whole file where only a part was asked for. Open it in Projects on your OS instead.`);
  }
  if (tooBig(total)) { await drop(); throw tooBig(total); }
  let got: { bytes: Buffer; ended: boolean };
  // (one byte more than wanted is read where the answer should end there, to see that it does)
  try { got = await readUpTo(remote, exact ? want + 1 : want); } catch (error) {
    if (signal?.aborted) throw error;
    mark(conn.id, { state: "offline" });
    throw unreachable(conn);
  }
  // (a part cut short on the way, or one longer than it said, is never handed on as if it were the file)
  if (got.bytes.length !== want || (exact && !got.ended)) { mark(conn.id, { state: "offline" }); throw unreachable(conn); }
  // disconnected (or its key replaced) while the part was on its way: the bytes go nowhere
  if (!stillThere(conn)) throw ended();
  mark(conn.id, { state: "ok" });
  return { bytes: got.bytes, total, etag };
}

// ── A shared task from here ───────────────────────────────
const AS_OWNER = "None, typed in their own OS";
/** A connection as it was when a call set out: still there, on the same key? (Whatever its last state was: a project that
 *  couldn't be opened a moment ago can be back.) */
const sameKey = (conn: Stored) => {
  try { return readStore().connections.some((c) => c.id === conn.id && c.key === conn.key && c.url === conn.url); } catch { return false; }
};
/** What a write over there must still find (project-collab.ts `asExpected`); an older OS takes no notice of it. */
export type Expect = { updatedAt?: unknown; status?: unknown; assignee?: unknown; claim?: string | string[] };
/** Tell the project's owner this OS's owner would like to do a task. `expect`: the task as they saw it. */
export async function pokeRemote(id: string, item: string, v: Record<string, unknown> = {}, expect?: Expect): Promise<OwnPoke> {
  const conn = find(id), taskId = idOf(item);
  if (!taskId) throw bad("That item couldn’t be found.", 404);
  const message = typeof v.message === "string" ? scrubPing(v.message).slice(0, POKE_MESSAGE_MAX) : "";
  const saved = await tracked(conn, () => write(conn, "POST", `/tasks/${encodeURIComponent(taskId)}/poke`, { ...(message && { message }), ...(expect && { expect }), app: AS_OWNER }, "Couldn’t send the poke."));
  return poked(saved).poked ?? { at: now(), seen: false };
}
async function taskAt(conn: Stored, item: string) {
  const taskId = idOf(item), project = await read(conn, "/project");
  const remote = remoteProject(project, {}, {}, {}), found = remote.tasks.find((t) => t.id === taskId);
  if (!found) throw bad("That task isn’t on the shared project any more.", 404);
  const raw = (project.tasks as Record<string, unknown>[]).find((t) => idOf(t?.id) === taskId)!;
  return {
    task: found, project: remote.project.name, label: conn.label, owner: conn.ownerLabel || remote.access.owner,
    collaborator: remote.access.role === "collaborator", as: remote.access.label,
    /** The id this OS's own claim on it was made with. Undefined: that OS is an older one, which keeps none. */
    claim: remote.pokesSupported ? idOf(raw.claim) : undefined,
    /** The task as that OS has it, word for word, for a write that must land on this very one (`expect`). */
    expect: { updatedAt: raw.updatedAt, status: raw.status, assignee: raw.assignee ?? null } satisfies Expect,
  };
}
/** One task of a shared project as its owner's OS has it right now, and what this OS may do there. */
export async function remoteTask(id: string, item: string) {
  const conn = find(id), at = await tracked(conn, () => taskAt(conn, item));
  // disconnected while the answer was on its way: this OS has nothing to do with that task any more
  if (!sameKey(conn)) throw ended();
  return at;
}
/** Claim a shared task as this OS's own person there, with an id to know the claim by, if it's still as it was seen. */
export async function claimRemote(id: string, item: string, claim: string, expect: Expect) {
  const conn = find(id), taskId = idOf(item);
  if (!taskId) throw bad("That item couldn’t be found.", 404);
  await tracked(conn, () => write(conn, "PATCH", `/tasks/${encodeURIComponent(taskId)}`, { status: "claimed", claim, expect, app: AS_OWNER }, "Couldn’t save the task."));
}
/** Reopen a shared task when this OS's own claim, one of `claims`, is still the one on it. True = it's open again. */
async function letGo(conn: Stored, item: string, claims: string[]) {
  const { task, as, claim } = await taskAt(conn, item);
  if (task.status !== "claimed" || task.assignee !== as || (claim !== undefined && !(claim && claims.includes(claim)))) return false;
  await write(conn, "PATCH", `/tasks/${encodeURIComponent(task.id)}`, { status: "open", ...(claim && { expect: { claim } }), app: AS_OWNER }, "Couldn’t save the task.");
  return true;
}
export async function letGoRemote(id: string, item: string, claims: string[]) {
  const conn = find(id);
  return tracked(conn, () => letGo(conn, item, claims));
}

// ── The routes ────────────────────────────────────────────
type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = {
  on: (method: string, pattern: string, h: Handler) => void;
  json: (res: ServerResponse, status: number, data: unknown) => void;
  body: (req: IncomingMessage, max: number) => Promise<unknown>;
};

export function register({ on, json, body }: Kit, isOwner: (req: IncomingMessage) => boolean) {
  const base = "/os/api/connected-projects";
  const owned = (req: IncomingMessage) => {
    if (!isOwner(req)) throw bad("Only the owner can open connected projects here.", 403);
  };
  const input = (req: IncomingMessage) => body(req, 32_000).catch((error: unknown) => {
    if (error instanceof SyntaxError) throw bad("Send valid project details.");
    if (error instanceof Error && error.message === "body too large") throw bad("These project details are too large.", 413);
    throw error;
  });
  const reply = (res: ServerResponse, data: unknown) => {
    res.setHeader("referrer-policy", "no-referrer");
    json(res, 200, data);
  };

  on("GET", base, (req, res) => { owned(req); reply(res, { connections: readStore().connections.map(view) }); });
  on("POST", base, async (req, res) => { owned(req); reply(res, await connect(await input(req))); });
  on("DELETE", base + "/:id", (req, res, _u, [id]) => { owned(req); reply(res, disconnect(id)); });
  on("GET", base + "/:id/overview", async (req, res, _u, [id]) => { owned(req); reply(res, await overview(find(id))); });
  on("GET", base + "/:id/handoff", async (req, res, _u, [id]) => {
    owned(req);
    const conn = find(id);
    const data = await tracked(conn, () => read(conn, "/handoff"));
    const markdown = typeof data.markdown === "string" ? visibleText(data.markdown.slice(0, 400_000), true).trimEnd() : "";
    if (!markdown) throw unreachable(conn);
    const source = `Connected OS: ${conn.label} (${conn.host})`;
    reply(res, { markdown: [OUTSIDE_HEADER, quoteData(source + "\n\n" + markdown), OUTSIDE_END].join("\n\n") + "\n" });
  });
  on("GET", base + "/:id/checks/:check", async (req, res, _u, [id, check]) => {
    owned(req);
    const conn = find(id), checkId = idOf(check);
    if (!checkId) throw bad("That build checklist couldn’t be found.", 404);
    const data = await tracked(conn, () => read(conn, "/checks/" + encodeURIComponent(checkId), "That build checklist isn’t on the shared project anymore."));
    const detail = checkDetail(data);
    if (!detail) throw unreachable(conn);
    reply(res, detail);
  });
  on("GET", base + "/:id/file", async (req, res, url, [id]) => {
    owned(req);
    await proxyFile(req, res, find(id), url.searchParams.get("path") ?? "", url.searchParams.get("inline") === "1");
  });

  const change = (method: string, suffix: string, names: string[], fallback: string, shape: (row: Record<string, unknown>) => unknown) => {
    on(method, base + "/:id" + suffix, async (req, res, _u, [id, item]) => {
      owned(req);
      // a change from here is this OS's owner typing in their own OS: the other OS shows it so (as reported, since it can't check)
      const body = object(await input(req));
      const conn = find(id), sent = { ...fields(body, names), ...(body.notify !== undefined && { notify: notifyValue(body.notify) }), app: AS_OWNER };
      let path = suffix;
      if (item !== undefined) {
        const itemId = idOf(item);
        if (!itemId) throw bad("That item couldn’t be found.", 404);
        path = suffix.replace(/:[a-z]+$/, encodeURIComponent(itemId));
      }
      const saved = await tracked(conn, () => write(conn, method, path, sent, fallback));
      reply(res, shape(saved) ?? { ok: true });
    });
  };
  change("POST", "/links", ["title", "url", "kind", "note"], "Couldn’t pin the link.", link);
  change("POST", "/tasks", ["title", "note", "priority"], "Couldn’t add the task.", task);
  change("PATCH", "/tasks/:task", ["status", "note"], "Couldn’t save the task.", task);
  // a poke: "… wants to do this" on the owner's screen, and one notice there. Nothing runs on either OS.
  on("POST", base + "/:id/tasks/:task/poke", async (req, res, _u, [id, item]) => {
    owned(req);
    const v = object(await input(req));
    // (`updatedAt`: when the task on their screen last changed)
    reply(res, await pokeRemote(id, item, v, typeof v.updatedAt === "string" ? { updatedAt: v.updatedAt } : undefined));
  });
  change("POST", "/decisions", ["title", "rationale"], "Couldn’t log the decision.", decision);
  change("POST", "/comments", ["body", "targetType", "targetId", "itemId"], "Couldn’t post the comment.", comment);
  // a ping to the owner's OS: scrub secrets and reject credential-bearing links before forwarding over the bridge
  on("POST", base + "/:id/pings", async (req, res, _u, [id]) => {
    owned(req);
    const conn = find(id), v = object(await input(req));
    const message = typeof v.message === "string" ? scrubPing(v.message).slice(0, PING_MESSAGE_MAX) : "";
    if (!message) throw bad("Write a short update to send.");
    const url = v.url === undefined || v.url === null || v.url === "" ? undefined : pingUrl(v.url);
    const sent = {
      ...fields(v, ["targetType", "targetId"]), message, ...(url && { url }),
      ...(v.to !== undefined && { to: notifyValue(v.to) }), app: AS_OWNER,
    };
    const saved = await tracked(conn, () => write(conn, "POST", "/pings", sent, "Couldn’t send the update."));
    reply(res, ping(saved) ?? { ok: true });
  });
  // what this connection raises here: "default", "pings", "all" or "off"
  on("PUT", base + "/:id/notify", async (req, res, _u, [id]) => {
    owned(req);
    const conn = find(id), v = object(await input(req));
    reply(res, { notifyMode: notify.setProjectMode(watchKey(conn), v.mode) });
  });
  // look for new pings now (the watch does it every minute)
  on("POST", base + "/watch", async (req, res) => { owned(req); reply(res, await pollConnectedProjectsOnce()); });
}
/** `notify` / `to` as a change may carry it: a word, or a short list of ids or names. Checked again by the other OS. */
function notifyValue(value: unknown) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && value.length <= 200) return value;
  if (Array.isArray(value) && value.length <= 50 && value.every((x) => typeof x === "string" && x.length <= 200)) return value;
  throw bad("Choose who to tell.");
}
