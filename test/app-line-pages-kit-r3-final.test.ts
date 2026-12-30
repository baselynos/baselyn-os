// The phone-page kit's form after a scan, the final fix pass (server/app-line/pages/kit.ts, docs/PAGE-SCAN.md §9.2),
// with a made-up page and a stand-in file store, no server:
// - B1: a Confirm whose receipt is gone (ten minutes, the OS restarted) never says "scan it again" (that counts the
//   package twice): the page's own words and a link to finish where the thing is.
// - B2: a field that comes back exactly as the form SHOWED it (the phone is sent words without emoji) is unchanged, and
//   the page's handler never sees it.
// - B3: identical Confirms at once share one outcome (the handler runs once); a first Confirm clears only the very
//   camera repeat entry that issued its form, and only while that entry is still the one in place.
// - B4: an explicitly empty choice is refused for a field that showed a choice; one that showed none may stay empty.
// Nothing here is real.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, mock, test } from "node:test";
import type { PageDoc, PageForm } from "../server/app-line/protocol/messages.ts";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
configure(box, (cfg) => {
  cfg.instance = { product: "Sample OS", owner: "Alex" };
  cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }] };
  cfg.features = { appLine: true };
  cfg.jot = { timezone: "America/Los_Angeles" };
});
useSandbox(box);
after(() => rmSync(box.dir, { recursive: true, force: true }));
const rejects = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));

const formFor = (row: string): PageForm => ({
  act: "details", row, title: "Lantern oats 🌾, new. In the pantry.", note: "Fix anything that's off.",
  fields: [
    { kind: "text", key: "name", label: "What it is", value: "Lantern oats 🌾", max: 60, required: true },
    { kind: "choice", key: "how", label: "Kept by", options: [{ value: "count", label: "How many" }, { value: "level", label: "How full" }], value: "count" },
    { kind: "count", key: "count", label: "How many", value: 1, min: 1, max: 99, show: { key: "how", is: "count" } },
    { kind: "date", key: "useBy", label: "Best by", guess: "about Sat Dec 12", hint: "As it's printed, like Dec 9" },
    { kind: "choice", key: "place", label: "Where", options: [{ value: "pantry", label: "Pantry" }, { value: "fridge", label: "Fridge" }] },
    { kind: "text", key: "note", label: "Note (optional)", value: "the 🌶 one", max: 80 },
  ],
  confirm: "Confirm", skip: "Skip",
});

async function kit(opts: { lost?: boolean } = {}) {
  const { definePage, doc: page, makePages, scan } = await import("../server/app-line/pages/kit.ts");
  const sent = new Map<string, () => Buffer | string>();
  const files = {
    download: (_owner: string, get: () => Buffer | string) => { const id = "s" + (sent.size + 1); sent.set(id, get); return id; },
    catalogReference: async () => null,
    pageText: (key: string, title: string) => ({ ref: "ref-" + key, name: title, kind: "note" as const, size: 0, where: "" }),
    smallReference: () => null,
  };
  let scans = 0, gate: Promise<void> | null = null;
  const confirmed: Record<string, string>[] = [];
  const jot = definePage({
    area: "jot",
    actions: { code() { scans++; return { say: "Lantern oats, new. In the pantry.", form: formFor(`thing|t${scans}|1`) }; } },
    forms: { async details(_ctx, act) { if (gate) await gate; confirmed.push(act.fields!); return { say: "Saved." }; } },
    ...(opts.lost === false ? {} : { formLost: (_ctx: unknown, act: { row?: string }) => ({ say: "That form was open too long, so nothing in it was saved. Finish it on its page.", link: { title: "Lantern oats", body: "Open it to finish", path: `thing/${(act.row ?? "").split("|")[1]}` } }) }),
    page: () => page("Jot", [scan("code", "Scan a barcode")]),
  });
  const pages = makePages([jot], files);
  const signal = new AbortController().signal;
  const open = async (request: Record<string, unknown>, device = "phone-1") => JSON.parse(String(sent.get((await pages.open({ area: "jot", can: ["scan", "details"], ...request }, device, signal)).transfer)!())) as PageDoc;
  const confirm = (row: string, fields: Record<string, string>) => open({ act: { id: "details", row, fields } });
  return { open, confirm, confirmed, scans: () => scans, hold: () => { let go!: () => void; gate = new Promise((r) => { go = r; }); return () => { gate = null; go(); }; } };
}
/** Every field as the phone was shown it (what it sends back untouched). */
const asShown = (form: PageForm) => Object.fromEntries(form.fields.map((f) => [f.key, "value" in f && f.value !== undefined ? String(f.value) : ""]));

test("B2 (Astra H5): a field sent back as it was shown is unchanged: the handler sees only what the person changed", async () => {
  const { open, confirm, confirmed } = await kit();
  const scanned = await open({ act: { id: "code", text: "4006381333931" } });
  const form = scanned.form!;
  assert.equal((form.fields[0] as { value?: string }).value?.trim(), "Lantern oats", "the phone is shown the name without its emoji");
  await confirm(form.row, { ...asShown(form), how: "level" });
  assert.deepEqual(confirmed, [{ how: "level" }], "the name and the note came back as shown: left out");
});

test("B4 (Sol 11, Astra L2): an explicitly empty choice is refused where the form showed one; empty stays empty where it showed none", async () => {
  const { open, confirm, confirmed } = await kit();
  const form = (await open({ act: { id: "code", text: "4006381333931" } })).form!;
  await rejects(confirm(form.row, { ...asShown(form), how: "" }), "failed", /^Pick one of the choices for kept by\.$/);
  assert.equal(confirmed.length, 0);
  await confirm(form.row, { ...asShown(form), place: "", count: "2" });
  assert.deepEqual(confirmed, [{ count: "2" }]);
});

test("B3 (Sol 12, Astra L2): the same Confirm twice at once runs once and both get its answer", async () => {
  const { open, confirm, confirmed, hold } = await kit();
  const form = (await open({ act: { id: "code", text: "4006381333931" } })).form!;
  const go = hold();
  const fields = { ...asShown(form), count: "3" };
  const both = Promise.all([confirm(form.row, fields), confirm(form.row, fields)]);
  await new Promise((r) => setTimeout(r, 30));
  go();
  const [a, b] = await both;
  assert.deepEqual([a.say, b.say, confirmed.length], ["Saved.", "Saved.", 1]);
  // a different Confirm after it was saved never says to scan again (that would count it twice)
  await rejects(confirm(form.row, { ...fields, count: "4" }), "failed", /^That was saved already\. Open it on its page to change it again\.$/);
});

test("B3 (Astra H4): an older form's Confirm clears only the camera entry that issued it, never a newer scan's", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    const { open, confirm, scans } = await kit();
    const first = (await open({ act: { id: "code", text: "4006381333931" } })).form!;
    mock.timers.tick(3000);
    // the same barcode a while later: a scan of its own, with a form of its own
    await open({ act: { id: "code", text: "4006381333931" } });
    assert.equal(scans(), 2);
    // the first form's Confirm now: the newer scan's repeat guard stays, so the camera seeing it again counts nothing
    await confirm(first.row, { ...asShown(first), count: "2" });
    await open({ act: { id: "code", text: "4006381333931" } });
    assert.equal(scans(), 2, "a repeat of the newer scan is still a repeat");
  } finally { mock.timers.reset(); }
});

test("B1 (Sol 3): a Confirm past ten minutes is never told to scan again: the page's words and a link to finish there", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    const { open, confirm, confirmed } = await kit();
    const form = (await open({ act: { id: "code", text: "4006381333931" } })).form!;
    mock.timers.tick(10 * 60_000 + 1);
    const late = await confirm(form.row, { ...asShown(form), note: "top shelf" });
    assert.equal(late.say, "That form was open too long, so nothing in it was saved. Finish it on its page.");
    assert.deepEqual(late.blocks[0], { kind: "card", title: "Lantern oats", body: "Open it to finish", open: { path: "thing/t1" } });
    assert.equal(confirmed.length, 0, "nothing saved");
    // a page with no words of its own for it still never says to scan again
    const plain = await kit({ lost: false });
    const f2 = (await plain.open({ act: { id: "code", text: "4006381333931" } })).form!;
    mock.timers.tick(10 * 60_000 + 1);
    await rejects(plain.confirm(f2.row, asShown(f2)), "failed", /^That form was open too long, so nothing in it was saved\. Open the page again to finish\.$/);
  } finally { mock.timers.reset(); }
});

test("Neon S3, N3: a field's own words: no doubled 'is', and the date as it's printed, like Dec 9 or 12/9", async () => {
  const { open, confirm } = await kit();
  const form = (await open({ act: { id: "code", text: "4006381333931" } })).form!;
  await rejects(confirm(form.row, { ...asShown(form), name: "x".repeat(61) }), "failed", /^What it is: use 60 letters at most\.$/);
  await rejects(confirm(form.row, { ...asShown(form), useBy: "9".repeat(41) }), "failed", /^Type the date as it's printed, like Dec 9 or 12\/9\.$/);
});
