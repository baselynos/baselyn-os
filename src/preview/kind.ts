// File previews: which previewer a file gets, decided from its name and size alone (src/preview/). No React, no DOM:
// the component asks previewKind() and so does test/preview.test.ts, so the whole table is checked in one place.
//   • Nothing is ever a blank pane: a type with no previewer gets the info card (type, size, where, Download).
//   • Caps are decided here. Text, code, JSON, Markdown and HTML source load the first TEXT_CAP bytes and say so;
//     pictures, video and audio stream from the raw route and are never read into memory; Office types follow
//     OFFICE_MAX (src/lib/office.ts) and fall back to the card above it.
import { OFFICE_MAX, extOf, officeKind, type OfficeKind } from "../lib/office.ts";

const MB = 1024 * 1024;
export const TEXT_CAP = 2 * MB;        // text, code, JSON, Markdown, CSV and HTML source: the first 2 MB
export const COLOUR_MAX = 400 * 1024;  // above this, text shows without syntax colours (colouring it would stall the tab)
export const IMAGE_FULL_MAX = 60 * MB; // a bigger picture is shown as a scaled copy from the thumbnail route
export const TABLE_ROWS = 200;         // a CSV shown as a plain table (Office off, or over its cap): the first 200 rows

export type Viewer = "image" | "video" | "audio" | "office" | "markdown" | "html" | "json" | "code" | "table" | "info";
export type Preview = {
  viewer: Viewer;
  type: string;              // what it is, in plain words: "PNG image", "Word document", "TypeScript"
  lang: string | null;       // the highlight.js language of its text / source view
  office: OfficeKind | null; // what Office opens it as (Edit, Open in Documents), whatever the viewer is
  scaled: boolean;           // a picture shown through the thumbnail route: HEIC / TIFF, or too big to load whole
  load: number;              // bytes of text fetched; 0 = it streams, or nothing is read
  capped: boolean;           // the file is bigger than what's loaded
  colour: boolean;           // syntax colouring is on
  asText: boolean;           // an info card that offers "View as text" (an unknown type that may well be text)
  note: string | null;       // said on screen: what was capped, or why there's only a card
};

export const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < MB ? `${Math.round(n / 1024)} KB` : n < 1024 * MB ? `${(n / MB).toFixed(n < 10 * MB ? 1 : 0).replace(/\.0$/, "")} MB` : `${(n / (1024 * MB)).toFixed(1)} GB`);

const IMAGE: Record<string, string> = { png: "PNG image", jpg: "JPEG image", jpeg: "JPEG image", gif: "GIF image", webp: "WebP image", avif: "AVIF image", svg: "SVG image", bmp: "Bitmap image", ico: "Icon" };
const CONVERTED: Record<string, string> = { heic: "HEIC photo", heif: "HEIF photo", tif: "TIFF image", tiff: "TIFF image" };
const VIDEO: Record<string, string> = { mp4: "MP4 video", m4v: "MP4 video", webm: "WebM video", mov: "QuickTime video", mkv: "Matroska video", ogv: "Ogg video" };
const AUDIO: Record<string, string> = { mp3: "MP3 audio", wav: "WAV audio", m4a: "M4A audio", weba: "WebM audio", aac: "AAC audio", flac: "FLAC audio", ogg: "Ogg audio", oga: "Ogg audio", opus: "Opus audio" };
const OFFICE: Record<string, string> = { pdf: "PDF", docx: "Word document", xlsx: "Excel spreadsheet", pptx: "PowerPoint presentation", bwdeck: "Presentation", csv: "CSV table" };
const JSONISH: Record<string, string> = { json: "JSON", geojson: "GeoJSON", excalidraw: "Excalidraw board", webmanifest: "Web manifest", ipynb: "Notebook" };
// extension → [label, highlight.js language (null = plain text)]. Only languages src/preview/highlight.ts registers.
const CODE: Record<string, [string, string | null]> = {
  ts: ["TypeScript", "typescript"], mts: ["TypeScript", "typescript"], cts: ["TypeScript", "typescript"], tsx: ["TypeScript (React)", "typescript"],
  js: ["JavaScript", "javascript"], mjs: ["JavaScript", "javascript"], cjs: ["JavaScript", "javascript"], jsx: ["JavaScript (React)", "javascript"],
  jsonc: ["JSON with comments", "json"], jsonl: ["JSON lines", "json"], ndjson: ["JSON lines", "json"], map: ["Source map", "json"],
  css: ["Stylesheet", "css"], scss: ["Sass stylesheet", "css"], less: ["Less stylesheet", "css"],
  xml: ["XML", "xml"], xhtml: ["XHTML", "xml"], plist: ["Property list", "xml"], rss: ["RSS feed", "xml"], atom: ["Atom feed", "xml"], xsl: ["XSL", "xml"], vue: ["Vue component", "xml"], svelte: ["Svelte component", "xml"],
  py: ["Python", "python"], pyw: ["Python", "python"], sh: ["Shell script", "bash"], bash: ["Shell script", "bash"], zsh: ["Shell script", "bash"], command: ["Shell script", "bash"],
  yaml: ["YAML", "yaml"], yml: ["YAML", "yaml"], toml: ["TOML", "ini"], ini: ["Settings", "ini"], cfg: ["Settings", "ini"], conf: ["Settings", "ini"], properties: ["Settings", "ini"], env: ["Environment file", "ini"], editorconfig: ["Settings", "ini"],
  sql: ["SQL", "sql"], go: ["Go", "go"], rs: ["Rust", "rust"], java: ["Java", "java"], c: ["C", "c"], h: ["C header", "c"],
  cpp: ["C++", "cpp"], cc: ["C++", "cpp"], cxx: ["C++", "cpp"], hpp: ["C++ header", "cpp"], hh: ["C++ header", "cpp"],
  php: ["PHP", "php"], rb: ["Ruby", "ruby"], swift: ["Swift", "swift"], kt: ["Kotlin", "kotlin"], kts: ["Kotlin", "kotlin"],
  diff: ["Diff", "diff"], patch: ["Patch", "diff"], dockerfile: ["Dockerfile", "dockerfile"],
  txt: ["Text", null], text: ["Text", null], log: ["Log", null], out: ["Log", null], err: ["Log", null], tsv: ["Tab-separated table", null], srt: ["Subtitles", null], vtt: ["Subtitles", null],
  rst: ["Text", null], tex: ["LaTeX", null], org: ["Text", null], adoc: ["Text", null], lock: ["Lock file", null],
  gitignore: ["Ignore list", null], dockerignore: ["Ignore list", null], gitattributes: ["Settings", null], npmrc: ["Settings", "ini"], nvmrc: ["Settings", null],
};
// whole names with no useful extension
const NAMED: Record<string, [string, string | null]> = {
  dockerfile: ["Dockerfile", "dockerfile"], makefile: ["Makefile", null], license: ["Text", null], licence: ["Text", null], readme: ["Text", null],
  changelog: ["Text", null], notice: ["Text", null], authors: ["Text", null], procfile: ["Settings", null], gemfile: ["Ruby", "ruby"], rakefile: ["Ruby", "ruby"],
};
// what is certainly not text: the card never offers "View as text" for these
const BINARY: Record<string, string> = {
  zip: "ZIP archive", gz: "Gzip archive", tgz: "Gzip archive", tar: "Tar archive", bz2: "Bzip2 archive", xz: "XZ archive", "7z": "7-Zip archive", rar: "RAR archive",
  dmg: "Disk image", iso: "Disk image", pkg: "Installer", exe: "Windows program", dll: "Library", so: "Library", dylib: "Library", bin: "Binary file", wasm: "WebAssembly",
  psd: "Photoshop file", ai: "Illustrator file", eps: "EPS artwork", af: "Affinity file", afdesign: "Affinity Designer file", afphoto: "Affinity Photo file", afpub: "Affinity Publisher file",
  sketch: "Sketch file", fig: "Figma file", indd: "InDesign file", raw: "Camera raw photo", cr2: "Camera raw photo", nef: "Camera raw photo", dng: "Camera raw photo",
  doc: "Word 97 document", xls: "Excel 97 spreadsheet", ppt: "PowerPoint 97 presentation", odt: "OpenDocument text", ods: "OpenDocument spreadsheet", odp: "OpenDocument presentation",
  key: "Keynote presentation", pages: "Pages document", numbers: "Numbers spreadsheet", rtf: "Rich text",
  ttf: "Font", otf: "Font", woff: "Font", woff2: "Font", sqlite: "Database", db: "Database", class: "Java class", jar: "Java archive", pyc: "Compiled Python",
  avi: "AVI video", wmv: "WMV video", flv: "Flash video", aiff: "AIFF audio", wma: "WMA audio", mid: "MIDI", midi: "MIDI",
};

const base = (type: string): Preview => ({ viewer: "info", type, lang: null, office: null, scaled: false, load: 0, capped: false, colour: false, asText: false, note: null });
function text(p: Preview, viewer: Viewer, lang: string | null, size: number): Preview {
  const load = Math.min(size, TEXT_CAP), capped = size > TEXT_CAP;
  return { ...p, viewer, lang, load, capped, colour: !!lang && load <= COLOUR_MAX, note: capped ? `Showing the first ${sizeText(TEXT_CAP)} of ${sizeText(size)}` : null };
}

/** The previewer for a file. `office` = whether Office is on (src/lib/office.ts officeOn()). */
export function previewKind(name: string, size: number, office = true): Preview {
  const file = name.split("/").pop() ?? name;
  const ext = extOf(file), kind = officeKind(file);
  const p = (type: string) => ({ ...base(type), office: kind });

  if (IMAGE[ext]) return size > IMAGE_FULL_MAX
    ? { ...p(IMAGE[ext]), viewer: "image", scaled: true, capped: true, note: `Showing a smaller copy: the picture is ${sizeText(size)}` }
    : { ...p(IMAGE[ext]), viewer: "image" };
  if (CONVERTED[ext]) return { ...p(CONVERTED[ext]), viewer: "image", scaled: true, note: "Showing a converted copy (browsers can't draw this format)" };
  if (VIDEO[ext]) return { ...p(VIDEO[ext]), viewer: "video" };
  if (AUDIO[ext]) return { ...p(AUDIO[ext]), viewer: "audio" };

  if (OFFICE[ext]) {
    const over = size > OFFICE_MAX[ext];
    if (office && !over) return { ...p(OFFICE[ext]), viewer: "office" };
    if (ext === "csv") {
      const t = text(p(OFFICE[ext]), "table", null, size);
      const why = over ? `${sizeText(size)} is over the ${sizeText(OFFICE_MAX[ext])} the sheet viewer opens` : "Office is turned off on this install";
      return { ...t, note: `${why}: showing the first ${TABLE_ROWS} rows as a plain table` };
    }
    return { ...p(OFFICE[ext]), note: over ? `${sizeText(size)}: the OS opens .${ext} files up to ${sizeText(OFFICE_MAX[ext])}. Download it to open it elsewhere.` : "Office is turned off on this install, so it can't be shown here." };
  }

  if (/^(md|markdown|mdx)$/.test(ext)) return size > TEXT_CAP ? text(p("Markdown"), "code", "markdown", size) : text(p("Markdown"), "markdown", "markdown", size);
  if (ext === "html" || ext === "htm") return text(p("Web page"), "html", "xml", size);
  if (JSONISH[ext]) {
    if (size <= TEXT_CAP) return text(p(JSONISH[ext]), "json", "json", size);
    const t = text(p(JSONISH[ext]), "code", "json", size);
    return { ...t, note: `${t.note} as text: too big for the tree` };
  }
  const code = CODE[ext] ?? (file.includes(".") ? undefined : NAMED[file.toLowerCase()]);
  if (code) return text(p(code[0]), "code", code[1], size);
  if (BINARY[ext]) return p(BINARY[ext]);
  return { ...p(ext && file.lastIndexOf(".") > 0 ? `${ext.toUpperCase()} file` : "File"), asText: size > 0, note: "There's no preview for this type." };
}

/** A few bytes that say "this isn't text": a NUL in the first 8000 (the same test server/files.ts uses). */
export const looksBinary = (bytes: Uint8Array) => bytes.subarray(0, 8000).includes(0);
