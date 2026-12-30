// X — a draft queue, not a feed. The owner writes posts, replies and quotes here; the crew suggests them (Apollo and the
// others through the agent API, or "Suggest" with Codex / Claude / a Hermes agent reading the Digest, Ideas and what's in
// production); he reviews them in batches and "Open in X" hands the final wording to x.com's own composer, where he
// presses Post. Nothing posts by itself, and nothing here pretends to be his timeline: there is no X API connection
// (the owner chose manual-first on 2026-09-28), so bookmarks and following-list highlights are link-outs, not a fake feed.
import { randomUUID } from "node:crypto";
import { config } from "./config.ts";
import * as C from "./content.ts";
import * as U from "./unfurl.ts";
import * as digest from "./digest.ts";
import { ask, helperFor } from "./ai.ts";
import { parseJsonAnswer } from "./codex.ts";
import { ContentError } from "./content-files.ts";
import { normalizeUrl } from "./urls.ts";
import { X_LIMIT, xLength, xStatusId } from "../src/lib/x-text.ts";
import { aboutOwner, named, STOCK } from "./instance.ts";

const db = C.db;
db.exec(`
  create table if not exists x_drafts (
    id text primary key, kind text not null default 'post', body text not null default '', target_url text,
    source_url text, source_title text, why text not null default '', state text not null default 'draft',
    day text, author text not null, idea_id text, project_id text, posted_url text, posted_at text,
    created_at text not null, updated_at text not null);
  create index if not exists x_drafts_state on x_drafts(state);
`);

export const BODY_MAX = 4000;
export const KINDS = ["post", "reply", "quote"] as const;
// suggested: from the crew, waiting for the owner · draft: his own, in progress · approved: final wording, planned for a day
// posted: he posted it (optionally with the link) · dismissed: not this one (kept so the same idea isn't suggested again)
export const STATES = ["suggested", "draft", "approved", "posted", "dismissed"] as const;
type Row = Record<string, unknown>;
const now = () => new Date().toISOString();
const newId = () => randomUUID().replace(/-/g, "").slice(0, 12);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const bad = (m: string) => new ContentError(400, m);

export type XDraft = {
  id: string; kind: (typeof KINDS)[number]; body: string; targetUrl: string | null; sourceUrl: string | null; sourceTitle: string | null;
  why: string; state: (typeof STATES)[number]; day: string | null; author: string; ideaId: string | null; projectId: string | null;
  postedUrl: string | null; postedAt: string | null; createdAt: string; updatedAt: string; length: number;
};
const shape = (r: Row): XDraft => ({
  id: r.id as string, kind: r.kind as XDraft["kind"], body: r.body as string, targetUrl: (r.target_url as string) ?? null,
  sourceUrl: (r.source_url as string) ?? null, sourceTitle: (r.source_title as string) ?? null, why: r.why as string,
  state: r.state as XDraft["state"], day: (r.day as string) ?? null, author: r.author as string, ideaId: (r.idea_id as string) ?? null,
  projectId: (r.project_id as string) ?? null, postedUrl: (r.posted_url as string) ?? null, postedAt: (r.posted_at as string) ?? null,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
  length: xLength(r.kind === "quote" && r.target_url ? `${r.body}\n${r.target_url}` : (r.body as string)),
});
function get(id: string) {
  const r = db.prepare("select * from x_drafts where id = ?").get(id) as Row | undefined;
  if (!r) throw new ContentError(404, "draft not found");
  return shape(r);
}

const cleanUrl = (v: unknown) => {
  const s = str(v, 2000).trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) throw bad("links must start with http:// or https://");
  return normalizeUrl(s);
};
function cleanTarget(kind: string, v: unknown) {
  const u = cleanUrl(v);
  if ((kind === "reply" || kind === "quote") && !u) throw bad(`a ${kind} needs the link of the post it answers`);
  if (kind === "reply" && !xStatusId(u)) throw bad("that isn't a link to a post on X (x.com/<name>/status/<id>)");
  return u;
}

/** The drafts alone, in the queue's order. No link previews, so a read of these never starts a fetch (the phone page). */
export const drafts = (opts: { dismissed?: boolean } = {}) =>
  (db.prepare(`select * from x_drafts ${opts.dismissed ? "" : "where state != 'dismissed'"} order by coalesce(day, '9999'), created_at desc`).all() as Row[]).map(shape);

/** Everything in the queue (dismissed only on request), newest first within each state, plus link previews. */
export function list(opts: { dismissed?: boolean } = {}) {
  const rows = drafts(opts);
  const urls = [...new Set(rows.flatMap((r) => [r.targetUrl, r.sourceUrl]).filter((u): u is string => !!u))];
  const prev = U.previews(urls);
  const counts = Object.fromEntries(STATES.map((s) => [s, (db.prepare("select count(*) n from x_drafts where state = ?").get(s) as Row).n as number]));
  return { drafts: rows, previews: prev, counts, today: today() };
}

export function create(input: any, by = "bruce") {
  const kind = KINDS.includes(input?.kind) ? input.kind : "post";
  const body = str(input?.body, BODY_MAX);
  const target = cleanTarget(kind, input?.targetUrl);
  const source = cleanUrl(input?.sourceUrl);
  const day = typeof input?.day === "string" && DAY.test(input.day) ? input.day : null;
  // The owner's own writing starts as a draft; anything from the crew is a suggestion he has to look at
  const state = by === "bruce" ? (input?.state === "approved" ? "approved" : "draft") : "suggested";
  if (by !== "bruce" && !body.trim()) throw bad("a suggestion needs the wording");
  const id = newId(), t = now();
  db.prepare(`insert into x_drafts (id, kind, body, target_url, source_url, source_title, why, state, day, author, idea_id, project_id, created_at, updated_at)
    values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, kind, body, target, source, str(input?.sourceTitle, 300) || null, str(input?.why, 600), state, day, by,
    str(input?.ideaId, 40) || null, str(input?.projectId, 40) || null, t, t);
  for (const u of [target, source]) if (u) U.want(u);
  if (by !== "bruce") C.log(by, "x.suggest", null, `suggested an X ${kind}: “${body.slice(0, 80)}”`);
  return get(id);
}

export function update(id: string, input: any = {}, by = "bruce") {
  input = input && typeof input === "object" ? input : {};
  const d = get(id);
  const sets: string[] = [], vals: (string | null)[] = [];
  const set = (col: string, v: string | null) => { sets.push(`${col} = ?`); vals.push(v); };
  const kind = KINDS.includes(input?.kind) ? input.kind : d.kind;
  const body = typeof input.body === "string" ? str(input.body, BODY_MAX) : d.body;
  const targetUrl = "targetUrl" in input || kind !== d.kind ? cleanTarget(kind, "targetUrl" in input ? input.targetUrl : d.targetUrl) : d.targetUrl;
  if (kind !== d.kind) set("kind", kind);
  if (body !== d.body) set("body", body);
  if (targetUrl !== d.targetUrl) set("target_url", targetUrl);
  if ("sourceUrl" in input) set("source_url", cleanUrl(input.sourceUrl));
  if ("day" in input) set("day", typeof input.day === "string" && DAY.test(input.day) ? input.day : null);
  // Save a publication link alongside any explicit state. A link on its own still marks the post as posted.
  const hasPostedUrl = typeof input.postedUrl === "string";
  const state = STATES.includes(input.state) ? input.state : hasPostedUrl ? "posted" : d.state;
  if (hasPostedUrl) set("posted_url", cleanUrl(input.postedUrl));
  if (state !== d.state) {
    if (state === "approved" && !body.trim()) throw bad("write the post before approving it");
    set("state", state);
    // one a day: an approved post with no day takes the next day that doesn't have one yet
    if (state === "approved" && !d.day && !("day" in input)) set("day", freeDays(1, id)[0] ?? null);
  }
  if (state === "posted" && (state !== d.state || hasPostedUrl)) set("posted_at", now());
  if (!sets.length) return d;
  db.prepare(`update x_drafts set ${sets.join(", ")}, updated_at = ? where id = ?`).run(...vals, now(), id);
  const next = get(id);
  if (next.state !== d.state) C.log(by, `x.${next.state}`, null, `${next.state} an X ${next.kind}: “${next.body.slice(0, 80)}”`);
  if (next.targetUrl && next.targetUrl !== d.targetUrl) U.want(next.targetUrl);
  return next;
}

export function batch(input: any, by = "bruce") {
  const ids: string[] = Array.isArray(input?.ids) ? input.ids.map(String).slice(0, 200) : [];
  // from what each one has to be still: a suggestion kept as a draft, planned or posted meanwhile stays as it is
  const move = { approve: ["suggested", "approved"], dismiss: ["suggested", "dismissed"], restore: ["dismissed", "suggested"] }[String(input?.action)];
  if (!move) throw bad("action must be approve, dismiss or restore");
  const [from, state] = move;
  let n = 0;
  for (const id of ids) { try { if (get(id).state === from && update(id, { state }, by).state === state) n++; } catch {} }
  return { changed: n };
}

export function remove(id: string) {
  get(id);
  db.prepare("delete from x_drafts where id = ?").run(id);
  return { ok: true };
}

// ── One-a-day: the days from today that have nothing approved yet ──
export const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in the server's zone (Pacific on Mira)
function freeDays(n: number, except = "") {
  const taken = new Set((db.prepare("select day from x_drafts where day is not null and state in ('approved','posted','suggested') and id != ?").all(except) as Row[]).map((r) => r.day as string));
  const out: string[] = [];
  const d = new Date(`${today()}T12:00:00`);
  for (let i = 0; out.length < n && i < 60; i++, d.setDate(d.getDate() + 1)) {
    const day = d.toLocaleDateString("en-CA");
    if (!taken.has(day)) out.push(day);
  }
  return out;
}

// ── Suggest: Codex / Claude / a Hermes agent drafts posts from what the owner chose to share ──
const WRITER = named(`You draft X (Twitter) posts for Bruce${STOCK ? `, founder of Bruce Works (private AI command centers) and host of the
BRUCE WORKS YouTube channel. Voice: "Field Manual" — squared away, plain jobsite English, first person, outcome first,
after-action honesty (show what broke).` : ". Voice: plain English, first person, outcome first, honest about what broke."}
Never use: game-changer, revolutionary, 10x, effortless, magic, synergy, disrupt, "just". No emoji. No hashtags
unless one is genuinely useful (max 1). No thread numbering. Don't invent numbers, results, clients or quotes —
only use facts given below; when a post reacts to a source, say something specific about it.
Each post must fit in ${X_LIMIT} characters, counting any link as 23. Replies must be useful to the person replying to,
not self-promotion. Vary the shapes: a lesson, a build update, a take on a source, a question to the audience.
Return ONLY JSON: {"posts": [{"kind": "post" | "reply" | "quote", "body": "…", "target_url": "https://x.com/…/status/… or null",
"source_url": "the link it came from or null", "why": "one sentence: why this post, from which source"}]}
A reply or quote must have target_url set to an x.com post link that appears in the sources; otherwise use "post".`) + aboutOwner;

export async function suggest(input: any, by = "bruce") {
  const via = helperFor(input?.via);
  const count = Math.max(1, Math.min(Number(input?.count) || 3, 7));
  const use = { digest: input?.digest !== false, ideas: input?.ideas !== false, projects: input?.projects !== false };
  const focus = str(input?.focus, 1500).trim();
  const sources: string[] = [];
  if (use.digest) {
    const run = digest.runs(3).runs.find((r) => r.state === "ok");
    if (run) sources.push(`${config.content.digest.name.toUpperCase()} (${run.date}):\n` + run.items.slice(0, 12).map((i) => `- ${i.title}: ${i.summary.slice(0, 240)}${i.links[0] ? ` <${i.links[0].url}>` : ""}`).join("\n"));
  }
  if (use.ideas) {
    const items = C.ideas().filter((i) => i.url || i.note).slice(0, 25);
    const prev = U.previews(items.map((i) => i.url).filter(Boolean));
    if (items.length) sources.push(named("BRUCE'S SAVED IDEAS & SOURCES:\n") + items.map((i) => `- ${prev[i.url]?.title || i.title}${i.note ? ` — ${named("his note")}: ${i.note.slice(0, 160)}` : ""}${i.url ? ` <${i.url}>` : ""}${prev[i.url]?.kind === "x" && prev[i.url]?.description ? ` — post text: ${prev[i.url].description.slice(0, 200)}` : ""}`).join("\n"));
  }
  if (use.projects) {
    const ps = C.list().filter((p) => p.status !== "idea");
    if (ps.length) sources.push("WHAT'S IN PRODUCTION ON THE CHANNEL:\n" + ps.map((p) => `- ${p.code} “${p.title}” — status ${p.status}${p.nextAction ? `, next: ${p.nextAction}` : ""}${p.fields.publishedUrl ? `, published at ${p.fields.publishedUrl}` : ""}`).join("\n"));
  }
  const recent = (db.prepare("select body from x_drafts where state in ('posted','approved','dismissed') order by updated_at desc limit 15").all() as Row[]).map((r) => r.body as string);
  if (!sources.length && !focus) throw bad("pick at least one source (Digest, Ideas, production) or write a focus");
  const prompt = [
    focus ? `${named("BRUCE'S FOCUS (he wrote this):")} ${focus}\n` : "",
    ...sources,
    recent.length ? `\nALREADY WRITTEN OR TURNED DOWN (don't repeat these):\n${recent.map((b) => `- ${b.slice(0, 140)}`).join("\n")}` : "",
    `\nWrite ${count} post${count > 1 ? "s" : ""}.`,
  ].filter(Boolean).join("\n");
  const out = await ask(via, WRITER, prompt, { timeoutMs: 240_000, model: input?.model });
  const j = parseJsonAnswer(out.text);
  const got = (Array.isArray(j?.posts) ? j.posts : []) as any[];
  const who = `${out.via}${out.model && out.model !== out.via ? ` (${out.model})` : ""}`;
  const days = freeDays(count);
  const made: XDraft[] = [];
  for (const g of got.slice(0, count)) {
    const body = str(g?.body, 4000).trim();
    if (!body) continue;
    let kind = KINDS.includes(g?.kind) ? g.kind : "post";
    let target: string | null = null;
    try { target = kind === "post" ? null : cleanTarget(kind, g?.target_url); } catch { kind = "post"; target = null; }
    let source: string | null = null;
    try { source = cleanUrl(g?.source_url); } catch {}
    made.push(create({ kind, body, targetUrl: target, sourceUrl: source, why: str(g?.why, 400), day: days[made.length] ?? null }, out.via));
  }
  C.log(by, "x.suggest", null, `asked ${who} for ${count} X post${count > 1 ? "s" : ""} — got ${made.length}`);
  return { made: made.length, by: who, drafts: made, sent: { digest: use.digest, ideas: use.ideas, projects: use.projects, focus: !!focus } };
}

// ── Agents: suggest only. They see the queue (to avoid repeats) but can't approve, dismiss or post. ──
export const agentList = () => list().drafts.map((d) => ({ id: d.id, kind: d.kind, body: d.body, state: d.state, day: d.day, author: d.author, targetUrl: d.targetUrl }));
export const agentSuggest = (input: any, agent: string) =>
  create({ kind: input?.kind, body: input?.body, targetUrl: input?.targetUrl ?? input?.target_url, sourceUrl: input?.sourceUrl ?? input?.source_url, why: input?.why, day: input?.day }, agent);
