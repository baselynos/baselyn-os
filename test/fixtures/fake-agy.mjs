// Stand-in for Studio's `agy --sandbox --model <m> --output-format stream-json --print-timeout <s> -p <brief>`, the way
// agy 1.4.2 answers: an init event with the conversation id, the picture saved in <FAKE_AGY_BRAIN>/<conversation id>/,
// and a result event whose reply names the file. FAKE_AGY_IMAGE is the picture it "makes" (copied byte for byte).
// Also the Sign-ins side (server/signins.ts): `--version` (1.4.2), the usage check (`--output-format json -p /usage`:
// the plan's limits, the way agy 1.4.2 answers, no model call), the Test's ping (`--output-format json -p …`: one JSON
// object, status SUCCESS), and the Sign in terminal (no -p: interactive, it asks how to sign in and exits here).
// FAKE_AGY_LOG gets one JSON line per run (not --version or /usage, which go to FAKE_AGY_USAGE_LOG): its args, working
// folder, updater setting, session bus, any SSH variables, which references it could see and when it started; and one
// more when it ends ({end, pid}).
// FAKE_AGY_CTRL picks a case:
//   fail     signed out: the AGY_ERROR line on stderr, a result that isn't SUCCESS, exit 3
//   nousage  /usage answers SUCCESS with no limits in it (says nothing either way); everything else as usual
//   broken   won't start: --version dies the way agy did on a CPU without AVX (illegal instruction)
//   retry    two tries saved; the reply names the first (the one the image subagent kept), the second is newer
//   nopath   two pictures saved, the reply names neither
//   outside  nothing saved; the reply names FAKE_AGY_OUTSIDE, a picture that isn't agy's
// Without --sandbox a headless run can't do anything, so it saves nothing (agy auto-denies there).
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const args = process.argv.slice(2);
const prompt = args[args.indexOf("-p") + 1] ?? "";
const refs = [...prompt.matchAll(/\/\S+\/reference-\d\.\w+/g)].map((m) => m[0].replace(/[,.]$/, ""));
const ctrl = process.env.FAKE_AGY_CTRL && existsSync(process.env.FAKE_AGY_CTRL) ? readFileSync(process.env.FAKE_AGY_CTRL, "utf8").trim() : "";
if (args[0] === "--version") {
  if (ctrl === "broken") { console.error("Illegal instruction (core dumped)"); process.exit(132); }
  console.log("1.4.2");
  process.exit(0);
}
const seen = { args, cwd: process.cwd(), noUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null, refs: refs.map((p) => ({ p, there: existsSync(p) })),
  bus: process.env.DBUS_SESSION_BUS_ADDRESS ?? null, ssh: ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"].filter((k) => process.env[k]), at: Date.now(), pid: process.pid };
if (prompt === "/usage") {
  if (process.env.FAKE_AGY_USAGE_LOG) appendFileSync(process.env.FAKE_AGY_USAGE_LOG, JSON.stringify(seen) + "\n");
  if (ctrl === "fail") {
    console.error("AGY_ERROR: Authentication expired. Please log back in.");
    console.log(JSON.stringify({ conversation_id: "", status: "ERROR", response: "", error: "Authentication expired. Please log back in." }));
    process.exit(3);
  }
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000; // the same reset times all hour, as agy's are
  const reset = (h) => new Date(hourStart + h * 3_600_000).toISOString().replace(/\.\d+Z$/, "Z");
  const groups = ctrl === "nousage" ? [] : [
    { name: "Gemini Models", buckets: [
      { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.9587646722793579, reset_time: reset(157.5) },
      { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.9847558736801147, reset_time: reset(4.3) },
    ] },
    { name: "Claude and GPT models", buckets: [{ id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1, reset_time: reset(160) }] },
  ];
  console.log(JSON.stringify({ conversation_id: "", status: "SUCCESS", response: groups.flatMap((g) => g.buckets.map((b) => `${g.name}\t${b.name}\t${Math.round(b.remaining_fraction * 100)}%\t${b.reset_time}`)).join("\n"),
    duration_seconds: 0, num_turns: 0, ...(groups.length ? { command: { name: "usage", data: { groups } } } : {}) }));
  process.exit(0);
}
if (process.env.FAKE_AGY_LOG) {
  appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(seen) + "\n");
  process.on("exit", () => appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({ end: Date.now(), pid: process.pid }) + "\n")); // to see which runs overlapped
}
if (args.includes("--dangerously-skip-permissions")) { console.error("AGY_ERROR: the fake refuses --dangerously-skip-permissions"); process.exit(9); }

// the Sign in terminal: agy with no prompt is interactive; signed out, it asks how to sign in
if (!args.includes("-p")) {
  console.log("Select login method\n› 1. Google OAuth");
  process.exit(0);
}
// the Sign-ins Test: one JSON object
if (args[args.indexOf("--output-format") + 1] === "json") {
  const conversation_id = randomUUID();
  if (ctrl === "fail") {
    console.error("AGY_ERROR: Authentication expired. Please log back in.");
    console.log(JSON.stringify({ conversation_id, status: "ERROR", response: "", error: "Authentication expired. Please log back in." }));
    process.exit(3);
  }
  console.log(JSON.stringify({ conversation_id, status: "SUCCESS", response: args.includes("--sandbox") ? "ok\n" : "", duration_seconds: 1, num_turns: 1,
    usage: { input_tokens: 18148, output_tokens: 1, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 18149 } }));
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (e) => console.log(JSON.stringify(e));
const conv = randomUUID();
out({ event: "init", conversation_id: conv, init: { model: args[args.indexOf("--model") + 1], cwd: process.cwd(), permission_mode: "request-review" } });
out({ event: "step_update", step_update: { conversation_id: conv, step_index: 0, state: "DONE", step_type: "user_input" } });
await sleep(Number(process.env.FAKE_AGY_MS ?? 200));
// a run that worked reports its tokens the way agy 1.4.2 does
const USAGE = { input_tokens: 60000, output_tokens: 800, thinking_tokens: 4000, cache_read_tokens: 20000, total_tokens: 64800 };
const result = (status, response, extra = {}) => out({ event: "result", result: { conversation_id: conv, status, response, duration_seconds: 1, num_turns: 1, ...(status === "SUCCESS" ? { usage: USAGE } : {}), ...extra } });

if (ctrl === "fail") {
  console.error("AGY_ERROR: Authentication expired. Please log back in.");
  result("ERROR", "", { error: "Authentication expired. Please log back in." });
  process.exit(3);
}
if (!args.includes("--sandbox")) { result("SUCCESS", "I couldn't run the image tool here."); process.exit(0); }

const dir = join(process.env.FAKE_AGY_BRAIN, conv);
mkdirSync(dir, { recursive: true });
const image = readFileSync(process.env.FAKE_AGY_IMAGE);
const save = async (name, bytes = image) => { await sleep(15); const p = join(dir, `${name}_${Date.now()}.jpg`); writeFileSync(p, bytes); return p; };

if (ctrl === "outside") result("SUCCESS", `The image is saved at ${process.env.FAKE_AGY_OUTSIDE}`);
else if (ctrl === "retry") {
  const kept = await save("kept");
  await save("second_try", Buffer.concat([image, Buffer.from("second try")]));
  result("SUCCESS", `Here is your image:\n\n- **Saved File Path**: \n  [${kept}](file://${kept})`);
} else if (ctrl === "nopath") {
  await save("first", Buffer.concat([image, Buffer.from("first")]));
  await save("newest");
  result("SUCCESS", "Done: one image made.");
} else {
  const p = join(dir, `studio_image_${Date.now()}.jpg`);
  copyFileSync(process.env.FAKE_AGY_IMAGE, p);
  result("SUCCESS", `The image is saved at \`${p}\`.`);
}
