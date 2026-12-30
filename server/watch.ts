// What the OS watches by itself and raises through notify() (server/notify.ts). Read-only, like Crew → Schedules.
//   crons    every run Schedules can see (Hermes cron jobs, systemd timers, the OS's own loops), once a minute: a new run
//            that failed raises one (category crons), or every run for jobs the owner opted into. Only a summary goes out:
//            job, agent, status and the first line of an already-redacted error, never the run's output. The last run
//            seen per job is kept in the notify database, so a failure while the OS was restarting still gets raised.
//   stalled  several jobs late and nothing has started for a while (the ticker can loop with a fresh heartbeat and fire
//            nothing: that was a 31-minute gap one night) → category system, once, and "running again" when it recovers.
//   gateway  the Hermes API server (it runs inside hermes-gateway) not answering /health for 3 checks in a row → system.
// Only on the host that reads Hermes locally (the VM, or tests with BWOS_HERMES_HOME): a Mac dev copy would otherwise
// ssh to the VM every minute just to raise alerts nobody asked it for. A test without a fake Hermes home watches nothing.
import { config } from "./config.ts";
import * as schedules from "./schedules.ts";
import { every } from "./timers.ts";
import * as features from "./features.ts";
import { cronPrefs, getSetting, notify, setSetting, type CronPrefs } from "./notify.ts";

const LOCAL = process.env.NODE_ENV === "test" ? !!process.env.BWOS_HERMES_HOME : config.mira.exec === "local" || !!process.env.BWOS_HERMES_HOME;
const MIN = 60_000, BACKLOG = 6 * 3_600_000; // a job never seen before: only a run in the last 6 h is news
const SEEN = "crons.seen";
type Item = Awaited<ReturnType<typeof schedules.list>>["items"][number];
const t = (v: string | null) => (v ? Date.parse(v) : NaN);
const first = (s: string | null, cap: number) => { const l = (s ?? "").split("\n").map((x) => x.trim()).find(Boolean) ?? ""; return l.length > cap ? `${l.slice(0, cap - 1)}…` : l; };
const link = (k: string) => `/?crew=schedules&job=${encodeURIComponent(k)}`;

function raise(i: Item, k: string, prefs: CronPrefs) {
  const mode = prefs.jobs[k] ?? prefs.runs;
  if (mode === "off") return false;
  if (i.health === "failing") {
    const why = i.lastStatus === "delivery_failed" ? `ran, but the delivery failed${i.deliveryError ? `: ${first(i.deliveryError, 120)}` : ""}` : first(i.lastError, 140) || i.lastStatus || "failed";
    notify({
      category: "crons", urgency: "normal", title: `${i.name} failed${i.failureStreak > 1 ? ` (${i.failureStreak} in a row)` : ""}`,
      body: `${i.agent} · ${why}`, url: link(k), key: `cron:fail:${k}`, windowMs: 3 * 3_600_000, // one failing every 2 min: once per 3 h
    });
    return true;
  }
  if (mode !== "every") return false;
  notify({
    category: "crons", urgency: "low", title: `${i.name} ran`, url: link(k), key: `cron:run:${k}:${i.lastRunAt}`,
    body: `${i.agent} · ${i.lastStatus === "silent" ? "nothing to report" : "finished OK"}`,
  });
  return true;
}

let stalled = false;
function stallCheck(items: Item[], heartbeat: number | null, now: number, { stall }: CronPrefs) {
  const active = items.filter((i) => i.source === "hermes" && i.state === "active");
  const late = active.filter((i) => i.late);
  const started = Math.max(...active.flatMap((i) => [t(i.lastRunAt), t(i.runningSince)]).filter(Number.isFinite), 0);
  const quiet = Math.round((now - started) / MIN);
  const stuck = late.length >= stall.jobs && started > 0 && quiet >= stall.minutes;
  if (stuck && !stalled) {
    const hb = heartbeat && now - heartbeat < 5 * MIN ? " The ticker's heartbeat is fresh, so it's looping without firing." : heartbeat ? ` The ticker's heartbeat is ${Math.round((now - heartbeat) / MIN)} min old.` : "";
    notify({
      category: "system", title: "Cron looks stalled", url: "/?crew=schedules", key: "system:cron-stalled", windowMs: 2 * 3_600_000,
      body: `${late.length} jobs are late and nothing has started for ${quiet} min.${hb}`,
    });
  } else if (!stuck && stalled) notify({ category: "system", urgency: "low", title: "Cron is running again", body: "Jobs are starting on time again.", url: "/?crew=schedules", key: "system:cron-ok" });
  stalled = stuck;
  return stuck ? `${late.length} late, nothing started for ${quiet} min` : "";
}

// (neither watcher runs while its area is switched off: Schedules for cron alerts, Crew for the gateway check)
if (LOCAL) every("notify-crons", "Cron alerts", config.notify.cronMs, async () => {
  const d = await schedules.list({ fresh: true });
  if (!d.items.some((i) => i.source === "hermes") && d.error) return { note: `can't read the cron stores: ${d.error}`, warn: true };
  const now = Date.now(), prefs = cronPrefs(), prev = getSetting<Record<string, string>>(SEEN), seen: Record<string, string> = {};
  let raised = 0;
  for (const i of d.items) {
    if (!i.lastRunAt) continue;
    const k = `${i.source}/${i.id}`;
    seen[k] = i.lastRunAt;
    if (!prev) continue; // the very first pass only learns where every job is
    const was = prev[k];
    if (was ? t(i.lastRunAt) <= t(was) : t(i.lastRunAt) < now - BACKLOG) continue;
    if (raise(i, k, prefs)) raised++;
  }
  // a job missing from this pass (its jobs.json caught mid-write, a store that didn't answer) keeps its last run, so it
  // isn't news again when it's back; the memory is capped, so removed jobs don't pile up forever
  const room = Math.max(0, 2000 - Object.keys(seen).length);
  const kept = room ? Object.entries(prev ?? {}).filter(([k]) => !(k in seen)).slice(-room) : [];
  setSetting(SEEN, { ...Object.fromEntries(kept), ...seen });
  const heartbeat = t(d.sources.find((s) => s.id === "hermes")?.stores?.find((s) => s.store === "default")?.heartbeatAt ?? null);
  const stuck = stallCheck(d.items, Number.isFinite(heartbeat) ? heartbeat : null, now, prefs);
  return stuck ? { note: `stalled: ${stuck}`, warn: true } : prev ? `${raised} raised` : `learned ${Object.keys(seen).length} jobs`;
}, { first: Math.min(config.notify.cronMs, 10_000), what: "Raises a notification when a cron run fails (or every run you opt into), and when the ticker stalls", on: () => features.on("schedules") && features.on("notifications") });

// ── the Hermes gateway ───────────────────────────────────
// Any HTTP answer is up (401 included); no answer in 8 s is a miss. Down after 3 misses in a row, once, then "back".
let misses = 0, alerted = false, downSince = 0;
if (LOCAL && config.hermes.api) every("notify-gateway", "Hermes gateway check", config.notify.gatewayMs, async () => {
  const up = await fetch(`${config.hermes.api}/health`, { signal: AbortSignal.timeout(8000) }).then((r) => { void r.body?.cancel().catch(() => {}); return true; }, () => false);
  if (up) {
    if (alerted) notify({ category: "system", urgency: "low", title: "Hermes gateway is answering again", body: `It was out for about ${Math.max(1, Math.round((Date.now() - downSince) / MIN))} min.`, url: "/?crew=roster", key: "system:gateway-up" });
    misses = 0; alerted = false;
    return "answering";
  }
  if (++misses === 1) downSince = Date.now();
  if (misses >= 3 && !alerted) {
    alerted = true;
    notify({
      category: "system", title: "Hermes gateway isn't answering", url: "/?crew=roster", key: "system:gateway-down", windowMs: 2 * 3_600_000,
      body: `No answer from the Hermes API for ${Math.round((Date.now() - downSince) / MIN) + 1} min. Crew chat is offline, and Discord bots may be too.`,
    });
  }
  return { note: `no answer (${misses} in a row)`, warn: true };
}, { first: 30_000, what: "Checks the Hermes API server every minute and raises a notification when it stops answering", on: () => features.on("crew") && features.on("notifications") });
