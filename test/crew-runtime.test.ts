// Crew → per-chat model, reasoning and context, end to end against the real server and a FAKE Hermes API server (nothing
// real is called): the picker only offers what Hermes lists with credentials, every pick is checked server-side, a model
// pick pins the Hermes session once (POST /api/sessions/{id}/model), each turn carries only model_options, chat text is
// never turned into a command, and the context meter reads run.completed usage off the passing stream.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { TOKEN, client, sandbox, start, stop, type Box } from "./helpers.ts";
import { sse as liveChannel } from "./push-fake.ts";
import { noteTexts, stripBlocks } from "../server/chat-blocks.ts";

const NOTES = noteTexts({ product: "Bruce Works OS", owner: "Bruce", pronoun: "he" }); // the chat note this OS writes

const KEY = { default: "hermes-default-" + "d".repeat(24), vulcan: "hermes-vulcan-" + "v".repeat(24) };
type Req = { method: string; url: string; auth: string; body: any };
const seen: Req[] = [];
const H = { optionsDown: false, refuseLock: false, sessions: 0 };
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, hermes: Server;

const OPTIONS: Record<string, any> = {
  default: {
    model: "gpt-6-sol", provider: "openai-codex",
    providers: [
      { slug: "openai-codex", name: "OpenAI Codex", is_current: true, models: ["gpt-6-sol", "gpt-6-sol-900k", "gpt-6-astra", "gpt-5.5"], capabilities: { "gpt-5.5": { reasoning: true } } },
      { slug: "anthropic", name: "Anthropic", models: ["claude-opus-5-5"], authenticated: true },
      { slug: "xai", name: "xAI", models: ["grok-plain"], capabilities: { "grok-plain": { reasoning: false } } },
      { slug: "nous", name: "Nous Portal", models: ["x-ai/grok-4.5"], authenticated: false, source: "configured-current" }, // no credentials
      { slug: "openrouter", name: "OpenRouter", models: [], source: "canonical" }, // setup skeleton
      { slug: "bad slug; rm -rf", name: "Evil", models: ["m"] },
    ],
  },
  vulcan: {
    model: "claude-opus-5-5", provider: "custom",
    providers: [
      { slug: "custom", name: "Custom endpoint", is_current: true, models: ["claude-opus-5-5"] },
      { slug: "openai-codex", name: "OpenAI Codex", models: ["gpt-6-astra", "gpt-6-astra-900k"] },
    ],
  },
};

function sse(res: any, id: string, body: any) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const lock = seen.filter((r) => r.url.endsWith(`/api/sessions/${id}/model`)).at(-1)?.body;
  const frames = [
    ["run.started", { run_id: "run_1", runtime: {} }],
    ["assistant.delta", { delta: "OK" }],
    ["assistant.completed", { content: "OK", runtime: { model: lock?.model ?? "", provider: lock?.provider ?? "" } }],
    ["run.completed", {
      session_id: id, usage: { input_tokens: 90_000, output_tokens: 12, total_tokens: 90_012 },
      messages: [{ role: "user", content: String(body.input) }, { role: "assistant", tool_calls: [{ id: "c1" }] }, { role: "tool", content: "x" }, { role: "assistant", content: "OK" }],
      runtime: { model: lock?.model ?? "gpt-6-sol", provider: lock?.provider ?? "openai-codex" },
    }],
    ["done", {}],
  ];
  const text = frames.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
  // split mid-line so the server's SSE reader has to stitch chunks back together
  const cut = text.indexOf("usage") + 3;
  res.write(text.slice(0, cut));
  setTimeout(() => { res.write(text.slice(cut)); res.end(); }, 30);
}

before(async () => {
  hermes = createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d)).on("end", () => {
      const body = b ? JSON.parse(b) : null;
      seen.push({ method: req.method!, url: req.url!, auth: String(req.headers.authorization ?? ""), body });
      const m = req.url!.match(/^(?:\/p\/(\w+))?(\/.*)$/)!;
      const profile = m[1] ?? "default", path = m[2];
      const json = (code: number, v: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      if (req.headers.authorization !== `Bearer ${(KEY as any)[profile]}`) return json(401, { error: { message: "bad key" } });
      if (path === "/v1/capabilities") return json(200, { features: { session_model_lock: true, model_options: true } });
      if (path.startsWith("/api/model/options")) return H.optionsDown ? json(500, { error: { message: "Failed to list model options." } }) : json(200, OPTIONS[profile]);
      if (path === "/api/sessions" && req.method === "POST") return json(200, { session: { id: `api_test_${++H.sessions}` } });
      const lock = path.match(/^\/api\/sessions\/([^/]+)\/model$/);
      if (lock) return H.refuseLock ? json(409, { error: { message: "Requested Browser model lock cannot be routed; refusing silent global fallback", code: "model_lock_unavailable" } })
        : json(200, { object: "hermes.session.model_lock", session_id: lock[1], runtime: { model: body.model, provider: body.provider, model_lock: "accepted" } });
      const chat = path.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
      if (chat) return sse(res, decodeURIComponent(chat[1]), body);
      json(404, { error: "not found" });
    });
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  const home = join(box.dir, "hermes-home");
  mkdirSync(join(home, "profiles", "vulcan"), { recursive: true });
  writeFileSync(join(home, "config.yaml"), [
    "model:", "  default: gpt-6-sol", "  provider: openai-codex", "  context_length: 900000",
    "agent:", "  max_turns: 500", "  reasoning_effort: high", "  personalities:", "    pirate: 'Arrr: matey'",
    "auxiliary:", "  compression:", "    api_key: ''", "compression:", "  enabled: true", "  threshold: 0.8  # of the window",
  ].join("\n"));
  writeFileSync(join(home, "profiles", "vulcan", "config.yaml"), [
    "model:", "  default: claude-opus-5-5", "  provider: custom", "  base_url: http://127.0.0.1:8766/v1",
    "agent:", "  reasoning_effort: \"medium\"", "compression:", "  threshold: 0.8", "  threshold_tokens: null",
  ].join("\n"));
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "vulcan", name: "Vulcan" }] };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: KEY.default, HERMES_KEY_VULCAN: KEY.vulcan });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); hermes?.close(); });

const locks = () => seen.filter((r) => /\/api\/sessions\/[^/]+\/model$/.test(r.url));
const streams = () => seen.filter((r) => r.url.endsWith("/chat/stream"));
const newSession = async (p = "default") => (await api.post(`/os/api/comms/${p}/sessions`)).data.id as string;
const rt = (id: string, p = "default") => `/os/api/comms/${p}/sessions/${encodeURIComponent(id)}/runtime`;
async function say(id: string, body: any, p = "default") {
  const r = await api.raw("POST", `/os/api/comms/${p}/sessions/${encodeURIComponent(id)}/stream`, body);
  assert.equal(r.status, 200, String(r.data));
  // what Hermes got, with the chat note a chat's first turn from the OS carries (server/chat-note.ts, its own test) taken
  // off: the message itself and the runtime fields are what these tests look at
  const got = streams().at(-1)!.body, own = typeof got?.input === "string" ? stripBlocks(got.input, { notes: NOTES }) : null;
  if (own?.note) assert.ok(got.input.endsWith(`\n\n${own.text}`), "the message itself is untouched");
  return { text: String(r.data), sent: own ? { ...got, input: own.text } : got };
}

test("the picker lists only providers Hermes has credentials for, with each route's levels and windows", async () => {
  const r = await api.get("/os/api/comms/default/models");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(seen.find((x) => x.url === "/api/model/options")?.auth, `Bearer ${KEY.default}`, "the key stays server-side and goes to Hermes");
  assert.deepEqual(r.data.providers.map((p: any) => p.id), ["openai-codex", "anthropic", "xai"], "no setup skeletons, no uncredentialed or malformed rows");
  const m = Object.fromEntries(r.data.providers.flatMap((p: any) => p.models).map((x: any) => [x.id, x]));
  assert.deepEqual(r.data.default, {
    model: "gpt-6-sol", provider: "openai-codex", effort: "high", efforts: ["none", "low", "medium", "high", "xhigh", "max"],
    window: 900_000, compressAt: 256_000, // the profile's own context_length; Hermes' 256K cap beats 80% of 900K
  });
  assert.equal(m["gpt-6-sol-900k"].window, 900_000);
  assert.deepEqual([m["gpt-5.5"].window, m["gpt-5.5"].compressAt], [272_000, 217_600], "272K window compresses at 80%");
  assert.deepEqual(m["gpt-6-astra"].efforts, ["low", "medium", "high", "xhigh", "max"], "Astra can't turn thinking off");
  assert.deepEqual(m["gpt-5.5"].efforts, ["none", "low", "medium", "high", "xhigh"], "no max before gpt-5.6");
  assert.deepEqual(m["grok-plain"].efforts, [], "a model without reasoning offers no levels");
  assert.equal(m["claude-opus-5-5"].window, null, "unknown windows aren't guessed");

  const v = (await api.get("/os/api/comms/vulcan/models")).data;
  assert.ok(seen.some((x) => x.url === "/p/vulcan/api/model/options" && x.auth === `Bearer ${KEY.vulcan}`));
  assert.deepEqual([v.default.model, v.default.provider, v.default.effort, v.default.window], ["claude-opus-5-5", "custom", "medium", null]);
  const astra = v.providers[1].models.find((x: any) => x.id === "gpt-6-astra-900k");
  assert.deepEqual([astra.window, astra.compressAt], [900_000, 720_000], "threshold_tokens: null → the ratio alone");
});

test("every pick is checked on the server; bad ones never reach Hermes", async () => {
  const id = await newSession();
  const before = locks().length;
  const bad: [any, RegExp][] = [
    [{ model: "gpt-9-imaginary", provider: "openai-codex" }, /isn't a model Mira can use/],
    [{ model: "x-ai/grok-4.5", provider: "nous" }, /isn't a model/], // listed, but no credentials
    [{ model: "gpt-6-sol", provider: "anthropic" }, /isn't a model/], // right id, wrong provider
    [{ model: "gpt-6-astra", provider: "openai-codex", effort: "none" }, /isn't a reasoning level/],
    [{ model: "gpt-5.5", provider: "openai-codex", effort: "max" }, /isn't a reasoning level/],
    [{ effort: "ludicrous" }, /isn't a reasoning level/],
    [{ model: "grok-plain", provider: "xai", effort: "low" }, /doesn't take a reasoning level/],
  ];
  for (const [b, re] of bad) {
    const r = await api.put(rt(id), b);
    assert.equal(r.status, 400, JSON.stringify(b));
    assert.match(r.data.error, re);
  }
  assert.equal((await api.put("/os/api/comms/default/sessions/..%2Fetc/runtime", { effort: "low" })).status, 400);
  assert.equal((await api.put("/os/api/comms/nobody/sessions/abc/runtime", { effort: "low" })).status, 400);
  assert.equal(locks().length, before, "nothing was pinned");
  assert.deepEqual((await api.get(rt(id))).data, { model: "", provider: "", effort: "", pinned: null, last: null });
});

test("a chat nobody touched streams exactly as before", async () => {
  const id = await newSession();
  const { sent, text } = await say(id, { input: "hi" });
  assert.deepEqual(sent, { input: "hi" });
  assert.match(text, /event: assistant\.delta/, "the stream still passes through untouched");
  const st = (await api.get(rt(id))).data;
  assert.deepEqual([st.last.prompt, st.last.calls, st.last.model], [45_000, 2, "gpt-6-sol"], "90K prompt tokens over 2 model calls");
});

test("a model pick pins the Hermes session once; turns carry only model_options; chat text stays text", async () => {
  const id = await newSession();
  let r = await api.put(rt(id), { model: "gpt-5.5", provider: "openai-codex", effort: "high" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.pinned, { model: "gpt-5.5", provider: "openai-codex" });
  let l = locks().at(-1)!;
  assert.equal(l.url, `/api/sessions/${id}/model`);
  assert.deepEqual(l.body, { model: "gpt-5.5", provider: "openai-codex", require_model_lock: true, model_options: { reasoning: { enabled: true, effort: "high" } } });

  const pins = locks().length;
  // the browser can't smuggle its own model or options in, and a "/model …" line is just a message
  const { sent } = await say(id, { input: "/model gpt-6-astra please", model: "gpt-6-astra", provider: "anthropic", model_options: { reasoning: { effort: "max" } }, require_model_lock: true });
  assert.deepEqual(sent, { model_options: { reasoning: { enabled: true, effort: "high" } }, input: "/model gpt-6-astra please" });
  assert.equal(locks().length, pins, "chat text never pins anything");
  assert.equal((await api.get(rt(id))).data.last.model, "gpt-5.5", "records which model really answered");

  r = await api.put(rt(id), { effort: "none" }); // same model: no second pin
  assert.equal(r.status, 200);
  assert.equal(locks().length, pins);
  assert.deepEqual((await say(id, { input: "quick one" })).sent.model_options, { reasoning: { enabled: false } });

  await api.put(rt(id), { effort: "" });
  assert.deepEqual((await say(id, { input: "and again" })).sent.model_options, {}, "a pinned chat on Default reasoning sends {} so the pin's old level can't linger");

  // Hermes has no unlock: Default re-pins the profile's own model, once
  r = await api.put(rt(id), { model: "", provider: "" });
  assert.deepEqual([r.data.model, r.data.pinned], ["", { model: "gpt-6-sol", provider: "openai-codex" }]);
  l = locks().at(-1)!;
  assert.deepEqual([l.body.model, l.body.provider, l.body.require_model_lock], ["gpt-6-sol", "openai-codex", true]);
  await api.put(rt(id), { model: "" });
  assert.equal(locks().length, pins + 1);
});

test("Hermes refusing a pin leaves the chat as it was, with Hermes' reason", async () => {
  const id = await newSession();
  await api.put(rt(id), { effort: "low" });
  H.refuseLock = true;
  const r = await api.put(rt(id), { model: "claude-opus-5-5", provider: "anthropic" });
  H.refuseLock = false;
  assert.equal(r.status, 400);
  assert.match(r.data.error, /cannot be routed/);
  assert.deepEqual((await api.get(rt(id))).data, { model: "", provider: "", effort: "low", pinned: null, last: null });
});

test("other profiles pin through their own /p/<profile> route and key", async () => {
  const id = await newSession("vulcan");
  const r = await api.put(rt(id, "vulcan"), { model: "gpt-6-astra", provider: "openai-codex", effort: "max" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const l = locks().at(-1)!;
  assert.equal(l.url, `/p/vulcan/api/sessions/${id}/model`);
  assert.equal(l.auth, `Bearer ${KEY.vulcan}`);
  assert.deepEqual((await say(id, { input: "go" }, "vulcan")).sent, { model_options: { reasoning: { enabled: true, effort: "max" } }, input: "go" });
});

test("when Hermes can't list models, nothing can be switched, but a reasoning level still can", async () => {
  H.optionsDown = true;
  const cat = (await api.get("/os/api/comms/default/models?refresh=1")).data;
  assert.equal(cat.providers.length, 0);
  assert.match(cat.error, /Failed to list/);
  assert.equal(cat.default.model, "gpt-6-sol", "the default still comes from the profile's config.yaml");
  const id = await newSession();
  const r = await api.put(rt(id), { model: "gpt-5.5", provider: "openai-codex" });
  assert.equal(r.status, 503);
  assert.match(r.data.error, /Couldn't load Mira's models/);
  assert.equal((await api.put(rt(id), { effort: "medium" })).status, 200);
  H.optionsDown = false;
  assert.equal((await api.get("/os/api/comms/default/models?refresh=1")).data.providers.length, 3);
});

test("choices and measurements live in the app's own data file, not in Hermes", async () => {
  const saved = JSON.parse(readFileSync(join(box.dir, "data", "crew-runtime.json"), "utf8"));
  const keys = Object.keys(saved);
  assert.ok(keys.length >= 3 && keys.every((k) => /^(default|vulcan)\/api_test_\d+$/.test(k)), keys.join(", "));
  assert.ok(!JSON.stringify(saved).includes(KEY.default.slice(0, 20)), "no key is ever stored");
});

test("a finished reply raises a Crew notification (who, never the words), unless a focused tab is showing that chat", async () => {
  const crew = async () => ((await api.get("/os/api/notify?limit=100")).data.items as any[]).filter((n) => n.category === "crew");
  const id = await newSession();
  await say(id, { input: "status?" });
  const mine = (await crew()).filter((n) => n.url.endsWith(encodeURIComponent(id)));
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0].title, mine[0].body, mine[0].url], ["Mira replied", "There's a new answer in your Crew chat.", `/?crew=chat&profile=default&session=${encodeURIComponent(id)}`]);
  // The owner has that chat open and focused in a tab: nothing is raised
  const other = await newSession();
  const tab = await liveChannel(`${box.base}/os/api/notify/stream?tab=crewtab01`, { cookie: `bwos=${TOKEN}` });
  for (let i = 0; i < 50 && !tab.events.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual((await api.post("/os/api/notify/presence", { tab: "crewtab01", focused: true, where: `comms:default:${other}` })).data, { ok: true });
  await say(other, { input: "and now?" });
  assert.equal((await crew()).filter((n) => n.url.endsWith(encodeURIComponent(other))).length, 0, "he's reading it");
  await api.post("/os/api/notify/presence", { tab: "crewtab01", focused: false, where: "agents" });
  await say(other, { input: "one more" });
  assert.equal((await crew()).filter((n) => n.url.endsWith(encodeURIComponent(other))).length, 1, "tab in the background: raised");
  tab.close();
});
