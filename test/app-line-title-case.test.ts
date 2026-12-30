// The phone pages' own headings are in Title Case (sub tabs and headings "should be title case as
// well"), by the one rule in src/lib/title-case.ts. Read from the source, not from a page: a page's headings also hold
// data (an agent's name, a channel's section, a store, a day), and only the words typed here are this guard's business.
// The core's pages and every add-on's: any add-on file (outside its tests) that imports from server/app-line/pages/
// (doc.ts or kit.ts, the two ways a page is built). Checked: every string typed straight into section(...), doc(...)'s
// title, a sub-tab ({ label, path, on }) and a door ({ id, label, count, open }), through ?: and the right of ||/??.
// A template is judged whole, each ${…} read as a neutral capitalised word ("Not Used in ${n} Days" reads "Not Used in
// X Days", so a small word between two holes stays small and one at an edge is not let off). A heading ending in "?"
// asks the person something: it is a sentence and is not judged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { isTitleCase, titleCase } from "../src/lib/title-case.ts";

const ROOT = join(import.meta.dirname, "..");
const PAGES = join(ROOT, "server", "app-line", "pages");
// Typed on purpose and left as they are: each names a file, or reads the same as a sentence or a status elsewhere.
const KEEP = new Set([
  "Where we left off", // the project's own note file ("Where we left off.md" on the NAS), named as it is
  "Sign-offs", // a client portal word the portal and its emails share
  // Call Desk's call card: the phone's Build 27-30 read the assistant's name from "<name> summary" in exactly this
  // casing (bw-app ui/phoneparse.ts agentNameOf), and draw it in capitals anyway
  "${agentName} summary",
]);

type Words = { text: string; src: string };

/** A heading that asks the person something ("How full is it now?") is a sentence, not a title (coordinator, 12-12):
 *  it keeps sentence case and is not judged. */
const isQuestion = (text: string) => /\?\s*$/.test(text);

/** The typed words a heading argument can show: a string, both sides of ?:, the right of ||/??, a template whole with
 *  each ${…} as "X" (`src` is how it's typed, for KEEP). */
function words(node: ts.Expression, out: Words[]) {
  if (ts.isParenthesizedExpression(node)) return words(node.expression, out);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) { out.push({ text: node.text, src: node.text }); return; }
  if (ts.isConditionalExpression(node)) { words(node.whenTrue, out); words(node.whenFalse, out); return; }
  if (ts.isBinaryExpression(node) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) { words(node.right, out); return; }
  if (ts.isTemplateExpression(node)) {
    const text = node.head.text + node.templateSpans.map((s) => "X" + s.literal.text).join("");
    if (/\p{L}/u.test(text.replace(/\bX\b/g, ""))) out.push({ text, src: node.getText().slice(1, -1) });
  }
}

/** The files that build phone pages: the core's, and every add-on file outside its tests that imports from
 *  server/app-line/pages/ (doc.ts or kit.ts). */
function pageFiles(root: string): string[] {
  const pages = join(root, "server", "app-line", "pages");
  const addons = readdirSync(join(root, "addons"), { recursive: true, encoding: "utf8" }).filter((n) => n.endsWith(".ts") && !/(^|\/)test\//.test(n))
    .map((n) => join(root, "addons", n)).filter((f) => /from\s+["'][^"']*server\/app-line\/pages\/[^"']+["']/.test(readFileSync(f, "utf8")));
  return [...readdirSync(pages).filter((n) => n.endsWith(".ts")).map((n) => join(pages, n)), ...addons];
}

function headings(file: string, text = readFileSync(file, "utf8")): { at: string; text: string; src: string }[] {
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: { at: string; text: string; src: string }[] = [];
  const add = (node: ts.Node, expr: ts.Expression) => {
    const got: Words[] = [];
    words(expr, got);
    const line = src.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    for (const w of got) found.push({ at: `${relative(ROOT, file)}:${line}`, ...w });
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ["section", "doc"].includes(node.expression.text) && node.arguments[0]) add(node, node.arguments[0]);
    if (ts.isObjectLiteralExpression(node)) {
      const names = node.properties.map((p) => (p.name && ts.isIdentifier(p.name) ? p.name.text : ""));
      const label = node.properties.find((p) => p.name && ts.isIdentifier(p.name) && p.name.text === "label");
      // a sub-tab: { label, path, on }; a door: { id, label, count, open }
      const tab = names.includes("path") && names.includes("on"), door = names.includes("id") && names.includes("open") && names.includes("count");
      if (label && ts.isPropertyAssignment(label) && (tab || door)) add(label, label.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return found;
}

test("every heading, title and sub-tab a phone page types is in Title Case (data it shows is not checked)", () => {
  const all = pageFiles(ROOT).flatMap((file) => headings(file));
  assert.ok(all.length > 150, `only ${all.length} headings read: has the way pages are written changed?`);
  const wrong = all.filter(({ text, src }) => !isQuestion(text) && !isTitleCase(text) && !KEEP.has(src)).map(({ at, text, src }) => `${at}: "${src}" → "${titleCase(text)}"`);
  assert.deepEqual(wrong, []);
});

test("the reader finds what it should: a section, a page title, a tab, a door, both sides of a ?:, not data or rows", () => {
  const sample = `
    section("Coming up"); doc("Shopping day", []); section(q ? "Found" : "Newest first", 3); section(store || "Any store");
    const t = [{ label: "By model", path: "models", on: false }]; const d = { id: "portal", label: "Client portal", count: "2", open: x };
    section(\`Not used in \${n} days\`); section(agent.name); row("A row title"); stats({ label: "Open tasks", value: "2" });`;
  const got = headings(join(PAGES, "zz-sample.ts"), sample).map((h) => h.text);
  assert.deepEqual(got, ["Coming up", "Shopping day", "Found", "Newest first", "Any store", "By model", "Client portal", "Not used in X days"]);
  // a template is judged whole: a small word between two holes stays small, a word at an edge is not let off
  const t = (x: string) => headings(join(PAGES, "zz-sample.ts"), `section(\`${x}\`);`)[0];
  assert.equal(isTitleCase(t("Not Used in ${n} Days").text), true);
  assert.equal(isTitleCase(t("${name} summary").text), false);
  assert.equal(t("${name} summary").src, "${name} summary");
  assert.equal(t("${n}"), undefined, "a template of holes only has no typed words");
  // a question is a sentence: read, but not judged
  assert.equal(isQuestion(t("Named by the lookup: is that right?").text), true);
  assert.equal(isQuestion(t("${name}, what is it?").text), true);
  assert.equal(isQuestion(t("Coming up").text), false);
});

test("the guard finds every file that builds a phone page: the core's, and an add-on's through doc.ts or kit.ts", () => {
  const root = mkdtempSync(join(tmpdir(), "titlecase-pages-"));
  const put = (rel: string, text: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  try {
    put("server/app-line/pages/core.ts", `section("Coming up");`);
    put("addons/a/server/phone-page.ts", `import { section } from "../../../server/app-line/pages/kit.ts";`);
    put("addons/b/phone-page.ts", `import { doc } from "../../server/app-line/pages/doc.ts";`);
    put("addons/c/view.ts", `import { titleCase } from "../../src/lib/title-case.ts";`);
    put("addons/a/test/phone-page.test.ts", `import { section } from "../../../server/app-line/pages/kit.ts";`);
    assert.deepEqual(pageFiles(root).map((f) => relative(root, f)).sort(), ["addons/a/server/phone-page.ts", "addons/b/phone-page.ts", "server/app-line/pages/core.ts"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
