// Native Multi-AI Memory (server/memory.ts): Obsidian-compatible plain Markdown notes broken down by which AI wrote
// them, backed by a rebuildable SQLite FTS5 search index (data/memory-index.sqlite).
//
// Folder layout inside the memory root (default data/memory/, or config.memory.root):
//   Facts/<slug>.md                       shared living facts & decisions (with AI attribution)
//   By-AI/<ai-slug>/YYYY-MM-DD-<slug>.md  notes & handoffs grouped by the AI that wrote them
//
// Security & reliability invariants:
// - Custom config.memory.root must already exist (never auto-created locally if a NAS mount is offline, and never
//   prunes the index when offline).
// - Every path component under the pinned root is verified with lstat (no symlinks), reads/writes use O_NOFOLLOW file
//   descriptors, multiply hard-linked files (nlink > 1) are rejected, and updates write atomically via same-dir temp.
// - Unknown custom Obsidian YAML frontmatter properties are preserved across append/update.
// - Secret scrubbing runs on the full serialized note before every write AND before indexing external edits.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync, closeSync, constants as fsConst, existsSync, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { config, DATA } from "./config.ts";
import { isMemoryKind, type MemoryAiBucket, type MemoryKind, type MemoryNote, type MemorySummary } from "../src/lib/ai-scopes.ts";

const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
const MAX_TITLE = 180;
const MAX_BYTES = 128 * 1024; // unified serialized UTF-8 byte limit for writes and scans
const MAX_TAGS = 16;
const NOFOLLOW = fsConst.O_NOFOLLOW ?? 0;

// Secret patterns that must never be persisted or indexed in plain Markdown memory files.
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\b(?:sk-(?:proj-|live-|ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xai-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,})\b/,
  /\b(?:bwm|bwo|bwr|bwp)_[A-Za-z0-9_-]{20,}\b/,
  /\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /(?:^|\n)\s*[A-Z0-9_]*(?:API_KEY|SECRET|PASSWORD|TOKEN|PRIVATE_KEY)[A-Z0-9_]*\s*=\s*["']?[A-Za-z0-9._~+/=-]{12,}/,
];

export function hasSecretText(text: string): boolean {
  for (const re of SECRET_PATTERNS) if (re.test(text)) return true;
  return false;
}

const sha16 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

function slug(s: string, fallback = "note"): string {
  const clean = s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return clean || fallback;
}

function safeAiSlug(ai: string): string {
  const clean = ai.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return clean || "agent";
}

function cleanLine(s: unknown, max: number): string | null {
  if (typeof s !== "string") return null;
  const v = s.replace(/[\r\n\t]+/g, " ").trim();
  return v ? v.slice(0, max) : null;
}

function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const t = cleanLine(item, 40);
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** Resolve the memory root. Default data/memory is auto-created; a custom config.memory.root must already exist and look mounted. */
export function rootDir(forWrite = false): string {
  if (config.memory?.root) {
    const custom = resolve(config.memory.root);
    if (!existsSync(custom)) throw fail(503, "Configured memory folder is not available right now.");
    const st = lstatSync(custom);
    if (st.isSymbolicLink() || !st.isDirectory()) throw fail(503, "Configured memory folder must be a real directory.");
    const real = realpathSync(custom);
    let entries: string[];
    try { entries = readdirSync(real); }
    catch { throw fail(503, "Configured memory folder cannot be read right now."); }
    // Protect against writing into or pruning from an empty local mountpoint when an external NAS/vault is offline.
    const hasMarkerOrContent = entries.some((n) => n === ".bwos-memory" || n === ".obsidian" || n === "Facts" || n === "By-AI" || n.toLowerCase().endsWith(".md"));
    const indexedCount = (db.prepare("select count(*) c from notes").get() as { c: number } | undefined)?.c ?? 0;
    if (entries.length === 0 && (indexedCount > 0 || forWrite)) {
      throw fail(503, "Configured memory folder appears unmounted or uninitialized (create a .bwos-memory marker or Facts/ folder inside it first).");
    }
    if (indexedCount > 0 && !hasMarkerOrContent) {
      throw fail(503, "Configured memory folder is missing expected Memory files (check mount).");
    }
    return real;
  }
  const dir = join(DATA, "memory");
  if (existsSync(dir)) {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw fail(503, "Memory folder must be a real directory, not a symlink.");
  } else {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return realpathSync(dir);
}

/** Verify every existing path segment from `root` to `relPath` has no symlinks and stays strictly inside `root`. */
function verifyPathUnder(root: string, relPath: string, opts: { allowMissingLeaf?: boolean; createDirs?: boolean } = {}): string {
  const parts = relPath.split("/").filter(Boolean);
  if (!parts.length || parts.some((p) => p === "." || p === ".." || p.includes("\\") || p.includes("\0") || p.startsWith("."))) {
    throw fail(400, "Invalid memory path.");
  }
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    const isLeaf = i === parts.length - 1;
    const next = join(cur, parts[i]);
    if (!next.startsWith(root + sep)) throw fail(400, "Invalid memory path.");
    if (!existsSync(next)) {
      if (isLeaf && opts.allowMissingLeaf) { cur = next; break; }
      if (!isLeaf && opts.createDirs) {
        mkdirSync(next, { mode: 0o700 });
      } else {
        throw fail(404, "Memory note file not found.");
      }
    }
    const lst = lstatSync(next);
    if (lst.isSymbolicLink()) throw fail(400, "Symbolic links are not allowed inside Memory.");
    if (!isLeaf && !lst.isDirectory()) throw fail(400, "Invalid memory folder path.");
    if (isLeaf && !lst.isFile()) throw fail(400, "Invalid memory file.");
    if (isLeaf && lst.nlink > 1) throw fail(400, "Hard-linked files are not allowed inside Memory.");
    cur = next;
  }
  const parentReal = realpathSync(dirname(cur));
  if (parentReal !== root && !parentReal.startsWith(root + sep)) throw fail(400, "Invalid memory path.");
  return cur;
}

/** Read a file safely using O_NOFOLLOW and verifying regular file + nlink === 1 + size <= MAX_BYTES. */
function readSafeFile(abs: string): { text: string; mtimeMs: number; size: number } {
  const fd = openSync(abs, fsConst.O_RDONLY | NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink > 1) throw fail(400, "Unsafe memory file.");
    if (st.size > MAX_BYTES) throw fail(400, "Memory note exceeds size limit.");
    return { text: readFileSync(fd, "utf8"), mtimeMs: st.mtimeMs, size: st.size };
  } finally {
    closeSync(fd);
  }
}

/** Write a new file exclusively (`O_CREAT | O_EXCL | O_NOFOLLOW`) with mode 0600. */
function writeNewSafeFile(abs: string, content: string) {
  const buf = Buffer.from(content, "utf8");
  if (buf.byteLength > MAX_BYTES) throw fail(400, "Memory note is too large.");
  const fd = openSync(abs, fsConst.O_WRONLY | fsConst.O_CREAT | fsConst.O_EXCL | NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, buf);
    fchmodSync(fd, 0o600);
  } finally {
    closeSync(fd);
  }
}

/** Replace an existing file atomically through a same-directory temporary file with mode 0600. */
function replaceSafeFile(root: string, relPath: string, content: string) {
  const buf = Buffer.from(content, "utf8");
  if (buf.byteLength > MAX_BYTES) throw fail(400, "Memory note is too large.");
  const abs = verifyPathUnder(root, relPath);
  const tmp = join(dirname(abs), `.mem-${randomBytes(8).toString("hex")}.tmp`);
  const fd = openSync(tmp, fsConst.O_WRONLY | fsConst.O_CREAT | fsConst.O_EXCL | NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, buf);
    fchmodSync(fd, 0o600);
  } finally {
    closeSync(fd);
  }
  try {
    // Re-verify target right before rename so a concurrent swap cannot redirect rename.
    verifyPathUnder(root, relPath);
    renameSync(tmp, abs);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

// ── SQLite FTS5 derived index ────────────────────────────
mkdirSync(DATA, { recursive: true });
const DB_PATH = join(DATA, "memory-index.sqlite");
if (!existsSync(DB_PATH)) writeFileSync(DB_PATH, "", { mode: 0o600 });
else chmodSync(DB_PATH, 0o600);
const db = new DatabaseSync(DB_PATH);
db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000;");
db.exec(`
  create table if not exists meta (k text primary key, v text not null);
  create table if not exists notes (
    id text primary key,
    rel_path text not null unique,
    mtime_ms real not null,
    size integer not null,
    title text not null,
    ai text not null,
    model text,
    effort text,
    kind text not null,
    project text,
    tags_json text not null,
    pinned integer not null default 0,
    archived integer not null default 0,
    date text not null,
    updated_at text not null,
    body text not null
  );
  create index if not exists notes_ai on notes(ai, updated_at desc);
  create index if not exists notes_kind on notes(kind, updated_at desc);
  create index if not exists notes_project on notes(project, updated_at desc);
  create virtual table if not exists notes_fts using fts5(
    id unindexed,
    title,
    ai,
    project,
    tags,
    body,
    tokenize='porter unicode61'
  );
`);
// Bump index version whenever indexing/scrubbing rules tighten so pre-existing rows are re-scanned cleanly.
const INDEX_VERSION = "2";
const curVer = (db.prepare("select v from meta where k = 'index_version'").get() as { v?: string } | undefined)?.v;
if (curVer !== INDEX_VERSION) {
  db.exec("delete from notes; delete from notes_fts;");
  db.prepare("insert or replace into meta (k, v) values ('index_version', ?)").run(INDEX_VERSION);
}

// ── Frontmatter parse & serialize (preserving unknown Obsidian YAML lines) ──
const MANAGED_KEYS = new Set(["id", "title", "ai", "model", "effort", "kind", "date", "updated", "project", "tags", "pinned", "archived"]);

function yamlScalar(v: string): string {
  if (/^[A-Za-z0-9._/@ -]+$/.test(v) && !/^(true|false|null|~|\d+(?:\.\d+)?)$/i.test(v) && v.trim() === v) return v;
  return JSON.stringify(v);
}

function serializeMarkdown(note: {
  id: string;
  title: string;
  ai: string;
  model: string | null;
  effort: string | null;
  kind: MemoryKind;
  project: string | null;
  tags: string[];
  pinned: boolean;
  archived: boolean;
  date: string;
  updatedAt: string;
  body: string;
}, extraFrontmatter: string[] = []): string {
  const lines = [
    "---",
    `id: ${yamlScalar(note.id)}`,
    `title: ${yamlScalar(note.title)}`,
    `ai: ${yamlScalar(note.ai)}`,
    ...(note.model ? [`model: ${yamlScalar(note.model)}`] : []),
    ...(note.effort ? [`effort: ${yamlScalar(note.effort)}`] : []),
    `kind: ${note.kind}`,
    `date: ${yamlScalar(note.date)}`,
    `updated: ${yamlScalar(note.updatedAt)}`,
    ...(note.project ? [`project: ${yamlScalar(note.project)}`] : []),
    ...(note.tags.length ? [`tags: [${note.tags.map(yamlScalar).join(", ")}]`] : ["tags: []"]),
    `pinned: ${note.pinned ? "true" : "false"}`,
    `archived: ${note.archived ? "true" : "false"}`,
    ...extraFrontmatter,
    "---",
    "",
    note.body.trimEnd(),
    "",
  ];
  return lines.join("\n");
}

function unquote(v: string): string {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    if (t.startsWith('"')) {
      try { return String(JSON.parse(t)); } catch { return t.slice(1, -1); }
    }
    return t.slice(1, -1);
  }
  return t;
}

function parseInlineArray(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, "").replace(/\]$/, "").trim();
  if (!inner) return [];
  const out: string[] = [];
  let cur = "", quote: string | null = null, esc = false;
  for (const ch of inner) {
    if (esc) { cur += ch; esc = false; continue; }
    if (ch === "\\" && quote === '"') { esc = true; continue; }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === ",") { const v = cur.trim(); if (v) out.push(v); cur = ""; continue; }
    cur += ch;
  }
  const last = cur.trim();
  if (last) out.push(last);
  return out;
}

function parseMarkdownWithExtra(relPath: string, text: string, mtimeIso: string): { note: MemoryNote; extraFrontmatter: string[] } {
  const meta: Record<string, string> = {};
  const listTags: string[] = [];
  const extraFrontmatter: string[] = [];
  let body = text;
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fm) {
    body = fm[2];
    let inTags = false;
    let preservingBlock = false;
    for (const line of fm[1].split(/\r?\n/)) {
      if (inTags && /^\s*-\s+/.test(line)) {
        listTags.push(unquote(line.replace(/^\s*-\s+/, "")));
        continue;
      }
      if (preservingBlock && (/^\s+/.test(line) || !line.trim())) {
        extraFrontmatter.push(line);
        continue;
      }
      inTags = false;
      preservingBlock = false;
      const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!m) {
        if (line.trim()) extraFrontmatter.push(line);
        continue;
      }
      const key = m[1].toLowerCase();
      const val = m[2].trim();
      if (!MANAGED_KEYS.has(key)) {
        extraFrontmatter.push(line);
        if (!val || /^[|>][+-]?\d*$/.test(val)) preservingBlock = true;
        continue;
      }
      if (key === "tags" && !val) { inTags = true; continue; }
      meta[key] = val;
    }
  }
  const pathParts = relPath.split("/");
  const fallbackAi = pathParts[0] === "By-AI" && pathParts[1] ? pathParts[1] : "owner";
  const fileBase = (pathParts[pathParts.length - 1] ?? "note").replace(/\.md$/i, "");
  const fallbackTitle = body.match(/^#\s+(.+)$/m)?.[1]?.trim() || fileBase.replace(/^\d{4}-\d{2}-\d{2}-/, "").replace(/-/g, " ");
  const id = (meta.id ? unquote(meta.id) : "") || `ext-${sha16(relPath)}`;
  const rawKind = meta.kind ? unquote(meta.kind).toLowerCase() : (pathParts[0] === "Facts" ? "fact" : "note");
  const kind: MemoryKind = isMemoryKind(rawKind) ? rawKind : "note";
  const ai = safeAiSlug(meta.ai ? unquote(meta.ai) : fallbackAi);
  const tags = cleanTags(listTags.length ? listTags : meta.tags ? parseInlineArray(meta.tags) : []);
  const date = (meta.date ? unquote(meta.date) : "") || mtimeIso.slice(0, 10);
  const updatedAt = (meta.updated ? unquote(meta.updated) : "") || mtimeIso;
  const trimmedBody = body.trim();
  return {
    extraFrontmatter,
    note: {
      id,
      title: cleanLine(meta.title ? unquote(meta.title) : fallbackTitle, MAX_TITLE) ?? "Untitled",
      ai,
      model: cleanLine(meta.model ? unquote(meta.model) : null, 80),
      effort: cleanLine(meta.effort ? unquote(meta.effort) : null, 40),
      kind,
      project: cleanLine(meta.project ? unquote(meta.project) : null, 80),
      tags,
      pinned: meta.pinned === "true",
      archived: meta.archived === "true",
      date,
      updatedAt,
      relPath,
      excerpt: makeExcerpt(trimmedBody),
      body: trimmedBody,
    },
  };
}

function makeExcerpt(body: string): string {
  const plain = body
    .replace(/^#+\s+/gm, "")
    .replace(/```[\s\S]*?```/g, "[code]")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 220 ? `${plain.slice(0, 217)}...` : plain;
}

function walkMarkdownFiles(root: string): { relPath: string; abs: string; mtimeMs: number; size: number }[] {
  const out: { relPath: string; abs: string; mtimeMs: number; size: number }[] = [];
  const visit = (dir: string, depth: number) => {
    if (depth > 6) return;
    // Propagate directory read errors so an offline/disconnected mount NEVER looks empty and prunes the index.
    const entries = readdirSync(dir);
    for (const name of entries) {
      if (name.startsWith(".")) continue;
      const abs = join(dir, name);
      const lst = lstatSync(abs);
      if (lst.isSymbolicLink()) continue;
      if (lst.isDirectory()) { visit(abs, depth + 1); continue; }
      if (!lst.isFile() || lst.nlink > 1 || !name.toLowerCase().endsWith(".md")) continue;
      if (lst.size > MAX_BYTES) continue;
      const relPath = relative(root, abs).split(sep).join("/");
      out.push({ relPath, abs, mtimeMs: lst.mtimeMs, size: lst.size });
    }
  };
  visit(root, 0);
  return out;
}

let lastSyncAt = 0;
export function sync(force = false) {
  const now = Date.now();
  if (!force && now - lastSyncAt < 1500) return;
  let root: string;
  let files: { relPath: string; abs: string; mtimeMs: number; size: number }[];
  try {
    root = rootDir(false);
    files = walkMarkdownFiles(root);
  } catch {
    return; // unavailable or erroring storage: keep existing index intact, do not prune
  }
  lastSyncAt = now;
  const existing = new Map<string, { id: string; mtime_ms: number; size: number }>();
  for (const row of db.prepare("select id, rel_path, mtime_ms, size from notes").all() as any[]) {
    existing.set(row.rel_path, { id: row.id, mtime_ms: row.mtime_ms, size: row.size });
  }
  const seen = new Set<string>();
  const upsertNote = db.prepare(`
    insert into notes (id, rel_path, mtime_ms, size, title, ai, model, effort, kind, project, tags_json, pinned, archived, date, updated_at, body)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(rel_path) do update set
      id=excluded.id, mtime_ms=excluded.mtime_ms, size=excluded.size, title=excluded.title, ai=excluded.ai,
      model=excluded.model, effort=excluded.effort, kind=excluded.kind, project=excluded.project,
      tags_json=excluded.tags_json, pinned=excluded.pinned, archived=excluded.archived,
      date=excluded.date, updated_at=excluded.updated_at, body=excluded.body
  `);
  const deleteFts = db.prepare("delete from notes_fts where id = ?");
  const insertFts = db.prepare("insert into notes_fts (id, title, ai, project, tags, body) values (?, ?, ?, ?, ?, ?)");
  const deleteNote = db.prepare("delete from notes where rel_path = ?");

  db.exec("begin");
  try {
    for (const f of files) {
      seen.add(f.relPath);
      const prev = existing.get(f.relPath);
      if (prev && Math.abs(prev.mtime_ms - f.mtimeMs) < 1 && prev.size === f.size) continue;
      let loaded: { text: string; mtimeMs: number; size: number };
      try { loaded = readSafeFile(f.abs); } catch { continue; }
      const { note } = parseMarkdownWithExtra(f.relPath, loaded.text, new Date(loaded.mtimeMs).toISOString());
      // Scan both raw file text AND decoded/derived fields (filename-derived title, unquoted frontmatter, tags) for credentials.
      const decodedSummary = [note.title, note.body, note.project ?? "", note.model ?? "", note.tags.join(" ")].join("\n");
      if (hasSecretText(loaded.text) || hasSecretText(decodedSummary)) {
        if (prev) { deleteNote.run(f.relPath); deleteFts.run(prev.id); }
        continue;
      }
      if (prev && prev.id !== note.id) deleteFts.run(prev.id);
      const clash = db.prepare("select rel_path from notes where id = ? and rel_path != ?").get(note.id, f.relPath) as { rel_path: string } | undefined;
      if (clash) note.id = `ext-${sha16(f.relPath)}`;
      upsertNote.run(
        note.id, f.relPath, loaded.mtimeMs, loaded.size, note.title, note.ai, note.model, note.effort,
        note.kind, note.project, JSON.stringify(note.tags), note.pinned ? 1 : 0, note.archived ? 1 : 0,
        note.date, note.updatedAt, note.body,
      );
      deleteFts.run(note.id);
      insertFts.run(note.id, note.title, note.ai, note.project ?? "", note.tags.join(" "), note.body);
    }
    for (const [relPath, prev] of existing) {
      if (seen.has(relPath)) continue;
      deleteNote.run(relPath);
      deleteFts.run(prev.id);
    }
    db.exec("commit");
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
}

function rowToSummary(r: any): MemorySummary {
  let tags: string[] = [];
  try { tags = JSON.parse(r.tags_json); } catch {}
  return {
    id: r.id,
    title: r.title,
    ai: r.ai,
    model: r.model ?? null,
    effort: r.effort ?? null,
    kind: isMemoryKind(r.kind) ? r.kind : "note",
    project: r.project ?? null,
    tags,
    pinned: !!r.pinned,
    archived: !!r.archived,
    date: r.date,
    updatedAt: r.updated_at,
    relPath: r.rel_path,
    excerpt: makeExcerpt(r.body ?? ""),
  };
}

function rowToNote(r: any): MemoryNote {
  return { ...rowToSummary(r), body: r.body ?? "" };
}

function toFtsQuery(raw: string): string | null {
  // Split on punctuation/hyphens too so "follow-up" matches "follow" AND "up" instead of mangling into "followup".
  const words = raw
    .trim()
    .split(/[^A-Za-z0-9_]+/)
    .map((w) => w.trim())
    .filter(Boolean);
  if (!words.length) return null;
  return words.slice(0, 12).map((w) => `"${w}"*`).join(" AND ");
}

export function search(opts: {
  q?: string;
  ai?: string;
  kind?: string;
  project?: string;
  tag?: string;
  archived?: boolean;
  limit?: number;
} = {}): { notes: MemorySummary[]; total: number; ais: MemoryAiBucket[]; root: string } {
  sync();
  const rawLimit = Number(opts.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 200) : 60;
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (!opts.archived) where.push("n.archived = 0");
  if (opts.ai && opts.ai !== "all") { where.push("lower(n.ai) = lower(?)"); params.push(opts.ai.trim()); }
  if (opts.kind && opts.kind !== "all" && isMemoryKind(opts.kind)) { where.push("n.kind = ?"); params.push(opts.kind); }
  if (opts.project && opts.project !== "all") { where.push("lower(coalesce(n.project, '')) = lower(?)"); params.push(opts.project.trim()); }
  if (opts.tag) {
    // Exact case-insensitive match against JSON array elements (never substring LIKE).
    where.push("exists (select 1 from json_each(n.tags_json) where lower(value) = lower(?))");
    params.push(opts.tag.trim());
  }

  const ftsQ = opts.q ? toFtsQuery(opts.q) : null;
  let rows: any[];
  let total = 0;
  if (ftsQ) {
    const cond = where.length ? `and ${where.join(" and ")}` : "";
    total = Number((db.prepare(`select count(*) c from notes_fts f join notes n on n.id = f.id where notes_fts match ? ${cond}`).get(ftsQ, ...params) as any)?.c ?? 0);
    rows = db.prepare(`
      select n.* from notes_fts f join notes n on n.id = f.id
      where notes_fts match ? ${cond}
      order by n.pinned desc, bm25(notes_fts) asc, n.updated_at desc
      limit ?
    `).all(ftsQ, ...params, limit) as any[];
  } else {
    const cond = where.length ? `where ${where.join(" and ")}` : "";
    total = Number((db.prepare(`select count(*) c from notes n ${cond}`).get(...params) as any)?.c ?? 0);
    rows = db.prepare(`
      select n.* from notes n ${cond}
      order by n.pinned desc, n.updated_at desc
      limit ?
    `).all(...params, limit) as any[];
  }
  let root = "";
  try { root = rootDir(); } catch {}
  return { notes: rows.map(rowToSummary), total, ais: listAis(!!opts.archived), root };
}

export function listAis(includeArchived = false): MemoryAiBucket[] {
  sync();
  const cond = includeArchived ? "" : "where archived = 0";
  const rows = db.prepare(`select ai, count(*) as count, max(updated_at) as latest_at from notes ${cond} group by ai order by count desc, latest_at desc`).all() as any[];
  return rows.map((r) => ({ ai: r.ai, count: Number(r.count), latestAt: r.latest_at }));
}

export function get(id: string): MemoryNote {
  sync();
  const row = db.prepare("select * from notes where id = ?").get(id) as any;
  if (!row) throw fail(404, "Memory note not found.");
  return rowToNote(row);
}

function uniqueFilePath(root: string, folder: string, baseName: string): { abs: string; relPath: string } {
  // Verify and create parent folder safely (rejecting symlinks along the path).
  verifyPathUnder(root, `${folder}/placeholder.md`, { allowMissingLeaf: true, createDirs: true });
  for (let n = 1; n < 500; n++) {
    const file = n === 1 ? `${baseName}.md` : `${baseName}-${n}.md`;
    const relPath = `${folder}/${file}`;
    const abs = verifyPathUnder(root, relPath, { allowMissingLeaf: true });
    if (!existsSync(abs)) return { abs, relPath };
  }
  throw fail(409, "Could not pick a unique filename for this memory note.");
}

export function save(
  input: {
    title?: string;
    body?: string;
    kind?: string;
    project?: string | null;
    tags?: unknown;
    pinned?: boolean;
    model?: string;
    effort?: string;
    ai?: string;
  },
  actor: string,
  allowCustomAi = false,
): MemoryNote {
  const title = cleanLine(input.title, MAX_TITLE);
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!title) throw fail(400, "Give this memory note a title.");
  if (!body) throw fail(400, "Write something in the memory note body.");

  const kind: MemoryKind = isMemoryKind(input.kind) ? input.kind : "note";
  const ai = safeAiSlug(allowCustomAi && input.ai ? input.ai : actor);
  const nowIso = new Date().toISOString();
  const date = nowIso.slice(0, 10);
  const id = `mem-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const folder = kind === "fact" || kind === "decision" ? "Facts" : `By-AI/${ai}`;
  const baseName = kind === "fact" || kind === "decision" ? slug(title) : `${date}-${slug(title)}`;

  const noteData = {
    id,
    title,
    ai,
    model: cleanLine(input.model, 80),
    effort: cleanLine(input.effort, 40),
    kind,
    project: cleanLine(input.project, 80),
    tags: cleanTags(input.tags),
    pinned: !!input.pinned && allowCustomAi,
    archived: false,
    date,
    updatedAt: nowIso,
    body,
  };
  const serialized = serializeMarkdown(noteData);
  if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) throw fail(400, "Memory note is too large.");
  if (hasSecretText(serialized)) throw fail(400, "Memory notes cannot hold keys, tokens, or passwords. Use Vault instead.");

  const root = rootDir(true);
  const { abs } = uniqueFilePath(root, folder, baseName);
  writeNewSafeFile(abs, serialized);
  sync(true);
  return get(id);
}

/** Agents build, never destroy: read fresh from disk, preserve custom frontmatter, append dated AI-attributed update atomically. */
export function append(
  id: string,
  input: { text?: string; model?: string; effort?: string },
  actor: string,
): MemoryNote {
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text) throw fail(400, "Write the text to append.");
  const indexed = get(id);
  const root = rootDir(true);
  const abs = verifyPathUnder(root, indexed.relPath);
  const fresh = readSafeFile(abs);
  const { note: cur, extraFrontmatter } = parseMarkdownWithExtra(indexed.relPath, fresh.text, new Date(fresh.mtimeMs).toISOString());

  const ai = safeAiSlug(actor);
  const model = cleanLine(input.model, 80);
  const nowIso = new Date().toISOString();
  const stamp = `${nowIso.slice(0, 10)} · ${ai}${model ? ` (${model})` : ""}`;
  const nextBody = `${cur.body}\n\n### Update (${stamp})\n${text}`.trim();
  const serialized = serializeMarkdown({ ...cur, id: indexed.id, updatedAt: nowIso, body: nextBody }, extraFrontmatter);
  if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) throw fail(400, "Memory note is too large.");
  if (hasSecretText(serialized)) throw fail(400, "Memory notes cannot hold keys, tokens, or passwords.");

  replaceSafeFile(root, indexed.relPath, serialized);
  sync(true);
  return get(indexed.id);
}

/** Owner-only update: reads fresh from disk, preserves custom Obsidian frontmatter, scrubs full note, replaces atomically. */
export function update(
  id: string,
  patch: { title?: string; body?: string; kind?: string; project?: string | null; tags?: unknown; pinned?: boolean; archived?: boolean },
): MemoryNote {
  const indexed = get(id);
  const root = rootDir(true);
  const abs = verifyPathUnder(root, indexed.relPath);
  const fresh = readSafeFile(abs);
  const { note: cur, extraFrontmatter } = parseMarkdownWithExtra(indexed.relPath, fresh.text, new Date(fresh.mtimeMs).toISOString());

  const title = patch.title !== undefined ? cleanLine(patch.title, MAX_TITLE) : cur.title;
  if (!title) throw fail(400, "Title cannot be empty.");
  const body = patch.body !== undefined ? String(patch.body).trim() : cur.body;
  if (!body) throw fail(400, "Body cannot be empty.");
  const next = {
    ...cur,
    id: indexed.id,
    title,
    body,
    kind: patch.kind !== undefined && isMemoryKind(patch.kind) ? patch.kind : cur.kind,
    project: patch.project !== undefined ? cleanLine(patch.project, 80) : cur.project,
    tags: patch.tags !== undefined ? cleanTags(patch.tags) : cur.tags,
    pinned: patch.pinned !== undefined ? !!patch.pinned : cur.pinned,
    archived: patch.archived !== undefined ? !!patch.archived : cur.archived,
    updatedAt: new Date().toISOString(),
  };
  const serialized = serializeMarkdown(next, extraFrontmatter);
  if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) throw fail(400, "Memory note is too large.");
  if (hasSecretText(serialized)) throw fail(400, "Memory notes cannot hold keys, tokens, or passwords.");

  replaceSafeFile(root, indexed.relPath, serialized);
  sync(true);
  return get(indexed.id);
}

/** Owner-only delete of a memory note. */
export function remove(id: string): { ok: true; id: string } {
  const cur = get(id);
  const root = rootDir(true);
  const abs = verifyPathUnder(root, cur.relPath);
  rmSync(abs);
  sync(true);
  return { ok: true, id };
}
