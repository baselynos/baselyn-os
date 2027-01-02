// Demo mode's answer to every /os/* request (lib/demo-sandbox.ts routes the browser's fetch here while it's on).
// GET: sample data from the lib/demo*.ts fixtures, sample art for file routes, and "Hidden in demo mode" for anything
// without a sample — so a new view shows nothing real until it's given one. Anything else (POST/PUT/PATCH/DELETE) is
// refused with "Demo mode — nothing was saved or sent", except the tab-presence ping, which carries nothing private.
// Pure: no DOM, no React, so test/demo-guard.test.ts can call every route and scan the answers.
import { DEMO_BLOCKED, DEMO_HIDDEN } from "./demo-mode.ts";
import { artSvg } from "./demo-art.ts";
import { NOT_FOUND, or404, svg } from "./demo-helpers.ts";
import { demoAgents, demoApprovals, demoNotices, demoSchedules, demoServices, demoUsage, demoSpendSummary } from "./demo.ts";
import {
  demoActivity, demoBoard, demoBoardList, demoContentAssets, demoContentMeta, demoDeck, demoDecks, demoDigest, demoIdeas, demoIgDetail, demoIgGrid, demoIgMeta,
  demoMediaEntries, demoProjectDetail, demoTakes, demoTalkStatus, demoX,
} from "./demo-content.ts";
import { demoItems } from "../artifacts/demo.ts";
import { demoRecap } from "./demo-recap.ts";
import { demoReview, demoSkillsList, demoSkillsOne } from "./demo-review.ts";
import { demoChatList, DEMO_PROFILES, demoCatalog, demoChatMarkdown, demoConnectors, demoConversation, demoMessages, demoRoom, demoRooms, demoRuntime, demoSearch, demoSearchStatus, demoSessions, demoSkills } from "./demo-crew.ts";
import {
  demoLibraryList, demoLibraryTree, demoMotion, demoSpotifyDevices, demoSpotifyNow, demoSpotifyPlaylists, demoSpotifySearch, demoSpotifyStatus, demoStudio, demoSongs, demoToolsStatus, demoTts, demoVideo, demoVideoPrice,
} from "./demo-library.ts";
import { DEMO_PROJECT_CHATS, DEMO_PROJECTS, demoProjectsOverview } from "./demo-projects.ts";
import { DEMO_ASSIGNMENT_IDS, demoAssignment, demoSchool, demoSchoolSettings } from "./demo-school.ts";
import { demoFeatures, getFeatures, has, STOCK } from "./instance.ts";
import { plainJson } from "./demo-plain.ts";
import { FEATURE_OFF, featureOff } from "./instance-defs.ts";
import { demoOfficeFolders, demoOfficeRecent } from "./demo-office.ts";
import { DEMO_MUSIC_LIST, demoMusic } from "./demo-music.ts";
import { DEMO_PAGE_IDS, demoPage, demoPageDatabases, demoPageRecent, demoPageSearch, demoPageTree } from "./demo-pages.ts";
import { AI_ACCESS_PRESETS, AI_SCOPES, type MemoryNote } from "./ai-scopes.ts";
import { demoFamily } from "./demo-family.ts";
import { demoKitchen } from "./demo-kitchen.ts";
import { DEMO_CHANNEL_IDS, demoCatchUp, demoChannelFeed, demoChannels, demoUpdates } from "./demo-channels.ts";
import { DEMO_PEOPLE_IDS, demoCheckWords, demoMessagesOverview, demoMessagesThread } from "./demo-messages.ts";
import { demoHelpLessons } from "./demo-help.ts";
import { demoSuggestion } from "./chat-complete.ts";
import { demoRealtimeVoiceStatus } from "./realtime-voice.ts";
import type { AddonClient } from "./addon.ts";
import { ADDON_CLIENTS } from "../../addons/client.ts";

export type DemoAnswer = { status: number; json?: unknown; body?: string; type?: string; pass?: true | "devices" };
type Handler = (m: string[], q: URLSearchParams) => unknown;

const cached = <T,>(value: T) => ({ value, error: null, at: Date.now() });
export const demoConfig = () => ({
  financeOS: "", missionControl: "", terminals: true, platform: "linux", saveTo: "Inbox/Studio", speech: true,
  workspaces: [{ index: 0, name: "Demo workspace", path: "/demo/workspace", exists: true, writable: false }],
  links: [{ label: "Channel (demo)", url: "https://youtube.example/@operation-you" }, { label: "Website (demo)", url: "https://www.example.com" }],
});
const DEMO_EFFORTS = [{ id: "low", name: "Low", note: "quickest answers" }, { id: "medium", name: "Medium", note: "balanced" }, { id: "high", name: "High", note: "thinks harder" }, { id: "xhigh", name: "Extra high", note: "longer and more careful" }];
const THINKERS = [
  { id: "codex", name: "Codex", note: "ChatGPT plan · sees only what's sent", models: [{ id: "gpt-demo", name: "GPT (demo)", note: "the default", efforts: DEMO_EFFORTS, defaultEffort: "medium" }, { id: "gpt-demo-mini", name: "GPT mini (demo)", note: "quick", efforts: DEMO_EFFORTS.slice(0, 3), defaultEffort: "low" }], defaultModel: "gpt-demo" },
  { id: "claude", name: "Claude", note: "Claude Code · sees only what's sent", models: [{ id: "claude-opus-5-5", name: "Opus 5.5", note: "deep work, careful writing", aliases: ["opus"], efforts: DEMO_EFFORTS }, { id: "claude-sonnet-5", name: "Sonnet 5", note: "fast and strong", aliases: ["sonnet"], efforts: DEMO_EFFORTS }, { id: "claude-haiku-4-5", name: "Haiku 4.5", note: "quickest, lightest", aliases: ["haiku"] }] },
  ...DEMO_PROFILES.map((p) => ({ id: p.id, name: p.name, note: "Hermes agent · uses its own memory" })),
];
const num = (q: URLSearchParams, k: string, d: number) => { const n = Number(q.get(k)); return Number.isFinite(n) && q.has(k) ? n : d; };

const GET: [RegExp, Handler][] = [];
const on = (pattern: string, h: Handler) => GET.push([new RegExp("^" + pattern.replace(/:[a-z]+/g, "([^/]+)") + "$"), h]);

// shell, Command, Crew roster
on("/os/api/config", () => demoConfig());
on("/os/api/fleet", () => cached(demoAgents));
on("/os/api/spend", () => demoSpendSummary);
on("/os/api/pty", () => []);
on("/os/api/thinkers", () => THINKERS);
on("/os/api/features", () => demoFeatures()); // the switches as they are; Settings → Features flips them on screen only
// Settings → Sign-ins → Connect a computer: one made-up computer (making a command and Remove are off in demo mode)
on("/os/api/connect", () => ({ computers: [{ id: "demo01", agent: "claude", label: "Sample MacBook", createdAt: new Date(Date.now() - 6 * 86_400_000).toISOString(), lastUsedAt: new Date(Date.now() - 40 * 60_000).toISOString() }], agent: "claude", connector: "sample-os", max: 20, there: true,
  workers: [{ id: "demow1", label: "Sample MacBook", by: "computer", ready: true, why: null, online: true, busy: false, lastSeen: new Date(Date.now() - 20_000).toISOString(),
    caps: { cpu: "Sample M-series", cores: 12, memGB: 32, gpus: [{ name: "Sample M-series GPU", cores: 16 }] }, kit: { state: "ready", progress: null, bytes: 600_000_000 } }] }));
// Settings → Sign-ins: a made-up, all-good list (Sign in and Test are off in demo mode)
on("/os/api/signins", () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const row = (id: string, name: string, powers: string, account: string, since: string | null, sinceLabel: string | null, test: boolean) =>
    ({ id, name, powers, state: "ok", detail: "Signed in.", account, since, sinceLabel, lastOkAt: ago(0.02), lastError: null, fix: null, test });
  return { checkedAt: new Date().toISOString(), items: [
    row("claude", "Claude Code", "Claude in Motion, slides, X drafts, ideas, boards and YouTube tags", "demo@example.com · Claude Max", null, null, true),
    row("codex", "Codex", "Studio images and prompt help, Talk it out, and anything set to Codex", "ChatGPT plan", ago(3), "last renewed", true),
    ...(has("googleImages") ? [row("agy", "Google (Antigravity)", "Studio images with Google", "agy 1.4.2", null, null, true)] : []),
    ...(has("video") ? [row("xai-oauth", "xAI (Grok)", "Studio → Video (Grok Imagine)", "", ago(0.4), "last renewed", true)] : []),
    row("xai", "xAI voice key", "Studio → Voice (text to speech)", 'key "demo"', null, null, true),
    row("hermes", "Hermes agents", "Crew chats, rooms, approvals and agent replies", DEMO_PROFILES.map((x) => x.name).join(", "), null, null, false),
  ] };
});
on("/os/api/approvals", () => demoApprovals());
on("/os/api/app-line/devices", () => ({ mode: "line", connected: true, devices: [{ id: "sample-phone", name: "Site walk phone", platform: "ios", added: "2026-11-18T17:00:00Z", seen: "2026-11-18T18:00:00Z", here: false }],
  waiting: [{ id: "sample-waiting-phone", name: "Site walk phone", platform: "android", added: "2026-11-18T18:02:00Z", expires: "2026-11-18T18:04:00Z", check: "482617" }] }));
on("/os/api/notify", () => ({ items: demoNotices, unread: demoNotices.filter((n) => !n.readAt).length }));
on("/os/api/services", () => demoServices);
on("/os/api/usage", () => demoUsage);
on("/os/api/recap", () => demoRecap());
on("/os/api/usage/refresh", () => demoUsage.run);
on("/os/api/schedules", () => demoSchedules());
on("/os/api/schedules/:src/:id/runs", () => ({ runs: [], total: 0, note: "Demo mode: no run files." }));
// Crew chats, search, rooms
on("/os/api/comms/profiles", () => ({ enabled: true, profiles: DEMO_PROFILES }));
on("/os/api/comms/all", () => demoChatList());
on("/os/api/comms/:p/sessions", ([p]) => demoSessions(p));
on("/os/api/comms/:p/sessions/:id/messages", ([p, id]) => demoMessages(p, decodeURIComponent(id)) ?? []);
on("/os/api/comms/:p/sessions/:id/markdown", ([p, id]) => or404(demoChatMarkdown(p, decodeURIComponent(id))));
on("/os/api/comms/:p/sessions/:id/runtime", ([, id]) => demoRuntime(decodeURIComponent(id)));
on("/os/api/comms/:p/skills", ([p]) => demoSkills(p));
on("/os/api/review", () => demoReview());
on("/os/api/skills", () => demoSkillsList());
on("/os/api/skills/:p", ([p]) => or404(demoSkillsOne(decodeURIComponent(p))));
on("/os/api/comms/:p/models", () => demoCatalog());
on("/os/api/crew/search", (_m, q) => demoSearch(q.get("q") ?? "", q.get("scope") ?? "", num(q, "offset", 0), num(q, "limit", 30)));
on("/os/api/crew/search/status", () => demoSearchStatus());
on("/os/api/crew/search/convo", (_m, q) => or404(demoConversation(q.get("key") ?? "", q.get("q") ?? "")));
on("/os/api/rooms", () => demoRooms());
on("/os/api/rooms/:id", ([id]) => or404(demoRoom(id)));
on("/os/api/connectors", () => demoConnectors());
on("/os/api/voice/realtime/config", () => demoRealtimeVoiceStatus());
on("/os/api/voice/names", () => ({ names: ["Northwind Coffee", "Marisol", "Harborline"] }));
const DEMO_MEMORY: MemoryNote[] = [
  {
    id: "demo-mem-1",
    title: "Northwind Coffee launch checklist",
    ai: "claude",
    model: "Opus 5.5",
    effort: "high",
    kind: "decision",
    project: "Northwind Coffee",
    tags: ["launch", "website"],
    pinned: true,
    archived: false,
    date: "2026-12-10",
    updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    relPath: "Facts/northwind-coffee-launch-checklist.md",
    excerpt: "Menu photography and pickup hours confirmed for Friday launch.",
    body: "Menu photography and pickup hours confirmed for Friday launch.\n\n- Keep the espresso menu above the fold.\n- Use plain English on the catering form.",
  },
  {
    id: "demo-mem-2",
    title: "Monthly cash cushion rule",
    ai: "chatgpt",
    model: "Athena",
    effort: null,
    kind: "fact",
    project: null,
    tags: ["finance"],
    pinned: false,
    archived: false,
    date: "2026-12-09",
    updatedAt: new Date(Date.now() - 18 * 3_600_000).toISOString(),
    relPath: "Facts/monthly-cash-cushion-rule.md",
    excerpt: "Keep two months of operating bills in the business checking account.",
    body: "Keep two months of operating bills in the business checking account before moving extra cash to savings.",
  },
  {
    id: "demo-mem-3",
    title: "Packaging print spec handoff",
    ai: "grok",
    model: "Grok",
    effort: null,
    kind: "handoff",
    project: "Northwind Coffee",
    tags: ["print"],
    pinned: false,
    archived: false,
    date: "2026-12-08",
    updatedAt: new Date(Date.now() - 36 * 3_600_000).toISOString(),
    relPath: "By-AI/grok/2026-12-08-packaging-print-spec-handoff.md",
    excerpt: "Confirmed 300 DPI CMYK export with 0.125 in bleed for the bag labels.",
    body: "Confirmed 300 DPI CMYK export with 0.125 in bleed for the bag labels.",
  },
];
on("/os/api/memory", (_m, q) => {
  const ai = (q.get("ai") ?? "").toLowerCase();
  const kind = (q.get("kind") ?? "").toLowerCase();
  const needle = (q.get("q") ?? "").trim().toLowerCase();
  const list = DEMO_MEMORY.filter((n) =>
    (!ai || ai === "all" || n.ai === ai)
    && (!kind || kind === "all" || n.kind === kind)
    && (!needle || `${n.title} ${n.body} ${n.tags.join(" ")}`.toLowerCase().includes(needle)),
  );
  const ais = [...new Set(DEMO_MEMORY.map((n) => n.ai))].map((a) => ({
    ai: a,
    count: DEMO_MEMORY.filter((n) => n.ai === a).length,
    latestAt: DEMO_MEMORY.find((n) => n.ai === a)!.updatedAt,
  }));
  return { notes: list.map(({ body: _b, ...s }) => s), total: list.length, ais, root: "/sample/memory" };
});
on("/os/api/memory/:id", ([id]) => or404(DEMO_MEMORY.find((n) => n.id === decodeURIComponent(id))));
on("/os/api/ai-access", () => ({
  connections: [
    {
      id: "demo-ai-1", name: "Finance Assistant", agent: "finance-assistant", scopes: ["finance"], mode: "read", enabled: true, hasKey: true, oauthClients: 1,
      createdAt: new Date(Date.now() - 5 * 86_400_000).toISOString(), updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), lastUsedAt: new Date(Date.now() - 25 * 60_000).toISOString(),
    },
    {
      id: "demo-ai-2", name: "Grok Work", agent: "grok-work", scopes: ["projects", "memory"], mode: "write", enabled: true, hasKey: true, oauthClients: 0,
      createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), updatedAt: new Date(Date.now() - 86_400_000).toISOString(), lastUsedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    },
  ],
  scopes: AI_SCOPES,
  presets: AI_ACCESS_PRESETS,
  mcpUrl: "https://mcp.sample.example/mcp",
  publicMcpUrl: "https://mcp.sample.example/mcp",
  authOn: true,
  max: 40,
}));
on("/os/api/ai-access/guide", () => ({
  markdown: "# Remote MCP Bridge (Demo)\n\nExpose only `/mcp` and `/os/oauth/*` on a dedicated HTTPS hostname kept out of `allowedHosts`.",
}));
// Settings → Web addresses for sharing: two made-up names, one working and one waiting for its DNS
on("/os/api/share-addresses", () => ({
  addresses: [
    { origin: "https://projects.sample.example", host: "projects.sample.example", label: "Sample Works", setup: true, default: true, onlySharing: true,
      status: { state: "working", at: new Date(Date.now() - 3 * 3_600_000).toISOString(), why: null } },
    { origin: "https://share.second.example", host: "share.second.example", label: "Second Company", setup: false, default: false, onlySharing: true,
      status: { state: "unreachable", at: new Date(Date.now() - 20 * 60_000).toISOString(), why: "That name doesn’t point anywhere yet. Make the DNS record, wait a few minutes, then check again." } },
  ],
  edge: { name: "the sample edge", target: "203.0.113.10", record: "A" }, max: 8,
}));
// Crew → Channels: made-up sections, channels and posts (lib/demo-channels.ts); posting, filing and Mark read are refused
on("/os/api/channels", () => demoChannels());
on("/os/api/channels/unread", () => demoCatchUp());
on("/os/api/channels/updates", (_m, q) => demoUpdates(q.get("channel")));
on("/os/api/channels/:id", ([id]) => or404(demoChannelFeed(decodeURIComponent(id))));
// Messages: two made-up people, Robin and Sam (lib/demo-messages.ts); sending, opening a locked note and every other change are refused
on("/os/api/messages", () => demoMessagesOverview());
on("/os/api/messages/people/:id", ([id]) => or404(demoMessagesThread(decodeURIComponent(id))));
on("/os/api/messages/people/:id/check", ([id]) => or404(demoCheckWords(decodeURIComponent(id))));
// Content
on("/os/api/content", () => demoContentMeta());
on("/os/api/content/x", () => demoX());
on("/os/api/content/archived", () => []);
on("/os/api/content/activity", (_m, q) => demoActivity().slice(0, num(q, "limit", 80)));
on("/os/api/content/assets", (_m, q) => demoContentAssets(q.get("q") ?? "", q.get("kind") ?? "all", q.get("project") ?? ""));
on("/os/api/content/ideas", (_m, q) => (q.get("archived") === "1" ? [] : demoIdeas()));
on("/os/api/content/digest", (_m, q) => demoDigest(num(q, "limit", 14)));
on("/os/api/content/talk/status", () => demoTalkStatus());
on("/os/api/content/decks/:id", ([id]) => or404(demoDeck(id)));
on("/os/api/content/:id", ([id]) => or404(demoProjectDetail(id)));
on("/os/api/content/:id/takes", ([id]) => demoTakes(id));
on("/os/api/content/:id/decks", ([id]) => demoDecks(id));
on("/os/api/content/:id/files", ([id]) => demoMediaEntries(id));
on("/os/api/content/:id/script/revisions", () => []);
on("/os/api/ig", (_m, q) => (q.get("archived") === "1" ? { ...demoIgMeta(), posts: [] } : demoIgMeta()));
on("/os/api/ig/grid", () => demoIgGrid());
on("/os/api/ig/:id", ([id]) => or404(demoIgDetail(id)));
on("/os/api/boards", () => demoBoardList());
on("/os/api/boards/:id", ([id]) => or404(demoBoard(decodeURIComponent(id))));
// Projects (their Library areas, Docs, Web and Files stay empty: "Sample project: nothing stored")
on("/os/api/projects", () => demoProjectsOverview());
on("/os/api/project-chats", () => DEMO_PROJECT_CHATS);
on("/os/api/projects/:id", ([id]) => { const p = DEMO_PROJECTS.find((x) => x.id === id); return p ? { project: p, chats: DEMO_PROJECT_CHATS.filter((c) => c.project === id) } : NOT_FOUND; });
on("/os/api/projects/:id/chats", ([id]) => DEMO_PROJECT_CHATS.filter((c) => c.project === id));
// the Share window's GitHub check (server/project-repo.ts access): a made-up "ready", never this machine's own sign-in
on("/os/api/projects/:id/repo-access", ([id]) => (DEMO_PROJECTS.some((x) => x.id === id) ? {
  gh: "ready", message: "This OS can send GitHub invites for you.", why: null, repoId: 1001,
  offer: {
    viewer: { access: "read", line: "GitHub sends them an invite to demo-org/sample-site with read access: they can see and copy the code, not change it." },
    collaborator: { access: "write", line: "GitHub sends them an invite to demo-org/sample-site with write access: they can change the code." },
  },
} : NOT_FOUND));
on("/os/api/projects/:id/area/:area", ([id, area]) => (DEMO_PROJECTS.some((x) => x.id === id) ? { dir: area.charAt(0).toUpperCase() + area.slice(1), exists: true, files: [] } : NOT_FOUND));
// Library, Studio, Spotify
on("/os/api/artifacts", () => ({ items: demoItems(DEMO_PROFILES) }));
on("/os/api/library/tree", () => ({ ...demoLibraryTree(), projects: [], projectsOffline: [] }));
// Studio's side panel Recent: the sample Studio files, as server/studio.ts recent() picks them
on("/os/api/studio/recent", (_m, q) => demoLibraryList(q.get("folder") ?? "", true, "all", false, 1500)
  .filter((a) => (a.meta?.agent === "studio" || a.meta?.preset === "song" || a.path.startsWith("Inbox/Studio/")) && !(a.type === "image" && a.meta?.engine)).slice(0, num(q, "limit", 9)));
on("/os/api/library/list", (_m, q) => demoLibraryList(q.get("folder") ?? "", q.get("recursive") === "1", q.get("type") ?? "all", q.get("generated") === "1", num(q, "limit", 1500)));
on("/os/api/studio", () => demoStudio());
on("/os/api/studio/motion", () => demoMotion());
on("/os/api/studio/motion/:id", ([id]) => or404(demoMotion().jobs.find((j) => j.id === id)));
on("/os/api/studio/tools/status", () => demoToolsStatus());
on("/os/api/tts", () => demoTts());
// voice mode (Settings → Crew and AI → Voice): a sample voice service, an engine of each kind, with numbers like the real
// ones; picking a voice, its samples and reading aloud are refused like every write, so nothing is spoken in a recording
const demoVoice = (id: string, name: string, engine: string, engineLabel: string, accent: string, gender: string, status: string, wake: number | null, first: number, x: number, vram: number, device = "cuda", license = "Apache-2.0") =>
  ({ id, name, engine, engineLabel, accent, gender, grade: "", note: "", license, status, speedOk: engine === "kokoro", sample: true,
    stats: { wake_s: wake, first_s: first, x_realtime: x, vram_mb: vram, device, measured: "2026-11-07 08:00" } });
on("/os/api/speech", () => ({ on: true, ok: true, device: "cuda", error: null, voice: "af_heart", defaultVoice: "af_heart", pick: null, engines: [], featured: [], voices: [
  demoVoice("af_heart", "Heart", "kokoro", "Kokoro 82M", "American", "female", "ready", null, 0.1, 48, 850),
  demoVoice("am_michael", "Michael", "kokoro", "Kokoro 82M", "American", "male", "ready", null, 0.1, 50, 850),
  demoVoice("bf_emma", "Emma", "kokoro", "Kokoro 82M", "British", "female", "ready", null, 0.1, 52, 850),
  demoVoice("ph_harper", "Harper", "phonon", "Phonon 31M", "American", "female", "asleep", 0.6, 0.07, 13, 0, "cpu"),
  demoVoice("ph_edwin", "Edwin", "phonon", "Phonon 31M", "British", "male", "asleep", 0.6, 0.07, 13, 0, "cpu"),
  demoVoice("or4_tara", "Tara", "orpheus-q4", "Orpheus 3B, smaller (Q4)", "American", "female", "asleep", 8, 0.34, 1.4, 3100, "cuda", "Apache-2.0, built on Llama 3.2 (Meta's terms apply)"),
  demoVoice("cbt_own", "Turbo's own voice", "chatterbox-turbo", "Chatterbox Turbo", "American", "female", "asleep", 13, 1.7, 2.6, 2200, "cuda", "MIT"),
] }));
on("/os/api/studio/songs", () => demoSongs());
on("/os/api/studio/songs/:id", ([id]) => or404(demoSongs().jobs.find((j) => j.id === id)));
on("/os/api/studio/video", () => demoVideo());
on("/os/api/studio/video/:id", ([id]) => or404(demoVideo().jobs.find((j) => j.id === id)));
on("/os/api/spotify", () => demoSpotifyStatus());
on("/os/api/spotify/now", () => demoSpotifyNow());
on("/os/api/spotify/devices", () => demoSpotifyDevices());
on("/os/api/spotify/playlists", () => demoSpotifyPlaylists());
on("/os/api/spotify/search", (_m, q) => demoSpotifySearch(q.get("q") ?? ""));
// Office: a made-up recent list; the sample files themselves are built in the browser (src/office/demo.ts), so there's
// no sample for /os/api/office/open or /file, and signatures and the signing certificate stay hidden
on("/os/api/office/recent", () => demoOfficeRecent());
on("/os/api/office/folders", () => demoOfficeFolders());
// School (only while its switch is on): a sample student's classes and assignments
on("/os/api/school", () => demoSchool());
on("/os/api/spaces", () => ({ views: null, known: [], uploadNames: "keep" })); // Settings → Spaces: the starting tabs
on("/os/api/family/month", (_m, q) => demoFamily(q.get("from") ?? "", q.get("to") ?? "")); // a made-up family's month (lib/demo-family.ts)
on("/os/api/family/kitchen", () => demoKitchen()); // Family → Kitchen: a made-up family's dinners, list and budget (lib/demo-kitchen.ts)
on("/os/api/school/settings", () => demoSchoolSettings());
on("/os/api/school/assignments/:id", ([id]) => or404(demoAssignment(decodeURIComponent(id))));
on("/os/api/school/assignments/:id/file", ([id], q) => svg(`school/${id}/${q.get("rel") ?? ""}`));
// Music (only while its switch is on): one made-up list of made-up songs
on("/os/api/music", () => demoMusic());
on("/os/api/music/lists/:id", ([id]) => (id === DEMO_MUSIC_LIST.id ? DEMO_MUSIC_LIST : NOT_FOUND));
// Pages (only while its switch is on): a made-up workspace; edits stay on screen (src/views/pages/data.ts)
on("/os/api/pages", () => demoPageTree());
on("/os/api/pages/trash", () => ({ trash: [] }));
on("/os/api/pages/recent", () => demoPageRecent());
on("/os/api/pages/search", (_m, q) => demoPageSearch(q.get("q") ?? ""));
on("/os/api/pages/databases", (_m, q) => demoPageDatabases((q.get("ids") ?? "").split(",")));
on("/os/api/pages/:id", ([id]) => or404(demoPage(decodeURIComponent(id))));
// Help: made-up how-to videos (posters only; nothing plays in demo mode)
on("/os/api/help/lessons", () => demoHelpLessons());
on("/os/api/help/file", (_m, q) => svg(q.get("path") ?? "help"));
// The Market: a made-up catalog in the server's shape, with a template (setup recipe) and its plan in
// plain words (installing anything is refused, as every write is in demo mode)
const DEMO_PIN = { commit: "50d3aa2000000000000000000000000000000000", sha256: "3".repeat(64) };
const DEMO_TEMPLATE_PLANS = [
  {
    id: "student-focus",
    name: "Student Workspace",
    description: "The Warm Paper look with School and Pages switched on.",
    author: "Bruce Works",
    official: true,
    pieces: [
      { kind: "skin", id: "warm-paper", name: "Warm Paper", author: "Bruce Works", status: "install", touches: "Changes colors, type and the look only. Checked so it can't load anything from outside your OS.", runsCode: false },
      { kind: "layout", id: "standard", name: "Standard layout", author: "Built-in OS", status: "already_on", touches: "Uses one of the OS's own layouts.", runsCode: false },
      { kind: "addon", id: "hello", name: "Hello Starter", author: "Bruce Works", status: "unavailable", touches: "Adds a read-only demo route", runsCode: false, note: "Demo mode is read-only." },
      { kind: "feature", id: "school", name: "School", author: "Built-in OS", status: "enable", touches: "Classes and assignments from Canvas.", runsCode: false },
      { kind: "feature", id: "pages", name: "Pages", author: "Built-in OS", status: "enable", touches: "Notion-style pages and databases.", runsCode: false },
    ],
    installCount: 3,
    unavailableCount: 1,
    runsCode: false,
    canInstall: true,
  },
];
on("/os/api/catalog/templates/:id/plan", ([id]) => {
  const plan = DEMO_TEMPLATE_PLANS.find((p) => p.id === decodeURIComponent(id));
  return plan ? { ok: true, plan, ...DEMO_PIN } : NOT_FOUND;
});
// files: sample art drawn from the path they'd have been (the URL helpers in lib/api.ts already hand out data: URIs;
// these catch a component that builds the URL itself)
const demoPicture = (seed: string) => `data:image/svg+xml,${encodeURIComponent(svg(seed).__svg)}`;
on("/os/api/catalog", () => ({
  source: "baselynos/os-catalog@main",
  fetchedAt: "2026-11-16T20:00:00.000Z",
  offline: false,
  error: null,
  activeSkin: null,
  hostSkin: null,
  canInstallAddons: false,
  whyNoAddons: "Demo mode is read-only.",
  skins: [
    { id: "midnight-slate", name: "Midnight Slate", description: "Deep blue-slate dark theme with crisp cyan signal accents.", author: "Bruce Works", version: "1.0.0", official: true, commit: "50d3aa2000000000000000000000000000000000", sha256: "0".repeat(64), defaultTheme: "dark", swatches: ["#0c1118", "#121a24", "#e6edf5", "#38bdf8"], tags: ["dark", "cool"], installed: false, active: false, inCatalog: true, updateAvailable: false, removable: false },
    { id: "warm-paper", name: "Warm Paper", description: "Light-first linen editorial theme with warm terracotta ink.", author: "Bruce Works", version: "1.0.0", official: true, commit: "50d3aa2000000000000000000000000000000000", sha256: "1".repeat(64), defaultTheme: "light", swatches: ["#f6f1e8", "#fbf8f3", "#26211d", "#c85a32"], tags: ["light", "editorial"], installed: false, active: false, inCatalog: true, updateAvailable: false, removable: false },
  ],
  addons: [
    { id: "hello", name: "Hello Starter", description: "Minimal reference add-on demonstrating manifest discovery and safe routes.", author: "Bruce Works", version: "1.0.0", category: "Starter", official: true, commit: "50d3aa2000000000000000000000000000000000", sha256: "2".repeat(64), permissions: ["Adds a read-only demo route"], tags: ["starter"], sourceLabel: "Official Bruce Works catalog", installed: false, installedBy: null, inCatalog: true, updateAvailable: false, removable: false, problem: null },
  ],
  templates: DEMO_TEMPLATE_PLANS.map((plan) => ({
    id: plan.id, name: plan.name, description: plan.description, author: plan.author, version: "1.0.0", official: plan.official, tags: ["student"], ...DEMO_PIN,
    recipe: plan.pieces.map((p) => ({ kind: p.kind, name: p.name })), plan, whyNoPlan: null,
  })),
  shop: {
    picks: ["skin:midnight-slate", "skin:warm-paper"], send: "",
    items: {
      "skin:midnight-slate": { line: "Deep blue for late nights.", about: "Dark slate all the way through, with one bright blue for the buttons that matter.", can: [], icon: "", pictures: [{ src: demoPicture("midnight-slate/home"), label: "Home", tall: false }] },
      "skin:warm-paper": { line: "Like a good notebook.", about: "Cream paper, soft edges and a clay red. Easy on the eyes in daylight.", can: [], icon: "", pictures: [{ src: demoPicture("warm-paper/home"), label: "Home", tall: false }, { src: demoPicture("warm-paper/library"), label: "Library", tall: false }] },
      "addon:hello": { line: "The smallest add-on there is.", about: "Copy it to start your own. It adds one page that says hello, and that's all.", can: ["Adds one page, off until you turn it on"], icon: "hello", pictures: [] },
    },
  },
  lastAddonChange: null,
}));
on("/os/api/library/(file|thumb)", (_m, q) => svg(q.get("path") ?? "file"));
on("/os/api/content/assets/:id/(file|thumb)", ([id]) => svg(id));
on("/os/api/ig/:id/(file|thumb)", ([id], q) => svg(`${id}/${q.get("rel") ?? ""}`));
on("/os/api/previews/:key", ([key]) => svg(key));
on("/os/api/studio/motion/:id/file", ([id], q) => svg(`${id}/${q.get("rel") ?? ""}`));
on("/os/api/media", (_m, q) => svg(q.get("path") ?? "media"));

// Paths whose sample exists, one each, for the guard test (and a quick look at what demo mode can show).
export const DEMO_SAMPLE_GETS = [
  "/os/api/app-line/devices", "/os/api/config", "/os/api/features", "/os/api/signins", "/os/api/connect", "/os/api/fleet", "/os/api/spend", "/os/api/pty", "/os/api/thinkers", "/os/api/approvals",
  "/os/api/notify?limit=60", "/os/api/services", "/os/api/usage", "/os/api/recap", "/os/api/artifacts", "/os/api/review", "/os/api/skills", ...DEMO_PROFILES.map((p) => `/os/api/skills/${p.id}`), "/os/api/schedules?tz=UTC", "/os/api/schedules/hermes/default.a1/runs",
  "/os/api/comms/profiles", "/os/api/comms/all", ...DEMO_PROFILES.flatMap((p) => [`/os/api/comms/${p.id}/sessions`, `/os/api/comms/${p.id}/skills`, `/os/api/comms/${p.id}/models`]),
  ...DEMO_PROFILES.flatMap((p) => demoSessions(p.id).flatMap((s) => [`/os/api/comms/${p.id}/sessions/${s.id}/messages`, `/os/api/comms/${p.id}/sessions/${s.id}/markdown`, `/os/api/comms/${p.id}/sessions/${s.id}/runtime`])),
  "/os/api/crew/search?q=thumbnail&scope=&offset=0&limit=30", STOCK ? "/os/api/crew/search?q=backup&scope=otto" : `/os/api/crew/search?q=backup&scope=${encodeURIComponent(DEMO_PROFILES[0].id)}`, "/os/api/crew/search?q=homework&scope=rooms", "/os/api/crew/search/status",
  STOCK ? "/os/api/crew/search/convo?key=h%3Adefault%3Ademo-mira-1&q=slide" : `/os/api/crew/search/convo?key=${encodeURIComponent(`h:${DEMO_PROFILES[0].id}:${demoSessions(DEMO_PROFILES[0].id)[0]?.id ?? ""}`)}&q=plan`, "/os/api/crew/search/convo?key=r%3Ademo-room1&q=thumbnail", "/os/api/rooms", "/os/api/rooms/demo-room1", "/os/api/rooms/demo-room2", "/os/api/rooms/demo-room3", "/os/api/connectors", "/os/api/ai-access", "/os/api/ai-access/guide", "/os/api/memory", "/os/api/memory/demo-mem-1", "/os/api/share-addresses",
  "/os/api/channels", "/os/api/channels?archived=1", "/os/api/channels/unread", "/os/api/channels/updates", ...DEMO_CHANNEL_IDS.map((id) => `/os/api/channels/${id}`),
  "/os/api/messages", ...DEMO_PEOPLE_IDS.flatMap((id) => [`/os/api/messages/people/${id}`, `/os/api/messages/people/${id}/check`]),
  "/os/api/content", "/os/api/content/x", "/os/api/content/archived", "/os/api/content/activity?limit=60", "/os/api/content/assets?q=&kind=all", "/os/api/content/assets?q=rack&kind=image",
  "/os/api/content/ideas", "/os/api/content/digest?limit=14", "/os/api/content/talk/status",
  ...demoContentMeta().projects.flatMap((p) => [`/os/api/content/${p.id}`, `/os/api/content/${p.id}/takes`, `/os/api/content/${p.id}/decks`, `/os/api/content/${p.id}/files`]),
  "/os/api/content/decks/demo-deck-demo-op02", "/os/api/ig", "/os/api/ig?archived=1", "/os/api/ig/grid", ...demoIgMeta().posts.map((p) => `/os/api/ig/${p.id}`),
  "/os/api/boards", ...demoBoardList().boards.map((b) => `/os/api/boards/${encodeURIComponent(b.id)}`),
  "/os/api/projects", "/os/api/project-chats", ...DEMO_PROJECTS.flatMap((p) => [`/os/api/projects/${p.id}`, `/os/api/projects/${p.id}/chats`, `/os/api/projects/${p.id}/area/docs`, `/os/api/projects/${p.id}/repo-access`]),
  "/os/api/library/tree", "/os/api/library/list?folder=&recursive=1&type=all&generated=0&limit=1500", "/os/api/library/list?folder=&recursive=1&type=image&generated=1&limit=300", "/os/api/studio/recent?folder=&limit=9",
  "/os/api/library/list?folder=Inbox%2FStudio%2FVoice&recursive=0&type=audio&generated=0&limit=30",
  "/os/api/studio", "/os/api/studio/motion", "/os/api/studio/motion/de000001", "/os/api/studio/tools/status", "/os/api/tts", "/os/api/speech", "/os/api/voice/realtime/config", "/os/api/voice/names", "/os/api/studio/songs", "/os/api/studio/songs/de5000a1", "/os/api/studio/video", "/os/api/studio/video/de7000a1",
  "/os/api/spotify", "/os/api/spotify/now", "/os/api/spotify/devices", "/os/api/spotify/playlists", "/os/api/spotify/search?q=focus",
  "/os/api/office/recent", "/os/api/office/folders",
  "/os/api/school", "/os/api/school/settings", ...DEMO_ASSIGNMENT_IDS.map((id) => `/os/api/school/assignments/${id}`),
  "/os/api/music", `/os/api/music/lists/${DEMO_MUSIC_LIST.id}`, "/os/api/spaces", "/os/api/family/month?from=2026-09-27&to=2026-11-08", "/os/api/family/kitchen",
  "/os/api/help/lessons",
  "/os/api/catalog", "/os/api/catalog/templates/student-focus/plan",
  "/os/api/pages", "/os/api/pages/trash", "/os/api/pages/recent", "/os/api/pages/search?q=lab", "/os/api/pages/databases?ids=dmcontent001,dmassign0001",
  ...DEMO_PAGE_IDS.map((id) => `/os/api/pages/${id}`),
];

// the add-ons' own samples (addons/client.ts; none on main): their routes after the core's, their paths in the guard's list
for (const c of ADDON_CLIENTS as readonly AddonClient[]) for (const [pattern, h] of c.demo?.routes ?? []) on(pattern, h);
DEMO_SAMPLE_GETS.push(...(ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => c.demo?.sampleGets ?? []));

export function demoRoute(method: string, pathAndQuery: string, body?: unknown): DemoAnswer {
  const u = new URL(pathAndQuery, "http://demo.invalid");
  const m = method.toUpperCase();
  if (m !== "GET" && m !== "HEAD") {
    // which tab is in front (for the server's "is the owner looking?"): a view name or a demo chat id, nothing else
    if (m === "POST" && u.pathname === "/os/api/notify/presence") return { status: 200, pass: true };
    // Studio → Video's price check reads, it doesn't write: a made-up price (making the clip is still refused)
    if (m === "POST" && u.pathname === "/os/api/studio/video/estimate" && !featureOff(u.pathname, getFeatures())) return { status: 200, json: demoVideoPrice() };
    // chat autocomplete reads, it doesn't write: made-up words picked from the box's text, never a network call
    if (m === "POST" && u.pathname === "/os/api/crew/complete") {
      if (featureOff(u.pathname, getFeatures())) return { status: 404, json: { error: FEATURE_OFF, demo: true } };
      let text: unknown;
      try { text = typeof body === "string" ? JSON.parse(body)?.text : (body as any)?.text; } catch {}
      return { status: 200, json: { suggestion: typeof text === "string" ? demoSuggestion(text) : "", demo: true } };
    }
    return { status: 423, json: { error: DEMO_BLOCKED, demo: true } };
  }
  // an area that's switched off is off here too: no sample for it, the same answer the server gives
  if (featureOff(u.pathname, getFeatures())) return { status: 404, json: { error: FEATURE_OFF, demo: true } };
  if (u.pathname === "/os/api/notify/settings") return { status: 200, pass: "devices" }; // trimmed to ids + hashes by the sandbox
  for (const [re, h] of GET) {
    const hit = u.pathname.match(re);
    if (!hit) continue;
    const v = h(hit.slice(1), u.searchParams);
    if (v === NOT_FOUND) break;
    if (v && typeof v === "object" && "__svg" in v) return { status: 200, body: (v as { __svg: string }).__svg, type: "image/svg+xml" };
    return { status: 200, json: plainJson(v) };
  }
  return { status: 404, json: { error: DEMO_HIDDEN, demo: true } };
}
