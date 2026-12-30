// AI check in Documents: the route (the owner's only, Winston's limits, its refusals in plain words, the credits kept,
// none of it without a key) against the real server with a stand-in Winston, and the words it reads and the sentences
// it marks in a real editor document (aicheck-text.ts).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { ChildProcess } from "node:child_process";
import { EditorState } from "@tiptap/pm/state";
import { AGENT_KEY, client, configure, logOf, sandbox, start, stop, type Box } from "./helpers.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { newModel } from "../src/office/doc/model.ts";
import { posOf, realEditor, realState, run } from "./doc-editor.ts";
import { aiKey, aiMarksPlugin, checkText, hideMarks, locate, markAt, showMarks, type AiMark } from "../src/office/doc/aicheck-text.ts";

const KEY = "winston-test-key-" + "w".repeat(20);
const LONG = "We deliver the assessment in three phases over twelve weeks. ".repeat(12); // over 600 characters
let winston: Server, url = "", seen: { auth: string; body: any }[] = [], answer: { status: number; body: any } = { status: 200, body: {} };
let on: { box: Box; srv: ChildProcess }, off: { box: Box; srv: ChildProcess }, school: { box: Box; srv: ChildProcess };
before(async () => {
  winston = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c)).on("end", () => {
      seen.push({ auth: String(req.headers.authorization ?? ""), body: JSON.parse(raw || "{}") });
      res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((r) => winston.listen(0, "127.0.0.1", () => r()));
  url = `http://127.0.0.1:${(winston.address() as any).port}`;
  const a = await sandbox(), b = await sandbox();
  on = { box: a, srv: await start(a, { WINSTON_API_KEY: KEY, BWOS_WINSTON_URL: url }) };
  off = { box: b, srv: await start(b, { WINSTON_API_KEY: "" }) };
  // School on, with a School folder: a student's OS
  const c = await sandbox();
  mkdirSync(join(c.dir, "school"));
  configure(c, (cfg) => { cfg.features = { school: true }; cfg.school = { root: join(c.dir, "school") }; });
  school = { box: c, srv: await start(c, { WINSTON_API_KEY: KEY, BWOS_WINSTON_URL: url }) };
});
after(async () => { await Promise.all([on && stop(on.srv), off && stop(off.srv), school && stop(school.srv)]); winston?.close(); });

test("AI check route: Winston's score and sentences back, the credits kept, the owner's only", async () => {
  const api = client(on.box);
  assert.deepEqual((await api.get("/os/api/office/aicheck")).data, { on: true, credits: null, at: null, schoolWs: null });
  answer = { status: 200, body: { status: 200, score: 23.6, sentences: [{ length: 60, score: 12.4, text: "We deliver the assessment in three phases over twelve weeks." }, { text: "Fine.", score: 91 }, { text: 7, score: 3 }],
    input: "text", attack_detected: { zero_width_space: false, homoglyph_attack: true }, readability_score: 48, credits_used: 88, credits_remaining: 1912, version: "5.0", language: "en" } };
  seen = [];
  const r = await api.post("/os/api/office/aicheck", { text: `  ${LONG}  `, name: "SGC26005 technical approach.docx" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].auth, `Bearer ${KEY}`);
  assert.deepEqual(seen[0].body, { text: LONG.trim(), sentences: true, language: "auto" });
  assert.equal(r.data.score, 24);
  assert.deepEqual(r.data.sentences, [{ text: "We deliver the assessment in three phases over twelve weeks.", score: 12 }, { text: "Fine.", score: 91 }], "a sentence without text is left out");
  assert.deepEqual(r.data.credits, { used: 88, left: 1912 });
  assert.deepEqual(r.data.tricks, { zeroWidth: false, lookAlike: true });
  assert.equal(r.data.shaky, false);
  // the credits Winston said were left, for the panel before the next check (600: only the app reads it)
  const st = (await api.get("/os/api/office/aicheck")).data;
  assert.equal(st.credits, 1912);
  assert.ok(st.at);
  const kept = join(on.box.dir, "data", "office", "aicheck.json");
  assert.equal(JSON.parse(readFileSync(kept, "utf8")).credits, 1912);
  // the activity log: the file, the score, the credits; never the words
  const log = (await api.get("/os/api/content/activity")).data as any[];
  const line = log.find((x) => x.action === "office.aicheck");
  assert.ok(line, "a line in the activity log");
  assert.match(line.detail, /SGC26005 technical approach\.docx.*human score 24.*88 credits/);
  assert.doesNotMatch(JSON.stringify(log), /three phases/);
  // the key never leaves the server
  assert.doesNotMatch(JSON.stringify([r.data, st, log]) + logOf(on.srv), new RegExp(KEY));
  // an agent key gets 403, with the cookie too
  for (const method of ["GET", "POST"]) {
    const a = await api.raw(method, "/os/api/office/aicheck", method === "POST" ? { text: LONG } : undefined, { authorization: `Bearer ${AGENT_KEY}` });
    assert.equal(a.status, 403, method);
    assert.match(a.data.error, /Only .* can/);
  }
  assert.equal(seen.length, 1, "an agent's check never reached Winston");
});

test("AI check route: Winston's limits, and its refusals in plain words", async () => {
  const api = client(on.box);
  seen = [];
  const short = await api.post("/os/api/office/aicheck", { text: "x".repeat(299) });
  assert.equal(short.status, 400);
  assert.match(short.data.error, /at least 300 characters/);
  assert.equal((await api.post("/os/api/office/aicheck", { text: "x".repeat(150_001) })).status, 400);
  assert.equal((await api.post("/os/api/office/aicheck", { text: 42 })).status, 400);
  assert.equal(seen.length, 0, "nothing too short or too long was sent");
  const cases: [number, any, number, RegExp][] = [
    [402, { error: "PAYMENT_REQUIRED" }, 402, /Out of Winston credits/],
    [401, { error: "UNAUTHORIZED" }, 502, /turned the key down.*WINSTON_API_KEY/],
    [429, { error: "TOO_MANY_REQUESTS" }, 429, /Try again in a minute/],
    [400, { error: "BAD_REQUEST", description: "Language not supported." }, 400, /Language not supported/],
    [500, { error: "INTERNAL_SERVER_ERROR" }, 502, /Winston answered 500/],
    [200, { status: 200, sentences: [] }, 502, /without a score/],
  ];
  for (const [status, body, code, says] of cases) {
    answer = { status, body };
    const r = await api.post("/os/api/office/aicheck", { text: LONG });
    assert.equal(r.status, code, `Winston ${status}`);
    assert.match(r.data.error, says);
  }
  // a short text still goes (Winston's minimum is 300), but the answer says it isn't reliable under 600
  answer = { status: 200, body: { score: 80, sentences: [] } };
  const shaky = await api.post("/os/api/office/aicheck", { text: "y ".repeat(200) });
  assert.equal(shaky.status, 200);
  assert.equal(shaky.data.shaky, true);
  assert.deepEqual(shaky.data.credits, { used: null, left: null });
});

test("AI check route: with no Winston key on this OS, no tab (off) and a 503 that says why", async () => {
  const api = client(off.box);
  assert.deepEqual((await api.get("/os/api/office/aicheck")).data, { on: false, credits: null, at: null, schoolWs: null });
  const r = await api.post("/os/api/office/aicheck", { text: LONG });
  assert.equal(r.status, 503);
  assert.match(r.data.error, /WINSTON_API_KEY/);
});

test("AI check from School: a Word, Markdown or text file in My work, read as the editor reads it; nothing else", async () => {
  const api = client(school.box);
  const course = (await api.post("/os/api/school/courses", { name: "Composition", code: "ENGL 101", termStart: "2026-08-31" })).data;
  const a = (await api.post("/os/api/school/assignments", { courseId: course.id, name: "Essay 2", dueAt: "2026-10-30T06:59:00Z" })).data.assignment;
  const put = (name: string, body: string | Uint8Array) => api.raw("POST", `/os/api/school/assignments/${a.id}/work?name=${encodeURIComponent(name)}`, typeof body === "string" ? Buffer.from(body) : body);
  const essay = { ...newModel(), doc: { type: "doc", content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Why Libraries Matter" }] },
    { type: "paragraph", content: [{ type: "text", text: LONG.trim() }] },
  ] } } as any;
  assert.equal((await put("essay.docx", await exportDocx(essay, "essay"))).status, 200);
  assert.equal((await put("notes.md", `# Notes\n\n${LONG}`)).status, 200);
  assert.equal((await put("draft.pdf", "%PDF-1.4 not really")).status, 200);
  // the editor's status names the School folder's workspace, so a document there is known as schoolwork
  const ws = (await api.get("/os/api/files/workspaces")).data as any[];
  const st = (await api.get("/os/api/office/aicheck")).data;
  assert.equal(st.schoolWs, ws.find((w) => w.name === "School")?.index);
  assert.equal(typeof st.schoolWs, "number");
  answer = { status: 200, body: { score: 41, sentences: [{ text: "Why Libraries Matter", score: 70 }], credits_used: 130, credits_remaining: 1700, version: "5.0" } };
  seen = [];
  const r = await api.post(`/os/api/school/assignments/${a.id}/aicheck`, { rel: "essay.docx" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.score, 41);
  assert.match(seen[0].body.text, /^Why Libraries Matter\n+We deliver the assessment/, "the Word file's words, as the editor reads them");
  const md = await api.post(`/os/api/school/assignments/${a.id}/aicheck`, { rel: "notes.md" });
  assert.equal(md.status, 200);
  assert.match(seen[1].body.text, /^# Notes/);
  // not a kind it reads, not in My work, not there, outside the folder: refused, and nothing sent
  for (const [rel, code, says] of [["draft.pdf", 400, /Word \(\.docx\), Markdown and text/], ["nope.docx", 404, /isn't there/], ["../../x.md", 400, /isn't a file in this assignment/]] as [string, number, RegExp][]) {
    const bad = await api.post(`/os/api/school/assignments/${a.id}/aicheck`, { rel });
    assert.equal(bad.status, code, rel);
    assert.match(bad.data.error, says);
  }
  assert.equal(seen.length, 2);
  // the owner's only, like every School route
  const agent = await api.raw("POST", `/os/api/school/assignments/${a.id}/aicheck`, { rel: "essay.docx" }, { authorization: `Bearer ${AGENT_KEY}` });
  assert.equal(agent.status, 403);
  assert.equal(seen.length, 2);
});

// ── the words Winston reads, and the sentences marked in the document ──
const para = (...content: any[]) => ({ type: "paragraph", content });
const text = (t: string, marks?: any[]) => ({ type: "text", text: t, ...(marks ? { marks } : {}) });
const DEL = [{ type: "deletion", attrs: { id: "1", author: "Lee Park", date: "2026-10-01T09:00:00Z" } }];
const withMarks = (doc: any) => { const e = realEditor(), st = realState(doc); return EditorState.create({ schema: e.schema, doc: st.doc, plugins: [...st.plugins, aiMarksPlugin()] }); };
const doc = {
  type: "doc", content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Technical Approach")] },
    para(text("Our team brings “twenty years” of field work — across "), text("every ", DEL), text("county in the state.")),
    para(text("It is important to note that we leverage synergies.  We also show up on time.")),
  ],
};

test("AI check text: every change accepted, a block a line; sentences found however Winston spaces or quotes them", () => {
  const st = realState(doc);
  assert.equal(checkText(st.doc), "Technical Approach\nOur team brings “twenty years” of field work — across county in the state.\nIt is important to note that we leverage synergies.  We also show up on time.");
  const spots = locate(st.doc, [
    "Technical Approach Our team brings \"twenty years\" of field work - across county in the state.", // a heading run into the next line, plain quotes and dash
    "It is important to note that we leverage synergies.",
    "We also show up on time.",
    "A sentence that was never in it.",
    "every county", // deleted words are never matched
  ]);
  const words = (s: { from: number; to: number } | null) => s && st.doc.textBetween(s.from, s.to, "\n");
  assert.equal(words(spots[0]), "Technical Approach\nOur team brings “twenty years” of field work — across every county in the state.");
  assert.equal(words(spots[1]), "It is important to note that we leverage synergies.");
  assert.equal(words(spots[2]), "We also show up on time.");
  assert.equal(spots[3], null);
  assert.equal(spots[4], null);
  // in reading order: the same sentence twice is found twice, in its two places
  const twice = realState({ type: "doc", content: [para(text("Same line. Other line. Same line."))] });
  const [a, , b] = locate(twice.doc, ["Same line.", "Other line.", "Same line."]);
  assert.ok(a && b && b.from > a.from, "the second is the later one");
});

test("AI check highlight: AI and mixed sentences marked, never the human ones; it follows edits, hides and comes back", () => {
  let st = withMarks(doc);
  const [s1, s2, s3] = locate(st.doc, ["It is important to note that we leverage synergies.", "We also show up on time.", "Technical Approach"]);
  const marks: AiMark[] = [{ ...s1!, i: 0, score: 8 }, { ...s2!, i: 1, score: 96 }, { ...s3!, i: 2, score: 60 }];
  showMarks(st, (tr) => (st = run(st, tr)), marks);
  const deco = () => aiKey.getState(st)!.deco.find().map((d) => ({ i: d.spec.ai, words: st.doc.textBetween(d.from, d.to), cls: (d as any).type.attrs.class }));
  assert.deepEqual(deco(), [
    { i: 2, words: "Technical Approach", cls: "doc-ai doc-ai-mixed" },
    { i: 0, words: "It is important to note that we leverage synergies.", cls: "doc-ai doc-ai-ai" },
  ]);
  // typing before it: the mark moves with its words, and Go finds it there
  st = run(st, st.tr.insertText("Draft 2. ", posOf(st.doc, "It is important")));
  assert.equal(st.doc.textBetween(markAt(st, 0)!.from, markAt(st, 0)!.to), "It is important to note that we leverage synergies.");
  assert.equal(markAt(st, 1), null, "a human sentence isn't marked");
  // hidden: no decorations drawn, but they keep following the words
  hideMarks(st, (tr) => (st = run(st, tr)), true);
  const plugin = st.plugins.find((p) => p.spec.key === aiKey)!;
  assert.equal(plugin.props.decorations!.call(plugin, st), null);
  st = run(st, st.tr.insertText("Rev. ", posOf(st.doc, "Draft 2.")));
  hideMarks(st, (tr) => (st = run(st, tr)), false);
  assert.equal(st.doc.textBetween(markAt(st, 0)!.from, markAt(st, 0)!.to), "It is important to note that we leverage synergies.");
  // typing just after it leaves it marked; a word changed inside it takes its mark off (the score was for the old words)
  const at = markAt(st, 0)!;
  st = run(st, st.tr.insertText(" Really.", at.to));
  assert.ok(markAt(st, 0), "typing beside it");
  st = run(st, st.tr.insertText("use", posOf(st.doc, "leverage"), posOf(st.doc, "leverage") + "leverage".length));
  assert.equal(markAt(st, 0), null);
  // the whole sentence typed over: no mark stretched over the new words
  const at2 = markAt(st, 2)!;
  st = run(st, st.tr.insertText("How we work", at2.from, at2.to));
  assert.equal(markAt(st, 2), null);
  // a mark put on its words (bold, or a tracked deletion) counts as a change too
  showMarks(st, (tr) => (st = run(st, tr)), locate(st.doc, ["We also show up on time."]).map((x) => ({ ...x!, i: 5, score: 20 })));
  const at5 = markAt(st, 5)!;
  st = run(st, st.tr.addMark(at5.from, at5.from + 2, st.schema.marks.bold.create()));
  assert.equal(markAt(st, 5), null);
  // the marks never go in the document, and an empty list takes them all off
  assert.doesNotMatch(JSON.stringify(st.doc.toJSON()), /doc-ai/);
  showMarks(st, (tr) => (st = run(st, tr)), []);
  assert.equal(aiKey.getState(st)!.deco.find().length, 0);
});
