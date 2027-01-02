// First-run tactile onboarding (server/onboarding.ts):
//   - Auto-opens once on fresh non-stock installs (config.onboarding.auto: true, set by deploy/template/install.sh)
//   - Or waits behind Start Here on Command (config.onboarding.start: true, set by the one-command setup, deploy/get)
//   - Re-openable anytime from Settings → System → Start-Up → Setup walkthrough (or /?setup=1)
//   - Tailored branching setup: Student (CS, General, Creative, Basics), Business, Creator, Personal, Everything
//   - Lets users pick starter blocks (Notion-style Pages, Office/PDFs, Video Library, School, Music, Dev Tools)
//   - Pre-seeds an editable starter Page + Database when Notion-style Pages is chosen (idempotent, never duplicates)
//   - Exposes a compact ownerProfile to server/capabilities.ts so connected AI agents know how to tailor add-ons
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, DATA, HERMES_HOME, hermesKey, profileName } from "./config.ts";
import { DataBusy } from "./data-change.ts";
import * as features from "./features.ts";
import * as online from "./online.ts";
import { OWNER, PRODUCT } from "./instance.ts";
import * as pages from "./pages.ts";
import { isStock, type FeatureKey } from "../src/lib/instance-defs.ts";
import { markdownBlocks } from "../src/lib/notion-md.ts";
import { newId, type Prop, type Schema } from "../src/lib/pages-model.ts";

export type OnboardingRole = "student" | "business" | "creator" | "personal" | "everything";
export type OnboardingFocus =
  | "cs" | "general" | "creative" | "basics"
  | "client-work" | "finance-first" | "all-business"
  | "video" | "social" | "audio" | "all-creator"
  | "daily" | "household" | "all-personal"
  | "simple" | "builder";
export type OnboardingBlock = "pages" | "office" | "youtube" | "school" | "music" | "devtools";
export type OnboardingExperience = "simple" | "builder";

export type OnboardingSaved = {
  completed: boolean;
  completedAt: string | null;
  role: OnboardingRole;
  focus: OnboardingFocus;
  blocks: OnboardingBlock[];
  experience: OnboardingExperience;
  skippedAgent: boolean;
  seededPages?: string[];
};

export type OwnerProfileSummary = {
  role: OnboardingRole;
  focus: OnboardingFocus;
  experience: OnboardingExperience;
  blocks: OnboardingBlock[];
  hint: string;
};

export type HermesProbe = {
  installed: boolean;
  apiConfigured: boolean;
  keySet: boolean;
  reachable: boolean;
  agentName: string;
  installCommand: string;
  gatewayCommand: string;
};

export type OnboardingStatus = {
  /** Command shows Start Here (views/start-here.tsx). */
  start: boolean;
  canMessage: boolean;
  relayReady: boolean;
  /** Going online turns App Links on too (server/online.ts). */
  appLinks: string | null;
  pending: boolean;
  alreadySetUp: boolean;
  product: string;
  owner: string;
  saved: OnboardingSaved;
  hermes: HermesProbe;
};

const ROLES = new Set<OnboardingRole>(["student", "business", "creator", "personal", "everything"]);
const FOCUSES = new Set<OnboardingFocus>([
  "cs", "general", "creative", "basics",
  "client-work", "finance-first", "all-business",
  "video", "social", "audio", "all-creator",
  "daily", "household", "all-personal",
  "simple", "builder",
]);
const BLOCKS = new Set<OnboardingBlock>(["pages", "office", "youtube", "school", "music", "devtools"]);
const EXPERIENCES = new Set<OnboardingExperience>(["simple", "builder"]);

const DEFAULT_FOCUS: Record<OnboardingRole, OnboardingFocus> = {
  student: "general",
  business: "all-business",
  creator: "all-creator",
  personal: "daily",
  everything: "builder",
};

const ROLE_TEXT: Record<OnboardingRole, string> = {
  student: "Student",
  business: "Business & Clients",
  creator: "Content & Media",
  personal: "Personal & Daily",
  everything: "Full Workspace",
};

const FOCUS_TEXT: Record<OnboardingFocus, string> = {
  cs: "Computer Science & Engineering",
  general: "General, Business & Humanities",
  creative: "Design, Art & Media",
  basics: "Everyday Basics",
  "client-work": "Client Projects & Portals",
  "finance-first": "Quotes, Invoices & Money",
  "all-business": "All-in-One Ops",
  video: "YouTube & Video",
  social: "Instagram & Social",
  audio: "Music & Audio",
  "all-creator": "Full Studio",
  daily: "Notes, Tasks & Daily Plan",
  household: "Home, Family & Budget",
  "all-personal": "Everything Personal",
  simple: "Simple Mode",
  builder: "Builder Mode",
};

const BLOCK_TEXT: Record<OnboardingBlock, string> = {
  pages: "Notion-style Pages & Databases",
  office: "Documents & PDF Signing",
  youtube: "Video & Lecture Library",
  school: "Canvas Classes & Assignments",
  music: "Music & Study Playlists",
  devtools: "Developer Terminal & Files",
};

function file(): string {
  return join(DATA, "onboarding.json");
}

function cleanBlocksInput(raw: unknown, fallback: OnboardingBlock[]): OnboardingBlock[] {
  if (!Array.isArray(raw)) return fallback;
  const out: OnboardingBlock[] = [];
  for (const x of raw) {
    if (typeof x === "string" && BLOCKS.has(x as OnboardingBlock) && !out.includes(x as OnboardingBlock)) {
      out.push(x as OnboardingBlock);
    }
  }
  return out;
}

/** Recommended starter blocks for any role + focus pair. */
export function defaultBlocksFor(role: OnboardingRole, focus: OnboardingFocus): OnboardingBlock[] {
  if (role === "student") {
    if (focus === "cs") return ["school", "pages", "youtube", "devtools"];
    if (focus === "creative") return ["school", "pages", "youtube", "music"];
    if (focus === "basics") return ["school", "pages", "office"];
    return ["school", "pages", "office", "youtube"];
  }
  if (role === "business") {
    if (focus === "finance-first") return ["office", "pages"];
    if (focus === "client-work") return ["pages", "office"];
    return ["pages", "office"];
  }
  if (role === "creator") {
    if (focus === "audio") return ["music", "youtube", "pages"];
    if (focus === "social") return ["pages"];
    return ["youtube", "pages"];
  }
  if (role === "personal") {
    if (focus === "household") return ["pages", "office"];
    return ["pages", "office", "youtube"];
  }
  return focus === "simple"
    ? ["pages", "office", "youtube"]
    : ["pages", "office", "youtube", "devtools"];
}

function loadSaved(): OnboardingSaved {
  try {
    const raw = JSON.parse(readFileSync(file(), "utf8"));
    const role: OnboardingRole = ROLES.has(raw?.role) ? raw.role : "everything";
    const focus: OnboardingFocus = FOCUSES.has(raw?.focus) ? raw.focus : DEFAULT_FOCUS[role];
    const blocks = cleanBlocksInput(raw?.blocks, defaultBlocksFor(role, focus));
    const experience: OnboardingExperience = EXPERIENCES.has(raw?.experience)
      ? raw.experience
      : blocks.includes("devtools") ? "builder" : "simple";
    const seededPages = Array.isArray(raw?.seededPages) ? raw.seededPages.filter((x: unknown): x is string => typeof x === "string") : undefined;
    return {
      completed: raw?.completed === true,
      completedAt: typeof raw?.completedAt === "string" ? raw.completedAt : null,
      role,
      focus,
      blocks,
      experience,
      skippedAgent: raw?.skippedAgent === true,
      ...(seededPages?.length ? { seededPages } : {}),
    };
  } catch {
    return {
      completed: false,
      completedAt: null,
      role: "everything",
      focus: "builder",
      blocks: defaultBlocksFor("everything", "builder"),
      experience: "builder",
      skippedAgent: false,
    };
  }
}

function writeSaved(next: OnboardingSaved): void {
  mkdirSync(DATA, { recursive: true });
  const target = file();
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, target);
}

/** Compact saved owner profile for server/capabilities.ts so connected AI agents tailor add-ons & help. */
export function ownerProfile(): OwnerProfileSummary | null {
  const saved = loadSaved();
  if (!saved.completed) return null;
  const blockLabels = saved.blocks.map((b) => BLOCK_TEXT[b]).join(", ");
  const roleLabel = saved.role === "student"
    ? `${FOCUS_TEXT[saved.focus]} student`
    : `${ROLE_TEXT[saved.role]} (${FOCUS_TEXT[saved.focus]})`;
  const modeNote = saved.experience === "builder"
    ? "Builder mode (comfortable with Terminal, Files, and custom add-ons)"
    : "Simple mode (prefers clean everyday UI over raw terminal/code workflows)";
  const hint = `Owner set up ${PRODUCT} for ${roleLabel} in ${modeNote}.${blockLabels ? ` Preferred starter blocks: ${blockLabels}.` : ""}`;
  return {
    role: saved.role,
    focus: saved.focus,
    experience: saved.experience,
    blocks: saved.blocks,
    hint,
  };
}

/** Read-only check of whether Hermes is installed on this host and answering locally. */
export async function probeHermes(): Promise<HermesProbe> {
  const installed = existsSync(HERMES_HOME);
  const apiBase = (config.hermes.api ?? "").trim().replace(/\/+$/, "");
  const apiConfigured = Boolean(apiBase && config.hermes.profiles.length > 0);
  const keySet = Boolean(hermesKey("default"));
  let reachable = false;
  if (apiBase) {
    try {
      const r = await fetch(`${apiBase}/health`, { signal: AbortSignal.timeout(2500) });
      reachable = r.ok;
    } catch {
      reachable = false;
    }
  }
  return {
    installed,
    apiConfigured,
    keySet,
    reachable,
    agentName: profileName("default"),
    installCommand: "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
    gatewayCommand: "hermes gateway start",
  };
}

/** Build a clean feature-switch patch for the selected role, focus & starter blocks, skipping locked/absent areas. */
export function presetFor(
  role: OnboardingRole,
  focus: OnboardingFocus,
  blocks: readonly OnboardingBlock[],
  experience: OnboardingExperience,
): Partial<Record<FeatureKey, boolean>> {
  const st = features.state();
  const blocked = new Set<FeatureKey>([...st.locked, ...st.absent]);
  const patch: Partial<Record<FeatureKey, boolean>> = {};
  const set = (k: FeatureKey, v: boolean) => { if (!blocked.has(k)) patch[k] = v; };
  const hasBlock = (b: OnboardingBlock) => blocks.includes(b);

  // Common everyday core
  set("jot", true);
  set("library", true);
  set("web", true);
  set("crew", true);
  set("notifications", true);

  if (role === "student") {
    set("projects", focus === "cs" || focus === "creative");
    set("finance", false);
    set("content", focus === "creative");
    set("studio", focus === "creative");
    set("imageTools", focus === "creative");
    set("motion", false);
    set("voice", false);
  } else if (role === "business") {
    set("projects", true);
    set("finance", true);
    set("content", false);
    set("studio", false);
  } else if (role === "creator") {
    set("projects", true);
    set("finance", false);
    set("content", true);
    set("studio", true);
    set("imageTools", true);
    set("motion", focus === "video" || focus === "all-creator");
    set("voice", focus === "video" || focus === "audio" || focus === "all-creator");
  } else if (role === "personal") {
    set("projects", false);
    set("finance", focus === "household" || focus === "all-personal");
    set("family", focus === "household" || focus === "all-personal");
    set("content", false);
    set("studio", false);
  } else {
    for (const k of ["projects", "finance", "content", "studio", "imageTools", "motion", "voice"] as FeatureKey[]) {
      set(k, true);
    }
  }

  // Starter block selections explicitly control their matching OS areas (including parent requirements: music → youtube → content)
  const wantsMusic = hasBlock("music");
  const wantsYoutube = hasBlock("youtube") || wantsMusic;
  set("pages", hasBlock("pages"));
  set("office", hasBlock("office"));
  set("school", hasBlock("school"));
  if (wantsYoutube) set("content", true);
  set("youtube", wantsYoutube);
  set("music", wantsMusic);

  const devOn = hasBlock("devtools") || experience === "builder";
  set("terminal", devOn);
  set("files", devOn);

  return patch;
}

/** Seed a clean, editable Notion-style starter Hub + Database inside Pages when chosen during setup (idempotent). */
function seedStarterPages(role: OnboardingRole, focus: OnboardingFocus): string[] {
  const existing = pages.tree().pages;
  if (existing.some((p) => p.source === "onboarding")) return [];

  const titleId = newId();
  const statusId = newId();
  const groupId = newId();
  const dueId = newId();
  const priorityId = newId();
  const optTodo = newId();
  const optDoing = newId();
  const optDone = newId();
  const optLow = newId();
  const optMed = newId();
  const optHigh = newId();

  const makeTrackerSchema = (groupLabel: string): Schema => {
    const props: Prop[] = [
      { id: titleId, name: "Name", type: "title" },
      {
        id: statusId,
        name: "Status",
        type: "status",
        options: [
          { id: optTodo, name: "To do", color: "grey" },
          { id: optDoing, name: "In progress", color: "blue" },
          { id: optDone, name: "Done", color: "green" },
        ],
      },
      { id: groupId, name: groupLabel, type: "text" },
      { id: dueId, name: "Due", type: "date" },
      {
        id: priorityId,
        name: "Priority",
        type: "select",
        options: [
          { id: optLow, name: "Low", color: "grey" },
          { id: optMed, name: "Medium", color: "yellow" },
          { id: optHigh, name: "High", color: "red" },
        ],
      },
    ];
    return {
      props,
      views: [
        { id: newId(), name: "Table", type: "table" },
        { id: newId(), name: "Board", type: "board", group: statusId },
      ],
    };
  };

  let hubTitle = "Home Base";
  let hubIcon = "🧭";
  let hubMd = "";
  let dbTitle = "Action Tracker";
  let dbIcon = "📋";
  let groupLabel = "Area";
  let starterRows: { title: string; group: string; status: string; priority: string }[] = [];

  if (role === "student") {
    hubTitle = focus === "cs" ? "CS Semester Hub" : "Semester Hub";
    hubIcon = focus === "cs" ? "💻" : "🎓";
    dbTitle = focus === "cs" ? "Assignments & Labs" : "Classes & Assignments";
    dbIcon = "📚";
    groupLabel = "Course";
    const extraBullets = focus === "cs"
      ? [
          "- [ ] Link your course repos or project folders in **Projects**",
          "- [ ] Open **Terminal** (`⌘J`) whenever you need a quick shell",
          "- [ ] Save lecture videos in **YouTube** to search their transcripts later",
        ]
      : focus === "creative"
        ? [
            "- [ ] Drop reference visuals and portfolios into **Library**",
            "- [ ] Use **Studio** for graphics, mockups, and mood boards",
            "- [ ] Import any existing Notion pages via **Pages → Import**",
          ]
        : [
            "- [ ] Connect your Canvas calendar in **Settings → School** (optional)",
            "- [ ] Import existing Notion notes anytime via **Pages → Import**",
            "- [ ] Use **Jot** (`⌘⇧J`) for quick reminders between classes",
          ];
    hubMd = [
      `## Welcome to your ${hubTitle}`,
      "Click any line to edit, type `/` to add headings, checklists, callouts, code blocks, or tables, or ask your AI agent to customize these blocks for you.",
      "## First week checklist",
      ...extraBullets,
      "## Quick links & class notes",
      "- Add a sub-page for each class, exam review, or lab write-up.",
    ].join("\n");
    starterRows = focus === "cs"
      ? [
          { title: "Set up dev environment & GitHub SSH", group: "CS 101", status: optTodo, priority: optHigh },
          { title: "Lab 1 — Starter notebook & write-up", group: "CS 101", status: optDoing, priority: optMed },
        ]
      : [
          { title: "Add syllabus due dates for this term", group: "General", status: optTodo, priority: optHigh },
          { title: "Week 1 reading notes", group: "Course 1", status: optDoing, priority: optMed },
        ];
  } else if (role === "business") {
    hubTitle = "Operations Hub";
    hubIcon = "💼";
    dbTitle = "Client & Work Tracker";
    dbIcon = "🗂️";
    groupLabel = "Client";
    hubMd = [
      "## Welcome to your Operations Hub",
      "Edit any block below, type `/` to add tables, checklists, or SOPs, or import existing Notion exports via **Pages → Import**.",
      "## Getting started",
      "- [ ] Create your first client workspace in **Projects**",
      "- [ ] Draft a quote or invoice inside **Finance**",
      "- [ ] Share read-only project updates with clients via a project share link",
    ].join("\n");
    starterRows = [
      { title: "Set up first client workspace", group: "Internal", status: optTodo, priority: optHigh },
      { title: "Add standard invoice & quote terms", group: "Finance", status: optDoing, priority: optMed },
    ];
  } else if (role === "creator") {
    hubTitle = "Content Hub";
    hubIcon = "🎬";
    dbTitle = "Content Calendar";
    dbIcon = "🗓️";
    groupLabel = "Channel";
    hubMd = [
      "## Welcome to your Content Hub",
      "Capture hooks, scripts, and series ideas here. Type `/` to add blocks, or drop media into **Library**.",
      "## Studio checklist",
      "- [ ] Save reference videos into **Library** with transcripts",
      "- [ ] Draft your next post or script in **Content**",
      "- [ ] Customize the **Content Calendar** views below (Table or Board)",
    ].join("\n");
    starterRows = [
      { title: "Brainstorm 5 hook ideas", group: "YouTube", status: optTodo, priority: optHigh },
      { title: "Plan next carousel post", group: "Instagram", status: optDoing, priority: optMed },
    ];
  } else {
    hubTitle = "Home Base";
    hubIcon = "🧭";
    dbTitle = "Personal Tracker";
    dbIcon = "✅";
    groupLabel = "Area";
    hubMd = [
      "## Welcome to your Home Base",
      "Everything stays private on your own machine. Type `/` to add checklists, callouts, or nested pages, or import from Notion anytime.",
      "## Quick start",
      "- [ ] Press `⌘⇧J` anytime to jot a quick note or reminder",
      "- [ ] Customize your sidebar order in **Settings → Sidebar**",
      "- [ ] Ask your connected Hermes agent to help organize or build custom blocks",
    ].join("\n");
    starterRows = [
      { title: "Organize this week's top 3 priorities", group: "Personal", status: optTodo, priority: optHigh },
    ];
  }

  const hub = pages.create({
    title: hubTitle,
    icon: hubIcon,
    body: markdownBlocks(hubMd, () => null, { skipTitle: false }).blocks,
    source: "onboarding",
  });
  const db = pages.create({
    kind: "db",
    parent: hub.id,
    title: dbTitle,
    icon: dbIcon,
    schema: makeTrackerSchema(groupLabel),
    source: "onboarding",
  });
  for (const row of starterRows) {
    pages.createRow(db.id, {
      title: row.title,
      values: {
        [statusId]: row.status,
        [groupId]: row.group,
        [priorityId]: row.priority,
      },
    });
  }
  return [hub.id, db.id];
}

export async function status(): Promise<OnboardingStatus> {
  const saved = loadSaved();
  const hermes = await probeHermes();
  const stock = isStock(config.instance);
  const alreadySetUp = saved.completed || stock || !(config.onboarding.auto || config.onboarding.start);
  const pending = !alreadySetUp && config.onboarding.auto;
  const start = !alreadySetUp && config.onboarding.start;
  const {absent,locked}=features.state();
  const canMessage=!absent.includes("messages") && (!locked.includes("messages") || features.on("messages"));
  return { pending, start, alreadySetUp, product: PRODUCT, owner: OWNER, saved, hermes, canMessage, relayReady:!!process.env.BWOS_MESSAGES_RELAY, appLinks: online.bringsLinks() };
}

export async function complete(input: unknown): Promise<
  | { ok: true; status: OnboardingStatus; features: ReturnType<typeof features.state>; seededPages: string[] }
  | { ok: false; code: number; error: string }
> {
  const raw = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const role = ROLES.has(raw.role as OnboardingRole) ? (raw.role as OnboardingRole) : null;
  if (!role) return { ok: false, code: 400, error: "Pick what you are using this OS for." };

  const focus: OnboardingFocus = FOCUSES.has(raw.focus as OnboardingFocus)
    ? (raw.focus as OnboardingFocus)
    : DEFAULT_FOCUS[role];
  const blocks = cleanBlocksInput(raw.blocks, defaultBlocksFor(role, focus));
  const experience: OnboardingExperience = EXPERIENCES.has(raw.experience as OnboardingExperience)
    ? (raw.experience as OnboardingExperience)
    : blocks.includes("devtools") || focus === "builder" || focus === "cs"
      ? "builder"
      : "simple";

  const cur = loadSaved();
  const defaultApply = !cur.completed && !isStock(config.instance) && config.onboarding.auto;
  const shouldApply = typeof raw.applyFeatures === "boolean" ? raw.applyFeatures : defaultApply;

  // Only first-run setup chooses a network. Replaying the walkthrough never re-lists an owner.
  // (Messages locked on by the config is offered too, so it's taken here: the same rule as `canMessage` above.)
  if (defaultApply && !features.absentAreas().includes("messages") && (!features.state().locked.includes("messages") || features.on("messages"))) {
    const messaging = raw.messaging as Record<string, unknown> | undefined;
    const mode = messaging?.mode ?? "local";
    if (mode !== "local" && mode !== "private" && mode !== "public")
      return {ok:false,code:400,error:"Choose who can find you in Messages."};
    if (!features.on("messages")) features.set({messages:true});
    const messages = await import("./messages.ts");
    if (mode !== "local") {
      await messages.configureNetwork({mode,handle:messaging?.handle,offlineSearch:messaging?.offlineSearch === true,appLinks:messaging?.appLinks,presence:false,lastSeen:false,joinCode:messaging?.joinCode});
    }
    messages.overview(); // generate the local identity without contacting a service
  }

  let seededPages: string[] = [];
  if (shouldApply) {
    const patch = presetFor(role, focus, blocks, experience);
    // saved like Settings → Features: refused (and the walkthrough left open) while a Catalog change holds the switches
    if (Object.keys(patch).length > 0) {
      try {
        features.set(patch);
      } catch (e) {
        if (e instanceof DataBusy) return { ok: false, code: 409, error: e.message };
        throw e;
      }
    }
    if (blocks.includes("pages") && features.on("pages")) {
      try {
        seededPages = seedStarterPages(role, focus);
      } catch {
        seededPages = [];
      }
    }
  }

  writeSaved({
    completed: true,
    completedAt: new Date().toISOString(),
    role,
    focus,
    blocks,
    experience,
    skippedAgent: raw.skippedAgent === true,
    ...(seededPages.length ? { seededPages } : cur.seededPages ? { seededPages: cur.seededPages } : {}),
  });

  return { ok: true, status: await status(), features: features.state(), seededPages };
}

export async function skip(): Promise<OnboardingStatus> {
  const cur = loadSaved();
  writeSaved({
    ...cur,
    completed: true,
    completedAt: cur.completedAt ?? new Date().toISOString(),
  });
  return status();
}
