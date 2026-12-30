// Pages: Notion-style pages and databases, the owner's own (src/lib/pages-model.ts holds the shapes and the rules; the
// UI is src/views/pages/; AGENTS.md §6o). App-owned: data/pages.sqlite, mode 600.
//   pages   every page: an ordinary page, a database (kind "db": its schema), or a database's row (db = that database).
//           body is the blocks (JSON, cleaned), vals a row's property values (JSON, cleaned against its database).
//           rev counts writes: an edit names the rev it started from, and a stale one gets 409 with the page as it is now,
//           so two tabs (or the owner and an agent) never silently undo each other.
//           Trash is soft: trashed_at + trash_root (the page the owner trashed); restore brings the whole subtree back,
//           "delete forever" removes it and takes its id out of every relation that pointed at it.
//   links   who points at whom (@-mentions, page links, relations): what "Linked from" shows. Rebuilt on every write.
//   search  a trigram index of titles and text, so any three letters find a page.
// Agents (AGENTS.md §6o) see only what the owner shares with them (pages.agents, inherited by everything inside) and
// their own "From <agent>" page; they add pages and rows there, and edit only what they made (made_by).
// Nothing here talks to the network or the filesystem beyond the database file.
import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./config.ts";
import { blocksToMarkdown, markdownBlocks, parseDate } from "../src/lib/notion-md.ts";
import {
  between, bodyFacts, cleanBlocks, cleanIcon, cleanSchema, cleanTitle, cleanValues, COVERS, isId, LIMITS, newId, newSchema,
  plainText, titleProp, type Block, type Linked, type Page, type PageKind, type PageNode, type Prop, type Row, type Schema, type Values,
} from "../src/lib/pages-model.ts";

type Rec = Record<string, any>;
const fail = (code: number, message: string, extra?: Rec) => Object.assign(new Error(message), { code, extra });
const now = () => new Date().toISOString();
const MAX_BODY_JSON = 4_000_000;

// ── storage ──────────────────────────────────────────────
mkdirSync(DATA, { recursive: true });
const FILE = join(DATA, "pages.sqlite");
if (!existsSync(FILE)) writeFileSync(FILE, "", { mode: 0o600 }); else chmodSync(FILE, 0o600);
const db = new DatabaseSync(FILE);
db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000; pragma foreign_keys = on;");
db.exec(`
  create table if not exists pages (
    id text primary key, parent text, db text, kind text not null default 'page',
    title text not null default '', icon text not null default '', cover text, fav integer not null default 0,
    sort real not null default 0, vals text not null default '{}', body text not null default '[]', schema text,
    rev integer not null default 1, by text not null default 'owner', source text,
    created_at text not null, updated_at text not null, trashed_at text, trash_root text);
  create index if not exists pages_parent on pages(parent, sort);
  create index if not exists pages_db on pages(db, sort);
  create index if not exists pages_trash on pages(trash_root);
  create table if not exists links (from_id text not null, to_id text not null, primary key (from_id, to_id));
  create index if not exists links_to on links(to_id);
  create virtual table if not exists search using fts5(id unindexed, title, text, tokenize='trigram');
`);
// v2: sharing with agents, and who made a page (by is who edited it last)
if (Number((db.prepare("pragma user_version").get() as Rec).user_version) < 2) {
  const cols = (db.prepare("pragma table_info(pages)").all() as Rec[]).map((c) => c.name);
  if (!cols.includes("agents")) db.exec("alter table pages add column agents integer not null default 0");
  if (!cols.includes("made_by")) db.exec("alter table pages add column made_by text not null default 'owner'");
  db.exec("update pages set made_by = by where made_by = 'owner' and by != 'owner'");
}
// v3: a page kept in step with something outside Pages (School's classes and assignments): its key there
if (Number((db.prepare("pragma user_version").get() as Rec).user_version) < 3) {
  const cols = (db.prepare("pragma table_info(pages)").all() as Rec[]).map((c) => c.name);
  if (!cols.includes("ext")) db.exec("alter table pages add column ext text");
  db.exec("create unique index if not exists pages_ext on pages(ext) where ext is not null");
}
// v4: a page can belong to a project (server/projects.ts): it's listed under that project while the OS is scoped to it
if (Number((db.prepare("pragma user_version").get() as Rec).user_version) < 4) {
  const cols = (db.prepare("pragma table_info(pages)").all() as Rec[]).map((c) => c.name);
  if (!cols.includes("project")) db.exec("alter table pages add column project text");
  db.exec("create index if not exists pages_project on pages(project) where project is not null");
}
db.exec("pragma user_version = 4");

const tx = <T>(fn: () => T): T => {
  db.exec("begin immediate");
  try { const r = fn(); db.exec("commit"); return r; } catch (e) { db.exec("rollback"); throw e; }
};
const one = (sql: string, ...a: any[]) => db.prepare(sql).get(...a) as Rec | undefined;
const all = (sql: string, ...a: any[]) => db.prepare(sql).all(...a) as Rec[];
const run = (sql: string, ...a: any[]) => db.prepare(sql).run(...a);
const parse = <T>(s: string | null | undefined, fallback: T): T => { if (!s) return fallback; try { return JSON.parse(s) as T; } catch { return fallback; } };

const live = (id: string) => one("select * from pages where id = ? and trashed_at is null", id);
// a project id (server/projects.ts ID); the agent routes turn a name into one first (server/index.ts projectRef)
const projectOf = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(v)) throw fail(400, "project must be a project id");
  return v;
};
const must = (id: string) => { if (!isId(id)) throw fail(404, "no such page"); const r = live(id); if (!r) throw fail(404, "no such page"); return r; };
const schemaOf = (r: Rec): Schema => cleanSchema(parse(r.schema, newSchema()));
const dbRow = (id: string) => { const r = must(id); if (r.kind !== "db") throw fail(400, "that page isn't a database"); return r; };

// ── reading ──────────────────────────────────────────────
const node = (r: Rec): PageNode => ({ id: r.id, parent: r.parent ?? null, kind: r.kind as PageKind, title: r.title, icon: r.icon, fav: !!r.fav, sort: r.sort, updatedAt: r.updated_at, ...(r.source ? { source: r.source } : {}), ...(r.agents ? { agents: true } : {}), ...(r.made_by && r.made_by !== "owner" && r.made_by !== "sync" ? { madeBy: r.made_by } : {}), ...(r.ext ? { synced: true } : {}), ...(r.project ? { project: r.project } : {}) });
/** A row's values, read back against its database's current properties (a removed property's values don't show). */
const rowOut = (r: Rec, props: Prop[]): Row => ({ id: r.id, title: r.title, icon: r.icon, values: cleanValues(props, parse(r.vals, {})), sort: r.sort, createdAt: r.created_at, updatedAt: r.updated_at, by: r.by, ...(r.ext ? { synced: true } : {}) });
const rowsOf = (dbId: string, props: Prop[]) => all("select * from pages where db = ? and trashed_at is null order by sort", dbId).map((r) => rowOut(r, props));

/** The page tree: every page and database (rows aren't in it; they live in their database). */
export function tree(): { pages: PageNode[]; trash: number } {
  return {
    pages: all("select * from pages where db is null and trashed_at is null order by sort").map(node),
    trash: Number(one("select count(*) n from pages where trashed_at is not null and trash_root = id")?.n ?? 0),
  };
}

/** The databases a schema's relations, linked-from columns and rollups reach, with their rows (`self` is left out: the
 *  caller has those rows already, unless `withSelf`). */
function linkedFor(schema: Schema, self: string, withSelf = false): Record<string, Linked> {
  const out: Record<string, Linked> = {};
  for (const p of schema.props) {
    const other = p.type === "relation" ? p.to : p.type === "backrel" ? p.from : undefined;
    if (!other || out[other] || (other === self && !withSelf)) continue;
    const o = live(other);
    if (!o || o.kind !== "db") continue;
    const os = schemaOf(o);
    out[other] = { title: o.title, icon: o.icon, schema: os, rows: rowsOf(other, os.props) };
  }
  return out;
}

/** One page in full. A database comes with its rows, and with the rows of every database its relations reach; a row
 *  comes with its database's properties (and the same linked rows), so its fields can be shown and edited. */
export function get(id: string): Page {
  const r = must(id);
  const parentDb = r.db ? live(r.db) : null;
  const parentSchema = parentDb ? schemaOf(parentDb) : null;
  const values = parentSchema ? cleanValues(parentSchema.props, parse(r.vals, {})) : {};
  const backlinks = all(
    `select p.id, p.title, p.icon, p.db from links l join pages p on p.id = l.from_id where l.to_id = ? and p.trashed_at is null and p.id != ? order by p.updated_at desc limit 200`, id, id,
  ).map((b) => ({ id: b.id, title: b.title, icon: b.icon, db: b.db ?? null }));
  const page: Page = {
    ...node(r), db: r.db ?? null, values, body: cleanBlocks(parse<Block[]>(r.body, [])), cover: r.cover ?? null, rev: r.rev, by: r.by, createdAt: r.created_at, backlinks,
  };
  if (r.kind === "db") {
    const schema = schemaOf(r);
    page.schema = schema;
    page.rows = rowsOf(id, schema.props);
    const linked = linkedFor(schema, id);
    if (Object.keys(linked).length) page.linked = linked;
  }
  if (parentDb && parentSchema) {
    page.table = { id: parentDb.id, title: parentDb.title, icon: parentDb.icon, schema: parentSchema };
    const linked = linkedFor(parentSchema, parentDb.id, true);
    if (Object.keys(linked).length) page.linked = linked;
  }
  return page;
}

/** Several databases at once, for the inline database blocks on a page (each with its rows and linked rows). */
export function databases(ids: string[]) {
  const out: Record<string, Page> = {};
  for (const id of ids.filter(isId).slice(0, 30)) { const r = live(id); if (r?.kind === "db") out[id] = get(id); }
  return out;
}

/** Search titles and text. Under three letters, titles only. */
export function search(q: string, limit = 30) {
  const term = plainText(String(q ?? "")).trim().slice(0, 100);
  if (!term) return { results: [] };
  const rows = term.length >= 3
    ? all(`select s.id, snippet(search, 2, '«', '»', '…', 12) snip from search s where search match ? limit ?`, `"${term.replace(/"/g, '""')}"`, limit * 2)
    : all(`select id, '' snip from pages where trashed_at is null and title like ? escape '\\' limit ?`, `%${term.replace(/[\\%_]/g, (c) => "\\" + c)}%`, limit * 2);
  const results: Rec[] = [];
  for (const s of rows) {
    const p = live(s.id);
    if (!p) continue;
    results.push({ id: p.id, title: p.title, icon: p.icon, kind: p.kind, db: p.db ?? null, snippet: s.snip ? plainText(s.snip).slice(0, 200) : "" });
    if (results.length >= limit) break;
  }
  return { results };
}

// ── writing ──────────────────────────────────────────────
function index(id: string) {
  const r = one("select * from pages where id = ?", id);
  run("delete from search where id = ?", id);
  run("delete from links where from_id = ?", id);
  if (!r) return;
  const facts = bodyFacts(cleanBlocks(parse<Block[]>(r.body, [])));
  const vals = parse<Values>(r.vals, {});
  const valueText = Object.values(vals).filter((v) => typeof v === "string").map((v) => plainText(v as string)).join(" ");
  run("insert into search (id, title, text) values (?, ?, ?)", id, r.title, `${valueText}\n${facts.text}`);
  const targets = new Set(facts.links);
  if (r.db) { const parentDb = live(r.db); if (parentDb) for (const p of schemaOf(parentDb).props) if (p.type === "relation") for (const t of (vals[p.id] as string[] | undefined) ?? []) targets.add(t); }
  for (const t of targets) if (t !== id) run("insert or ignore into links (from_id, to_id) values (?, ?)", id, t);
}
const lastSort = (sql: string, ...a: any[]) => Number(one(sql, ...a)?.s ?? 0);
const sortAfter = (siblingsSql: string, siblingArgs: (string | null)[], after?: string, before?: string): number => {
  const sibs = all(siblingsSql, ...siblingArgs).map((s) => ({ id: s.id as string, sort: s.sort as number }));
  if (after) { const i = sibs.findIndex((s) => s.id === after); if (i >= 0) return between(sibs[i].sort, sibs[i + 1]?.sort); }
  if (before) { const i = sibs.findIndex((s) => s.id === before); if (i >= 0) return between(sibs[i - 1]?.sort, sibs[i].sort); }
  return (sibs.length ? sibs[sibs.length - 1].sort : 0) + 1;
};
const TREE_SIBS = "select id, sort from pages where db is null and trashed_at is null and parent is ? order by sort";
const ROW_SIBS = "select id, sort from pages where db = ? and trashed_at is null order by sort";
const by = (who?: string) => (who && /^[a-z0-9_-]{1,40}$/i.test(who) ? who.toLowerCase() : "owner");

/** A new page or database. { parent?, kind?: "page" | "db", title?, icon?, after?, before?, body?, schema? } */
export function create(input: Rec, who?: string): Page {
  const x = input && typeof input === "object" ? input : {};
  const kind: PageKind = x.kind === "db" ? "db" : "page";
  let parent: string | null = null;
  if (x.parent != null) { const p = must(String(x.parent)); if (p.db) throw fail(400, "a page can't go inside a database row's place; open the row and link it instead"); parent = p.id; }
  if (Number(one("select count(*) n from pages")?.n ?? 0) > 100_000) throw fail(409, "this workspace is full");
  const id = newId(), t = now();
  const sort = sortAfter(TREE_SIBS, [parent], isId(x.after) ? x.after : undefined, isId(x.before) ? x.before : undefined);
  const body = cleanBlocks(x.body);
  const schema = kind === "db" ? (x.schema ? cleanSchema(x.schema) : newSchema()) : null;
  tx(() => {
    run(`insert into pages (id, parent, db, kind, title, icon, cover, sort, body, schema, by, made_by, source, project, created_at, updated_at) values (?, ?, null, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, parent, kind, cleanTitle(x.title), cleanIcon(x.icon), COVERS.includes(x.cover) ? x.cover : null, sort, JSON.stringify(body), schema ? JSON.stringify(schema) : null, by(who), by(who), typeof x.source === "string" ? x.source.slice(0, 40) : null, projectOf(x.project), t, t);
    index(id);
  });
  return get(id);
}

/** A new row in a database. { title?, icon?, values?, body?, after?, before? } */
export function createRow(dbId: string, input: Rec, who?: string): Row & { rev: number } {
  const d = dbRow(dbId);
  const x = input && typeof input === "object" ? input : {};
  if (Number(one("select count(*) n from pages where db = ? and trashed_at is null", dbId)?.n ?? 0) >= LIMITS.rows) throw fail(409, `a database holds at most ${LIMITS.rows} rows`);
  const schema = schemaOf(d);
  const values = relationsChecked(schema.props, cleanValues(schema.props, x.values));
  const id = newId(), t = now();
  const sort = sortAfter(ROW_SIBS, [dbId], isId(x.after) ? x.after : undefined, isId(x.before) ? x.before : undefined);
  tx(() => {
    run(`insert into pages (id, parent, db, kind, title, icon, sort, vals, body, by, made_by, created_at, updated_at) values (?, null, ?, 'page', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, dbId, cleanTitle(x.title), cleanIcon(x.icon), sort, JSON.stringify(values), JSON.stringify(cleanBlocks(x.body)), by(who), by(who), t, t);
    index(id);
    touch(dbId);
  });
  const r = one("select * from pages where id = ?", id)!;
  return { ...rowOut(r, schema.props), rev: r.rev };
}
/** Relation values may only name live rows of the database the relation points at. */
function relationsChecked(props: Prop[], values: Values): Values {
  for (const p of props) {
    if (p.type !== "relation" || !Array.isArray(values[p.id])) continue;
    const ids = values[p.id] as string[];
    if (!ids.length) continue;
    const ok = new Set(all(`select id from pages where db = ? and trashed_at is null and id in (${ids.map(() => "?").join(",")})`, p.to, ...ids).map((r) => r.id));
    values[p.id] = ids.filter((i) => ok.has(i));
  }
  return values;
}
const touch = (id: string) => run("update pages set updated_at = ? where id = ?", now(), id);

/** Edit a page, a database or a row. { rev?, title?, icon?, cover?, fav?, body?, values?, schema? }. With `rev`, a stale
 *  edit is refused (409, `current` = the page as it is now). `values` merge into a row's values (null clears one). */
export function update(id: string, input: Rec, who?: string): Page {
  const r = must(id);
  const x = input && typeof input === "object" ? input : {};
  if (x.rev !== undefined && Number(x.rev) !== r.rev) throw fail(409, "this page changed somewhere else", { current: get(id) });
  const set: string[] = [], args: any[] = [];
  const put = (col: string, v: any) => { set.push(`${col} = ?`); args.push(v); };
  if ("title" in x && r.ext && r.db && cleanTitle(x.title) !== r.title) throw fail(403, `this row comes from ${r.source === "school" ? "School" : r.source === "music" ? "Music" : r.source} and keeps its name from there`);
  if ("title" in x) put("title", cleanTitle(x.title));
  if ("icon" in x) put("icon", cleanIcon(x.icon));
  if ("cover" in x) put("cover", COVERS.includes(x.cover) ? x.cover : null);
  if ("fav" in x) put("fav", x.fav ? 1 : 0);
  if ("project" in x) { if (r.db) throw fail(400, "a row belongs to its database's project; set it on the database"); put("project", projectOf(x.project)); }
  if ("agents" in x) { if (r.db) throw fail(400, "a row is shared along with its database"); if (who) throw fail(403, "only the owner shares pages with agents"); put("agents", x.agents ? 1 : 0); }
  if ("body" in x) {
    const s = JSON.stringify(cleanBlocks(x.body));
    if (s.length > MAX_BODY_JSON) throw fail(413, "this page is too long; split it into a few pages");
    put("body", s);
  }
  let twins: Prop[] = [];
  if ("schema" in x) {
    if (r.kind !== "db") throw fail(400, "only a database has properties");
    const before = schemaOf(r);
    const schema = cleanSchema(x.schema);
    // a synced database keeps its synced properties: they can be hidden in a view, not removed or changed
    for (const lp of before.props.filter((p) => p.locked)) {
      const i = schema.props.findIndex((p) => p.id === lp.id);
      if (i < 0) schema.props.push(lp); else schema.props[i] = { ...lp, name: schema.props[i].name };
    }
    // a relation added with "show on the other database too" gets a "Linked from" column there
    const added = schema.props.filter((p) => p.type === "relation" && !before.props.some((q) => q.id === p.id));
    const asked = new Set(Array.isArray(x.schema?.props) ? x.schema.props.filter((p: Rec) => p?.twin === true && isId(p?.id)).map((p: Rec) => p.id) : []);
    twins = added.filter((p) => asked.has(p.id) && p.to !== id);
    for (const p of schema.props) if (p.type === "relation" && p.to && p.to !== id) { const t = live(p.to); if (!t || t.kind !== "db") throw fail(400, `"${p.name}" links to a database that isn't there`); }
    put("schema", JSON.stringify(schema));
  }
  if ("values" in x) {
    if (!r.db) throw fail(400, "only a database row has property values");
    const d = live(r.db);
    if (!d) throw fail(404, "that row's database is gone");
    const props = schemaOf(d).props;
    const merged: Rec = { ...parse<Rec>(r.vals, {}) };
    const incoming = x.values && typeof x.values === "object" ? (x.values as Rec) : {};
    for (const p of props) if (p.locked && p.id in incoming) throw fail(403, `"${p.name}" comes from ${r.source ?? "another app"} and can't be changed here`);
    for (const [k, v] of Object.entries(incoming)) if (v === null) delete merged[k]; else merged[k] = v;
    put("vals", JSON.stringify(relationsChecked(props, cleanValues(props, merged))));
  }
  if (!set.length) return get(id);
  put("rev", r.rev + 1);
  put("updated_at", now());
  put("by", by(who)); // the owner's edits say so too ("owner"), so "last edited by" is never stale
  tx(() => {
    run(`update pages set ${set.join(", ")} where id = ?`, ...args, id);
    for (const p of twins) {
      const t = live(p.to!)!;
      const ts = schemaOf(t);
      if (!ts.props.some((q) => q.type === "backrel" && q.from === id && q.via === p.id)) {
        ts.props.push({ id: newId(), name: r.title || "Linked from", type: "backrel", from: id, via: p.id });
        run("update pages set schema = ?, rev = rev + 1, updated_at = ? where id = ?", JSON.stringify(cleanSchema(ts)), now(), t.id);
      }
    }
    index(id);
    if (r.db) touch(r.db);
  });
  return get(id);
}

/** Move a page in the tree ({ parent, after?, before? }) or a row within its database ({ after?, before? }). */
export function move(id: string, input: Rec): { ok: true; sort: number; parent: string | null } {
  const r = must(id);
  const x = input && typeof input === "object" ? input : {};
  const after = isId(x.after) ? x.after : undefined, before = isId(x.before) ? x.before : undefined;
  if (r.db) {
    const sort = sortAfter(ROW_SIBS.replace("order by sort", "and id != ? order by sort"), [r.db, id], after, before);
    run("update pages set sort = ? where id = ?", sort, id);
    return { ok: true, sort, parent: null };
  }
  let parent: string | null = r.parent ?? null;
  if ("parent" in x) {
    if (x.parent === null) parent = null;
    else {
      const p = must(String(x.parent));
      if (p.db) throw fail(400, "a page can't go inside a database row");
      for (let at: Rec | undefined = p; at; at = at.parent ? one("select id, parent from pages where id = ?", at.parent) : undefined)
        if (at.id === id) throw fail(400, "a page can't go inside itself");
      parent = p.id;
    }
  }
  const sort = sortAfter(TREE_SIBS.replace("order by sort", "and id != ? order by sort"), [parent, id], after, before);
  run("update pages set parent = ?, sort = ? where id = ?", parent, sort, id);
  return { ok: true, sort, parent };
}

/** Everything under a page: its child pages, theirs, and the rows of any database among them. */
function subtree(id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) {
    for (const c of all("select id from pages where (parent = ? or db = ?) and trashed_at is null", out[i], out[i])) if (!out.includes(c.id)) out.push(c.id);
  }
  return out;
}
/** To the trash, with everything under it. */
export function trash(id: string) {
  const r = must(id);
  const ids = subtree(id), t = now();
  tx(() => { for (const p of ids) run("update pages set trashed_at = ?, trash_root = ? where id = ?", t, id, p); if (r.db) touch(r.db); });
  return { ok: true, trashed: ids.length };
}
export function trashList() {
  return { trash: all("select * from pages where trashed_at is not null and trash_root = id order by trashed_at desc limit 500").map((r) => ({ ...node(r), db: r.db ?? null, trashedAt: r.trashed_at })) };
}
/** Back out of the trash, as it was. A page whose parent is gone comes back at the top; a row whose database is gone can't. */
export function restore(id: string) {
  if (!isId(id)) throw fail(404, "no such page");
  const r = one("select * from pages where id = ? and trash_root = id", id);
  if (!r) throw fail(404, "that isn't in the trash");
  if (r.db && !live(r.db)) throw fail(409, "its database is in the trash too: restore the database first");
  tx(() => {
    run("update pages set trashed_at = null, trash_root = null where trash_root = ?", id);
    if (r.parent && !live(r.parent)) run("update pages set parent = null where id = ?", id);
  });
  return get(id);
}
/** Gone for good, with everything trashed along with it; relations that pointed at its rows let go of them. */
export function purge(id: string) {
  if (!isId(id)) throw fail(404, "no such page");
  const ids = all("select id from pages where trash_root = ?", id).map((r) => r.id as string);
  if (!ids.length) throw fail(404, "that isn't in the trash");
  const gone = new Set(ids);
  tx(() => {
    for (const p of ids) { run("delete from pages where id = ?", p); run("delete from search where id = ?", p); run("delete from links where from_id = ? or to_id = ?", p, p); }
    // rows elsewhere that linked to a purged row drop it from their relation values
    for (const row of all("select id, vals from pages where db is not null and vals like '%\"%' and trashed_at is null")) {
      const v = parse<Rec>(row.vals, {});
      let changed = false;
      for (const k of Object.keys(v)) if (Array.isArray(v[k]) && v[k].some((x: string) => gone.has(x))) { v[k] = v[k].filter((x: string) => !gone.has(x)); changed = true; }
      if (changed) run("update pages set vals = ?, rev = rev + 1 where id = ?", JSON.stringify(v), row.id);
    }
  });
  return { ok: true, deleted: ids.length };
}
export function emptyTrash() {
  const roots = all("select id from pages where trashed_at is not null and trash_root = id").map((r) => r.id as string);
  for (const id of roots) purge(id);
  return { ok: true, deleted: roots.length };
}

/** A copy of a page (and everything under it), next to it. Rows and relations inside the copy point at the copy. */
export function duplicate(id: string, who?: string): Page {
  const r = must(id);
  if (r.db) {
    const row = createRow(r.db, { title: `${r.title} (copy)`.slice(0, LIMITS.title), icon: r.icon, values: parse(r.vals, {}), body: parse(r.body, []), after: id }, who);
    return get(row.id);
  }
  const ids = subtree(id);
  const map = new Map(ids.map((p) => [p, newId()]));
  const swap = (s: string) => s.replace(/[a-z0-9]{12}/g, (m) => map.get(m) ?? m); // ids inside bodies, values, schemas
  const t = now();
  tx(() => {
    for (const p of ids) {
      const src = one("select * from pages where id = ?", p)!;
      const parent = p === id ? (src.parent ?? null) : (src.parent ? map.get(src.parent) ?? src.parent : null);
      const sort = p === id ? sortAfter(TREE_SIBS, [parent], id) : src.sort;
      run(`insert into pages (id, parent, db, kind, title, icon, cover, fav, sort, vals, body, schema, by, source, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, null, ?, ?)`,
        map.get(p)!, parent, src.db ? map.get(src.db) ?? src.db : null, src.kind, p === id ? `${src.title} (copy)`.slice(0, LIMITS.title) : src.title, src.icon, src.cover, sort,
        swap(src.vals), swap(src.body), src.schema ? swap(src.schema) : null, by(who), t, t);
    }
    for (const p of ids) index(map.get(p)!);
  });
  return get(map.get(id)!);
}

/** What the title bar's search and the @-menu offer before you type: recently edited pages and rows. (Changed in the
 *  same millisecond: the one made last first, so the order holds between loads.) */
export function recent(limit = 12) {
  return { recent: all("select id, title, icon, kind, db from pages where trashed_at is null order by updated_at desc, rowid desc limit ?", Math.min(50, limit)).map((r) => ({ id: r.id, title: r.title, icon: r.icon, kind: r.kind, db: r.db ?? null })) };
}

/** The importer's write (server/pages-import.ts): many pages, databases and rows in one transaction, all or nothing.
 *  Every part still goes through the same cleaning as an edit (blocks, schemas, values, relations to live rows only). */
export type ImportRow = { id: string; parent: string | null; db: string | null; kind: PageKind; title: string; icon?: string; body?: unknown; schema?: unknown; values?: unknown; sort: number; source: string };
export function bulkInsert(list: ImportRow[], who = "import"): { inserted: number } {
  if (list.length > 50_000) throw fail(413, "that's more than 50,000 pages in one import");
  if (count() + list.length > 100_000) throw fail(409, "this workspace would be over 100,000 pages");
  const t = now();
  tx(() => {
    const schemas = new Map<string, Schema>();
    for (const x of list) {
      if (!isId(x.id) || (x.parent !== null && !isId(x.parent)) || (x.db !== null && !isId(x.db))) throw fail(400, "a bad id in the import");
      const schema = x.kind === "db" ? cleanSchema(x.schema ?? newSchema()) : null;
      if (schema) schemas.set(x.id, schema);
      run(`insert into pages (id, parent, db, kind, title, icon, sort, vals, body, schema, by, source, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?)`,
        x.id, x.db ? null : x.parent, x.db, x.kind, cleanTitle(x.title), cleanIcon(x.icon), x.sort, JSON.stringify(cleanBlocks(x.body)), schema ? JSON.stringify(schema) : null, by(who), x.source.slice(0, 40), t, t);
    }
    // values once every row exists, so relations can be checked against them
    for (const x of list) {
      if (!x.db) continue;
      const schema = schemas.get(x.db) ?? (() => { const d = live(x.db!); return d ? schemaOf(d) : null; })();
      if (!schema) throw fail(400, "a row whose database isn't in the import");
      run("update pages set vals = ? where id = ?", JSON.stringify(relationsChecked(schema.props, cleanValues(schema.props, x.values))), x.id);
    }
    for (const x of list) index(x.id);
  });
  return { inserted: list.length };
}

/** Tests and the importer: how many pages there are (trash included). */
export const count = () => Number(one("select count(*) n from pages")?.n ?? 0);
export { titleProp };

// ── agents (AGENTS.md §6o) ───────────────────────────────
// What an agent may see: everything inside a page the owner shared with agents (a row with its database), and its own
// "From <agent>" page with what it filed there. The owner decides: a page the agent wrote inside a shared page goes
// private with it when the owner stops sharing. It reads pages as Markdown, adds pages and rows where it can see, and
// edits only what it made.
function visibleTo(agent: string, r: Rec | undefined): boolean {
  for (let at = r, n = 0; at && n < 64; n++) {
    if (at.agents || (at.source === "agent-inbox" && at.made_by === agent)) return true;
    const up = at.db ?? at.parent;
    at = up ? one("select id, parent, db, agents, made_by, source from pages where id = ? and trashed_at is null", up) : undefined;
  }
  return false;
}
const seeable = (agent: string, id: string) => { if (!isId(id)) throw fail(404, "no such page"); const r = live(id); if (!r || !visibleTo(agent, r)) throw fail(404, "no such page, or it isn't shared with agents"); return r; };
const titleOf = (agent: string) => (id: string) => { const r = live(id); return r && visibleTo(agent, r) ? r.title || "Untitled" : "a private page"; };
/** A row's values with property names as keys and readable values (option names, linked rows' titles). */
function readable(props: Prop[], vals: Values, agent: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of props) {
    const v = vals[p.id];
    if (v === undefined || p.type === "title") continue;
    if (p.type === "select" || p.type === "status") out[p.name] = p.options?.find((o) => o.id === v)?.name ?? null;
    else if (p.type === "multi") out[p.name] = (v as string[]).map((o) => p.options?.find((x) => x.id === o)?.name).filter(Boolean);
    else if (p.type === "relation") out[p.name] = (v as string[]).map((id) => ({ id, title: titleOf(agent)(id) }));
    else if (p.type === "text") out[p.name] = plainText(String(v));
    else out[p.name] = v;
  }
  return out;
}
export function agentTree(agent: string) {
  const pages = all("select * from pages where db is null and trashed_at is null order by sort").filter((r) => visibleTo(agent, r));
  return { pages: pages.map((r) => ({ id: r.id, parent: r.parent ?? null, kind: r.kind, title: r.title, icon: r.icon, project: r.project ?? null, shared: !!r.agents, yours: r.made_by === agent })) };
}
export function agentGet(agent: string, id: string) {
  const r = seeable(agent, id);
  const out: Rec = { id: r.id, kind: r.db ? "row" : r.kind, title: r.title, icon: r.icon, parent: r.parent ?? null, db: r.db ?? null, project: r.project ?? null, yours: r.made_by === agent, updatedAt: r.updated_at,
    markdown: blocksToMarkdown(cleanBlocks(parse<Block[]>(r.body, [])), titleOf(agent)) };
  if (r.db) { const d = live(r.db)!; out.values = readable(schemaOf(d).props, parse(r.vals, {}), agent); }
  if (r.kind === "db") {
    const s = schemaOf(r);
    out.properties = s.props.filter((p) => p.type !== "title").map((p) => ({ name: p.name, type: p.type, ...(p.options ? { options: p.options.map((o) => o.name) } : {}), ...(p.locked ? { locked: true } : {}) }));
    out.rows = all("select * from pages where db = ? and trashed_at is null order by sort limit 2000", id).map((x) => ({ id: x.id, title: x.title, values: readable(s.props, parse(x.vals, {}), agent) }));
  }
  return out;
}
export function agentSearch(agent: string, q: string) {
  return { results: search(q, 60).results.filter((x) => visibleTo(agent, live(x.id))).slice(0, 30) };
}
const MAX_MD = 200_000;
const fromMarkdown = (agent: string, md: unknown) => {
  if (md === undefined || md === null) return [];
  if (typeof md !== "string") throw fail(400, "markdown must be text");
  if (md.length > MAX_MD) throw fail(413, "that's too long for one page (200 KB of Markdown)");
  return markdownBlocks(md, (id) => (isId(id) && visibleTo(agent, live(id)) ? id : null), { skipTitle: false }).blocks;
};
/** The agent's own page at the top of the tree: where what it files goes when it doesn't say where. */
function inboxOf(agent: string): string {
  const r = one("select id from pages where made_by = ? and source = 'agent-inbox' and trashed_at is null", agent);
  if (r) return r.id;
  return create({ title: `From ${agent.charAt(0).toUpperCase()}${agent.slice(1)}`, icon: "📥", source: "agent-inbox" }, agent).id;
}
/** { title, markdown?, parent?, icon? } → a page, in a shared page (or the agent's own "From …" page). */
export function agentCreate(agent: string, input: Rec) {
  const x = input && typeof input === "object" ? input : {};
  let parent: string;
  if (x.parent != null) { const p = seeable(agent, String(x.parent)); if (p.db || p.kind === "db") throw fail(400, "to add to a database, POST /os/api/agent/pages/<database id>/rows"); parent = p.id; }
  else parent = inboxOf(agent);
  const pg = create({ parent, title: x.title, icon: x.icon, body: fromMarkdown(agent, x.markdown), ...("project" in x ? { project: x.project } : {}) }, agent);
  return agentGet(agent, pg.id);
}
/** { title, values?: { "<property name>": value }, markdown? } → a row in a database the agent can see. Values go by
 *  property name; options by their name; relations by row id or title; dates as YYYY-MM-DD or "October 4, 2026". */
export function agentAddRow(agent: string, dbId: string, input: Rec) {
  const d = seeable(agent, dbId);
  if (d.kind !== "db") throw fail(400, "that page isn't a database");
  const x = input && typeof input === "object" ? input : {};
  const values = agentValues(agent, schemaOf(d).props, x.values);
  const row = createRow(dbId, { title: x.title, values, body: fromMarkdown(agent, x.markdown) }, agent);
  return agentGet(agent, row.id);
}
function agentValues(agent: string, props: Prop[], raw: unknown): Values {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw fail(400, 'values go by property name: { "Status": "Done" }');
  const out: Values = {};
  for (const [name, v] of Object.entries(raw as Rec)) {
    const p = props.find((q) => q.name.toLowerCase() === name.toLowerCase() && q.type !== "title");
    if (!p) throw fail(400, `"${name}" isn't a property here (there's ${props.filter((q) => q.type !== "title").map((q) => `"${q.name}"`).join(", ") || "none"})`);
    if (p.locked) throw fail(403, `"${p.name}" is synced from somewhere else and can't be set here`);
    if (["backrel", "rollup", "created", "updated"].includes(p.type)) throw fail(400, `"${p.name}" is worked out, not set`);
    if (v === null) continue;
    const opt = (n: unknown) => { const o = p.options?.find((q) => q.name.toLowerCase() === String(n).toLowerCase()); if (!o) throw fail(400, `"${n}" isn't an option of "${p.name}" (${p.options?.map((q) => q.name).join(", ") || "it has none yet"})`); return o.id; };
    switch (p.type) {
      case "select": case "status": out[p.id] = opt(v); break;
      case "multi": out[p.id] = (Array.isArray(v) ? v : String(v).split(/,\s*/)).map(opt); break;
      case "date": { const dt = typeof v === "string" ? parseDate(v) : null; if (!dt) throw fail(400, `"${p.name}" wants a date like 2026-10-04`); out[p.id] = dt; break; }
      case "checkbox": out[p.id] = v === true || /^(true|yes|1)$/i.test(String(v)); break;
      case "number": { const n = Number(v); if (!Number.isFinite(n)) throw fail(400, `"${p.name}" wants a number`); out[p.id] = n; break; }
      case "relation": {
        const want = Array.isArray(v) ? v : [v];
        out[p.id] = want.map((w) => {
          const s = String(w);
          const hit = isId(s) ? one("select id from pages where id = ? and db = ? and trashed_at is null", s, p.to) : one("select id from pages where db = ? and trashed_at is null and lower(title) = lower(?)", p.to, s);
          if (!hit) throw fail(400, `"${s}" isn't a row of the database "${p.name}" links to`);
          return hit.id as string;
        });
        break;
      }
      default: out[p.id] = typeof v === "string" ? v.replace(/&/g, "&amp;").replace(/</g, "&lt;") : (v as any);
    }
  }
  return out;
}
/** { title?, markdown?, append?, values? } → edit a page or row the agent made (never the owner's). */
export function agentUpdate(agent: string, id: string, input: Rec) {
  const r = seeable(agent, id);
  if (r.made_by !== agent) throw fail(403, "agents only edit what they made; ask the owner to change this one");
  const x = input && typeof input === "object" ? input : {};
  const patch: Rec = {};
  if ("title" in x) patch.title = x.title;
  if ("project" in x) patch.project = x.project;
  if ("markdown" in x) patch.body = fromMarkdown(agent, x.markdown);
  if ("append" in x) patch.body = [...cleanBlocks(parse<Block[]>(r.body, [])), ...fromMarkdown(agent, x.append)];
  if ("values" in x) { if (!r.db) throw fail(400, "only a database row has values"); patch.values = agentValues(agent, schemaOf(live(r.db)!).props, x.values); }
  update(id, patch, agent);
  return agentGet(agent, id);
}

// ── synced pages (server/pages-school.ts) ────────────────
export const byExt = (ext: string) => one("select * from pages where ext = ? and trashed_at is null", ext);
export const trashedByExt = (ext: string) => one("select * from pages where ext = ? and trashed_at is not null", ext);
export const freshId = () => newId();
/** A synced database's rows: key, name, stored values and whether it's in the trash (server/pages-music.ts). */
export const syncedRows = (db: string) => all("select id, ext, title, vals, trashed_at from pages where db = ? order by sort", db).map((r) => ({ ...r, vals: parse<Values>(r.vals, {}), trashed: !!r.trashed_at }));
/** Give a synced row another key and name (a row Music made, taken over by her Notion row with the same song). */
export function rekeySynced(id: string, ext: string, title: string) {
  if (one("select id from pages where ext = ? and id != ?", ext, id)) throw fail(409, "that key is taken");
  run("update pages set ext = ?, title = ?, rev = rev + 1, by = 'sync', updated_at = ? where id = ?", ext, cleanTitle(title), now(), id);
  index(id);
}
/** Add options (by name) to a synced database's select or multi-select property; the ones it has stay as they are. */
export function addSyncedOptions(dbId: string, propId: string, names: string[]) {
  const r = one("select * from pages where id = ?", dbId);
  if (!r) return;
  const schema = schemaOf(r), prop = schema.props.find((p) => p.id === propId);
  if (!prop || (prop.type !== "select" && prop.type !== "multi")) return;
  const have = new Set((prop.options ?? []).map((o) => o.name.toLowerCase()));
  const add = [...new Set(names.map((n) => cleanTitle(n).slice(0, 100)).filter((n) => n && !have.has(n.toLowerCase())))];
  if (!add.length) return;
  prop.options = [...(prop.options ?? []), ...add.map((name) => ({ id: newId(), name, color: "default" as const }))];
  run("update pages set schema = ?, rev = rev + 1, updated_at = ? where id = ?", JSON.stringify(cleanSchema(schema)), now(), dbId);
}
/** Add a property a synced database didn't have yet (a column a newer sync brings), after `after` (else last). The
 *  owner's own columns, their order, views and values stay as they are; a property it has already is left alone. */
export function addSyncedProp(dbId: string, prop: Prop, after?: string) {
  const r = one("select * from pages where id = ?", dbId);
  if (!r) return false;
  const schema = schemaOf(r);
  // already there, or no room left (60 columns): her own columns are never pushed out for it
  if (schema.props.some((p) => p.id === prop.id) || schema.props.length >= LIMITS.props) return false;
  const at = after ? schema.props.findIndex((p) => p.id === after) : -1;
  schema.props.splice(at >= 0 ? at + 1 : schema.props.length, 0, prop);
  run("update pages set schema = ?, rev = rev + 1, updated_at = ? where id = ?", JSON.stringify(cleanSchema(schema)), now(), dbId);
  return true;
}
/** One synced row by its id: key, name, stored values, its database and whether it's in the trash. */
export const syncedRow = (id: string): { id: string; ext: string | null; title: string; db: string | null; vals: Values; trashed: boolean } | null => {
  const r = one("select id, ext, title, vals, db, trashed_at from pages where id = ?", id);
  return r ? { id: r.id, ext: r.ext ?? null, title: r.title, db: r.db ?? null, vals: parse<Values>(r.vals, {}), trashed: !!r.trashed_at } : null;
};
/** A database's schema by its id. */
export const schemaById = (id: string): Schema => schemaOf(one("select schema from pages where id = ?", id) ?? {});
/** Create or refresh a synced page: its title and the synced values only (the owner's own values, properties, body and
 *  place stay as they are). A synced page that's in the trash stays there. */
export function upsertSynced(x: { ext: string; source: string; kind: PageKind; title: string; icon?: string; id?: string; parent?: string | null; db?: string | null; schema?: Schema; body?: Block[]; values?: Values }): { id: string; trashed: boolean; created: boolean } {
  const cur = one("select * from pages where ext = ?", x.ext);
  if (cur?.trashed_at) return { id: cur.id, trashed: true, created: false };
  if (cur) {
    const vals = { ...parse<Values>(cur.vals, {}), ...(x.values ?? {}) };
    for (const k of Object.keys(vals)) if (vals[k] === null) delete vals[k];
    const title = cleanTitle(x.title);
    if (title === cur.title && JSON.stringify(vals) === JSON.stringify(parse<Values>(cur.vals, {}))) return { id: cur.id, trashed: false, created: false };
    run("update pages set title = ?, vals = ?, rev = rev + 1, by = 'sync', updated_at = ? where id = ?", title, JSON.stringify(vals), now(), cur.id);
    index(cur.id);
    return { id: cur.id, trashed: false, created: false };
  }
  const id = x.id && isId(x.id) && !one("select id from pages where id = ?", x.id) ? x.id : newId(), t = now();
  const sort = x.db ? sortAfter(ROW_SIBS, [x.db]) : sortAfter(TREE_SIBS, [x.parent ?? null]);
  run(`insert into pages (id, parent, db, kind, title, icon, sort, vals, body, schema, by, made_by, source, ext, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sync', 'sync', ?, ?, ?, ?)`,
    id, x.db ? null : x.parent ?? null, x.db ?? null, x.kind, cleanTitle(x.title), cleanIcon(x.icon), sort, JSON.stringify(x.values ?? {}), JSON.stringify(cleanBlocks(x.body ?? [])),
    x.schema ? JSON.stringify(cleanSchema(x.schema)) : null, x.source, x.ext, t, t);
  index(id);
  return { id, trashed: false, created: true };
}
export const inTx = <T>(fn: () => T) => tx(fn);
