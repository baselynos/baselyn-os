// Area, feature and view names are in Title Case, by the one rule in
// src/lib/title-case.ts. What this guard reads, and only this: every switch in the registry (the core's and every
// add-on's on this branch), every place and Finance/School tab an add-on adds, the five sub-tab lists named in SUB_TABS
// below, and the words typed into any element with role="tab" in src/ and addons/ (its text, and a string, ?: or
// template it shows). A tab whose label comes from a list kept elsewhere (`{t.label}`) is checked only where that
// list is one of SUB_TABS; headings and titles in views are not read here. A label ending in "?" asks the person
// something: it is a sentence and is never judged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isTitleCase, titleCase } from "../src/lib/title-case.ts";
import { FEATURE_REGISTRY } from "../src/lib/instance-defs.ts";
import { ADDON_CLIENTS } from "../addons/client.ts";
import type { AddonClient } from "../src/lib/addon.ts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A label that asks the person something ends in "?": a sentence, not a title, so it is never judged (12-12). */
const isQuestion = (w: string) => /\?\s*$/.test(w);

test("the rule: a capital for each word, small joining words low inside, a word with a capital left alone", () => {
  const cases: [string, string][] = [
    ["ai usage", "Ai Usage"], // no way to know "AI" from "ai": the source writes it as it should read
    ["AI usage", "AI Usage"],
    ["notes and reminders", "Notes and Reminders"],
    ["and the rest", "And the Rest"], // first and last always get one
    ["what it's for", "What It's For"],
    ["GitHub repo invites", "GitHub Repo Invites"],
    ["YouTube downloads", "YouTube Downloads"],
    ["fridge clean-out", "Fridge Clean-Out"],
    ["bids/quotes", "Bids/Quotes"],
    ["Desktop Browser for Agents", "Desktop Browser for Agents"],
    ["iPod list", "iPod List"],
    ["3 day view", "3 Day View"],
    ["two  spaces\tkept", "Two  Spaces\tKept"],
    ["“quoted” name", "“Quoted” Name"],
    ["Crew → AI usage", "Crew → AI Usage"],
    ["a vs b", "A vs B"],
  ];
  for (const [given, want] of cases) assert.equal(titleCase(given), want, given);
  assert.equal(titleCase(""), "");
  assert.equal(titleCase(undefined), undefined);
  assert.equal(titleCase(7 as unknown as string), 7);
  assert.equal(isTitleCase("AI Usage"), true);
  assert.equal(isTitleCase("AI usage"), false);
});

test("every feature switch's name is in Title Case (the core's and every add-on's on this branch)", () => {
  const wrong = FEATURE_REGISTRY.filter((f) => !isTitleCase(f.label)).map((f) => `${f.id}: "${f.label}" → "${titleCase(f.label)}"`);
  assert.deepEqual(wrong, []);
});

test("every place an add-on puts in the sidebar is named in Title Case", () => {
  const clients: readonly AddonClient[] = ADDON_CLIENTS;
  const wrong = clients.flatMap((c) => (c.views ?? []).filter((v) => !isTitleCase(v.label)).map((v) => `${c.id}/${v.id}: "${v.label}" → "${titleCase(v.label)}"`));
  assert.deepEqual(wrong, []);
});

test("every tab an add-on adds inside an area (Finance, School, Family) is named in Title Case, and so is the heading it sits under", () => {
  const clients: readonly AddonClient[] = ADDON_CLIENTS;
  const wrong = clients.flatMap((c) => [
    ...(c.financeTabs ?? []).map((t) => [`${c.id}/finance/${t.id}`, t.label] as const),
    ...(c.schoolTabs ?? []).flatMap((t) => [[`${c.id}/school/${t.id}`, t.label] as const, ...(t.section ? [[`${c.id}/school/${t.id} section`, t.section] as const] : [])]),
    ...(c.familyTabs ?? []).map((t) => [`${c.id}/family/${t.id}`, t.label] as const),
  ]).filter(([, label]) => !isQuestion(label) && !isTitleCase(label)).map(([where, label]) => `${where}: "${label}" → "${titleCase(label)}"`);
  assert.deepEqual(wrong, []);
});

// The core's own sub-tab lists live in its views (.tsx the test can't import), so they are read as text: each list
// below, from its `const` to the `];` that closes it, and every `label: "…"` in it. A tab added to one in sentence case,
// or a list renamed or moved so this can't find it, fails here.
const SUB_TABS: [file: string, list: string][] = [
  ["src/views/jot.tsx", "MODES"],
  ["src/views/studio-tools.tsx", "TOOLS"],
  ["src/views/settings.tsx", "PAGES"],
  ["src/views/school/nav.ts", "LISTS"],
];
// Not a tab list: a Seg's choices are what a person picks, sentence case like a button's words (12-14: "Make one").
const SEG_CHOICES: [file: string, list: string][] = [["src/office/pdf/sign.tsx", "CERT_SOURCES"]];
// Left as they are on purpose: the OS points people at these two by name in dozens of sentences and server messages
// ("Sign in again in Settings → Sign-ins"), so they change together or not at all.
const KEEP = new Set(["Sign-ins", "Add-ons & Skins"]);

test("a Seg's choices read as sentence case: Make one, not Make One", () => {
  for (const [file, list] of SEG_CHOICES) {
    const src = readFileSync(join(REPO, file), "utf8");
    const at = src.search(new RegExp(`\\bconst ${list}\\b`));
    assert.ok(at >= 0, `${file}: no const ${list}`);
    const labels = [...src.slice(at, src.indexOf("];", at)).matchAll(/\blabel: "([^"]+)"/g)].map((m) => m[1]);
    assert.ok(labels.includes("Make one"), `${file} ${list}: ${labels.join(", ")}`);
    for (const label of labels) assert.doesNotMatch(label, /^\S+ [A-Z][a-z]/, `${file} ${list}: "${label}" is a choice, in sentence case`);
  }
});

test("every sub-tab list in the core's areas is named in Title Case", () => {
  const wrong: string[] = [];
  for (const [file, list] of SUB_TABS) {
    const src = readFileSync(join(REPO, file), "utf8");
    const at = src.search(new RegExp(`\\bconst ${list}\\b`));
    assert.ok(at >= 0, `${file}: no const ${list}`);
    const body = src.slice(at, src.indexOf("];", at));
    const labels = [...body.matchAll(/\blabel: "([^"]+)"/g)].map((m) => m[1]);
    assert.ok(labels.length > 1, `${file} ${list}: no labels read`);
    for (const label of labels) if (!isQuestion(label) && !isTitleCase(label) && !KEEP.has(label)) wrong.push(`${file} ${list}: "${label}" → "${titleCase(label)}"`);
  }
  assert.deepEqual(wrong, []);
});

/** The words a JSX child can show: its text, a string, both ends of a ?:, the right of ||/??/&&, a template whole with
 *  each ${…} as "X". A value it compares (`tab === "aicheck"`) is never one of them. */
function shownBy(e: ts.Expression): string[] {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
  if (ts.isTemplateExpression(e)) return [e.head.text + e.templateSpans.map((sp) => "X" + sp.literal.text).join("")];
  if (ts.isParenthesizedExpression(e)) return shownBy(e.expression);
  if (ts.isConditionalExpression(e)) return [...shownBy(e.whenTrue), ...shownBy(e.whenFalse)];
  if (ts.isBinaryExpression(e) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(e.operatorToken.kind)) return shownBy(e.right);
  return [];
}

/** The words each `label` shows in a list of tab items (`[{ id, label: "Helper" }, { id, label: <><Icon /> Comments <b>{n}</b></> }]`). */
function itemLabels(e: ts.Node, out: string[]) {
  const words = (n: ts.Node): string[] => {
    if (ts.isJsxText(n)) return [n.text.replace(/\s+/g, " ").trim()];
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) return n.children.flatMap((c) => ts.isJsxText(c) ? words(c) : []);
    return ts.isExpression(n) ? shownBy(n) : [];
  };
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAssignment(n) && n.name.getText() === "label") out.push(...words(n.initializer).map((w) => w.trim()).filter((w) => /\p{L}/u.test(w.replace(/\bX\b/g, ""))));
    ts.forEachChild(n, visit);
  };
  visit(e);
}

/** Every tab's typed words in one .tsx source: a role="tab" element, and the shared Tabs' items. */
function tabWords(file: string, text = readFileSync(file, "utf8")): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && node.openingElement.attributes.properties.some((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === "role" && !!a.initializer && ts.isStringLiteral(a.initializer) && a.initializer.text === "tab")) {
      for (const c of node.children) {
        const got = ts.isJsxText(c) ? [c.text.replace(/\s+/g, " ").trim()] : ts.isJsxExpression(c) && c.expression ? shownBy(c.expression) : [];
        out.push(...got.filter((w) => /\p{L}/u.test(w.replace(/\bX\b/g, ""))));
      }
    }
    // the shared Tabs (and the Office PanelHead that holds them): each `label` in its `items`, as typed or as the words of its JSX
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === "items" && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression) {
      const tag = ts.isJsxOpeningLikeElement(node.parent.parent) ? node.parent.parent.tagName.getText(sf) : "";
      if (tag === "Tabs") itemLabels(node.initializer.expression, out);
    }
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === "tabs" && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression && ts.isObjectLiteralExpression(node.initializer.expression)) {
      const items = node.initializer.expression.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === "items");
      if (items && ts.isPropertyAssignment(items)) itemLabels(items.initializer, out);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

test("every tab (role=\"tab\") typed in a view is named in Title Case", () => {
  const files = ["src", "addons"].flatMap((d) => readdirSync(join(REPO, d), { recursive: true, encoding: "utf8" })
    .filter((n) => n.endsWith(".tsx") && !/(^|\/)test\//.test(n)).map((n) => join(REPO, d, n)));
  const read = files.flatMap((f) => tabWords(f).map((w) => [f.slice(REPO.length + 1), w] as const));
  assert.ok(read.length >= 10, `only ${read.length} tab labels read: has the way tabs are written changed?`);
  const wrong = read.filter(([, w]) => !isQuestion(w) && !isTitleCase(w) && !KEEP.has(w)).map(([f, w]) => `${f}: "${w}" → "${titleCase(w)}"`);
  assert.deepEqual(wrong, []);
});

test("the tab reader reads what a tab shows, not what it compares (self-check)", () => {
  const got = tabWords("zz.tsx", `const A = () => <div>
    <button role="tab" aria-selected={tab === "aicheck"} onClick={() => set("aicheck")}><Icon /> {wide ? "AI check" : "AI"}</button>
    <button role="tab">Helper <span className="count">{n}</span></button>
    <button role="tab">{\`Not used in \${n} days\`}</button>
    <button className="seg">Not a tab</button>
  </div>;`);
  assert.deepEqual(got, ["AI check", "AI", "Helper", "Not used in X days"]);
  const shared = tabWords("zz.tsx", `const B = () => <Tabs value={t} onChange={set} items={[{ id: "a", label: "Helper" }, { id: "b", label: <><Icon /> Comments <b>{n}</b></> }]} />;`);
  assert.deepEqual(shared, ["Helper", "Comments"], "the shared Tabs' item labels are read too");
  assert.equal(isQuestion("Where do I…?"), true, "a question is a sentence");
  assert.equal(isQuestion("Helper"), false);
});
