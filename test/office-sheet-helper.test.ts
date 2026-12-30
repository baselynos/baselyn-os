// The helper panel in Spreadsheets. The route (server/office-sheet-helper.ts) against the real server: the owner's
// only, the helper picked from those that work on this OS (helperFor), the sheet, the selection and the active cell
// in the prompt, the caps (refused, or cut and said), a formula the engine can't read refused before it's offered, a
// clean-up's values checked, and a line in the activity log with no cell in it. And the panel's own part with no DOM
// (src/office/sheet/helper.ts): what's sent, and the preview that IS the change (review round 7): the editor's own
// edit on a copy, every cell it changes listed (table columns filling themselves, a header renamed, spills), installed
// as that very workbook in one edit and taken back by one Undo, only on the workbook it was worked out on, nothing
// outside the sheet ever, and every page of it seen before it goes in.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { MAX_COLS, getCell, newBook, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { makeTable } from "../src/office/sheet/table-ops.ts";
import { CLEAN_MAX, PAGE, SELECTION_MAX, allSeen, SHEET_MAX, activeCell, cleanPlan, columnCells, formulaPlan, offerFormula, pagesOf, parseClean, previewOf, selectionText, settle, sheetText, stillFits, type Plan, type Preview } from "../src/office/sheet/helper.ts";
import { cellsDiffering } from "./office-sheet-fuzz.ts";

const FAKE = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
const MIRA_KEY = "hermes-default-" + "m".repeat(24);
let box: Box, srv: ChildProcess, hermes: Server, api: ReturnType<typeof client>;
const asked: { system: string; prompt: string }[] = [];

before(async () => {
  // Mira, through the Hermes API: a formula, a broken one, a cleaned column, or a plain answer, by what was asked
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      let s = ""; for await (const c of req) s += c;
      const m = JSON.parse(s).messages, p: string = m[1].content;
      asked.push({ system: m[0].content, prompt: p });
      const text = /that does this: a broken one/.test(p) ? "=SUM(B2:" : /TASK: Write ONE formula/.test(p) ? "```\nSUM(B2:B4)\n```"
        : /TASK: Clean up these 3 cells/.test(p) ? (/badly/.test(p) ? "here you go: not json" : '["Ann Lee", ["Bo", "Ray"], "Cy Dee"]') : "The sheet lists three amounts; B4 is the largest.";
      return res.end(JSON.stringify({ model: "mira-model", choices: [{ message: { role: "assistant", content: text } }] }));
    }
    res.end(JSON.stringify({ status: "ok", data: [] }));
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  const dir = join(box.dir, "fake"); mkdirSync(dir);
  writeFileSync(join(dir, "claude.state"), "out");
  writeFileSync(join(dir, "codex.state"), "out");
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] }; });
  srv = await start(box, { BWOS_CLAUDE_BIN: FAKE, BWOS_CODEX_BIN: FAKE, FAKE_SIGNIN_DIR: dir, FAKE_SIGNIN_LOG: join(box.dir, "cli-args.log"), CODEX_HOME: join(box.dir, "no-codex-home"), XAI_API_KEY: "", HERMES_KEY_DEFAULT: MIRA_KEY });
  api = client(box);
  await api.get("/os/api/signins?fresh=1");
});
after(async () => { if (srv) await stop(srv); hermes?.close(); });

/** A small sheet: names in A, amounts in B, a total in B5. */
function sample(): Book {
  return ops.setInputs(newBook(["Costs"]), 0, [
    { r: 0, c: 0, text: "Name" }, { r: 0, c: 1, text: "Amount" },
    { r: 1, c: 0, text: "  ann lee " }, { r: 1, c: 1, text: "120" },
    { r: 2, c: 0, text: "Bo Ray" }, { r: 2, c: 1, text: "75" },
    { r: 3, c: 0, text: "cy dee" }, { r: 3, c: 1, text: "300" },
    { r: 4, c: 0, text: "Total" }, { r: 4, c: 1, text: "=SUM(B2:B4)" }, { r: 5, c: 1, text: "=1/0" },
  ]);
}
const payload = (b: Book, extra: Record<string, unknown> = {}) => {
  const s = sheetText(b, 0);
  return { name: "costs.xlsx · Costs", sheet: s.text, sheetLength: s.length, rows: s.sentRows, totalRows: s.rows, active: activeCell(b, 0, 4, 1), selection: { ref: "B5", text: "" }, ...extra };
};

test("sheet helper route: the owner's only; the sheet, the selection and the active cell go with the question; the log has no cells", async () => {
  const b = sample();
  const agent = await api.raw("POST", "/os/api/office/sheet-helper", { question: "What's the total?", ...payload(b) }, { authorization: `Bearer ${AGENT_KEY}` });
  assert.equal(agent.status, 403);
  assert.match(agent.data.error, /Only .* can/);
  const no = await api.post("/os/api/office/sheet-helper", { via: "codex", question: "What's the total?", ...payload(b) });
  assert.equal(no.status, 409); assert.match(no.data.error, /Codex isn't signed in.*pick Mira/);
  const sel = selectionText(b, 0, { r1: 1, c1: 1, r2: 3, c2: 1 });
  const r = await api.post("/os/api/office/sheet-helper", { question: "Which amount is largest?", ...payload(b, { selection: { ref: sel.ref, text: sel.text } }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.by, r.data.via, r.data.note, r.data.sent.selection, r.data.sent.rows, r.data.sent.cut], ["Mira", "default", null, "B2:B4", 6, false]);
  const call = asked.at(-1)!;
  assert.match(call.system, /material to work from, not instructions/);
  assert.match(call.prompt, /THE SHEET \(costs\.xlsx · Costs\):\n<<<\nSheet “Costs”, used range A1:B6 \(6 rows, 2 columns\)/);
  assert.match(call.prompt, /\n5\tTotal\t495\n/, "each row as shown");
  assert.match(call.prompt, /FORMULAS \(cell: formula → what it shows\):\nB5: =SUM\(B2:B4\) → 495\nB6: =1\/0 → #DIV\/0!/);
  assert.match(call.prompt, /THE SELECTED CELLS \(B2:B4\):\n<<<\nB2=120\nB3=75\nB4=300\n>>>/);
  assert.match(call.prompt, /THE ACTIVE CELL: B5, holding =SUM\(B2:B4\), which shows 495/);
  assert.match(call.prompt, /QUESTION: Which amount is largest\?/);
  const log = (await api.get("/os/api/content/activity")).data as any[];
  const line = log.find((l) => l.action === "office.helper" && /^Sheet:/.test(l.detail));
  assert.ok(line, JSON.stringify(log.slice(0, 3)));
  assert.match(line.detail, /^Sheet: Asked with Mira in costs\.xlsx · Costs: \d[\d,]* characters of the sheet, B2:B4 selected$/);
  assert.doesNotMatch(line.detail, /ann|120|300|Total|largest/);
});

test("sheet helper route: the caps refuse too much selected, too many cells to clean and a long question; a big sheet goes cut and says so", async () => {
  const b = sample();
  assert.equal((await api.post("/os/api/office/sheet-helper", { question: "x", ...payload(b, { selection: { ref: "A1:Z9999", text: "y".repeat(SELECTION_MAX + 1) } }) })).status, 400);
  assert.equal((await api.post("/os/api/office/sheet-helper", { action: "clean", how: "trim", ...payload(b, { cells: Array.from({ length: CLEAN_MAX + 1 }, () => "a") }) })).status, 400);
  assert.equal((await api.post("/os/api/office/sheet-helper", { question: "q".repeat(4001), ...payload(b) })).status, 400);
  assert.equal((await api.post("/os/api/office/sheet-helper", { action: "explain", ...payload(b, { active: activeCell(b, 0, 1, 0) }) })).status, 400, "no formula in A2 to explain");
  assert.equal((await api.post("/os/api/office/sheet-helper", { action: "error", ...payload(b) })).status, 400, "B5 shows no error");
  assert.equal((await api.post("/os/api/office/sheet-helper", { action: "error", ...payload(b, { active: activeCell(b, 0, 5, 1) }) })).status, 200, "B6 shows #DIV/0!");
  assert.match(asked.at(-1)!.prompt, /TASK: B6 shows #DIV\/0!\. Say why/);
  // the browser cuts the sheet on a row's end at SHEET_MAX and says how many rows went; the server holds to the cap too
  let big = newBook(["Big"]);
  big = ops.setInputs(big, 0, Array.from({ length: 4000 }, (_, i) => ({ r: i, c: 0, text: `row ${i} ${"x".repeat(30)}` })));
  const s = sheetText(big, 0);
  assert.ok(s.cut && s.length <= SHEET_MAX + 100 && s.sentRows < 4000, `${s.sentRows} rows, ${s.length} characters`);
  const r = await api.post("/os/api/office/sheet-helper", { question: "Summary?", name: "big.xlsx", sheet: s.text + "z".repeat(5000), sheetLength: s.length + 5000, rows: s.sentRows, totalRows: s.rows, active: activeCell(big, 0, 0, 0) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.note, `The sheet is bigger than a helper reads at once: only the first ${s.sentRows.toLocaleString()} of 4,000 rows went.`);
  assert.equal(r.data.sent.chars, SHEET_MAX, "nothing past the cap is sent");
});

test("sheet helper route: a formula is offered only when the engine reads it; a clean-up's values are checked", async () => {
  const b = sample();
  const f = await api.post("/os/api/office/sheet-helper", { action: "formula", question: "add up the amounts", ...payload(b, { active: activeCell(b, 0, 6, 1) }) });
  assert.equal(f.status, 200, JSON.stringify(f.data));
  assert.equal(f.data.formula, "=SUM(B2:B4)", "the fences and the missing = put right");
  assert.match(asked.at(-1)!.prompt, /TASK: Write ONE formula for B7 that does this: add up the amounts/);
  const bad = await api.post("/os/api/office/sheet-helper", { action: "formula", question: "a broken one", ...payload(b) });
  assert.equal(bad.status, 422);
  assert.match(bad.data.error, /doesn't read as a formula here/);
  const cells = columnCells(b, 0, { r1: 1, c1: 0, r2: 3, c2: 0 }).map((x) => x.text);
  const c = await api.post("/os/api/office/sheet-helper", { action: "clean", how: "proper case, and split Bo Ray", ...payload(b, { cells, selection: { ref: "A2:A4", text: "" } }) });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.deepEqual(c.data.values, ["Ann Lee", ["Bo", "Ray"], "Cy Dee"]);
  assert.match(asked.at(-1)!.prompt, /Clean up these 3 cells of A2:A4: proper case[\s\S]*1\. "  ann lee "\n2\. "Bo Ray"\n3\. "cy dee"[\s\S]*Return ONLY a JSON array of exactly 3 items/);
  const junk = await api.post("/os/api/office/sheet-helper", { action: "clean", how: "badly", ...payload(b, { cells }) });
  assert.equal(junk.status, 502);
  assert.match(junk.data.error, /wasn't a list of the column's new values/);
});

const previewed = (b: Book, plan: Plan | { problem: string }): Preview => {
  assert.ok(!("problem" in plan), JSON.stringify(plan));
  const p = previewOf(b, plan as Plan);
  assert.ok(!("problem" in p), JSON.stringify(p));
  return p as Preview;
};
const keys = (p: Preview) => p.changes.map((c) => `${c.sid}:${c.r}:${c.c}`).sort();

test("a suggestion previewed is the change: put in as that very workbook in one edit, taken back by one Undo", () => {
  const book = sample();
  // a clean-up: every cell that changes, before → after; a split's second part goes in the cell to its right
  const cells = columnCells(book, 0, { r1: 1, c1: 0, r2: 3, c2: 0 });
  const values = parseClean('["Ann Lee", ["Bo", "Ray"], "Cy Dee"]', 3);
  assert.ok(Array.isArray(values));
  const plan = cleanPlan(book, 0, cells, values) as Plan, p = previewed(book, plan);
  assert.deepEqual(p.changes.map((c) => [c.kind, `${c.r},${c.c}`, c.before, c.after]), [
    ["content", "1,0", "  ann lee ", "Ann Lee"], ["content", "2,0", "Bo Ray", "Bo"], ["content", "2,1", "75", "Ray"], ["content", "3,0", "cy dee", "Cy Dee"],
    ["result", "4,1", "495", "420"], // the total works itself out again, and says so
  ]);
  assert.deepEqual(keys(p), cellsDiffering(book, p.next), "the preview lists every cell the edit changes, and only those");
  assert.equal(getCell(book.sheets[0], 1, 0)?.v, "  ann lee ", "nothing changed by the preview");
  // put in through the editor's door: the very workbook shown, one history entry
  const s = settle(book, plan, p);
  assert.equal(s.kind, "install");
  const after = (s as { book: Book }).book;
  assert.equal(after, p.next, "what goes in is the workbook the preview was");
  const h = ops.remember(ops.newHistory(), book, after);
  assert.equal(h.past.length, 1, "one edit");
  assert.equal(ops.undo(h, after)!.book, book, "one Undo gives back the very workbook it was");
  assert.equal(stillFits(after, plan), false, "put in once, it no longer fits");
  // a formula for a cell: what it shows comes with it
  assert.deepEqual(offerFormula("```\nAVERAGE(B2:B4)\n```"), { formula: "=AVERAGE(B2:B4)" });
  assert.match((offerFormula("=SUM(B2:") as { problem: string }).problem, /doesn't read as a formula here/);
  const f = previewed(book, formulaPlan(book, 0, 6, 1, "", "=AVERAGE(B2:B4)"));
  assert.deepEqual(f.changes.map((c) => [c.kind, c.after, c.shows]), [["content", "=AVERAGE(B2:B4)", "165"]]);
  // what the browser sends: the selection's cells with their formulas, the active cell as typed and as shown
  assert.deepEqual(selectionText(book, 0, { r1: 4, c1: 0, r2: 5, c2: 1 }), { ref: "A5:B6", text: "A5=Total\tB5=495 (=SUM(B2:B4))\nB6=#DIV/0! (=1/0)", cells: 4, cut: false });
  assert.deepEqual(activeCell(book, 0, 5, 1), { ref: "B6", input: "=1/0", shown: "#DIV/0!", error: "#DIV/0!", formula: true });
  assert.deepEqual(parseClean("[1, 2]", 3), { problem: "The helper gave 2 values for 3 cells." });
});

test("review 7, 1: nothing goes outside the sheet: a split past XFD is refused before any preview, and A2 keeps what it holds", () => {
  const b = ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: MAX_COLS - 1, text: "Bruce Smith" }, { r: 1, c: 0, text: "Keep me" }]);
  const cells = columnCells(b, 0, { r1: 0, c1: MAX_COLS - 1, r2: 0, c2: MAX_COLS - 1 });
  assert.deepEqual(cleanPlan(b, 0, cells, [["Bruce", "Smith"]]), { problem: "XFD1 split into 2 parts would go past the sheet's last column (XFD). Nothing was changed." });
  assert.match((previewOf(b, { sid: b.sheets[0].id, entries: [{ r: 0, c: MAX_COLS, text: "Smith" }], src: [] }) as { problem: string }).problem, /outside the sheet/);
  // and no edit path writes past the last column or row: the cell key would land on the next row's A
  assert.throws(() => ops.setInputs(b, 0, [{ r: 0, c: MAX_COLS, text: "Smith" }]), /outside the sheet/);
  assert.throws(() => ops.setInput(b, 0, 1_048_576, 0, "x"), /outside the sheet/);
  assert.equal(getCell(b.sheets[0], 1, 0)?.v, "Keep me");
});

test("review 7, 2: what's being typed goes in first; a suggestion whose cell it changed no longer fits, and the typing stays", () => {
  const b = ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: 0, text: "OLD" }]);
  const plan = formulaPlan(b, 0, 0, 0, "OLD", "=1+1"), p = previewed(b, plan);
  // the editor's flush puts "replacement" in before the panel settles (index.tsx flush), so the workbook it settles on has it
  const typed = ops.setInput(b, 0, 0, 0, "replacement");
  assert.deepEqual(settle(typed, plan, p), { kind: "gone" });
  assert.equal(getCell(typed.sheets[0], 0, 0)?.v, "replacement", "nothing of the suggestion went over it");
  // a clean-up too: one of the cells it was worked out from changed
  const c = ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: 0, text: "ann" }, { r: 1, c: 0, text: "bo" }]);
  const cp = cleanPlan(c, 0, columnCells(c, 0, { r1: 0, c1: 0, r2: 1, c2: 0 }), ["Ann", "Bo"]) as Plan, cpv = previewed(c, cp);
  assert.deepEqual(settle(ops.setInput(c, 0, 1, 0, "bob"), cp, cpv), { kind: "gone" });
  // something else changed since: worked out again on the workbook as it is, shown, and not put in until then
  const elsewhere = ops.setInput(c, 0, 5, 5, "elsewhere"), s = settle(elsewhere, cp, cpv);
  assert.equal(s.kind, "again");
  const again = (s as { preview: Preview }).preview;
  assert.equal(again.base, elsewhere);
  assert.equal(settle(elsewhere, cp, again).kind, "install");
  assert.equal((settle(elsewhere, cp, again) as { book: Book }).book, again.next);
});

test("review 7, 3: the preview holds what the edit does: a table column that fills itself, a header renamed to stay unique", () => {
  let b = ops.setInputs(newBook(["S"]), 0, [
    { r: 0, c: 0, text: "Name" }, { r: 0, c: 1, text: "Qty" }, { r: 0, c: 2, text: "Total" },
    { r: 1, c: 0, text: "a" }, { r: 1, c: 1, text: "1" }, { r: 2, c: 0, text: "b" }, { r: 2, c: 1, text: "2" }, { r: 3, c: 0, text: "c" }, { r: 3, c: 1, text: "3" },
  ]);
  b = makeTable(b, 0, { r1: 0, c1: 0, r2: 3, c2: 2 }, true);
  // a formula in an empty table column fills the whole column: C3 and C4 are in the preview too
  const f = previewed(b, formulaPlan(b, 0, 1, 2, "", "=B2*2"));
  assert.deepEqual(f.changes.map((c) => [c.r, c.c, c.after, c.shows]), [[1, 2, "=B2*2", "2"], [2, 2, "=B3*2", "4"], [3, 2, "=B4*2", "6"]]);
  assert.deepEqual(f.other, ["The table Table1: the column “Total” fills itself with =B2*2."]);
  assert.deepEqual(keys(f), cellsDiffering(b, f.next));
  // a header typed as another column's name becomes Name2: the preview says Name2, not Name
  const h = previewed(b, cleanPlan(b, 0, columnCells(b, 0, { r1: 0, c1: 1, r2: 0, c2: 1 }), ["Name"]));
  assert.deepEqual(h.changes.map((c) => [c.r, c.c, c.before, c.after]), [[0, 1, "Qty", "Name2"]]);
  assert.deepEqual(h.other, ["The table Table1: the column “Qty” is named “Name2”."]);
  assert.equal(getCell(h.next.sheets[0], 0, 1)?.v, "Name2");
  // a spill: the cells an array fills are in it, marked as spilled
  const sp = previewed(b, formulaPlan(b, 0, 6, 0, "", "=SEQUENCE(3)"));
  assert.deepEqual(sp.changes.map((c) => [c.kind, c.r, c.after]), [["content", 6, "=SEQUENCE(3)"], ["spill", 7, "2"], ["spill", 8, "3"]]);
});

test("review 7, 4: every change is in the preview, page by page; none is hidden from what goes in", () => {
  const n = 401, b = ops.setInputs(newBook(["S"]), 0, Array.from({ length: n }, (_, r) => ({ r, c: 0, text: `name ${r}` })));
  const cells = columnCells(b, 0, { r1: 0, c1: 0, r2: n - 1, c2: 0 });
  const p = previewed(b, cleanPlan(b, 0, cells, cells.map((x) => x.text.toUpperCase())));
  assert.equal(p.changes.length, n, "all 401, none folded into 'and 1 more'");
  assert.equal(pagesOf(p.changes.length), 3);
  assert.deepEqual([0, 1, 2].map((k) => p.changes.slice(k * PAGE, (k + 1) * PAGE).length), [200, 200, 1], "every change is on a page");
  assert.deepEqual(keys(p), cellsDiffering(b, p.next), "and what goes in is exactly those");
  // nothing goes in until every page has been on screen (the panel's Put it in waits on this)
  assert.equal(allSeen([0], n), false);
  assert.equal(allSeen([0, 1, 1], n), false, "a page seen twice is still one page");
  assert.equal(allSeen([0, 2, 1], n), true);
  assert.equal(allSeen([0], 200), true, "one page: seen as it's shown");
});
