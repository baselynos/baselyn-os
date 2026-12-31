// Bruce Works OS — local server: JSON API, asset streaming, terminal WebSockets, and the built UI.
// (Or whoever's OS the config says it is: server/instance.ts.)
import "./seal.ts"; // FIRST: the core's secrets leave process.env before anything else loads (server/seal.ts)
import "./boot-gate.ts"; // SECOND: a Catalog change stopped part-way is put back, or the OS doesn't start (server/boot-gate.ts)
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { gzipSync } from "node:zlib";
import { WebSocketServer } from "ws";
import { config, expand, ROOT, DATA } from "./config.ts";
import * as inst from "./instance.ts";
import * as skin from "./skin.ts";
import * as timers from "./timers.ts";
import * as features from "./features.ts";
import { httpBindHost } from "./desktop-line-keys.ts";
import { firstOpen } from "./first-open.ts";
import * as people from "./people.ts"; // who's signed in: the owner token, or a team space's people (owner / viewer)
import * as financeLock from "./finance-lock.ts";
import * as mira from "./mira.ts";
import * as studio from "./studio.ts";
import * as spotify from "./spotify.ts";
import * as tts from "./tts.ts";
import * as songs from "./songs.ts"; // Studio → Songs: ACE-Step on Helios
import * as video from "./video.ts"; // Studio → Video: ComfyUI on Helios (free) and Higgsfield (paid, capped)
import * as signins from "./signins.ts"; // Settings → Sign-ins; its check loop starts on import
import * as tools from "./image-tools.ts";
import * as motion from "./motion.ts";
import * as library from "./library.ts";
import * as help from "./help.ts"; // the Help view's how-to videos
import * as content from "./content.ts";
import { ContentError, DESTS, listProject } from "./content-files.ts";
import { handleShare } from "./share.ts";
import * as talk from "./talk.ts";
import * as digest from "./digest.ts";
import * as ideas from "./ideas.ts";
import * as unfurl from "./unfurl.ts";
import * as boards from "./boards.ts";
import * as xq from "./x.ts";
import * as decks from "./decks.ts";
import * as slideImport from "./slide-import.ts";
import * as ig from "./instagram.ts";
import { fileCrc32, writeZip, zipLength, type ZipEntry } from "./zip.ts";
import { installedHelpers, thinkers } from "./ai.ts";
import { thumbAbs } from "./library.ts";
import * as files from "./files.ts";
import * as pty from "./pty.ts";
import * as comms from "./comms.ts";
import { forwardWords } from "../src/lib/forward-view.ts";
import { markOwnerFiles, rememberChatUpload, verifiedWebForward } from "./chat-files.ts";
import * as stepPictures from "./step-pictures.ts";
import { aggregateCalendar, calendarRequest, savedImports, setGoogleAliases } from "./atlas-calendar.ts";
import { registerBlockedPaths } from "./blocked.ts";
import { registerCalendarCheckoffs } from "./calendar-checkoffs.ts";
import { SERVER_ADDONS } from "../addons/server.ts"; // the add-ons on this branch (addons/README.md); none on main
import * as layout from "./layout.ts";
import { rangeOf, civil, pacificDay } from "../src/lib/calendar.ts";
import * as crewRuntime from "./crew-runtime.ts";
import * as chatNote from "./chat-note.ts";
import * as projectNote from "./project-note.ts";
import * as browser from "./browser.ts";
import * as agentBrowser from "./agent-browser.ts";
import * as vault from "./vault.ts";
import * as services from "./services.ts";
import * as vpsTraffic from "./vps-traffic.ts";
import * as recap from "./recap.ts";
import * as usage from "./usage.ts";
import * as aiSpend from "./ai-spend.ts";
import * as connect from "./connect.ts";
import * as projectAi from "./project-ai.ts";
import * as projectAiDoor from "./project-ai-mcp.ts";
import * as projectSecurity from "./project-security.ts";
import * as workers from "./workers.ts";
import * as usageDevices from "./usage-devices.ts";
import { holdsPrivateReplyLine, holdsSecretLine, SECRET_NOT_CHAT } from "../src/lib/secret-line.ts"; // a /secret line never becomes chat
import * as rooms from "./rooms.ts";
import * as connectors from "./connectors.ts";
import * as shareAddresses from "./share-addresses.ts";
import * as sharePreviews from "./share-previews.ts";
import { hostOf, hostText } from "./host-name.ts";
import { readRepoFile } from "./agent-docs.ts";
import * as crew from "./crew-search.ts";
import * as jot from "./jot.ts";
import * as pages from "./pages.ts";
import * as pagesImport from "./pages-import.ts";
import * as pagesSchool from "./pages-school.ts"; // School's classes and assignments as databases in Pages
import * as pagesMusic from "./pages-music.ts"; // Music's songs as the Songs database in Pages
import * as schedules from "./schedules.ts";
import * as review from "./review.ts"; // Command → Overnight review: the morning's read-only checks
import * as skills from "./skills.ts"; // Crew → Skills: each agent's skills and their use (read-only)
import * as scheduleActions from "./schedule-actions.ts"; // Crew → Schedules' buttons: Hermes' own cron commands
import * as approvals from "./approvals.ts";
import * as chatApprovals from "./chat-approvals.ts";
import * as notify from "./notify.ts";
import "./watch.ts"; // cron runs, a stalled ticker, the Hermes gateway → notify()
import "./crew-live.ts"; // an open Crew chat hears each step Hermes saves, about a second later (notify stream)
import { serve as serveChats } from "./hermes-mirror.ts"; // the agents' own databases, read on a thread of their own
import * as crewList from "./crew-list.ts"; // every agent's chats in one list, each with its newest words
import * as chatMarks from "./chat-marks.ts"; // the Crew list's marks: needs you, working, new reply, done, pinned
import * as youtube from "./youtube.ts";
import * as watchForMe from "./watch-for-me.ts";
import * as music from "./music.ts"; // songs from YouTube as tagged MP3s (the `music` feature)
import { keepPieces, provePacked, uiFile } from "./ui-files.ts";
import * as projects from "./projects.ts";
import { look as lookAtShares } from "./share-fs.ts";
import * as checks from "./checks.ts";
import * as collab from "./project-collab.ts";
import * as projectSites from "./project-sites.ts";
import * as shelf from "./project-shelf.ts";
import * as projectBuilds from "./project-builds.ts";
import * as projectGive from "./project-give.ts";
import "./project-billing.ts"; // quotes and invoices on a project's share link (it hands project-collab.ts its provider)
import * as connected from "./connected-projects.ts";
import * as messages from "./messages.ts"; // Messages: sealed person-to-person chat with another owner's OS (docs/MESSAGES.md)
import { linkedLoc } from "../src/lib/office.ts";
import * as office from "./office.ts";
import * as officeSign from "./office-sign.ts";
import * as officeVoice from "./office-voice.ts"; // dictation in Documents, through the OS's Whisper service
import * as speech from "./speech.ts"; // voice mode: Crew replies read aloud by the local voice service
import * as chatComplete from "./chat-complete.ts"; // chat autocomplete: grey words in the Crew message box (off until switched on)
import * as officeHelper from "./office-helper.ts"; // the helper panel in Documents
import * as officeAiCheck from "./office-aicheck.ts"; // AI check in Documents (Winston AI)
import * as officeSheetHelper from "./office-sheet-helper.ts"; // the helper panel in Spreadsheets
import * as officePdfHelper from "./office-pdf-helper.ts"; // the helper panel in the PDF editor
import * as officeCac from "./office-cac.ts"; // signing with a CAC on the owner's Mac, through the OS Signer helper (deploy/mac-signer)
import * as preview from "./preview.ts";
import "./agent-files.ts"; // hourly Skills/Memory/Outputs sync to the NAS agents folder
import * as schoolRoutes from "./school-routes.ts"; // School (Canvas): its routes and sync loop; the work is in server/school.ts
import { registerEssays } from "./school-essays-routes.ts"; // School → Essays: private append-only essay drafts + Winston check
import * as family from "./family.ts"; // the Family view: the Family and Bruce Works calendars through Mira's Google sign-in, Otto's ideas, Accept
import * as spaces from "./spaces.ts"; // Settings → Spaces: which tabs each space shows, and the standard name for uploads
import * as familySync from "./family-sync.ts"; // a family member's copy of the Family month (Kira OS): send it, pull answers back
import * as kitchen from "./kitchen.ts"; // Family → Kitchen: the week's dinners, the shopping list, the budget (plain rules, no agent)
import * as kitchenAgent from "./kitchen-agent.ts"; // the household agent's look at Kitchen: read only
import * as kitchenAsks from "./kitchen-asks.ts"; // the shopping list, when a person asks the household agent (config family.listAsks)
import { relayTrusted as familyRelayTrusted, syncTrusted as familyCopyTrusted } from "./family-copy.ts";
import * as channels from "./channels.ts"; // Crew → Channels: sections, channels, posts and linked chats; agents post in through the agent API
import * as asks from "./asks.ts"; // asks: an agent's "go?" or question for the owner, with a phone ping; answered in Command → Needs you
import * as secretAsks from "./secret-asks.ts"; // the secret card: an agent asks for a key, the owner gives it privately
import * as agentRoutes from "./agent-routes.ts"; // the agent API's catalog (GET /os/api/agent/actions) and its build-never-destroy routes; scripts/bwos + bwos-mcp read it
import * as memory from "./memory.ts";
import * as aiAccess from "./ai-access.ts";
import * as mcpOAuth from "./mcp-oauth.ts";
import * as mcpHttp from "./mcp-http.ts";
import { AI_ACCESS_PRESETS, AI_SCOPES } from "../src/lib/ai-scopes.ts";
import * as updates from "./updates.ts"; // owner-initiated OS updates (Settings → Updates)
import { designSkin, setPhoneDefault } from "./skin-studio.ts";
import * as catalog from "./catalog.ts"; // zero-hosting Add-ons & Skins catalog (Settings → Add-ons & Skins)
import { ownerError, ownerFailure } from "./owner-words.ts"; // what those two screens may show of a failure
import * as onboarding from "./onboarding.ts"; // first-run tactile setup walkthrough (server/onboarding.ts)
import * as desktopLine from "./desktop-line.ts";
import { openDoc, openMedia, readDoc } from "./media.ts";
import { currentPhoneLine, switchPhoneLine } from "./phone-line.ts";
import * as spokenNames from "./spoken-names.ts"; // names to spell right (voice typing, calls)
import * as realtimeVoice from "./realtime-voice.ts"; // Duplex Live Voice bridge (xAI Grok Realtime + OpenAI Realtime, BYOK)

// BWOS_DIST: tests point the built UI at a folder of their own (and get it served without NODE_ENV=production)
const DIST = process.env.BWOS_DIST ? expand(process.env.BWOS_DIST) : join(ROOT, "dist");
const KEPT_PIECES = join(DATA, "ui-pieces", "files"); // the builds before this one, for windows still open (server/ui-files.ts)
const PROD = process.env.NODE_ENV === "production";
const SERVE_UI = PROD || !!process.env.BWOS_DIST;
setGoogleAliases(config.calendar.google); // Calendar's Google accounts (config calendar.google)
// Finance opens (and seeds) its database when it loads, so it loads the first time a Finance route is reached: a host
// with Finance switched off never opens it (the feature gate answers those routes before they get here).
type Finance = typeof import("./finance.ts");
let financeMod: Promise<Finance> | null = null;
const fin = () => (financeMod ??= import("./finance.ts").catch((e) => { financeMod = null; throw e; }));
// Where the OS makes documents, its check for ones made outside it runs without Finance being opened first
if (config.finance.documentStudio) setTimeout(() => void fin().catch(() => {}), 30_000).unref();

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".avif": "image/avif", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff",
  ".webmanifest": "application/manifest+json", ".mp4": "video/mp4", ".vtt": "text/vtt; charset=utf-8", ".mov": "video/quicktime", ".webm": "video/webm",
  ".m4v": "video/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac", ".weba": "audio/webm", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".pdf": "application/pdf",
  ".md": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".heic": "image/heic",
  ".mjs": "text/javascript", ".wasm": "application/wasm", // pdf.js's run-time parts (public/pdfjs, Office's PDF viewer)
};

// ── Security: loopback-only by default; token cookie when exposed on the LAN (e.g. hosted on the Mira VM) ──
// (the Vite dev server's port too: 5173, or BWOS_DEV_PORT when a second checkout runs its own beside it)
const DEV_PORT = Number(process.env.BWOS_DEV_PORT) || 5173;
// every name read one way (server/host-name.ts): lower case, a trailing dot let go, the port kept as written
const HOSTS = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`, "127.0.0.1:5173", "localhost:5173", `127.0.0.1:${DEV_PORT}`, `localhost:${DEV_PORT}`, ...config.allowedHosts]
  .map(hostText).filter((h): h is string => !!h));
const stripDefaultHttpsPort = (h: string | null) => (h ? h.replace(/:443$/, "") : null);
const MCP_PUBLIC_HOST = config.mcp.publicUrl ? stripDefaultHttpsPort(hostText(new URL(config.mcp.publicUrl).host)) : null;
/** A public Remote MCP bridge host: answers ONLY /mcp, /os/mcp, and /os/oauth/* (404 for the rest of the OS). */
const mcpOnly = (host: string | null) => !!host && !!MCP_PUBLIC_HOST && stripDefaultHttpsPort(host) === MCP_PUBLIC_HOST;
const knownName = (host: string | null) => !!host && !mcpOnly(host) && HOSTS.has(host);

// Synthetic internal dispatch grants (used by server/mcp-http.ts so tools/call runs in-process without loopback HTTP).
const syntheticGrants = new WeakMap<IncomingMessage, aiAccess.AiGrant>();
const syntheticRechecks = new WeakMap<IncomingMessage, () => aiAccess.AiGrant | null>();

function recheckGrant(req: IncomingMessage): aiAccess.AiGrant {
  const pathname = new URL(req.url ?? "/", "http://x").pathname;
  const method = req.method ?? "POST";
  const synthCheck = syntheticRechecks.get(req);
  const live = synthCheck ? synthCheck() : grantOf(req, false, { recordUse: false });
  if (!live || !aiAccess.grantAllows(live, method, pathname)) {
    throw Object.assign(new Error("This AI connection does not have access to that area."), { code: 403 });
  }
  if (synthCheck) syntheticGrants.set(req, live);
  return live;
}

function grantOf(
  req: IncomingMessage,
  mcpBridgeOnly = false,
  opts: { recordUse?: boolean; mcpResource?: string } = {},
): aiAccess.AiGrant | null {
  const synth = syntheticGrants.get(req);
  if (synth) return synth;
  const m = (req.headers.authorization ?? "").match(/^Bearer\s+(\S+)$/);
  if (!m) return null;
  const tok = m[1];
  const recordUse = opts.recordUse !== false;
  // On non-bridge hosts, check legacy env agent keys first so existing keys never conflict with scoped key prefixes.
  if (!mcpBridgeOnly) {
    for (const [key, agent] of config.agentKeys) {
      const a = Buffer.from(tok), b = Buffer.from(key);
      if (a.length === b.length && timingSafeEqual(a, b)) return { kind: "env", id: null, agent, label: agent, scopes: null, mode: "write", resource: null };
    }
  }
  if (aiAccess.isScopedKey(tok)) return aiAccess.grantForKey(tok, recordUse);
  // OAuth access tokens (bwo_...) are strictly bound to their MCP resource (/mcp or /os/mcp); never accepted on REST.
  if (opts.mcpResource && mcpOAuth.isOAuthToken(tok)) {
    return mcpOAuth.grantForAccessToken(tok, opts.mcpResource, recordUse);
  }
  // On a public MCP-bridge-only host, NEVER accept connected-computer keys.
  if (mcpBridgeOnly) return null;
  const c = connect.computerFor(tok, recordUse);
  if (c) return { kind: "computer", id: null, agent: c.agent, label: c.label, scopes: null, mode: "write", resource: null };
  return null;
}

// Agents (Mira, Otto…) call /os/api/agent/* with "Authorization: Bearer <agent key>" — never the UI routes.
function agentOf(req: IncomingMessage): string | null {
  return grantOf(req, false, { recordUse: false })?.agent ?? null;
}
const tokenOk = (req: IncomingMessage) => people.personOf(req) !== null;
/** Who's signed in, for the UI: name, role, and whether this OS is a team space (a family sign-in doesn't make it one). */
const meOf = (req: IncomingMessage) => {
  const who = people.personOf(req) ?? { name: "owner", role: "owner" as const };
  return { name: who.name, role: who.role, team: people.teamSpace(), ...(who.role === "family" ? { shared: people.familyShares() } : {}) };
};

/** A computer that renders for this OS (server/workers.ts): which key it came with. An agent key from the env file, or a
 *  connected computer's own (with the name it was connected under). Never the owner's cookie. */
function workerOf(req: IncomingMessage): { principal: string; label: string | null } | null {
  const m = (req.headers.authorization ?? "").match(/^Bearer\s+(\S+)$/);
  if (!m) return null;
  for (const [key, agent] of config.agentKeys) {
    const a = Buffer.from(m[1]), b = Buffer.from(key);
    if (a.length === b.length && timingSafeEqual(a, b)) return { principal: `agent:${agent}:${workers.keyPrint(key)}`, label: null };
  }
  const c = connect.computerFor(m[1]);
  return c ? { principal: `computer:${c.id}`, label: c.label } : null;
}

/** A request path written plainly: what it says is where it goes. One with dot segments, encoded dots or backslashes is
 *  refused before anything else, since the router cleans those up: "/os/api/agent/../music" would pass as an agent route
 *  and land on an owner route (Codex review, 2026-11-03). */
export function plainPath(rawUrl: string | undefined) {
  const raw = (rawUrl ?? "/").split("?")[0];
  // the URL parser turns "..", "%2e%2e" and "\\" into a different path; an encoded "/" or "\\" it leaves alone (and ids
  // in some routes carry them), so a path that comes out the same as it went in is plain
  return raw === new URL(rawUrl ?? "/", "http://x").pathname;
}
/** A request that a previewed site's page made (server/project-sites.ts): its Origin or Referer is a site-preview
 *  address. A previewed site gets nothing from the OS, signed in or not. Where the owner has put site previews under
 *  the OS's own domain (projects.siteAddressesSameDomain: a browser then sends the OS's sign-in cookie along with what
 *  a site's page asks for), also anything a neighbouring page asks for here, other than a page being opened, without
 *  saying who it is. */
function siteBorn(req: IncomingMessage) {
  if (!config.projects.siteAddresses.length) return false;
  if (projectSites.fromSite(req)) return true;
  // ("null" is what a browser says for a page that won't say: the same as saying nothing)
  const origin = req.headers.origin === "null" ? "" : req.headers.origin;
  return config.projects.siteSameDomain && req.headers["sec-fetch-site"] === "same-site" && req.headers["sec-fetch-mode"] !== "navigate"
    && !origin && !req.headers.referer;
}
/** Did this OS's own page (or the address bar) ask? A browser says where a request came from (Sec-Fetch-Site): the same
 *  address, or nowhere (typed, a bookmark). Anything else that says so is another site sending the browser here. A
 *  client that doesn't say (not a browser, or an old one) is taken as before. For the few GETs that do something. */
const ownAsk = (req: IncomingMessage) => {
  const from = req.headers["sec-fetch-site"];
  if (from !== undefined) return from === "same-origin" || from === "none";
  // a browser too old to say: where it still names the page that asked (Origin, Referer), that page must be this OS's own
  const named = [req.headers.origin, req.headers.referer].filter((v): v is string => typeof v === "string" && v !== "");
  return named.every((v) => knownName(URL.parse(v)?.host.toLowerCase() ?? null));
};
function trusted(req: IncomingMessage, mutating: boolean) {
  const host = hostOf(req);
  if (!knownName(host)) return false; // blocks DNS-rebinding and unknown vhosts
  if (!plainPath(req.url) || collab.isBridgeCredential(req)) return false;
  // the path the router will use decides who may use it (never the raw one)
  const path = new URL(req.url ?? "/", "http://x").pathname;
  // the household agent's look at Kitchen takes an env agent key only, checked before the general agent lookup: a
  // connected computer's key is refused here without being looked up, so a refused call writes nothing (connect.ts
  // records a computer's last use; review 11-29). The handler then lets only the household agent read.
  if (path === kitchenAgent.PATH || path === kitchenAsks.PATH) return kitchenAgent.keyed(req);
  if (path.startsWith("/os/api/agent/")) {
    const grant = grantOf(req, false, { recordUse: false });
    if (!grant || !aiAccess.grantAllows(grant, req.method ?? "GET", path)) return false;
    grantOf(req, false, { recordUse: true });
    return true;
  }
  // a computer that renders for this OS: its bearer key opens /os/api/worker/* and nothing else it didn't have already
  if (path.startsWith("/os/api/worker/")) return workerOf(req) !== null;
  // the OS Signer on the owner's Mac: a paired device secret opens /os/api/signer/* and nothing else (server/office-cac.ts)
  if (path.startsWith("/os/api/signer/")) return officeCac.signerTrusted(req, path);
  // on a family copy (Kira OS), the owner's OS's own key opens its two sync routes and nothing else (server/family-copy.ts)
  if (path.startsWith("/os/api/family-sync/")) return familyCopyTrusted(req);
  // the notes relay (a script with no agent in it, family-hq): its own key opens /os/api/family-notes/* and nothing else
  if (path.startsWith("/os/api/family-notes/")) return familyRelayTrusted(req);
  // a phone's Jot share key (iPhone Shortcut) opens exactly one door: adding a clip. Never the cookie routes.
  if (new URL(req.url ?? "/", "http://x").pathname === "/os/api/jot/share") return jot.keyFrom(req) !== null;
  const who = people.personOf(req);
  if (!who) return false;
  // a viewer (a team space's view-only sign-in) reads, never writes; a caller works their own call list. Each only what
  // server/people.ts lists: everything else is refused, whatever the area
  if (!people.may(who, req.method ?? "GET", path)) return false;
  if (mutating) {
    const origin = req.headers.origin;
    if (!origin) return req.headers["sec-fetch-site"] !== "cross-site";
    try { return hostText(new URL(origin).host) === host; } catch { return false; }
  }
  return true;
}

// ── Helpers ─────────────────────────────────────────────
/** An error's HTTP status: its own when it carries one (ContentError, fail(): 400–599), 504 for a timeout, else
 *  `fallback`. A DOMException's numeric code is no HTTP status: a fetch that timed out has code 23, and passing that to
 *  writeHead threw inside the catch-all and took the whole OS down (2026-11-03, while the NAS was stalled). */
const statusOf = (e: any, fallback = 400): number =>
  Number.isInteger(e?.code) && e.code >= 400 && e.code <= 599 ? e.code : e?.name === "TimeoutError" ? 504 : fallback;
// a big answer (a 1,000-song Music list is ~770 KB, the Songs database ~3 MB) goes gzipped to a browser that takes it:
// about an eighth the size on the wire, at level 1 a few milliseconds of work
const GZIP_OVER = 32 * 1024;
/** Does Accept-Encoding name gzip (and not with q=0)? Every browser does. */
const takesGzip = (header: string) => header.split(",").some((part) => {
  const [name, ...params] = part.trim().toLowerCase().split(";").map((x) => x.trim());
  const q = params.find((x) => x.startsWith("q="));
  return name === "gzip" && !(q && Number(q.slice(2)) === 0);
});
const json = (res: ServerResponse, code: number, body: unknown) => {
  const text: string | undefined = JSON.stringify(body);
  if (text && text.length > GZIP_OVER && takesGzip(String(res.req?.headers["accept-encoding"] ?? ""))) {
    const zipped = gzipSync(text, { level: 1 });
    res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store", "content-encoding": "gzip", vary: "accept-encoding", "content-length": zipped.length });
    return void res.end(zipped);
  }
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(text);
};

async function body(req: IncomingMessage, max = 1_000_000): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new Error("body too large"); chunks.push(c); }
  // Revalidate live agent credential after body arrival so an in-flight revoke/narrow takes effect before side effects.
  if (!syntheticGrants.has(req)) {
    const pathname = new URL(req.url ?? "/", "http://x").pathname;
    if (pathname.startsWith("/os/api/agent/")) {
      const live = grantOf(req, false, { recordUse: false });
      if (!live || !aiAccess.grantAllows(live, req.method ?? "POST", pathname)) {
        throw Object.assign(new Error("This AI connection does not have access to that area."), { code: 403 });
      }
    }
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

// User files (library / workspaces) are served sandboxed: an SVG or HTML asset must never run script on this origin.
const SANDBOX = { "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'", "x-content-type-options": "nosniff" };

function sendFile(req: IncomingMessage, res: ServerResponse, source: string | files.OpenedFile, cache = "no-cache", sandbox = false, headers: Record<string, string> = {}) {
  const file = typeof source === "string" ? null : source;
  const abs = typeof source === "string" ? source : source.real;
  const size = file?.size ?? statSync(abs).size;
  const type = headers["content-type"] ?? MIME[extname(abs).toLowerCase()] ?? "application/octet-stream";
  const extra = { ...(sandbox ? SANDBOX : {}), ...headers };
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range && size > 0) {
    const start = range[1] ? parseInt(range[1]) : Math.max(0, size - parseInt(range[2]));
    const end = range[1] && range[2] ? Math.min(parseInt(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) { res.writeHead(416, { "content-range": `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...extra, "content-type": type, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes", "cache-control": cache });
    return file ? file.stream(res, { start, end }) : createReadStream(abs, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...extra, "content-type": type, "content-length": size, "accept-ranges": "bytes", "cache-control": cache });
  // an opened file streams exactly the bytes measured when it was opened (a file that grows meanwhile can't run past
  // its Content-Length or a size cap checked on it)
  if (file) { if (size > 0) file.stream(res, { start: 0, end: size - 1 }); else res.end(); }
  else createReadStream(abs).pipe(res);
}

/** A checked, opened file (server/files.ts openReal), sandboxed; closed here unless its stream took it. */
function sendOpened(req: IncomingMessage, res: ServerResponse, file: files.OpenedFile, cache: string) {
  try { sendFile(req, res, file, cache, true); } finally { file.close(); }
}

/** The pages served whole (the shell, the sign-in page) are framed only by the OS itself: the rule the front door
 *  (deploy/vm/Caddyfile) already sends, for an OS reached on its own port with nothing in front. */
const OWN_FRAMES = { "content-security-policy": "frame-ancestors 'self'", "x-frame-options": "SAMEORIGIN" };
function loginPage(res: ServerResponse, failed = false) {
  res.writeHead(failed ? 401 : 200, { "content-type": "text/html; charset=utf-8", ...OWN_FRAMES });
  res.end(inst.loginHtml(failed));
}

// After a phone shares into Jot (Android share target): a moment of confirmation, then back into the app on Jot.
function sharedPage(res: ServerResponse, code: number, title: string, sub: string, back = "/?jot=clip") {
  res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'" });
  res.end(`<!doctype html><meta name=viewport content="width=device-width, initial-scale=1, viewport-fit=cover"><title>${title}</title>
${code < 300 ? `<meta http-equiv=refresh content="1;url=${back}">` : ""}<meta name=theme-color content="#101215">
<body style="margin:0;background:#15181C;color:#E8E4DA;font:16px system-ui;display:grid;place-items:center;height:100vh;height:100dvh;text-align:center">
<div style="display:grid;gap:8px;padding:24px"><h1 style="margin:0;font:700 24px/1.2 system-ui;color:${code < 300 ? "inherit" : "#e2675a"}">${title}</h1><div style="color:#B9BDC2">${sub}</div>
<a href="${back}" style="color:#FEB019;font:600 14px system-ui;margin-top:8px">Open Jot</a></div>`);
}
const htmlEsc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// ── Router ──────────────────────────────────────────────
type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
const routes: [string, RegExp, Handler][] = [];
const on = (method: string, pattern: string, h: Handler) =>
  routes.push([method, new RegExp("^" + pattern.replace(/:[a-z]+/g, "([^/]+)") + "$"), h]);

// loops: the background loops this server actually started (a switched-off area starts none of its own)
// who's signed in: the UI hides what a viewer can't do (server/people.ts refuses it either way)
on("GET", "/os/api/me", (req, res) => json(res, 200, meOf(req)));
on("GET", "/os/api/health", (_q, res) => json(res, 200, { ok: true, platform: process.platform, terminals: config.terminals && features.on("terminal"), host: config.host, loops: timers.list().map((l) => l.id) }));
on("GET", "/os/api/config", (_q, res) => json(res, 200, {
  financeOS: config.mira.financeOS, terminals: config.terminals && features.on("terminal"),
  workspaces: files.workspaces(), platform: process.platform, saveTo: config.studio.saveTo, links: config.links, httpsUrl: talk.httpsUrl,
  speech: speech.speechOn(), // a voice service to read Crew replies aloud with (voice mode, server/speech.ts)
  ...inst.payload(),
}));

// Feature switches (server/features.ts): what's on, what can be changed, and changing it. The owner's only, like
// approvals: not an /os/api/agent/* route, and a request carrying an Authorization header (an agent key) is refused.
const OWNER_ONLY = { error: `Agents can't see or change the feature switches. Only ${inst.OWNER} can.` };
const SIGNINS_OWNER = { error: `Agents can't see the sign-ins. Only ${inst.OWNER} can.` };
on("GET", "/os/api/features", (req, res) => (req.headers.authorization ? json(res, 403, OWNER_ONLY) : json(res, 200, features.state())));
// Sign-ins (server/signins.ts): which accounts this OS leans on are signed in, and Test for one. Owner only: agents never see them.
on("GET", "/os/api/signins", async (req, res, u) => (req.headers.authorization ? json(res, 403, SIGNINS_OWNER) : json(res, 200, await signins.list(req, u.searchParams.get("fresh") === "1"))));
// Connect a computer (server/connect.ts): the owner's own sign-in makes the setup command and takes a computer off.
// Never an agent key (no agent mints itself a way in), never a family, viewer or caller sign-in.
const connectOwner = (req: IncomingMessage, res: ServerResponse) => {
  if (!req.headers.authorization && people.personOf(req)?.role === "owner") return true;
  json(res, 403, { error: `Only ${inst.OWNER}'s own sign-in connects a computer.` });
  return false;
};
// Updates (server/updates.ts): check for core updates and run update.sh safely. Owner's browser sign-in only.
// These routes and the catalog's below answer a failure in words written for the owner, marked plain, or one fixed
// sentence with the details in the log only (server/owner-words.ts); never an error's own text.
const ownerSays = (res: ServerResponse, code: number, text: unknown, where: string) => json(res, code, ownerError(text, where));
const ownerRoute = (where: string, h: Handler): Handler => async (req, res, u, p) => {
  try { return await h(req, res, u, p); }
  catch (e) { if (!res.headersSent) json(res, e instanceof SyntaxError ? 400 : 500, ownerFailure(e, where)); }
};
const updatesOwner = (req: IncomingMessage, res: ServerResponse) => {
  if (!req.headers.authorization && people.personOf(req)?.role === "owner") return true;
  ownerSays(res, 403, `Only ${inst.OWNER}'s own sign-in checks or installs OS updates.`, "updates");
  return false;
};
on("GET", "/os/api/updates", ownerRoute("updates", async (req, res, u) => {
  if (!updatesOwner(req, res)) return;
  const fresh = u.searchParams.get("fresh") === "1";
  const auto = u.searchParams.get("auto") === "1";
  json(res, 200, await updates.status(fresh, auto));
}));
on("GET", "/os/api/updates/changelog", ownerRoute("updates", async (req, res) => {
  if (!updatesOwner(req, res)) return;
  json(res, 200, await updates.changelog());
}));
on("PUT", "/os/api/updates/track", ownerRoute("updates", async (req, res) => {
  if (!updatesOwner(req, res)) return;
  const b = (await body(req)) ?? {};
  const r = await updates.setTrack(b.track);
  if (!r.ok) return ownerSays(res, r.code, r.error, "updates");
  json(res, 200, r.status);
}));
on("POST", "/os/api/updates/run", ownerRoute("updates", async (req, res) => {
  if (!updatesOwner(req, res)) return;
  const r = await updates.start();
  if (!r.started) return ownerSays(res, r.code, r.error, "updates");
  json(res, 202, r);
}));
// Add-ons & Skins catalog (server/catalog.ts): browse/install/activate skins live, install add-ons with explicit consent. Owner only.
const catalogOwner = (req: IncomingMessage, res: ServerResponse) => {
  if (!req.headers.authorization && people.personOf(req)?.role === "owner") return true;
  ownerSays(res, 403, `Only ${inst.OWNER}'s own sign-in manages add-ons and skins.`, "catalog");
  return false;
};
/** Only the owner's own browser sign-in, on an OS with sign-in on, looks a setup over (templateOwner, below): anyone
 *  else the catalog shows gets each template's card from the catalog alone, with no plan worked out against this OS. */
const templateViewer = (req: IncomingMessage) => people.authOn() && !req.headers.authorization && people.personOf(req)?.role === "owner";
const viewFor = (req: IncomingMessage) => ({ templatePlans: templateViewer(req) });
const shownTo = <T extends { catalog: catalog.CatalogResponse }>(req: IncomingMessage, r: T): T => (templateViewer(req) ? r : { ...r, catalog: catalog.withoutPlans(r.catalog) });
on("GET", "/os/api/catalog", ownerRoute("catalog", async (req, res) => {
  if (!catalogOwner(req, res)) return;
  json(res, 200, await catalog.list(viewFor(req)));
}));
on("POST", "/os/api/catalog/studio/design", ownerRoute("catalog", async (req,res) => {
  if (!catalogOwner(req,res)) return;
  const b = await body(req,4096);
  try { json(res,200,await designSkin(b.prompt)); }
  catch { ownerSays(res,409,"Your AI helper couldn't suggest a skin.","catalog"); }
}));
on("POST", "/os/api/catalog/studio/default", ownerRoute("catalog", async (req,res) => {
  if (!catalogOwner(req,res)) return;
  const b = await body(req,4096);
  try { setPhoneDefault(b.skin); json(res,200,{ok:true}); }
  catch { ownerSays(res,400,"Couldn't save that skin.","catalog"); }
}));
on("POST", "/os/api/catalog/refresh", ownerRoute("catalog", async (req, res) => {
  if (!catalogOwner(req, res)) return;
  json(res, 200, await catalog.refresh(viewFor(req)));
}));
on("POST", "/os/api/catalog/skins/install", ownerRoute("catalog", async (req, res) => {
  if (!catalogOwner(req, res)) return;
  const b = (await body(req)) ?? {};
  const r = await catalog.installSkin(b.id, b.commit, b.sha256);
  if (!r.ok) return ownerSays(res, r.status, r.error, "catalog");
  json(res, 200, shownTo(req, r));
}));
on("POST", "/os/api/catalog/skins/activate", ownerRoute("catalog", async (req, res) => {
  if (!catalogOwner(req, res)) return;
  const b = (await body(req)) ?? {};
  const r = await catalog.activateSkin(b.id === undefined ? null : b.id);
  if (!r.ok) return ownerSays(res, r.status, r.error, "catalog");
  json(res, 200, shownTo(req, r));
}));
on("DELETE", "/os/api/catalog/skins/:id", ownerRoute("catalog", async (req, res, _u, [id]) => {
  if (!catalogOwner(req, res)) return;
  const r = await catalog.removeSkin(id);
  if (!r.ok) return ownerSays(res, r.status, r.error, "catalog");
  json(res, 200, shownTo(req, r));
}));
on("POST", "/os/api/catalog/addons/install", ownerRoute("catalog", async (req, res) => {
  if (!catalogOwner(req, res)) return;
  const b = (await body(req)) ?? {};
  const r = await catalog.installAddon(b.id, b.confirmedCodeExecution, b.commit, b.sha256);
  if (!r.ok) return ownerSays(res, r.status, r.error, "catalog");
  json(res, 200, shownTo(req, r));
}));
on("DELETE", "/os/api/catalog/addons/:id", ownerRoute("catalog", async (req, res, _u, [id]) => {
  if (!catalogOwner(req, res)) return;
  const r = await catalog.removeAddon(id);
  if (!r.ok) return ownerSays(res, r.status, r.error, "catalog");
  json(res, 200, shownTo(req, r));
}));
/* Templates (setup recipes): a read-only plan of every piece, then one confirm installs what's available as one change.
   A setup changes the OS's looks, add-ons and feature switches at once, so both routes take the owner's own browser
   sign-in on an OS with sign-in on (the Calendar's gate, below): never the stand-in owner an OS with sign-in off gives
   every request. */
const templateOwner = (req: IncomingMessage, res: ServerResponse) => {
  if (templateViewer(req)) return true;
  ownerSays(res, 403, people.authOn()
    ? `Only ${inst.OWNER}'s own sign-in looks over or installs setups.`
    : "Setups can only be looked over or installed on an OS with sign-in turned on, from the owner's own sign-in.", "catalog");
  return false;
};
on("GET", "/os/api/catalog/templates/:id/plan", ownerRoute("catalog", async (req, res, _u, [id]) => {
  if (!templateOwner(req, res)) return;
  const r = await catalog.planTemplate(id);
  if (!r.ok) return ownerSays(res, r.status, r.error, "catalog");
  json(res, 200, r);
}));
on("POST", "/os/api/catalog/templates/install", ownerRoute("catalog", async (req, res) => {
  if (!templateOwner(req, res)) return;
  const b = (await body(req)) ?? {};
  const r = await catalog.installTemplate(b.id, b.confirmed, b.confirmedCodeExecution, b.commit, b.sha256);
  if (!r.ok) return ownerSays(res, r.status, r.error, "catalog");
  json(res, 200, r);
}));
// First-run tactile onboarding (server/onboarding.ts): owner's browser sign-in only.
const onboardingOwner = (req: IncomingMessage, res: ServerResponse) => {
  if (!req.headers.authorization && people.personOf(req)?.role === "owner") return true;
  json(res, 403, { error: `Only ${inst.OWNER}'s own sign-in runs the setup walkthrough.` });
  return false;
};
on("GET", "/os/api/onboarding", async (req, res) => {
  if (!onboardingOwner(req, res)) return;
  json(res, 200, await onboarding.status());
});
on("POST", "/os/api/onboarding/complete", async (req, res) => {
  if (!onboardingOwner(req, res)) return;
  const r = await onboarding.complete(await body(req));
  if (!r.ok) return json(res, r.code, { error: r.error });
  json(res, 200, r);
});
on("POST", "/os/api/onboarding/skip", async (req, res) => {
  if (!onboardingOwner(req, res)) return;
  json(res, 200, await onboarding.skip());
});
on("GET", "/os/api/connect", async (req, res) => { if (connectOwner(req, res)) json(res, 200, { ...connect.overview(), workers: workers.list() }); });
on("POST", "/os/api/connect/start", async (req, res) => {
  if (!connectOwner(req, res)) return;
  const origin = String((await body(req))?.origin ?? "");
  // the address the owner's browser is on, which is one this OS answers at: the computer will use the same one
  let host = "";
  try { host = new URL(origin).host; } catch { /* refused below */ }
  if (!knownName(hostText(host))) return json(res, 400, { error: "That isn't an address this OS answers at." });
  json(res, 200, connect.start(origin));
});
on("DELETE", "/os/api/connect/:id", async (req, res, _u, [id]) => {
  if (!connectOwner(req, res)) return;
  const removed = connect.remove(decodeURIComponent(id));
  workers.revoke(); // a render it had is ended now, and anything it sends after is refused
  json(res, 200, { removed, ...connect.overview(), workers: workers.list() });
});
// Computers that render (server/workers.ts). The owner sees them (and the Edit Bay offers them under Render) and can let
// one go; the computers themselves use /os/api/worker/* with their own key (trusted(), above), never these.
on("GET", "/os/api/workers", (req, res) => (connectOwner(req, res) ? json(res, 200, { workers: workers.list(), lock: workers.lock() }) : undefined));
on("DELETE", "/os/api/workers/:id", (req, res, _u, [id]) => (connectOwner(req, res) ? json(res, 200, { workers: workers.forget(decodeURIComponent(id)) }) : undefined));
// The door a rendering computer uses (scripts/bwos-worker.mjs). Which computer it is: its key, and the id hello gave it.
const workerHeaders = (req: IncomingMessage) => ({ who: workerOf(req)!, wid: String(req.headers["x-bwos-worker"] ?? "") });
on("POST", "/os/api/worker/hello", async (req, res) => { const { who } = workerHeaders(req); json(res, 200, workers.hello(who.principal, who.label, await body(req, 20_000))); });
on("GET", "/os/api/worker/kit", (_q, res) => json(res, 200, workers.kit()));
on("POST", "/os/api/worker/next", async (req, res) => {
  const { who, wid } = workerHeaders(req);
  let gone = false;
  const onGone: (() => void)[] = [];
  res.on("close", () => { gone = true; for (const f of onGone) f(); });
  const answer = await workers.next(who.principal, wid, await body(req, 20_000), () => gone, (f) => onGone.push(f));
  if (!gone) json(res, 200, answer);
});
on("GET", "/os/api/worker/jobs/:jid/files", (req, res, _u, [jid]) => { const { who, wid } = workerHeaders(req); workers.files(who.principal, wid, jid, res); });
on("POST", "/os/api/worker/jobs/:jid/progress", async (req, res, _u, [jid]) => { const { who, wid } = workerHeaders(req); json(res, 200, workers.progress(who.principal, wid, jid, await body(req, 20_000))); });
on("POST", "/os/api/worker/jobs/:jid/fail", async (req, res, _u, [jid]) => { const { who, wid } = workerHeaders(req); json(res, 200, workers.failed(who.principal, wid, jid, await body(req, 20_000))); });
on("PUT", "/os/api/worker/jobs/:jid/result", async (req, res, _u, [jid]) => { const { who, wid } = workerHeaders(req); json(res, 200, await workers.result(who.principal, wid, jid, req)); });
on("POST", "/os/api/signins/:id/test", async (req, res, _u, [id]) => (req.headers.authorization ? json(res, 403, SIGNINS_OWNER) : json(res, 200, await signins.test(id, req))));
on("PUT", "/os/api/features", async (req, res) => {
  if (req.headers.authorization) return json(res, 403, OWNER_ONLY);
  const input = await body(req), phonesWereOn = features.on("appLine"), settings = features.set(input);
  notify.tell(() => true, "features", {}); // every open tab reads the switches again now (src/lib/notify.tsx): an area turned off stops at once there too
  notify.refit(); // a live channel the switches no longer allow is let go (Crew off with Notifications off)
  const phonesAreOn = features.on("appLine");
  if (phonesWereOn !== phonesAreOn) {
    const changed = switchPhoneLine(phonesAreOn);
    crew.phoneSwitchChanged();
    await changed;
  }
  json(res, 200, settings);
});

// `vite` in development (vite.config.ts): what the production server writes into index.html itself
on("GET", "/os/api/shell", (_q, res) => json(res, 200, { head: inst.shellScript(), tail: skin.headTags() }));

// Mira (read-only)
on("GET", "/os/api/fleet", async (_q, res) => json(res, 200, await mira.agents()));

const calendarCache = new Map<string, { at: number; value: Promise<unknown> }>();
registerCalendarCheckoffs({
  on,
  json,
  owner: (req) => people.authOn() && people.personOf(req)?.role === "owner" && req.headers.authorization === undefined,
  enabled: () => features.on("calendar"),
  dir: join(DATA, "calendar-checkoffs"),
});
on("GET", "/os/api/atlas/calendar", async (req, res, u) => {
  res.setHeader("cache-control", "private, no-store");
  const gate = calendarRequest(req, people.authOn() ? people.personOf(req)?.role ?? null : null, features.on("calendar"));
  if (gate !== 200) return json(res, gate, { error: gate === 404 ? "Calendar is off." : "Owner sign-in is required." });
  let range: {from:string;to:string};
  try {
    if ([...u.searchParams.keys()].some(k => k !== "from" && k !== "to") || u.searchParams.getAll("from").length !== 1 || u.searchParams.getAll("to").length !== 1) throw Error();
    range = rangeOf(u.searchParams.get("from"), u.searchParams.get("to"));
  } catch { return json(res, 400, { error: "Use from/to civil dates YYYY-MM-DD, forward 1–93 days; end exclusive, years 2000–2100." }); }
  const extra = SERVER_ADDONS.flatMap((a) => a.calendar?.() ?? []); // the add-ons' own dates (addons/server.ts)
  const key = range.from + "/" + range.to + "/" + ["jot","content","school"].map(k=>features.on(k as "jot"|"content"|"school")?"1":"0").join("") + extra.map((c) => (c.enabled ? "1" : "0")).join("");
  let entry = calendarCache.get(key);
  if (!entry || Date.now() - entry.at > 60_000) {
    // Bounded per-range cache and coalesced readers prevent overlapping visible tabs from polling providers repeatedly.
    if (calendarCache.size >= 8) calendarCache.delete(calendarCache.keys().next().value!);
    const value = aggregateCalendar(range, () => savedImports(DATA), [
      { id: "os-jot", label: "OS tasks and reminders", enabled: features.on("jot"), detail: "Existing Jot summary reminders and up to 2,000 open tasks; read-only. Daily recurring items are evaluated for today only, never extrapolated.", read: () => {const tasks=jot.list({kind:"task",limit:2000}).items;const daily=jot.list({kind:"dont-forget",limit:2000}).items.filter(i=>i.daily?.on&&!i.daily.doneToday&&i.daily.dueAt).map(i=>({id:i.id,title:i.text,start:i.daily!.dueAt,allDay:false,category:"deadline",busy:false}));return [...jot.summary().reminders.map(i=>({id:i.id,title:i.text,start:i.dueAt,allDay:civil(i.dueAt),category:"deadline",busy:false})),...tasks.filter(i=>!i.doneAt&&i.dueAt).map(i=>({id:i.id,title:i.text,start:i.dueAt,allDay:civil(i.dueAt),category:"deadline",busy:false})),...daily];} },
      { id: "os-content", label: "OS content due dates", enabled: features.on("content"), read: () => content.list().filter(p=>p.fields.shipDate&&p.status!=="published").map(p=>({id:p.id,title:p.title,start:p.fields.shipDate,allDay:civil(p.fields.shipDate),category:"deadline",busy:false})) },
      { id: "os-school", label: "OS saved school due dates", enabled: features.on("school") && existsSync(join(DATA,"school.sqlite")), read: async () => { const school=await import("./school.ts"); return school.overview().assignments.filter(a=>a.dueAt&&!a.doneAt&&!a.submittedAt).map(a=>({id:a.id,title:a.name,start:a.allDay&&a.dueAt?pacificDay(new Date(a.dueAt)):a.dueAt,allDay:a.allDay,category:"deadline",busy:false,sourceUrl:a.url})); } },
      ...extra,
    ]);
    entry = { at: Date.now(), value }; calendarCache.set(key, entry);
  }
  try { return json(res, 200, await entry.value); }
  catch { calendarCache.delete(key); return json(res, 503, { error: "Calendar is unavailable. No complete source coverage is claimed." }); }
});
// Command's "AI spend · 7 days" card (server/ai-spend.ts: the same numbers as Mira's 8 AM report)
on("GET", "/os/api/spend", (_q, res) => json(res, 200, aiSpend.summary()));

// Content workspace (video projects, anchored script notes, assets, needs, uploads, editor links) — server/content.ts
// Specific paths first: "/os/api/content/:id" would otherwise swallow "activity", "assets", …
// video roots only — Instagram brand folders are listed by /os/api/ig
const roots = () => config.content.roots.filter((r) => r.platform !== "instagram").map((r) => ({ id: r.id, name: r.name, platform: r.platform }));
on("GET", "/os/api/content", (_q, res) => json(res, 200, {
  projects: content.list(), statuses: content.STATUSES, needKinds: content.NEED_KINDS, owners: content.OWNERS, dests: DESTS, roots: roots(),
}));
on("POST", "/os/api/content", async (req, res) => json(res, 200, content.create(await body(req))));
// Instagram (server/instagram.ts): brand-scoped posts; every file stays inside its post's folder
on("GET", "/os/api/ig", (_q, res, u) => json(res, 200, { posts: ig.list(u.searchParams.get("archived") === "1"), brands: ig.brands(), statuses: ig.STATUSES, sizes: ig.SIZES, limits: { panels: ig.MAX_PANELS, caption: ig.CAPTION_MAX, hashtags: ig.HASHTAG_MAX }, detailFields: ig.DETAIL_FIELDS }));
on("POST", "/os/api/ig", async (req, res) => json(res, 200, ig.create(await body(req))));
// the planned profile grid and the profile around it (before /os/api/ig/:pid, which would take "grid" for an id)
const igRootOf = (u: URL) => ig.brandOf({ rootId: u.searchParams.get("root"), brand: u.searchParams.get("brand") });
on("GET", "/os/api/ig/grid", (_q, res, u) => { const rootId = igRootOf(u); json(res, 200, { rootId, profile: ig.profile(rootId), posts: ig.grid(rootId), pinMax: ig.PIN_MAX, fields: ig.PROFILE_FIELDS }); });
on("PUT", "/os/api/ig/grid", async (req, res) => { const b = await body(req); json(res, 200, { posts: ig.setGrid({ ...b, rootId: ig.brandOf(b) }) }); });
on("POST", "/os/api/ig/profile/upload", async (req, res, u) => json(res, 200, await ig.profileUpload(igRootOf(u), u.searchParams.get("name") ?? "cover.png", req)));
on("GET", "/os/api/ig/profile/file", async (req, res, u) => {
  const abs = ig.profileFileAbs(igRootOf(u), u.searchParams.get("rel") ?? "");
  const w = Number(u.searchParams.get("w"));
  const t = w ? await thumbAbs(abs, Math.min(w, 1200)).catch(() => null) : null;
  sendFile(req, res, t ?? abs, "private, max-age=86400");
});
on("PUT", "/os/api/ig/profile", async (req, res) => { const b = await body(req); json(res, 200, ig.setProfile(ig.brandOf(b), b?.profile ?? {})); });
on("GET", "/os/api/ig/:pid", async (_q, res, _u, [pid]) => json(res, 200, await ig.detail(pid)));
on("PUT", "/os/api/ig/:pid", async (req, res, _u, [pid]) => json(res, 200, ig.update(pid, await body(req, 3_000_000))));
on("DELETE", "/os/api/ig/:pid", (_q, res, _u, [pid]) => json(res, 200, ig.remove(pid)));
on("POST", "/os/api/ig/:pid/upload", async (req, res, u, [pid]) => json(res, 200, await ig.upload(pid, u.searchParams.get("name") ?? "file", req)));
on("POST", "/os/api/ig/:pid/split", async (req, res, _u, [pid]) => json(res, 200, await ig.split(pid, await body(req))));
on("PUT", "/os/api/ig/:pid/rendered/:panel", async (req, res, _u, [pid, panel]) => json(res, 200, await ig.putRendered(pid, panel, req)));
on("POST", "/os/api/ig/:pid/export", async (_q, res, _u, [pid]) => json(res, 200, await ig.exportPost(pid)));
on("GET", "/os/api/ig/:pid/file", (req, res, u, [pid]) => sendFile(req, res, ig.fileAbs(pid, u.searchParams.get("rel") ?? ""), "no-cache", true));
// t: a Reel's chosen cover frame, used only when it's the post's own saved coverMs and the file is its video (anything
// else gets the usual thumbnail, the frame one second in), so a post caches one extra picture per width, not one per
// millisecond; two asks for the same picture at once share one run
const igThumbRuns = new Map<string, Promise<string | null>>();
on("GET", "/os/api/ig/:pid/thumb", async (req, res, u, [pid]) => {
  const rel = u.searchParams.get("rel") ?? "", w = Math.min(Number(u.searchParams.get("w")) || 320, 1200);
  const abs = ig.fileAbs(pid, rel);
  let at: number | undefined;
  const asked = u.searchParams.get("t");
  if (asked !== null) {
    const p = (() => { try { return ig.get(pid); } catch { return null; } })();
    if (p && p.coverMs != null && Number(asked) === p.coverMs && p.panels.some((x) => x.kind === "video" && x.file === rel)) at = p.coverMs;
  }
  const key = `${abs}|${w}|${at ?? ""}`;
  let run = igThumbRuns.get(key);
  if (!run) {
    run = thumbAbs(abs, w, undefined, at).catch(() => null).finally(() => igThumbRuns.delete(key));
    igThumbRuns.set(key, run);
  }
  const t = await run;
  if (!t) return json(res, 404, { error: "no thumbnail" });
  sendFile(req, res, t, "private, max-age=86400");
});
on("GET", "/os/api/ig/:pid/export.zip", async (_q, res, _u, [pid]) => {
  const d = await ig.detail(pid);
  const entries: ZipEntry[] = [];
  for (const e of d.exports) { const abs = ig.fileAbs(pid, e.rel); entries.push({ name: e.name, abs, size: statSync(abs).size, crc: await fileCrc32(abs) }); }
  if (!entries.length) return json(res, 404, { error: "export it first" });
  res.writeHead(200, { "content-type": "application/zip", "content-length": zipLength(entries), "content-disposition": `attachment; filename="${d.post.code}-instagram.zip"`, "cache-control": "no-store" });
  try { await writeZip(res, entries); res.end(); } catch { res.destroy(); }
});

// X draft queue (server/x.ts) — the owner writes and reviews; "Open in X" hands the wording to x.com. No API, no auto-posting.
on("GET", "/os/api/content/x", (_q, res, u) => json(res, 200, xq.list({ dismissed: u.searchParams.get("dismissed") === "1" })));
on("POST", "/os/api/content/x", async (req, res) => json(res, 200, xq.create(await body(req))));
on("POST", "/os/api/content/x/suggest", async (req, res) => json(res, 200, await xq.suggest(await body(req))));
on("POST", "/os/api/content/x/batch", async (req, res) => json(res, 200, xq.batch(await body(req))));
on("PATCH", "/os/api/content/x/:xid", async (req, res, _u, [xid]) => json(res, 200, xq.update(xid, await body(req))));
on("DELETE", "/os/api/content/x/:xid", (_q, res, _u, [xid]) => json(res, 200, xq.remove(xid)));
// Slide decks (server/decks.ts): per video project; PNGs are rendered in the browser and written into the folder
on("GET", "/os/api/content/decks/:did", (_q, res, _u, [did]) => json(res, 200, decks.get(did)));
on("PUT", "/os/api/content/decks/:did", async (req, res, _u, [did]) => json(res, 200, decks.update(did, await body(req, 3_000_000))));
on("DELETE", "/os/api/content/decks/:did", (_q, res, _u, [did]) => json(res, 200, decks.remove(did)));
on("PUT", "/os/api/content/decks/:did/png/:n", async (req, res, _u, [did, n]) => json(res, 200, await decks.putSlidePng(did, Number(n), req)));
on("POST", "/os/api/content/decks/:did/export", (_q, res, _u, [did]) => json(res, 200, decks.finishExport(did)));
on("GET", "/os/api/content/archived", (_q, res) => json(res, 200, content.list({ archived: true }).filter((p) => p.archivedAt)));
on("GET", "/os/api/content/activity", (_q, res, u) => json(res, 200, content.activity(Math.min(Number(u.searchParams.get("limit")) || 80, 300))));
on("GET", "/os/api/content/storage", (_q, res) => json(res, 200, content.storage()));
on("GET", "/os/api/content/assets", (_q, res, u) => json(res, 200, content.searchAssets(u.searchParams.get("q") ?? "", {
  projectId: u.searchParams.get("project") ?? undefined, kind: u.searchParams.get("kind") ?? undefined,
})));
on("PATCH", "/os/api/content/assets/:aid", async (req, res, _u, [aid]) => json(res, 200, content.updateAsset(aid, await body(req))));
on("GET", "/os/api/content/assets/:aid/file", (req, res, _u, [aid]) => sendFile(req, res, content.assetAbs(aid), "no-cache", true));
on("GET", "/os/api/content/assets/:aid/thumb", async (req, res, u, [aid]) => {
  const t = await thumbAbs(content.assetAbs(aid), Math.min(Number(u.searchParams.get("w")) || 480, 1200)).catch(() => null);
  if (!t) return json(res, 404, { error: "no thumbnail" });
  sendFile(req, res, t, "private, max-age=86400");
});
on("GET", "/os/api/content/ideas", (_q, res, u) => json(res, 200, ideas.list({ archived: u.searchParams.get("archived") === "1" })));
on("POST", "/os/api/content/ideas", async (req, res) => { const i = content.addIdea(await body(req)); if (i.url) unfurl.want(i.url); json(res, 200, i); });
on("POST", "/os/api/content/ideas/paste", async (req, res) => json(res, 200, ideas.addFromText(await body(req, 1_000_000))));
on("POST", "/os/api/content/ideas/rank", async (req, res) => json(res, 200, await ideas.rank(await body(req))));
on("POST", "/os/api/content/ideas/:iid/watch", (_q, res, _u, [iid]) => json(res, 200, watchForMe.start(iid)));
on("POST", "/os/api/content/ideas/:iid/refresh", (_q, res, _u, [iid]) => {
  const i = content.ideas().find((x) => x.id === iid);
  if (i?.url) unfurl.want(i.url, true);
  json(res, 200, { ok: !!i?.url });
});
// link-preview thumbnails, cached on this server (never hotlinked)
on("GET", "/os/api/previews/:key", (req, res, _u, [key]) => {
  const p = unfurl.previewImagePath(key);
  if (!p) return json(res, 404, { error: "no preview image" });
  sendFile(req, res, p, "private, max-age=604800, immutable");
});
on("GET", "/os/api/thinkers", (_q, res) => json(res, 200, thinkers()));
// Boards (Excalidraw) — server/boards.ts
on("GET", "/os/api/boards", (_q, res) => json(res, 200, boards.list()));
on("POST", "/os/api/boards", async (req, res) => json(res, 200, boards.create(await body(req))));
on("POST", "/os/api/boards/explain", async (req, res) => json(res, 200, await boards.explain(await body(req, 200_000))));
on("GET", "/os/api/boards/web-image", async (_q, res, u) => {
  const img = await boards.webImage(u.searchParams.get("url") ?? "");
  res.writeHead(200, { "content-type": img.type, "content-length": img.body.length, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(img.body);
});
on("GET", "/os/api/boards/:id", (_q, res, _u, [id]) => json(res, 200, boards.get(decodeURIComponent(id))));
on("PUT", "/os/api/boards/:id", async (req, res, _u, [id]) => {
  const b = await body(req, 90_000_000);
  json(res, 200, boards.save(decodeURIComponent(id), b.text, typeof b.baseSha === "string" ? b.baseSha : null, b.force === true));
});
on("POST", "/os/api/boards/:id/rename", async (req, res, _u, [id]) => json(res, 200, boards.rename(decodeURIComponent(id), String((await body(req)).name ?? ""))));
on("POST", "/os/api/boards/:id/archive", (_q, res, _u, [id]) => json(res, 200, boards.archive(decodeURIComponent(id))));
on("PATCH", "/os/api/content/ideas/:iid", async (req, res, _u, [iid]) => json(res, 200, content.updateIdea(iid, await body(req))));
on("POST", "/os/api/content/ideas/:iid/promote", async (req, res, _u, [iid]) => json(res, 200, content.promoteIdea(iid, await body(req))));
on("GET", "/os/api/content/roots/:rid/folders", (_q, res, u, [rid]) => json(res, 200, content.rootFolders(rid, u.searchParams.get("project") ?? undefined)));
on("GET", "/os/api/content/uploads/:uid", (_q, res, _u, [uid]) => json(res, 200, content.uploadStatus(uid)));
on("PUT", "/os/api/content/uploads/:uid", async (req, res, u, [uid]) => json(res, 200, await content.putChunk(uid, Number(u.searchParams.get("offset")), req, req.headers["x-chunk-crc32"] as string | undefined)));
on("POST", "/os/api/content/uploads/:uid/complete", (_q, res, _u, [uid]) => json(res, 200, content.completeUpload(uid)));
on("DELETE", "/os/api/content/uploads/:uid", (_q, res, _u, [uid]) => json(res, 200, content.abortUpload(uid)));
on("POST", "/os/api/content/shares/:sid/revoke", (_q, res, _u, [sid]) => json(res, 200, content.revokeShare(sid)));
// Talk it out (server/talk.ts) and Jade's Daily Digest (server/digest.ts)
on("GET", "/os/api/content/talk/status", async (_q, res) => json(res, 200, await talk.status()));
on("GET", "/os/api/content/takes/:tid", (_q, res, _u, [tid]) => json(res, 200, talk.take(tid)));
on("PATCH", "/os/api/content/takes/:tid", async (req, res, _u, [tid]) => json(res, 200, talk.updateTake(tid, await body(req, 3_000_000))));
on("POST", "/os/api/content/takes/:tid/transcribe", (_q, res, _u, [tid]) => json(res, 200, talk.retryTranscribe(tid)));
on("POST", "/os/api/content/takes/:tid/versions", async (req, res, _u, [tid]) => json(res, 200, talk.startVersion(tid, await body(req, 3_000_000))));
on("PATCH", "/os/api/content/versions/:vid", async (req, res, _u, [vid]) => json(res, 200, talk.updateVersion(vid, await body(req, 3_000_000))));
on("POST", "/os/api/content/versions/:vid/propose", (_q, res, _u, [vid]) => json(res, 200, talk.propose(vid)));
on("GET", "/os/api/content/digest", (_q, res, u) => json(res, 200, digest.runs(Math.min(Number(u.searchParams.get("limit")) || 14, 60))));
on("GET", "/os/api/content/:id", (_q, res, _u, [id]) => json(res, 200, content.detail(id)));
on("GET", "/os/api/content/:id/takes", (_q, res, _u, [id]) => json(res, 200, talk.takes(id)));
on("POST", "/os/api/content/:id/takes", async (req, res, _u, [id]) => json(res, 200, talk.createTake(id, await body(req))));
on("PUT", "/os/api/content/:id", async (req, res, _u, [id]) => json(res, 200, content.update(id, await body(req))));
on("DELETE", "/os/api/content/:id", (_q, res, _u, [id]) => json(res, 200, content.remove(id)));
on("POST", "/os/api/content/:id/folder", async (req, res, _u, [id]) => json(res, 200, content.setFolder(id, await body(req))));
on("GET", "/os/api/content/:id/files", (_q, res, _u, [id]) => {
  const p = content.get(id);
  if (!p.rootId || !p.folder) return json(res, 200, []);
  json(res, 200, listProject({ rootId: p.rootId, folder: p.folder }));
});
on("GET", "/os/api/content/:id/decks", (_q, res, _u, [id]) => json(res, 200, decks.list(id)));
on("POST", "/os/api/content/:id/decks", async (req, res, _u, [id]) => json(res, 200, decks.create(id, await body(req, 3_000_000))));
on("GET", "/os/api/content/:id/slide-sources", (_q, res, u, [id]) => json(res, 200, slideImport.sources(id, u.searchParams.get("q") ?? "")));
on("GET", "/os/api/content/:id/slide-sources/peek", (_q, res, u, [id]) => json(res, 200, slideImport.peek(id, u.searchParams.get("src") ?? "", u.searchParams.get("rel") ?? "")));
on("POST", "/os/api/content/:id/decks/import", async (req, res, _u, [id]) => json(res, 200, await slideImport.importInto(id, await body(req))));
on("POST", "/os/api/content/:id/decks/draft", async (req, res, _u, [id]) => json(res, 200, await decks.draftFromScript(id, await body(req))));
on("PUT", "/os/api/content/:id/script", async (req, res, _u, [id]) => json(res, 200, content.saveScript(id, await body(req, 5_000_000))));
on("GET", "/os/api/content/:id/script/revisions", (_q, res, _u, [id]) => json(res, 200, content.scriptRevisions(id)));
on("GET", "/os/api/content/:id/script/revisions/:rev", (_q, res, _u, [id, rev]) => json(res, 200, content.scriptRevision(id, Number(rev))));
on("POST", "/os/api/content/:id/comments", async (req, res, _u, [id]) => json(res, 200, content.addComment(id, await body(req))));
on("PATCH", "/os/api/content/:id/comments/:cid", async (req, res, _u, [id, cid]) => json(res, 200, content.updateComment(id, cid, await body(req))));
on("POST", "/os/api/content/:id/needs", async (req, res, _u, [id]) => json(res, 200, content.addNeed(id, await body(req))));
on("PATCH", "/os/api/content/:id/needs/:nid", async (req, res, _u, [id, nid]) => json(res, 200, content.updateNeed(id, nid, await body(req))));
on("POST", "/os/api/content/:id/assets/library", async (req, res, _u, [id]) => json(res, 200, content.attachLibrary(id, await body(req))));
on("POST", "/os/api/content/:id/assets/register", async (req, res, _u, [id]) => json(res, 200, content.registerFile(id, await body(req))));
on("POST", "/os/api/content/:id/assets/:aid/detach", (_q, res, _u, [id, aid]) => { content.detach(id, aid); json(res, 200, { ok: true }); });
on("POST", "/os/api/content/:id/uploads", async (req, res, _u, [id]) => json(res, 200, content.startUpload(id, await body(req))));
on("POST", "/os/api/content/:id/shares", async (req, res, _u, [id]) => json(res, 200, content.createShare(id, await body(req))));
on("POST", "/os/api/content/:id/drafts/:did", async (req, res, _u, [id, did]) => json(res, 200, content.decideDraft(id, did, await body(req))));

// Agent API — content (Bearer agent key). Agents propose and prepare; the owner keeps status, the script and publishing.
on("GET", "/os/api/agent/content", (_q, res) => json(res, 200, { projects: content.list(), statuses: content.STATUSES, needKinds: content.NEED_KINDS }));
on("POST", "/os/api/agent/content/ideas", async (req, res) => json(res, 200, content.addIdea(await body(req), agentOf(req)!)));
// read-only; before /os/api/agent/content/:id, which would take "ideas" for a project id
on("GET", "/os/api/agent/content/ideas", (_q, res, u) => json(res, 200, ideas.forAgent({ tag: u.searchParams.get("tag"), q: u.searchParams.get("q"),
  by: u.searchParams.get("by"), url: u.searchParams.get("url"), limit: u.searchParams.get("limit") })));
on("PATCH", "/os/api/agent/content/ideas/:iid", async (req, res, _u, [iid]) => json(res, 200, content.agentUpdateIdea(iid, await body(req), agentOf(req)!)));
on("GET", "/os/api/agent/content/x", (_q, res) => json(res, 200, xq.agentList()));
on("POST", "/os/api/agent/ig", async (req, res) => json(res, 200, ig.agentCreate(await body(req), agentOf(req)!)));
on("POST", "/os/api/agent/content/x", async (req, res) => json(res, 200, xq.agentSuggest(await body(req), agentOf(req)!)));
on("GET", "/os/api/agent/content/:id", (_q, res, _u, [id]) => json(res, 200, content.agentView(id)));
on("PATCH", "/os/api/agent/content/:id", async (req, res, _u, [id]) => json(res, 200, content.agentUpdate(id, await body(req), agentOf(req)!)));
on("POST", "/os/api/agent/content/:id/drafts", async (req, res, _u, [id]) => json(res, 200, content.addDraft(id, await body(req, 5_000_000), agentOf(req)!)));
on("POST", "/os/api/agent/content/:id/comments", async (req, res, _u, [id]) => {
  const b = await body(req);
  if (typeof b.quote !== "string") return json(res, 400, { error: "pin the note with \"quote\": the exact words of the passage" });
  json(res, 200, content.addComment(id, { quote: b.quote, occurrence: b.occurrence, body: b.body, libraryPaths: b.libraryPaths }, agentOf(req)!));
});
on("POST", "/os/api/agent/content/:id/needs", async (req, res, _u, [id]) => {
  const b = await body(req);
  json(res, 200, content.addNeed(id, { kind: b.kind, label: b.label, owner: b.owner, commentId: b.commentId }, agentOf(req)!));
});
on("POST", "/os/api/agent/content/:id/decks", async (req, res, _u, [id]) => json(res, 200, decks.create(id, await body(req, 3_000_000), agentOf(req)!)));
on("POST", "/os/api/agent/content/:id/assets", async (req, res, _u, [id]) => json(res, 200, content.attachLibrary(id, await body(req), agentOf(req)!)));

// Jot (server/jot.ts): sticky notes, tasks (+ archive), the daily don't-forget list, reminders (→ Discord as Mira) and the
// phones' clipboard. PATCH /os/api/jot/:id moves a sticky, ticks a don't-forget off for today, archives a task. Specific paths first: "/os/api/jot/:id" would otherwise swallow "keys", "files", …
const IMAGE_MAX = 25 * 1024 ** 2;
on("GET", "/os/api/jot", (_q, res, u) => json(res, 200, jot.list({ kind: u.searchParams.get("kind") ?? undefined, q: u.searchParams.get("q") ?? undefined,
  project: u.searchParams.get("project") ?? undefined, unassigned: u.searchParams.get("unassigned") === "1" })));
// Search (⌘K, src/shell/Palette.tsx): the notes and project tasks that hold these words, a few of each
on("GET", "/os/api/find", (_q, res, u) => {
  const q = (u.searchParams.get("q") ?? "").trim().slice(0, 100), words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (q.length < 2) return json(res, 200, { notes: [], tasks: [] });
  const notes = features.on("jot") ? jot.list({ q }).items.filter((n) => n.kind !== "clip").slice(0, 6).map((n) => ({ id: n.id, kind: n.kind, text: n.text.split("\n")[0].slice(0, 140), done: !!n.doneAt })) : [];
  const tasks = features.on("projects") ? collab.findTasks(words, projects.list(), 6).map((t) => ({ id: t.id, title: t.title, project: { id: t.project.id, name: t.project.name } })) : [];
  json(res, 200, { notes, tasks });
});
on("GET", "/os/api/jot/summary", (_q, res) => json(res, 200, jot.summary()));
on("POST", "/os/api/jot", async (req, res) => {
  const input = await body(req, 400_000);
  if (holdsPrivateReplyLine(input?.text)) return json(res, 400, { error: SECRET_NOT_CHAT });
  return json(res, 200, jot.create(input));
});
on("POST", "/os/api/jot/image", async (req, res, u) => json(res, 200, await jot.createWithImage(await jot.readRaw(req, IMAGE_MAX), {
  kind: u.searchParams.get("kind") ?? undefined, text: u.searchParams.get("text") ?? "", name: u.searchParams.get("name") ?? "",
  source: u.searchParams.get("source") ?? undefined, dueAt: u.searchParams.get("dueAt") ?? undefined,
  time: u.searchParams.get("time") ?? undefined, ping: u.searchParams.has("ping") ? u.searchParams.get("ping") === "1" : undefined,
  fieldW: u.searchParams.get("fieldW") ?? undefined, project: u.searchParams.get("project") ?? undefined,
})));
on("POST", "/os/api/jot/voice", async (req, res) => json(res, 200, await jot.transcribe(req)));
on("POST", "/os/api/jot/clear-clips", (_q, res) => json(res, 200, jot.clearClips()));
on("GET", "/os/api/jot/keys", (_q, res) => json(res, 200, jot.keys()));
on("POST", "/os/api/jot/keys", async (req, res) => json(res, 200, jot.createKey(await body(req))));
on("POST", "/os/api/jot/keys/:kid/revoke", (_q, res, _u, [kid]) => json(res, 200, jot.revokeKey(kid)));
on("GET", "/os/api/jot/files/:fid", (req, res, u, [fid]) => {
  const f = jot.fileAbs(fid, u.searchParams.get("thumb") === "1");
  sendFile(req, res, f.abs, "private, max-age=86400", true, { "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(f.name)}` });
});
on("PATCH", "/os/api/jot/:id", async (req, res, _u, [id]) => json(res, 200, jot.update(id, await body(req, 400_000))));
on("DELETE", "/os/api/jot/:id", (_q, res, _u, [id]) => json(res, 200, jot.remove(id)));
on("POST", "/os/api/jot/:id/retry", (_q, res, _u, [id]) => json(res, 200, jot.retry(id)));
on("POST", "/os/api/jot/:id/files", async (req, res, u, [id]) => json(res, 200, await jot.attach(id, await jot.readRaw(req, IMAGE_MAX), u.searchParams.get("name") ?? "")));
on("DELETE", "/os/api/jot/:id/files/:fid", (_q, res, _u, [id, fid]) => json(res, 200, jot.removeFile(id, fid)));
// the iPhone Shortcut (Bearer share key — trusted() lets it reach this route and nothing else). The Shortcut shows
// `message` either way, so a refusal says why ("when should I remind you?") instead of an empty notification.
on("POST", "/os/api/jot/share", async (req, res) => {
  try { json(res, 200, await jot.shareWithKey(req, jot.keyFrom(req)!)); }
  catch (e: any) { const why = e?.message ?? String(e); json(res, statusOf(e), { ok: false, error: why, message: `Not saved: ${why}` }); }
});
on("GET", "/os/jot/shared", (_q, res, u) => sharedPage(res, 200, "Saved to Jot", htmlEsc((u.searchParams.get("what") ?? "").slice(0, 80)) || "It's in your clipboard stash."));
// Agent API — Jot: add a note / task / reminder for the owner ("dont-forget" is filed as a task). No reading, no delete, no send.
// Pages (server/pages.ts, AGENTS.md §6o): Notion-style pages and databases. Specific paths first: "/os/api/pages/:id"
// would otherwise swallow "trash", "search", "recent" and "databases".
on("GET", "/os/api/pages", (_q, res) => json(res, 200, pages.tree()));
on("GET", "/os/api/pages/trash", (_q, res) => json(res, 200, pages.trashList()));
on("DELETE", "/os/api/pages/trash", (_q, res) => json(res, 200, pages.emptyTrash()));
on("GET", "/os/api/pages/search", (_q, res, u) => json(res, 200, pages.search(u.searchParams.get("q") ?? "")));
on("GET", "/os/api/pages/recent", (_q, res) => json(res, 200, pages.recent()));
on("GET", "/os/api/pages/databases", async (_q, res, u) => { await pagesSchool.fresh(); await pagesMusic.fresh(); json(res, 200, pages.databases((u.searchParams.get("ids") ?? "").split(","))); });
on("POST", "/os/api/pages", async (req, res) => json(res, 200, pages.create(await body(req, 5_000_000))));
// the zip Notion exports (Markdown & CSV), as the request body (server/pages-import.ts)
on("POST", "/os/api/pages/import", async (req, res) => json(res, 200, pagesImport.importNotion(await pagesImport.readZip(req))));
// School in Pages (server/pages-school.ts): make or find the School page and its Classes and Assignments databases.
// What School owns is refreshed before a page or database is read.
on("POST", "/os/api/pages/school", async (_q, res) => json(res, 200, await pagesSchool.link()));
// Music in Pages (server/pages-music.ts): make or find the Music page and its Songs database; `seed` (her Notion rows) once
on("POST", "/os/api/pages/music", async (req, res) => json(res, 200, await pagesMusic.link(await body(req, 20_000_000))));
// a Songs row's YouTube videos: what each of its songs came from, the others she can pick, Retry, and their thumbnails
on("GET", "/os/api/pages/music/rows/:id", async (_q, res, _u, [id]) => json(res, 200, await pagesMusic.row(id)));
on("GET", "/os/api/pages/music/rows/:id/others", async (_q, res, u, [id]) => json(res, 200, await pagesMusic.others(id, u.searchParams.get("track") ?? "")));
on("POST", "/os/api/pages/music/rows/:id/retry", async (req, res, _u, [id]) => json(res, 200, await pagesMusic.retry(id, await body(req))));
on("GET", "/os/api/pages/music/thumb/:id", async (req, res, _u, [id]) => {
  const p = await pagesMusic.thumb(id);
  if (!p) return json(res, 404, { error: "no picture for that video" });
  sendFile(req, res, p, "private, max-age=604800, immutable");
});
on("GET", "/os/api/pages/:id", async (_q, res, _u, [id]) => { await pagesSchool.fresh(); await pagesMusic.fresh(); json(res, 200, pages.get(id)); });
// the owner's edit; on a Music Songs row, what she changed in Song, Artist, Albums, Track # or Genre goes into its MP3s too
on("PATCH", "/os/api/pages/:id", async (req, res, _u, [id]) => json(res, 200, await pagesMusic.ownerUpdate(id, await body(req, 5_000_000))));
on("DELETE", "/os/api/pages/:id", (_q, res, _u, [id]) => json(res, 200, pages.trash(id)));
on("POST", "/os/api/pages/:id/rows", async (req, res, _u, [id]) => json(res, 200, pages.createRow(id, await body(req, 5_000_000))));
on("POST", "/os/api/pages/:id/move", async (req, res, _u, [id]) => json(res, 200, pages.move(id, await body(req))));
on("POST", "/os/api/pages/:id/duplicate", (_q, res, _u, [id]) => json(res, 200, pages.duplicate(id)));
on("POST", "/os/api/pages/:id/restore", (_q, res, _u, [id]) => json(res, 200, pages.restore(id)));
on("DELETE", "/os/api/pages/:id/forever", (_q, res, _u, [id]) => json(res, 200, pages.purge(id)));
// Pages for agents (AGENTS.md §6o): only what the owner shared with agents, and what the agent made; read as Markdown
on("GET", "/os/api/agent/pages", (req, res) => json(res, 200, pages.agentTree(agentOf(req)!)));
on("GET", "/os/api/agent/pages/search", (req, res, u) => json(res, 200, pages.agentSearch(agentOf(req)!, u.searchParams.get("q") ?? "")));
on("POST", "/os/api/agent/pages", async (req, res) => json(res, 200, pages.agentCreate(agentOf(req)!, withProject(await body(req, 400_000), req))));
on("GET", "/os/api/agent/pages/:id", async (req, res, _u, [id]) => { await pagesSchool.fresh(); await pagesMusic.fresh(); json(res, 200, pages.agentGet(agentOf(req)!, id)); });
on("PATCH", "/os/api/agent/pages/:id", async (req, res, _u, [id]) => json(res, 200, pages.agentUpdate(agentOf(req)!, id, withProject(await body(req, 400_000), req))));
on("POST", "/os/api/agent/pages/:id/rows", async (req, res, _u, [id]) => json(res, 200, pages.agentAddRow(agentOf(req)!, id, await body(req, 400_000))));
// Jot for agents: what you filed, filed under a project (its id or its name), edited and ticked off; never the owner's
on("GET", "/os/api/agent/jot", (req, res, u) => {
  const q = u.searchParams, p = q.get("project");
  json(res, 200, jot.agentList(agentOf(req)!, { project: p === null ? undefined : projectRef(p, req), kind: q.get("kind") ?? undefined, done: q.has("done") ? q.get("done") === "true" : undefined }));
});
on("POST", "/os/api/agent/jot", async (req, res) => json(res, 200, jot.agentCreate(withProject(await body(req), req), agentOf(req)!)));
on("POST", "/os/api/agent/jot/tag", async (req, res) => json(res, 200, jot.agentTag(withProject(await body(req), req), agentOf(req)!)));
on("PATCH", "/os/api/agent/jot/:id", async (req, res, _u, [id]) => json(res, 200, jot.agentUpdate(id, withProject(await body(req), req), agentOf(req)!)));

// Studio
on("GET", "/os/api/studio", (_q, res) => json(res, 200, studio.state()));
on("GET", "/os/api/studio/recent", async (_q, res, u) => json(res, 200, await studio.recent(u.searchParams.get("folder") ?? "", Number(u.searchParams.get("limit")))));
on("POST", "/os/api/studio/generate", async (req, res) => json(res, 200, studio.generate(await body(req))));
// Studio → Voice (server/tts.ts): xAI text to speech, saved into the Library
on("GET", "/os/api/tts", async (_q, res) => json(res, 200, await tts.status()));
on("POST", "/os/api/tts", async (req, res) => json(res, 200, await tts.speak(await body(req, 200_000))));
// Studio → Songs (server/songs.ts): ACE-Step 1.5 on Helios' GPU; takes are saved into the Library when they're done
on("GET", "/os/api/studio/songs", async (_q, res) => json(res, 200, { status: await songs.status(), jobs: songs.list().slice(0, 40) }));
on("POST", "/os/api/studio/songs", async (req, res) => json(res, 200, await songs.make(await body(req, 100_000), "owner")));
on("POST", "/os/api/studio/songs/polish", async (req, res) => json(res, 200, await songs.polish(await body(req, 100_000))));
on("POST", "/os/api/studio/songs/lyrics", async (req, res) => json(res, 200, await songs.draftLyrics(await body(req, 100_000))));
on("GET", "/os/api/studio/songs/:id", (_q, res, _u, [id]) => json(res, 200, songs.get(id)));
// Studio → Video (server/video.ts): the owner's browser only. A paid run spends money, so an agent key is refused even
// with the login cookie; the price shown is checked again on the way in, and the month's cap holds.
const VIDEO_OWNER = { error: "Studio → Video is the owner's: a paid clip spends money, so agent keys can't use it" };
const ownerOnly = (h: (req: any, res: any, u: URL, p: string[]) => unknown) => (req: any, res: any, u: URL, p: string[]) => (req.headers.authorization ? json(res, 403, VIDEO_OWNER) : h(req, res, u, p));
on("GET", "/os/api/studio/video", ownerOnly(async (_q, res) => json(res, 200, { status: await video.status(), jobs: video.recent(40) })));
on("POST", "/os/api/studio/video/estimate", ownerOnly(async (req, res) => json(res, 200, await video.estimate(await body(req, 100_000)))));
on("POST", "/os/api/studio/video", ownerOnly(async (req, res) => json(res, 200, await video.make(await body(req, 100_000), "owner"))));
on("PUT", "/os/api/studio/video/cap", ownerOnly(async (req, res) => json(res, 200, video.setCap(await body(req)))));
on("GET", "/os/api/studio/video/:id", ownerOnly((_q, res, _u, [id]) => json(res, 200, video.get(id))));
on("POST", "/os/api/studio/video/:id/cancel", ownerOnly(async (_q, res, _u, [id]) => json(res, 200, await video.cancel(id))));
// Spotify remote (server/spotify.ts): PKCE sign-in with the owner's own Spotify app; tokens never leave this server
on("GET", "/os/api/spotify", (req, res) => json(res, 200, spotify.status(req)));
on("PUT", "/os/api/spotify/config", async (req, res) => json(res, 200, spotify.setClientId((await body(req)).clientId)));
on("POST", "/os/api/spotify/disconnect", (_q, res) => json(res, 200, spotify.disconnect()));
on("GET", "/os/api/spotify/now", async (_q, res) => json(res, 200, await spotify.now()));
on("GET", "/os/api/spotify/devices", async (_q, res) => json(res, 200, await spotify.devices()));
on("GET", "/os/api/spotify/search", async (_q, res, u) => json(res, 200, await spotify.search(u.searchParams.get("q") ?? "")));
on("GET", "/os/api/spotify/playlists", async (_q, res) => json(res, 200, await spotify.playlists()));
on("POST", "/os/api/spotify/control", async (req, res) => json(res, 200, (await spotify.control(await body(req))) ?? { ok: true }));
on("GET", "/os/spotify/login", (req, res) => { res.writeHead(302, { location: spotify.loginUrl(req), "cache-control": "no-store" }); res.end(); });
on("GET", "/os/spotify/callback", async (req, res, u) => {
  const err = u.searchParams.get("error");
  let to = "/?spotify=connected";
  if (err) to = `/?spotify=${encodeURIComponent(err === "access_denied" ? "cancelled" : err)}`;
  else { try { await spotify.callback(u.searchParams.get("code") ?? "", u.searchParams.get("state") ?? ""); } catch (e: any) { to = `/?spotify=${encodeURIComponent(e.message)}`; } }
  res.writeHead(302, { location: to, "cache-control": "no-store" });
  res.end();
});
on("POST", "/os/api/studio/enhance", async (req, res) => json(res, 200, await studio.enhance(await body(req))));
// Motion (server/motion.ts): a model writes a Remotion/HyperFrames composition in the job's folder; this server renders it
on("GET", "/os/api/studio/motion", (_q, res) => json(res, 200, motion.state()));
on("POST", "/os/api/studio/motion", async (req, res) => json(res, 200, motion.create(await body(req, 100_000))));
on("POST", "/os/api/studio/motion/prepare", (_q, res) => json(res, 200, motion.prepareBase()));
on("GET", "/os/api/studio/motion/:id", (_q, res, _u, [id]) => { const { trusted: _t, ...j } = motion.get(id); json(res, 200, j); });
on("POST", "/os/api/studio/motion/:id/revise", async (req, res, _u, [id]) => json(res, 200, motion.revise(id, await body(req, 100_000))));
on("POST", "/os/api/studio/motion/:id/cancel", (_q, res, _u, [id]) => { motion.cancel(id); json(res, 200, { ok: true }); });
// Studio → Edit Bay: render a version that's ready, play a version live (a stage ticket, server/preview.ts), notes on frames
on("POST", "/os/api/studio/motion/:id/render", async (req, res, _u, [id]) => json(res, 200, motion.renderVersion(id, await body(req, 2_000))));
on("POST", "/os/api/studio/motion/:id/stage", async (req, res, _u, [id]) => json(res, 200, motion.stage(id, await body(req, 2_000))));
on("POST", "/os/api/studio/motion/:id/notes", async (req, res, _u, [id]) => json(res, 200, motion.addNote(id, await body(req, 200_000))));
on("PATCH", "/os/api/studio/motion/:id/notes/:nid", async (req, res, _u, [id, nid]) => json(res, 200, motion.updateNote(id, nid, await body(req, 200_000))));
on("DELETE", "/os/api/studio/motion/:id/notes/:nid", (_q, res, _u, [id, nid]) => json(res, 200, motion.deleteNote(id, nid)));
// only files inside that job's folder (renders, versions, the work tree), served sandboxed
on("GET", "/os/api/studio/motion/:id/file", (req, res, u, [id]) => sendFile(req, res, motion.fileAbs(id, u.searchParams.get("rel") ?? ""), "no-cache", true));
// Image tools (server/image-tools.ts): the image is the body, the result comes back with x-* headers; nothing is saved here
on("GET", "/os/api/studio/tools/status", async (_q, res) => json(res, 200, await tools.status()));
on("POST", "/os/api/studio/tools/:op", async (req, res, u, [op]) => {
  const buf = await tools.readBody(req);
  if (op === "info") return json(res, 200, await tools.info(buf));
  const run = ({ resize: tools.resize, compress: tools.compress, vectorize: tools.vectorizeImage, "remove-bg": tools.removeBg } as Record<string, typeof tools.resize>)[op];
  if (!run) return json(res, 404, { error: "unknown tool" });
  const out = await run(buf, u.searchParams);
  // header values must be Latin-1: the human-readable note (→, ×, —) travels URL-encoded
  const headers = Object.fromEntries(Object.entries(out.headers).map(([k, v]) => [k, k === "x-note" ? encodeURIComponent(v) : v]));
  res.writeHead(200, { "content-type": out.type, "content-length": out.body.length, "cache-control": "no-store", "x-ext": out.ext, "x-content-type-options": "nosniff", ...(out.type === "image/svg+xml" ? SANDBOX : {}), ...headers });
  res.end(out.body);
});

// Services directory (self-hosted apps + live reachability)
on("GET", "/os/api/services", async (_q, res, u) => json(res, 200, await services.list(u.searchParams.get("fresh") === "1")));
// the crew's own browser (server/agent-browser.ts): its state, opening a page in it, and its viewer's files
on("GET", "/os/api/agent-browser", async (_q, res) => json(res, 200, await agentBrowser.status()));
on("POST", "/os/api/agent-browser/open", async (req, res) => json(res, 200, await agentBrowser.open(String((await body(req))?.url ?? ""))));
on("GET", "/os/agent-browser/view/(.+)", (_q, res, _u, [rel]) => agentBrowser.viewFile(res, rel));
// The Edge VPS's traffic this month (Web → Public · HTTPS; server/vps-traffic.ts)
on("GET", "/os/api/vps-traffic", async (_q, res, u) => json(res, 200, await vpsTraffic.read(u.searchParams.get("fresh") === "1")));

// AI usage vs subscriptions (Crew → Usage)
on("GET", "/os/api/usage", async (_q, res, u) => json(res, 200, await usage.overview(u.searchParams.get("fresh") === "1")));
on("POST", "/os/api/usage/refresh", (_q, res) => json(res, 200, usage.refresh()));
on("GET", "/os/api/usage/refresh", (_q, res) => json(res, 200, usage.status()));
on("PUT", "/os/api/usage/plans", async (req, res) => json(res, 200, usage.savePlans((await body(req)).plans)));
on("PUT", "/os/api/usage/plan-history", async (req, res) => json(res, 200, await usage.savePlanHistory((await body(req)).months)));
// The year recap (Crew → Year Recap): numbers only, counted on this OS (server/recap.ts)
on("GET", "/os/api/recap", async (_q, res, u) => {
  const year = Number(u.searchParams.get("year"));
  json(res, 200, await recap.answer(Number.isInteger(year) && year > 2000 && year < 3000 ? year : null));
});
// Another machine's AI use (scripts/bwos-usage.mjs on the MacBook) under its agent key: token counts only
on("POST", "/os/api/agent/usage", async (req, res) => {
  const saved = usageDevices.save(agentOf(req)!, await body(req, 2_000_000));
  aiSpend.soon();
  json(res, 200, { ok: true, ...saved });
});

// Group rooms (Crew → Rooms): the owner + agents, the signed-in helpers and connected AIs in one conversation
on("GET", "/os/api/rooms", (_q, res) => json(res, 200, { rooms: rooms.list(), roster: rooms.roster() }));
on("POST", "/os/api/rooms", async (req, res) => json(res, 200, rooms.create(await body(req))));
// Bring someone in: a room from a Crew chat. The server reads that chat itself (never the browser's copy of it); owner only
on("POST", "/os/api/rooms/from-chat", async (req, res) => (req.headers.authorization !== undefined ? json(res, 403, ROOMS_OWNER) : json(res, 200, await rooms.fromChat(await body(req)))));
on("GET", "/os/api/rooms/:id", (q, res, _u, [id]) => {
  if (!q.headers["x-bwos-ahead"]) return json(res, 200, rooms.get(id));
  const got = rooms.getAhead(id); // (asked before it's opened: nothing is written; src/lib/answers.ts)
  if (got.owed) res.setHeader("x-bwos-ahead", "again");
  json(res, 200, got.room);
});
on("PATCH", "/os/api/rooms/:id", async (req, res, _u, [id]) => json(res, 200, rooms.update(id, await body(req))));
on("DELETE", "/os/api/rooms/:id", (_q, res, _u, [id]) => { const out = rooms.archive(id); features.recount(); json(res, 200, out); });
// deliberate: true or false as sent; left out, the room's own mode
on("POST", "/os/api/rooms/:id/messages", async (req, res, _u, [id]) => { const b = await body(req); json(res, 200, rooms.post(id, String(b.text ?? ""), { deliberate: typeof b.deliberate === "boolean" ? b.deliberate : undefined })); });
on("POST", "/os/api/rooms/:id/deliberate", (_q, res, _u, [id]) => json(res, 200, rooms.deliberate(id)));
on("POST", "/os/api/rooms/:id/stop", (_q, res, _u, [id]) => json(res, 200, rooms.stop(id)));
// A Hermes agent's turn waiting for the owner's OK before it reads a connected AI's words (server/rooms.ts): let it run,
// or go on without it. The owner's own: a request carrying any Authorization header is refused, cookie or not.
on("POST", "/os/api/rooms/:id/handoff/approve", async (req, res, _u, [id]) => (req.headers.authorization !== undefined ? json(res, 403, ROOMS_OWNER) : json(res, 200, rooms.approve(id, await body(req)))));
on("POST", "/os/api/rooms/:id/handoff/dismiss", async (req, res, _u, [id]) => (req.headers.authorization !== undefined ? json(res, 403, ROOMS_OWNER) : json(res, 200, rooms.dismiss(id, await body(req)))));

// Settings → Web addresses for sharing (server/share-addresses.ts): the owner's own sign-in only. A request carrying an
// Authorization header (an agent key, a project key) is refused, cookie or not, and so is anyone but the owner.
const ADDRESSES_OWNER = { error: `Only ${inst.OWNER} can change the web addresses for sharing.` };
// (and only with sign-in on: an OS that asks nobody for a password can't put itself on a public address, server/config.ts)
const addressesGate = (h: Handler): Handler => (req, res, u, p) =>
  (req.headers.authorization !== undefined || !people.authOn() || people.personOf(req)?.role !== "owner" ? json(res, 403, ADDRESSES_OWNER) : h(req, res, u, p));
on("GET", "/os/api/share-addresses", addressesGate((_q, res) => json(res, 200, shareAddresses.list())));
on("POST", "/os/api/share-addresses/check", addressesGate(async (req, res) => json(res, 200, await shareAddresses.check(await body(req, 4096)))));
// the bridge-only edge server's setup guide (deploy/bridge-only-caddy/README.md), for "Run your own edge server"
on("GET", "/os/api/share-addresses/guide", addressesGate((_q, res) => {
  const markdown = readRepoFile("deploy/bridge-only-caddy/README.md");
  return markdown ? json(res, 200, { markdown }) : json(res, 404, { error: "The setup guide isn’t in this copy of the OS." });
}));
on("DELETE", "/os/api/share-addresses/:host", addressesGate((_q, res, _u, [host]) => json(res, 200, shareAddresses.remove(decodeURIComponent(host)))));

// Settings → AI access (server/ai-access.ts, server/mcp-http.ts, server/mcp-oauth.ts): owner-only scoped access keys
// and Remote MCP setup for ChatGPT, Grok, Claude, and custom workflows. Works even when Crew/Hermes is off.
const AI_ACCESS_OWNER = { error: `Only ${inst.OWNER} can manage AI access.` };
const aiAccessGate = (h: Handler): Handler => (req, res, u, p) =>
  (req.headers.authorization !== undefined || (people.authOn() && people.personOf(req)?.role !== "owner") ? json(res, 403, AI_ACCESS_OWNER) : h(req, res, u, p));
on("GET", "/os/api/ai-access", aiAccessGate((req, res) => {
  const localOrigin = mcpOAuth.publicOriginOf(req);
  const publicMcpUrl = config.mcp.publicUrl ? `${config.mcp.publicUrl}/mcp` : null;
  json(res, 200, {
    connections: aiAccess.list(),
    scopes: AI_SCOPES,
    presets: AI_ACCESS_PRESETS,
    mcpUrl: publicMcpUrl ?? `${localOrigin}/os/mcp`,
    publicMcpUrl,
    authOn: people.authOn(),
    max: aiAccess.MAX_CONNECTIONS,
  });
}));
on("POST", "/os/api/ai-access", aiAccessGate(async (req, res) => {
  const b = await body(req, 16_384);
  if (Array.isArray(b?.scopes) && b.scopes.includes("finance") && financeLock.blocks(req, "/os/api/finance/overview", "GET")) {
    return json(res, 423, { error: "Unlock Finance with your PIN before granting Finance access.", locked: true });
  }
  json(res, 200, aiAccess.create(b));
}));
on("PATCH", "/os/api/ai-access/:id", aiAccessGate(async (req, res, _u, [id]) => {
  const b = await body(req, 16_384);
  const cid = decodeURIComponent(id);
  const existing = aiAccess.get(cid);
  const grantsFinance = Array.isArray(b?.scopes) && b.scopes.includes("finance") && !existing?.scopes.includes("finance");
  const widensFinance = existing?.scopes.includes("finance") && ((b?.enabled !== undefined && Boolean(b.enabled) && !existing.enabled) || (b?.mode === "write" && existing.mode !== "write"));
  if ((grantsFinance || widensFinance) && financeLock.blocks(req, "/os/api/finance/overview", "GET")) {
    return json(res, 423, { error: "Unlock Finance with your PIN before granting or widening Finance access.", locked: true });
  }
  json(res, 200, { connection: aiAccess.update(cid, b) });
}));
on("POST", "/os/api/ai-access/:id/rotate", aiAccessGate((req, res, _u, [id]) => {
  const cid = decodeURIComponent(id);
  const existing = aiAccess.get(cid);
  if (existing?.scopes.includes("finance") && financeLock.blocks(req, "/os/api/finance/overview", "GET")) {
    return json(res, 423, { error: "Unlock Finance with your PIN before rotating a Finance access key.", locked: true });
  }
  json(res, 200, aiAccess.rotateKey(cid));
}));
on("DELETE", "/os/api/ai-access/:id", aiAccessGate((_q, res, _u, [id]) => json(res, 200, aiAccess.remove(decodeURIComponent(id)))));
on("GET", "/os/api/ai-access/guide", aiAccessGate((_q, res) => {
  const markdown = readRepoFile("deploy/mcp-bridge-caddy/README.md");
  return markdown ? json(res, 200, { markdown }) : json(res, 404, { error: "The Remote MCP setup guide isn't in this copy of the OS." });
}));

// Native Multi-AI Memory UI routes (server/memory.ts): owner-only management of Obsidian-compatible Markdown notes.
on("GET", "/os/api/memory", (_q, res, u) => {
  const q = u.searchParams;
  json(res, 200, memory.search({
    q: q.get("q") ?? undefined,
    ai: q.get("ai") ?? undefined,
    kind: q.get("kind") ?? undefined,
    project: q.get("project") ?? undefined,
    tag: q.get("tag") ?? undefined,
    archived: q.get("archived") === "1",
    limit: q.has("limit") ? Number(q.get("limit")) : undefined,
  }));
});
on("GET", "/os/api/memory/:id", (_q, res, _u, [id]) => json(res, 200, memory.get(decodeURIComponent(id))));
on("POST", "/os/api/memory", async (req, res) => json(res, 200, memory.save(await body(req, 200_000), "owner", true)));
on("PATCH", "/os/api/memory/:id", async (req, res, _u, [id]) => json(res, 200, memory.update(decodeURIComponent(id), await body(req, 200_000))));
on("DELETE", "/os/api/memory/:id", (_q, res, _u, [id]) => json(res, 200, memory.remove(decodeURIComponent(id))));

// Settings → Connect an AI (server/connectors.ts): the owner's own, with their key kept here and never sent back. A
// request carrying an Authorization header (an agent key) is refused, cookie or not.
const ROOMS_OWNER = { error: `Only ${inst.OWNER} can do this.` };
const CONNECTORS_OWNER = { error: `Agents can't see or change the connected AIs. Only ${inst.OWNER} can.` };
const connectorsGate = (h: Handler): Handler => (req, res, u, p) => (req.headers.authorization !== undefined ? json(res, 403, CONNECTORS_OWNER) : h(req, res, u, p));
on("GET", "/os/api/connectors", connectorsGate((_q, res) => json(res, 200, { connectors: connectors.list(), max: connectors.MAX_CONNECTORS })));
on("POST", "/os/api/connectors", connectorsGate(async (req, res) => json(res, 200, connectors.create(await body(req)))));
on("PATCH", "/os/api/connectors/:id", connectorsGate(async (req, res, _u, [id]) => json(res, 200, connectors.update(id, await body(req)))));
on("DELETE", "/os/api/connectors/:id", connectorsGate((_q, res, _u, [id]) => json(res, 200, connectors.remove(id))));
on("POST", "/os/api/connectors/:id/test", connectorsGate(async (_q, res, _u, [id]) => json(res, 200, await connectors.test(id))));
// Rooms needs two members or more (server/features.ts): the Hermes agents, the helpers installed here and the connected
// AIs, each counted once. Counted now that those modules are loaded, and again whenever a connected AI is added or
// removed or a room archived. Once rooms exist they stay readable (and Stop works) whatever the count drops to.
features.recount({ members: () => [...installedHelpers(), ...connectors.memberIds()], keep: () => rooms.anyOpen() });
connectors.onChange(() => features.recount());

// Crew search (server/crew-search.ts): one index over every crew conversation, grouped by conversation. The owner-only.
const num = (u: URL, k: string) => (u.searchParams.has(k) && Number.isFinite(Number(u.searchParams.get(k))) ? Number(u.searchParams.get(k)) : undefined);
on("GET", "/os/api/crew/search", (_q, res, u) => json(res, 200, crew.search(u.searchParams.get("q") ?? "", {
  scope: u.searchParams.get("scope") ?? undefined, offset: num(u, "offset"), limit: num(u, "limit"),
})));
on("GET", "/os/api/crew/search/status", (_q, res) => json(res, 200, crew.status()));
on("POST", "/os/api/crew/search/reindex", async (_q, res) => json(res, 200, await crew.reindex()));

on("GET", "/os/api/crew/search/convo", (_q, res, u) => json(res, 200, crew.conversation(u.searchParams.get("key") ?? "", u.searchParams.get("q") ?? "", {
  after: num(u, "after"), before: num(u, "before"),
})));

// Crew → Schedules (server/schedules.ts): every Hermes cron job, system timer and OS loop, read-only. The owner-only.
on("GET", "/os/api/review", (_q, res) => json(res, 200, review.get()));
on("POST", "/os/api/review/run", async (_q, res) => { await review.run(); json(res, 200, review.get()); });
on("POST", "/os/api/review/away", async (req, res) => { const r = review.away((await body(req)).id); r ? json(res, 200, r) : json(res, 404, { error: "no such finding in this morning's review" }); });
on("GET", "/os/api/agent/review", (_q, res) => json(res, 200, review.forAgents()));
on("GET", "/os/api/skills", (_q, res) => json(res, 200, { agents: skills.all().map(({ skills: list, ...a }) => ({ ...a, used: list.filter((s) => s.uses > 0).length })), unusedDays: skills.UNUSED_DAYS }));
on("GET", "/os/api/skills/:profile", (_q, res, _u, [p]) => { const a = skills.forAgent(decodeURIComponent(p)); a ? json(res, 200, { ...a, unusedDays: skills.UNUSED_DAYS, unusedNames: a.skills.filter((s) => skills.isUnused(s)).map((s) => s.name) }) : json(res, 404, { error: "no such agent on this OS" }); });
// the owner's buttons in Schedules: a new job for an agent, Pause / Resume / Run now (Hermes' own commands; never an agent's)
const schedAct = (f: (req: IncomingMessage, a: string[]) => Promise<unknown>) => async (req: IncomingMessage, res: ServerResponse, _u: URL, a: string[]) => {
  if (req.headers.authorization) return json(res, 403, { error: "Only the owner changes schedules here; an agent uses its own cron tool." });
  try { json(res, 200, await f(req, a)); } catch (e: any) { json(res, e instanceof scheduleActions.ScheduleError ? e.status : 500, { error: String(e?.message ?? e) }); }
};
on("POST", "/os/api/schedules/new", schedAct(async (req) => scheduleActions.create(await body(req))));
on("POST", "/os/api/schedules/hermes/:id/time", schedAct(async (req, [id]) => scheduleActions.retime(decodeURIComponent(id), await body(req))));
on("POST", "/os/api/schedules/hermes/:id/:action", schedAct(async (_req, [id, action]) => scheduleActions.act(decodeURIComponent(id), action)));
on("GET", "/os/api/schedules", async (_q, res, u) => json(res, 200, await schedules.list({ tz: u.searchParams.get("tz") ?? undefined, fresh: u.searchParams.get("fresh") === "1" })));
on("GET", "/os/api/schedules/:source/:id/runs", async (_q, res, u, [src, id]) => json(res, 200, await schedules.history(src, decodeURIComponent(id), {
  file: u.searchParams.get("file") ?? undefined, limit: num(u, "limit"),
})));

// Approvals (server/approvals.ts): what an agent is waiting on the owner to OK, from the owner-action-center plugin's store.
// The owner answers here as a third surface ("os") next to Discord and iMessage. Never an agent: these aren't /os/api/agent/*
// routes, and a request carrying an Authorization header (an agent key) is refused even with the login cookie.
const NO_AGENTS = { error: `Agents can't see or answer approvals. Only ${inst.OWNER} can.` };
on("GET", "/os/api/approvals", (req, res) => (req.headers.authorization ? json(res, 403, NO_AGENTS) : json(res, 200, approvals.list())));
on("POST", "/os/api/approvals/:id/decide", async (req, res, _u, [id]) => {
  if (req.headers.authorization) return json(res, 403, NO_AGENTS);
  json(res, 200, await approvals.decide(decodeURIComponent(id), (await body(req)).choice));
});
// a new request → the bell, a banner and a push (high: it gets through quiet hours). The body is the short, already
// redacted title, never the command itself, since it can show on a lock screen.
// One asked in a chat opens that chat, and is the owner's alone (it says what an agent of theirs is doing). With that chat
// open in front of them the buttons are on screen, so it waits a little first: still unanswered, they may have walked off,
// and the agent only waits so long.
const LOOKING_MS = Number(process.env.BWOS_APPROVAL_LOOKING_MS) || 30_000;
approvals.onNewPending((a) => {
  const chat = a.chat?.session ? { profile: a.chat.profile, session: a.chat.session } : null;
  const tell = () => {
    try {
      notify.notify({ category: "approvals", urgency: "high", key: `approval:${a.id}`, title: `${a.agent} wants your OK`, body: a.title, ...(a.chat ? { owner: true } : {}),
        url: chat ? `/?crew=chat&profile=${encodeURIComponent(chat.profile)}&session=${encodeURIComponent(chat.session)}` : "/?crew=approvals" });
    } catch (e: any) { console.error(`bwos: approval notification: ${e?.message ?? e}`); }
  };
  if (chat && notify.lookingAt(`comms:${chat.profile}:${chat.session}`)) setTimeout(() => { if (chatApprovals.waits(a.id) && features.on("approvals")) tell(); }, LOOKING_MS).unref();
  else tell();
});
// Notifications (server/notify.ts): the bell, the live channel open tabs listen on, and the devices that get Web Push.
// The owner-only (cookie). Agents have no route here: they reach the owner on Discord, never through his phone.
// A notice raised for the owner alone (a channel's Needs you names the channel) is kept from every other sign-in: its
// list, its count and its live stream.
// the owner's own sign-in: never a request carrying an Authorization header (an agent's key, a project's), cookie or not, so
// an owner-only notice (Messages, a channel's) never reaches one through the list, the stream, a count or a mark
const ownerHere = (req: IncomingMessage) => req.headers.authorization === undefined && (people.personOf(req)?.role ?? "owner") === "owner";
// the owner's own sign-in, on an OS that asks for one: what needs it (Messages' notices) is never shown to whoever is at
// the machine of an OS whose sign-in was taken off
const signedHere = (req: IncomingMessage) => people.authOn() && ownerHere(req);
on("GET", "/os/api/notify", (req, res, u) => json(res, 200, notify.list({ limit: num(u, "limit"), before: u.searchParams.get("before") ?? undefined, owner: ownerHere(req), signed: signedHere(req) })));
// the owner's tabs also keep it for Crew alone (Notifications off); anyone else only while Notifications is on
on("GET", "/os/api/notify/stream", (req, res, u) => notify.stream(req, res, u, ownerHere(req), signedHere(req)));
on("POST", "/os/api/notify/read", async (req, res) => json(res, 200, notify.markRead(await body(req), ownerHere(req), signedHere(req))));
on("POST", "/os/api/notify/clear", async (req, res) => json(res, 200, notify.clear(await body(req), ownerHere(req), signedHere(req))));
on("POST", "/os/api/notify/presence", async (req, res) => json(res, 200, notify.presence(await body(req))));
on("GET", "/os/api/notify/settings", (req, res) => json(res, 200, notify.overview(ownerHere(req))));
on("PUT", "/os/api/notify/settings", async (req, res) => json(res, 200, notify.saveSettings(await body(req))));
// a device for push is the owner's: what reaches it (Messages' notices among them) is the owner's alone. Their own
// sign-in only, never a request that carries a key (an agent's), cookie or not; the others are refused before this
// (server/people.ts: none of them lists these routes)
const PUSH_OWNER = { error: "Only the owner adds or changes a device for notifications." };
const deviceGate = (h: Handler): Handler => (req, res, u, p) => (req.headers.authorization !== undefined || people.personOf(req)?.role !== "owner" ? json(res, 403, PUSH_OWNER) : h(req, res, u, p));
on("POST", "/os/api/notify/devices", deviceGate(async (req, res) => json(res, 200, notify.addDevice(await body(req)))));
on("POST", "/os/api/notify/devices/renew", deviceGate(async (req, res) => json(res, 200, notify.renewDevice(await body(req)))));
on("PATCH", "/os/api/notify/devices/:id", deviceGate(async (req, res, _u, [id]) => json(res, 200, notify.updateDevice(id, await body(req)))));
on("DELETE", "/os/api/notify/devices/:id", deviceGate((_q, res, _u, [id]) => json(res, 200, notify.removeDevice(id))));
on("POST", "/os/api/notify/devices/:id/test", deviceGate(async (_q, res, _u, [id]) => json(res, 200, await notify.testDevice(id))));

// Help: the how-to videos in the Library, or the standard ones from baselynos.app (server/help.ts, help-pack.ts); only the
// files their lists name are served
on("GET", "/os/api/help/lessons", async (_q, res) => json(res, 200, await help.shown()));
on("GET", "/os/api/help/file", async (req, res, u) => {
  const path = u.searchParams.get("path") ?? "";
  // a video or its captions: what the phone asked for and how it went, in the report (server/help.ts report)
  if (/\.(mp4|vtt)$/i.test(path)) {
    const t0 = Date.now(), write = res.write.bind(res);
    let sent = 0; // bytes handed to the connection; with done false, the phone stopped it after that many
    res.write = ((chunk: any, ...rest: any[]) => { sent += chunk?.length ?? 0; return (write as any)(chunk, ...rest); }) as typeof res.write;
    res.on("close", () => help.report({ kind: "file", file: help.fileName(path), range: String(req.headers.range ?? "").slice(0, 40), status: res.statusCode,
      sent, done: res.writableFinished, ms: Date.now() - t0, ua: String(req.headers["user-agent"] ?? "").slice(0, 200) }));
  }
  const file = await help.videoFile(path);
  if (!res.destroyed) sendFile(req, res, file, "no-cache", true); // (a phone may have gone while a first play was fetched)
});
// the Help and Training players' report-back (src/views/help.tsx): what the player said, into the same report
on("POST", "/os/api/help/report", async (req, res) => { help.report(help.playerSaid(await body(req, 8_000), req.headers["user-agent"])); json(res, 200, { ok: true }); });

// Library
on("GET", "/os/api/library/tree", async (_q, res) => json(res, 200, await library.tree()));
on("GET", "/os/api/library/list", async (_q, res, u) => {
  const items = await library.list(u.searchParams.get("folder") ?? "", {
    recursive: u.searchParams.get("recursive") === "1", type: u.searchParams.get("type") ?? undefined,
    generated: u.searchParams.get("generated") === "1", limit: Number(u.searchParams.get("limit")) || undefined,
    projects: u.searchParams.has("projects") ? (u.searchParams.get("projects") ?? "").split(",").filter(Boolean) : undefined,
    tag: u.searchParams.get("tag") || undefined,
  });
  json(res, 200, u.searchParams.get("sizes") === "1" ? await library.withSizes(items) : items); // a gallery placing tiles before they load
});
// Library tags (server/library.ts): every tag in use; set a file's tags
on("GET", "/os/api/library/tags", (_q, res) => json(res, 200, { tags: library.allTags() }));
on("POST", "/os/api/library/tags", async (req, res) => { const b = await body(req); json(res, 200, library.setTags(String(b?.path ?? ""), b?.tags)); });
// ?download=1: the browser saves it (Studio's and the lightbox's Download), under its own name
// (opened once and checked on what was opened, then sent from that: a hard link in the Library to one of the OS's private
// files, Connect an AI's store or Channels' folder included, is refused by what it is; nothing can be swapped in between the check and the read)
on("GET", "/os/api/library/file", async (req, res, u) => {
  const { abs, base } = await library.assetAt(u.searchParams.get("path") ?? "");
  const file = await files.openAside(abs, base);
  try { sendFile(req, res, file, "no-cache", true, u.searchParams.get("download") === "1" ? { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(abs))}` } : {}); }
  finally { file.close(); }
});
on("GET", "/os/api/library/thumb", async (req, res, u) => {
  const t = await library.thumb(u.searchParams.get("path") ?? "", Math.min(Number(u.searchParams.get("w")) || 480, 1200));
  if (!t) return json(res, 404, { error: "no thumbnail" });
  sendFile(req, res, t, "private, max-age=86400");
});
on("POST", "/os/api/library/upload", async (req, res, u) => {
  // the owner's own upload: its name as given, or the standard one when he chose that (Settings → Spaces); a Studio tool's
  // result keeps the name the tool gave it
  const given = u.searchParams.get("name") ?? "upload";
  const up = await library.upload(u.searchParams.get("folder") ?? "Inbox", u.searchParams.get("studio") ? given : spaces.uploadName(given), req);
  // Studio → Image tools saving a result: tag it as Studio's, so it shows in Studio's Recent and says which tool made it
  const tool = u.searchParams.get("studio") ?? "";
  if (/^(resize|compress|remove-bg|vectorize)$/.test(tool) && up?.path) library.setMeta(up.path, { agent: "studio", preset: `tool:${tool}`, createdAt: new Date().toISOString() });
  const profile = u.searchParams.get("chatAgent");
  const chatRef = profile && rememberChatUpload(profile, given, up);
  json(res, 200, { ...up, ...(chatRef && { chatRef }) });
});
on("POST", "/os/api/library/move", async (req, res) => { const b = await body(req); json(res, 200, { path: library.move(b.from, b.to) }); });
on("POST", "/os/api/library/folder", async (req, res) => { const b = await body(req); json(res, 200, { path: library.makeFolder(b.parent ?? "", b.name) }); });
on("POST", "/os/api/library/archive", async (req, res) => { library.archive((await body(req)).path); json(res, 200, { ok: true }); });
on("POST", "/os/api/library/reveal", async (req, res) => { library.reveal((await body(req)).path); json(res, 200, { ok: true }); });

// YouTube downloads (server/youtube.ts): a video + thumbnail + info.json + transcript into one Library folder. The owner-only.
on("GET", "/os/api/youtube/status", async (_q, res) => json(res, 200, await youtube.status()));
// Music (server/music.ts): lists of songs (a CSV, or one at a time) downloaded one by one as tagged MP3s into a Library
// folder. The owner's routes, then the agents': they import, add, change tags and start a list, never take anything off.
on("GET", "/os/api/music", async (_q, res) => json(res, 200, { lists: music.all(), status: await music.status() }));
on("POST", "/os/api/music/lists", async (req, res) => json(res, 200, music.createList(await body(req), "owner")));
on("POST", "/os/api/music/import", async (req, res) => json(res, 200, music.importList(await body(req, 5_000_000), "owner")));
on("GET", "/os/api/music/lists/:id", (_q, res, _u, [id]) => json(res, 200, music.get(id)));
on("PATCH", "/os/api/music/lists/:id", async (req, res, _u, [id]) => json(res, 200, music.renameList(id, await body(req))));
on("DELETE", "/os/api/music/lists/:id", (_q, res, _u, [id]) => json(res, 200, music.removeList(id)));
on("POST", "/os/api/music/lists/:id/tracks", async (req, res, _u, [id]) => json(res, 200, music.addTrack(id, await body(req), "owner")));
on("PATCH", "/os/api/music/lists/:id/tracks/:tid", async (req, res, _u, [id, tid]) => json(res, 200, await music.updateTrack(id, tid, await body(req), { fix: true })));
on("DELETE", "/os/api/music/lists/:id/tracks/:tid", (_q, res, _u, [id, tid]) => json(res, 200, music.removeTrack(id, tid)));
on("POST", "/os/api/music/lists/:id/start", async (req, res, _u, [id]) => json(res, 200, music.start(id, { retry: !!(await body(req))?.retry })));
on("POST", "/os/api/music/lists/:id/stop", (_q, res, _u, [id]) => json(res, 200, music.stop(id)));
on("POST", "/os/api/music/folders", async (req, res) => json(res, 200, await music.addFolder(await body(req), "owner")));
on("GET", "/os/api/music/lists/:id/tracks/:tid/file", (req, res, _u, [id, tid]) => sendFile(req, res, music.fileFor(id, tid), "no-cache", true));
on("GET", "/os/api/music/lists/:id/tracks/:tid/cover", async (_q, res, _u, [id, tid]) => {
  const pic = await music.coverFor(id, tid);
  if (!pic) return json(res, 404, { error: "no cover" });
  res.writeHead(200, { "content-type": pic.mime, "content-length": String(pic.data.length), "cache-control": "private, no-cache", "x-content-type-options": "nosniff" });
  res.end(pic.data);
});
on("GET", "/os/api/music/lists/:id/tracks/:tid/info", async (_q, res, _u, [id, tid]) => json(res, 200, await music.trackInfo(id, tid)));
on("POST", "/os/api/music/lists/:id/details", async (req, res, _u, [id]) => json(res, 200, music.startDetails(id, { again: !!(await body(req))?.again })));
on("POST", "/os/api/music/lists/:id/details/stop", (_q, res, _u, [id]) => json(res, 200, music.stopDetails(id)));
on("POST", "/os/api/music/lists/:id/apply", async (req, res, _u, [id]) => json(res, 200, music.startApply(id, (await body(req)) ?? {})));
on("POST", "/os/api/music/lists/:id/apply/stop", (_q, res, _u, [id]) => json(res, 200, music.stopApply(id)));
on("POST", "/os/api/music/lists/:id/tracks/:tid/details/skip", (_q, res, _u, [id, tid]) => json(res, 200, music.skipDetails(id, tid)));
on("POST", "/os/api/music/lists/:id/scan", async (_q, res, _u, [id]) => json(res, 200, await music.scanFolder(id, "owner")));
on("POST", "/os/api/music/lists/:id/check", async (req, res, _u, [id]) => json(res, 200, await music.startCheck(id, { again: !!(await body(req))?.again })));
on("POST", "/os/api/music/lists/:id/check/stop", (_q, res, _u, [id]) => json(res, 200, music.stopCheck(id)));
on("POST", "/os/api/music/lists/:id/fix", (_q, res, _u, [id]) => json(res, 200, music.fixFlagged(id)));
on("POST", "/os/api/music/lists/:id/tracks/:tid/fix", (_q, res, _u, [id, tid]) => json(res, 200, music.fixTrack(id, tid)));
on("POST", "/os/api/music/lists/:id/tracks/:tid/ok", (_q, res, _u, [id, tid]) => json(res, 200, music.confirmTrack(id, tid)));
// Trim & restore: the owner's alone (no agent route, no CLI): cuts start/end of a saved MP3, keeping its original in Trim originals
on("POST", "/os/api/music/lists/:id/tracks/:tid/trim", async (req, res, _u, [id, tid]) => json(res, 200, await music.trimIntro(id, tid, (await body(req)) ?? {})));
on("POST", "/os/api/music/lists/:id/tracks/:tid/trim/restore", async (req, res, _u, [id, tid]) => json(res, 200, await music.restoreTrim(id, tid, (await body(req)) ?? {})));
on("GET", "/os/api/agent/music", async (_q, res) => json(res, 200, { lists: music.all(), status: await music.status() }));
on("POST", "/os/api/agent/music", async (req, res) => json(res, 200, music.importList(await body(req, 5_000_000), agentOf(req)!)));
on("GET", "/os/api/agent/music/:id", (_q, res, _u, [id]) => json(res, 200, music.get(id)));
on("POST", "/os/api/agent/music/:id/tracks", async (req, res, _u, [id]) => json(res, 200, music.addTrack(id, await body(req), agentOf(req)!)));
on("PATCH", "/os/api/agent/music/:id/tracks/:tid", async (req, res, _u, [id, tid]) => json(res, 200, await music.updateTrack(id, tid, await body(req))));
on("POST", "/os/api/agent/music/:id/start", async (req, res, _u, [id]) => json(res, 200, music.start(id, { retry: !!(await body(req))?.retry })));
on("POST", "/os/api/agent/music/:id/stop", (_q, res, _u, [id]) => json(res, 200, music.stop(id)));
on("POST", "/os/api/agent/music/:id/details", async (req, res, _u, [id]) => json(res, 200, music.startDetails(id, { again: !!(await body(req))?.again })));
on("POST", "/os/api/agent/music/:id/apply", async (req, res, _u, [id]) => json(res, 200, music.startApply(id, (await body(req)) ?? {})));
on("POST", "/os/api/agent/music/:id/scan", async (req, res, _u, [id]) => json(res, 200, await music.scanFolder(id, agentOf(req)!)));
on("POST", "/os/api/agent/music/:id/check", async (req, res, _u, [id]) => json(res, 200, await music.startCheck(id, { again: !!(await body(req))?.again })));
on("POST", "/os/api/agent/music/:id/fix", async (req, res, _u, [id]) => json(res, 200, music.fixFor(id, (await body(req)) ?? {})));

// YouTube for agents: save a video (with its transcript and details) into a Library folder or a project's Assets, with
// tags; follow your own downloads; check this machine can download at all. Same caps and one-at-a-time queue as the owner's.
const ytShape = (j: youtube.Job) => ({ id: j.id, url: j.url, state: j.state, stage: j.stage, progress: j.progress, title: j.title, channel: j.channel, duration: j.duration, saveTo: j.saveTo, folder: j.folder, files: j.files, labels: j.labels ?? [], transcript: j.transcript.state, error: j.error, createdAt: j.createdAt, endedAt: j.endedAt });
on("GET", "/os/api/agent/youtube/status", async (_q, res) => { const s = await youtube.status(); json(res, 200, { ytdlp: { installed: s.ytdlp.installed, version: s.ytdlp.version ?? null, ageDays: s.ytdlp.ageDays }, ffmpeg: s.ffmpeg, transcripts: s.whisper ? "captions, else Whisper" : "captions only", saveTo: s.saveTo, caps: s.caps, queued: s.queued }); });
on("GET", "/os/api/agent/youtube", (req, res) => json(res, 200, youtube.list().filter((j) => j.by === agentOf(req)).map(ytShape)));
on("GET", "/os/api/agent/youtube/:id", (req, res, _u, [id]) => { const j = youtube.get(id); if (j.by !== agentOf(req)) throw Object.assign(new Error("that download isn't yours"), { code: 404 }); json(res, 200, ytShape(j)); });
on("POST", "/os/api/agent/youtube", async (req, res) => {
  const b = await body(req, 20_000), who = agentOf(req)!;
  if (youtube.list().filter((j) => j.by === who && ["queued", "probing", "downloading", "processing", "saving"].includes(j.state)).length >= 10) throw Object.assign(new Error("you have 10 downloads waiting; let them finish first"), { code: 429 });
  const project = projectRef(b?.project, req);
  const saveTo = typeof b?.folder === "string" && b.folder.trim() ? b.folder.trim() : project ? `~${project}/YouTube` : undefined;
  json(res, 200, ytShape(await youtube.start({ url: b?.url, saveTo, labels: b?.tags }, who)));
});
// Songs for agents: make one (into a Library folder, or a project's Assets/Audio) and follow your own
on("GET", "/os/api/agent/songs", async (req, res) => { const st = await songs.status(); json(res, 200, { status: { ok: st.ok, error: st.error, queue: st.queue, limits: st.limits }, jobs: songs.list().filter((j) => j.by === agentOf(req)) }); });
// Studio → Motion and its Edit Bay, read-only for agents: the films, their versions and the notes the owner left on frames
on("GET", "/os/api/agent/motion", (_q, res) => json(res, 200, motion.agentList()));
on("GET", "/os/api/agent/motion/:id", (_q, res, _u, [id]) => json(res, 200, motion.agentGet(id)));
on("GET", "/os/api/agent/songs/:id", (req, res, _u, [id]) => { const j = songs.get(id); if (j.by !== agentOf(req)) throw Object.assign(new Error("that song isn't yours"), { code: 404 }); json(res, 200, j); });
on("POST", "/os/api/agent/songs", async (req, res) => {
  const b = await body(req, 100_000), who = agentOf(req)!;
  const project = projectRef(b?.project, req);
  const saveTo = typeof b?.folder === "string" && b.folder.trim() ? b.folder.trim() : project ? `~${project}/Audio` : "Inbox/Studio/Songs";
  json(res, 200, await songs.make({ ...b, saveTo }, who));
});
on("GET", "/os/api/youtube/jobs", (_q, res) => json(res, 200, youtube.list()));
on("POST", "/os/api/youtube/jobs", async (req, res) => json(res, 200, await youtube.start(await body(req, 20_000))));
on("GET", "/os/api/youtube/jobs/:id", (_q, res, _u, [id]) => json(res, 200, youtube.get(id)));
on("POST", "/os/api/youtube/jobs/:id/cancel", (_q, res, _u, [id]) => json(res, 200, youtube.cancel(id)));
on("POST", "/os/api/youtube/jobs/:id/retry", async (req, res, _u, [id]) => json(res, 200, youtube.retry(id, (await body(req)).step)));

// Workspace files ("ws" is a workspace number, or "p:<project id>" for a project folder)
on("GET", "/os/api/files/workspaces", (_q, res) => json(res, 200, files.workspaces()));
on("GET", "/os/api/files/list", async (_q, res, u) => json(res, 200, await files.listDir(files.wsOf(u.searchParams.get("ws")), u.searchParams.get("path") ?? "")));
on("GET", "/os/api/files/read", async (_q, res, u) => {
  const f = await files.readFile(files.wsOf(u.searchParams.get("ws")), u.searchParams.get("path") ?? "");
  json(res, 200, { kind: f.kind, size: f.size, abs: f.abs, writable: f.writable, content: "content" in f ? f.content : undefined });
});
on("GET", "/os/api/files/raw", async (req, res, u) => {
  const { file } = await files.openWorkspaceFile(files.wsOf(u.searchParams.get("ws")), u.searchParams.get("path") ?? "");
  try { sendFile(req, res, file, "no-cache", true); }
  finally { file.close(); }
});
// Writing to the NAS workspace (server/files.ts enforces the NAS filing rules; code workspaces stay read-only)
on("POST", "/os/api/files/write", async (req, res) => { const b = await body(req, 3_000_000); json(res, 200, files.writeText(files.wsOf(b.ws), String(b.path ?? ""), String(b.content ?? ""), !!b.create)); });
on("POST", "/os/api/files/mkdir", async (req, res) => { const b = await body(req); json(res, 200, files.makeDir(files.wsOf(b.ws), String(b.path ?? ""))); });
on("POST", "/os/api/files/upload", async (req, res, u) => {
  const ws = files.wsOf(u.searchParams.get("ws")), given = u.searchParams.get("name") ?? "";
  // into a project's folder: the standard name when the owner chose it; any other workspace keeps the name as given
  json(res, 200, await files.upload(ws, u.searchParams.get("folder") ?? "", typeof ws === "string" && given ? spaces.uploadName(given) : given, req));
});

// ↓ File previews (server/preview.ts: sandboxed HTML and its relative assets) register their routes here.
// The owner-only, like Approvals: a request carrying an Authorization header (an agent key) is refused even with the cookie.
// The ticket these hand out is used at /os/preview/<ticket>/… (before the router, below): it is not a login.
// Previews have no switch of their own and stay when Office is off (Files, the Library, Projects and chats all show
// them); a workspace file's goes off with Files, like /os/api/files itself (server/preview.ts).
const previewGate = (h: Handler): Handler => (req, res, u, p) => (req.headers.authorization ? json(res, 403, { error: `Agents can't open file previews. Only ${inst.OWNER} can.` }) : h(req, res, u, p));
on("GET", "/os/api/preview/info", previewGate(async (_q, res, u) => json(res, 200, await preview.info(preview.sourceOf(u)))));
on("GET", "/os/api/preview/thumb", previewGate(async (req, res, u) => {
  const t = await preview.thumb(preview.sourceOf(u), Math.min(Number(u.searchParams.get("w")) || 1200, 1200));
  if (!t) return json(res, 404, { error: "no thumbnail" });
  const file = files.openPublicFile(t, dirname(t));
  try { sendFile(req, res, file, "private, max-age=86400", true); }
  finally { file.close(); }
}));
on("POST", "/os/api/preview/html", previewGate(async (req, res) => json(res, 200, await preview.mint(await body(req, 20_000)))));
// a plain link ("open in a new tab") can't POST first: this mints the same ticket and sends the tab to the sandboxed page
on("GET", "/os/api/preview/open", previewGate(async (_q, res, u) => { const { url } = await preview.mint(preview.sourceOf(u)); res.writeHead(303, { location: url, "cache-control": "no-store", "referrer-policy": "no-referrer" }); res.end(); }));

// ?from=<chat> (server/linked.ts): a file linked in that chat, anywhere unless blocked. The owner's only, never an agent key's.
const fromOf = (req: IncomingMessage, u: URL) => {
  const from = u.searchParams.get("from") ?? "";
  if (from && req.headers.authorization) throw Object.assign(new Error(`Agents can't open files from a chat. Only ${inst.OWNER} can.`), { code: 403 });
  return from;
};

// Office (server/office.ts): documents, spreadsheets, decks and PDFs edited in the browser. "loc" is "f/<workspace>/<path>"
// or "l/<library path>", resolved by the Files workspaces' and the Library's own checks, or "c/<chat>/<path>", a file
// linked in a chat, opened read-only (server/linked.ts; never with an agent key). Saving sends the rev the editor
// last saw; a file that changed on disk since is refused with 409. The owner-only; off (404) while the "office" feature is
// off (the feature gate below asks ROUTES in src/lib/instance-defs.ts before any of these run).
const loc = (u: URL, req?: IncomingMessage) => {
  const l = u.searchParams.get("loc") ?? "";
  if (l.startsWith("c/") && req?.headers.authorization) throw Object.assign(new Error(`Agents can't open files from a chat. Only ${inst.OWNER} can.`), { code: 403 });
  return l;
};
on("GET", "/os/api/office/open", async (req, res, u) => { const at = loc(u, req); await office.chatsRead([at]); json(res, 200, office.open(at)); });
// Dictation (server/office-voice.ts): the owner's own, like the signatures; an agent key gets 403 even with the cookie.
// GET says whether this OS has a Whisper service at all (no service: no mic is shown).
const voiceGate = (h: Handler): Handler => (req, res, u, p) => (req.headers.authorization ? json(res, 403, { error: `Agents can't use dictation. Only ${inst.OWNER} can.` }) : h(req, res, u, p));
on("GET", "/os/api/office/voice", voiceGate((_q, res) => json(res, 200, { on: officeVoice.voiceOn() })));
on("POST", "/os/api/office/voice", voiceGate(async (req, res) => json(res, 200, await officeVoice.transcribe(req))));
// Voice mode (server/speech.ts): the owner's own, like dictation; an agent key gets 403 even with the cookie. GET says
// whether this OS has a voice service and lists its voices with their numbers and this person's pick; PUT pick keeps a
// person's voice and speed; sample/:voice plays a voice's sample; POST is one piece of a reply, as MP3, kept nowhere.
const speechGate = (h: Handler): Handler => (req, res, u, p) => (req.headers.authorization ? json(res, 403, { error: `Agents can't use voice mode. Only ${inst.OWNER} can.` }) : h(req, res, u, p));
const personName = (req: IncomingMessage) => people.personOf(req)?.name ?? "owner";
on("GET", "/os/api/speech", speechGate(async (req, res) => json(res, 200, await speech.status(personName(req)))));
on("PUT", "/os/api/speech/pick", speechGate(async (req, res) => json(res, 200, { pick: await speech.setPick(personName(req), await body(req, 4_000)) })));
on("GET", "/os/api/speech/sample/:voice", speechGate(async (_q, res, _u, [voice]) => {
  const audio = await speech.sample(decodeURIComponent(voice));
  res.writeHead(200, { "content-type": "audio/mpeg", "content-length": audio.length, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
  res.end(audio);
}));
on("POST", "/os/api/speech", speechGate(async (req, res) => {
  // the page stopped (Stop, another reply): the request goes, and an xAI piece's helper is stopped with it
  const gone = new AbortController();
  res.on("close", () => { if (!res.writableFinished) gone.abort(); });
  const input = await body(req, 32_000);
  if (holdsPrivateReplyLine(input?.text)) return json(res, 400, { error: SECRET_NOT_CHAT });
  const r = await speech.speak(personName(req), input, gone.signal);
  res.writeHead(200, { "content-type": "audio/mpeg", "content-length": r.audio.length, "cache-control": "no-store", "x-voice": r.voice, "x-ms": String(r.ms),
    ...(r.fallback ? { "x-fallback": r.fallback, "x-voice-asked": r.asked ?? "" } : {}) });
  res.end(r.audio);
}));
// Names to spell right when they're heard (server/spoken-names.ts). The owner's only: they're the people around them.
const ownerNames = (h: Handler): Handler => (req, res, u, p) =>
  !people.authOn() ? json(res, 403, { error: "Turn on the owner sign-in to keep a list of names here.", plain: true })
    : req.headers.authorization === undefined && people.personOf(req)?.role === "owner" ? h(req, res, u, p) : json(res, 403, { error: `Only ${inst.OWNER} can see or change these names.`, plain: true });
on("GET", "/os/api/voice/names", ownerNames((_q, res) => json(res, 200, { names: spokenNames.readSpokenNames() })));
on("PATCH", "/os/api/voice/names", ownerNames(async (req, res) => json(res, 200, { names: spokenNames.changeSpokenNames(await body(req, 16_384)) })));
// Live Voice (Realtime) bridge (server/realtime-voice.ts): owner-only BYOK duplex voice relay (xAI + OpenAI).
const realtimeVoiceOwner = (req: IncomingMessage) =>
  people.authOn() && req.headers.authorization === undefined && people.personOf(req)?.role === "owner";
const realtimeVoiceDenied = { error: "Owner sign-in is required.", plain: true };
const realtimeVoiceGate = (h: Handler): Handler => (req, res, u, p) =>
  realtimeVoiceOwner(req) ? h(req, res, u, p) : json(res, 403, realtimeVoiceDenied);
on("GET", "/os/api/voice/realtime/config", realtimeVoiceGate((_q, res) => json(res, 200, realtimeVoice.getStatus())));
on("PATCH", "/os/api/voice/realtime/config", realtimeVoiceGate(async (req, res) => json(res, 200, realtimeVoice.updateConfig(await body(req, 16_384)))));
on("GET", realtimeVoice.WS_PATH, realtimeVoiceGate((_q, res, u) => {
  const c = realtimeVoice.precheckUpgrade(u.searchParams.get("agent") ?? "");
  return c.ok ? json(res, 426, { error: "WebSocket upgrade required." }) : json(res, c.status, { error: c.reason, code: c.code, plain: true });
}));
// Chat autocomplete (server/chat-complete.ts; Settings → Features → Chat autocomplete, off until the owner turns it on):
// the end of the Crew message box goes to the completion model in the config, and a few words come back. The owner's own,
// signed in: an agent key gets 403 even with the cookie, so does anyone but the owner, and so does an OS that asks nobody
// to sign in (any process on the machine would pass for the owner there; server/features.ts makes it absent too). The
// page stopping (another key, Send, another chat) stops the model's request with it. Who's asking is settled before the
// body is read; the rate limit and how many at once come next (chatComplete.handle).
const COMPLETE_OWNER = { error: `Agents can't use chat autocomplete. Only ${inst.OWNER} can, signed in.` };
on("POST", "/os/api/crew/complete", async (req, res) => {
  if (req.headers.authorization !== undefined || !people.authOn() || people.personOf(req)?.role !== "owner") {
    res.setHeader("connection", "close");
    return json(res, 403, COMPLETE_OWNER);
  }
  const r = await chatComplete.handle(personName(req), req, res);
  if (res.destroyed || res.headersSent) return;
  if (r.close) res.setHeader("connection", "close"); // a body left unread isn't waited for
  json(res, r.status, r.body);
});
// The helper panel (server/office-helper.ts): the document goes to the helper the owner picked, and only there. The owner's
// own: an agent key gets 403 even with the cookie.
const helperGate = (h: Handler): Handler => (req, res, u, p) => (req.headers.authorization ? json(res, 403, { error: `Agents can't use the document helper. Only ${inst.OWNER} can.` }) : h(req, res, u, p));
on("POST", "/os/api/office/helper", helperGate(async (req, res) => json(res, 200, await officeHelper.run(await body(req, 400_000)))));
// Spreadsheets' helper panel (server/office-sheet-helper.ts), behind the same gate: the owner's own.
on("POST", "/os/api/office/sheet-helper", helperGate(async (req, res) => json(res, 200, await officeSheetHelper.run(await body(req, 400_000)))));
// the PDF editor's helper panel (server/office-pdf-helper.ts), behind the same gate: the owner's own.
on("POST", "/os/api/office/pdf-helper", helperGate(async (req, res) => json(res, 200, await officePdfHelper.run(await body(req, 400_000)))));
// AI check in Documents (server/office-aicheck.ts): the document's words go to Winston AI, and only when the owner presses
// Check. The owner's own: an agent key gets 403 even with the cookie. GET says whether this OS has a Winston key at all
// (no key: no AI check tab) and the credits Winston last said were left.
const aiCheckGate = (h: Handler): Handler => (req, res, u, p) => (req.headers.authorization ? json(res, 403, { error: `Agents can't use AI check. Only ${inst.OWNER} can.` }) : h(req, res, u, p));
// (schoolWs: the School folder's workspace, so the editor knows schoolwork when it sees it)
on("GET", "/os/api/office/aicheck", aiCheckGate((_q, res) => json(res, 200, { ...officeAiCheck.status(), schoolWs: features.on("files") ? files.workspaces().find((w) => w.school)?.index ?? null : null })));
on("POST", "/os/api/office/aicheck", aiCheckGate(async (req, res) => json(res, 200, await officeAiCheck.check(await body(req, 700_000)))));
on("GET", "/os/api/office/file", async (req, res, u) => { const at = loc(u, req); await office.chatsRead([at]); const f = office.fileOf(at); sendFile(req, res, f.abs, "no-store", true, { "x-office-rev": f.rev }); });
on("PUT", "/os/api/office/file", async (req, res, u) => json(res, 200, await office.save(loc(u), req, { rev: u.searchParams.get("rev") ?? "", original: u.searchParams.get("original") === "1" })));
on("POST", "/os/api/office/create", async (req, res, u) => json(res, 200, await office.create(u.searchParams.get("folder") ?? "", u.searchParams.get("name") ?? "", req)));
on("GET", "/os/api/office/recent", async (_q, res) => { await office.chatsRead(); json(res, 200, office.recent()); });
on("DELETE", "/os/api/office/recent", (_q, res, u) => json(res, 200, office.forget(loc(u))));
on("GET", "/os/api/office/folders", (_q, res, u) => json(res, 200, office.folders(u.searchParams.get("project"))));
on("GET", "/os/api/office/locate", async (req, res, u) => { const at = u.searchParams.get("path") ?? "", from = fromOf(req, u); if (from) await office.chatsRead([linkedLoc(from, at)]); json(res, 200, office.locate(at, from)); });
// ↓ Signatures and digital signing (server/office-sign.ts) register their routes here.
// The owner-only, like approvals: a request carrying an Authorization header (an agent key) is refused even with the login
// cookie. The private key never crosses any of these: "cert" answers with public facts, "sign" with the new file's meta.
const signGate = (h: Handler): Handler => (req, res, u, p) => (req.headers.authorization ? json(res, 403, { error: `Agents can't use the saved signatures or the signing certificate. Only ${inst.OWNER} can.` }) : h(req, res, u, p));
on("GET", "/os/api/office/signatures", signGate((_q, res) => json(res, 200, officeSign.signatures())));
on("GET", "/os/api/office/signatures/:id", signGate((req, res, _u, [id]) => sendFile(req, res, officeSign.signatureFile(id), "no-store", true)));
on("POST", "/os/api/office/signatures", signGate(async (req, res, u) => json(res, 200, await officeSign.addSignature(req, u))));
on("DELETE", "/os/api/office/signatures/:id", signGate((_q, res, _u, [id]) => json(res, 200, officeSign.removeSignature(id))));
on("GET", "/os/api/office/cert", signGate((_q, res) => json(res, 200, officeSign.cert())));
on("POST", "/os/api/office/cert", signGate(async (req, res) => json(res, 200, await officeSign.createCert(req))));
on("POST", "/os/api/office/cert/import", signGate(async (req, res) => json(res, 200, await officeSign.importCert(req))));
on("POST", "/os/api/office/cert/peek", signGate(async (req, res) => json(res, 200, await officeSign.peekCert(req)))); // "use once": read a .p12, keep nothing
on("DELETE", "/os/api/office/cert", signGate((_q, res) => json(res, 200, officeSign.removeCert())));
on("POST", "/os/api/office/sign", signGate(async (req, res, u) => json(res, 200, await officeSign.sign(req, u))));
on("GET", "/os/api/office/verify", signGate(async (_q, res, u) => json(res, 200, await officeSign.verifyFile(loc(u)))));
on("POST", "/os/api/office/verify", signGate(async (req, res) => json(res, 200, await officeSign.verifyBody(req))));
// ↓ Signing with a CAC (server/office-cac.ts): the owner's routes go through signGate like the ones above; the helper's
// (/os/api/signer/*) take only a paired device secret (trusted(), above), so an agent key can't make or see a CAC job.
on("GET", "/os/api/office/cac", signGate((_q, res) => json(res, 200, officeCac.state())));
on("POST", "/os/api/office/cac/pair", signGate((_q, res) => json(res, 200, officeCac.newPairing())));
on("DELETE", "/os/api/office/cac/pair", signGate((_q, res) => json(res, 200, officeCac.cancelPairing())));
on("DELETE", "/os/api/office/cac/devices/:id", signGate((_q, res, _u, [id]) => json(res, 200, officeCac.unpair(id))));
on("POST", "/os/api/office/cac/sign", signGate(async (req, res, u) => json(res, 200, await officeCac.sign(req, u))));
on("GET", "/os/api/office/cac/jobs/:id", signGate(async (_q, res, u, [id]) => json(res, 200, await officeCac.job(id, u, res))));
on("DELETE", "/os/api/office/cac/jobs/:id", signGate((_q, res, _u, [id]) => json(res, 200, officeCac.cancel(id))));
on("POST", "/os/api/signer/pair", async (req, res) => json(res, 200, await officeCac.pair(req)));
on("PUT", "/os/api/signer/cards", async (req, res) => json(res, 200, await officeCac.reportCards(req)));
on("GET", "/os/api/signer/jobs", async (req, res, u) => json(res, 200, await officeCac.poll(req, res, u)));
on("GET", "/os/api/signer/jobs/:id", (req, res, _u, [id]) => json(res, 200, officeCac.still(req, id)));
on("POST", "/os/api/signer/jobs/:id", async (req, res, _u, [id]) => json(res, 200, await officeCac.answer(req, id)));
on("DELETE", "/os/api/signer/device", (req, res) => json(res, 200, officeCac.forget(req)));

// Projects (server/projects.ts): a client, a venture or the owner himself — one folder under a projects root. The owner-only writes.
on("GET", "/os/api/projects", async (_q, res, u) => json(res, 200, await projects.overview(u.searchParams.get("fresh") === "1")));
on("POST", "/os/api/projects", async (req, res) => json(res, 200, projects.create(await body(req))));
on("GET", "/os/api/project-chats", async (_q, res) => { await projects.chatsReady(); json(res, 200, projects.allChats()); });
on("PUT", "/os/api/comms/:profile/sessions/:id/project", async (req, res, _u, [p, id]) => json(res, 200, projects.assignChat(p, decodeURIComponent(id), (await body(req)).project ?? null)));
on("GET", "/os/api/projects/:id", async (_q, res, _u, [id]) => json(res, 200, await projects.detail(id)));
on("PATCH", "/os/api/projects/:id", async (req, res, _u, [id]) => json(res, 200, projects.update(id, await body(req))));
on("POST", "/os/api/projects/:id/setup", (_q, res, _u, [id]) => json(res, 200, projects.setup(id)));
on("GET", "/os/api/projects/:id/area/:area", async (_q, res, _u, [id, area]) => json(res, 200, await projects.area(id, area)));
on("GET", "/os/api/projects/:id/chats", async (_q, res, _u, [id]) => { await projects.chatsReady(); json(res, 200, projects.chatsOf(id)); });
on("POST", "/os/api/projects/:id/chats", async (req, res, _u, [id]) => json(res, 200, await projects.newChat(id, String((await body(req)).profile ?? ""))));
// "Where we left off" (server/project-note.ts): the project's running note, the owner's only (an agent key is refused even
// with the cookie; the other sign-ins' route lists don't name these). A save that finds the file changed since the editor
// opened it writes nothing and answers 409 with what's there now.
const NOTE_OWNER = { error: `Only ${inst.OWNER} opens the project's note here.` };
const noteGate = (h: Handler): Handler => (req, res, u, p) => (req.headers.authorization !== undefined ? json(res, 403, NOTE_OWNER) : h(req, res, u, p));
const noteSaved = (res: ServerResponse, r: projectNote.SaveResult) => (r.ok ? json(res, 200, r.note)
  : json(res, 409, { error: "The note changed since you opened it.", conflict: r.conflict }));
on("GET", "/os/api/projects/:id/note", noteGate((_q, res, _u, [id]) => json(res, 200, projectNote.view(id))));
on("PUT", "/os/api/projects/:id/note", noteGate(async (req, res, _u, [id]) => noteSaved(res, projectNote.save(id, await body(req, 64_000)))));
on("POST", "/os/api/projects/:id/note/start", noteGate((_q, res, _u, [id]) => noteSaved(res, projectNote.start(id))));
// a project chat's header chip: the note of the exact folder that chat was filed under (by any id of the conversation),
// never whichever folder its project id names now; "not reachable right now" while that can't be settled
on("GET", "/os/api/comms/:profile/sessions/:id/note", noteGate((_q, res, _u, [p, id]) => json(res, 200, projectNote.chatView(p, decodeURIComponent(id)))));
const projectOwner = (req: IncomingMessage) => {
  const who = people.personOf(req);
  // refused by the header's presence, an empty one too: the owner's browser never sends one
  return req.headers.authorization === undefined && who?.role === "owner" ? (who.name === "owner" ? inst.OWNER : who.name) : null;
};
collab.registerOwner({ on, json, body }, projectOwner);
// Open in ChatGPT or Claude (server/project-ai.ts): who may open a project in their own AI. The same owner-only door.
projectAi.registerOwner({ on, json, body }, projectOwner);
// The Security Check on a project's own website (server/project-security.ts). The same owner-only door.
projectSecurity.registerOwner({ on, json, body }, projectOwner);
// The project shelf (server/project-shelf.ts): Latest, Posted (and Posted.md), Made and Skills. The same owner-only door.
shelf.registerOwner({ on, json, body }, projectOwner);
// App builds on the shelf (server/project-builds.ts): Builds/ .apk files and TestFlight links, an upload and a download.
projectBuilds.registerOwner({ on, json, body }, projectOwner);
// Site previews (server/project-sites.ts): the sites in a project's Web/ folder, opening one, and its test run. The same
// owner-only door. `go` sends the owner's browser (a frame in the Web tab, or a tab of its own) to the site's own
// address with a fresh grant; the name the OS is open on decides which address that is.
{
  const sitesOwner = (req: IncomingMessage) => {
    const by = projectOwner(req);
    if (by === null) throw new ContentError(403, "Only the owner can manage this project here.");
    return by;
  };
  // `ref`: the project's lasting name as the page showed it (a slug another folder took meanwhile gets nothing: 409);
  // `https`: how the owner's own browser has the OS open (it knows; the proxies in front may not say), which decides
  // whether a site's own frame rule lets it be shown inside this page
  const theProject = (project: string, url: URL) => {
    const p = collab.projectFor(project), ref = url.searchParams.get("ref");
    if (ref !== null) collab.sameProject(p, { projectRef: ref });
    return p;
  };
  const schemeOf = (value: unknown): projectSites.PageScheme => (value === "1" || value === true ? "https" : value === "0" || value === false ? "http" : null);
  on("GET", "/os/api/projects/:project/sites", (req, res, url, [project]) => {
    sitesOwner(req);
    json(res, 200, projectSites.overview(theProject(project, url), hostOf(req), schemeOf(url.searchParams.get("https"))));
  });
  on("PUT", "/os/api/projects/:project/sites/run", async (req, res, _u, [project]) => {
    const by = sitesOwner(req), input = await body(req, 4_000);
    const p = collab.projectFor(project);
    collab.sameProject(p, input);
    json(res, 200, projectSites.setRun(p, input, by, hostOf(req), schemeOf((input as { https?: unknown } | null)?.https)));
  });
  on("GET", "/os/api/projects/:project/sites/go", (req, res, url, [project]) => {
    sitesOwner(req);
    // only this OS's own page (the Web tab's frame, its Open Full Tab) sends a browser on to a site with a pass:
    // never a page somewhere else pointing a frame or a link here
    if (!ownAsk(req)) throw new ContentError(403, "Open the preview from the project’s Web tab.");
    const to = projectSites.ownerOpen(theProject(project, url), url.searchParams.get("folder"), hostOf(req));
    res.writeHead(303, { location: to, "cache-control": "no-store", "referrer-policy": "no-referrer", "content-length": 0 });
    res.end();
  });
}
// Connected projects (server/connected-projects.ts): a project another person's OS shares with this one, through this
// server only. The owner's own sign-in, never an agent key, a project key or another person's sign-in.
connected.register({ on, json, body }, (req) => !req.headers.authorization && people.personOf(req)?.role === "owner");
// Give to Agent (server/project-give.ts): a task from a project here, or from a connected one, done by an agent on this
// OS. The same owner-only door; nobody else, and nothing from another OS, can start one.
projectGive.registerOwner({ on, json, body }, projectOwner);
// Messages (server/messages.ts): the owner's own sign-in only; any Authorization header is refused by its presence
messages.register({ on, json, body }, (req) => !req.headers.authorization && people.personOf(req)?.role === "owner");
// Build checklists: the owner ticks, takes notes, archives and deletes.
const checksOwner = (req: IncomingMessage) => {
  if (req.headers.authorization) throw new ContentError(403, "Only the owner can use this build checks page.");
};
on("GET", "/os/api/checks", (req, res, u) => { checksOwner(req); json(res, 200, checks.list(u.searchParams, "all")); });
on("GET", "/os/api/checks/:id", (req, res, _u, [id]) => { checksOwner(req); json(res, 200, checks.get(id)); });
on("PATCH", "/os/api/checks/:id/items/:item", async (req, res, _u, [id, itemId]) => {
  checksOwner(req);
  json(res, 200, checks.updateItem(id, itemId, await body(req, 32_000)));
});
on("PATCH", "/os/api/checks/:id", async (req, res, _u, [id]) => {
  checksOwner(req);
  json(res, 200, checks.update(id, await body(req, 4_000)));
});
on("DELETE", "/os/api/checks/:id", (req, res, _u, [id]) => { checksOwner(req); json(res, 200, checks.remove(id)); });

// A project an agent names: its id ("harbor-bakery") or its name ("Harbor Bakery"); "none" (or null) takes a thing out of one
function projectRef(v: unknown, req?: IncomingMessage): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "" || String(v).trim().toLowerCase() === "none") return null;
  const s = String(v).trim();
  const p = projects.resolveRef(s);
  if (!p) {
    const g = req ? grantOf(req, false, { recordUse: false }) : null;
    if (g && g.scopes !== null && !g.scopes.includes("projects")) {
      throw Object.assign(new Error(`Project "${s}" was not found.`), { code: 400 });
    }
    const away = projects.absent(s);
    if (away) throw away;
    const all = projects.list();
    throw Object.assign(new Error(`there's no project "${s}". The projects are: ${all.map((x) => `${x.id} (${x.name})`).join(", ") || "none yet"}`), { code: 400 });
  }
  return p.id;
}
const withProject = (b: any, req?: IncomingMessage) => (b && typeof b === "object" && "project" in b ? { ...b, project: projectRef(b.project, req) } : b);
// Agent API — projects (Bearer agent key): read-only, so agents know where a project's files go
on("GET", "/os/api/agent/projects", (_q, res) => json(res, 200, projects.agentList()));
// Agents file conversations into a project's Chats tab (after Mira said she couldn't): an agent's own
// conversation by default. Filing or moving one is an edit; taking it out of a project stays the owner's.
const profileOf = (agent: string) => config.hermes.profiles.find((p) => p.id === agent || p.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") === agent)?.id ?? null;
const whoseChats = (req: IncomingMessage, v: unknown) => {
  const p = typeof v === "string" && v.trim() ? v.trim() : profileOf(agentOf(req)!);
  if (!p || !config.hermes.profiles.some((x) => x.id === p)) throw Object.assign(new Error(`say whose conversation: profile is one of ${config.hermes.profiles.map((x) => x.id).join(", ") || "(no agents set up)"}`), { code: 400 });
  return p;
};
on("GET", "/os/api/agent/crew/sessions", async (req, res, u) => {
  const profile = whoseChats(req, u.searchParams.get("profile"));
  await projects.chatsReady();
  const filed = new Map(projects.allChats().filter((c) => c.profile === profile).map((c) => [c.session, c.project]));
  json(res, 200, { profile, sessions: (await comms.sessions(profile, 30)).map((s: any) => ({ ...s, project: filed.get(String(s.id)) ?? null })) });
});
on("GET", "/os/api/agent/projects/chats", async (_q, res, u) => {
  const only = projectRef(u.searchParams.get("project") ?? undefined);
  await projects.chatsReady();
  json(res, 200, { chats: projects.allChats().filter((c) => !only || c.project === only).map((c) => ({ project: c.project, profile: c.profile, agent: c.agent, session: c.session, title: c.title, lastTurnAt: c.lastTurnAt })) });
});
on("PUT", "/os/api/agent/projects/chats", async (req, res) => {
  const b = await body(req), who = agentOf(req)!;
  const profile = whoseChats(req, b?.profile), session = String(b?.session ?? "").trim();
  if (!session) throw Object.assign(new Error("say which conversation: session (its id, from crew.sessions)"), { code: 400 });
  const project = projectRef(b?.project);
  if (!project) throw Object.assign(new Error(`taking a conversation out of a project is ${inst.OWNER}'s; name the project to file it in`), { code: project === null ? 403 : 400 });
  const was = projects.chatProjectId(profile, session); // (by any id of the conversation)
  const r = projects.assignChat(profile, session, project);
  if (was !== project) content.log(who, "projects.chat", project, `filed ${profile} conversation ${session.slice(0, 40)} in ${project}${was ? ` (it was in ${was})` : ""}`);
  json(res, 200, { ...r, profile, session, was });
});

// School (server/school-routes.ts): classes and assignments from Canvas. The owner's routes under /os/api/school, and a
// read-only GET /os/api/agent/school for agents.
schoolRoutes.register({ on, json, body, sendFile });
registerEssays({
  on,
  json,
  body,
  dataDir: DATA,
  role: (req) => (people.authOn() ? people.personOf(req)?.role ?? null : null),
  enabled: () => features.on("school"),
  demo: () => process.env.BWOS_SCHOOL_ESSAYS_DEMO === "1",
  checker: async () => ({
    status: () => officeAiCheck.status(),
    textOf: async () => { throw Error("Path extraction is forbidden."); },
    check: (input, capture) => officeAiCheck.check(input, config.instance.owner, { exactScores: true, capture }),
  }),
});
agentRoutes.register({ on, json, body, agentOf, grantOf: (req) => grantOf(req, false, { recordUse: false }), recheckGrant });
family.register({ on, json, body, agentOf });
spaces.register({ on, json, body });
asks.register({ on, json, body, agentOf });
secretAsks.register({ on, json, agentOf });
channels.register({ on, json, body, agentOf });
familySync.register({ on, json });
kitchen.register({ on, json, body });
kitchenAgent.register({ on, json }); // the household agent's look at Kitchen (read only, both kinds of OS)
kitchenAsks.register({ on, json, body }); // the shopping list by asking the household agent (off without config family.listAsks)
// the add-ons' routes and loops (addons/server.ts), after the core's
registerBlockedPaths([
  config.browser.profileDir, // Web's own Chrome profile (its cookies and sign-ins), wherever the config puts it
  ...config.agentBrowserProfiles, // the crew browser's own profile (Camofox's sign-ins): its default, and the config's agentBrowser.profileDir
  join(DATA, "calendar-checkoffs"),
  join(DATA, "school-essays"),
  ...connectors.STORE_PATHS, // Connect an AI's keys (the store and its temp files)
  aiAccess.STORE_DIR, // Scoped AI Access keys & Remote MCP OAuth store (mode-700 directory)
  join(DATA, "ai-access.json"),
  join(DATA, "mcp-oauth.json"),
  ...projectAi.STORE_PATHS, // who opens a shared project in their own ChatGPT or Claude (hashes, and the secret that signs their sign-in)
  ...projectSecurity.STORE_PATHS, // what each project's Security Check found
  ...projectSites.STORE_PATHS, // site previews' store (each site's own name, and the secret that signs its passes)
  join(DATA, "app-line", "project-icons"), // private owner picks for project file rows on their phone
  messages.UNDO_DIR, // Content-free removal records survive restoring an older Messages folder.
  messages.DIR, // Messages' one folder (keys, threads, locked notes): never through Files, a preview, a chat link or a zip
  channels.DIR, // Channels' one folder (sections, posts, older posts, the hourly count): never through Files, a preview, a chat link or a zip
  projectBuilds.COPIES, // shared app builds' private copies (what the share link hands out): only server/project-builds.ts reads them
  ...realtimeVoice.STORE_PATHS, // Live Voice (Realtime) BYOK API keys, config, temp files, and usage log
  ...SERVER_ADDONS.flatMap((a) => a.blockedPaths?.() ?? []),
]);
for (const a of SERVER_ADDONS) a.register?.({ on, json, body, agentOf, sendFile });
const serviceRoutes = new Map<string, Handler>();
for (const a of SERVER_ADDONS) a.serviceRoutes?.({ json, body, on(method, path, handler) {
  const key = method + " " + path;
  if (!["GET", "POST"].includes(method) || !/^\/os\/api\/[a-z0-9-]+-bridge(?:\/[a-z0-9-]+)+$/.test(path) || serviceRoutes.has(key)) {
    throw new Error("An add-on's service route must have a unique, exact bridge path.");
  }
  serviceRoutes.set(key, handler);
} });

// Finance (existing FinanceOS database; invoices keep their original tables)
on("GET", "/os/api/finance/overview", async (_q, res) => { const f = await fin(); json(res, 200, f.overview()); });
// The Finance lock (server/finance-lock.ts). Wrong PINs and the rest answer in plain words with their own status.
const locking = (res: ServerResponse, h: () => unknown) => { try { return h(); } catch (e: any) { if (e instanceof financeLock.LockError) return json(res, e.status, { error: e.message }); throw e; } };
const lockSaid = (res: ServerResponse, cookie: string) => { res.setHeader("set-cookie", cookie); json(res, 200, { set: financeLock.isSet(), unlocked: !financeLock.isSet() || !cookie.includes("Max-Age=0") }); };
on("GET", "/os/api/finance/lock", async (req, res) => json(res, 200, financeLock.status(req)));
on("POST", "/os/api/finance/lock/unlock", async (req, res) => { const b = await body(req); return locking(res, () => lockSaid(res, financeLock.unlock(b.pin))); });
on("POST", "/os/api/finance/lock/lock", async (req, res) => lockSaid(res, financeLock.lock(req)));
on("POST", "/os/api/finance/lock/set", async (req, res) => { const b = await body(req); return locking(res, () => lockSaid(res, financeLock.set(b.pin, b.current))); });
// Lock after: only reachable while Finance is unlocked (it isn't one of the lock's open routes), so nobody at a locked screen can stretch it.
on("GET", "/os/api/finance/lock/time", async (_q, res) => json(res, 200, financeLock.time()));
on("POST", "/os/api/finance/lock/time", async (req, res) => { const b = await body(req); return locking(res, () => json(res, 200, financeLock.setTime(b.minutes))); });
on("POST", "/os/api/finance/lock/reset", async (req, res) => { const b = await body(req); return locking(res, () => lockSaid(res, financeLock.reset(b.login))); });
// New invoice / New quote: the Document Studio page itself, in a frame, with its Make button in the OS (server/documents.ts)
on("GET", "/os/api/finance/studio", async (_q, res, u) => {
  const f = await fin();
  if (u.searchParams.has("check")) return json(res, 200, f.studioCheck());
  const page = f.studioPage(u.searchParams.get("kind") === "quote" ? "quote" : "invoice");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(page) });
  res.end(page);
});
on("GET", "/os/api/finance/clients", async (_q, res) => { const f = await fin(); json(res, 200, f.clients()); });
on("POST", "/os/api/finance/clients", async (req, res) => { const f = await fin(); json(res, 200, f.saveClient(await body(req))); });
on("GET", "/os/api/finance/plan", async (_q, res, u) => { const f = await fin(); json(res, 200, f.plan(u.searchParams.get("month") ?? undefined)); });
on("POST", "/os/api/finance/plan/items", async (req, res) => { const f = await fin(); json(res, 200, f.savePlanItem(await body(req))); });
on("POST", "/os/api/finance/plan/items/:id/paid", async (req, res, _u, [id]) => { const f = await fin(); json(res, 200, f.markPlanPaid(decodeURIComponent(id), await body(req))); });
on("POST", "/os/api/finance/plan/goals", async (req, res) => { const f = await fin(); json(res, 200, f.savePlanGoal(await body(req))); });
on("GET", "/os/api/finance/accounts", async (_q, res) => { const f = await fin(); json(res, 200, f.accounts()); });
on("POST", "/os/api/finance/accounts", async (req, res) => { const f = await fin(); json(res, 200, f.saveAccount(await body(req))); });
on("GET", "/os/api/finance/transactions", async (_q, res, u) => { const f = await fin(); json(res, 200, f.transactions(Object.fromEntries(u.searchParams) as any)); });
on("GET", "/os/api/finance/bills", async (_q, res) => { const f = await fin(); json(res, 200, f.bills()); });
on("GET", "/os/api/finance/imports", async (_q, res) => { const f = await fin(); json(res, 200, f.imports()); });
on("POST", "/os/api/finance/import", async (req, res, u) => { const f = await fin(); json(res, 200, f.importCsv((await body(req, 20_000_000)).files ?? [], u.searchParams.get("commit") === "1")); });
on("GET", "/os/api/finance/invoices", async (_q, res, u) => { const f = await fin(); json(res, 200, f.invoices({ status: u.searchParams.get("status") ?? undefined })); });
on("POST", "/os/api/finance/invoices", async (req, res) => { const f = await fin(); json(res, 200, f.reserveInvoice(await body(req), "bruce")); });
on("POST", "/os/api/finance/invoices/make", async (req, res) => { const f = await fin(); json(res, 200, await f.makeInvoice(await body(req), "bruce")); });
on("POST", "/os/api/finance/invoices/:ref/remake", async (req, res, _u, [ref]) => { const f = await fin(); json(res, 200, await f.remakeInvoice(decodeURIComponent(ref), await body(req), "bruce")); });
on("GET", "/os/api/finance/quotes", async (_q, res, u) => { const f = await fin(); json(res, 200, f.quotes({ status: u.searchParams.get("status") ?? undefined })); });
on("POST", "/os/api/finance/quotes", async (req, res) => { const f = await fin(); json(res, 200, await f.makeQuote(await body(req), "bruce")); });
on("GET", "/os/api/finance/quotes/:ref", async (_q, res, _u, [ref]) => { const f = await fin(); json(res, 200, f.quote(decodeURIComponent(ref))); });
on("PUT", "/os/api/finance/quotes/:ref", async (req, res, _u, [ref]) => { const f = await fin(); json(res, 200, f.updateQuote(decodeURIComponent(ref), await body(req), "bruce")); });
on("POST", "/os/api/finance/quotes/:ref/remake", async (req, res, _u, [ref]) => { const f = await fin(); json(res, 200, await f.remakeQuote(decodeURIComponent(ref), await body(req), "bruce")); });
on("POST", "/os/api/finance/quotes/:ref/invoice", async (req, res, _u, [ref]) => { const f = await fin(); json(res, 200, await f.invoiceFromQuote(decodeURIComponent(ref), await body(req), "bruce")); });
on("GET", "/os/api/finance/quotes/:ref/file", async (req, res, u, [ref]) => {
  const f = await fin();
  const p = f.quoteFile(decodeURIComponent(ref), u.searchParams.get("path") ?? "");
  sendFile(req, res, p, "no-cache", f.fileExt(p) !== ".pdf");
});
on("GET", "/os/api/finance/invoices/:ref", async (_q, res, _u, [ref]) => { const f = await fin(); json(res, 200, f.invoice(decodeURIComponent(ref))); });
on("PUT", "/os/api/finance/invoices/:ref", async (req, res, _u, [ref]) => { const f = await fin(); json(res, 200, f.updateInvoice(decodeURIComponent(ref), await body(req), "bruce")); });
on("POST", "/os/api/finance/invoices/:ref/upload", async (req, res, u, [ref]) => { const f = await fin(); json(res, 200, await f.uploadInvoiceFile(decodeURIComponent(ref), u.searchParams.get("name") ?? "file", req)); });
on("GET", "/os/api/finance/invoices/:ref/file", async (req, res, u, [ref]) => {
  const f = await fin();
  const p = f.invoiceFile(decodeURIComponent(ref), u.searchParams.get("path") ?? "");
  sendFile(req, res, p, "no-cache", f.fileExt(p) !== ".pdf"); // PDFs render in the browser viewer; everything else sandboxed
});

// Agent API — invoices (Bearer agent key). One call reserves a collision-proof number; another files the PDF + notes.
on("GET", "/os/api/agent/invoices", async (_q, res, u) => { const f = await fin(); json(res, 200, f.invoices({ status: u.searchParams.get("status") ?? undefined })); });
on("GET", "/os/api/agent/invoices/next", async (_q, res) => { const f = await fin(); json(res, 200, { next: f.nextNumber() }); });
on("GET", "/os/api/agent/invoices/:ref", async (_q, res, _u, [ref]) => { const f = await fin(); json(res, 200, f.invoice(decodeURIComponent(ref))); });
on("POST", "/os/api/agent/invoices", async (req, res) => { const f = await fin(); json(res, 200, f.reserveInvoice(await body(req), agentOf(req)!)); });
on("PUT", "/os/api/agent/invoices/:ref", async (req, res, _u, [ref]) => { const f = await fin(); json(res, 200, f.updateInvoice(decodeURIComponent(ref), await body(req), agentOf(req)!)); });

// The agent picture (server/layout.ts): the owner's own picture for their primary agent. Not for agents: an Authorization header is refused.
const PICTURE_OWNER = { error: "Only the owner can see or change the agent picture." };
on("GET", "/os/api/layout/picture", (req, res) => {
  if (req.headers.authorization !== undefined) return json(res, 403, PICTURE_OWNER);
  const p = layout.picture();
  if (!p) return json(res, 404, { error: "not found" });
  sendFile(req, res, p, "private, max-age=86400", false, { "x-content-type-options": "nosniff" });
});
on("PUT", "/os/api/layout/picture", async (req, res) => {
  if (req.headers.authorization !== undefined) return json(res, 403, PICTURE_OWNER);
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > layout.PICTURE_MAX) return json(res, 413, { error: "the picture is over 5 MB" }); chunks.push(c); }
  json(res, 200, layout.savePicture(req.headers["content-type"], Buffer.concat(chunks)));
});
on("DELETE", "/os/api/layout/picture", (req, res) => (req.headers.authorization !== undefined ? json(res, 403, PICTURE_OWNER) : json(res, 200, layout.clearPicture())));

// Comms (Hermes API server, keys stay here)
on("GET", "/os/api/comms/profiles", async (_q, res) => json(res, 200, await comms.profiles()));
on("GET", "/os/api/comms/:profile/sessions", async (_q, res, _u, [p]) => json(res, 200, await comms.sessions(p)));
on("POST", "/os/api/comms/:profile/sessions", async (_q, res, _u, [p]) => json(res, 200, await comms.createSession(p)));
on("GET", "/os/api/comms/:profile/sessions/:id/messages", async (_q, res, _u, [p, id]) => {
  const sid = decodeURIComponent(id);
  const turns = await comms.messages(p, sid, { briefAnywhere: projects.isProjectChat(p, sid) });
  await markOwnerFiles(p, sid, turns); // the owner's files as tiles, only here (server/chat-files.ts)
  // Keep the complete protected content in comms.messages for rooms, agents and project transcripts.
  for (const turn of turns) if (turn.forwarded) turn.content = forwardWords(turn.forwarded);
  json(res, 200, turns);
});
// A step's picture (server/step-pictures.ts): the owner's own sign-in only, never an agent key or another sign-in. On an
// OS that asks nobody to sign in it answers as the chat's other file routes do there (/os/api/media?from=, which refuses
// only an Authorization header). `check=1` says only what it is now (kept, copy, gone, big, hidden) and, for one that can
// be drawn, its width, height and size in bytes, so the page can hold its room, budget what it keeps, and show plain words
// for one it can't. The bytes are
// never kept by the browser's cache (no-store), full or in part.
const STEP_PICTURE_OWNER = { error: `Only ${inst.OWNER} can see a step's pictures.` };
const stepPictureOwner = (req: IncomingMessage) => req.headers.authorization === undefined && (!people.authOn() || people.personOf(req)?.role === "owner");
on("GET", "/os/api/comms/:profile/sessions/:id/step-picture", (req, res, u, [p, id]) => {
  if (!stepPictureOwner(req)) return json(res, 403, STEP_PICTURE_OWNER);
  const found = stepPictures.find(p, decodeURIComponent(id), u.searchParams.get("path") ?? "");
  if (u.searchParams.get("check") === "1") {
    found.file?.close();
    return json(res, 200, { state: found.state, ...(found.file && found.width ? { width: found.width, height: found.height, bytes: found.file.size } : {}) });
  }
  if (!found.file || !found.mime) return json(res, found.state === "gone" ? 404 : 403, { state: found.state, error: stepPictures.WORDS[found.state as "gone" | "big" | "hidden"] });
  try { sendFile(req, res, found.file, "private, no-store", true, { "content-type": found.mime }); } finally { found.file.close(); }
});
// Export: the whole chat as Markdown (the project save's format), for the owner to copy, download or keep
on("GET", "/os/api/comms/:profile/sessions/:id/markdown", async (_q, res, _u, [p, id]) => json(res, 200, await projects.chatExport(p, decodeURIComponent(id))));
// The chat's model / reasoning / context (server/crew-runtime.ts): only the body's input and images come from the browser;
// the model_options added to the turn come from the validated per-chat choice.
on("POST", "/os/api/comms/:profile/sessions/:id/stream", async (req, res, _u, [p, id]) => {
  const b = await body(req);
  // a /secret line anywhere in it (behind /queue or any slash word, on a later line) is never chat: refused before
  // anything is looked up, kept or sent, in fixed words that never echo it (src/lib/secret-line.ts)
  if (holdsSecretLine(String(b.input ?? ""))) return json(res, 400, { error: SECRET_NOT_CHAT });
  const sid = decodeURIComponent(id);
  // A tap on a reply's CHOICE: button (src/views/chat-extras.tsx) names the reply it answers. It goes only while that
  // reply is still the chat's newest message and no send to the chat is still going (server/comms.ts running: every
  // send, counted, a compressed chat and its continuations as one); otherwise nothing is forwarded and the page is told
  // why in a sentence (`busy`: wait for the chat to be idle and the buttons come back). A typed message never carries
  // this and goes exactly as before.
  if (b.choiceFor !== undefined) {
    const why = await comms.staleChoice(p, sid, b.choiceFor, comms.running(p, sid), { briefAnywhere: projects.isProjectChat(p, sid) })
      || (comms.running(p, sid) ? comms.BUSY_CHOICE : ""); // (a send that started while the history was being read)
    if (why) return json(res, 409, { error: why, busy: why === comms.BUSY_CHOICE });
  }
  // a project chat (server/projects.ts): its first turn opens with the project brief, each finished turn saves the transcript.
  // A project chat also gets the project's running note when it hasn't had this version of it (server/project-note.ts),
  // after the brief. Any chat that hasn't had the chat note (server/chat-note.ts: what this window draws) gets it, last.
  // A compressed chat and its continuations are one chat to both (comms.chatRoot). The running note is a Projects thing:
  // with the switch off nothing reads or sends it (what was sent before still comes off history: server/sent-blocks.ts).
  const input = String(b.input ?? "");
  const verified = b.forwardData === undefined ? undefined : verifiedWebForward(p, b.forwardData, input, b.images);
  if (b.forwardData !== undefined && !verified) return json(res, 400, { error: "Choose the item and files to share again." });
  const own = verified?.input ?? input;
  const root = comms.chatRoot(p, sid);
  const pj = projects.turn(p, sid), pn = features.on("projects") ? projectNote.turn(p, sid, { root }) : null, cn = chatNote.turn(p, sid, { root });
  const noted = cn ? cn.input(own) : own, left = pn ? pn.input(noted) : noted;
  const ended = comms.runStarted(p, sid);
  try {
    await comms.stream(p, sid, req, res, pj ? pj.input(left) : left, verified?.images ?? (Array.isArray(b.images) ? b.images.map(String) : []),
      await crewRuntime.extras(p, sid), (ev, data) => { crewRuntime.observe(p, sid, ev, data); pj?.onRun(ev); pn?.onRun(ev, data); cn?.onRun(ev, data); },
      stepPictures.liveSteps(p, sid), verified?.data, ended.uncontested); // comms.ts must not import step-pictures.ts
  } finally { ended(); pn?.done(); cn?.done(); }
  pj?.done();
});
// Whether a send the OS is streaming to this chat is still going: a page whose CHOICE: tap was turned down as busy asks
// until it isn't, then gives the buttons back.
on("GET", "/os/api/comms/:profile/sessions/:id/running", (_q, res, _u, [p, id]) => json(res, 200, { running: comms.running(p, decodeURIComponent(id)) }));
on("GET", "/os/api/comms/:profile/models", async (_q, res, u, [p]) => json(res, 200, await crewRuntime.catalog(p, u.searchParams.get("refresh") === "1")));
on("GET", "/os/api/comms/:profile/sessions/:id/runtime", (_q, res, _u, [p, id]) => json(res, 200, crewRuntime.get(p, decodeURIComponent(id))));
on("PUT", "/os/api/comms/:profile/sessions/:id/runtime", async (req, res, _u, [p, id]) => json(res, 200, await crewRuntime.set(p, decodeURIComponent(id), await body(req))));
// media referenced by agents (MEDIA:/abs/path) — media types under safe roots only
on("GET", "/os/api/media", async (req, res, u) => sendOpened(req, res, await openMedia(u.searchParams.get("path") ?? "", fromOf(req, u)), "private, max-age=3600"));
// Text documents agents link (MEDIA:/abs/file.md …) for the preview drawer; raw, from a chat, is any linked file (a zip too)
on("GET", "/os/api/doc", async (req, res, u) => json(res, 200, await readDoc(u.searchParams.get("path") ?? "", fromOf(req, u))));
on("GET", "/os/api/doc/raw", async (req, res, u) => { const from = fromOf(req, u); sendOpened(req, res, await openDoc(u.searchParams.get("path") ?? "", from, !!from), "no-cache"); });

// Vault — owner-only. Values are write-only. Any Authorization header at all is refused, with the cookie or not (an
// agent key never reaches it, whatever the router decides).
const vaultGate = (h: Handler): Handler => (req, res, u, p) => (req.headers.authorization !== undefined ? json(res, 403, { error: `Only ${inst.OWNER} can use the Vault.` }) : h(req, res, u, p));
on("GET", "/os/api/vault/:profile", vaultGate((_q, res, _u, [p]) => json(res, 200, vault.list(p))));
on("PUT", "/os/api/vault/:profile/vars", vaultGate(async (req, res, _u, [p]) => { const b = await body(req); json(res, 200, vault.setVar(p, String(b.name ?? ""), String(b.value ?? ""))); }));
on("DELETE", "/os/api/vault/:profile/vars/:name", vaultGate((_q, res, _u, [p, n]) => json(res, 200, vault.removeVar(p, decodeURIComponent(n)))));
on("POST", "/os/api/vault/:profile/files", vaultGate(async (req, res, u, [p]) => json(res, 200, await vault.addFile(p, u.searchParams.get("name") ?? "file", req))));
on("DELETE", "/os/api/vault/:profile/files/:name", vaultGate((_q, res, _u, [p, n]) => json(res, 200, vault.removeFile(p, decodeURIComponent(n)))));
on("POST", "/os/api/comms/:profile/runs/:run/stop", async (_q, res, _u, [p, run]) => json(res, 200, await comms.stop(p, run)));
on("POST", "/os/api/comms/:profile/runs/:run/steer", async (req, res, _u, [p, run]) => {
  const input = String((await body(req)).input ?? "");
  if (holdsSecretLine(input)) return json(res, 400, { error: SECRET_NOT_CHAT }); // (never chat: see the stream route)
  json(res, 200, await comms.steer(p, run, input));
});
on("POST", "/os/api/comms/:profile/runs/:run/approval", async (req, res, _u, [p, run]) => {
  const b = await body(req);
  json(res, 200, await comms.approve(p, run, b.choice, b.request_id));
});
on("PATCH", "/os/api/comms/:profile/sessions/:id", async (req, res, _u, [p, id]) => {
  const sid = decodeURIComponent(id), title = String((await body(req)).title ?? "");
  const done = await comms.rename(p, sid, title);
  projects.retitled(p, sid, title.trim());
  json(res, 200, done);
});
on("POST", "/os/api/comms/:profile/sessions/:id/fork", async (_q, res, _u, [p, id]) => json(res, 200, await comms.fork(p, decodeURIComponent(id))));
// The Crew list's marks (server/chat-marks.ts): every chat with one, and each agent's counts; marking one read, unread,
// done or pinned (the same records the phone line keeps, server/chat-filing.ts); and an agent's chats all read.
// Every agent's chats in one list, each with its newest words (server/crew-list.ts): the Crew page on a computer.
on("GET", "/os/api/comms/all", async (_q, res) => json(res, 200, await crewList.everyChat()));
on("GET", "/os/api/comms/marks", async (_q, res) => { await chatMarks.settle(); json(res, 200, chatMarks.marks()); });
on("POST", "/os/api/comms/:profile/sessions/:id/mark", async (req, res, _u, [p, id]) => {
  const b = await body(req);
  await chatMarks.settle({ profiles: [p] });
  json(res, 200, chatMarks.change(p, decodeURIComponent(id), b));
});
// { upTo: { <profile>: id } }: read up to the newest id the list on screen had (GET …/marks gives `tops`)
on("POST", "/os/api/comms/read-all", async (req, res) => {
  const b = await body(req);
  await chatMarks.settle();
  json(res, 200, chatMarks.readEverything(b?.upTo));
});
on("POST", "/os/api/comms/:profile/read-all", async (req, res, _u, [p]) => {
  const b = await body(req);
  await chatMarks.settle({ profiles: [p] });
  json(res, 200, chatMarks.readAll(p, b?.upTo));
});
on("GET", "/os/api/comms/:profile/skills", async (_q, res, _u, [p]) => json(res, 200, await comms.skills(p)));

// Terminals
on("GET", "/os/api/pty", (_q, res) => json(res, 200, config.terminals ? pty.list() : []));
on("POST", "/os/api/pty", async (req, res) => {
  if (!config.terminals) return json(res, 403, { error: "terminals are disabled on this host" });
  const b = await body(req);
  let cwd: string | undefined;
  if (b.ws !== undefined) cwd = files.resolveIn(files.wsOf(b.ws), b.path ?? "").abs;
  json(res, 200, pty.create(String(b.agent ?? "shell"), cwd));
});
on("DELETE", "/os/api/pty/:id", (_q, res, _u, [id]) => json(res, 200, { ok: pty.kill(id) }));

// Settings → Phones is the owner's entry to the local line service. Agent keys and shared sign-ins never reach it.
const phonesOwner = (req: IncomingMessage) => !req.headers.authorization && people.personOf(req)?.role === "owner";
type PhoneLine = NonNullable<Awaited<ReturnType<typeof currentPhoneLine>>>;
const phoneRoute = (method: string, path: string, handle: (phone: PhoneLine, ...input: Parameters<Handler>) => unknown) => {
  on(method, path, async (req, res, url, params) => {
    const phone = await currentPhoneLine();
    if (!phone) return json(res, 404, { error: features.FEATURE_OFF });
    return handle(phone, req, res, url, params);
  });
};
const phoneProblem = (phone: PhoneLine, res: ServerResponse, error: unknown, fallback: number) => {
  const issue = phone.errorOf(error);
  const status = issue.say === phone.lineDown ? 503 : issue.kind === "not-found" ? 404 : issue.kind === "busy" ? 429 : fallback;
  json(res, status, { error: issue.say });
};
phoneRoute("GET", "/os/api/app-line/devices", async (phone, req, res) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can manage connected phones." });
  return json(res, 200, { ...await phone.line.phones.snapshot(), summarizeRecordings: phone.settings.summariesEnabled(),
    suggestReplies: phone.settings.suggestionsEnabled(), recordingHelper: phone.settings.recordingHelper(),
    recordingTranscript: video.xai() ? phone.settings.transcriptSource() : undefined,
    xaiWhenHomeDown: video.xai() ? phone.settings.xaiWhenHomeDown() : undefined });
});
phoneRoute("GET", "/os/api/app-line/recordings", (phone, req, res, url) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can view recordings." });
  try { return json(res, 200, phone.line.browserRecordings.list(url.searchParams.get("cursor") ?? undefined)); }
  catch (error) { return phoneProblem(phone, res, error, 400); }
});
phoneRoute("GET", "/os/api/app-line/recordings/:id", (phone, req, res, _url, [id]) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can view recordings." });
  try { return json(res, 200, phone.line.browserRecordings.get(id)); }
  catch (error) { return phoneProblem(phone, res, error, 400); }
});
phoneRoute("POST", "/os/api/app-line/recordings/:id/retry", async (phone, req, res, _url, [id]) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can try a recording again." });
  const raw = (await body(req, 4096).catch(() => null)) as { redo?: unknown; source?: unknown } | null;
  const redo = raw?.redo === true;
  const source = raw?.source === "home" || raw?.source === "xai" ? raw.source : raw?.source !== undefined ? (raw.source as "home") : undefined;
  try { return json(res, 200, phone.line.browserRecordings.retry(id, { redo, source })); }
  catch (error) { return phoneProblem(phone, res, error, 409); }
});
phoneRoute("GET", "/os/api/app-line/recordings/:id/audio", (phone, req, res, _url, [id]) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can play recordings." });
  try { return sendFile(req, res, phone.line.browserRecordings.audio(id), "private, no-store", true); }
  catch (error) { return phoneProblem(phone, res, error, 404); }
});
phoneRoute("POST", "/os/api/app-line/recording-summaries", async (phone, req, res) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can change recording summaries." });
  const { enabled } = (await body(req)) ?? {};
  if (typeof enabled !== "boolean") return json(res, 400, { error: "Choose whether to allow recording summaries." });
  phone.settings.setSummaries(enabled);
  return json(res, 200, { summarizeRecordings: enabled });
});
phoneRoute("POST", "/os/api/app-line/recording-transcript", async (phone, req, res) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can choose who writes recording transcripts." });
  if (!video.xai()) return json(res, 409, { error: "Your Grok sign-in isn't set up on this OS." });
  const { source } = (await body(req, 4096)) ?? {};
  if (source !== "home" && source !== "xai") return json(res, 400, { error: "Choose Home or xAI for recording transcripts." });
  phone.settings.setTranscriptSource(source);
  return json(res, 200, { recordingTranscript: source });
});
phoneRoute("POST", "/os/api/app-line/recording-xai-fallback", async (phone, req, res) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can choose who writes recording transcripts." });
  if (!video.xai()) return json(res, 409, { error: "Your Grok sign-in isn't set up on this OS." });
  const { enabled } = (await body(req, 4096)) ?? {};
  if (typeof enabled !== "boolean") return json(res, 400, { error: "Choose whether xAI listens when home can't." });
  phone.settings.setXaiWhenHomeDown(enabled);
  return json(res, 200, { xaiWhenHomeDown: enabled });
});
phoneRoute("POST", "/os/api/app-line/recording-helper", async (phone, req, res) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can choose who writes recording notes." });
  const { helper } = (await body(req, 4096)) ?? {};
  if (helper !== null && !thinkers().some(({ id }) => id === helper)) return json(res, 400, { error: "Choose an available helper for recording notes." });
  phone.settings.setRecordingHelper(helper);
  return json(res, 200, { recordingHelper: helper });
});
phoneRoute("POST", "/os/api/app-line/suggested-replies", async (phone, req, res) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can change suggested replies." });
  const { enabled } = (await body(req)) ?? {};
  if (typeof enabled !== "boolean") return json(res, 400, { error: "Choose whether to allow suggested replies." });
  phone.settings.setSuggestions(enabled);
  return json(res, 200, { suggestReplies: enabled });
});
phoneRoute("POST", "/os/api/app-line/agent/say", async (phone, req, res) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can send this message." });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once("close", cancel);
  try { return json(res, 200, await phone.line.sendOwnerMessage(await body(req, 768 * 1024), controller.signal)); }
  catch (error) { if (!res.destroyed) return phoneProblem(phone, res, error, 400); }
  finally { res.off("close", cancel); }
});
phoneRoute("POST", "/os/api/app-line/pair", async (phone, req, res) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can add a phone." });
  try { return json(res, 200, await phone.line.phones.issue()); }
  catch (error) { return phoneProblem(phone, res, error, 500); }
});
phoneRoute("DELETE", "/os/api/app-line/pair/:panel", async (phone, req, res, _u, [panel]) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can close pairing." });
  try { await phone.line.phones.close(panel); }
  catch (error) { return phoneProblem(phone, res, error, 500); }
  return json(res, 200, {});
});
phoneRoute("POST", "/os/api/app-line/waiting/:id", async (phone, req, res, _u, [id]) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can approve a phone." });
  const choice = await body(req, 4096);
  if (choice?.action !== "approve" && choice?.action !== "refuse") return json(res, 400, { error: "Choose Approve or Refuse." });
  try {
    if (choice.action === "approve") await phone.line.phones.approve(id, choice.check);
    else await phone.line.phones.refuse(id);
  } catch (error) { return phoneProblem(phone, res, error, 400); }
  return json(res, 200, {});
});
phoneRoute("DELETE", "/os/api/app-line/devices/:id", async (phone, req, res, _u, [id]) => {
  if (!phonesOwner(req)) return json(res, 403, { error: "Only the owner can remove a phone." });
  try { await phone.line.phones.remove(id); }
  catch (error) { return phoneProblem(phone, res, error, 500); }
  projectBuilds.revokePhoneInstalls(id);
  return json(res, 200, {});
});

// Internal dispatcher for server/mcp-http.ts so Remote MCP tools/call executes in-process with the caller's live grant.
async function dispatchMcpAction({ method, url: rawUrl, body: bodyObj, grant, liveGrant }: { method: string; url: string; body?: unknown; grant: aiAccess.AiGrant; liveGrant: () => aiAccess.AiGrant | null }): Promise<{ status: number; data: unknown }> {
  if (!plainPath(rawUrl)) return { status: 400, data: { error: "that path isn't written plainly" } };
  const parsed = new URL(rawUrl, "http://x");
  if (!parsed.pathname.startsWith("/os/api/agent/")) return { status: 403, data: { error: "This AI connection does not have access to that area." } };
  const active = liveGrant() ?? null;
  if (!active || !aiAccess.grantAllows(active, method, parsed.pathname)) return { status: 403, data: { error: "This AI connection does not have access to that area." } };
  if (features.off(parsed.pathname)) return { status: 404, data: { error: features.FEATURE_OFF } };
  const synth = mcpHttp.makeSyntheticCall(method, rawUrl, bodyObj, "");
  syntheticGrants.set(synth.req, active ?? grant);
  syntheticRechecks.set(synth.req, liveGrant);
  try {
    for (const [m, re, h] of routes) {
      const match = m === method && parsed.pathname.match(re);
      if (match) {
        await h(synth.req, synth.res, parsed, match.slice(1));
        return synth.result();
      }
    }
    return { status: 404, data: { error: "not found" } };
  } catch (e: any) {
    return { status: statusOf(e), data: { error: e?.message ?? String(e) } };
  } finally {
    syntheticGrants.delete(synth.req);
    syntheticRechecks.delete(synth.req);
  }
}

const mcpCtx: mcpHttp.McpContext = {
  resolveGrant: (req, bridgeOnly, expectedResource, recordUse) => grantOf(req, bridgeOnly, { mcpResource: expectedResource, recordUse }),
  actionsForGrant: (grant, req) => agentRoutes.visibleActionsFor(grant, req),
  rules: agentRoutes.RULES,
  dispatch: dispatchMcpAction,
};

// ── Server ──────────────────────────────────────────────
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const method = req.method ?? "GET";
  // the very first look at a request: one that brings back a one-time value a web address check sent out is noted,
  // whatever name it came in on (server/share-addresses.ts noteNonce). It only notes: nothing here answers or opens
  const checking = shareAddresses.noteNonce(url.searchParams, collab.isBridgePath(url.pathname) || url.pathname === "/share/p" || url.pathname.startsWith("/share/p/") || projectAiDoor.isAiPath(url.pathname));
  if (!plainPath(req.url)) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "that path isn't written plainly" })); }
  try {
    // Project credentials never enter the ordinary owner, agent, or other service-key handlers.
    const path = url.pathname;
    // the name it came in on, read one way (server/host-name.ts); null for none, two, or a malformed one
    const host = hostOf(req), knownHost = knownName(host);
    // a site preview's own web address (server/project-sites.ts): that site's files and nothing of the OS. Before every
    // other handler, so no OS route, sign-in page, share link or asset is ever answered on such a name
    const site = !knownHost && !shareAddresses.isShareHost(host) ? projectSites.hostMatch(host) : null;
    if (site) return projectSites.serveHost(req, res, url, site);
    // and the other way round: a request a previewed site's page made (or one that hides who made it, from a neighbouring
    // address) gets nothing on this OS's own names or its share addresses
    if (siteBorn(req)) return json(res, 403, { error: "forbidden" });
    // a proxy that makes a certificate the first time a site address is asked for checks the name here first: yes or no
    if (path === projectSites.ASK_PATH) {
      if (!knownHost && !shareAddresses.sharingOnly(host)) return json(res, 403, { error: "forbidden" });
      res.writeHead((method === "GET" || method === "HEAD") && projectSites.knownAddress(url.searchParams.get("domain") ?? "") ? 200 : 404, { "cache-control": "no-store", "content-length": 0 });
      return res.end();
    }
    const onShare = collab.isBridgePath(path) || path === "/share/p" || path.startsWith("/share/p/") || projectAiDoor.isAiPath(path);
    // a web address for sharing being checked (server/share-addresses.ts): every answer on it carries this OS's mark (so
    // the check knows share links and the bridge reached this OS), anything but sharing arriving on it means the edge in
    // front forwards more than share links and the bridge, and the check's own one-time code comes back here (the one
    // door open on a name that isn't listed yet)
    shareAddresses.stamp(host, path, res, checking);
    shareAddresses.noteArrival(host, onShare);
    if (path.startsWith(shareAddresses.CHECK_PATH)) {
      const r = shareAddresses.answerCheck(host, method, path.slice(shareAddresses.CHECK_PATH.length));
      res.setHeader("cache-control", "no-store");
      return json(res, r.status, r.body);
    }
    if (onShare) {
      // allowedHosts, or a web address for sharing (answered for sharing only when it isn't in allowedHosts)
      if (!knownHost && !shareAddresses.sharingOnly(host)) return json(res, 403, { error: "Open this project from a trusted address." });
      if (!features.on("projects")) return json(res, 404, { error: features.FEATURE_OFF });
      await projects.settle();
      if (collab.isBridgePath(path)) return await collab.serveBridge(req, res, url, { json, body });
      // one shared project in someone's own ChatGPT or Claude (server/project-ai-mcp.ts): its own door, its own keys
      if (projectAiDoor.isAiPath(path)) return await projectAiDoor.serve(req, res, url);
      return await collab.serveShare(req, res, url);
    }
    // a web address for sharing that isn't in allowedHosts answers for share links and the bridge only: its sign-in, the
    // app, the API and the assets aren't here, whatever the proxy in front forwards (defense in depth)
    if (shareAddresses.sharingOnly(host)) return json(res, 404, { error: "not found" });
    // Remote MCP & OAuth 2.1 (server/mcp-http.ts, server/mcp-oauth.ts): answered on allowedHosts AND on mcp.publicUrl.
    // On an MCP-bridge-only host (mcp.publicUrl not in allowedHosts), every other path returns 404.
    const onMcpBridge = mcpOnly(host);
    if (mcpOAuth.isOAuthPath(path)) {
      if (!knownHost && !onMcpBridge) return json(res, 403, { error: "forbidden" });
      return await mcpOAuth.handleOAuth(req, res, url);
    }
    if (mcpHttp.isMcpPath(path)) {
      if (!knownHost && !onMcpBridge) return json(res, 403, { error: "forbidden" });
      return await mcpHttp.handleMcpHttp(req, res, onMcpBridge, mcpCtx);
    }
    if (onMcpBridge) return json(res, 404, { error: "not found" });
    if (path.startsWith("/os/api/") && collab.isBridgeCredential(req))
      return json(res, 403, { error: "This key only opens its shared project." });
    // Messages' door (server/messages.ts): another owner's OS knocks here, every call signed by its card key (there is
    // no key or token that opens anything else)
    if (messages.isDoorPath(path)) {
      if (!HOSTS.has(req.headers.host ?? "")) return json(res, 403, { error: "Not from this address." });
      if (!features.on("messages")) return json(res, 404, { error: features.FEATURE_OFF });
      return await messages.serveDoor(req, res, url, { json, body });
    }
    // The desktop relay has its own credentials. Its entire action namespace stays out of trusted()/agentOf().
    if (desktopLine.isActionPath(url.pathname)) return await desktopLine.handleAction(req, res, json);
    if (url.pathname === desktopLine.LINE_PATH) return json(res, 404, { error: "not found" }); // WebSocket upgrade only
    // a name this OS doesn't answer at (DNS rebinding, an unknown vhost, two Host headers, a malformed one): refused here,
    // before the sign-in page and every other handler
    if (!knownHost) return json(res, 403, { error: "forbidden" });
    if (url.pathname === "/os/login/first" && process.env.BWOS_FIRST_OPEN && config.host === "127.0.0.1" && config.auth.token && !config.users.size)
      return firstOpen(req, res, config.port, config.auth.token, process.env.BWOS_FIRST_OPEN);
    if (people.authOn() && url.pathname === "/os/login") {
      if (method === "POST") {
        // signing in is this page's own form: a browser that says the form came from another site (one that would sign
        // this browser in as someone else) is shown the page again, signed in as nobody new
        if (["cross-site", "same-site"].includes(String(req.headers["sec-fetch-site"] ?? ""))) return loginPage(res);
        const form = new URLSearchParams(Buffer.concat(await Array.fromAsync(req as AsyncIterable<Buffer>)).toString());
        const token = form.get("token") ?? "";
        // the owner token, or one of a team space's people: the cookie carries whoever signed in
        if (people.byToken(token)) {
          res.writeHead(303, { location: "/", "set-cookie": `bwos=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=15552000` });
          return res.end();
        }
        return loginPage(res, true);
      }
      return loginPage(res);
    }
    if (people.authOn() && url.pathname === "/os/logout") {
      // signing out is the person's own click (or the address bar): another site can't send a browser here to do it
      if (!ownAsk(req)) { res.writeHead(303, { location: "/", "cache-control": "no-store" }); return res.end(); }
      res.writeHead(303, { location: "/os/login", "set-cookie": "bwos=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0", "cache-control": "no-store" });
      return res.end();
    }
    // editor handoff links: the token in the path is the credential (server/share.ts); GET only, known hosts only
    if (url.pathname.startsWith("/os/share/") && knownHost) {
      if (!features.on("content")) return json(res, 404, { error: features.FEATURE_OFF });
      if (method !== "GET" && method !== "HEAD") return json(res, 405, { error: "read-only" });
      if (!(await handleShare(req, res, url, sendFile))) json(res, 404, { error: "not found" });
      return;
    }
    // Connect a computer: the setup script and the one-time key for a code the owner just made (server/connect.ts).
    // The code in the path is the credential, as for a share link; known hosts only
    if (url.pathname.startsWith("/os/connect/") && knownHost) return connect.handle(req, res, url.pathname);
    // file previews: a sandboxed HTML page and the css / js / images beside it. The ticket in the path is the key
    // (server/preview.ts) — a page with no origin sends no cookie; GET / HEAD only, known hosts only
    if (url.pathname.startsWith("/os/preview/") && knownHost) return preview.handle(req, res, url);
    // Android share target (the installed PWA's share sheet): the owner's login cookie, never a cross-site post. It's a
    // top-level navigation from the OS share sheet, so there may be no Origin (or "null") — Sec-Fetch-Site says who sent it.
    if (url.pathname === "/os/jot/share-target" && method === "POST" && knownHost) {
      const site = String(req.headers["sec-fetch-site"] ?? "");
      const origin = req.headers.origin;
      let sameOrigin = site !== "cross-site" && site !== "same-site";
      if (origin && origin !== "null") { try { sameOrigin = hostText(new URL(origin).host) === host; } catch { sameOrigin = false; } }
      if (!features.on("jot")) return json(res, 404, { error: features.FEATURE_OFF });
      const who = people.personOf(req);
      if (!who) return sharedPage(res, 401, "Log in first", `Open ${htmlEsc(inst.SHORT_NAME)}, log in, then share again.`, "/os/login");
      if (who.role !== "owner") return sharedPage(res, 403, "Not saved", "Only the owner's sign-in can add to Jot.");
      if (!sameOrigin) return sharedPage(res, 403, "Not saved", "That share didn't come from this app.");
      try {
        const item = await jot.saveShare(await jot.readShare(req), "bruce");
        const what = item.files.length ? `${item.files.length} image${item.files.length > 1 ? "s" : ""}${item.text ? " and text" : ""}` : "Text";
        res.writeHead(303, { location: `/os/jot/shared?what=${encodeURIComponent(`${what} saved to your clipboard stash.`)}`, "cache-control": "no-store" });
        return res.end();
      } catch (e: any) { return sharedPage(res, e?.code === 413 ? 413 : 400, "Not saved", htmlEsc(e?.message ?? String(e))); }
    }
    // app icon + manifest stay public so "Add to Dock" gets the BW icon before login (nothing private in them);
    // so does the skin (server/skin.ts): the login page wears it
    if (knownHost && url.pathname.startsWith("/os/skin/")) {
      if (method !== "GET" && method !== "HEAD") return json(res, 405, { error: "read-only" });
      let rel = "";
      try { rel = decodeURIComponent(url.pathname.slice("/os/skin/".length)); } catch {}
      const f = skin.fileFor(rel);
      if (!f) return json(res, 404, { error: "not found" });
      // a version in the address (the skin's newest mtime) makes it safe to keep for good; without one, ask every time
      return sendFile(req, res, f.abs, url.searchParams.get("v") === skin.version() ? "public, max-age=31536000, immutable" : "no-cache", false,
        { "content-type": f.type, "x-content-type-options": "nosniff", ...(f.type.startsWith("image/svg+xml") ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; sandbox" } : {}) });
    }
    // On another person's OS (a skin) the built-in icons are theirs too: any page, bookmark, cached shell or a browser's own
    // /favicon.ico request that asks for /icons/… gets the skin's picture, never the Bruce Works one underneath.
    // iPhones also look for the Home Screen icon at the site root (/apple-touch-icon.png, -precomposed, -180x180) and
    // may check with HEAD before they fetch; without these, a phone that asks that way is sent to the login page and
    // the icon comes out as a plain letter (the owner's iPhone on the iOS 27 beta, 2026-10-11).
    const getOrHead = method === "GET" || method === "HEAD";
    const iconPath = /^\/apple-touch-icon(-precomposed)?(-\d+x\d+)?\.png$/.test(url.pathname) ? "/icons/apple-touch-icon.png" : url.pathname;
    if (knownHost && getOrHead && (iconPath === "/favicon.ico" || /^\/icons\/[\w.-]+$/.test(iconPath))) {
      const own = skin.skin ? skin.iconFor(iconPath) : null;
      if (own) return sendFile(req, res, own.abs, "public, max-age=86400", false, { "content-type": own.type, "x-content-type-options": "nosniff", ...(own.type.startsWith("image/svg+xml") ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; sandbox" } : {}) });
      if (url.pathname === "/favicon.ico" && SERVE_UI && existsSync(join(DIST, "icons/favicon-64.png"))) return sendFile(req, res, join(DIST, "icons/favicon-64.png"), "public, max-age=86400");
    }
    const publicAsset = SERVE_UI && getOrHead && /^\/(manifest\.webmanifest|icons\/[\w.-]+)$/.test(iconPath);
    if (publicAsset && knownHost) {
      const abs = join(DIST, iconPath);
      if (existsSync(abs) && url.pathname === "/manifest.webmanifest") {
        const body = inst.manifest(readFileSync(abs, "utf8"));
        res.writeHead(200, { "content-type": MIME[".webmanifest"], "content-length": Buffer.byteLength(body), "cache-control": "public, max-age=86400" });
        return res.end(body);
      }
      if (existsSync(abs)) return sendFile(req, res, abs, "public, max-age=86400");
    }
    const service = serviceRoutes.get(method + " " + path);
    if (service) return await service(req, res, url, []);
    if (!trusted(req, !["GET", "HEAD"].includes(method))) {
      // a how-to video file refused (no sign-in on the request, an unknown host): into the Help report, the cookie only as yes / no
      if (url.pathname === "/os/api/help/file") help.report({ kind: "refused", file: help.fileName(url.searchParams.get("path")), host: String(req.headers.host ?? "").slice(0, 80),
        cookie: /(^|;\s*)bwos=/.test(String(req.headers.cookie ?? "")), range: String(req.headers.range ?? "").slice(0, 40), ua: String(req.headers["user-agent"] ?? "").slice(0, 200) });
      if (people.authOn() && !tokenOk(req) && method === "GET" && !url.pathname.startsWith("/os/api/")) {
        res.writeHead(303, { location: "/os/login" });
        return res.end();
      }
      const who = people.personOf(req);
      if (who && who.role !== "owner") return json(res, 403, people.refusal(who));
      if (url.pathname.startsWith("/os/api/agent/") && grantOf(req, false, { recordUse: false }) !== null) {
        return json(res, 403, { error: "This AI connection does not have access to that area." });
      }
      if (people.authOn() && !who) res.setHeader("x-bwos-signed-out", "1"); // the page goes to the sign-in (src/lib/signed-out.ts)
      return json(res, 403, { error: "forbidden" });
    }
    // an area that's switched off (Settings → Features, server/features.ts) isn't there: its routes answer 404, whoever asks
    if (features.off(url.pathname)) return json(res, 404, { error: features.FEATURE_OFF });
    if (financeLock.blocks(req, url.pathname, method)) return json(res, 423, { error: "Finance is locked. Enter your PIN on the Finance tab.", locked: true });
    // the project list is read before a handler needs it, holding nobody else up (server/projects.ts); at once most times
    if (url.pathname.startsWith("/os/api/")) await (features.on("projects") ? projects.settle() : lookAtShares());
    for (const [m, re, h] of routes) {
      const match = m === method && url.pathname.match(re);
      if (match) return await h(req, res, url, match.slice(1));
    }
    if (url.pathname.startsWith("/os/api/")) return json(res, 404, { error: "not found" });
    if (SERVE_UI && existsSync(DIST)) {
      const file = uiFile(DIST, KEPT_PIECES, url.pathname, { accept: String(req.headers["accept-encoding"] ?? ""), range: !!req.headers.range });
      if (file === "missing") { res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }); return res.end("not found"); }
      // the shell goes out with the instance, the feature switches and the skin already in it (server/instance.ts)
      if (file === "page") {
        const page = inst.indexHtml(readFileSync(join(DIST, "index.html"), "utf8"), meOf(req));
        const zip = takesGzip(String(req.headers["accept-encoding"] ?? "")), body = zip ? gzipSync(page, { level: 6 }) : Buffer.from(page);
        res.writeHead(200, { "content-type": MIME[".html"], "content-length": body.length, "cache-control": "no-cache", vary: "accept-encoding", ...(zip ? { "content-encoding": "gzip" } : {}), ...OWN_FRAMES });
        return res.end(method === "HEAD" ? undefined : body);
      }
      // (a packed file keeps its own kind: app.js.br is still a script)
      return sendFile(req, res, file.path, file.cache, false, { "content-type": MIME[extname(url.pathname).toLowerCase()] ?? "application/octet-stream", ...file.headers });
    }
    json(res, 404, { error: "UI not built — run `npm run dev` (http://127.0.0.1:5173) or `npm start`" });
  } catch (e: any) {
    // ContentError carries an HTTP status (409 conflict, 503 NAS offline, …) and sometimes extra fields for the UI
    if (!res.headersSent) json(res, statusOf(e), { error: e?.message ?? String(e), ...(e?.extra ?? {}) });
  }
});

// Keep the original header list complete. Node's default count cap can silently truncate it; the byte cap still applies.
server.maxHeadersCount = 0;
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  // a sharing-only name has no sockets; any other name this OS doesn't answer at is closed by trusted() below (the desktop
  // relay checks its own name first, server/desktop-line.ts)
  if (collab.isBridgeCredential(req) || shareAddresses.sharingOnly(hostOf(req)) || mcpOnly(hostOf(req))) return socket.destroy();
  // a site preview's own address has no sockets, and a previewed site's page opens none here
  if (projectSites.hostMatch(hostOf(req)) || siteBorn(req)) return socket.destroy();
  if (req.url === desktopLine.LINE_PATH) return desktopLine.upgrade(req, socket, head);
  if (!trusted(req, true) || features.off(new URL(req.url ?? "/", "http://x").pathname)) return socket.destroy();
  const upgradeUrl = new URL(req.url ?? "/", "http://x");
  if (upgradeUrl.pathname === realtimeVoice.WS_PATH) {
    if (!realtimeVoiceOwner(req) || upgradeUrl.searchParams.get("demo") === "1" || req.headers["x-bwos-demo"] === "1") {
      const payload = JSON.stringify(realtimeVoiceDenied);
      socket.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(payload)}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n${payload}`);
      return;
    }
    // The last call's connection to the provider is still closing (half a second at the most): this one waits for it.
    const closing = realtimeVoice.settled();
    if (closing) {
      const drop = () => socket.destroy();
      socket.once("error", drop);
      void closing.then(() => {
        socket.off("error", drop);
        if (!socket.destroyed) server.emit("upgrade", req, socket, head);
      });
      return;
    }
    const agent = upgradeUrl.searchParams.get("agent") ?? "";
    const check = realtimeVoice.precheckUpgrade(agent);
    if (!check.ok) {
      const statusText = check.status === 429 ? "Too Many Requests" : check.status === 503 ? "Service Unavailable" : "Forbidden";
      const payload = JSON.stringify({ error: check.reason, code: check.code, plain: true });
      socket.end(`HTTP/1.1 ${check.status} ${statusText}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(payload)}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n${payload}`);
      return;
    }
    return wss.handleUpgrade(req, socket, head, (ws) => realtimeVoice.attachClient(ws, agent));
  }
  if (req.url === "/os/browser/ws") return wss.handleUpgrade(req, socket, head, (ws) => browser.attach(ws));
  if (req.url === agentBrowser.SOCKET_PATH) return agentBrowser.pipe(req, socket, head);
  const m = (req.url ?? "").match(/^\/os\/pty\/([a-z0-9]+)$/);
  if (!m || !config.terminals) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => pty.attach(m[1], ws));
});
// (a share-page preview job still running is killed with its whole process group and waited for, 2 s at most, so nothing
// is left behind: server/share-previews.ts)
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => {
  realtimeVoice.shutdown();
  browser.shutdown();
  void sharePreviews.shutdown().finally(() => process.exit(0));
});

// startup work that may start a child process: after the seal (server/seal.ts) and every module has loaded, before listen
// a queue it can't pick up (a jobs file it can't write, one in an older shape) never stops the OS from listening: one
// plain line (the error's code, no message, no stack, no path), the file stays as it was, and it's tried on the next start
try { youtube.recover(); } catch (e: any) {
  console.error(`YouTube: the download queue couldn't be picked up after the restart (${e?.code ?? e?.name ?? "error"}); data/youtube/jobs.json is left as it was and is tried again on the next start`);
}
// videos someone asked to have watched (server/watch-for-me.ts)
try { watchForMe.recover(); } catch (e: any) { console.error(`Watch it for me: couldn't pick up where it stopped (${e?.code ?? e?.name ?? "error"})`); }
// GitHub invites a stopped OS left half-way (sent, not yet read back): read back in the background, with the switch on
try { collab.settleOnStart(); } catch (e: any) { console.error(`Project repo: couldn’t look for invites left half-way (${e?.code ?? e?.name ?? "error"})`); }
for (const a of SERVER_ADDONS) a.afterListen?.();
if (features.on("appLine")) await switchPhoneLine(true);
// (before anything asks after a chat: from here on nobody waits on an agent's own database)
serveChats();
// the Crew list's starting point for each agent, before the first request can be answered (a reply landing before the
// first Crew live pass still counts as new); a database that's busy now is tried again on that pass
if (features.on("crew")) { try { chatMarks.prime(); } catch (e: any) { console.error(`Crew list: couldn't note where each agent's chats start (${e?.code ?? e?.name ?? "error"}); tried again in a second`); } }
server.listen(config.port, httpBindHost, () => {
  console.log(`${inst.PRODUCT} server on http://${httpBindHost}:${config.port}${PROD ? "" : "  (UI: http://127.0.0.1:5173)"}`);
  // read before anyone asks, holding nobody up: the project folders and their counts, and the chats' answers so far
  if (SERVE_UI) timers.every("ui-pieces", "The last versions' screens", 24 * 3600_000, async () => {
    const packed = provePacked([join(DIST, "assets"), KEPT_PIECES]);
    const k = await keepPieces(DIST, KEPT_PIECES);
    await packed;
    await provePacked([KEPT_PIECES]); // (what was kept just now)
    if (k.failed) { const say = `${k.failed} of this version's files couldn't be kept (${k.why}): a window open across the next update may need a reload`; console.error(`The last versions' screens: ${say}`); return { note: say, warn: true }; }
    return `${k.added} kept, ${k.dropped} dropped`;
  }, { first: 0, what: "Keeps each version's screens a week, for windows left open across an update" });
  if (features.on("projects")) void projects.warm();
  if (features.on("crew")) void chatMarks.settle({ look: true }); // (a look: nothing is written for it, no room loaded)
});
