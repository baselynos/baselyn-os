// Studio → Images: @1, @2… in the prompt name the references in the order they're attached (src/lib/mentions.ts).
// The composer and the server read them with the same code; taking a reference off renumbers the ones after it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dropMention, mentionAt, mentioned, putMention } from "../src/lib/mentions.ts";

test("a mention is @ and one digit on its own: not in a word, an email or a longer number", () => {
  assert.deepEqual(mentioned("the logo from @2 on the shirt in @1, again @1"), [1, 2]);
  assert.deepEqual(mentioned("(@3) and \"@4\""), [3, 4]);
  assert.deepEqual(mentioned("bruce@1.com, @23, @0, @x, @1x, @1@2"), []);
  assert.deepEqual(mentioned("no references here"), []);
});

test("taking reference k off: its @k goes with one space, and the ones after it move down", () => {
  assert.equal(dropMention("the logo from @2 on the shirt in @1, keep @3", 1), "the logo from @1 on the shirt in, keep @2");
  assert.equal(dropMention("@1 is red, @2 is blue", 1), "is red, @1 is blue");
  assert.equal(dropMention("@1 is red, @2 is blue", 2), "@1 is red, is blue");
  assert.equal(dropMention("mix @1 and @3", 2), "mix @1 and @2");
  assert.equal(dropMention("bruce@2.com stays", 1), "bruce@2.com stays");
  assert.equal(dropMention("nothing to do", 1), "nothing to do");
});

test("the @… under the caret: where its @ is and what's typed after it", () => {
  assert.deepEqual(mentionAt("put @lo", 7), { start: 4, query: "lo" });
  assert.deepEqual(mentionAt("@", 1), { start: 0, query: "" });
  assert.deepEqual(mentionAt("put (@", 6), { start: 5, query: "" });
  assert.deepEqual(mentionAt("put @logo here", 9), { start: 4, query: "logo" }, "the caret right after the word");
  assert.equal(mentionAt("put @logo here", 14), null, "past a space: not in it any more");
  assert.equal(mentionAt("bruce@works", 11), null, "inside a word is an email, not a mention");
});

test("putting @n in: a space after it unless one's there, and before it after a word", () => {
  assert.deepEqual(putMention("put @lo here", 4, 7, 2), { text: "put @2 here", caret: 6 });
  assert.deepEqual(putMention("put @", 4, 5, 1), { text: "put @1 ", caret: 7 });
  assert.deepEqual(putMention("the logo", 8, 8, 3), { text: "the logo @3 ", caret: 12 });
  assert.deepEqual(putMention("(@", 1, 2, 1), { text: "(@1 ", caret: 4 });
});
