#!/usr/bin/env node
// Stands in for both Claude Code and Codex in the Sign-ins tests. In FAKE_SIGNIN_DIR: <cli>.state is "in" or "out" (what
// `claude auth status` / `codex login status` report), <cli>.run is "ok" or the error text the next real run fails with.
// Claude Code's `-p /usage` (the plan's limits, a local command: no model call) answers the way 2.1.303 does; claude.usage
// picks another case: "model" (an older Claude Code that sends it to the model), "odd" (wording the OS doesn't know).
// Those and --version go to FAKE_SIGNIN_USAGE_LOG, not FAKE_SIGNIN_LOG.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const cli = ["exec", "login", "debug"].includes(args[0]) ? "codex" : "claude";
const read = (f, d) => { try { return readFileSync(join(process.env.FAKE_SIGNIN_DIR, f), "utf8").trim(); } catch { return d; } };
const state = read(`${cli}.state`, "in");
if (cli === "claude" && (args[0] === "--version" || (args[0] === "-p" && args[1] === "/usage"))) {
  if (process.env.FAKE_SIGNIN_USAGE_LOG) appendFileSync(process.env.FAKE_SIGNIN_USAGE_LOG, JSON.stringify({ args }) + "\n");
  if (args[0] === "--version") { console.log(read("claude.version", "2.1.303 (Claude Code)")); process.exit(0); }
  const how = read("claude.usage", "ok");
  const result = (r, extra = {}) => { console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 0, total_cost_usd: 0, duration_api_ms: 0, result: r, local_command: "usage", ...extra })); process.exit(0); };
  if (how === "model") result("I can't run slash commands here.", { num_turns: 1, total_cost_usd: 0.0021, local_command: undefined, duration_api_ms: 900 });
  if (state === "out") result("Not logged in · Please run /login", { is_error: true });
  if (how === "odd") result("Your plan usage is shown on claude.ai now.");
  if (how === "week-progress") result([
    `Current week (all models): 45% used · day 2 of 7 · resets ${read("claude.week-reset", "Oct 23, 6:59am (UTC)")}`,
    `Current week (Fable): 28% used · resets ${read("claude.fable-reset", "Oct 23, 7am (UTC)")}`,
    "", "What's contributing to your usage?", "  88%  Review sessions active over many hours",
  ].join("\n"));
  result(["You are currently using your subscription to power your Claude Code usage", "",
    `Current session: 42% used · resets ${read("claude.session-reset", "Oct 19, 12:59pm (UTC)")}`,
    `Current week (all models): 27% used · resets ${read("claude.week-reset", "Oct 23, 6:59am (UTC)")}`,
    `Current week (Fable): 0% used · resets ${read("claude.fable-reset", "Oct 23, 7am (UTC)")}`, "", "What's contributing to your limits usage?", "Last 24h · 5512 requests · 26 sessions"].join("\n"));
}
if (process.env.FAKE_SIGNIN_LOG) appendFileSync(process.env.FAKE_SIGNIN_LOG, JSON.stringify({ cli, args }) + "\n");

if (cli === "codex" && args[0] === "debug") { console.log(JSON.stringify({ models: [] })); process.exit(0); }
if (cli === "claude" && args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify(state === "in"
    ? { loggedIn: true, authMethod: "claude.ai", email: "bruce@example.com", subscriptionType: "max" }
    : { loggedIn: false, authMethod: "none" }));
  process.exit(0);
}
if (cli === "codex" && args[0] === "login" && args[1] === "status") {
  console.error(state === "in" ? "Logged in using ChatGPT" : "Not logged in");
  process.exit(state === "in" ? 0 : 1);
}

const run = read(`${cli}.run`, "ok");
process.stdin.on("data", () => {}).on("end", () => {
  if (cli === "claude") { // claude -p --output-format json
    console.log(JSON.stringify(run === "ok" ? { is_error: false, result: "OK", modelUsage: { "claude-haiku-4-5": {} } } : { is_error: true, result: run }));
    process.exit(0);
  }
  if (run === "ok") { console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "OK" } })); process.exit(0); }
  console.log(JSON.stringify({ type: "error", message: run }));
  process.exit(1);
});
