// Sample pictures for demo mode, drawn from a seed: flat posters, thumbnails, crew bots, gear shots and landscapes as SVG
// data URIs, in Field Manual colours on the owner's OS and in plain ones (no hazard stripes) on anyone else's. They stand in
// for every Library, Studio, Motion, Instagram and link-preview image, so no real file is ever requested while demo mode
// is on. Same seed, same picture.
import { STOCK } from "./stock.ts";

const C = STOCK
  ? { night: "#15181C", ink: "#0F1114", signal: "#FEB019", bone: "#E8E4DA", olive: "#3A4139", steel: "#8A8F94", rust: "#C7392B", sky: "#5B7BD6", teal: "#3FA37A", plum: "#8E6C9E" }
  : { night: "#1C2436", ink: "#121826", signal: "#FFC95C", bone: "#F3EEE4", olive: "#2C4A52", steel: "#93A1B5", rust: "#F0785A", sky: "#6FA8F5", teal: "#5CC4A0", plum: "#A78BDB" };
const GROUNDS = STOCK ? [C.night, C.olive, "#1F2A38", "#2B2320", C.bone, "#233029"] : [C.night, C.olive, "#22386B", "#4A2B45", C.bone, "#1F4A43"];
const ACCENTS = [C.signal, C.rust, C.sky, C.teal, C.bone, C.plum];
export type ArtKind = "poster" | "thumb" | "bot" | "gear" | "photo";
const KINDS: ArtKind[] = ["poster", "thumb", "photo", "gear", "poster", "bot"];

function rng(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => { h += 0x6d2b79f5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const SIZES: Record<string, [number, number]> = { "1:1": [800, 800], "16:9": [1280, 720], "9:16": [720, 1280], "4:5": [800, 1000], "3:2": [1200, 800], "3:4": [900, 1200] };

/** An SVG string. kind/aspect default from the seed. */
export function artSvg(seed: string, opts: { kind?: ArtKind; aspect?: string; label?: string } = {}) {
  const r = rng(seed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const kind = opts.kind ?? pick(KINDS);
  const [w, h] = SIZES[opts.aspect ?? (kind === "thumb" ? "16:9" : kind === "photo" ? "3:2" : "1:1")] ?? SIZES["1:1"];
  const ground = kind === "bot" ? C.bone : kind === "gear" ? C.ink : pick(GROUNDS);
  const light = ground === C.bone;
  const accent = pick(ACCENTS.filter((a) => a !== ground && !(light && a === C.bone)));
  const m = Math.min(w, h), cx = w * (0.3 + r() * 0.4), cy = h * (0.3 + r() * 0.35);
  const parts: string[] = [`<rect width="${w}" height="${h}" fill="${ground}"/>`];
  const stripes = (y: number, hh: number) => !STOCK ? "" : `<g clip-path="url(#c)"><rect y="${y}" width="${w}" height="${hh}" fill="url(#hz)"/></g>`;
  if (kind === "poster") {
    for (let i = 0; i < 6; i++) parts.push(`<line x1="0" y1="${(h / 6) * i}" x2="${w}" y2="${(h / 6) * i}" stroke="${light ? C.night : C.bone}" stroke-opacity=".06"/>`);
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${m * (0.18 + r() * 0.12)}" fill="${accent}"/>`);
    const peaks = Array.from({ length: 5 }, (_, i) => `${(w / 4) * i},${h * (0.55 + r() * 0.2)}`).join(" ");
    parts.push(`<polygon points="0,${h} ${peaks} ${w},${h}" fill="${light ? C.olive : C.ink}" fill-opacity=".9"/>`);
    parts.push(stripes(h - m * 0.07, m * 0.07));
    if (r() > 0.4) parts.push(`<rect x="${w * 0.08}" y="${h * 0.08}" width="${m * 0.22}" height="${m * 0.05}" fill="${C.signal}"/>`);
  } else if (kind === "thumb") {
    const sx = w * (0.5 + r() * 0.12), mx = sx + (w - sx) / 2, my = h * (0.4 + r() * 0.2);
    parts.push(`<rect x="${sx}" width="${w - sx}" height="${h}" fill="${accent}" fill-opacity=".92"/>`);
    if (r() > 0.5) parts.push(`<circle cx="${mx}" cy="${my}" r="${h * 0.3}" fill="${C.night}" fill-opacity=".85"/><circle cx="${mx}" cy="${my}" r="${h * 0.12}" fill="${C.signal}"/>`);
    else for (let i = 0; i < 4; i++) parts.push(`<rect x="${sx + w * 0.05}" y="${h * (0.18 + i * 0.17)}" width="${(w - sx) * (0.35 + r() * 0.5)}" height="${h * 0.1}" fill="${i === 1 ? C.signal : C.night}" fill-opacity=".9"/>`);
    parts.push(`<rect x="${w * 0.06}" y="${h * 0.62}" width="${w * 0.36}" height="${h * 0.1}" fill="${C.signal}"/><rect x="${w * 0.06}" y="${h * 0.76}" width="${w * 0.26}" height="${h * 0.05}" fill="${C.bone}" fill-opacity=".7"/>`);
    parts.push(stripes(0, h * 0.05));
  } else if (kind === "bot") {
    const hx = w / 2, hy = h * 0.46, hs = m * 0.36;
    parts.push(`<rect x="${hx - hs}" y="${h * 0.74}" width="${hs * 2}" height="${h * 0.3}" rx="${hs * 0.2}" fill="${accent}"/>`);
    parts.push(`<line x1="${hx}" y1="${hy - hs * 0.9}" x2="${hx}" y2="${hy - hs * 1.25}" stroke="${C.night}" stroke-width="${m * 0.015}"/><circle cx="${hx}" cy="${hy - hs * 1.28}" r="${m * 0.03}" fill="${C.signal}"/>`);
    parts.push(`<rect x="${hx - hs}" y="${hy - hs * 0.9}" width="${hs * 2}" height="${hs * 1.7}" rx="${hs * 0.35}" fill="#F7F5F0" stroke="${C.night}" stroke-width="${m * 0.012}"/>`);
    parts.push(`<rect x="${hx - hs * 0.72}" y="${hy - hs * 0.45}" width="${hs * 1.44}" height="${hs * 0.8}" rx="${hs * 0.2}" fill="${C.night}"/>`);
    for (const dx of [-0.35, 0.35]) parts.push(`<circle cx="${hx + hs * dx}" cy="${hy - hs * 0.05}" r="${hs * 0.15}" fill="#5CE1E6"/>`);
  } else if (kind === "gear") {
    parts.push(`<ellipse cx="${w / 2}" cy="${h * 0.42}" rx="${w * 0.42}" ry="${h * 0.34}" fill="${C.steel}" fill-opacity=".12"/>`);
    const bw = w * 0.46, bh = h * 0.26, bx = (w - bw) / 2, by = h * 0.44;
    parts.push(`<ellipse cx="${w / 2}" cy="${by + bh + h * 0.04}" rx="${bw * 0.6}" ry="${h * 0.03}" fill="#000" fill-opacity=".5"/>`);
    if (r() > 0.5) { // a small box with knobs
      parts.push(`<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="#2A3036" stroke="#3A4139"/><rect x="${bx}" y="${by}" width="${bw}" height="${bh * 0.12}" fill="${C.bone}" fill-opacity=".08"/>`);
      for (let i = 0; i < 3; i++) parts.push(`<circle cx="${bx + bw * (0.22 + i * 0.2)}" cy="${by + bh * 0.55}" r="${bh * 0.14}" fill="${C.ink}" stroke="${C.steel}" stroke-opacity=".5"/>`);
      parts.push(`<rect x="${bx + bw * 0.78}" y="${by + bh * 0.4}" width="${bw * 0.1}" height="${bh * 0.3}" fill="${accent}"/>`);
    } else { // a camera
      const ch = bh * 1.3, cy0 = by + bh - ch;
      parts.push(`<rect x="${bx + bw * 0.1}" y="${cy0}" width="${bw * 0.8}" height="${ch}" rx="${ch * 0.08}" fill="#23282D" stroke="#3A4139"/><rect x="${bx + bw * 0.2}" y="${cy0 - ch * 0.12}" width="${bw * 0.18}" height="${ch * 0.14}" fill="#23282D"/>`);
      parts.push(`<circle cx="${bx + bw * 0.5}" cy="${cy0 + ch * 0.52}" r="${ch * 0.34}" fill="${C.ink}" stroke="${C.steel}" stroke-opacity=".6" stroke-width="${ch * 0.04}"/><circle cx="${bx + bw * 0.5}" cy="${cy0 + ch * 0.52}" r="${ch * 0.16}" fill="#1B2A3A"/><circle cx="${bx + bw * 0.46}" cy="${cy0 + ch * 0.47}" r="${ch * 0.04}" fill="${C.bone}" fill-opacity=".6"/>`);
      parts.push(`<rect x="${bx + bw * 0.74}" y="${cy0 + ch * 0.12}" width="${bw * 0.08}" height="${ch * 0.08}" fill="${accent}"/>`);
    }
  } else {
    parts.push(`<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${pick(["#1F2A38", "#3B2F4A", "#24364A"])}"/><stop offset="1" stop-color="${pick(["#D9824A", "#E0A95B", "#B85C4A"])}"/></linearGradient></defs>`);
    parts.push(`<rect width="${w}" height="${h}" fill="url(#sky)"/><circle cx="${cx}" cy="${h * 0.58}" r="${m * 0.12}" fill="${C.bone}" fill-opacity=".85"/>`);
    for (const [k, col] of [[0.62, "#2B2320"], [0.72, "#1C1A18"], [0.82, C.ink]] as [number, string][]) {
      const pts = Array.from({ length: 7 }, (_, i) => `${(w / 6) * i},${h * (k + (r() - 0.5) * 0.12)}`).join(" ");
      parts.push(`<polygon points="0,${h} ${pts} ${w},${h}" fill="${col}"/>`);
    }
  }
  if (opts.label) {
    const fs = Math.round(m * (kind === "thumb" ? 0.16 : 0.12));
    parts.push(`<text x="${w * 0.06}" y="${h * (kind === "thumb" ? 0.52 : 0.2)}" font-family="${STOCK ? "Big Shoulders Display, Barlow Condensed" : "Bricolage Grotesque, Inter, system-ui"}, sans-serif" font-weight="800" font-size="${fs}" fill="${light ? C.night : C.bone}" letter-spacing="2">${esc(opts.label.toUpperCase())}</text>`);
  }
  const defs = `<defs><pattern id="hz" width="28" height="28" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="14" height="28" fill="${C.signal}"/><rect x="14" width="14" height="28" fill="${C.night}"/></pattern><clipPath id="c"><rect width="${w}" height="${h}"/></clipPath></defs>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${defs}${parts.join("")}</svg>`;
}

export const artUrl = (seed: string, opts?: { kind?: ArtKind; aspect?: string; label?: string }) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(artSvg(seed, opts))}`;

// half a second of silence: demo voice takes play, and nothing is fetched
let silence = "";
export function silentWav() {
  if (silence) return silence;
  const n = 4000, b = new Uint8Array(44 + n), v = new DataView(b.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); str(36, "data"); v.setUint32(40, n, true);
  b.fill(128, 44);
  let bin = "";
  b.forEach((x) => (bin += String.fromCharCode(x)));
  return (silence = `data:audio/wav;base64,${btoa(bin)}`);
}

/** The stand-in for any server file URL while demo mode is on (path = the file it would have been). */
export function demoFileUrl(path: string) {
  const p = path.toLowerCase();
  if (/\.(mp3|wav|m4a|ogg|aac|flac)(\?|$)/.test(p)) return silentWav();
  const kind: ArtKind | undefined = /thumb|youtube|08-thumbnail/.test(p) ? "thumb" : /bot|portrait/.test(p) ? "bot" : /gear|product/.test(p) ? "gear" : /landscape|photo|b-roll/.test(p) ? "photo" : undefined;
  const aspect = /9x16|9-16|reel|story|vertical/.test(p) ? "9:16" : /16x9|16-9|wide|motion|\.mp4|\.mov|\.webm/.test(p) ? "16:9" : undefined;
  const op = p.match(/op-?(\d\d)/);
  return artUrl(path, { kind, aspect, label: kind === "thumb" && op ? `OP-${op[1]}` : undefined });
}
