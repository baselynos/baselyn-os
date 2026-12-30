#!/usr/bin/env node
// Stands in for both helper CLIs in the YouTube tests: `codex exec --json … -` and `claude -p --output-format json`.
// Logs argv + prompt to FAKE_HELPER_LOG and answers the tagger as the mode in FAKE_HELPER_MODE (a file) says:
// good | messy (valid but needs cleaning) | junk (not JSON) | badshape (no topics list) | fail.
import { appendFileSync, readFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("debug") && argv.includes("models")) {
  console.log(JSON.stringify({ models: [{ slug: "gpt-test-small", display_name: "GPT-Test-Small", description: "Fast.", visibility: "list", priority: 1 }] }));
  process.exit(0);
}
const claude = argv.includes("-p");
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", () => {
  if (process.env.FAKE_HELPER_LOG) appendFileSync(process.env.FAKE_HELPER_LOG, JSON.stringify({ argv, claude, input }) + "\n");
  let mode = "good";
  try { mode = readFileSync(process.env.FAKE_HELPER_MODE, "utf8").trim() || "good"; } catch {}
  const answers = {
    good: JSON.stringify({ topics: ["ai agents", "home lab"], format: "tutorial", tone: "practical", why_useful: "A hands-on agent build Bruce can react to and redo for small businesses.", confidence: 0.82 }),
    messy: "Sure! Here you go:\n```json\n" + JSON.stringify({ topics: ["#AI Agents", "ai agents", "Home Lab", 7, "", "a", "b", "c", "d", "e", "f", "g"], format: "Podcast", tone: "  Upbeat  ", why_useful: "x".repeat(400), confidence: 1.7, extra: "ignored" }) + "\n```",
    junk: "I think this video is about AI.",
    badshape: JSON.stringify({ topics: "ai", format: "tutorial", confidence: 0.5 }),
  };
  if (mode === "fail") {
    if (claude) console.log(JSON.stringify({ is_error: true, result: "fake helper failure" }));
    else console.log(JSON.stringify({ type: "turn.failed", error: { message: "fake helper failure" } }));
    process.exit(1);
  }
  const text = answers[mode] ?? answers.good;
  if (claude) console.log(JSON.stringify({ result: text, modelUsage: { "claude-haiku-test": {} } }));
  else console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }));
});
