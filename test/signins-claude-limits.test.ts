// Claude's plan limits (server/claude-usage.ts): Claude Code answers its own /usage in print mode as a local command (no
// model call), so the Claude Code card in Settings → Sign-ins and Crew → AI usage show how much of the 5-hour session and
// the week is left, the way Gemini's are. The stand-in (fixtures/fake-signin-cli.mjs) answers the way 2.1.303 does; an
// older Claude Code that sends /usage to the model is noticed and not asked again until it's updated.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { headline, readLimits, resetTime, USAGE_ARGS } from "../server/claude-usage.ts";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";

const FAKE = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, dir = "", USAGE = "", LOG = "";
const set = (f: string, v: string) => writeFileSync(join(dir, f), v);
const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const usageRuns = () => lines(USAGE).filter((x) => x.args[0] === "-p");
const claude = async () => ((await api.get("/os/api/signins?fresh=1")).data.items as any[]).find((x) => x.id === "claude");
// Claude Code writes reset times like "Oct 19, 12:59pm (UTC)"
const utc = (t: number) => {
  const d = new Date(t), h = d.getUTCHours();
  return `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCDate()}, ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")}${h < 12 ? "am" : "pm"} (UTC)`;
};

before(async () => {
  box = await sandbox();
  dir = join(box.dir, "fake"); mkdirSync(dir);
  USAGE = join(box.dir, "claude-usage.log"); LOG = join(box.dir, "claude.log");
  set("claude.session-reset", utc(Date.now() + 2 * 3_600_000 + 60_000));
  set("claude.week-reset", utc(Date.now() + 4 * 86_400_000 + 60_000));
  srv = await start(box, { BWOS_CLAUDE_BIN: FAKE, BWOS_CODEX_BIN: FAKE, FAKE_SIGNIN_DIR: dir, FAKE_SIGNIN_USAGE_LOG: USAGE, FAKE_SIGNIN_LOG: LOG, CODEX_HOME: join(box.dir, "codex-home"), XAI_API_KEY: "" });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("Claude Code's /usage text, both ways it writes a reset time, read into limits", () => {
  const now = Date.parse("2026-10-19T11:00:00Z");
  const mac = readLimits([
    "You are currently using your subscription to power your Claude Code usage", "",
    "Current session: 42% used · resets Oct 19 at 6am (America/Los_Angeles)",
    "Current week (all models): 27% used · resets Oct 23 at 12am (America/Los_Angeles)",
    "Current week (Fable): 0% used · resets Oct 23 at 12am (America/Los_Angeles)",
  ].join("\n"), now);
  assert.deepEqual(mac.map((l) => [l.name, l.window, l.scope, l.used, l.resets, l.resetAt]), [
    ["Current session", "session", null, 0.42, "Oct 19 at 6am", "2026-10-19T13:00:00.000Z"],
    ["This week (all models)", "weekly", "all models", 0.27, "Oct 23 at 12am", "2026-10-23T07:00:00.000Z"],
    ["This week (Fable)", "weekly", "Fable", 0, "Oct 23 at 12am", "2026-10-23T07:00:00.000Z"],
  ]);
  assert.equal(resetTime("Oct 23, 6:59am (UTC)", now), "2026-10-23T06:59:00.000Z", "2.1.303's way");
  assert.equal(resetTime("Oct 19, 12:59pm (UTC)", now), "2026-10-19T12:59:00.000Z");
  assert.equal(resetTime("Jan 2, 3am (UTC)", Date.parse("2026-12-30T12:00:00Z")), "2027-01-02T03:00:00.000Z", "into the new year");
  assert.equal(resetTime("next Tuesday", now), null);
  assert.equal(resetTime("Oct 23, 6am (Not/A_Zone)", now), null);
  const h = headline(mac);
  assert.equal(h.session?.used, 0.42);
  assert.equal(h.week?.scope, "all models", "the week for all models, not one model's");
  assert.deepEqual(readLimits("Your plan usage is shown on claude.ai now.", now), [], "wording it doesn't know: nothing, not a guess");
});

test("the Claude Code card shows how much of the week and the 5-hour session is left; the check is light and calls no model", async () => {
  const c = await claude();
  assert.equal(c.state, "ok");
  assert.equal(c.detail, "Signed in. 73% of this week's limit left (resets in 4 days); 58% of the 5-hour session.");
  const [run] = usageRuns();
  assert.deepEqual(run.args, USAGE_ARGS);
  assert.deepEqual(USAGE_ARGS, ["-p", "/usage", "--output-format", "json", "--no-session-persistence", "--restricted", "--strict-mcp-config"]);
  assert.ok(!lines(LOG).some((x) => x.args.includes("/usage")), "nothing that would reach a model");
});

test("Crew → AI usage: every limit Claude Code reports, the week's line, and a tile's worth for the week", async () => {
  const c = (await api.get("/os/api/usage")).data.claude;
  assert.ok(c, "shown where Claude Code is installed and has answered");
  assert.deepEqual(c.reading.limits.map((l: any) => [l.name, l.used]), [["Current session", 0.42], ["This week (all models)", 0.27], ["This week (Fable)", 0]]);
  assert.equal(c.weekly.usedPercent, 27);
  assert.equal(c.weekly.windowSeconds, 7 * 86_400);
  assert.ok(Math.abs(c.weekly.resetAt * 1000 - (Date.now() + 4 * 86_400_000)) < 5 * 60_000, "the week's reset, read from Claude Code's words");
  assert.ok(c.history.length >= 1 && c.history.every((h: any) => h.usedPercent === 27));
  assert.equal(c.unsupported, null);
});

test("signed out: the card says so, and /usage isn't asked", async () => {
  const before = usageRuns().length;
  set("claude.state", "out");
  const c = await claude();
  assert.equal(c.state, "down");
  assert.match(c.detail, /^Signed out/);
  assert.equal(usageRuns().length, before);
  set("claude.state", "in");
});

test("a Claude Code that sends /usage to the model: noticed once, not asked again until it's updated", async () => {
  set("claude.usage", "model");
  let c = await claude();
  assert.equal(c.state, "ok");
  assert.equal(c.detail, "Signed in.", "no limits, no guess");
  const asked = usageRuns().length;
  c = await claude();
  assert.equal(usageRuns().length, asked, "the same version isn't asked again (only its --version is read)");
  assert.equal((await api.get("/os/api/usage")).data.claude.unsupported, "2.1.303 (Claude Code)");
  set("claude.version", "2.1.304 (Claude Code)"); set("claude.usage", "ok");
  c = await claude();
  assert.equal(usageRuns().length, asked + 1, "an updated Claude Code is asked again");
  assert.match(c.detail, /^Signed in\. 73% of this week's limit left/);
  assert.equal((await api.get("/os/api/usage")).data.claude.unsupported, null);
});

test("wording the OS doesn't know: the card just says signed in; the last good reading stays on the usage page with the note", async () => {
  set("claude.usage", "odd");
  const c = await claude();
  assert.equal(c.state, "ok");
  assert.equal(c.detail, "Signed in.");
  const u = (await api.get("/os/api/usage")).data.claude;
  assert.equal(u.error.message, "Your plan usage is shown on claude.ai now.");
  assert.equal(u.reading.limits.length, 3);
  set("claude.usage", "ok");
});

test("Claude Code weekly progress with the day before the reset", () => {
  const now = Date.parse("2026-12-13T04:14:00Z");
  const entry = (day: string) => "Current week (all models): 45% used · day " + day + " of 7 · resets Dec 18 at 7am (UTC)";
  const all = readLimits([entry("2"), "Current week (Fable): 28% used · resets Dec 18 at 6:59am (UTC)"].join("\r\n"), now);
  assert.deepEqual(all.map((v) => [v.scope, v.used, v.resetAt]), [
    ["all models", 0.45, "2026-12-18T07:00:00.000Z"], ["Fable", 0.28, "2026-12-18T06:59:00.000Z"],
  ]);
  for (const n of ["1", "7"]) assert.equal(headline(readLimits(entry(n), now)).week?.used, 0.45);
  for (const line of [entry("0"), entry("8"), entry("1").replace("of 7", "of 10"),
    entry("1").replace("week (all models)", "session"), "  89%  Review usage for the week"]) {
    assert.deepEqual(readLimits(line, now), []);
  }
});
