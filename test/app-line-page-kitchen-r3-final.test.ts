// The Kitchen phone page, round three's final fix pass (server/app-line/pages/kitchen.ts), against throwaway OSes with
// a made-up family's kitchen (test/phone-pages/kitchen.ts):
// - B1 (Sol 3): a form after a scan whose receipt is gone (the OS restarted) never says to scan again (that counts the
//   package twice): it says what happened and links to the thing's own page, or the waiting list, to finish there.
// - B2 (Astra H5): Confirm with the name and the note sent back as the phone was shown them (no emoji) renames nothing,
//   rewrites no note and approves no looked-up name.
// - B4: an explicitly empty "keep track of it by" is refused.
// - Neon: clearing a thing's note on the phone takes it off; "since you opened this page".
// Nothing here is real.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { phone, type Phone } from "./phone-pages/demo.ts";
import { demo } from "./phone-pages/kitchen.ts";
import type { PageForm } from "../server/app-line/protocol/messages.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const NEXT = ["scan", "details", "slide"];
const file = () => join(os.box.dir, "data", "kitchen.json");
const store = () => JSON.parse(readFileSync(file(), "utf8"));
const refused = (run: Promise<unknown>, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === "failed" && (!say || say.test(error.message)));
const asShown = (form: PageForm) => Object.fromEntries(form.fields.map((f) => [f.key, "value" in f && f.value !== undefined ? String(f.value) : ""]));

test("B1 (Sol 3): after a real restart, a form for a thing already added links to its page and counts nothing again", async () => {
  // the spaghetti is in the pantry: scanned into the fridge it's a new lot of one, with a form
  const scanned = await os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: "scan", text: "0036000291452" } });
  const f = scanned.form!;
  assert.match(f.row, /^item\|/);
  const id = f.row.split("|")[1];
  await os.restart();
  const late = await os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: f.act, row: f.row, fields: { ...asShown(f), note: "Top shelf" } } });
  assert.doesNotMatch(late.say ?? "", /scan/i, "never 'scan it again': that would count it twice");
  assert.equal(late.say, "That form was open too long, so nothing in it was saved. Spaghetti is in the house already: open it to finish there.");
  assert.deepEqual([late.blocks[0].kind, (late.blocks[0] as any).open], ["card", { path: `house/item/${id}` }]);
  const lot = store().house.find((h: any) => h.id === id);
  assert.deepEqual([lot.count, lot.note], [1, undefined], "nothing changed, nothing counted again");
  // the link opens its page, where the note can be added
  const page = await os.page("kitchen", { path: `house/item/${id}` });
  assert.equal(page.title, "Spaghetti");
});

test("B1 (Sol 3): after a real restart, a form for a waiting scan links to the waiting list, and the scan still waits", async () => {
  const scanned = await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: "scan", text: "0074312345678" } });
  const f = scanned.form!;
  assert.match(f.row, /^unnamed\|/);
  await os.restart();
  const late = await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: f.act, row: f.row, fields: { ...asShown(f), name: "Lantern granola" } } });
  assert.equal(late.say, "That form was open too long, so nothing in it was saved. The scan still waits for a name: open the waiting list to name it.");
  assert.deepEqual([late.blocks[0].kind, (late.blocks[0] as any).open], ["card", { path: "house/waiting" }]);
  assert.ok(store().unnamed.some((u: any) => u.code === "0074312345678"), "still waiting, nothing added");
  assert.ok(!store().house.some((h: any) => h.name === "Lantern granola"));
});

test("B2 (Astra H5): Confirm with the name and note as the phone was shown them renames nothing and approves nothing", async () => {
  const OATS = "4006381333931";
  const s = store();
  const add = await os.owner.post("/os/api/family/kitchen/do", { kind: "house.add", name: "Oats 🌾", code: OATS, how: "level", place: "pantry", note: "the 🌶️ one" });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  // its barcode's name came from the outside lookup and nobody has said it's right
  const now = store();
  now.codes[OATS].from = "lookup";
  writeFileSync(file(), JSON.stringify(now));
  assert.ok(s);
  const scanned = await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: "scan", text: OATS } });
  const f = scanned.form!;
  const shownName = (f.fields.find((x) => x.key === "name") as { value?: string }).value ?? "";
  assert.doesNotMatch(shownName, /🌾/, "the phone is shown it without the emoji");
  await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: f.act, row: f.row, fields: { ...asShown(f), level: "half" } } });
  const after = store(), h = after.house.find((x: any) => x.code === OATS && !x.gone);
  assert.deepEqual([h.name, h.note, h.level], ["Oats 🌾", "the 🌶️ one", "half"]);
  assert.equal(after.codes[OATS].from, "lookup", "a name sent back unchanged approves nothing");
});

test("B4 (Sol 11): an explicitly empty way of keeping track is refused; left as shown it's how many", async () => {
  const scanned = await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: "scan", text: "0012000161155" } });
  const f = scanned.form!;
  await refused(os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: f.act, row: f.row, fields: { ...asShown(f), name: "Seltzer", how: "" } } }), /^Pick one of the choices for keep track of it by\.$/);
  assert.ok(store().unnamed.some((u: any) => u.code === "0012000161155"), "nothing saved");
});

test("Neon S2: clearing a thing's note on the phone takes it off", async () => {
  const milk = store().house.find((h: any) => h.name === "Whole milk" && !h.gone);
  const noted = await os.page("kitchen", { path: `house/item/${milk.id}`, act: { id: `note~${milk.id}~${milk.rev}`, text: "Top shelf" } });
  assert.equal(noted.say, "Saved.");
  const m2 = store().house.find((h: any) => h.id === milk.id);
  assert.equal(m2.note, "Top shelf");
  const cleared = await os.page("kitchen", { path: `house/item/${milk.id}`, act: { id: `note~${milk.id}~${m2.rev}`, text: "" } });
  assert.equal(cleared.say, "Note taken off.");
  assert.equal(store().house.find((h: any) => h.id === milk.id).note, undefined);
});

test("Neon N2: picks that changed say so in plain words (a press racing a pick: the kit's own check usually answers first)", () => {
  const src = readFileSync(join(import.meta.dirname, "..", "server", "app-line", "pages", "kitchen.ts"), "utf8");
  assert.doesNotMatch(src, /since this page was drawn/);
  assert.equal(src.match(/Your picks changed since you opened this page\. Look again\./g)?.length, 2);
});

test("Neon S1, N1: on a family copy, an owner's OS with no name of its own starts its sentence with a capital, and a batch's Undo says they stay as they are now", async () => {
  const { copyDemo } = await import("./phone-pages/kitchen.ts");
  // a copy whose owner's OS sent no name, and keeps a batch's one Undo but no notes
  const copy = await phone({ ...copyDemo, seed(box) {
    copyDemo.seed!(box);
    const f = join(box.dir, "data", "kitchen-feed.json"), feed = JSON.parse(readFileSync(f, "utf8"));
    writeFileSync(f, JSON.stringify({ ...feed, owner: "", has: ["batch"] }), { mode: 0o600 });
  } });
  try {
    const herDo = (a: unknown) => copy.owner.post("/os/api/family/kitchen/do", a);
    const v = (await copy.owner.get("/os/api/family/kitchen")).data;
    const beef = v.house.find((h: any) => h.name === "Ground beef");
    const no = await herDo({ kind: "house.change", id: beef.id, rev: beef.rev, note: "The one on top" });
    assert.equal(no.status, 409);
    assert.equal(no.data.error, "The owner's OS needs its update before a note can be saved from here. Save it without the note, or try again later.");
    const three = ["Lettuce", "Broccoli", "Tortillas"].map((n) => v.house.find((h: any) => h.name === n && !h.gone));
    const used = await herDo({ kind: "house.batch", do: "used", items: three.map((h: any) => ({ id: h.id, rev: h.rev })) });
    assert.equal(used.status, 200, JSON.stringify(used.data));
    const b = used.data.view.lastBatch;
    for (const h of b.items.slice(0, 2)) assert.equal((await herDo({ kind: "house.back", id: h.id, mark: h.mark })).status, 200);
    const back = await herDo({ kind: "house.unbatch", batch: b.id, items: b.items });
    assert.equal(back.data.note, "1 back in the house. 2 were changed since, so they stay as they are now.");
  } finally { await copy.stop(); }
});
