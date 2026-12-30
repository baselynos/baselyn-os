import { test } from "node:test";
import assert from "node:assert/strict";
import { diffOne, makeAnchor, mapRange, resolveAnchor } from "../src/lib/anchor.ts";
import { toPrompter } from "../src/lib/script-text.ts";

const SCRIPT = `COLD OPEN
I used to be the person everybody called for everything.
Then I stopped using AI like a search engine and started using it like a coworker.

MAIN THESIS
This video is not about replacing people with AI.
`;
const at = (t: string, q: string) => { const i = t.indexOf(q); assert.ok(i >= 0, q); return [i, i + q.length] as const; };

test("anchor stays put when nothing changed", () => {
  const [s, e] = at(SCRIPT, "started using it like a coworker");
  const a = makeAnchor(SCRIPT, s, e);
  assert.deepEqual(resolveAnchor(SCRIPT, a), { start: s, end: e, state: "ok" });
});

test("anchor follows its passage when text is added above it (edited outside the OS)", () => {
  const [s, e] = at(SCRIPT, "started using it like a coworker");
  const a = makeAnchor(SCRIPT, s, e);
  const edited = "HOOK\nA brand new opening line goes here.\n\n" + SCRIPT;
  const r = resolveAnchor(edited, a);
  assert.equal(r.state, "ok");
  assert.equal(edited.slice(r.start, r.end), "started using it like a coworker");
});

test("repeated words: context picks the right occurrence", () => {
  const t = "Say it here. The point. Then say it again later. The point. End.";
  const second = t.lastIndexOf("The point.");
  const a = makeAnchor(t, second, second + "The point.".length);
  const moved = "Intro. " + t;
  const r = resolveAnchor(moved, a);
  assert.equal(r.start, second + 7);
});

test("passage reworded but surroundings intact → edited, pinned between its neighbours", () => {
  const [s, e] = at(SCRIPT, "I used to be the person everybody called for everything.");
  const a = makeAnchor(SCRIPT, s, e);
  const edited = SCRIPT.replace("I used to be the person everybody called for everything.", "Everyone used to call me for everything.");
  const r = resolveAnchor(edited, a);
  assert.equal(r.state, "edited");
  assert.equal(edited.slice(r.start, r.end), "Everyone used to call me for everything.");
});

test("passage and its surroundings gone → orphaned (flagged, not silently moved)", () => {
  const [s, e] = at(SCRIPT, "This video is not about replacing people with AI.");
  const a = makeAnchor(SCRIPT, s, e);
  const r = resolveAnchor("A completely different script now.\n", a);
  assert.equal(r.state, "orphaned");
});

test("live edits carry ranges: typing before, inside, after, and deleting the passage", () => {
  const t = "aaa BBB ccc";
  const r = { start: 4, end: 7 };
  assert.deepEqual(mapRange(r, diffOne(t, "xx aaa BBB ccc")!), { start: 7, end: 10 });
  assert.deepEqual(mapRange(r, diffOne(t, "aaa BxBB ccc")!), { start: 4, end: 8 });
  assert.deepEqual(mapRange(r, diffOne(t, "aaa BBB cccc")!), { start: 4, end: 7 });
  assert.equal(mapRange(r, diffOne(t, "aaa  ccc")!), null);
  assert.deepEqual(mapRange(r, diffOne(t, "aaa BBB! ccc")!), { start: 4, end: 7 }); // typing right after it isn't part of it
});

test("teleprompter text drops Markdown, import comments and links; sentences mode breaks lines", () => {
  const md = "<!-- Imported from Google Drive -->\n# Script — Title\n\n**Bold** start. Then [a link](https://x.y) here! And `code`.\n\n- a bullet\n\n\n\n---\nEnd.";
  assert.equal(toPrompter(md), "Script — Title\n\nBold start. Then a link here! And code.\n\n• a bullet\n\nEnd.\n");
  assert.equal(toPrompter(md, "sentences"), "Script — Title\n\nBold start.\nThen a link here!\nAnd code.\n\n• a bullet\n\nEnd.\n");
});
