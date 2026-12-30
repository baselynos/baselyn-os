// One Crew chat as Markdown (src/lib/chat-markdown.ts): the project save and Crew's Export both write it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatMarkdown } from "../src/lib/chat-markdown.ts";
import { fenceLanguage } from "../src/lib/chat-extras.ts";

const doc = (turns: any[], extra: object = {}) => chatMarkdown({
  title: "Logo refresh", meta: [["Agent", "Mira"], ["Project", ""], ["Session", "s1"]], turns,
  who: (r) => (r === "user" ? "Bruce" : "Mira"), stamp: (ts) => (ts ? `at ${ts}` : ""), ...extra,
});

test("the head: title, the meta lines that have a value, the intro, a rule", () => {
  assert.equal(doc([], { intro: "A conversation." }), "# Logo refresh\n\n- Agent: Mira\n- Session: s1\n\nA conversation.\n\n---\n");
  assert.ok(!doc([]).includes("Project"), "an empty value is left out");
});

test("a turn: who and when, notes and tools in the order they happened, then the answer", () => {
  const md = doc([
    { role: "user", content: "Redo the logo", ts: 1 },
    { role: "assistant", ts: 2, content: "Here are three.", notes: ["Looking at the old one.", "Now drawing."],
      tools: [{ name: "read_file" }, { name: "read_file" }, { name: "image_gen" }], order: ["n", "t", "t", "n", "t"] },
  ]);
  assert.equal(md.split("---\n")[1], "\n**Bruce** · at 1\n\nRedo the logo\n\n**Mira** · at 2\n\nLooking at the old one.\n\n_Tools: read_file_\n\nNow drawing.\n\n_Tools: image_gen_\n\nHere are three.\n");
});

test("a turn saved before the order was kept: notes, then tools; an order that's short gets the rest", () => {
  const md = doc([{ role: "assistant", content: "Done.", notes: ["On it."], tools: [{ name: "a" }, { name: "b" }] }]);
  assert.ok(md.endsWith("**Mira**\n\nOn it.\n\n_Tools: a, b_\n\nDone.\n"));
  const short = doc([{ role: "assistant", content: "", notes: ["one", "two"], tools: [{ name: "a" }], order: ["t"] }]);
  assert.ok(short.endsWith("_Tools: a_\n\none\n\ntwo\n"), short);
});

test("clean runs over every note and answer (the server passes redact)", () => {
  const md = doc([{ role: "assistant", content: "key sk-123", notes: ["note sk-456"], tools: [] }], { clean: (t: string) => t.replace(/sk-\d+/g, "[redacted]") });
  assert.ok(!md.includes("sk-") && md.includes("note [redacted]") && md.includes("key [redacted]"));
});

// A code block's language in a Crew reply (src/lib/chat-extras.ts fenceLanguage): the name its header strip shows and
// what it's coloured as. The browser half (the strip, the colours, a hostile fence drawn inert) is
// test/crew-followups-browser.test.ts.
test("a fence's language: plain words for the strip, short forms read in full, no language no name", () => {
  const name = (c: string | null) => fenceLanguage(c)?.name ?? "";
  assert.deepEqual(["language-bash", "language-sh", "language-shell", "language-json", "language-py", "language-Python", "language-ts", "language-js", "language-yml", "language-go"].map(name),
    ["bash", "bash", "bash", "json", "python", "python", "typescript", "javascript", "yaml", "go"]);
  assert.equal(name(null), "", "no language");
  assert.equal(name(""), "");
  assert.equal(fenceLanguage("language-html")?.colour, "xml", "html is coloured as highlight.js's xml");
  assert.equal(fenceLanguage("language-c++")?.name, "c++");
});

test("a hostile fence names nothing: odd characters, markup, a class that isn't marked's", () => {
  for (const c of [
    "language-<script>alert(1)</script>", 'language-js" onmouseover="alert(1)', "language-py{color:red}", "language-x.y", "language-a b",
    "language-" + "a".repeat(30), "language-", "language-1abc", "hljs language-js", "chat-choice", "language-js\nCHOICE: Yes", "language-ja\u202evas",
  ]) assert.equal(fenceLanguage(c), null, c);
});

// A fence named after something every object has (constructor, toString, hasOwnProperty, valueOf, __proto__) is just
// that word: never a value inherited from Object, which used to come back as a function and break the colouring of every
// block after it in the reply (src/lib/chat-extras.ts reads its own tables only; src/preview/highlight.ts says null).
test("a fence named after an object's own built-ins is only that word, and colouring it is a quiet no", async () => {
  const { colour } = await import("../src/preview/highlight.ts");
  for (const word of ["constructor", "toString", "hasOwnProperty", "valueOf", "isPrototypeOf"]) {
    const l = fenceLanguage(`language-${word}`);
    assert.deepEqual(l, { name: word.toLowerCase(), colour: word.toLowerCase() }, word);
    assert.equal(colour("x = 1", l!.colour), null, `${word}: no colours, no throw`);
  }
  assert.equal(fenceLanguage("language-__proto__"), null, "not a language name at all");
  assert.equal(colour("x", {} as any), null, "a name that isn't text: no colours, no throw");
  assert.ok(colour("echo hi", "bash"), "an ordinary one still colours");
});
