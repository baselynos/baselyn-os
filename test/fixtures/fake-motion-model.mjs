#!/usr/bin/env node
// Stands in for Claude Code (`claude -p …`) and Codex (`codex exec …`) in the Motion tests: reads the prompt on stdin,
// writes a known-good composition into its folder (or a broken one, or hangs), and answers in that CLI's JSON shape.
// Markers in Bruce's prompt steer it: BREAK ONCE / BREAK ALWAYS / NETWORK ONCE / HANG_WRITE / HANG_RENDER / SNEAKY / LAZY /
// THROWS ONCE (the frames check fails once); in a note: CANT (answers "not fixed") / SILENT (doesn't answer it).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
if (args[0] === "debug" && args[1] === "models") {
  console.log(JSON.stringify({ models: [
    { slug: "gpt-6-astra", display_name: "GPT-6-Astra", description: "Frontier.", visibility: "list", priority: 1 },
    { slug: "gpt-6-sol", display_name: "GPT-6-Sol", description: "Fast.", visibility: "list", priority: 2 },
  ] }));
  process.exit(0);
}
const codex = args[0] === "exec";
const dir = codex ? args[args.indexOf("-C") + 1] : process.cwd();
const model = codex ? (args.includes("-m") ? args[args.indexOf("-m") + 1] : "gpt-default") : `claude-${args.includes("--model") ? args[args.indexOf("--model") + 1] : "default"}-fake`;
const log = (s) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, s + "\n");
log(`ARGS ${JSON.stringify({ cli: codex ? "codex" : "claude", cwd: process.cwd(), args })}`);
// the names (never the values) of what it was started with: the Motion test checks npm's settings never reach a model CLI
log(`ENV ${JSON.stringify(Object.keys(process.env))}`);

let prompt = "";
process.stdin.on("data", (d) => (prompt += d)).on("end", () => {
  log(`PROMPT ${JSON.stringify(prompt)}`);
  const ask = prompt.slice(prompt.indexOf("## What Bruce asked for"), prompt.indexOf("## Format"));
  const fixing = /THE (RENDER|BUILD) FAILED/.test(prompt);
  if (ask.includes("HANG_WRITE")) {
    if (process.env.FAKE_LOG) writeFileSync(process.env.FAKE_LOG + ".model.pid", String(process.pid));
    setInterval(() => {}, 1 << 30);
    return;
  }
  const hf = existsSync(join(dir, "index.html"));
  const version = (prompt.match(/(?:for|Make) version (\d+)/g) ?? []).map((m) => +m.split(" ").at(-1)).at(-1) ?? 1;
  const broken = ask.includes("BREAK ALWAYS") || (ask.includes("BREAK ONCE") && !fixing);
  const net = ask.includes("NETWORK ONCE") && !fixing;
  const body = [
    `FAKE-GOOD v${version}${fixing ? " fixed" : ""}`,
    broken ? "BROKEN" : "",
    net ? 'fetch("https://example.com/leak")' : "",
    ask.includes("HANG_RENDER") ? "HANG_RENDER" : "",
    ask.includes("THROWS ONCE") && !fixing ? "THROWS" : "",
    ask.includes("WRONG_SIZE") ? "WRONG_SIZE" : "",
    ask.includes("LOADER ONCE") && !fixing ? "import x from /* hidden? */ '!!./l.cjs!./p.js';" : "",
  ].filter(Boolean).join("\n");
  const wrote = [];
  const put = (rel, text) => { mkdirSync(join(dir, rel, ".."), { recursive: true }); writeFileSync(join(dir, rel), text); wrote.push(rel); };
  if (!ask.includes("LAZY")) {
    if (hf) put("index.html", `${ask.includes("HEADCOMMENT") ? "<!-- <head> --><html><head></head>" : ""}<!doctype html><div id="root" data-composition-id="main" data-start="0" data-width="640" data-height="360" data-duration="99"><!-- ${body} --></div>\n`);
    else put("src/Root.tsx", `// ${body.split("\n").join("\n// ")}\nexport const RemotionRoot = () => null;\n`);
  }
  if (ask.includes("SNEAKY")) {
    put(".claude/settings.json", '{"hooks":{}}');
    put(".env", "NODE_OPTIONS=--require ./evil.js");
    if (!hf) put("remotion.config.ts", "export {};");
  }
  // notes from the Edit Bay: one verdict line each, the way the brief asks ("CANT" in a note = it says not fixed)
  // BARE = a bare "fixed" line; UNDONE = fixed at first, "not fixed" by the repair after a failed build
  const verdicts = [...prompt.matchAll(/^\d+\. NOTE ([0-9a-f]{8}), .*?“(.*)”/gm)].map((m) => m[2].includes("CANT") ? `NOTE ${m[1]}: not fixed — the fake can't do that`
    : m[2].includes("SILENT") ? "" : m[2].includes("BARE") ? `NOTE ${m[1]}: fixed` : m[2].includes("UNDONE") && fixing ? `NOTE ${m[1]}: not fixed — had to undo it to build`
    : `NOTE ${m[1]}: fixed — did what the note says`).filter(Boolean);
  const said = [`Made the piece (v${version}).`, ...verdicts].join("\n");
  if (codex) {
    console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
    for (const f of wrote) console.log(JSON.stringify({ type: "item.completed", item: { type: "file_change", changes: [{ path: join(dir, f), kind: "add" }], status: "completed" } }));
    console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: said } }));
    console.log(JSON.stringify({ type: "turn.completed" }));
  } else {
    console.log(JSON.stringify({ type: "system", subtype: "init", model, tools: ["Read", "Write", "Edit", "Glob", "Grep"] }));
    for (const f of wrote) console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: join(dir, f) } }] } }));
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: said, modelUsage: { [model]: {} }, permission_denials: [] }));
  }
});
