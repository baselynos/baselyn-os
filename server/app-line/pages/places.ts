// THE LIST: which of the OS's switches are places a phone can go to (`os.areas`), and which are not.
//
// A place is an area with a screen of its own in the OS: a sidebar view (src/lib/store.tsx VIEW_FEATURE), a Crew page
// (CREW_FEATURE) or a Studio mode (STUDIO_FEATURE). Everything else in the registry (src/lib/instance-defs.ts) is a
// switch: it changes how a place behaves and has nothing to open. An add-on's switch is a place when the add-on
// gives it a sidebar view or a Crew page (addons/client.ts), so a branch with add-ons needs no line here.
//
// A new core switch must be put in one of the three lists below (test/app-line-pages-kit.test.ts fails until it is).
import { ADDON_CLIENTS } from "../../../addons/client.ts";
import type { AddonClient } from "../../../src/lib/addon.ts";
import { FEATURE_GROUPS, FEATURE_REGISTRY, type FeatureDef, type FeatureKey } from "../../../src/lib/instance-defs.ts";

/** Places, in the registry's own order (which shelf the phone shows each on: SHELVES below). */
export const PLACES: readonly FeatureKey[] = [
  // Work
  "calendar", "projects", "callDesk", "jot", "finance", "office", "pages", "school", "family", "kitchen",
  // Crew
  "crew", "rooms", "channels", "skills", "approvals", "usage", "recap", "schedules",
  // Make
  "content", "music", "studio", "imageTools", "motion", "voice", "songs", "video", "library", "artifacts",
  // System
  "files", "web", "market", "review",
];

/** Switches, not places, and why. Never listed on a phone. */
export const NOT_PLACES: Partial<Record<FeatureKey, string>> = {
  projectRepoInvites: "a part of a project's Share window",
  projectAi: "a part of a project's Share window",
  securityCheck: "a part of a project's own page",
  sendModes: "how a talk's send box behaves",
  crewSearch: "the phone has its own search",
  chatComplete: "desktop typing suggestions in Crew's message box",
  messages: "Native Messages, added in os.areas only for a paired app with the messages capability",
  memory: "Shared AI memory on the OS; the phone has no memory screen yet",
  youtube: "a part of Content's Ideas page",
  googleImages: "a second engine inside Studio",
  spotify: "a bar in the OS's title bar",
  notifications: "the bell and push settings",
  spaces: "the OS's title-bar picker",
  appLine: "the phone connection itself",
  appLinks: "how a link opens on a phone",
  desktopLine: "a connection for agents, with no screen",
  demo: "a switch for recordings",
};

/** Places that hold secrets or a shell. Never listed, and a page for one is never served. */
export const NEVER: readonly FeatureKey[] = ["vault", "terminal"];

/** Places that are listed but get no phone page: Finance stays behind its PIN on the OS. */
export const NO_PAGE: readonly FeatureKey[] = ["finance"];

/** Places the app shows inside a screen of its own, by that screen's name: `os.areas` answers them with
 *  `open: "screen"` (the fields every build of the app knows). Only for a place with no phone page. */
export const IN_SCREEN: Partial<Record<FeatureKey, string>> = { rooms: "crew" };

// an add-on's switch with a sidebar view, Crew page, Family tab, or phone place of its own
const addonPlaces = new Set<string>((ADDON_CLIENTS as readonly AddonClient[]).flatMap((client) => [
  ...(client.views ?? []).flatMap((view) => view.feature ? [view.feature] : []),
  ...(client.crewModes ?? []).map((mode) => mode.feature),
  ...(client.phonePlaces ?? []),
  ...(client.familyTabs ?? []).map((tab) => tab.feature),
]));

export const isPlace = (id: string): id is FeatureKey =>
  !(NEVER as readonly string[]).includes(id) && !Object.hasOwn(NOT_PLACES, id) && ((PLACES as readonly string[]).includes(id) || addonPlaces.has(id));
export const mayHavePage = (id: string) => isPlace(id) && !(NO_PAGE as readonly string[]).includes(id);

/** The headings of the phone's OS tab, in order: the sidebar's own groups and names (src/lib/nav-groups.ts), so the phone
 *  and the OS sort the same areas the same way. The areas that stand alone in the sidebar share one heading, Work: a
 *  heading over a single row of the same name says nothing. */
export const SHELVES = ["Work", "Crew", "Content", "Files", "Notes", "Sales", "Family and School", "More"] as const;
export type Shelf = (typeof SHELVES)[number];
const ON: Record<Shelf, readonly string[]> = {
  Work: ["calendar", "projects", "finance"],
  Crew: ["crew", "rooms", "channels", "skills", "approvals", "usage", "recap", "schedules", "review"],
  Content: ["content", "studio", "imageTools", "motion", "voice", "songs", "video"],
  Files: ["files", "library", "office", "artifacts"],
  Notes: ["jot", "pages"],
  Sales: ["callDesk", "phone"],
  "Family and School": ["family", "kitchen", "school"],
  More: ["music", "web", "market"],
};
// an add-on's place: with its sidebar view's group (one that stands alone there is Work), a Crew page with Crew, a tab
// inside Family with Family
const FROM_NAV: Record<string, Shelf> = { content: "Content", files: "Files", notes: "Notes", sales: "Sales", more: "More" };
const addonShelf = new Map<string, Shelf>((ADDON_CLIENTS as readonly AddonClient[]).flatMap((client) => [
  ...(client.crewModes ?? []).map((mode) => [mode.feature, "Crew"] as const),
  ...(client.views ?? []).flatMap((view) => view.feature ? [[view.feature, FROM_NAV[view.group ?? ""] ?? "Work"] as const] : []),
  ...(client.familyTabs ?? []).map((tab) => [tab.feature, "Family and School"] as const),
]));
const BY_REGISTRY: Record<string, Shelf> = { Work: "Work", Crew: "Crew", Make: "Content", System: "More" };
export const shelfOf = (place: FeatureDef): Shelf =>
  SHELVES.find((shelf) => ON[shelf].includes(place.id)) ?? addonShelf.get(place.id) ?? BY_REGISTRY[place.group] ?? "More";

/** Every place this code base knows, shelf by shelf (whether each is switched on is asked per request, in kit.ts). */
export const placeDefs = (): FeatureDef[] => {
  const all = FEATURE_GROUPS.flatMap((group) => FEATURE_REGISTRY.filter((feature) => feature.group === group && isPlace(feature.id)));
  const at = (shelf: Shelf, id: string) => { const i = ON[shelf].indexOf(id); return i < 0 ? 99 : i; }; // the order written above, then an add-on's
  return SHELVES.flatMap((shelf) => all.filter((place) => shelfOf(place) === shelf).sort((a, b) => at(shelf, a.id) - at(shelf, b.id)));
};
