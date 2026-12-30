#!/usr/bin/env node
// Update Conflict Radar for a local Claude Code session (or any agent's start-up hook): prints a short warning when a
// pending core OS update collides with this install's own branch, and nothing at all when it doesn't. Read-only and
// dependency-free: it reads the OS's own conflict report (data/update-conflict.json, written by server/updates.ts) and,
// when that isn't there, this install's last update run's status file (~/.cache/<unit>-update.status,
// deploy/template/update.sh). It never runs git, never touches the network and always exits 0, so a hook can't block a
// session.
//
//   node scripts/check-update-conflict.mjs [--data <OS data folder>] [--unit <service name>] [--status-dir <dir>]
//                                          [--repo <the install's checkout>]
//
// Only this install: the data folder is --data, else BWOS_DATA, else ~/.local/share/<unit> (a core install's,
// docs/CORE-AGENTS.md), else <this checkout>/data (the OS's own default, server/config.ts). The unit is --unit, else
// BWOS_UNIT, else the checkout's folder name when it's ~/<unit>-core; with no unit, no status file is read at all.
// Either one counts only while it's about the checkout's HEAD (read from its .git files, not by running git), so a
// merge made since silences it at once. The checkout is --repo, else BWOS_UPDATES_DIR (the OS's own setting), else the
// one this script is in.
//
// What it prints is fixed words and a count. File names, branch names and commit lines are the repository's own text:
// an agent gets them as data from updates.status, never as part of a start-up instruction.
//
// Claude Code (.claude/settings.json in the OS checkout):
//   { "hooks": { "SessionStart": [{ "hooks": [{ "type": "command", "command": "node scripts/check-update-conflict.mjs" }] }] } }
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_BYTES = 256 * 1024;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const HEX = /^[0-9a-f]{7,64}$/;

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : "";
}
/** A repo-relative path we'd count (not absolute, not climbing out, no control or direction characters). */
function safePath(p) {
  if (!p || p.length > 300 || /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/.test(p)) return false;
  if (p.startsWith("/") || p.startsWith("~") || /^[A-Za-z]:[\\/]/.test(p)) return false;
  return !p.split("/").some((part) => part === ".." || part === "." || part === "" || part === ".git");
}
const plain = (v, n = 80) => (typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v) ? v.slice(0, n) : "");

/** A small plain file's text: never through a link, never a device or folder, never over `max` bytes; null otherwise. */
function readSmall(file, max = MAX_BYTES) {
  let fd = -1;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    const buf = Buffer.alloc(Math.min(st.size, max) + 1);
    let got = 0;
    for (let n = 1; n > 0 && got < buf.length;) { n = readSync(fd, buf, got, buf.length - got, null); got += n; }
    return got > max ? null : buf.subarray(0, got).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd >= 0) try { closeSync(fd); } catch {}
  }
}

/** This checkout's HEAD commit and branch from its .git files; null fields when they can't be told (then nothing is
 *  judged by them). The same reading as server/update-conflict.ts headSync(). */
function readRef(gitDir, commonDir, ref) {
  const loose = (readSmall(join(gitDir, ref), 65536) ?? readSmall(join(commonDir, ref), 65536) ?? "").trim();
  if (loose && SHA.test(loose)) return loose;
  const hit = (readSmall(join(commonDir, "packed-refs")) ?? "").split("\n").find((l) => l.endsWith(` ${ref}`) && !l.startsWith("#") && !l.startsWith("^"));
  return hit && SHA.test(hit.split(" ")[0]) ? hit.split(" ")[0] : null;
}

function headOf(dir) {
  const none = { hasGit: false, head: null, branch: null, remotes: [] };
  try {
    const dotgit = join(dir, ".git");
    const st = lstatSync(dotgit);
    const fail = { hasGit: true, head: null, branch: null, remotes: [] };
    let gitDir = dotgit;
    if (st.isFile()) {
      const m = (readSmall(dotgit, 65536) ?? "").match(/^gitdir:\s*(.+?)\s*$/m);
      if (!m) return fail;
      gitDir = isAbsolute(m[1]) ? m[1] : resolve(dir, m[1]);
    } else if (!st.isDirectory()) return fail;
    const common = readSmall(join(gitDir, "commondir"), 65536)?.trim();
    const commonDir = common ? (isAbsolute(common) ? common : resolve(gitDir, common)) : gitDir;
    const remotes = ["refs/remotes/origin/stable", "refs/remotes/origin/nightly", "refs/remotes/origin/main"].map((r) => readRef(gitDir, commonDir, r)).filter(Boolean);
    let head = (readSmall(join(gitDir, "HEAD"), 65536) ?? "").trim();
    let branch = null;
    for (let depth = 0; depth < 5; depth++) {
      if (SHA.test(head)) return { hasGit: true, head, branch, remotes };
      const ref = head.match(/^ref:\s*(\S+)$/)?.[1] ?? "";
      if (!ref.startsWith("refs/") || ref.length > 240 || /[\u0000-\u001f\u007f~^:?*[\\\s]/.test(ref) || ref.split("/").some((p) => p === "" || p === "." || p === ".." || p.startsWith(".") || p.endsWith(".lock"))) return fail;
      if (depth === 0 && ref.startsWith("refs/heads/")) branch = ref.slice("refs/heads/".length);
      const loose = (readSmall(join(gitDir, ref), 65536) ?? readSmall(join(commonDir, ref), 65536) ?? "").trim();
      if (loose) { head = loose; continue; }
      const hit = (readSmall(join(commonDir, "packed-refs")) ?? "").split("\n").find((l) => l.endsWith(` ${ref}`) && !l.startsWith("#") && !l.startsWith("^"));
      return hit && SHA.test(hit.split(" ")[0]) ? { hasGit: true, head: hit.split(" ")[0], branch, remotes } : { hasGit: true, head: null, branch, remotes };
    }
    return fail;
  } catch {
    return none;
  }
}

/** The OS's own report, while it's about this HEAD: { count, named } (named: git named files we could show). */
function fromReport(dataDir, here) {
  const text = readSmall(join(dataDir, "update-conflict.json"));
  if (text == null) return null;
  try {
    const r = JSON.parse(text);
    const named = Array.isArray(r?.files) ? r.files.filter((f) => typeof f?.path === "string" && f.path).length : 0;
    if (!named && r?.hasConflict !== true) return null;
    const head = HEX.test(String(r?.headCommit ?? "")) ? r.headCommit : "";
    if (head && here.hasGit && (!here.head || here.head !== head)) return null; // merged, moved on, or unreadable HEAD
    const count = Math.max(1, named, Number.isFinite(r.fileCount) ? Math.floor(r.fileCount) : 0);
    return { count, named: named > 0 };
  } catch {
    return null;
  }
}

/** This install's last update run, while it's a conflict about this branch and HEAD. */
function fromStatus(statusDir, unit, here) {
  if (!unit) return null; // never another install's file
  const text = readSmall(join(statusDir, `${unit}-update.status`));
  if (text == null) return null;
  const kv = Object.fromEntries(text.split("\n").map((l) => l.split("=")).filter((p) => p.length >= 2).map(([k, ...v]) => [k.trim(), v.join("=").trim()]));
  if (kv.state !== "conflict") return null;
  if (here.branch && plain(kv.branch) && kv.branch !== here.branch) return null;
  const shas = [kv.was, kv.head].filter((s) => HEX.test(s ?? ""));
  if (here.hasGit && (!here.head || !shas.length || !shas.every((s) => here.head.startsWith(s)))) return null;
  const core = HEX.test(kv.core ?? "") ? kv.core : "";
  if (here.hasGit && here.remotes.length > 0 && (!core || !here.remotes.some((r) => r.startsWith(core)))) return null;
  const m = String(kv.detail ?? "").match(/change the same lines in:\s*(.*?)\s*;\s*\S+ is still\b/);
  const named = m ? new Set(m[1].split(/\s+/).filter(safePath)).size : 0;
  return { count: Math.max(1, named), named: named > 0 };
}

function main() {
  const defaultRepo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const repo = resolve(arg("repo") || process.env.BWOS_UPDATES_DIR || defaultRepo);
  const statusDir = resolve(arg("status-dir") || process.env.BWOS_STATUS_DIR || join(homedir(), ".cache"));
  const guessed = basename(repo).endsWith("-core") ? basename(repo).slice(0, -"-core".length) : "";
  const unit = plain(arg("unit") || process.env.BWOS_UNIT || guessed, 64);
  const explicit = arg("data") || process.env.BWOS_DATA || "";
  const dataDirs = explicit ? [resolve(explicit)] : [...(unit ? [join(homedir(), ".local", "share", unit)] : []), join(repo, "data")];
  const here = headOf(repo);
  let found = null;
  for (const d of dataDirs) if (!found) found = fromReport(d, here);
  found ??= fromStatus(statusDir, unit, here);
  if (!found) return;
  const what = found.named
    ? `overlaps ${found.count} file${found.count === 1 ? "" : "s"} on this install`
    : "collides with this install's own changes";
  process.stdout.write([
    `Update conflict: a pending core OS update ${what}.`,
    "Call updates.status (GET /os/api/agent/updates, MCP bwos_updates_status) for the merge brief before editing or merging.",
  ].join("\n") + "\n");
}

try { main(); } catch { /* a start-up hook never fails a session */ }
process.exitCode = 0;
