// The Overnight review phone page against a throwaway OS with a made-up morning's review (test/phone-pages/review.ts).
// See the same pages with: node scripts/phone-page.ts review [item/<id>]
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { AGENT_KEY } from "./helpers.ts";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, demoWith, FAKE_KEY } from "./phone-pages/review.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const shown = (page: unknown) => wordsOf(JSON.parse(JSON.stringify(page, (key, value) => key === "id" || key === "open" ? undefined : value)));
const plain = (words: string[]) => { for (const line of words) assert.doesNotMatch(line, /\d{4}-\d\d-\d\dT|Traceback|ENOENT|token=|\berror\b|signin:|job:|\/\?crew|undefined/i, line); };
const fieldsOf = (page: Awaited<ReturnType<Phone["page"]>>) => Object.fromEntries(blocksOf(page, "fields")[0].items.map((item) => [item.label, item.value]));

test("the OS tab row counts what there is to fix", async () => {
  const row = (await os.areas()).find((area) => area.id === "review")!;
  assert.deepEqual([row.name, row.group, row.page, row.fact, row.count, row.alert], ["Overnight Review", "Crew", true, "2 findings to fix", undefined, true]);
});

test("the list: to fix, waiting on you, worth a look, each with where it leads", async () => {
  const page = await os.page("review");
  assert.equal(page.title, "Overnight Review");
  assert.match(page.sub!, /^Made (Today|Yesterday) \d+:\d\d [AP]M · 2 to fix, 4 to look at$/);
  assert.deepEqual(blocksOf(page, "section"), [{ kind: "section", label: "To Fix", count: "2", alert: true }, { kind: "section", label: "Waiting on You", count: "1" }, { kind: "section", label: "Worth a Look", count: "3" }]);
  assert.deepEqual(blocksOf(page, "row").map((row) => [row.title, row.sub, row.lead, row.tone, row.open]), [
    ["Lantern order sweep failed 3 times in a row", "Its last run did not finish. Open it to see where it stands.", { dot: "alert" }, "alert", { path: "job/hermes/default.bbbbbbbbbbb2", area: "schedules" }],
    ["Codex is signed out", "Sign it in again in Settings on your OS.", { dot: "alert" }, "alert", { path: "item/signin%3Acodex" }],
    ["2 approvals waiting", "An agent is waiting on your OK before it goes on.", { dot: "live" }, undefined, { path: "", area: "approvals" }],
    ["Tomas has 7 skills nobody has used in 30 days", "Of 31. The longest unused: Flyer proof, Label print, Order recap, Menu photo.", { dot: "quiet" }, undefined, { path: "agent/tomas", area: "skills" }],
    ["AI use is up 62% this week", "About $352 at list prices, against $217 the week before; most of the rise is Lantern large.", { dot: "quiet" }, undefined, { path: "", area: "usage" }],
    ["This machine's disk is nearly full", "11.4 GB free of 240 GB.", { dot: "quiet" }, undefined, { path: "item/storage%3Adisk" }]]);
  assert.deepEqual(blocksOf(page, "text"), [{ kind: "text", look: "quiet",
    text: "It checked jobs, asks, approvals, skills, AI use, storage, updates and the agent. It could not check sign-ins. 1 finding put away on your OS is not shown. A new one is made each day at 11:59 PM." }]);
  assert.equal(blocksOf(page, "buttons").length + (page.actions?.length ?? 0), 0, "read-only: no Run now, no Put away");
  plain(shown(page));
  assert.ok(!JSON.stringify(page).includes(FAKE_KEY), "a failed job's own error stays on the OS");
});

test("a finding the phone has no page for, opened: what it says and where to look", async () => {
  const signin = await os.page("review", { path: "item/signin%3Acodex" });
  assert.deepEqual([signin.title, signin.sub], ["Codex is signed out", "To fix"]);
  assert.deepEqual(blocksOf(signin, "text").map((block) => block.text), ["Sign it in again in Settings on your OS."]);
  assert.deepEqual({ ...fieldsOf(signin), Found: "" }, { "What it is": "Something to fix", Found: "", "Where to look": "Settings, then Sign-ins, on your OS" });
  const disk = await os.page("review", { path: "item/storage%3Adisk" });
  assert.deepEqual([fieldsOf(disk)["Where to look"], fieldsOf(disk)["Who can look into it"]], ["The computer your OS runs on", "Tomas"]);
  assert.equal(blocksOf(disk, "text").at(-1)!.text, "On your OS, the review can hand this to Tomas with a note you send.");
  // one with a page of its own says so, and links to it
  const job = await os.page("review", { path: "item/job%3Ahermes%2Fdefault.bbbbbbbbbbb2" });
  assert.deepEqual(blocksOf(job, "row").map((row) => [row.title, row.open]), [["Open it in Schedules", { path: "job/hermes/default.bbbbbbbbbbb2", area: "schedules" }]]);
  assert.equal(fieldsOf(job)["Where to look"], undefined);
  plain(shown([signin, disk, job]));
  assert.ok(!JSON.stringify(job).includes(FAKE_KEY));
});

test("a link only goes where that area is switched on; pages that are not there; the area switched off", async () => {
  await os.feature("schedules", false);
  await os.feature("usage", false);
  try {
    const rows = blocksOf(await os.page("review"), "row");
    assert.deepEqual([rows[0].open, rows[4].open], [{ path: "item/job%3Ahermes%2Fdefault.bbbbbbbbbbb2" }, { path: "item/spend%3Aweek" }]);
  } finally { await os.feature("schedules", true); await os.feature("usage", true); }
  await refused(os.page("review", { path: "nowhere" }), "not-found");
  await refused(os.page("review", { path: "item/no-such-finding" }), "not-found", /no longer in the review/);
  await refused(os.page("review", { path: "item/storage%3Alibrary" }), "not-found", /no longer in the review/); // (put away on the OS)
  for (const id of ["run", "away"]) await refused(os.page("review", { act: { id, row: "storage:disk" } }), "failed", /out of date/);
  await os.feature("review", false);
  try {
    await refused(os.page("review"), "off", /Overnight Review is turned off on your OS/);
    assert.equal((await os.areas()).some((area) => area.id === "review"), false);
  } finally { await os.feature("review", true); }
  assert.equal((await os.page("review")).title, "Overnight Review");
});

test("Overnight review links one waiting ask to its Today card and keeps grouped findings together", async () => {
  const sample = await phone(demoWith([]));
  try {
    const oldAsk = async (title: string) => {
      const filed = await sample.owner.raw("POST", "/os/api/agent/asks", { kind: "question", title }, { authorization: "Bearer " + AGENT_KEY });
      assert.equal(filed.status, 200);
      const db = new DatabaseSync(join(sample.box.dir, "data", "asks.sqlite"));
      try {
        db.prepare("update asks set created_at = ? where id = ?").run(new Date(Date.now() - 2 * 86_400_000).toISOString(), filed.data.id);
      } finally { db.close(); }
    };
    const findAsk = async () => {
      assert.equal((await sample.owner.post("/os/api/review/run", {})).status, 200);
      return blocksOf(await sample.page("review"), "row").find((row) => row.id === "asks:waiting")!;
    };

    const title = "Which paper goes on the front counter?";
    await oldAsk(title);
    const today = await sample.call("today.get", { v: 2 });
    assert.ok(today.ok);
    const need = today.r.needs.find((item) => item.title === title)!.id;
    const one = await findAsk();
    assert.deepEqual(one.open, { need });
    const detail = await sample.page("review", { path: "item/asks%3Awaiting" });
    assert.deepEqual(blocksOf(detail, "row").map((row) => [row.title, row.open]), [["Answer in Today", { need }]]);
    assert.ok(!shown([one, detail]).some((line) => line.includes(need)));

    await oldAsk("Should the shop open early?");
    assert.deepEqual((await findAsk()).open, { path: "", area: "approvals" });
  } finally { await sample.stop(); }
});

test("a clear morning, and an OS that has not made a review yet", async () => {
  const clear = await phone(demoWith([]));
  try {
    const page = await clear.page("review");
    assert.match(page.sub!, / · all clear$/);
    assert.deepEqual(page.blocks[0], { kind: "text", text: "Nothing wants a look this morning.", look: "body" });
    assert.deepEqual((await clear.areas()).find((area) => area.id === "review")!.fact, "All clear");
  } finally { await clear.stop(); }
  const none = await phone(demoWith(null));
  try {
    const page = await none.page("review");
    assert.deepEqual([page.blocks, page.empty], [[], "No review has been made yet. The first one is made at 11:59 PM."]);
    const row = (await none.areas()).find((area) => area.id === "review")!;
    assert.deepEqual([row.page, row.fact, row.count], [true, undefined, undefined]);
  } finally { await none.stop(); }
});
