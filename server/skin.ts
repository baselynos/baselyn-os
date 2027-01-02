// Skins (docs/SKINS.md): a folder outside the repo with skin.json + skin.css + art, named by config `skin` or
// selected live from installed Catalog skins in `data/skins/<id>` (persisted in `data/active-skin.json`). Validated
// strictly and served read-only under /os/skin/. Switching skins takes effect immediately with no server restart.
// A skin that's missing or wrong is never half applied: the log says why and the OS wears its built-in Field Manual look.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { config, DATA } from "./config.ts";
import type { SkinInfo } from "../src/lib/instance-defs.ts";

const TYPES: Record<string, string> = {
  ".svg": "image/svg+xml; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".woff2": "font/woff2", ".css": "text/css; charset=utf-8",
};
const IMAGE = [".svg", ".png", ".jpg", ".jpeg", ".webp"], PNG = [".png"];
const COLOR = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i;
const LENGTH = /^(0|\d{1,4}(\.\d{1,3})?(px|rem|em|%))$/;
const RADII = ["sm", "md", "lg", "pill"] as const;
const THEMES = ["dark", "light", "system"] as const;
const ICONS = ["192", "512", "maskable", "badge"] as const;

type Font = { family: string; file: string; weight: string; style: "normal" | "italic" };
export type Skin = {
  dir: string; name: string; themeColor: { dark: string | null; light: string | null }; defaultTheme: (typeof THEMES)[number] | null;
  logo: string | null; logoDark: string | null; mascot: string | null; loader: "mascot" | "logo"; favicon: string | null;
  icons: Partial<Record<(typeof ICONS)[number], string>>; fonts: Font[]; radius: Partial<Record<(typeof RADII)[number], string>>; css: boolean;
  portraits: Record<string, string>; // agent id ("alix") → a picture of that agent
  share: ShareTheme | null; // the public project share page's look (server/share-brand.ts); null: a neutral default with this skin's logo and corners
};

/** The colours a skin can give the share page, per theme (docs/SKINS.md "The share page"). Any it leaves out stay the neutral default's. */
export const SHARE_COLORS = ["page", "surface", "surface2", "inset", "ink", "text", "muted", "border", "strong", "accent", "accentInk", "accentHover",
  "kicker", "link", "stage", "logo", "pass", "passInk", "passBar", "fail", "failInk", "failBar", "left", "leftInk", "leftBar"] as const;
export type ShareColor = (typeof SHARE_COLORS)[number];
/** A face: a family this skin ships (its `fonts`), or one of the system stacks. */
export const SHARE_STACKS = ["system", "serif", "rounded", "condensed", "mono"] as const;
export type ShareTheme = {
  name: string | null; light: Partial<Record<ShareColor, string>>; dark: Partial<Record<ShareColor, string>>;
  fonts: { display?: string; body?: string; mono?: string }; radius: { card?: string; control?: string; pill?: string };
  displayCase: "uppercase" | "none" | null; band: "hazard" | "solid" | "none" | null;
};

/** skin.json "share": what the public share page wears. Strict like the rest: a wrong value is an error. */
function parseShare(raw: unknown, fonts: Font[], errors: string[]): ShareTheme | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) { errors.push("share: must be an object"); return null; }
  const j = raw as Record<string, any>;
  const out: ShareTheme = { name: null, light: {}, dark: {}, fonts: {}, radius: {}, displayCase: null, band: null };
  if (j.name !== undefined) {
    if (typeof j.name === "string" && j.name.trim() && j.name.trim().length <= 40 && !/[\x00-\x1f<>]/.test(j.name)) out.name = j.name.trim();
    else errors.push("share.name: a short company name (40 characters at most)");
  }
  for (const theme of ["light", "dark"] as const) {
    const v = j[theme];
    if (v === undefined) continue;
    if (!v || typeof v !== "object" || Array.isArray(v)) { errors.push(`share.${theme}: must be { colour name: "#hex" }`); continue; }
    for (const [k, c] of Object.entries(v)) {
      if (!(SHARE_COLORS as readonly string[]).includes(k)) { errors.push(`share.${theme}.${k.slice(0, 30)}: not a share colour (${SHARE_COLORS.join(", ")})`); continue; }
      if (typeof c === "string" && COLOR.test(c)) out[theme][k as ShareColor] = c; else errors.push(`share.${theme}.${k}: must be a hex colour like #15181c`);
    }
  }
  if (j.fonts !== undefined) {
    if (!j.fonts || typeof j.fonts !== "object" || Array.isArray(j.fonts)) errors.push("share.fonts: must be { display, body, mono }");
    else for (const k of ["display", "body", "mono"] as const) {
      const v = j.fonts[k];
      if (v === undefined) continue;
      if (typeof v === "string" && ((SHARE_STACKS as readonly string[]).includes(v) || fonts.some((f) => f.family === v))) out.fonts[k] = v;
      else errors.push(`share.fonts.${k}: a family from this skin's "fonts", or one of ${SHARE_STACKS.join(", ")}`);
    }
  }
  if (j.radius !== undefined) {
    if (!j.radius || typeof j.radius !== "object" || Array.isArray(j.radius)) errors.push("share.radius: must be { card, control, pill }");
    else for (const k of ["card", "control", "pill"] as const) {
      const v = j.radius[k];
      if (v === undefined) continue;
      const s = typeof v === "number" ? `${v}px` : String(v);
      if (LENGTH.test(s)) out.radius[k] = s; else errors.push(`share.radius.${k}: a CSS length like 10px`);
    }
  }
  if (j.displayCase !== undefined) { if (j.displayCase === "uppercase" || j.displayCase === "none") out.displayCase = j.displayCase; else errors.push('share.displayCase: "uppercase" or "none"'); }
  if (j.band !== undefined) { if (["hazard", "solid", "none"].includes(j.band)) out.band = j.band; else errors.push('share.band: "hazard", "solid" or "none"'); }
  return out;
}

/** A path inside the skin folder → its real location, or null: no "..", no dotfiles, an allowed type, and the real file
 *  (symlinks followed) still inside the real folder. */
export function resolveIn(dir: string, rel: string, exts: string[] = Object.keys(TYPES)): string | null {
  if (typeof rel !== "string" || !rel || rel.length > 200 || rel.includes("\0") || rel.includes("\\")) return null;
  const parts = rel.split("/");
  if (parts.some((p) => !p || p.startsWith(".") || !/^[\w .()@+-]+$/.test(p))) return null;
  if (!exts.includes(extname(rel).toLowerCase())) return null;
  try {
    const root = realpathSync(dir), abs = realpathSync(join(root, ...parts));
    return abs.startsWith(root + sep) && exts.includes(extname(abs).toLowerCase()) && statSync(abs).isFile() ? abs : null;
  } catch { return null; }
}

/** skin.json → a Skin, or the reasons it can't be one. Unknown keys are ignored; a wrong value is an error, not a guess. */
export function parseSkin(dir: string, raw: unknown): { skin: Skin | null; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { skin: null, errors: ["skin.json must be an object"] };
  const j = raw as Record<string, any>;
  const file = (key: string, v: unknown, exts: string[]) => {
    if (v === undefined || v === null) return null;
    const abs = typeof v === "string" ? resolveIn(dir, v, exts) : null;
    if (!abs) errors.push(`${key}: "${String(v).slice(0, 80)}" must be a ${exts.map((e) => e.slice(1)).join("/")} file inside the skin folder`);
    return abs ? (v as string) : null;
  };
  const name = typeof j.name === "string" && j.name.trim() ? j.name.trim().slice(0, 60) : (errors.push("name: a short name is required"), "");
  const themeColor = { dark: null as string | null, light: null as string | null };
  if (j.themeColor !== undefined) {
    if (!j.themeColor || typeof j.themeColor !== "object") errors.push("themeColor: must be { dark, light }");
    else for (const k of ["dark", "light"] as const) {
      const v = j.themeColor[k];
      if (v === undefined) continue;
      if (typeof v === "string" && COLOR.test(v)) themeColor[k] = v; else errors.push(`themeColor.${k}: must be a hex colour like #fff5f8`);
    }
  }
  let defaultTheme: Skin["defaultTheme"] = null;
  if (j.defaultTheme !== undefined) { if (THEMES.includes(j.defaultTheme)) defaultTheme = j.defaultTheme; else errors.push('defaultTheme: must be "dark", "light" or "system"'); }
  const logo = file("logo", j.logo, IMAGE), logoDark = file("logoDark", j.logoDark, IMAGE), mascot = file("mascot", j.mascot, IMAGE), favicon = file("favicon", j.favicon, IMAGE);
  let loader: Skin["loader"] = mascot ? "mascot" : "logo";
  if (j.loader !== undefined) { if (j.loader === "mascot" || j.loader === "logo") loader = j.loader; else errors.push('loader: must be "mascot" or "logo"'); }
  if (loader === "mascot" && !mascot && !errors.length) errors.push('loader: "mascot" needs a mascot file');
  const icons: Skin["icons"] = {};
  if (j.icons !== undefined) {
    if (!j.icons || typeof j.icons !== "object" || Array.isArray(j.icons)) errors.push("icons: must be an object");
    else for (const k of ICONS) { const f = file(`icons.${k}`, j.icons[k], PNG); if (f) icons[k] = f; }
  }
  const fonts: Font[] = [];
  if (j.fonts !== undefined) {
    if (!Array.isArray(j.fonts) || j.fonts.length > 24) errors.push("fonts: must be a list (24 at most)");
    else j.fonts.forEach((f: any, i: number) => {
      const at = `fonts[${i}]`;
      if (!f || typeof f !== "object") return void errors.push(`${at}: must be { family, file, weight, style }`);
      const family = typeof f.family === "string" && /^[A-Za-z0-9][A-Za-z0-9 _-]{0,59}$/.test(f.family) ? f.family : (errors.push(`${at}.family: letters, digits, spaces and dashes only`), "");
      const src = file(`${at}.file`, f.file ?? "", [".woff2"]);
      const weight = f.weight === undefined ? "400" : /^([1-9]\d{2}|1000)( ([1-9]\d{2}|1000))?$/.test(String(f.weight)) ? String(f.weight) : (errors.push(`${at}.weight: a number like 600, or a range like "400 800"`), "");
      const style = f.style === undefined || f.style === "normal" ? "normal" : f.style === "italic" ? "italic" : (errors.push(`${at}.style: "normal" or "italic"`), "normal" as const);
      if (family && src && weight) fonts.push({ family, file: src, weight, style });
    });
  }
  const radius: Skin["radius"] = {};
  if (j.radius !== undefined) {
    if (!j.radius || typeof j.radius !== "object" || Array.isArray(j.radius)) errors.push("radius: must be { sm, md, lg, pill }");
    else for (const k of RADII) {
      const v = j.radius[k];
      if (v === undefined) continue;
      const s = typeof v === "number" ? `${v}px` : String(v);
      if (LENGTH.test(s)) radius[k] = s; else errors.push(`radius.${k}: a CSS length like 12px`);
    }
  }
  const portraits: Skin["portraits"] = {};
  if (j.portraits !== undefined) {
    if (!j.portraits || typeof j.portraits !== "object" || Array.isArray(j.portraits) || Object.keys(j.portraits).length > 40) errors.push("portraits: must be { \"<agent id>\": \"file\" } (40 at most)");
    else for (const [id, v] of Object.entries(j.portraits)) {
      if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id)) { errors.push(`portraits: "${id.slice(0, 40)}" isn't an agent id (lowercase letters, digits, dashes)`); continue; }
      const f = file(`portraits.${id}`, v, IMAGE);
      if (f) portraits[id] = f;
    }
  }
  const share = parseShare(j.share, fonts, errors);
  if (errors.length) return { skin: null, errors };
  return { skin: { dir, name, themeColor, defaultTheme, logo, logoDark, mascot, loader, favicon, icons, fonts, radius, portraits, share, css: !!resolveIn(dir, "skin.css", [".css"]) }, errors };
}

export const SKIN_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
export const RESERVED_SKIN_IDS = new Set(["host", "builtin", "default"]);
export const isCatalogSkinId = (id: unknown): id is string => typeof id === "string" && SKIN_ID_RE.test(id) && !RESERVED_SKIN_IDS.has(id);
export const skinsDir = () => join(DATA, "skins");
/** data/active-skin.json: which look is on (a catalog template switches it in with its add-ons, server/catalog.ts). */
export const activeSkinFile = () => join(DATA, "active-skin.json");

const ASSET_REF_EXTS = new Set([".svg", ".png", ".jpg", ".jpeg", ".webp", ".woff2"]);
const SVG_NS_OK = new Set([
  "http://www.w3.org/2000/svg",
  "https://www.w3.org/2000/svg",
  "http://www.w3.org/1999/xlink",
  "https://www.w3.org/1999/xlink",
  "http://www.w3.org/XML/1998/namespace",
]);

type CssToken =
  | { type: "at"; value: string }
  | { type: "func"; value: string }
  | { type: "url"; value: string }
  | { type: "ident"; value: string }
  | { type: "string"; value: string }
  | { type: "punct"; value: string };

const SCHEME_IDENT_RE = /^(?:https?|ftp|wss?|javascript|vbscript|data|file)$/i;
const SCHEME_IN_TEXT_RE = /(?:https?|ftp|wss?|javascript|vbscript|data|file):/i;
export const MAX_SKIN_TEXT_BYTES = 256 * 1024;
const MAX_CSS_PAREN_DEPTH = 32;
const MAX_VALIDATION_ERRORS = 25;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export function sanitizeLogText(s: string): string {
  return s.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 300);
}

/** Strictly decode a skin text file (.json, .css, .svg) as BOM-free UTF-8. Refuses UTF-32/UTF-16/UTF-8 BOMs and any
 *  invalid UTF-8 byte sequence so the browser cannot interpret the file in another charset (e.g. Shift_JIS). */
export function decodeStrictUtf8(bytes: Buffer, label: string): { ok: true; text: string } | { ok: false; error: string } {
  if (bytes.length >= 4 && ((bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff)
    || (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00))) {
    return { ok: false, error: `${label}: UTF-32 byte-order mark is not allowed` };
  }
  if (bytes.length >= 2 && ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe))) {
    return { ok: false, error: `${label}: UTF-16 byte-order mark is not allowed` };
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { ok: false, error: `${label}: UTF-8 byte-order mark is not allowed` };
  }
  try {
    return { ok: true, text: UTF8_DECODER.decode(bytes) };
  } catch {
    return { ok: false, error: `${label}: file is not valid UTF-8` };
  }
}

/** Single-pass CSS tokenizer that walks strings, comments, identifiers, unquoted url(), and escapes together so
 *  quoted "/*" can never hide CSS rules and escaped quotes outside strings can never confuse string boundaries.
 *  Fails closed on null bytes, unclosed comments/strings/url(), unescaped newlines in strings, or invalid escapes. */
function tokenizeSkinCss(raw: string, label: string): { ok: true; tokens: CssToken[] } | { ok: false; error: string } {
  if (raw.includes("\0")) return { ok: false, error: `${label}: null byte not allowed` };
  const css = raw.replace(/\r\n?|\f/g, "\n");
  const isHex = (c: string) => (c >= "0" && c <= "9") || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");
  const isSpace = (c: string) => c === " " || c === "\t" || c === "\n";
  const isIdentBody = (c: string) =>
    (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_" || c === "-" || c.charCodeAt(0) >= 0x80;
  const isIdentStartAt = (pos: number): boolean => {
    if (pos >= css.length) return false;
    const c = css[pos];
    if (c === "\\" || (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c.charCodeAt(0) >= 0x80) return true;
    if (c === "-") {
      const n = css[pos + 1];
      if (!n) return false;
      return n === "-" || n === "\\" || (n >= "a" && n <= "z") || (n >= "A" && n <= "Z") || n === "_" || n.charCodeAt(0) >= 0x80;
    }
    return false;
  };

  const readEscape = (pos: number, inString: boolean): { ok: true; ch: string; next: number } | { ok: false; error: string } => {
    if (pos + 1 >= css.length) return { ok: false, error: `${label}: trailing backslash escape` };
    const nextChar = css[pos + 1];
    if (nextChar === "\n") {
      if (inString) return { ok: true, ch: "", next: pos + 2 };
      return { ok: false, error: `${label}: invalid backslash newline outside string` };
    }
    if (isHex(nextChar)) {
      let end = pos + 1;
      while (end < css.length && end - (pos + 1) < 6 && isHex(css[end])) end++;
      const cp = parseInt(css.slice(pos + 1, end), 16);
      if (end < css.length && isSpace(css[end])) end++;
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        return { ok: false, error: `${label}: invalid unicode escape in CSS` };
      }
      return { ok: true, ch: String.fromCodePoint(cp), next: end };
    }
    return { ok: true, ch: nextChar, next: pos + 2 };
  };

  const readIdent = (start: number): { ok: true; value: string; next: number } | { ok: false; error: string } => {
    let val = "";
    let j = start;
    while (j < css.length) {
      const c = css[j];
      if (c === "\\") {
        const esc = readEscape(j, false);
        if (!esc.ok) return esc;
        val += esc.ch;
        j = esc.next;
        continue;
      }
      if (isIdentBody(c)) {
        val += c;
        j++;
        continue;
      }
      break;
    }
    return { ok: true, value: val, next: j };
  };

  const tokens: CssToken[] = [];
  let i = 0;
  while (i < css.length) {
    const ch = css[i];
    if (isSpace(ch)) {
      i++;
      continue;
    }
    // Real CSS comment (only when outside strings)
    if (ch === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      if (close < 0) return { ok: false, error: `${label}: unclosed CSS comment is not allowed` };
      i = close + 2;
      continue;
    }
    // CSS string literal: /* and */ inside quotes are plain text, NEVER comments
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let val = "";
      let closed = false;
      i++;
      while (i < css.length) {
        const sc = css[i];
        if (sc === quote) { closed = true; i++; break; }
        if (sc === "\n") return { ok: false, error: `${label}: unescaped newline inside CSS string` };
        if (sc === "\\") {
          const esc = readEscape(i, true);
          if (!esc.ok) return esc;
          val += esc.ch;
          i = esc.next;
          continue;
        }
        val += sc;
        i++;
      }
      if (!closed) return { ok: false, error: `${label}: unclosed CSS string is not allowed` };
      tokens.push({ type: "string", value: val });
      continue;
    }
    // At-keyword (@import, @font-face, @media, @charset, …)
    if (ch === "@" && isIdentStartAt(i + 1)) {
      const id = readIdent(i + 1);
      if (!id.ok) return id;
      tokens.push({ type: "at", value: id.value });
      i = id.next;
      continue;
    }
    // Identifier, function, or unquoted url(...)
    if (isIdentStartAt(i)) {
      const id = readIdent(i);
      if (!id.ok) return id;
      i = id.next;
      if (css[i] === "(") {
        const lower = id.value.toLowerCase();
        if (lower === "url") {
          let j = i + 1;
          while (j < css.length && isSpace(css[j])) j++;
          if (j >= css.length) return { ok: false, error: `${label}: unclosed url() function` };
          if (css[j] === '"' || css[j] === "'") {
            tokens.push({ type: "func", value: id.value });
            i++;
            continue;
          }
          // Unquoted CSS url-token (CSS Syntax Level 3 §4.3.6): fail closed on quotes, comments, parens, or missing ')'
          let urlVal = "";
          while (j < css.length && !isSpace(css[j]) && css[j] !== ")") {
            const uc = css[j];
            if (uc === "/" && css[j + 1] === "*") return { ok: false, error: `${label}: comment inside unquoted url() is not allowed` };
            if (uc === '"' || uc === "'" || uc === "(") return { ok: false, error: `${label}: malformed unquoted url()` };
            if (uc === "\\") {
              const esc = readEscape(j, false);
              if (!esc.ok) return esc;
              urlVal += esc.ch;
              j = esc.next;
              continue;
            }
            urlVal += uc;
            j++;
          }
          while (j < css.length && isSpace(css[j])) j++;
          if (css[j] !== ")") return { ok: false, error: `${label}: unclosed or malformed url() function` };
          tokens.push({ type: "url", value: urlVal });
          i = j + 1;
          continue;
        }
        tokens.push({ type: "func", value: id.value });
        i++;
        continue;
      }
      tokens.push({ type: "ident", value: id.value });
      continue;
    }
    tokens.push({ type: "punct", value: ch });
    i++;
  }
  return { ok: true, tokens };
}

function safeCssAssetTarget(rawTarget: string, opts: { dir?: string; allowedFiles?: ReadonlySet<string> }): string | null {
  const trimmed = rawTarget.trim();
  const compact = trimmed.replace(/[\x00-\x20]/g, "");
  if (!trimmed) return "empty URL reference";
  if (/^#[A-Za-z0-9_-]+$/.test(trimmed)) return null; // pure local SVG fragment reference
  if (/^[a-z][a-z0-9+.-]*:/i.test(compact)) return `external or scheme URL "${trimmed.slice(0, 60)}" is not allowed`;
  if (compact.startsWith("//") || trimmed.startsWith("/")) return `non-local URL "${trimmed.slice(0, 60)}" is not allowed`;
  if (trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("\\") || trimmed.includes("\0")) {
    return `invalid local asset reference "${trimmed.slice(0, 60)}"`;
  }
  const parts = trimmed.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || p.startsWith(".") || !/^[\w .()@+-]+$/.test(p))) {
    return `asset path "${trimmed.slice(0, 60)}" must stay inside the skin folder`;
  }
  const ext = extname(trimmed).toLowerCase();
  if (!ASSET_REF_EXTS.has(ext)) return `disallowed asset type in "${trimmed.slice(0, 60)}"`;
  if (opts.allowedFiles && !opts.allowedFiles.has(trimmed)) {
    return `referenced file "${trimmed.slice(0, 60)}" is not in this skin`;
  }
  if (opts.dir && !resolveIn(opts.dir, trimmed, [...ASSET_REF_EXTS])) {
    return `referenced file "${trimmed.slice(0, 60)}" does not exist in the skin folder`;
  }
  return null;
}

/** Validate skin CSS strictly in O(n) time: 256 KB cap, single-pass tokenizer walking strings/comments/escapes
 *  together, linear stack-based paren matching with depth cap (32), then one linear pass refusing @import,
 *  @font-face, external/scheme/protocol-relative URLs, *-image-set()/image() external strings, and script vectors. */
export function validateSkinCss(css: string, opts: { dir?: string; allowedFiles?: ReadonlySet<string>; file?: string } = {}): string[] {
  const label = opts.file ?? "skin.css";
  if (Buffer.byteLength(css, "utf8") > MAX_SKIN_TEXT_BYTES) {
    return [`${label}: CSS file exceeds 256 KB limit`];
  }
  if (css.charCodeAt(0) === 0xfeff) {
    return [`${label}: byte-order mark is not allowed`];
  }
  const tok = tokenizeSkinCss(css, label);
  if (!tok.ok) return [tok.error];
  const { tokens } = tok;

  // Linear pass 1: match every function/'(' with its closing ')' and enforce bounded nesting depth.
  const closeAt = new Int32Array(tokens.length).fill(-1);
  const parenStack: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "func" || (t.type === "punct" && t.value === "(")) {
      parenStack.push(i);
      if (parenStack.length > MAX_CSS_PAREN_DEPTH) {
        return [`${label}: CSS parenthesis nesting depth exceeds limit`];
      }
    } else if (t.type === "punct" && t.value === ")") {
      if (parenStack.length === 0) {
        return [`${label}: unmatched closing parenthesis in CSS`];
      }
      const open = parenStack.pop()!;
      closeAt[open] = i;
    }
  }
  if (parenStack.length > 0) {
    return [`${label}: unclosed parenthesis or function in CSS`];
  }

  // Linear pass 2: inspect every token once with a context stack (zero nested scans, bounded error count).
  const errors: string[] = [];
  const addErr = (msg: string) => { if (errors.length < MAX_VALIDATION_ERRORS) errors.push(msg); };
  const fnStack: ("url" | "image" | "other")[] = [];
  let imageFnDepth = 0;

  for (let i = 0; i < tokens.length; i++) {
    if (errors.length >= MAX_VALIDATION_ERRORS) break;
    const t = tokens[i];
    if (t.type === "at") {
      const lower = t.value.toLowerCase();
      if (lower === "import") addErr(`${label}: @import rules are not allowed in skins`);
      else if (lower === "font-face") addErr(`${label}: @font-face rules belong in skin.json fonts[], not in CSS`);
      else if (lower === "charset") {
        const next = tokens[i + 1];
        if (!next || next.type !== "string" || next.value.trim().toLowerCase() !== "utf-8") {
          addErr(`${label}: @charset must be "utf-8" only`);
        }
      }
      continue;
    }
    if (t.type === "url") {
      const bad = safeCssAssetTarget(t.value, opts);
      if (bad) addErr(`${label}: ${bad}`);
      continue;
    }
    if (t.type === "string") {
      const compact = t.value.replace(/[\x00-\x20]/g, "");
      if (SCHEME_IN_TEXT_RE.test(compact) || compact.startsWith("//")) {
        addErr(`${label}: external or scheme URLs are not allowed in skin CSS strings`);
      }
      if (imageFnDepth > 0 && fnStack[fnStack.length - 1] !== "url") {
        const prev = tokens[i - 1];
        const after = tokens[i + 1];
        const isTypeArg = prev?.type === "func" && prev.value.toLowerCase() === "type" && after?.type === "punct" && after.value === ")";
        if (!isTypeArg) {
          const bad = safeCssAssetTarget(t.value, opts);
          if (bad) addErr(`${label}: image-set ${bad}`);
        }
      }
      continue;
    }
    if (t.type === "ident") {
      const lower = t.value.toLowerCase();
      const next = tokens[i + 1];
      if ((lower === "-moz-binding" || lower === "behavior") && next?.type === "punct" && next.value === ":") {
        addErr(`${label}: active CSS scripting directives are not allowed`);
      } else if (SCHEME_IDENT_RE.test(lower) && next?.type === "punct" && next.value === ":") {
        addErr(`${label}: external or scheme URLs are not allowed in skin CSS`);
      }
      continue;
    }
    if (t.type === "func") {
      const lower = t.value.toLowerCase();
      if (lower === "expression") {
        addErr(`${label}: active CSS scripting directives are not allowed`);
        fnStack.push("other");
        continue;
      }
      if (lower === "var" && imageFnDepth > 0) {
        addErr(`${label}: var() is not allowed inside image-set() or image()`);
        fnStack.push("other");
        continue;
      }
      if (lower === "url" || lower === "src") {
        const close = closeAt[i];
        if (close !== i + 2 || tokens[i + 1]?.type !== "string") {
          addErr(`${label}: ${lower}() must contain a single local asset string`);
        } else {
          const bad = safeCssAssetTarget(tokens[i + 1].value, opts);
          if (bad) addErr(`${label}: ${bad}`);
        }
        fnStack.push("url");
        continue;
      }
      if (lower === "image" || lower.endsWith("image-set")) {
        imageFnDepth++;
        fnStack.push("image");
        continue;
      }
      fnStack.push("other");
      continue;
    }
    if (t.type === "punct") {
      if (t.value === "(") {
        fnStack.push("other");
      } else if (t.value === ")") {
        const popped = fnStack.pop();
        if (popped === "image") imageFnDepth--;
      }
    }
  }
  return [...new Set(errors)];
}

// A skin from the Market that isn't one of ours: colors, corners and lettering, and nothing else. The Market's own tidy-up
// writes every one of them in exactly this form (scripts/plain-skin.mjs in the public list), so this is a second lock: if a
// sheet with anything more in it ever got on that list, no OS would take it. What each token may hold here is what that
// file writes, no wider: a color is #rrggbb, a corner is 32px at most, a font is one from its list.
const PLAIN_COLOR = "#[0-9a-f]{6}", PLAIN_TINT = `(?:${PLAIN_COLOR}|rgba\\(\\d{1,3}, \\d{1,3}, \\d{1,3}, [01](?:\\.\\d{1,3})?\\))`, PLAIN_NUMBER = "-?\\d{1,3}(?:\\.\\d{1,3})?";
const PLAIN_FONTS = new Set(("Barlow|Barlow Condensed|Big Shoulders Display|IBM Plex Mono|system-ui|sans-serif|serif|monospace|ui-sans-serif|ui-serif|ui-monospace|ui-rounded|-apple-system|BlinkMacSystemFont|Inter|Helvetica Neue|Helvetica|Arial|Arial Narrow|Segoe UI|Roboto|Verdana|Tahoma|Trebuchet MS|"
  + "Avenir|Avenir Next|Avenir Next Condensed|Futura|Gill Sans|Optima|SF Pro Text|SF Pro Display|SF Pro Rounded|New York|Georgia|Times New Roman|Times|Palatino|Garamond|Baskerville|Charter|Cambria|Didot|Rockwell|SF Mono|Menlo|Monaco|Consolas|Courier New|Courier|Cascadia Code|JetBrains Mono|Fira Code|Source Code Pro").split("|"));
const shaped = (of: string) => { const r = new RegExp(`^(?:${of})$`); return (v: string) => r.test(v); };
/** So many pixels, and no more. */
const upTo = (most: number) => (v: unknown) => { const m = typeof v === "string" ? /^(\d{1,3}(?:\.\d{1,3})?)px$/.exec(v) : null; return !!m && Number(m[1]) <= most; };
const plainColor = shaped(PLAIN_COLOR), plainTint = shaped(PLAIN_TINT), plainShadow = shaped(`none|${PLAIN_NUMBER}px ${PLAIN_NUMBER}px ${PLAIN_NUMBER}px ${PLAIN_NUMBER}px ${PLAIN_TINT}(?:, ${PLAIN_NUMBER}px ${PLAIN_NUMBER}px ${PLAIN_NUMBER}px ${PLAIN_NUMBER}px ${PLAIN_TINT}){0,2}`);
const PLAIN_STOP = `${PLAIN_TINT}(?: \\d{1,3}(?:px|%)?){0,2}`;
const PLAIN_VALUES = new Map<string, (v: string) => boolean>(([
  ["bg-0 bg-1 bg-2 bg-3 bg-4 text text-2 text-3 text-4 signal signal-ink signal-text code-accent alert alert-ink alert-text ok viz-1 viz-2 viz-3 logo-b sticky-amber sticky-bone sticky-olive sticky-sky sticky-rose sticky-ink sticky-olive-ink", plainColor],
  ["line line-2 signal-soft alert-soft logo-ghost", plainTint],
  ["ui cond mono display", (v) => { const all = v.split(", "); return all.length <= 8 && all.every((f) => PLAIN_FONTS.has(f.replace(/^"([^"]*)"$/, "$1"))); }],
  ["label-case display-case", shaped("none|uppercase")], ["label-spacing display-spacing", (v) => /^\d(\.\d{1,3})?$/.test(v) && Number(v) <= 2],
  ["radius-sm radius-md radius-lg", upTo(32)], ["radius-pill", upTo(999)], ["border-w", upTo(3)],
  ["shadow-1 shadow-2", (v) => plainShadow(v) && [...v.matchAll(/(-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px/g)].every((m) => Math.abs(+m[1]) <= 40 && Math.abs(+m[2]) <= 40 && +m[3] >= 0 && +m[3] <= 80 && Math.abs(+m[4]) <= 20)],
  ["hazard", shaped(`${PLAIN_TINT}|(?:repeating-)?linear-gradient\\(-?\\d{1,3}deg(?:, ${PLAIN_STOP}){2,8}\\)`)],
] as [string, (v: string) => boolean][]).flatMap(([names, ok]) => names.split(" ").map((n) => [n, ok] as const)));
const PLAIN_TWINS: Record<string, string> = { "signal-rgb": "signal", "alert-rgb": "alert", "ok-rgb": "ok" }; // (the same color once more, as numbers)
const PLAIN_CARD: Record<string, (v: any) => boolean> = {
  name: (v) => typeof v === "string", defaultTheme: (v) => ["dark", "light", "system"].includes(v),
  themeColor: (v) => only(v, { dark: shaped("#(?:[0-9a-f]{3}){1,2}"), light: shaped("#(?:[0-9a-f]{3}){1,2}") }), radius: (v) => only(v, { sm: upTo(32), md: upTo(32), lg: upTo(32), pill: upTo(999) }),
};
const only = (v: unknown, may: Record<string, (v: any) => boolean>) => !!v && typeof v === "object" && !Array.isArray(v) && Object.entries(v).every(([k, x]) => Object.hasOwn(may, k) && may[k](x));
/** What a Market skin by somebody else has in it that it can't have. Empty: it's only colors, corners and lettering. */
export function plainSkinErrors(files: ReadonlyMap<string, Buffer>): string[] {
  if ([...files.keys()].sort().join() !== "skin.css,skin.json") return ["it can only have a skin.json and a skin.css"];
  let card: unknown; try { card = JSON.parse(files.get("skin.json")!.toString("utf8")); } catch { return ["skin.json can't be read"]; }
  if (!only(card, PLAIN_CARD)) return ["skin.json sets more than a name, colors and corners"];
  const lines = files.get("skin.css")!.toString("utf8").split("\n"); let inside: Map<string, string> | null = null;
  if (lines.pop() !== "") return ["skin.css isn't in the Market's own form"];
  for (const [i, line] of lines.entries()) {
    const set = inside && line.length <= 600 ? /^  --([a-z0-9-]+): ([^;{}\\]+);$/.exec(line) : null;
    if (inside && set) {
      const [, token, v] = set, of = PLAIN_TWINS[token] && inside.get(PLAIN_TWINS[token]);
      if (of ? v === [1, 3, 5].map((n) => parseInt(of.slice(n, n + 2), 16)).join(", ") : PLAIN_VALUES.get(token)?.(v)) { inside.set(token, v); continue; }
    } else if (!inside && /^:root(\[data-theme="(dark|light)"\])? \{$/.test(line)) { inside = new Map(); continue; } else if (inside && line === "}") { inside = null; continue; }
    return [`skin.css, line ${i + 1}: more than colors, corners and lettering`];
  }
  return inside ? ["skin.css isn't in the Market's own form"] : [];
}

function section(css: string, selector: RegExp) {
  const values: Record<string, string> = {};
  for (const match of css.matchAll(selector)) {
    for (const one of match[1].split(";")) {
      const p = one.length > 2000 ? null : /--([\w-]+)\s*:\s*([^;{}]+)/.exec(one); // (nothing a phone draws with is that long, and a very long one only takes time)
      if (p) values[p[1]] = p[2].trim();
    }
  }
  return values;
}
/** Each token worked out once, and never longer than a color or a font needs: tokens that point at each other twice over
 *  would otherwise double with every step, and a few hundred letters of skin could hold up the whole server. */
const LONGEST = 400, DEEPEST = 20;
export function resolveTokens(values: Record<string, string>) {
  const done = new Map<string, string>();
  function value(name: string, parents: Set<string>): string {
    const known = done.get(name);
    if (known !== undefined) return known;
    const raw = values[name] ?? "";
    if (parents.has(name) || parents.size >= DEEPEST || raw.length > LONGEST) return "";
    const next = new Set(parents).add(name);
    const out = raw.replace(/var\(\s*--([\w-]+)(?:,\s*([^()]+))?\s*\)/g,
      (_, ref: string, fallback?: string) => value(ref, next) || fallback?.trim() || "");
    done.set(name, out.length > LONGEST ? "" : out);
    return done.get(name)!;
  }
  return Object.fromEntries(Object.keys(values).map((name) => [name, value(name, new Set())]));
}
/** A style sheet's tokens in the dark and in the light. Quick whatever is in it: one skin can't hold up the server. */
export function lookTokens(sheet: string) {
  let css = "";
  for (let at = 0; at < sheet.length;) { const from = sheet.indexOf("/*", at), to = from < 0 ? -1 : sheet.indexOf("*/", from + 2); css += sheet.slice(at, from < 0 ? undefined : from); at = from < 0 || to < 0 ? sheet.length : to + 2; }
  const shared = section(css, /:root\s*\{([^{}]*)\}/g);
  return {
    dark: resolveTokens({ ...shared, ...section(css, /:root\[data-theme=["']?dark["']?\]\s*\{([^{}]*)\}/g) }),
    light: resolveTokens({ ...shared, ...section(css, /:root\[data-theme=["']?light["']?\]\s*\{([^{}]*)\}/g) }),
  };
}

/** Try It uses the phone's reader (including older official sheets), then the plain skin's allowlist.
 * What comes out is only what a Market skin may say, each value read by its own strict rule: no selector, address,
 * picture or font file from the sheet ever reaches the window. */
export function plainSkinPreview(files: ReadonlyMap<string, Buffer>) {
  const card = JSON.parse(files.get("skin.json")!.toString("utf8"));
  const looks = lookTokens(files.get("skin.css")?.toString("utf8") ?? "");
  const pick = (tokens: Record<string, string>) => {
    const out: Record<string, string> = {};
    for (const [name, check] of PLAIN_VALUES) {
      const value = name.startsWith("radius-") ? card.radius?.[name.slice(7)] ?? tokens[name] : tokens[name];
      if (typeof value === "string" && check(value)) out[name] = value;
    }
    for (const [twin, name] of Object.entries(PLAIN_TWINS)) {
      if (out[name]) out[twin] = [1, 3, 5].map((n) => parseInt(out[name].slice(n, n + 2), 16)).join(", ");
    }
    return out;
  };
  return { dark: pick(looks.dark), light: pick(looks.light), theme: card.defaultTheme === "light" ? "light" : card.defaultTheme === "dark" ? "dark" : "system" };
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]{1,6});?/gi, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d{1,7});?/g, (_m, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&colon;/gi, ":")
    .replace(/&sol;/gi, "/")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n");
}

/** Linear-time CDATA unwrapper for `<style>` bodies (no quadratic regex). */
function unwrapCdataLinear(text: string): string {
  const lower = text.toLowerCase();
  let out = "";
  let pos = 0;
  while (pos < text.length) {
    const start = lower.indexOf("<![cdata[", pos);
    if (start < 0) {
      out += text.slice(pos);
      break;
    }
    out += text.slice(pos, start);
    const end = text.indexOf("]]>", start + 9);
    if (end < 0) {
      out += text.slice(start + 9);
      break;
    }
    out += text.slice(start + 9, end);
    pos = end + 3;
  }
  return out;
}

/** Validate skin SVG strictly in O(n) time: 256 KB cap, BOM-free UTF-8 only, refuses non-XML processing instructions,
 *  non-UTF-8 encoding declarations, namespace-prefixed active/SMIL/style elements, event handlers, XXE, unclosed
 *  CDATA/<style>/url(), backslashes outside <style>, and external href/src/url/attributes. */
export function validateSkinSvg(svg: string, file = "image.svg"): string[] {
  if (Buffer.byteLength(svg, "utf8") > MAX_SKIN_TEXT_BYTES) {
    return [`${file}: SVG file exceeds 256 KB limit`];
  }
  if (svg.charCodeAt(0) === 0xfeff) {
    return [`${file}: byte-order mark is not allowed`];
  }
  if (svg.includes("\0")) return [`${file}: null byte not allowed`];
  const errors: string[] = [];
  const addErr = (msg: string) => { if (errors.length < MAX_VALIDATION_ERRORS) errors.push(msg); };
  const norm = decodeXmlEntities(svg);
  const lower = norm.toLowerCase();

  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(norm)) addErr(`${file}: DOCTYPE and ENTITY declarations are not allowed`);

  // Linear processing instruction check: ONLY a single leading <?xml ... ?> (with no encoding or UTF-8) is allowed.
  let firstNonWs = 0;
  while (firstNonWs < norm.length && (norm[firstNonWs] === " " || norm[firstNonWs] === "\t" || norm[firstNonWs] === "\r" || norm[firstNonWs] === "\n")) {
    firstNonWs++;
  }
  let piPos = 0;
  while (piPos < norm.length && errors.length < MAX_VALIDATION_ERRORS) {
    const start = norm.indexOf("<?", piPos);
    if (start < 0) break;
    const end = norm.indexOf("?>", start + 2);
    if (end < 0) {
      addErr(`${file}: unclosed processing instruction is not allowed`);
      break;
    }
    const body = norm.slice(start + 2, end);
    const isLeadingXml = start === firstNonWs && /^xml(?:\s|$)/i.test(body);
    if (!isLeadingXml) {
      addErr(`${file}: processing instructions other than a leading <?xml?> declaration are not allowed`);
    } else {
      const encMatch = /\bencoding\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(body);
      if (encMatch) {
        const enc = (encMatch[1] ?? encMatch[2] ?? "").trim().toLowerCase();
        if (enc !== "utf-8") {
          addErr(`${file}: XML encoding must be UTF-8 only`);
        }
      }
    }
    piPos = end + 2;
  }

  // Linear CDATA balance check (fails closed on unclosed <![CDATA[).
  let cPos = 0;
  while (cPos < lower.length && errors.length < MAX_VALIDATION_ERRORS) {
    const start = lower.indexOf("<![cdata[", cPos);
    if (start < 0) break;
    const end = norm.indexOf("]]>", start + 9);
    if (end < 0) {
      addErr(`${file}: unclosed CDATA section is not allowed`);
      break;
    }
    cPos = end + 3;
  }

  // Non-backtracking active/animated/embedded element check including optional XML namespace prefix (e.g. <x:script>).
  if (/<\s*(?:\/\s*)?(?:[a-z0-9_-]+:)?(?:script|foreignObject|iframe|embed|object|audio|video|set|animate|animateTransform|animateMotion|mpath|handler)\b/i.test(norm)) {
    addErr(`${file}: active, animated, or embedded elements are not allowed in skin SVGs`);
  }
  if (/\bon[a-z]{2,30}\s*=/i.test(norm)) addErr(`${file}: inline event handlers are not allowed in skin SVGs`);

  // Linear <style> / <prefix:style> walk: matches </style\s*> and </prefix:style\s*>, fails closed if unclosed.
  const isXmlNameChar = (c: string) =>
    (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c === "_" || c === "-" || c === ":";
  const isWs = (c: string) => c === " " || c === "\t" || c === "\r" || c === "\n";
  let outsideStyle = "";
  let sPos = 0;
  while (sPos < norm.length && errors.length < MAX_VALIDATION_ERRORS) {
    const lt = norm.indexOf("<", sPos);
    if (lt < 0) {
      outsideStyle += norm.slice(sPos);
      break;
    }
    let j = lt + 1;
    while (j < norm.length && isWs(norm[j])) j++;
    const isCloseTag = norm[j] === "/";
    if (isCloseTag) {
      j++;
      while (j < norm.length && isWs(norm[j])) j++;
    }
    const nameStart = j;
    while (j < lower.length && isXmlNameChar(lower[j])) j++;
    const fullTag = lower.slice(nameStart, j);
    const colon = fullTag.lastIndexOf(":");
    const localTag = colon >= 0 ? fullTag.slice(colon + 1) : fullTag;
    const afterName = norm[j];
    const isStyleOpen = !isCloseTag && localTag === "style" && (afterName === undefined || isWs(afterName) || afterName === ">" || afterName === "/");
    if (!isStyleOpen) {
      outsideStyle += norm.slice(sPos, lt + 1);
      sPos = lt + 1;
      continue;
    }
    outsideStyle += norm.slice(sPos, lt);
    const tagEnd = norm.indexOf(">", j);
    if (tagEnd < 0) {
      addErr(`${file}: unclosed <style> tag is not allowed`);
      sPos = norm.length;
      break;
    }
    if (norm[tagEnd - 1] === "/") {
      sPos = tagEnd + 1;
      continue;
    }
    // Linearly find matching </style\s*> or </prefix:style\s*>
    let scan = tagEnd + 1;
    let closeStart = -1;
    let closeGt = -1;
    while (scan < norm.length) {
      const clt = norm.indexOf("</", scan);
      if (clt < 0) break;
      let k = clt + 2;
      while (k < norm.length && isWs(norm[k])) k++;
      const cNameStart = k;
      while (k < lower.length && isXmlNameChar(lower[k])) k++;
      const cFull = lower.slice(cNameStart, k);
      while (k < norm.length && isWs(norm[k])) k++;
      if (cFull === fullTag && norm[k] === ">") {
        closeStart = clt;
        closeGt = k;
        break;
      }
      scan = clt + 2;
    }
    if (closeGt < 0) {
      addErr(`${file}: unclosed <style> element is not allowed`);
      sPos = norm.length;
      break;
    }
    const cssBody = unwrapCdataLinear(norm.slice(tagEnd + 1, closeStart));
    for (const err of validateSkinCss(cssBody, { file: `${file} <style>` })) addErr(err);
    sPos = closeGt + 1;
  }

  // Outside <style>, icons never need CSS backslash escapes (closes presentation-attribute escape bypasses like u\72l()).
  if (outsideStyle.includes("\\")) {
    addErr(`${file}: backslash escapes are not allowed in skin SVGs outside <style>`);
  }

  // Linear url(...) scan outside <style>: fails closed on unclosed url() and refuses non-fragment targets.
  const outsideLower = outsideStyle.toLowerCase();
  let uPos = 0;
  while (uPos < outsideLower.length && errors.length < MAX_VALIDATION_ERRORS) {
    const idx = outsideLower.indexOf("url", uPos);
    if (idx < 0) break;
    const prev = idx > 0 ? outsideLower[idx - 1] : "";
    if (prev && /[a-z0-9_-]/.test(prev)) {
      uPos = idx + 3;
      continue;
    }
    let k = idx + 3;
    while (k < outsideLower.length && isWs(outsideLower[k])) k++;
    if (outsideLower[k] !== "(") {
      uPos = k;
      continue;
    }
    const close = outsideStyle.indexOf(")", k + 1);
    if (close < 0) {
      addErr(`${file}: unclosed url() in SVG is not allowed`);
      break;
    }
    const inner = outsideStyle.slice(k + 1, close).trim().replace(/^["']|["']$/g, "").trim();
    if (!/^#[A-Za-z0-9_-]+$/.test(inner)) {
      addErr(`${file}: external url() "${inner.slice(0, 60)}" is not allowed in SVG`);
    }
    uPos = close + 1;
  }

  // Single linear attribute pass outside <style>: validates xmlns, href/src, xml:base, inline style, and catches
  // scheme: or protocol-relative // at the start of any attribute value.
  for (const m of outsideStyle.matchAll(/\b([a-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    if (errors.length >= MAX_VALIDATION_ERRORS) break;
    const fullName = m[1].toLowerCase();
    const localName = fullName.includes(":") ? fullName.slice(fullName.lastIndexOf(":") + 1) : fullName;
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    const trimmed = val.trim();
    const compact = trimmed.replace(/[\x00-\x20]/g, "");
    if (fullName === "xmlns" || fullName.startsWith("xmlns:")) {
      if (!SVG_NS_OK.has(trimmed)) addErr(`${file}: external xmlns "${trimmed.slice(0, 60)}" is not allowed`);
      continue;
    }
    if (localName === "base") {
      addErr(`${file}: xml:base attributes are not allowed in skin SVGs`);
      continue;
    }
    if (localName === "href" || localName === "src") {
      if (!/^#[A-Za-z0-9_-]+$/.test(trimmed)) addErr(`${file}: external or non-fragment href/src "${trimmed.slice(0, 60)}" is not allowed`);
      continue;
    }
    if (localName === "style") {
      for (const err of validateSkinCss(val, { file: `${file} style` })) addErr(err);
      continue;
    }
    if (compact.startsWith("//") || SCHEME_IN_TEXT_RE.test(compact)) {
      addErr(`${file}: external or scheme URL in attribute "${fullName}" is not allowed`);
    }
  }

  // Catch-all scheme check outside standard SVG/XLink xmlns declarations (control/whitespace stripped).
  if (errors.length < MAX_VALIDATION_ERRORS) {
    const withoutXmlns = outsideStyle.replace(/\bxmlns(?::[a-z0-9_-]+)?\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, d?: string, s?: string) => {
      const uri = (d ?? s ?? "").trim();
      return SVG_NS_OK.has(uri) ? "" : full;
    });
    const compactRest = withoutXmlns.replace(/[\x00-\x20]/g, "");
    if (SCHEME_IN_TEXT_RE.test(compactRest)) {
      addErr(`${file}: external or scheme URLs are not allowed in skin SVGs`);
    }
  }
  return [...new Set(errors)];
}

/** Validate every CSS and SVG asset inside a skin folder on disk. */
export function validateSkinDirAssets(dir: string): string[] {
  const errors: string[] = [];
  const walk = (sub: string) => {
    for (const entry of readdirSync(join(dir, sub), { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const rel = sub ? `${sub}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        errors.push(`${rel}: symlinks are not allowed in catalog skins`);
        continue;
      }
      if (entry.isDirectory()) { walk(rel); continue; }
      const ext = extname(entry.name).toLowerCase();
      if (ext === ".css" || ext === ".svg") {
        const full = join(dir, rel);
        if (statSync(full).size > MAX_SKIN_TEXT_BYTES) {
          errors.push(`${rel}: ${ext.slice(1).toUpperCase()} file exceeds 256 KB limit`);
          continue;
        }
        const decoded = decodeStrictUtf8(readFileSync(full), rel);
        if (!decoded.ok) {
          errors.push(decoded.error);
          continue;
        }
        errors.push(...(ext === ".css" ? validateSkinCss(decoded.text, { dir, file: rel }) : validateSkinSvg(decoded.text, rel)));
      }
    }
  };
  walk("");
  return [...new Set(errors)];
}

/** Validate a skin directory without activating it or logging. */
export function validateSkinDir(dir: string, opts: { strictAssets?: boolean } = {}): { skin: Skin | null; errors: string[] } {
  try {
    if (!statSync(dir).isDirectory()) return { skin: null, errors: ["that path isn't a folder"] };
  } catch {
    return { skin: null, errors: ["no such folder"] };
  }
  const file = join(dir, "skin.json");
  if (!existsSync(file)) return { skin: null, errors: ["it has no skin.json"] };
  let raw: unknown;
  try {
    const bytes = readFileSync(file);
    if (opts.strictAssets) {
      if (bytes.byteLength > MAX_SKIN_TEXT_BYTES) return { skin: null, errors: ["skin.json exceeds 256 KB limit"] };
      const decoded = decodeStrictUtf8(bytes, "skin.json");
      if (!decoded.ok) return { skin: null, errors: [decoded.error] };
      raw = JSON.parse(decoded.text);
    } else {
      raw = JSON.parse(bytes.toString("utf8"));
    }
  } catch { return { skin: null, errors: ["skin.json isn't valid JSON"] }; } // the parser's own words can quote the file
  const parsed = parseSkin(dir, raw);
  if (!parsed.skin) return parsed;
  if (opts.strictAssets) {
    const assetErrors = validateSkinDirAssets(dir);
    if (assetErrors.length) return { skin: null, errors: assetErrors };
  }
  return parsed;
}

/** Read the saved active skin selection, if any. `undefined` means no override file exists (fall back to config.skin). */
export function readSavedChoice(): string | null | undefined {
  const file = activeSkinFile();
  if (!existsSync(file)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (raw?.id === null) return null;
    if (raw?.id === "host") return "host";
    if (isCatalogSkinId(raw?.id)) return raw.id;
  } catch {}
  return undefined;
}

function writeSavedChoice(id: string | null): void {
  mkdirSync(DATA, { recursive: true, mode: 0o700 }); // private when it's made here (see catalog-boot.ts makeDataFolder)
  const file = activeSkinFile();
  // written whole to a file only this call made (never one that was there, or a link), then renamed into place
  const tmp = `${file}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify({ id }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  renameSync(tmp, file);
}

let currentId: string | null = null;

function loadDir(dir: string, id: string, silent = false): Skin | null {
  const off = (why: string) => {
    if (!silent) console.error(`bwos: skin not loaded (${sanitizeLogText(why)}) — using the built-in look. Folder: ${sanitizeLogText(dir)}`);
    return null;
  };
  const { skin: parsed, errors } = validateSkinDir(dir, { strictAssets: id !== "host" });
  if (!parsed) return off(errors.join("; "));
  if (!silent) console.log(`bwos: skin "${sanitizeLogText(parsed.name)}" loaded from ${sanitizeLogText(dir)}`);
  currentId = id;
  return parsed;
}

function load(silent = false): Skin | null {
  currentId = null;
  const saved = readSavedChoice();
  if (saved === null) return null;
  if (saved && saved !== "host") {
    const dir = join(skinsDir(), saved);
    const loaded = loadDir(dir, saved, silent);
    if (loaded) return loaded;
    // If a saved catalog skin was removed out-of-band, fall back cleanly to built-in look.
    return null;
  }
  const dir = config.skin;
  if (!dir) return null;
  return loadDir(dir, "host", silent);
}

export let skin: Skin | null = load();

/** Reload the active skin live (no server restart needed). */
export function reload(silent = false): Skin | null {
  skin = load(silent);
  return skin;
}

/** Active skin id: `null` = built-in Field Manual, `"host"` = config.skin, or installed catalog skin slug. */
export const activeId = (): string | null => currentId;

/** Why the host skin can't be switched on, in plain words (what the check found goes to the server's log only: it can
 *  name files, paths and the parser's own words). */
const HOST_SKIN_PROBLEM = "The skin set in this OS's settings didn't pass the skin check, so it can't be switched on. Ask whoever runs this OS to look at its files.";

/** Switch active skin immediately and persist the choice in `data/active-skin.json`. */
export function activate(id: string | null): { ok: true; activeId: string | null; skin: SkinInfo | null } | { ok: false; status: number; error: string } {
  if (id === null || id === "") {
    writeSavedChoice(null);
    reload(true);
    return { ok: true, activeId: null, skin: null };
  }
  if (id === "host") {
    if (!config.skin) return { ok: false, status: 404, error: "This OS has no host skin configured in config.json." };
    const v = validateSkinDir(config.skin);
    if (!v.skin) {
      console.warn(`bwos: skin: the host skin wasn't switched on (${sanitizeLogText(v.errors.join("; "))})`);
      return { ok: false, status: 400, error: HOST_SKIN_PROBLEM };
    }
    writeSavedChoice("host");
    reload(true);
    return { ok: true, activeId: currentId, skin: info() };
  }
  if (!isCatalogSkinId(id)) return { ok: false, status: 400, error: "Invalid skin id." };
  const dir = join(skinsDir(), id);
  const v = validateSkinDir(dir, { strictAssets: true });
  if (!v.skin) {
    console.warn(`bwos: skin: "${id}" wasn't switched on (${sanitizeLogText(v.errors.join("; "))})`);
    return { ok: false, status: 404, error: "That skin isn't installed, or its files didn't pass the skin check, so it wasn't switched on." };
  }
  writeSavedChoice(id);
  reload(true);
  return { ok: true, activeId: currentId, skin: info() };
}

/** Information about the host config.skin folder, if one is set in config.json: `problem` is plain words for the
 *  owner, never the check's own findings. */
export function hostSkinInfo(): { id: "host"; name: string; valid: boolean; defaultTheme: Skin["defaultTheme"]; themeColor: Skin["themeColor"]; problem: string | null } | null {
  if (!config.skin) return null;
  const v = validateSkinDir(config.skin);
  return {
    id: "host",
    name: v.skin?.name ?? "Host skin",
    valid: !!v.skin,
    defaultTheme: v.skin?.defaultTheme ?? null,
    themeColor: v.skin?.themeColor ?? { dark: null, light: null },
    problem: v.skin ? null : HOST_SKIN_PROBLEM,
  };
}

export type InstalledSkinRecord = {
  id: string;
  name: string;
  defaultTheme: Skin["defaultTheme"];
  themeColor: Skin["themeColor"];
  description?: string;
  author?: string;
  version?: string;
  official?: boolean;
  swatches?: string[];
  commit?: string;
  sha256?: string;
  installedAt?: string;
  catalogManaged: boolean;
  /** a catalog look whose files aren't, byte for byte, the bundle its marker names (changed, added to, or holding a
   *  link): never reused as it is */
  modified?: true;
};

/** A pinned bundle's SHA-256 (server/catalog.ts computeBundleSha256): each file's path and SHA-256, sorted by path. */
export function bundleSha256(files: readonly { path: string; sha256: string }[]): string {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const payload = sorted.map((f) => `${f.path}\0${f.sha256}\n`).join("");
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

const MAX_LOOK_FILE_BYTES = 2_000_000;
const MAX_LOOK_BYTES = 10_000_000;

/** The bundle SHA-256 of what's really in a catalog look's folder, worked out from its files (never taken from its
 *  .catalog-meta.json), or null when anything in it isn't a plain file or folder (a link, or anything else), it holds
 *  a hidden name other than its marker or an empty folder, or it's bigger than a catalog look may be. */
export function folderBundleSha256(dir: string): string | null {
  const files: { path: string; sha256: string }[] = [];
  let total = 0;
  const walk = (rel: string): boolean => {
    let names: string[];
    try { names = readdirSync(rel ? join(dir, rel) : dir); } catch { return false; }
    if (rel && !names.length) return false;
    for (const name of names) {
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try { st = lstatSync(join(dir, r)); } catch { return false; }
      if (r === ".catalog-meta.json") { if (!st.isFile()) return false; continue; }
      if (name.startsWith(".") || st.isSymbolicLink()) return false;
      if (st.isDirectory()) { if (!walk(r)) return false; continue; }
      if (!st.isFile() || st.size > MAX_LOOK_FILE_BYTES || (total += st.size) > MAX_LOOK_BYTES) return false;
      try { files.push({ path: r, sha256: createHash("sha256").update(readFileSync(join(dir, r))).digest("hex") }); } catch { return false; }
    }
    return true;
  };
  try { if (!lstatSync(dir).isDirectory()) return null; } catch { return null; }
  return walk("") && files.length ? bundleSha256(files) : null;
}

/** True only when `dir` is a real (non-symlink) directory holding a regular (non-symlink) JSON `.catalog-meta.json`. */
export function hasCatalogMeta(dir: string): boolean {
  try {
    const dst = lstatSync(dir);
    if (dst.isSymbolicLink() || !dst.isDirectory()) return false;
    const p = join(dir, ".catalog-meta.json");
    const st = lstatSync(p);
    if (st.isSymbolicLink() || !st.isFile()) return false;
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    return !!parsed && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/** Valid catalog skins currently installed under `data/skins/<id>/`. */
export function installedSkins(): InstalledSkinRecord[] {
  const root = skinsDir();
  if (!existsSync(root)) return [];
  const out: InstalledSkinRecord[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || !isCatalogSkinId(entry.name)) continue;
    const dir = join(root, entry.name);
    const v = validateSkinDir(dir, { strictAssets: true });
    if (!v.skin) continue;
    const catalogManaged = hasCatalogMeta(dir);
    let meta: Record<string, any> = {};
    if (catalogManaged) {
      try { meta = JSON.parse(readFileSync(join(dir, ".catalog-meta.json"), "utf8")); } catch {}
    }
    // a catalog look's checksum is worked out again from what's really in its folder: its marker's word for it is kept
    // only when the files match it, byte for byte, with nothing added and no link anywhere in it
    const actual = catalogManaged ? folderBundleSha256(dir) : null;
    const matches = actual !== null && typeof meta.sha256 === "string" && meta.sha256.toLowerCase() === actual;
    if (catalogManaged && !matches) meta = { ...meta, sha256: actual ?? undefined, commit: undefined };
    out.push({
      id: entry.name,
      name: v.skin.name,
      defaultTheme: v.skin.defaultTheme,
      themeColor: v.skin.themeColor,
      ...(typeof meta.description === "string" ? { description: meta.description } : {}),
      ...(typeof meta.author === "string" ? { author: meta.author } : {}),
      ...(typeof meta.version === "string" ? { version: meta.version } : {}),
      ...(meta.official === true ? { official: true } : {}),
      ...(Array.isArray(meta.swatches) ? { swatches: meta.swatches.filter((s: unknown) => typeof s === "string") } : {}),
      ...(typeof meta.commit === "string" ? { commit: meta.commit } : {}),
      ...(typeof meta.sha256 === "string" ? { sha256: meta.sha256 } : {}),
      ...(typeof meta.installedAt === "string" ? { installedAt: meta.installedAt } : {}),
      catalogManaged,
      ...(catalogManaged && !matches ? { modified: true as const } : {}),
    });
  }
  return out;
}

const enc = (rel: string) => rel.split("/").map(encodeURIComponent).join("/");
/** Changes whenever skin.json, skin.css, a file it names, or the active skin folder changes, so browsers can cache /os/skin/* safely. */
export function version(): string {
  if (!skin) return "";
  let newest = 0;
  for (const rel of ["skin.json", "skin.css", skin.logo, skin.logoDark, skin.mascot, skin.favicon, ...Object.values(skin.icons), ...skin.fonts.map((f) => f.file), ...Object.values(skin.portraits)]) {
    if (!rel) continue;
    try { newest = Math.max(newest, statSync(join(skin.dir, rel)).mtimeMs); } catch {}
  }
  const stamp = Math.round(newest).toString(36);
  if (currentId && currentId !== "host") {
    const tag = createHash("sha256").update(skin.dir).digest("hex").slice(0, 6);
    return `${tag}${stamp}`;
  }
  return stamp;
}
/** The public address of a file in the skin ("/os/skin/logo.svg?v=…"), or null when the skin has none. */
export const url = (rel: string | null | undefined) => (skin && rel ? `/os/skin/${enc(rel)}?v=${version()}` : null);

/** What the UI is told (window.__BWOS_INSTANCE__.skin, /os/api/config). */
export function info(): SkinInfo | null {
  if (!skin) return null;
  return {
    name: skin.name, v: version(), defaultTheme: skin.defaultTheme, themeColor: skin.themeColor,
    logo: url(skin.logo), logoDark: url(skin.logoDark), mascot: url(skin.mascot), loader: skin.loader,
    portraits: Object.fromEntries(Object.entries(skin.portraits).map(([id, f]) => [id, url(f)!])),
  };
}

/** GET /os/skin/<file>: only real files inside the folder, only the types a skin needs. */
export function fileFor(rel: string): { abs: string; type: string } | null {
  if (!skin) return null;
  const abs = resolveIn(skin.dir, rel);
  return abs ? { abs, type: TYPES[extname(abs).toLowerCase()] } : null;
}

// the app's built-in icon files and the skin picture that stands in for each (most specific first)
const ICON_FOR: Record<string, (s: Skin) => (string | null | undefined)[]> = {
  "/favicon.ico": (s) => [s.icons["192"], s.favicon],
  "/icons/favicon.svg": (s) => [s.favicon, s.icons["192"]],
  "/icons/favicon-64.png": (s) => [s.icons["192"], s.favicon],
  "/icons/apple-touch-icon.png": (s) => [s.icons["192"]],
  "/icons/icon-192.png": (s) => [s.icons["192"]],
  "/icons/icon-512.png": (s) => [s.icons["512"], s.icons["192"]],
  "/icons/maskable-512.png": (s) => [s.icons.maskable, s.icons["512"], s.icons["192"]],
  "/icons/badge-96.png": (s) => [s.icons.badge, s.icons["192"]],
};
/** The skin's file for a built-in icon path (/favicon.ico, /icons/…), or null: no skin, or it has no picture for it. */
export function iconFor(pathname: string): { abs: string; type: string } | null {
  if (!skin) return null;
  const rel = (ICON_FOR[pathname]?.(skin) ?? []).find(Boolean);
  return rel ? fileFor(rel) : null;
}

/** The skin's own @font-face rules and its skin.json radius, as CSS that goes in front of skin.css. */
export function inlineCss(): string {
  const s = skin;
  if (!s) return "";
  const faces = s.fonts.map((f) => `@font-face{font-family:"${f.family}";src:url("${url(f.file)}") format("woff2");font-weight:${f.weight};font-style:${f.style};font-display:swap}`);
  const vars = RADII.filter((k) => s.radius[k]).map((k) => `--radius-${k}:${s.radius[k]}`);
  return faces.join("") + (vars.length ? `:root{${vars.join(";")}}` : "");
}

/** <head> additions: the fonts and radius, then skin.css (after the app's own stylesheet, so it wins). */
export function headTags(): string {
  if (!skin) return "";
  const css = inlineCss();
  return (css ? `<style id="bwos-skin-vars">${css}</style>` : "") + (skin.css ? `<link rel="stylesheet" id="bwos-skin" href="${url("skin.css")}">` : "");
}

export const themeColor = (theme: "dark" | "light") => skin?.themeColor[theme] ?? null;
/** The theme a first visit gets, as one of the two the page can paint before any script runs. */
export const firstTheme = (): "dark" | "light" => (skin?.defaultTheme === "light" ? "light" : "dark");
