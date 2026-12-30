// Crew → Schedules: every scheduled thing across the crew in one list: when it runs next, how the last run went, where
// its output goes, and (for Hermes jobs) each run's stored output. Read-only: nothing here pauses, triggers or edits.
//   hermes  <hermes>/cron/jobs.json is Mira's store (a job's `profile` says which agent runs it); a profile with its own
//           <hermes>/profiles/<p>/cron/jobs.json keeps more jobs there (they add to the root file, never repeat it).
//           Each run writes <store>/cron/output/<job id>/<YYYY-MM-DD_HH-MM-SS>.md in the store's local time. Cron
//           expressions are wall clock in the store's `timezone:` (its config.yaml), else the server's zone, as Hermes reads them.
//   system  systemd timers (user and system: list-timers + show) and the user crontab when there is one.
//   os      this server's own loops, as they report into server/timers.ts.
// On the VM (mira.exec "local") the files are read in place; a Mac dev copy reads the same files over ssh. Prompts,
// errors and run output pass through redact() before they leave this module.
import { randomBytes } from "node:crypto";
import { config, profileName, UNIT, HERMES_HOME } from "./config.ts";
import { cached, shq, ssh } from "./mira.ts";
import { redact } from "./redact.ts";
import * as loops from "./timers.ts";
import { describe, everyWords, instants, parseCron, runs, validZone, zoneLabel, type Cron } from "./cron.ts";

// BWOS_HERMES_HOME (tests, dev) is a Hermes home on this machine even when the app otherwise reads the VM over ssh
const LOCAL = config.mira.exec === "local" || !!process.env.BWOS_HERMES_HOME;
const H = LOCAL ? shq(HERMES_HOME) : '"$HOME/.hermes"';
const sh = (cmd: string) => ssh(cmd, 20_000, LOCAL);
const MIN = 60_000, WEEK = 7 * 86_400_000, MARKS = 400, FIXED = 48, PROMPT = 280, READ_CAP = 200_000, LATE = 3 * MIN;
const notFound = (m: string) => Object.assign(new Error(m), { code: 404 });

// ── reading ──────────────────────────────────────────────
type Chan = { name: string; type: string; guild: string | null };
type Store = { store: string; jobs: any[]; tz: string; tzSet: boolean; outputs: Map<string, number>; heartbeat: number | null; error: string | null };
type SysTimer = { scope: string; unit: string; activates: string; next: number | null; last: number | null; props: Record<string, string>; svc: Record<string, string> };
type Raw = { at: number; serverTz: string; stores: Store[]; chans: Map<string, Chan>; timers: SysTimer[]; systemd: boolean; crontab: string | null };

// One shell pass prints every file the list needs between marker lines (the same script runs here or on the VM)
const bundle = (S: string) => `
H=${H}
say() { printf '\\n%s %s\\n' "${S}" "$*"; }
say tz; if [ -n "$TZ" ]; then echo "$TZ"; else timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || readlink /etc/localtime 2>/dev/null; fi
for home in "$H" "$H"/profiles/*; do
  [ -f "$home/cron/jobs.json" ] || continue
  say store "\${home#"$H"}"
  say jobs; cat "$home/cron/jobs.json"
  say config; grep -E '^timezone:' "$home/config.yaml" 2>/dev/null
  say channels; cat "$home/channel_directory.json" 2>/dev/null
  say heartbeat; cat "$home/cron/ticker_heartbeat" 2>/dev/null
  say outputs; [ -d "$home/cron/output" ] && (cd "$home/cron/output" && find . -mindepth 2 -maxdepth 2 -name '*.md' | awk -F/ '{n[$2]++} END {for (k in n) print k, n[k]}')
done
if command -v systemctl >/dev/null 2>&1; then
  say systemd
  for scope in user system; do
    say timers $scope; systemctl --$scope list-timers --all --no-pager --output=json 2>/dev/null
    u=$(systemctl --$scope list-timers --all --no-pager --plain --no-legend 2>/dev/null | grep -oE '[^[:space:]]+[.](timer|service)' | sort -u)
    say show $scope; [ -n "$u" ] && systemctl --$scope show --no-pager -p Id -p Description -p TimersCalendar -p TimersMonotonic -p Result -p ExecMainStatus -p ActiveState $u 2>/dev/null
  done
fi
say crontab; crontab -l 2>/dev/null
exit 0
`;

function sections(out: string, S: string) {
  return out.split(`\n${S} `).slice(1).map((sec) => { const nl = sec.indexOf("\n"); return nl < 0 ? { head: sec.trim(), body: "" } : { head: sec.slice(0, nl).trim(), body: sec.slice(nl + 1) }; });
}
const json = (s: string) => { try { return JSON.parse(s); } catch { return null; } };
const zoneOf = (s: string) => { const z = s.trim().replace(/^.*zoneinfo\//, "").replace(/^["']|["']$/g, ""); return z && validZone(z) ? z : ""; };
// `systemctl show` blocks (blank-line separated); a timer with several triggers repeats the key, so values are joined by \n
const showBlocks = (s: string) => new Map(s.split(/\n\s*\n/).map((b) => {
  const p: Record<string, string> = {};
  for (const l of b.split("\n")) { const i = l.indexOf("="); if (i > 0) { const k = l.slice(0, i); p[k] = p[k] ? `${p[k]}\n${l.slice(i + 1)}` : l.slice(i + 1); } }
  return p;
}).filter((p) => p.Id).map((p) => [p.Id, p]));
const usec = (v: unknown) => (typeof v === "number" && v > 0 ? Math.round(v / 1000) : null);

async function load(): Promise<Raw> {
  const S = `@@bwos-${randomBytes(6).toString("hex")}`;
  // `systemctl --user` finds the user's service manager through the session bus. Where the service has only
  // DBUS_SESSION_BUS_ADDRESS (no XDG_RUNTIME_DIR/bus fallback), the timer list needs it: an address, never a credential.
  // This query alone gets it; every other local Mira command keeps the plain allowlist.
  const out = await ssh(bundle(S), 20_000, LOCAL, { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS });
  const raw: Raw = { at: Date.now(), serverTz: Intl.DateTimeFormat().resolvedOptions().timeZone, stores: [], chans: new Map(), timers: [], systemd: false, crontab: null };
  let cur: Store | null = null;
  const shows = new Map<string, Map<string, Record<string, string>>>(), lists = new Map<string, any[]>();
  for (const { head, body } of sections(out, S)) {
    const [kind, arg = ""] = head.split(/ (.*)/);
    if (kind === "tz") raw.serverTz = zoneOf(body) || raw.serverTz;
    else if (kind === "store") {
      const id = arg.replace(/^\/profiles\//, "") || "default";
      raw.stores.push((cur = { store: id, jobs: [], tz: "", tzSet: false, outputs: new Map(), heartbeat: null, error: null }));
    } else if (kind === "jobs" && cur) {
      const j = json(body);
      if (Array.isArray(j?.jobs) || Array.isArray(j)) cur.jobs = (j.jobs ?? j).filter((x: any) => x && typeof x.id === "string");
      else cur.error = "jobs.json didn't parse (caught mid-write?)";
    } else if (kind === "config" && cur) { const z = zoneOf(body.replace(/^timezone:\s*/m, "").split("\n")[0]); cur.tz = z; cur.tzSet = !!z; }
    // the ticker stamps cron/ticker_heartbeat (epoch seconds) on every loop, firing or not
    else if (kind === "heartbeat" && cur) { const t = Number(body.trim()); cur.heartbeat = Number.isFinite(t) && t > 0 ? Math.round(t * 1000) : null; }
    else if (kind === "channels") {
      const plats = json(body)?.platforms ?? {};
      for (const [p, list] of Object.entries(plats)) for (const c of Array.isArray(list) ? list : []) {
        if (c?.id && c?.name) raw.chans.set(`${p}:${c.id}`, { name: String(c.name), type: String(c.type ?? ""), guild: c.guild ?? null });
      }
    } else if (kind === "outputs" && cur) {
      for (const l of body.split("\n")) { const [id, n] = l.trim().split(" "); if (id && Number(n)) cur.outputs.set(id, Number(n)); }
    } else if (kind === "systemd") raw.systemd = true;
    else if (kind === "timers") lists.set(arg, json(body.trim() || "[]") ?? []);
    else if (kind === "show") shows.set(arg, showBlocks(body));
    else if (kind === "crontab") raw.crontab = body.trim() || null;
  }
  for (const st of raw.stores) if (!st.tz) st.tz = raw.serverTz; // Hermes: no timezone set → the server's own clock
  for (const [scope, list] of lists) for (const t of list) {
    if (!t?.unit) continue;
    const props = shows.get(scope)?.get(t.unit) ?? {}, svc = shows.get(scope)?.get(t.activates) ?? {};
    raw.timers.push({ scope, unit: t.unit, activates: t.activates ?? "", next: usec(t.next), last: usec(t.last), props, svc });
  }
  return raw;
}
const rawData = cached(30_000, load);

// ── normalizing ──────────────────────────────────────────
export type Target = { kind: string; label: string; detail: string | null; raw: string };
export type Item = {
  source: "hermes" | "system" | "os"; id: string; name: string;
  agent: string; profile: string | null; store: string | null; // who runs it (group), which Hermes profile, which jobs.json
  kind: "agent" | "script" | "timer" | "command" | "loop";
  schedule: { kind: string; text: string; human: string; tz: string | null };
  state: "active" | "paused" | "disabled" | "done"; pausedAt: string | null; pausedReason: string | null;
  health: "ok" | "warn" | "failing" | "never" | "running";
  nextRunAt: string | null; lastRunAt: string | null; late: boolean; lateBySec: number | null;
  runningSince: string | null; // a run that has started and not finished (Hermes' fire/run claim, an OS loop mid-pass)
  lastStatus: string | null; lastError: string | null; deliveryError: string | null; failureStreak: number; note: string | null;
  deliver: Target[]; onFailure: Target[];
  model: string | null; provider: string | null; modelNote: string | null; script: string | null; skills: string[]; toolsets: string[];
  prompt: string | null; workdir: string | null; createdAt: string | null;
  runsDone: number | null; runsLimit: number | null; outputs: number | null;
  upcoming: string[]; upcomingCut: boolean; everyMs: number | null;
};

const iso = (v: unknown) => { if (v === null || v === undefined || v === "") return null; const t = typeof v === "number" ? v : Date.parse(String(v)); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const ms = (v: string | null) => (v ? Date.parse(v) : NaN);
const clean = (s: unknown, cap: number) => { if (typeof s !== "string" || !s.trim()) return null; const t = redact(s).trim(); return t.length > cap ? `${t.slice(0, cap).trimEnd()}…` : t; };
const excerpt = (s: unknown) => clean(typeof s === "string" ? s.replace(/\s+/g, " ") : s, PROMPT);
const nameOf = profileName;
const PLATFORM: Record<string, string> = { discord: "Discord", bluebubbles: "iMessage", telegram: "Telegram", slack: "Slack", whatsapp: "WhatsApp", signal: "Signal", email: "Email", api_server: "OS chat" };
const plat = (p: string) => PLATFORM[p] ?? p;

// "Where it comes through": discord:<id> → the channel's name from Hermes' own channel directory
function targets(spec: unknown, origin: any, chans: Map<string, Chan>): Target[] {
  if (typeof spec !== "string" || !spec.trim() || spec.trim() === "none") return [{ kind: "none", label: "Nowhere: output file only", detail: null, raw: "" }];
  return spec.split(",").map((s) => s.trim()).filter(Boolean).map((s): Target => {
    if (s === "local") return { kind: "local", label: "Saved on the VM only", detail: "No message is sent; the run's output file is the record.", raw: s };
    if (s === "origin") {
      const where = origin?.chat_name ? [origin.platform && plat(String(origin.platform)), origin.chat_name].filter(Boolean).join(" · ") : "the chat it was set up in";
      return { kind: "origin", label: where, detail: "Back to the chat it was created from", raw: s };
    }
    const i = s.indexOf(":"), p = i < 0 ? s : s.slice(0, i), id = i < 0 ? "" : s.slice(i + 1);
    const c = chans.get(`${p}:${id}`);
    const name = c ? (c.type === "channel" ? `#${c.name}` : c.name)
      : id && (String(origin?.chat_id) === id || String(origin?.thread_id) === id) ? origin.chat_name : null;
    // a Discord channel id is an address, not a secret; an iMessage handle is a person's number, so it stays out
    return { kind: p === "bluebubbles" ? "imessage" : p, label: `${plat(p)} · ${name ?? (id ? `unnamed ${p === "discord" ? "channel" : "chat"}` : "default")}`, detail: c?.guild ?? null, raw: p === "discord" ? s : p };
  });
}

// The next week of runs: Hermes' own next_run_at first (it's what the ticker will do), then the schedule from there.
// Evenly spaced runs (an interval, an OS loop, */10) send only the first FIXED: the browser continues them by everyMs.
function marks(next: number, step: (after: number) => number[], now: number) {
  const first = Number.isFinite(next) && next > now ? [next] : [];
  const all = [...first, ...step(first[0] ?? now)];
  const gaps = all.slice(1).map((t, i) => t - all[i]);
  const keep = gaps.length > 1 && gaps.every((g) => g === gaps[0]) ? FIXED : MARKS;
  return { upcoming: all.slice(0, keep).map((t) => new Date(t).toISOString()), upcomingCut: all.length > keep || all.length >= MARKS, everyMs: gaps.length ? Math.min(...gaps) : null };
}

function hermesItem(j: any, st: Store, raw: Raw, now: number, show: string): Item {
  const s = j.schedule ?? {}, profile = typeof j.profile === "string" && j.profile ? j.profile : st.store;
  const paused = j.state === "paused" || !!j.paused_at;
  const state: Item["state"] = paused ? "paused" : j.state === "completed" ? "done" : j.enabled === false ? "disabled" : "active";
  const status = typeof j.last_status === "string" ? j.last_status : null;
  const streak = Number(j.failure_streak) || 0;
  const health: Item["health"] = (status && !["ok", "success", "silent"].includes(status)) || streak > 0 ? "failing" : !j.last_run_at ? "never" : "ok";
  const next = ms(iso(j.next_run_at)), end = now + WEEK;
  const tz = typeof j.timezone === "string" && validZone(j.timezone) ? j.timezone : st.tz; // a job may keep a zone of its own (cron create --timezone)
  let schedule: Item["schedule"], m = { upcoming: [] as string[], upcomingCut: false, everyMs: null as number | null };
  if (s.kind === "cron" && typeof s.expr === "string") {
    let c: Cron | null = null;
    try { c = parseCron(s.expr); } catch {}
    schedule = { kind: "cron", text: s.expr, human: c ? describe(c, tz, show, now) : `Cron ${s.expr}`, tz };
    if (c && state === "active") m = marks(next, (after) => runs(c!, tz, after, end, MARKS), now);
  } else if (s.kind === "interval" && Number(s.minutes) > 0) {
    const every = Number(s.minutes) * MIN;
    schedule = { kind: "interval", text: s.display ?? `every ${s.minutes}m`, human: everyWords(every), tz: null };
    if (state === "active") {
      const from = Number.isFinite(next) ? next : ms(iso(j.last_run_at)) + every;
      m = marks(from, (after) => { const o: number[] = []; let t = Number.isFinite(from) ? from : now; while (t <= after) t += every; for (; t <= end && o.length < MARKS; t += every) o.push(t); return o; }, now);
      m.everyMs = every;
    }
  } else if (s.kind === "once") {
    const at = ms(iso(s.run_at));
    schedule = { kind: "once", text: s.display ?? "once", human: Number.isFinite(at) ? `Once, ${new Date(at).toLocaleString("en-US", { timeZone: show, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ${zoneLabel(show, at)}` : "Once", tz: null };
    if (state === "active" && at > now && at <= end) m = { upcoming: [new Date(at).toISOString()], upcomingCut: false, everyMs: null };
  } else schedule = { kind: String(s.kind ?? "unknown"), text: String(s.display ?? j.schedule_display ?? ""), human: String(j.schedule_display ?? s.display ?? "Unknown schedule"), tz: null };
  const late = state === "active" && Number.isFinite(next) && next < now - LATE;
  const agentRun = j.no_agent !== true;
  return {
    source: "hermes", id: `${st.store}.${j.id}`, name: String(j.name || j.id),
    agent: nameOf(profile), profile, store: st.store,
    kind: agentRun ? "agent" : "script", schedule, state,
    pausedAt: iso(j.paused_at), pausedReason: clean(j.paused_reason, 400),
    health, nextRunAt: iso(j.next_run_at), lastRunAt: iso(j.last_run_at), late, lateBySec: late ? Math.round((now - next) / 1000) : null,
    runningSince: [j.run_claim?.at, j.fire_claim?.at].map(iso).filter((x): x is string => !!x).sort().at(-1) ?? null,
    lastStatus: status, lastError: clean(j.last_error, 1200), deliveryError: clean(j.last_delivery_error, 600), failureStreak: streak, note: clean(j.blocked_reason, 400),
    deliver: targets(j.deliver, j.origin, raw.chans), onFailure: j.failure_deliver ? targets(j.failure_deliver, j.origin, raw.chans) : [],
    model: agentRun ? j.model ?? j.model_snapshot ?? null : null, provider: agentRun ? j.provider ?? j.provider_snapshot ?? null : null,
    modelNote: agentRun && !j.model ? (j.model_snapshot ? "profile default (last run)" : "profile default") : null,
    script: clean(j.script, 400), skills: [...new Set([...(Array.isArray(j.skills) ? j.skills : []), ...(j.skill ? [j.skill] : [])].map(String))],
    toolsets: Array.isArray(j.enabled_toolsets) ? j.enabled_toolsets.map(String) : [],
    prompt: excerpt(j.prompt), workdir: typeof j.workdir === "string" ? j.workdir : null, createdAt: iso(j.created_at),
    runsDone: Number.isFinite(j.repeat?.completed) ? j.repeat.completed : null, runsLimit: Number.isFinite(j.repeat?.times) ? j.repeat.times : null,
    outputs: st.outputs.get(j.id) ?? 0, ...m,
  };
}

// systemd durations: "1d", "15min", "1h 30min"
function span(v: string) {
  const U: Record<string, number> = { us: 1e-3, ms: 1, s: 1e3, sec: 1e3, m: MIN, min: MIN, h: 36e5, hr: 36e5, d: 864e5, w: 6048e5 };
  let t = 0;
  for (const [, n, u] of v.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/g)) { if (!(u in U)) return null; t += Number(n) * U[u]; }
  return t || null;
}
// "*-*-* 06,18:00:00" / "Mon..Fri *-*-* 09:30:00" → the cron it means, so it reads and plots like the rest
function calendarCron(spec: string) {
  const m = spec.trim().match(/^(?:([A-Za-z.,]+) )?\*-\*-\* ([\d,*/]+):([\d,*/]+)(?::00)?$/);
  if (!m) return null;
  const dow = m[1] ? m[1].replace(/\.\./g, "-").toLowerCase() : "*";
  try { return parseCron(`${m[3].replace(/^\*$/, "*")} ${m[2]} * * ${dow}`); } catch { return null; }
}

function systemItems(raw: Raw, now: number, show: string): Item[] {
  const out: Item[] = [];
  for (const t of raw.timers) {
    const cal = (t.props.TimersCalendar ?? "").match(/OnCalendar=([^;]+?)\s*;/)?.[1] ?? "";
    // monotonic triggers: the repeating one (after the last run) says how often; boot/startup ones only delay the first
    const mono = [...(t.props.TimersMonotonic ?? "").matchAll(/(On\w+?)U?Sec=([^;]+?)\s*;/g)].map((x) => ({ on: x[1], ms: span(x[2]), text: `${x[1]}Sec=${x[2]}` }));
    const rep = mono.find((x) => /^OnUnit(In)?Active$/.test(x.on) && x.ms), once = mono.find((x) => /^On(Boot|Startup|Active)$/.test(x.on) && x.ms);
    const c = cal ? calendarCron(cal) : null, every = rep?.ms ?? null;
    const human = c ? describe(c, raw.serverTz, show, now) : cal ? `Calendar ${cal}`
      : rep ? `${everyWords(rep.ms!)} after the last run` : once ? `Once, ${everyWords(once.ms!).replace(/^Every /, "")} after ${once.on === "OnBoot" ? "boot" : "startup"}` : "Timer";
    const result = t.svc.Result ?? "", failed = t.svc.ActiveState === "failed" || (!!result && result !== "success");
    const on = !t.props.ActiveState || t.props.ActiveState === "active";
    const none = { upcoming: [] as string[], upcomingCut: false, everyMs: every };
    const m = !on ? none : c && t.next ? marks(t.next, (after) => runs(c, raw.serverTz, after, now + WEEK, MARKS), now)
      : t.next && t.next > now ? marks(t.next, (after) => { const o: number[] = []; for (let x = after + (every ?? Infinity); x <= now + WEEK && o.length < MARKS; x += every!) o.push(x); return o; }, now) : none;
    if (!c && every) m.everyMs = every;
    out.push({
      source: "system", id: `${t.scope}.${t.unit}`, name: t.props.Description || t.unit, agent: t.scope === "user" ? "System · user timers" : "System · timers", profile: null, store: null,
      kind: "timer", schedule: { kind: cal ? "calendar" : "monotonic", text: cal || mono.map((x) => x.text).join(", "), human, tz: cal ? raw.serverTz : null },
      state: on ? "active" : "disabled", pausedAt: null, pausedReason: on ? null : `timer is ${t.props.ActiveState}`, health: failed ? "failing" : t.last ? "ok" : "never",
      nextRunAt: on ? iso(t.next) : null, lastRunAt: iso(t.last), late: false, lateBySec: null, runningSince: t.svc.ActiveState === "activating" ? iso(t.last) : null,
      lastStatus: result || null, lastError: failed ? `${t.activates}: ${result || t.svc.ActiveState}${t.svc.ExecMainStatus && t.svc.ExecMainStatus !== "0" ? ` (exit ${t.svc.ExecMainStatus})` : ""}` : null,
      deliveryError: null, failureStreak: 0, note: `${t.unit} → ${t.activates}`,
      deliver: [{ kind: "none", label: "systemd journal", detail: `journalctl ${t.scope === "user" ? "--user " : ""}-u ${t.activates}`, raw: "" }], onFailure: [],
      model: null, provider: null, modelNote: null, script: t.activates, skills: [], toolsets: [], prompt: null, workdir: null, createdAt: null,
      runsDone: null, runsLimit: null, outputs: null, ...m,
    });
  }
  (raw.crontab ?? "").split("\n").forEach((line, i) => {
    const l = line.trim();
    if (!l || l.startsWith("#") || /^[A-Za-z_]\w*\s*=/.test(l)) return; // comments and VAR=value lines
    const mm = l.match(/^(@\w+)\s+(.*)$/) ?? l.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/);
    if (!mm) return;
    let c: Cron | null = null;
    try { c = parseCron(mm[1]); } catch {}
    out.push({
      source: "system", id: `crontab.${i + 1}`, name: excerpt(mm[2])!.slice(0, 80), agent: "System · crontab", profile: null, store: null,
      kind: "command", schedule: { kind: "cron", text: mm[1], human: c ? describe(c, raw.serverTz, show, now) : mm[1] === "@reboot" ? "At boot" : `Cron ${mm[1]}`, tz: raw.serverTz },
      state: "active", pausedAt: null, pausedReason: null, health: "never", nextRunAt: c ? iso(runs(c, raw.serverTz, now, now + 366 * 86_400_000, 1)[0]) : null, lastRunAt: null,
      runningSince: null, late: false, lateBySec: null, lastStatus: null, lastError: null, deliveryError: null, failureStreak: 0, note: "cron doesn't record runs here; mail or its own log does",
      deliver: [{ kind: "none", label: "cron mail / the command's own output", detail: null, raw: "" }], onFailure: [],
      model: null, provider: null, modelNote: null, script: excerpt(mm[2]), skills: [], toolsets: [], prompt: null, workdir: null, createdAt: null,
      runsDone: null, runsLimit: null, outputs: null, ...(c ? marks(NaN, (after) => runs(c!, raw.serverTz, after, now + WEEK, MARKS), now) : { upcoming: [], upcomingCut: false, everyMs: null }),
    });
  });
  return out;
}

function osItems(now: number): Item[] {
  return loops.list().map((l) => ({
    source: "os", id: l.id, name: l.name, agent: config.instance.product, profile: null, store: null, kind: "loop",
    schedule: { kind: "every", text: `${Math.round(l.everyMs / 1000)} s`, human: everyWords(l.everyMs), tz: null },
    state: "active", pausedAt: null, pausedReason: null,
    health: l.running ? "running" : l.status === "error" ? "failing" : l.status === "warn" ? "warn" : l.status === "never" ? "never" : "ok",
    nextRunAt: iso(l.nextAt), lastRunAt: iso(l.lastEnd ?? l.lastStart), late: false, lateBySec: null, runningSince: l.running ? iso(l.lastStart) : null,
    lastStatus: l.status === "never" ? null : l.status, lastError: clean(l.error, 1200), deliveryError: null, failureStreak: 0,
    note: l.note ? `${l.note}${l.skipped ? ` · ${l.skipped} tick${l.skipped === 1 ? "" : "s"} skipped while busy` : ""}` : null,
    deliver: [{ kind: "none", label: "This server (its log)", detail: `journalctl --user -u ${UNIT}`, raw: "" }], onFailure: [],
    model: null, provider: null, modelNote: null, script: null, skills: [], toolsets: [], prompt: l.what || null, workdir: null, createdAt: iso(l.since),
    runsDone: l.runs, runsLimit: null, outputs: null,
    ...marks(l.nextAt, (after) => { const o: number[] = []; for (let t = after + l.everyMs; t <= now + WEEK && o.length < MARKS; t += l.everyMs) o.push(t); return o; }, now),
    everyMs: l.everyMs,
  }));
}

/** Everything scheduled, normalized. `tz` is the viewer's zone (times in words are told in it). */
export async function list(opts: { tz?: string; fresh?: boolean } = {}) {
  const now = Date.now();
  const r = await rawData(!!opts.fresh);
  const raw = r.value;
  const show = opts.tz && validZone(opts.tz) ? opts.tz : raw?.serverTz ?? "UTC";
  const hermes = raw ? raw.stores.flatMap((st) => st.jobs.map((j) => hermesItem(j, st, raw, now, show))) : [];
  const system = raw ? systemItems(raw, now, show) : [];
  const os = osItems(now);
  const order = [...config.hermes.profiles.map((p) => p.name)];
  const rank = (i: Item) => (i.source === "hermes" ? (order.indexOf(i.agent) + 1 || order.length + 1) : i.source === "os" ? 90 : 95);
  const stateRank = { active: 0, paused: 1, disabled: 2, done: 3 };
  const items = [...hermes, ...os, ...system].sort((a, b) => rank(a) - rank(b) || a.agent.localeCompare(b.agent) || stateRank[a.state] - stateRank[b.state]
    || (ms(a.nextRunAt) || Infinity) - (ms(b.nextRunAt) || Infinity) || a.name.localeCompare(b.name));
  const where = LOCAL ? HERMES_HOME.replace(/^\/(Users|home)\/[^/]+/, "~") : `${config.mira.ssh}:~/.hermes`;
  return {
    now: new Date(now).toISOString(), tz: show, tzLabel: zoneLabel(show, now), fetchedAt: r.at ? new Date(r.at).toISOString() : null, error: r.error,
    sources: [
      { id: "hermes", label: "Hermes cron", count: hermes.length, error: r.error, where,
        stores: (raw?.stores ?? []).map((s) => ({ store: s.store, agent: nameOf(s.store), file: s.store === "default" ? "cron/jobs.json" : `profiles/${s.store}/cron/jobs.json`, jobs: s.jobs.length, tz: s.tz, tzLabel: zoneLabel(s.tz, now), tzSet: s.tzSet, heartbeatAt: iso(s.heartbeat), error: s.error })) },
      { id: "system", label: "System timers", count: system.length, error: r.error ?? (raw && !raw.systemd ? "systemd isn't on this host" : null) },
      { id: "os", label: "This server", count: os.length, error: null },
    ],
    items,
  };
}

// ── run history (Hermes output files) ────────────────────
const RUN_FILE = /^[\w-][\w.-]{0,120}\.md$/;
const HERMES_ID = /^([A-Za-z0-9_-]{1,40})\.([A-Za-z0-9_-]{1,64})$/;
type RunRow = { file: string; ranAt: string | null; size: number; status: "ok" | "silent" | "failed" | "empty"; summary: string | null };

// A run's header ("**Mode:** no_agent (script)", "**Status:** script failed") and its answer's first line
// ("[SILENT]", "[CRON_FAILURE] …") say how it went. Only the Response counts: a prompt may quote those markers.
const header = (head: string) => { const i = head.search(/^## /m); return i < 0 ? head : head.slice(0, i); };
const script = (head: string) => /^\*\*Mode:\*\*\s*no_agent/m.test(header(head));
function runStatus(head: string, first: string | null): RunRow["status"] {
  const st = header(head).match(/^\*\*Status:\*\*\s*(.*)$/m)?.[1]?.toLowerCase() ?? "";
  if (/fail|error/.test(st) || /^\[CRON_FAILURE\]/.test(first ?? "")) return "failed";
  if (/^silent/.test(st) || /^\[SILENT\]/.test(first ?? "")) return "silent";
  return first || script(head) ? "ok" : "empty";
}
// the answer's first line; a script run (no Response section) prints its output straight under the header
const plainLine = (l: string) => excerpt(l.replace(/^\s*(#+|[-*]|\d+\.)\s+/, "").replace(/\*\*|__|`/g, ""))?.slice(0, 200) || null;
function summaryOf(head: string, first: string | null) {
  if (first) return plainLine(first.replace(/^\[(SILENT|CRON_FAILURE)\]\s*/, ""));
  if (!script(head)) return null;
  const line = head.split("\n").slice(1).find((l) => l.trim() && !/^(#|\*\*[\w ]+:\*\*)/.test(l.trim()));
  return line ? plainLine(line) : null;
}
const ranAt = (file: string, tz: string) => {
  const m = file.match(/^(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)/);
  return m ? new Date(instants(tz, +m[1], +m[2], +m[3], +m[4], +m[5], +m[6])[0]).toISOString() : null;
};

async function job(source: string, id: string) {
  if (source === "os" || source === "system") return null;
  if (source !== "hermes") throw notFound("unknown source");
  const m = id.match(HERMES_ID);
  if (!m) throw notFound("unknown job");
  const raw = (await rawData()).value;
  const st = raw?.stores.find((s) => s.store === m[1]);
  const j = st?.jobs.find((x) => x.id === m[2]);
  if (!st || !j) throw notFound("That job isn't in Hermes any more (it may have been removed).");
  const home = st.store === "default" ? '"$H"' : `"$H"/profiles/${shq(st.store)}`;
  return { st, j, dir: `${home}/cron/output/${shq(j.id)}` };
}

/** A job's stored runs, newest first; with `file`, that one run's markdown (capped at READ_CAP bytes, redacted). */
export async function history(source: string, id: string, opts: { file?: string; limit?: number } = {}) {
  const found = await job(source, id);
  if (!found) return { runs: [], total: 0, note: source === "os" ? "This loop keeps only its last pass; see the list." : "systemd and cron keep their runs in the journal / mail, not here." };
  const { st, dir } = found;
  const S = `@@bwos-${randomBytes(6).toString("hex")}`;
  const pre = `H=${H}\nsay() { printf '\\n%s %s\\n' "${S}" "$*"; }\ncd ${dir} 2>/dev/null || exit 0\n`;
  if (opts.file !== undefined) {
    if (!RUN_FILE.test(opts.file)) throw notFound("no such run");
    const out = await sh(`${pre}f=${shq(opts.file)}\n[ -f "$f" ] || exit 0\nsay size "$(wc -c < "$f" | tr -d ' ')"\nsay body\nhead -c ${READ_CAP} "$f"\nexit 0\n`);
    const sec = sections(out, S), size = Number(sec.find((x) => x.head.startsWith("size"))?.head.split(" ")[1]);
    const body = sec.find((x) => x.head === "body")?.body;
    if (body === undefined) throw notFound("That run's file is gone (Hermes keeps only the newest runs).");
    const md = redact(body.replace(/\n$/, ""));
    const i = md.search(/^## Response\s*$/m);
    const response = i >= 0 ? md.slice(md.indexOf("\n", i) + 1).trim() : null;
    const first = response?.split("\n").find((l) => l.trim()) ?? null;
    return { file: opts.file, ranAt: ranAt(opts.file, st.tz), size, cap: READ_CAP, truncated: size > READ_CAP, status: runStatus(md.slice(0, 2000), first), markdown: md, response };
  }
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 40)), 200);
  const out = await sh(`${pre}say total "$(ls -1 | grep -c '[.]md$')"
ls -1 | grep '[.]md$' | sort -r | head -n ${limit} | while IFS= read -r f; do
  say file "$(wc -c < "$f" | tr -d ' ')" "$f"
  head -n 14 "$f" | cut -c1-400
  say resp
  awk '/^## Response/{f=1;next} f&&NF{print;exit}' "$f" | cut -c1-400
done
exit 0
`);
  const sec = sections(out, S), rows: RunRow[] = [];
  let total = 0;
  for (let i = 0; i < sec.length; i++) {
    const { head, body } = sec[i];
    if (head.startsWith("total")) total = Number(head.split(" ")[1]) || 0;
    if (!head.startsWith("file ")) continue;
    const [, size, ...name] = head.split(" "), file = name.join(" ");
    const resp = sec[i + 1]?.head === "resp" ? sec[i + 1].body.split("\n").find((l) => l.trim()) ?? null : null;
    if (!RUN_FILE.test(file)) continue;
    rows.push({ file, ranAt: ranAt(file, st.tz), size: Number(size) || 0, status: runStatus(body, resp), summary: summaryOf(body, resp) });
  }
  return { runs: rows, total, note: null as string | null };
}
