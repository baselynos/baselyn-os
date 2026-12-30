// Which tabs keep the live channel open where a browser has few connections to give (src/lib/live-line.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { holdLine, scarce } from "../src/lib/live-line.ts";

const address = (nextHopProtocol: string | undefined, protocol = "http:") =>
  ({ performance: { getEntriesByType: () => (nextHopProtocol === undefined ? [] : [{ nextHopProtocol }]) }, location: { protocol } }) as unknown as Window;

/** One tab, as holdLine sees it. */
function tab(locks: LockManager | undefined, few = true, shown = true) {
  const page = Object.assign(new EventTarget(), { visibilityState: shown ? "visible" : "hidden" }), said: string[] = [];
  const stop = holdLine(() => said.push("open"), () => said.push("close"), few, page as unknown as Document, locks);
  const show = (on: boolean) => { page.visibilityState = on ? "visible" : "hidden"; page.dispatchEvent(new Event("visibilitychange")); };
  return { show, stop, said, get on() { return said.at(-1) === "open"; } };
}
/** The browser's locks, one at a time and first come first served. */
function lockManager() {
  let held = false; const line: (() => void)[] = [];
  const next = () => { if (!held) line.shift()?.(); };
  return { request: (_n: string, o: { signal: AbortSignal }, run: () => Promise<void>) => new Promise<void>((done, refuse) => {
    const go = () => { held = true; void run().then(() => { held = false; done(); next(); }); };
    o.signal.addEventListener("abort", () => { const i = line.indexOf(go); if (i >= 0) { line.splice(i, 1); refuse(new Error("aborted")); } });
    line.push(go); queueMicrotask(next);
  }) } as unknown as LockManager;
}
const settle = () => new Promise<void>((r) => setImmediate(r));

test("a plain address has few connections; one that shares a connection doesn't", () => {
  assert.equal(scarce(address("http/1.1")), true);
  assert.equal(scarce(address("http/1.1", "https:")), true);
  assert.deepEqual([scarce(address("h2", "https:")), scarce(address("h3", "https:"))], [false, false]);
  assert.deepEqual([scarce(address("")), scarce(address(undefined)), scarce(address("", "https:"))], [true, true, false], "a browser that doesn't say: by the address");
});

test("where connections are shared, every tab keeps its line, looked at or not", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = tab(lockManager(), false, false);
  a.show(true); a.show(false); t.mock.timers.tick(60_000);
  assert.deepEqual(a.said, ["open"]);
  a.stop();
  assert.deepEqual(a.said, ["open", "close"]);
});

test("eight tabs keep two lines: the one looked at, and one behind it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const locks = lockManager(), tabs: ReturnType<typeof tab>[] = [];
  for (let i = 0; i < 8; i++) { tabs.at(-1)?.show(false); tabs.push(tab(locks)); await settle(); }
  t.mock.timers.tick(3000);
  assert.deepEqual(tabs.map((x) => x.on), [true, false, false, false, false, false, false, true]);
  // back to the third: it has its line at once, and the one it left lets go
  tabs[7].show(false); tabs[2].show(true); await settle(); t.mock.timers.tick(3000);
  assert.deepEqual(tabs.map((x) => x.on), [true, false, true, false, false, false, false, false]);
  // the tab that kept the line behind is closed: the next one waiting takes it over
  tabs[0].stop(); await settle();
  assert.equal(tabs.filter((x) => x.on).length, 2);
  for (const x of tabs) { x.stop(); assert.notEqual(x.said.at(-1), "open"); }
});

test("a quick look at another tab and back closes nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const locks = lockManager(), behind = tab(locks, true, false); await settle();
  const a = tab(locks);
  a.show(false); t.mock.timers.tick(2000); a.show(true); t.mock.timers.tick(10_000); await settle();
  assert.deepEqual(a.said, ["open"]);
  assert.equal(behind.on, true, "the tab behind has it already");
  a.stop(); behind.stop();
});

test("a tab opened behind the others, with that place taken, waits to be looked at", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const locks = lockManager(), first = tab(locks, true, false); await settle();
  const late = tab(locks, true, false); await settle(); t.mock.timers.tick(5000);
  assert.deepEqual(late.said, []);
  late.show(true);
  assert.deepEqual(late.said, ["open"]);
  first.stop(); late.stop();
});

test("no locks to share (another computer's plain address): a tab behind lets go, and is back when looked at", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = tab(undefined);
  a.show(false); t.mock.timers.tick(3000);
  assert.deepEqual(a.said, ["open", "close"]);
  a.show(true);
  assert.deepEqual(a.said, ["open", "close", "open"]);
  a.stop();
});
