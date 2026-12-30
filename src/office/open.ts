// Opening and making Office files from anywhere in the OS (Files, the Library, a project page, the palette, Office home).
// Small on purpose: this is in the main bundle; the editors and the file-format code load only when a file is opened.
import { api } from "../lib/api";
import { toast } from "../lib/store";
import { DEMO_BLOCKED, isDemo } from "../lib/demo-mode";
import { createFile } from "./file";
import { promptBox } from "../components/Dialog";
import { KIND_LABEL, NEW_FILE, cleanFileName, locName, officeOn, type Loc, type OfficeFolder, type OfficeKind, type OfficeMeta, type OfficeRecent } from "../lib/office";

type D = (a: any) => void;
export type NewKind = Exclude<OfficeKind, "pdf">;

export const officeTab = (loc: Loc, name = locName(loc)) => ({ id: `office:${loc}`, kind: "office" as const, view: "office" as const, title: name, payload: { loc } });
/** Open a document, spreadsheet, deck or PDF in its editor tab. */
export const openOffice = (d: D, loc: Loc, name?: string) => { if (officeOn()) d({ type: "open", tab: officeTab(loc, name) }); };

export const officeRecent = () => api<OfficeRecent[]>("/os/api/office/recent");
export const officeFolders = (project?: string | null) => api<{ default: OfficeFolder | null; folders: OfficeFolder[] }>(`/os/api/office/folders${project ? `?project=${encodeURIComponent(project)}` : ""}`);
/** The Office address of an absolute path (a file an agent linked), or null when it isn't somewhere the OS can open. */
// `from`: the chat that linked it, so a file outside the OS's folders opens read-only from there (server/linked.ts)
export const locateOffice = (abs: string, from?: string) =>
  api<{ loc: Loc; name: string }>(`/os/api/office/locate?path=${encodeURIComponent(abs)}${from ? `&from=${encodeURIComponent(from)}` : ""}`).catch(() => null);

// an empty file of each kind, made by the same code that saves one (loaded on demand)
async function blank(kind: NewKind, title: string): Promise<Uint8Array | string> {
  if (kind === "doc") return (await import("./doc/blank")).blankDocx(title);
  if (kind === "sheet") return (await import("./sheet/blank")).blankXlsx();
  return (await import("./deck/blank")).blankDeck(title);
}

/** New → Document / Spreadsheet / Presentation: asks for a name (unless the caller already has one), makes it in
 *  `folder` (never over a file), opens it. */
export async function newOfficeFile(d: D, kind: NewKind, folder: Loc | null, where?: string, named?: string) {
  if (!officeOn()) return null;
  if (isDemo()) { toast(d, DEMO_BLOCKED); return null; }
  try {
    const dest = folder ? { loc: folder, label: where ?? "this folder" } : (await officeFolders()).default;
    if (!dest) { toast(d, "There's nowhere to save it: the Library isn't reachable. Pick a folder in Files instead.", true); return null; }
    const raw = named ?? await promptBox({ title: `New ${KIND_LABEL[kind]}`, body: `It goes in ${dest.label}.`, label: "Name", value: NEW_FILE[kind].name, yes: `Make ${KIND_LABEL[kind].toLowerCase()}` });
    if (raw === null) return null;
    const title = cleanFileName(raw.replace(/\.(docx|xlsx|bwdeck)$/i, "")) || NEW_FILE[kind].name;
    const m: OfficeMeta = await createFile(dest.loc, `${title}.${NEW_FILE[kind].ext}`, await blank(kind, title));
    openOffice(d, m.loc, m.name);
    return m;
  } catch (e: any) { toast(d, e?.message ?? String(e), true); return null; }
}
