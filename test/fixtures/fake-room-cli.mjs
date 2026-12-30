#!/usr/bin/env node
// Stands in for Claude Code and Codex as room members (test/bring-in.test.ts). Sign-in checks answer "signed in"; a run
// writes one JSON line to FAKE_ROOM_LOG (which CLI, its arguments, what came in on stdin, its whole environment) and
// answers with a marker the test can find in the room: "CLAUDE-SAYS #n" / "CODEX-SAYS #n". Never calls anything.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const cli = ["exec", "login", "debug"].includes(args[0]) ? "codex" : "claude";
if (args[0] === "--version") { console.log("2.1.303 (Claude Code)"); process.exit(0); }
if (cli === "claude" && args[0] === "-p" && args[1] === "/usage") { console.log(JSON.stringify({ type: "result", is_error: false, result: "Current session: 1% used", local_command: "usage" })); process.exit(0); }
if (cli === "claude" && args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "someone@example.com", subscriptionType: "max" })); process.exit(0); }
if (cli === "codex" && args[0] === "login") { console.error("Logged in using ChatGPT"); process.exit(0); }
if (cli === "codex" && args[0] === "debug") { console.log(JSON.stringify({ models: [] })); process.exit(0); }

let input = "";
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", () => {
  const log = process.env.FAKE_ROOM_LOG;
  const n = log && existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length + 1 : 1;
  if (log) appendFileSync(log, JSON.stringify({ cli, args, stdin: input, env: process.env }) + "\n");
  if (cli === "claude") {
    console.log(JSON.stringify({ type: "result", is_error: false, result: `CLAUDE-SAYS #${n}: weigh the roof load first.`, modelUsage: { "claude-fake-model": {} } }));
  } else {
    console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: `CODEX-SAYS #${n}: check the gutters.` } }));
  }
  process.exit(0);
});
