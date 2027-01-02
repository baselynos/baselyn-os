import type { messageCopy } from "./messages-forward-browser";
import type { ForwardSource } from "./outside-material.ts";
import { createContext, useCallback, useContext, useEffect, useReducer, type ReactNode } from "react";
import { isDemoMessage } from "./demo-mode";
import { has, INSTANCE, ME, SKIN, subscribeFeatures, VIEW_ONLY } from "./instance";
import { LOOK } from "./layout";
import { homeFirstAlphabeticalNav, seedAfter } from "./navigation";
import { inSpace } from "./answers";
import type { FeatureKey } from "./instance-defs";
import { homeOf, isSpace, spaceForView, tabForSpace, viewInSpace, type SpaceId } from "./spaces";
import { PREFS_KEY, VOICE_DEFAULTS, type VoicePrefs } from "./speech-text";
import { readAmount } from "./device/spoken";
import { placeInto, type AddonClient } from "./addon";
import { ADDON_CLIENTS } from "../../addons/client";
import { CORE_LINKS, inApp } from "./app-link";
import { navBar } from "./nav-groups";
import { isPhone } from "./viewport";
import { projectLinkOf } from "./connected-projects";
import { projectFilePath, WORKSPACE_INDEX } from "./project-shelf";

// the add-ons on this branch (addons/client.ts; none on main): their views and tab kinds join the core's below
const CLIENTS: readonly AddonClient[] = ADDON_CLIENTS;
type MessageHandoff = { file?: File; source: ForwardSource; watch?: ReturnType<typeof messageCopy> };
type AddonViewId = (typeof ADDON_CLIENTS)[number] extends infer C ? (C extends { views?: readonly { id: infer V }[] } ? V & string : never) : never;
export type AddonFinanceTab = (typeof ADDON_CLIENTS)[number] extends infer C ? (C extends { financeTabs?: readonly { id: infer T }[] } ? T & string : never) : never;
type AddonCrewMode = (typeof ADDON_CLIENTS)[number] extends infer C ? (C extends { crewModes?: readonly { id: infer M }[] } ? M & string : never) : never;
type AddonTabKind = (typeof ADDON_CLIENTS)[number] extends infer C ? (C extends { tabKinds?: readonly { kind: infer K }[] } ? K & string : never) : never;
const ADDON_VIEWS = CLIENTS.flatMap((c) => c.views ?? []);
const ADDON_TAB_KINDS = CLIENTS.flatMap((c) => c.tabKinds ?? []).map((k) => k.kind); // kept when the tabs are restored

export type ViewId = AddonViewId | CoreViewId;
/** The views every OS's code has (an add-on's are on top of these). */
export type CoreViewId = "command" | "calendar" | "projects" | "jot" | "memory" | "agents" | "content" | "studio" | "library" | "artifacts" | "files" | "office" | "finance" | "browser" | "vault" | "settings" | "school" | "pages" | "music" | "family" | "help" | "messages" | "market";
// What the Crew view shows: the roster grid, a chat, AI usage, a room, Search, Schedules, Approvals, or an add-on's page.
export type CrewMode = AddonCrewMode | "roster" | "chat" | "usage" | "recap" | "room" | "channel" | "search" | "schedules" | "approvals" | "skills" | "saved" | "updates" | "agents";
// A switched-off area (Settings → Features, lib/instance.ts) isn't anywhere: no view, no tab, no Crew page, no deep
// link. The switches can change while the page is open, so these are asked each time, never kept.
const VIEW_FEATURE: Partial<Record<ViewId, FeatureKey>> = { calendar: "calendar", projects: "projects", jot: "jot", memory: "memory", agents: "crew", content: "content", studio: "studio", library: "library", artifacts: "artifacts", files: "files", office: "office", finance: "finance", browser: "web", vault: "vault", school: "school", pages: "pages", music: "music", family: "family", messages: "messages", market: "market" };
const CREW_FEATURE: Partial<Record<CrewMode, FeatureKey>> = { usage: "usage", recap: "recap", room: "rooms", channel: "channels", search: "crewSearch", schedules: "schedules", approvals: "approvals", skills: "skills", saved: "content", updates: "channels" };
const TAB_FEATURE: Partial<Record<TabKind, FeatureKey>> = { agent: "crew", project: "content", file: "files", invoice: "finance", igpost: "content", bwproject: "projects", office: "office", page: "pages" };
// an add-on's views and tab kinds need the switches it names (addons/client.ts)
Object.assign(VIEW_FEATURE, Object.fromEntries(ADDON_VIEWS.filter((v) => v.feature).map((v) => [v.id, v.feature])));
Object.assign(CREW_FEATURE, Object.fromEntries(CLIENTS.flatMap((c) => c.crewModes ?? []).map((m) => [m.id, m.feature])));
Object.assign(TAB_FEATURE, Object.fromEntries(CLIENTS.flatMap((c) => c.tabKinds ?? []).filter((k) => k.feature).map((k) => [k.kind, k.feature])));
const STUDIO_FEATURE: Record<string, FeatureKey> = { tools: "imageTools", voice: "voice", motion: "motion", bay: "motion", songs: "songs", video: "video" };
// a viewer (a team space's view-only sign-in) gets only the views built to be read without changing anything
const VIEWER_VIEWS = new Set<ViewId>([...ADDON_VIEWS.filter((v) => v.viewer).map((v) => v.id as ViewId)]);
// Calendar, Messages and the Market are owner-only (their routes answer the owner only)
export const viewOn = (id: ViewId) => ((id !== "calendar" && id !== "messages" && id !== "market") || ME.role === "owner") && (!VIEW_ONLY || VIEWER_VIEWS.has(id)) && (!VIEW_FEATURE[id] || has(VIEW_FEATURE[id]!));
/** Where the OS opens: Command, or the first view this sign-in has (a viewer has no Command). */
const home = (): ViewId => (viewOn("command") ? "command" : (allViews()[0]?.id ?? "command"));
export const crewOn = (m: CrewMode) => !CREW_FEATURE[m] || has(CREW_FEATURE[m]!);
const tabOn = (t: { kind: TabKind; view: ViewId }) => viewOn(t.view) && (!TAB_FEATURE[t.kind] || has(TAB_FEATURE[t.kind]!));
export const studioOn = (m: string) => !STUDIO_FEATURE[m] || has(STUDIO_FEATURE[m]);
/** Where "Roster" goes: a phone's own page of agents, or Crew's Agents tab on a computer. ("roster" there is only Crew's
 *  first page, a new chat.) */
export const rosterMode = (): CrewMode => (typeof matchMedia === "function" && !isPhone() ? "agents" : "roster");
const LINK_CREW: CrewMode[] = [...CLIENTS.flatMap((c) => c.crewModes ?? []).filter((m) => m.link).map((m) => m.id as CrewMode), "roster", "chat", "usage", "recap", "channel", "search", "schedules", "approvals", "skills", "saved", "updates", "agents"];
// Crew → Search: the query, which agent (or "rooms") it's narrowed to, the conversation open, and the message to start at
export type CrewSearch = { q: string; scope: string; open: string | null; focus: number | "last" | null };
export type TabKind = AddonTabKind | "view" | "agent" | "project" | "file" | "invoice" | "igpost" | "bwproject" | "office" | "page"; // "project" = a video; "bwproject" = a Projects page; "office" = a document in its editor (src/office)
// What the Content view shows (projects open in their own tabs).
export type ContentMode = "today" | "youtube" | "x" | "instagram" | "ideas" | "digest" | "boards" | "assets" | "storage";
export type Tab = { id: string; kind: TabKind; title: string; view: ViewId; payload?: any; demo?: boolean; from?: string }; // demo: opened in demo mode (shown only then); from: what it was opened from (its Back)
// What the Jot view lists (views/jot.tsx); "archive" is done tasks, "phones" the share-key + Shortcut setup page.
export type JotMode = "all" | "task" | "dont-forget" | "remind" | "clip" | "note" | "archive" | "phones";
export const JOT_MODES: JotMode[] = ["all", "task", "dont-forget", "remind", "clip", "note", "archive", "phones"];

const TOP: { id: ViewId; label: string; key: string }[] = [
  { id: "command", label: "Command", key: "1" },
  { id: "calendar", label: "Calendar", key: "" },
  { id: "projects", label: "Projects", key: "" }, // a client, a venture or the owner himself: the scope the whole OS can be in (lib/projects.tsx)
  { id: "agents", label: "Crew", key: "2" }, // roster, chats, Usage and an add-on's pages (was Agents + Comms + Missions)
  { id: "messages", label: "Messages", key: "" }, // sealed chat with another person on their own OS (views/messages); off unless the `messages` feature is on, the owner's only
  { id: "content", label: "Content", key: "3" },
  { id: "studio", label: "Studio", key: "4" },
  { id: "library", label: "Library", key: "5" },
  { id: "artifacts", label: "Artifacts", key: "" }, // what the crew makes to play with, try and pick from (src/artifacts)
  { id: "files", label: "Files", key: "6" },
  { id: "office", label: "Office", key: "" }, // documents, spreadsheets, presentations and PDFs (src/office); hidden while the Office switch is off
  { id: "finance", label: "Finance", key: "7" },
  { id: "jot", label: "Jot", key: "8" }, // quick notes, tasks, reminders and the phones' clipboard
  { id: "memory", label: "Memory", key: "" }, // shared Obsidian-compatible Markdown notes broken down by AI
  { id: "family", label: "Family", key: "" }, // the Family calendar month and Otto's outing ideas (views/family); only when a Family calendar is configured
  { id: "school", label: "School", key: "" }, // classes and assignments from Canvas (views/school); off unless the `school` feature is on
  { id: "music", label: "Music", key: "" }, // songs from YouTube as tagged MP3s (views/music); off unless the `music` feature is on
  { id: "pages", label: "Pages", key: "" }, // Notion-style pages and databases (views/pages); off unless the `pages` feature is on
];
// an add-on's views go after the core view each names (no ⌘ number)
const addonPlaced = (place: "top" | "bottom") => ADDON_VIEWS.filter((v) => v.place === place).map((v) => ({ id: v.id as ViewId, label: v.label, key: "", after: v.after }));
placeInto(TOP, addonPlaced("top"), (v) => v.id);
// a layout template can name Command its own way ("Home", say); the literal above stays "Command", which Help's tests read
TOP.find((v) => v.id === "command")!.label = LOOK.homeLabel;
// shown in the bottom group of the activity bar (no ⌘ number)
// "browser" is the Web view: the self-hosted sites directory + the streamed Chrome (was Browser + Services)
// "help" is Help: "Where do I…?" answers, click by click, with the how-to videos (views/help); on every OS, in every space
const BOTTOM: { id: ViewId; label: string }[] = [{ id: "browser", label: "Web" }, { id: "vault", label: "Vault" }, { id: "help", label: "Help" }, { id: "market", label: "Market" }, { id: "settings", label: "Settings" }];
placeInto(BOTTOM, addonPlaced("bottom").map(({ key: _key, ...v }) => v), (v) => v.id);
const EVERY_VIEW = [...TOP, ...BOTTOM.map((v) => ({ ...v, key: "" }))];
const labelOf = (id: ViewId) => EVERY_VIEW.find((v) => v.id === id)?.label ?? "";
/** The views this OS has right now: the top group, the bottom group, and both. */
export const views = () => TOP.filter((v) => viewOn(v.id));
export const bottomViews = () => BOTTOM.filter((v) => viewOn(v.id));
export const allViews = () => EVERY_VIEW.filter((v) => viewOn(v.id));

// ── Preferences (Settings view). Stored apart from the layout so a layout reset keeps them. ──
export type Prefs = {
  theme: "dark" | "light" | "system";
  density: "comfortable" | "compact";
  motion: "full" | "reduce";
  clock: "24h" | "12h";
  statusBar?: boolean; // the thin bar at the bottom, always on (off: only when something's wrong)
  startView: "last" | ViewId;
  navSort: "custom" | "alphabetical";
  navGrouped: boolean; // areas that belong together share a button (lib/nav-groups.ts); off: a button for every area
  navTop: ViewId[]; navBottom: ViewId[]; navHidden: ViewId[]; // activity bar order + hidden icons
  fitSmallIpad: boolean; // Settings → Appearance → Fit more on a small iPad (lib/ipad-fit.ts; read before the first paint too)
  crewSteps?: "shown" | "hidden"; // Crew chat: whether a reply still being written shows its steps (a click on its line, views/chat-steps.tsx)
} & VoicePrefs; // voice mode (lib/speech-text.ts): off until turned on in this browser
// an install can name the sidebar's starting order (config instance.nav): those first, the rest as they come
const NAV = INSTANCE.nav.filter((id): id is ViewId => EVERY_VIEW.some((v) => v.id === id));
export const DEFAULT_PREFS: Prefs = {
  theme: SKIN?.defaultTheme ?? "dark", density: "comfortable", motion: "full", clock: "24h", startView: "last", // a skin can be light-first
  navSort: INSTANCE.navSort ?? "custom",
  navGrouped: true,
  navTop: [...NAV, ...TOP.map((v) => v.id).filter((id) => id !== "calendar" && !NAV.includes(id))],
  navBottom: BOTTOM.map((v) => v.id).filter((id) => !NAV.includes(id)), navHidden: [],
  fitSmallIpad: true,
  ...VOICE_DEFAULTS,
};
// what was saved for voice mode, or its default where it isn't something the page knows (an old or hand-edited value)
const voiceChecked = (p: Prefs): Prefs => {
  const { voiceName: _n, voiceSpeed: _s, ...rest } = p as Prefs & { voiceName?: unknown; voiceSpeed?: unknown }; // (kept per person on the server now)
  return { ...rest, readAmount: readAmount(p.readAmount), voiceMode: (["off", "button", "auto"] as const).includes(p.voiceMode) ? p.voiceMode : VOICE_DEFAULTS.voiceMode };
};
function loadPrefs(): Prefs {
  try { return voiceChecked({ ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") }); } catch { return DEFAULT_PREFS; }
}

// The activity bar in the user's order: saved order first, then any view added since, never an unknown id.
// Settings can't be hidden (it's how you get icons back).
// With a space (and Spaces on), only that space's views: the sidebar, ⌘1–9 and the phone's tab bar show one space at a time.
// Without one (Settings → Sidebar, the palette), every view.
export function navGroups(p: Prefs, space?: SpaceId | null) {
  const known = new Set<ViewId>(allViews().map((v) => v.id));
  const seen = new Set<ViewId>();
  const clean = (ids: ViewId[]) => ids.filter((id) => known.has(id) && !seen.has(id) && (seen.add(id), true));
  // Calendar goes under Command; what the layout adds (none on the standard one) goes under Files, unless it was hidden
  const withCalendar = seedAfter({ top: p.navTop, bottom: p.navBottom }, viewOn("calendar") ? ["calendar"] : [], "command");
  const withFiles = seedAfter(withCalendar, (LOOK.navAfterFiles as ViewId[]).filter((id) => viewOn(id) && !p.navHidden.includes(id)), "files");
  const bar = seedAfter(withFiles, viewOn("market") ? ["market"] : [], "help"); // (a bar arranged before there was a Market: under Help, over Settings)
  const top = clean(bar.top), bottom = clean(bar.bottom);
  for (const v of views()) if (!seen.has(v.id)) { top.push(v.id); seen.add(v.id); }
  for (const v of bottomViews()) if (!seen.has(v.id)) { bottom.push(v.id); seen.add(v.id); }
  const hidden = new Set<ViewId>(p.navHidden.filter((id) => id !== "settings"));
  const label = labelOf;
  const fits = (id: ViewId) => !space || !has("spaces") || viewInSpace(id, space);
  const topIds = top.filter(fits), bottomIds = bottom.filter(fits);
  if (p.navSort === "alphabetical") {
    const rows = homeFirstAlphabeticalNav([...topIds, ...bottomIds].map((id) => ({ id, label: label(id), hidden: hidden.has(id) })));
    let key = 0;
    return { top: rows.map((v) => ({ ...v, key: !v.hidden && ++key <= 9 ? String(key) : "" })), bottom: [] };
  }
  // a space's home view leads its sidebar (Family in Family, Projects in School), wherever it sits in the whole order
  const lead = space && has("spaces") ? homeOf(space, (v) => topIds.includes(v as ViewId)) as ViewId : null;
  if (lead && topIds.includes(lead)) topIds.splice(0, topIds.length, lead, ...topIds.filter((id) => id !== lead));
  const shown = topIds.filter((id) => !hidden.has(id));
  return {
    top: topIds.map((id) => ({ id, label: label(id), hidden: hidden.has(id), key: shown.indexOf(id) >= 0 && shown.indexOf(id) < 9 ? String(shown.indexOf(id) + 1) : "" })),
    bottom: bottomIds.map((id) => ({ id, label: label(id), hidden: hidden.has(id), key: "" })),
  };
}

/** The sidebar's buttons: the areas above, with the ones that belong together behind one button (lib/nav-groups.ts). */
export const navItems = (p: Prefs, space?: SpaceId | null, all = false) =>
  navBar<ViewId>(navGroups(p, space), { grouped: p.navGrouped !== false, alphabetical: p.navSort === "alphabetical", all });

type State = {
  view: ViewId; tabs: Tab[]; active: string;
  sideOpen: boolean; sideW: number; bottomOpen: boolean; bottomH: number; bottomMax: boolean;
  demo: boolean; palette: boolean; activeTerm: string | null;
  studioDraft: { prompt: string; preset: string; aspect: string; saveTo?: string; refs?: string[]; nonce: number } | null;
  studioRef: { path: string; nonce: number } | null; // a picture's Reference (the lightbox): added to Images' references, the prompt kept
  // Studio's four modes; Image tools can be opened on a tool and/or a Library image (side panel, lightbox);
  // Motion shows one job (motionJob) or, with none picked, the list and the "make a new one" composer
  studioMode: "generate" | "tools" | "voice" | "motion" | "bay" | "songs" | "video"; studioTool: string; studioToolSrc: { path: string; nonce: number } | null; motionJob: string | null;
  libraryFolder: string; contentMode: ContentMode; jotMode: JotMode; jotOpen: boolean; servicesGroup: string; crewMode: CrewMode; crewRoom: string | null; crewChannel: string | null;
  // Messages: the person open (their link's id), "new" for Add a person, or null for the list
  messagesPerson: string | null; webMode: "sites" | "browser" | "agent"; toast: { text: string; alert?: boolean; at: number; action?: ToastAction } | null;
  financeTab: AddonFinanceTab | "new-invoice" | "new-quote" | "plan" | "overview" | "accounts" | "transactions" | "bills" | "invoices" | "quotes" | "import"; financeRev: number;
  commsProfile: string; commsSession: string | null;
  crewSearch: CrewSearch;
  // the find bar Search leaves on a chat or room it opened: target is "comms:<profile>:<session>" or "room:<id>"
  crewFind: { q: string; target: string } | null;
  // Files side panel, remembered per workspace (by name, so a reordered config doesn't swap them): the one picked,
  // which folders are expanded, and where new notes/uploads go
  files: { ws: string; open: Record<string, string[]>; target: Record<string, string> };
  crewDraft: { profile: string; text: string; send: boolean; nonce: number; fromMessages?: MessageHandoff } | null;
  // where a notification link points inside a view: a Schedules job to open ("hermes/default.<id>"), a Settings section
  schedFocus: { key: string; nonce: number } | null;
  settingsPage: string; // which Settings page is open (views/settings.tsx knows the ids and takes the old section names too)
  // School: the assignment (or list: "today", "week", "upcoming", "overdue", "done") a notification or the calendar points at
  schoolFocus: { id: string; nonce: number } | null;
  // Family: the idea (its id) or day ("YYYY-MM-DD") a notification or the clock calendar points at
  familyFocus: { id: string; nonce: number } | null;
  // Government: the card (its id) a link or the clock calendar points at
  // Leads: the page a link points at ("businesses", "federal", "teaming", "recompete", "watch", "runs") or one business
  // ("business:<key>")
  // what an add-on's link (addons/client.ts `links`, "/?<key>=<what>") asked its view to open, by the link's key
  addonFocus: Record<string, { id: string; nonce: number }>;
  // Help: the answer open (a topic id from lib/help-topics.ts) and the words in its search box
  helpTopic: string | null; helpQuery: string;
  prefs: Prefs;
  // Projects: the one the whole OS is scoped to (null = the whole OS, "Bruce Works · everything"); the projects unticked in the Library
  // (their assets stay out of All assets); and the project a new Crew conversation starts in
  project: string | null; libraryHide: string[]; crewNewProject: string | null;
  // demo mode: the real tabs (a project, a file, an invoice…) and the real scope, waiting off screen until it's off again
  parked: { tabs: Tab[]; project: string | null } | null;
  // Spaces (lib/spaces.ts): the one open (its views are the sidebar and the tab strip) and the tab each was last on
  space: SpaceId; spaceTabs: Partial<Record<SpaceId, string>>; spacesRev: number;
};

type Action =
  | { type: "view"; view: ViewId; toggle?: boolean }
  | { type: "open"; tab: Tab }
  | { type: "close"; id: string }
  | { type: "retitle"; id: string; title: string } // a tab's title changed (a page renamed) without switching to it
  | { type: "activate"; id: string }
  | { type: "side"; open?: boolean; w?: number }
  | { type: "bottom"; open?: boolean; h?: number; max?: boolean }
  | { type: "demo"; on?: boolean }
  | { type: "palette"; open: boolean }
  | { type: "term"; id: string | null }
  | { type: "studioDraft"; draft: Omit<NonNullable<State["studioDraft"]>, "nonce"> }
  | { type: "studioRef"; path: string }
  | { type: "studioTools"; mode?: "generate" | "tools" | "voice" | "motion" | "bay" | "songs" | "video"; tool?: string; src?: string }
  | { type: "studioMotion"; id: string | null }
  | { type: "studioBay"; id: string | null }
  | { type: "libraryFolder"; folder: string }
  | { type: "filesWs"; ws: string }
  | { type: "filesToggle"; ws: string; path: string }
  | { type: "filesTarget"; ws: string; path: string }
  | { type: "contentMode"; mode: ContentMode }
  | { type: "jotMode"; mode: JotMode }
  | { type: "jot"; open: boolean }
  | { type: "servicesGroup"; group: string }
  | { type: "crew"; mode: CrewMode }
  | { type: "crewRoom"; id: string }
  | { type: "crewChannel"; id: string | null }
  | { type: "messagesPerson"; id: string | null }
  | ({ type: "crewSearch" } & Partial<CrewSearch>)
  | { type: "crewFind"; find: State["crewFind"] }
  | { type: "web"; mode: "sites" | "browser" | "agent" }
  | { type: "toast"; text: string | null; alert?: boolean; action?: ToastAction }
  | { type: "financeTab"; tab: State["financeTab"] }
  | { type: "settingsPage"; page: string }
  | { type: "help"; topic?: string | null; q?: string } // open Help (on one answer, or with a search)
  | { type: "financeRev" }
  | { type: "comms"; profile?: string; session?: string | null; /** the project the new chat starts in (none: an ordinary one) */ project?: string | null }
  | { type: "crewDraft"; profile: string; text: string; send?: boolean; fromMessages?: MessageHandoff }
  | { type: "crewDraftDone" }
  | { type: "link"; url: string }
  | { type: "prefs"; prefs: Partial<Prefs> }
  | { type: "project"; id: string | null }
  | { type: "libraryHide"; ids: string[] }
  | { type: "projectChat"; project: string | null; profile?: string }
  | { type: "features" } // a switch changed (lib/instance.ts): close what's no longer there
  | { type: "space"; id: SpaceId } // open a space: back on the tab it was on, else its home view
  | { type: "spacesChanged" }; // Settings → Spaces changed which tabs a space shows: draw again, and leave a tab that went

const viewTab = (v: ViewId): Tab => ({ id: `view:${v}`, kind: "view", view: v, title: labelOf(v) });

const KEY = "bwos.layout.v1";
function initial(): State {
  const base: State = {
    view: home(), tabs: [viewTab(home())], active: `view:${home()}`,
    sideOpen: true, sideW: 264, bottomOpen: false, bottomH: 300, bottomMax: false,
    demo: has("demo") && new URLSearchParams(location.search).has("demo"), palette: false, activeTerm: null,
    studioDraft: null, studioRef: null, studioMode: "generate", studioTool: "resize", studioToolSrc: null, motionJob: null, libraryFolder: "", contentMode: "today", jotMode: "all", jotOpen: false, servicesGroup: "", crewMode: "roster", crewRoom: null, crewChannel: null, messagesPerson: null, webMode: "sites", toast: null,
    financeTab: "plan", financeRev: 0, commsProfile: INSTANCE.agentProfile, commsSession: null, crewDraft: null, schedFocus: null, settingsPage: "appearance", addonFocus: {}, schoolFocus: null, familyFocus: null, helpTopic: null, helpQuery: "", prefs: loadPrefs(),
    crewSearch: { q: "", scope: "", open: null, focus: null }, crewFind: null,
    files: { ws: "", open: {}, target: {} },
    ...loadScope(), parked: null, space: "work", spaceTabs: {}, spacesRev: 0,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (saved) {
      const RETIRED: Record<string, ViewId> = { comms: "agents", services: "browser", missions: "agents" }; // merged views (2026-09-28)
      const tabs = (saved.tabs as (Omit<Tab, "kind"> & { kind: string })[])
        // episode tabs (the old OP-NN pipeline) are project tabs now; migrated projects keep their ids
        .map((t) => (t.kind === "episode" ? { ...t, id: `project:${t.payload?.id}`, kind: "project" } : t) as Tab)
        .map((t) => (RETIRED[t.view] ? (t.kind === "view" ? viewTab(RETIRED[t.view]) : { ...t, view: RETIRED[t.view] }) : t)) // e.g. an add-on's tasking tabs now live under Crew
        .filter((t, i, all) => all.findIndex((x) => x.id === t.id) === i)
        .filter((t) => ["view", "agent", "project", "file", "invoice", "igpost", "bwproject", "office", ...ADDON_TAB_KINDS].includes(t.kind) && (t.kind !== "view" || EVERY_VIEW.some((v) => v.id === t.view)))
        .map((t) => (t.kind === "view" ? viewTab(t.view) : t)); // current labels (Agents → Crew, Browser → Web)
      const kept = tabs.length ? tabs : base.tabs;
      const view: ViewId = RETIRED[saved.view] ?? (EVERY_VIEW.some((v) => v.id === saved.view) ? saved.view : base.view);
      const active = kept.some((t) => t.id === saved.active) ? saved.active : kept.some((t) => t.id === `view:${view}`) ? `view:${view}` : kept[0].id;
      const restored: State = { ...base, ...saved, view, active, tabs: kept, crewMode: saved.crewMode ?? (saved.view === "comms" || saved.crewRoster === false ? "chat" : "roster"), demo: base.demo || !!saved.demo, files: { ...base.files, ...(saved.files && typeof saved.files === "object" ? saved.files : {}) }, palette: false, jotOpen: false, jotMode: (JOT_MODES as string[]).includes(saved.jotMode) ? saved.jotMode : "all", toast: null, studioDraft: null, studioRef: null, studioToolSrc: null, crewDraft: null, prefs: base.prefs,
        crewSearch: { ...base.crewSearch, ...(saved.crewSearch && typeof saved.crewSearch === "object" ? saved.crewSearch : {}), focus: null }, crewFind: null, schedFocus: null, settingsPage: typeof saved.settingsPage === "string" ? saved.settingsPage : base.settingsPage, addonFocus: {}, schoolFocus: null, familyFocus: null, helpTopic: typeof saved.helpTopic === "string" ? saved.helpTopic : null, helpQuery: "",
        messagesPerson: typeof saved.messagesPerson === "string" && (saved.messagesPerson === "new" || /^[A-Za-z0-9_-]{16,64}$/.test(saved.messagesPerson)) ? saved.messagesPerson : null,
        parked: saved.parked && Array.isArray(saved.parked.tabs) ? saved.parked : null,
        space: isSpace(saved.space) ? saved.space : "work", spaceTabs: saved.spaceTabs && typeof saved.spaceTabs === "object" ? saved.spaceTabs : {}, spacesRev: 0 };
      return startSpace(startAt(settleFeatures(settleDemo(restored))));
    }
  } catch {}
  return startSpace(startAt(settleFeatures(settleDemo(base))));
}

// What's open has to be something this OS has: a tab, a Crew page, a Studio mode, the terminal or the scope of an area
// that's switched off goes away (the data behind it isn't touched). Runs at start-up and whenever a switch changes.
function settleFeatures(s: State): State {
  const next = s.demo && !has("demo") ? switchDemo(s, false) : s;
  const tabs = next.tabs.filter(tabOn);
  const kept = tabs.length ? tabs : [viewTab(home())];
  const active = kept.find((t) => t.id === next.active) ?? kept.find((t) => t.id === `view:${next.view}`) ?? kept[kept.length - 1];
  const changed = kept.length !== next.tabs.length || active.id !== next.active || !crewOn(next.crewMode) || !studioOn(next.studioMode)
    || (next.bottomOpen && !has("terminal")) || (next.jotOpen && !has("jot")) || (!!next.project && !has("projects"));
  if (!changed) return next;
  return {
    ...next, tabs: kept, active: active.id, view: active.view,
    crewMode: crewOn(next.crewMode) ? next.crewMode : "roster", studioMode: studioOn(next.studioMode) ? next.studioMode : "generate",
    bottomOpen: next.bottomOpen && has("terminal"), bottomMax: next.bottomMax && has("terminal"), jotOpen: next.jotOpen && has("jot"),
    project: has("projects") ? next.project : null, crewNewProject: has("projects") ? next.crewNewProject : null,
  };
}

// Demo mode shows only view tabs and the tabs opened while it's on. Turning it on parks the real tabs and the real
// scope (their titles are client names, file names, invoice numbers); turning it off brings them back and drops the
// demo ones. Everything else that points at one real thing (a folder, a chat, a room, a job, a search) starts over.
const isDemoId = (id: string | null) => !!id && id.startsWith("demo-");
function settleDemo(s: State): State {
  const stray = s.tabs.filter((t) => t.kind !== "view" && !!t.demo !== s.demo);
  const realScope = s.demo && s.project && !isDemoId(s.project) ? s.project : null;
  if (!stray.length && !realScope && !(!s.demo && isDemoId(s.project))) return s;
  const tabs = s.tabs.filter((t) => !stray.includes(t));
  const parked = s.demo ? { tabs: [...(s.parked?.tabs ?? []), ...stray], project: realScope ?? s.parked?.project ?? null } : s.parked;
  return withActive({ ...s, tabs, parked, project: realScope || (!s.demo && isDemoId(s.project)) ? null : s.project });
}
function withActive(s: State): State {
  if (s.tabs.some((t) => t.id === s.active)) return s;
  const t = viewTab(s.view);
  return { ...s, tabs: s.tabs.some((x) => x.id === t.id) ? s.tabs : [...s.tabs, t], active: t.id };
}
function switchDemo(s: State, on: boolean): State {
  const views = s.tabs.filter((t) => t.kind === "view");
  const back = on ? [] : (s.parked?.tabs ?? []).filter((t) => !views.some((v) => v.id === t.id));
  const view = s.tabs.find((t) => t.id === s.active)?.view ?? s.view;
  return withActive({
    ...s, demo: on, view, tabs: [...views, ...back],
    parked: on ? { tabs: [...(s.parked?.tabs ?? []), ...s.tabs.filter((t) => t.kind !== "view" && !t.demo)], project: s.parked?.project ?? s.project } : null,
    project: on ? null : s.parked?.project ?? null, crewNewProject: null,
    libraryFolder: "", commsSession: null, crewRoom: null, crewChannel: null, messagesPerson: null, crewMode: s.crewMode === "room" || s.crewMode === "channel" ? "roster" : s.crewMode, crewSearch: { q: "", scope: "", open: null, focus: null }, crewFind: null,
    motionJob: null, studioDraft: null, studioRef: null, studioToolSrc: null, crewDraft: null, activeTerm: null, schedFocus: null,
    toast: { text: on ? "Demo mode on — everything on screen is made up" : "Demo mode off — back to your real data", at: Date.now() },
  });
}

// Links into a view, from a notification (the bell, a banner, a push tapped on a phone), the Android share target's
// bounce and the app shortcut: "?jot=remind", "?crew=chat&profile=<p>&session=<id>", "?crew=schedules&job=<source>/<id>",
// "?studio=motion&job=<id>" (or generate / tools / voice / songs), "?view=settings&section=notifications",
// "?project=<id>&ref=<lasting name>" (a project's page; with "&file=<path>" that file, formatted), "?connected=<id>" (a connected project's page). null: not a link.
const ADDON_LINKS: NonNullable<AddonClient["links"]> = [...CORE_LINKS, ...CLIENTS.flatMap((c) => c.links ?? [])]; // (and the core's own of the same shape)
const LINK_KEYS = ["jot", "crew", "profile", "session", "channel", "job", "studio", "view", "section", "school", "page", "family", "help", "project", "ref", "file", "ws", "connected", "person"];
LINK_KEYS.push(...ADDON_LINKS.map((l) => l.key)); // an add-on's own (test/help.test.ts reads the list above as written)
function followLink(s: State, q: URLSearchParams): State | null {
  if (q.has("jot") && has("jot")) {
    const mode = (JOT_MODES as string[]).includes(q.get("jot") ?? "") ? (q.get("jot") as JotMode) : "all";
    return { ...reducer(s, { type: "view", view: "jot" }), jotMode: mode };
  }
  const crew = q.get("crew");
  if (crew !== null && has("crew")) {
    const mode = crew === "roster" ? rosterMode() : LINK_CREW.includes(crew as CrewMode) && crewOn(crew as CrewMode) ? (crew as CrewMode) : "roster";
    const next: State = { ...reducer(s, { type: "view", view: "agents" }), crewMode: mode };
    const profile = q.get("profile"), job = q.get("job");
    if (mode === "chat" && profile) return { ...next, commsProfile: profile, commsSession: q.get("session") || null };
    if (mode === "schedules" && job) return { ...next, schedFocus: { key: job, nonce: Date.now() } };
    if (mode === "skills" && profile) return { ...next, commsProfile: profile }; // that agent's skills
    if (mode === "channel") { const id = q.get("channel") ?? ""; return { ...next, crewChannel: /^ch-[0-9a-f]{8}$/.test(id) || id === "new" ? id : "catchup" }; } // no channel named: Catch up
    return next;
  }
  const studio = q.get("studio");
  if (studio !== null && has("studio") && studioOn(studio)) {
    const job = q.get("job");
    if (studio === "motion") return reducer(s, { type: "studioMotion", id: job && /^[0-9a-f]{8}$/.test(job) ? job : null });
    if (studio === "bay") return reducer(s, { type: "studioBay", id: job && /^[0-9a-f]{8}$/.test(job) ? job : null });
    const mode = studio === "tools" || studio === "voice" || studio === "songs" || studio === "video" ? studio : "generate";
    return { ...reducer(s, { type: "view", view: "studio" }), studioMode: mode };
  }
  // "?project=<id>": that project's page, and with "&ref=" only while the project at that id is still that folder (a
  // notice's link: ids are slugs another folder can take while a root is offline); "?connected=<id>": that connected
  // project's (Projects → Connected; owner only, its page says so otherwise). Each only in its own exact shape. The
  // tab's title is the project's own once the page has loaded it.
  const target = has("projects") ? projectLinkOf(q) : null;
  // "&file=<path in the project>" (Copy link, lib/project-shelf.ts): that file in its preview, formatted, behind this sign-in
  const file = target && "id" in target && has("files") ? projectFilePath(q.get("file")) : null;
  if (target && "id" in target && file)
    return reducer(s, { type: "open", tab: { id: `file:p:${target.id}:${file}`, kind: "file", view: "files", title: file.split("/").pop() ?? file, payload: { ws: `p:${target.id}`, path: file, ref: target.ref } } });
  // "?ws=<n>&file=<path>": a file in one of the Files workspaces (a checkout of a project's repo: its CONTRIBUTING.md)
  const wsAt = q.get("ws"), wsFile = wsAt !== null && WORKSPACE_INDEX.test(wsAt) && has("files") ? projectFilePath(q.get("file")) : null;
  if (wsFile) return reducer(s, { type: "open", tab: { id: `file:${Number(wsAt)}:${wsFile}`, kind: "file", view: "files", title: wsFile.split("/").pop() ?? wsFile, payload: { ws: Number(wsAt), path: wsFile } } });
  if (target && "id" in target)
    return reducer(s, { type: "open", tab: { id: `bwproject:${target.id}`, kind: "bwproject", view: "projects", title: "Project", payload: target } });
  if (target) return reducer(s, { type: "open", tab: { id: `bwconnected:${target.connected}`, kind: "bwproject", view: "projects", title: "Connected Project", payload: target } });
  const page = q.get("page"); // "?page=<page id>": that page in its tab (views/pages)
  if (page !== null && has("pages") && /^[a-z0-9]{12}$/.test(page)) return reducer(s, { type: "open", tab: { id: `page:${page}`, kind: "page", view: "pages", title: "Page", payload: { id: page } } });
  const school = q.get("school"); // "?school=<assignment id>" or a list ("week", "overdue"…)
  if (school !== null && has("school")) return { ...reducer(s, { type: "view", view: "school" }), schoolFocus: { id: school.slice(0, 60), nonce: Date.now() } };
  const family = q.get("family"); // "?family=<idea id>" or "?family=YYYY-MM-DD"
  if (family !== null && has("family")) return { ...reducer(s, { type: "view", view: "family" }), familyFocus: { id: family.slice(0, 20), nonce: Date.now() } };
  for (const l of ADDON_LINKS) { // an add-on's own links: its view, its switch, the part after = as long as it allows
    const v = q.get(l.key);
    if (v !== null && has(l.feature as FeatureKey)) return { ...reducer(s, { type: "view", view: l.view as ViewId }), ...(l.crewMode ? { crewMode: l.crewMode as CrewMode } : {}), addonFocus: { ...s.addonFocus, [l.key]: { id: v.slice(0, l.max), nonce: Date.now() } } };
  }
  const help = q.get("help"); // "?help=<topic id>": Help, open on that answer ("?help" alone: Help's front page)
  if (help !== null) return reducer(s, { type: "help", topic: /^[a-z0-9-]{1,60}$/.test(help) ? help : null });
  const view = q.get("view") as ViewId | null;
  if (view && allViews().some((v) => v.id === view)) {
    const next = reducer(s, { type: "view", view });
    const section = q.get("section"), person = q.get("person");
    // "?view=messages&person=<id>": that person's thread (a notice's link); "&person=new": Add a person
    if (view === "messages" && person && (person === "new" || /^[A-Za-z0-9_-]{16,64}$/.test(person))) return { ...next, messagesPerson: person };
    // the Market was a Settings page before it had a button of its own
    if (view === "settings" && section === "catalog" && viewOn("market")) return reducer(s, { type: "view", view: "market" });
    return view === "settings" && section ? { ...next, settingsPage: section.slice(0, 40) } : next;
  }
  return null;
}

/** The link this page was opened with, as the phone app's own address (lib/app-link.ts), for "Open in Baselyn"
 *  (shell/OpenInApp.tsx); null when it was no link, or one the app has no screen for. */
let cameTo: string | null = null;
export const openedInApp = () => cameTo;

// Settings → "Open on": land on that view instead of wherever you left off. A link in the address (above) wins, once.
function startAt(s: State): State {
  const q = new URLSearchParams(location.search);
  const linked = followLink(s, q);
  if (linked) {
    cameTo = inApp(q, ADDON_LINKS);
    for (const k of LINK_KEYS) q.delete(k);
    try { history.replaceState(null, "", location.pathname + (q.size ? `?${q}` : "") + location.hash); } catch {}
    return linked;
  }
  const v = s.prefs.startView;
  if (v === "last" || !allViews().some((x) => x.id === v)) return s;
  const t = viewTab(v);
  return { ...s, view: v, active: t.id, tabs: s.tabs.some((x) => x.id === t.id) ? s.tabs : [...s.tabs, t] };
}

// Opening Studio from elsewhere shows its side panel; a pick made while already in Studio leaves the panel as it is
// (on a phone the panel is an overlay, and App closes it once a tool, preset or motion job is picked)
const toStudio = (s: State, next: State) => { const v = reducer(next, { type: "view", view: "studio" }); return s.view === "studio" ? { ...v, sideOpen: s.sideOpen } : v; };

// an action into a switched-off area does nothing (a stray shortcut, an old bookmark, a menu left in by mistake)
function allowed(a: Action): boolean {
  switch (a.type) {
    case "view": return viewOn(a.view);
    case "open": return tabOn(a.tab);
    case "bottom": return has("terminal");
    case "demo": return has("demo") || a.on === false;
    case "studioDraft": case "studioRef": return has("studio");
    case "studioTools": return has("studio") && studioOn(a.mode ?? (a.tool || a.src ? "tools" : "generate"));
    case "studioMotion": case "studioBay": return has("motion");
    case "contentMode": return has("content");
    case "jotMode": case "jot": return has("jot");
    case "crew": return crewOn(a.mode);
    case "crewRoom": return has("rooms");
    case "crewChannel": return has("channels");
    case "messagesPerson": return viewOn("messages");
    case "crewSearch": return has("crewSearch");
    case "crewDraft": case "projectChat": return has("crew");
    case "project": return has("projects") || a.id === null;
    case "space": return has("spaces");
    default: return true;
  }
}

// ── Spaces ──
// Going somewhere that lives in another space (a link, a notification, the palette, a project's page) moves the OS to
// that space; anything else that leaves the open view outside it (closing a tab, a switch going off) stays in the space
// and lands on its last tab or its home.
const NAVIGATES = new Set<Action["type"]>(["view", "open", "link", "activate", "contentMode", "jotMode", "crewRoom", "crewChannel", "messagesPerson", "crewDraft", "projectChat", "studioTools", "studioRef", "studioMotion", "studioBay"]);
function landIn(s: State, space: SpaceId): State {
  const t = tabForSpace(s.tabs, space, s.spaceTabs[space]);
  if (t) return { ...s, space, active: t.id, view: t.view };
  const home = homeOf(space, (v) => EVERY_VIEW.some((x) => x.id === v) && viewOn(v as ViewId)) as ViewId;
  const vt = viewTab(home);
  return { ...s, space, tabs: s.tabs.some((x) => x.id === vt.id) ? s.tabs : [...s.tabs, vt], active: vt.id, view: home };
}
function settleSpace(prev: State, next: State, a: Action): State {
  if (!has("spaces") || next === prev) return next;
  let s = next;
  if (!viewInSpace(s.view, s.space)) {
    s = NAVIGATES.has(a.type) && (s.view !== prev.view || s.active !== prev.active) ? { ...s, space: spaceForView(s.view, s.space) } : landIn(s, s.space);
  }
  return s.spaceTabs[s.space] === s.active ? s : { ...s, spaceTabs: { ...s.spaceTabs, [s.space]: s.active } };
}
// at start-up (a link in the address, "Open on"): the space of the view it opens on
const startSpace = (s: State): State => (has("spaces") && !viewInSpace(s.view, s.space) ? { ...s, space: spaceForView(s.view, s.space) } : s);

function reducer(s: State, a: Action): State {
  return settleSpace(s, step(s, a), a);
}
/** Where an opened file, project or invoice goes back to: what it was opened from, else its own area. */
export const backTo = (tabs: Tab[], t: Tab): Tab => tabs.find((x) => x.id === t.from && x.id !== t.id) ?? tabs.find((x) => x.id === `view:${t.view}`) ?? viewTab(t.view);
function step(s: State, a: Action): State {
  if (!allowed(a)) return s;
  switch (a.type) {
    case "view": {
      const t = viewTab(a.view);
      const tabs = s.tabs.some((x) => x.id === t.id) ? s.tabs : [...s.tabs, t];
      // Only the activity bar (and ⌘1–9) toggles the side panel on a repeat click; navigating from
      // inside a view (a Library folder, a "Pipeline →" link) must never close it.
      const same = s.view === a.view && s.active === t.id;
      return { ...s, view: a.view, tabs, active: t.id, sideOpen: a.toggle && same ? !s.sideOpen : true };
    }
    case "open": {
      const exists = s.tabs.find((x) => x.id === a.tab.id);
      const tab = a.tab.kind !== "view" && s.active !== a.tab.id ? { ...a.tab, from: s.active } : a.tab; // Back goes where it was opened from
      const tabs = exists ? s.tabs.map((x) => (x.id === tab.id ? { ...x, ...tab } : x)) : [...s.tabs, tab];
      return { ...s, tabs: s.demo ? tabs.map((x) => (x.id === a.tab.id ? { ...x, demo: true } : x)) : tabs, active: a.tab.id, view: a.tab.view };
    }
    case "retitle": return s.tabs.some((x) => x.id === a.id && x.title !== a.title) ? { ...s, tabs: s.tabs.map((x) => (x.id === a.id ? { ...x, title: a.title } : x)) } : s;
    case "close": {
      const i = s.tabs.findIndex((x) => x.id === a.id), gone = s.tabs[i];
      if (!gone) return s;
      // what was opened from it goes back to where it came from instead
      const tabs = s.tabs.filter((x) => x.id !== a.id).map((x) => (x.from === a.id ? { ...x, from: gone.from === x.id ? undefined : gone.from } : x));
      if (s.active === a.id && gone.kind !== "view") {
        const back = backTo(tabs, gone);
        return { ...s, tabs: tabs.some((x) => x.id === back.id) ? tabs : [...tabs, back], active: back.id, view: back.view };
      }
      if (!tabs.length) return { ...s, tabs: [viewTab(home())], active: `view:${home()}`, view: home() };
      const next = s.active === a.id ? tabs[Math.max(0, i - 1)] : tabs.find((x) => x.id === s.active)!;
      return { ...s, tabs, active: next.id, view: next.view };
    }
    case "activate": {
      const t = s.tabs.find((x) => x.id === a.id);
      return t ? { ...s, active: t.id, view: t.view } : s;
    }
    case "side": return { ...s, sideOpen: a.open ?? s.sideOpen, sideW: a.w ?? s.sideW };
    case "bottom": return { ...s, bottomOpen: a.open ?? s.bottomOpen, bottomH: a.h ?? s.bottomH, bottomMax: a.max ?? s.bottomMax };
    case "demo": return (a.on ?? !s.demo) === s.demo ? s : switchDemo(s, a.on ?? !s.demo);
    case "palette": return { ...s, palette: a.open };
    case "term": return { ...s, activeTerm: a.id };
    case "studioDraft": return { ...s, studioDraft: { ...a.draft, nonce: Date.now() }, studioMode: "generate" };
    case "studioRef": return { ...toStudio(s, s), studioRef: { path: a.path, nonce: Date.now() }, studioMode: "generate" };
    case "studioTools": {
      const next = { ...s, studioMode: a.mode ?? (a.tool || a.src ? "tools" as const : s.studioMode), studioTool: a.tool ?? s.studioTool, studioToolSrc: a.src ? { path: a.src, nonce: Date.now() } : s.studioToolSrc };
      return a.src || a.tool ? toStudio(s, next) : next;
    }
    // a job opens in the Edit Bay; with none, Motion's list and composer
    case "studioMotion": return a.id ? { ...toStudio(s, s), studioMode: "bay", motionJob: a.id } : { ...toStudio(s, s), studioMode: "motion" };
    // the Edit Bay works on a motion job (motionJob): the film it has open
    case "studioBay": return { ...toStudio(s, s), studioMode: "bay", motionJob: a.id };
    case "libraryFolder": return { ...s, libraryFolder: a.folder };
    case "filesWs": return { ...s, files: { ...s.files, ws: a.ws } };
    case "filesToggle": {
      const cur = s.files.open[a.ws] ?? [];
      const next = cur.includes(a.path) ? cur.filter((p) => p !== a.path) : [...cur, a.path].slice(-300);
      return { ...s, files: { ...s.files, open: { ...s.files.open, [a.ws]: next } } };
    }
    case "filesTarget": return { ...s, files: { ...s.files, target: { ...s.files.target, [a.ws]: a.path } } };
    case "contentMode": return { ...reducer(s, { type: "view", view: "content" }), contentMode: a.mode };
    case "jotMode": return { ...reducer(s, { type: "view", view: "jot" }), jotMode: a.mode, jotOpen: false };
    // the quick-jot popover (⌘⇧J, the palette): over whatever view is open
    case "jot": return { ...s, jotOpen: a.open };
    case "servicesGroup": return { ...s, servicesGroup: a.group, webMode: "sites" };
    case "crew": {
      const next = { ...s, crewMode: a.mode };
      // an agent's own page lies over Crew: what was pressed in the side panel shows, not that page
      return s.view === "agents" && s.active !== "view:agents" ? { ...step(next, { type: "view", view: "agents" }), sideOpen: s.sideOpen } : next;
    }
    // Open a group room ("new" = the create form) in Crew.
    case "crewRoom": return { ...reducer(s, { type: "view", view: "agents" }), crewMode: "room", crewRoom: a.id };
    // Open a channel in Crew (null: none picked, back to the roster).
    // already in Messages: only the person changes (going to the view opens the side panel, which on a phone would then
    // cover the page it just opened)
    case "messagesPerson": return { ...(s.view === "messages" ? s : reducer(s, { type: "view", view: "messages" })), messagesPerson: a.id };
    case "crewChannel": return a.id ? { ...reducer(s, { type: "view", view: "agents" }), crewMode: "channel", crewChannel: a.id } : { ...s, crewChannel: null, crewMode: s.crewMode === "channel" ? "roster" : s.crewMode };
    // Crew → Search. Typing lands here on every keystroke, so it never touches the view or the side panel.
    case "crewSearch": {
      const { type: _t, ...patch } = a;
      return { ...s, crewMode: "search", crewSearch: { ...s.crewSearch, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } };
    }
    case "crewFind": return { ...s, crewFind: a.find };
    case "web": return { ...s, webMode: a.mode };
    case "toast": return { ...s, toast: a.text ? { text: a.text, alert: a.alert && !isDemoMessage(a.text), at: Date.now(), action: a.action } : null }; // "demo mode: not saved" isn't an error
    case "financeTab": return { ...s, financeTab: a.tab };
    case "settingsPage": return { ...s, settingsPage: a.page };
    case "help": {
      // already on Help (typing in its search, opening an answer): stay put, side panel and all (a phone's covers the page)
      const at = s.view === "help" && s.active === "view:help" ? s : reducer(s, { type: "view", view: "help" });
      return { ...at, helpTopic: a.topic !== undefined ? a.topic : s.helpTopic, helpQuery: a.q !== undefined ? a.q.slice(0, 120) : a.topic ? "" : s.helpQuery };
    }
    case "financeRev": return { ...s, financeRev: s.financeRev + 1 };
    case "comms": return { ...s, commsProfile: a.profile ?? s.commsProfile, commsSession: a.session !== undefined ? a.session : s.commsSession, crewNewProject: a.project !== undefined ? a.project : a.session === undefined ? s.crewNewProject : null };
    // Hand a message to an agent in Crew (e.g. a decision on a tasking): opens a new conversation with it.
    case "crewDraft": {
      const opened = reducer({ ...s, commsProfile: a.profile, commsSession: null, crewMode: "chat" }, { type: "view", view: "agents" });
      return { ...opened, crewDraft: { profile: a.profile, text: a.text, send: !a.fromMessages && !!a.send, nonce: Date.now(), fromMessages: a.fromMessages } };
    }
    case "crewDraftDone": return { ...s, crewDraft: null };
    // a notification's deep link, inside this app only
    case "link": {
      let u: URL;
      try { u = new URL(a.url, location.origin); } catch { return s; }
      return u.origin === location.origin ? followLink(s, u.searchParams) ?? s : s;
    }
    case "prefs": return { ...s, prefs: { ...s.prefs, ...a.prefs } };
    case "features": return settleFeatures(s);
    case "project": return { ...s, project: a.id };
    case "space": return s.space === a.id ? s : landIn({ ...s, spaceTabs: { ...s.spaceTabs, [s.space]: s.active } }, a.id); // the one you leave remembers its tab
    case "spacesChanged": return { ...s, spacesRev: s.spacesRev + 1 };
    case "libraryHide": return { ...s, libraryHide: [...new Set(a.ids)].slice(0, 500) };
    // "New chat in <project>": a new conversation in Crew that starts in that project (profile = which agent)
    case "projectChat": {
      const opened = reducer({ ...s, commsProfile: a.profile ?? s.commsProfile, commsSession: null, crewMode: "chat" }, { type: "view", view: "agents" });
      return { ...opened, crewNewProject: a.project };
    }
  }
}

// The scope and the Library's unticked projects, kept apart from the layout (a layout reset keeps them, like prefs)
const SCOPE_KEY = "bwos.scope.v1";
function loadScope(): Pick<State, "project" | "libraryHide" | "crewNewProject"> {
  try {
    const v = JSON.parse(localStorage.getItem(SCOPE_KEY) ?? "{}");
    return { project: typeof v.project === "string" ? v.project : null, libraryHide: Array.isArray(v.libraryHide) ? v.libraryHide.filter((x: unknown) => typeof x === "string") : [], crewNewProject: null };
  } catch { return { project: null, libraryHide: [], crewNewProject: null }; }
}

const Ctx = createContext<{ s: State; d: (a: Action) => void } | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [s, dispatch] = useReducer(reducer, undefined, initial);
  inSpace(s.space); // (before a screen of the new Space draws: another Space starts with no kept answers)
  // Apply just the requested change to the latest stored values. A stale tab
  // changing the theme must never put an old online reader back into use.
  const d = useCallback((action: Action) => {
    if (action.type !== "prefs") return dispatch(action);
    const prefs = { deviceVoice: undefined, ...loadPrefs(), ...action.prefs };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); }
    catch {
      if ("deviceVoice" in action.prefs) {
        dispatch({ type: "toast", text: "Couldn’t save the voice on this device. Check browser storage.", alert: true });
        return;
      }
    }
    dispatch({ type: "prefs", prefs });
  }, []);
  useEffect(() => {
    const sync = () => {
      const { deviceVoice, voiceMode, readAmount } = loadPrefs();
      dispatch({ type: "prefs", prefs: { deviceVoice, voiceMode, readAmount } });
    };
    const changed = (e: StorageEvent) => { if (e.key === null || e.key === PREFS_KEY) sync(); };
    window.addEventListener("storage", changed);
    window.addEventListener("pageshow", sync);
    sync();
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("pageshow", sync);
    };
  }, []);
  useEffect(() => subscribeFeatures(() => d({ type: "features" })), []);
  useEffect(() => {
    try {
      const { view, tabs, active, sideOpen, sideW, bottomOpen, bottomH, demo, activeTerm, libraryFolder, contentMode, jotMode, servicesGroup, crewMode, crewRoom, crewChannel, messagesPerson, crewSearch, webMode, financeTab, settingsPage, commsProfile, commsSession, files, studioMode, studioTool, motionJob, parked, space, spaceTabs, helpTopic } = s; // not the focus hints: a reload shouldn't re-open them
      localStorage.setItem(KEY, JSON.stringify({ view, tabs, active, sideOpen, sideW, bottomOpen, bottomH, demo, activeTerm, libraryFolder, contentMode, jotMode, servicesGroup, crewMode, crewRoom, crewChannel, messagesPerson, crewSearch, webMode, financeTab, settingsPage, commsProfile, commsSession, files, studioMode, studioTool, motionJob, parked, space, spaceTabs, helpTopic }));
    } catch {}
  }, [s]);
  useEffect(() => { try { localStorage.setItem(SCOPE_KEY, JSON.stringify({ project: s.project, libraryHide: s.libraryHide })); } catch {} }, [s.project, s.libraryHide]);
  useEffect(() => {
    if (!s.toast) return;
    const t = setTimeout(() => d({ type: "toast", text: null }), s.toast.action ? 6000 : 3200); // time to press Undo
    return () => clearTimeout(t);
  }, [s.toast]);
  return <Ctx.Provider value={{ s, d }}>{children}</Ctx.Provider>;
}

/** A workspace can reuse native chat without replacing the shell's selected conversation. */
export function ScopedChatStore({ profile, session, onSession, children }: { profile: string; session: string | null; onSession: (id: string | null) => void; children: ReactNode }) {
  const parent = useStore();
  const [s, local] = useReducer(reducer, { ...parent.s, commsProfile: profile, commsSession: session, crewDraft: null, crewNewProject: null, project: null, crewMode: "chat" as const });
  const d = (a: Action) => {
    if (["comms", "crewDraftDone", "crewFind", "crew"].includes(a.type)) local(a);
    else parent.d(a);
  };
  useEffect(() => { onSession(s.commsSession); }, [s.commsSession, onSession]);
  return <Ctx.Provider value={{ s: { ...s, prefs: parent.s.prefs }, d }}>{children}</Ctx.Provider>;
}

export function useStore() {
  const c = useContext(Ctx);
  if (!c) throw new Error("StoreProvider missing");
  return c;
}

// a toast can carry one button (Undo)
export type ToastAction = { label: string; run: () => void };
export const toast = (d: (a: Action) => void, text: string, alert = false, action?: ToastAction) => d({ type: "toast", text, alert, action });
