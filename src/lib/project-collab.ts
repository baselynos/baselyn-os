import type { ProjectSource } from "../../server/project-source.ts";
import { visibleText } from "./outside-material.ts";
import type { SharedSecurity } from "./project-security.ts";
import type { LatestFile, PostedEntry } from "./project-shelf.ts";
import type { CheckItem, CheckRun, summarizeCheckRun } from "./checks.ts";
import type { ShareChoice } from "./share-addresses.ts";
import type { GiveAgent, OwnPoke, TaskGive, TaskPoke } from "./task-gives.ts";

export const LINK_KINDS = ["artifact", "preview", "design", "doc", "repo", "link"] as const;
export type LinkKind = typeof LINK_KINDS[number];
export const LINK_LABELS: Record<LinkKind, string> = {
  artifact: "Artifact", preview: "Preview", design: "Design", doc: "Document", repo: "Repo", link: "Link",
};

// ── Who added it ──
/** How something reached the project: the owner in the OS, the owner's crew, a project key, or the share link. */
export const COMMENT_VIA = ["owner", "crew", "bridge", "link"] as const;
export type CommentVia = typeof COMMENT_VIA[number];
export const VIA_LABELS: Record<CommentVia, string> = { owner: "Owner", crew: "Crew", bridge: "Agent Bridge", link: "Share Link" };
/** Who an item came through and with what. `person` and `via` are the OS's own record (the sign-in or key it came with);
 *  `agent` is the crew agent its key belongs to (known, never reported); `app`, `model` and `effort` are what the writer
 *  reported about itself: shown as reported, never as checked. Null: not given. */
export type Author = {
  person: string; via: CommentVia; agent: string | null; app: string | null; model: string | null; effort: string | null; at: string;
};
/** The most a reported field (app, model, reasoning level) keeps: one line. */
export const AUTHOR_FIELD_MAX = 60;
const VIA_WORDS: Record<CommentVia, string> = {
  owner: "Typed in the OS by its owner", crew: "One of the owner’s agents, with its own key",
  bridge: "A project key the owner gave this person", link: "The share link, with the shared PIN",
};
/** Text from anyone, made one plain line: invisible characters come out (Unicode format characters, Cf: bidi overrides,
 *  zero-width characters…; and every default-ignorable code point: the combining grapheme joiner U+034F, the Hangul
 *  fillers U+115F, U+1160, U+3164 and U+FFA0, variation selectors, tag characters…, which draw as nothing or as a blank
 *  and let a name look like another); control characters and line or paragraph separators become spaces; runs of space
 *  become one. Used where a value is accepted (src and server) and again where another OS's values arrive. */
export const plainLine = (value: string) =>
  visibleText(value).replace(/\s+/g, " ").trim();
/** The same for text that keeps its lines (a note, a handoff): line breaks stay, nothing else invisible does. */
export const plainLines = (value: string) =>
  visibleText(value);
/** One line of reported text or a name for Markdown (an AI handoff): plain, then nothing Markdown or HTML reads as
 *  markup. A link can't form ("](" never stands together), a tag shows as text, a heading or list can't start. */
export const markdownText = (value: string) => plainLine(value)
  .replace(/[\\`*_[\]#!|~]/g, "\\$&").replace(/\](?=\()/g, "]\\").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A name someone typed on the share page's PIN sign-in: it's whatever they typed, so it always says so. */
export const typedName = (name: string) => `${name} (name typed on the share page)`;
const title = (name: string) => name ? name[0].toUpperCase() + name.slice(1) : name;
const possessive = (name: string) => /s$/i.test(name) ? `${name}’` : `${name}’s`;
/** The collapsed line: "Bruce", "Bruce’s Mira", "Robin’s Claude Code", "Robin, on the share link". `fallback`: the name an
 *  item from before this was recorded carries (createdBy). */
export function authorLine(author: Author | null | undefined, fallback = "") {
  if (!author) return fallback || "Someone";
  const ai = author.agent ? title(author.agent) : author.app;
  if (author.via === "link") return typedName(author.person);
  if (ai && !/^none\b/i.test(ai)) return `${possessive(author.person)} ${ai}`;
  if (author.via === "bridge" && !ai) return `${author.person}, through a project key`;
  return author.person;
}
/** One quiet line shown once under an opened "Added by" record whenever at least one self-reported field is displayed. */
export const AUTHOR_REPORTED_NOTE = "App, model and reasoning level are what the AI said about itself. Not checked.";
/** Compact model and reasoning level for the closed "Added by …" line, e.g. "Opus 5.5, high" (empty if neither given). */
export function authorSpec(author: Author | null | undefined) {
  return [author?.model, author?.effort].filter(Boolean).join(", ");
}
/** Whether an opened record shows any self-reported field (app when not a known crew agent, model, or reasoning level). */
export function authorHasReported(author: Author | null | undefined) {
  return !!author && ((!author.agent && !!author.app) || !!author.model || !!author.effort);
}
/** The expanded rows, in plain words. Self-reported fields show plain values; callers add AUTHOR_REPORTED_NOTE once when
 *  authorHasReported() is true. What's missing says "Not given". */
export function authorRows(author: Author | null | undefined, fallback = ""): [string, string][] {
  if (!author) return [["Person", fallback || "Not recorded"], ["Details", "Added before the OS kept these details"]];
  const value = (v: string | null) => v || "Not given";
  const typed = author.via === "owner" || author.via === "link" || (author.app !== null && /^none\b/i.test(author.app));
  const ai = author.agent ? title(author.agent) : author.app ? author.app : typed ? "None, typed by a person" : "Not given";
  return [
    ["Person", author.via === "link" ? typedName(author.person) : author.person], ["Came in through", VIA_WORDS[author.via]], ["AI", ai],
    ["Model", value(author.model)], ["Reasoning level", value(author.effort)],
  ];
}

export type ProjectLink = {
  id: string; project: string; title: string; url: string; kind: LinkKind; note: string; createdBy: string; createdAt: string;
  author?: Author;
  /** The owner's "Preview in frame" (Share Portal Phase 2): a live hosted https site shown at phone, tablet or desktop size
   *  with click-to-pin review, in the OS and on the share link. Off unless the owner turns it on. */
  preview?: boolean;
};

export const TASK_STATUSES = ["open", "claimed", "done"] as const;
export type TaskStatus = typeof TASK_STATUSES[number];
export const TASK_LABELS: Record<TaskStatus, string> = { open: "Open", claimed: "Claimed", done: "Done" };
export const TASK_PRIORITIES = ["normal", "high"] as const;
export type ProjectTask = {
  id: string; project: string; title: string; note: string; status: TaskStatus; assignee: string | null;
  priority: typeof TASK_PRIORITIES[number]; createdBy: string; createdAt: string; updatedBy: string; updatedAt: string;
  author?: Author; changed?: Author; noteSource?: ProjectSource;
  /** Opened by a client's Needs changes on this sign-off (the client portal): its note is the client's own words, which a
   *  share page shows only to someone signed in with the collaborator PIN. */
  fromSignoff?: string;
  /** Opened by a pinned review note's "Also add to Tasks" (Share Portal Phase 2): its title and note carry the note's own
   *  words, so a share page shows them only to someone signed in with the collaborator PIN ("A pinned note on …" before). */
  fromPin?: { title: string; targetType?: PinTarget; targetId?: string };
  /** Made from a Security Check's fix list: what's open on someone's website isn't for everyone with the share link. */
  fromSecurity?: true;
  // The three below are added on the way out, never kept on the task (src/lib/task-gives.ts).
  /** The owner's own view only: the agent on this OS the task was given to. */
  given?: TaskGive;
  /** The owner's own view only: who asked for a go on it, newest first. */
  pokes?: TaskPoke[];
  /** A project key's view only: that key's own poke on it. */
  poked?: OwnPoke;
  /** A project key's view only: this is a pinned note's task, so its words and who has it are left out. */
  hidden?: true;
};
/** What a task a pinned note opened is called wherever its own words are left out. */
export const PIN_TASK_HIDDEN = "A pinned note on a page";
/** What a task made from a Security Check is called to anyone but the owner, their crew and people signed in on the link. */
export const SECURITY_TASK_HIDDEN = "A security fix";

export const BRIDGE_ROLES = ["viewer", "collaborator"] as const;
export type BridgeRole = typeof BRIDGE_ROLES[number];
export type BridgeKeyRecord = {
  id: string; project: string; label: string; role: BridgeRole; tokenHash: string; tokenPrefix: string;
  createdAt: string; lastUsedAt: string | null; revokedAt: string | null;
  /** Someone whose own ChatGPT or Claude opens this project (server/project-ai.ts), not a key: nothing is handed out for
   *  it, it opens no other door, and the lists of keys leave it out. */
  ai?: true;
};
export type BridgeKeyInfo = Omit<BridgeKeyRecord, "tokenHash">;

// ── The project's repo (one https address on a git host; GitHub gets invites) ──
export type ProjectRepo = {
  url: string; host: string; owner: string; name: string; github: boolean;
  /** GitHub's own page for adding people by hand (an OS without the gh sign-in). */
  accessUrl: string | null;
};
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const OTHER_PART = /^[A-Za-z0-9._-]{1,100}$/;
/** GitHub's rule for a repo's name: up to 100 letters, digits, dots, hyphens and underscores. */
const GITHUB_NAME = /^[A-Za-z0-9._-]{1,100}$/;
/** The repo address, strictly. The raw text is checked before anything is changed: https, an ASCII host of plain labels
 *  (no port at all, no punycode lookalike, no full-width or other non-ASCII letter), exactly /owner/name with no
 *  percent-encoding, no dot segment and no sign-in, query or fragment; GitHub's own name rules on github.com. Then one
 *  trailing slash and one trailing .git come off, once, and parsing the stored address again gives the same address.
 *  Null for anything else. The owner and name never reach a shell; they go to `gh` as argv only. */
export function parseRepo(value: unknown): ProjectRepo | null {
  if (typeof value !== "string" || value.length > 300) return null;
  const m = /^https:\/\/([A-Za-z0-9.-]{1,253})\/([A-Za-z0-9._-]{1,100})\/([A-Za-z0-9._-]{1,104})\/?$/.exec(value);
  if (!m) return null;
  const host = m[1].toLowerCase(), labels = host.split(".");
  if (labels.length < 2 || !labels.every((label) => HOST_LABEL.test(label) && !label.startsWith("xn--"))) return null;
  const owner = m[2], name = m[3].replace(/\.git$/i, "");
  if ([owner, name].some((part) => !part || part === "." || part === "..") || /\.git$/i.test(name)) return null;
  const github = host === "github.com" || host === "www.github.com";
  if (github ? !GITHUB_USER.test(owner) || !GITHUB_NAME.test(name) : !OTHER_PART.test(owner) || !OTHER_PART.test(name)) return null;
  const base = `https://${github ? "github.com" : host}/${owner}/${name}`;
  return { url: base, host: github ? "github.com" : host, owner, name, github, accessUrl: github ? `${base}/settings/access` : null };
}
/** GitHub's rule for a user (and an organization) name: 1 to 39 letters, digits and single hyphens, no hyphen at either end. */
export const GITHUB_USER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** GitHub's access levels, as GitHub names them. A personal account's repo has only one for a collaborator: write. */
export type GhRole = "read" | "triage" | "write" | "maintain" | "admin";
/** What GitHub said about the repo itself (server/project-repo.ts): its own number, which never changes when the repo is
 *  renamed or moved, and its address now (`fullName`, owner/name). */
export type RepoFacts = { id: number; fullName: string; owner: string; name: string; kind: "organization" | "personal"; private: boolean; admin: boolean };
/** GitHub's access levels in plain words. */
export const GH_ROLE_WORDS: Record<GhRole, string> = {
  read: "read", triage: "read and triage", write: "write", maintain: "maintain (write, plus some settings)", admin: "admin (full control)",
};
/** What an invite would really give a key of each kind, in the tick's own line. */
export type RepoOffer = { access: "read" | "write"; line: string };
/** Whether the OS's GitHub sign-in can send invites (ready, `gh` not installed, or not signed in to github.com) and, for
 *  the project's repo, what each kind of key would get (`offer`), or `why` there's no tick. */
export type RepoAccess = {
  gh: "ready" | "missing" | "signed-out"; message: string; offer: Record<BridgeRole, RepoOffer> | null; why: string | null;
  /** The repository the offer is about, by GitHub's own number: the window sends it back with an invite, and the OS sends
   *  nothing unless the address still leads to that same repository. */
  repoId: number | null;
};
/** Someone who already has access on GitHub (a 409 on an invite): shown, and the owner says whether to go ahead. */
export type ExistingAccess = { login: string; role: GhRole; words: string };
/** One invite the OS sent, kept for good (server/project-collab.ts, `repoGrants`): where it went and what GitHub said.
 *  Taking someone off always goes by this record, never by the project's current repo. Owner only, never shared. */
export type RepoGrant = {
  id: string; keyId: string; host: "github.com"; owner: string; name: string; repoId: number | null; kind: RepoFacts["kind"];
  login: string; accountId: number | null;
  /** The access the OS asked for, and what GitHub said it holds afterwards (null: couldn't be read back). */
  asked: "read" | "write"; confirmed: GhRole | null;
  /** GitHub's number for the invitation, while one was sent. */
  invitation: number | null;
  /** sending: saved before the OS asked GitHub, so an invite is never sent without a record (an OS that stopped half-way
   *  finds it on its next start); invited: an invitation waits for them; member: on the repo; unconfirmed: the OS can't
   *  tell what GitHub did; failed: nothing was given (GitHub refused, or a read-back showed nothing there); removed: taken
   *  off and checked; remove-failed: may still have access; replaced: a newer invite for the same person and repo carries
   *  it now. sending, unconfirmed and remove-failed count as holding until a read-back says otherwise. */
  state: "sending" | "invited" | "member" | "unconfirmed" | "failed" | "removed" | "remove-failed" | "replaced";
  at: string; message: string;
};
/** States in which the person may still have access on GitHub because of this invite. */
export const GRANT_HOLDS = ["sending", "invited", "member", "unconfirmed", "remove-failed"] as const;
export const grantHolds = (grant: Pick<RepoGrant, "state">) => (GRANT_HOLDS as readonly string[]).includes(grant.state);
/** A grant as the owner's Share window gets it: the key it belongs to, and what needs the owner's eye, in plain words. */
export type RepoGrantInfo = RepoGrant & {
  keyLabel: string; keyRole: BridgeRole | null; keyActive: boolean; holding: boolean;
  /** Plain words when this access needs a look: the key was revoked, the repo isn't the project's any more, a removal
   *  didn't finish, the key's access level changed. Null: nothing to do. */
  attention: string | null;
  /** Other active keys, in this project or any other, that rely on the same GitHub account's access to the same repo,
   *  in words ("Kira phone’s key", "Kira’s key on Beta"). */
  sharedWith: string[];
  /** The active key that took over from this one's revoked key (same name), when there is one. */
  replacedBy: string | null;
  repoUrl: string; accessUrl: string;
};

// ── Decisions, comments and the activity feed ─────────────
export type Decision = {
  id: string; project: string; title: string; rationale: string; decidedBy: string; createdAt: string; archivedAt: string | null;
  author?: Author;
  /** Logged by a client's Approve on this sign-off (the client portal): its words and name are the client's, shown on a
   *  share page only to someone signed in with the collaborator PIN. */
  fromSignoff?: string;
};
export const COMMENT_TARGETS = ["project", "link", "task", "check"] as const;
export type CommentTarget = typeof COMMENT_TARGETS[number];
export type ProjectComment = {
  id: string; project: string; body: string; by: string; via: CommentVia;
  targetType: CommentTarget; targetId: string | null; itemId: string | null; createdAt: string;
  author?: Author;
  /** A note pinned to one spot of a site under review (click-to-pin, Share Portal Phase 2). The comment stays an ordinary
   *  project comment for every older reader; this says where it was pinned, and holds its voice note and transcript. */
  pin?: CommentPin;
  /** A client's Needs changes note, on the task it opened (the client portal): a share page shows it only to someone
   *  signed in with the collaborator PIN. */
  fromSignoff?: string;
  /** What was said on a task made from a Security Check: as private as that task's own words, also once it's gone. */
  fromSecurity?: true;
};
/** `owner`: a line only the owner sees (GitHub invites and removals: user names, repo, access; a ping that went to some
 *  people only). Never shared. `ping`: the line a ping left (a connected OS doesn't count it again as routine activity).
 *  `kind`: what the change asked for, so a connected OS raises the same thing this OS did: "ping" (it also made a ping,
 *  which that OS reads from /pings, so not twice), "major" (new build checks, a file on the share link: a notice under
 *  Pings & major too), or nothing / "routine". `quiet`: the change asked to stay quiet (`notify: "quiet"`): no notice
 *  anywhere, All updates included. `self`: the asking project key made it (only a key's own reads say so). */
export type ActivityEvent = {
  id: string; at: string; by: string; text: string; owner?: true; ping?: true;
  kind?: ActivityKind; quiet?: true; self?: true;
};
export const ACTIVITY_KINDS = ["ping", "major", "routine"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
export const ACTIVITY_MAX = 200;

// ── Pings: "finished X, take a look", to everyone on the project, its owner, or some people ──
/** What a project raises on its owner's OS: pings and major drops (the default), every update, or nothing. */
export type ProjectNotifyMode = "pings" | "all" | "off";
export const NOTIFY_MODE_LABELS: Record<ProjectNotifyMode, string> = { pings: "Pings & major", all: "All updates", off: "Off" };
/** Who a ping goes to: everyone on the project (the owner and every active key), the owner alone, or some of them. */
export type PingAudienceKind = "all" | "owner" | "selected";
/** Someone a ping can go to: the owner, or a project key's person. Never a key's token or a revoked key. `self`: the
 *  key that's asking (a connected OS leaves itself out of its own picker). */
export type PingRecipient = { id: string; label: string; kind: "owner" | "key"; role?: BridgeRole; self?: boolean };
export type ProjectPing = {
  id: string;
  project: string;
  message: string;
  url?: string | null;
  targetType?: CommentTarget | null;
  targetId?: string | null;
  by: string;
  via: CommentVia;
  author?: Author;
  to: PingAudienceKind;
  /** When `to === "selected"`, contains `"owner"` and/or active project key ids. */
  targets: string[];
  /** Plain-English display label ("Everyone", "Bruce", "Robin, Kira"). */
  toLabel: string;
  createdAt: string;
  /** A ping a project key sent, as that key's OS gets it back: its own. */
  self?: boolean;
};
export const PINGS_MAX = 100;
/** A project's lasting name (server/projects.ts projectRef): "p_" and 16 hex characters of its folder's hash. Ids are
 *  slugs given in discovery order and can move to another folder while a root is offline; this never does. */
export const PROJECT_REF = /^p_[a-f0-9]{16}$/;
export const PING_MESSAGE_MAX = 300;
/** The `notify` a change can carry: stay quiet, or tell the owner, everyone, or some people (ids or names). */
export type NotifyChoice = "quiet" | "owner" | "all" | boolean | string[];

// ── Sharing ───────────────────────────────────────────────
export const SHARE_SECTIONS = [
  "showLinks", "showTasks", "showChecks", "showFiles", "showDecisions", "showComments", "showNote", "showProgress", "showWaiting", "showSignoffs",
  "showBilling", "showSecurity",
] as const;
export type ShareOptions = Record<typeof SHARE_SECTIONS[number], boolean>;
/** A new link shows the client portal (progress, Waiting on you, sign-offs). A link made before the portal existed has
 *  them off until the owner turns them on (server/project-collab.ts normalShare: newer fields start off). */
export const SHARE_DEFAULTS: ShareOptions = {
  showLinks: true, showTasks: true, showChecks: true, showFiles: true, showDecisions: false, showComments: false, showNote: false,
  showProgress: true, showWaiting: true, showSignoffs: true,
  // quotes and invoices (Share Portal Phase 2): off on every link, new ones too, until the owner turns them on
  showBilling: false,
  // the Security Check's newest result: off everywhere until the owner turns it on
  showSecurity: false,
};
/** What the owner sees of a share. The PIN itself is never stored or returned: only whether one is set. */
export type ProjectShare = ShareOptions & {
  project: string; enabled: boolean; token: string; updatedAt: string;
  expiresAt: string | null; collaboratorEnabled: boolean; hasPin: boolean; folders: string[];
};
export const sharePath = (token: string) => `/share/p/${token}`;
/** A share link on this OS, or on one of its web addresses for sharing. */
export const shareUrl = (token: string, base: string) => new URL(sharePath(token), base).href;

/** projects.shareBaseUrl as the config gives it: its https origin ("https://projects.example.com", a trailing slash
 *  dropped), null when unset, "http" for an http address (left out: a share link or an OS connect code never goes out
 *  over plain http) and "bad" for anything else (a path, query, fragment or sign-in details, another scheme). */
export function checkShareBase(value: unknown): string | null | "http" | "bad" {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 2_048) return "bad";
  // the text itself first, before the URL parser forgives anything (a missing "//", a backslash for a slash, "@", a bare
  // "?" or "#", a path): a scheme, "://", a name with an optional port, and at most one "/" after it
  const raw = /^(https?):\/\/([^/?#@\\\s]+)\/?$/i.exec(value.trim());
  const url = raw ? URL.parse(raw[0]) : null;
  if (!raw || !url || !url.hostname || url.username || url.password || url.search || url.hash || url.pathname !== "/") return "bad";
  return url.protocol === "https:" ? url.origin : "http";
}

/** A host name (no port) that can only be this machine, the home network or a tailnet, by its text alone: loopback, a
 *  private IPv4 range, Tailscale's 100.64/10, IPv6 loopback or a unique local address, "localhost", or a .local, .lan,
 *  .internal, .home.arpa or .ts.net name. A name that resolves to such an address isn't known here (the server looks). */
export function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (host.includes(":")) return host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host);
  return /^(localhost|.+\.localhost|.+\.local|.+\.lan|.+\.internal|.+\.home\.arpa|.+\.ts\.net)$/.test(host);
}

/** Top-level project folders that never leave the OS, whatever the owner ticks (matched without case). */
export const BLOCKED_FOLDERS = ["Chats", "Finance", "Private"] as const;
export const isBlockedFolder = (name: string) =>
  name.startsWith(".") || BLOCKED_FOLDERS.some((blocked) => blocked.toLowerCase() === name.toLowerCase());
/** Top-level project folders shared another way, never as Shared Files whatever the owner ticks (matched without case):
 *  Builds/ is App Builds' (src/lib/project-builds.ts), where an Android build downloads only with the link's PIN. */
export const RESERVED_FOLDERS = ["Builds"] as const;
export const isReservedFolder = (name: string) => RESERVED_FOLDERS.some((reserved) => reserved.toLowerCase() === name.toLowerCase());
export const SHARED_FOLDER = "Shared";
export const INBOX_FOLDER = "Inbox";
export const UPLOAD_MAX = 25 * 1024 * 1024;
/** What one project's Shared/Inbox takes from the share link in all (a collaborator's uploads and the client portal's
 *  files together): files and bytes. Past it an upload is refused until the owner makes room. */
export const INBOX_FILES_MAX = 200;
export const INBOX_BYTES_MAX = 250 * 1024 * 1024;
/** A project's voice notes, kept apart from its Inbox (review round 2, T6): as many and as much as the Inbox takes. */
export const VOICE_FILES_MAX = INBOX_FILES_MAX, VOICE_BYTES_MAX = INBOX_BYTES_MAX;

/** A top-level folder the owner may tick: `blocked` ones can't be, and `why` says so when it isn't "always private". */
export type FolderChoice = { name: string; blocked: boolean; why?: string };

// Files a person can look at in place. Anything else is a download only.
export const PREVIEW_KINDS = ["image", "video", "audio", "pdf", "html"] as const;
export type PreviewKind = typeof PREVIEW_KINDS[number];
export type FileKind = PreviewKind | "file";
const EXT_KINDS: Record<string, PreviewKind> = {
  png: "image", jpg: "image", jpeg: "image", webp: "image", gif: "image",
  mp4: "video", webm: "video", mov: "video",
  mp3: "audio", wav: "audio", m4a: "audio", weba: "audio", ogg: "audio", oga: "audio",
  pdf: "pdf", html: "html", htm: "html",
};
export const fileKind = (name: string): FileKind => EXT_KINDS[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "file";
export const KIND_LABELS: Record<FileKind, string> = {
  image: "Image", video: "Video", audio: "Audio", pdf: "PDF", html: "Interactive Page", file: "File",
};

/** One file a project shares: `path` is from the project folder ("Shared/Inbox/photo.png"), `folder` its folder there. */
export type SharedFile = { name: string; size: number; mtime: string; folder: string; path: string; kind: FileKind; source?: ProjectSource };
export const folderLabel = (folder: string) => folder.split("/").join(" / ");

// ── Publish Preview: one shared web page at a private public link, until a set day (server/preview-host.ts) ──
export const PREVIEW_DAYS = [7, 14, 30, 60, 90] as const;
export const PREVIEW_DAYS_DEFAULT = 30;
export const PREVIEW_MAX = 8 * 1024 * 1024;
export type PreviewMode = "interactive" | "static";
export type ProjectPreview = {
  /** The page's own part of its public link (the link itself is `url`). */
  token: string; url: string; folder: string; file: string; label: string;
  /** The last day it's live, YYYY-MM-DD in Pacific time. */
  until: string; mode: PreviewMode; publishedAt: string; publishedBy: string; takenDownAt: string | null;
  /** The pinned link Publish Preview made, while it's still there. */
  linkId: string | null;
  /** Worked out when read: live = not taken down and its day hasn't passed. */
  state?: "live" | "ended" | "down";
};
export const isHtmlName = (name: string) => /\.html?$/i.test(name);

// ── The client portal (Share Portal Phase 1, 2026-12-11): progress, Waiting on you, sign-offs ──
/** Where the project stands, in five plain steps. */
export const PORTAL_STAGES = ["plan", "design", "build", "review", "live"] as const;
export type PortalStage = typeof PORTAL_STAGES[number];
export const STAGE_LABELS: Record<PortalStage, string> = { plan: "Plan", design: "Design", build: "Build", review: "Review", live: "Live" };
export const STAGE_LINE_MAX = 160;
export type ProjectStage = { stage: PortalStage; line: string; updatedAt: string; updatedBy: string; author?: Author };

/** Something the owner needs from the client: an answer, a file, or either. The client answers on the share link,
 *  signed in with the collaborator PIN; their files land in Shared/Inbox. An item an agent adds is `suggested`: the
 *  client never sees it until the owner shows it. */
export const WAITING_KINDS = ["answer", "file", "either"] as const;
export type WaitingKind = typeof WAITING_KINDS[number];
export const WAITING_KIND_LABELS: Record<WaitingKind, string> = { answer: "An answer", file: "A file", either: "An answer or a file" };
export const WAITING_STATUSES = ["waiting", "answered", "done"] as const;
export type WaitingStatus = typeof WAITING_STATUSES[number];
export const WAITING_LABELS: Record<WaitingStatus, string> = { waiting: "Waiting", answered: "Answered", done: "Done" };
export const WAITING_ANSWER_MAX = 4_000;
/** The most files one item takes (each its own upload into Shared/Inbox). */
export const WAITING_FILES_MAX = 10;
/** An earlier answer, kept when the owner asked again. */
export type WaitingRound = { answer: string; files: string[]; answeredBy: string | null; answeredAt: string | null };
export type WaitingItem = {
  id: string; project: string; title: string; detail: string; kind: WaitingKind; status: WaitingStatus;
  answer: string; files: string[]; answeredBy: string | null; answeredAt: string | null;
  createdAt: string; by: string; author?: Author;
  /** This round of the question: new when it's made and each time the owner asks again. A share page's form carries
   *  the round it was drawn for, and an answer for another round is refused (the page was out of date). */
  roundId: string;
  /** Added by an agent: held back from the share page until the owner shows it. */
  suggested?: boolean;
  earlier?: WaitingRound[];
};

/** A request for the client's formal sign-off on one deliverable: a milestone, a site open for testing, an app build (its
 *  version and fingerprint recorded when asked), or a pinned link. Approve stamps a Decision; Needs changes opens a Task. */
export const SIGNOFF_TARGETS = ["milestone", "site", "build", "link"] as const;
export type SignoffTarget = typeof SIGNOFF_TARGETS[number];
export const SIGNOFF_TARGET_LABELS: Record<SignoffTarget, string> = { milestone: "Milestone", site: "Website", build: "App build", link: "Link" };
export const SIGNOFF_STATUSES = ["pending", "approved", "changes"] as const;
export type SignoffStatus = typeof SIGNOFF_STATUSES[number];
export const SIGNOFF_LABELS: Record<SignoffStatus, string> = { pending: "Waiting", approved: "Approved", changes: "Needs changes" };
export const SIGNOFF_NOTE_MAX = 2_000;
/** What's recorded as up for sign-off: as long as a pinned link's address can be (a link's whole address is kept). */
export const SIGNOFF_VERSION_MAX = 2_048;
/** An earlier answer to a sign-off the owner asked for again. */
export type SignoffRound = { status: "approved" | "changes"; responseNote: string; decidedBy: string; decidedAt: string; targetVersion: string | null };
export type Signoff = {
  id: string; project: string; title: string; note: string; targetType: SignoffTarget; targetId: string | null;
  /** What exactly was up for sign-off, recorded by the OS when it was asked for: a build's version, a site's files' time,
   *  a link's whole address, or the owner's own words for a milestone. */
  targetVersion: string | null;
  /** An Android build's SHA-256, recorded when it was asked for. */
  targetFingerprint: string | null;
  status: SignoffStatus; responseNote: string; decidedBy: string | null; decidedAt: string | null;
  /** The Decision an approval logged, and the Task a change request opened. */
  decisionId: string | null; taskId: string | null;
  createdAt: string; by: string; author?: Author; archivedAt: string | null;
  /** This round of the request: new when it's made and each time the owner asks again (see WaitingItem.roundId). */
  roundId: string;
  rounds?: SignoffRound[];
};
/** What the owner can ask a sign-off on, from what the project has now. */
export type SignoffTargets = {
  links: { id: string; title: string; url: string }[];
  builds: { id: string; platform: "android" | "ios"; label: string; shared: boolean }[];
  sites: { id: string; name: string }[];
};
export type ProjectPortal = { stage: ProjectStage | null; waiting: WaitingItem[]; signoffs: Signoff[] };
/** What the share page gets of the portal (nothing about who added an item or how). */
/** Before the visitor signs in with the collaborator PIN, the client's own words, files and typed name are left out
 *  (an answer is only "Answered"; a sign-off only its stamp). */
export type SharedWaiting = Pick<WaitingItem, "id" | "title" | "detail" | "kind" | "status" | "answer" | "files" | "answeredBy" | "answeredAt" | "roundId">;
export type SharedSignoff = Pick<Signoff, "id" | "title" | "note" | "targetType" | "targetId" | "targetVersion" | "targetFingerprint" | "status" | "responseNote" | "decidedBy" | "decidedAt" | "createdAt" | "roundId"> & {
  /** A pinned link's address, while that link is still pinned and the link shows links. */
  url?: string;
  /** What's up for sign-off changed (a build replaced or taken off the link, a site's files changed, a link removed) since
   *  it was asked: nobody can approve it until the owner asks again. */
  changed?: true;
};

export type ProjectCollab = {
  links: ProjectLink[]; tasks: ProjectTask[]; bridgeKeys: BridgeKeyInfo[]; share: ProjectShare | null; sharedFiles: SharedFile[];
  decisions: Decision[]; comments: ProjectComment[]; activity: ActivityEvent[];
  /** The address share links and connect codes start with: the web address for sharing this project uses (its own pick,
   *  else the first), or null for this OS's own. */
  shareBase: string | null;
  /** Every web address for sharing this OS has (Settings → Web addresses for sharing), to pick from. */
  shareAddresses: ShareChoice[];
  /** Set when this OS has web addresses for sharing but none passed its last check: the sentence to show instead of a
   *  link, a connect code or setup lines (none is made). */
  shareBlocked: string | null;
  folderChoices: FolderChoice[];
  /** Published previews: every live one, and the ones that ended in the last 30 days. */
  previews: ProjectPreview[];
  /** Whether this OS can publish previews (its preview host is set up). */
  previewConfigured: boolean;
  /** The project's repo, or null when the owner hasn't named one. */
  repo: ProjectRepo | null;
  /** The exact folder this project is (root + folder). The Share window sends it back with a GitHub action, so an id
   *  another folder took meanwhile never receives it (server/projects.ts boundProject). */
  folder: string;
  /** Every GitHub invite the OS sent for this project, newest first. */
  repoGrants: RepoGrantInfo[];
  /** The project's pings, newest first (the last PINGS_MAX), and who a ping can go to. */
  pings: ProjectPing[];
  recipients: PingRecipient[];
  /** This project's own notification choice on this OS ("default": it follows Settings → Notifications). */
  notifyMode: ProjectNotifyMode | "default";
  /** The project's own lasting name on this OS (PROJECT_REF), which no other folder ever takes. Sent back with a ping or an
   *  alerts choice, so a change meant for this project never lands on one that took its id meanwhile (409). */
  ref: string;
  /** The client portal: where the project stands, what's waiting on the client, and sign-offs. */
  portal: ProjectPortal;
  /** What a sign-off can be asked on right now. */
  signoffTargets: SignoffTargets;
  /** The quotes and invoices attached to the Billing card (their details come from Finance: /billing). */
  billing: BillingRef[];
  /** The agents on this OS a task can be given to (none while Crew is off or no agent can be reached). */
  giveTo: GiveAgent[];
};
export type SharedCheck = Pick<CheckRun, "id" | "title" | "build" | "status" | "updatedAt"> & {
  counts: ReturnType<typeof summarizeCheckRun>;
  /** Who first sent the checklist and who last revised it (absent on a checklist from before this was recorded). */
  author?: Author; changed?: Author; createdBy?: string; priorSource?: ProjectSource;
};
export type SharedCheckDetail = SharedCheck & Pick<CheckRun, "summary" | "notes"> & {
  items: Pick<CheckItem, "id" | "group" | "title" | "state" | "note" | "mustPass" | "optional">[];
};
export type SharedNote = { text: string; updatedBy: string; updatedAt: string; cut: boolean };
export type SharedProject = {
  project: { name: string; status: "active" | "paused" | "done"; brief: string };
  /** The repo address: only while the share shows links. */
  repo?: string;
  links?: Pick<ProjectLink, "id" | "title" | "url" | "kind" | "note" | "createdBy" | "author">[];
  /** On the share page `assignee` is a label, and `free` says whether the person signed in there may change the task's
   *  status (no holder, or them), worked out on the stored holder. */
  tasks?: (Pick<ProjectTask, "id" | "title" | "note" | "status" | "assignee" | "priority" | "createdBy" | "author" | "updatedBy" | "changed"> & { free?: boolean })[];
  checks?: SharedCheckDetail[];
  sharedFiles?: (SharedFile & { href: string })[];
  decisions?: Pick<Decision, "id" | "title" | "rationale" | "decidedBy" | "createdAt" | "author">[];
  comments?: (Pick<ProjectComment, "id" | "body" | "by" | "via" | "targetType" | "targetId" | "itemId" | "createdAt" | "author"> & {
    /** A pinned review note: only for a visitor signed in with the collaborator PIN (never on a locked page). `title`:
     *  what it's on, in words. */
    pin?: CommentPin & { title: string };
  })[];
  note?: SharedNote | null;
  /** Quotes and invoices: only while the link shows them and the visitor is signed in with the collaborator PIN. */
  billing?: SharedBillingDoc[];
  /** The newest Security Check, on the same terms as billing. In someone's AI: null while none has been run. */
  security?: SharedSecurity | null;
  /** The client portal, each part only while the link shows it. */
  stage?: Pick<ProjectStage, "stage" | "line"> | null;
  waiting?: SharedWaiting[];
  signoffs?: SharedSignoff[];
};

// ── Click-to-pin review, voice notes, billing and the showcase (Share Portal Phase 2, 2026-12-11) ──
/** What a pinned note is on: a site in the project's Web/ (by its folder) or a pinned link the owner set to preview. */
export const PIN_TARGETS = ["site", "url"] as const;
export type PinTarget = typeof PIN_TARGETS[number];
export const PIN_VIEWPORTS = ["phone", "tablet", "desktop"] as const;
export type PinViewport = typeof PIN_VIEWPORTS[number];
export const PIN_VIEWPORT_LABELS: Record<PinViewport, string> = { phone: "Phone", tablet: "Tablet", desktop: "Desktop" };
/** Where a voice note's words stand: being written out by the home Whisper service, written, or not available (no
 *  service, busy, offline, or it couldn't hear it: the recording itself is always kept and plays). */
export type TranscriptStatus = "pending" | "done" | "unavailable" | "failed";
export type CommentPin = {
  targetType: PinTarget; targetId: string; viewport: PinViewport;
  /** Where on the visible frame, 0 to 100 (percent of its width and height), two decimals; both null for a note left
   *  with no spot ("Leave a note" on a phone). */
  x: number | null; y: number | null;
  /** The voice note's file in this OS's private voice store (never the project's folders), named by the note's own id
   *  with what it really is as its ending ("<note id>.weba"): the note owns exactly that file (R-B, review round 2). */
  audioFile?: string;
  /** The voice note's length in whole seconds (ffprobe's reading, else the recorder's). */
  seconds?: number;
  transcript?: string; transcriptStatus?: TranscriptStatus;
  /** The task this pin opened ("Also add to Tasks"). */
  taskId?: string;
  /** A stored pin that didn't hold up when read (no target, a spot off the frame): still a pinned note, private as ever
   *  (owner and crew see it with "Spot unknown"; every other reader leaves it out), never an ordinary comment. Its
   *  target is cleared, so it's on no page (review round 2, T4). */
  damaged?: true;
};
/** A stored pin that holds up: a known target and size, and either a spot inside the frame or none at all. Anything else
 *  is read as an ordinary comment (review round 1). */
export function pinOk(pin: unknown): pin is CommentPin {
  const v = pin as Partial<CommentPin> | null;
  if (!v || typeof v !== "object") return false;
  // (one marked damaged holds up as that: on no page, no spot; review round 2)
  if (v.damaged === true) return (PIN_VIEWPORTS as readonly unknown[]).includes(v.viewport) && v.targetId === "" && v.x === null && v.y === null;
  if (!(PIN_TARGETS as readonly unknown[]).includes(v.targetType) || typeof v.targetId !== "string" || !v.targetId || v.targetId.length > 200) return false;
  if (!(PIN_VIEWPORTS as readonly unknown[]).includes(v.viewport)) return false;
  const spot = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100;
  return (v.x === null && v.y === null) || (spot(v.x) && spot(v.y));
}
/** What a stored pin that doesn't hold up is read as: still a pinned note, on no page (review round 2, T4). */
export function damagedPin(raw: unknown): CommentPin {
  const v = (raw && typeof raw === "object" ? raw : {}) as Partial<CommentPin>;
  return {
    targetType: (PIN_TARGETS as readonly unknown[]).includes(v.targetType) ? v.targetType! : "site", targetId: "",
    viewport: (PIN_VIEWPORTS as readonly unknown[]).includes(v.viewport) ? v.viewport! : "desktop", x: null, y: null, damaged: true,
    ...(typeof v.audioFile === "string" && { audioFile: v.audioFile }),
    ...(typeof v.seconds === "number" && Number.isFinite(v.seconds) && { seconds: v.seconds }),
    ...(typeof v.transcript === "string" && { transcript: v.transcript }),
    ...(typeof v.taskId === "string" && { taskId: v.taskId }),
  };
}
const ROW = ["top", "middle", "bottom"], COL = ["left", "middle", "right"];
/** Where a pin sits in plain words, from a 3×3 grid: "Desktop · top left", "Phone · middle", "Tablet · bottom right", or
 *  "Phone · no spot". What a person reads (chips, composer, tasks, activity, pings); the numbers stay in the data. */
export function pinSpot(pin: Pick<CommentPin, "viewport" | "x" | "y" | "damaged">) {
  if (pin.damaged) return `${PIN_VIEWPORT_LABELS[pin.viewport]} · spot unknown`;
  if (pin.x === null || pin.y === null) return `${PIN_VIEWPORT_LABELS[pin.viewport]} · no spot`;
  const third = (n: number) => (n < 100 / 3 ? 0 : n < 200 / 3 ? 1 : 2);
  const r = ROW[third(pin.y)], c = COL[third(pin.x)];
  return `${PIN_VIEWPORT_LABELS[pin.viewport]} · ${r === "middle" && c === "middle" ? "middle" : `${r} ${c}`}`;
}
/** "Phone · 42%, 18%": where a pin sits in numbers, for the handoff and agent reads. */
export const pinPlace = (pin: Pick<CommentPin, "viewport" | "x" | "y" | "damaged">) =>
  pin.damaged ? `${PIN_VIEWPORT_LABELS[pin.viewport]} · spot unknown` : pin.x === null || pin.y === null ? `${PIN_VIEWPORT_LABELS[pin.viewport]} · no spot` : `${PIN_VIEWPORT_LABELS[pin.viewport]} · ${Math.round(pin.x)}%, ${Math.round(pin.y)}%`;
/** "Pinned on Harbor menu", or "Note on Harbor menu" for a note left with no spot (review round 2, T14). */
export const pinOnWords = (pin: Pick<CommentPin, "x" | "y">, title: string) => `${pin.x === null || pin.y === null ? "Note" : "Pinned"} on ${title}`;
/** "0:07": a voice note's length. */
export const clockLength = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds) % 60).padStart(2, "0")}`;
/** A voice note's longest recording and largest file. */
export const VOICE_SECONDS = 90;
export const VOICE_MAX = 10 * 1024 * 1024;
export const PIN_BODY_MAX = 2_000;
/** A pinned note as the review overlays get it (the OS's Site Preview, and the share page's for a signed-in visitor).
 *  `n`: its number among the target's pins, oldest first. */
export type PinNote = {
  id: string; n: number; viewport: PinViewport; x: number | null; y: number | null; body: string; by: string; client: boolean; via: CommentVia; at: string;
  audio: boolean; seconds: number | null; spot: string; transcript: string; transcriptStatus: TranscriptStatus | null; taskId: string | null;
};
/** Words a voice note shows instead of an error, by where its transcript stands. */
export const TRANSCRIPT_WORDS: Record<TranscriptStatus, string> = {
  pending: "Writing out the words…", done: "", unavailable: "Voice note saved.", failed: "Voice note saved.",
};

/** A quote or an invoice from Finance put on a project's Billing card. Only these statuses ever reach a share link:
 *  never a draft or a void one. */
export type BillingKind = "invoice" | "quote";
export type BillingRef = { kind: BillingKind; id: string };
export const BILLING_SHOWN = ["sent", "open", "unpaid", "overdue", "paid", "accepted", "declined", "invoiced"] as const;
export const BILLING_STATUS_LABELS: Record<string, string> = {
  sent: "Sent", open: "Open", unpaid: "Open", overdue: "Overdue", paid: "Paid", accepted: "Accepted", declined: "Declined", invoiced: "Invoiced",
  draft: "Draft", void: "Void",
};
export const BILLING_MAX = 12;
/** One document as the share page shows it: client-facing fields only, never the ledger's own notes. */
export type SharedBillingDoc = {
  kind: BillingKind; ref: string; number: string; status: string; issued: string | null;
  /** An invoice's due day, a quote's valid-until day. */
  until: string | null;
  items: { desc: string; qty: number; rate: number; total: number }[];
  subtotal: number; taxRate: number; tax: number; total: number;
  /** Square's card payment page, when the invoice carries one (https only). */
  payUrl: string | null;
  /** Venmo and Zelle, as the owner's own Document Studio page prints them: their links, and whether the page's own QR
   *  art can be shown. */
  pay: { venmo: string; zelle: string } | null;
};
/** What the owner's Billing card shows: what's attached, each with its number and where it stands. */
export type BillingInfo = {
  /** Finance is locked on this browser: nothing but the count can be shown until it's unlocked. */
  locked: boolean;
  attached: (BillingRef & { number: string; client: string; status: string; total: number; shown: boolean })[];
  /** Attached, but no longer in Finance. */
  missing: number;
  choices: (BillingRef & { number: string; client: string; status: string; total: number })[];
};

// ── AI Handoff ────────────────────────────────────────────
export type ProjectItem<T> = T & { source: ProjectSource };
export type HandoffCheck = ProjectItem<SharedCheck> & {
  creator: ProjectSource;
  lastEditor: ProjectSource;
  failed: { group: string; title: string; note: string }[];
  mustPassLeft: { group: string; title: string }[];
};
export type ProjectHandoff = {
  policy: string;
  project: ProjectItem<{ name: string; status: "active" | "paused" | "done"; brief: string }>;
  /** The project's repo address, when the owner named one. */
  repo: string | null;
  /** null: no note yet, or not shared with this reader. */
  leftOff: ProjectItem<SharedNote> | null;
  tasks: (ProjectItem<Pick<ProjectTask, "id" | "title" | "status" | "assignee" | "priority" | "note" | "updatedAt">> & { creator: ProjectSource; lastEditor: ProjectSource; noteSource: ProjectSource })[];
  checks: HandoffCheck[];
  links: ProjectItem<Pick<ProjectLink, "id" | "title" | "url" | "kind" | "note"> & { by: string }>[];
  decisions: ProjectItem<Pick<Decision, "id" | "title" | "rationale" | "decidedBy" | "createdAt"> & { by: string }>[];
  comments: ProjectItem<Pick<ProjectComment, "id" | "body" | "by" | "targetType" | "createdAt"> & { from: string;
    /** A pinned review note: what it's on and where ("Home page · Phone · 42%, 18%"), and its voice note's words. */
    pin?: string; transcript?: ProjectItem<{ text: string }> }>[];
  activity: ProjectItem<Pick<ActivityEvent, "at" | "by" | "text">>[];
  sharedFiles: ProjectItem<Pick<SharedFile, "path" | "size">>[];
  /** The project shelf (the owner's and the crew's handoff only, never a project key's): the newest files with a link
   *  that opens each one formatted (behind the OS's sign-in), the latest Posted entries, and the Skills list. */
  /** The client portal (the owner's and the crew's handoff only): where it stands, what's still waiting on the client,
   *  and the sign-offs. */
  portal?: {
    stage: ProjectItem<Pick<ProjectStage, "stage" | "line" | "updatedAt">> | null;
    waiting: ProjectItem<Pick<WaitingItem, "id" | "title" | "kind" | "status" | "answer" | "files" | "answeredBy" | "suggested"> & { answerSource: ProjectSource | null; fileSources: ProjectItem<{ name: string; path: string }>[] }>[];
    signoffs: ProjectItem<Pick<Signoff, "id" | "title" | "targetType" | "targetVersion" | "status" | "responseNote" | "decidedBy" | "decidedAt"> & { responseSource: ProjectSource | null }>[];
  };
  shelf?: {
    latest: LatestFile[];
    posted: ProjectItem<Pick<PostedEntry, "date" | "what" | "where" | "url" | "by" | "files">>[];
    skills: ProjectItem<{ name: string; where: string; when: string }>[];
    postedFile: string;
    /** The repo's "How to make a change" (its CONTRIBUTING.md), when a checkout of it has one: read it before changing anything. */
    contributing: { where: string; link: string } | null;
    /** The latest app build of each platform (Shelf → Builds), when any is logged. */
    builds?: ProjectItem<{ platform: "android" | "ios"; label: string; date: string; file: string | null; testflight: string | null; shared: boolean; onLink: boolean; fileChanged: boolean }>[];
  };
  generatedAt: string;
};
