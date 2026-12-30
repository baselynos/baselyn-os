// The short ways the title bar, the palette and the pickers go somewhere, without loading the screen they go to.
import { BRAND, has } from "./instance";
import type { BwProject, ProjectKind } from "./projects";
import { toast } from "./store";
import { isPhone } from "./viewport";

type D = (a: any) => void;
/** Every approval that's waiting (Crew). */
export const openApprovals = (d: (a: any) => void) => {
  d({ type: "crew", mode: "approvals" });
  d({ type: "view", view: "agents" });
  if (isPhone()) d({ type: "side", open: false });
};
/** The questions agents asked. */
export const openAsks = (d: (a: any) => void) => {
  if (has("approvals")) { d({ type: "crew", mode: "approvals" }); d({ type: "view", view: "agents" }); }
  else d({ type: "view", view: "command" });
  if (isPhone()) d({ type: "side", open: false });
};
/** The secrets agents asked for, on Command; `id`: that one, in view. */
export const openSecrets = (d: (a: any) => void, id?: string) => {
  d({ type: "view", view: "command" });
  if (isPhone()) d({ type: "side", open: false });
  if (id) setTimeout(() => document.getElementById(`secret-${id}`)?.scrollIntoView({ block: "center" }), 80);
};
/** The whole OS on one project, or on everything. */
export const scopeTo = (d: D, p: BwProject | null, quiet = false) => {
  d({ type: "project", id: p?.id ?? null });
  if (!quiet) toast(d, p ? `Scoped to ${p.name}: ${["Command", has("library") && "Library", has("files") && "Files", has("crew") && "Crew"].filter(Boolean).join(", ")} and saves follow it` : `${BRAND}: everything`);
};

// The windows that add a project (views/projects.tsx NewProject, views/connected-projects.tsx ConnectDialog) are drawn by
// App's ProjectWindows, once one is asked for.
export type ProjectWindow = { what: "new"; kind: ProjectKind } | { what: "connect" };
let show: ((w: ProjectWindow) => void) | null = null;
export const onProjectWindow = (f: ((w: ProjectWindow) => void) | null) => { show = f; };
export const openNewProject = (kind: ProjectKind = "client") => show?.({ what: "new", kind });
/** Paste a code from someone else's OS. */
export const connectProject = () => show?.({ what: "connect" });
