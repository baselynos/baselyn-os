// The sidebar's groups: areas that belong together share one button, and the areas inside are tabs across the top of the
// page (2026-12-24: the bar had grown to 24 buttons). A group is only how the bar is drawn:
// every area keeps its id, its link, its place in the saved order, its switch and its hide. An add-on's view names the
// group it joins (addons/<id>/client.ts `group`). No DOM and no React: the store, Help and the tests share it.
import { homeFirstAlphabeticalNav } from "./navigation.ts";
import type { AddonClient } from "./addon.ts";
import { ADDON_CLIENTS } from "../../addons/client.ts";

export type NavGroupId = "command" | "projects" | "content" | "files" | "notes" | "sales" | "vault" | "more";
/** `views`: the core areas in it, in the order their tabs show; an add-on's come after them. A group with one area
 *  showing is that area's own button, name and all. "more" has no button of its own: its areas are in the bar's More. */
const CORE_GROUPS: { id: NavGroupId; label: string; views: string[] }[] = [
  { id: "command", label: "Command", views: ["command", "calendar"] },
  { id: "projects", label: "Projects", views: ["projects"] },
  { id: "content", label: "Content", views: ["content", "studio"] },
  { id: "files", label: "Files", views: ["files", "library", "office", "artifacts"] },
  { id: "notes", label: "Notes", views: ["jot", "memory", "pages"] },
  { id: "sales", label: "Sales", views: [] },
  { id: "vault", label: "Vault", views: ["vault"] },
  { id: "more", label: "More", views: ["music", "browser"] },
];
const joins = (ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => (c.views ?? []).filter((v) => v.group).map((v) => ({ view: v.id, group: v.group!, at: v.groupAt ?? 99 }))).sort((a, b) => a.at - b.at);
export const NAV_GROUPS = CORE_GROUPS.map((g) => ({ ...g, views: [...g.views, ...joins.filter((j) => j.group === g.id).map((j) => j.view)] }));
const groupOf = (view: string) => NAV_GROUPS.find((g) => g.views.includes(view));

export type NavRow<V extends string = string> = { id: V; label: string; hidden: boolean };
export type NavItem<V extends string = string> = {
  id: string; // the group's id, or the area's own when it stands alone
  label: string;
  group: boolean; // more than one area behind this button
  views: NavRow<V>[]; // the areas in it that show, first one first; with `all`, the hidden ones too
  hidden: boolean; // nothing in it shows (only with `all`)
  key: string; // ⌘ number
};
export type NavBar<V extends string = string> = { top: NavItem<V>[]; bottom: NavItem<V>[]; more: NavRow<V>[] };

/** The bar's buttons for the areas in their saved order (lib/store.tsx navGroups). A group sits where its first area is,
 *  and holds the rest wherever they were. `all` keeps hidden areas (Settings → Sidebar); `alphabetical` sorts by the
 *  button's own name. */
export function navBar<V extends string>(rows: { top: readonly NavRow<V>[]; bottom: readonly NavRow<V>[] }, opt: { grouped: boolean; all?: boolean; alphabetical?: boolean }): NavBar<V> {
  const every = [...rows.top, ...rows.bottom], done = new Set<string>(), more: NavRow<V>[] = [];
  const side = (list: readonly NavRow<V>[]) => {
    const out: NavItem<V>[] = [];
    for (const r of list) {
      if (r.hidden && !opt.all) continue;
      const g = opt.grouped ? groupOf(r.id) : undefined;
      if (g?.id === "more") { more.push(r); continue; }
      if (!g) { out.push({ id: r.id, label: r.label, group: false, views: [r], hidden: r.hidden, key: "" }); continue; }
      if (done.has(g.id)) continue;
      done.add(g.id);
      const views = g.views.flatMap((v) => every.filter((x) => x.id === v && (opt.all || !x.hidden)));
      const one = views.length === 1;
      // a layout can name Command its own way ("Home"): the group follows the area it's named after
      const own = views.find((v) => v.id === g.id);
      out.push({ id: one ? views[0].id : g.id, label: one ? views[0].label : own?.label ?? g.label, group: !one, views, hidden: views.every((v) => v.hidden), key: "" });
    }
    return out;
  };
  let top = side(rows.top);
  const bottom = side(rows.bottom);
  if (opt.alphabetical) top = homeFirstAlphabeticalNav(top);
  const last = NAV_GROUPS.find((g) => g.id === "more")!.views;
  more.sort((a, b) => last.indexOf(a.id) - last.indexOf(b.id));
  let n = 0;
  for (const x of top) if (!x.hidden && n < 9) x.key = String(++n);
  return { top, bottom, more };
}

/** Every area that moves with a button: a group's whole family (the hidden ones, and other spaces' too, so it stays
 *  together everywhere), or the one area when it's in no group. */
export const familyOf = (item: { views: readonly { id: string }[] }, grouped: boolean): string[] =>
  (grouped ? groupOf(item.views[0].id)?.views : undefined) ?? item.views.map((v) => v.id);
/** The saved order with a family put in front of another one ("end": last in the top group), or moved to the other group. */
export function moveFamily<V extends string>(at: { top: V[]; bottom: V[] }, family: readonly string[], to: { before: readonly string[] } | "end" | "other"): { top: V[]; bottom: V[] } {
  const mine = [...at.top, ...at.bottom].filter((v) => family.includes(v));
  const top = at.top.filter((v) => !family.includes(v)), bottom = at.bottom.filter((v) => !family.includes(v));
  if (to === "end") return { top: [...top, ...mine], bottom };
  if (to === "other") return at.top.some((v) => family.includes(v)) ? { top, bottom: [...mine, ...bottom] } : { top: [...top, ...mine], bottom };
  const side = top.some((v) => to.before.includes(v)) ? top : bottom;
  const i = side.findIndex((v) => to.before.includes(v));
  side.splice(i < 0 ? side.length : i, 0, ...mine);
  return { top, bottom };
}

export const holds = (item: { views: readonly { id: string }[] }, view: string) => item.views.some((v) => v.id === view);
/** The button an area is behind (null: it's in More, hidden, or not here). */
export const itemFor = <V extends string>(bar: NavBar<V>, view: string): NavItem<V> | null => [...bar.top, ...bar.bottom].find((x) => holds(x, view)) ?? null;

// Which of a group's areas its button opens: the one you were in last (this browser, until it's closed), else the first.
const last = new Map<string, string>();
export function noteView(view: string) { const g = groupOf(view); if (g) last.set(g.id, view); }
export function opens<V extends string>(item: NavItem<V>, current?: string): V {
  const here = item.views.find((v) => v.id === current); // already in it: the same area (a second click closes the side panel)
  if (here) return here.id;
  return (item.views.find((v) => v.id === last.get(groupOf(item.views[0].id)?.id ?? "")) ?? item.views[0]).id;
}
