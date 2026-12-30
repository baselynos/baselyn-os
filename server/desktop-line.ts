import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { config } from "./config.ts";
import * as features from "./features.ts";
import { byToken } from "./people.ts";
import { desktopAgentKeys, desktopKeyDigest } from "./desktop-line-keys.ts";

export const LINE_PATH = "/os/api/desktop/line";
export const ACTION_PATH = "/os/api/agent/browser";
export const ACTIONS = ["status", "open", "tabs", "read", "screenshot", "close"] as const;
type Action = typeof ACTIONS[number];
type Identity = { agentId: string; displayName: string };
type Fields = { url?: string; tab?: string };
type RecordValue = Record<string, unknown>;
type Done = { t: "done"; id: string } & (
  { ok: true; result: RecordValue } | { ok: false; error: { code: string; words: string; at?: string } }
);
type Outcome = Done | "closed" | "timeout" | "caller-left" | "invalid-request";

const MARKER = "x-bw-desktop-line";
const BROWSER_HEADERS = ["origin", "sec-fetch-site", "sec-fetch-dest"];
const SECRET = /^bwd_[a-f0-9]{64}$/;
const TAB_ID = /^at-[a-f0-9]{24}$/;
const REQUEST_ID = /^[a-zA-Z0-9_-]{8,64}$/;
const LINE_REFUSALS = new Set(["bad-message", "unknown-action"]);
const COMMON_REFUSALS = new Set([...LINE_REFUSALS, "busy", "too-fast", "failed", "off", "closed"]);
const TAB_REFUSALS = ["no-such-tab", "stopped", "taken-over", "gone", "person-used", "timeout"];
const CAPTURE_REFUSALS = [...TAB_REFUSALS, "stopped-at", "page-changed"];
const ACTION_REFUSALS: Record<Action, readonly string[]> = {
  status: [], tabs: [], close: ["no-such-tab"],
  open: [...TAB_REFUSALS, "too-many-tabs", "never", "not-allowed", "ask-busy", "not-on-screen", "waiting", "proxied", "stopped-at"],
  read: CAPTURE_REFUSALS,
  screenshot: [...CAPTURE_REFUSALS, "screen-busy", "too-big"],
};
const PAGE_ACTIONS = new Set<Action>(["open", "tabs", "read", "screenshot"]);
const STATUS_LIMITS = { actionsPerMinute: 20, readChars: 200_000, shotWidth: 1600 };
const MAX_AGENT_TABS = 4;
const MAX_ALL_TABS = 8;
const MAX_JPEG_BYTES = 2 * 1024 * 1024;
const FIELD_BYTES = 8 * 1024;
const MAX_REQUESTS = 2048; // the desktop remembers each ID until the connection ends
const MAX_BUFFERED = 8 * 1024 * 1024;
const HELLO_MS = 10_000;
const SILENCE_MS = 45_000;
const CALL_MS = 110_000; // address check, the owner's approval window, and navigation
const CLOSED_WORDS = "The owner's desktop browser is closed. You can use the server browser.";

const record = (value: unknown): value is RecordValue => !!value && typeof value === "object" && !Array.isArray(value);
const only = (value: RecordValue, keys: string[]) => Object.keys(value).every((key) => keys.includes(key));
const exact = (value: RecordValue, keys: string[]) => Object.keys(value).length === keys.length && only(value, keys);
const tabId = (value: unknown): value is string => typeof value === "string" && TAB_ID.test(value);
const whole = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER) => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const words = (value: unknown): value is string => typeof value === "string" && !!value.trim() && value.length <= 1024 && !/[\p{Cc}\p{Cf}]/u.test(value);
const actionOf = (value: unknown): value is Action => ACTIONS.some((action) => action === value);
function originalHeaders(req: IncomingMessage) {
  const found = new Map<string, string[]>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase();
    const values = found.get(name) ?? [];
    values.push(req.rawHeaders[i + 1]);
    found.set(name, values);
  }
  return found;
}

function single(headers: Map<string, string[]>, name: string) {
  const values = headers.get(name);
  return values?.length === 1 ? values[0] : undefined;
}

const expectedHost = (headers: Map<string, string[]>) => config.desktopLine.host === single(headers, "host");
const fromBrowser = (headers: Map<string, string[]>) => BROWSER_HEADERS.some((header) => headers.has(header));

export function verifyDesktopAgentKey(req: IncomingMessage): Identity | null {
  const headers = originalHeaders(req);
  if (!expectedHost(headers) || fromBrowser(headers) || headers.has("cookie") || headers.has(MARKER)) return null;
  const key = /^Bearer (\S+)$/.exec(single(headers, "authorization") ?? "")?.[1];
  if (!key || !SECRET.test(key)) return null;
  const digest = desktopKeyDigest(key);
  let identity: Identity | null = null;
  for (const entry of desktopAgentKeys) {
    if (timingSafeEqual(digest, entry.digest)) identity = { agentId: entry.agentId, displayName: entry.displayName };
  }
  return identity;
}

function ownerCookie(value: string | undefined) {
  const match = /^bwos=([^;,\s]+)$/.exec(value ?? "");
  if (!match) return false;
  try { return byToken(decodeURIComponent(match[1]))?.role === "owner"; }
  catch { return false; }
}

// The largest desktop answer is a base64 JPEG of up to 2 MiB. Server-to-app messages stay below 8 KiB.
const wss = new WebSocketServer({ noServer: true, maxPayload: 3 * 1024 * 1024, perMessageDeflate: false });
type Line = {
  ws: WebSocket;
  ready: boolean;
  nonce: string;
  nextId: number;
  lease?: NodeJS.Timeout;
  pending: Map<string, { action: Action; expectedTab?: string; finish: (answer: Outcome) => void }>;
};
let current: Line | undefined;

function retire(line: Line, code?: number, words?: string) {
  if (current !== line) return;
  current = undefined;
  clearTimeout(line.lease);
  for (const { finish } of line.pending.values()) finish("closed");
  if (code !== undefined) line.ws.close(code, words);
}

function lease(line: Line, ms: number, code: number, words: string) {
  clearTimeout(line.lease);
  line.lease = setTimeout(() => retire(line, code, words), ms).unref();
}

function send(line: Line, frame: string) {
  if (line.ws.bufferedAmount + Buffer.byteLength(frame) > MAX_BUFFERED) {
    retire(line, 1008, "Too much is waiting to send to the desktop browser.");
    return;
  }
  line.ws.send(frame, (err) => { if (err) { retire(line); line.ws.terminate(); } });
}

function appInfo(app: unknown) {
  return record(app) && exact(app, ["name", "version", "platform"]) &&
    Object.values(app).every((value) => typeof value === "string" && value.length > 0 && value.length <= 128);
}

function hello(m: RecordValue) {
  const { app, actions } = m;
  return exact(m, ["t", "v", "app", "actions"]) && m.v === 1 && appInfo(app) &&
    Array.isArray(actions) && actions.length === ACTIONS.length && ACTIONS.every((action) => actions.includes(action));
}

function originOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch { return null; }
}

function plainOrigin(value: unknown) {
  return typeof value === "string" && originOf(value) === value;
}

function allowedHost(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 253) return false;
  try { return new URL(`https://${value}`).hostname === value; } catch { return false; }
}

const PAGE_FIELDS = ["tab", "url", "title"];
function page(value: RecordValue) {
  return tabId(value.tab) && typeof value.url === "string" && typeof value.title === "string";
}

function jpeg(value: unknown) {
  if (typeof value !== "string" || !value || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return value.length / 4 * 3 - padding <= MAX_JPEG_BYTES;
}

function validResult(action: Action, result: RecordValue): boolean {
  switch (action) {
    case "status": {
      const { app, tabs, always, limits } = result;
      return exact(result, ["app", "tabs", "always", "limits"]) && appInfo(app) &&
        record(tabs) && exact(tabs, ["mine", "maxMine", "maxAll"]) && whole(tabs.mine, 0, MAX_AGENT_TABS) &&
        tabs.maxMine === MAX_AGENT_TABS && tabs.maxAll === MAX_ALL_TABS &&
        Array.isArray(always) && always.every(allowedHost) && record(limits) &&
        exact(limits, Object.keys(STATUS_LIMITS)) && Object.entries(STATUS_LIMITS).every(([name, max]) => limits[name] === max);
    }
    case "open":
      return exact(result, [...PAGE_FIELDS, "loading"]) && page(result) && result.loading === false;
    case "tabs":
      return exact(result, ["tabs"]) && Array.isArray(result.tabs) && result.tabs.length <= MAX_AGENT_TABS && result.tabs.every((tab) =>
        record(tab) && only(tab, [...PAGE_FIELDS, "loading", "personUsed", "stoppedAt"]) && tabId(tab.tab) &&
        typeof tab.loading === "boolean" && (tab.stoppedAt === null || plainOrigin(tab.stoppedAt)) &&
        (tab.personUsed === true
          ? [tab.url, tab.title].every((value) => value === undefined || value === "")
          : tab.personUsed === false && typeof tab.url === "string" && typeof tab.title === "string"));
    case "read":
      return exact(result, [...PAGE_FIELDS, "text", "chars", "cut"]) && page(result) &&
        typeof result.text === "string" && result.text.length <= STATUS_LIMITS.readChars && whole(result.chars, 0) && typeof result.cut === "boolean";
    case "screenshot":
      return exact(result, [...PAGE_FIELDS, "type", "width", "height", "data"]) && page(result) &&
        result.type === "image/jpeg" && whole(result.width, 1, STATUS_LIMITS.shotWidth) && whole(result.height, 1) && jpeg(result.data);
    case "close":
      return exact(result, ["tab", "closed"]) && tabId(result.tab) && result.closed === true;
  }
}

function done(m: RecordValue, id: string, action: Action, expectedTab?: string): Done | null {
  const { ok, result, error } = m;
  if (ok === true && exact(m, ["t", "id", "ok", "result"]) && record(result) && validResult(action, result) &&
      (expectedTab === undefined || result.tab === expectedTab)) return { t: "done", id, ok, result };
  if (ok !== false || !exact(m, ["t", "id", "ok", "error"]) || !record(error) || !only(error, ["code", "words", "at"]) ||
      typeof error.code !== "string" || (!COMMON_REFUSALS.has(error.code) && !ACTION_REFUSALS[action].includes(error.code)) || !words(error.words)) return null;
  const { code, words: message, at } = error;
  if (Object.hasOwn(error, "at") && (typeof at !== "string" || !plainOrigin(at))) return null;
  return { t: "done", id, ok, error: { code, words: message, ...(typeof at === "string" ? { at } : {}) } };
}

function receive(line: Line, data: Buffer, binary: boolean) {
  if (current !== line) return;
  let m: unknown;
  try { if (!binary) m = JSON.parse(data.toString("utf8")); } catch { /* refused below */ }
  if (record(m)) {
    if (!line.ready && m.t === "hello" && hello(m)) {
      line.ready = true;
      lease(line, SILENCE_MS, 4003, "silent");
      send(line, '{"t":"welcome","v":1}');
      return;
    }
    if (line.ready) {
      if ((m.t === "ping" || m.t === "pong") && only(m, ["t"])) {
        lease(line, SILENCE_MS, 4003, "silent");
        if (m.t === "ping") send(line, '{"t":"pong"}');
        return;
      }
      if (m.t === "refused" && exact(m, ["t", "code", "words"]) && typeof m.code === "string" && LINE_REFUSALS.has(m.code) && words(m.words)) return;
      if (m.t === "done" && typeof m.id === "string" && REQUEST_ID.test(m.id)) {
        const pending = line.pending.get(m.id);
        if (!pending) return; // An expired or unrelated ID cannot complete any call.
        const reply = done(m, m.id, pending.action, pending.expectedTab);
        if (reply) { pending.finish(reply); return; }
      }
    }
  }
  retire(line, 1008, "The browser sent a message this OS couldn't read.");
}

export function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
  if (!features.on("desktopLine")) {
    socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    return;
  }
  const headers = originalHeaders(req);
  if (req.url !== LINE_PATH || !expectedHost(headers) || fromBrowser(headers) || headers.has("authorization") ||
      single(headers, MARKER) !== "1" || !ownerCookie(single(headers, "cookie"))) {
    socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (current) retire(current, 4000, "replaced");
    const line: Line = { ws, ready: false, nonce: randomBytes(12).toString("hex"), nextId: 0, pending: new Map() };
    current = line;
    lease(line, HELLO_MS, 4002, "no hello");
    ws.on("message", (data, binary) => receive(line, data as Buffer, binary));
    ws.on("close", () => retire(line));
    ws.on("error", () => { retire(line); ws.terminate(); });
  });
}

export const isActionPath = (path: string) => path === ACTION_PATH || path.startsWith(ACTION_PATH + "/");

async function readFields(req: IncomingMessage, action: Action): Promise<Fields | "invalid" | "too-large"> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let value: unknown;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length;
      if (bytes > FIELD_BYTES) return "too-large";
      chunks.push(chunk);
    }
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch { return "invalid"; }
  if (!record(value)) return "invalid";
  const tab = tabId(value.tab) ? value.tab : undefined;
  if (action === "open") {
    if (!only(value, ["url", "tab"]) || typeof value.url !== "string" || value.url.length > 2048 ||
        !originOf(value.url) || (Object.hasOwn(value, "tab") && !tab)) return "invalid";
    return tab ? { url: value.url, tab } : { url: value.url };
  }
  if (action === "status" || action === "tabs") return only(value, []) ? {} : "invalid";
  return only(value, ["tab"]) && tab ? { tab } : "invalid";
}

function relay(identity: Identity, action: Action, fields: Fields, res: ServerResponse): Promise<Outcome> | Outcome {
  const line = current;
  if (!line?.ready || line.ws.readyState !== WebSocket.OPEN) return "closed";
  if (res.destroyed) return "caller-left";
  if (line.nextId >= MAX_REQUESTS) {
    retire(line, 4008, "The desktop browser needs a fresh connection.");
    return "closed";
  }
  const id = `req_${line.nonce}_${(line.nextId + 1).toString(36)}`;
  const frame = JSON.stringify({ t: "do", id, agent: { id: identity.agentId, name: identity.displayName }, action, ...fields });
  if (Buffer.byteLength(frame) > FIELD_BYTES) return "invalid-request";
  line.nextId++;
  return new Promise((resolve) => {
    const finish = (outcome: Outcome) => {
      clearTimeout(timer);
      res.off("close", callerLeft);
      line.pending.delete(id);
      resolve(outcome);
    };
    const callerLeft = () => finish("caller-left");
    const timer = setTimeout(() => finish("timeout"), CALL_MS).unref();
    line.pending.set(id, { action, expectedTab: action === "open" ? undefined : fields.tab, finish });
    res.once("close", callerLeft);
    send(line, frame);
  });
}

type Json = (res: ServerResponse, status: number, body: unknown) => void;
export async function handleAction(req: IncomingMessage, res: ServerResponse, json: Json) {
  if (!features.on("desktopLine")) return json(res, 404, { error: features.FEATURE_OFF });
  const action = req.url?.slice(ACTION_PATH.length + 1);
  if (req.method !== "POST" || !actionOf(action) || req.url !== `${ACTION_PATH}/${action}`) return json(res, 404, { error: "That browser action wasn't found." });
  const identity = verifyDesktopAgentKey(req);
  if (!identity) return json(res, 401, { error: "This action needs a desktop browser agent key for this OS." });

  const fields = await readFields(req, action);
  if (typeof fields === "string") {
    audit(identity, action, null, "invalid-request");
    if (fields === "too-large") {
      res.setHeader("connection", "close");
      return json(res, 413, { error: "That browser request is too large." });
    }
    if (!res.destroyed) return json(res, 400, { error: "Send only the fields this browser action needs, with a valid page address or tab where required." });
    return;
  }
  const outcome = await relay(identity, action, fields, res);
  const returnedOrigin = typeof outcome === "object" ? originOf(outcome.ok ? outcome.result.url : outcome.error.at) : null;
  audit(identity, action, returnedOrigin ?? originOf(fields.url), typeof outcome === "string" ? outcome : outcome.ok ? "ok" : "refused");
  if (res.destroyed || outcome === "caller-left") return;
  if (outcome === "closed") return json(res, 503, { error: CLOSED_WORDS });
  if (outcome === "timeout") return json(res, 504, { error: "The desktop browser took too long to answer. You can use the server browser." });
  if (outcome === "invalid-request") return json(res, 400, { error: "That page address is too long to send to the desktop browser." });
  const contentTrust = outcome.ok && PAGE_ACTIONS.has(action) ? "untrusted page content" : undefined;
  json(res, 200, { ...outcome, contentTrust });
}

function audit(identity: Identity, action: Action, origin: string | null, outcome: string) {
  console.info("bwos: desktop browser", JSON.stringify({ agentId: identity.agentId, action, origin, outcome }));
}
