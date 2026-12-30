// Claude's plan limits (Claude Max on the owner's OS), for Settings → Sign-ins (the Claude Code card) and Crew → AI usage.
//   • Claude Code 2.1.x answers its own /usage screen in print mode as a local command: no model call and nothing
//     spent (local_command "usage", num_turns 0, cost 0; checked 2026-10-19 on 2.1.302 and 2.1.303). It's run light:
//     no session saved, no settings files or their hooks (--restricted), no MCP servers. At most every 10 minutes
//     unless asked for fresh, one at a time; Sign-ins' 15-minute check keeps it current.
//   • The answer is text ("Current session: 42% used · resets Oct 19, 12:59pm (UTC)", one line per limit), read line by
//     line; wording it doesn't know shows nothing rather than a guess. Each reading that changed goes into
//     data/claude-plan.jsonl: the week's line.
//   • A Claude Code that sends /usage to the model instead (an older one) is noticed and not asked again until its
//     version changes, so the check never spends anything.
//   • The limits are the account's, across every device and claude.ai. Claude Code's tokens are counted elsewhere on the
//     AI usage page (server/ai-spend.ts).
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_BIN } from "./ai.ts";
import { DATA } from "./config.ts";
import * as watch from "./signin-watch.ts";
import { childEnv } from "./child-env.ts";

const PLAN_FILE = join(DATA, "claude-plan.jsonl");
const UNSUPPORTED_FILE = join(DATA, "claude-usage-unsupported.json"); // {version}: that Claude Code sent /usage to the model
const DAY = 86_400_000;
export const USAGE_ARGS = ["-p", "/usage", "--output-format", "json", "--no-session-persistence", "--restricted", "--strict-mcp-config"];

function run(args: string[], timeoutMs: number): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    let out = "", err = "", child;
    try {
      mkdirSync(DATA, { recursive: true });
      child = spawn(CLAUDE_BIN, args, { cwd: DATA, stdio: ["ignore", "pipe", "pipe"], env: childEnv({ groups: ["network"] }) });
    } catch (e: any) { return done({ code: null, out: "", err: e.message }); }
    const kill = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.stdout.on("data", (d) => { if (out.length < 1_000_000) out += d; });
    child.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    child.on("error", (e) => { clearTimeout(kill); done({ code: null, out, err: err || e.message }); });
    child.on("close", (code) => { clearTimeout(kill); done({ code, out, err }); });
  });
}
const lastJson = (out: string) => { for (const line of out.trim().split("\n").reverse()) { try { return JSON.parse(line); } catch {} } return null; };

// ── reading the answer ───────────────────────────────────
export type Limit = { name: string; window: "session" | "weekly"; scope: string | null; used: number; resets: string | null; resetAt: string | null };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** A wall-clock time in an IANA zone, as UTC milliseconds (null for a zone this machine doesn't know). */
function zoned(y: number, mo: number, d: number, h: number, mi: number, tz: string): number | null {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    const offset = (t: number) => {
      const p = Object.fromEntries(fmt.formatToParts(t).map((x) => [x.type, x.value]));
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - t;
    };
    const guess = Date.UTC(y, mo, d, h, mi);
    const t = guess - offset(guess);
    return guess - offset(t);
  } catch { return null; }
}
/** "Oct 19, 12:59pm (UTC)" or "Oct 23 at 12am (America/Los_Angeles)" → ISO time; null when it doesn't read like that. */
export function resetTime(text: string, now = Date.now()): string | null {
  const m = text.trim().match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2})(?:,| at) (\d{1,2})(?::(\d{2}))?\s*(am|pm) \(([^)]+)\)$/i);
  if (!m) return null;
  const mo = MONTHS.indexOf(m[1].toLowerCase());
  if (mo < 0) return null;
  const h = (+m[3] % 12) + (m[5].toLowerCase() === "pm" ? 12 : 0);
  const year = new Date(now).getUTCFullYear();
  for (const y of [year, year + 1]) { // a reset in early January, read in late December
    const t = zoned(y, mo, +m[2], h, +(m[4] ?? 0), m[6]);
    if (t === null) return null;
    if (t >= now - 2 * DAY) return new Date(t).toISOString();
  }
  return null;
}
/** Claude Code's /usage text → its limits ("Current session", "Current week (all models)", "Current week (Fable)"…). */
export function readLimits(text: string, now = Date.now()): Limit[] {
  const out: Limit[] = [];
  // Claude Code 2.1.337 adds the day before some weekly resets and can omit the session entirely.
  for (const m of String(text ?? "").matchAll(/^Current (session|week)(?: \(([^)\r\n]+)\))?: (\d{1,3})% used(?:( · day [1-7] of 7)? · resets ([^\r\n]+))?$/gm)) {
    if (m[4] && m[1] !== "week") continue;
    const resets = m[5]?.trim() ?? null;
    out.push({
      name: m[1] === "session" ? "Current session" : `This week${m[2] ? ` (${m[2]})` : ""}`,
      window: m[1] === "session" ? "session" : "weekly", scope: m[2]?.trim() ?? null,
      used: Math.min(100, +m[3]) / 100, resets: resets ? resets.replace(/\s*\([^)]*\)$/, "") : null, resetAt: resets ? resetTime(resets, now) : null,
    });
  }
  return out;
}
/** The two the Claude Code card shows: the 5-hour session and the week for all models. */
export const headline = (limits: Limit[]) => ({
  session: limits.find((l) => l.window === "session") ?? null,
  week: limits.find((l) => l.window === "weekly" && (!l.scope || /^all models$/i.test(l.scope))) ?? null,
});

// ── the check ────────────────────────────────────────────
export type Reading = { at: string; limits: Limit[] };
export type Check = { reading: Reading | null; error: string | null; unsupported: string | null };
const readLines = (file: string) => { try { return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
let lastReading: Reading | null = readLines(PLAN_FILE).at(-1) ?? null;
let lastError: { at: string; message: string } | null = null;
let lastUnsupported: string | null = null; // the Claude Code version that sends /usage to the model
const shape = (ls: Limit[]) => JSON.stringify(ls.map((l) => [l.name, Math.round(l.used * 1000), l.resetAt]));
function keep(r: Reading) {
  const same = lastReading && shape(lastReading.limits) === shape(r.limits);
  lastReading = r;
  if (same) return;
  try {
    appendFileSync(PLAN_FILE, JSON.stringify(r) + "\n");
    const all = readLines(PLAN_FILE);
    if (all.length > 3000) writeFileSync(PLAN_FILE, all.slice(-2000).map((x) => JSON.stringify(x)).join("\n") + "\n");
  } catch (e: any) { console.error("claude usage:", e?.message ?? e); }
}

const versionOf = async () => (await run(["--version"], 15_000)).out.trim().split("\n")[0]?.slice(0, 60) ?? "";
let current: { p: Promise<Check>; doneAt: number | null } | null = null;
/** Read the plan's limits (at most every 10 minutes unless fresh; one at a time). Never throws. */
export function check(fresh = false): Promise<Check> {
  if (testing()) return Promise.resolve({ reading: null, error: null, unsupported: null });
  const was = current;
  if (was && (was.doneAt === null || (!fresh && Date.now() - was.doneAt < 10 * 60_000))) return was.p;
  const entry: NonNullable<typeof current> = { p: Promise.resolve({ reading: null, error: null, unsupported: null }), doneAt: null };
  entry.p = (async (): Promise<Check> => {
    const marked = (() => { try { return JSON.parse(readFileSync(UNSUPPORTED_FILE, "utf8")).version as string; } catch { return null; } })();
    if (marked && marked === (await versionOf())) { lastUnsupported = marked; return { reading: null, error: null, unsupported: marked }; }
    lastUnsupported = null;
    const r = await run(USAGE_ARGS, 30_000);
    const j = lastJson(r.out);
    if (j && j.local_command !== "usage" && (Number(j.num_turns) > 0 || Number(j.total_cost_usd) > 0)) {
      // this Claude Code doesn't do /usage itself: don't ask again until it's updated
      const version = await versionOf();
      try { writeFileSync(UNSUPPORTED_FILE, JSON.stringify({ version, at: new Date().toISOString() })); } catch {}
      lastUnsupported = version;
      return { reading: null, error: null, unsupported: version };
    }
    const said = String(j?.result ?? "");
    const limits = j && !j.is_error ? readLimits(said) : [];
    if (limits.length) {
      const reading = { at: new Date().toISOString(), limits };
      keep(reading); lastError = null;
      watch.observe("claude", true); // the limits come from Anthropic with the sign-in: it works
      return { reading, error: null, unsupported: null };
    }
    const error = (said || r.err.trim().split("\n").filter(Boolean).at(-1) || (r.code === null ? "Claude Code took too long" : `claude exited ${r.code}`)).replace(/\s+/g, " ").slice(0, 300);
    lastError = { at: new Date().toISOString(), message: error };
    if (j?.is_error) watch.observe("claude", false, error); // only a sign-in error counts
    return { reading: null, error, unsupported: null };
  })().catch((e) => ({ reading: null, error: String(e?.message ?? e).slice(0, 300), unsupported: null }))
    .finally(() => { entry.doneAt = Date.now(); });
  current = entry;
  return entry.p;
}

const onPath = (bin: string) => bin.includes("/") ? existsSync(bin) : (process.env.PATH ?? "").split(":").some((d) => d && existsSync(join(d, bin)));
// tests: only the stand-in (BWOS_CLAUDE_BIN), never the developer's own Claude Code
const testing = () => process.env.NODE_ENV === "test" && !process.env.BWOS_CLAUDE_BIN;
export const installed = () => !testing() && (!!process.env.BWOS_CLAUDE_BIN || onPath(CLAUDE_BIN));

/** The limits as last read and kept, for a caller that must not start a check (the phone's pages): no CLI is run. */
export const saved = (): Reading | null => (installed() ? lastReading : null);

/** Crew → AI usage: every limit as last read, and the week's line (all models) through the current week. Nothing where
 *  Claude Code isn't installed or has never answered (signed out, say): those OS's pages stay as they were. */
export function overview(fresh = false) {
  if (!installed()) return null;
  if (fresh || !current || (current.doneAt !== null && Date.now() - current.doneAt >= 10 * 60_000)) void check(fresh); // the page shows what's known now
  if (!lastReading && !lastUnsupported) return null;
  const w = lastReading ? headline(lastReading.limits).week : null;
  const resetAt = w?.resetAt ? Date.parse(w.resetAt) : null;
  const history = resetAt === null ? [] : readLines(PLAN_FILE).filter((x: Reading) => Date.parse(x.at) >= resetAt - 7 * DAY)
    .map((x: Reading) => ({ at: x.at, w: headline(x.limits).week })).filter((x) => x.w).map((x) => ({ at: x.at, usedPercent: Math.round(x.w!.used * 100) }));
  return {
    reading: lastReading, error: lastError, unsupported: lastUnsupported,
    weekly: w && resetAt !== null ? { usedPercent: Math.round(w.used * 100), resetAt: Math.round(resetAt / 1000), windowSeconds: 7 * 86_400 } : null,
    history,
  };
}
