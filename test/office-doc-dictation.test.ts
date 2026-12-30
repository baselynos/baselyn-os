// Dictation in Documents: the route (the owner's only, the caps, Whisper or none) against the real server with a
// stand-in Whisper, and what dictated words do in the text (spoken commands, spacing, tracked like typing).
import { after, before, test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { ChildProcess } from "node:child_process";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { AGENT_KEY, client, sandbox, start, stop, type Box } from "./helpers.ts";
import { calledOff, dictate, dictationPieces, spaced, TakePoint } from "../src/office/doc/dictation.ts";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, trackPlugin } from "../src/office/doc/track.ts";

/** A mono 16-bit WAV: a tone, or silence. */
function wav(seconds: number, loud: boolean) {
  const rate = 16000, n = Math.round(rate * seconds), b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(loud ? Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000) : 0, 44 + i * 2);
  return new Uint8Array(b);
}

let whisper: Server, url = "", calls = 0;
let on: { box: Box; srv: ChildProcess }, off: { box: Box; srv: ChildProcess };
before(async () => {
  whisper = createServer((req, res) => { req.resume().on("end", () => { calls++; res.end(JSON.stringify({ success: true, text: " Hello there. New paragraph. Next part.", language: "en", duration: 1 })); }); });
  await new Promise<void>((r) => whisper.listen(0, "127.0.0.1", () => r()));
  url = `http://127.0.0.1:${(whisper.address() as any).port}`;
  const a = await sandbox(), b = await sandbox();
  on = { box: a, srv: await start(a, { BWOS_WHISPER_URL: url }) };
  off = { box: b, srv: await start(b, { BWOS_WHISPER_URL: "" }) };
});
after(async () => { await Promise.all([on && stop(on.srv), off && stop(off.srv)]); whisper?.close(); });

test("dictation route: the owner's only, Whisper's words back, silence is no words, the caps hold", async () => {
  const api = client(on.box);
  assert.deepEqual((await api.get("/os/api/office/voice")).data, { on: true });
  const r = await api.raw("POST", "/os/api/office/voice", wav(1, true), { "content-type": "audio/wav" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.text, "Hello there. New paragraph. Next part.");
  // silence never reaches Whisper (it hears "Thank you." in it): no words, not an error
  const before = calls;
  const quiet = await api.raw("POST", "/os/api/office/voice", wav(1, false), { "content-type": "audio/wav" });
  assert.equal(quiet.status, 200);
  assert.deepEqual([quiet.data.text, quiet.data.silent], ["", true]);
  assert.equal(calls, before, "silence wasn't sent");
  // an agent key gets 403, with the cookie too
  for (const path of ["/os/api/office/voice"]) {
    for (const method of ["GET", "POST"]) {
      const a = await api.raw(method, path, method === "POST" ? wav(1, true) : undefined, { authorization: `Bearer ${AGENT_KEY}`, "content-type": "audio/wav" });
      assert.equal(a.status, 403, `${method} ${path}`);
      assert.match(a.data.error, /Only .* can/);
    }
  }
  // the caps: an empty recording, and one over 60 MB
  assert.equal((await api.raw("POST", "/os/api/office/voice", new Uint8Array(10), { "content-type": "audio/webm" })).status, 400);
  assert.equal((await api.raw("POST", "/os/api/office/voice", new Uint8Array(61 * 1024 ** 2), { "content-type": "audio/webm" })).status, 413);
});

test("dictation route: with no Whisper on this OS, no mic (off) and a 503 that says why", async () => {
  const api = client(off.box);
  assert.deepEqual((await api.get("/os/api/office/voice")).data, { on: false });
  const r = await api.raw("POST", "/os/api/office/voice", wav(1, true), { "content-type": "audio/wav" });
  assert.equal(r.status, 503);
  assert.match(r.data.error, /Whisper/);
  assert.doesNotMatch(r.data.error, /\d+\.\d+\.\d+\.\d+|Helios|workstation|laptop/i, "the machine is never named");
});

test("dictated words: spoken commands, the space before, and Track Changes records them like typing", () => {
  assert.deepEqual(dictationPieces("Hello there. New paragraph. Next part, new line and more."), [{ text: "Hello there." }, { cmd: "para" }, { text: "Next part," }, { cmd: "line" }, { text: "and more." }]);
  assert.deepEqual(dictationPieces("A newline isn't a command, nor is renew paragraph."), [{ text: "A newline isn't a command, nor is renew paragraph." }]);
  assert.deepEqual([spaced("", "Hi"), spaced("ord", "hi"), spaced("rd ", "Hi"), spaced("ord", ", then")], ["Hi", " hi", "Hi", ", then"]);
  // a capital where a paragraph, a line or a sentence starts; no space after a line break
  assert.deepEqual([spaced("", "a start"), spaced("ld\n", "a third line"), spaced("nd.", "next one"), spaced("d. ", "next"), spaced("and", "more")], ["A start", "A third line", " Next one", "Next", " more"]);
  const schema = realEditor().schema;
  const doc = schema.nodeFromJSON({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Start" }] }] });
  let st = realState(doc, { author: () => "Owner", on: () => true });
  // every transaction the editor applies (Track Changes' own too) moves the take's point, as the editor's listener does
  let point: TakePoint | null = null;
  const apply = (tr: Transaction) => { const r = st.applyTransaction(tr); st = r.state; for (const t of r.transactions) point?.map(t); };
  const take = (said: string) => dictate(() => st, point!, said, apply);
  apply(st.tr.setSelection(TextSelection.create(st.doc, 6)));
  point = new TakePoint(st.selection.from, st.selection.to);
  take("Hello there. New paragraph. Next part.");
  assert.deepEqual(st.doc.content.content.map((n) => n.textContent), ["Start Hello there.", "Next part."]);
  const ch = changes(st.doc).map((c) => [c.kind, c.author, st.doc.textBetween(c.from, c.to)]);
  assert.deepEqual(ch, [["pIns", "Owner", "Start Hello there."], ["insertion", "Owner", " Hello there."], ["insertion", "Owner", "Next part."]]);
  // a selection when the mic was pressed is replaced, as typing replaces it
  apply(st.tr.setSelection(TextSelection.create(st.doc, 1, 6)));
  point = new TakePoint(st.selection.from, st.selection.to);
  take("Begin");
  assert.equal(st.doc.firstChild!.textContent, "StartBegin Hello there.", "tracked: the old word stays, struck through, the new one follows");
  assert.deepEqual(changes(st.doc).filter((c) => c.from < 12).map((c) => [c.kind, st.doc.textBetween(c.from, c.to)]).slice(0, 3), [["pIns", "StartBegin Hello there."], ["deletion", "Start"], ["insertion", "Begin"]]);
});

test("a piece that comes back late lands where it was said, never in the selection made since", () => {
  const schema = realEditor().schema;
  let st = realState({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Alpha" }] }, { type: "paragraph", content: [{ type: "text", text: "Beta" }] }] }, { author: () => "Owner", on: () => false });
  let point: TakePoint | null = null;
  const apply = (tr: Transaction) => { const r = st.applyTransaction(tr); st = r.state; for (const t of r.transactions) point?.map(t); };
  // the mic is pressed after "Alpha"…
  apply(st.tr.setSelection(TextSelection.create(st.doc, 6)));
  point = new TakePoint(6, 6);
  // …then, before Whisper answers, "Beta" is selected and something is typed at the very start
  apply(st.tr.setSelection(TextSelection.create(st.doc, 8, 12)));
  apply(st.tr.insertText("Note: ", 1, 1));
  dictate(() => st, point, "one two.", apply);
  assert.deepEqual(st.doc.content.content.map((n) => n.textContent), ["Note: Alpha one two.", "Beta"], "after Alpha, and Beta untouched");
  assert.equal(st.doc.textBetween(st.selection.from, st.selection.to), "Beta", "the selection is still the owner's");
  // the next piece follows on
  dictate(() => st, point, "three.", apply);
  assert.equal(st.doc.firstChild!.textContent, "Note: Alpha one two. Three.");
  // the place is gone (its paragraph deleted): the words go to the nearest place that takes text, not lost
  apply(st.tr.delete(0, st.doc.firstChild!.nodeSize));
  dictate(() => st, point, "four.", apply);
  assert.match(st.doc.textContent, /Four\.|four\./);
  assert.match(st.doc.textContent, /Beta/);
});

test("a start called off while the browser still asks for the mic: the mic and its meter stop the moment it comes", () => {
  let stopped = 0, closed = 0;
  const stream = { getTracks: () => [{ stop: () => { stopped++; } }, { stop: () => { stopped++; } }] };
  const ctx = { close: () => { closed++; return Promise.resolve(); } };
  assert.equal(calledOff(3, 3, true, stream, ctx), false, "still this start, still on screen: go on");
  assert.deepEqual([stopped, closed], [0, 0]);
  assert.equal(calledOff(3, 4, true, stream, ctx), true, "Stop or Esc pressed meanwhile");
  assert.equal(calledOff(3, 3, false, stream, ctx), true, "the document closed meanwhile");
  assert.deepEqual([stopped, closed], [4, 2], "every track stopped, the meter closed, each time");
});

test("capitals in any alphabet, the first letter only", () => {
  assert.deepEqual([spaced("", "école ouverte"), spaced("", "привет мир"), spaced("", "«ça va»"), spaced("", "3 apples")], ["École ouverte", "Привет мир", "«Ça va»", "3 apples"]);
});
