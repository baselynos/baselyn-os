// The phone's model chip: which model an agent runs on and how hard it thinks, for the talk the owner is in.
// What an agent is set up with is read from its profile's own settings file. For one talk, the OS asks the line
// service, which asks that agent's Hermes: the answer is what Hermes reports for the talk, and a change is Hermes'
// own per-talk pick. Nothing here writes a profile's settings file, and a phone's words never become a command:
// a pick is an id from the list this file offered, or it is refused.
import { randomUUID } from "node:crypto";
import { catalog, effortsFor, yamlScalars, type Catalog } from "../crew-runtime.ts";
import { plainLabel } from "./phone-words.ts";
import { fail, LineFailure } from "./shared.ts";
import type { AgentCard, LineError } from "./protocol/messages.ts";

export type Brain = NonNullable<AgentCard["brain"]>;
type Picked = { id: string; name: string };

const MAKERS: [RegExp, string][] = [[/^gpt[- ]/i, "GPT"], [/^claude /i, "Claude"], [/^gemini /i, "Gemini"], [/^grok /i, "Grok"]];
const EFFORTS: Record<string, string> = {
  none: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max", ultra: "Ultra",
};
const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, "$2");
const level = (value: string) => {
  const word = unquote(value).toLowerCase();
  return ["false", "disabled"].includes(word) ? "none" : Object.hasOwn(EFFORTS, word) ? word : null;
};
// Hermes matches a model to its own level loosely: with or without the provider in front, dots or dashes.
const bare = (model: string) => model.toLowerCase().split("/").at(-1)!.replace(/\./g, "-");

/** The maker's short tag and the rest of the plain name: "GPT-6.2 Sol" is "GPT" and "6.2 Sol". */
function tagged(plain: string) {
  for (const [start, maker] of MAKERS) {
    const name = plain.replace(start, "");
    if (name && name !== plain) return { maker, name };
  }
  return { maker: "AI", name: plain };
}

/** Levels set for single models (`agent.reasoning_overrides`). Null when that part of the file is written in a way
 *  this reader doesn't follow: the card then says nothing about effort instead of something wrong. */
function modelLevels(text: string) {
  const levels: [string, string][] = [];
  let inAgent = false, block = -1, child = -1;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trimEnd();
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (!indent) { inAgent = /^agent:$/.test(line); block = -1; continue; }
    if (!inAgent) continue;
    if (block >= 0 && indent > block) {
      if (child < 0) child = indent;
      const entry = indent === child ? line.trim().match(/^(.+?):\s+(.+)$/) : null;
      if (!entry || /^[{[|>&*!]/.test(entry[2])) return null;
      levels.push([unquote(entry[1]), entry[2]]);
      continue;
    }
    block = -1;
    const own = line.trim().match(/^reasoning_overrides:(?:\s+(.*))?$/);
    if (!own) continue;
    if (!own[1]) { block = indent; child = -1; }
    else if (!["{}", "null", "~"].includes(own[1])) return null;
  }
  return levels;
}

/** The level this model runs at, as Hermes works it out: the model's own level, else the profile's. Null = not set
 *  or not readable (Hermes then uses its own default, which this file does not guess). */
function effortOf(text: string, model: string) {
  const single = modelLevels(text);
  if (!single) return null;
  const own = new Set(single.filter(([key]) => bare(key) === bare(model)).map(([, value]) => level(value)).filter(Boolean));
  if (own.size > 1) return null;
  return [...own][0] ?? level(yamlScalars(text)["agent.reasoning_effort"] ?? "");
}

/** `whole: false` = only the start of the settings file was read, so the effort is left out. */
export function brainOf(picked: Picked, config: { text: string; whole: boolean }, agent: string, provider?: string): Brain {
  const { maker, name } = tagged(picked.name);
  const effort = config.whole ? effortOf(config.text, picked.id) : null;
  const id = provider ? `${provider}${SEP}${picked.id}` : picked.id;
  return {
    model: name,
    ...(effort ? { effort: EFFORTS[effort], efforts: [{ id: effort, name: EFFORTS[effort], on: true }] } : {}),
    models: [{ id, name, maker, on: true }],
    scope: `This is how ${agent} is set up. It can't be changed from the phone right now.`,
  };
}

// ── one talk: what the line reports, and what it is asked to change ──
/** What Hermes reports for one talk. A null model is the agent's own. */
type TalkState = { model: string | null; provider: string | null; effort: string; effortOwn: boolean; effortUnchanged?: true };
type Ask = { agent: string; talk: string; device: string; set?: { model?: string; provider?: string; effort?: string } };
const away = () => new LineFailure("busy", "The phone line isn't available. Try again in a moment.");
const noPicker = () => new LineFailure("off", "The model and effort can't be changed from the phone right now.");
let askLine: ((ask: Ask, signal?: AbortSignal, whole?: boolean) => Promise<TalkState>) | undefined;
/** What one talk runs on right now, as the line reports it (a null model is the agent's own). Throws when it can't say:
 *  nothing is assumed. */
export async function talkRuns(ask: Omit<Ask, "set">, signal: AbortSignal): Promise<TalkState> {
  if (!askLine) throw away();
  return askLine(ask, signal, true);
}

/** The OS end of `agent.control` on the line's private link (see socket.ts). */
export function brainLink(send: (frame: unknown) => void) {
  const pending = new Map<string, { resolve: (state: TalkState) => void; reject: (error: unknown) => void; finish: () => void }>();
  let heardControl = false;
  const ask = (input: Ask, signal?: AbortSignal, whole = false) => {
    signal?.throwIfAborted();
    if (pending.size >= 16) throw away();
    const id = randomUUID();
    const reply = new Promise<TalkState>((resolve, reject) => {
      const finish = () => { pending.delete(id); clearTimeout(timer); signal?.removeEventListener("abort", abort); };
      const abort = () => { finish(); reject(signal?.reason ?? away()); };
      const timer = setTimeout(abort, 20_000).unref();
      pending.set(id, { resolve, reject, finish });
      signal?.addEventListener("abort", abort, { once: true });
      send({ t: "agent.control", id, ...input });
    });
    if (heardControl || input.set || whole) return reply;
    // Older line services ignore agent.control and give the card five seconds. Keep the probe alive so a
    // slow first reply from an upgraded line still enables the usual timeout for later requests.
    let first: NodeJS.Timeout | undefined;
    return Promise.race([reply, new Promise<never>((_, reject) => {
      first = setTimeout(() => reject(noPicker()), 2500).unref();
    })]).finally(() => clearTimeout(first));
  };
  askLine = ask;
  return {
    result(frame: { id: string; ok?: boolean; brain?: Partial<TalkState>; error?: LineError }) {
      const entry = pending.get(frame.id);
      if (!entry) return;
      heardControl = true;
      entry.finish();
      const b = frame.brain;
      if (frame.ok && b && typeof b.effort === "string" && typeof b.effortOwn === "boolean"
          && (b.effortUnchanged === undefined || b.effortUnchanged === true && typeof b.model === "string")
          && (b.model === null) === (b.provider === null)
          && (b.model === null || typeof b.model === "string" && typeof b.provider === "string")) entry.resolve(b as TalkState);
      else entry.reject(frame.error ? new LineFailure(frame.error.kind, frame.error.say) : away());
    },
    close() {
      if (askLine === ask) askLine = undefined;
      for (const entry of pending.values()) { entry.finish(); entry.reject(away()); }
    },
  };
}

const SEP = "|"; // never part of a provider or a model id
const PER_PROVIDER = 20, MOST = 80;
type Route = { model: string; provider: string };
type Offer = { brain: Brain; routes: Map<string, Route & { efforts: string[] }>; current: Route; state: TalkState };
const levelNames = (ids: string[], on: string) => ids.filter((id) => Object.hasOwn(EFFORTS, id)).map((id) => ({ id, name: EFFORTS[id], ...(id === on ? { on: true } : {}) }));

/** Hermes' own list for this agent, when it answers in time. A slow first read carries on for the next card. */
async function listFor(agent: string): Promise<Catalog | null> {
  try {
    const loading = catalog(agent);
    loading.catch(() => {});
    const cat = await Promise.race([loading, new Promise<null>((resolve) => setTimeout(() => resolve(null), 4_000).unref())]);
    return cat?.providers.length ? cat : null;
  } catch { return null; }
}

/** The chip and the sheet for one talk: what Hermes says it runs on, and what this agent can be switched to. */
async function offerFor(agent: { id: string; name: string }, name: (id: string) => string | null, talk: string, device: string,
  signal: AbortSignal, receipt?: TalkState): Promise<Offer | null> {
  const state = receipt ?? await askLine?.({ agent: agent.id, talk, device }, signal);
  if (!state) return null;
  const cat = await listFor(agent.id);
  const current = state.model !== null ? { model: state.model, provider: state.provider! } : cat ? { model: cat.default.model, provider: cat.default.provider } : null;
  if (!current?.model) return null;
  const routes: Offer["routes"] = new Map();
  const models: Brain["models"] = [];
  const add = (provider: string, label: string, model: string, efforts: string[]) => {
    const plain = name(model), id = provider + SEP + model;
    if (!plain || routes.has(id) || models.length >= MOST) return;
    const usual = !!cat && model === cat.default.model && provider === cat.default.provider;
    const note = [cat ? label : "", usual ? `${agent.name}'s usual` : ""].filter(Boolean).join(", ");
    routes.set(id, { model, provider, efforts });
    models.push({ id, ...tagged(plain), ...(note ? { note } : {}), ...(model === current.model && provider === current.provider ? { on: true } : {}) });
  };
  // Put the current provider first. Within each provider use Hermes' order: there are no dates or usage ranks.
  const providers = cat?.providers ?? [], active = providers.find((p) => p.id === current.provider);
  const addCurrent = (label: string) => add(current.provider, label, current.model, cat ? effortsFor(current.provider, current.model) : []);
  if (!active) addCurrent(plainLabel(current.provider));
  for (const p of active ? [active, ...providers.filter((p) => p !== active)] : providers) {
    // The current and usual models are eligible even if they fall after the provider's first twenty.
    const keep = p.models.filter((m, i) => i < PER_PROVIDER || [current, cat!.default].some((r) => r.model === m.id && r.provider === p.id));
    for (const m of keep) add(p.id, p.name, m.id, m.efforts);
    if (p === active && !routes.has(current.provider + SEP + current.model)) addCurrent(p.name);
  }
  const on = models.find((m) => m.on);
  if (!on) return null;
  // With no list from Hermes the sheet shows what is in use and nothing to switch to.
  const efforts = cat ? levelNames(routes.get(on.id)!.efforts, state.effort) : levelNames([state.effort], state.effort);
  const scope = cat ? `This talk, until it starts over. A change of effort also ends when ${agent.name} is restarted.`
    : `This is what ${agent.name} runs on in this talk. It can't be changed from the phone right now.`;
  const brain: Brain = { model: on.name, ...(EFFORTS[state.effort] ? { effort: EFFORTS[state.effort] } : {}), models: cat ? models : [on],
    ...(efforts.length ? { efforts } : {}), scope: state.effortUnchanged ? scope + " The effort didn't change." : scope };
  return { brain, routes: cat ? routes : new Map(), current, state };
}

function pickOf(set: unknown) {
  const pick = set as { model?: unknown; effort?: unknown } | null;
  const given = pick && typeof pick === "object" && !Array.isArray(pick) && Object.keys(pick).every((key) => key === "model" || key === "effort")
    ? [pick.model, pick.effort].filter((value) => value !== undefined) : [];
  if (!given.length || given.some((value) => typeof value !== "string")) fail("failed", "Choose a model or an effort from the list.");
  return pick as { model?: string; effort?: string };
}

/** `agents.card` for the talk the owner is in, with an optional pick. `base` is how the agent is set up (cards.ts).
 *  The answer after a pick is read from Hermes again, never assumed. */
export async function talkBrain(base: Brain | undefined, agent: { id: string; name: string }, name: (id: string) => string | null,
  p: { talk?: unknown; set?: unknown }, device: string, signal: AbortSignal): Promise<Brain | undefined> {
  const pick = p.set === undefined ? undefined : pickOf(p.set);
  if (!base) {
    if (pick) fail("off", "This agent's model isn't shown on your OS.");
    return undefined;
  }
  const talk = typeof p.talk === "string" && p.talk && p.talk.length <= 512 ? p.talk : undefined;
  if (!talk) {
    if (pick) fail("off", `Open a talk with ${agent.name} to change its model or effort there.`);
    return { ...base, scope: `This is how ${agent.name} is set up. Open a talk with ${agent.name} to change it for that talk.` };
  }
  const read = () => offerFor(agent, name, talk, device, signal);
  if (!pick) {
    // A card still opens when the line or the agent cannot answer for the talk: it then shows the agent's own setup.
    try { return (await read())?.brain ?? base; }
    catch (error) { if (signal.aborted) throw error; return base; }
  }
  const offer = await read();
  if (!offer || !offer.routes.size) throw noPicker();
  const route = pick.model === undefined ? undefined : offer.routes.get(pick.model);
  if (pick.model !== undefined && !route) fail("failed", "Choose a model from the list.");
  const levels = (route ?? offer.routes.get(offer.current.provider + SEP + offer.current.model))?.efforts ?? [];
  if (pick.effort !== undefined && !(Object.hasOwn(EFFORTS, pick.effort) && levels.includes(pick.effort)))
    fail("failed", route ? "That model doesn't take that effort. Choose one from its list." : "Choose an effort from the list.");
  const model = route && (route.model !== offer.current.model || route.provider !== offer.current.provider) ? route : undefined;
  const effort = pick.effort !== undefined && !(pick.effort === offer.state.effort && offer.state.effortOwn) ? pick.effort : undefined;
  if (!model && !effort) return offer.brain;
  const receipt = await askLine!({ agent: agent.id, talk, device, set: { ...(model && { model: model.model, provider: model.provider }), ...(effort && { effort }) } }, signal);
  if (receipt.effortUnchanged) {
    const updated = await offerFor(agent, name, talk, device, signal, receipt);
    if (updated) return updated.brain;
    const current = offer.brain.models.find(item => item.id === receipt.provider + SEP + receipt.model);
    const shownEffort = EFFORTS[receipt.effort];
    return { model: current?.name ?? name(receipt.model!) ?? "Model changed",
      models: current ? [{ ...current, on: true }] : [],
      ...(shownEffort && { effort: shownEffort }), scope: "The effort didn't change." };
  }
  return (await read())?.brain ?? fail("busy", "The change was sent. Open the card again to see it.");
}
