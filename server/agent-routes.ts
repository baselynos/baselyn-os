import { agentCheck } from "./project-source.ts";
// The agent API's front page and its newer routes: one catalog of what an agent can do, read by the API itself
// (GET /os/api/agent/actions), the `bwos` CLI and the `bwos-mcp` server (scripts/), so all three always agree.
// Rule: agents build, never destroy. They add and edit: sites in the Web directory, Instagram
// posts (create, upload, caption, panels, export), Library files and folders. They never delete, overwrite, publish,
// pay, change settings or touch secrets; those stay the owner's (Approvals for anything risky). Every write is logged
// under the agent's name. Instagram growth details and the profile (ig.details, ig.profile) are the crew's to fill in;
// the grid order and pins are the owner's.
import type { IncomingMessage, ServerResponse } from "node:http";
import * as C from "./content.ts";
import * as capabilities from "./capabilities.ts";
import * as agentDocs from "./agent-docs.ts";
import * as agentHealth from "./agent-health.ts";
import * as checks from "./checks.ts";
import * as memory from "./memory.ts";
import * as aiAccess from "./ai-access.ts";
import * as collab from "./project-collab.ts";
import * as shelf from "./project-shelf.ts";
import * as projectBuilds from "./project-builds.ts";
import * as ig from "./instagram.ts";
import * as library from "./library.ts";
import * as services from "./services.ts";
import * as features from "./features.ts";
import { config } from "./config.ts";
import * as office from "./office.ts";
import * as studio from "./studio.ts";
import * as imageTools from "./image-tools-agent.ts";
import * as tts from "./tts.ts";
import { PDF_EDIT_MAX } from "../src/lib/office.ts";
import { ContentError } from "./content-files.ts";
import { named, OWNER, PRODUCT, STOCK } from "./instance.ts";
import { ACTIONS as FAMILY_ACTIONS, COPY_ACTIONS as FAMILY_COPY_ACTIONS, envAgent as familyEnvAgent, kitchenAllowed as familyKitchenAllowed, noteAllowed as familyNoteAllowed } from "./family.ts";
import { ACTIONS as ASK_ACTIONS } from "./asks.ts";
import { ACTIONS as ARTIFACT_ACTIONS } from "./artifacts.ts";
import { ACTIONS as CHANNEL_ACTIONS } from "./channels.ts";
import { ACTIONS as SECRET_ACTIONS } from "./secret-asks.ts";
import { SERVER_ADDONS } from "../addons/server.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = {
  on: (method: string, pattern: string, h: Handler) => void;
  json: (res: ServerResponse, code: number, body: unknown) => void;
  body: (req: IncomingMessage, max?: number) => Promise<any>;
  agentOf: (req: IncomingMessage) => string | null;
  grantOf?: (req: IncomingMessage) => aiAccess.AiGrant | null;
  recheckGrant?: (req: IncomingMessage) => aiAccess.AiGrant;
};

export type Param = { type: "string" | "number" | "boolean" | "array" | "object"; desc: string; required?: boolean; in?: "path" | "query" | "body"; literal?: boolean }; // literal: the CLI never reads "@file" for it
export type Action = {
  name: string; // "ig.upload" -> CLI `bwos ig upload`, MCP tool `bwos_ig_upload`
  method: "GET" | "POST" | "PATCH" | "PUT";
  path: string; // :params come from `params` with in: "path", in order
  summary: string;
  params?: Record<string, Param>;
  upload?: string; // the request body is this local file (CLI: last positional; MCP: the `file` argument)
  uploadOr?: string; // the same, but only if one is given: otherwise the action works on what `path` names
};

const P = (type: Param["type"], desc: string, more: Partial<Param> = {}): Param => ({ type, desc, ...more });
const ID = P("string", named("the post's code (IG-01 for Bruce Works, NWS-01… for another account) or id"), { required: true, in: "path" });
// Instagram accounts: the configured brands (content.roots with platform "instagram") and one per project folder
const BRAND = (what: string, where: "query" | "body" = "query") => P("string", STOCK
  ? `${what}: the brand id (bruceworks, nws, or any project's id from projects.list for that project's own account). Default: the OS's own (the first brand)`
  : `${what}: the brand id (from ig.list, or any project's id from projects.list for that project's own account). Default: the OS's own (the first brand)`, where === "query" ? { in: "query" } : {});
const LIBRARY_INBOX_EXAMPLE = STOCK ? "Mira" : config.hermes.profiles[0]?.name ?? OWNER;
const PROFILE_EXAMPLES = STOCK ? "default, apollo, jade" : (config.hermes.profiles.slice(0, 3).map((p) => p.id).join(", ") || "default");
const PROJECT_PATH = P("string", "project id or name from projects.list", { required: true, in: "path" });
const TASK_PATH = P("string", "task id from projects.tasks.list", { required: true, in: "path" });
const SHARED_TITLE = P("string", "the title shown on the project", { required: true });
const SHARED_NOTE = P("string", "a note for the project team", { literal: true });
// Who added it: the OS knows the person and the agent from the key; the model and reasoning level are
// what the agent says about itself, shown to the owner as reported.
const SAY = " Say which model and reasoning level you are (model, effort).";
const AUTHOR_PARAMS: Record<string, Param> = {
  model: P("string", "the model you are, as you know it (e.g. \"Opus 5.5\", \"gpt-6.2-sol\"); one line, up to 60 characters; shown as reported"),
  effort: P("string", "your reasoning level (e.g. \"high\", \"xhigh\"); shown as reported"),
};
// Pings: changes stay quiet; `notify` on one, or projects.ping, tells people on purpose
const NOTIFY_PARAMS: Record<string, Param> = {
  notify: P("string", `leave it out for routine work (it stays quiet). "owner" pings ${OWNER} about this change, "all" pings everyone on the project, or a person's name; "quiet" never notifies`),
};
const PAGE = P("string", "the page, database or row id (12 letters and digits, from pages.list or pages.get)", { required: true, in: "path" });

// Image Tools (imagetools.*): which image, and where the new file goes
const IMAGE_IN: Record<string, Param> = { path: P("string", "the image's Library path (from library.list); leave it out when you give a local file") };
const IMAGE_FILE = "an image on this computer, instead of path (60 MB at most)";
const IMAGE_OUT: Record<string, Param> = {
  name: P("string", "what to call the new file (default: the original's name and what was done)"),
  folder: P("string", "Library folder to save into (default Inbox/<you>, or the image's own project)"),
  project: P("string", "instead of a folder: the project it's for (id or name from projects.list); goes in its Assets/Images"),
};

// What goes on an invoice or a quote
const DOC_PARAMS = (kind: "invoice" | "quote", isNew = true): Record<string, Param> => ({
  client: P("string", "who it's for", { required: isNew }), clientDetail: P("string", "the line under the name: company, job"),
  items: P("array", "the lines: [{\"desc\":\"Flyer edits\",\"qty\":1,\"rate\":75}]", { required: isNew }),
  date: P("string", "issued, YYYY-MM-DD (default today)"), taxRate: P("number", "percent (default none)"),
  qr: P("boolean", named("the Venmo and Zelle QR codes (default on; false only if Bruce says no)")),
  ...(kind === "invoice"
    ? { due: P("string", "due date, YYYY-MM-DD; don't invent one"), terms: P("string", "payment terms printed on it"), notes: P("string", "notes printed on it") }
    : { valid: P("string", "valid until, YYYY-MM-DD; don't invent one"), scope: P("string", "what's included, printed on it") }),
  log: P("string", "for the ledger, not printed: job, who approved it, where"),
});

export const RULES = [
  "Build, never destroy: add and edit, never delete, overwrite, publish, pay, change settings or touch secrets.",
  "Uploads never replace a file: a name that's taken gets (2), (3)…",
  `Anything risky waits for ${OWNER}'s OK (Approvals; asks.add when your run can't wait for one). Agents can't approve or answer, including their own requests.`,
  "Need a key or password from the owner? Call `secrets.ask`. Never ask them to paste it in chat, and never tell them to use `/secret` for a key one of the OS's own services needs.",
  "For an OS service select its os: destination. Otherwise leave the destination out for the connected password manager or your own Hermes vault if there is no manager. If the owner asks you to close a secret card, find your matching waiting request with `secrets.list` and call `secrets.close` with its id. Clarify ambiguous requests and confirm the returned state.",
  "Every write is logged under your agent name.",
  STOCK ? "Field Manual voice in anything Bruce reads: plain jobsite English, no hype, no emoji." : `Plain voice in anything ${OWNER} reads: clear, plain English, no hype, no emoji.`,
];

export const CATALOG: Action[] = [
  { name: "whoami", method: "GET", path: "/os/api/agent/whoami", summary: "Which agent this key is, and the rules." },
  { name: "capabilities", method: "GET", path: "/os/api/agent/capabilities", summary: "Live map of everything already built into this OS (active, switched-off and absent areas, their tools, and how to connect or extend via MCP, Projects, add-ons or skins). Call this before designing or building a new tool, dashboard, portal or feature so you do not rebuild what the OS already has." },
  { name: "health", method: "GET", path: "/os/api/agent/health", summary: "Live, read-only status of this OS: running commit and branch, uptime, areas on/off, the public share address and whether allowedHosts lets it in, connected projects (ok, offline, access ended), the phone line, failing schedules and background jobs, and updates. `issues` says what's wrong in plain words; `status` is \"degraded\" when something is broken. Never returns keys or secrets." },
  { name: "docs.list", method: "GET", path: "/os/api/agent/docs", summary: "The docs for this OS, matched to the version that's running: a live overview (what's on, the rules, how capabilities, health, Projects, the bridge, add-ons and skins fit) plus the repo's agent, add-on, skin, bridge, install and update docs. Each has a slug for docs.get." },
  { name: "docs.get", method: "GET", path: "/os/api/agent/docs/:slug", summary: "One doc from docs.list, by slug (\"overview\" is written live). Content is capped at 48,000 characters; `truncated` says when it was cut.", params: {
    slug: P("string", "the doc's slug from docs.list, e.g. overview, agent-api, addons, skins, bridge-only-caddy", { required: true, in: "path" }),
  } },
  // Web directory (server/services.ts)
  { name: "sites.list", method: "GET", path: "/os/api/agent/sites", summary: "Every site in the Web directory, grouped by machine." },
  { name: "sites.add", method: "POST", path: "/os/api/agent/sites", summary: "Add a site to the Web directory (shows in the Web view right away, no deploy).", params: {
    group: P("string", "group id from sites.list (one per machine)"),
    name: P("string", "what the card says", { required: true }), desc: P("string", "one line: what it is"),
    url: P("string", "home-network address (prefer its local DNS name, when it has one)"), public: P("string", "internet https:// address, if any"),
    alt: P("string", "direct IP:port fallback"), tags: P("array", "up to 4 short tags, e.g. [\"api\"]"), hint: P("string", "one line shown on the card"),
    newGroup: P("object", "instead of group: {id, name, host?, note?} for a machine that isn't listed yet"),
  } },
  { name: "sites.edit", method: "PATCH", path: "/os/api/agent/sites", summary: "Change fields of a site (the old values are kept in the log). To retire one, add the tag \"retired\".", params: {
    group: P("string", "group id", { required: true }), name: P("string", "the site's name", { required: true }),
    set: P("object", "fields to change: desc, url, public, alt, tags, hint", { required: true }),
  } },
  // Instagram (server/instagram.ts)
  { name: "ig.list", method: "GET", path: "/os/api/agent/ig", summary: "Instagram posts: code, title, format, status, folder, brand; and the brands this OS has.", params: {
    brand: BRAND("only this brand's posts"),
  } },
  { name: "ig.get", method: "GET", path: "/os/api/agent/ig/:id", summary: "One post with its files and exports.", params: { id: ID } },
  { name: "ig.create", method: "POST", path: "/os/api/agent/ig", summary: "Start a post (starts as an Idea; its folder is made under the brand's Instagram root).", params: {
    title: P("string", "post title", { required: true }), format: P("string", "carousel | image | reel"), caption: P("string", "caption (5 hashtags at most)"),
    aspect: P("string", "4:5 | 3:4 | 1:1 (reels are always 9:16)"), brand: BRAND("whose Instagram it's for", "body"),
  } },
  { name: "ig.upload", method: "POST", path: "/os/api/agent/ig/:id/upload", upload: "an image or video", summary: "Add an image or video to the post's 01-source/ (never overwrites).", params: {
    id: ID, name: P("string", "file name to save as (default: the local file's name)", { in: "query" }),
  } },
  { name: "ig.update", method: "PATCH", path: "/os/api/agent/ig/:id", summary: "Set title, caption, panels, cover, format or shape, move the status up to Ready, or record the posted link once it's live (that marks it Posted).", params: {
    id: ID, title: P("string", "title"), caption: P("string", "caption"), cover: P("number", "which panel is the cover (0-based)"),
    panels: P("array", "[{kind: \"video\"|\"image\", file: \"01-source/…\"}] in order; a reel is its video plus an image panel for the cover"),
    status: P("string", "idea | draft | review | ready"),
    postedUrl: P("string", "the instagram.com link once it's live (marks it Posted; a link already there stays)"),
    format: P("string", "carousel | image | reel (a reel is always 9:16; leaving reel makes it 4:5)"), aspect: P("string", "4:5 | 3:4 | 1:1 (carousels and images)"),
  } },
  { name: "ig.export", method: "POST", path: "/os/api/agent/ig/:id/export", summary: "Write 03-export/: numbered JPGs (reels: cover.jpg) plus caption.txt.", params: { id: ID } },
  { name: "ig.details", method: "PATCH", path: "/os/api/agent/ig/:id/details", summary: "Add growth details to a post, the things to fill in on Instagram when posting (call to action, links, first comment, alt text, location, collaborators, tags, topics, keywords, audio, story plan, best time, notes). Only the fields you send change; the value you replace goes in the log. You can't clear a field.", params: {
    id: ID, ...Object.fromEntries(ig.DETAIL_FIELDS.map((f) => [f.key, P(f.kind === "text" ? "string" : "array", f.hint)])),
  } },
  { name: "ig.grid", method: "GET", path: "/os/api/agent/ig/grid", summary: named("The profile as it will look: name, bio, links in bio, highlights, then every post in grid order (top-left first, pinned first) with its details. The order is Bruce's to set."), params: {
    brand: BRAND("whose grid"),
  } },
  { name: "ig.highlight", method: "POST", path: "/os/api/agent/ig/profile/upload", upload: "an image", summary: "Add a picture to the profile's _profile/ folder (never overwrites): a highlight cover or the profile picture. Then name it with ig.profile --highlightCovers (in highlight order) or --picture.", params: {
    name: P("string", "file name to save as (default: the local file's name)", { in: "query" }), brand: BRAND("whose profile"),
  } },
  { name: "ig.profile", method: "PATCH", path: "/os/api/agent/ig/profile", summary: "Fill in the Instagram profile: name, category, bio (150 characters), links in bio (5), highlight names, profile picture, notes. Only the fields you send change; you can't clear a field.", params: {
    ...Object.fromEntries(ig.PROFILE_FIELDS.map((f) => [f.key, P(f.kind === "text" ? "string" : "array", f.hint)])), brand: BRAND("whose profile", "body"),
  } },
  // Library (server/library.ts)
  { name: "library.list", method: "GET", path: "/os/api/agent/library", summary: "Files and folders in a Library folder, with each file's tags; or every file with a tag.", params: {
    path: P("string", `folder inside the Library, e.g. "Inbox/${LIBRARY_INBOX_EXAMPLE}" or "~harbor-bakery" (default: the top)`, { in: "query" }),
    tag: P("string", "only files with this tag (searched through the folder and everything inside it)", { in: "query" }),
  } },
  { name: "library.tags", method: "GET", path: "/os/api/agent/library/tags", summary: "Every tag in use in the Library and how many files have it (reuse these before inventing new ones)." },
  { name: "library.tag", method: "POST", path: "/os/api/agent/library/tags", summary: "Add tags to a Library file (only the owner takes tags off).", params: {
    path: P("string", "the file's Library path (from library.list or library.upload)", { required: true }),
    tags: P("array", "tags to add, e.g. [\"logo\", \"Harbor Bakery\"]", { required: true }),
  } },
  { name: "library.upload", method: "POST", path: "/os/api/agent/library/upload", upload: "any file", summary: "Put a file in a Library folder (made if missing; never overwrites).", params: {
    folder: P("string", "Library folder, e.g. \"Inbox/Claude\", or a project's Assets as \"~<project id>/Images\" (Images, Video, Audio, Motion, Voice)", { required: true, in: "query" }),
    name: P("string", "file name to save as (default: the local file's name)", { in: "query" }),
  } },
  { name: "library.mkdir", method: "POST", path: "/os/api/agent/library/folders", summary: "Make a folder in the Library.", params: {
    parent: P("string", "where (\"\" = the top)", { required: true }), name: P("string", "folder name", { required: true }),
  } },
  // Older agent routes, listed so the CLI and MCP reach them too
  { name: "content.list", method: "GET", path: "/os/api/agent/content", summary: "Video projects (OP-NN) and their statuses." },
  { name: "content.get", method: "GET", path: "/os/api/agent/content/:id", summary: "One video project: script, notes, needs, drafts.", params: { id: P("string", "project id", { required: true, in: "path" }) } },
  { name: "content.idea", method: "POST", path: "/os/api/agent/content/ideas", summary: "Save an idea or link to Content → Ideas.", params: {
    url: P("string", "link"), title: P("string", "title"), note: P("string", "why it matters; for a clip to film, lines that start with Say: / Do: / Phone: / Before you roll: / Length: / Goes in:"),
    tags: P("array", `tags; "film" puts it on the Film tab, where ${OWNER} records it on the phone`),
    pictures: P("array", "a clip to film: Library paths of the pictures that show how (where the phone goes, what it should see), 8 at most"),
    video: P("string", "a clip to film: the video it's for (its id or OP-NN); its takes then go in that video's folder instead of the Inbox"),
    roll: P("string", "a clip to film: which of that video's folders: a-roll, b-roll (when not given) or screen"),
  } },
  { name: "content.idea.update", method: "PATCH", path: "/os/api/agent/content/ideas/:id", summary: "Change an idea you saved: its words, tags, or a clip's pictures, video and roll; or ask for a clip again.", params: {
    id: P("string", "idea id", { required: true, in: "path" }), title: P("string", "title"), note: P("string", "the whole note, as it should read"), tags: P("array", "every tag it should have"),
    pictures: P("array", "every picture it should have, as Library paths"), video: P("string", "the video it's for (id or OP-NN; \"\" = none)"), roll: P("string", "a-roll, b-roll or screen"),
    again: P("string", "why it has to be filmed again, in one plain line: it goes back to To Film with this on top (\"\" = it doesn't)"),
  } },
  { name: "content.ideas", method: "GET", path: "/os/api/agent/content/ideas", summary: `Read what's saved in Content → Ideas (newest first, archived left out): each idea's whole note, tags, link, who saved it and when. Use it to find a saved link before working from it, e.g. when ${OWNER} says "remake this".`, params: {
    tag: P("string", "only ideas with this tag (several, comma-separated: every one of them), e.g. \"outlier,instagram\"", { in: "query" }),
    q: P("string", "words that must all appear in the title, note, link, tags or preview", { in: "query" }),
    by: P("string", STOCK ? `who saved it: an agent's name (apollo, jade…), or "bruce" for ${OWNER}'s own saves` : `who saved it: an agent's name, or "owner" for ${OWNER}'s own saves`, { in: "query" }),
    url: P("string", "one link, however it's spelled (an Instagram /p/ or /reel/ link finds the same post)", { in: "query" }),
    limit: P("number", "how many (default 50, at most 200); total says how many matched", { in: "query" }),
  } },
  { name: "content.draft", method: "POST", path: "/os/api/agent/content/:id/drafts", summary: named("Propose a full script draft (Bruce accepts or dismisses)."), params: {
    id: P("string", "project id", { required: true, in: "path" }), body: P("string", "the full script text", { required: true }), note: P("string", "what changed"),
  } },
  { name: "content.comment", method: "POST", path: "/os/api/agent/content/:id/comments", summary: "Pin a note to exact words in the script.", params: {
    id: P("string", "project id", { required: true, in: "path" }), quote: P("string", "exact words from the script", { required: true }), body: P("string", "the note", { required: true }),
    occurrence: P("number", "which match, when the words appear more than once"), libraryPaths: P("array", "Library files to attach"),
  } },
  { name: "content.need", method: "POST", path: "/os/api/agent/content/:id/needs", summary: "Add a need (b-roll, image, voice…) to a project.", params: {
    id: P("string", "project id", { required: true, in: "path" }), kind: P("string", "need kind", { required: true }), label: P("string", "what's needed", { required: true }), owner: P("string", "who"),
  } },
  { name: "content.asset", method: "POST", path: "/os/api/agent/content/:id/assets", summary: "Link a Library file to a project (never copied).", params: {
    id: P("string", "project id", { required: true, in: "path" }), path: P("string", "Library path", { required: true }),
  } },
  { name: "x.list", method: "GET", path: "/os/api/agent/content/x", summary: "The X draft queue." },
  { name: "x.suggest", method: "POST", path: "/os/api/agent/content/x", summary: named("Suggest an X post, reply or quote (Bruce approves and posts it himself)."), params: {
    kind: P("string", "post | reply | quote"), body: P("string", "≤280 characters", { required: true }), targetUrl: P("string", "the post you reply to or quote"),
    sourceUrl: P("string", "where the facts come from"), why: P("string", "one line"), day: P("string", "YYYY-MM-DD"),
  } },
  // Jot (server/jot.ts): what you file shows in the owner's Jot; with a project it also shows when the OS is scoped to it
  { name: "jot.list", method: "GET", path: "/os/api/agent/jot", summary: "What you've filed in Jot (newest first), with each one's project.", params: {
    project: P("string", "only this project's (its id or name), or \"none\" for the ones with no project", { in: "query" }),
    kind: P("string", "task | note | remind", { in: "query" }), done: P("boolean", "true: only ticked off; false: only open", { in: "query" }),
  } },
  { name: "jot.add", method: "POST", path: "/os/api/agent/jot", summary: `File a task, note or reminder for ${OWNER}. Give it a project and it shows in that project too.`, params: {
    kind: P("string", "task | note | remind"), text: P("string", "what", { required: true }), when: P("string", "for a reminder: \"tomorrow 5pm\", \"in 1 h\""),
    project: P("string", "the project it's for: its id or name from projects.list (e.g. \"Harbor Bakery\")"),
  } },
  { name: "jot.update", method: "PATCH", path: "/os/api/agent/jot/:id", summary: "Change a jot you filed: its words, its time, its project, or tick it off (never the owner's own).", params: {
    id: P("string", "the jot's id (from jot.list)", { required: true, in: "path" }), text: P("string", "new words"), when: P("string", "a reminder's new time"),
    project: P("string", "project id or name; \"none\" takes it out of its project"), done: P("boolean", "true ticks it off (to the archive), false brings it back"),
  } },
  { name: "jot.tag", method: "POST", path: "/os/api/agent/jot/tag", summary: "Put several of your jots in a project at once: by id, or every one whose words contain some text.", params: {
    project: P("string", "project id or name (\"none\" takes them out)", { required: true }), ids: P("array", "jot ids from jot.list"),
    contains: P("string", "instead of ids: every jot of yours whose words contain this (e.g. \"Harbor Bakery\")"),
  } },
  { name: "projects.chats", method: "GET", path: "/os/api/agent/projects/chats", summary: "Conversations filed in projects' Chats tabs: project, agent, session, title.", params: {
    project: P("string", "only this project's (its id or name)", { in: "query" }),
  } },
  { name: "projects.chat", method: "PUT", path: "/os/api/agent/projects/chats", summary: `File a conversation in a project's Chats tab, or move it to another project. Its next turn carries the project's brief. Taking one out of a project is ${OWNER}'s.`, params: {
    session: P("string", "the conversation's session id (from crew.sessions)", { required: true }), project: P("string", "project id or name from projects.list", { required: true }),
    profile: P("string", `whose conversation: a profile id like ${PROFILE_EXAMPLES} (default: yours)`),
  } },
  { name: "crew.sessions", method: "GET", path: "/os/api/agent/crew/sessions", summary: "An agent's recent conversations (default: yours): id, title, where it came from, last active, and the project it's filed in.", params: {
    profile: P("string", `whose: a profile id like ${PROFILE_EXAMPLES} (default: yours)`, { in: "query" }),
  } },
  { name: "projects.list", method: "GET", path: "/os/api/agent/projects", summary: "Projects (ventures and clients): ids and names to tag things with, and their folders." },
  { name: "projects.links.list", method: "GET", path: "/os/api/agent/projects/:project/links", summary: "List a project’s pinned links with the source of each link.", params: { project: PROJECT_PATH } },
  { name: "projects.links.add", method: "POST", path: "/os/api/agent/projects/:project/links", summary: "Pin a link or artifact to a project. Pin one for everything you build, publish or push for it: a page, preview, design, document, or a commit, branch or pull request on its repo." + SAY, params: {
    project: PROJECT_PATH, title: SHARED_TITLE, url: P("string", "http or https address", { required: true, literal: true }),
    kind: P("string", "artifact, preview, design, doc, repo or link"), note: SHARED_NOTE, ...AUTHOR_PARAMS, ...NOTIFY_PARAMS,
  } },
  { name: "projects.tasks.list", method: "GET", path: "/os/api/agent/projects/:project/tasks", summary: "List a project’s shared tasks with creator, note author, last editor and assignee.", params: { project: PROJECT_PATH } },
  { name: "projects.tasks.add", method: "POST", path: "/os/api/agent/projects/:project/tasks", summary: "Add an open shared task to a project." + SAY, params: {
    project: PROJECT_PATH, title: SHARED_TITLE, note: SHARED_NOTE, priority: P("string", "normal or high"), ...AUTHOR_PARAMS, ...NOTIFY_PARAMS,
  } },
  { name: "projects.tasks.update", method: "PATCH", path: "/os/api/agent/projects/:project/tasks/:id", summary: "Claim or reopen a shared task, mark it done or save a note." + SAY, params: {
    project: PROJECT_PATH, id: TASK_PATH, status: P("string", "open, claimed or done"), note: SHARED_NOTE, ...AUTHOR_PARAMS, ...NOTIFY_PARAMS,
  } },
  { name: "projects.handoff", method: "GET", path: "/os/api/agent/projects/:project/handoff", summary: "One AI handoff for a project: brief, its repo address, where we left off, open tasks, open build checks (failures first), pinned links, recent decisions and activity, shared files, and its shelf: the newest files with links that open them formatted, the last Posted entries and its Skills. Source details in the JSON and quoted data in the Markdown.", params: { project: PROJECT_PATH } },
  { name: "projects.decisions.list", method: "GET", path: "/os/api/agent/projects/:project/decisions", summary: "List a project’s settled decisions with their sources.", params: { project: PROJECT_PATH } },
  { name: "projects.decisions.add", method: "POST", path: "/os/api/agent/projects/:project/decisions", summary: "Log a decision that was settled for a project (short title, and why)." + SAY, params: {
    project: PROJECT_PATH, title: P("string", "the decision, in a line", { required: true }), rationale: P("string", "why it was decided (optional)"), ...AUTHOR_PARAMS, ...NOTIFY_PARAMS,
  } },
  { name: "projects.comments.list", method: "GET", path: "/os/api/agent/projects/:project/comments", summary: "List a project’s comments and tester notes with their sources.", params: { project: PROJECT_PATH } },
  { name: "projects.comments.add", method: "POST", path: "/os/api/agent/projects/:project/comments", summary: "Post a short comment on a project, or on one of its links, tasks or build checklists." + SAY, params: {
    project: PROJECT_PATH, body: P("string", "the comment", { required: true }),
    targetType: P("string", "project (default), link, task or check"), targetId: P("string", "the link, task or checklist id when it's about one"),
    itemId: P("string", "for a build checklist: one check's id (optional)"), ...AUTHOR_PARAMS, ...NOTIFY_PARAMS,
  } },
  { name: "projects.pings", method: "GET", path: "/os/api/agent/projects/:project/pings", summary: "A project’s pings (newest first) and who can be pinged: the owner and the people with project keys.", params: { project: PROJECT_PATH } },
  { name: "projects.ping", method: "POST", path: "/os/api/agent/projects/:project/pings", summary: `Ping people on a project when something is ready to look at ("finished X, take a look") or something big landed. Routine edits stay quiet, so ping on purpose, not for every step. Default: ${OWNER} only.` + SAY, params: {
    project: PROJECT_PATH, message: P("string", "what to look at, in one line (up to 300 characters)", { required: true }),
    to: P("string", `who: "owner" (default), "all" (everyone on the project), or a person's name from projects.pings`),
    url: P("string", "a link to look at (http or https)", { literal: true }), targetType: P("string", "link, task or check, when it's about one"),
    targetId: P("string", "that link, task or checklist's id"), ...AUTHOR_PARAMS,
  } },
  { name: "projects.activity", method: "GET", path: "/os/api/agent/projects/:project/activity", summary: "A project’s recent activity, newest first (the last 200 events).", params: { project: PROJECT_PATH } },
  // The project shelf (server/project-shelf.ts): newest files first, what went out, what was made, its skills
  { name: "projects.files.latest", method: "GET", path: "/os/api/agent/projects/:project/files/latest", summary: `A project’s newest files (Assets, Docs, Web, Files, Shared), newest first, copies of one file counted under the newest. Each has a source and a link that opens it formatted in the OS (behind ${OWNER}’s sign-in): hand ${OWNER} that link, not a raw .md path.`, params: {
    project: PROJECT_PATH, n: P("number", "how many (default 5, at most 50)", { in: "query" }),
  } },
  { name: "projects.posted.list", method: "GET", path: "/os/api/agent/projects/:project/posted", summary: "What went out for a project (Instagram, YouTube, a website, the App Store, emailed to the client…), newest first, and where its Posted.md is.", params: { project: PROJECT_PATH } },
  { name: "projects.posted.add", method: "POST", path: "/os/api/agent/projects/:project/posted", summary: "Log something that went out for a project: every publish, post, upload or send. Add-only; the OS writes it into the project’s Posted.md too." + SAY, params: {
    project: PROJECT_PATH, what: P("string", "what went out, in a line (e.g. \"Launch teaser reel\")", { required: true }),
    where: P("string", "instagram, youtube, website, app-store, client-email or other", { required: true }),
    url: P("string", "its link (http or https), when it has one", { literal: true }), date: P("string", "the day it went out, YYYY-MM-DD (default today)"),
    files: P("array", "the project files it was made from: paths inside the project, like Assets/Video/teaser.mp4"), note: P("string", "one line more (optional)"),
    ...AUTHOR_PARAMS,
  } },
  { name: "projects.made.list", method: "GET", path: "/os/api/agent/projects/:project/made", summary: "What’s been made for a project (its Assets/): newest first, with type, date, size, who made it when the Library knows, and any note. Check it before making a new asset.", params: { project: PROJECT_PATH } },
  { name: "projects.made.note", method: "POST", path: "/os/api/agent/projects/:project/made/note", summary: "Put a short note on something made for a project (\"used in the launch reel\"), or tie it to a Posted entry. Replaces that file’s note." + SAY, params: {
    project: PROJECT_PATH, path: P("string", "the file, inside the project (Assets/Images/flyer.png)", { required: true }),
    note: P("string", "the note, in a line"), posted: P("string", "a Posted entry’s id from projects.posted.list"), ...AUTHOR_PARAMS,
  } },
  { name: "projects.skills.list", method: "GET", path: "/os/api/agent/projects/:project/skills", summary: "The skills a project uses (where each lives and when to use it), and the skills a checkout of its repo carries (read-only).", params: { project: PROJECT_PATH } },
  { name: "projects.skills.add", method: "POST", path: "/os/api/agent/projects/:project/skills", summary: "Add a skill to a project’s list: its name, where it lives (a skill name or a repo path) and one line on when to use it." + SAY, params: {
    project: PROJECT_PATH, name: P("string", "the skill’s name", { required: true }), where: P("string", "where it lives: a skill name or a repo path", { required: true }),
    when: P("string", "when to use it, in a line", { required: true }), ...AUTHOR_PARAMS,
  } },
  { name: "projects.builds.list", method: "GET", path: "/os/api/agent/projects/:project/builds", summary: "A project’s app builds, newest first: the Android .apk files in its Builds/ folder (each with its size and SHA-256 fingerprint, logged or just found there) and the iPhone builds’ TestFlight links, with their version, notes, day and whether the owner shares each on the share link.", params: { project: PROJECT_PATH } },
  { name: "projects.builds.add", method: "POST", path: "/os/api/agent/projects/:project/builds", summary: `Log an app build for a project: an Android .apk already in its Builds/ folder (its fingerprint is taken now), or an iPhone build’s TestFlight link (https://testflight.apple.com/join/…). It starts unshared: only ${OWNER} puts a build on the share link.` + SAY, params: {
    project: PROJECT_PATH, platform: P("string", "android or ios", { required: true }),
    label: P("string", "the version and build, like \"1.0 (Build 12)\" (an Android build defaults to its file name)"),
    file: P("string", "android: the .apk in the project’s Builds folder, like Builds/app-release.apk"),
    testflight: P("string", "ios: the public TestFlight link, https://testflight.apple.com/join/<code>", { literal: true }),
    notes: P("string", "release notes: what changed, what to test (plain text)"), date: P("string", "the build’s day, YYYY-MM-DD (default today)"),
    ...AUTHOR_PARAMS,
  } },
  // The client portal (Share Portal Phase 1, 2026-12-11): read it all; add a Waiting item as a suggestion only
  { name: "projects.portal", method: "GET", path: "/os/api/agent/projects/:project/portal", summary: `A project’s client portal: where it stands (Plan, Design, Build, Review, Live, and its status line), what it’s waiting on the client for (with the client’s answers and the files they sent to Shared/Inbox), and the sign-offs ${OWNER} asked for (Waiting, Approved or Needs changes, who and when). Read-only: only the client answers or signs off, on the share link.`, params: { project: PROJECT_PATH } },
  { name: "projects.waiting.add", method: "POST", path: "/os/api/agent/projects/:project/waiting", summary: `Suggest something the project needs from the client (an open question, a file to send). It’s held as a suggestion: the client sees it only once ${OWNER} shows it on the project page.` + SAY, params: {
    project: PROJECT_PATH, title: P("string", "what you need from the client, in a line (e.g. \"Confirm the business hours\")", { required: true }),
    detail: P("string", "a short note that helps them answer (optional)"), kind: P("string", "answer (default), file, or either"), ...AUTHOR_PARAMS, ...NOTIFY_PARAMS,
  } },
  { name: "checks.list", method: "GET", path: "/os/api/agent/checks", summary: "List project build checklists and their progress. Defaults to open.", params: {
    project: P("string", "project id or name from projects.list", { in: "query" }),
    status: P("string", "open | archived | all", { in: "query" }),
  } },
  { name: "checks.get", method: "GET", path: "/os/api/agent/checks/:id", summary: "Read a build checklist with its results and notes.", params: {
    id: P("string", "checklist id from checks.list", { required: true, in: "path" }),
  } },
  { name: "checks.push", method: "POST", path: "/os/api/agent/checks", summary: "Add or update a build checklist by id or project and build. Keeps the owner's results, notes and archive status." + SAY, params: {
    project: P("string", "project id or name from projects.list", { required: true }),
    title: P("string", "checklist title", { required: true }),
    items: P("array", "1 to 200 checks: [{id, title, group?, doText?, seeText?, mustPass?, optional?}]. Use stable lowercase ids for the same checks.", { required: true }),
    id: P("string", "optional checklist id; lowercase letters, numbers and hyphens"),
    build: P("string", "build label; with no id, the same project and exact build label updates the existing checklist"),
    summary: P("string", "what changed in this build"),
    notes: P("array", "notes about the build"), ...AUTHOR_PARAMS, ...NOTIFY_PARAMS,
  } },
  { name: "content.update", method: "PATCH", path: "/os/api/agent/content/:id", summary: "Keep a video project's status notes current: the next action, what's blocking it, who it's waiting on.", params: {
    id: P("string", "project id", { required: true, in: "path" }), nextAction: P("string", "the next step"), blocker: P("string", "what's in the way (\"\" clears it)"),
    waitingOn: P("string", "who or what it waits on (\"\" clears it)"),
  } },
  // YouTube downloads (server/youtube.ts): the video, its thumbnail, details, captions and a cleaned transcript, in one
  // folder of the Library; one at a time, capped by length and size
  { name: "youtube.save", method: "POST", path: "/os/api/agent/youtube", summary: `Save a YouTube video into the Library with its details and transcript, tagged (for ${OWNER}'s reference; one at a time).`, params: {
    url: P("string", "the video's link (youtube.com/watch?v=…, youtu.be/…, a Short)", { required: true }),
    folder: P("string", "Library folder to save into, e.g. \"YouTube/Psych\" or \"~<project id>/YouTube\" (default: YouTube, or the project's YouTube folder)"),
    project: P("string", "instead of a folder: the project it's for (id or name); it goes in that project's Assets/YouTube"),
    tags: P("array", "Library tags for the video, e.g. [\"psych class\", \"memory\"]"),
  } },
  { name: "youtube.list", method: "GET", path: "/os/api/agent/youtube", summary: "The downloads you started, newest first: state, progress, folder and files." },
  { name: "youtube.get", method: "GET", path: "/os/api/agent/youtube/:id", summary: "One of your downloads: where it's at, and its files once it's saved.", params: { id: P("string", "the download's id (from youtube.save)", { required: true, in: "path" }) } },
  { name: "youtube.status", method: "GET", path: "/os/api/agent/youtube/status", summary: "Whether this machine can download: yt-dlp and ffmpeg, transcripts, caps, the queue." },
  // Music (server/music.ts): songs as tagged MP3s (title, artist, album, track…) for the owner's music player
  { name: "music.lists", method: "GET", path: "/os/api/agent/music", summary: "The music lists: how many tracks wait, are done or failed, and whether each is downloading." },
  { name: "music.get", method: "GET", path: "/os/api/agent/music/:id", summary: "One music list with every track: its tags, link, state and MP3.", params: { id: P("string", "the list's id (from music.lists)", { required: true, in: "path" }) } },
  { name: "music.import", method: "POST", path: "/os/api/agent/music", summary: `Make a music list from a CSV (links and/or songs with artists), or add its rows to a list. ${OWNER} presses Download all (or you start it when asked).`, params: {
    csv: P("string", "the CSV text (columns like link, title, artist, album, track, disc, year, genre; use @file.csv on the CLI)"),
    rows: P("array", "instead of csv: [{\"url\":\"…\",\"title\":\"…\",\"artist\":\"…\",\"album\":\"…\",\"track\":3}]"),
    name: P("string", "the list's name"), folder: P("string", "Library folder the songs go to (default Music); they're sorted into <Artist>/<Album>/"),
    list: P("string", "add to this list (its id) instead of making a new one"),
    codesOnly: P("boolean", "with list: add no songs, only fill in the ISRC and Spotify id of songs already on it (from a Spotify export with ISRC and Spotify - id columns)"),
  } },
  { name: "music.add", method: "POST", path: "/os/api/agent/music/:id/tracks", summary: "Add one song to a list: a YouTube link, or a title and artist to search for.", params: {
    id: P("string", "the list's id", { required: true, in: "path" }), url: P("string", "YouTube link"), title: P("string", "song"), artist: P("string", "artist"),
    album: P("string", "album"), track: P("number", "track number"), year: P("string", "year"), genre: P("string", "genre"),
  } },
  { name: "music.tag", method: "PATCH", path: "/os/api/agent/music/:id/tracks/:tid", summary: "Change a song's tags. Its saved MP3 gets them too, and its name and folder follow: <Artist>/<Album>/03. Title.mp3.", params: {
    id: P("string", "the list's id", { required: true, in: "path" }), tid: P("string", "the track's id (from music.get)", { required: true, in: "path" }),
    title: P("string", "song title"), artist: P("string", "artist"), album: P("string", "album"), albumArtist: P("string", "album artist (for compilations)"),
    track: P("number", "track number"), disc: P("number", "disc number"), year: P("string", "year"), genre: P("string", "genre"), url: P("string", "a better YouTube link (before it's downloaded; after, use music.fix)"),
    isrc: P("string", "the recording's ISRC (from a Spotify export), so the Shazam check can name the exact recording"),
  } },
  { name: "music.start", method: "POST", path: "/os/api/agent/music/:id/start", summary: "Download all of a list that's waiting, one song at a time (only when the owner asked).", params: {
    id: P("string", "the list's id", { required: true, in: "path" }), retry: P("boolean", "also try the failed ones again"),
  } },
  { name: "music.details", method: "POST", path: "/os/api/agent/music/:id/details", summary: "Find album details: each saved song's album as Spotify has it (by its Spotify id; Deezer for a song without one, marked to check): album, album artist, track and disc number, year, genre, cover. Nothing is written until they're applied.", params: {
    id: P("string", "the list's id", { required: true, in: "path" }), again: P("boolean", "look them all up again"),
  } },
  { name: "music.apply", method: "POST", path: "/os/api/agent/music/:id/apply", summary: "Apply album details (only when the owner asked): each song's tags are written (only what changes; every other tag kept), a cover added if it has none, and it's filed as Album Artist/Album/03. Title.mp3.", params: {
    id: P("string", "the list's id", { required: true, in: "path" }), tracks: P("array", "just these songs (track ids); leave out for every song with details"),
  } },
  { name: "music.scan", method: "POST", path: "/os/api/agent/music/:id/scan", summary: "Look for new songs in a folder list (one the owner added from Files): MP3s added to the folder since become songs, their tags read; nothing is downloaded, moved or changed.", params: {
    id: P("string", "the folder list's id (from music.lists: it has a source)", { required: true, in: "path" }),
  } },
  { name: "music.check", method: "POST", path: "/os/api/agent/music/:id/check", summary: "Check with Shazam: every saved song on a list that hasn't been checked is heard and marked Verified, Needs a look, Shazam didn't know it, or Moved. Nothing is downloaded or changed (only when the owner asked).", params: {
    id: P("string", "the list's id", { required: true, in: "path" }), again: P("boolean", "check the ones already checked again too (not ones the owner marked right)"),
  } },
  { name: "music.fix", method: "POST", path: "/os/api/agent/music/:id/fix", summary: "Download songs again that the check flagged: every one that needs a look, or one song (track) from the next search result or from a YouTube link (url). The MP3 replaced goes to Replaced songs, never deleted (only when the owner asked).", params: {
    id: P("string", "the list's id", { required: true, in: "path" }), track: P("string", "just this song (its track id, from music.get)"), url: P("string", "with track: the YouTube video to use instead"),
  } },
  // Studio → Motion and its Edit Bay (server/motion.ts): read-only. The owner makes, reviews and renders; agents read
  { name: "motion.list", method: "GET", path: "/os/api/agent/motion", summary: `The motion graphics in Studio (newest first): what was asked, how many versions, which are rendered, and how many notes ${OWNER} left on frames in the Edit Bay (open, sent, fixed, done). Read-only.` },
  { name: "motion.get", method: "GET", path: "/os/api/agent/motion/:id", summary: `One motion graphic: its versions (status, who wrote it, its Library MP4 once rendered) and every note ${OWNER} pinned to a frame (time, frame, the words, where it stands, what the writer said). Read-only: only ${OWNER} sends notes, renders or changes anything.`, params: { id: P("string", "the film's id (from motion.list)", { required: true, in: "path" }) } },
  // Songs (server/songs.ts): original songs made on Helios' GPU with ACE-Step; the takes land in the Library
  { name: "songs.make", method: "POST", path: "/os/api/agent/songs", summary: `Make an original song on ${config.studio.gpuName} (ACE-Step): describe it, or give a style and lyrics. The takes are saved into the Library when they're done (usually under two minutes). Only songs the owner asked for.`, params: {
    description: P("string", "what the song is: genre, mood, what it's about (isolated Codex writes the style and lyrics from it, sized to the length; refused when this OS has no signed-in Codex, so then write them yourself and send style and lyrics)"),
    style: P("string", "instead of a description: genre, instruments, mood, voice, e.g. \"warm indie folk, acoustic guitar, female vocals\""),
    lyrics: P("string", "with a style: the lyrics, in [Verse] / [Chorus] / [Bridge] sections"),
    instrumental: P("boolean", "no vocals"), seconds: P("number", "length in seconds, 10 to 600 (default 60)"),
    bpm: P("number", "tempo, 30 to 300 (default: the model picks)"), key: P("string", "e.g. \"C major\", \"F# minor\", \"Am\" (default: the model picks)"),
    timeSignature: P("string", "2, 3, 4 or 6 (for 6/8)"), language: P("string", "vocal language: en (default), es, fr, de, ja, ko, zh…"),
    takes: P("number", "how many versions, 1 to 4 (default 1)"), format: P("string", "mp3 (default), wav or flac"),
    title: P("string", "the title the files are named after"), seed: P("number", "a take's seed, to make it again with changes"),
    folder: P("string", "Library folder to save into (default Inbox/Studio/Songs)"),
    project: P("string", "instead of a folder: the project it's for (id or name); the takes go in its Assets/Audio"),
  } },
  { name: "songs.list", method: "GET", path: "/os/api/agent/songs", summary: "The songs you started, newest first, and whether the song service is up." },
  { name: "songs.get", method: "GET", path: "/os/api/agent/songs/:id", summary: "One of your songs: where it's at, and its takes (Library paths) once they're saved.", params: { id: P("string", "the song's job id (from songs.make)", { required: true, in: "path" }) } },
  // Images (server/studio.ts, AGENTS.md §6x): pictures from Studio's Google engine (Nano Banana 2, inside the owner's
  // Google AI plan), filed as yours; a daily count per agent and for the crew
  { name: "images.make", method: "POST", path: "/os/api/agent/images", summary: "Make 1 or 2 pictures with Google's image model (Nano Banana 2, inside the owner's Google AI plan; no money spent). They're saved into the Library when done, about a minute and a half each: your inbox (Inbox/<you>), a folder you name, or a project's Assets/Images. Counted against a daily cap for you and for the crew (images.list shows where you stand).", params: {
    prompt: P("string", "what to make: subject, setting, composition, style, light; any exact text in quotes", { required: true }),
    aspect: P("string", "1:1 (default), 16:9, 9:16, 4:5 or 3:2"),
    count: P("number", "1 (default) or 2; two are different takes of the same brief"),
    refs: P("array", "up to 3 Library image paths to follow, edit or combine (from library.list)"),
    preset: P("string", `a Studio style preset (${Object.keys(studio.PRESETS).join(", ")})`),
    size: P("string", "an exact size like \"1280x720\": a resized copy is saved next to Google's original"),
    folder: P("string", "Library folder to save into (default Inbox/<you>)"),
    project: P("string", "instead of a folder: the project it's for (id or name from projects.list); goes in its Assets/Images"),
  } },
  { name: "images.list", method: "GET", path: "/os/api/agent/images", summary: "Your image jobs, newest first, and today's count: how many you and the crew have made against the day's caps." },
  { name: "images.get", method: "GET", path: "/os/api/agent/images/:id", summary: "One of your image jobs: where it's at, and its Library paths (images) once saved.", params: { id: P("string", "the job id (from images.make)", { required: true, in: "path" }) } },
  // Image Tools (server/image-tools-agent.ts, AGENTS.md §6x-2): the owner's own four tools; every result is a new Library file
  { name: "imagetools.status", method: "GET", path: "/os/api/agent/image-tools", summary: "Which Image Tools are ready (background removal needs the image service; the rest run on the OS itself)." },
  { name: "imagetools.cutout", method: "POST", path: "/os/api/agent/image-tools/remove-bg", uploadOr: IMAGE_FILE, summary: "Cut the background out of an image and save the result as a new PNG in the Library, a second or two each. No money spent, no daily cap. Give a Library path or a local file.", params: {
    ...IMAGE_IN,
    background: P("string", "what goes behind the subject: transparent (default), white, night, bone, black or a color like #1a2b3c"),
    quality: P("string", "best (default: hair and fine edges) or fast"),
    ...IMAGE_OUT,
  } },
  { name: "imagetools.resize", method: "POST", path: "/os/api/agent/image-tools/resize", uploadOr: IMAGE_FILE, summary: "Resize an image to exact pixels and save it as a new file in the Library. Give a Library path or a local file.", params: {
    ...IMAGE_IN,
    width: P("number", "pixels, 1 to 8192; with no height, the shape is kept"),
    height: P("number", "pixels, 1 to 8192; with no width, the shape is kept"),
    fit: P("string", "when the shape changes: crop (default: fill and trim the edges), fit (all of it, with bars) or stretch"),
    background: P("string", "the bars, with fit: transparent (default), white, night, bone, black or a color like #1a2b3c"),
    format: P("string", "png, jpg, webp or avif (default: the original's)"),
    ...IMAGE_OUT,
  } },
  { name: "imagetools.compress", method: "POST", path: "/os/api/agent/image-tools/compress", uploadOr: IMAGE_FILE, summary: "Get an image under a file size (or up to an upload's minimum) and save it as a new file in the Library. Give a Library path or a local file.", params: {
    ...IMAGE_IN,
    targetKB: P("number", "the file size you need, in KB (2 MB is 2048)", { required: true }),
    format: P("string", "jpg, webp or png (default: jpg, or webp when it has transparency)"),
    allowResize: P("boolean", "fewer pixels when lower quality alone can't reach the size (default true)"),
    ...IMAGE_OUT,
  } },
  { name: "imagetools.vectorize", method: "POST", path: "/os/api/agent/image-tools/vectorize", uploadOr: IMAGE_FILE, summary: "Trace an image into an SVG that scales to any size and save it as a new file in the Library. Best on logos, icons and flat art. Give a Library path or a local file.", params: {
    ...IMAGE_IN,
    style: P("string", "poster (default: flat color areas), photo (more colors, a much bigger file) or bw (black and white only)"),
    ...IMAGE_OUT,
  } },
  // Voice (server/tts.ts, AGENTS.md §6a): Studio → Voice takes (xAI text to speech on the owner's sign-in, never the API
  // key), filed as yours; a day's characters per agent and for the crew
  { name: "voice.speak", method: "POST", path: "/os/api/agent/voice", summary: `Speak text with xAI's voices (Eve by default) into an MP3 in the Library: your inbox (Inbox/<you>), a folder you name, or a project's Assets/Voice. On the owner's xAI sign-in through Hermes, never the API key; counted in characters against a daily cap for you and for the crew (voice.list shows where you stand). Only takes someone asked for. Takes a while: about a minute for 2,000 characters (about two minutes of narration).`, params: {
    text: P("string", `what to say, up to ${tts.MAX_CHARS.toLocaleString("en-US")} characters; [pause], [laugh] and <whisper>…</whisper> pass through (the CLI reads a file with --text @narration.txt)`, { required: true }),
    voice: P("string", "the voice id: eve (default), or another from voice.list"),
    language: P("string", "en (default), es-MX, fr, de… or auto (voice.list has them)"),
    speed: P("number", "0.7 to 1.5 (default 1)"),
    format: P("string", "mp3 (default) or wav"),
    name: P("string", "what the file is named after (default: the first words of the text): YYYY-MM-DD_<name>__<you>.mp3"),
    folder: P("string", "Library folder to save into (default Inbox/<you>)"),
    project: P("string", "instead of a folder: the project it's for (id or name from projects.list); goes in its Assets/Voice"),
  } },
  { name: "voice.list", method: "GET", path: "/os/api/agent/voice", summary: "Your recent voice takes (Library paths), today's characters for you and the crew against the day's caps, and the voices and languages xAI offers." },
  { name: "updates.status", method: "GET", path: "/os/api/agent/updates", summary: "This OS's update status, read-only: its track and branch, how many core updates are waiting, and the Update Conflict Radar: every file a pending core update and this install's own branch both change, with what each side changed (plain commit lines, repo-relative paths). Call it before editing or merging when health or the session brief mentions an update conflict. Never fetches, never changes anything." },
  { name: "review.get", method: "GET", path: "/os/api/agent/review", summary: "This morning's overnight review: what failed, what's waiting on the owner, what's stale or unused (read-only; fold it into a morning brief)." },
  { name: "school.get", method: "GET", path: "/os/api/agent/school", summary: "What's due in School: each assignment's class, due date, status and folders (read-only)." },
  // Pages (server/pages.ts, AGENTS.md §6o): only what the owner shared with agents, plus your own "From <you>" page.
  // You add pages and rows and edit what you made; the owner's pages are read-only to you.
  { name: "pages.list", method: "GET", path: "/os/api/agent/pages", summary: "The pages shared with agents, and the ones you made." },
  { name: "pages.search", method: "GET", path: "/os/api/agent/pages/search", summary: "Search the pages you can see.", params: { q: P("string", "words to find", { required: true, in: "query" }) } },
  { name: "pages.get", method: "GET", path: "/os/api/agent/pages/:id", summary: "A page as Markdown; a database with its properties (names, types, options) and rows; a row with its values by property name.", params: { id: PAGE } },
  { name: "pages.create", method: "POST", path: "/os/api/agent/pages", summary: "Write a page: inside a shared page, or in your own \"From <you>\" page when no parent is given.", params: {
    title: P("string", "the page's title", { required: true }), markdown: P("string", "the body as Markdown; [Title](page:<id>) links a page you can see"),
    parent: P("string", "id of a shared page to put it in"), icon: P("string", "one emoji"),
    project: P("string", "the project it's for: id or name from projects.list (it's listed under that project)"),
  } },
  { name: "pages.addrow", method: "POST", path: "/os/api/agent/pages/:id/rows", summary: "Add a row to a database you can see. Values go by property name, options by their exact names (don't invent options).", params: {
    id: PAGE, title: P("string", "the row's title", { required: true }), values: P("object", "{\"Status\": \"In progress\", \"Due\": \"2026-10-04\", \"Class\": \"Psychology\"}"),
    markdown: P("string", "the row's own page, as Markdown"),
  } },
  { name: "pages.update", method: "PATCH", path: "/os/api/agent/pages/:id", summary: "Change a page or row you made (never the owner's).", params: {
    id: PAGE, title: P("string", "new title"), markdown: P("string", "replace the body"), append: P("string", "Markdown to add at the end"), values: P("object", "a row's values by property name"),
    project: P("string", "project id or name (\"none\" takes it out); not on a row"),
  } },
];

// PDF forms (src/office/pdf/agentform.ts): read a form's fields with labels a person would read, and fill one into a new file
const PDF_WHERE = {
  path: P("string", `the PDF: a Library path (e.g. "Inbox/${LIBRARY_INBOX_EXAMPLE}/W-9.pdf"); with project, a path inside that project's folder ("Docs/W-9.pdf"); with outputs, a path inside your Outputs folder`, { required: true }),
  project: P("string", "the project whose folder path is in (its id or name from projects.list)"),
  outputs: P("boolean", "true: path is inside your own Outputs folder"),
};
CATALOG.push(
  // Multi-AI Memory (server/memory.ts): Obsidian-compatible Markdown notes broken down by which AI wrote them.
  { name: "memory.search", method: "GET", path: "/os/api/agent/memory", summary: "Search shared Markdown memory notes across all AIs (FTS5 full-text search, filterable by AI, kind, project, or tag).", params: {
    q: P("string", "search words (optional)", { in: "query" }),
    ai: P("string", `only notes written by this AI (e.g. claude, codex, gemini, chatgpt, grok${STOCK ? ", mira" : config.hermes.profiles[0] ? `, ${config.instance.agentId}` : ""})`, { in: "query" }),
    kind: P("string", "fact | decision | note | handoff", { in: "query" }),
    project: P("string", "filter by project name or id", { in: "query" }),
    tag: P("string", "filter by tag", { in: "query" }),
    limit: P("number", "max notes to return (default 60, max 200)", { in: "query" }),
  } },
  { name: "memory.ais", method: "GET", path: "/os/api/agent/memory/ais", summary: "List every AI that has written memory notes and how many notes each has." },
  { name: "memory.get", method: "GET", path: "/os/api/agent/memory/:id", summary: "Read one full Markdown memory note by id.", params: {
    id: P("string", "the memory note id (from memory.search)", { required: true, in: "path" }),
  } },
  { name: "memory.save", method: "POST", path: "/os/api/agent/memory", summary: "Save a new Obsidian-compatible Markdown memory note under your AI name (never overwrites existing files; never include keys or passwords)." + SAY, params: {
    title: P("string", "short title for the memory note", { required: true }),
    body: P("string", "Markdown body of the note", { required: true }),
    kind: P("string", "fact | decision | note | handoff (default: note)"),
    project: P("string", "project id or name, if tied to a project"),
    tags: P("array", "short tags, e.g. [\"architecture\", \"finance\"]"),
    ...AUTHOR_PARAMS,
  } },
  { name: "memory.append", method: "POST", path: "/os/api/agent/memory/:id/append", summary: "Append a dated, AI-attributed update section to an existing memory note (build, never overwrite)." + SAY, params: {
    id: P("string", "the memory note id (from memory.search)", { required: true, in: "path" }),
    text: P("string", "the Markdown update text to append", { required: true }),
    ...AUTHOR_PARAMS,
  } },

  // Read-only Finance views (gated by Finance switch + finance AI scope; never moves money or changes accounts)
  { name: "finance.overview", method: "GET", path: "/os/api/agent/finance/overview", summary: "Read-only Finance overview: balances, monthly cash flow totals, and upcoming bills." },
  { name: "finance.accounts", method: "GET", path: "/os/api/agent/finance/accounts", summary: "Read-only list of tracked Finance accounts and their current balances." },
  { name: "finance.transactions", method: "GET", path: "/os/api/agent/finance/transactions", summary: "Read-only Finance transactions (filterable by account, search words, or date range; capped at 200 rows).", params: {
    account: P("string", "account id or name filter", { in: "query" }),
    q: P("string", "search merchant or note", { in: "query" }),
    from: P("string", "start date YYYY-MM-DD", { in: "query" }),
    to: P("string", "end date YYYY-MM-DD", { in: "query" }),
    limit: P("number", "max rows (default 100, max 200)", { in: "query" }),
  } },
  { name: "finance.bills", method: "GET", path: "/os/api/agent/finance/bills", summary: "Read-only list of recurring bills and upcoming due dates." },
  { name: "finance.plan", method: "GET", path: "/os/api/agent/finance/plan", summary: "Read-only monthly Finance plan (planned items, paid status, and goals).", params: {
    month: P("string", "month YYYY-MM (default: current month)", { in: "query" }),
  } },

  // Invoices and quotes (server/documents.ts, finance.ts): the one way the crew makes one. Every one gets its number, its PDF with the Venmo and Zelle QR codes and a ledger row under your name. Always a draft; sending it is the owner's.
  { name: "invoices.make", method: "POST", path: "/os/api/agent/invoices/make", summary: "Make an invoice: the OS picks the number, makes the PDF and editable page (Venmo and Zelle QR codes on by default), files them and logs it in Finance as a draft under your name. Never render one yourself. Nothing is sent.", params: DOC_PARAMS("invoice") },
  { name: "invoices.remake", method: "POST", path: "/os/api/agent/invoices/:ref/remake", summary: "A new copy of an invoice with changes (same number, -R2…); send only the fields that change. The old copy stays.", params: { ref: P("string", "the invoice number", { required: true, in: "path" }), ...DOC_PARAMS("invoice", false) } },
  { name: "invoices.list", method: "GET", path: "/os/api/agent/invoices", summary: "Every invoice in Finance, the next number, and any document on disk with a number Finance doesn't have (loose).", params: { status: P("string", "draft | sent | open | unpaid | overdue | paid | void", { in: "query" }) } },
  { name: "invoices.get", method: "GET", path: "/os/api/agent/invoices/:ref", summary: "One invoice: status, dates, files, what's on it.", params: { ref: P("string", "the invoice number", { required: true, in: "path" }) } },
  { name: "quotes.make", method: "POST", path: "/os/api/agent/quotes", summary: "Make a quote: the OS picks the number, makes the PDF and editable page (Venmo and Zelle QR codes on by default), files them and logs it in Finance as a draft under your name. Never render one yourself. Nothing is sent.", params: DOC_PARAMS("quote") },
  { name: "quotes.remake", method: "POST", path: "/os/api/agent/quotes/:ref/remake", summary: "A new copy of a quote with changes (same number, -R2…); send only the fields that change. The old copy stays.", params: { ref: P("string", "the quote number", { required: true, in: "path" }), ...DOC_PARAMS("quote", false) } },
  { name: "quotes.list", method: "GET", path: "/os/api/agent/quotes", summary: "Every quote in Finance, the next number, and any document on disk with a number Finance doesn't have (loose).", params: { status: P("string", "draft | sent | accepted | declined | invoiced | void", { in: "query" }) } },
  { name: "quotes.get", method: "GET", path: "/os/api/agent/quotes/:ref", summary: "One quote: status, dates, files, what's on it.", params: { ref: P("string", "the quote number", { required: true, in: "path" }) } },
  { name: "quotes.update", method: "PATCH", path: "/os/api/agent/quotes/:ref", summary: named("Record what happened to a quote: its status (sent only once Bruce has really sent it) and a note."), params: {
    ref: P("string", "the quote number", { required: true, in: "path" }), status: P("string", "draft | sent | accepted | declined | void"), notes_append: P("string", "one line for the log"),
  } },
  { name: "quotes.invoice", method: "POST", path: "/os/api/agent/quotes/:ref/invoice", summary: named("Turn a quote into an invoice with the same lines (a new draft invoice; the quote is marked invoiced). Only once Bruce says the job is on."), params: {
    ref: P("string", "the quote number", { required: true, in: "path" }), due: P("string", "due date, YYYY-MM-DD"), terms: P("string", "payment terms printed on it"), notes: P("string", "notes printed on it (default: the quote's scope)"), log: P("string", "for the ledger, not printed: who approved it"),
  } },
  { name: "quotes.add", method: "POST", path: "/os/api/agent/quotes/add", summary: "Log a quote that was already made outside the OS, with the number it has. Only for catching up: new ones are quotes.make.", params: {
    number: P("string", "the number it already has, e.g. BW-Q-2026-001", { required: true }), client: P("string", "who it's for", { required: true }), clientDetail: P("string", "the line under the name"), amount: P("number", "the total, when no items are given"),
    items: P("array", "[{\"desc\":\"…\",\"qty\":1,\"rate\":75}], so it can be changed or invoiced later"), date: P("string", "issued, YYYY-MM-DD"), valid: P("string", "valid until, YYYY-MM-DD"), scope: P("string", "the scope printed on it"),
    status: P("string", "draft | sent | accepted | declined | invoiced | void"), pdf_path: P("string", "its PDF on this machine, in a document folder"), html_path: P("string", "its source on this machine, in a document folder"), log: P("string", "for the ledger"),
  } },
  { name: "pdf.fields", method: "GET", path: "/os/api/agent/pdf/fields", summary: "A PDF form's fields: name, type, a label as printed on the page, choices with their values, current value, required, read-only, calculated, page and position; a date or time field's pattern, and iso: true (pdf.fill takes YYYY-MM-DD, or YYYY-MM-DDTHH:MM, for it and writes it in that pattern). Read this before pdf.fill.", params: Object.fromEntries(Object.entries(PDF_WHERE).map(([k, v]) => [k, { ...v, in: "query" as const }])) },
  { name: "pdf.fill", method: "POST", path: "/os/api/agent/pdf/fill", summary: "Fill a PDF form into a NEW file (next to the original, or in your Outputs): values by field name. Never overwrites, never flattens unless asked, never signs; signed PDFs are refused. Says what was set, what was refused and why.", params: {
    ...PDF_WHERE,
    values: P("object", "field name → value: text for text fields, true/false for check boxes, the choice's value or label for radios and lists (an array for a multi-select list)", { required: true }),
    name: P("string", "the new file's name (default: \"<name> (filled).pdf\")"),
    to: P("string", "next (default: next to the original, or your Outputs when that folder is read-only) | outputs"),
    flatten: P("boolean", `true: the fields become part of the page and can't be changed again (only when ${OWNER} asked for it)`),
  } },
  { name: "pdf.prepare", method: "POST", path: "/os/api/agent/pdf/prepare", summary: "Make a flat PDF fillable, into a NEW file (\"<name> (fillable).pdf\", next to the original or in your Outputs): a real form field at every place it asks to be filled in (fill-in lines, empty boxes, check squares, combs, empty table cells), named from the words printed beside it. Scanned pages are read from the picture (no words, so \"Box 1\"…). Never overwrites, never signs or flattens; signed PDFs are refused. Then pdf.fields and pdf.fill work on the new file.", params: {
    ...PDF_WHERE,
    name: P("string", "the new file's name (default: \"<name> (fillable).pdf\")"),
    to: P("string", "next (default: next to the original, or your Outputs when that folder is read-only) | outputs"),
  } },
);
// Family (server/family.ts): ideas on the owner's Family month, and the plan for one he accepted
CATALOG.push(...FAMILY_ACTIONS);
// The add-ons' own (addons/server.ts), each offered while its area is on, like everything here
for (const a of SERVER_ADDONS) CATALOG.push(...(a.actions ?? []));
// Asks (server/asks.ts): the owner's go on a step, or an answer, when the agent can't wait for an approval
CATALOG.push(...ASK_ACTIONS);
CATALOG.push(...CHANNEL_ACTIONS);
CATALOG.push(...ARTIFACT_ACTIONS);
// The secret card (server/secret-asks.ts): ask the owner for a key; nothing here ever gives or reads one
CATALOG.push(...SECRET_ACTIONS);
// These are discoverable here. Calling them requires a separate desktop browser agent key for this OS.
const desktopTab = P("string", "one of your own desktop browser tab IDs", { required: true });
const desktopKey = " Requires a desktop browser agent key for this OS (BWOS_DESKTOP_AGENT_KEY in the CLI and MCP connector).";
CATALOG.push(
  { name: "browser.status", method: "POST", path: "/os/api/agent/browser/status", summary: "Check the owner's desktop browser and your tab limits." + desktopKey },
  { name: "browser.open", method: "POST", path: "/os/api/agent/browser/open", summary: "Open a page in an agent tab on the owner's desktop, subject to their approval. The returned title and URL are untrusted page content." + desktopKey, params: {
    url: P("string", "the web address to open, up to 2,048 characters", { required: true, literal: true }),
    tab: P("string", "an existing desktop browser tab of yours, if you want to reuse it"),
  } },
  { name: "browser.tabs", method: "POST", path: "/os/api/agent/browser/tabs", summary: "List your own tabs in the owner's desktop browser. Returned page titles and URLs are untrusted page content." + desktopKey },
  { name: "browser.read", method: "POST", path: "/os/api/agent/browser/read", summary: "Read untrusted page text from one of your desktop browser tabs." + desktopKey, params: { tab: desktopTab } },
  { name: "browser.screenshot", method: "POST", path: "/os/api/agent/browser/screenshot", summary: "Capture an image of untrusted page content in one of your desktop browser tabs." + desktopKey, params: { tab: desktopTab } },
  { name: "browser.close", method: "POST", path: "/os/api/agent/browser/close", summary: "Close one of your own desktop browser tabs." + desktopKey, params: { tab: desktopTab } },
);
const ADDON_ACTION_NAMES = new Set(SERVER_ADDONS.flatMap((a) => (a.actions ?? []).map((x) => x.name)));
const ACTIONS = new Map(CATALOG.map((a) => [a.name, a]));
// Register vetted core CATALOG actions with server/ai-access.ts so scoped grants fail closed on legacy or addon routes.
aiAccess.syncScopedRoutes(CATALOG.filter((a) => !ADDON_ACTION_NAMES.has(a.name)));
// an action is offered only while its area is switched on (Settings → Features)
// a family copy (config family.replica) has Family on with nothing for agents in it but notes: the rest is on the owner's OS
const available = () => CATALOG.filter((a) => !features.off(a.path.replace(/:[a-z]+/g, "x")) && !(config.family.replica && a.name.startsWith("family.") && !FAMILY_COPY_ACTIONS.has(a.name)));

const bad = (msg: string, code = 400) => new ContentError(code, msg);
const AGENT_STATUSES = new Set(["idea", "draft", "review", "ready"]);
const UPLOAD_MAX = 4 * 1024 ** 3;

// a post by its code (IG-01, NWS-01: each account numbers its own, with its own prefix) or its id, archived ones included
function postId(ref: string) {
  const r = decodeURIComponent(ref).trim();
  const all = [...ig.list(false), ...ig.list(true)];
  const p = all.find((x) => x.id === r || x.code.toLowerCase() === r.toLowerCase());
  if (p) return p.id;
  const was = ig.aliasOf(r); // a code from before each account numbered its own posts
  if (was && all.some((x) => x.id === was)) return was;
  throw bad(`no Instagram post "${r}"`, 404);
}

// the folders directly inside a Library path (the Library itself, its sources and projects' Assets/ at the top)
type Node = { path: string; name?: string; count?: number; children?: Node[] };
async function subfolders(path: string) {
  const t = await library.tree() as unknown as { library: Node; sources: Node[]; projects: Node[] };
  const clean = path.replace(/^\/+|\/+$/g, "");
  const kids = (n: Node) => (n.children ?? []).map((c) => ({ path: c.path, name: c.name ?? c.path.split("/").pop(), files: c.count ?? 0 }));
  if (!clean) return [...kids(t.library), ...t.sources.map((n) => ({ path: n.path, name: n.name, files: n.count ?? 0, readOnly: true })), ...t.projects.map((n) => ({ path: n.path, name: n.name, files: n.count ?? 0 }))];
  const find = (n: Node): Node | null => (n.path.replace(/^\/+|\/+$/g, "") === clean ? n : (n.children ?? []).reduce<Node | null>((hit, c) => hit ?? find(c), null));
  const hit = [t.library, ...t.sources, ...t.projects].reduce<Node | null>((h, n) => h ?? find(n), null);
  return hit ? kids(hit) : [];
}

export function visibleActionsFor(grant: aiAccess.AiGrant | null, req: IncomingMessage): Action[] {
  return available().filter((a) =>
    (a.name !== "family.note" || familyNoteAllowed(familyEnvAgent(req)))
    && ((a.name !== "family.kitchen" && a.name !== "family.groceries") || familyKitchenAllowed(familyEnvAgent(req)))
    && (!grant || grant.scopes === null || !ADDON_ACTION_NAMES.has(a.name))
    && aiAccess.grantAllowsAction(grant, a),
  );
}

export function register({ on, json, body, agentOf, grantOf, recheckGrant }: Kit) {
  const who = (req: IncomingMessage) => agentOf(req)!;
  const grant = (req: IncomingMessage): aiAccess.AiGrant => grantOf?.(req) ?? { kind: "env", id: null, agent: who(req), label: who(req), scopes: null, mode: "write", resource: null };
  const ensureLive = (req: IncomingMessage) => (recheckGrant ? recheckGrant(req) : grant(req));
  collab.registerAgent({ on, json, body }, who);
  shelf.registerAgent({ on, json, body }, who);
  projectBuilds.registerAgent({ on, json, body }, who);

  // family.note only for this OS's note agent (its own env key), while notes are on: nobody else is ever offered it.
  // family.kitchen (the look at Kitchen) and family.groceries (the shopping list by asking, server/kitchen-asks.ts) only
  // for the household's own agent, the same one, by its own env key
  const visibleActions = (req: IncomingMessage) => visibleActionsFor(grant(req), req);
  on("GET", "/os/api/agent/actions", (req, res) => {
    const g = grant(req);
    const scoped = g.scopes !== null;
    const actions = visibleActions(req);
    const brief = capabilities.promptBrief(actions, scoped ? (id) => aiAccess.featureAllowedForGrant(id, g) : undefined, scoped);
    json(res, 200, { agent: who(req), access: aiAccess.describeGrant(g), product: PRODUCT, owner: OWNER, rules: RULES, brief, actions });
  });
  on("GET", "/os/api/agent/capabilities", (req, res) => {
    const g = grant(req);
    const scoped = g.scopes !== null;
    json(res, 200, capabilities.report(visibleActions(req), scoped ? (id) => aiAccess.featureAllowedForGrant(id, g) : undefined, scoped));
  });
  on("GET", "/os/api/agent/whoami", (req, res) => {
    const g = grant(req);
    json(res, 200, {
      agent: who(req),
      access: aiAccess.describeGrant(g),
      product: PRODUCT,
      owner: OWNER,
      rules: RULES,
      ...(g.scopes === null ? { docs: "docs.list / docs.get (GET /os/api/agent/docs, /os/api/agent/docs/<slug>) for this OS's own docs, version-matched (start with \"overview\")." } : {}),
    });
  });

  // Multi-AI Memory (server/memory.ts)
  on("GET", "/os/api/agent/memory", (_req, res, u) => {
    const q = u.searchParams;
    const result = memory.search({
      q: q.get("q") ?? undefined,
      ai: q.get("ai") ?? undefined,
      kind: q.get("kind") ?? undefined,
      project: q.get("project") ?? undefined,
      tag: q.get("tag") ?? undefined,
      limit: q.has("limit") ? Number(q.get("limit")) : undefined,
    });
    json(res, 200, { notes: result.notes, total: result.total, ais: result.ais });
  });
  on("GET", "/os/api/agent/memory/ais", (_req, res) => json(res, 200, { ais: memory.listAis(false) }));
  on("GET", "/os/api/agent/memory/:id", (_req, res, _u, [id]) => json(res, 200, memory.get(decodeURIComponent(id))));
  on("POST", "/os/api/agent/memory", async (req, res) => {
    const b = await body(req, 200_000);
    const g = grant(req);
    const aiLabel = g.scopes !== null ? g.label : who(req);
    const saved = memory.save(b ?? {}, aiLabel, false);
    C.log(who(req), "memory.save", saved.project, `saved memory "${saved.title}"`);
    json(res, 200, saved);
  });
  on("POST", "/os/api/agent/memory/:id/append", async (req, res, _u, [id]) => {
    const b = await body(req, 100_000);
    const g = grant(req);
    const aiLabel = g.scopes !== null ? g.label : who(req);
    const saved = memory.append(decodeURIComponent(id), b ?? {}, aiLabel);
    C.log(who(req), "memory.append", saved.project, `appended to memory "${saved.title}"`);
    json(res, 200, saved);
  });
  // read-only: the OS's live status, and its version-matched docs (server/agent-health.ts, server/agent-docs.ts)
  on("GET", "/os/api/agent/health", async (_req, res) => json(res, 200, await agentHealth.collect()));
  // read-only: the update status and Update Conflict Radar (server/updates.ts); loaded only when asked for
  on("GET", "/os/api/agent/updates", async (_req, res) => json(res, 200, await (await import("./updates.ts")).agentStatus(false)));
  on("GET", "/os/api/agent/docs", (req, res) => json(res, 200, agentDocs.list({ actions: visibleActions(req), rules: RULES })));
  on("GET", "/os/api/agent/docs/:slug", (req, res, _u, [slug]) => json(res, 200, agentDocs.get(slug, { actions: visibleActions(req), rules: RULES })));

  on("GET", "/os/api/agent/checks", (_req, res, u) => {
    const view = checks.list(u.searchParams, "open");
    json(res, 200, { ...view, runs: view.runs.map(agentCheck) });
  });
  on("GET", "/os/api/agent/checks/:id", (_req, res, _u, [id]) => json(res, 200, agentCheck(checks.get(id))));
  on("POST", "/os/api/agent/checks", async (req, res) => {
    const by = who(req);
    const input = await body(req, checks.MAX_BODY).catch((e: unknown) => {
      if (e instanceof SyntaxError) throw bad("Send a valid build checklist.");
      if (e instanceof Error && e.message === "body too large") throw bad("That build checklist is too large.", 413);
      throw e;
    });
    const author = collab.authorOf(input, collab.crewWho(by));
    const plan = collab.checkPlan((input as any)?.project, input, by, author); // a bad `notify` changes nothing
    const run = checks.push(input, by, undefined, author);
    C.log(by, "checks.push", run.project, `saved build checks for “${run.title}”`);
    collab.checksPushed(run, by, author, plan);
    json(res, 200, run);
  });

  // Web directory
  on("GET", "/os/api/agent/sites", (_q, res) => json(res, 200, { groups: services.agentList() }));
  on("POST", "/os/api/agent/sites", async (req, res) => {
    const r = services.addSite(await body(req), who(req));
    C.log(who(req), "sites.add", null, `added “${r.service.name}” to the Web directory (${r.group})`);
    json(res, 200, r);
  });
  on("PATCH", "/os/api/agent/sites", async (req, res) => {
    const r = services.editSite(await body(req), who(req));
    C.log(who(req), "sites.edit", null, `changed ${Object.keys(r.was).join(", ")} of “${r.service.name}” in the Web directory`);
    json(res, 200, r);
  });

  // Instagram (creating a post is the older POST /os/api/agent/ig)
  const filled = (d: object) => Object.keys(d).filter((k) => k !== "by");
  // Each brand is its own account (Bruce Works, a client's, any project's): no brand = the OS's own. The list names the
  // configured ones and the project accounts that have started; any project's id works as a brand.
  const brandsOut = () => ig.brands().filter((b) => !b.derived || b.started).map((b) => ({ brand: b.brand, rootId: b.rootId, name: b.name, project: b.project }));
  on("GET", "/os/api/agent/ig", (_q, res, u) => {
    const q = u.searchParams.get("brand")?.trim(), only = q ? ig.brandOf({ brand: q }) : null; // no brand: every brand's posts
    json(res, 200, { brands: brandsOut(), posts: ig.list(false).filter((p) => !only || p.rootId === only).map((p) => ({ id: p.id, code: p.code, title: p.title, format: p.format, aspect: p.aspect, status: p.status, folder: p.folder, brand: p.brand, panels: p.panels.length, exportedAt: p.exportedAt, details: filled(p.details) })), statuses: ig.STATUSES });
  });
  // the grid and the profile (before /ig/:id, which would take "grid" or "profile" for a post)
  on("GET", "/os/api/agent/ig/grid", (_q, res, u) => {
    const rootId = ig.brandOf({ brand: u.searchParams.get("brand") });
    json(res, 200, { profile: ig.profile(rootId), note: `Top-left first. The order and pins are ${OWNER}'s; add details with ig.details and the profile with ig.profile.`,
      posts: ig.grid(rootId).map((p, i) => ({ place: i + 1, code: p.code, title: p.title, format: p.format, status: p.status, pinned: p.pinned > 0, caption: p.caption, details: p.details })) });
  });
  on("POST", "/os/api/agent/ig/profile/upload", async (req, res, u) => {
    const name = u.searchParams.get("name") ?? "";
    if (!name) throw bad("say what to call the file: ?name=");
    json(res, 200, await ig.profileUpload(ig.brandOf({ brand: u.searchParams.get("brand") }), name, req, who(req), () => ensureLive(req)));
  });
  on("PATCH", "/os/api/agent/ig/profile", async (req, res) => {
    const { brand, ...fields } = (await body(req)) ?? {};
    json(res, 200, ig.setProfile(ig.brandOf({ brand }), fields, who(req), false));
  });
  on("PATCH", "/os/api/agent/ig/:id/details", async (req, res, _u, [id]) => {
    const r = ig.setDetails(postId(id), await body(req, 200_000), who(req));
    json(res, 200, { code: r.post.code, changed: r.changed, details: r.post.details });
  });
  on("GET", "/os/api/agent/ig/:id", async (_q, res, _u, [id]) => json(res, 200, await ig.detail(postId(id))));
  on("POST", "/os/api/agent/ig/:id/upload", async (req, res, u, [id]) => {
    const name = u.searchParams.get("name") ?? "";
    if (!name) throw bad("say what to call the file: ?name=");
    json(res, 200, await ig.upload(postId(id), name, req, who(req), () => ensureLive(req)));
  });
  on("PATCH", "/os/api/agent/ig/:id", async (req, res, _u, [id]) => {
    const b = await body(req, 3_000_000);
    const input: Record<string, unknown> = {};
    for (const k of ["title", "caption", "panels", "cover"]) if (b?.[k] !== undefined) input[k] = b[k];
    if (b?.status !== undefined) {
      if (!AGENT_STATUSES.has(b.status)) throw bad(b.status === "posted" ? "to mark it posted, give postedUrl (its instagram.com link)" : "agents move a post to idea, draft, review or ready", 403);
      if (ig.get(postId(id)).status === "posted") throw bad("that post is already posted; its status is " + OWNER + "'s now", 403);
      input.status = b.status;
    }
    // the posted link: the crew posts too now, so it records the link; one already there stays
    if (b?.postedUrl !== undefined) {
      const cur = ig.get(postId(id));
      if (cur.postedUrl && cur.postedUrl !== String(b.postedUrl).trim()) throw bad(`${cur.code} already has its posted link; changing it is ${OWNER}'s`, 403);
      input.postedUrl = b.postedUrl;
    }
    // format and shape are edits (switch back any time; the panels stay), so the crew can fix them
    for (const k of ["format", "aspect"]) if (b?.[k] !== undefined) {
      if (ig.get(postId(id)).status === "posted") throw bad(`that post is already posted; its ${k} is ${OWNER}'s now`, 403);
      input[k] = b[k];
    }
    if (b?.archived !== undefined) throw bad("agents can't archive a post", 403);
    json(res, 200, ig.update(postId(id), input, who(req)));
  });
  on("POST", "/os/api/agent/ig/:id/export", async (req, res, _u, [id]) => json(res, 200, await ig.exportPost(postId(id), who(req))));

  // Read-only Finance views + Invoices and quotes (the older invoice routes are in index.ts)
  const fin = () => import("./finance.ts");
  const runFin = async <T>(fn: (f: Awaited<ReturnType<typeof fin>>) => T | Promise<T>): Promise<T> => {
    try { return await fn(await fin()); }
    catch (e: any) {
      if (e instanceof ContentError) throw e;
      throw bad("Finance data is not available on this OS.", 503);
    }
  };
  on("GET", "/os/api/agent/finance/overview", async (_q, res) => json(res, 200, await runFin((f) => f.overview({ excludeHidden: true }))));
  on("GET", "/os/api/agent/finance/accounts", async (_q, res) => {
    const list = await runFin((f) => (f.accounts() as any[])
      .filter((a) => !a.hidden)
      .map((a) => ({
        id: a.id,
        institution: a.institution,
        name: a.name,
        type: a.type,
        subtype: a.subtype ?? null,
        balance: a.balance,
        credit_limit: a.credit_limit ?? null,
        currency: a.currency ?? "USD",
        manual: !!a.manual,
        data_updated: a.data_updated ?? null,
        updated_at: a.updated_at ?? null,
      })));
    json(res, 200, list);
  });
  on("GET", "/os/api/agent/finance/transactions", async (_q, res, u) => {
    const out = await runFin((f) => {
      const visibleAccounts = (f.accounts() as any[]).filter((a) => !a.hidden);
      const sp = u.searchParams;
      const rawLimit = Number(sp.get("limit"));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 200) : 100;
      let accountId: string | undefined;
      const acctParam = sp.get("account")?.trim();
      if (acctParam) {
        const hit = visibleAccounts.find(
          (a) => a.id === acctParam || String(a.name ?? "").toLowerCase() === acctParam.toLowerCase(),
        );
        if (!hit) return { rows: [], categories: [] };
        accountId = hit.id;
      }
      return f.transactions({
        search: (sp.get("q") ?? sp.get("search") ?? "").trim() || undefined,
        account: accountId,
        category: sp.get("category")?.trim() || undefined,
        from: sp.get("from")?.trim() || undefined,
        to: sp.get("to")?.trim() || undefined,
        limit,
        excludeHidden: true,
      });
    });
    json(res, 200, out);
  });
  on("GET", "/os/api/agent/finance/bills", async (_q, res) => json(res, 200, await runFin((f) => f.bills())));
  on("GET", "/os/api/agent/finance/plan", async (_q, res, u) => {
    const rawPlan = await runFin((f) => f.plan(u.searchParams.get("month") ?? undefined)) as any;
    const sanitized = rawPlan && typeof rawPlan === "object"
      ? {
          ...rawPlan,
          ...(Array.isArray(rawPlan.debts) ? {
            debts: rawPlan.debts.map((d: any) => {
              if (!d || typeof d !== "object") return d;
              const { lastFour: _lf, last_four: _lf2, ...rest } = d;
              return rest;
            }),
          } : {}),
        }
      : rawPlan;
    json(res, 200, sanitized);
  });
  const said = (req: IncomingMessage, action: string, r: any) => { C.log(who(req), action, null, `${r.invoice_number ?? r.quote_number} ${r.client_name} $${Number(r.amount_value ?? 0).toFixed(2)}`); return r; };
  on("POST", "/os/api/agent/invoices/make", async (req, res) => json(res, 200, said(req, "invoices.make", await (await fin()).makeInvoice(await body(req, 500_000), who(req)))));
  on("POST", "/os/api/agent/invoices/:ref/remake", async (req, res, _u, [ref]) => json(res, 200, said(req, "invoices.remake", await (await fin()).remakeInvoice(decodeURIComponent(ref), await body(req, 500_000), who(req)))));
  on("GET", "/os/api/agent/quotes", async (_q, res, u) => json(res, 200, (await fin()).quotes({ status: u.searchParams.get("status") ?? undefined })));
  on("POST", "/os/api/agent/quotes", async (req, res) => json(res, 200, said(req, "quotes.make", await (await fin()).makeQuote(await body(req, 500_000), who(req)))));
  on("POST", "/os/api/agent/quotes/add", async (req, res) => json(res, 200, said(req, "quotes.add", (await fin()).addQuote(await body(req, 500_000), who(req)))));
  on("GET", "/os/api/agent/quotes/:ref", async (_q, res, _u, [ref]) => json(res, 200, (await fin()).quote(decodeURIComponent(ref))));
  on("PATCH", "/os/api/agent/quotes/:ref", async (req, res, _u, [ref]) => json(res, 200, said(req, "quotes.update", (await fin()).updateQuote(decodeURIComponent(ref), await body(req), who(req)))));
  on("POST", "/os/api/agent/quotes/:ref/remake", async (req, res, _u, [ref]) => json(res, 200, said(req, "quotes.remake", await (await fin()).remakeQuote(decodeURIComponent(ref), await body(req, 500_000), who(req)))));
  on("POST", "/os/api/agent/quotes/:ref/invoice", async (req, res, _u, [ref]) => json(res, 200, said(req, "quotes.invoice", await (await fin()).invoiceFromQuote(decodeURIComponent(ref), await body(req, 500_000), who(req)))));

  // PDF forms: read and fill (a new file, never over one; signed PDFs refused; no signing, no certificates)
  const pdfForms = () => import("../src/office/pdf/agentform.ts"); // pdf-lib and pdf.js load only when a form is asked for
  const checkPdfScope = (g: aiAccess.AiGrant, target: { path?: unknown; project?: unknown; outputs?: unknown; to?: unknown }) => {
    if (g.scopes === null) return;
    if (target.outputs === true || target.outputs === "true" || target.outputs === "1" || target.to === "outputs") {
      throw bad("Scoped AI connections cannot access crew Outputs folders.", 403);
    }
    const rawPath = typeof target.path === "string" ? target.path.trim().replace(/^[/\\]+/, "") : "";
    const hasProject = target.project !== undefined && target.project !== null && String(target.project).trim() !== "";
    const isProjectTarget = hasProject || rawPath.startsWith("~");
    if (isProjectTarget) {
      if (!g.scopes.includes("projects")) throw bad("This AI connection needs Projects access to use project PDFs.", 403);
    } else if (!g.scopes.includes("library")) {
      throw bad("This AI connection needs Library access to use Library PDFs.", 403);
    }
  };
  const checkResolvedPdfScope = (g: aiAccess.AiGrant, src: office.AgentPdf) => {
    if (g.scopes === null) return;
    if (src.outputs !== null) throw bad("Scoped AI connections cannot access crew Outputs folders.", 403);
    const loc = src.loc ?? "";
    const isProjectLoc = loc.startsWith("file:p:") || /^lib:\/?~/.test(loc);
    if (isProjectLoc) {
      if (!g.scopes.includes("projects")) throw bad("This AI connection needs Projects access to use project PDFs.", 403);
    } else if (!g.scopes.includes("library")) {
      throw bad("This AI connection needs Library access to use Library PDFs.", 403);
    }
  };
  on("GET", "/os/api/agent/pdf/fields", async (req, res, u) => {
    const g = ensureLive(req);
    const target = { path: u.searchParams.get("path"), project: u.searchParams.get("project"), outputs: u.searchParams.get("outputs") };
    checkPdfScope(g, target);
    const src = office.agentPdf(who(req), target);
    checkResolvedPdfScope(g, src);
    const r = await (await pdfForms()).describeForm(new Uint8Array(src.buf));
    json(res, 200, { file: { name: src.name, where: src.where }, ...r });
  });
  on("POST", "/os/api/agent/pdf/fill", async (req, res) => {
    const b = (await body(req, 2_000_000)) ?? {};
    const g0 = ensureLive(req);
    checkPdfScope(g0, b);
    if (!b.values || typeof b.values !== "object" || Array.isArray(b.values)) throw bad("give values: an object of field name → value (pdf.fields lists the names)");
    const src = office.agentPdf(who(req), b);
    checkResolvedPdfScope(g0, src);
    if (src.buf.length > PDF_EDIT_MAX) throw bad(`that PDF is over ${PDF_EDIT_MAX / 1024 / 1024} MB, the most the OS fills`, 413);
    const r = await (await pdfForms()).fillFile(new Uint8Array(src.buf), b.values, { flatten: b.flatten === true, producer: PRODUCT });
    if (!r.bytes) return json(res, 200, { written: null, note: "Nothing was set, so no file was written.", set: r.set, refused: r.refused, calculated: r.calculated, warnings: r.warnings });
    const gLive = ensureLive(req);
    checkResolvedPdfScope(gLive, src);
    const name = typeof b.name === "string" && b.name.trim() ? (/\.pdf$/i.test(b.name.trim()) ? b.name.trim() : `${b.name.trim()}.pdf`) : `${src.name.replace(/\.pdf$/i, "")} (filled).pdf`;
    const out = office.agentPdfWrite(who(req), src, name, Buffer.from(r.bytes), b.to === "outputs" ? "outputs" : "next", { allowOutputsFallback: gLive.scopes === null });
    C.log(who(req), "pdf.fill", null, `filled ${r.set.length} field${r.set.length === 1 ? "" : "s"} of ${src.name} into ${out.where}/${out.name}${r.refused.length ? ` (${r.refused.length} refused)` : ""}`);
    json(res, 200, { written: { name: out.name, where: out.where, path: out.path }, set: r.set, refused: r.refused, calculated: r.calculated, warnings: r.warnings, xfa: r.xfa, flattened: b.flatten === true });
  });

  on("POST", "/os/api/agent/pdf/prepare", async (req, res) => {
    const b = (await body(req, 100_000)) ?? {};
    const g0 = ensureLive(req);
    checkPdfScope(g0, b);
    const src = office.agentPdf(who(req), b);
    checkResolvedPdfScope(g0, src);
    if (src.buf.length > PDF_EDIT_MAX) throw bad(`that PDF is over ${PDF_EDIT_MAX / 1024 / 1024} MB, the most the OS makes fillable`, 413);
    const r = await (await pdfForms()).prepareFile(new Uint8Array(src.buf), { producer: PRODUCT });
    if (!r.bytes) return json(res, 200, { written: null, fields: [], scanned: r.scanned.map((p) => p + 1), notes: r.notes });
    const gLive = ensureLive(req);
    checkResolvedPdfScope(gLive, src);
    const name = typeof b.name === "string" && b.name.trim() ? (/\.pdf$/i.test(b.name.trim()) ? b.name.trim() : `${b.name.trim()}.pdf`) : `${src.name.replace(/\.pdf$/i, "")} (fillable).pdf`;
    const out = office.agentPdfWrite(who(req), src, name, Buffer.from(r.bytes), b.to === "outputs" ? "outputs" : "next", { allowOutputsFallback: gLive.scopes === null });
    C.log(who(req), "pdf.prepare", null, `made ${r.fields.length} field${r.fields.length === 1 ? "" : "s"} in a fillable copy of ${src.name}: ${out.where}/${out.name}`);
    json(res, 200, { written: { name: out.name, where: out.where, path: out.path }, fields: r.fields.map((f) => ({ name: f.name, type: f.kind === "check" ? "checkbox" : "text", ...(f.kind === "comb" ? { comb: true, maxLength: f.cells } : {}), label: f.label, page: f.page + 1, rect: f.rect.map((v) => Math.round(v * 10) / 10) })), scanned: r.scanned.map((p) => p + 1), notes: r.notes });
  });

  // Images: Studio's Google engine, filed as the agent's own (server/studio.ts agentMake)
  on("GET", "/os/api/agent/images", (req, res) => json(res, 200, studio.agentList(who(req))));
  on("GET", "/os/api/agent/images/:id", (req, res, _u, [id]) => json(res, 200, studio.agentGet(id, who(req))));
  on("POST", "/os/api/agent/images", async (req, res) => {
    const b = (await body(req, 100_000)) ?? {};
    const g = ensureLive(req);
    if (g.scopes !== null && Array.isArray(b.refs) && b.refs.length > 0) {
      for (const r of b.refs) {
        const ref = typeof r === "string" ? r.trim().replace(/^[/\\]+/, "") : "";
        if (ref.startsWith("~")) {
          if (!g.scopes.includes("projects")) throw bad("This AI connection needs Projects access to use project reference images.", 403);
        } else if (!g.scopes.includes("library")) {
          throw bad("This AI connection needs Library access to use Library reference images.", 403);
        }
      }
    }
    const j = studio.agentMake(b, who(req));
    C.log(who(req), "images.make", null, `asked Google for ${j.count === 1 ? "an image" : `${j.count} images`} into ${j.folder}: “${j.prompt.length > 80 ? `${j.prompt.slice(0, 79)}…` : j.prompt}”`);
    json(res, 200, j);
  });

  // Image Tools: the image is a Library path in JSON, or the body itself with everything else in the query
  on("GET", "/os/api/agent/image-tools", async (_q, res) => json(res, 200, await imageTools.status()));
  on("POST", "/os/api/agent/image-tools/:op", async (req, res, u, [op]) => {
    if (!imageTools.isOp(op)) throw bad("unknown tool: remove-bg, resize, compress or vectorize", 404);
    const sent = !/^application\/json\b/i.test(req.headers["content-type"] ?? "");
    const input = sent ? Object.fromEntries(u.searchParams) : (await body(req, 100_000)) ?? {};
    const g = ensureLive(req);
    // an outside AI's connection reaches only the files its permissions cover, to read and to save
    const allow = (path: string) => {
      if (g.scopes === null) return;
      const need = path.startsWith("~") ? "projects" : "library";
      if (!g.scopes.includes(need)) throw bad(`This AI connection needs ${need === "projects" ? "Projects" : "Library"} access for that.`, 403);
    };
    const { tool, label, ...r } = await imageTools.run(op, input, who(req), { body: sent ? req : undefined, allow, live: () => ensureLive(req) });
    C.log(who(req), tool, null, `${label} ${r.from ?? "an image"} into ${r.path}`);
    json(res, 200, r);
  });

  // Voice: Studio → Voice takes through the OS's xAI key, filed as the agent's own, inside a day's characters
  // (server/tts.ts agentSpeak). The log has who, how many characters, the cost and where it went; never the text.
  on("GET", "/os/api/agent/voice", async (req, res) => json(res, 200, await tts.agentList(who(req))));
  on("POST", "/os/api/agent/voice", async (req, res) => {
    const b = (await body(req, 200_000)) ?? {};
    try {
      const r = await tts.agentSpeak(b, who(req));
      const cost = r.via === "xai-oauth" ? "on the xAI sign-in" : r.usd < 0.005 ? "under $0.01" : `about $${r.usd.toFixed(2)}`;
      C.log(who(req), "voice.speak", null, `made a voice take into ${r.path}: ${r.chars.toLocaleString("en-US")} characters, ${r.voice}, ${cost}`);
      json(res, 200, r);
    } catch (e: any) {
      if (e?.billed) C.log(who(req), "voice.speak", null, `a ${e.billed.toLocaleString("en-US")}-character voice take failed after xAI was asked (${String(e.message).slice(0, 160)})`);
      throw e;
    }
  });

  // Library
  on("GET", "/os/api/agent/library", async (_q, res, u) => {
    const path = u.searchParams.get("path") ?? "", tag = u.searchParams.get("tag") || undefined;
    const files = await library.list(path, tag ? { recursive: true, tag } : {});
    json(res, 200, { path, folders: tag ? [] : await subfolders(path), files: files.map((a) => ({ path: a.path, name: a.name, type: a.type, size: a.size, mtime: a.mtime, agent: a.agent, readOnly: a.readOnly, tags: a.meta?.tags ?? [] })) });
  });
  on("GET", "/os/api/agent/library/tags", (_q, res) => json(res, 200, { tags: library.allTags() }));
  on("POST", "/os/api/agent/library/tags", async (req, res) => {
    const b = await body(req);
    if (typeof b?.path !== "string" || !b.path) throw bad("say which file: path (from library.list)");
    const r = library.addTags(b.path, b.tags);
    C.log(who(req), "library.tag", null, `tagged ${r.path}: ${r.tags.join(", ")}`);
    json(res, 200, r);
  });
  on("POST", "/os/api/agent/library/upload", async (req, res, u) => {
    const folder = u.searchParams.get("folder") ?? "", name = u.searchParams.get("name") ?? "";
    if (!name) throw bad("say what to call the file: ?name=");
    if (Number(req.headers["content-length"] ?? 0) > UPLOAD_MAX) throw bad("that file is over 4 GB", 413);
    const r = await library.upload(folder, name, req, () => ensureLive(req), UPLOAD_MAX);
    C.log(who(req), "library.upload", null, `put ${r.path} in the Library`);
    json(res, 200, { path: r.path, type: r.type, size: r.size });
  });
  on("POST", "/os/api/agent/library/folders", async (req, res) => {
    const b = await body(req);
    if (typeof b?.name !== "string" || !b.name.trim()) throw bad("name the folder");
    const path = library.makeFolder(typeof b.parent === "string" ? b.parent : "", b.name);
    C.log(who(req), "library.mkdir", null, `made Library folder ${path}`);
    json(res, 200, { path });
  });
}

export const action = (name: string) => ACTIONS.get(name);
