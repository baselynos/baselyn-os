// The helper pickers on an OS like Kira's: Codex and Claude installed but signed out, and one crew agent (Alix) with a
// key. Every picker lists only the helpers that work (server/ai.ts thinkers()), so once the Sign-ins check has seen the
// CLIs signed out, Alix is the whole list: she writes a described song's lyrics for the owner, an agent's description
// is refused (isolated Codex is the only writer for agents), Studio's prompt rewrite offers her, Motion offers nobody.
// Signing Codex back in brings it back.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const FAKE = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
const ALIX_KEY = "hermes-default-" + "a".repeat(24);
let box: Box, srv: ChildProcess, ace: Server, hermes: Server, api: ReturnType<typeof client>, dir = "";
const asked: { auth: string; messages: any[] }[] = [];
const released: any[] = [];
const readJson = async (req: any) => { let s = ""; for await (const c of req) s += c; return s ? JSON.parse(s) : {}; };
const wrap = (data: unknown) => JSON.stringify({ data, code: 200, error: null });
const ids = async () => ((await api.get("/os/api/thinkers")).data as any[]).map((t) => t.id);
const check = () => api.get("/os/api/signins?fresh=1");
const agent = (path: string, body: unknown) => api.raw("POST", path, body, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" });

before(async () => {
  // Alix, through the Hermes API: answers the lyric writer with a style and lyrics
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      const b = await readJson(req);
      asked.push({ auth: String(req.headers.authorization ?? ""), messages: b.messages });
      const song = { title: "Saturday Pancakes", style: "sunny acoustic pop, ukulele, hand claps, warm female vocals", lyrics: "[Verse]\nFlour on the counter and the radio on\nLittle hands are stirring till the batter is gone\n\n[Chorus]\nSaturday pancakes, syrup on the side" };
      return res.end(JSON.stringify({ model: "alix-model", choices: [{ message: { role: "assistant", content: `Here you go!\n${JSON.stringify(song)}` } }] }));
    }
    res.end(JSON.stringify({ status: "ok", data: [] }));
  });
  // ACE-Step: every song is done on the second look
  const polls = new Map<string, number>();
  ace = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/health") return res.end(wrap({ status: "ok" }));
    if (u.pathname === "/release_task") { released.push(await readJson(req)); const id = `t${released.length}`; polls.set(id, 0); return res.end(wrap({ task_id: id, status: "queued" })); }
    if (u.pathname === "/query_result") {
      const b = await readJson(req);
      return res.end(wrap((b.task_id_list ?? []).map((id: string) => {
        const n = (polls.get(id) ?? 0) + 1; polls.set(id, n);
        return n < 2 ? { task_id: id, status: 0, result: "[]" } : { task_id: id, status: 1, result: JSON.stringify([{ file: `/v1/audio?path=%2Ftmp%2F${id}.mp3`, status: 1, metas: { bpm: 100, duration: 20, keyscale: "C major", timesignature: "4" }, seed_value: "7" }]) };
      })));
    }
    if (u.pathname === "/v1/audio") { res.setHeader("content-type", "audio/mpeg"); return res.end(Buffer.alloc(2048, 3)); }
    res.statusCode = 404; res.end("{}");
  });
  await Promise.all([hermes, ace].map((s) => new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()))));
  box = await sandbox();
  dir = join(box.dir, "fake"); mkdirSync(dir);
  writeFileSync(join(dir, "claude.state"), "out");
  writeFileSync(join(dir, "codex.state"), "out");
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Alix" }] }; });
  srv = await start(box, {
    BWOS_CLAUDE_BIN: FAKE, BWOS_CODEX_BIN: FAKE, FAKE_SIGNIN_DIR: dir, CODEX_HOME: join(box.dir, "no-codex-home"), XAI_API_KEY: "",
    HERMES_KEY_DEFAULT: ALIX_KEY, BWOS_SONGS_URL: `http://127.0.0.1:${(ace.address() as any).port}`,
  });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); hermes?.close(); ace?.close(); });

const settle = async (id: string) => {
  for (let i = 0; i < 60; i++) {
    const r = await api.get(`/os/api/studio/songs/${id}`);
    if (r.data?.status === "done" || r.data?.status === "failed") return r.data;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`song ${id} never finished`);
};

test("signed-out CLIs drop out of every picker once the Sign-ins check sees them; the crew agent stays", async () => {
  assert.deepEqual(await ids(), ["codex", "claude", "default"], "before the first check, an installed CLI counts as signed in");
  const s = await check();
  assert.deepEqual(s.data.items.filter((x: any) => x.id === "claude" || x.id === "codex").map((x: any) => [x.state, x.detail, x.fix.label]),
    [["off", "Not signed in here yet.", "Sign in"], ["off", "Not signed in here yet.", "Sign in"]], "installed but never signed in on this OS: not an alarm");
  const notes = (await api.get("/os/api/notify?limit=200")).data.items as any[];
  assert.ok(!notes.some((n) => /signed out/.test(n.title)), "and no notice either");
  assert.deepEqual(await ids(), ["default"], "Alix is the whole list");
  assert.deepEqual((await api.get("/os/api/studio/songs")).data.status.writers, [{ id: "default", name: "Alix" }]);
  assert.deepEqual((await api.get("/os/api/studio")).data.enhancers, [{ id: "default", name: "Alix" }], "Studio's prompt rewrite offers her too");
});

test("Describe it with Alix: she writes the lyrics, ACE-Step sings exactly those", async () => {
  const r = await api.post("/os/api/studio/songs", { mode: "describe", description: "A happy song about Saturday pancakes with my daughter", seconds: 20, via: "default" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.writer.via, "default");
  const done = await settle(r.data.id);
  assert.equal(done.status, "done", done.error);
  const call = asked.at(-1)!;
  assert.equal(call.auth, `Bearer ${ALIX_KEY}`, "through Alix's own key");
  assert.match(call.messages[0].content, /You write original song lyrics/);
  assert.match(call.messages[1].content, /The song: A happy song about Saturday pancakes/);
  const sent = released.at(-1);
  assert.equal(sent.prompt, "sunny acoustic pop, ukulele, hand claps, warm female vocals");
  assert.match(sent.lyrics, /^\[Verse\]\nFlour on the counter/);
  assert.equal(done.title, "Saturday Pancakes");
  assert.equal(done.writer.via, "default");
});

test("with no helper named, the first that works writes it; a signed-out one named is refused and says who can", async () => {
  const r = await api.post("/os/api/studio/songs", { mode: "describe", description: "A short lullaby about the moon", seconds: 15 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.writer.via, "default");
  await settle(r.data.id);
  const before = asked.length;
  const no = await api.post("/os/api/studio/songs", { mode: "describe", description: "Another one", seconds: 15, via: "codex" });
  assert.equal(no.status, 409);
  assert.match(no.data.error, /Codex isn't signed in on this OS right now — pick Alix/);
  assert.equal(asked.length, before);
});

test("an agent's description isn't handed to a crew agent: with no signed-in Codex it's refused, style and lyrics still work", async () => {
  const before = asked.length;
  const no = await agent("/os/api/agent/songs", { description: "A song about the beach", seconds: 15 });
  assert.equal(no.status, 409, JSON.stringify(no.data));
  assert.match(no.data.error, /no signed-in Codex.*write the style and lyrics yourself/);
  assert.equal(asked.length, before, "Alix was never asked");
  const ok = await agent("/os/api/agent/songs", { style: "calm piano", lyrics: "[Verse]\nWaves come in and waves go out again\nSand between our toes until the end", seconds: 15 });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.writer, null);
});

test("Motion offers only Codex or Claude, so with both signed out it offers nobody", async () => {
  const r = await api.get("/os/api/studio/motion");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.helpers, [], "a crew agent can't edit the composition's files");
});

test("signing Codex back in brings it back to the pickers", async () => {
  writeFileSync(join(dir, "codex.state"), "in");
  await check();
  assert.deepEqual(await ids(), ["codex", "default"]);
  assert.deepEqual((await api.get("/os/api/studio/songs")).data.status.writers.map((w: any) => w.id), ["codex", "default"]);
});

test("a run that works outranks an older signed-out check (signed in again at the terminal, then a Studio image)", async () => {
  const b = await sandbox();
  process.env.BWOS_CONFIG = join(b.dir, "config.json"); process.env.BWOS_DATA = join(b.dir, "data");
  const w = await import("../server/signin-watch.ts");
  w.setChecked("codex", "down", Date.now());
  assert.equal(w.usable("codex"), false);
  const checkStarted = Date.now();
  w.observe("codex", true);
  assert.equal(w.usable("codex"), true);
  w.setChecked("codex", "down", checkStarted); // a check that began before that run finishes after it
  assert.equal(w.usable("codex"), true, "the older check doesn't take it out again");
  w.setChecked("claude", "ok", 2000);
  w.setChecked("claude", "down", 1000); // two checks at once: the older one finishes last
  assert.equal(w.usable("claude"), true, "the newer check stands");
  await new Promise((r) => setTimeout(r, 5)); // a later moment than the run that worked (the watcher compares times)
  w.observe("codex", false, "Your access token could not be refreshed. Please sign in again.");
  assert.equal(w.usable("codex"), false, "a run that fails signing in takes it out again");
});
