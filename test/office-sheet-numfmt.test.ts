// More formats (Excel's Format Cells list): every code offered, on its sample, shows here as Excel for Mac showed it
// (its "string value" of each cell, read through AppleScript, kept in excel-more-formats.json; the accounting codes'
// fill depends on the column's width, so they're checked by their parts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MORE_FORMATS, formatText } from "../src/office/sheet/format.ts";

test("every format offered shows its sample as Excel does", () => {
  const excel: (string | null)[] = JSON.parse(readFileSync(new URL("./fixtures/office/sheet/excel-more-formats.json", import.meta.url), "utf8"));
  const ours = MORE_FORMATS.flatMap((g) => g.codes.map((c) => formatText(g.sample, c)));
  assert.equal(ours.length, excel.length);
  ours.forEach((t, i) => { if (excel[i] !== null) assert.equal(t, excel[i], `code ${MORE_FORMATS.flatMap((g) => g.codes)[i]}`); });
  assert.match(formatText(-1234.567, MORE_FORMATS[2].codes[0]), /^ \$.*\(1,234\.57\)$/);
});
