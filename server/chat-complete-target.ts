// Where chat autocomplete's words may go (server/chat-complete.ts; config crew.complete). No config is read here, so the
// tests load it on its own; server/config.ts parses the config through parseComplete.
//
//  - The model asked first (crew.complete) is a LOCAL one: this machine, the home network or the tailnet (loopback, the
//    private IPv4 ranges, Tailscale's 100.64/10, IPv6 loopback and fc00::/7; never link-local or a metadata address:
//    remote-fence.ts ownNetworkIp). An address written as numbers is checked when the config is read and again right
//    before each request; a name is checked on every address it resolves to as the socket connects (lookupFor), so a
//    name that resolves to the public internet never gets a word, even with the fallback off.
//  - The second one (crew.complete.fallback, only with "on": true) may be anywhere but link-local, multicast or a cloud's
//    metadata service (remote-fence.ts blockedRemoteIp), and may stand alone with no local crew.complete.url (cloud-only).
//    Its key (BWOS_COMPLETE_KEY) never goes over plain http:// to another machine: a keyed fallback is https://, or
//    http:// to this machine only (localhost, 127/8, ::1), and then every address its name resolves to must be this
//    machine's too.
//  - Supported kinds: "ollama" (/api/generate), "openai" (/chat/completions), and "anthropic" (/v1/messages).
//  - No redirect is followed (the request is made with redirect: "error").
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP } from "node:net";
import { blockedRemoteIp, FenceError, ownNetworkIp } from "./remote-fence.ts";
import { promptFor } from "../src/lib/chat-complete.ts";

export type CompleteRaw = {
  url?: string; model?: string; kind?: string; timeoutMs?: number;
  /** how many tokens the answer may be (8 to 256, default 42); 0 sends no limit (not allowed for anthropic) */
  maxTokens?: number;
  /** stop at the end of the first line (ollama/openai only; default true; false for a server that refuses "stop"; anthropic omits whitespace stop_sequences and shape() takes the first line) */
  stop?: boolean;
  /** 0 to 2 (0 to 1 for anthropic; default 0.2 for ollama/openai, omitted for anthropic); null sends none */
  temperature?: number | null;
  /** openai only: the name the token limit goes under, "max_tokens" (default) or "max_completion_tokens" */
  tokenField?: string;
  /** anthropic only: adaptive thinking mode ("disabled", "between_tools", or "adaptive") */
  thinking?: string | null;
  /** anthropic only: reasoning effort ("low", "medium", "high", "xhigh", or "max") */
  effort?: string | null;
};
export type CompleteModel = {
  url: string; model: string; kind: "ollama" | "openai" | "anthropic"; timeoutMs: number;
  maxTokens: number; stop: boolean; temperature: number | null; tokenField: "max_tokens" | "max_completion_tokens";
  thinking: "disabled" | "between_tools" | "adaptive" | null;
  effort: "low" | "medium" | "high" | "xhigh" | "max" | null;
};
export type CompleteModels = { local: CompleteModel | null; fallback: CompleteModel | null };

const ANTHROPIC_VERSION = "2023-06-01";

const strip = (host: string) => host.replace(/^\[|\]$/g, "");
/** Is this address this machine (127/8, ::1, ::ffff:127.x.x.x)? */
export function loopbackIp(ip: string): boolean {
  const h = strip(ip).toLowerCase();
  if (isIP(h) === 4) return h.startsWith("127.");
  if (isIP(h) !== 6) return false;
  let c = "";
  try { c = new URL(`http://[${h}]`).hostname; } catch { return false; } // the address written the one canonical way
  if (c === "[::1]") return true;
  const mapped = /^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/.exec(c); // ::ffff:127.0.0.1 is [::ffff:7f00:1]
  return !!mapped && parseInt(mapped[1], 16) >> 8 === 127;
}
/** Is this host, as written in an address, this machine? */
export const loopbackHost = (host: string) => /^(?:localhost|[a-z0-9-]+\.localhost)\.?$/i.test(strip(host)) || loopbackIp(host);

/** Plain words for why a model's address can't be used, or null. `role`: which one it is; `keyed`: a key would go with it. */
export function refusal(url: URL, role: "local" | "fallback", keyed: boolean): string | null {
  if (url.protocol !== "http:" && url.protocol !== "https:") return "must be an http:// or https:// address";
  if (url.username || url.password || url.search || url.hash || url.href.includes("?") || url.href.includes("#")) return "must be a plain address with no sign-in, query or fragment";
  const host = strip(url.hostname);
  if (!host) return "has no computer name in it";
  if (role === "local") {
    if (isIP(host) && !ownNetworkIp(host)) return "must be on this machine or your own network (the local model gets every draft); put a model on the internet under fallback";
    return null;
  }
  if (isIP(host) && blockedRemoteIp(host)) return "can't be a link-local, multicast or metadata address";
  if (keyed && url.protocol === "http:" && !loopbackHost(host)) return "must be https:// when it has a key (BWOS_COMPLETE_KEY): a key never goes over plain http to another machine";
  return null;
}

const num = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return v === undefined || v === null || v === "" || !Number.isFinite(n) ? d : Math.min(hi, Math.max(lo, Math.round(n)));
};
function model(c: CompleteRaw | undefined, what: string, role: "local" | "fallback", timeout: number, keyed: boolean, warn: (m: string) => void): CompleteModel | null {
  if (!c || typeof c !== "object") return null;
  if (typeof c.url !== "string" || !c.url.trim()) { warn(`bwos: ${what}.url must be an http:// or https:// address; chat autocomplete leaves it out`); return null; }
  let u: URL;
  try { u = new URL(String(c.url).trim()); } catch { warn(`bwos: ${what}.url isn't an address; chat autocomplete leaves it out`); return null; }
  const why = refusal(u, role, keyed);
  if (why) { warn(`bwos: ${what}.url ${why}; chat autocomplete leaves it out`); return null; }
  const name = typeof c.model === "string" ? c.model.trim() : "";
  if (!/^[\w.:/@+-]{1,120}$/.test(name)) { warn(`bwos: ${what}.model must be a model's name; chat autocomplete leaves it out`); return null; }
  const kind = c.kind === "openai" ? "openai" : c.kind === "anthropic" ? "anthropic" : c.kind === undefined || c.kind === "ollama" ? "ollama" : null;
  if (!kind) { warn(`bwos: ${what}.kind must be "ollama", "openai" or "anthropic"; chat autocomplete leaves it out`); return null; }
  const tokenField = c.tokenField === undefined || c.tokenField === "max_tokens" ? "max_tokens" : c.tokenField === "max_completion_tokens" ? "max_completion_tokens" : null;
  if (!tokenField) { warn(`bwos: ${what}.tokenField must be "max_tokens" or "max_completion_tokens"; chat autocomplete leaves it out`); return null; }
  if (c.stop !== undefined && typeof c.stop !== "boolean") { warn(`bwos: ${what}.stop must be true or false; chat autocomplete leaves it out`); return null; }
  const maxTemp = kind === "anthropic" ? 1 : 2;
  const t = c.temperature;
  if (t !== undefined && t !== null && !(typeof t === "number" && Number.isFinite(t) && t >= 0 && t <= maxTemp)) { warn(`bwos: ${what}.temperature must be 0 to ${maxTemp}, or null; chat autocomplete leaves it out`); return null; }
  const mt: unknown = c.maxTokens;
  const zeroTokens = (typeof mt === "number" || (typeof mt === "string" && mt.trim() !== "")) && Number(mt) === 0;
  if (kind === "anthropic" && zeroTokens) { warn(`bwos: ${what}.maxTokens must be 8 to 256 for anthropic; chat autocomplete leaves it out`); return null; }
  const rawThinking: unknown = c.thinking;
  const thinking = rawThinking === undefined
    ? (kind === "anthropic" ? (/^claude-sonnet-5-5\b/i.test(name) ? "between_tools" : /^claude-haiku-5-5\b/i.test(name) ? "disabled" : null) : null)
    : rawThinking === null ? null
      : typeof rawThinking === "string" && (rawThinking === "disabled" || rawThinking === "between_tools" || rawThinking === "adaptive") ? rawThinking : undefined;
  if (thinking === undefined) { warn(`bwos: ${what}.thinking must be "disabled", "between_tools" or "adaptive"; chat autocomplete leaves it out`); return null; }
  const rawEffort: unknown = c.effort;
  const effort = rawEffort === undefined
    ? (kind === "anthropic" && /^claude-(?:sonnet|haiku)-5-5\b/i.test(name) ? "low" : null)
    : rawEffort === null ? null
      : typeof rawEffort === "string" && (rawEffort === "low" || rawEffort === "medium" || rawEffort === "high" || rawEffort === "xhigh" || rawEffort === "max") ? rawEffort : undefined;
  if (effort === undefined) { warn(`bwos: ${what}.effort must be "low", "medium", "high", "xhigh" or "max"; chat autocomplete leaves it out`); return null; }
  const maxTokens = zeroTokens ? 0 : num(c.maxTokens, 8, 256, 42);
  return {
    url: u.href.replace(/\/+$/, ""), model: name, kind, timeoutMs: num(c.timeoutMs, 300, 3_000, timeout),
    maxTokens, stop: c.stop !== false, temperature: t === null ? null : t === undefined ? (kind === "anthropic" ? null : 0.2) : t, tokenField,
    thinking, effort,
  };
}
/** Config crew.complete → the models, or null (no autocomplete on this OS). `key`: BWOS_COMPLETE_KEY, if it's set. */
export function parseComplete(c: (CompleteRaw & { fallback?: CompleteRaw & { on?: boolean } }) | undefined, o: { key?: string; warn?: (m: string) => void } = {}): CompleteModels | null {
  if (!c || typeof c !== "object") return null;
  const warn = o.warn ?? ((m: string) => console.warn(m));
  const hasLocal = c.url !== undefined || c.model !== undefined;
  const local = hasLocal ? model(c, "crew.complete", "local", 1_800, false, warn) : null;
  if (hasLocal && !local) return null;
  const f = c.fallback;
  const fallback = f && f.on === true ? model(f, "crew.complete.fallback", "fallback", 1_500, !!o.key, warn) : null;
  if (!local && !fallback) return null;
  return { local, fallback };
}

/** Right before a request: the address (as numbers) is still one this model may reach, and a key may go with it. Throws
 *  FenceError. A name's addresses are checked on the socket (lookupFor). */
export function checkTarget(m: CompleteModel, role: "local" | "fallback", keyed: boolean) {
  const why = refusal(new URL(m.url), role, keyed);
  if (why) throw new FenceError(`chat autocomplete's ${role} model ${why}`);
}

type Resolve = (host: string, options: { all: true }, callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;
/** A `lookup` for the socket: the name's addresses, refusing the connection when any of them isn't allowed. */
export function fencedBy(ok: (ip: string) => boolean, resolve: Resolve = dnsLookup as unknown as Resolve) {
  return (host: string, options: { all?: boolean; family?: number } | number | undefined, callback: (...args: any[]) => void) => {
    const opts = typeof options === "object" && options ? options : {};
    if (isIP(strip(host))) { // undici may hand an address over as is
      return ok(strip(host)) ? (opts.all ? callback(null, [{ address: strip(host), family: isIP(strip(host)) }]) : callback(null, strip(host), isIP(strip(host)))) : callback(new FenceError("refused"));
    }
    resolve(host, { ...opts, all: true } as { all: true }, (error, addresses) => {
      if (error) return callback(error);
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length || list.some((a) => !ok(a.address))) return callback(new FenceError("refused"));
      if (opts.all) callback(null, list);
      else callback(null, list[0].address, list[0].family);
    });
  };
}
/** The lookup a model's socket uses: the local model's addresses must be the owner's own network; a keyed fallback over
 *  http, this machine's; any other fallback, anything but link-local, multicast or metadata. */
export function lookupFor(m: CompleteModel, role: "local" | "fallback", keyed: boolean, resolve?: Resolve) {
  if (role === "local") return fencedBy(ownNetworkIp, resolve);
  if (keyed && m.url.startsWith("http:")) return fencedBy(loopbackIp, resolve);
  return fencedBy((ip) => !blockedRemoteIp(ip), resolve);
}

/** What's sent: the model's own API, the options the config allows (chat-complete-target.ts CompleteRaw). */
export function requestFor(m: CompleteModel, prefix: string) {
  const p = promptFor(prefix);
  if (m.kind === "ollama") {
    const options: Record<string, unknown> = {};
    if (m.maxTokens) options.num_predict = m.maxTokens;
    if (m.temperature !== null) options.temperature = m.temperature;
    if (m.stop) options.stop = ["\n"];
    return { url: `${m.url}/api/generate`, body: { model: m.model, system: p.system, prompt: p.user, stream: false, keep_alive: "15m", options } };
  }
  if (m.kind === "anthropic") {
    const u = new URL(m.url);
    const path = u.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
    const body: Record<string, unknown> = {
      model: m.model,
      max_tokens: m.maxTokens || 42,
      system: p.system,
      messages: [{ role: "user", content: p.user }],
    };
    if (m.temperature !== null) body.temperature = m.temperature;
    if (m.thinking) body.thinking = { type: m.thinking };
    if (m.effort) body.output_config = { effort: m.effort };
    return { url: `${u.origin}${path}/v1/messages`, body };
  }
  const body: Record<string, unknown> = { model: m.model, stream: false, messages: [{ role: "system", content: p.system }, { role: "user", content: p.user }] };
  if (m.maxTokens) body[m.tokenField] = m.maxTokens;
  if (m.temperature !== null) body.temperature = m.temperature;
  if (m.stop) body.stop = ["\n"];
  return { url: `${m.url}/chat/completions`, body };
}

/** Request headers for the target's API (Anthropic uses x-api-key + anthropic-version; Ollama/OpenAI use Bearer). */
export function headersFor(m: CompleteModel, key?: string): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (m.kind === "anthropic") {
    h["anthropic-version"] = ANTHROPIC_VERSION;
    if (key) h["x-api-key"] = key;
  } else if (key) {
    h.authorization = `Bearer ${key}`;
  }
  return h;
}

/** Pull completion words from the target's JSON body, or null when missing / unusable. */
export function extractWords(m: CompleteModel, data: any): string | null {
  if (m.kind === "ollama") return typeof data?.response === "string" ? data.response : null;
  if (m.kind === "anthropic") {
    if (!Array.isArray(data?.content)) return null;
    const texts = data.content.filter((b: any) => b && b.type === "text" && typeof b.text === "string");
    return texts.length ? texts.map((b: any) => b.text).join("") : null;
  }
  const w = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text;
  return typeof w === "string" ? w : null;
}
