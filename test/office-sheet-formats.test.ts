// Number formats and General against what Excel for Mac showed: 82 format codes × 16 values (written by the OS, opened
// in Excel, each cell's displayed text read back), plus Excel's own calendar before March 1900, signs in conditional
// formats, and numbers turned into text by formulas. The data is test/fixtures/office/sheet/excel-number-formats.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatValue } from "../src/office/sheet/format.ts";
import { evaluate } from "../src/office/sheet/engine.ts";
import { newBook } from "../src/office/sheet/model.ts";

const data = JSON.parse(readFileSync(new URL("./fixtures/office/sheet/excel-number-formats.json", import.meta.url), "utf8")) as {
  values: (number | string)[]; formats: string[]; shown: string[][]; cases: { v?: number; f?: string; nf?: string; shown: string }[];
};
/** Ours as Excel's cell would show it: a "*" fill repeated to the cell's width, too wide = hashes either way. */
function same(v: number | string, nf: string | undefined, want: string): boolean {
  const f = formatValue(v, nf);
  if (/^#+$/.test(want)) return /^#+$/.test(f.text);
  if (!f.fill) return f.text === want;
  const a = f.text.slice(0, f.fill.at), b = f.text.slice(f.fill.at);
  return want.startsWith(a) && want.endsWith(b) && [...want.slice(a.length, want.length - b.length)].every((c) => c === f.fill!.ch);
}

test("1,312 values in 82 number formats show as Excel showed them", () => {
  const bad: string[] = [];
  data.formats.forEach((nf, i) => data.values.forEach((v, j) => { if (!same(v, nf, data.shown[i][j])) bad.push(`${nf} ${JSON.stringify(v)}: Excel ${JSON.stringify(data.shown[i][j])}, here ${JSON.stringify(formatValue(v, nf).text)}`); }));
  assert.deepEqual(bad, []);
});

test("General, Excel's early calendar, conditional signs, elapsed times and fractions as Excel showed them", () => {
  const bad: string[] = [];
  for (const c of data.cases) {
    if (c.f !== undefined) { const got = String(evaluate(newBook(), 0, c.f)); if (got !== c.shown) bad.push(`=${c.f}: Excel ${JSON.stringify(c.shown)}, here ${JSON.stringify(got)}`); }
    else if (!same(c.v!, c.nf, c.shown)) bad.push(`${c.v} ${c.nf ?? "General"}: Excel ${JSON.stringify(c.shown)}, here ${JSON.stringify(formatValue(c.v!, c.nf).text)}`);
  }
  assert.deepEqual(bad, []);
  assert.equal(data.cases.length, 76);
});

test("an accounting format's fill: the $ at the left, the number at the right", () => {
  const f = formatValue(1234.5, '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)');
  assert.deepEqual([f.text, f.fill], [" $1,234.50 ", { at: 2, ch: " " }]);
  assert.deepEqual(formatValue(0, '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)').text, " -   ");
});
