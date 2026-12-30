// PDF forms through the agent API (pdf.fields, pdf.fill), on a real OS server with an agent key, over every
// government-style form (test/office-pdf-govforms.ts) and every file of the compatibility corpus
// (test/office-pdf-corpus.ts). What it guards: an agent can fill any of them from what pdf.fields says alone (a label a
// person reads, choices with the words they show, MaxLen and comb, the format a value is written in, what's required,
// read-only or worked out), and nothing it fills that way is refused; a W-9-style form filled from JSON shows right in
// pdf.js (and PDFKit with BWOS_PDFKIT=1); what a field won't take is refused plainly, field by field, and the totals
// worked out are listed; a date field takes an ISO date from an agent and writes it its own way; and nothing about
// signing is reachable with an agent key.
process.env.BWOS_DATA ??= (await import("node:fs")).mkdtempSync(`${(await import("node:os")).tmpdir()}/bwos-agentforms-`);
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, PDFName, PDFString } from "@cantoo/pdf-lib";
import { applyEdits } from "../src/office/pdf/ops.ts";
import { AGENT_KEY, sandbox, start, stop, type Box } from "./helpers.ts";
import { GOV_FORMS } from "./office-pdf-govforms.ts";
import { holds, pdfjsSees } from "./office-pdf-govforms-check.ts";
import { corpus } from "./office-pdf-corpus.ts";
import { formatDate } from "../src/office/pdf/model.ts";

let box: Box, srv: ChildProcess;
const agent = (path: string, init: RequestInit = {}) =>
  fetch(box.base + path, { ...init, headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json", ...(init.headers ?? {}) } })
    .then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) as any }));
const post = (path: string, body: unknown) => agent(path, { method: "POST", body: JSON.stringify(body) });
const fields = (file: string) => agent(`/os/api/agent/pdf/fields?path=${encodeURIComponent(`Inbox/Bruce/${file}`)}`);
const fill = (file: string, values: Record<string, unknown>, more: Record<string, unknown> = {}) => post("/os/api/agent/pdf/fill", { path: `Inbox/Bruce/${file}`, values, ...more });
const written = (r: { data: any }) => new Uint8Array(readFileSync(join(box.library, "Inbox", "Bruce", r.data.written.name)));
type Field = { name: string; type: string; label: string; page: number; value: unknown; required: boolean; readOnly: boolean; choices?: { value: string; label: string }[]; maxLength?: number; comb?: boolean; multiline?: boolean; format?: string; calculated?: boolean; pattern?: string; iso?: boolean };

before(async () => {
  box = await sandbox();
  mkdirSync(join(box.library, "Inbox", "Bruce"), { recursive: true });
  for (const g of GOV_FORMS) writeFileSync(join(box.library, "Inbox", "Bruce", `${g.name}.pdf`), await g.build());
  for (const f of await corpus()) writeFileSync(join(box.library, "Inbox", "Bruce", `corpus-${f.name}.pdf`), f.bytes);
  srv = await start(box);
});
after(async () => { if (srv) await stop(srv); });

/** What an agent would fill a field with, knowing only what pdf.fields says about it. */
function valueFor(f: Field): unknown {
  if (f.type === "checkbox") return true;
  if (f.type === "radio" || f.type === "dropdown") return f.choices![f.choices!.length - 1].value;
  if (f.type === "list") return [f.choices![0].value];
  const fmt = f.format ?? "", n = f.maxLength;
  let v = /^date/.test(fmt) && f.pattern ? formatDate(new Date(2026, 9, 12), f.pattern)
    : /^number|^percent/.test(fmt) ? "12.5"
    : /ZIP\+4/.test(fmt) ? "900001234" : /ZIP/.test(fmt) ? "90000" : /phone/.test(fmt) ? "6195550100" : /Social Security/.test(fmt) ? "123456789"
    : f.comb ? "1234567890" : "Pat Sample";
  if (n !== undefined) v = v.slice(0, n);
  return v;
}

test("every government-style and corpus form: pdf.fields says enough to fill each field, and a fill from that alone is taken whole", { timeout: 300_000 }, async () => {
  const names = [...GOV_FORMS.map((g) => `${g.name}.pdf`), ...(await corpus()).map((f) => `corpus-${f.name}.pdf`)];
  const files = await corpus(), seen: string[] = [];
  for (const file of names) {
    const c = files.find((f) => `corpus-${f.name}.pdf` === file);
    const r = await fields(file);
    if (c?.user) { // a file that needs a password to open: said plainly, never a crash
      assert.ok(r.status >= 400 && r.status < 500 && /password/i.test(JSON.stringify(r.data)), `${file}: ${r.status} ${JSON.stringify(r.data)}`);
      continue;
    }
    assert.equal(r.status, 200, `${file}: ${JSON.stringify(r.data)}`);
    const list: Field[] = r.data.fields;
    for (const f of list) {
      assert.ok(f.label && f.label.trim(), `${file}: ${f.name} has a label`);
      assert.ok(f.page >= 1 && f.page <= r.data.pages, `${file}: ${f.name} says its page`);
      if (["radio", "dropdown", "list"].includes(f.type)) assert.ok(f.choices?.length && f.choices.every((x) => x.value && x.label), `${file}: ${f.name} lists its choices with their words`);
      if (f.comb) assert.ok(f.maxLength, `${file}: ${f.name}, a comb, says how many boxes`);
    }
    const fillable = list.filter((f) => !f.readOnly && !f.calculated && f.type !== "signature");
    if (!fillable.length) continue;
    const values = Object.fromEntries(fillable.map((f) => [f.name, valueFor(f)]));
    const out = await fill(file, values);
    if (r.data.signed) { assert.equal(out.status, 409, `${file}: a signed form is refused`); continue; }
    assert.equal(out.status, 200, `${file}: ${JSON.stringify(out.data)}`);
    assert.deepEqual(out.data.refused, [], `${file}: nothing refused when filled from what pdf.fields said`);
    assert.deepEqual([...out.data.set].sort(), Object.keys(values).sort(), `${file}: every field set`);
    // read back by pdf.js: every text value where it was put (a date written its way; a number as given)
    const back = await pdfjsSees(written(out));
    for (const f of fillable.filter((x) => x.type === "text")) assert.equal(String(back.values.get(f.name) ?? ""), values[f.name], `${file}: ${f.name} reads back in pdf.js`);
    for (const f of fillable.filter((x) => x.type === "checkbox")) assert.ok(back.on.has(f.name), `${file}: ${f.name} is on in pdf.js`);
    for (const f of fillable.filter((x) => x.type === "radio")) { // (pdf.js gives a group with /Opt its export value: the choice's words)
      const got = back.values.get(f.name), c = f.choices!.find((x) => x.value === values[f.name])!;
      assert.ok(got === c.value || got === c.label, `${file}: ${f.name} picks ${c.value} (${c.label}) in pdf.js, a group whose buttons had no appearances too (got ${got})`);
    }
    seen.push(file);
  }
  assert.ok(seen.length >= GOV_FORMS.length + 10, `filled ${seen.length} forms: ${seen.join(", ")}`);
});

test("an agent fills the W-9-style form from JSON (name, business, address, the TIN's boxes, the tax class, the date): every reader shows it right, the original untouched", async () => {
  const g = GOV_FORMS.find((x) => x.name === "gov-w9")!, before = readFileSync(join(box.library, "Inbox", "Bruce", "gov-w9.pdf"));
  const json = JSON.parse(JSON.stringify(g.fill)); // (as an agent would send it)
  const r = await fill("gov-w9.pdf", json);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.refused, []);
  assert.equal(r.data.flattened, false);
  await holds(g, new Uint8Array(before), written(r), "agent API");
  assert.deepEqual(readFileSync(join(box.library, "Inbox", "Bruce", "gov-w9.pdf")), before, "the original isn't touched");
  // flattened when asked: the values are in the page, the fields gone
  const flat = await fill("gov-w9.pdf", json, { flatten: true, name: "W-9 flat" });
  assert.equal(flat.status, 200, JSON.stringify(flat.data));
  const doc = await PDFDocument.load(written(flat));
  assert.equal(doc.getForm().getFields().length, 0);
  assert.ok((await pdfjsSees(written(flat))).drawn.join(" ").includes("Pat Q. Sample"));
});

test("pdf.fill refuses plainly, field by field (unknown, not a choice, too long for its boxes, not a date, a total), lists the totals it worked out, and sets the rest", async () => {
  const w9 = (await fields("gov-w9.pdf")).data.fields as Field[], ssn = w9.find((f) => f.name.endsWith("SSN[0].f1_11[0]"))!, date = w9.find((f) => f.name.endsWith("Date[0]"))!;
  const a = await fill("gov-w9.pdf", { "no such field": "x", [ssn.name]: "1234", [date.name]: "13/45/2026", [w9[0].name]: "Pat" });
  const why = Object.fromEntries(a.data.refused.map((x: any) => [x.name, x.why]));
  assert.match(why["no such field"], /no field by that name/);
  assert.match(why[ssn.name], /at most 3 characters \(one per box\)/);
  assert.match(why[date.name], /isn't a date written mm\/dd\/yyyy/);
  assert.deepEqual(a.data.set, [w9[0].name]);
  const b = await fill("gov-1040.pdf", { f1_12: "TX", c1_3: "9", f1_33: "1", f1_30: "100", f1_31: "5" });
  const why2 = Object.fromEntries(b.data.refused.map((x: any) => [x.name, x.why]));
  assert.match(why2.f1_12, /"TX" isn't one of its choices \(California, Nevada, Oregon\)/);
  assert.match(why2.c1_3, /"9" isn't one of its choices/);
  assert.match(why2.f1_33, /worked out from other fields/);
  assert.deepEqual(b.data.set, ["f1_30", "f1_31"]);
  assert.ok(["f1_33", "f1_35", "f1_43"].every((n) => b.data.calculated.includes(n)), `worked out: ${b.data.calculated}`);
  assert.equal((await pdfjsSees(written(b))).values.get("f1_33"), "105");
  const none = await fill("gov-w9.pdf", { "no such field": "x" });
  assert.equal(none.data.written, null, "nothing set and nothing worked out: no file");
});

test("nothing about signing is reachable with an agent key: the catalog has no such action, every signing and certificate route says no, and a signed form isn't filled", async () => {
  const cat = await agent("/os/api/agent/actions");
  assert.equal(cat.status, 200);
  const actions: { name: string; path: string }[] = cat.data.actions ?? cat.data;
  assert.ok(actions.some((a) => a.name === "pdf.fill"));
  assert.deepEqual(actions.filter((a) => /sign|cert|signature|cac|p12/i.test(`${a.name} ${a.path}`)).map((a) => a.name), []);
  for (const [method, path] of [["GET", "/os/api/office/signatures"], ["POST", "/os/api/office/signatures"], ["GET", "/os/api/office/cert"], ["POST", "/os/api/office/cert"], ["POST", "/os/api/office/cert/import"], ["POST", "/os/api/office/cert/peek"], ["POST", "/os/api/office/sign"]]) {
    const r = await agent(path, { method, ...(method === "POST" ? { body: "{}" } : {}) });
    assert.equal(r.status, 403, `${method} ${path} with an agent key: ${r.status}`);
  }
  const signed = (await corpus()).find((f) => /sign/i.test(f.name) && !f.user);
  if (signed) {
    const r = await fill(`corpus-${signed.name}.pdf`, { Name: "x" });
    assert.equal(r.status, 409, JSON.stringify(r.data));
  }
});

test("an agent gives any date field an ISO date (YYYY-MM-DD, or YYYY-MM-DDTHH:MM) and it's written the field's own way; pdf.fields says the pattern and that ISO is taken; the editor stays strict", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 300]), form = doc.getForm();
  const js = (code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
  for (const [i, [name, f]] of ([["us", "AFDate_FormatEx(\"mm/dd/yyyy\");"], ["eu", "AFDate_FormatEx(\"dd/mm/yyyy\");"], ["month", "AFDate_Format(3);"], ["stamp", "AFDate_Format(12);"], ["at", "AFTime_Format(1);"]] as const).entries()) {
    const t = form.createTextField(name); t.addToPage(p, { x: 20, y: 250 - i * 30, width: 160, height: 18 }); t.acroField.dict.set(PDFName.of("AA"), doc.context.obj({ F: js(f), K: js(f.replace("Format", "Keystroke")) }));
  }
  writeFileSync(join(box.library, "Inbox", "Bruce", "dates.pdf"), await doc.save());
  const listed = (await fields("dates.pdf")).data.fields as (Field & { pattern?: string; iso?: boolean })[];
  assert.deepEqual(listed.map((f) => [f.name, f.pattern, f.iso]), [["us", "mm/dd/yyyy", true], ["eu", "dd/mm/yyyy", true], ["month", "mm/yy", true], ["stamp", "m/d/yy h:MM tt", true], ["at", "h:MM tt", true]]);
  assert.match(listed[0].format!, /mm\/dd\/yyyy.*YYYY-MM-DD/);
  const r = await fill("dates.pdf", { us: "2026-10-12", eu: "2026-10-12", month: "2026-10-12", stamp: "2026-10-12T13:30", at: "2026-10-12T13:30" });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.deepEqual(r.data.refused, []);
  const got = (await PDFDocument.load(written(r))).getForm(), text = (n: string) => got.getTextField(n).getText();
  assert.deepEqual(["us", "eu", "month", "stamp", "at"].map(text), ["10/12/2026", "12/10/2026", "10/26", "10/12/26 1:30 pm", "1:30 pm"]);
  // the field's own way still works; a date that doesn't exist is refused, saying both ways it's taken
  const own = await fill("dates.pdf", { us: "10/12/2026", eu: "2026-02-31" });
  assert.deepEqual(own.data.set, ["us"]);
  assert.match(own.data.refused[0].why, /"2026-02-31" isn't a real date \(YYYY-MM-DD, or the field's own dd\/mm\/yyyy\)/);
  // the editor stays strict: a date is typed the field's way (its date box writes it so)
  await assert.rejects(applyEdits(new Uint8Array(readFileSync(join(box.library, "Inbox", "Bruce", "dates.pdf"))), { pages: null, objects: [], form: { us: "2026-10-12" } }), /"us" \("2026-10-12" isn't a date written mm\/dd\/yyyy\)/);
});
