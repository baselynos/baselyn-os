// Agent health (GET /os/api/agent/health, the catalog's `health`): one quick, read-only look at how this OS is doing,
// for an agent deciding whether something is wrong before it digs in. It reads what the server already keeps: the
// feature switches, the public share address against allowedHosts, connected projects' last known state (never their
// keys), the phone line, Crew → Schedules, the server's own loops (server/timers.ts) and the update checker.
//   • Never a secret, PII or raw host path: no tokens, keys, passwords, env values, emails or free-form error text.
//     Failing jobs report only a fixed failure category (`timeout` | `auth` | `network` | `config` | `failed`); raw
//     diagnostics stay in the owner's own Schedules view.
//   • Fast & bounded: the health summary is cached briefly (5 s, keyed on feature flags) with one shared in-flight
//     refresh so repeated calls can't stampede schedules or the phone line. Git commit/branch falls back to the managed
//     deploy status file (~/.cache/<UNIT>-deploy.status) when `.git` isn't present.
//   • A switched-off area is reported as off, exposes no state, and loads none of its code.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { childEnv } from "./child-env.ts";
import { config, ROOT, UNIT } from "./config.ts";
import * as shareAddresses from "./share-addresses.ts";
import type { AddressState } from "../src/lib/share-addresses.ts";
import * as connected from "./connected-projects.ts";
import * as features from "./features.ts";
import { OWNER, PRODUCT } from "./instance.ts";
import * as online from "./online.ts";
import * as schedules from "./schedules.ts";
import * as timers from "./timers.ts";
import { CONFLICT_LIMITS, readCachedConflict } from "./update-conflict.ts";

const FAILING_MAX = 20;
const SLOW_MS = 2_500;
const HEALTH_TTL_MS = 5_000;
const UPDATES_TTL_MS = 5 * 60_000;
const CHECKOUT_RETRY_MS = 30_000;

export type FailureCategory = "timeout" | "auth" | "network" | "config" | "failed";

export type AgentHealth = {
  ok: boolean;
  status: "ok" | "degraded";
  product: string;
  owner: string;
  checkedAt: string;
  runtime: { commit: string | null; branch: string | null; uptimeSec: number; node: string };
  features: { on: number; off: number; absent: number };
  sharing: {
    enabled: boolean;
    /** The default web address for sharing (the first one), and whether the OS answers share links on it. */
    shareBaseUrl: string | null;
    shareBaseAllowed: boolean | null;
    /** Every web address for sharing (Settings → Web addresses for sharing): whether the OS answers on it for sharing
     *  only or for everything (its name is also in allowedHosts), and how its last check went. Read-only for agents. */
    addresses: { url: string; label: string; default: boolean; answers: "sharing-only" | "everything"; check: AddressState; checkedAt: string | null }[];
    connected: { total: number; ok: number; offline: number; revoked: number };
  };
  phones: { enabled: boolean; connected: boolean | null; pairedCount: number | null };
  /** What goes through baselynos.app right now, why, and what the site is and isn't sent (docs/ONLINE.md). */
  online: online.OnlineReport;
  schedules: {
    enabled: boolean;
    checked: boolean;
    total: number;
    failingCount: number;
    failing: { id: string; source: string; category: FailureCategory; lastRunAt: string | null }[];
  };
  timers: { total: number; failingCount: number; failing: { id: string; name: string; category: FailureCategory }[] };
  updates: { mode: string; channel: string; state: string; available: boolean; availableCount: number; lastCheckedAt: string | null; conflictCount: number; conflictFiles: string[] } | null;
  issues: string[];
};

/** Classify raw error text into a fixed safe category without ever echoing credentials, PII or host paths. */
export function classifyError(text: unknown): FailureCategory {
  if (typeof text !== "string" || !text.trim()) return "failed";
  const s = text.toLowerCase();
  if (/timed?\s*out|etimedout|deadline|abort/.test(s)) return "timeout";
  if (/unauthori[sz]ed|forbidden|invalid.*(key|token|auth|cred)|401\b|403\b|auth/.test(s)) return "auth";
  if (/econnrefused|enotfound|econnreset|ehostunreach|network|fetch failed|socket|dns/.test(s)) return "network";
  if (/config|enoent|missing.*(env|key|setting)|invalid.*url|allowedhosts/.test(s)) return "config";
  return "failed";
}

/** Replace external schedule IDs with a deterministic opaque hash so no credential/PII in a job ID can ever leak. */
function safeJobId(source: string, rawId: string): string {
  const cleanSrc = /^[a-z0-9_-]{1,24}$/i.test(source) ? source.toLowerCase() : "job";
  const digest = createHash("sha256").update(`${cleanSrc}\0${rawId}`).digest("hex").slice(0, 12);
  return `${cleanSrc}/${digest}`;
}

/** A promise's value, or `fallback` once `ms` pass (the slow read keeps going and fills its own cache). */
function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    timer.unref();
    work.then((value) => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(fallback); });
  });
}

// ── The running checkout: git first, then managed deploy status ──
const COMMIT_RE = /^[0-9a-f]{7,64}$/;
const BRANCH_RE = /^[\w./-]{1,120}$/;

const git = (args: string[]) => new Promise<string | null>((resolve) => {
  execFile("git", ["--no-optional-locks", ...args], { cwd: ROOT, timeout: 3_000, windowsHide: true, env: childEnv({ extra: { GIT_TERMINAL_PROMPT: "0" } }) }, (error, stdout) => {
    const out = String(stdout ?? "").trim();
    resolve(error || !out ? null : out);
  });
});

function readDeployStatus(): { commit: string | null; branch: string | null } {
  try {
    const statusDir = process.env.BWOS_UPDATE_STATUS_DIR || join(homedir(), ".cache");
    const raw = readFileSync(join(statusDir, `${UNIT}-deploy.status`), "utf8");
    const kv: Record<string, string> = {};
    for (const line of raw.split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    const commit = kv.head && COMMIT_RE.test(kv.head) ? kv.head : kv.core && COMMIT_RE.test(kv.core) ? kv.core : null;
    const branch = kv.branch && kv.branch !== "HEAD" && BRANCH_RE.test(kv.branch) ? kv.branch : null;
    return { commit, branch };
  } catch {
    return { commit: null, branch: null };
  }
}

let gitCheckout: { commit: string; branch: string | null } | null = null;
let checkoutSeen: { at: number; value: { commit: string | null; branch: string | null } } | null = null;
let checkoutLook: Promise<{ commit: string | null; branch: string | null }> | null = null;
function readCheckout(): Promise<{ commit: string | null; branch: string | null }> {
  // Only a real git checkout commit is immutable for the life of the process; managed deploy status files can be
  // written right after restart, so re-read them after CHECKOUT_RETRY_MS (30 s).
  if (gitCheckout) return Promise.resolve(gitCheckout);
  if (checkoutSeen && Date.now() - checkoutSeen.at < CHECKOUT_RETRY_MS) return Promise.resolve(checkoutSeen.value);
  checkoutLook ??= Promise.all([git(["rev-parse", "HEAD"]), git(["rev-parse", "--abbrev-ref", "HEAD"])])
    .then(([gitCommit, gitBranch]) => {
      const commit = gitCommit && COMMIT_RE.test(gitCommit) ? gitCommit : null;
      const branch = gitBranch && gitBranch !== "HEAD" && BRANCH_RE.test(gitBranch) ? gitBranch : null;
      if (commit) {
        gitCheckout = { commit, branch };
        return gitCheckout;
      }
      const deployed = readDeployStatus();
      return { commit: deployed.commit, branch: branch ?? deployed.branch };
    })
    .then((value) => { checkoutSeen = { at: Date.now(), value }; return value; })
    .finally(() => { checkoutLook = null; });
  return checkoutLook;
}

// ── Each part ───────────────────────────────────────────────
function featureCounts() {
  const st = features.state();
  const absent = new Set(st.absent);
  let on = 0, off = 0, gone = 0;
  for (const f of st.registry) {
    if (absent.has(f.id)) gone++;
    else if (st.features[f.id]) on++;
    else off++;
  }
  return { on, off, absent: gone };
}

function sharing(): AgentHealth["sharing"] {
  if (!features.on("projects")) {
    return { enabled: false, shareBaseUrl: null, shareBaseAllowed: null, addresses: [], connected: { total: 0, ok: 0, offline: 0, revoked: 0 } };
  }
  // every listed name is answered for sharing (server/index.ts: allowedHosts, or a sharing-only name)
  const addresses = shareAddresses.list().addresses.map((a) => ({
    url: a.origin, label: a.label, default: a.default, answers: a.onlySharing ? "sharing-only" as const : "everything" as const, check: a.status.state, checkedAt: a.status.at,
  }));
  const base = addresses[0]?.url ?? null;
  const allowed: boolean | null = base ? true : null;
  const counts = { total: 0, ok: 0, offline: 0, revoked: 0 };
  try {
    // the keyless view: state only, the key is never read into this answer
    for (const c of connected.listConnections()) {
      counts.total++;
      if (c.state === "ok") counts.ok++;
      else if (c.state === "offline") counts.offline++;
      else if (c.state === "revoked") counts.revoked++;
    }
  } catch { /* an unreadable store counts as none; Projects → Connected says why */ }
  return { enabled: true, shareBaseUrl: base, shareBaseAllowed: allowed, addresses, connected: counts };
}

let phonesLook: Promise<AgentHealth["phones"]> | null = null;
async function phones(): Promise<AgentHealth["phones"]> {
  if (!features.on("appLine")) return { enabled: false, connected: null, pairedCount: null };
  phonesLook ??= (async (): Promise<AgentHealth["phones"]> => {
    const { currentPhoneLine } = await import("./phone-line.ts");
    const line = await currentPhoneLine();
    if (!line) return { enabled: true, connected: false, pairedCount: null };
    const snap = await line.line.phones.snapshot();
    return { enabled: true, connected: snap.connected === true, pairedCount: Array.isArray(snap.devices) ? snap.devices.length : null };
  })().catch(() => ({ enabled: true, connected: null, pairedCount: null })).finally(() => { phonesLook = null; });
  return within(phonesLook, SLOW_MS, { enabled: true, connected: null, pairedCount: null });
}

let schedulesLook: Promise<Awaited<ReturnType<typeof schedules.list>> | null> | null = null;
async function scheduleHealth(): Promise<AgentHealth["schedules"]> {
  if (!features.on("schedules")) return { enabled: false, checked: false, total: 0, failingCount: 0, failing: [] };
  schedulesLook ??= schedules.list().catch(() => null).finally(() => { schedulesLook = null; });
  const res = await within(schedulesLook, SLOW_MS, null);
  if (!res || res.error) return { enabled: true, checked: false, total: 0, failingCount: 0, failing: [] };
  // the server's own loops are under `timers`; here, the crew's cron jobs and the host's timers
  const items = res.items.filter((i) => i.source !== "os");
  const failing = items.filter((i) => i.state === "active" && i.health === "failing");
  return {
    enabled: true, checked: true, total: items.length, failingCount: failing.length,
    failing: failing.slice(0, FAILING_MAX).map((i) => ({
      id: safeJobId(i.source, i.id),
      source: i.source,
      category: classifyError(i.lastError ?? i.deliveryError ?? i.lastStatus),
      lastRunAt: i.lastRunAt,
    })),
  };
}

function timerHealth(): AgentHealth["timers"] {
  const loops = timers.list();
  const failing = loops.filter((l) => l.status === "error");
  return {
    total: loops.length, failingCount: failing.length,
    failing: failing.slice(0, FAILING_MAX).map((l) => ({ id: l.id, name: l.name, category: classifyError(l.error) })),
  };
}

let updatesSeen: { at: number; value: AgentHealth["updates"] } | null = null;
let updatesLook: Promise<AgentHealth["updates"]> | null = null;
async function updateHealth(): Promise<AgentHealth["updates"]> {
  if (updatesSeen && Date.now() - updatesSeen.at < UPDATES_TTL_MS) return updatesSeen.value;
  updatesLook ??= import("./updates.ts")
    .then((u) => u.status(false, false)) // never fetches: what this checkout already knows
    .then((s) => ({
      mode: s.mode, channel: s.track, state: s.state, available: s.availableCount > 0 || s.state === "available", availableCount: s.availableCount, lastCheckedAt: s.checkedAt,
      // the Update Conflict Radar (server/update-conflict.ts): repo-relative paths only, at most 15
      conflictCount: s.conflictCount ?? 0,
      conflictFiles: (s.conflictCount ? readCachedConflict()?.files ?? [] : []).slice(0, CONFLICT_LIMITS.health).map((f) => f.path),
    }))
    .catch(() => null)
    .then((value) => { updatesSeen = { at: Date.now(), value }; return value; })
    .finally(() => { updatesLook = null; });
  return within(updatesLook, SLOW_MS, updatesSeen?.value ?? null);
}

/** The update look is kept 5 minutes; the conflict file is read fresh every time (no git), so a conflict an agent just
 *  merged, or one just found by Settings → Updates, shows at once. */
function liveConflict(u: AgentHealth["updates"]): AgentHealth["updates"] {
  if (!u) return u;
  const live = readCachedConflict();
  const conflictCount = live?.fileCount ?? 0;
  const conflictFiles = (live?.files ?? []).slice(0, CONFLICT_LIMITS.health).map((f) => f.path);
  // the cached look saw a conflict the file no longer has: it was merged (or the update moved on)
  const state = u.state === "conflict" && u.conflictCount > 0 && !live ? (u.availableCount > 0 ? "available" : "up_to_date") : u.state;
  return { ...u, state, conflictCount, conflictFiles };
}

// ── Shared short cache & in-flight deduplication ────────────
function featureKey(): string {
  const st = features.state();
  return Object.entries(st.features).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}:${v ? 1 : 0}`).join(",");
}

let healthSeen: { key: string; at: number; value: AgentHealth } | null = null;
let healthLook: { key: string; promise: Promise<AgentHealth> } | null = null;

async function build(): Promise<AgentHealth> {
  const [run, rawPhone, rawSched, cachedUpdates] = await Promise.all([within(readCheckout(), SLOW_MS, { commit: null, branch: null }), phones(), scheduleHealth(), updateHealth()]);
  const updates = liveConflict(cachedUpdates);
  // Re-gate every area against live feature switches AFTER awaits so a mid-flight toggle off never leaks state.
  const phone: AgentHealth["phones"] = features.on("appLine") ? rawPhone : { enabled: false, connected: null, pairedCount: null };
  const sched: AgentHealth["schedules"] = features.on("schedules") ? rawSched : { enabled: false, checked: false, total: 0, failingCount: 0, failing: [] };
  const share = sharing();
  const loops = timerHealth();

  // what makes it degraded: something is broken now, not merely off or unknown
  const issues: string[] = [];
  let degraded = false;
  for (const a of share.addresses) {
    const host = URL.parse(a.url)?.host ?? "a web address for sharing";
    // a name also in allowedHosts is answered for everything by the OS: there the edge server is the only guard
    const guard = a.answers === "everything"
      ? `${host} is also one of the OS's own names, so the OS answers everything on it and the edge server is the only guard.`
      : "The OS answers only sharing on it.";
    if (a.check === "exposed") {
      degraded = true;
      issues.push(`The edge server in front of ${host} lets more than share links and the project bridge through. ${guard} The edge needs fixing (Settings → Web addresses for sharing); new links and connect codes don't use it until it passes a check.`);
    } else if (a.check === "unconfirmed") {
      issues.push(`The last check of ${host} couldn't confirm that only sharing gets through. ${guard} New links and connect codes don't use it until it passes a check (Settings → Web addresses for sharing).`);
    } else if (a.check === "unreachable") issues.push(`${host} didn't reach this OS when it was last checked, so new links and connect codes don't use it (Settings → Web addresses for sharing).`);
  }
  if (sched.failingCount) {
    degraded = true;
    issues.push(`${sched.failingCount} scheduled job${sched.failingCount === 1 ? " is" : "s are"} failing (open Crew → Schedules for details).`);
  }
  if (loops.failingCount) {
    degraded = true;
    issues.push(`${loops.failingCount} of the server's own background job${loops.failingCount === 1 ? "" : "s"} failed on its last pass: ${loops.failing.slice(0, 5).map((f) => f.name).join(", ")}.`);
  }
  if (updates && (updates.conflictCount > 0 || updates.state === "conflict")) {
    degraded = true;
    // fixed words and a count: the file names are repo data, in updates.conflictFiles (and updates.status) only
    const n = updates.conflictCount, named = updates.conflictFiles.length;
    issues.push(n && named
      ? `A pending core OS update overlaps ${n} of this install's own file${n === 1 ? "" : "s"}, so it can't be installed until it's merged. Call updates.status for the merge brief before editing or merging.`
      : "A core OS update collides with this install's own changes and can't be installed until it's merged. Call updates.status for the merge brief before editing or merging.");
  }
  if (phone.enabled && phone.connected === false) {
    degraded = true;
    issues.push("Phones is switched on but the phone line isn't connected, so phones can't reach this OS right now.");
  }
  // worth knowing, not broken here: the other OS is off, or its owner ended the key
  if (share.enabled && share.connected.offline) issues.push(`${share.connected.offline} connected project${share.connected.offline === 1 ? "" : "s"} can't be reached right now.`);
  if (share.enabled && share.connected.revoked) issues.push(`${share.connected.revoked} connected project${share.connected.revoked === 1 ? " has" : "s have"} had access ended by the other OS's owner.`);
  if (sched.enabled && !sched.checked) issues.push("Schedules couldn't be read cleanly in time; they weren't checked this time.");

  return {
    ok: !degraded,
    status: degraded ? "degraded" : "ok",
    product: PRODUCT,
    owner: OWNER,
    checkedAt: new Date().toISOString(),
    runtime: { commit: run.commit, branch: run.branch, uptimeSec: Math.round(process.uptime()), node: process.version },
    features: featureCounts(),
    sharing: share,
    phones: phone,
    online: online.report(),
    schedules: sched,
    timers: loops,
    updates,
    issues,
  };
}

export function collect(): Promise<AgentHealth> {
  const liveC = readCachedConflict();
  const key = `${featureKey()}|c:${liveC ? `${liveC.headCommit}:${liveC.fileCount}` : ""}`;
  if (healthSeen && healthSeen.key === key && Date.now() - healthSeen.at < HEALTH_TTL_MS) {
    return Promise.resolve(healthSeen.value);
  }
  if (healthLook && healthLook.key === key) return healthLook.promise;
  const promise = build().then((value) => {
    // Only cache when feature switches stayed unchanged across the async build.
    if (featureKey() === key) healthSeen = { key, at: Date.now(), value };
    return value;
  }).finally(() => {
    if (healthLook?.promise === promise) healthLook = null;
  });
  healthLook = { key, promise };
  return promise;
}
