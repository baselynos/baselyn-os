// One upload path for every drop target in the OS (library folder on the host).
import { DEMO_BLOCKED, isDemo } from "./demo-mode";
export type Uploaded = { name: string; path: string; abs: string; type: string; size: number; chatRef?: string };

export async function uploadTo(folder: string, files: FileList | File[], opts: { studio?: string } = {}): Promise<Uploaded[]> {
  if (isDemo()) throw new Error(DEMO_BLOCKED);
  const out: Uploaded[] = [];
  for (const f of [...files]) out.push(await uploadFile(folder, f, opts));
  return out;
}

/** A caller with per-file UI can keep successes and retry just the failed file. */
export async function uploadFile(folder: string, file: File, opts: { studio?: string; chatAgent?: string; signal?: AbortSignal } = {}): Promise<Uploaded> {
  if (isDemo()) throw new Error(DEMO_BLOCKED);
  const r = await fetch(`/os/api/library/upload?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(file.name)}${opts.studio ? `&studio=${encodeURIComponent(opts.studio)}` : ""}${opts.chatAgent ? `&chatAgent=${encodeURIComponent(opts.chatAgent)}` : ""}`, { method: "POST", body: file, signal: opts.signal });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${file.name}: ${d.error ?? r.status}`);
  return { name: file.name, ...d };
}

export const isImage = (name: string) => /\.(png|jpe?g|webp|gif|avif|heic)$/i.test(name);
export const hasFiles = (e: React.DragEvent | DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
