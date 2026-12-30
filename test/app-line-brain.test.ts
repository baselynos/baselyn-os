// The phone's model chip (`agents.card` → `brain`), against the real server with made-up profiles. With no talk, the
// model and effort come from the profile's own settings file in plain names and nothing can be changed. For a talk, the
// OS asks the line (the test stands in for it) what Hermes reports, offers Hermes' own list for that agent (a stand-in
// for its API), refuses any pick outside that list before the line hears of it, and answers with what is read back.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { connectLocal } from "../server/app-line/local.ts";
import { client, configure, sandbox, start, stop } from "./helpers.ts";

const fakeLocalKey = "47".repeat(32);

type Control = { agent: string; talk: string; device: string; set?: { model?: string; provider?: string; effort?: string } };
/** The line's end of the link. `control` answers the OS's `agent.control` as the line would. */
async function connect(path: string, control?: (ask: Control) => object | undefined) {
  const ws = await connectLocal(path, "/os/api/app-line/local", "os", fakeLocalKey);
  const waiting = new Map<string, (res: any) => void>();
  const events: { device: string; event: any }[] = [];
  ws.on("message", (raw) => {
    const frame = JSON.parse(raw.toString());
    if (frame.event) events.push(frame);
    if (frame.t === "agent.control") {
      const { t, id, ...ask } = frame;
      const answer = control ? control(ask) : { ok: false, error: { kind: "not-found", say: "This talk isn't available." } };
      if (answer) ws.send(JSON.stringify({ t: "agent.control.result", id, ...answer }));
    } else waiting.get(frame.res?.id)?.(frame.res);
  });
  let count = 0;
  return {
    ws, events,
    call(device: string, m: string, p: unknown = {}, timeout = 10_000) {
      const id = String(++count);
      return new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error("No answer in time")); }, timeout);
        waiting.set(id, (res) => { clearTimeout(timer); waiting.delete(id); resolve(res); });
        ws.send(JSON.stringify({ device, req: { t: "req", id, m, p } }));
      });
    },
  };
}

test("an older line gets the agent's usual settings before its card request times out", { timeout: 30_000 }, async (t) => {
  const box = await sandbox();
  const osSocket = join(box.dir, "sock", "os.sock"), hermes = join(box.dir, "profiles");
  mkdirSync(hermes);
  writeFileSync(join(hermes, "config.yaml"), "model: gpt-6.2-sol\nagent:\n  reasoning_effort: high\n");
  configure(box, (c) => {
    c.instance = { product: "Sample OS", owner: "Rowan" };
    c.features = { appLine: true, crew: true };
    c.appLine = { osSocket };
    c.hermes = { profiles: [{ id: "default", name: "Fern" }] };
  });
  const server = await start(box, { BWOS_HERMES_HOME: hermes, BWOS_APP_LINE_LOCAL_KEY: fakeLocalKey });
  t.after(async () => { await stop(server); rmSync(box.dir, { recursive: true, force: true }); });
  const sent: Control[] = [];
  const peer = await connect(osSocket, (frame) => { sent.push(frame); return undefined; });
  t.after(() => peer.ws.terminate());
  const device = "old-line-phone";
  assert.equal((await peer.call(device, "boot", { app: "Sample", protocol: 0, platform: "ios" })).ok, true);
  const ask = { agent: "default", talk: "t:default:orchids" }, oldLineTimeout = 5000;
  const card = await peer.call(device, "agents.card", ask, oldLineTimeout);
  assert.equal(card.ok, true);
  assert.deepEqual(card.r.card.brain, {
    model: "6.2 Sol", effort: "High", efforts: [{ id: "high", name: "High", on: true }],
    models: [{ id: "gpt-6.2-sol", name: "6.2 Sol", maker: "GPT", on: true }],
    scope: "This is how Fern is set up. It can't be changed from the phone right now.",
  });
  const pick = await peer.call(device, "agents.card", { ...ask, set: { effort: "low" } }, oldLineTimeout);
  assert.deepEqual(pick.error, { kind: "off", say: "The model and effort can't be changed from the phone right now." });
  assert.ok(sent.length > 0 && sent.every((frame) => !frame.set), "a line that cannot read the talk is never sent a change");
});

test("with no talk an agent's card says how it is set up, and nothing can be changed", { timeout: 30_000 }, async (t) => {
  const box = await sandbox();
  const osSocket = join(box.dir, "sock", "os.sock"), hermes = join(box.dir, "profiles");
  const home = join(hermes, "profiles", "juno"), settings = join(home, "config.yaml");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(hermes, "config.yaml"), "model: sample/orchid-2\n");
  configure(box, (c) => {
    c.instance = { product: "Sample OS", owner: "Rowan" };
    c.features = { appLine: true, crew: true, files: false };
    c.appLine = { osSocket };
    c.hermes = { profiles: [{ id: "default", name: "Fern" }, { id: "juno", name: "Juno" }, { id: "wren", name: "Wren" }] };
  });
  const server = await start(box, { BWOS_HERMES_HOME: hermes, BWOS_APP_LINE_LOCAL_KEY: fakeLocalKey });
  const peer = await connect(osSocket);
  t.after(async () => { peer.ws.terminate(); await stop(server); rmSync(box.dir, { recursive: true, force: true }); });
  const device = "orchid-phone";
  await peer.call(device, "boot", { app: "Sample", protocol: 0, platform: "ios" });
  const card = async (agent: string, more: object = {}) => (await peer.call(device, "agents.card", { agent, ...more }));
  const brainFor = async (text: string) => { writeFileSync(settings, text); return (await card("juno")).r.card.brain; };
  const scope = "This is how Juno is set up. Open a talk with Juno to change it for that talk.";

  // A maker's tag, the plain name without it, the provider prefix when set, and the level the profile sets.
  assert.deepEqual(await brainFor("model:\n  default: gpt-6.2-sol\n  provider: sample-route\nagent:\n  reasoning_effort: high  # as set\n"), {
    model: "6.2 Sol", effort: "High", efforts: [{ id: "high", name: "High", on: true }],
    models: [{ id: "sample-route|gpt-6.2-sol", name: "6.2 Sol", maker: "GPT", on: true }], scope,
  });
  // Nous Portal + Claude Fable on a fallback card: provider|model carries through and Fable formats with a dot.
  const nousFable = await brainFor("model:\n  default: anthropic/claude-fable-5-2\n  provider: nous\n");
  assert.deepEqual(nousFable, {
    model: "Fable 5.2",
    models: [{ id: "nous|anthropic/claude-fable-5-2", name: "Fable 5.2", maker: "Claude", on: true }],
    scope,
  });
  // A level set for this one model wins over the profile's, with the provider in front or dots for dashes.
  const own = await brainFor("model:\n  default: sample/claude-opus-5-5\nagent:\n  reasoning_effort: low\n  reasoning_overrides:\n" +
    "    gpt-6.2-sol: max\n    \"claude-opus-5.5\": xhigh\n  other: 1\n");
  assert.deepEqual([own.model, own.models[0].maker, own.models[0].id, own.effort, own.efforts], [
    "Opus 5.5", "Claude", "sample/claude-opus-5-5", "Extra high", [{ id: "xhigh", name: "Extra high", on: true }]]);
  assert.equal((await brainFor("model:\n  model: gemini-4-neon\nagent:\n  reasoning_overrides: {}\n  reasoning_effort: false\n")).effort, "Off");
  // No level set, a level that isn't one, two answers for one model, or a part this reader can't follow: no effort shown.
  for (const agentPart of ["", "agent:\n  reasoning_effort: hgih\n",
    "agent:\n  reasoning_effort: low\n  reasoning_overrides:\n    orchid-2: high\n    sample/orchid-2: max\n",
    "agent:\n  reasoning_effort: low\n  reasoning_overrides:\n    orchid-2:\n      enabled: true\n      effort: high\n",
    "agent:\n  reasoning_effort: low\n  reasoning_overrides: {orchid-2: high}\n"]) {
    const brain = await brainFor("model:\n  default: sample/orchid-2\n" + agentPart);
    assert.deepEqual(brain, { model: "Orchid 2", models: [{ id: "sample/orchid-2", name: "Orchid 2", maker: "AI", on: true }], scope });
  }
  // A settings file too long to read whole: the model from its start, no effort.
  const long = await brainFor("model:\n  default: grok-4.5\n" + "# filler\n".repeat(9000) + "agent:\n  reasoning_effort: high\n");
  assert.deepEqual([long.model, long.models[0].maker, long.effort, long.efforts], ["4.5", "Grok", undefined, undefined]);

  // The first agent is named in its own card; an agent with no model on file has no chip. A talk the line cannot
  // answer for still opens the card, with the agent's own setup.
  const fern = (await card("default", { talk: "sample-talk" })).r.card;
  assert.equal(fern.brain.scope, "This is how Fern is set up. It can't be changed from the phone right now.");
  assert.equal((await card("wren")).r.card.brain, undefined);
  assert.deepEqual((await card("wren", { set: { model: "gpt-6.2-sol" } })).error, { kind: "off", say: "This agent's model isn't shown on your OS." });

  // A pick needs a talk, and this OS has no way to change that talk: refused in plain words, and nothing changed.
  const before = await brainFor("model:\n  default: gpt-6.2-sol\nagent:\n  reasoning_effort: high\n");
  for (const set of [{ model: "gpt-6.2-sol" }, { effort: "max" }, { model: "/model sample --global" }]) {
    assert.deepEqual((await card("juno", { set })).error, { kind: "off", say: "Open a talk with Juno to change its model or effort there." });
    assert.deepEqual((await card("juno", { talk: "sample-talk", set })).error, { kind: "not-found", say: "This talk isn't available." });
  }
  for (const set of [null, {}, [], "gpt-6.2-sol", { model: 7 }, { effort: ["high"] }, { model: "gpt-6.2-sol", effort: null }, { model: "gpt-6.2-sol", command: "/new" }]) {
    assert.deepEqual((await card("juno", { talk: "sample-talk", set })).error, { kind: "failed", say: "Choose a model or an effort from the list." });
  }
  assert.deepEqual((await card("juno")).r.card.brain, before);
  assert.equal((await card("poppy", { set: { effort: "high" } })).error.kind, "not-found");

  assert.equal((await client(box).put("/os/api/features", { crew: false })).status, 200);
  assert.equal((await card("juno", { set: { effort: "high" } })).error.kind, "off");
});

test("for a talk the card offers Hermes' own list, applies a pick from it through the line, and reads the result back", { timeout: 60_000 }, async (t) => {
  // Hermes' model list for each agent, as its API serves it. Juno can reach three providers; a fourth has no sign-in.
  const options: Record<string, any> = {
    juno: { model: "gpt-6.2-sol", provider: "openai-codex", providers: [
      { slug: "openai-codex", name: "OpenAI Codex", models: ["gpt-6.2-sol", "gpt-6-astra"] },
      { slug: "anthropic", name: "Anthropic", models: ["claude-opus-5-5"], authenticated: true },
      { slug: "xai", name: "xAI", models: ["grok-plain"], capabilities: { "grok-plain": { reasoning: false } } },
      { slug: "nous", name: "Nous Portal", models: ["x-ai/grok-4.5"], authenticated: false },
    ] },
    default: { model: "sample/orchid-2", provider: "custom", providers: [{ slug: "custom", name: "Custom endpoint", models: ["sample/orchid-2", "orchid-3"] }] },
  };
  let listDown = false;
  const hermesApi = createServer((req, res) => {
    const profile = req.url!.match(/^\/p\/(\w+)\//)?.[1] ?? "default";
    const ok = req.headers.authorization === `Bearer key-for-${profile}` && req.url!.includes("/api/model/options") && !listDown;
    res.writeHead(ok ? 200 : 500, { "content-type": "application/json" });
    res.end(JSON.stringify(ok ? options[profile] : { error: { message: "Failed to list model options." } }));
  });
  await new Promise<void>((resolve) => hermesApi.listen(0, "127.0.0.1", () => resolve()));

  const box = await sandbox();
  const osSocket = join(box.dir, "sock", "os.sock"), hermes = join(box.dir, "profiles");
  mkdirSync(join(hermes, "profiles", "juno"), { recursive: true });
  writeFileSync(join(hermes, "config.yaml"), "model:\n  default: sample/orchid-2\n  provider: custom\n");
  writeFileSync(join(hermes, "profiles", "juno", "config.yaml"), "model:\n  default: gpt-6.2-sol\n  provider: openai-codex\nagent:\n  reasoning_effort: high\n");
  configure(box, (c) => {
    c.instance = { product: "Sample OS", owner: "Rowan" };
    c.features = { appLine: true, crew: true, files: false };
    c.appLine = { osSocket };
    c.hermes = { api: `http://127.0.0.1:${(hermesApi.address() as any).port}`, profiles: [{ id: "default", name: "Fern" }, { id: "juno", name: "Juno" }] };
  });
  const server = await start(box, { BWOS_HERMES_HOME: hermes, BWOS_APP_LINE_LOCAL_KEY: fakeLocalKey, HERMES_KEY_DEFAULT: "key-for-default", HERMES_KEY_JUNO: "key-for-juno" });

  // The line and Hermes behind it: each talk's own model and effort, as Hermes would report them.
  const asked: Control[] = [];
  const talks: Record<string, { agent: string; model: string | null; provider: string | null; effort: string | null }> = {
    "t:juno:site-walk": { agent: "juno", model: null, provider: null, effort: null },
    "t:juno:permits": { agent: "juno", model: null, provider: null, effort: null },
    "t:juno:asked": { agent: "juno", model: null, provider: null, effort: null },
    "t:juno:working": { agent: "juno", model: null, provider: null, effort: null },
    "t:juno:partial": { agent: "juno", model: null, provider: null, effort: null },
    "t:default:orchids": { agent: "default", model: null, provider: null, effort: null },
  };
  const usual: Record<string, string> = { juno: "high", default: "medium" };
  const peer = await connect(osSocket, (ask) => {
    asked.push(ask);
    const talk = talks[ask.talk];
    if (!talk || talk.agent !== ask.agent) return { ok: false, error: { kind: "not-found", say: "This talk isn't available." } };
    if (ask.set && ask.talk === "t:juno:working") return { ok: false, error: { kind: "busy", say: "Your agent is working. Change this when the reply is done." } };
    if (ask.set && ask.talk === "t:juno:partial") {
      talk.model = ask.set.model!;
      talk.provider = ask.set.provider!;
      return { ok: true, brain: { model: talk.model, provider: talk.provider, effort: "high", effortOwn: false, effortUnchanged: true } };
    }
    Object.assign(talk, ask.set);
    return { ok: true, brain: { model: talk.model, provider: talk.provider, effort: talk.effort ?? usual[talk.agent], effortOwn: talk.effort !== null } };
  });
  t.after(async () => { peer.ws.terminate(); await stop(server); hermesApi.close(); rmSync(box.dir, { recursive: true, force: true }); });
  const device = "orchid-phone";
  await peer.call(device, "boot", { app: "Sample", protocol: 0, platform: "ios" });
  const card = async (agent: string, talk?: string, set?: object) =>
    await peer.call(device, "agents.card", { agent, ...(talk ? { talk } : {}), ...(set ? { set } : {}) });
  const brain = async (agent: string, talk: string, set?: object) => (await card(agent, talk, set)).r.card.brain;
  const changes = () => asked.filter((ask) => ask.set);
  const scope = "This talk, until it starts over. A change of effort also ends when Juno is restarted.";

  // An app that asks who gets what hears of a company only this talk goes to, and nothing for the agent's usual one.
  const asks = async (agent: string, talk: string, set?: object) =>
    (await peer.call("asking-phone", "agents.card", { agent, talk, ...(set ? { set } : {}) })).r.card.brain.ai;
  await peer.call("asking-phone", "boot", { app: "Sample", protocol: 0, platform: "ios", features: ["online-ai"] });
  assert.equal(await asks("juno", "t:juno:asked"), undefined);
  assert.deepEqual(await asks("juno", "t:juno:asked", { model: "anthropic|claude-opus-5-5" }),
    [{ id: "anthropic", name: "Anthropic", gets: ["chats", "names"], by: ["Juno"] }]);
  assert.equal(await asks("juno", "t:juno:asked", { model: "openai-codex|gpt-6-astra" }), undefined);
  assert.equal((await card("juno", "t:juno:asked", { model: "anthropic|claude-opus-5-5" })).r.card.brain.ai, undefined, "not to an app that didn't ask");
  asked.length = 0;

  // What Juno runs on in this talk, and everything Juno can be switched to: plain names, the maker's tag, where each
  // comes from, and only providers Hermes is signed in to.
  const first = await brain("juno", "t:juno:site-walk");
  assert.deepEqual(first, {
    model: "6.2 Sol", effort: "High", scope,
    models: [
      { id: "openai-codex|gpt-6.2-sol", maker: "GPT", name: "6.2 Sol", note: "OpenAI Codex, Juno's usual", on: true },
      { id: "openai-codex|gpt-6-astra", maker: "GPT", name: "6 Astra", note: "OpenAI Codex" },
      { id: "anthropic|claude-opus-5-5", maker: "Claude", name: "Opus 5.5", note: "Anthropic" },
      { id: "xai|grok-plain", maker: "Grok", name: "Plain", note: "xAI" },
    ],
    efforts: [{ id: "none", name: "Off" }, { id: "low", name: "Low" }, { id: "medium", name: "Medium" }, { id: "high", name: "High", on: true }, { id: "xhigh", name: "Extra high" }],
  });
  assert.deepEqual(asked.at(-1), { agent: "juno", talk: "t:juno:site-walk", device }, "the line is told which paired phone asked");
  // Another agent's card lists that agent's own models.
  assert.deepEqual((await brain("default", "t:default:orchids")).models.map((m: any) => [m.id, m.note]),
    [["custom|sample/orchid-2", "Custom endpoint, Fern's usual"], ["custom|orchid-3", "Custom endpoint"]]);

  // A pick from the list goes to the line as that model and its provider, and the card is what was read back.
  const picked = await brain("juno", "t:juno:site-walk", { model: "anthropic|claude-opus-5-5" });
  assert.deepEqual(changes(), [{ agent: "juno", talk: "t:juno:site-walk", device, set: { model: "claude-opus-5-5", provider: "anthropic" } }]);
  assert.deepEqual([picked.model, picked.effort, picked.models.find((m: any) => m.on).id], ["Opus 5.5", "High", "anthropic|claude-opus-5-5"]);
  assert.deepEqual(picked.models.map((m: any) => [m.id, m.note]), [
    ["anthropic|claude-opus-5-5", "Anthropic"], ["openai-codex|gpt-6.2-sol", "OpenAI Codex, Juno's usual"],
    ["openai-codex|gpt-6-astra", "OpenAI Codex"], ["xai|grok-plain", "xAI"],
  ], "the talk's current provider comes first, and the other choices keep their catalog order");
  assert.deepEqual(picked.efforts.map((e: any) => e.id), ["none", "low", "medium", "high", "xhigh", "max"], "the levels are the new model's");
  assert.deepEqual(asked.at(-1), { agent: "juno", talk: "t:juno:site-walk", device }, "after a change the card is read again");
  // An effort, then both at once. Juno's other talk and the other agent are as they were.
  assert.equal((await brain("juno", "t:juno:site-walk", { effort: "max" })).effort, "Max");
  const both = await brain("juno", "t:juno:permits", { model: "openai-codex|gpt-6-astra", effort: "low" });
  assert.deepEqual([both.model, both.effort], ["6 Astra", "Low"]);
  assert.deepEqual(changes().slice(1).map((ask) => ask.set), [{ effort: "max" }, { model: "gpt-6-astra", provider: "openai-codex", effort: "low" }]);
  assert.deepEqual((await brain("juno", "t:juno:site-walk")).models.find((m: any) => m.on).id, "anthropic|claude-opus-5-5");
  assert.equal((await brain("default", "t:default:orchids")).model, "Orchid 2");
  // What is already on changes nothing and is not sent.
  const sent = changes().length;
  await brain("juno", "t:juno:site-walk", { model: "anthropic|claude-opus-5-5", effort: "max" });
  assert.equal(changes().length, sent);

  // Anything not on the list offered for this agent is refused here, before the line hears of it: a made-up model,
  // one from a provider with no sign-in, another agent's, a bare name, a command, an effort the model doesn't take.
  for (const model of ["openai-codex|gpt-9-nova", "nous|x-ai/grok-4.5", "custom|orchid-3", "gpt-6-astra", "/model gpt-6-astra --global",
    "openai-codex|gpt-6-astra --global", "anthropic|claude-opus-5-5|x"]) {
    assert.deepEqual((await card("juno", "t:juno:site-walk", { model })).error, { kind: "failed", say: "Choose a model from the list." }, model);
  }
  for (const effort of ["ultra", "banana", "high --global"]) {
    assert.deepEqual((await card("juno", "t:juno:site-walk", { effort })).error, { kind: "failed", say: "Choose an effort from the list." }, effort);
  }
  assert.deepEqual((await card("juno", "t:juno:site-walk", { model: "xai|grok-plain", effort: "high" })).error,
    { kind: "failed", say: "That model doesn't take that effort. Choose one from its list." });
  assert.deepEqual((await card("juno", "t:juno:site-walk", { model: "openai-codex|gpt-6-astra", effort: "none" })).error.kind, "failed", "Astra can't turn thinking off");
  assert.equal(changes().length, sent);

  // What the line or Hermes refuses reaches the phone in the same plain words; a talk of another agent is not Juno's.
  assert.deepEqual((await card("juno", "t:juno:working", { effort: "low" })).error, { kind: "busy", say: "Your agent is working. Change this when the reply is done." });
  assert.deepEqual((await card("juno", "t:default:orchids", { effort: "low" })).error, { kind: "not-found", say: "This talk isn't available." });
  const partial = await brain("juno", "t:juno:partial", { model: "anthropic|claude-opus-5-5", effort: "low" });
  assert.deepEqual([partial.model, partial.effort, partial.models.find((m: any) => m.on).id],
    ["Opus 5.5", "High", "anthropic|claude-opus-5-5"]);
  assert.ok(partial.scope.endsWith("The effort didn't change."));
  assert.ok(asked.at(-1)?.set, "the answer uses the write receipt with no second read");

  // Hermes' list is unavailable (a new OS process, so nothing is remembered): the card shows what the talk runs on,
  // offers nothing else, and refuses a pick.
  listDown = true;
  await stop(server);
  const again = await start(box, { BWOS_HERMES_HOME: hermes, BWOS_APP_LINE_LOCAL_KEY: fakeLocalKey, HERMES_KEY_DEFAULT: "key-for-default", HERMES_KEY_JUNO: "key-for-juno" });
  t.after(() => stop(again));
  const line = await connect(osSocket, (ask) => {
    asked.push(ask);
    const talk = talks[ask.talk];
    return { ok: true, brain: { model: talk.model, provider: talk.provider, effort: talk.effort ?? "high", effortOwn: talk.effort !== null } };
  });
  t.after(() => line.ws.terminate());
  await line.call(device, "boot", { app: "Sample", protocol: 0, platform: "ios" });
  const without = (await line.call(device, "agents.card", { agent: "juno", talk: "t:juno:site-walk" })).r.card.brain;
  assert.deepEqual(without, {
    model: "Opus 5.5", effort: "Max", models: [{ id: "anthropic|claude-opus-5-5", maker: "Claude", name: "Opus 5.5", on: true }],
    efforts: [{ id: "max", name: "Max", on: true }], scope: "This is what Juno runs on in this talk. It can't be changed from the phone right now.",
  });
  assert.deepEqual((await line.call(device, "agents.card", { agent: "juno", talk: "t:juno:site-walk", set: { effort: "low" } })).error,
    { kind: "off", say: "The model and effort can't be changed from the phone right now." });
  assert.equal(changes().length, sent + 2, "the busy and partial picks reached the line");
});

test("online AI is opt-in at boot, follows fallback makers and never copies account details", async t => {
  const box = await sandbox();
  const osSocket = join(box.dir, "sock", "os.sock"), hermes = join(box.dir, "profiles");
  const save = (id: string, text: string) => {
    const home = id === "default" ? hermes : join(hermes, "profiles", id);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.yaml"), text);
  };
  save("default", `model:
  provider: custom
  default: gpt-local
  base_url: http://192.168.50.12:8000/v1
  api_key: pretend-sensitive-key
  account: local-member
fallback_providers:
  - provider: google
    model: gemini-3
`);
  save("juno", `model: { provider: examplecloud, default: orchid-2, account: hidden-member }
fallback_models:
  - provider: nous
    model: anthropic/claude-sonnet
  - provider: "https://someone@example.invalid"
    model: "private-account/not-a-company"
  - model: "unlisted-account/private-model"
  - provider: "sk-pretendsecret"
    model: local-name
`);
  configure(box, c => {
    c.instance = { product: "Sample OS", owner: "Rowan" };
    c.features = { appLine: true, crew: true, files: true };
    c.appLine = { osSocket, summarizeRecordings: true };
    c.hermes = { profiles: [{ id: "default", name: "Fern" }, { id: "juno", name: "Juno" }] };
    c.studio.video = { xai: {} };
    c.speech = { url: "http://127.0.0.1:9", voice: "xai_eve" };
  });
  mkdirSync(join(box.dir, "data", "app-line"), { recursive: true });
  writeFileSync(join(box.dir, "data", "app-line", "recording-settings.json"),
    JSON.stringify({ transcriptSource: "home", xaiWhenHomeDown: false, helper: "claude", summaries: true }));
  const codex = join(box.dir, "codex"); // not installed until the test says so
  const server = await start(box, { BWOS_HERMES_HOME: hermes, BWOS_APP_LINE_LOCAL_KEY: fakeLocalKey, BWOS_CODEX_BIN: codex, BWOS_CLAUDE_BIN: join(box.dir, "claude") });
  t.after(() => stop(server));
  let runs: object | undefined;
  const peer = await connect(osSocket, () => runs);
  t.after(() => peer.ws.terminate());
  const boot = async (features: string[]) => {
    const res = await peer.call("orchid-phone", "boot", { app: "Sample", protocol: 0, platform: "ios", features });
    assert.equal(res.ok, true, JSON.stringify(res.error));
    return res.r.onlineAi;
  };
  assert.equal(await boot([]), undefined);
  const first = await boot(["online-ai"]);
  const company = (id: string) => first.companies.find((c: any) => c.id === id);
  assert.equal(company("openai"), undefined, "the home endpoint wins over a model-like name");
  assert.ok(company("google").by.includes("Fern"));
  assert.ok(company("nous").gets.includes("chats"));
  assert.ok(company("anthropic").gets.includes("recordings"));
  assert.ok(company("anthropic").gets.includes("files"));
  assert.ok(company("xai").gets.includes("recordings"), "over an hour can still go online");
  assert.ok(company("xai").gets.includes("voices"));
  assert.ok(first.companies.some((c: any) => c.id === "other" && c.name === "examplecloud"));
  assert.doesNotMatch(JSON.stringify(first), /192\.|127\.|member|pretend|private-account|unlisted-account|someone|Rowan|orchid/);
  assert.deepEqual(await boot(["online-ai"]), first);
  writeFileSync(join(box.dir, "data", "realtime-voice-config.json"),
    JSON.stringify({ enabled: true, provider: "openai", openaiApiKey: "pretend-call-key-only-for-test" }));
  const calls = await boot(["online-ai", "live-call"]);
  assert.deepEqual(calls.companies.find((c: any) => c.id === "openai").gets, ["calls", "names"]);
  assert.doesNotMatch(JSON.stringify(calls), /pretend/);
  save("default", "model: { provider: openai-codex, default: gpt-6 }");
  const next = await boot(["online-ai"]);
  assert.notEqual(next.rev, first.rev);
  assert.ok(next.companies.some((c: any) => c.id === "openai"));
  // Changed on the OS with the phone on the line: the phone hears the new list without asking, and only once.
  const heard = () => peer.events.filter(({ event }) => event.e === "ai.changed");
  assert.equal(heard().length, 0);
  save("default", "model: { provider: deepseek, default: deepseek-v4 }");
  for (let i = 0; i < 80 && !heard().length; i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(heard().length, 1);
  assert.equal(heard()[0].device, "orchid-phone");
  assert.ok(heard()[0].event.p.onlineAi.companies.some((c: any) => c.id === "deepseek"));
  assert.deepEqual(heard()[0].event.p.onlineAi, await boot(["online-ai"]));

  // Who gets one talk, asked right before something is sent to it: as it is set now, or no answer at all.
  const who = async (more: object = {}) => peer.call("orchid-phone", "agents.ai", { agent: "juno", talk: "t:juno:orchids", ...more });
  const plain = { effort: "medium", effortOwn: false };
  runs = { ok: true, brain: { model: null, provider: null, ...plain } };
  const usual = (await who()).r.companies.map((c: any) => c.id);
  assert.ok(usual.length > 0 && !usual.includes("xai"));
  runs = { ok: true, brain: { model: "grok-5", provider: "xai", ...plain } };
  const xai = (await who()).r.companies.find((c: any) => c.id === "xai");
  assert.deepEqual([xai.name, xai.gets.slice(0, 2)], ["xAI", ["chats", "files"]]);
  runs = { ok: false, error: { kind: "busy", say: "Your agent isn't answering." } };
  assert.equal((await who()).error.kind, "busy", "a talk it can't look up is never called the usual one");
  assert.equal((await who({ agent: "stranger" })).error.kind, "not-found");
  assert.equal((await who({ talk: 7 })).error.kind, "failed");
  assert.deepEqual((await who({ talk: "room:orchids", agent: undefined })).r.companies, [], "a room's agents run as they are set up");

  // A helper signed in on the machine answers for the OS's own buttons (a suggested reply, a look made in words).
  assert.ok(!heard()[0].event.p.onlineAi.companies.some((c: any) => c.id === "openai"));
  writeFileSync(codex, "", { mode: 0o755 });
  assert.deepEqual((await boot(["online-ai"])).companies.find((c: any) => c.id === "openai")?.gets, ["chats", "files"]);
  // A phone on its own line reaches the agents whether or not this OS shows Crew: they stay on the list.
  const off = () => client(box).put("/os/api/features", { crew: false });
  assert.equal((await off().catch(off)).status, 200); // (the connection kept from the start may have gone idle)
  assert.ok((await boot(["online-ai"])).companies.some((c: any) => c.id === "nous" && c.gets.includes("chats")));
});
