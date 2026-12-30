// Stand-in for Studio's `codex exec --json … -- <prompt>`: one thread, one 1×1 PNG in $CODEX_HOME/generated_images/<thread>/.
// FAKE_CODEX_LOG gets "start|end <ms> <brief> <pid>" lines (to prove runs overlap); a take named in FAKE_CODEX_CTRL ("fail:3") fails.
// With a log, the takes of one job ("take 2 of 4") wait for each other before they finish, so they overlap however slowly
// a busy machine starts processes. A take whose peers never come gives up after 20 s, and the overlap check fails instead.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

if (process.argv[2] !== "exec") { console.log(JSON.stringify({ models: [] })); process.exit(0); } // e.g. `codex debug models` at startup
const prompt = process.argv.at(-1) ?? "";
const take = Number(prompt.match(/take (\d+) of/)?.[1] ?? 1);
const peers = Number(prompt.match(/take \d+ of (\d+)/)?.[1] ?? 1);
const brief = createHash("sha1").update(prompt.replace(/take \d+ of/, "take of")).digest("hex").slice(0, 8); // the same for every take of a job
const LOG = process.env.FAKE_CODEX_LOG;
const log = (w) => LOG && appendFileSync(LOG, `${w} ${Date.now()} ${brief} ${process.pid}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const started = () => readFileSync(LOG, "utf8").split("\n").filter((l) => l.startsWith("start ") && l.split(" ")[2] === brief).length;
const thread = randomUUID();
log("start");
console.log(JSON.stringify({ type: "thread.started", thread_id: thread }));
if (LOG) for (const until = Date.now() + 20_000; started() < peers && Date.now() < until; ) await sleep(10);
await sleep(Number(process.env.FAKE_CODEX_MS ?? 400)); // after the last take started, so no end shares its millisecond
const ctrl = process.env.FAKE_CODEX_CTRL && existsSync(process.env.FAKE_CODEX_CTRL) ? readFileSync(process.env.FAKE_CODEX_CTRL, "utf8").trim() : "";
if (ctrl === `fail:${take}`) {
  console.log(JSON.stringify({ type: "turn.failed", error: { message: "image tool rate limited" } }));
  log("end");
  process.exit(1);
}
const dir = join(process.env.CODEX_HOME, "generated_images", thread);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "image.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64"));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: `take ${take} done` } }));
log("end");
