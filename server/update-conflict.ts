// Update Conflict Radar, the stored half (server/updates.ts works it out): data/update-conflict.json, the files a
// pending core update and this install's own branch both change, so the owner and every agent see the exact overlap
// before (or after) an update runs. A leaf on purpose: it imports only node built-ins, config.ts and redact.ts (itself
// import-free), so anything can read the cached report synchronously (capabilities.promptBrief() at every MCP start,
// agent health, the overnight review) without loading git, the updater or anything else.
//   • Repo-relative paths only, checked one by one (no absolute path, no `..`, no control or direction characters),
//     kept exactly as git names them (spaces and backslashes too); never a secret.
//   • Repo text (file names, branch names, commit lines) is data: it lives in the report's JSON fields only, never in a
//     sentence an agent reads as an instruction (the MCP brief, the agent note, the review's draft, the hook's output).
//   • Bounded: 40 files in the report, 6 commit lines a side per file.
//   • Read only from a plain file (no link, 256 KB at most); written whole (an exclusive 0600 temp file, then rename);
//     removed once the update is clean or there's nothing to update; stale (another HEAD) is the same as none.
import { randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { config, DATA, ROOT } from "./config.ts";
import { redact } from "./redact.ts";

export type ConflictTrack = "stable" | "nightly";
export type ConflictChange = { date: string; summary: string };
export type UpdateConflictFile = { path: string; coreChanges: ConflictChange[]; localChanges: ConflictChange[] };
export type UpdateConflictReport = {
  checkedAt: string;
  /** preflight: worked out now, read-only (git merge-tree); last_run: what the last update run said */
  source: "preflight" | "last_run";
  /** always true: git said this update collides, even when none of the files it named can be shown */
  hasConflict: true;
  track: ConflictTrack;
  branch: string;
  targetRef: string;
  headCommit: string;
  targetCommit: string;
  /** at least 1: a confirmed collision with no file we can show still counts */
  fileCount: number;
  truncated: boolean;
  files: UpdateConflictFile[];
  suggestedSteps: string[];
};

export const CONFLICT_LIMITS = { files: 40, health: 15, commits: 6 } as const;
/** The largest conflict report or update status file read back (both are a few KB). */
export const SMALL_FILE_MAX = 256 * 1024;

export const conflictFile = () => join(DATA, "update-conflict.json");

/** Is this install self-updating (pull mode)? The same rule as updates.ts cfg(): on, not managed, a git checkout. */
export function pullMode(): boolean {
  const u = config.updates;
  if (u.enabled === false || u.managed) return false;
  return existsSync(join(u.dir || ROOT, ".git"));
}
const updatesDir = () => config.updates.dir || ROOT;

// ── Safe small-file I/O ───────────────────────────────────
/** A small plain file's text: never through a link, never a device or folder, never over `max` bytes; null otherwise. */
export function readSmallFile(file: string, max = SMALL_FILE_MAX): string | null {
  let fd = -1;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    const buf = Buffer.alloc(Math.min(st.size, max) + 1);
    let got = 0;
    for (let n = 1; n > 0 && got < buf.length;) { n = readSync(fd, buf, got, buf.length - got, null); got += n; }
    if (got > max) return null;
    return buf.subarray(0, got).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd >= 0) try { closeSync(fd); } catch {}
  }
}

/** Written whole and private: an exclusive 0600 temp file beside it (no link followed, a random name nobody else can
 *  have made), then renamed over the old one. */
export function writePrivateFile(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    const buf = Buffer.from(text, "utf8");
    for (let off = 0; off < buf.length;) off += writeSync(fd, buf, off, buf.length - off);
  } catch (e) {
    try { closeSync(fd); } catch {}
    try { unlinkSync(tmp); } catch {}
    throw e;
  }
  closeSync(fd);
  try { renameSync(tmp, file); } catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
}

// ── What a checkout's HEAD is, without git ───────────────
const BAD_REF = /[\u0000-\u001f\u007f~^:?*[\\\s]/;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
function validRef(ref: string): boolean {
  if (!ref.startsWith("refs/") || ref.length > 240 || BAD_REF.test(ref)) return false;
  return !ref.split("/").some((p) => p === "" || p === "." || p === ".." || p.startsWith(".") || p.endsWith(".lock"));
}
const small = (f: string) => readSmallFile(f, 64 * 1024);

/** The commit a checkout's HEAD names, read from its .git files (a worktree's `gitdir:` file, loose refs, packed-refs),
 *  never by running git. null when it can't be told (a reftable store, a ref we can't read): callers then don't judge. */
export function headSync(dir: string): string | null {
  try {
    const dotgit = join(dir, ".git");
    const st = lstatSync(dotgit);
    let gitDir = dotgit;
    if (st.isFile()) {
      const m = (small(dotgit) ?? "").match(/^gitdir:\s*(.+?)\s*$/m);
      if (!m) return null;
      gitDir = isAbsolute(m[1]) ? m[1] : resolve(dir, m[1]);
    } else if (!st.isDirectory()) return null;
    const common = small(join(gitDir, "commondir"))?.trim();
    const commonDir = common ? (isAbsolute(common) ? common : resolve(gitDir, common)) : gitDir;
    let head = (small(join(gitDir, "HEAD")) ?? "").trim();
    for (let depth = 0; depth < 5; depth++) {
      if (SHA.test(head)) return head;
      const ref = head.match(/^ref:\s*(\S+)$/)?.[1] ?? "";
      if (!validRef(ref)) return null;
      const loose = (small(join(gitDir, ref)) ?? small(join(commonDir, ref)) ?? "").trim();
      if (loose) { head = loose; continue; }
      const packed = small(join(commonDir, "packed-refs")) ?? "";
      const hit = packed.split("\n").find((l) => l.endsWith(` ${ref}`) && !l.startsWith("#") && !l.startsWith("^"));
      return hit && SHA.test(hit.split(" ")[0]) ? hit.split(" ")[0] : null;
    }
    return null;
  } catch {
    return null;
  }
}

// ── Paths and text ───────────────────────────────────────
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** Direction controls that can make text read differently from what it is (Trojan Source). */
const BIDI = /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g;

/** A repo-relative path exactly as git names it, or null when it isn't one we'd show (absolute, climbing out, control
 *  or direction characters). Never rewritten: a space or a backslash is part of a real file's name. */
export function safeRepoPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const p = raw.startsWith("./") ? raw.slice(2) : raw;
  if (!p || p.length > 300 || CONTROL.test(p) || /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/.test(p)) return null;
  if (p.startsWith("/") || p.startsWith("~") || /^[A-Za-z]:[\\/]/.test(p)) return null;
  if (p.split("/").some((part) => part === ".." || part === "." || part === "" || part === ".git")) return null;
  return p;
}

/** Sorted, de-duplicated, safe repo-relative paths. */
export function cleanPaths(raw: Iterable<unknown>): string[] {
  const out = new Set<string>();
  for (const r of raw) { const p = safeRepoPath(r); if (p) out.add(p); }
  return [...out].sort();
}

/** One line of repository text (a commit subject, a release note) made safe to hand an agent as data: no control or
 *  direction characters, secret-shaped values redacted, at most `n` characters. */
export function cleanProse(v: unknown, n = 160): string {
  const one = String(v ?? "").replace(BIDI, "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s{2,}/g, " ").trim();
  return redact(one).replace(/\s{2,}/g, " ").trim().slice(0, n);
}

const changes = (v: unknown): ConflictChange[] =>
  (Array.isArray(v) ? v : []).slice(0, CONFLICT_LIMITS.commits)
    .map((c: any) => ({ date: /^\d{4}-\d{2}-\d{2}$/.test(String(c?.date ?? "")) ? String(c.date) : "", summary: cleanProse(c?.summary) }))
    .filter((c) => c.summary);

/** The report shaped and bounded, or null when there's nothing in it (no file and no confirmed collision). */
export function shapeReport(raw: any): UpdateConflictReport | null {
  if (!raw || typeof raw !== "object") return null;
  const files: UpdateConflictFile[] = [];
  for (const f of Array.isArray(raw.files) ? raw.files : []) {
    const path = safeRepoPath(f?.path);
    if (!path || files.some((x) => x.path === path)) continue;
    files.push({ path, coreChanges: changes(f?.coreChanges), localChanges: changes(f?.localChanges) });
    if (files.length >= CONFLICT_LIMITS.files) break;
  }
  if (!files.length && raw.hasConflict !== true) return null;
  const count = Math.max(1, files.length, Number.isFinite(raw.fileCount) ? Math.floor(raw.fileCount) : 0);
  const hex = (v: unknown) => (/^[0-9a-f]{7,64}$/.test(String(v ?? "")) ? String(v) : "");
  return {
    checkedAt: Number.isFinite(Date.parse(raw.checkedAt)) ? new Date(raw.checkedAt).toISOString() : new Date(0).toISOString(),
    source: raw.source === "last_run" ? "last_run" : "preflight",
    hasConflict: true,
    track: raw.track === "nightly" ? "nightly" : "stable",
    branch: /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(String(raw.branch ?? "")) ? String(raw.branch) : "",
    targetRef: /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(String(raw.targetRef ?? "")) ? String(raw.targetRef) : "",
    headCommit: hex(raw.headCommit),
    targetCommit: hex(raw.targetCommit),
    fileCount: count,
    truncated: Boolean(raw.truncated) || count > files.length,
    files,
    suggestedSteps: [...CONFLICT_STEPS],
  };
}

/** The steps for the agent, fixed words: the branch and the update's ref are the report's own fields, never in here. */
export const CONFLICT_STEPS: readonly string[] = [
  "Read each file's coreChanges and localChanges in this report (call updates.status again for a fresh look).",
  "Merge the commit in targetRef into the branch in branch, keeping the core's changes and the install's own add-ons, skin and custom edits.",
  "Move custom work that collides into addons/<id>/ or a skin where it can live, so later core updates merge cleanly.",
  "Run the typecheck and the tests that cover the files, then commit the merge.",
  "Rebuild and restart the OS (or let the owner run Update now), then call updates.status to confirm the conflict is gone.",
];

/** The cached report, fast and synchronous: null when there's none, it can't be read, this install isn't self-updating
 *  (a managed install never shows a conflict file left behind), or the checkout's HEAD has moved since it was worked out
 *  (merged by hand, say). Never runs git. */
export function readCachedConflict(): UpdateConflictReport | null {
  if (!pullMode()) return null;
  const text = readSmallFile(conflictFile());
  if (text == null) return null;
  let r: UpdateConflictReport | null;
  try { r = shapeReport(JSON.parse(text)); } catch { return null; }
  if (!r) return null;
  const dir = updatesDir();
  const head = headSync(dir);
  if (r.headCommit) {
    if (head) { if (head !== r.headCommit) return null; }
    else if (existsSync(join(dir, ".git"))) return null;
  }
  return r;
}

export function writeConflict(report: UpdateConflictReport): void {
  const shaped = shapeReport(report);
  if (!shaped) return clearConflict();
  mkdirSync(DATA, { recursive: true });
  writePrivateFile(conflictFile(), JSON.stringify(shaped, null, 2) + "\n");
}

export function clearConflict(): void {
  try { rmSync(conflictFile(), { force: true }); } catch {}
}

// ── The fixed sentences agents read ──────────────────────
// Plain English, a count and where the details are; never a file name, a branch name or a commit line (repo text an
// agent could take as an instruction stays in the report's fields).
/** All a sentence about a conflict may know: how many files, and whether git named any we can show. */
export type ConflictCount = { fileCount: number; files: readonly unknown[] };
const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
/** "overlaps 3 files on this install" (or, with none git could name, "collides with this install's own changes") */
export function conflictPhrase(r: ConflictCount): string {
  return r.files.length ? `overlaps ${files(Math.max(r.fileCount, r.files.length))} on this install` : "collides with this install's own changes";
}

/** The one line an agent sees at the start of every MCP session (capabilities.promptBrief()). */
export function conflictBriefLine(r: ConflictCount): string {
  return `Update conflict: a pending core OS update ${conflictPhrase(r)}. Call updates.status (GET /os/api/agent/updates, MCP bwos_updates_status) for the merge brief before editing or merging.`;
}

/** The note handed to the agent from the owner's screens (Ask <Agent> to fix / Copy note) and the last run's result. */
export function conflictAgentNote(r: ConflictCount): string {
  return [
    `Update conflict: a pending core OS update ${conflictPhrase(r)}. My OS is still running its current version, untouched.`,
    "Please call updates.status (GET /os/api/agent/updates, MCP bwos_updates_status) for the merge brief: the files, what the core and my branch each changed in them, and the steps.",
    "Then merge the update into my branch, keeping the core's changes and my add-ons and custom look intact, run the tests, commit, rebuild and restart the OS, and tell me when it's done.",
  ].join(" ");
}
