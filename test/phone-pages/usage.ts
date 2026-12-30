// Made-up AI usage for the AI usage phone page: a small crew's week as the OS's own collector would have left it
// (data/ai-spend.json), two plans' limits, and the plans paid for. Nothing here is real: the numbers, the models'
// shares and the key-shaped value are invented, and no collector, sign-in or outside service is ever run or asked
// (the stand-in "collector" answers nothing, the Claude stand-in is the Sign-ins tests' own).
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { dayOf } from "../../src/lib/family.ts";
import type { Demo } from "./demo.ts";

export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
export const TZ = "America/Los_Angeles";
const NOW = Date.now(), MIN = 60_000, H = 60 * MIN, DAY = 24 * H;
const iso = (ms: number) => new Date(ms).toISOString();
// Claude Code writes a reset time like "Oct 19, 12:59pm (UTC)"
const utc = (ms: number) => {
  const d = new Date(ms), h = d.getUTCHours();
  return `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCDate()}, ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")}${h < 12 ? "am" : "pm"} (UTC)`;
};
export const SESSION_RESET = Math.ceil((NOW + 2 * H) / MIN) * MIN, WEEK_RESET = Math.ceil((NOW + 4 * DAY) / MIN) * MIN, PLAN_RESET = Math.ceil((NOW + 2 * DAY) / MIN) * MIN;

const cost = (low: number) => ({ low, high: low * 1.6, rateBy: "table", catalogId: "sample" });
const model = (name: string, total: number, low: number | null) => ({ model: name, tokens: { input: total * 0.2, output: total * 0.05, cache_read: total * 0.75, cache_write: 0 }, total, cost: low === null ? null : cost(low) });
const lane = (models: ReturnType<typeof model>[]) => ({ models, tokens: models.reduce((sum, m) => sum + m.total, 0), low: models.reduce((sum, m) => sum + (m.cost?.low ?? 0), 0),
  high: models.reduce((sum, m) => sum + (m.cost?.high ?? 0), 0), complete: true });

/** 70 made-up models for the long list (the first four carry the week's cost). */
export const MODELS = [model("lantern-large", 96_000_000, 212.4), model("lantern-small", 41_500_000, 38.25), model("millbrook-fast", 12_000_000, 6.1), model(`harbor-preview ${FAKE_KEY}`, 800_000, null),
  ...Array.from({ length: 66 }, (_, i) => model(`sample-model-${String(i + 1).padStart(2, "0")}`, 10_000 * (66 - i), 0.5 - i * 0.005))];
const hermes = lane(MODELS), codex = lane([model("lantern-code", 9_200_000, 18.75)]);
const share = (part: number, sessions: number) => ({ tokens: Math.round(hermes.tokens * part), low: hermes.low * part, high: hermes.high * part, sessions });
const daily = Array.from({ length: 30 }, (_, i) => {
  const used = i === 12 ? 0 : 14_000_000 + ((i * 7) % 11) * 1_500_000, low = i === 27 ? 61.4 : used / 1_000_000 * 1.7;
  return { date: dayOf(NOW - (29 - i) * DAY, TZ), models: {}, lanes: used ? { hermes: { tokens: used, low, high: low * 1.6 }, codexCli: { tokens: 400_000, low: 0.9, high: 1.2 } } : {} };
});

export const SPEND = {
  available: true, generatedAt: iso(NOW - 6 * MIN), tz: TZ, source: "own", window: { start: iso(NOW - 7 * DAY), end: iso(NOW), days: 7 },
  // the plan the agent's sign-in is on: 91% of its week used (close to its limit), and whose account it is (never shown)
  quota: { error: null, plan: "pro", provider: "openai-codex", account: "alex@example.test", limitReached: false,
    weekly: { usedPercent: 91, resetAt: Math.round(PLAN_RESET / 1000), windowSeconds: 604_800 }, short: { usedPercent: 12, resetAt: Math.round((NOW + 3 * H) / 1000), windowSeconds: 18_000 } },
  hermes: { ...hermes, errors: [], extraProfiles: [], contextTokens: [],
    agents: [{ profile: "default", ...share(0.58, 210) }, { profile: "tomas", ...share(0.3, 64) }, { profile: "priya", ...share(0.12, 1) }] },
  claudeCode: { models: [], tokens: 0, low: 0, high: 0, complete: true, available: false },
  codexCli: { ...codex, available: true },
  devices: [{ id: "laptop", label: "Alex's laptop", generatedAt: iso(NOW - 40 * MIN), sessions: { claudeCode: 9 }, claudeCode: lane([model("lantern-large", 22_000_000, 54.2)]), codexCli: lane([]) }],
  catalog: { ok: true, error: null, source: "sample" }, daily,
};
export const PLANS = [
  { id: "a", name: "Assistant Pro", kind: "monthly", amount: 200 },
  { id: "b", name: "Coding plan", kind: "monthly", amount: 20, note: `Paid yearly. Renewal note ${FAKE_KEY}` },
  { id: "c", name: "Model router", kind: "payg", amount: 0 },
  { id: "d", name: "Speech credit", kind: "prepaid", amount: 50 },
];

/** A made-up OS with a week of AI use. `more` changes what is seeded: `spend: null` is an OS with no agent of its own
 *  and no AI sign-in, so nothing is counted there. */
export const demoWith = (more: { spend?: object | null; plans?: object[]; engines?: boolean } = {}): Demo => ({
  config(cfg, box) {
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }, { id: "priya", name: "Priya" }] };
    cfg.jot = { timezone: TZ };
    // `engines`: this OS also makes pictures on a Google plan and clips on a Grok sign-in (stand-ins that answer nothing)
    if (more.engines) cfg.studio = { ...cfg.studio, google: { bin: join(box.dir, "fake", "agy"), brain: join(box.dir, "fake", "brain") }, video: { xai: {} } };
  },
  seed(box) {
    const data = join(box.dir, "data"), fake = join(box.dir, "fake"), home = join(box.dir, "hermes");
    for (const dir of [data, fake, home, join(box.dir, "home")]) mkdirSync(dir, { recursive: true });
    if (more.engines) {
      writeFileSync(join(fake, "agy"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      // the Google plan's limits as last read, and what the OS made on it
      writeFileSync(join(data, "google-plan.jsonl"), JSON.stringify({ at: iso(NOW - 9 * MIN), groups: [
        { name: "Gemini Models", buckets: [{ window: "weekly", name: "Weekly Limit Remaining", left: 0.04, resetAt: iso(WEEK_RESET) }, { window: "5h", name: "Five Hour Limit Remaining", left: 0.92, resetAt: iso(SESSION_RESET) }] },
        { name: "Other models", buckets: [{ window: "weekly", name: "Weekly Limit Remaining", left: 1, resetAt: null }] }] }) + "\n");
      writeFileSync(join(data, "google-runs.jsonl"), [1, 2, 20].map((days) => JSON.stringify({ at: iso(NOW - days * DAY), what: "studio", by: "owner", ok: true, images: 3, model: "sample", tokens: null })).join("\n") + "\n");
      // clips made on the Grok sign-in
      mkdirSync(join(data, "video"), { recursive: true });
      writeFileSync(join(data, "video", "jobs.json"), JSON.stringify([2, 3, 4, 12].map((days, i) => ({ id: `clip-${i}`, engine: "xai", status: "done", seconds: 8, by: "", createdAt: iso(NOW - days * DAY), endedAt: iso(NOW - days * DAY) }))));
      // another machine's agents, as the morning usage report listed them
      mkdirSync(join(home, "cron", "output", "j1"), { recursive: true });
      writeFileSync(join(home, "cron", "jobs.json"), JSON.stringify({ jobs: [{ id: "j1", script: "daily_ai_usage_snapshot.py" }] }));
      writeFileSync(join(home, "cron", "output", "j1", "2026-11-26_15-00-40.md"), ["# Cron Job: Daily AI usage snapshot", "", "**Run Time:** 2026-11-26 15:00:40", "", "**Remote Hermes fleet (not priced)**",
        "- millbrook-bot: 53.6M tokens; `sample/lantern-large`.", "", "**Claude Code CLI**", "- nothing"].join("\n"));
    }
    const spend = more.spend === undefined ? SPEND : more.spend;
    if (spend) writeFileSync(join(home, "state.db"), ""); // "an agent lives here", so the OS shows what was last counted
    if (spend) writeFileSync(join(data, "ai-spend.json"), JSON.stringify(spend));
    writeFileSync(join(data, "usage-plans.json"), JSON.stringify(more.plans ?? PLANS));
    // Claude's limits as the stand-in CLI answers them (42% of the session, 27% of the week), already read once
    writeFileSync(join(fake, "claude.session-reset"), utc(SESSION_RESET));
    writeFileSync(join(fake, "claude.week-reset"), utc(WEEK_RESET));
    writeFileSync(join(fake, "claude.fable-reset"), utc(WEEK_RESET));
    if (spend) writeFileSync(join(data, "claude-plan.jsonl"), JSON.stringify({ at: iso(NOW - 4 * MIN), limits: [
      { name: "Current session", window: "session", scope: null, used: 0.42, resets: null, resetAt: iso(SESSION_RESET) },
      { name: "This week (all models)", window: "weekly", scope: "all models", used: 0.27, resets: null, resetAt: iso(WEEK_RESET) },
      { name: "This week (Fable)", window: "weekly", scope: "Fable", used: 0, resets: null, resetAt: iso(WEEK_RESET) },
    ] }) + "\n");
  },
  env: (box) => ({ HOME: join(box.dir, "home"), TZ: "UTC", BWOS_HERMES_HOME: join(box.dir, "hermes"), BWOS_HERMES_SCRIPTS: join(box.dir, "none"), OPENROUTER_API_KEY: "",
    BWOS_SPEND_PY: "false", // the collector's stand-in: it answers nothing, so what was seeded stays
    ...(more.spend === null ? {} : { BWOS_CLAUDE_BIN: resolve(import.meta.dirname, "..", "fixtures", "fake-signin-cli.mjs"), BWOS_CODEX_BIN: resolve(import.meta.dirname, "..", "fixtures", "fake-signin-cli.mjs"),
      FAKE_SIGNIN_DIR: join(box.dir, "fake"), CODEX_HOME: join(box.dir, "codex-home"), XAI_API_KEY: "" }) }),
});
export const demo = demoWith();
