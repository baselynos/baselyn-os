// Connected projects: another person's OS shares one project with this OS through a project key (bwp_…, the bridge in
// server/project-collab.ts). This OS keeps the key server-side (server/connected-projects.ts) and the browser only ever
// sees what the proxy hands it. The connect code is the one place the key travels as text: the owner copies it from their
// Share window and the person they share with pastes it into Projects → Connect project.
import type { GiveAgent } from "./task-gives.ts";
import { PROJECT_REF } from "./project-collab.ts";
import type {
  ActivityEvent, BridgeRole, Decision, PingRecipient, ProjectComment, ProjectLink, ProjectNotifyMode, ProjectPing, ProjectTask, SharedCheck,
  SharedCheckDetail, SharedFile, SharedNote,
} from "./project-collab.ts";

export const CONNECT_PREFIX = "bwos-project:v1:";
export const PROJECT_KEY = /^bwp_[a-f0-9]{32}$/;
/** A connection's id, exactly as server/connected-projects.ts makes it (12 random bytes as hex). */
export const CONNECTION_ID = /^[a-f0-9]{24}$/;
/** A project's id as server/projects.ts makes it (a slug). */
export const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** What a link into a project names, each part only in its exact shape (src/lib/store.tsx follows it):
 *  "?project=<id>" with "&ref=<lasting name>" when the link has one (a notice's), or "?connected=<connection id>".
 *  Anything else (a "..", a name, a ref of another shape) is not a project link. */
export function projectLinkOf(q: URLSearchParams): { id: string; ref?: string } | { connected: string } | null {
  const project = q.get("project"), connected = q.get("connected"), ref = q.get("ref");
  if (project !== null) {
    if (!PROJECT_ID.test(project)) return null;
    if (ref !== null && ref !== "") return PROJECT_REF.test(ref) ? { id: project, ref } : null;
    return { id: project };
  }
  if (connected !== null) return CONNECTION_ID.test(connected) ? { connected } : null;
  return null;
}

/** What an OS connect code carries: where the owner's OS answers, the key, and two labels for the person pasting it. */
export type ConnectCode = { url: string; key: string; projectName: string; ownerLabel: string };

const toBase64Url = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromBase64Url = (value: string) => {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const text = atob(padded);
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
};
const oneLine = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

export function makeConnectCode(code: ConnectCode) {
  const body = { url: code.url, key: code.key, projectName: oneLine(code.projectName, 180), ownerLabel: oneLine(code.ownerLabel, 100) };
  return CONNECT_PREFIX + toBase64Url(new TextEncoder().encode(JSON.stringify(body)));
}

/** The code's parts, or null when the text isn't a connect code (or its key isn't a project key). */
export function parseConnectCode(text: string): ConnectCode | null {
  const clean = text.replace(/\s+/g, "");
  if (!clean.startsWith(CONNECT_PREFIX) || clean.length > 4_000) return null;
  const encoded = clean.slice(CONNECT_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fromBase64Url(encoded)));
    if (!data || typeof data !== "object" || typeof data.url !== "string" || typeof data.key !== "string") return null;
    if (!PROJECT_KEY.test(data.key) || data.url.length > 2_048) return null;
    return { url: data.url.trim(), key: data.key, projectName: oneLine(data.projectName, 180), ownerLabel: oneLine(data.ownerLabel, 100) };
  } catch { return null; }
}

/** The label a connection gets unless the person types one: "Alex — Studio". */
export const defaultLabel = (from: string, projectName: string) => [from, projectName].filter(Boolean).join(" — ").slice(0, 100);

export type ConnectionState = "ok" | "revoked" | "offline";
export const STATE_LABELS: Record<ConnectionState, string> = { ok: "Connected", revoked: "Access Ended", offline: "Can’t Reach" };
export const ROLE_LABELS: Record<BridgeRole, string> = { viewer: "Viewer", collaborator: "Collaborator" };

/** One connected project as the browser sees it. The key itself never leaves the server: only its first characters. */
export type Connection = {
  id: string; label: string;
  /** The owner's OS, as an origin ("http://192.168.50.13:3000"), and its host for the badge. */
  url: string; host: string;
  /** Whose OS it is, as the connect code or the owner's OS said. Empty when neither did. */
  ownerLabel: string;
  projectName: string; role: BridgeRole; keyPrefix: string;
  connectedAt: string; checkedAt: string | null; state: ConnectionState;
  /** false: the owner's OS answered that it has no pings (an older OS). The watcher then asks again once an hour. */
  pingsSupported?: boolean;
};

/** The shared project, as the owner's OS hands it over and this OS's proxy cleans it. */
export type RemoteProject = {
  project: { name: string; status: "active" | "paused" | "done"; brief: string };
  access: { role: BridgeRole; label: string; owner: string };
  note: SharedNote | null;
  /** The project's repo address, when the owner named one (an older OS never says). */
  repo: string | null;
  links: Pick<ProjectLink, "id" | "title" | "url" | "kind" | "note" | "createdBy" | "createdAt" | "author">[];
  tasks: Pick<ProjectTask, "id" | "title" | "note" | "status" | "assignee" | "priority" | "updatedAt" | "updatedBy" | "createdBy" | "author" | "changed" | "given" | "poked" | "hidden">[];
  checks: SharedCheck[];
  sharedFiles: SharedFile[];
  decisions: Pick<Decision, "id" | "title" | "rationale" | "decidedBy" | "createdAt" | "author">[];
  comments: Pick<ProjectComment, "id" | "body" | "by" | "via" | "targetType" | "targetId" | "itemId" | "createdAt" | "author">[];
  activity: ActivityEvent[];
  /** The pings this key may see (to everyone, to it, or its own), newest first, and who it can ping. An older OS: none. */
  pings: ProjectPing[];
  recipients: PingRecipient[];
  /** false: the owner's OS is older and takes no pings yet (its project answer carries none). */
  pingsSupported: boolean;
  /** Whether the owner's OS takes a poke on a task (an older one doesn't say, and doesn't). */
  pokesSupported: boolean;
};
export type ConnectedOverview = {
  connection: Connection; state: ConnectionState;
  /** Plain words for a state that isn't "ok". */
  message: string | null;
  remote: RemoteProject | null;
  /** This connection's own notification choice on this OS ("default": it follows Settings → Notifications). */
  notifyMode: ProjectNotifyMode | "default";
  /** The agents on this OS a task can be given to (none while Crew is off or no agent can be reached). */
  giveTo: GiveAgent[];
};
export type RemoteCheckDetail = SharedCheckDetail;
