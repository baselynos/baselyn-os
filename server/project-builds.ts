import { agentData, projectSource, unknownSource } from "./project-source.ts";
// App builds on the project shelf (src/lib/project-builds.ts has the shared rules). For every project:
//   • Android: the .apk files in its Builds/ folder, found by themselves (the newest 500 by their time, with size, time
//     and the file's fingerprint, SHA-256, worked out here and kept by the file's identity so a file isn't read again on
//     every look), and the ones someone logged (a label, notes, a day). The owner can upload an .apk into Builds/ (never
//     over a file).
//   • iPhone: a TestFlight link (https://testflight.apple.com/join/<code> only), with its label, notes and day.
//   • Shared: off for every build until the owner turns it on. Turning it on copies the logged Android file into the OS's
//     own private folder (data/project-builds-shared, 700; each copy 600, written whole, read back and checked against
//     the fingerprint that was logged), and the share link hands out that copy and nothing else: a file changed or
//     swapped in Builds/ afterwards never reaches a visitor. Unsharing, replacing or taking a build off the list removes
//     its copy. The share page's App Builds card is drawn from what's saved here alone (no file is opened for it); an
//     Android build downloads only for a visitor signed in with the link's collaborator PIN, checked before anything is
//     opened and again right before the answer starts (server/project-collab.ts gates it).
// The project's files are only read (and an upload added): nothing here renames, moves or deletes one. Taking a build off
// the list never touches its file. The store is data/project-builds.json (600), one scope per project folder, written whole;
// rows it can't read are kept as they are and left out of everything.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  appendFileSync, closeSync, constants, createReadStream, existsSync, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync,
  readlinkSync, readSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync, type BigIntStats,
} from "node:fs";
import { open as openHandle, type FileHandle } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Opened } from "./app-line/fence.ts";
import { blocked } from "./blocked.ts";
import { DATA, config } from "./config.ts";
import { ContentError } from "./content-files.ts";
import { log } from "./content.ts";
import * as collab from "./project-collab.ts";
import * as features from "./features.ts";
import { openFolderNoFollow, openPublicFile, type OpenedFile } from "./files.ts";
import { hostOf, hostText } from "./host-name.ts";
import * as projects from "./projects.ts";
import type { Project } from "./projects.ts";
import { SHARE_HEADERS } from "./project-share.ts";
import { linkMay, streamSlot } from "./share-limits.ts";
import { dayKey, TZ } from "../src/lib/when.ts";
import { plainLine, plainLines, type Author } from "../src/lib/project-collab.ts";
import {
  APK_UPLOAD_MAX, BUILD_LABEL_MAX, BUILD_NOTES_MAX, BUILD_PLATFORMS, BUILDS_FOLDER, BUILDS_MAX, PLATFORM_LABEL, apkName, labelFromFile, newestFirst,
  testflightUrl, type BuildEntry, type BuildFileState, type BuildPlatform, type BuildsAnswer, type BuildView, type SharedBuild,
} from "../src/lib/project-builds.ts";

const FILE = join(DATA, "project-builds.json");
/** The shared builds' private copies: only this module reads or writes here, and no file route of the OS opens it. */
export const COPIES = join(DATA, "project-builds-shared");
const bad = (message: string, code = 400) => new ContentError(code, message);
const now = () => new Date().toISOString();
const today = () => dayKey(new Date(), config.jot.timezone || TZ);
const dayOf = (iso: string) => dayKey(new Date(iso), config.jot.timezone || TZ);
const testing = process.env.NODE_ENV === "test";
/** The biggest Android file the OS reads, copies or takes in (a test run may set a smaller one, to see the limit work). */
const fileMax = () => (testing && Number(process.env.BWOS_BUILDS_FILE_MAX) > 0 ? Number(process.env.BWOS_BUILDS_FILE_MAX) : APK_UPLOAD_MAX);
const TOO_BIG = "Android app files can be up to 1 GB here.";
const CHANGED = "This file changed since the build was logged. Use the file as it is now first, then share it.";
const SHIFTED = "The file changed while the OS was reading it. Try again in a moment.";
const UNREACHABLE = "This project’s folder isn’t reachable right now.";

// ── The store ─────────────────────────────────────────────
/** The private copy a shared Android build hands out (server only: never sent to a browser or an agent). */
type Copy = { name: string; sha256: string; size: number; at: string };
type Stored = BuildEntry & { copy?: Copy | null };
type Scope = { path: string; builds: Stored[]; odd: unknown[] };
type Store = { scopes: Scope[]; odd: unknown[] };
const SHA = /^[0-9a-f]{64}$/;
const COPY_NAME = /^[0-9a-f-]{36}\.apk$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
const nullOr = (v: unknown, ok: (v: unknown) => boolean) => v === null || v === undefined || ok(v);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const sizeOk = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
function copyOf(v: unknown): Copy | null | undefined {
  if (v === null || v === undefined) return v;
  if (!isObject(v) || typeof v.name !== "string" || !COPY_NAME.test(v.name) || typeof v.sha256 !== "string" || !SHA.test(v.sha256) || !sizeOk(v.size) || !text(v.at, 40)) return undefined;
  return v as Copy;
}
/** A row this code can work with, as it was written (extra fields kept), or null. */
function entryOf(row: unknown): Stored | null {
  if (!isObject(row)) return null;
  const b = row;
  if (!text(b.id, 80) || !b.id || !BUILD_PLATFORMS.includes(b.platform as BuildPlatform)) return null;
  if (!text(b.label, 200) || !text(b.notes ?? "", 4_000) || !(typeof b.date === "string" && DAY.test(b.date))) return null;
  if (typeof b.shared !== "boolean" || !text(b.by ?? "", 200) || !text(b.createdAt, 40)) return null;
  if (!nullOr(b.sha256, (v) => typeof v === "string" && SHA.test(v)) || !nullOr(b.size, sizeOk) || !nullOr(b.testflight, (v) => text(v, 300))) return null;
  if (b.platform === "android" ? !(typeof b.file === "string" && apkName(b.file) === b.file) : !nullOr(b.file, () => false)) return null;
  if (copyOf(b.copy) === undefined && b.copy !== undefined) return null;
  return { ...b, notes: typeof b.notes === "string" ? b.notes : "", by: typeof b.by === "string" ? b.by : "" } as Stored;
}
function read(): Store {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(FILE, "utf8")); } catch (error: any) {
    if (error?.code === "ENOENT") return { scopes: [], odd: [] };
    // a file that's there and can't be read is never written over
    throw bad("Couldn’t read this project’s builds. Nothing was changed.", 500);
  }
  if (!isObject(raw) || !Array.isArray(raw.scopes)) throw bad("Couldn’t read this project’s builds. Nothing was changed.", 500);
  const store: Store = { scopes: [], odd: [] };
  for (const s of raw.scopes) {
    // a scope this can't read (null, no path, no list, a second one for the same folder) is kept as it is, and left out
    if (!isObject(s) || typeof s.path !== "string" || !s.path || !Array.isArray(s.builds) || store.scopes.some((x) => x.path === s.path)) { store.odd.push(s); continue; }
    const scope: Scope = { path: s.path, builds: [], odd: [] };
    for (const row of s.builds) {
      const entry = entryOf(row);
      if (entry && !scope.builds.some((b) => b.id === entry.id)) scope.builds.push(entry);
      else scope.odd.push(row);
    }
    store.scopes.push(scope);
  }
  return store;
}
function save(store: Store) {
  const temp = `${FILE}.${randomUUID()}.tmp`;
  const out = { scopes: [...store.scopes.map((s) => ({ path: s.path, builds: [...s.builds, ...s.odd] })), ...store.odd] };
  try {
    mkdirSync(DATA, { recursive: true });
    writeFileSync(temp, JSON.stringify(out, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, FILE);
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* keep the save error */ }
    throw bad("Couldn’t save this project’s builds. Nothing was changed.", 500);
  }
}
function scopeOf(store: Store, p: Project): Scope {
  return store.scopes.find((s) => s.path === p.path) ?? { path: p.path, builds: [], odd: [] };
}
function change<T>(p: Project, edit: (scope: Scope) => T): T {
  const store = read(), scope = scopeOf(store, p);
  if (!store.scopes.includes(scope)) store.scopes.push(scope);
  const result = edit(scope);
  save(store);
  return result;
}
const entriesOf = (p: Project) => scopeOf(read(), p).builds;
/** A build as a browser or an agent may see it: never where its private copy is. */
const outside = ({ copy: _copy, ...b }: Stored): BuildEntry => b;

// ── The project's folder ──────────────────────────────────
/** The project's folder by its real path, or a plain, path-free refusal (a raw error names the disk's paths). */
function projectRoot(p: Project): string {
  let root: string;
  try { root = collab.projectDir(p); } catch (error) { throw error instanceof ContentError ? error : bad(UNREACHABLE, 409); }
  if (blocked(root)) throw bad(UNREACHABLE, 409);
  return root;
}
/** The project's Builds/ folder by its real path, or null while it isn't there (or isn't a plain folder). */
function buildsDir(p: Project): string | null {
  let dir: string;
  try { dir = join(projectRoot(p), BUILDS_FOLDER); } catch { return null; }
  try { return lstatSync(dir).isDirectory() && realpathSync.native(dir) === dir && !blocked(dir) ? dir : null; } catch { return null; }
}
/** An .apk in Builds/, opened once and checked on what was opened: a plain file with one name, exactly there, not one of
 *  the OS's private files. The caller closes (or streams) it. */
function openApk(p: Project, name: string): OpenedFile {
  const dir = buildsDir(p);
  if (!dir || apkName(name) !== name) throw bad("That build’s file isn’t in the project’s Builds folder.", 404);
  const path = join(dir, name);
  if (blocked(path)) throw bad("That build’s file isn’t in the project’s Builds folder.", 404);
  let file: OpenedFile;
  try { file = openPublicFile(path, dir, true); } catch { throw bad("That build’s file isn’t in the project’s Builds folder.", 404); }
  try {
    if (file.real !== path || fstatSync(file.fd).nlink !== 1) throw new Error("not plain");
    return file;
  } catch {
    file.close();
    throw bad("That build’s file isn’t a plain file in the Builds folder.", 404);
  }
}
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
/** Whether an open file starts the way every Android app file does (a ZIP archive: PK\x03\x04). */
function isZip(fd: number) {
  const head = Buffer.alloc(4);
  try { return readSync(fd, head, 0, 4, 0) === 4 && head.equals(ZIP); } catch { return false; }
}
/** The newest .apk files straight inside Builds/ (plain names, no folders, no links, one name only, none of the OS's
 *  private files), by their time: 500 at most, taken after the rest are left out, so a folder full of other things (second
 *  names of one file among them) never hides a build. */
function apkNames(p: Project): string[] {
  const dir = buildsDir(p);
  if (!dir) return [];
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const found: { name: string; at: number }[] = [];
  for (const e of entries) {
    if (!e.isFile() || apkName(e.name) !== e.name) continue;
    const path = join(dir, e.name);
    if (blocked(path)) continue;
    try { const st = lstatSync(path); if (st.isFile() && st.nlink === 1) found.push({ name: e.name, at: st.mtimeMs }); } catch { /* gone meanwhile */ }
  }
  return found.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name)).slice(0, BUILDS_MAX).map((f) => f.name);
}

// ── Fingerprints (SHA-256), kept by the file's identity ───
// The key is the opened file's own identity, length and times (server/files.ts openReal cacheKey), so a file that's
// changed, replaced or touched is read again, and one that isn't is never read twice. A fingerprint is kept only when the
// file was the same before the read and after it. At most two files are read at once, across the OS.
const keyOf = (st: BigIntStats) => `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
const prints = new Map<string, string>();
const working = new Map<string, Promise<string>>();
function remember(key: string, sha: string) {
  if (prints.size > 1_000) prints.delete(prints.keys().next().value!);
  prints.set(key, sha);
}
const knownPrint = (file: Pick<OpenedFile, "cacheKey">) => prints.get(file.cacheKey) ?? null;
const HASH_AT_ONCE = 2;
let hashing = 0;
const waiting: (() => void)[] = [];
async function hashTurn() {
  if (hashing < HASH_AT_ONCE) { hashing++; return; }
  await new Promise<void>((go) => waiting.push(go));
}
function hashDone() {
  const next = waiting.shift();
  if (next) next(); else hashing--;
}
/** A descriptor's bytes from the start, hashed: never more than `max` (a file that grows past it is refused). */
async function hashFd(fd: number, max: number): Promise<{ sha: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream("", { fd, autoClose: false, start: 0 }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw bad(SHIFTED, 409);
    hash.update(chunk);
  }
  return { sha: hash.digest("hex"), size };
}
let reads = 0;
/** How many times a file was read for its fingerprint (tests: a file's version is read once). */
export const fingerprintReads = () => reads;
/** The open file's SHA-256, read from its own descriptor (never by its path again). The file stays open. */
export function fingerprint(file: OpenedFile): Promise<string> {
  const known = prints.get(file.cacheKey);
  if (known) return Promise.resolve(known);
  if (file.size > fileMax()) return Promise.reject(bad(TOO_BIG, 413));
  const going = working.get(file.cacheKey);
  if (going) return going;
  const key = file.cacheKey;
  const run = (async () => {
    await hashTurn();
    try {
      reads++;
      const { sha, size } = await hashFd(file.fd, file.size);
      // the same file after the read as before it (its identity, length and times), or nothing is kept
      if (size !== file.size || keyOf(fstatSync(file.fd, { bigint: true })) !== key) throw bad(SHIFTED, 409);
      remember(key, sha);
      return sha;
    } finally { hashDone(); }
  })().finally(() => working.delete(key));
  working.set(key, run);
  return run;
}
type FileNow = { state: BuildFileState; sha256: string | null; size: number | null; mtime: string | null };
/** What an Android build's file is now. `wait`: work its fingerprint out (else only one already known is used). */
async function fileNow(p: Project, name: string, logged: string | null, wait: boolean): Promise<FileNow> {
  let file: OpenedFile;
  try { file = openApk(p, name); } catch { return { state: "missing", sha256: null, size: null, mtime: null }; }
  try {
    const size = file.size, mtime = file.mtime.toISOString();
    if (!isZip(file.fd)) return { state: "not-apk", sha256: null, size, mtime };
    if (size > fileMax()) return { state: "too-big", sha256: null, size, mtime };
    const sha = wait ? await fingerprint(file).catch(() => null) : knownPrint(file);
    if (!sha) return { state: "working", sha256: null, size, mtime };
    return { state: logged && logged !== sha ? "changed" : "ok", sha256: sha, size, mtime };
  } finally { file.close(); }
}

// ── The private copies (shared Android builds) ────────────
/** The copies' folder, made private (700) when it isn't there; never a link, never anything but a folder. */
function copiesDir() {
  try { mkdirSync(COPIES, { recursive: true, mode: 0o700 }); } catch { /* checked below */ }
  const st = lstatSync(COPIES);
  if (!st.isDirectory() || realpathSync.native(COPIES) !== COPIES) throw bad("The OS couldn’t keep a private copy of this build.", 500);
  if ((st.mode & 0o777) !== 0o700) { const fd = openSync(COPIES, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); try { fchmodSync(fd, 0o700); } finally { closeSync(fd); } }
  return COPIES;
}
function dropCopy(copy: Copy | null | undefined) {
  if (!copy || !COPY_NAME.test(copy.name)) return;
  try { rmSync(join(COPIES, copy.name), { force: true }); } catch { /* swept on the next start */ }
}
/** Copy a Builds/ file into the private folder: read once from its opened descriptor while the copy is written and the
 *  fingerprint worked out, the source the same before and after, then the copy synced, read back whole and checked, and
 *  given its name. `expect`: the fingerprint it must have (the one logged), or null to take the file as it is now. */
type SourceGuard = (source: OpenedFile) => Promise<void>;
async function snapshot(p: Project, name: string, expect: string | null, allowSource?: SourceGuard): Promise<Copy> {
  const src = openApk(p, name);
  const dir = copiesDir(), temp = join(dir, `.copy-${randomUUID()}.part`);
  let out: FileHandle | null = null;
  try {
    if (!isZip(src.fd)) throw bad(`${name} isn’t an Android app file.`);
    if (src.size > fileMax()) throw bad(TOO_BIG, 413);
    await hashTurn();
    try {
      await allowSource?.(src);
      reads++;
      out = await openHandle(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      const hash = createHash("sha256");
      let size = 0;
      for await (const chunk of createReadStream("", { fd: src.fd, autoClose: false, start: 0 }) as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > src.size) throw bad(SHIFTED, 409);
        hash.update(chunk);
        for (let off = 0; off < chunk.length;) off += (await out.write(chunk, off, chunk.length - off)).bytesWritten;
      }
      if (size !== src.size || keyOf(fstatSync(src.fd, { bigint: true })) !== src.cacheKey) throw bad(SHIFTED, 409);
      const sha = hash.digest("hex");
      remember(src.cacheKey, sha);
      if (expect && sha !== expect) throw bad(CHANGED, 409);
      await out.sync();
      await out.close();
      out = null;
      // the copy itself, read back whole: exactly what was read, or it's thrown away
      const back = openSync(temp, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const again = await hashFd(back, size);
        if (again.sha !== sha || again.size !== size) throw bad("The OS couldn’t keep a private copy of this build. Try again.", 500);
      } finally { closeSync(back); }
      await allowSource?.(src);
      const final = `${randomUUID()}.apk`;
      renameSync(temp, join(dir, final));
      // (checked, for exactly this copy as named: its first download reads nothing again)
      try { const fd = openSync(join(dir, final), constants.O_RDONLY | constants.O_NOFOLLOW); try { noteCopy(keyOf(fstatSync(fd, { bigint: true })), { sha }); } finally { closeSync(fd); } } catch { /* checked on its first download */ }
      return { name: final, sha256: sha, size, at: now() };
    } finally { hashDone(); }
  } catch (error) {
    if (out) await out.close().catch(() => {});
    try { rmSync(temp, { force: true }); } catch { /* nothing more to do */ }
    throw error instanceof ContentError ? error : bad("The OS couldn’t keep a private copy of this build. Try again.", 500);
  } finally { src.close(); }
}
/** Copies nobody's build holds any more (a save that failed half-way, a crash): removed. Only this folder is touched. */
function sweepCopies() {
  let names: string[];
  try { names = readdirSync(COPIES); } catch { return; }
  let held: Set<string>;
  try { held = new Set(read().scopes.flatMap((s) => s.builds.map((b) => b.copy?.name).filter((n): n is string => !!n))); } catch { return; }
  for (const name of names) {
    if (held.has(name) || !(COPY_NAME.test(name) || /^\.copy-[0-9a-f-]{36}\.part$/.test(name))) continue;
    try { rmSync(join(COPIES, name), { force: true }); } catch { /* next time */ }
  }
}
const COPY_CHANGED = "This build’s copy changed. Ask the owner to share it again.";
const NOT_SHARED = "That build isn’t shared on this link.";
/** A shared build's copy, opened: still a plain file of the size it was copied at. The caller closes it. */
function openCopy(copy: Copy): { fd: number; key: string } {
  if (!COPY_NAME.test(copy.name)) throw bad(NOT_SHARED, 404);
  let fd: number;
  try { fd = openSync(join(COPIES, copy.name), constants.O_RDONLY | constants.O_NOFOLLOW); } catch { throw bad(NOT_SHARED, 404); }
  try {
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.nlink !== 1n || Number(st.size) !== copy.size) throw bad(COPY_CHANGED, 409);
    return { fd, key: keyOf(st) };
  } catch (error) { closeSync(fd); throw error; }
}
// What the private copies were checked to be, kept apart from the Builds/ fingerprints (a look at a folder full of builds
// never pushes a checked copy out): by the copy's identity, length and times, the fingerprint it was read to have, or that
// it didn't match (a bad copy that stays as it is is never read again: each try is answered at once).
type CopyCheck = { sha: string } | { bad: true };
const copyChecks = new Map<string, CopyCheck>();
function noteCopy(key: string, check: CopyCheck) {
  copyChecks.delete(key);
  if (copyChecks.size >= 2_000) copyChecks.delete(copyChecks.keys().next().value!);
  copyChecks.set(key, check);
}
/** Whether exactly this copy (its identity) was read and matched (true), read and didn't (false), or neither yet (null). */
function copyKnown(key: string, copy: Copy): boolean | null {
  const check = copyChecks.get(key);
  return !check ? null : "sha" in check && check.sha === copy.sha256;
}
let copyReads = 0;
const checkingCopies = new Map<string, Promise<string>>();
/** A shared build's copy checked, once per copy and version: its identity, after its bytes were read whole and matched
 *  the fingerprint it was shared with (two reads at once across the OS, the same copy asked twice read once). Only the
 *  read itself holds a descriptor: a request waiting for it holds none, so any number of them (a HEAD needs no place to
 *  stream) never runs the OS out of descriptors. The copy is the same file after the read as before it, or nothing is kept. */
function checkedCopy(copy: Copy): Promise<string> {
  const going = checkingCopies.get(copy.name);
  if (going) return going;
  const known = (key: string) => {
    const was = copyKnown(key, copy);
    if (was === false) throw bad(COPY_CHANGED, 409);
    return was;
  };
  const run = (async () => {
    // already known for the copy as it is now: no turn, nothing read
    const quick = openCopy(copy);
    try { if (known(quick.key)) return quick.key; } finally { closeSync(quick.fd); }
    await hashTurn();
    try {
      await testHold("verify");
      const { fd, key } = openCopy(copy);
      try {
        if (known(key)) return key;
        copyReads++;
        testNote("verify");
        const { sha, size } = await hashFd(fd, copy.size);
        if (size !== copy.size || keyOf(fstatSync(fd, { bigint: true })) !== key) throw bad(SHIFTED, 409);
        noteCopy(key, sha === copy.sha256 ? { sha } : { bad: true });
        if (sha !== copy.sha256) throw bad(COPY_CHANGED, 409);
        return key;
      } finally { closeSync(fd); }
    } finally { hashDone(); }
  })().finally(() => checkingCopies.delete(copy.name));
  checkingCopies.set(copy.name, run);
  return run;
}
/** How many times a private copy was read whole to be checked (tests). */
export const copyCheckReads = () => copyReads;

// ── Checking what's sent ──────────────────────────────────
function object(input: unknown) {
  if (!isObject(input)) throw bad("Send the build’s details.");
  return input;
}
function line(value: unknown, label: string, max: number) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw bad(`${label} must be text.`);
  const clean = plainLine(value);
  if (clean.length > max) throw bad(`${label} can be up to ${max} characters.`);
  return clean;
}
function notes(value: unknown) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw bad("Release notes must be text.");
  const clean = plainLines(value).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (clean.length > BUILD_NOTES_MAX) throw bad(`Release notes can be up to ${BUILD_NOTES_MAX.toLocaleString("en-US")} characters.`);
  return clean;
}
function day(value: unknown) {
  if (value === undefined || value === null || value === "") return today();
  if (typeof value !== "string" || !DAY.test(value)) throw bad("Give the date as YYYY-MM-DD.");
  const d = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw bad("That date isn’t a real day.");
  return value;
}
const SHARED_WORDS = "Choose whether it’s shared on the link: on or off.";
const TESTFLIGHT_WORDS = "Enter the TestFlight link testers open, like https://testflight.apple.com/join/AbCd1234.";
const ownerAuthor = (by: string): Author => collab.authorOf(undefined, { person: by, via: "owner" });

// ── Adding, changing, taking off ──────────────────────────
/** Log a build. Android: a file in Builds/ (it must be there, and an Android app file); its fingerprint and size are
 *  taken now (and, shared, its private copy made). iPhone: the TestFlight link. Only the owner shares one (`owner`); an
 *  agent's always starts unshared. */
async function addBuild(p: Project, input: unknown, by: string, author: Author = ownerAuthor(by), owner = false) {
  const v = object(input);
  const platform = BUILD_PLATFORMS.find((x) => x === v.platform);
  if (!platform) throw bad("Choose the platform: Android or iPhone.");
  if (v.shared !== undefined && v.shared !== false && !owner) throw bad("Only the owner shares a build on the share link. Log it, and the owner turns sharing on.", 403);
  if (v.shared !== undefined && typeof v.shared !== "boolean") throw bad(SHARED_WORDS);
  const share = owner && v.shared === true;
  let file: string | null = null, sha256: string | null = null, size: number | null = null, testflight: string | null = null, copy: Copy | null = null;
  // everything sent is checked before anything is read or copied: a refused request leaves no private copy behind
  if (platform === "android") {
    if (v.testflight !== undefined && v.testflight !== null && v.testflight !== "") throw bad("An Android build is an .apk file, not a TestFlight link.");
    file = apkName(v.file);
    if (!file) throw bad("Name the .apk file in the project’s Builds folder (like Builds/app-release.apk).");
  } else {
    if (v.file !== undefined && v.file !== null && v.file !== "") throw bad("An iPhone build is a TestFlight link, not a file.");
    testflight = testflightUrl(v.testflight);
    if (!testflight) throw bad(TESTFLIGHT_WORDS);
  }
  const label = line(v.label, "Version", BUILD_LABEL_MAX) || (file ? labelFromFile(file) : "");
  if (!label) throw bad("Give the build a version, like 1.0 (Build 12).");
  const fields = { notes: notes(v.notes), date: day(v.date) };
  if (file) {
    if (entriesOf(p).some((b) => b.file === file)) throw bad(`${BUILDS_FOLDER}/${file} is already on the list.`, 409);
    if (share) {
      copy = await snapshot(p, file, null);
      sha256 = copy.sha256;
      size = copy.size;
    } else {
      const opened = openApk(p, file);
      try {
        if (!isZip(opened.fd)) throw bad(`${file} isn’t an Android app file.`);
        if (opened.size > fileMax()) throw bad(TOO_BIG, 413);
        sha256 = await fingerprint(opened);
        size = opened.size;
      } finally { opened.close(); }
    }
  }
  let entry: Stored;
  try {
    entry = {
      id: randomUUID(), platform, label, ...fields, file, sha256, size, testflight,
      shared: share, by, createdAt: now(), author, copy,
    };
    change(p, (scope) => {
      if (file && scope.builds.some((b) => b.file === file)) throw bad(`${BUILDS_FOLDER}/${file} is already on the list.`, 409);
      if (testflight && scope.builds.some((b) => b.testflight === testflight && b.label.toLowerCase() === label.toLowerCase()))
        throw bad("That iPhone build is already on the list.", 409);
      if (scope.builds.length >= BUILDS_MAX) throw bad(`A project lists up to ${BUILDS_MAX} builds.`, 409);
      scope.builds.push(entry);
    });
  } catch (error) { dropCopy(copy); throw error; }
  activity(p, by, `${by} logged the ${PLATFORM_LABEL[platform]} build “${label}”${entry.shared ? " and shared it on the link" : ""}`);
  return outside(entry);
}
/** A build's changes go one at a time (sharing, a refresh, taking it off): each reads the build as the one before it left
 *  it, so a refresh that started while it was unshared can't undo sharing that came meanwhile, or take its new copy. */
const buildLocks = new Map<string, Promise<unknown>>();
function oneAtATime<T>(p: Project, id: string, work: () => Promise<T>): Promise<T> {
  const key = `${p.path}\0${id}`;
  const before = buildLocks.get(key) ?? Promise.resolve();
  const run = before.catch(() => {}).then(work);
  const held = run.catch(() => {});
  buildLocks.set(key, held);
  void held.then(() => { if (buildLocks.get(key) === held) buildLocks.delete(key); });
  return run;
}
/** One plain activity line (the owner's alone, like the shelf's). Never fails what it follows. */
function activity(p: Project, by: string, words: string) {
  try { collab.shelfLine(p, by, words); } catch (error) { console.error("Projects: a Builds line wasn’t added to the activity:", (error as Error)?.message ?? error); }
}
/** The owner's change to a logged build: share it or not, its version, notes or day, or `refresh` (an Android build
 *  takes its file's fingerprint and size as the file is now). A shared Android build's private copy is made when it's
 *  shared (from the file as it was logged: a changed one is refused) or refreshed, and removed when it's unshared. */
export const buildShareVersion = (b: BuildEntry) =>
  JSON.stringify([b.updatedAt ?? b.createdAt, b.shared, b.label, b.file, b.sha256, b.testflight]);

export function updateBuild(p: Project, id: string, input: unknown, by: string, expected?: string, allowSource?: SourceGuard) {
  return oneAtATime(p, id, () => updateNow(p, id, input, by, expected, allowSource));
}
async function updateNow(p: Project, id: string, input: unknown, by: string, expected?: string, allowSource?: SourceGuard) {
  const v = object(input);
  const entry = entriesOf(p).find((b) => b.id === id);
  if (!entry) throw bad("That build couldn’t be found.", 404);
  if (expected && buildShareVersion(entry) !== expected) throw bad("This build changed meanwhile. Reload and try again.", 409);
  if (v.shared !== undefined && typeof v.shared !== "boolean") throw bad(SHARED_WORDS);
  const label = v.label === undefined ? null : line(v.label, "Version", BUILD_LABEL_MAX);
  if (label === "") throw bad("Give the build a version, like 1.0 (Build 12).");
  const fields = {
    ...(label !== null && { label }), ...(v.notes !== undefined && { notes: notes(v.notes) }), ...(v.date !== undefined && { date: day(v.date) }),
  };
  const willShare = typeof v.shared === "boolean" ? v.shared : entry.shared;
  let refreshed: { sha256: string; size: number } | null = null, copy: Copy | null = null;
  if (v.refresh === true && !entry.file) throw bad("Only an Android build has a file to check again.");
  if (entry.platform === "android" && entry.file) {
    if (v.refresh === true) {
      if (willShare) { copy = await snapshot(p, entry.file, null); refreshed = { sha256: copy.sha256, size: copy.size }; }
      else {
        const opened = openApk(p, entry.file);
        try {
          if (!isZip(opened.fd)) throw bad(`${entry.file} isn’t an Android app file.`);
          if (opened.size > fileMax()) throw bad(TOO_BIG, 413);
          refreshed = { sha256: await fingerprint(opened), size: opened.size };
        } finally { opened.close(); }
      }
    } else if (willShare && !entry.copy) {
      if (!entry.sha256) throw bad(CHANGED, 409);
      copy = await snapshot(p, entry.file, entry.sha256, allowSource);
    }
  }
  if (v.refresh === true) await testHold("refresh");
  let out: { build: Stored; sharing: boolean | null; old: Copy | null };
  try {
    out = change(p, (scope) => {
      const b = scope.builds.find((x) => x.id === id);
      if (!b) throw bad("That build couldn’t be found.", 404);
      // the file was taken again (or the copy made) by someone else while this one worked: theirs stands
      // (and, whatever this change did, a build shared or unshared meanwhile is never undone by it, nor its copy taken)
      if ((copy || refreshed) && (b.sha256 !== entry.sha256 || b.shared !== entry.shared || (b.copy?.name ?? null) !== (entry.copy?.name ?? null)))
        throw bad("This build changed meanwhile. Reload and try again.", 409);
      const was = b.shared;
      let old: Copy | null = null;
      if (copy) { old = b.copy ?? null; b.copy = copy; }
      if (!willShare && b.copy) { old = b.copy; b.copy = null; }
      Object.assign(b, fields, refreshed, { shared: willShare, updatedAt: now() });
      return { build: b, sharing: was !== b.shared ? b.shared : null, old };
    });
  } catch (error) { dropCopy(copy); throw error; }
  dropCopy(out.old);
  if (out.sharing !== null) activity(p, by, `${by} ${out.sharing ? "shared" : "stopped sharing"} the ${PLATFORM_LABEL[out.build.platform]} build “${out.build.label}” on the link`);
  return outside(out.build);
}
/** Take a build off the list (its file, if any, stays where it is; its private copy goes). */
function removeBuild(p: Project, id: string, by: string) {
  return oneAtATime(p, id, async () => removeNow(p, id, by));
}
function removeNow(p: Project, id: string, by: string) {
  const gone = change(p, (scope) => {
    const at = scope.builds.findIndex((b) => b.id === id);
    if (at < 0) throw bad("That build couldn’t be found.", 404);
    return scope.builds.splice(at, 1)[0];
  });
  dropCopy(gone.copy);
  activity(p, by, `${by} took the ${PLATFORM_LABEL[gone.platform]} build “${gone.label}” off the list`);
  return { ok: true };
}

// ── What the owner's page shows ───────────────────────────
/** An .apk found in Builds/ that nobody logged: its id comes from its name, so it's the same on every look. */
const foundId = (name: string) => "f-" + createHash("sha256").update(name).digest("hex").slice(0, 16);
const downloadPath = (p: Project, id: string) => `/os/api/projects/${encodeURIComponent(p.id)}/builds/${encodeURIComponent(id)}/download?ref=${projects.projectRef(p.path)}`;
/** Whether a shared build is on the share link right now: shared, the link live, and (Android) its private copy held. */
const holds = (b: Stored) => (b.platform === "ios" ? !!testflightUrl(b.testflight) : !!b.copy);

export async function viewOf(p: Project, wait = true, step?: () => Promise<boolean>, includeDisk = true): Promise<BuildsAnswer> {
  projectRoot(p); // a project whose folder isn't reachable says so
  const entries = entriesOf(p), share = collab.shareStateOf(p);
  const shareUrl = share.live ? share.url + "#builds" : null;
  const out: BuildView[] = [];
  const logged = new Set(entries.map((b) => b.file).filter(Boolean));
  for (const b of entries) {
    if (step && !(await step())) break;
    const fileState = includeDisk && b.platform === "android" && b.file ? await fileNow(p, b.file, b.sha256, wait) : null;
    const onLink = b.shared && !!shareUrl && holds(b);
    const usable = !!fileState && fileState.state !== "missing" && fileState.state !== "not-apk" && fileState.state !== "too-big";
    // the share page's own https address only (never the OS's address in its place): with none, no link and no QR code
    const link: BuildView["link"] = b.platform === "ios"
      ? (b.testflight ? { url: b.testflight, kind: "testflight" } : null)
      : onLink ? (share.origin ? { url: shareUrl!, kind: "share" } : null) : usable ? { url: downloadPath(p, b.id), kind: "os" } : null;
    out.push({
      ...outside(b), found: false, now: fileState, download: b.platform === "android" && usable ? downloadPath(p, b.id) : null, link, onLink,
      sharedCopy: b.platform === "android" ? !!b.copy : null,
    });
  }
  for (const name of includeDisk ? apkNames(p) : []) {
    if (step && !(await step())) break;
    if (logged.has(name)) continue;
    const fileState = await fileNow(p, name, null, wait), id = foundId(name);
    if (fileState.state === "missing") continue;
    const at = fileState.mtime ?? new Date(0).toISOString();
    const usable = fileState.state !== "not-apk" && fileState.state !== "too-big";
    out.push({
      id, platform: "android", label: labelFromFile(name), notes: "", date: dayOf(at), file: name, sha256: fileState.sha256, size: fileState.size, testflight: null,
      shared: false, by: "", createdAt: at, found: true, now: fileState,
      download: usable ? downloadPath(p, id) : null, link: usable ? { url: downloadPath(p, id), kind: "os" } : null, onLink: false, sharedCopy: null,
    });
  }
  return { builds: newestFirst(out), link: { url: shareUrl, pin: share.pin, blocked: share.live ? share.blocked : null }, folder: { exists: includeDisk && !!buildsDir(p) }, uploadSupported: process.platform === "linux" };
}

// ── Upload (the owner's) ──────────────────────────────────
// At most two uploads at once across the OS: each is a long write to the project's folder (often the NAS).
const UPLOADS_AT_ONCE = 2;
let uploading = 0;
/** A file name as Builds/ keeps it, with room for " (500)" before ".apk": 180 characters and 250 bytes at most. */
function uploadName(raw: string) {
  const name = (raw.split(/[\\/]/).pop() ?? "").normalize("NFC").replace(/[\x00-\x1f\x7f"*:<>?|]/g, " ").replace(/\s+/g, " ").trim();
  if (!/\.apk$/i.test(name)) return null;
  const ext = name.slice(-4), room = (s: string) => `${s} (500)${ext}`;
  let stem = [...name.slice(0, -4)];
  while (stem.length && (room(stem.join("")).length > 180 || Buffer.byteLength(room(stem.join(""))) > 250)) stem = stem.slice(0, -1);
  return apkName(stem.join("").trimEnd() + ext);
}
/** An .apk from the owner's browser, into Builds/ (made when it isn't there), under its own name or, when that's taken,
 *  "name (2).apk": never over a file. The project's folder is opened first (no link anywhere on the way), Builds/ made
 *  and opened inside it, and the upload written to a private temp file there (600, written and synced without holding the
 *  OS up), then given its name by a link, which fails rather than replace anything, after Builds/ is checked to still be
 *  where it was. Its fingerprint is worked out as it arrives and kept for exactly the file that was written. */
async function uploadApk(p: Project, req: IncomingMessage, rawName: string, by: string) {
  const name = uploadName(rawName);
  if (!name) throw bad("Choose an Android app file (.apk).");
  const length = Number(req.headers["content-length"] ?? NaN);
  if (Number.isFinite(length) && length > fileMax()) throw bad(TOO_BIG, 413);
  if (process.platform !== "linux") throw bad("Uploading a build needs the OS running on Linux. Put the .apk in the project’s Builds folder instead.", 409);
  if (uploading >= UPLOADS_AT_ONCE) throw bad("Two builds are uploading already. Try again when one finishes.", 429);
  uploading++;
  let root = -1, folder = -1, handle: FileHandle | null = null, temp = "", saved = "", size = 0;
  const at = (n: string) => `/proc/self/fd/${folder}/${n}`;
  try {
    const rootPath = projectRoot(p), dir = join(rootPath, BUILDS_FOLDER);
    try { root = openFolderNoFollow(rootPath); } catch { throw bad("The Builds folder can’t take uploads right now.", 409); }
    if (readlinkSync(`/proc/self/fd/${root}`) !== rootPath) throw bad("The Builds folder can’t take uploads right now.", 409);
    try { mkdirSync(`/proc/self/fd/${root}/${BUILDS_FOLDER}`, { mode: 0o755 }); } catch (error: any) { if (error?.code !== "EEXIST") throw bad("Couldn’t make the Builds folder.", 500); }
    try { folder = openSync(`/proc/self/fd/${root}/${BUILDS_FOLDER}`, 0o10000000 | constants.O_DIRECTORY | constants.O_NOFOLLOW); } catch { throw bad("The Builds folder can’t take uploads right now.", 409); }
    const here = () => { try { return readlinkSync(`/proc/self/fd/${folder}`) === dir && !blocked(dir); } catch { return false; } };
    if (!here()) throw bad("The Builds folder can’t take uploads right now.", 409);
    temp = `.upload-${randomUUID()}.part`;
    handle = await openHandle(at(temp), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    const hash = createHash("sha256");
    let head = Buffer.alloc(0);
    // (a refusal part-way leaves the request as it is: the route answers it, then closes the connection, never a reset)
    for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      if (head.length < 4) {
        head = Buffer.concat([head, chunk.subarray(0, 4 - head.length)]);
        if (head.length >= 4 && !head.equals(ZIP)) throw bad("That file isn’t an Android app file (.apk).");
      }
      size += chunk.length;
      if (size > fileMax()) throw bad(TOO_BIG, 413);
      hash.update(chunk);
      for (let off = 0; off < chunk.length;) off += (await handle.write(chunk, off, chunk.length - off)).bytesWritten;
    }
    if (size < 4) throw bad("That file is empty or isn’t an Android app file (.apk).");
    if (Number.isFinite(length) && size !== length) throw bad("The upload was cut short. Try again.");
    await handle.sync();
    // (private, 600, until it has its name: nobody else reads it half-way)
    const before = await handle.stat({ bigint: true });
    if (Number(before.size) !== size || before.nlink !== 1n) throw bad("Couldn’t save the build. Try again.", 500);
    // Builds/ still where it was, then a name nobody has (a link never replaces a file)
    if (!here()) throw bad("The Builds folder moved while the build was uploading. Nothing was saved.", 409);
    const dot = name.toLowerCase().lastIndexOf(".apk"), stem = name.slice(0, dot), ext = name.slice(dot);
    const ours = (n: string) => { try { const st = lstatSync(at(n), { bigint: true }); return st.isFile() && st.dev === before.dev && st.ino === before.ino; } catch { return false; } };
    for (let n = 1; n <= 500 && !saved; n++) {
      const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
      if (blocked(join(dir, candidate))) throw bad("That name can’t be used in the Builds folder. Rename the file and try again.");
      // the temp name is still the file written here (another writer in Builds/ can't swap in a file of theirs)
      if (!ours(temp)) throw bad("The Builds folder changed while the build was uploading. Nothing was saved.", 409);
      try { linkSync(at(temp), at(candidate)); saved = candidate; } catch (error: any) { if (error?.code !== "EEXIST") throw bad("Couldn’t save the build.", 500); }
    }
    if (!saved) throw bad("Too many files with that name in Builds. Rename it and try again.", 409);
    // the name given is exactly the file written (checked again on the entry itself, after the link)
    if (!ours(saved)) {
      try { unlinkSync(at(saved)); } catch { /* a name this upload made: never listed as a build of one name */ }
      saved = "";
      throw bad("The Builds folder changed while the build was uploading. Nothing was saved.", 409);
    }
    try {
      if (!ours(temp)) throw new Error("swapped");
      unlinkSync(at(temp));
      temp = "";
    } catch {
      // the temp name couldn't go (or isn't ours any more): take the new name off again rather than leave one file under two names
      try { unlinkSync(at(saved)); } catch { /* left with two names: never listed or handed out (one name only) */ }
      saved = "";
      if (temp && !ours(temp)) temp = ""; // never remove a file someone else put there
      throw bad("Couldn’t save the build. Try again.", 500);
    }
    // named: now anyone may read it, as any build in the folder (changed on the file itself, not by its name)
    await handle.chmod(0o644);
    // the fingerprint, kept for exactly the file that was written: the same file, length and contents' time as before
    // it was named (naming it changes only its status time)
    const after = await handle.stat({ bigint: true });
    if (after.dev === before.dev && after.ino === before.ino && after.size === before.size && after.mtimeNs === before.mtimeNs && after.nlink === 1n) {
      remember(keyOf(after), hash.digest("hex"));
    }
  } catch (error) {
    throw error instanceof ContentError ? error : bad("Couldn’t save the build. Try again.", 500);
  } finally {
    if (handle) await handle.close().catch(() => {});
    if (temp && folder >= 0) { try { unlinkSync(at(temp)); } catch { /* never made */ } }
    if (folder >= 0) closeSync(folder);
    if (root >= 0) closeSync(root);
    uploading--;
  }
  log(by, "projects.builds.upload", p.id, `added ${BUILDS_FOLDER}/${saved}`);
  activity(p, by, `${by} uploaded the Android build ${saved} to ${BUILDS_FOLDER}`);
  return { file: saved, path: `${BUILDS_FOLDER}/${saved}`, size };
}

// ── Sending a file ────────────────────────────────────────
/** A download name a browser keeps as it is: the file's name, plain ASCII for the old form, the whole for filename*. */
const asciiName = (name: string) => name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\;]/g, "_");
function apkHeaders(name: string): Record<string, string> {
  return {
    ...SHARE_HEADERS,
    "content-type": "application/vnd.android.package-archive",
    "content-disposition": `attachment; filename="${asciiName(name)}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())}`,
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
    "accept-ranges": "bytes",
  };
}
const etagOf = (sha: string | null) => (sha ? `"sha256-${sha}"` : null);
/** Exactly bytes start..end of an open descriptor: an answer the file can't fill (it shrank) is cut off, never padded,
 *  and a file that grew sends nothing past `end`. The descriptor is the stream's (closed with it, a disconnect too). */
function streamRange(fd: number | FileHandle, res: ServerResponse, start: number, end: number) {
  const input = createReadStream("", { fd, start, end, autoClose: true });
  const want = end - start + 1;
  input.on("error", () => res.destroy());
  res.on("close", () => input.destroy());
  input.on("end", () => (input.bytesRead < want ? res.destroy() : res.end()));
  input.pipe(res, { end: false });
}
/** Answer with an .apk's bytes from an open descriptor: whole (200) or the one byte range asked for (206), a range only
 *  when If-Range (if sent) is this file's own tag; a HEAD is the whole file's headers, never a range. The descriptor is
 *  taken over: closed here, or by the stream. */
function sendBytes(req: IncomingMessage, res: ServerResponse, fd: number | FileHandle, size: number, name: string, etag: string | null,
  extra: Record<string, string> = {}) {
  const head = req.method === "HEAD";
  const close = () => {
    if (typeof fd === "number") closeSync(fd);
    else void fd.close().catch(() => {});
  };
  const headers: Record<string, string | number> = { ...apkHeaders(name), ...(etag && { etag }), ...extra };
  const ifRange = req.headers["if-range"];
  const rangeOk = !head && size > 0 && (ifRange === undefined || (etag !== null && ifRange === etag));
  const range = rangeOk ? /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? "")) : null;
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (!Number.isSafeInteger(start) || start > end || start >= size) {
      close();
      res.writeHead(416, { ...headers, "content-range": `bytes */${size}` });
      return void res.end();
    }
    res.writeHead(206, { ...headers, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}` });
    return streamRange(fd, res, start, end);
  }
  res.writeHead(200, { ...headers, "content-length": size });
  if (head || size === 0) { close(); return void res.end(); }
  streamRange(fd, res, 0, size - 1);
}

type OpenPhoneBuild = () => Promise<Opened & { name: string }>;
type InstallGrant = { device: string; host: string; until: number; version: string; open: OpenPhoneBuild };
const installGrants = new Map<string, InstallGrant>();
const INSTALL_LIFE = 15 * 60_000, INSTALL_LIMIT = 2048;
const installOn = () => features.on("appLine") && features.on("projects") && features.on("files");

/** An owner-only phone page is the only caller. The token fits the existing HTTPS share proxy's redacted path. */
export async function phoneInstallUrl(origin: string, device: string, open: OpenPhoneBuild, signal: AbortSignal): Promise<string | null> {
  try {
    const host = hostText(new URL(origin).host);
    if (!host) return null;
    const file = await open();
    try {
      if (signal.aborted || !installOn() || apkName(file.name) !== file.name || file.size > fileMax() || !isZip(file.handle.fd)) return null;
      const token = randomBytes(16).toString("hex");
      if (installGrants.size >= INSTALL_LIMIT) installGrants.delete(installGrants.keys().next().value!);
      installGrants.set(token, { device, host, until: Date.now() + INSTALL_LIFE, version: file.version, open });
      return `${origin}/share/p/${token}/${collab.PHONE_BUILD_INSTALL}`;
    } finally { await file.handle.close(); }
  } catch { return null; }
}

export function revokePhoneInstalls(device: string) {
  for (const [token, grant] of installGrants) if (grant.device === device) installGrants.delete(token);
}

async function sendPhoneInstall(req: IncomingMessage, res: ServerResponse, token: string, busy: (status?: number) => void) {
  const expired = () => {
    if (res.destroyed) return;
    res.writeHead(410, { ...SHARE_HEADERS, "content-type": "text/plain; charset=utf-8", "referrer-policy": "no-referrer" });
    res.end(req.method === "HEAD" ? undefined : "This link has run out. Open the build on your phone again.\n");
  };
  res.setHeader("referrer-policy", "no-referrer");
  const grant = installGrants.get(token);
  if (!grant || grant.host !== hostOf(req)) return expired();
  const valid = () => grant.until > Date.now() && installGrants.get(token) === grant && installOn();
  if (!valid()) return expired();
  if (!linkMay(token)) return busy();
  if (!streamSlot(res)) return busy(503);
  let file: Awaited<ReturnType<OpenPhoneBuild>> | null = null;
  try {
    file = await grant.open();
    if (res.destroyed) return;
    if (!valid() || file.version !== grant.version) return expired();
    const tag = `"${createHash("sha256").update(file.version).digest("hex")}"`;
    sendBytes(req, res, file.handle, file.size, file.name, tag, { "referrer-policy": "no-referrer" });
    file = null; // sendBytes owns the descriptor now.
  } catch {
    if (res.headersSent) res.destroy();
    else expired();
  } finally { await file?.handle.close().catch(() => {}); }
}

// A test run may hold one step (BWOS_BUILDS_TEST_PAUSE=<file>; a download just before it takes its place to stream, at
// <file>; a refresh before it's saved, at <file>.refresh; a copy's check before it's read, at <file>.verify: armed by
// <point>.armed, waiting shown by <point>.waiting, the visitor gone shown by <point>.closed, let go by <point>), to show
// that what changes meanwhile is seen. BWOS_BUILDS_TEST_LOG=<file> notes each time a copy is read to be checked. Nothing
// of this runs outside a test.
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms));
function testNote(word: string) {
  const path = testing ? process.env.BWOS_BUILDS_TEST_LOG : undefined;
  if (path) { try { appendFileSync(path, word + "\n"); } catch { /* test only */ } }
}
const testPause = (res: ServerResponse) => testHold("download", res);
async function testHold(point: "download" | "refresh" | "verify", res?: ServerResponse) {
  const base = testing ? process.env.BWOS_BUILDS_TEST_PAUSE : undefined;
  if (!base) return;
  const path = point === "download" ? base : `${base}.${point}`;
  if (!existsSync(path + ".armed")) return;
  rmSync(path + ".armed", { force: true });
  res?.once("close", () => { try { writeFileSync(path + ".closed", ""); } catch { /* test only */ } });
  writeFileSync(path + ".waiting", "");
  for (let i = 0; i < 400 && !existsSync(path); i++) await sleep(25);
  rmSync(path, { force: true });
  rmSync(path + ".waiting", { force: true });
}

// ── The share page's part (server/project-collab.ts asks; it imports nothing from here) ──
/** The shared builds the page shows, from what's saved alone (no file is opened for the page): an Android one while its
 *  private copy is held, an iPhone one while its link holds. */
function sharedNow(p: Project): SharedBuild[] {
  const out: SharedBuild[] = [];
  for (const b of newestFirst(entriesOf(p))) {
    if (!b.shared || !holds(b)) continue;
    out.push(b.platform === "ios"
      ? { id: b.id, platform: b.platform, label: b.label, notes: b.notes, date: b.date, size: null, sha256: null, testflight: b.testflight, file: null }
      : { id: b.id, platform: b.platform, label: b.label, notes: b.notes, date: b.date, size: b.copy!.size, sha256: b.copy!.sha256, testflight: null, file: b.file });
  }
  return out;
}
collab.setBuilds({
  list: (p) => { try { return sharedNow(p); } catch { return []; } },
  phoneInstall: sendPhoneInstall,
  /** Whether a logged Android build's private copy on disk is, right now, the very file that was read and matched its
   *  fingerprint (by its identity, length and times: nothing is read). False when it's missing, altered, or not checked
   *  in this run of the OS yet (checkCopy first). Never throws. */
  copyHolds(p, id) {
    const b = entriesOf(p).find((x) => x.id === id);
    if (!b || b.platform !== "android" || !b.copy) return false;
    try {
      const { fd, key } = openCopy(b.copy);
      try { return copyKnown(key, b.copy) === true; } finally { closeSync(fd); }
    } catch { return false; }
  },
  /** Checks a logged Android build's private copy (read whole only when this copy, as it is now, wasn't checked yet in
   *  this run of the OS), so copyHolds can answer. Never throws: a copy that's missing or doesn't match just won't hold. */
  async checkCopy(p, id) {
    const b = entriesOf(p).find((x) => x.id === id);
    if (!b || b.platform !== "android" || !b.copy) return;
    try { await checkedCopy(b.copy); } catch { /* copyHolds says no */ }
  },
  logged: (p) => newestFirst(entriesOf(p)).map((b) => ({
    id: b.id, platform: b.platform, label: b.label, sha256: b.sha256, testflight: b.testflight, shared: b.shared && holds(b),
    copySha256: b.platform === "android" ? b.copy?.sha256 ?? null : null,
  })),
  /** A shared Android build's private copy, for a visitor the caller already let in. `gate` looks the link and the
   *  visitor up again and throws when they no longer hold: it runs after everything that waits, right before the answer
   *  starts. */
  async send(req, res, p, id, gate) {
    const b = entriesOf(p).find((x) => x.id === id);
    if (!b || !b.shared || b.platform !== "android" || !b.file || !b.copy) throw bad(NOT_SHARED, 404);
    await testPause(res);
    // a visitor who went away holds nothing; a place to stream is taken before anything costly, and let go once
    if (res.destroyed || res.writableEnded) return;
    if (req.method !== "HEAD" && !streamSlot(res)) {
      res.writeHead(503, { ...SHARE_HEADERS, "content-type": "text/plain; charset=utf-8", "retry-after": "5" });
      return void res.end("This link is busy. Wait a few seconds, then try again.\n");
    }
    const copy = b.copy;
    // checked first (a request waiting for that holds no descriptor), then opened: the very copy that was checked
    const checked = await checkedCopy(copy);
    if (res.destroyed) return;
    const { fd, key } = openCopy(copy);
    try {
      if (key !== checked) throw bad(SHIFTED, 409);
      gate();
      const still = entriesOf(p).find((x) => x.id === id);
      if (!still?.shared || still.copy?.name !== copy.name) throw bad(NOT_SHARED, 404);
    } catch (error) { closeSync(fd); throw error; }
    sendBytes(req, res, fd, copy.size, b.file, etagOf(copy.sha256));
  },
});

/** The latest build of each platform, for the AI handoff (server/project-shelf.ts: the owner's and the crew's), with
 *  whether it's really on the share link now and whether its Builds/ file changed since it was logged. */
export async function latestForHandoff(p: Project) {
  const rows = entriesOf(p), share = collab.shareStateOf(p);
  const out = [];
  for (const platform of BUILD_PLATFORMS) {
    const latest = newestFirst(rows.filter((b) => b.platform === platform))[0];
    if (!latest) continue;
    const state = latest.platform === "android" && latest.file ? (await fileNow(p, latest.file, latest.sha256, false)).state : null;
    out.push({
      platform, label: latest.label, date: latest.date, file: latest.file ? `${BUILDS_FOLDER}/${latest.file}` : null, testflight: latest.testflight,
      shared: latest.shared, onLink: latest.shared && share.live && holds(latest), fileChanged: state === "changed", source: projectSource(latest.author),
    });
  }
  return out;
}

// ── The routes ────────────────────────────────────────────
type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = { on: (method: string, pattern: string, h: Handler) => void; json: (res: ServerResponse, status: number, data: unknown) => void; body: (req: IncomingMessage, max: number) => Promise<unknown> };
const MAX_BODY = 32_000;
const readInput = (body: Kit["body"], req: IncomingMessage) => body(req, MAX_BODY).catch((error: unknown) => {
  if (error instanceof SyntaxError) throw bad("Send valid details.");
  if (error instanceof Error && error.message === "body too large") throw bad("Those details are too large.", 413);
  throw error;
});
/** Every answer in plain words: an error this module didn't word itself (a raw one names the disk's paths) never goes out. */
const plain = (h: Handler): Handler => async (req, res, url, params) => {
  try { return await h(req, res, url, params); } catch (error) {
    if (error instanceof ContentError) throw error;
    console.error("Projects: Builds:", (error as Error)?.message ?? error);
    throw bad("Something went wrong with this project’s builds. Try again.", 500);
  }
};
/** The page names the folder it showed (its lasting name): another folder that took this id meanwhile gets nothing. */
function sameFolder(p: Project, ref: unknown) {
  if (ref !== undefined && ref !== projects.projectRef(p.path)) throw bad("This project moved or went offline. Reload before sending.", 409);
}

/** An upload refused before its body was all read (not an app file, too big, not the owner…): the answer is sent whole,
 *  with Connection: close, and only once it's out is the connection let go. What the browser is still sending meanwhile
 *  is read and thrown away for a moment (2 s at most), so it gets the answer, never a reset. */
function refuseUpload(req: IncomingMessage, res: ServerResponse, error: ContentError, json: Kit["json"]) {
  const socket = req.socket;
  socket.destroySoon = function (this: typeof socket) {
    if (this.writable) this.end();
    const done = () => { clearTimeout(timer); this.destroy(); };
    const timer = setTimeout(done, 2_000);
    timer.unref();
    this.once("end", done);
    this.once("close", () => clearTimeout(timer));
    req.resume();
  };
  req.resume();
  res.setHeader("connection", "close");
  json(res, error.code, { error: error.message, ...(error.extra ?? {}) });
}

export function registerOwner({ on: route, json, body }: Kit, ownerOf: (req: IncomingMessage) => string | null) {
  const on = (method: string, pattern: string, h: Handler) => route(method, pattern, plain(h));
  try { copiesDir(); sweepCopies(); } catch (error) { console.error("Projects: Builds: the shared copies’ folder couldn’t be checked:", (error as Error)?.message ?? error); }
  const owner = (req: IncomingMessage) => {
    const by = ownerOf(req);
    if (by === null) throw bad("Only the owner can manage this project here.", 403);
    return by;
  };
  const base = "/os/api/projects/:project/builds";
  on("GET", base, async (req, res, _url, [project]) => {
    owner(req);
    json(res, 200, await viewOf(collab.projectFor(project)));
  });
  on("POST", base, async (req, res, _url, [project]) => {
    const by = owner(req), input = await readInput(body, req), p = collab.projectFor(project);
    sameFolder(p, object(input).projectRef);
    json(res, 200, await addBuild(p, input, by, ownerAuthor(by), true));
  });
  on("PATCH", base + "/:id", async (req, res, _url, [project, id]) => {
    const by = owner(req), input = await readInput(body, req), p = collab.projectFor(project);
    sameFolder(p, object(input).projectRef);
    json(res, 200, await updateBuild(p, id, input, by));
  });
  on("DELETE", base + "/:id", async (req, res, url, [project, id]) => {
    const by = owner(req), p = collab.projectFor(project);
    sameFolder(p, url.searchParams.get("ref") ?? undefined);
    json(res, 200, await removeBuild(p, id, by));
  });
  // the file itself, from the owner's browser: an upload into Builds/, and a download (and its HEAD)
  on("POST", base + "/upload", async (req, res, url, [project]) => {
    try {
      const by = owner(req), p = collab.projectFor(project);
      sameFolder(p, url.searchParams.get("ref") ?? undefined);
      json(res, 200, await uploadApk(p, req, url.searchParams.get("name") ?? "", by));
    } catch (error) {
      if (req.complete || res.headersSent) throw error;
      refuseUpload(req, res, error instanceof ContentError ? error : bad("Couldn’t save the build. Try again.", 500), json);
    }
  });
  const download: Handler = async (req, res, url, [project, id]) => {
    owner(req);
    const p = collab.projectFor(project);
    sameFolder(p, url.searchParams.get("ref") ?? undefined);
    const entry = entriesOf(p).find((b) => b.id === id);
    const name = entry ? entry.file : apkNames(p).find((n) => foundId(n) === id) ?? null;
    if (!name || (entry && entry.platform !== "android")) throw bad("That build’s file couldn’t be found.", 404);
    const file = openApk(p, name);
    let print: string;
    try {
      if (!isZip(file.fd)) throw bad("That build’s file isn’t an Android app file.", 404);
      if (file.size > fileMax()) throw bad(TOO_BIG, 413);
      // its tag is its fingerprint, worked out now when the OS doesn't know it yet for exactly this file (a HEAD too)
      print = await fingerprint(file);
    } catch (error) { file.close(); throw error; }
    if (res.destroyed) return void file.close();
    // the file is sent from what was opened
    sendBytes(req, res, file.fd, file.size, name, etagOf(print));
  };
  on("GET", base + "/:id/download", download);
  on("HEAD", base + "/:id/download", download);
}

export function registerAgent({ on: route, json, body }: Kit, who: (req: IncomingMessage) => string) {
  const on = (method: string, pattern: string, h: Handler) => route(method, pattern, plain(h));
  const base = "/os/api/agent/projects/:project/builds";
  on("GET", base, async (_req, res, _url, [ref]) => {
    const p = collab.projectFor(ref, true);
    // what an agent needs: each build, its file or link, the fingerprint logged and the file's now, whether it's on the
    // link (no OS addresses)
    const view = await viewOf(p);
    json(res, 200, {
      policy: collab.PROJECT_DATA_POLICY,
      builds: view.builds.map(({ id, platform, label, notes: n, date, file, sha256, size, testflight, shared, by, createdAt, found, now: fileState, onLink, author }) => ({ ...agentData({
        id, platform, label, notes: n, date, logged: !found,
        sha256: found ? null : sha256, fileSha256: fileState?.sha256 ?? null, size: fileState?.size ?? size, fileState: fileState?.state ?? null,
        fileChanged: fileState?.state === "changed", testflight, shared, onLink, by, createdAt, source: found ? unknownSource : projectSource(author),
      }), file: file ? `${BUILDS_FOLDER}/${file}` : null })),
      link: view.link.url ? "on" : "off",
      folder: `${BUILDS_FOLDER}/`,
    });
  });
  on("POST", base, async (req, res, _url, [ref]) => {
    const by = who(req), input = await readInput(body, req), p = collab.projectFor(ref, true);
    projectRoot(p);
    const out = await addBuild(p, input, by, collab.authorOf(input, collab.crewWho(by)));
    log(by, "projects.builds.add", p.id, `logged the ${PLATFORM_LABEL[out.platform as BuildPlatform]} build “${out.label}”`.slice(0, 120));
    json(res, 200, { ...out, file: out.file ? `${BUILDS_FOLDER}/${out.file}` : null });
  });
}
