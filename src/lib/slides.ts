// Field Manual slides — one small data model for 16:9 video decks and Instagram panels (4:5, 1:1, 3:4, 9:16).
// Layouts come from the brand kit's class decks (Brand kit → "Class Deck - AI Didn't Replace Me"): section header
// (red number + mono label), Big Shoulders headlines, night/bone grounds, one signal element, hazard strip.
// Shared by the renderer (src/components/Slide.tsx), the editor, and the server (cleaning what agents/AI send).

export const LAYOUTS = [
  { id: "title", name: "Title", hint: "OP tag, big headline, subtitle, photo panel" },
  { id: "statement", name: "Thesis", hint: "One big line — ==word== gets the signal block" },
  { id: "cards", name: "Cards", hint: "2–4 cards: a word and a line each" },
  { id: "steps", name: "Steps", hint: "STEP 1…N rows on bone" },
  { id: "list", name: "Key / value", hint: "Mono key, plain line — like the instructor slide" },
  { id: "compare", name: "Compare", hint: "Two columns; the right one is the answer" },
  { id: "proof", name: "Proof", hint: "Situation / brief / outcome + screen proof" },
  { id: "bars", name: "Bars", hint: "Flat horizontal meters, one highlighted" },
  { id: "image", name: "Screen", hint: "A big screenshot in a bordered panel" },
  { id: "picture", name: "Picture", hint: "One image filling the slide (an exported slide, a photo)" },
] as const;
// "html": a slide imported exactly from an HTML class deck (brand kit / Content Studio) — shown as it was designed,
// sanitized, not editable field by field. Only made by an import, never offered as a blank layout.
// Office decks (src/office/deck: a presentation as its own file, in any folder) add four plain layouts and offer these
// six first; the Field Manual ones above stay available to them under "More".
export const OFFICE_LAYOUTS = [
  { id: "title", name: "Title", hint: "The opening slide: a big headline and a line under it" },
  { id: "bullets", name: "Title + bullets", hint: "A heading and up to eight points" },
  { id: "columns", name: "Two columns", hint: "A heading over two lists, side by side" },
  { id: "image", name: "Picture", hint: "A heading, one picture, a caption" },
  { id: "quote", name: "Quote", hint: "One big line and who said it" },
  { id: "section", name: "Section", hint: "A divider between parts" },
] as const;
export type LayoutId = (typeof LAYOUTS)[number]["id"] | "bullets" | "columns" | "quote" | "section" | "html";
export type Ground = "night" | "bone";
export type SlideItem = { head: string; text: string; value?: number; hi?: boolean };
export type SlideImage = { src: string; x?: number; y?: number };
export type Slide = {
  id: string; layout: LayoutId; ground?: Ground;
  tag?: string;    // title: "OP-01 // UNLOCKING MY LIFE WITH AI"
  label?: string;  // section label: "BLK 1 · THE PROBLEM"
  title?: string;  // headline; ==text== marks the one signal element
  sub?: string;    // the line at the bottom
  items?: SlideItem[];
  image?: SlideImage | null;
  notes?: string;  // speaker notes (never rendered on the slide)
  html?: string;   // "html" slides: the section's inner markup (1920×1080 design)
  frame?: string;  // "html" slides: the section's own style (its background)
  from?: string;   // where an imported slide came from (file name), shown in the editor
};
export type Aspect = "16:9" | "4:5" | "1:1" | "3:4" | "9:16";
export const ASPECTS: Record<Aspect, { w: number; h: number; label: string }> = {
  "16:9": { w: 1920, h: 1080, label: "16:9 video slide" },
  "4:5": { w: 1080, h: 1350, label: "4:5 portrait (feed)" },
  "1:1": { w: 1080, h: 1080, label: "1:1 square" },
  "3:4": { w: 1080, h: 1440, label: "3:4 (fills the new grid)" },
  "9:16": { w: 1080, h: 1920, label: "9:16 Reel / Story" },
};

// Brand art bundled with the OS (public/brand, public/bots) — characters always sit inside a white photo panel.
export const BRAND_ART: { id: string; name: string; src: string; x: number; y?: number }[] = [
  { id: "bruce", name: "Bruce — standing", src: "/brand/bruce-full.jpg", x: 50, y: 30 },
  { id: "bruce-explain", name: "Bruce — explaining", src: "/brand/bruce-poses.jpg", x: 14 },
  { id: "bruce-think", name: "Bruce — thinking", src: "/brand/bruce-poses.jpg", x: 49 },
  { id: "bruce-point", name: "Bruce — pointing", src: "/brand/bruce-poses.jpg", x: 86 },
  { id: "mira", name: "Mira", src: "/bots/mira.png", x: 50 },
  { id: "apollo", name: "Apollo", src: "/bots/apollo.png", x: 50 },
  { id: "jade", name: "Jade", src: "/bots/jade.png", x: 50 },
  { id: "otto", name: "Otto", src: "/bots/otto.png", x: 50 },
  { id: "vulcan", name: "Vulcan", src: "/bots/vulcan.png", x: 50 },
];

export const defaultGround = (l: LayoutId): Ground => (l === "steps" || l === "proof" ? "bone" : "night");
export const creatable = (l: string) => LAYOUTS.some((x) => x.id === l);

const newId = () => Math.random().toString(36).slice(2, 10);
export function blankSlide(layout: LayoutId, n = 1, stock = false): Slide {
  const base = { id: newId(), layout, ground: defaultGround(layout) };
  switch (layout) {
    case "title": return stock
      ? { ...base, tag: "OP-00 // TOPIC", title: "THE HEADLINE —\n==THE PAYOFF==", sub: "BRUCE WORKS · YOUR OUTCOME UNLOCKED", image: { src: "/bots/mira.png", x: 50, y: 30 } }
      : { ...base, tag: "TOPIC", title: "THE HEADLINE —\n==THE PAYOFF==", sub: "YOUR NAME · THE DATE", image: null };
    case "statement": return { ...base, label: "THESIS", title: "THE MAGIC ISN'T THE CHATBOT.\nIT'S ==CONTEXT==.", sub: "Most people aren't missing motivation. They're missing a workflow." };
    case "cards": return { ...base, label: `BLK ${n} · THE PROBLEM`, title: "WHY IT BURNS YOU OUT", items: [{ head: "UNPAID", text: "No invoice, no boundary." }, { head: "SCATTERED", text: "Every problem in a different app." }, { head: "CONSTANT", text: "No off switch." }], sub: "" };
    case "steps": return { ...base, label: "HOMEWORK", title: "YOUR MISSION THIS WEEK", items: [{ head: "STEP 1", text: "Pick one messy problem" }, { head: "STEP 2", text: "Write the brief" }, { head: "STEP 3", text: "Run it" }] };
    case "list": return { ...base, label: "MEET THE TEAM", title: "YOUR NAME", items: [{ head: "ROLE", text: "What you do" }, { head: "EXPERIENCE", text: "What you have worked on" }, { head: "TODAY", text: "What you will cover" }], image: null };
    case "compare": return { ...base, label: "THE SHIFT", title: "SEARCH ENGINE VS. COWORKER", items: [{ head: "HOW MOST PEOPLE USE AI", text: "One-off questions\nNo memory\nFifty tools, zero system" }, { head: "THE COWORKER SETUP", text: "Knows your notes and goals\nRemembers context\nOne system doing real work" }] };
    case "proof": return { ...base, label: "PROOF-01", title: "THE PROOF", items: [{ head: "SITUATION", text: "What was going wrong" }, { head: "THE BRIEF", text: "What went in, what came out" }, { head: "OUTCOME", text: "What changed" }], image: null };
    case "bars": return { ...base, label: "THE NUMBERS", title: "WHERE THE TIME WENT", items: [{ head: "Before", text: "12 h/wk", value: 12 }, { head: "After", text: "3 h/wk", value: 3, hi: true }], sub: "" };
    case "image": return { ...base, label: "SCREEN PROOF", title: "WHAT IT LOOKS LIKE", image: null, sub: "" };
    case "picture": return { ...base, image: null };
    case "bullets": return { ...base, label: "", title: "What this slide is about", items: [{ head: "", text: "First point" }, { head: "", text: "Second point" }, { head: "", text: "Third point" }], sub: "" };
    case "columns": return { ...base, label: "", title: "Two sides", items: [{ head: "On one hand", text: "First point\nSecond point" }, { head: "On the other", text: "First point\nSecond point" }], sub: "" };
    case "quote": return { ...base, title: "Put the quote here, in one or two lines.", sub: "Who said it" };
    case "section": return { ...base, label: `Part ${n}`, title: "Section title", sub: "" };
    case "html": return { ...base, layout: "picture", image: null };
  }
}

// ── Cleaning: anything coming from AI, agents or an old save becomes a valid slide (unknown fields dropped) ──
const s = (v: unknown, max = 600) => (typeof v === "string" ? v.slice(0, max) : undefined);
const ids = new Set<string>([...LAYOUTS.map((l) => l.id), "bullets", "columns", "quote", "section", "html"]);
// an Office deck is one self-contained file, so its pictures travel inside it as data URLs (cleanSlide's `data` option)
const DATA_IMAGE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
function cleanImage(v: any, data = false): SlideImage | null {
  if (!v || typeof v !== "object" || typeof v.src !== "string") return null;
  if (data && v.src.length < 12_000_000 && DATA_IMAGE.test(v.src)) return { src: v.src, x: typeof v.x === "number" ? v.x : undefined, y: typeof v.y === "number" ? v.y : undefined };
  // only same-origin paths: bundled brand art, or this app's own asset/file URLs — never a remote URL
  const own = /^\/(brand|bots)\/[\w.-]+$/.test(v.src) || /^\/os\/api\/content\/assets\/\w+\/file$/.test(v.src) || /^\/os\/api\/ig\/\w+\/file\?rel=[\w%.\-()~!*']+$/.test(v.src);
  if (!own) return null;
  const n = (x: unknown) => (typeof x === "number" && isFinite(x) ? Math.max(0, Math.min(100, x)) : undefined);
  return { src: v.src, x: n(v.x), y: n(v.y) };
}
export function cleanSlide(v: any, opts: { data?: boolean } = {}): Slide | null {
  if (!v || typeof v !== "object" || !ids.has(v.layout)) return null;
  const items = Array.isArray(v.items) ? v.items.slice(0, 8).map((i: any) => ({
    head: s(i?.head, 120) ?? "", text: s(i?.text, 600) ?? "",
    ...(typeof i?.value === "number" && isFinite(i.value) ? { value: i.value } : {}), ...(i?.hi ? { hi: true } : {}),
  })) : undefined;
  return {
    id: typeof v.id === "string" && /^[\w-]{1,40}$/.test(v.id) ? v.id : newId(),
    layout: v.layout, ground: v.ground === "bone" || v.ground === "night" ? v.ground : defaultGround(v.layout),
    tag: s(v.tag, 120), label: s(v.label, 120), title: s(v.title, 400), sub: s(v.sub, 400), items,
    image: cleanImage(v.image, opts.data), notes: s(v.notes, 4000), from: s(v.from, 200),
    ...(v.layout === "html" ? { html: s(v.html, 200_000) ?? "", frame: s(v.frame, 2000) ?? "" } : {}),
  };
}
export const cleanSlides = (v: unknown, opts: { data?: boolean; max?: number } = {}) => (Array.isArray(v) ? v.slice(0, opts.max ?? 60).map((x) => cleanSlide(x, opts)).filter((x): x is Slide => !!x) : []);

/** "THE MAGIC IS ==CONTEXT==" → [["THE MAGIC IS ", false], ["CONTEXT", true]] */
export function marks(text: string): [string, boolean][] {
  const out: [string, boolean][] = [];
  let last = 0;
  for (const m of text.matchAll(/==(.+?)==/g)) {
    if (m.index! > last) out.push([text.slice(last, m.index), false]);
    out.push([m[1], true]);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push([text.slice(last), false]);
  return out;
}

// ── Themes: the same layouts in other clothes. "field" is the Field Manual look every Content deck has (and the default,
// so nothing there changes); the others are for Office decks. Each has a dark ("night") and a light ("bone") ground.
// `ppt` = the fonts a PowerPoint export names (the display fonts aren't on most machines; PowerPoint swaps in its own).
export type ThemeColors = { signal: string; night: string; night2: string; olive: string; bone: string; bone2: string; alert: string; steel: string; mist: string; lineBone: string; ink: string; inkSoft: string; white: string };
export type Theme = { id: string; name: string; c: ThemeColors; f: { display: string; body: string; cond: string; mono: string }; ppt: { display: string; body: string; mono: string }; upper: boolean; ground: Ground; weight: number };
const SANS = "Helvetica Neue, Helvetica, Arial, sans-serif", SERIF = "Georgia, 'Times New Roman', serif", MONO = "'IBM Plex Mono', ui-monospace, Menlo, monospace";
export const THEMES: Theme[] = [
  { id: "field", name: "Field Manual", upper: true, ground: "night", weight: 800,
    c: { signal: "#FEB019", night: "#15181C", night2: "#1c2023", olive: "#3A4139", bone: "#E8E4DA", bone2: "#E0DBCE", alert: "#C7392B", steel: "#8A8F94", mist: "#b9bdc2", lineBone: "#c4beae", ink: "#3d4147", inkSoft: "#5b5f56", white: "#ffffff" },
    f: { display: "'Big Shoulders Display', 'Barlow Condensed', sans-serif", body: "'Barlow', sans-serif", cond: "'Barlow Condensed', 'Barlow', sans-serif", mono: MONO },
    ppt: { display: "Big Shoulders Display", body: "Barlow", mono: "IBM Plex Mono" } },
  { id: "plain", name: "Plain", upper: false, ground: "bone", weight: 700,
    c: { signal: "#1a73e8", night: "#1f2329", night2: "#2a2f37", olive: "#414854", bone: "#ffffff", bone2: "#eef3fb", alert: "#1a73e8", steel: "#9aa3ad", mist: "#d5dae0", lineBone: "#d0d5dc", ink: "#30363d", inkSoft: "#5c6670", white: "#f6f8fa" },
    f: { display: SANS, body: SANS, cond: SANS, mono: MONO }, ppt: { display: "Arial", body: "Arial", mono: "Courier New" } },
  { id: "classic", name: "Classic", upper: false, ground: "bone", weight: 700,
    c: { signal: "#b8860b", night: "#22201c", night2: "#2d2a25", olive: "#4a453c", bone: "#f7f3ea", bone2: "#efe8d8", alert: "#8c2f23", steel: "#9a9385", mist: "#d8d2c4", lineBone: "#cfc7b4", ink: "#3a352c", inkSoft: "#6a6355", white: "#fffdf8" },
    f: { display: SERIF, body: SERIF, cond: SERIF, mono: MONO }, ppt: { display: "Georgia", body: "Georgia", mono: "Courier New" } },
  { id: "slate", name: "Slate", upper: false, ground: "night", weight: 700,
    c: { signal: "#4fd1c5", night: "#0f172a", night2: "#1e293b", olive: "#334155", bone: "#f1f5f9", bone2: "#e2e8f0", alert: "#f97316", steel: "#94a3b8", mist: "#cbd5e1", lineBone: "#cbd5e1", ink: "#334155", inkSoft: "#64748b", white: "#ffffff" },
    f: { display: SANS, body: SANS, cond: SANS, mono: MONO }, ppt: { display: "Arial", body: "Arial", mono: "Courier New" } },
];
export const themeOf = (id: string | null | undefined): Theme => THEMES.find((t) => t.id === id) ?? THEMES[0];

// ── An Office deck file (.bwdeck): JSON, one presentation. Agents can write one too (AGENTS.md). ──
export type DeckFile = { app: "bwos-deck"; version: 1; title: string; theme: string; slides: Slide[] };
export const DECK_MAX_SLIDES = 200;
export function cleanDeck(v: any): DeckFile {
  return { app: "bwos-deck", version: 1, title: s(v?.title, 160)?.trim() || "Untitled presentation", theme: themeOf(v?.theme).id, slides: cleanSlides(v?.slides, { data: true, max: DECK_MAX_SLIDES }) };
}
