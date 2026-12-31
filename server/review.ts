// The overnight review (after Jack Roberts' "dreaming"): once a morning, everything this OS can
// already see that wants the owner's eye, in one short list on Command. Jobs that failed, sign-ins that dropped, asks
// and approvals waiting, skills nobody uses, AI use that jumped, the NAS away, an update that stopped, the agent not
// answering. It only reads what the OS reads anyway (Schedules, Sign-ins, asks, approvals, Hermes' skill files, AI
// usage, the update's status file) and changes nothing: each finding says what's wrong and links to it, and "Ask
// <agent>" opens a Crew chat with a note the owner sends (or doesn't). Hermes keeps running the agents and their jobs.
//   config review.at   "HH:MM" in the owner's time zone (jot.timezone), when the morning's review is made (05:30)
//   data/review.json   the latest review, the last two weeks', and what the owner put away (mode 600)
import { existsSync, mkdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { config, DATA, UNIT } from "./config.ts";
import * as features from "./features.ts";
import { notify } from "./notify.ts";
import * as schedules from "./schedules.ts";
import * as skills from "./skills.ts";
import * as asks from "./asks.ts";
import * as approvals from "./approvals.ts";
import * as signins from "./signins.ts";
import * as aiSpend from "./ai-spend.ts";
import { every } from "./timers.ts";
import { clockOn, dayKey } from "../src/lib/when.ts";
import { AGENT } from "./instance.ts";
import { pullMode, readCachedConflict, readSmallFile } from "./update-conflict.ts";

/** The last update run's state in plain words (never the raw state word in brackets). */
const LAST_UPDATE: Record<string, { title: string; detail: string }> = {
  conflict: { title: "The last update collided with your own changes", detail: "It wasn't installed, and your OS is still on its previous version. Ask your agent to merge it, then update." },
  failed: { title: "The last update didn't finish", detail: "Your OS stayed on its previous version. Settings → Updates says what happened." },
  broken: { title: "The last update left the OS needing a restart", detail: "Its service needed a restart on its machine. Settings → Updates says what happened." },
  running: { title: "An update seems to be stuck", detail: "It started and hasn't finished. Settings → Updates shows where it is." },
};

export type Level = "fix" | "look";
export type Finding = {
  id: string;            // stable across mornings for the same thing (a job, an agent's skills…), so putting one away holds
  area: string;          // jobs | signins | asks | approvals | skills | spend | storage | updates | agent
  level: Level;          // fix: something's broken; look: worth a look
  title: string; detail: string;
  link: string | null;   // inside the OS, where to look
  waitingId?: string;    // the one ask or approval this finding describes, when there was exactly one
  ask: { profile: string; text: string } | null; // "Ask <agent>": the note a new Crew chat starts with (never sent by itself)
};
export type Review = { day: string; at: string; findings: Finding[]; checked: { area: string; ok: boolean; note: string }[] };
type Store = { latest: Review | null; history: Review[]; away: Record<string, { until: number; sig: string }> };

const FILE = join(DATA, "review.json");
const TZ = config.jot.timezone;
const AT = config.review.at;
const DAY = 86_400_000, AWAY_DAYS = 7;
const short = (s: unknown, n = 220) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const sig = (f: Finding) => `${f.level}|${f.title}|${f.detail}`;

function load(): Store {
  try { const s = JSON.parse(readFileSync(FILE, "utf8")); return { latest: s.latest ?? null, history: Array.isArray(s.history) ? s.history : [], away: s.away && typeof s.away === "object" ? s.away : {} }; }
  catch { return { latest: null, history: [], away: {} }; }
}
function save(s: Store) {
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(`${FILE}.tmp`, JSON.stringify(s), { mode: 0o600 });
  renameSync(`${FILE}.tmp`, FILE);
}

/** The note an agent is handed for a finding: what was seen, and to look before changing anything. */
const askText = (f: Pick<Finding, "title" | "detail">) =>
  `From this morning's overnight review: ${f.title}. ${f.detail}\n\nLook into it and tell me what you'd change. Don't change anything yet.`;
const firstAgent = () => config.hermes.profiles[0]?.id ?? null;
const handTo = (profile: string | null, f: Pick<Finding, "title" | "detail">) => (profile && config.hermes.profiles.some((p) => p.id === profile) && features.on("crew") ? { profile, text: askText(f) } : null);

// ── What it looks at ─────────────────────────────────────
type Check = { area: string; run: () => Promise<Finding[]> | Finding[] };

const CHECKS: Check[] = [
  { area: "jobs", run: async () => {
    if (!features.on("schedules")) return [];
    const { items } = await schedules.list({ tz: TZ });
    const out: Finding[] = [];
    for (const j of items.filter((i) => i.state === "active")) {
      const link = `/?crew=schedules&job=${encodeURIComponent(`${j.source}/${j.id}`)}`;
      if (j.health === "failing") {
        const f = { title: `${j.name} failed${j.failureStreak > 1 ? ` ${j.failureStreak} times in a row` : ""}`, detail: short(j.lastError ?? j.deliveryError ?? j.lastStatus ?? "Its last run didn't finish cleanly.") };
        out.push({ id: `job:${j.source}/${j.id}`, area: "jobs", level: "fix", ...f, link, ask: handTo(j.profile ?? firstAgent(), f) });
      } else if (j.late && (j.lateBySec ?? 0) > 2 * 3600) {
        const f = { title: `${j.name} is running late`, detail: `It was due ${Math.round((j.lateBySec ?? 0) / 3600)} hours ago and hasn't started.` };
        out.push({ id: `job-late:${j.source}/${j.id}`, area: "jobs", level: "look", ...f, link, ask: handTo(j.profile ?? firstAgent(), f) });
      }
    }
    return out;
  } },
  { area: "signins", run: () => {
    // the Sign-ins loop's last answer (every 15 minutes), never a check of its own: a check starts the CLIs
    const l = signins.last();
    if (!l) throw new Error("not checked yet since the OS started");
    return l.items.filter((s) => s.state === "down" || s.state === "warn").map((s) => ({
      id: `signin:${s.id}`, area: "signins", level: s.state === "down" ? "fix" as const : "look" as const,
      title: s.state === "down" ? `${s.name} is signed out` : `${s.name} needs a look`, detail: short(s.detail || s.powers),
      link: "/?view=settings&section=signins", ask: null,
    }));
  } },
  { area: "asks", run: () => {
    if (!features.on("crew")) return [];
    const old = asks.list().waiting.filter((a) => Date.now() - Date.parse(a.created) > DAY);
    return old.length ? [{ id: "asks:waiting", area: "asks", level: "look", title: `${old.length} ask${old.length > 1 ? "s" : ""} waiting on you for over a day`,
      detail: short(old.slice(0, 3).map((a) => `${a.agent}: ${a.title}`).join("; ")), link: "/?view=command", ask: null,
      ...(old.length === 1 ? { waitingId: old[0].id } : {}) }] : [];
  } },
  { area: "approvals", run: () => {
    if (!features.on("approvals")) return [];
    const { pending, status } = approvals.list(), waiting = pending.length;
    return waiting ? [{ id: "approvals:waiting", area: "approvals", level: "look", title: `${waiting} approval${waiting > 1 ? "s" : ""} waiting`, detail: "An agent is waiting on your OK before it goes on.", link: "/?crew=approvals", ask: null,
      ...(waiting === 1 && (status.state === "on" || approvals.fromChat(pending[0])) ? { waitingId: pending[0].id } : {}) }] : [];
  } },
  { area: "skills", run: () => {
    if (!features.on("crew")) return [];
    const out: Finding[] = [];
    for (const a of skills.all()) {
      const unused = a.skills.filter((s) => skills.isUnused(s));
      if (unused.length >= 5) {
        const f = { title: `${a.name} has ${unused.length} skills nobody has used in ${skills.UNUSED_DAYS} days`, detail: `Of ${a.total}. The longest unused: ${unused.slice(-4).map((s) => s.name).join(", ")}.` };
        out.push({ id: `skills:${a.profile}`, area: "skills", level: "look", ...f, link: `/?crew=skills&profile=${encodeURIComponent(a.profile)}`,
          ask: handTo(a.profile, { title: f.title, detail: `${f.detail} Which would you archive, and which are worth keeping? Archive nothing yet.` }) });
      }
      const ran = Date.parse(a.curator?.lastRunAt ?? "");
      if (a.curator && !a.curator.paused && Number.isFinite(ran) && Date.now() - ran > 14 * DAY) {
        const f = { title: `${a.name}'s skill curator hasn't run in ${Math.floor((Date.now() - ran) / DAY)} days`, detail: "Hermes' curator reviews the agent's own skills, marks stale ones and archives what's obsolete." };
        out.push({ id: `curator:${a.profile}`, area: "skills", level: "look", ...f, link: `/?crew=skills&profile=${encodeURIComponent(a.profile)}`, ask: handTo(a.profile, f) });
      }
    }
    return out;
  } },
  { area: "spend", run: () => {
    if (!features.on("usage")) return [];
    const days = aiSpend.daily();
    if (days.length < 14) return [];
    const sum = (ds: any[]) => ds.reduce((t, d) => t + Object.values(d.lanes ?? {}).reduce((a: number, l: any) => a + (Number(l?.low) || 0), 0), 0);
    const last = sum(days.slice(-7)), before = sum(days.slice(-14, -7));
    if (last < 5 || before <= 0 || last < before * 1.5) return [];
    // the model that grew the most
    const byModel = (ds: any[]) => ds.reduce((m: Record<string, number>, d) => { for (const [k, v] of Object.entries(d.models ?? {})) m[k] = (m[k] ?? 0) + (Number((v as any)?.low) || 0); return m; }, {});
    const now = byModel(days.slice(-7)), then = byModel(days.slice(-14, -7));
    const top = Object.keys(now).sort((a, b) => (now[b] - (then[b] ?? 0)) - (now[a] - (then[a] ?? 0)))[0];
    const f = { title: `AI use is up ${Math.round((last / before - 1) * 100)}% this week`, detail: `About $${last.toFixed(0)} at API prices, against $${before.toFixed(0)} the week before${top ? `; most of the rise is ${top}` : ""}.` };
    return [{ id: "spend:week", area: "spend", level: "look", ...f, link: "/?crew=usage", ask: handTo(firstAgent(), f) }];
  } },
  { area: "storage", run: () => {
    const out: Finding[] = [];
    if (config.library.root && !existsSync(config.library.root)) out.push({ id: "storage:library", area: "storage", level: "fix", title: "The Library folder isn't there", detail: "Its NAS share may not be mounted: nothing saves to the Library until it's back.", link: "/?view=library", ask: null });
    try {
      const st = statfsSync(DATA), free = st.bavail * st.bsize, all = st.blocks * st.bsize;
      if (all > 0 && (free / all < 0.08 || free < 3 * 1024 ** 3)) out.push({ id: "storage:disk", area: "storage", level: free / all < 0.03 ? "fix" : "look", title: "This machine's disk is nearly full", detail: `${(free / 1024 ** 3).toFixed(1)} GB free of ${(all / 1024 ** 3).toFixed(0)} GB.`, link: null, ask: handTo(firstAgent(), { title: "This machine's disk is nearly full", detail: `${(free / 1024 ** 3).toFixed(1)} GB free.` }) });
    } catch {}
    return out;
  } },
  { area: "updates", run: async () => {
    // the Update Conflict Radar first: a pending core update that collides with this install's own branch, found before
    // anyone pressed Update now. A fresh look (no fetch, read-only) when this install updates itself: what it says now
    // is the answer, so a conflict merged by hand since an older update run never comes back from that run's file.
    let live: { state: string; conflictCount?: number } | null = null;
    if (pullMode()) live = await import("./updates.ts").then((u) => u.status(false, false)).catch(() => null);
    const conflict = readCachedConflict();
    if (conflict && (!live || live.state === "conflict")) {
      const n = conflict.fileCount, named = conflict.files.length > 0;
      const f = {
        title: named ? `An OS update overlaps ${n} of your custom file${n === 1 ? "" : "s"}` : "An OS update collides with your custom changes",
        detail: "It can't be installed until it's merged with your own changes. Your OS keeps running as it is; ask your agent to merge it, then update.",
      };
      // the draft for the agent: fixed words and a count; the file names are repo data, for updates.status to hand over
      return [{ id: "updates:conflict", area: "updates", level: "fix", ...f, link: "/?view=settings&section=updates",
        ask: handTo(firstAgent(), { title: f.title, detail: "Call updates.status (GET /os/api/agent/updates, MCP bwos_updates_status) for the merge brief: the files, what the core and this branch each changed, and the steps. Say how you'd merge it before changing anything." }) }];
    }
    // a self-updating install's look already said how the update stands: nothing waiting on it, nothing to say here
    if (live && live.state !== "conflict" && live.state !== "failed" && live.state !== "broken") return [];
    // a follower's last update (deploy/template/update.sh), or on the OS the core deploys from, the deploy's own
    for (const f of [`${UNIT}-update.status`, `${UNIT}-deploy.status`]) {
      const file = join(process.env.BWOS_STATUS_DIR || join(homedir(), ".cache"), f);
      const text = readSmallFile(file);
      if (text == null) continue;
      const kv = Object.fromEntries(text.split("\n").map((l) => l.split("=")).filter((p) => p.length >= 2).map(([k, ...v]) => [k, v.join("=")]));
      if (!kv.state || kv.state === "ok" || kv.state === "waiting") return [];
      // plain words: the run's own detail line names commits, branches and files (repo text), so it stays in its log
      const said = LAST_UPDATE[kv.state] ?? LAST_UPDATE.failed;
      return [{ id: "updates:last", area: "updates", level: "fix", title: said.title, detail: said.detail, link: "/?view=settings&section=updates", ask: null }];
    }
    return [];
  } },
  { area: "agent", run: async () => {
    if (!config.hermes.api || !config.hermes.profiles.length || !features.on("crew")) return [];
    try {
      const r = await fetch(`${config.hermes.api.replace(/\/+$/, "")}/health`, { signal: AbortSignal.timeout(5000) });
      if (r.ok) return [];
    } catch {}
    return [{ id: "agent:api", area: "agent", level: "fix", title: `${AGENT.charAt(0).toUpperCase() + AGENT.slice(1)} isn't answering`, detail: "Hermes' API didn't answer this morning, so Crew can't reach the agent. Its gateway may need a restart.", link: "/?crew=schedules", ask: null }];
  } },
];

/** Make this morning's review now (the loop does it at review.at; Run now in Command too). */
export async function run(now = Date.now()): Promise<Review> {
  const findings: Finding[] = [], checked: Review["checked"] = [];
  for (const c of CHECKS) {
    try { const got = await c.run(); findings.push(...got); checked.push({ area: c.area, ok: true, note: got.length ? `${got.length}` : "clear" }); }
    catch (e: any) { checked.push({ area: c.area, ok: false, note: short(e?.message ?? e, 120) }); }
  }
  findings.sort((a, b) => (a.level === b.level ? 0 : a.level === "fix" ? -1 : 1));
  const review: Review = { day: dayKey(now, TZ), at: new Date(now).toISOString(), findings: findings.slice(0, 40), checked };
  const s = load();
  s.history = [review, ...s.history.filter((r) => r.day !== review.day)].slice(0, 14);
  s.latest = review;
  for (const [id, a] of Object.entries(s.away)) if (a.until < now) delete s.away[id];
  save(s);
  return review;
}

/** What Command shows: the latest review without what the owner put away (until it changes or a week goes by). */
export function get(now = Date.now()) {
  const s = load();
  const r = s.latest;
  const conflictLive = pullMode() ? !!readCachedConflict() : true;
  const shown = r ? r.findings.filter((f) => {
    if (f.id === "updates:conflict" && !conflictLive) return false;
    const a = s.away[f.id];
    return !(a && a.until > now && a.sig === sig(f));
  }) : [];
  return { review: r ? { ...r, findings: shown } : null, away: r ? r.findings.length - shown.length : 0, at: AT, timezone: TZ };
}

/** Put a finding away for a week (it comes back sooner if what it says changes). */
export function away(id: unknown) {
  const s = load();
  const f = s.latest?.findings.find((x) => x.id === id);
  if (!f) return null;
  s.away[f.id] = { until: Date.now() + AWAY_DAYS * DAY, sig: sig(f) };
  save(s);
  return get();
}

/** For agents (read-only): the latest review, so a morning brief can fold it in. */
export const forAgents = () => { const r = get().review; return r ? { day: r.day, at: r.at, findings: r.findings.map(({ ask: _a, waitingId: _id, ...f }) => f) } : { day: null, at: null, findings: [] }; };

// Once a morning: at review.at in the owner's time zone, if today's isn't made yet (missed while the OS was down: made
// on the next pass). Then one notification when there's something to see.
every("overnight-review", "Overnight review", 5 * 60_000, async () => {
  const now = Date.now(), today = dayKey(now, TZ);
  if (load().latest?.day === today) return "made this morning";
  if (now < clockOn(today, AT, TZ).getTime()) return `next at ${AT}`;
  const r = await run(now);
  const fix = r.findings.filter((f) => f.level === "fix").length, look = r.findings.length - fix;
  if (r.findings.length) notify({ category: "system", title: `Overnight Review: ${fix ? `${fix} to fix` : ""}${fix && look ? ", " : ""}${look ? `${look} to look at` : ""}`, body: r.findings.slice(0, 2).map((f) => f.title).join(" · "), url: "/?view=command", urgency: fix ? "normal" : "low", key: `review-${r.day}`, windowMs: DAY });
  return `${r.findings.length} found`;
}, { first: 60_000, what: "Makes the morning's overnight review on Command (read-only checks)", on: () => features.on("review") });
