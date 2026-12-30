// Office: documents, spreadsheets, presentations and PDFs edited in the browser (src/office/). There is no office server:
// the editors run in the page, and this file only moves a document's bytes to and from disk. Every path goes through the
// Files workspaces (server/files.ts, incl. project folders "p:<id>") or the Library (server/library.ts) — their containment
// checks and filing rules decide what can be read and written; nothing here takes an absolute path.
//   • Saving refuses a file that changed on disk since it was opened (its "rev" is mtime + size): 409, never a clobber.
//   • The first save over a file the OS didn't write keeps the original next to it as "<name> (original).<ext>";
//     that copy is made once and never written again (it can't be saved over either).
//   • New files and exports never overwrite: a clash gets " 2", " 3"…
//   • Caps per type are in src/lib/office.ts (OFFICE_MAX); what arrives must look like what its name says it is.
// App data: data/office/recent.json (what was opened lately). Signatures and the signing certificate: server/office-sign.ts.
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import type { IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { config, DATA } from "./config.ts";
import * as features from "./features.ts";
import * as files from "./files.ts";
import * as library from "./library.ts";
import * as projects from "./projects.ts";
import { linkedAside, linkedNow, sourceOf } from "./linked.ts";
import {
  OFFICE_EXT, OFFICE_MAX, cleanFileName, extOf, fileLoc, libLoc, linkedLoc, locFolder, locIn, mb, officeKind, originalName, parseLoc, stemOf,
  type Loc, type OfficeFolder, type OfficeMeta, type OfficeRecent,
} from "../src/lib/office.ts";

// THE switch: the "office" feature (server/features.ts; config `features.office`, Settings → Features). Asked each
// time, so a flip takes hold without a restart; every /os/api/office/ route answers 404 while it's off (the feature gate
// in server/index.ts).
export const officeOn = () => features.on("office");
// Where "New" saves when nothing else says so: a folder in the Library (config `office.saveTo`, default "Documents").
const saveTo = () => String((config as any).office?.saveTo ?? "Documents").replace(/^\/+|\/+$/g, "") || "Documents";

const DIR = join(DATA, "office");
const RECENT = join(DIR, "recent.json");
const fail = (code: number, message: string, extra?: Record<string, unknown>) => Object.assign(new Error(message), { code, extra });
const rev = (st: Stats) => `${Math.round(st.mtimeMs)}-${st.size}`;
const KEPT = /\(original\)\.[A-Za-z0-9]+$/;
const TYPES = Object.keys(OFFICE_EXT).map((e) => `.${e}`).join(", ");

type Target = { loc: Loc; abs: string; label: string; why: string | null; mkdir: boolean; name: string; ext: string };
// a file linked in a chat (server/linked.ts) opens to read: it sits outside the OS's folders, so nothing is written there
const FROM_CHAT = "This file came from a chat and sits outside the OS's folders, so it opens read-only. Save a copy to keep your changes.";
function target(loc: string, anyType = false): Target {
  const p = parseLoc(loc);
  if (!p) throw fail(400, "That isn't a file the OS can open.");
  if (p.src === "linked") {
    const asked = `/${p.path}`, name = basename(asked), ext = extOf(name);
    if (!anyType && !officeKind(name)) throw fail(400, `Office opens ${TYPES}.`);
    let abs: string;
    try { abs = linkedNow(asked, p.from); } catch (e: any) { throw fail(typeof e?.code === "number" ? e.code : 400, e?.message ?? String(e)); }
    const src = sourceOf(p.from); // an add-on's own source says where its files are from
    return { loc: linkedLoc(p.from, asked), abs, label: src?.label ?? "From a chat", why: src?.why ?? FROM_CHAT, mkdir: false, name, ext };
  }
  let t: ReturnType<typeof files.officePath>;
  try { t = p.src === "library" ? library.officePath(p.path) : files.officePath(files.wsOf(p.ws), p.path); }
  catch (e: any) { throw fail(typeof e?.code === "number" ? e.code : 400, e?.message ?? String(e)); }
  const name = basename(t.abs), ext = extOf(name);
  if (!anyType && !officeKind(name)) throw fail(400, `Office opens ${TYPES}.`);
  const why = t.why ?? (KEPT.test(name) ? "This is the original that was kept. Save a copy to work on it." : null);
  return { loc: p.src === "library" ? libLoc(p.path) : fileLoc(p.ws, t.rel), abs: t.abs, label: t.label, why, mkdir: t.mkdir, name, ext };
}
/** Before a request about files linked in chats: each chat is read off to the side (server/linked.ts), and what's found is
 *  known when `target` asks. Whatever is wrong with one, `target` says it. */
export const chatsRead = (locs: string[] = loadRecent().map((r) => r.loc)) => Promise.all(locs.map(async (loc) => { const p = parseLoc(loc); if (p?.src === "linked") await linkedAside(p.from, `/${p.path}`).catch(() => {}); }));
const tilde = (abs: string) => { const h = homedir(); return abs === h || abs.startsWith(h + "/") ? `~${abs.slice(h.length)}` : abs; };
const where = (t: Target) => {
  const p = parseLoc(locFolder(t.loc))!, dir = p.path;
  if (p.src === "linked") return `${t.label} → ${tilde(`/${dir}`)}`;
  return dir ? `${t.label} → ${dir}` : t.label;
};

function statFile(t: Target) {
  let st: Stats;
  try { st = statSync(t.abs); } catch { throw fail(404, "That file isn't there any more. It was moved, renamed or deleted."); }
  if (!st.isFile()) throw fail(400, "That's a folder, not a file.");
  return st;
}
function meta(t: Target, st: Stats): OfficeMeta {
  const folder = locFolder(t.loc);
  let canCreate = false;
  try { canCreate = !target(locIn(folder, `x.${t.ext}`)).why; } catch {}
  return {
    loc: t.loc, name: t.name, ext: t.ext, kind: officeKind(t.name)!, size: st.size, rev: rev(st), mtime: st.mtime.toISOString(),
    writable: !t.why, why: t.why, where: where(t), folder, canCreate, hasOriginal: existsSync(join(dirname(t.abs), originalName(t.name))),
  };
}

/** What the editor needs before it fetches the bytes; opening a file puts it at the top of the recent list. */
export function open(loc: string): OfficeMeta {
  const t = target(loc), st = statFile(t);
  if (st.size > OFFICE_MAX[t.ext]) throw fail(413, `${t.name} is ${mb(st.size)}. The OS opens .${t.ext} files up to ${mb(OFFICE_MAX[t.ext])}.`);
  const m = meta(t, st);
  touch(m);
  return m;
}
/** A file's bytes, for code that has to look inside it on the server (verifying a signed PDF). */
export function readBuffer(loc: string) {
  const f = fileOf(loc);
  return { ...f, buf: readFileSync(f.abs) };
}
/** The file itself, for sendFile. */
export function fileOf(loc: string) {
  const t = target(loc), st = statFile(t);
  if (st.size > OFFICE_MAX[t.ext]) throw fail(413, `${t.name} is over ${mb(OFFICE_MAX[t.ext])}.`);
  return { abs: t.abs, rev: rev(st), name: t.name };
}

async function readBody(req: IncomingMessage, max: number, what: string) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw fail(413, `That's over ${mb(max)}, the most the OS saves for ${what}.`); chunks.push(c); }
  return Buffer.concat(chunks);
}
// what arrives must be what its name says: a zip for Word / Excel / PowerPoint, a PDF, a deck, or plain text
function check(ext: string, buf: Buffer) {
  const bad = (what: string) => fail(400, `That doesn't look like ${what}, so nothing was saved.`);
  if (["docx", "xlsx", "pptx"].includes(ext)) { if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) throw bad(`a .${ext} file`); }
  else if (ext === "pdf") { if (!buf.subarray(0, 1024).includes("%PDF-")) throw bad("a PDF"); }
  else if (ext === "bwdeck") { let j: any = null; try { j = JSON.parse(buf.toString("utf8")); } catch {} if (!j || typeof j !== "object" || !Array.isArray(j.slides)) throw bad("a presentation"); }
  else if (buf.subarray(0, 8000).includes(0)) throw bad("text");
}
function writeAtomic(abs: string, buf: Buffer) {
  const tmp = join(dirname(abs), `.bwos-${randomUUID().slice(0, 8)}.tmp`);
  try { writeFileSync(tmp, buf, { flag: "wx" }); renameSync(tmp, abs); } // readers never see half a file
  catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
}

/** Save over the file that was opened. `rev` is what the editor last saw; `original` keeps the untouched file first. */
export async function save(loc: string, req: IncomingMessage, opts: { rev: string; original?: boolean }) {
  const t = target(loc);
  if (t.why) throw fail(403, t.why);
  const stale = () => {
    if (!existsSync(t.abs)) throw fail(409, "This file was moved or deleted while you had it open. Save a copy to keep your work.", { changed: true, gone: true });
    const now = rev(statFile(t));
    if (now !== opts.rev) throw fail(409, "This file changed somewhere else since you opened it. Reload it, or save yours as a copy.", { changed: true, rev: now });
  };
  stale();
  const buf = await readBody(req, OFFICE_MAX[t.ext], `.${t.ext} files`);
  check(t.ext, buf);
  stale(); // again, right before writing: the upload took a moment
  let kept: string | null = null;
  if (opts.original) {
    const o = target(locIn(locFolder(t.loc), originalName(t.name)), true);
    if (!existsSync(o.abs)) { copyFileSync(t.abs, o.abs, constants.COPYFILE_EXCL); kept = o.name; } // once; never written again
  }
  writeAtomic(t.abs, buf);
  const st = statFile(t), m = meta(t, st);
  touch(m);
  return { rev: m.rev, size: st.size, mtime: m.mtime, kept, hasOriginal: m.hasOriginal };
}

/** A new file in `folder` (a New document, an export, "save a copy"). Never overwrites: a clash gets " 2", " 3"… */
export async function create(folder: string, rawName: string, req: IncomingMessage) {
  const ext = extOf(cleanFileName(rawName));
  if (!OFFICE_EXT[ext]) throw fail(400, `Give it a name ending in one of ${TYPES}.`);
  target(locIn(folder, cleanFileName(rawName))); // a bad folder is refused before the upload is read
  return createBuffer(folder, rawName, await readBody(req, OFFICE_MAX[ext], `.${ext} files`));
}
/** The same, for bytes the server made itself (a digitally signed PDF — server/office-sign.ts). */
export function createBuffer(folder: string, rawName: string, buf: Buffer) {
  const name = cleanFileName(rawName), ext = extOf(name);
  if (!name || !stemOf(name) || !OFFICE_EXT[ext]) throw fail(400, `Give it a name ending in one of ${TYPES}.`);
  const first = target(locIn(folder, name));
  if (first.why) throw fail(403, first.why);
  const dir = dirname(first.abs);
  if (!existsSync(dir)) { if (!first.mkdir) throw fail(404, "That folder doesn't exist."); mkdirSync(dir, { recursive: true }); }
  else if (!statSync(dir).isDirectory()) throw fail(400, "That isn't a folder.");
  if (buf.length > OFFICE_MAX[ext]) throw fail(413, `That's over ${mb(OFFICE_MAX[ext])}, the most the OS saves for .${ext} files.`);
  check(ext, buf);
  for (let i = 1; i < 500; i++) {
    const t = i === 1 ? first : target(locIn(folder, `${stemOf(name)} ${i}.${ext}`));
    if (t.why) throw fail(403, t.why);
    try { writeFileSync(t.abs, buf, { flag: "wx" }); } catch (e: any) { if (e?.code === "EEXIST") continue; throw e; }
    const m = meta(t, statFile(t));
    touch(m);
    return m;
  }
  throw fail(409, "Couldn't find a free name in that folder.");
}

// ── Recent documents (newest first; what's gone or unreadable drops out) ──
type RecentRow = { loc: Loc; at: string };
const loadRecent = (): RecentRow[] => { try { const j = JSON.parse(readFileSync(RECENT, "utf8")); return Array.isArray(j) ? j.filter((r) => r && typeof r.loc === "string" && typeof r.at === "string") : []; } catch { return []; } };
function saveRecent(rows: RecentRow[]) {
  mkdirSync(DIR, { recursive: true });
  const tmp = `${RECENT}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(rows.slice(0, 60), null, 1), { mode: 0o600 });
  renameSync(tmp, RECENT);
}
function touch(m: OfficeMeta) {
  try { saveRecent([{ loc: m.loc, at: new Date().toISOString() }, ...loadRecent().filter((r) => r.loc !== m.loc)]); } catch (e: any) { console.error(`office: recent list: ${e?.message ?? e}`); }
}
export function recent(): OfficeRecent[] {
  const out: OfficeRecent[] = [];
  for (const r of loadRecent()) {
    try { const t = target(r.loc), st = statFile(t); out.push({ loc: t.loc, name: t.name, kind: officeKind(t.name)!, where: where(t), at: r.at, size: st.size }); } catch {}
    if (out.length >= 40) break;
  }
  return out;
}
export function forget(loc: string) { saveRecent(loadRecent().filter((r) => r.loc !== loc)); return { ok: true }; }

/** Where New can save: the scoped project's Docs/ (or its folder), then the Library's documents folder. */
export function folders(project?: string | null): { default: OfficeFolder | null; folders: OfficeFolder[] } {
  const out: OfficeFolder[] = [];
  const ok = (loc: Loc, label: string) => { try { const t = target(locIn(loc, "x.docx")); if (!t.why && (t.mkdir || existsSync(dirname(t.abs)))) out.push({ loc, label }); } catch {} };
  if (project && projects.ID.test(project)) {
    let name = project;
    try { name = projects.get(project).name; } catch {}
    ok(fileLoc(`p:${project}`, "Docs"), `${name} → Docs`);
    ok(fileLoc(`p:${project}`, "Files"), `${name} → Files`);
  }
  ok(libLoc(saveTo()), `Library → ${saveTo()}`);
  return { default: out[0] ?? null, folders: out };
}

/** Which Office address an absolute path has, if it's inside the Library, a project or a Files workspace (agents' MEDIA: links);
 *  anywhere else, given the chat that linked it, its read-only address from that chat. */
export function locate(abs: string, from = "") {
  if (typeof abs !== "string" || !abs.startsWith("/") || !officeKind(abs)) throw fail(400, "not an Office file");
  // from a room, only what the owner or one of the OS's own agents linked there, wherever it is (server/media.ts says why)
  if (from.startsWith("room:")) {
    try { linkedNow(abs, from); } catch (e: any) { throw fail(typeof e?.code === "number" ? e.code : 400, e?.message ?? String(e)); }
  }
  const inside = (base: string) => (abs.startsWith(base.replace(/\/+$/, "") + "/") ? abs.slice(base.replace(/\/+$/, "").length + 1) : null);
  const tries: Loc[] = [];
  const lib = inside(config.library.root);
  if (lib) tries.push(libLoc(lib));
  for (const p of projects.agentList().projects) { const rel = inside(p.path); if (rel) tries.push(fileLoc(`p:${p.id}`, rel)); }
  for (const w of files.workspaces().sort((a, b) => Number(b.writable) - Number(a.writable) || b.path.length - a.path.length)) { const rel = inside(w.path); if (rel) tries.push(fileLoc(w.index, rel)); }
  if (from) tries.push(linkedLoc(from, abs));
  for (const loc of tries) { try { const t = target(loc); statFile(t); return { loc: t.loc, name: t.name }; } catch {} }
  throw fail(404, "That file isn't in the Library, a project or a Files workspace.");
}

// ── PDFs for agents (the agent API's pdf.fields and pdf.fill, server/agent-routes.ts) ──
// An agent names a PDF the way it names anything else: a Library path, a path inside a project's folder, or a path inside
// its own Outputs folder on the NAS (§6c). It reads through the same addresses and rules as the editors; what it writes
// is always a new file (next to the original when that folder can be written, else in its Outputs), never over one.
const outputsOf = (agent: string) => {
  const root = config.agentFiles.root;
  if (!root) throw fail(404, "This OS has no agents folder (agentFiles.root), so there's no Outputs folder.");
  const p = config.hermes.profiles.find((x) => x.id === agent || x.name.toLowerCase() === agent.toLowerCase());
  const dir = join(root, p?.name ?? agent.charAt(0).toUpperCase() + agent.slice(1), "Outputs");
  if (!existsSync(dir)) throw fail(404, "Your Outputs folder isn't there (is the NAS mounted?).");
  return dir;
};
const inside = (dir: string, rel: string) => {
  const clean = String(rel ?? "").replace(/^\/+/, "");
  if (!clean || clean.split("/").some((s) => s === ".." || s.startsWith("."))) throw fail(400, "Give a plain path inside the folder (no .., no hidden names).");
  const abs = join(dir, clean), real = existsSync(abs) ? realpathSync(abs) : abs, base = realpathSync(dir);
  if (real !== base && !real.startsWith(base + "/")) throw fail(403, "That path leads out of the folder.");
  return abs;
};
export type AgentPdf = { abs: string; name: string; loc: Loc | null; folder: Loc | null; outputs: string | null; where: string };
export function agentPdf(agent: string, q: { path?: unknown; project?: unknown; outputs?: unknown }): AgentPdf & { buf: Buffer } {
  const path = typeof q.path === "string" ? q.path.trim() : "";
  if (!path) throw fail(400, "Say which PDF: path (a Library path; with project, a path inside that project's folder; with outputs, inside your Outputs).");
  if (extOf(path) !== "pdf") throw fail(400, "That isn't a .pdf file.");
  if (q.outputs === true || q.outputs === "true") {
    const dir = outputsOf(agent), abs = inside(dir, path);
    if (!existsSync(abs)) throw fail(404, "That file isn't in your Outputs folder.");
    const st = statSync(abs);
    if (st.size > OFFICE_MAX.pdf) throw fail(413, `That PDF is over ${mb(OFFICE_MAX.pdf)}.`);
    return { abs, name: basename(abs), loc: null, folder: null, outputs: dirname(abs), where: `Outputs/${dirname(path) === "." ? "" : dirname(path)}`.replace(/\/$/, ""), buf: readFileSync(abs) };
  }
  let loc: Loc;
  if (q.project !== undefined && q.project !== null && q.project !== "") {
    const s = String(q.project).trim(), p = projects.resolveRef(s);
    if (!p) throw projects.absent(s) ?? fail(400, `There's no project "${s}".`);
    loc = fileLoc(`p:${p.id}`, path);
  } else loc = libLoc(path);
  const f = readBuffer(loc), t = target(loc);
  return { abs: f.abs, name: f.name, loc: t.loc, folder: locFolder(t.loc), outputs: null, where: where(t), buf: f.buf };
}
/** A new file from an agent: next to the original if that folder takes new files, else (or when asked) in its Outputs. */
export function agentPdfWrite(agent: string, src: AgentPdf, name: string, buf: Buffer, to: "next" | "outputs" = "next", opts?: { allowOutputsFallback?: boolean }): { name: string; where: string; path: string; loc: Loc | null } {
  const allowOutputs = opts?.allowOutputsFallback !== false;
  if (to === "next" && src.folder) {
    try { const m = createBuffer(src.folder, name, buf); return { name: m.name, where: m.where, path: parseLoc(m.loc)!.path, loc: m.loc }; }
    catch (e: any) { if (!allowOutputs || e?.code !== 403) throw e; } // a read-only folder: the agent's Outputs instead (crew only)
  }
  if (!allowOutputs) throw fail(403, "That folder is read-only for scoped AI connections.");
  const dir = to === "next" && src.outputs ? src.outputs : outputsOf(agent), clean = cleanFileName(name);
  if (extOf(clean) !== "pdf") throw fail(400, "The new file's name has to end in .pdf.");
  check("pdf", buf);
  for (let i = 1; i < 500; i++) {
    const n = i === 1 ? clean : `${stemOf(clean)} ${i}.pdf`, abs = join(dir, n);
    try { writeFileSync(abs, buf, { flag: "wx" }); } catch (e: any) { if (e?.code === "EEXIST") continue; throw e; }
    const base = outputsOf(agent);
    return { name: n, where: dir === base ? "Outputs" : `Outputs/${dir.slice(base.length + 1)}`, path: abs, loc: null };
  }
  throw fail(409, "Couldn't find a free name in that folder.");
}