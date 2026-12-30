import { getDocument, GlobalWorkerOptions, PermissionFlag, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?worker&url";
import type { ReadPart } from "./read-text";
GlobalWorkerOptions.workerSrc = workerUrl;

export async function* readPdfPages(pdf: PDFDocumentProxy, signal: AbortSignal): AsyncGenerator<ReadPart> {
  const permissions = await pdf.getPermissions();
  if (permissions && !permissions.has(PermissionFlag.COPY_FOR_ACCESSIBILITY) && !permissions.has(PermissionFlag.COPY)) {
    throw new Error("This PDF's permissions do not allow text extraction for Read aloud.");
  }
  for (let page = 1; page <= pdf.numPages && !signal.aborted; page++) {
    const content = await (await pdf.getPage(page)).getTextContent();
    if (signal.aborted) return;
    yield { page, text: content.items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("") };
  }
}

/** Read the same protected URL as the viewer, never an external URL or a redirect. */
export async function* readPdfUrl(src: string, signal: AbortSignal): AsyncGenerator<ReadPart> {
  const url = new URL(src, location.origin);
  if (!src.startsWith("/os/api/") || url.origin !== location.origin || !url.pathname.startsWith("/os/api/")) throw new Error("Open the PDF in the OS to read it aloud.");
  const response = await fetch(src, { credentials: "same-origin", redirect: "error", cache: "no-store", signal });
  if (!response.ok) throw new Error("Couldn't open this PDF for reading. Check that you're signed in.");
  const limit = 60 * 1024 * 1024;
  const stream = response.body?.getReader();
  if (!stream) throw new Error("Couldn't open this PDF for reading.");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await stream.cancel(); throw new Error("This PDF is too large for Read aloud in this preview."); }
      chunks.push(value);
    }
  } finally { stream.releaseLock(); }
  if (signal.aborted) return;
  const data = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) { data.set(c, offset); offset += c.length; }
  const task = getDocument({ data, cMapUrl: "/pdfjs/cmaps/", cMapPacked: true, standardFontDataUrl: "/pdfjs/standard_fonts/", wasmUrl: "/pdfjs/wasm/", iccUrl: "/pdfjs/iccs/", enableXfa: false });
  const stop = () => { void task.destroy().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const pdf = await task.promise.catch((e: unknown) => {
      throw new Error(e instanceof Error && e.name === "PasswordException" ? "Open and unlock this PDF in Documents to read it aloud." : "This PDF couldn't be read.");
    });
    yield* readPdfPages(pdf, signal);
  } finally { signal.removeEventListener("abort", stop); await task.destroy().catch(() => {}); }
}
