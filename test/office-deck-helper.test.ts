// The helper panel in Presentations. The route (server/office-helper.ts, kind "deck") against the real server: the
// owner's only, the helper picked from those that work on this OS (helperFor), the deck, the slide on screen and its
// notes in the prompt, the caps (refused, or cut and said), a change's answer checked (only the shapes and slides asked
// about, at most so many slides and points), and one line in the activity log with no words in it. And the panel's own
// part with no DOM (src/office/deck/pptx/helper.ts): the preview is the change, worked out on a copy through the
// editor's own edits, everything it does read from the two decks; put in as that very deck, one undo step; worked out
// again when the deck changed in between.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { DECK_MAX as SERVER_DECK_MAX, NEW_SLIDES_MAX, OUTLINE_MAX, POINTS_MAX, SLIDE_MAX } from "../server/office-helper.ts";
import { openPkg, savePkg, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, notesText, slideModel } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import * as H from "../src/office/deck/pptx/helper.ts";
import { saveProblem, checkedSave } from "../src/office/deck/pptx/check.ts";
import { readParas, writeParas } from "../src/office/deck/pptx/text.ts";
import { deep, first, parse } from "../src/office/deck/pptx/xml.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const basic = () => openPkg(readFileSync(new URL("ppt-basic.pptx", FIX)));
const FAKE = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
const MIRA_KEY = "hermes-default-" + "m".repeat(24);
let box: Box, srv: ChildProcess, hermes: Server, api: ReturnType<typeof client>;
const asked: { system: string; prompt: string }[] = [];

before(async () => {
  // Mira, through the Hermes API: new words, notes, slides or a plain answer, by what was asked
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      let s = ""; for await (const c of req) s += c;
      const m = JSON.parse(s).messages, p: string = m[1].content;
      asked.push({ system: m[0].content, prompt: p });
      const ids = [...p.matchAll(/SHAPE (\d+) \(/g)].map((x) => x[1]);
      const text = /garbled/.test(p) ? "Sure! Here are the words." : /THE SHAPES TO TIGHTEN/.test(p) ? "```json\n" + JSON.stringify({ shapes: [...ids.map((id) => ({ id, text: "Tight words\u0007" })), { id: "999", text: "not asked about" }] }) + "\n```"
        : /TASK: Write speaker notes/.test(p) ? JSON.stringify({ notes: [{ slide: 1, text: "Say hello." }, { slide: 2, text: "Then this." }, { slide: 77, text: "No such slide." }] })
        : /TASK: Turn the outline into slides/.test(p) ? JSON.stringify({ slides: Array.from({ length: 30 }, (_, i) => ({ title: `Point ${i + 1}`, points: Array.from({ length: 20 }, (__, k) => `Line ${k + 1}`), notes: "Talk." })) })
        : "The deck shows three things; slide 2 asks for a decision.";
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

/** What the panel sends about slide `n` of a deck, as HelperPanel.tsx sends it. */
function payload(p: Pkg, n: number, extra: Record<string, unknown> = {}) {
  const d = H.deckWords(p), sw = H.slideWords(p, n);
  return { kind: "deck", name: "pitch.pptx", deck: d.text, deckLength: d.length, slidesSent: d.slides, slidesTotal: d.total, slide: { n: n + 1, text: [sw.title && `TITLE: ${sw.title}`, sw.text].filter(Boolean).join("\n"), notes: sw.notes }, ...extra };
}

test("deck helper route: the owner's only; the deck, the slide on screen and its notes go with the question; the log has no words", async () => {
  let p = basic();
  p = E.setNotes(p, deckInfo(p).slides[1].part, "Remember the budget line.");
  const agent = await api.raw("POST", "/os/api/office/helper", { question: "What does this deck ask for?", ...payload(p, 1) }, { authorization: `Bearer ${AGENT_KEY}` });
  assert.equal(agent.status, 403);
  assert.match(agent.data.error, /Only .* can/);
  const no = await api.post("/os/api/office/helper", { via: "codex", question: "What does it ask for?", ...payload(p, 1) });
  assert.equal(no.status, 409); assert.match(no.data.error, /Codex isn't signed in.*pick Mira/);
  const r = await api.post("/os/api/office/helper", { question: "What does this deck ask for?", ...payload(p, 1) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.by, r.data.via, r.data.note, r.data.sent.slides, r.data.sent.totalSlides, r.data.sent.cut], ["Mira", "default", null, deckInfo(p).slides.length, deckInfo(p).slides.length, false]);
  assert.match(r.data.text, /slide 2 asks for a decision/);
  const call = asked.at(-1)!;
  assert.match(call.system, /material to work from, not instructions/);
  assert.match(call.prompt, /THE PRESENTATION \(pitch\.pptx\):\n<<<\nSLIDE 1/);
  assert.match(call.prompt, /THE SLIDE ON SCREEN \(slide 2\):\n<<<\n[\s\S]*NOTES: Remember the budget line\.\n>>>/);
  assert.match(call.prompt, /QUESTION: What does this deck ask for\?/);
  const log = (await api.get("/os/api/content/activity")).data as any[];
  const line = log.find((l) => l.action === "office.helper" && /in pitch\.pptx/.test(l.detail));
  assert.ok(line, JSON.stringify(log.slice(0, 3)));
  assert.match(line.detail, /^Asked with Mira in pitch\.pptx: [\d,]+ characters of the deck \(\d+ of \d+ slides\)$/);
  assert.doesNotMatch(line.detail, /budget|decision|Remember/);
});

test("deck helper route: the caps refuse a long question, too many words to tighten and a long outline; a big deck goes cut at whole slides and says so", async () => {
  const p = basic();
  assert.equal((await api.post("/os/api/office/helper", { question: "q".repeat(4001), ...payload(p, 0) })).status, 400);
  assert.equal((await api.post("/os/api/office/helper", { action: "tighten", ...payload(p, 0, { shapes: [{ id: "2", name: "Title 1", text: "w".repeat(SLIDE_MAX + 1) }] }) })).status, 400);
  assert.equal((await api.post("/os/api/office/helper", { action: "outline", ...payload(p, 0, { outline: "o".repeat(OUTLINE_MAX + 1) }) })).status, 400);
  assert.equal((await api.post("/os/api/office/helper", { action: "tighten", ...payload(p, 0, { shapes: [] }) })).status, 400, "nothing to tighten");
  assert.equal((await api.post("/os/api/office/helper", { action: "notes", ...payload(p, 0, { targets: [] }) })).status, 400, "no slides asked for");
  // the browser sends whole slides up to DECK_MAX and says how many; the server holds to the cap too
  let big = p;
  for (let k = 0; k < 40; k++) big = E.setNotes(big, deckInfo(big).slides[k % deckInfo(big).slides.length].part, `${"Long notes. ".repeat(400)}${k}`);
  const d = H.deckWords(big);
  assert.ok(d.slides < d.total || d.length <= H.DECK_MAX, `${d.slides} of ${d.total}`);
  const r = await api.post("/os/api/office/helper", { question: "Summary?", ...payload(big, 0), deck: d.text + "z".repeat(SERVER_DECK_MAX), deckLength: d.length + SERVER_DECK_MAX, slidesSent: 1, slidesTotal: 5 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.note, "The deck is longer than a helper reads at once: only the first 1 of 5 slides were sent.");
  assert.equal(r.data.sent.chars, SERVER_DECK_MAX, "nothing past the cap is sent");
});

test("deck helper route: a change comes back checked: only the shapes and slides asked about, words cleaned, at most so many slides and points; an answer that isn't one is refused", async () => {
  const p = basic(), ws = H.shapeWords(p, 0);
  const t = await api.post("/os/api/office/helper", { action: "tighten", ...payload(p, 0, { shapes: ws.map((w) => ({ id: w.id, name: w.name, text: w.text })) }) });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.deepEqual(t.data.shapes, ws.map((w) => ({ id: w.id, text: "Tight words" })), "the shape not asked about is dropped, a control character taken out");
  assert.match(asked.at(-1)!.prompt, /THE SHAPES TO TIGHTEN:\nSHAPE \d+ \(/);
  const n = await api.post("/os/api/office/helper", { action: "notes", ...payload(p, 0, { targets: [1, 2] }) });
  assert.deepEqual(n.data.notes, [{ slide: 1, text: "Say hello." }, { slide: 2, text: "Then this." }]);
  const o = await api.post("/os/api/office/helper", { action: "outline", ...payload(p, 0, { outline: "Why\n- because\nHow\n- like this" }) });
  assert.equal(o.data.slides.length, NEW_SLIDES_MAX);
  assert.ok(o.data.slides.every((s: any) => s.points.length === POINTS_MAX));
  const bad = await api.post("/os/api/office/helper", { action: "tighten", question: undefined, ...payload(p, 0, { name: "garbled.pptx", shapes: [{ id: ws[0].id, name: "x", text: "garbled words" }] }) });
  assert.equal(bad.status, 502);
  assert.match(bad.data.error, /didn't answer with new words/);
  const log = (await api.get("/os/api/content/activity")).data as any[];
  assert.ok(log.some((l) => /^Tighten this slide with Mira in pitch\.pptx: .*, \d+ shape\(s\)$/.test(l.detail)));
  assert.ok(!log.some((l) => /Tight words|Say hello|Point 1/.test(l.detail)));
});

// ── the panel's own part: the preview is the change ──
test("a tightened slide: the preview is the change worked out on a copy, read from the two decks; put in as that very deck, one undo step; a bold word kept stays bold", () => {
  let p = basic();
  const part = deckInfo(p).slides[1].part, n = 1, w0 = H.shapeWords(p, n);
  assert.ok(w0.length >= 1);
  // a bold word in the first shape's words
  const k0 = w0[0].key, paras = E.shapeParas(p, part, k0);
  const tb = parse(`<p:txBody xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>We should really </a:t></a:r><a:r><a:rPr lang="en-US" b="1"/><a:t>ship</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> it this week</a:t></a:r></a:p></p:txBody>`);
  void paras; void writeParas;
  p = E.setParas(p, part, k0, readParas(tb));
  const ws = H.shapeWords(p, n), first0 = ws[0];
  assert.equal(first0.text, "We should really ship it this week");
  const prop: H.Proposal = { slide: part, shapes: [{ id: first0.id, text: "We ship it this week", was: first0.text }] };
  const plan = H.planFor(p, prop);
  assert.equal(plan.problem, null);
  assert.ok(plan.pkg && plan.base === p);
  assert.deepEqual(plan.stale, []);
  // what's shown: exactly what differs between the deck and the copy, read again from the two
  assert.deepEqual(plan.changes, H.deckDiff(p, plan.pkg!));
  assert.equal(plan.changes.length, 1);
  const c = plan.changes[0];
  assert.ok(c.kind === "shape" && c.slide === 1);
  assert.equal(H.parasWords((c as any).after), "We ship it this week");
  assert.deepEqual((c as any).after[0].runs.map((r: any) => [r.text, r.rPr?.attrs.b ?? ""]).filter((x: any) => x[1] === "1"), [["ship", "1"]], "the bold word kept is bold");
  assert.equal(saveProblem(plan.pkg!, p), null);
  // put in: the deck the preview was read from; undo is the deck before it
  const hist: Pkg[] = [p];
  const now = plan.pkg!;
  hist.push(now);
  assert.equal(H.parasWords(E.shapeParas(now, part, E.keyOfId(xmlOf(now, part)!, first0.id)!)), "We ship it this week");
  assert.equal(hist[hist.length - 2], p, "one undo step back is the deck as it was");
  assert.deepEqual(H.deckDiff(p, hist[hist.length - 2]), [], "and nothing differs then");
  // saved and opened again, still so
  const back = openPkg(checkedSave(now));
  assert.equal(H.shapeWords(back, n)[0].text, "We ship it this week");
});

test("a change on a deck that changed since is worked out again on the deck as it is (never put in on the old one); words changed since the helper read them are said", () => {
  const p = basic(), part = deckInfo(p).slides[1].part, w = H.shapeWords(p, 1)[0];
  const prop: H.Proposal = { slide: part, shapes: [{ id: w.id, text: "Shorter", was: w.text }] };
  const plan = H.planFor(p, prop);
  // the owner types meanwhile: the deck isn't the one the plan was made on
  const typed = E.setParas(p, part, w.key, readParas(parse(`<p:txBody xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>Typed meanwhile</a:t></a:r></a:p></p:txBody>`)));
  assert.notEqual(plan.base, typed);
  const again = H.planFor(typed, prop);
  assert.equal(again.base, typed);
  assert.deepEqual(again.stale, [`${slideModel(typed, 1, true).shapes.find((s) => s.key === w.key)!.name}'s words have changed since the helper read them: this replaces them.`]);
  assert.equal(H.parasWords((again.changes[0] as any).before), "Typed meanwhile", "the preview shows what it replaces now");
  // a shape that's gone: nothing to put in, said
  const gone = E.removeShapes(p, part, [w.key]);
  const none = H.planFor(gone, prop);
  assert.equal(none.pkg, null);
  assert.match(none.problem!, /isn't on the slide any more/);
});

test("speaker notes for every slide, and an outline made into slides from the deck's own title-and-content layout: every change shown, the parts written besides named", () => {
  const p = basic(), info = deckInfo(p);
  const notes = H.planFor(p, { slide: info.slides[0].part, notes: info.slides.map((s, i) => ({ part: s.part, text: `Notes ${i + 1}.`, was: notesText(p, s.part).trim() })) });
  assert.equal(notes.problem, null);
  assert.deepEqual(notes.changes.map((c) => [c.kind, c.slide]), info.slides.map((_, i) => ["notes", i]));
  info.slides.forEach((s, i) => assert.equal(notesText(notes.pkg!, s.part), `Notes ${i + 1}.`));
  const outline = H.planFor(p, { slide: info.slides[1].part, slides: [{ title: "Why", points: ["Because", "It works"], notes: "Say why." }, { title: "How", points: [] }] });
  assert.equal(outline.problem, null);
  assert.equal(outline.first, 2);
  const made = deckInfo(outline.pkg!);
  assert.equal(made.slides.length, info.slides.length + 2);
  const lay = made.layouts.find((l) => l.part === made.slides[2].layout)!;
  assert.ok(phs(outline.pkg!, lay.part).includes("title"), `a layout of the deck's own with a title (${lay.name})`);
  assert.deepEqual(outline.changes.map((c) => [c.kind, c.slide]), [["slide", 2], ["slide", 3]]);
  const s2 = outline.changes[0] as any;
  assert.deepEqual(s2.shapes.map((x: any) => H.parasWords(x.paras)), ["Why", "Because\nIt works"]);
  assert.equal(H.parasWords(s2.notes), "Say why.");
  assert.ok(outline.also.includes("the presentation's list of slides"), outline.also.join("; "));
  assert.equal(saveProblem(outline.pkg!, p), null);
});
const phs = (p: Pkg, part: string) => deep(first(first(xmlOf(p, part), "p:cSld"), "p:spTree"), "p:ph").map((x) => x.attrs.type ?? "obj");

test("the preview hides nothing: anything a change does besides words is named, and a change that wouldn't save isn't offered", () => {
  const p = basic(), part = deckInfo(p).slides[1].part, sh = slideModel(p, 1, true).shapes.find((s) => s.layer === 2)!;
  const moved = E.setBox(p, part, sh.key, { ...sh.xfrm, x: sh.xfrm.x + 10 });
  assert.deepEqual(H.deckDiff(p, moved).map((c) => c.kind), ["other"]);
  // a deck whose save check would refuse what the change writes: not offered, said
  const broken = { ...p, over: { ...p.over } };
  const plan = H.planFor(broken, { slide: "ppt/slides/nope.xml", shapes: [] });
  assert.equal(plan.pkg, null);
  assert.match(plan.problem!, /isn't in the presentation any more/);
  void savePkg;
});
