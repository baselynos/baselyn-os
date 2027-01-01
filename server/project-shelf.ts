import { agentData, agentFile, agentItem, projectSource, unknownSource } from "./project-source.ts";
// The project shelf (src/lib/project-shelf.ts has the shared rules). For every project:
//   • Latest: its newest files (Assets, Docs, Web, Files, Shared), copies of one file counted under the newest.
//   • Posted: an add-only log of what went out (Instagram, YouTube, a website, the App Store, emailed to the client…),
//     mirrored to Posted.md in the project's folder, which the OS writes from this store (never a Posted.md it didn't
//     write: that one is left alone). The OS adds entries itself where it publishes: an Instagram post's link recorded
//     (server/instagram.ts), a Publish Preview (server/project-collab.ts).
//   • Made: what's been made for it (its Assets/), from the Library's own record of each file, with a note on any of them.
//   • Skills: the skills the project uses (added by hand), and the ones a checkout of its repo carries (read-only).
// The project's files are only ever read: nothing here renames, moves or deletes one. The store is data/project-shelf.json
// (600), one scope per project folder (its exact path, as project-collab.json keeps its own), written whole.
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, ftruncateSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { lstat, opendir } from "./share-fs.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, join, relative, sep } from "node:path";
import { DATA, config } from "./config.ts";
import { ContentError } from "./content-files.ts";
import { log } from "./content.ts";
import * as collab from "./project-collab.ts";
import * as files from "./files.ts";
import { openFolderNoFollow } from "./files.ts";
import * as instagram from "./instagram.ts";
import * as library from "./library.ts";
import { inFolder, type Folder } from "./project-folder.ts";
import { agentLink } from "./app-link.ts";
import * as projects from "./projects.ts";
import * as builds from "./project-builds.ts";
import type { Project } from "./projects.ts";
import { redact } from "./redact.ts";
import { PRODUCT } from "./instance.ts";
import { dayKey, TZ } from "../src/lib/when.ts";
import { isBlockedFolder, parseRepo, plainLine, type Author } from "../src/lib/project-collab.ts";
import {
  PLACE_LABEL, POSTED_MARK, POSTED_MAX, POSTED_MAX_FILES, POSTED_PLACES, SKILLS_MAX, fileLink, groupCopies, postedMarkdown, projectFilePath, remoteIs, workspaceLink,
  type LatestFile, type MadeItem, type MadeNote, type PostedAuto, type PostedEntry, type PostedPlace, type RepoCheckout, type RepoSkill, type SkillEntry,
} from "../src/lib/project-shelf.ts";

const FILE = join(DATA, "project-shelf.json");
const POSTED_FILE = "Posted.md";
const bad = (message: string, code = 400) => new ContentError(code, message);
const now = () => new Date().toISOString();
const today = () => dayKey(new Date(), config.jot.timezone || TZ);

// ── The store ─────────────────────────────────────────────
type StoredPosted = PostedEntry & { key?: string };
type Scope = { path: string; posted: StoredPosted[]; made: Record<string, MadeNote>; skills: SkillEntry[] };
type Store = { scopes: Scope[] };

function read(): Store {
  try {
    const store = JSON.parse(readFileSync(FILE, "utf8"));
    if (Array.isArray(store?.scopes)) return store;
  } catch (error: any) {
    if (error?.code === "ENOENT") return { scopes: [] };
  }
  // a file that's there and can't be read is never written over
  throw bad("Couldn’t read this project’s shelf. Nothing was changed.", 500);
}
function save(store: Store) {
  const temp = `${FILE}.${randomUUID()}.tmp`;
  try {
    mkdirSync(DATA, { recursive: true });
    writeFileSync(temp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, FILE);
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* keep the save error */ }
    throw bad("Couldn’t save this project’s shelf. Nothing was changed.", 500);
  }
}
function scopeOf(store: Store, p: Project): Scope {
  const scope = store.scopes.find((s) => s.path === p.path);
  if (!scope) return { path: p.path, posted: [], made: {}, skills: [] };
  scope.posted ??= [];
  scope.made ??= {};
  scope.skills ??= [];
  return scope;
}
function change<T>(p: Project, edit: (scope: Scope) => T): T {
  const store = read(), scope = scopeOf(store, p);
  if (!store.scopes.includes(scope)) store.scopes.push(scope);
  const result = edit(scope);
  save(store);
  return result;
}

// ── Checking what's sent ──────────────────────────────────
function object(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("Send the details you want to save.");
  return input as Record<string, unknown>;
}
function line(value: unknown, label: string, max: number, required = false) {
  if (value === undefined || value === null) { if (required) throw bad(`${label} is required.`); return ""; }
  if (typeof value !== "string") throw bad(`${label} must be text.`);
  const clean = plainLine(value.replace(/[\r\n]+/g, " "));
  if (required && !clean) throw bad(`${label} is required.`);
  if (clean.length > max) throw bad(`${label} can be up to ${max} characters.`);
  return clean;
}
function webUrl(value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 2_048 || /[\x00-\x20\x7f]/.test(value.trim())) throw bad("Enter a web address starting with http:// or https://.");
  const url = /^https?:\/\//i.test(value.trim()) ? URL.parse(value.trim()) : null;
  if (!url || url.username || url.password) throw bad("Enter a web address starting with http:// or https://, without sign-in details.");
  if (redact(url.href) !== url.href) throw bad("Remove any password or key from that link before saving it.");
  return url.href;
}
function day(value: unknown) {
  if (value === undefined || value === null || value === "") return today();
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw bad("Give the date as YYYY-MM-DD.");
  const d = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw bad("That date isn’t a real day.");
  return value;
}
const ownerAuthor = (by: string): Author => collab.authorOf(undefined, { person: by, via: "owner" });

// ── The project's folder, read only ───────────────────────
/** The project's real folder, only while it's exactly the folder discovery named (never a link out of its root). */
function realFolder(p: Project) {
  const bound = projects.boundProject(p.id, p.path);
  if (!bound) throw bad("This project’s folder isn’t reachable right now (the NAS may not be mounted).", 503);
  return realpathSync.native(bound.path);
}
/** A path given for a project file: inside the project ("Docs/plan.md"), its Library form ("~<id>/Images/x.png", which is
 *  Assets/Images/x.png), or the full path to a file in its folder. A plain file (no link, no second name) that's there. */
function projectFile(p: Project, real: string, value: unknown, label = "File") {
  if (typeof value !== "string" || !value.trim()) throw bad(`${label} must be a path inside the project.`);
  let rel = value.trim().replace(/\\/g, "/");
  if (rel.startsWith(`~${p.id}/`)) rel = `Assets/${rel.slice(p.id.length + 2)}`;
  else if (rel.startsWith(p.path + "/")) rel = rel.slice(p.path.length + 1);
  else if (rel.startsWith(real + "/")) rel = rel.slice(real.length + 1);
  const clean = projectFilePath(rel);
  if (!clean) throw bad(`${label}: “${plainLine(value).slice(0, 120)}” isn’t a path inside the project (like Assets/Images/flyer.png).`);
  const abs = join(real, ...clean.split("/"));
  let real2: string;
  try { real2 = realpathSync.native(abs); } catch { throw bad(`${label}: ${clean} isn’t in the project’s folder.`, 404); }
  const st = lstatSync(abs, { throwIfNoEntry: false });
  if (real2 !== abs || !st?.isFile() || st.nlink !== 1) throw bad(`${label}: ${clean} isn’t a plain file in the project’s folder.`);
  return clean;
}

/** Where the OS answers, for a link someone signed in can open (https://<the first domain in allowedHosts>); "" when
 *  there's none: the link is then from the OS's own address ("/?project=…"). */
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i, IPV4 = /^\d+(\.\d+){3}$/;
export function osOrigin() {
  const domain = config.allowedHosts.find((host) => DOMAIN.test(host) && !IPV4.test(host));
  return domain ? `https://${domain.toLowerCase()}` : "";
}
const linkTo = (p: Project, path: string) => agentLink(fileLink(osOrigin(), { id: p.id, ref: projects.projectRef(p.path) }, path));

// ── Latest ────────────────────────────────────────────────
const LATEST_DIRS = ["Assets", "Docs", "Web", "Files", "Shared"];
export async function latest(p: Project, n = 5, everyCopy = false): Promise<LatestFile[]> {
  realFolder(p);
  const rows = await projects.filesIn(p.id, LATEST_DIRS);
  const groups: { head: (typeof rows)[number]; older: unknown[] }[] = everyCopy ? [...rows].sort((a, b) => b.mtime.localeCompare(a.mtime)).map((head) => ({ head, older: [] })) : groupCopies(rows, (row) => row.rel);
  return groups.slice(0, Math.max(1, Math.min(everyCopy ? 200 : 50, n)))
    .map(({ head, older }) => ({ path: head.rel, name: head.name, area: head.area, size: head.size, mtime: head.mtime, copies: older.length, link: linkTo(p, head.rel) }));
}
const latestOf = async (p: Project, url: URL) => ({ files: await latest(p, Number(url.searchParams.get("n")) || 5, url.searchParams.get("copies") === "all") });

const latestForAgent = (p: Project, files: LatestFile[]) => {
  const source = collab.fileSources(p);
  return files.map((f) => agentFile({ ...f, source: source(f.path) }));
};

// ── Posted ────────────────────────────────────────────────
const publicPosted = ({ key: _key, ...entry }: StoredPosted): PostedEntry => entry;
export const postedOf = (p: Project) => scopeOf(read(), p).posted.map(publicPosted);

type PostedFileState = { state: "written" | "stale" | "not-ours" | "offline" | "none" | "failed"; path: string };
const READ_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
/** Posted.md in the project's open folder (server/project-folder.ts inFolder: no link anywhere on the way, the folder
 *  checked on what was opened), opened once and judged on what was opened: null when there's none, "not-ours" when it
 *  isn't a plain file with one name that starts with the OS's mark, else the open file (the caller closes it). */
function openPosted(f: Folder, flags: number): null | "not-ours" | { fd: number; size: number } {
  let fd: number;
  try { fd = openSync(f.at(POSTED_FILE), flags); } catch (e: any) { if (e?.code === "ENOENT") return null; return "not-ours"; }
  try {
    const st = fstatSync(fd);
    const head = Buffer.alloc(Buffer.byteLength(POSTED_MARK));
    if (st.isFile() && st.nlink === 1 && readSync(fd, head, 0, head.length, 0) === head.length && head.toString("utf8") === POSTED_MARK) return { fd, size: st.size };
  } catch { /* not ours */ }
  closeSync(fd);
  return "not-ours";
}
/** Whether the open file holds exactly `text` (read only when the sizes agree). */
function holds(fd: number, size: number, text: string) {
  const want = Buffer.from(text);
  if (size !== want.length) return false;
  const buf = Buffer.alloc(size);
  let got = 0;
  for (let n; got < size && (n = readSync(fd, buf, got, size - got, got)) > 0;) got += n;
  return got === size && buf.equals(want);
}
const postedText = (p: Project, entries: StoredPosted[]) => postedMarkdown({ name: p.name, id: p.id }, entries.map(publicPosted), PRODUCT);
/** Posted.md as this store says, into the project's exact folder: a new one by a link from a temp file (never over a
 *  file someone made meanwhile); the OS's own written through the very file that was checked (cut, then written whole),
 *  so nothing put in its place can be written over. A Posted.md that isn't the OS's own (no mark on its first line), a
 *  link, or a file with a second name is never written. */
function writePostedFile(p: Project, entries: StoredPosted[]): PostedFileState {
  const path = `${p.path}/${POSTED_FILE}`;
  try { realFolder(p); } catch { return { state: "offline", path }; }
  try {
    return inFolder(p, (f): PostedFileState => {
      const text = postedText(p, entries);
      const now = openPosted(f, constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      if (now === "not-ours") return { state: "not-ours", path };
      if (now) {
        try {
          if (holds(now.fd, now.size, text)) return { state: "written", path };
          const bytes = Buffer.from(text);
          ftruncateSync(now.fd, 0);
          for (let at = 0; at < bytes.length;) at += writeSync(now.fd, bytes, at, bytes.length - at, at);
          return { state: "written", path };
        } catch { return { state: "failed", path }; } finally { closeSync(now.fd); }
      }
      const temp = f.at(`.${POSTED_FILE}.${randomUUID().slice(0, 8)}.tmp`);
      try {
        writeFileSync(temp, text, { mode: 0o644, flag: "wx" });
        try { linkSync(temp, f.at(POSTED_FILE)); } catch (e: any) { return { state: e?.code === "EEXIST" ? "not-ours" : "failed", path }; }
        return { state: "written", path };
      } catch { return { state: "failed", path }; } finally {
        try { unlinkSync(temp); } catch { /* never made */ }
      }
    });
  } catch { return { state: "offline", path }; }
}
/** What Posted.md is now, without writing it: "stale" when it's the OS's own but behind this list. */
function postedFileState(p: Project, entries = scopeOf(read(), p).posted): PostedFileState {
  const path = `${p.path}/${POSTED_FILE}`;
  try { realFolder(p); } catch { return { state: "offline", path }; }
  try {
    return inFolder(p, (f): PostedFileState => {
      const now = openPosted(f, READ_FLAGS);
      if (now === null) return { state: entries.length ? "stale" : "none", path };
      if (now === "not-ours") return { state: "not-ours", path };
      try { return { state: holds(now.fd, now.size, postedText(p, entries)) ? "written" : "stale", path }; }
      catch { return { state: "stale", path }; } finally { closeSync(now.fd); }
    });
  } catch { return { state: "offline", path }; }
}

type PostedInput = { what: string; where: PostedPlace; url: string | null; date: string; files: string[]; note: string };
function postedInput(p: Project, input: unknown): PostedInput {
  const v = object(input);
  const where = POSTED_PLACES.find((place) => place === v.where);
  if (!where) throw bad(`Choose where it went: ${POSTED_PLACES.join(", ")}.`);
  const list = v.files === undefined || v.files === null ? [] : typeof v.files === "string" ? v.files.split(",").map((s) => s.trim()).filter(Boolean) : v.files;
  if (!Array.isArray(list)) throw bad("Files must be a list of paths inside the project.");
  if (list.length > POSTED_MAX_FILES) throw bad(`Up to ${POSTED_MAX_FILES} files on one entry.`);
  const real = list.length ? realFolder(p) : "";
  return {
    what: line(v.what, "What went out", 180, true), where, url: webUrl(v.url), date: day(v.date),
    files: [...new Set(list.map((f) => projectFile(p, real, f)))], note: line(v.note, "Note", 500),
  };
}
/** Add one entry. The same thing, to the same place and link, within ten minutes is the same entry (a retry). */
export function addPosted(p: Project, input: unknown, by: string, author: Author = ownerAuthor(by), auto?: { kind: PostedAuto; key: string }) {
  const v = postedInput(p, input);
  const result = change(p, (scope) => {
    const known = auto && scope.posted.find((e) => e.key === auto.key);
    if (known) return { entry: publicPosted(known), duplicate: true };
    const recent = scope.posted.find((e) => e.what === v.what && e.where === v.where && e.url === v.url && Date.now() - Date.parse(e.createdAt) < 10 * 60_000);
    if (recent) {
      if (auto && !recent.key) recent.key = auto.key; // the OS's own log of it, already there by hand: not added again later
      return { entry: publicPosted(recent), duplicate: true };
    }
    // add-only: a full log takes no more, rather than letting the oldest go
    if (scope.posted.length >= POSTED_MAX) throw bad(`This project’s Posted log is full (${POSTED_MAX.toLocaleString("en-US")} entries). Nothing was added.`, 409);
    const entry: StoredPosted = { id: randomUUID(), ...v, by, createdAt: now(), author, ...(auto && { auto: auto.kind, key: auto.key }) };
    scope.posted.unshift(entry);
    return { entry: publicPosted(entry), duplicate: false };
  });
  // (an entry the OS logs for its own publish adds no line: the publish has its own)
  if (!result.duplicate && !auto) {
    try { collab.shelfLine(p, by, `${by} logged a post: “${v.what}” · ${PLACE_LABEL[v.where]}`); }
    catch (error) { console.error("Projects: a Posted line wasn’t added to the activity:", (error as Error)?.message ?? error); }
  }
  // a retry writes Posted.md too, so one that couldn't be written the first time catches up
  return { ...result, file: writePostedFile(p, scopeOf(read(), p).posted) };
}
/** Where the OS published something itself: logged as the OS's own entry, once per thing (its key), never failing the
 *  publish it follows. */
function published(p: Project, entry: { what: string; where: PostedPlace; url: string | null; files?: string[]; note?: string }, by: string, auto: { kind: PostedAuto; key: string }) {
  try {
    const real = entry.files?.length ? realFolder(p) : "";
    const files = (entry.files ?? []).filter((f) => { try { projectFile(p, real, f); return true; } catch { return false; } });
    addPosted(p, { ...entry, files, note: entry.note ?? "" }, by, ownerAuthor(by), auto);
  } catch (error) { console.error("Projects: an automatic Posted entry wasn’t logged:", (error as Error)?.message ?? error); }
}

// ── Made ──────────────────────────────────────────────────
const profileName = (id: string) => config.hermes.profiles.find((x) => x.id === id)?.name ?? (id ? id[0].toUpperCase() + id.slice(1) : id);
export async function madeOf(p: Project): Promise<MadeItem[]> {
  realFolder(p);
  const notes = scopeOf(read(), p).made;
  const prefix = `~${p.id}/`;
  return (await library.list(`~${p.id}`, { recursive: true, limit: 1500 })).filter((a) => a.path.startsWith(prefix)).map((a) => {
    const path = `Assets/${a.path.slice(prefix.length)}`, who = a.meta?.agent ?? a.agent;
    return {
      path, name: a.name, type: a.type, size: a.size, mtime: a.mtime, maker: who ? profileName(String(who)) : null,
      tool: a.meta?.tool ?? a.meta?.engine ?? null, note: Object.hasOwn(notes, path) ? notes[path] : null, link: linkTo(p, path),
    };
  });
}
export function noteMade(p: Project, input: unknown, by: string, author: Author = ownerAuthor(by), owner = false) {
  const v = object(input), real = realFolder(p);
  const path = projectFile(p, real, v.path, "Path");
  if (!path.startsWith("Assets/")) throw bad("Only files under Assets/ are on the Made list.");
  const text = line(v.note ?? v.text, "Note", 300);
  const postedId = v.posted === undefined || v.posted === null || v.posted === "" ? null : line(v.posted, "Posted entry", 64);
  if (!text && !postedId && !owner) throw bad("Write a note (like “used in the launch reel”), or name a Posted entry.");
  return change(p, (scope) => {
    if (postedId && !scope.posted.some((e) => e.id === postedId)) throw bad("That Posted entry couldn’t be found.", 404);
    // build, never destroy: the crew adds a note or changes its own, never someone else's
    const was = Object.hasOwn(scope.made, path) ? scope.made[path] : null;
    if (!owner && was && (was.by !== by || was.author?.via === "owner")) throw bad(`${path} already has a note from ${was.by}. Only the owner changes it.`, 409);
    if (!text && !postedId) { delete scope.made[path]; return { path, note: null }; }
    const note: MadeNote = { text, posted: postedId, by, at: now(), author };
    scope.made[path] = note;
    return { path, note };
  });
}

// ── Skills ────────────────────────────────────────────────
export function addSkill(p: Project, input: unknown, by: string, author: Author = ownerAuthor(by)) {
  const v = object(input);
  const skill: SkillEntry = {
    id: randomUUID(), name: line(v.name, "Skill name", 80, true), where: line(v.where, "Where it lives", 300, true),
    when: line(v.when, "When to use it", 200, true), by, createdAt: now(), author,
  };
  const saved = change(p, (scope) => {
    if (scope.skills.some((s) => s.name.toLowerCase() === skill.name.toLowerCase() && s.where.toLowerCase() === skill.where.toLowerCase()))
      throw bad("That skill is already on this project’s list.", 409);
    if (scope.skills.length >= SKILLS_MAX) throw bad(`A project lists up to ${SKILLS_MAX} skills.`, 409);
    scope.skills.push(skill);
    return skill;
  });
  try { collab.shelfLine(p, by, `${by} added the skill “${skill.name}”`); } catch { /* the skill is saved either way */ }
  return saved;
}
function removeSkill(p: Project, id: string) {
  return change(p, (scope) => {
    const at = scope.skills.findIndex((s) => s.id === id);
    if (at < 0) throw bad("That skill couldn’t be found.", 404);
    scope.skills.splice(at, 1);
    return { ok: true };
  });
}

// A checkout of the project's repo: the project folder or a folder right inside it with a .git, or a folder up to two
// deep in one of the Files workspaces whose .git/config names the repo. Only names are read from it (each
// .claude/skills/<skill>/SKILL.md's name and description, and whether AGENTS.md or CLAUDE.md is at its top); a link is
// never followed, and a remote's address is only compared, never kept.
const LOOK_MAX = 1_500, SKILL_FILES_MAX = 50, SMALL = 64_000;
const plainDir = async (abs: string) => { try { return (await lstat(abs)).isDirectory(); } catch { return false; } };
const plainFile = async (abs: string) => { try { const st = await lstat(abs); return st.isFile() && st.nlink === 1 && st.size <= SMALL ? st : null; } catch { return null; } };
/** A small file's text, read from what was opened: no link anywhere on its path (its folder opened part by part from
 *  "/" with no link followed, server/files.ts openFolderNoFollow; macOS, for development, the leaf only), one name,
 *  under 64 KB. "" otherwise. The paths here are under real paths (the project's, a workspace's), so a link on the way
 *  is something put there since. */
function smallText(abs: string) {
  let fd: number;
  try {
    if (process.platform === "linux") {
      const dir = openFolderNoFollow(dirname(abs));
      try { fd = openSync(`/proc/self/fd/${dir}/${basename(abs)}`, READ_FLAGS); } finally { closeSync(dir); }
    } else fd = openSync(abs, READ_FLAGS);
  } catch { return ""; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > SMALL) return "";
    const buf = Buffer.alloc(st.size);
    let got = 0;
    for (let n; got < buf.length && (n = readSync(fd, buf, got, buf.length - got, got)) > 0;) got += n;
    return buf.toString("utf8", 0, got);
  } catch { return ""; } finally { closeSync(fd); }
}
async function children(abs: string, budget: { left: number }) {
  const out: string[] = [];
  const dir = await opendir(abs).catch(() => null);
  if (!dir) return out;
  try {
    for (;;) {
      const e = await dir.read().catch(() => null);
      if (!e || --budget.left < 0) break;
      if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") out.push(e.name);
    }
  } finally { await dir.close().catch(() => {}); }
  return out.sort((a, b) => a.localeCompare(b));
}
async function namesRepo(abs: string, owner: string, name: string) {
  const configFile = join(abs, ".git", "config");
  if (!(await plainDir(join(abs, ".git"))) || !(await plainFile(configFile))) return false;
  // a url only counts in a [remote "…"] section (a submodule's names another repo)
  let remote = false;
  for (const line of smallText(configFile).split(/\r?\n/)) {
    const section = /^\s*\[\s*([^\]]*?)\s*\]/.exec(line);
    if (section) { remote = /^remote\s+"[^"]*"$/i.test(section[1]); continue; }
    const url = remote && /^\s*url\s*=\s*(\S+)\s*$/i.exec(line);
    if (url && remoteIs(url[1], owner, name)) return true;
  }
  return false;
}
const front = (text: string, key: string) => {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const m = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(head);
  return m ? plainLine(redact(m[1].replace(/^["']|["']$/g, ""))).slice(0, 200) : "";
};
async function readCheckout(abs: string, where: string, open: RepoCheckout["open"], root: string): Promise<RepoCheckout> {
  const skills: RepoSkill[] = [];
  const base = join(abs, ".claude", "skills");
  if (await plainDir(join(abs, ".claude")) && await plainDir(base)) {
    for (const dir of await children(base, { left: 400 })) {
      if (skills.length >= SKILL_FILES_MAX) break;
      const file = join(base, dir, "SKILL.md");
      if (!(await plainDir(join(base, dir))) || !(await plainFile(file))) continue;
      const text = smallText(file);
      skills.push({ name: front(text, "name") || dir, when: front(text, "description"), path: [root, ".claude/skills", dir, "SKILL.md"].filter(Boolean).join("/") });
    }
  }
  const guides: string[] = [];
  for (const g of ["AGENTS.md", "CLAUDE.md"]) if (await plainFile(join(abs, g))) guides.push(root ? `${root}/${g}` : g);
  const contributing = (await plainFile(join(abs, "CONTRIBUTING.md"))) ? (root ? `${root}/CONTRIBUTING.md` : "CONTRIBUTING.md") : null;
  return { where, open, root, skills, guides, contributing, contributingLink: null };
}
const found = new Map<string, { at: number; list: Promise<RepoCheckout[]> }>();
async function findCheckouts(p: Project, real: string, repo: { owner: string; name: string } | null): Promise<RepoCheckout[]> {
  const out: RepoCheckout[] = [];
  const isGit = async (abs: string) => { try { const st = await lstat(join(abs, ".git")); return st.isDirectory() || st.isFile(); } catch { return false; } };
  // in the project's own folder
  if (await isGit(real)) out.push(await readCheckout(real, `${p.name} (its folder)`, { project: p.id }, ""));
  for (const sub of await children(real, { left: 400 })) {
    if (await isGit(join(real, sub))) out.push(await readCheckout(join(real, sub), `${p.name} / ${sub}`, { project: p.id }, sub));
  }
  if (!repo) return out;
  // in a Files workspace, by the repo it names
  const budget = { left: LOOK_MAX };
  for (const ws of files.workspaces()) {
    if (!ws.exists || budget.left <= 0) continue;
    let rootReal: string;
    try { rootReal = realpathSync.native(ws.path); } catch { continue; }
    if (rootReal === real || rootReal.startsWith(real + sep)) continue; // inside the project: read above
    const level = async (abs: string, depth: number): Promise<void> => {
      if (budget.left <= 0) return;
      if (await namesRepo(abs, repo.owner, repo.name)) {
        const rel = relative(rootReal, abs).split(sep).join("/");
        if (!out.some((c) => "ws" in c.open && c.open.ws === ws.index && c.root === rel)) out.push(await readCheckout(abs, `${ws.name}${rel ? ` / ${rel}` : ""}`, { ws: ws.index }, rel));
        return;
      }
      if (depth >= 2) return;
      for (const sub of await children(abs, budget)) await level(join(abs, sub), depth + 1);
    };
    await level(rootReal, 0);
  }
  return out;
}
export async function skillsOf(p: Project) {
  const real = realFolder(p);
  const repo = parseRepo(projects.repoAddress(p));
  const key = `${p.path}\n${repo?.github ? repo.url : ""}`;
  const hit = found.get(key);
  let list: Promise<RepoCheckout[]>;
  if (hit && Date.now() - hit.at < 5 * 60_000) list = hit.list;
  else {
    list = findCheckouts(p, real, repo?.github ? { owner: repo.owner, name: repo.name } : null).catch(() => []);
    found.set(key, { at: Date.now(), list });
  }
  const origin = osOrigin(), ref = projects.projectRef(p.path);
  const checkouts = (await list).map((c) => ({
    ...c, contributingLink: c.contributing ? agentLink("project" in c.open ? fileLink(origin, { id: p.id, ref }, c.contributing) : workspaceLink(origin, c.open.ws, c.contributing)) : null,
  }));
  return { skills: scopeOf(read(), p).skills, repo: repo?.url ?? null, checkouts };
}

// ── The handoff's part (server/project-collab.ts handoff: the owner's and the crew's, never a project key's) ──
const handOver = (path: string) => !path.split("/").some(isBlockedFolder);
collab.setShelfReader(async (p) => {
  const safe = <T,>(run: () => T, none: T) => { try { return run(); } catch { return none; } };
  const skills = await skillsOf(p).catch(() => null);
  return {
    // the handoff goes to any AI the owner pastes it into: never a file in a Chats, Finance or Private folder, at any depth
    latest: await latest(p, 40).then((files) => latestForAgent(p, files.filter((f) => handOver(f.path)).slice(0, 5))).catch(() => []),
    posted: safe(() => postedOf(p).slice(0, 10).map(({ date, what, where, url, by, files: f, author }) => ({ date, what, where, url, by, files: f.filter(handOver), source: projectSource(author) })), []),
    skills: [
      ...(skills?.skills ?? []).map(({ name, where, when, author }) => ({ name, where, when, source: projectSource(author) })),
      ...(skills?.checkouts ?? []).flatMap((c) => c.skills.map((s) => ({ name: s.name, where: `${c.where}: ${s.path.slice(c.root ? c.root.length + 1 : 0)}`, when: s.when, source: unknownSource }))),
    ],
    postedFile: linkTo(p, POSTED_FILE), // its link (never the folder's path: the handoff names no path on the disk)
    // the repo's "How to make a change" (CONTRIBUTING.md), first found: the handoff opens with it
    contributing: (skills?.checkouts ?? []).filter((c) => c.contributingLink).map((c) => ({ where: c.where, link: c.contributingLink! }))[0] ?? null,
    builds: await builds.latestForHandoff(p).catch(() => []),
  };
});
collab.setShelfHook((p, entry, by, auto) => published(p, entry, by, auto));
// An Instagram post whose link was just recorded: logged in its project's Posted, when its account is a project's
instagram.setPostedHook((post, by) => {
  const p = post.project ? projects.find(post.project) : null;
  if (!p) return;
  published(p, { what: `${post.code} · ${post.title}`, where: "instagram", url: post.url, note: [post.to && `Went to ${post.to}.`, post.folder && `Its folder: ${post.folder}`].filter(Boolean).join(" ") }, by, { kind: "instagram", key: `ig:${post.id}:${post.url}` });
});

// ── The routes ────────────────────────────────────────────
type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = { on: (method: string, pattern: string, h: Handler) => void; json: (res: ServerResponse, status: number, data: unknown) => void; body: (req: IncomingMessage, max: number) => Promise<unknown> };
const MAX_BODY = 32_000;
const readInput = (body: Kit["body"], req: IncomingMessage) => body(req, MAX_BODY).catch((error: unknown) => {
  if (error instanceof SyntaxError) throw bad("Send valid details.");
  if (error instanceof Error && error.message === "body too large") throw bad("Those details are too large.", 413);
  throw error;
});

export function registerOwner({ on, json, body }: Kit, ownerOf: (req: IncomingMessage) => string | null) {
  const route = (method: string, suffix: string, run: (p: Project, input: unknown, id: string, by: string, url: URL) => unknown) => {
    on(method, "/os/api/projects/:project/" + suffix, async (req, res, url, [project, id]) => {
      const by = ownerOf(req);
      if (by === null) throw bad("Only the owner can manage this project here.", 403);
      const input = method === "GET" || method === "DELETE" ? undefined : await readInput(body, req);
      const p = collab.projectFor(project);
      // the page says which folder it showed (its lasting name): another folder that took this id meanwhile gets nothing
      if (input && typeof input === "object" && !Array.isArray(input) && "projectRef" in input && (input as { projectRef: unknown }).projectRef !== projects.projectRef(p.path))
        throw bad("This project moved or went offline. Reload before sending.", 409);
      json(res, 200, await run(p, input, id, by, url));
    });
  };
  route("GET", "latest", (p, _i, _id, _by, url) => latestOf(p, url));
  route("GET", "posted", (p) => ({ posted: postedOf(p), file: postedFileState(p) }));
  route("POST", "posted", (p, input, _id, by) => addPosted(p, input, by));
  route("GET", "made", async (p) => ({ made: await madeOf(p) }));
  route("POST", "made/note", (p, input, _id, by) => noteMade(p, input, by, ownerAuthor(by), true));
  route("GET", "skills", (p) => skillsOf(p));
  route("POST", "skills", (p, input, _id, by) => addSkill(p, input, by));
  route("DELETE", "skills/:id", (p, _input, id) => removeSkill(p, id));
}

export function registerAgent({ on, json, body }: Kit, who: (req: IncomingMessage) => string) {
  const base = "/os/api/agent/projects/:project";
  const reading = (suffix: string, run: (p: Project, url: URL) => unknown) =>
    on("GET", base + suffix, async (_req, res, url, [ref]) => json(res, 200, await run(collab.projectFor(ref, true), url)));
  reading("/files/latest", async (p, url) => ({ policy: collab.PROJECT_DATA_POLICY, files: latestForAgent(p, (await latestOf(p, url)).files) }));
  reading("/posted", (p) => ({
    policy: collab.PROJECT_DATA_POLICY, file: postedFileState(p),
    posted: postedOf(p).map((entry) => ({ ...agentItem(entry), files: entry.files })),
  }));
  reading("/made", async (p) => ({ policy: collab.PROJECT_DATA_POLICY, made: (await madeOf(p)).map((f) => agentFile({ ...f, source: unknownSource, ...(f.note && { note: agentItem(f.note) }) })) }));
  reading("/skills", async (p) => {
    const view = await skillsOf(p);
    return { policy: collab.PROJECT_DATA_POLICY, ...agentData(view), skills: view.skills.map(agentItem),
      checkouts: view.checkouts.map((c) => ({
        ...agentData(c), root: c.root, guides: c.guides, contributing: c.contributing, source: unknownSource,
        skills: c.skills.map((s) => agentFile({ ...s, source: unknownSource })),
      })) };
  });
  const write = (suffix: string, action: string, run: (p: Project, input: unknown, by: string, author: Author) => unknown, said: (out: any) => string) => {
    on("POST", base + suffix, async (req, res, _url, [ref]) => {
      const by = who(req), input = await readInput(body, req), p = collab.projectFor(ref, true);
      const out = run(p, input, by, collab.authorOf(input, collab.crewWho(by)));
      log(by, action, p.id, said(out).slice(0, 120));
      json(res, 200, out);
    });
  };
  write("/posted", "projects.posted.add", (p, input, by, author) => addPosted(p, input, by, author), (out) => out.duplicate ? "already logged" : `logged “${out.entry?.what ?? ""}”`);
  write("/made/note", "projects.made.note", (p, input, by, author) => noteMade(p, input, by, author), (out) => `noted ${out.path}`);
  write("/skills", "projects.skills.add", (p, input, by, author) => addSkill(p, input, by, author), (out) => `added the skill “${out.name}”`);
}

