// Voice typing: every word that was said, written the way someone would type it (server/spoken.ts, src/lib/spoken-words.ts).
import assert from "node:assert/strict";
import { once } from "node:events";
import { rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { merge, neat } from "../src/lib/spoken-words.ts";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
let asked: Record<string, string>[] = [];
let answer: (o: Record<string, string>) => { status?: number; text?: string; duration?: number; wait?: number } = () => ({ text: "" });
const server = createServer(async (req, res) => {
  if (req.method === "GET") return res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
  const form = await new Request("http://127.0.0.1/", { method: "POST", headers: { "content-type": req.headers["content-type"]! },
    body: new Uint8Array(Buffer.concat(await Array.fromAsync(req))) }).formData();
  const o = Object.fromEntries([...form].flatMap(([k, v]) => typeof v === "string" ? [[k, v]] : []));
  asked.push(o);
  const { status = 200, wait = 0, ...body } = answer(o);
  if (wait) await new Promise(r => setTimeout(r, wait));
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}).listen(0, "127.0.0.1");
await once(server, "listening");
after(() => { server.closeAllConnections(); server.close(); rmSync(box.dir, { recursive: true, force: true }); });
configure(box, (cfg) => { cfg.content.whisper = { url: `http://127.0.0.1:${(server.address() as any).port}`, names: ["Marisol", "Harborline", 7, " "] }; });
useSandbox(box);
delete process.env.BWOS_WHISPER_URL;
const { hintOf, ownNames, said } = await import("../server/spoken.ts");
const clip = join(box.dir, "clip.m4a");
writeFileSync(clip, "made-up sound");
beforeEach(() => { asked = []; });

test("the plain answer says what, the other how: names and sentences are taken, words never lost or changed", () => {
  const names = ["Harborline", "Marisol"];
  assert.deepEqual(merge("ok so tell mary soul the harbor line job is monday", "Okay, so tell Marisol the Harborline job is Monday.", names).text,
    "ok so tell Marisol the Harborline job is Monday.");
  assert.equal(merge("it will rain on friday", "It would rain on Friday.", names).text, "It will rain on Friday.", "another word is no spelling");
  const short = merge("one two three four five six seven eight nine ten", "One two. Ten.", names);
  assert.equal(short.text.split(" ").length, 10);
  assert.ok(short.share < 0.7);
  assert.equal(merge("ask auto if the vaseline site is up", "Ask Otto if the Baselyn site is up.", ["Otto", "Baselyn"]).text, "Ask Otto if the Baselyn site is up.");
  assert.deepEqual(merge("", "Hello.", names), { text: "", share: 0 });
  assert.deepEqual(merge("hello", "", names), { text: "hello", share: 0 });
});

test("a name never takes the place of words that don't sound like it, and amounts, signs and symbols stay as they were", () => {
  const names = ["Marisol", "Nat", "Harborline"];
  for (const [plain, neater, text] of [
    ["please remind me to not call him again after today", "Please remind me to contact Marisol again after today.", "Please remind me to not call him again after today."],
    ["do not go there today", "Do Nat go there today.", "Do not go there today."],
    ["the bid is $1.50 a foot", "The bid is $150 a foot.", "The bid is $1.50 a foot."],
    ["it was -5 out there", "It was 5 out there.", "It was -5 out there."],
    ["so 5 - 3 is 2", "So 5 3 is 2.", "So 5 - 3 is 2."],
    ["he writes C++ all day", "He writes C all day.", "He writes C++ all day."],
    ["tell us by friday", "Tell U.S. by Friday.", "tell".replace("t", "T") + " us by Friday."],
    ["take 15 of them", "Take 50 of them.", "Take 15 of them."],
    ["it can't wait", "It can wait.", "It can't wait."],
    ["the meeting is now here in the office", "The meeting is nowhere in the office.", "The meeting is now here in the office."],
    ["please re-sign the contract today", "Please resign the contract today.", "Please re-sign the contract today."],
    ["order 10, 20 and 30 pound weights", "Order 1020 and 30 pound weights.", "Order 10, 20 and 30 pound weights."],
    ["the board is 5' long and 6\" wide", "The board is 5 long and 6 wide.", "The board is 5' long and 6\" wide."],
    ["it is for 5 – 7 people", "It is for 5 7 people.", "It is for 5 – 7 people."],
    ["it is for 5 – 7 people", "It is for 5 – 7 people.", "It is for 5 – 7 people."],
  ] as const) assert.equal(merge(plain, neater, [...names]).text, text);
});

test("an ordinary word that sounds like a name stays where only a thing can be, and a name comes back everywhere else", () => {
  const names = ["Mira", "Otto", "Baselyn"];
  // (the first four are what a real Whisper did with the names in its hint)
  for (const [plain, neater, text] of [
    ["Check the mirror before you leave.", "Check the Mira before you leave.", "Check the mirror before you leave."],
    ["Hang the mirror over the sink.", "Hang the Mira over the sink.", "Hang the mirror over the sink."],
    ["Put the auto in the garage tonight.", "Put the Otto in the garage tonight.", "Put the auto in the garage tonight."],
    ["Put it on the baseline side tonight.", "Put it on the Baselyn side tonight.", "Put it on the Baselyn side tonight."],
    ["I need more time to think.", "I need Mira time to think.", "I need more time to think."],
    ["I need mirror to look at this.", "I need Mira to look at this.", "I need Mira to look at this."],
    ["Look in the mirror.", "Look in the Mira.", "Look in the mirror."],
    ["hey mirror, call the shop", "Hey Mira, call the shop.", "Hey Mira, call the shop."],
  ] as const) assert.equal(merge(plain, neater, names).text, text);
});

test("fillers and stumbles go, spoken lines break, and nothing else changes", () => {
  assert.equal(neat("um so i i think, uh, we should go uh."), "So I think, we should go.");
  assert.equal(neat("it was very very good. no no, keep it"), "It was very very good. No no, keep it");
  assert.equal(neat("milk. New line. eggs, new paragraph then bread"), "Milk.\nEggs, new paragraph then bread");
  assert.equal(neat("it's a new line of work"), "It's a new line of work");
  assert.equal(neat("a hymn, the umbrella and i.e. this"), "A hymn, the umbrella and i.e. this");
  assert.equal(neat("come at 3 p.m. today. ask dr. reed. ok? yes"), "Come at 3 p.m. today. Ask dr. reed. Ok? Yes");
  assert.equal(neat("the can can be recycled, i think that that is it"), "The can can be recycled, I think that that is it");
  assert.equal(neat("we need 5 mm of clearance"), "We need 5 mm of clearance");
  assert.equal(neat("um dia de cada vez", { language: "pt" }), "Um dia de cada vez");
  assert.equal(neat("first line. New line. second", { lines: false }), "First line. New line. Second");
  assert.equal(neat("umm"), "");
  assert.equal(neat("the letters are A A B C, and it's a a dog"), "The letters are A A B C, and it's a dog");
  assert.equal(neat("use a 5 um filter at the UH office"), "Use a 5 um filter at the UH office");
});

test("the names are the OS's own and the ones its owner added, in a line that always fits", () => {
  assert.ok(ownNames().includes("Marisol") && ownNames().includes("Harborline"));
  assert.ok(ownNames().every(n => typeof n === "string" && n.trim()));
  assert.equal(hintOf(["Fern", "fern", "<b>", ""]), "Okay, so here's what I'm thinking. Names I use: Fern, b.");
  assert.ok(hintOf(Array.from({ length: 200 }, (_, i) => `Name ${i}`)).length < 480);
});

test("a clip is asked about plainly, then with the names, and comes back whole and written well", async () => {
  answer = (o) => o.prompt ? { text: "Tell Marisol I'll call at four." } : { text: "tell mary soul i'll call at four", duration: 3 };
  assert.equal((await said(clip, 20_000)).text, "Tell Marisol I'll call at four.");
  assert.deepEqual(asked.map(o => [o.vad, !!o.prompt]), [["true", false], ["true", true]]);
  assert.match(asked[1].prompt, /Harborline, Marisol/, "the newest name goes first");
});

test("silence is nothing, and asks nothing more", async () => {
  answer = () => ({ text: "", duration: 2 });
  assert.equal((await said(clip, 20_000)).text, "");
  assert.equal(asked.length, 1);
});

test("a second answer that skipped most of it is not used; a shorter hint is tried, and then the plain words stand", async () => {
  const plain = "we need to move the truck before noon because the crew gets there early";
  answer = (o) => ({ text: !o.prompt ? plain : /Names/.test(o.prompt) ? "Because the crew." : "We need to move the truck before noon, because the crew gets there early." });
  assert.equal((await said(clip, 20_000)).text, "We need to move the truck before noon, because the crew gets there early.");
  assert.equal(asked.length, 3);
  answer = (o) => ({ text: o.prompt ? "Early." : plain });
  assert.equal((await said(clip, 20_000)).text, "W" + plain.slice(1));
});

test("when the second pass fails or is slow, the words still come", async (t) => {
  const warned = t.mock.method(console, "warn", () => {});
  answer = (o) => o.prompt ? { status: 500 } : { text: "call the shop", duration: 1 };
  assert.equal((await said(clip, 20_000)).text, "Call the shop");
  assert.ok(!JSON.stringify(warned.mock.calls.map(c => c.arguments)).includes("shop"), "what was said is never logged");
  answer = (o) => o.prompt ? { wait: 1_500, text: "Late." } : { text: "call the shop", duration: 1 };
  const at = Date.now();
  assert.equal((await said(clip, 700)).text, "Call the shop");
  assert.ok(Date.now() - at < 1_300, String(Date.now() - at));
});

test("a long clip is asked about in pieces both times, and the whole of it stays within its time", async () => {
  const long = join(box.dir, "long.m4a");
  writeFileSync(long, Buffer.alloc(1_000_001));
  answer = (o) => o.prompt ? { text: "Tell Marisol I'll call at four." } : { text: "tell mary soul i'll call at four", duration: 900 };
  assert.equal((await said(long, 20_000)).text, "Tell Marisol I'll call at four.");
  assert.deepEqual(asked.map(o => [o.vad, o.batch_size, !!o.prompt]), [["true", "4", false], ["true", "4", true]]);
  // The first took more than half the time: a second as long would not make it, so it isn't started.
  asked = [];
  answer = () => ({ wait: 700, text: "tell mary soul i'll call at four", duration: 900 });
  const at = Date.now();
  assert.equal((await said(long, 1_200)).text, "Tell mary soul i'll call at four".replace(" i'll", " I'll"));
  assert.equal(asked.length, 1);
  assert.ok(Date.now() - at < 1_150, String(Date.now() - at));
  // A second answer that was started and runs late is let go at the same end, not given the whole time again.
  asked = [];
  answer = (o) => ({ wait: o.prompt ? 3_000 : 300, text: "call the shop", duration: 900 });
  const from = Date.now();
  assert.equal((await said(long, 1_000)).text, "Call the shop");
  assert.equal(asked.length, 2);
  assert.ok(Date.now() - from < 1_500, String(Date.now() - from));
});

test("a refusal that repeats what was said gets a plain message, and nothing of it is logged", async (t) => {
  const { sorry } = await import("../server/spoken.ts"), warned = t.mock.method(console, "warn", () => {});
  answer = () => ({ status: 503, detail: "failed after: the gate code is made up" }) as any;
  const e = await said(clip, 20_000).then(() => null, (e: unknown) => e);
  assert.equal(sorry(e), "Couldn’t turn that into words right now. Try again.");
  assert.deepEqual(warned.mock.calls.map(c => c.arguments), [["voice typing:", "Whisper answered 503"]]);
});

test("a Whisper that can't skip silence doesn't put its 'Thank you.' in a quiet clip, and a real one stays", async () => {
  const { execFileSync } = await import("node:child_process");
  const make = (name: string, volume: string) => {
    const file = join(box.dir, name);
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=200:duration=1", "-af", `volume=${volume}`, "-c:a", "aac", file]);
    return file;
  };
  answer = (o) => Object.keys(o).length ? { status: 422 } : { text: "Thank you." };
  assert.equal((await said(make("quiet.m4a", "-40dB"), 20_000)).text, "");
  assert.equal((await said(make("loud.m4a", "0dB"), 20_000)).text, "Thank you.");
});
