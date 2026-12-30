// DrawingML colours (ECMA-376 Part 1 §20.1.2.3): the six ways to name a colour, the theme's scheme with the master's
// colour map in front of it, and the transforms after it (tint, shade, lumMod, alpha…). Tint and shade work on linear
// light; lum / sat / hue work in HSL. Checked against the colours PowerPoint's own object model reports for the same
// fills (tint 40 / 20, lumMod 75, lumMod 60 + lumOff 40, satMod 150, shade 50 + satMod 120, hueOff 60, alpha 50). Pure.
import { elsOf, type X } from "./xml.ts";

export type RGBA = { r: number; g: number; b: number; a: number }; // 0–255, alpha 0–1
export type Scheme = Record<string, string>;                      // dk1, lt1, accent1… → "RRGGBB"
export type ClrMap = Record<string, string>;                      // bg1 → lt1, tx1 → dk1…
export const DEFAULT_MAP: ClrMap = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2", accent1: "accent1", accent2: "accent2", accent3: "accent3", accent4: "accent4", accent5: "accent5", accent6: "accent6", hlink: "hlink", folHlink: "folHlink" };
export type ColorCtx = { scheme: Scheme; map: ClrMap; ph?: RGBA };

// the preset names PowerPoint itself writes (a:prstClr), plus the CSS ones people type
const PRESET: Record<string, string> = {
  black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00", cyan: "00FFFF", magenta: "FF00FF",
  gray: "808080", grey: "808080", ltGray: "D3D3D3", dkGray: "A9A9A9", silver: "C0C0C0", maroon: "800000", navy: "000080", olive: "808000",
  purple: "800080", teal: "008080", orange: "FFA500", lime: "00FF00", aqua: "00FFFF", fuchsia: "FF00FF", brown: "A52A2A", pink: "FFC0CB",
  gold: "FFD700", indigo: "4B0082", violet: "EE82EE", tan: "D2B48C", beige: "F5F5DC", coral: "FF7F50", salmon: "FA8072", khaki: "F0E68C",
  dkBlue: "00008B", dkRed: "8B0000", dkGreen: "006400", ltBlue: "ADD8E6", ltGreen: "90EE90", ltYellow: "FFFFE0", crimson: "DC143C",
};
const SYS: Record<string, string> = { windowText: "000000", window: "FFFFFF", btnFace: "F0F0F0", btnText: "000000", highlight: "3399FF", highlightText: "FFFFFF", grayText: "6D6D6D" };

const hex = (h: string | undefined): RGBA | null => {
  const m = /^#?([0-9a-fA-F]{6})/.exec(h ?? "");
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 };
};
const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const unlin = (c: number) => { c = Math.max(0, Math.min(1, c)); return (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255; };
function toHsl({ r, g, b }: RGBA) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}
// Saturation and lightness aren't clamped on the way: a satMod past full saturation pushes the channels out of range and
// only they are clamped, which is what PowerPoint reports for the same colour (its own object model, checked).
function fromHsl(h: number, s: number, l: number, a: number): RGBA {
  h = ((h % 360) + 360) % 360; s = Math.max(0, s); l = Math.max(0, l);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => { t = ((t % 1) + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  const c = (v: number) => Math.max(0, Math.min(1, v)) * 255;
  return { r: c(f(h / 360 + 1 / 3)), g: c(f(h / 360)), b: c(f(h / 360 - 1 / 3)), a };
}

/** The base colour a colour element names, before its transforms. */
function baseOf(c: X, ctx: ColorCtx): RGBA | null {
  const v = c.attrs.val;
  switch (c.tag) {
    case "a:srgbClr": return hex(v);
    case "a:sysClr": return hex(c.attrs.lastClr) ?? hex(SYS[v]) ?? hex("000000");
    case "a:prstClr": return hex(PRESET[v]) ?? hex("000000");
    case "a:schemeClr": {
      if (v === "phClr") return ctx.ph ? { ...ctx.ph } : null;
      const key = ctx.map[v] ?? v;
      return hex(ctx.scheme[key]) ?? hex(ctx.scheme[v]);
    }
    case "a:hslClr": return fromHsl(Number(c.attrs.hue ?? 0) / 60000, Number(c.attrs.sat ?? 0) / 100000, Number(c.attrs.lum ?? 0) / 100000, 1);
    case "a:scrgbClr": return { r: unlin(Number(c.attrs.r ?? 0) / 100000), g: unlin(Number(c.attrs.g ?? 0) / 100000), b: unlin(Number(c.attrs.b ?? 0) / 100000), a: 1 };
  }
  return null;
}

/** A colour element (a:srgbClr, a:schemeClr…) → RGBA, transforms applied. The channels stay exact between transforms
 *  and are rounded once at the end (lumMod 60 + lumOff 40 of E97132 is 242,170,132, as PowerPoint has it). */
export function colorOf(c: X | undefined, ctx: ColorCtx): RGBA | null {
  const v = transformed(c, ctx);
  return v && { r: Math.round(v.r), g: Math.round(v.g), b: Math.round(v.b), a: Math.round(v.a * 100000) / 100000 };
}
function transformed(c: X | undefined, ctx: ColorCtx): RGBA | null {
  if (!c) return null;
  let rgb = baseOf(c, ctx);
  if (!rgb) return null;
  for (const t of elsOf(c)) {
    const n = Number(t.attrs.val ?? 0) / 100000;
    switch (t.tag) {
      case "a:alpha": rgb.a = n; break;
      case "a:alphaMod": rgb.a *= n; break;
      case "a:alphaOff": rgb.a = Math.max(0, Math.min(1, rgb.a + n)); break;
      case "a:tint": { const f = (x: number) => unlin(lin(x) * n + (1 - n)); rgb = { r: f(rgb.r), g: f(rgb.g), b: f(rgb.b), a: rgb.a }; break; }
      case "a:shade": { const f = (x: number) => unlin(lin(x) * n); rgb = { r: f(rgb.r), g: f(rgb.g), b: f(rgb.b), a: rgb.a }; break; }
      case "a:lumMod": case "a:lumOff": case "a:lum": case "a:satMod": case "a:satOff": case "a:sat": case "a:hueMod": case "a:hueOff": case "a:hue": {
        const h = toHsl(rgb);
        if (t.tag === "a:lumMod") h.l *= n; else if (t.tag === "a:lumOff") h.l += n; else if (t.tag === "a:lum") h.l = n;
        else if (t.tag === "a:satMod") h.s *= n; else if (t.tag === "a:satOff") h.s += n; else if (t.tag === "a:sat") h.s = n;
        else if (t.tag === "a:hueMod") h.h *= n; else if (t.tag === "a:hueOff") h.h += Number(t.attrs.val ?? 0) / 60000; else h.h = Number(t.attrs.val ?? 0) / 60000;
        rgb = fromHsl(h.h, h.s, h.l, rgb.a);
        break;
      }
      case "a:comp": { const h = toHsl(rgb); rgb = fromHsl(h.h + 180, h.s, h.l, rgb.a); break; }
      case "a:inv": rgb = { r: 255 - rgb.r, g: 255 - rgb.g, b: 255 - rgb.b, a: rgb.a }; break;
      case "a:gray": { const y: number = 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b; rgb = { r: y, g: y, b: y, a: rgb.a }; break; }
      case "a:red": rgb.r = n * 255; break;
      case "a:green": rgb.g = n * 255; break;
      case "a:blue": rgb.b = n * 255; break;
    }
  }
  return rgb;
}
/** The first colour element inside `x` (a:solidFill, a:fontRef, a:gs…). */
export const COLOR_TAGS = new Set(["a:srgbClr", "a:schemeClr", "a:sysClr", "a:prstClr", "a:hslClr", "a:scrgbClr"]);
export const colorIn = (x: X | undefined, ctx: ColorCtx) => colorOf(elsOf(x).find((k) => COLOR_TAGS.has(k.tag)), ctx);

export const css = (c: RGBA | null | undefined) => (!c ? "transparent" : c.a >= 1 ? `#${[c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}` : `rgba(${c.r},${c.g},${c.b},${Math.round(c.a * 1000) / 1000})`);
export const toHex = (c: RGBA) => [c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("").toUpperCase();
