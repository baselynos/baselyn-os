// The page's kept answers and what's asked ahead of a press (src/lib/answers.ts, src/lib/chat-ahead.ts, src/lib/warm.ts):
// nothing twice, nothing the owner just changed, nothing locked or secret, nothing left when demo mode switches.
import "./bruce-page.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

// a page with a fetch of ours under it: every request is written down, and answered when the test says
type Req = { path: string; method: string; aborted: boolean; answer: (body: unknown, status?: number, more?: Record<string, string>) => Promise<void>; ahead: boolean };
const reqs: Req[] = [];
const net = (input: any, init?: RequestInit) => new Promise<Response>((ok, no) => {
  const r: Req = { path: String(input), method: init?.method ?? "GET", aborted: false, ahead: new Headers(init?.headers).has("x-bwos-ahead"),
    answer: async (body, status = 200, more = {}) => { ok(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...more } })); await tick(); } };
  init?.signal?.addEventListener("abort", () => { r.aborted = true; no(new DOMException("stopped", "AbortError")); });
  reqs.push(r);
});
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const page = new EventTarget() as any;
page.fetch = net; page.location = { href: "https://os.example/os/", origin: "https://os.example" };
Object.assign(globalThis, { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), dispatchEvent: page.dispatchEvent.bind(page) });
(globalThis as any).window = Object.assign(page, (globalThis as any).window ?? {}, { fetch: net });
globalThis.fetch = ((i: any, o?: any) => page.fetch(i, o)) as any;

const { ahead, ask, forget, inSpace, last, open, signedInAs, touched, watchWrites, WHO } = await import("../src/lib/answers.ts");
const { startChatAhead, chatUrl, warmChat, roomUrl, personUrl, channelUrl, sessionsUrl } = await import("../src/lib/chat-ahead.ts");
const { guess, startWarm, warm } = await import("../src/lib/warm.ts");
const { isDemo, setDemoNet } = await import("../src/lib/demo-mode.ts");
const { post } = await import("../src/lib/api.ts");
watchWrites(page);
startChatAhead();
beforeEach(() => { forget(); reqs.length = 0; });

const CHAT = chatUrl("default", "s1");
const got = async (path: string, body: unknown) => { const p = ask(path); await tick(); await reqs.at(-1)!.answer(body); return p; };

test("a chat asked for as the pointer rests on its row is the open's own answer: asked once, joined on the way or just in", async () => {
  const stop = warm(warmChat("default", "s1"));
  assert.deepEqual(reqs.map((r) => `${r.method} ${r.path}`), [`GET ${CHAT}`]);
  warm(warmChat("default", "s1")); // (another way to the same row)
  const opened = open<string[]>(CHAT);
  stop(); // the pointer moved on after the press: it's still wanted
  assert.equal(reqs[0].aborted, false);
  await reqs[0].answer(["hello"]);
  assert.deepEqual(await opened, ["hello"]);
  assert.deepEqual(await open(CHAT), ["hello"]); // just in: nothing more is asked
  assert.equal(reqs.length, 1);
});

test("a pointer passing over a list asks nothing; one that moves on before the answer drops it", async () => {
  for (let i = 0; i < 20; i++) warm(warmChat("default", `s${i}`), false)();
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(reqs.length, 0);
  const stop = warm(warmChat("default", "s1"), false);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(reqs.length, 1);
  stop();
  assert.equal(reqs[0].aborted, true);
  const opened = open(CHAT); // opened after all: asked again, not left with the dropped one
  await tick();
  assert.equal(reqs.length, 2);
  await reqs[1].answer(["hello"]);
  assert.deepEqual(await opened, ["hello"]);
});

test("each kind of row asks for the very thing its screen opens with, and only reads", async () => {
  for (const w of ["room:r1", "channel:c1", "person:p 1", "agent:apollo"]) warm(w);
  assert.deepEqual(reqs.map((r) => r.path), [roomUrl("r1"), channelUrl("c1"), personUrl("p 1"), sessionsUrl("apollo")]);
  assert.ok(reqs.every((r) => r.method === "GET"));
});

test("the last answer is a copy: what a screen does to it stays on that screen", async () => {
  const a = await got("/os/api/jot?", { items: [1] }) as any;
  a.items.push(2);
  (last<any>("/os/api/jot?")!).items.push(3);
  assert.deepEqual(last("/os/api/jot?"), { items: [1] });
});

test("a change made here takes the answers it may touch, the ones on their way too", async () => {
  await got("/os/api/jot?", ["a", "b"]);
  const slow = ask("/os/api/library/list?folder="); // asked before the change…
  await tick();
  const early = reqs.at(-1)!;
  const del = post("/os/api/jot/1/delete");
  await tick();
  assert.equal(last("/os/api/jot?"), null); // gone as the change goes out, not when it's answered
  await reqs.at(-1)!.answer({});
  await del;
  await early.answer(["old"]); // …answered after it
  assert.deepEqual(await slow, ["old"]);
  assert.equal(last("/os/api/library/list?folder="), null);
  // asked while the change was on its way: it may have been read before the change landed
  const change = post("/os/api/jot"); await tick();
  const during = ask("/os/api/jot?"); await tick();
  await reqs.at(-1)!.answer(["before it"]);
  await during;
  await reqs.at(-2)!.answer({});
  await change;
  assert.equal(last("/os/api/jot?"), null);
});

test("a message to one agent leaves the other chats' answers; what the page sends by itself takes none", async () => {
  await got(CHAT, ["x"]); await got(chatUrl("apollo", "s9"), ["y"]); await got("/os/api/jot?", ["z"]);
  const hits = touched("/os/api/comms/default/chat");
  assert.deepEqual([CHAT, chatUrl("apollo", "s9"), "/os/api/jot?"].map(hits), [true, false, false]);
  for (const quiet of ["/os/api/notify/presence", "/os/api/messages/pulse", "/os/api/comms/default/sessions/s1/mark"]) assert.equal(touched(quiet)(CHAT), false, quiet);
  assert.equal(touched("/os/api/projects/a")(CHAT), true);
});

test("Finance, secrets and passwords are never kept and never asked ahead", async () => {
  for (const path of ["/os/api/finance", "/os/api/finance/plan", "/os/api/secrets", "/os/api/vault/items"]) {
    await got(path, { total: 1 });
    assert.equal(last(path), null, path);
    const n = reqs.length;
    ahead(path);
    assert.equal(reqs.length, n, path);
  }
});

test("locking Finance, switching demo mode and a refusal leave nothing behind", async () => {
  await got("/os/api/jot?", ["a"]);
  const lock = post("/os/api/finance/lock/lock"); await tick();
  assert.equal(last("/os/api/jot?"), null);
  await reqs.at(-1)!.answer({}); await lock;
  await got("/os/api/jot?", ["a"]);
  const late = ask("/os/api/library/tree"); await tick();
  setDemoNet(true);
  assert.equal(last("/os/api/jot?"), null);
  await reqs.at(-1)!.answer({ real: true });
  await late;
  const n = reqs.length; ahead(CHAT); assert.equal(reqs.length, n);
  setDemoNet(false);
  assert.equal(isDemo(), false);
  assert.equal(last("/os/api/library/tree"), null);
  await got(CHAT, ["mine"]);
  const refused = assert.rejects(ask(CHAT)); await tick();
  await reqs.at(-1)!.answer({ error: "Not yours." }, 403);
  await refused;
  assert.equal(last(CHAT), null);
});

test("an agent wrote on: the chat still shows at once, and is asked for again; a message taken back isn't shown", async () => {
  await got(CHAT, ["x"]); await got(personUrl("p1"), { items: ["taken back"] }); await got(channelUrl("c1"), { posts: [] });
  dispatchEvent(new CustomEvent("crew-live", { detail: { profile: "default", session: "s1" } }));
  assert.deepEqual(last(CHAT), ["x"]);
  const n = reqs.length;
  void open(CHAT).catch(() => {});
  assert.equal(reqs.length, n + 1);
  dispatchEvent(new CustomEvent("messages-live", { detail: { person: "p1" } }));
  dispatchEvent(new CustomEvent("channels-live", { detail: { channel: "c1" } }));
  assert.equal(last(personUrl("p1")), null);
  assert.equal(last(channelUrl("c1")), null);
});

test("a refusal of any request forgets everything; one thing gone takes only itself", async () => {
  for (const [how, status] of [["read", 401], ["read", 403], ["write", 401], ["write", 403]] as const) {
    await got(CHAT, ["mine"]);
    const other = how === "read" ? page.fetch("/os/api/health") : page.fetch("/os/api/notify/presence", { method: "POST" });
    await reqs.at(-1)!.answer({ error: "no" }, status);
    await other;
    assert.equal(last(CHAT), null, `${how} ${status}`);
  }
  await got(CHAT, ["mine"]); await got("/os/api/jot?", ["a"]);
  const gone = assert.rejects(ask("/os/api/jot?")); await tick();
  await reqs.at(-1)!.answer({ error: "gone" }, 404); await gone;
  assert.deepEqual([last("/os/api/jot?"), last(CHAT)], [null, ["mine"]]);
  const abroad = page.fetch("https://elsewhere.example/os/x"); await reqs.at(-1)!.answer({}, 403); await abroad;
  assert.deepEqual(last(CHAT), ["mine"]); // another site's refusal says nothing about this sign-in
});

test("signing out, or in as somebody else, in another tab forgets everything here; another tab of the same person's doesn't", async () => {
  const stop = signedInAs(WHO), other = new BroadcastChannel("bwos-signed-in");
  const say = async (what: string) => { other.postMessage(what); await new Promise((r) => setTimeout(r, 30)); };
  await got(CHAT, ["mine"]);
  await say(WHO);
  assert.deepEqual(last(CHAT), ["mine"]);
  await say("out");
  assert.equal(last(CHAT), null);
  await got(CHAT, ["mine"]);
  await say(WHO.replace("owner", "viewer"));
  assert.equal(last(CHAT), null);
  stop(); other.close();
});

test("another Space starts with nothing kept, what's still on its way included", async () => {
  inSpace("work");
  await got(CHAT, ["mine"]);
  inSpace("work");
  assert.deepEqual(last(CHAT), ["mine"]);
  const late = ask("/os/api/jot?"); await tick();
  inSpace("family");
  assert.equal(last(CHAT), null);
  await reqs.at(-1)!.answer(["work's"]); await late;
  assert.equal(last("/os/api/jot?"), null);
});

test("two reads of one thing answered the wrong way round keep the later one's answer", async () => {
  const first = ask(CHAT), second = ask(CHAT); await tick();
  await reqs[1].answer(["old", "new"]); await second;
  await reqs[0].answer(["old"]); await first;
  assert.deepEqual(last(CHAT), ["old", "new"]);
  // an older read refused late takes nothing newer with it
  const a = assert.rejects(ask(CHAT)), b = ask(CHAT); await tick();
  await reqs[3].answer(["newest"]); await b;
  await reqs[2].answer({ error: "gone" }, 404); await a;
  assert.deepEqual(last(CHAT), ["newest"]);
  await got(CHAT, ["and on"]); // the next one is kept as ever
  assert.deepEqual(last(CHAT), ["and on"]);
});

test("a chat written on while it's opening shows what's on its way; one written on before the press is asked for again", async () => {
  const wrote = () => dispatchEvent(new CustomEvent("crew-live", { detail: { profile: "default", session: "s1" } }));
  warm(warmChat("default", "s1"));
  const opened = open(CHAT);
  wrote(); // (the screen that's open hears it too, and asks again by itself)
  await reqs[0].answer(["so far"]);
  assert.deepEqual([await opened, reqs.length], [["so far"], 1]);
  void open(CHAT).catch(() => {});
  assert.equal(reqs.length, 2, "not the newest any more: asked for at the next open");
  forget(); reqs.length = 0;
  warm(warmChat("default", "s1"));
  wrote();
  const after = open(CHAT);
  assert.equal(reqs.length, 2);
  await reqs[0].answer(["so far"]); await reqs[1].answer(["so far", "and more"]);
  assert.deepEqual(await after, ["so far", "and more"]);
});

test("an ask ahead says it's a guess; when the server left something unsaved for it, the open asks for itself", async () => {
  for (const joined of [true, false]) {
    reqs.length = 0; forget();
    warm(warmChat("default", "s1"));
    assert.equal(reqs[0].ahead, true);
    const early = joined ? open(CHAT) : null;
    await reqs[0].answer(["cut off"], 200, { "x-bwos-ahead": "again" });
    assert.deepEqual(last(CHAT), ["cut off"]); // it still shows at once
    const opened = early ?? open(CHAT);
    await tick();
    assert.deepEqual(reqs.map((r) => r.ahead), [true, false], joined ? "joined on its way" : "just in");
    await reqs[1].answer(["cut off", "saved"]);
    assert.deepEqual(await opened, ["cut off", "saved"]);
  }
});

const rest = () => new Promise((r) => setTimeout(r, 90));
const row = (w: string) => ({ closest: () => ({ getAttribute: () => w }) });
const rows = (...names: string[]) => { const all = new Map(names.map((n) => { const r = row(n), el = r.closest(); return [n, { closest: () => el }]; })); return (n: string) => all.get(n)!; };
test("a press on a row that's being pointed at takes the running ask over: it's never dropped and asked again", async () => {
  const doc = new EventTarget(), at = rows(warmChat("default", "s1"));
  const stop = startWarm(doc as any);
  const send = (type: string, n: string) => { const e = new Event(type); Object.defineProperty(e, "target", { value: at(n) }); doc.dispatchEvent(e); };
  send("pointerover", warmChat("default", "s1"));
  await rest();
  assert.equal(reqs.length, 1);
  send("pointerdown", warmChat("default", "s1"));
  assert.deepEqual([reqs.length, reqs[0].aborted], [1, false]);
  const opened = open(CHAT);
  await reqs[0].answer(["hello"]);
  assert.deepEqual(await opened, ["hello"]);
  assert.equal(reqs.length, 1);
  stop();
});

test("two guesses at once at most, whatever they're of; a press doesn't wait for a place", async () => {
  let done!: () => void;
  guess(() => new Promise<void>((r) => { done = r; })); // a screen's program, say
  const stops = ["s1", "s2", "s3"].map((s) => warm(warmChat("default", s), false));
  await rest();
  assert.deepEqual(reqs.map((r) => r.path), [CHAT]);
  stops[1](); // moved on while it waited: never asked
  const press = warm(warmChat("default", "s9"));
  assert.deepEqual(reqs.map((r) => r.path), [CHAT, chatUrl("default", "s9")]);
  done(); await tick();
  assert.deepEqual(reqs.map((r) => r.path), [CHAT, chatUrl("default", "s9"), chatUrl("default", "s3")]);
  for (const s of [...stops, press]) s();
  await tick();
});

test("on a connection that costs, pointing at a row asks nothing and pressing it does", async () => {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { connection: { saveData: true } } });
  try {
    const over = warm(warmChat("default", "s1"), false);
    await rest();
    assert.equal(reqs.length, 0);
    over();
    warm(warmChat("default", "s1"))();
    assert.equal(reqs.length, 1);
  } finally { Object.defineProperty(globalThis, "navigator", { configurable: true, value: undefined }); }
});

test("a dozen whole chats are kept, not every one opened today", async () => {
  await got("/os/api/jot?", ["a"]);
  for (let i = 0; i < 20; i++) await got(chatUrl("default", `c${i}`), [i]);
  assert.equal(last(chatUrl("default", "c0")), null);
  assert.deepEqual(last(chatUrl("default", "c19")), [19]);
  assert.deepEqual(last("/os/api/jot?"), ["a"]);
});
