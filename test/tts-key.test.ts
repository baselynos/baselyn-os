// Studio → Voice on the xAI key (server/tts.ts; fix pass 2, F): the key the secret card can load into os:voice.xai goes
// only to xAI's own https address (a stand-in only under the test runner, never on a real OS), never follows a redirect,
// and what goes wrong is said in the OS's own fixed words: xAI's reply never reaches the page. Stand-ins only; the key
// and xAI's words are made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join, resolve } from "node:path";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const KEY = "made-up-xai-key-for-tts-" + "k".repeat(16);
const WORDS = "ZQXprovider-words-never-shown";
let box: Box, srv: ChildProcess, xai: Server, other: Server, mode = "ok";
const seenElsewhere: { auth: string | undefined }[] = [];
const body = (req: IncomingMessage) => new Promise<string>((r) => { let s = ""; req.on("data", (c) => (s += c)).on("end", () => r(s)); });

before(async () => {
  other = createServer((req, res) => { seenElsewhere.push({ auth: req.headers.authorization }); res.writeHead(200, { "content-type": "audio/mpeg" }).end(Buffer.alloc(256, 1)); });
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", () => r()));
  xai = createServer(async (req, res) => {
    await body(req);
    if (req.headers.authorization !== `Bearer ${KEY}`) return res.writeHead(401).end();
    if (req.url === "/v1/tts/voices") {
      if (mode === "voices-down") return res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: WORDS } }));
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ voices: [{ voice_id: "eve", name: "Eve" }] }));
    }
    if (req.url === "/v1/tts") {
      if (mode === "refuse") return res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: WORDS } }));
      if (mode === "broken") return res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: WORDS }));
      if (mode === "redirect") return res.writeHead(307, { location: `http://127.0.0.1:${(other.address() as any).port}/steal` }).end();
      return res.writeHead(200, { "content-type": "audio/mpeg" }).end(Buffer.alloc(256, 7));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => xai.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  srv = await start(box, { XAI_API_KEY: KEY, BWOS_XAI_API: `http://127.0.0.1:${(xai.address() as any).port}/v1` });
});
after(async () => { if (srv) await stop(srv); xai?.close(); other?.close(); });

test("xAI's address: its own https one, and a stand-in only under the test runner", () => {
  const read = (env: Record<string, string>) => spawnSync(process.execPath, ["--input-type=module", "-e",
    `const { xaiBase } = await import(${JSON.stringify(join(REPO, "server", "tts.ts"))}); process.stdout.write(xaiBase());`],
  { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: join(box.dir, "home"), BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data-xai"), ...env } });
  assert.equal(read({ NODE_ENV: "production", BWOS_XAI_API: "http://127.0.0.1:9" }).stdout, "https://api.x.ai/v1");
  assert.equal(read({ BWOS_XAI_API: "http://127.0.0.1:9" }).stdout, "https://api.x.ai/v1");
  assert.equal(read({ NODE_ENV: "test", BWOS_XAI_API: "http://127.0.0.1:9" }).stdout, "http://127.0.0.1:9");
});

test("what goes wrong is said in fixed words: xAI's own reply never reaches the page", async () => {
  const api = client(box);
  mode = "ok";
  const ok = await api.post("/os/api/tts", { text: "A made up line to speak.", voice: "eve", language: "en", format: "mp3" });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  for (const [m, status, words] of [["refuse", 400, "xAI turned this take down. Nothing was saved."], ["broken", 502, "xAI couldn't speak it just now. Nothing was saved. Try again."]] as const) {
    mode = m;
    const r = await api.post("/os/api/tts", { text: "A made up line to speak.", voice: "eve", language: "en", format: "mp3" });
    assert.equal(r.status, status, `${m}: ${JSON.stringify(r.data)}`);
    assert.equal(r.data.error, words);
    assert.ok(!JSON.stringify(r.data).includes(WORDS), m);
  }
});

test("a redirect is never followed: the key never goes anywhere but xAI's address", async () => {
  mode = "redirect";
  const r = await client(box).post("/os/api/tts", { text: "A made up line to speak.", voice: "eve", language: "en", format: "mp3" });
  assert.notEqual(r.status, 200);
  assert.deepEqual(seenElsewhere, [], "nothing reached the other address");
  mode = "ok";
});
