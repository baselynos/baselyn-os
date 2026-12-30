import assert from "node:assert/strict";
import { test } from "node:test";
import { readingPieces, localVoice } from "../src/preview/read-text.ts";

test("long documents and non-Latin text are split without losing words or bisecting a surrogate pair", () => {
  const raw = "A sentence. Here is the paragraph. ".repeat(70) + "😀".repeat(300);
  const pieces = [...readingPieces(raw)];
  assert.ok(pieces.length > 7);
  assert.equal(pieces.join("").replace(/\s/g, ""), raw.replace(/\s/g, ""));
  assert.ok(pieces.every((x) => x.length <= 220 && !/[\uD800-\uDFFF]/u.test(x)));
  assert.deepEqual([...readingPieces(" \n\t")], []);
});

test("only on-device voices can be selected; matching locale is preferred", () => {
  const make = (lang: string, localService: boolean, def = false) => ({ lang, localService, default: def });
  const remote = make("en-US", false, true), british = make("en-GB", true), us = make("en-US", true);
  assert.equal(localVoice([remote], "en-US"), undefined);
  assert.equal(localVoice([remote, british, us], "en-US"), us);
  assert.equal(localVoice([remote, british], "en-US"), british);
});
