// The shared XML reader (src/office/xml.ts): a ">" inside a quoted attribute value is legal XML and doesn't end the tag.
import { test } from "node:test";
import assert from "node:assert/strict";
import { kid, parseXml, textOf } from "../src/office/xml.ts";

test("a > inside a quoted attribute value doesn't end the tag", () => {
  const x = parseXml(`<r><a v="x>y" w='1>0'/><b q="&gt;">t</b></r>`);
  assert.equal(kid(x, "a")?.attrs.v, "x>y");
  assert.equal(kid(x, "a")?.attrs.w, "1>0");
  assert.equal(kid(x, "b")?.attrs.q, ">");
  assert.equal(textOf(kid(x, "b")), "t");
});

test("line ends and attribute white space are read as XML reads them", () => {
  const x = parseXml(`<r a="1\t2\r\n3">x\r\ny</r>`);
  assert.equal(x.attrs.a, "1 2 3");
  assert.equal(textOf(x), "x\ny");
});
