// The fleet roster, straight from Hermes — no Mission Control. Every profile in config.hermes.profiles is on it, up
// when the Hermes API answers for it, and what it's doing comes from its own state.db by the same rules the old
// heartbeat daemon used to feed Mission Control (bruce-mission-control/scripts/heartbeat-daemon.py, retired
// 2026-10-04):
//   • an open session with activity in the last 150 s → working (waiting, when that activity reads like an approval
//     or input wait), unless its newest saved step is the agent's finished answer;
//   • otherwise something an add-on says is blocked for it (a Council tasking, addons/missions) → blocked;
//   • otherwise available. The API not answering → offline.
// Read-only (SQLite opened read-only). A session title leaves only when Hermes summarized it (title_source llm/user,
// or a cron job's name); every fragment is scrubbed of keys, tokens and paths first.
import { existsSync } from "node:fs";
import { tableOf, type Sess } from "./hermes-sessions.ts";
import { config } from "./config.ts";

const ACTIVE_S = 150, COMPLETED_S = 24 * 3600, DAY_S = 86_400, SUMMARIES = 3;
const WAITING = /approval|permission|awaiting (?:user|owner|input|confirmation)|waiting for (?:user|input|approval|confirmation)/i;
const SECRETS = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, /\bgh[pousr]_[A-Za-z0-9]{20,}/g, /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, /\b[A-Fa-f0-9]{32,}\b/g, /\beyJ[A-Za-z0-9_-]{10,}/g,
];
export function scrub(text: unknown, limit = 140): string {
  let out = String(text ?? "").split(/\s+/).filter(Boolean).join(" ").replace(/\b\w+:\/\/[^\s/]*:[^\s/]*@\S+/g, "[url]");
  for (const re of SECRETS) out = out.replace(re, "[redacted]");
  return out.replace(/(\/[\w.@-]+){3,}/g, "[path]").slice(0, limit).trim();
}
const SOURCE_NAMES: Record<string, string> = { cli: "CLI session", discord: "Discord session", telegram: "Telegram session", tool: "Tool session", cron: "Scheduled job", api_server: "OS chat" };
export function publicTitle(title: unknown, titleSource: unknown, source: unknown): string {
  const src = String(source ?? "session").trim().toLowerCase() || "session";
  if (title && ["llm", "user"].includes(String(titleSource ?? "").trim().toLowerCase())) return scrub(title, 90);
  if (src === "cron" && title) return scrub(title, 90);
  return SOURCE_NAMES[src] ?? `${src} session`;
}

export type Activity = {
  activeTotal: number; active: { title: string; description: string; at: number; source: string }[];
  waiting: boolean; lastCompleted: { title: string; at: number } | null; lastActivityAt: number | null;
  completed7d: number; error: string | null;
};

/** What one profile is doing, from the sessions table the OS keeps of its state.db (server/hermes-sessions.ts).
 *  `answered`: sessions that ended on the agent's own answer (chat-marks.ts): nobody is working in those. */
export function activity(dbPath: string, now = Date.now() / 1000, answered?: ReadonlySet<string>): Activity {
  const a: Activity = { activeTotal: 0, active: [], waiting: false, lastCompleted: null, lastActivityAt: null, completed7d: 0, error: null };
  if (!existsSync(dbPath)) return { ...a, error: "state.db missing" };
  const table = tableOf(dbPath);
  if (!table) return { ...a, error: "state.db couldn't be read just now" };
  const lately: { r: Sess; last: number }[] = [];
  const going = (r: Sess, last: number) => r.ended_at == null && last >= now - ACTIVE_S && !answered?.has(r.id);
  for (const r of table.rows.values()) {
    if (r.archived || r.hidden) continue;
    if ((r.ended_at ?? 0) >= now - 7 * DAY_S) a.completed7d++;
    if (r.archived === null || r.hidden === null) continue; // (a Hermes from before it had those can't say what's put away)
    const last = r.last_activity_at ?? r.started_at;
    if (last == null || last < now - COMPLETED_S) continue;
    lately.push({ r, last });
    if (going(r, last)) a.activeTotal++;
  }
  for (const { r, last } of lately.sort((x, y) => y.last - x.last).slice(0, 64)) {
    a.lastActivityAt = Math.max(a.lastActivityAt ?? 0, last);
    if (going(r, last)) {
      const description = scrub(r.last_activity_description ?? "", 120);
      if (a.active.length < SUMMARIES) a.active.push({ title: publicTitle(r.title, r.title_source, r.source), description, at: last, source: String(r.source ?? "session") });
      if (description && WAITING.test(description)) a.waiting = true;
    } else if (r.ended_at != null && !a.lastCompleted && now - r.ended_at <= COMPLETED_S) {
      a.lastCompleted = { title: publicTitle(r.title, r.title_source, r.source), at: r.ended_at };
    }
  }
  return a;
}

export function status(up: boolean, a: Activity, blocked: string[]): string {
  if (!up) return "offline";
  if (a.activeTotal > 0) return a.waiting ? "waiting" : "working";
  return blocked.length ? "blocked" : "available";
}

export function currentTask(st: string, a: Activity, blocked: string[]): string | null {
  if ((st === "working" || st === "waiting") && a.active.length) {
    const head = a.active[0];
    const text = [head.title, head.description].filter(Boolean).join(" — ");
    return (a.activeTotal > 1 ? `[${a.activeTotal} active] ${text}` : text).slice(0, 180);
  }
  if (st === "blocked" && blocked.length) return `Blocked on ${blocked.slice(0, 2).join(", ")}`.slice(0, 180);
  return null;
}

export const iso = (s: number | null) => (s == null ? null : new Date(s * 1000).toISOString());
export const roleOf = (id: string) => config.hermes.profiles.find((p) => p.id === id)?.role ?? "Hermes agent";
