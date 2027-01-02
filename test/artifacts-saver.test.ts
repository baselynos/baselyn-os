// How what's done in an artifact gets to the OS (src/artifacts/saver.ts), without a screen: the OS here is a map with the
// store's own rule for a send (`taken`), which the server goes by too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applied, changeOf, joined, makeSaver, taken, type Answer, type Kept, type Sent } from "../src/artifacts/saver.ts";
import type { Saved } from "../src/artifacts/model.ts";

const FAST = { wait: 10, again: 20, alone: 30, settle: 5_000 };
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Until it's so, however busy the machine is. */
const until = async (so: () => boolean) => { for (let i = 0; !so() && i < 1000; i++) await tick(5); assert.ok(so()); };
let keys = 0;
/** An OS, and screens on it. `next`: how the coming sends go ("lost": never arrives; "mute": arrives, and its answer is
 *  lost; "held": arrives, answered later; "late": arrives later; "no": refused). `most`: how much it keeps, in characters. */
function os(most = 1000) {
  const s = { kept: { saved: {}, heard: [] } as Kept, saves: 0, start: 0, sent: [] as (Sent & { leaving: boolean })[], next: [] as ("lost" | "mute" | "held" | "late" | "no")[], free: [] as (() => void)[], get saved() { return s.kept.saved; } };
  const take = (c: Sent): Answer => {
    const { kept, ...counts } = taken(s.kept, { saves: s.saves, start: s.start }, c);
    if (kept && JSON.stringify(kept.saved).length > most) return { ok: false, words: "Too much." };
    if (kept) s.kept = kept;
    s.saves = counts.saves;
    return { ok: true, ...counts };
  };
  const over = () => { s.kept = { saved: {}, heard: [] }; s.start++; s.saves++; };
  const from = () => ({ start: s.start, saves: s.saves, saved: { ...s.saved } });
  const screen = (key = `t${++keys}`, name = `screen-${key}`) => {
    const told: string[] = [], olds: number[] = [];
    const saver = makeSaver(key, name, async (c, leaving) => {
      s.sent.push({ ...c, leaving });
      const how = s.next.shift(), lost: Answer = { ok: false, wait: true, words: "Your OS is out of reach." };
      if (how === "lost") return lost;
      if (how === "no") return { ok: false, words: "Too much." };
      if (how === "late") return new Promise((ok) => s.free.push(() => ok(take(c))));
      const r = take(c);
      return how === "mute" ? lost : how === "held" ? new Promise((ok) => s.free.push(() => ok(r))) : r;
    }, { tell: (w) => told.push(w), old: () => olds.push(1) }, FAST);
    /** Opened as a screen does it: with what's still on its way. */
    const open = () => { const f = from(), saved = saver.whole(f); saver.open({ ...f, saved }); return saved; };
    return { saver, told, olds, key, open };
  };
  const sets = () => s.sent.map((x) => x.parts.map((p) => p.set));
  return { s, over, from, screen, sets };
}
const quiet = (x: { saver: { busy(): boolean } }) => until(() => !x.saver.busy());

test("only what changed goes, and changes add up", () => {
  assert.equal(changeOf({ a: "1" }, { a: "1" }, 0), null);
  assert.deepEqual(changeOf({ a: "1", b: "1" }, { a: "2", c: "3" }, 4), { start: 4, set: { a: "2", c: "3" }, gone: ["b"] });
  const c = joined({ start: 0, set: { a: "1", b: "1" }, gone: ["x"] }, { start: 0, set: { x: "2" }, gone: ["b"] });
  assert.deepEqual(c, { start: 0, set: { a: "1", x: "2" }, gone: ["b"] });
  assert.deepEqual(applied({ b: "0", z: "9" }, c), { z: "9", a: "1", x: "2" });
  const odd = JSON.parse('{"__proto__":"1"}') as Saved;
  assert.equal(JSON.stringify(applied({}, changeOf({}, odd, 0)!)), '{"__proto__":"1"}', "a word by any name is only a word");
});

test("two screens with the same one open keep each other's work", async () => {
  const o = os(), phone = o.screen(), desk = o.screen();
  phone.open(); desk.open();
  phone.saver.changed({ tick: "1" }); await until(() => o.s.saves === 1);
  desk.saver.changed({ note: "hi" }); await until(() => o.s.saves === 2); await quiet(desk);
  assert.deepEqual(o.s.saved, { tick: "1", note: "hi" });
  assert.equal(desk.saver.behind(2), true, "it hears it has missed one"); assert.equal(phone.saver.behind(2), true); assert.equal(phone.saver.behind(1), false);
  desk.open(); assert.equal(desk.saver.behind(2), false);
});

test("an answer that got lost: asked again, it doesn't go over what another screen did since", async () => {
  const o = os(), a = o.screen(), b = o.screen();
  a.open(); b.open(); o.s.next = ["mute"];
  a.saver.changed({ score: "5" }); await until(() => o.s.sent.length === 1);
  b.saver.changed({ score: "9" }); await quiet(a); await quiet(b);
  assert.ok(o.s.sent.length >= 3); assert.equal(o.s.saved.score, "9"); assert.equal(o.s.saves, 2, "counted once");
  assert.equal(a.saver.behind(2), true);
  // with nobody else about, the lost answer costs nothing: the page isn't opened again for it
  a.open(); o.s.next = ["mute"]; a.saver.changed({ score: "10" }); await quiet(a);
  assert.deepEqual([o.s.saved.score, o.s.saves, a.saver.behind(3)], ["10", 3, false]);
});

test("the tab hides while a save is on its way: all of it goes at once, and nothing twice", async () => {
  const o = os(), a = o.screen(), b = o.screen();
  a.open(); b.open(); o.s.next = ["held"];
  a.saver.changed({ n: "1" }); a.saver.now(); a.saver.changed({ n: "1", m: "2" }); a.saver.now(true);
  assert.deepEqual(o.sets(), [[{ n: "1" }], [{ n: "1" }, { m: "2" }]]); assert.deepEqual(o.s.sent.map((x) => x.leaving), [false, true]);
  assert.equal(o.s.sent[0]!.parts[0]!.n, o.s.sent[1]!.parts[0]!.n, "the same one, by its number");
  await quiet(a); b.saver.changed({ n: "7" }); await quiet(b); o.s.free[0]!(); await tick(20);
  assert.equal(a.saver.busy(), false); assert.deepEqual(o.s.saved, { n: "7", m: "2" });
});

test("one send at a time; what didn't arrive is asked again before anything newer, and is said once", async () => {
  const o = os(), a = o.screen();
  a.open(); o.s.next = ["held"];
  a.saver.changed({ n: "1" }); a.saver.changed({ n: "2" }); await until(() => o.s.sent.length === 1);
  a.saver.changed({ n: "3", m: "1" }); a.saver.now(); await tick(40);
  assert.equal(o.s.sent.length, 1, "never two at once"); o.s.free[0]!();
  await quiet(a); assert.deepEqual(o.sets(), [[{ n: "2" }], [{ n: "3", m: "1" }]]); assert.equal(a.saver.behind(2), false);
  o.s.next = ["lost", "lost"]; a.saver.changed({ n: "4", m: "1" }); a.saver.changed({ n: "4", m: "2" });
  await quiet(a); assert.deepEqual(o.s.saved, { n: "4", m: "2" }); assert.deepEqual(a.told, ["Your OS is out of reach."]);
});

test("off the line and then left: it still gets there, and one opened meanwhile starts from it and counts on", async () => {
  const o = os(), a = o.screen();
  a.open(); o.s.next = ["lost", "lost", "lost", "lost"];
  a.saver.changed({ n: "1" }); await until(() => o.s.sent.length === 1); a.saver.leave();
  const b = o.screen(a.key);
  assert.deepEqual(b.open(), { n: "1" }, "the page starts with it even before it has arrived");
  b.saver.changed({ n: "2" }); await quiet(b);
  assert.deepEqual(o.s.saved, { n: "2" }); assert.equal(b.saver.behind(o.s.saves), false, "what it opened with is in it");
});

test("closed and opened again at once: the first one's save is waited for, never overtaken", async () => {
  const o = os(), a = o.screen();
  a.open(); o.s.next = ["held"]; a.saver.changed({ n: "1" }); a.saver.now(); a.saver.changed({ n: "2" }); a.saver.leave();
  const b = o.screen(a.key); let ready = false;
  const opens = b.saver.settle().then((all) => { ready = true; b.open(); return all; });
  await tick(40); assert.equal(ready, false); assert.equal(o.s.sent.length, 1);
  o.s.free[0]!(); assert.equal(await opens, true); assert.deepEqual(o.s.saved, { n: "2" });
  b.saver.changed({ n: "3" }); await quiet(b); assert.equal(o.s.saved.n, "3"); assert.equal(b.saver.behind(o.s.saves), false);
});

test("the same one open twice in one app: each knows what the other did", async () => {
  const o = os(), a = o.screen(), b = o.screen(a.key);
  a.open(); b.open();
  b.saver.changed({ n: "1" }); await quiet(b);
  assert.deepEqual([a.saver.behind(1), b.saver.behind(1)], [true, false]);
  a.open(); a.saver.changed({ n: "1", a: "1" }); b.saver.changed({ n: "1", b: "1" }); await quiet(a);
  assert.deepEqual(o.s.saved, { n: "1", a: "1", b: "1" }); assert.deepEqual([a.saver.behind(o.s.saves), b.saver.behind(o.s.saves)], [true, true]);
  a.open(); b.open(); o.over(); b.saver.over(1); b.open();
  assert.deepEqual([a.saver.behind(o.s.saves), b.saver.behind(o.s.saves)], [true, false], "a Start Over too");
});

test("Start Over: nothing from before it comes back, whenever it lands; one that fails loses nothing", async () => {
  const o = os(), a = o.screen(), other = o.screen();
  a.open(); other.open();
  o.s.next = ["lost"]; a.saver.changed({ n: "1" }); await until(() => o.s.sent.length === 1);
  await until(() => o.s.saved.n === "1"); // (a Start Over that never got there left it to arrive)
  await quiet(a); a.saver.changed({ n: "2" }); o.over(); a.saver.over(o.s.start); await tick(40);
  assert.deepEqual(o.s.saved, {}, "what waited is dropped");
  a.open(); a.saver.changed({ n: "1" }); await quiet(a); assert.equal(o.s.saved.n, "1"); assert.equal(a.olds.length, 0);
  // the other screen still shows the old page: what it sends is left out, and it's told to open again
  other.saver.changed({ old: "9" }); await until(() => other.olds.length === 1);
  assert.deepEqual(o.s.saved, { n: "1" }); other.open(); assert.equal(other.saver.busy(), false);
  // one on its way while it was started over, landing before or after it: the new page isn't opened again for it
  for (const how of ["held", "late"] as const) {
    o.s.next = [how]; a.saver.changed({ n: how }); a.saver.now(); o.over(); a.saver.over(o.s.start); a.open(); o.s.free.at(-1)!(); await tick(20);
    assert.equal(a.olds.length, 0, how); assert.deepEqual(o.s.saved, {}); assert.equal(a.saver.busy(), false);
  }
});

test("an OS that counts from the start again (practice, a copy put back) is taken at its word", async () => {
  const o = os(), a = o.screen();
  o.over(); a.open(); a.saver.changed({ n: "1" }); await quiet(a); a.saver.leave();
  const fresh = os(), b = fresh.screen(a.key);
  b.open(); b.saver.changed({ n: "1" }); await quiet(b); b.saver.changed({ n: "2" }); await quiet(b);
  assert.deepEqual([fresh.s.saved.n, b.olds.length], ["2", 0]);
});

test("the OS's own no isn't asked again by itself, goes with the next change, and doesn't stand in the way of opening", async () => {
  const o = os(40), a = o.screen(), big = "x".repeat(60);
  a.open(); a.saver.changed({ big, small: "1" }); await until(() => a.told.length === 1); await tick(60);
  assert.equal(o.s.sent.length, 1); assert.deepEqual(a.told, ["Too much."]); assert.equal(await a.saver.settle(), true);
  a.saver.changed({ small: "1" }); await quiet(a); assert.deepEqual(o.s.saved, { small: "1" });
  // put right while the big one was still on its way: it goes by itself, and nothing is said
  o.s.next = ["held"]; a.saver.changed({ small: "2", big }); a.saver.now(); a.saver.changed({ small: "2" }); o.s.free.at(-1)!();
  await quiet(a); assert.deepEqual(o.s.saved, { small: "2" }); assert.equal(a.told.length, 1);
  a.saver.changed({ small: "2", big }); await until(() => a.told.length === 2);
  assert.deepEqual(a.open(), { small: "2" }, "opened again, it's as the OS has it");
});
