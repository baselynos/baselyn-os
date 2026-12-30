// Office: the OS's own editors for documents, spreadsheets, presentations and PDFs (src/office/, server/office.ts).
// This file is the small shared part — what counts as an Office file, how big one may be, how a file is addressed, and
// the one switch that turns the whole capability on or off. No React, no DOM: the server and the tests import it too.

// ── The switch ───────────────────────────────────────────
// Office is one of the OS's feature switches ("office" in the registry, lib/instance-defs.ts; Settings → Features). The
// sidebar entry, the palette entries, every "Open" / "New" / "Edit" button, the chat cards and the tab all ask
// `officeOn()` while rendering, so flipping the switch shows or hides them at once. The server asks its own
// (server/office.ts) and its routes answer 404 while it's off.
import { has, PRODUCT } from "./instance.ts";
export const officeOn = () => has("office");

// ── Whose work a file is ─────────────────────────────────
/** The author / producer the editors write into every file they save: this OS's name ("Kira OS" on Kira's). */
export const OS_AUTHOR = PRODUCT;
/** Was it last saved by this OS? Its own name, or the template's from before the install had one ("Bruce Works OS",
 *  every OS's name until 2026-11-17, plan Phase E; "My OS" since). Such a file isn't "imported": saving over it loses
 *  nothing, so no "(original)" copy is kept. Anything else keeps one: the safe way. */
const TEMPLATE_NAMES = ["Baselyn OS", "Bruce Works OS", "My OS"];
export const isOsAuthor = (by: unknown) => typeof by === "string" && !!by && (by === OS_AUTHOR || TEMPLATE_NAMES.includes(by));

// ── Kinds ────────────────────────────────────────────────
export type OfficeKind = "doc" | "sheet" | "deck" | "pdf";
// .bwdeck is the OS's own presentation file (JSON: title, theme, slides — src/lib/slides.ts); .pptx opens as a view of
// the original plus "make an editable deck", and is what a deck exports to.
export const OFFICE_EXT: Record<string, OfficeKind> = {
  docx: "doc", md: "doc", markdown: "doc", txt: "doc",
  xlsx: "sheet", csv: "sheet",
  bwdeck: "deck", pptx: "deck",
  pdf: "pdf",
};
export const extOf = (name: string) => (name.match(/\.([A-Za-z0-9]+)$/)?.[1] ?? "").toLowerCase();
export const officeKind = (name: string): OfficeKind | null => OFFICE_EXT[extOf(name)] ?? null;
/** What Files / the Library / a project page hand to Office on a plain click (.md and .txt stay with the notes editor). */
export const opensInOffice = (name: string) => !!officeKind(name) && !/^(md|markdown|txt)$/.test(extOf(name));
export const KIND_LABEL: Record<OfficeKind, string> = { doc: "Document", sheet: "Spreadsheet", deck: "Presentation", pdf: "PDF" };
export const NEW_FILE: Record<Exclude<OfficeKind, "pdf">, { ext: string; name: string }> = {
  doc: { ext: "docx", name: "Untitled document" }, sheet: { ext: "xlsx", name: "Untitled spreadsheet" }, deck: { ext: "bwdeck", name: "Untitled presentation" },
};

// ── Caps (bytes). Bigger files are refused with the number, never half-opened. ──
const MB = 1024 * 1024;
export const OFFICE_MAX: Record<string, number> = {
  docx: 30 * MB, md: 2 * MB, markdown: 2 * MB, txt: 2 * MB,
  xlsx: 20 * MB, csv: 5 * MB,
  bwdeck: 30 * MB, pptx: 100 * MB,
  pdf: 100 * MB,
};
export const SHEET_MAX_CELLS = 200_000; // filled cells across the workbook
export const PDF_EDIT_MAX = 50 * MB;    // above this a PDF opens to read, not to edit
export const IMAGE_MAX_EDGE = 1920;     // pictures placed in a document or a slide are scaled down to this
export const mb = (n: number) => `${Math.round(n / MB)} MB`;
/** A signature's date and time as Acrobat writes it in a signature's box, in this machine's time zone:
 *  2026.10.13 14:05:22 -07'00'. */
export function signDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0"), off = -d.getTimezoneOffset(), a = Math.abs(off);
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${off < 0 ? "-" : "+"}${p(Math.floor(a / 60))}'${p(a % 60)}'`;
}

// ── Where a file is: "f/<workspace>/<path>" (a Files workspace: a number, or p:<project id>), "l/<library path>", or
// "c/<chat>/<path>": a file linked in a chat ("crew:<profile>:<session>" or "room:<id>"; server/linked.ts), read-only,
// its path the absolute one as the chat wrote it, less the first "/" ──
export type Loc = string;
export const fileLoc = (ws: number | string, path: string): Loc => `f/${ws}/${path.replace(/^\/+/, "")}`;
export const libLoc = (path: string): Loc => `l/${path.replace(/^\/+/, "")}`;
export const linkedLoc = (from: string, abs: string): Loc => `c/${from}/${abs.replace(/^\/+/, "")}`;
type Parsed = { src: "files"; ws: string; path: string } | { src: "library"; path: string } | { src: "linked"; from: string; path: string };
export function parseLoc(loc: string): Parsed | null {
  if (typeof loc !== "string" || loc.length > 2000 || loc.includes("\u0000")) return null;
  if (loc.startsWith("l/")) return { src: "library", path: loc.slice(2) };
  // a chat, a room, or a named source (Knowledge's "kb", an add-on's own: the server checks it's one it has)
  const c = loc.match(/^c\/(crew:[a-z0-9][a-z0-9_-]{0,63}:[A-Za-z0-9_.-]{1,128}|room:[a-z0-9-]{4,40}|[a-z][a-z0-9-]{1,31})\/(.*)$/s);
  if (c) return { src: "linked", from: c[1], path: c[2] };
  const m = loc.match(/^f\/(\d{1,4}|p:[a-z0-9][a-z0-9-]{0,63})\/(.*)$/s);
  return m ? { src: "files", ws: m[1], path: m[2] } : null;
}
const relocate = (p: Parsed, path: string) => (p.src === "library" ? libLoc(path) : p.src === "linked" ? linkedLoc(p.from, path) : fileLoc(p.ws, path));
export const locName = (loc: Loc) => loc.split("/").pop() ?? loc;
export const locFolder = (loc: Loc) => { const p = parseLoc(loc); if (!p) return loc; const dir = p.path.includes("/") ? p.path.slice(0, p.path.lastIndexOf("/")) : ""; return relocate(p, dir); };
export const locIn = (folder: Loc, name: string) => { const p = parseLoc(folder); if (!p) return folder; const path = p.path ? `${p.path.replace(/\/+$/, "")}/${name}` : name; return relocate(p, path); };

// ── Names ────────────────────────────────────────────────
export const stemOf = (name: string) => name.replace(/\.[A-Za-z0-9]+$/, "");
/** "Essay.docx" → "Essay (original).docx": the untouched copy kept beside an imported file on its first save. */
export const originalName = (name: string) => `${stemOf(name)} (original).${extOf(name)}`;
export const cleanFileName = (name: string) => String(name ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 150);

// ── What the server tells the client about a file ──
export type OfficeMeta = {
  loc: Loc; name: string; ext: string; kind: OfficeKind; size: number; rev: string; mtime: string;
  writable: boolean; why: string | null; // why it can't be saved in place (read-only workspace, a watched folder…)
  where: string;                          // a short human label for the folder it's in
  folder: Loc; canCreate: boolean;        // whether exports / copies can be written next to it
  hasOriginal: boolean;                   // "<name> (original).<ext>" already sits next to it
};
export type OfficeRecent = { loc: Loc; name: string; kind: OfficeKind; where: string; at: string; size: number };
export type OfficeFolder = { loc: Loc; label: string };
