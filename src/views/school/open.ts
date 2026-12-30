// THE HOOKS. Every "open this file" and "make a new document" in School comes through these two functions.
//   openFile     her own Word / Excel / deck / PDF in My work opens straight in its Office editor; anything else (and
//                everything From Canvas) opens as a preview in Files, where Edit is one click away
//   newDocument  a Markdown note through Files, or a document / spreadsheet / presentation through Office
// The School folder is a Files workspace while School is on, so every file in it has a Files (and Office) address. With
// both Files and Office off, a file opens by itself in a new browser tab, served sandboxed by School's own route.
import { post } from "../../lib/api";
import { DEMO_BLOCKED, isDemo } from "../../lib/demo-mode";
import { demoFileUrl } from "../../lib/demo-art";
import { has } from "../../lib/instance";
import type { SchoolFile } from "../../lib/school";
import { toast } from "../../lib/store";
import { openFile as openInFiles } from "../files";
import { fileLoc, officeOn, opensInOffice } from "../../lib/office";
import { newOfficeFile, openOffice } from "../../office/open";

type D = (a: any) => void;
export type Area = "canvas" | "work";
export type DocKind = "note" | "doc" | "sheet" | "deck";
/** What "New" can make right now: a Markdown note (Files), and a document, spreadsheet or presentation (Office). */
export const newKinds = (): { kind: DocKind; label: string }[] => [
  ...(has("files") ? [{ kind: "note" as const, label: "Note" }] : []),
  ...(officeOn() ? [{ kind: "doc" as const, label: "Document" }, { kind: "sheet" as const, label: "Spreadsheet" }, { kind: "deck" as const, label: "Presentation" }] : []),
];

/** A file in an assignment's folder, straight from School's own route (sandboxed; a PDF shows in the browser's viewer). */
export const schoolFileUrl = (assignment: string, area: Area, rel: string, download = false) =>
  isDemo() ? demoFileUrl(`school/${assignment}/${rel}`) : `/os/api/school/assignments/${encodeURIComponent(assignment)}/file?area=${area}&rel=${encodeURIComponent(rel)}${download ? "&download=1" : ""}`;
const EDITS = /\.(md|markdown|txt|json|ya?ml|csv)$/i;

/** Open a file from From Canvas or My work. */
export function openFile(d: D, assignment: string, area: Area, f: SchoolFile) {
  if (isDemo()) return toast(d, "Sample file — nothing to open in demo mode");
  if (f.files && officeOn() && opensInOffice(f.name) && (area === "work" || !has("files"))) return openOffice(d, fileLoc(f.files.ws, f.files.path), f.name);
  if (f.files && has("files")) return openInFiles(d, f.files.ws, f.files.path, area === "work" && EDITS.test(f.name));
  window.open(schoolFileUrl(assignment, area, f.rel), "_blank", "noopener");
}
/** "Open in Files": the folder itself, in the Files view (the School workspace picked, the tree opened down to it).
 *  `opened` is what's already expanded there (s.files.open.School), so nothing that's open gets closed. */
export function openFolder(d: D, opened: string[], folder: { ws: number; path: string } | null) {
  if (!folder || !has("files")) return false;
  d({ type: "filesWs", ws: "School" });
  const parts = folder.path.split("/");
  for (let i = 1; i <= parts.length; i++) { const p = parts.slice(0, i).join("/"); if (!opened.includes(p)) d({ type: "filesToggle", ws: "School", path: p }); }
  d({ type: "filesTarget", ws: "School", path: folder.path });
  d({ type: "view", view: "files" });
  return true;
}
/** Make a new document in a folder (My work) and open it. */
export async function newDocument(d: D, folder: { ws: number; path: string } | null, kind: DocKind, name: string): Promise<boolean> {
  if (isDemo()) { toast(d, DEMO_BLOCKED); return false; }
  if (kind !== "note") {
    if (!folder || !officeOn()) { toast(d, "Office is switched off, so that kind of document can't be made here. Drop a file into My work instead.", true); return false; }
    return !!(await newOfficeFile(d, kind, fileLoc(folder.ws, folder.path), "My work", name));
  }
  if (!folder || !has("files")) { toast(d, "Files is switched off, so a note can't be made here. Drop a file into My work instead.", true); return false; }
  const file = `${name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Notes"}.md`;
  try {
    const r = await post<{ ws: number; path: string }>("/os/api/files/write", { ws: folder.ws, path: `${folder.path}/${file}`, content: `# ${file.replace(/\.md$/, "")}\n\n`, create: true });
    openInFiles(d, r.ws, r.path, true);
    return true;
  } catch (e: any) { toast(d, e.message, true); return false; }
}
