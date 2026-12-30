// The check that a printed invoice or quote really carries its number, client and total (server/printed-text.ts). It has to
// find a name whose "fi" or "ff" came back from the PDF as a piece of its own, and it must never find something that isn't
// printed by adding two separate pieces of the page together.
import { test } from "node:test";
import assert from "node:assert/strict";
import { onPage } from "../server/printed-text.ts";

test("a name with fi, ff, fl, ffi or ffl is found however the PDF cut those letters out", () => {
  const page = "QUOTE BW-Q-2026-017 Bill to Law Of fi ces of Maria L. Brennan APC Pacific A ffi nity Sta ff ing Tru ffl e & To ff ee Fl owers con fi rming the ﬁrst visit Quoted total $1,480.00";
  for (const want of ["Law Offices of Maria L. Brennan APC", "Pacific Affinity Staffing", "Truffle & Toffee Flowers", "confirming the first visit", "BW-Q-2026-017", "$1,480.00", "quoted total"]) {
    assert.equal(onPage(page, want), true, want);
  }
  assert.equal(onPage("Law O ffi ces", "Law Offices"), true, "the three letters as one piece");
  assert.equal(onPage("Law Of f ices", "Law Offices"), true, "or as single letters");
  assert.equal(onPage("line one\n  line   two", "One Line Two"), true, "a line break or a run of spaces is one space");
});

test("two separate pieces of the page never add up to something that isn't printed", () => {
  assert.equal(onPage("Rate $12 5.50 each", "$125.50"), false, "a total");
  assert.equal(onPage("Plan A\nB side", "AB"), false, "a client's name");
  assert.equal(onPage("BW-INV-2026-00 7 pages", "BW-INV-2026-007"), false, "a number");
  assert.equal(onPage("Harbor Law Group", "Harbor Law Offices"), false);
  assert.equal(onPage("Sta ff ord", "Staffing"), false, "the letters themselves still have to be there");
  assert.equal(onPage("anything", ""), false);
  assert.equal(onPage("price is $1.480x00", "$1,480.00"), false, "a dot or a dollar sign is itself, not any character");
});
