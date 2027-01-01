// Owner-initiated OS updates (Title bar update pill + Settings → Updates):
//   - Live step-by-step progress read from ~/.cache/<unit>-update.status (written by deploy/template/update.sh)
//   - Stable and Nightly release tracks saved in data/updates.json
//   - Plain-English per-update release notes + in-app Changelog (CHANGELOG.md + git commit history fallback)
//   - Never uses shell interpolation, never exposes raw git hashes or raw stderr to the UI, passes --no-optional-locks
//     to read-only git checks (never races a running merge), and passes childEnv() to every child process.
//   - Update Conflict Radar: on a branch of its own, a pending update is merged in memory first (git merge-tree into a
//     throwaway object folder: nothing in the install's working tree, index or objects changes), and the files both
//     sides change are kept in data/update-conflict.json (server/update-conflict.ts) for the owner, agent health, the
//     MCP brief and the overnight review. The owner's screens get plain words; every sentence an agent reads (the note,
//     the brief) is fixed words and a count: file names, branch names and commit lines are repo data, in JSON fields only.
//   - Add-ons installed from the catalog (addons/.catalog.json, server/catalog-addons.ts) are kept across updates: their
//     lines in the four add-on lists don't count as unsaved changes, update.sh checks them against the new core in a
//     throwaway copy before it changes anything, and an update that would break one is refused with its name.
import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { checkInstalled, LIST_FILES, listChanges, readAddonListQuiet } from "./catalog-addons.ts";
import { changeLockHeld, changePending } from "./catalog-txn.ts";
import { childEnv } from "./child-env.ts";
import { config, DATA, ROOT, UNIT } from "./config.ts";
import { PRODUCT } from "./instance.ts";
import { notify } from "./notify.ts";
import {
  CONFLICT_LIMITS, CONFLICT_STEPS, cleanPaths, cleanProse, clearConflict, conflictAgentNote as noteForAgent, readCachedConflict as readCachedReport,
  readSmallFile, shapeReport, writeConflict, writePrivateFile,
  type ConflictChange, type UpdateConflictFile, type UpdateConflictReport,
} from "./update-conflict.ts";

export type { UpdateConflictFile, UpdateConflictReport } from "./update-conflict.ts";

export type UpdateMode = "pull" | "managed" | "disabled";
export type UpdateState = "up_to_date" | "available" | "running" | "waiting" | "conflict" | "failed" | "broken" | "unknown";
export type UpdateTrack = "stable" | "nightly";

export type UpdateProgress = {
  step: string;
  label: string;
  percent: number;
};

export type ReleaseEntry = {
  id: string;
  title: string;
  date: string | null;
  notes: string[];
  pending?: boolean;
};

export type UpdateLastResult = {
  state: "ok" | "running" | "waiting" | "conflict" | "failed" | "broken";
  at: string | null;
  message: string;
  agentNote?: string;
};

/** An add-on installed from the catalog, kept across updates (problem: what's wrong with its files, plain words). */
export type KeptAddon = { name: string; problem: string | null };

/** Where one release track stands: the day its newest version was made, and how many of its updates this OS doesn't
 *  have yet. Read from what the last check downloaded; never a commit name. */
export type TrackPlace = { id: UpdateTrack; date: string | null; waiting: number };

export type UpdateStatus = {
  mode: UpdateMode;
  state: UpdateState;
  product: string;
  track: UpdateTrack;
  availableTracks: UpdateTrack[];
  /** both tracks' places, for the map in Settings → Updates; empty when the source doesn't publish both */
  tracks: TrackPlace[];
  /** how many updates Nightly has that Stable doesn't have yet */
  nightlyAhead: number;
  currentDate: string | null;
  currentSummary: string | null;
  customBranch: boolean;
  dirty: boolean;
  availableCount: number;
  changes: string[];
  pendingReleases: ReleaseEntry[];
  progress: UpdateProgress | null;
  canCheck: boolean;
  canUpdate: boolean;
  running: boolean;
  checkedAt: string | null;
  fetchError: string | null;
  lastResult: UpdateLastResult | null;
  /** the catalog add-ons this OS keeps across updates (checked against every update before it runs) */
  addons: KeptAddon[];
  /** how many of this install's own files the pending update also changes (Update Conflict Radar); 0 when none */
  conflictCount: number;
  /** for the agent (Ask <Agent> to fix / Copy note): the exact files and what to do; null when there's no conflict */
  conflictAgentNote: string | null;
};

export type ChangelogPayload = {
  product: string;
  track: UpdateTrack;
  currentDate: string | null;
  releases: ReleaseEntry[];
};

type ExecResult = { ok: boolean; stdout: string; stderr: string; code: number | null };

const GIT_ENV_EXTRA = { GIT_TERMINAL_PROMPT: "0" }; // never block waiting for interactive git/ssh credentials
const AUTO_CHECK_MS = 6 * 3600_000;

const STEP_LABELS: Record<string, { label: string; percent: number }> = {
  starting: { label: "Preparing your update…", percent: 5 },
  fetching: { label: "Downloading the latest update…", percent: 15 },
  checking: { label: "Checking your add-ons against the update…", percent: 25 },
  merging: { label: "Checking your custom add-ons…", percent: 35 },
  deps: { label: "Updating packages…", percent: 55 },
  building: { label: "Building the new interface…", percent: 80 },
  restarting: { label: "Restarting your OS…", percent: 95 },
  done: { label: "Update finished", percent: 100 },
};

function runFile(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; groups?: readonly ("network" | "ssh" | "desktop" | "npm")[]; extra?: Record<string, string> } = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? 20_000,
        maxBuffer: 1024 * 1024,
        // extra: the conflict radar's GIT_OBJECT_DIRECTORY / GIT_ALTERNATE_OBJECT_DIRECTORIES (a throwaway object
        // folder for git merge-tree, so working out a merge writes nothing into the install's own .git)
        env: childEnv({ groups: opts.groups ?? ["network", "ssh"], extra: { ...GIT_ENV_EXTRA, ...opts.extra } }),
      },
      (err, stdout, stderr) => {
        if (!err) return resolve({ ok: true, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), code: 0 });
        const code = typeof (err as NodeJS.ErrnoException & { code?: number | string }).code === "number"
          ? ((err as unknown as { code: number }).code)
          : null;
        resolve({ ok: false, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), code });
      },
    );
  });
}

/** Read-only git command that never touches .git/index or competes with a running update's lock. */
function gitRead(cwd: string, args: string[], timeoutMs = 5_000, extra?: Record<string, string>): Promise<ExecResult> {
  return runFile("git", ["--no-optional-locks", ...args], { cwd, timeoutMs, extra });
}

function statusDir(): string {
  return process.env.BWOS_STATUS_DIR || join(homedir(), ".cache");
}

function updateStatusFile(unit: string): string {
  return join(statusDir(), `${unit}-update.status`);
}

function deployStatusFile(unit: string): string {
  return join(statusDir(), `${unit}-deploy.status`);
}

function prefsFile(): string {
  return join(DATA, "updates.json");
}

/** data/updates.json: the chosen track, and which update conflict the owner was last told about (one notice each). */
type Prefs = { track?: UpdateTrack; notifiedConflictKey?: string };

function readPrefs(): Prefs {
  try {
    const raw = JSON.parse(readSmallFile(prefsFile()) ?? "null");
    const out: Prefs = {};
    if (raw?.track === "stable" || raw?.track === "nightly") out.track = raw.track;
    if (typeof raw?.notifiedConflictKey === "string" && /^[a-z]+:[0-9a-f]{7,64}:[0-9a-f]{7,64}$/.test(raw.notifiedConflictKey)) out.notifiedConflictKey = raw.notifiedConflictKey;
    return out;
  } catch {
    return {};
  }
}

function writePrefs(patch: Partial<Prefs>): void {
  const next: Prefs = { ...readPrefs(), ...patch };
  if (!next.notifiedConflictKey) delete next.notifiedConflictKey;
  mkdirSync(DATA, { recursive: true });
  writePrivateFile(prefsFile(), JSON.stringify(next, null, 2) + "\n");
}

function savedTrack(): UpdateTrack | null {
  return readPrefs().track ?? null;
}

function saveTrack(track: UpdateTrack): void {
  writePrefs({ track });
}

/** update.sh's key=value status file: a small plain file only (no link, 256 KB at most). */
function parseStatusFile(file: string): Record<string, string> | null {
  try {
    const text = readSmallFile(file);
    if (text == null) return null;
    return Object.fromEntries(
      text
        .split("\n")
        .map((line) => line.split("="))
        .filter((parts) => parts.length >= 2)
        .map(([k, ...v]) => [k.trim(), v.join("=").trim()]),
    );
  } catch {
    return null;
  }
}

function writeRunningStatus(unit: string, branch: string): void {
  const dir = statusDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = updateStatusFile(unit);
  const lines = [
    "state=running",
    `at=${new Date().toISOString()}`,
    `branch=${branch}`,
    "step=starting",
    "pct=5",
    "detail=Preparing your update",
    "",
  ].join("\n");
  writePrivateFile(file, lines);
}

/** Turn a commit subject into a clean, plain-English change line without leading hashes or noisy tags. */
function cleanHeadline(line: string): string {
  return line
    .replace(/^[0-9a-f]{7,40}\s+/i, "")
    .replace(/\b[0-9a-f]{7,40}\b/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\(\s*\)/g, "")
    .trim();
}

/** Parse a CHANGELOG.md file (`## <title>` sections with `- <bullet>` notes) into clean ReleaseEntry objects. */
export function parseChangelog(markdown: string): ReleaseEntry[] {
  const out: ReleaseEntry[] = [];
  let cur: ReleaseEntry | null = null;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const heading = rawLine.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      const full = cleanHeadline(heading[1]);
      if (!full) continue;
      const dateMatch = full.match(/^(\d{4}-\d{2}-\d{2})(?:\s*[—–-]\s*(.+))?$/);
      const date = dateMatch ? dateMatch[1] : null;
      const title = dateMatch ? (dateMatch[2]?.trim() || formatIsoDay(dateMatch[1])) : full;
      cur = { id: `${date ?? "rel"}-${out.length}`, title, date, notes: [] };
      out.push(cur);
      continue;
    }
    const bullet = rawLine.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (bullet && cur) {
      const text = cleanHeadline(bullet[1]);
      if (text) cur.notes.push(text);
    }
  }
  return out.filter((r) => r.notes.length > 0);
}

function formatIsoDay(day: string): string {
  const m = day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return day;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  if (Number.isNaN(d.getTime())) return day;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** Group commit lines (`YYYY-MM-DD\tSubject`) into per-day plain-English release entries. */
function groupCommitsByDay(stdout: string, pending = false): ReleaseEntry[] {
  const byDay = new Map<string, string[]>();
  for (const line of stdout.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const day = line.slice(0, tab).trim().slice(0, 10);
    const subject = cleanHeadline(line.slice(tab + 1));
    if (!day || !subject) continue;
    const list = byDay.get(day) ?? [];
    if (!list.includes(subject)) list.push(subject);
    byDay.set(day, list);
  }
  return [...byDay.entries()].map(([day, notes], idx) => ({
    id: `${pending ? "pending" : "hist"}-${day}-${idx}`,
    title: formatIsoDay(day),
    date: day,
    notes: notes.slice(0, 12),
    ...(pending ? { pending: true } : {}),
  }));
}

function parseProgress(kv: Record<string, string> | null, running: boolean): UpdateProgress | null {
  if (!running) return null;
  const step = kv?.step && STEP_LABELS[kv.step] ? kv.step : "starting";
  const mapped = STEP_LABELS[step];
  const parsedPct = kv?.pct ? Number.parseInt(kv.pct, 10) : Number.NaN;
  const percent = Number.isFinite(parsedPct) ? Math.max(5, Math.min(100, parsedPct)) : mapped.percent;
  return { step, label: mapped.label, percent };
}

/** Translate update.sh / deploy status into plain English for the Settings screen. */
function friendlyResult(kv: Record<string, string> | null, dir: string): UpdateLastResult | null {
  if (!kv || !kv.state) return null;
  const raw = kv.state;
  const at = kv.at || null;
  // the updater's check found an installed catalog add-on that doesn't work with the new core: nothing was changed
  const addonId = /^[a-z][a-z0-9-]{0,39}$/.test(kv.addon ?? "") ? kv.addon! : null;
  if (raw === "failed" && addonId && kv.check === "collision") {
    const name = readAddonListQuiet(dir).addons.find((a) => a.id === addonId)?.name ?? addonId;
    return {
      state: "failed",
      at,
      message: `The last update was stopped before it changed anything, because it brings its own add-on with the same name as your add-on ${name}. Your OS and its add-ons are as they were.`,
      agentNote: "The latest core OS update ships an add-on folder with the same name as one of my installed catalog add-ons, so the updater stopped before changing anything. Please check my installed catalog add-ons and update log, and tell me whether to remove it before updating.",
    };
  }
  if (raw === "failed" && kv.check === "inconclusive") {
    return {
      state: "failed",
      at,
      message: "The last update was stopped before it changed anything, because your add-ons couldn't be checked against it. Your OS and its add-ons are as they were.",
      agentNote: "The OS updater couldn't finish checking my installed catalog add-ons against the latest core update, so it stopped before changing anything. Please look at the update log on this machine and tell me what happened.",
    };
  }
  if (raw === "failed" && addonId) {
    const name = readAddonListQuiet(dir).addons.find((a) => a.id === addonId)?.name ?? addonId;
    return {
      state: "failed",
      at,
      message: `The last update was stopped before it changed anything, because it doesn't work with your add-on ${name}. Your OS and its add-ons are as they were.`,
      agentNote: "The latest core OS update does not work with one of my installed catalog add-ons, so the updater stopped before changing anything. Please check my installed catalog add-ons and update log, and tell me what needs to change before I update.",
    };
  }
  if (raw === "waiting" && kv.check === "busy") {
    return {
      state: "waiting",
      at,
      message: "The last update waited because an add-on change was being made at the same time. Nothing was changed. Try the update again in a minute.",
      agentNote: "The OS update didn't run because a catalog add-on change was being made or checked at the same time. Please try the update again once the add-on change has finished.",
    };
  }
  switch (raw) {
    case "ok":
      return { state: "ok", at, message: "The last update finished cleanly." };
    case "running":
      return { state: "running", at, message: "An update is running right now. This page will reconnect once it finishes." };
    case "waiting":
      return {
        state: "waiting",
        at,
        message: "The last update paused because unsaved changes were open in the OS folder. Nothing was changed.",
        agentNote: "Please check for uncommitted changes in the OS folder so I can run the latest OS update cleanly.",
      };
    case "conflict": {
      const files = detailConflictPaths(kv.detail);
      return {
        state: "conflict",
        at,
        message: "Your custom changes overlap this update, so your previous version is still running untouched.",
        // fixed words and a count: the files the run named are repo data (updates.status has them)
        agentNote: noteForAgent({ fileCount: files.length, files }),
      };
    }
    case "failed":
      return {
        state: "failed",
        at,
        message: "The last update did not finish, so your OS stayed on its previous version.",
        agentNote: "The last OS update failed to build or start and rolled back automatically. Please check the update log on this machine and tell me what happened.",
      };
    case "broken":
      return {
        state: "broken",
        at,
        message: "The last update stopped and the server needed a restart on its machine.",
        agentNote: "The last OS update reported a broken restart. Please inspect the service log on this machine.",
      };
    default:
      return null;
  }
}

/** The catalog add-ons kept in `dir`, with anything wrong with their files. */
function keptAddons(dir: string): KeptAddon[] {
  const list = readAddonListQuiet(dir);
  if (!list.addons.length) return [];
  const problems = new Map(checkInstalled(dir, list).map((p) => [p.id, p.problem]));
  return list.addons.map((a) => ({ name: a.name, problem: problems.get(a.id) ?? null }));
}

/** The paths `git status --porcelain` names (v1: "XY path", a rename "XY old -> new"). */
function porcelainPaths(stdout: string): string[] {
  return stdout.split("\n").filter((l) => l.length > 3).flatMap((l) => l.slice(3).split(" -> ")).map((p) => p.replace(/^"|"$/g, ""));
}

/** Are the only uncommitted changes the catalog add-ons' own lines in the four add-on lists, in the working tree only?
 *  Those aren't anyone's work in progress: update.sh puts the lists back as committed for the merge and wires the
 *  add-ons in again. Anything staged in git's index (the first status column) is someone's work. */
async function onlyCatalogWiring(dir: string, dirtyStdout: string): Promise<boolean> {
  const lines = dirtyStdout.split("\n").filter((l) => l.length > 3);
  if (lines.some((l) => l[0] !== " " && l[0] !== "?")) return false;
  const paths = porcelainPaths(dirtyStdout);
  const lists = new Set(LIST_FILES.map((f) => `addons/${f}`));
  if (!paths.length || paths.some((p) => !lists.has(p))) return false;
  const committed: Record<string, string> = {};
  for (const f of LIST_FILES) {
    const r = await gitRead(dir, ["show", `HEAD:addons/${f}`]);
    if (!r.ok) return false;
    committed[f] = r.stdout;
  }
  try { return listChanges(dir, committed) === "wiring"; } catch { return false; }
}

function friendlyFetchError(stderr: string): string {
  const s = stderr.toLowerCase();
  if (s.includes("permission denied") || s.includes("publickey") || s.includes("authentication failed") || s.includes("could not read from remote")) {
    return "This machine does not have access to the update source yet. Check its update key on the server.";
  }
  if (s.includes("could not resolve host") || s.includes("temporary failure") || s.includes("network is unreachable") || s.includes("timed out")) {
    return "Could not reach the update server right now. Try again in a moment.";
  }
  return "Could not check for updates right now. Try again in a moment.";
}

// ── Update Conflict Radar ────────────────────────────────
/** The files update.sh's conflict line names ("… change the same lines in: a b c; <branch> is still <sha>"). update.sh
 *  writes them space-separated (git's quoting where a name needs it), so a name with a space can't be told from two. */
export function detailConflictPaths(detail: string | undefined): string[] {
  const m = String(detail ?? "").match(/change the same lines in:\s*(.*?)\s*;\s*\S+ is still\b/);
  if (!m) return [];
  return cleanPaths(m[1].split(/\s+/).filter(Boolean).map((p) => (p.length > 1 && p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1) : p))).slice(0, CONFLICT_LIMITS.files);
}

/** git merge-tree --write-tree -z, read whole: the tree, then the conflicted stage records (`<mode> <oid> <stage>\t<path>`),
 *  an empty record, then the informational messages (`<n>`, n paths, a type, the text). The files to show are every
 *  conflicted path plus every path a CONFLICT message names (a rename/delete's both sides), with a directory/file
 *  conflict's moved-aside name (`foo~<commit>`) put back as the real path (`foo`). Names are kept byte for byte. */
export function parseMergeTree(stdout: string, head = "", target = ""): { tree: string; paths: string[] } {
  const t = stdout.split("\0");
  const tree = t[0] ?? "";
  const raw = new Set<string>();
  let i = 1;
  for (; i < t.length && t[i] !== ""; i++) {
    const m = t[i].match(/^\d{6} [0-9a-f]{40}(?:[0-9a-f]{24})? [123]\t([\s\S]+)$/);
    if (m) raw.add(m[1]);
  }
  const isCommitSuffix = (suffix: string) => {
    if (!suffix || suffix.includes("/")) return false;
    if (suffix === "HEAD") return true;
    if (/^[0-9a-f]{4,64}$/i.test(suffix)) {
      if (!head && !target) return true;
      return (!!head && head.toLowerCase().startsWith(suffix.toLowerCase())) || (!!target && target.toLowerCase().startsWith(suffix.toLowerCase()));
    }
    return false;
  };
  const alias = new Map<string, string>();
  for (i++; i < t.length;) {
    const n = /^\d{1,4}$/.test(t[i] ?? "") ? Number(t[i]) : Number.NaN;
    if (!Number.isFinite(n) || n < 1 || i + n + 2 >= t.length + 1) break;
    const paths = t.slice(i + 1, i + 1 + n);
    const type = t[i + 1 + n] ?? "";
    if (type.startsWith("CONFLICT")) {
      for (const p of paths) raw.add(p);
      // Only unwrap git synthetic `foo~<commit>` move-aside names (file/directory, etc.), never a real `foo~backup` file
      for (const p of paths) for (const q of paths) if (p !== q && p.startsWith(`${q}~`) && isCommitSuffix(p.slice(q.length + 1))) alias.set(p, q);
    }
    i += n + 3;
  }
  return { tree, paths: cleanPaths([...raw].map((p) => alias.get(p) ?? p)) };
}

/** Git's own rule for an entry in GIT_ALTERNATE_OBJECT_DIRECTORIES: `:` separates entries, so one is written C-quoted
 *  (a literal `:` in a checkout's path then stays part of it). null for a path quoting can't carry (a control character). */
export function quoteAlternate(path: string): string | null {
  if (/[\u0000-\u001f\u007f]/.test(path)) return null;
  return `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Nothing configured outside this repository, and no system attributes, for git merge-tree's look (read the same way
 *  as the merge itself, so what's enumerated below is exactly what it would see). */
const MERGE_TREE_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1" } as const;

type Preflight = { supported: boolean; conflicted: boolean; paths: string[] };
const preflightSeen = new Map<string, Preflight>();
const reportSeen = new Map<string, UpdateConflictReport>();

/** Work the merge out in memory: `git merge-tree --write-tree` with its new objects in a throwaway folder, so the
 *  install's working tree, index and object store are all left exactly as they were, with no merge driver or filter of
 *  the repository's run. Exit 1 is a confirmed collision whatever paths can be shown. Git older than 2.38 (no
 *  --write-tree) or anything unexpected: not supported, and the caller falls back to the last run's own report. */
async function preflight(dir: string, head: string, target: string): Promise<Preflight> {
  const no: Preflight = { supported: false, conflicted: false, paths: [] };
  const key = `${dir}|${head}|${target}`;
  const seen = preflightSeen.get(key);
  if (seen) return seen;
  const objects = await gitRead(dir, ["rev-parse", "--git-path", "objects"]);
  const objDir = objects.ok ? objects.stdout.trim() : "";
  const absObjDir = objDir ? (isAbsolute(objDir) ? objDir : resolve(dir, objDir)) : "";
  if (!absObjDir || /[\r\n\u0000]/.test(absObjDir)) return no;
  // Run merge-tree in a throwaway bare GIT_DIR with an empty config and objects/info/alternates pointing at the real
  // object store: zero TOCTOU race with repo config, zero merge drivers or clean filters can execute, and `:` in paths works.
  const scratch = mkdtempSync(join(tmpdir(), "bwos-merge-tree-"));
  let out: Preflight = no;
  try {
    mkdirSync(join(scratch, "objects", "info"), { recursive: true, mode: 0o700 });
    mkdirSync(join(scratch, "refs"), { recursive: true, mode: 0o700 });
    writeFileSync(join(scratch, "HEAD"), "ref: refs/heads/main\n", { mode: 0o600 });
    writeFileSync(join(scratch, "config"), "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = true\n[merge]\n\trenormalize = false\n", { mode: 0o600 });
    writeFileSync(join(scratch, "objects", "info", "alternates"), `${absObjDir}\n`, { mode: 0o600 });
    const res = await gitRead(scratch, ["merge-tree", "--write-tree", "-z", head, target], 15_000, {
      ...MERGE_TREE_ENV,
      GIT_DIR: scratch,
    });
    const parsed = parseMergeTree(res.stdout, head, target);
    const treeOk = /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(parsed.tree);
    if (res.ok && treeOk) out = { supported: true, conflicted: false, paths: [] };
    // exit 1 is git saying it collides: kept so, even when not one of the paths can be shown
    else if (res.code === 1) out = { supported: true, conflicted: true, paths: parsed.paths };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (out.supported) {
    if (preflightSeen.size > 32) preflightSeen.clear();
    preflightSeen.set(key, out);
  }
  return out;
}

/** Up to 6 plain commit lines per file and side, from one `git log` per side (never one call per file). */
async function sideChanges(dir: string, range: string, files: string[]): Promise<Map<string, ConflictChange[]>> {
  const out = new Map<string, ConflictChange[]>(files.map((f) => [f, []]));
  if (!files.length) return out;
  const res = await gitRead(dir, ["--literal-pathspecs", "log", "--no-merges", "-z", "--format=%x1e%cs%x09%s", "--name-only", "-n", "400", range, "--", ...files], 10_000);
  if (!res.ok) return out;
  // -z: each commit is `\x1e<date>\t<subject>\0`, then its file names, each ended by \0 (never quoted or escaped)
  for (const rec of res.stdout.split("\x1e")) {
    const end = rec.indexOf("\0");
    const head = end >= 0 ? rec.slice(0, end) : rec;
    const tab = head.indexOf("\t");
    if (tab <= 0) continue;
    const date = head.slice(0, tab).trim();
    const summary = cleanProse(cleanHeadline(head.slice(tab + 1)));
    if (!summary) continue;
    for (const n of end >= 0 ? rec.slice(end + 1).split("\0") : []) {
      const list = out.get(n.replace(/^\n+/, ""));
      if (list && list.length < CONFLICT_LIMITS.commits && !list.some((c) => c.summary === summary)) list.push({ date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "", summary });
    }
  }
  return out;
}

async function buildReport(o: {
  dir: string; source: UpdateConflictReport["source"]; track: UpdateTrack; branch: string; targetRef: string; head: string; target: string; paths: string[];
}): Promise<UpdateConflictReport> {
  const key = `${o.dir}|${o.source}|${o.track}|${o.branch}|${o.targetRef}|${o.head}|${o.target}|${o.paths.join("\0")}`;
  const seen = reportSeen.get(key);
  if (seen) return seen;
  const files = o.paths.slice(0, CONFLICT_LIMITS.files);
  const [core, local] = await Promise.all([sideChanges(o.dir, `${o.head}..${o.target}`, files), sideChanges(o.dir, `${o.target}..${o.head}`, files)]);
  const report = shapeReport({
    checkedAt: new Date().toISOString(),
    source: o.source,
    hasConflict: true,
    track: o.track,
    branch: o.branch,
    targetRef: o.targetRef,
    headCommit: o.head,
    targetCommit: o.target,
    fileCount: Math.max(1, o.paths.length),
    truncated: o.paths.length > files.length,
    files: files.map((path): UpdateConflictFile => ({ path, coreChanges: core.get(path) ?? [], localChanges: local.get(path) ?? [] })),
    suggestedSteps: [...CONFLICT_STEPS],
  })!;
  if (reportSeen.size > 16) reportSeen.clear();
  reportSeen.set(key, report);
  return report;
}

/** One plain notice per new conflict (by track, HEAD and the update's commit), the owner's alone; remembered only once
 *  the notice was really kept (notify() off or failing: told again next time); forgotten once the conflict clears. */
function noticeConflict(report: UpdateConflictReport | null): void {
  const prefs = readPrefs();
  if (!report) {
    if (prefs.notifiedConflictKey) writePrefs({ notifiedConflictKey: undefined });
    return;
  }
  const key = `${report.track}:${report.headCommit}:${report.targetCommit}`;
  if (!report.headCommit || !report.targetCommit || prefs.notifiedConflictKey === key) return;
  const title = report.files.length
    ? `An OS update overlaps ${report.fileCount} custom file${report.fileCount === 1 ? "" : "s"}`
    : "An OS update collides with your custom changes";
  let kept: ReturnType<typeof notify> = null;
  try {
    kept = notify({
      category: "system",
      title,
      body: "Open Settings → Updates to ask your agent to merge it. Your OS keeps running as it is until then.",
      url: "/?view=settings&section=updates",
      key: `update-conflict:${key}`,
      windowMs: 7 * 86_400_000,
      owner: true,
    });
  } catch {}
  if (kept) writePrefs({ notifiedConflictKey: key });
}

/** Is the last update run's status about this very update: this branch, this HEAD (the run's `was`, or the HEAD it
 *  wrote down) and this core commit? Anything else (a newer core, a merge made since, another branch) isn't. */
export function runIsCurrent(kv: Record<string, string> | null, at: { branch: string; head: string; target: string }): boolean {
  if (!kv || !at.branch || !at.head || !at.target) return false;
  const hex = (v: string | undefined) => (/^[0-9a-f]{7,64}$/.test(v ?? "") ? v! : "");
  const core = hex(kv.core), shas = [hex(kv.was), hex(kv.head)].filter(Boolean);
  return kv.branch === at.branch && !!core && at.target.startsWith(core) && shas.length > 0 && shas.every((s) => at.head.startsWith(s));
}

/** Every look gets a number; only the newest may write the report or notify, so an older look that finishes late (a
 *  track switch, two screens at once) never puts back what a newer one settled. */
let radarGen = 0;

/** The radar's answer for this status look: worked out (preflight) when it can be, else the last run's own report
 *  while it's about this same update; written to data/update-conflict.json, or that file removed when it's clean. */
async function radar(o: {
  gen: number; dir: string; track: UpdateTrack; customBranch: boolean; availableCount: number; targetRef: string; branch: string;
  head: string; target: string; updateKv: Record<string, string> | null;
}): Promise<{ report: UpdateConflictReport | null; clean: boolean }> {
  const settle = (r: UpdateConflictReport | null, clean = false) => {
    if (o.gen === radarGen) {
      try { if (r) writeConflict(r); else clearConflict(); } catch {}
      try { noticeConflict(r); } catch {}
    }
    return { report: r, clean };
  };
  if (o.availableCount <= 0) return settle(null);
  if (!/^[0-9a-f]{40,64}$/.test(o.head) || !/^[0-9a-f]{40,64}$/.test(o.target)) return settle(null);
  const base = { dir: o.dir, track: o.track, branch: o.branch, targetRef: o.targetRef, head: o.head, target: o.target };
  if (o.customBranch) {
    const pf = await preflight(o.dir, o.head, o.target);
    if (pf.supported) return settle(pf.conflicted ? await buildReport({ ...base, source: "preflight", paths: pf.paths }) : null, !pf.conflicted);
  }
  // no preflight here (old git or not a branch of its own): the last run's conflict, only while it's about this same
  // branch, HEAD and core commit — preserved even if every display path was filtered out
  const kv = o.updateKv;
  if (kv?.state === "conflict" && runIsCurrent(kv, o)) {
    const paths = detailConflictPaths(kv.detail);
    return settle(await buildReport({ ...base, source: "last_run", paths }));
  }
  return settle(null);
}

/** The cached conflict report (data/update-conflict.json), fast and synchronous; null on a managed install. */
export function readCachedConflict(): UpdateConflictReport | null {
  return readCachedReport();
}

let lastCheckedAt: string | null = null;
let lastFetchError: string | null = null;
let activeChildRunning = false;
let activeStartedAt = 0;

function cfg() {
  const u = config.updates;
  const dir = u.dir || ROOT;
  const configuredBranch = u.branch || "main";
  const remote = u.remote || "origin";
  const unit = u.unit || UNIT;
  const script = u.script || join(dir, "deploy", "template", "update.sh");
  const isGit = existsSync(join(dir, ".git"));
  const mode: UpdateMode = u.enabled === false ? "disabled" : u.managed || !isGit ? "managed" : "pull";
  const defaultTrack: UpdateTrack = configuredBranch === "nightly" ? "nightly" : "stable";
  const track: UpdateTrack = savedTrack() ?? defaultTrack;
  return { dir, configuredBranch, remote, unit, script, isGit, mode, track };
}

/** Resolve which remote branch corresponds to the selected track, falling back to the configured branch (e.g. main)
 *  when the remote only publishes a single branch. */
async function resolveTrack(c: ReturnType<typeof cfg>): Promise<{ branch: string; availableTracks: UpdateTrack[] }> {
  const [hasStable, hasNightly] = await Promise.all([
    gitRead(c.dir, ["rev-parse", "--verify", "--quiet", `${c.remote}/stable^{commit}`]),
    gitRead(c.dir, ["rev-parse", "--verify", "--quiet", `${c.remote}/nightly^{commit}`]),
  ]);
  const availableTracks: UpdateTrack[] = [];
  if (hasStable.ok) availableTracks.push("stable");
  if (hasNightly.ok) availableTracks.push("nightly");
  if (!availableTracks.length) availableTracks.push(c.track);

  if (c.track === "stable" && hasStable.ok) return { branch: "stable", availableTracks };
  if (c.track === "nightly" && hasNightly.ok) return { branch: "nightly", availableTracks };
  return { branch: c.configuredBranch, availableTracks };
}

/** Both tracks beside this install: their newest versions' days, what this OS doesn't have of each, and how far Nightly
 *  is ahead of Stable. Choosing a track doesn't change the version that's running, so the owner sees both facts. */
async function trackPlaces(c: ReturnType<typeof cfg>, availableTracks: UpdateTrack[]): Promise<{ tracks: TrackPlace[]; nightlyAhead: number }> {
  if (!availableTracks.includes("stable") || !availableTracks.includes("nightly")) return { tracks: [], nightlyAhead: 0 };
  const count = async (range: string): Promise<number | null> => {
    const r = await gitRead(c.dir, ["rev-list", "--count", range]);
    const n = r.ok ? Number.parseInt(r.stdout.trim(), 10) : Number.NaN;
    return Number.isFinite(n) ? n : null;
  };
  const place = async (id: UpdateTrack) => {
    const ref = `${c.remote}/${id}`;
    const [day, waiting] = await Promise.all([gitRead(c.dir, ["show", "-s", "--format=%cI", ref]), count(`HEAD..${ref}`)]);
    return { id, date: (day.ok && day.stdout.trim()) || null, waiting };
  };
  const [stable, nightly, ahead] = await Promise.all([place("stable"), place("nightly"), count(`${c.remote}/stable..${c.remote}/nightly`)]);
  // one unread number would put the pin in the wrong place: no map then
  if (stable.waiting === null || nightly.waiting === null || ahead === null) return { tracks: [], nightlyAhead: 0 };
  return { tracks: [{ ...stable, waiting: stable.waiting }, { ...nightly, waiting: nightly.waiting }], nightlyAhead: ahead };
}

async function isUpdaterRunning(unit: string, kv: Record<string, string> | null): Promise<boolean> {
  if (activeChildRunning && Date.now() - activeStartedAt < 15 * 60_000) return true;
  if (kv?.state === "running" && kv.at) {
    const age = Date.now() - Date.parse(kv.at);
    if (process.platform === "linux") {
      const check = await runFile("systemctl", ["--user", "is-active", `${unit}-updater`], { timeoutMs: 4_000, groups: ["desktop"] });
      if (check.ok && check.stdout.trim() === "active") return true;
    }
    if (Number.isFinite(age) && age >= 0 && age < 10 * 60_000) return true;
  }
  return false;
}

/** Read-only update status. `fresh` forces a remote fetch; `auto` quietly fetches if >6h since last check. */
export async function status(fresh = false, auto = false): Promise<UpdateStatus> {
  return (await look(fresh, auto)).status;
}

/** One status look, and the conflict report it settled on (agentStatus hands out that very report, never a second read
 *  of the file another look may have changed meanwhile). */
async function look(fresh: boolean, auto: boolean): Promise<{ status: UpdateStatus; conflict: UpdateConflictReport | null; branch: string }> {
  const gen = ++radarGen;
  const c = cfg();
  const updateKv = parseStatusFile(updateStatusFile(c.unit));
  const deployKv = parseStatusFile(deployStatusFile(c.unit));
  const lastResult = friendlyResult(updateKv ?? deployKv, c.dir);
  const addons = keptAddons(c.dir);

  if (c.mode !== "pull") {
    const state: UpdateState = lastResult?.state === "failed" || lastResult?.state === "broken" || lastResult?.state === "conflict" || lastResult?.state === "waiting"
      ? lastResult.state
      : c.mode === "managed" ? "up_to_date" : "unknown";
    const st: UpdateStatus = {
      mode: c.mode,
      state,
      product: PRODUCT,
      track: c.track,
      availableTracks: [c.track],
      tracks: [],
      nightlyAhead: 0,
      currentDate: lastResult?.at ?? null,
      currentSummary: null,
      customBranch: false,
      dirty: false,
      availableCount: 0,
      changes: [],
      pendingReleases: [],
      progress: null,
      canCheck: false,
      canUpdate: false,
      running: false,
      checkedAt: lastCheckedAt,
      fetchError: null,
      lastResult,
      addons,
      conflictCount: 0,
      conflictAgentNote: null,
    };
    return { status: st, conflict: null, branch: "" };
  }

  const running = await isUpdaterRunning(c.unit, updateKv);
  const progress = parseProgress(updateKv, running);

  const remoteCheck = await gitRead(c.dir, ["remote", "get-url", c.remote]);
  const hasRemote = remoteCheck.ok && !!remoteCheck.stdout.trim();

  const autoDue = auto && (!lastCheckedAt || Date.now() - Date.parse(lastCheckedAt) > AUTO_CHECK_MS);
  const shouldFetch = (fresh || autoDue) && hasRemote && !running;

  if (shouldFetch) {
    // Fetch all branches on the configured remote so Stable and Nightly tracks stay discovered and up to date
    const fetched = await runFile("git", ["fetch", "--prune", "--", c.remote], { cwd: c.dir, timeoutMs: 30_000 });
    lastCheckedAt = new Date().toISOString();
    lastFetchError = fetched.ok ? null : friendlyFetchError(fetched.stderr);
  } else if (fresh && !hasRemote) {
    lastCheckedAt = new Date().toISOString();
    lastFetchError = "No update source is connected to this OS yet.";
  }

  const resolved = await resolveTrack(c);
  const targetBranch = resolved.branch;

  const [headInfo, branchInfo, dirtyInfo, places] = await Promise.all([
    gitRead(c.dir, ["show", "-s", "--format=%cI%n%s", "HEAD"]),
    gitRead(c.dir, ["branch", "--show-current"]),
    gitRead(c.dir, ["status", "--porcelain", "--untracked-files=no"]),
    trackPlaces(c, resolved.availableTracks),
  ]);

  const [currentDateRaw = "", currentSummaryRaw = ""] = headInfo.ok ? headInfo.stdout.trim().split("\n") : [];
  const currentDate = currentDateRaw.trim() || null;
  const currentSummary = cleanHeadline(currentSummaryRaw) || null;
  const currentBranch = branchInfo.ok ? branchInfo.stdout.trim() : "";
  // update.sh's own rule (OWN_BRANCH): any branch that isn't the one being updated from is merged into, so its merge is
  // worked out first. A checkout on stable with the track switched to nightly is one.
  const customBranch = !!currentBranch && currentBranch !== targetBranch;
  const dirty = dirtyInfo.ok && dirtyInfo.stdout.trim().length > 0 && !(await onlyCatalogWiring(c.dir, dirtyInfo.stdout));

  let availableCount = 0;
  let changes: string[] = [];
  let pendingReleases: ReleaseEntry[] = [];
  const targetRef = `${c.remote}/${targetBranch}`;
  const [refCheck, headCheck] = await Promise.all([
    gitRead(c.dir, ["rev-parse", "--verify", "--quiet", `${targetRef}^{commit}`]),
    gitRead(c.dir, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]),
  ]);
  const target = refCheck.ok ? refCheck.stdout.trim() : "";
  const head = headCheck.ok ? headCheck.stdout.trim() : "";
  if (refCheck.ok) {
    const [countRes, logRes, datedLogRes] = await Promise.all([
      gitRead(c.dir, ["rev-list", "--count", `HEAD..${targetRef}`]),
      gitRead(c.dir, ["log", "--no-merges", "--format=%s", "-n", "12", `HEAD..${targetRef}`]),
      gitRead(c.dir, ["log", "--no-merges", "--format=%cs\t%s", "-n", "25", `HEAD..${targetRef}`]),
    ]);
    availableCount = countRes.ok ? Math.max(0, Number.parseInt(countRes.stdout.trim(), 10) || 0) : 0;
    if (availableCount > 0) {
      if (logRes.ok) {
        changes = logRes.stdout.split("\n").map(cleanHeadline).filter(Boolean);
      }
      if (datedLogRes.ok) {
        pendingReleases = groupCommitsByDay(datedLogRes.stdout, true);
      }
      // Prefer richer structured CHANGELOG.md sections from upstream when new sections were added
      const [localCl, remoteCl] = await Promise.all([
        gitRead(c.dir, ["show", "HEAD:CHANGELOG.md"]),
        gitRead(c.dir, ["show", `${targetRef}:CHANGELOG.md`]),
      ]);
      if (remoteCl.ok && remoteCl.stdout.trim()) {
        const localTitles = new Set(localCl.ok ? parseChangelog(localCl.stdout).map((r) => `${r.date ?? ""}|${r.title}`) : []);
        const addedSections = parseChangelog(remoteCl.stdout)
          .filter((r) => !localTitles.has(`${r.date ?? ""}|${r.title}`))
          .map((r) => ({ ...r, pending: true }));
        if (addedSections.length > 0) {
          pendingReleases = addedSections;
        }
      }
    }
  }

  // Update Conflict Radar: never while an update runs (it's changing HEAD); otherwise worked out or read back from the
  // last run, read-only, and kept in data/update-conflict.json for agents.
  const seen = running
    ? { report: readCachedReport(), clean: false }
    : await radar({ gen, dir: c.dir, track: c.track, customBranch, availableCount, targetRef, branch: currentBranch, head, target, updateKv })
      .catch(() => ({ report: readCachedReport(), clean: false }));
  const conflict = seen.report;
  const conflictCount = conflict ? Math.max(1, conflict.fileCount) : 0;
  const conflictAgentNote = conflict ? noteForAgent(conflict) : null;
  // the last run's conflict stands only while it's about this same branch, HEAD and core commit, and a preflight that
  // came out clean outranks it: the update would merge now
  const lastConflictHolds = lastResult?.state === "conflict" && !seen.clean && runIsCurrent(updateKv, { branch: currentBranch, head, target });

  let state: UpdateState = "up_to_date";
  if (running) state = "running";
  else if (dirty) state = "waiting";
  else if (conflictCount > 0) state = "conflict";
  else if (lastConflictHolds && availableCount > 0) state = "conflict";
  else if (availableCount > 0) state = "available";
  else if (lastResult?.state === "failed" || lastResult?.state === "broken") state = lastResult.state;

  const scriptReady = existsSync(c.script);
  const st: UpdateStatus = {
    mode: c.mode,
    state,
    product: PRODUCT,
    track: c.track,
    availableTracks: resolved.availableTracks,
    tracks: places.tracks,
    nightlyAhead: places.nightlyAhead,
    currentDate,
    currentSummary,
    customBranch,
    dirty,
    availableCount,
    changes,
    pendingReleases,
    progress,
    canCheck: hasRemote && !running,
    // an update that would collide stops before changing anything (update.sh exit 3): not offered until it's merged
    canUpdate: hasRemote && scriptReady && !running && !dirty && availableCount > 0 && conflictCount === 0,
    running,
    checkedAt: lastCheckedAt,
    fetchError: lastFetchError,
    lastResult,
    addons,
    conflictCount,
    conflictAgentNote,
  };
  return { status: st, conflict, branch: currentBranch };
}

export type AgentUpdateStatus = {
  mode: UpdateMode;
  track: UpdateTrack;
  state: UpdateState;
  branch: string | null;
  customBranch: boolean;
  dirty: boolean;
  availableCount: number;
  currentDate: string | null;
  pendingReleases: ReleaseEntry[];
  conflict: UpdateConflictReport | null;
  lastResult: { state: UpdateLastResult["state"]; at: string | null; message: string } | null;
};

/** What an agent is handed of the release notes: repository text, so bounded and cleaned (no control or direction
 *  characters, secrets redacted): 10 releases, a title of 120 characters, 12 notes of 160 each. */
export function agentReleases(list: readonly ReleaseEntry[]): ReleaseEntry[] {
  return list.slice(0, 10).map((r) => ({
    id: cleanProse(r.id, 80),
    title: cleanProse(r.title, 120),
    date: r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null,
    notes: (Array.isArray(r.notes) ? r.notes : []).slice(0, 12).map((n) => cleanProse(n, 160)).filter(Boolean),
    ...(r.pending ? { pending: true } : {}),
  }));
}

/** For agents (GET /os/api/agent/updates, the catalog's updates.status): read-only and bounded. Never fetches unless
 *  `fresh`; the conflict report is the one this same look settled on. File names, branch names and commit lines are
 *  repository data in JSON fields (cleaned and bounded), never instructions. No secrets, no host paths. */
export async function agentStatus(fresh = false): Promise<AgentUpdateStatus> {
  const { status: st, conflict, branch: name } = await look(fresh, false);
  const branch = st.mode === "pull" && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(name) ? name : null;
  return {
    mode: st.mode,
    track: st.track,
    state: st.state,
    branch,
    customBranch: st.customBranch,
    dirty: st.dirty,
    availableCount: st.availableCount,
    currentDate: st.currentDate,
    pendingReleases: agentReleases(st.pendingReleases),
    conflict: st.mode === "pull" ? shapeReport(conflict) : null,
    lastResult: st.lastResult ? { state: st.lastResult.state, at: st.lastResult.at, message: cleanProse(st.lastResult.message, 300) } : null,
  };
}

/** Switch between Stable and Nightly release tracks, saved in data/updates.json. */
export async function setTrack(rawTrack: unknown): Promise<{ ok: true; status: UpdateStatus } | { ok: false; code: number; error: string }> {
  if (rawTrack !== "stable" && rawTrack !== "nightly") {
    return { ok: false, code: 400, error: "Choose either Stable or Nightly." };
  }
  const c = cfg();
  if (c.mode !== "pull") {
    return { ok: false, code: 409, error: "Update tracks apply to self-updating installs only." };
  }
  radarGen++;
  saveTrack(rawTrack);
  return { ok: true, status: await status(true, false) };
}

/** Readable release notes history (pending upstream notes first, followed by installed CHANGELOG.md or commit history). */
export async function changelog(): Promise<ChangelogPayload> {
  const st = await status(false, false);
  const c = cfg();
  let installed: ReleaseEntry[] = [];

  for (const candidate of [join(c.dir, "CHANGELOG.md"), join(ROOT, "CHANGELOG.md")]) {
    if (existsSync(candidate)) {
      try {
        installed = parseChangelog(readFileSync(candidate, "utf8"));
        if (installed.length > 0) break;
      } catch {}
    }
  }

  if (installed.length === 0 && c.isGit) {
    const hist = await gitRead(c.dir, ["log", "--no-merges", "--format=%cs\t%s", "-n", "30", "HEAD"]);
    if (hist.ok) installed = groupCommitsByDay(hist.stdout, false);
  }

  const seen = new Set(st.pendingReleases.map((r) => `${r.date ?? ""}|${r.title}`));
  const releases = [
    ...st.pendingReleases,
    ...installed.filter((r) => !seen.has(`${r.date ?? ""}|${r.title}`)),
  ];

  return {
    product: PRODUCT,
    track: st.track,
    currentDate: st.currentDate,
    releases,
  };
}

/** Start update.sh in a detached scope so it survives restarting this OS service. */
export async function start(): Promise<{ started: true; status: UpdateStatus } | { started: false; code: number; error: string }> {
  const c = cfg();
  if (c.mode !== "pull") {
    return { started: false, code: 409, error: "This OS updates automatically when new builds are pushed." };
  }
  if (!existsSync(c.script)) {
    return { started: false, code: 500, error: "The updater script is missing on this machine." };
  }

  const current = await status(false, false);
  if (current.running) {
    return { started: false, code: 409, error: "An update is already running." };
  }
  if (current.dirty) {
    return { started: false, code: 409, error: "Unsaved changes are open in the OS folder. Ask your agent to save or clear them before updating." };
  }
  if (current.conflictCount > 0) {
    return { started: false, code: 409, error: "This update overlaps your custom changes. Ask your agent to merge it first; your OS stays as it is until then." };
  }
  if (changePending(DATA)) {
    return { started: false, code: 409, error: "An add-on change is still being checked or put back. Try the update again in a minute." };
  }
  if (changeLockHeld(c.dir)) {
    return { started: false, code: 409, error: "An add-on change is being made right now. Try the update again in a minute." };
  }

  const resolved = await resolveTrack(c);
  const targetBranch = resolved.branch;
  const branchInfo = await gitRead(c.dir, ["branch", "--show-current"]);
  const currentBranch = branchInfo.ok ? branchInfo.stdout.trim() : targetBranch;
  writeRunningStatus(c.unit, currentBranch || targetBranch);

  const scriptArgs = [c.script, "--dir", c.dir, "--name", c.unit, "--branch", targetBranch, "--remote", c.remote];
  const logDir = statusDir();
  mkdirSync(logDir, { recursive: true });
  const logFile = join(logDir, `${c.unit}-update.log`);

  let launchedWithSystemd = false;
  if (process.platform === "linux" && process.env.BWOS_UPDATES_NO_SYSTEMD !== "1") {
    const probe = await runFile("systemd-run", ["--user", "--version"], { timeoutMs: 3_000, groups: ["desktop"] });
    if (probe.ok) {
      const unitName = `${c.unit}-updater`;
      const res = await runFile(
        "systemd-run",
        [
          "--user",
          `--unit=${unitName}`,
          "--collect",
          "--no-block",
          `--property=StandardOutput=append:${logFile}`,
          `--property=StandardError=append:${logFile}`,
          "--",
          "bash",
          ...scriptArgs,
        ],
        { cwd: c.dir, timeoutMs: 10_000, groups: ["network", "ssh", "desktop", "npm"] },
      );
      if (res.ok) {
        launchedWithSystemd = true;
      }
    }
  }

  if (!launchedWithSystemd) {
    const fd = openSync(logFile, "a");
    try {
      activeChildRunning = true;
      activeStartedAt = Date.now();
      const child = spawn("bash", scriptArgs, {
        cwd: c.dir,
        detached: true,
        stdio: ["ignore", fd, fd],
        env: childEnv({ groups: ["network", "ssh", "desktop", "npm"], extra: GIT_ENV_EXTRA }),
      });
      child.once("exit", () => { activeChildRunning = false; });
      child.once("error", () => { activeChildRunning = false; });
      child.unref();
    } finally {
      closeSync(fd);
    }
  }

  return { started: true, status: await status(false, false) };
}
