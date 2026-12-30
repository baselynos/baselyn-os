// The Web phone page (the sites directory) against a throwaway OS with a made-up shop's sites (test/phone-pages/web.ts).
// Every address is this computer's own, so nothing outside is asked. See the pages with: node scripts/phone-page.ts web
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, demoWith } from "./phone-pages/web.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const plain = (words: string[]) => { for (const line of words) assert.doesNotMatch(line, /ECONNREFUSED|ENOTFOUND|timed out|\bcode\b|undefined|\bnull\b|\d{4}-\d\d-\d\dT/i, line); };
const fieldsOf = (page: Awaited<ReturnType<Phone["page"]>>) => Object.fromEntries(blocksOf(page, "fields")[0].items.map((item) => [item.label, item.value]));

test("the OS tab row counts the sites without checking any", async () => {
  const row = (await os.areas()).find((area) => area.id === "web")!;
  assert.deepEqual([row.group, row.page, row.fact, row.count, row.alert], ["More", true, "5 sites", undefined, false]);
});

test("before this OS has checked its sites, the page shows them without a word on whether they answer", async () => {
  const page = await os.page("web");
  assert.equal(page.sub, "5 sites");
  assert.deepEqual(blocksOf(page, "row").map((row) => [row.title, row.lead, row.value]), [["Sample OS", { dot: "quiet" }, undefined], ["Order board", { dot: "quiet" }, undefined],
    ["Old price page", { dot: "quiet" }, "Retired"], ["Label printer", { dot: "quiet" }, undefined], ["Harbor Street Bakery", { dot: "quiet" }, undefined]]);
  assert.equal(fieldsOf(await os.page("web", { path: "site/shop/Sample%20OS" }))["Last check"], "Not checked yet");
});

test("the directory: each machine's sites, what each is, and whether it answered the OS's last check", async () => {
  // the OS's own Web screen is what checks the sites; a phone only shows what that found
  assert.equal((await os.owner.get("/os/api/services")).status, 200);
  const page = await os.page("web");
  assert.equal(page.title, "Web");
  assert.match(page.sub!, /^5 sites · 3 not answering · checked (just now|\d+ min ago)$/);
  assert.deepEqual([page.search, page.next, page.every], [{ hint: "Find a site" }, null, undefined]);
  assert.deepEqual(blocksOf(page, "section"), [{ kind: "section", label: "Shop computer", count: "4" }, { kind: "section", label: "Public", count: "1" }]);
  assert.deepEqual(blocksOf(page, "row").map((row) => [row.title, row.sub, row.lead, row.value, row.tone, row.open]), [
    ["Sample OS", "This command center", { dot: "good" }, undefined, undefined, { path: "site/shop/Sample%20OS" }],
    ["Order board", "Today's orders on the kitchen screen · Home network only", { dot: "alert" }, "Not answering", "alert", { path: "site/shop/Order%20board" }],
    ["Old price page", "The price list before the new menu", { dot: "quiet" }, "Retired", "quiet", { path: "site/shop/Old%20price%20page" }],
    ["Label printer", "The label printer's own page · Home network only", { dot: "alert" }, "Not answering", "alert", { path: "site/shop/Label%20printer" }],
    ["Harbor Street Bakery", "The public website", { dot: "alert" }, "Not answering", "alert", { path: "site/public/Harbor%20Street%20Bakery" }]]);
  assert.equal(blocksOf(page, "buttons").length + (page.actions?.length ?? 0), 0);
  plain(wordsOf(page));
});

test("one site opened: where it runs, and a link only to a secure site", async () => {
  const page = await os.page("web", { path: "site/shop/Sample%20OS" });
  assert.deepEqual([page.title, page.sub], ["Sample OS", "Shop computer"]);
  assert.deepEqual(blocksOf(page, "text").map((block) => block.text), ["This command center"]);
  assert.deepEqual(fieldsOf(page), { "Runs on": "Shop computer · Back office", "Last check": "Answered · just now", "Good to know": "Sign in with your own account." });
  assert.deepEqual(blocksOf(page, "row"), [{ kind: "row", title: "Open it", open: { url: "https://os.localhost:9" } }]);
  const board = await os.page("web", { path: "site/shop/Order%20board" });
  assert.equal(fieldsOf(board)["Last check"], "Did not answer · just now");
  assert.doesNotMatch(wordsOf(board).join("\n"), /127\.0\.0\.1|https?:/);
  assert.equal(blocksOf(board, "row").length, 0, "an http address is never a link on the phone");
  assert.deepEqual(blocksOf(board, "text").at(-1), { kind: "text", look: "quiet", text: "This site is on your local network. Open it from Web on your OS." });
  const old = await os.page("web", { path: "site/shop/Old%20price%20page" });
  assert.equal(fieldsOf(old)["Last check"], "Retired");
  assert.deepEqual(blocksOf(old, "row").map((row) => [row.title, row.sub, row.open]), [["Open it on your home network", "Connect to your home network first.", { url: "https://prices.localhost:9" }]]);
  assert.equal(fieldsOf(await os.page("web", { path: "site/shop/Label%20printer" }))["Added by"], "Tomas");
  plain(wordsOf([page, board, old]));
});

test("an address with a sign-in, a query or a key in it: the phone gets the site's name with no address or link", async () => {
  const key = "MADEUPkey1234567890abcdefXYZ";
  const risky = await phone({ ...demo, seed(box) {
    demo.seed!(box);
    writeFileSync(join(box.dir, "sites.json"), JSON.stringify({ groups: [{ id: "shop", name: "Shop computer", services: [
      { name: "Camera", desc: "The back door camera https://alex:hunter2pass@camera.localhost:9/live", url: "https://alex:hunter2pass@camera.localhost:9/live" },
      { name: "Order feed", desc: "Orders as a feed", public: `https://feed.localhost:9/orders?token=${key}` },
      { name: "Hook", desc: "The print hook", public: `https://hooks.localhost:9/run/${key}`, alt: "https://hooks.localhost:9/run#frag" },
      { name: "Plain one", desc: "The plain site", public: "https://plain.localhost:9/menu", url: `http://nadia:hunter2pass@127.0.0.1:9/admin?session=${key}` },
    ] }] }));
  } });
  try {
    const list = await risky.page("web"), pages = await Promise.all(["Camera", "Order feed", "Hook", "Plain one"].map((name) => risky.page("web", { path: `site/shop/${encodeURIComponent(name)}` })));
    const all = JSON.stringify([list, pages, await risky.areas()]);
    assert.doesNotMatch(all, /hunter2pass|alex:|nadia:|token=|session=|\?|#frag/);
    assert.ok(!all.includes(key));
    assert.deepEqual(pages.map((page) => [fieldsOf(page)["On the internet"], fieldsOf(page)["On your home network"]]),
      Array.from({ length: 4 }, () => [undefined, undefined]));
    assert.deepEqual(pages.map((page) => blocksOf(page, "row").map((row) => row.open)), [[], [], [], [{ url: "https://plain.localhost:9/menu" }]], "only the plain https address is a link");
    for (const q of ["hunter2pass", key, "token", "session", "alex"]) assert.deepEqual(blocksOf(await risky.page("web", { q }), "row"), [], q);
  } finally { await risky.stop(); }
});

test("the search box, pages that are not there, a button it never had, and the area switched off", async () => {
  const found = await os.page("web", { q: "ORDER" });
  assert.deepEqual([blocksOf(found, "row").map((row) => row.title), blocksOf(found, "section")], [["Order board"], [{ kind: "section", label: "Shop computer", count: "1" }]]);
  assert.deepEqual(blocksOf(await os.page("web", { q: "public" }), "row").map((row) => row.title), ["Harbor Street Bakery"], "the machine's name counts, and what a site is");
  assert.deepEqual(blocksOf(await os.page("web", { q: "retired" }), "row").map((row) => row.title), ["Old price page"]);
  const none = await os.page("web", { q: "no such site" });
  assert.deepEqual([none.blocks, none.empty], [[], "No site matches that."]);
  await refused(os.page("web", { path: "nowhere" }), "not-found");
  await refused(os.page("web", { path: "site/shop" }), "not-found");
  await refused(os.page("web", { path: "site/shop/No%20such%20site" }), "not-found", /no longer listed/);
  await refused(os.page("web", { path: "site/nowhere/Sample%20OS" }), "not-found", /no longer listed/);
  await refused(os.page("web", { path: "site/shop/Sample%20OS", act: { id: "open", row: "shop/Sample OS" } }), "failed", /out of date/);
  await os.feature("web", false);
  try {
    await refused(os.page("web"), "off", /Web is turned off on your OS/);
    assert.equal((await os.areas()).some((area) => area.id === "web"), false);
  } finally { await os.feature("web", true); }
  assert.equal((await os.page("web")).title, "Web");
});

test("a long directory comes in parts, each machine's heading above its first site; an OS with no directory says so", async () => {
  const many = await phone(demoWith(70));
  try {
    const first = await many.page("web");
    assert.equal(first.sub, "75 sites");
    assert.equal(first.next, "60");
    assert.deepEqual(blocksOf(first, "section").map((block) => [block.label, block.count]), [["Shop computer", "4"], ["Public", "71"]]);
    assert.equal(blocksOf(first, "row").length, 60);
    const rest = await many.page("web", { cursor: first.next! });
    assert.deepEqual([rest.next, rest.blocks.length, blocksOf(rest, "section").length, rest.search], [null, 15, 0, undefined]);
    assert.equal(rest.blocks.at(-1)!.kind === "row" && rest.blocks.at(-1)!.title, "Sample site 70");
  } finally { await many.stop(); }
  const none = await phone(demoWith(-1));
  try {
    const page = await none.page("web");
    assert.deepEqual([page.blocks, page.empty], [[], "No sites are listed on this OS yet."]);
    assert.equal((await none.areas()).find((area) => area.id === "web")!.fact, undefined);
  } finally { await none.stop(); }
});
