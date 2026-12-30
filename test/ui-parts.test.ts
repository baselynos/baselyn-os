// The shared parts added in core-2 (OS-PARTS-API.md; AGENTS.md "UI rules"): what each one draws, read from the server
// rendering of src/components (through vite, as the app builds it), the placement maths without a browser, and the
// tokens' stock values in src/styles.css (each equals what a screen hard-coded before, so nothing moved). What needs a
// real browser (focus, the top layer, a press outside) is in the browser tests named in OS-PARTS-API.md.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h, type ReactNode } from "react";
import { placeNear, pointBox, stepKey } from "../src/components/place.ts";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

// ── placement (src/components/place.ts) ──────────────────────────────────────────────────────────────────────────
test("a pop-up goes under what opened it, flips above when there's no room below, and never leaves the window", () => {
  const view = { width: 1000, height: 800 };
  const btn = { left: 100, top: 100, right: 180, bottom: 128 };
  assert.deepEqual(placeNear(btn, { width: 220, height: 200 }, view), { left: 100, top: 132, maxHeight: 800 - 128 - 4 - 6, up: false }, "under it, left edges in line");
  assert.equal(placeNear(btn, { width: 220, height: 200 }, view, "end").left, 6, "align end: right edges in line (180 - 220), kept 6 from the edge");
  assert.equal(placeNear({ left: 400, top: 100, right: 480, bottom: 128 }, { width: 220, height: 200 }, view, "end").left, 480 - 220, "align end: right edges in line");
  const low = { left: 100, top: 700, right: 180, bottom: 728 };
  const up = placeNear(low, { width: 220, height: 200 }, view);
  assert.equal(up.up, true, "flipped above");
  assert.equal(up.top, 700 - 4 - 200);
  assert.equal(up.maxHeight, 700 - 4 - 6);
  // too tall for either side: the bigger side, and it scrolls inside (maxHeight)
  const mid = placeNear({ left: 10, top: 300, right: 40, bottom: 330 }, { width: 200, height: 2000 }, view);
  assert.equal(mid.up, false);
  assert.equal(mid.maxHeight, 800 - 330 - 4 - 6);
  // against the right edge, and a floor (a status bar) shortens the room below
  assert.equal(placeNear({ left: 950, top: 10, right: 990, bottom: 30 }, { width: 300, height: 100 }, view).left, 1000 - 300 - 6);
  assert.equal(placeNear(btn, { width: 200, height: 600 }, { ...view, floor: 700 }).up, false, "below still has more room than above");
  assert.equal(placeNear({ left: 0, top: 500, right: 10, bottom: 520 }, { width: 200, height: 300 }, { ...view, floor: 700 }).up, true, "the floor leaves 174 below: above");
  // wider than the window: as wide as the window allows
  assert.equal(placeNear(btn, { width: 5000, height: 10 }, view).left, 6);
  assert.deepEqual(pointBox(5, 6, 18), { left: 5, top: 6, right: 5, bottom: 24 });
});

test("a menu's keys: arrows wrap, Home and End go to the ends, nothing else moves", () => {
  assert.equal(stepKey("ArrowDown", 2, 3), 0);
  assert.equal(stepKey("ArrowUp", 0, 3), 2);
  assert.equal(stepKey("ArrowDown", -1, 3), 0, "from nothing: the first");
  assert.equal(stepKey("ArrowUp", -1, 3), 2, "from nothing: the last");
  assert.equal(stepKey("Home", 2, 3), 0);
  assert.equal(stepKey("End", 0, 3), 2);
  assert.equal(stepKey("Enter", 0, 3), null);
  assert.equal(stepKey("ArrowDown", 0, 0), null);
});

// ── what the parts draw (server rendering through vite) ──────────────────────────────────────────────────────────
let vite: { ssrLoadModule: (p: string) => Promise<any>; close: () => Promise<void> } | null = null;
async function load<T = any>(path: string): Promise<T> {
  if (!vite) {
    const { createServer } = await import("vite");
    vite = await createServer({ configFile: false, root: process.cwd(), logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", oxc: { jsx: { runtime: "automatic" } }, optimizeDeps: { noDiscovery: true, include: [] } }) as any;
  }
  return vite!.ssrLoadModule(path) as Promise<T>;
}
after(async () => { await vite?.close(); });
const render = async (node: ReactNode) => (await import("react-dom/server")).renderToStaticMarkup(node as any);

test("PageHead compact, ToolHead's sub line, a collapsible Sec", async () => {
  const ui = await load("/src/components/ui.tsx");
  assert.match(await render(h(ui.PageHead, { title: "Files" })), /^<header class="page-head">/, "the stock head is as it was");
  assert.match(await render(h(ui.PageHead, { title: "Files", compact: true })), /^<header class="page-head compact">/);
  const tool = await render(h(ui.ToolHead, { title: "Chat with Mira", sub: "3 people" }));
  assert.match(tool, /<h1 class="display tool-title">Chat with Mira<\/h1><p class="tool-sub">3 people<\/p>/);
  assert.doesNotMatch(await render(h(ui.ToolHead, { title: "Library" })), /tool-sub/);
  const sec = await render(h(ui.Sec, { label: "Done", open: false, onToggle: () => {}, controls: "done-list" }));
  assert.match(sec, /<h2 class="sec-h"><button type="button" class="fold-btn" aria-expanded="false" aria-controls="done-list">/, "the words fold it, inside the heading");
  assert.match(await render(h(ui.Sec, { label: "Done" })), /<h2 class="sec-h"><span class="label">Done<\/span><\/h2>/, "a plain Sec is as it was");
});

test("Tabs: a count per tab (99+, read out with its words), and the strip's ref", async () => {
  const ui = await load("/src/components/ui.tsx");
  let strip: unknown = null;
  const out = await render(h(ui.Tabs, { value: "a", onChange: () => {}, label: "Sections", ref: (el: unknown) => { strip = el; },
    items: [{ id: "a", label: "Checks", count: 3, countLabel: "3 open" }, { id: "b", label: "Inbox", count: 120, countNew: true }, { id: "c", label: "Files", count: 0 }] }));
  assert.match(out, /Checks<span class="chip ptabs-count quiet" aria-hidden="true">3<\/span><span class="sr-only"> \(3 open\)<\/span>/);
  assert.match(out, /Inbox<span class="chip ptabs-count signal" aria-hidden="true">99\+<\/span><span class="sr-only"> \(120\)<\/span>/);
  assert.match(out, /Files<\/button>/, "nothing at 0");
  assert.equal(strip, null, "(a ref is set in a browser, not on the server: it's passed through without an error)");
});

test("IconButton tone and size, Chip tone, CheckMark's states", async () => {
  const ui = await load("/src/components/ui.tsx");
  const icon = h("svg");
  assert.match(await render(h(ui.IconButton, { label: "Delete", icon, tone: "danger" })), /class="icon-btn danger"/);
  assert.match(await render(h(ui.IconButton, { label: "Play", icon, size: "lg" })), /class="icon-btn lg"/);
  assert.match(await render(h(ui.IconButton, { label: "More", icon })), /class="icon-btn"/, "the stock one is as it was");
  assert.equal(await render(h(ui.Chip, { tone: "ok" }, "Linked")), `<span class="chip ok">Linked</span>`);
  assert.equal(await render(h(ui.Chip, {}, "Draft")), `<span class="chip">Draft</span>`);
  for (const [state, cls, words] of [["pass", "pass", "Passed"], ["fail", "fail", "Failed"], ["mixed", "mixed", "Some"], ["", "open", "Not yet"]]) {
    const m = await render(h(ui.CheckMark, { state }));
    assert.match(m, new RegExp(`^<span class="check-mark ${cls}"><svg[^>]*aria-hidden="true"[^>]*>.*</svg>${words}</span>$`), `${state || "empty"}: icon and words`);
  }
  assert.match(await render(h(ui.CheckMark, { state: "pass", label: "Linked", disabled: true })), /^<span class="check-mark pass off" aria-disabled="true">.*Linked<\/span>$/);
});

test("FoldButton: named, aria-expanded, a count at its right; quiet for a side list's group", async () => {
  const ui = await load("/src/components/ui.tsx");
  const open = await render(h(ui.FoldButton, { open: true, onToggle: () => {}, label: "Projects", count: 4, controls: "p-list" }));
  assert.match(open, /^<button type="button" class="fold-btn" aria-expanded="true" aria-controls="p-list"><svg[^>]*class="[^"]*fold-chev[^"]*"[^>]*aria-hidden="true"/);
  assert.match(open, /<span class="label fold-label">Projects<\/span><span class="fold-count">4<\/span><\/button>$/);
  const quiet = await render(h(ui.FoldButton, { open: false, onToggle: () => {}, label: "Team", quiet: true, className: "ch-cat-toggle" }));
  assert.match(quiet, /^<button type="button" class="fold-btn quiet ch-cat-toggle" aria-expanded="false">/);
  assert.match(quiet, /<span class="fold-label">Team<\/span><\/button>$/);
});

test("Field group: several controls under one name are a named group, never a label that would press the first", async () => {
  const ui = await load("/src/components/ui.tsx");
  const html = await render(h(ui.Field, { group: true, label: "It may", hint: "Pick any", error: "Pick one" }, h("input", { type: "checkbox", "aria-label": "Read" }), h("input", { type: "checkbox", "aria-label": "Add" })));
  assert.doesNotMatch(html, /<label/);
  const [, name, about] = /<div role="group" class="field" aria-labelledby="([^"]+)" aria-describedby="([^"]+)"/.exec(html)!;
  assert.ok(html.includes(`<span class="label" id="${name}">It may</span>`));
  assert.deepEqual(about.split(" ").map((id) => html.includes(`id="${id}"`)), [true, true], "the error, then the hint");
});

test("Field error: the red edge on the control, the words under it tied to it and read out once, the name the label's alone", async () => {
  const ui = await load("/src/components/ui.tsx");
  const plain = await render(h(ui.Field, { label: "Name", hint: "As on the card" }, h("input", { className: "input" })));
  assert.equal(plain, `<label class="field"><span class="label">Name</span><input class="input"/><span class="field-hint">As on the card</span></label>`, "no error: as it was");
  const bad = await render(h(ui.Field, { label: "Name", hint: "As on the card", error: "Type a name" }, h("input", { className: "input", "aria-describedby": "x" })));
  const ids = /<span class="label" id="([^"]+)">Name<\/span><input class="input" aria-describedby="x ([^ "]+) ([^"]+)" aria-invalid="true" aria-labelledby="\1"\/><span class="field-hint" id="\3">As on the card<\/span><span class="field-error" id="\2" role="alert">Type a name<\/span>/.exec(bad);
  assert.ok(ids, bad);
  const named = await render(h(ui.Field, { label: "Pages", error: "Like 1-3" }, h("input", { className: "input", "aria-label": "Which pages" })));
  assert.doesNotMatch(named, /aria-labelledby/, "a control with its own name keeps it");
  assert.match(named, /aria-invalid="true"/);
  assert.match(css, /\.input\[aria-invalid="true"\][^{]*\{ border-color: var\(--alert\);/, "the red edge is the shared one");
});

test("Menu: the button says it opens a menu and whether it's open; icon-only is named, text keeps its words", async () => {
  const ui = await load("/src/components/ui.tsx");
  const items = [{ label: "Rename", onClick: () => {} }, "sep", { label: "Delete", danger: true, onClick: () => {} }];
  const iconOnly = await render(h(ui.Menu, { label: "More for Row 3", items }));
  assert.match(iconOnly, /^<button aria-haspopup="menu" aria-expanded="false" type="button" aria-label="More for Row 3" title="More for Row 3" class="icon-btn">/);
  const words = await render(h(ui.Menu, { label: "New", text: "New", items, size: "sm" }));
  assert.match(words, /^<button aria-haspopup="menu" aria-expanded="false" type="button" class="btn sm">New<\/button>$/);
});

test("Popover renders nothing on the server (it's placed in a browser), and its look is on the menu layer", async () => {
  const ui = await load("/src/components/ui.tsx");
  // (no document on the server: the part says so instead of failing)
  const g = globalThis as { document?: unknown };
  const had = "document" in g;
  if (!had) assert.equal(await render(h(ui.Popover, { anchor: { x: 1, y: 2 }, onClose: () => {} }, "Hi")), "");
  assert.match(css, /\.popover \{ position: fixed; z-index: var\(--z-menu\);/);
  assert.match(css, /\.popover\.sheet \{ left: 0; right: 0; bottom: 0; top: auto;/, "a sheet from the bottom on a phone");
});

test("Dialog's first focus: data-autofocus, else the first field (not on a phone), else the primary button, else the browser's (the X)", async () => {
  const { dialogFocus } = await load("/src/components/Dialog.tsx");
  const root = (found: Record<string, string>) => ({ querySelector: (sel: string) => {
    for (const [k, v] of Object.entries(found)) if (sel.includes(k)) return v;
    return null;
  } });
  assert.equal(dialogFocus(root({ "[data-autofocus]": "auto", ".modal-body": "field", ".btn.primary": "save" }), false), "auto");
  assert.equal(dialogFocus(root({ ".modal-body": "field", ".btn.primary": "save" }), false), "field");
  assert.equal(dialogFocus(root({ ".modal-body": "field", ".btn.primary": "save" }), true), "save", "a phone: the primary, so no keyboard comes up over the sheet");
  assert.equal(dialogFocus(root({ ".btn.primary": "save" }), false), "save");
  assert.equal(dialogFocus(root({}), false), null, "nothing: the browser's choice stands");
  // a danger yes is never chosen: only a primary
  assert.equal(dialogFocus(root({ ".btn.danger": "delete" }), false), null);
});

test("SidePanel: a panel at the right that doesn't block, with a named Close and its actions in the head", async () => {
  const { SidePanel } = await load("/src/components/Dialog.tsx");
  const out = await render(h(SidePanel, { label: "Row", onClose: () => {}, actions: h("button", { type: "button" }, "Open as a page") }, "Body"));
  assert.match(out, /^<dialog class="modal dlg drawer side-panel" aria-label="Row">/);
  assert.match(out, /<div class="modal-head"><button type="button">Open as a page<\/button><span class="grow"><\/span><button type="button" aria-label="Close" title="Close" class="icon-btn dlg-close">/);
  assert.doesNotMatch(out, / open=""/, "opened with show() in a browser (not showModal): the page stays live");
  const titled = await render(h(SidePanel, { title: "Details", onClose: () => {} }, "Body"));
  assert.match(titled, /aria-labelledby="[^"]+"/);
  assert.match(titled, /<h2 class="modal-title" id="[^"]+">Details<\/h2>/);
  assert.match(css, /dialog\.dlg\.side-panel \{ position: fixed; inset: 0 0 0 auto; z-index: var\(--z-drawer\);/, "on the drawer layer, not the top layer");
});

test("MediaViewer over the page is the plain full-screen layer it was", async () => {
  const { MediaViewer } = await load("/src/components/MediaViewer.tsx");
  const out = await render(h(MediaViewer, { items: [{ kind: "image", src: "/a.png", name: "A picture" }], index: 0, onIndex: () => {}, onClose: () => {} }));
  assert.match(out, /<div class="lightbox media-viewer" role="dialog" aria-modal="true" aria-label="A picture">/);
  assert.match(css, /dialog\.lightbox\.mv-top \{ position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; margin: 0;/, "over a dialog: the same full screen, as a <dialog>");
});

// ── tokens and classes (src/styles.css) ──────────────────────────────────────────────────────────────────────────
test("the new tokens' stock values are what the screens hard-coded, so nothing moved", () => {
  const root = css.slice(css.indexOf(":root {"), css.indexOf("\n}", css.indexOf(":root {")));
  const tok = (name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(root)?.[1].trim();
  assert.equal(tok("--paper"), "#ffffff", "chat pages, the file preview, the site frame and the share preview were #fff");
  assert.equal(tok("--paper-ink-2"), "#6b6b6b", "the chat page's Loading line on white");
  assert.equal(tok("--on-scrim"), "#f2efe6", "Help's play button and demo strip");
  assert.equal(tok("--on-data"), "#ffffff", "the family colour chip's ink (was --alert-ink, #fff)");
  assert.equal(tok("--alert-ink"), "#fff");
  assert.ok(tok("--paper-ink"));
  // the light theme keeps them: paper is paper, a scrim is dark in both
  const light = css.slice(css.indexOf(':root[data-theme="light"] {'), css.indexOf("\n}", css.indexOf(':root[data-theme="light"] {')));
  for (const t of ["--paper", "--on-scrim", "--on-data"]) assert.doesNotMatch(light, new RegExp(`${t}:`), `${t} is the same in the light theme`);
});

test("the shared classes: flush rows, the ok chip, a switch's hit area on an iPad without a bigger track, a big icon button", () => {
  assert.match(css, /\.list-row\.flush \{ padding-left: 0; padding-right: 0; \}/);
  assert.match(css, /\.chip\.ok \{ color: var\(--ok\); background: rgba\(var\(--ok-rgb\), 0\.14\); \}/, "the green the two Projects chips drew, on a soft fill with no outline (every chip's look)");
  const tablet = css.slice(css.indexOf("@media (pointer: coarse) and (min-width: 701px) {\n  .icon-btn {"));
  assert.match(tablet.slice(0, 4000), /\.switch::before \{ content: ""; position: absolute; left: -4px; right: -4px; top: 50%; height: var\(--ctl-touch-tablet\);/);
  assert.doesNotMatch(tablet.slice(0, 4000), /\.switch \{[^}]*(width|height):/, "the track isn't made bigger there");
  assert.match(css, /\.icon-btn\.lg \{ width: 36px; height: 36px; \}/);
  assert.match(css, /@media \(max-width: 700px\) \{ \.icon-btn\.lg \{ width: var\(--ctl-touch\); height: var\(--ctl-touch\); \} \}/);
  assert.match(css, /\.fold-btn\[aria-expanded="false"\] \.fold-chev \{ transform: rotate\(-90deg\); \}/);
});

// ── os-follow-up: the kit's gaps ─────────────────────────────────────────────────────────────────────────────────
test("placement: above first (a composer at the bottom), beside (a side rail), each flipping when its side has no room", () => {
  const view = { width: 1000, height: 800 };
  const low = { left: 600, top: 700, right: 640, bottom: 732 };
  const above = placeNear(low, { width: 200, height: 150 }, view, "end", 4, 6, "above");
  assert.deepEqual(above, { left: 640 - 200, top: 700 - 4 - 150, maxHeight: 700 - 4 - 6, up: true }, "above it, right edges in line");
  const high = { left: 600, top: 40, right: 640, bottom: 72 };
  assert.equal(placeNear(high, { width: 200, height: 150 }, view, "start", 4, 6, "above").up, false, "no room above and more below: under it");
  assert.equal(placeNear(high, { width: 200, height: 150 }, view).up, false, "the default is unchanged");
  const rail = { left: 0, top: 500, right: 48, bottom: 540 };
  const beside = placeNear(rail, { width: 220, height: 200 }, view, "start", 4, 6, "beside");
  assert.deepEqual(beside, { left: 48 + 4, top: 500, maxHeight: 800 - 12, up: false }, "at its right, top edges in line");
  assert.equal(placeNear({ ...rail, top: 760, bottom: 790 }, { width: 220, height: 200 }, view, "start", 4, 6, "beside").top, 800 - 6 - 200, "pushed up to fit");
  assert.equal(placeNear({ left: 900, top: 100, right: 990, bottom: 130 }, { width: 220, height: 100 }, view, "start", 4, 6, "beside").left, 900 - 4 - 220, "no room at its right: at its left");
});

test("a shortcut's keys: the tooltip's glyphs read out as aria-keyshortcuts (⌘ is Meta on a Mac, Control elsewhere)", async () => {
  const ui = await load("/src/components/ui.tsx");
  assert.equal(ui.ariaKeys("⌘Z"), "Meta+Z Control+Z");
  assert.equal(ui.ariaKeys("⌘⇧Z"), "Shift+Meta+Z Control+Shift+Z", "modifiers in one order: Control, Alt, Shift, Meta");
  assert.equal(ui.ariaKeys("⌘F"), "Meta+F Control+F");
  assert.equal(ui.ariaKeys("Esc"), "Escape");
  assert.equal(ui.ariaKeys("⇧↵"), "Shift+Enter");
  assert.equal(ui.ariaKeys("⌫"), "Backspace");
  assert.equal(ui.ariaKeys("⌃⌥K"), "Control+Alt+K");
  assert.equal(ui.ariaKeys("whatever"), undefined, "what it can't read isn't announced");
  const icon = h("svg");
  const undo = await render(h(ui.IconButton, { label: "Undo", icon, keys: "⌘Z" }));
  assert.match(undo, /aria-label="Undo"/, "the name is the words alone");
  assert.match(undo, /title="Undo \(⌘Z\)"/, "the shortcut is in the tooltip");
  assert.match(undo, /aria-keyshortcuts="Meta\+Z Control\+Z"/);
  const find = await render(h(ui.Button, { title: "Search the text", keys: "⌘F" }, "Find"));
  assert.match(find, /title="Search the text \(⌘F\)"/);
  assert.match(find, /aria-keyshortcuts="Meta\+F Control\+F"/);
  assert.match(find, />Find<\/button>$/);
});

test("IconButton: round, and the transport size (xl); Tabs flush; FoldButton depth: a folder in a file list", async () => {
  const ui = await load("/src/components/ui.tsx");
  const icon = h("svg");
  assert.match(await render(h(ui.IconButton, { label: "Next", icon, size: "xl", round: true })), /class="icon-btn xl round"/);
  assert.match(css, /\.icon-btn\.xl \{ width: 52px; height: 52px; \}/);
  assert.match(css, /\.icon-btn\.round \{ border-radius: 50%; \}/);
  const tabs = await render(h(ui.Tabs, { value: "a", onChange: () => {}, label: "Lists", flush: true, items: [{ id: "a", label: "A" }] }));
  assert.match(tabs, /class="ptabs flush"/);
  assert.match(css, /\.ptabs\.flush \{ margin: 0; \}/);
  assert.match(css, /:is\(\.panel-head, ?\.modal-head\) > \.ptabs \{ margin: 0;/, "tabs right inside a panel's head");
  const dir = await render(h(ui.FoldButton, { open: false, onToggle: () => {}, label: "raw", count: 12, depth: 2 }));
  assert.match(dir, /^<button type="button" class="fold-btn tree" aria-expanded="false" style="--depth:2">/);
  assert.match(dir, /<span class="fold-label">raw<\/span><span class="fold-count">12<\/span><\/button>$/, "a row's words, not a section label");
  assert.match(css, /\.fold-btn\.tree \{ width: 100%; min-height: 30px; padding: 3px 10px 3px calc\(10px \+ var\(--depth, 0\) \* 16px\);/);
  assert.match(css, /\.list-row\.dense \{ min-height: 30px;[^}]*padding-left: calc\(10px \+ var\(--depth, 0\) \* 16px\);/, "its files: the dense row, a step further in");
});

test("Menu: a caret (a button that's only a menu), pressed, and a list read when it opens; SplitButton: an action and its menu", async () => {
  const ui = await load("/src/components/ui.tsx");
  const items = [{ label: "Heading 1", onClick: () => {} }];
  const caret = await render(h(ui.Menu, { label: "Paragraph style", caret: true, pressed: true, icon: h("svg", { "data-i": "p" }), items }));
  assert.match(caret, /^<button aria-haspopup="menu" aria-expanded="false" type="button" aria-label="Paragraph style" title="Paragraph style" aria-pressed="true" class="icon-btn on caret">/);
  assert.match(caret, /<svg data-i="p"><\/svg><svg[^>]*class="[^"]*caret-chev[^"]*"/, "its icon, then the small chevron");
  assert.match(await render(h(ui.Menu, { label: "Export", text: "Export", items: () => items })), /^<button aria-haspopup="menu" aria-expanded="false" type="button" class="btn">Export<\/button>$/, "a list read when it opens");
  const split = await render(h(ui.SplitButton, { label: "New slide", icon: h("svg"), onClick: () => {}, menuLabel: "Pick the new slide's layout", items }));
  assert.match(split, /^<span class="split-btn" role="group" aria-label="New slide"><button type="button" aria-label="New slide" title="New slide" class="icon-btn">/);
  assert.match(split, /<button aria-haspopup="menu" aria-expanded="false" type="button" aria-label="Pick the new slide&#x27;s layout" title="Pick the new slide&#x27;s layout" class="icon-btn split-arrow">/);
  assert.match(css, /\.split-btn \{/);
});

test("a password field: dots while typing, a named Show / Hide, never filled in by the browser unless asked", async () => {
  const ui = await load("/src/components/ui.tsx");
  const pw = await render(h(ui.PasswordInput, { value: "", onChange: () => {}, label: "The PDF's password" }));
  assert.match(pw, /^<span class="pw-field"><input class="input" type="password"/);
  assert.match(pw, /aria-label="The PDF&#x27;s password"/);
  assert.match(pw, /autoComplete="off"|autocomplete="off"/);
  assert.match(pw, /spellCheck="false"|spellcheck="false"/);
  assert.match(pw, /<button type="button" aria-label="Show the password" title="Show the password" aria-pressed="false" class="icon-btn">/);
  assert.match(await render(h(ui.PasswordInput, { value: "", onChange: () => {}, label: "New password", autoComplete: "new-password" })), /autoComplete="new-password"|autocomplete="new-password"/);
  assert.match(css, /\.pw-field \{/);
});

test("the pressed look is a quiet filled ground from the tokens; one side-panel width", () => {
  assert.match(css, /\.icon-btn\.on, \.icon-btn\[aria-pressed="true"\] \{ color: var\(--signal-text\); background: var\(--bg-4\); \}/);
  const root = css.slice(css.indexOf(":root {"), css.indexOf("\n}", css.indexOf(":root {")));
  assert.match(root, /--side-panel-w: 300px;/);
  assert.match(root, /--side-panel-w-wide: 420px;/);
  assert.match(css, /@media \(max-width: 1100px\) \{ :root \{ --side-panel-w: 280px; \} \}/);
  assert.match(css, /\.popover \{[^}]*max-width: calc\(100vw - 16px\); \}/, "a Popover never wider than the window (width=\"fit\")");
});
