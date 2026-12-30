// Round 20, class B: no catch in the PDF worker's code swallows a control-flow error (src/office/pdf/signals.ts). The
// one there is, "main-thread" (pdf.js can't start inside the PDF worker in this browser), must reach runOps, which does
// the whole operation again on the page's thread. Find fields on a scanned page used to catch it and find nothing.
// Then every catch in the code the worker loads that can see an awaited failure is read from the source: each hands a
// signal on (passOn, or throws what it caught).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument } from "@cantoo/pdf-lib";
import { findIn } from "../src/office/pdf/findfields.ts";
import type { Reader } from "../src/office/pdf/pdfread.ts";
import { isSignal, passOn } from "../src/office/pdf/signals.ts";
import { FLAT_FORMS, scanned } from "./office-pdf-flatforms.ts";

const signal = () => Object.assign(new Error("This browser can't start pdf.js inside the PDF worker."), { code: "main-thread" });

test("R20-8 a scanned form where pdf.js can't start in the worker: Find fields hands the signal on (runOps then runs it on the page's thread), never 'nothing found'", async () => {
  const src = await scanned(await FLAT_FORMS.find((f) => f.name === "table")!.build()), doc = await PDFDocument.load(src);
  const cantOpen: Reader = { open: async () => { throw signal(); } };
  await assert.rejects(findIn(doc, { bytes: src, reader: cantOpen }), (e: unknown) => isSignal(e), "opening");
  const cantDraw: Reader = { open: async () => ({ count: 1, text: async () => [], render: async () => { throw signal(); }, close: async () => {} }) as never };
  await assert.rejects(findIn(doc, { bytes: src, reader: cantDraw }), (e: unknown) => isSignal(e), "drawing");
  // any other failure to draw it is still "nothing found on it"
  const broken: Reader = { open: async () => { throw new Error("no canvas here"); } };
  assert.deepEqual(await findIn(doc, { bytes: src, reader: broken }), []);
  assert.throws(() => passOn(signal()), (e: unknown) => isSignal(e)); passOn(new Error("other")); passOn(null);
});

/** The modules the PDF worker loads (worker.ts, and what run.ts runs on the page's thread instead), by their imports. */
function workerModules(): string[] {
  const dir = join(import.meta.dirname, "../src/office/pdf"), seen = new Set<string>(), todo = ["worker.ts", "ops.ts", "combine.ts", "redact.ts", "textedit.ts", "optimise.ts"];
  while (todo.length) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const s = readFileSync(join(dir, f), "utf8");
    for (const m of s.matchAll(/(?:from|import\()\s*"\.\/([\w.-]+\.tsx?)"/g)) if (!/^import type/m.test(s.slice(s.lastIndexOf("\n", m.index) + 1, m.index))) todo.push(m[1]);
  }
  return [...seen].sort();
}
/** A block's end: the brace that closes the one at `open` (strings, templates, comments and regular expressions in
 *  this code don't hold unbalanced braces, which the test below would show as a catch it can't find). */
function closing(s: string, open: number): number {
  let d = 0;
  for (let i = open; i < s.length; i++) { if (s[i] === "{") d++; else if (s[i] === "}" && --d === 0) return i; }
  return s.length;
}

test("R20 class B: every catch in the PDF worker's code that sees an awaited failure hands a signal on", () => {
  const dir = join(import.meta.dirname, "../src/office/pdf"), bad: string[] = [], mods = workerModules();
  assert.ok(mods.includes("findfields.ts") && mods.includes("images.ts") && mods.includes("pdfread.ts"), mods.join(", "));
  // handed on: passOn(e), throw e, or (the worker's last catch) posted to runOps with its code
  const hands = (v: string) => new RegExp(`passOn\\(${v}\\)|throw ${v}\\b|code: ${v}\\?\\.code`);
  let seen = 0;
  for (const f of mods) {
    const s = readFileSync(join(dir, f), "utf8"), line = (i: number) => `${f}:${s.slice(0, i).split("\n").length}`;
    for (const m of s.matchAll(/\btry\s*\{/g)) {
      const end = closing(s, m.index + m[0].length - 1), body = s.slice(m.index, end);
      const c = s.slice(end + 1).match(/^\s*catch\s*(?:\(\s*(\w+)[^)]*\))?\s*\{/);
      if (!c || !/\bawait\b|\.then\(/.test(body)) continue;
      seen++;
      const at = end + 1 + c.index! + c[0].length - 1, handler = s.slice(at, closing(s, at));
      if (!c[1] || !hands(c[1]).test(handler)) bad.push(`${line(m.index)} catch ${c[1] ? `(${c[1]})` : "{"} ${handler.slice(1, 90).trim()}`);
    }
    for (const m of s.matchAll(/\.catch\(\s*(?:\(\s*(\w+)[^)]*\)|(\w+))\s*=>\s*/g)) {
      seen++;
      const v = m[1] ?? m[2], at = m.index + m[0].length, handler = s[at] === "{" ? s.slice(at, closing(s, at)) : s.slice(at, s.indexOf(")", at));
      if (!hands(v).test(handler)) bad.push(`${line(m.index)} .catch(${v} => ${handler.slice(0, 60)})`);
    }
  }
  assert.ok(seen >= 8, `the catches were read (${seen})`);
  assert.deepEqual(bad, [], "each of these can swallow a signal");
});
