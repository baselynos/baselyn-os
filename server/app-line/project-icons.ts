// Owner picks for project rows. The folder and entry keys come from the OS's walk, never the phone's words.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "../config.ts";
import type { FileIcon, PageAction } from "./protocol/messages.ts";
import { fail, writePrivate } from "./shared.ts";

export const PROJECT_ICONS_DIR = join(DATA, "app-line", "project-icons");
const LABELS: Record<FileIcon, string> = {
  doc: "Document", pdf: "PDF", sheet: "Spreadsheet", slides: "Slides", picture: "Picture",
  video: "Video", audio: "Audio", web: "Web page", code: "Code", zip: "Archive", app: "App",
  folder: "Folder", star: "Star", flag: "Flag", money: "Money", contract: "Contract",
  idea: "Idea", heart: "Heart",
};
const options = [
  { value: "", label: "Preview" },
  ...Object.entries(LABELS).map(([value, label]) => ({ value, label, icon: value as FileIcon })),
];
const MAX_PICKS = 20_000, MAX_STORE_BYTES = 2 * 1024 * 1024;

export const isFileIcon = (value: unknown): value is FileIcon => typeof value === "string" && Object.hasOwn(LABELS, value);
export const iconAction = (value?: FileIcon): PageAction => ({ id: "icon", label: "Icon", choose: { options, value: value ?? "" } });

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const storePath = (project: string) => join(PROJECT_ICONS_DIR, hash(project) + ".json");
export const iconRowId = (project: string, rel: string, folder: boolean) =>
  "icon-" + hash(JSON.stringify([project, rel, folder]));

function readStore(project: string): unknown {
  let fd: number;
  try { fd = openSync(storePath(project), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > MAX_STORE_BYTES) throw new Error("Invalid project icon store");
    const bytes = Buffer.alloc(st.size + 1);
    let got = 0;
    while (got < bytes.length) {
      const n = readSync(fd, bytes, got, bytes.length - got, got);
      if (!n) break;
      got += n;
    }
    if (got !== st.size) throw new Error("Project icon store changed while reading");
    return JSON.parse(bytes.subarray(0, got).toString("utf8"));
  } finally { closeSync(fd); }
}

export function readIcons(project: string): Map<string, FileIcon> {
  const raw = readStore(project);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid project icon store");
  const picks = new Map<string, FileIcon>();
  for (const [key, value] of Object.entries(raw)) {
    if (/^icon-[0-9a-f]{64}$/.test(key) && isFileIcon(value)) picks.set(key, value);
  }
  return picks;
}

export function saveIcon(project: string, rowId: string, value: FileIcon | "") {
  // No await between reading the latest picks and the atomic save, so two phone presses can't lose a pick.
  const picks = readIcons(project);
  if ((picks.get(rowId) ?? "") === value) return;
  if (value && !picks.has(rowId) && picks.size >= MAX_PICKS) fail("failed", "This project has too many saved icons. Restore a preview first.");
  if (value === "") picks.delete(rowId);
  else picks.set(rowId, value);
  writePrivate(storePath(project), Object.fromEntries(picks));
}
