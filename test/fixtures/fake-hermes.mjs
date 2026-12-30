#!/usr/bin/env node
// Stands in for `hermes send --to … --json --file -` in tests: records what would have been posted to Discord
// ($HERMES_HOME/sent.log), never talks to anything. $HERMES_HOME/fail ("<times> <exit code> <message>") makes the next
// sends fail; $HERMES_HOME/slow (ms) makes it hang first, to be killed mid-send.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const home = process.env.HERMES_HOME, os = process.ppid;
let text = "";
for await (const c of process.stdin) text += c;
appendFileSync(`${home}/sent.log`, JSON.stringify({ args: process.argv.slice(2), text, env: Object.keys(process.env).sort(), at: Date.now() }) + "\n");
if (existsSync(`${home}/slow`)) await new Promise((r) => setTimeout(r, Number(readFileSync(`${home}/slow`, "utf8"))));
// the OS that started this was killed while it hung (jot.test.ts, "a reminder cut off mid-send"): nobody is listening, and
// waking up later it took the "fail" the next test had just written for its own send (2026-12-25, on a busy machine)
if (process.ppid !== os) process.exit(1);
if (existsSync(`${home}/fail`)) {
  const [times, code, ...msg] = readFileSync(`${home}/fail`, "utf8").trim().split(" ");
  if (Number(times) <= 1) rmSync(`${home}/fail`); else writeFileSync(`${home}/fail`, `${Number(times) - 1} ${code} ${msg.join(" ")}`);
  console.log(JSON.stringify({ error: msg.join(" ") }));
  process.exit(Number(code));
}
console.log(JSON.stringify({ success: true, platform: "discord", note: "Sent to discord home channel (chat_id: 1)" }));
