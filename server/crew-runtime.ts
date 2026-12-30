// Crew → which model answers, how hard it thinks, and how full its context is — per chat, through Hermes' own API server.
// Nothing here edits a profile's config.yaml or .env; every choice lives on one Hermes session:
//   • model   POST /api/sessions/{id}/model pins the session to {provider, model} (Hermes' session "model lock": kept on the
//             session row, it beats the profile default and any /model override). Hermes has no unlock, so going back to
//             Default after a pick re-pins the profile's own model.
//   • effort  model_options.reasoning on each turn's /chat/stream body ("none" turns thinking off). Hermes clamps it to
//             what the route accepts; this file only offers levels the route takes (agent/reasoning_effort.py).
//   • context Codex "-900k" variants opt a chat into the 900K window (the base slug runs at 272K). How full it is comes from
//             each turn's run.completed usage (prompt tokens ÷ model calls). Hermes compresses on its own (the lower of
//             compression.threshold × window and compression.threshold_tokens, 256K by default); its API server has no
//             compress call, so there's no button.
// Only providers and models Hermes' picker inventory lists for that profile with working credentials
// (GET /api/model/options) can be picked. Choices and the last measurement live in data/crew-runtime.json (app-owned).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, DATA, HERMES_HOME } from "./config.ts";
import { call, guard } from "./comms.ts";

export type ModelOpt = { id: string; provider: string; efforts: string[]; window: number | null; compressAt: number | null };
export type Catalog = {
  providers: { id: string; name: string; models: ModelOpt[] }[];
  default: { model: string; provider: string; effort: string; efforts: string[]; window: number | null; compressAt: number | null };
  error?: string; at: number;
};
type Turn = { prompt: number; calls: number; model: string; provider: string; at: number; rotated?: boolean };
type Entry = { model: string; provider: string; effort: string; pinned: { model: string; provider: string } | null; last: Turn | null; at: number };

const ID = /^[\w.:/@+-]{1,160}$/;
const SESSION = /^[\w.:-]{1,256}$/;
const LEVELS = ["none", "low", "medium", "high", "xhigh", "max"]; // "minimal" and Hermes' internal "ultra" aren't offered
const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Reasoning levels a (provider, model) route accepts — mirrors Hermes' route_supported_efforts. */
export function effortsFor(provider: string, model: string, reasoning = true): string[] {
  if (!reasoning) return [];
  const bare = model.toLowerCase().split("/").pop() ?? "";
  if (provider !== "openai-codex") return LEVELS; // the OpenAI-compatible wire; narrower routes clamp down, never up
  if (bare === "gpt-6-astra" || bare === "gpt-6-astra-900k") return ["low", "medium", "high", "xhigh", "max"];
  if (bare.includes("gpt-5.6") || /^gpt-6-(sol|luna)/.test(bare) || bare.startsWith("gpt-daybreak-blue-latest")) return LEVELS;
  return ["none", "low", "medium", "high", "xhigh"];
}

/** The window a model runs with: the profile's model.context_length for its own default, Codex's 272K / "-900k" 900K. */
export function windowOf(provider: string, model: string, def?: { model: string; provider: string; length: number | null }) {
  if (def?.length && model === def.model && provider === def.provider) return def.length;
  if (provider !== "openai-codex") return null;
  return model.endsWith("-900k") ? 900_000 : model.startsWith("gpt-5.3-codex-spark") ? 128_000 : 272_000;
}

/** Roughly where Hermes auto-compresses (agent/context_compressor.py): windows under 512K never below 75%, then the
 *  threshold_tokens cap (256K unless the profile sets it; null = ratio only). Ignores the output reservation. */
export function compressAt(window: number | null, cfg: Record<string, string>) {
  if (!window || cfg["compression.enabled"] === "false") return null;
  const t = Number(cfg["compression.threshold"]);
  const ratio = Math.max(t > 0 && t <= 1 ? t : 0.5, window < 512_000 ? 0.75 : 0);
  const raw = cfg["compression.threshold_tokens"];
  const cap = raw === undefined ? 256_000 : ["", "null", "~"].includes(raw) ? Infinity : Number(raw) || Infinity;
  return Math.round(Math.min(window * ratio, cap, window));
}

// The handful of scalars read from a profile's config.yaml (read-only, never sent anywhere): "section.key" → value.
export function yamlScalars(text: string) {
  const out: Record<string, string> = {};
  let section = "", indent = -1;
  for (const line of text.split("\n")) {
    const m = line.match(/^(\s*)([A-Za-z_][\w-]*):(?:\s+(.*?))?\s*$/);
    if (!m) continue;
    const v = (m[3] ?? "").replace(/\s+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2");
    if (!m[1].length) {
      section = m[2];
      if (v) out[section] = v;
      indent = -1;
      continue;
    }
    if (indent < 0) indent = m[1].length;
    if (m[1].length === indent && section) out[`${section}.${m[2]}`] = v;
  }
  return out;
}
function profileConfig(profile: string) {
  if (!/^[a-z0-9_-]{1,40}$/.test(profile)) return {};
  try { return yamlScalars(readFileSync(join(HERMES_HOME, ...(profile === "default" ? [] : ["profiles", profile]), "config.yaml"), "utf8")); }
  catch { return {}; }
}

const catalogs = new Map<string, Catalog>();
export async function catalog(profile: string, refresh = false): Promise<Catalog> {
  guard(profile);
  const hit = catalogs.get(profile);
  if (hit && !refresh && Date.now() - hit.at < (hit.error ? 30_000 : 600_000)) return hit;
  const cfg = profileConfig(profile);
  let d: any = null, error = "";
  try { d = await call(profile, "/api/model/options", { signal: AbortSignal.timeout(45_000) }); } catch (e: any) { error = e.message || "Hermes didn't answer"; }
  const def = { model: str(d?.model) || cfg["model.default"] || "", provider: str(d?.provider) || cfg["model.provider"] || "", length: Number(cfg["model.context_length"]) || null };
  const opt = (provider: string, id: string, reasoning = true): ModelOpt => {
    const window = windowOf(provider, id, def);
    return { id, provider, efforts: effortsFor(provider, id, reasoning), window, compressAt: compressAt(window, cfg) };
  };
  const seen = new Set<string>();
  const providers: Catalog["providers"] = [];
  for (const r of Array.isArray(d?.providers) ? d.providers : []) {
    if (typeof r?.slug !== "string" || !ID.test(r.slug) || seen.has(r.slug) || !Array.isArray(r.models) || !r.models.length || r.authenticated === false) continue;
    seen.add(r.slug);
    const all: string[] = r.models.filter((m: unknown) => typeof m === "string" && ID.test(m));
    // aggregators (OpenRouter…) list hundreds; their featured shortlist is the newest few per lab
    const featured: string[] = all.length > 60 && Array.isArray(r.featured_models) ? r.featured_models.filter((m: string) => all.includes(m)) : [];
    const ids = (featured.length ? featured : all).slice(0, 60);
    if (r.slug === def.provider && all.includes(def.model) && !ids.includes(def.model)) ids.unshift(def.model);
    if (ids.length) providers.push({ id: r.slug, name: String(r.name || r.slug).slice(0, 60), models: ids.map((m) => opt(r.slug, m, r.capabilities?.[m]?.reasoning !== false)) });
  }
  const own = providers.find((p) => p.id === def.provider)?.models.find((m) => m.id === def.model) ?? (def.model ? opt(def.provider, def.model) : null);
  const effort = cfg["agent.reasoning_effort"]?.toLowerCase() ?? "";
  const out: Catalog = {
    providers,
    default: {
      model: def.model, provider: def.provider, effort: [...LEVELS, "minimal", "ultra"].includes(effort) ? effort : "",
      efforts: own?.efforts ?? LEVELS, window: own?.window ?? null, compressAt: own?.compressAt ?? null,
    },
    ...(error ? { error } : {}), at: Date.now(),
  };
  catalogs.set(profile, out);
  return out;
}

// ── per-session choices + the last turn's measurement ──
const FILE = join(DATA, "crew-runtime.json");
let store: Record<string, Entry> | null = null;
const load = () => (store ??= (() => { try { return JSON.parse(readFileSync(FILE, "utf8")); } catch { return {}; } })());
function save() {
  const s = load();
  const keys = Object.keys(s);
  if (keys.length > 500) for (const k of keys.sort((a, b) => s[a].at - s[b].at).slice(0, keys.length - 500)) delete s[k];
  mkdirSync(DATA, { recursive: true });
  writeFileSync(FILE + ".tmp", JSON.stringify(s));
  renameSync(FILE + ".tmp", FILE);
}
function keyOf(profile: string, id: string) {
  if (!config.hermes.profiles.some((p) => p.id === profile)) throw fail(400, "unknown profile");
  if (!SESSION.test(id)) throw fail(400, "bad session id");
  return `${profile}/${id}`;
}
const blank = (): Entry => ({ model: "", provider: "", effort: "", pinned: null, last: null, at: Date.now() });
const view = (e: Entry | undefined) => { const { model, provider, effort, pinned, last } = e ?? blank(); return { model, provider, effort, pinned, last }; };
const reasoning = (effort: string) => (!effort ? null : effort === "none" ? { reasoning: { enabled: false } } : { reasoning: { enabled: true, effort } });
const pin = (profile: string, id: string, to: { model: string; provider: string }, effort: string) =>
  call(profile, `/api/sessions/${encodeURIComponent(id)}/model`, {
    method: "POST", body: JSON.stringify({ model: to.model, provider: to.provider, require_model_lock: true, model_options: reasoning(effort) ?? {} }),
  });

export function get(profile: string, id: string) { return view(load()[keyOf(profile, id)]); }

/** The owner picks a model and/or a reasoning level for one chat. "" = the profile's default. */
export async function set(profile: string, id: string, b: any) {
  const k = keyOf(profile, id);
  const cur = load()[k] ?? blank();
  const cat = await catalog(profile);
  const model = typeof b?.model === "string" ? b.model.trim() : cur.model;
  const provider = !model ? "" : typeof b?.provider === "string" ? b.provider.trim() : cur.provider;
  const effort = typeof b?.effort === "string" ? b.effort.trim().toLowerCase() : cur.effort;
  const name = config.hermes.profiles.find((p) => p.id === profile)?.name ?? profile;
  let opt: ModelOpt | undefined;
  if (model) {
    if (cat.error && !cat.providers.length) throw fail(503, `Couldn't load ${name}'s models from Hermes (${cat.error}), so nothing can be switched right now.`);
    opt = cat.providers.find((p) => p.id === provider)?.models.find((m) => m.id === model);
    if (!opt) throw fail(400, `${model} isn't a model ${name} can use right now.`);
  }
  const levels = opt ? opt.efforts : cat.default.efforts;
  if (effort && !levels.includes(effort)) throw fail(400, levels.length ? `${effort} isn't a reasoning level for ${model || cat.default.model || "this model"} (${levels.join(", ")}).` : `${model || cat.default.model} doesn't take a reasoning level.`);
  const want = model ? { model, provider } : cur.pinned ? { model: cat.default.model, provider: cat.default.provider } : null;
  if (want && (want.model !== cur.pinned?.model || want.provider !== cur.pinned?.provider)) {
    if (!want.model || !want.provider) throw fail(503, `Couldn't tell which model is ${name}'s default, so this chat stays on ${cur.pinned?.model}.`);
    await pin(profile, id, want, effort);
  }
  const e: Entry = { model, provider, effort, pinned: want ?? cur.pinned, last: cur.last, at: Date.now() };
  load()[k] = e;
  save();
  return view(e);
}

/** What the next turn adds to Hermes' /chat/stream body. A chat left on Default whose pin is stale is re-pinned first. */
export async function extras(profile: string, id: string): Promise<Record<string, unknown>> {
  const e = SESSION.test(id) ? load()[`${profile}/${id}`] : undefined;
  if (!e) return {};
  if (!e.model && e.pinned) {
    try {
      const d = (await catalog(profile)).default;
      if (d.model && d.provider && (d.model !== e.pinned.model || d.provider !== e.pinned.provider)) { await pin(profile, id, d, e.effort); e.pinned = { model: d.model, provider: d.provider }; save(); }
    } catch {}
  }
  const mo = reasoning(e.effort);
  return mo ? { model_options: mo } : e.pinned ? { model_options: {} } : {}; // {} keeps a pin's old level from lingering
}

/** run.completed: how big the prompt was (all of this turn's model calls ÷ how many) and which model really answered. */
export function observe(profile: string, id: string, event: string, p: any) {
  if (event !== "run.completed" || !SESSION.test(id) || !config.hermes.profiles.some((x) => x.id === profile)) return;
  const input = Math.max(0, Number(p?.usage?.input_tokens) || 0);
  if (!input) return;
  const calls = Math.max(1, (Array.isArray(p?.messages) ? p.messages : []).filter((m: any) => m?.role === "assistant").length);
  const rt = p?.runtime ?? p?.usage?.runtime ?? {};
  const s = load();
  const e = s[`${profile}/${id}`] ?? blank();
  e.last = { prompt: Math.round(input / calls), calls, model: str(rt.model).slice(0, 160), provider: str(rt.provider).slice(0, 80), at: Date.now(), ...(p?.session_id && p.session_id !== id ? { rotated: true } : {}) };
  e.at = Date.now();
  s[`${profile}/${id}`] = e;
  save();
}
