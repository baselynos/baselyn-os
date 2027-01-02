// Every screen and tab of the OS, each a piece of the program loaded when it's first needed (lib/pieces.tsx), and the
// fetching ahead of them: at once when a finger or pointer is on the way to one (lib/warm.ts), and the rest quietly once
// the first screen is up. An add-on's screens (addons/ui.ts) come eager or as pieces; both work.
import { Suspense, type ComponentType, type JSX } from "react";
import { ADDON_UIS } from "../addons/ui";
import type { CoreViewId, Tab, ViewId } from "./lib/store";
import { crewAhead } from "./lib/chat-ahead";
import { spare } from "./lib/gather";
import { Beside, piece, preload, Waiting } from "./lib/pieces";

const from = {
  command: () => import("./views/command"), calendar: () => import("./views/calendar"), projects: () => import("./views/projects"), jot: () => import("./views/jot"),
  memory: () => import("./views/memory"), agents: () => import("./views/agents"), content: () => import("./views/content"), studio: () => import("./views/studio"),
  library: () => import("./views/library"), artifacts: () => import("./artifacts/view"), files: () => import("./views/files"), office: () => import("./office/home"), finance: () => import("./views/finance"),
  browser: () => import("./views/browser"), vault: () => import("./views/vault"), settings: () => import("./views/settings"), school: () => import("./views/school"),
  pages: () => import("./views/pages"), music: () => import("./views/music"), family: () => import("./views/family"), help: () => import("./views/help"), messages: () => import("./views/messages"), market: () => import("./views/settings-catalog"),
};
type Panels = { Main: ComponentType; Side: ComponentType };
const CORE: Record<CoreViewId, Panels> = {
  command: { Main: piece(() => from.command().then((m) => m.CommandMain)), Side: piece(() => from.command().then((m) => m.CommandSide)) },
  calendar: { Main: piece(() => from.calendar().then((m) => m.CalendarMain)), Side: piece(() => from.calendar().then((m) => m.CalendarSide)) },
  projects: { Main: piece(() => from.projects().then((m) => m.ProjectsMain)), Side: piece(() => from.projects().then((m) => m.ProjectsSide)) },
  jot: { Main: piece(() => from.jot().then((m) => m.JotMain)), Side: piece(() => from.jot().then((m) => m.JotSide)) },
  memory: { Main: piece(() => from.memory().then((m) => m.MemoryMain)), Side: piece(() => from.memory().then((m) => m.MemorySide)) },
  agents: { Main: piece(() => from.agents().then((m) => m.AgentsMain)), Side: piece(() => from.agents().then((m) => m.AgentsSide)) },
  content: { Main: piece(() => from.content().then((m) => m.ContentMain)), Side: piece(() => from.content().then((m) => m.ContentSide)) },
  studio: { Main: piece(() => from.studio().then((m) => m.StudioMain)), Side: piece(() => from.studio().then((m) => m.StudioSide)) },
  library: { Main: piece(() => from.library().then((m) => m.LibraryMain)), Side: piece(() => from.library().then((m) => m.LibrarySide)) },
  artifacts: { Main: piece(() => from.artifacts().then((m) => m.ArtifactsMain)), Side: piece(() => from.artifacts().then((m) => m.ArtifactsSide)) },
  files: { Main: piece(() => from.files().then((m) => m.FilesMain)), Side: piece(() => from.files().then((m) => m.FilesSide)) },
  office: { Main: piece(() => from.office().then((m) => m.OfficeMain)), Side: piece(() => from.office().then((m) => m.OfficeSide)) },
  finance: { Main: piece(() => from.finance().then((m) => m.FinanceMain)), Side: piece(() => from.finance().then((m) => m.FinanceSide)) },
  browser: { Main: piece(() => from.browser().then((m) => m.BrowserMain)), Side: piece(() => from.browser().then((m) => m.BrowserSide)) },
  vault: { Main: piece(() => from.vault().then((m) => m.VaultMain)), Side: piece(() => from.vault().then((m) => m.VaultSide)) },
  settings: { Main: piece(() => from.settings().then((m) => m.SettingsMain)), Side: piece(() => from.settings().then((m) => m.SettingsSide)) },
  school: { Main: piece(() => from.school().then((m) => m.SchoolMain)), Side: piece(() => from.school().then((m) => m.SchoolSide)) },
  pages: { Main: piece(() => from.pages().then((m) => m.PagesMain)), Side: piece(() => from.pages().then((m) => m.PagesSide)) },
  music: { Main: piece(() => from.music().then((m) => m.MusicMain)), Side: piece(() => from.music().then((m) => m.MusicSide)) },
  family: { Main: piece(() => from.family().then((m) => m.FamilyMain)), Side: piece(() => from.family().then((m) => m.FamilySide)) },
  help: { Main: piece(() => from.help().then((m) => m.HelpMain)), Side: piece(() => from.help().then((m) => m.HelpSide)) },
  messages: { Main: piece(() => from.messages().then((m) => m.MessagesMain)), Side: piece(() => from.messages().then((m) => m.MessagesSide)) },
  market: { Main: piece(() => from.market().then((m) => m.MarketMain)), Side: () => null }, // (no panel: it takes the whole width, App.tsx `wide`)
};
// the add-ons' screens (addons/ui.ts; none on main), by view id and by tab kind
const ADDON_VIEWS: Record<string, Panels & { flush?: boolean }> = Object.assign({}, ...ADDON_UIS.map((u) => u.views ?? {}));
const ADDON_TABS: Record<string, { Body: ComponentType<{ tab: Tab }> }> = Object.assign({}, ...ADDON_UIS.map((u) => u.tabs ?? {}));
// (an add-on's panels inside a core screen: its Crew pages, Finance, School and Family tabs)
const ADDON_PARTS = ADDON_UIS.flatMap((u) => [...Object.values(u.crew?.panels ?? {}), ...Object.values(u.financeTabs ?? {}), ...Object.values(u.schoolTabs ?? {}), ...Object.values(u.familyTabs ?? {})]);
const VIEWS = { ...CORE, ...ADDON_VIEWS } as Record<ViewId, Panels>;
const FLUSH = new Set<string>(["studio", "library", "agents", "browser", "messages", ...Object.entries(ADDON_VIEWS).filter(([, v]) => v.flush).map(([id]) => id)]);

const AgentTab = piece(() => from.agents().then((m) => m.AgentTab));
const VideoProjectTab = piece(() => from.content().then((m) => m.ProjectTab));
const FileTab = piece(() => from.files().then((m) => m.FileTab));
const InvoiceTab = piece(() => from.finance().then((m) => m.InvoiceTab));
const IgPostTab = piece(() => import("./views/content/instagram").then((m) => m.IgPostTab));
const ConnectedTab = piece(() => import("./views/connected-projects").then((m) => m.ConnectedTab));
const ProjectTab = piece(() => from.projects().then((m) => m.ProjectTab));
const OfficeTab = piece(() => import("./office/Tab").then((m) => m.OfficeTab));
const PageTab = piece(() => from.pages().then((m) => m.PageTab));

function tabBody(tab: Tab): JSX.Element | null {
  if (tab.kind === "view") { const M = VIEWS[tab.view].Main; return <M />; }
  if (tab.kind === "agent") return <AgentTab id={tab.payload.id} />;
  if (tab.kind === "project") return <VideoProjectTab id={tab.payload.id} key={tab.payload.id} />;
  if (tab.kind === "file") return <FileTab ws={tab.payload.ws} path={tab.payload.path} edit={!!tab.payload.edit} projectRef={tab.payload.ref} />;
  if (tab.kind === "invoice") return <InvoiceTab id={tab.payload.id} />;
  if (tab.kind === "igpost") return <IgPostTab id={tab.payload.id} key={tab.payload.id} />;
  if (tab.kind === "bwproject" && tab.payload?.connected) return <ConnectedTab id={tab.payload.connected} key={`connected:${tab.payload.connected}`} />;
  if (tab.kind === "bwproject") return <ProjectTab id={tab.payload.id} checkRun={tab.payload.checkRun} projectRef={tab.payload.ref} key={`${tab.payload.id}:${tab.payload.checkRun ?? ""}:${tab.payload.ref ?? ""}`} />;
  if (tab.kind === "office") return <OfficeTab loc={tab.payload.loc} key={tab.payload.loc} />;
  if (tab.kind === "page") return <PageTab id={tab.payload.id} key={tab.payload.id} />;
  const Addon = ADDON_TABS[tab.kind]?.Body;
  return Addon ? <Addon tab={tab} /> : null;
}
/** What the tab in front shows. (Suspense: an add-on may use React's own lazy() for its part.) */
export const Editor = ({ tab }: { tab: Tab }) => <Suspense fallback={<Waiting />}>{tabBody(tab)}</Suspense>;
/** The side panel of the area in front. */
export const SidePart = ({ view }: { view: ViewId }) => { const Side = VIEWS[view].Side; return <Beside value><Suspense fallback={<Waiting />}><Side /></Suspense></Beside>; };
/** A tool that fills the page to its edges. */
export const isFlush = (tab: Tab | undefined) => !!tab && ((tab.kind === "view" && FLUSH.has(tab.view)) || tab.kind === "invoice" || tab.kind === "office");

// ── the shell's own windows ─────────────────────────────
// (search, ⌘K, comes with the shell: people type the moment they press it, and those letters can't wait for a load)
export { Palette } from "./shell/Palette";
export const BottomPanel = piece(() => import("./shell/Terminal").then((m) => m.BottomPanel));
export const JotPopover = piece(() => from.jot().then((m) => m.JotPopover));
export const NewProject = piece(() => from.projects().then((m) => m.NewProject));
export const ConnectDialog = piece(() => import("./views/connected-projects").then((m) => m.ConnectDialog));

// ── ahead of time ───────────────────────────────────────
/** One area's screen, side panel first drawn together. */
export const fetchView = (view: string) => { const v = (VIEWS as Record<string, Panels | undefined>)[view]; return v ? Promise.all([preload(v.Main), preload(v.Side)]).then(() => {}) : Promise.resolve(); };
/** What the tab in front needs. */
export const fetchTab = (tab: Tab | undefined) => (!tab ? Promise.resolve() : tab.kind === "view" ? fetchView(tab.view) : fetchKind(tab.kind));
const KINDS: Record<string, ComponentType<any>> = { agent: AgentTab, project: VideoProjectTab, file: FileTab, invoice: InvoiceTab, igpost: IgPostTab, bwproject: ProjectTab, office: OfficeTab, page: PageTab, terminal: BottomPanel };
export const fetchKind = (kind: string) => preload(KINDS[kind] ?? ADDON_TABS[kind]?.Body);
/** Everything there is, in the order it's likely needed: Crew (the chats: pressed most, and on a slow line the area ahead of
 *  it in the queue would hold it up), the other areas on the bar, the shell's windows, then the rest. */
export function rest(first: readonly string[]): (() => Promise<void>)[] {
  first = [...first].sort((a, b) => Number(b === "agents") - Number(a === "agents"));
  const views = [...new Set([...first, ...Object.keys(VIEWS)])];
  const near = views.slice(0, first.length), far = views.slice(first.length);
  return [
    ...near.slice(0, 1).map((v) => () => fetchView(v).then(() => (v === "agents" ? crewAhead() : undefined)).then(() => {})), JotPopover.preload, ...near.slice(1).map((v) => () => fetchView(v)), // (Jot's popover early: it's typed into at once too)
    ...far.map((v) => () => fetchView(v)),
    ...Object.keys({ ...KINDS, ...ADDON_TABS }).map((k) => () => fetchKind(k)), ConnectedTab.preload, ConnectDialog.preload, BottomPanel.preload,
    ...ADDON_PARTS.map((part) => () => preload(part)),
  ].map((job, i) => (i ? () => spare(job) : job)); // (Crew at full speed: it's what's pressed next. The rest waits for whatever is pressed meanwhile)
}
