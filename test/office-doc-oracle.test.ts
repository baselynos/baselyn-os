// The accept / reject oracle: the OS's Accept all, Reject all and one-reviewer-after-another against what Microsoft
// Word itself made of the same files (test/office-doc-oracle.ts makes them; scripts/office-revisions-oracle.mjs has
// Word decide them and records its answers in test/fixtures/office/doc/revisions/word.json). Compared story by story:
// the text, a header, a footer, each note, a text box, a content control in a note; each paragraph's words, its bold /
// italic / underline / hidden runs, its numbering, its alignment, its mark's formatting, a cell continuing a merge, each
// table's shape, and the revisions left (Word itself leaves one: a row a join put words into).
// The recorded answers make this run anywhere; with Word on this Mac, BWOS_WORD_ORACLE=1 asks Word again live.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cases, differences, digest, fileHash, osRun, zipOf, type Digest } from "./office-doc-oracle.ts";

const recorded = JSON.parse(readFileSync(new URL("./fixtures/office/doc/revisions/word.json", import.meta.url), "utf8")) as { cases: Record<string, Record<string, Digest> & { hash: string }> };

// Where Word does something the OS deliberately doesn't copy, each difference named word for word (any other one still
// fails): accepting a deleted cell in a table inside a content control inside a note, Word moves that table's first row
// out of the content control into a table of its own; the OS leaves the table whole.
const QUIRKS: Record<string, string[]> = {
  "cells / accept": ['footnote:2: tables ["0:2|0:1,1:1"], Word ["0:1","0:1,1:1"]'],
};
async function compare(answers: Record<string, Record<string, Digest> & { hash?: string }>) {
  const rows: string[] = [], bad: string[] = [];
  for (const c of cases()) {
    const word = answers[c.name];
    assert.ok(word, `Word has no answer for ${c.name}: run scripts/office-revisions-oracle.mjs --only ${c.name} --write`);
    if (word.hash !== undefined) assert.equal(word.hash, fileHash(c.files), `${c.name}: the file changed since Word answered; run scripts/office-revisions-oracle.mjs --only ${c.name} --write`);
    for (const [op, ops] of Object.entries(c.ops)) {
      const diff = differences(digest(await osRun(zipOf(c.files), ops)), word[op]).filter((d) => !(QUIRKS[`${c.name} / ${op}`] ?? []).includes(d));
      rows.push(`${diff.length ? "DIFFERS" : "matches"}  ${c.name.padEnd(15)} ${op.padEnd(20)} ${Object.keys(word[op]).length} stories`);
      if (diff.length) bad.push(`${c.name} / ${op}:\n  ${diff.join("\n  ")}`);
    }
  }
  return { rows, bad };
}

test("Accept all, Reject all and one reviewer after another give what Word gives, in every story", async (t) => {
  const { rows, bad } = await compare(recorded.cases);
  t.diagnostic(`${rows.length - bad.length} of ${rows.length} match Word\n${rows.join("\n")}`);
  assert.deepEqual(bad, [], bad.join("\n"));
  assert.ok(rows.length >= 30);
});

const WORD = "/Applications/Microsoft Word.app";
test("…and Word, asked again now, still says the same", { skip: !existsSync(WORD) ? "Microsoft Word isn't on this machine" : process.env.BWOS_WORD_ORACLE !== "1" ? "set BWOS_WORD_ORACLE=1 to have Word decide every file again (a few minutes; Word must have no documents open)" : false }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-oracle-")), answers = join(dir, "word.json");
  try {
    const code = await new Promise<number>((res) => execFile("node", [new URL("../scripts/office-revisions-oracle.mjs", import.meta.url).pathname, "--answers", answers, "--out", join(dir, "copies")], { timeout: 20 * 60_000 }, (err) => res(err ? Number((err as { code?: number }).code ?? 1) : 0)));
    if (code === 3) { t.skip("Word is busy (documents open, or a dialog): not touched"); return; }
    assert.equal(code, 0, "Word decided every file");
    const fresh = JSON.parse(readFileSync(answers, "utf8")).cases;
    const { rows, bad } = await compare(fresh);
    t.diagnostic(rows.join("\n"));
    assert.deepEqual(bad, []);
    for (const [name, c] of Object.entries(fresh) as [string, Record<string, unknown>][]) for (const op of Object.keys(c).filter((k) => k !== "hash" && k !== "what")) assert.deepEqual(c[op], recorded.cases[name][op], `${name} / ${op}: Word's answer changed since it was recorded`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
