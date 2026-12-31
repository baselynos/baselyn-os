// The Approvals phone page against a throwaway OS: a stand-in for the approvals plugin with a made-up store, and a
// made-up crew's asks (test/phone-pages/approvals.ts). See the same pages with: node scripts/phone-page.ts approvals
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, demoWith, FAKE_KEY, IDS } from "./phone-pages/approvals.ts";

let os: Phone;
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
// no id, raw status or time code is ever shown (ids travel only in `id` and `open`, which a person does not see)
const shown = (page: unknown) => wordsOf(JSON.parse(JSON.stringify(page, (key, value) => key === "id" || key === "open" || key === "ref" ? undefined : value)));
const plain = (words: string[]) => { for (const line of words) assert.doesNotMatch(line, /\d{4}-\d\d-\d\dT|OA-[A-F0-9]{6}|ASK-[0-9A-F]{8}|consumed_|\bpending\b|cancelled|orphaned|imessage|undefined/i, line); };
const fieldsOf = (page: Awaited<ReturnType<Phone["page"]>>) => Object.fromEntries(blocksOf(page, "fields")[0].items.map((item) => [item.label, item.value]));

before(async () => {
  os = await phone(demo);
  // the OS learns within a moment which waiting requests still have their agent (one of the three has gone)
  for (let i = 0; i < 100 && blocksOf(await os.page("approvals"), "section")[0]?.count !== "3"; i++) await new Promise((done) => setTimeout(done, 100));
});
after(async () => { await os?.stop(); });

test("the OS tab row counts what waits", async () => {
  const row = (await os.areas()).find((area) => area.id === "approvals")!;
  assert.deepEqual([row.page, row.fact, row.count, row.alert, row.group], [true, "3 waiting", 3, true, "Crew"]);
});

test("the list: what waits (soonest to run out first), then what was answered and how it went", async () => {
  const page = await os.page("approvals");
  assert.deepEqual([page.title, page.sub, page.search, page.every, page.next], ["Approvals", "3 waiting", { hint: "Find a request" }, 30, null]);
  assert.deepEqual(blocksOf(page, "section"), [{ kind: "section", label: "Waiting on You", count: "3", alert: true }, { kind: "section", label: "Answered Lately", count: "8" }]);
  const rows = blocksOf(page, "row");
  const today = await os.call("today.get", { v: 2 });
  assert.ok(today.ok);
  const need = (title: string) => ({ need: today.r.needs.find((item) => item.title === title)!.id });
  assert.deepEqual(rows.slice(0, 3).map((row) => [row.title, row.lead, row.value, row.open]), [
    ["Upload the Lantern flyer proofs", { face: "default" }, undefined, need("Upload the Lantern flyer proofs")],
    ["Restart the Harbor Street Bakery order sync", { face: "default" }, undefined, need("Restart the Harbor Street Bakery order sync")],
    ["Which flyer size goes to print?", { face: "tomas" }, undefined, need("Which flyer size goes to print?")]]);
  assert.match(rows[0].sub!, /^Juno · asked 6 min ago · runs out \d+:\d\d [AP]M$/);
  assert.equal(rows[2].sub, "Tomas · asked 15 min ago");
  assert.deepEqual(blocksOf(page, "text"), []);
  assert.deepEqual(rows.slice(3).map((row) => [row.title, row.value, row.tone, row.sub!.replace(/ · [^·]+ \d+:\d\d [AP]M/, "")]), [
    ["Clear the Millbrook scratch folder", "Not needed", "quiet", "Juno"],
    ["Install the label printer driver", "Allowed", undefined, "Juno · on Discord"],
    ["Go on the Millbrook invoice run?", "Go", undefined, "Priya"],
    ["Send the Friday order to the supplier", "Declined", undefined, "Juno · on your OS"],
    ["What do I call the new sign-up sheet?", "Answered", undefined, "Tomas"],
    ["Rotate the backup drive", "Ran out", "quiet", "Juno"],
    ["Rebuild the photo index", "Closed", "quiet", "Juno"],
    ["Go on the old menu clean-up?", "Closed", "quiet", "Priya"]]);
  assert.equal(blocksOf(page, "buttons").length + (page.actions?.length ?? 0) + rows.filter((row) => row.actions).length, 0, "no yes or no here: answering stays in Today");
  plain(shown(page));
});

test("the search box", async () => {
  const found = await os.page("approvals", { q: "MILLBROOK" });
  assert.deepEqual(blocksOf(found, "row").map((row) => row.title), ["Clear the Millbrook scratch folder", "Go on the Millbrook invoice run?"]);
  assert.deepEqual(blocksOf(found, "section").map((block) => [block.label, block.count]), [["Answered Lately", "2"]]);
  assert.deepEqual(blocksOf(await os.page("approvals", { q: "declined" }), "row").map((row) => row.title), ["Send the Friday order to the supplier"]);
  const none = await os.page("approvals", { q: "no such thing" });
  assert.deepEqual([none.blocks.length, none.empty], [0, "No request matches that."]);
});

test("a waiting request opened: its facts and one quiet line, and never what it wants to run", async () => {
  const page = await os.page("approvals", { path: "ok/" + IDS.bakery });
  assert.equal(page.title, "Restart the Harbor Street Bakery order sync");
  assert.match(page.sub!, /^Juno asks · runs out \d+:\d\d [AP]M$/);
  assert.equal(page.every, 15);
  const facts = fieldsOf(page);
  assert.deepEqual(Object.keys(facts), ["Who asks", "Asked", "Runs out", "Also sent to"]);
  assert.deepEqual([facts["Who asks"], facts["Also sent to"]], ["Juno", "Discord"]);
  assert.match(facts["Runs out"], /^Today \d+:\d\d [AP]M$/);
  assert.deepEqual(page.blocks.at(-1), { kind: "row", title: "Answer in Today", open: { need: "approval:" + IDS.bakery } });
  assert.equal(blocksOf(page, "buttons").length + (page.actions?.length ?? 0), 0);
  // the command, why it stopped to ask and what the agent sent with it are Today's to show (under its own rule), never this page's
  assert.equal(blocksOf(page, "markdown").length + blocksOf(page, "file").length, 0);
  assert.doesNotMatch(JSON.stringify(page), /systemctl|bakery-sync|price list loaded|stops for a few seconds/);
  plain(shown(page));
});

test("a command that carried a key: nothing of it, waiting or not", async () => {
  const page = await os.page("approvals", { path: "ok/" + IDS.key });
  assert.equal(fieldsOf(page)["Also sent to"], "Discord and a text to you");
  assert.deepEqual(blocksOf(page, "row").map((block) => block.open), [{ need: "approval:" + IDS.key }]);
  assert.equal(blocksOf(page, "markdown").length + blocksOf(page, "file").length, 0);
  assert.ok(!JSON.stringify([page, await os.page("approvals")]).includes(FAKE_KEY));
  assert.ok(!shown(page).join("\n").includes("curl"));
});

test("answered ones opened: how each went, in words, and nothing of what was asked to run", async () => {
  const allowed = await os.page("approvals", { path: "ok/" + IDS.allowed });
  assert.deepEqual([allowed.sub, allowed.every], ["Juno · Allowed", undefined]);
  const facts = fieldsOf(allowed);
  assert.equal(facts["How it went"], "Allowed");
  assert.match(facts.Answered, /^(?:Today|Yesterday) \d+:\d\d [AP]M · on Discord$/);
  assert.match(facts["Juno picked it up"], /^(?:Today|Yesterday) \d+:\d\d [AP]M$/);
  const settled = "What it wanted to run is in Approvals on your OS.";
  assert.deepEqual(blocksOf(allowed, "text").map((block) => block.text), [settled]);
  assert.equal(blocksOf(allowed, "markdown").length + blocksOf(allowed, "file").length, 0);
  assert.deepEqual(blocksOf(await os.page("approvals", { path: "ok/" + IDS.ranOut }), "text").map((block) => block.text), ["Nobody answered in time, so Juno was told no.", settled]);
  assert.deepEqual(blocksOf(await os.page("approvals", { path: "ok/" + IDS.left }), "text").map((block) => block.text), ["Juno stopped waiting for this one, so there is nothing to answer.", settled]);
  assert.deepEqual(blocksOf(await os.page("approvals", { path: "ok/" + IDS.closed }), "text").map((block) => block.text), ["Juno closed this request without an answer.", settled]);
  plain(shown(allowed));
});

test("asks opened: what kind it is and how it went; what it said and what was answered stay on the OS", async () => {
  const question = await os.page("approvals", { path: "ask/ASK-0000000A" });
  assert.deepEqual([question.title, question.sub, question.every], ["Which flyer size goes to print?", "Tomas asks", 15]);
  assert.equal(fieldsOf(question)["What it is"], "A question");
  assert.deepEqual(blocksOf(question, "row").map((row) => [row.title, row.open]), [
    ["Where it asked on Discord", { url: "https://discord.com/channels/111/222/333" }],
    ["Answer in Today", { need: "ask:ASK-0000000A" }],
  ]);
  const go = await os.page("approvals", { path: "ask/ASK-0000000B" });
  assert.deepEqual([fieldsOf(go)["What it is"], fieldsOf(go)["How it went"]], ["It wants your go on a step", "Go"]);
  assert.deepEqual(blocksOf(go, "text").map((block) => block.text), ["What it asked and what you answered are in Approvals on your OS."]);
  assert.equal(blocksOf(go, "file").length, 0);
  const typed = await os.page("approvals", { path: "ask/ASK-0000000C" });
  assert.deepEqual(Object.keys(fieldsOf(typed)), ["Who asks", "What it is", "Asked", "How it went", "Answered"]);
  assert.doesNotMatch(JSON.stringify(typed), /Harbor Street tasting night/, "a typed answer is never sent back to a phone");
  const closed = await os.page("approvals", { path: "ask/ASK-0000000D" });
  assert.equal(fieldsOf(closed)["How it went"], "Closed");
  assert.doesNotMatch(JSON.stringify(closed), /settled on Discord/, "the agent's closing note stays on the OS");
  plain(shown([question, go]));
});

test("pages that are not there, a button the page never had, and the area switched off", async () => {
  await refused(os.page("approvals", { path: "nowhere" }), "not-found");
  await refused(os.page("approvals", { path: "ok/OA-FFFFFFFFFFFFFFFFFFFFFFFF" }), "not-found", /no longer kept/);
  await refused(os.page("approvals", { path: "ok/..%2F..%2Frouting.sqlite3" }), "not-found");
  await refused(os.page("approvals", { path: "ask/ASK-FFFFFFFF" }), "not-found", /no longer kept/);
  await refused(os.page("approvals", { path: "ask/' or 1=1 --" }), "not-found");
  for (const id of ["once", "deny", "yes", "allow", "go"]) await refused(os.page("approvals", { path: "ok/" + IDS.bakery, act: { id, row: IDS.bakery } }), "failed", /out of date/);
  await os.feature("approvals", false);
  try {
    await refused(os.page("approvals"), "off", /Approvals is turned off on your OS/);
    await refused(os.page("approvals", { path: "ok/" + IDS.bakery }), "off");
    assert.equal((await os.areas()).some((area) => area.id === "approvals"), false);
  } finally { await os.feature("approvals", true); }
  // Approvals belongs to Crew: with Crew switched off it goes too
  await os.feature("crew", false);
  try { await refused(os.page("approvals"), "off"); } finally { await os.feature("crew", true); }
  assert.equal((await os.page("approvals")).title, "Approvals");
});

test("a long list comes in parts", async () => {
  const many = await phone(demoWith({ many: true }));
  try {
    const first = await many.page("approvals");
    assert.equal(first.next, "60");
    const answered = blocksOf(first, "section").at(-1)!;
    assert.equal(answered.label, "Answered Lately");
    const rest = await many.page("approvals", { cursor: first.next! });
    assert.deepEqual([rest.next, blocksOf(rest, "section").length, rest.blocks.length], [null, 0, Number(answered.count) - 60]);
    assert.ok(rest.blocks.length > 0 && rest.blocks.every((block) => block.kind === "row"));
  } finally { await many.stop(); }
});

test("nothing asked yet: one calm line; approvals off for the agent: the page says so", async () => {
  const none = await phone(demoWith({ none: true }));
  try {
    const page = await none.page("approvals");
    assert.deepEqual([page.blocks, page.empty, page.sub], [[], "Nothing is waiting, and nothing has been asked yet.", "Nothing waiting"]);
    const row = (await none.areas()).find((area) => area.id === "approvals")!;
    assert.deepEqual([row.fact, row.count, row.alert], ["Nothing waiting", undefined, false]);
  } finally { await none.stop(); }
  const off = await phone(demoWith({ off: true }));
  try {
    assert.deepEqual((await off.page("approvals")).blocks, [{ kind: "text", text: "Approvals are off for Juno, so Juno never stops to ask you first. Any other agent that stops to ask shows up here.", look: "quiet" }]);
  } finally { await off.stop(); }
});

test("legacy approval history keeps a command out of the title and search", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { join } = await import("node:path");
  const store = new DatabaseSync(join(os.box.dir, "hermes", "owner_action_center_v2", "routing.sqlite3"));
  try {
    store.prepare("update routing_requests set primary_text = ?, details = ? where id = ?")
      .run("echo sample-legacy-command", "", IDS.closed);
  } finally { store.close(); }
  const path = "ok/" + IDS.closed;
  const history = await os.page("approvals");
  assert.equal(blocksOf(history, "row").find((row) => row.id === path)?.title, "Run a command");
  assert.equal((await os.page("approvals", { path })).title, "Run a command");
  assert.equal(blocksOf(await os.page("approvals", { q: "sample-legacy-command" }), "row").length, 0);
});
