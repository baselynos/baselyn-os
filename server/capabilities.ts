// Live map of what this OS already has built, which areas are on/off/absent, and how an agent or new build should
// connect to or extend it instead of rebuilding existing features. Generated directly from FEATURE_REGISTRY, the active
// feature state, the loaded add-ons, and the live agent action catalog so it never goes stale.
import {
  ABSENT_WHY,
  FEATURE_GROUPS,
  FEATURE_KEYS,
  FEATURE_REGISTRY,
  featureOff,
  type FeatureGroup,
  type FeatureKey,
  type Features,
} from "../src/lib/instance-defs.ts";
import type { AddonDef } from "../src/lib/addon.ts";
import { ADDON_DEFS } from "../addons/defs.ts";
import type { Action } from "./agent-routes.ts";
import { config } from "./config.ts";
import * as shareAddresses from "./share-addresses.ts";
import * as features from "./features.ts";
import { OWNER, PRODUCT } from "./instance.ts";
import * as layout from "./layout.ts";
import * as onboarding from "./onboarding.ts";
import * as skin from "./skin.ts";
import { conflictBriefLine, readCachedConflict } from "./update-conflict.ts";

// Short, practical reuse guidance per core area so any agent starting a new build knows how to plug into the OS.
const CONNECT_HINTS: Partial<Record<FeatureKey, string>> = {
  projects: "Use Projects (projects.*, checks.*, /share/p/<token>) for client/venture hubs, tasks, decisions, links, build checks and previews instead of building a custom tracker or client portal. The share link is the client portal: where the project stands (Plan → Live), what it's waiting on the client for (projects.portal reads it; projects.waiting.add suggests an item the owner shows), and the owner's sign-off requests, which the client approves or sends back on the link with the collaborator PIN. Every project has a shelf: log every publish with projects.posted.add, check projects.made.list before making new assets, and hand the owner a file's preview link (projects.files.latest) instead of a raw .md path. Another person's OS connects to one shared project here over the project bridge (a project key from the Share panel; it shows on their OS under Projects → Connected), the phone app's Projects page works in three modes (this OS's own projects, connected projects, and shared files), and share links can go out over public HTTPS on one or more web addresses for sharing (projects.shareBaseUrl and the owner's Settings → Web addresses for sharing; each project picks one; docs.get bridge-only-caddy).",
  jot: "Use Jot (jot.*) for quick tasks, notes, daily checklists and reminders instead of adding a new to-do store.",
  memory: "Use Memory (memory.*) to search and save Obsidian-compatible Markdown notes broken down by which AI wrote them.",
  finance: "Use Finance (finance.*, invoices.*, quotes.*) for read-only balances/spending/bills/plans and numbered invoice or quote drafts — never hand-render invoices.",
  office: "Use Office (pdf.fields, pdf.fill, pdf.prepare) and built-in doc/sheet/slide/PDF viewers and signing instead of building custom document or PDF form tools.",
  pages: "Use Pages (pages.*) for structured docs, Notion-style wikis, tables, boards and databases instead of building a custom CMS or CRUD list.",
  school: "Use School (school.get) for Canvas classes, due dates and assignment folders.",
  family: "Use Family (family.*) for household calendar planning, outing ideas and wish lists.",
  kitchen: "Use Family -> Kitchen for weekly dinners, grocery lists and pantry/budget tracking.",
  crew: "Use Crew (crew.*, asks.*) for agent chat, sessions and owner approval/question asks instead of building a custom agent chat UI.",
  rooms: "Use Rooms for multi-agent group conversations instead of building a new multi-agent chat.",
  channels: "Use Channels (channels.list, channels.message) to post recaps, finds and heads-ups into the owner's own channels in Crew instead of wiring up Discord, Slack or a new feed.",
  crewSearch: "Use Crew Search to search across agent conversations.",
  approvals: "Use Approvals for owner go/no-go approval queues.",
  usage: "Use AI Usage for token and subscription spend tracking.",
  schedules: "Use Schedules for cron jobs, timers and failure alerts.",
  content: "Use Content (content.*, ig.*, x.*) for video scripts, media handoff, Instagram posts/grids, X drafts, idea boards and visual explainers.",
  youtube: "Use YouTube Downloads (youtube.*) to save reference videos and transcripts into the Library.",
  music: "Use Music for tagged MP3 playlist downloads.",
  studio: "Use Studio for image generation (and googleImages via images.*) instead of wiring separate image pipelines.",
  googleImages: "Use images.make / images.list to generate images straight into the Library.",
  imageTools: "Use Image Tools (imagetools.*) to cut out a background, resize, hit a file size or trace a logo into an SVG, straight into the Library, instead of calling an image service yourself.",
  motion: "Use Studio -> Motion (motion.*) for programmatic motion graphics and frame-by-frame review.",
  voice: "Use Studio -> Voice (voice.*) for text-to-speech takes saved into the Library.",
  songs: "Use Studio -> Songs (songs.*) for local GPU song generation.",
  video: "Use Studio -> Video for short AI video clips.",
  library: "Use Library (library.*) as the shared asset store with tagging and project folders instead of creating ad-hoc upload folders.",
  files: "Use Files to browse and edit configured workspaces.",
  web: "Use Web (sites.*) to register local/public apps and open them in the built-in or streamed browser.",
  vault: "Use Vault to hand secrets or private files to agents safely without touching chat.",
  terminal: "Use the built-in Terminal panel for shell sessions on this host.",
  notifications: "Use Notifications for web push alerts and banners.",
  review: "Use Overnight Review (review.get) for morning health summaries.",
  spaces: "Use Spaces to scope tabs and projects by Work, Family or School.",
  messages: "Messages is the owner's own, between them and other owners: agents have no inbox here. Before you say what's private or what going online means, read `online` in health and the doc `online` (docs.get).",
  appLinks: "Hand the owner the `link` an action gives you, exactly as it is, and never type an OS address by hand: the OS picks the kind that opens where they are. It comes on by itself when the owner goes online for Messages. What baselynos.app is and isn't sent of a link: `online` in health, and the doc `online`.",
  appLine: "Use Phones for pairing and syncing with the mobile companion app.",
  desktopLine: "Use Desktop Browser for Agents (browser.*) for owner-approved desktop browser tabs.",
};

const ALL_OFF = Object.fromEntries(FEATURE_KEYS.map((k) => [k, false])) as Features;

export type AreaCapability = {
  id: FeatureKey;
  label: string;
  group: FeatureGroup;
  description: string;
  status: "on" | "off" | "absent";
  reason?: string;
  actions: string[];
  connect?: string;
};

export type CapabilitiesReport = {
  product: string;
  owner: string;
  layout: string;
  skin: string | null;
  installedSkins: string[];
  ownerProfile?: onboarding.OwnerProfileSummary;
  summary: string;
  counts: { on: number; off: number; absent: number; actions: number; addons: number };
  areas: AreaCapability[];
  addons: { id: string; features: string[] }[];
  extend: {
    checkFirst: string;
    checkHealth: string;
    readDocs: string;
    useExisting: string;
    connectProject: string;
    buildAddon: string;
    customizeLook: string;
  };
};

/** Group each agent action under the feature switch that owns its route. */
function actionsByArea(actions: readonly Action[]): Map<FeatureKey, string[]> {
  const map = new Map<FeatureKey, string[]>();
  for (const a of actions) {
    const area = featureOff(a.path.replace(/:[a-z]+/g, "x"), ALL_OFF);
    if (!area) continue;
    const list = map.get(area) ?? [];
    list.push(a.name);
    map.set(area, list);
  }
  return map;
}

/** Projects' hint, with whether this OS has a public share address on right now (only when Projects is on). */
function projectsHint(enabled: boolean) {
  if (!enabled) return CONNECT_HINTS.projects;
  const all = shareAddresses.list().addresses;
  const base = all[0]?.origin ?? null;
  const more = all.slice(1).map((a) => `${a.origin} (${a.label})`);
  const live = base
    ? ` A public share address is on here: share links and OS connect codes start with ${base} unless a project picks another${more.length ? ` (also: ${more.join(", ")})` : ""}. The OS answers only share links and the bridge on a share address that isn't in allowedHosts; on one that is, the OS answers everything and the edge server is the only guard. An address whose last check failed isn't used for new links or connect codes. Agents can read the addresses (health) but not add or remove them: that's the owner's, in Settings → Web addresses for sharing.`
    : " No public share address is set here, so share links use the address the OS is opened on. The owner adds one in Settings → Web addresses for sharing.";
  return CONNECT_HINTS.projects + live;
}

/** Full live capability map for this OS instance (optionally filtered to a scoped AI's allowed areas). */
export function report(actions: readonly Action[], areaAllowed?: (id: FeatureKey) => boolean, scoped = false): CapabilitiesReport {
  const st = features.state();
  const absent = new Set(st.absent);
  const byArea = actionsByArea(actions);
  const areas: AreaCapability[] = FEATURE_REGISTRY
    .filter((f) => !areaAllowed || areaAllowed(f.id))
    .map((f) => {
    const status: AreaCapability["status"] = absent.has(f.id) ? "absent" : st.features[f.id] ? "on" : "off";
    const entry: AreaCapability = {
      id: f.id,
      label: f.label,
      group: f.group,
      description: f.description,
      status,
      actions: byArea.get(f.id) ?? [],
    };
    if (status === "absent" && ABSENT_WHY[f.id]) entry.reason = ABSENT_WHY[f.id];
    const hint = f.id === "projects" ? projectsHint(status === "on") : CONNECT_HINTS[f.id] ?? f.agents;
    if (hint) entry.connect = hint;
    return entry;
  });

  const onAreas = areas.filter((a) => a.status === "on");
  const offAreas = areas.filter((a) => a.status === "off");
  const absentAreas = areas.filter((a) => a.status === "absent");
  const grouped = FEATURE_GROUPS
    .map((g) => {
      const names = onAreas.filter((a) => a.group === g).map((a) => a.label);
      return names.length ? `${g}: ${names.join(", ")}` : "";
    })
    .filter(Boolean)
    .join(" | ");

  const activeSkin = scoped ? null : skin.info();
  const profile = scoped ? null : onboarding.ownerProfile();
  const defs: readonly AddonDef[] = scoped ? [] : ADDON_DEFS;
  const addons = defs.map((a) => ({
    id: a.id,
    features: (a.features ?? []).map((f) => f.id),
  }));

  return {
    product: PRODUCT,
    owner: OWNER,
    layout: scoped ? "scoped" : layout.current(),
    skin: activeSkin?.name ?? null,
    installedSkins: scoped ? [] : skin.installedSkins().map((s) => s.id),
    ...(profile ? { ownerProfile: profile } : {}),
    summary: scoped
      ? `This scoped AI connection has access to ${onAreas.length} active area${onAreas.length === 1 ? "" : "s"}${grouped ? ` (${grouped})` : ""}.`
      : `${PRODUCT} has ${onAreas.length} active built-in areas (${grouped}). Check this map before building standalone tools, portals, or duplicate features.`,
    counts: {
      on: onAreas.length,
      off: offAreas.length,
      absent: absentAreas.length,
      actions: actions.length,
      addons: addons.length,
    },
    areas,
    addons,
    extend: scoped
      ? {
          checkFirst: "Only the areas listed in `areas` are enabled for this scoped AI connection.",
          checkHealth: "OS diagnostics are reserved for full crew keys.",
          readDocs: "OS architecture docs are reserved for full crew keys.",
          useExisting: "Use the listed `actions` within your permitted areas.",
          connectProject: "Projects access is only available when granted in Settings -> AI access.",
          buildAddon: "Not applicable to scoped external connections.",
          customizeLook: "Not applicable to scoped external connections.",
        }
      : {
          checkFirst: "Before designing or building a dashboard, portal, document/PDF/invoice tool, media pipeline, task/note store, or agent UI, check `areas` here so you do not rebuild what the OS already provides.",
          checkHealth: "Call `health` (GET /os/api/agent/health, `bwos health`, MCP `bwos_health`) for live OS status: running commit, failing schedules and background jobs, the phone line, connected projects and the bridge's public share address. Its `issues` list says what's wrong in plain words. Read-only, never returns secrets.",
          readDocs: "Call `docs.list` / `docs.get` (GET /os/api/agent/docs, /os/api/agent/docs/<slug>) for docs matched to the version that's running: start with `overview`, then call `docs.list` to see the guides available on this OS (`addons`, `skins`, `bridge-only-caddy`, install and update guides).",
          useExisting: "Call the listed `actions` via bwos-mcp or the `bwos` CLI. Areas marked `off` are already built and can be switched on in Settings -> Features without writing code.",
          connectProject: "Standalone apps and client projects connect to the OS through Projects (projects.handoff, projects.tasks.*, projects.links.*, projects.decisions.*, checks.push, projects.ping to tell the owner or people on a project something now), Sites (sites.add), and Library (library.*).",
          buildAddon: "New OS-native features or blocks belong in `addons/<id>/` with an `addon.json` manifest (see addons/README.md) rather than editing core files, so core updates continue to merge cleanly.",
          customizeLook: "Custom themes, branding, icons, or UI looks belong in a Skin (docs/SKINS.md) installed via Settings -> Market or a host skin folder so the OS stays updatable.",
        },
  };
}

/** Compact one-paragraph brief for MCP initialize instructions (same pattern as a session capability header). */
export function promptBrief(actions: readonly Action[], areaAllowed?: (id: FeatureKey) => boolean, scoped = false): string {
  const r = report(actions, areaAllowed, scoped);
  const byGroup = FEATURE_GROUPS
    .map((g) => {
      const labels = r.areas.filter((a) => a.status === "on" && a.group === g).map((a) => a.label);
      return labels.length ? `${g} (${labels.join(", ")})` : "";
    })
    .filter(Boolean)
    .join("; ");
  if (scoped) {
    return `Scoped AI connection. Active permitted areas: ${byGroup || "none"}. Use only the listed actions.`;
  }
  return `Active built-in areas: ${byGroup}. Before building a new tool, dashboard, portal, document/invoice flow, media pipeline, or UI that might overlap the OS, call bwos_capabilities first to check what already exists and how to connect (MCP/CLI, Projects, addons/<id>/, or skins so core updates stay clean). Call bwos_health for live OS status (failing schedules and background jobs, the phone line, connected projects and the bridge's share address), and bwos_docs_list / bwos_docs_get for version-matched docs on this OS's architecture, add-ons, skins and the project bridge (start with "overview"). Messages to other owners, and links that open in the phone app, can go through baselynos.app: before you tell the owner whether something is private, or help them go online, read "online" in bwos_health and the doc "online".${crewLines(r).map((l) => ` ${l}`).join("")}${updateConflictBrief()}`;
}

/** What an area that's on wants every agent to know from the start (its switch's `agents` line, src/lib/instance-defs.ts
 *  and src/lib/addon.ts): an area's name alone doesn't change how an agent already does a thing. */
export function crewLines(r: CapabilitiesReport): string[] {
  const on = new Set(r.areas.filter((a) => a.status === "on").map((a) => a.id));
  return FEATURE_REGISTRY.flatMap((f) => (f.agents && on.has(f.id) ? [f.agents] : []));
}

/** The Update Conflict Radar's line, read from data/update-conflict.json only (no git, no network), so every MCP
 *  session on a self-updating install starts knowing which files a pending core update collides with. */
function updateConflictBrief(): string {
  const r = readCachedConflict();
  return r ? ` ${conflictBriefLine(r)}` : "";
}
