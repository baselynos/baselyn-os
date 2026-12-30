// The phone-page kit's round-three pieces by themselves (server/app-line/pages, docs/PAGE-SCAN.md §9 and §10), with a
// made-up page and a stand-in file store, no server: a small form after a scan ("details") and a slide on a row
// ("slide"), each sent only to an app that names its word in `can`; build 9 (`can: ["scan"]`) and older get exactly
// what they got before. A form's Confirm reaches only the page's form handler, only from an app that draws forms. A
// repeat of the same scan gets the first answer whole, form and all. Nothing here is real.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, test } from "node:test";
import { checkInput, formOk } from "../server/app-line/pages/doc.ts";
import type { PageDoc, PageForm } from "../server/app-line/protocol/messages.ts";
import { problems } from "./phone-pages/check.ts";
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

const FORM: PageForm = {
  act: "details", row: "thing|t1|1", title: "Lantern oats, new. In the pantry.", note: "Fix anything that's off.",
  fields: [
    { kind: "text", key: "name", label: "What it is", value: "Lantern oats", max: 60, required: true },
    { kind: "choice", key: "how", label: "Kept by", options: [{ value: "count", label: "How many" }, { value: "level", label: "How full" }], value: "count" },
    { kind: "count", key: "count", label: "How many", value: 1, min: 1, max: 99, show: { key: "how", is: "count" } },
    { kind: "date", key: "useBy", label: "Best by", guess: "about Sat Dec 12", hint: "As it's printed, like Dec 9" },
  ],
  confirm: "Confirm", skip: "Skip",
};

async function kit() {
  const { definePage, doc: page, makePages, scan, row } = await import("../server/app-line/pages/kit.ts");
  const sent = new Map<string, () => Buffer | string>();
  const files = {
    download: (_owner: string, get: () => Buffer | string) => { const id = "s" + (sent.size + 1); sent.set(id, get); return id; },
    catalogReference: async () => null,
    pageText: (key: string, title: string) => ({ ref: "ref-" + key, name: title, kind: "note" as const, size: 0, where: "" }),
    smallReference: () => null,
  };
  const scanned: string[] = [], confirmed: Record<string, string>[] = [], tossed: string[] = [];
  const jot = definePage({
    area: "jot",
    actions: {
      code(_ctx, act) { scanned.push(act.text ?? ""); return { say: "Lantern oats, new. In the pantry.", form: FORM }; },
      toss(_ctx, act) { tossed.push(act.row ?? ""); return { say: "Thrown out." }; },
    },
    forms: { details(_ctx, act) { if (act.row !== "thing|t1|1") return { say: "Someone changed it." }; confirmed.push(act.fields!); return { say: "Saved." }; } },
    page: () => page("Jot", [scan("code", "Scan a barcode"),
      row("Lantern oats", { id: "t1", actions: [{ id: "toss", label: "Thrown out", look: "red", confirm: "Throw out Lantern oats?" }], slide: "toss" }),
      row("Millbrook tea", { id: "t2", actions: [{ id: "toss", label: "Thrown out" }], slide: "nothing-here" })]),
  });
  const pages = makePages([jot], files);
  const signal = new AbortController().signal;
  const open = async (request: Record<string, unknown>, device = "phone-1") => JSON.parse(String(sent.get((await pages.open({ area: "jot", ...request }, device, signal)).transfer)!())) as PageDoc;
  return { pages, open, signal, scanned, confirmed, tossed };
}

test("build 9 (can scan) and older: no slide and no form, the same page and answer as before", async () => {
  const { open } = await kit();
  for (const can of [undefined, ["scan"]]) {
    const p = await open({ ...(can ? { can } : {}) });
    assert.ok(p.blocks.every((b) => !("slide" in b)), "no slide");
    assert.deepEqual(problems(p), [], "build 9 draws it whole by its own rules");
  }
  const scan = await open({ can: ["scan"], act: { id: "code", text: "4006381333931" } });
  assert.equal(scan.say, "Lantern oats, new. In the pantry.");
  assert.equal(scan.form, undefined, "no form for an app that didn't say it draws one");
  assert.deepEqual(problems(scan), []);
});

test("an app that says details gets the form after a scan; a repeat a moment later gets the first answer whole and isn't done twice", async () => {
  const { open, scanned } = await kit();
  const a = await open({ can: ["scan", "details"], act: { id: "code", text: "4006381333931" } });
  assert.deepEqual(a.form, FORM);
  assert.deepEqual(problems(a, false, ["scan", "details"]), []);
  const again = await open({ can: ["scan", "details"], act: { id: "code", text: "4006381333931" } });
  assert.deepEqual([again.say, again.form], [a.say, FORM]);
  assert.equal(scanned.length, 1);
  // fast mode: the same app leaves "details" out of `can` for that scan, and gets the line alone
  const fast = await open({ can: ["scan"], act: { id: "code", text: "0012345678905" } });
  assert.equal(fast.form, undefined);
  // fix 1 (Sol L1): a fast scan, then the same code with details a moment later: done once, and the form comes
  const withForm = await open({ can: ["scan", "details"], act: { id: "code", text: "0012345678905" } });
  assert.deepEqual([withForm.form, scanned.length], [FORM, 2]);
});

test("fix 1: a Confirm is only for a form this phone was sent, on this page, for this row", async () => {
  const { open, pages, signal } = await kit();
  const confirm = (device = "phone-1", path = "") => pages.open({ area: "jot", path, can: ["scan", "details"], act: { id: "details", row: "thing|t1|1", fields: { name: "Lantern rolled oats" } } }, device, signal);
  // (no receipt: never "scan it again", which would count the scan twice: final fix pass, Sol 3)
  await rejects(confirm(), "failed", /^That form was open too long, so nothing in it was saved\. Open the page again to finish\.$/);
  await open({ can: ["scan", "details"], act: { id: "code", text: "4006381333931" } });
  await rejects(confirm("phone-2"), "failed", /open too long/);
  await rejects(confirm("phone-1", "budget"), "failed", /open too long/);
  await rejects(pages.open({ area: "jot", can: ["scan"], act: { id: "details", row: "thing|t1|1", fields: { name: "x" } } }, "phone-1", signal), "failed", /out of date/);
  await rejects(pages.open({ area: "jot", can: ["details"], act: { id: "code", row: "thing|t1|1", fields: { name: "x" } } }, "phone-1", signal), "failed", /out of date/);
});

test("fix 1: the fields are checked against the form that was sent: its keys, choices, ranges and lengths; a hidden one is left out", async () => {
  const { open, pages, signal, confirmed } = await kit();
  await open({ can: ["scan", "details"], act: { id: "code", text: "4006381333931" } });
  const send = (fields: Record<string, string>) => pages.open({ area: "jot", can: ["scan", "details"], act: { id: "details", row: "thing|t1|1", fields } }, "phone-1", signal);
  await rejects(send({ name: "Oats", how: "kilos" }), "failed", /^Pick one of the choices for kept by\.$/);
  await rejects(send({ name: "Oats", how: "count", count: "120" }), "failed", /^How many is a whole number from 1 to 99\.$/);
  await rejects(send({ name: "Oats", extra: "x" }), "failed", /couldn't be read/);
  await rejects(send({ name: "x".repeat(61) }), "failed", /^What it is: use 60 letters at most\.$/);
  await rejects(send({ name: "  " }), "failed", /^Type what it is, then Confirm\.$/);
  assert.equal(confirmed.length, 0, "nothing reached the page");
  const ok = await open({ can: ["scan", "details"], act: { id: "details", row: "thing|t1|1", fields: { name: "Lantern rolled oats", how: "level", count: "2", useBy: "" } } });
  assert.equal(ok.say, "Saved.");
  // (the count hidden by How full is left out, and so is the date sent back as it was shown: final fix pass, B2)
  assert.deepEqual(confirmed, [{ name: "Lantern rolled oats", how: "level" }], "only what changed reaches the page");
});

test("fix 1 (Sol M2): a repeat of a Confirm is answered from its receipt and never touches the camera's repeat guard", async () => {
  const { open, scanned, confirmed } = await kit();
  const fields = { name: "Lantern rolled oats", how: "count", count: "1", useBy: "" };
  await open({ can: ["scan", "details"], act: { id: "code", text: "4006381333931" } });
  await open({ can: ["scan", "details"], act: { id: "details", row: "thing|t1|1", fields } });
  // Confirm readied the camera: the second package of the same barcode is a scan of its own
  await open({ can: ["scan", "details"], act: { id: "code", text: "4006381333931" } });
  assert.equal(scanned.length, 2);
  // the first Confirm again (its answer was lost), then the camera seeing the second package again: done once each
  const again = await open({ can: ["scan", "details"], act: { id: "details", row: "thing|t1|1", fields: { useBy: "", count: "1", how: "count", name: "Lantern rolled oats" } } });
  assert.equal(again.say, "Saved.");
  await open({ can: ["scan", "details"], act: { id: "code", text: "4006381333931" } });
  assert.deepEqual([scanned.length, confirmed.length], [2, 1], "nothing counted or saved twice");
  await assert.rejects(open({ can: ["scan", "details"], act: { id: "details", row: "thing|t1|1", fields: { ...fields, name: "Other" } } }), /saved already/);
});

test("a Confirm's input is checked before anything", () => {
  assert.throws(() => checkInput({ area: "jot", act: { id: "details", fields: { "bad key": "x" } } }), /form couldn't be read/);
  assert.throws(() => checkInput({ area: "jot", act: { id: "details", fields: { name: 3 } } }), /form couldn't be read/);
  assert.throws(() => checkInput({ area: "jot", act: { id: "details", fields: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, "x"])) } }), /form couldn't be read/);
  assert.deepEqual(checkInput({ area: "jot", can: ["scan", "details", "slide", "map"] }).can, ["scan", "details", "slide"]);
});

test("a slide on a row: only to an app that says slide, only when it names one of the row's buttons; pressed like that button", async () => {
  const { open, tossed } = await kit();
  const p = await open({ can: ["scan", "slide"] });
  const rows = p.blocks.filter((b) => b.kind === "row") as any[];
  assert.deepEqual(rows.map((r) => r.slide), ["toss", undefined], "a slide that names no button of the row isn't sent");
  assert.deepEqual(problems(p, false, ["scan", "slide"]), []);
  const done = await open({ can: ["scan", "slide"], act: { id: "toss", row: "t1" } });
  assert.equal(done.say, "Thrown out.");
  assert.deepEqual(tossed, ["t1"]);
});

test("a form that isn't whole is never sent", () => {
  assert.equal(formOk(FORM), true);
  assert.equal(formOk({ ...FORM, fields: [] }), false);
  assert.equal(formOk({ ...FORM, fields: [...FORM.fields, ...FORM.fields] }), false, "a key twice");
  assert.equal(formOk({ ...FORM, fields: [{ kind: "count", key: "n", label: "How many", value: 120, min: 1, max: 99 }] }), false);
  assert.equal(formOk({ ...FORM, fields: [{ kind: "choice", key: "p", label: "Where", options: [{ value: "a", label: "A" }], value: "a" }] }), false);
  assert.equal(formOk({ ...FORM, title: "" }), false);
});
