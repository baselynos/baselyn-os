// Shared area scopes, presets and types for Scoped AI Access (Settings -> AI access, server/ai-access.ts,
// server/mcp-http.ts) and Multi-AI Memory (server/memory.ts, src/views/memory.tsx). Pure: no DOM, no Node.

export type AiScope =
  | "memory"
  | "projects"
  | "finance"
  | "jot"
  | "library"
  | "content"
  | "office"
  | "pages"
  | "sites"
  | "crew"
  | "school"
  | "family";

export type AiAccessMode = "read" | "write";

export type AiScopeDef = {
  id: AiScope;
  label: string;
  description: string;
  sensitive?: boolean;
};

export const AI_SCOPES: readonly AiScopeDef[] = [
  { id: "memory", label: "Memory", description: "Read and save shared Markdown notes broken down by AI." },
  { id: "projects", label: "Projects", description: "Project briefs, tasks, decisions, links, builds, and checklists." },
  { id: "finance", label: "Finance", description: "Account balances, transactions, bills, monthly plan, invoices, and quotes." },
  { id: "jot", label: "Jot", description: "Quick notes, tasks, and reminders." },
  { id: "library", label: "Library", description: "Shared files, folders, and tags." },
  { id: "content", label: "Content & Studio", description: "Video scripts, ideas, Instagram, X, YouTube, Motion, Voice, Songs, and Images." },
  { id: "office", label: "Office & PDFs", description: "Read and fill PDF forms." },
  { id: "pages", label: "Pages", description: "Structured notes, tables, and databases." },
  { id: "sites", label: "Web directory", description: "Self-hosted sites and web links." },
  { id: "crew", label: "Crew & channels", description: "Crew sessions, channels, asks, and overnight review." },
  { id: "school", label: "School", description: "Classes and assignments." },
  { id: "family", label: "Family & household", description: "Family calendar, outing ideas, and wishes. Keep off for outside AIs.", sensitive: true },
] as const;

export const AI_SCOPE_IDS: readonly AiScope[] = AI_SCOPES.map((s) => s.id);
const SCOPE_SET = new Set<string>(AI_SCOPE_IDS);
export const isAiScope = (v: unknown): v is AiScope => typeof v === "string" && SCOPE_SET.has(v);

export type AiAccessPreset = {
  id: string;
  label: string;
  hint: string;
  scopes: AiScope[];
  mode: AiAccessMode;
};

export const AI_ACCESS_PRESETS: readonly AiAccessPreset[] = [
  {
    id: "finance-read",
    label: "Finance only (read-only)",
    hint: "Balances, spending, bills, and monthly plan — cannot change anything or see other areas.",
    scopes: ["finance"],
    mode: "read",
  },
  {
    id: "projects-memory",
    label: "Projects & Memory",
    hint: "Great for Claude, Codex, or Grok helping with projects and shared notes.",
    scopes: ["projects", "memory"],
    mode: "write",
  },
  {
    id: "memory-jot",
    label: "Memory & Jot",
    hint: "Lightweight personal assistant for notes, reminders, and shared memory.",
    scopes: ["memory", "jot"],
    mode: "write",
  },
  {
    id: "work-read",
    label: "Work overview (read-only)",
    hint: "Read Projects, Memory, Jot, Library, and Web without writing.",
    scopes: ["projects", "memory", "jot", "library", "sites"],
    mode: "read",
  },
];

export type AiConnection = {
  id: string;
  name: string;
  agent: string;
  scopes: AiScope[];
  mode: AiAccessMode;
  enabled: boolean;
  hasKey: boolean;
  oauthClients: number;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
};

export type AiAccessListPayload = {
  connections: AiConnection[];
  scopes: readonly AiScopeDef[];
  presets: readonly AiAccessPreset[];
  mcpUrl: string;
  publicMcpUrl: string | null;
  authOn: boolean;
  max: number;
};

// ── Multi-AI Memory shared types ─────────────────────────
export type MemoryKind = "note" | "fact" | "decision" | "handoff";
export const MEMORY_KINDS: readonly MemoryKind[] = ["fact", "decision", "note", "handoff"];
export const isMemoryKind = (v: unknown): v is MemoryKind => typeof v === "string" && (MEMORY_KINDS as readonly string[]).includes(v);

export type MemorySummary = {
  id: string;
  title: string;
  ai: string;
  model: string | null;
  effort: string | null;
  kind: MemoryKind;
  project: string | null;
  tags: string[];
  pinned: boolean;
  archived: boolean;
  date: string;
  updatedAt: string;
  relPath: string;
  excerpt: string;
};

export type MemoryNote = MemorySummary & {
  body: string;
};

export type MemoryAiBucket = {
  ai: string;
  count: number;
  latestAt: string;
};
