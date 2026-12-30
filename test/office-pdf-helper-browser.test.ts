// The PDF helper panel in a real browser: the built UI, a real OS server on a throwaway data folder, Mira as the only
// helper that works (a stand-in Hermes that answers a fill as JSON; the Codex and Claude stand-ins signed out), a
// permit form open in the editor, headless Chrome driven over the DevTools protocol (test/cdp.ts). The preview is the
// change: the fill shows field by field (an ISO date written the field's way, a read-only field refused, a name the
// form doesn't have left out); the form changed after it was worked out, or the file opened again, shows it as stale
// with only Check again (round 20); then it goes in as one edit and one Undo takes all of it back. `npm test` runs it
// when Chrome is found.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "@cantoo/pdf-lib";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const FAKE = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
const MIRA_KEY = "hermes-default-" + "m".repeat(24);
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
const FILE = "permit.pdf", LETTER = "letter.pdf";
let box: Box, srv: ChildProcess, hermes: Server, dist = "", chrome: Browser | null = null, page: Page | null = null;
const asked: string[] = [];

async function permit(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 400]), f = doc.getForm();
  f.createTextField("name").addToPage(p, { x: 20, y: 340, width: 200, height: 18 });
  const when = f.createTextField("when"); when.addToPage(p, { x: 20, y: 310, width: 120, height: 18 });
  const js = (code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
  when.acroField.dict.set(PDFName.of("AA"), doc.context.obj({ F: js('AFDate_FormatEx("mm/dd/yyyy");'), K: js('AFDate_KeystrokeEx("mm/dd/yyyy");') }));
  f.createCheckBox("agree").addToPage(p, { x: 20, y: 280, width: 12, height: 12 });
  const ref = f.createTextField("ref"); ref.setText("R-1"); ref.enableReadOnly(); ref.addToPage(p, { x: 20, y: 250, width: 80, height: 18 });
  return doc.save();
}

before(async () => {
  if (SKIP) return;
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      let s = ""; for await (const c of req) s += c;
      const p: string = JSON.parse(s).messages[1].content;
      asked.push(p);
      const text = /TASK: Fill this form/.test(p) ? '{"name": "Ada Quill", "when": "2026-10-12", "agree": true, "ref": "R-9", "nope": "x"}'
        : /TASK: Find what in this PDF/.test(p) ? '[{"text": "Ada Quill", "why": "a name"}, {"text": "Grace Hopper", "why": "not in it"}]' : "A permit form.";
      return res.end(JSON.stringify({ model: "mira-model", choices: [{ message: { role: "assistant", content: text } }] }));
    }
    res.end(JSON.stringify({ status: "ok", data: [] }));
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  mkdirSync(join(box.library, "Documents"), { recursive: true });
  writeFileSync(join(box.library, "Documents", FILE), await permit());
  const letter = await PDFDocument.create(), lp = letter.addPage([400, 300]), font = await letter.embedFont(StandardFonts.Helvetica);
  lp.drawText("Dear team, this is from Ada Quill about the parking permit.", { x: 20, y: 200, size: 11, font });
  writeFileSync(join(box.library, "Documents", LETTER), await letter.save());
  const dir = join(box.dir, "fake"); mkdirSync(dir);
  writeFileSync(join(dir, "claude.state"), "out"); writeFileSync(join(dir, "codex.state"), "out");
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] }; });
  srv = await start(box, { BWOS_DIST: dist, BWOS_CLAUDE_BIN: FAKE, BWOS_CODEX_BIN: FAKE, FAKE_SIGNIN_DIR: dir, FAKE_SIGNIN_LOG: join(box.dir, "cli-args.log"), CODEX_HOME: join(box.dir, "no-codex-home"), XAI_API_KEY: "", HERMES_KEY_DEFAULT: MIRA_KEY });
  await client(box).get("/os/api/signins?fresh=1");
  chrome = await launch((found as { bin: string }).bin, ["--lang=en-US"]);
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  await step(() => page?.close());
  await step(() => chrome?.close());
  await step(async () => { if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv); });
  await step(() => hermes?.close());
  const rm = (d: string) => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});

const on = () => page!;
const q = JSON.stringify;
const field = (name: string) => `document.querySelector('[data-field=${q(name)}]')`;
const btn = (words: string, within = "document") => `[...${within}.querySelectorAll("button")].find((b) => b.textContent.includes(${q(words)}))`;
const BUSY = 30_000;

test("the PDF helper fills a form from what it's told: shown field by field first, stale when the form changed or the file was opened again, put in as one edit that one Undo takes back", { skip: SKIP, timeout: 240_000 }, async () => {
  page = await chrome!.newPage({ width: 1400, height: 1000 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent(${q(`l/Documents/${FILE}`)})).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  const item = btn(FILE);
  await on().waitFor(item, "the form in Recent", BUSY);
  await on().click(item, "the form");
  await on().waitFor(field("name"), "the form's fields", 60_000);
  await on().click(`document.querySelector('button[aria-label="Helper"]')`, "the Helper button");
  const box_ = `document.querySelector('textarea[aria-label="Ask the helper"]')`;
  await on().waitFor(box_, "the helper panel", BUSY);
  await on().fill(box_, "I'm Ada Quill, I agree, and date it 2026-10-12", "what to fill in");
  await on().click(btn("Fill this form from what I tell you"), "Fill this form");
  const fill = `document.querySelector(".pdf-helper-fill")`;
  await on().waitFor(`${fill} && !${fill}.textContent.includes("Working")`, "the fill, worked out on a copy", 60_000);
  const rows = await on().eval<string[]>(`[...${fill}.querySelectorAll("tr")].map((r) => r.textContent.replace(/\\s+/g, " ").trim())`);
  assert.ok(rows.some((r) => /Ada Quill/.test(r) && /\(empty\) → Ada Quill/.test(r)), rows.join(" | "));
  assert.ok(rows.some((r) => /10\/12\/2026/.test(r)), "the ISO date written the field's way");
  assert.ok(rows.some((r) => /not ticked → ticked/.test(r)));
  assert.ok(rows.some((r) => /Won't take it: .*read-only/.test(r)), "the read-only field refused, with its reason");
  assert.match(await on().eval<string>(`document.querySelector(".pdf-helper").textContent`), /Not fields of this form, left out: nope/);
  assert.match(asked.at(-1)!, /THE FORM'S FIELDS[\s\S]*"name":"when"[\s\S]*"pattern":"mm\/dd\/yyyy"/, "the fields went as pdf.fields describes them");
  // the form changes after the fill was worked out (round 20: anything it read): it's stale, with only Check again
  const panel = "document.querySelector('.pdf-helper')";
  await on().fill(field("name"), "Grace", "the name on the page");
  await on().settle();
  await on().waitFor(`${panel}.textContent.includes("isn't as it was when this was worked out")`, "shown as stale", BUSY);
  assert.equal(await on().eval(`!!${btn("Fill 3 fields", panel)}`), false, "no Fill on a stale preview");
  assert.equal(await on().eval(`${field("name")}.value`), "Grace", "nothing went in");
  await on().click(btn("Check again", panel), "Check again");
  await on().waitFor(`[...${fill}.querySelectorAll("tr")].some((r) => r.textContent.includes("Grace → Ada Quill"))`, "the new before", BUSY);
  await on().click(btn("Fill 3 fields", panel), "Fill");
  await on().waitFor(`${field("name")}.value === "Ada Quill"`, "filled", BUSY);
  assert.equal(await on().eval(`document.querySelector('[data-field="agree"]').checked`), true);
  assert.ok(["10/12/2026", "2026-10-12"].includes(await on().eval<string>(`${field("when")}.value`)), "the date in");
  assert.match(await on().eval<string>(`document.querySelector(".pdf-helper").textContent`), /Filled 3 fields\. Undo takes them back/);
  // one Undo takes all of it back
  await on().click(`document.querySelector('button[aria-label="Undo"]')`, "Undo");
  await on().waitFor(`${field("name")}.value === "Grace"`, "the name back", BUSY);
  assert.equal(await on().eval(`document.querySelector('[data-field="agree"]').checked`), false, "the box back");
  // the Comments tab and back: the helper keeps what it holds
  await on().click(btn("Comments", "document.querySelector('.pdf-tabbed .of-panel-head')"), "Comments");
  await on().click(btn("Helper", "document.querySelector('.pdf-tabbed .of-panel-head')"), "Helper");
  await on().waitFor(`document.querySelector(".pdf-helper-fill")`, "the fill still there", BUSY);
  // a new fill worked out, then the file closed and opened again: it never goes in from there (another opening of
  // the file, whatever it holds now), only Check again
  await on().fill(box_, "I'm Ada Quill", "what to fill in");
  await on().click(btn("Fill this form from what I tell you"), "Fill this form");
  await on().waitFor(`${panel}.querySelectorAll(".pdf-helper-fill").length === 2 && !!${btn("Fill 3 fields", panel)}`, "the second fill, ready", 60_000);
  await on().click(`document.querySelector(".open-bar .open-back")`, "Back, which closes the file");
  await on().waitFor(item, "the form in Recent again", BUSY);
  await on().click(item, "the form");
  await on().waitFor(field("name"), "the form's fields", 60_000);
  if (!(await on().eval<boolean>(`!!document.querySelector(".pdf-helper")`))) await on().click(`document.querySelector('button[aria-label="Helper"]')`, "the Helper button");
  await on().waitFor(`${panel} && ${panel}.querySelectorAll(".pdf-helper-fill").length === 2`, "both fills kept", BUSY);
  assert.equal(await on().eval(`!!${btn("Fill 3 fields", panel)}`), false, "a reopened file never inherits a fill that can go in");
  assert.match(await on().eval<string>(`[...${panel}.querySelectorAll(".pdf-helper-fill")].at(-1).textContent`), /isn't as it was when this was worked out \(it was filled in, saved or opened again since\)/);
  assert.ok(await on().eval(`!!${btn("Check again", panel)}`), "Check again offered");
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});

test("Find what to redact only marks words for review: the suggestions that are words of the PDF, marked in the Redact panel, nothing taken out", { skip: SKIP, timeout: 240_000 }, async () => {
  await page?.close();
  page = await chrome!.newPage({ width: 1400, height: 1000 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent(${q(`l/Documents/${LETTER}`)})).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  await on().waitFor(btn(LETTER), "the letter in Recent", BUSY);
  await on().click(btn(LETTER), "the letter");
  const helperBtn = `document.querySelector('button[aria-label="Helper"]')`;
  await on().waitFor(`${helperBtn} && !${helperBtn}.disabled`, "the editor ready", 60_000);
  await on().click(helperBtn, "the Helper button");
  await on().waitFor(btn("Find what to redact"), "the helper panel", BUSY);
  await on().waitFor(`!${btn("Find what to redact")}.disabled`, "editable", BUSY);
  await on().click(btn("Find what to redact"), "Find what to redact");
  await on().waitFor(btn("Mark 1 for review"), "one suggestion (the other isn't in the PDF)", 60_000);
  assert.match(await on().eval<string>(`document.querySelector(".pdf-helper-redact").textContent`), /Ada Quill[\s\S]*1 suggestion wasn't words in this PDF/);
  await on().click(btn("Mark 1 for review"), "Mark for review");
  await on().waitFor(`document.querySelectorAll(".pdf-redact-item").length === 1`, "one mark in the Redact panel", BUSY);
  assert.match(await on().eval<string>(`document.querySelector(".pdf-helper").textContent`), /Marked 1 place in the Redact panel\. Nothing is taken out/);
  assert.ok(!readdirSync(join(box.library, "Documents")).some((n) => /redacted/.test(n)), "nothing applied: no redacted copy");
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});
