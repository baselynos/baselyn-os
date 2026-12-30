// The helper panel in the PDF editor. The route (server/office-pdf-helper.ts) against the real server, with Mira as the
// only helper that works (a stand-in Hermes; Codex and Claude stand-ins signed out): the owner's only, the PDF's words,
// one page's words or the form's fields in the prompt as the action needs, the caps (refused, or cut and said), a fill
// read strictly (only the fields sent), redaction suggestions only when they're words of the PDF, and one line in the
// activity log with none of the PDF's words. The panel's part with no DOM (src/office/pdf/helper.ts) and the fill worked
// out by the save itself (ops.ts previewFill, round 21: the save's steps run on a copy; office-pdf-fillpreview holds it to
// what a save keeps): every field before and after, refusals with their reasons, the totals it changes, nothing written.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { PDFDocument, PDFName, PDFString } from "@cantoo/pdf-lib";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { FIELDS_MAX, PAGE_MAX, TEXT_MAX, docText, parseFill, parseRedact } from "../src/office/pdf/helper.ts";
import { previewFill } from "../src/office/pdf/ops.ts";
import { mentionsByteRange as hasSignature } from "../src/office/pdf/pdfsyntax.ts"; // (signapi.ts hasSignature, which needs the browser's api module)

const FAKE = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
const MIRA_KEY = "hermes-default-" + "m".repeat(24);
let box: Box, srv: ChildProcess, hermes: Server, api: ReturnType<typeof client>;
const asked: { system: string; prompt: string }[] = [];
const WORDS = "— Page 1 —\nApplication for a parking permit. Name: Ada Quill. Phone 555-0100. Plate 7ABC123.";

before(async () => {
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      let s = ""; for await (const c of req) s += c;
      const m = JSON.parse(s).messages, p: string = m[1].content;
      asked.push({ system: m[0].content, prompt: p });
      const text = /TASK: Fill this form/.test(p) ? 'Here you are:\n```json\n{"name": "Ada Quill", "agree": true, "when": "2026-10-12", "total": "9", "nope": "x", "count": 3}\n```'
        : /TASK: Find what in this PDF/.test(p) ? '[{"text": "Ada Quill", "why": "a name"}, {"text": "555-0100", "why": "a phone number"}, {"text": "Grace Hopper", "why": "not in it"}]'
        : "A parking permit application for Ada Quill.";
      return res.end(JSON.stringify({ model: "mira-model", choices: [{ message: { role: "assistant", content: text } }] }));
    }
    res.end(JSON.stringify({ status: "ok", data: [] }));
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  const dir = join(box.dir, "fake"); mkdirSync(dir);
  writeFileSync(join(dir, "claude.state"), "out"); writeFileSync(join(dir, "codex.state"), "out");
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] }; });
  srv = await start(box, { BWOS_CLAUDE_BIN: FAKE, BWOS_CODEX_BIN: FAKE, FAKE_SIGNIN_DIR: dir, FAKE_SIGNIN_LOG: join(box.dir, "cli-args.log"), CODEX_HOME: join(box.dir, "no-codex-home"), XAI_API_KEY: "", HERMES_KEY_DEFAULT: MIRA_KEY });
  api = client(box);
  await api.get("/os/api/signins?fresh=1");
});
after(async () => { if (srv) await stop(srv); hermes?.close(); });

const FIELDS = [{ name: "name", type: "text", label: "Name" }, { name: "agree", type: "checkbox", label: "I agree" }, { name: "when", type: "text", label: "Date", pattern: "mm/dd/yyyy", iso: true }, { name: "total", type: "text", label: "Total", calculated: true }];
const base = { name: "permit.pdf", text: WORDS, textLength: WORDS.length, pages: 1, totalPages: 1 };

test("PDF helper route: the owner's only; the PDF's words go with a question; the log names what and with whom, never the words", async () => {
  const agent = await api.raw("POST", "/os/api/office/pdf-helper", { question: "What is this?", ...base }, { authorization: `Bearer ${AGENT_KEY}` });
  assert.equal(agent.status, 403, "an agent key can't use it");
  assert.equal((await api.post("/os/api/office/pdf-helper", { via: "codex", question: "What is this?", ...base })).status, 409, "Codex signed out isn't a helper here");
  assert.equal((await api.post("/os/api/office/pdf-helper", { ...base })).status, 400, "nothing asked");
  const r = await api.post("/os/api/office/pdf-helper", { question: "What is this?", ...base });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.by, "Mira"); assert.match(r.data.text, /parking permit/);
  assert.match(asked.at(-1)!.prompt, /Application for a parking permit/); assert.match(asked.at(-1)!.system, /never sign anything/);
  assert.deepEqual(r.data.sent, { chars: WORDS.length, of: WORDS.length, pages: 1, totalPages: 1, cut: false, page: null, fields: 0 });
  const act = await api.get("/os/api/content/activity?limit=10"), line = act.data.find((x: any) => x.action === "office.helper" && /^PDF:/.test(x.detail));
  assert.ok(line, "one line in the log"); assert.match(line.detail, /with Mira in permit\.pdf/); assert.doesNotMatch(line.detail, /Ada|parking|555/, "none of the PDF's words");
});

test("PDF helper route: Explain this page sends that page only; the form's actions send the fields; a long PDF is cut and says so; the caps refuse", async () => {
  const p = await api.post("/os/api/office/pdf-helper", { action: "page", name: "permit.pdf", page: { n: 2, text: "Page two's words." } });
  assert.equal(p.status, 200); assert.match(asked.at(-1)!.prompt, /PAGE 2 OF THE PDF[\s\S]*Page two's words/); assert.doesNotMatch(asked.at(-1)!.prompt, /^THE PDF \(/m, "not the whole PDF");
  const f = await api.post("/os/api/office/pdf-helper", { action: "form", ...base, fields: FIELDS });
  assert.equal(f.status, 200); assert.match(asked.at(-1)!.prompt, /THE FORM'S FIELDS[\s\S]*"label":"Date"/);
  assert.equal((await api.post("/os/api/office/pdf-helper", { action: "form", ...base })).status, 400, "no fields: Find fields first");
  assert.equal((await api.post("/os/api/office/pdf-helper", { action: "fill", ...base, fields: FIELDS })).status, 400, "a fill needs what to fill in");
  assert.equal((await api.post("/os/api/office/pdf-helper", { action: "page", page: { n: 1, text: "x".repeat(PAGE_MAX + 1) } })).status, 400);
  assert.equal((await api.post("/os/api/office/pdf-helper", { action: "form", ...base, fields: Array.from({ length: FIELDS_MAX + 1 }, (_, i) => ({ name: `f${i}`, type: "text", label: "" })) })).status, 400);
  const long = "w ".repeat(TEXT_MAX), cut = await api.post("/os/api/office/pdf-helper", { question: "Summary?", name: "long.pdf", text: long.slice(0, TEXT_MAX), textLength: long.length, pages: 30, totalPages: 80 });
  assert.equal(cut.status, 200); assert.match(cut.data.note, /only the first 30 of 80 pages went/); assert.equal(cut.data.sent.cut, true);
});

test("PDF helper route: a fill comes back as values for the fields sent only, the rest named; redaction suggestions only when they're words of the PDF", async () => {
  const r = await api.post("/os/api/office/pdf-helper", { action: "fill", question: "I'm Ada Quill and I agree; date it today", ...base, fields: FIELDS });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.values, { name: "Ada Quill", agree: true, when: "2026-10-12", total: "9" });
  assert.deepEqual(r.data.unknown, ["nope", "count"]);
  assert.match(asked.at(-1)!.prompt, /Never fill a signature field, a read-only field or a worked-out/);
  const x = await api.post("/os/api/office/pdf-helper", { action: "redact", ...base });
  assert.equal(x.status, 200, JSON.stringify(x.data));
  assert.deepEqual(x.data.items.map((i: any) => i.text), ["Ada Quill", "555-0100"]); assert.equal(x.data.dropped, 1, "Grace Hopper isn't in it");
});

test("the panel's readers: the words cut on a page's end; a fill read strictly; redaction suggestions checked against the words", () => {
  const d = docText(["one two", "three", "four"], 40);
  assert.equal(d.pages, 2); assert.equal(d.total, 3); assert.equal(d.cut, true); assert.match(d.text, /— Page 1 —\none two\n— Page 2 —\nthree/);
  assert.equal(docText(["a", "b"]).cut, false);
  assert.deepEqual(parseFill('{"a": "x", "b": false, "c": ["1", "2"], "d": 4, "e": {"x": 1}, "zz": "q"}', ["a", "b", "c", "d", "e"]), { values: { a: "x", b: false, c: ["1", "2"], d: "4" }, unknown: ["e", "zz"] });
  assert.ok("problem" in parseFill("I filled it in for you!", ["a"]));
  const r = parseRedact('```json\n[{"text":"ADA quill"},{"text":"Bob"},"7ABC123",{"text":"Ada Quill"}]\n```', WORDS);
  assert.ok(!("problem" in r)); if (!("problem" in r)) { assert.deepEqual(r.items.map((i) => i.text), ["ADA quill", "7ABC123"]); assert.equal(r.dropped, 1); }
});

/** A permit form: name, a date field (mm/dd/yyyy), an agreement box, a read-only reference, a total worked out from
 *  two counts, and two radio buttons sharing a state. */
async function permit(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 400]), f = doc.getForm();
  f.createTextField("name").addToPage(p, { x: 20, y: 340, width: 200, height: 18 });
  const when = f.createTextField("when"); when.addToPage(p, { x: 20, y: 310, width: 120, height: 18 });
  const js = (code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
  when.acroField.dict.set(PDFName.of("AA"), doc.context.obj({ F: js('AFDate_FormatEx("mm/dd/yyyy");'), K: js('AFDate_KeystrokeEx("mm/dd/yyyy");') }));
  f.createCheckBox("agree").addToPage(p, { x: 20, y: 280, width: 12, height: 12 });
  const ref = f.createTextField("ref"); ref.setText("R-1"); ref.enableReadOnly(); ref.addToPage(p, { x: 20, y: 250, width: 80, height: 18 });
  for (const [i, n] of ["a", "b", "total"].entries()) f.createTextField(n).addToPage(p, { x: 200, y: 280 - i * 30, width: 60, height: 18 });
  f.getTextField("a").setText("2"); f.getTextField("b").setText("3");
  f.getTextField("total").acroField.dict.set(PDFName.of("AA"), doc.context.obj({ C: js('AFSimple_Calculate("SUM", new Array ("a", "b"));') }));
  return doc.save();
}
test("a fill worked out by the save itself: each field before and after, written its own way; refusals with reasons; the totals it changes; nothing written; a signed PDF refused", async () => {
  const src = await permit(), copy = src.slice(), edits = (form: Record<string, unknown>) => ({ pages: null, objects: [], form }) as never;
  const pv = await previewFill(src, edits({ b: "4" }), { name: "Ada Quill", when: "2026-10-12", agree: true, ref: "R-2", total: "99", a: "10" });
  const row = (n: string) => pv.rows.find((r) => r.name === n)!;
  assert.deepEqual([row("name").before, row("name").after, row("name").value], ["", "Ada Quill", "Ada Quill"]);
  assert.deepEqual([row("when").after, row("when").value], ["10/12/2026", "10/12/2026"], "an ISO date written in the field's own pattern (pdf.fill's path)");
  assert.deepEqual([row("agree").before, row("agree").after, row("agree").value], ["not ticked", "ticked", true]);
  assert.match(row("ref").refused ?? "", /read-only/); assert.equal(row("ref").value, undefined);
  assert.match(row("total").refused ?? "", /worked out from other fields/);
  assert.deepEqual(pv.calculated, [{ name: "total", before: "6", after: "14", beforeRed: false, afterRed: false }], "the form as it is on screen (b = 4), then a = 10: the total from 6 to 14");
  assert.deepEqual(pv.blocked, []);
  const again = await previewFill(src, edits({}), { name: "" });
  assert.equal(again.rows[0].same, true, "a field already so");
  assert.deepEqual(src, copy, "nothing written into the PDF it was given");
  // a signed PDF: never (and the editor's own gate, hasSignature, sees it too)
  const sd = await PDFDocument.load(src); sd.getForm().acroForm.dict.set(PDFName.of("SigFlags"), sd.context.obj(3));
  sd.context.register(sd.context.obj({ Type: "Sig", Filter: "Adobe.PPKLite", ByteRange: [0, 10, 20, 10], Contents: PDFString.of("x") }));
  const signed = await sd.save();
  await assert.rejects(previewFill(signed, edits({}), { name: "x" }), /digitally signed: the helper never fills/);
  assert.equal(hasSignature(signed), true); assert.equal(hasSignature(src), false);
});
