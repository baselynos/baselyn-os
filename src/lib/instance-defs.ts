// Whose OS this is, which areas are on and which look it wears: the shapes the server (server/instance.ts,
// server/features.ts) and the UI (lib/instance.ts) share. Pure: no DOM, no Node, so both sides and the tests import it.
// docs/INSTALL.md, docs/SKINS.md. An add-on (addons/<id>/, src/lib/addon.ts) brings its own switches, routes and absent
// reasons through addons/defs.ts; they're merged in below, each switch after the core one it names.
import { placeAfter, type AddonDef } from "./addon.ts";
import { ADDON_DEFS } from "../../addons/defs.ts";
export type Instance = {
  product: string; owner: string; brand: string; short: string;
  // derived by the server, never set in the config: the first Hermes profile's name and id (the agent the UI means by
  // "your agent"), and the roster id of Hermes' "default" profile
  agent: string; agentProfile: string; agentId: string;
  // the Hermes profiles Crew can talk to, in the config's order (ids and names only)
  profiles: { id: string; name: string }[];
  // how the OS refers to the owner where "you" won't do (what it tells agents, the files it writes)
  pronoun: "he" | "she" | "they";
  // the sidebar's starting order, as view ids (config instance.nav): these first, the rest as they usually come. It's
  // only where a new browser starts; the owner's own order (drag, Settings → Sidebar) wins from then on
  nav: string[];
  // optional starting sidebar sort: "custom" (default) or "alphabetical" (user choice in Settings → Sidebar wins)
  navSort?: "custom" | "alphabetical";
  // The owner's own OS (config instance.stock, AGENTS.md §4): the lines written for his setup (his VM, his crew, Helios, his
  // channel) stay word for word. Only his config says so; every other OS, and one with no instance block, reads plainly.
  stock: boolean;
};
// An OS whose config names nobody: plain names, no agent by name, nobody's setup. The owner's own OS isn't this: its config
// says who it is (instance, with "stock": true) like everyone else's (plan Phase E).
export const DEFAULT_INSTANCE: Instance = { product: "Baselyn OS", owner: "Owner", brand: "Baselyn", short: "OS", agent: "your agent", agentProfile: "default", agentId: "agent", pronoun: "they", nav: [],
  profiles: [], stock: false,
};
/** The owner's own OS: its config says `"stock": true` in `instance`. */
export const isStock = (i: Pick<Instance, "stock">) => i.stock === true;

// ── The feature registry ─────────────────────────────────
// Every switchable area of the core OS, in the order Settings → Features lists it. To add one: add an entry here, give its
// routes a line in ROUTES below, and (for a view) map its view id to it in lib/store.tsx VIEW_FEATURE. Everything else
// follows from the registry: the config's defaults, the saved choices, the Settings page, the route gate, the tests.
//   id           the key in config `features` / `featuresLocked` and data/features.json
//   label        its name in Settings
//   description  one line on what it is
//   group        the heading it sits under
//   default      on or off when neither the config nor a saved choice says
//   needs        the area it lives inside: off whenever that one is off
//   agents       one or two sentences every agent reads when it connects, while this is on: when to use it, and what not to do
//                instead
//   locked       can never be changed from the UI (installers can also lock switches per host with config featuresLocked)
export type FeatureGroup = "Work" | "Crew" | "Make" | "System";
type Def = { id: string; label: string; description: string; group: FeatureGroup; default: boolean; needs?: string; locked?: boolean; agents?: string };
const REGISTRY = [
  // Calendar: everything the OS has a date for, in a month or a list, with a tick of its own (server/calendar-dates.ts)
  { id: "calendar", label: "Calendar", description: "Everything with a date in one place: reminders, tasks, ship dates and school work.", group: "Work", default: false },
  { id: "projects", label: "Projects", description: "A folder per client or venture, and the scope picker in the title bar.", group: "Work", default: true },
  // the automatic GitHub invite and removal from Share → Agent Bridge Keys (server/project-repo.ts): off until the owner
  // has seen a first real invite on a throwaway repo; the repo slot, its link and GitHub's own access page don't need it
  { id: "projectRepoInvites", label: "GitHub Repo Invites", description: "Share → Agent Bridge Keys can invite someone to the project's private GitHub repo, and take them off again, with this computer's GitHub sign-in.", group: "Work", default: false, needs: "projects" },
  { id: "projectAi", label: "Open in ChatGPT or Claude", description: "Share → Open in ChatGPT or Claude lets someone you invite open one shared project in their own ChatGPT or Claude, and nothing else on this OS.", group: "Work", default: false, needs: "projects" },
  // a contained checker run by the owner, on a project's own website only (server/project-security.ts); needs Python 3
  { id: "securityCheck", label: "Security Check", description: "A score and a fix list for a project's own website and email, read from what any visitor already sees. You run it from the project page.", group: "Work", default: false, needs: "projects" },
  { id: "callDesk", label: "Call Desk", description: "Connect a team Call Desk for Today's Calls, assigned leads and call logging on your phone.", group: "Work", default: false },
  { id: "jot", label: "Jot", description: "Sticky notes, tasks, the daily don't-forget list, reminders and the phones' clipboard.", group: "Work", default: true },
  { id: "memory", label: "Memory", description: "Shared Obsidian-compatible Markdown notes broken down by which AI wrote them.", group: "Work", default: true },
  { id: "finance", label: "Finance", description: "Accounts, transactions, bills and invoices.", group: "Work", default: true },
  { id: "office", label: "Office", description: "Documents, spreadsheets, presentations and PDFs, edited and signed here.", group: "Work", default: true },
  { id: "pages", label: "Pages", description: "Notion-style pages and databases: tables, boards and calendars, linked together.", group: "Work", default: false },
  { id: "school", label: "School", description: "Classes and assignments from Canvas: due dates, a folder per assignment, submit from here.", group: "Work", default: false },
  { id: "family", label: "Family", description: "The family calendar month, with work meetings shown as busy, your agent's outing and date ideas, and Accept to have one planned.", group: "Work", default: true },
  { id: "kitchen", label: "Kitchen", description: "Family → Kitchen: the week's dinners, the shopping list by store, what's in the house, a weekly fridge clean-out and the month's food budget. Plain rules only; no agent plans it.", group: "Work", default: true, needs: "family" },
  // Messages (server/messages.ts, docs/MESSAGES.md): sealed person-to-person chat with another owner's OS; the owner's own
  { id: "messages", label: "Messages", description: "Talk privately with someone on their own OS: messages, locked notes for a password or key, and quick questions, sealed so only their OS can open them. Never agents.", group: "Work", default: false },
  { id: "crew", label: "Crew", description: "The agent roster and chats with each agent.", group: "Crew", default: true },
  { id: "rooms", label: "Rooms", description: "Group chats with several agents at once.", group: "Crew", default: true, needs: "crew" },
  { id: "channels", label: "Channels", description: "Your own channels in Crew, in sections: drop notes and links, talk to an agent in one, and have your agents post their recaps there.", group: "Crew", default: true, needs: "crew" },
  // Send modes: Queue, Steer and Interrupt beside a chat's Send button.
  // Chat autocomplete (server/chat-complete.ts, src/components/GhostText.tsx): off until the owner turns it on, and absent
  // with no completion model in the config (crew.complete)
  { id: "chatComplete", label: "Chat Autocomplete", description: "Grey words in a Crew chat's message box suggest how your sentence ends: Tab takes them, Esc drops them. The end of what you type goes to this OS's completion model only, and only while this is on. On a computer with a keyboard.", group: "Crew", default: false, needs: "crew" },
  { id: "sendModes", label: "Send Modes", description: "Queue, Steer and Interrupt always in the list beside a chat's Send button, Queue first: while the agent is busy, a new message waits its turn instead of starting another reply.", group: "Crew", default: true, needs: "crew" },
  { id: "skills", label: "Skills", description: "Each agent's skills: what they do, how much they're used, which nobody has touched in a month, and what Hermes' curator last did with them. Read-only.", group: "Crew", default: true, needs: "crew" },
  { id: "crewSearch", label: "Crew Search", description: "One search across every crew conversation.", group: "Crew", default: true, needs: "crew" },
  { id: "approvals", label: "Approvals", description: "What an agent is waiting on you to OK, answered from the OS.", group: "Crew", default: true, needs: "crew" },
  { id: "usage", label: "AI Usage", description: "What the agents' AI use costs against your subscriptions.", group: "Crew", default: true, needs: "crew" },
  { id: "recap", label: "Year Recap", description: "Crew → Year Recap: your year with your agents, told in a dozen moving screens, with a picture and a video to share. It counts messages and steps on this OS and never shows what was said.", group: "Crew", default: true, needs: "crew" },
  { id: "schedules", label: "Schedules", description: "Every cron job, timer and background loop, and alerts when one fails.", group: "Crew", default: true, needs: "crew" },
  { id: "content", label: "Content Studio", description: "Video projects, scripts, slides, X and Instagram drafts, ideas, boards.", group: "Make", default: true },
  { id: "youtube", label: "YouTube Downloads", description: "Save a video with its transcript into the Library (in Content → Ideas).", group: "Make", default: true, needs: "content" },
  { id: "music", label: "Music", description: "Songs from YouTube as tagged MP3s for a music player like an iPod: import a list, download all.", group: "Make", default: false, needs: "youtube" },
  { id: "studio", label: "Studio", description: "Image generation.", group: "Make", default: true },
  { id: "googleImages", label: "Google Images", description: "A second image engine in Studio: Google's image model through the Antigravity CLI, on your Google AI plan.", group: "Make", default: true, needs: "studio" },
  { id: "imageTools", label: "Image Tools", description: "Resize, compress, cut out a background, vectorize.", group: "Make", default: true, needs: "studio" },
  { id: "motion", label: "Motion", description: "Motion graphics written by a model and rendered here.", group: "Make", default: true, needs: "studio" },
  { id: "voice", label: "Voice", description: "Text to speech.", group: "Make", default: true, needs: "studio" },
  { id: "songs", label: "Songs", description: "Original songs made on your own GPU (ACE-Step): describe one, or give the style and lyrics.", group: "Make", default: true, needs: "studio" },
  { id: "video", label: "Video", description: "Short clips from a prompt: free on your own GPU (ComfyUI), or paid per second through Higgsfield, with the price before you make it.", group: "Make", default: true, needs: "studio" },
  { id: "library", label: "Library", description: "Every image, video, audio file and document in one place.", group: "Make", default: true },
  { id: "artifacts", label: "Artifacts", description: "Small games, 3D worlds, demos and wireframes your crew makes for you. They open full screen here and in the phone app.", group: "Make", default: true,
    agents: "Anything the owner should play, try or pick from (a small game, a 3D world, a demo, a wireframe, a one-page tool) goes on the Artifacts shelf with artifacts.make, never as a loose HTML file: there it opens full screen in the app and keeps scores and answers. Read `how` in artifacts.list first. A change to one is artifacts.update with the same id." },
  { id: "files", label: "Files", description: "Browse and edit the workspaces on this machine.", group: "System", default: true },
  { id: "web", label: "Web", description: "The sites directory and the streamed browser.", group: "System", default: true },
  { id: "vault", label: "Vault", description: "Hand an agent a key or a private file without it touching chat.", group: "System", default: true },
  { id: "terminal", label: "Terminal", description: "Real shells on this machine, in the bottom panel.", group: "System", default: true },
  { id: "spotify", label: "Spotify Bar", description: "What's playing, in the title bar.", group: "System", default: true },
  { id: "market", label: "Market", description: "Skins, add-ons and setups to get for this OS, each one checked before it goes in. Off, this OS never asks for the list.", group: "System", default: true },
  { id: "review", label: "Overnight Review", description: "Each morning on Command: what failed, what's waiting on you, what's stale or unused, with a link to each and a note to hand an agent. Changes nothing.", group: "System", default: true },
  { id: "notifications", label: "Notifications", description: "The bell, banners and push to your devices.", group: "System", default: true },
  { id: "spaces", label: "Spaces", description: "Work, Family and School: the title-bar picker opens one space at a time, with only its tabs and projects.", group: "System", default: true },
  { id: "appLine", label: "Phones", description: "Connect the Baselyn app to this OS and manage connected phones.", group: "System", default: false },
  { id: "appLinks", label: "App Links", description: "Links your agents send open in the Baselyn app when you tap them on your phone, in any app. Comes on by itself when you go online for Messages.", group: "System", default: false, needs: "appLine" },
  { id: "desktopLine", label: "Desktop Browser for Agents", description: "Let approved agents use their own tabs in the owner's desktop browser.", group: "System", default: false, locked: true },
  { id: "demo", label: "Demo Mode", description: "The DEMO switch: sample data for recordings and screenshots.", group: "System", default: true },
] as const satisfies readonly Def[];

// the add-ons' switch ids, as literal types (none on main: its add-on list is empty)
type AddonFeatureKey = (typeof ADDON_DEFS)[number] extends infer A ? (A extends { features?: readonly { id: infer F }[] } ? F & string : never) : never;
export type FeatureKey = (typeof REGISTRY)[number]["id"] | AddonFeatureKey;
export type FeatureDef = { id: FeatureKey; label: string; description: string; group: FeatureGroup; default: boolean; needs?: FeatureKey; locked?: boolean; says?: string; agents?: string };
const DEFS: readonly AddonDef[] = ADDON_DEFS;
/** Every switch: the core's, with each add-on's placed after the core switch it names. */
export const FEATURE_REGISTRY: readonly FeatureDef[] = placeAfter<FeatureDef>(
  REGISTRY as readonly FeatureDef[], DEFS.flatMap((a) => (a.features ?? []) as (FeatureDef & { after?: string })[]), (f) => f.id,
).map((f) => { const { after: _after, ...def } = f as FeatureDef & { after?: string }; return def; });
/** A switch as a registry holds it, for working out what's on over a registry other than this code's own. */
export type SwitchDef = { id: string; default: boolean; needs?: string; locked?: boolean };
/** The registry a copy of this core with exactly the add-on switches `addonSwitches` has (each placed after the core
 *  switch it names): a staged copy's, with the add-ons a catalog template puts in (server/catalog.ts). */
export function registryWith(addonSwitches: readonly (SwitchDef & { after?: string })[]): SwitchDef[] {
  return placeAfter<SwitchDef & { after?: string }>(REGISTRY as readonly (SwitchDef & { after?: string })[], addonSwitches, (f) => f.id)
    .map((f) => ({ id: f.id, default: f.default, ...(f.needs ? { needs: f.needs } : {}), ...(f.locked ? { locked: true } : {}) }));
}
/** featureSettings, then effective, over `registry`: what would really be on with `config` defaults and `saved`
 *  choices (never a saved choice for a locked switch), before what the host has nothing behind. */
export function onOver(registry: readonly SwitchDef[], config: unknown, saved: unknown, locked: readonly string[] = []): Record<string, boolean> {
  const pick = (raw: unknown) => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {});
  const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
  const c = pick(config), s = pick(saved);
  const on: Record<string, boolean> = Object.fromEntries(registry.map((f) => [f.id, (f.locked || locked.includes(f.id) ? undefined : bool(Object.hasOwn(s, f.id) ? s[f.id] : undefined)) ?? bool(Object.hasOwn(c, f.id) ? c[f.id] : undefined) ?? f.default]));
  for (const f of registry) if (f.needs && !on[f.needs]) on[f.id] = false;
  return on;
}
export const FEATURE_GROUPS: FeatureGroup[] = ["Work", "Crew", "Make", "System"];
export const FEATURE_KEYS = FEATURE_REGISTRY.map((f) => f.id) as FeatureKey[];
export const isFeatureKey = (k: unknown): k is FeatureKey => typeof k === "string" && (FEATURE_KEYS as string[]).includes(k);
export type Features = Record<FeatureKey, boolean>;
/** What each switch is set to, before "needs" is applied: a saved or configured choice survives its parent going off. */
export type FeatureChoices = Partial<Record<FeatureKey, boolean>>;

/** Only the booleans for keys the registry knows. */
export function cleanChoices(raw: unknown): FeatureChoices {
  const given = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(FEATURE_KEYS.filter((k) => typeof given[k] === "boolean").map((k) => [k, given[k]])) as FeatureChoices;
}
/** The registry's defaults, with `config` on top, with `saved` on top of that (never for a locked key). */
export function featureSettings(config: unknown = {}, saved: unknown = {}, locked: readonly string[] = []): Features {
  const c = cleanChoices(config), s = cleanChoices(saved);
  return Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, (f.locked || locked.includes(f.id) ? undefined : s[f.id]) ?? c[f.id] ?? f.default])) as Features;
}
/** Settings → what's really on: an area that lives inside another goes off with it (Crew's pages with Crew, Studio's
 *  modes with Studio, YouTube downloads with Content, whose Ideas page is their only screen). */
export function effective(settings: Features): Features {
  const on = { ...settings };
  for (const f of FEATURE_REGISTRY) if (f.needs && !on[f.needs]) on[f.id] = false;
  return on;
}
/** Config `features` (or nothing) → the full effective map. */
export const resolveFeatures = (raw?: unknown) => effective(featureSettings(raw));
/** What's on, less what this host has nothing behind (`absent`): those are off whatever the switches say. */
export function present(on: Features, absent: readonly FeatureKey[] = []): Features {
  if (!absent.length) return on;
  return effective(Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, on[f.id] && !absent.includes(f.id)])) as Features);
}
/** Why an area isn't on this host at all (AGENTS.md §4): it isn't offered in Settings → Features and stays off. */
export const ABSENT_WHY: Partial<Record<FeatureKey, string>> = {
  rooms: "group chats need two members or more: a second agent, Claude or Codex installed here, or an AI connected in Settings → Connect an AI",
  family: "there's no family calendar connected here (family.calendar), and it isn't a copy of another OS's (family.replica)",
  kitchen: "it's turned on in the config (family.kitchen) where Family has a calendar of its own; on a family copy it comes over from the owner's OS",
  googleImages: "there's no Google image engine set up here (studio.google: the Antigravity CLI, signed in)",
  chatComplete: "there's no completion model set up here (crew.complete), or this OS asks nobody to sign in",
  messages: "set up a sign-in for this OS first",
  securityCheck: "there's no Python 3 on this computer to run it with",
  spaces: "spaces are set up for the owner's own OS (config \"spaces\": true turns them on here)",
  songs: "there's no song service connected here (studio.songsUrl)",
  video: "there's no video engine connected here (studio.video.comfyUrl, studio.video.xai, or a Higgsfield key)",
};
Object.assign(ABSENT_WHY, ...DEFS.map((a) => a.absentWhy ?? {})); // the add-ons' own reasons

// Which area a request belongs to (first match wins). The server answers 404 for an area that's off, and demo mode's
// sample router does the same, so a switched-off area is off there too.
const ROUTES: [RegExp, FeatureKey][] = [
  [/^\/os\/api\/app-line(\/|$)/, "appLine"],
  [/^\/os\/api\/(?:agent\/browser|desktop\/line)(?:\/|$)/, "desktopLine"],
  [/^\/os\/api\/calendar(\/|$)/, "calendar"],
  [/^\/os\/api\/(agent\/)?(finance|invoices|quotes)(\/|$)/, "finance"],
  [/^\/os\/api\/(agent\/)?school(\/|$)/, "school"],
  [/^\/os\/api\/(agent\/)?family\/kitchen(\/|$)/, "kitchen"], // Family → Kitchen (server/kitchen.ts), and the household agent's look (server/kitchen-agent.ts)
  [/^\/os\/api\/(agent\/)?family(\/|$)/, "family"],
  [/^\/os\/api\/family-sync(\/|$)/, "family"], // a family copy kept in step by the owner's OS (server/family-sync.ts)
  [/^\/os\/api\/family-notes(\/|$)/, "family"], // the notes relay's two routes (server/family.ts, server/family-copy.ts)
  [/^\/os\/api\/(messages|people\/v1)(\/|$)/, "messages"], // Messages: the owner's routes and the door another OS knocks on (server/messages.ts)
  [/^\/os\/api\/spaces(\/|$)/, "spaces"],
  [/^\/os\/api\/(agent\/)?pages(\/|$)/, "pages"],
  [/^\/os\/api\/(agent\/)?youtube(\/|$)/, "youtube"],
  [/^\/os\/api\/(agent\/)?music(\/|$)/, "music"],
  [/^\/os\/api\/(agent\/)?(content|ig)(\/|$)/, "content"],
  [/^\/os\/api\/(boards|previews)(\/|$)/, "content"],
  [/^\/os\/share\//, "content"],
  [/^\/os\/api\/schedules(\/|$)/, "schedules"],
  [/^\/os\/api\/(agent\/)?review(\/|$)/, "review"],
  [/^\/os\/api\/skills(\/|$)/, "skills"],
  [/^\/os\/api\/approvals(\/|$)/, "approvals"],
  [/^\/os\/api\/(usage|spend|codex-usage|agent\/usage)(\/|$)/, "usage"],
  [/^\/os\/api\/recap(\/|$)/, "recap"],
  [/^\/os\/api\/catalog(\/(?!studio\/)|$)/, "market"], // the Market; Skin Studio makes its own and stays with Look
  [/^\/os\/api\/rooms(\/|$)/, "rooms"],
  [/^\/os\/api\/voice\/realtime(\/|$)/, "crew"],
  [/^\/os\/api\/connectors(\/|$)/, "crew"], // Settings → Connect an AI (server/connectors.ts): under Crew, never Rooms, since connecting one is what can bring Rooms
  [/^\/os\/api\/(agent\/)?channels(\/|$)/, "channels"],
  [/^\/os\/api\/crew\/search(\/|$)/, "crewSearch"],
  [/^\/os\/api\/crew\/complete$/, "chatComplete"],
  [/^\/os\/api\/projects\/[^/]+\/(repo-access$|repo-grants(\/|$)|bridge-keys\/[^/]+\/repo-invite$)/, "projectRepoInvites"],
  [/^\/os\/api\/projects\/[^/]+\/ai(\/|$)/, "projectAi"],
  [/^\/os\/api\/projects\/[^/]+\/security(\/|$)/, "securityCheck"],
  [/^\/os\/api\/comms\/[^/]+\/sessions\/[^/]+\/project$/, "projects"],
  [/^\/os\/api\/(agent\/)?asks(\/|$)/, "crew"],
  [/^\/os\/api\/(agent\/)?secrets(\/|$)/, "crew"], // the secret card (server/secret-asks.ts)
  [/^\/os\/api\/(comms|fleet)(\/|$)/, "crew"],
  [/^\/os\/api\/agent\/crew(\/|$)/, "crew"],
  [/^\/os\/api\/(agent\/)?(projects|checks)(\/|$)/, "projects"],
  [/^\/os\/api\/project-chats$/, "projects"],
  [/^\/os\/api\/connected-projects(\/|$)/, "projects"],
  [/^\/os\/api\/share-addresses(\/|$)/, "projects"],
  [/^\/os\/api\/agent\/images(\/|$)/, "googleImages"], // the crew's pictures come from Studio's Google engine
  [/^\/os\/api\/studio\/motion(\/|$)/, "motion"],
  [/^\/os\/api\/workers?(\/|$)/, "motion"], // computers that render (server/workers.ts): Motion's renders, for now
  [/^\/os\/api\/(studio\/tools|agent\/image-tools)(\/|$)/, "imageTools"], // Studio's page, and the crew's imagetools.*
  [/^\/os\/api\/tts$/, "voice"],
  [/^\/os\/api\/agent\/voice(\/|$)/, "voice"], // the crew's takes come from Studio → Voice's xAI key
  [/^\/os\/api\/(studio|agent)\/songs(\/|$)/, "songs"],
  [/^\/os\/api\/studio\/video(\/|$)/, "video"],
  [/^\/os\/api\/studio(\/|$)/, "studio"],
  [/^\/os\/api\/files(\/|$)/, "files"],
  [/^\/os\/api\/(office|signer)(\/|$)/, "office"], // the editors' files, saved signatures, the signing certificate and the CAC helper's door; file previews (/os/api/preview) are not Office's
  [/^\/os\/api\/agent\/pdf(\/|$)/, "office"], // agents' PDF forms (pdf.fields, pdf.fill, pdf.prepare)
  [/^\/os\/(api\/)?(agent\/)?jot(\/|$)/, "jot"],
  [/^\/os\/api\/(agent\/)?memory(\/|$)/, "memory"],
  [/^\/os\/api\/services$/, "web"],
  [/^\/os\/api\/vps-traffic$/, "web"],
  [/^\/os\/api\/agent\/sites$/, "web"],
  [/^\/os\/browser\/ws$/, "web"],
  [/^\/os\/(api\/)?agent-browser(\/|$)/, "web"],
  [/^\/os\/api\/vault(\/|$)/, "vault"],
  [/^\/os\/(api\/)?pty(\/|$)/, "terminal"],
  [/^\/os\/(api\/)?spotify(\/|$)/, "spotify"],
  [/^\/os\/api\/notify(\/|$)/, "notifications"],
];
// the add-ons' routes come after the core's (an add-on's paths are its own, so the order only matters inside one)
ROUTES.push(...DEFS.flatMap((a) => (a.routes ?? []) as [RegExp, FeatureKey][]));
export const FEATURE_OFF = "this feature is off on this OS";

/** The switched-off area a path belongs to, or null when it's allowed. */
export function featureOff(pathname: string, f: Features): FeatureKey | null {
  // the Library's files are what Studio makes, Crew receives and Projects hold, so its routes stay while any of them is on
  if (/^\/os\/api\/(agent\/)?library(\/|$)/.test(pathname)) return f.library || f.studio || f.crew || f.projects || f.content ? null : "library";
  // the live channel also carries the Crew list's and Crew chats' live updates, and Messages': it stays up while Crew or
  // Messages is on, with Notifications off too (nothing is raised then, server/notify.ts, so only their events come down
  // it; Messages' only to the owner's own sign-in)
  if (/^\/os\/api\/notify\/(stream|presence)$/.test(pathname)) return f.notifications || f.crew || f.messages ? null : "notifications";
  for (const [re, k] of ROUTES) if (re.test(pathname)) return f[k] ? null : k;
  return null;
}

/** GET / PUT /os/api/features: what Settings → Features shows. `settings` is each switch as set; `features` is what's
 *  really on (a child is off while its parent is); `locked` can't be changed here; `absent` isn't on this host at all
 *  (no song service, a single agent) and isn't shown. */
/** byItself: the switches nobody has set, which the OS turns on and off as things change (App Links: server/online.ts). */
export type FeaturesState = { features: Features; settings: Features; byItself?: FeatureKey[]; defaults: Features; locked: FeatureKey[]; absent: FeatureKey[]; registry: readonly FeatureDef[] };

// What a skin hands the UI (the server validates skin.json and fills this in; null = the built-in Field Manual look).
export type SkinInfo = {
  name: string; v: string; defaultTheme: "dark" | "light" | "system" | null; themeColor: { dark: string | null; light: string | null };
  logo: string | null; logoDark: string | null; mascot: string | null; loader: "mascot" | "logo";
  portraits: Record<string, string>; // agent id → its picture
};
// spaces: Settings → Spaces as saved on the server (server/spaces.ts): the owner's own tabs per space (null = the
// defaults in lib/spaces.ts), the views there were when he chose, and whether uploads take the standard name
export type SpacesPayload = { views: Record<string, string[]> | null; known: string[]; uploadNames: "keep" | "standard" };
/** Who the page was served to (server/people.ts): on a team space a person signs in as owner, caller or viewer. */
// shared: for a family sign-in, the areas the owner shares beyond the Family month (config family.signin; server/people.ts)
export type Me = { name: string; role: "owner" | "caller" | "viewer" | "family"; team: boolean; shared?: "finance"[] };
// familyCopy: this OS's Family is a copy of another OS's (config family.replica; server/family-copy.ts)
export type InstancePayload = { instance: Instance; features: Features; absent?: FeatureKey[]; skin: SkinInfo | null; spaces?: SpacesPayload | null; me?: Me; familyCopy?: boolean;
  /** The layout template the owner picked (src/lib/layouts.ts, server/layout.ts). */
  layout?: string;
  /** The owner's picture of their agent (server/layout.ts), by version, when one is put up. */
  agentPicture?: string;
  /** What Studio calls the machine songs and free clips are made on (config studio.gpuName; "Helios" on the owner's OS). */
  gpu?: string };
