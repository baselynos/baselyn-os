// Every screen and add-on is built from the same parts. The parts are in src/components (ui.tsx, Dialog.tsx, MediaViewer.tsx)
// and the shared classes and tokens in src/styles.css; AGENTS.md "UI rules" and addons/README.md say which to use.
//
// This reads the source as text (TypeScript's parser for .ts/.tsx, a small reader for .css) and counts, per file, the
// patterns that mean a screen drew its own part instead (RULES below; each says which shared part to use instead). Today's code has
// plenty of them, so it's a ratchet: test/ui-guard.baseline.json holds each file's count, and a count may only go down.
// A file over its count fails (with every hit's line); a file under it fails too, until its number is lowered, so what
// was fixed stays fixed. A file not in the baseline (a new screen, a new add-on) must be clean.
//   UI_GUARD_UPDATE=1 node --test test/ui-guard.test.ts   lowers the numbers to today's counts (never raises one).
//   UI_GUARD_LIST=<rule> node --test test/ui-guard.test.ts  prints every place a rule finds (a work list).
// An add-on's own files are counted the same way when the branch has them (addons/<id>/, not its test/ folder). Its
// numbers live in its own folder, addons/<id>/ui-guard.baseline.json, so main's files never change for an add-on; a
// branch that brings in add-ons written before this guard records theirs once with
//   UI_GUARD_SEED=addons/<id> node --test test/ui-guard.test.ts   (only when that add-on has no baseline yet)
// A passing guard proves the patterns it reads, nothing more: a part drawn some way it doesn't know is a reviewer's to
// catch. The Atlas layout's files (FILE_SKIP) belong to its own branch and aren't read.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const REPO = resolve(import.meta.dirname, "..");
const BASELINE = join(REPO, "test/ui-guard.baseline.json");

/** The shared parts themselves: they are what the rules point to. */
const SHARED = new Set(["src/components/ui.tsx", "src/components/Dialog.tsx", "src/components/MediaViewer.tsx", "src/components/ContextMenu.tsx",
  "src/components/context-menu.css", "src/components/place.ts", "src/components/SideSection.tsx", "src/components/Help.tsx",
  "src/components/help.css", "src/views/settings-row.tsx", "src/styles.css"]);
/** Not read at all, with why. */
const FILE_SKIP: Record<string, string> = {
  "src/views/calendar.tsx": "the Atlas layout (its own branch's to change)",
  "src/views/calendar-agenda.tsx": "the Atlas layout",
  "src/views/calendar.css": "the Atlas layout",
  "src/shell/CalendarNavIcon.tsx": "the Atlas layout",
};
/** A rule that doesn't apply to a file, with why. */
const RULE_SKIP: Record<string, { rules: string[]; why: string }> = {
  "src/office/doc/doc.css": { rules: ["css-hard-colour", "css-hard-radius"], why: "a document's own content (ink, highlights, page) is the document's, not the OS's" },
  "src/office/sheet/sheet.css": { rules: ["css-hard-colour", "css-hard-radius"], why: "a spreadsheet's cells, notes and fills are the document's" },
  "src/office/deck/deck.css": { rules: ["css-hard-colour", "css-hard-radius"], why: "a slide's own content is the document's" },
  "src/views/content/social.css": { rules: ["css-hard-colour", "css-hard-radius"], why: "the Instagram preview inside a phone frame copies Instagram on purpose" },
  "src/views/project-sites.css": { rules: ["css-hard-radius"], why: "device frames (a phone's rounded glass) in the site preview" },
};

type Rule = { id: string; what: string; use: string };
const RULES: Rule[] = [
  { id: "browser-box", what: "the browser's own confirm(), prompt() or alert()",
    use: "useConfirm() / usePrompt() from src/components/Dialog.tsx (the OS's dialog: its words on the buttons, Escape, a sheet on a phone); a message is toast()" },
  { id: "page-title-by-hand", what: "a page title written by hand (<h1>, or class page-title)",
    use: "<PageHead title=… kicker=… sub=… actions=…> for a scrolling page, <ToolHead title=…> for a full-height tool (src/components/ui.tsx)" },
  { id: "heading-by-hand", what: "a section heading written by hand (<h2>/<h3>)",
    use: "<Sec label=…> for a section (ui.tsx), .panel-head inside a card, Dialog's title for a dialog" },
  { id: "title-size-inline", what: "a title's size set inline (style fontSize on a heading or .display)",
    use: "PageHead / ToolHead: title sizes are the --title-size and --tool-title-size tokens (smaller on a phone by themselves)" },
  { id: "control-look-inline", what: "a button's or field's size, padding, colour or corners set inline",
    use: "<Button kind size> / <IconButton> (ui.tsx) and the .input/.select/.textarea classes; sizes and colours are tokens. Layout (margin, flex, width) can stay" },
  { id: "icon-btn-unnamed", what: "an icon button with no aria-label",
    use: "<IconButton label=\"What it does\" icon={…}> (ui.tsx): the label is its name for a screen reader and its tooltip" },
  { id: "dialog-by-hand", what: "a dialog drawn by hand (<dialog>, or a .modal-scrim)",
    use: "<Dialog title onClose footer> / <Drawer> / useConfirm() / usePrompt() from src/components/Dialog.tsx; pictures and video: <MediaViewer> (src/components/MediaViewer.tsx)" },
  { id: "css-control-look", what: "view CSS that re-sizes or re-colours a shared control (.btn, .icon-btn, .seg, .ptabs, .switch, .chip, .input, .select, .textarea, .link-btn)",
    use: "the control's own sizes and kinds: .btn.sm / .btn.lg, primary / ghost / danger (<Button kind size>), <IconButton tone=\"danger\" size=\"lg\">, <Chip tone=\"ok\"> (.chip.ok / .alert / .signal / .quiet), <Field error=…> for a field that's wrong (.input[aria-invalid]); phone 44px and iPad 36px floors (a switch's hit area too) are already in src/styles.css. Layout (flex, margin, width, order) is fine" },
  { id: "css-own-control", what: "a new button, tab, switch, dialog or menu class drawn in view CSS (…-btn, -button, -tabs, -seg, -switch, -toggle, -chip, -modal, -dialog, -sheet, -scrim, -menu)",
    use: "the shared part: Button / IconButton (.btn, .icon-btn), Seg / Tabs (.seg, .ptabs), Switch (.switch), .chip, Dialog / Drawer, openMenuAt() (src/components/ContextMenu.tsx)" },
  { id: "css-hard-colour", what: "a fixed colour (#hex, rgb(), a colour name) in view CSS",
    use: "the colour tokens (var(--bg-1…4), --text…--text-4, --line, --line-2, --signal, --signal-text, --alert, --alert-text, --ok, --scrim; docs/SKINS.md) so a skin and the light theme reach it; a page that stays white is --paper / --paper-ink, light words on a dark scrim --on-scrim, ink on a strong data colour --on-data" },
  { id: "css-hard-radius", what: "a fixed corner radius in view CSS",
    use: "var(--radius-sm / -md / -lg / -pill) (0 in the stock look, a skin rounds them); 50% for a real circle" },
  { id: "phone-breakpoint", what: "a phone breakpoint other than 700",
    use: "@media (max-width: 700px) in CSS, usePhone() / PHONE_QUERY from src/lib/viewport.ts in code; for a layout that depends on its own room, a container query" },
  // (core-2, 2026-12-14: the parts the screen lanes asked for)
  { id: "menu-by-hand", what: "a menu placed by hand under a button (openMenuAt with the button's own box)",
    use: "<Menu label items> (ui.tsx), or openMenuFrom(button, items) (src/components/ContextMenu.tsx): it flips above when there's no room below, is worked from the keyboard and gives the focus back" },
  { id: "fold-by-hand", what: "a fold button drawn by hand (a <button aria-expanded> with a chevron)",
    use: "<FoldButton open onToggle label> or <Sec label open onToggle> (ui.tsx)" },
  { id: "tab-count-by-hand", what: "a tab's count drawn by hand (a badge in Tabs' items)",
    use: "Tabs items[].count (+ countLabel, countNew) (ui.tsx)" },
  { id: "css-own-popover", what: "a pop-up box drawn in view CSS (…-pop, -popover, -popup)",
    use: "<Popover anchor onClose> (ui.tsx: the menu layer, Escape and a press outside close it, a sheet on a phone) or <Menu> for a list of actions" },
  { id: "css-list-row-look", what: "view CSS that re-pads or re-borders a .list-row",
    use: "<div className=\"list-row flush\"> for a list inside a panel body or a card (no side padding, a hairline between rows); layout (grid, gap, order) is fine" },
];
/** Rules added after the add-ons' own baselines were recorded: an add-on is held to one only once its baseline names it
 *  (record it there when the add-on is next worked on). The core's numbers for them are in test/ui-guard.baseline.json. */
const LATER = new Set(["menu-by-hand", "fold-by-hand", "tab-count-by-hand", "css-own-popover", "css-list-row-look"]);

type Hit = { rule: string; file: string; line: number };

// ── files ────────────────────────────────────────────────────────────────────────────────────────────────────────
function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || (e.name === "test" && dir.startsWith(join(REPO, "addons"))) ? [] : walk(p);
    return [p];
  });
}
/** What's read: the UI (src/, everything but the shared parts) and every add-on's own folder (not its test/ folder). */
function scanned() {
  const all = [...walk(join(REPO, "src")), ...readdirSync(join(REPO, "addons"), { withFileTypes: true })
    .filter((e) => e.isDirectory()).flatMap((e) => walk(join(REPO, "addons", e.name)))];
  return all.map((p) => relative(REPO, p).split("\\").join("/"))
    .filter((f) => /\.(tsx|ts|css)$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith(".d.ts") && !SHARED.has(f) && !(f in FILE_SKIP));
}

// ── TypeScript / TSX ─────────────────────────────────────────────────────────────────────────────────────────────
const CONTROL_TAGS = new Set(["button", "input", "select", "textarea", "Button", "IconButton", "LinkButton"]);
const CONTROL_LOOK = /^(fontSize|fontFamily|fontWeight|font|lineHeight|height|minHeight|padding\w*|borderRadius|background\w*|color|border\w*)$/;
const PHONE_MQ = /\((max|min)-width:\s*(\d+)px\)/g;

/** A phone-sized breakpoint that isn't the OS's one (700 / 701). Desktop steps (1100…) and narrow refinements under
 *  600 aren't the phone breakpoint, so they aren't counted. */
function badBreakpoint(kind: string, px: number) {
  return kind === "max" ? px >= 600 && px <= 900 && px !== 700 : px >= 601 && px <= 901 && px !== 701;
}

/** The words a className could hold: every string and template piece written in it (`${on ? "on" : ""}` gives "on"). */
function classWords(attr: ts.JsxAttribute | undefined) {
  const words = new Set<string>();
  const init = attr?.initializer;
  if (!init) return words;
  const add = (t: string) => t.split(/\s+/).filter(Boolean).forEach((w) => words.add(w));
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) add(n.text);
    else if (ts.isTemplateExpression(n)) { add(n.head.text); n.templateSpans.forEach((s) => add(s.literal.text)); }
    n.forEachChild(visit);
  };
  visit(init);
  // a template's pieces can split a word ("btn ${x}"): the pieces were split on spaces, so a glued word stays whole
  return words;
}

function scanTs(file: string, text: string): Hit[] {
  const hits: Hit[] = [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const at = (n: ts.Node, rule: string) => hits.push({ rule, file, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 });
  // names this file declares itself (a `const confirm = useConfirm()` is the OS's, not the browser's)
  const declared = new Set<string>();
  const collect = (n: ts.Node) => {
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) && ts.isIdentifier(n.name)) declared.add(n.name.text);
    if ((ts.isFunctionDeclaration(n) || ts.isImportSpecifier(n) || ts.isImportClause(n) || ts.isNamespaceImport(n)) && n.name) declared.add(n.name.text);
    n.forEachChild(collect);
  };
  collect(sf);
  const BOXES = new Set(["confirm", "prompt", "alert"]);

  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const c = n.expression;
      if (ts.isIdentifier(c) && c.text === "openMenuAt" && n.arguments.slice(0, 2).some(fromBox)) at(n, "menu-by-hand");
      if (ts.isIdentifier(c) && BOXES.has(c.text) && !declared.has(c.text)) at(n, "browser-box");
      else if (ts.isPropertyAccessExpression(c) && BOXES.has(c.name.text) && ts.isIdentifier(c.expression) && ["window", "globalThis", "self"].includes(c.expression.text)) at(n, "browser-box");
    }
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text.includes("-width")) {
      for (const m of n.text.matchAll(PHONE_MQ)) if (badBreakpoint(m[1], Number(m[2]))) at(n, "phone-breakpoint");
    }
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText(sf);
      const attrs = n.attributes.properties;
      const attr = (name: string) => attrs.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(sf) === name);
      const spread = attrs.some((a) => ts.isJsxSpreadAttribute(a));
      const cls = classWords(attr("className"));
      const style = attr("style")?.initializer;
      const styleKeys = style && ts.isJsxExpression(style) && style.expression && ts.isObjectLiteralExpression(style.expression)
        ? style.expression.properties.map((p) => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : "").filter(Boolean) : [];
      const heading = /^h[1-3]$/.test(tag);
      if (tag === "h1" || cls.has("page-title")) at(n, "page-title-by-hand");
      else if (tag === "h2" || tag === "h3") at(n, "heading-by-hand");
      if ((heading || cls.has("display") || cls.has("page-title") || cls.has("tool-title")) && styleKeys.includes("fontSize")) at(n, "title-size-inline");
      if ((CONTROL_TAGS.has(tag) || (tag === "a" && cls.has("btn"))) && styleKeys.some((k) => CONTROL_LOOK.test(k))) at(n, "control-look-inline");
      if (cls.has("icon-btn") && !spread && !attr("aria-label") && !attr("aria-labelledby")) at(n, "icon-btn-unnamed");
      if (tag === "dialog" || cls.has("modal-scrim")) at(n, "dialog-by-hand");
      if (tag === "button" && attr("aria-expanded") && !attr("aria-haspopup") && ts.isJsxOpeningElement(n) && hasChevron(n.parent)) at(n, "fold-by-hand");
      const items = tag === "Tabs" ? attr("items")?.initializer : undefined;
      if (items && hasBadge(items)) at(n, "tab-count-by-hand");
    }
    n.forEachChild(visit);
  };
  visit(sf);
  return hits;
}

/** An argument read off an element's box: r.left, rect.bottom + 4, r?.top ?? 40. */
function fromBox(n: ts.Node): boolean {
  if ((ts.isPropertyAccessExpression(n) || ts.isPropertyAccessChain?.(n)) && ["left", "right", "top", "bottom"].includes((n as ts.PropertyAccessExpression).name.text)) return true;
  return !!n.forEachChild((k) => fromBox(k) || undefined);
}
/** A fold button's shape: a chevron icon first (<ChevronDown/>, <ChevronRight className=…/>), then its words. */
function hasChevron(el: ts.JsxElement) {
  const kids = el.children.filter((k) => !(ts.isJsxText(k) && !k.text.trim()));
  const first = kids[0];
  return kids.length > 1 && !!first && (ts.isJsxSelfClosingElement(first) || ts.isJsxElement(first)) && /^Chevron/.test((ts.isJsxElement(first) ? first.openingElement : first).tagName.getText());
}
/** A `badge:` written in Tabs' items. */
function hasBadge(n: ts.Node): boolean {
  if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && n.name.text === "badge") return true;
  return !!n.forEachChild((k) => hasBadge(k) || undefined);
}

// ── CSS ──────────────────────────────────────────────────────────────────────────────────────────────────────────
type CssRule = { selector: string; decls: { prop: string; value: string; line: number }[]; line: number };
type CssMedia = { prelude: string; line: number };
/** Style rules and @media preludes, from a stylesheet with its comments taken out (lines kept). Nested blocks
 *  (@media, @supports, @container, @layer, CSS nesting) are read through; @keyframes and @font-face are skipped. */
function readCss(src: string) {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const rules: CssRule[] = [], media: CssMedia[] = [];
  const lineAt = (i: number) => text.slice(0, i).split("\n").length;
  const block = (from: number, to: number) => {
    let i = from;
    while (i < to) {
      const open = text.indexOf("{", i);
      if (open < 0 || open >= to) return;
      // its matching close
      let depth = 1, j = open + 1;
      for (; j < to && depth; j++) { if (text[j] === "{") depth++; else if (text[j] === "}") depth--; }
      const close = j - 1;
      const head = text.slice(i, open);
      // what came before the prelude in this stretch (declarations of a nesting parent) ends at the last ; or }
      const cut = Math.max(head.lastIndexOf(";"), head.lastIndexOf("}"));
      const prelude = head.slice(cut + 1).trim();
      const pStart = i + cut + 1 + (head.slice(cut + 1).length - head.slice(cut + 1).trimStart().length);
      if (/^@(keyframes|-webkit-keyframes|font-face|property|page)\b/.test(prelude)) { /* skip */ }
      else if (prelude.startsWith("@")) {
        if (prelude.startsWith("@media")) media.push({ prelude, line: lineAt(pStart) });
        block(open + 1, close);
      } else if (prelude) {
        const body = text.slice(open + 1, close);
        if (body.includes("{")) block(open + 1, close); // nested rules
        const flat = body.replace(/[^{}]*\{[^{}]*\}/g, (m) => m.replace(/[^\n]/g, " "));
        const decls: CssRule["decls"] = [];
        let off = open + 1;
        for (const part of flat.split(";")) {
          const k = part.indexOf(":");
          if (k > 0) {
            const lead = part.length - part.trimStart().length;
            decls.push({ prop: part.slice(0, k).trim().toLowerCase(), value: part.slice(k + 1).trim(), line: lineAt(off + lead) });
          }
          off += part.length + 1;
        }
        rules.push({ selector: prelude, decls, line: lineAt(pStart) });
      }
      i = close + 1;
    }
  };
  block(0, text.length);
  return { rules, media };
}

const SHARED_CONTROL = /\.(btn|icon-btn|seg|ptabs|switch|chip|input|select|textarea|link-btn)(?![\w-])/;
const CONTROL_PROPS = /^(height|min-height|max-height|padding(-\w+)*|font(-\w+)*|line-height|border-radius|border(-(top|right|bottom|left))?(-(color|width|style))?|border-color|background(-\w+)*|color)$/;
const OWN_CONTROL = /\.[\w-]+-(btn|button|tabs|seg|switch|toggle|chip|modal|dialog|sheet|scrim|menu)(?![\w-])/;
const OWN_POPOVER = /\.[\w-]+-(pop|popover|popup)(?![\w-])/;
const LIST_ROW = /\.list-row(?![\w-])/;
const ROW_LOOK = /^(padding(-\w+)*|border(-(top|right|bottom|left))?(-(color|width|style))?)$/;
const VISUAL_PROPS = /^(height|min-height|padding(-\w+)*|font(-\w+)*|background(-\w+)*|color|border(-\w+)*)$/;
const COLOUR_PROPS = /^(color|background(-color|-image)?|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?|outline(-color)?|fill|stroke|accent-color|caret-color|text-decoration(-color)?|column-rule(-color)?)$/;
const COLOUR_NAMES = /(^|[\s,(])(white|black|red|green|blue|gray|grey|yellow|orange|purple|pink|silver)(?=$|[\s,)])/i;

/** A value's fixed colours: #hex, rgb()/hsl() not built from a token, a colour name. A token's fallback
 *  (var(--x, #fff)) is the token's, so it doesn't count. */
function fixedColours(value: string) {
  let v = value;
  for (let k = 0; k < 4; k++) v = v.replace(/var\(\s*--[\w-]+\s*,[^()]*(\([^()]*\))*[^()]*\)/g, "var()"); // drop fallbacks
  const hex = v.match(/#[0-9a-f]{3,8}\b/gi)?.length ?? 0;
  const fn = [...v.matchAll(/\b(rgba?|hsla?)\(([^)]*)\)/gi)].filter((m) => !/var\(/.test(m[2])).length;
  return hex + fn + (COLOUR_NAMES.test(v) ? 1 : 0);
}
/** A corner that isn't a token: anything but 0, 50% (a circle), a CSS-wide keyword or a value built from --radius-*. */
function fixedRadius(value: string) {
  const v = value.trim().toLowerCase();
  if (/var\(--radius/.test(v)) return false;
  return !/^(0(px)?(\s+0(px)?)*|50%|inherit|initial|unset|revert)$/.test(v);
}

/** The last compound of each selector in a list (what the rule draws). */
const subjects = (sel: string) => sel.split(",").map((s) => s.trim().split(/\s*[\s>+~]\s*/).filter(Boolean).at(-1) ?? "");

function scanCss(file: string, text: string): Hit[] {
  const hits: Hit[] = [];
  const { rules, media } = readCss(text);
  for (const m of media) for (const x of m.prelude.matchAll(PHONE_MQ)) if (badBreakpoint(x[1], Number(x[2]))) hits.push({ rule: "phone-breakpoint", file, line: m.line });
  for (const r of rules) {
    if (SHARED_CONTROL.test(r.selector) && r.decls.some((d) => CONTROL_PROPS.test(d.prop))) hits.push({ rule: "css-control-look", file, line: r.line });
    const own = subjects(r.selector).some((s) => OWN_CONTROL.test(s.replace(/\.(icon-btn|link-btn)(?![\w-])/g, ""))); // (the shared ones aren't new)
    if (own && r.decls.some((d) => VISUAL_PROPS.test(d.prop))) hits.push({ rule: "css-own-control", file, line: r.line });
    if (subjects(r.selector).some((x) => OWN_POPOVER.test(x)) && r.decls.some((d) => VISUAL_PROPS.test(d.prop))) hits.push({ rule: "css-own-popover", file, line: r.line });
    if (subjects(r.selector).some((x) => LIST_ROW.test(x)) && r.decls.some((d) => ROW_LOOK.test(d.prop))) hits.push({ rule: "css-list-row-look", file, line: r.line });
    for (const d of r.decls) {
      if (COLOUR_PROPS.test(d.prop)) for (let k = fixedColours(d.value); k > 0; k--) hits.push({ rule: "css-hard-colour", file, line: d.line });
      if (/^border(-(top|bottom)-(left|right)|-(start|end)-(start|end))?-radius$/.test(d.prop) && fixedRadius(d.value)) hits.push({ rule: "css-hard-radius", file, line: d.line });
    }
  }
  return hits;
}

function scanFile(file: string, text: string): Hit[] {
  const hits = file.endsWith(".css") ? scanCss(file, text) : scanTs(file, text);
  const skip = RULE_SKIP[file]?.rules ?? [];
  return hits.filter((h) => !skip.includes(h.rule));
}

// ── counting against the baseline ────────────────────────────────────────────────────────────────────────────────
type Counts = Record<string, Record<string, number>>;
const readJson = (p: string): Counts => existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
const addonOf = (file: string) => /^addons\/([^/]+)\//.exec(file)?.[1];
const addonBaseline = (id: string) => join(REPO, "addons", id, "ui-guard.baseline.json");

function countHits(hits: Hit[]): Counts {
  const out: Counts = {};
  for (const h of hits) ((out[h.rule] ??= {})[h.file] = (out[h.rule][h.file] ?? 0) + 1);
  return out;
}
/** Sorted and without zeros, so a baseline file diffs cleanly. */
function tidy(c: Counts): Counts {
  const out: Counts = {};
  for (const r of RULES) {
    const files = Object.entries(c[r.id] ?? {}).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b));
    if (files.length) out[r.id] = Object.fromEntries(files);
  }
  return out;
}
const write = (p: string, c: Counts) => writeFileSync(p, JSON.stringify(tidy(c), null, 2) + "\n");

const files = scanned();
const laterKnown = (f: string, rule: string) => !LATER.has(rule) || !addonOf(f) || rule in readJson(addonBaseline(addonOf(f)!));
const hits = files.flatMap((f) => scanFile(f, readFileSync(join(REPO, f), "utf8"))).filter((h) => laterKnown(h.file, h.rule));
const now = countHits(hits);
const addonIds = [...new Set(files.map(addonOf).filter((x): x is string => !!x))];
// UI_GUARD_LIST=<rule> prints every place a rule finds (a builder's work list), whatever the baseline allows
if (process.env.UI_GUARD_LIST) for (const h of hits) if (h.rule === process.env.UI_GUARD_LIST) console.log(`${h.file}:${h.line}`);

// the allowed counts: main's, plus each add-on's own (only for its own files)
const allowed: Counts = readJson(BASELINE);
for (const id of addonIds) {
  for (const [rule, byFile] of Object.entries(readJson(addonBaseline(id)))) {
    for (const [f, n] of Object.entries(byFile)) if (addonOf(f) === id) (allowed[rule] ??= {})[f] = n;
  }
}

const seed = process.env.UI_GUARD_SEED;
if (seed) {
  const id = seed === "core" ? null : /^addons\/([^/]+)\/?$/.exec(seed)?.[1];
  const target = id ? addonBaseline(id) : seed === "core" ? BASELINE : null;
  if (!target) throw new Error(`UI_GUARD_SEED is "core" or "addons/<id>", not ${JSON.stringify(seed)}`);
  if (existsSync(target)) throw new Error(`${relative(REPO, target)} exists already: a baseline is recorded once, then only lowered (UI_GUARD_UPDATE=1)`);
  const mine = (f: string) => id ? addonOf(f) === id : !addonOf(f);
  const c: Counts = {};
  for (const [rule, byFile] of Object.entries(now)) for (const [f, n] of Object.entries(byFile)) if (mine(f)) (c[rule] ??= {})[f] = n;
  write(target, c);
  for (const [rule, byFile] of Object.entries(c)) for (const [f, n] of Object.entries(byFile)) (allowed[rule] ??= {})[f] = n;
}

if (process.env.UI_GUARD_UPDATE === "1") {
  // lower each number to today's count; never raise one, never add a file
  const lower = (p: string, mine: (f: string) => boolean) => {
    const c = readJson(p);
    if (!existsSync(p)) return;
    for (const [rule, byFile] of Object.entries(c)) for (const f of Object.keys(byFile)) {
      if (!mine(f)) continue;
      byFile[f] = Math.min(byFile[f], now[rule]?.[f] ?? 0);
      allowed[rule][f] = byFile[f];
    }
    write(p, c);
  };
  lower(BASELINE, (f) => !addonOf(f));
  for (const id of addonIds) lower(addonBaseline(id), (f) => addonOf(f) === id);
}

// ── the tests ────────────────────────────────────────────────────────────────────────────────────────────────────
for (const r of RULES) {
  test(`ui guard: ${r.id} (${r.what})`, () => {
    const problems: string[] = [];
    const seen = new Set([...Object.keys(now[r.id] ?? {}), ...Object.keys(allowed[r.id] ?? {})]);
    for (const f of [...seen].sort()) {
      const n = now[r.id]?.[f] ?? 0, ok = allowed[r.id]?.[f] ?? 0;
      if (n > ok) {
        const lines = hits.filter((h) => h.rule === r.id && h.file === f).map((h) => `${f}:${h.line}`);
        problems.push(`${ok ? `${f} has ${n}, its baseline allows ${ok}` : `${f} has ${n} (new code must have none)`}:\n    ${lines.join("\n    ")}`);
      } else if (n < ok) {
        const where = addonOf(f) ? relative(REPO, addonBaseline(addonOf(f)!)) : "test/ui-guard.baseline.json";
        problems.push(`${f} has ${n}, fewer than its ${ok}: good. Lower its number in ${where} (UI_GUARD_UPDATE=1 node --test test/ui-guard.test.ts) so it stays fixed`);
      }
    }
    assert.equal(problems.length, 0, `${r.what}.\n  Use instead: ${r.use}.\n  ${problems.join("\n  ")}`);
  });
}

test("ui guard: the baselines name only rules that exist", () => {
  const known = new Set(RULES.map((r) => r.id));
  const bad = [BASELINE, ...addonIds.map(addonBaseline)].flatMap((p) => Object.keys(readJson(p)).filter((r) => !known.has(r)).map((r) => `${relative(REPO, p)}: ${r}`));
  assert.deepEqual(bad, []);
});

// ── what each rule catches and lets through (so a rule is only as wide as it says) ─────────────────────────────────
test("ui guard reads TSX the way it says", () => {
  const got = (src: string) => countHits(scanTs("x.tsx", src));
  assert.deepEqual(got(`const a = () => { if (confirm("Sure?")) alert("x"); window.prompt("Name"); };`), { "browser-box": { "x.tsx": 3 } });
  assert.deepEqual(got(`const confirm = useConfirm(); const a = async () => { await confirm({ title: "Sure?" }); };`), {}, "the OS's own confirm");
  assert.deepEqual(got(`const a = <div><h1 className="page-title">A</h1><div className="page-title">B</div><h2>C</h2><h3 style={{ fontSize: 20 }}>D</h3></div>;`),
    { "page-title-by-hand": { "x.tsx": 2 }, "heading-by-hand": { "x.tsx": 2 }, "title-size-inline": { "x.tsx": 1 } });
  assert.deepEqual(got(`const a = <div className="display" style={{ fontSize: 24, marginTop: 5 }}>T</div>;`), { "title-size-inline": { "x.tsx": 1 } });
  assert.deepEqual(got(`const a = <><button className="btn" style={{ height: 34 }} /><button className="btn" style={{ flex: 1 }} /><a className="btn" style={{ color: "red" }} href="#">x</a></>;`),
    { "control-look-inline": { "x.tsx": 2 } }, "size and colour count, layout doesn't");
  assert.deepEqual(got(`const a = <><button className="icon-btn" title="Close" /><button className={\`icon-btn \${on ? "on" : ""}\`} aria-label="Close" /><button className="icon-btn" {...p} /></>;`),
    { "icon-btn-unnamed": { "x.tsx": 1 } });
  assert.deepEqual(got(`const a = <><dialog open /><div className="modal-scrim" /><div className="modal-body" /></>;`), { "dialog-by-hand": { "x.tsx": 2 } });
  assert.deepEqual(got(`const q = matchMedia("(max-width: 760px)"); const p = matchMedia("(max-width: 700px)"); const w = matchMedia("(max-width: 1100px)");`),
    { "phone-breakpoint": { "x.tsx": 1 } });
  assert.deepEqual(got(`const a = (e) => { const r = e.currentTarget.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4, items); openMenuAt(r?.left ?? 40, 2, items); openMenuAt(e.clientX, e.clientY, items); openMenuFrom(e.currentTarget, items); };`),
    { "menu-by-hand": { "x.tsx": 2 } }, "a menu at a button's box; a menu at the pointer is fine");
  assert.deepEqual(got(`const a = <><button aria-expanded={o}><ChevronDown size={11} /><span>Name</span></button><button aria-expanded={o}><span>Name</span><ChevronDown /></button><button aria-expanded={o} aria-haspopup="menu"><ChevronDown /> Pick</button><button aria-expanded={o} aria-label="Open"><ChevronRight /></button></>;`),
    { "fold-by-hand": { "x.tsx": 1 } }, "a chevron then its words; a list's opener or a lone chevron isn't one");
  assert.deepEqual(got(`const a = <><Tabs value={v} onChange={s} items={xs.map((x) => ({ id: x, label: x, badge: <span>{n}</span> }))} /><Tabs value={v} onChange={s} items={[{ id: "a", label: "A", count: 3 }]} /></>;`),
    { "tab-count-by-hand": { "x.tsx": 1 } });
});

test("ui guard reads CSS the way it says", () => {
  const got = (src: string) => countHits(scanCss("x.css", src));
  assert.deepEqual(got(`.foo .btn { flex: 1; margin-left: 4px; } .bar .btn { height: 34px; } /* .baz .btn { height: 1px } */`), { "css-control-look": { "x.css": 1 } });
  assert.deepEqual(got(`.pjc-btn { height: 56px; } .pjc-btn span { margin: 0; } .x-menu .item { color: var(--text); } .y-tabs { display: flex; } .x-bar .icon-btn { height: 30px; }`),
    { "css-own-control": { "x.css": 1 }, "css-control-look": { "x.css": 1 } }, "an .icon-btn is the shared one, not a new -btn");
  assert.deepEqual(got(`.a { color: #e2675a; background: rgba(0, 0, 0, .5); border: 1px solid var(--line); } .b { color: rgba(var(--alert-rgb), .5); fill: var(--x, #fff); box-shadow: 0 1px #000; } .c { color: white; }`),
    { "css-hard-colour": { "x.css": 3 } });
  assert.deepEqual(got(`.a { border-radius: 8px; } .b { border-radius: 50%; } .c { border-radius: var(--radius-md); } .d { border-radius: 0; } .e { border-top-left-radius: 4px; }`),
    { "css-hard-radius": { "x.css": 2 } });
  assert.deepEqual(got(`@media (max-width: 760px) { .a { color: var(--text); } } @media (max-width: 700px) { .b { margin: 0; } } @media (min-width: 701px) and (max-width: 1100px) { .c { margin: 0; } } @container x (max-width: 760px) { .d { margin: 0; } }`),
    { "phone-breakpoint": { "x.css": 1 } });
  assert.deepEqual(got(`@keyframes spin { from { color: #fff; } } @media (pointer: coarse) { .z .btn { min-height: 44px; } }`), { "css-control-look": { "x.css": 1 } });
  assert.deepEqual(got(`.pg-pop { background: var(--bg-2); } .pg-pop-h { color: var(--text-3); } .x .popover { margin: 0; } .nb-popup { padding: 4px; }`),
    { "css-own-popover": { "x.css": 2 } }, "a box of its own; its parts (-pop-h) and the shared one's layout aren't");
  assert.deepEqual(got(`.list-row.sch-row { padding: 10px 0; } .x .list-row { display: grid; gap: 4px; } .list-row-meta { padding: 0; } .y .list-row { border-top: 0; }`),
    { "css-list-row-look": { "x.css": 2 } });
});
