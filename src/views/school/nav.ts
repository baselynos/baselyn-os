// Where the School view is: which list (or class), and which assignment is open. Kept here rather than in the OS
// store: it's only this view's business, and a reload comes back to the same list.
import { useSyncExternalStore } from "react";
import type { Bucket } from "../../lib/school";

export type SchoolList = Bucket | "course" | "essays" | (string & {});
export const LISTS: { id: Bucket; label: string }[] = [
  { id: "today", label: "Today" }, { id: "week", label: "This Week" }, { id: "upcoming", label: "Upcoming" }, { id: "overdue", label: "Overdue" }, { id: "done", label: "Done" },
];
type Nav = { list: SchoolList; course: string | null; open: string | null; form: "assignment" | "course" | null };
const KEY = "bwos.school.nav";
const load = (): Nav => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const list = typeof v.list === "string" && ([...LISTS.map((l) => l.id), "course", "essays"].includes(v.list) || /^[a-z0-9-]+$/.test(v.list)) ? v.list : "week";
    return { list, course: typeof v.course === "string" ? v.course : null, open: typeof v.open === "string" ? v.open : null, form: null };
  } catch { return { list: "week", course: null, open: null, form: null }; }
};
let nav: Nav = load();
const subs = new Set<() => void>();
export function setNav(patch: Partial<Nav>) {
  nav = { ...nav, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify({ list: nav.list, course: nav.course, open: nav.open })); } catch {}
  subs.forEach((f) => f());
}
export const useNav = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => nav);
export const showList = (list: Bucket) => setNav({ list, course: null, open: null, form: null });
export const showEssays = () => setNav({ list: "essays", course: null, open: null, form: null });
export const showSchoolTab = (id: string) => setNav({ list: id, course: null, open: null, form: null });
export const showCourse = (id: string) => setNav({ list: "course", course: id, open: null, form: null });
export const openAssignment = (id: string) => setNav({ open: id, form: null });
/** Demo mode and the real thing each keep their own place (the storage key is split by the demo sandbox). */
export const reloadNav = () => { nav = load(); subs.forEach((f) => f()); };
