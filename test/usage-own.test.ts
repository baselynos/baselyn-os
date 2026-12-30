// Crew → AI usage on another person's OS (Robin's and Kira's AI spend "linked with their
// subscription"). No Mira usage scripts there: the OS counts its own Hermes agent (scripts/ai_spend_own.py), prices it
// from OpenRouter's catalog by model name, and reads the plan the agent's sign-in is on through Hermes's own reader:
// the plan, whose account it is and the weekly limit. Stand-ins for all three: a fake Hermes home and install, a fake
// launcher, a local price list. Nothing here reaches the network or the developer's own Hermes.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { execFile, execFileSync, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const execFileP = promisify(execFile);
const PY = execFileSync("python3", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();
const now = Date.now() / 1000;
const servers: ChildProcess[] = [];
let prices: Server, catalog = "";
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} ${a} ≈ ${b}`);

// A Hermes home as Hermes keeps it: per-model counters with how each was billed, sessions, and the model its agent runs on.
function hermesHome(dir: string, rows: [number, string, string, number, number, number][]) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "state.db"));
  db.exec("create table session_model_usage (session_id text, model text, billing_provider text, first_seen real, input_tokens int, output_tokens int, cache_read_tokens int, cache_write_tokens int)");
  db.exec("create table sessions (id text, started_at real, input_tokens int, output_tokens int, cache_read_tokens int, cache_write_tokens int)");
  for (const [age, model, via, inp, out, cached] of rows) db.prepare("insert into session_model_usage values ('s',?,?,?,?,?,?,0)").run(model, via, now - age * 86400, inp, out, cached);
  db.prepare("insert into sessions values ('a',?,100,10,0,0)").run(now - 86400);
  db.prepare("insert into sessions values ('b',?,200,20,0,0)").run(now - 2 * 86400);
  db.close();
  writeFileSync(join(dir, "config.yaml"), "model:\n  default: gpt-own\n  provider: openai-codex\n  base_url: https://chatgpt.example.test/backend-api/codex\n  context_length: 900000\nagent:\n  provider: other\n");
}
// A Hermes install with only its account-usage reader, answering as OpenAI's usage API does for a sign-in at its limit.
// The account says how it was asked: read-only (a failed read must never touch the sign-in), for the model's provider.
function hermesInstall(dir: string, plan = "prolite") {
  mkdirSync(join(dir, "agent"), { recursive: true });
  writeFileSync(join(dir, "agent", "__init__.py"), "");
  writeFileSync(join(dir, "agent", "account_usage.py"), [
    "from types import SimpleNamespace",
    "def fetch_account_usage(provider, *, base_url=None, api_key=None, read_only=False, identity_id=None):",
    "    who = ('robin' if read_only else 'not-read-only') + '@' + ('example.test' if provider == 'openai-codex' and 'chatgpt.example.test' in str(base_url) else 'wrong.test')",
    `    raw = {'user_id': 'user-secret', 'account_id': 'acct-secret', 'email': who, 'plan_type': '${plan}',`,
    "           'rate_limit': {'allowed': False, 'limit_reached': True, 'primary_window': {'used_percent': 100, 'limit_window_seconds': 604800, 'reset_at': 2000000000}, 'secondary_window': None},",
    "           'rate_limit_reached_type': {'type': 'weekly'}}",
    "    return SimpleNamespace(plan='Prolite', windows=(), unavailable_reason=None, raw=raw)",
  ].join("\n"));
}
// The Hermes launcher: says which Python Hermes runs on and where it's installed, as `hermes --print-runtime-command` does.
function launcher(file: string, root: string) {
  const cmd = JSON.stringify([PY, "-I", "-c", `import os, sys; sys.path.insert(0, '${root}'); import hermes_bootstrap`]);
  writeFileSync(file, `#!/bin/sh\n[ "$1" = "--print-runtime-command" ] || exit 2\ncat <<'EOF'\n${cmd}\nEOF\n`);
  chmodSync(file, 0o755);
}
type Own = { box: Box; api: ReturnType<typeof client>; home: string };
async function ownOs(opts: { instance?: boolean; hermes?: boolean } = {}): Promise<Own> {
  const box = await sandbox();
  const home = join(box.dir, "hermes"), root = join(box.dir, "hermes-install"), userHome = join(box.dir, "home"), none = join(box.dir, "no-scripts");
  for (const d of [userHome, none]) mkdirSync(d, { recursive: true });
  if (opts.instance !== false) configure(box, (c) => { c.instance = { product: "Test OS", owner: "Pat" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] }; });
  if (opts.hermes !== false) {
    hermesHome(home, [
      [1, "gpt-own", "openai-codex", 1_000_000, 100_000, 2_000_000], // by its OpenRouter name
      [2, "google/gemini-own", "openrouter", 500_000, 0, 500_000],   // already a catalog id; no cache rate there
      [3, "qwen-local:9b", "helios", 800_000, 1000, 0],              // a local model: no rate, never in the dollars
      [10, "gpt-own", "openai-codex", 2_000_000, 0, 0],              // outside the 7 days, inside the 30
    ]);
    hermesInstall(root);
  }
  launcher(join(box.dir, "hermes-cli"), root);
  servers.push(await start(box, { HOME: userHome, OPENROUTER_API_KEY: "", BWOS_HERMES_HOME: home, BWOS_HERMES_SCRIPTS: none, BWOS_SPEND_PY: "python3",
    BWOS_HERMES_CLI: join(box.dir, "hermes-cli"), BWOS_SPEND_CATALOG: catalog }));
  return { box, api: client(box), home };
}

before(async () => {
  const body = JSON.stringify({ data: [
    { id: "openai/gpt-own", pricing: { prompt: "0.000001", completion: "0.000002", input_cache_read: "0.0000001", input_cache_write: "0.000001", overrides: [{ min_prompt_tokens: 200000, prompt: "0.000002", completion: "0.000004" }] } },
    { id: "google/gemini-own", pricing: { prompt: "0.000001", completion: "0.000002" } },
    { id: "broken/no-pricing" },
  ] });
  prices = createServer((_q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(body); });
  await new Promise<void>((r) => prices.listen(0, "127.0.0.1", () => r()));
  catalog = `http://127.0.0.1:${(prices.address() as any).port}/api/v1/models`;
});
after(async () => { for (const s of servers) await stop(s); prices?.close(); });

test("another person's OS: its own agent's 7 days priced by model name, and the plan its sign-in is on", async () => {
  const { api } = await ownOs();
  const r = await api.get("/os/api/usage");
  assert.equal(r.status, 200);
  const s = r.data.spend;
  assert.equal(s.available, true, s.error);
  assert.equal(s.source, "own");
  assert.equal(r.data.canRefresh, true);
  assert.deepEqual(r.data.plans, [], "nobody else starts with Bruce's plans");
  let chart = r.data.chart;
  for (let i = 0; !chart.lifetime && i < 30; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    chart = (await api.get("/os/api/usage")).data.chart;
  }
  assert.equal(chart.lifetime.tokens, 6_901_000, "an OS with no NAS keeps its own lifetime total including unpriced tokens");
  assert.deepEqual(chart.series.map((s: any) => s.name), ["Alix"]);
  assert.equal(chart.series[0].daily.length, 90);
  assert.equal(chart.series[0].hourly.length, 24);
  assert.deepEqual(chart.team, []);

  const m = Object.fromEntries(s.hermes.models.map((x: any) => [x.model, x]));
  near(m["gpt-own"].cost.low, 1.4, "1M in at $1 + 0.1M out at $2 + 2M cached at $0.10");
  near(m["gpt-own"].cost.high, 2.6, "the long-context rates for input and output, the base one for cached");
  assert.equal(m["gpt-own"].cost.catalogId, "openai/gpt-own");
  near(m["google/gemini-own"].cost.low, 1.0, "a model with no cache rate: cached tokens at its input rate");
  assert.equal(m["google/gemini-own"].cost.catalogId, "google/gemini-own", "a name that already is a catalog id");
  assert.equal(m["qwen-local:9b"].cost, null, "no OpenRouter rate: counted, never priced");
  assert.equal(s.hermes.complete, false);
  near(s.hermes.low, 2.4, "the 10-day-old row is outside the window");
  near(s.daily.reduce((a: number, d: any) => a + d.lanes.hermes.low, 0), 4.4, "every day in the 30, the old row included");
  assert.deepEqual(s.hermes.agents.map((a: any) => [a.profile, a.sessions]), [["default", 2]], "one agent, under the id the page names it by");
  assert.deepEqual(s.hermes.extraProfiles, []);
  assert.equal(s.catalog.ok, true);
  assert.equal(s.catalog.source, new URL(catalog).origin, "only where the price list is: no path, query or login (scripts/ai-spend.py)");

  // the subscription: the plan, whose account, the week — read read-only, for the provider and address the agent's model is on
  assert.deepEqual(s.quota, {
    error: null, provider: "openai-codex", account: "robin@example.test", plan: "prolite",
    weekly: { usedPercent: 100, resetAt: 2000000000, windowSeconds: 604800 }, short: null, limitReached: true,
  });
  assert.ok(!JSON.stringify(r.data).includes("secret"), "no account or user id leaves the collector");
  assert.deepEqual(r.data.fleet.rows, [], "no 8 AM report here");

  const card = (await api.get("/os/api/spend")).data;
  assert.equal(card.available, true);
  near(card.total.low, 2.4);
  assert.equal(card.quota.weekly.usedPercent, 100);
  assert.equal((await api.get("/os/api/fleet")).data.value.find((a: any) => a.name === "Alix")?.totalCost, card.hermes.low, "the roster's chip is the agent's own 7 days");
});

test("a connected computer's own Claude Code use is priced the same way and shown beside the agent", async () => {
  const { api, box } = await ownOs();
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(Date.now() - 86_400_000));
  const counts = { "gpt-own": { input: 2_000_000, output: 0, cache_read: 0, cache_write: 0 } };
  // what scripts/bwos-usage.mjs sends from a computer connected in Settings → Sign-ins (test/connect.test.ts runs it for real)
  const sent = await fetch(`${box.base}/os/api/agent/usage`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ device: "pats-macbook", label: "Pats MacBook", generatedAt: new Date().toISOString(), window: { claudeCode: counts, codexCli: {} }, days: { [day]: { claudeCode: counts, codexCli: {} } }, sessions: { claudeCode: 3, codexCli: 0 } }) });
  assert.equal(sent.status, 200);
  const s = (await api.get("/os/api/usage?fresh=1")).data.spend;
  assert.equal(s.source, "own");
  assert.equal(s.devices.length, 1);
  assert.equal(s.devices[0].label, "Pats MacBook");
  near(s.devices[0].claudeCode.low, 2.0, "2M in at $1, by the model's OpenRouter name");
  assert.equal(s.devices[0].sessions.claudeCode, 3);
  near(s.hermes.low, 2.4, "the agent's own lane is as it was");
  near((await api.get("/os/api/spend")).data.total.low, 4.4, "Command's card adds the computer in");
});

test("the plan from the sign-in goes into Your plans like any other, and stays", async () => {
  const { api } = await ownOs();
  const saved = await api.put("/os/api/usage/plans", { plans: [{ id: "plan-1", name: "ChatGPT Prolite", kind: "monthly", amount: 100 }] });
  assert.equal(saved.status, 200);
  assert.deepEqual((await api.get("/os/api/usage")).data.plans, [{ id: "plan-1", name: "ChatGPT Prolite", kind: "monthly", amount: 100 }]);
});

test("the sign-in can't be read: the use is still counted and priced, and the page says why there's no limit", async () => {
  // not execFileSync: the price list is served by this process, which has to stay free to answer
  const run = async (env: Record<string, string>) => JSON.parse((await execFileP("python3", [join(REPO, "scripts", "ai-spend.py")], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env } })).stdout);
  const base = mkdtempSync(join(tmpdir(), "bwos-own-"));
  const home = join(base, "hermes"), userHome = join(base, "home"), none = join(base, "none");
  for (const d of [userHome, none]) mkdirSync(d, { recursive: true });
  hermesHome(home, [[1, "gpt-own", "openai-codex", 1_000_000, 0, 0]]);
  const common = { HOME: userHome, BWOS_HERMES_HOME: home, BWOS_HERMES_SCRIPTS: none, BWOS_SPEND_CATALOG: catalog, BWOS_AGENT_NAMES: JSON.stringify({ default: "Alix" }), BWOS_MACHINE: "Alix", BWOS_LEDGER_SINCE: "2026-01-01" };

  // no Hermes launcher and no install in the usual place
  const a = await run({ ...common, BWOS_HERMES_CLI: join(base, "missing") });
  assert.equal(a.available, true);
  near(a.hermes.low, 1.0);
  assert.equal(a.quota.error, "Hermes isn't installed here");
  assert.equal(a.quota.weekly, undefined);
  assert.deepEqual(a.ledger.map((x: any) => [x.machine, x.tool, x.agent, x.model, x.billed]), [["Alix", "Hermes", "Alix", "gpt-own", "openai-codex"]], "the ledger's rows carry this OS's own names");

  // a Hermes whose reader throws: nothing of the error's text is passed on
  const root = join(base, "install");
  mkdirSync(join(root, "agent"), { recursive: true });
  writeFileSync(join(root, "agent", "__init__.py"), "");
  writeFileSync(join(root, "agent", "account_usage.py"), "def fetch_account_usage(provider, **kw):\n    raise RuntimeError('token=sk-should-never-show')\n");
  launcher(join(base, "cli"), root);
  const b = await run({ ...common, BWOS_HERMES_CLI: join(base, "cli") });
  assert.equal(b.available, true);
  assert.equal(b.quota.error, "Hermes didn't answer");
  assert.ok(!JSON.stringify(b).includes("sk-should-never-show"));

  // a reader that knows no plan for this sign-in (an API key, say)
  writeFileSync(join(root, "agent", "account_usage.py"), "def fetch_account_usage(provider, **kw):\n    return None\n");
  const c = await run({ ...common, BWOS_HERMES_CLI: join(base, "cli") });
  assert.equal(c.quota.error, "The sign-in didn't report its plan");
  assert.equal(c.quota.provider, "openai-codex");

  // an older reader with no read-only switch, reporting windows by name only: the one called weekly is the week
  writeFileSync(join(root, "agent", "account_usage.py"), [
    "from types import SimpleNamespace", "from datetime import datetime, timezone",
    "def fetch_account_usage(provider, *, base_url=None, api_key=None):",
    "    w = lambda label, used: SimpleNamespace(label=label, used_percent=used, reset_at=datetime.fromtimestamp(2000000000, timezone.utc))",
    "    return SimpleNamespace(plan='Max', windows=(w('Session', 12.0), w('Weekly', 34.0)), unavailable_reason=None)",
  ].join("\n"));
  const d = await run({ ...common, BWOS_HERMES_CLI: join(base, "cli") });
  assert.equal(d.quota.error, null);
  assert.equal(d.quota.plan, "max");
  assert.equal(d.quota.account, null);
  assert.deepEqual(d.quota.weekly, { usedPercent: 34, resetAt: 2000000000, windowSeconds: 604800 });
  assert.equal(d.quota.short, null, "a window of unknown length is never called the week, or anything else");
});

test("Hermes is loaded only when its agent has a sign-in to ask about: an empty Hermes home stays as it was", async () => {
  // Loading the real Hermes sets up whatever home it's given: 1.5 GB in every test's empty one, and the Mac's own
  // `hermes` command left pointing into it (2026-12-27). Here its bootstrap only says that it was loaded, and for which home.
  const base = mkdtempSync(join(tmpdir(), "bwos-own-"));
  const root = join(base, "install"), userHome = join(base, "home"), none = join(base, "none"), loaded = join(base, "loaded");
  for (const d of [userHome, none]) mkdirSync(d, { recursive: true });
  hermesInstall(root);
  writeFileSync(join(root, "hermes_bootstrap.py"), `import os\nopen(${JSON.stringify(loaded)}, "a").write(os.environ.get("HERMES_HOME", "") + "\\n")\n`);
  launcher(join(base, "cli"), root);
  const run = async (home: string) => JSON.parse((await execFileP("python3", [join(REPO, "scripts", "ai-spend.py")], { encoding: "utf8", env: { PATH: process.env.PATH ?? "",
    HOME: userHome, BWOS_HERMES_HOME: home, BWOS_HERMES_SCRIPTS: none, BWOS_SPEND_CATALOG: catalog, BWOS_HERMES_CLI: join(base, "cli") } })).stdout);

  const bare = join(base, "bare"), unsigned = join(base, "unsigned"), signedIn = join(base, "signed-in");
  for (const h of [bare, unsigned, signedIn]) hermesHome(h, [[1, "gpt-own", "openai-codex", 1_000_000, 0, 0]]);
  rmSync(join(bare, "config.yaml"));
  writeFileSync(join(unsigned, "config.yaml"), "model:\n  default: gpt-own\nagent:\n  provider: other\n");
  for (const h of [bare, unsigned]) {
    const r = await run(h);
    assert.equal(r.available, true);
    near(r.hermes.low, 1.0, "its use is still counted");
    assert.equal(r.quota.error, "No sign-in set as the agent's model");
    assert.equal(existsSync(loaded), false, "Hermes was never loaded");
  }
  const r = await run(signedIn);
  assert.equal(r.quota.error, null);
  assert.equal(r.quota.plan, "prolite");
  assert.equal(readFileSync(loaded, "utf8"), `${signedIn}\n`, "with a sign-in it's loaded, once, for that home");
});

test("a test's OS never starts the Hermes this machine has", async () => {
  // a stand-in for the developer's own `hermes`, on PATH as it is on the owner's Mac: it only says that it was started
  const box = await sandbox();
  const home = join(box.dir, "hermes"), bin = join(box.dir, "bin"), started = join(box.dir, "started"), none = join(box.dir, "no-scripts");
  for (const d of [bin, none]) mkdirSync(d, { recursive: true });
  writeFileSync(join(bin, "hermes"), `#!/bin/sh\necho "$@" >> '${started}'\nexit 1\n`);
  chmodSync(join(bin, "hermes"), 0o755);
  configure(box, (c) => { c.instance = { product: "Test OS", owner: "Pat" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] }; });
  hermesHome(home, [[1, "gpt-own", "openai-codex", 1_000_000, 0, 0]]);
  servers.push(await start(box, { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, OPENROUTER_API_KEY: "", BWOS_HERMES_HOME: home, BWOS_HERMES_SCRIPTS: none, BWOS_SPEND_PY: "python3", BWOS_SPEND_CATALOG: catalog }));
  const s = (await client(box).get("/os/api/usage?fresh=1")).data.spend;
  assert.equal(s.available, true, s.error);
  near(s.hermes.low, 1.0);
  assert.equal(s.quota.error, "Hermes isn't installed here");
  assert.equal(existsSync(started), false, "the machine's own hermes command was never run");
});

test("another person's OS with no Hermes agent on the machine: nothing to count, and it says so", async () => {
  const { api } = await ownOs({ hermes: false });
  const r = await api.get("/os/api/usage");
  assert.deepEqual(r.data.spend, { available: false, error: "No Hermes agent on this machine, so there's no AI use to count here." });
  assert.equal(r.data.canRefresh, false);
});

test("Bruce's own OS never switches to the OS's own collectors: without Mira's scripts it has no AI spend, as before", async () => {
  const { api } = await ownOs({ instance: false });
  const r = await api.get("/os/api/usage");
  assert.deepEqual(r.data.spend, { available: false, error: "AI spend comes from Mira's usage scripts, which aren't on this machine." });
  assert.equal(r.data.canRefresh, false);
});
