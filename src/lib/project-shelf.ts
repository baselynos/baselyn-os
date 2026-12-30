import type { ProjectSource } from "../../server/project-source.ts";
// The project shelf.
// Shared by the server (server/project-shelf.ts) and the page (src/views/project-shelf.tsx): the copy grouping that keeps
// the newest of a file on top, the link that opens a project file formatted behind the OS's own sign-in, and the
// words of Posted.md. Pure: no DOM, no Node.

/** Where something went out. */
export const POSTED_PLACES = ["instagram", "youtube", "website", "app-store", "client-email", "other"] as const;
export type PostedPlace = (typeof POSTED_PLACES)[number];
export const PLACE_LABEL: Record<PostedPlace, string> = {
  instagram: "Instagram", youtube: "YouTube", website: "Website", "app-store": "App Store", "client-email": "Emailed to the client", other: "Other",
};
/** What the OS logged by itself, where it published something itself. */
export type PostedAuto = "instagram" | "preview";

export type ShelfAuthor = {
  person: string; via: string; agent: string | null; app: string | null; model: string | null; effort: string | null; at: string;
};

/** One entry in a project's Posted log. Add-only: nothing takes one off. */
export type PostedEntry = {
  id: string;
  what: string;
  where: PostedPlace;
  url: string | null;
  /** The day it went out, YYYY-MM-DD in the owner's time zone. */
  date: string;
  /** Files it was made from, as paths inside the project folder ("Assets/Images/flyer.png"). */
  files: string[];
  note: string;
  by: string;
  createdAt: string;
  author?: ShelfAuthor;
  auto?: PostedAuto;
};
export const POSTED_MAX_FILES = 20;
/** The newest entries the store keeps (an add-only log, but not an unbounded one). */
export const POSTED_MAX = 2_000;

/** A note on something made for the project (a file under Assets/). Replaced by the next note on the same file. */
export type MadeNote = { text: string; posted: string | null; by: string; at: string; author?: ShelfAuthor };
export type MadeItem = {
  /** Inside the project folder ("Assets/Images/flyer.png"). */
  path: string;
  name: string;
  /** image, video, audio, doc or file (the Library's kinds). */
  type: string;
  size: number;
  mtime: string;
  /** Who made it, when the Library knows (an agent's name, Studio, an upload). */
  maker: string | null;
  tool: string | null;
  note: MadeNote | null;
  link: string;
};

/** A skill a project uses: where it lives and when to reach for it. */
export type SkillEntry = { id: string; name: string; where: string; when: string; by: string; createdAt: string; author?: ShelfAuthor };
/** A skill found in a checkout of the project's repo (read-only: its SKILL.md's name and description). */
export type RepoSkill = { name: string; when: string; path: string };
export type RepoCheckout = {
  /** Where the checkout is, as the person reads it ("Bruce Works OS · workspace/redlyn"). */
  where: string;
  /** How the page opens a file in it: a project file (`project`) or a Files workspace (`ws`). */
  open: { project: string } | { ws: number };
  /** The checkout's own folder, from `open`'s root ("" = the root itself). */
  root: string;
  skills: RepoSkill[];
  /** AGENTS.md and CLAUDE.md at the checkout's top, when they're there (paths from `open`'s root). */
  guides: string[];
  /** The team's "How to make a change" (CONTRIBUTING.md at the checkout's top), when it's there: listed
   *  first, and its link heads the handoff. */
  contributing: string | null;
  /** A link that opens it formatted (behind the OS's sign-in), when it's there. */
  contributingLink: string | null;
};
export const SKILLS_MAX = 200;

/** A file at the top of the project, newest first. */
export type LatestFile = { path: string; name: string; area: string; size: number; mtime: string; copies: number; link: string; source?: ProjectSource };

// ── Newest first, and copies of one file under it ─────────
// Copies are files in the same folder with the same extension whose names differ only by what's below.
// What makes a name a copy, only where copies carry it: a version, "final", "copy", "copy 2" or "(2)" at the end, a date
// stamp at the start (the NAS grammar's YYYY-MM-DD_) or the end, "Copy of" at the start. Anything else in the name is
// kept as written, so "Final report" and "Report", or "a-b" and "a_b", stay two files.
const DATE = "(?:19|20)\\d\\d[-_.]?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12]\\d|3[01])(?:[t_ -]?(?:[01]\\d|2[0-3])[-_.:h]?[0-5]\\d(?:[-_.:m]?[0-5]\\d)?)?";
const TAIL = new RegExp(`(?:[\\s_.-]+(?:v\\d{1,3}(?:\\.\\d{1,3})*|final|copy(?:[\\s_-]*\\d{1,3})?|${DATE})|[\\s_.-]*\\(\\s*\\d{1,3}\\s*\\))$`);
const HEAD = new RegExp(`^(?:copy of\\s+|${DATE}[\\s_.-]+)`);
/** The name a file's copies share: lower case, without what makes them copies. */
export function copyKey(name: string) {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : "";
  const base = (dot > 0 ? name.slice(0, dot) : name).toLowerCase();
  let s = base;
  for (let i = 0; i < 8; i++) {
    const next = s.replace(HEAD, "").replace(TAIL, "");
    if (next === s) break;
    s = next;
  }
  return (s.trim() || base) + ext;
}
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

export type CopyGroup<T> = { head: T; older: T[] };
/** `rows` newest first (by `mtime`): each file's copies under the newest of them, in the order of those newest. */
export function groupCopies<T extends { name: string; mtime: string }>(rows: T[], pathOf: (row: T) => string = (row) => row.name): CopyGroup<T>[] {
  const sorted = [...rows].sort((a, b) => b.mtime.localeCompare(a.mtime));
  const groups = new Map<string, CopyGroup<T>>();
  for (const row of sorted) {
    const key = `${folderOf(pathOf(row))}/${copyKey(row.name)}`;
    const group = groups.get(key);
    if (group) group.older.push(row);
    else groups.set(key, { head: row, older: [] });
  }
  return [...groups.values()];
}

// ── A link that opens a project's file formatted ──────────
// "?project=<id>&ref=<lasting name>&file=<path in the project>": the OS opens that file in its preview (Markdown
// formatted, the Source switch beside it), behind its own sign-in. Not a share link: it opens only where the owner is
// signed in, and only while the project at that id is still that folder.
/** A path inside a project as a link may name one: relative, plain parts, no dot-files, no "..". */
export function projectFilePath(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 1024 || /[\x00-\x1f\x7f\\]/.test(value)) return null;
  const parts = value.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.startsWith("."))) return null;
  return value;
}
export function fileLink(origin: string, project: { id: string; ref: string }, path: string) {
  const q = new URLSearchParams({ project: project.id, ref: project.ref, file: path });
  return `${origin.replace(/\/+$/, "")}/?${q.toString()}`;
}
/** "?ws=<n>&file=<path>": a file in one of the Files workspaces (a checkout of a project's repo), the same way. */
export function workspaceLink(origin: string, ws: number, path: string) {
  const q = new URLSearchParams({ ws: String(ws), file: path });
  return `${origin.replace(/\/+$/, "")}/?${q.toString()}`;
}
export const WORKSPACE_INDEX = /^\d{1,2}$/;

/** Whether a git remote's address is exactly github.com/<owner>/<name> (https, ssh or git@github.com:). */
export function remoteIs(url: string, owner: string, name: string) {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^(?:(?:https?|ssh|git)://(?:[^@/\\s]+@)?github\\.com(?::\\d+)?/|[^@/\\s:]+@github\\.com:/?)${esc(owner)}/${esc(name)}(?:\\.git)?/?$`, "i").test(url);
}

// ── Posted.md ─────────────────────────────────────────────
/** The first line of a Posted.md the OS wrote: a file without it is someone else's, and the OS leaves it alone. */
export const POSTED_MARK = "<!-- Kept by the OS from its Posted log. -->";
const cell = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|").replace(/[<>]/g, (c) => (c === "<" ? "&lt;" : "&gt;")).trim();
export function postedMarkdown(project: { name: string; id: string }, entries: PostedEntry[], product: string) {
  const rows = entries.map((e) => {
    const link = e.url ? `[link](${e.url.replace(/[()<>\s]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"))})` : "";
    const files = e.files.map((f) => `\`${f.replace(/`/g, "'").replace(/\|/g, "\\|")}\``).join(", ");
    return `| ${e.date} | ${cell(e.what)}${e.note ? ` (${cell(e.note)})` : ""} | ${PLACE_LABEL[e.where]} | ${link} | ${cell(e.by)} | ${files} |`;
  });
  return [
    POSTED_MARK,
    `# Posted: ${cell(project.name)}`,
    "",
    `What went out for this project, newest first. ${product} writes this file from its own Posted log, so edits made here are replaced.`,
    `Add an entry on the project page (Shelf → Posted) or with the CLI: \`bwos projects posted.add ${project.id} --what "…" --where instagram --url https://…\`.`,
    "",
    ...(rows.length ? ["| Date | What | Where | Link | By | Files |", "| --- | --- | --- | --- | --- | --- |", ...rows] : ["Nothing posted yet."]),
    "",
  ].join("\n");
}
