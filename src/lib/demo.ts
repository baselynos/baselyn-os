// Demo mode: realistic but fake data so the OS can be recorded / screenshotted for the website without leaking anything private.
import type { Agent, Approval, ApprovalsData, Ask, AsksData, Notice, NoticeDevice, SchedData, SchedItem } from "./api";
import { Agent as AgentLabel, INSTANCE, PRODUCT, STOCK } from "./instance.ts";

const now = Date.now();
const iso = (minsAgo: number) => new Date(now - minsAgo * 60_000).toISOString();

// On anyone else's OS the sample crew is theirs: as many agents as it has (one, two…), by their own names, doing
// everyday things. The owner's five keep their own samples.
const EVERYDAY = ["Turning this week's notes into a study plan", null, null, null, null];
export const demoAgents: Agent[] = STOCK ? [
  { id: "mira", name: "Mira", role: "Knowledge / Orchestration", status: "working", currentTask: "Drafting OP-02 run-of-show from the content pipeline", lastActive: iso(1), gateway: "active", activeSessions: 2, blocked: [], lastCompleted: { title: "Weekly council digest", endedAt: iso(42) }, tasksCompleted: 131, totalCost: 0 },
  { id: "apollo", name: "Apollo", role: "Creative / Design", status: "working", currentTask: "Rendering thumbnail variants for OP-01", lastActive: iso(3), gateway: "active", activeSessions: 1, blocked: [], lastCompleted: { title: "Brand kit export pass", endedAt: iso(180) }, tasksCompleted: 44, totalCost: 0 },
  { id: "jade", name: "Jade", role: "Research / Frontier Intel", status: "available", currentTask: null, lastActive: iso(26), gateway: "active", activeSessions: 0, blocked: [], lastCompleted: { title: "Frontier lab scan — this week", endedAt: iso(26) }, tasksCompleted: 58, totalCost: 0 },
  { id: "otto", name: "Otto", role: "Ops / Home", status: "available", currentTask: null, lastActive: iso(9), gateway: "active", activeSessions: 0, blocked: [], lastCompleted: { title: "Backup verification (NAS)", endedAt: iso(9) }, tasksCompleted: 72, totalCost: 0 },
  { id: "vulcan", name: "Vulcan", role: "Engineering / Architecture", status: "blocked", currentTask: null, lastActive: iso(95), gateway: "active", activeSessions: 0, blocked: ["TASK-DEMO-04"], lastCompleted: { title: "CI runner hardening", endedAt: iso(300) }, tasksCompleted: 19, totalCost: 0 },
] : (INSTANCE.profiles.length ? INSTANCE.profiles.slice(0, 5) : [{ id: "default", name: AgentLabel }]).map((p, i) => ({
  id: i === 0 ? INSTANCE.agentId : p.id, name: p.name, role: "Hermes agent", status: i === 0 ? "working" : "available",
  currentTask: EVERYDAY[i] ?? null, lastActive: iso([1, 3, 26, 9, 95][i] ?? 10), gateway: "active", activeSessions: i === 0 ? 2 : i === 1 ? 1 : 0, blocked: [],
  lastCompleted: { title: i === 0 ? "Reminder list for the week" : "Tidied the reading list", endedAt: iso([42, 180, 26, 9, 300][i] ?? 60) },
  tasksCompleted: [131, 44, 58, 72, 19][i] ?? 12, totalCost: 0,
}));

// Services view in demo mode: generic hosts only; no real domains or IPs on camera.
const upCheck = (ms: number, code = 200) => ({ up: true, code, ms });
export const demoServices = {
  checkedAt: new Date(now).toISOString(),
  groups: [
    { id: "core", name: "Agent host", host: "10.0.0.13 · VM", note: "Agent fleet and this OS.", services: [
      { name: PRODUCT, desc: "This command center", url: "https://os.home.example", lan: upCheck(41, 303), web: null },
      { name: "Agent dashboard", desc: "Fleet web dashboard", url: "https://agents.home.example", lan: upCheck(55, 302), web: null },
    ] },
    { id: "ai", name: "GPU box", host: "10.0.0.8 · AI VM", note: "Local models and search.", services: [
      { name: "Open WebUI", desc: "Chat with local models", url: "https://ai.home.example", lan: upCheck(38), web: null },
      { name: "SearXNG", desc: "Private web search", url: "https://search.home.example", lan: upCheck(77), web: null },
      { name: "Ollama", desc: "Local model API", url: "http://10.0.0.8:11434", tags: ["api"], lan: upCheck(22), web: null },
    ] },
    { id: "nas", name: "NAS", host: "10.0.0.9 · storage", note: "Storage and family apps.", services: [
      { name: "Vaultwarden", desc: "Passwords", url: "http://10.0.0.9:8080", public: "https://vault.example.com", lan: upCheck(128), web: upCheck(620) },
      { name: "Nextcloud", desc: "Files and sync", url: "http://10.0.0.9:9001", public: "https://cloud.example.com", lan: upCheck(61, 302), web: upCheck(810, 302) },
      { name: "Jellyfin", desc: "Movies and TV", url: "https://jelly.home.example", lan: upCheck(65, 302), web: null },
    ] },
    { id: "net", name: "Network", host: "Router, hypervisor, DNS", note: "Admin consoles.", services: [
      { name: "Firewall", desc: "Router admin", url: "https://fire.home.example", lan: upCheck(176), web: null },
      { name: "Hypervisor", desc: "VM host", url: "https://pve.home.example", lan: upCheck(127), web: null },
      { name: "3D printer", desc: "Only on while printing", url: "http://printer.home.example", lan: { up: false, code: null, ms: 5000, error: "timed out" }, web: null },
    ] },
  ],
};

// Crew → Usage in demo mode: a plausible month of 7-day snapshots, nothing real.
// Usage → AI spend in demo mode: made-up numbers in the shape server/ai-spend.ts gives (no real usage on screen)
// Crew → AI usage → Google (Antigravity), where Google images are on: made-up limits and Studio counts
export function demoGoogleUsage() {
  const hour = 3_600_000, reset = now + 5.4 * 24 * hour, start = reset - 7 * 24 * hour;
  const iso = (t: number) => new Date(t).toISOString();
  const history = Array.from({ length: 14 }, (_, i) => ({ at: iso(start + (i + 1) * 9 * hour), usedPercent: Math.min(31, Math.round(i * 2.3)) })).filter((x) => Date.parse(x.at) <= now);
  const used = history.at(-1)?.usedPercent ?? 0;
  const groups = [
    { name: "Gemini Models", buckets: [{ window: "weekly", name: "Weekly Limit Remaining", left: 1 - used / 100, resetAt: iso(reset) }, { window: "5h", name: "Five Hour Limit Remaining", left: 0.92, resetAt: iso(now + 3 * hour) }] },
    { name: "Claude and GPT models", buckets: [{ window: "weekly", name: "Weekly Limit Remaining", left: 1, resetAt: iso(reset + 9 * hour) }, { window: "5h", name: "Five Hour Limit Remaining", left: 1, resetAt: iso(now + 4 * hour) }] },
    { name: "Gemini 4 Argon", buckets: [{ window: "weekly", name: "Gemini 4 Argon Weekly Limit", left: 0.97, resetAt: iso(reset) }] },
  ];
  const tokens = (k: number) => ({ input: 61_000 * k, output: 900 * k, thinking: 4_200 * k, cacheRead: 22_000 * k });
  const p1 = STOCK ? "mira" : INSTANCE.agentId, p2 = STOCK ? "apollo" : INSTANCE.profiles[1]?.id;
  return {
    reading: { at: iso(now - 6 * 60_000), groups }, error: null,
    weekly: { usedPercent: used, resetAt: Math.round(reset / 1000), windowSeconds: 7 * 86_400 }, history,
    last7: { images: 18, takes: 19, failed: 1, tests: 2, by: p2 ? { owner: 11, [p1]: 5, [p2]: 2 } : { owner: 11, [p1]: 7 }, tokens: tokens(21) },
    last30: { images: 42, takes: 45, failed: 3, tests: 5, by: p2 ? { owner: 26, [p1]: 12, [p2]: 4 } : { owner: 26, [p1]: 16 }, tokens: tokens(50) },
  };
}

// Crew → AI usage → Claude: made-up plan limits
export function demoClaudeUsage() {
  const hour = 3_600_000, reset = now + 3.6 * 24 * hour, start = reset - 7 * 24 * hour, iso = (t: number) => new Date(t).toISOString();
  const history = Array.from({ length: 16 }, (_, i) => ({ at: iso(start + (i + 1) * 6 * hour), usedPercent: Math.round(i * 3.1) })).filter((x) => Date.parse(x.at) <= now);
  const used = (history.at(-1)?.usedPercent ?? 0) / 100;
  return {
    reading: { at: iso(now - 4 * 60_000), limits: [
      { name: "Current session", window: "session" as const, scope: null, used: 0.38, resets: "Oct 19, 12:59pm", resetAt: iso(now + 2.2 * hour) },
      { name: "This week (all models)", window: "weekly" as const, scope: "all models", used, resets: null, resetAt: iso(reset) },
      { name: "This week (Fable)", window: "weekly" as const, scope: "Fable", used: 0.04, resets: null, resetAt: iso(reset) },
    ] },
    error: null, unsupported: null,
    weekly: { usedPercent: Math.round(used * 100), resetAt: Math.round(reset / 1000), windowSeconds: 7 * 86_400 }, history,
  };
}

// Crew → AI usage → xAI (Grok), where Studio → Video's xAI engine is on: made-up clip counts
export const demoXaiUsage = () => ({
  last7: { clips: 4, seconds: 38, failed: 0, by: { owner: 4 } }, last30: { clips: 11, seconds: 103, failed: 1, by: { owner: 9, [STOCK ? "mira" : INSTANCE.agentId]: 2 } },
  allowance: "xAI publishes no allowance for a SuperGrok sign-in, so how much is left can't be shown.",
});

export const demoUsage = (() => {
  const day = 86_400_000, tz = "America/Los_Angeles";
  const T = (input: number, output: number, cache_read: number) => ({ input, output, cache_read, cache_write: 0 });
  const daily = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(now - (29 - i) * day), w = 1 + 0.45 * Math.sin(i / 2.7), dow = d.getDay() === 0 || d.getDay() === 6 ? 0.55 : 1;
    const sol = Math.round(70e6 * w * dow), astra = Math.round(20e6 * (1.4 - w * 0.4) * dow), luna = Math.round(8e6 * dow), cli = i % 4 === 0 ? 300_000 : 0;
    const models: Record<string, { tokens: number; low: number; high: number; priced: boolean }> = {
      "gpt-6-sol": { tokens: sol, low: sol * 0.000_000_34, high: sol * 0.000_000_66, priced: true },
      "gpt-6-astra-900k": { tokens: astra, low: astra * 0.000_001_6, high: astra * 0.000_003_2, priced: true },
      "gpt-6-luna": { tokens: luna, low: luna * 0.000_000_12, high: luna * 0.000_000_2, priced: true },
      ...(cli ? { "gpt-5.6-terra": { tokens: cli, low: cli * 0.000_001, high: cli * 0.000_001_4, priced: true } } : {}),
    };
    const sum = (k: "tokens" | "low" | "high", only?: string[]) => Object.entries(models).filter(([m]) => !only || only.includes(m)).reduce((a, [, v]) => a + v[k], 0);
    const hermes = ["gpt-6-sol", "gpt-6-astra-900k", "gpt-6-luna"];
    return { date: d.toLocaleDateString("en-CA", { timeZone: tz }), models,
      lanes: { hermes: { tokens: sum("tokens", hermes), low: sum("low", hermes), high: sum("high", hermes) }, codexCli: { tokens: cli, low: cli * 0.000_001, high: cli * 0.000_001_4 } } };
  });
  const last7 = daily.slice(-7);
  const tot = (m: string, k: "tokens" | "low" | "high") => last7.reduce((a, x) => a + (x.models[m]?.[k] ?? 0), 0);
  const row = (m: string, split: [number, number, number]) => ({ model: m, tokens: T(...split.map((f) => Math.round(tot(m, "tokens") * f)) as [number, number, number]), total: tot(m, "tokens"), cost: { low: tot(m, "low"), high: tot(m, "high"), rateBy: "table", catalogId: `openai/${m}` } });
  const models = [row("gpt-6-sol", [0.18, 0.02, 0.8]), row("gpt-6-astra-900k", [0.2, 0.03, 0.77]), row("gpt-6-luna", [0.3, 0.05, 0.65])];
  const lane = (ms: any[]) => ({ models: ms, tokens: ms.reduce((a, m) => a + m.total, 0), low: ms.reduce((a, m) => a + m.cost.low, 0), high: ms.reduce((a, m) => a + m.cost.high, 0), complete: true });
  const hermes = lane(models), cliRow = row("gpt-5.6-terra", [0.4, 0.1, 0.5]);
  const share = (f: number) => ({ tokens: Math.round(hermes.tokens * f), low: hermes.low * f, high: hermes.high * f });
  const reset = Math.floor((now + 3.2 * day) / 1000);
  const quotaHistory = Array.from({ length: 16 }, (_, i) => ({ at: new Date(now - (3.8 - i * 0.25) * day).toISOString(), usedPercent: Math.round(4 + i * 2.6), resetAt: reset }));
  const demoHermesAgents = STOCK
    ? [{ profile: "mira/default", ...share(0.62), sessions: 210 }, { profile: "otto", ...share(0.21), sessions: 160 }, { profile: "jade", ...share(0.12), sessions: 34 }, { profile: "apollo", ...share(0.05), sessions: 6 }]
    : (() => {
      const list = INSTANCE.profiles.length ? INSTANCE.profiles.slice(0, 4) : [{ id: "default", name: AgentLabel }];
      const weights = [0.62, 0.21, 0.12, 0.05].slice(0, list.length);
      const sumW = weights.reduce((a, b) => a + b, 0);
      const sess = [210, 160, 34, 6];
      return list.map((p, i) => ({ profile: p.id, ...share(weights[i] / sumW), sessions: sess[i] ?? 10 }));
    })();
  return {
    spend: {
      available: true, generatedAt: new Date(now - 6 * 60_000).toISOString(), tz,
      window: { start: new Date(now - 7 * day).toISOString(), end: new Date(now).toISOString(), days: 7 },
      quota: { error: null, plan: "pro", weekly: { usedPercent: quotaHistory.at(-1)!.usedPercent, resetAt: reset, windowSeconds: 604_800 }, short: null, limitReached: false },
      hermes: { ...hermes, errors: [], extraProfiles: STOCK ? ["vulcan"] : [],
        agents: demoHermesAgents,
        contextTokens: [] },
      claudeCode: { models: [], tokens: 0, low: 0, high: 0, complete: true, available: false },
      codexCli: { ...lane([cliRow]), available: true },
      rates: { "gpt-6-sol": { catalogId: "openai/gpt-6-sol", by: "table", input: 2, output: 10, cache_read: 0.2, cache_write: 2.5 },
        "gpt-6-astra-900k": { catalogId: "openai/gpt-6-astra", by: "table", input: 10, output: 50, cache_read: 1, cache_write: 12.5 },
        "gpt-6-luna": { catalogId: "openai/gpt-6-luna", by: "table", input: 0.5, output: 2, cache_read: 0.05, cache_write: 0.6 },
        "gpt-5.6-terra": { catalogId: "openai/gpt-5.6-terra", by: "table", input: 3, output: 12, cache_read: 0.3, cache_write: 3.75 } },
      catalog: { ok: true, error: null, source: "https://openrouter.ai/api/v1/models" },
      daily,
    },
    fleet: STOCK
      ? { asOf: new Date(now - 9 * 3_600_000).toISOString(), rows: [{ label: "remote-bot", tokens: 41_200_000, route: "openai-codex/gpt-6.1-sol", low: 61.4, high: 61.4 }], note: null }
      : { asOf: null, rows: [], note: null },
    quotaHistory,
    plans: [
      { id: "a", name: "Assistant Pro", kind: "monthly", amount: 200 },
      { id: "b", name: "Coding plan", kind: "monthly", amount: 200 },
      { id: "c", name: "Model router", kind: "payg", amount: 0, note: "Pay as you go" },
      { id: "d", name: "Speech-to-text credit", kind: "prepaid", amount: 50, note: "Prepaid credit" },
    ],
    openrouter: { ok: true, error: null, usageTotal: 41.2, usageDaily: 0.4, usageWeekly: 3.1, usageMonthly: 12.7, limit: null, limitRemaining: null, credits: 50, creditsUsed: 41.2 },
    run: { running: false, startedAt: null, endedAt: new Date(now - 6 * 60_000).toISOString(), error: null },
    canRefresh: false,
  };
})();
// Command's "AI spend · 7 days" card in demo mode
export const demoSpendSummary = (() => {
  const s = demoUsage.spend;
  return { available: true, generatedAt: s.generatedAt, hermes: { low: s.hermes.low, high: s.hermes.high, tokens: s.hermes.tokens, complete: true },
    claudeCode: { low: 0, high: 0, tokens: 0, complete: true, available: false }, codexCli: { low: s.codexCli.low, high: s.codexCli.high, tokens: s.codexCli.tokens, complete: true, available: true },
    total: { low: s.hermes.low + s.codexCli.low, high: s.hermes.high + s.codexCli.high }, quota: s.quota };
})();

// Crew → Schedules in demo mode: a made-up crew's week (no real job names, channels or prompts). Times are this
// browser's clock, computed at call time so the timeline always has a "now".
export function demoSchedules(): SchedData {
  const t = Date.now(), H = 3_600_000, W = 7 * 24 * H, iso = (ms: number) => new Date(ms).toISOString();
  const daily = (h: number, m: number, days = [0, 1, 2, 3, 4, 5, 6]) => {
    const out: string[] = [], d = new Date(t);
    d.setHours(h, m, 0, 0);
    for (let i = 0; i < 9; i++, d.setDate(d.getDate() + 1)) if (+d > t && +d <= t + W && days.includes(d.getDay())) out.push(iso(+d));
    return out;
  };
  const every = (ms: number, phase = 0) => { const out: string[] = []; for (let x = t - ((t - phase) % ms) + ms; x <= t + W && out.length < 400; x += ms) out.push(iso(x)); return out; };
  const discord = (name: string) => [{ kind: "discord", label: `Discord · #${name}`, detail: "Demo HQ", raw: "discord:1" }];
  const p0 = INSTANCE.profiles[0] ?? { id: "default", name: AgentLabel };
  const p1 = INSTANCE.profiles[1] ?? p0, p2 = INSTANCE.profiles[2] ?? p0, p3 = INSTANCE.profiles[3] ?? p0;
  const base: SchedItem = {
    source: "hermes", id: "", name: "", agent: STOCK ? "Mira" : p0.name, profile: STOCK ? "default" : p0.id, store: STOCK ? "default" : p0.id, kind: "agent",
    schedule: { kind: "cron", text: "", human: "", tz: "UTC" }, state: "active", pausedAt: null, pausedReason: null, health: "ok",
    nextRunAt: null, lastRunAt: iso(t - 5 * H), late: false, lateBySec: null, lastStatus: "ok", lastError: null, deliveryError: null, failureStreak: 0, note: null,
    deliver: discord("daily-brief"), onFailure: [], model: "frontier-large", provider: "demo", modelNote: null, script: null, skills: [], toolsets: [],
    prompt: "Summarize what changed overnight and what needs a decision today.", workdir: null, createdAt: iso(t - 40 * 24 * H),
    runsDone: 38, runsLimit: null, outputs: 30, upcoming: [], upcomingCut: false, everyMs: null,
  };
  const mk = (p: Partial<SchedItem>): SchedItem => { const i = { ...base, ...p }; return { ...i, nextRunAt: i.state === "active" ? i.upcoming[0] ?? null : null }; };
  const items: SchedItem[] = [
    mk({ id: "default.a1", name: "Morning brief", schedule: { kind: "cron", text: "0 14 * * *", human: "Every day at 7:00 AM", tz: "UTC" }, upcoming: daily(7, 0) }),
    mk({ id: "default.a2", name: "Council sweep", kind: "script", model: null, provider: null, script: "council_sweep.py", schedule: { kind: "interval", text: "every 60m", human: "Every hour", tz: null },
      upcoming: every(H, 17 * 60_000), everyMs: H, health: "failing", lastStatus: "error", failureStreak: 2, lastError: "Ledger folder not found (is the share mounted?)", deliver: [{ kind: "local", label: "Saved on the VM only", detail: null, raw: "local" }] }),
    mk({ id: "default.a3", name: "Research digest", ...(STOCK ? { agent: "Jade", profile: "jade" } : { agent: p2.name, profile: p2.id }), schedule: { kind: "cron", text: "0 15 * * *", human: "Every day at 8:00 AM", tz: "UTC" }, upcoming: daily(8, 0), deliver: discord("research-digest") }),
    mk({ ...(STOCK ? { id: "jade.a4", agent: "Jade", profile: "jade", store: "jade" } : { id: `${p2.id}.a4`, agent: p2.name, profile: p2.id, store: p2.id }), name: "Weekly reading list", state: "paused", pausedAt: iso(t - 30 * H), pausedReason: "Waiting on a new source list", schedule: { kind: "cron", text: "0 16 * * 5", human: "Fridays at 9:00 AM", tz: "UTC" } }),
    mk({ id: "default.a5", name: "Inbox triage", ...(STOCK ? { agent: "Otto", profile: "otto" } : { agent: p3.name, profile: p3.id }), kind: "script", model: null, provider: null, script: "inbox_triage.py", schedule: { kind: "interval", text: "every 30m", human: "Every 30 minutes", tz: null }, upcoming: every(30 * 60_000, 4 * 60_000), everyMs: 30 * 60_000, deliver: discord("home-admin") }),
    mk({ ...(STOCK ? { id: "otto.a6", agent: "Otto", profile: "otto", store: "otto" } : { id: `${p3.id}.a6`, agent: p3.name, profile: p3.id, store: p3.id }), name: "Weekly money review", schedule: { kind: "cron", text: "0 18 * * 0", human: "Sundays at 6:00 PM", tz: "America/Los_Angeles" }, upcoming: daily(18, 0, [0]), deliver: discord("money") }),
    mk({ id: "default.a7", name: "Thumbnail variants", ...(STOCK ? { agent: "Apollo", profile: "apollo" } : { agent: p1.name, profile: p1.id }), schedule: { kind: "cron", text: "0 17 * * 1-5", human: "Weekdays at 10:00 AM", tz: "UTC" }, upcoming: daily(10, 0, [1, 2, 3, 4, 5]), deliver: discord("design") }),
    mk({ id: "default.a8", name: "Backup verify", ...(STOCK ? { agent: "Vulcan", profile: "vulcan" } : { agent: p1.name, profile: p1.id }), kind: "script", model: null, provider: null, script: "verify_backups.sh", schedule: { kind: "cron", text: "0 9 * * *", human: "Every day at 2:00 AM", tz: "UTC" },
      upcoming: daily(2, 0), deliveryError: "Discord 403: Missing Access", deliver: discord("homelab-health") }),
    mk({ id: "library-capture", source: "os", name: "Library capture", agent: "Baselyn OS", profile: null, store: null, kind: "loop", model: null, provider: null, schedule: { kind: "every", text: "60 s", human: "Every minute", tz: null },
      upcoming: every(60_000), upcomingCut: true, everyMs: 60_000, lastRunAt: iso(t - 20_000), deliver: [{ kind: "none", label: "This server (its log)", detail: null, raw: "" }], prompt: "Copies new agent images into the Library inbox", note: "nothing new", outputs: null }),
    mk({ id: "system.logrotate.timer", source: "system", name: "Rotate log files", agent: "System · timers", profile: null, store: null, kind: "timer", model: null, provider: null, schedule: { kind: "calendar", text: "*-*-* 00:00:00", human: "Every day at 5:00 PM", tz: "UTC" },
      upcoming: daily(17, 0), deliver: [{ kind: "none", label: "systemd journal", detail: null, raw: "" }], prompt: null, outputs: null }),
  ];
  return {
    now: iso(t), tz: "UTC", tzLabel: "", fetchedAt: iso(t), error: null, items,
    sources: [{ id: "hermes", label: "Hermes cron", count: 8, error: null, where: "demo", stores: [] }, { id: "system", label: "System timers", count: 1, error: null }, { id: "os", label: "This server", count: 1, error: null }],
  };
}

// Approvals in demo mode: made-up requests on made-up services, never a real command or path.
export function demoApprovals(): ApprovalsData {
  const t = Date.now(), S = 1000, M = 60 * S;
  const leadName = STOCK ? "Mira" : AgentLabel, leadId = STOCK ? "mira" : INSTANCE.agentId;
  const a = (n: number, o: Partial<Approval> & { created: number; title: string; command: string; why: string; impact: string }): Approval => ({
    id: `OA-0DE${String(n).padStart(21, "0")}`, agent: leadName, agentId: leadId, expires: o.created + 10 * M, imessageAt: o.created + 5 * M,
    discord: "sent", discordNote: null, imessage: null, imessageNote: null, status: "pending", outcome: "waiting", where: null,
    answeredAt: null, pickedUp: null, live: true, truncated: false, chat: null, lasts: null,
    preview: `Action: ${o.title}.\nImpact: ${o.impact}\nWhy this paused: ${o.why}\nExact command (secrets redacted):\n    ${o.command}`,
    details: `Approval details\nRequested operations: ${o.title}.\nImpact: ${o.impact}\nWhy this paused: ${o.why}\nExact command (secrets redacted):\n    ${o.command}\nRecovery/backup: unknown unless the command itself shows one.`,
    ...o,
  });
  const done = (n: number, ago: number, took: number | null, o: Partial<Approval> & { title: string; command: string; why: string; impact: string }) => {
    const created = t - ago;
    return a(n, { created, answeredAt: took === null ? null : created + took, pickedUp: took === null ? null : created + took + 2 * S, live: null, ...o });
  };
  return {
    now: t, error: null,
    status: { state: "on", on: true, agent: leadName, profile: "default", mode: "smart", timeout: 600, transport: "owner-action-center", pluginEnabled: true,
      message: `On: ${leadName} asks on Discord first, texts you at 5 min, and anything unanswered is denied at 10 min.`, store: { dir: "", exists: true } },
    // The owner's are a server's; on anyone else's OS they're the kind a shop's agent asks about
    pending: STOCK ? [
      a(2, { created: t - 5.5 * M, imessage: "sent", title: "Delete /tmp/demo-cache", command: "rm -rf /tmp/demo-cache/renders", why: "Free up space before the next render", impact: "data deletion" }),
      a(1, { created: t - 70 * S, title: "Restart demo-worker", command: "systemctl --user restart demo-worker.service", why: "Load the new render settings", impact: "service availability" }),
    ] : [
      a(2, { created: t - 5.5 * M, imessage: "sent", title: "Send the spring menu to the print shop", command: "send-email --to orders@printshop.example --attach spring-menu.pdf", why: "They need it by Friday to print 200 copies", impact: "sends a file outside this computer" }),
      a(1, { created: t - 70 * S, title: "Delete last year's draft flyers", command: "rm -r ~/drafts/flyers-last-year", why: "You asked for more room on the drive", impact: "data deletion" }),
    ],
    history: STOCK ? [
      done(3, 50 * M, 38 * S, { status: "consumed_approved", outcome: "approved", where: "discord", title: "Update system packages", command: "sudo apt-get upgrade -y", why: "Weekly patch window", impact: "packages/network" }),
      done(4, 3 * 60 * M, 5 * M + 20 * S, { status: "consumed_denied", outcome: "denied", where: "imessage", imessage: "sent", title: "Contact a network target [address withheld]", command: "curl -X POST https://demo.example/api/publish", why: "Publish the draft post", impact: "network/remote effects; some effects could not be classified" }),
      done(5, 26 * 60 * M, null, { status: "expired", outcome: "expired", imessage: "sent", title: "Restart demo-queue", command: "systemctl --user restart demo-queue.service", why: "Queue looked stuck", impact: "service availability" }),
      done(6, 2 * 24 * 60 * M, 12 * S, { status: "consumed_approved", outcome: "approved", where: "os", title: "Create /tmp/demo-export", command: "mkdir -p /tmp/demo-export", why: "Stage the export", impact: "None identified by the command projection." }),
    ] : [
      done(3, 50 * M, 38 * S, { status: "consumed_approved", outcome: "approved", where: "discord", title: "Update this computer's software", command: "sudo apt-get upgrade -y", why: "The weekly update", impact: "packages/network" }),
      done(4, 3 * 60 * M, 5 * M + 20 * S, { status: "consumed_denied", outcome: "denied", where: "imessage", imessage: "sent", title: "Post the weekend hours", command: "post-update --to website --file weekend-hours.md", why: "The hours change on Saturday", impact: "network/remote effects" }),
      done(5, 26 * 60 * M, null, { status: "expired", outcome: "expired", imessage: "sent", title: "Restart the photo sorter", command: "systemctl --user restart photo-sorter.service", why: "It looked stuck", impact: "service availability" }),
      done(6, 2 * 24 * 60 * M, 12 * S, { status: "consumed_approved", outcome: "approved", where: "os", title: "Make a folder for the new photos", command: "mkdir -p ~/photos/spring", why: "The photographer sent 40 pictures", impact: "None identified by the command projection." }),
    ],
  };
}

// Asks in demo mode: a made-up go on a made-up service and a made-up question; answers stay on screen. On anyone else's
// OS every ask comes from its own agent (Alix, Atlas…), never the owner's crew.
export function demoAsks(): AsksData {
  const t = Date.now();
  const ago = (m: number) => new Date(t - m * 60_000).toISOString();
  const own = { agent: INSTANCE.profiles[0]?.name ?? "Your agent", agentId: INSTANCE.agentId, profile: INSTANCE.agentProfile };
  const k = (o: Partial<Ask> & Pick<Ask, "id" | "agent" | "agentId" | "kind" | "title" | "created">): Ask => ({
    profile: o.agentId, detail: "", task: null, choices: [], discord: null, status: "waiting", answer: null, answeredAt: null, note: null, closedAt: null, ...o,
  });
  return {
    now: t,
    waiting: [
      // (somebody else's OS: things anyone would be asked, no commands on screen)
      ...(STOCK ? [
        k({ id: "ASK-0DE00001", agent: "Otto", agentId: "otto", kind: "go", task: "TASK-DEMO-01", created: ago(4), title: "Restart demo-worker to load the new render settings",
          detail: "Command: systemctl --user restart demo-worker.service\nChanges: the worker stops for about 5 seconds; queued renders wait.\nRoll back: restore demo-worker.conf.bak and restart again." }),
        k({ id: "ASK-0DE00002", agent: "Jade", agentId: "jade", kind: "question", created: ago(22), title: "The tasking says \"Demo portals\". I found \"Demo Credentials\". Use that one?",
          detail: "Best guess: Demo Credentials is the shared one; it holds the two sample portal logins.", choices: ["Use Demo Credentials", "No, wait for the right one"] }),
      ] : [
        k({ id: "ASK-0DE00001", ...own, kind: "go", created: ago(4), title: "Send the spring flyer to the print shop",
          detail: "200 copies, ready Friday.\nNothing is paid until you see their bill." }),
        k({ id: "ASK-0DE00002", ...own, kind: "question", created: ago(22), title: "Which picture goes on the front page?",
          detail: "I'd go with the storefront. It's the sharpest one.", choices: ["The storefront", "The team picture"] }),
      ]),
    ],
    recent: [
      k({ id: "ASK-0DE00003", ...(STOCK ? { agent: "Mira", agentId: "mira", profile: "default" } : own), kind: "go", created: ago(180), title: "Send the sample newsletter draft", status: "answered", answer: "go", answeredAt: ago(176) }),
      k({ id: "ASK-0DE00004", ...(STOCK ? { agent: "Otto", agentId: "otto" } : own), kind: "go", created: ago(26 * 60), title: "Update the demo queue service", status: "closed", note: "Approved on Discord", closedAt: ago(26 * 60 - 3) }),
    ],
  };
}

// Notifications in demo mode: made up, so the bell and Settings → Notifications can be recorded without a real job,
// reminder or device name on screen. Nothing real is shown and no banner appears.
const note = (id: string, category: Notice["category"], title: string, body: string, minsAgo: number, read: boolean, urgency: Notice["urgency"] = "normal", url: string | null = null): Notice =>
  ({ id, category, title, body, url, urgency, createdAt: iso(minsAgo), readAt: read ? iso(minsAgo - 1) : null });
// on anyone else's OS: nothing from the owner's crew, his approvals or his cron jobs
export const demoNotices: Notice[] = !STOCK ? [
  note("d00000000002", "reminders", "Reminder", "Return the library books before Friday", 14, false, "high", "/?jot=remind"),
  note("d00000000007", "school", "Due tomorrow: Chapter 4 Quiz", "BIO 110 · 15 pts", 60, false),
  note("d00000000005", "crew", `${INSTANCE.profiles[0]?.name ?? "Your agent"} replied`, "There's a new answer in your Crew chat.", 180, true),
] : [
  note("d00000000001", "approvals", "Apollo wants your OK", "Publish the OP-01 thumbnail set to the channel?", 2, false, "high"),
  note("d00000000002", "reminders", "Reminder", "Call the print shop about the flyer proofs", 14, false, "high", "/?jot=remind"),
  note("d00000000003", "crons", "Nightly backup check failed", "Otto · NAS share didn't answer in 30 s", 48, false, "normal", "/?crew=schedules"),
  note("d00000000004", "studio", "Motion v2 ready", "Lower third for the intro, 6 s, signal yellow", 95, true, "normal", "/?studio=motion"),
  note("d00000000005", "crew", "Mira replied", "There's a new answer in your Crew chat.", 180, true),
  note("d00000000008", "projects", "Sam pinged Harbor Dental", "Finished the reminder email, take a look", 120, false, "normal", "/?project=demo-harbor"),
  note("d00000000006", "system", "Cron is running again", "Jobs are starting on time again.", 400, true, "low", "/?crew=schedules"),
];
const demoPrefs = (crew: "on" | "off"): NoticeDevice["prefs"] => ({ cats: { approvals: "on", reminders: "on", crons: "failures", studio: "on", crew, projects: "pings", system: "on", school: "on" }, quiet: { on: crew === "off", from: "23:00", to: "07:00" } });
export const demoDevices: NoticeDevice[] = [
  { id: "d0000000000a", name: "Chrome on Android (app)", platform: "Android", hash: "", createdAt: iso(60 * 24 * 9), lastOkAt: iso(2), lastFailAt: null, lastError: null, pushes: 41, prefs: demoPrefs("off") },
  { id: "d0000000000b", name: "Chrome on Mac", platform: "Mac", hash: "", createdAt: iso(60 * 24 * 20), lastOkAt: iso(48), lastFailAt: null, lastError: null, pushes: 12, prefs: demoPrefs("on") },
];
