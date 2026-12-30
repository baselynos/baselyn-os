// The Year Recap phone page against a throwaway OS with a made-up summer in its agents' databases
// (test/phone-pages/recap.ts). See the same page with: node scripts/phone-page.ts recap [2025]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, demoWith } from "./phone-pages/recap.ts";
import { DAYS, perDay, YEAR } from "./recap-kit.ts";

let os: Phone;
before(async () => { os = await phone(demoWith()); });
after(async () => { await os?.stop(); });
/** The page once the first count is done. */
async function counted(from: Phone, ask: { path?: string; can?: string[] } = {}) {
  for (let i = 0; i < 150; i++) { const page = await from.page("recap", ask); if (blocksOf(page, "text").length) return page; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("the count never finished");
}

test("the first look starts the count and says how far along it is", async () => {
  const page = await os.page("recap");
  if (!blocksOf(page, "text").length) { assert.match(page.empty!, /^Counting your year: \d+% done\./); assert.equal(page.every, 5, "it asks again by itself"); }
});

test("an app that can't draw it gets the same story in sentences", async () => {
  const page = await counted(os), words = wordsOf(page);
  assert.equal(page.title, "Year Recap");
  assert.equal(page.every, undefined, "nothing left to wait for");
  assert.equal((page as { data?: unknown }).data, undefined);
  const messages = Array.from({ length: DAYS }, (_, i) => perDay(i)).reduce((a, b) => a + b, 0);
  assert.ok(words.includes(`You sent your crew ${messages}\u00a0messages. Since June 2, as far back as the records go.`) || words.includes(`You sent your crew ${messages} messages. Since June 2, as far back as the records go.`), words.join("\n"));
  assert.ok(words.some((w) => w.startsWith("Juno did 60% of the thinking.")), "whose thinking, from the usage ledger");
  for (const w of words) assert.doesNotMatch(w, /undefined|NaN|null|lantern/i, w);
});

test("an app that draws it gets the numbers, and only numbers", async () => {
  const page = await counted(os, { can: ["data"] }), data = (page as { data?: any }).data;
  assert.deepEqual([data.v, data.recap.year, data.counting, data.years], [1, YEAR, null, [YEAR]]);
  assert.deepEqual(data.recap.money, { used: 1000, paid: 400 });
  assert.doesNotMatch(JSON.stringify(data), /lantern|print shop|open house|folder/i, "never a word of a message");
});

test("the tab's fact, a year there isn't, and the area switched off", async () => {
  const row = (await os.areas()).find((a) => a.id === "recap")!;
  assert.deepEqual([row.name, row.group, row.page, row.icon], ["Year Recap", "Crew", true, "party-popper"]);
  assert.match(row.fact!, /^2025: \w/);
  assert.equal((await os.page("recap", { path: "2019" })).empty, "Your recap starts once you've sent your agents a dozen messages.");
  await assert.rejects(os.page("recap", { path: "nope" }), (e: any) => e.kind === "not-found");
  await os.feature("recap", false);
  assert.equal((await os.areas()).some((a) => a.id === "recap"), false);
  await assert.rejects(os.page("recap"));
  await os.feature("recap", true);
});

test("the owner's own page answers the same, and what's kept on the OS holds no words", async () => {
  const a = (await os.owner.get("/os/api/recap")).data;
  assert.equal(a.recap.year, YEAR);
  assert.equal((await os.owner.get("/os/api/recap?year=last")).data.recap.year, YEAR, "not a year: the one it would open on");
  assert.equal((await os.owner.get("/os/api/recap?year=2019")).data.recap, null);
  assert.ok(!readFileSync(join(os.box.dir, "data", "recap", "counts.db")).includes("lantern"));
});

test("one agent, and an OS nobody has talked on yet", async () => {
  const solo = await phone(demoWith({ crew: false }));
  try {
    const words = wordsOf(await counted(solo));
    assert.ok(words.some((w) => /^You left Juno waiting 4.days once\./.test(w)), words.join("\n"));
    assert.ok(!words.some((w) => /crew/i.test(w)));
  } finally { await solo.stop(); }
  const none = await phone(demoWith({ empty: true }));
  try {
    let page = await none.page("recap");
    for (let i = 0; i < 50 && page.every; i++) { await new Promise((r) => setTimeout(r, 100)); page = await none.page("recap"); }
    assert.equal(page.empty, "Your recap starts once you've sent your agents a dozen messages.");
    assert.equal(page.every, undefined);
  } finally { await none.stop(); }
});
