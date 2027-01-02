// Spaces (the title-bar picker; the `spaces` feature): Work, Family and School. A space is a set of views (the sidebar and
// the tab strip show only the open space's) and a label on each project (server/projects.ts: project.json `space`, else
// its projects root's, else Work), so nothing moves on the NAS. Opening something that lives in another space (a
// notification, a search result, a deep link) moves the OS to that space. Pure: no DOM, no React, so the store, the
// server and the tests share it.
import { placeAfter, type AddonClient } from "./addon.ts";
import { ADDON_CLIENTS } from "../../addons/client.ts";
export type SpaceId = "work" | "family" | "school";
export const SPACE_IDS: SpaceId[] = ["work", "family", "school"];
export const isSpace = (v: unknown): v is SpaceId => typeof v === "string" && (SPACE_IDS as string[]).includes(v);

export type SpaceDef = {
  id: SpaceId; name: string;
  color: string; // a CSS colour (the picker's dot, the stripe)
  views: string[]; // the views it shows, in the sidebar's own order (a view in no space shows in every one)
  home: string[]; // where switching to it lands when none of its tabs is open: the first of these this OS has
  hint: string;
};
// Settings and Help are in every space (Settings is how the sidebar is changed; Help says where everything is). Government is Bruce Works work; Military lives in Work
// too.
const CORE_SPACES: SpaceDef[] = [
  {
    id: "work", name: "Work", color: "var(--signal)",
    views: ["command", "projects", "agents", "messages", "content", "studio", "library", "files", "office", "finance", "jot", "memory", "pages", "music", "browser", "vault", "help", "market", "settings"],
    home: ["command"], hint: "work, leads, clients, projects, content",
  },
  {
    id: "family", name: "Family", color: "var(--viz-3)",
    views: ["family", "agents", "messages", "jot", "library", "finance", "files", "help", "settings"],
    home: ["family", "jot"], hint: "the family calendar, outings and dates",
  },
  {
    id: "school", name: "School", color: "var(--viz-2)",
    views: ["school", "projects", "office", "pages", "library", "files", "jot", "agents", "help", "settings"],
    home: ["school", "projects", "office", "files"], hint: "classes and coursework",
  },
];
// an add-on's views join the spaces it names, after the view each names (addons/client.ts; none on main)
const ADDON_PLACES = (ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => (c.views ?? []).flatMap((v) => (v.spaces ?? []).map((p) => ({ view: v.id, ...p }))));
export const SPACES: SpaceDef[] = CORE_SPACES.map((s) => ({
  ...s, views: placeAfter<{ id: string }>(s.views.map((id) => ({ id })), ADDON_PLACES.filter((p) => p.space === s.id).map((p) => ({ id: p.view, after: p.after })), (v) => v.id).map((v) => v.id),
}));
export const spaceDef = (id: SpaceId) => SPACES.find((s) => s.id === id)!;
/** The views every space shows whatever the owner picks in Settings → Spaces. */
export const EVERY_SPACE = ["help", "settings"];
const DEFAULT_NAMED = new Set(SPACES.flatMap((s) => s.views));

// The owner's own choice (Settings → Spaces, kept on the server and handed to the page at load): which views each space
// shows, and every view there was when he chose. A view he left out of every space shows in none; a view added to the OS
// after he chose isn't in `known`, so it goes where the defaults put it.
type Custom = { views: Record<SpaceId, string[]>; known: Set<string> };
let custom: Custom | null = null;
export function setSpaceViews(v: { views: Record<string, string[]> | null; known: string[] } | null | undefined) {
  custom = v?.views ? {
    views: Object.fromEntries(SPACE_IDS.map((id) => [id, [...new Set([...(Array.isArray(v.views![id]) ? v.views![id] : []), ...EVERY_SPACE])]])) as Record<SpaceId, string[]>,
    known: new Set(v.known ?? []),
  } : null;
}
/** The views a space shows: the owner's choice, plus any view newer than it where the defaults put it. */
export function viewsOf(space: SpaceId): string[] {
  const def = spaceDef(space).views;
  if (!custom) return def;
  return [...custom.views[space], ...def.filter((v) => !custom!.known.has(v) && !custom!.views[space].includes(v))];
}
const named = (view: string) => DEFAULT_NAMED.has(view) || !!custom?.known.has(view);

/** Does this view show in this space? A view no space has ever named (one added later) shows in all of them. */
export const viewInSpace = (view: string, space: SpaceId) => !named(view) || viewsOf(space).includes(view);
/** Where a view lives: the current space when it's there, else the first space that has it. */
export const spaceForView = (view: string, current: SpaceId): SpaceId =>
  viewInSpace(view, current) ? current : SPACE_IDS.find((id) => viewsOf(id).includes(view)) ?? current;
/** Where switching to a space lands: the first of its home views it shows and this OS has, else its first view. */
export function homeOf(space: SpaceId, has: (view: string) => boolean) {
  const vs = viewsOf(space);
  return spaceDef(space).home.find((v) => vs.includes(v) && has(v)) ?? vs.find((v) => !EVERY_SPACE.includes(v) && has(v)) ?? "settings";
}

/** Which tab to show after moving to `space`: the one last open there, else the newest tab that belongs there, else
 *  none (the caller opens the space's home view). */
export function tabForSpace<T extends { id: string; view: string }>(tabs: T[], space: SpaceId, remembered?: string | null): T | null {
  const fits = (t: T) => viewInSpace(t.view, space);
  const r = remembered ? tabs.find((t) => t.id === remembered && fits(t)) : undefined;
  return r ?? [...tabs].reverse().find(fits) ?? null;
}
