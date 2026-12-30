#!/usr/bin/env node
// Stands in for `codex exec --json … -` in tests: records the prompt it was given, answers with fixed JSON.
import { writeFileSync, appendFileSync } from "node:fs";
// `codex debug models`: the plan's model list (server/models.ts reads it)
if (process.argv.includes("debug") && process.argv.includes("models")) {
  console.log(JSON.stringify({ models: [
    { slug: "gpt-test-big", display_name: "GPT-Test-Big", description: "Frontier.", visibility: "list", priority: 1 },
    { slug: "gpt-test-small", display_name: "GPT-Test-Small", description: "Fast.", visibility: "list", priority: 2, default_reasoning_level: "medium",
      supported_reasoning_levels: [{ effort: "low", description: "Quick." }, { effort: "medium", description: "Balanced." }, { effort: "xhigh", description: "Deepest." }] },
    { slug: "gpt-hidden", display_name: "Hidden", visibility: "hide", priority: 3 },
  ] }));
  process.exit(0);
}
// `codex login status`: the OS's Sign-ins check asks 90 s after a start. With no answer here it took Codex for signed out and
// the next job went to another helper, so a test that ran longer than that failed on a slower machine (songs, 2026-12-25)
if (process.argv[2] === "login" && process.argv[3] === "status") { console.error("Logged in using ChatGPT"); process.exit(0); }
if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, `ARGS ${JSON.stringify(process.argv.slice(2))}\n`);
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", async () => {
  if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, input + "\n=====END=====\n");
  if (input.includes("sort Bruce's watch-later queue")) {
    const q = JSON.parse(input.slice(input.indexOf("[", input.indexOf("QUEUE ("))).trim());
    const items = q.map((x, i) => ({ id: x.id, priority: i === 0 ? "must" : i === 1 ? "skim" : "skip", speed: i === 0 ? "1x" : "2x", reason: `fake reason for ${x.title}` })).reverse();
    console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ items }) } }));
    return;
  }
  if (input.includes("You watched one video for")) { // Watch it for me (server/watch-for-me.ts)
    if (input.includes("NOTHING USEFUL")) { console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "{}" } })); return; }
    if (input.includes("SLOW WATCH")) await new Promise((r) => setTimeout(r, 1500));
    const told = { verdict: "skim", why: "Only the middle is new.", points: ["Ovens drift by ten degrees.", "Weigh the salt."], try: "Check the oven with a second thermometer." };
    console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(told) } }));
    return;
  }
  if (input.includes("You explain things visually")) {
    const bad = input.includes("Your previous Mermaid failed");
    console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ title: bad ? "Fixed diagram" : "How capture works", summary: ["Ideas get lost", "Capture fast"], mermaid: "flowchart TD\n  A[Idea in the car] --> B[Voice memo]\n  B --> C[Script]" }) } }));
    return;
  }
  if (input.includes("You draft X (Twitter) posts")) {
    console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ posts: [{ kind: "post", body: "Context beats tools.", why: "fake" }] }) } }));
    return;
  }
  if (input.includes("You write original song lyrics and a style line for ACE-Step")) { // Studio → Songs' lyric writer
    if (input.includes("WRITER FAILS")) { console.log(JSON.stringify({ type: "turn.failed", error: { message: "fake writer failure" } })); process.exit(1); }
    if (input.includes("SLOW WRITER")) await new Promise((r) => setTimeout(r, 2500));
    const about = (input.match(/The song: (.*)/) ?? [])[1] ?? "something";
    const song = { title: "Corner Shop Nights", style: `fake style for: ${about}`, lyrics: "[Verse]\nLights still on at the corner store\nCounting change on a quiet floor\n\n[Chorus]\nOpen late, open late" };
    console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "```json\n" + JSON.stringify(song) + "\n```" } }));
    return;
  }
  if (input.includes("MAKE CODEX FAIL")) { console.log(JSON.stringify({ type: "turn.failed", error: { message: "fake failure" } })); process.exit(1); }
  const revising = input.includes("BRUCE'S FEEDBACK FOR THIS VERSION");
  const answer = {
    talkingPoints: ["I kept dropping ideas", "Capture it before it's gone"],
    cuts: [{ quote: "um, you know", why: "filler" }, { quote: "words that were never said", why: "should be flagged as not found" }],
    cautions: [{ quote: "my address is 12 Main Street", why: "home address" }],
    draft: revising ? "HOOK\nI kept dropping ideas — tighter." : "HOOK\nI kept dropping ideas.\n\nBEAT 1 — Capture\nGet it down before it's gone.",
    notes: revising ? "Tightened per feedback." : "Kept his phrasing.",
  };
  console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "```json\n" + JSON.stringify(answer) + "\n```" } }));
  console.log(JSON.stringify({ type: "turn.completed" }));
});
