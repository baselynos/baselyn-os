// Help (views/help.tsx): the "Where do I…?" answers in lib/help-topics.ts, turned into the steps one person reads on
// one screen. Pure: no DOM and no React, so test/help.test.ts walks every answer the way the page draws it.
//
// How an answer is written (lib/help-topics.ts):
//   - A step is a short sentence. [Words] in square brackets are the exact words on a button, tab, link or box, and the
//     page draws them like the button. <Name> in angle brackets is a button that's an icon on screen (the bar's area
//     buttons, the search magnifier, More, the side panel's button, the bell, the ?), named as its label or hint says:
//     the page draws the icon itself. {⌘K} is a key. The tests check every [Words] and <Name> really is on screen.
//   - "Click" is written once; a phone reads "Tap" (and "click" → "tap") the way the how-to videos say it.
//   - { open: "<view>" } is the step that gets you to an area. It's worded for the screen it's read on: the bar on the
//     left on a computer, the bar at the bottom (or More) on a phone, and first the space picker when the area lives in
//     another space. { side: true } is "open the list" on a phone, where a view's side panel is closed; a computer
//     shows the list already, so it's no step there.
//   - {agent}, {owner} and {brand} are this OS's names (Mira and the owner here, Alix and Kira on Kira's), so every OS
//     reads its own.
//   - Who sees an answer: `needs` (feature switches, so an area that's off or absent here has no help either) and
//     `for` (the signed-in person's role on a team space; everyone when it isn't given). `host` is for the few that wait
//     on the machine itself: no terminals in its config, or no agents on it for the Vault.
import type { FeatureKey } from "./instance-defs.ts";
import type { ViewId } from "./store.tsx";
import { placeInto, type AddonClient } from "./addon.ts";
import { ADDON_CLIENTS } from "../../addons/client.ts";

export type HelpRole = "owner" | "caller" | "viewer" | "family";
export type HelpFormat = "wide" | "phone";
/** What the browser test does at a step (test/help-browser.test.ts), the way a person would. A string action names the
 *  words on screen; `css` is for something with no words of its own (the first name in a list). */
export type HelpAction =
  | { click: string } | { areaTab: string } | { see: string } | { css: string } | { type: string; into: string } | { key: string } | { side: true };
export type HelpStepDef =
  | string
  | { say: string; phone?: string; do?: HelpAction[]; phoneDo?: HelpAction[]; only?: HelpFormat; needs?: FeatureKey[] } // (needs: a step about an area this OS may not have)
  | { open: ViewId; then?: string }
  | { side: true; only?: HelpFormat };
export type HelpAreaId = "start" | "agent" | "files" | "notes" | "music" | "work" | "setup" | (string & {}); // an add-on can bring its own
export type HelpTopic = {
  id: string;
  q: string; // the question, the way someone new would ask it
  also?: string[]; // other ways to ask it (search, and matching a how-to video by its question)
  area: HelpAreaId;
  needs?: FeatureKey[];
  host?: keyof HelpHost; // what the machine the OS runs on has to offer, whatever the switches say
  for?: HelpRole[];
  view: ViewId; // where "Take me there" lands
  go: string; // the link "Take me there" follows: "?leads=list", "?crew=approvals"; "palette" / "spaces" open those
  lands?: string; // words that are on screen once "Take me there" has taken you
  intro?: string;
  steps: HelpStepDef[];
  tip?: string;
};
export type HelpArea = { id: HelpAreaId; label: string };

/** What the machine has: a config that lets browsers open terminals, and agents on it for the Vault to hand keys to. */
export type HelpHost = { terminals: boolean; vault: boolean };
/** …from the OS's own settings for the page (nothing said yet: the answers show, as the areas do). */
export const hostOf = (c?: { terminals?: boolean; platform?: string } | null): HelpHost => ({ terminals: c?.terminals !== false, vault: c?.platform !== "darwin" });

/** Who's reading, on what, and what this OS has. */
export type HelpCtx = {
  format: HelpFormat;
  names: { agent: string; owner: string; brand: string; agentProfile: string; other?: string }; // other: a second agent, for what a test or a film presses
  has: (k: FeatureKey) => boolean;
  role: HelpRole;
  label: (v: ViewId) => string; // a view's name in the bar ("Crew" for agents)
  /** Where the view's button is right now: in the bar, behind More (phones), hidden from the bar, or in another space
   *  (with that space's name and the one you're in). `group`: the button it shares with other areas (lib/nav-groups.ts);
   *  its own name is then a tab at the top of the page. */
  place: (v: ViewId) => { at: "bar" | "more" | "hidden"; group?: string } | { at: "space"; from: string; to: string; then: "bar" | "more"; group?: string };
};

/** A step as drawn: pieces of text, buttons (the words on screen) and keys, and what the browser test does there. */
export type HelpPart = { t: "text"; v: string } | { t: "button"; v: string } | { t: "icon"; v: string } | { t: "key"; v: string };
export type HelpStep = { parts: HelpPart[]; text: string; actions: HelpAction[] };

export const isOpen = (s: HelpStepDef): s is { open: ViewId; then?: string } => typeof s === "object" && "open" in s;
export const isSide = (s: HelpStepDef): s is { side: true; only?: HelpFormat } => typeof s === "object" && "side" in s;

/** {agent}, {owner}, {brand}, {agentProfile}, {other} (a second agent, else the first) → this OS's names. Keys ({⌘K}) are left for parse(). */
export function fill(text: string, names: HelpCtx["names"]) {
  return text.replace(/\{(agent|owner|brand|agentProfile|other)\}/g, (_m, k: keyof HelpCtx["names"]) => names[k] ?? names.agent);
}
/** "Click" → "Tap" for a phone, outside the [button words] (a button that says Click stays as it is). */
export function tapWords(text: string) {
  return text.split(/(\[[^\]]+\]|<[^>]+>)/).map((p) => (p.startsWith("[") || p.startsWith("<") ? p : p.replace(/\bClick\b/g, "Tap").replace(/\bclick\b/g, "tap").replace(/\bClicking\b/g, "Tapping").replace(/\bclicking\b/g, "tapping"))).join("");
}
/** "Click <Leads>, then [Businesses]. Press {⌘K}." → text / icon / button / key pieces. */
export function parse(text: string): HelpPart[] {
  const out: HelpPart[] = [];
  for (const m of text.split(/(\[[^\]]+\]|<[^>]+>|\{[^}]+\})/)) {
    if (!m) continue;
    if (m.startsWith("[") && m.endsWith("]")) out.push({ t: "button", v: m.slice(1, -1) });
    else if (m.startsWith("<") && m.endsWith(">")) out.push({ t: "icon", v: m.slice(1, -1) });
    else if (m.startsWith("{") && m.endsWith("}")) out.push({ t: "key", v: m.slice(1, -1) });
    else out.push({ t: "text", v: m });
  }
  return out;
}
/** The buttons a step names, [words] and <icons> alike, in order. */
export const buttons = (text: string) => parse(text).filter((p) => p.t === "button" || p.t === "icon").map((p) => p.v);
/** A step with no `do`: every button it names is clicked when it starts with Click / Tap / Pick, else just seen. */
const actionsFor = (text: string): HelpAction[] => {
  const words = buttons(text);
  return /^(Click|Tap|Pick)\b/.test(text) ? words.map((click) => ({ click })) : words.map((see) => ({ see }));
};
const plain = (parts: HelpPart[]) => parts.map((p) => p.v).join("");
const step = (text: string, actions?: HelpAction[]): HelpStep => { const parts = parse(text); return { parts, text: plain(parts), actions: actions ?? actionsFor(text) }; };

/** The step that gets you to an area, for this screen and where its button is now. */
export function openStep(view: ViewId, ctx: HelpCtx, then?: string): HelpStep {
  const name = ctx.label(view), phone = ctx.format === "phone", where = ctx.place(view);
  const click = phone ? "Tap" : "Click";
  // the bar's buttons are icons (a phone's show their name under them; behind More, a name in a list)
  // (a computer's bar puts its last icons behind More too, in a window too short for them all: shell/Chrome.tsx)
  const shared = where.group, button = shared ?? name;
  const inBar = (at: "bar" | "more") => (phone ? (at === "more" ? `<More> at the bottom, then [${button}]` : `<${button}> at the bottom`) : at === "more" ? `<More> in the bar on the left, then [${button}]` : `<${button}> in the bar on the left`) + (shared ? `, then [${name}] at the top` : "");
  const acts = (at: "bar" | "more"): HelpAction[] => [...(at === "more" ? [{ click: "More" }] : []), { click: button }, ...(shared ? [{ areaTab: name }] : [])];
  const tail = then ? ` ${then}` : "";
  if (where.at === "hidden") {
    return phone
      ? step(`Tap <Search> at the top, type ${name}, then tap it.${tail}`, [{ click: "Search" }, { type: name, into: "Type a command" }, { key: "Enter" }])
      : step(`Press {⌘K}, type ${name}, then press {Enter}.${tail}`, [{ key: "Meta+k" }, { type: name, into: "Type a command" }, { key: "Enter" }]);
  }
  if (where.at === "space") {
    return step(`${click} [${where.from}] at the top, pick [${where.to}], then ${phone ? "tap" : "click"} ${inBar(where.then)}.${tail}`,
      [{ click: where.from }, { click: where.to }, ...acts(where.then)]);
  }
  return step(`${click} ${inBar(where.at)}.${tail}`, acts(where.at));
}

/** The steps of one answer, as this person reads them on this screen. */
export function stepsFor(t: HelpTopic, ctx: HelpCtx): HelpStep[] {
  const phone = ctx.format === "phone";
  const words = (s: string) => fill(phone ? tapWords(s) : s, ctx.names);
  const out: HelpStep[] = [];
  for (const s of t.steps) {
    if (typeof s === "string") { out.push(step(words(s))); continue; }
    if (isOpen(s)) { out.push(openStep(s.open, ctx, s.then ? words(s.then) : undefined)); continue; }
    if (isSide(s)) {
      if (s.only && s.only !== ctx.format) continue;
      if (phone) out.push(step("Tap <Show side panel> at the top to open the list.", [{ side: true }]));
      continue;
    }
    if ((s.only && s.only !== ctx.format) || !(s.needs ?? []).every((k) => ctx.has(k))) continue;
    const text = words(phone && s.phone ? s.phone : s.say);
    out.push(step(text, (phone && s.phoneDo ? s.phoneDo : s.do)?.map((a) => fillAction(a, ctx.names))));
  }
  return out;
}
const fillAction = (a: HelpAction, names: HelpCtx["names"]): HelpAction => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v === "string" ? fill(v, names) : v])) as HelpAction;

/** Is this answer for this OS and this person? */
export const shown = (t: HelpTopic, ctx: Pick<HelpCtx, "has" | "role"> & { host?: HelpHost }) => (t.needs ?? []).every((k) => ctx.has(k)) && (!t.host || !ctx.host || ctx.host[t.host]) && (!t.for || t.for.includes(ctx.role));
/** The question with this OS's names in it. */
export const question = (t: HelpTopic, names: HelpCtx["names"]) => fill(t.q, names);
/** "Take me there", with this OS's names in it. */
export const goLink = (t: HelpTopic, names: HelpCtx["names"]) => fill(t.go, names);

// ── search ─────────────────────────────────────────────
/** Lower case, no punctuation, "where's" as "where is": how two ways of asking are compared. */
export function norm(s: string) {
  return s.toLowerCase().replace(/[’']s\b/g, " is").replace(/[’']re\b/g, " are").replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}
const STOP = new Set(["a", "an", "the", "i", "do", "how", "where", "is", "my", "to", "of", "in", "on", "for", "what", "can", "it", "me", "are", "go", "get", "find", "see", "s"]);
/** The answers that fit the words, best first: the question and its other wordings count most, then the steps. */
export function search(topics: HelpTopic[], q: string, ctx: HelpCtx): HelpTopic[] {
  const all = norm(q).split(" ").filter(Boolean);
  const terms = all.filter((w) => !STOP.has(w));
  const words = terms.length ? terms : all;
  if (!words.length) return topics;
  const scored = topics.map((t) => {
    const head = norm([question(t, ctx.names), ...(t.also ?? []).map((a) => fill(a, ctx.names)), AREA_LABEL[t.area]].join(" ")).split(" ");
    const body = norm(stepsFor(t, ctx).map((s) => s.text).join(" ") + " " + (t.intro ?? "") + " " + (t.tip ?? "")).split(" ");
    let score = 0;
    for (const w of words) {
      const inHead = head.some((h) => h === w || (w.length > 2 && h.startsWith(w)));
      const inBody = body.some((h) => h === w || (w.length > 3 && h.startsWith(w)));
      if (!inHead && !inBody) return { t, score: -1 };
      score += inHead ? 3 : 1;
    }
    return { t, score };
  });
  return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.t);
}

// ── the how-to videos (server/help.ts) ──────────────────
export type HelpLessonVideo = { mp4: string; poster: string | null; vtt: string | null; seconds: number | null };
export type HelpLesson = {
  id: string; number: number; question: string; title?: string; series: string; area: string; next: string; link?: string | null; steps: string[]; help: string[]; made: string;
  video: Partial<Record<HelpFormat, HelpLessonVideo>>; demo?: boolean;
};
/** Which answer a video goes with: the one its lesson.json names (`help`), else the one asked the same way. */
export function lessonTopic(l: HelpLesson, topics: HelpTopic[], names: HelpCtx["names"]): HelpTopic | null {
  for (const id of l.help) { const t = topics.find((x) => x.id === id); if (t) return t; }
  const q = norm(fill(l.question, names));
  return topics.find((t) => [t.q, ...(t.also ?? [])].some((a) => norm(fill(a, names)) === q)) ?? null;
}
/** Can this OS show this video? Its area's switches are on (lib/help-topics.ts LESSON_AREAS), and what it films is in
 *  this build. */
export const lessonShown = (l: HelpLesson, areas: Record<string, FeatureKey[] | null>, has: (k: FeatureKey) => boolean) => {
  const need = Object.hasOwn(areas, l.area) ? areas[l.area] : [];
  return need !== null && need.every(has);
};
/** The video for a screen: the phone cut on a phone, else the wide one (and either when only one was made). */
export const videoFor = (l: HelpLesson, format: HelpFormat) => l.video[format] ?? l.video[format === "phone" ? "wide" : "phone"] ?? null;

export const AREAS: HelpArea[] = [
  { id: "start", label: "Getting around" },
  { id: "agent", label: "Your agent" },
  { id: "people", label: "Messages with people" },
  { id: "files", label: "Files and documents" },
  { id: "notes", label: "Notes and reminders" },
  { id: "music", label: "Music" },
  { id: "work", label: "Everyday work" },
  { id: "setup", label: "Your setup" },
];
placeInto(AREAS, (ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => c.help?.areas ?? []), (a) => a.id); // the add-ons' own areas
export const AREA_LABEL = Object.fromEntries(AREAS.map((a) => [a.id, a.label])) as Record<HelpAreaId, string>;
