#!/usr/bin/env node
// The whole suite on rented machines: this commit's test files split over several throwaway boat.dev sandboxes, each of
// which runs deploy/gate.sh on its part. Setup, cost and privacy: docs/BOAT-CI.md.
//   scripts/check-suite-boat.mjs                    the commit you're on (only committed code is sent and checked)
//     --sha <full-sha>         exact 40-char commit to check (must match an existing commit; default HEAD)
//     --dry-run                how it would be split; calls nothing and needs no key
//     --shards <n>             how many sandboxes (default 4, at most 12)
//     --files-from <path>      only the test files named in this list, one per line
//     --passed-out <path>      add every test file that passed to this list, also when the check fails
//     --allow-dirty            start with uncommitted changes around (they are neither sent nor checked)
//     --from-check-suite       called by scripts/check-suite.sh, which runs the invoice-print files and has the last word
//     --setup-template         once, optional: save a machine with the tools already on it
// The last line is `== suite check: PASSED …` (exit 0) or `== suite check: FAILED …` (exit 1).
// Three things it never does: print the API key, send anything that isn't committed, or leave a sandbox running. Every
// sandbox is deleted however this ends, and stops by itself (BWOS_BOAT_TTL) if this computer dies first.
// What's sent has made-up network addresses and names in place of the real ones (boat-swaps), and never has what the owner
// keeps home (boat-keep-home); this repo's own copy is never changed.
// Nothing here but Node itself: it runs in a checkout without packages installed.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const REPO = resolve(import.meta.dirname, "..");
const CONFIG = join(homedir(), ".config", "bruce-works-os");
const SHOWN = CONFIG.replace(homedir(), "~"); // as a message says it
const GUIDE = "docs/BOAT-CI.md";
const NODE_VERSION = "26.8.2", PLAYWRIGHT_VERSION = "1.66.1"; // what a sandbox gets when its own won't do
const TEMPLATE_NAME = "bwos-ci";
const TEST_FILE = /^(?:test|addons\/[^/]+\/test)\/[^/]+\.test\.ts$/;
const PASSED_START = "== boat: passed-files-start ==", PASSED_END = "== boat: passed-files-end ==";

/** A failure with a message for the person reading, not a bug with a stack. */
class Stop extends Error {}
const say = (text) => console.log(`== suite check: ${scrub(text)}`);
let key = "";
const scrub = (text) => (key ? String(text).replaceAll(key, "[key]") : String(text));

// ---- settings ----

/** boat.env holds this script's own settings only, and never beats what the shell already set. */
function loadSettings() {
  const file = join(CONFIG, "boat.env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?(BWOS_BOAT_[A-Z_]+|BOAT_API_KEY)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}
function firstLine(file) {
  if (!existsSync(file)) return "";
  return readFileSync(file, "utf8").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "";
}
function needKey() {
  key = (process.env.BOAT_API_KEY ?? "").trim() || firstLine(join(CONFIG, "boat-api-key"));
  if (!key) throw new Stop(`no boat.dev API key. Put one in ${SHOWN}/boat-api-key (or BOAT_API_KEY). How to get one: ${GUIDE}`);
  if (/[^\x21-\x7e]/.test(key)) throw new Stop(`the boat.dev API key has a space or a strange character in it. Save it again: ${GUIDE}`);
}
function number(name, value, fallback, min, max) {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new Stop(`${name} must be a whole number, ${min} or more (it's "${value}")`);
  return Math.min(n, max);
}
function options(argv) {
  const o = { dryRun: false, allowDirty: false, fromCheckSuite: false, setupTemplate: false };
  const flags = { "--dry-run": "dryRun", "--allow-dirty": "allowDirty", "--from-check-suite": "fromCheckSuite", "--setup-template": "setupTemplate" };
  const values = { "--shards": "shards", "--files-from": "filesFrom", "--passed-out": "passedOut", "--sha": "sha" };
  for (let i = 0; i < argv.length; i++) {
    const [name, inline] = argv[i].startsWith("--") && argv[i].includes("=") ? [argv[i].slice(0, argv[i].indexOf("=")), argv[i].slice(argv[i].indexOf("=") + 1)] : [argv[i]];
    if (flags[name] && inline === undefined) o[flags[name]] = true;
    else if (values[name]) {
      const value = inline ?? argv[++i];
      if (!value) throw new Stop(`${name} needs a value`);
      o[values[name]] = value;
    } else throw new Stop(`don't know "${argv[i]}". The options are at the top of scripts/check-suite-boat.mjs`);
  }
  return o;
}

// ---- what's checked ----

// A git hook's GIT_DIR and friends would point git at another repo.
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
const git = (...args) => execFileSync("git", args, { cwd: REPO, env: gitEnv, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] });
const names = (text) => text.split("\0").filter(Boolean);

// ---- what stays home ----

/** ~/.config/bruce-works-os/boat-swaps: `real = made-up`, one a line, each as long as the other (so the packed commit
 *  stays whole). The list lives on this computer: a copy of it in the repo would be sent too. */
function swaps() {
  const file = join(CONFIG, "boat-swaps"), at = `${SHOWN}/boat-swaps`;
  if (!existsSync(file)) return [];
  const list = [];
  for (const [i, raw] of readFileSync(file, "utf8").split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([\x21-\x7e]+) = ([\x21-\x7e]+)$/.exec(line);
    // the line's number, never the line: it's a real address or name
    if (!m || m[1].length < 5) throw new Stop(`${at}, line ${i + 1}: write it as "real = made-up", 5 characters or more`);
    if (m[1].length !== m[2].length) throw new Stop(`${at}, line ${i + 1}: the made-up one must be as long as the real one`);
    list.push([m[1], m[2]]);
    // the same address as a search pattern writes it
    if (m[1].includes(".") && !m[1].includes("\\")) list.push([m[1].replaceAll(".", "\\."), m[2].replaceAll(".", "\\.")]);
  }
  for (const [, to] of list) if (list.some(([from]) => to.includes(from))) throw new Stop(`${at}: a made-up one has a real one in it`);
  return list.sort((a, b) => b[0].length - a[0].length);
}

/** ~/.config/bruce-works-os/boat-keep-home: a file, or a folder ending in /, that's never sent, one a line. With
 *  ` = <file>` (beside the list, or a full path) that file goes in its place: a plain picture for a portrait.
 *  A path this commit doesn't have is fine. */
function keepHome() {
  const file = join(CONFIG, "boat-keep-home"), at = `${SHOWN}/boat-keep-home`;
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").flatMap((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return [];
    const [path, stand, more] = line.split(" = ").map((x) => x.trim());
    if (!path || more !== undefined || path.startsWith("/") || path.split("/").includes("..") || (stand !== undefined && path.endsWith("/"))) {
      throw new Stop(`${at}, line ${i + 1}: write a file or a folder/ of this repo, or "file = what goes in its place"`);
    }
    const from = stand && resolve(CONFIG, stand);
    if (stand !== undefined && !(from && existsSync(from))) throw new Stop(`${at}, line ${i + 1}: what should go in its place isn't there`);
    return [{ path, from }];
  });
}
const isHome = (list, f) => list.find((h) => (h.path.endsWith("/") ? f.startsWith(h.path) : f === h.path));

/** The commit's files without what stays home, as a tree of its own in git (no branch, no commit, nothing checked out). */
function without(rev, dir) {
  const list = keepHome(), files = names(git("ls-tree", "-r", "-z", "--name-only", rev)).map((f) => [f, isHome(list, f)]).filter(([, h]) => h);
  if (!files.length) return { tree: rev, kept: 0 };
  const env = { ...gitEnv, GIT_INDEX_FILE: join(dir, "index") };
  const index = (args, input) => execFileSync("git", args, { cwd: REPO, env, input, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["pipe", "pipe", "pipe"] });
  const put = (f, blob) => index(["update-index", "--cacheinfo", `100644,${blob.trim()},${f}`]);
  index(["read-tree", rev]);
  index(["update-index", "-z", "--force-remove", "--stdin"], files.filter(([, h]) => !h.from).map(([f]) => `${f}\0`).join(""));
  for (const [f, h] of files) if (h.from) put(f, index(["hash-object", "-w", "--no-filters", h.from]));
  // An add-on that stays home comes off the lists that name the add-ons, or nothing there would build.
  const gone = list.map((h) => /^addons\/([^/]+)\/$/.exec(h.path)?.[1]).filter(Boolean);
  for (const f of gone.length ? names(index(["ls-files", "-z", "--", "addons/*.ts"])).filter((n) => /^addons\/[^/]+\.ts$/.test(n)) : []) {
    const was = git("show", `${rev}:${f}`);
    let text = was;
    for (const id of gone) {
      const line = text.split("\n").find((l) => l.startsWith("import ") && l.includes(`"./${id}/`)), name = /^import (\w+) from /.exec(line ?? "")?.[1];
      if (name) text = text.split("\n").filter((l) => l !== line && l.trim().replace(/,$/, "") !== name).join("\n");
    }
    if (text !== was) put(f, index(["hash-object", "-w", "--stdin"], text));
  }
  return { tree: index(["write-tree"]).trim(), kept: files.length };
}
const houseFiles = (rev) => names(git("ls-tree", "-z", "--name-only", rev, "deploy/vm/core-house-only")).length > 0;

/** The commit, packed without what stays home, its real addresses and names swapped for the made-up ones. Refused when an address is left. */
export function pack(rev, dir) {
  const tar = join(dir, "src.tar");
  const list = swaps(), { tree, kept } = without(rev, dir);
  git("archive", "--format=tar", "-o", tar, tree);
  let text = readFileSync(tar, "latin1"), swapped = 0; // latin1: every byte comes back as it was
  rmSync(tar);
  const paths = names(git("ls-tree", "-r", "-z", "--name-only", tree));
  for (const [from, to] of list) {
    if (paths.some((f) => f.includes(from))) throw new Stop("a file's name has a real address or name in it. Nothing was sent"); // its name is in the tar's own checksum
    const pieces = text.split(from);
    swapped += pieces.length - 1;
    if (pieces.length > 1) text = pieces.join(to);
  }
  // The house's own list of what never goes public: an address on it that no swap covers stops the run.
  if (houseFiles(rev)) {
    let known = "";
    try { known = git("show", `${rev}:deploy/vm/core-leak-patterns`); } catch { /* this commit has no such list */ }
    const left = known.split("\n").map((l) => l.trim()).filter((l) => /^\d[^\s]*\\\./.test(l)).filter((l) => new RegExp(l).test(text));
    if (left.length) throw new Stop(`${left.length} kind${left.length === 1 ? "" : "s"} of real address would still be in what's sent. Add ${left.length === 1 ? "it" : "them"} to ${SHOWN}/boat-swaps (${GUIDE}). Nothing was sent`);
  }
  return { swapped, kept, tar: gzipSync(Buffer.from(text, "latin1")) };
}

/** Why this commit may not leave the house, or "" when it may. Uploading can't be taken back, so anything unsure is a no. */
function keptHome(rev = "HEAD") {
  return notAllowed(rev) || (houseFiles(rev) && !swaps().length
    ? `this commit has the house's real network addresses in it, and ${SHOWN}/boat-swaps, the list of made-up ones to send in their place, isn't there. How to write it: ${GUIDE}` : "");
}
function notAllowed(rev) {
  if (process.env.BWOS_BOAT_ALLOW_PRIVATE === "1") return "";
  const addons = names(git("ls-tree", "-d", "-z", "--name-only", rev, "addons/"));
  if (addons.length) {
    return `this commit has private add-ons (${addons.slice(0, 3).join(", ")}${addons.length > 3 ? ` and ${addons.length - 3} more` : ""}), and checking it on boat.dev would upload all of them to another company's computers. Run scripts/check-suite.sh on your own machines instead, or set BWOS_BOAT_ALLOW_PRIVATE=1 if you're fine with that (${GUIDE})`;
  }
  // The list of what never goes in a public release is itself only in the house's own repo.
  if (process.env.BWOS_BOAT_ALLOW_HOUSE !== "1" && houseFiles(rev)) {
    return `this commit has no private add-ons, but it does carry the house files the public release leaves out (the list is deploy/vm/core-house-only: home network addresses, family pages, portraits), and they would be uploaded with it. Set BWOS_BOAT_ALLOW_HOUSE=1 if you're fine with that (${GUIDE})`;
  }
  return "";
}

function filesInCommit(rev = "HEAD") {
  return names(git("ls-tree", "-r", "-l", "-z", rev, "--", "test", "addons")).map((entry) => {
    const tab = entry.indexOf("\t");
    return { file: entry.slice(tab + 1), size: Number(entry.slice(0, tab).trim().split(/\s+/)[3]) || 0 };
  }).filter((f) => TEST_FILE.test(f.file));
}
function filesOnDisk() {
  const list = (dir) => { try { return readdirSync(join(REPO, dir)); } catch { return []; } };
  return ["test", ...list("addons").map((a) => `addons/${a}/test`)].flatMap((d) => list(d).map((f) => `${d}/${f}`)).filter((f) => TEST_FILE.test(f));
}

/** The files to run, and the left-out ones this computer should: they can't run there (`except`), or they stay home (`atHome`). */
function chooseFiles({ filesFrom, allowDirty }, rev = "HEAD") {
  const except = new Set((process.env.BWOS_SUITE_EXCEPT ?? "test/finance-card.test.ts test/finance-lock.test.ts").split(/\s+/).filter(Boolean));
  const all = filesInCommit(rev);
  const odd = all.find((f) => /[\r\n]/.test(f.file));
  if (odd) throw new Stop(`a test file has a line break in its name: ${JSON.stringify(odd.file)}`);
  let wanted = all;
  if (filesFrom) {
    let text;
    try { text = readFileSync(filesFrom, "utf8"); } catch { throw new Stop(`can't read the list of test files: ${filesFrom}`); }
    const asked = [...new Set(text.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.trim()))];
    const known = new Map(all.map((f) => [f.file, f]));
    const missing = asked.filter((f) => !known.has(f));
    if (missing.length) throw new Stop(`not a test file in this commit: ${missing.slice(0, 10).join(", ")}`);
    wanted = asked.map((f) => known.get(f));
  } else if (rev === git("rev-parse", "HEAD").trim()) {
    // Nothing left out and nothing twice: held against the files the gate's own patterns find on disk.
    const disk = filesOnDisk().sort(), commit = all.map((f) => f.file).sort();
    if (disk.join("\n") !== commit.join("\n")) {
      const differ = [...disk.filter((f) => !commit.includes(f)), ...commit.filter((f) => !disk.includes(f))];
      if (!allowDirty) throw new Stop(`the test files in this commit and on disk aren't the same: ${differ.slice(0, 10).join(", ")}. Nothing was checked`);
      say(`NOTE: only the commit is checked. On disk these differ from it: ${differ.slice(0, 10).join(", ")}`);
    }
  }
  const home = keepHome(), stays = (f) => Boolean(isHome(home, f.file));
  const files = wanted.filter((f) => !except.has(f.file) && !stays(f)), atHome = wanted.filter((f) => stays(f) && !except.has(f.file)).map((f) => f.file);
  const leftOut = wanted.filter((f) => except.has(f.file)).map((f) => f.file);
  if (!files.length) throw new Stop("there are no test files to run there");
  return { files, leftOut, atHome };
}

/** Big files first, each to the shard with the least to do. (A file's size stands in for its time, as in check-suite.sh.) */
export function split(files, shards) {
  const n = Math.max(1, Math.min(shards, 12, files.length));
  const parts = Array.from({ length: n }, () => ({ load: 0, files: [] }));
  const order = [...files].sort((a, b) => b.size - a.size || (a.file < b.file ? -1 : 1));
  for (const f of order) {
    const lightest = parts.reduce((best, p) => (p.load < best.load ? p : best));
    lightest.load += f.size + 8000;
    lightest.files.push(f.file);
  }
  const got = parts.flatMap((p) => p.files);
  if (got.length !== files.length || new Set(got).size !== files.length) throw new Stop("the split doesn't cover every test file once. Nothing was checked");
  return parts.map((p) => p.files);
}

// ---- the boat.dev API (https://docs.boat.dev/api/v1.md) ----

const stop = new AbortController();
const pollMs = () => number("BWOS_BOAT_POLL_MS", process.env.BWOS_BOAT_POLL_MS, 3000, 1, 60_000);
const cleanupWaitMs = () => number("BWOS_BOAT_CLEANUP_WAIT_MS", process.env.BWOS_BOAT_CLEANUP_WAIT_MS, 95_000, 500, 180_000);
function apiBase() {
  const base = (process.env.BWOS_BOAT_API_BASE || "https://boat.dev/api/v1").replace(/\/+$/, "");
  const u = new URL(base);
  if (u.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) throw new Stop("BWOS_BOAT_API_BASE must be https: the API key goes there");
  return base;
}

/**
 * One call. `tries` above 1 repeats it after a dropped connection, a rate limit or a server error, so only for calls
 * that are safe twice; `once` is for the others (starting a command), repeated only when boat says it never ran.
 */
async function api(method, path, { body, headers = {}, tries = 6, once = false, timeout = 60_000, signal = stop.signal, retryOnStop = false } = {}) {
  let hadUncertain = false;
  for (let i = 1; ; i++) {
    let res, answer, problem, again = !once, pause = Math.min(pollMs() * 2 ** (i - 1), 15_000);
    try {
      res = await fetch(apiBase() + path, {
        method, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      try { answer = text ? JSON.parse(text) : {}; } catch { answer = {}; }
      if (res.ok) return answer;
      const code = answer.code ?? answer.error?.code ?? "";
      problem = `boat.dev answered ${res.status}${code ? ` ${code}` : ""}: ${answer.message ?? answer.error?.message ?? "no reason given"}`;
      const notYet = res.status === 429 || ["sandbox_starting", "sandbox_restoring", "idempotency_in_progress"].includes(code);
      again = notYet || (again && res.status >= 500);
      const asked = Number(res.headers.get("retry-after"));
      if (notYet && asked > 0) pause = Math.min(asked * 1000, 60_000);
    } catch (e) {
      if (signal.aborted) throw Object.assign(new Stop("stopped before it finished"), { unsure: hadUncertain });
      problem = `couldn't reach boat.dev (${e.name === "TimeoutError" ? "no answer in time" : e.cause?.code ?? e.message})`;
    }
    if (!res || res.status >= 500) hadUncertain = true;
    if (!again || i >= tries || (!retryOnStop && stop.signal.aborted)) {
      throw Object.assign(new Stop(scrub(problem)), { status: res?.status, unsure: hadUncertain });
    }
    const waitSig = retryOnStop ? signal : AbortSignal.any([signal, stop.signal]);
    await wait(pause, undefined, { signal: waitSig }).catch(() => {
      throw Object.assign(new Stop("stopped before it finished"), { unsure: hadUncertain });
    });
  }
}

// ---- sandboxes: made, tracked, and deleted however this ends ----

const RUN = randomUUID().slice(0, 13);
const made = new Set(), starting = new Set();
let lostOne = false, temp = "", macChild = null;

async function create(name, body) {
  // The same Idempotency-Key on every try: an answer lost on the way never makes a second one. A stop waits for a create
  // that's under way (its own signal, not `stop`), so its sandbox is known by the time the others are deleted.
  const going = api("POST", "/sandboxes", {
    body: { name, labels: { "bwos-run": RUN }, noEnv: true, ...body }, headers: { "Idempotency-Key": randomUUID() }, signal: new AbortController().signal, timeout: 90_000,
  }).then((res) => {
    const id = res.sandbox?.id ?? res.id;
    if (!id) { lostOne = true; throw new Stop("boat.dev made a sandbox but didn't say which"); }
    made.add(id);
    return id;
  }, (e) => { if (e.unsure || stop.signal.aborted) lostOne = true; throw e; });
  starting.add(going);
  try { return await going; } finally { starting.delete(going); }
}

async function ready(id) {
  const seconds = number("BWOS_BOAT_READY_SECONDS", process.env.BWOS_BOAT_READY_SECONDS, 300, 1, 3600);
  for (const until = Date.now() + seconds * 1000; ;) {
    const res = await api("GET", `/sandboxes/${id}`), box = res.sandbox ?? res;
    const state = box.state ?? box.status;
    if (["ready", "running", "idle"].includes(state)) return;
    if (["error", "failed", "cancelled", "deleted", "archiving", "archived"].includes(state)) throw new Stop(`sandbox ${id} didn't start (${state}${box.error ? `: ${box.error}` : ""})`);
    if (Date.now() > until) throw new Stop(`sandbox ${id} wasn't ready after ${seconds}s`);
    await pause();
  }
}
const pause = () => wait(pollMs(), undefined, { signal: stop.signal }).catch(() => { throw new Stop("stopped before it finished"); });

const removing = new Map();
/** Resolves either way; an id still in `made` afterwards is one that wasn't deleted. */
function remove(id) {
  if (!removing.has(id)) removing.set(id, removeOnce(id).catch(() => {}).finally(() => removing.delete(id)));
  return removing.get(id);
}
async function removeOnce(id) {
  // boat.dev deletes only when the id is said twice: in the address and in this header
  await api("DELETE", `/sandboxes/${id}`, { headers: { "X-Ascii-Confirm-Delete": id }, tries: 4, timeout: 10_000, signal: AbortSignal.timeout(30_000), retryOnStop: true })
    .catch((e) => { if (e.status !== 404) throw e; });
  made.delete(id);
}
let cleaning = null;
const cleanup = () => (cleaning ??= (async () => {
  macChild?.kill("SIGTERM");
  if (temp) rmSync(temp, { recursive: true, force: true });
  let waitCreateMs = 95_000;
  try { waitCreateMs = cleanupWaitMs(); } catch { /* validated up front; fall back cleanly during teardown */ }
  if (starting.size) await Promise.race([Promise.allSettled(starting), wait(waitCreateMs, undefined, { ref: false })]);
  const unresolved = starting.size;
  if (unresolved) {
    console.log(`== boat: WARNING: ${unresolved} sandbox creation request(s) still had not answered after ${Math.round(waitCreateMs / 1000)}s; check the boat.dev dashboard for label bwos-run=${RUN}.`);
  }
  if (lostOne || unresolved) { // a create whose answer never came: look for it by this run's label
    const found = await api("GET", `/sandboxes?label=${encodeURIComponent(`bwos-run=${RUN}`)}`, { tries: 2, timeout: 10_000, signal: AbortSignal.timeout(20_000), retryOnStop: true }).catch(() => null);
    for (const s of found?.sandboxes ?? []) if (s.labels?.["bwos-run"] === RUN) made.add(s.id);
    if (!found) console.log(`== boat: couldn't look for a sandbox that may have started without an answer. Check the boat.dev dashboard for label bwos-run=${RUN}.`);
  }
  await Promise.all(removing.values());
  await Promise.all([...made].map(remove));
  if (made.size) console.log(`== boat: COULDN'T DELETE ${[...made].join(", ")}. Delete by hand in the boat.dev dashboard; until then it costs money, and it stops by itself after BWOS_BOAT_TTL.`);
})());

// ---- what runs inside a sandbox ----

// Node and a Chrome that really starts. Kept under the home folder: a saved snapshot doesn't keep /tmp.
const TOOLS = `
say() { echo "== boat: $*"; }
die() { say "$*"; exit 1; }
tools="$HOME/.bwos-tools"
umask 022   # as on a house's own machine: nothing here is writable by others
if [ "$(node -v 2>/dev/null | cut -d. -f1)" != "v\${BOAT_NODE%%.*}" ]; then
  case "$(uname -m)" in x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) die "no Node for this machine ($(uname -m))" ;; esac
  name="node-v$BOAT_NODE-linux-$arch"
  if [ ! -x "$tools/$name/bin/node" ]; then
    say "installing Node $BOAT_NODE"
    mkdir -p "$tools" && cd "$tools" || die "can't write in $tools"
    for f in "$name.tar.gz" SHASUMS256.txt; do curl -fsSL --retry 3 -o "$f" "https://nodejs.org/dist/v$BOAT_NODE/$f" || die "couldn't download Node $BOAT_NODE"; done
    grep " $name.tar.gz\\$" SHASUMS256.txt | sha256sum -c --quiet - || die "the Node download is damaged"
    tar -xzf "$name.tar.gz" --no-same-owner && chmod -R go-w "$name" && rm -f "$name.tar.gz" || die "couldn't unpack Node"
  fi
  export PATH="$tools/$name/bin:$PATH"; hash -r
fi
[ "$(node -v | cut -d. -f1)" = "v\${BOAT_NODE%%.*}" ] || die "Node $BOAT_NODE isn't the one that runs"
# What a house's own test machine has and a bare one doesn't: ffmpeg, and letters for Chinese and Japanese (and the usual
# widths for the rest).
need=()
[ -e /usr/share/zoneinfo/America ] || need+=(tzdata)
command -v ffmpeg >/dev/null || need+=(ffmpeg)
[ -n "$(fc-list :lang=zh-cn family 2>/dev/null | head -1)" ] || need+=(fontconfig fonts-noto-cjk fonts-noto-core fonts-noto-color-emoji fonts-liberation fonts-dejavu-core)
if [ "\${#need[@]}" -gt 0 ]; then
  say "installing \${need[*]}"
  { sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "\${need[@]}"; } > /tmp/bwos-apt.log 2>&1 \\
    || { tail -5 /tmp/bwos-apt.log; say "couldn't install all of that: tests that need it may fail or be skipped"; }
fi
cached_chrome() { ls -d "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux*/chrome 2>/dev/null | sort -V | tail -1; }
get_chrome() {
  say "installing Chromium"
  ( cd "$HOME" && npx --yes "playwright@$BOAT_PLAYWRIGHT" install --with-deps chromium ) > /tmp/bwos-chrome.log 2>&1 || { tail -20 /tmp/bwos-chrome.log; die "couldn't install Chromium"; }
}
chrome_starts() {   # as the tests start it (test/cdp.ts): it's up once it has written its port
  local d p i ok=1; d="$(mktemp -d)"
  "$CHROME_PATH" --headless=new --no-first-run --remote-debugging-port=0 --user-data-dir="$d" about:blank > /tmp/bwos-chrome.log 2>&1 &
  p=$!
  for i in $(seq 150); do [ -s "$d/DevToolsActivePort" ] && { ok=0; break; }; kill -0 "$p" 2>/dev/null || break; sleep 0.2; done
  kill "$p" 2>/dev/null; wait "$p" 2>/dev/null
  return "$ok"
}
find_chrome() {
  [ -n "\${CHROME_PATH:-}" ] || CHROME_PATH="$(cached_chrome)"
  [ -n "$CHROME_PATH" ] || CHROME_PATH="$(command -v google-chrome-stable || command -v google-chrome || command -v chromium || command -v chromium-browser)"
  [ -n "$CHROME_PATH" ] || { get_chrome; CHROME_PATH="$(cached_chrome)"; }
  export CHROME_PATH
  [ -x "$CHROME_PATH" ] || die "no Chrome, and the browser tests need one"
  # Chrome finds no way to draw 3D on a boat.dev machine by itself; this is the one that works there
  if [ "$CHROME_PATH" != "$tools/chrome" ]; then
    mkdir -p "$tools" && printf '#!/bin/bash\\nexec %q --use-angle=gl-egl --ignore-gpu-blocklist "$@"\\n' "$CHROME_PATH" > "$tools/chrome" && chmod 755 "$tools/chrome" || die "can't write in $tools"
    CHROME_PATH="$tools/chrome"
  fi
  # Ubuntu keeps a Chrome it doesn't know from making its own sandbox; this machine is thrown away, so let it
  chrome_starts || { sudo sysctl -qw kernel.apparmor_restrict_unprivileged_userns=0 2>/dev/null; chrome_starts; } || { tail -20 /tmp/bwos-chrome.log; die "Chrome doesn't start here ($CHROME_PATH)"; }
}
`;

const SETUP = `#!/bin/bash
set -uo pipefail
${TOOLS}
[ -n "$(cached_chrome)" ] || get_chrome
find_chrome
say "ready: Node $(node -v), $("$CHROME_PATH" --version)"
`;

const SHARD = `#!/bin/bash
set -uo pipefail
passed=/tmp/bwos-passed.txt; : > "$passed"
trap 'echo; echo "${PASSED_START}"; cat "$passed"; echo "${PASSED_END}"' EXIT
trap 'exit 143' TERM INT HUP
${TOOLS}
# in the home folder, as on a house's own machine: the OS never runs a password manager hook from a shared one like /tmp
work="$HOME/bwos-work"; mkdir -p "$work" && chmod go-w "$HOME" "$work" && tar -xzf /tmp/bwos-src.tar.gz -C "$work" --no-same-owner && cd "$work" || die "couldn't unpack the commit"
work="$PWD"
# some tests ask git which files are tracked; the commit came without its history
{ git init -q . && git add -A -f && git -c user.name=ci -c user.email=ci@example.invalid commit -qm "The commit being checked"; } || die "couldn't make a repo of the commit"
files=(); while IFS= read -r f || [ -n "$f" ]; do [ -n "$f" ] && files+=("$f"); done < /tmp/bwos-shard.files
[ "\${#files[@]}" -eq "$BOAT_COUNT" ] || die "this shard's list didn't arrive whole"   # no files would mean all of them
find_chrome
cd "$work" || exit 1
say "installing packages"
npm ci --no-audit --no-fund > /tmp/bwos-npm.log 2>&1 || { tail -20 /tmp/bwos-npm.log; die "npm ci failed (above)"; }
if [ "\${BOAT_TYPECHECK:-}" = 1 ]; then
  say "typecheck"
  # Node's own limit here is 2 GB, and an OS with many add-ons needs a little more: three quarters of the machine, 4 GB at most
  heap="$(awk '/^MemTotal:/ { m = int($2 / 1024 * 3 / 4); print (m < 2048 ? 2048 : m > 4096 ? 4096 : m) }' /proc/meminfo 2>/dev/null)"
  NODE_OPTIONS="--max-old-space-size=\${heap:-3072}" ./node_modules/.bin/tsc --noEmit || die "the typecheck failed (above)"
fi
export npm_config_progress=false BWOS_REQUIRE_CHROME=1 BWOS_GATE_AGAIN=1 BWOS_GATE_PASSED_FILE="$passed"
bash deploy/gate.sh "\${files[@]}"
`;

/** Runs a script in a sandbox to its end: `{ exitCode, output }`. boat.dev ends a command that's waited for after 10
 *  minutes, and a shard takes longer, so it runs on its own there and is asked about. */
async function run(id, script, env, seconds) {
  await api("PUT", `/sandboxes/${id}/files`, { body: { path: "/tmp/bwos-run.sh", content: Buffer.from(script).toString("base64"), encoding: "base64" } });
  const started = await api("POST", `/sandboxes/${id}/commands`, { once: true, body: { command: "bash /tmp/bwos-run.sh", detached: true, env } });
  let out = started.stdout ?? "", err = started.stderr ?? "", exitCode = started.exitCode;
  const pid = started.processId;
  if (pid === undefined && typeof exitCode !== "number") throw new Stop("boat.dev didn't start the command");
  for (let at = { out: 0, err: 0 }, until = Date.now() + seconds * 1000; pid !== undefined;) {
    const s = await api("GET", `/sandboxes/${id}/commands/${pid}?stdoutOffset=${at.out}&stderrOffset=${at.err}`, { tries: 8 });
    out += s.stdout ?? ""; err += s.stderr ?? "";
    at = { out: s.stdoutNextOffset ?? at.out, err: s.stderrNextOffset ?? at.err };
    if (s.more) continue;
    if (!s.running) { exitCode = s.exitCode; if (typeof exitCode !== "number") err += `\n== boat: the run ended without a result${s.oomKilled ? " (out of memory)" : ""}\n`; break; }
    if (Date.now() > until) { err += `\n== boat: still running after ${Math.round(seconds / 60)} min, so it was given up\n`; break; }
    await pause();
  }
  return { exitCode: exitCode ?? null, output: out + (err.trim() ? `\n${err}` : "") };
}

async function upload(id, tar) {
  for (let i = 1; ; i++) {
    const to = await api("POST", `/sandboxes/${id}/files/upload-url`, { body: { path: "/tmp/bwos-src.tar.gz" } });
    try { // signed for this one file: it takes no key, and must not be shown
      const res = await fetch(to.url, { method: to.method ?? "PUT", body: tar, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(600_000)]) });
      await res.arrayBuffer();
      if (res.ok) return;
    } catch { if (stop.signal.aborted) throw new Stop("stopped before it finished"); }
    if (i === 3) throw new Stop(`couldn't upload the commit to sandbox ${id}`);
    await pause();
  }
}

async function shard(id, files, tar, minutes, first) {
  let output = "", exitCode = null, passed = [];
  try {
    await ready(id);
    await upload(id, tar);
    await api("PUT", `/sandboxes/${id}/files`, { body: { path: "/tmp/bwos-shard.files", content: Buffer.from(files.join("\n") + "\n").toString("base64"), encoding: "base64" } });
    const jobs = process.env.BWOS_BOAT_JOBS;
    ({ exitCode, output } = await run(id, SHARD, {
      BOAT_NODE: NODE_VERSION, BOAT_PLAYWRIGHT: PLAYWRIGHT_VERSION, BOAT_COUNT: String(files.length), BWOS_GATE_MINUTES: String(minutes),
      TZ: Intl.DateTimeFormat().resolvedOptions().timeZone, // the clock of whoever asks, as on their own machines: theirs runs on UTC
      ...(first ? { BOAT_TYPECHECK: "1" } : {}), ...(jobs ? { BWOS_GATE_JOBS: jobs } : {}),
    }, (minutes + 8) * 60));
    const from = output.lastIndexOf(PASSED_START), to = output.indexOf(PASSED_END, from);
    if (from >= 0 && to > from) {
      passed = output.slice(from + PASSED_START.length, to).split("\n");
      output = output.slice(0, from) + output.slice(to + PASSED_END.length);
    } else { // cut short: the list is still on the machine
      const left = await api("GET", `/sandboxes/${id}/files?path=${encodeURIComponent("/tmp/bwos-passed.txt")}&encoding=base64`, { tries: 2 }).catch(() => null);
      if (left?.content) passed = Buffer.from(left.content, "base64").toString("utf8").split("\n");
    }
  } catch (e) {
    output += `\n== boat: ${e instanceof Stop ? e.message : e.stack}`;
  }
  output = output.replaceAll("\r", "").trim();
  const took = /^== gate: passed in (\d+)s/m.exec(output)?.[1];
  const ok = exitCode === 0 && took !== undefined; // a gate that skipped its tests ends with 0 too
  const mine = new Set(files);
  return { ok, output, took, passed: ok ? files : [...new Set(passed.map((f) => f.trim()))].filter((f) => mine.has(f)) };
}

// ---- the files boat's machines don't get (they print a PDF, or stay home), on this computer, one at a time ----

async function macShare(files) {
  const lines = [];
  const one = (file) => new Promise((done) => {
    let out = "";
    macChild = spawn(process.execPath, ["--import", "./test/own-data.ts", "--test", "--test-concurrency=1", file], { cwd: REPO, env: { ...gitEnv, ...(process.platform === "darwin" ? { TMPDIR: "/private/tmp" } : {}) }, stdio: ["ignore", "pipe", "pipe"] });
    for (const s of [macChild.stdout, macChild.stderr]) s.on("data", (c) => (out += c));
    macChild.on("error", () => done({ ok: false, what: "it didn't start" }));
    macChild.on("close", (code) => done({ ok: code === 0, what: out.split("\n").filter((l) => /^(✖|not ok)/.test(l)).slice(0, 20) }));
  });
  let ok = true;
  for (const f of files) {
    const a = await one(f);
    if (a.ok) { lines.push(`   passed here: ${f}`); continue; }
    if (stop.signal.aborted) return { ok: false, lines };
    const b = await one(f);
    if (b.ok) lines.push(`   passed here: ${f}`, `== gate: second try: ${f} passed by itself after it failed once (${[a.what].flat().join(" ")})`);
    else { ok = false; lines.push(`   FAILED here, twice: ${f}`, ...[b.what].flat()); }
  }
  macChild = null;
  return { ok, lines };
}

// ---- the two things it does ----

const machine = () => {
  const ttl = number("BWOS_BOAT_TTL", process.env.BWOS_BOAT_TTL, 3600, 900, 21_600);
  return { ttl, type: process.env.BWOS_BOAT_SIZE || "default" };
};

async function setupTemplate() {
  needKey();
  cleanupWaitMs();
  const { ttl, type } = machine();
  say("making a sandbox with the tools on it");
  const id = await create("bwos-template", { ci: false, snapshots: true, type, ttlSeconds: ttl });
  await ready(id);
  const { exitCode, output } = await run(id, SETUP, { BOAT_NODE: NODE_VERSION, BOAT_PLAYWRIGHT: PLAYWRIGHT_VERSION }, 1200);
  console.log(scrub(output.trim()));
  if (exitCode !== 0) throw new Stop("the tools didn't install (above). Nothing was saved");
  say(`saving it as "${TEMPLATE_NAME}"`);
  await api("POST", "/saved-snapshots", { body: { sandboxId: id, name: TEMPLATE_NAME } });
  for (const until = Date.now() + 1_200_000; ;) {
    const res = await api("GET", `/saved-snapshots/${TEMPLATE_NAME}`), snap = res.snapshot ?? res;
    if (snap.status === "ready") break;
    if (snap.status === "failed") throw new Stop(`boat.dev couldn't save it: ${snap.error ?? "no reason given"}`);
    if (Date.now() > until) throw new Stop("saving it took more than 20 minutes");
    await pause();
  }
  mkdirSync(CONFIG, { recursive: true });
  writeFileSync(join(CONFIG, "boat-template-id"), `${TEMPLATE_NAME}\n`);
  say(`saved. The next checks start from "${TEMPLATE_NAME}" (${SHOWN}/boat-template-id)`);
  return 0;
}

const sent = (swapped, kept, before = "") => {
  const parts = [swapped && `${swapped} real address${swapped === 1 ? " or name" : "es and names"} swapped for made-up ones`, kept && `${kept} file${kept === 1 ? "" : "s"} kept home or swapped for a plain one`].filter(Boolean);
  return parts.length ? before + parts.join(" and ") : "";
};

async function check(o) {
  const dirty = git("status", "--porcelain").trim();
  if (dirty && !o.allowDirty) throw new Stop(`uncommitted changes: commit first (only committed code is checked). ${dirty.split("\n").length} changed: ${dirty.split("\n").slice(0, 10).map((l) => l.trim()).join(", ")}`);
  let rev;
  if (o.sha) {
    if (!/^[0-9a-f]{40}$/i.test(o.sha)) throw new Stop(`--sha must be a full 40-character commit SHA (got "${o.sha}")`);
    try { rev = git("rev-parse", "--verify", `${o.sha}^{commit}`).trim(); } catch { throw new Stop(`commit ${o.sha} is not in this repo`); }
    if (rev !== o.sha.toLowerCase()) throw new Stop(`--sha mismatch: asked for ${o.sha}, resolved ${rev}`);
  } else {
    rev = git("rev-parse", "HEAD").trim();
  }
  const short = git("rev-parse", "--short", rev).trim();
  const home = keptHome(rev);
  const { files, leftOut, atHome } = chooseFiles(o, rev);
  const parts = split(files, number("--shards", o.shards ?? process.env.BWOS_BOAT_SHARDS, 4, 1, 12));
  const { ttl, type } = machine();
  // The gate's own time limit ends first, so a slow shard says what it was doing before its machine goes away.
  const minutes = Math.min(number("BWOS_BOAT_MINUTES", process.env.BWOS_BOAT_MINUTES, 45, 1, 350), Math.floor(ttl / 60) - 10);

  if (o.dryRun) {
    say(`dry run of ${short}: nothing is sent`);
    let why = home, swapped = 0, kept = 0;
    if (!why) try { // packed and looked through as a real run would, so "fine to send" is a fact
      temp = mkdtempSync(join(tmpdir(), "bwos-boat-"));
      ({ swapped, kept } = pack(rev, temp));
    } catch (e) { if (!(e instanceof Stop)) throw e; why = e.message; }
    console.log(`   privacy: ${why ? `REFUSED: ${why}` : "fine to send"}${sent(swapped, kept, ", with ")}`);
    console.log(`   ${files.length} test files over ${parts.length} shard${parts.length === 1 ? "" : "s"}`);
    parts.forEach((p, i) => console.log(`   boat-shard-${i + 1}: ${p.length} files`));
    if (leftOut.length + atHome.length) console.log(`   left out there: ${[...leftOut, ...atHome].join(", ")}`);
    return 0;
  }
  if (home) throw new Stop(`${home}. Nothing was sent.`);
  needKey();
  apiBase();
  cleanupWaitMs();
  if (o.passedOut) try { appendFileSync(o.passedOut, ""); } catch { throw new Stop(`can't write to ${o.passedOut}`); }
  const start = Date.now();
  say(`${short} ${git("log", "-1", "--format=%s", rev).trim()}`);

  // Packed before any machine costs money. The immutable commit rev, never mutable HEAD or the folder.
  temp = mkdtempSync(join(tmpdir(), "bwos-boat-"));
  const { tar, swapped, kept } = pack(rev, temp);
  if (swapped || kept) say(`${sent(swapped, kept)} in the copy that's sent`);

  const template = process.env.BWOS_BOAT_TEMPLATE ?? firstLine(join(CONFIG, "boat-template-id"));
  say(`splitting ${files.length} test files over ${parts.length} boat.dev sandbox${parts.length === 1 ? "" : "es"}`);
  const boxes = await Promise.allSettled(parts.map((_, i) => create(`bwos-${short}-${i + 1}`, { ci: true, type, ttlSeconds: ttl, ...(template ? { from: template } : {}) })));
  const no = boxes.find((b) => b.status === "rejected");
  if (no) throw no.reason instanceof Stop ? new Stop(`couldn't get ${parts.length} sandboxes: ${no.reason.message}. Nothing was checked`) : no.reason;

  // Here the folder's own code runs, so only when that is the commit being checked. check-suite.sh runs the left-out ones itself.
  const same = rev === git("rev-parse", "HEAD").trim() && existsSync(join(REPO, "node_modules"));
  const mine = same ? [...(!o.fromCheckSuite && process.platform === "darwin" ? leftOut : []), ...atHome] : [];
  const notRun = [...(o.fromCheckSuite ? [] : leftOut), ...atHome].filter((f) => !mine.includes(f));
  const mac = mine.length ? macShare(mine) : null;
  const again = [], failed = [];
  await Promise.all(parts.map(async (p, i) => {
    const name = `boat-shard-${i + 1}`, r = await shard(boxes[i].value, p, tar, minutes, i === 0);
    if (stop.signal.aborted) return;
    remove(boxes[i].value); // done with it: no need to pay until the slowest one ends (cleanup tries again)
    if (o.passedOut && r.passed.length) appendFileSync(o.passedOut, r.passed.map((f) => `${f}\n`).join(""));
    if (r.ok) {
      const second = r.output.split("\n").filter((l) => l.startsWith("== gate: second try: "));
      again.push(...second);
      console.log([`   passed on ${name}: ${p.length} files in ${r.took}s`, ...second].map(scrub).join("\n"));
    } else {
      failed.push(name);
      console.log(scrub(`   FAILED on ${name} (${r.passed.length} of ${p.length} files passed):\n${r.output}`));
    }
  }));
  const here = mac && await mac;
  if (stop.signal.aborted) throw new Stop("stopped before it finished");
  let note = "";
  if (here) {
    console.log(here.lines.join("\n"));
    again.push(...here.lines.filter((l) => l.startsWith("== gate: second try: ")));
    if (o.passedOut) appendFileSync(o.passedOut, mine.filter((f) => here.lines.includes(`   passed here: ${f}`)).map((f) => `${f}\n`).join(""));
    note = `; ${mine.length} file${mine.length === 1 ? "" : "s"} on this computer`;
  }
  if (notRun.length) note += `; NOT run: ${notRun.join(" ")} (this folder has to be on that commit, with its packages installed; the invoice-print ones need a Mac)`;
  if (o.fromCheckSuite) {
    if (notRun.length) console.log(`== boat: ${note.slice(note.indexOf("NOT run"))}`);
    return failed.length || notRun.length || (here && !here.ok) ? 1 : 0;
  }
  const twice = [...new Set(again.map((l) => /^== gate: second try: (.*) passed by itself after it failed once/.exec(l)?.[1]).filter(Boolean))].sort();
  const what = o.filesFrom ? `${files.length} listed test files` : "the whole suite";
  if (!failed.length && (!here || here.ok)) {
    say(`PASSED ${short}: ${what} on boat.dev (${parts.length} shards) in ${Math.round((Date.now() - start) / 1000)}s${note}${twice.length ? `; passed on a second try: ${twice.join(", ")}` : ""}`);
    return 0;
  }
  const where = [failed.length && `${what} on ${failed.join(" ")} (above)`, here && !here.ok && "this computer's share (above)"].filter(Boolean).join(" and ");
  say(`FAILED ${short}: ${where}. Nothing was pushed.`);
  return 1;
}

async function main() {
  let code = 1, o = {};
  // Whoever was reading may be gone first (Ctrl-C on `… | tee`): that mustn't end this before the sandboxes are deleted.
  for (const s of [process.stdout, process.stderr]) s.on("error", () => {});
  process.on("uncaughtException", (e) => {
    stop.abort();
    console.log(scrub(`== boat: ${e?.stack ?? e}`));
    cleanup().finally(() => process.exit(1));
  });
  for (const [signal, exit] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.on(signal, () => {
      if (stop.signal.aborted) return; // asked twice: the sandboxes are still being deleted
      stop.abort();
      say("stopped before it finished; deleting its sandboxes");
      cleanup().finally(() => process.exit(exit));
    });
  }
  try {
    o = options(process.argv.slice(2));
    loadSettings();
    code = o.setupTemplate ? await setupTemplate() : await check(o);
  } catch (e) {
    if (!stop.signal.aborted) {
      const why = e instanceof Stop ? e.message : e?.stack ?? String(e);
      if (o.fromCheckSuite || o.setupTemplate) console.log(scrub(`== boat: ${why}`));
      else say(`FAILED: ${why}`);
    }
  } finally { await cleanup(); }
  if (!stop.signal.aborted) process.exitCode = code;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
