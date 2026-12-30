// OAuth 2.1 Authorization Server for Remote MCP (server/mcp-oauth.ts):
// Lets ChatGPT (Remote MCP Connectors / Apps SDK), Claude.ai, Grok, and any MCP OAuth 2.1 client connect safely
// to this OS with explicit owner consent and per-AI area scopes (server/ai-access.ts).
//
// Security invariants:
// - PKCE S256 is mandatory on every authorization_code grant.
// - OAuth consent is bound to exact Origin + same-origin Sec-Fetch-Site AND a short-lived HttpOnly browser transaction
//   cookie (bwos_oauth_tx) whenever approving with an existing owner cookie; if that cookie is absent (e.g., on the
//   public MCP bridge where Caddy strips cookies), fresh owner password verification is mandatory.
// - Existing connections are NEVER displayed on GET /os/oauth/authorize unless the owner is already authenticated.
// - Every token family carries a consent-time permission ceiling (approvedScopes, approvedMode, resource, issuer);
//   widening a connection never widens previously issued OAuth tokens, and OAuth tokens work ONLY on their bound MCP
//   resource (never on direct /os/api/agent/* REST routes).
// - Consumed refresh token hashes stay bound to their active family until expiry/revocation so replay detection can
//   never be silently evicted by unrelated clients.
// - Pending consent maps and DCR registrations are bounded per-client and globally; active clients are never evicted.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { config } from "./config.ts";
import { PRODUCT, OWNER } from "./instance.ts";
import * as people from "./people.ts";
import * as aiAccess from "./ai-access.ts";
import * as financeLock from "./finance-lock.ts";
import { hostOf, hostText } from "./host-name.ts";
import { AI_SCOPES, AI_SCOPE_IDS, isAiScope, type AiAccessMode, type AiScope } from "../src/lib/ai-scopes.ts";

const FILE = join(aiAccess.STORE_DIR, "oauth.json");
const ACCESS_PREFIX = "bwo_";
const REFRESH_PREFIX = "bwr_";
const TX_COOKIE = "bwos_oauth_tx";
const ACCESS_TTL_MS = 60 * 60_000; // 1 hour
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000; // 30 days
const CODE_TTL_MS = 5 * 60_000; // 5 minutes
const CSRF_TTL_MS = 15 * 60_000; // 15 minutes
const MAX_CLIENTS = 64;
const MAX_FAMILIES = 128;
const MAX_ROTATIONS_PER_FAMILY = 200;
const FAMILY_ABSOLUTE_TTL_MS = 90 * 24 * 60 * 60 * 1000; // hard 90-day ceiling per OAuth grant
const MAX_PENDING_GLOBAL = 128;
const MAX_PENDING_PER_CLIENT = 8;
const MAX_STATE_LEN = 512;

type RegisteredClient = {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  createdAt: string;
  lastUsedAt: string | null;
};

type TokenFamily = {
  familyId: string;
  clientId: string;
  connectionId: string;
  issuer: string;
  resource: string;
  approvedScopes: AiScope[];
  approvedMode: AiAccessMode;
  activeAccessHash: string;
  accessExpiresAt: number;
  activeRefreshHash: string;
  refreshExpiresAt: number;
  spentRefreshHashes: string[]; // retained for full family lifetime for replay detection
  createdAt: string;
};

type OAuthState = {
  clients: RegisteredClient[];
  families: TokenFamily[];
};

type AuthCode = {
  hash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  connectionId: string;
  issuer: string;
  resource: string;
  approvedScopes: AiScope[];
  approvedMode: AiAccessMode;
  expiresAt: number;
};

type CsrfPending = {
  nonce: string;
  txHash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  resource: string;
  issuer: string;
  existingSnapshots: Record<string, { scopes: AiScope[]; mode: AiAccessMode }>;
  expiresAt: number;
};

const shaHex = (v: string) => createHash("sha256").update(v).digest("hex");
const shaB64u = (v: string) => createHash("sha256").update(v).digest("base64url");
const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

function htmlEsc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

// ── Persistent store (clients & token families, mode 600 inside mode-700 ai-access dir) ─
let store: OAuthState = load();
function load(): OAuthState {
  if (!existsSync(FILE)) return { clients: [], families: [] };
  try {
    const raw = JSON.parse(readFileSync(FILE, "utf8"));
    return {
      clients: Array.isArray(raw?.clients) ? raw.clients : [],
      families: Array.isArray(raw?.families) ? raw.families : [],
    };
  } catch {
    return { clients: [], families: [] };
  }
}

function pruneExpired() {
  const now = Date.now();
  store.families = store.families.filter((f) => f.refreshExpiresAt > now);
}

function save() {
  pruneExpired();
  mkdirSync(aiAccess.STORE_DIR, { recursive: true, mode: 0o700 });
  chmodSync(aiAccess.STORE_DIR, 0o700);
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, FILE);
}

const pendingCodes = new Map<string, AuthCode>();
const pendingCsrf = new Map<string, CsrfPending>();

// Per-source + global rate limits (never lets one public attacker globally lock out the owner on a local session).
const regBySource = new Map<string, number[]>();
const regGlobal: number[] = [];
const pwFailsBySource = new Map<string, number[]>();
const pwFailsGlobal: number[] = [];

function clientSource(req: IncomingMessage): string {
  return req.socket?.remoteAddress ?? "unknown";
}

function hitWithin(list: number[], max: number, windowMs: number): boolean {
  const cutoff = Date.now() - windowMs;
  while (list.length && list[0] < cutoff) list.shift();
  return list.length >= max;
}

function recordHit(map: Map<string, number[]>, key: string, globalList: number[]) {
  const now = Date.now();
  const arr = map.get(key) ?? [];
  arr.push(now);
  map.set(key, arr);
  if (map.size > 512) {
    const first = map.keys().next().value;
    if (first !== undefined) map.delete(first);
  }
  globalList.push(now);
}

function pruneOldestExpired<T extends { expiresAt: number }>(map: Map<string, T>) {
  const now = Date.now();
  for (const [k, v] of map) {
    if (v.expiresAt > now) break; // Map preserves insertion order; stop at first unexpired entry (O(expired))
    map.delete(k);
  }
}

aiAccess.onRevoke((connectionId) => {
  const before = store.families.length;
  store.families = store.families.filter((f) => f.connectionId !== connectionId);
  for (const [k, c] of pendingCodes) if (c.connectionId === connectionId) pendingCodes.delete(k);
  if (store.families.length !== before) save();
});

aiAccess.setOauthCounter((connectionId) => {
  const now = Date.now();
  const clients = new Set<string>();
  for (const f of store.families) if (f.connectionId === connectionId && f.refreshExpiresAt > now) clients.add(f.clientId);
  return clients.size;
});

// ── Public origin & canonical resource helpers ───────────
export function publicOriginOf(req: IncomingMessage): string {
  const reqHost = hostOf(req);
  if (config.mcp.publicUrl && reqHost && reqHost === hostText(new URL(config.mcp.publicUrl).host)) {
    return config.mcp.publicUrl;
  }
  const host = String(req.headers.host ?? `127.0.0.1:${config.port}`).trim();
  const isLoop = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host);
  const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim().toLowerCase();
  const scheme = proto === "https" ? "https" : isLoop ? "http" : "https";
  return `${scheme}://${host}`;
}

export function isOAuthPath(pathname: string): boolean {
  return pathname === "/.well-known/oauth-protected-resource"
    || pathname === "/.well-known/oauth-protected-resource/mcp"
    || pathname === "/.well-known/oauth-protected-resource/os/mcp"
    || pathname === "/.well-known/oauth-authorization-server"
    || pathname === "/os/oauth/register"
    || pathname === "/os/oauth/authorize"
    || pathname === "/os/oauth/token";
}

export function isOAuthToken(token: string): boolean {
  return token.startsWith(ACCESS_PREFIX);
}

/** Validate an OAuth 2.1 access token (`bwo_...`) strictly against its bound MCP resource + consent ceiling. */
export function grantForAccessToken(token: string, expectedResource: string, recordUse = true): aiAccess.AiGrant | null {
  if (!token.startsWith(ACCESS_PREFIX) || token.length < 40) return null;
  const h = shaHex(token);
  const now = Date.now();
  const fam = store.families.find((f) => f.accessExpiresAt > now && same(f.activeAccessHash, h));
  if (!fam) return null;
  if (fam.resource !== expectedResource) return null;
  return aiAccess.grantForId(fam.connectionId, "oauth", {
    recordUse,
    ceilingScopes: fam.approvedScopes,
    ceilingMode: fam.approvedMode,
    resource: fam.resource,
  });
}

function sendJson(res: ServerResponse, code: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(code, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "pragma": "no-cache",
    "x-content-type-options": "nosniff",
    ...extra,
  });
  res.end(JSON.stringify(payload));
}

function sendHtml(res: ServerResponse, code: number, html: string, extra: Record<string, string> = {}) {
  res.writeHead(code, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "pragma": "no-cache",
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    ...extra,
  });
  res.end(html);
}

async function readRawBody(req: IncomingMessage, max = 32_768): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > max) throw Object.assign(new Error("request too large"), { code: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function validRedirectUri(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 512) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.hash || u.username || u.password) return null;
  if (u.protocol === "https:") return u.host ? u.toString() : null;
  if (u.protocol === "http:") {
    const h = u.hostname.toLowerCase();
    if (h === "127.0.0.1" || h === "localhost" || h === "[::1]") return u.toString();
  }
  return null;
}

function validPkceChallenge(v: string): boolean {
  return /^[A-Za-z0-9_-]{43,128}$/.test(v);
}

function resolveResource(origin: string, raw: string | null): string | null {
  const allowed = new Set([`${origin}/mcp`, `${origin}/os/mcp`]);
  if (!raw) return `${origin}/mcp`;
  const trimmed = raw.trim().replace(/\/+$/, "");
  return allowed.has(trimmed) ? trimmed : null;
}

function readTxCookie(req: IncomingMessage): string | null {
  const m = String(req.headers.cookie ?? "").match(new RegExp(`(?:^|;\\s*)${TX_COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

// ── Route handlers ───────────────────────────────────────
export async function handleOAuth(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();
  const path = url.pathname;
  const origin = publicOriginOf(req);

  if (path === "/.well-known/oauth-protected-resource"
    || path === "/.well-known/oauth-protected-resource/mcp"
    || path === "/.well-known/oauth-protected-resource/os/mcp") {
    if (method !== "GET" && method !== "HEAD") return sendJson(res, 405, { error: "method_not_allowed" });
    const resourcePath = path.endsWith("/os/mcp") ? "/os/mcp" : "/mcp";
    return sendJson(res, 200, {
      resource: `${origin}${resourcePath}`,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      scopes_supported: ["mcp", "read", "write", "offline_access", ...AI_SCOPE_IDS],
    });
  }

  if (path === "/.well-known/oauth-authorization-server") {
    if (method !== "GET" && method !== "HEAD") return sendJson(res, 405, { error: "method_not_allowed" });
    return sendJson(res, 200, {
      issuer: origin,
      authorization_endpoint: `${origin}/os/oauth/authorize`,
      token_endpoint: `${origin}/os/oauth/token`,
      registration_endpoint: `${origin}/os/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["mcp", "read", "write", "offline_access", ...AI_SCOPE_IDS],
    });
  }

  if (path === "/os/oauth/register") {
    if (method !== "POST") return sendJson(res, 405, { error: "method_not_allowed" });
    const src = clientSource(req);
    const srcList = regBySource.get(src) ?? [];
    if (hitWithin(srcList, 10, 10 * 60_000) || hitWithin(regGlobal, 40, 10 * 60_000)) {
      return sendJson(res, 429, { error: "too_many_requests", error_description: "Try registering again in a few minutes." });
    }
    recordHit(regBySource, src, regGlobal);
    let payload: any;
    try { payload = JSON.parse(await readRawBody(req, 16_384)); } catch { return sendJson(res, 400, { error: "invalid_client_metadata" }); }
    const rawUris = payload?.redirect_uris;
    if (!Array.isArray(rawUris) || !rawUris.length || rawUris.length > 8) {
      return sendJson(res, 400, { error: "invalid_redirect_uri", error_description: "redirect_uris must list 1 to 8 HTTPS or loopback URLs." });
    }
    const redirectUris: string[] = [];
    for (const u of rawUris) {
      const ok = validRedirectUri(u);
      if (!ok) return sendJson(res, 400, { error: "invalid_redirect_uri", error_description: "Every redirect URI must be HTTPS (or localhost)." });
      if (!redirectUris.includes(ok)) redirectUris.push(ok);
    }
    const clientName = typeof payload?.client_name === "string" && payload.client_name.trim()
      ? payload.client_name.replace(/[\r\n\t]+/g, " ").trim().slice(0, 80)
      : "AI Client";

    pruneExpired();
    if (store.clients.length >= MAX_CLIENTS) {
      const liveIds = new Set<string>(store.families.map((f) => f.clientId));
      pruneOldestExpired(pendingCsrf);
      pruneOldestExpired(pendingCodes);
      for (const p of pendingCsrf.values()) liveIds.add(p.clientId);
      for (const p of pendingCodes.values()) liveIds.add(p.clientId);
      const dropIdx = store.clients.findIndex((c) => !liveIds.has(c.clientId));
      if (dropIdx < 0) {
        return sendJson(res, 503, { error: "temporarily_unavailable", error_description: "All OAuth client slots are in active use." });
      }
      store.clients.splice(dropIdx, 1);
    }

    const clientId = `bwc_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = new Date().toISOString();
    store.clients.push({ clientId, clientName, redirectUris, createdAt: now, lastUsedAt: null });
    save();
    return sendJson(res, 201, {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      client_id_issued_at: Math.floor(Date.now() / 1000),
    });
  }

  if (path === "/os/oauth/authorize") {
    if (method === "GET") { handleAuthorizeGet(req, res, url); return; }
    if (method === "POST") { await handleAuthorizePost(req, res); return; }
    return sendJson(res, 405, { error: "method_not_allowed" });
  }

  if (path === "/os/oauth/token") {
    if (method !== "POST") return sendJson(res, 405, { error: "method_not_allowed" });
    return handleTokenPost(req, res);
  }

  return sendJson(res, 404, { error: "not_found" });
}

function renderConsentPage(opts: {
  nonce: string;
  client: RegisteredClient;
  redirectUri: string;
  resource: string;
  needsPassword: boolean;
  showExisting: boolean;
  existingList?: ReturnType<typeof aiAccess.list>;
  error?: string;
}): string {
  const redirectHost = (() => { try { return new URL(opts.redirectUri).host; } catch { return opts.redirectUri; } })();
  const existing = opts.showExisting ? (opts.existingList ?? aiAccess.list().filter((c) => c.enabled)) : [];
  const finPinSet = financeLock.isSet();
  const scopeRows = AI_SCOPES.map((s) => `
    <label class="scope-row${s.sensitive ? " sensitive" : ""}">
      <input type="checkbox" name="scopes" value="${htmlEsc(s.id)}"${s.id === "memory" ? " checked" : ""}>
      <span><strong>${htmlEsc(s.label)}</strong><small>${htmlEsc(s.description)}</small></span>
    </label>
  `).join("");
  const existingOptions = existing.map((c) => `
    <option value="${htmlEsc(c.id)}">${htmlEsc(c.name)} (${c.mode === "read" ? "Read only" : "Read & add"}: ${htmlEsc(c.scopes.join(", "))})</option>
  `).join("");
  const defaultNewName = htmlEsc(opts.client.clientName);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Allow AI access — ${htmlEsc(PRODUCT)}</title>
<style>
  :root{color-scheme:dark;--bg:#101215;--panel:#171a1f;--line:#2a2f38;--fg:#eef1f4;--muted:#9aa3af;--accent:#f5c518;--danger:#e5534b}
  *{box-sizing:border-box}
  body{margin:0;padding:24px 16px;background:var(--bg);color:var(--fg);font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:flex;justify-content:center}
  main{width:100%;max-width:520px;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:22px}
  h1{margin:0 0 6px;font-size:18px}
  p.sub{margin:0 0 16px;color:var(--muted)}
  .err{background:#2d1618;border:1px solid var(--danger);color:#ffd2cf;padding:10px 12px;border-radius:6px;margin-bottom:14px}
  .box{border:1px solid var(--line);border-radius:8px;padding:12px;margin-bottom:14px}
  .lbl{display:block;font-weight:600;margin-bottom:6px;font-size:13px}
  input[type=password],input[type=text],select{width:100%;padding:9px 10px;background:#101215;color:var(--fg);border:1px solid var(--line);border-radius:6px;font:inherit}
  .mode-row{display:flex;gap:14px;margin:10px 0 6px}
  .mode-row label{display:flex;align-items:center;gap:6px;cursor:pointer}
  .scopes{display:grid;gap:6px;margin-top:8px}
  .scope-row{display:flex;align-items:flex-start;gap:8px;padding:7px 8px;border:1px solid var(--line);border-radius:6px;cursor:pointer}
  .scope-row.sensitive{border-color:#5a3734}
  .scope-row span{display:flex;flex-direction:column}
  .scope-row small{color:var(--muted);font-size:12px}
  .actions{display:flex;gap:10px;justify-content:flex-end;margin-top:16px}
  button{padding:9px 16px;border-radius:6px;border:1px solid var(--line);background:#22262e;color:var(--fg);font:600 14px/1 inherit;cursor:pointer}
  button.primary{background:var(--accent);color:#111;border-color:var(--accent)}
  .hint{font-size:12px;color:var(--muted);margin-top:6px}
</style>
</head>
<body>
<main>
  <h1>${htmlEsc(opts.client.clientName)} wants to connect to ${htmlEsc(PRODUCT)}</h1>
  <p class="sub">Redirects back to <strong>${htmlEsc(redirectHost)}</strong> for <code>${htmlEsc(opts.resource)}</code>. Pick exactly which areas this AI may see. You can change or revoke access anytime in Settings → AI access.</p>
  ${opts.error ? `<div class="err">${htmlEsc(opts.error)}</div>` : ""}
  <form method="POST" action="/os/oauth/authorize">
    <input type="hidden" name="nonce" value="${htmlEsc(opts.nonce)}">
    ${opts.needsPassword ? `
    <div class="box">
      <label class="lbl" for="owner_token">${htmlEsc(OWNER)}'s OS password</label>
      <input id="owner_token" name="owner_token" type="password" autocomplete="current-password" required placeholder="Enter your OS sign-in password">
      <div class="hint">Checked once to approve this connection. No browser session is kept on this address.</div>
    </div>` : ""}
    ${existing.length ? `
    <div class="box">
      <label class="lbl" for="connection_id">Use an existing AI connection</label>
      <select id="connection_id" name="connection_id">
        <option value="__new__">Create a new scoped connection below</option>
        ${existingOptions}
      </select>
    </div>` : `<input type="hidden" name="connection_id" value="__new__">`}
    <div class="box">
      <label class="lbl" for="new_name">${existing.length ? "Or create a new connection" : "Connection settings"}</label>
      <input id="new_name" name="new_name" type="text" maxlength="60" value="${defaultNewName}" placeholder="Connection name (e.g. Athena, ChatGPT Work)">
      <div class="mode-row">
        <label><input type="radio" name="mode" value="read" checked> Read only</label>
        <label><input type="radio" name="mode" value="write"> Read &amp; add</label>
      </div>
      <div class="scopes">${scopeRows}</div>
    </div>
    ${finPinSet ? `
    <div class="box">
      <label class="lbl" for="finance_pin">Finance PIN (required if Finance is selected)</label>
      <input id="finance_pin" name="finance_pin" type="password" inputmode="numeric" autocomplete="off" placeholder="Enter your Finance PIN only when granting Finance">
      <div class="hint">Finance is protected by a separate PIN. Leave blank unless you check Finance.</div>
    </div>` : ""}
    <div class="actions">
      <button type="submit" name="decision" value="deny">Deny</button>
      <button type="submit" name="decision" value="allow" class="primary">Allow access</button>
    </div>
  </form>
</main>
</body>
</html>`;
}

function renderErrorPage(title: string, detail: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${htmlEsc(title)}</title>
<style>body{margin:0;padding:32px 16px;background:#101215;color:#eef1f4;font:14px/1.5 -apple-system,sans-serif;display:flex;justify-content:center}
main{max-width:460px;background:#171a1f;border:1px solid #2a2f38;border-radius:10px;padding:22px}h1{margin:0 0 8px;font-size:17px}p{margin:0;color:#9aa3af}</style>
</head><body><main><h1>${htmlEsc(title)}</h1><p>${htmlEsc(detail)}</p></main></body></html>`;
}

function ownerCookieOk(req: IncomingMessage): boolean {
  if (!people.authOn()) return true;
  return people.personOf(req)?.role === "owner";
}

function handleAuthorizeGet(req: IncomingMessage, res: ServerResponse, url: URL) {
  const responseType = url.searchParams.get("response_type") ?? "";
  const clientId = url.searchParams.get("client_id") ?? "";
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const codeChallenge = url.searchParams.get("code_challenge") ?? "";
  const challengeMethod = url.searchParams.get("code_challenge_method") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const origin = publicOriginOf(req);
  const resource = resolveResource(origin, url.searchParams.get("resource"));

  const client = store.clients.find((c) => c.clientId === clientId);
  if (!client || !client.redirectUris.includes(redirectUri)) {
    return sendHtml(res, 400, renderErrorPage("Invalid connection request", "This AI app is not registered or its return address does not match."));
  }
  if (state.length > MAX_STATE_LEN) {
    return sendHtml(res, 400, renderErrorPage("Invalid connection request", "State parameter is too long."));
  }
  if (!resource) {
    const dest = new URL(redirectUri);
    dest.searchParams.set("error", "invalid_target");
    if (state) dest.searchParams.set("state", state);
    res.writeHead(303, { location: dest.toString(), "cache-control": "no-store" });
    return res.end();
  }
  if (responseType !== "code") {
    const dest = new URL(redirectUri);
    dest.searchParams.set("error", "unsupported_response_type");
    if (state) dest.searchParams.set("state", state);
    res.writeHead(303, { location: dest.toString(), "cache-control": "no-store" });
    return res.end();
  }
  if (challengeMethod !== "S256" || !validPkceChallenge(codeChallenge)) {
    const dest = new URL(redirectUri);
    dest.searchParams.set("error", "invalid_request");
    dest.searchParams.set("error_description", "PKCE S256 code_challenge is required.");
    if (state) dest.searchParams.set("state", state);
    res.writeHead(303, { location: dest.toString(), "cache-control": "no-store" });
    return res.end();
  }

  pruneOldestExpired(pendingCsrf);
  let perClient = 0;
  for (const v of pendingCsrf.values()) if (v.clientId === clientId) perClient++;
  if (pendingCsrf.size >= MAX_PENDING_GLOBAL || perClient >= MAX_PENDING_PER_CLIENT) {
    return sendHtml(res, 429, renderErrorPage("Too many pending requests", "Wait a few minutes and try connecting again."));
  }

  const signedIn = ownerCookieOk(req);
  const existingList = signedIn ? aiAccess.list().filter((c) => c.enabled) : [];
  const existingSnapshots: Record<string, { scopes: AiScope[]; mode: AiAccessMode }> = {};
  for (const c of existingList) existingSnapshots[c.id] = { scopes: [...c.scopes], mode: c.mode };

  const nonce = randomBytes(24).toString("base64url");
  const txSecret = randomBytes(24).toString("base64url");
  const now = Date.now();
  pendingCsrf.set(nonce, {
    nonce,
    txHash: shaHex(txSecret),
    clientId,
    redirectUri,
    codeChallenge,
    state,
    resource,
    issuer: origin,
    existingSnapshots,
    expiresAt: now + CSRF_TTL_MS,
  });

  const secureAttr = origin.startsWith("https://") ? "; Secure" : "";
  const extra: Record<string, string> = signedIn
    ? { "set-cookie": `${TX_COOKIE}=${txSecret}; HttpOnly; SameSite=Strict; Path=/os/oauth/authorize; Max-Age=900${secureAttr}` }
    : {};

  return sendHtml(res, 200, renderConsentPage({
    nonce,
    client,
    redirectUri,
    resource,
    needsPassword: !signedIn,
    showExisting: signedIn,
    existingList,
  }), extra);
}

async function handleAuthorizePost(req: IncomingMessage, res: ServerResponse) {
  // Reject both cross-site AND same-site sibling origins (prevents sibling-origin CSRF on the ordinary OS host).
  const site = String(req.headers["sec-fetch-site"] ?? "");
  if (site && site !== "same-origin" && site !== "none") {
    return sendHtml(res, 403, renderErrorPage("Blocked", "Only direct same-origin approval submissions are allowed."));
  }
  const reqOrigin = req.headers.origin;
  if (reqOrigin && reqOrigin !== "null") {
    let okOrigin = false;
    try {
      const parsed = new URL(reqOrigin);
      const expected = new URL(publicOriginOf(req));
      okOrigin = parsed.protocol === expected.protocol && hostText(parsed.host) === hostText(expected.host);
    } catch {}
    if (!okOrigin) {
      return sendHtml(res, 403, renderErrorPage("Blocked", "Origin mismatch on approval form."));
    }
  }

  const raw = await readRawBody(req, 16_384);
  const form = new URLSearchParams(raw);
  const nonce = form.get("nonce") ?? "";
  pruneOldestExpired(pendingCsrf);
  const pending = pendingCsrf.get(nonce);
  if (!pending || pending.expiresAt <= Date.now()) {
    pendingCsrf.delete(nonce);
    return sendHtml(res, 400, renderErrorPage("Request expired", "Start the connection again from your AI app."));
  }
  if (pending.issuer !== publicOriginOf(req)) {
    pendingCsrf.delete(nonce);
    return sendHtml(res, 403, renderErrorPage("Blocked", "Approval must complete on the same address it started on."));
  }
  const client = store.clients.find((c) => c.clientId === pending.clientId);
  if (!client || !client.redirectUris.includes(pending.redirectUri)) {
    pendingCsrf.delete(nonce);
    return sendHtml(res, 400, renderErrorPage("Invalid client", "This AI app is no longer registered."));
  }

  const decision = form.get("decision") ?? "deny";
  if (decision !== "allow") {
    pendingCsrf.delete(nonce);
    const dest = new URL(pending.redirectUri);
    dest.searchParams.set("error", "access_denied");
    if (pending.state) dest.searchParams.set("state", pending.state);
    res.writeHead(303, { location: dest.toString(), "cache-control": "no-store" });
    return res.end();
  }

  // Cookie-based approval requires BOTH an owner session cookie AND the browser transaction cookie bound to this nonce.
  const txCookie = readTxCookie(req);
  const cookieBound = ownerCookieOk(req) && (!people.authOn() || (!!txCookie && same(shaHex(txCookie), pending.txHash)));

  if (!cookieBound) {
    const src = clientSource(req);
    const srcFails = pwFailsBySource.get(src) ?? [];
    if (hitWithin(srcFails, 5, 15 * 60_000) || hitWithin(pwFailsGlobal, 30, 15 * 60_000)) {
      return sendHtml(res, 429, renderConsentPage({
        nonce,
        client,
        redirectUri: pending.redirectUri,
        resource: pending.resource,
        needsPassword: true,
        showExisting: false,
        error: "Too many wrong passwords. Wait 15 minutes and try again.",
      }));
    }
    const token = form.get("owner_token") ?? "";
    const who = people.byToken(token);
    if (!who || who.role !== "owner") {
      recordHit(pwFailsBySource, src, pwFailsGlobal);
      return sendHtml(res, 401, renderConsentPage({
        nonce,
        client,
        redirectUri: pending.redirectUri,
        resource: pending.resource,
        needsPassword: true,
        showExisting: false,
        error: "That password did not match the owner sign-in.",
      }));
    }
  }

  const refreshSnapshots = () => {
    const fresh = cookieBound ? aiAccess.list().filter((c) => c.enabled) : [];
    pending.existingSnapshots = {};
    for (const c of fresh) pending.existingSnapshots[c.id] = { scopes: [...c.scopes], mode: c.mode };
    return fresh;
  };

  // Enforce Finance PIN whenever Finance is granted and a Finance PIN is configured — OS password NEVER substitutes for Finance PIN.
  const verifyFinancePinIfNeeded = (scopes: readonly AiScope[]): { status: number; message: string } | null => {
    if (!scopes.includes("finance") || !financeLock.isSet()) return null;
    try {
      financeLock.check(form.get("finance_pin") ?? "");
      return null;
    } catch (e: any) {
      if (e instanceof financeLock.LockError) return { status: e.status, message: e.message };
      return { status: 423, message: "Enter your Finance PIN to grant Finance access." };
    }
  };

  // Resolve or create the AI Access connection + record consent-time ceiling
  let connectionId = form.get("connection_id") ?? "__new__";
  let approvedScopes: AiScope[] = [];
  let approvedMode: AiAccessMode = "read";

  if (connectionId === "__new__") {
    const picked = form.getAll("scopes").filter(isAiScope) as AiScope[];
    const mode: AiAccessMode = form.get("mode") === "write" ? "write" : "read";
    const name = (form.get("new_name") ?? "").trim() || client.clientName;
    if (!picked.length) {
      return sendHtml(res, 400, renderConsentPage({
        nonce,
        client,
        redirectUri: pending.redirectUri,
        resource: pending.resource,
        needsPassword: !cookieBound,
        showExisting: cookieBound,
        existingList: refreshSnapshots(),
        error: "Pick at least one area before clicking Allow access.",
      }));
    }
    const pinErr = verifyFinancePinIfNeeded(picked);
    if (pinErr) {
      return sendHtml(res, pinErr.status, renderConsentPage({
        nonce,
        client,
        redirectUri: pending.redirectUri,
        resource: pending.resource,
        needsPassword: !cookieBound,
        showExisting: cookieBound,
        existingList: refreshSnapshots(),
        error: `Finance PIN required: ${pinErr.message}`,
      }));
    }
    try {
      const created = aiAccess.create({ name, scopes: picked, mode, issueKey: false });
      connectionId = created.connection.id;
      approvedScopes = created.connection.scopes;
      approvedMode = created.connection.mode;
    } catch (e: any) {
      return sendHtml(res, 400, renderConsentPage({
        nonce,
        client,
        redirectUri: pending.redirectUri,
        resource: pending.resource,
        needsPassword: !cookieBound,
        showExisting: cookieBound,
        existingList: refreshSnapshots(),
        error: e?.message ?? "Could not create this connection.",
      }));
    }
  } else {
    if (!cookieBound) {
      return sendHtml(res, 400, renderConsentPage({
        nonce,
        client,
        redirectUri: pending.redirectUri,
        resource: pending.resource,
        needsPassword: true,
        showExisting: false,
        error: "Choose scopes below to create a connection.",
      }));
    }
    const snap = pending.existingSnapshots[connectionId];
    const existing = aiAccess.grantForId(connectionId, "oauth", { recordUse: false });
    if (!snap || !existing || existing.scopes === null) {
      return sendHtml(res, 400, renderConsentPage({
        nonce,
        client,
        redirectUri: pending.redirectUri,
        resource: pending.resource,
        needsPassword: false,
        showExisting: true,
        existingList: refreshSnapshots(),
        error: "That connection is paused or no longer matches what was shown.",
      }));
    }
    // Bind approval strictly to the permissions displayed on GET: if the connection widened or changed, require fresh consent.
    const sameScopes = snap.scopes.length === existing.scopes.length && snap.scopes.every((s) => existing.scopes!.includes(s));
    if (!sameScopes || snap.mode !== existing.mode) {
      return sendHtml(res, 409, renderConsentPage({
        nonce,
        client,
        redirectUri: pending.redirectUri,
        resource: pending.resource,
        needsPassword: false,
        showExisting: true,
        existingList: refreshSnapshots(),
        error: "That connection's permissions changed while this page was open. Review the updated permissions and approve again.",
      }));
    }
    const pinErr = verifyFinancePinIfNeeded(snap.scopes);
    if (pinErr) {
      return sendHtml(res, pinErr.status, renderConsentPage({
        nonce,
        client,
        redirectUri: pending.redirectUri,
        resource: pending.resource,
        needsPassword: false,
        showExisting: true,
        existingList: refreshSnapshots(),
        error: `Finance PIN required: ${pinErr.message}`,
      }));
    }
    approvedScopes = [...snap.scopes];
    approvedMode = snap.mode;
  }

  pendingCsrf.delete(nonce);
  const code = randomBytes(32).toString("base64url");
  const codeHash = shaHex(code);
  pruneOldestExpired(pendingCodes);
  pendingCodes.set(codeHash, {
    hash: codeHash,
    clientId: pending.clientId,
    redirectUri: pending.redirectUri,
    codeChallenge: pending.codeChallenge,
    connectionId,
    issuer: pending.issuer,
    resource: pending.resource,
    approvedScopes,
    approvedMode,
    expiresAt: Date.now() + CODE_TTL_MS,
  });

  const dest = new URL(pending.redirectUri);
  dest.searchParams.set("code", code);
  if (pending.state) dest.searchParams.set("state", pending.state);
  const hdrs: Record<string, string> = { location: dest.toString(), "cache-control": "no-store" };
  if (txCookie) hdrs["set-cookie"] = `${TX_COOKIE}=; HttpOnly; SameSite=Strict; Path=/os/oauth/authorize; Max-Age=0`;
  res.writeHead(303, hdrs);
  res.end();
}

function parseTokenBody(contentType: string, raw: string): Record<string, string> {
  if (contentType.includes("application/json")) {
    const j = JSON.parse(raw);
    const out: Record<string, string> = {};
    if (j && typeof j === "object") for (const [k, v] of Object.entries(j)) if (typeof v === "string") out[k] = v;
    return out;
  }
  const params = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}

function createTokenFamily(opts: {
  clientId: string;
  connectionId: string;
  issuer: string;
  resource: string;
  approvedScopes: AiScope[];
  approvedMode: AiAccessMode;
}) {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const accessToken = `${ACCESS_PREFIX}${randomBytes(32).toString("base64url")}`;
  const refreshToken = `${REFRESH_PREFIX}${randomBytes(32).toString("base64url")}`;
  pruneExpired();
  if (store.families.length >= MAX_FAMILIES) {
    return null;
  }
  store.families.push({
    familyId: randomUUID(),
    clientId: opts.clientId,
    connectionId: opts.connectionId,
    issuer: opts.issuer,
    resource: opts.resource,
    approvedScopes: [...opts.approvedScopes],
    approvedMode: opts.approvedMode,
    activeAccessHash: shaHex(accessToken),
    accessExpiresAt: now + ACCESS_TTL_MS,
    activeRefreshHash: shaHex(refreshToken),
    refreshExpiresAt: now + REFRESH_TTL_MS,
    spentRefreshHashes: [],
    createdAt: nowIso,
  });
  const cli = store.clients.find((c) => c.clientId === opts.clientId);
  if (cli) cli.lastUsedAt = nowIso;
  save();
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    refresh_token: refreshToken,
  };
}

function rotateTokenFamily(fam: TokenFamily) {
  const now = Date.now();
  const createdMs = Date.parse(fam.createdAt);
  if (fam.spentRefreshHashes.length >= MAX_ROTATIONS_PER_FAMILY || (Number.isFinite(createdMs) && now - createdMs >= FAMILY_ABSOLUTE_TTL_MS)) {
    revokeFamily(fam.familyId);
    return null;
  }
  const nowIso = new Date(now).toISOString();
  const accessToken = `${ACCESS_PREFIX}${randomBytes(32).toString("base64url")}`;
  const refreshToken = `${REFRESH_PREFIX}${randomBytes(32).toString("base64url")}`;
  fam.spentRefreshHashes.push(fam.activeRefreshHash);
  fam.activeAccessHash = shaHex(accessToken);
  fam.accessExpiresAt = now + ACCESS_TTL_MS;
  fam.activeRefreshHash = shaHex(refreshToken);
  const absCap = Number.isFinite(createdMs) ? createdMs + FAMILY_ABSOLUTE_TTL_MS : now + REFRESH_TTL_MS;
  fam.refreshExpiresAt = Math.min(now + REFRESH_TTL_MS, absCap);
  const cli = store.clients.find((c) => c.clientId === fam.clientId);
  if (cli) cli.lastUsedAt = nowIso;
  save();
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    refresh_token: refreshToken,
  };
}

function revokeFamily(familyId: string) {
  store.families = store.families.filter((f) => f.familyId !== familyId);
  save();
}

async function handleTokenPost(req: IncomingMessage, res: ServerResponse) {
  let body: Record<string, string>;
  try {
    body = parseTokenBody(String(req.headers["content-type"] ?? "").toLowerCase(), await readRawBody(req, 16_384));
  } catch {
    return sendJson(res, 400, { error: "invalid_request" });
  }
  const grantType = body.grant_type ?? "";
  const origin = publicOriginOf(req);

  if (grantType === "authorization_code") {
    const code = body.code ?? "";
    const clientId = body.client_id ?? "";
    const redirectUri = body.redirect_uri ?? "";
    const verifier = body.code_verifier ?? "";
    if (!code || !clientId || !redirectUri || !verifier) {
      return sendJson(res, 400, { error: "invalid_request", error_description: "Missing code, client_id, redirect_uri, or code_verifier." });
    }
    const h = shaHex(code);
    const entry = pendingCodes.get(h);
    if (entry) pendingCodes.delete(h); // single-use even on failure
    if (!entry || entry.expiresAt <= Date.now()) return sendJson(res, 400, { error: "invalid_grant", error_description: "Authorization code is invalid or expired." });
    if (entry.clientId !== clientId || entry.redirectUri !== redirectUri || entry.issuer !== origin) return sendJson(res, 400, { error: "invalid_grant" });
    if (body.resource && body.resource.trim().replace(/\/+$/, "") !== entry.resource) return sendJson(res, 400, { error: "invalid_target" });
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return sendJson(res, 400, { error: "invalid_grant", error_description: "Invalid PKCE verifier." });
    if (!same(shaB64u(verifier), entry.codeChallenge)) return sendJson(res, 400, { error: "invalid_grant", error_description: "PKCE check failed." });
    const grant = aiAccess.grantForId(entry.connectionId, "oauth", {
      recordUse: false,
      ceilingScopes: entry.approvedScopes,
      ceilingMode: entry.approvedMode,
      resource: entry.resource,
    });
    if (!grant || grant.scopes === null) return sendJson(res, 400, { error: "invalid_grant", error_description: "Connection is paused or removed." });
    const pair = createTokenFamily({
      clientId,
      connectionId: entry.connectionId,
      issuer: entry.issuer,
      resource: entry.resource,
      approvedScopes: [...grant.scopes],
      approvedMode: grant.mode,
    });
    if (!pair) return sendJson(res, 503, { error: "temporarily_unavailable", error_description: "All OAuth session slots are in active use." });
    return sendJson(res, 200, { ...pair, scope: ["mcp", grant.mode, ...grant.scopes].join(" ") });
  }

  if (grantType === "refresh_token") {
    const refresh = body.refresh_token ?? "";
    const clientId = body.client_id ?? "";
    if (!refresh.startsWith(REFRESH_PREFIX) || !clientId) {
      return sendJson(res, 400, { error: "invalid_grant", error_description: "Missing refresh_token or client_id." });
    }
    const h = shaHex(refresh);
    const now = Date.now();
    // First check if this refresh token was already spent in ANY active family -> replay attack -> revoke entire family!
    const replayed = store.families.find((f) => f.spentRefreshHashes.some((sh) => same(sh, h)));
    if (replayed) {
      revokeFamily(replayed.familyId);
      return sendJson(res, 400, { error: "invalid_grant", error_description: "Refresh token was already used; session revoked." });
    }
    const fam = store.families.find((f) => f.refreshExpiresAt > now && same(f.activeRefreshHash, h));
    if (!fam) return sendJson(res, 400, { error: "invalid_grant" });
    if (fam.clientId !== clientId || fam.issuer !== origin) return sendJson(res, 400, { error: "invalid_grant" });
    if (body.resource && body.resource.trim().replace(/\/+$/, "") !== fam.resource) return sendJson(res, 400, { error: "invalid_target" });
    const grant = aiAccess.grantForId(fam.connectionId, "oauth", {
      recordUse: false,
      ceilingScopes: fam.approvedScopes,
      ceilingMode: fam.approvedMode,
      resource: fam.resource,
    });
    if (!grant || grant.scopes === null) {
      revokeFamily(fam.familyId);
      return sendJson(res, 400, { error: "invalid_grant", error_description: "Connection is paused or removed." });
    }
    const pair = rotateTokenFamily(fam);
    if (!pair) return sendJson(res, 400, { error: "invalid_grant", error_description: "Session reached its maximum lifetime; sign in again." });
    return sendJson(res, 200, { ...pair, scope: ["mcp", grant.mode, ...grant.scopes].join(" ") });
  }

  return sendJson(res, 400, { error: "unsupported_grant_type" });
}
