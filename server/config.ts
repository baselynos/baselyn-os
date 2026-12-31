import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve, join } from "node:path";
import { cleanChoices, DEFAULT_INSTANCE, isFeatureKey, type Instance } from "../src/lib/instance-defs.ts";
import { isSpace, type SpaceId } from "../src/lib/spaces.ts";
import { checkShareBase } from "../src/lib/project-collab.ts";
import { readShareLabel, readShareName, SHARE_ADDRESSES_MAX } from "../src/lib/share-addresses.ts";
import { audioService } from "./audio-host.ts";
import { secret } from "./child-env.ts"; // the secrets it reads (sealed out of process.env once the server has loaded)
import { parseComplete, type CompleteRaw } from "./chat-complete-target.ts"; // chat autocomplete's models, and where they may be

export const ROOT = resolve(import.meta.dirname, "..");
// "~" alone or "~/…" is the home folder; anything else is relative to the core (a bare "~" used to open <core>/~)
export const expand = (p: string) => (p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(2)) : resolve(ROOT, p));
// BWOS_DATA moves app data (tests point it at a temp dir so they never touch data/)
export const DATA = process.env.BWOS_DATA ? expand(process.env.BWOS_DATA) : join(ROOT, "data");
// BWOS_HERMES_HOME only exists for tests and dev (a fake Hermes home, read on this machine); the live host reads ~/.hermes
export const HERMES_HOME = process.env.BWOS_HERMES_HOME ? expand(process.env.BWOS_HERMES_HOME) : join(homedir(), ".hermes");

type RawConfig = {
  host: string;
  port: number;
  // Host headers accepted when a reverse proxy fronts the app (e.g. Caddy on the VM's :3000)
  allowedHosts?: string[];
  // Proxies in front of the OS whose X-Forwarded-For it believes, besides this machine itself (always trusted): IP
  // addresses or ranges ("100.101.102.103", "100.64.0.0/10"). The share page counts each visitor by the address the
  // nearest proxy not on this list saw (server/share-limits.ts), so put the edge server's address here when a bridge-only
  // Caddy on this machine sits behind it (deploy/bridge-only-caddy/README.md).
  trustedProxies?: string[];
  desktopLine?: { host?: string; keysFile?: string }; // exact public Host and absolute path to the root-owned digest file
  callDesk?: { url?: string }; // the team replica address; its key comes only from BWOS_CALL_DESK_KEY
  appLine?: { adminSocket?: string; osSocket?: string; uploadSpool?: string; maxUploadBytes?: number; routes?: string[]; relay?: string; transcript?: string;
    audioHosts?: string[]; summarizeRecordings?: boolean; recordingTranscript?: "home" | "xai";
    // The owner's drop folder for agents, which a phone's Inbox shows and adds to (server/app-line/inbox.ts): an
    // absolute path to one of the Files workspaces in `workspaces`. Unset = no Inbox on the phone.
    inbox?: string };
  links?: { label: string; url: string }[];
  auth?: { token: string };
  terminals?: boolean;
  workspaces?: { name: string; path: string }[];
  // The owner's NAS share, mounted on this machine (docs/NEW-OS.md): Files offers it as a writable workspace (named
  // "NAS · <owner>" unless name says otherwise) while it's mounted; protected = its top-level folders Files never writes;
  // share = the whole share's mount when root is one folder in it (a chat's MEDIA: lines may show files from all of it).
  nas?: { root?: string; name?: string; protected?: string[]; share?: string };
  // exec "ssh" when running on the Mac; "local" when this app runs on the Mira VM itself (the default, and what any
  // other host wants). missionControl: no longer read (2026-10-04) — the roster comes from Hermes and AI spend from
  // Mira's usage scripts; an old config that still has it is fine. An add-on may keep keys of its own here (addons/missions).
  mira?: { exec?: "ssh" | "local"; ssh?: string; missionControl?: string; financeOS?: string; [k: string]: unknown };
  library: {
    root: string;
    inboxes?: string[];
    projects?: string[];
    // capture: copy new files into Inbox/<Agent>/ (for Hermes caches, which prune anything older than 24 h)
    sources?: { id: string; name: string; path: string; agent: string; capture?: boolean }[];
  };
  // imageToolsUrl: helios-imagetools (GPU background removal), e.g. http://192.168.50.205:8766 (a GPU machine on the home network)
  // songsUrl: helios-acestep (ACE-Step 1.5 song generation) on a GPU machine, e.g. http://192.168.50.8:8001
  // motion: Studio → Motion (server/motion.ts). skills = the folder the motion skills are in (default
  // ~/.hermes/skills/media); remotion / hyperframes = each engine's skill folder there (default remotion-field-manual /
  // hyperframes-field-manual; a skill with a motion.json brings its own style); hyperframesBin = the HyperFrames CLI if
  // it isn't on PATH (a path in `hyperframes`, the key's old meaning, still works)
  // presets: this host's own Studio presets (a label and the words put in front of the prompt)
  // video: Studio → Video (server/video.ts). comfyUrl = ComfyUI on a GPU machine (e.g. http://192.168.50.8:8188) for the free
  // engines; capUsd = the month's cap on paid (Higgsfield) runs, default 20 (the owner can change it in Studio → Video).
  // The Higgsfield key is HIGGSFIELD_KEY="<key id>:<key secret>" in the env file, never here.
  // google: Studio's second image engine, Google's image model through the Antigravity CLI (agy) signed in with the
  // owner's Google AI plan (no API key). Absent unless set. bin = the agy command (default agy on PATH); model = the
  // agent model that hands the brief to agy's image-generator (default gemini-3.8-flash-low); brain = where agy saves
  // each conversation's files (default ~/.gemini/antigravity-cli/brain); minutes = one image's time limit (default 5);
  // agentDaily / crewDaily = how many Google images one agent / the whole crew may make a day (defaults 10 / 30; 0 = none)
  // voiceAgents: the crew's Studio → Voice takes (xAI text to speech on the owner's sign-in, never the API key):
  // agentDaily / crewDaily = how many characters one agent / the whole crew may have spoken a day (defaults 30,000 / 100,000; 0 = none)
  // gpuName: what Studio calls the machine its songs and free video clips are made on ("Helios" on the owner's OS; without
  // it, "the GPU server"): a machine's own name never shows on anyone else's OS.
  studio?: {
    gpuName?: string; model?: string; maxConcurrent?: number; saveTo?: string; imageToolsUrl?: string; songsUrl?: string; presets?: { id: string; label: string; prefix: string }[];
    google?: { bin?: string; model?: string; brain?: string; minutes?: number; agentDaily?: number; crewDaily?: number };
    voiceAgents?: { agentDaily?: number; crewDaily?: number };
    motion?: { skills?: string; saveTo?: string; remotion?: string; hyperframes?: string; hyperframesBin?: string; writeMinutes?: number; renderMinutes?: number };
    // xai: Grok Imagine on the owner's xAI sign-in in Hermes (python = Hermes' Python, hermes = its code; defaults
    // ~/.hermes/hermes-agent/venv/bin/python and ~/.hermes/hermes-agent). Never the xAI API key.
    video?: { comfyUrl?: string; capUsd?: number; xai?: { python?: string; hermes?: string } };
  };
  fleet?: { hide?: string[] };
  finance?: { db: string; invoiceDir: string; quoteDir?: string; legacyDocDir?: string; invoiceScanDirs?: string[]; invoicePrefix?: string; quotePrefix?: string; documentStudio?: string; squareLocation?: string };
  hermes?: { api: string; profiles: { id: string; name: string; role?: string }[] }; // role: the roster's one-line job title
  // timezone: the clock Web's Chrome runs on (an IANA name). Default jot.timezone, the owner's own; set it when the
  // server's zone (UTC on Mira) isn't where its internet address is, or Cloudflare-protected sites stop at a check.
  browser?: { chrome?: string; profileDir?: string; startUrl?: string; timezone?: string };
  // The crew's own browser shown in Web (server/agent-browser.ts): Camofox's API and its noVNC viewer on this machine,
  // and the Camofox identity the crew's Hermes profiles share (their browser.camofox.user_id). Without userId: none.
  agentBrowser?: { camofox?: string; view?: string; userId?: string; name?: string; profileDir?: string };
  // NAS folder with one <Agent>/ per Hermes profile: Skills/ + Memory/ mirrors, Outputs/ (server/agent-files.ts)
  agentFiles?: { root: string; everyMinutes?: number };
  // The secret card (server/secret-asks.ts): filer, the absolute path of the command that files a handed-over value in
  // the password manager (the value on its stdin only). Empty: no password manager connected.
  secrets?: { filer?: string };
  // Content workspace: the ONLY folders video projects may live in (server-side allowlist; the UI can't add one).
  // A project folder is one direct child of a root; uploads, scripts and share downloads never leave it.
  content?: {
    roots?: { id: string; name: string; path: string; platform?: string; brand?: string; project?: string }[]; maxUploadGB?: number;
    // Talk it out: the faster-whisper service that transcribes voice takes (e.g. http://192.168.50.205:8765 on a GPU machine)
    // `names`: people, places and products the owner says often, spelled the way they should be written (voice typing, calls)
    whisper?: { url: string; language?: string; names?: string[] };
    // Jade's Daily Digest: the folder her Hermes cron job writes each run to (read-only)
    digest?: { dir: string; name?: string };
    // Slides → Import: read-only folders to pick existing decks, notes and images from (e.g. Content Studio's class decks)
    slideLibrary?: { name: string; path: string }[];
  };
  // YouTube downloads (server/youtube.ts): yt-dlp (default ~/.local/bin/yt-dlp, else PATH), the Library folder videos
  // land in, and the caps. jsRuntime is what yt-dlp solves YouTube's player challenge with: "node" = this server's Node
  youtube?: { ytdlp?: string; jsRuntime?: string; saveTo?: string; maxMinutes?: number; maxGB?: number; maxHeight?: number; downloadMinutes?: number };
  // Music (server/music.ts; the `music` feature): the default Library folder songs go to, the longest a song may be,
  // the pause between downloads (seconds) and the MP3 bitrate (kbps: 128, 160, 192, 256 or 320)
  music?: { saveTo?: string; maxMinutes?: number; gapSeconds?: number; bitrate?: number };
  // Projects (server/projects.ts): a client, a venture, or the owner himself. A project is one folder directly under a root;
  // "mine" roots hold the owner's own ventures, "client" roots other people's. exclude = folder names that aren't projects.
  // space: which space (Work, Family, School) the root's projects are in unless a project says otherwise (default work)
  // shareBaseUrl: the public address project share links and OS connect codes start with (an https origin, e.g.
  // "https://projects.example.com", reverse-proxied to this OS bridge-only (deploy/bridge-only-caddy) and listed in
  // allowedHosts after the OS's own name); unset (or http, left out), the web uses the address the owner has the OS open
  // on and the phone https://<the first domain in allowedHosts>
  // preview: Publish Preview's host (server/preview-host.ts, bruceworks-preview 1.1.0): envFile = a mode-600 file with
  // PREVIEW_OWNER_URL, PREVIEW_OWNER_TOKEN and PREVIEW_PUBLIC (e.g. ~/.config/bw-intel/preview.env), or ownerUrl +
  // a mode-600 tokenFile; publicUrl overrides PREVIEW_PUBLIC. Unset: Publish Preview isn't offered on this OS
  // shareAddresses: more public share addresses beside shareBaseUrl (Settings → Web addresses for sharing writes these,
  // server/share-addresses.ts): each an https origin with a label ("Harbor Light"). The OS answers on such a name for share
  // links and the bridge only, unless the name is also in allowedHosts. shareBaseUrl stays the first, the default.
  // shareEdge: the edge server someone else runs that an address can point at (target = its IP address or name), so
  // Settings can show the DNS record to make; without it Settings says to ask whoever runs the edge
  // siteAddresses: where a project's site previews run (server/project-sites.ts, docs/SITE-PREVIEWS.md). A site in a
  // project's Web/ folder is shown on a web address of its own, never on the OS's. Each key is a name the OS or a share
  // page is opened on ("os.example.com", "projects.example.com"); its value is the pattern of addresses the sites
  // previewed from there get, one "*" standing for a site's own name ("*.sites.example.com"). https always, except
  // under .localhost (this machine, for development). Unset: site previews aren't offered
  projects?: { roots?: { path: string; kind: "mine" | "client"; exclude?: string[]; space?: string }[]; shareBaseUrl?: string;
    shareAddresses?: { url: string; label?: string }[]; shareEdge?: { target?: string; name?: string };
    preview?: { envFile?: string; ownerUrl?: string; publicUrl?: string; tokenFile?: string };
    siteAddresses?: Record<string, string>; siteAddressesSameDomain?: boolean };
  // Jot (server/jot.ts): quick notes, tasks, reminders and the phones' copy/paste stash. A due "remind me" is sent to
  // Discord as Mira by server/remind.ts — "hermes" runs `hermes send` (Mira's own bot credentials, no model involved),
  // "discord" posts with Mira's bot token read from her Hermes .env at send time. Off unless a host turns it on.
  jot?: {
    timezone?: string;
    remind?: {
      via?: "off" | "hermes" | "discord"; to?: string; hermes?: string; hermesHome?: string; mention?: string;
      dm?: string; channel?: string; envFile?: string; api?: string; everySeconds?: number; retrySeconds?: number; maxAttempts?: number;
    };
  };
  // Approvals (server/approvals.ts): the owner-action-center plugin's request store, read here read-only. Answering from the
  // OS runs the plugin's own Store.decide (server/approvals-decide.py) with Hermes' Python. Empty = the plugin's defaults
  // for that profile: its config.yaml owner_action_center.store, else <home>/owner_action_center_v2; <home>/plugins/owner-action-center;
  // <hermes>/hermes-agent/venv/bin/python.
  approvals?: { profile?: string; store?: string; plugin?: string; python?: string };
  // Notifications (server/notify.ts, server/watch.ts): how often the cron runs and the Hermes API are checked, and the
  // VAPID "sub" sent to push services (default https://<the first domain in allowedHosts>)
  notify?: { cronSeconds?: number; gatewaySeconds?: number; subject?: string };
  // Whose OS this is (docs/INSTALL.md). Without the key it's a plain one: "My OS", nobody's names (DEFAULT_INSTANCE).
  // pronoun: how the OS refers to the owner where "you" won't do (what it tells agents): "he", "she" or "they".
  // stock: true on the owner's own OS only: the lines written for his setup (his VM, his crew, Helios) stay word for word.
  instance?: { product?: string; owner?: string; brand?: string; short?: string; pronoun?: "he" | "she" | "they"; nav?: string[]; navSort?: "custom" | "alphabetical"; stock?: boolean;
    /** A line or two about the owner, for the helpers that write in their voice (X drafts, scripts, video tags). Never sent to a browser. */
    about?: string };
  // Switches for every view and major area (the registry in src/lib/instance-defs.ts). `features` is this install's
  // defaults, all on unless set to false; the owner changes them in Settings → Features (data/features.json), except a
  // key listed in `featuresLocked`, which stays what the config says.
  features?: Record<string, boolean>;
  featuresLocked?: string[];
  // A skin folder (docs/SKINS.md): skin.json + skin.css + art. Unset = the built-in Field Manual look.
  skin?: string;
  // The Web view's sites directory: a JSON file ({ "groups": [...] }, docs/INSTALL.md), kept outside the core. Unset: an
  // empty directory (sites agents add still show: data/sites.json).
  sites?: string;
  // School (server/school*.ts, off unless features.school is on). root: the folder the class folders live in, a server
  // path (without it the owner picks one of the Files workspaces or project folders in Settings → School). fileHosts:
  // extra hosts Canvas may hand file downloads and uploads to, beyond its own (*.instructure.com, *.inscloudgate.net).
  // syncMinutes / maxFileMB / maxSyncMB: this install's defaults for what Settings → School shows (30 / 50 / 500).
  school?: { root?: string; fileHosts?: string[]; syncMinutes?: number; maxFileMB?: number; maxSyncMB?: number };
  // Family (server/family.ts, the Family view and the clock calendar's events): calendar is the Family Google calendar's
  // id, work the Bruce Works calendar's (its meetings show as busy). Read and written through Mira's own Google sign-in
  // (token, default <hermes>/google_token.json, only ever read) with Hermes' Python. agent: the Hermes profile that plans
  // an accepted idea (default otto). bufferMinutes: the get-ready and travel gap an agent's idea keeps clear (60).
  // notes: one line about the household that the planning agent is told (ages, health, who goes on dates).
  // Without calendar, Family isn't on this OS.
  // signin: what a family sign-in (BWOS_USERS "kira:family:…", server/people.ts) gets beyond the Family month. finance:
  // "off" (the default) or "view" (all of Finance to look at, nothing to change: no import, no account or invoice edits).
  // remotes: a family member's own OS that keeps a copy of this Family month (Kira OS): { "kira": "http://<her VM>:4100" }.
  // This OS sends it the month as that person's family sign-in sees it and pulls their answers back (server/family-sync.ts),
  // with the key in env BWOS_FAMILY_KEYS ("kira:<key>"). On that copy: replica true (no calendar there: its month comes
  // from the owner's OS), and the same key in its env as BWOS_FAMILY_SYNC_KEY.
  // noteAgent: the one agent here that leaves notes for a family copy's person when the owner asks ("mira"; AGENTS.md
  // §6t Notes); without it notes are off, on this OS and on its copies.
  // kitchen: true puts Family → Kitchen on this OS (the week's dinners, the shopping list, the budget; server/kitchen.ts,
  // docs/FAMILY-KITCHEN.md). Off without it. Not read on a copy (replica): there Kitchen comes over from the owner's OS
  // with the month, while it's on there (server/kitchen-copy.ts).
  // listAsks: true lets the household's own agent (noteAgent) add to the shopping list or take off it when a person here
  // asks it to, under that person's name (server/kitchen-asks.ts). Off without it, and only where kitchen is on.
  family?: { calendar?: string; work?: string; token?: string; python?: string; agent?: string; bufferMinutes?: number; notes?: string; signin?: { finance?: string }; kitchen?: boolean; listAsks?: boolean;
    remotes?: Record<string, string>; replica?: boolean; noteAgent?: string };
  // The Edge VPS's traffic panel (server/vps-traffic.ts, Web → Public · HTTPS): ssh is the login it reads vnStat with
  // (this host's own key, no password), iface the VPS's public interface, includedGB what the plan includes going out
  // (Hetzner bills outgoing only). No block (or false): no panel.
  vps?: { ssh?: string; iface?: string; includedGB?: number; name?: string } | false;
  // Voice mode (server/speech.ts, Settings → Crew and AI → Voice): the local text-to-speech service Crew replies are read aloud
  // with, the twin of content.whisper (e.g. http://192.168.50.205:8767, deploy/voice-tts). voice is
  // the default voice id (af_heart when empty: the service's own default). Without a url there's no voice mode.
  speech?: { url?: string; voice?: string };
  // Chat autocomplete (server/chat-complete.ts, Settings → Features → Chat autocomplete, off until the owner turns it
  // on): complete is the model that suggests how a half-typed Crew message ends. url is a LOCAL Ollama
  // (http://192.168.50.8:11434, kind "ollama", its /api/generate), OpenAI-compatible base (kind "openai": url ends
  // in /v1, its /chat/completions), or Anthropic (kind "anthropic": /v1/messages, x-api-key), on this machine or the
  // home network only (server/chat-complete-target.ts: a public address is left out, and a name that resolves to one
  // is refused as it connects); model is the model's name there; timeoutMs how long it gets (300 to 3,000, default
  // 1,800). Optional, for servers that are picky: maxTokens (8 to 256, default 42; 0 sends none for ollama/openai),
  // stop (default true: stop at the end of the line; ollama/openai only — anthropic rejects whitespace stop_sequences),
  // temperature (0 to 2 for ollama/openai, default 0.2; 0 to 1 for anthropic, omitted by default because Claude 5.5
  // rejects temperature; null sends none), tokenField ("max_tokens", the default, or "max_completion_tokens"; kind
  // openai only), thinking ("disabled", "between_tools", or "adaptive"; kind anthropic only), effort ("low".."max";
  // kind anthropic only). fallback is a cloud or backup model, anywhere, asked only with "on": true (after local fails,
  // or standalone cloud-only when top-level url is omitted — an invalid local url still leaves autocomplete off); its
  // key, if it needs one, is BWOS_COMPLETE_KEY in the env file, never here, and a keyed fallback must be https://
  // unless it's this machine. Without a local url or an enabled fallback there's no autocomplete on this OS (and none
  // on an OS with no sign-in, server/features.ts).
  crew?: { complete?: CompleteRaw & { fallback?: CompleteRaw & { on?: boolean } } };
  // The layout template the OS starts on (src/lib/layouts.ts): "standard" (the default).
  layout?: string;
  // Calendar (server/atlas-calendar.ts, off unless features.calendar is on): google is the Google accounts it reads, by
  // alias: { "personal": "<address>" } (up to 4; each alias's sign-in is ~/.hermes/atlas_planner/credentials/google/<alias>/token.json).
  calendar?: { google?: Record<string, string> };
  // Add-ons & Skins catalog (server/catalog.ts, Settings → Add-ons & Skins): repo or raw catalog.json URL/path.
  // allowAddonInstalls: off by default while staged builds and updater-safe add-on lists are finished (skins always work).
  catalog?: { url?: string; repo?: string; branch?: string; allowAddonInstalls?: boolean };
  // Spaces (src/lib/spaces.ts): on another person's OS they're off unless this is true (the owner's own OS always has them)
  spaces?: boolean;
  // The overnight review (server/review.ts, Command): at is when the morning's review is made, "HH:MM" in jot.timezone
  review?: { at?: string };
  // Help (server/help.ts, the Help view): lessons is the Library folder the how-to videos are in (default "How-to
  // videos"), one folder per lesson with its lesson.json, as tutorials/make.ts --deliver writes them. standard is who shows
  // the standard videos from baselynos.app (server/help-pack.ts): unset, an OS with none of its own; true, always, its own
  // first; false, never. standardUrl is another place to get them (https, or this machine)
  help?: { lessons?: string; standard?: boolean; standardUrl?: string };
  // Self-service OS updates (server/updates.ts, Settings → Updates): pull-based check and one-click update from a
  // core git remote (e.g. a private GitHub core-release repo). Auto-enabled when the running folder is a git clone;
  // set managed: true on push-deployed hosts (like the owner's Mira VM) or enabled: false to hide the updater.
  updates?: { enabled?: boolean; dir?: string; branch?: string; remote?: string; script?: string; unit?: string; managed?: boolean };
  // First-run tactile onboarding walkthrough (server/onboarding.ts): auto: true opens once on fresh installs until completed;
  // start: true shows Start Here on Command instead, until it's hidden or the walkthrough is finished.
  onboarding?: { auto?: boolean; start?: boolean };
  // Native Multi-AI Memory (server/memory.ts): optional Obsidian-compatible Markdown folder (default data/memory).
  memory?: { root?: string };
  // Remote MCP bridge (server/mcp-http.ts, server/mcp-oauth.ts): optional public https:// origin (leave OUT of
  // allowedHosts so the OS answers only /mcp and /os/oauth/* on that hostname).
  mcp?: { publicUrl?: string };
};

// BWOS_CONFIG lets a host keep its own config outside the repo (the VM does: ~/.config/bruce-works-os/config.json)
/** Config calendar.google: { alias: address }, aliases a-z0-9_ (up to 32 long), plain email addresses, 4 at most; anything
 *  else stops the start, so a typo never quietly reads nobody's calendar. */
function googleAliases(v: unknown): Record<string, string> {
  if (v === undefined) return {};
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("config calendar.google must be { \"alias\": \"address\" }");
  const out = Object.entries(v as Record<string, unknown>);
  if (out.length > 4) throw new Error("config calendar.google: 4 accounts at most");
  for (const [alias, address] of out) {
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(alias)) throw new Error(`config calendar.google: "${alias}" isn't an alias (a-z, 0-9, _)`);
    if (typeof address !== "string" || !/^[^\s@/]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/i.test(address)) throw new Error(`config calendar.google.${alias} isn't an email address`);
  }
  return Object.freeze(Object.fromEntries(out)) as Record<string, string>;
}

export const CONFIG_PATH = process.env.BWOS_CONFIG ? expand(process.env.BWOS_CONFIG) : join(ROOT, "bwos.config.json");
/** The OS's own env file (the one its service starts with): BWOS_ENV, read the way every path here is (~ is the home
 *  folder, anything else relative to the core), else beside the config. The one answer for the secret card's writer
 *  (server/secret-asks.ts) and the fence that keeps the file and its copies out of Files (server/files.ts). */
export const ENV_FILE = process.env.BWOS_ENV ? expand(process.env.BWOS_ENV) : join(dirname(CONFIG_PATH), "env");
const raw: RawConfig = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));

/** An invoice or quote number's prefix: capitals, digits and dashes (it goes into a pattern and a file name). */
const prefix = (v: unknown, fallback: string, what: string) => {
  if (v === undefined || v === null || v === "") return fallback;
  if (typeof v !== "string" || !/^[A-Z][A-Z0-9-]{0,15}$/.test(v) || v.endsWith("-")) throw new Error(`bwos: finance.${what} must be capitals, digits and dashes, like "INV" (got ${JSON.stringify(v)})`);
  return v;
};
const text = (v: unknown, fallback: string, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : fallback);
function lineUrl(value: unknown, protocols: string[]) {
  if (typeof value !== "string" || value.length > 240) return false;
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) && !!url.hostname && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}
function callDeskUrl(value: unknown): string | null {
  if (typeof value !== "string" || !/^https?:\/\/[^/?#\\\s@]+(?:\/[^?#\\\s]*)?$/i.test(value)) return null;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return null;
  // Check the written host as well as the parsed one: alternate IPv4 spellings are not configured addresses.
  const host = /^http:\/\/(\[[^\]]+\]|[^/:]+)(?::\d+)?(?:\/|$)/i.exec(value)?.[1].toLowerCase();
  if (url.protocol === "http:" && (!host || !["127.0.0.1", "[::1]", "localhost"].includes(host))) return null;
  return url.href.replace(/\/+$/, "");
}
const localSocketPath = (value: unknown) => typeof value === "string" && isAbsolute(value) && resolve(value) === value ? value : null;
const profiles = (raw.hermes?.profiles ?? []).filter((p) => p && typeof p.id === "string" && typeof p.name === "string");
const maxUploadBytes = raw.appLine?.maxUploadBytes;
const audioHosts = Array.isArray(raw.appLine?.audioHosts) ? raw.appLine.audioHosts.slice(0, 32) : [];
const osSocket = localSocketPath(raw.appLine?.osSocket), adminSocket = localSocketPath(raw.appLine?.adminSocket);
// The owner's own OS says so (instance.stock); nothing else is his, a config with no instance block included (plan Phase E)
const STOCK = raw.instance?.stock === true;
// the agent the UI talks about when it means "your main agent": the first Hermes profile ("your agent" on a host with
// none). agentId is the roster id of Hermes' "default" profile (its name, lowercased: "mira" on the owner's host).
// product "Kira OS" reads as brand "Kira" + the tag "OS" in the title bar unless the config says otherwise
const product = text(raw.instance?.product, DEFAULT_INSTANCE.product, 40), short = text(raw.instance?.short, DEFAULT_INSTANCE.short, 12);
const brand = text(raw.instance?.brand, product.endsWith(` ${short}`) && product.length > short.length + 1 ? product.slice(0, -short.length - 1) : product, 40);
const agent = profiles[0]?.name.trim() || DEFAULT_INSTANCE.agent;
const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const defaultAgentId = slug(profiles.find((p) => p.id === "default")?.name ?? "") || DEFAULT_INSTANCE.agentId;

// a person's name on a team space (BWOS_USERS, leads.callers) and their role there (server/people.ts)
const NAME = /^[a-z][a-z0-9-]{0,30}$/;
const ROLES = new Set(["owner", "caller", "viewer", "family"]);
const USERS = peopleFrom(secret("BWOS_USERS") ?? "");
const desktopHost = raw.desktopLine?.host, desktopKeysFile = raw.desktopLine?.keysFile;
const desktopHosts = [...(raw.allowedHosts ?? []), `127.0.0.1:${raw.port}`, `localhost:${raw.port}`, `[::1]:${raw.port}`];

export const config = {
  ...raw,
  instance: {
    product, owner: text(raw.instance?.owner, raw.instance?.product || raw.instance?.brand ? brand : DEFAULT_INSTANCE.owner, 40), brand, short,
    agent, agentProfile: profiles[0]?.id ?? "default", agentId: defaultAgentId, profiles: profiles.map((p) => ({ id: p.id, name: p.name })),
    pronoun: (["he", "she", "they"] as const).find((x) => x === raw.instance?.pronoun) ?? DEFAULT_INSTANCE.pronoun,
    nav: Array.isArray(raw.instance?.nav) ? [...new Set(raw.instance.nav.filter((v): v is string => typeof v === "string" && /^[a-z]{1,20}$/.test(v)))].slice(0, 20) : [],
    ...(raw.instance?.navSort === "alphabetical" || raw.instance?.navSort === "custom" ? { navSort: raw.instance.navSort } : {}),
    stock: STOCK,
  } satisfies Instance,
  about: text(raw.instance?.about, "", 600),
  // A configured relay makes the inbox available on an existing install, still local until its owner opts in.
  featureDefaults: { ...(process.env.BWOS_MESSAGES_RELAY ? {messages:true} : {}), ...cleanChoices(raw.features) },
  featuresLocked: Array.isArray(raw.featuresLocked) ? raw.featuresLocked.filter(isFeatureKey) : [],
  skin: typeof raw.skin === "string" && raw.skin.trim() ? expand(raw.skin.trim()) : "",
  allowedHosts: raw.allowedHosts ?? [],
  trustedProxies: trustedProxyList(raw.trustedProxies),
  desktopLine: {
    host: typeof desktopHost === "string" && desktopHosts.includes(desktopHost) ? desktopHost : null,
    keysFile: typeof desktopKeysFile === "string" && isAbsolute(desktopKeysFile) ? resolve(desktopKeysFile) : null,
  },
  appLine: {
    configured: [raw.appLine?.adminSocket, raw.appLine?.osSocket].some((value) => value !== undefined && value !== ""),
    adminSocket: osSocket !== adminSocket ? adminSocket : null,
    osSocket: osSocket !== adminSocket ? osSocket : null,
    uploadSpool: typeof raw.appLine?.uploadSpool === "string" && isAbsolute(raw.appLine.uploadSpool) ? resolve(raw.appLine.uploadSpool) : null,
    maxUploadBytes: typeof maxUploadBytes === "number" && Number.isSafeInteger(maxUploadBytes) && maxUploadBytes > 0 ? maxUploadBytes : null,
    routes: Array.isArray(raw.appLine?.routes) ? raw.appLine.routes.filter((url) => lineUrl(url, ["http:", "https:"])).slice(0, 8) : [],
    relay: lineUrl(raw.appLine?.relay, ["wss:"]) ? raw.appLine!.relay! : null,
    transcript: audioService(raw.appLine?.transcript, audioHosts),
    whisperAllowed: (url: unknown) => audioService(url, audioHosts),
    summarizeRecordings: raw.appLine?.summarizeRecordings === true,
    recordingTranscript: raw.appLine?.recordingTranscript === "xai" ? "xai" as const : "home" as const,
    inbox: typeof raw.appLine?.inbox === "string" && isAbsolute(raw.appLine.inbox) ? resolve(raw.appLine.inbox) : null,
  },
  callDesk: { url: callDeskUrl(raw.callDesk?.url) },
  links: raw.links ?? [],
  auth: { token: secret("BWOS_TOKEN") ?? raw.auth?.token ?? "" },
  terminals: raw.terminals ?? false,
  workspaces: (raw.workspaces ?? []).map((w) => ({ name: w.name, path: expand(w.path) })),
  // BWOS_NAS_ROOT overrides the config (tests point it at a folder that isn't there)
  nas: {
    root: process.env.BWOS_NAS_ROOT ? expand(process.env.BWOS_NAS_ROOT) : typeof raw.nas?.root === "string" && raw.nas.root.trim() ? expand(raw.nas.root.trim()).replace(/\/+$/, "") : "",
    name: typeof raw.nas?.name === "string" ? raw.nas.name.trim().slice(0, 40) : "",
    protected: Array.isArray(raw.nas?.protected) ? raw.nas.protected.filter((x): x is string => typeof x === "string" && !!x && !x.includes("/")) : [],
    share: typeof raw.nas?.share === "string" && raw.nas.share.trim() ? expand(raw.nas.share.trim()).replace(/\/+$/, "") : "",
  },
  mira: {
    ...raw.mira, // an add-on's own keys in this block (addons/missions: ledger)
    exec: raw.mira?.exec ?? ("local" as const), ssh: raw.mira?.ssh ?? "", missionControl: raw.mira?.missionControl ?? "", financeOS: raw.mira?.financeOS ?? "",
  },
  library: {
    ...raw.library,
    root: expand(raw.library.root),
    inboxes: raw.library.inboxes ?? [],
    projects: raw.library.projects ?? [],
    sources: (raw.library.sources ?? []).map((s) => ({ ...s, path: expand(s.path) })),
  },
  studio: { ...raw.studio, gpuName: text(raw.studio?.gpuName, "the GPU server", 40), model: raw.studio?.model ?? "", maxConcurrent: raw.studio?.maxConcurrent ?? 2, saveTo: raw.studio?.saveTo ?? "Inbox/Studio", google: googleConfig(raw.studio?.google), voiceAgents: voiceAgentsConfig(raw.studio?.voiceAgents) },
  sites: raw.sites ? expand(raw.sites) : "",
  fleet: { hide: (raw.fleet?.hide ?? []).map((x) => x.toLowerCase()) },
  finance: {
    db: expand(raw.finance?.db ?? "data/finance-dev.sqlite"),
    invoiceDir: expand(raw.finance?.invoiceDir ?? "data/invoices"),
    legacyDocDir: expand(raw.finance?.legacyDocDir ?? "data/business-invoices"),
    invoiceScanDirs: (raw.finance?.invoiceScanDirs ?? []).map(expand),
    invoicePrefix: prefix(raw.finance?.invoicePrefix, "INV", "invoicePrefix"), // The owner's: BW-INV (his config)
    // Quotes sit beside the invoices (…/Documents/Quotes) unless the config says otherwise
    quoteDir: expand(raw.finance?.quoteDir ?? join(dirname(expand(raw.finance?.invoiceDir ?? "data/invoices")), "Quotes")),
    quotePrefix: prefix(raw.finance?.quotePrefix, "Q", "quotePrefix"), // The owner's: BW-Q (his config)
    // The Document Studio page on this host (server/documents.ts). No key = this OS has no document maker.
    documentStudio: raw.finance?.documentStudio ? expand(raw.finance.documentStudio) : "",
    // Square's location for Pay by card links on invoices (server/square.ts). The token is in the env file, never here.
    squareLocation: raw.finance?.squareLocation ?? "",
  },
  hermes: {
    api: process.env.HERMES_API ?? raw.hermes?.api ?? "",
    profiles,
  },
  browser: {
    chrome: raw.browser?.chrome ?? "",
    profileDir: expand(raw.browser?.profileDir ?? "data/browser-profile"),
    startUrl: raw.browser?.startUrl ?? "https://discord.com/app",
    timezone: raw.browser?.timezone ?? raw.jot?.timezone ?? "America/Los_Angeles",
  },
  agentBrowser: raw.agentBrowser?.userId ? {
    camofox: raw.agentBrowser.camofox ?? "http://127.0.0.1:9377",
    view: raw.agentBrowser.view ?? "http://127.0.0.1:6080",
    userId: String(raw.agentBrowser.userId),
    name: raw.agentBrowser.name ?? "",
  } : null,
  // Where the crew's browser (Camofox) keeps its sign-ins on disk: its own default, and the folder its plugin is pointed
  // at when the config names one. Both are on the OS's block list (server/index.ts), whether or not Web shows that browser.
  agentBrowserProfiles: [expand("~/.camofox/profiles"), ...(typeof raw.agentBrowser?.profileDir === "string" && raw.agentBrowser.profileDir.trim() ? [expand(raw.agentBrowser.profileDir.trim())] : [])],
  agentFiles: {
    root: raw.agentFiles?.root ? expand(raw.agentFiles.root) : "",
    everyMinutes: Math.max(5, raw.agentFiles?.everyMinutes ?? 60),
  },
  secrets: { filer: typeof raw.secrets?.filer === "string" && raw.secrets.filer.trim() ? expand(raw.secrets.filer.trim()) : "" },
  content: {
    roots: (raw.content?.roots ?? []).map((r) => {
      if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(r.id)) throw new Error(`bwos: content root id "${r.id}" must be lowercase letters, digits and dashes`);
      // an Instagram brand may name the project it belongs to (§6i), so the OS opens on it while scoped there
      if (r.project !== undefined && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(r.project)) throw new Error(`bwos: content root "${r.id}" project must be a project id`);
      return { id: r.id, name: r.name || r.id, path: expand(r.path), platform: r.platform ?? "youtube", brand: r.brand, project: r.project };
    }),
    maxUploadBytes: Math.round((raw.content?.maxUploadGB ?? 100) * 1024 ** 3),
    whisper: { url: (process.env.BWOS_WHISPER_URL ?? raw.content?.whisper?.url ?? "").replace(/\/+$/, ""), language: raw.content?.whisper?.language ?? "",
      names: Array.isArray(raw.content?.whisper?.names) ? raw.content.whisper.names.filter((n): n is string => typeof n === "string" && !!n.trim()).slice(0, 80) : [] },
    digest: { dir: raw.content?.digest?.dir ? expand(raw.content.digest.dir) : "", name: raw.content?.digest?.name ?? (STOCK ? "Jade's Daily Digest" : "Daily Digest") },
    slideLibrary: (raw.content?.slideLibrary ?? []).map((l) => ({ name: l.name || "Library", path: expand(l.path) })),
  },
  jot: { timezone: raw.jot?.timezone ?? "America/Los_Angeles", remind: remindConfig(raw.jot?.remind ?? {}) },
  approvals: approvalsConfig(raw.approvals ?? {}),
  family: familyConfig(raw.family ?? {}),
  spaces: raw.spaces === true,
  review: { at: /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.review?.at ?? "") ? raw.review!.at! : "05:30" },
  updates: updatesConfig(raw.updates ?? {}),
  onboarding: { auto: process.env.BWOS_ONBOARDING_AUTO === "1" || raw.onboarding?.auto === true, start: raw.onboarding?.start === true },
  memory: { root: typeof raw.memory?.root === "string" && raw.memory.root.trim() ? expand(raw.memory.root.trim()) : "" },
  mcp: { publicUrl: mcpPublic(raw.mcp?.publicUrl) },
  vps: vpsConfig(raw.vps),
  speech: {
    url: ((u) => (/^https?:\/\/[^\s/]+/.test(u) ? u : ""))((process.env.BWOS_SPEECH_URL ?? raw.speech?.url ?? "").trim().replace(/\/+$/, "")), // http(s) only
    voice: /^[a-z0-9]{2,6}_[a-z0-9-]{2,40}$/.test(raw.speech?.voice ?? "") ? raw.speech!.voice! : "", // af_heart, ph_harper, or4_tara…
  },
  crew: { complete: parseComplete(raw.crew?.complete, { key: secret("BWOS_COMPLETE_KEY") || undefined }) },
  layout: typeof raw.layout === "string" ? raw.layout.trim() : "",
  calendar: { google: googleAliases(raw.calendar?.google) },
  catalog: {
    url: typeof raw.catalog?.url === "string" ? raw.catalog.url.trim() : "",
    repo: typeof raw.catalog?.repo === "string" ? raw.catalog.repo.trim() : "",
    branch: typeof raw.catalog?.branch === "string" && /^[a-zA-Z0-9._/-]{1,80}$/.test(raw.catalog.branch.trim()) ? raw.catalog.branch.trim() : "main",
    allowAddonInstalls: raw.catalog?.allowAddonInstalls === true,
  },
  notify: {
    cronMs: Math.max(1, raw.notify?.cronSeconds ?? 60) * 1000, gatewayMs: Math.max(10, raw.notify?.gatewaySeconds ?? 60) * 1000,
    subject: /^(mailto:|https:\/\/)\S+$/.test(raw.notify?.subject ?? "") ? raw.notify!.subject! : undefined,
  },
  projects: {
    roots: projectRoots(raw.projects), shareBaseUrl: shareBase(raw.projects?.shareBaseUrl), shareAddresses: shareAddressList(raw.projects?.shareAddresses),
    shareEdge: shareEdge(raw.projects?.shareEdge), preview: previewHost(raw.projects?.preview),
    siteAddresses: siteAddresses(raw.projects?.siteAddresses, raw.allowedHosts ?? [], [raw.projects?.shareBaseUrl ?? "", ...(Array.isArray(raw.projects?.shareAddresses) ? raw.projects!.shareAddresses!.map((a: unknown) => (typeof a === "string" ? a : (a as { url?: unknown } | null)?.url)).filter((u): u is string => typeof u === "string") : [])], raw.projects?.siteAddressesSameDomain === true),
    // the owner accepted site previews under the OS's own domain: the OS then also refuses what a neighbouring page
    // asks of it without saying who it is (server/index.ts siteBorn)
    siteSameDomain: raw.projects?.siteAddressesSameDomain === true,
  },
  // agent API keys ("mira:<key>,otto:<key>") — agents call /os/api/agent/* with "Authorization: Bearer <key>"
  agentKeys: new Map((secret("BWOS_AGENT_KEYS") ?? "").split(",").map((p) => p.trim().split(":")).filter((p) => p.length === 2 && p[1].length >= 24).map(([a, k]) => [k, a])),
  // the people who sign in to a shared OS, a team space (server/people.ts): "bruce:owner:<token>,robin:caller:<token>".
  // Empty = the one BWOS_TOKEN above, as on the owner's own OS. Each token is that person's login.
  users: USERS,
};

/** Who signs in: the owner (everything), a caller (works the call lists given to them), a viewer (reads), and family (the
 *  Family month and the family agent's ideas on the owner's own OS, Accept or Pass; server/people.ts). */
export type Person = { name: string; role: "owner" | "caller" | "viewer" | "family" };

/** BWOS_USERS → token → person. A bad entry is skipped with a line in the log that never shows its token. */
function peopleFrom(raw: string): Map<string, Person> {
  const out = new Map<string, Person>();
  for (const entry of raw.split(",").map((e) => e.trim()).filter(Boolean)) {
    const parts = entry.split(":");
    const [name, role, token] = parts;
    if (parts.length !== 3 || !NAME.test(name) || !ROLES.has(role) || token.length < 24) {
      console.error(`bwos: a BWOS_USERS entry (${NAME.test(name ?? "") ? name : "unnamed"}) was skipped: it must be name:owner|caller|viewer|family:<token of 24+ characters>`);
      continue;
    }
    out.set(token, { name, role: role as Person["role"] });
  }
  return out;
}

// Without a "projects" key there are no projects yet: every OS lists its own roots (the owner's: his NAS's 20 - Business,
// 25 - Clients and 40 - School, in his config).
function projectRoots(p: RawConfig["projects"]) {
  const roots = p?.roots ?? [];
  return roots.map((r) => {
    if (r.kind !== "mine" && r.kind !== "client") throw new Error(`bwos: projects.roots kind must be "mine" or "client" (got "${r.kind}")`);
    if (!r.path) throw new Error("bwos: every projects.roots entry needs a path");
    if (r.space !== undefined && !isSpace(r.space)) throw new Error(`bwos: projects.roots space must be "work", "family" or "school" (got "${r.space}")`);
    return { path: expand(r.path), kind: r.kind, exclude: (r.exclude ?? []).map(String), space: (r.space ?? "work") as SpaceId };
  });
}

// The public address share links and OS connect codes start with (src/lib/project-collab.ts checkShareBase): an https
// origin only. Anything with a path, query, fragment or sign-in in it stops the start; an http address is left out
// with one log line (a share link or a connect code, which carries a project key, never goes out over plain http).
function shareBase(value: unknown) {
  const checked = checkShareBase(value);
  if (checked === "bad") throw new Error("bwos: projects.shareBaseUrl must be an address like https://projects.example.com, with nothing after the name");
  if (checked === "http") {
    console.warn("bwos: projects.shareBaseUrl must start with https://, so it was left out; share links and connect codes use the OS's own address");
    return null;
  }
  // a name that isn't in allowedHosts is answered for share links and the bridge only (server/share-addresses.ts); one
  // that is keeps answering for everything, as before
  if (checked && !(raw.allowedHosts ?? []).some((host) => typeof host === "string" && host.toLowerCase() === new URL(checked).host))
    console.warn(`bwos: projects.shareBaseUrl (${new URL(checked).host}) isn't in allowedHosts, so the OS answers on it for share links and the project bridge only.`);
  return checked;
}

function mcpPublic(value: unknown): string | null {
  const checked = checkShareBase(value);
  if (checked === "bad") throw new Error("bwos: mcp.publicUrl must be an address like https://mcp.example.com, with nothing after the name");
  if (checked === "http") {
    console.warn("bwos: mcp.publicUrl must start with https://, so it was left out");
    return null;
  }
  if (checked) {
    const normAuthority = (h: string) => h.trim().toLowerCase().replace(/\.$/, "").replace(/:443$/, "");
    const mcpHost = normAuthority(new URL(checked).host);
    const overlaps = (raw.allowedHosts ?? []).some((h) => typeof h === "string" && normAuthority(h) === mcpHost);
    if (overlaps) {
      throw new Error(`bwos: mcp.publicUrl (${mcpHost}) must NOT be listed in allowedHosts; keep it bridge-only`);
    }
    if (!(secret("BWOS_TOKEN") ?? raw.auth?.token ?? "") && USERS.size === 0) {
      throw new Error("bwos: mcp.publicUrl requires an OS sign-in password (BWOS_TOKEN or BWOS_USERS)");
    }
  }
  return checked;
}

// The proxies whose X-Forwarded-For the OS believes (beside this machine): an IP address or a range of them each. Anything
// else stops the start, since a wrong entry would let a visitor pick the address they're counted under.
function trustedProxyList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const bad = () => new Error('bwos: trustedProxies must be a list of IP addresses or ranges, like ["100.101.102.103", "100.64.0.0/10"]');
  if (!Array.isArray(value)) throw bad();
  return value.map((entry) => {
    if (typeof entry !== "string") throw bad();
    const [ip, bits, more] = entry.trim().split("/");
    const v = isIP(ip);
    if (!v || more !== undefined) throw bad();
    if (bits !== undefined && (!/^\d{1,3}$/.test(bits) || Number(bits) > (v === 4 ? 32 : 128))) throw bad();
    return bits === undefined ? ip : `${ip}/${Number(bits)}`;
  });
}

// More share addresses (Settings → Web addresses for sharing writes them): the same rule as shareBaseUrl for each. A bad
// one stops the start, an http one is left out with one log line, the same name twice counts once.
function shareAddressList(value: unknown) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('bwos: projects.shareAddresses must be a list like [{ "url": "https://projects.example.com", "label": "My company" }]');
  const out: { url: string; label: string }[] = [];
  for (const entry of value) {
    const url = entry && typeof entry === "object" ? (entry as { url?: unknown }).url : entry;
    const checked = checkShareBase(url);
    if (checked === "bad" || checked === null) throw new Error("bwos: each projects.shareAddresses url must be an address like https://projects.example.com, with nothing after the name");
    if (checked === "http") { console.warn("bwos: a projects.shareAddresses url must start with https://, so it was left out"); continue; }
    if (out.some((x) => x.url === checked)) continue;
    out.push({ url: checked, label: readShareLabel((entry as { label?: unknown } | null)?.label) });
  }
  if (out.length > SHARE_ADDRESSES_MAX) console.warn(`bwos: projects.shareAddresses lists more than ${SHARE_ADDRESSES_MAX}; the rest were left out`);
  return out.slice(0, SHARE_ADDRESSES_MAX);
}

// The edge server others' addresses can point at: an IP address or a public name, and what to call it.
function shareEdge(value: unknown) {
  if (value === undefined || value === null) return null;
  const v = value as { target?: unknown; name?: unknown };
  const target = typeof v?.target === "string" ? v.target.trim().toLowerCase() : "";
  if (!target) return null;
  if (!isIP(target) && !readShareName(target)) throw new Error("bwos: projects.shareEdge.target must be the edge server's IP address or its public name");
  return { target, name: readShareLabel(v.name) || null };
}

// Site previews (server/project-sites.ts): for each name the OS or a share page is opened on, the pattern of addresses
// its sites get. A pattern is a host name with one "*" in its first label (and nothing else of an address but a port):
// "*.sites.example.com", "site-*.home.example.com". It can never take in one of the OS's own names or a web address for
// sharing: a site must never be answered where the OS is.
export type SiteAddress = { from: string; pattern: string; before: string; after: string; port: string; secure: boolean };
// (a function, not a constant: the config above is built before a constant down here exists)
function sitePattern() { return /^([a-z0-9-]*)\*([a-z0-9-]*)((?:\.[a-z0-9-]+)+)(?::(\d{1,5}))?$/; }
/** A site's own name as it stands in for the "*": 20 hex characters (server/project-sites.ts). */
export const SITE_LABEL = /^[a-f0-9]{20}$/;
/** Does this host (lower case, its port as written) fit the pattern? The part the "*" stood for, or null. */
export function siteLabelOf(address: Pick<SiteAddress, "before" | "after" | "port">, host: string): string | null {
  const at = host.lastIndexOf(":"), port = at > 0 && /^:\d+$/.test(host.slice(at)) ? host.slice(at) : "";
  const name = port ? host.slice(0, at) : host;
  if (port !== address.port || !name.endsWith(address.after) || !name.startsWith(address.before)) return null;
  const middle = name.slice(address.before.length, name.length - address.after.length);
  return middle && !middle.includes(".") ? middle : null;
}
/** The registered domain a name sits under, near enough without the public list of suffixes: its last two labels
 *  ("company.example" for "os.local.company.example"). Two names that share it are neighbours as far as a
 *  browser's cookie rules go. (Under a two-part suffix like "co.uk" this errs on the careful side.) Null for an IP
 *  address, a bare name, or this machine's own names. */
export function domainOf(host: string): string | null {
  const name = host.replace(/:\d+$/, "").replace(/\.$/, "");
  if (name.startsWith("[") || /^\d+(\.\d+){3}$/.test(name) || name === "localhost" || name.endsWith(".localhost")) return null;
  const labels = name.split(".");
  return labels.length >= 2 ? labels.slice(-2).join(".") : null;
}
/** What stands between one of this OS's own names (an OS name, a share address) and a site-preview pattern, whatever
 *  port either is on (a browser's cookies know no ports): "fits" when the pattern would take the name in, "neighbour"
 *  when they share a registered domain and the owner hasn't accepted that. One rule for the start and for a share
 *  address added later in Settings. */
export function siteAddressClash(address: SiteAddress, host: string, sameDomainOk: boolean): "fits" | "neighbour" | null {
  const name = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (siteLabelOf({ ...address, port: "" }, name) !== null) return "fits";
  const mine = domainOf(name), theirs = domainOf(address.after.replace(/^[^.]*\./, ""));
  return address.secure && !sameDomainOk && mine && theirs && mine === theirs ? "neighbour" : null;
}
function siteAddresses(value: unknown, allowed: unknown[], shares: string[], sameDomainOk: boolean): SiteAddress[] {
  if (value === undefined || value === null) return [];
  const fail = (why: string): never => { throw new Error(`bwos: projects.siteAddresses ${why}`); };
  if (typeof value !== "object" || Array.isArray(value)) fail('must be like { "os.example.com": "*.previews-example.com" }');
  const out: SiteAddress[] = [];
  // every name this OS itself answers at: none may fit a pattern, and (unless the owner says so) none may be a
  // neighbour of one
  const own = [...allowed.map((h) => (typeof h === "string" ? h.toLowerCase().replace(/\.$/, "") : "")), ...shares.map((u) => URL.parse(u)?.host ?? "")].filter(Boolean);
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    // the page's name as a browser sends it: lower case, no trailing dot, no port when it's the usual one
    const from = key.trim().toLowerCase().replace(/\.(?=:\d+$|$)/, "").replace(/:0*(\d+)$/, ":$1").replace(/:(?:80|443)$/, "");
    if (!/^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/.test(from)) fail(`has a key that isn't a host name ("${key.slice(0, 80)}")`);
    if (out.some((a) => a.from === from)) fail(`names "${from}" twice`);
    if (typeof raw !== "string") fail(`"${from}" must name a pattern like "*.previews-example.com"`);
    const m = sitePattern().exec((raw as string).trim().toLowerCase());
    if (!m) fail(`"${from}" must name a pattern like "*.previews-example.com": a host name with one * in its first part, and nothing after the name but a port`);
    const [, before, starAfter, domain, port] = m!;
    if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) fail(`"${from}" has a port that isn't one`);
    const secure = !/\.localhost$/.test(domain) && domain !== ".localhost";
    // (the usual port is never written: a browser leaves it out of the name it asks for)
    const usual = secure ? 443 : 80;
    const shown = port !== undefined && Number(port) !== usual ? `:${Number(port)}` : "";
    const address = { from, pattern: `${before}*${starAfter}${domain}${shown}`, before, after: starAfter + domain, port: shown, secure };
    for (const host of own) {
      const clash = siteAddressClash(address, host, sameDomainOk);
      if (clash === "fits") fail(`"${from}": the pattern ${address.pattern} would take in ${host}, one of this OS's own names. Give site previews a name of their own.`);
      // a neighbour of the OS (the same registered domain) can plant cookies the OS's own pages are then sent: only
      // with the owner's say-so (projects.siteAddressesSameDomain), and never by accident
      if (clash === "neighbour")
        fail(`"${from}": the pattern ${address.pattern} is under the same domain as ${host}, one of this OS's own names. Use a separate domain for site previews, or set projects.siteAddressesSameDomain to true to accept a neighbouring name (docs/SITE-PREVIEWS.md says what that means).`);
    }
    // two patterns that one name could fit would send a site to the wrong one, so under one parent name (what follows
    // the first part) there is one way to write a site's name; the very same pattern for two page names is fine
    const parent = (a: { after: string; port: string }) => a.after.replace(/^[^.]*/, "") + a.port;
    for (const other of out) {
      if (other.pattern !== address.pattern && parent(other) === parent(address)) fail(`has two patterns one name could fit: ${other.pattern} and ${address.pattern}`);
    }
    if (out.length >= 16) fail("lists more than 16 addresses");
    out.push(address);
  }
  return out;
}

// Publish Preview's host: where to read its address and token. Paths are expanded; addresses are http(s) origins only.
// The files themselves are read (and must be mode 600) each time a preview is published, never here.
function previewHost(value: unknown) {
  if (value === undefined || value === null) return null;
  const fail = (why: string) => { throw new Error(`bwos: projects.preview ${why}`); };
  if (typeof value !== "object" || Array.isArray(value)) fail("must be { envFile, ownerUrl, publicUrl, tokenFile }");
  const v = value as Record<string, unknown>;
  for (const key of Object.keys(v)) if (!["envFile", "ownerUrl", "publicUrl", "tokenFile"].includes(key)) fail(`has an unknown key "${key}"`);
  const str = (key: string) => {
    const x = v[key];
    if (x === undefined || x === null || x === "") return "";
    if (typeof x !== "string") fail(`${key} must be text`);
    return (x as string).trim();
  };
  const addr = (key: string) => {
    const x = str(key);
    if (!x) return "";
    const url = URL.parse(x);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/")
      fail(`${key} must be an address like http://192.168.50.211:8094, with nothing after the name`);
    return url!.origin;
  };
  const out = { envFile: str("envFile") ? expand(str("envFile")) : "", ownerUrl: addr("ownerUrl"), publicUrl: addr("publicUrl"),
    tokenFile: str("tokenFile") ? expand(str("tokenFile")) : "" };
  if (!out.envFile && !(out.ownerUrl && out.tokenFile)) fail("needs envFile, or ownerUrl and tokenFile");
  return out;
}

// BWOS_REMIND_* override a host's config (a sandbox points reminders at a fake without editing its config)
function remindConfig(r: NonNullable<NonNullable<RawConfig["jot"]>["remind"]>) {
  const env = process.env;
  const via = env.BWOS_REMIND_VIA ?? r.via ?? "off";
  if (!["off", "hermes", "discord"].includes(via)) throw new Error(`bwos: jot.remind.via must be "off", "hermes" or "discord" (got "${via}")`);
  const id = (v: string | undefined, what: string) => { if (v && !/^\d{5,25}$/.test(v)) throw new Error(`bwos: jot.remind.${what} must be a Discord id (digits)`); return v ?? ""; };
  const bin = env.BWOS_REMIND_HERMES ?? r.hermes ?? "";
  // Discord only: a standalone `hermes send --to bluebubbles` stands up its own adapter on the port the live gateway's
  // iMessage webhook holds (and unregisters that webhook when it closes), so it could cut Mira off from iMessage.
  const to = env.BWOS_REMIND_TO ?? r.to ?? "discord";
  if (!/^discord(:#?[^\s:]+(:\d+)?)?$/.test(to)) throw new Error(`bwos: jot.remind.to must be "discord" (${STOCK ? "Mira's" : "your agent's"} home channel) or "discord:<channel id>[:<thread id>]"`);
  return {
    via: via as "off" | "hermes" | "discord",
    to, // hermes send target: "discord" is Mira's home channel, or "discord:<channel>[:<thread>]"
    hermes: bin.includes("/") ? expand(bin) : bin, // "" → ~/.local/bin/hermes when it exists, else hermes on PATH
    hermesHome: r.hermesHome ? expand(r.hermesHome) : "",
    mention: id(r.mention, "mention"), dm: id(r.dm, "dm"), channel: id(r.channel, "channel"),
    envFile: expand(r.envFile ?? "~/.hermes/.env"),
    api: (env.BWOS_REMIND_DISCORD_API ?? r.api ?? "https://discord.com/api/v10").replace(/\/+$/, ""),
    everyMs: Math.max(1, r.everySeconds ?? 30) * 1000,
    retryMs: Math.max(1, r.retrySeconds ?? 60) * 1000,
    maxAttempts: Math.max(1, Math.min(20, r.maxAttempts ?? 6)),
  };
}

// BWOS_FAMILY_* override a host's config (tests and sandboxes point at a fake calendar helper)
// Studio's Google engine: null (absent) unless the config has a studio.google block ({} takes every default)
function googleConfig(g: NonNullable<RawConfig["studio"]>["google"]) {
  if (!g || typeof g !== "object" || Array.isArray(g)) return null;
  const count = (v: unknown, fallback: number) => (v === undefined || v === null ? fallback : Math.min(Math.max(Math.floor(Number(v)) || 0, 0), 1000));
  const model = g.model ?? "gemini-3.8-flash-low";
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(model)) throw new Error(`bwos: studio.google.model must be an agy model id (got "${model}")`);
  const bin = g.bin ?? "agy";
  return {
    bin: bin.includes("/") ? expand(bin) : bin,
    model,
    brain: expand(g.brain ?? "~/.gemini/antigravity-cli/brain"),
    minutes: Math.min(Math.max(Number(g.minutes) || 5, 1), 30),
    agentDaily: count(g.agentDaily, 10),
    crewDaily: count(g.crewDaily, 30),
  };
}

// The crew's Studio → Voice takes: a day's characters per agent and for the whole crew (whole numbers, 0 = none, at most
// 1,000,000)
function voiceAgentsConfig(v: NonNullable<RawConfig["studio"]>["voiceAgents"]) {
  const o = v && typeof v === "object" && !Array.isArray(v) ? v : {};
  const chars = (x: unknown, fallback: number) => (x === undefined || x === null ? fallback : Math.min(Math.max(Math.floor(Number(x)) || 0, 0), 1_000_000));
  return { agentDaily: chars(o.agentDaily, 30_000), crewDaily: chars(o.crewDaily, 100_000) };
}

/** The notes relay's key: 24+ characters, and never the same as an agent key or a family sync key (a key that opens
 *  an agent's door or the copies' must not also open the relay's). */
function relayKey(syncKey: string, familyKeys: Map<string, string>) {
  const k = (secret("BWOS_NOTES_RELAY_KEY") ?? "").trim();
  if (!k) return "";
  const agents = (secret("BWOS_AGENT_KEYS") ?? "").split(",").map((p) => p.trim().split(":")[1] ?? "");
  if (k.length < 24 || agents.includes(k) || k === syncKey || [...familyKeys.values()].includes(k)) {
    console.error("bwos: BWOS_NOTES_RELAY_KEY must be 24+ characters of its own (not an agent's or a family copy's key), so the notes relay is off");
    return "";
  }
  return k;
}

function familyConfig(f: NonNullable<RawConfig["family"]>) {
  const env = process.env;
  const cal = (v: string | undefined, what: string) => {
    const s = (v ?? "").trim();
    if (s && !/^[^\s/]{3,200}$/.test(s)) throw new Error(`bwos: family.${what} must be a Google calendar id (got "${s}")`);
    return s;
  };
  const py = env.BWOS_FAMILY_PYTHON ?? f.python ?? "";
  const calendar = cal(env.BWOS_FAMILY_CALENDAR ?? f.calendar, "calendar");
  // a copy of the owner's month (Kira OS) has no calendar of its own, and keeps no copies of its own elsewhere
  const replica = f.replica === true;
  if (replica && (calendar || f.remotes)) throw new Error("bwos: family.replica is a copy of another OS's Family: leave family.calendar and family.remotes out");
  const syncKey = (secret("BWOS_FAMILY_SYNC_KEY") ?? "").trim();
  if (replica && syncKey.length < 24) console.error("bwos: family.replica is on but BWOS_FAMILY_SYNC_KEY (24+ characters) isn't in the env, so the owner's OS can't keep it in step");
  // a family member's copy elsewhere: name → its address (http or https, no path), and the key to reach it (env, never here)
  const keys = new Map((secret("BWOS_FAMILY_KEYS") ?? "").split(",").map((p) => p.trim().split(":")).filter((p) => p.length === 2 && NAME.test(p[0]) && p[1].length >= 24) as [string, string][]);
  const remotes = Object.entries(f.remotes && typeof f.remotes === "object" ? f.remotes : {})
    .filter(([name, url]) => NAME.test(name) && typeof url === "string" && /^https?:\/\/[^\s/?#]+$/.test(url))
    .map(([name, url]) => ({ name, url, key: keys.get(name) ?? "" }));
  for (const r of remotes) if (!r.key) console.error(`bwos: family.remotes.${r.name} has no key in BWOS_FAMILY_KEYS, so it isn't kept in step`);
  return {
    calendar, work: cal(f.work, "work"),
    remotes: remotes.filter((r) => r.key), replica, syncKey: replica && syncKey.length >= 24 ? syncKey : "",
    token: expand(env.BWOS_FAMILY_TOKEN ?? f.token ?? join(HERMES_HOME, "google_token.json")),
    python: py ? (py.includes("/") ? expand(py) : py) : join(HERMES_HOME, "hermes-agent", "venv", "bin", "python"),
    helper: env.BWOS_FAMILY_HELPER ? expand(env.BWOS_FAMILY_HELPER) : join(ROOT, "server", "family-gcal.py"),
    agent: /^[a-z0-9_-]{1,40}$/.test(f.agent ?? "") ? f.agent! : "",
    // the one agent here that may leave notes (on a copy too: its own, Alix; the copy's notes also need the owner's OS
    // to have them on, which its month says)
    noteAgent: /^[a-z0-9_-]{1,40}$/.test(f.noteAgent ?? "") ? f.noteAgent! : "",
    // the notes relay's own key (env BWOS_NOTES_RELAY_KEY): a script with no agent in it, never an agent key
    relayKey: relayKey(syncKey, keys),
    bufferMinutes: Math.max(0, Math.min(240, Math.round(f.bufferMinutes ?? 60))),
    notes: String(f.notes ?? "").replace(/\s+/g, " ").trim().slice(0, 600),
    signin: { finance: signinFinance(f.signin?.finance) },
    kitchen: f.kitchen === true && !!calendar,
    listAsks: f.listAsks === true && f.kitchen === true && !!calendar,
  };
}
/** family.signin.finance: what of Finance a family sign-in sees. Anything but the known words stops the start, so a typo
 *  never opens more than was meant. */
function signinFinance(v: unknown): "off" | "view" {
  if (v === undefined || v === null || v === "off") return "off";
  if (v === "view") return "view";
  throw new Error(`bwos: family.signin.finance must be "off" or "view" (got ${JSON.stringify(v)})`);
}

// Self-service OS updates (server/updates.ts, Settings → Updates). Validates ref/remote/unit names strictly so
// nothing can pass an option flag to git or systemd.
function updatesConfig(u: NonNullable<RawConfig["updates"]>) {
  const env = process.env;
  const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/;
  const REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
  const UNIT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  const rawBranch = (env.BWOS_UPDATES_BRANCH ?? u.branch ?? "main").trim();
  const branch = REF.test(rawBranch) && !rawBranch.includes("..") ? rawBranch : "main";
  const rawRemote = (env.BWOS_UPDATES_REMOTE ?? u.remote ?? "origin").trim();
  const remote = REMOTE.test(rawRemote) ? rawRemote : "origin";
  const rawUnit = (env.BWOS_UPDATES_UNIT ?? u.unit ?? "").trim();
  const unit = rawUnit && UNIT_RE.test(rawUnit) ? rawUnit : "";
  const dirRaw = (env.BWOS_UPDATES_DIR ?? u.dir ?? "").trim();
  const scriptRaw = (env.BWOS_UPDATES_SCRIPT ?? u.script ?? "").trim();
  return {
    enabled: u.enabled !== false,
    managed: u.managed === true,
    dir: dirRaw ? expand(dirRaw) : "",
    script: scriptRaw ? expand(scriptRaw) : "",
    branch,
    remote,
    unit,
  };
}

// The Edge VPS (server/vps-traffic.ts): only what the `vps` block names (the owner's: his Hetzner VPS, read as `mira` with
// this host's key, in his config). env BWOS_VPS_SSH overrides the login (tests), "off" turns it off. A login that isn't a
// plain user@host or ssh alias is refused, so nothing can pass ssh an option. (Read while `config` is built, so
// everything it uses is inside it.)
function vpsConfig(v: RawConfig["vps"]) {
  const SSH_TARGET = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}(@[A-Za-z0-9][A-Za-z0-9.:-]{0,253})?$/;
  const env = process.env.BWOS_VPS_SSH?.trim();
  if (v === false || env === "off" || (!v && !env)) return null;
  const b = v || {};
  const ssh = env || (typeof b.ssh === "string" ? b.ssh.trim() : "");
  if (!SSH_TARGET.test(ssh)) {
    if (ssh) console.warn(`bwos: vps.ssh "${ssh}" isn't a plain user@host; the VPS traffic panel is off`);
    return null;
  }
  const gb = Number(b.includedGB);
  return {
    ssh,
    iface: typeof b.iface === "string" && /^[a-z][a-z0-9]{0,14}$/.test(b.iface) ? b.iface : "eth0",
    includedGB: Number.isFinite(gb) && gb > 0 && gb <= 1_000_000 ? gb : 1000, // Hetzner's US plans: 1 TB out (2025)
    name: typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 40) : "Edge VPS",
  };
}

// BWOS_APPROVALS_* override a host's config (tests and sandboxes point at a fake store, plugin and Python)
function approvalsConfig(a: NonNullable<RawConfig["approvals"]>) {
  const env = process.env;
  const profile = env.BWOS_APPROVALS_PROFILE ?? a.profile ?? "default";
  if (!/^[a-z0-9_-]{1,40}$/.test(profile)) throw new Error(`bwos: approvals.profile must be a Hermes profile id (got "${profile}")`);
  const path = (v: string | undefined) => (v ? expand(v) : "");
  const py = env.BWOS_APPROVALS_PYTHON ?? a.python ?? "";
  return { profile, store: path(env.BWOS_APPROVALS_STORE ?? a.store), plugin: path(env.BWOS_APPROVALS_PLUGIN ?? a.plugin), python: py.includes("/") ? expand(py) : py };
}

/** A Hermes profile's display name; one that isn't listed goes by its id ("default", unlisted, is Mira on the owner's own OS
 *  and "Agent" anywhere else). */
export const profileName = (id: string) => config.hermes.profiles.find((p) => p.id === id)?.name ?? (id === "default" ? (STOCK ? "Mira" : "Agent") : id.charAt(0).toUpperCase() + id.slice(1));
// the systemd user unit this server runs as (what Crew → Schedules says to read for the OS's own loops)
export const UNIT = process.env.BWOS_UNIT || "bruce-works-os";

// Hermes API key for a profile, from the environment (HERMES_KEY_DEFAULT, HERMES_KEY_APOLLO, …)
export const hermesKey = (profile: string) => secret(`HERMES_KEY_${profile.toUpperCase()}`) ?? "";

export const LOOPBACK = ["127.0.0.1", "localhost", "::1"].includes(config.host);
// a web address for sharing (projects.shareBaseUrl, projects.shareAddresses) puts the OS on a public name too, so it counts
// (so does a site-preview address that isn't this machine's own .localhost: testers reach it from outside)
export const EXPOSED = !LOOPBACK || config.allowedHosts.length > 0 || !!config.projects.shareBaseUrl || config.projects.shareAddresses.length > 0
  || config.projects.siteAddresses.some((a) => a.secure);
// beyond this machine, someone has to sign in: the owner's BWOS_TOKEN, or a team space's people (BWOS_USERS, people.ts)
if (EXPOSED && !config.auth.token && config.users.size === 0) {
  throw new Error("bwos: this config exposes the app beyond this machine (host/allowedHosts/a web address for sharing) — set BWOS_TOKEN (or a team space's BWOS_USERS) first. The terminal is a real shell.");
}

export type Workspace = (typeof config.workspaces)[number];
