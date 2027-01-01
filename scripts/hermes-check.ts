// Does this OS still talk to that Hermes? Its real server against a real Hermes gateway, both throwaway: a made-up home,
// a made-up model on this machine, nothing of the owner's read or changed. About half a minute.
//
//   node scripts/hermes-check.ts <hermes checkout> <its python> [--json]
//
// Run it on a new Hermes BEFORE it goes live. The last line is `hermes check: OK …` (exit 0) or `hermes check: BROKEN …`
// (exit 1), after one line for each thing the owner does in a chat. The tests' stand-in Hermes (test/fake-hermes-state.ts)
// only knows what Hermes did the day it was written: on 2026-12-31 every answer to an "Allow once?" was refused, on a green
// suite, because Hermes had started asking for one more field. This asks Hermes itself.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { delimiter, join, resolve } from "node:path";
import { client, configure, freePort, homes, sandbox, start, stop, TOKEN } from "../test/helpers.ts";

const [repoArg, pythonArg] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!repoArg || !pythonArg || !existsSync(join(repoArg, "gateway", "run.py")) || !existsSync(pythonArg)) {
  console.error("usage: node scripts/hermes-check.ts <hermes checkout> <its python> [--json]"); process.exit(2);
}
const repo = resolve(repoArg), python = resolve(pythonArg), asJson = process.argv.includes("--json");
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(what: string, read: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) { const v = await read(); if (v) return v; if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`); await sleep(100); }
}
function same(got: unknown, want: unknown, what: string) { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)?.slice(0, 300)}, not ${JSON.stringify(want)}`); }

// ── a model that does what the owner's words say ──
const waiting = new Set<ServerResponse>();
const words = (m: any) => typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((c: any) => c.text ?? "").join("") : "";
const model = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (req.method !== "POST") { res.writeHead(200, { "content-type": "application/json" }); return void res.end(JSON.stringify({ object: "list", data: [{ id: "made-up", object: "model", context_length: 128000 }] })); }
    const b = JSON.parse(raw || "{}"), list: any[] = b.messages ?? [], asked = list.findLastIndex((m) => m.role === "user");
    const said = words(list[asked]), ran = list.slice(asked + 1).some((m) => m.role === "tool"), folder = /REMOVE<([^>]+)>/.exec(said)?.[1];
    const tool = folder && !ran && b.tools?.length ? { index: 0, id: `call_${Date.now()}`, type: "function", function: { name: "terminal", arguments: JSON.stringify({ command: `rm -rf ${folder}` }) } } : null;
    const reply = said.includes("REMOVE<") ? "All done with that folder." : "Hello from the made-up model.";
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }, head = { id: "c1", created: 1, model: "made-up" };
    if (!b.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ ...head, object: "chat.completion", usage, choices: [{ index: 0, finish_reason: tool ? "tool_calls" : "stop", message: tool ? { role: "assistant", content: null, tool_calls: [tool] } : { role: "assistant", content: reply } }] }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ ...head, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    send({ role: "assistant", content: tool ? null : "" });
    if (said.includes("TAKE YOUR TIME")) { send({ content: "Still thinking" }); waiting.add(res); res.on("close", () => waiting.delete(res)); return; } // (until it's stopped)
    send(tool ? { tool_calls: [tool] } : { content: reply });
    send({}, tool ? "tool_calls" : "stop");
    res.end(`data: ${JSON.stringify({ ...head, object: "chat.completion.chunk", choices: [], usage })}\n\ndata: [DONE]\n\n`);
  });
});

const results: { name: string; ok: boolean; why?: string }[] = [];
async function part(name: string, run: () => Promise<void>) {
  try { await run(); results.push({ name, ok: true }); } catch (e: any) { results.push({ name, ok: false, why: String(e?.message ?? e).split("\n")[0].slice(0, 400) }); }
  const r = results.at(-1)!;
  if (!asJson) console.log(`${r.ok ? "ok    " : "BROKEN"} ${name}${r.why ? `: ${r.why}` : ""}`);
}

const box = await sandbox();
let hermes: ChildProcess | undefined, os: ChildProcess | undefined;
const log = join(box.dir, "gateway.log");
async function cleanup() {
  for (const res of waiting) res.destroy();
  if (os) { const kill = setTimeout(() => os?.kill("SIGKILL"), 5000); await stop(os); clearTimeout(kill); }
  if (hermes?.pid && hermes.exitCode === null) {
    const gone = new Promise((done) => hermes!.once("exit", done));
    try { process.kill(-hermes.pid, "SIGTERM"); } catch {}
    await Promise.race([gone, sleep(8000)]);
    try { process.kill(-hermes.pid, "SIGKILL"); } catch {} // (its own group: whatever it started goes with it)
  }
  model.closeAllConnections(); model.close();
  rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void cleanup().finally(() => process.exit(1)));

let version = "";
try {
  // ── the gateway, as a person sets one up, in the made-up home ──
  // (not at <home>/.hermes: a Hermes started under a test refuses that one, made-up or not)
  const home = homes(box).HOME, hermesHome = join(box.dir, "hermes-check"), key = "hermes-check-" + "k".repeat(24);
  mkdirSync(home, { recursive: true }); mkdirSync(hermesHome);
  await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));
  const port = await freePort(), modelUrl = `http://127.0.0.1:${(model.address() as any).port}/v1`;
  // (JSON is YAML)
  writeFileSync(join(hermesHome, "config.yaml"), JSON.stringify({
    model: { provider: "custom", base_url: modelUrl, default: "made-up", key_env: "MADE_UP_KEY", context_length: 128000 },
    agent: { api_max_retries: 1 }, compression: { enabled: false }, updates: { check: false }, approvals: { mode: "manual", timeout: 60 },
    security: { allow_lazy_installs: false }, // (or it sets up its default plugins in the background, and that outlives this)
  }));
  writeFileSync(join(hermesHome, ".env"), `MADE_UP_KEY=made-up\nAPI_SERVER_ENABLED=true\nAPI_SERVER_KEY=${key}\nAPI_SERVER_HOST=127.0.0.1\nAPI_SERVER_PORT=${port}\n`);
  const out = openSync(log, "a");
  // only what it needs to run: nothing of this machine's own settings, keys or Hermes home
  hermes = spawn(python, ["-m", "gateway.run"], { cwd: home, detached: true, stdio: ["ignore", out, out],
    env: { HOME: home, HERMES_HOME: hermesHome, PYTHONPATH: repo, PYTHONDONTWRITEBYTECODE: "1", PATH: [join(python, ".."), "/usr/local/bin", "/usr/bin", "/bin"].join(delimiter), LANG: "C.UTF-8", TMPDIR: box.dir } });
  const api = `http://127.0.0.1:${port}`;
  await until("the gateway to start", async () => {
    if (hermes!.exitCode !== null) throw new Error(`the gateway stopped (${hermes!.exitCode}): ${readFileSync(log, "utf8").slice(-1500)}`);
    try { const r = await fetch(`${api}/health/detailed`, { headers: { authorization: `Bearer ${key}` } }); version = (await r.json()).version ?? ""; return r.ok; } catch { return false; }
  }, 60_000);

  configure(box, (cfg) => { cfg.hermes = { api, profiles: [{ id: "default", name: "Juno" }] }; });
  os = await start(box, { ...homes(box), BWOS_HERMES_HOME: hermesHome, HERMES_KEY_DEFAULT: key });
  const web = client(box), at = "/os/api/comms/default";

  /** Says something in a chat, as its page does, and keeps the reply's events. */
  function say(sid: string, input: string) {
    const events: { name: string; data: any }[] = [];
    const done = (async () => {
      const r = await fetch(`${box.base}${at}/sessions/${sid}/stream`, { method: "POST", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ input }) });
      if (!r.ok) throw new Error(`the chat's stream answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const dec = new TextDecoder(); let buf = "", name = "";
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        for (let nl; (nl = buf.indexOf("\n")) >= 0; buf = buf.slice(nl + 1)) {
          const line = buf.slice(0, nl).trimEnd();
          if (line.startsWith("event:")) name = line.slice(6).trim();
          else if (line.startsWith("data:")) try { const data = JSON.parse(line.slice(5)); events.push({ name: name || data.event, data }); } catch {}
        }
      }
    })();
    let failed: Error | null = null;
    done.catch((e) => { failed = e; });
    const see = (name: string, ms?: number) => until(`${name} (saw ${[...new Set(events.map((e) => e.name))].join(", ")})`, () => { if (failed) throw failed; return events.find((e) => e.name === name)?.data; }, ms);
    return { events, done, see };
  }
  const chat = async () => { const r = await web.post(`${at}/sessions`); if (!r.data?.id) throw new Error(`a new chat answered ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`); return String(r.data.id); };
  let made = 0;
  /** A chat whose agent stops to ask before it removes a folder. */
  async function stopped() {
    const folder = join(realpathSync(box.dir), `pile-${++made}`); mkdirSync(folder);
    const turn = say(await chat(), `REMOVE<${folder}>`), ask = await turn.see("approval.request");
    const item = await until("the question in Approvals", async () => (await web.get("/os/api/approvals")).data.pending?.find((i: any) => i.chat?.request === ask.request_id));
    if (!item.command.includes(folder)) throw new Error(`the question doesn't show the step: ${JSON.stringify(item.command)}`);
    return { ask, item, turn, there: () => existsSync(folder) };
  }
  const answered = (r: { status: number; data: any }) => { if (r.status !== 200) throw new Error(`the answer came back ${r.status}: ${JSON.stringify(r.data?.error ?? r.data)}`); };
  const card = (ask: any, choice: string) => web.post(`${at}/runs/${ask.run_id}/approval`, { choice, request_id: ask.request_id });

  let first = "";
  await part("a new chat, and its reply", async () => {
    first = await chat();
    const turn = say(first, "hello"); await turn.see("run.completed"); await turn.done;
    same((await turn.see("assistant.completed")).content, "Hello from the made-up model.", "the reply");
  });
  await part("the chat read back, and in the list", async () => {
    const turns = await until("both messages", async () => { const r = await web.get(`${at}/sessions/${first}/messages`), list = Array.isArray(r.data) ? r.data : r.data?.messages ?? r.data?.turns; return list?.length >= 2 && list; });
    same([turns[0].role, turns.at(-1).role, turns.at(-1).content], ["user", "assistant", "Hello from the made-up model."], "the chat");
    if (!(await web.get(`${at}/sessions`)).data.some((s: any) => s.id === first)) throw new Error("the new chat isn't in the list");
  });
  await part("Allow once, from Approvals", async () => {
    const q = await stopped();
    same(q.there(), true, "the folder, before the answer");
    answered(await web.post(`/os/api/approvals/${q.item.id}/decide`, { choice: "once" }));
    await q.turn.see("run.completed"); same(q.there(), false, "the folder, after a yes");
  });
  await part("Deny, from the chat", async () => {
    const q = await stopped();
    answered(await card(q.ask, "deny"));
    await q.turn.see("run.completed"); same(q.there(), true, "the folder, after a no");
  });
  await part("Allow for this chat, from the chat", async () => {
    const q = await stopped();
    answered(await card(q.ask, "session"));
    await q.turn.see("run.completed"); same(q.there(), false, "the folder, after a yes");
  });
  await part("Stop", async () => {
    const turn = say(await chat(), "TAKE YOUR TIME"), run = (await turn.see("run.started")).run_id;
    await until("the model to be asked", () => waiting.size);
    const r = await web.post(`${at}/runs/${run}/stop`);
    if (r.status !== 200) throw new Error(`Stop came back ${r.status}: ${JSON.stringify(r.data)}`);
    await Promise.race([turn.done, sleep(15_000).then(() => { throw new Error("the reply went on after Stop"); })]);
  });
  await part("rename a chat", async () => {
    const r = await web.patch(`${at}/sessions/${first}`, { title: "Bakery plans" });
    if (r.status !== 200) throw new Error(`the rename came back ${r.status}: ${JSON.stringify(r.data)}`);
    await until("the new name in the list", async () => (await web.get(`${at}/sessions`)).data.some((s: any) => s.id === first && s.title === "Bakery plans"));
  });
} catch (e: any) { results.push({ name: "start", ok: false, why: String(e?.message ?? e).slice(0, 1500) }); if (!asJson) console.log(`BROKEN start: ${results.at(-1)!.why}`); }
finally { if (process.env.HERMES_CHECK_LOG && existsSync(log)) writeFileSync(process.env.HERMES_CHECK_LOG, readFileSync(log)); await cleanup(); }

const broken = results.filter((r) => !r.ok);
if (asJson) console.log(JSON.stringify({ ok: !broken.length, hermes: version, results }));
else console.log(broken.length ? `hermes check: BROKEN with Hermes ${version || "?"}: ${broken.map((r) => r.name).join("; ")}` : `hermes check: OK with Hermes ${version}, ${results.length} of ${results.length}`);
process.exit(broken.length ? 1 : 0);
