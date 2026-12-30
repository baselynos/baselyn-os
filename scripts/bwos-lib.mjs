// Shared by `bwos` (the CLI) and `bwos-mcp` (the MCP server): where the OS is, whose key, and how an action from the
// OS's own catalog (GET /os/api/agent/actions, server/agent-routes.ts) becomes one HTTP request. No dependencies.
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { homedir, platform } from "node:os";
import { basename, join } from "node:path";

// Where this computer keeps its key: the Keychain service (macOS), or a file by that name. BWOS_KEYCHAIN names another
// OS's (a computer connected from Settings → Sign-ins → Connect a computer, scripts/bwos-connect.sh: "<its os>-agent"),
// so one computer can hold a key to more than one OS.
export const KEYCHAIN_SERVICE = process.env.BWOS_KEYCHAIN && /^[a-z0-9][a-z0-9-]{1,60}$/.test(process.env.BWOS_KEYCHAIN) ? process.env.BWOS_KEYCHAIN : "bruce-works-os-agent";
const KEY_FILE = join(homedir(), ".config", "bwos", process.env.BWOS_KEYCHAIN ? `${KEYCHAIN_SERVICE}.key` : "agent-key");

// The OS's env file on the machine it runs on: BWOS_ENV, else the owner's (~/.config/bruce-works-os/env), else the one
// install here whose env holds agent keys (another person's OS from deploy/template: ~/.config/<name>/env).
function vmEnv() {
  if (process.env.BWOS_ENV) return process.env.BWOS_ENV;
  const bruce = join(homedir(), ".config", "bruce-works-os", "env");
  if (existsSync(bruce)) return bruce;
  try {
    const dir = join(homedir(), ".config");
    const hits = readdirSync(dir).map((n) => join(dir, n, "env")).filter((f) => { try { return readFileSync(f, "utf8").includes("BWOS_AGENT_KEYS="); } catch { return false; } });
    if (hits.length === 1) return hits[0];
  } catch {}
  return bruce;
}
const VM_ENV = vmEnv();
const vmKeys = () => {
  const line = readFileSync(VM_ENV, "utf8").split("\n").find((l) => l.startsWith("BWOS_AGENT_KEYS=")) ?? "";
  return line.slice("BWOS_AGENT_KEYS=".length).trim().replace(/^["']|["']$/g, "").split(",").map((p) => p.trim().split(":")).filter(([a]) => a);
};

/** Where the OS runs (Mira, or another person's VM) the agent keys are in the OS's env file; anywhere else it's the Keychain. */
export const onVm = () => existsSync(VM_ENV);
// on a VM with a single agent (Alix on Kira's) that's who you are; on the owner's, Mira unless BWOS_AGENT says otherwise
export const agentName = () => process.env.BWOS_AGENT || (onVm() ? (() => { const keys = vmKeys(); return keys.length === 1 ? keys[0][0] : keys.some(([a]) => a === "mira") ? "mira" : (keys[0]?.[0] || "agent"); })() : "claude");
// Where the OS answers: BWOS_URL, else (on a computer that isn't the OS's own) the address saved beside its key in
// ~/.config/bwos/url, else this machine. A computer connected to another OS always comes with its own BWOS_URL.
const URL_FILE = join(homedir(), ".config", "bwos", "url");
function savedUrl() {
  if (process.env.BWOS_KEYCHAIN || onVm()) return "";
  try {
    const url = new URL(readFileSync(URL_FILE, "utf8").trim());
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.origin : "";
  } catch { return ""; }
}
export const baseUrl = () => (process.env.BWOS_URL || savedUrl() || "http://127.0.0.1:4100").replace(/\/+$/, "");

export function key() {
  if (process.env.BWOS_AGENT_KEY) return process.env.BWOS_AGENT_KEY.trim();
  const agent = agentName();
  if (onVm()) {
    const pairs = vmKeys();
    const hit = pairs.find(([a, k]) => a === agent && k);
    if (hit) return hit[1];
    throw new Error(`no Baselyn OS key for agent "${agent}" on this machine (known: ${pairs.map(([a]) => a).filter(Boolean).join(", ") || "none"})`);
  }
  if (platform() === "darwin") {
    try {
      const k = execFileSync("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", agent, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      if (k) return k;
    } catch {}
  }
  if (existsSync(KEY_FILE)) {
    if ((statSync(KEY_FILE).mode & 0o077) !== 0) throw new Error(`${KEY_FILE} must be readable by you only (chmod 600)`);
    return readFileSync(KEY_FILE, "utf8").trim();
  }
  if (process.env.BWOS_KEYCHAIN) throw new Error(`this computer has no key for that OS (${KEYCHAIN_SERVICE}). Connect it again there: Settings → Sign-ins → Connect a computer`);
  throw new Error(`no Baselyn OS key for agent "${agent}". Connect this computer in Settings → Sign-ins → Connect a computer.`);
}

const DESKTOP_BROWSER_PATH = "/os/api/agent/browser";
export const isDesktopBrowserPath = (path) => path === DESKTOP_BROWSER_PATH || path.startsWith(DESKTOP_BROWSER_PATH + "/");
export const desktopAgentKey = () => process.env.BWOS_DESKTOP_AGENT_KEY?.trim();

/** One request to the OS. `file` streams a local file as the body. Resolves { status, data }. */
export function request(method, path, { query = {}, body, file, timeoutMs = 10 * 60_000, headers: extra = {} } = {}) {
  const u = new URL(baseUrl() + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  if (u.pathname === DESKTOP_BROWSER_PATH) throw new Error("Give a desktop browser action after " + DESKTOP_BROWSER_PATH + ".");
  const desktop = isDesktopBrowserPath(u.pathname);
  if (desktop && u.protocol !== "https:" &&
      !(u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname))) {
    throw new Error("Desktop browser actions require HTTPS unless the OS is on loopback.");
  }
  const credential = desktop ? desktopAgentKey() : key();
  if (desktop && !credential) throw new Error("Desktop browser actions need BWOS_DESKTOP_AGENT_KEY for this OS.");
  const headers = { ...extra, authorization: `Bearer ${credential}`, "user-agent": "bwos/1", accept: "application/json" };
  let payload = null;
  if (file) {
    headers["content-type"] = "application/octet-stream";
    headers["content-length"] = String(statSync(file).size);
  } else if (body !== undefined) {
    payload = Buffer.from(JSON.stringify(body));
    headers["content-type"] = "application/json";
    headers["content-length"] = String(payload.length);
  }
  const mod = u.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(u, { method, headers, timeout: timeoutMs }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        let data = text;
        try { data = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode ?? 0, data });
      });
    });
    req.on("timeout", () => req.destroy(new Error(`no answer from ${u.origin} in ${Math.round(timeoutMs / 1000)} s`)));
    req.on("error", (e) => reject(new Error(`can't reach Baselyn OS at ${u.origin}: ${e.message}`)));
    if (file) createReadStream(file).on("error", reject).pipe(req);
    else req.end(payload ?? undefined);
  });
}

/** The OS's catalog for this agent: { agent, product, owner, rules, actions }. */
export async function catalog() {
  const r = await request("GET", "/os/api/agent/actions", { timeoutMs: 15_000 });
  if (r.status !== 200) throw new Error(errorText(r));
  return r.data;
}

export const errorText = (r) => `${r.status}: ${typeof r.data === "object" && r.data?.error ? r.data.error : String(r.data).slice(0, 300)}`;

/** Coerce a CLI string to the param's type ("@file" reads the file, except for a literal param: a note's words are
 *  taken as written, so "@Target at 5" is those words and never a file's). */
export function coerce(raw, type, literal = false) {
  let v = raw;
  if (!literal && typeof v === "string" && v.startsWith("@") && v.length > 1) v = readFileSync(v.slice(1), "utf8");
  if (typeof v !== "string") return v;
  if (type === "number") { const n = Number(v); if (!Number.isFinite(n)) throw new Error(`"${raw}" isn't a number`); return n; }
  if (type === "boolean") return v === "true" || v === "1" || v === "yes";
  if (type === "array") { try { const j = JSON.parse(v); if (Array.isArray(j)) return j; } catch {} return v.split(",").map((x) => x.trim()).filter(Boolean); }
  if (type === "object") { try { return JSON.parse(v); } catch { throw new Error(`"${String(raw).slice(0, 40)}…" isn't JSON`); } }
  return v;
}

/** Run one catalog action with named args ({ ...params, file }). */
export async function run(action, args = {}) {
  let path = action.path;
  const query = {}, body = {};
  for (const [k, p] of Object.entries(action.params ?? {})) {
    let v = args[k];
    if (v === undefined || v === null || v === "") {
      if (k === "name" && action.upload && args.file) v = basename(String(args.file));
      else if (p.required) throw new Error(`${action.name}: ${k} is required (${p.desc})`);
      else continue;
    }
    if (p.in === "path") path = path.replace(`:${k}`, encodeURIComponent(String(v)));
    else if (p.in === "query") query[k] = v;
    else body[k] = v;
  }
  const unknown = Object.keys(args).filter((k) => k !== "file" && !(k in (action.params ?? {})));
  if (unknown.length) throw new Error(`${action.name} doesn't take ${unknown.join(", ")} (it takes ${Object.keys(action.params ?? {}).join(", ") || "nothing"})`);
  // an action that takes a Library path or a local file (uploadOr): with a file, that's the body and the rest is the query
  if (action.uploadOr && args.file) {
    if (!existsSync(String(args.file)) || !statSync(String(args.file)).isFile()) throw new Error(`no file at ${args.file}`);
    return request(action.method, path, { query: { ...query, ...body, from: basename(String(args.file)) }, file: String(args.file) });
  }
  if (action.upload) {
    if (!args.file) throw new Error(`${action.name}: give the file to upload`);
    if (!existsSync(String(args.file)) || !statSync(String(args.file)).isFile()) throw new Error(`no file at ${args.file}`);
    return request(action.method, path, { query, file: String(args.file) });
  }
  return request(action.method, path, { query, body: action.method === "GET" ? undefined : body });
}
