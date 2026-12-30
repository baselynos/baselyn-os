// Family → Kitchen, round three (src/lib/kitchen.ts, no server): renaming a thing and which name the house remembers
// (a name from the outside lookup belongs to nobody until a person fixes it), a waiting scan let go only as it was
// seen, a short note on a thing, picking several and acting once (each row by the version the person saw; the ones
// that changed are skipped and named in one line), one Undo for a whole batch, and a family copy's parked scan that
// the owner's OS names from the lookup. All data here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { apply, batchNote, emptyStore, itemIdFor, markOf, printedCode, storeFrom, view, waitOf, type Action, type Store, type Who } from "../src/lib/kitchen.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const OWNER: Who = { name: "owner", role: "owner" };
const SAM: Who = { name: "sam", role: "family" };
const SAT = "2026-12-05";
const at = (day: string, h = 10) => { const [y, m, d] = day.split("-").map(Number); return +zoned(y, m, d, h, 0, TZ); };
let n = 0;
const ctx = (extra: Record<string, unknown> = {}) => ({ today: SAT, nowMs: at(SAT), tz: TZ, newId: () => `r${String(++n).padStart(9, "0")}`, owner: "Nadia", ...extra });
const run = (s: Store, a: Action, who: Who = OWNER, extra: Record<string, unknown> = {}) => apply(s, a, who, ctx(extra));
const item = (s: Store, name: string) => s.house.find((h) => h.name === name && !h.gone)!;
const OATS = "4006381333931", MILK = "0012345678905", PASTA = "0036000291452";
/** A barcode named by the outside lookup (as a phone scan with the lookup on does it). */
function looked(s: Store, code = OATS, name = "Rolld oats") {
  run(s, { kind: "scan", code, park: true, found: name, place: "pantry" } as Action);
  return item(s, name);
}

test("rename from a family sign-in: a lookup name belongs to nobody, so the first fix becomes the family's remembered name", () => {
  const s = emptyStore();
  const h = looked(s);
  assert.equal(s.codes[OATS].from, "lookup");
  const r = run(s, { kind: "house.change", id: h.id, rev: h.rev, name: "Rolled oats" }, SAM);
  assert.equal(r.note, "Renamed. The house will call this barcode Rolled oats from now on.");
  assert.deepEqual([s.codes[OATS].name, s.codes[OATS].from, s.codes[OATS].by.by], ["Rolled oats", "person", "sam"]);
  // round four: a person's name is everyone's to change too (whoever renames last sets it: test/kitchen-round4-names.test.ts)
  const again = item(s, "Rolled oats");
  const r2 = run(s, { kind: "house.change", id: again.id, rev: again.rev, name: "Oats" }, SAM);
  assert.equal(r2.note, "Renamed. The house will call this barcode Oats from now on.");
  assert.equal(s.codes[OATS].name, "Oats");
  // the owner can always change it
  const o = item(s, "Oats");
  assert.equal(run(s, { kind: "house.change", id: o.id, rev: o.rev, name: "Oat flakes" }).note, "Renamed. The house will call this barcode Oat flakes from now on.");
  assert.deepEqual([s.codes[OATS].name, s.codes[OATS].by.role], ["Oat flakes", "owner"]);
  // a thing with no barcode: plainly renamed; any other change still says Saved.
  run(s, { kind: "house.add", name: "Ground beef", place: "freezer", how: "words", words: "about 2 lb" });
  const beef = item(s, "Ground beef");
  assert.equal(run(s, { kind: "house.change", id: beef.id, rev: beef.rev, name: "Ground pork" }, SAM).note, "Renamed.");
  const pork = item(s, "Ground pork");
  assert.equal(run(s, { kind: "house.change", id: pork.id, rev: pork.rev, words: "about 1 lb" }).note, "Saved.");
});

/** The owner's OS's lookup naming one waiting scan (the worker, server/kitchen.ts): by its identity and its barcode. */
const found = (s: Store, wait: string, name: string, who: Who = OWNER) => run(s, { kind: "unnamed.found", wait, code: s.unnamed.find((u) => waitOf(u) === wait)?.code ?? "", name } as Action, who);

test("fix 1: a name for a waiting scan names that very scan, by its identity; the lookup naming it meanwhile takes the name and every detail", () => {
  const s = emptyStore();
  run(s, { kind: "settings", settings: { lookup: true } });
  run(s, { kind: "scan", code: MILK, park: true, place: "pantry" }, SAM);
  const wait = waitOf(s.unnamed[0]);
  // the lookup gets to it first (the worker): the thing it makes has the id the scan's identity names
  found(s, wait, "Milk 2 percent", SAM);
  assert.equal(s.unnamed.length, 0);
  const h = item(s, "Milk 2 percent");
  assert.equal(h.id, itemIdFor(wait));
  // the person's Confirm for that scan: the name and every detail go on that same thing
  const r = run(s, { kind: "house.add", name: "Whole milk", code: MILK, unnamed: true, wait, how: "level", level: "quarter", place: "freezer", useBy: "2026-12-20", note: "Top shelf" } as Action, SAM);
  assert.equal(r.note, "Named. The house will call this barcode Whole milk from now on.");
  const w = item(s, "Whole milk");
  assert.deepEqual([w.id, w.how, w.level, w.place, w.useBy, w.dated, w.note], [h.id, "level", "quarter", "freezer", "2026-12-20", "typed", "Top shelf"]);
  assert.deepEqual(s.house.filter((x) => !x.gone).map((x) => x.name), ["Whole milk"], "one thing, not two");
  assert.equal(s.codes[MILK].from, "person");
  // once a person named it, a late name for that scan (with the form's details) is refused: it was changed since
  assert.throws(() => run(s, { kind: "house.add", name: "Milk", code: MILK, unnamed: true, wait } as Action, SAM), /Someone changed Whole milk since you opened it/);
});

test("fix 1: never the last lot with that barcode: a name or Let it go with no identity can't reach a later scan, and a changed lot isn't renamed", () => {
  const s = emptyStore();
  run(s, { kind: "settings", settings: { lookup: true } });
  run(s, { kind: "scan", code: OATS, park: true, place: "pantry" });
  const first = waitOf(s.unnamed[0]);
  run(s, { kind: "unnamed.drop", code: OATS, wait: first } as Action);
  run(s, { kind: "scan", code: OATS, park: true, place: "freezer" });
  // a name (or a let-go) for the first scan never lands on the second
  assert.throws(() => run(s, { kind: "house.add", name: "Rolled oats", code: OATS, unnamed: true, wait: first } as Action), /isn't waiting for a name any more/);
  assert.throws(() => run(s, { kind: "unnamed.drop", code: OATS, wait: first } as Action), /isn't waiting for a name any more/);
  assert.equal(s.unnamed.length, 1);
  // an older copy's name or let-go names no scan: it never reaches one her copy didn't queue (final fix pass, A2;
  // test/kitchen-round3-final.test.ts has the rest)
  const old = { once: "sam:aaaaaaaaaaaa", madeAt: at(SAT) - 3_600_000 };
  assert.throws(() => run(s, { kind: "house.add", name: "Oats", code: OATS, unnamed: true } as Action, SAM, old), /Open the scans waiting for a name again/);
  assert.throws(() => run(s, { kind: "unnamed.drop", code: OATS } as Action, SAM, old), /Open the scans waiting for a name again/);
  // the lookup named it, then someone moved that lot: a late name is refused, never put on a changed lot
  const second = waitOf(s.unnamed[0]);
  found(s, second, "Rolld oats");
  const lot = item(s, "Rolld oats");
  run(s, { kind: "house.move", id: lot.id, rev: lot.rev, place: "pantry" });
  assert.throws(() => run(s, { kind: "house.add", name: "Rolled oats", code: OATS, unnamed: true, wait: second } as Action, SAM), /changed Rolld oats since/);
});

test("fix 1: the lookup's result stands only while the switch is on and that scan still waits", () => {
  const s = emptyStore();
  run(s, { kind: "scan", code: PASTA, park: true });
  const wait = waitOf(s.unnamed[0]);
  assert.throws(() => found(s, wait, "Spaghetti"), /lookup is off/);
  run(s, { kind: "settings", settings: { lookup: true } });
  run(s, { kind: "unnamed.drop", code: PASTA, wait } as Action);
  assert.throws(() => found(s, wait, "Spaghetti"), /isn't waiting/);
  assert.equal(s.house.length, 0, "a scan let go never comes back");
});

test("let a waiting scan go: only the one the person saw", () => {
  const s = emptyStore();
  run(s, { kind: "scan", code: OATS, park: true });
  const wait = waitOf(s.unnamed[0]);
  assert.throws(() => run(s, { kind: "unnamed.drop", code: OATS, wait: "someotherscan" } as Action), /isn't waiting for a name any more/);
  run(s, { kind: "unnamed.drop", code: OATS, wait } as Action);
  assert.equal(s.unnamed.length, 0);
  assert.throws(() => run(s, { kind: "unnamed.drop", code: OATS, wait } as Action), /isn't waiting for a name any more/);
  // (an older screen's let-go names none: as before, it lets go of what's there)
  run(s, { kind: "scan", code: OATS, park: true });
  run(s, { kind: "unnamed.drop", code: OATS });
  assert.equal(s.unnamed.length, 0);
});

test("a short note on a thing: added with it, changed, shown plain, and a damaged one makes the file unreadable", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Chili", how: "words", words: "two tubs", note: "Spicy one‮ is on top" } as Action);
  const c = item(s, "Chili");
  assert.equal(c.note, "Spicy one is on top");
  run(s, { kind: "house.change", id: c.id, rev: c.rev, note: "" } as Action);
  assert.equal(item(s, "Chili").note, undefined);
  const raw = JSON.parse(JSON.stringify(s));
  assert.ok(storeFrom(raw, TZ));
  raw.house[0].note = 5;
  assert.equal(storeFrom(raw, TZ), null);
});

test("fix 1: saving a note or a date never approves a looked-up name; That's right does", () => {
  const s = emptyStore();
  const h = looked(s);
  run(s, { kind: "house.change", id: h.id, rev: h.rev, name: h.name, note: "Top shelf" } as Action, SAM);
  assert.equal(s.codes[OATS].from, "lookup", "the same name sent again with a note is no approval");
  const again = item(s, "Rolld oats");
  run(s, { kind: "house.change", id: again.id, rev: again.rev, approve: true } as Action, SAM);
  assert.equal(s.codes[OATS].from, "person");
});

test("pick several, then act once: each row by the version the person saw; what changed is skipped and named", () => {
  const s = emptyStore();
  for (const name of ["Whole milk", "Yogurt", "Cheddar", "Butter", "Eggs", "Salsa"]) run(s, { kind: "house.add", name, place: "fridge" });
  const seen = s.house.map((h) => ({ id: h.id, rev: h.rev }));
  const milk = item(s, "Whole milk");
  run(s, { kind: "house.more", id: milk.id, rev: milk.rev }, SAM);
  const r = run(s, { kind: "house.batch", do: "move", place: "pantry", items: seen } as Action);
  assert.equal(r.note, "5 moved to the pantry. Whole milk changed since you picked it. Look again.");
  assert.equal(item(s, "Whole milk").place, "fridge");
  assert.deepEqual(s.house.filter((h) => h.place === "pantry").map((h) => h.name), ["Yogurt", "Cheddar", "Butter", "Eggs", "Salsa"]);
  run(s, { kind: "house.add", name: "Cream cheese", place: "fridge", useBy: "2026-12-20" });
  const cc = item(s, "Cream cheese");
  run(s, { kind: "house.batch", do: "move", place: "freezer", items: [{ id: cc.id, rev: cc.rev }] } as Action);
  assert.deepEqual([item(s, "Cream cheese").useBy, item(s, "Cream cheese").dated], ["2026-12-20", "typed"]);
  assert.throws(() => run(s, { kind: "house.batch", do: "used", items: seen.slice(0, 2) } as Action), /Nothing was changed\. Whole milk and Yogurt changed since you picked them\. Look again\./);
  assert.throws(() => run(s, { kind: "house.batch", do: "used", items: [] } as Action), /Pick something first/);
  assert.throws(() => run(s, { kind: "house.batch", do: "move", items: [{ id: milk.id, rev: item(s, "Whole milk").rev }] } as Action), /Pick where/);
});

test("used up or thrown out for a batch: one Undo names each thing and the mark it showed; a label is its maker's own", () => {
  const s = emptyStore();
  for (const name of ["Lettuce", "Tomatoes", "Cucumber"]) run(s, { kind: "house.add", name });
  const picks = s.house.map((h) => ({ id: h.id, rev: h.rev }));
  const r = run(s, { kind: "house.batch", do: "tossed", items: picks } as Action);
  assert.equal(r.note, "3 thrown out.");
  const v = view(s, SAT, TZ);
  assert.deepEqual([v.lastBatch?.how, v.lastBatch?.count, v.lastBatch?.items.length, v.lastUsed], ["tossed", 3, 3, null], "the batch has the one Undo, not its last thing");
  assert.match(v.lastBatch!.id, /^owner:/);
  // a copy's own label on a single mark is bound to her: it can't reach the owner's batch
  run(s, { kind: "house.add", name: "Radish" });
  const rad = item(s, "Radish");
  run(s, { kind: "house.gone", id: rad.id, how: "used", rev: rad.rev, batch: v.lastBatch!.id.split(":")[1] } as Action, SAM);
  assert.equal(s.house.find((h) => h.name === "Radish")!.gone!.batch, `sam:${v.lastBatch!.id.split(":")[1]}`);
  const back = run(s, { kind: "house.unbatch", batch: v.lastBatch!.id, items: v.lastBatch!.items } as Action);
  assert.equal(back.note, "3 back in the house.");
  assert.equal(s.house.filter((h) => !h.gone).length, 3, "Radish stays used up");
  assert.throws(() => run(s, { kind: "house.unbatch", batch: v.lastBatch!.id, items: v.lastBatch!.items } as Action), /nothing to undo/);
  assert.throws(() => run(s, { kind: "house.unbatch", batch: v.lastBatch!.id } as Action), /out of date/);
});

test("a batch's line: plain words for a few names and for many", () => {
  assert.equal(batchNote("used", null, 4, []), "4 used up.");
  assert.equal(batchNote("move", "other", 1, []), "1 moved to somewhere else.");
  assert.equal(batchNote("tossed", null, 2, ["Milk", "Eggs", "Salsa", "Butter"]), "2 thrown out. Milk, Eggs and 2 more changed since you picked them. Look again.");
});

test("fix 1: a family copy's parked scan has the same identity on her copy's replay and on the owner's OS, and its scan time", () => {
  const a = { kind: "scan", code: PASTA, park: true, did: { parked: true }, when: "2026-12-05T17:58:00.000Z" } as Action;
  const copy = emptyStore(), owner = emptyStore();
  run(copy, a, SAM, { once: "sam:aaaaaaaaaaaa", nowMs: at(SAT, 10) });
  run(copy, a, SAM, { once: "sam:aaaaaaaaaaaa", nowMs: at(SAT, 11) }); // (her copy replays it a while later)
  run(owner, a, SAM, { once: "sam:aaaaaaaaaaaa", nowMs: at(SAT, 12) });
  assert.equal(copy.unnamed.length, 1);
  assert.deepEqual([waitOf(copy.unnamed[0]), copy.unnamed[0].at], [waitOf(owner.unnamed[0]), "2026-12-05T17:58:00.000Z"]);
  // a parked scan doesn't change into an added one on the way: the owner's OS names it later, by its identity
  run(owner, { kind: "settings", settings: { lookup: true } });
  found(owner, waitOf(owner.unnamed[0]), "Spaghetti", SAM);
  assert.equal(item(owner, "Spaghetti").id, itemIdFor(waitOf(copy.unnamed[0])));
});

test("A5: a waiting scan reads as the number under its barcode, as printed; a UPC-E keeps the 8 digits on its package", () => {
  assert.equal(printedCode({ code: "0012345678905" }), "0 12345 67890 5", "a UPC-A as printed under the bars");
  assert.equal(printedCode({ code: "4006381333931" }), "4 006381 333931", "an EAN-13");
  assert.equal(printedCode({ code: "96385074" }), "9638 5074", "an EAN-8");
  const s = emptyStore();
  run(s, { kind: "scan", code: "01234565", format: "upce", park: true } as Action);
  assert.equal(printedCode(s.unnamed[0]), "0 123456 5", "the UPC-E as it's printed, not the UPC-A it stands for");
  const raw = JSON.parse(JSON.stringify(s));
  assert.ok(storeFrom(raw, TZ));
  raw.unnamed[0].printed = "12ab";
  assert.equal(storeFrom(raw, TZ), null);
});

test("A5: scanning a barcode that's already waiting brings that one up, never a second waiting row", () => {
  const s = emptyStore();
  run(s, { kind: "scan", code: OATS, park: true, place: "pantry" });
  const first = s.unnamed[0];
  const r = run(s, { kind: "scan", code: OATS, park: true, place: "fridge" });
  assert.equal(r.note, "Already waiting for a name: the one scanned into the pantry. Name it on the Kitchen page, or let it go.");
  assert.equal(r.waiting, waitOf(first));
  assert.deepEqual(s.unnamed, [first], "one row, as it was");
  // with the lookup on and a name for it: named at once
  run(s, { kind: "scan", code: OATS, park: true, found: "Rolled oats" } as Action);
  assert.deepEqual([s.unnamed.length, item(s, "Rolled oats").place], [0, "pantry"]);
});
