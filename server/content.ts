// Content workspace — video projects from idea to published, in data/content.sqlite.
//   projects      one row per video (status, next action, blocker, folder link, brief/package fields)
//   comments      notes pinned to a passage of the script (text-quote anchors, src/lib/anchor.ts)
//   assets/links  one row per real file (in a project folder or the Library), linked to projects/comments/needs
//                 as often as needed — never copied per use
//   needs         what the video still needs: real tasks with an owner, a status and an asset
//   ideas         saved sources (links, notes) that can become projects
//   shares        read-only editor links (token stored hashed, expiry, revocation, access count)
//   drafts        script drafts proposed by agents; the owner accepts or dismisses them
//   uploads       resumable chunked uploads into project folders
//   audit         who did what, for "What changed" (the owner and every agent write through here)
// The script itself is the file 01-script/script.md in the project folder (server/content-files.ts).
// Replaces the old data/content.json episode list, which is migrated once and backed up.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { crc32 } from "node:zlib";
import { config, DATA } from "./config.ts";
import * as F from "./content-files.ts";
import { ContentError } from "./content-files.ts";
import { sameFile } from "./file-mark.ts";
import * as library from "./library.ts";
import { makeAnchor, resolveAnchor, type Anchor, type AnchorState } from "../src/lib/anchor.ts";
import { videoHasWords } from "../src/lib/content-work.ts";
import { instagramPost, normalizeUrl, sameLink, youtubeId } from "./urls.ts";
import { clipOrder, ROLLS, shelfOf, type Roll, type Take, type TakeState } from "../src/lib/ideas.ts";

export const STATUSES = [
  { id: "idea", label: "Idea" },
  { id: "research", label: "Research" },
  { id: "script", label: "Script" },
  { id: "ready-to-record", label: "Ready to record" },
  { id: "media-ingest", label: "Media ingest" },
  { id: "rough-cut", label: "Rough cut" },
  { id: "review", label: "Review" },
  { id: "ready-to-publish", label: "Ready to publish" },
  { id: "published", label: "Published" },
] as const;
const STATUS_IDS = new Set<string>(STATUSES.map((s) => s.id));

export const NEED_KINDS = [
  { id: "a-roll", label: "A-roll" }, { id: "b-roll", label: "B-roll" }, { id: "screen", label: "Screen recording" },
  { id: "screenshot", label: "Screenshot" }, { id: "cutout", label: "Cutout" }, { id: "slides", label: "Slides" },
  { id: "graphic", label: "Generated graphic" }, { id: "music", label: "Music / licensing" }, { id: "captions", label: "Captions" },
  { id: "thumbnail", label: "Thumbnail" }, { id: "voiceover", label: "Voiceover" }, { id: "other", label: "Other" },
] as const;
const NEED_KIND_IDS = new Set<string>(NEED_KINDS.map((k) => k.id));
export const NEED_STATUSES = ["todo", "doing", "done", "dropped"] as const;
export const OWNERS: readonly string[] = config.instance.stock
  ? ["bruce", "mira", "apollo", "jade", "otto", "vulcan", "editor"]
  : ["bruce", ...new Set(config.hermes.profiles.map((p) => (p.id === "default" ? config.instance.agentId : p.id)).filter((id) => id && id !== "bruce" && id !== "editor")), "editor"];

const FILE = join(DATA, "content.sqlite");
export const db = new DatabaseSync(FILE);
db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000; pragma foreign_keys = on;");
db.exec(`
  create table if not exists meta (k text primary key, v text);
  create table if not exists projects (
    id text primary key, platform text not null default 'youtube', code text not null, title text not null,
    status text not null default 'idea', next_action text not null default '', blocker text not null default '',
    waiting_on text not null default '', root_id text, folder text, fields text not null default '{}',
    created_at text not null, updated_at text not null, archived_at text);
  create table if not exists comments (
    id text primary key, project_id text not null references projects(id),
    quote text not null, prefix text not null, suffix text not null, pos_start integer not null, pos_end integer not null,
    orig_quote text not null, anchor_state text not null default 'ok', body text not null,
    status text not null default 'open', author text not null, created_at text not null, updated_at text not null);
  create index if not exists comments_project on comments(project_id);
  create table if not exists assets (
    id text primary key, root_id text not null, rel text not null, name text not null, kind text not null,
    size integer, sha256 text, tags text not null default '[]', note text not null default '',
    added_by text not null, created_at text not null, unique (root_id, rel));
  create index if not exists assets_sha on assets(sha256);
  create table if not exists links (
    asset_id text not null references assets(id), target_type text not null, target_id text not null,
    project_id text not null, by text not null, created_at text not null, primary key (asset_id, target_type, target_id));
  create index if not exists links_project on links(project_id);
  create table if not exists needs (
    id text primary key, project_id text not null references projects(id), kind text not null, label text not null,
    owner text not null default 'bruce', status text not null default 'todo', comment_id text, asset_id text,
    suggested_by text, created_at text not null, updated_at text not null);
  create table if not exists ideas (
    id text primary key, kind text not null default 'link', url text not null default '', title text not null,
    note text not null default '', tags text not null default '[]', source text not null default 'manual',
    created_by text not null, project_id text, created_at text not null, updated_at text not null, archived_at text);
  create table if not exists shares (
    id text primary key, token_hash text not null unique, project_id text not null references projects(id),
    asset_ids text not null default '[]', include_comments integer not null default 1, note text not null default '',
    created_by text not null, created_at text not null, expires_at text not null, revoked_at text,
    last_access_at text, access_count integer not null default 0);
  create table if not exists drafts (
    id text primary key, project_id text not null references projects(id), author text not null, body text not null,
    note text not null default '', state text not null default 'proposed', created_at text not null, decided_at text);
  create table if not exists uploads (
    id text primary key, project_id text not null references projects(id), root_id text not null, dir text not null,
    name text not null, size integer not null, received integer not null default 0, part text not null,
    state text not null default 'open', asset_id text, final_rel text, sha256 text, deduped integer not null default 0,
    error text, by text not null, created_at text not null, updated_at text not null);
  create table if not exists script_revisions (
    id integer primary key autoincrement, project_id text not null, sha256 text not null, text text not null,
    author text not null, reason text not null, at text not null);
  create table if not exists audit (
    id integer primary key autoincrement, at text not null, actor text not null, action text not null,
    project_id text, detail text not null default '');
  create index if not exists audit_at on audit(at);
`);
// Ideas grew a watch-later queue (queue, watched/opened, and a suggested priority/speed with the reason and who ranked it)
for (const [col, type] of [["queue", "integer not null default 0"], ["watched_at", "text"], ["opened_at", "text"], ["priority", "text"], ["speed", "text"],
  ["reason", "text"], ["rank_n", "integer"], ["ranked_at", "text"], ["ranked_by", "text"], ["pinned", "integer not null default 0"],
  // a clip to film (Content → Film): its pictures (Library paths), the takes sent up, the video it's for and as what, and
  // why it has to be filmed again. (`project_id` is something else: the video an idea became.)
  ["pictures", "text"], ["takes", "text"], ["video_id", "text"], ["roll", "text"], ["again", "text"],
  // when it was (last) put on Watch Later, when it was skipped, and what the crew took from it (server/watch-for-me.ts)
  ["queued_at", "text"], ["skipped_at", "text"], ["takeaway", "text"], ["takeaway_state", "text"], ["takeaway_error", "text"], ["takeaway_at", "text"]]) {
  if (!(db.prepare("select 1 from pragma_table_info('ideas') where name = ?").get(col))) db.exec(`alter table ideas add column ${col} ${type}`);
}
// CRC-32 per file, cached with the size+mtime it was measured at (ZIP handoffs need it before streaming)
for (const [col, type] of [["crc32", "integer"], ["crc_key", "text"]]) {
  if (!(db.prepare("select 1 from pragma_table_info('assets') where name = ?").get(col))) db.exec(`alter table assets add column ${col} ${type}`);
}

const now = () => new Date().toISOString();
const newId = () => randomUUID().replace(/-/g, "").slice(0, 12);
const J = <T,>(s: string | null | undefined, fallback: T): T => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };
const str = (v: unknown, max = 20_000) => (typeof v === "string" ? v.slice(0, max) : "");
const bad = (msg: string) => new ContentError(400, msg);
const notFound = (what: string) => new ContentError(404, `${what} not found`);

export function log(actor: string, action: string, projectId: string | null, detail: string) {
  db.prepare("insert into audit (at, actor, action, project_id, detail) values (?,?,?,?,?)").run(now(), actor, action, projectId, detail.slice(0, 500));
}

// ── Projects ───────────────────────────────────────────
export type Fields = {
  topic?: string; outcome?: string; context?: string; constraints?: string; notes?: string;
  sources?: { url: string; title: string }[]; titles?: string[]; title?: string; description?: string; tags?: string[];
  thumbnails?: { a?: string | null; b?: string | null; chosen?: "a" | "b" | null }; publishedUrl?: string; shipDate?: string | null;
};
type Row = Record<string, any>;

function safeUrl(u: unknown) {
  const s = str(u, 2000).trim();
  if (!s) return "";
  try {
    const url = new URL(s);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw 0;
    return url.toString();
  } catch { throw bad(`not a web link: ${s.slice(0, 80)}`); }
}

function cleanFields(input: any, prev: Fields): Fields {
  const f: Fields = { ...prev };
  if (!input || typeof input !== "object") return f;
  for (const k of ["topic", "outcome", "context", "constraints", "notes", "description", "title"] as const) if (k in input) f[k] = str(input[k]);
  if ("shipDate" in input) f.shipDate = input.shipDate && /^\d{4}-\d{2}-\d{2}$/.test(input.shipDate) ? input.shipDate : null;
  if ("publishedUrl" in input) f.publishedUrl = safeUrl(input.publishedUrl);
  if ("titles" in input) f.titles = (Array.isArray(input.titles) ? input.titles : []).map((t: unknown) => str(t, 200)).filter(Boolean).slice(0, 30);
  if ("tags" in input) f.tags = (Array.isArray(input.tags) ? input.tags : []).map((t: unknown) => str(t, 60).trim()).filter(Boolean).slice(0, 60);
  if ("sources" in input) {
    f.sources = (Array.isArray(input.sources) ? input.sources : []).slice(0, 50)
      .map((s: any) => ({ url: safeUrl(s?.url), title: str(s?.title, 300) })).filter((s: { url: string }) => s.url);
  }
  if ("thumbnails" in input) {
    const t = input.thumbnails ?? {};
    f.thumbnails = { a: typeof t.a === "string" ? t.a : null, b: typeof t.b === "string" ? t.b : null, chosen: t.chosen === "a" || t.chosen === "b" ? t.chosen : null };
  }
  return f;
}

const shape = (r: Row) => ({
  id: r.id as string, platform: r.platform as string, code: r.code as string, title: r.title as string, status: r.status as string,
  nextAction: r.next_action as string, blocker: r.blocker as string, waitingOn: r.waiting_on as string,
  rootId: r.root_id as string | null, folder: r.folder as string | null, fields: J<Fields>(r.fields, {}),
  createdAt: r.created_at as string, updatedAt: r.updated_at as string, archivedAt: r.archived_at as string | null,
});
export type Project = ReturnType<typeof shape>;

function row(id: string) {
  const r = db.prepare("select * from projects where id = ?").get(id) as Row | undefined;
  if (!r) throw notFound("project");
  return r;
}
export const get = (id: string) => shape(row(id));
export const touch = (id: string) => db.prepare("update projects set updated_at = ? where id = ?").run(now(), id);
const refOf = (p: Project): F.FolderRef | null => (p.rootId && p.folder ? { rootId: p.rootId, folder: p.folder } : null);
export function needFolder(p: Project) {
  const ref = refOf(p);
  if (!ref) throw new ContentError(409, `${p.code} has no project folder yet — create or link one first`);
  return ref;
}

function nextCode(platform: string) {
  const prefix = platform === "youtube" ? "OP" : platform === "instagram" ? "IG" : platform === "x" ? "X" : "C";
  let max = 0;
  for (const r of db.prepare("select code from projects where platform = ?").all(platform) as Row[]) {
    const m = String(r.code).match(/(\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1]));
  }
  return `${prefix}-${String(max + 1).padStart(2, "0")}`;
}

export function list(opts: { archived?: boolean } = {}) {
  const rows = db.prepare(`select * from projects ${opts.archived ? "" : "where archived_at is null"} order by code`).all() as Row[];
  const count = (sql: string) => new Map((db.prepare(sql).all() as Row[]).map((r) => [r.project_id as string, Number(r.n)]));
  const openComments = count("select project_id, count(*) n from comments where status = 'open' group by project_id");
  const orphaned = count("select project_id, count(*) n from comments where status = 'open' and anchor_state = 'orphaned' group by project_id");
  const needsOpen = count("select project_id, count(*) n from needs where status in ('todo','doing') group by project_id");
  const needsBruce = count("select project_id, count(*) n from needs where status in ('todo','doing') and owner = 'bruce' group by project_id");
  const drafts = count("select project_id, count(*) n from drafts where state = 'proposed' group by project_id");
  const uploads = count("select project_id, count(*) n from uploads where state in ('open','failed') group by project_id");
  const assets = count("select project_id, count(distinct asset_id) n from links group by project_id");
  return rows.map((r) => ({
    ...shape(r),
    counts: {
      openComments: openComments.get(r.id) ?? 0, orphaned: orphaned.get(r.id) ?? 0, needsOpen: needsOpen.get(r.id) ?? 0,
      needsBruce: needsBruce.get(r.id) ?? 0, drafts: drafts.get(r.id) ?? 0, uploads: uploads.get(r.id) ?? 0, assets: assets.get(r.id) ?? 0,
    },
  }));
}

export function create(input: any, by = "bruce") {
  const platform = ["youtube", "instagram", "x"].includes(input?.platform) ? input.platform : "youtube";
  const title = str(input?.title, 200).trim() || "Untitled";
  const status = STATUS_IDS.has(input?.status) ? input.status : "idea";
  const id = newId(), code = nextCode(platform), t = now();
  const fields = cleanFields(input?.fields ?? {}, {});
  db.prepare(`insert into projects (id, platform, code, title, status, fields, created_at, updated_at) values (?,?,?,?,?,?,?,?)`)
    .run(id, platform, code, title, status, JSON.stringify(fields), t, t);
  log(by, "project.create", id, `created ${code} “${title}”`);
  // the project exists either way; a folder that can't be made (NAS offline…) is reported, not fatal
  let folderError: string | null = null;
  if (input?.folder?.mode) { try { setFolder(id, input.folder, by); } catch (e: any) { folderError = e.message; } }
  return { ...get(id), folderError };
}

export function update(id: string, input: any, by = "bruce") {
  const p = get(id);
  const sets: string[] = [], vals: any[] = [], changed: string[] = [];
  const set = (col: string, v: unknown, label: string) => { sets.push(`${col} = ?`); vals.push(v); changed.push(label); };
  if (typeof input.title === "string" && input.title.trim() && input.title !== p.title) set("title", str(input.title, 200).trim(), "title");
  if (typeof input.code === "string" && input.code.trim() && input.code !== p.code) set("code", str(input.code, 20).trim(), "code");
  if (typeof input.status === "string" && input.status !== p.status) {
    if (!STATUS_IDS.has(input.status)) throw bad("unknown status");
    set("status", input.status, `status → ${STATUSES.find((s) => s.id === input.status)!.label}`);
  }
  if (typeof input.nextAction === "string" && input.nextAction !== p.nextAction) set("next_action", str(input.nextAction, 500), "next action");
  if (typeof input.blocker === "string" && input.blocker !== p.blocker) set("blocker", str(input.blocker, 500), input.blocker ? "blocker" : "cleared blocker");
  if (typeof input.waitingOn === "string" && input.waitingOn !== p.waitingOn) set("waiting_on", str(input.waitingOn, 200), "waiting on");
  if (input.fields) {
    const f = cleanFields(input.fields, p.fields);
    if (JSON.stringify(f) !== JSON.stringify(p.fields)) set("fields", JSON.stringify(f), Object.keys(input.fields).join(", "));
  }
  if (typeof input.archived === "boolean" && input.archived !== !!p.archivedAt) set("archived_at", input.archived ? now() : null, input.archived ? "archived" : "restored");
  if (!sets.length) return p;
  db.prepare(`update projects set ${sets.join(", ")}, updated_at = ? where id = ?`).run(...vals, now(), id);
  // status and hand-offs are worth a line in "What changed"; keystroke-level brief edits aren't
  const worth = changed.filter((c) => !/^(topic|outcome|context|constraints|notes|description|title|titles|tags|sources)(, |$)/.test(c));
  if (worth.length) log(by, "project.update", id, `${p.code}: ${worth.join(", ")}`);
  return get(id);
}

// ── Remove: a project nothing hangs off yet (a stray "New video project") is deleted outright, which frees its code
// for the next video; one with a folder, anything filled in on its Details or any other work in it can only be archived
// (update { archived: true }) ──
const HANGS: [string, string][] = [["comments", "script notes"], ["needs", "needs"], ["links", "files"], ["drafts", "drafts"], ["uploads", "uploads"],
  ["shares", "editor links"], ["script_revisions", "script edits"], ["takes", "recordings"], ["decks", "slides"]];
function keeps(id: string) {
  const p = get(id);
  // (tables other modules create lazily — takes, decks — may not exist yet in a fresh database)
  const has = HANGS.filter(([t]) => { try { return db.prepare(`select 1 from ${t} where project_id = ? limit 1`).get(id); } catch { return false; } }).map(([, label]) => label);
  return [...(p.folder ? ["a folder"] : []), ...(videoHasWords(p) ? ["words on its Details"] : []), ...has];
}
export function remove(id: string, by = "bruce") {
  const p = get(id);
  const k = keeps(id);
  if (k.length) throw new ContentError(409, `${p.code} has ${k.join(", ")} — archive it instead`);
  db.exec("begin");
  try {
    db.prepare("update ideas set project_id = null where project_id = ?").run(id);
    db.prepare("delete from projects where id = ?").run(id);
    db.exec("commit");
  } catch (e) { db.exec("rollback"); throw e; }
  log(by, "project.delete", null, `deleted ${p.code} “${p.title}” (it was empty)`);
  return { ok: true };
}

// ── Folder: create one, link an existing one, or unlink (never deletes anything on disk) ──
export function setFolder(id: string, input: any, by = "bruce") {
  const p = get(id);
  const mode = input?.mode;
  if (mode === "unlink") {
    db.prepare("update projects set root_id = null, folder = null, updated_at = ? where id = ?").run(now(), id);
    log(by, "folder.unlink", id, `${p.code}: unlinked folder ${p.folder ?? ""} (nothing on disk changed)`);
    return get(id);
  }
  if (p.folder) throw new ContentError(409, `${p.code} already uses “${p.folder}”. Unlink it first to change folders.`);
  const rootId = String(input?.rootId ?? "");
  if (F.root(rootId).platform === "instagram") throw bad("that's an Instagram brand folder — video projects live in a video root");
  let folder: string;
  if (mode === "create") {
    folder = F.createProjectFolder(rootId, p.title, { code: p.code, id: p.id, brief: [p.fields.outcome, p.fields.context].filter(Boolean).join("\n\n") });
    log(by, "folder.create", id, `${p.code}: created folder “${folder}”`);
  } else if (mode === "link") {
    folder = F.checkFolderName(String(input?.folder ?? ""));
    const abs = F.inRoot(rootId, folder).abs;
    if (!existsSync(abs) || !statSync(abs).isDirectory()) throw notFound(`folder “${folder}”`);
    const other = db.prepare("select code from projects where root_id = ? and folder = ? and archived_at is null and id != ?").get(rootId, folder, id) as Row | undefined;
    if (other) throw new ContentError(409, `“${folder}” is already ${other.code}'s folder`);
    log(by, "folder.link", id, `${p.code}: linked existing folder “${folder}”`);
  } else throw bad("mode must be create, link or unlink");
  db.prepare("update projects set root_id = ?, folder = ?, updated_at = ? where id = ?").run(rootId, folder, now(), id);
  return get(id);
}

export function folderInfo(p: Project) {
  if (!p.rootId || !p.folder) return null;
  const r = config.content.roots.find((x) => x.id === p.rootId);
  if (!r) return { rootId: p.rootId, rootName: "(root no longer approved)", folder: p.folder, abs: null, mounted: false, exists: false };
  const mounted = F.mounted(r);
  const abs = join(r.path, p.folder);
  return { rootId: r.id, rootName: r.name, folder: p.folder, abs, mounted, exists: mounted && existsSync(abs) };
}

// Folders in a root, with the likeliest match for a project's title first (for "link existing folder").
const words = (s: string) => new Set(s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2));
export function rootFolders(rootId: string, projectId?: string) {
  if (F.root(rootId).platform === "instagram") throw bad("that's an Instagram brand folder — video projects live in a video root");
  const { mounted, folders } = F.listRootFolders(rootId);
  const linked = new Map((db.prepare("select folder, code from projects where root_id = ? and archived_at is null").all(rootId) as Row[]).map((r) => [r.folder as string, r.code as string]));
  const want = projectId ? words(get(projectId).title) : new Set<string>();
  const out = folders.map((f) => {
    const have = words(f.name);
    const overlap = [...want].filter((w) => have.has(w)).length;
    return { ...f, linkedTo: linked.get(f.name) ?? null, score: want.size ? overlap / want.size : 0 };
  });
  return { mounted, folders: out };
}

// ── Script + comments ──────────────────────────────────
type CommentRow = Row;
const cShape = (c: CommentRow, assets: AssetOut[]) => ({
  id: c.id as string, quote: c.quote as string, origQuote: c.orig_quote as string, start: c.pos_start as number, end: c.pos_end as number,
  state: c.anchor_state as AnchorState, body: c.body as string, status: c.status as "open" | "resolved", author: c.author as string,
  createdAt: c.created_at as string, updatedAt: c.updated_at as string, assets,
});

function anchorOf(c: CommentRow): Anchor {
  return { quote: c.quote, prefix: c.prefix, suffix: c.suffix, start: c.pos_start, end: c.pos_end };
}
const saveAnchor = db.prepare("update comments set quote = ?, prefix = ?, suffix = ?, pos_start = ?, pos_end = ?, anchor_state = ? where id = ?");

// Re-pin every comment against the script as it is now (it may have been edited outside the OS).
function placeAll(projectId: string, text: string, skip = new Set<string>()) {
  const rows = db.prepare("select * from comments where project_id = ?").all(projectId) as CommentRow[];
  for (const c of rows) {
    if (skip.has(c.id)) continue;
    const r = resolveAnchor(text, anchorOf(c));
    if (r.state === "orphaned") {
      if (c.anchor_state !== "orphaned") saveAnchor.run(c.quote, c.prefix, c.suffix, c.pos_start, c.pos_end, "orphaned", c.id);
      continue;
    }
    const a = makeAnchor(text, r.start, r.end);
    // "edited" sticks until the owner reattaches, so a changed passage stays visible
    const state = r.state === "edited" || c.anchor_state === "edited" ? "edited" : "ok";
    if (a.quote !== c.quote || a.start !== c.pos_start || a.end !== c.pos_end || a.prefix !== c.prefix || a.suffix !== c.suffix || state !== c.anchor_state) {
      saveAnchor.run(a.quote, a.prefix, a.suffix, a.start, a.end, state, c.id);
    }
  }
}

function keepRevision(projectId: string, text: string, author: string, reason: string) {
  const last = db.prepare("select sha256, author, at from script_revisions where project_id = ? order by id desc limit 1").get(projectId) as Row | undefined;
  const sha = F.sha256(text);
  if (last?.sha256 === sha) return;
  // typing autosaves every second or two; keep one snapshot per 10 minutes per author, plus every non-edit reason
  if (reason === "edit" && last && last.author === author && Date.now() - Date.parse(last.at) < 10 * 60_000) return;
  db.prepare("insert into script_revisions (project_id, sha256, text, author, reason, at) values (?,?,?,?,?,?)").run(projectId, sha, text, author, reason, now());
  db.prepare("delete from script_revisions where project_id = ? and id not in (select id from script_revisions where project_id = ? order by id desc limit 100)").run(projectId, projectId);
}

export function saveScript(id: string, input: any, by = "bruce") {
  const p = get(id);
  const ref = needFolder(p);
  const text = typeof input?.text === "string" ? input.text.replace(/\r\n?/g, "\n") : null;
  if (text === null) throw bad("text is required");
  const w = F.writeScript(ref, text, typeof input.baseSha === "string" ? input.baseSha : null, input.force === true);
  if (w.previous !== null && w.previous !== text) keepRevision(id, w.previous, by, input.force ? "overwrote-outside-edit" : "edit");
  // the editor carried its comments through the edit: trust those ranges; re-find the rest by quote
  const placed = new Map<string, { start: number; end: number } | null>();
  for (const a of Array.isArray(input.anchors) ? input.anchors : []) {
    if (typeof a?.id !== "string") continue;
    if (a.start === null) placed.set(a.id, null);
    else if (Number.isInteger(a.start) && Number.isInteger(a.end) && a.start >= 0 && a.end > a.start && a.end <= text.length) placed.set(a.id, { start: a.start, end: a.end });
  }
  const rows = db.prepare("select * from comments where project_id = ?").all(id) as CommentRow[];
  for (const c of rows) {
    if (!placed.has(c.id)) continue;
    const r = placed.get(c.id);
    if (r === null) { saveAnchor.run(c.quote, c.prefix, c.suffix, c.pos_start, c.pos_end, "orphaned", c.id); continue; }
    const a = makeAnchor(text, r!.start, r!.end);
    saveAnchor.run(a.quote, a.prefix, a.suffix, a.start, a.end, c.anchor_state === "orphaned" ? "ok" : c.anchor_state, c.id);
  }
  // passages the editor saw deleted stay orphaned (don't let an identical sentence elsewhere claim the note)
  placeAll(id, text, new Set([...placed].filter(([, r]) => r === null).map(([cid]) => cid)));
  touch(id);
  if (w.previous !== text) log(by, "script.save", id, input.force ? `${p.code}: saved the script over an outside edit (previous text kept in history)` : `${p.code}: edited the script`);
  return { sha: w.sha, comments: comments(id) };
}

export function scriptRevisions(id: string) {
  return (db.prepare("select id, sha256, author, reason, at, length(text) chars from script_revisions where project_id = ? order by id desc").all(id) as Row[]);
}
export function scriptRevision(id: string, revId: number) {
  const r = db.prepare("select * from script_revisions where project_id = ? and id = ?").get(id, revId) as Row | undefined;
  if (!r) throw notFound("revision");
  return { id: r.id, text: r.text as string, author: r.author, reason: r.reason, at: r.at };
}

export function comments(projectId: string) {
  const rows = db.prepare("select * from comments where project_id = ? order by pos_start, created_at").all(projectId) as CommentRow[];
  const byComment = linkedAssets("comment", rows.map((r) => r.id));
  return rows.map((c) => cShape(c, byComment.get(c.id) ?? []));
}

export function addComment(projectId: string, input: any, by = "bruce") {
  const p = get(projectId);
  const script = F.readScript(needFolder(p));
  const body = str(input?.body, 5000).trim();
  let start: number, end: number;
  if (typeof input?.quote === "string" && input.start === undefined) {
    // agents pin by the words of the passage (they don't track offsets)
    const q = input.quote.trim();
    const hits: number[] = [];
    for (let i = q ? script.text.indexOf(q) : -1; i >= 0; i = script.text.indexOf(q, i + 1)) hits.push(i);
    if (!hits.length) throw new ContentError(422, "that passage isn't in the script (quote must match the text exactly)");
    const occ = Number(input.occurrence) || (hits.length === 1 ? 1 : 0);
    if (!occ || occ > hits.length) throw new ContentError(422, `that passage appears ${hits.length} times — send a longer quote or "occurrence": 1…${hits.length}`);
    start = hits[occ - 1]; end = start + q.length;
  } else {
    start = Number(input?.start); end = Number(input?.end);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > script.text.length) throw bad("select a passage of the script first");
    if (typeof input.baseSha === "string" && input.baseSha !== script.sha) throw new ContentError(409, "the script changed — save or reload, then comment again", { sha: script.sha });
  }
  if (!body && !(Array.isArray(input?.assetIds) && input.assetIds.length)) throw bad("write a note or attach something");
  const a = makeAnchor(script.text, start, end);
  const id = newId(), t = now();
  db.prepare(`insert into comments (id, project_id, quote, prefix, suffix, pos_start, pos_end, orig_quote, anchor_state, body, status, author, created_at, updated_at)
    values (?,?,?,?,?,?,?,?, 'ok', ?, 'open', ?, ?, ?)`).run(id, projectId, a.quote, a.prefix, a.suffix, a.start, a.end, a.quote, body, by, t, t);
  for (const aid of Array.isArray(input?.assetIds) ? input.assetIds : []) link(String(aid), "comment", id, projectId, by);
  for (const lp of Array.isArray(input?.libraryPaths) ? input.libraryPaths : []) link(linkLibrary(String(lp), by).id, "comment", id, projectId, by);
  touch(projectId);
  log(by, "comment.add", projectId, `${p.code}: “${body.slice(0, 80) || "(attachment)"}” on “${a.quote.slice(0, 60)}”`);
  return comments(projectId).find((c) => c.id === id)!;
}

export function updateComment(projectId: string, commentId: string, input: any, by = "bruce") {
  const c = db.prepare("select * from comments where id = ? and project_id = ?").get(commentId, projectId) as CommentRow | undefined;
  if (!c) throw notFound("comment");
  const p = get(projectId);
  if (typeof input.body === "string") db.prepare("update comments set body = ?, updated_at = ? where id = ?").run(str(input.body, 5000), now(), commentId);
  if (input.status === "open" || input.status === "resolved") {
    db.prepare("update comments set status = ?, updated_at = ? where id = ?").run(input.status, now(), commentId);
    log(by, input.status === "resolved" ? "comment.resolve" : "comment.reopen", projectId, `${p.code}: ${input.status === "resolved" ? "resolved" : "reopened"} “${String(c.body).slice(0, 60)}”`);
  }
  if (input.reattach) {
    const script = F.readScript(needFolder(p));
    const s = Number(input.reattach.start), e = Number(input.reattach.end);
    if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= s || e > script.text.length) throw bad("select the passage to reattach to");
    const a = makeAnchor(script.text, s, e);
    saveAnchor.run(a.quote, a.prefix, a.suffix, a.start, a.end, "ok", commentId);
    db.prepare("update comments set orig_quote = ?, updated_at = ? where id = ?").run(a.quote, now(), commentId);
    log(by, "comment.reattach", projectId, `${p.code}: reattached a note to “${a.quote.slice(0, 60)}”`);
  }
  if (input.acknowledge && c.anchor_state === "edited") db.prepare("update comments set anchor_state = 'ok', orig_quote = quote where id = ?").run(commentId);
  for (const aid of Array.isArray(input.addAssets) ? input.addAssets : []) link(String(aid), "comment", commentId, projectId, by);
  for (const aid of Array.isArray(input.removeAssets) ? input.removeAssets : []) unlink(String(aid), "comment", commentId);
  touch(projectId);
  return comments(projectId).find((x) => x.id === commentId)!;
}

// ── Assets: one row per real file, linked wherever it's used ──
// root_id is a content root id, or "library" for a Library path (Inbox/…, a project folder, or a read-only @source).
export type AssetOut = { id: string; rootId: string; rel: string; name: string; kind: string; size: number | null; sha256: string | null; tags: string[]; note: string; addedBy: string; createdAt: string; missing: boolean };
const aShape = (a: Row): AssetOut => ({
  id: a.id, rootId: a.root_id, rel: a.rel, name: a.name, kind: a.kind, size: a.size ?? null, sha256: a.sha256 ?? null,
  tags: J<string[]>(a.tags, []), note: a.note, addedBy: a.added_by, createdAt: a.created_at, missing: !assetAbsOrNull(a),
});

function assetAbsOrNull(a: Row): string | null {
  try {
    if (a.root_id === "library") { const r = library.resolveAsset(a.rel); return existsSync(r.abs) ? r.abs : null; }
    const f = F.statRel(a.root_id, a.rel);
    return f?.abs ?? null;
  } catch { return null; }
}
export function assetRow(id: string) {
  const a = db.prepare("select * from assets where id = ?").get(id) as Row | undefined;
  if (!a) throw notFound("asset");
  return a;
}
export function assetAbs(id: string) {
  const abs = assetAbsOrNull(assetRow(id));
  if (!abs) throw new ContentError(404, "that file isn't on disk any more (moved, renamed or the NAS is offline)");
  return abs;
}

type Digest = { size?: number; sha256?: string | null; crc32?: number; crcKey?: string };
function registerAsset(rootId: string, rel: string, by: string, extra: Digest = {}) {
  const found = db.prepare("select * from assets where root_id = ? and rel = ?").get(rootId, rel) as Row | undefined;
  const id = found?.id ?? newId();
  if (!found) {
    const name = rel.split("/").pop()!;
    db.prepare("insert into assets (id, root_id, rel, name, kind, size, sha256, added_by, created_at) values (?,?,?,?,?,?,?,?,?)")
      .run(id, rootId, rel, name, library.typeOf(name), extra.size ?? null, extra.sha256 ?? null, by, now());
  } else if (extra.sha256) db.prepare("update assets set sha256 = ?, size = ? where id = ?").run(extra.sha256, extra.size ?? found.size, id);
  if (extra.crc32 !== undefined && extra.crcKey) db.prepare("update assets set crc32 = ?, crc_key = ? where id = ?").run(extra.crc32, extra.crcKey, id);
  return aShape(db.prepare("select * from assets where id = ?").get(id) as Row);
}
const crcKey = (st: { size: number; mtimeMs: number }) => `${st.size}:${Math.round(st.mtimeMs)}`;

/** Path, current size and CRC-32 for a ZIP entry — measured once per file version and cached. */
export async function assetForZip(assetId: string) {
  const a = assetRow(assetId);
  const abs = assetAbs(assetId);
  const st = statSync(abs);
  if (a.crc_key === crcKey(st) && a.crc32 != null) return { abs, size: st.size, crc: Number(a.crc32) };
  const d = await F.fileDigest(abs);
  const after = statSync(abs);
  if (crcKey(after) !== crcKey(st)) throw new ContentError(409, `${a.name} is still changing — try again when it's finished`);
  db.prepare("update assets set crc32 = ?, crc_key = ?, sha256 = coalesce(sha256, ?), size = ? where id = ?").run(d.crc32, crcKey(st), d.sha256, st.size, assetId);
  return { abs, size: st.size, crc: d.crc32 };
}

export function link(assetId: string, targetType: "project" | "comment" | "need", targetId: string, projectId: string, by = "bruce") {
  assetRow(assetId);
  db.prepare("insert or ignore into links (asset_id, target_type, target_id, project_id, by, created_at) values (?,?,?,?,?,?)").run(assetId, targetType, targetId, projectId, by, now());
  if (targetType !== "project") db.prepare("insert or ignore into links (asset_id, target_type, target_id, project_id, by, created_at) values (?,?,?,?,?,?)").run(assetId, "project", projectId, projectId, by, now());
}
export function unlink(assetId: string, targetType: string, targetId: string) {
  db.prepare("delete from links where asset_id = ? and target_type = ? and target_id = ?").run(assetId, targetType, targetId);
}

function linkedAssets(targetType: string, ids: string[]) {
  const out = new Map<string, AssetOut[]>();
  if (!ids.length) return out;
  const rows = db.prepare(`select l.target_id, a.* from links l join assets a on a.id = l.asset_id where l.target_type = ? and l.target_id in (${ids.map(() => "?").join(",")}) order by l.created_at`).all(targetType, ...ids) as Row[];
  for (const r of rows) { const list = out.get(r.target_id) ?? []; list.push(aShape(r)); out.set(r.target_id, list); }
  return out;
}

export function linkLibrary(path: string, by = "bruce") {
  const r = library.resolveAsset(path);
  if (!existsSync(r.abs) || !statSync(r.abs).isFile()) throw notFound("library file");
  const libPath = path.replace(/^\/+/, "");
  return registerAsset("library", libPath, by, { size: statSync(r.abs).size });
}

export function attachLibrary(projectId: string, input: any, by = "bruce") {
  const p = get(projectId);
  const a = linkLibrary(String(input?.path ?? ""), by);
  link(a.id, "project", projectId, projectId, by);
  if (typeof input?.commentId === "string") link(a.id, "comment", input.commentId, projectId, by);
  touch(projectId);
  log(by, "asset.link", projectId, `${p.code}: linked ${a.name} from the Library`);
  return a;
}

// A file that's already in the project folder (dropped in via Finder/SMB) → an asset, without copying it.
export function registerFile(projectId: string, input: any, by = "bruce") {
  const p = get(projectId);
  const ref = needFolder(p);
  const f = F.inProject(ref, F.safeRel(input?.rel ?? ""));
  if (!existsSync(f.abs) || !statSync(f.abs).isFile()) throw notFound("file");
  const a = registerAsset(ref.rootId, f.rel, by, { size: statSync(f.abs).size });
  link(a.id, "project", projectId, projectId, by);
  touch(projectId);
  log(by, "asset.register", projectId, `${p.code}: added ${a.name} (already in the folder) as an asset`);
  return a;
}

// Takes a file off a project (and its notes/needs). The file itself stays where it is.
export function detach(projectId: string, assetId: string, by = "bruce") {
  const p = get(projectId);
  const a = assetRow(assetId);
  db.prepare("delete from links where asset_id = ? and project_id = ?").run(assetId, projectId);
  db.prepare("update needs set asset_id = null where project_id = ? and asset_id = ?").run(projectId, assetId);
  touch(projectId);
  log(by, "asset.detach", projectId, `${p.code}: detached ${a.name} (file not touched)`);
}

export function updateAsset(assetId: string, input: any) {
  assetRow(assetId);
  if (Array.isArray(input.tags)) db.prepare("update assets set tags = ? where id = ?").run(JSON.stringify(input.tags.map((t: unknown) => str(t, 60).trim()).filter(Boolean).slice(0, 40)), assetId);
  if (typeof input.note === "string") db.prepare("update assets set note = ? where id = ?").run(str(input.note, 2000), assetId);
  return aShape(assetRow(assetId));
}

export function projectAssets(projectId: string) {
  return (db.prepare("select distinct a.* from links l join assets a on a.id = l.asset_id where l.project_id = ? order by a.created_at desc").all(projectId) as Row[]).map(aShape);
}

// Search every asset by name, tags, note, and where it's used: the passage it's pinned to, the note on it, the
// project and the need it covers.
export function searchAssets(q: string, opts: { projectId?: string; kind?: string; limit?: number } = {}) {
  const assets = db.prepare("select * from assets order by created_at desc").all() as Row[];
  const uses = db.prepare(`
    select l.asset_id, l.target_type, p.id pid, p.code, p.title, c.id cid, c.quote, c.body, n.label need
    from links l join projects p on p.id = l.project_id
    left join comments c on l.target_type = 'comment' and c.id = l.target_id
    left join needs n on l.target_type = 'need' and n.id = l.target_id`).all() as Row[];
  const byAsset = new Map<string, Row[]>();
  for (const u of uses) { const l = byAsset.get(u.asset_id) ?? []; l.push(u); byAsset.set(u.asset_id, l); }
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const out: (AssetOut & { uses: { projectId: string; code: string; title: string; commentId?: string; quote?: string; body?: string; need?: string }[] })[] = [];
  for (const a of assets) {
    if (opts.kind && opts.kind !== "all" && a.kind !== opts.kind) continue;
    const u = byAsset.get(a.id) ?? [];
    if (opts.projectId && !u.some((x) => x.pid === opts.projectId)) continue;
    const hay = [a.name, a.rel, a.tags, a.note, ...u.flatMap((x) => [x.code, x.title, x.quote, x.body, x.need])].filter(Boolean).join(" ").toLowerCase();
    if (terms.some((t) => !hay.includes(t))) continue;
    const seen = new Set<string>();
    const shaped = u.filter((x) => x.target_type !== "project" || !u.some((y) => y.pid === x.pid && y.target_type !== "project"))
      .map((x) => ({ projectId: x.pid, code: x.code, title: x.title, commentId: x.cid ?? undefined, quote: x.quote ?? undefined, body: x.body ?? undefined, need: x.need ?? undefined }))
      .filter((x) => { const k = `${x.projectId}|${x.commentId ?? ""}|${x.need ?? ""}`; if (seen.has(k)) return false; seen.add(k); return true; });
    out.push({ ...aShape(a), uses: shaped });
    if (out.length >= (opts.limit ?? 300)) break;
  }
  return out;
}

// ── Needs ──────────────────────────────────────────────
const nShape = (n: Row, asset: AssetOut | null) => ({
  id: n.id as string, kind: n.kind as string, label: n.label as string, owner: n.owner as string, status: n.status as string,
  commentId: n.comment_id as string | null, assetId: n.asset_id as string | null, suggestedBy: n.suggested_by as string | null,
  createdAt: n.created_at as string, updatedAt: n.updated_at as string, asset,
});
export function needs(projectId: string) {
  const rows = db.prepare("select * from needs where project_id = ? order by created_at").all(projectId) as Row[];
  return rows.map((n) => { let a: AssetOut | null = null; try { a = n.asset_id ? aShape(assetRow(n.asset_id)) : null; } catch {} return nShape(n, a); });
}
export function addNeed(projectId: string, input: any, by = "bruce") {
  const p = get(projectId);
  const kind = NEED_KIND_IDS.has(input?.kind) ? input.kind : "other";
  const label = str(input?.label, 300).trim() || NEED_KINDS.find((k) => k.id === kind)!.label;
  const owner = (OWNERS as readonly string[]).includes(input?.owner) ? input.owner : "bruce";
  const commentId = typeof input?.commentId === "string" ? input.commentId : null;
  if (commentId && !db.prepare("select 1 from comments where id = ? and project_id = ?").get(commentId, projectId)) throw notFound("comment");
  const assetId = typeof input?.assetId === "string" ? input.assetId : null;
  if (assetId) assetRow(assetId);
  const id = newId(), t = now();
  // agents can suggest needs; only the owner's own additions skip the "suggested" marker. Nobody creates finished work.
  db.prepare("insert into needs (id, project_id, kind, label, owner, status, comment_id, asset_id, suggested_by, created_at, updated_at) values (?,?,?,?,?, 'todo', ?,?,?,?,?)")
    .run(id, projectId, kind, label, owner, commentId, assetId, by === "bruce" ? null : by, t, t);
  if (assetId) link(assetId, "need", id, projectId, by);
  touch(projectId);
  log(by, "need.add", projectId, `${p.code}: ${by === "bruce" ? "added" : "suggested"} need — ${label}`);
  return needs(projectId).find((n) => n.id === id)!;
}
export function updateNeed(projectId: string, needId: string, input: any, by = "bruce") {
  const n = db.prepare("select * from needs where id = ? and project_id = ?").get(needId, projectId) as Row | undefined;
  if (!n) throw notFound("need");
  const p = get(projectId);
  if (typeof input.label === "string") db.prepare("update needs set label = ? where id = ?").run(str(input.label, 300), needId);
  if (NEED_KIND_IDS.has(input.kind)) db.prepare("update needs set kind = ? where id = ?").run(input.kind, needId);
  if ((OWNERS as readonly string[]).includes(input.owner)) db.prepare("update needs set owner = ? where id = ?").run(input.owner, needId);
  if ((NEED_STATUSES as readonly string[]).includes(input.status) && input.status !== n.status) {
    db.prepare("update needs set status = ? where id = ?").run(input.status, needId);
    log(by, "need.status", projectId, `${p.code}: ${n.label} → ${input.status}`);
  }
  if ("assetId" in input) {
    if (n.asset_id) unlink(n.asset_id, "need", needId);
    const aid = typeof input.assetId === "string" ? input.assetId : null;
    if (aid) { assetRow(aid); link(aid, "need", needId, projectId, by); }
    db.prepare("update needs set asset_id = ? where id = ?").run(aid, needId);
  }
  db.prepare("update needs set updated_at = ? where id = ?").run(now(), needId);
  touch(projectId);
  return needs(projectId).find((x) => x.id === needId)!;
}

// ── Ideas / saved sources ──────────────────────────────
const iShape = (r: Row) => ({
  id: r.id as string, kind: r.kind as string, url: r.url as string, title: r.title as string, note: r.note as string,
  tags: J<string[]>(r.tags, []), source: r.source as string, createdBy: r.created_by as string, projectId: r.project_id as string | null,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string, archivedAt: r.archived_at as string | null,
  queue: !!r.queue, watchedAt: r.watched_at as string | null, openedAt: r.opened_at as string | null, pinned: !!r.pinned,
  priority: r.priority as "must" | "worth" | "skim" | "skip" | null, speed: r.speed as string | null, reason: r.reason as string | null,
  rankN: r.rank_n as number | null, rankedAt: r.ranked_at as string | null, rankedBy: r.ranked_by as string | null,
  queuedAt: r.queued_at as string | null, skippedAt: r.skipped_at as string | null, takeaway: r.takeaway as string | null,
  takeawayState: r.takeaway_state as TakeState | null, takeawayError: r.takeaway_error as string | null, takeawayAt: r.takeaway_at as string | null,
  pictures: J<string[]>(r.pictures, []), takes: J<Take[]>(r.takes, []), videoId: r.video_id as string | null, roll: r.roll as Roll | null, again: r.again as string | null,
});
export type Idea = ReturnType<typeof iShape>;
// The same link saved before, however it was spelled then: an exact match, else (Instagram) any saved link to the same
// post code, so the owner's pasted /p/<code> finds Apollo's /reel/<code>, and so do rows saved before the one spelling.
export const ideaByUrl = (url: string) => {
  let r = db.prepare("select * from ideas where url = ? and archived_at is null").get(url) as Row | undefined;
  const ig = r ? null : instagramPost(url);
  if (ig) r = (db.prepare("select * from ideas where url like ? and archived_at is null order by created_at").all(`%${ig.code}%`) as Row[])
    .find((x) => sameLink(String(x.url), url));
  return r ? iShape(r) : null;
};
// Newest first; ideas saved in the same millisecond (several filed at once) last-saved first, so the order never
// changes between loads (until 2026-12-05 ties came back in whatever order the sort left them).
export const ideas = (archived = false) =>
  (db.prepare(`select * from ideas where archived_at is ${archived ? "not " : ""}null order by created_at desc, rowid desc`).all() as Row[]).map(iShape);
/** The clips to film for one video, in order. */
export const clipsOf = (projectId: string) => ideas().filter((idea) => idea.videoId === projectId && shelfOf(idea) === "film").sort(clipOrder);
export function addIdea(input: any, by = "bruce") {
  const url = input?.url ? normalizeUrl(safeUrl(input.url)) : "";
  const dup = url ? ideaByUrl(url) : null;
  // the owner saving a video that slid into Old wants it back on the list; an agent finding it again doesn't move it
  if (dup) return by === "bruce" && input?.queue !== false && shelfOf(dup) === "old" ? updateIdea(dup.id, { queue: true }) : dup;
  const title = str(input?.title, 300).trim() || url || "";
  if (!title && !str(input?.note).trim()) throw bad("add a link, a title or a note");
  const clip = clipFields(input), id = newId(), t = now();
  const video = !!(url && youtubeId(url));
  const kind = ["link", "note", "image", "video"].includes(input?.kind) ? input.kind : video ? "video" : url ? "link" : "note";
  // videos go straight to Watch later unless told otherwise
  const queue = typeof input?.queue === "boolean" ? input.queue : kind === "video";
  db.prepare("insert into ideas (id, kind, url, title, note, tags, source, created_by, created_at, updated_at, queue) values (?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, kind, url, title || str(input.note, 80), str(input?.note, 5000), JSON.stringify((Array.isArray(input?.tags) ? input.tags : []).map((x: unknown) => str(x, 60)).filter(Boolean)),
      ["manual", "digest", "agent", "x"].includes(input?.source) ? input.source : by === "bruce" ? "manual" : "agent", by, t, t, queue ? 1 : 0);
  setClip(id, clip);
  log(by, "idea.add", null, `saved “${(title || str(input.note, 60)).slice(0, 80)}”`);
  return iShape(db.prepare("select * from ideas where id = ?").get(id) as Row);
}
/** What makes an idea a clip to film, checked before anything is saved: `pictures` (Library pictures, 8 at most), `video`
 *  (a video's id or its code, "" = none), `roll`, and `again` (why it has to be filmed again, "" = it doesn't). */
function clipFields(input: any) {
  const out: Record<string, string | null> = {};
  if (input?.pictures !== undefined) {
    if (!Array.isArray(input.pictures) || input.pictures.length > 8) throw bad("pictures is a list of up to 8 Library paths");
    out.pictures = JSON.stringify(input.pictures.map((path: unknown) => {
      const rel = str(path, 500).replace(/^\/+/, ""), at = library.resolveAsset(rel).abs;
      if (!rel || !existsSync(at) || !statSync(at).isFile()) throw notFound(`Library picture “${rel}”`);
      if (!/\.(png|jpe?g|webp|gif)$/i.test(rel) || !statSync(at).size) throw bad(`“${rel}” isn't a picture`);
      return rel;
    }));
  }
  if (input?.video !== undefined) {
    const want = str(input.video, 60).trim();
    const video = want ? list().find((p) => p.id === want || p.code.toLowerCase() === want.toLowerCase()) : null;
    if (want && !video) throw notFound(`video “${want}”`);
    out.video_id = video?.id ?? null;
  }
  if (input?.roll !== undefined) {
    if (input.roll && !ROLLS.some((r) => r.id === input.roll)) throw bad(`roll is one of ${ROLLS.map((r) => r.id).join(", ")}`);
    out.roll = input.roll || null;
  }
  if (input?.again !== undefined) out.again = str(input.again, 500).trim() || null;
  return out;
}
function setClip(id: string, clip: Record<string, string | null>) {
  for (const [col, value] of Object.entries(clip)) db.prepare(`update ideas set ${col} = ? where id = ?`).run(value, id);
}
/** An agent keeps up only what it saved itself: its words, tags and what makes it a clip to film. */
export function agentUpdateIdea(id: string, input: any, by: string) {
  const r = db.prepare("select * from ideas where id = ? and archived_at is null").get(id) as Row | undefined;
  if (!r) throw notFound("idea");
  if (r.created_by !== by) throw new ContentError(403, "that idea isn't one you saved");
  const { title, note, tags, pictures, video, roll, again } = input ?? {};
  if (title !== undefined && !str(title, 300).trim()) throw bad("a title can't be empty");
  const out = updateIdea(id, { title, note, tags, pictures, video, roll, again });
  log(by, "idea.update", null, `changed “${out.title.slice(0, 80)}”`);
  return out;
}
/** The video a clip is for, while that video has a folder to put its takes in. */
export function videoOf(idea: { videoId: string | null }) {
  const video = idea.videoId ? list().find((item) => item.id === idea.videoId) : undefined;
  return video && folderInfo(video)?.exists ? video : null;
}
/** Takes sent up for a clip. The same upload is counted once, and a new take answers "film it again". */
export function addTakes(id: string, takes: Take[]) {
  const r = db.prepare("select * from ideas where id = ?").get(id) as Row | undefined;
  if (!r) throw notFound("idea");
  const had = J<Take[]>(r.takes, []), more = takes.filter((take) => !had.some((x) => x.id === take.id));
  if (more.length) db.prepare("update ideas set takes = ?, again = null, updated_at = ? where id = ?").run(JSON.stringify([...had, ...more]), now(), id);
  return iShape(db.prepare("select * from ideas where id = ?").get(id) as Row);
}
/** A clip filmed on the phone, copied into the video's own folder (its A-roll, B-roll or screen recordings) as one of its
 *  files. `picked` is told where it is about to show, so a try cut off right after can be finished (`takeFiled`). */
export async function addTakeFile(projectId: string, file: { abs: string; name: string; size: number }, roll: Roll, by: string, picked: (rel: string) => void) {
  const p = get(projectId), ref = needFolder(p), dir = F.destDir(roll)!;
  const part = F.startPart(ref, dir, newId(), file.size);
  let rel: string;
  try {
    const at = F.inRoot(ref.rootId, part).abs;
    await copyFile(file.abs, at);
    if (statSync(at).size !== file.size) throw new Error("the copy came out a different size");
    rel = F.finishPart(ref.rootId, part, projectDir(ref, dir), file.name, picked).rel;
  } catch (error) { F.discardPart(ref.rootId, part); throw error; }
  return filed(p, ref, rel, file.size, by);
}
/** A take whose try was cut off, if it got as far as the video's folder: the file at `rel` when it is this very recording
 *  (somebody else may have taken the name since). null: it isn't there, or the video or its folder is another one now.
 *  "away": the folder can't be reached, so nobody can say yet. */
export async function takeFiled(projectId: string, rel: string, file: { abs: string; size: number }, by: string) {
  let p: Project;
  try { p = get(projectId); } catch { return null; } // (that video is gone)
  const ref = refOf(p);
  if (!ref || !rel.startsWith(ref.folder + "/")) return null;
  if (!folderInfo(p)?.exists) return "away" as const;
  try { if (!(await sameFile(file.abs, F.inRoot(ref.rootId, rel).abs))) return null; } catch { return "away" as const; }
  return filed(p, ref, rel, file.size, by);
}
/** A take in the video's folder, made one of its files. Done twice, it's the same file. The folder's own list of files is
 *  only a list: when it can't be written, the take still counts. */
function filed({ id: projectId, code }: Project, ref: F.FolderRef, rel: string, size: number, by: string) {
  const known = projectAssets(projectId).some((asset) => asset.rel === rel);
  const asset = registerAsset(ref.rootId, rel, by, { size });
  link(asset.id, "project", projectId, projectId, by);
  const path = rel.slice(ref.folder.length + 1);
  try { if (!F.inManifest(ref, path)) F.appendManifest(ref, { path, status: `filmed ${now().slice(0, 10)} · ${size} bytes`, source: `${by} from the phone` }); }
  catch { console.warn(`[content] ${code}: a take is in its folder, but the folder's list of files couldn't be written.`); }
  if (!known) { touch(projectId); log(by, "take.add", projectId, `${code}: filmed ${asset.name}`); }
  return asset;
}
export function updateIdea(id: string, input: any) {
  const r = db.prepare("select * from ideas where id = ?").get(id) as Row | undefined;
  if (!r) throw notFound("idea");
  setClip(id, clipFields(input));
  if (typeof input.title === "string") db.prepare("update ideas set title = ? where id = ?").run(str(input.title, 300), id);
  if (typeof input.note === "string") db.prepare("update ideas set note = ? where id = ?").run(str(input.note, 5000), id);
  if (Array.isArray(input.tags)) db.prepare("update ideas set tags = ? where id = ?").run(JSON.stringify(input.tags.map((x: unknown) => str(x, 60)).filter(Boolean)), id);
  if (typeof input.archived === "boolean") db.prepare("update ideas set archived_at = ? where id = ?").run(input.archived ? now() : null, id);
  // put on Watch Later (or back on it): it starts over there, whatever had taken it off
  if (input.queue === true) db.prepare("update ideas set queue = 1, queued_at = ?, watched_at = null, skipped_at = null where id = ?").run(now(), id);
  if (input.queue === false) db.prepare("update ideas set queue = 0 where id = ?").run(id);
  if (typeof input.skipped === "boolean") db.prepare("update ideas set skipped_at = ?, queued_at = coalesce(?, queued_at) where id = ?").run(input.skipped ? now() : null, input.skipped ? null : now(), id);
  if (typeof input.pinned === "boolean") db.prepare("update ideas set pinned = ? where id = ?").run(input.pinned ? 1 : 0, id);
  if (typeof input.watched === "boolean") db.prepare("update ideas set watched_at = ? where id = ?").run(input.watched ? now() : null, id);
  if (input.watched === false) db.prepare("update ideas set queued_at = ? where id = ?").run(now(), id); // back to watch, not straight into Old
  if (input.opened === true) db.prepare("update ideas set opened_at = ? where id = ?").run(now(), id);
  if (input.priority === null || ["must", "worth", "skim", "skip"].includes(input.priority)) db.prepare("update ideas set priority = ?, ranked_by = ?, ranked_at = ? where id = ?").run(input.priority, input.priority ? "bruce" : null, input.priority ? now() : null, id);
  if (input.speed === null || ["1x", "1.5x", "2x"].includes(input.speed)) db.prepare("update ideas set speed = ? where id = ?").run(input.speed, id);
  if (typeof input.projectId === "string") {
    const p = get(input.projectId);
    if (r.url) update(p.id, { fields: { sources: [...(p.fields.sources ?? []).filter((s) => s.url !== r.url), { url: r.url, title: r.title }] } });
    db.prepare("update ideas set project_id = ? where id = ?").run(p.id, id);
    log("bruce", "idea.link", p.id, `${p.code}: linked saved source “${String(r.title).slice(0, 60)}”`);
  }
  db.prepare("update ideas set updated_at = ? where id = ?").run(now(), id);
  return iShape(db.prepare("select * from ideas where id = ?").get(id) as Row);
}
export function promoteIdea(id: string, input: any, by = "bruce") {
  const r = db.prepare("select * from ideas where id = ?").get(id) as Row | undefined;
  if (!r) throw notFound("idea");
  if (r.project_id) throw new ContentError(409, "that idea is already a project");
  // (the title as edited in the dialog; left blank, the idea's own)
  const p = create({ platform: input?.platform, title: str(input?.title, 200).trim() || r.title, fields: { topic: r.note, sources: r.url ? [{ url: r.url, title: r.title }] : [] }, folder: input?.folder }, by);
  db.prepare("update ideas set project_id = ?, updated_at = ? where id = ?").run(p.id, now(), id);
  return p;
}

// ── Script drafts from agents ──────────────────────────
const dShape = (r: Row) => ({ id: r.id as string, author: r.author as string, body: r.body as string, note: r.note as string, state: r.state as string, createdAt: r.created_at as string, decidedAt: r.decided_at as string | null });
export const drafts = (projectId: string) => (db.prepare("select * from drafts where project_id = ? order by created_at desc").all(projectId) as Row[]).map(dShape);
export function addDraft(projectId: string, input: any, by: string) {
  const p = get(projectId);
  const body = str(input?.body, 2_000_000);
  if (!body.trim()) throw bad("draft body is empty");
  const id = newId();
  db.prepare("insert into drafts (id, project_id, author, body, note, created_at) values (?,?,?,?,?,?)").run(id, projectId, by, body, str(input?.note, 2000), now());
  touch(projectId);
  log(by, "draft.propose", projectId, `${p.code}: proposed a script draft${input?.note ? ` — ${str(input.note, 120)}` : ""}`);
  return dShape(db.prepare("select * from drafts where id = ?").get(id) as Row);
}
export function decideDraft(projectId: string, draftId: string, input: any, by = "bruce") {
  const d = db.prepare("select * from drafts where id = ? and project_id = ?").get(draftId, projectId) as Row | undefined;
  if (!d) throw notFound("draft");
  if (d.state !== "proposed") throw new ContentError(409, `that draft was already ${d.state}`);
  const p = get(projectId);
  if (input?.action === "accept" || input?.action === "append") {
    const ref = needFolder(p);
    const cur = F.readScript(ref);
    if (typeof input.baseSha === "string" && input.baseSha !== cur.sha) throw new ContentError(409, "the script changed — reload before accepting", { sha: cur.sha });
    if (cur.exists) keepRevision(projectId, cur.text, "bruce", `before ${input.action === "append" ? "adding" : "accepting"} ${d.author}'s draft`);
    // append keeps everything already there (and every note pinned to it) and adds the draft under a heading
    const next = input.action === "append"
      ? `${cur.text.replace(/\s+$/, "")}\n\n---\n\n## ${d.note || `Draft from ${d.author}`}\n\n${d.body.trim()}\n`
      : d.body;
    F.writeScript(ref, next, cur.sha);
    placeAll(projectId, next);
    db.prepare("update drafts set state = 'accepted', decided_at = ? where id = ?").run(now(), draftId);
    log(by, "draft.accept", projectId, input.action === "append" ? `${p.code}: added ${d.author}'s draft to the end of the script` : `${p.code}: accepted ${d.author}'s script draft (previous script kept in history)`);
  } else if (input?.action === "dismiss") {
    db.prepare("update drafts set state = 'dismissed', decided_at = ? where id = ?").run(now(), draftId);
    log(by, "draft.dismiss", projectId, `${p.code}: dismissed ${d.author}'s script draft`);
  } else throw bad("action must be accept, append or dismiss");
  touch(projectId);
  return dShape(db.prepare("select * from drafts where id = ?").get(draftId) as Row);
}

// ── Uploads ────────────────────────────────────────────
const uShape = (u: Row) => ({
  id: u.id as string, projectId: u.project_id as string, dir: u.dir as string, name: u.name as string, size: Number(u.size),
  received: Number(u.received), state: u.state as "open" | "verifying" | "done" | "failed" | "aborted", assetId: u.asset_id as string | null,
  finalRel: u.final_rel as string | null, sha256: u.sha256 as string | null, deduped: !!u.deduped, error: u.error as string | null,
  createdAt: u.created_at as string, updatedAt: u.updated_at as string,
});
function uploadRow(id: string) {
  const u = db.prepare("select * from uploads where id = ?").get(id) as Row | undefined;
  if (!u) throw notFound("upload");
  return u;
}
// the part file is the truth for how much arrived (a crash can lose what the DB counted)
function reconcile(u: Row) {
  if (u.state !== "open") return u;
  const have = F.partSize(u.root_id, u.part);
  if (have < 0) { db.prepare("update uploads set state = 'failed', error = 'the partial file is gone' where id = ?").run(u.id); return uploadRow(u.id); }
  if (have !== Number(u.received)) { db.prepare("update uploads set received = ? where id = ?").run(Math.min(have, Number(u.size)), u.id); return uploadRow(u.id); }
  return u;
}
export function uploadStatus(id: string) {
  const u = reconcile(uploadRow(id));
  const out = uShape(u);
  const r = config.content.roots.find((x) => x.id === u.root_id);
  return { ...out, abs: out.finalRel && r ? join(r.path, out.finalRel) : null, rootName: r?.name ?? u.root_id };
}
export function uploads(projectId: string) {
  return (db.prepare("select id from uploads where project_id = ? and state in ('open','verifying','failed') order by created_at desc").all(projectId) as Row[]).map((r) => uploadStatus(r.id));
}

export function startUpload(projectId: string, input: any, by = "bruce") {
  const p = get(projectId);
  const ref = needFolder(p);
  const size = Number(input?.size);
  if (!Number.isSafeInteger(size) || size <= 0) throw bad("empty files can't be uploaded");
  if (size > config.content.maxUploadBytes) throw new ContentError(413, `that file is ${(size / 1e9).toFixed(1)} GB; the limit is ${(config.content.maxUploadBytes / 1e9).toFixed(0)} GB`);
  const name = F.fileName(str(input?.name, 255));
  const dir = input?.dest ? F.destDir(String(input.dest)) : F.safeRel(input?.dir ?? "");
  if (dir === null) throw bad("unknown destination");
  const projDir = `${ref.folder}${dir ? "/" + dir : ""}`;
  // same file dropped again after an interruption → pick up where it stopped
  let prior = db.prepare("select * from uploads where project_id = ? and dir = ? and name = ? and size = ? and state = 'open' order by created_at desc").get(projectId, dir, name, size) as Row | undefined;
  if (prior && reconcile(prior).state !== "open") prior = undefined;
  if (prior) return { ...uploadStatus(prior.id), resumed: true, dest: destInfo(ref, projectDir(ref, dir)), possibleDuplicate: dupe(ref, dir, name, size) };
  const id = newId();
  const part = F.startPart(ref, dir, id, size);
  const t = now();
  db.prepare("insert into uploads (id, project_id, root_id, dir, name, size, received, part, state, by, created_at, updated_at) values (?,?,?,?,?,?,0,?, 'open', ?,?,?)")
    .run(id, projectId, ref.rootId, dir, name, size, part, by, t, t);
  return { ...uploadStatus(id), resumed: false, dest: destInfo(ref, projDir), possibleDuplicate: dupe(ref, dir, name, size) };
}
const projectDir = (ref: F.FolderRef, dir: string) => `${ref.folder}${dir ? "/" + dir : ""}`;
function destInfo(ref: F.FolderRef, rel: string) {
  const r = F.root(ref.rootId);
  return { rootName: r.name, rel, abs: join(r.path, rel) };
}
function dupe(ref: F.FolderRef, dir: string, name: string, size: number) {
  const e = F.existing(ref.rootId, projectDir(ref, dir), name);
  return e ? { rel: e.rel, sameSize: e.size === size } : null;
}

async function readChunk(req: IncomingMessage, max: number) {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > max) throw new ContentError(413, "chunk too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

export async function putChunk(uploadId: string, offset: number, req: IncomingMessage, crcHeader: string | undefined) {
  let u = reconcile(uploadRow(uploadId));
  if (u.state !== "open") throw new ContentError(409, `upload is ${u.state}`, { received: Number(u.received), state: u.state });
  if (!Number.isSafeInteger(offset) || offset !== Number(u.received)) throw new ContentError(409, "offset mismatch", { received: Number(u.received) });
  const buf = await readChunk(req, F.CHUNK_MAX);
  if (!buf.length) throw bad("empty chunk");
  if (offset + buf.length > Number(u.size)) throw bad("more bytes than the file's size");
  if (crcHeader !== undefined) {
    const want = parseInt(crcHeader, 16) >>> 0;
    if ((crc32(buf) >>> 0) !== want) throw new ContentError(422, "chunk arrived corrupted (checksum mismatch) — resending", { received: Number(u.received) });
  }
  F.writeChunk(u.root_id, u.part, offset, buf);
  db.prepare("update uploads set received = ?, updated_at = ? where id = ?").run(offset + buf.length, now(), uploadId);
  return { received: offset + buf.length, size: Number(u.size) };
}

// Finishing reads the whole file back from the NAS to hash it (proof it's really there), which can take a minute
// for big clips — so it runs in the background and the client polls uploadStatus.
export function completeUpload(uploadId: string, by = "bruce") {
  const u = reconcile(uploadRow(uploadId));
  if (u.state === "verifying" || u.state === "done") return uploadStatus(uploadId);
  if (u.state !== "open") throw new ContentError(409, `upload is ${u.state}`);
  if (Number(u.received) !== Number(u.size)) throw new ContentError(409, `only ${u.received} of ${u.size} bytes arrived`, { received: Number(u.received) });
  db.prepare("update uploads set state = 'verifying', updated_at = ? where id = ?").run(now(), uploadId);
  verify(uploadId, by).catch((e) => {
    db.prepare("update uploads set state = 'failed', error = ?, updated_at = ? where id = ?").run(String(e?.message ?? e).slice(0, 300), now(), uploadId);
  });
  return uploadStatus(uploadId);
}

async function verify(uploadId: string, by: string) {
  const u = uploadRow(uploadId);
  const p = get(u.project_id);
  const ref = needFolder(p);
  const partAbs = F.inRoot(u.root_id, u.part).abs;
  const size = statSync(partAbs).size;
  if (size !== Number(u.size)) throw new Error(`size on disk is ${size}, expected ${u.size}`);
  const { sha256: sha, crc32: crc } = await F.fileDigest(partAbs);
  const dirRel = projectDir(ref, u.dir);
  // identical bytes already here? keep one file and link it (same name in this folder, or any asset of this project)
  const same = F.existing(u.root_id, dirRel, u.name);
  let twin: Row | undefined;
  if (same && same.size === size) {
    const known = db.prepare("select * from assets where root_id = ? and rel = ?").get(u.root_id, same.rel) as Row | undefined;
    const theirSha = known?.sha256 ?? (await F.fileSha256(same.abs));
    if (theirSha === sha) twin = { root_id: u.root_id, rel: same.rel };
  }
  if (!twin) twin = db.prepare("select a.* from assets a join links l on l.asset_id = a.id where l.project_id = ? and a.sha256 = ? limit 1").get(u.project_id, sha) as Row | undefined;
  let asset: AssetOut, finalRel: string, deduped = 0;
  if (twin && assetAbsOrNull(twin)) {
    F.discardPart(u.root_id, u.part);
    asset = registerAsset(twin.root_id, twin.rel, by, { size, sha256: sha, crc32: crc, crcKey: crcKey(statSync(assetAbsOrNull(twin)!)) });
    finalRel = twin.rel;
    deduped = 1;
  } else {
    const fin = F.finishPart(u.root_id, u.part, dirRel, u.name);
    const st = statSync(fin.abs);
    if (st.size !== size) throw new Error(`after moving into place the file is ${st.size} bytes, expected ${size}`);
    asset = registerAsset(u.root_id, fin.rel, by, { size, sha256: sha, crc32: crc, crcKey: crcKey(st) });
    finalRel = fin.rel;
    F.appendManifest(ref, { path: fin.rel.slice(ref.folder.length + 1), status: `uploaded ${now().slice(0, 10)} · ${size} bytes · sha256 ${sha.slice(0, 16)}`, source: `${by} via ${config.instance.product}` });
  }
  link(asset.id, "project", u.project_id, u.project_id, by);
  db.prepare("update uploads set state = 'done', asset_id = ?, final_rel = ?, sha256 = ?, deduped = ?, updated_at = ? where id = ?").run(asset.id, finalRel, sha, deduped, now(), uploadId);
  touch(u.project_id);
  log(by, "upload.done", u.project_id, deduped
    ? `${p.code}: ${u.name} was already in the project — linked the existing file, no copy made`
    : `${p.code}: uploaded ${finalRel.split("/").pop()} (${(size / 1e6).toFixed(1)} MB) to ${finalRel.slice(ref.folder.length + 1)}`);
}

export function abortUpload(uploadId: string, by = "bruce") {
  const u = uploadRow(uploadId);
  if (u.state === "done") throw new ContentError(409, "that upload already finished");
  F.discardPart(u.root_id, u.part);
  db.prepare("update uploads set state = 'aborted', updated_at = ? where id = ?").run(now(), uploadId);
  log(by, "upload.discard", u.project_id, `discarded the partial upload of ${u.name}`);
  return uShape(uploadRow(uploadId));
}

// ── Editor share links ─────────────────────────────────
const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const sShape = (r: Row) => ({
  id: r.id as string, projectId: r.project_id as string, assetIds: J<string[]>(r.asset_ids, []), includeComments: !!r.include_comments,
  note: r.note as string, createdBy: r.created_by as string, createdAt: r.created_at as string, expiresAt: r.expires_at as string,
  revokedAt: r.revoked_at as string | null, lastAccessAt: r.last_access_at as string | null, accessCount: Number(r.access_count),
});
export type Share = ReturnType<typeof sShape>;
export const shares = (projectId: string) => (db.prepare("select * from shares where project_id = ? order by created_at desc").all(projectId) as Row[]).map(sShape);

export function createShare(projectId: string, input: any, by = "bruce") {
  const p = get(projectId);
  const linked = new Set(projectAssets(projectId).map((a) => a.id));
  const assetIds = [...new Set((Array.isArray(input?.assetIds) ? input.assetIds : []).map(String))] as string[];
  for (const a of assetIds) if (!linked.has(a)) throw bad("only this project's own assets can be shared");
  const days = Math.min(30, Math.max(1, Math.round(Number(input?.days) || 14)));
  const token = randomBytes(32).toString("base64url");
  const id = newId(), t = now();
  db.prepare("insert into shares (id, token_hash, project_id, asset_ids, include_comments, note, created_by, created_at, expires_at) values (?,?,?,?,?,?,?,?,?)")
    .run(id, hashToken(token), projectId, JSON.stringify(assetIds), input?.includeComments === false ? 0 : 1, str(input?.note, 2000), by, t, new Date(Date.now() + days * 864e5).toISOString());
  log(by, "share.create", projectId, `${p.code}: created an editor link (${assetIds.length} file${assetIds.length === 1 ? "" : "s"}, ${days} day${days === 1 ? "" : "s"})`);
  // the token is only ever returned here; the database keeps its hash
  return { share: sShape(db.prepare("select * from shares where id = ?").get(id) as Row), path: `/os/share/${token}` };
}
export function revokeShare(shareId: string, by = "bruce") {
  const r = db.prepare("select * from shares where id = ?").get(shareId) as Row | undefined;
  if (!r) throw notFound("share");
  if (!r.revoked_at) {
    db.prepare("update shares set revoked_at = ? where id = ?").run(now(), shareId);
    log(by, "share.revoke", r.project_id, `${get(r.project_id).code}: revoked an editor link`);
  }
  return sShape(db.prepare("select * from shares where id = ?").get(shareId) as Row);
}
export function shareByToken(token: string): { share: Share; state: "ok" | "expired" | "revoked" } | null {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const r = db.prepare("select * from shares where token_hash = ?").get(hashToken(token)) as Row | undefined;
  if (!r) return null;
  const s = sShape(r);
  return { share: s, state: s.revokedAt ? "revoked" : Date.parse(s.expiresAt) < Date.now() ? "expired" : "ok" };
}
export function touchShare(s: Share, what: string) {
  db.prepare("update shares set last_access_at = ?, access_count = access_count + 1 where id = ?").run(now(), s.id);
  if (what !== "page") log("editor", "share.download", s.projectId, `${get(s.projectId).code}: editor link downloaded ${what}`);
}
// Only what the link was made for: this project's script, its open notes (if included) and the listed files.
export function shareBundle(s: Share) {
  const p = get(s.projectId);
  const ref = refOf(p);
  let text = "";
  try { if (ref) text = F.readScript(ref).text; } catch {}
  if (ref && text) placeAll(p.id, text);
  const allowed = new Set(s.assetIds);
  const notes = s.includeComments
    ? comments(p.id).filter((c) => c.status === "open").map((c) => ({ ...c, assets: c.assets.filter((a) => allowed.has(a.id)) }))
    : [];
  const files = s.assetIds.map((id) => { try { return aShape(assetRow(id)); } catch { return null; } }).filter((a): a is AssetOut => !!a);
  return { project: p, text, notes, files, folder: p.folder };
}
export function shareAsset(s: Share, assetId: string) {
  if (!s.assetIds.includes(assetId)) throw notFound("file");
  return { abs: assetAbs(assetId), asset: aShape(assetRow(assetId)) };
}

// ── What changed ───────────────────────────────────────
export function activity(limit = 80, projectId?: string) {
  const rows = projectId
    ? db.prepare("select * from audit where project_id = ? order by id desc limit ?").all(projectId, limit)
    : db.prepare("select * from audit order by id desc limit ?").all(limit);
  return (rows as Row[]).map((r) => ({ id: Number(r.id), at: r.at as string, actor: r.actor as string, action: r.action as string, projectId: r.project_id as string | null, detail: r.detail as string }));
}

// ── One project, everything the page needs ─────────────
export function detail(id: string) {
  const p = get(id);
  const folder = folderInfo(p);
  let script: { text: string; sha: string; exists: boolean; mtime: string | null } | null = null;
  let scriptError: string | null = null;
  if (folder?.exists) {
    try { script = F.readScript(refOf(p)!); placeAll(id, script.text); } catch (e: any) { scriptError = e.message; }
  } else if (folder) scriptError = folder.mounted ? `the folder “${folder.folder}” isn't there any more — relink it` : `${folder.rootName} is offline (NAS not mounted)`;
  return {
    project: p, folder, script, scriptError,
    comments: comments(id), needs: needs(id), assets: projectAssets(id), shares: shares(id), drafts: drafts(id),
    uploads: uploads(id), activity: activity(30, id), deletable: !keeps(id).length,
  };
}

// What an agent gets for one project: enough to write, comment and suggest — no share tokens, no uploads.
export function agentView(id: string) {
  const d = detail(id);
  return {
    project: d.project, folder: d.folder ? { root: d.folder.rootName, folder: d.folder.folder, exists: d.folder.exists } : null,
    script: d.script ? { text: d.script.text, sha: d.script.sha } : null, scriptError: d.scriptError,
    comments: d.comments.map((c) => ({ id: c.id, quote: c.quote, state: c.state, body: c.body, status: c.status, author: c.author, files: c.assets.map((a) => a.name) })),
    needs: d.needs.map((n) => ({ id: n.id, kind: n.kind, label: n.label, owner: n.owner, status: n.status, suggestedBy: n.suggestedBy, file: n.asset?.name ?? null })),
    drafts: d.drafts.map((x) => ({ id: x.id, author: x.author, state: x.state, createdAt: x.createdAt, note: x.note })),
    clips: clipsOf(id).map((c) => ({ id: c.id, title: c.title, roll: c.roll, again: c.again, takes: c.takes.map((t) => t.name) })),
  };
}
// Agents move the work along and hand things to the owner; status, publishing and the script itself stay his.
export function agentUpdate(id: string, input: any, agent: string) {
  const allowed: any = {};
  for (const k of ["nextAction", "blocker", "waitingOn"]) if (typeof input?.[k] === "string") allowed[k] = input[k];
  if (!Object.keys(allowed).length) throw bad("agents can set nextAction, blocker and waitingOn");
  return update(id, allowed, agent);
}

// ── Storage health: roots, folder mappings and what doesn't add up ──
export function storage() {
  const roots = config.content.roots.map((r) => {
    const mounted = F.mounted(r);
    return { id: r.id, name: r.name, path: r.path, platform: r.platform, mounted, freeBytes: mounted ? F.freeBytes(r.path) : null };
  });
  const projects = list({ archived: true }).map((p) => ({ id: p.id, code: p.code, title: p.title, archived: !!p.archivedAt, folder: folderInfo(p) }));
  const missing = (db.prepare("select * from assets").all() as Row[]).filter((a) => !assetAbsOrNull(a)).map((a) => {
    const uses = (db.prepare("select distinct p.code from links l join projects p on p.id = l.project_id where l.asset_id = ?").all(a.id) as Row[]).map((r) => r.code as string);
    return { ...aShape(a), usedBy: uses };
  });
  const stalled = (db.prepare("select id from uploads where state in ('open','failed','verifying')").all() as Row[]).map((r) => uploadStatus(r.id));
  const orphaned = (db.prepare("select c.id, c.quote, c.body, p.code, p.id pid from comments c join projects p on p.id = c.project_id where c.anchor_state = 'orphaned' and c.status = 'open'").all() as Row[])
    .map((r) => ({ id: r.id as string, quote: r.quote as string, body: r.body as string, code: r.code as string, projectId: r.pid as string }));
  return { roots, projects, missing, stalled, orphaned, maxUploadBytes: config.content.maxUploadBytes };
}

// ── One-time move from data/content.json (the old OP-NN episode list) ──
function migrate() {
  if ((db.prepare("select v from meta where k = 'migrated_content_json'").get() as Row | undefined)?.v) return;
  const old = join(DATA, "content.json");
  if (existsSync(old)) {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    copyFileSync(old, join(DATA, `content.json.pre-sqlite-${stamp}`));
    const STAGE: Record<string, string> = { idea: "idea", script: "script", shoot: "ready-to-record", edit: "rough-cut", publish: "ready-to-publish" };
    const eps = J<any[]>(readFileSync(old, "utf8"), []);
    db.exec("begin");
    try {
      for (const e of eps) {
        if (db.prepare("select 1 from projects where id = ?").get(e.id)) continue;
        const fields: Fields = { outcome: e.outcome ?? "", context: e.context ?? "", constraints: e.constraints ?? "", notes: e.notes ?? "", shipDate: e.shipDate ?? null };
        db.prepare("insert into projects (id, platform, code, title, status, fields, created_at, updated_at) values (?, 'youtube', ?,?,?,?,?,?)")
          .run(e.id, e.op || "OP-??", e.title || "Untitled", STAGE[e.stage] ?? "idea", JSON.stringify(fields), e.updatedAt ?? now(), e.updatedAt ?? now());
        for (const path of Array.isArray(e.assets) ? e.assets : []) {
          const aid = newId();
          db.prepare("insert or ignore into assets (id, root_id, rel, name, kind, added_by, created_at) values (?, 'library', ?,?,?, 'bruce', ?)")
            .run(aid, String(path), String(path).split("/").pop() ?? "", library.typeOf(String(path)), now());
          const a = db.prepare("select id from assets where root_id = 'library' and rel = ?").get(path) as Row;
          db.prepare("insert or ignore into links (asset_id, target_type, target_id, project_id, by, created_at) values (?, 'project', ?, ?, 'bruce', ?)").run(a.id, e.id, e.id, now());
        }
      }
      db.prepare("insert into meta (k, v) values ('migrated_content_json', ?)").run(now());
      db.exec("commit");
    } catch (err) { db.exec("rollback"); throw err; }
    log("system", "migrate", null, `moved ${eps.length} episode${eps.length === 1 ? "" : "s"} from content.json (backup: content.json.pre-sqlite-${stamp})`);
  } else {
    db.prepare("insert into meta (k, v) values ('migrated_content_json', ?)").run(now());
  }
}
migrate();

// Uploads that were mid-verify when the server stopped go back to "open" so they can be completed again.
db.prepare("update uploads set state = 'open' where state = 'verifying'").run();
