#!/usr/bin/env node
// Stands in for Claude Code and Codex in test/child-env.test.ts: writes what it was started with (its arguments and its
// whole environment) as one JSON line to FAKE_ENV_DUMP, then answers the way the real CLI would, briefly.
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
if (process.env.FAKE_ENV_DUMP) appendFileSync(process.env.FAKE_ENV_DUMP, JSON.stringify({ args, env: process.env }) + "\n");
let input = "";
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", answer);
process.stdin.on("error", answer);
if (process.stdin.isTTY || args[0] === "auth" || args[0] === "login" || args[0] === "debug") answer();
let done = false;
function answer() {
  if (done) return;
  done = true;
  if (args[0] === "exec") console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "ok" } }));
  else if (args[0] === "auth") console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "someone@example.com", subscriptionType: "max" }));
  else if (args[0] === "login") console.error("Logged in using ChatGPT");
  else if (args[0] === "debug") console.log(JSON.stringify({ models: [] }));
  else console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok", modelUsage: {} }));
  process.exit(0);
}
