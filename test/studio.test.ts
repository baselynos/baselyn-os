// Studio → Generate: a job of N images runs as N one-image Codex runs side by side (up to studio.maxConcurrent).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
let LOG = "", CTRL = "";

before(async () => {
  box = await sandbox();
  const cfgPath = join(box.dir, "config.json"), cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.studio.maxConcurrent = 4;
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const bin = join(box.dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "fixtures", "fake-codex-images.mjs")}" "$@"\n`);
  chmodSync(join(bin, "codex"), 0o755);
  LOG = join(box.dir, "codex.log"); CTRL = join(box.dir, "codex.ctrl");
  srv = await start(box, { PATH: `${bin}:${process.env.PATH}`, CODEX_HOME: join(box.dir, "codex-home"), FAKE_CODEX_LOG: LOG, FAKE_CODEX_CTRL: CTRL, FAKE_CODEX_MS: "500" });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

// Waits for the job itself, not a clock: four processes can take seconds to start on a busy machine, and the fake's takes
// wait up to 20 s each for one another, so even Studio running them one by one ends well inside this.
async function finished(id: string) {
  for (const until = Date.now() + 120_000; Date.now() < until; await new Promise((r) => setTimeout(r, 100))) {
    const j = (await api.get("/os/api/studio")).data.jobs.find((x: any) => x.id === id);
    if (j && (j.status === "done" || j.status === "failed")) return j;
  }
  throw new Error("job never finished");
}
// the fake's start/end log: one line per event, "start|end <ms> <brief> <pid>"
const events = () => readFileSync(LOG, "utf8").trim().split("\n").map((l) => l.split(" "));
// the most Codex runs that were going at once
const peak = () => { let n = 0, max = 0; for (const [w] of events().sort((a, b) => +a[1] - +b[1] || (a[0] === "end" ? -1 : 1))) max = Math.max(max, n += w === "start" ? 1 : -1); return max; };
// each Codex run's start and end, by process
const runs = () => { const by = new Map<string, number[]>(); for (const [w, at, , pid] of events()) (by.get(pid) ?? by.set(pid, [0, 0]).get(pid)!)[w === "start" ? 0 : 1] = +at; return [...by.values()]; };

test("Download: a Library file with ?download=1 comes as an attachment under its own name; without it, inline as before", async () => {
  const p = "Inbox/Bruce/2026-10-26_logo café__studio.png";
  mkdirSync(join(box.library, "Inbox", "Bruce"), { recursive: true });
  writeFileSync(join(box.library, p), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64"));
  const get = (q: string) => fetch(`${box.base}/os/api/library/file?path=${encodeURIComponent(p)}${q}`, { headers: { cookie: `bwos=${TOKEN}` } });
  const dl = await get("&download=1");
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("content-disposition"), `attachment; filename*=UTF-8''${encodeURIComponent("2026-10-26_logo café__studio.png")}`);
  assert.equal(dl.headers.get("content-type"), "image/png");
  assert.equal((await dl.arrayBuffer()).byteLength, 70);
  const shown = await get("");
  assert.equal(shown.headers.get("content-disposition"), null, "the picture in the page isn't a download");
  await shown.arrayBuffer();
});

test("4 images run side by side, each lands in the Library as its own take", async () => {
  const r = await api.post("/os/api/studio/generate", { prompt: "server rack at dusk", count: 4 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const j = await finished(r.data.id);
  assert.equal(j.status, "done");
  assert.equal(j.outputs.length, 4);
  assert.equal(peak(), 4, "all four Codex runs overlapped");
  // measured on the runs themselves, so a slow process start on a busy machine doesn't count against it
  const took = runs(), span = Math.max(...took.map(([, e]) => e)) - Math.min(...took.map(([s]) => s));
  assert.equal(took.length, 4);
  assert.ok(span < took.reduce((sum, [s, e]) => sum + e - s, 0), "about as long as one image, not four in a row");
  assert.deepEqual(j.outputs.map((p: string) => p.match(/-(\d)__studio\.png$/)?.[1]).sort(), ["1", "2", "3", "4"]);
  for (const p of j.outputs) assert.ok(existsSync(join(box.library, p)));
});

test("a take that fails doesn't sink the job: 3 of 4 made, and the reason is kept", async () => {
  writeFileSync(CTRL, "fail:3");
  writeFileSync(LOG, "");
  const j = await finished((await api.post("/os/api/studio/generate", { prompt: "gear shot", count: 4 })).data.id);
  assert.equal(j.status, "done");
  assert.equal(j.outputs.length, 3);
  assert.match(j.note, /3 of 4 made — image tool rate limited/);
  assert.equal(j.error, null);
});

test("one image that fails marks the job failed with Codex's reason", async () => {
  writeFileSync(CTRL, "fail:1");
  const j = await finished((await api.post("/os/api/studio/generate", { prompt: "poster", count: 1 })).data.id);
  assert.equal(j.status, "failed");
  assert.equal(j.error, "image tool rate limited");
});
