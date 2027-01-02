// Each place's icon on the phone's OS tab (`Area.icon` in `os.areas`): the same icon the OS's own screens draw for it,
// by its lucide name (kebab-case, the name lucide-react 1.48.0 gives it; never an alias), or one of the OS's own
// drawings: `bw-calendar` (src/shell/TodayIcon.tsx, today's date in a calendar) and `bw-projects` (the B folder,
// src/lib/projects.tsx BwProjectsIcon).
//
// ONE table, read by the server only. The web UI keeps its own icon components; test/app-line-area-icons.test.ts reads
// the web's source (src/shell/Chrome.tsx CORE_VIEW_ICON, the Crew side panel rows, Studio's MODES, each add-on's
// ui.tsx) and fails when an icon there and a name here disagree, or when a place has no name here. Change both
// together.
//
// An add-on's place takes its name from the add-on's own `icons` (src/lib/addon.ts AddonClient), checked against
// its ui.tsx the same way. A place with no name sends no `icon`; the app then picks one itself.
import { ADDON_CLIENTS } from "../../../addons/client.ts";
import type { AddonClient } from "../../../src/lib/addon.ts";

/** Place id → icon name. Where each comes from on the OS is beside it. */
export const AREA_ICONS: Readonly<Record<string, string>> = {
  // Work
  calendar: "bw-calendar",       // sidebar (Chrome.tsx CORE_VIEW_ICON: TodayIcon)
  projects: "folder-kanban",     // sidebar (ProjectsIcon); the owner's own OS sends bw-projects, see areaIcon
  callDesk: "phone-call",        // paired phone only
  jot: "notebook-pen",           // sidebar
  finance: "landmark",           // sidebar
  office: "file-pen-line",       // sidebar
  pages: "book-open-text",       // sidebar
  school: "graduation-cap",      // sidebar
  family: "calendar-heart",      // sidebar
  kitchen: "cooking-pot",        // no icon of its own on the OS yet: the phone's pick, 2026-12-12
  inbox: "inbox",                // no icon of its own on the OS yet: the phone's pick, 2026-12-12
  // Crew
  crew: "bot",                   // sidebar ("agents")
  rooms: "messages-square",      // src/views/rooms.tsx
  channels: "hash",              // src/views/channels.tsx, each channel's row
  skills: "sparkles",            // Crew side panel row
  approvals: "shield-check",     // Crew side panel row
  recap: "party-popper",         // Crew side panel row
  usage: "chart-column",         // Crew side panel row (imported there as BarChart3)
  schedules: "calendar-clock",   // Crew side panel row
  // Make
  content: "clapperboard",       // sidebar
  music: "music",                // sidebar
  studio: "aperture",            // sidebar
  imageTools: "wrench",          // Studio's modes (src/views/studio.tsx MODES)
  motion: "film",                // Studio's modes
  voice: "mic",                  // Studio's modes
  songs: "music-2",              // Studio's modes
  video: "clapperboard",         // Studio's modes (the same shape as Content)
  library: "library",            // sidebar
  artifacts: "shapes",           // sidebar
  // System
  files: "folder-tree",          // sidebar
  web: "globe",                  // sidebar ("browser")
  market: "store",               // sidebar
  review: "moon-star",           // no icon of its own on the OS yet: the phone's pick, 2026-12-12
};

/** The OS's own drawings, by the name the phone knows them by. */
export const OWN_DRAWINGS = ["bw-calendar", "bw-projects"] as const;

// The add-ons' names, built once on first use (not at import, so loading this module reads nothing from the add-ons
// before they are set up). Each row is then one lookup.
let addonIcons: ReadonlyMap<string, string> | undefined;
const fromAddons = () => addonIcons ??= new Map((ADDON_CLIENTS as readonly AddonClient[])
  .flatMap((client) => Object.entries(client.icons ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string")));

/** The icon name for a place, or undefined (none known: the app picks). `stock` = the owner's own OS
 *  (src/lib/instance.ts `stock`), where Projects is the B folder, as `stock(BwProjectsIcon, FolderKanban)` draws it. */
export function areaIcon(id: string, stock: boolean): string | undefined {
  if (id === "projects" && stock) return "bw-projects";
  if (Object.hasOwn(AREA_ICONS, id)) return AREA_ICONS[id];
  return fromAddons().get(id);
}
