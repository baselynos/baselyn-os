import { test } from "node:test";
import assert from "node:assert/strict";
import { fileRefToken, insertFileRefs, removeFileRef } from "../src/lib/composer-refs.ts";

test("fileRefToken formats cleanly and strips newlines", () => {
  assert.equal(fileRefToken("IMG_1396.png"), "[IMG_1396.png]");
  assert.equal(fileRefToken("  my\nfile.pdf  "), "[my file.pdf]");
  assert.equal(fileRefToken("   "), "");
});

test("insertFileRefs drops image name right between words with clean spacing", () => {
  const src = "look like this or so";
  const at = "look like this".length;
  const res = insertFileRefs(src, { start: at, end: at }, ["IMG_1396.png"]);
  assert.equal(res.text, "look like this [IMG_1396.png] or so");
  assert.equal(res.cursor, "look like this [IMG_1396.png]".length);
});

test("insertFileRefs into empty box adds a trailing space so typing continues smoothly", () => {
  const res = insertFileRefs("", { start: 0, end: 0 }, ["photo.jpg"]);
  assert.equal(res.text, "[photo.jpg] ");
  assert.equal(res.cursor, "[photo.jpg] ".length);
});

test("insertFileRefs supports multiple files at once and replaces selected range", () => {
  const res = insertFileRefs("compare HERE please", { start: 8, end: 12 }, ["a.png", "b.png"]);
  assert.equal(res.text, "compare [a.png] [b.png] please");
  assert.equal(res.cursor, "compare [a.png] [b.png]".length);
});

test("insertFileRefs does not double spaces before punctuation or after opening brackets", () => {
  const r1 = insertFileRefs("see ().", { start: 5, end: 5 }, ["x.png"]);
  assert.equal(r1.text, "see ([x.png]).");
  const r2 = insertFileRefs("check it,", { start: 8, end: 8 }, ["y.png"]);
  assert.equal(r2.text, "check it [y.png],");
});

test("removeFileRef removes the matching token cleanly without double spaces or broken newlines", () => {
  assert.equal(removeFileRef("look at [IMG_1396.png] or so", "IMG_1396.png"), "look at or so");
  assert.equal(removeFileRef("[IMG_1396.png] hello", "IMG_1396.png"), "hello");
  assert.equal(removeFileRef("hello [IMG_1396.png]", "IMG_1396.png"), "hello");
  assert.equal(removeFileRef("line1\n[IMG_1396.png] line2", "IMG_1396.png"), "line1\nline2");
  assert.equal(removeFileRef("unchanged text", "missing.png"), "unchanged text");
});
