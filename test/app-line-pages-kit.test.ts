// The phone-page kit by itself (server/app-line/pages): the list of places, the words helpers, the checks on what a
// phone sends and on what goes back, and makePages with made-up pages and a stand-in file store. No server is started.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { FEATURE_REGISTRY } from "../src/lib/instance-defs.ts";
import { checkInput, doc, fields, file, grouped, mapStrings, MAX_BYTES, pictures, row, seal, slice, to } from "../server/app-line/pages/doc.ts";
import { isPlace, mayHavePage, NEVER, NOT_PLACES, PLACES, placeDefs, shelfOf, SHELVES } from "../server/app-line/pages/places.ts";
import { kept, pacer, reading, turn } from "../server/app-line/pages/slow.ts";
import { count, cut, makeWords, money, size } from "../server/app-line/pages/words.ts";
import type { PageBlock, PageDoc } from "../server/app-line/protocol/messages.ts";
import { ADDON_FEATURES, configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox(), dir = box.dir;
configure(box, (cfg) => {
  cfg.instance = { product: "Sample OS", owner: "Alex" };
  cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }] };
  cfg.features = { appLine: true, callDesk: true };
  cfg.callDesk = { url: "http://127.0.0.1:9" };
  cfg.jot = { timezone: "America/Los_Angeles" };
});
useSandbox(box);
after(() => rmSync(dir, { recursive: true, force: true }));

const refuses = (run: () => unknown, kind: string, say?: RegExp) => assert.throws(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const rejects = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));

test("every core switch is decided: a place, not a place, or never listed", () => {
  for (const feature of FEATURE_REGISTRY) {
    if (ADDON_FEATURES.has(feature.id)) continue; // an add-on's switch is a place when the add-on gives it a view
    const lists = [PLACES.includes(feature.id), Object.hasOwn(NOT_PLACES, feature.id), NEVER.includes(feature.id)].filter(Boolean).length;
    assert.equal(lists, 1, `"${feature.id}" must be in exactly one of PLACES, NOT_PLACES and NEVER in server/app-line/pages/places.ts`);
  }
  for (const id of [...PLACES, ...Object.keys(NOT_PLACES), ...NEVER]) assert.ok(FEATURE_REGISTRY.some((feature) => feature.id === id), `"${id}" is not a switch`);
  for (const id of ["vault", "terminal", "spotify", "demo", "notifications", "spaces", "appLine", "appLinks", "crewSearch", "googleImages", "sendModes"]) assert.equal(isPlace(id), false, id);
  assert.equal(isPlace("finance"), true);
  assert.equal(mayHavePage("finance"), false);
  assert.deepEqual([...new Set(placeDefs().map(shelfOf))], [...SHELVES], "every heading has something under it, in the sidebar's order");
});

test("times and counts are written out in the OS's own time zone", () => {
  const now = Date.parse("2026-11-27T20:00:00Z"); // Friday noon in Los Angeles
  const say = makeWords("America/Los_Angeles", () => now);
  assert.equal(say.when("2026-11-27T23:00:00Z"), "Today 3:00 PM");
  assert.equal(say.when("2026-11-28T17:00:00Z"), "Tomorrow 9:00 AM");
  assert.equal(say.when("2026-11-28T07:30:00Z"), "Today 11:30 PM"); // still Friday there
  assert.equal(say.when("2026-11-30T23:00:00Z"), "Mon 3:00 PM");
  assert.equal(say.when("2026-12-14T23:00:00Z"), "Mon Dec 14 3:00 PM");
  assert.equal(say.when("2026-11-26T16:02:00Z"), "Yesterday 8:02 AM");
  assert.equal(say.when("2027-01-04T23:00:00Z"), "Mon Jan 4 2027 3:00 PM");
  assert.equal(say.when(null), "");
  assert.equal(say.when("not a time"), "");
  assert.equal(say.day("2026-11-30"), "Mon");
  assert.equal(say.day("2026-12-07"), "Mon Dec 7");
  assert.equal(say.dayHeading("2026-11-27"), "Today · Fri Nov 27");
  assert.equal(say.dayHeading("2026-12-01"), "Tue Dec 1");
  assert.equal(say.ago(now - 5 * 60_000), "5 min ago");
  assert.equal(say.ago(now - 3 * 3_600_000), "3 hr ago");
  assert.equal(say.ago(now - 30_000), "just now");
  assert.equal(say.today(), "2026-11-27");
  assert.equal(makeWords("Asia/Tokyo", () => now).when("2026-11-27T23:00:00Z"), "Today 8:00 AM");
  assert.deepEqual([count(0, "job"), count(1, "job"), count(1200, "job"), count(2, "needs a look", "need a look")], ["No jobs", "1 job", "1,200 jobs", "2 need a look"]);
  assert.equal(cut("Order the menu boards for Harbor Street Bakery", 20), "Order the menu…");
  assert.deepEqual([size(900), size(820 * 1024), size(1.4 * 1024 * 1024)], ["900 bytes", "820 KB", "1.4 MB"]);
  // when something last changed: how long ago while that says something, then only the day
  assert.deepEqual([say.lately(now - 3 * 3_600_000), say.lately(now - 30 * 3_600_000), say.lately("2026-11-02T20:00:00Z"), say.lately(null)], ["3 hr ago", "Yesterday", "Mon Nov 2", ""]);
  assert.deepEqual([money(0.9), money(6), money(9.999), money(51.2), money(1234.5), money(0), money(NaN)], ["$0.90", "$6.00", "$10", "$51", "$1,235", "$0.00", ""]);
});

test("the Call Desk fact starts even with all shared read slots occupied", async (t) => {
  const response = Promise.withResolvers<Response>();
  const fetchMock = t.mock.method(globalThis, "fetch", () => response.promise);
  const release = Promise.withResolvers<void>();
  const priorKey = process.env.BWOS_CALL_DESK_KEY;
  process.env.BWOS_CALL_DESK_KEY = "sample-bridge-" + "k".repeat(24);
  const { default: callDesk } = await import("../server/app-line/pages/call-desk.ts");
  const reads = Array.from({ length: 4 }, (_, i) => reading(`device-${i}`, undefined, () => release.promise));
  try {
    assert.deepEqual(callDesk.fact?.(), {});
    assert.deepEqual(callDesk.fact?.(), {});
    assert.equal(fetchMock.mock.callCount(), 1);
    response.resolve(Response.json({ fact: "3 to call", count: 3 }));
    await turn();
    assert.deepEqual(callDesk.fact?.(), { fact: "3 to call", count: 3 });
    assert.equal(fetchMock.mock.callCount(), 1);
  } finally {
    response.resolve(Response.json({}));
    release.resolve();
    await Promise.all(reads);
    if (priorKey === undefined) delete process.env.BWOS_CALL_DESK_KEY;
    else process.env.BWOS_CALL_DESK_KEY = priorKey;
  }
});

test("a slow reading is made once, in the background, and kept; a long loop gives the thread back", async () => {
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
  let reads = 0, wait = 60, broken = false;
  const slowly = kept(async () => { const n = ++reads; await sleep(wait); if (broken) throw new Error("the share is away"); return `reading ${n}`; }, 150);
  assert.equal(slowly.last(), null, "an area's row never waits: nothing yet");
  assert.equal(await slowly.now(10), null, "a page waits only so long for the first reading (then it says it is still loading)");
  assert.deepEqual([await slowly.now(), await slowly.now(), reads], ["reading 1", "reading 1", 1], "everyone who asks shares the one reading");
  assert.equal(slowly.last(), "reading 1");
  await sleep(170);
  wait = 300;
  assert.equal(await slowly.now(1500, 20), "reading 1", "an old reading is shown while the next one is made");
  assert.equal(await slowly.now(1500, 1000), "reading 2", "…and the new one once it is there");
  assert.equal(slowly.last(50), "reading 2");
  slowly.stale();
  assert.equal(slowly.last(50), null, "too old to trust for a row");
  wait = 5; broken = true;
  assert.equal(await slowly.now(), "reading 2", "a reading that fails keeps the last good one");
  const never = kept(async () => { throw new Error("the share is away"); }, 100);
  await assert.rejects(never.now(), /the share is away/, "with no reading at all, a failure is a failure, not \"still loading\"");

  // a loop that would hold the thread for 60 ms gives it back every few ms
  let beats = 0;
  const beat = setInterval(() => { beats++; }, 1), breathe = pacer(5), until = performance.now() + 60;
  while (performance.now() < until) { await breathe(); for (let i = 0; i < 2000; i++) Math.sqrt(i); }
  clearInterval(beat);
  assert.ok(beats >= 5, `other work ran ${beats} times while the loop went on`);
  const before = performance.now();
  await turn();
  assert.ok(performance.now() - before < 50);
});

test("a long list in groups: each group's heading above its first row, in whichever part that falls", () => {
  const all = [...Array.from({ length: 3 }, (_, i) => ({ name: `Client ${i + 1}`, kind: "Clients" })), ...Array.from({ length: 4 }, (_, i) => ({ name: `Own ${i + 1}`, kind: "Yours" }))];
  const draw = (cursor: string | null) => grouped(all, cursor, (item) => ({ key: item.kind, label: item.kind }), (item) => row(item.name), 2);
  const words = (blocks: PageBlock[]) => blocks.map((block) => block.kind === "section" ? `# ${block.label} ${block.count}` : block.kind === "row" ? block.title : "?");
  const first = draw(null), second = draw(first.next), third = draw(second.next), last = draw(third.next);
  assert.deepEqual([words(first.blocks), first.next], [["# Clients 3", "Client 1", "Client 2"], "2"]);
  assert.deepEqual([words(second.blocks), second.next], [["Client 3", "# Yours 4", "Own 1"], "4"], "a part that continues a group carries no heading for it");
  assert.deepEqual([words(third.blocks), third.next], [["Own 2", "Own 3"], "6"]);
  assert.deepEqual([words(last.blocks), last.next], [["Own 4"], null]);
  assert.deepEqual(grouped([], null, () => ({ key: "", label: "" }), () => row("never")), { blocks: [], next: null });
  refuses(() => draw("not a place"), "failed", /out of date/);
});

test("what a phone sends is checked before a page sees it", () => {
  assert.deepEqual(checkInput({ area: "schedules" }), { area: "schedules", path: "", q: "", cursor: null, act: null, can: [] });
  assert.deepEqual(checkInput({ area: "jot", path: "open/a%20b", q: "  flyer ", cursor: "60", act: { id: "done", row: "t1", text: "ok\nthen" } }),
    { area: "jot", path: "open/a%20b", q: "flyer", cursor: "60", act: { id: "done", row: "t1", text: "ok\nthen" }, can: [] });
  for (const bad of [null, [], "schedules", {}, { area: 7 }, { area: "" }, { area: "a".repeat(61) }, { area: "jot", path: 5 }, { area: "jot", path: "x".repeat(301) },
    { area: "jot", path: "a\0b" }, { area: "jot", q: "x".repeat(201) }, { area: "jot", q: [] }, { area: "jot", cursor: "" }, { area: "jot", cursor: "9".repeat(201) },
    { area: "jot", act: "done" }, { area: "jot", act: [] }, { area: "jot", act: {} }, { area: "jot", act: { id: "" } }, { area: "jot", act: { id: "x".repeat(201) } },
    { area: "jot", act: { id: "done", row: "" } }, { area: "jot", act: { id: "done", row: "x".repeat(201) } }, { area: "jot", act: { id: "done", row: 4 } },
    { area: "jot", act: { id: "done", text: "x".repeat(20_001) } }, { area: "jot", act: { id: "done", text: 9 } }, { area: "jot", act: { id: "done", text: "a\0" } }])
    refuses(() => checkInput(bad), "failed");
  assert.equal(checkInput({ area: "jot", path: "x".repeat(300), q: "x".repeat(200), act: { id: "i".repeat(200), row: "r".repeat(200), text: "t".repeat(20_000) } }).act!.text!.length, 20_000);
});

test("block helpers leave out what is empty, and the last check holds the size, the links and the pace", () => {
  assert.equal(fields({ label: "Where", value: "" }, { label: "When", value: null }), null);
  assert.deepEqual(fields({ label: "Where", value: "Harbor Street" }, { label: "When", value: undefined }), { kind: "fields", items: [{ label: "Where", value: "Harbor Street" }] });
  assert.equal(file(null), null);
  assert.equal(pictures([{ file: null }]), null);
  assert.deepEqual(row("Call Nadia back", { sub: "", value: undefined, actions: [] }), { kind: "row", title: "Call Nadia back" });
  assert.equal(to.url("http://example.com"), undefined);
  assert.deepEqual(to.url("https://example.com/menu"), { url: "https://example.com/menu" });
  assert.deepEqual(doc("Jobs", [null, false, undefined, row("One")], { sub: "1 job" }), { v: 1, title: "Jobs", sub: "1 job", blocks: [{ kind: "row", title: "One" }] });
  assert.deepEqual(slice([1, 2, 3, 4, 5], null, 2), { rows: [1, 2], next: "2" });
  assert.deepEqual(slice([1, 2, 3, 4, 5], "4", 2), { rows: [5], next: null });
  refuses(() => slice([1], "second page"), "failed");
  assert.deepEqual(mapStrings({ a: "x", n: 3, list: [{ b: "y" }, null, true] }, (text) => text.toUpperCase()), { a: "X", n: 3, list: [{ b: "Y" }, null, true] });

  const sealed = JSON.parse(seal(doc("Links", [row("Unsafe", { open: { url: "http://example.com" } }), row("Safe", { open: { url: "https://example.com" } }),
    row("Inside", { open: { path: "job/1" } })], { every: 1 })).toString());
  assert.deepEqual(sealed.blocks.map((block: any) => block.open), [undefined, { url: "https://example.com" }, { path: "job/1" }]);
  assert.equal(sealed.every, 5);
  refuses(() => seal({ v: 2, title: "x", blocks: [] } as unknown as PageDoc), "failed");
  refuses(() => seal({ v: 1, title: "x" } as unknown as PageDoc), "failed");
  const long = (bytes: number) => doc("Long", [row("x".repeat(bytes))]);
  assert.ok(seal(long(MAX_BYTES - 200)).length <= MAX_BYTES);
  refuses(() => seal(long(MAX_BYTES)), "too-big", /too long to send/);
});

test("makePages lists only places that are on, runs only a page's own buttons, and cleans and limits every answer", async () => {
  const features = await import("../server/features.ts");
  const { definePage, doc: page, lookup, makePages, row: line, stamped, text } = await import("../server/app-line/pages/kit.ts");
  const fakeKey = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
  const sent = new Map<string, { owner: string; get: () => Buffer | string }>();
  const files = {
    download: (owner: string, get: () => Buffer | string) => { const id = "t" + (sent.size + 1); sent.set(id, { owner, get }); return id; },
    catalogReference: async () => null,
    pageText: (key: string, title: string, words: string) => ({ ref: "ref-" + key, name: title, kind: "note" as const, size: Buffer.byteLength(words), where: "" }),
    smallReference: (ref: string, owner: string) => ({ ref: `small-of-${ref}-for-${owner}`, name: "Small", kind: "picture" as const, size: 0, where: "" }),
  };
  const tasks = new Map([["t1", "Call Nadia back"], ["t2", "Order the menu boards"]]);
  const pressed: unknown[] = [];
  const jot = definePage({
    area: "jot",
    fact: () => ({ fact: `${tasks.size} open, key ${fakeKey} and a very long tail that goes on and on`, count: tasks.size, alert: true }),
    actions: {
      done(ctx, act) { lookup(tasks.get(act.row ?? "")); tasks.delete(act.row!); pressed.push([ctx.path, act]); return { say: "Done." }; },
      remove(_ctx, act) { lookup(tasks.get(act.row ?? "")); tasks.delete(act.row!); return { say: "Deleted.", back: true }; },
    },
    page: (ctx) => page("Jot", [...[...tasks].map(([id, title]) => line(title, { id, sub: `key ${fakeKey}`, lead: { check: false, act: "done" },
        ...(ctx.path === "bin" ? { actions: [{ id: stamped("remove", title), label: "Delete", confirm: "Delete this for good?" }] } : {}) })),
      ctx.q === "big" ? text("x".repeat(1024 * 1024)) : null, ctx.q === "crash" ? (() => { throw new Error("boom " + fakeKey); })() : null],
      { sub: `${ctx.parts.join(">")}|${ctx.q}|${ctx.cursor}`, every: 2 }),
  });
  const slow = definePage({ area: "usage", fact: () => new Promise(() => {}), page: () => page("AI usage", []) });
  const broken = definePage({ area: "skills", fact: () => { throw new Error("no"); }, page: () => page("Skills", []) });
  const elsewhere = definePage({ area: "school", on: () => true, page: () => page("School", []) });
  const money = definePage({ area: "finance", page: () => page("Finance", [text("42")]) });
  const secret = definePage({ area: "vault", page: () => page("Vault", []) });
  const twice = definePage({ area: "jot", page: () => page("Other Jot", []) });
  const warn = console.warn, warnings: string[] = [];
  console.warn = (line: string) => { warnings.push(line); };
  after(() => { console.warn = warn; });
  const pages = makePages([jot, slow, broken, elsewhere, money, secret, twice], files, (place) => place.id === "crew" ? "Talks" : place.label);
  assert.equal(warnings.length, 3, "finance, vault and a second jot page are left out, and said so");
  const signal = new AbortController().signal;
  const open = async (request: unknown, device = "phone-1") => {
    const { transfer } = await pages.open(request, device, signal);
    return { transfer, page: JSON.parse(String(sent.get(transfer)!.get())) as PageDoc };
  };

  // os.areas
  const started = Date.now(), listed = await pages.areas();
  assert.ok(Date.now() - started < 4000, "a fact that never answers does not hold the list up");
  assert.equal(listed.pages, 1);
  const byId = new Map(listed.areas.map((area) => [area.id, area]));
  for (const hidden of ["vault", "terminal", "spotify", "demo", "notifications", "appLine", "crewSearch", "sendModes"]) assert.equal(byId.has(hidden), false, hidden);
  for (const area of listed.areas) assert.deepEqual(Object.keys(area).filter((key) => !["fact", "count", "page", "icon"].includes(key)).sort(), ["alert", "group", "id", "locked", "name", "note", "open", "screen"]);
  assert.deepEqual({ ...byId.get("jot") }, { id: "jot", name: "Jot", note: byId.get("jot")!.note, alert: true, locked: false, open: "page", screen: null, group: "Notes", page: true, icon: "notebook-pen",
    fact: "2 open, key [redacted] and a very long…", count: 2 });
  assert.equal(byId.get("crew")!.name, "Talks");
  assert.deepEqual([byId.get("usage")!.page, byId.get("usage")!.fact, byId.get("skills")!.fact, byId.get("skills")!.alert], [true, undefined, undefined, false]);
  assert.equal(byId.get("finance")!.page, undefined);
  assert.equal(byId.get("school")!.page, true, "a page's own `on` lists an area whose switch is off");
  assert.equal(byId.has("pages"), false, "a place whose switch is off is not listed");
  assert.deepEqual(pages.ids(), listed.areas.map((area) => area.id));
  const groups = listed.areas.map((area) => area.group);
  assert.deepEqual(groups, [...groups].sort((a, b) => SHELVES.indexOf(a as any) - SHELVES.indexOf(b as any)));

  // os.page: the area
  await rejects(pages.open({ area: "nowhere" }, "phone-1", signal), "not-found", /isn't on your OS/);
  await rejects(pages.open({ area: "vault" }, "phone-1", signal), "not-found");
  await rejects(pages.open({ area: "spotify" }, "phone-1", signal), "not-found");
  await rejects(pages.open({ area: "pages" }, "phone-1", signal), "off", /Pages is turned off/);
  await rejects(pages.open({ area: "finance" }, "phone-1", signal), "off", /not on the phone yet/);
  await rejects(pages.open({ area: "projects" }, "phone-1", signal), "off", /Projects is on your OS. It is not on the phone yet./);
  await rejects(pages.open({ area: "jot", path: "x".repeat(301) }, "phone-1", signal), "failed");
  await rejects(pages.open({ area: "jot", path: "bad/%E0%A4%A" }, "phone-1", signal), "not-found");

  // the answer: redacted in one place, paced, and what the page was told
  const first = await open({ area: "jot", path: "open/a%2Fb", q: " flyer ", cursor: "60" });
  assert.equal(first.page.sub, "open>a/b|flyer|60");
  assert.equal(first.page.every, 5);
  assert.deepEqual(first.page.blocks[0], { kind: "row", title: "Call Nadia back", id: "t1", sub: "key [redacted]", lead: { check: false, act: "done" } });
  assert.ok(!JSON.stringify(first.page).includes(fakeKey));
  assert.equal(sent.get(first.transfer)!.owner, "phone-1");
  await rejects(pages.open({ area: "jot", q: "big" }, "phone-1", signal), "too-big");
  await assert.rejects(pages.open({ area: "jot", q: "crash" }, "phone-1", signal), /boom/);
  assert.ok(warnings.at(-1)!.includes('"jot" failed') && !warnings.at(-1)!.includes(fakeKey), "a page that breaks is logged without its secret");

  // buttons: only the page's own, and only a press the page shows right now: that button, on that row, as it stands
  const STALE = /That changed since you opened it\. Pull down and try again\./;
  await rejects(pages.open({ area: "jot", act: { id: "format-disk" } }, "phone-1", signal), "failed", /out of date/);
  await rejects(pages.open({ area: "jot", act: { id: "constructor" } }, "phone-1", signal), "failed", /out of date/);
  await rejects(pages.open({ area: "usage", act: { id: "done" } }, "phone-1", signal), "failed", /out of date/);
  await rejects(pages.open({ area: "jot", act: { id: "done", row: "t9", on: true } }, "phone-1", signal), "failed", STALE);
  await rejects(pages.open({ area: "jot", act: { id: "done", row: 7 } }, "phone-1", signal), "failed");
  await rejects(pages.open({ area: "jot", act: { id: "done", row: "t1" } }, "phone-1", signal), "failed", STALE);      // a tick must say what the box should become
  await rejects(pages.open({ area: "jot", act: { id: "done", on: true } }, "phone-1", signal), "failed", STALE);       // and on which row
  // Delete is only on the "bin" page, on a row, and its id carries a stamp of the words the row showed
  const remove = stamped("remove", "Order the menu boards");
  await rejects(pages.open({ area: "jot", act: { id: remove, row: "t2" } }, "phone-1", signal), "failed", STALE);      // the first page has no Delete
  await rejects(pages.open({ area: "jot", path: "bin", act: { id: "remove", row: "t2" } }, "phone-1", signal), "failed", STALE);
  await rejects(pages.open({ area: "jot", path: "bin", act: { id: remove, row: "t1" } }, "phone-1", signal), "failed", STALE); // another row's stamp
  await rejects(pages.open({ area: "jot", path: "bin", act: { id: remove } }, "phone-1", signal), "failed", STALE);
  assert.deepEqual([tasks.size, pressed], [2, []], "none of those ran a handler");
  // a tick that is already as asked changes nothing and is no refusal
  assert.equal((await open({ area: "jot", path: "open", act: { id: "done", row: "t1", on: false } })).page.say, undefined);
  assert.deepEqual(pressed, []);
  const ticked = await open({ area: "jot", path: "open", act: { id: "done", row: "t1", on: true } });
  assert.deepEqual(pressed, [["open", { id: "done", row: "t1", on: true }]]);
  assert.equal(ticked.page.say, "Done.");
  assert.deepEqual(ticked.page.blocks.map((block: any) => block.id), ["t2"]);
  await rejects(pages.open({ area: "jot", path: "open", act: { id: "done", row: "t1", on: true } }, "phone-1", signal), "failed", STALE); // the row has gone
  // the row's words change after the phone drew it: the press was for the old words
  tasks.set("t2", "Order the menu boards and the easel");
  await rejects(pages.open({ area: "jot", path: "bin", act: { id: remove, row: "t2" } }, "phone-1", signal), "failed", STALE);
  tasks.set("t2", "Order the menu boards");
  const removed = await open({ area: "jot", path: "bin", act: { id: remove, row: "t2" } });
  assert.deepEqual(removed.page, { v: 1, title: "Jot", blocks: [], say: "Deleted.", back: true });

  // a switch that goes off stops the page and what was already handed out
  features.set({ jot: false });
  await rejects(pages.open({ area: "jot" }, "phone-1", signal), "off", /Jot is turned off/);
  refuses(() => sent.get(first.transfer)!.get(), "off");
  assert.equal((await pages.areas()).areas.some((area) => area.id === "jot"), false);
  features.set({ jot: true });
  assert.ok(await open({ area: "jot" }));
});

test("a native screen's data: sent only to an app that says can data, through the redaction only, never reworded, numbers intact; a press answers with it too", async () => {
  const { definePage, doc: page, makePages, buttons, row: line } = await import("../server/app-line/pages/kit.ts");
  const fakeKey = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
  const sent = new Map<string, () => Buffer | string>();
  const files = {
    download: (_owner: string, get: () => Buffer | string) => { const id = "d" + (sent.size + 1); sent.set(id, get); return id; },
    catalogReference: async () => null,
    pageText: (key: string, title: string) => ({ ref: "ref-" + key, name: title, kind: "note" as const, size: 0, where: "" }),
    smallReference: () => null,
  };
  let runs = 0;
  const facts = () => ({ v: 1, now: 1765500000123, clocks: [
    { id: "c1", name: "🔨 Deck rebuild", note: `key ${fakeKey}`, label: "", title: "", seconds: 5400, running: true, rate: 0.5, tags: ["🏠", ""] },
    { id: "c2", name: "", value: "Line\u202eone", count: 0, on: false, gone: null },
  ] });
  const jot = definePage({
    area: "jot",
    actions: { start(_ctx, act) { runs++; return { say: `Started ${JSON.parse(act.text ?? "{}").id}.` }; } },
    page: (ctx) => page("🔨 Jot", [line("", { id: "r1" }), ctx.path === "native" ? buttons({ id: "start", label: "Start" }) : null], { data: facts() }),
  });
  const pages = makePages([jot], files);
  const signal = new AbortController().signal;
  const open = async (request: Record<string, unknown>) => JSON.parse(String(sent.get((await pages.open({ area: "jot", ...request }, "phone-1", signal)).transfer)!())) as PageDoc;

  // an app that doesn't name it (build 29 and older) is never sent it, nor is one that names other pieces
  assert.equal("data" in (await open({})), false);
  assert.equal("data" in (await open({ can: ["scan", "icons"] })), false);
  assert.deepEqual(checkInput({ area: "jot", can: ["data", "chart"] }).can, ["data"]);
  // an app that says it draws it gets it: the secret covered, emoji and empty words kept as they were, numbers, booleans,
  // null and keys untouched; the page's own copy around it is still page copy (emoji off, an empty title "Untitled")
  const got = await open({ can: ["scan", "data"] });
  assert.equal(got.title, "Jot");
  assert.equal((got.blocks[0] as { title: string }).title, "Untitled");
  const want: any = facts();
  want.clocks[0].note = "key [redacted]";
  want.clocks[1].value = "Lineone";
  assert.deepEqual(got.data, want);
  assert.ok(!JSON.stringify(got).includes(fakeKey));
  // a press on the native path answers with the page redrawn, its data with it (one round trip per write)
  const pressed = await open({ path: "native", can: ["data"], act: { id: "start", text: JSON.stringify({ id: "c1" }) } });
  assert.deepEqual([runs, pressed.say, (pressed.data as { now: number }).now], [1, "Started c1.", 1765500000123]);
  // the same press from an app that doesn't draw data still works; it just gets no data
  const plain = await open({ path: "native", act: { id: "start", text: "{}" } });
  assert.deepEqual([runs, "data" in plain], [2, false]);
});

test("a page's files open on the phone that asked, through the phone line's own file store", async () => {
  const features = await import("../server/features.ts");
  const { makeFiles } = await import("../server/app-line/files.ts");
  const { definePage, doc: page, file, makePages, to, row: line } = await import("../server/app-line/pages/kit.ts");
  const fakeKey = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
  writeFileSync(join(box.library, "Flyer proof.md"), "# Flyer proof\nApproved by Priya.");
  writeFileSync(join(box.library, "owner.key"), "not for a phone");
  writeFileSync(join(box.library, "Plate.png"), "a made-up picture");
  mkdirSync(join(box.yt, "Sample video"));
  writeFileSync(join(box.yt, "Sample video", "script.md"), "# Script");
  const seen: unknown[] = [], small: ({ name: string; kind: string } | null)[] = [];
  let report = "The Lantern order went out. Key " + fakeKey;
  const files = makeFiles(() => { throw new Error("no talk attachments here"); });
  const library = definePage({
    area: "library",
    async page(ctx) {
      const proof = await ctx.ref.file(join(box.library, "Flyer proof.md"), "library", "Library");
      const key = await ctx.ref.file(join(box.library, "owner.key"), "library", "Library");
      const outside = await ctx.ref.file(join(dir, "config.json"), "library", "Library");
      const around = await ctx.ref.file(join(box.library, "..", "config.json"), "library", "Library");
      const script = await ctx.ref.file(join(box.yt, "Sample video", "script.md"), "content", "Sample video");
      const wrongHome = await ctx.ref.file(join(box.yt, "Sample video", "script.md"), "files", "Sample video");
      const notProject = await ctx.ref.file(join(box.library, "Flyer proof.md"), "projects", "A project");
      // a small version of a picture this phone was offered, for a grid; nothing else has one
      const plate = await ctx.ref.file(join(box.library, "Plate.png"), "library", "Library");
      small.push(ctx.ref.small(plate), ctx.ref.small(proof), ctx.ref.small(null), ctx.ref.small(key));
      seen.push(outside, around, wrongHome, notProject, script);
      return page("Library", [file(proof, "A note"), file(key), file(outside), file(around), file(wrongHome), file(notProject), line("Open the proof", { open: to.file(proof) }), file(ctx.ref.text("report", "This week's report", () => report))]);
    },
  });
  const pages = makePages([library], files);
  const signal = new AbortController().signal;
  const { transfer } = await pages.open({ area: "library" }, "phone-1", signal);
  const sent = JSON.parse((await files.chunk("phone-1", transfer, 0)).bytes.toString()) as PageDoc;
  await rejects(files.chunk("phone-2", transfer, 0), "not-found");
  const cards = sent.blocks.filter((block) => block.kind === "file");
  assert.deepEqual(cards.map((block) => [block.file.name, block.file.kind, block.file.where, block.sub]), [["Flyer proof", "note", "Library", "A note"], ["This week's report", "note", "Library", undefined]],
    "a blocked file and one outside its folder are left out");
  assert.deepEqual(seen.slice(0, 4), [null, null, null, null], "a file is offered only from the folder its home names");
  assert.deepEqual([small[0] && [small[0].name, small[0].kind], small[1], small[2], small[3]], [["Plate", "picture"], null, null, null], "ctx.ref.small: a picture's small version, and nothing for anything else");
  assert.deepEqual([(seen[4] as { fileName: string }).fileName, (seen[4] as { where: string }).where], ["script.md", "Sample video"], "a Content folder is a home too");
  assert.deepEqual(sent.blocks.find((block) => block.kind === "row")!.open, { file: cards[0].file.ref });

  const proof = await files.open(cards[0].file.ref, "phone-1");
  assert.deepEqual(proof.view, { as: "markdown", text: "# Flyer proof\nApproved by Priya." });
  const words = await files.open(cards[1].file.ref, "phone-1");
  assert.deepEqual(words.view, { as: "markdown", text: "The Lantern order went out. Key [redacted]" });
  await rejects(files.open(cards[1].file.ref, "phone-2"), "not-found");
  report = "A newer report.";
  await rejects(files.open(cards[1].file.ref, "phone-1"), "not-found", /Open this page again/);
  report = "The Lantern order went out. Key " + fakeKey;
  features.set({ library: false });
  try { await rejects(files.open(cards[1].file.ref, "phone-1"), "off"); await rejects(files.open(cards[0].file.ref, "phone-1"), "off"); }
  finally { features.set({ library: true }); }
  assert.ok(await files.open(cards[1].file.ref, "phone-1"));
});

test("a scan button (docs/PAGE-SCAN.md): sent only to an app that says it draws one; each code is its action with the code as text; the same code again a moment later is done once", async () => {
  const { definePage, doc: page, makePages, scan, buttons } = await import("../server/app-line/pages/kit.ts");
  const sent = new Map<string, () => Buffer | string>();
  const files = {
    download: (_owner: string, get: () => Buffer | string) => { const id = "s" + (sent.size + 1); sent.set(id, get); return id; },
    catalogReference: async () => null,
    pageText: (key: string, title: string) => ({ ref: "ref-" + key, name: title, kind: "note" as const, size: 0, where: "" }),
    smallReference: () => null,
  };
  const seen: string[] = [];
  let shelf = true;
  const jot = definePage({
    area: "jot",
    actions: { code(_ctx, act) { seen.push(act.text ?? ""); return { say: `Got ${act.text}.` }; } },
    page: (ctx) => page("Jot", [shelf ? scan("code", "Scan a barcode", "Point the camera at a barcode.") : null, buttons({ id: "code", label: "Type a barcode", ask: { hint: "The numbers under the lines" } }),
      ...(ctx.can("scan") ? [] : [])]),
  });
  const pages = makePages([jot], files);
  const signal = new AbortController().signal;
  const open = async (request: Record<string, unknown>, device = "phone-1") => JSON.parse(String(sent.get((await pages.open({ area: "jot", ...request }, device, signal)).transfer)!())) as PageDoc;
  // build 6 says nothing: no scan block, the typed way in still there
  const old = await open({});
  assert.deepEqual(old.blocks.map((b) => b.kind), ["buttons"]);
  assert.deepEqual((await open({ can: ["chart", "scan"] })).blocks[0], { kind: "scan", act: "code", label: "Scan a barcode", hint: "Point the camera at a barcode." }, "an app that says it draws one gets it; a word the OS doesn't know is left out");
  assert.equal((await open({ can: "scan" })).blocks.length, 1, "not a list: as if it said nothing");
  assert.deepEqual(checkInput({ area: "jot", can: ["scan", "scan", 3, "map"] }).can, ["scan"]);
  // each code read is the action, with the code as its text; the answer's say is the line over the camera
  const a = await open({ can: ["scan"], act: { id: "code", text: "0012345678905" } });
  assert.deepEqual([a.say, seen], ["Got 0012345678905.", ["0012345678905"]]);
  // the camera sees the same code again: the same line, done once; another phone, or another code, is its own scan
  const again = await open({ can: ["scan"], act: { id: "code", text: "0012345678905" } });
  assert.deepEqual([again.say, seen.length], ["Got 0012345678905.", 1]);
  await open({ can: ["scan"], act: { id: "code", text: "0012345678905" } }, "phone-2");
  await open({ can: ["scan"], act: { id: "code", text: "4006381333931" } });
  assert.deepEqual(seen, ["0012345678905", "0012345678905", "4006381333931"]);
  // a while later the same code is a new scan (two of the same, scanned one after the other)
  const realNow = Date.now;
  Date.now = () => realNow() + 3000;
  try { await open({ can: ["scan"], act: { id: "code", text: "4006381333931" } }); } finally { Date.now = realNow; }
  assert.equal(seen.length, 4);
  // nothing readable, or a page that no longer has the scan button: refused, nothing done
  await rejects(pages.open({ area: "jot", can: ["scan"], act: { id: "code", text: "" } }, "phone-1", signal), "failed", /couldn't be read/);
  await rejects(pages.open({ area: "jot", can: ["scan"], act: { id: "code", text: "line one\nline two" } }, "phone-1", signal), "failed", /couldn't be read/);
  shelf = false;
  // (the typed button is still there: a press of it is an ordinary press, with typed words)
  await open({ act: { id: "code", text: "96385074" } });
  assert.equal(seen.at(-1), "96385074");
  assert.equal(seen.length, 5);
});

test("scans that overlap are one scan: the key is held before the write, shared with repeats, the window starts when it's done, a failed one leaves nothing held; the key is the page's own canonical code; a phone that wasn't sent the button can't press it", async () => {
  const { definePage, doc: page, makePages, scan, buttons } = await import("../server/app-line/pages/kit.ts");
  const sent = new Map<string, () => Buffer | string>();
  const files = {
    download: (_owner: string, get: () => Buffer | string) => { const id = "o" + (sent.size + 1); sent.set(id, get); return id; },
    catalogReference: async () => null,
    pageText: (key: string, title: string) => ({ ref: "ref-" + key, name: title, kind: "note" as const, size: 0, where: "" }),
    smallReference: () => null,
  };
  const seen: string[] = [];
  let slow = 0, failNext = false;
  const jot = definePage({
    area: "jot",
    // (the page says which codes are one: a 12-digit code and the same with a 0 in front)
    scanKey: (text) => text.replace(/^0(?=\d{12}$)/, ""),
    actions: {
      async cam(_ctx, act) {
        if (failNext) { failNext = false; throw new Error("the house list couldn't be saved"); }
        if (slow) await new Promise((r) => setTimeout(r, slow));
        seen.push(`${act.text}|${act.format ?? ""}`);
        return { say: `Got ${act.text}.` };
      },
      code: () => ({ say: "Typed." }),
    },
    page: () => page("Jot", [scan("cam", "Scan a barcode"), buttons({ id: "code", label: "Type a barcode", ask: { hint: "Numbers" } })]),
  });
  const pages = makePages([jot], files);
  const signal = new AbortController().signal;
  const open = async (request: Record<string, unknown>, device = "phone-9") => JSON.parse(String(sent.get((await pages.open({ area: "jot", ...request }, device, signal)).transfer)!())) as PageDoc;
  slow = 300;
  const [a, b] = await Promise.all([open({ can: ["scan"], act: { id: "cam", text: "036000291452", format: "upca" } }), open({ can: ["scan"], act: { id: "cam", text: "036000291452", format: "upca" } })]);
  assert.deepEqual([a.say, b.say, seen], ["Got 036000291452.", "Got 036000291452.", ["036000291452|upca"]], "two reads at once: done once, both told");
  await open({ can: ["scan"], act: { id: "cam", text: "0036000291452", format: "ean13" } });
  assert.equal(seen.length, 1, "the same product in its other spelling, a moment later: the same scan");
  // a slow write: the window counts from when it was done, not when it started
  slow = 0;
  const realNow = Date.now;
  let shift = 0;
  Date.now = () => realNow() + shift;
  try {
    slow = 0;
    shift = 10_000; // (a new window)
    const p = open({ can: ["scan"], act: { id: "cam", text: "4006381333931" } });
    await p;
    shift = 12_000; // two seconds after it was done
    await open({ can: ["scan"], act: { id: "cam", text: "4006381333931" } });
    assert.equal(seen.filter((x) => x.startsWith("4006381333931")).length, 1);
    // a failed write holds nothing: the next read is a scan of its own
    shift = 20_000;
    failNext = true;
    await assert.rejects(open({ can: ["scan"], act: { id: "cam", text: "96385074" } }));
    await open({ can: ["scan"], act: { id: "cam", text: "96385074" } });
    assert.ok(seen.some((x) => x.startsWith("96385074")), "tried again, and done");
  } finally { Date.now = realNow; }
  // a format the OS doesn't know is refused before anything runs
  await rejects(pages.open({ area: "jot", can: ["scan"], act: { id: "cam", text: "96385074", format: "qr" } }, "phone-9", signal), "failed");
  // build 6 (no can) was never sent the scan button: a "scan" from it (a code and no typed-button shape) isn't one
  const before = seen.length;
  await rejects(pages.open({ area: "jot", act: { id: "cam", text: "0012345678905", format: "ean13" } }, "phone-9", signal), "failed");
  assert.equal(seen.length, before);
});

test("an answer that shows a secret once goes out in a transfer with a fixed 120 s end; any other page's end slides", async () => {
  const { definePage, doc: page, buttons, makePages, SECRET_TTL } = await import("../server/app-line/pages/kit.ts");
  const ends: (number | undefined)[] = [];
  const files = {
    download: (_owner: string, _get: () => Buffer, _bytes?: number, until?: number) => { ends.push(until); return "t" + ends.length; },
    catalogReference: async () => null,
    pageText: () => { throw new Error("unexpected"); },
    smallReference: () => null,
  };
  const jot = definePage({
    area: "jot",
    actions: { reveal: () => ({ say: "Shown once.", secret: true }), plain: () => ({ say: "Done." }) },
    page: () => page("Jot", [buttons({ id: "reveal", label: "Reveal" }, { id: "plain", label: "Plain" })]),
  });
  const pages = makePages([jot], files as any);
  const signal = new AbortController().signal, at = Date.now();
  await pages.open({ area: "jot", path: "", act: { id: "reveal" } }, "phone-1", signal);
  await pages.open({ area: "jot", path: "", act: { id: "plain" } }, "phone-1", signal);
  await pages.open({ area: "jot", path: "" }, "phone-1", signal);
  assert.equal(SECRET_TTL, 120_000);
  assert.ok(ends[0]! >= at + SECRET_TTL && ends[0]! <= Date.now() + SECRET_TTL, String(ends[0]));
  assert.deepEqual(ends.slice(1), [undefined, undefined]);
});

test("a prepared private page stops serving chunks and ranges when its access is revoked", async () => {
  const { makeFiles } = await import("../server/app-line/files.ts");
  const { definePage, doc: page, makePages, text } = await import("../server/app-line/pages/kit.ts");
  let allowed = true;
  const files = makeFiles(() => { throw new Error("no attachment"); });
  const pages = makePages([definePage({
    area: "jot",
    page: () => allowed
      ? page("Jot", [text("Private page words")], { allowed: () => allowed })
      : page("Jot", [text("Sign in to read this page.")]),
  })], files);
  const open = () => pages.open({ area: "jot" }, "phone", new AbortController().signal);
  const { transfer } = await open();
  assert.match((await files.range("phone", transfer, 0, 100)).bytes.toString(), /Private page words/);
  assert.doesNotMatch((await files.chunk("phone", transfer, 0)).bytes.toString(), /allowed/);
  allowed = false;
  await assert.rejects(files.chunk("phone", transfer, 1, 8), /permission|sign in/i);
  await assert.rejects(files.range("phone", transfer, 0, 100), /open|sign in/i);
  const notice = await open();
  assert.match((await files.chunk("phone", notice.transfer, 0)).bytes.toString(), /Sign in to read this page/);
});
