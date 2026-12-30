// Studio → Songs against the real server and a stand-in ACE-Step (the real one is ACE-Step 1.5 on Helios' GPU): what
// the OS asks for, following the task until it's done, saving every take into the Library, failures, a file link that
// points somewhere else, Polish, and the agent routes.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, client, AGENT_KEY, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, ace: Server, api: ReturnType<typeof client>;
// what the stand-in was asked, and how each task should end
const A = { released: [] as any[], queries: 0, down: false, release: false, tasks: new Map<string, { polls: number; outcome: "ok" | "fail" | "evil" | "never" | "redirect" | "na" | "held"; takes: number }>() };
const audio = Buffer.alloc(4096, 7); // not a real MP3, just bytes that are clearly a file

const readJson = async (req: any) => { let s = ""; for await (const c of req) s += c; return s ? JSON.parse(s) : {}; };
const wrap = (data: unknown) => JSON.stringify({ data, code: 200, error: null, timestamp: Date.now(), extra: null });

// the lyric writer is a stand-in Codex that logs what it was asked (Claude is "not installed" here)
const CODEX_LOG = join(tmpdir(), `bwos-songs-codex-${process.pid}.log`);
const ENV = () => ({ BWOS_SONGS_URL: `http://127.0.0.1:${(ace.address() as any).port}`, BWOS_NOTIFY_SLOW_MS: "1", BWOS_SONGS_JOB_SECONDS: "20",
  BWOS_CODEX_BIN: resolve(import.meta.dirname, "fixtures/fake-codex.mjs"), FAKE_CODEX_LOG: CODEX_LOG, BWOS_CLAUDE_BIN: "/nonexistent" });
const lastWriterPrompt = () => { const log = existsSync(CODEX_LOG) ? readFileSync(CODEX_LOG, "utf8") : ""; const parts = log.split("=====END=====").filter((x) => x.includes("You write original song lyrics")); return parts.at(-1) ?? ""; };
before(async () => {
  writeFileSync(CODEX_LOG, "");
  ace = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/health") return res.end(wrap({ status: "ok", service: "ACE-Step API", version: "1.0" }));
    if (u.pathname === "/v1/models") return res.end(wrap({ models: [{ name: "acestep-v15-turbo", is_default: true }], default_model: "acestep-v15-turbo" }));
    if (u.pathname === "/v1/stats") return res.end(wrap({ jobs: { total: 3, queued: 1, running: 1, succeeded: 1, failed: 0 }, queue_size: 1, queue_maxsize: 200, avg_job_seconds: 12.5 }));
    if (u.pathname === "/release_task" && req.method === "POST") {
      const b = await readJson(req);
      A.released.push(b);
      const id = `task-${A.released.length}`;
      const q = b.sample_query ?? b.prompt ?? "";
      const outcome = /fail me/.test(q) ? "fail" : /evil link/.test(q) ? "evil" : /never ends/.test(q) ? "never" : /redirect me/.test(q) ? "redirect" : /no metas/.test(q) ? "na" : /held back/.test(q) ? "held" : "ok";
      A.tasks.set(id, { polls: 0, outcome, takes: Number(b.batch_size) || 1 });
      return res.end(wrap({ task_id: id, status: "queued", queue_position: 1 }));
    }
    if (u.pathname === "/query_result" && req.method === "POST") {
      A.queries++;
      if (A.down) { res.statusCode = 503; return res.end(JSON.stringify({ detail: "down for the test" })); }
      const b = await readJson(req);
      const rows = (b.task_id_list ?? []).map((id: string) => {
        const t = A.tasks.get(id);
        if (!t) return null;
        t.polls++;
        if (t.outcome === "held" ? !A.release : t.polls < 2 || t.outcome === "never") return { task_id: id, status: 0, result: "[]" };
        if (t.outcome === "fail") return { task_id: id, status: 2, result: JSON.stringify([{ status: 2, error: "CUDA out of memory" }]) };
        const takes = Array.from({ length: t.takes }, (_, i) => ({
          file: t.outcome === "evil" ? `http://evil.example/v1/audio?path=%2Ftmp%2F${id}-${i}.mp3` : t.outcome === "redirect" ? `/v1/audio?path=redirect-${id}` : `/v1/audio?path=%2Ftmp%2F${id}-${i}.mp3`,
          status: 1, prompt: "polished caption", lyrics: "[Verse]\nla la", metas: t.outcome === "na" ? { bpm: "N/A", duration: 30, keyscale: "N/A", timesignature: "N/A" } : { bpm: 104, duration: 30, keyscale: "A minor", timesignature: "4" },
          seed_value: "111,222,333,444", lm_model: "acestep-5Hz-lm-1.7B", dit_model: "acestep-v15-turbo",
        }));
        return { task_id: id, status: 1, result: JSON.stringify(takes) };
      }).filter(Boolean);
      return res.end(wrap(rows));
    }
    if (u.pathname === "/v1/audio" && u.searchParams.get("path")?.startsWith("redirect-")) { res.writeHead(302, { location: "http://127.0.0.1:9/secret" }); return res.end(); }
    if (u.pathname === "/v1/audio") { res.setHeader("content-type", "audio/mpeg"); return res.end(audio); }
    if (u.pathname === "/format_input" && req.method === "POST") {
      const b = await readJson(req);
      return res.end(wrap({ caption: `${b.prompt}, polished`, lyrics: `[Verse]\n${b.lyrics}`, bpm: 96, key_scale: "D major", time_signature: "4", duration: 120, vocal_language: "en" }));
    }
    res.statusCode = 404; res.end(JSON.stringify({ detail: "not here" }));
  });
  await new Promise<void>((r) => ace.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  srv = await start(box, ENV());
  api = client(box);
});
after(async () => { if (srv) await stop(srv); ace?.close(); });

const settle = async (id: string, agent = false) => {
  for (let i = 0; i < 60; i++) {
    const r = agent ? await api.raw("GET", `/os/api/agent/songs/${id}`, undefined, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" }) : await api.get(`/os/api/studio/songs/${id}`);
    if (r.data?.status === "done" || r.data?.status === "failed") return r.data;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`song ${id} never finished`);
};

test("status: Helios up, its models and queue", async () => {
  const r = await api.get("/os/api/studio/songs");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status.ok, true);
  assert.deepEqual(r.data.status.models, ["acestep-v15-turbo"]);
  assert.equal(r.data.status.queue.avgSeconds, 12.5);
  assert.equal(r.data.status.limits.maxTakes, 4);
});

test("checks what's asked before anything reaches Helios", async () => {
  const before = A.released.length;
  for (const [body, why] of [
    [{ mode: "describe" }, /describe the song/],
    [{ mode: "custom", lyrics: "hi" }, /give the style/],
    [{ mode: "custom", style: "folk" }, /write the lyrics/],
    [{ description: "x", seconds: 5 }, /length goes/],
    [{ description: "x", seconds: 700 }, /length goes/],
    [{ description: "x", bpm: 500 }, /tempo/],
    [{ description: "x", key: "H sharp" }, /key looks like/],
    [{ description: "x", takes: 9 }, /takes/],
    [{ description: "x", timeSignature: "7/8" }, /time signature/],
  ] as const) {
    const r = await api.post("/os/api/studio/songs", body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.data.error, why);
  }
  assert.equal(A.released.length, before, "nothing was sent to Helios");
});

test("describe a song: the helper writes the style and lyrics to fit, ACE-Step sings them, every take saved into the Library", async () => {
  const r = await api.post("/os/api/studio/songs", { mode: "describe", description: "Laid-back lo-fi about a corner shop", seconds: 30, takes: 2, bpm: 90, key: "A minor", language: "en" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, "writing", "a description is written out first");
  assert.equal(r.data.by, "owner");
  assert.deepEqual(r.data.writer, { via: "codex", model: "" });
  const done = await settle(r.data.id);
  assert.equal(done.status, "done", done.error);
  const asked = lastWriterPrompt();
  const args = JSON.parse(((asked.match(/ARGS (\[.*\])/) ?? [])[1]) ?? "[]");
  for (const flag of ["--ignore-user-config", "--ignore-rules", "--ephemeral", "shell_tool", "unified_exec", "apps", "plugins", "hooks", 'web_search="disabled"', "read-only"]) assert.ok(args.includes(flag), `the writer's Codex runs isolated: ${flag}`);
  for (const want of ["The song: Laid-back lo-fi about a corner shop", "Length: 0:30 (30 seconds)", "one short verse and one chorus", "Tempo: 90 BPM.", "Key: A minor.", "Vocals in English"]) assert.ok(asked.includes(want), `the writer was told: ${want}`);
  const sent = A.released.at(-1);
  assert.equal(sent.prompt, "fake style for: Laid-back lo-fi about a corner shop", "the helper's style goes to ACE-Step");
  assert.match(sent.lyrics, /^\[Verse\]\nLights still on/);
  assert.equal(sent.sample_query, undefined, "ACE-Step's own writer isn't used");
  assert.deepEqual([sent.audio_duration, sent.batch_size, sent.bpm, sent.key_scale, sent.thinking, sent.use_random_seed, sent.vocal_language], [30, 2, 90, "A minor", true, true, "en"]);
  assert.equal(done.title, "Corner Shop Nights", "the helper's title, since none was given");
  assert.equal(done.outputs.length, 2);
  const [a, b] = done.outputs;
  assert.notEqual(a.path, b.path);
  assert.match(a.path, /^Inbox\/Studio\/Songs\/\d{4}-\d\d-\d\d_corner-shop-nights-take-1__songs\.mp3$/);
  assert.deepEqual([a.bpm, a.key, a.seed, b.seed, a.take, b.take], [104, "A minor", "111", "222", 1, 2]);
  assert.equal(a.lyrics, "[Verse]\nla la");
  const file = join(box.library, a.path);
  assert.ok(existsSync(file) && statSync(file).size === audio.length, "the take is on disk, byte for byte");
});

test("if the helper can't write the lyrics, the song says so and Helios isn't asked", async () => {
  const before = A.released.length;
  const r = await api.post("/os/api/studio/songs", { description: "WRITER FAILS on this one" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const done = await settle(r.data.id);
  assert.equal(done.status, "failed");
  assert.match(done.error, /couldn't write the lyrics \(codex/);
  assert.equal(A.released.length, before);
});

test("write lyrics: the helper drafts a style and lyrics to edit; nothing is made", async () => {
  const before = A.released.length;
  const r = await api.post("/os/api/studio/songs/lyrics", { idea: "indie folk about leaving a small town", seconds: 120, language: "es" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.title, r.data.style], ["Corner Shop Nights", "fake style for: indie folk about leaving a small town"]);
  assert.match(r.data.lyrics, /\[Chorus\]/);
  assert.ok(lastWriterPrompt().includes("Vocals in Spanish"), "sung in the language picked");
  assert.ok(lastWriterPrompt().includes("two verses"), "two minutes gets the longer shape");
  assert.equal(A.released.length, before);
  assert.equal((await api.post("/os/api/studio/songs/lyrics", {})).status, 400);
});

test("write it: style and lyrics go as they are; instrumental sends no lyrics; a seed is kept", async () => {
  const r = await api.post("/os/api/studio/songs", { mode: "custom", style: "warm indie folk, acoustic guitar", lyrics: "[Verse]\nMorning light", seconds: 45, seed: 1234, title: "Morning Light" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sent = A.released.at(-1);
  assert.deepEqual([sent.prompt, sent.lyrics, sent.sample_query, sent.use_random_seed, sent.seed], ["warm indie folk, acoustic guitar", "[Verse]\nMorning light", undefined, false, 1234]);
  const done = await settle(r.data.id);
  assert.match(done.outputs[0].path, /_morning-light__songs\.mp3$/, "named after the title; one take has no take number");
  const big = await api.post("/os/api/studio/songs", { mode: "custom", style: "folk", lyrics: "la", seed: 4_000_000_000 });
  assert.equal(big.status, 200, "ACE-Step's seeds go to 2^32 - 1");
  assert.equal(A.released.at(-1).seed, 4_000_000_000);
  await settle(big.data.id);
  assert.equal((await api.post("/os/api/studio/songs", { mode: "custom", style: "folk", lyrics: "la", seed: 2 ** 32 })).status, 400);
  const inst = await api.post("/os/api/studio/songs", { mode: "custom", style: "ambient piano", instrumental: true, lyrics: "ignored" });
  assert.equal(inst.status, 200, JSON.stringify(inst.data));
  assert.equal(A.released.at(-1).lyrics, "[Instrumental]");
  await settle(inst.data.id);
});

test("a failed song says why; a file link that isn't Helios' own is refused", async () => {
  const f = await api.post("/os/api/studio/songs", { description: "fail me please" });
  const failed = await settle(f.data.id);
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /CUDA out of memory/);
  const e = await api.post("/os/api/studio/songs", { description: "an evil link song" });
  const evil = await settle(e.data.id);
  assert.equal(evil.status, "failed");
  assert.match(evil.error, /isn't its own/);
  assert.equal(evil.outputs.length, 0);
  const rd = await api.post("/os/api/studio/songs", { description: "redirect me somewhere" });
  const redirected = await settle(rd.data.id);
  assert.equal(redirected.status, "failed");
  assert.match(redirected.error, /redirect/);
  assert.equal(redirected.outputs.length, 0);
});

test("polish: ACE-Step's model tidies the style and lyrics; nothing is saved", async () => {
  const r = await api.post("/os/api/studio/songs/polish", { style: "pop rock", lyrics: "Walking down the street", seconds: 120 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.style, r.data.lyrics, r.data.bpm, r.data.key], ["pop rock, polished", "[Verse]\nWalking down the street", 96, "D major"]);
  assert.equal((await api.post("/os/api/studio/songs/polish", {})).status, 400);
});

test("agents: make a song into a folder, follow their own, not anyone else's; it's in the catalog", async () => {
  const H = { authorization: `Bearer ${AGENT_KEY}`, cookie: "" };
  const cat = await api.raw("GET", "/os/api/agent/actions", undefined, H);
  assert.ok(JSON.stringify(cat.data).includes("songs.make"), "songs.make is in the agent catalog");
  const r = await api.raw("POST", "/os/api/agent/songs", { description: "A jingle for a coffee cart", seconds: 20, folder: "Inbox/Mira", via: "claude" }, { ...H, "content-type": "application/json" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.by, "mira");
  assert.equal(r.data.writer.via, "codex", "an agent's description only ever goes to isolated Codex");
  const done = await settle(r.data.id, true);
  assert.equal(done.status, "done", done.error);
  assert.match(done.outputs[0].path, /^Inbox\/Mira\//);
  const mine = await api.raw("GET", "/os/api/agent/songs", undefined, H);
  assert.ok(mine.data.jobs.length >= 1 && mine.data.jobs.every((j: any) => j.by === "mira"), "only the agent's own songs");
  const owners = (await api.get("/os/api/studio/songs")).data.jobs.find((j: any) => j.by === "owner");
  const peek = await api.raw("GET", `/os/api/agent/songs/${owners.id}`, undefined, H);
  assert.equal(peek.status, 404);
});

test("notifications say what happened, never what was asked for", async () => {
  const notes = (await api.get("/os/api/notify?limit=200")).data.items as any[];
  const songs = notes.filter((n) => n.url === "/?studio=songs");
  assert.ok(songs.length >= 3, "finished songs raised notifications");
  for (const n of songs) assert.doesNotMatch(`${n.title} ${n.body ?? ""}`, /corner shop|morning light|coffee cart|folk|fail me|evil/i, "no title or prompt words");
});

test("six songs on the way at most, even when they arrive at once", async () => {
  const many = await Promise.all(Array.from({ length: 9 }, (_, i) => api.post("/os/api/studio/songs", { description: `a quick test song number ${i}` })));
  const ok = many.filter((r) => r.status === 200), busy = many.filter((r) => r.status === 429);
  assert.equal(ok.length, 6, many.map((r) => r.status).join(","));
  assert.equal(busy.length, 3);
  for (const r of ok) await settle(r.data.id);
});

test("a song past the deadline fails even while Helios can't be reached", async () => {
  const r = await api.post("/os/api/studio/songs", { description: "this one never ends" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  A.down = true;
  try {
    const done = await settle(r.data.id);
    assert.equal(done.status, "failed");
    assert.match(done.error, /still not done/);
  } finally { A.down = false; }
});

test("a value ACE-Step doesn't have (\"N/A\") is left unset, so Again from this can use the take", async () => {
  const r = await api.post("/os/api/studio/songs", { description: "a song with no metas" });
  const done = await settle(r.data.id);
  assert.equal(done.status, "done", done.error);
  const t = done.outputs[0];
  assert.deepEqual([t.bpm, t.key, t.timeSignature], [undefined, undefined, undefined]);
  const again = await api.post("/os/api/studio/songs", { mode: "custom", style: t.caption, lyrics: t.lyrics, seed: Number(t.seed) });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  await settle(again.data.id);
});

test("a song that finished while the OS was down past the deadline is still collected", async () => {
  const r = await api.post("/os/api/studio/songs", { description: "a song held back by the stand-in" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  for (let i = 0; i < 40 && (await api.get(`/os/api/studio/songs/${r.data.id}`)).data.status === "writing"; i++) await new Promise((res) => setTimeout(res, 250));
  await stop(srv);
  A.release = true; // Helios finishes it while the OS is off…
  await new Promise((res) => setTimeout(res, 21_000)); // …and the OS stays off past the 20 s deadline
  srv = await start(box, ENV());
  const done = await settle(r.data.id);
  assert.equal(done.status, "done", done.error);
  assert.equal(done.outputs.length, 1);
});

test("a song still being written when the OS restarts is written again, and reaches Helios once", async () => {
  const r = await api.post("/os/api/studio/songs", { description: "SLOW WRITER takes its time" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, "writing");
  await stop(srv); // the writer is cut off
  srv = await start(box, ENV());
  const done = await settle(r.data.id);
  assert.equal(done.status, "done", done.error);
  assert.equal(A.released.filter((b) => /SLOW WRITER/.test(b.prompt ?? "")).length, 1, "sent to Helios exactly once");
});
