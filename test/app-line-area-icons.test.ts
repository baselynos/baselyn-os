// The phone's OS tab shows each place with the icon the OS itself draws for it (`Area.icon`, server/app-line/pages/icons.ts).
// The web UI keeps its own icon components, so this test keeps the two from drifting apart: it reads the web's source
// where each place's icon is drawn (the sidebar's CORE_VIEW_ICON in src/shell/Chrome.tsx, the Crew side panel rows,
// Rooms' and Channels' rows, Studio's MODES, an add-on's ui.tsx), turns each lucide component into its lucide name
// through lucide-react itself (a component's displayName is its real name in PascalCase, an alias's too), and fails when
// the table names another. It reads source text, the way test/addons.test.ts reads lib/store.tsx: the web's .tsx files
// don't load under node.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { ADDON_CLIENTS } from "../addons/client.ts";
import type { AddonClient } from "../src/lib/addon.ts";
import { AREA_ICONS, OWN_DRAWINGS, areaIcon } from "../server/app-line/pages/icons.ts";
import { PLACES } from "../server/app-line/pages/places.ts";
import { phone, type Phone } from "./phone-pages/demo.ts";

const REPO = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(REPO, path), "utf8");
const lucide: Record<string, { displayName?: string } | undefined> = createRequire(import.meta.url)("lucide-react");

/** Places that have no icon of their own on the OS's screens yet: the phone's picks (2026-12-12), sent so the OS is
 *  the one place the phone learns them from. When the OS draws one, move it out of here: it's then checked. */
const PICKS = new Set(["kitchen", "inbox", "review", "callDesk"]);
/** The OS's own drawings, by the component the web draws and the name the phone is sent. */
const OWN: Record<string, string> = { CalendarNavIcon: "bw-calendar" };

const pascal = (name: string) => name.split("-").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
const kebab = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([a-zA-Z])(\d)/g, "$1-$2").toLowerCase();

/** A file's lucide imports: the name used in the file → the icon's own lucide name (aliases resolved by lucide-react). */
function lucideNames(source: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const found of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"lucide-react"/g)) {
    for (const part of found[1].split(",").map((one) => one.trim()).filter((one) => one && !one.startsWith("type "))) {
      const [exported, local = exported] = part.split(/\s+as\s+/).map((one) => one.trim());
      const shown = lucide[exported]?.displayName;
      if (shown) out.set(local, kebab(shown));
    }
  }
  return out;
}
/** `name: Value` pairs inside `const NAME ... = { ... }` in a source. */
function pairs(source: string, constName: string, quoted: boolean): Map<string, string> {
  const block = source.match(new RegExp(`const ${constName}\\b[^=]*=\\s*\\{([^}]*)\\}`))?.[1];
  assert.ok(block, `${constName} is not where this test reads it`);
  return new Map([...block.matchAll(quoted ? /(\w+):\s*"(\w+)"/g : /(\w+):\s*(\w+)/g)].map((m) => [m[1], m[2]]));
}
/** The icon component drawn first after `anchor` in a source (a side panel row: its mode, then its icon). */
function iconAfter(source: string, anchor: string, file: string): string {
  const at = source.indexOf(anchor);
  assert.ok(at >= 0, `${file} no longer has ${anchor}`);
  const icon = source.slice(at, at + 400).match(/<([A-Z]\w*) size=/)?.[1];
  assert.ok(icon, `no icon after ${anchor} in ${file}`);
  return icon;
}

type Sources = { chrome: string; store: string; projects: string; agents: string; rooms: string; channels: string; studio: string };
const sources = (): Sources => ({
  chrome: read("src/shell/Chrome.tsx"), store: read("src/lib/store.tsx"), projects: read("src/lib/projects.tsx"),
  agents: read("src/views/agents.tsx"), rooms: read("src/views/rooms.tsx"), channels: read("src/views/channels.tsx"), studio: read("src/views/studio.tsx"),
});

/** Place id → the icon the OS's screens draw for it, as the phone would be sent it, and where it was read. */
function osIcons(src: Sources): Map<string, { icon: string; where: string }> {
  const out = new Map<string, { icon: string; where: string }>();
  const name = (local: string, file: string, names: Map<string, string>) => OWN[local] ?? names.get(local) ?? `(${local}: not a lucide icon ${file} imports)`;
  // the sidebar: a view's icon, for the place its switch is
  const chromeNames = lucideNames(src.chrome), viewFeature = pairs(src.store, "VIEW_FEATURE", true);
  for (const [view, local] of pairs(src.chrome, "CORE_VIEW_ICON", false)) {
    const place = viewFeature.get(view);
    if (!place) continue;
    // Projects: the owner's B folder on his own OS, lucide's folder-kanban anywhere else (src/lib/projects.tsx)
    const plainFolder = src.projects.match(/export const ProjectsIcon = stock\(BwProjectsIcon, (\w+)\)/)?.[1];
    const icon = local !== "ProjectsIcon" ? name(local, "Chrome.tsx", chromeNames)
      : plainFolder ? name(plainFolder, "projects.tsx", lucideNames(src.projects)) : "(ProjectsIcon is no longer stock(BwProjectsIcon, …))";
    out.set(place, { icon, where: `Chrome.tsx CORE_VIEW_ICON.${view}` });
  }
  // Crew's side panel rows, and the rows of Rooms and Channels
  const crewFeature = pairs(src.store, "CREW_FEATURE", true), agentNames = lucideNames(src.agents);
  for (const mode of ["usage", "recap", "skills", "approvals", "schedules"]) {
    const place = crewFeature.get(mode);
    assert.ok(place, `CREW_FEATURE has no ${mode}`);
    out.set(place, { icon: name(iconAfter(src.agents, `mode: "${mode}"`, "agents.tsx"), "agents.tsx", agentNames), where: `agents.tsx, the ${mode} row` });
  }
  out.set("rooms", { icon: name(iconAfter(src.rooms, `className="room-origin"`, "rooms.tsx"), "rooms.tsx", lucideNames(src.rooms)), where: "rooms.tsx" });
  out.set("channels", { icon: name(iconAfter(src.channels, "ch-row", "channels.tsx"), "channels.tsx", lucideNames(src.channels)), where: "channels.tsx, a channel's row" });
  // Studio's modes: the first mode for each switch (Motion's, not the Edit Bay's)
  const studioFeature = pairs(src.store, "STUDIO_FEATURE", true), studioNames = lucideNames(src.studio);
  for (const mode of src.studio.matchAll(/\{ id: "(\w+)", label: "[^"]*", Icon: (\w+)/g)) {
    const place = studioFeature.get(mode[1]);
    if (place && !out.has(place)) out.set(place, { icon: name(mode[2], "studio.tsx", studioNames), where: `studio.tsx MODES ${mode[1]}` });
  }
  return out;
}

/** Each disagreement between the table and the OS's screens, in words. */
function drift(table: Readonly<Record<string, string>>, src: Sources): string[] {
  const out: string[] = [];
  for (const [place, { icon, where }] of osIcons(src)) {
    if (!(PLACES as readonly string[]).includes(place)) continue;
    if (table[place] !== icon) out.push(`${place}: the OS draws ${icon} (${where}), the phone is sent ${table[place] ?? "nothing"}`);
  }
  return out;
}

/** The `{ … }` right after `key:` in a source (braces counted, so nested objects stay inside), or null. */
function objectAt(source: string, key: string): string | null {
  const start = source.search(new RegExp(`\\b${key}:\\s*\\{`));
  if (start < 0) return null;
  const open = source.indexOf("{", start);
  for (let i = open, depth = 0; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open, i + 1);
  }
  return null;
}
/** Each entry of an object literal's own level: key → the entry's text (`{ Main: …, Icon: … }`). */
function entries(object: string): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 1, depth = 0, key = "", from = -1; i < object.length - 1; i++) {
    const ch = object[i];
    if (depth === 0) { const m = object.slice(i).match(/^(\w+)\s*:\s*\{/); if (m) { key = m[1]; i += m[0].length - 2; continue; } }
    if (ch === "{") { if (depth++ === 0) from = i; }
    else if (ch === "}" && --depth === 0 && key) { out.set(key, object.slice(from, i + 1)); key = ""; }
  }
  return out;
}

/** The same for an add-on: its `icons` against the icon its ui.tsx gives each view, read from the ui's `views` object
 *  only (its `notify` or `tabs` may use the same keys with other icons). */
function addonDrift(client: AddonClient, ui: string): string[] {
  const out: string[] = [], names = lucideNames(ui);
  const places = new Set([...(client.views ?? []).flatMap((view) => view.feature ? [view.feature] : []), ...(client.crewModes ?? []).map((mode) => mode.feature), ...(client.familyTabs ?? []).map((tab) => tab.feature), ...(client.phonePlaces ?? [])]);
  const views = objectAt(ui, "views"), viewIcons = new Map([...(views ? entries(views) : [])].map(([id, entry]) => [id, entry.match(/\bIcon:\s*(\w+)/)?.[1]]));
  for (const [place, icon] of Object.entries(client.icons ?? {})) {
    if (!places.has(place)) out.push(`${client.id}: ${place} is not one of its phone places`);
    if (!OWN_DRAWINGS.includes(icon as never) && lucide[pascal(icon)]?.displayName !== pascal(icon)) out.push(`${client.id}: ${icon} is not a lucide icon's own name`);
  }
  for (const view of client.views ?? []) {
    const sent = view.feature ? client.icons?.[view.feature] : undefined;
    if (!sent) continue; // a place left out of `icons` sends none, and the phone picks
    const local = viewIcons.get(view.id), drawn = local ? names.get(local) : undefined;
    if (!drawn) out.push(`${client.id}: ${view.feature}: the icon its ui gives the ${view.id} view can't be read (${local ?? "no views entry"})`);
    else if (drawn !== sent) out.push(`${client.id}: ${view.feature}: its ui draws ${drawn}, the phone is sent ${sent}`);
  }
  return out;
}

/** An add-on's ui file, found by the folder whose client.ts has its id. */
function uiOf(id: string): string | null {
  for (const dir of readdirSync(join(REPO, "addons"), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const client = join(REPO, "addons", dir.name, "client.ts");
    if (!existsSync(client) || !readFileSync(client, "utf8").includes(`id: "${id}"`)) continue;
    for (const file of ["ui.tsx", "ui.ts"]) if (existsSync(join(REPO, "addons", dir.name, file))) return readFileSync(join(REPO, "addons", dir.name, file), "utf8");
  }
  return null;
}

test("every place the phone is shown has an icon name, and the table names nothing else", () => {
  const known = new Set<string>([...PLACES, "inbox"]);
  for (const place of known) assert.ok(AREA_ICONS[place], `${place} has no icon in server/app-line/pages/icons.ts`);
  for (const place of Object.keys(AREA_ICONS)) assert.ok(known.has(place), `${place} is in the icon table but is not a place`);
});

test("every name is a lucide icon's own name (never an alias) or one of the OS's own drawings", () => {
  for (const [place, icon] of Object.entries(AREA_ICONS)) {
    if (OWN_DRAWINGS.includes(icon as never)) continue;
    assert.equal(lucide[pascal(icon)]?.displayName, pascal(icon), `${place}: ${icon} is not a lucide icon by its own name`);
  }
});

test("the table and the OS's own screens name the same icon for every place", () => {
  const src = sources(), drawn = osIcons(src);
  assert.deepEqual(drift(AREA_ICONS, src), []);
  // every place is read from a screen, apart from the phone's picks (and a pick the OS has started drawing is checked)
  for (const place of PLACES) assert.ok(drawn.has(place) || PICKS.has(place), `${place}: this test doesn't know where the OS draws its icon`);
  for (const pick of PICKS) assert.ok(!drawn.has(pick) || AREA_ICONS[pick] === drawn.get(pick)!.icon, `${pick}`);
});

/** A small OS, written here, shaped like the real files: the self-checks below change it, not the real source. */
const FIXTURE: Sources = {
  chrome: `import { CalendarNavIcon } from "./CalendarNavIcon";\nimport { ProjectsIcon } from "../lib/projects";\nimport {\n  Bot, NotebookPen, Brain, type LucideIcon,\n} from "lucide-react";\nconst CORE_VIEW_ICON: Record<CoreViewId, LucideIcon> = {\n  calendar: CalendarNavIcon, projects: ProjectsIcon, jot: NotebookPen, memory: Brain, agents: Bot,\n};`,
  store: `const VIEW_FEATURE: Partial<Record<ViewId, FeatureKey>> = { calendar: "calendar", projects: "projects", jot: "jot", memory: "memory", agents: "crew" };\nconst CREW_FEATURE: Partial<Record<CrewMode, FeatureKey>> = { usage: "usage", recap: "recap", room: "rooms", channel: "channels", schedules: "schedules", approvals: "approvals", skills: "skills" };\nconst STUDIO_FEATURE: Record<string, FeatureKey> = { motion: "motion", bay: "motion", songs: "songs" };`,
  projects: `import { createLucideIcon, FolderKanban } from "lucide-react";\nexport const ProjectsIcon = stock(BwProjectsIcon, FolderKanban);`,
  agents: `import { BarChart3, CalendarClock, PartyPopper, ShieldCheck, Sparkles } from "lucide-react";\n<button onClick={() => d({ type: "crew", mode: "recap" })}>\n  <PartyPopper size={13} /> <span>Year Recap</span></button>\n<button onClick={() => d({ type: "crew", mode: "usage" })}>\n  <BarChart3 size={13} /> <span>AI usage</span></button>\n<button onClick={() => d({ type: "crew", mode: "skills" })}>\n  <Sparkles size={13} /> <span>Skills</span></button>\n<button onClick={() => d({ type: "crew", mode: "approvals" })}>\n  <ShieldCheck size={13} /> <span>Approvals</span></button>\n<button onClick={() => d({ type: "crew", mode: "schedules" })}>\n  <CalendarClock size={13} /> <span>Schedules</span></button>`,
  rooms: `import { MessagesSquare } from "lucide-react";\n<div className="room-origin">\n  <MessagesSquare size={13} className="dim" />`,
  channels: `import { Hash } from "lucide-react";\n<button className="row sub ch-row">\n  <Hash size={12} className="ch-hash" />`,
  studio: `import { Film, Mic, MonitorPlay, Music2 } from "lucide-react";\nconst MODES = [\n  { id: "motion", label: "Motion", Icon: Film, where: "" },\n  { id: "bay", label: "Edit Bay", Icon: MonitorPlay, where: "" },\n  { id: "songs", label: "Songs", Icon: Music2, where: "" },\n];`,
};
const FIXTURE_TABLE = { ...AREA_ICONS };

test("a changed icon on the OS's screens is caught: the sidebar, a Crew row, a Studio mode, Projects, the table", () => {
  assert.deepEqual(drift(FIXTURE_TABLE, FIXTURE), [], "the fixture starts in step");
  const jot = { ...FIXTURE, chrome: FIXTURE.chrome.replace("jot: NotebookPen", "jot: Brain") };
  assert.deepEqual(drift(FIXTURE_TABLE, jot), ["jot: the OS draws brain (Chrome.tsx CORE_VIEW_ICON.jot), the phone is sent notebook-pen"]);
  const skills = { ...FIXTURE, agents: FIXTURE.agents.replace("<Sparkles size={13} />", "<ShieldCheck size={13} />") };
  assert.deepEqual(drift(FIXTURE_TABLE, skills), ["skills: the OS draws shield-check (agents.tsx, the skills row), the phone is sent sparkles"]);
  const songs = { ...FIXTURE, studio: FIXTURE.studio.replace("Icon: Music2", "Icon: Mic") };
  assert.deepEqual(drift(FIXTURE_TABLE, songs), ["songs: the OS draws mic (studio.tsx MODES songs), the phone is sent music-2"]);
  const folder = { ...FIXTURE, projects: FIXTURE.projects.replaceAll("FolderKanban", "FolderOpen") };
  assert.deepEqual(drift(FIXTURE_TABLE, folder), ["projects: the OS draws folder-open (Chrome.tsx CORE_VIEW_ICON.projects), the phone is sent folder-kanban"]);
  assert.deepEqual(drift({ ...FIXTURE_TABLE, usage: "bar-chart" }, FIXTURE), ["usage: the OS draws chart-column (agents.tsx, the usage row), the phone is sent bar-chart"]);
});

test("Projects: the B folder on Bruce's own OS, lucide's folder-kanban anywhere else", () => {
  assert.equal(areaIcon("projects", true), "bw-projects");
  assert.equal(areaIcon("projects", false), "folder-kanban");
  assert.equal(areaIcon("jot", true), "notebook-pen");
  assert.equal(areaIcon("somethingNew", false), undefined);
  assert.equal(areaIcon("toString", false), undefined);
});

test("an add-on's icons are checked against its own ui.tsx", () => {
  for (const client of ADDON_CLIENTS as readonly AddonClient[]) {
    if (!client.icons) continue;
    const ui = uiOf(client.id);
    assert.ok(ui, `${client.id} has icons but no ui.tsx`);
    assert.deepEqual(addonDrift(client, ui), []);
  }
  // (main has no add-ons: a made-up one shows the check works)
  const ui = `import { FileSearch, type LucideIcon } from "lucide-react";\nexport default defineUi({ id: "finder", views: { finder: { Main: A, Side: B, Icon: FileSearch } } });`;
  const client: AddonClient = { id: "finder", views: [{ id: "finder", label: "Finder", place: "top", feature: "finder" } as never], phonePlaces: ["finderLine"], familyTabs: [{ id: "finderHome", label: "Finder", feature: "finderHome" }] };
  assert.deepEqual(addonDrift({ ...client, icons: { finder: "file-search", finderLine: "phone", finderHome: "house" } }, ui), []);
  assert.deepEqual(addonDrift({ ...client, icons: { finder: "search" } }, ui), ["finder: finder: its ui draws file-search, the phone is sent search"]);
  assert.deepEqual(addonDrift({ ...client, icons: { finder: "file-search", other: "bar-chart-3" } }, ui),
    ["finder: other is not one of its phone places", "finder: bar-chart-3 is not a lucide icon's own name"]);
  assert.deepEqual(addonDrift(client, ui), [], "an add-on with no icons sends none: the phone picks");
  // shaped like Comment Desk: the bell's `notify` entry has the view's key; only the `views` entry counts
  const desk = (sidebar: string, bell: string) => `import { ${[...new Set([sidebar, bell])].join(", ")} } from "lucide-react";\nexport default defineUi({\n  id: "desk",\n  views: { desk: { Main: DeskMain, Side: DeskSide, Icon: ${sidebar} } },\n  notify: { desk: { Icon: ${bell}, label: "Desk" } },\n});`;
  const deskClient: AddonClient = { id: "desk", views: [{ id: "desk", label: "Desk", place: "top", feature: "desk" } as never], icons: { desk: "message-circle-reply" } };
  assert.deepEqual(addonDrift(deskClient, desk("MessageCircleReply", "MessageCircleReply")), []);
  assert.deepEqual(addonDrift(deskClient, desk("Inbox", "MessageCircleReply")), ["desk: desk: its ui draws inbox, the phone is sent message-circle-reply"], "a change to the sidebar icon alone is caught");
  assert.deepEqual(addonDrift(deskClient, desk("MessageCircleReply", "Bell")), [], "the bell's icon is not the view's");
  // a declared view whose icon can't be read fails rather than passing quietly
  assert.deepEqual(addonDrift(deskClient, desk("MessageCircleReply", "Bell").replace(`import { MessageCircleReply, Bell }`, `import { Bell }`)),
    ["desk: desk: the icon its ui gives the desk view can't be read (MessageCircleReply)"]);
  assert.deepEqual(addonDrift(deskClient, `import { Bell } from "lucide-react";\nexport default defineUi({ id: "desk", notify: { desk: { Icon: Bell, label: "Desk" } } });`),
    ["desk: desk: the icon its ui gives the desk view can't be read (no views entry)"]);
});

let plain: Phone | undefined, bruce: Phone | undefined;
after(async () => { await plain?.stop(); await bruce?.stop(); });

test("os.areas sends each place's icon; Projects follows whose OS it is", async () => {
  plain = await phone();
  const rows = await plain.areas();
  assert.ok(rows.length > 5);
  for (const row of rows) assert.equal(row.icon, areaIcon(row.id, false), row.id);
  assert.equal(rows.find((row) => row.id === "projects")?.icon, "folder-kanban");
  bruce = await phone({ config: (cfg) => { cfg.instance = { ...cfg.instance, stock: true }; } });
  assert.equal((await bruce.areas()).find((row) => row.id === "projects")?.icon, "bw-projects");
});
