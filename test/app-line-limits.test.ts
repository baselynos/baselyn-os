// The phone line's limits (server/app-line/limits.ts): how many slow reads run at once and for one phone, that a
// read stops when its request is cancelled or it has read as much as it may, that a reading made for everyone is
// made once however many ask, and how many pages one phone may ask for in a minute. The OS's modules are loaded into
// this process against a throwaway config; no OS is started.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
configure(box, (cfg) => { cfg.instance = { product: "Sample OS", owner: "Alex" }; cfg.features = { appLine: true }; });
useSandbox(box);
after(() => rmSync(box.dir, { recursive: true, force: true }));

const { READS, DEVICE } = await import("../server/app-line/limits.ts");
const { kept, reading } = await import("../server/app-line/pages/slow.ts");
const { definePage, doc, makePages } = await import("../server/app-line/pages/kit.ts");
const busy = (run: Promise<unknown>, say: RegExp) => assert.rejects(run, (error: any) => error.kind === "busy" && say.test(error.message) && !/[_{}]|undefined|null/.test(error.message));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** A read that holds its slot until it is let go. */
function held(who: string | null, signal?: AbortSignal) {
  let go!: () => void, started = false;
  const gate = new Promise<void>((done) => { go = done; });
  const done = reading(who, signal, async () => { started = true; await gate; return who; });
  return { done, go, started: () => started };
}

test("slow reads: two at once for one phone, four in all; the next is told at once, and one for everyone waits its turn", async () => {
  assert.deepEqual([READS.perDevice, READS.atOnce], [2, 4]);
  const a1 = held("phone-a"), a2 = held("phone-a");
  const started = Date.now();
  await busy(reading("phone-a", undefined, async () => "x"), /^Your OS is busy reading for your phone\. Try again in a moment\.$/);
  assert.ok(Date.now() - started < 200, "refused at once, never a wait");
  const b1 = held("phone-b"), b2 = held("phone-b");
  await busy(reading("phone-c", undefined, async () => "x"), /busy reading/); // four are running: nobody gets a fifth
  const shared = held(null); // the OS's own reading waits instead
  await sleep(20);
  assert.equal(shared.started(), false);
  a1.go();
  assert.equal(await a1.done, "phone-a");
  await sleep(20);
  assert.equal(shared.started(), true, "it took the slot that came free");
  await busy(reading("phone-c", undefined, async () => "x"), /busy reading/);
  for (const read of [a2, b1, b2, shared]) read.go();
  await Promise.all([a2.done, b1.done, b2.done, shared.done]);
  assert.equal(await reading("phone-c", undefined, async () => "free again"), "free again");
});

test("a read stops when the request that wanted it is cancelled, and when it has looked at as many entries as it may", async () => {
  const gone = new AbortController();
  let looked = 0;
  const walk = reading("phone-a", gone.signal, async (work) => { for (;;) { await work.step(); looked++; if (looked % 50 === 0) await sleep(1); } });
  await sleep(30);
  gone.abort(new Error("the phone went away"));
  await assert.rejects(walk, /the phone went away/);
  const stopped = looked;
  await sleep(30);
  assert.equal(looked, stopped, "nothing more was read after the phone went away");
  assert.equal(await reading("phone-a", undefined, async () => "its slot is free"), "its slot is free");
  await assert.rejects(reading("phone-a", gone.signal, async () => "never starts"), /the phone went away/);

  // as many entries as it may, and no more: it is told to stop, and says it was cut short
  let entries = 0;
  const cut = await reading("phone-a", undefined, async (work) => { while (await work.step()) entries++; return work.cut; });
  assert.deepEqual([cut, entries], [true, READS.entries]);
});

test("a reading made for everyone is made once however many ask, and a phone that stops waiting does not stop it", async () => {
  let made = 0, finish!: () => void;
  const reader = kept(async () => { made++; await new Promise<void>((done) => { finish = done; }); return `reading ${made}`; }, 60_000);
  const waiting = await Promise.all(Array.from({ length: 30 }, () => reader.now(40))); // none waits past 40 ms
  assert.deepEqual([...new Set(waiting)], [null], "still being read: each is told so, none hangs");
  assert.equal(made, 1, "thirty asks, one reading");
  finish();
  await sleep(10);
  assert.deepEqual([await reader.now(), await reader.now(), made], ["reading 1", "reading 1", 1]);
});

test("one phone asks for so many pages a minute; the next is told so in one plain line, and another phone is not held up", async () => {
  const files = { download: () => "t".repeat(32), catalogReference: async () => null, pageText: () => { throw new Error("unused"); }, smallReference: () => null };
  const pages = makePages([definePage({ area: "jot", page: () => doc("Jot", []) })], files as never), signal = new AbortController().signal;
  for (let i = 0; i < DEVICE.pagesPerMinute; i++) await pages.open({ area: "jot" }, "phone-a", signal);
  await busy(pages.open({ area: "jot" }, "phone-a", signal), /^That is a lot of pages at once\. Wait a moment and try again\.$/);
  assert.ok(await pages.open({ area: "jot" }, "phone-b", signal));
});
