import { refusalSentence } from "./message-send";
import { api } from "./api";
import type { Attachment, MessageShare } from "./messages";

export const maxBytes = 24 * 1024 * 1024;
const extensions: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic",
  "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/wav": "wav", "audio/aac": "aac",
  "audio/flac": "flac", "audio/webm": "webm", "audio/x-m4a": "m4a", "audio/x-wav": "wav",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};

export const mediaTypes = Object.keys(extensions).join(",");
const typed = (s: string) => s.replace(/\r\n?/g, "\n")
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "");
export const caption = (s: string) => typed(s.replace(/[^\S\r\n\t]/g, " ")).trim();
export function namedFile(file: File) {
  const name = typed(file.name).replace(/\s+/g, " ").trim();
  return name === file.name ? file : new File([file], name, { type: file.type, lastModified: file.lastModified });
}

export function selectionIssue(files: File[], note: string, albums: boolean) {
  if (!albums && files.length > 1) return refusalSentence("single-only");
  if (files.length > 5 || files.reduce((sum, f) => sum + f.size, 0) > maxBytes)
    return refusalSentence(albums ? "album-limit" : "file-type");
  if (files.some(f => !f.size || !Object.hasOwn(extensions, f.type))) return refusalSentence("file-type");
  if (files.some(f => !f.name || f.name.length > 180)) return refusalSentence("file-name");
  return note.length > 2000 ? refusalSentence("text-length") : "";
}

// The download attribute suggests a leaf only. The browser's download manager handles collisions.
export function saveName(name: string, mime: string) {
  const ext = Object.hasOwn(extensions, mime) ? extensions[mime] : "bin";
  const stem = name.normalize("NFKC").replace(/[\p{C}<>:"/\\|?*]/gu, "").replace(/\.[^.]*$/, "")
    .replace(/\.+/g, " ").replace(/\s+/g, " ").trim();
  const safe = !stem || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem) ? "File" : stem;
  return Array.from(safe).slice(0, 60).join("").trimEnd() + "." + ext;
}

type Range = { data: string; offset: number; size: number; mime: string };
export async function readMessageFile(path: string, file: MessageShare | Attachment, signal: AbortSignal,
  progress: (line: string) => void, preview = false) {
  const url = "id" in file
    ? path + "/album?file=" + encodeURIComponent(file.id) + "&length=96000" + (preview ? "&preview=1" : "") + "&offset="
    : path + "/media?offset=";
  const mime = preview ? "image/jpeg" : file.mime;
  let size = preview ? undefined : file.size;
  const chunks: BlobPart[] = [];
  let offset = 0;
  for (;;) {
    const r = await api<Range>(url + offset, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
    signal.throwIfAborted();
    size ??= r.size;
    if (!Number.isSafeInteger(size) || size > (preview ? 96_000 : maxBytes) || r.size !== size ||
        (mime && r.mime !== mime) || typeof r.data !== "string" || r.data.length > 128_000) throw new Error();
    const bytes = Uint8Array.from(atob(r.data), c => c.charCodeAt(0));
    if (!bytes.length || r.offset !== offset + bytes.length || r.offset > size) throw new Error();
    chunks.push(bytes);
    offset = r.offset;
    if (offset === size) break;
    progress(Math.floor(offset / size * 100) + "%");
  }
  return new Blob(chunks, { type: mime && Object.hasOwn(extensions, mime) ? mime : "application/octet-stream" });
}
