// Per-AI Scoped Access (server/ai-access.ts): lets the owner grant named external or local AIs (Athena, Grok,
// ChatGPT, Claude, custom workflows) access to ONLY the specific OS areas they pick (e.g. Finance-only, Projects &
// Memory, never Family unless explicitly opted in), in Read-only or Read & add mode.
//
// Security invariants:
// - Every scoped connection has an IMMUTABLE, namespaced security identity (`ai:<id>`), completely separate from
//   owner ("bruce") and crew identities ("mira", "claude", etc.). Editing the display name never changes ownership.
// - Scoped/OAuth authorization uses an EXPLICIT (method, route) allowlist built from the registered action catalog,
//   never broad namespace prefixes (so legacy routes like PATCH /os/api/agent/invoices/:ref or unreviewed addon routes
//   fail closed for scoped callers).
// - Store lives in a dedicated mode-700 folder (data/ai-access/connections.json, mode 600), blocked from Files/Preview.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./config.ts";
import { AI_SCOPES, isAiScope, type AiAccessMode, type AiConnection, type AiScope } from "../src/lib/ai-scopes.ts";
import type { Action } from "./agent-routes.ts";

export const STORE_DIR = join(DATA, "ai-access");
const FILE = join(STORE_DIR, "connections.json");
export const MAX_CONNECTIONS = 40;
const KEY_PREFIX = "bwm_";
const fail = (code: number, message: string) => Object.assign(new Error(message), { code });

type Stored = {
  id: string;
  name: string;
  agent: string; // immutable namespaced identity `ai:<id>`
  scopes: AiScope[];
  mode: AiAccessMode;
  enabled: boolean;
  keyHash: string | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
};

export type AiGrant =
  | { kind: "env" | "computer"; id: null; agent: string; label: string; scopes: null; mode: "write"; resource: null }
  | { kind: "scoped" | "oauth"; id: string; agent: string; label: string; scopes: readonly AiScope[]; mode: AiAccessMode; resource: string | null };

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

let rows: Stored[] = load();
function load(): Stored[] {
  if (!existsSync(FILE)) return [];
  try {
    const raw = JSON.parse(readFileSync(FILE, "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw.filter((r): r is Stored =>
      !!r && typeof r.id === "string" && typeof r.name === "string"
      && Array.isArray(r.scopes) && (r.mode === "read" || r.mode === "write") && typeof r.enabled === "boolean",
    ).map((r) => ({ ...r, agent: `ai:${r.id}` }));
  } catch {
    return [];
  }
}

function save(nextRows: Stored[] = rows) {
  mkdirSync(STORE_DIR, { recursive: true, mode: 0o700 });
  chmodSync(STORE_DIR, 0o700);
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(nextRows, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, FILE);
}

const revokeListeners = new Set<(connectionId: string) => void>();
let oauthCountOf: (connectionId: string) => number = () => 0;
export function onRevoke(fn: (connectionId: string) => void) { revokeListeners.add(fn); }
export function setOauthCounter(fn: (connectionId: string) => number) { oauthCountOf = fn; }

function notifyRevoked(id: string) {
  for (const fn of revokeListeners) {
    try { fn(id); } catch { /* listener failure never blocks revocation */ }
  }
}

function toPublic(r: Stored): AiConnection {
  return {
    id: r.id,
    name: r.name,
    agent: r.agent,
    scopes: [...r.scopes],
    mode: r.mode,
    enabled: r.enabled,
    hasKey: !!r.keyHash,
    oauthClients: oauthCountOf(r.id),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    lastUsedAt: r.lastUsedAt,
  };
}

function cleanName(raw: unknown): string {
  const s = typeof raw === "string" ? raw.replace(/[\r\n\t]+/g, " ").trim() : "";
  if (!s) throw fail(400, "Give this AI connection a name.");
  if (s.length > 60) throw fail(400, "Name is too long (60 characters max).");
  return s;
}

function cleanScopes(raw: unknown): AiScope[] {
  if (!Array.isArray(raw)) throw fail(400, "Pick at least one area for this AI.");
  const out: AiScope[] = [];
  const seen = new Set<AiScope>();
  for (const item of raw) {
    if (!isAiScope(item)) throw fail(400, `Unknown area scope: ${String(item)}`);
    if (!seen.has(item)) { seen.add(item); out.push(item); }
  }
  if (!out.length) throw fail(400, "Pick at least one area for this AI.");
  return out;
}

function cleanMode(raw: unknown): AiAccessMode {
  if (raw === "read" || raw === "write") return raw;
  throw fail(400, 'Access level must be "read" or "write".');
}

function mintKey(): { key: string; hash: string } {
  const key = `${KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { key, hash: sha(key) };
}

export function list(): AiConnection[] {
  return rows.map(toPublic);
}

export function get(id: string): AiConnection | null {
  const hit = rows.find((r) => r.id === id);
  return hit ? toPublic(hit) : null;
}

let usedSavedAt = 0;
function touchUsed(hit: Stored) {
  hit.lastUsedAt = new Date().toISOString();
  if (Date.now() - usedSavedAt > 60_000) {
    usedSavedAt = Date.now();
    try { save(); } catch {}
  }
}

export function grantForId(
  id: string,
  kind: "scoped" | "oauth" = "oauth",
  opts: { recordUse?: boolean; ceilingScopes?: readonly AiScope[]; ceilingMode?: AiAccessMode; resource?: string | null } = {},
): AiGrant | null {
  const hit = rows.find((r) => r.id === id && r.enabled);
  if (!hit) return null;
  let scopes: AiScope[] = [...hit.scopes];
  if (opts.ceilingScopes) {
    const ceil = new Set(opts.ceilingScopes);
    scopes = scopes.filter((s) => ceil.has(s));
    if (!scopes.length) return null;
  }
  const mode: AiAccessMode = hit.mode === "read" || opts.ceilingMode === "read" ? "read" : "write";
  if (opts.recordUse !== false) touchUsed(hit);
  return { kind, id: hit.id, agent: hit.agent, label: hit.name, scopes, mode, resource: opts.resource ?? null };
}

export function create(input: { name?: unknown; scopes?: unknown; mode?: unknown; issueKey?: boolean }): { connection: AiConnection; key: string | null } {
  if (rows.length >= MAX_CONNECTIONS) throw fail(400, `Up to ${MAX_CONNECTIONS} AI connections are supported.`);
  const name = cleanName(input.name);
  const scopes = cleanScopes(input.scopes);
  const mode = cleanMode(input.mode ?? "read");
  const now = new Date().toISOString();
  const minted = input.issueKey === false ? null : mintKey();
  const id = `ai_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const row: Stored = {
    id,
    name,
    agent: `ai:${id}`, // immutable security identity
    scopes,
    mode,
    enabled: true,
    keyHash: minted ? minted.hash : null,
    createdAt: now,
    updatedAt: now,
    lastUsedAt: null,
  };
  const next = [...rows, row];
  save(next);
  rows = next;
  return { connection: toPublic(row), key: minted?.key ?? null };
}

/** Validates complete replacement before persisting, then swaps live state atomically. */
export function update(id: string, patch: { name?: unknown; scopes?: unknown; mode?: unknown; enabled?: unknown }): AiConnection {
  const idx = rows.findIndex((r) => r.id === id);
  if (idx < 0) throw fail(404, "AI connection not found.");
  const cur = rows[idx];
  if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") {
    throw fail(400, "enabled must be true or false.");
  }
  const candidate: Stored = {
    ...cur,
    name: patch.name !== undefined ? cleanName(patch.name) : cur.name,
    scopes: patch.scopes !== undefined ? cleanScopes(patch.scopes) : [...cur.scopes],
    mode: patch.mode !== undefined ? cleanMode(patch.mode) : cur.mode,
    enabled: patch.enabled !== undefined ? patch.enabled : cur.enabled,
    updatedAt: new Date().toISOString(),
  };
  const next = rows.slice();
  next[idx] = candidate;
  save(next);
  rows = next;
  if (cur.enabled && !candidate.enabled) notifyRevoked(candidate.id);
  return toPublic(candidate);
}

export function rotateKey(id: string): { connection: AiConnection; key: string } {
  const idx = rows.findIndex((r) => r.id === id);
  if (idx < 0) throw fail(404, "AI connection not found.");
  const { key, hash } = mintKey();
  const candidate: Stored = { ...rows[idx], keyHash: hash, updatedAt: new Date().toISOString() };
  const next = rows.slice();
  next[idx] = candidate;
  save(next);
  rows = next;
  return { connection: toPublic(candidate), key };
}

export function remove(id: string): { ok: true; id: string } {
  const idx = rows.findIndex((r) => r.id === id);
  if (idx < 0) throw fail(404, "AI connection not found.");
  const next = rows.slice();
  next.splice(idx, 1);
  save(next);
  rows = next;
  notifyRevoked(id);
  return { ok: true, id };
}

export function isScopedKey(token: string): boolean {
  return token.startsWith(KEY_PREFIX);
}

export function grantForKey(token: string, recordUse = true): AiGrant | null {
  if (!token.startsWith(KEY_PREFIX) || token.length < 40 || !rows.length) return null;
  const h = sha(token);
  const hit = rows.find((r) => r.enabled && r.keyHash && same(r.keyHash, h));
  if (!hit) return null;
  if (recordUse) touchUsed(hit);
  return { kind: "scoped", id: hit.id, agent: hit.agent, label: hit.name, scopes: [...hit.scopes], mode: hit.mode, resource: null };
}

// ── Explicit (method, route) scope registry (fail-closed) ──
export type ScopeBucket = AiScope | "always" | "meta";

// Actions/routes that stay strictly env/crew-only (never offered or granted to scoped/OAuth AIs).
const ENV_ONLY_ACTIONS = new Set([
  "family.note",
  "family.kitchen",
  "secrets.ask",
  "secrets.close",
  "secrets.list",
  "health",
  "updates.status",
  "docs.list",
  "docs.get",
  "usage.save",
  "browser.status",
  "browser.open",
  "browser.tabs",
  "browser.read",
  "browser.screenshot",
  "browser.close",
]);

const ENV_ONLY_ROUTES: RegExp[] = [
  /^\/os\/api\/agent\/family\/(notes?|kitchen)(\/|$)/,
  /^\/os\/api\/agent\/secrets(\/|$)/,
  /^\/os\/api\/agent\/browser(\/|$)/,
  /^\/os\/api\/agent\/usage(\/|$)/,
  /^\/os\/api\/agent\/(health|updates|docs(\/|$))/,
  // Artifacts (server/artifacts.ts): pages that run on the owner's screens, and what was done in them, are made and read by
  // the owner's own crew only
  /^\/os\/api\/agent\/artifacts(\/|$)/,
];

// Explicit action-name prefix / path -> scope mapping for registered CATALOG actions only.
const ACTION_PATH_SCOPES: [RegExp, ScopeBucket][] = [
  [/^\/os\/api\/agent\/(whoami|actions)$/, "always"],
  [/^\/os\/api\/agent\/capabilities$/, "meta"],
  [/^\/os\/api\/agent\/memory(\/|$)/, "memory"],
  [/^\/os\/api\/agent\/(projects|checks)(\/|$)/, "projects"],
  [/^\/os\/api\/agent\/(finance|invoices|quotes)(\/|$)/, "finance"],
  [/^\/os\/api\/agent\/jot(\/|$)/, "jot"],
  [/^\/os\/api\/agent\/library(\/|$)/, "library"],
  [/^\/os\/api\/agent\/(content|ig|youtube|music|motion|songs|images|image-tools|voice|comment-desk)(\/|$)/, "content"],
  [/^\/os\/api\/agent\/pdf(\/|$)/, "office"],
  [/^\/os\/api\/agent\/pages(\/|$)/, "pages"],
  [/^\/os\/api\/agent\/sites(\/|$)/, "sites"],
  [/^\/os\/api\/agent\/(crew|asks|channels|review|gov)(\/|$)/, "crew"],
  [/^\/os\/api\/agent\/school(\/|$)/, "school"],
  [/^\/os\/api\/agent\/family(\/|$)/, "family"],
];

export function scopeOfAction(action: Pick<Action, "name" | "path">): ScopeBucket | null {
  if (ENV_ONLY_ACTIONS.has(action.name)) return null;
  const sample = action.path.replace(/:[a-zA-Z0-9_]+/g, "x");
  for (const re of ENV_ONLY_ROUTES) if (re.test(sample)) return null;
  for (const [re, scope] of ACTION_PATH_SCOPES) if (re.test(sample)) return scope;
  return null;
}

type ExplicitRouteRule = { method: string; re: RegExp; bucket: ScopeBucket };
let explicitRules: ExplicitRouteRule[] = [
  { method: "GET", re: /^\/os\/api\/agent\/actions$/, bucket: "always" },
];

/** Register exact (method, route) rules from the vetted CATALOG so legacy/unreviewed routes fail closed for scoped grants. */
export function syncScopedRoutes(actions: readonly Action[]) {
  const built: ExplicitRouteRule[] = [
    { method: "GET", re: /^\/os\/api\/agent\/actions$/, bucket: "always" },
  ];
  for (const a of actions) {
    const bucket = scopeOfAction(a);
    if (!bucket) continue;
    const re = new RegExp(`^${a.path.replace(/:[a-zA-Z0-9_]+/g, "[^/]+")}$`);
    built.push({ method: a.method, re, bucket });
  }
  explicitRules = built;
}

/** Which OS FeatureKey areas belong under each AiScope (used to filter `capabilities` for scoped grants). */
const FEATURE_TO_SCOPE: Record<string, AiScope> = {
  memory: "memory",
  projects: "projects",
  projectRepoInvites: "projects",
  projectAi: "projects",
  securityCheck: "projects",
  finance: "finance",
  jot: "jot",
  library: "library",
  content: "content",
  youtube: "content",
  music: "content",
  studio: "content",
  googleImages: "content",
  imageTools: "content",
  motion: "content",
  voice: "content",
  songs: "content",
  video: "content",
  commentDesk: "content",
  igPost: "content",
  office: "office",
  pages: "pages",
  web: "sites",
  crew: "crew",
  rooms: "crew",
  channels: "crew",
  crewSearch: "crew",
  approvals: "crew",
  schedules: "crew",
  review: "crew",
  skills: "crew",
  gov: "crew",
  leads: "crew",
  phone: "crew",
  missions: "crew",
  school: "school",
  family: "family",
  kitchen: "family",
};

export function featureAllowedForGrant(featureId: string, grant: AiGrant | null): boolean {
  if (!grant || grant.scopes === null) return true;
  const scope = FEATURE_TO_SCOPE[featureId];
  return !!scope && grant.scopes.includes(scope);
}

/** Finance read-only agent routes (`/os/api/agent/finance/*`) require an explicit Finance-scoped grant (never legacy full keys automatically). */
export const isScopedFinanceRead = (pathname: string) => /^\/os\/api\/agent\/finance(\/|$)/.test(pathname);

export function grantAllows(grant: AiGrant | null, method: string, pathname: string): boolean {
  if (!grant) return false;
  const m = method.toUpperCase();
  const isRead = m === "GET" || m === "HEAD";
  // New Finance read-only agent routes are ONLY for explicit Finance-scoped connections (never auto-granted to legacy env/computer keys),
  // AND still go through the exact vetted route registry below (no prefix bypass).
  if (isScopedFinanceRead(pathname) && (grant.scopes === null || !isRead)) return false;
  if (grant.scopes === null) return true; // existing env agent keys & connected computers keep full legacy access
  if (!isRead && grant.mode === "read") return false;
  for (const re of ENV_ONLY_ROUTES) if (re.test(pathname)) return false;
  const effectiveMethod = m === "HEAD" ? "GET" : m;
  for (const rule of explicitRules) {
    if (rule.method !== effectiveMethod || !rule.re.test(pathname)) continue;
    if (rule.bucket === "always") return true;
    if (rule.bucket === "meta") return isRead;
    return grant.scopes.includes(rule.bucket);
  }
  return false; // fail closed on every legacy or unreviewed route
}

export function grantAllowsAction(grant: AiGrant | null, action: Action): boolean {
  if (!grant) return false;
  if (isScopedFinanceRead(action.path)) {
    return grant.scopes !== null && grant.scopes.includes("finance") && action.method === "GET";
  }
  if (grant.scopes === null) return true;
  if (action.method !== "GET" && grant.mode === "read") return false;
  const bucket = scopeOfAction(action);
  if (!bucket) return false;
  if (bucket === "always") return true;
  if (bucket === "meta") return action.method === "GET";
  return grant.scopes.includes(bucket);
}

export function describeGrant(grant: AiGrant): { kind: string; mode: AiAccessMode; scopes: AiScope[] | "all"; label: string } {
  return {
    kind: grant.kind,
    mode: grant.mode,
    scopes: grant.scopes === null ? "all" : [...grant.scopes],
    label: grant.label,
  };
}

export { AI_SCOPES };
