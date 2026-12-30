// Family → Kitchen, round three's final fix pass (src/lib/kitchen.ts, no server). An older copy's name or Let it go
// names no waiting scan: it's taken only for the very scan that copy itself queued (kept on the waiting row with when
// it was queued there and whose copy it came from), however long that copy was offline, and refused in words that send
// the person back to the waiting list otherwise. A waiting scan's identity is its own: an old row's names its barcode
// too, and two rows never share one (made unique as they're added and as a file is read). The lookup's name lands only
// on the scan it was asked for, barcode and all. Confirm on a scan the lookup named meanwhile guesses the kind of food
// and the date from the person's name, exactly as the plain waiting path does. All data here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { apply, emptyStore, itemIdFor, seededIds, storeFrom, view, waitOf, type Action, type Store, type Who } from "../src/lib/kitchen.ts";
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
/** An older copy's change (round two's code: it names no waiting scan, and its scan carries no scan time), made `ago`
 *  milliseconds before it reaches the owner's OS. */
const old = (id: string, ago: number) => ({ once: `sam:${id}`, madeAt: at(SAT) - ago });
const oldScan = (s: Store, code: string, place: string, id: string, ago: number) => run(s, { kind: "scan", code, park: true, place, did: { parked: true } } as Action, SAM, old(id, ago));
const AGAIN = /Open the scans waiting for a name again/;

test("A2 (Sol 2): an older copy offline for six minutes, or six hours, with a scan and its name queued: both go through", () => {
  for (const ago of [6 * 60_000, 6 * 3_600_000]) {
    const s = emptyStore();
    oldScan(s, OATS, "pantry", "aaaaaaaaaaa1", ago);
    // the waiting row keeps when her copy queued it, not when it got here
    assert.equal(s.unnamed[0].at, new Date(at(SAT) - ago).toISOString());
    const r = run(s, { kind: "house.add", name: "Rolled oats", code: OATS, unnamed: true, place: "pantry" } as Action, SAM, old("aaaaaaaaaaa2", ago - 1000));
    assert.match(r.note!, /^Rolled oats, added/);
    assert.deepEqual([s.unnamed.length, item(s, "Rolled oats").place], [0, "pantry"]);
    // and her Let it go of her own scan, queued after it, the same
    oldScan(s, PASTA, "fridge", "aaaaaaaaaaa3", ago);
    run(s, { kind: "unnamed.drop", code: PASTA } as Action, SAM, old("aaaaaaaaaaa4", ago - 1000));
    assert.equal(s.unnamed.length, 0);
  }
});

test("A2 (Sol 1): an older copy's name or Let it go never reaches a scan it didn't queue: a replacement, or the owner's", () => {
  const s = emptyStore();
  // the owner's pantry scan came over to her copy; the owner lets it go and scans the same barcode into the freezer
  run(s, { kind: "scan", code: OATS, park: true, place: "pantry" });
  run(s, { kind: "unnamed.drop", code: OATS, wait: waitOf(s.unnamed[0]) } as Action);
  run(s, { kind: "scan", code: OATS, park: true, place: "freezer" });
  const freezer = s.unnamed[0];
  // her name, made a moment before the freezer scan (well inside five minutes): refused, the freezer scan kept
  assert.throws(() => run(s, { kind: "house.add", name: "Rolled oats", code: OATS, unnamed: true } as Action, SAM, old("bbbbbbbbbbb1", 25)), AGAIN);
  assert.throws(() => run(s, { kind: "unnamed.drop", code: OATS } as Action, SAM, old("bbbbbbbbbbb2", 25)), AGAIN);
  assert.deepEqual(s.unnamed, [freezer]);
  assert.equal(s.house.length, 0);
  // her own scan, then the owner let that one go and scanned it again: her name for hers isn't used on the new one
  const t = emptyStore();
  oldScan(t, MILK, "fridge", "ccccccccccc1", 60_000);
  run(t, { kind: "unnamed.drop", code: MILK, wait: waitOf(t.unnamed[0]) } as Action);
  run(t, { kind: "scan", code: MILK, park: true, place: "freezer" });
  assert.throws(() => run(t, { kind: "house.add", name: "Whole milk", code: MILK, unnamed: true } as Action, SAM, old("ccccccccccc2", 50_000)), AGAIN);
  assert.equal(t.unnamed[0].place, "freezer");
  // her scan of a barcode the owner already had waiting joins that one, so her name after it names it
  const u = emptyStore();
  run(u, { kind: "scan", code: PASTA, park: true, place: "pantry" });
  oldScan(u, PASTA, "pantry", "ddddddddddd1", 30_000);
  assert.equal(u.unnamed.length, 1);
  run(u, { kind: "house.add", name: "Spaghetti", code: PASTA, unnamed: true } as Action, SAM, old("ddddddddddd2", 20_000));
  assert.deepEqual([u.unnamed.length, item(u, "Spaghetti").code], [0, PASTA]);
  // a screen of this OS that names no scan (an older browser tab) still names what's waiting, as before
  const w = emptyStore();
  run(w, { kind: "scan", code: OATS, park: true });
  run(w, { kind: "house.add", name: "Oats", code: OATS, unnamed: true } as Action);
  assert.equal(w.unnamed.length, 0);
});

test("A3 (Sol 5, Astra H3): an old row's identity names its barcode; identities are unique as rows are added and as a file is read", () => {
  const T = "2026-12-05T18:00:00.000Z";
  const rows = [OATS, MILK].map((code) => ({ code, place: "pantry", by: "owner", role: "owner", at: T }));
  assert.notEqual(waitOf(rows[0] as any), waitOf(rows[1] as any), "two old rows of one moment are two");
  assert.notEqual(itemIdFor(waitOf(rows[0] as any)), itemIdFor(waitOf(rows[1] as any)));
  // read from a file: two rows with one identity (a copy's change id seen again, a hand-mended file) become two
  const raw = { ...JSON.parse(JSON.stringify(emptyStore())), unnamed: [{ ...rows[0], id: "abc123" }, { ...rows[1], id: "abc123" }] };
  const s = storeFrom(raw, TZ)!;
  assert.ok(s);
  assert.equal(new Set(s.unnamed.map(waitOf)).size, 2);
  assert.equal(storeFrom(JSON.parse(JSON.stringify(s)), TZ)!.unnamed.map(waitOf).join(), s.unnamed.map(waitOf).join(), "the same each time it's read");
  // as a row is added: one whose worked-out identity is taken gets one of its own
  const t = emptyStore();
  t.unnamed.push({ code: MILK, place: "fridge", by: "owner", role: "owner", at: T, id: seededIds("wait:sam:eeeeeeeeeee1")() });
  run(t, { kind: "scan", code: OATS, park: true, place: "pantry", did: { parked: true }, when: T } as Action, SAM, { once: "sam:eeeeeeeeeee1" });
  assert.equal(new Set(t.unnamed.map(waitOf)).size, 2);
});

test("A3 (Astra H3): the lookup's name is saved only on the scan it was asked for, its identity and its barcode both", () => {
  const T = "2026-12-05T18:00:00.000Z";
  const raw = { ...JSON.parse(JSON.stringify(emptyStore())), unnamed: [OATS, MILK].map((code) => ({ code, place: "pantry", by: "owner", role: "owner", at: T })) };
  const s = storeFrom(raw, TZ)!;
  run(s, { kind: "settings", settings: { lookup: true } });
  const [oats, milk] = s.unnamed;
  // the worker asked about the oats; meanwhile a person named the oats; its answer comes back
  run(s, { kind: "house.add", name: "Oats", code: OATS, unnamed: true, wait: waitOf(oats) } as Action);
  assert.throws(() => run(s, { kind: "unnamed.found", wait: waitOf(oats), code: OATS, name: "Rolled oats" } as Action), /isn't waiting/);
  // an answer for one barcode never lands on another's scan
  assert.throws(() => run(s, { kind: "unnamed.found", wait: waitOf(milk), code: OATS, name: "Rolled oats" } as Action), /isn't waiting/);
  assert.equal(s.codes[MILK], undefined);
  run(s, { kind: "unnamed.found", wait: waitOf(milk), code: MILK, name: "Whole milk" } as Action);
  assert.equal(item(s, "Whole milk").code, MILK);
});

test("C6 (Sol 10): Confirm on a scan the lookup named first guesses the kind of food and the date from the person's name, as without the lookup", () => {
  const plain = emptyStore(), looked = emptyStore();
  for (const s of [plain, looked]) { run(s, { kind: "settings", settings: { lookup: true } }); run(s, { kind: "scan", code: MILK, park: true, place: "fridge" }); }
  const pw = waitOf(plain.unnamed[0]), lw = waitOf(looked.unnamed[0]);
  run(looked, { kind: "unnamed.found", wait: lw, code: MILK, name: "Crackers" } as Action);
  assert.equal(item(looked, "Crackers").sort, "cans");
  // (the form's Where came back as it was shown: the fridge, as scanned)
  run(plain, { kind: "house.add", name: "Chicken", code: MILK, unnamed: true, wait: pw, place: "fridge" } as Action);
  run(looked, { kind: "house.add", name: "Chicken", code: MILK, unnamed: true, wait: lw, place: "fridge" } as Action);
  const a = item(plain, "Chicken"), b = item(looked, "Chicken");
  assert.deepEqual([b.sort, b.useBy, b.dated, b.place], [a.sort, a.useBy, a.dated, a.place]);
  assert.deepEqual([a.sort, a.useBy], ["meat", "2026-12-07"]);
  // a printed date typed in the form stays the person's on either path
  const c = emptyStore();
  run(c, { kind: "settings", settings: { lookup: true } });
  run(c, { kind: "scan", code: OATS, park: true, place: "fridge" });
  const cw = waitOf(c.unnamed[0]);
  run(c, { kind: "unnamed.found", wait: cw, code: OATS, name: "Crackers" } as Action);
  run(c, { kind: "house.add", name: "Chicken thighs", code: OATS, unnamed: true, wait: cw, useBy: "2026-12-09" } as Action);
  assert.deepEqual([item(c, "Chicken thighs").sort, item(c, "Chicken thighs").useBy, item(c, "Chicken thighs").dated], ["meat", "2026-12-09", "typed"]);
});

test("Neon S1: a batch's Undo says they stay as they are now, in the plural", () => {
  const s = emptyStore();
  for (const name of ["Lettuce", "Tomatoes", "Cucumber"]) run(s, { kind: "house.add", name });
  run(s, { kind: "house.batch", do: "tossed", items: s.house.map((h) => ({ id: h.id, rev: h.rev })) } as Action);
  const b = view(s, SAT, TZ).lastBatch!;
  // two of the three were put back one at a time since
  for (const h of s.house.slice(0, 2)) run(s, { kind: "house.back", id: h.id, mark: h.gone!.id! } as Action);
  assert.equal(run(s, { kind: "house.unbatch", batch: b.id, items: b.items } as Action).note, "1 back in the house. 2 were changed since, so they stay as they are now.");
});
