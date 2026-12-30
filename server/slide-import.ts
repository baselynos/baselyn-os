// Bring existing material into a video's slides. Sources: a file in the project's own folder, a file in an approved
// slide library (config.content.slideLibrary — read-only folders like Content Studio, where the class decks live), or
// something just uploaded to the project. What each kind becomes:
//   .html / .dc.html class deck → every <section> as an exact slide with its speaker notes ("exact"), or a first pass
//                                  of editable Field Manual slides written from the deck's words and notes ("editable")
//   .md / .txt notes            → editable slides drafted from what you want to talk about
//   image                        → a full-slide picture (a library image is copied into 02-creative/slides/imported/)
// Nothing outside those folders can be read, and nothing is ever moved or overwritten.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import * as C from "./content.ts";
import * as F from "./content-files.ts";
import { ContentError } from "./content-files.ts";
import { config } from "./config.ts";
import * as decks from "./decks.ts";
import { cleanSlides, type Slide } from "../src/lib/slides.ts";

const KINDS: Record<string, "deck" | "notes" | "image"> = { ".html": "deck", ".htm": "deck", ".md": "notes", ".markdown": "notes", ".txt": "notes", ".png": "image", ".jpg": "image", ".jpeg": "image", ".webp": "image" };
const kindOf = (name: string) => KINDS[extname(name).toLowerCase()] ?? null;
const MAX_BYTES = 8 * 1024 * 1024;
const bad = (m: string) => new ContentError(400, m);

type Lib = { name: string; path: string };
export const libraries = (): Lib[] => config.content.slideLibrary;

export type Source = { src: string; rel: string; name: string; where: string; kind: "deck" | "notes" | "image"; size: number; mtime: string; score: number };
function walk(root: string, base: string, depth: number, out: { rel: string; abs: string }[], cap = 800) {
  if (depth < 0 || out.length >= cap) return;
  let entries: import("node:fs").Dirent[] = [];
  try { entries = readdirSync(join(root, base), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name.startsWith("_") || e.name === "node_modules") continue;
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, rel, depth - 1, out, cap);
    else if (e.isFile() && kindOf(e.name)) out.push({ rel, abs: join(root, rel) });
    if (out.length >= cap) return;
  }
}
const words = (s: string) => new Set(s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !["the", "and", "for", "with", "that", "this"].includes(w)));

/** What could go into this video's slides, best match first (title words, then "deck/slide/class", then newest). */
export function sources(projectId: string, q = "") {
  const p = C.get(projectId);
  const want = words(`${p.title} ${p.fields.topic ?? ""}`);
  const query = q.trim().toLowerCase();
  const out: Source[] = [];
  const add = (src: string, where: string, root: string, list: { rel: string; abs: string }[]) => {
    for (const f of list) {
      const name = basename(f.rel);
      if (query && !f.rel.toLowerCase().includes(query)) continue;
      if (f.rel.includes("/slides/") && /^\d{2}\.png$/.test(name)) continue; // our own exports
      let st; try { st = statSync(f.abs); } catch { continue; }
      if (st.size > MAX_BYTES) continue;
      const w = words(f.rel);
      const score = [...want].filter((x) => w.has(x)).length * 3 + (/deck|slide|class/i.test(name) ? 2 : 0) + (kindOf(name) === "deck" ? 1 : 0);
      out.push({ src, rel: f.rel, name, where, kind: kindOf(name)!, size: st.size, mtime: st.mtime.toISOString(), score });
    }
    void root;
  };
  const ref = p.rootId && p.folder ? { rootId: p.rootId, folder: p.folder } : null;
  if (ref) {
    try { const abs = F.inProject(ref).abs; const list: { rel: string; abs: string }[] = []; walk(abs, "", 5, list); add("project", "This video's folder", abs, list); } catch {}
  }
  libraries().forEach((l, i) => {
    if (!existsSync(l.path)) return;
    const list: { rel: string; abs: string }[] = [];
    walk(l.path, "", 6, list);
    add(`lib:${i}`, l.name, l.path, list);
  });
  out.sort((a, b) => b.score - a.score || b.mtime.localeCompare(a.mtime));
  return { sources: out.slice(0, 300), libraries: libraries().map((l) => ({ name: l.name, online: existsSync(l.path) })), hasFolder: !!ref };
}

/** Absolute path of a chosen source — inside the project folder, an approved library, or one of this project's assets. */
function resolveSource(projectId: string, src: string, rel: string) {
  const p = C.get(projectId);
  if (src === "asset") {
    if (!C.projectAssets(projectId).some((a) => a.id === rel)) throw new ContentError(404, "that file isn't part of this video");
    return { abs: C.assetAbs(rel), name: basename(C.assetAbs(rel)), inProject: true };
  }
  const clean = F.safeRel(rel);
  if (src === "project") return { abs: F.inProject(C.needFolder(p), clean).abs, name: basename(clean), inProject: true };
  const m = src.match(/^lib:(\d+)$/);
  const lib = m ? libraries()[Number(m[1])] : null;
  if (!lib) throw bad("unknown source");
  const abs = resolve(lib.path, clean);
  if (!abs.startsWith(lib.path + sep)) throw bad("path escapes the library");
  const real = realpathSync(abs), realRoot = realpathSync(lib.path);
  if (!real.startsWith(realRoot + sep)) throw bad("path escapes the library (symlink)");
  return { abs: real, name: basename(clean), inProject: false };
}

// ── Class deck HTML → slides ──
const ENT: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", middot: "·", bull: "•",
  ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", rarr: "→", larr: "←", times: "×", copy: "©", trade: "™", reg: "®", deg: "°",
};
const decode = (s: string) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1))) : ENT[e.toLowerCase()] ?? m);
const attr = (tag: string, name: string) => { const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, "i")) ?? tag.match(new RegExp(`\\s${name}\\s*=\\s*'([^']*)'`, "i")); return m ? decode(m[1]) : ""; };
// The decks point at the brand kit's own art; the OS ships the same pictures (same proportions) under /brand and /bots.
const ART: [RegExp, string][] = [[/^(?:\.\/)?assets\/bruce-full\.png$/i, "/brand/bruce-full.jpg"], [/^(?:\.\/)?assets\/bruce-poses\.png$/i, "/brand/bruce-poses.jpg"], [/^(?:\.\/)?assets\/bots\/(\w+)\.png$/i, "/bots/$1.png"]];
const mapSrc = (src: string) => { for (const [re, to] of ART) if (re.test(src)) return src.replace(re, to); return src; };

export function parseDeck(html: string, from: string): Slide[] {
  const out: Slide[] = [];
  for (const m of html.matchAll(/<section\b([^>]*)>([\s\S]*?)<\/section>/gi)) {
    const [, attrs, inner] = m;
    const tag = ` ${attrs}`;
    // defence in depth (the browser sanitizes again): no scripts, handlers or javascript: URLs survive the import
    const body = inner
      .replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "").replace(/javascript:/gi, "")
      .replace(/(<img\b[^>]*\ssrc\s*=\s*")([^"]*)(")/gi, (_x, a, s, b) => `${a}${mapSrc(s)}${b}`)
      .trim();
    const frame = attr(tag, "style").replace(/url\([^)]*\)/gi, "none").replace(/javascript:/gi, "");
    out.push({ id: Math.random().toString(36).slice(2, 10), layout: "html", title: attr(tag, "data-label") || `Slide ${out.length + 1}`, notes: attr(tag, "data-speaker-notes"), html: body, frame, from });
  }
  return cleanSlides(out);
}
/** A deck's words (labels, visible text, speaker notes) for the "rebuild as editable" draft. */
function deckText(html: string) {
  const parts: string[] = [];
  for (const m of html.matchAll(/<section\b([^>]*)>([\s\S]*?)<\/section>/gi)) {
    const text = decode(m[2].replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ")).replace(/[ \t]+/g, " ").replace(/\n\s+/g, "\n").trim();
    parts.push(`## ${attr(` ${m[1]}`, "data-label")}\nON THE SLIDE: ${text}\nSPEAKER NOTES: ${attr(` ${m[1]}`, "data-speaker-notes")}`);
  }
  return parts.join("\n\n") || decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
}

/** Just enough to confirm the pick: how many slides a deck has, and their names. */
export function peek(projectId: string, src: string, rel: string) {
  const f = resolveSource(projectId, src, rel);
  const kind = kindOf(f.name);
  if (kind !== "deck") return { kind, slides: null, labels: [] };
  const slides = parseDeck(readFileSync(f.abs, "utf8"), f.name);
  return { kind, slides: slides.length, labels: slides.map((s) => s.title ?? "") };
}

export async function importInto(projectId: string, input: any, by = "bruce") {
  const p = C.get(projectId);
  const f = resolveSource(projectId, String(input?.src ?? ""), String(input?.rel ?? ""));
  const kind = kindOf(f.name);
  if (!kind) throw bad("that kind of file can't become slides (HTML decks, markdown/text notes, or images)");
  if (statSync(f.abs).size > MAX_BYTES) throw new ContentError(413, "that file is over 8 MB");
  const mode = String(input?.mode ?? (kind === "deck" ? "exact" : kind === "notes" ? "draft" : "picture"));
  let slides: Slide[] = [];
  let title = basename(f.name, extname(f.name)).replace(/\.dc$/i, "").slice(0, 100);

  if (kind === "deck" && mode === "exact") {
    slides = parseDeck(readFileSync(f.abs, "utf8"), f.name);
    if (!slides.length) throw bad("no slides found in that file (a class deck has one <section> per slide)");
  } else if ((kind === "deck" && mode === "editable") || (kind === "notes" && mode === "draft")) {
    const text = kind === "deck" ? deckText(readFileSync(f.abs, "utf8")) : readFileSync(f.abs, "utf8");
    if (text.trim().length < 80) throw bad("there isn't enough in that file to draft slides from");
    const d = await decks.draftFromText(projectId, { via: input?.via, model: input?.model, name: f.name, text, deckId: input?.deckId, after: input?.after }, by);
    C.log(by, "deck.import", projectId, `${p.code}: drafted slides from ${f.name}`);
    return d;
  } else if (kind === "image" && mode === "picture") {
    let assetId: string;
    if (String(input?.src) === "asset") assetId = String(input.rel);
    else if (f.inProject) assetId = C.registerFile(projectId, { rel: String(input.rel) }, by).id;
    else {
      // a library image is copied (never moved) into this video's folder so the slide keeps working if the library changes
      const ref = C.needFolder(p);
      const dir = F.inProject(ref, "02-creative/slides/imported/x").abs.replace(/\/x$/, "");
      mkdirSync(dir, { recursive: true });
      const ext = extname(f.name), stem = basename(f.name, ext).slice(0, 50);
      let name = `${stem}${ext}`;
      for (let n = 2; existsSync(join(dir, name)); n++) name = `${stem} (${n})${ext}`;
      copyFileSync(f.abs, join(dir, name));
      assetId = C.registerFile(projectId, { rel: `02-creative/slides/imported/${name}` }, by).id;
    }
    slides = cleanSlides([{ layout: "picture", image: { src: `/os/api/content/assets/${assetId}/file` }, title: f.name, from: f.name }]);
  } else throw bad(`can't import a ${kind} file as "${mode}"`);

  const deck = input?.deckId ? decks.insert(String(input.deckId), slides, input?.after) : decks.create(projectId, { title, slides }, by);
  C.log(by, "deck.import", projectId, `${p.code}: imported ${slides.length} slide${slides.length === 1 ? "" : "s"} from ${f.name}${input?.deckId ? ` into “${deck.title}”` : ""}`);
  return deck;
}
