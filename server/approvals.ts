// Approvals: what an agent is waiting on the owner to OK, read from the owner-action-center plugin's store (Mira's
// ~/.hermes/owner_action_center_v2/routing.sqlite3; Otto's copy of the plugin points at the same one). The plugin asks on
// Discord at 0 s, texts at 300 s (routing.py tick) and the request dies at min(approvals.timeout, 600) s. Discord and
// iMessage answer through the plugin's Store.decide; the OS is a third surface, "os", that answers the same way:
// approvals-decide.py runs that code with Hermes' Python, handed the request_id + digest this server just read from the
// row (the browser only ever names the OA- id). The store itself is only ever opened read-only here.
// The owner-only: cookie routes outside /os/api/agent/*, and a request carrying any Authorization header is refused.
//
// Beside those, what an agent stops on in a chat (on this OS or on the phone line) is listed and answered here the same
// way, plugin or not: server/chat-approvals.ts holds it, under a CH- id. Those come from any agent, not only the one above.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config, expand, HERMES_HOME, profileName, ROOT } from "./config.ts";
import { redact } from "./redact.ts";
import { every } from "./timers.ts";
import * as features from "./features.ts";
import { childEnv } from "./child-env.ts";
import * as chatApprovals from "./chat-approvals.ts";

const PLUGIN = "owner-action-center";
const ID = /^OA-[A-F0-9]{24}$/; // routing.py: 'OA-' + secrets.token_hex(12).upper()
const TEXT_AFTER = 300; // routing.py Live.tick: ('imessage', 300)
const HISTORY = 50, LIVE_TTL = 12_000;
const HELPER = join(ROOT, "server", "approvals-decide.py");
const fail = (code: number, message: string, extra?: Record<string, unknown>) => Object.assign(new Error(message), { code, extra });

// ── where things are ─────────────────────────────────────
const profile = config.approvals.profile;
const home = profile === "default" ? HERMES_HOME : join(HERMES_HOME, "profiles", profile);
const nameOf = profileName;
const AGENT = nameOf(profile);

// Just enough YAML for a few keys of config.yaml: dotted paths → scalars, and "- item" / [a, b] lists.
export function yamlLite(text: string) {
  const vals = new Map<string, string>(), lists = new Map<string, string[]>();
  const unq = (v: string) => v.replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2");
  const stack: { indent: number; key: string }[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    const item = line.match(/^\s*-\s+(.*)$/);
    if (item) {
      while (stack.length && stack.at(-1)!.indent > indent) stack.pop();
      const path = stack.map((s) => s.key).join(".");
      lists.set(path, [...(lists.get(path) ?? []), unq(item[1])]);
      continue;
    }
    const m = line.match(/^\s*([A-Za-z_][\w-]*):(?:\s+(.*))?$/);
    if (!m) continue;
    while (stack.length && stack.at(-1)!.indent >= indent) stack.pop();
    stack.push({ indent, key: m[1] });
    const path = stack.map((s) => s.key).join("."), v = m[2]?.trim() ?? "";
    if (/^\[.*\]$/.test(v)) lists.set(path, v.slice(1, -1).split(",").map(unq).filter(Boolean));
    else if (v && !/^[|>]/.test(v)) vals.set(path, unq(v));
  }
  return { vals, lists };
}

// read again only when the file changes (every list() and decide() asks)
let cfgSeen: { key: string; y: ReturnType<typeof yamlLite> | null } = { key: "", y: null };
function hermesConfig() {
  const file = join(home, "config.yaml");
  try {
    const s = statSync(file), key = `${s.mtimeMs}:${s.size}`;
    if (key !== cfgSeen.key) cfgSeen = { key, y: yamlLite(readFileSync(file, "utf8")) };
    return cfgSeen.y;
  } catch { cfgSeen = { key: "", y: null }; return null; }
}

// the same defaults the plugin uses (bridge.py settings_from_config), unless the OS config says otherwise
function paths(y = hermesConfig()) {
  const set = y?.vals.get("owner_action_center.store");
  const store = config.approvals.store || (set ? expand(set.startsWith("/") || set.startsWith("~/") ? set : join(home, set)) : join(home, "owner_action_center_v2"));
  return {
    store, file: join(store, "routing.sqlite3"),
    plugin: config.approvals.plugin || join(home, "plugins", PLUGIN),
    python: config.approvals.python || join(HERMES_HOME, "hermes-agent", "venv", "bin", "python"),
  };
}

// Are approvals actually on for this agent? Hermes only routes a risky command here when approvals are on (mode not off),
// the transport is this plugin, and the plugin is enabled for the profile.
export function status() {
  const y = hermesConfig();
  const p = paths(y);
  const mode = (y?.vals.get("approvals.mode") ?? "").toLowerCase();
  const timeout = Number(y?.vals.get("approvals.timeout")) || null;
  const transport = y?.vals.get("security.approval.transport") ?? "";
  const enabled = !!y?.lists.get("plugins.enabled")?.includes(PLUGIN) && !y?.lists.get("plugins.disabled")?.includes(PLUGIN);
  const off = ["off", "false", "no"].includes(mode);
  const ttl = timeout ? Math.min(timeout, 600) : null;
  const state = !y ? "unknown" : off ? "off" : transport === PLUGIN && enabled ? "on" : "elsewhere";
  const mins = (s: number) => `${Math.round(s / 6) / 10} min`.replace(".0 ", " ");
  const message = state === "unknown" ? `The OS can't read ${AGENT}'s settings, so it can't say whether ${AGENT} stops to ask you first. What an agent stops to ask in a chat still shows up here.`
    : state === "off" ? `Approvals are off for ${AGENT}, so ${AGENT} never stops to ask you first. Any other agent that stops to ask shows up here.`
    : state === "elsewhere" ? `What an agent stops to ask in a chat, here or on your phone, shows up here. One ${AGENT} asks on Discord or in a terminal is answered there.`
    : ttl && ttl > TEXT_AFTER ? `On: ${AGENT} asks on Discord first, texts you at 5 min, and anything unanswered is denied at ${mins(ttl)}.`
    : `On: ${AGENT} asks on Discord first, and anything unanswered is denied at ${ttl ? mins(ttl) : "the timeout"}, before a text would go out.`;
  return { state, on: state === "on", agent: AGENT, profile, mode: mode || null, timeout, transport: transport || null, pluginEnabled: enabled, message, store: { dir: p.store, exists: existsSync(p.file) } };
}

// ── reading the store ────────────────────────────────────
type Row = {
  id: string; request_id: string; digest: string; created: number; expires: number; status: string; primary_text: string; details: string;
  discord: string | null; imessage: string | null; resolver: string | null; consumed: number | null; imessage_mode: string | null;
};
type Answer = { surface: string; choice: string; at: number };

function read<T>(fn: (db: DatabaseSync) => T): T | null {
  const { file } = paths();
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try { db.exec("pragma busy_timeout = 3000"); return fn(db); } finally { db.close(); }
}
const COLS = "id, request_id, digest, created, expires, status, primary_text, details, discord, imessage, resolver, consumed";
// imessage_mode only exists once Otto's copy of the plugin has opened the store
const cols = (db: DatabaseSync) => {
  const have = new Set((db.prepare("select name from pragma_table_info('routing_requests')").all() as { name: string }[]).map((r) => r.name));
  return `${COLS}, ${have.has("imessage_mode") ? "imessage_mode" : "null as imessage_mode"}`;
};
function answers(db: DatabaseSync, ids: string[]) {
  const out = new Map<string, Answer>();
  if (!ids.length) return out;
  const rows = db.prepare(`select approval_id, surface, choice, at from routing_events where choice in ('once', 'deny') and approval_id in (${ids.map(() => "?").join(",")}) order by at`).all(...ids) as { approval_id: string; surface: string; choice: string; at: number }[];
  for (const r of rows) if (!out.has(r.approval_id)) out.set(r.approval_id, r);
  return out;
}
function rowById(id: string) {
  return read((db) => {
    const r = db.prepare(`select ${cols(db)} from routing_requests where id = ?`).get(id) as Row | undefined;
    return r ? { row: r, answer: answers(db, [id]).get(id) ?? null } : null;
  });
}

// ── what the browser gets ────────────────────────────────
// The preview text is host-redacted by the plugin (summary.py); it passes redact() here as well. Two layouts exist:
// the plugin's own (Action / Impact / Why this paused / an indented exact command) and the older one Otto's copy
// writes (first line, "Choose Mira's /approve…", details with Technical command / Rationale). Anything not found stays
// in `preview`, the text minus the lines that tell you how to answer on Discord or by text.
const HOWTO = /^(Approve once:|Deny:|iMessage:|Choose [\w.-]{1,40}'s |ID: OA-|Specific request:|Full sanitized command:|Expires \d)/;
const field = (t: string, label: string) => t.match(new RegExp(`^${label}:[ \\t]*(.+)$`, "m"))?.[1].trim() ?? "";
function commandBlock(t: string) {
  const lines = t.split("\n"), i = lines.findIndex((l) => /^Exact command \(secrets redacted\):\s*$/.test(l));
  if (i < 0) return "";
  const rest = lines.slice(i + 1);
  if (rest[0]?.trim() === "```") { const end = rest.findIndex((l, j) => j > 0 && l.trim() === "```"); return rest.slice(1, end < 0 ? undefined : end).join("\n"); }
  const out: string[] = [];
  for (const l of rest) { if (!l.startsWith("    ")) break; out.push(l.slice(4)); }
  return out.join("\n").replace(/\n+$/, "");
}
const humanAction = (preview: string, details: string) => field(preview, "Action") || field(details, "Requested operations");
const label = (title: string) => title ? title.charAt(0).toUpperCase() + title.slice(1) : "Run a command";

/** Phone history only uses explicitly labeled descriptions. An older preview can start with the command itself. */
export const historyTitle = (item: { preview: string; details: string }) =>
  label(humanAction(item.preview, item.details).replace(/\.$/, ""));

export function describe(primary: string, details: string) {
  const p = redact(primary), d = redact(details);
  const first = p.split("\n").find((l) => l.trim() && l.trim() !== "Approval requested")?.trim() ?? "";
  const title = (field(p, "Action") || first || field(d, "Requested operations")).replace(/\.$/, "");
  return {
    title: label(title),
    impact: field(p, "Impact") || field(d, "Impact"),
    why: field(p, "Why this paused") || field(d, "Why this paused") || field(d, "Rationale"),
    command: commandBlock(d) || field(d, "Technical command") || commandBlock(p),
    truncated: p.includes("[preview truncated]"),
    preview: p.split("\n").filter((l) => !HOWTO.test(l)).join("\n").trim(),
    details: d.trim(),
  };
}

export type Outcome = "waiting" | "approved" | "denied" | "expired" | "gone" | "closed";
const surfaceOf = (s: string | null | undefined) => (!s ? null : s === "os" || s === "discord" ? s : s.startsWith("imessage") ? "imessage" : "other");
// a send column: NULL (not yet), "attempted", "sent" / "sent:<discord message id>", "skipped_…", "failed_…", "uncertain_…"
const sendState = (v: string | null) => (!v ? null : v === "attempted" ? "sending" : v.startsWith("sent") ? "sent" : v.startsWith("skipped") ? "skipped" : "failed");
const sendNote = (v: string | null) => (v && !v.startsWith("sent") && v !== "attempted" ? v.replace(/[^\w:-]/g, "").slice(0, 60) : null);
const live = new Map<string, { v: boolean; at: number }>();

function outcomeOf(r: Row, now: number): Outcome {
  if (r.status === "pending") return now >= r.expires * 1000 ? "expired" : live.get(r.id)?.v === false ? "gone" : "waiting";
  if (r.status === "approved" || r.status === "consumed_approved") return "approved";
  if (r.status === "denied" || r.status === "consumed_denied") return "denied";
  if (r.status === "expired") return "expired";
  if (r.status === "orphaned") return "gone";
  return "closed"; // cancelled: the agent stopped waiting (timed out, or its turn ended) before anyone answered
}

export function item(r: Row, answer: Answer | null, now = Date.now()) {
  const created = Math.round(r.created * 1000), expires = Math.round(r.expires * 1000);
  // Otto's copy of the plugin (0.2.0) stamps imessage_mode on every request; Mira's (0.3.0) never does
  const agentId = r.imessage_mode ? "otto" : profile;
  const where = surfaceOf(r.resolver) ?? surfaceOf(answer?.surface);
  return {
    id: r.id, agent: nameOf(agentId), agentId: agentId === "default" ? "mira" : agentId,
    created, expires, imessageAt: created + TEXT_AFTER * 1000 < expires ? created + TEXT_AFTER * 1000 : null,
    discord: sendState(r.discord), discordNote: sendNote(r.discord), imessage: sendState(r.imessage), imessageNote: sendNote(r.imessage),
    status: r.status, outcome: outcomeOf(r, now), where, answeredAt: answer ? Math.round(answer.at * 1000) : null,
    pickedUp: r.consumed ? Math.round(r.consumed * 1000) : null, live: live.get(r.id)?.v ?? null,
    chat: null as { profile: string; session: string | null; request: string } | null, lasts: null as chatApprovals.Held["lasts"],
    ...describe(r.primary_text, r.details),
  };
}
export type Item = ReturnType<typeof item>;

/** A question from a chat (server/chat-approvals.ts), as one of these. Its step is written out the way the plugin writes
 *  one (an indented block that ends with the text), so Today's rule for showing all of it reads both the same. */
function chatItem(held: chatApprovals.Held): Item {
  const block = `Exact command (secrets redacted):\n${held.command.split("\n").map((line) => `    ${line}`).join("\n")}`;
  return {
    id: held.id, agent: nameOf(held.profile), agentId: held.profile === "default" ? config.instance.agentId : held.profile, created: held.at, expires: held.expires, imessageAt: null,
    discord: null, discordNote: null, imessage: null, imessageNote: null, status: held.outcome === "waiting" ? "pending" : held.outcome, outcome: held.outcome,
    where: held.answeredAt ? "os" : null, answeredAt: held.answeredAt, pickedUp: held.answeredAt, live: held.outcome === "waiting" ? true : null,
    chat: { profile: held.profile, session: held.session, request: held.request }, lasts: held.lasts,
    title: held.title, impact: "", why: held.why, command: held.command, truncated: !held.whole, preview: "", details: held.command ? block : "",
  };
}
/** Is the owner's answer to this one taken here, without the plugin? */
export const fromChat = (a: Item) => a.chat !== null;

export function list() {
  const now = Date.now(), st = status(), chat = chatApprovals.list(), asked = chat.waiting.map(chatItem), past = chat.past.map(chatItem);
  const out = (pending: Item[], history: Item[], error: string | null) => ({ now, status: st, error,
    pending: [...pending, ...asked].sort((a, b) => a.expires - b.expires),
    history: [...history, ...past].sort((a, b) => b.created - a.created).slice(0, HISTORY) });
  let got;
  try {
    got = read((db) => {
      const c = cols(db);
      const pending = db.prepare(`select ${c} from routing_requests where status = 'pending' order by created`).all() as Row[];
      const rest = db.prepare(`select ${c} from routing_requests where status != 'pending' order by created desc limit ${HISTORY}`).all() as Row[];
      return { pending, rest, answers: answers(db, [...pending, ...rest].map((r) => r.id)) };
    });
  } catch (e: any) { return out([], [], `Couldn't read the approval store: ${e?.message ?? e}`); }
  if (!got) return out([], [], null);
  const waiting = got.pending.filter((r) => now < r.expires * 1000);
  probe(waiting.map((r) => r.id));
  const all = [...got.pending, ...got.rest].map((r) => item(r, got.answers.get(r.id) ?? null, now));
  return out(all.filter((i) => i.outcome === "waiting"), all.filter((i) => i.outcome !== "waiting"), null);
}

// ── running the plugin's code ────────────────────────────
// Hermes' Python gets only PATH/HOME/LANG: never this server's env (the OS token, Hermes keys, agent keys).
function helper(req: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
  const p = paths();
  return new Promise((resolve, reject) => {
    const child = spawn(p.python, ["-I", "-B", HELPER], { env: childEnv({ bare: true, extra: { HOME: homedir() } }), stdio: ["pipe", "pipe", "pipe"], timeout: 20_000, signal });
    let out = "", err = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (err += b));
    child.on("error", (e: any) => reject(fail(503, e.code === "ENOENT" ? `Can't find Hermes' Python at ${p.python}.` : `Couldn't start Hermes' Python: ${e.message}`)));
    child.on("close", (code) => {
      try { const v = JSON.parse(out.trim().split("\n").at(-1) ?? ""); if (v && typeof v === "object") return resolve(v); } catch {}
      const last = redact(err.trim().split("\n").at(-1) ?? "").slice(0, 300);
      reject(fail(502, `The plugin's decide didn't answer (exit ${code})${last ? `: ${last}` : ""}.`));
    });
    child.stdin.end(JSON.stringify({ plugin: p.plugin, store: p.store, ...req }));
  });
}

// which waiting requests still have their agent holding the lock (the plugin's Store.alive); cached. A read never waits
// for it; the watch below does, so a request whose agent is already gone never counts as new.
let probing: Promise<void> | null = null;
function probe(ids: string[]) {
  const stale = ids.filter((id) => Date.now() - (live.get(id)?.at ?? 0) > LIVE_TTL);
  if (!stale.length || probing) return probing;
  for (const [id, v] of live) if (Date.now() - v.at > 3_600_000) live.delete(id);
  return (probing = helper({ op: "alive", ids: stale })
    .then((r) => { if (r?.alive) for (const [id, v] of Object.entries(r.alive)) live.set(id, { v: !!v, at: Date.now() }); })
    .catch(() => {})
    .finally(() => { probing = null; }));
}

const WHERE: Record<string, string> = { discord: "on Discord", imessage: "by iMessage", os: "in the OS", other: "elsewhere" };
// Why an answer didn't land, in words, from the row as it is now (and the plugin's reason, when it ran)
export function explain(reason: string, i: Item) {
  const w = i.where ? WHERE[i.where] : "";
  if (reason === "already_resolved" || reason === "resolved" || reason === "answered") {
    if (i.outcome === "approved") return `Already approved ${w}`.trim() + ".";
    if (i.outcome === "denied") return `Already denied ${w}`.trim() + ".";
    if (i.outcome === "expired") return `It expired before anyone answered, so ${i.agent} was told no.`;
    if (i.outcome === "gone") return `${i.agent} stopped waiting for this one, so there's nothing to answer.`;
    if (i.outcome === "closed") return i.where ? `Answered ${w}, but ${i.agent} had already moved on.` : `${i.agent} closed this request without an answer.`;
  }
  if (reason === "expired") return `Too late: it expired before your answer landed, so ${i.agent} was told no.`;
  if (reason === "orphaned") return `${i.agent} stopped waiting for this one, so there's nothing to answer.`;
  if (reason === "replay") return "That answer was already counted. Reload and look again.";
  if (reason === "unknown_or_binding_mismatch") return "This request changed while you were looking. Reload and look again.";
  return `The plugin didn't take that answer (${reason}).`;
}

export async function decide(id: string, choice: unknown, signal?: AbortSignal) {
  if (!ID.test(id) && !chatApprovals.isId(id)) throw fail(400, "That isn't an approval id.");
  if (choice !== "once" && choice !== "deny") throw fail(400, 'Answer "once" (approve this one time) or "deny".');
  if (chatApprovals.isId(id)) {
    try {
      const done = chatItem(await chatApprovals.decide(id, choice, signal));
      return { ok: true, choice, outcome: done.outcome, message: choice === "once" ? "Allowed once" : "Told no", item: done };
    } catch (error) {
      const held = chatApprovals.find(id), e = error as { code?: unknown; plain?: unknown; message: string };
      if (e.plain === true && typeof e.code === "number") throw fail(e.code, e.message, held ? { item: chatItem(held) } : undefined);
      console.error("approvals: an answer didn't reach the agent:", e.message);
      throw fail(502, "Your answer didn't reach the agent. Try again.", held ? { item: chatItem(held) } : undefined);
    }
  }
  const p = paths();
  if (!existsSync(p.file)) throw fail(404, "There's no approval store on this host.");
  const got = rowById(id);
  if (!got) throw fail(404, "No approval with that id.");
  const before = item(got.row, got.answer);
  // Already answered or out of time: say so without touching the store
  if (got.row.status !== "pending") throw fail(409, explain("already_resolved", before), { reason: "already_resolved", item: before });
  if (Date.now() >= got.row.expires * 1000) throw fail(409, explain("expired", before), { reason: "expired", item: before });
  const r = await helper({ op: "decide", id, request_id: got.row.request_id, digest: got.row.digest, choice, event: randomUUID() }, signal);
  if (r.reason === "no_plugin") throw fail(503, `The ${PLUGIN} plugin isn't at ${p.plugin}.`);
  if (r.reason === "no_store") throw fail(404, "There's no approval store on this host.");
  const fresh = rowById(id);
  const after = fresh ? item(fresh.row, fresh.answer) : before;
  if (r.ok) return { ok: true, choice, outcome: after.outcome, message: choice === "once" ? "Approved in the OS" : "Denied in the OS", item: after };
  throw fail(409, explain(String(r.reason ?? "unknown"), after), { reason: r.reason, item: after });
}

// ── new requests, for whoever wants to know right away ───
const listeners = new Set<(a: Item) => void>();
/** Hook for server/notify.ts: called once per request that turns up waiting (in time, agent still there) while this server
 * runs (one from a chat at once), including any already waiting when it starts. Returns an unsubscribe. Checked every 5 s; nothing is sent from here. */
export function onNewPending(fn: (a: Item) => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
chatApprovals.onAsked((held) => { if (!features.on("approvals")) return; const a = chatItem(held); for (const fn of listeners) { try { fn(a); } catch (e: any) { console.error("approvals: onNewPending listener:", e?.message ?? e); } } });
const seen = new Set<string>();
let sig = "", waitingIds: string[] = [];
// (while Approvals is switched off nothing watches the store)
export const watch = every("approvals", "Approvals watch", 5_000, async () => {
  const { file } = paths();
  let s: ReturnType<typeof statSync>;
  try { s = statSync(file); } catch { return "no approval store on this host"; }
  const key = `${s.mtimeMs}:${s.size}`;
  if (key === sig && !waitingIds.length) return "nothing waiting";
  sig = key;
  const mine = () => list().pending.filter((i) => !fromChat(i)); // (one from a chat was told the moment it was asked)
  let pending = mine();
  const fresh = pending.filter((i) => !seen.has(i.id));
  if (fresh.some((i) => i.live === null)) { await probe(fresh.map((i) => i.id)); pending = mine(); }
  waitingIds = pending.map((i) => i.id);
  for (const i of pending) {
    if (seen.has(i.id)) continue;
    seen.add(i.id);
    for (const fn of listeners) { try { fn(i); } catch (e: any) { console.error("approvals: onNewPending listener:", e?.message ?? e); } }
  }
  return `${pending.length} waiting`;
}, { first: 1_000, what: "Looks for new requests in the owner-action-center store (read-only) so Command and Crew show them", on: () => features.on("approvals") });
