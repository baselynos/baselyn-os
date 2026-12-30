// Remote MCP Server over Streamable HTTP (server/mcp-http.ts):
// Exposes the OS's own agent action catalog over JSON-RPC 2.0 HTTP at /os/mcp and /mcp so ChatGPT (Remote MCP
// Connectors / Apps SDK), Grok (Custom Connectors / Grok Bot), Claude.ai, and local MCP clients can connect directly
// with per-AI scoped permissions (server/ai-access.ts) and OAuth 2.1 (server/mcp-oauth.ts).
//
// Security invariants:
// - Origin header (if sent by a browser) must match this request's Host; cross-origin browser calls are refused (403).
// - On a public MCP-bridge-only host, ONLY scoped AI Access keys (bwm_...) and OAuth tokens (bwo_...) are accepted.
//   Full env keys (BWOS_AGENT_KEYS) and connected-computer keys are refused on public bridge hosts.
// - OAuth access tokens (bwo_...) are strictly bound to the exact endpoint resource (/mcp vs /os/mcp).
// - Local-file `upload` actions and desktop/env-only actions (`family.note`, `family.kitchen`, `browser.*`) are excluded
//   from Remote MCP.
// - Every `tools/call` re-resolves the live credential after reading the request body and immediately before dispatch,
//   so revoking, pausing, or narrowing a connection takes effect immediately even for in-flight requests.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { hostOf, hostText } from "./host-name.ts";
import { PRODUCT } from "./instance.ts";
import type { Action } from "./agent-routes.ts";
import * as aiAccess from "./ai-access.ts";
import * as oauth from "./mcp-oauth.ts";

const VERSION = "1.0.0";
const SUPPORTED_PROTOCOLS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const BATCH_PROTOCOLS = new Set(["2025-03-26", "2024-11-05"]);
const REMOTE_MCP_EXCLUDED = new Set(["family.note", "family.kitchen"]);
const toolName = (a: Action) => `bwos_${a.name.replace(/\./g, "_")}`;
const SCHEMA: Record<string, Record<string, unknown>> = {
  string: { type: "string" },
  number: { type: "number" },
  boolean: { type: "boolean" },
  array: { type: "array", items: {} },
  object: { type: "object" },
};

export type InternalDispatch = (opts: {
  method: string;
  url: string;
  body?: unknown;
  grant: aiAccess.AiGrant;
  liveGrant: () => aiAccess.AiGrant | null;
}) => Promise<{ status: number; data: unknown }>;

export type McpContext = {
  resolveGrant: (req: IncomingMessage, mcpBridgeOnly: boolean, expectedResource: string, recordUse?: boolean) => aiAccess.AiGrant | null;
  actionsForGrant: (grant: aiAccess.AiGrant, req: IncomingMessage) => Action[];
  rules: readonly string[];
  dispatch: InternalDispatch;
};

export function isMcpPath(pathname: string): boolean {
  return pathname === "/mcp" || pathname === "/os/mcp";
}

function remoteActions(ctx: McpContext, grant: aiAccess.AiGrant, req: IncomingMessage): Action[] {
  return ctx.actionsForGrant(grant, req).filter((a) =>
    !a.upload
    && !REMOTE_MCP_EXCLUDED.has(a.name)
    && !a.name.startsWith("browser."),
  );
}

function toolDef(a: Action) {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [k, p] of Object.entries(a.params ?? {})) {
    properties[k] = { ...SCHEMA[p.type], description: p.desc };
    if (p.required) required.push(k);
  }
  const readOnly = a.method === "GET";
  return {
    name: toolName(a),
    description: `${a.summary} (${a.method} ${a.path})`,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly, openWorldHint: false },
  };
}

function sendJson(res: ServerResponse, code: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(code, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extra,
  });
  res.end(JSON.stringify(payload));
}

function sameOriginOrAbsent(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined || origin === "") return true;
  if (origin === "null") return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const expected = new URL(oauth.publicOriginOf(req));
    return parsed.protocol === expected.protocol && hostText(parsed.host) === hostText(expected.host);
  } catch {
    return false;
  }
}

function buildActionRequest(a: Action, args: Record<string, unknown>): { url: string; body?: unknown } {
  const params = a.params ?? {};
  let path = a.path;
  const query = new URLSearchParams();
  const bodyObj: Record<string, unknown> = {};
  let hasBody = false;

  for (const [k, p] of Object.entries(params)) {
    const val = args[k];
    if (val === undefined || val === null) {
      if (p.required) throw Object.assign(new Error(`Missing required argument: ${k}`), { code: 400 });
      continue;
    }
    if (p.in === "path") {
      const s = String(val);
      if (!s || s.includes("/") || s === "." || s === "..") throw Object.assign(new Error(`Invalid ${k}`), { code: 400 });
      path = path.replace(`:${k}`, encodeURIComponent(s));
    } else if (p.in === "query" || (a.method === "GET" && p.in !== "body")) {
      if (Array.isArray(val)) query.set(k, val.join(","));
      else query.set(k, String(val));
    } else {
      bodyObj[k] = val;
      hasBody = true;
    }
  }
  const qs = query.toString();
  return {
    url: qs ? `${path}?${qs}` : path,
    body: a.method === "GET" ? undefined : (hasBody ? bodyObj : {}),
  };
}

/** Build a lightweight synthetic IncomingMessage + ServerResponse pair for zero-network internal route dispatch. */
export function makeSyntheticCall(method: string, url: string, bodyObj: unknown, authHeader: string): {
  req: IncomingMessage;
  res: ServerResponse;
  result: () => { status: number; data: unknown };
} {
  const payload = bodyObj !== undefined ? Buffer.from(JSON.stringify(bodyObj), "utf8") : null;
  const stream = Readable.from(payload ? [payload] : []);
  const req = Object.assign(stream, {
    method,
    url,
    headers: {
      authorization: authHeader,
      "content-type": "application/json",
      "accept-encoding": "identity",
    } as Record<string, string>,
  }) as unknown as IncomingMessage;

  let status = 200;
  const chunks: Buffer[] = [];
  let ended = false;
  const headers = new Map<string, string>();
  const resObj: Record<string, any> = {
    req,
    headersSent: false,
    setHeader(k: string, v: unknown) { headers.set(k.toLowerCase(), String(v)); },
    getHeader(k: string) { return headers.get(k.toLowerCase()); },
    writeHead(code: number, hdrs?: Record<string, unknown>) {
      status = code;
      resObj.headersSent = true;
      if (hdrs) for (const [k, v] of Object.entries(hdrs)) headers.set(k.toLowerCase(), String(v));
      return resObj;
    },
    write(chunk: string | Buffer) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      resObj.headersSent = true;
      ended = true;
      return resObj;
    },
  };
  const res = resObj as unknown as ServerResponse;

  return {
    req,
    res,
    result() {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!ended && !text) return { status, data: null };
      try { return { status, data: JSON.parse(text) }; } catch { return { status, data: text }; }
    },
  };
}

async function readJsonBody(req: IncomingMessage, max = 512_000): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > max) throw Object.assign(new Error("request too large"), { code: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function handleRpcMessage(
  msg: any,
  liveGrant: () => aiAccess.AiGrant | null,
  req: IncomingMessage,
  ctx: McpContext,
): Promise<any | undefined> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid JSON-RPC request" } };
  }
  const { id, method, params } = msg;
  const hasValidId = typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
  const isNotification = id === undefined;

  const grant = liveGrant();
  if (!grant) {
    if (isNotification) return undefined;
    return { jsonrpc: "2.0", id: hasValidId ? id : null, error: { code: -32001, message: "Access revoked or expired." } };
  }

  try {
    switch (method) {
      case "initialize": {
        if (!hasValidId) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "initialize requires a request id" } };
        const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-06-18";
        const protocolVersion = SUPPORTED_PROTOCOLS.has(requested) ? requested : "2025-06-18";
        const scopeDesc = grant.scopes === null
          ? "Full agent access."
          : `Scoped access (${grant.mode === "read" ? "read-only" : "read & add"}): ${grant.scopes.join(", ")}.`;
        const instructions = `${PRODUCT} as "${grant.label}". ${scopeDesc} Rules: ${ctx.rules.join(" ")}`;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "bruce-works-os", version: VERSION },
            instructions,
          },
        };
      }
      case "notifications/initialized":
      case "notifications/cancelled":
        return undefined;
      case "ping":
        return isNotification ? undefined : { jsonrpc: "2.0", id, result: {} };
      case "tools/list": {
        if (!hasValidId) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "tools/list requires a request id" } };
        const list = remoteActions(ctx, grant, req);
        return { jsonrpc: "2.0", id, result: { tools: list.map(toolDef) } };
      }
      case "tools/call": {
        if (!hasValidId) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "tools/call requires a request id" } };
        const name = typeof params?.name === "string" ? params.name : "";
        const args = params?.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {};
        // Re-resolve the live grant immediately before dispatching side effects (catches in-flight revokes/narrowing).
        const freshGrant = liveGrant();
        if (!freshGrant) return { jsonrpc: "2.0", id, error: { code: -32001, message: "Access revoked or expired." } };
        const list = remoteActions(ctx, freshGrant, req);
        const action = list.find((a) => toolName(a) === name);
        const text = (v: unknown, isError = false) => ({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }],
            ...(isError ? { isError: true } : {}),
          },
        });
        if (!action) return text(`This connection does not have access to tool "${name}".`, true);
        if (!aiAccess.grantAllowsAction(freshGrant, action)) return text("This AI connection does not have access to that area.", true);
        const built = buildActionRequest(action, args);
        if (!aiAccess.grantAllows(freshGrant, action.method, built.url.split("?")[0])) {
          return text("This AI connection does not have access to that area.", true);
        }
        const out = await ctx.dispatch({ method: action.method, url: built.url, body: built.body, grant: freshGrant, liveGrant });
        if (out.status >= 400) {
          const msgText = typeof (out.data as any)?.error === "string" ? (out.data as any).error : JSON.stringify(out.data);
          return text(msgText || `Request failed (${out.status})`, true);
        }
        return text(out.data);
      }
      default:
        if (isNotification) return undefined;
        return { jsonrpc: "2.0", id: hasValidId ? id : null, error: { code: -32601, message: `Method not found: ${method}` } };
    }
  } catch (e: any) {
    if (isNotification) return undefined;
    return { jsonrpc: "2.0", id: hasValidId ? id : null, error: { code: -32602, message: e?.message ?? "Request failed" } };
  }
}

export async function handleMcpHttp(
  req: IncomingMessage,
  res: ServerResponse,
  mcpBridgeOnly: boolean,
  ctx: McpContext,
): Promise<void> {
  if (!sameOriginOrAbsent(req)) {
    return sendJson(res, 403, { error: "forbidden", message: "Cross-origin MCP requests are not allowed." });
  }

  const method = (req.method ?? "GET").toUpperCase();
  if (method === "DELETE") {
    res.writeHead(204, { "cache-control": "no-store" });
    return void res.end();
  }
  if (method === "GET") {
    res.writeHead(405, { allow: "POST, DELETE", "cache-control": "no-store" });
    return void res.end();
  }
  if (method !== "POST") {
    res.writeHead(405, { allow: "POST, DELETE", "cache-control": "no-store" });
    return void res.end();
  }

  const protoHeader = req.headers["mcp-protocol-version"];
  const protoVersion = typeof protoHeader === "string" ? protoHeader.trim() : "";
  if (protoVersion && !SUPPORTED_PROTOCOLS.has(protoVersion)) {
    return sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: `Unsupported MCP-Protocol-Version: ${protoVersion}` } });
  }

  const pathname = new URL(req.url ?? "/mcp", "http://x").pathname;
  const origin = oauth.publicOriginOf(req);
  const expectedResource = `${origin}${pathname}`;
  const metadataUrl = pathname === "/os/mcp"
    ? `${origin}/.well-known/oauth-protected-resource/os/mcp`
    : `${origin}/.well-known/oauth-protected-resource/mcp`;

  // Pre-flight check before buffering body (without recording lastUsedAt yet).
  if (!ctx.resolveGrant(req, mcpBridgeOnly, expectedResource, false)) {
    return sendJson(res, 401, { error: "unauthorized", message: "Sign in with OAuth or pass a Bearer AI access key." }, {
      "www-authenticate": `Bearer resource_metadata="${metadataUrl}"`,
    });
  }

  let body: any;
  try {
    body = await readJsonBody(req);
  } catch (e: any) {
    const code = e?.code === 413 ? 413 : 400;
    return sendJson(res, code, { jsonrpc: "2.0", id: null, error: { code: -32700, message: code === 413 ? "Request too large" : "Parse error" } });
  }

  // Re-resolve live grant AFTER body arrival so a connection paused/revoked mid-stream never executes.
  if (!ctx.resolveGrant(req, mcpBridgeOnly, expectedResource, true)) {
    return sendJson(res, 401, { error: "unauthorized", message: "Access revoked or expired." }, {
      "www-authenticate": `Bearer resource_metadata="${metadataUrl}"`,
    });
  }

  const liveGrant = () => ctx.resolveGrant(req, mcpBridgeOnly, expectedResource, false);

  if (Array.isArray(body)) {
    if (!BATCH_PROTOCOLS.has(protoVersion)) {
      return sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "JSON-RPC batching is not supported in MCP 2025-06-18" } });
    }
    if (!body.length || body.length > 20) {
      return sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid batch" } });
    }
    const replies = [];
    for (const item of body) {
      const r = await handleRpcMessage(item, liveGrant, req, ctx);
      if (r !== undefined) replies.push(r);
    }
    if (!replies.length) { res.writeHead(202, { "cache-control": "no-store" }); return void res.end(); }
    return sendJson(res, 200, replies);
  }

  const reply = await handleRpcMessage(body, liveGrant, req, ctx);
  if (reply === undefined) {
    res.writeHead(202, { "cache-control": "no-store" });
    return void res.end();
  }
  return sendJson(res, 200, reply);
}
