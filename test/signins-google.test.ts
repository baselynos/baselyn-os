// Settings → Sign-ins: the Google (Antigravity) row, where Studio's Google engine is set up (studio.google). agy 1.4.2
// has no sign-in status command, so installed is `agy --version` and signed in or out is what `agy -p /usage` reads (no
// model call), or else what the last Studio take or Test said. Sign in opens an OS terminal already running agy. A fake agy (fixtures/fake-agy.mjs) answers the way agy
// does; Claude Code and Codex are the Sign-ins fake (fixtures/fake-signin-cli.mjs), so no real CLI runs here.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { accessSync, chmodSync, constants, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { WebSocket } from "ws";
import { agyEnv, agyLoginCommand, geminiUsage, planUsage } from "../server/agy.ts";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

const FAKE_SIGNIN = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
const BUS = "unix:path=/tmp/bwos-test-bus";
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
let AGY = "", LOG = "", USAGE = "", CTRL = "";
const lines = (f: string) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const runs = () => lines(LOG).filter((x) => x.args); // agy runs that reach a model (or the terminal), not --version, /usage or "ended" lines
const usageRuns = () => lines(USAGE);
const item = async (id: string, fresh = true) => ((await api.get(`/os/api/signins${fresh ? "?fresh=1" : ""}`)).data.items as any[]).find((x) => x.id === id);
const system = async () => ((await api.get("/os/api/notify?limit=200")).data.items as any[]).filter((n) => n.category === "system");
const work = () => realpathSync(join(box.dir, "data", "studio-google"));
// On a Mac, node-pty 1.1.0 starts shells through a prebuilt spawn-helper that npm can install without its execute bit
// ("posix_spawnp failed"). Linux, where the OS runs, doesn't use it.
const ptyBroken = (() => {
  if (process.platform !== "darwin") return false;
  const helper = join(dirname(createRequire(import.meta.url).resolve("node-pty")), "..", "prebuilds", `darwin-${process.arch}`, "spawn-helper");
  try { accessSync(helper, constants.X_OK); return false; } catch { return `node-pty can't start a terminal on this Mac: chmod +x ${helper}`; }
})();

before(async () => {
  box = await sandbox();
  // a space in the path: the terminal has to type it quoted
  const bin = join(box.dir, "fake bin");
  mkdirSync(bin, { recursive: true });
  AGY = join(bin, "agy");
  writeFileSync(AGY, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "fixtures", "fake-agy.mjs")}" "$@"\n`);
  chmodSync(AGY, 0o755);
  const brain = join(box.dir, "agy-home", "brain"), image = join(box.dir, "google.jpg"), signin = join(box.dir, "fake-signin");
  mkdirSync(signin);
  mkdirSync(join(box.dir, "home"));
  await sharp({ create: { width: 64, height: 36, channels: 3, background: { r: 254, g: 176, b: 25 } } }).jpeg().toFile(image);
  configure(box, (c) => { c.terminals = true; c.studio.google = { bin: AGY, brain }; });
  LOG = join(box.dir, "agy.log"); USAGE = join(box.dir, "agy-usage.log"); CTRL = join(box.dir, "agy.ctrl");
  writeFileSync(LOG, ""); writeFileSync(USAGE, "");
  srv = await start(box, {
    FAKE_AGY_LOG: LOG, FAKE_AGY_USAGE_LOG: USAGE, FAKE_AGY_CTRL: CTRL, FAKE_AGY_IMAGE: image, FAKE_AGY_BRAIN: brain,
    BWOS_CLAUDE_BIN: FAKE_SIGNIN, BWOS_CODEX_BIN: FAKE_SIGNIN, FAKE_SIGNIN_DIR: signin, CODEX_HOME: join(box.dir, "codex-home"), XAI_API_KEY: "",
    // the terminal's shell, kept plain: no one's own profile runs in a test
    SHELL: "/bin/sh", HOME: join(box.dir, "home"),
    // the OS's own environment passes through as it is (a session bus, say), but it was started from an SSH session,
    // and agy's sign-in terminal must not see that
    DBUS_SESSION_BUS_ADDRESS: BUS, SSH_CONNECTION: "192.168.50.10 50000 192.168.50.13 22", SSH_CLIENT: "192.168.50.10 50000 22", SSH_TTY: "/dev/pts/9",
  });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

async function finished(id: string) {
  for (const until = Date.now() + 60_000; Date.now() < until; await new Promise((r) => setTimeout(r, 100))) {
    const j = (await api.get("/os/api/studio")).data.jobs.find((x: any) => x.id === id);
    if (j && (j.status === "done" || j.status === "failed")) return j;
  }
  throw new Error("job never finished");
}
const take = async (prompt: string) => {
  const r = await api.post("/os/api/studio/generate", { engine: "google", prompt });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return finished(r.data.id);
};

/** What the terminal shows, until `until` turns up. */
function terminal(id: string, until: RegExp): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${box.port}/os/pty/${id}`, { headers: { cookie: `bwos=${TOKEN}` } });
  let text = "";
  return new Promise((done, fail) => {
    const t = setTimeout(() => { ws.close(); fail(new Error(`never saw ${until} in: ${JSON.stringify(text)}`)); }, 30_000);
    ws.on("message", (d) => { text += String(d); if (until.test(text)) { clearTimeout(t); ws.close(); done(text); } });
    ws.on("error", (e) => { clearTimeout(t); fail(e); });
  });
}

test("agy's environment: its updater off, everything else as the OS has it; the usage answer read the way agy 1.4.2 writes it", () => {
  assert.equal(agyEnv({}).AGY_CLI_DISABLE_AUTO_UPDATE, "true");
  assert.equal(agyEnv({}).DBUS_SESSION_BUS_ADDRESS, undefined, "nothing added");
  assert.equal(agyEnv({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/x", PATH: "/p" }).DBUS_SESSION_BUS_ADDRESS, "unix:path=/x");
  assert.equal(agyLoginCommand("/home/owner/.local/bin/agy"), "AGY_CLI_DISABLE_AUTO_UPDATE=true /home/owner/.local/bin/agy");
  assert.equal(agyLoginCommand("/Users/b/it's here/agy"), "AGY_CLI_DISABLE_AUTO_UPDATE=true '/Users/b/it'\\''s here/agy'");
  // trimmed from a real `agy --sandbox --output-format json -p /usage` (2026-10-19)
  const real = { conversation_id: "", status: "SUCCESS", num_turns: 0, command: { name: "usage", data: { groups: [
    { name: "Gemini Models", buckets: [
      { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.9587646722793579, reset_time: "2026-10-25T22:01:59Z" },
      { id: "gemini-5h", window: "5h", remaining_fraction: 0.9847558736801147, reset_time: "2026-10-19T13:01:59Z" }] },
    { name: "Claude and GPT models", buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 1, reset_time: "2026-10-26T08:43:23Z" }] },
  ] } } };
  assert.deepEqual(planUsage(real)?.map((g) => [g.name, g.buckets.map((b) => [b.window, b.left])]), [
    ["Gemini Models", [["weekly", 0.9587646722793579], ["5h", 0.9847558736801147]]], ["Claude and GPT models", [["weekly", 1]]]]);
  assert.deepEqual(geminiUsage(planUsage(real)), { weekly: 0.9587646722793579, weeklyReset: "2026-10-25T22:01:59Z", fiveHour: 0.9847558736801147, fiveHourReset: "2026-10-19T13:01:59Z" });
  assert.equal(planUsage({ status: "SUCCESS", response: "" }), null, "no limits in the answer says nothing either way");
  assert.equal(geminiUsage(null), null);
});

test("listed where Studio's Google engine is set up: the usage check says signed in and how much of the plan is left", async () => {
  const r = await api.get("/os/api/signins?fresh=1");
  assert.equal(r.status, 200);
  const x = r.data.items.find((i: any) => i.id === "agy");
  assert.equal(x.name, "Google (Antigravity)");
  assert.equal(x.state, "ok");
  assert.equal(x.detail, "Signed in. 96% of this week's Gemini limit left (resets in 7 days); 98% of the 5-hour limit.");
  assert.equal(x.account, "agy 1.4.2");
  assert.ok(x.lastOkAt);
  assert.deepEqual(x.fix, { kind: "terminal", launch: "agy-login", command: `AGY_CLI_DISABLE_AUTO_UPDATE=true '${AGY}'`, label: "Sign in" });
  assert.equal(x.test, true);
  const u = usageRuns().at(-1);
  assert.deepEqual(u.args, ["--sandbox", "--output-format", "json", "-p", "/usage"]);
  assert.equal(u.cwd, work(), "in agy's own folder, never the Library");
  assert.equal(u.noUpdate, "true", "agy's updater stays off");
  assert.deepEqual(runs(), [], "no model call to check it");
});

test("Test: the usage check, fresh and fast, once; no model call", async () => {
  const before = usageRuns().length;
  const t = await api.post("/os/api/signins/agy/test");
  assert.equal(t.status, 200);
  assert.equal(t.data.ok, true, t.data.message);
  assert.match(t.data.message, /^Worked in [\d.]+ s\. 96% of this week's Gemini limit left/);
  assert.equal(t.data.item.state, "ok");
  assert.equal(usageRuns().length, before + 1, "the list Test refreshes shows that answer, not a second run");
  assert.deepEqual(runs(), []);
});

test("the usage check says nothing either way: Test falls back to one tiny real run, the way Studio runs agy", async () => {
  writeFileSync(CTRL, "nousage");
  const t = await api.post("/os/api/signins/agy/test");
  assert.equal(t.data.ok, true, t.data.message);
  assert.match(t.data.message, /^Worked in [\d.]+ s\.$/);
  assert.equal(t.data.item.state, "ok");
  assert.equal(t.data.item.detail, "Signed in, as of the last Google run.");
  const r = runs().at(-1);
  assert.deepEqual(r.args, ["--sandbox", "--model", "gemini-3.8-flash-low", "--output-format", "json", "-p", "Reply with the single word ok. Do not use any tools."]);
  assert.ok(!r.args.includes("--dangerously-skip-permissions"));
  assert.equal(r.cwd, work());
  assert.equal(r.noUpdate, "true");
  writeFileSync(CTRL, "");
});

test("signed out: the check alone finds it, with agy's own reason, Sign in and one notification; Test says why, fast", async () => {
  writeFileSync(CTRL, "fail");
  const x = await item("agy");
  assert.equal(x.state, "down");
  assert.match(x.detail, /^Signed out\. Studio's Google images fail/);
  assert.equal(x.lastError.message, "Authentication expired. Please log back in.");
  assert.equal(x.fix.launch, "agy-login");
  const pings = runs().length;
  const t = await api.post("/os/api/signins/agy/test");
  assert.equal(t.data.ok, false);
  assert.equal(t.data.message, "Authentication expired. Please log back in.");
  assert.equal(t.data.item.state, "down");
  assert.equal(runs().length, pings, "a clear sign-in error needs no model call");
  const notes = (await system()).filter((n) => n.title === "Google (Antigravity) is signed out");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].url, "/?view=settings&section=signins");
  writeFileSync(CTRL, "");
});

test("Studio's Google takes tell Sign-ins too: one that works signs it back in, one that fails signing in signs it out", async () => {
  let j = await take("hard hat on a workbench");
  assert.equal(j.status, "done", j.error);
  assert.equal((await item("agy", false)).state, "ok", "the list follows without waiting for the next check");

  writeFileSync(CTRL, "fail");
  j = await take("hard hat, signed out");
  assert.equal(j.status, "failed");
  assert.match(j.error, /Authentication expired/);
  assert.equal((await item("agy", false)).state, "down");
  writeFileSync(CTRL, "");
  j = await take("hard hat, signed in again");
  assert.equal(j.status, "done", j.error);
  assert.equal((await item("agy")).state, "ok");
});

test("Crew → AI usage counts Google: the plan's limits and the week's line, and the pictures, takes, pings and tokens the OS ran, by who asked", async () => {
  // Mira makes one picture through the crew's route (images.make)
  const mira = (method: string, path: string, body?: unknown) => fetch(`${box.base}${path}`, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then(async (x) => ({ status: x.status, data: await x.json() }));
  const made = await mira("POST", "/os/api/agent/images", { prompt: "a hard hat for the crew" });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  for (const until = Date.now() + 60_000; ; await new Promise((res) => setTimeout(res, 100))) {
    const j = (await mira("GET", `/os/api/agent/images/${made.data.id}`)).data;
    if (j.status === "done") break;
    assert.ok(j.status !== "failed" && Date.now() < until, JSON.stringify(j));
  }
  const r = await api.get("/os/api/usage");
  assert.equal(r.status, 200);
  const g = r.data.google;
  assert.ok(g, "on the page wherever studio.google is set");
  assert.deepEqual(g.reading.groups.map((x: any) => x.name), ["Gemini Models", "Claude and GPT models"]);
  assert.equal(g.weekly.usedPercent, 4, "96% of the week's Gemini limit left");
  assert.equal(g.weekly.windowSeconds, 7 * 86_400);
  assert.ok(g.history.length >= 1 && g.history.every((h: any) => h.usedPercent === 4), JSON.stringify(g.history));
  assert.equal(g.error, null);
  // in this file so far: three Studio takes (two pictures, one failed signing in), Mira's one, and one ping (when /usage
  // said nothing)
  assert.deepEqual({ images: g.last7.images, takes: g.last7.takes, failed: g.last7.failed, tests: g.last7.tests }, { images: 3, takes: 4, failed: 1, tests: 1 });
  assert.deepEqual(g.last7.by, { owner: 2, mira: 1 });
  assert.deepEqual(g.last7.tokens, { input: 3 * 60000 + 18148, output: 3 * 800 + 1, thinking: 3 * 4000, cacheRead: 3 * 20000 });
  assert.deepEqual(g.last30, g.last7);
  const plan = readFileSync(join(box.dir, "data", "google-plan.jsonl"), "utf8").trim().split("\n");
  // kept once, then again only when it changes (the fake's reset times move on the hour, so two if the hour turned)
  assert.ok(plan.length >= 1 && plan.length <= 2, `${plan.length} readings kept`);
});

test("agy that won't start: shown as a problem with how to fix it, no Sign in or Test", async () => {
  writeFileSync(CTRL, "broken");
  const x = await item("agy");
  assert.equal(x.state, "warn");
  assert.match(x.detail, /didn't start \(Illegal instruction/);
  assert.equal(x.fix.kind, "hint");
  assert.match(x.fix.text, /studio\.google\.bin/);
  assert.equal(x.test, false);
  writeFileSync(CTRL, "");
  assert.equal((await item("agy")).state, "ok");
});

test("Sign in opens a terminal already running agy: its own folder, updater off, no SSH variables", { skip: ptyBroken }, async () => {
  writeFileSync(LOG, "");
  const s = await api.post("/os/api/pty", { agent: "agy-login" });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.agent, "agy-login");
  assert.equal(realpathSync(s.data.cwd), work());
  const seen = await terminal(s.data.id, /Select login method[\s\S]*Google OAuth/);
  // the shell may wrap the long sandbox path as it echoes it, so only the start of the line is compared; that the quoted
  // path ran is what the fake's log proves
  assert.match(seen, /AGY_CLI_DISABLE_AUTO_UPDATE=true '/, `it typed agy's own command: ${JSON.stringify(seen)}`);
  const [r] = runs();
  assert.deepEqual(r.args, [], "agy itself, interactive: the quoted path with a space in it ran");
  assert.equal(r.cwd, work());
  assert.equal(r.noUpdate, "true");
  assert.equal(r.bus, BUS, "the OS's own environment, as it is");
  assert.deepEqual(r.ssh, [], "no SSH variables, so agy offers its Google sign-in link");
  assert.equal((await api.del(`/os/api/pty/${s.data.id}`)).status, 200);
});
