// Talk it out + Jade's Digest, end to end against the real server with a fake Whisper service and a fake codex.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { crc32 } from "node:zlib";
import { execFileSync, spawnSync, type ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, whisper: Server, whisperUrl = "";
const log = { codex: "" };
const W = { fail: false, calls: 0, lastFilename: "" };
const TRANSCRIPT = "So the real reason I built this is simple. Um, you know, I kept dropping ideas. I had a thought in the car and it was gone by the time I got home. By the way my address is 12 Main Street.";
const st: Record<string, any> = {};

before(async () => {
  whisper = createServer((req, res) => {
    if (req.url === "/health") { res.end(JSON.stringify({ ok: true, model: "large-v3", device: "cuda" })); return; }
    let body = "";
    req.on("data", (d) => (body += d.toString("latin1"))).on("end", () => {
      W.calls++;
      W.lastFilename = body.match(/filename="([^"]+)"/)?.[1] ?? "";
      if (W.fail) { res.writeHead(500); res.end(JSON.stringify({ detail: "CUDA out of memory" })); return; }
      res.end(JSON.stringify({ success: true, text: TRANSCRIPT, language: "en", duration: 12.4, model: "large-v3", device: "cuda" }));
    });
  });
  await new Promise<void>((r) => whisper.listen(0, "127.0.0.1", () => r()));
  whisperUrl = `http://127.0.0.1:${(whisper.address() as any).port}`;
  box = await sandbox();
  configure(box, (c) => { c.instance = { ...c.instance, about: "Teaches welding on weekends." }; });
  log.codex = join(box.dir, "codex-prompts.log");
  srv = await start(box, { BWOS_WHISPER_URL: whisperUrl, BWOS_CODEX_BIN: resolve(import.meta.dirname, "fixtures/fake-codex.mjs"), FAKE_CODEX_LOG: log.codex });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); whisper?.close(); });

const until = async <T,>(fn: () => Promise<T>, ok: (v: T) => boolean) => {
  for (let i = 0; i < 100; i++) { const v = await fn(); if (ok(v)) return v; await new Promise((r) => setTimeout(r, 60)); }
  throw new Error("timed out");
};
async function upload(pid: string, buf: Buffer, name: string, dest: string) {
  const s = await api.post(`/os/api/content/${pid}/uploads`, { name, size: buf.length, dest });
  await api.put(`/os/api/content/uploads/${s.data.id}?offset=0`, new Uint8Array(buf), { "x-chunk-crc32": (crc32(buf) >>> 0).toString(16) });
  await api.post(`/os/api/content/uploads/${s.data.id}/complete`);
  return (await until(() => api.get(`/os/api/content/uploads/${s.data.id}`), (r) => r.data.state === "done")).data;
}

test("a voice take is kept in the project folder and transcribed, with the transcript saved next to it", async () => {
  const p = await api.post("/os/api/content", { title: "Idea capture", folder: { mode: "create", rootId: "yt" }, fields: { outcome: "Viewers set up a capture habit" } });
  st.p = p.data;
  await api.put(`/os/api/content/${p.data.id}/script`, { text: "# Script\n\nOld opening.\n", baseSha: (await api.get(`/os/api/content/${p.data.id}`)).data.script.sha });
  const status = await api.get("/os/api/content/talk/status");
  assert.equal(status.data.whisper.ok, true);
  assert.equal(status.data.whisper.model, "large-v3");

  const up = await upload(p.data.id, randomBytes(4000), "2026-09-28 0915 talk-it-out.webm", "voice");
  assert.match(up.finalRel, /03-audio\/raw\/talk-it-out\/2026-09-28 0915 talk-it-out\.webm$/);
  const t = await api.post(`/os/api/content/${p.data.id}/takes`, { assetId: up.assetId, title: "Why I built capture" });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  const ready = (await until(() => api.get(`/os/api/content/takes/${t.data.id}`), (r) => r.data.state !== "transcribing")).data;
  assert.equal(ready.state, "ready", ready.error);
  assert.equal(ready.transcript, TRANSCRIPT);
  assert.equal(ready.duration, 12.4);
  assert.equal(W.lastFilename, "2026-09-28 0915 talk-it-out.webm", "the original recording is what Whisper gets");
  const dir = join(box.yt, p.data.folder, "03-audio", "raw", "talk-it-out");
  assert.deepEqual(readdirSync(dir).filter((n) => !n.startsWith(".")).sort(), ["2026-09-28 0915 talk-it-out.transcript.txt", "2026-09-28 0915 talk-it-out.webm"]);
  assert.match(readFileSync(join(dir, "2026-09-28 0915 talk-it-out.transcript.txt"), "utf8"), /I kept dropping ideas/);
  assert.match(readFileSync(join(box.yt, p.data.folder, "00-admin", "asset-manifest.csv"), "utf8"), /talk-it-out\.transcript\.txt,transcript of/);
  st.take = ready;
});

test("suggestions use only the transcript and the context Bruce ticks; quotes are checked against the transcript", async () => {
  const r = await api.post(`/os/api/content/takes/${st.take.id}/versions`, { context: { brief: true, script: false } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const t = (await until(() => api.get(`/os/api/content/takes/${st.take.id}`), (x) => x.data.versions[0]?.state !== "working")).data;
  const v = t.versions[0];
  assert.equal(v.state, "done", v.error);
  assert.deepEqual(v.context, ["brief", "names"]);
  assert.match(readFileSync(log.codex, "utf8"), /NAME SPELLINGS.*Mira, Apollo/);
  assert.equal(v.talkingPoints.length, 2);
  assert.match(v.draft, /^HOOK/);
  assert.deepEqual(v.cuts.map((c: any) => c.found), [true, false], "a quote that isn't in the transcript is flagged");
  assert.equal(v.cautions[0].found, true);
  const prompt = readFileSync(log.codex, "utf8");
  assert.match(prompt, /PROJECT BRIEF \(Bruce chose to include this\)/);
  assert.match(prompt, /Viewers set up a capture habit/);
  assert.doesNotMatch(prompt, /CURRENT SCRIPT/, "script not ticked → not sent");
  assert.doesNotMatch(prompt, /Old opening/);
  assert.match(prompt, /I kept dropping ideas/);
  assert.match(prompt, /About Bruce: Teaches welding on weekends\./, "the owner's own line about themselves");
  assert.doesNotMatch(await (await fetch(`${box.base}/`, { headers: { cookie: `bwos=${TOKEN}` } })).text(), /welding/, "and no page gets it");
  st.v1 = v;
});

test("Bruce's edits and feedback drive the next version; the raw transcript is never overwritten", async () => {
  await api.patch(`/os/api/content/versions/${st.v1.id}`, { editedDraft: "HOOK\nMY OWN EDITED LINE." });
  await api.patch(`/os/api/content/takes/${st.take.id}`, { transcriptEdited: TRANSCRIPT.replace("12 Main Street", "[address removed]") });
  await api.post(`/os/api/content/takes/${st.take.id}/versions`, { feedback: "Tighter, drop the address", context: { brief: false, script: true, names: false } });
  const t = (await until(() => api.get(`/os/api/content/takes/${st.take.id}`), (x) => x.data.versions[1]?.state === "done" || x.data.versions[1]?.state === "failed")).data;
  assert.equal(t.transcript, TRANSCRIPT, "raw transcript kept");
  assert.match(t.transcriptEdited, /\[address removed\]/);
  const v2 = t.versions[1];
  assert.equal(v2.n, 2);
  assert.equal(v2.feedback, "Tighter, drop the address");
  assert.deepEqual(v2.context, ["script"]);
  const prompt = readFileSync(log.codex, "utf8").split("=====END=====").at(-2)!;
  assert.match(prompt, /MY OWN EDITED LINE/, "his edited draft is the base");
  assert.match(prompt, /Tighter, drop the address/);
  assert.match(prompt, /CURRENT SCRIPT/);
  assert.doesNotMatch(prompt, /12 Main Street/, "his transcript corrections are what's sent");
  assert.doesNotMatch(prompt, /PROJECT BRIEF/);
  st.v2 = v2;
});

test("sending a draft to the script makes a proposal — the script file isn't touched until Bruce accepts", async () => {
  const file = join(box.yt, st.p.folder, "01-script", "script.md");
  const before = readFileSync(file, "utf8");
  const r = await api.post(`/os/api/content/versions/${st.v2.id}/propose`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.versions[1].proposedDraftId);
  assert.equal(readFileSync(file, "utf8"), before);
  const d = await api.get(`/os/api/content/${st.p.id}`);
  const draft = d.data.drafts.find((x: any) => x.id === r.data.versions[1].proposedDraftId);
  assert.equal(draft.author, "talk-it-out");
  assert.equal(draft.state, "proposed");
  assert.match(draft.body, /tighter/);
  assert.match(draft.note, /From Talk it out/);
  // "add to the end" keeps what was there and adds the draft under a heading
  const sha = d.data.script.sha;
  const acc = await api.post(`/os/api/content/${st.p.id}/drafts/${draft.id}`, { action: "append", baseSha: sha });
  assert.equal(acc.data.state, "accepted");
  const after = readFileSync(file, "utf8");
  assert.ok(after.startsWith(before.trimEnd()), "existing script kept");
  assert.match(after, /---\n\n## From Talk it out — “Why I built capture”, v2/);
  assert.match(after, /tighter/);
});

test("a failed transcription says why and can be retried; a failed suggestion run says why", async () => {
  W.fail = true;
  const up = await upload(st.p.id, randomBytes(3000), "second take.m4a", "voice");
  const t = await api.post(`/os/api/content/${st.p.id}/takes`, { assetId: up.assetId });
  const failed = (await until(() => api.get(`/os/api/content/takes/${t.data.id}`), (r) => r.data.state !== "transcribing")).data;
  assert.equal(failed.state, "failed");
  assert.match(failed.error, /CUDA out of memory/);
  assert.equal((await api.post(`/os/api/content/takes/${t.data.id}/versions`, {})).status, 409, "no suggestions without a transcript");
  W.fail = false;
  await api.post(`/os/api/content/takes/${t.data.id}/transcribe`);
  const ok = (await until(() => api.get(`/os/api/content/takes/${t.data.id}`), (r) => r.data.state !== "transcribing")).data;
  assert.equal(ok.state, "ready");

  await api.patch(`/os/api/content/takes/${t.data.id}`, { transcriptEdited: "MAKE CODEX FAIL please" });
  await api.post(`/os/api/content/takes/${t.data.id}/versions`, {});
  const bad = (await until(() => api.get(`/os/api/content/takes/${t.data.id}`), (r) => r.data.versions[0]?.state !== "working")).data;
  assert.equal(bad.versions[0].state, "failed");
  assert.match(bad.versions[0].error, /fake failure/);
});

test("only this project's audio or video can be a take", async () => {
  const img = await upload(st.p.id, randomBytes(500), "frame.png", "image");
  assert.equal((await api.post(`/os/api/content/${st.p.id}/takes`, { assetId: img.assetId })).status, 400);
  const other = await api.post("/os/api/content", { title: "Other", folder: { mode: "create", rootId: "yt" } });
  const up = await upload(other.data.id, randomBytes(800), "theirs.m4a", "voice");
  assert.equal((await api.post(`/os/api/content/${st.p.id}/takes`, { assetId: up.assetId })).status, 400);
});

test("Jade's digest: stored runs parsed into dated picks with their links; failures and silent days shown as such", async () => {
  const dir = join(box.dir, "digest");
  mkdirSync(dir, { recursive: true });
  const wrap = (resp: string) => `# Cron Job: Jade morning YouTube + Reddit outlier digest\n\n**Job ID:** 1d4272ce4b35\n\n## Prompt\n\n[IMPORTANT: …]\n\n1. not an item — this is the prompt\n\n## Response\n\n${resp}\n`;
  writeFileSync(join(dir, "2026-09-28_15-04-05.md"), wrap(`# Jade morning picks — 2026-09-28

The YouTube capture showed menus, not videos. Today's links come from Reddit.

**Top picks**

1. 🗺️ **A living map for your homelab**
   **Reddit:** [Automated-map discussion](https://www.reddit.com/r/selfhosted/comments/1wq3tkj/x/) · [Homelable project](https://github.com/Pouzor/homelable)
   Homelable can import Proxmox inventory. **Signal:** about 4k stars.

2. ⚡ **[Faster prompt-lookup drafting in llama.cpp](https://www.reddit.com/r/LocalLLaMA/comments/1wr5ylm/x/)** · Reddit
   Up to 41.6× faster *draft-token lookup*.`));
  writeFileSync(join(dir, "2026-09-26_15-01-11.md"), wrap("[CRON_FAILURE]\nThe collection script exited with code -15."));
  writeFileSync(join(dir, "2026-09-22_15-05-39.md"), wrap(`# Jade morning picks — 2026-09-22

## Top picks

**1. 🧠 Building a Harness with Jev**
**YouTube:** https://www.youtube.com/watch?v=VE5dsWll06M
A focused walkthrough. **Signal:** 103K views.

**2. 🐳 WhatsNewDock: Docker updates with changelogs**
**Reddit:** [release thread](https://www.reddit.com/r/selfhosted/comments/1wj7qvy/x/) • [GitHub](https://github.com/TheRealChickenlegs/WhatsNewDock)
Multi-host monitor.`));
  writeFileSync(join(dir, "2026-09-25_15-03-41.md"), wrap("[SILENT]"));
  const r = await api.get("/os/api/content/digest");
  assert.equal(r.data.available, true);
  const [a, b, c, e] = r.data.runs;
  assert.equal(e.date, "2026-09-22");
  assert.deepEqual(e.items.map((i: any) => i.title), ["Building a Harness with Jev", "WhatsNewDock: Docker updates with changelogs"]);
  assert.deepEqual(e.items[0].links, [{ text: "YouTube", url: "https://www.youtube.com/watch?v=VE5dsWll06M" }]);
  assert.equal(e.items[1].links.length, 2);
  assert.equal(a.date, "2026-09-28");
  assert.equal(a.state, "ok");
  assert.equal(a.items.length, 2);
  assert.equal(a.items[0].title, "A living map for your homelab");
  assert.deepEqual(a.items[0].links.map((l: any) => l.url), ["https://www.reddit.com/r/selfhosted/comments/1wq3tkj/x/", "https://github.com/Pouzor/homelable"]);
  assert.equal(a.items[1].title, "Faster prompt-lookup drafting in llama.cpp");
  assert.equal(a.items[0].summary, "Homelable can import Proxmox inventory. Signal: about 4k stars.", "source lines and URLs stay out of the summary");
  assert.match(a.intro, /capture showed menus/);
  assert.equal(b.state, "failed");
  assert.match(b.intro, /exited with code -15/);
  assert.equal(c.state, "silent");
  // saving a pick keeps where it came from
  const idea = await api.post("/os/api/content/ideas", { url: a.items[0].links[0].url, title: a.items[0].title, note: `From Jade's digest, ${a.date}`, source: "digest", tags: ["jade-digest"] });
  assert.equal(idea.data.source, "digest");
  assert.ok(existsSync(join(dir, "2026-09-28_15-04-05.md")), "the digest files are only read");
});

// 2026-09-28: a browser without the Mac's mic permission recorded three −91 dB takes that Whisper called "Thank you."
test("a silent take is caught before Whisper (ffmpeg measures it); a real one still goes through", { skip: spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0 ? "no ffmpeg on this machine" : false }, async () => {
  const make = (name: string, src: string) => {
    const f = join(box.dir, name);
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", src, "-t", "3", "-c:a", "libopus", "-b:a", "64k", "-y", f]);
    return readFileSync(f);
  };
  const before = W.calls;
  const silent = await upload(st.p.id, make("silent.webm", "anullsrc=r=48000:cl=mono"), "2026-09-28 1334 talk-it-out.webm", "voice");
  const t1 = await api.post(`/os/api/content/${st.p.id}/takes`, { assetId: silent.assetId });
  const r1 = (await until(() => api.get(`/os/api/content/takes/${t1.data.id}`), (r) => r.data.state !== "transcribing")).data;
  assert.equal(r1.state, "failed");
  assert.match(r1.error, /silent .*Privacy & Security → Microphone/);
  assert.equal(W.calls, before, "a silent take never reaches Whisper");

  const tone = await upload(st.p.id, make("tone.webm", "sine=frequency=220:sample_rate=48000"), "2026-09-28 1340 talk-it-out.webm", "voice");
  const t2 = await api.post(`/os/api/content/${st.p.id}/takes`, { assetId: tone.assetId });
  const r2 = (await until(() => api.get(`/os/api/content/takes/${t2.data.id}`), (r) => r.data.state !== "transcribing")).data;
  assert.equal(r2.state, "ready", r2.error);
  assert.equal(W.calls, before + 1);
});
