// Projects on the client (server/projects.ts): the list, polled; the scope the whole OS is in (s.project — null is
// Bruce Works, everything); project chats; the save-into folders Studio, Motion, Voice and Tools use; demo stand-ins
// (made-up names and paths only, for recordings); and the sidebar icon.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { createLucideIcon, FolderKanban } from "lucide-react";
import { api, type Folder } from "./api";
import { useStore } from "./store";
import { useData } from "./data";
import { DEMO_PROJECTS as DEMO, DEMO_PROJECT_CHATS as DEMO_CHATS, DEMO_PROJECT_ROOTS as DEMO_ROOTS } from "./demo-projects";
import { featureRev, has, stock, subscribeFeatures } from "./instance";
import type { SpaceId } from "./spaces";

export type ProjectKind = "mine" | "client";
export type ProjectStatus = "active" | "paused" | "done";
export type ProjectCounts = { assets: number; chats: number; docs: number; web: number; last: string | null; counting?: true }; // counting: not counted yet, the OS just started (server/projects.ts)
export type BwProject = {
  id: string; name: string; folder: string; kind: ProjectKind; path: string; root: string; space: SpaceId;
  contact: string; color: string; status: ProjectStatus; notes: string; created: string | null; updated: string | null;
  saved: boolean; jsonError: string | null; setUp: boolean; missing: string[]; counts: ProjectCounts; demo?: boolean;
  /** Its lasting name (server/projects.ts projectRef): what its alerts choice and a notice's link go by, never the id. */
  ref?: string;
};
export type ProjectRoot = { path: string; kind: ProjectKind; space?: SpaceId; name: string; online: boolean };
export type ProjectChat = {
  project: string; profile: string; session: string; agent: string; createdAt: string; briefedAt: string | null; lastTurnAt: string | null;
  title: string | null; file: string | null; titled: boolean; exportedAt: string | null; exportError: string | null;
  // every id of the conversation (its continuations after Hermes compressed it): the chat is found by any of them
  sessions?: string[];
};
/** Whether this project chat is that conversation (by any of its ids). */
export const isChat = (c: ProjectChat, profile: string, sid: string | null | undefined) =>
  c.profile === profile && !!sid && (c.session === sid || !!c.sessions?.includes(sid));
type Overview = { roots: ProjectRoot[]; projects: BwProject[]; colors: string[]; statuses: ProjectStatus[]; layout: string[] };

export const PROJECT_COLORS = ["#feb019", "#5b7bd6", "#3fa37a", "#c97fb0", "#d9734a", "#8a7fd6", "#46a6b8", "#b8a04a"];
export const STATUS_LABEL: Record<ProjectStatus, string> = { active: "Active", paused: "Paused", done: "Done" };
export const KIND_LABEL: Record<ProjectKind, string> = { mine: "Mine", client: "Client" };

// The sidebar icon: a folder with the Bruce Works B in it, drawn on lucide's 24 px grid (2 px stroke, round caps and
// joins). Anyone else's OS gets lucide's plain projects folder: the B is his.
const BwProjectsIcon = createLucideIcon("bw-projects", [
  ["path", { d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z", key: "folder" }],
  ["path", { d: "M9.5 9.5v8", key: "stem" }],
  ["path", { d: "M9.5 9.5h2.75a1.9 1.9 0 0 1 0 3.8H9.5", key: "top" }],
  ["path", { d: "M9.5 13.3h3.25a2.1 2.1 0 0 1 0 4.2H9.5", key: "bottom" }],
]);
export const ProjectsIcon = stock(BwProjectsIcon, FolderKanban);

export const projectPage = (p: { id: string; name: string }, checkRun?: string) =>
  ({ id: `bwproject:${p.id}`, kind: "bwproject" as const, view: "projects" as const, title: p.name, payload: { id: p.id, checkRun } });
/** A project's Library path: its Assets/ folder is "~<id>", Assets/Images is "~<id>/Images". */
export const assetsPath = (id: string, sub = "") => `~${id}${sub ? `/${sub}` : ""}`;
export const projectOfPath = (path: string) => (path.startsWith("~") ? path.slice(1).split("/")[0] : null);
export const projectsChanged = () => window.dispatchEvent(new Event("bwos:projects"));

// demo mode: made-up projects, roots and chats (lib/demo-projects.ts, the same ones lib/demo-api.ts serves)

type Ctx = {
  projects: BwProject[]; roots: ProjectRoot[]; chats: ProjectChat[]; /** which chats are whose has been answered */ chatsLoaded: boolean; error: string | null; loaded: boolean;
  scope: BwProject | null; byId: (id: string | null | undefined) => BwProject | null; reload: () => Promise<void>;
  added: (p: Omit<BwProject, "counts">) => void; // a project just made: shown at once, before the next reload
};
const C = createContext<Ctx | null>(null), NONE: ProjectChat[] = [];

export function ProjectsProvider({ children }: { children: ReactNode }) {
  const { s } = useStore();
  const rev = useSyncExternalStore(subscribeFeatures, featureRev); // Projects can be switched on or off while the page is open
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chats, setChats] = useState<ProjectChat[] | null>(null);
  const load = useCallback(async (fresh = false) => {
    if (!has("projects")) return; // Projects switched off: nothing to list, nothing to scope to
    try { setData(await api<Overview>(`/os/api/projects${fresh ? "?fresh=1" : ""}`)); setError(null); } catch (e: any) { setError(e.message); }
    try { setChats(await api<ProjectChat[]>("/os/api/project-chats")); } catch {}
  }, [rev]);
  // the counts of an OS that just started come a moment later: asked for again until they're all in
  const counting = !!data?.projects.some((p) => p.counts?.counting);
  useEffect(() => {
    if (!counting) return;
    const t = setInterval(() => document.visibilityState === "visible" && load(), 4_000);
    return () => clearInterval(t);
  }, [counting, load]);
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 60_000);
    const on = () => load(true);
    window.addEventListener("bwos:projects", on);
    return () => { clearInterval(t); window.removeEventListener("bwos:projects", on); };
  }, [load]);
  const value = useMemo<Ctx>(() => {
    const on = has("projects");
    const projects = !on ? [] : s.demo ? DEMO : data?.projects ?? [];
    const byId = (id: string | null | undefined) => (id ? projects.find((p) => p.id === id) ?? null : null);
    // a real project is never shown while demo mode is on (and a demo one never outside it)
    return {
      projects, roots: !on ? [] : s.demo ? DEMO_ROOTS : data?.roots ?? [], chats: !on ? [] : s.demo ? DEMO_CHATS : chats ?? NONE, chatsLoaded: !on || s.demo || !!chats, error: s.demo ? null : error,
      loaded: !on || s.demo || !!data || !!error, scope: byId(s.project), byId, reload: () => load(true),
      added: (p) => setData((cur) => cur && { ...cur, projects: [...cur.projects.filter((x) => x.id !== p.id), { ...p, counts: { assets: 0, chats: 0, docs: 0, web: 0, last: p.created } }] }),
    };
  }, [rev, s.demo, s.project, data, chats, error, load]);
  return <C.Provider value={value}>{children}</C.Provider>;
}

export function useProjects() {
  const c = useContext(C);
  if (!c) throw new Error("ProjectsProvider missing");
  return c;
}
export const useScope = () => useProjects().scope;

// ── "save into" folders ──
export type SaveFolder = { path: string; label: string; project?: BwProject };
export const folderLabel = (path: string, projects: BwProject[]) => {
  const id = projectOfPath(path);
  if (!id) return path || "Library";
  const p = projects.find((x) => x.id === id);
  return `${p?.name ?? id}${path.includes("/") ? ` / ${path.slice(path.indexOf("/") + 1)}` : " / Assets"}`;
};

/** Library folders to save into: the scoped project's first (it's where things go while scoped), then the library, then
 *  every other project's Assets. */
export function useSaveFolders(): SaveFolder[] {
  const { libraryRev } = useData();
  const { projects, scope } = useProjects();
  const [tree, setTree] = useState<{ library: Folder; projects?: (Folder & { project: { id: string } })[] } | null>(null);
  useEffect(() => { api("/os/api/library/tree").then(setTree).catch(() => {}); }, [libraryRev]);
  return useMemo(() => {
    const out: SaveFolder[] = [];
    const walk = (f: Folder) => { if (f.path) out.push({ path: f.path, label: folderLabel(f.path, projects) }); f.children.forEach(walk); };
    const areas = (tree?.projects ?? []).filter((a) => projects.some((p) => p.id === a.project.id && !p.demo));
    const mine = scope ? areas.filter((a) => a.project.id === scope.id) : [];
    mine.forEach(walk);
    if (tree) walk(tree.library);
    areas.filter((a) => !mine.includes(a)).forEach(walk);
    return out;
  }, [tree, projects, scope?.id]);
}

/** While the OS is scoped to a project, a save folder defaults to that project's Assets/<area>; a pick made then lasts
 *  until the scope changes. Unscoped, it's the view's own remembered folder. Demo projects never redirect a save. */
export function useScopedFolder(area: string, value: string, set: (v: string) => void): [string, (v: string) => void, boolean] {
  const scope = useScope();
  const [pick, setPick] = useState<{ id: string; path: string } | null>(null);
  if (!scope || scope.demo) return [value, set, false];
  const eff = pick?.id === scope.id ? pick.path : assetsPath(scope.id, area);
  return [eff, (v) => setPick({ id: scope.id, path: v }), true];
}

export function ProjectDot({ color, size = 8 }: { color: string; size?: number }) {
  return <span className="pj-dot" style={{ width: size, height: size, background: color }} aria-hidden />;
}
