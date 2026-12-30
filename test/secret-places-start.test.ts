// Fix pass 2, G2(a): the keys the secret card loads into this OS's own places (src/lib/secret-card.ts OS_PLACES) are
// sealed by the OS's real start-up, not by a test importing server/seal.ts by hand. The OS is started the way every
// launcher starts it (server/start.ts) with both keys in its environment; then: the CLIs it runs (the Sign-ins check's
// Claude Code and Codex, the env-dump stand-in) and an OS terminal get neither key, while the server still answers each
// one through secret() (Finance's card links are on; a Studio → Voice take carries the xAI key to the xAI stand-in). A
// probe preloaded into the server (test/fixtures/env-probe.mjs) reads the server's own process.env after start-up: both
// names are gone from it, and so is a key the secret card loads while the OS runs. Child environments drop names shaped
// like a key anyway, so only the probe can tell whether the seal itself ran. Every value here is made up; nothing leaves
// this machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { once, on } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import WebSocket from "ws";
import { client, configure, sandbox, start, stop, TOKEN } from "./helpers.ts";
import { OS_PLACES } from "../src/lib/secret-card.ts";

const REPO = resolve(import.meta.dirname, "..");
const STUB = resolve(import.meta.dirname, "fixtures", "env-dump-cli.mjs");
const PROBE = resolve(import.meta.dirname, "fixtures", "env-probe.mjs");
const VALUES: Record<string, string> = {
  SQUARE_ACCESS_TOKEN: "made-up-square-start-" + "q".repeat(20),
  XAI_API_KEY: "made-up-xai-start-" + "x".repeat(20),
};
const dumps = (file: string) => { try { return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

test("the OS's own start seals every OS place's key: no CLI or terminal gets one, and the server still uses each", async (t) => {
  // every OS place is covered here, so a new one added to OS_PLACES has to be added to this test too
  assert.deepEqual(Object.values(OS_PLACES).map((p) => p.env).sort(), Object.keys(VALUES).sort());
  const seen: string[] = [];
  const xai: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      seen.push(String(req.headers.authorization ?? ""));
      if (req.url === "/tts/voices") return res.end(JSON.stringify({ voices: [{ voice_id: "eve", name: "Eve" }] }));
      if (req.url === "/tts") { res.setHeader("content-type", "audio/mpeg"); return res.end(Buffer.alloc(2048, 7)); }
      res.writeHead(404).end("{}");
    });
  });
  await new Promise<void>((r) => xai.listen(0, "127.0.0.1", () => r()));
  const box = await sandbox();
  const home = join(box.dir, "home");
  mkdirSync(home, { recursive: true });
  configure(box, (c) => { c.terminals = true; c.workspaces = [{ name: "Home", path: home }]; c.finance = { ...c.finance, squareLocation: "LMADEUPSTART" }; });
  const dump = join(box.dir, "env-dump.jsonl");
  const probe = join(box.dir, "env-probe.json");
  // the OS's settings file, beside its config, as on a real OS: the secret card loads a key into it below
  writeFileSync(join(box.dir, "env"), "# made-up settings file for the start-up test\n", { mode: 0o600 });
  const srv = await start(box, {
    ...VALUES, HOME: home, SHELL: "/bin/sh",
    NODE_OPTIONS: `--import=${PROBE}`, FAKE_ENV_PROBE: probe, FAKE_ENV_PROBE_NAMES: Object.keys(VALUES).join(","),
    BWOS_XAI_API: `http://127.0.0.1:${(xai.address() as any).port}`,
    BWOS_CLAUDE_BIN: STUB, BWOS_CODEX_BIN: STUB, FAKE_ENV_DUMP: dump,
  }, REPO, "server/start.ts");
  let socket: WebSocket | undefined, terminalId: string | undefined;
  t.after(async () => {
    socket?.terminate();
    if (terminalId) await client(box).raw("DELETE", `/os/api/pty/${terminalId}`).catch(() => {});
    await stop(srv);
    xai.close();
  });
  const api = client(box);
  // what the server's own process.env holds of these names right now (the probe answers SIGUSR2)
  const inServer = async (): Promise<string[]> => {
    try { (await import("node:fs")).unlinkSync(probe); } catch {}
    process.kill(srv.pid!, "SIGUSR2");
    for (let i = 0; i < 100 && !existsSync(probe); i++) await new Promise((r) => setTimeout(r, 50));
    return JSON.parse(readFileSync(probe, "utf8")).present;
  };
  assert.deepEqual(await inServer(), [], "the start sealed both keys out of the server's process.env");

  // the server still has both keys, through secret(): Finance's card links are on, and a Voice take carries the xAI key
  assert.equal((await api.get("/os/api/finance/studio?check=1")).data.square, true, "Square's key is answered by secret()");
  const take = await api.post("/os/api/tts", { text: "A made-up line for the start-up test." });
  assert.equal(take.status, 200, take.text);
  assert.ok(seen.includes(`Bearer ${VALUES.XAI_API_KEY}`), "the xAI key reached the xAI stand-in");

  // the Sign-ins check runs Claude Code and Codex: neither gets a key
  assert.equal((await api.get("/os/api/signins?fresh=1")).status, 200);
  const runs = dumps(dump);
  assert.ok(runs.length >= 2, `the CLIs ran: ${JSON.stringify(runs.map((r: any) => r.args))}`);
  for (const r of runs) {
    for (const [name, value] of Object.entries(VALUES)) {
      assert.equal(r.env[name], undefined, `${r.args.join(" ")} got no ${name}`);
      assert.ok(!JSON.stringify(r.env).includes(value), `${r.args.join(" ")} got no ${name} value under another name`);
    }
  }

  // an OS terminal gets neither
  const made = await api.post("/os/api/pty", { agent: "shell" });
  assert.equal(made.status, 200);
  terminalId = made.data.id;
  const ws = new WebSocket(box.base.replace(/^http/, "ws") + `/os/pty/${terminalId}`, { headers: { Cookie: `bwos=${TOKEN}` } });
  socket = ws;
  const deadline = AbortSignal.timeout(15_000);
  await once(ws, "open", { signal: deadline });
  const events = on(ws, "message", { signal: deadline });
  ws.send("env; echo ENV_DONE_$((40+2))\r");
  let output = "";
  for await (const [data] of events) { output += String(data); if (output.includes("ENV_DONE_42")) break; }
  for (const [name, value] of Object.entries(VALUES)) {
    assert.doesNotMatch(output, new RegExp(`^${name}=`, "m"), `${name} isn't in the terminal`);
    assert.ok(!output.includes(value), `${name}'s value isn't in the terminal`);
  }
  assert.match(output, /^PATH=/m);

  // a key the secret card loads while the OS runs is used at once and never goes into process.env either
  const later = "made-up-xai-loaded-later-" + "y".repeat(16);
  const loaded = await api.post("/os/api/secrets/give", { token: "made-up-box-token-start", name: "Made up xAI key", place: "os:voice.xai", value: later, warned: true });
  assert.equal(loaded.status, 200, loaded.text);
  assert.equal((await api.post("/os/api/tts", { text: "A second made-up line." })).status, 200);
  assert.equal(seen.at(-1), `Bearer ${later}`, "the loaded key is the one used now");
  assert.deepEqual(await inServer(), [], "the loaded key isn't in the server's process.env");

  // and nothing the server said shows either value
  const log = (srv as any).bwosLog() as string;
  for (const v of [...Object.values(VALUES), later]) assert.ok(!log.includes(v));
});
