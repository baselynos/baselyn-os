// The sidebar's groups (src/lib/nav-groups.ts): every area is behind exactly one button, nothing is lost, and a move
// keeps a family together. Settings' index (src/lib/settings-index.ts): every name it finds is really on that page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { familyOf, itemFor, moveFamily, NAV_GROUPS, navBar, noteView, opens, type NavRow } from "../src/lib/nav-groups.ts";
import { findSettings, SETTINGS_INDEX } from "../src/lib/settings-index.ts";

const row = (id: string, label = id[0].toUpperCase() + id.slice(1), hidden = false): NavRow => ({ id, label, hidden });
const TOP = ["command", "calendar", "projects", "agents", "messages", "content", "studio", "library", "files", "office", "finance", "jot", "memory", "pages", "music"];
const BOTTOM = ["browser", "vault", "help", "market", "settings"];
const rows = (hidden: string[] = []) => ({ top: TOP.map((id) => row(id, undefined, hidden.includes(id))), bottom: BOTTOM.map((id) => row(id, undefined, hidden.includes(id))) });
const ids = (list: { id: string }[]) => list.map((x) => x.id);

test("the bar: one button for areas that belong together, and every area behind exactly one", () => {
  const bar = navBar(rows(), { grouped: true });
  assert.deepEqual(ids(bar.top), ["command", "projects", "agents", "messages", "content", "files", "finance", "notes"]);
  assert.deepEqual(ids(bar.bottom), ["vault", "help", "market", "settings"]);
  assert.deepEqual(ids(bar.more), ["music", "browser"]);
  assert.deepEqual(ids(itemFor(bar, "library")!.views), ["files", "library", "office"], "tabs in the group's own order");
  const seen = [...bar.top, ...bar.bottom].flatMap((x) => ids(x.views)).concat(ids(bar.more)).sort();
  assert.deepEqual(seen, [...TOP, ...BOTTOM].sort());
  assert.deepEqual(bar.top.map((x) => x.key), ["1", "2", "3", "4", "5", "6", "7", "8"]);
});

test("a view is in one group at most", () => {
  const all = NAV_GROUPS.flatMap((g) => g.views);
  assert.equal(new Set(all).size, all.length);
});

test("one area showing is its own button; hidden areas leave the bar and stay in Settings' list", () => {
  const bar = navBar(rows(["memory", "pages", "files", "library", "office"]), { grouped: true });
  const notes = itemFor(bar, "jot")!;
  assert.deepEqual([notes.id, notes.label, notes.group], ["jot", "Jot", false]);
  assert.equal(itemFor(bar, "files"), null);
  const all = navBar(rows(["memory", "files", "library", "office"]), { grouped: true, all: true });
  assert.deepEqual(itemFor(all, "jot")!.views.map((v) => v.hidden), [false, true, false]);
  assert.equal(itemFor(all, "files")!.hidden, true);
  assert.equal(itemFor(all, "files")!.key, "", "nothing showing, no number");
});

test("off: a button for every area, as before", () => {
  const bar = navBar(rows(), { grouped: false });
  assert.deepEqual([ids(bar.top), ids(bar.bottom), bar.more], [TOP, BOTTOM, []]);
});

test("A–Z sorts by the button's own name, Command first", () => {
  const bar = navBar({ top: [...rows().top, ...rows().bottom], bottom: [] }, { grouped: true, alphabetical: true });
  assert.deepEqual(bar.top.map((x) => x.label), ["Command", "Agents", "Content", "Files", "Finance", "Help", "Market", "Messages", "Notes", "Projects", "Settings", "Vault"]);
});

test("a move takes the whole family, wherever its areas were, and loses nothing", () => {
  const at = { top: TOP, bottom: BOTTOM }, bar = navBar(rows(), { grouped: true });
  const notes = familyOf(itemFor(bar, "jot")!, true), content = familyOf(itemFor(bar, "content")!, true);
  const up = moveFamily(at, notes, { before: content });
  assert.deepEqual(up.top.slice(4, 10), ["messages", "jot", "memory", "pages", "content", "studio"]);
  const down = moveFamily(at, content, "other");
  assert.deepEqual(down.bottom.slice(0, 2), ["content", "studio"]);
  assert.equal(moveFamily(at, notes, "end").top.at(-1), "pages");
  for (const x of [up, down]) assert.deepEqual([...x.top, ...x.bottom].sort(), [...TOP, ...BOTTOM].sort());
  assert.deepEqual(familyOf(itemFor(navBar(rows(), { grouped: false }), "jot")!, false), ["jot"]);
});

test("a group opens the area you were in last, and stays where you are when you're already in it", () => {
  const files = itemFor(navBar(rows(), { grouped: true }), "files")!;
  assert.equal(opens(files), "files");
  noteView("office");
  assert.equal(opens(files), "office");
  assert.equal(opens(files, "library"), "library");
  assert.equal(opens(itemFor(navBar(rows(["office"]), { grouped: true }), "files")!), "files", "hidden since: the first");
});

const VIEWS = join(import.meta.dirname, "../src/views");
const SETTINGS = readFileSync(join(VIEWS, "settings.tsx"), "utf8");
test("Find a setting: every name is on screen in Settings, on a page that exists", () => {
  const src = readdirSync(VIEWS).filter((f) => /^(settings|realtime-voice-settings).*\.tsx$/.test(f)).map((f) => readFileSync(join(VIEWS, f), "utf8")).join("\n");
  const pages = [...SETTINGS.slice(SETTINGS.indexOf("const PAGES")).matchAll(/\{ id: "(\w+)", group: "(\w+)"/g)].map((m) => m[1]);
  assert.ok(pages.length >= 18); // (the Market left for a button of its own)
  for (const x of SETTINGS_INDEX) {
    assert.ok(pages.includes(x.page), `${x.label}: ${x.page} is a page`);
    const words = x.label.replace("&", "&amp;");
    assert.ok([x.label, words].some((w) => src.includes(`label="${w}"`) || src.includes(`title="${w}"`) || src.includes(`>${w}<`) || src.includes(`>${w} (`) || src.includes(`>${w}{`)), `“${x.label}” is a setting on screen`);
  }
});
test("Find a setting: names first, then other words; the owner's only for the owner", () => {
  const pages = [{ id: "appearance", label: "Appearance", where: "Look" }, { id: "voice", label: "Voice", where: "Crew and AI" }];
  assert.equal(findSettings("theme", pages)[0].label, "Theme");
  assert.equal(findSettings("dark", pages)[0].label, "Theme");
  assert.deepEqual(findSettings("voice", pages)[0], { label: "Voice", page: "voice", where: "Crew and AI", row: false });
  assert.equal(findSettings("quiet hours", pages).length, 0, "not on a page this person has");
  assert.ok(!findSettings("skin", pages, [], false).some((x) => x.label === "Skin Studio"));
  assert.deepEqual(findSettings("  ", pages), []);
});
