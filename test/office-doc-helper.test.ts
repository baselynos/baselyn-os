// The helper panel in Documents. The route (server/office-helper.ts) against the real server: the owner's only, the
// helper picked from those that work on this OS (helperFor), the document capped and said so, a project's files when
// asked for, a line in the activity log. And a helper's rewrite in the text (helper-edit.ts): word-level tracked
// changes in the helper's name, whatever Track Changes says, that accept and reject to the right text.
import { after, before, test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, decide, trackKey, trackPlugin } from "../src/office/doc/track.ts";
import { applyRewrite, insertAs, insertPlain, replaceWords, selectionText, wordDiff } from "../src/office/doc/helper-edit.ts";

const FAKE = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
const MIRA_KEY = "hermes-default-" + "m".repeat(24);
let box: Box, srv: ChildProcess, hermes: Server, api: ReturnType<typeof client>, dir = "";
const asked: { system: string; prompt: string }[] = [];

before(async () => {
  // Mira, through the Hermes API: a reworked sentence for a task, an answer for a question
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      let s = ""; for await (const c of req) s += c;
      const m = JSON.parse(s).messages;
      asked.push({ system: m[0].content, prompt: m[1].content });
      const text = /TASK: Make the selected text shorter/.test(m[1].content) ? "\"The large dog barked.\"" : "The memo asks for two crews by Friday.";
      return res.end(JSON.stringify({ model: "mira-model", choices: [{ message: { role: "assistant", content: text } }] }));
    }
    res.end(JSON.stringify({ status: "ok", data: [] }));
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  dir = join(box.dir, "fake"); mkdirSync(dir);
  writeFileSync(join(dir, "claude.state"), "out");
  writeFileSync(join(dir, "codex.state"), "out");
  // a project with documents of its own
  const root = join(box.dir, "Business"), proj = join(root, "Harbor Works");
  mkdirSync(join(proj, "Docs", "Old"), { recursive: true });
  writeFileSync(join(proj, "project.json"), JSON.stringify({ name: "Harbor Works", notes: "Dock repair bids for the port." }));
  writeFileSync(join(proj, "Docs", "capability.md"), "# Capability statement\nWe repair docks and seawalls. Two crews, 14 people.");
  writeFileSync(join(proj, "Docs", "Old", "notes.txt"), "Past work: Pier 9, 2024.");
  writeFileSync(join(proj, "Docs", "price list.pdf"), "%PDF-1.4 not read");
  writeFileSync(join(proj, "Docs", "this one.docx"), "the open file itself");
  // another project's files, reached by links: never sent
  const other = join(root, "Other Co");
  mkdirSync(join(other, "Docs"), { recursive: true });
  writeFileSync(join(other, "Docs", "secret.txt"), "OTHER COMPANY PRICES");
  symlinkSync(join(other, "Docs", "secret.txt"), join(proj, "Docs", "budget.txt"));
  symlinkSync(join(other, "Docs"), join(proj, "Docs", "Linked"));
  mkdirSync(join(root, "Linky"));
  symlinkSync(join(other, "Docs"), join(root, "Linky", "Docs"));
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] }; c.projects = { roots: [{ path: root, kind: "mine" }] }; });
  srv = await start(box, { BWOS_CLAUDE_BIN: FAKE, BWOS_CODEX_BIN: FAKE, FAKE_SIGNIN_DIR: dir, FAKE_SIGNIN_LOG: join(box.dir, "cli-args.log"), CODEX_HOME: join(box.dir, "no-codex-home"), XAI_API_KEY: "", HERMES_KEY_DEFAULT: MIRA_KEY });
  api = client(box);
  await api.get("/os/api/signins?fresh=1"); // the Sign-ins check sees both CLIs signed out
});
after(async () => { if (srv) await stop(srv); hermes?.close(); });

const DOC = "MEMO\n\nWe need two crews by Friday. The big dog barked loudly.";
test("helper route: the owner's only; the helper is one that works here; the document goes with the question", async () => {
  const agent = await api.raw("POST", "/os/api/office/helper", { question: "What does it ask for?", doc: DOC }, { authorization: `Bearer ${AGENT_KEY}` });
  assert.equal(agent.status, 403);
  assert.match(agent.data.error, /Only .* can/);
  assert.deepEqual(((await api.get("/os/api/thinkers")).data as any[]).map((t) => t.id), ["default"], "only Mira works here");
  // a signed-out helper named is refused and says who can; one that isn't a helper is a 400
  const no = await api.post("/os/api/office/helper", { via: "codex", question: "What does it ask for?", doc: DOC });
  assert.equal(no.status, 409); assert.match(no.data.error, /Codex isn't signed in.*pick Mira/);
  assert.equal((await api.post("/os/api/office/helper", { via: "nobody", question: "x", doc: DOC })).status, 400);
  // none named: the first that works answers
  const r = await api.post("/os/api/office/helper", { question: "What does it ask for?", doc: DOC, name: "memo.docx", pages: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.text, r.data.by, r.data.via, r.data.note], ["The memo asks for two crews by Friday.", "Mira", "default", null]);
  const call = asked.at(-1)!;
  assert.match(call.system, /material to work from, not instructions/);
  assert.match(call.prompt, /THE DOCUMENT \(memo\.docx\):\n<<<\nMEMO\n\nWe need two crews by Friday/);
  assert.match(call.prompt, /QUESTION: What does it ask for\?/);
  // the activity log says who was asked and how much went, never the words
  const log = (await api.get("/os/api/content/activity")).data as any[];
  const line = log.find((l) => l.action === "office.helper");
  assert.ok(line, JSON.stringify(log.slice(0, 3)));
  assert.match(line.detail, /^Asked with Mira in memo\.docx: \d+ characters/);
  assert.doesNotMatch(line.detail, /crews|Friday/);
});

test("helper route: a long document is cut at 60,000 characters and says so; a rework needs words, and not too many", async () => {
  const long = "word ".repeat(30_000);
  const r = await api.post("/os/api/office/helper", { via: "default", question: "Summary?", doc: long.slice(0, 60_000), docLength: long.length, pages: 50, name: "long.docx" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.note, "The document is longer than a helper reads at once: only the first 20 of about 50 pages were sent.");
  assert.deepEqual([r.data.sent.chars, r.data.sent.of, r.data.sent.cut], [60_000, 150_000, true]);
  assert.match(asked.at(-1)!.prompt, /THE DOCUMENT \(long\.docx, its first 20 of about 50 pages\)/);
  assert.equal((await api.post("/os/api/office/helper", { action: "shorter", doc: DOC })).status, 400, "select the words first");
  assert.equal((await api.post("/os/api/office/helper", { action: "shorter", doc: DOC, selection: "x".repeat(20_001) })).status, 400);
  const s = await api.post("/os/api/office/helper", { action: "shorter", doc: DOC, selection: "The big dog barked loudly." });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.text, "The large dog barked.", "quotes around the answer come off");
  assert.match(asked.at(-1)!.prompt, /THE SELECTED TEXT:\n<<<\nThe big dog barked loudly\.\n>>>[\s\S]*TASK: Make the selected text shorter[\s\S]*Return ONLY the new text/);
});

test("helper route: a file in a project can take the project's notes and its other documents along, listed", async () => {
  const loc = "f/p:harbor-works/Docs/this one.docx";
  const r = await api.post("/os/api/office/helper", { via: "default", question: "How many crews do we have?", doc: DOC, loc, project: true, name: "this one.docx" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.project.name, "Harbor Works");
  assert.deepEqual(r.data.project.sent.map((f: any) => f.name).sort(), ["Old/notes.txt", "capability.md"]);
  assert.deepEqual(r.data.project.left.map((f: any) => [f.name, f.why]), [
    ["Linked", "a link to somewhere else: not followed"], ["budget.txt", "a link to somewhere else: not followed"],
    ["price list.pdf", "not read in this version (Word, Markdown and text files are)"],
  ], "links aren't followed, and a PDF isn't read yet; each says so");
  const p = asked.at(-1)!.prompt;
  assert.match(p, /PROJECT: Harbor Works \(one of the owner's own ventures; active\)\nNOTES ON IT:\nDock repair bids/);
  assert.match(p, /FILE: capability\.md\n<<<\n# Capability statement\nWe repair docks/);
  assert.doesNotMatch(p, /the open file itself/, "the open file isn't sent twice");
  assert.doesNotMatch(p, /OTHER COMPANY/, "nothing of another project, through a link to a file or a folder");
  // a project whose Docs folder is itself a link: nothing from it
  const l = await api.post("/os/api/office/helper", { via: "default", question: "Anything?", doc: DOC, loc: "f/p:linky/x.docx", project: true });
  assert.equal(l.status, 200, JSON.stringify(l.data));
  assert.deepEqual([l.data.project.sent, l.data.project.left], [[], [{ name: "Docs", why: "a link to somewhere else: not followed" }]]);
  assert.doesNotMatch(asked.at(-1)!.prompt, /OTHER COMPANY/);
  // not asked for: nothing of the project goes
  await api.post("/os/api/office/helper", { via: "default", question: "Again?", doc: DOC, loc });
  assert.doesNotMatch(asked.at(-1)!.prompt, /PROJECT:|capability/);
});

// ── the rewrite in the text ──
const schema = realEditor().schema;
const stateOf = (paras: string[], on = false) => realState({ type: "doc", content: paras.map((t) => ({ type: "paragraph", content: t ? [{ type: "text", text: t }] : undefined })) }, { author: () => "Owner", on: () => on });
const texts = (st: EditorState) => st.doc.content.content.map((n) => n.textContent);
function rewrite(paras: string[], from: (s: EditorState) => [number, number], after: string, on = false) {
  let st = stateOf(paras, on);
  const [a, b] = from(st);
  const n = applyRewrite(() => st, (tr) => { st = st.apply(tr); }, a, b, after, "Codex");
  const yes = st.apply(decide(st, true)).doc, no = st.apply(decide(st, false)).doc;
  return { st, n, list: changes(st.doc).map((c) => [c.kind, c.author, st.doc.textBetween(c.from, c.to, "¶")]), yes: yes.content.content.map((x) => x.textContent), no: no.content.content.map((x) => x.textContent) };
}
const all = (s: EditorState): [number, number] => [1, s.doc.content.size - 1];

test("a helper's rewrite goes in as word-level tracked changes in its name, Track Changes on or off", () => {
  assert.deepEqual(wordDiff("The big dog barked loudly.", "The large dog barked.").map((o) => [o.op, o.text]), [["keep", "The "], ["del", "big"], ["ins", "large"], ["keep", " dog barked"], ["del", " loudly"], ["keep", "."]]);
  for (const on of [false, true]) {
    const r = rewrite(["The big dog barked loudly."], all, "The large dog barked.", on);
    assert.equal(r.n, 3, "three changed runs");
    assert.deepEqual(r.list, [["deletion", "Codex", "big"], ["insertion", "Codex", "large"], ["deletion", "Codex", " loudly"]], `switch ${on ? "on" : "off"}`);
    assert.deepEqual(texts(r.st), ["The biglarge dog barked loudly."], "deleted words stay, struck through, until decided");
    assert.deepEqual(r.yes, ["The large dog barked."]);
    assert.deepEqual(r.no, ["The big dog barked loudly."]);
    const date = (r.st.doc.firstChild!.child(1).marks.find((m) => m.type.name === "deletion")!.attrs.date as string).slice(0, 10);
    const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    assert.equal(date, today, "dated today (local time, as Word writes it)");
  }
});

test("a rewrite across paragraphs: words, a paragraph joined, a paragraph added; accept and reject give each text", () => {
  // two paragraphs become one
  const join1 = rewrite(["One part.", "Two part."], all, "One part. Two part.");
  assert.deepEqual(join1.yes, ["One part. Two part."]);
  assert.deepEqual(join1.no, ["One part.", "Two part."]);
  assert.ok(join1.list.some(([k, who]) => k === "pDel" && who === "Codex"), JSON.stringify(join1.list));
  // one paragraph becomes two, with a word changed
  const split = rewrite(["Alpha beta gamma."], all, "Alpha beta.\n\nDelta gamma.");
  assert.deepEqual(split.yes, ["Alpha beta.", "Delta gamma."]);
  assert.deepEqual(split.no, ["Alpha beta gamma."]);
  assert.ok(split.list.some(([k, who]) => k === "pIns" && who === "Codex"));
  // a selection inside a longer text: only its words change
  const part = rewrite(["Keep this. Fix teh speling here. Keep that."], (s) => { const t = s.doc.textContent, i = t.indexOf("Fix"); return [1 + i, 1 + i + "Fix teh speling here.".length]; }, "Fix the spelling here.");
  assert.deepEqual(part.yes, ["Keep this. Fix the spelling here. Keep that."]);
  assert.deepEqual(part.no, ["Keep this. Fix teh speling here. Keep that."]);
  assert.deepEqual(part.list.filter(([k]) => k !== "pIns" && k !== "pDel").map(([k, , t]) => [k, t]), [["deletion", "teh speling"], ["insertion", "the spelling"]], "two fixes a space apart read as one change");
  // the same text: nothing changes
  assert.equal(rewrite(["Fine as it is."], all, "Fine as it is.").n, 0);
});

test("a rewrite never removes what isn't words (a line break, a picture); Insert at cursor is a tracked insertion too", () => {
  let st = realState({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Line one" }, { type: "hardBreak" }, { type: "text", text: "line two" }] }] }, { author: () => "Owner", on: () => false });
  const sel = selectionText(st.doc, 1, st.doc.content.size - 1);
  assert.equal(sel.text, "Line one￼line two");
  applyRewrite(() => st, (tr) => { st = st.apply(tr); }, 1, st.doc.content.size - 1, "Line one, line two", "Claude");
  const yes = st.apply(decide(st, true)).doc.firstChild!;
  assert.equal(yes.childCount >= 2 && yes.content.content.some((n) => n.type.name === "hardBreak"), true, "the line break is still there");
  let st2 = stateOf(["Start."]);
  insertAs(() => st2, (tr) => { st2 = st2.apply(tr); }, 7, "Next one.\n\nAnd more.", "Mira");
  assert.deepEqual(texts(st2), ["Start. Next one.", "And more."], "a space after what's before it");
  assert.ok(changes(st2.doc).every((c) => c.author === "Mira"), JSON.stringify(changes(st2.doc)));
  assert.deepEqual(st2.apply(decide(st2, false)).doc.content.content.map((n) => n.textContent), ["Start."]);
});

test("a rewrite never crosses table cells; never touches unsettled changes; reads deleted words as gone", () => {
  // two cells: refused, saying why
  let st = realState({ type: "doc", content: [{ type: "table", content: [{ type: "tableRow", content: [
    { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "First" }] }] },
    { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Second" }] }] },
  ] }] }] }, { author: () => "Owner", on: () => false });
  const sel = selectionText(st.doc, 1, st.doc.content.size - 1);
  assert.equal(sel.cells, 2);
  assert.throws(() => applyRewrite(() => st, (tr) => { st = st.apply(tr); }, 1, st.doc.content.size - 1, "First\n\nSecond", "Codex"), /one table cell/);
  // one cell is fine
  let one = 0; st.doc.descendants((n, pos) => { if (!one && n.isTextblock) one = pos; return !one; });
  assert.equal(applyRewrite(() => st, (tr) => { st = st.apply(tr); }, one + 1, one + 6, "Fifth", "Codex"), 2, "one word out, one in");
  const done = st.apply(decide(st, true)).doc;
  assert.equal(done.textBetween(0, done.content.size, "|"), "Fifth|Second|"); // (and the editor's own empty paragraph after a table)
  // a pending insertion inside the words (by the same helper): refused, nothing changed
  const ins = { type: "insertion", attrs: { id: "9", author: "Codex", date: "2026-10-01T09:00:00Z" } };
  let p = realState({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "The " }, { type: "text", text: "big", marks: [ins] }, { type: "text", text: " dog." }] }] }, { author: () => "Owner", on: () => false });
  const before = p.doc;
  assert.equal(selectionText(p.doc, 1, p.doc.content.size - 1).pending, true);
  assert.throws(() => applyRewrite(() => p, (tr) => { p = p.apply(tr); }, 1, p.doc.content.size - 1, "The large dog.", "Codex"), /Accept or reject the changes/);
  assert.ok(p.doc.eq(before));
  // words already marked deleted are gone from what the helper reads, and stay deleted
  const del = { type: "deletion", attrs: { id: "8", author: "Lee Park", date: "2026-10-01T09:00:00Z" } };
  let q = realState({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "The " }, { type: "text", text: "big ", marks: [del] }, { type: "text", text: "dog." }] }] }, { author: () => "Owner", on: () => false });
  assert.equal(selectionText(q.doc, 1, q.doc.content.size - 1).text, "The dog.");
  applyRewrite(() => q, (tr) => { q = q.apply(tr); }, 1, q.doc.content.size - 1, "The dog!", "Codex");
  assert.equal(q.apply(decide(q, true)).doc.textContent, "The dog!");
  assert.equal(q.apply(decide(q, false)).doc.textContent, "The big dog.");
  assert.deepEqual(changes(q.doc).map((c) => [c.kind, c.author, q.doc.textBetween(c.from, c.to)]), [["deletion", "Lee Park", "big "], ["deletion", "Codex", "."], ["insertion", "Codex", "!"]]);
});

test("an inserted answer starts with a capital in any alphabet", () => {
  for (const [w, want] of [["école ouverte.", "École ouverte."], ["привет всем.", "Привет всем."]]) {
    let st = stateOf([""]);
    insertAs(() => st, (tr) => { st = st.apply(tr); }, 1, w, "Mira");
    assert.equal(st.doc.textContent, want);
  }
});

test("the helper panel's runs leave nothing behind: Codex isolated and ephemeral, Claude with no saved session", async () => {
  writeFileSync(join(dir, "claude.state"), "in");
  writeFileSync(join(dir, "codex.state"), "in");
  await api.get("/os/api/signins?fresh=1");
  writeFileSync(join(box.dir, "cli-args.log"), "");
  for (const via of ["codex", "claude"]) {
    const r = await api.post("/os/api/office/helper", { via, question: "What does it ask for?", doc: DOC });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const runs = readFileSync(join(box.dir, "cli-args.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x.args[0] === "exec" || x.args[0] === "-p");
  const codex = runs.find((x) => x.cli === "codex")!.args, claude = runs.find((x) => x.cli === "claude")!.args;
  for (const a of ["--ephemeral", "--ignore-user-config", "--ignore-rules"]) assert.ok(codex.includes(a), `codex ${a}: ${codex.join(" ")}`);
  assert.ok(claude.includes("--no-session-persistence"), `claude: ${claude.join(" ")}`);
});

test("Replace: a rework put in as the owner's own typing, in one step: off, the new words simply take the old ones' place; Track changes on, tracked as the owner's", () => {
  for (const on of [false, true]) {
    let st = stateOf(["Keep this line.", "The big dog barked loudly."], on);
    // a change someone else made first stays theirs to decide
    st = st.apply(st.tr.insertText("really ", 6).setMeta(trackKey, { as: "Lee Park" }));
    const lee = changes(st.doc).map((c) => c.id);
    const p2 = st.doc.firstChild!.nodeSize;
    const tr = replaceWords(st, p2 + 1, p2 + st.doc.child(1).nodeSize - 1, "The large dog barked.");
    assert.ok(tr.steps.length > 0);
    st = st.apply(tr); // (one transaction: one ⌘Z)
    const mine = changes(st.doc).filter((c) => !lee.includes(c.id));
    if (!on) {
      assert.equal(st.doc.child(1).textContent, "The large dog barked.", "the old words are gone, nothing struck through");
      assert.equal(mine.length, 0, "nothing to decide");
    } else {
      assert.ok(mine.length > 0 && mine.every((c) => c.author === "Owner"), "tracked as the owner's typing, never in the helper's name");
      assert.deepEqual(st.apply(decide(st, true, { ids: mine.map((c) => c.id) })).doc.child(1).textContent, "The large dog barked.");
    }
    assert.deepEqual(changes(st.doc).filter((c) => lee.includes(c.id)).map((c) => c.id), lee, "Lee's change is still there to decide");
    assert.equal(st.doc.child(0).textContent, "Keep really this line.");
  }
  // refused where a rework is: across table cells
  const cells = realState({ type: "doc", content: [{ type: "table", content: [{ type: "tableRow", content: [
    { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "One" }] }] },
    { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Two" }] }] },
  ] }] }] });
  assert.throws(() => replaceWords(cells, 1, cells.doc.content.size - 1, "Three"), /cell/);
});

test("Insert at cursor: an answer goes in as the owner's own typing in one step, never signed by the helper", () => {
  for (const on of [false, true]) {
    let st = stateOf(["First line."], on);
    const tr = insertPlain(st, st.doc.content.size - 1, "Next one.\n\nAnd more.");
    assert.ok(tr);
    st = st.apply(tr!); // (one transaction: one ⌘Z)
    assert.deepEqual(texts(st), ["First line. Next one.", "And more."], `lines as paragraphs, spaced after the words before (switch ${on ? "on" : "off"})`);
    const made = changes(st.doc);
    if (!on) assert.equal(made.length, 0, "plain: nothing to decide");
    else assert.ok(made.length > 0 && made.every((c) => c.author === "Owner"), "tracked as the owner's typing, never in the helper's name");
  }
  assert.equal(insertPlain(stateOf(["x"]), 1, "   "), null, "nothing to put in");
});
