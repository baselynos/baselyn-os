// Family → Kitchen, round four (src/lib/kitchen.ts, no server): the family is equal on what the house remembers about
// a barcode (again 2026-12-09: "whoever renames last sets it"), the whole remembered entry (name, the
// usual place, how it's counted, its kind); the older rules kept for a change that has to land the way an older owner's
// OS lands it (Ctx.older); and the same new barcode scanned on both OSes before they met, which now resolves as
// last-rename-wins instead of refusing her scan. All products and people here are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { apply, emptyStore, itemIdFor, MAX, seededIds, waitOf, type Action, type Store, type Who } from "../src/lib/kitchen.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const OWNER: Who = { name: "owner", role: "owner" };
const SAM: Who = { name: "sam", role: "family" };
const SAT = "2026-12-05";
const at = (day: string, h = 10) => { const [y, m, d] = day.split("-").map(Number); return +zoned(y, m, d, h, 0, TZ); };
let n = 0;
const ctx = (extra: Record<string, unknown> = {}) => ({ today: SAT, nowMs: at(SAT), tz: TZ, newId: () => `r${String(++n).padStart(9, "0")}`, owner: "Nadia", ...extra });
const run = (s: Store, a: Action, who: Who = OWNER, extra: Record<string, unknown> = {}) => apply(s, a, who, ctx(extra));
/** A change from Sam's copy (its id), by round four's rules unless `older`. */
const fromCopy = (s: Store, a: Action, id: string, older = false) => apply(s, a, SAM, ctx({ once: `sam:${id}`, newId: seededIds(id), ...(older ? { older: true } : {}) }));
const herWait = (id: string) => seededIds(`wait:sam:${id}`)();
const item = (s: Store, name: string) => s.house.find((h) => h.name === name && !h.gone)!;
const OATS = "4006381333931", MILK = "0012345678905", PASTA = "0036000291452";
const changed = (e: unknown) => (e as { code?: number }).code === 409;

test("whoever renames last sets the barcode's name: a family rename of a name a person gave is the house's now, and says so", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Whole milk", code: MILK, how: "level" });
  const m = item(s, "Whole milk");
  const r = run(s, { kind: "house.change", id: m.id, rev: m.rev, name: "Oat milk" }, SAM);
  assert.equal(r.note, "Renamed. The house will call this barcode Oat milk from now on.");
  assert.deepEqual([s.codes[MILK].name, s.codes[MILK].by.by, s.codes[MILK].by.role, s.codes[MILK].from], ["Oat milk", "sam", "family", "person"]);
  // the owner renames it back: the owner's now; the family again: the family's (last one wins, every time)
  const o = item(s, "Oat milk");
  run(s, { kind: "house.change", id: o.id, rev: o.rev, name: "Milk" });
  assert.equal(s.codes[MILK].name, "Milk");
  const k = item(s, "Milk");
  assert.equal(run(s, { kind: "house.change", id: k.id, rev: k.rev, name: "Soy milk" }, SAM).note, "Renamed. The house will call this barcode Soy milk from now on.");
  assert.equal(s.codes[MILK].name, "Soy milk");
  // the next scan of it is what the family named it
  run(s, { kind: "scan", code: MILK, place: "pantry" });
  assert.ok(s.house.some((h) => !h.gone && h.name === "Soy milk" && h.place === "pantry"));
  // nothing anywhere says whose a name is
  assert.ok(!JSON.stringify(s).includes("to change"));
});

test("the whole remembered entry: a family member's change of the usual place, how it's counted or its kind is remembered too", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Penne", code: PASTA, place: "pantry" });
  const p = item(s, "Penne");
  run(s, { kind: "house.change", id: p.id, rev: p.rev, place: "freezer", how: "words", words: "half a bag", sort: "frozen" }, SAM);
  assert.deepEqual([s.codes[PASTA].name, s.codes[PASTA].place, s.codes[PASTA].how, s.codes[PASTA].sort, s.codes[PASTA].by.by], ["Penne", "freezer", "words", "frozen", "sam"]);
  // a family member's new barcode with the same code as one the house remembers: hers, now (house.add names it)
  run(s, { kind: "house.add", name: "Rigatoni", code: PASTA, place: "pantry" }, SAM);
  assert.deepEqual([s.codes[PASTA].name, s.codes[PASTA].place], ["Rigatoni", "pantry"]);
  // a change of only a printed date still keeps the remembered name (Astra 1 stands)
  const r = item(s, "Rigatoni");
  run(s, { kind: "house.change", id: r.id, rev: r.rev, useBy: "2026-12-20" });
  assert.deepEqual([s.codes[PASTA].name, s.codes[PASTA].keep], ["Rigatoni", 15]);
});

test("the older rules (a change that must land as an older owner's OS lands it): the family's rename is that one thing only, and the line says what's missing, by the owner's configured name", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Whole milk", code: MILK });
  const m = item(s, "Whole milk");
  const r = run(s, { kind: "house.change", id: m.id, rev: m.rev, name: "Oat milk" }, SAM, { older: true });
  assert.equal(r.note, "Renamed this one only. The house still calls this barcode Whole milk until Nadia's OS updates.");
  assert.equal(s.codes[MILK].name, "Whole milk");
  // with no configured name
  const k = item(s, "Oat milk");
  const r2 = apply(s, { kind: "house.change", id: k.id, rev: k.rev, name: "Soy milk" }, SAM, { ...ctx({ older: true }), owner: undefined });
  assert.match(r2.note!, /until the owner's OS updates\.$/);
});

test("past the limit the oldest remembered barcode is let go, whoever named it (the owner's are no longer kept ahead of the family's)", () => {
  const full = emptyStore();
  for (let i = 0; i < MAX.codes; i++) full.codes[`2${String(i).padStart(12, "0")}`] = { name: `Thing ${i}`, how: "count", place: "pantry", sort: "cans", keep: null, by: { by: "owner", role: "owner", at: new Date(at(SAT) - (i + 1) * 60_000).toISOString() }, from: "person" };
  const oldest = `2${String(MAX.codes - 1).padStart(12, "0")}`;
  run(full, { kind: "house.add", name: "Rice crackers", code: PASTA }, SAM);
  assert.equal(Object.keys(full.codes).length, MAX.codes);
  assert.ok(!full.codes[oldest], "the oldest went");
  assert.equal(full.codes[PASTA].name, "Rice crackers");
});

test("the same new barcode on both OSes before they met: named on the owner's OS first, her parked scan is counted under its own identity, and her name for it wins (last rename)", () => {
  const s = emptyStore();
  // the owner's OS: scanned and named Oats (nobody else's scan had arrived)
  run(s, { kind: "house.add", name: "Oats", code: OATS, place: "pantry" });
  const oats = item(s, "Oats");
  run(s, { kind: "house.gone", id: oats.id, how: "used", rev: oats.rev });
  // her copy: the same barcode, not known there, kept to be named; then named
  const scan = fromCopy(s, { kind: "scan", code: OATS, park: true, place: "pantry", did: { parked: true }, when: new Date(at(SAT)).toISOString() } as Action, "aaaaaaaaaaa1");
  const mine = s.house.find((h) => h.id === itemIdFor(herWait("aaaaaaaaaaa1")))!;
  assert.ok(mine && !mine.gone, scan.note);
  assert.deepEqual([mine.name, mine.place, mine.count], ["Oats", "pantry", 1]);
  const named = fromCopy(s, { kind: "house.add", name: "Rolled oats", code: OATS, unnamed: true, wait: herWait("aaaaaaaaaaa1"), place: "pantry", count: 2 } as Action, "aaaaaaaaaaa2");
  assert.equal(named.note, "Named. The house will call this barcode Rolled oats from now on.");
  assert.deepEqual([mine.name, mine.count, s.codes[OATS].name, s.codes[OATS].by.by], ["Rolled oats", 2, "Rolled oats", "sam"]);
  assert.equal(s.house.filter((h) => !h.gone && h.code === OATS).length, 1, "one thing, not two");
  // Let it go of a scan that was counted: said plainly
  assert.throws(() => fromCopy(s, { kind: "unnamed.drop", code: OATS, wait: herWait("aaaaaaaaaaa1") } as Action, "aaaaaaaaaaa3"), (e: any) => changed(e) && /counted already/.test(e.message));
});

test("…and when the owner's OS already has some: her scan is a thing of its own (one more in all), and her name and details go on it, the barcode's name too (fix pass 1, S-H2)", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Penne", code: PASTA, place: "pantry", count: 3 });
  fromCopy(s, { kind: "scan", code: PASTA, park: true, place: "pantry", did: { parked: true }, when: new Date(at(SAT)).toISOString() } as Action, "bbbbbbbbbbb1");
  const p = item(s, "Penne"), mine = s.house.find((h) => h.id === itemIdFor(herWait("bbbbbbbbbbb1")))!;
  assert.deepEqual([p.count, mine.name, mine.count], [3, "Penne", 1]);
  fromCopy(s, { kind: "house.add", name: "Whole wheat penne", code: PASTA, unnamed: true, wait: herWait("bbbbbbbbbbb1"), place: "freezer", count: 1 } as Action, "bbbbbbbbbbb2");
  assert.deepEqual([p.name, p.count, p.place, mine.name, mine.count, mine.place, s.codes[PASTA].name], ["Penne", 3, "pantry", "Whole wheat penne", 1, "freezer", "Whole wheat penne"]);
});

test("…both parked before they met: her scan joins the owner's waiting one, and whichever is named last names the barcode", () => {
  // her name first, the owner's press for his (now gone) waiting row after it
  const s = emptyStore();
  run(s, { kind: "scan", code: OATS, park: true, place: "pantry" });
  const his = waitOf(s.unnamed[0]);
  fromCopy(s, { kind: "scan", code: OATS, park: true, place: "pantry", did: { parked: true }, when: new Date(at(SAT)).toISOString() } as Action, "ccccccccccc1");
  assert.equal(s.unnamed.length, 1, "never a second waiting row");
  fromCopy(s, { kind: "house.add", name: "Steel cut oats", code: OATS, unnamed: true, wait: herWait("ccccccccccc1"), place: "pantry" } as Action, "ccccccccccc2");
  assert.equal(s.unnamed.length, 0);
  const t = item(s, "Steel cut oats");
  assert.equal(t.id, itemIdFor(herWait("ccccccccccc1")), "the id her copy showed");
  assert.equal(s.codes[OATS].name, "Steel cut oats");
  // the owner names his row after that (an older page; a few minutes later): it lands on the same thing, as a rename,
  // and wins
  const r = run(s, { kind: "house.add", name: "Oats", code: OATS, unnamed: true, wait: his, place: "pantry" } as Action, OWNER, { nowMs: at(SAT) + 300_000 });
  assert.equal(r.id, t.id);
  assert.deepEqual([t.name, s.codes[OATS].name, s.house.filter((h) => !h.gone).length], ["Oats", "Oats", 1]);

  // the owner's name first, hers after it
  const u = emptyStore();
  run(u, { kind: "scan", code: OATS, park: true, place: "pantry" });
  const w = waitOf(u.unnamed[0]);
  fromCopy(u, { kind: "scan", code: OATS, park: true, place: "pantry", did: { parked: true }, when: new Date(at(SAT)).toISOString() } as Action, "ddddddddddd1");
  run(u, { kind: "house.add", name: "Oats", code: OATS, unnamed: true, wait: w, place: "pantry" } as Action);
  fromCopy(u, { kind: "house.add", name: "Rolled oats", code: OATS, unnamed: true, wait: herWait("ddddddddddd1"), place: "pantry" } as Action, "ddddddddddd2");
  assert.deepEqual(u.house.filter((h) => !h.gone).map((h) => h.name), ["Rolled oats"]);
  assert.equal(u.codes[OATS].name, "Rolled oats");

  // her Let it go of her own scan leaves the owner's waiting one waiting
  const v = emptyStore();
  run(v, { kind: "scan", code: OATS, park: true, place: "pantry" });
  fromCopy(v, { kind: "scan", code: OATS, park: true, place: "pantry", did: { parked: true }, when: new Date(at(SAT)).toISOString() } as Action, "eeeeeeeeeee1");
  fromCopy(v, { kind: "unnamed.drop", code: OATS, wait: herWait("eeeeeeeeeee1") } as Action, "eeeeeeeeeee2");
  assert.equal(v.unnamed.length, 1, "the owner's scan still waits");
  assert.ok(!v.unnamed[0].aka?.length);
});

test("her scan that made one from what the house remembers, renamed meanwhile, is added under the name the house has now; a different kind of thing is still refused", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Oats", code: OATS, place: "pantry" });
  const did = { added: true, name: "Oats", how: "count", place: "pantry", sort: s.codes[OATS].sort } as const;
  const o = item(s, "Oats");
  run(s, { kind: "house.change", id: o.id, rev: o.rev, name: "Rolled oats" });
  run(s, { kind: "house.gone", id: o.id, how: "used", rev: item(s, "Rolled oats").rev });
  fromCopy(s, { kind: "scan", code: OATS, did } as Action, "fffffffffff1");
  assert.deepEqual(s.house.filter((h) => !h.gone).map((h) => h.name), ["Rolled oats"]);
  // kept by level in the fridge by now: that's something else, so it's refused as before (review M3)
  const t = emptyStore();
  run(t, { kind: "house.add", name: "Iced tea", code: PASTA, how: "level", place: "fridge" });
  const tea = item(t, "Iced tea");
  run(t, { kind: "house.gone", id: tea.id, how: "used", rev: tea.rev });
  assert.throws(() => fromCopy(t, { kind: "scan", code: PASTA, did: { added: true, name: "Penne", how: "count", place: "pantry", sort: "grains" } } as Action, "fffffffffff2"), changed);
});

test("by the older rules her parked scan that met a barcode named meanwhile is still refused, as an older owner's OS refuses it", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Oats", code: OATS, place: "pantry" });
  assert.throws(() => fromCopy(s, { kind: "scan", code: OATS, park: true, did: { parked: true } } as Action, "ggggggggggg1", true), (e: any) => changed(e) && /changed meanwhile/.test(e.message));
  assert.equal(item(s, "Oats").count, 1);
});
