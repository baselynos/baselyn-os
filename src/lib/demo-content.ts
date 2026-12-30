// Demo mode — Content: made-up video projects (OP-00…OP-07 of a pretend season of Operation: Y.O.U.), their scripts,
// notes, needs, files, slides and takes, plus X drafts, Instagram posts, Ideas, Jade's digest, Boards and the feed.
// No real title, person, client, path, link or file. Served by lib/demo-api.ts; checked by test/demo-guard.test.ts.
import type { Activity, CAsset, ContentMeta, Draft, Idea, Need, Note, Preview, Project, ProjectDetail, ShareRow, XDraft } from "./api";
import { PROFILE_FIELDS } from "./ig-fields.ts";
import { linkFor } from "./ig-live.ts";
import { Agent, BRAND, CREW_NAMES, INSTANCE, STOCK } from "./instance.ts";
import type { Slide } from "./slides";

const P0 = INSTANCE.profiles[0] ?? { id: "default", name: Agent };
const P1 = INSTANCE.profiles[1] ?? P0, P2 = INSTANCE.profiles[2] ?? P0, P3 = INSTANCE.profiles[3] ?? P0;
const actorId = (p: { id: string }) => (p.id === "default" ? INSTANCE.agentId : p.id);
const p0Id = actorId(P0), p1Id = actorId(P1), p2Id = actorId(P2), p3Id = actorId(P3);

const ago = (mins: number) => new Date(Date.now() - mins * 60_000).toISOString();
const ahead = (mins: number) => new Date(Date.now() + mins * 60_000).toISOString();
const day = (plusDays: number) => { const d = new Date(Date.now() + plusDays * 86_400_000); return d.toLocaleDateString("en-CA"); };
const H = 60, D = 24 * 60;

export const DEMO_ROOT = { id: "demo-yt", name: "YouTube Studio · demo", platform: "youtube" };
const ROOT_ABS = "/demo/studio/projects";

const STATUSES = [
  { id: "idea", label: "Idea" }, { id: "research", label: "Research" }, { id: "script", label: "Script" }, { id: "ready-to-record", label: "Ready to record" },
  { id: "media-ingest", label: "Media ingest" }, { id: "rough-cut", label: "Rough cut" }, { id: "review", label: "Review" },
  { id: "ready-to-publish", label: "Ready to publish" }, { id: "published", label: "Published" },
];
const NEED_KINDS = [
  { id: "a-roll", label: "A-roll" }, { id: "b-roll", label: "B-roll" }, { id: "screen", label: "Screen recording" }, { id: "screenshot", label: "Screenshot" },
  { id: "cutout", label: "Cutout" }, { id: "slides", label: "Slides" }, { id: "graphic", label: "Generated graphic" }, { id: "music", label: "Music / licensing" },
  { id: "captions", label: "Captions" }, { id: "thumbnail", label: "Thumbnail" }, { id: "voiceover", label: "Voiceover" }, { id: "other", label: "Other" },
];
const DESTS = [
  { id: "a-roll", label: "A-roll (camera)", dir: "05-video-clips/raw/a-roll" }, { id: "b-roll", label: "B-roll", dir: "05-video-clips/raw/b-roll" },
  { id: "screen", label: "Screen recording", dir: "05-video-clips/raw/screen" }, { id: "video", label: "Video — unsorted", dir: "05-video-clips/raw" },
  { id: "audio", label: "Audio / voice", dir: "03-audio/raw" }, { id: "voice", label: "Talk it out (voice takes)", dir: "03-audio/raw/talk-it-out" },
  { id: "image", label: "Images / screenshots", dir: "04-images/raw" }, { id: "graphic", label: "Graphics / cutouts", dir: "02-creative/graphics" },
  { id: "slides", label: "Slides", dir: "02-creative/slides" }, { id: "thumbnail", label: "Thumbnail", dir: "08-thumbnail/concepts" },
  { id: "edit", label: "Edit files (Resolve etc.)", dir: "06-edit" }, { id: "rough-cut", label: "Rough cut (for review)", dir: "07-exports/preview" },
  { id: "final", label: "Final export", dir: "07-exports/final" }, { id: "admin", label: "Admin / documents", dir: "00-admin" },
];

// ── the season ──
type Spec = {
  n: number; title: string; status: string; next: string; waiting?: string; blocker?: string; updated: number; ship?: number | null;
  topic: string; outcome: string; counts: Partial<NonNullable<Project["counts"]>>; published?: string;
};
const SPECS: Spec[] = [
  { n: 0, title: "Channel Trailer", status: "published", next: "Pin it on the channel page", updated: 30 * D, ship: -30, topic: "What this channel is", outcome: "Viewers know what they'll get every week", counts: {}, published: "https://youtube.example/watch?v=op-00" },
  { n: 1, title: "The Command Center Tour", status: "ready-to-publish", next: "Pick thumbnail A or B, then schedule", waiting: STOCK ? "Apollo · thumbnail A/B" : `${P1.name} · thumbnail A/B`, updated: 50, ship: 2, topic: "A walk through the whole OS", outcome: "Viewers see one screen running a business", counts: { needsOpen: 1 } },
  { n: 2, title: "Five Agents, One Small Business", status: "script", next: "Tighten the cold open", updated: 12, ship: 9, topic: "What each agent on the crew does", outcome: "Viewers can name the one job they'd hand an agent first", counts: { drafts: 1, needsOpen: 3, needsBruce: 2, openComments: 3 } },
  { n: 3, title: "Self-Hosting Without the Headache", status: "rough-cut", next: "Drop in the rack B-roll", blocker: "Waiting on B-roll of the server rack", updated: 3 * H, ship: 16, topic: "Running your own tools at home", outcome: "One weekend project, not a second job", counts: { needsOpen: 2 } },
  { n: 4, title: "Invoices on Autopilot", status: "review", next: "Watch the cut and approve", waiting: "you", updated: 5 * H, ship: 5, topic: "Numbered invoices without the spreadsheet", outcome: "Never pick an invoice number by hand again", counts: { openComments: 1 } },
  { n: 5, title: "The $0 Thumbnail Studio", status: "ready-to-record", next: "Record the A-roll Saturday", updated: 26 * H, ship: 23, topic: "Thumbnails from a prompt and a brand kit", outcome: "A thumbnail in ten minutes that still looks like you", counts: { needsOpen: 2, needsBruce: 2 } },
  { n: 6, title: "What My AI Crew Got Wrong", status: "research", next: "Pull the three best failures from the ledger", updated: 2 * D, ship: null, topic: "Honest mistakes and the fix for each", outcome: "Trust comes from the checks, not the model", counts: {} },
  { n: 7, title: "Backups You'll Actually Test", status: "idea", next: "Outline the restore drill", updated: 4 * D, ship: null, topic: "A restore drill you can run in an hour", outcome: "Viewers run one restore this week", counts: {} },
];
const code = (n: number) => `OP-${String(n).padStart(2, "0")}`;
const folderName = (s: Spec) => `[${s.n}] ${s.title}`;
const pid = (n: number) => `demo-op${String(n).padStart(2, "0")}`;
const COUNTS = { openComments: 0, orphaned: 0, needsOpen: 0, needsBruce: 0, drafts: 0, uploads: 0, assets: 0 };

export function demoProjects(): Project[] {
  return SPECS.map((s) => ({
    id: pid(s.n), platform: "youtube", code: code(s.n), title: s.title, status: s.status, nextAction: s.next, blocker: s.blocker ?? "", waitingOn: s.waiting ?? "",
    rootId: DEMO_ROOT.id, folder: s.status === "idea" ? null : folderName(s),
    fields: {
      topic: s.topic, outcome: s.outcome, context: "Season one of Operation: Y.O.U. — one real workflow per episode, shown on the real screen.",
      constraints: "Under 12 minutes. No client names on screen. Demo mode on for every screen recording.",
      titles: [s.title, `${s.title} (in one weekend)`], title: s.title, description: `${s.outcome}. Part of Operation: Y.O.U.`, tags: ["ai agents", "small business", "home lab"],
      sources: [{ url: "https://blog.example.com/field-notes", title: "Field notes: running a crew of agents" }],
      shipDate: s.ship == null ? null : day(s.ship), publishedUrl: s.published,
      thumbnails: s.n === 1 ? { a: "demo-a-op01-thumb-a", b: "demo-a-op01-thumb-b", chosen: null } : undefined,
    },
    createdAt: ago(s.updated + 20 * D), updatedAt: ago(s.updated), archivedAt: null,
    counts: { ...COUNTS, ...s.counts, assets: s.status === "idea" ? 0 : 5 }, folderError: null,
  }));
}

export function demoContentMeta(): ContentMeta {
  const owners = STOCK ? ["bruce", "mira", "apollo", "jade", "otto", "vulcan", "editor"]
    : ["bruce", ...new Set((INSTANCE.profiles.length ? INSTANCE.profiles : [P0]).map(actorId)), "editor"];
  return { projects: demoProjects(), statuses: STATUSES, needKinds: NEED_KINDS, owners, dests: DESTS, roots: [DEMO_ROOT] };
}

// ── one project in full ──
const OP02 = STOCK ? `# OP-02 — Five Agents, One Small Business

## Cold open
Every morning at seven, five AI agents start work before I do. One reads the overnight news, one sorts the inbox, one checks the backups, one sketches thumbnails, and one keeps the other four honest.

This isn't a lab. It's a one-person business with a crew.

## Who's on the crew
Mira runs the board. She turns what I say into taskings with a due date and someone to verify them.
Apollo designs: thumbnails, slides, the flyer for the print shop.
Jade reads everything so I don't have to, and hands me five links worth my time.
Otto keeps the house running: backups, bills, the boring stuff that breaks quietly.
Vulcan builds. If a tool doesn't exist yet, he writes it.

## The rule that makes it work
Nobody grades their own homework. Every tasking names the agent who does it and a different one who checks it.

## What it costs
Less than one part-time hire, and they never forget the brief. I'll show you the actual numbers on screen.

## Close
You don't need five agents. Start with one job you hate doing, write the brief like you'd hand it to a new hire, and let the crew grow from there.
` : `# OP-02 — Agents for a Small Business

## Cold open
Every morning at seven, the crew starts work before I do. One reads the overnight news, one sorts the inbox, one checks the backups, one sketches thumbnails, and one keeps the work honest.

This isn't a lab. It's a one-person business with a crew.

## Who's on the crew
${P0.name} runs the board and turns requests into clear tasks with a checker.
${P1.name} handles design: thumbnails, slides and print flyers.
Research reads the overnight links and pulls five worth reading.
Ops keeps the house running: backups, bills and routine checks.

## The rule that makes it work
Nobody grades their own homework. Every task names who does it and who checks it.

## What it costs
Less than one part-time hire, and they never forget the brief. I'll show you the actual numbers on screen.

## Close
You don't need a big crew. Start with one job you hate doing, write the brief like you'd hand it to a new hire, and grow from there.
`;
const OP02_DRAFT = STOCK
  ? OP02.replace("Every morning at seven, five AI agents start work before I do. One reads the overnight news, one sorts the inbox, one checks the backups, one sketches thumbnails, and one keeps the other four honest.",
    "Seven a.m. Five agents are already working — and I haven't had coffee.")
  : OP02.replace("Every morning at seven, the crew starts work before I do. One reads the overnight news, one sorts the inbox, one checks the backups, one sketches thumbnails, and one keeps the work honest.",
    "Seven a.m. The crew is already working, and I haven't had coffee.");
const generic = (s: Spec) => `# ${code(s.n)} — ${s.title}

## Hook
${s.outcome}. That's the whole promise of this one, and I'll prove it on screen.

## The problem
${s.topic} sounds like a weekend of reading docs. It doesn't have to be.

## The walkthrough
Step one: the brief. Step two: hand it to the crew. Step three: check the work before it ships.

## Close
Try it once this week, and tell me in the comments what broke.
`;

function asset(p: string, name: string, kind: string, dir: string, size: number, mins: number, by = "bruce", note = "", tags: string[] = []): CAsset {
  return { id: `demo-a-${p}-${name.replace(/\.\w+$/, "")}`, rootId: DEMO_ROOT.id, rel: `${dir}/${name}`, name, kind, size, sha256: null, tags, note, addedBy: by, createdAt: ago(mins), missing: false };
}
function note(script: string, id: string, quote: string, body: string, author: string, mins: number, assets: CAsset[] = [], status: Note["status"] = "open"): Note {
  const start = script.indexOf(quote);
  return { id, quote, origQuote: quote, start, end: start + quote.length, state: start >= 0 ? "ok" : "orphaned", body, status, author, createdAt: ago(mins), updatedAt: ago(mins), assets };
}
const need = (id: string, kind: string, label: string, owner: string, status: string, mins: number, extra: Partial<Need> = {}): Need =>
  ({ id, kind, label, owner, status, commentId: null, assetId: null, suggestedBy: null, createdAt: ago(mins), updatedAt: ago(mins), asset: null, ...extra });

export function demoProjectDetail(id: string): ProjectDetail | null {
  const project = demoProjects().find((p) => p.id === id);
  const s = SPECS.find((x) => pid(x.n) === id);
  if (!project || !s) return null;
  const short = code(s.n).toLowerCase().replace("-", "");
  const text = s.n === 2 ? OP02 : generic(s);
  const lead = STOCK ? "mira" : p0Id, design = STOCK ? "apollo" : p1Id;
  const files = s.status === "idea" ? [] : [
    asset(short, "rack-closeup.png", "image", "04-images/raw", 2_400_000, 3 * D, design, "Server rack, warm light", ["b-roll", "rack"]),
    asset(short, "command-7am.mp4", "video", "05-video-clips/raw/b-roll", 184_000_000, 2 * D, "bruce", "Timelapse of the Command view", ["b-roll", "timelapse"]),
    asset(short, "thumb-a.png", "image", "08-thumbnail/concepts", 1_100_000, 20 * H, design, "Crew line-up", ["thumbnail"]),
    asset(short, "thumb-b.png", "image", "08-thumbnail/concepts", 1_300_000, 19 * H, design, "Org chart with one yellow box", ["thumbnail"]),
    asset(short, "vo-take-1.wav", "audio", "03-audio/raw", 9_800_000, 6 * H, "bruce", "Scratch voiceover", ["voiceover"]),
  ];
  const comments = s.n === 2 ? [
    note(text, "demo-n1", STOCK ? "five AI agents start work before I do" : "the crew starts work before I do", "B-roll: the Command view filling up at 7:00 — timelapse", "bruce", 40, [files[1]]),
    note(text, "demo-n2", "Nobody grades their own homework", "This is the thesis slide. Statement layout, the word HOMEWORK in yellow.", lead, 90),
    note(text, "demo-n3", "I'll show you the actual numbers on screen", "Screen recording of Crew → AI Usage — in demo mode", "bruce", 130, [files[0]]),
    note(text, "demo-n4", STOCK ? "Apollo designs" : `${P1.name} handles design`, "Cut to the thumbnail variants here", design, 3 * D, [], "resolved"),
  ] : s.status === "review" ? [note(text, "demo-n5", "I'll prove it on screen", "Tighten this — the cut lingers two seconds too long", "bruce", 5 * H)] : [];
  const needs = s.status === "idea" ? [] : [
    need("demo-need1", "b-roll", "Timelapse: the Command view at 7 AM", "bruce", "todo", 40, { commentId: s.n === 2 ? "demo-n1" : null }),
    need("demo-need2", "screen", "Crew → AI Usage walkthrough (demo mode on)", "bruce", "todo", 130),
    need("demo-need3", "thumbnail", "Two options: crew line-up vs. org chart", design, "doing", 20 * H, { suggestedBy: design }),
    need("demo-need4", "slides", "Thesis slide: nobody grades their own homework", lead, "done", 2 * D, { suggestedBy: lead }),
  ];
  const drafts: Draft[] = s.n === 2 ? [{ id: "demo-draft1", author: lead, body: OP02_DRAFT, note: "Tighter cold open — about 20 seconds shorter", state: "proposed", createdAt: ago(35), decidedAt: null }] : [];
  const shares: ShareRow[] = s.status === "review" || s.n === 2 ? [{
    id: "demo-share1", projectId: id, assetIds: files.slice(0, 2).map((a) => a.id), includeComments: true, note: "Rough cut review", createdBy: "bruce",
    createdAt: ago(2 * D), expiresAt: ahead(5 * D), revokedAt: null, lastAccessAt: ago(3 * H), accessCount: 3,
  }] : [];
  const activity = demoActivity().filter((a) => a.projectId === id);
  return {
    project, deletable: false, scriptError: null, uploads: [], shares, drafts, needs, comments, activity,
    folder: project.folder ? { rootId: DEMO_ROOT.id, rootName: DEMO_ROOT.name, folder: project.folder, abs: `${ROOT_ABS}/${project.folder}`, mounted: true, exists: true } : null,
    script: project.folder ? { text, sha: `demo-${id}`, exists: true, mtime: ago(s.updated) } : null,
    assets: files,
  };
}

export function demoActivity(): Activity[] {
  const a = (n: number, mins: number, actor: string, action: string, p: number | null, detail: string): Activity => ({ id: n, at: ago(mins), actor, action, projectId: p === null ? null : pid(p), detail });
  const a0 = STOCK ? { id: "mira", name: "Mira" } : { id: p0Id, name: P0.name };
  const a1 = STOCK ? { id: "apollo", name: "Apollo" } : { id: p1Id, name: P1.name };
  const a2 = STOCK ? { id: "jade", name: "Jade" } : { id: p2Id, name: P2.name };
  const a3 = STOCK ? { id: "otto", name: "Otto" } : { id: p3Id, name: P3.name };
  return [
    a(20, 12, "bruce", "edit", 2, "OP-02: script edited (cold open)"),
    a(19, 35, a0.id, "draft", 2, `OP-02: ${a0.name} proposed a tighter cold open`),
    a(18, 40, "bruce", "comment", 2, STOCK ? "OP-02: note on “five AI agents start work before I do”" : "OP-02: note on “the crew starts work before I do”"),
    a(17, 50, a1.id, "asset", 1, "OP-01: thumbnail B added"),
    a(16, 90, a0.id, "comment", 2, "OP-02: note on “Nobody grades their own homework”"),
    a(15, 3 * H, "bruce", "status", 3, "OP-03: status → Rough cut"),
    a(14, 5 * H, "bruce", "status", 4, "OP-04: status → Review"),
    a(13, 6 * H, "bruce", "upload", 2, "OP-02: uploaded vo-take-1.wav (9.8 MB)"),
    a(12, 20 * H, a1.id, "need", 2, `OP-02: ${a1.name} is on the thumbnail need`),
    a(11, 26 * H, "bruce", "status", 5, "OP-05: status → Ready to record"),
    a(10, 2 * D, a2.id, "idea", null, `${a2.name} saved 3 links from this morning's digest`),
    a(9, 2 * D + 60, a3.id, "asset", 3, "OP-03: linked rack-closeup.png from the Library"),
  ];
}

// ── Assets (Content → Assets) ──
export function demoContentAssets(q: string, kind: string, project: string) {
  const out: (CAsset & { uses: { projectId: string; code: string; title: string; quote?: string; body?: string; need?: string }[] })[] = [];
  for (const p of demoProjects()) {
    const det = demoProjectDetail(p.id);
    for (const a of det?.assets ?? []) {
      const on = det!.comments.filter((c) => c.assets.some((x) => x.id === a.id));
      const uses = on.length ? on.map((c) => ({ projectId: p.id, code: p.code, title: p.title, quote: c.quote, body: c.body })) : [{ projectId: p.id, code: p.code, title: p.title }];
      const same = out.find((x) => x.name === a.name); // one file, linked wherever it's used
      if (same) same.uses.push(...uses); else out.push({ ...a, uses });
    }
  }
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  return out.filter((a) => (kind === "all" || a.kind === kind) && (!project || a.uses.some((u) => u.projectId === project))
    && terms.every((t) => `${a.name} ${a.note} ${a.tags.join(" ")} ${a.uses.map((u) => `${u.quote ?? ""} ${u.body ?? ""} ${u.title}`).join(" ")}`.toLowerCase().includes(t))).slice(0, 24);
}

export const demoMediaEntries = (id: string) => {
  const det = demoProjectDetail(id);
  if (!det?.folder) return [];
  const dirs = [...new Set(det.assets.map((a) => a.rel.split("/")[0]))];
  return [
    ...dirs.map((d) => ({ rel: d, name: d, dir: true, size: 0, mtime: ago(D), type: "dir" })),
    ...det.assets.map((a) => ({ rel: a.rel, name: a.name, dir: false, size: a.size ?? 0, mtime: a.createdAt, type: a.kind })),
  ];
};

// ── Slides (the project's Slides tab) ──
export function demoDecks(id: string) {
  const s = SPECS.find((x) => pid(x.n) === id);
  if (!s || s.status === "idea") return [];
  const slides: Slide[] = [
    { id: "d1", layout: "title", ground: "night", tag: `${code(s.n)} // OPERATION: Y.O.U.`, title: s.title.toUpperCase().replace(/(\w+)$/, "==$1=="), sub: STOCK ? "BRUCE WORKS · YOUR OUTCOME UNLOCKED" : `${BRAND.toUpperCase()} · STUDIO DECK`, image: STOCK ? { src: "/bots/mira.png", x: 50 } : null, notes: "Say the promise in one breath." },
    { id: "d2", layout: "statement", ground: "night", label: "THESIS", title: "NOBODY GRADES\nTHEIR OWN ==HOMEWORK==.", sub: "Every tasking has a doer and a checker.", notes: "Pause after homework." },
    { id: "d3", layout: "cards", ground: "night", label: "BLK 1 · THE CREW", title: "WHO DOES WHAT", items: STOCK
      ? [{ head: "MIRA", text: "Runs the board" }, { head: "APOLLO", text: "Designs" }, { head: "JADE", text: "Reads everything" }, { head: "OTTO", text: "Keeps the house running" }]
      : [{ head: P0.name.toUpperCase(), text: "Runs the board" }, { head: "DESIGN", text: "Thumbnails and slides" }, { head: "RESEARCH", text: "Reads and checks" }, { head: "OPS", text: "Keeps the house running" }] },
    { id: "d4", layout: "steps", ground: "bone", label: "HOMEWORK", title: "YOUR FIRST AGENT", items: [{ head: "STEP 1", text: "Pick the job you hate" }, { head: "STEP 2", text: "Write the brief like it's a new hire" }, { head: "STEP 3", text: "Name who checks it" }] },
    { id: "d5", layout: "bars", ground: "night", label: "THE NUMBERS", title: "HOURS A WEEK ON ADMIN", items: [{ head: "Before the crew", text: "11 h", value: 11 }, { head: "With the crew", text: "3 h", value: 3, hi: true }], sub: "Sample numbers for the demo." },
  ];
  return [{ id: `demo-deck-${id}`, projectId: id, title: `${code(s.n)} slides`, slides, author: STOCK ? "mira" : p0Id, exportDir: null, exportedAt: null, updatedAt: ago(3 * H) }];
}
export const demoDeck = (deckId: string) => demoProjects().flatMap((p) => demoDecks(p.id)).find((d) => d.id === deckId) ?? null;

// ── Talk it out ──
export function demoTakes(id: string) {
  if (id !== pid(2)) return [];
  const transcript = STOCK
    ? "Okay so the cold open. Every morning at seven the crew is already working — Jade's reading, Otto's checking the backups, Apollo's got thumbnails going. And the thing I want people to get is it's not magic, it's the checks. Nobody grades their own homework. That's the line. Then the cost, keep it honest, show the usage screen in demo mode."
    : "Okay so the cold open. Every morning at seven the crew is already working: reading overnight links, checking the backups, drafting thumbnails. And the thing I want people to get is it's not magic, it's the checks. Nobody grades their own homework. That's the line. Then the cost, keep it honest, show the usage screen in demo mode.";
  const draft = STOCK
    ? "Seven a.m. The crew is already working: Jade's reading, Otto's checking backups, Apollo's sketching thumbnails. It isn't magic. It's the checks — nobody grades their own homework."
    : "Seven a.m. The crew is already working: reading the overnight news, checking backups, sketching thumbnails. It isn't magic. It's the checks — nobody grades their own homework.";
  return [{
    id: "demo-take1", projectId: id, title: "Cold open ramble", state: "ready", transcript, transcriptEdited: null, language: "en", duration: 94, model: "whisper-large", error: null,
    transcriptRel: "03-audio/raw/talk-it-out/cold-open.transcript.txt", by: "bruce", createdAt: ago(5 * H), updatedAt: ago(5 * H),
    asset: { id: "demo-a-op02-cold-open", name: "cold-open.m4a", kind: "audio", size: 1_400_000, rel: "03-audio/raw/talk-it-out/cold-open.m4a" },
    versions: [{
      id: "demo-v1", n: 1, state: "done", feedback: "", context: ["brief", "script"], model: "demo-model", error: null, proposedDraftId: null, createdAt: ago(5 * H - 3), finishedAt: ago(5 * H - 5),
      talkingPoints: ["The crew starts at seven, before you do", "It isn't magic — it's the checks", "Nobody grades their own homework", "Show the real cost on screen"],
      cuts: [{ quote: "Okay so the cold open.", why: "Warm-up, not content", found: true }],
      cautions: [{ quote: "show the usage screen", why: "Record it with demo mode on", found: true }],
      draft,
      notes: "Kept your phrasing on the thesis line.", editedDraft: null,
    }],
  }];
}
export const demoTalkStatus = () => ({ whisper: { configured: true, ok: true, model: "whisper-large", error: null }, suggestions: "Codex", httpsUrl: null, names: STOCK ? ["Mira", "Apollo", "Jade", "Otto", "Vulcan", "Operation: Y.O.U."] : [...INSTANCE.profiles.map((p) => p.name), BRAND] });

// ── link previews (X, Ideas, Digest) ──
const pv = (url: string, kind: Preview["kind"], site: string, title: string, description: string, author: string | null, extra: Partial<Preview> = {}): Preview => ({
  url, kind, site, title, description, author, image: `demo-pv-${title}`, durationSec: null, views: null, published: ago(3 * D), score: null, comments: null, fetchedAt: ago(60), error: null, ...extra,
});
const V = (id: string) => `https://youtube.example/watch?v=${id}`;
const PREVIEWS: Preview[] = [
  pv(V("demo-agents-101"), "youtube", "YouTube", "I Gave an AI Agent My To-Do List for a Week", "What worked, what broke, and the one rule that saved it.", "Sample Workshop", { durationSec: 1284, views: 182_000 }),
  pv(V("demo-homelab"), "youtube", "YouTube", "The Quietest Home Server Build", "Fanless, under 20 watts, runs everything.", "Example Home Lab", { durationSec: 912, views: 64_000 }),
  pv(V("demo-thumbs"), "youtube", "YouTube", "Thumbnails That Don't Look Like Everyone Else's", "Color, contrast and one idea per image.", "Placeholder Design", { durationSec: 745, views: 391_000 }),
  pv(V("demo-backups"), "youtube", "YouTube", "Nobody Tests Their Backups (Here's How)", "A one-hour restore drill.", "Sample Sysadmin", { durationSec: 1530, views: 27_000 }),
  pv(V("demo-lighting"), "youtube", "YouTube", "One Light, One Window, Good Video", "A cheap setup that holds up.", "Placeholder Design", { durationSec: 660, views: 12_000 }),
  pv("https://blog.example.com/agents-need-checkers", "web", "blog.example.com", "Agents need checkers, not bigger models", "A field report on splitting doers from verifiers.", "Field Notes"),
  pv("https://news.example.org/small-business-ai-survey", "web", "news.example.org", "Survey: most small shops use AI for one job", "Invoices and email lead the list.", null),
  pv("https://forum.example.net/t/restore-drill", "reddit", "r/demohomelab", "What's your restore drill?", "Thread with 200+ answers.", "u/sample_user", { score: 842, comments: 213 }),
  pv("https://x.com/i/status/1840000000000000001", "x", "X", "“The best agent setup is the boring one.”", "", "Demo Account"),
];
const preview = (url: string) => PREVIEWS.find((p) => p.url === url) ?? null;

// ── X ──
export function demoX() {
  const x = (n: number, o: Partial<XDraft> & { body: string; state: XDraft["state"] }): XDraft => ({
    id: `demo-x${n}`, kind: "post", targetUrl: null, sourceUrl: null, sourceTitle: null, why: "", day: null, author: "bruce", ideaId: null, projectId: null,
    postedUrl: null, postedAt: null, createdAt: ago(n * 90), updatedAt: ago(n * 60), length: o.body.length, ...o,
  });
  const drafts = [
    x(1, { state: "approved", day: day(0), author: STOCK ? "apollo" : p1Id, body: "Five agents start work at 7 a.m. The rule that keeps them useful: nobody grades their own homework. Every task has a doer and a checker.", why: "Teases OP-02", projectId: pid(2) }),
    x(2, { state: "suggested", author: STOCK ? "jade" : p2Id, body: "Most small shops use AI for exactly one job. That's the right way to start. Pick the one you hate, write the brief, add a checker.", sourceUrl: "https://news.example.org/small-business-ai-survey", sourceTitle: "Survey: most small shops use AI for one job", why: "From this morning's digest", day: day(1) }),
    x(3, { state: "suggested", kind: "reply", author: STOCK ? "apollo" : p1Id, body: "Boring is the goal. If you can't explain what each agent checks, it's not a setup yet.", targetUrl: "https://x.com/i/status/1840000000000000001", why: "On-topic, friendly" }),
    x(4, { state: "draft", body: "Backups you've never restored are a hope, not a plan. Running a one-hour drill this weekend — video soon.", projectId: pid(7) }),
    x(5, { state: "approved", day: day(2), author: STOCK ? "mira" : p0Id, body: "New video Thursday: the whole command center, one screen, no cuts.", projectId: pid(1) }),
    x(6, { state: "posted", body: "Self-hosting doesn't have to be a second job. One weekend, one box, done.", postedAt: ago(2 * D), postedUrl: "https://x.com/i/status/1840000000000000002" }),
  ];
  const previews: Record<string, Preview> = {};
  for (const d of drafts) for (const u of [d.targetUrl, d.sourceUrl]) { const p = u && preview(u); if (p) previews[u!] = p; }
  const counts: Record<string, number> = {};
  for (const d of drafts) counts[d.state] = (counts[d.state] ?? 0) + 1;
  return { drafts, previews, counts, today: day(0) };
}

// ── Instagram ──
const igBrandName = STOCK ? "Instagram · Bruce Works" : `Instagram · ${BRAND}`;
const panel = (id: string, slide: Slide) => ({ id, kind: "slide" as const, slide });
const igPost = (n: number, title: string, status: string, format: "carousel" | "image" | "reel", aspect: string, caption: string, panels: any[], mins: number, author = "bruce") => ({
  id: `demo-ig${n}`, code: `IG-${String(n).padStart(2, "0")}`, rootId: "demo-ig", brand: "bruceworks", brandName: igBrandName, folder: `[${n}] ${title}`, title, format, aspect, status, caption,
  panels, cover: 0, postedUrl: status === "posted" ? linkFor(Date.now() - mins * 60_000, BigInt(n)) : null, postedAt: status === "posted" ? ago(mins) : null, exportedAt: null, author, createdAt: ago(mins + D), updatedAt: ago(mins), archivedAt: null,
  details: n === 3 ? { cta: "Follow for the next crew check-in", firstComment: "What would you hand an agent first?", location: "San Diego, California", topics: ["Small business", "Technology"],
    by: STOCK ? { cta: "mira", firstComment: "apollo", location: "mira", topics: "jade" } : { cta: p0Id, firstComment: p1Id, location: p0Id, topics: p2Id } } : {},
  gridRank: null as number | null, pinned: 0,
});
export function demoIgPosts() {
  return [
    // went up yesterday and sits on top of the plan, above posts that aren't up yet (Plan says so; Live shows only what's up)
    igPost(5, "Five agents, one inbox", "posted", "reel", "9:16", "One inbox, five agents, and nothing goes out without a yes. #aiagents", [
      panel("c1", { id: "s1", layout: "statement", ground: "night", label: "REEL", title: "FIVE AGENTS\nONE ==INBOX==" }),
    ], 20 * H),
    igPost(4, "The rule that runs my crew", "draft", "carousel", "4:5", "Nobody grades their own homework. Here's how five agents check each other. #aiagents #smallbusiness", [
      panel("p1", { id: "s1", layout: "statement", ground: "night", label: "RULE 01", title: "NOBODY GRADES\nTHEIR OWN ==HOMEWORK==" }),
      panel("p2", { id: "s2", layout: "cards", ground: "night", label: "THE CREW", title: "DOER + CHECKER", items: STOCK
        ? [{ head: "DOES", text: "Apollo draws the thumbnail" }, { head: "CHECKS", text: "Jade compares it to the brief" }]
        : [{ head: "DOES", text: `${P1.name} draws the thumbnail` }, { head: "CHECKS", text: `${P2.name} compares it to the brief` }] }),
      panel("p3", { id: "s3", layout: "steps", ground: "bone", label: "TRY IT", title: "YOUR FIRST CHECK", items: [{ head: "STEP 1", text: "Write the brief" }, { head: "STEP 2", text: "Name a checker" }, { head: "STEP 3", text: "Ship only what passed" }] }),
    ], 90),
    igPost(3, "Seven a.m. crew check-in", "ready", "carousel", "4:5", "What my agents did before breakfast. #homelab", [
      { id: "p1", kind: "image", file: "01-source/crew-morning.png", fit: "cover", x: 50, y: 50, zoom: 1, bg: "night" },
      panel("p2", { id: "s1", layout: "bars", ground: "night", label: "BEFORE 8 AM", title: "WHAT GOT DONE", items: [{ head: "Links read", text: "40", value: 40 }, { head: "Worth your time", text: "5", value: 5, hi: true }] }),
    ], 6 * H, STOCK ? "apollo" : p1Id),
    igPost(2, "Invoices on autopilot", "idea", "reel", "9:16", "", [], 2 * D, STOCK ? "mira" : p0Id),
    igPost(1, "Season one is live", "posted", "image", "1:1", "Operation: Y.O.U. — season one. Link in bio.", [
      panel("p1", { id: "s1", layout: "title", ground: "night", tag: "SEASON 01", title: "OPERATION: ==Y.O.U.==", sub: STOCK ? "BRUCE WORKS" : BRAND.toUpperCase(), image: STOCK ? { src: "/bots/apollo.png", x: 50 } : null }),
    ], 9 * D),
    igPost(6, "Meet the crew", "posted", "carousel", "4:5", STOCK ? "Mira, Apollo, Jade, Otto and Vulcan. Who does what. #smallbusiness" : `${CREW_NAMES}. Who does what. #smallbusiness`, [
      panel("p1", { id: "s1", layout: "cards", ground: "bone", label: "THE CREW", title: "WHO DOES ==WHAT==", items: STOCK
        ? [{ head: "MIRA", text: "Runs the day" }, { head: "APOLLO", text: "Makes the pictures" }, { head: "JADE", text: "Reads and checks" }]
        : [{ head: P0.name.toUpperCase(), text: "Runs the day" }, { head: "DESIGN", text: "Makes the pictures" }, { head: "RESEARCH", text: "Reads and checks" }] }),
      panel("p2", { id: "s2", layout: "statement", ground: "night", label: "RULE", title: "YOU MAKE\nTHE ==CALL==" }),
    ], 12 * D),
  ];
}
export function demoIgMeta() {
  return {
    posts: demoIgPosts(), brands: [{ rootId: "demo-ig", brand: "bruceworks", name: igBrandName, mounted: true }],
    statuses: [{ id: "idea", label: "Idea" }, { id: "draft", label: "Draft" }, { id: "review", label: "Review" }, { id: "ready", label: "Ready to post" }, { id: "posted", label: "Posted" }],
    sizes: { "4:5": { w: 1080, h: 1350 }, "3:4": { w: 1080, h: 1440 }, "1:1": { w: 1080, h: 1080 }, "9:16": { w: 1080, h: 1920 } }, limits: { panels: 20, caption: 2200, hashtags: 5 },
  };
}
export function demoIgGrid() {
  return {
    rootId: "demo-ig", pinMax: 3, fields: PROFILE_FIELDS, posts: demoIgPosts(),
    profile: STOCK
      ? { name: "Bruce Works", category: "Business service", bio: "Private AI command centers for small business.\nOne system, five agents, you approve.", links: [{ label: "bruceworks.example", url: "https://bruceworks.example/" }], highlights: ["Reels", "Builds", "Crew"], by: { bio: "apollo" } }
      : { name: BRAND, category: "Business service", bio: "Private AI workspace for small business.\nOne system, your crew, you approve.", links: [{ label: "example.com", url: "https://example.com/" }], highlights: ["Reels", "Builds", "Crew"], by: { bio: p1Id } },
  };
}
export function demoIgDetail(id: string) {
  const post = demoIgPosts().find((p) => p.id === id);
  if (!post) return null;
  const size = demoIgMeta().sizes[post.aspect as "4:5"] ?? { w: 1080, h: 1350 };
  const files = post.panels.filter((p: any) => p.file).map((p: any) => ({ rel: p.file, name: p.file.split("/").pop(), dir: "01-source", kind: "image", size: 1_800_000, w: 1080, h: 1350 }));
  return { post, mounted: true, folderAbs: `/demo/instagram/${post.folder}`, brandName: post.brandName, size, files, exports: [] };
}

// ── Ideas & sources ──
export function demoIdeas(): Idea[] {
  const i = (n: number, url: string, o: Partial<Idea> = {}): Idea => {
    const p = url ? preview(url) : null;
    return {
      id: `demo-idea${n}`, kind: url ? "link" : "note", url, title: p?.title ?? "", note: "", tags: [], source: "paste", createdBy: "bruce", projectId: null, createdAt: ago(n * 170),
      queue: p?.kind === "youtube", watchedAt: null, openedAt: null, pinned: false, priority: null, speed: null, reason: null, rankN: null, rankedAt: null, rankedBy: null, preview: p, previewPending: false,
      queuedAt: null, skippedAt: null, takeaway: null, takeawayState: null, takeawayError: null, takeawayAt: null, canWatch: p?.kind === "youtube",
      pictures: [], takes: [], videoId: null, roll: null, again: null, ...o,
    };
  };
  return [
    i(1, V("demo-agents-101"), { priority: "must", speed: "1.5x", reason: "Same crew idea as OP-02 — steal the structure, not the jokes", rankN: 1, rankedAt: ago(60), rankedBy: "codex" }),
    i(2, V("demo-thumbs"), { priority: "worth", speed: "2x", reason: "Good for OP-05's color section", rankN: 2, rankedAt: ago(60), rankedBy: "codex", createdBy: STOCK ? "jade" : p2Id, source: "digest", tags: ["jade-digest"] }),
    i(3, V("demo-homelab"), { priority: "skim", speed: "2x", reason: "Only the power numbers matter for OP-03", rankN: 3, rankedAt: ago(60), rankedBy: "codex", takeawayState: "done", takeawayAt: ago(30),
      takeaway: "Worth a quick skim. The power numbers are real, the rest is parts you already have.\n\n• A used mini PC idles at 7 watts and runs the whole house.\n• The fan curve matters more than the case.\n• He measured for a month before he posted.\n\nTry this: Put a power meter on your own server for a week." }),
    i(4, V("demo-backups"), { priority: null, projectId: pid(7) }),
    i(5, "https://blog.example.com/agents-need-checkers", { note: "The doer/checker split, said better than I say it", tags: ["op-02"], createdBy: STOCK ? "jade" : p2Id, source: "digest" }),
    i(6, "https://forum.example.net/t/restore-drill", { note: "Crowd-sourced restore drills for OP-07" }),
    i(11, "", { title: "Clip 1: Your Face", tags: ["film"], createdBy: STOCK ? "apollo" : p1Id, pictures: ["Images/film/desk-photo-1.png", "Images/film/desk-photo-2.png"],
      note: "Say: Nothing. Just look at the lens.\nDo:\n1. Stand two steps from a plain wall.\n2. Look at the lens for five seconds.\n3. Turn your head, then look back.\nPhone: Sideways on the little tripod, lens as high as your eyes.\nLength: 20 seconds\nGoes in: The channel intro" }),
    i(12, "", { title: "Clip 2: The Rack Lights Up", tags: ["film"], createdBy: STOCK ? "apollo" : p1Id, pictures: ["Images/film/rack-photo.png"], videoId: pid(3), roll: "b-roll",
      takes: [{ id: "demo-take", name: "Clip 2 - The Rack Lights Up.mov", at: ago(90) }], note: "Do: Start on the dark rack, then switch it on.\nPhone: Upright, one arm's length away.\nLength: 10 seconds" }),
    i(8, "", { title: "The backup I never tested", note: "I had backups for two years. I had never opened one. So last night I deleted a folder on purpose and tried to get it back.", tags: ["script"] }),
    i(9, "", { title: "Shoot card: the desk at 5 AM", note: "One wide from the door, one close on the coffee, one over the shoulder.", tags: ["shoot card"] }),
    i(10, V("demo-lighting"), { createdAt: ago(60 * 24 * 41) }),
    i(7, "", { title: "Episode idea: a day with demo mode on", note: "Show how I record the OS without leaking anything — meta, but useful." }),
  ];
}

// ── Jade's digest ──
export function demoDigest(limit: number) {
  const item = (n: number, url: string, title: string, summary: string) => ({ n, title, summary, url, links: [{ text: title, url }], preview: preview(url) });
  const runs = Array.from({ length: Math.min(limit, 5) }, (_, k) => {
    const d = new Date(Date.now() - k * 86_400_000);
    const date = d.toLocaleDateString("en-CA");
    return {
      file: `${date}_0700.md`, date, ranAt: new Date(d.setHours(7, 2, 0, 0)).toISOString(), state: "ok" as const,
      headline: ["Checkers beat bigger models", "Home servers get quieter", "Thumbnails: one idea each", "Backups nobody restores", "Agents in small shops"][k],
      intro: "Five picks from overnight, most useful first.", taste: "Leaning practical: things you could try this week.", skip: "Skipped: two launch announcements with no numbers.",
      items: [
        item(1, "https://blog.example.com/agents-need-checkers", "Agents need checkers, not bigger models", "Splitting the doer from the verifier cut rework in half in this write-up."),
        item(2, V("demo-agents-101"), "I Gave an AI Agent My To-Do List for a Week", "Honest week-long test; the failure list is the useful part."),
        item(3, "https://news.example.org/small-business-ai-survey", "Most small shops use AI for one job", "Invoices and email lead — a good hook for OP-04."),
        item(4, V("demo-homelab"), "The Quietest Home Server Build", "Under 20 W idle; relevant to OP-03's power section."),
        item(5, "https://forum.example.net/t/restore-drill", "What's your restore drill?", "200+ answers; three are worth quoting in OP-07."),
      ].slice(k % 2, 5 - (k % 3)),
    };
  });
  return { configured: true, available: true, dir: "", name: STOCK ? "Jade's digest" : "Daily digest", runs };
}

// ── Boards (Excalidraw scenes) ──
const el = (id: string, type: string, x: number, y: number, w: number, h: number, o: Record<string, unknown> = {}) => ({
  id, type, x, y, width: w, height: h, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid",
  roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: type === "rectangle" ? { type: 3 } : null, seed: id.length * 7919, version: 1, versionNonce: 1,
  isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, ...o,
});
const txt = (id: string, x: number, y: number, text: string, size = 20, o: Record<string, unknown> = {}) =>
  el(id, "text", x, y, text.split("\n").reduce((m, l) => Math.max(m, l.length), 0) * size * 0.55, text.split("\n").length * size * 1.25,
    { text, originalText: text, fontSize: size, fontFamily: 5, textAlign: "left", verticalAlign: "top", containerId: null, autoResize: true, lineHeight: 1.25, ...o });
const sticky = (id: string, x: number, y: number, bg: string, text: string) => [el(id, "rectangle", x, y, 220, 130, { backgroundColor: bg, strokeColor: "#15181c" }), txt(`${id}t`, x + 16, y + 18, text, 20)];
const arrow = (id: string, x: number, y: number, dx: number, dy: number) => el(id, "arrow", x, y, Math.abs(dx), Math.abs(dy), { points: [[0, 0], [dx, dy]], endArrowhead: "arrow", startArrowhead: null, roundness: { type: 2 } });
const BOARDS: Record<string, any[]> = {
  "OP-02 crew map": [
    txt("h", 0, -90, "OP-02 · WHO CHECKS WHOM", 36),
    ...(STOCK ? [
      ...sticky("m", 0, 0, "#feb019", "MIRA\nruns the board"), ...sticky("a", 300, 0, "#a5d8ff", "APOLLO\ndesigns"), ...sticky("j", 600, 0, "#b2f2bb", "JADE\nreads everything"),
      ...sticky("o", 150, 220, "#ffc9c9", "OTTO\nkeeps the house"), ...sticky("v", 450, 220, "#d0bfff", "VULCAN\nbuilds tools"),
    ] : [
      ...sticky("m", 0, 0, "#feb019", `${P0.name.toUpperCase()}\nruns the board`), ...sticky("a", 300, 0, "#a5d8ff", "DESIGN\nslides and art"), ...sticky("j", 600, 0, "#b2f2bb", "RESEARCH\nreads everything"),
      ...sticky("o", 150, 220, "#ffc9c9", "OPS\nkeeps the house"), ...sticky("v", 450, 220, "#d0bfff", "BUILD\nwrites tools"),
    ]),
    arrow("ar1", 220, 65, 80, 0), arrow("ar2", 520, 65, 80, 0), arrow("ar3", 110, 130, 60, 90), arrow("ar4", 560, 130, -40, 90),
    txt("n", 0, 400, "Rule: nobody grades their own homework.", 24, { strokeColor: "#c7392b" }),
  ],
  "Thumbnail mood board": [
    txt("h", 0, -80, "OP-05 · THUMBNAIL MOOD", 36),
    ...sticky("c1", 0, 0, "#feb019", "ONE idea\nper image"), ...sticky("c2", 260, 0, "#15181c", "Night ground,\nsignal yellow"), ...sticky("c3", 520, 0, "#e8e4da", "Face left,\nwords right"),
    el("f", "rectangle", 0, 170, 740, 220, { strokeStyle: "dashed", strokeColor: "#8a8f94" }), txt("ft", 20, 190, "Paste references here (demo board)", 22, { strokeColor: "#8a8f94" }),
  ],
  "Season one plan": [
    txt("h", 0, -80, "SEASON ONE", 36),
    ...["OP-01 Tour", "OP-02 Crew", "OP-03 Self-host", "OP-04 Invoices", "OP-05 Thumbnails"].flatMap((t, i) => sticky(`s${i}`, i * 250, 0, i < 2 ? "#feb019" : "#e8e4da", t)),
  ],
};
export const demoBoardList = () => ({ online: true, boards: Object.keys(BOARDS).map((id, i) => ({ id, updatedAt: ago(40 + i * 600), size: 12_000 + i * 3000 })) });
export const demoBoard = (id: string) => (BOARDS[id] ? { text: JSON.stringify({ type: "excalidraw", version: 2, source: "bwos-demo", elements: BOARDS[id], appState: { viewBackgroundColor: "#ffffff" }, files: {} }), sha: `demo-${id}` } : null);
