// Only a provider label and an agent's display name can leave this module.
// Never copy a model id, endpoint, account, YAML fragment or error to the phone.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { parse } from "yaml";
import { isLocalHostname } from "../../src/lib/project-collab.ts";
import { readProfileText } from "../profile-text.ts";
import { homeOf } from "../skills.ts";
import { helperFor, readyCLIs } from "../ai.ts";
import { xai } from "../video.ts";
import { isXai } from "../speech-xai.ts";
import { recordingHelper, summariesEnabled } from "./recording-settings.ts";
import type { Agent, OnlineAi, OnlineAiCompany as Company, OnlineAiGets as Gets } from "./protocol/messages.ts";

const labels = new Map(Object.entries({
  openai: "OpenAI", anthropic: "Anthropic", google: "Google", xai: "xAI", nous: "Nous Research",
  openrouter: "OpenRouter", mistral: "Mistral AI", deepseek: "DeepSeek", groq: "Groq", together: "Together AI",
}));
const aliases = new Map(Object.entries({
  "openai-codex": "openai", codex: "openai", chatgpt: "openai", claude: "anthropic", "claude-code": "anthropic",
  gemini: "google", "google-gemini-cli": "google", "google-ai-studio": "google", grok: "xai", "x-ai": "xai",
  "nous-portal": "nous", "hermes-portal": "nous",
}));
const plain = (value: unknown) => typeof value === "string" ? value.trim() : "";
const makerOf = (model: string) => {
  const name = model.toLowerCase().split("/").at(-1)!;
  if (/^(gpt[-.]|o[134]\b|chatgpt|codex)/.test(name)) return "openai";
  if (/^claude\b/.test(name)) return "anthropic";
  if (/^gemini\b/.test(name)) return "google";
  if (/^grok\b/.test(name)) return "xai";
  if (/^deepseek\b/.test(name)) return "deepseek";
  if (/^mistral\b/.test(name)) return "mistral";
  return "";
};
const HOME_PROVIDER = /^(home|local|ollama|lmstudio|lm-studio|llama-cpp|vllm)$/;
type Settings = { cfg: any; routes: any[] };
/** An agent's own settings file, its usual model first and then what it falls back to. Null: it can't be read whole. */
function settings(id: string): Settings | null {
  if (!/^[a-z0-9_-]{1,40}$/.test(id)) return null;
  try {
    const file = readProfileText(join(homeOf(id), "config.yaml"), 256 * 1024);
    if (!file || file.truncated) return null;
    const cfg = parse(file.text, { schema: "core", maxAliasCount: 0, logLevel: "silent" });
    const routes = [cfg?.model];
    for (const extra of [cfg?.fallback_model, cfg?.fallback_models, cfg?.fallback_providers, cfg?.fallbacks, cfg?.model?.fallbacks, cfg?.model?.fallback]) {
      if (extra) routes.push(...(Array.isArray(extra) ? extra : [extra]));
    }
    return { cfg, routes };
  } catch { return null; }
}
const atHome = (base: string) => { const url = URL.parse(base); return !!url && isLocalHostname(url.hostname); };
/** The companies one route goes through: the service that's asked, and the maker of the model behind it. */
function companiesOf(model: string, explicit: string, base: string): string[] {
  const raw = explicit || (model.includes("/") ? model.split("/")[0] : "");
  const provider = raw.toLowerCase();
  if (atHome(base)) return [];
  if (!base && HOME_PROVIDER.test(provider)) return [];
  const maker = makerOf(model);
  // An unknown model namespace can be an account. Only an explicit provider
  // may supply a custom public label. Never expose a model path.
  const service = aliases.get(provider) ?? (labels.has(provider) ? provider :
    provider === "auto" ? "" : explicit || (raw ? "other" : ""));
  // A gateway and the company behind a hosted model can both receive the request.
  return [service || maker || "other", ...(maker && service && maker !== service ? [maker] : [])];
}
const baseOf = (route: any) => plain(route?.base_url) || plain(route?.api_base);
const readRoute = ({ cfg }: Settings, route: any, first: boolean) => ({
  model: plain(route) || plain(route?.default) || plain(route?.model),
  provider: plain(route?.provider) || (first ? plain(cfg?.provider) : ""),
  base: baseOf(route) || (first ? plain(cfg?.base_url) : ""),
});
function providers(id: string): string[] {
  const own = settings(id);
  return own ? own.routes.flatMap((route, index) => {
    const { model, provider, base } = readRoute(own, route, !index);
    return companiesOf(model, provider, base);
  }) : ["other"];
}
/** The companies behind a model picked for one talk (`provider` and `model` as Hermes names them). A provider the
 *  agent's own settings point at this home stays at home, whatever its model. */
function pickedProviders(id: string, provider: string, model: string): string[] {
  const own = settings(id), name = provider.toLowerCase().replace(/^custom:/, "");
  const custom = [own?.cfg?.custom_providers, own?.cfg?.providers].flatMap((list) => Array.isArray(list) ? list :
    list && typeof list === "object" ? Object.entries(list).map(([key, value]) => ({ name: key, ...(value as object) })) : []);
  const named = custom.find((entry) => plain(entry?.name).toLowerCase() === name);
  const base = named ? baseOf(named) : own?.routes.map((route, index) => readRoute(own, route, !index))
    .find((route) => route.provider.toLowerCase() === provider.toLowerCase())?.base ?? "";
  // "custom" says nothing a person can use: the company is the model's maker, or one that isn't known.
  return companiesOf(model, /^custom(:|$)/.test(provider.toLowerCase()) ? "" : provider, base);
}

const names = (owner: string) => {
  const safe = (s: string) => /^[a-z][a-z -]{0,29}$/i.test(s) &&
    !/^(?:sk-|key-|token-|api-|bearer |user-|account-|localhost)/i.test(s) && s.toLowerCase() !== owner.toLowerCase();
  const company = (provider: string) => {
    const id = labels.has(provider) ? provider : "other";
    return { id, name: labels.get(id) ?? (provider !== "other" && safe(provider) ? provider : "Other AI provider") };
  };
  return { safe, company };
};

/** Who gets one talk, when the model picked for it (`picked`: its id on the card, "provider|model") goes to a company
 *  the agent's own setup doesn't. Undefined: the list the phone has covers it. */
export function talkAi(agent: { id: string; name: string }, picked: string, files: boolean, owner: string): Company[] | undefined {
  const at = picked.indexOf("|");
  if (at < 1) return undefined;
  const usual = new Set(providers(agent.id)), { safe, company } = names(owner);
  const more = [...new Set(pickedProviders(agent.id, picked.slice(0, at), picked.slice(at + 1)))].filter((id) => !usual.has(id));
  if (!more.length) return undefined;
  return more.map((id) => ({ ...company(id), gets: files ? ["chats", "files", "names"] : ["chats", "names"], ...(safe(agent.name) && { by: [agent.name] }) }));
}

/** Who gets a talk as it is set right now: its agent's own companies, and those behind the model picked for it. */
export function chatAi(agent: { id: string; name: string }, picked: { provider: string; model: string } | null, files: boolean, owner: string): Company[] {
  const { safe, company } = names(owner);
  const all = new Set([...providers(agent.id), ...(picked ? pickedProviders(agent.id, picked.provider, picked.model) : [])]);
  return [...all].map((id) => ({ ...company(id), gets: files ? ["chats", "files", "names"] : ["chats", "names"], ...(safe(agent.name) && { by: [agent.name] }) }));
}

type Who = Pick<Agent, "id" | "name" | "voice">;
export function onlineAi(agents: readonly Who[], files: boolean, calls: string | undefined, owner: string): OnlineAi {
  const companies = new Map<string, Company>();
  const { safe, company: named } = names(owner);
  const add = (provider: string, kinds: Gets[], agent?: Who) => {
    const { id, name } = named(provider);
    const key = id + "/" + name;
    const company: Company = companies.get(key) ?? { id, name, gets: [] };
    for (const kind of kinds) if (!company.gets.includes(kind)) company.gets.push(kind);
    if (agent && safe(agent.name)) {
      const by = company.by ??= [];
      if (!by.includes(agent.name)) by.push(agent.name);
    }
    companies.set(key, company);
  };
  const seen = new Map<string, string[]>();
  const routes = (id: string) => {
    if (!seen.has(id)) seen.set(id, providers(id));
    return seen.get(id)!;
  };
  for (const agent of agents) {
    for (const maker of routes(agent.id)) add(maker, files ? ["chats", "files", "names"] : ["chats", "names"], agent);
    if (isXai(agent.voice)) add("xai", ["voices"], agent);
  }
  if (calls) add(calls, ["calls", "names"]);
  // The helpers signed in on this machine answer for much that a phone can press: a suggested reply (the first one there
  // is), a look made in words, a project's picture read into notes, a video watched.
  for (const cli of readyCLIs()) add(cli === "codex" ? "openai" : "anthropic", ["chats", "files"]);
  // Both choices of transcriptSource can use xAI. Even with xaiWhenHomeDown off,
  // recordings over the home hour limit and an explicit redo still use that sign-in.
  if (xai()) add("xai", ["recordings"]);
  if (summariesEnabled()) {
    let helper: string | undefined;
    try { helper = helperFor(recordingHelper()); } catch { helper = recordingHelper() || undefined; }
    if (helper === "codex" || helper === "claude") add(helper === "codex" ? "openai" : "anthropic", ["recordings", "names"]);
    else if (helper) for (const maker of routes(helper)) add(maker, ["recordings", "names"], agents.find(a => a.id === helper));
    else add("other", ["recordings", "names"]);
  }
  const list = [...companies.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const company of list) { company.gets.sort(); company.by?.sort(); }
  return { rev: createHash("sha256").update(JSON.stringify(list)).digest("hex").slice(0, 20), companies: list };
}
