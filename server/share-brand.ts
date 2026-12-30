// What the public project share page (/share/p/<token>, server/project-share.ts) wears: the sharing OS's own brand, as a
// small set of tokens. There is one brand system, the skin (docs/SKINS.md): a skin's optional "share" block names the
// page's colours for light and dark, its faces and its corners, and its logo and name come along. Without a skin,
// The owner's own OS (instance.stock) wears Bruce Works, the Field Manual look; any other OS gets a clean neutral default
// that names no company but its own. Every value that reaches the page's CSS was checked when the skin was read
// (hex colours, plain family names, CSS lengths), or is written here.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { config, ROOT } from "./config.ts";
import * as skins from "./skin.ts";
import type { ShareColor, ShareTheme } from "./skin.ts";

type Colors = Record<ShareColor, string>;
type ShareFace = { id: string; family: string; weight: string; style: "normal" | "italic"; file: () => string | null };
export type ShareBrand = {
  /** The company name in the brand bar. */
  name: string;
  light: Colors; dark: Colors;
  /** CSS font-family stacks. */
  fonts: { display: string; body: string; mono: string };
  /** The @font-face rules the page asks for, each served at <link>/fonts/<id>.woff2. */
  faces: ShareFace[];
  radius: { card: string; control: string; pill: string };
  displayCase: "uppercase" | "none";
  /** The band under the footer: Field Manual's hazard stripes, a solid accent line, or nothing. */
  band: "hazard" | "solid" | "none";
  /** The mark: Bruce Works' own (drawn inline), the skin's pictures (served at <link>/brand/logo[-dark]), or none. */
  logo: { kind: "bruce-works" } | { kind: "skin"; light: string; dark: string | null } | { kind: "none" };
};

const STACKS: Record<(typeof skins.SHARE_STACKS)[number], string> = {
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  serif: "ui-serif, Georgia, 'Times New Roman', serif",
  rounded: "ui-rounded, 'SF Pro Rounded', system-ui, sans-serif",
  condensed: "'Arial Narrow', 'Roboto Condensed', system-ui, sans-serif",
  mono: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
};

/** The neutral default: quiet greys and one blue, system faces, soft corners. */
const NEUTRAL: { light: Colors; dark: Colors } = {
  light: {
    page: "#f3f3f1", surface: "#ffffff", surface2: "#e9e9e5", inset: "#f7f7f5", ink: "#1a1c1e", text: "#383b40", muted: "#62666b",
    border: "#d6d7d2", strong: "#8a8e93", accent: "#2f5bd3", accentInk: "#ffffff", accentHover: "#2449b0", kicker: "#2f5bd3",
    link: "#2449b0", stage: "#17191c", logo: "#1a1c1e",
    pass: "#d8ead6", passInk: "#1e3a1e", passBar: "#3f7a45", fail: "#f5d6d0", failInk: "#7f1d14", failBar: "#c7392b",
    left: "#e9e9e5", leftInk: "#4a4d50", leftBar: "#b5b7b2",
  },
  dark: {
    page: "#131416", surface: "#1b1c1f", surface2: "#25272b", inset: "#101113", ink: "#ececea", text: "#c8cacd", muted: "#9a9ea3",
    border: "#32353a", strong: "#5a5e64", accent: "#8aa9ff", accentInk: "#0f1420", accentHover: "#a6beff", kicker: "#a6beff",
    link: "#a6beff", stage: "#0c0d0f", logo: "#ececea",
    pass: "#21352a", passInk: "#bfe1c4", passBar: "#5e9c61", fail: "#45221e", failInk: "#f7b9b1", failBar: "#d94e40",
    left: "#2a2d31", leftInk: "#b3b8be", leftBar: "#4b5057",
  },
};

/** Bruce Works, Field Manual: Bone and Night Ops grounds, Signal Yellow as a fill (never as text on Bone), square corners. */
const FIELD_MANUAL: { light: Colors; dark: Colors } = {
  light: {
    page: "#e8e4da", surface: "#f7f4ec", surface2: "#dfd9cb", inset: "#efece3", ink: "#15181c", text: "#32363c", muted: "#585b53",
    border: "#c4beae", strong: "#15181c", accent: "#feb019", accentInk: "#15181c", accentHover: "#e59b0b", kicker: "#c7392b",
    link: "#15181c", stage: "#15181c", logo: "#2a4282",
    pass: "#d4e4cf", passInk: "#1e3a1e", passBar: "#3a5a3a", fail: "#f3d1ca", failInk: "#7f1d14", failBar: "#c7392b",
    left: "#dfd9cb", leftInk: "#474a43", leftBar: "#b6afa0",
  },
  dark: {
    page: "#15181c", surface: "#1c2025", surface2: "#242a30", inset: "#111417", ink: "#e8e4da", text: "#c7cbd0", muted: "#8e949a",
    border: "#3a4139", strong: "#576056", accent: "#feb019", accentInk: "#15181c", accentHover: "#ffbe3f", kicker: "#e25b4c",
    link: "#feb019", stage: "#0d1013", logo: "#e8e4da",
    pass: "#223524", passInk: "#bce0ba", passBar: "#5e9c61", fail: "#46211d", failInk: "#f7b9b1", failBar: "#d94e40",
    left: "#2a3035", leftInk: "#b3b8be", leftBar: "#495159",
  },
};

// Field Manual's faces, from the OS's own font packages (the latin set of each weight the page uses)
const fontsource = (pkg: string, file: string) => () => {
  const abs = join(ROOT, "node_modules", "@fontsource", pkg, "files", file);
  return existsSync(abs) ? abs : null;
};
const BW_FACES: ShareFace[] = [
  { id: "display-700", family: "BW Display", weight: "700", style: "normal", file: fontsource("big-shoulders-display", "big-shoulders-display-latin-700-normal.woff2") },
  { id: "display-800", family: "BW Display", weight: "800", style: "normal", file: fontsource("big-shoulders-display", "big-shoulders-display-latin-800-normal.woff2") },
  ...["400", "500", "600", "700"].map((w): ShareFace => ({ id: `body-${w}`, family: "BW Body", weight: w, style: "normal", file: fontsource("barlow", `barlow-latin-${w}-normal.woff2`) })),
  ...["400", "500", "600"].map((w): ShareFace => ({ id: `mono-${w}`, family: "BW Mono", weight: w, style: "normal", file: fontsource("ibm-plex-mono", `ibm-plex-mono-latin-${w}-normal.woff2`) })),
];

function bruceWorks(): ShareBrand {
  return {
    name: config.instance.brand || "Bruce Works", ...FIELD_MANUAL,
    fonts: {
      display: "'BW Display', Impact, 'Arial Narrow', sans-serif",
      body: "'BW Body', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      mono: "'BW Mono', ui-monospace, 'SF Mono', monospace",
    },
    faces: BW_FACES, radius: { card: "0px", control: "0px", pill: "0px" }, displayCase: "uppercase", band: "hazard", logo: { kind: "bruce-works" },
  };
}

function neutral(name: string): ShareBrand {
  return {
    name, light: { ...NEUTRAL.light }, dark: { ...NEUTRAL.dark }, fonts: { display: STACKS.system, body: STACKS.system, mono: STACKS.mono },
    faces: [], radius: { card: "10px", control: "8px", pill: "999px" }, displayCase: "none", band: "solid", logo: { kind: "none" },
  };
}

/** The plain look with no name or mark: the page for a link that isn't one, or has ended (project-share.ts shareMessage). */
export const neutralBrand = () => neutral("");

/** A skin's look: the neutral default, then the skin's corners, logo and faces, then its "share" block on top. */
function fromSkin(s: skins.Skin, fallbackName: string): ShareBrand {
  const t: ShareTheme = s.share ?? { name: null, light: {}, dark: {}, fonts: {}, radius: {}, displayCase: null, band: null };
  const b = neutral(t.name ?? fallbackName);
  b.light = { ...b.light, ...t.light };
  b.dark = { ...b.dark, ...t.dark };
  const faces = new Map<string, ShareFace[]>();
  s.fonts.forEach((f, i) => faces.set(f.family, [...faces.get(f.family) ?? [], {
    id: `skin-${i}`, family: f.family, weight: f.weight, style: f.style, file: () => skins.resolveIn(s.dir, f.file, [".woff2"]),
  }]));
  const used: ShareFace[] = [];
  const face = (choice: string | undefined, fallback: string) => {
    if (!choice) return fallback;
    if (Object.hasOwn(STACKS, choice)) return STACKS[choice as keyof typeof STACKS]; // (never a face named "constructor")
    for (const f of faces.get(choice) ?? []) if (!used.includes(f)) used.push(f);
    return `'${choice}', ${fallback}`;
  };
  b.fonts = { display: face(t.fonts.display, b.fonts.display), body: face(t.fonts.body, b.fonts.body), mono: face(t.fonts.mono, b.fonts.mono) };
  b.faces = used;
  b.radius = {
    card: t.radius.card ?? s.radius.md ?? b.radius.card,
    control: t.radius.control ?? s.radius.sm ?? b.radius.control,
    pill: t.radius.pill ?? s.radius.pill ?? b.radius.pill,
  };
  if (t.displayCase) b.displayCase = t.displayCase;
  if (t.band) b.band = t.band;
  if (s.logo) b.logo = { kind: "skin", light: s.logo, dark: s.logoDark };
  return b;
}

/** The brand the share page wears right now. */
export function shareBrand(): ShareBrand {
  const name = config.instance.brand || config.instance.product;
  if (skins.skin) return fromSkin(skins.skin, name);
  return config.instance.stock ? bruceWorks() : neutral(name);
}

/** A skin logo's file, for <link>/brand/logo and /brand/logo-dark. */
export function brandLogo(which: "logo" | "logo-dark"): { abs: string; type: string } | null {
  const b = shareBrand();
  if (b.logo.kind !== "skin") return null;
  const rel = which === "logo" ? b.logo.light : b.logo.dark;
  return rel ? skins.fileFor(rel) : null;
}
/** A face's file, for <link>/fonts/<id>.woff2. Only the faces this brand uses. */
export function brandFont(id: string): string | null {
  return shareBrand().faces.find((f) => f.id === id)?.file() ?? null;
}

const VAR: Record<ShareColor, string> = {
  page: "--page-bg", surface: "--surface", surface2: "--surface-2", inset: "--surface-inset", ink: "--ink", text: "--ink-body", muted: "--ink-muted",
  border: "--border", strong: "--border-strong", accent: "--accent", accentInk: "--accent-ink", accentHover: "--accent-hover", kicker: "--kicker",
  link: "--link", stage: "--stage", logo: "--logo-b",
  pass: "--pass-bg", passInk: "--pass-ink", passBar: "--pass-bar", fail: "--fail-bg", failInk: "--fail-ink", failBar: "--fail-bar",
  left: "--left-bg", leftInk: "--left-ink", leftBar: "--left-bar",
};
const vars = (c: Colors) => (Object.keys(VAR) as ShareColor[]).map((k) => `${VAR[k]}:${c[k]}`).join(";");

/** The brand as CSS: the token block for light and dark, and (on a live link, `fontBase` = <link>/fonts/) its faces. */
export function brandCss(b: ShareBrand, fontBase?: string) {
  const faces = fontBase ? b.faces.map((f) => `@font-face{font-family:'${f.family}';src:url('${fontBase}${f.id}.woff2') format('woff2');font-weight:${f.weight};font-style:${f.style};font-display:swap}`).join("") : "";
  const band = b.band === "hazard" ? "repeating-linear-gradient(45deg,var(--accent) 0 14px,var(--ink-static) 14px 28px)" : b.band === "solid" ? "var(--accent)" : "transparent";
  return `${faces}:root{color-scheme:light dark;--font-display:${b.fonts.display};--font-body:${b.fonts.body};--font-mono:${b.fonts.mono};`
    + `--display-case:${b.displayCase};--display-track:${b.displayCase === "uppercase" ? ".025em" : "-.01em"};--radius:${b.radius.card};--radius-sm:${b.radius.control};`
    + `--radius-pill:${b.radius.pill};--band:${band};--band-h:${b.band === "none" ? "0" : b.band === "hazard" ? "6px" : "3px"};--ink-static:${b.light.ink};${vars(b.light)}}`
    + `@media (prefers-color-scheme:dark){:root{${vars(b.dark)}}}`;
}
