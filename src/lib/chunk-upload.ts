// Uploads into a video project's folder: 8 MB chunks, each with a CRC-32 the server checks, automatic retry,
// resume after a dropped connection (and after a page reload: drop the same file again and it continues), then a
// server-side read-back of the whole file (SHA-256) before anything is called "done". One queue for the whole app,
// so uploads keep going while you switch tabs.
import { useSyncExternalStore } from "react";
import { demoBlocked, isDemo } from "./demo-mode";
import { api, ApiError, post, type UploadStatus } from "./api";

const CHUNK = 8 * 1024 * 1024;

export type UploadJob = {
  key: string; projectId: string; name: string; size: number; dest: string; file: File;
  state: "queued" | "uploading" | "verifying" | "done" | "failed" | "cancelled";
  sent: number; startedAt: number; bytesPerSec: number; uploadId: string | null; error: string | null;
  resumed: boolean; destAbs: string | null; duplicate: { rel: string; sameSize: boolean } | null; result: UploadStatus | null;
  commentId?: string; onDone?: (r: UploadStatus) => void;
  onFail?: (error: string, key: string) => void; // it gave up for good (every retry spent, or refused): retry(key) starts it again
};

let jobs: UploadJob[] = [];
const subs = new Set<() => void>();
const emit = () => { jobs = [...jobs]; subs.forEach((f) => f()); };
const set = (key: string, patch: Partial<UploadJob>) => { jobs = jobs.map((j) => (j.key === key ? { ...j, ...patch } : j)); subs.forEach((f) => f()); };
let running = 0;
const MAX_PARALLEL = 2;

export function useUploads(projectId?: string) {
  const all = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => jobs);
  return projectId ? all.filter((j) => j.projectId === projectId) : all;
}
export const activeUploads = () => jobs.filter((j) => j.state === "queued" || j.state === "uploading" || j.state === "verifying").length;

// Don't lose an upload to a closed tab without a warning (a re-drop resumes it, but only if the owner knows).
window.addEventListener("beforeunload", (e) => { if (activeUploads()) { e.preventDefault(); e.returnValue = ""; } });

export function enqueue(projectId: string, files: File[] | FileList, destFor: (f: File) => string, extra: Partial<Pick<UploadJob, "commentId" | "onDone" | "onFail">> = {}) {
  if (isDemo()) return demoBlocked();
  for (const file of [...files]) {
    jobs.push({
      key: `${Date.now()}-${Math.random().toString(36).slice(2)}`, projectId, name: file.name, size: file.size, dest: destFor(file), file,
      state: "queued", sent: 0, startedAt: 0, bytesPerSec: 0, uploadId: null, error: null, resumed: false, destAbs: null, duplicate: null, result: null, ...extra,
    });
  }
  emit();
  pump();
}
export function retry(key: string) { set(key, { state: "queued", error: null }); pump(); }
export function dismiss(key: string) { jobs = jobs.filter((j) => j.key !== key); emit(); }
export async function cancel(key: string) {
  const j = jobs.find((x) => x.key === key);
  if (!j) return;
  set(key, { state: "cancelled" });
  if (j.uploadId) await api(`/os/api/content/uploads/${j.uploadId}`, { method: "DELETE" }).catch(() => {});
}

function pump() {
  while (running < MAX_PARALLEL) {
    const next = jobs.find((j) => j.state === "queued");
    if (!next) return;
    running++;
    set(next.key, { state: "uploading", startedAt: Date.now() });
    run(next.key).finally(() => { running--; pump(); });
  }
}

const alive = (key: string) => jobs.find((j) => j.key === key && j.state !== "cancelled");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(key: string) {
  const j0 = alive(key)!;
  try {
    const start = await post<UploadStatus & { resumed: boolean; dest: { abs: string; rel: string }; possibleDuplicate: UploadJob["duplicate"] }>(
      `/os/api/content/${j0.projectId}/uploads`, { name: j0.name, size: j0.size, dest: j0.dest });
    set(key, { uploadId: start.id, sent: start.received, resumed: start.resumed, destAbs: start.dest.abs, duplicate: start.possibleDuplicate });
    let offset = start.received;
    let fails = 0;
    const t0 = Date.now(), base = offset;
    while (offset < j0.size) {
      if (!alive(key)) return;
      const blob = j0.file.slice(offset, Math.min(offset + CHUNK, j0.size));
      const buf = new Uint8Array(await blob.arrayBuffer());
      try {
        const r = await fetch(`/os/api/content/uploads/${start.id}?offset=${offset}`, {
          method: "PUT", body: buf, headers: { "content-type": "application/octet-stream", "x-chunk-crc32": crc32(buf).toString(16) },
        });
        const data = await r.json().catch(() => ({}));
        if (r.status === 409 && typeof data.received === "number") { offset = data.received; continue; } // resync
        if (!r.ok) throw new ApiError(data.error ?? `HTTP ${r.status}`, r.status, data);
        offset = data.received;
        fails = 0;
        const secs = (Date.now() - t0) / 1000;
        set(key, { sent: offset, bytesPerSec: secs > 0.5 ? (offset - base) / secs : 0 });
      } catch (e: any) {
        // 413/507/503 won't get better by retrying; network drops and corrupted chunks will
        if (e instanceof ApiError && [400, 404, 413, 503, 507].includes(e.status)) throw e;
        if (++fails > 6) throw new Error(`gave up after repeated failures: ${e.message}`);
        set(key, { error: `connection trouble — retrying (${fails}/6)` });
        await sleep(Math.min(15000, 800 * 2 ** fails));
        const st = await api<UploadStatus>(`/os/api/content/uploads/${start.id}`).catch(() => null);
        if (st) offset = st.received;
        set(key, { error: null });
      }
    }
    set(key, { state: "verifying", sent: j0.size });
    await post(`/os/api/content/uploads/${start.id}/complete`);
    for (;;) {
      await sleep(1000);
      const st = await api<UploadStatus>(`/os/api/content/uploads/${start.id}`).catch(() => null);
      if (!st) continue;
      if (st.state === "done") {
        set(key, { state: "done", result: st, error: null });
        alive(key)?.onDone?.(st);
        return;
      }
      if (st.state === "failed") throw new Error(st.error ?? "verification failed");
      if (st.state === "open") { await post(`/os/api/content/uploads/${start.id}/complete`).catch(() => {}); }
    }
  } catch (e: any) {
    if (!alive(key)) return;
    set(key, { state: "failed", error: e.message });
    alive(key)?.onFail?.(e.message, key);
  }
}

// CRC-32 (IEEE) — crypto.subtle isn't available on plain-http LAN origins, and this is fast enough for 8 MB chunks.
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(buf: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Best guess at where a dropped file belongs; the owner can change it before or after.
export function guessDest(name: string, fallbackVideo = "video") {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["mov", "mp4", "m4v", "mkv", "webm", "avi", "mts", "braw"].includes(ext)) return fallbackVideo;
  if (["wav", "mp3", "m4a", "aac", "flac", "ogg"].includes(ext)) return "audio";
  if (["png", "jpg", "jpeg", "webp", "heic", "gif", "avif", "tif", "tiff"].includes(ext)) return "image";
  if (["drp", "drt", "dra", "fcpxml", "xml", "edl", "otio"].includes(ext)) return "edit";
  if (["key", "pptx", "pdf"].includes(ext)) return "slides";
  return "admin";
}

export const fmtBytes = (n: number | null | undefined) =>
  n == null ? "" : n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`;
