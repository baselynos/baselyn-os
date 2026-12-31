import { isDemo } from "./demo-mode.ts";
import { artUrl, demoFileUrl } from "./demo-art.ts";
import { FEATURE_OFF } from "./instance-defs.ts";
import type { Roll, Take, TakeState } from "./ideas.ts";
import type { Methods, QuestionItem } from "../../server/app-line/protocol/messages.ts";

/** What only fills in round the edges when the page opens: a browser that may ask for six things at once (plain http)
 *  asks for what the screen shows ahead of these. */
const LATER = /^\/os\/api\/(spotify|updates|onboarding|spend|studio|pty|review|notify\/presence)\b/;

export async function api<T = any>(path: string, init?: RequestInit & { json?: unknown; heard?: (r: Response) => void }): Promise<T> {
  const { json, heard, ...rest } = init ?? {};
  const r = await fetch(path, {
    ...(LATER.test(path) && { priority: "low" as const }),
    ...rest,
    headers: json !== undefined ? { "content-type": "application/json", ...(rest.headers ?? {}) } : rest.headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  heard?.(r);
  const text = await r.text();
  let data: any = null;
  // a reply that isn't JSON (a proxy's error page, a crash's text) is never passed on as words to show
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  // an area someone switched off elsewhere (another tab, another device): App asks for the switches again
  if (r.status === 404 && data?.error === FEATURE_OFF) window.dispatchEvent(new Event("bwos:features-stale"));
  if (!r.ok) {
    const own = typeof data?.error === "string" && data.error.trim() ? data.error : null;
    // words to show the owner as they are only when the server marked them so (server/owner-words.ts): an "error" it
    // didn't mark may be anything (a library's, a parser's), so a screen using plainError() shows its own words instead
    throw new ApiError(own ?? SERVER_TROUBLE, r.status, data, own !== null && data?.plain === true);
  }
  return data as T;
}
/** What a failed request says when the server didn't send words of its own (never its status code or raw reply). */
export const SERVER_TROUBLE = "Your OS didn't answer that request properly. Try again in a moment.";
// carries the HTTP status and the server's extra fields (e.g. a 409's current text) to the caller; `plain` when the
// server marked the message as plain words for the owner (src/lib/plain-error.ts, server/owner-words.ts)
export class ApiError extends Error {
  status: number; data: any; plain: boolean;
  constructor(message: string, status: number, data: any, plain = false) { super(message); this.status = status; this.data = data; this.plain = plain; }
}

export const post = <T = any>(path: string, json: unknown = {}) => api<T>(path, { method: "POST", json });
export const put = <T = any>(path: string, json: unknown) => api<T>(path, { method: "PUT", json });
export const patch = <T = any>(path: string, json: unknown) => api<T>(path, { method: "PATCH", json });
export const del = <T = any>(path: string) => api<T>(path, { method: "DELETE" });

// Every server file URL goes through one of these, so demo mode can hand out sample art instead (lib/demo-art.ts)
export const assetUrl = (path: string) => (isDemo() ? demoFileUrl(path) : `/os/api/library/file?path=${encodeURIComponent(path)}`);
// the same file as a download (saved to the computer or phone it's opened on); sample art in demo mode
export const assetDownloadUrl = (path: string) => (isDemo() ? demoFileUrl(path) : `/os/api/library/file?path=${encodeURIComponent(path)}&download=1`);
// a file another person's OS shares with this one, through this server (server/connected-projects.ts); sample art in demo mode
export const connectedFileUrl = (id: string, path: string, inline = false) => (isDemo() ? demoFileUrl(path)
  : `/os/api/connected-projects/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}${inline ? "&inline=1" : ""}`);
// a how-to video's file in Help (server/help.ts serves only what a lesson.json lists); sample art in demo mode
export const helpFileUrl = (path: string) => (isDemo() ? demoFileUrl(path) : `/os/api/help/file?path=${encodeURIComponent(path)}`);
/** The crew browser's viewer (noVNC through this server, server/agent-browser.ts). fit: the whole screen scaled into the
 *  panel, so a sign-in page is never cut off; else full size, dragged around. Never in demo mode. */
export const agentViewUrl = (fit: boolean) => (isDemo() ? "about:blank"
  : `/os/agent-browser/view/vnc.html?autoconnect=1&reconnect=1&reconnect_delay=2000&show_dot=1&path=os/agent-browser/view/websockify&resize=${fit ? "scale" : "off"}&view_clip=${fit ? 0 : 1}&quality=9&compression=1`);
/** Where a site preview opens (server/project-sites.ts): the OS sends the browser on to the site's own web address with
 *  a fresh grant. `ref`: the project's lasting name as this page shows it (another folder that took the id meanwhile
 *  opens nothing). `n` only makes a reload a new address. Nowhere in demo mode. */
export const siteGoUrl = (project: string, folder: string, ref = "", n = 0) => (isDemo() ? "about:blank"
  : `/os/api/projects/${encodeURIComponent(project)}/sites/go?folder=${encodeURIComponent(folder)}${ref ? `&ref=${encodeURIComponent(ref)}` : ""}${n ? `&n=${n}` : ""}`);
export const thumbUrl = (path: string, w = 480) => (isDemo() ? demoFileUrl(path) : `/os/api/library/thumb?path=${encodeURIComponent(path)}&w=${w}`);
// a MEDIA:/abs/path an agent put in a reply (served from safe roots only)
/** Sign out of a team space (server/people.ts); nowhere in demo mode. */
/** The owner's picture of their agent (server/layout.ts), or null in demo mode or when there's none: the layout's own picture then. */
export const agentPictureUrl = (version: string): string | null => (isDemo() || !version ? null : `/os/api/layout/picture?v=${encodeURIComponent(version)}`);
/** A Kitchen product's own picture by barcode (server/kitchen-pics.ts), or null in demo mode: no picture, nothing drawn. */
export const kitchenPicUrl = (code: string, ver: string): string | null => (isDemo() ? null : `/os/api/family/kitchen/pic/${encodeURIComponent(code)}?v=${encodeURIComponent(ver)}`);
/** The same picture cut out of its background (server/kitchen-cuts.ts), for the drawn shelves. */
export const kitchenCutUrl = (code: string, ver: string): string | null => (isDemo() ? null : `/os/api/family/kitchen/cut/${encodeURIComponent(code)}?v=${encodeURIComponent(ver)}`);
export const logoutUrl = () => (isDemo() ? "#" : "/os/logout");
// `from`: the chat that linked it ("crew:<profile>:<session>" or "room:<id>"), so a file outside the agent folders opens too
// (server/linked.ts), unless it's on the block list
const fromQuery = (from?: string) => (from ? `&from=${encodeURIComponent(from)}` : "");
export const mediaUrl = (abs: string, from?: string) => (isDemo() ? demoFileUrl(abs) : `/os/api/media?path=${encodeURIComponent(abs)}${fromQuery(from)}`);
/** A Crew step's picture (server/step-pictures.ts), from a chat ("crew:<profile>:<session>"); `check` asks only what it is
 *  now. Null in demo mode or for anything that isn't a Crew chat: such a tile says it can't be shown. */
export const stepPictureUrl = (from: string | null | undefined, abs: string, check = false): string | null => {
  const m = crewChat(from);
  return m ? `/os/api/comms/${encodeURIComponent(m[0])}/sessions/${encodeURIComponent(m[1])}/step-picture?path=${encodeURIComponent(abs)}${check ? "&check=1" : ""}` : null;
};
/** A Crew chat's "crew:<profile>:<session>" with its session swapped for `chat` (the id the history resolved to). */
export const crewFrom = (from: string | null | undefined, chat: string | undefined): string | null | undefined => {
  const m = chat ? crewChat(from) : null;
  return m ? `crew:${m[0]}:${chat}` : from;
};
function crewChat(from: string | null | undefined): [string, string] | null {
  const m = !isDemo() && typeof from === "string" ? from.match(/^crew:([^:]+):(.+)$/) : null;
  return m ? [m[1], m[2]] : null;
}
// ── File previews (src/preview/): a file is in a Files workspace (a number, or p:<project id>), in the Library, or a
// document an agent linked by its absolute path (and the chat it linked it in). Same rule as above: demo mode gets
// sample art, never a server URL.
export type FileRef = { kind: "files"; ws: number | string; path: string } | { kind: "library"; path: string } | { kind: "doc"; abs: string; from?: string };
const wsQuery = (ws: number | string, path: string) => `ws=${encodeURIComponent(ws)}&path=${encodeURIComponent(path)}`;
export const fileRefName = (r: FileRef) => (r.kind === "doc" ? r.abs : r.path).split("/").pop() ?? "";
/** How /os/api/preview/* is told which file: ws + path, library, or doc. */
export const fileRefQuery = (r: FileRef) => (r.kind === "files" ? wsQuery(r.ws, r.path) : r.kind === "library" ? `library=${encodeURIComponent(r.path)}` : `doc=${encodeURIComponent(r.abs)}${fromQuery(r.from)}`);
// a Music track's audio or cover art (server/music.ts fileFor / coverFor: through its folder's checks); sample sound in demo mode
export const musicFileUrl = (list: string, track: string, path: string, v?: string) => (isDemo() ? demoFileUrl(path) : `/os/api/music/lists/${encodeURIComponent(list)}/tracks/${encodeURIComponent(track)}/file${v ? `?v=${encodeURIComponent(v)}` : ""}`);
export const musicCoverUrl = (list: string, track: string, v?: string) => (isDemo() ? "" : `/os/api/music/lists/${encodeURIComponent(list)}/tracks/${encodeURIComponent(track)}/cover${v ? `?v=${encodeURIComponent(v)}` : ""}`);
export const fileRawUrl = (ws: number | string, path: string) => (isDemo() ? demoFileUrl(path) : `/os/api/files/raw?${wsQuery(ws, path)}`);
export const fileThumbUrl = (ws: number | string, path: string, w = 1200) => (isDemo() ? demoFileUrl(path) : `/os/api/preview/thumb?${wsQuery(ws, path)}&w=${w}`);
export const docRawUrl = (abs: string, from?: string) => (isDemo() ? demoFileUrl(abs) : `/os/api/doc/raw?path=${encodeURIComponent(abs)}${fromQuery(from)}`);
/** The file itself (any size; range requests work; served sandboxed). */
export const rawUrl = (r: FileRef) => (r.kind === "files" ? fileRawUrl(r.ws, r.path) : r.kind === "library" ? assetUrl(r.path) : docRawUrl(r.abs, r.from));
/** A scaled, converted picture of it (HEIC, TIFF, or a picture too big to load whole). */
export const scaledUrl = (r: FileRef, w = 1200) => (r.kind === "files" ? fileThumbUrl(r.ws, r.path, w) : r.kind === "library" ? thumbUrl(r.path, w) : docRawUrl(r.abs, r.from));
/** An HTML page in a tab of its own: the server mints a preview ticket and sends the tab to the sandboxed page. */
export const htmlTabUrl = (r: FileRef) => (isDemo() ? demoFileUrl(fileRefName(r)) : `/os/api/preview/open?${fileRefQuery(r)}`);

export type Cached<T> = { value: T | null; error: string | null; at: number };

export type Agent = {
  id: string; name: string; role: string; status: string; currentTask: string | null; lastActive: string | null;
  gateway: string; activeSessions: number; blocked: string[]; lastCompleted: { title: string; endedAt: string } | null;
  tasksCompleted: number; totalCost: number;
};
// ── Content workspace (server/content.ts) ──
export type Fields = {
  topic?: string; outcome?: string; context?: string; constraints?: string; notes?: string;
  sources?: { url: string; title: string }[]; titles?: string[]; title?: string; description?: string; tags?: string[];
  thumbnails?: { a?: string | null; b?: string | null; chosen?: "a" | "b" | null }; publishedUrl?: string; shipDate?: string | null;
};
export type ProjectCounts = { openComments: number; orphaned: number; needsOpen: number; needsBruce: number; drafts: number; uploads: number; assets: number };
export type Project = {
  id: string; platform: string; code: string; title: string; status: string; nextAction: string; blocker: string; waitingOn: string;
  rootId: string | null; folder: string | null; fields: Fields; createdAt: string; updatedAt: string; archivedAt: string | null;
  counts?: ProjectCounts; folderError?: string | null;
};
export type Opt = { id: string; label: string };
export type ContentMeta = { projects: Project[]; statuses: Opt[]; needKinds: Opt[]; owners: string[]; dests: { id: string; label: string; dir: string }[]; roots: { id: string; name: string; platform: string }[] };
export type CAsset = { id: string; rootId: string; rel: string; name: string; kind: string; size: number | null; sha256: string | null; tags: string[]; note: string; addedBy: string; createdAt: string; missing: boolean };
export type Note = {
  id: string; quote: string; origQuote: string; start: number; end: number; state: "ok" | "edited" | "orphaned"; body: string;
  status: "open" | "resolved"; author: string; createdAt: string; updatedAt: string; assets: CAsset[];
};
export type Need = { id: string; kind: string; label: string; owner: string; status: string; commentId: string | null; assetId: string | null; suggestedBy: string | null; createdAt: string; updatedAt: string; asset: CAsset | null };
export type ShareRow = { id: string; projectId: string; assetIds: string[]; includeComments: boolean; note: string; createdBy: string; createdAt: string; expiresAt: string; revokedAt: string | null; lastAccessAt: string | null; accessCount: number };
export type Draft = { id: string; author: string; body: string; note: string; state: string; createdAt: string; decidedAt: string | null };
export type UploadStatus = {
  id: string; projectId: string; dir: string; name: string; size: number; received: number; state: "open" | "verifying" | "done" | "failed" | "aborted";
  assetId: string | null; finalRel: string | null; sha256: string | null; deduped: boolean; error: string | null; abs: string | null; rootName: string;
  createdAt: string; updatedAt: string;
};
export type Activity = { id: number; at: string; actor: string; action: string; projectId: string | null; detail: string };
export type FolderInfo = { rootId: string; rootName: string; folder: string; abs: string | null; mounted: boolean; exists: boolean };
export type ProjectDetail = {
  project: Project; folder: FolderInfo | null; script: { text: string; sha: string; exists: boolean; mtime: string | null } | null; scriptError: string | null;
  comments: Note[]; needs: Need[]; assets: CAsset[]; shares: ShareRow[]; drafts: Draft[]; uploads: UploadStatus[]; activity: Activity[];
  deletable: boolean; // nothing hangs off it yet (no folder, notes, files, recordings…), so it can be deleted rather than archived
};
export type Preview = {
  url: string; kind: "youtube" | "reddit" | "x" | "web"; site: string; title: string; description: string; author: string | null;
  image: string | null; durationSec: number | null; views: number | null; published: string | null; score: number | null; comments: number | null;
  fetchedAt: string; error: string | null;
};
export type Priority = "must" | "worth" | "skim" | "skip";
export type Idea = {
  id: string; kind: string; url: string; title: string; note: string; tags: string[]; source: string; createdBy: string; projectId: string | null; createdAt: string;
  queue: boolean; watchedAt: string | null; openedAt: string | null; pinned: boolean; priority: Priority | null; speed: string | null; reason: string | null;
  rankN: number | null; rankedAt: string | null; rankedBy: string | null; preview?: Preview | null; previewPending?: boolean;
  queuedAt: string | null; skippedAt: string | null; takeaway: string | null; takeawayState: TakeState | null; takeawayError: string | null; takeawayAt: string | null; canWatch?: boolean;
  pictures: string[]; takes: Take[]; videoId: string | null; roll: Roll | null; again: string | null;
};
// Settings → Sign-ins (server/signins.ts)
export type SigninState = "ok" | "warn" | "down" | "off";
export type SigninFix = { kind: "terminal"; launch: "claude-login" | "codex-login" | "agy-login" | "xai-login"; command: string; label: string } | { kind: "settings"; page: string; label: string } | { kind: "hint"; text: string };
export type Signin = {
  id: string; name: string; powers: string; state: SigninState; detail: string; account: string | null; since: string | null; sinceLabel: string | null;
  lastOkAt: string | null; lastError: { at: string; message: string } | null; fix: SigninFix | null; test: boolean;
};
export type EffortOpt = { id: string; name: string; note: string };
export type ModelOpt = { id: string; name: string; note: string; aliases?: string[]; efforts?: EffortOpt[]; defaultEffort?: string | null };
export type Thinker = { id: string; name: string; note: string; models?: ModelOpt[]; defaultModel?: string | null };
export type XDraft = {
  id: string; kind: "post" | "reply" | "quote"; body: string; targetUrl: string | null; sourceUrl: string | null; sourceTitle: string | null;
  why: string; state: "suggested" | "draft" | "approved" | "posted" | "dismissed"; day: string | null; author: string; ideaId: string | null;
  projectId: string | null; postedUrl: string | null; postedAt: string | null; createdAt: string; updatedAt: string; length: number;
};
export const previewImg = (key: string) => (isDemo() ? artUrl(key, { kind: "thumb" }) : `/os/api/previews/${key}`);
export const contentFileUrl = (id: string) => (isDemo() ? demoFileUrl(id) : `/os/api/content/assets/${id}/file`);
export const contentThumbUrl = (id: string, w = 480) => (isDemo() ? demoFileUrl(id) : `/os/api/content/assets/${id}/thumb?w=${w}`);
export const projectTab = (p: { id: string; code: string; title: string }) =>
  ({ id: `project:${p.id}`, kind: "project" as const, view: "content" as const, title: `${p.code} ${p.title}`, payload: { id: p.id } });
export type Asset = {
  path: string; abs: string; name: string; type: "image" | "video" | "audio" | "doc" | "file"; size: number; mtime: string;
  agent: string | null; readOnly: boolean;
  auto?: string[]; // tags it has because of where it lives: its project and the project's space (server/library.ts autoTags)
  meta: {
    prompt?: string; preset?: string; aspect?: string; agent?: string; jobId?: string; createdAt?: string;
    // captured from an agent's Hermes cache: "generated" by the agent, or a photo the owner "sent" to agent `to`
    origin?: "generated" | "sent"; to?: string; caption?: string; note?: string; via?: string; model?: string; source?: string;
    engine?: string; // Studio → Motion
    tool?: string; // Studio → Images: the engine, where it isn't Codex ("google (antigravity)")
    song?: { title?: string; style?: string; lyrics?: string; instrumental?: boolean; seconds?: number; bpm?: number; key?: string; timeSignature?: string; language?: string; seed?: string; take?: number; of?: number }; // Studio → Songs
    video?: { model?: string; engine?: string; seconds?: number; aspect?: string; resolution?: string; audio?: boolean; seed?: number; usd?: number; credits?: number | null; image?: string | null }; // Studio → Video
    poster?: string; youtube?: import("../views/content/youtube").YtMeta; // a YouTube download (server/youtube.ts)
    tags?: string[]; // the owner's (and agents') labels on it (server/library.ts)
  } | null;
  w?: number; h?: number; // an image's size as it shows, when the listing asked for sizes (galleries: components/Masonry.tsx)
};
export type Folder = { path: string; name: string; count: number; children: Folder[]; agent?: string; readOnly?: boolean };
export type Job = {
  id: string; engine?: "codex" | "google"; by?: string; prompt: string; preset: string; aspect: string; count: number; refs: string[]; saveTo: string;
  status: "queued" | "running" | "done" | "failed"; queuedAt: string; startedAt: string | null; endedAt: string | null;
  error: string | null; outputs: string[]; note: string | null; made?: number; parts?: number; partsDone?: number;
};
// ── Jot (server/jot.ts) ──
export type JotKind = "note" | "task" | "dont-forget" | "remind" | "clip";
export type JotFile = { id: string; name: string; type: string; size: number; width: number | null; height: number | null; url: string; thumb: string | null };
export type JotColor = "amber" | "bone" | "olive" | "sky" | "rose";
// a note's spot on the board; a don't-forget's day (today's tick-off, its time, the last 7 days)
export type JotBoard = { x: number; y: number; w: number; h: number; z: number; color: JotColor };
export type JotDaily = {
  time: string | null; days: number; ping: boolean; today: string; on: boolean; doneToday: boolean; doneAt: string | null; dueAt: string | null; late: boolean;
  history: { day: string; state: "done" | "missed" | "late" | "open" | "off" | "new" }[];
  pinged: { status: "sending" | "sent" | "retrying" | "failed"; error: string | null; sentAt: string | null } | null;
};
export type JotItem = {
  id: string; kind: JotKind; text: string; source: string; by: string; pinned: boolean; doneAt: string | null; dueAt: string | null;
  project: string | null; // the project (lib/projects) it belongs to, if any
  remind: { status: "scheduled" | "sending" | "sent" | "retrying" | "failed"; remindedAt: string | null; error: string | null; attempts: number; nextTryAt: string | null } | null;
  board: JotBoard | null; daily: JotDaily | null;
  files: JotFile[]; createdAt: string; updatedAt: string;
};
export type JotDelivery = { via: "off" | "hermes" | "discord"; ready: boolean; target: string; note: string };
export type JotCounts = Record<"all" | "archive" | JotKind, number>;
export type JotSummary = {
  counts: JotCounts; reminders: { id: string; text: string; dueAt: string; status: string; error: string | null }[]; delivery: JotDelivery;
  daily: { today: string; total: number; done: number; late: { id: string; text: string; time: string; dueAt: string }[] };
};
export type JotList = { items: JotItem[]; counts: JotCounts; delivery: JotDelivery; shareUrl: string | null; timezone: string; today: string };
export type Session = { id: string; agent: string; workspace: string; cwd: string; createdAt: string; exited: number | null };
// ── Crew → Schedules (server/schedules.ts) ──
export type SchedTarget = { kind: string; label: string; detail: string | null; raw: string };
export type SchedItem = {
  source: "hermes" | "system" | "os"; id: string; name: string; agent: string; profile: string | null; store: string | null;
  kind: "agent" | "script" | "timer" | "command" | "loop";
  schedule: { kind: string; text: string; human: string; tz: string | null };
  state: "active" | "paused" | "disabled" | "done"; pausedAt: string | null; pausedReason: string | null;
  health: "ok" | "warn" | "failing" | "never" | "running";
  nextRunAt: string | null; lastRunAt: string | null; late: boolean; lateBySec: number | null; runningSince?: string | null;
  lastStatus: string | null; lastError: string | null; deliveryError: string | null; failureStreak: number; note: string | null;
  deliver: SchedTarget[]; onFailure: SchedTarget[];
  model: string | null; provider: string | null; modelNote: string | null; script: string | null; skills: string[]; toolsets: string[];
  prompt: string | null; workdir: string | null; createdAt: string | null;
  runsDone: number | null; runsLimit: number | null; outputs: number | null;
  upcoming: string[]; upcomingCut: boolean; everyMs: number | null;
};
export type SchedSource = {
  id: string; label: string; count: number; error: string | null; where?: string;
  stores?: { store: string; agent: string; file: string; jobs: number; tz: string; tzLabel: string; tzSet: boolean; heartbeatAt?: string | null; error: string | null }[];
};
export type SchedData = { now: string; tz: string; tzLabel: string; fetchedAt: string | null; error: string | null; sources: SchedSource[]; items: SchedItem[] };
export type SchedRun = { file: string; ranAt: string | null; size: number; status: "ok" | "silent" | "failed" | "empty"; summary: string | null };
export type SchedRunDoc = SchedRun & { cap: number; truncated: boolean; markdown: string; response: string | null };

// ── Approvals (server/approvals.ts): the owner-action-center plugin's requests. Times are epoch ms. ──
export type ApprovalSend = "sent" | "sending" | "skipped" | "failed" | null;
export type ApprovalOutcome = "waiting" | "approved" | "denied" | "expired" | "gone" | "closed";
export type Approval = {
  id: string; agent: string; agentId: string; created: number; expires: number; imessageAt: number | null;
  discord: ApprovalSend; discordNote: string | null; imessage: ApprovalSend; imessageNote: string | null;
  status: string; outcome: ApprovalOutcome; where: "discord" | "imessage" | "os" | "other" | null;
  answeredAt: number | null; pickedUp: number | null; live: boolean | null;
  title: string; impact: string; why: string; command: string; truncated: boolean; preview: string; details: string;
  /** asked in a chat (server/chat-approvals.ts), not through the approvals plugin: whose, which one (null: not known yet), and the agent's own id for it */
  chat: { profile: string; session: string | null; request: string } | null;
  /** a yes given in the chat itself that covers more than the one step: for that chat, or from then on */
  lasts: "chat" | null;
};
export type ApprovalStatus = {
  state: "on" | "off" | "elsewhere" | "unknown"; on: boolean; agent: string; profile: string; mode: string | null; timeout: number | null;
  transport: string | null; pluginEnabled: boolean; message: string; store: { dir: string; exists: boolean };
};
export type ApprovalsData = { now: number; status: ApprovalStatus; pending: Approval[]; history: Approval[]; error: string | null };

// ── Asks (server/asks.ts): an agent's "go on this step?" or question, answered in Command → Needs you ──
export type Ask = {
  id: string; agent: string; agentId: string; profile: string | null; kind: "go" | "question"; title: string; detail: string;
  task: string | null; choices: string[]; questions?: QuestionItem[]; discord: string | null; created: string; status: "waiting" | "answered" | "closed";
  answer: string | null; answeredAt: string | null; note: string | null; closedAt: string | null;
};
export type AsksData = { waiting: Ask[]; recent: Ask[]; now: number };
export type AskAnswerInput = string | Extract<Methods["needs.answer"]["p"]["answer"], { answers: unknown }>;
export type AskAnswer = { ask: Ask; send: { profile: string; text: string } | null; message: string };

// ── The secret card (server/secret-asks.ts): an agent's request for a key, never a value ──
export type SecretCardData = {
  id: string; agent: string; profile: string | null; talk: string | null; name: string; place: string | null; why: string; byOwner: boolean;
  where: string[]; replaces: string | null; read: string | null; sealed: string | null; filed: "no" | "unknown" | "yes"; loaded: "no" | "yes" | "failed" | "started"; created: string;
  /** a save is going (here or in another tab); the name can't change; the password manager last said the name is taken
   *  (and whether it gave a mark, so Replace it is offered); where it stands, in plain words, when it isn't simply
   *  waiting (couldn't confirm, interrupted, filed but not loaded) */
  saving: boolean; frozen: boolean; taken: boolean; replaceable: boolean; status: string | null;
};
export type SecretsData = { waiting: SecretCardData[]; filer: boolean; places: { id: string; label: string; set: boolean }[]; now: number };
export type SecretGiven = { state: "saved"; id: string; name: string; say: string; again?: true };

// ── Studio → Motion (server/motion.ts) ──
// ready = written and built, playing live in the Edit Bay; done = rendered too, and in the Library
export type MotionStatus = "queued" | "preparing" | "writing" | "building" | "ready" | "rendering" | "saving" | "done" | "failed" | "canceled";
export type MotionRun = {
  n: number; feedback: string | null; via: string; model: string; by: string | null;
  status: MotionStatus; progress: number | null; activity: string | null;
  phase: "write" | "render"; preview: string | null; comp: string | null; notes: string[]; renderError: string | null; buildMs: number | null;
  queuedAt: string; startedAt: string | null; endedAt: string | null; error: string | null;
  fixed: boolean; note: string | null; changed: string[]; adjusted: string[];
  file: string | null; posterFile: string | null; video: string | null; poster: string | null; saveError: string | null;
  writeMs: number | null; renderMs: number | null;
  on?: string | null; onLabel?: string | null; // the computer it renders (or rendered) on; none: this OS
};
// a connected computer that can render (server/workers.ts): why it can't right now, when it can't
export type MotionWorker = { id: string; label: string; ready: boolean; why: string | null; online: boolean; busy: boolean; cpu: string; cores: number; gpus: string[] };
export type MotionJob = {
  id: string; prompt: string; engine: "remotion" | "hyperframes"; aspect: string; seconds: number; width: number; height: number; fps: number;
  refs: string[]; saveTo: string; createdAt: string; runs: MotionRun[]; notes: MotionNote[];
};
// Studio → Edit Bay: a note pinned to a frame (or a stretch) of one version, with what the owner drew (0–1 of the frame)
export type MotionMark = { kind: "pen" | "arrow" | "box" | "circle" | "pin"; pts: number[]; color: string };
export type MotionNote = {
  id: string; n: number; frame: number; to: number | null; text: string; marks: MotionMark[];
  status: "open" | "sent" | "fixed" | "done"; at: string; sentIn: number | null; reply: string | null; again: number;
  picture: string | null; pictureError: string | null;
};
export type MotionState = {
  jobs: MotionJob[]; engines: { id: string; name: string; note: string; ok: boolean; why: string | null; style?: string | null }[];
  helpers: { id: string; name: string; note: string }[]; shapes: { id: string; w: number; h: number; label: string }[];
  maxSeconds: number; maxText: number; maxRefs: number; saveTo: string; queued: number;
  remotion: { state: "missing" | "installing" | "ready" | "failed"; step: string | null; progress?: number | null; error: string | null; bytes: number | null };
  workers?: MotionWorker[];
};
// ── Notifications (server/notify.ts) ──
export type NoticeCategory = "approvals" | "reminders" | "crons" | "studio" | "crew" | "projects" | "system" | "school";
export type Notice = {
  id: string; category: NoticeCategory; title: string; body: string; url: string | null; urgency: "low" | "normal" | "high";
  createdAt: string; readAt: string | null;
};
export type NoticePrefs = { cats: Record<NoticeCategory, "on" | "off" | "failures" | "pings" | "all">; quiet: { on: boolean; from: string; to: string } };
export type NoticeDevice = {
  id: string; name: string; platform: string; hash: string; createdAt: string; lastOkAt: string | null; lastFailAt: string | null;
  lastError: string | null; pushes: number; prefs: NoticePrefs;
};
export type CronMode = "failures" | "every" | "off";
/** What a project raises (server/notify.ts projectPrefs): pings and major drops, every update, or nothing. */
export type ProjectNotifyMode = "pings" | "all" | "off";
/** `projects`: per project, "<project id>" or "connected:<connection id>". */
export type ProjectNotifyPrefs = { mode: ProjectNotifyMode; projects: Record<string, ProjectNotifyMode> };
export type NoticeSettings = {
  categories: { id: NoticeCategory; label: string; urgency: string; push: string; hint: string; options: string[] }[];
  crons: { runs: CronMode; jobs: Record<string, CronMode>; stall: { jobs: number; minutes: number } };
  projects: ProjectNotifyPrefs;
  devices: NoticeDevice[]; publicKey: string | null; timezone: string; https: string | null;
};

export const motionFile = (id: string, rel: string) => (isDemo() ? demoFileUrl(`motion/${id}/${rel}`) : `/os/api/studio/motion/${id}/file?rel=${encodeURIComponent(rel)}`);
export const motionOver = (r: MotionRun) => r.status === "done" || r.status === "ready" || r.status === "failed" || r.status === "canceled";
